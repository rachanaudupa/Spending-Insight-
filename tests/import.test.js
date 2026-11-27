import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { parseCsv } from "../js/csv.js";
import { readStatement, mergeTransactions, parseDate, parseAmount, maskSensitive } from "../js/importers.js";
import { classifyAll, countsAsSpending } from "../js/transfers.js";
import { ACCOUNTS } from "../js/vault.js";

const fx = (n) => readFileSync(new URL(`./fixtures/${n}`, import.meta.url), "utf8");
const accounts = ACCOUNTS.map((a) => ({ ...a }));

test("csv: quotes, commas, newlines, BOM", () => {
  assert.deepEqual(parseCsv('﻿a,b\r\n"x, y","he said ""hi"""\n"multi\nline",2\n\n'),
    [["a", "b"], ["x, y", 'he said "hi"'], ["multi\nline", "2"]]);
});

test("dates and amounts (UK formats)", () => {
  assert.equal(parseDate("05/11/2026"), "2026-11-05");
  assert.equal(parseDate("5-11-26"), "2026-11-05");
  assert.equal(parseDate("2026-11-05"), "2026-11-05");
  assert.equal(parseDate("05 Nov 2026"), "2026-11-05");
  assert.equal(parseDate("31/02/2026"), null);
  assert.equal(parseAmount("£1,234.50"), 123450);
  assert.equal(parseAmount("-12.3"), -1230);
  assert.equal(parseAmount("(4.00)"), -400);
  assert.equal(parseAmount("4.00 DR"), -400);
  assert.equal(parseAmount(""), null);
  assert.ok(Number.isNaN(parseAmount("abc")));
});

test("masks card numbers and sort codes", () => {
  assert.equal(maskSensitive("CD 4929123412341234 shop"), "CD ****1234 shop");
  assert.equal(maskSensitive("TO 12345678 30-99-50"), "TO ****5678 **-**-50");
  assert.equal(maskSensitive("COSTA 1234"), "COSTA 1234");
});

test("Monzo: reads export, splits out Flex, uses merchant name", () => {
  const r = readStatement(fx("monzo.csv"), "monzo", accounts);
  assert.equal(r.source, "monzo");
  assert.equal(r.transactions.length, 7);
  assert.equal(r.flexCount, 1);
  const flex = r.transactions.find((t) => t.accountId === "monzo-flex");
  assert.equal(flex.pence, -30000);
  assert.equal(r.transactions[0].description, "Tesco");
  assert.equal(r.transactions[0].pence, -2345);
});

test("Lloyds: debit/credit columns, no account numbers kept", () => {
  const r = readStatement(fx("lloyds.csv"), "lloyds", accounts);
  assert.equal(r.source, "lloyds");
  assert.equal(r.transactions.length, 5);
  assert.equal(r.transactions[0].pence, 20000);
  assert.equal(r.transactions[1].pence, -4560);
  const all = JSON.stringify(r.transactions);
  assert.ok(!all.includes("12345678") && !all.includes("30-99-50") && !all.includes("4929123412341234"));
  assert.ok(!all.includes("1154.40"), "balance must not be stored");
});

test("Capital One: purchases listed as positive get flipped to money out", () => {
  const r = readStatement(fx("capitalone.csv"), "capital-one", accounts);
  assert.equal(r.suggestedFlip, true);
  assert.equal(r.transactions[0].pence, -4599);
  assert.equal(r.transactions[2].pence, 15000);
  const forced = readStatement(fx("capitalone.csv"), "capital-one", accounts, { flipSign: false });
  assert.equal(forced.transactions[0].pence, 4599);
});

test("not a statement -> clear error", () => {
  assert.ok(readStatement("hello,world\n1,2", "monzo", accounts).error);
});

test("re-importing is safe, but identical same-day purchases are kept", () => {
  const list = [];
  const a = mergeTransactions(list, readStatement(fx("lloyds.csv"), "lloyds", accounts).transactions);
  assert.deepEqual(a, { added: 5, duplicates: 0 });
  const b = mergeTransactions(list, readStatement(fx("lloyds.csv"), "lloyds", accounts).transactions);
  assert.deepEqual(b, { added: 0, duplicates: 5 });
  assert.equal(list.filter((t) => t.description === "COSTA COFFEE").length, 2);
});

test("transfers and repayments aren't counted as spending", () => {
  const list = [];
  for (const [f, id] of [["monzo.csv", "monzo"], ["lloyds.csv", "lloyds"], ["capitalone.csv", "capital-one"]]) {
    mergeTransactions(list, readStatement(fx(f), id, accounts).transactions);
  }
  classifyAll(list, accounts);
  const find = (d, acct) => list.find((t) => t.description.includes(d) && (!acct || t.accountId === acct));
  assert.equal(find("Wedding pot").kind, "transfer");
  assert.equal(find("Lloyds", "monzo").kind, "transfer");
  assert.equal(find("MONZO TRANSFER", "lloyds").kind, "transfer");
  assert.equal(find("Capital One", "monzo").kind, "repayment");
  assert.equal(find("PAYMENT RECEIVED", "capital-one").kind, "repayment");
  assert.equal(find("KLARNA").kind, "repayment");
  assert.equal(find("Tesco").kind, "spend");
  assert.equal(find("ACME").kind, "income");

  const withData = new Set(list.map((t) => t.accountId));
  // Capital One purchases are imported, so paying the card isn't double counted...
  assert.equal(countsAsSpending(find("Capital One", "monzo"), withData), false);
  // ...but Klarna has no statement yet, so the Klarna payment still counts.
  assert.equal(countsAsSpending(find("KLARNA"), withData), true);

  const spent = list.filter((t) => countsAsSpending(t, withData)).reduce((s, t) => s - t.pence, 0);
  // Tesco 23.45 + Netflix 10.99 + Flex Currys 300 + Sainsburys 45.60 + Klarna 32 + Costa 6.80 + CapOne 45.99+12.50+8.75
  assert.equal(spent, 2345 + 1099 + 30000 + 4560 + 3200 + 680 + 4599 + 1250 + 875);
});

