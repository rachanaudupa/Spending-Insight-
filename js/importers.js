// Turns a bank/card statement (CSV file) into clean transactions.
//
// - Recognises Monzo and Lloyds exports exactly, and reads other layouts
//   (Capital One, Klarna, anything similar) by recognising common column names.
// - Never keeps account numbers or sort codes (balances are kept, encrypted). Long numbers inside
//   descriptions (card numbers etc.) are masked to the last 4 digits.
// - Amounts are stored in pence: negative = money out, positive = money in.
import { parseCsv } from "./csv.js";

const norm = (s) => String(s ?? "").trim().toLowerCase().replace(/\s+/g, " ");

const COLS = {
  id: ["transaction id", "transaction reference", "reference number", "id"],
  date: ["transaction date", "date", "purchase date", "date of transaction", "posted date", "posting date", "completed date", "created"],
  description: ["description", "transaction description", "name", "merchant", "merchant name", "details", "payee", "narrative", "store", "counterparty"],
  amount: ["amount", "amount (gbp)", "amount gbp", "billing amount", "value", "transaction amount", "amount (£)", "total"],
  debit: ["debit", "debit amount", "money out", "paid out", "out", "withdrawals", "debits"],
  credit: ["credit", "credit amount", "money in", "paid in", "in", "deposits", "credits"],
  category: ["category", "spending category"],
  type: ["type", "transaction type"],
};

function findCol(headers, names) {
  for (const n of names) {
    const i = headers.indexOf(n);
    if (i !== -1) return i;
  }
  return -1;
}

function mapHeaders(headerRow) {
  const h = headerRow.map(norm);
  const m = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, findCol(h, names)]));
  // Monzo: "Name" is the merchant, "Description" is the raw bank text. Prefer Name.
  if (h.includes("emoji") && h.includes("name")) m.description = h.indexOf("name");
  return { h, m };
}

function headerRowIndex(rows) {
  for (let i = 0; i < Math.min(rows.length, 15); i++) {
    const { m } = mapHeaders(rows[i]);
    if (m.date !== -1 && (m.amount !== -1 || m.debit !== -1 || m.credit !== -1)) return i;
  }
  return -1;
}

export function detectSource(h) {
  if (h.includes("transaction id") && (h.includes("emoji") || h.includes("local amount"))) return "monzo";
  if (h.includes("transaction description") && h.includes("sort code")) return "lloyds";
  if (h.some((c) => c.includes("klarna"))) return "klarna";
  return null;
}

const MONTHS = { jan: 1, feb: 2, mar: 3, apr: 4, may: 5, jun: 6, jul: 7, aug: 8, sep: 9, sept: 9, oct: 10, nov: 11, dec: 12 };

/** UK-style dates. Returns "YYYY-MM-DD" or null. */
export function parseDate(raw) {
  const s = String(raw ?? "").trim();
  let y, mo, d, m;
  if ((m = s.match(/^(\d{4})-(\d{1,2})-(\d{1,2})/))) [y, mo, d] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2,4})/))) [d, mo, y] = [+m[1], +m[2], +m[3]];
  else if ((m = s.match(/^(\d{1,2})[ .-]?([A-Za-z]{3})[A-Za-z]*[ .,-]*(\d{2,4})/))) [d, mo, y] = [+m[1], MONTHS[m[2].toLowerCase()], +m[3]];
  else return null;
  if (y < 100) y += 2000;
  if (!mo || mo < 1 || mo > 12 || d < 1 || d > 31) return null;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  if (dt.getUTCDate() !== d) return null;
  return dt.toISOString().slice(0, 10);
}

/** "£1,234.56", "-12.30", "(12.30)", "12.30 DR" -> pence (integer), or null if blank. */
export function parseAmount(raw) {
  let s = String(raw ?? "").trim();
  if (s === "") return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) { neg = true; s = s.slice(1, -1); }
  if (/\bDR$/i.test(s)) { neg = true; s = s.replace(/\s*DR$/i, ""); }
  s = s.replace(/\s*CR$/i, "");
  s = s.replace(/[£$€,\s]/g, "");
  if (s.startsWith("-")) { neg = !neg; s = s.slice(1); }
  else if (s.startsWith("+")) s = s.slice(1);
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return NaN;
  const [whole, frac = ""] = s.split(".");
  const pence = Number(whole) * 100 + Number(frac.padEnd(2, "0"));
  return neg ? -pence : pence;
}

