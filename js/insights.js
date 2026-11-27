// The "advisor": works out where money goes, recurring payments, progress
// towards a savings goal, and concrete ways to save. All maths, on the phone.
import { countsAsSpending } from "./transfers.js";
import { merchantKey } from "./categories.js";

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
const NO_BUDGET = new Set(["Rent & housing", "Bills & utilities", "Wedding", "Education loan", "Sent to India", "Phone & internet", "Fees & interest", "Other"]);

export function suggestBudgets(avg) {
  const out = {};
  for (const [cat, monthly] of Object.entries(avg.byCat)) {
    if (monthly < 2000 || NO_BUDGET.has(cat)) continue;
    const cut = CUTS.find((c) => c[0] === cat)?.[1] ?? 0;
    out[cat] = Math.max(500, Math.round((monthly * (1 - cut)) / 500) * 500);
  }
  return out;
}
