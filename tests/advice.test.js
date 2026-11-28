import { test } from "node:test";
import assert from "node:assert/strict";
import { categorise, categoriseAll, learnCategory, merchantKey } from "../js/categories.js";
import { averages, findRecurring, goalStatus, buildTips, budgetStatus, suggestBudgets, monthsWithData, monthSummary } from "../js/insights.js";
import { classifyAll } from "../js/transfers.js";
import { ACCOUNTS } from "../js/vault.js";

const accounts = ACCOUNTS.map((a) => ({ ...a }));
let n = 0;
const tx = (date, pence, description, accountId = "monzo", extra = {}) =>
  ({ key: `k${n++}`, date, pence, description, accountId, bankCategory: "", type: "", ...extra });

// Three full months (Aug-Oct 2026): salary £2,500, rent £900, Netflix, Spotify, gym,
// takeaways £200, eating out £150, coffee £60, groceries £250, shopping £200.
function sampleData() {
  const out = [];
  for (const m of ["08", "09", "10"]) {
    out.push(tx(`2026-${m}-01`, 250000, "ACME LTD SALARY"));
    out.push(tx(`2026-${m}-02`, -90000, "OPENRENT LANDLORD", "lloyds"));
    out.push(tx(`2026-${m}-05`, -1099, "NETFLIX.COM"));
    out.push(tx(`2026-${m}-06`, -1199, "Spotify"));
    out.push(tx(`2026-${m}-07`, -2999, "PUREGYM"));
    for (let i = 0; i < 8; i++) out.push(tx(`2026-${m}-${String(10 + i).padStart(2, "0")}`, -2500, "Deliveroo"));
    for (let i = 0; i < 3; i++) out.push(tx(`2026-${m}-${String(10 + i).padStart(2, "0")}`, -5000, "Dishoom"));
    for (let i = 0; i < 20; i++) out.push(tx(`2026-${m}-${String(1 + i).padStart(2, "0")}`, -300, "COSTA COFFEE"));
    for (let i = 0; i < 5; i++) out.push(tx(`2026-${m}-${String(3 + i * 5).padStart(2, "0")}`, -5000, "TESCO STORES 2231"));
    out.push(tx(`2026-${m}-20`, -20000, "AMAZON.CO.UK*AB12CD", "capital-one"));
    out.push(tx(`2026-${m}-28`, -3200, "KLARNA*ASOS", "klarna"));
  }
  out.push(tx("2026-08-03", -50000, "Wedding pot", "monzo", { type: "Pot transfer" }));
  out.sort((a, b) => (a.date < b.date ? 1 : -1));
  classifyAll(out, accounts);
  categoriseAll(out, {});
  return out;
}

test("built-in categories for common UK merchants", () => {
  const c = (d, extra) => categorise({ description: d, ...extra });
  assert.equal(c("TESCO STORES 2231"), "Groceries");
  assert.equal(c("Deliveroo"), "Takeaways & delivery");
  assert.equal(c("UBER *TRIP"), "Transport");
  assert.equal(c("UBER EATS"), "Takeaways & delivery");
  assert.equal(c("NETFLIX.COM"), "Subscriptions");
  assert.equal(c("COSTA COFFEE"), "Coffee & snacks");
  assert.equal(c("Something unknown", { bankCategory: "eating out" }), "Eating out");
  assert.equal(c("Something unknown"), "Other");
});

test("corrections are learned for the same shop", () => {
  const rules = {};
  const a = { description: "LOCAL DELI 123" };
  learnCategory(a, "Eating out", rules);
  assert.equal(categorise({ description: "LOCAL DELI 456" }, rules), "Eating out");
  assert.equal(merchantKey("AMAZON.CO.UK*AB12CD"), merchantKey("AMAZON.CO.UK*ZZ99XY").slice(0, merchantKey("AMAZON.CO.UK*AB12CD").length));
});

test("averages use complete months only", () => {
  const txs = sampleData();
  txs.unshift(tx("2026-11-03", -10000, "TESCO", "monzo", { kind: "spend", category: "Groceries" }));
  const avg = averages(txs, new Set(txs.map((t) => t.accountId)));
  assert.deepEqual(avg.months, ["2026-10", "2026-09", "2026-08"]);
  assert.equal(Math.round(avg.income), 250000);
  assert.equal(Math.round(avg.byCat["Takeaways & delivery"]), 20000);
  assert.equal(monthsWithData(txs)[0].complete, false);
});

test("wedding pot transfer isn't spending", () => {
  const txs = sampleData();
  const aug = monthSummary(txs, "2026-08", new Set(txs.map((t) => t.accountId)));
  const sep = monthSummary(txs, "2026-09", new Set(txs.map((t) => t.accountId)));
  assert.equal(aug.spent, sep.spent);
});

test("finds subscriptions", () => {
  const txs = sampleData();
  const rec = findRecurring(txs, new Set(txs.map((t) => t.accountId)));
  const names = rec.map((r) => r.name);
  assert.ok(names.includes("NETFLIX.COM") && names.includes("Spotify") && names.includes("PUREGYM"), names.join(","));
  assert.ok(!names.includes("Deliveroo"), "many purchases a month isn't a subscription");
  assert.equal(rec.find((r) => r.name === "Spotify").perYear, 1199 * 12);
});

