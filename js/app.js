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

function catBars(target, entries, total, limit = Infinity) {
  const max = entries.length ? entries[0][1] : 1;
  target.replaceChildren(...entries.slice(0, limit).map(([c, v]) => {
    const li = el("li");
    li.title = `${c}: ${gbp(Math.round(v))}`;
    const lab = el("div", "bar-label");
    lab.append(el("span", "", `${icon(c)}  ${c}`), el("span", "", `${gbp0(v)}` + (total ? ` · ${Math.round((v / total) * 100)}%` : "")));
    const track = el("div", "bar-track"); const bar = el("span"); bar.style.width = (v / max) * 100 + "%"; track.append(bar);
    li.append(lab, track);
    return li;
  }));
}

let selectedStart = null;
const BUCKET_COLOR = { Essentials: "var(--c1)", Lifestyle: "var(--c2)", Commitments: "var(--c3)" };
const BUCKET_NOTE = { Essentials: "rent, bills, food, travel", Lifestyle: "eating out, shopping, fun", Commitments: "loan, India, wedding, fees" };
const signed0 = (p) => (p < 0 ? "-" : "") + gbp0(p);
const shortDate = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { day: "numeric", month: "short" });
const dayName = (iso) => new Date(iso + "T12:00:00Z").toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short" });

function periodLabel(p) {
  if (!p.byPay) return monthName(p.start.slice(0, 7));
  return `${shortDate(p.start)} – ${shortDate(p.end)}`;
}

function renderHome() {
  const txs = vault.data.transactions;
  const withData = accountsWithData();
  const today = todayIso();
  const periods = payPeriods(txs, today); // newest first
  if (!selectedStart || !periods.some((p) => p.start === selectedStart)) selectedStart = periods[0]?.start ?? null;
  const idx = periods.findIndex((p) => p.start === selectedStart);
  const p = periods[idx];
  $("m-prev").disabled = idx < 0 || idx >= periods.length - 1;
  $("m-next").disabled = idx <= 0;

  renderReminder(txs, today);
  renderDue(txs, today);

  if (!p) {
    $("home-title").textContent = "This month";
    $("home-sub").textContent = "";
    $("home-eyebrow").textContent = "Left until payday";
    for (const id of ["home-left", "home-income", "home-spent"]) $(id).textContent = "£0";
    $("home-rate").className = "chip neutral"; $("home-rate").textContent = "—";
    $("home-vs").textContent = "";
    $("home-note").textContent = "Tap ➕ Add below to add your first statement.";
    for (const id of ["home-stack", "home-legend", "home-cats", "home-leaks"]) $(id).replaceChildren();
    $("home-unknown-card").hidden = true; $("home-budgets-card").hidden = true;
    renderFun(txs, withData, today);
    renderTrend(txs, withData, periods);
    renderAccounts(txs);
    return;
  }

  const sum = rangeSummary(txs, p.start, p.end, withData);
  const kept = sum.income - sum.spent;
  const current = idx === 0 && !p.complete;
  $("home-title").textContent = periodLabel(p);
  $("home-sub").textContent = p.byPay
    ? (current ? (p.nextPayday ? `next payday ${p.predicted ? "around " : ""}${dayName(p.nextPayday)}` : "this pay period") : p.partialStart ? "before your first payday" : "pay period")
    : (p.complete ? "month" : "month so far");
  $("home-eyebrow").textContent = current ? (p.byPay ? "Left until payday" : "Left this month") : "You kept";
  $("home-left").textContent = signed0(kept);
  $("home-left").classList.toggle("neg", kept < 0);
  $("home-income").textContent = gbp0(sum.income);
  $("home-spent").textContent = gbp0(sum.spent);

  const rate = $("home-rate");
  if (sum.income > 0) {
    const pc = Math.round((kept / sum.income) * 100);
    rate.className = "chip " + (pc >= 20 ? "good" : pc < 0 ? "bad" : "neutral");
    rate.textContent = `${pc}% of income ${current ? "left" : "kept"}`;
  } else { rate.className = "chip neutral"; rate.textContent = "No pay found in this period"; }

  const others = periods.filter((q) => q.complete && q.start !== p.start).map((q) => rangeSummary(txs, q.start, q.end, withData));
  $("home-safe").hidden = true;
  if (current && p.byPay && p.nextPayday) {
    renderSafe(txs, withData, p, kept, today);
    $("home-vs").textContent = "";
  } else if (others.length) {
    const usual = others.reduce((s2, o) => s2 + (o.income - o.spent), 0) / others.length;
    const diff = Math.round(kept - usual);
    $("home-vs").textContent = Math.abs(diff) < 1000 ? "about your usual" : `${gbp0(diff)} ${diff > 0 ? "more" : "less"} than your usual`;
  } else $("home-vs").textContent = "";
  $("home-note").textContent = current && txs[0] && daysBetween(txs[0].date, today) > 3
    ? `Based on statements up to ${fmtDate(txs[0].date)}. Moving money between your own accounts and paying off cards aren't counted twice.`
    : "Moving money between your own accounts and paying off cards aren't counted, so nothing is counted twice.";

  // Essentials / Lifestyle / Commitments
  const b = buckets(sum.byCat);
  const total = Object.values(b).reduce((s2, v) => s2 + v, 0);
  $("home-stack").replaceChildren(...Object.entries(b).filter(([, v]) => v > 0).map(([k, v]) => {
    const sp = el("span"); sp.style.flex = String(v); sp.style.background = BUCKET_COLOR[k]; sp.title = `${k}: ${gbp0(v)}`; return sp;
  }));
  $("home-stack").setAttribute("aria-label", Object.entries(b).map(([k, v]) => `${k} ${gbp0(v)}`).join(", "));
  $("home-legend").replaceChildren(...Object.entries(b).map(([k, v]) => {
    const li = el("li"); const i = el("i"); i.style.background = BUCKET_COLOR[k];
    li.append(i, `${k} `, el("b", "", gbp0(v) + (total ? ` · ${Math.round((v / total) * 100)}%` : "")));
    li.title = BUCKET_NOTE[k];
    return li;
  }));
  const cats = Object.entries(sum.byCat).filter(([, v]) => v > 0).sort((a, b2) => b2[1] - a[1]);
  catBars($("home-cats"), cats, sum.spent, 6);

  // Leaks
  const leaks = findLeaks(txs, p.start, p.end, withData, 5);
  $("home-leaks").replaceChildren(...(leaks.length ? leaks.map((m) => {
    const li = el("li");
    const main = el("div", "tx-main");
    main.append(el("div", "tx-desc", m.name), el("div", "tx-meta", `${m.count}× · ${m.category}` + (m.frequent ? " · adds up fast" : "")));
    const amt = el("div", "tx-amt", gbp0(m.total));
    amt.append(el("div", "tx-meta", `≈ ${gbp0(m.perYear)}/yr`));
    li.append(el("div", "tx-icon", icon(m.category)), main, amt);
    return li;
  }) : [el("li", "muted small", "No leaks found in this period. Nice.")]));

  renderUnknown(txs, withData, p, sum);
  renderHomeBudgets(sum, p, today);
  renderFun(txs, withData, today);
  renderTrend(txs, withData, periods);
  renderAccounts(txs);
}

