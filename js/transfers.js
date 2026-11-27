// Works out which transactions are just money moving between your own
// accounts, so they aren't counted as spending or income.
//
// Each transaction gets a `kind`:
//   "spend"     money out that really was spent
//   "income"    money in from outside (salary, refunds on a bank account...)
//   "refund"    money back onto a credit card that isn't a repayment
//   "transfer"  between two of your own accounts (both sides found), or Monzo pots
//   "repayment" paying off a credit card / Klarna / Flex from a bank account
// `kindByUser` (if set) always wins.

const OWN_PROVIDERS = {
  monzo: /\bmonzo\b/i,
  lloyds: /\blloyds\b/i,
  "capital-one": /\bcapital ?one\b|\bcap ?one\b/i,
  klarna: /\bklarna\b/i,
  "monzo-flex": /\bmonzo flex\b|\bflex (re)?payment\b/i,
};
const TRANSFER_WORDS = /\b(transfer|tfr|trf|to a\/?c|from a\/?c|faster payment|fps|bank credit|standing order|payment received|payment thank you|direct debit|dd|repayment|top ?up|pot)\b/i;
const POT = /\bpot\b/i;

const dayNum = (iso) => Date.parse(iso + "T00:00:00Z") / 86_400_000;

function providerIn(description) {
  return Object.keys(OWN_PROVIDERS).filter((id) => OWN_PROVIDERS[id].test(description));
}

export function classifyAll(transactions, accounts) {
  const kindOf = Object.fromEntries(accounts.map((a) => [a.id, a.kind]));
  for (const t of transactions) {
    delete t.pairKey;
    delete t.repaysAccount;
    t.kind = t.pence < 0 ? "spend" : kindOf[t.accountId] === "credit" ? "refund" : "income";
  }

  // 1. Monzo pots: always internal.
  for (const t of transactions) {
    if (t.accountId === "monzo" && (/pot transfer/i.test(t.type) || (POT.test(t.description) && TRANSFER_WORDS.test(t.type + " " + t.description)))) {
      t.kind = "transfer";
    }
  }

  // 2. Matching pairs: same amount, opposite direction, different own
  //    accounts, within 4 days, and at least one side looks like a transfer.
  const outs = transactions.filter((t) => t.pence < 0 && t.kind !== "transfer");
  const ins = transactions.filter((t) => t.pence > 0 && t.kind !== "transfer");
  const used = new Set();
  for (const o of outs) {
    let best = null;
    for (const i of ins) {
      if (used.has(i) || i.accountId === o.accountId || i.pence !== -o.pence) continue;
      const gap = Math.abs(dayNum(i.date) - dayNum(o.date));
      if (gap > 4) continue;
      const looksInternal =
        TRANSFER_WORDS.test(o.description + " " + o.type) || TRANSFER_WORDS.test(i.description + " " + i.type) ||
        providerIn(o.description).includes(i.accountId) || providerIn(i.description).includes(o.accountId) ||
        kindOf[i.accountId] === "credit";
      if (!looksInternal) continue;
      if (!best || gap < best.gap) best = { i, gap };
    }
    if (best) {
      used.add(best.i);
      const pairKey = `${o.key}<>${best.i.key}`;
      const isRepayment = kindOf[best.i.accountId] === "credit";
      o.kind = best.i.kind = isRepayment ? "repayment" : "transfer";
      o.pairKey = best.i.pairKey = pairKey;
      if (isRepayment) o.repaysAccount = best.i.accountId;
    }
  }

  // 3. One-sided repayments: a bank payment to Capital One / Klarna / Flex
  //    whose other side hasn't been imported (yet).
  for (const t of transactions) {
    if (t.kind !== "spend" || kindOf[t.accountId] !== "bank") continue;
    const target = providerIn(t.description).find((id) => kindOf[id] === "credit");
    if (!target) continue;
    // Klarna is also a shop checkout name ("KLARNA*ASOS"): that's still paying
    // off Klarna, so it counts as a repayment too.
    t.kind = "repayment";
    t.repaysAccount = target;
  }
  // One-sided moves between your own bank accounts (e.g. Lloyds -> Monzo)
  // when only one of the two statements mentions it clearly.
  for (const t of transactions) {
    if ((t.kind !== "spend" && t.kind !== "income") || kindOf[t.accountId] !== "bank") continue;
    const other = providerIn(t.description).find((id) => id !== t.accountId && kindOf[id] === "bank");
    if (other) t.kind = "transfer";
  }
  // ...and payments received on a credit account.
  for (const t of transactions) {
    if (t.kind === "refund" && TRANSFER_WORDS.test(t.description + " " + t.type)) t.kind = "repayment";
  }

  for (const t of transactions) if (t.kindByUser) t.kind = t.kindByUser;
  return transactions;
}

/**
 * Should this transaction count towards spending? Repayments only count if we
 * can't see the credit account's own purchases (otherwise it'd be counted twice).
 */
export function countsAsSpending(t, accountsWithData) {
  if (t.kind === "spend") return true;
  if (t.kind === "repayment" && t.pence < 0) return !accountsWithData.has(t.repaysAccount);
  return false;
}
