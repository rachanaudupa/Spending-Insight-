// Encryption for the vault, using only the browser's built-in Web Crypto.
// No third-party code.
//
// Plain terms:
// - A random 256-bit "data key" encrypts your data with AES-256-GCM.
// - Your password, stretched with PBKDF2-SHA256 (600,000 rounds, which makes
//   guessing slow), produces a "password key" that locks the data key.
// - Changing the password only re-locks the data key.
// - AES-GCM detects any tampering: an altered vault refuses to open.
// - There is no password recovery.

export const FORMAT = "spending-insights-vault";
export const FORMAT_VERSION = 1;
export const DEFAULT_ITERATIONS = 600_000;
export const MIN_PASSWORD_LENGTH = 12;

const subtle = globalThis.crypto.subtle;
const enc = new TextEncoder();
const dec = new TextDecoder();

export class WrongPassword extends Error {}
export class VaultFormatError extends Error {}

export const b64 = {
  encode(bytes) {
    let s = "";
    const u = new Uint8Array(bytes);
    for (let i = 0; i < u.length; i += 0x8000) s += String.fromCharCode(...u.subarray(i, i + 0x8000));
    return btoa(s);
  },
  decode(str) {
    const s = atob(str);
    const u = new Uint8Array(s.length);
    for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
    return u;
  },
};

const randomBytes = (n) => globalThis.crypto.getRandomValues(new Uint8Array(n));

export function checkPasswordStrength(pw) {
  if (typeof pw !== "string" || pw.length < MIN_PASSWORD_LENGTH) {
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
  }
}

async function passwordKey(password, salt, iterations) {
  const base = await subtle.importKey("raw", enc.encode(password), "PBKDF2", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "PBKDF2", hash: "SHA-256", salt, iterations },
    base,
    { name: "AES-GCM", length: 256 },
    false,
    ["wrapKey", "unwrapKey"],
  );
}

// Associated data ties each ciphertext to its purpose and format version.
const aad = (purpose) => enc.encode(`${FORMAT}/v${FORMAT_VERSION}/${purpose}`);

async function wrapDataKey(dataKey, password, iterations) {
  const salt = randomBytes(16);
  const iv = randomBytes(12);
  const kek = await passwordKey(password, salt, iterations);
  const wrapped = await subtle.wrapKey("raw", dataKey, kek, { name: "AES-GCM", iv, additionalData: aad("key") });
  return {
    kdf: { name: "PBKDF2", hash: "SHA-256", iterations, salt: b64.encode(salt) },
    key: { iv: b64.encode(iv), wrapped: b64.encode(wrapped) },
  };
}

async function unwrapDataKey(header, password, extractable = false) {
  const { kdf, key } = header;
  if (kdf?.name !== "PBKDF2" || kdf.hash !== "SHA-256") throw new VaultFormatError("Unknown key format.");
  const kek = await passwordKey(password, b64.decode(kdf.salt), kdf.iterations);
  try {
    return await subtle.unwrapKey(
      "raw", b64.decode(key.wrapped), kek,
      { name: "AES-GCM", iv: b64.decode(key.iv), additionalData: aad("key") },
      { name: "AES-GCM", length: 256 }, extractable, ["encrypt", "decrypt"],
    );
  } catch {
    throw new WrongPassword("Wrong password.");
  }
}

export async function encryptData(dataKey, obj) {
  const iv = randomBytes(12);
  const ct = await subtle.encrypt({ name: "AES-GCM", iv, additionalData: aad("data") }, dataKey,
    enc.encode(JSON.stringify(obj)));
  return { iv: b64.encode(iv), ct: b64.encode(ct) };
}

export async function decryptData(dataKey, payload) {
  let pt;
  try {
    pt = await subtle.decrypt({ name: "AES-GCM", iv: b64.decode(payload.iv), additionalData: aad("data") },
      dataKey, b64.decode(payload.ct));
  } catch {
    throw new VaultFormatError("The vault data is damaged or was altered.");
  }
  return JSON.parse(dec.decode(pt));
}

