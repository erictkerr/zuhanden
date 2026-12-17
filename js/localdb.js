// Device storage in IndexedDB. Task data is only ever stored here encrypted.
// Stores: 'kv' (config, prefs, encrypted cache, remembered key) and 'queue' (encrypted quick-adds waiting to send).

const DB_NAME = 'tasks-app';
let dbPromise = null;

function open() {
  if (dbPromise) return dbPromise;
  dbPromise = new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      if (!db.objectStoreNames.contains('queue')) db.createObjectStore('queue', { keyPath: 'id' });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
  return dbPromise;
}
function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let out;
    Promise.resolve(fn(s)).then(r => { out = r; });
    t.oncomplete = () => resolve(out && out.result !== undefined && out instanceof IDBRequest ? out.result : out);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  }));
}
const req = r => new Promise((res, rej) => { r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });

export const localdb = {
  async get(key) { const db = await open(); return req(db.transaction('kv').objectStore('kv').get(key)); },
  set(key, value) { return tx('kv', 'readwrite', s => { s.put(value, key); }); },
  del(key) { return tx('kv', 'readwrite', s => { s.delete(key); }); },
  queueAdd(entry) { return tx('queue', 'readwrite', s => { s.put(entry); }); },
  async queueAll() { const db = await open(); const all = await req(db.transaction('queue').objectStore('queue').getAll()); return all.sort((a, b) => a.createdAt - b.createdAt); },
  queueDel(id) { return tx('queue', 'readwrite', s => { s.delete(id); }); },
  async wipe() {
    if (dbPromise) { (await dbPromise).close(); dbPromise = null; }
    await new Promise(res => { const r = indexedDB.deleteDatabase(DB_NAME); r.onsuccess = r.onerror = r.onblocked = () => res(); });
  }
};

/** An in-memory stand-in with the same interface, used by the tests. */
export function memoryDb() {
  const kv = new Map(), q = new Map();
  return {
    async get(k) { return kv.get(k); }, async set(k, v) { kv.set(k, v); }, async del(k) { kv.delete(k); },
    async queueAdd(e) { q.set(e.id, e); }, async queueAll() { return [...q.values()].sort((a, b) => a.createdAt - b.createdAt); },
    async queueDel(id) { q.delete(id); }, async wipe() { kv.clear(); q.clear(); }
  };
}
