// Rows stay in the browser (IndexedDB) and leave it only as files you download (or share, on an iPhone
// or iPad): the same session JSON and raw JSONL the Python logger writes, so its tools read them unchanged.
const DB_NAME = "pm5-force-logger", VERSION = 1;

/** Whether a string is a row's name, the time it started (2026-09-22_164718), as every row the
 *  page or the Python logger saves is named. Anything else read from a file is refused. */
export const isRowId = id => typeof id === "string" && /^\d{4}-\d{2}-\d{2}_\d{6}$/.test(id);

function open() {
  return new Promise((resolve, reject) => {
    const r = indexedDB.open(DB_NAME, VERSION);
    r.onupgradeneeded = () => {
      const db = r.result;
      if (!db.objectStoreNames.contains("sessions")) db.createObjectStore("sessions", { keyPath: "started" });
      if (!db.objectStoreNames.contains("raw")) db.createObjectStore("raw", { keyPath: "started" });
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });
}

async function run(store, mode, fn) {
  const db = await open();
  return new Promise((resolve, reject) => {
    const t = db.transaction(store, mode);
    const req = fn(t.objectStore(store));
    t.oncomplete = () => { db.close(); resolve(req && req.result); };
    t.onerror = () => { db.close(); reject(t.error); };
  });
}

export const putSession = data => run("sessions", "readwrite", s => s.put(data));
export const putRaw = (started, lines) => run("raw", "readwrite", s => s.put({ started, lines }));
export const getSession = started => run("sessions", "readonly", s => s.get(started));
export const getRaw = started => run("raw", "readonly", s => s.get(started));
export const listSessions = () => run("sessions", "readonly", s => s.getAll());
export const listRawIds = () => run("raw", "readonly", s => s.getAllKeys());
export async function deleteSession(started) {
  await run("sessions", "readwrite", s => s.delete(started));
  await run("raw", "readwrite", s => s.delete(started));
}

/** Whether this is an iPhone or iPad browser. They all use Safari's engine, and some (Bluefy) do
 *  nothing when download() clicks a hidden link from code, nor let the file picker choose a .jsonl
 *  file when it has an accept list. `?ios` on the page address behaves as iOS on any device, to try it. */
export function onIOS(ua = "", platform = "", touchPoints = 0, search = "") {
  const q = new URLSearchParams(search);
  if (q.has("ios") && q.get("ios") !== "0") return true;
  return /iPad|iPhone|iPod/.test(ua) || (platform === "MacIntel" && touchPoints > 1);   // iPadOS says Mac
}
export const runningOnIOS = () => typeof navigator !== "undefined" && onIOS(navigator.userAgent, navigator.platform, navigator.maxTouchPoints, typeof location === "undefined" ? "" : location.search);

let batch = [];        // files handed to download() in this same turn, shared together in one sheet
export function download(name, data, type = "application/json") {
  const file = runningOnIOS() && navigator.canShare ? new File([data], name, { type }) : null;
  if (!file || !navigator.canShare({ files: [file] })) return saveByLink(name, data, type);
  if (!batch.length) queueMicrotask(shareBatch);
  batch.push(file);
}

function saveByLink(name, data, type) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// iOS opens the sheet only from a tap, so a row that ends by itself waits for a button on the Finished screen (app.js, flow.js).
async function shareBatch() {
  const files = batch; batch = [];
  try { await navigator.share({ files }); }
  catch (e) { if (e.name !== "AbortError") for (const f of files) saveByLink(f.name, f, f.type); }   // AbortError: the sheet was closed
}