/** Hide card/account numbers and sort codes inside free text. */
export function maskSensitive(text) {
  return String(text ?? "")
    .replace(/\b\d{2}-\d{2}-(\d{2})\b/g, "**-**-$1")
    .replace(/\b(?:\d[ -]?){7,18}\d\b/g, (match) => {
      const digits = match.replace(/\D/g, "");
      return "****" + digits.slice(-4);
    })
    .replace(/\s+/g, " ")
    .trim();
}

const normDesc = (s) => norm(s).replace(/[^a-z0-9 ]/g, "");

function isFlexRow(type, category, description) {
  return /\bflex\b/i.test(type) || /\bflex\b/i.test(category) || /\bmonzo flex\b/i.test(description);
}

/**
 * Read a statement file.
 * @param {string} text  CSV file contents
 * @param {string} accountId  which account the file is from
 * @param {object} opts  { flipSign?: boolean } force-reverse amounts (for card statements that list purchases as positive)
 * @returns {{ source, transactions, skipped, suggestedFlip, flexCount, error? }}
 */
export function readStatement(text, accountId, accounts, opts = {}) {
  const rows = parseCsv(text);
  const hi = headerRowIndex(rows);
  if (hi === -1) {
    return { error: "I couldn't find the date and amount columns in this file. Is it a CSV statement export?" };
  }
  const { h, m } = mapHeaders(rows[hi]);
  if (m.description === -1) m.description = findCol(h, ["reference", "notes"]);
  const source = detectSource(h);
  const altCols = ["description", "transaction description", "notes and #tags", "notes", "reference", "details", "merchant"]
    .map((n) => h.indexOf(n)).filter((i) => i !== -1 && i !== m.description);
  const account = accounts.find((a) => a.id === accountId);
  const singleAmount = m.amount !== -1;
  const balCol = account?.kind === "bank" ? h.findIndex((c) => c === "balance" || c === "running balance" || c === "balance (£)") : -1;

  const parsed = [];
  const skipped = [];
  for (let r = hi + 1; r < rows.length; r++) {
    const row = rows[r];
    const get = (k) => (m[k] === -1 ? "" : (row[m[k]] ?? "").trim());
    const date = parseDate(get("date"));
    let pence;
    if (singleAmount) pence = parseAmount(get("amount"));
    else {
      const out = parseAmount(get("debit"));
      const inn = parseAmount(get("credit"));
      if (Number.isNaN(out) || Number.isNaN(inn)) pence = NaN;
      else pence = (inn ? Math.abs(inn) : 0) - (out ? Math.abs(out) : 0);
      if (out === null && inn === null) pence = null;
    }
    if (!date || pence === null || Number.isNaN(pence) || pence === 0) {
      skipped.push(r + 1);
      continue;
    }
    const type = get("type");
    const category = get("category");
    // Use the merchant name; if it's empty, fall back to the bank's own text.
    let text = get("description");
    for (const idx of altCols) if (!text) text = (row[idx] ?? "").trim();
    const description = maskSensitive(text) || (type ? type : "(no description)");
    let acct = accountId;
    // Purchases paid with Monzo Flex belong to Flex. (Money Monzo puts back
    // into the main account when you "flex" something stays there and is
    // treated as an internal move.)
    if (source === "monzo" && accountId === "monzo" && pence < 0 && isFlexRow(type, category, description)) acct = "monzo-flex";
    const balRaw = balCol === -1 ? "" : (row[balCol] ?? "").trim();
    const bal = balRaw ? parseAmount(balRaw) : null;
    parsed.push({ date, pence, description, bankCategory: category, type, sourceId: get("id"), accountId: acct, bal: Number.isFinite(bal) ? bal : null });
  }

  // Card statements often show purchases as positive numbers. If most rows on
  // a credit account are positive, they're almost certainly purchases.
  let suggestedFlip = false;
  if (account?.kind === "credit" && singleAmount && source !== "monzo") {
    const pos = parsed.filter((t) => t.pence > 0).length;
    suggestedFlip = pos > parsed.length / 2;
  }
  const flip = opts.flipSign ?? suggestedFlip;

  // Stable keys so importing the same (or an overlapping) file twice never
  // creates duplicates, while genuinely identical same-day purchases are kept.
  const seen = new Map();
  const transactions = parsed.map((t) => {
    const pence = flip ? -t.pence : t.pence;
    let key;
    if (t.sourceId) key = `${t.accountId}|id|${t.sourceId}`;
    else {
      const base = `${t.accountId}|${t.date}|${pence}|${normDesc(t.description)}`;
      const n = (seen.get(base) ?? 0) + 1;
      seen.set(base, n);
      key = `${base}|${n}`;
    }
    return {
      key, accountId: t.accountId, date: t.date, pence, description: t.description,
      bankCategory: t.bankCategory || "", type: t.type || "",
    };
  });

  // The account balance after the newest payment (bank files that show it).
  let balance = null, balanceDate = null;
  const withBal = parsed.filter((t) => t.bal !== null);
  if (withBal.length) {
    const newestFirst = withBal[0].date >= withBal.at(-1).date;
    const ordered = newestFirst ? withBal : [...withBal].reverse();
    balance = ordered[0].bal; balanceDate = ordered[0].date;
  }

  return {
    source, transactions, skipped, suggestedFlip, flipped: flip, balance, balanceDate, statementDate: balanceDate,
    flexCount: transactions.filter((t) => t.accountId === "monzo-flex" && accountId === "monzo").length,
  };
}

