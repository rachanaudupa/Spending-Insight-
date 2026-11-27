// On-device storage (IndexedDB). It only ever holds the *encrypted* vault
// record: nothing readable is stored.

const DB_NAME = "spending-insights";
const STORE = "vault";

function openDb() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(STORE);
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function tx(mode, fn) {
  const db = await openDb();
  try {
    return await new Promise((resolve, reject) => {
      const t = db.transaction(STORE, mode);
      const req = fn(t.objectStore(STORE));
      t.oncomplete = () => resolve(req.result);
      t.onerror = () => reject(t.error);
      t.onabort = () => reject(t.error || new Error("Storage write was cancelled."));
    });
  } finally {
    db.close();
  }
}

export const idbStore = {
  async get() {
    return tx("readonly", (s) => s.get("current"));
  },
  // Writes the new record and keeps the previous one, in one atomic step.
  async put(record) {
    const db = await openDb();
    try {
      await new Promise((resolve, reject) => {
        const t = db.transaction(STORE, "readwrite");
        const s = t.objectStore(STORE);
        const prev = s.get("current");
        prev.onsuccess = () => {
          if (prev.result) s.put(prev.result, "previous");
          s.put(record, "current");
        };
        t.oncomplete = resolve;
        t.onerror = () => reject(t.error);
        t.onabort = () => reject(t.error || new Error("Storage write was cancelled."));
      });
    } finally {
      db.close();
    }
  },
  async clear() {
    return tx("readwrite", (s) => s.clear());
  },
};

// Ask the browser not to clear this data when the phone is low on space.
export async function requestPersistence() {
  try {
    if (navigator.storage?.persist) return await navigator.storage.persist();
  } catch {}
  return false;
}
