// The "advisor": works out where money goes, recurring payments, progress
// towards a savings goal, and concrete ways to save. All maths, on the phone.
import { countsAsSpending } from "./transfers.js";
import { merchantKey, REMITTANCE } from "./categories.js";

const DAY = 86_400_000;
const toDay = (iso) => Date.parse(iso + "T00:00:00Z") / DAY;
export const monthOf = (iso) => iso.slice(0, 7);

function lastDayOfMonth(month) {
  const [y, m] = month.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
}

/** Amount (pence, positive) a transaction adds to spending: refunds subtract. */
export function spendValue(t, withData) {
  if (countsAsSpending(t, withData)) return -t.pence;
  if (t.kind === "refund") return -t.pence; // refund is positive -> negative spend
  return 0;
}

/**
 * Months that have data, newest first, with flags for complete months.
 * A month counts as complete if data reaches within 3 days of its end
 * (or a later month exists).
 */
export function monthsWithData(txs) {
  const months = [...new Set(txs.map((t) => monthOf(t.date)))].sort().reverse();
  const latest = txs.reduce((m, t) => (t.date > m ? t.date : m), "");
  return months.map((month, i) => ({
    month,
    complete: i > 0 || toDay(lastDayOfMonth(month)) - toDay(latest) <= 3,
  }));
}

export function monthSummary(txs, month, withData) {
  const inMonth = txs.filter((t) => monthOf(t.date) === month);
  const byCat = {};
  let spent = 0;
  for (const t of inMonth) {
    const v = spendValue(t, withData);
    if (!v) continue;
    spent += v;
    byCat[t.category || "Other"] = (byCat[t.category || "Other"] || 0) + v;
  }
  const income = inMonth.filter((t) => t.kind === "income").reduce((s, t) => s + t.pence, 0);
  return { month, spent, income, byCat };
}

/** Averages over up to the last 3 complete months (falls back to whatever exists). */
export function averages(txs, withData) {
  const months = monthsWithData(txs);
  let use = months.filter((m) => m.complete).slice(0, 3);
  if (!use.length) use = months.slice(0, 1);
  const sums = use.map((m) => monthSummary(txs, m.month, withData));
  const n = sums.length || 1;
  const byCat = {};
  for (const s of sums) for (const [c, v] of Object.entries(s.byCat)) byCat[c] = (byCat[c] || 0) + v / n;
  return {
    months: use.map((m) => m.month),
    partialOnly: !months.some((m) => m.complete),
    spent: sums.reduce((a, s) => a + s.spent, 0) / n,
    income: sums.reduce((a, s) => a + s.income, 0) / n,
    byCat,
  };
}

/**
 * Regular payments: the same merchant charged a similar amount roughly every
 * week, month or year, at least twice.
 */
export function findRecurring(txs, withData) {
  const groups = new Map();
  for (const t of txs) {
    if (t.pence >= 0 || !countsAsSpending(t, withData)) continue;
    const key = merchantKey(t.description);
    if (!key) continue;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(t);
  }
  const out = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    list.sort((a, b) => (a.date < b.date ? -1 : 1));
    const amounts = list.map((t) => -t.pence);
    const median = [...amounts].sort((a, b) => a - b)[Math.floor(amounts.length / 2)];
    const similar = list.filter((t) => Math.abs(-t.pence - median) <= Math.max(100, median * 0.15));
    if (similar.length < 2) continue;
    const gaps = similar.slice(1).map((t, i) => toDay(t.date) - toDay(similar[i].date));
    const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
    let period = null;
    if (avgGap >= 25 && avgGap <= 35 && gaps.every((g) => g >= 20 && g <= 40)) period = "monthly";
    else if (avgGap >= 6 && avgGap <= 8 && gaps.every((g) => g >= 5 && g <= 9)) period = "weekly";
    else if (avgGap >= 350 && avgGap <= 380) period = "yearly";
    if (!period) continue;
    const perMonth = period === "monthly" ? median : period === "weekly" ? (median * 52) / 12 : median / 12;
    const last = similar.at(-1);
    out.push({
      key, name: last.description, category: last.category, period, amount: median,
      perMonth: Math.round(perMonth), perYear: Math.round(perMonth * 12), lastDate: last.date, count: similar.length,
    });
  }
  return out.sort((a, b) => b.perMonth - a.perMonth);
}

export function monthsBetween(fromIso, toIso) {
  return Math.max(0, (toDay(toIso) - toDay(fromIso)) / 30.44);
}

/** Wedding money already paid out (category "Wedding"), in pence. */
export function weddingPaid(txs, withData) {
  return txs.filter((t) => t.category === "Wedding").reduce((s, t) => s + spendValue(t, withData), 0);
}

/**
 * How a savings goal is going. All amounts in pence.
 * `paid` is money already spent on the goal itself (e.g. wedding payments),
 * which counts as progress. Monthly goal spending is not counted against what
 * you can put aside, because that money is going to the goal.
 */
export function goalStatus(goal, avg, todayIso, paid = 0) {
  const progress = (goal.saved || 0) + paid;
  const remaining = Math.max(0, goal.target - progress);
  const monthsLeft = monthsBetween(todayIso, goal.date);
  const perMonthNeeded = monthsLeft > 0 ? remaining / Math.max(monthsLeft, 0.5) : remaining;
  const canSave = avg.income - avg.spent + (avg.byCat?.Wedding || 0);
  return {
    progress, paid, remaining, monthsLeft, perMonthNeeded, canSave,
    onTrack: remaining === 0 || canSave >= perMonthNeeded,
    gap: Math.max(0, perMonthNeeded - canSave),
    done: remaining === 0,
  };
}

/**
 * Loan payoff at a fixed monthly payment. Returns months to clear and total
 * interest, or null if the payment doesn't cover the interest.
 */
export function loanPayoff(balance, annualRatePct, monthlyPayment) {
  if (!(balance > 0) || !(monthlyPayment > 0)) return null;
  const r = (annualRatePct || 0) / 100 / 12;
  if (r === 0) return { months: Math.ceil(balance / monthlyPayment), interest: 0 };
  if (monthlyPayment <= balance * r) return null;
  const months = -Math.log(1 - (r * balance) / monthlyPayment) / Math.log(1 + r);
  return { months: Math.ceil(months), interest: Math.max(0, monthlyPayment * months - balance) };
}