/** Merge new transactions into the existing list. Returns counts. */
export function mergeTransactions(existing, incoming, importedAt = new Date().toISOString(), importId = undefined) {
  const keys = new Set(existing.map((t) => t.key));
  let added = 0;
  for (const t of incoming) {
    if (keys.has(t.key)) continue;
    keys.add(t.key);
    existing.push({ ...t, importedAt, ...(importId ? { importId } : {}) });
    added++;
  }
  existing.sort((a, b) => (a.date < b.date ? 1 : a.date > b.date ? -1 : 0));
  return { added, duplicates: incoming.length - added };
}

// ---- PDF statements (credit cards, e.g. Capital One) ----------------------

const MON = "(jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*";
const DATE_RE = new RegExp(`^(\\d{1,2}[ ./-]?${MON}(?:[ ./-]?\\d{2,4})?|\\d{1,2}[/.-]\\d{1,2}(?:[/.-]\\d{2,4})?)\\b`, "i");
const AMOUNT_AT_END = /(-|−)?\s?£?\s?(\d{1,3}(?:,\d{3})*|\d+)\.(\d{2})\s*(CR|DR|-)?$/i;
const NOT_A_TRANSACTION = /balance|minimum payment|credit limit|available|interest rate|apr\b|previous|total|statement|payment due|amount due|credit available|summary|page \d/i;
const BALANCE_RE = /(new|statement|closing|current|outstanding|your)\s+balance\b[^0-9£-]*(-|−)?\s?£?\s?((?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})\s*(CR)?/i;

const DUE_RE = /(payment due|due date|pay by|due by|please pay by)/i;
const MIN_RE = /minimum (?:payment|amount)[^0-9£]*£?\s?((?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2})/i;

/** Payment due date and minimum payment from a card statement, if shown. */
export function findDue(lines) {
  let dueDate = null, minPayment = null;
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (!dueDate && DUE_RE.test(l)) {
      const d = fullDates([l])[0] || fullDates([lines[i + 1] || ""])[0];
      if (d) dueDate = d;
    }
    const m = minPayment === null && l.match(MIN_RE);
    if (m) minPayment = parseAmount(m[1]);
  }
  return { dueDate, minPayment };
}

