/* ============================================================================
   Compila Schede — persistenza locale (IndexedDB)
   Anagrafica e bozze (foto incluse, come Blob) sopravvivono alla chiusura
   del browser: l'app funziona completamente offline sul telefono.
   ============================================================================ */

const DB_NAME = "compila-schede";
const DB_VERSION = 1;
let _db = null;

function dbInit() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains("kv"))     db.createObjectStore("kv");
      if (!db.objectStoreNames.contains("drafts")) db.createObjectStore("drafts", { keyPath: "id" });
    };
    req.onsuccess = () => { _db = req.result; resolve(); };
    req.onerror = () => reject(req.error);
  });
}

function _tx(store, mode, run) {
  return new Promise((resolve, reject) => {
    if (!_db) { reject(new Error("DB non inizializzato")); return; }
    const t = _db.transaction(store, mode);
    const req = run(t.objectStore(store));
    t.oncomplete = () => resolve(req && req.result);
    t.onerror = () => reject(t.error);
    t.onabort = () => reject(t.error);
  });
}

function kvGet(key)        { return _tx("kv", "readonly",  (s) => s.get(key)); }
function kvSet(key, value) { return _tx("kv", "readwrite", (s) => s.put(value, key)); }
function draftsAll()       { return _tx("drafts", "readonly",  (s) => s.getAll()); }
function draftPut(d)       { return _tx("drafts", "readwrite", (s) => s.put(d)); }
function draftDelete(id)   { return _tx("drafts", "readwrite", (s) => s.delete(id)); }
