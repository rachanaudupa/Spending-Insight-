import { test } from "node:test";
import assert from "node:assert/strict";
import { simpleView } from "../js/insights.js";
import { classifyAll } from "../js/transfers.js";
import { categoriseAll } from "../js/categories.js";

const accounts = [
  { id: "monzo", kind: "bank" }, { id: "lloyds", kind: "bank" },
  { id: "capital-one", kind: "credit" }, { id: "klarna", kind: "credit" }, { id: "monzo-flex", kind: "credit" },
];
let n = 0;
const tx = (accountId, date, pence, description, type = "") => ({ key: `k${n++}`, accountId, date, pence, description, type, bankCategory: "" });

function setup(txs) {
  classifyAll(txs, accounts);
  categoriseAll(txs, {});
  return simpleView(txs, "2026-11-01", "2026-11-30", new Set(txs.map((t) => t.accountId)));
}

test("plain view: India, loan and card payoff each get their own clear line, nothing counted twice", () => {
  const v = setup([
    tx("lloyds", "2026-11-01", 250000, "ACME LTD SALARY"),
    tx("lloyds", "2026-11-02", -90000, "WISE TRANSFER TO INDIA"),
    tx("lloyds", "2026-11-03", -25300, "NOVUNA PERSONAL LOAN"),
    tx("lloyds", "2026-11-04", -95000, "ZEDIA RENT"),
    tx("lloyds", "2026-11-05", -67000, "MONZO FLEX REPAYMENT"),
    tx("monzo-flex", "2026-11-05", 67000, "Flex repayment"),
    tx("monzo-flex", "2026-10-20", -67000, "CURRYS"),
    tx("monzo", "2026-11-06", -4500, "TESCO STORES"),
    tx("lloyds", "2026-11-07", -20000, "TO MONZO"),
    tx("monzo", "2026-11-07", 20000, "FROM LLOYDS", "Faster payment"),
  ]);
  const row = (id) => v.rows.find((r) => r.id === id)?.pence ?? 0;
  assert.equal(row("india"), 90000);
  assert.equal(row("loans"), 25300);
  assert.equal(row("bills"), 95000);
  assert.equal(row("everyday"), 4500);
  assert.equal(row("cards"), 0);
  assert.equal(v.out, 90000 + 25300 + 95000 + 4500);
  assert.equal(v.left, 250000 - v.out);
  const paid = v.notSpending.find((r) => r.id === "paid");
  assert.equal(paid.pence, 67000);
  assert.equal(v.notSpending.find((r) => r.id === "moved").pence, 20000);
});

test("plain view: a card payment counts as spending when the card's statement isn't added", () => {
  const v = setup([
    tx("lloyds", "2026-11-01", 250000, "ACME LTD SALARY"),
    tx("lloyds", "2026-11-05", -15000, "CAPITAL ONE CARD PAYMENT"),
  ]);
  assert.equal(v.rows.find((r) => r.id === "cards").pence, 15000);
  assert.equal(v.out, 15000);
  assert.equal(v.notSpending.length, 0);
});

import { balanceAt, likelyDoubles } from "../js/insights.js";

test("balance on any day is worked out from the statement balance", () => {
  const txs = [
    { accountId: "lloyds", date: "2026-12-16", pence: -5000 },
    { accountId: "lloyds", date: "2026-12-15", pence: 300000 },
    { accountId: "lloyds", date: "2026-12-10", pence: -2000 },
  ];
  const anchor = { pence: 320000, asOf: "2026-12-16" };
  assert.equal(balanceAt("lloyds", txs, anchor, "2026-12-16"), 320000);
  assert.equal(balanceAt("lloyds", txs, anchor, "2026-12-14"), 25000);
  assert.equal(balanceAt("lloyds", txs, { pence: 25000, asOf: "2026-12-14" }, "2026-12-16"), 320000);
});

test("the same payment from two statement files is flagged, two coffees in one file are not", () => {
  const txs = [
    { key: "a", accountId: "lloyds", date: "2026-12-15", pence: -90000, description: "WISE", importId: "csv" },
    { key: "b", accountId: "lloyds", date: "2026-12-15", pence: -90000, description: "WISE LTD TRANSFER", importId: "pdf" },
    { key: "c", accountId: "lloyds", date: "2026-12-16", pence: -340, description: "COSTA", importId: "csv" },
    { key: "d", accountId: "lloyds", date: "2026-12-16", pence: -340, description: "COSTA", importId: "csv" },
  ];
  assert.deepEqual(likelyDoubles(txs).map((t) => t.key), ["b"]);
});