function fullDates(lines) {
  const out = [];
  const re = new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?[ ./-]?${MON}[ ,./-]*(\\d{4})\\b|\\b(\\d{1,2})/(\\d{1,2})/(\\d{4})\\b`, "gi");
  for (const l of lines) for (const m of l.matchAll(re)) {
    const iso = parseDate(m[0].replace(/(st|nd|rd|th)\b/i, ""));
    if (iso) out.push(iso);
  }
  return out.sort();
}

/**
 * Read transactions from the text lines of a credit card PDF statement.
 * Purchases become money out; lines marked CR (or minus) are payments/refunds.
 * Also returns the statement balance when it can find one.
 */
export function readPdfStatement(lines, accountId, accounts) {
  const account = accounts.find((a) => a.id === accountId);
  if (account?.kind === "bank") return readBankPdf(lines, accountId);
  const due = findDue(lines);
  const dates = fullDates(lines.filter((l) => !DUE_RE.test(l)));
  const statementDate = dates.at(-1) || new Date().toISOString().slice(0, 10);
  const [sy, sm] = statementDate.split("-").map(Number);

  const withYear = (raw) => {
    let iso = parseDate(raw);
    if (iso) return iso;
    // "12 Nov" or "12/11": take the year from the statement date.
    const m1 = raw.match(new RegExp(`^(\\d{1,2})[ ./-]?${MON}`, "i"));
    const m2 = raw.match(/^(\d{1,2})[/.-](\d{1,2})$/);
    let d, mo;
    if (m1) { d = +m1[1]; mo = MONTHS[m1[2].toLowerCase().slice(0, 3)] || MONTHS[m1[2].toLowerCase()]; }
    else if (m2) { d = +m2[1]; mo = +m2[2]; }
    else return null;
    const y = mo > sm ? sy - 1 : sy;
    return parseDate(`${String(d).padStart(2, "0")}/${String(mo).padStart(2, "0")}/${y}`);
  };

  let balance = null;
  const parsed = [];
  for (const raw of lines) {
    const line = raw.trim();
    const b = line.match(BALANCE_RE);
    if (b && balance === null) {
      const p = parseAmount(b[3]);
      balance = b[2] || b[4] ? -p : p; // amount owed, positive
    }
    const dm = line.match(DATE_RE);
    if (!dm) continue;
    const am = line.match(AMOUNT_AT_END);
    if (!am) continue;
    let rest = line.slice(dm[0].length).trim();
    // Some statements show two dates (transaction + posted): skip the second.
    const dm2 = rest.match(DATE_RE);
    if (dm2) rest = rest.slice(dm2[0].length).trim();
    const desc = rest.slice(0, rest.length - am[0].length).replace(/\s{2,}/g, " ").trim();
    if (!desc || NOT_A_TRANSACTION.test(desc)) continue;
    const date = withYear(dm[1]);
    if (!date) continue;
    const pence = Number(am[2].replace(/,/g, "")) * 100 + Number(am[3]);
    const isCredit = Boolean(am[1]) || /^(CR|-)$/i.test(am[4] || "");
    parsed.push({ date, pence: isCredit ? pence : -pence, description: maskSensitive(desc) });
  }

  const seen = new Map();
  const transactions = parsed.map((t) => {
    const base = `${accountId}|${t.date}|${t.pence}|${normDesc(t.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { key: `${base}|${n}`, accountId, date: t.date, pence: t.pence, description: t.description, bankCategory: "", type: "" };
  });
  return {
    source: "pdf", transactions, skipped: [], suggestedFlip: false, flipped: false, flexCount: 0,
    balance, statementDate, dueDate: due.dueDate, minPayment: due.minPayment,
  };
}

// ---- bank account PDFs (e.g. Lloyds) --------------------------------------
// Bank statements list each payment with the running balance after it. Whether
// money went in or out is worked out from how the balance changed, which is
// more reliable than guessing which column a number sat in.

const MONEY = "(-?(?:\\d{1,3}(?:,\\d{3})*|\\d+)\\.\\d{2})";
const TWO_AMOUNTS_AT_END = new RegExp(`${MONEY}\\s+${MONEY}\\s*(CR|DR|OD)?$`, "i");
const ONE_AMOUNT_AT_END = new RegExp(`${MONEY}\\s*(CR|DR|OD)?$`, "i");
const OPENING = /(balance brought forward|opening balance|brought forward|previous balance|balance on|start balance)/i;
const IN_CODES = /\b(FPI|BGC|DEP|CR|BACS CREDIT|PAYMENT RECEIVED|TRANSFER FROM|INTEREST PAID)\b/i;
const OUT_CODES = /\b(FPO|DEB|DD|SO|CPT|TFR|BP|CHQ|FEE|PAY|DIRECT DEBIT|STANDING ORDER|CARD PAYMENT)\b/i;

const money = (str) => Math.round(parseFloat(str.replace(/,/g, "")) * 100);

// Lloyds PDFs carry a hidden, screen-reader version of each row, like:
// "Date 01 Nov 26. Description TESCO STORES. Type DEB. Money In (£) blank.
//  Money Out (£) 45.60. Balance (£) 1,154.40."
const LABELLED_ROW = /Date\s*:?\s*(\d{1,2}[ ./-]?[A-Za-z]{3,9}[ ./-]?\d{2,4}|\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})\.?\s+Description\s*:?\s*(.+?)\.?\s+Type\s*:?\s*([A-Za-z]{0,6})\.?\s+Money\s*In\s*\(£\)\s*:?\s*(blank|-?[\d,]+\.\d{2})\.?\s+Money\s*Out\s*\(£\)\s*:?\s*(blank|-?[\d,]+\.\d{2})\.?\s+Balance\s*\(£\)\s*:?\s*(blank|-?[\d,]+\.\d{2})/gi;

