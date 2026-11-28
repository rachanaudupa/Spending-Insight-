// The screens. Everything runs on the phone; nothing is sent anywhere.
import { Vault } from "./vault.js";
import { idbStore, requestPersistence } from "./store.js";
import { WrongPassword } from "./crypto.js";
import { readStatement, readPdfStatement, mergeTransactions, layoutPreview } from "./importers.js";
import { pdfToLines } from "./pdf.js";
import { bioAvailable, createBio, bioSecret } from "./bio.js";
import { classifyAll, countsAsSpending } from "./transfers.js";
import { CATEGORIES, CATEGORY_ICON, categoriseAll, learnCategory } from "./categories.js";
import {
  averages, monthSummary, monthsWithData, findRecurring, goalStatus, buildTips, budgetStatus, suggestBudgets,
  weddingPaid, loanPayoff, buckets, topMerchants, buildPlan, spendValue,
  payPeriods, rangeSummary, findLeaks, weekFun, dueDates, daysBetween, subscriptionFlags, loanNow, addMonths, makePlan, planStatus, suggestPlans, safeToSpend,
  GROUPS, GROUP_ICON, GROUP_DEFAULT_CATEGORY, balanceNow, potNow, groupOf, groupOfCategory, groupTotals, weeklyBudget, groupShares,
} from "./insights.js";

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

function refreshDerived() {
  classifyAll(vault.data.transactions, vault.data.accounts);
  categoriseAll(vault.data.transactions, vault.data.categoryRules);
}

const todayIso = () => new Date().toISOString().slice(0, 10);
const el = (tag, cls, text) => { const e = document.createElement(tag); if (cls) e.className = cls; if (text !== undefined) e.textContent = text; return e; };

function accountsWithData() {
  return new Set(vault.data.transactions.map((t) => t.accountId));
}

const icon = (cat) => CATEGORY_ICON[cat] || "•";
const monthName = (m, opts = { month: "long", year: "numeric" }) => new Date(m + "-01T12:00:00Z").toLocaleDateString("en-GB", opts);

// ---- effects ----------------------------------------------------------------
const reduceMotion = () => window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
const signed0 = (p) => (p < 0 ? "-" : "") + gbp0(p);
const shortDate = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const dayName = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

/** Numbers that roll up to their new value. */
function countUp(node, pence, fmt = signed0) {
  const from = Number(node.dataset.v || 0);
  node.dataset.v = pence;
  if (reduceMotion() || from === pence) { node.textContent = fmt(pence); return; }
  const t0 = performance.now(), dur = 700;
  const step = (now) => {
    const k = Math.min(1, (now - t0) / dur);
    const e = 1 - Math.pow(1 - k, 3);
    node.textContent = fmt(Math.round(from + (pence - from) * e));
    if (k < 1) requestAnimationFrame(step);
  };
  requestAnimationFrame(step);
}

/** Bars that grow in. */
function fillBar(bar, pct) {
  const span = bar.firstElementChild || bar.appendChild(el("span"));
  const w = Math.max(0, Math.min(100, pct)) + "%";
  if (reduceMotion()) { span.style.width = w; return; }
  span.style.width = "0%";
  requestAnimationFrame(() => requestAnimationFrame(() => { span.style.width = w; }));
}

const SVG = "http://www.w3.org/2000/svg";
function ring(pct, label, value, color) {
  const box = el("div", "ring");
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", "0 0 100 100");
  const r = 42, c = 2 * Math.PI * r;
  const track = document.createElementNS(SVG, "circle");
  for (const [k, v] of [["cx", 50], ["cy", 50], ["r", r], ["class", "ring-track"]]) track.setAttribute(k, v);
  const arc = document.createElementNS(SVG, "circle");
  for (const [k, v] of [["cx", 50], ["cy", 50], ["r", r], ["class", "ring-arc"], ["stroke-dasharray", c], ["stroke-dashoffset", c], ["transform", "rotate(-90 50 50)"]]) arc.setAttribute(k, v);
  arc.style.stroke = color;
  arc.style.filter = `drop-shadow(0 0 6px ${color})`;
  svg.append(track, arc);
  const mid = el("div", "ring-mid");
  mid.append(el("b", "", Math.round(Math.max(0, Math.min(100, pct))) + "%"));
  box.append(svg, mid, el("div", "ring-label", label), el("div", "ring-value", value));
  const off = c * (1 - Math.max(0, Math.min(1, pct / 100)));
  if (reduceMotion()) arc.setAttribute("stroke-dashoffset", off);
  else requestAnimationFrame(() => requestAnimationFrame(() => arc.setAttribute("stroke-dashoffset", off)));
  return box;
}

/** Cards slide in one after another when a screen opens. */
function stagger(pane) {
  if (reduceMotion()) return;
  [...pane.children].forEach((c, i) => {
    c.classList.remove("enter");
    void c.offsetWidth;
    c.style.setProperty("--i", i);
    c.classList.add("enter");
  });
}

// A little "tap" feel: a quick vibration where the phone supports it.
document.addEventListener("pointerdown", (e) => {
  if (e.target.closest("button, .tap") && navigator.vibrate) navigator.vibrate(8);
}, { passive: true });

// ---- shared numbers ---------------------------------------------------------
function core() {
  const txs = vault.data.transactions;
  const withData = accountsWithData();
  const today = todayIso();
  const avg = txs.length ? averages(txs, withData) : null;
  const recurring = txs.length ? findRecurring(txs, withData) : [];
  return { txs, withData, today, avg, recurring };
}

function goalNumbers(withData) {
  const txs = vault.data.transactions;
  const g = goalNow();
  const paid = weddingPaid(txs, withData);
  const avg = txs.length ? averages(txs, withData) : null;
  const st = avg ? goalStatus(g, avg, todayIso(), paid) : null;
  return { g, paid, avg, st, progress: g.saved + paid };
}

// ---- HOME: four plain blocks ------------------------------------------------
const weddingPot = () => potNow(vault.data.savings.wedding, vault.data.transactions, true);
const emergencyPot = () => potNow(vault.data.savings.emergency, vault.data.transactions, false);
const goalNow = () => ({ ...vault.data.goal, saved: weddingPot() });

function moneyAccounts(txs) {
  return ["monzo", "lloyds"].map((id) => ({ id, name: accountName(id), now: balanceNow(id, txs, vault.data.balances[id]), has: txs.some((t) => t.accountId === id) }));
}

function oweItems(txs) {
  const today = todayIso();
  const items = [];
  const cap = vault.data.balances["capital-one"];
  if (cap) {
    const after = txs.filter((t) => t.accountId === "capital-one" && t.date > cap.asOf).reduce((s, t) => s + t.pence, 0);
    items.push({ name: "Capital One", pence: Math.max(0, cap.pence - after) });
  }
  const flexTx = txs.filter((t) => t.accountId === "monzo-flex");
  if (flexTx.length) items.push({ name: "Monzo Flex", pence: Math.max(0, -flexTx.reduce((s, t) => s + t.pence, 0)), approx: true });
  const kl = vault.data.plans.reduce((s, pl) => s + planStatus(pl, today).left, 0);
  if (kl > 0) items.push({ name: "Klarna", pence: kl });
  const ln = loanNow(loanFigures(), txs, today);
  if (ln) items.push({ name: "Education loan", pence: ln.pence, note: inr(ln.inr), approx: true });
  return items;
}

