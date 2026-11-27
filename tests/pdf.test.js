import { test } from "node:test";
import assert from "node:assert/strict";
import { readPdfStatement } from "../js/importers.js";
import { ACCOUNTS } from "../js/vault.js";

const accounts = ACCOUNTS.map((a) => ({ ...a }));

// Text as it comes out of a typical UK card statement PDF (made-up data).
const lines = [
  "Capital One",
  "Statement date  15 November 2026",
  "Card number ending  4929 1234 5678 0518",
  "Previous balance  £512.40",
  "New balance  £1,234.56",
  "Minimum payment  £25.00",
  "Date  Description  Amount",
  "17 Oct  AMAZON.CO.UK*AB12C  London  45.99",
  "20 Oct  21 Oct  UBER *TRIP  12.50",
  "28 Oct  PAYMENT RECEIVED - THANK YOU  150.00 CR",
  "02 Nov  EMIRATES  614.49",
  "05 Nov  BOOTS 1234  8.75",
  "05 Nov  BOOTS 1234  8.75",
  "09 Nov  REFUND ZARA  -20.00",
  "Total new transactions  £670.48",
];

test("reads a card statement PDF: purchases, payments, refunds, two dates, year", () => {
  const r = readPdfStatement(lines, "capital-one", accounts);
  assert.equal(r.statementDate, "2026-11-15");
  assert.equal(r.balance, 123456);
  assert.equal(r.transactions.length, 7);
  const [amazon, uber, payment, emirates, boots1, boots2, refund] = r.transactions;
  assert.equal(amazon.date, "2026-10-17");
  assert.equal(amazon.pence, -4599);
  assert.equal(amazon.description, "AMAZON.CO.UK*AB12C London");
  assert.equal(uber.description, "UBER *TRIP");
  assert.equal(payment.pence, 15000);
  assert.equal(emirates.pence, -61449);
  assert.notEqual(boots1.key, boots2.key);
  assert.equal(refund.pence, 2000);
  assert.ok(!JSON.stringify(r.transactions).includes("4929"));
});

test("year rolls back for December items on a January statement", () => {
  const r = readPdfStatement(["Statement date 10 January 2027", "28 Dec  TESCO  10.00"], "capital-one", accounts);
  assert.equal(r.transactions[0].date, "2026-12-28");
});

test("bank PDFs are refused with a helpful message", () => {
  assert.ok(readPdfStatement(lines, "lloyds", accounts).error);
});