function readLabelledRows(lines) {
  const text = lines.join(" ").replace(/\s+/g, " ");
  const out = [];
  for (const m of text.matchAll(LABELLED_ROW)) {
    const date = parseDate(m[1]);
    if (!date) continue;
    const inn = /blank/i.test(m[4]) ? 0 : money(m[4]);
    const outp = /blank/i.test(m[5]) ? 0 : money(m[5]);
    const pence = Math.abs(inn) - Math.abs(outp);
    if (!pence) continue;
    out.push({ date, pence, description: maskSensitive(m[2].trim()), type: m[3] || "" });
  }
  return out;
}

// Lloyds (2026 layout): each row is preceded by a hidden label naming the
// columns that have a value, and a marker for the empty one, e.g.
//   "Date  Description  Type  Money Out (£)  Balance (£)"
//   "Money In (£)blank."
//   "05 Nov 26.  TESCO STORES.  DEB.  45.60.  1,154.40."
const VALUE_LINE = /^(\d{1,2}\s+[A-Za-z]{3,9}\s+\d{2,4})\.\s+(.+)$/;
const MONEY_SEG = /^-?£?(?:\d{1,3}(?:,\d{3})*|\d+)\.\d{2}$/;

function readLloydsRows(lines) {
  const out = [];
  let dir = null;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim();
    const blank = line.match(/Money\s*(In|Out)\s*\(£\)\s*blank/i);
    if (blank) { dir = blank[1].toLowerCase() === "in" ? "out" : "in"; continue; }
    if (/^Date\.?\s+Description/i.test(line)) {
      const hasIn = /Money\s*In/i.test(line), hasOut = /Money\s*Out/i.test(line);
      if (hasIn !== hasOut) dir = hasOut ? "out" : "in";
      continue;
    }
    const m = line.match(VALUE_LINE);
    if (!m) continue;
    let rest = m[2];
    // Amounts sometimes wrap onto the next line.
    while (i + 1 < lines.length && /^-?£?[\d,]+\.\d{2}\.?$/.test(lines[i + 1].trim())) rest += "  " + lines[++i].trim();
    const segs = rest.replace(/\.\s*$/, "").split(/\.\s+/).map((x) => x.trim()).filter(Boolean);
    const money = [];
    while (segs.length && MONEY_SEG.test(segs.at(-1))) money.unshift(segs.pop());
    if (!money.length) continue;
    const type = segs.length > 1 && /^[A-Z]{2,4}$/.test(segs.at(-1)) ? segs.pop() : "";
    const desc = segs.join(". ");
    const date = parseDate(m[1]);
    if (!date || !desc) continue;
    const amt = Math.abs(Math.round(parseFloat(money[0].replace(/[£,]/g, "")) * 100));
    const balance = money.length > 1 ? Math.round(parseFloat(money[1].replace(/[£,]/g, "")) * 100) : null;
    out.push({ date, amt, balance, dir, description: maskSensitive(desc), type });
    dir = null;
  }
  if (!out.length) return [];
  // Anything without a direction: use the change in balance, then the type.
  let prev = null;
  return out.map((t) => {
    let sign = t.dir === "in" ? 1 : t.dir === "out" ? -1 : 0;
    if (!sign && prev !== null && t.balance !== null) {
      if (Math.abs(prev - t.amt - t.balance) <= 1) sign = -1;
      else if (Math.abs(prev + t.amt - t.balance) <= 1) sign = 1;
    }
    if (!sign) sign = IN_CODES.test(t.type) ? 1 : -1;
    if (t.balance !== null) prev = t.balance;
    return { date: t.date, pence: sign * t.amt, description: t.description, type: t.type, balance: t.balance };
  });
}

