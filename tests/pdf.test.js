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

test("Lloyds-style PDF: in/out worked out from the running balance", async () => {
  const { readBankPdf } = await import("../js/importers.js");
  const lloyds = [
    "Lloyds Bank  Statement  01 November 2026 to 30 November 2026",
    "Date  Description  Type  Money In (£)  Money Out (£)  Balance (£)",
    "01 Nov 26  BALANCE BROUGHT FORWARD  1,000.00",
    "01 Nov 26  ACME LTD SALARY  BGC  2,500.00  3,500.00",
    "02 Nov 26  OPENRENT  FPO  900.00  2,600.00",
    "03 Nov 26  MONZO  TFR  200.00  2,400.00",
    "05 Nov 26  TESCO STORES  DEB  45.60",
    "05 Nov 26  COSTA COFFEE  DEB  3.40  2,351.00",
    "10 Nov 26  REFUND AMAZON  DEB  10.00  2,361.00",
  ];
  const r = readBankPdf(lloyds, "lloyds");
  const by = Object.fromEntries(r.transactions.map((t) => [t.description, t.pence]));
  assert.equal(by["ACME LTD SALARY"], 250000);
  assert.equal(by["OPENRENT"], -90000);
  assert.equal(by["MONZO"], -20000);
  assert.equal(by["TESCO STORES"], -4560);
  assert.equal(by["COSTA COFFEE"], -340);
  assert.equal(by["REFUND AMAZON"], 1000, "balance went up, so it's money in despite DEB");
  assert.equal(r.transactions.length, 6);
});

test("Lloyds PDF with screen-reader labels", async () => {
  const { readBankPdf, layoutPreview } = await import("../js/importers.js");
  const lines = [
    "Your Lloyds statement 01 November 2026 to 30 November 2026",
    "Date 01 Nov 26. Description ACME LTD SALARY. Type BGC. Money In (£) 2,500.00. Money Out (£) blank. Balance (£)",
    "3,500.00.",
    "Date 05 Nov 26. Description TESCO STORES 4929123412341234. Type DEB. Money In (£) blank. Money Out (£) 45.60. Balance (£) 3,454.40.",
  ];
  const r = readBankPdf(lines, "lloyds");
  assert.equal(r.transactions.length, 2);
  assert.equal(r.transactions[0].pence, 250000);
  assert.equal(r.transactions[1].pence, -4560);
  assert.equal(r.transactions[1].description, "TESCO STORES ****1234");
  const preview = layoutPreview(["Date 05 Nov 26. Description TESCO 1234. Money Out (£) 45.60"]).join("\n");
  assert.ok(!preview.includes("TESCO") && preview.includes("Date") && preview.includes("Money Out"), preview);
});

test("Lloyds 2026 layout (label line + blank marker + values)", async () => {
  const { readBankPdf } = await import("../js/importers.js");
  const lines = [
    "Dear Customer.",
    "Money In.  £2,500.00.  Balance on 01 November 2026.  £1,000.00.",
    "Money Out.  £1,149.00.  Balance on 30 November 2026.  £2,351.00.",
    "Date.  Description.  Type.  Money In (£).  Money Out (£).  Balance (£).",
    "Date  Description  Type  Money In (£)  Balance (£)",
    "Money Out (£)blank.",
    "01 Nov 26.  ACME LTD SALARY.  BGC.  2,500.00.  3,500.00.",
    "Date  Description  Type  Money Out (£)  Balance (£)",
    "Money In (£)blank.",
    "02 Nov 26.  OPENRENT.  FPO.  900.00.  2,600.00.",
    "Date  Description  Type  Money Out (£)",
    "Money In (£)blank.",
    "Balance (£)blank.",
    "05 Nov 26.  TESCO STORES 4929123412341234.  DEB.  45.60.",
    "Date  Description  Type  Money Out (£)  Balance (£)",
    "Money In (£)blank.",
    "05 Nov 26.  MONZO.  TFR.  200.00.",
    "2,354.40.",
  ];
  const r = readBankPdf(lines, "lloyds");
  const by = Object.fromEntries(r.transactions.map((t) => [t.description, t.pence]));
  assert.deepEqual(by, { "ACME LTD SALARY": 250000, OPENRENT: -90000, "TESCO STORES ****1234": -4560, MONZO: -20000 });
});

test("card PDF: payment due date and minimum payment", () => {
  const r = readPdfStatement([...lines.slice(0, 6), "Payment due date  10 December 2026", ...lines.slice(6)], "capital-one", accounts);
  assert.equal(r.dueDate, "2026-12-10");
  assert.equal(r.minPayment, 2500);
  assert.equal(r.statementDate, "2026-11-15");
  assert.equal(r.transactions.length, 7);
});

test("bank statements give the account balance after the last payment", async () => {
  const fs = await import("node:fs");
  const { readStatement, readBankPdf } = await import("../js/importers.js");
  const csv = readStatement(fs.readFileSync(new URL("./fixtures/lloyds.csv", import.meta.url), "utf8"), "lloyds", accounts);
  assert.equal(csv.balance, 111560);
  assert.equal(csv.balanceDate, "2026-11-11");
  const pdf = readBankPdf([
    "01 Nov 26  BALANCE BROUGHT FORWARD  1,000.00",
    "01 Nov 26  ACME LTD SALARY  BGC  2,500.00  3,500.00",
    "02 Nov 26  OPENRENT  FPO  900.00  2,600.00",
  ], "lloyds");
  assert.equal(pdf.balance, 260000);
  assert.equal(pdf.balanceDate, "2026-11-02");
});