function renderHome() {
  const { txs, withData, today, avg, recurring } = core();
  renderSetup(txs);

  // 1. Money in your accounts
  const accts = moneyAccounts(txs);
  const known = accts.filter((a) => a.now);
  const total = known.reduce((s, a) => s + a.now.pence, 0);
  countUp($("money-total"), total);
  $("money-total").classList.toggle("neg", total < 0);
  const missing = accts.filter((a) => !a.now).map((a) => a.name);
  $("money-note").textContent = missing.length ? `${known.length ? known.map((a) => a.name).join(" + ") + ". " : ""}Add your ${missing.join(" and ")} balance to see the full total.` : "Monzo + Lloyds. Tap to see each.";
  $("money-list").replaceChildren(...accts.map((a) => {
    const li = el("li");
    li.append(el("span", "", a.name + (a.now ? ` · as of ${shortDate(a.now.moved ? (txs.find((t) => t.accountId === a.id)?.date || a.now.asOf) : a.now.asOf)}` : "")), el("span", "", a.now ? gbp(a.now.pence) : "not set"));
    return li;
  }), (() => { const li = el("li"); const b = el("button", "link", "Change balances"); b.type = "button"; b.addEventListener("click", (e) => { e.stopPropagation(); renderSetup(txs, true); }); li.append(b); return li; })());

  // 2. You owe
  const owe = oweItems(txs);
  const oweTotal = owe.reduce((s, x) => s + x.pence, 0);
  countUp($("owe-total"), oweTotal, gbp0);
  const cardsOnly = owe.filter((x) => x.name !== "Education loan").reduce((s, x) => s + x.pence, 0);
  $("owe-note").textContent = owe.length ? `Cards and Klarna ${gbp0(cardsOnly)} · loan ${gbp0(oweTotal - cardsOnly)}. Tap to see each.` : "Nothing found yet.";
  $("owe-list").replaceChildren(...owe.map((x) => {
    const li = el("li"); li.append(el("span", "", x.name + (x.note ? ` (${x.note})` : "")), el("span", "", (x.approx ? "≈ " : "") + gbp(x.pence))); return li;
  }));

  // 3. Your savings
  const wPot = weddingPot(), ePot = emergencyPot();
  countUp($("save-total"), wPot + ePot, gbp0);
  const plan = txs.length ? buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: loanFigures(), goal: null, todayIso: today }) : null;
  const saveRow = (label, have, goal, color) => {
    const d = el("div", "save-row");
    const top = el("div", "group-top");
    top.append(el("span", "group-name", label), el("span", "group-val", goal ? `${gbp0(have)} of ${gbp0(goal)}` : gbp0(have)));
    const bar = el("div", "progress"); bar.append(el("span")); bar.firstElementChild.style.background = color;
    d.append(top, bar);
    fillBar(bar, goal ? (have / goal) * 100 : 0);
    return d;
  };
  $("save-list").replaceChildren(
    saveRow("💍 Wedding pot", wPot, vault.data.goal.target, "linear-gradient(90deg,#c48bff,#8b7cff)"),
    saveRow("🛟 Emergency fund", ePot, plan?.emergency3 || 0, "linear-gradient(90deg,#3fd0c9,#338ced)"),
  );

  // 4. Safe to spend this week
  if (!txs.length) {
    $("hero-big").textContent = "—"; $("hero-big").dataset.v = 0;
    $("hero-sub").textContent = "Tap ＋ at the top to add a statement.";
    $("hero-foot").textContent = "";
    fillBar($("hero-bar"), 0);
    $("card-bills").hidden = true;
    renderNudges(txs, withData, today);
    stagger($("tab-home"));
    return;
  }
  $("card-bills").hidden = false;
  const p = payPeriods(txs, today)[0];
  const wb = weeklyBudget({ txs, withData, period: p, todayIso: today, recurring, plans: vault.data.plans, avgIncome: Math.round(avg.income), avgShares: groupShares(txs, avg.months, withData) });
  const over = wb.leftThisWeek < 0;
  countUp($("hero-big"), wb.leftThisWeek);
  $("hero-big").classList.toggle("neg", over);
  $("hero-sub").textContent = over ? `You're over this week's ${gbp0(wb.budget)}.` : `left of ${gbp0(wb.budget)} this week (Sun–Sat)`;
  $("hero-bar").classList.toggle("over", over);
  fillBar($("hero-bar"), wb.budget ? (wb.spentThisWeek / wb.budget) * 100 : 100);
  const stale = daysBetween(txs[0].date, today);
  $("hero-foot").textContent = [
    `Rent, loan and bills are already taken off.` + (wb.daysToPayday != null ? ` Payday in ${wb.daysToPayday} days.` : ""),
    stale > 3 ? `Your newest statement goes up to ${shortDate(txs[0].date)}.` : "",
  ].filter(Boolean).join(" ");
  $("week-groups").replaceChildren(...wb.split.filter((g) => g.budget > 0 || g.spent > 0).map((g) => groupRow(g.group, g.spent, g.budget, `${gbp0(g.spent)} of ${gbp0(g.budget)}`,
    (e) => { e.stopPropagation(); openTx({ group: g.group, from: wb.week.from, to: wb.week.to, title: `${g.group} this week` }); })));

  renderNudges(txs, withData, today);

  // Coming up before payday.
  const due = dueDates(txs, vault.data.balances, today, vault.data.plans).filter((d) => d.source !== "plan");
  const items = [
    ...wb.toCome.map((x) => ({ name: x.name, date: x.date, pence: x.pence })),
    ...due.map((d) => ({ name: `${accountName(d.account)} payment`, date: d.date, pence: d.full ?? d.amount })),
  ].sort((a, b) => (a.date < b.date ? -1 : 1)).slice(0, 5);
  $("bills-total").textContent = items.length ? gbp0(items.reduce((s, x) => s + (x.pence || 0), 0)) : "";
  $("bills-list").replaceChildren(...(items.length ? items.map((x) => {
    const li = el("li");
    const n = daysBetween(today, x.date);
    if (n <= 3) li.className = "urgent";
    li.append(el("span", "", `${x.name} · ${n <= 0 ? "today" : n === 1 ? "tomorrow" : dayName(x.date)}`), el("span", "", x.pence ? gbp(x.pence) : ""));
    return li;
  }) : [el("li", "muted small", "Nothing due before payday.")]));
  stagger($("tab-home"));
}

// Tap a block to open or close its details.
for (const [blk, detail] of [["blk-money", "money-list"], ["blk-owe", "owe-list"], ["blk-week", "week-detail"]]) {
  $(blk).addEventListener("click", () => { const d = $(detail); d.hidden = !d.hidden; $(blk).classList.toggle("open", !d.hidden); });
}
$("blk-save").addEventListener("click", () => switchTab("settings", { open: "goals" }));