export function readBankPdf(lines, accountId) {
  const lloyds = readLloydsRows(lines);
  if (lloyds.length) return finishPdf(lloyds, accountId, fullDates(lines).at(-1));
  const labelled = readLabelledRows(lines);
  if (labelled.length) return finishPdf(labelled, accountId, fullDates(lines).at(-1));
  const dates = fullDates(lines);
  const statementDate = dates.at(-1) || new Date().toISOString().slice(0, 10);
  const [sy, sm] = statementDate.split("-").map(Number);
  const withYear = (raw) => {
    const iso = parseDate(raw);
    if (iso) return iso;
    const m1 = raw.match(new RegExp(`^(\\d{1,2})[ ./-]?${MON}`, "i"));
    if (!m1) return null;
    const mo = MONTHS[m1[2].toLowerCase().slice(0, 3)];
    const y = mo > sm ? sy - 1 : sy;
    return parseDate(`${String(+m1[1]).padStart(2, "0")}/${String(mo).padStart(2, "0")}/${y}`);
  };
  const signedBalance = (amt, flag) => (/^(DR|OD)$/i.test(flag || "") ? -Math.abs(amt) : amt);

  let prev = null;
  let lastDate = null;
  const parsed = [];
  for (const raw of lines) {
    const line = raw.trim();
    if (OPENING.test(line)) {
      const m = line.match(ONE_AMOUNT_AT_END);
      if (m) prev = signedBalance(money(m[1]), m[2]);
      continue;
    }
    const dm = line.match(DATE_RE);
    let rest = line;
    let date = lastDate;
    if (dm) { date = withYear(dm[1]); rest = line.slice(dm[0].length).trim(); }
    if (!date) continue;
    const two = rest.match(TWO_AMOUNTS_AT_END);
    const one = two ? null : rest.match(ONE_AMOUNT_AT_END);
    if (!two && !one) continue;
    const amt = Math.abs(money((two || one)[1]));
    const desc = rest.slice(0, rest.length - (two || one)[0].length).replace(/\s{2,}/g, " ").trim();
    if (!desc || NOT_A_TRANSACTION.test(desc) || amt === 0) continue;
    lastDate = date;
    let sign = 0;
    let bal = null;
    if (two) {
      bal = signedBalance(money(two[2]), two[3]);
      if (prev !== null) {
        if (Math.abs(prev - amt - bal) <= 1) sign = -1;
        else if (Math.abs(prev + amt - bal) <= 1) sign = 1;
      }
    }
    if (!sign) sign = IN_CODES.test(desc) ? 1 : OUT_CODES.test(desc) ? -1 : -1;
    if (bal !== null) prev = bal;
    else if (prev !== null) prev += sign * amt;
    parsed.push({ date, balance: bal, pence: sign * amt, description: maskSensitive(desc.replace(/^(FPI|FPO|DEB|DD|SO|CPT|TFR|BGC|BP|CHQ|PAY)\s+/, "").replace(/\s+(FPI|FPO|DEB|DD|SO|CPT|TFR|BGC|BP|CHQ|PAY)$/, "")), type: (desc.match(/\b(FPI|FPO|DEB|DD|SO|CPT|TFR|BGC|BP|CHQ|PAY)\b/) || [""])[0] });
  }

  return finishPdf(parsed, accountId, statementDate);
}

function finishPdf(parsed, accountId, statementDate) {
  const seen = new Map();
  const transactions = parsed.map((t) => {
    const base = `${accountId}|${t.date}|${t.pence}|${normDesc(t.description)}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return { key: `${base}|${n}`, accountId, date: t.date, pence: t.pence, description: t.description, bankCategory: "", type: t.type };
  });
  // Bank statements: the balance after the last payment is the account balance.
  const last = [...parsed].reverse().find((t) => typeof t.balance === "number" && Number.isFinite(t.balance));
  return { source: "pdf", transactions, skipped: [], suggestedFlip: false, flipped: false, flexCount: 0,
    balance: last ? last.balance : null, balanceDate: last ? last.date : null,
    statementDate: last ? last.date : statementDate || new Date().toISOString().slice(0, 10) };
}

/**
 * The layout of a file with everything personal hidden: letters become "x",
 * digits "9", except common statement words. Safe to screenshot and share.
 */
export function layoutPreview(lines, max = 40) {
  const KEEP = /\b(date|description|type|money|in|out|balance|paid|amount|debit|credit|blank|brought|forward|statement|total|deb|dd|so|fpi|fpo|bgc|tfr|cpt|bp|chq|pay|jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)\b/gi;
  return lines.slice(0, max).map((l) => {
    const keep = [];
    const marked = l.replace(KEEP, (w) => { keep.push(w); return String.fromCharCode(0xe000 + keep.length - 1); });
    return marked.replace(/[A-Za-z]/g, "x").replace(/\d/g, "9").replace(/[\ue000-\ue7ff]/g, (c) => keep[c.charCodeAt(0) - 0xe000]);
  });
}