// How much of each category is realistic to cut, and how to say it.
const CUTS = [
  ["Takeaways & delivery", 0.5, "Halve takeaways and delivery apps: cook a couple more nights a week."],
  ["Eating out", 0.3, "Eat out a bit less often, or pick cheaper places for casual meals."],
  ["Coffee & snacks", 0.5, "Make coffee at home on most days."],
  ["Shopping", 0.3, "Pause non-essential shopping until after the wedding. Try a 48-hour wait before buying."],
  ["Clothes & beauty", 0.25, "Cut back on clothes and beauty buys for now."],
  ["Entertainment", 0.25, "Look for free or cheaper nights out."],
  ["Transport", 0.2, "Swap some taxis for public transport or walking."],
  ["Fees & interest", 1, "Avoid fees and interest completely: pay credit cards in full and stay out of your overdraft."],
  ["Gifts & charity", 0.2, "Set a gift budget before buying."],
];

/** Concrete, ranked suggestions. */
export function buildTips({ avg, recurring, txs, withData, goal, todayIso }) {
  const tips = [];
  for (const [cat, share, text] of CUTS) {
    const monthly = avg.byCat[cat] || 0;
    if (monthly < 1500) continue; // ignore tiny amounts (under £15/month)
    tips.push({ kind: "cut", category: cat, monthlySaving: Math.round(monthly * share), currentMonthly: Math.round(monthly), text });
  }

  // Only things you can realistically cancel or switch (not rent or bills).
  const CUTTABLE = new Set(["Subscriptions", "Entertainment", "Health & fitness", "Phone & internet", "Other", "Shopping"]);
  const subs = recurring.filter((r) => CUTTABLE.has(r.category));
  const subsTotal = subs.reduce((s, r) => s + r.perMonth, 0);
  if (subs.length) {
    tips.push({
      kind: "subscriptions", monthlySaving: Math.round(subsTotal * 0.3), currentMonthly: subsTotal,
      text: `You have ${subs.length} subscription${subs.length === 1 ? "" : "s"} or memberships costing about £${Math.round(subsTotal / 100)} a month (£${Math.round((subsTotal * 12) / 100)} a year). Cancel any you don't use every week.`,
      items: subs,
    });
  }

  // Buy now, pay later: borrowing makes a savings goal harder.
  const recentMonths = new Set(avg.months);
  const bnpl = txs.filter((t) => recentMonths.has(monthOf(t.date)) && t.pence < 0 &&
    (t.accountId === "klarna" || t.accountId === "monzo-flex" || /klarna|clearpay|paypal pay in 3|laybuy/i.test(t.description)) &&
    t.kind !== "transfer");
  if (bnpl.length) {
    const total = bnpl.reduce((s, t) => s - t.pence, 0) / (avg.months.length || 1);
    tips.push({
      kind: "bnpl", monthlySaving: 0, currentMonthly: Math.round(total),
      text: `About £${Math.round(total / 100)} a month goes on buy-now-pay-later (Klarna, Monzo Flex and similar). It's still debt. Try not to start new plans before the wedding, so February's money isn't already spent.`,
    });
  }

  // Wedding payments are planned and come from the goal, so leave them out here.
  const everyday = avg.spent - (avg.byCat?.Wedding || 0);
  if (everyday > avg.income && avg.income > 0) {
    tips.push({
      kind: "warning", monthlySaving: 0,
      text: `Not counting wedding payments, you spend about £${Math.round((everyday - avg.income) / 100)} a month more than comes in. Fixing this comes first.`,
    });
  }

  tips.sort((a, b) => (b.kind === "warning") - (a.kind === "warning") || b.monthlySaving - a.monthlySaving);

  if (goal) {
    const st = goalStatus(goal, avg, todayIso, 0);
    const months = Math.max(st.monthsLeft, 0);
    for (const t of tips) t.byGoal = Math.round(t.monthlySaving * months);
  }
  return tips;
}

/** Budgets: how this month is going for each category with a budget. */
export function budgetStatus(budgets, monthSum, dayOfMonth, daysInMonth) {
  return Object.entries(budgets || {}).filter(([, b]) => b > 0).map(([cat, budget]) => {
    const spent = monthSum.byCat[cat] || 0;
    const expectedSoFar = (budget * dayOfMonth) / daysInMonth;
    let level = "ok";
    if (spent > budget) level = "over";
    else if (spent > budget * 0.8 || spent > expectedSoFar * 1.25) level = "warn";
    return { category: cat, budget, spent, level, left: budget - spent };
  }).sort((a, b) => b.spent / b.budget - a.spent / a.budget);
}

/** Suggested budgets: recent average minus the realistic cut, rounded to £5. */
// Fixed or planned costs: no point setting a "limit" on these.
const NO_BUDGET = new Set(["Rent & housing", "Bills & utilities", "Wedding", "Education loan", "Loan repayments", "Sent to India", "Phone & internet", "Fees & interest", "Other"]);

export function suggestBudgets(avg) {
  const out = {};
  for (const [cat, monthly] of Object.entries(avg.byCat)) {
    if (monthly < 2000 || NO_BUDGET.has(cat)) continue;
    const cut = CUTS.find((c) => c[0] === cat)?.[1] ?? 0;
    out[cat] = Math.max(500, Math.round((monthly * (1 - cut)) / 500) * 500);
  }
  return out;
}

// ---- month view & money plan ----------------------------------------------

export const BUCKETS = {
  Essentials: ["Rent & housing", "Bills & utilities", "Groceries", "Transport", "Phone & internet", "Car & fuel", "Health & fitness"],
  Commitments: ["Education loan", "Sent to India", "Wedding", "Fees & interest"],
  // everything else is Lifestyle
};
export function bucketOf(cat) {
  for (const [b, cats] of Object.entries(BUCKETS)) if (cats.includes(cat)) return b;
  return "Lifestyle";
}
export function buckets(byCat) {
  const out = { Essentials: 0, Lifestyle: 0, Commitments: 0 };
  for (const [c, v] of Object.entries(byCat)) out[bucketOf(c)] += v;
  return out;
}

/** Biggest places money went in a month (or set of months). */
export function topMerchants(txs, months, withData, limit = 6) {
  const set = new Set(months);
  const groups = new Map();
  for (const t of txs) {
    if (!set.has(monthOf(t.date))) continue;
    const v = spendValue(t, withData);
    if (v <= 0) continue;
    const key = merchantKey(t.description) || t.description;
    const g = groups.get(key) || { name: t.description, category: t.category, total: 0, count: 0 };
    g.total += v; g.count++;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total).slice(0, limit);
}