function renderSafe(txs, withData, p, kept, today) {
  const recurring = findRecurring(txs, withData);
  const r = safeToSpend({ left: kept, recurring, txs, start: p.start, todayIso: today, nextPayday: p.nextPayday, plans: vault.data.plans });
  if (!r) return;
  $("home-safe").hidden = false;
  $("home-safe-week").textContent = gbp0(r.perWeek);
  $("home-safe-note").textContent = r.free > 0
    ? `${gbp0(r.perDay)} a day for ${r.days} day${r.days === 1 ? "" : "s"}` + (r.committed ? `, after ${gbp0(r.committed)} of bills and Klarna still to come.` : ".")
    : `Your bills and Klarna still to come (${gbp0(r.committed)}) are more than what's left. Spend only on essentials until payday.`;
  $("home-safe-more").hidden = !r.still.length;
  $("home-safe-list").replaceChildren(...r.still.map((x) => {
    const li = el("li"); li.append(el("span", "", `${icon(x.category)} ${x.name} · ${shortDate(x.date)}`), el("span", "", gbp(x.pence))); return li;
  }));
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

// Monthly nudge to add fresh statements.
function renderReminder(txs, today) {
  const box = $("home-reminder");
  if (!txs.length) { box.hidden = true; return; }
  const lastImport = txs.reduce((m, t) => (t.importedAt && t.importedAt > m ? t.importedAt : m), "").slice(0, 10) || txs[0].date;
  const sinceImport = daysBetween(lastImport, today);
  const sinceData = daysBetween(txs[0].date, today);
  const missing = vault.data.accounts.filter((a) => a.id !== "klarna" && !txs.some((t) => t.accountId === a.id)).map((a) => a.name);
  const msgs = [];
  if (sinceImport >= 28 || sinceData >= 35) msgs.push(`📬 Time for this month's statements. Your newest data is from ${fmtDate(txs[0].date)}. Add Monzo, Lloyds and Capital One to keep your numbers right.`);
  if (missing.length) msgs.push(`Still missing: ${missing.join(", ")}.`);
  box.hidden = !msgs.length;
  $("home-reminder-text").textContent = msgs.join(" ");
}
$("home-reminder-btn").addEventListener("click", () => switchTab("import"));

function renderDue(txs, today) {
  const due = dueDates(txs, vault.data.balances, today, vault.data.plans).filter((d) => daysBetween(today, d.date) <= 21);
  $("home-due-card").hidden = !due.length;
  $("home-due").replaceChildren(...due.map((d) => {
    const n = daysBetween(today, d.date);
    const when = n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`;
    const li = el("li");
    if (n <= 3) li.className = "urgent";
    const left = el("span", "", `${accountName(d.account)}${d.plan ? " · " + d.plan : ""} · ${dayName(d.date)} (${when})`);
    const amt = d.source === "statement"
      ? (d.full ? `${gbp(d.full)} in full` : d.amount ? `min ${gbp(d.amount)}` : "")
      : d.amount ? `≈ ${gbp(d.amount)}` : "";
    li.append(left, el("span", "", amt));
    return li;
  }));
}

function funLimit() {
  const set = vault.data.settings.funWeekly;
  if (set) return { pence: set, auto: false };
  const txs = vault.data.transactions;
  if (!txs.length) return { pence: 7500, auto: true };
  const avg = averages(txs, accountsWithData());
  // Wedding first: about 15% of take-home a month for fun, as a weekly amount.
  return { pence: Math.max(2500, Math.round((avg.income * 0.15 * 12) / 52 / 500) * 500), auto: true };
}

function renderFun(txs, withData, today) {
  const lim = funLimit();
  const latest = txs[0]?.date;
  const day = latest && daysBetween(latest, today) > 6 ? latest : today;
  const w = weekFun(txs, day, withData);
  const left = lim.pence - w.spent;
  $("fun-week").textContent = `${shortDate(w.monday)} – ${shortDate(w.sunday)}`;
  $("fun-left").replaceChildren((left < 0 ? "-" : "") + gbp0(left) + " ", el("small", "", left < 0 ? "over" : `left of ${gbp0(lim.pence)}`));
  $("fun-left").classList.toggle("neg", left < 0);
  const m = $("fun-meter");
  m.className = "meter big" + (left < 0 ? " lvl-over" : w.spent > lim.pence * 0.8 ? " lvl-warn" : "");
  m.firstElementChild.style.width = Math.min(100, (w.spent / lim.pence) * 100) + "%";
  $("fun-text").textContent = `Eating out, takeaways, coffee, shopping, clothes and nights out: ${gbp0(w.spent)} so far this week.`
    + (day !== today ? " (Latest week in your statements.)" : "")
    + (lim.auto ? " The limit is worked out from your pay; change it below if you like." : "");
  $("fun-limit").value = lim.pence / 100;
}
$("fun-save").addEventListener("click", async () => {
  const v = Math.round(Number($("fun-limit").value) * 100);
  vault.data.settings.funWeekly = v > 0 ? v : null;
  await vault.save();
  $("fun-edit").open = false;
  renderHome();
});

function renderUnknown(txs, withData, p, sum) {
  const unknown = (sum.byCat.Other || 0) + (sum.byCat["Sent to India"] || 0);
  $("home-unknown-card").hidden = unknown <= 0;
  if (unknown <= 0) return;
  $("home-unknown-total").replaceChildren(gbp0(unknown) + " ", el("small", "", sum.spent ? `${Math.round((unknown / sum.spent) * 100)}% of this period's spending` : ""));
  const groups = new Map();
  for (const t of txs) {
    if (t.date < p.start || t.date > p.end || !["Other", "Sent to India"].includes(t.category)) continue;
    const v = spendValue(t, withData);
    if (v <= 0) continue;
    const g = groups.get(t.description) || { name: t.description, total: 0, n: 0 };
    g.total += v; g.n++; groups.set(t.description, g);
  }
  $("home-unknown").replaceChildren(...[...groups.values()].sort((a, b) => b.total - a.total).slice(0, 5).map((g) => {
    const li = el("li"); li.append(el("span", "", g.name), el("span", "", gbp0(g.total) + (g.n > 1 ? ` · ${g.n}×` : ""))); return li;
  }));
}
$("home-unknown-sort").addEventListener("click", () => {
  switchTab("tx");
  const cs = $("tx-category");
  cs.value = [...cs.options].some((o) => o.value === "Other") ? "Other" : "Sent to India";
  renderTxList();
});

function renderTrend(txs, withData, periods) {
  const box = $("home-trend");
  const last = periods.slice(0, 12).reverse();
  $("trend-title").textContent = periods[0]?.byPay === false ? "Last 12 months" : "Last 12 pay periods";
  if (!last.length) { box.replaceChildren(el("p", "muted small", "Add statements to see this.")); return; }
  const rows = last.map((q) => { const s2 = rangeSummary(txs, q.start, q.end, withData); return { q, kept: s2.income - s2.spent }; });
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.kept)));
  const anyNeg = rows.some((r) => r.kept < 0);
  box.replaceChildren(...rows.map(({ q, kept }) => {
    const col = el("button", "col" + (q.start === selectedStart ? " sel" : ""));
    col.type = "button";
    col.setAttribute("aria-label", `${periodLabel(q)}: kept ${signed0(kept)}`);
    const area = el("div", "area");
    const up = el("div", "up"), down = el("div", "down");
    if (!anyNeg) down.style.flex = "0";
    const h = (Math.abs(kept) / max) * 100 + "%";
    if (kept >= 0) { const bar = el("span", "bar-up"); bar.style.height = h; up.append(bar); }
    else { const bar = el("span", "bar-down"); bar.style.height = h; down.append(bar); }
    area.append(up, el("div", "zero"), down);
    const lab = q.byPay ? shortDate(q.start).split(" ")[1] : monthName(q.start.slice(0, 7), { month: "short" });
    col.append(area, el("small", "", lab.slice(0, 3)));
    col.addEventListener("click", () => { selectedStart = q.start; renderHome(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    return col;
  }));
}

function stepPeriod(delta) {
  const periods = payPeriods(vault.data.transactions, todayIso());
  const idx = periods.findIndex((q) => q.start === selectedStart);
  const next = periods[idx + delta];
  if (next) { selectedStart = next.start; renderHome(); }
}
$("m-prev").addEventListener("click", () => stepPeriod(1));
$("m-next").addEventListener("click", () => stepPeriod(-1));

function goalNumbers(withData) {
  const txs = vault.data.transactions;
  const g = vault.data.goal;
  const paid = weddingPaid(txs, withData);
  const avg = txs.length ? averages(txs, withData) : null;
  const st = avg ? goalStatus(g, avg, todayIso(), paid) : null;
  return { g, paid, avg, st, progress: (g.saved || 0) + paid };
}

function renderHomeBudgets(sum, p, today) {
  const box = $("home-budgets");
  box.replaceChildren();
  const days = daysBetween(p.start, p.end) + 1;
  const dayNo = today >= p.start && today <= p.end ? daysBetween(p.start, today) + 1 : days;
  // Budgets are monthly; a pay period is about a month.
  const rows = budgetStatus(vault.data.budgets, sum, dayNo, days);
  $("home-budgets-card").hidden = !rows.length;
  for (const r of rows) {
    const label = el("div", "bar-label");
    const warn = r.level === "over" ? " · over budget" : r.level === "warn" ? " · getting close" : "";
    label.append(el("span", "", `${icon(r.category)}  ${r.category}${warn}`), el("span", "", `${gbp0(r.spent)} of ${gbp0(r.budget)}`));
    const meter = el("div", "meter lvl-" + r.level);
    const fill = el("span");
    fill.style.width = Math.min(100, (r.spent / r.budget) * 100) + "%";
    meter.append(fill);
    box.append(label, meter);
  }
}

// ---- advice ---------------------------------------------------------------
function renderAdvice() {
  const txs = vault.data.transactions;
  const withData = accountsWithData();
  const g = vault.data.goal;
  $("goal-title").textContent = g.name;
  $("goal-name").value = g.name;
  $("goal-target").value = g.target / 100;
  $("goal-date").value = g.date;
  $("goal-saved").value = (g.saved || 0) / 100;

  // Money moved into a Monzo pot with "wedding" in its name, as a hint.
  const pot = txs.filter((t) => t.kind === "transfer" && /wedding/i.test(t.description)).reduce((s, t) => s - t.pence, 0);
  $("goal-pot-hint").textContent = pot > 0 ? `Your statements show ${gbp(pot)} moved into a wedding pot.` : "";

  const body = $("goal-body");
  body.replaceChildren();
  if (!txs.length) {
    body.append(el("p", "", `Goal: £${Math.round(g.target / 100).toLocaleString("en-GB")} by ${fmtDate(g.date)}. Add a few months of statements and I'll tell you if you're on track and how to get there.`));
    for (const id of ["tips", "cats", "recurring", "budgets", "months"]) $(id).replaceChildren();
    resetPlan("Add a few months of statements and your plan appears here.");
    $("tips-note").textContent = $("cats-note").textContent = $("recurring-note").textContent = "";
    return;
  }
  const { avg, st, paid, progress } = goalNumbers(withData);
  const monthsLeft = Math.max(0, Math.round(st.monthsLeft * 10) / 10);
  const pct = g.target ? Math.min(100, (progress / g.target) * 100) : 0;
  const amt = el("div", "hero-amount");
  amt.append(gbp0(Math.min(progress, g.target)) + " ", el("span", "hero-of", `of ${gbp0(g.target)} by ${fmtDate(g.date)}`));
  body.append(amt);
  const meter = el("div", "meter big"); const fill = el("span"); fill.style.width = pct + "%"; meter.append(fill); body.append(meter);
  body.append(el("div", "small", `${gbp0(paid)} already paid for the wedding (anything in the 💍 Wedding category, including money sent to India) + ${gbp0(g.saved || 0)} put aside.`));
  const box = el("div", "goal-status");
  if (st.done) box.append(el("div", "status good", "✓ You've covered the full amount. Well done!"));
  else {
    box.append(el("div", "", `Still needed: ${gbp0(st.remaining)}. That's about ${gbp0(st.perMonthNeeded)} a month for the next ${monthsLeft} months.`));
    box.append(el("div", "", `Recently about ${gbp0(Math.max(0, st.canSave))} a month is left over after everyday spending.`));
    box.append(el("div", "status " + (st.onTrack ? "good" : "bad"), st.onTrack
      ? "✓ You're on track. Move the money aside as soon as you're paid, so it doesn't get spent."
      : `✗ You're short by about ${gbp0(st.gap)} a month. See the ideas below.`));
  }
  body.append(box);
  const sentIndia = txs.filter((t) => t.category === "Sent to India").length;
  if (sentIndia) body.append(el("p", "small", `⚠ ${sentIndia} transfer${sentIndia === 1 ? "" : "s"} to India not sorted yet. In 📋 Spending, set each one to 💍 Wedding or 🎓 Education loan so they count in the right place.`));
  if (avg.partialOnly) body.append(el("p", "small", "Based on part of a month only. Add more statements for a more reliable picture."));
  if (!withData.has("monzo") || !withData.has("lloyds")) {
    body.append(el("p", "small", "Income is only counted from the bank statements you've added, so add both Monzo and Lloyds for an accurate picture."));
  }

  renderLoan(txs, withData, avg);
  renderOwe(txs);

  // Tips
  const recurring = findRecurring(txs, withData);
  renderPlan(txs, withData, avg, recurring, st, paid);
  renderEmergency(txs, withData, avg, recurring);
  const tips = buildTips({ avg, recurring, txs, withData, goal: g, todayIso: todayIso() });
  const totalSave = tips.reduce((s, t) => s + t.monthlySaving, 0);
  $("tips-note").textContent = tips.length
    ? `Doing all of these could free up about ${gbp0(totalSave)} a month` + (st.gap && !st.done ? `, against a gap of ${gbp0(st.gap)}.` : ".")
    : "Nothing stands out yet. Add more statements and check again.";
  if (st.gap && !st.done && totalSave < st.gap * 0.7) {
    $("tips-note").textContent += " Cutting back alone won't close the gap in time. Other options: add any savings you already have under \"Change goal\", put any spare money (a bonus, gifts) straight into the fund, agree with your partner which costs they'll cover, or trim the wedding budget itself.";
  }
  $("tips").replaceChildren(...tips.map((t) => {
    const li = el("li");
    if (t.kind === "warning") { li.append(el("div", "warnline", "⚠ " + t.text)); return li; }
    const head = el("div", "tip-head");
    const title = t.category ? `${icon(t.category)}  ${t.category}` : t.kind === "subscriptions" ? "🔁  Subscriptions" : t.kind === "bnpl" ? "💳  Buy now, pay later" : "Tip";
    head.append(el("span", "", title), el("span", "muted small", t.currentMonthly ? `${gbp0(t.currentMonthly)}/month now` : ""));
    li.append(head, el("div", "", t.text));
    if (t.monthlySaving > 0) {
      li.append(el("span", "tip-save", `Save ~${gbp0(t.monthlySaving)}/month` + (t.byGoal ? ` · ${gbp0(t.byGoal)} by ${monthName(g.date.slice(0, 7), { month: "short" })}` : "")));
    }
    if (t.items) {
      const ul = el("ul", "tx-list");
      for (const r of t.items) {
        const row = el("li");
        row.append(el("div", "tx-main", r.name), el("div", "tx-amt", `${gbp(r.amount)} ${r.period}`));
        ul.append(row);
      }
      li.append(ul);
    }
    return li;
  }));

  // Categories (single series: one colour, labelled directly)
  const cats = Object.entries(avg.byCat).filter(([, v]) => v > 0).sort((a, b) => b[1] - a[1]);
  const total = cats.reduce((s, [, v]) => s + v, 0);
  const label = avg.months.map((m) => new Date(m + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "short" })).reverse().join(", ");
  $("cats-note").textContent = `Average per month (${label}): ${gbp0(avg.spent)} spent. To fix a wrong category, change it in Transactions.`;
  catBars($("cats"), cats, total);

  // Recurring
  $("recurring-note").textContent = recurring.length
    ? `Payments that repeat. Together about ${gbp0(recurring.reduce((s, r) => s + r.perMonth, 0))} a month.`
    : "None found yet. This needs at least two months of statements.";
  $("recurring").replaceChildren(...recurring.map((r) => {
    const li = el("li");
    const main = el("div", "tx-main");
    main.append(el("div", "tx-desc", r.name), el("div", "tx-meta", `${r.period} · last ${fmtDate(r.lastDate)} · ${gbp0(r.perYear)} a year`));
    li.append(main, el("div", "tx-amt", gbp(r.amount)));
    return li;
  }));

  renderBudgetEditor(avg);

  // Month by month (a table: exact numbers matter more than shape here)
  const months = monthsWithData(txs).slice(0, 6);
  $("months").replaceChildren(...months.map((m) => {
    const s2 = monthSummary(txs, m.month, withData);
    const tr = el("tr");
    const name = new Date(m.month + "-01T12:00:00Z").toLocaleDateString("en-GB", { month: "short", year: "2-digit" }) + (m.complete ? "" : " (so far)");
    const left = s2.income - s2.spent;
    tr.append(el("td", "", name), el("td", "", gbp0(s2.spent)), el("td", "", gbp0(s2.income)), el("td", left < 0 ? "neg" : "", (left < 0 ? "-" : "") + gbp0(left)));
    return tr;
  }));
}

// ---- the plan -------------------------------------------------------------
const pct = (x) => Math.round(x * 100) + "%";
function futureValue(monthly, annualPct, years) {
  const r = annualPct / 100 / 12, n = years * 12;
  return monthly * ((Math.pow(1 + r, n) - 1) / r);
}

function resetPlan(text) {
  $("plan-rate").textContent = "—";
  $("plan-rate-sub").textContent = text;
  for (const id of ["plan-ess", "plan-life", "plan-comm"]) $(id).textContent = "£0";
  $("plan-basis").textContent = "";
  $("plan-steps").replaceChildren();
}

function renderPlan(txs, withData, avg, recurring, st, paid) {
  const today = todayIso();
  const p = buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: loanFigures(), goal: vault.data.goal, goalPaid: paid, todayIso: today, plans: vault.data.plans });
  const label = avg.months.map((m) => monthName(m, { month: "short" })).reverse().join(", ");
  $("plan-rate").textContent = p.income > 0 ? pct(p.savingsRate) : "—";
  $("plan-rate").classList.toggle("neg", p.kept < 0);
  $("plan-rate-sub").textContent = p.income > 0
    ? `of your take-home kept: ${signed0(p.kept)} of ${gbp0(p.income)} a month. Wealthy people aim for 20% or more.`
    : "No pay found yet. Add your Lloyds and Monzo statements.";
  $("plan-ess").textContent = gbp0(p.essentials);
  $("plan-life").textContent = gbp0(p.lifestyle);
  $("plan-comm").textContent = gbp0(p.commitments);
  $("plan-basis").textContent = `Monthly average of ${label}. Follow the steps in order: each one makes the next easier.`;

  const steps = [];
  const step = (title, status, statusText, number, body, actions, list, extra) => {
    const li = el("li");
    const head = el("div", "step-head");
    head.append(el("span", "step-no", String(steps.length + 1)), el("h2", "", title));
    if (statusText) head.append(el("span", "step-status " + status, statusText));
    li.append(head);
    if (number) { const n = el("div", "your-number"); n.append(number[0] + " ", el("small", "", number[1])); li.append(n); }
    if (body) li.append(el("p", "small muted", body));
    if (list?.length) {
      const ul = el("ul", "mini-list");
      for (const [a, b] of list) { const r = el("li"); r.append(el("span", "", a), el("span", "", b)); ul.append(r); }
      li.append(ul);
    }
    if (extra) li.append(extra);
    if (actions?.length) { const ol = el("ul", "do"); for (const a of actions) ol.append(el("li", "", a)); li.append(ol); }
    steps.push(li);
  };

  const wedding = st && !st.done ? Math.round(st.perMonthNeeded / 500) * 500 : 0;
  const weddingMonths = st ? Math.max(0, Math.round(st.monthsLeft)) : 0;

  // 1. Pay yourself first
  const gap20 = Math.max(0, p.target20 - p.kept);
  step("Pay yourself first", p.savingsRate >= 0.2 ? "good" : "bad", p.savingsRate >= 0.2 ? "Doing it" : "Not yet",
    [gbp0(Math.max(p.target20, wedding)), wedding > p.target20 ? "a month until the wedding" : "a month (20% of take-home)"],
    "The rich don't save what's left after spending. They move savings out on payday, then live on the rest.",
    [
      wedding && p.target20 > wedding ? `On payday, set two automatic transfers from Lloyds: ${gbp0(wedding)} to a Wedding pot and ${gbp0(p.target20 - wedding)} to an Emergency pot.`
        : wedding ? `On payday, set an automatic transfer of ${gbp0(wedding)} from Lloyds to a Wedding pot. Until February, all saving goes there.`
        : `On payday, set an automatic transfer of ${gbp0(p.target20)} to a savings pot.`,
      gap20 > 0 ? `You keep about ${gbp0(Math.max(0, p.kept))} now, so you need to free up ${gbp0(gap20)} a month. Steps 5 and 6 show where.` : `You're already there. Stretch goal: ${gbp0(p.target30)} a month (30%).`,
    ]);

  // 2. Wedding first (it's under 6 months away)
  if (st && !st.done) {
    step("Wedding fund comes first", st.onTrack ? "good" : "bad", st.onTrack ? "On track" : `Short ${gbp0(st.gap)}/mo`,
      [gbp0(st.perMonthNeeded), `a month for the next ${weddingMonths} month${weddingMonths === 1 ? "" : "s"}`],
      `${gbp0(st.progress)} of ${gbp0(vault.data.goal.target)} covered so far. With a date this close, this beats every other goal. Keep it in savings, never invested.`,
      st.onTrack ? ["Keep the payday transfer going. Don't dip into the pot."] : [
        `To close the ${gbp0(st.gap)} gap: take it from the leaks in step 5 first, then pause the emergency fund top-ups until February.`,
        "Put any extra money (bonus, gifts, refunds) straight into the Wedding pot.",
      ]);
  }

  // 3. Cards: never late, cheapest to clear first
  const due = dueDates(txs, vault.data.balances, today, vault.data.plans);
  if (p.debts.length) {
    const hasCard = p.debts.some((d) => d.name !== "Education loan");
    step("Pay cards on time, clear the costly ones", hasCard ? "bad" : "good", hasCard ? "Do next" : "Only the loan",
      null,
      "Paying off a 30% card is a guaranteed 30% return. No investment beats that. Payoff order:",
      [
        "Set a Direct Debit on Capital One for the full balance, so you never pay interest or a late fee.",
        "Don't start new Monzo Flex or Klarna plans. Finish the ones you have.",
        "Keep paying the education loan as agreed. Overpay it only after the wedding and the emergency fund.",
      ],
      [
        ...p.debts.map((d, i) => [`${i + 1}. ${d.name}`, d.amount ? gbp0(d.amount) : d.monthly ? `${gbp0(d.monthly)}/mo` : d.inr ? inr(d.inr) : "—"]),
        ...due.map((d) => [`⏰ ${accountName(d.account)}${d.plan ? " · " + d.plan : ""} due`, `${dayName(d.date)}${d.amount ? " · " + gbp(d.amount) : ""}`]),
      ]);
  }

  // 4. Emergency fund
  const em = emergencyNumbers(p, txs);
  const afterWedding = wedding || p.target20;
  const monthsToFill = afterWedding > 0 ? Math.ceil(Math.max(0, p.emergency3 - em.have) / afterWedding) : null;
  step("Build your emergency fund", em.have >= p.emergency3 ? "good" : "todo", em.have >= p.emergency3 ? "3 months done" : "After the wedding",
    [gbp0(p.emergency3), `goal: 3 months of must-pays · you have ${gbp0(em.have)}`],
    `About ${gbp0(p.monthlyNeeds)} a month covers rent, bills, food, travel and the loan. Three months of that stops a surprise bill turning into card debt. Six months (${gbp0(p.emergency6)}) is the long-term aim.`,
    [
      "Keep it in an easy-access savings account or a Monzo savings pot, separate from spending.",
      monthsToFill ? `From March, move the ${gbp0(afterWedding)} you were saving for the wedding here instead. It'll be full in about ${monthsToFill} month${monthsToFill === 1 ? "" : "s"}.` : "",
    ].filter(Boolean));

  // 5. Leaks
  const leakActions = p.merchants.slice(0, 3).map((m) => `${m.name}: ${gbp0(m.perMonth)} a month is ${gbp0(m.perYear)} a year. A third less saves ${gbp0(m.perYear / 3)} a year.`);
  step("Plug the leaks", p.lifestyleOver > 0 ? "bad" : "good", p.lifestyleOver > 0 ? `${gbp0(p.lifestyleOver)}/mo over` : "Under control",
    [gbp0(p.lifestyle), `a month on lifestyle (aim: ${gbp0(p.lifestyleTarget)})`],
    `Your weekly fun money on Home is ${gbp0(funLimit().pence)}. Your biggest non-essential places, per month:`,
    leakActions.length ? leakActions : null,
    p.merchants.map((m) => [`${icon(m.category)}  ${m.name}`, `${gbp0(m.perMonth)}/mo · ${gbp0(m.perYear)}/yr`]));

  // 6. Subscriptions to check
  const flags = subscriptionFlags(recurring, txs, vault.data.subsKept);
  if (flags.length) {
    const toCheck = flags.filter((f) => !f.kept);
    const box = el("div");
    for (const f of flags) {
      const row = el("div", "sub-row" + (f.kept ? " kept" : ""));
      const top = el("div", "row");
      top.append(el("span", "", f.name), el("span", "muted", `${gbp(f.amount)} ${f.period} · ${gbp0(f.perYear)}/yr`));
      row.append(top);
      if (!f.kept && f.reasons.length) row.append(el("div", "why", "Check: " + f.reasons.join(", ")));
      const btn = el("button", "secondary", f.kept ? "Undo: I use it" : "✓ I use it");
      btn.type = "button";
      btn.addEventListener("click", async () => {
        if (f.kept) delete vault.data.subsKept[f.key]; else vault.data.subsKept[f.key] = true;
        await vault.save(); renderAdvice();
      });
      row.append(btn);
      box.append(row);
    }
    const checkYear = toCheck.reduce((s2, f) => s2 + f.perYear, 0);
    step("Cancel what you don't use", toCheck.length ? "todo" : "good", toCheck.length ? `${toCheck.length} to check` : "All checked",
      [gbp0(checkYear), "a year in subscriptions to check"],
      "If you didn't use it last month, cancel it today. Tap \"I use it\" on the ones you keep.",
      null, null, box);
  }

  // 7. Invest
  const investMonthly = Math.max(5000, Math.round(p.income * 0.1 / 1000) * 1000);
  const fv10 = futureValue(investMonthly, 6, 10), fv20 = futureValue(investMonthly, 6, 20);
  step("Make your money work", "todo", "After steps 2–4",
    [gbp0(investMonthly), "a month, invested"],
    `At a typical 6% a year that could grow to about ${gbp0(fv10)} in 10 years and ${gbp0(fv20)} in 20. Time in the market matters more than picking winners.`,
    [
      "Workplace pension: check you pay enough to get your employer's full match. It's free money.",
      "Stocks & Shares ISA: up to £20,000 a year, and you pay no tax on the growth.",
      "Pick one low-cost global index fund and add to it automatically every month.",
      "Only invest money you won't need for at least 5 years. Wedding money stays in savings.",
    ]);

  $("plan-steps").replaceChildren(...steps);
}

// Emergency savings: what you told the app, plus money moved into savings
// pots (not the wedding pot) in your statements.
function emergencyNumbers(p, txs) {
  const pots = txs.filter((t) => t.kind === "transfer" && /\bpot\b|savings/i.test(t.description) && !/wedding/i.test(t.description))
    .reduce((s2, t) => s2 - t.pence, 0);
  const have = Math.max(0, (vault.data.emergency.saved || 0) + Math.max(0, pots));
  return { have, pots: Math.max(0, pots) };
}

function renderEmergency(txs, withData, avg, recurring) {
  const p = buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: loanFigures(), goal: null, todayIso: todayIso() });
  const em = emergencyNumbers(p, txs);
  $("emerg-saved").value = (vault.data.emergency.saved || 0) / 100;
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
  vault.data.emergency.saved = Math.max(0, Math.round(Number($("emerg-saved").value) * 100) || 0);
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