// One-time: balances the statements can't give.
function renderSetup(txs, force = false) {
  const accts = moneyAccounts(txs);
  const fields = [];
  for (const a of accts) if (force || (!a.now && a.has)) fields.push([`bal-${a.id}`, `${a.name} balance now (£)`, a.now ? a.now.pence : null]);
  if (force || !vault.data.savings.wedding) fields.push(["sav-wedding", "Wedding pot now (£)", vault.data.savings.wedding ? weddingPot() : null]);
  if (force || !vault.data.savings.emergency) fields.push(["sav-emergency", "Emergency savings now (£)", vault.data.savings.emergency ? emergencyPot() : null]);
  const skippedRecently = vault.data.settings.setupSkipped && daysBetween(vault.data.settings.setupSkipped, todayIso()) < 7;
  const show = txs.length > 0 && fields.length > 0 && (force || !skippedRecently);
  $("setup-balances").hidden = !show;
  if (!show) return;
  $("setup-fields").replaceChildren(...fields.map(([id, label, v]) => {
    const l = el("label", "", label);
    const i = el("input"); i.type = "number"; i.step = "0.01"; i.inputMode = "decimal"; i.id = id; i.placeholder = "0";
    if (v != null) i.value = (v / 100).toFixed(2);
    l.append(i); return l;
  }));
  if (force) $("setup-balances").scrollIntoView({ behavior: "smooth" });
}
$("setup-save").addEventListener("click", async () => {
  const today = todayIso();
  const val = (id) => { const i = $(id); if (!i || i.value === "") return null; const n = Number(i.value); return Number.isFinite(n) ? Math.round(n * 100) : null; };
  for (const id of ["monzo", "lloyds"]) { const v = val(`bal-${id}`); if (v !== null) vault.data.balances[id] = { pence: v, asOf: today }; }
  const w = val("sav-wedding"), e = val("sav-emergency");
  if (w !== null) vault.data.savings.wedding = { pence: Math.max(0, w), asOf: today };
  else if (!vault.data.savings.wedding && $("sav-wedding")) vault.data.savings.wedding = { pence: 0, asOf: today };
  if (e !== null) vault.data.savings.emergency = { pence: Math.max(0, e), asOf: today };
  else if (!vault.data.savings.emergency && $("sav-emergency")) vault.data.savings.emergency = { pence: 0, asOf: today };
  await vault.save();
  $("setup-balances").hidden = true;
  renderHome();
});
$("setup-skip").addEventListener("click", async () => {
  vault.data.settings.setupSkipped = todayIso();
  await vault.save();
  $("setup-balances").hidden = true;
});

function groupRow(group, value, of, right, onClick, extra) {
  const li = el("li", "group-row tap");
  const top = el("div", "group-top");
  top.append(el("span", "group-icon", GROUP_ICON[group]), el("span", "group-name", group), el("span", "group-val", right));
  if (extra) top.append(extra);
  const bar = el("div", "progress" + (of && value > of ? " over" : ""));
  bar.append(el("span"));
  li.append(top, bar);
  fillBar(bar, of ? (value / of) * 100 : 0);
  if (onClick) li.addEventListener("click", onClick);
  return li;
}

// Small cards at the top, only when there's something to do.
function nudge(cls, text, buttons = []) {
  const n = el("div", "card nudge " + cls);
  n.append(el("div", "", text));
  if (buttons.length) {
    const row = el("div", "btn-row");
    for (const [label, fn, style] of buttons) { const b = el("button", style || "secondary", label); b.type = "button"; b.addEventListener("click", fn); row.append(b); }
    n.append(row);
  }
  return n;
}

const unsortedList = () => vault.data.transactions.filter((t) => (t.kind === "spend" || t.kind === "repayment") && t.pence < 0 && !t.categoryByUser && ["Other", "Sent to India"].includes(t.category) && !t.repaysAccount);

function renderNudges(txs, withData, today) {
  const box = $("nudges");
  const out = [];
  if (!txs.length) { box.replaceChildren(); return; }
  // Weekly recap (Sunday to Tuesday), about last week.
  const p = payPeriods(txs, today)[0];
  const { avg, recurring } = core();
  const wb = weeklyBudget({ txs, withData, period: p, todayIso: today, recurring, plans: vault.data.plans, avgIncome: Math.round(avg.income), avgShares: groupShares(txs, avg.months, withData) });
  const lw = wb.lastWeek;
  const dow = new Date(today + "T00:00:00Z").getUTCDay();
  if (lw && dow <= 2 && vault.data.settings.recapSeen !== lw.start) {
    const text = lw.leftover >= 0
      ? `🎉 Last week: ${gbp0(lw.spent)} spent, ${gbp0(lw.leftover)} under budget. Move it to your wedding pot.`
      : `Last week: ${gbp0(-lw.leftover)} over. It's spread over the weeks left, so each is a bit smaller.`;
    out.push(nudge("recap", text, [["Got it", async () => { vault.data.settings.recapSeen = lw.start; await vault.save(); renderHome(); }]]));
  }
  // Statements reminder.
  const lastImport = txs.reduce((m, t) => (t.importedAt && t.importedAt > m ? t.importedAt : m), "").slice(0, 10) || txs[0].date;
  if (daysBetween(lastImport, today) >= 28 || daysBetween(txs[0].date, today) >= 35) {
    out.push(nudge("reminder", `📬 Time to add this month's statements. Latest: ${shortDate(txs[0].date)}.`, [["Add now", () => switchTab("import")]]));
  }
  // Quick sort.
  const n = unsortedList().length;
  if (n) out.push(nudge("sort", `🧩 ${n} payment${n === 1 ? "" : "s"} to sort.`, [["Sort now", openSorter]]));
  // Klarna plans spotted in the bank statements.
  for (const s2 of suggestPlans(txs, vault.data.plans, vault.data.plansDismissed).slice(0, 2)) {
    const left = s2.instalments.slice(s2.seen);
    out.push(nudge("klarna", `🛍️ Klarna ${s2.name}: Pay in 3? ${left.length === 1 ? "One payment" : left.length + " payments"} of ${gbp(left[0].pence)} left.`, [
      ["Yes, add it", async () => { const { seen, ...plan } = s2; vault.data.plans.push(plan); await vault.save(); renderHome(); }],
      ["No", async () => { vault.data.plansDismissed[s2.id] = true; await vault.save(); renderHome(); }, "link"],
    ]));
  }
  box.replaceChildren(...out);
}

// ---- QUICK SORT -------------------------------------------------------------
let sortQueue = [];
function openSorter() {
  sortQueue = unsortedList();
  $("sorter").hidden = false;
  requestAnimationFrame(() => $("sorter").classList.add("open"));
  showSortCard();
}
function closeSorter() {
  $("sorter").classList.remove("open");
  setTimeout(() => { $("sorter").hidden = true; rerender(); }, reduceMotion() ? 0 : 250);
}
function showSortCard() {
  const t = sortQueue[0];
  const card = $("sort-card");
  card.classList.remove("fly-left", "fly-up");
  card.style.transform = "";
  if (!t) {
    $("sort-amt").textContent = "All sorted ✨";
    $("sort-desc").textContent = "";
    $("sort-meta").textContent = "";
    $("sort-count").textContent = "";
    $("sort-chips").replaceChildren();
    return;
  }
  $("sort-count").textContent = `${sortQueue.length} left`;
  $("sort-amt").textContent = gbp(-t.pence);
  $("sort-desc").textContent = t.description;
  $("sort-meta").textContent = `${fmtDate(t.date)} · ${accountName(t.accountId)}`;
  const india = t.category === "Sent to India";
  const choices = india
    ? [["💍 Wedding", "Wedding"], ["🎓 Loan", "Education loan"], ["📦 Other", "Other"]]
    : GROUPS.map((g) => [`${GROUP_ICON[g]} ${g}`, GROUP_DEFAULT_CATEGORY[g]]);
  $("sort-chips").replaceChildren(...choices.map(([label, cat]) => {
    const b = el("button", "chip-btn", label);
    b.type = "button";
    b.addEventListener("click", () => sortAs(t, cat));
    return b;
  }));
}
async function sortAs(t, cat) {
  learnCategory(t, cat, vault.data.categoryRules);
  refreshDerived();
  await vault.save();
  flyNext("fly-up");
}
function flyNext(cls) {
  const card = $("sort-card");
  card.classList.add(cls);
  setTimeout(() => { sortQueue = unsortedList().filter((x) => !skipped.has(x)); showSortCard(); }, reduceMotion() ? 0 : 220);
}
const skipped = new Set();
{
  // Swipe left to skip.
  const card = $("sort-card");
  let x0 = null;
  card.addEventListener("pointerdown", (e) => { x0 = e.clientX; card.setPointerCapture(e.pointerId); });
  card.addEventListener("pointermove", (e) => { if (x0 !== null) card.style.transform = `translateX(${Math.min(0, e.clientX - x0)}px) rotate(${Math.min(0, e.clientX - x0) / 30}deg)`; });
  const end = (e) => {
    if (x0 === null) return;
    const dx = e.clientX - x0; x0 = null;
    if (dx < -80 && sortQueue[0]) { skipped.add(sortQueue[0]); flyNext("fly-left"); } else card.style.transform = "";
  };
  card.addEventListener("pointerup", end);
  card.addEventListener("pointercancel", end);
  $("sort-close").addEventListener("click", closeSorter);
  $("sorter").addEventListener("click", (e) => { if (e.target === $("sorter")) closeSorter(); });
}