test("your own correction always wins", () => {
  const list = readStatement(fx("lloyds.csv"), "lloyds", accounts).transactions;
  list[3].kindByUser = "transfer";
  classifyAll(list, accounts);
  assert.equal(list[3].kind, "transfer");
});

test("Monzo Flex's own export (Monzo layout) goes to Monzo Flex", () => {
  const flex = `Transaction ID,Date,Time,Type,Name,Emoji,Category,Amount,Currency,Local amount,Local currency,Notes and #tags,Address,Receipt,Description,Category split,Money Out,Money In
tx_f1,01/11/2026,10:00:00,Card payment,Currys,,Shopping,-300.00,GBP,-300.00,GBP,,,,CURRYS,,-300.00,
tx_f2,20/11/2026,10:00:00,Flex repayment,Monzo,,Transfers,100.00,GBP,100.00,GBP,,,,Flex repayment,,,100.00`;
  const r = readStatement(flex, "monzo-flex", accounts);
  assert.equal(r.source, "monzo");
  assert.ok(r.transactions.every((t) => t.accountId === "monzo-flex"));
  assert.equal(r.transactions[0].pence, -30000);
  const list = [];
  mergeTransactions(list, r.transactions);
  classifyAll(list, accounts);
  assert.equal(list.find((t) => t.description === "Currys").kind, "spend");
  assert.equal(list.find((t) => t.description === "Monzo").kind, "repayment");
});

test("long month names", () => {
  assert.equal(parseDate("15 November 2026"), "2026-11-15");
  assert.equal(parseDate("3 Sept 2026"), "2026-09-03");
  assert.equal(parseDate("03-Mar-26"), "2026-03-03");
});

test("Lloyds -> Monzo counts as a transfer even with only the Lloyds statement", () => {
  const list = [{ key: "x", accountId: "lloyds", date: "2026-11-03", pence: -20000, description: "MONZO", type: "TFR" },
                { key: "y", accountId: "lloyds", date: "2026-11-04", pence: -500, description: "TESCO", type: "DEB" }];
  classifyAll(list, accounts);
  assert.equal(list[0].kind, "transfer");
  assert.equal(list[1].kind, "spend");
});

test("Monzo Flex: a flexed purchase is counted once, on Flex, with the shop name", () => {
  const main = `Transaction ID,Date,Time,Type,Name,Emoji,Category,Amount,Currency,Local amount,Local currency,Notes and #tags,Address,Receipt,Description,Category split,Money Out,Money In
tx_1,07/11/2026,10:00:00,Card payment,LUXURYNAILS LEYTONSTONE,,Personal care,-10.00,GBP,-10.00,GBP,,,,LUXURYNAILS,,-10.00,
tx_2,07/11/2026,10:05:00,Flex,,,General,10.00,GBP,10.00,GBP,,,,,,,10.00`;
  const flex = `Transaction ID,Date,Time,Type,Name,Emoji,Category,Amount,Currency,Local amount,Local currency,Notes and #tags,Address,Receipt,Description,Category split,Money Out,Money In
tx_9,07/11/2026,10:05:00,Card payment,,,,-10.00,GBP,-10.00,GBP,,,,,,-10.00,
tx_10,07/11/2026,10:05:00,Interest,,,,-0.30,GBP,-0.30,GBP,,,,,,-0.30,`;
  const list = [];
  mergeTransactions(list, readStatement(main, "monzo", accounts).transactions);
  mergeTransactions(list, readStatement(flex, "monzo-flex", accounts).transactions);
  classifyAll(list, accounts);
  const nails = list.find((t) => t.accountId === "monzo" && t.pence === -1000);
  const credit = list.find((t) => t.accountId === "monzo" && t.pence === 1000);
  const flexBuy = list.find((t) => t.accountId === "monzo-flex" && t.pence === -1000);
  assert.equal(credit.accountId, "monzo", "money put back stays in the main account");
  assert.equal(credit.kind, "transfer");
  assert.equal(nails.kind, "transfer");
  assert.equal(flexBuy.kind, "spend");
  assert.equal(flexBuy.description, "LUXURYNAILS LEYTONSTONE");
  const withData = new Set(list.map((t) => t.accountId));
  const spent = list.filter((t) => countsAsSpending(t, withData)).reduce((s, t) => s - t.pence, 0);
  assert.equal(spent, 1030, "£10 nails + 30p interest, counted once");
  assert.equal(list.find((t) => t.pence === -30).description, "Interest");
});

test("same amount on a card isn't assumed to be a repayment", () => {
  const list = [{ key: "a", accountId: "monzo", date: "2026-11-07", pence: -1000, description: "PRET A MANGER", type: "Card payment" },
                { key: "b", accountId: "capital-one", date: "2026-11-07", pence: 1000, description: "REFUND ZARA", type: "" }];
  classifyAll(list, accounts);
  assert.equal(list[0].kind, "spend");
});
