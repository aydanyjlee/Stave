// Everything lives in IndexedDB on the iPad. Four stores:
//   sheets  one record per PDF (title, folder, page count, thumbnail, ...)
//   files   the untouched PDF bytes
//   ink     one record per annotated page: { sheetId, page, items }
//   folders explicit folder names, so empty folders persist
const NAME = 'stave';
let opening;

function open() {
  opening ??= new Promise((ok, fail) => {
    const req = indexedDB.open(NAME, 1);
    req.onupgradeneeded = () => {
      const db = req.result;
      db.createObjectStore('sheets', { keyPath: 'id' }).createIndex('hash', 'hash');
      db.createObjectStore('files');
      db.createObjectStore('ink', { keyPath: ['sheetId', 'page'] }).createIndex('sheet', 'sheetId');
      db.createObjectStore('folders', { keyPath: 'name' });
    };
    req.onsuccess = () => {
      // iPadOS can drop the connection while the app is in the background.
      req.result.onclose = () => { opening = undefined; };
      ok(req.result);
    };
    req.onerror = () => { opening = undefined; fail(req.error); };
  });
  return opening;
}

async function tx(stores, mode, fn, retried = false) {
  const db = await open();
  let t;
  try {
    t = db.transaction(stores, mode);
  } catch (err) {
    if (retried || err.name !== 'InvalidStateError') throw err;
    opening = undefined;
    return tx(stores, mode, fn, true);
  }
  return new Promise((ok, fail) => {
    const req = fn(t);
    t.oncomplete = () => ok(req?.result);
    t.onerror = t.onabort = () => fail(t.error ?? new Error('Storage failed'));
  });
}

export const allSheets = () => tx('sheets', 'readonly', (t) => t.objectStore('sheets').getAll());
export const getSheet = (id) => tx('sheets', 'readonly', (t) => t.objectStore('sheets').get(id));
export const findByHash = (hash) =>
  tx('sheets', 'readonly', (t) => t.objectStore('sheets').index('hash').get(hash));
export const getFile = (id) => tx('files', 'readonly', (t) => t.objectStore('files').get(id));

export const addSheet = (sheet, data) =>
  tx(['sheets', 'files'], 'readwrite', (t) => {
    t.objectStore('sheets').put(sheet);
    t.objectStore('files').put(data, sheet.id);
  });

// Read-modify-write in one transaction so two quick updates can't clobber.
export const patchSheet = (id, patch) =>
  tx('sheets', 'readwrite', (t) => {
    const s = t.objectStore('sheets');
    const r = s.get(id);
    r.onsuccess = () => r.result && s.put({ ...r.result, ...patch });
  });

export const deleteSheet = (id) =>
  tx(['sheets', 'files', 'ink'], 'readwrite', (t) => {
    t.objectStore('sheets').delete(id);
    t.objectStore('files').delete(id);
    const cur = t.objectStore('ink').index('sheet').openCursor(IDBKeyRange.only(id));
    cur.onsuccess = () => { if (cur.result) { cur.result.delete(); cur.result.continue(); } };
  });

export const getInk = (sheetId) =>
  tx('ink', 'readonly', (t) => t.objectStore('ink').index('sheet').getAll(sheetId));
export const allInk = () => tx('ink', 'readonly', (t) => t.objectStore('ink').getAll());
export const putInk = (sheetId, page, items) =>
  tx('ink', 'readwrite', (t) => {
    const s = t.objectStore('ink');
    if (items.length) s.put({ sheetId, page, items });
    else s.delete([sheetId, page]);
  });

export const allFolders = async () =>
  (await tx('folders', 'readonly', (t) => t.objectStore('folders').getAll())).map((f) => f.name);
export const addFolder = (name) =>
  tx('folders', 'readwrite', (t) => { t.objectStore('folders').put({ name }); });

// Renames a folder, or with to = '' removes it and leaves its sheets unfiled.
export const moveFolder = (from, to) =>
  tx(['folders', 'sheets'], 'readwrite', (t) => {
    t.objectStore('folders').delete(from);
    if (to) t.objectStore('folders').put({ name: to });
    const cur = t.objectStore('sheets').openCursor();
    cur.onsuccess = () => {
      const c = cur.result;
      if (!c) return;
      if (c.value.folder === from) c.update({ ...c.value, folder: to });
      c.continue();
    };
  });
