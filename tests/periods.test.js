import { test } from "node:test";
import assert from "node:assert/strict";
import { detectPaydays, payPeriods, rangeSummary, dueDates, findLeaks, weekFun, subscriptionFlags, loanNow } from "../js/insights.js";

const tx = (date, pence, kind, category = "Other", extra = {}) => ({ date, pence, kind, category, description: extra.description || category, accountId: "lloyds", ...extra });
const withData = new Set(["lloyds", "monzo"]);

test("pay periods run from payday to the day before the next one", () => {
  const txs = [
    tx("2026-09-26", 200000, "income", "Other", { description: "ACME SALARY" }),
    tx("2026-10-01", -3000, "spend", "Eating out"),
    tx("2026-10-24", 200000, "income", "Other", { description: "ACME SALARY" }), // early (weekend)
    tx("2026-10-25", -5000, "spend", "Groceries"),
    tx("2026-11-10", 1500, "income", "Other", { description: "VINTED" }),
    tx("2026-11-12", -2000, "spend", "Shopping"),
  ].reverse();
  assert.deepEqual(detectPaydays(txs), ["2026-09-26", "2026-10-24"]);
  const ps = payPeriods(txs, "2026-11-15");
  assert.equal(ps[0].start, "2026-10-24");
  assert.equal(ps[0].end, "2026-11-23");
  assert.equal(ps[0].nextPayday, "2026-11-24");
  assert.equal(ps[0].complete, false);
  assert.equal(ps[1].end, "2026-10-23");
  const s = rangeSummary(txs, ps[0].start, ps[0].end, withData);
  assert.equal(s.income, 201500);
});

test("no salary found: falls back to months", () => {
  const ps = payPeriods([tx("2026-11-03", -500, "spend", "Groceries")], "2026-11-10");
  assert.equal(ps[0].start, "2026-11-01");
  assert.equal(ps[0].byPay, false);
});

test("due dates: from the statement, otherwise a month after the last payment", () => {
  const txs = [tx("2026-11-03", -23081, "repayment", "Other", { repaysAccount: "klarna" })];
  const d = dueDates(txs, { "capital-one": { pence: 123456, dueDate: "2026-12-10", minPayment: 2500 } }, "2026-11-28");
  assert.deepEqual(d.map((x) => [x.account, x.date]), [["klarna", "2026-12-03"], ["capital-one", "2026-12-10"]]);
});

test("leaks favour small frequent spends; fun week is Monday to Sunday", () => {
  const txs = [1, 3, 5, 7].map((d) => tx(`2026-11-0${d}`, -450, "spend", "Coffee & snacks", { description: "COSTA COFFEE" }));
  txs.push(tx("2026-11-04", -1500, "spend", "Shopping", { description: "ZARA" }));
  txs.push(tx("2026-11-04", -90000, "spend", "Rent & housing", { description: "ZEDIA" }));
  const leaks = findLeaks(txs, "2026-11-01", "2026-11-30", withData);
  assert.equal(leaks[0].name, "COSTA COFFEE");
  assert.ok(!leaks.some((l) => l.name === "ZEDIA"));
  const w = weekFun(txs, "2026-11-04", withData); // Wed
  assert.equal(w.monday, "2026-11-02");
  assert.equal(w.spent, 450 * 3 + 1500);
});

test("subscriptions get reasons to check them", () => {
  const rec = [
    { key: "netflix", name: "NETFLIX", category: "Subscriptions", period: "monthly", amount: 1099, perMonth: 1099, perYear: 13188 },
    { key: "disney", name: "DISNEY PLUS", category: "Subscriptions", period: "monthly", amount: 499, perMonth: 499, perYear: 5988 },
  ];
  const txs = [tx("2026-09-01", -999, "spend", "Subscriptions", { description: "NETFLIX" }), tx("2026-10-01", -1099, "spend", "Subscriptions", { description: "NETFLIX" })];
  const f = subscriptionFlags(rec, txs, { disney: true });
  assert.ok(f[0].reasons.includes("price went up"));
  assert.ok(f[0].reasons.some((r) => r.includes("2 streaming")));
  assert.equal(f[1].kept, true);
});

