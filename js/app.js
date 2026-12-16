// The screens. Everything runs on the phone; nothing is sent anywhere.
import { Vault } from "./vault.js";
import { idbStore, requestPersistence } from "./store.js";
import { WrongPassword } from "./crypto.js";
import { readStatement, readPdfStatement, mergeTransactions, layoutPreview } from "./importers.js";
import { pdfToLines } from "./pdf.js";
import { bioAvailable, createBio, bioSecret } from "./bio.js";
import { classifyAll, countsAsSpending } from "./transfers.js";
import { CATEGORIES, CATEGORY_ICON, categoriseAll, learnCategory, merchantKey } from "./categories.js";
import {
  averages, monthSummary, monthsWithData, findRecurring, goalStatus, buildTips, budgetStatus, suggestBudgets,
  weddingPaid, loanPayoff, buckets, topMerchants, buildPlan, spendValue,
  payPeriods, rangeSummary, findLeaks, weekFun, dueDates, daysBetween, subscriptionFlags, loanNow, addMonths, makePlan, planStatus, suggestPlans, safeToSpend,
  GROUPS, GROUP_ICON, GROUP_DEFAULT_CATEGORY, balanceNow, potNow,
  simpleView, balanceAt, likelyDoubles, predictPayday, unusualSpends, moneyScore, weeksHistory, badges, dailyTip, flowOf, potMoves, whereKept, groupOf, groupOfCategory, groupTotals, weeklyBudget, groupShares,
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

// Balances without typing: from the statement when it shows one, otherwise
// worked out by adding up every payment in your history (an estimate).
// Only exact balances: from a statement that shows one. Nothing is guessed.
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

const GOLD = "#e6c068";
const GROUP_COLOR = { Bills: "#c9a227", Food: "#e76624", Transport: "#338ced", Fun: "#c48bff", Other: "#8f98aa", "Left over": "#3fd0a0" };

/** Everything the home screen and the stories need, worked out once. */
function homeModel() {
  const { txs, withData, today, avg, recurring } = core();
  if (!txs.length) return { empty: true, txs };
  const periods = payPeriods(txs, today);
  const p = periods[0];
  const shares = groupShares(txs, avg.months, withData);
  const plans = vault.data.plans;
  const avgIncome = Math.round(avg.income);
  const wb = weeklyBudget({ txs, withData, period: p, todayIso: today, recurring, plans, avgIncome, avgShares: shares });
  const pred = predictPayday({ wb, txs, periods, withData });
  const since = addDaysIso(txs[0].date, -30);
  const unusual = unusualSpends(txs, withData, since);
  const plan = buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: loanFigures(), goal: null, todayIso: today, plans });
  const { g, st, paid } = goalNumbers(withData);
  const wedding = weddingPot() + paid;
  const owe = oweItems(txs);
  const cardDebt = owe.filter((x) => x.name !== "Education loan").reduce((s, x) => s + x.pence, 0);
  const weeks = weeksHistory({ txs, withData, periods, recurring, plans, avgIncome, avgShares: shares });
  const score = moneyScore({
    savingsRate: plan.savingsRate, weeksUnder: weeks.filter((w) => w.under).length, weeksTotal: weeks.length,
    cardDebt, income: plan.income, emergencyHave: emergencyPot(), emergencyGoal: plan.emergency3, weddingOnTrack: !st || st.done || st.onTrack,
  });
  const flags = subscriptionFlags(recurring, txs, vault.data.subsKept).filter((f) => !f.kept);
  const tip = dailyTip({ todayIso: today, leaks: plan.merchants, subs: flags, wb, landing: pred.landing });
  const takeawayWeeks = weeks.filter((w) => !txs.some((t) => t.date >= w.from && t.date <= w.to && t.category === "Takeaways & delivery")).length;
  const earned = badges({ weeks, savingsRate: plan.savingsRate, cardDebt, unsorted: unsortedList().length, weddingProgress: wedding, weddingTarget: g.target, takeawayWeeks });
  const daysToWedding = Math.max(0, daysBetween(today, g.date));
  const weekGroups = groupTotals(txs, wb.week.from, wb.week.to, withData);
  const topGroup = Object.entries(weekGroups).filter(([k]) => k !== "Bills").sort((a, b) => b[1] - a[1])[0];
  return { txs, withData, today, avg, recurring, p, wb, pred, unusual, plan, g, st, wedding, owe, score, tip, earned, daysToWedding, topGroup, weeks };
}
const addDaysIso = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * 86_400_000).toISOString().slice(0, 10);