test("goal maths: £6,000 by February", () => {
  const avg = { income: 250000, spent: 200000 };
  const st = goalStatus({ target: 600000, date: "2027-02-01", saved: 50000 }, avg, "2026-11-27");
  assert.ok(st.monthsLeft > 2 && st.monthsLeft < 2.3);
  assert.ok(st.perMonthNeeded > 240000);
  assert.equal(st.onTrack, false);
  assert.ok(st.gap > 190000);
  assert.equal(goalStatus({ target: 600000, date: "2027-02-01", saved: 600000 }, avg, "2026-11-27").done, true);
});

test("tips are concrete, ranked and include BNPL warning", () => {
  const txs = sampleData();
  const withData = new Set(txs.map((t) => t.accountId));
  const avg = averages(txs, withData);
  const tips = buildTips({ avg, recurring: findRecurring(txs, withData), txs, withData, goal: { target: 600000, date: "2027-02-01" }, todayIso: "2026-11-27" });
  const takeaway = tips.find((t) => t.category === "Takeaways & delivery");
  assert.equal(takeaway.monthlySaving, 10000);
  assert.ok(takeaway.byGoal > 20000);
  assert.ok(tips.some((t) => t.kind === "bnpl"));
  assert.ok(tips.some((t) => t.kind === "subscriptions"));
  assert.ok(!tips.some((t) => t.category === "Rent & housing"), "never suggests cutting rent");
  for (let i = 1; i < tips.length; i++) if (tips[i].kind !== "warning") assert.ok(tips[i - 1].monthlySaving >= tips[i].monthlySaving || tips[i - 1].kind === "warning");
});

test("overspending warning comes first", () => {
  const tips = buildTips({ avg: { income: 100000, spent: 150000, byCat: { Shopping: 50000 }, months: [] }, recurring: [], txs: [], withData: new Set() });
  assert.equal(tips[0].kind, "warning");
});

test("budgets warn early and when over", () => {
  const sum = { byCat: { Groceries: 20000, Shopping: 12000, "Eating out": 1000 } };
  const st = budgetStatus({ Groceries: 25000, Shopping: 10000, "Eating out": 10000 }, sum, 10, 30);
  const by = Object.fromEntries(st.map((s) => [s.category, s.level]));
  assert.equal(by.Shopping, "over");
  assert.equal(by.Groceries, "warn");
  assert.equal(by["Eating out"], "ok");
  const sug = suggestBudgets({ byCat: { "Takeaways & delivery": 20000, Groceries: 25000 } });
  assert.equal(sug["Takeaways & delivery"], 10000);
  assert.equal(sug.Groceries, 25000);
});

test("money sent to India is sorted one by one, never by shop rule", () => {
  assert.equal(categorise({ description: "WISE PAYMENTS LTD" }), "Sent to India");
  assert.equal(categorise({ description: "Remitly" }), "Sent to India");
  assert.equal(categorise({ description: "Taste of India restaurant" }), "Eating out");
  const rules = {};
  const a = { description: "WISE PAYMENTS LTD" };
  learnCategory(a, "Wedding", rules);
  assert.equal(a.categoryByUser, "Wedding");
  assert.deepEqual(rules, {}, "next Wise transfer must not be assumed to be wedding");
});

test("wedding payments count towards the goal and not against leftover", async () => {
  const { weddingPaid, loanPayoff } = await import("../js/insights.js");
  const txs = [
    { key: "a", date: "2026-10-05", pence: -100000, description: "Wise", accountId: "monzo", kind: "spend", category: "Wedding" },
    { key: "b", date: "2026-10-01", pence: 250000, description: "Salary", accountId: "monzo", kind: "income", category: "Other" },
  ];
  assert.equal(weddingPaid(txs, new Set(["monzo"])), 100000);
  const avg = { income: 250000, spent: 200000, byCat: { Wedding: 100000 } };
  const st = goalStatus({ target: 600000, date: "2027-02-01", saved: 0 }, avg, "2026-11-27", 100000);
  assert.equal(st.remaining, 500000);
  assert.equal(st.canSave, 150000);

  // ₹16.5 lakh at 10%, ₹105/£ -> ~£15,714. £300/month.
  const r = loanPayoff((1650000 / 105) * 100, 10, 30000);
  assert.ok(r.months > 60 && r.months < 80, String(r.months));
  assert.equal(loanPayoff(1000000, 12, 5000), null, "payment below interest");
});

test("rent and India transfers are sorted from what Rachana told us", () => {
  assert.equal(categorise({ description: "ZEDIA BRIC LIVING", pence: -57000 }), "Rent & housing");
  assert.equal(categorise({ description: "Remitly", pence: -40000 }), "Education loan");
  assert.equal(categorise({ description: "WISE PAYMENTS LTD", pence: -50199 }), "Wedding");
  assert.equal(categorise({ description: "Remitly", pence: -120000 }), "Sent to India");
  assert.equal(categorise({ description: "Remitly", pence: -40000, categoryByUser: "Wedding" }), "Wedding");
});

test("anything from Zedia or Bric is rent, whatever the amount", () => {
  for (const d of ["ZEDIA LTD", "Zedia Bric Living", "BRIC LIVING LONDON", "FPO BRIC 12345"]) assert.equal(categorise({ description: d, pence: -61500 }), "Rent & housing");
  assert.equal(categorise({ description: "Remitly India", pence: -40000 }), "Education loan");
});