test("loan balance goes down with payments after it was entered", () => {
  const loan = { balanceInr: 1_650_000, inrPerGbp: 110, ratePct: 0, asOf: "2026-11-27" };
  const txs = [tx("2026-12-05", -40000, "spend", "Education loan"), tx("2026-11-05", -40000, "spend", "Education loan")];
  const n = loanNow(loan, txs, "2026-12-10");
  assert.equal(n.payments, 1);
  assert.equal(n.inr, 1_650_000 - 44_000);
});

test("Klarna Pay in 3: suggested from two bank payments, then shows what's left and when", async () => {
  const { suggestPlans, planStatus, makePlan } = await import("../js/insights.js");
  const txs = [
    tx("2026-11-01", -20483, "repayment", "Other", { description: "KLARNA*EMIRATES", repaysAccount: "klarna" }),
    tx("2026-10-01", -20482, "repayment", "Other", { description: "KLARNA*EMIRATES", repaysAccount: "klarna" }),
    tx("2026-11-12", -500, "spend", "Groceries"),
  ];
  const [s] = suggestPlans(txs, []);
  assert.equal(s.name, "EMIRATES");
  assert.equal(s.total, 61448);
  assert.equal(s.seen, 2);
  assert.deepEqual(s.instalments.at(-1), { date: "2026-12-01", pence: 20483 });
  const st = planStatus(s, "2026-11-28");
  assert.equal(st.left, 20483);
  assert.equal(suggestPlans(txs, [s]).length, 0);
  const d = dueDates(txs, {}, "2026-11-28", [s]);
  assert.deepEqual([d[0].plan, d[0].date, d[0].amount], ["EMIRATES", "2026-12-01", 20483]);
  const m = makePlan({ name: "Emirates", total: 61448, firstDate: "2026-10-01" });
  assert.deepEqual(m.instalments.map((i) => i.pence), [20482, 20483, 20483]);
});

test("safe to spend per week takes off bills and Klarna still to come before payday", async () => {
  const { safeToSpend } = await import("../js/insights.js");
  const recurring = [{ key: "zedia", name: "ZEDIA", category: "Rent & housing", period: "monthly", amount: 57000, lastDate: "2026-11-02" },
    { key: "netflix", name: "NETFLIX", category: "Subscriptions", period: "monthly", amount: 1099, lastDate: "2026-11-20" }];
  const txs = [tx("2026-11-26", -1099, "spend", "Subscriptions", { description: "NETFLIX" })];
  const plans = [{ name: "Emirates", instalments: [{ date: "2026-11-30", pence: 20483 }] }];
  const r = safeToSpend({ left: 100000, recurring, txs, start: "2026-11-25", todayIso: "2026-11-28", nextPayday: "2026-12-26", plans });
  assert.deepEqual(r.still.map((x) => x.name), ["Klarna · Emirates", "ZEDIA"]);
  assert.equal(r.free, 100000 - 57000 - 20483);
  assert.equal(r.days, 28);
  assert.equal(r.perWeek, Math.floor((r.free / 28) * 7));
});

test("weekly budget: bills off first, Sunday weeks, overspend spread over the weeks left", async () => {
  const { weeklyBudget, weekStart, groupOf } = await import("../js/insights.js");
  assert.equal(weekStart("2026-11-28"), "2026-11-22"); // Saturday -> Sunday before
  const txs = [
    tx("2026-11-01", 210000, "income", "Other", { description: "ACME SALARY" }),
    tx("2026-11-02", -57000, "spend", "Rent & housing", { description: "ZEDIA" }),
    tx("2026-11-03", -40000, "spend", "Education loan", { description: "Remitly" }),
    tx("2026-11-04", -30000, "spend", "Eating out", { description: "DISHOOM" }), // big week 1
    tx("2026-11-10", -2000, "spend", "Groceries", { description: "TESCO" }),
    tx("2026-11-12", -3200, "repayment", "Clothes & beauty", { description: "KLARNA*ASOS", repaysAccount: "klarna" }),
  ].sort((a, b) => (a.date < b.date ? 1 : -1));
  assert.equal(groupOf(txs.find((t) => t.repaysAccount)), "Bills");
  const period = { start: "2026-11-01", end: "2026-11-30", nextPayday: "2026-12-01" };
  const b = weeklyBudget({ txs, withData, period, todayIso: "2026-11-10" });
  assert.equal(b.fixedSoFar, 57000 + 40000 + 3200);
  assert.equal(b.spendable, 210000 - 100200);
  assert.equal(b.week.start, "2026-11-08");
  assert.equal(b.weeksTotal, 5);
  const base1 = Math.round(b.perDay * 7);
  assert.ok(b.cut > 0 && b.budget === Math.max(0, b.week.base - Math.round((30000 - base1) / 4)));
  assert.equal(b.spentThisWeek, 2000);
  assert.equal(b.left, b.spendable - 32000);
  assert.equal(b.lastWeek.leftover, base1 - 30000);
});