function bigRing(target, pct, over) {
  const size = 240, r = 104, c = 2 * Math.PI * r;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${size} ${size}`);
  const defs = document.createElementNS(SVG, "defs");
  const grad = document.createElementNS(SVG, "linearGradient");
  grad.id = "goldGrad";
  for (const [k, v] of [["x1", "0"], ["y1", "0"], ["x2", "1"], ["y2", "1"]]) grad.setAttribute(k, v);
  for (const [o, col] of over ? [["0", "#ff9b9b"], ["1", "#eb6263"]] : [["0", "#fff1c1"], ["0.5", "#e6c068"], ["1", "#b8862b"]]) {
    const st = document.createElementNS(SVG, "stop"); st.setAttribute("offset", o); st.setAttribute("stop-color", col); grad.append(st);
  }
  defs.append(grad);
  const track = document.createElementNS(SVG, "circle");
  for (const [k, v] of [["cx", size / 2], ["cy", size / 2], ["r", r], ["class", "big-track"]]) track.setAttribute(k, v);
  const ticks = document.createElementNS(SVG, "circle");
  for (const [k, v] of [["cx", size / 2], ["cy", size / 2], ["r", r + 14], ["class", "big-ticks"]]) ticks.setAttribute(k, v);
  const arc = document.createElementNS(SVG, "circle");
  for (const [k, v] of [["cx", size / 2], ["cy", size / 2], ["r", r], ["class", "big-arc"], ["stroke", "url(#goldGrad)"], ["stroke-dasharray", c], ["stroke-dashoffset", c], ["transform", `rotate(-90 ${size / 2} ${size / 2})`]]) arc.setAttribute(k, v);
  svg.append(defs, ticks, track, arc);
  target.replaceChildren(svg);
  const off = c * (1 - Math.max(0, Math.min(1, pct)));
  if (reduceMotion()) arc.setAttribute("stroke-dashoffset", off);
  else requestAnimationFrame(() => requestAnimationFrame(() => arc.setAttribute("stroke-dashoffset", off)));
}

function scoreWord(n) { return n >= 80 ? "Excellent" : n >= 65 ? "Strong" : n >= 50 ? "Getting there" : "Building up"; }

// ---- HOME, the plain view: came in, where it went, left over ------------------
const ROUTE = { monzo: "Monzo", lloyds: "Lloyds", "capital-one": "Capital One", klarna: "Klarna", "monzo-flex": "Monzo Flex" };
function plainItem(t) {
  const li = el("li");
  let name = t.description;
  if (t.kind === "repayment" && t.repaysAccount) name = `${ROUTE[t.accountId] || accountName(t.accountId)} → ${ROUTE[t.repaysAccount] || accountName(t.repaysAccount)}`;
  const left = el("span");
  left.append(el("span", "", name), el("small", "plain-meta", `${shortDate(t.date)} · ${accountName(t.accountId)}${name !== t.description ? " · " + t.description : ""}`));
  li.append(left, el("span", "", gbp(-t.pence)));
  return li;
}
// Everyday spending is many small payments: show the places, not every coffee.
function plainPlaces(items) {
  const by = new Map();
  for (const t of items) {
    const k = merchantKey(t.description) || t.description;
    const g = by.get(k) || { name: t.description, pence: 0, n: 0 };
    g.pence += -t.pence; g.n++;
    by.set(k, g);
  }
  return [...by.values()].sort((a, b) => b.pence - a.pence).map((g) => {
    const li = el("li");
    const left = el("span");
    left.append(el("span", "", g.name), el("small", "plain-meta", g.n > 1 ? `${g.n} payments` : "1 payment"));
    li.append(left, el("span", "", gbp(g.pence)));
    return li;
  });
}
function plainRow(r, title) {
  const li = el("li", "plain-row tap");
  const top = el("div", "plain-top");
  const name = el("div", "plain-name");
  name.append(el("span", "plain-icon", r.icon), el("span", "", r.label));
  top.append(name, el("b", "plain-amt", gbp0(r.pence)));
  li.append(top, el("div", "plain-note", r.note));
  const list = el("ul", "mini-list plain-items");
  list.hidden = true;
  const lines = r.id === "everyday" ? plainPlaces(r.items) : r.items.map(plainItem);
  list.append(...lines.slice(0, 8));
  if (lines.length > 8 || r.id === "everyday") {
    const more = el("li", "plain-more");
    const b = el("button", "link", `See all ${r.items.length} payment${r.items.length === 1 ? "" : "s"} ›`);
    b.type = "button";
    b.addEventListener("click", (e) => { e.stopPropagation(); openTx({ keys: new Set(r.items.map((t) => t.key)), title: `${r.label} · ${title}` }); });
    more.append(b);
    list.append(more);
  }
  li.append(list);
  li.addEventListener("click", () => { list.hidden = !list.hidden; li.classList.toggle("open", !list.hidden); });
  return li;
}
function renderPlain() {
  const { txs, withData, today } = core();
  const periods = txs.length ? payPeriods(txs, today) : [];
  if (!selectedStart || !periods.some((q) => q.start === selectedStart)) selectedStart = periods[0]?.start ?? null;
  const idx = periods.findIndex((q) => q.start === selectedStart);
  const p = periods[idx];
  $("plain-moves").hidden = true;
  $("h-hint").hidden = !p;
  $("h-prev").disabled = idx < 0 || idx >= periods.length - 1;
  $("h-next").disabled = idx <= 0;
  if (!p) {
    $("h-title").textContent = "Your money";
    $("h-sub").textContent = "";
    $("h-sentence").textContent = "Tap ＋ at the top to add your first statement.";
    for (const id of ["h-in", "h-out", "h-left"]) $(id).textContent = "£0";
    $("h-rows").replaceChildren();
    return;
  }
  const v = simpleView(txs, p.start, p.end, withData);
  const title = periodName(p);
  $("h-title").textContent = title;
  $("h-sub").textContent = p.byPay ? `${shortDate(p.start)} – ${shortDate(p.end)}${p.complete ? "" : " · so far"}` : (p.complete ? "" : "so far");
  const soFar = p.complete ? "" : " so far";
  $("h-sentence").textContent = v.income > 0
    ? `${gbp0(v.income)} came in and you spent ${gbp0(v.out)}${soFar}. ` + (v.left >= 0 ? `That leaves ${gbp0(v.left)}.` : `That's ${gbp0(v.left)} more than came in.`)
    : `You spent ${gbp0(v.out)}${soFar}. No pay has come in yet in this month's statements.`;
  $("h-in").textContent = gbp0(v.income);
  $("h-out").textContent = gbp0(v.out);
  $("h-left").textContent = signed0(v.left);
  $("h-left").classList.toggle("neg", v.left < 0);
  renderWhere(p, v.left);
  $("h-rows").replaceChildren(...v.rows.map((r) => plainRow(r, title)));
  $("plain-moves").hidden = !v.notSpending.length;
  $("h-moves").replaceChildren(...v.notSpending.map((r) => plainRow(r, title)));
}
// Where the left-over money actually is: which bank account, which pot, and
// what went on paying off cards.
function whereLine(icon, label, note, pence) {
  const d = el("div", "where-line");
  const left = el("span");
  left.append(el("span", "", `${icon} ${label}`));
  if (note) left.append(el("small", "plain-meta", note));
  d.append(left, el("b", pence < 0 ? "neg" : "", signed0(pence)));
  return d;
}
function renderWhere(p, left) {
  const { txs, withData } = core();
  const w = whereKept(txs, p.start, p.end, withData);
  const box = $("h-where");
  const nodes = [el("div", "plain-label", left >= 0 ? `Where your ${gbp0(left)} is` : `Where the extra ${gbp0(left)} came from`)];
  const before = addDaysIso(p.start, -1);
  for (const a of w.accounts) {
    const last = txs.find((t) => t.accountId === a.id)?.date;
    const upTo = last && last < p.end ? last : p.end;
    const anchor = vault.data.balances[a.id];
    const from = balanceAt(a.id, txs, anchor, before), to = balanceAt(a.id, txs, anchor, upTo);
    const name = accountName(a.id);
    const how = from != null
      ? `${gbp(from)} on ${shortDate(before)} → ${gbp(to)} on ${shortDate(upTo)}`
      : `Change since ${shortDate(p.start)}, up to your last ${name} statement (${shortDate(upTo)})`;
    nodes.push(whereLine("🏦", a.net >= 0 ? `Added to ${name}` : `Taken from ${name}`, how, a.net));
  }
  if (w.pots.length) {
    const wedding = w.pots.filter((t) => /wedding/i.test(t.description)).reduce((s, t) => s - t.pence, 0);
    nodes.push(whereLine("🫙", "In your Monzo pots", wedding ? `${signed0(wedding)} of it in the wedding pot` : "Saved away from your main account", w.potsNet));
  }
  if (Math.abs(w.other) >= 100) {
    nodes.push(w.other > 0
      ? whereLine("💳", "Paid off cards", "Paid for things you bought on cards before this month", w.other)
      : whereLine("💳", "Still to pay on cards", "You bought it on a card, so the money is in your bank until you pay the card", w.other));
  }
  const now = moneyAccounts(txs).filter((a) => a.now);
  if (now.length) {
    nodes.push(el("div", "plain-label", "In your bank right now"));
    for (const a of now) nodes.push(whereLine("🏦", a.name, `From your statement up to ${shortDate(txs.find((t) => t.accountId === a.id)?.date || a.now.asOf)}`, a.now.pence));
  }
  const doubles = likelyDoubles(txs, p.start, p.end);
  if (doubles.length) {
    const warn = el("p", "warn small", `${doubles.length} payment${doubles.length === 1 ? "" : "s"} this month look${doubles.length === 1 ? "s" : ""} like ${doubles.length === 1 ? "it was" : "they were"} added twice from two statement files, which makes these numbers wrong. If so, delete one of the two statements under ＋. `);
    const b = el("button", "link", "See them");
    b.type = "button";
    b.addEventListener("click", (e) => { e.stopPropagation(); openTx({ keys: new Set(doubles.map((t) => t.key)), title: "Added twice?" }); });
    warn.append(b);
    nodes.push(warn);
  }
  nodes.push(el("p", "muted small", "Left over isn't your bank balance. It's how much your accounts went up since payday: pay in, minus spending. Your balance also includes what was already there before payday."));
  box.replaceChildren(...nodes);
}
$("h-left-row").addEventListener("click", () => {
  const open = $("h-where").hidden;
  $("h-where").hidden = !open;
  $("h-left-row").classList.toggle("open", open);
  $("h-left-row").setAttribute("aria-expanded", String(open));
});

