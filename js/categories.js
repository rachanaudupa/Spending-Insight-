// Sorting transactions into categories, using simple rules that run on the
// phone. Your own corrections become rules that win over the built-in ones.

export const CATEGORIES = [
  "Groceries", "Eating out", "Takeaways & delivery", "Coffee & snacks", "Transport", "Car & fuel",
  "Shopping", "Clothes & beauty", "Bills & utilities", "Phone & internet", "Rent & housing",
  "Subscriptions", "Entertainment", "Health & fitness", "Travel & holidays", "Gifts & charity",
  "Wedding", "Education loan", "Loan repayments", "Sent to India", "Cash", "Fees & interest", "Other",
];

export const CATEGORY_ICON = {
  "Groceries": "🛒", "Eating out": "🍽️", "Takeaways & delivery": "🥡", "Coffee & snacks": "☕", "Transport": "🚇",
  "Car & fuel": "⛽", "Shopping": "🛍️", "Clothes & beauty": "👗", "Bills & utilities": "💡", "Phone & internet": "📱",
  "Rent & housing": "🏠", "Subscriptions": "🔁", "Entertainment": "🎬", "Health & fitness": "💪", "Travel & holidays": "✈️",
  "Gifts & charity": "🎁", "Wedding": "💍", "Education loan": "🎓", "Loan repayments": "🏦", "Sent to India": "🇮🇳", "Cash": "💷",
  "Fees & interest": "⚠️", "Other": "•",
};

// Money transfer services. What a transfer is for (wedding, loan...) can't be
// told from the provider, so these are sorted one by one, never by "same shop" rules.
export const REMITTANCE = /\bwise\b|transferwise|remitly|western union|worldremit|xoom|instarem|lycamoney|ria money|moneygram|azimo|taptap send|sendwave|paysend|skrill|\bicici\b|\bsbi\b|state bank of india|hdfc|axis bank|kotak|money2india|\binr\b/i;

// Built-in rules: first match wins. Words are matched against the description.
const RULES = [
  ["Sent to India", REMITTANCE],
  ["Education loan", /education loan|student loan|credila|avanse|hdfc credila|auxilo|incred|prodigy finance|mpower|leap finance/i],
  ["Wedding", /\bwedding|bridal|bride|florist|venue hire|photograph/i],
  ["Takeaways & delivery", /deliveroo|uber ?eats|just ?eat|domino|papa john|pizza hut|kfc|mcdonald|burger king|five guys|nando/i],
  ["Coffee & snacks", /costa|starbucks|pret|caffe nero|greggs|coffee|cafe\b|bakery|black sheep/i],
  ["Groceries", /tesco|sainsbury|asda|morrisons|waitrose|aldi|lidl|co-?op|iceland|m&s food|marks.*spencer.*food|ocado|farmfoods|spar\b|whole ?foods|grocer/i],
  ["Subscriptions", /netflix|spotify|disney|prime video|amazon prime|apple\.com\/bill|icloud|youtube premium|audible|now ?tv|chatgpt|openai|patreon|xbox|playstation|deezer|paramount|britbox/i],
  ["Phone & internet", /phone loan|phone plan|handset|mobile finance|\bee\b|vodafone|\bo2\b|three\.co|giffgaff|virgin media|\bbt\b|sky\b|talktalk|plusnet|hyperoptic|lebara|smarty|id mobile|voxi/i],
  ["Loan repayments", /\bloan\b|zopa|novuna|lendable|ratesetter|creation finance|v12 finance|hitachi capital|paypal credit|tesco bank loan|santander loan|klarna financing/i],
  ["Bills & utilities", /british gas|octopus|edf|e\.on|eon next|ovo|scottish power|thames water|\bwater\b|council tax|tv licen|insurance|aviva|admiral|direct line/i],
  ["Rent & housing", /zedia|\bbric\b|\brent\b|letting|estate agent|mortgage|landlord|openrent/i],
  ["Transport", /\btfl\b|transport for london|trainline|lner|gwr|avanti|national rail|uber(?! ?eats)|bolt\b|addison lee|\bbus\b|citymapper|lime\b|santander cycles|parking|ringgo|paybyphone/i],
  ["Car & fuel", /\bshell\b|\bbp\b|esso|texaco|petrol|fuel|halfords|kwik fit|dvla|\bmot\b/i],
  ["Travel & holidays", /airbnb|booking\.com|hotel|easyjet|ryanair|british airways|jet2|wizz|expedia|hostel|premier inn|travelodge/i],
  ["Clothes & beauty", /zara|h&m|primark|asos|next\b|uniqlo|boots|superdrug|sephora|lush|shein|river island|new look|tk ?maxx|selfridges|john lewis|\bhair|salon|\bnails|barber/i],
  ["Health & fitness", /gym|puregym|the gym|david lloyd|fitness|pharmacy|dentist|optician|specsavers|nhs|physio|yoga/i],
  ["Entertainment", /cinema|odeon|vue\b|cineworld|ticketmaster|eventbrite|theatre|steam|nintendo|bowling|museum|\bpub\b|\bbar\b|\bclub\b/i],
  ["Eating out", /restaurant|dishoom|wagamama|pizza express|zizzi|bella italia|franco manca|honest burger|wetherspoon|grill|kitchen|dining|bistro|sushi|curry|thai/i],
  ["Shopping", /amazon|amzn|ebay|argos|currys|ikea|apple store|etsy|temu|wilko|b&m|home bargains|the range|dunelm|robert dyas|tk maxx|waterstones|whsmith/i],
  ["Gifts & charity", /\bgift|moonpig|funky pigeon|charity|donat|justgiving|gofundme|oxfam|red cross/i],
  ["Cash", /\batm\b|cash withdrawal|cashpoint|link atm/i],
  ["Fees & interest", /\binterest\b|late fee|overdraft|\bcharge\b|\bfee\b/i],
];