function checkFormat(record) {
  if (!record || record.format !== FORMAT || record.version !== FORMAT_VERSION) {
    throw new VaultFormatError("This isn't a Spending Insights vault this version understands.");
  }
}

/** Make a new vault record. Returns { record, dataKey } where dataKey is non-extractable. */
export async function createVault(password, initialData, iterations = DEFAULT_ITERATIONS) {
  checkPasswordStrength(password);
  const tmpKey = await subtle.generateKey({ name: "AES-GCM", length: 256 }, true, ["encrypt", "decrypt"]);
  const header = await wrapDataKey(tmpKey, password, iterations);
  // Re-open as non-extractable so the raw key can't be read out of memory by script.
  const dataKey = await unwrapDataKey(header, password, false);
  const record = { format: FORMAT, version: FORMAT_VERSION, ...header, data: await encryptData(dataKey, initialData) };
  return { record, dataKey };
}

/** Open a vault record. Returns { dataKey, data }. */
export async function openVault(record, password) {
  checkFormat(record);
  const dataKey = await unwrapDataKey(record, password, false);
  const data = await decryptData(dataKey, record.data);
  return { dataKey, data };
}

/** Re-lock the data key with a new password. Returns { record, dataKey }. */
export async function rewrapVault(record, oldPassword, newPassword, iterations = DEFAULT_ITERATIONS) {
  checkFormat(record);
  checkPasswordStrength(newPassword);
  const extractable = await unwrapDataKey(record, oldPassword, true);
  const header = await wrapDataKey(extractable, newPassword, iterations);
  const dataKey = await unwrapDataKey(header, newPassword, false);
  return { record: { ...record, ...header }, dataKey };
}

export function validateRecord(record) {
  checkFormat(record);
  for (const p of [record.kdf?.salt, record.key?.iv, record.key?.wrapped, record.data?.iv, record.data?.ct]) {
    if (typeof p !== "string") throw new VaultFormatError("The backup file is incomplete.");
  }
  if (!Number.isInteger(record.kdf.iterations) || record.kdf.iterations < 100_000) {
    throw new VaultFormatError("The backup file has unsafe settings.");
  }
}

// ---- Face ID / Touch ID (passkey) unlock -----------------------------------
// A passkey on the phone produces a secret (WebAuthn "PRF") only after Face ID.
// That secret locks a second copy of the data key. The password still works.

async function secretKey(secret, salt) {
  const base = await subtle.importKey("raw", secret, "HKDF", false, ["deriveKey"]);
  return subtle.deriveKey(
    { name: "HKDF", hash: "SHA-256", salt, info: enc.encode(`${FORMAT}/bio-key`) },
    base, { name: "AES-GCM", length: 256 }, false, ["wrapKey", "unwrapKey"],
  );
}

/** Lock a copy of the data key with a passkey secret. Needs the password once. */
export async function wrapWithSecret(record, password, secret) {
  checkFormat(record);
  const extractable = await unwrapDataKey(record, password, true);
  const salt = randomBytes(16), iv = randomBytes(12);
  const kek = await secretKey(secret, salt);
  const wrapped = await subtle.wrapKey("raw", extractable, kek, { name: "AES-GCM", iv, additionalData: aad("bio") });
  return { salt: b64.encode(salt), iv: b64.encode(iv), wrapped: b64.encode(wrapped) };
}

export class BioFailed extends Error {}

/** Open the vault with a passkey secret. */
export async function openWithSecret(record, secret) {
  checkFormat(record);
  const bio = record.bio;
  if (!bio) throw new BioFailed("Face ID isn't set up.");
  const kek = await secretKey(secret, b64.decode(bio.salt));
  let dataKey;
  try {
    dataKey = await subtle.unwrapKey("raw", b64.decode(bio.wrapped), kek,
      { name: "AES-GCM", iv: b64.decode(bio.iv), additionalData: aad("bio") },
      { name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
  } catch {
    throw new BioFailed("Face ID didn't unlock it. Use your password.");
  }
  return { dataKey, data: await decryptData(dataKey, record.data) };
}