function stepHome(delta) {
  const periods = payPeriods(vault.data.transactions, todayIso());
  const next = periods[periods.findIndex((q) => q.start === selectedStart) + delta];
  if (next) { selectedStart = next.start; renderPlain(); }
}
$("h-prev").addEventListener("click", () => stepHome(1));
$("h-next").addEventListener("click", () => stepHome(-1));
$("more-btn").addEventListener("click", () => {
  const open = $("home-more").hidden;
  $("home-more").hidden = !open;
  $("more-btn").textContent = open ? "Hide details" : "Show more details";
  $("more-btn").setAttribute("aria-expanded", String(open));
  if (open) renderHome();
});

function renderHome() {
  const m = homeModel();
  renderPlain();
  const hour = new Date().getHours();
  $("greet").textContent = `${hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening"}`;
  const parts = ["smart-card", "card-bills", "badges-card", "blk-money", "blk-owe", "blk-save", "score-card", "wed-card"];
  if (m.empty) {
    for (const id of parts) $(id).hidden = true;
    $("open-stories").parentElement.hidden = true;
    bigRing($("hero-ring"), 0, false);
    $("hero-big").textContent = "—";
    $("hero-sub").textContent = "Tap ＋ to add a statement";
    $("hero-foot").textContent = "";
    renderNudges(m.txs, new Set(), todayIso());
    stagger($("tab-home"));
    return;
  }
  for (const id of parts) $(id).hidden = false;
  $("open-stories").parentElement.hidden = false;
  const { txs, withData, today, wb, pred, unusual, plan, g, wedding, owe, score, tip, earned, daysToWedding } = m;

  // Hero ring: spent vs left this week.
  const over = wb.leftThisWeek < 0;
  bigRing($("hero-ring"), wb.budget ? wb.spentThisWeek / wb.budget : 1, over);
  $("blk-week").classList.toggle("over", over);
  countUp($("hero-big"), wb.leftThisWeek);
  $("hero-big").classList.toggle("neg", over);
  $("hero-sub").textContent = `${gbp0(wb.spentThisWeek)} spent of ${gbp0(wb.budget)}`;
  const stale = daysBetween(txs[0].date, today);
  $("hero-foot").textContent = `Bills already taken off · Sun ${shortDate(wb.week.start)} – Sat ${shortDate(wb.week.end)}` + (stale > 3 ? ` · statements to ${shortDate(txs[0].date)}` : "");
  $("week-groups").replaceChildren(...wb.split.filter((x) => x.budget > 0 || x.spent > 0).map((x) => groupRow(x.group, x.spent, x.budget, `${gbp0(x.spent)} of ${gbp0(x.budget)}`,
    (e) => { e.stopPropagation(); openTx({ group: x.group, from: wb.week.from, to: wb.week.to, title: `${x.group} this week` }); })));

  // Score + wedding countdown.
  countUp($("score-num"), score.score, (v) => String(v));
  $("score-word").textContent = scoreWord(score.score);
  countUp($("wed-days"), daysToWedding, (v) => String(v));
  $("wed-saved").textContent = `${gbp0(wedding)} of ${gbp0(g.target)} saved`;

  // Smart.
  $("predict").replaceChildren();
  if (wb.daysToPayday != null) {
    const good = pred.landing >= 0;
    const b = el("b", good ? "good-text" : "bad-text", `${good ? "" : "-"}${gbp0(pred.landing)}`);
    $("predict").append("At your usual pace you'll have ", b, ` left on payday (${pred.days} days).`);
  } else $("predict").textContent = "Add more statements to see this.";
  $("unusual-row").hidden = !unusual.length;
  $("unusual-list").replaceChildren(...unusual.map((u) => {
    const li = el("li", "tap");
    li.append(el("span", "", `${u.t.description} · ${shortDate(u.t.date)}`), el("span", "", gbp0(u.amt)));
    li.title = u.why;
    li.append(el("div", "why-line", u.why));
    return li;
  }));
  $("tip").textContent = tip;

  renderNudges(txs, withData, today);

  // Exact balances only.
  const accts = moneyAccounts(txs).filter((a) => a.now);
  $("blk-money").hidden = !accts.length;
  const total = accts.reduce((s, a) => s + a.now.pence, 0);
  countUp($("money-total"), total);
  $("money-total").classList.toggle("neg", total < 0);
  $("money-note").textContent = accts.map((a) => a.name).join(" + ") + ` · from your statement${accts.length > 1 ? "s" : ""}`;
  $("money-list").replaceChildren(...accts.map((a) => { const li = el("li"); li.append(el("span", "", `${a.name} · ${shortDate(txs.find((t) => t.accountId === a.id)?.date || a.now.asOf)}`), el("span", "", gbp(a.now.pence))); return li; }));

  const oweTotal = owe.reduce((s, x) => s + x.pence, 0);
  countUp($("owe-total"), oweTotal, gbp0);
  const cardsOnly = owe.filter((x) => x.name !== "Education loan").reduce((s, x) => s + x.pence, 0);
  $("owe-note").textContent = owe.length ? `Cards & Klarna ${gbp0(cardsOnly)} · loan ${gbp0(oweTotal - cardsOnly)}` : "Nothing found yet.";
  $("owe-list").replaceChildren(...owe.map((x) => { const li = el("li"); li.append(el("span", "", x.name + (x.note ? ` (${x.note})` : "")), el("span", "", (x.approx ? "≈ " : "") + gbp(x.pence))); return li; }));

  const ePot = emergencyPot();
  countUp($("save-total"), wedding + ePot, gbp0);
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
    saveRow("💍 Wedding", wedding, g.target, "linear-gradient(90deg,#fff1c1,#e6c068,#b8862b)"),
    saveRow("🛟 Emergency fund", ePot, plan.emergency3, "linear-gradient(90deg,#3fd0a0,#2a9d8f)"),
  );

  // Badges (+ confetti for new ones).
  $("badges-count").textContent = `${earned.length} earned`;
  $("badge-shelf").replaceChildren(...(earned.length ? earned.map((b) => { const d = el("div", "badge-item"); d.append(el("div", "badge-icon", b.icon), el("div", "badge-name", b.name)); return d; })
    : [el("p", "muted small", "Stay under your weekly budget to earn your first badge.")]));
  const seen = vault.data.badgesSeen || {};
  const fresh = earned.filter((b) => !seen[b.id]);
  // Only celebrate badges once you've opened the details they live in.
  if (fresh.length && !$("home-more").hidden) {
    vault.data.badgesSeen = { ...seen, ...Object.fromEntries(fresh.map((b) => [b.id, today])) };
    vault.save();
    setTimeout(() => celebrate(fresh.length === 1 ? `${fresh[0].icon} New badge: ${fresh[0].name}` : `🏅 ${fresh.length} new badges!`), 600);
  }

  // Coming up.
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
$("score-card").addEventListener("click", () => openStories("score"));
$("wed-card").addEventListener("click", () => showSavingsSheet());