// ---- MONTHS -----------------------------------------------------------------
let selectedStart = null;
function periodName(p) {
  if (p.partialStart) return `Before ${shortDate(p.nextPayday)} payday`;
  const mid = new Date((Date.parse(p.start + "T00:00:00Z") + Date.parse(p.end + "T00:00:00Z")) / 2).toISOString().slice(0, 7);
  return monthName(mid, { month: "long", year: "numeric" });
}
function renderMonths() {
  const { txs, withData, today } = core();
  const periods = payPeriods(txs, today);
  if (!selectedStart || !periods.some((q) => q.start === selectedStart)) selectedStart = periods[0]?.start ?? null;
  const idx = periods.findIndex((q) => q.start === selectedStart);
  const p = periods[idx];
  $("m-prev").disabled = idx < 0 || idx >= periods.length - 1;
  $("m-next").disabled = idx <= 0;
  if (!p) {
    $("mo-title").textContent = "No months yet";
    $("mo-sub").textContent = "";
    $("mo-groups").replaceChildren();
    stagger($("tab-months"));
    return;
  }
  const prev = periods[idx + 1];
  const sum = rangeSummary(txs, p.start, p.end, withData);
  const g = groupTotals(txs, p.start, p.end, withData);
  const pg = prev ? groupTotals(txs, prev.start, prev.end, withData) : null;
  const psum = prev ? rangeSummary(txs, prev.start, prev.end, withData) : null;
  $("mo-title").textContent = periodName(p);
  $("mo-sub").textContent = p.byPay ? `${shortDate(p.start)} – ${shortDate(p.end)}${p.complete ? "" : " · so far"}` : (p.complete ? "" : "so far");
  countUp($("mo-spent"), sum.spent, gbp0);
  countUp($("mo-in"), sum.income, gbp0);
  countUp($("mo-kept"), sum.income - sum.spent);
  $("mo-kept").classList.toggle("neg", sum.income - sum.spent < 0);
  if (psum) {
    const d = sum.spent - psum.spent;
    $("mo-vs").textContent = Math.abs(d) < 500 ? "Same as last month" : `${gbp0(d)} ${d > 0 ? "more" : "less"} than last month`;
    $("mo-vs").className = "hero-sub " + (d > 500 ? "bad-text" : d < -500 ? "good-text" : "");
  } else { $("mo-vs").textContent = "First month in your statements"; $("mo-vs").className = "hero-sub"; }
  $("mo-vs-label").textContent = pg ? "vs last month" : "";
  const max = Math.max(1, ...Object.values(g));
  $("mo-groups").replaceChildren(...GROUPS.map((name) => {
    const v = g[name];
    let chip = null;
    if (pg) {
      const d = v - pg[name];
      chip = el("span", "delta " + (Math.abs(d) < 500 ? "same" : d > 0 ? "up" : "down"), Math.abs(d) < 500 ? "=" : `${d > 0 ? "▲" : "▼"} ${gbp0(d)}`);
    }
    return groupRow(name, v, max, gbp0(v), () => openTx({ group: name, from: p.start, to: p.end, title: `${name} · ${periodName(p)}` }), chip);
  }));
  stagger($("tab-months"));
}
function stepPeriod(delta) {
  const periods = payPeriods(vault.data.transactions, todayIso());
  const idx = periods.findIndex((q) => q.start === selectedStart);
  const next = periods[idx + delta];
  if (next) { selectedStart = next.start; renderMonths(); }
}
$("m-prev").addEventListener("click", () => stepPeriod(1));
$("m-next").addEventListener("click", () => stepPeriod(-1));

// ---- PLAN -------------------------------------------------------------------
const pct = (x) => Math.round(x * 100) + "%";
function futureValue(monthly, annualPct, years) {
  const r = annualPct / 100 / 12, n = years * 12;
  return monthly * ((Math.pow(1 + r, n) - 1) / r);
}
let skippedSteps = new Set();

function buildSteps({ txs, withData, avg, recurring, today }) {
  const { st, paid } = goalNumbers(withData);
  const p = buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: loanFigures(), goal: goalNow(), goalPaid: paid, todayIso: today, plans: vault.data.plans });
  const wedding = st && !st.done ? Math.round(st.perMonthNeeded / 500) * 500 : 0;
  const em = emergencyNumbers(p, txs);
  const flags = subscriptionFlags(recurring, txs, vault.data.subsKept).filter((f) => !f.kept);
  const top = p.merchants[0];
  const cardDebt = p.debts.filter((d) => d.name === "Capital One" || d.name === "Monzo Flex");
  return [
    { id: "pay-first", done: p.savingsRate >= 0.2, title: "Pay yourself first", number: gbp0(Math.max(p.target20, wedding)), unit: "a month",
      line: "Savings go out on payday. You live on the rest.",
      actions: [`Set a standing order from Lloyds for the day after payday.`] },
    { id: "wedding", done: !st || st.done || st.onTrack, title: "Fund the wedding", number: gbp0(st?.perMonthNeeded || 0), unit: "a month until Feb",
      line: st && !st.onTrack ? `You're ${gbp0(st.gap)} a month short.` : "Keep it in a pot. Don't touch it.",
      actions: ["Wedding pot first, every payday.", "Put bonuses and gifts straight in."] },
    { id: "cards", done: !cardDebt.length, title: "Clear the cards", number: gbp0(cardDebt.reduce((s, d) => s + (d.amount || 0), 0)), unit: "on cards",
      line: "Card interest is 25–35%. Clearing it beats any investment.",
      actions: ["Direct Debit for the full Capital One balance.", "No new Klarna or Flex plans."] },
    { id: "safety", done: em.have >= p.emergency3, title: "Build a safety net", number: gbp0(p.emergency3), unit: "= 3 months of bills",
      line: `You have ${gbp0(em.have)}. Starts after the wedding.`,
      actions: [`From March, move the ${gbp0(wedding || p.target20)} wedding money here.`] },
    { id: "leaks", done: p.lifestyleOver <= 0 || !top, title: "Plug your biggest leak", number: top ? gbp0(top.perYear) : "£0", unit: top ? `a year on ${top.name}` : "",
      line: top ? `A third less saves ${gbp0(top.perYear / 3)} a year.` : "",
      actions: top ? [`Set yourself a limit for ${top.name}.`] : [] },
    { id: "subs", done: !flags.length, title: "Check your subscriptions", number: gbp0(flags.reduce((s, f) => s + f.perYear, 0)), unit: "a year to check",
      line: "Not used last month? Cancel it today.", actions: ["Tap \"I use it\" below on the ones you keep."] },
    { id: "invest", done: false, title: "Make money work", number: gbp0(Math.max(5000, Math.round(p.income * 0.1 / 1000) * 1000)), unit: "a month, invested",
      line: `Could be ~${gbp0(futureValue(Math.max(5000, Math.round(p.income * 0.1 / 1000) * 1000), 6, 10))} in 10 years.`,
      actions: ["Get your full employer pension match.", "Stocks & Shares ISA, global index fund, monthly."] },
  ];
}

