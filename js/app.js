// The screens. Everything runs on the phone; nothing is sent anywhere.
import { Vault } from "./vault.js";
import { idbStore, requestPersistence } from "./store.js";
import { WrongPassword } from "./crypto.js";
import { readStatement, mergeTransactions } from "./importers.js";
import { classifyAll, countsAsSpending } from "./transfers.js";

const $ = (id) => document.getElementById(id);
const VIEWS = ["view-loading", "view-setup", "view-restore", "view-unlock", "view-app"];
const IDLE_CHOICES = [1, 2, 5, 10, 15];
const BG_CHOICES = [[0, "Immediately"], [30, "30 seconds"], [60, "1 minute"], [300, "5 minutes"]];

const vault = new Vault(idbStore);
let failedAttempts = 0;
let lastActivity = Date.now();
let hiddenAt = null;

// ---- helpers --------------------------------------------------------------
function show(view) {
  for (const v of VIEWS) $(v).hidden = v !== view;
  $("bar-right").hidden = view !== "view-app";
}

const isInstalled = () =>
  window.navigator.standalone === true || window.matchMedia("(display-mode: standalone)").matches;

function formHandler(form, fn) {
  form.addEventListener("submit", async (ev) => {
    ev.preventDefault();
    const btn = form.querySelector("button[type=submit]");
    btn.disabled = true;
    try { await fn(); } finally { btn.disabled = false; }
  });
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Locking reloads the page: the simplest way to make sure no decrypted data
// or key is left anywhere in memory or on screen.
function lockNow(reason) {
  vault.lock();
  if (reason) sessionStorage.setItem("lockReason", reason);
  location.reload();
}

// ---- auto-lock ------------------------------------------------------------
function markActive() { lastActivity = Date.now(); }
for (const ev of ["pointerdown", "keydown", "touchstart", "scroll", "input"]) {
  window.addEventListener(ev, markActive, { passive: true, capture: true });
}

setInterval(() => {
  if (!vault.unlocked) return;
  if (Date.now() - lastActivity > vault.data.settings.idleLockMinutes * 60_000) {
    lockNow("Locked after a period of no activity.");
  }
}, 5_000);

document.addEventListener("visibilitychange", () => {
  if (!vault.unlocked) return;
  if (document.visibilityState === "hidden") {
    hiddenAt = Date.now();
    if (vault.data.settings.backgroundLockSeconds === 0) lockNow("Locked when you left the app.");
  } else if (hiddenAt !== null) {
    const away = Date.now() - hiddenAt;
    hiddenAt = null;
    if (away > vault.data.settings.backgroundLockSeconds * 1000) lockNow("Locked when you left the app.");
    else markActive();
  }
});
// iOS may freeze the page in the background; also lock on pagehide when set to immediate.
window.addEventListener("pagehide", () => {
  if (vault.unlocked && vault.data.settings.backgroundLockSeconds === 0) vault.lock();
});

// ---- screens --------------------------------------------------------------
const gbp = (pence) => (pence < 0 ? "-" : "") + "£" + (Math.abs(pence) / 100).toLocaleString("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const gbp0 = (pence) => "£" + Math.round(Math.abs(pence) / 100).toLocaleString("en-GB");
const accountName = (id) => vault.data.accounts.find((a) => a.id === id)?.name ?? id;
const fmtDate = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const KIND_LABEL = { spend: "Spending", income: "Income", refund: "Refund", transfer: "Between my accounts", repayment: "Paying off credit" };

function accountsWithData() {
  return new Set(vault.data.transactions.map((t) => t.accountId));
}

function renderHome() {
  const txs = vault.data.transactions;
  const withData = accountsWithData();
  // Latest month that has data (so it's useful even if statements are a bit old).
  const month = txs.length ? txs[0].date.slice(0, 7) : new Date().toISOString().slice(0, 7);
  const inMonth = txs.filter((t) => t.date.startsWith(month));
  const spent = inMonth.filter((t) => countsAsSpending(t, withData)).reduce((s, t) => s - t.pence, 0)
    - inMonth.filter((t) => t.kind === "refund").reduce((s, t) => s + t.pence, 0);
  const income = inMonth.filter((t) => t.kind === "income").reduce((s, t) => s + t.pence, 0);
  const label = new Date(month + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "long", year: "numeric" });
  $("home-title").textContent = txs.length ? label : "This month";
  $("home-spent").textContent = gbp0(spent);
  $("home-income").textContent = gbp0(income);
  $("home-note").textContent = txs.length
    ? "Money moved between your own accounts and credit card repayments aren't counted, so nothing is counted twice."
    : "Add your first statement to see where your money goes.";

  $("account-list").replaceChildren(...vault.data.accounts.map((a) => {
    const mine = txs.filter((t) => t.accountId === a.id);
    const li = document.createElement("li");
    const name = document.createElement("span");
    name.textContent = a.name + " ";
    const k = document.createElement("small");
    k.textContent = a.kind === "bank" ? "bank" : "credit";
    name.append(k);
    const info = document.createElement("small");
    info.textContent = mine.length ? `${mine.length} · up to ${fmtDate(mine[0].date)}` : "no statement yet";
    li.append(name, info);
    return li;
  }));
  const n = txs.length;
  $("tx-count").textContent = `${n} transaction${n === 1 ? "" : "s"} stored.`;
}

function txItem(t, { editable = false } = {}) {
  const li = document.createElement("li");
  const main = document.createElement("div");
  main.className = "tx-main";
  const desc = document.createElement("div");
  desc.className = "tx-desc";
  desc.textContent = t.description;
  const meta = document.createElement("div");
  meta.className = "tx-meta";
  meta.textContent = `${fmtDate(t.date)} · ${accountName(t.accountId)}`;
  main.append(desc, meta);
  if (editable) {
    const sel = document.createElement("select");
    sel.setAttribute("aria-label", "What kind of transaction is this?");
    for (const [v, txt] of Object.entries(KIND_LABEL)) sel.add(new Option(txt, v, false, v === t.kind));
    sel.addEventListener("change", async () => {
      t.kindByUser = sel.value;
      classifyAll(vault.data.transactions, vault.data.accounts);
      await vault.save();
    });
    main.append(sel);
  } else if (t.kind && t.kind !== "spend" && t.kind !== "income") {
    const tag = document.createElement("span");
    tag.className = "tx-kind";
    tag.textContent = KIND_LABEL[t.kind];
    meta.append(" ", tag);
  }
  const amt = document.createElement("div");
  amt.className = "tx-amt" + (t.pence > 0 ? " in" : "");
  amt.textContent = (t.pence > 0 ? "+" : "") + gbp(t.pence);
  li.append(main, amt);
  return li;
}

// ---- add statement --------------------------------------------------------
let pending = null;

function resetImport() {
  pending = null;
  $("imp-file").value = "";
  $("imp-error").textContent = "";
  $("imp-preview").hidden = true;
  $("imp-done").hidden = true;
}

function renderImportForm() {
  const sel = $("imp-account");
  const current = sel.value;
  sel.replaceChildren(new Option("Choose…", ""), ...vault.data.accounts.map((a) => new Option(a.name, a.id, false, a.id === current)));
}

async function previewImport() {
  $("imp-error").textContent = "";
  $("imp-preview").hidden = true;
  $("imp-done").hidden = true;
  const file = $("imp-file").files[0];
  const accountId = $("imp-account").value;
  if (!file) return;
  if (!accountId) { $("imp-error").textContent = "First choose which account this statement is from."; return; }
  if (file.size > 20 * 1024 * 1024) { $("imp-error").textContent = "That file is too big to be a statement."; return; }
  if (/\.pdf$/i.test(file.name)) { $("imp-error").textContent = "That's a PDF. This needs the CSV version of the statement (look for \"Export\" or \"Download as CSV\")."; return; }
  const text = await file.text();
  pending = { text, accountId, flip: undefined };
  showPreview();
}

function showPreview() {
  const { text, accountId, flip } = pending;
  const r = readStatement(text, accountId, vault.data.accounts, { flipSign: flip });
  if (r.error) { $("imp-error").textContent = r.error; pending = null; return; }
  if (!r.transactions.length) { $("imp-error").textContent = "I couldn't find any transactions in that file."; pending = null; return; }
  if (accountId !== "monzo" && r.source === "monzo") { $("imp-error").textContent = "This looks like a Monzo statement. Choose Monzo as the account."; pending = null; return; }
  if (accountId !== "lloyds" && r.source === "lloyds") { $("imp-error").textContent = "This looks like a Lloyds statement. Choose Lloyds as the account."; pending = null; return; }
  pending.result = r;
  const existing = new Set(vault.data.transactions.map((t) => t.key));
  const fresh = r.transactions.filter((t) => !existing.has(t.key));
  const dates = r.transactions.map((t) => t.date).sort();
  const out = r.transactions.filter((t) => t.pence < 0).reduce((s, t) => s - t.pence, 0);
  const inn = r.transactions.filter((t) => t.pence > 0).reduce((s, t) => s + t.pence, 0);
  let summary = `${r.transactions.length} transactions from ${fmtDate(dates[0])} to ${fmtDate(dates.at(-1))}. ` +
    `Money out ${gbp(out)}, money in ${gbp(inn)}. `;
  summary += fresh.length === r.transactions.length ? "All are new." :
    `${fresh.length} new, ${r.transactions.length - fresh.length} already added before (they'll be skipped).`;
  if (r.skipped.length) summary += ` ${r.skipped.length} line(s) without a date or amount were ignored.`;
  $("imp-summary").textContent = summary;
  $("imp-flex").hidden = !r.flexCount;
  $("imp-flex").textContent = `${r.flexCount} of these look like Monzo Flex payments and will be filed under Monzo Flex.`;
  const acct = vault.data.accounts.find((a) => a.id === accountId);
  $("imp-flip-row").hidden = acct.kind !== "credit";
  $("imp-flip").checked = flip === undefined ? false : flip !== r.suggestedFlip;
  $("imp-sample").replaceChildren(...r.transactions.slice(0, 6).map((t) => txItem(t)));
  $("imp-confirm").textContent = fresh.length ? `Add ${fresh.length} transaction${fresh.length === 1 ? "" : "s"}` : "Nothing new to add";
  $("imp-confirm").disabled = !fresh.length;
  $("imp-preview").hidden = false;
}

$("imp-file").addEventListener("change", () => previewImport().catch((e) => { $("imp-error").textContent = e.message; }));
$("imp-account").addEventListener("change", () => { if ($("imp-file").files[0]) previewImport(); });
$("imp-flip").addEventListener("change", () => {
  if (!pending?.result) return;
  // The box means "the opposite of what I guessed".
  pending.flip = $("imp-flip").checked ? !pending.result.suggestedFlip : pending.result.suggestedFlip;
  showPreview();
});
$("imp-cancel").addEventListener("click", resetImport);
$("imp-another").addEventListener("click", resetImport);
$("imp-confirm").addEventListener("click", async () => {
  if (!pending?.result) return;
  $("imp-confirm").disabled = true;
  try {
    const { added, duplicates } = mergeTransactions(vault.data.transactions, pending.result.transactions);
    classifyAll(vault.data.transactions, vault.data.accounts);
    await vault.save();
    $("imp-preview").hidden = true;
    $("imp-done").hidden = false;
    $("imp-done-text").textContent = `Added ${added} transaction${added === 1 ? "" : "s"}` + (duplicates ? ` (skipped ${duplicates} already there).` : ".");
    pending = null;
    $("imp-file").value = "";
  } catch (e) {
    $("imp-error").textContent = "Couldn't save: " + e.message;
  } finally {
    $("imp-confirm").disabled = false;
  }
});
$("imp-backup").addEventListener("click", () => saveBackup($("imp-done-text")));

// ---- transactions list ----------------------------------------------------
function renderTxFilters() {
  const sel = $("tx-account");
  const cur = sel.value;
  sel.replaceChildren(new Option("All accounts", ""), ...vault.data.accounts.map((a) => new Option(a.name, a.id, false, a.id === cur)));
}

function renderTxList() {
  const q = $("tx-search").value.trim().toLowerCase();
  const acct = $("tx-account").value;
  const list = vault.data.transactions.filter((t) => (!acct || t.accountId === acct) && (!q || t.description.toLowerCase().includes(q)));
  const shown = list.slice(0, 200);
  const out = list.filter((t) => t.pence < 0).reduce((s, t) => s - t.pence, 0);
  $("tx-summary").textContent = list.length
    ? `${list.length} transactions · money out ${gbp(out)}` + (list.length > shown.length ? ` · showing the latest ${shown.length}` : "") + ". Tap the label under one to correct it."
    : "No transactions yet. Use \"Add statement\" first.";
  $("tx-list").replaceChildren(...shown.map((t) => txItem(t, { editable: true })));
}
$("tx-search").addEventListener("input", renderTxList);
$("tx-account").addEventListener("change", renderTxList);

function renderSettings() {
  const s = vault.data.settings;
  $("idle-lock").replaceChildren(...IDLE_CHOICES.map((m) => new Option(m === 1 ? "1 minute" : `${m} minutes`, m, false, m === s.idleLockMinutes)));
  $("bg-lock").replaceChildren(...BG_CHOICES.map(([v, t]) => new Option(t, v, false, v === s.backgroundLockSeconds)));
}

function switchTab(name) {
  for (const b of document.querySelectorAll(".tab")) b.classList.toggle("active", b.dataset.tab === name);
  for (const t of ["home", "import", "tx", "settings"]) $("tab-" + t).hidden = name !== t;
  if (name === "home") renderHome();
  if (name === "import") renderImportForm();
  if (name === "tx") { renderTxFilters(); renderTxList(); }
  if (name === "settings") renderSettings();
}

function enterApp() {
  markActive();
  for (const el of document.querySelectorAll("input[type=password]")) el.value = "";
  show("view-app");
  switchTab("home");
}

let restoreReturnTo = "view-setup";
function openRestore(from) {
  restoreReturnTo = from;
  $("restore-warning").hidden = from === "view-setup";
  $("restore-error").textContent = "";
  show("view-restore");
}

// ---- wiring ---------------------------------------------------------------
formHandler($("setup-form"), async () => {
  $("setup-error").textContent = "";
  if ($("setup-pw").value !== $("setup-pw2").value) { $("setup-error").textContent = "The two passwords don't match."; return; }
  try {
    await vault.create($("setup-pw").value);
    requestPersistence();
    enterApp();
  } catch (e) { $("setup-error").textContent = e.message; }
});

formHandler($("unlock-form"), async () => {
  $("unlock-error").textContent = "";
  try {
    await vault.unlock($("unlock-pw").value);
    failedAttempts = 0;
    enterApp();
  } catch (e) {
    if (e instanceof WrongPassword) {
      failedAttempts++;
      await sleep(Math.min(250 * 2 ** failedAttempts, 15_000));
    }
    $("unlock-error").textContent = e.message;
  }
});

$("show-restore").addEventListener("click", () => openRestore("view-setup"));
$("settings-restore").addEventListener("click", () => openRestore("view-app"));
$("restore-cancel").addEventListener("click", () => (restoreReturnTo === "view-app" ? enterApp() : show(restoreReturnTo)));

formHandler($("restore-form"), async () => {
  $("restore-error").textContent = "";
  const file = $("restore-file").files[0];
  if (!file) { $("restore-error").textContent = "Pick a backup file first."; return; }
  try {
    await vault.restore(await file.text(), $("restore-pw").value);
    requestPersistence();
    $("restore-file").value = "";
    enterApp();
  } catch (e) { $("restore-error").textContent = e.message; }
});

$("lock-btn").addEventListener("click", () => lockNow("Locked."));
for (const b of document.querySelectorAll(".tab")) b.addEventListener("click", () => switchTab(b.dataset.tab));

async function saveLockSettings() {
  await vault.updateSettings({
    idleLockMinutes: Number($("idle-lock").value),
    backgroundLockSeconds: Number($("bg-lock").value),
  });
  $("lock-saved").textContent = "Saved";
  setTimeout(() => { $("lock-saved").textContent = ""; }, 2000);
}
$("idle-lock").addEventListener("change", saveLockSettings);
$("bg-lock").addEventListener("change", saveLockSettings);

async function saveBackup(statusEl) {
  const name = `spending-insights-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([vault.backupJson()], name, { type: "application/json" });
  // On iPhone the share sheet lets you pick "Save to Files" (or iCloud Drive).
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: "Spending Insights backup" });
      statusEl.textContent = "Backup ready. Choose \"Save to Files\" if you haven't.";
      return;
    }
  } catch (e) {
    if (e.name === "AbortError") return;
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  statusEl.textContent = `Saved as ${name}.`;
}
$("backup-btn").addEventListener("click", () => saveBackup($("backup-status")));

formHandler($("pw-form"), async () => {
  $("pw-error").textContent = ""; $("pw-ok").textContent = "";
  if ($("pw-new").value !== $("pw-new2").value) { $("pw-error").textContent = "The two new passwords don't match."; return; }
  try {
    await vault.changePassword($("pw-old").value, $("pw-new").value);
    for (const id of ["pw-old", "pw-new", "pw-new2"]) $(id).value = "";
    $("pw-ok").textContent = "Password changed. Save a new backup so it uses the new password.";
  } catch (e) {
    $("pw-error").textContent = e instanceof WrongPassword ? "Current password is wrong." : e.message;
  }
});

// ---- start ----------------------------------------------------------------
if ("serviceWorker" in navigator) {
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).catch(() => {});
}
$("install-banner").hidden = isInstalled();

(async () => {
  const reason = sessionStorage.getItem("lockReason");
  sessionStorage.removeItem("lockReason");
  try {
    if (await vault.exists()) {
      $("unlock-reason").textContent = reason || "";
      show("view-unlock");
    } else {
      show("view-setup");
    }
  } catch {
    $("view-loading").textContent = "This browser is blocking storage. If you're in Private Browsing, switch it off.";
  }
})();