// ---- confetti -----------------------------------------------------------------
function celebrate(text) {
  if (text) toast(text);
  if (reduceMotion()) return;
  const cv = $("confetti");
  cv.hidden = false;
  const dpr = window.devicePixelRatio || 1;
  cv.width = innerWidth * dpr; cv.height = innerHeight * dpr;
  const ctx = cv.getContext("2d");
  ctx.scale(dpr, dpr);
  const colors = ["#fff1c1", "#e6c068", "#b8862b", "#ffffff", "#c48bff", "#3fd0a0"];
  const bits = Array.from({ length: 140 }, () => ({
    x: innerWidth / 2 + (Math.random() - 0.5) * 80, y: innerHeight * 0.35,
    vx: (Math.random() - 0.5) * 12, vy: -Math.random() * 12 - 4, s: 4 + Math.random() * 5,
    r: Math.random() * Math.PI, vr: (Math.random() - 0.5) * 0.3, c: colors[Math.floor(Math.random() * colors.length)],
  }));
  const t0 = performance.now();
  const frame = (now) => {
    ctx.clearRect(0, 0, innerWidth, innerHeight);
    for (const b of bits) {
      b.vy += 0.32; b.vx *= 0.99; b.x += b.vx; b.y += b.vy; b.r += b.vr;
      ctx.save(); ctx.translate(b.x, b.y); ctx.rotate(b.r); ctx.fillStyle = b.c; ctx.fillRect(-b.s / 2, -b.s / 4, b.s, b.s / 2); ctx.restore();
    }
    if (now - t0 < 2600) requestAnimationFrame(frame);
    else { ctx.clearRect(0, 0, innerWidth, innerHeight); cv.hidden = true; }
  };
  requestAnimationFrame(frame);
}
function toast(text) {
  const t = el("div", "toast", text);
  document.body.append(t);
  setTimeout(() => t.classList.add("show"), 20);
  setTimeout(() => { t.classList.remove("show"); setTimeout(() => t.remove(), 400); }, 3200);
}