function renderPlanTab() {
  const { txs, withData, avg, recurring, today } = core();
  const box = $("next-step");
  box.replaceChildren();
  if (!txs.length) {
    box.append(el("div", "eyebrow", "Your plan"), el("div", "step-title", "Add statements first"), el("p", "muted", "Your next step shows up here."));
    $("leaks").replaceChildren(); $("subs").replaceChildren(); $("subs-total").textContent = "";
    stagger($("tab-advice"));
    return;
  }
  const steps = buildSteps({ txs, withData, avg, recurring, today });
  const doneIds = vault.data.stepsDone || {};
  const open = steps.filter((s) => !s.done && !doneIds[s.id]);
  const s = open.find((x) => !skippedSteps.has(x.id)) || open[0];
  if (!s) {
    box.append(el("div", "eyebrow", "Your plan"), el("div", "step-title", "All steps done 🎉"), el("p", "muted", "Keep the payday transfers going."));
  } else {
    const n = steps.indexOf(s) + 1;
    const dots = el("div", "step-dots");
    steps.forEach((x, i) => dots.append(el("i", x.done || doneIds[x.id] ? "done" : x === s ? "now" : "")));
    box.append(el("div", "eyebrow", `Next step · ${n} of ${steps.length}`), dots, el("div", "step-title", s.title));
    const num = el("div", "step-number"); num.append(s.number + " ", el("small", "", s.unit)); box.append(num);
    if (s.line) box.append(el("p", "step-line", s.line));
    if (s.actions.length) { const ul = el("ul", "do"); for (const a of s.actions) ul.append(el("li", "", a)); box.append(ul); }
    const row = el("div", "btn-row");
    const done = el("button", "", "Done ✓"); done.type = "button";
    done.addEventListener("click", async () => { vault.data.stepsDone = { ...doneIds, [s.id]: true }; await vault.save(); renderPlanTab(); });
    row.append(done);
    if (open.length > 1) {
      const later = el("button", "secondary", "Not now ›"); later.type = "button";
      later.addEventListener("click", () => { skippedSteps.add(s.id); if (open.every((x) => skippedSteps.has(x.id))) skippedSteps = new Set(); renderPlanTab(); });
      row.append(later);
    }
    box.append(row);
  }

  // Top 3 leaks (monthly average).
  const p = buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: loanFigures(), goal: null, todayIso: today });
  $("leaks").replaceChildren(...(p.merchants.length ? p.merchants.slice(0, 3).map((m) => {
    const li = el("li");
    const main = el("div", "tx-main");
    main.append(el("div", "tx-desc", m.name), el("div", "tx-meta", `${gbp0(m.perMonth)} a month`));
    li.append(el("div", "tx-icon", GROUP_ICON[groupOfCategory(m.category)]), main, el("div", "tx-amt", `${gbp0(m.perYear)}/yr`));
    return li;
  }) : [el("li", "muted small", "No leaks found.")]));

  // All subscriptions.
  const flags = subscriptionFlags(recurring, txs, vault.data.subsKept);
  $("subs-total").textContent = flags.length ? `${gbp0(flags.reduce((a, f) => a + f.perYear, 0))}/yr` : "";
  $("subs").replaceChildren(...(flags.length ? flags.map((f) => {
    const row = el("div", "sub-row" + (f.kept ? " kept" : ""));
    const top = el("div", "row");
    top.append(el("span", "", f.name), el("span", "muted", `${gbp(f.amount)} ${f.period === "monthly" ? "/mo" : f.period === "yearly" ? "/yr" : "/wk"}`));
    row.append(top);
    if (!f.kept && f.reasons.length) row.append(el("div", "why", f.reasons.join(" · ")));
    const btn = el("button", "secondary", f.kept ? "Undo" : "✓ I use it");
    btn.type = "button";
    btn.addEventListener("click", async () => {
      if (f.kept) delete vault.data.subsKept[f.key]; else vault.data.subsKept[f.key] = true;
      await vault.save(); renderPlanTab();
    });
    row.append(btn);
    return row;
  }) : [el("p", "muted small", "None found yet. Needs two months of statements.")]));
  stagger($("tab-advice"));
}

// ---- DETAILS (in Settings) --------------------------------------------------
function renderDetails() {
  const { txs, withData, avg, recurring } = core();
  const g = vault.data.goal;
  $("goal-title").textContent = g.name;
  $("goal-name").value = g.name;
  $("goal-target").value = g.target / 100;
  $("goal-date").value = g.date;
  $("goal-saved").value = (weddingPot() / 100).toFixed(2);
  const pot = txs.filter((t) => t.kind === "transfer" && /wedding/i.test(t.description)).reduce((s, t) => s - t.pence, 0);
  $("goal-pot-hint").textContent = pot > 0 ? `Your statements show ${gbp(pot)} moved into a wedding pot.` : "";
  const body = $("goal-body");
  body.replaceChildren();
  renderAccounts(txs);
  if (!txs.length) {
    body.append(el("p", "", `${gbp0(g.target)} by ${fmtDate(g.date)}.`));
    return;
  }
  const { st, paid, progress } = goalNumbers(withData);
  const amt = el("div", "hero-amount");
  amt.append(gbp0(Math.min(progress, g.target)) + " ", el("span", "hero-of", `of ${gbp0(g.target)} by ${fmtDate(g.date)}`));
  const meter = el("div", "meter big"); meter.append(el("span")); fillBar(meter, g.target ? (progress / g.target) * 100 : 0);
  body.append(amt, meter, el("div", "small muted", `${gbp0(paid)} paid + ${gbp0(weddingPot())} in the wedding pot.`));
  if (st && !st.done) body.append(el("div", "status " + (st.onTrack ? "good" : "bad"), st.onTrack ? `✓ On track: ${gbp0(st.perMonthNeeded)} a month.` : `Short ${gbp0(st.gap)} a month.`));
  renderLoan(txs, withData, avg);
  renderOwe(txs);
  renderEmergency(txs, withData, avg, recurring);
}

function renderAccounts(txs) {
  $("account-list").replaceChildren(...vault.data.accounts.map((a) => {
    const mine = txs.filter((t) => t.accountId === a.id);
    const li = el("li");
    const name = el("span", "", a.name + " ");
    name.append(el("small", "", a.kind === "bank" ? "bank" : "credit"));
    li.append(name, el("small", "", mine.length ? `${mine.length} · up to ${fmtDate(mine[0].date)}` : a.id === "klarna" ? "payments seen in Lloyds" : "no statement yet"));
    return li;
  }));
  const n = txs.length;
  $("tx-count").textContent = `${n} transaction${n === 1 ? "" : "s"} stored.`;
}

/** Re-draw whatever is on screen (after an edit). */
function renderAdvice() { rerender(); }

// Emergency savings: what you told the app, plus money moved into savings
// pots (not the wedding pot) in your statements.
function emergencyNumbers(p, txs) {
  return { have: emergencyPot(), pots: 0 };
}

function renderEmergency(txs, withData, avg, recurring) {
  const p = buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: loanFigures(), goal: null, todayIso: todayIso() });
  const em = emergencyNumbers(p, txs);
  $("emerg-saved").value = (emergencyPot() / 100).toFixed(2);
  const body = $("emerg-body");
  body.replaceChildren();
  const amt = el("div", "hero-amount");
  amt.append(gbp0(Math.min(em.have, p.emergency3)) + " ", el("span", "hero-of", `of ${gbp0(p.emergency3)} (3 months of must-pays)`));
  const meter = el("div", "meter big"); const fill = el("span"); fill.style.width = (p.emergency3 ? Math.min(100, (em.have / p.emergency3) * 100) : 0) + "%"; meter.append(fill);
  body.append(amt, meter);
  if (em.pots) body.append(el("div", "small muted", `Includes ${gbp0(em.pots)} moved into savings pots in your statements.`));
  body.append(el("div", "small", "Your next goal after the wedding. Starts filling from March."));
}
$("emerg-save").addEventListener("click", async () => {
  vault.data.savings.emergency = { pence: Math.max(0, Math.round(Number($("emerg-saved").value) * 100) || 0), asOf: todayIso() };
  await vault.save();
  $("emerg-edit").open = false;
  renderAdvice();
});