// Monzo (and some cards) already supply a category. Map theirs to ours.
const BANK_CATEGORY_MAP = {
  groceries: "Groceries", "eating out": "Eating out", transport: "Transport", shopping: "Shopping",
  bills: "Bills & utilities", entertainment: "Entertainment", holidays: "Travel & holidays", travel: "Travel & holidays",
  "personal care": "Clothes & beauty", gifts: "Gifts & charity", charity: "Gifts & charity", cash: "Cash",
  "general": "Other", expenses: "Other", family: "Other", finances: "Fees & interest",
};

// Money sent to India: about £400 is the education loan, about £500 the wedding
// (what you told me). Anything else is left for you to sort.
export function remittanceCategory(t) {
  const amt = -t.pence;
  if (amt >= 36000 && amt <= 44000) return "Education loan";
  if (amt >= 45000 && amt <= 55000) return "Wedding";
  return "Sent to India";
}

/** A stable "merchant" key: the description without numbers, refs and noise. */
export function merchantKey(description) {
  return String(description).toLowerCase()
    .replace(/\*+\d*/g, " ")
    .replace(/\b(cd|card|ref|pos|contactless|visa|debit|purchase|payment to|payment)\b/g, " ")
    .replace(/[0-9]+/g, " ")
    .replace(/[^a-z& ]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .split(" ").slice(0, 3).join(" ");
}

/**
 * Category for one transaction.
 * userRules: { [merchantKey]: category } learned from your corrections.
 */
export function categorise(t, userRules = {}) {
  if (t.categoryByUser) return t.categoryByUser;
  const key = merchantKey(t.description);
  if (key && userRules[key]) return userRules[key];
  if (REMITTANCE.test(t.description)) return remittanceCategory(t);
  for (const [cat, re] of RULES) if (re.test(t.description)) return cat;
  const mapped = BANK_CATEGORY_MAP[String(t.bankCategory || "").toLowerCase()];
  if (mapped) return mapped;
  return "Other";
}

export function categoriseAll(transactions, userRules = {}) {
  for (const t of transactions) t.category = categorise(t, userRules);
  return transactions;
}

/** Remember a correction: this transaction, and others from the same place. */
export function learnCategory(t, category, userRules) {
  t.categoryByUser = category;
  if (REMITTANCE.test(t.description)) return; // each transfer can be for something different
  const key = merchantKey(t.description);
  if (key) userRules[key] = category;
}
