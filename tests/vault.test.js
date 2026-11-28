import { test } from "node:test";
import assert from "node:assert/strict";
import { Vault } from "../js/vault.js";
import { WrongPassword, VaultFormatError, validateRecord } from "../js/crypto.js";

const PW = "correct horse battery";
const memStore = () => {
  const m = new Map();
  return {
    m,
    async get() { return m.get("current") && structuredClone(m.get("current")); },
    async put(r) { if (m.has("current")) m.set("previous", m.get("current")); m.set("current", structuredClone(r)); },
  };
};
const fast = (store) => new Vault(store, { iterations: 100_000 });

test("create, lock, unlock round trip", async () => {
  const s = memStore();
  const v = fast(s);
  await v.create(PW);
  await v.updateSettings({ idleLockMinutes: 2 });
  v.lock();
  assert.equal(v.unlocked, false);
  assert.equal(v.data, null);
  await v.unlock(PW);
  assert.equal(v.data.settings.idleLockMinutes, 2);
  assert.equal(v.data.accounts.length, 5);
});

test("wrong password rejected", async () => {
  const v = fast(memStore());
  await v.create(PW);
  v.lock();
  await assert.rejects(v.unlock("not the right one"), WrongPassword);
  assert.equal(v.unlocked, false);
});

test("short password rejected", async () => {
  await assert.rejects(fast(memStore()).create("short"));
});

test("stored record contains no readable data", async () => {
  const s = memStore();
  const v = fast(s);
  await v.create(PW);
  v.data.accounts[0].name = "SECRET-MARKER-123";
  await v.save();
  const stored = JSON.stringify([...s.m.values()]);
  assert.ok(!stored.includes("SECRET-MARKER-123"));
  assert.ok(!stored.includes("Monzo"));
  assert.ok(!stored.includes(PW));
});

test("data key is not extractable", async () => {
  const v = fast(memStore());
  await v.create(PW);
  assert.equal(v.dataKey.extractable, false);
  await assert.rejects(crypto.subtle.exportKey("raw", v.dataKey));
});

test("tampering is detected", async () => {
  const s = memStore();
  const v = fast(s);
  await v.create(PW);
  v.lock();
  const r = s.m.get("current");
  const ct = Buffer.from(r.data.ct, "base64"); ct[5] ^= 1; r.data.ct = ct.toString("base64");
  await assert.rejects(v.unlock(PW), VaultFormatError);
});

test("change password", async () => {
  const s = memStore();
  const v = fast(s);
  await v.create(PW);
  await assert.rejects(v.changePassword("wrong password!!", "brand new password"), WrongPassword);
  await v.changePassword(PW, "brand new password");
  v.lock();
  await assert.rejects(v.unlock(PW), WrongPassword);
  await v.unlock("brand new password");
  assert.equal(v.data.accounts.length, 5);
});

test("backup restores on a new device, only with the right password", async () => {
  const a = fast(memStore());
  await a.create(PW);
  a.data.transactions.push({ id: 1 });
  await a.save();
  const backup = a.backupJson();
  assert.ok(!backup.includes("Monzo"));

  const b = fast(memStore());
  await assert.rejects(b.restore(backup, "wrong password!!"), WrongPassword);
  await assert.rejects(b.restore("not json", PW));
  await b.restore(backup, PW);
  assert.equal(b.data.transactions.length, 1);
  b.lock();
  await b.unlock(PW);
});

test("backup with weakened settings is refused", async () => {
  const a = fast(memStore());
  await a.create(PW);
  const r = JSON.parse(a.backupJson());
  r.kdf.iterations = 1;
  assert.throws(() => validateRecord(r), VaultFormatError);
});

test("Face ID: a passkey secret opens the vault; password still works; backups leave it out", async () => {
  const s = memStore();
  const v = fast(s);
  await v.create(PW);
  const secret = crypto.getRandomValues(new Uint8Array(32));
  await assert.rejects(v.enableBio("wrong password!!", { credId: "c", prfSalt: "p", secret }), WrongPassword);
  await v.enableBio(PW, { credId: "c", prfSalt: "p", secret });
  v.data.goal.saved = 123; await v.save();
  assert.deepEqual(await v.bioInfo(), { credId: "c", prfSalt: "p" });
  assert.ok(!v.backupJson().includes("\"bio\""));
  v.lock();
  await v.unlockWithSecret(secret);
  assert.equal(v.data.goal.saved, 123);
  v.lock();
  await assert.rejects(v.unlockWithSecret(crypto.getRandomValues(new Uint8Array(32))));
  await v.unlock(PW);
  await v.changePassword(PW, PW + " new");
  v.lock();
  await v.unlockWithSecret(secret); // still works after a password change
  await v.disableBio();
  assert.equal(await v.bioInfo(), null);
});