const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");
const ASSUMED_RATE = 10, ASSUMED_FX = 117;
function loanFigures() {
  const loan = vault.data.loan;
  return { ...loan, ratePct: loan.ratePct ?? ASSUMED_RATE, inrPerGbp: loan.inrPerGbp ?? ASSUMED_FX };
}

function renderLoan(txs, withData, avg) {
  const loan = vault.data.loan;
  const L = loanFigures();
  $("loan-balance").value = loan.balanceInr ?? "";
  $("loan-rate").value = loan.ratePct ?? "";
  $("loan-fx").value = loan.inrPerGbp ?? "";
  $("loan-rate").placeholder = `${ASSUMED_RATE} (assumed)`;
  $("loan-fx").placeholder = `${ASSUMED_FX} (assumed)`;
  const body = $("loan-body");
  body.replaceChildren();
  const now = loanNow(L, txs, todayIso());
  const monthly = Math.round(avg?.byCat?.["Education loan"] || 0) || 40000; // you told me about £400
  body.append(el("div", "hero-amount", inr(now?.inr ?? loan.balanceInr ?? 0)));
  body.append(el("div", "muted small", `left to pay, about ${gbp0(now?.pence ?? 0)}` + (now?.payments ? ` · ${now.payments} payment${now.payments === 1 ? "" : "s"} (${gbp0(now.paidSince)}) taken off since ${fmtDate(loan.asOf)}` : ` · as of ${fmtDate(loan.asOf)}`)));
  const off = loanPayoff(now?.pence ?? 0, L.ratePct, monthly);
  const grid = el("div", "loan-grid");
  const tile = (label, value) => { const d = el("div", "stat"); d.append(el("div", "stat-label", label), el("div", "stat-value", value)); return d; };
  grid.append(tile("You pay", `${gbp0(monthly)}/mo`), tile("Paid off", off ? monthName(addMonths(todayIso(), off.months).slice(0, 7), { month: "short", year: "numeric" }) : "never at this rate"));
  body.append(grid);
  const assumed = [loan.ratePct == null ? `${ASSUMED_RATE}% interest` : "", loan.inrPerGbp == null ? `₹${ASSUMED_FX} to £1` : ""].filter(Boolean);
  if (assumed.length) body.append(el("p", "small muted", `Assuming ${assumed.join(" and ")}. If yours is different, change it under "Loan details".`));
  if (!off) {
    body.append(el("p", "status bad", `At ${gbp0(monthly)} a month you're not covering the interest, so the loan isn't shrinking.`));
    return;
  }
  const years = (m) => (m >= 12 ? `${Math.floor(m / 12)} yr${m >= 24 ? "s" : ""} ${m % 12 ? (m % 12) + " mo" : ""}` : `${m} months`).trim();
  body.append(el("p", "small", `That's about ${years(off.months)}, with about ${inr((off.interest / 100) * L.inrPerGbp)} (${gbp0(off.interest)}) in interest.`));
  const extra = 10000;
  const faster = loanPayoff(now.pence, L.ratePct, monthly + extra);
  if (faster) {
    const saved = off.interest - faster.interest;
    body.append(el("p", "small", `Once the emergency fund is done: paying ${gbp0(extra)} more a month would finish it ${off.months - faster.months} months sooner and save about ${gbp0(saved)} in interest.`));
  }
}

function renderPlans(txs) {
  const box = $("plans-box");
  box.replaceChildren();
  const today = todayIso();
  const plans = vault.data.plans;
  for (const s2 of suggestPlans(txs, plans, vault.data.plansDismissed)) {
    const card = el("div", "warn small");
    const paid = s2.instalments.slice(0, s2.seen);
    const left = s2.instalments.slice(s2.seen);
    card.append(el("div", "", `Klarna ${s2.name}: your bank shows ${paid.map((i) => `${gbp(i.pence)} on ${shortDate(i.date)}`).join(" and ")}. Is this a Pay in 3 with ${left.length === 1 ? "one payment" : left.length + " payments"} of ${gbp(left[0].pence)} still to go?`));
    const row = el("div", "btn-row");
    const yes = el("button", "secondary", "Yes, add it"); yes.type = "button";
    const no = el("button", "link", "No"); no.type = "button";
    yes.addEventListener("click", async () => { const { seen, ...plan } = s2; plans.push(plan); await vault.save(); renderAdvice(); });
    no.addEventListener("click", async () => { vault.data.plansDismissed[s2.id] = true; await vault.save(); renderAdvice(); });
    row.append(yes, no);
    card.append(row);
    box.append(card);
  }
  const active = plans.map((pl) => ({ pl, st: planStatus(pl, today) })).sort((a, b) => (a.st.done - b.st.done) || ((a.st.next?.date || "") < (b.st.next?.date || "") ? -1 : 1));
  if (!active.length && !box.childElementCount) box.append(el("p", "muted small", "No plans yet. When your bank statements show Klarna payments, the app will offer to add them. You can also add one below."));
  for (const { pl, st } of active) {
    const d = el("div", "goal-status");
    const head = el("div", "tip-head");
    head.append(el("span", "", `${pl.name} · ${gbp(pl.total)}`), el("span", st.done ? "ok small" : "small", st.done ? "✓ Paid off" : `${gbp(st.left)} left`));
    d.append(head);
    const meter = el("div", "meter"); const fill = el("span"); fill.style.width = (pl.total ? (st.paid / pl.total) * 100 : 0) + "%"; meter.append(fill); d.append(meter);
    const ul = el("ul", "mini-list");
    for (const i of pl.instalments) {
      const li = el("li");
      li.append(el("span", "", `${i.date < today ? "✓" : "○"} ${fmtDate(i.date)}`), el("span", "", gbp(i.pence)));
      ul.append(li);
    }
    d.append(ul);
    const del = el("button", "danger-link", st.done ? "Remove" : "Remove plan"); del.type = "button";
    del.addEventListener("click", async () => { vault.data.plans = plans.filter((x) => x !== pl); await vault.save(); renderAdvice(); });
    d.append(del);
    box.append(d);
  }
}

$("plan-save").addEventListener("click", async () => {
  const name = $("plan-name").value.trim();
  const total = Math.round(Number($("plan-total").value) * 100);
  const first = $("plan-first").value;
  if (!name || !(total > 0) || !first) { $("plan-error").textContent = "Fill in the shop, the total and the first payment date."; return; }
  $("plan-error").textContent = "";
  vault.data.plans.push(makePlan({ name, total, count: Number($("plan-count").value), firstDate: first }));
  await vault.save();
  for (const id of ["plan-name", "plan-total", "plan-first"]) $(id).value = "";
  $("plan-add").open = false;
  renderAdvice();
});