/**
 * A step-by-step plan from your own numbers, in the order financially
 * disciplined people tend to follow. Amounts in pence (per month unless noted).
 */
export function buildPlan({ txs, withData, avg, recurring, balances, loan, goal, goalPaid, todayIso, plans = [] }) {
  const income = Math.round(avg.income);
  const b = buckets(avg.byCat);
  const spent = Math.round(avg.spent);
  const kept = income - spent;
  const savingsRate = income > 0 ? kept / income : 0;
  const essentials = Math.round(b.Essentials);
  const lifestyle = Math.round(b.Lifestyle);
  const commitments = Math.round(b.Commitments);

  // 1. Pay yourself first: aim for 20% now, 30% as the stretch.
  const target20 = Math.round(income * 0.2);
  const target30 = Math.round(income * 0.3);

  // 2. Emergency fund: 3 months of essentials + commitments, then 6.
  const monthlyNeeds = essentials + commitments - Math.round(avg.byCat.Wedding || 0);
  const emergency3 = monthlyNeeds * 3, emergency6 = monthlyNeeds * 6;

  // 3. Debt, most expensive first.
  const debts = [];
  if (balances?.["capital-one"]?.pence > 0) debts.push({ name: "Capital One", amount: balances["capital-one"].pence, why: "credit card: usually the highest interest, often 25–35% a year" });
  const flex = txs.filter((t) => t.accountId === "monzo-flex");
  const flexOwed = Math.max(0, -flex.reduce((s, t) => s + t.pence, 0));
  if (flexOwed > 0) debts.push({ name: "Monzo Flex", amount: flexOwed, why: "interest on longer plans; stop adding new ones" });
  const klarnaMonthly = avg.months.length
    ? txs.filter((t) => avg.months.includes(monthOf(t.date)) && t.repaysAccount === "klarna").reduce((s, t) => s - t.pence, 0) / avg.months.length : 0;
  const klarnaLeft = plans.reduce((s, pl) => s + planStatus(pl, todayIso).left, 0);
  if (klarnaLeft > 0) debts.push({ name: "Klarna", amount: klarnaLeft, why: "interest-free, but it's spending money you haven't earned yet" });
  else if (klarnaMonthly > 0) debts.push({ name: "Klarna", amount: null, monthly: Math.round(klarnaMonthly), why: "interest-free, but it's spending money you haven't earned yet" });
  if (loan?.balanceInr) debts.push({ name: "Education loan", amount: loan.inrPerGbp ? Math.round((loan.balanceInr / loan.inrPerGbp) * 100) : null, inr: loan.balanceInr, why: "usually the cheapest debt: keep paying as agreed, overpay last" });

  // 4. Leaks: lifestyle spending that's well above a sensible share.
  const lifestyleTarget = Math.round(income * 0.25);
  const lifestyleOver = Math.max(0, lifestyle - lifestyleTarget);
  const merchants = topMerchants(txs, avg.months, withData, 20)
    .filter((m) => bucketOf(m.category) === "Lifestyle")
    .map((m) => ({ ...m, perMonth: Math.round(m.total / avg.months.length), perYear: Math.round((m.total / avg.months.length) * 12) }))
    .slice(0, 5);
  const subs = recurring.filter((r) => ["Subscriptions", "Entertainment", "Health & fitness", "Phone & internet", "Shopping", "Other"].includes(r.category));

  // 5. Goal.
  const gs = goal ? goalStatus(goal, avg, todayIso, goalPaid || 0) : null;

  return {
    income, spent, kept, savingsRate, essentials, lifestyle, commitments,
    target20, target30, monthlyNeeds, emergency3, emergency6,
    debts, lifestyleTarget, lifestyleOver, merchants, subs,
    subsPerYear: subs.reduce((s, r) => s + r.perYear, 0),
    goal: gs,
  };
}

// ---- pay periods (payday to payday) --------------------------------------
const addDays = (iso, n) => new Date(Date.parse(iso + "T00:00:00Z") + n * DAY).toISOString().slice(0, 10);
function addMonthSameDay(iso) {
  const [y, m, d] = iso.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  return new Date(Date.UTC(y, m, Math.min(d, last))).toISOString().slice(0, 10);
}

/**
 * Salary days: the biggest money-in to a bank account in each month, if it's
 * at least £500. Returns dates, oldest first.
 */
export function detectPaydays(txs) {
  const cands = txs.filter((t) => t.kind === "income" && t.pence >= 50_000).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!cands.length) return [];
  const amounts = cands.map((t) => t.pence).sort((a, b) => a - b);
  const median = amounts[Math.floor(amounts.length / 2)];
  const out = [];
  for (const t of cands) {
    if (t.pence < median * 0.6) continue;
    // Two big payments within ~3 weeks are the same pay period.
    if (out.length && toDay(t.date) - toDay(out.at(-1)) < 20) continue;
    out.push(t.date);
  }
  return out;
}

/**
 * Pay periods, newest first: { start, end (inclusive), current, complete, label }.
 * Falls back to calendar months when no salary is found.
 */
export function payPeriods(txs, todayIso) {
  const paydays = detectPaydays(txs);
  const latest = txs.reduce((m, t) => (t.date > m ? t.date : m), "");
  if (!paydays.length) {
    return monthsWithData(txs).map((m) => ({
      start: m.month + "-01", end: lastDayOfMonth(m.month), complete: m.complete, byPay: false,
    }));
  }
  const out = [];
  for (let i = 0; i < paydays.length; i++) {
    const start = paydays[i];
    const next = paydays[i + 1] || addMonthSameDay(start);
    out.push({ start, end: addDays(next, -1), nextPayday: next, predicted: !paydays[i + 1], complete: Boolean(paydays[i + 1]) || latest >= addDays(next, -1), byPay: true });
  }
  // Spending before the first payday gets its own (partial) period.
  const earliest = txs.reduce((m, t) => (!m || t.date < m ? t.date : m), "");
  if (earliest && earliest < paydays[0]) out.unshift({ start: earliest, end: addDays(paydays[0], -1), nextPayday: paydays[0], complete: true, partialStart: true, byPay: true });
  return out.reverse();
}