function renderBudgetEditor(avg) {
  const budgets = vault.data.budgets;
  const cats = [...new Set([...Object.keys(budgets), ...Object.keys(avg.byCat)])]
    .filter((c) => (avg.byCat[c] || 0) > 0 || budgets[c])
    .sort((a, b) => (avg.byCat[b] || 0) - (avg.byCat[a] || 0));
  $("budgets").replaceChildren(...cats.map((c) => {
    const li = el("li");
    const row = el("div", "row");
    const left = el("div");
    left.append(el("div", "", c), el("div", "tx-meta", `usually ${gbp0(avg.byCat[c] || 0)} a month`));
    const input = el("input");
    input.type = "number"; input.min = "0"; input.step = "5"; input.inputMode = "decimal";
    input.placeholder = "No limit";
    input.setAttribute("aria-label", `Monthly budget for ${c} in pounds`);
    if (budgets[c]) input.value = budgets[c] / 100;
    input.addEventListener("change", async () => {
      const v = Math.round(Number(input.value) * 100);
      if (v > 0) budgets[c] = v; else delete budgets[c];
      await vault.save();
    });
    row.append(left, input);
    li.append(row);
    return li;
  }));
}

$("budget-suggest").addEventListener("click", async () => {
  const avg = averages(vault.data.transactions, accountsWithData());
  Object.assign(vault.data.budgets, suggestBudgets(avg));
  await vault.save();
  renderAdvice();
});