test("balances and pots roll forward from the last known amount", async () => {
  const { balanceNow, potNow } = await import("../js/insights.js");
  const txs = [
    { accountId: "monzo", date: "2026-11-20", pence: -2000, kind: "spend", description: "TESCO" },
    { accountId: "monzo", date: "2026-11-21", pence: -50000, kind: "transfer", description: "Wedding pot" },
    { accountId: "monzo", date: "2026-11-10", pence: -999, kind: "spend", description: "OLD" },
    { accountId: "lloyds", date: "2026-11-20", pence: -100, kind: "spend", description: "X" },
  ];
  assert.deepEqual(balanceNow("monzo", txs, { pence: 100000, asOf: "2026-11-15" }).pence, 100000 - 2000 - 50000);
  assert.equal(balanceNow("monzo", txs, null), null);
  assert.equal(potNow({ pence: 100000, asOf: "2026-11-15" }, txs, true), 150000);
  assert.equal(potNow({ pence: 30000, asOf: "2026-11-15" }, txs, false), 30000);
});

test("smart: unusual spends, money score, badges, tip", async () => {
  const { unusualSpends, moneyScore, badges, dailyTip } = await import("../js/insights.js");
  const txs = [
    tx("2026-11-20", -9000, "spend", "Eating out", { description: "DISHOOM" }),
    tx("2026-10-20", -2500, "spend", "Eating out", { description: "DISHOOM" }),
    tx("2026-09-20", -2400, "spend", "Eating out", { description: "DISHOOM" }),
    tx("2026-11-21", -15000, "spend", "Shopping", { description: "SELFRIDGES" }),
    tx("2026-11-22", -57000, "spend", "Rent & housing", { description: "ZEDIA" }),
  ];
  const u = unusualSpends(txs, withData, "2026-11-01");
  assert.deepEqual(u.map((x) => x.t.description), ["SELFRIDGES", "DISHOOM"]);
  const s = moneyScore({ savingsRate: 0.1, weeksUnder: 2, weeksTotal: 4, cardDebt: 0, income: 200000, emergencyHave: 0, emergencyGoal: 100000, weddingOnTrack: true });
  assert.equal(s.score, 15 + 10 + 20 + 0 + 15);
  const b = badges({ weeks: [{ start: "a", under: true }], savingsRate: 0.25, cardDebt: 0, unsorted: 0, weddingProgress: 300000, weddingTarget: 600000, takeawayWeeks: 0 });
  assert.ok(b.some((x) => x.id === "wed-2500") && b.some((x) => x.id === "saver-20"));
  assert.equal(typeof dailyTip({ todayIso: "2026-11-28" }), "string");
});

test("where kept: bank accounts, pots and the rest add up to what you kept", async () => {
  const { whereKept } = await import("../js/insights.js");
  const txs = [
    { accountId: "lloyds", date: "2026-11-01", pence: 200000, kind: "income", description: "SALARY", category: "Other" },
    { accountId: "lloyds", date: "2026-11-02", pence: -50000, kind: "transfer", description: "TO MONZO", category: "Other" },
    { accountId: "monzo", date: "2026-11-02", pence: 50000, kind: "transfer", description: "FROM LLOYDS", category: "Other" },
    { accountId: "monzo", date: "2026-11-03", pence: -30000, kind: "transfer", description: "Wedding pot", category: "Other" },
    { accountId: "monzo", date: "2026-11-04", pence: -5000, kind: "spend", description: "TESCO", category: "Groceries" },
  ];
  const w = whereKept(txs, "2026-11-01", "2026-11-30", new Set(["lloyds", "monzo"]));
  assert.equal(w.kept, 195000);
  assert.deepEqual(w.accounts.map((a) => [a.id, a.net]), [["lloyds", 150000], ["monzo", 15000]]);
  assert.equal(w.potsNet, 30000);
  assert.equal(w.other, 0);
});
