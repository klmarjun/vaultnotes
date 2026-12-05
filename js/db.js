// IndexedDB wrapper: local-first storage for notes and settings.
// Note record: { path, content, sha, updatedAt, dirty, deleted }
//   sha     – git blob sha of the version last synced with GitHub (null = never synced)
//   dirty   – local changes not yet pushed
//   deleted – tombstone; removed remotely on next sync, then purged

const DB_NAME = 'vaultnotes';
const DB_VERSION = 1;
let dbPromise;

function open() {
  if (!dbPromise) {
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('notes')) db.createObjectStore('notes', { keyPath: 'path' });
        if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  return dbPromise;
}

function tx(store, mode, fn) {
  return open().then(db => new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const s = t.objectStore(store);
    let result;
    Promise.resolve(fn(s)).then(r => { result = r; });
    t.oncomplete = () => resolve(result);
    t.onerror = () => reject(t.error);
  }));
}

const req2p = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

export const db = {
  async allNotes(includeDeleted = false) {
    const all = await tx('notes', 'readonly', s => req2p(s.getAll()));
    return includeDeleted ? all : all.filter(n => !n.deleted);
  },
  getNote(path) {
    return tx('notes', 'readonly', s => req2p(s.get(path)));
  },
  putNote(note) {
    return tx('notes', 'readwrite', s => { s.put(note); });
  },
  deleteNoteRecord(path) {
    return tx('notes', 'readwrite', s => { s.delete(path); });
  },
  getMeta(key, fallback = null) {
    return tx('meta', 'readonly', s => req2p(s.get(key))).then(v => (v === undefined ? fallback : v));
  },
  setMeta(key, value) {
    return tx('meta', 'readwrite', s => { s.put(value, key); });
  },
  async clearAll() {
    await tx('notes', 'readwrite', s => { s.clear(); });
  },
};