function renderOwe(txs) {
  renderPlans(txs);
  const body = $("owe-body");
  body.replaceChildren();
  const ul = el("ul", "account-list");
  const row = (name, value, note) => {
    const li = el("li");
    const left = el("div");
    left.append(el("div", "", name));
    if (note) left.append(el("small", "", note));
    li.append(left, el("div", "tx-amt", value));
    ul.append(li);
  };
  let cards = 0;
  const cap = vault.data.balances["capital-one"];
  if (cap) { row("Capital One", gbp(cap.pence), `from your statement of ${fmtDate(cap.asOf)}`); cards += Math.max(0, cap.pence); }
  else row("Capital One", "—", "add a Capital One PDF statement to see this");

  const flexTx = txs.filter((t) => t.accountId === "monzo-flex");
  if (flexTx.length) {
    const owed = Math.max(0, -flexTx.reduce((s, t) => s + t.pence, 0));
    row("Monzo Flex", "≈ " + gbp(owed), `purchases minus repayments since ${fmtDate(flexTx.at(-1).date)}`);
    cards += owed;
  } else row("Monzo Flex", "—", "add your Monzo Flex file to see this");

  const kLeft = vault.data.plans.reduce((s2, pl) => s2 + planStatus(pl, todayIso()).left, 0);
  if (vault.data.plans.length) { row("Klarna", gbp(kLeft), "left to pay on your Klarna plans (below)"); cards += kLeft; }
  else {
    const lastK = txs.find((t) => t.repaysAccount === "klarna" || t.accountId === "klarna");
    row("Klarna", "—", lastK ? `Last payment from your bank: ${gbp(-lastK.pence)} on ${fmtDate(lastK.date)}. Add your plans below.` : "Add your plans below");
  }

  const loan = vault.data.loan;
  const ln = loanNow(loanFigures(), txs, todayIso());
  row("Education loan", inr(ln?.inr ?? loan.balanceInr ?? 0), "see the loan card above");
  body.append(ul);
  if (cards > 0) {
    body.append(el("p", "small", `Cards and Flex: about ${gbp0(cards)} in total. Pay credit cards in full by the due date each month. Card interest is usually around 25–35% a year, which would eat into your wedding fund.`));
  }
}

$("loan-save").addEventListener("click", async () => {
  const loan = vault.data.loan;
  const num = (id) => { const v = Number($(id).value); return $(id).value === "" || !Number.isFinite(v) ? null : v; };
  const bal = num("loan-balance") ?? 0;
  if (bal !== loan.balanceInr) loan.asOf = todayIso(); // payments after today get taken off
  loan.balanceInr = bal;
  loan.ratePct = num("loan-rate");
  loan.inrPerGbp = num("loan-fx");
  await vault.save();
  $("loan-edit").open = false;
  renderAdvice();
});

$("goal-save").addEventListener("click", async () => {
  const g = vault.data.goal;
  g.name = $("goal-name").value.trim() || "Savings goal";
  g.target = Math.max(0, Math.round(Number($("goal-target").value) * 100));
  if ($("goal-date").value) g.date = $("goal-date").value;
  vault.data.savings.wedding = { pence: Math.max(0, Math.round(Number($("goal-saved").value) * 100) || 0), asOf: todayIso() };
  await vault.save();
  $("goal-edit").open = false;
  renderAdvice();
});

function txItem(t, { editable = false } = {}) {
  const li = document.createElement("li");
  li.append(el("div", "tx-icon", t.pence > 0 && t.kind === "income" ? "💷" : t.kind === "transfer" ? "↔️" : t.kind === "repayment" ? "💳" : GROUP_ICON[groupOf(t)]));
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
      refreshDerived();
      await vault.save();
    });
    const csel = document.createElement("select");
    csel.setAttribute("aria-label", "Category");
    const special = ["Wedding", "Education loan"];
    const cur = special.includes(t.category) ? t.category : groupOfCategory(t.category);
    for (const g of GROUPS) csel.add(new Option(`${GROUP_ICON[g]} ${g}`, g, false, g === cur));
    csel.add(new Option("💍 Wedding", "Wedding", false, cur === "Wedding"));
    csel.add(new Option("🎓 Education loan", "Education loan", false, cur === "Education loan"));
    csel.addEventListener("change", async () => {
      const v = csel.value;
      learnCategory(t, special.includes(v) ? v : GROUP_DEFAULT_CATEGORY[v], vault.data.categoryRules);
      refreshDerived();
      await vault.save();
      renderTxList();
    });
    if (t.movedToFlex) meta.append(" ", el("span", "tx-kind", "Moved to Flex, counted there"));
    const wrap = el("div", "tx-selects");
    wrap.append(csel, sel);
    main.append(wrap);
  } else if (t.category && t.kind === "spend") {
    const tag = el("span", "tx-kind", groupOfCategory(t.category));
    meta.append(" ", tag);
  } else if (t.movedToFlex) {
    meta.append(" ", el("span", "tx-kind", "Moved to Flex"));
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
  $("imp-layout").hidden = true;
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
  if (/\.pdf$/i.test(file.name) || file.type === "application/pdf") {
    $("imp-error").textContent = "Reading the PDF…";
    const lines = await pdfToLines(await file.arrayBuffer());
    $("imp-error").textContent = "";
    pending = { pdfLines: lines, accountId };
    showPreview();
    return;
  }
  const text = await file.text();
  pending = { text, accountId, flip: undefined };
  showPreview();
}

