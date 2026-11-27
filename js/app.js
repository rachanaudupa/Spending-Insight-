// The screens. Everything runs on the phone; nothing is sent anywhere.
import { Vault } from "./vault.js";
import { idbStore, requestPersistence } from "./store.js";
import { WrongPassword } from "./crypto.js";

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
function renderHome() {
  $("account-list").replaceChildren(...vault.data.accounts.map((a) => {
    const li = document.createElement("li");
    li.textContent = a.name + " ";
    const k = document.createElement("small");
    k.textContent = a.kind === "bank" ? "bank" : "credit";
    li.append(k);
    return li;
  }));
  const n = vault.data.transactions.length;
  $("tx-count").textContent = `${n} transaction${n === 1 ? "" : "s"} stored.`;
}

function renderSettings() {
  const s = vault.data.settings;
  $("idle-lock").replaceChildren(...IDLE_CHOICES.map((m) => new Option(m === 1 ? "1 minute" : `${m} minutes`, m, false, m === s.idleLockMinutes)));
  $("bg-lock").replaceChildren(...BG_CHOICES.map(([v, t]) => new Option(t, v, false, v === s.backgroundLockSeconds)));
}

function switchTab(name) {
  for (const b of document.querySelectorAll(".tab")) b.classList.toggle("active", b.dataset.tab === name);
  $("tab-home").hidden = name !== "home";
  $("tab-settings").hidden = name !== "settings";
  if (name === "settings") renderSettings();
}

function enterApp() {
  markActive();
  for (const el of document.querySelectorAll("input[type=password]")) el.value = "";
  show("view-app");
  switchTab("home");
  renderHome();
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

$("backup-btn").addEventListener("click", async () => {
  const name = `spending-insights-backup-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([vault.backupJson()], name, { type: "application/json" });
  // On iPhone the share sheet lets you pick "Save to Files" (or iCloud Drive).
  try {
    if (navigator.canShare?.({ files: [file] })) {
      await navigator.share({ files: [file], title: "Spending Insights backup" });
      $("backup-status").textContent = "Backup ready. Choose \"Save to Files\" if you haven't.";
      return;
    }
  } catch (e) {
    if (e.name === "AbortError") return;
  }
  const url = URL.createObjectURL(file);
  const a = Object.assign(document.createElement("a"), { href: url, download: name });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  $("backup-status").textContent = `Saved as ${name}.`;
});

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
