/**
 * 정류장·사진 스냅샷 — IndexedDB (localStorage 용량 한도 회피, OS 공통)
 */
(function (global) {
  const DB_NAME = "bus-app-local";
  const DB_VERSION = 1;
  const STORE = "kv";
  const SNAPSHOT_KEY = "bus-stops-snapshot";
  const LEGACY_LS_KEY = "bus-stops-v2";

  /** @type {Promise<IDBDatabase> | null} */
  let dbPromise = null;

  function openDb() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      if (!global.indexedDB) {
        reject(new Error("indexeddb_unavailable"));
        return;
      }
      const req = global.indexedDB.open(DB_NAME, DB_VERSION);
      req.onerror = () => reject(req.error || new Error("idb_open_failed"));
      req.onupgradeneeded = (event) => {
        const db = event.target.result;
        if (!db.objectStoreNames.contains(STORE)) {
          db.createObjectStore(STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
    });
    return dbPromise;
  }

  /**
   * @returns {Promise<Record<string, unknown> | null>}
   */
  async function read() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readonly");
      const req = tx.objectStore(STORE).get(SNAPSHOT_KEY);
      req.onsuccess = () => resolve(req.result ?? null);
      req.onerror = () => reject(req.error);
    });
  }

  /**
   * @param {Record<string, unknown>} data
   */
  async function write(data) {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error || new Error("idb_write_aborted"));
      tx.objectStore(STORE).put(data, SNAPSHOT_KEY);
    });
  }

  async function clear() {
    const db = await openDb();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, "readwrite");
      tx.oncomplete = () => resolve(true);
      tx.onerror = () => reject(tx.error);
      tx.objectStore(STORE).delete(SNAPSHOT_KEY);
    });
  }

  async function migrateFromLocalStorage() {
    const existing = await read();
    if (existing && Array.isArray(existing.stops)) return existing;
    try {
      const raw = global.localStorage.getItem(LEGACY_LS_KEY);
      if (!raw) return null;
      const parsed = JSON.parse(raw);
      if (!parsed || typeof parsed !== "object") return null;
      const payload = {
        version: typeof parsed.version === "number" ? parsed.version : 3,
        stops: Array.isArray(parsed.stops) ? parsed.stops : [],
        stateUpdatedAt:
          typeof parsed.stateUpdatedAt === "string" && parsed.stateUpdatedAt
            ? parsed.stateUpdatedAt
            : new Date().toISOString(),
      };
      await write(payload);
      try {
        global.localStorage.removeItem(LEGACY_LS_KEY);
      } catch {
        /* ignore */
      }
      return payload;
    } catch (err) {
      console.error(err);
      return null;
    }
  }

  async function ready() {
    await openDb();
    await migrateFromLocalStorage();
    return true;
  }

  global.BusLocalStore = {
    ready,
    read,
    write,
    clear,
    migrateFromLocalStorage,
    SNAPSHOT_KEY,
    LEGACY_LS_KEY,
  };
})(typeof window !== "undefined" ? window : globalThis);