function showPreview() {
  const { text, accountId, flip, pdfLines } = pending;
  const r = pdfLines
    ? readPdfStatement(pdfLines, accountId, vault.data.accounts)
    : readStatement(text, accountId, vault.data.accounts, { flipSign: flip });
  const showLayout = () => {
    const lines = pdfLines || text.split(/\r?\n/);
    $("imp-layout-text").textContent = layoutPreview(lines.filter((l) => l.trim()), 40).join("\n");
    $("imp-layout").hidden = false;
  };
  if (r.error) { $("imp-error").textContent = r.error; showLayout(); pending = null; return; }
  if (!r.transactions.length) { $("imp-error").textContent = "I couldn't find any transactions in that file yet."; showLayout(); pending = null; return; }
  $("imp-layout").hidden = true;
  if (accountId !== "monzo" && accountId !== "monzo-flex" && r.source === "monzo") { $("imp-error").textContent = "This looks like a Monzo statement. Choose Monzo as the account."; pending = null; return; }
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
  if (r.balance != null) summary += ` Balance on this statement: ${gbp(r.balance)} (as of ${fmtDate(r.statementDate)}).`;
  $("imp-summary").textContent = summary;
  $("imp-flex").hidden = !r.flexCount;
  $("imp-flex").textContent = `${r.flexCount} of these look like Monzo Flex payments and will be filed under Monzo Flex.`;
  const acct = vault.data.accounts.find((a) => a.id === accountId);
  $("imp-flip-row").hidden = acct.kind !== "credit" || Boolean(pdfLines);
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
    const importId = `imp-${Date.now()}`;
    const { added, duplicates } = mergeTransactions(vault.data.transactions, pending.result.transactions, new Date().toISOString(), importId);
    const r = pending.result;
    if (r.balance != null) {
      const prev = vault.data.balances[pending.accountId];
      if (!prev || prev.asOf <= r.statementDate) vault.data.balances[pending.accountId] = { pence: r.balance, asOf: r.statementDate, dueDate: r.dueDate || null, minPayment: r.minPayment ?? null };
    }
    refreshDerived();
    await vault.save();
    $("imp-preview").hidden = true;
    $("imp-done").hidden = false;
    renderStatements();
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

function renderStatements() {
  const txs = vault.data.transactions;
  const list = $("stmt-list");
  const rows = vault.data.accounts.map((a) => {
    const mine = txs.filter((t) => t.accountId === a.id);
    const li = el("li");
    const info = el("div");
    info.append(el("div", "", a.name));
    info.append(el("small", "", mine.length ? `${mine.length} transactions · ${fmtDate(mine.at(-1).date)} – ${fmtDate(mine[0].date)}` : "nothing added yet"));
    li.append(info);
    if (mine.length) {
      const btn = el("button", "secondary", "Delete");
      btn.type = "button";
      btn.setAttribute("aria-label", `Delete all ${a.name} transactions`);
      let armed = false;
      btn.addEventListener("click", async () => {
        if (!armed) { armed = true; btn.textContent = "Tap again to delete"; btn.className = "danger"; setTimeout(() => { if (armed) { armed = false; btn.textContent = "Delete"; btn.className = "secondary"; } }, 4000); return; }
        vault.data.transactions = vault.data.transactions.filter((t) => t.accountId !== a.id);
        refreshDerived();
        await vault.save();
        renderStatements();
      });
      li.append(btn);
    }
    return li;
  });
  list.replaceChildren(...rows);
  $("wipe-all").hidden = !txs.length;
}

{
  let armed = false;
  $("wipe-all").addEventListener("click", async () => {
    const b = $("wipe-all");
    if (!armed) { armed = true; b.textContent = "Tap again to delete everything"; setTimeout(() => { armed = false; b.textContent = "Delete all transactions"; }, 4000); return; }
    armed = false;
    b.textContent = "Delete all transactions";
    vault.data.transactions = [];
    await vault.save();
    renderStatements();
  });
}

// ---- transactions list (opened by tapping a category) ---------------------
let txView = null; // { group, from, to, title } or null for everything
let txReturn = "home";
function openTx(view) {
  txView = view;
  txReturn = currentTab === "tx" ? txReturn : currentTab;
  $("tx-search").value = "";
  switchTab("tx");
}
function renderTxList() {
  $("tx-title").textContent = txView?.title || "All transactions";
  const q = $("tx-search").value.trim().toLowerCase();
  const withData = accountsWithData();
  const list = vault.data.transactions.filter((t) => {
    if (q && !t.description.toLowerCase().includes(q)) return false;
    if (!txView) return true;
    if (t.date < txView.from || t.date > txView.to) return false;
    return groupOf(t) === txView.group && spendValue(t, withData) !== 0;
  });
  const shown = list.slice(0, 200);
  const total = list.reduce((s, t) => s + (txView ? spendValue(t, withData) : Math.max(0, -t.pence)), 0);
  $("tx-summary").textContent = list.length
    ? `${list.length} item${list.length === 1 ? "" : "s"} · ${gbp(total)}. Wrong category? Change it below.`
    : "Nothing here.";
  $("tx-list").replaceChildren(...shown.map((t) => txItem(t, { editable: true })));
}
$("tx-search").addEventListener("input", renderTxList);
$("tx-back").addEventListener("click", () => switchTab(txReturn));
$("all-tx-btn").addEventListener("click", () => { txReturn = "settings"; txView = null; $("tx-search").value = ""; switchTab("tx"); });

function renderSettings() {
  const s = vault.data.settings;
  const on = Boolean(vault.record?.bio);
  $("bio-off").hidden = on;
  $("bio-on-box").hidden = !on;
  $("bio-error").textContent = bioAvailable() ? "" : "Face ID isn't available in this browser.";
  $("bio-on").disabled = !bioAvailable();
  $("idle-lock").replaceChildren(...IDLE_CHOICES.map((m) => new Option(m === 1 ? "1 minute" : `${m} minutes`, m, false, m === s.idleLockMinutes)));
  $("bg-lock").replaceChildren(...BG_CHOICES.map(([v, t]) => new Option(t, v, false, v === s.backgroundLockSeconds)));
}

let currentTab = "home";
const MAIN_TABS = ["home", "months", "advice"];
function switchTab(name, opts = {}) {
  const changed = name !== currentTab;
  currentTab = name;
  for (const b of document.querySelectorAll(".tab")) b.classList.toggle("active", b.dataset.tab === name);
  for (const t of ["home", "months", "import", "advice", "tx", "settings"]) {
    const pane = $("tab-" + t);
    pane.hidden = name !== t;
    if (name === t && changed && !reduceMotion()) { pane.classList.remove("pane-in"); void pane.offsetWidth; pane.classList.add("pane-in"); }
  }
  $("settings-btn").classList.toggle("on", name === "settings");
  $("add-btn").classList.toggle("on", name === "import");
  if (changed) window.scrollTo({ top: 0 });
  if (name === "home") renderHome();
  if (name === "months") renderMonths();
  if (name === "advice") renderPlanTab();
  if (name === "import") { renderImportForm(); renderStatements(); }
  if (name === "tx") renderTxList();
  if (name === "settings") {
    renderSettings();
    renderDetails();
    if (opts.open === "goals") { const f = document.querySelector("#tab-settings details.fold"); if (f) { f.open = true; f.scrollIntoView({ behavior: "smooth" }); } }
  }
}
function rerender() {
  if (currentTab === "home") renderHome();
  else if (currentTab === "months") renderMonths();
  else if (currentTab === "advice") renderPlanTab();
  else if (currentTab === "settings") renderDetails();
  else if (currentTab === "tx") renderTxList();
}
$("add-btn").addEventListener("click", () => switchTab("import"));
$("settings-btn").addEventListener("click", () => switchTab("settings"));

function enterApp() {
  markActive();
  refreshDerived();
  for (const el of document.querySelectorAll("input[type=password]")) el.value = "";
  show("view-app");
  currentTab = "";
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

$("bio-on").addEventListener("click", async () => {
  $("bio-error").textContent = "";
  const pw = $("bio-pw").value;
  if (!pw) { $("bio-error").textContent = "Type your password first."; return; }
  $("bio-on").disabled = true;
  try {
    const bio = await createBio();
    await vault.enableBio(pw, bio);
    $("bio-pw").value = "";
    renderSettings();
  } catch (e) {
    $("bio-error").textContent = e instanceof WrongPassword ? "That password isn't right." : e.name === "NotAllowedError" ? "Face ID was cancelled." : e.message;
  } finally { $("bio-on").disabled = !bioAvailable(); }
});
$("bio-off-btn").addEventListener("click", async () => { await vault.disableBio(); renderSettings(); });

async function bioUnlock() {
  $("unlock-error").textContent = "";
  try {
    const info = await vault.bioInfo();
    const secret = await bioSecret(info.credId, info.prfSalt);
    await vault.unlockWithSecret(secret);
    enterApp();
  } catch (e) {
    $("unlock-error").textContent = e.name === "NotAllowedError" ? "Face ID was cancelled. Tap to try again, or use your password." : e.message;
  }
}
$("bio-unlock").addEventListener("click", bioUnlock);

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
  navigator.serviceWorker.register("./sw.js", { scope: "./" }).then((reg) => reg.update()).catch(() => {});
  // A new version of the app arrived: switch to it straight away, unless
  // you're in the middle of using it (then it applies next time it locks).
  const hadController = Boolean(navigator.serviceWorker.controller); // false on first install
  navigator.serviceWorker.addEventListener("controllerchange", () => {
    const idleOnLockScreen = !$("view-unlock").hidden && $("unlock-pw").value === "";
    if (hadController && idleOnLockScreen) location.reload();
  });
}
$("install-banner").hidden = isInstalled();

(async () => {
  const reason = sessionStorage.getItem("lockReason");
  sessionStorage.removeItem("lockReason");
  try {
    if (await vault.exists()) {
      $("unlock-reason").textContent = reason || "";
      show("view-unlock");
      $("bio-unlock-box").hidden = !(bioAvailable() && (await vault.bioInfo()));
    } else {
      show("view-setup");
    }
  } catch {
    $("view-loading").textContent = "This browser is blocking storage. If you're in Private Browsing, switch it off.";
  }
})();