$("goal-save").addEventListener("click", async () => {
  const g = vault.data.goal;
  g.name = $("goal-name").value.trim() || "Savings goal";
  g.target = Math.max(0, Math.round(Number($("goal-target").value) * 100));
  if ($("goal-date").value) g.date = $("goal-date").value;
  g.saved = Math.max(0, Math.round(Number($("goal-saved").value) * 100));
  await vault.save();
  $("goal-edit").open = false;
  renderAdvice();
});

function txItem(t, { editable = false } = {}) {
  const li = document.createElement("li");
  li.append(el("div", "tx-icon", t.pence > 0 && t.kind === "income" ? "💷" : t.kind === "transfer" ? "↔️" : t.kind === "repayment" ? "💳" : icon(t.category)));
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
    for (const c of CATEGORIES) csel.add(new Option(`${icon(c)} ${c}`, c, false, c === t.category));
    csel.addEventListener("change", async () => {
      learnCategory(t, csel.value, vault.data.categoryRules);
      refreshDerived();
      await vault.save();
      renderTxList();
    });
    if (t.movedToFlex) meta.append(" ", el("span", "tx-kind", "Moved to Flex, counted there"));
    const wrap = el("div", "tx-selects");
    wrap.append(csel, sel);
    main.append(wrap);
  } else if (t.category && t.kind === "spend") {
    const tag = el("span", "tx-kind", t.category);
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

// ---- transactions list ----------------------------------------------------
function renderTxFilters() {
  const sel = $("tx-account");
  const cur = sel.value;
  sel.replaceChildren(new Option("All accounts", ""), ...vault.data.accounts.map((a) => new Option(a.name, a.id, false, a.id === cur)));
  const cs = $("tx-category");
  const cc = cs.value;
  const used = new Set(vault.data.transactions.map((t) => t.category));
  cs.replaceChildren(new Option("All categories", ""), ...CATEGORIES.filter((c) => used.has(c)).map((c) => new Option(`${icon(c)} ${c}`, c, false, c === cc)));
}

function renderUnsorted() {
  const box = $("tx-unsorted");
  const txs = vault.data.transactions.filter((t) => t.kind === "spend");
  const other = txs.filter((t) => t.category === "Other").length;
  const india = txs.filter((t) => t.category === "Sent to India").length;
  box.replaceChildren();
  if (!other && !india) { box.hidden = true; return; }
  box.append(el("div", "", "Help the app learn: pick a category under each of these. It remembers the shop for next time (transfers to India are asked one by one)."));
  const row = el("div", "btn-row");
  const add = (cat, n) => {
    if (!n) return;
    const b = el("button", "secondary", `${icon(cat)} ${n} in ${cat}`);
    b.type = "button";
    b.addEventListener("click", () => { renderTxFilters(); $("tx-category").value = cat; renderTxList(); });
    row.append(b);
  };
  add("Other", other);
  add("Sent to India", india);
  box.append(row);
  box.hidden = false;
}

function renderTxList() {
  renderUnsorted();
  const q = $("tx-search").value.trim().toLowerCase();
  const acct = $("tx-account").value;
  const cat = $("tx-category").value;
  const list = vault.data.transactions.filter((t) => (!acct || t.accountId === acct) && (!cat || t.category === cat) && (!q || t.description.toLowerCase().includes(q)));
  const shown = list.slice(0, 200);
  const out = list.filter((t) => t.pence < 0).reduce((s, t) => s - t.pence, 0);
  $("tx-summary").textContent = list.length
    ? `${list.length} transactions · money out ${gbp(out)}` + (list.length > shown.length ? ` · showing the latest ${shown.length}` : "") + ". Tap the label under one to correct it."
    : "No transactions yet. Use \"Add statement\" first.";
  if (list.length) $("tx-summary").textContent += " Changing a category also teaches the app for that shop next time.";
  $("tx-list").replaceChildren(...shown.map((t) => txItem(t, { editable: true })));
}
$("tx-search").addEventListener("input", renderTxList);
$("tx-account").addEventListener("change", renderTxList);
$("tx-category").addEventListener("change", renderTxList);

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

function switchTab(name) {
  for (const b of document.querySelectorAll(".tab")) b.classList.toggle("active", b.dataset.tab === name);
  for (const t of ["home", "import", "advice", "tx", "settings"]) $("tab-" + t).hidden = name !== t;
  if (name === "advice") renderAdvice();
  if (name === "home") renderHome();
  if (name === "import") { renderImportForm(); renderStatements(); }
  if (name === "tx") { renderTxFilters(); renderTxList(); }
  if (name === "settings") renderSettings();
}

function enterApp() {
  markActive();
  refreshDerived();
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
