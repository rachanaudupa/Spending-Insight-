// The unlocked session. Holds the decrypted data in memory only.
import {
  createVault, openVault, encryptData, rewrapVault, validateRecord,
  wrapWithSecret, openWithSecret, DEFAULT_ITERATIONS,
} from "./crypto.js";

export const SCHEMA_VERSION = 1;

export const DEFAULT_SETTINGS = Object.freeze({
  idleLockMinutes: 5,        // lock after this long with no taps
  backgroundLockSeconds: 60, // lock if the app is in the background this long (0 = immediately)
});

export const ACCOUNTS = Object.freeze([
  { id: "monzo", name: "Monzo", kind: "bank" },
  { id: "lloyds", name: "Lloyds", kind: "bank" },
  { id: "capital-one", name: "Capital One", kind: "credit" },
  { id: "klarna", name: "Klarna", kind: "credit" },
  { id: "monzo-flex", name: "Monzo Flex", kind: "credit" },
]);

function freshData() {
  return {
    schemaVersion: SCHEMA_VERSION,
    createdAt: new Date().toISOString(),
    settings: { ...DEFAULT_SETTINGS },
    accounts: ACCOUNTS.map((a) => ({ ...a })),
    transactions: [],
    goal: defaultGoal(),
    budgets: {},
    categoryRules: {},
    loan: defaultLoan(),
    balances: {},
    emergency: { saved: 0 },
    subsKept: {},
    plans: [],
    plansDismissed: {},
    savings: { wedding: null, emergency: null },
  };
}

function defaultLoan() {
  return { name: "Education loan", balanceInr: 1_650_000, ratePct: null, inrPerGbp: null };
}

function defaultGoal() {
  return { name: "Wedding fund", target: 600_000, date: "2027-02-01", saved: 0 };
}

function migrate(data) {
  data.settings = { ...DEFAULT_SETTINGS, ...(data.settings || {}) };
  data.accounts ??= ACCOUNTS.map((a) => ({ ...a }));
  data.transactions ??= [];
  data.goal ??= defaultGoal();
  data.budgets ??= {};
  data.categoryRules ??= {};
  data.loan ??= defaultLoan();
  data.balances ??= {};
  data.loan.asOf ??= "2026-11-27"; // the ₹16.5 lakh figure was given then
  data.emergency ??= { saved: 0 };
  data.subsKept ??= {};
  data.plans ??= [];
  if (!data.savings) {
    const today = new Date().toISOString().slice(0, 10);
    data.savings = {
      wedding: data.goal?.saved ? { pence: data.goal.saved, asOf: today } : null,
      emergency: data.emergency?.saved ? { pence: data.emergency.saved, asOf: today } : null,
    };
  }
  data.plansDismissed ??= {};
  data.settings.funWeekly ??= null;
  data.schemaVersion = SCHEMA_VERSION;
  return data;
}

export class Vault {
  constructor(store, { iterations = DEFAULT_ITERATIONS } = {}) {
    this.store = store;
    this.iterations = iterations;
    this.record = null;
    this.dataKey = null;
    this.data = null;
  }

  get unlocked() { return this.dataKey !== null; }

  async exists() { return Boolean(await this.store.get()); }

  async create(password) {
    if (await this.exists()) throw new Error("A vault already exists on this device.");
    const data = freshData();
    const { record, dataKey } = await createVault(password, data, this.iterations);
    await this.store.put(record);
    Object.assign(this, { record, dataKey, data });
  }

  async unlock(password) {
    const record = await this.store.get();
    if (!record) throw new Error("No vault on this device yet.");
    const { dataKey, data } = await openVault(record, password);
    Object.assign(this, { record, dataKey, data: migrate(data) });
  }

  /** Face ID details stored next to the vault (not secret), or null. */
  async bioInfo() {
    const r = await this.store.get();
    return r?.bio ? { credId: r.bio.credId, prfSalt: r.bio.prfSalt } : null;
  }

  async unlockWithSecret(secret) {
    const record = await this.store.get();
    if (!record) throw new Error("No vault on this device yet.");
    const { dataKey, data } = await openWithSecret(record, secret);
    Object.assign(this, { record, dataKey, data: migrate(data) });
  }

  async enableBio(password, { credId, prfSalt, secret }) {
    this.#requireUnlocked();
    const wrap = await wrapWithSecret(this.record, password, secret);
    this.record = { ...this.record, bio: { credId, prfSalt, ...wrap } };
    await this.save();
  }

  async disableBio() {
    this.#requireUnlocked();
    const { bio, ...rest } = this.record;
    this.record = rest;
    await this.save();
  }

  lock() {
    this.record = null;
    this.dataKey = null;
    this.data = null;
  }

  async save() {
    this.#requireUnlocked();
    const record = { ...this.record, data: await encryptData(this.dataKey, this.data) };
    await this.store.put(record);
    this.record = record;
  }

  async updateSettings(patch) {
    this.#requireUnlocked();
    this.data.settings = { ...this.data.settings, ...patch };
    await this.save();
  }

  async changePassword(oldPw, newPw) {
    this.#requireUnlocked();
    const { record, dataKey } = await rewrapVault(this.record, oldPw, newPw, this.iterations);
    this.record = record;
    this.dataKey = dataKey;
    await this.save(); // re-encrypts data under the same data key, stores new wrapping
  }

  /** The encrypted backup: the exact stored record. Useless without the password. */
  backupJson() {
    this.#requireUnlocked();
    const { bio, ...rest } = this.record;
    return JSON.stringify({ ...rest, exportedAt: new Date().toISOString() });
  }

  /** Replace this device's vault with a backup, after proving the password opens it. */
  async restore(json, password) {
    let record;
    try { record = JSON.parse(json); } catch { throw new Error("That file isn't a Spending Insights backup."); }
    delete record.exportedAt;
    delete record.bio;
    validateRecord(record);
    const { dataKey, data } = await openVault(record, password);
    await this.store.put(record);
    Object.assign(this, { record, dataKey, data: migrate(data) });
  }

  #requireUnlocked() {
    if (!this.unlocked) throw new Error("locked");
  }
}
