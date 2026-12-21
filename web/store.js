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

let sharing = false;   // a share sheet is open
let batch = [];        // files handed to download() in this same turn, shared together
export function download(name, data, type = "application/json") {
  if (runningOnIOS()) {
    const file = new File([data], name, { type });
    if (typeof HTMLDialogElement === "function" && navigator.canShare && navigator.canShare({ files: [file] })) {
      // A row's files are handed over one after another, so they are gathered and shared in one sheet.
      if (!batch.length) queueMicrotask(shareBatch);
      batch.push(file);
      return;
    }
  }
  const a = document.createElement("a");
  a.href = URL.createObjectURL(new Blob([data], { type }));
  a.download = name;
  document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

// The sheet opens at once when this runs from a tap. If iOS refuses (the tap is gone, as when a row's
// files are saved by themselves), or a sheet or the list is already open, the files go to the list.
function shareBatch() {
  const files = batch; batch = [];
  let free = false;
  try { free = !sharing && !(dialog && dialog.isConnected) && navigator.canShare({ files }); } catch { /* the list below */ }
  if (!free) return files.forEach(offerShare);
  sharing = true;
  const unstick = setTimeout(() => { sharing = false; }, 60000);   // a share promise that never settles must not block the rest
  if (unstick.unref) unstick.unref();   // so a test run does not wait for it
  let done;
  try { done = navigator.share({ files }); } catch (e) { done = Promise.reject(e); }
  done.catch(e => { if (e.name !== "AbortError") files.forEach(offerShare); }).finally(() => { clearTimeout(unstick); sharing = false; });
}

// A dialog holds one button for each file waiting to be shared, for when iOS will not open the share
// sheet without a fresh tap. The files are built before the tap.
let dialog = null;
function offerShare(file) {
  if (!dialog || !dialog.isConnected) {
    dialog = document.createElement("dialog");
    dialog.innerHTML = "<p>This browser can't save files by itself. Tap a file to share or save it.</p><form method=dialog><button>Close</button></form>";
    const d = dialog;
    d.addEventListener("close", () => d.remove());
    document.body.appendChild(dialog);
  }
  const row = document.createElement("div"), b = document.createElement("button");
  b.textContent = file.name;
  b.addEventListener("click", () => navigator.share({ files: [file] }).catch(e => { if (e.name !== "AbortError") b.textContent = `${file.name}: ${e.name}`; }));
  row.appendChild(b);
  dialog.querySelector("form").before(row);
  if (!dialog.open) dialog.showModal();
}
