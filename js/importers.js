// Turns a bank/card statement (CSV file) into clean transactions.
//
// - Recognises Monzo and Lloyds exports exactly, and reads other layouts
//   (Capital One, Klarna, anything similar) by recognising common column names.
// - Never keeps account numbers, sort codes or balances. Long numbers inside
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
  else if ((m = s.match(/^(\d{1,2})[ -]([A-Za-z]{3,4})[a-z]*[ -,]*(\d{2,4})/))) [d, mo, y] = [+m[1], MONTHS[m[2].toLowerCase()], +m[3]];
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
  const account = accounts.find((a) => a.id === accountId);
  const singleAmount = m.amount !== -1;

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
    const description = maskSensitive(get("description")) || "(no description)";
    let acct = accountId;
    if (source === "monzo" && accountId === "monzo" && isFlexRow(type, category, description)) acct = "monzo-flex";
    parsed.push({ date, pence, description, bankCategory: category, type, sourceId: get("id"), accountId: acct });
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

  return {
    source, transactions, skipped, suggestedFlip, flipped: flip,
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