export function rangeSummary(txs, start, end, withData) {
  const byCat = {};
  let spent = 0, income = 0;
  for (const t of txs) {
    if (t.date < start || t.date > end) continue;
    if (t.kind === "income") income += t.pence;
    const v = spendValue(t, withData);
    if (!v) continue;
    spent += v;
    byCat[t.category || "Other"] = (byCat[t.category || "Other"] || 0) + v;
  }
  return { start, end, spent, income, byCat };
}

export function rangeMerchants(txs, start, end, withData, filter = () => true) {
  const groups = new Map();
  for (const t of txs) {
    if (t.date < start || t.date > end || !filter(t)) continue;
    const v = spendValue(t, withData);
    if (v <= 0) continue;
    const key = merchantKey(t.description) || t.description;
    const g = groups.get(key) || { name: t.description, category: t.category, total: 0, count: 0 };
    g.total += v; g.count++;
    groups.set(key, g);
  }
  return [...groups.values()].sort((a, b) => b.total - a.total);
}

/**
 * Leaks: non-essential places where money quietly adds up. Small, frequent
 * spends score higher than one-off big buys. perYear is at this rate.
 */
export function findLeaks(txs, start, end, withData, limit = 5) {
  const days = Math.max(1, toDay(end) - toDay(start) + 1);
  return rangeMerchants(txs, start, end, withData, (t) => bucketOf(t.category) === "Lifestyle" && t.category !== "Other")
    .map((m) => ({ ...m, perYear: Math.round((m.total / days) * 365), frequent: m.count >= 3, score: m.total * (m.count >= 3 ? 1.5 : m.count === 1 ? 0.6 : 1) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, limit);
}

/** Fun (lifestyle) money spent in the Monday–Sunday week containing isoDay. */
export function weekFun(txs, isoDay, withData) {
  const d = new Date(isoDay + "T00:00:00Z");
  const monday = addDays(isoDay, -((d.getUTCDay() + 6) % 7));
  const sunday = addDays(monday, 6);
  let spent = 0;
  for (const t of txs) {
    if (t.date < monday || t.date > sunday) continue;
    if (bucketOf(t.category) !== "Lifestyle") continue;
    spent += spendValue(t, withData);
  }
  return { monday, sunday, spent };
}

/** Next payment dates for credit accounts. */
export function dueDates(txs, balances, todayIso, plans = []) {
  const out = [];
  for (const pl of plans) {
    const st = planStatus(pl, todayIso);
    if (st.next) out.push({ account: pl.provider || "klarna", plan: pl.name, date: st.next.date, amount: st.next.pence, left: st.left, source: "plan" });
  }
  for (const acct of ["capital-one", "monzo-flex", "klarna"]) {
    if (acct === "klarna" && plans.length) continue;
    const bal = balances?.[acct];
    if (bal?.dueDate && bal.dueDate >= todayIso) {
      out.push({ account: acct, date: bal.dueDate, amount: bal.minPayment ?? null, full: bal.pence ?? null, source: "statement" });
      continue;
    }
    // Otherwise: from the repayments seen in bank statements, a month on from the last.
    const pays = txs.filter((t) => t.repaysAccount === acct && t.pence < 0).sort((a, b) => (a.date < b.date ? 1 : -1));
    if (!pays.length) continue;
    let next = addMonthSameDay(pays[0].date);
    while (next < todayIso) next = addMonthSameDay(next);
    out.push({ account: acct, date: next, amount: -pays[0].pence, source: "pattern" });
  }
  return out.sort((a, b) => (a.date < b.date ? -1 : 1));
}

/** Days from a to b. */
export const daysBetween = (a, b) => Math.round(toDay(b) - toDay(a));

/**
 * Subscriptions worth checking, with a reason for each.
 */
const STREAMING = /netflix|disney|prime video|amazon prime|now ?tv|paramount|britbox|apple ?tv|youtube premium|spotify|deezer|apple music|audible/i;
export function subscriptionFlags(recurring, txs, kept = {}) {
  const subs = recurring.filter((r) => ["Subscriptions", "Entertainment", "Health & fitness", "Phone & internet", "Other", "Shopping"].includes(r.category) || STREAMING.test(r.name));
  const streaming = subs.filter((r) => STREAMING.test(r.name));
  return subs.map((r) => {
    const reasons = [];
    const charges = txs.filter((t) => merchantKey(t.description) === r.key && t.pence < 0).sort((a, b) => (a.date < b.date ? -1 : 1));
    if (charges.length >= 2 && -charges.at(-1).pence > -charges[0].pence * 1.05 + 50) reasons.push("price went up");
    if (streaming.length >= 2 && STREAMING.test(r.name)) reasons.push(`one of ${streaming.length} streaming services`);
    if (/gym|fitness/i.test(r.name)) reasons.push("gyms are the most-forgotten subscription");
    if (r.period === "yearly") reasons.push("yearly: easy to forget it renews");
    if (r.amount <= 1500 && !reasons.length) reasons.push("small and easy to forget");
    return { ...r, reasons, kept: Boolean(kept[r.key]) };
  }).sort((a, b) => b.perYear - a.perYear);
}

/**
 * Loan estimate: balance entered once, then reduced by the education loan
 * payments in later statements (with interest added if a rate is known).
 */
export function loanNow(loan, txs, todayIso) {
  if (!loan?.balanceInr || !loan.inrPerGbp) return null;
  const since = loan.asOf || "0000-00-00";
  const pays = txs.filter((t) => t.category === "Education loan" && t.pence < 0 && t.date > since);
  const paidGbp = pays.reduce((s, t) => s - t.pence, 0); // pence
  const months = since === "0000-00-00" ? 0 : Math.max(0, monthsBetween(since, todayIso));
  const r = (loan.ratePct || 0) / 100 / 12;
  const startGbp = (loan.balanceInr / loan.inrPerGbp) * 100;
  const nowGbp = Math.max(0, startGbp * Math.pow(1 + r, months) - paidGbp);
  return { pence: Math.round(nowGbp), inr: Math.round((nowGbp / 100) * loan.inrPerGbp), paidSince: paidGbp, payments: pays.length };
}

export function addMonths(iso, n) {
  let d = iso;
  for (let i = 0; i < n; i++) d = addMonthSameDay(d);
  return d;
}

// ---- Klarna "Pay in 3" and other instalment plans --------------------------
// Klarna gives no statement file, so plans are either confirmed from the
// payments seen in your bank statements (one tap) or added by hand.

/** Split a total into n instalments the way Klarna does (first one smallest). */
export function makePlan({ name, total, count = 3, firstDate, provider = "klarna", everyDays = 30 }) {
  const base = Math.floor(total / count);
  const extra = total - base * count;
  const instalments = [];
  for (let i = 0; i < count; i++) {
    instalments.push({ date: addDays(firstDate, i * everyDays), pence: base + (i >= count - extra ? 1 : 0) });
  }
  return { id: `plan-${firstDate}-${total}-${name}`.replace(/\s+/g, "-").toLowerCase(), provider, name, total, instalments };
}

/** Paid / left for a plan. An instalment counts as paid once its date has passed (autopay). */
export function planStatus(plan, todayIso) {
  const paid = plan.instalments.filter((i) => i.date < todayIso);
  const left = plan.instalments.filter((i) => i.date >= todayIso);
  return {
    paid: paid.reduce((s, i) => s + i.pence, 0),
    left: left.reduce((s, i) => s + i.pence, 0),
    next: left[0] || null,
    paidCount: paid.length,
    done: !left.length,
  };
}

const klarnaShop = (d) => d.replace(/klarna\*?|\bpay in 3\b|\bltd\b|[*#]/gi, " ").replace(/\s+/g, " ").trim() || "Klarna";

/**
 * Klarna payments in your bank statements that look like an unfinished
 * Pay in 3: the same amount (to within 2p) once or twice, about a month apart.
 */
export function suggestPlans(txs, plans = [], dismissed = {}) {
  const pays = txs.filter((t) => t.repaysAccount === "klarna" && t.pence < 0).sort((a, b) => (a.date < b.date ? -1 : 1));
  if (!pays.length) return [];
  const latest = txs.reduce((m, t) => (t.date > m ? t.date : m), "");
  const known = (p) => plans.some((pl) => pl.instalments.some((i) => Math.abs(i.pence + p.pence) <= 2 && Math.abs(toDay(i.date) - toDay(p.date)) <= 5));
  const groups = [];
  for (const p of pays) {
    if (known(p)) continue;
    const g = groups.find((x) => Math.abs(x.amount + p.pence) <= 2 && toDay(p.date) - toDay(x.list.at(-1).date) >= 25 && toDay(p.date) - toDay(x.list.at(-1).date) <= 35);
    if (g) g.list.push(p); else groups.push({ amount: -p.pence, list: [p] });
  }
  return groups
    .filter((g) => g.list.length <= 2 && toDay(latest) - toDay(g.list.at(-1).date) <= 35)
    .map((g) => {
      const first = g.list[0];
      const lastAmt = -g.list.at(-1).pence;
      const total = g.list.reduce((s, p) => s - p.pence, 0) + lastAmt * (3 - g.list.length);
      const plan = makePlan({ name: klarnaShop(first.description), total, count: 3, firstDate: first.date });
      // Use the real amounts and dates for the payments already made.
      g.list.forEach((p, i) => { plan.instalments[i] = { date: p.date, pence: -p.pence }; });
      for (let i = g.list.length; i < 3; i++) plan.instalments[i] = { date: addDays(g.list.at(-1).date, 30 * (i - g.list.length + 1)), pence: lastAmt };
      return { ...plan, seen: g.list.length };
    })
    .filter((s) => !dismissed[s.id]);
}

/**
 * Safe to spend each week until payday: money left, minus regular payments
 * and Klarna instalments still to come before payday.
 */
export function safeToSpend({ left, recurring, txs, start, todayIso, nextPayday, plans = [] }) {
  const still = [];
  if (!nextPayday || nextPayday <= todayIso) return null;
  for (const r of recurring) {
    if (r.period !== "monthly") continue;
    const seen = txs.some((t) => t.date >= start && merchantKey(t.description) === r.key && t.pence < 0);
    if (seen) continue;
    const expected = addMonthSameDay(r.lastDate);
    if (expected < nextPayday) still.push({ name: r.name, category: r.category, pence: r.amount, date: expected < todayIso ? todayIso : expected });
  }
  for (const pl of plans) for (const i of pl.instalments) {
    if (i.date >= todayIso && i.date < nextPayday) still.push({ name: `Klarna · ${pl.name}`, category: "Shopping", pence: i.pence, date: i.date });
  }
  still.sort((a, b) => (a.date < b.date ? -1 : 1));
  const committed = still.reduce((s, x) => s + x.pence, 0);
  const days = Math.max(1, daysBetween(todayIso, nextPayday));
  const free = Math.max(0, left - committed);
  return { still, committed, free, days, perWeek: Math.floor((free / days) * 7), perDay: Math.floor(free / days) };
}

// ---- the simple view: 5 groups and a weekly budget -------------------------
export const GROUPS = ["Bills", "Food", "Transport", "Fun", "Other"];
export const GROUP_ICON = { Bills: "🧾", Food: "🍔", Transport: "🚌", Fun: "🎉", Other: "📦" };
const GROUP_OF = {
  "Rent & housing": "Bills", "Bills & utilities": "Bills", "Phone & internet": "Bills", "Subscriptions": "Bills",
  "Education loan": "Bills", "Loan repayments": "Bills", "Wedding": "Bills", "Sent to India": "Bills", "Fees & interest": "Bills",
  "Groceries": "Food", "Eating out": "Food", "Takeaways & delivery": "Food", "Coffee & snacks": "Food",
  "Transport": "Transport", "Car & fuel": "Transport",
  "Shopping": "Fun", "Clothes & beauty": "Fun", "Entertainment": "Fun", "Travel & holidays": "Fun", "Gifts & charity": "Fun",
  "Health & fitness": "Other", "Cash": "Other", "Other": "Other",
};
/** Category to set when you sort something into a group. */
export const GROUP_DEFAULT_CATEGORY = { Bills: "Bills & utilities", Food: "Groceries", Transport: "Transport", Fun: "Shopping", Other: "Other" };
export const groupOfCategory = (c) => GROUP_OF[c] || "Other";
/** Klarna / card payments from the bank are commitments, so they're Bills. */
export const groupOf = (t) => (t.repaysAccount ? "Bills" : groupOfCategory(t.category));
export const isFixed = (t) => groupOf(t) === "Bills";

export function groupTotals(txs, start, end, withData) {
  const out = Object.fromEntries(GROUPS.map((g) => [g, 0]));
  for (const t of txs) {
    if (t.date < start || t.date > end) continue;
    const v = spendValue(t, withData);
    if (v) out[groupOf(t)] += v;
  }
  return out;
}

/** Sunday that starts the week containing isoDay. */
export const weekStart = (isoDay) => addDays(isoDay, -new Date(isoDay + "T00:00:00Z").getUTCDay());

/**
 * Weekly budget for a pay period. Fixed bills (rent, loan, phone, Klarna...)
 * come off first, the rest is spread evenly by day. Overspending in earlier
 * weeks is taken off the weeks still to come; underspending isn't carried
 * forward (it's for the wedding pot).
 */
export function weeklyBudget({ txs, withData, period, todayIso, recurring = [], plans = [], avgIncome = 0, avgShares = null }) {
  const start = period.start, end = period.end;
  const periodDays = daysBetween(start, end) + 1;
  const income = rangeSummary(txs, start, end, withData).income || avgIncome;
  const fixedSoFar = txs.filter((t) => t.date >= start && t.date <= end && isFixed(t)).reduce((s, t) => s + spendValue(t, withData), 0);
  const ref = todayIso >= start && todayIso <= end ? todayIso : (txs.find((t) => t.date >= start && t.date <= end)?.date || start);
  const sts = period.nextPayday ? safeToSpend({ left: 0, recurring: recurring.filter((r) => groupOfCategory(r.category) === "Bills"), txs, start, todayIso: ref, nextPayday: period.nextPayday, plans }) : null;
  const toCome = sts ? sts.still : [];
  const fixedToCome = toCome.reduce((s, x) => s + x.pence, 0);
  const spendable = income - fixedSoFar - fixedToCome;
  const perDay = Math.max(0, spendable) / periodDays;

  const flexIn = (a, b) => txs.filter((t) => t.date >= a && t.date <= b && !isFixed(t)).reduce((s, t) => s + spendValue(t, withData), 0);
  const weeks = [];
  for (let w = weekStart(start); w <= end; w = addDays(w, 7)) {
    const a = w < start ? start : w;
    const we = addDays(w, 6);
    const b = we > end ? end : we;
    const days = daysBetween(a, b) + 1;
    weeks.push({ start: w, end: we, from: a, to: b, base: Math.round(perDay * days), spent: flexIn(a, b) });
  }
  const cur = weeks.findIndex((w) => ref >= w.from && ref <= w.to);
  const idx = cur < 0 ? weeks.length - 1 : cur;
  const over = weeks.slice(0, idx).reduce((s, w) => s + Math.max(0, w.spent - w.base), 0);
  const remaining = weeks.length - idx;
  const cut = Math.round(over / Math.max(1, remaining));
  const week = weeks[idx];
  const budget = Math.max(0, week.base - cut);
  const flexSpent = flexIn(start, end);

  // Split this week's budget by what you usually spend on each group.
  const shares = avgShares || { Food: 0.45, Transport: 0.15, Fun: 0.3, Other: 0.1 };
  const weekGroups = groupTotals(txs, week.from, week.to, withData);
  const split = ["Food", "Transport", "Fun", "Other"].map((g) => ({ group: g, budget: Math.round(budget * (shares[g] || 0)), spent: weekGroups[g] }));

  const prev = idx > 0 ? weeks[idx - 1] : null;
  return {
    income, fixedSoFar, fixedToCome, toCome, spendable, perDay,
    week, weekIndex: idx, weeksTotal: weeks.length, budget, cut, spentThisWeek: week.spent, leftThisWeek: budget - week.spent,
    left: spendable - flexSpent, // still free to spend until payday
    daysToPayday: period.nextPayday ? Math.max(0, daysBetween(ref, period.nextPayday)) : null,
    split,
    lastWeek: prev ? { ...prev, leftover: prev.base - prev.spent } : null,
  };
}

/** Usual share of flexible spending per group (Food, Transport, Fun, Other). */
export function groupShares(txs, months, withData) {
  if (!months.length) return null;
  const tot = { Food: 0, Transport: 0, Fun: 0, Other: 0 };
  const set = new Set(months);
  for (const t of txs) {
    if (!set.has(monthOf(t.date))) continue;
    const g = groupOf(t);
    if (g === "Bills") continue;
    tot[g] += Math.max(0, spendValue(t, withData));
  }
  const sum = Object.values(tot).reduce((a, b) => a + b, 0);
  if (sum <= 0) return null;
  return Object.fromEntries(Object.entries(tot).map(([g, v]) => [g, v / sum]));
}

// ---- money now ---------------------------------------------------------------
/**
 * Balance now: the last known balance (from a statement or typed in once),
 * plus everything in that account dated after it.
 */
export function balanceNow(accountId, txs, anchor) {
  if (!anchor || typeof anchor.pence !== "number") return null;
  const after = txs.filter((t) => t.accountId === accountId && t.date > anchor.asOf).reduce((s, t) => s + t.pence, 0);
  return { pence: anchor.pence + after, asOf: anchor.asOf, moved: after !== 0 };
}

const POT_RE = /\bpot\b|savings/i;
/** A savings pot: typed in once, then money moved in/out of pots after that date. */
export function potNow(anchor, txs, wedding) {
  const base = anchor?.pence || 0;
  const since = anchor?.asOf || "0000-00-00";
  const moves = txs.filter((t) => t.kind === "transfer" && t.accountId === "monzo" && POT_RE.test(t.description) && t.date > since
    && (wedding ? /wedding/i.test(t.description) : !/wedding/i.test(t.description)));
  return Math.max(0, base - moves.reduce((s, t) => s + t.pence, 0));
}

// ---- smart bits ---------------------------------------------------------------

/** Flexible (non-bill) spending per day, averaged over recent complete pay periods. */
export function flexPerDay(txs, periods, withData) {
  const done = periods.filter((p) => p.complete && !p.partialStart).slice(0, 3);
  if (!done.length) return null;
  let total = 0, days = 0;
  for (const p of done) {
    total += txs.filter((t) => t.date >= p.start && t.date <= p.end && !isFixed(t)).reduce((s, t) => s + spendValue(t, withData), 0);
    days += daysBetween(p.start, p.end) + 1;
  }
  return days ? total / days : null;
}

/**
 * Where you'll land on payday at your usual pace: pay, minus bills (paid and
 * still to come), minus what you've spent, minus what you usually spend in
 * the days left.
 */
export function predictPayday({ wb, txs, periods, withData }) {
  const rate = flexPerDay(txs, periods, withData) ?? wb.perDay;
  const days = wb.daysToPayday ?? 0;
  const willSpend = Math.round(rate * days);
  const landing = wb.left - willSpend;
  return { landing, willSpend, days, rate: Math.round(rate) };
}

/** Spends that stand out: much bigger than usual at that place, or a big first-time buy. */
export function unusualSpends(txs, withData, sinceIso, limit = 3) {
  const byKey = new Map();
  for (const t of txs) {
    if (spendValue(t, withData) <= 0 || isFixed(t)) continue;
    const k = merchantKey(t.description) || t.description;
    if (!byKey.has(k)) byKey.set(k, []);
    byKey.get(k).push(t);
  }
  const out = [];
  for (const [, list] of byKey) {
    for (const t of list) {
      if (t.date < sinceIso) continue;
      const amt = -t.pence;
      const others = list.filter((x) => x !== t).map((x) => -x.pence).sort((a, b) => a - b);
      if (others.length >= 2) {
        const med = others[Math.floor(others.length / 2)];
        if (amt >= med * 2.5 && amt - med >= 2000) out.push({ t, amt, why: `${Math.round(amt / med)}× your usual ${gbp0p(med)} here` });
      } else if (!others.length && amt >= 10000) {
        out.push({ t, amt, why: "a big first-time buy" });
      }
    }
  }
  return out.sort((a, b) => b.amt - a.amt).slice(0, limit);
}
const gbp0p = (p) => "£" + Math.round(Math.abs(p) / 100).toLocaleString("en-GB");

/**
 * Money score out of 100, and what makes it up.
 */
export function moneyScore({ savingsRate, weeksUnder, weeksTotal, cardDebt, income, emergencyHave, emergencyGoal, weddingOnTrack }) {
  const parts = [
    { name: "Saving", max: 30, got: Math.round(30 * Math.max(0, Math.min(1, savingsRate / 0.2))) },
    { name: "Sticking to budget", max: 20, got: weeksTotal ? Math.round((20 * weeksUnder) / weeksTotal) : 10 },
    { name: "Card debt", max: 20, got: !cardDebt ? 20 : Math.round(20 * Math.max(0, 1 - cardDebt / Math.max(1, income))) },
    { name: "Safety net", max: 15, got: emergencyGoal ? Math.round(15 * Math.min(1, emergencyHave / emergencyGoal)) : 0 },
    { name: "Wedding on track", max: 15, got: weddingOnTrack ? 15 : 5 },
  ];
  return { score: parts.reduce((s, p) => s + p.got, 0), parts };
}

/** Weeks in recent pay periods that stayed within the weekly budget. */
export function weeksHistory({ txs, withData, periods, recurring, plans, avgIncome, avgShares }) {
  const out = [];
  const latest = txs.reduce((m, t) => (t.date > m ? t.date : m), "");
  for (const p of periods.slice(0, 3)) {
    if (p.partialStart) continue;
    const wb = weeklyBudget({ txs, withData, period: p, todayIso: p.end, recurring, plans, avgIncome, avgShares });
    // weeklyBudget gives the last week; rebuild all weeks from its numbers.
    const perDay = wb.perDay;
    for (let w = weekStart(p.start); w <= p.end; w = addDays(w, 7)) {
      const a = w < p.start ? p.start : w, we = addDays(w, 6), b = we > p.end ? p.end : we;
      const base = Math.round(perDay * (daysBetween(a, b) + 1));
      const spent = txs.filter((t) => t.date >= a && t.date <= b && !isFixed(t)).reduce((s, t) => s + spendValue(t, withData), 0);
      // Only weeks your statements actually cover count.
      const covered = txs.some((t) => t.date >= a && t.date <= b) && latest >= b;
      if (covered) out.push({ start: w, from: a, to: b, base, spent, under: spent <= base });
    }
  }
  return out;
}

/** Badges for wins. */
export function badges({ weeks, savingsRate, cardDebt, unsorted, weddingProgress, weddingTarget, takeawayWeeks }) {
  const list = [];
  const streak = (() => { let n = 0; for (const w of [...weeks].sort((a, b) => (a.start < b.start ? 1 : -1))) { if (w.under) n++; else break; } return n; })();
  if (weeks.some((w) => w.under)) list.push({ id: "under-week", icon: "🏅", name: "Under budget week" });
  if (streak >= 3) list.push({ id: "streak-3", icon: "🔥", name: `${streak}-week streak` });
  if (savingsRate >= 0.2) list.push({ id: "saver-20", icon: "💎", name: "Saved 20%+" });
  if (!cardDebt) list.push({ id: "card-free", icon: "🕊️", name: "No card debt" });
  if (!unsorted) list.push({ id: "all-sorted", icon: "✨", name: "All sorted" });
  if (takeawayWeeks > 0) list.push({ id: "no-takeaway", icon: "🥗", name: "Takeaway-free week" });
  for (const m of [1000, 2500, 5000]) if (weddingProgress >= m * 100 && weddingTarget >= m * 100) list.push({ id: `wed-${m}`, icon: "💍", name: `£${m.toLocaleString("en-GB")} for the wedding` });
  return list;
}

/** One tip a day, picked from your own numbers. */
export function dailyTip({ todayIso, leaks = [], subs = [], wb, landing }) {
  const tips = [];
  if (leaks[0]) tips.push(`${leaks[0].name} costs you about ${gbp0p(leaks[0].perYear)} a year. Skip it twice this week.`);
  if (subs[0]) tips.push(`${subs[0].name} is ${gbp0p(subs[0].perYear)} a year. Still using it?`);
  if (landing != null && landing < 0) tips.push(`At this pace you'll be ${gbp0p(-landing)} short by payday. Keep this week to essentials.`);
  if (landing != null && landing > 0) tips.push(`You're on course to have ${gbp0p(landing)} left on payday. Move half to the wedding pot now.`);
  if (wb) tips.push(`Your fun money this week is ${gbp0p(wb.budget)}. Decide what it's for before you spend it.`);
  tips.push("Wait 48 hours before any non-essential buy over £30.", "Cook once, eat twice: plan two dinners from one shop.", "Check your Klarna plans before buying anything new.");
  const day = Math.floor(Date.parse(todayIso + "T00:00:00Z") / 86_400_000);
  return tips[day % tips.length];
}

/** Income flowing into groups, for the flow picture. */
export function flowOf(txs, start, end, withData) {
  const sum = rangeSummary(txs, start, end, withData);
  const g = groupTotals(txs, start, end, withData);
  const kept = Math.max(0, sum.income - sum.spent);
  return { income: sum.income, parts: [...GROUPS.map((n) => ({ name: n, pence: Math.max(0, g[n]) })), { name: "Left over", pence: kept }].filter((x) => x.pence > 0) };
}

/** Pot transfers (Monzo), split into the wedding pot and other pots. */
export function potMoves(txs, wedding, since = "0000-00-00") {
  return txs.filter((t) => t.kind === "transfer" && t.accountId === "monzo" && POT_RE.test(t.description) && t.date > since
    && (wedding ? /wedding/i.test(t.description) : !/wedding/i.test(t.description)));
}

/**
 * Where the money you kept in a period actually is: what stayed in each bank
 * account, what went into pots, and anything else (card payments etc.).
 */
export function whereKept(txs, start, end, withData) {
  const sum = rangeSummary(txs, start, end, withData);
  const kept = sum.income - sum.spent;
  const inRange = (t) => t.date >= start && t.date <= end;
  const pots = txs.filter((t) => inRange(t) && t.kind === "transfer" && t.accountId === "monzo" && POT_RE.test(t.description));
  const potsNet = -pots.reduce((s, t) => s + t.pence, 0);
  const accounts = ["lloyds", "monzo"].map((id) => ({
    id, net: txs.filter((t) => inRange(t) && t.accountId === id).reduce((s, t) => s + t.pence, 0),
  })).filter((a) => txs.some((t) => t.accountId === a.id));
  const placed = accounts.reduce((s, a) => s + a.net, 0) + potsNet;
  return { kept, accounts, potsNet, pots, other: kept - placed };
}

// ---- the plain view: where the money went, in five lines --------------------
const BILL_CATS = new Set(["Rent & housing", "Bills & utilities", "Phone & internet", "Subscriptions", "Fees & interest"]);
const LOAN_CATS = new Set(["Education loan", "Loan repayments"]);
export const SIMPLE_ROWS = [
  { id: "bills", icon: "🏠", label: "Rent & bills", note: "Rent, energy, phone and subscriptions" },
  { id: "india", icon: "🇮🇳", label: "Sent to India", note: "Money you sent home" },
  { id: "loans", icon: "🏦", label: "Loan payments", note: "Paying back your loans" },
  { id: "cards", icon: "💳", label: "Card & Klarna payments", note: "The card's own statement isn't added, so this counts as spending" },
  { id: "everyday", icon: "🛒", label: "Everyday spending", note: "Food, shopping, travel and everything else" },
];

/** Which plain line a counted transaction belongs to. */
export function simpleRowOf(t) {
  if (t.repaysAccount) return "cards";
  if (LOAN_CATS.has(t.category)) return "loans";
  if (t.category === "Sent to India" || (t.category === "Wedding" && REMITTANCE.test(t.description))) return "india";
  if (BILL_CATS.has(t.category)) return "bills";
  return "everyday";
}

/**
 * Everything the plain view shows for one period: what came in, five lines of
 * where it went, what's left, and (separately) money that only moved between
 * your own accounts or paid off a card, which is not counted as spending.
 */
export function simpleView(txs, start, end, withData) {
  const rows = Object.fromEntries(SIMPLE_ROWS.map((r) => [r.id, { ...r, pence: 0, items: [] }]));
  const cardsPaid = { id: "paid", icon: "💳", label: "Paid off your cards", note: "What you bought on the cards is already counted above", pence: 0, items: [] };
  const moved = { id: "moved", icon: "🔁", label: "Moved between accounts", note: "Lloyds to Monzo, and into your Monzo pots", pence: 0, items: [] };
  let income = 0;
  const incomeItems = [];
  for (const t of txs) {
    if (t.date < start || t.date > end) continue;
    if (t.kind === "income") { income += t.pence; incomeItems.push(t); continue; }
    const v = spendValue(t, withData);
    if (v) {
      const r = rows[simpleRowOf(t)];
      r.pence += v;
      r.items.push(t);
      continue;
    }
    if (t.pence >= 0 || t.movedToFlex) continue;
    const bucket = t.kind === "repayment" ? cardsPaid : t.kind === "transfer" ? moved : null;
    if (!bucket) continue;
    bucket.pence -= t.pence;
    bucket.items.push(t);
  }
  const out = Object.values(rows).reduce((s, r) => s + r.pence, 0);
  const byAmount = (a, b) => a.pence - b.pence;
  for (const r of [...Object.values(rows), cardsPaid, moved]) r.items.sort(byAmount);
  const india = rows.india;
  const wedding = india.items.filter((t) => t.category === "Wedding").reduce((s, t) => s - t.pence, 0);
  if (wedding > 0) india.note = `Includes ${"£" + Math.round(wedding / 100).toLocaleString("en-GB")} for the wedding`;
  return {
    income, out, left: income - out, incomeItems: incomeItems.sort((a, b) => b.pence - a.pence),
    rows: Object.values(rows).filter((r) => r.pence !== 0 || r.items.length),
    notSpending: [cardsPaid, moved].filter((r) => r.items.length),
  };
}

/** Balance at the end of a given day, worked back (or forward) from a statement balance. */
export function balanceAt(accountId, txs, anchor, isoDay) {
  if (!anchor || typeof anchor.pence !== "number") return null;
  let p = anchor.pence;
  for (const t of txs) {
    if (t.accountId !== accountId) continue;
    if (t.date > anchor.asOf && t.date <= isoDay) p += t.pence;
    else if (t.date > isoDay && t.date <= anchor.asOf) p -= t.pence;
  }
  return p;
}

/**
 * Payments that look like they were added twice: same account, day and amount,
 * but from two different statement files (e.g. a CSV and a PDF of the same
 * month, whose descriptions differ slightly so they weren't caught as repeats).
 */
export function likelyDoubles(txs, start = "0000-00-00", end = "9999-99-99") {
  const by = new Map();
  for (const t of txs) {
    if (t.date < start || t.date > end || !t.importId) continue;
    const k = `${t.accountId}|${t.date}|${t.pence}`;
    (by.get(k) || by.set(k, []).get(k)).push(t);
  }
  const out = [];
  for (const list of by.values()) {
    const files = new Set(list.map((t) => t.importId));
    if (files.size > 1 && list.some((t) => t.description !== list[0].description)) out.push(...list.slice(1));
  }
  return out;
}
