// The screens. Everything runs on the phone; nothing is sent anywhere.
import { Vault } from "./vault.js";
import { idbStore, requestPersistence } from "./store.js";
import { WrongPassword } from "./crypto.js";
import { readStatement, readPdfStatement, mergeTransactions, layoutPreview } from "./importers.js";
import { pdfToLines } from "./pdf.js";
import { classifyAll, countsAsSpending } from "./transfers.js";
import { CATEGORIES, CATEGORY_ICON, categoriseAll, learnCategory } from "./categories.js";
import {
  averages, monthSummary, monthsWithData, findRecurring, goalStatus, buildTips, budgetStatus, suggestBudgets,
  weddingPaid, loanPayoff, buckets, topMerchants, buildPlan, spendValue,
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

let selectedMonth = null;
const BUCKET_COLOR = { Essentials: "var(--c1)", Lifestyle: "var(--c2)", Commitments: "var(--c3)" };
const BUCKET_NOTE = { Essentials: "rent, bills, food, travel", Lifestyle: "eating out, shopping, fun", Commitments: "loan, India, wedding, fees" };
const signed0 = (p) => (p < 0 ? "-" : "") + gbp0(p);

function renderHome() {
  const txs = vault.data.transactions;
  const withData = accountsWithData();
  const months = monthsWithData(txs); // newest first
  if (!selectedMonth || !months.some((m) => m.month === selectedMonth)) selectedMonth = months[0]?.month ?? new Date().toISOString().slice(0, 7);
  const idx = months.findIndex((m) => m.month === selectedMonth);
  $("m-prev").disabled = idx < 0 || idx >= months.length - 1;
  $("m-next").disabled = idx <= 0;
  const month = selectedMonth;
  const info = months[idx];
  const sum = monthSummary(txs, month, withData);
  const kept = sum.income - sum.spent;

  $("home-title").textContent = txs.length ? monthName(month) : "This month";
  $("home-sub").textContent = !txs.length ? "" : info && !info.complete ? "so far this month" : `${idx + 1} of ${months.length} months`;
  $("home-left").textContent = signed0(kept);
  $("home-left").classList.toggle("neg", kept < 0);
  $("home-income").textContent = gbp0(sum.income);
  $("home-spent").textContent = gbp0(sum.spent);

  const rate = $("home-rate");
  if (sum.income > 0) {
    const pct = Math.round((kept / sum.income) * 100);
    rate.className = "chip " + (pct >= 20 ? "good" : pct < 0 ? "bad" : "neutral");
    rate.textContent = `${pct}% of income kept`;
  } else { rate.className = "chip neutral"; rate.textContent = txs.length ? "No income found this month" : "—"; }

  // Compare with the other complete months.
  const others = months.filter((m) => m.complete && m.month !== month).map((m) => monthSummary(txs, m.month, withData));
  if (others.length && txs.length) {
    const usual = others.reduce((s, o) => s + (o.income - o.spent), 0) / others.length;
    const diff = Math.round(kept - usual);
    $("home-vs").textContent = Math.abs(diff) < 1000 ? "about your usual" : `${gbp0(diff)} ${diff > 0 ? "more" : "less"} than your usual`;
  } else $("home-vs").textContent = "";
  $("home-note").textContent = txs.length
    ? "Moving money between your own accounts and paying off cards aren't counted, so nothing is counted twice."
    : "Tap ➕ Add below to add your first statement.";

  // Essentials / Lifestyle / Commitments
  const b = buckets(sum.byCat);
  const total = Object.values(b).reduce((s, v) => s + v, 0);
  $("home-stack").replaceChildren(...Object.entries(b).filter(([, v]) => v > 0).map(([k, v]) => {
    const s = el("span"); s.style.flex = String(v); s.style.background = BUCKET_COLOR[k]; s.title = `${k}: ${gbp0(v)}`; return s;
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

  // Biggest places
  const top = topMerchants(txs, [month], withData, 6);
  $("home-merchants").replaceChildren(...(top.length ? top.map((m) => {
    const li = el("li");
    const main = el("div", "tx-main");
    main.append(el("div", "tx-desc", m.name), el("div", "tx-meta", `${m.category || "Other"} · ${m.count} payment${m.count === 1 ? "" : "s"}`));
    li.append(el("div", "tx-icon", icon(m.category)), main, el("div", "tx-amt", gbp0(m.total)));
    return li;
  }) : [el("li", "muted small", "Nothing spent this month yet.")]));

  renderUnknown(txs, withData, month, sum);
  renderHomeBudgets(sum, month);
  renderTrend(txs, withData, months);

  $("account-list").replaceChildren(...vault.data.accounts.map((a) => {
    const mine = txs.filter((t) => t.accountId === a.id);
    const li = el("li");
    const name = el("span", "", a.name + " ");
    name.append(el("small", "", a.kind === "bank" ? "bank" : "credit"));
    li.append(name, el("small", "", mine.length ? `${mine.length} · up to ${fmtDate(mine[0].date)}` : "no statement yet"));
    return li;
  }));
  const n = txs.length;
  $("tx-count").textContent = `${n} transaction${n === 1 ? "" : "s"} stored.`;
}

function renderUnknown(txs, withData, month, sum) {
  const unknown = (sum.byCat.Other || 0) + (sum.byCat["Sent to India"] || 0);
  $("home-unknown-card").hidden = unknown <= 0;
  if (unknown <= 0) return;
  $("home-unknown-total").replaceChildren(gbp0(unknown) + " ", el("small", "", sum.spent ? `${Math.round((unknown / sum.spent) * 100)}% of this month's spending` : ""));
  const groups = new Map();
  for (const t of txs) {
    if (t.date.slice(0, 7) !== month || !["Other", "Sent to India"].includes(t.category)) continue;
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

function renderTrend(txs, withData, months) {
  const box = $("home-trend");
  const last = months.slice(0, 12).reverse();
  if (!last.length) { box.replaceChildren(el("p", "muted small", "Add statements to see your months.")); return; }
  const rows = last.map((m) => { const s = monthSummary(txs, m.month, withData); return { month: m.month, kept: s.income - s.spent }; });
  const max = Math.max(1, ...rows.map((r) => Math.abs(r.kept)));
  const anyNeg = rows.some((r) => r.kept < 0);
  box.replaceChildren(...rows.map((r) => {
    const col = el("button", "col" + (r.month === selectedMonth ? " sel" : ""));
    col.type = "button";
    col.setAttribute("aria-label", `${monthName(r.month)}: kept ${signed0(r.kept)}`);
    const area = el("div", "area");
    const up = el("div", "up"), down = el("div", "down");
    if (!anyNeg) down.style.flex = "0";
    const h = (Math.abs(r.kept) / max) * 100 + "%";
    if (r.kept >= 0) { const bar = el("span", "bar-up"); bar.style.height = h; up.append(bar); }
    else { const bar = el("span", "bar-down"); bar.style.height = h; down.append(bar); }
    area.append(up, el("div", "zero"), down);
    col.append(area, el("small", "", monthName(r.month, { month: "short" }).slice(0, 3)));
    col.addEventListener("click", () => { selectedMonth = r.month; renderHome(); window.scrollTo({ top: 0, behavior: "smooth" }); });
    return col;
  }));
}

function stepMonth(delta) {
  const months = monthsWithData(vault.data.transactions);
  const idx = months.findIndex((m) => m.month === selectedMonth);
  const next = months[idx + delta];
  if (next) { selectedMonth = next.month; renderHome(); }
}
$("m-prev").addEventListener("click", () => stepMonth(1));
$("m-next").addEventListener("click", () => stepMonth(-1));

function goalNumbers(withData) {
  const txs = vault.data.transactions;
  const g = vault.data.goal;
  const paid = weddingPaid(txs, withData);
  const avg = txs.length ? averages(txs, withData) : null;
  const st = avg ? goalStatus(g, avg, todayIso(), paid) : null;
  return { g, paid, avg, st, progress: (g.saved || 0) + paid };
}

function renderHomeBudgets(sum, month) {
  const box = $("home-budgets");
  box.replaceChildren();
  const now = new Date();
  const isCurrent = month === now.toISOString().slice(0, 7);
  const [y, m] = month.split("-").map(Number);
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const rows = budgetStatus(vault.data.budgets, sum, isCurrent ? now.getUTCDate() : days, days);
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
  const p = buildPlan({ txs, withData, avg, recurring, balances: vault.data.balances, loan: vault.data.loan, goal: vault.data.goal, goalPaid: paid, todayIso: todayIso() });
  const label = avg.months.map((m) => monthName(m, { month: "short" })).reverse().join(", ");
  $("plan-rate").textContent = p.income > 0 ? pct(p.savingsRate) : "—";
  $("plan-rate").classList.toggle("neg", p.kept < 0);
  $("plan-rate-sub").textContent = p.income > 0
    ? `of your income kept: ${signed0(p.kept)} of ${gbp0(p.income)} a month. Wealthy people aim for 20% or more.`
    : "No income found yet. Add your Lloyds and Monzo statements.";
  $("plan-ess").textContent = gbp0(p.essentials);
  $("plan-life").textContent = gbp0(p.lifestyle);
  $("plan-comm").textContent = gbp0(p.commitments);
  $("plan-basis").textContent = `Monthly average of ${label}. Follow the steps in order: each one makes the next easier.`;

  const steps = [];
  const step = (title, status, statusText, number, body, actions, list) => {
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
    if (actions?.length) { const ol = el("ul", "do"); for (const a of actions) ol.append(el("li", "", a)); li.append(ol); }
    steps.push(li);
  };

  // 1. Pay yourself first
  const gap20 = Math.max(0, p.target20 - p.kept);
  step("Pay yourself first", p.savingsRate >= 0.2 ? "good" : "bad", p.savingsRate >= 0.2 ? "Doing it" : "Not yet",
    [gbp0(p.target20), "a month (20% of income)"],
    "The rich don't save what's left after spending. They move savings out first, then live on the rest.",
    [
      `The day after payday, set an automatic transfer of ${gbp0(p.target20)} from Lloyds into a separate savings pot. Do it once, then forget it.`,
      gap20 > 0 ? `You keep about ${gbp0(Math.max(0, p.kept))} now, so you need to free up ${gbp0(gap20)} a month. Steps 4 and 5 show exactly where.` : `You're already there. Stretch goal: ${gbp0(p.target30)} a month (30%).`,
    ]);

  // 2. Emergency fund
  step("Build a safety net", "todo", "Set up",
    [gbp0(p.emergency3), "first, then " + gbp0(p.emergency6)],
    `That's 3 months, then 6 months, of your must-pays (about ${gbp0(p.monthlyNeeds)} a month for essentials and commitments, not counting wedding costs). It stops a surprise bill turning into card debt.`,
    [
      "Keep it in an easy-access savings account or a Monzo savings pot, not in your spending account.",
      "The first part of your step 1 money goes here until it's full.",
    ]);

  // 3. Debt, most expensive first
  if (p.debts.length) {
    step("Clear expensive debt, in this order", p.debts.some((d) => d.name !== "Education loan") ? "bad" : "good",
      p.debts.some((d) => d.name !== "Education loan") ? "Do next" : "Only the loan",
      null,
      "Paying off a 30% card is a guaranteed 30% return. No investment beats that.",
      [
        "Pay Capital One in full by the due date every month (set a Direct Debit for the full balance).",
        "Don't start new Monzo Flex or Klarna plans. Finish the ones you have.",
        "Keep paying the education loan as agreed. Overpay it only after the steps above.",
      ],
      p.debts.map((d, i) => [`${i + 1}. ${d.name}`, d.amount ? gbp0(d.amount) : d.monthly ? `${gbp0(d.monthly)}/mo` : d.inr ? inr(d.inr) : "—"]));
  }

  // 4. Lifestyle leaks
  const leakActions = p.merchants.slice(0, 3).map((m) => `${m.name}: ${gbp0(m.perMonth)} a month is ${gbp0(m.perYear)} a year. Cutting it by a third saves ${gbp0(m.perYear / 3)} a year.`);
  step("Plug the leaks", p.lifestyleOver > 0 ? "bad" : "good", p.lifestyleOver > 0 ? `${gbp0(p.lifestyleOver)}/mo over` : "Under control",
    [gbp0(p.lifestyle), `a month on lifestyle (aim: ${gbp0(p.lifestyleTarget)}, 25% of income)`],
    "Your biggest non-essential places, averaged per month:",
    leakActions.length ? [...leakActions, "Give each one a monthly limit in Monthly budgets below. The month view will warn you."] : null,
    p.merchants.map((m) => [`${icon(m.category)}  ${m.name}`, `${gbp0(m.perMonth)}/mo · ${gbp0(m.perYear)}/yr`]));

  // 5. Subscriptions
  if (p.subs.length) {
    step("Cancel what you don't use", "todo", `${gbp0(p.subsPerYear)}/yr`,
      [gbp0(p.subsPerYear / 12), "a month on repeat payments"],
      "Go through each one. If you didn't use it last month, cancel it today.",
      null,
      p.subs.slice(0, 8).map((r) => [r.name, `${gbp(r.amount)} ${r.period}`]));
  }

  // 6. Goals
  if (st && !st.done) {
    step("Fund your goals", st.onTrack ? "good" : "bad", st.onTrack ? "On track" : `Short ${gbp0(st.gap)}/mo`,
      [gbp0(st.perMonthNeeded), `a month for ${vault.data.goal.name}`],
      `Give every goal its own pot and its own automatic transfer, so it never competes with spending. Details in Goals below.`,
      null);
  }

  // 7. Invest
  const investMonthly = Math.max(5000, Math.round(p.income * 0.1 / 1000) * 1000);
  const fv10 = futureValue(investMonthly, 6, 10), fv20 = futureValue(investMonthly, 6, 20);
  const ready = !p.debts.some((d) => d.name === "Capital One" || d.name === "Monzo Flex");
  step("Make your money work", ready ? "todo" : "bad", ready ? "Next" : "After steps 2–3",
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

const inr = (n) => "₹" + Math.round(n).toLocaleString("en-IN");

function renderLoan(txs, withData, avg) {
  const loan = vault.data.loan;
  $("loan-balance").value = loan.balanceInr ?? "";
  $("loan-rate").value = loan.ratePct ?? "";
  $("loan-fx").value = loan.inrPerGbp ?? "";
  const body = $("loan-body");
  body.replaceChildren();
  const paidAll = txs.filter((t) => t.category === "Education loan").reduce((s, t) => s - t.pence, 0);
  const monthly = Math.round(avg?.byCat?.["Education loan"] || 0);
  body.append(el("div", "hero-amount", inr(loan.balanceInr || 0)));
  body.append(el("div", "muted small", "still owed (update this when you get a loan statement)"));
  const grid = el("div", "loan-grid");
  const tile = (label, value) => { const d = el("div", "stat"); d.append(el("div", "stat-label", label), el("div", "stat-value", value)); return d; };
  grid.append(tile("Paying recently", monthly ? `${gbp0(monthly)}/mo` : "—"), tile("Paid in statements", gbp0(paidAll)));
  body.append(grid);
  if (!monthly) {
    body.append(el("p", "small", "No loan payments found yet. In 📋 Spending, set your loan payments (for example the money you send to India for it) to 🎓 Education loan."));
    return;
  }
  if (!loan.ratePct || !loan.inrPerGbp) {
    body.append(el("p", "small", "Add the interest rate and today's rupee rate under \"Loan details\" to see when it'll be paid off and how to save on interest."));
    return;
  }
  const balanceGbp = (loan.balanceInr / loan.inrPerGbp) * 100; // pence
  const now = loanPayoff(balanceGbp, loan.ratePct, monthly);
  if (!now) {
    body.append(el("p", "status bad", `At ${gbp0(monthly)} a month you're not covering the interest (about ${gbp0((balanceGbp * loan.ratePct) / 100 / 12)} a month), so the loan isn't shrinking.`));
    return;
  }
  const years = (m) => (m >= 12 ? `${Math.floor(m / 12)} yr${m >= 24 ? "s" : ""} ${m % 12 ? (m % 12) + " mo" : ""}` : `${m} months`).trim();
  body.append(el("p", "", `At ${gbp0(monthly)} a month it'll be paid off in about ${years(now.months)}, with about ${inr((now.interest / 100) * loan.inrPerGbp)} (${gbp0(now.interest)}) in interest.`));
  const extra = 5000;
  const faster = loanPayoff(balanceGbp, loan.ratePct, monthly + extra);
  if (faster) {
    const saved = now.interest - faster.interest;
    body.append(el("p", "small", `After the wedding: paying ${gbp0(extra)} more a month would clear it ${now.months - faster.months} months sooner and save about ${inr((saved / 100) * loan.inrPerGbp)} in interest.`));
  }
}

function renderOwe(txs) {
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

  const klarna = txs.filter((t) => t.repaysAccount === "klarna" || t.accountId === "klarna");
  const lastK = klarna[0];
  row("Klarna", "—", lastK ? `Klarna doesn't give a statement file. Last payment from your bank: ${gbp(-lastK.pence)} on ${fmtDate(lastK.date)}` : "Klarna doesn't give a statement file; its payments show in your bank statements");

  const loan = vault.data.loan;
  row("Education loan", "₹" + Math.round(loan.balanceInr || 0).toLocaleString("en-IN"), "see the loan card above");
  body.append(ul);
  if (cards > 0) {
    body.append(el("p", "small", `Cards and Flex: about ${gbp0(cards)} in total. Pay credit cards in full by the due date each month. Card interest is usually around 25–35% a year, which would eat into your wedding fund.`));
  }
}

$("loan-save").addEventListener("click", async () => {
  const loan = vault.data.loan;
  const num = (id) => { const v = Number($(id).value); return $(id).value === "" || !Number.isFinite(v) ? null : v; };
  loan.balanceInr = num("loan-balance") ?? 0;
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
      if (!prev || prev.asOf <= r.statementDate) vault.data.balances[pending.accountId] = { pence: r.balance, asOf: r.statementDate };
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
    } else {
      show("view-setup");
    }
  } catch {
    $("view-loading").textContent = "This browser is blocking storage. If you're in Private Browsing, switch it off.";
  }
})();