// ---- stories --------------------------------------------------------------------
let storyIdx = 0, storyList = [], storyTimer = null;
function buildStories(m) {
  const s = [];
  const { wb, pred, unusual, score, tip, earned, daysToWedding, wedding, g, topGroup, p, txs, withData } = m;
  s.push({ id: "week", bg: "s1", kicker: "This week", big: gbp0(wb.spentThisWeek), line: `spent of your ${gbp0(wb.budget)}`,
    sub: topGroup && topGroup[1] > 0 ? `Most of it on ${topGroup[0].toLowerCase()}: ${gbp0(topGroup[1])}` : "A quiet week so far." });
  if (wb.daysToPayday != null) s.push({ id: "payday", bg: "s2", kicker: "Payday forecast", big: (pred.landing < 0 ? "-" : "") + gbp0(pred.landing),
    line: `left when you're paid in ${pred.days} days`, sub: pred.landing >= 0 ? "On course. Keep going." : "Keep the rest of this week to essentials." });
  const flow = flowOf(txs, p.start, p.end, withData);
  if (flow.income > 0) {
    const kept = flow.parts.find((x) => x.name === "Left over")?.pence || 0;
    s.push({ id: "pay", bg: "s3", kicker: "Your pay so far", big: gbp0(kept), line: `left over from ${gbp0(flow.income)} pay`, sub: flow.parts.filter((x) => x.name !== "Left over").map((x) => `${x.name} ${gbp0(x.pence)}`).join(" · ") });
  }
  if (unusual.length) s.push({ id: "unusual", bg: "s4", kicker: "Stood out", big: gbp0(unusual[0].amt), line: unusual[0].t.description, sub: unusual[0].why });
  s.push({ id: "score", bg: "s5", kicker: "Money score", big: `${score.score}`, line: `out of 100 · ${scoreWord(score.score)}`, sub: score.parts.map((x) => `${x.name} ${x.got}/${x.max}`).join(" · ") });
  s.push({ id: "wedding", bg: "s6", kicker: "Wedding", big: `${daysToWedding} days`, line: `${gbp0(wedding)} of ${gbp0(g.target)} saved`, sub: m.st && !m.st.done ? `${gbp0(m.st.perMonthNeeded)} a month gets you there.` : "Fully covered. 🎉" });
  if (earned.length) s.push({ id: "badges", bg: "s7", kicker: "Badges", big: earned.map((b) => b.icon).join(""), line: earned.map((b) => b.name).join(" · "), sub: "Keep the streak going.", confetti: true });
  s.push({ id: "tip", bg: "s8", kicker: "Today's tip", big: "💡", line: tip, sub: "" });
  return s;
}
function openStories(startId) {
  const m = homeModel();
  if (m.empty) return;
  storyList = buildStories(m);
  storyIdx = Math.max(0, storyList.findIndex((x) => x.id === startId));
  $("story-bars").replaceChildren(...storyList.map(() => { const b = el("div", "sbar"); b.append(el("span")); return b; }));
  $("stories").hidden = false;
  requestAnimationFrame(() => $("stories").classList.add("open"));
  showStory();
}
function closeStories() {
  clearTimeout(storyTimer);
  $("stories").classList.remove("open");
  setTimeout(() => { $("stories").hidden = true; }, reduceMotion() ? 0 : 250);
}
function showStory() {
  clearTimeout(storyTimer);
  const st = storyList[storyIdx];
  if (!st) { closeStories(); return; }
  [...$("story-bars").children].forEach((b, i) => { b.className = "sbar" + (i < storyIdx ? " done" : i === storyIdx ? " now" : ""); });
  const box = $("story");
  box.className = "story " + st.bg;
  box.replaceChildren(el("div", "s-kicker", st.kicker), el("div", "s-big", st.big), el("div", "s-line", st.line), el("div", "s-sub", st.sub));
  if (st.confetti) celebrate();
  storyTimer = setTimeout(() => { storyIdx++; showStory(); }, 5000);
}
{
  const ov = $("stories");
  let y0 = null;
  ov.addEventListener("pointerdown", (e) => { y0 = e.clientY; });
  ov.addEventListener("pointerup", (e) => {
    if (e.target.closest("#story-close")) return;
    const dy = y0 === null ? 0 : e.clientY - y0; y0 = null;
    if (dy > 80) { closeStories(); return; }
    if (e.clientX < innerWidth / 3) storyIdx = Math.max(0, storyIdx - 1); else storyIdx++;
    showStory();
  });
  $("story-close").addEventListener("click", closeStories);
  $("open-stories").addEventListener("click", () => openStories());
}

// ---- flow picture (Months) -----------------------------------------------------
function renderFlow(target, flow) {
  target.replaceChildren();
  if (!flow.income && !flow.parts.length) { target.append(el("p", "muted small", "No pay found in this period.")); return; }
  const W = 340, H = 240, nodeW = 12, gap = 6;
  const total = Math.max(flow.income, flow.parts.reduce((s, x) => s + x.pence, 0)) || 1;
  const svg = document.createElementNS(SVG, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("role", "img");
  svg.setAttribute("aria-label", `Pay ${gbp0(flow.income)}: ` + flow.parts.map((x) => `${x.name} ${gbp0(x.pence)}`).join(", "));
  const usable = H - gap * (flow.parts.length - 1);
  const leftH = (flow.income / total) * usable + gap * (flow.parts.length - 1);
  const mk = (tag, attrs) => { const n = document.createElementNS(SVG, tag); for (const [k, v] of Object.entries(attrs)) n.setAttribute(k, v); return n; };
  svg.append(mk("rect", { x: 0, y: 0, width: nodeW, height: Math.max(4, leftH), rx: 3, fill: GOLD }));
  let ly = 0, ry = 0;
  const labels = [];
  const x1 = nodeW, x2 = W - 128;
  flow.parts.forEach((part, i) => {
    const h = Math.max(2, (part.pence / total) * usable);
    const color = GROUP_COLOR[part.name] || "#888";
    const path = mk("path", {
      d: `M${x1},${ly} C${(x1 + x2) / 2},${ly} ${(x1 + x2) / 2},${ry} ${x2},${ry} L${x2},${ry + h} C${(x1 + x2) / 2},${ry + h} ${(x1 + x2) / 2},${ly + h} ${x1},${ly + h} Z`,
      fill: color, "fill-opacity": 0.35, class: "flow-band",
    });
    path.style.animationDelay = `${i * 90}ms`;
    svg.append(path, mk("rect", { x: x2, y: ry, width: nodeW, height: h, rx: 3, fill: color }));
    labels.push({ y: ry + h / 2, part });
    ly += h; ry += h + gap;
  });
  // Labels: keep them apart so small slices stay readable.
  for (let i = 1; i < labels.length; i++) labels[i].y = Math.max(labels[i].y, labels[i - 1].y + 30);
  const overflow = labels.length ? labels.at(-1).y + 16 - H : 0;
  if (overflow > 0) for (const l of labels) l.y -= overflow;
  for (let i = labels.length - 2; i >= 0; i--) labels[i].y = Math.min(labels[i].y, labels[i + 1].y - 30);
  for (const { y, part } of labels) {
    const t1 = mk("text", { x: x2 + nodeW + 8, y: y - 2, class: "flow-name" }); t1.textContent = part.name;
    const t2 = mk("text", { x: x2 + nodeW + 8, y: y + 13, class: "flow-val" }); t2.textContent = gbp0(part.pence);
    svg.append(t1, t2);
  }
  const lab = mk("text", { x: nodeW + 6, y: 14, class: "flow-name" }); lab.textContent = `Pay ${gbp0(flow.income)}`;
  svg.append(lab);
  target.append(svg);
}

// Tap a block to open or close its details.
for (const [blk, detail] of [["blk-money", "money-list"], ["blk-owe", "owe-list"], ["blk-week", "week-detail"]]) {
  $(blk).addEventListener("click", () => { const d = $(detail); d.hidden = !d.hidden; $(blk).classList.toggle("open", !d.hidden); });
}
$("blk-save").addEventListener("click", () => showSavingsSheet());

// ---- "where is it kept?" sheets ----------------------------------------------
function openInfo(title, nodes) {
  $("info-title").textContent = title;
  $("info-body").replaceChildren(...nodes);
  $("info").hidden = false;
  requestAnimationFrame(() => $("info").classList.add("open"));
}
function closeInfo() {
  $("info").classList.remove("open");
  setTimeout(() => { $("info").hidden = true; }, reduceMotion() ? 0 : 250);
}
$("info-close").addEventListener("click", closeInfo);
$("info").addEventListener("click", (e) => { if (e.target === $("info")) closeInfo(); });

// In lists of pot moves, money leaving the main account is money going *into* the pot (+).
function infoSection(icon, title, amount, note, txList, plain = false) {
  const sec = el("div", "info-sec");
  const head = el("div", "info-head");
  head.append(el("span", "info-icon", icon), el("span", "info-name", title), el("span", "info-amt" + (amount < 0 ? " neg" : ""), (amount < 0 ? "-" : "") + gbp(Math.abs(amount))));
  sec.append(head);
  if (note) sec.append(el("div", "muted small", note));
  if (txList?.length) {
    const ul = el("ul", "mini-list info-list");
    for (const t of txList.slice(0, 30)) {
      const li = el("li");
      li.append(el("span", "", `${shortDate(t.date)} · ${t.description}`), el("span", "", (plain ? "" : t.pence > 0 ? "−" : "+") + gbp(Math.abs(t.pence))));
      ul.append(li);
    }
    if (txList.length > 30) ul.append(el("li", "muted small", `…and ${txList.length - 30} more`));
    sec.append(ul);
  }
  return sec;
}

function showSavingsSheet() {
  const { txs, withData } = core();
  const sv = vault.data.savings;
  const wMoves = potMoves(txs, true, sv.wedding?.asOf);
  const eMoves = potMoves(txs, false, sv.emergency?.asOf);
  const wPaid = txs.filter((t) => t.category === "Wedding" && spendValue(t, withData) !== 0).sort((a, b) => (a.date < b.date ? 1 : -1));
  const paidTotal = wPaid.reduce((s, t) => s + spendValue(t, withData), 0);
  const nodes = [];
  nodes.push(infoSection("💍", "Monzo wedding pot", weddingPot(),
    (sv.wedding?.pence ? `${gbp(sv.wedding.pence)} you had on ${shortDate(sv.wedding.asOf)}, plus these moves. ` : "") + (wMoves.length ? "Money moved in (+) and out (−) of the pot:" : "No moves into a wedding pot found in your Monzo statements."), wMoves));
  nodes.push(infoSection("🇮🇳", "Already paid for the wedding", paidTotal,
    wPaid.length ? "Sent to India or paid to wedding suppliers. This money is spent on the wedding, so it counts towards it:" : "Nothing marked as Wedding yet. Transfers to India of about £500 go here automatically.",
    wPaid.map((t) => ({ ...t, pence: -spendValue(t, withData) })), true));
  nodes.push(infoSection("🛟", "Emergency fund (other Monzo pots)", emergencyPot(),
    (sv.emergency?.pence ? `${gbp(sv.emergency.pence)} you had on ${shortDate(sv.emergency.asOf)}, plus these moves. ` : "") + (eMoves.length ? "Money moved in (+) and out (−) of your other pots:" : "No moves into other savings pots found yet."), eMoves));
  openInfo("Where your savings are", nodes);
}

function showKeptSheet(p) { openInfo("Left over from your pay", keptNodes(p)); }
function keptNodes(p) {
  const { txs, withData } = core();
  const w = whereKept(txs, p.start, p.end, withData);
  const end = txs[0] && txs[0].date < p.end ? txs[0].date : p.end;
  const nodes = [el("p", "muted small", `Your pay in minus your spending from ${shortDate(p.start)} to ${shortDate(end)}. This is not a bank balance: it's how much your accounts went up (or down) because of this pay period.`)];
  for (const a of w.accounts) {
    nodes.push(infoSection(a.id === "lloyds" ? "🏦" : "💳", `${accountName(a.id)} ${a.net >= 0 ? "went up by" : "went down by"}`, a.net,
      a.net >= 0 ? "" : "More went out of it than came in (for example money moved to your other account)."));
  }
  if (w.pots.length) nodes.push(infoSection("🫙", "Moved into Monzo pots", w.potsNet, "", w.pots));
  if (Math.abs(w.other) >= 100) nodes.push(infoSection("💳", w.other > 0 ? "Paid off cards, Flex and Klarna" : "Spent on cards, not paid off yet", w.other,
    w.other > 0 ? "Money from your bank that paid off cards for things you'd bought before." : "Bought on a card this month. It's counted as spent, but the money is still in your bank until you pay the card."));
  return nodes;
}
$("mo-kept-box").addEventListener("click", () => {
  const periods = payPeriods(vault.data.transactions, todayIso());
  const p = periods.find((q) => q.start === selectedStart) || periods[0];
  if (p) showKeptSheet(p);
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
  renderFlow($("flow"), flowOf(txs, p.start, p.end, withData));
  $("mo-kept-title").textContent = `Left over from your pay: ${signed0(sum.income - sum.spent)}`;
  $("mo-kept-body").replaceChildren(...keptNodes(p));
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
    const special = ["Sent to India", "Wedding", "Education loan", "Loan repayments"];
    const cur = special.includes(t.category) ? t.category : groupOfCategory(t.category);
    for (const g of GROUPS) csel.add(new Option(`${GROUP_ICON[g]} ${g}`, g, false, g === cur));
    csel.add(new Option("🇮🇳 Sent to India", "Sent to India", false, cur === "Sent to India"));
    csel.add(new Option("💍 Wedding", "Wedding", false, cur === "Wedding"));
    csel.add(new Option("🎓 Education loan", "Education loan", false, cur === "Education loan"));
    csel.add(new Option("🏦 Other loan", "Loan repayments", false, cur === "Loan repayments"));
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
    if (txView.keys) return txView.keys.has(t.key);
    if (t.date < txView.from || t.date > txView.to) return false;
    return groupOf(t) === txView.group && spendValue(t, withData) !== 0;
  });
  const shown = list.slice(0, 200);
  const total = list.reduce((s, t) => s + (txView && !txView.keys ? spendValue(t, withData) : Math.max(0, -t.pence)), 0);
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
  // Stories no longer pop up by themselves: Home opens straight on the plain
  // view. They're still under "Show more details".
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
