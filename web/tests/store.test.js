// Row names come from files a person picks, so only a start time is accepted as one; on an iPhone or iPad a row's files go to the share sheet, or to a list of buttons when iOS refuses it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isRowId, onIOS, download } from "../store.js";

test("only a start time is a row's name", () => {
  assert.ok(isRowId("2026-09-22_164718"));
  for (const bad of ['<img src=x onerror="alert(1)">', '2026-09-22_164718"><b>', "2026-09-22_164718 ", "replay", "", null, 20260922])
    assert.equal(isRowId(bad), false, String(bad));
});

const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";
const LINUX = "Mozilla/5.0 (X11; Linux x86_64) Chrome/120";
test("iPhone and iPad browsers are told apart, and ?ios stands in for one", () => {
  assert.equal(onIOS(IPHONE, "iPhone", 5, ""), true);
  assert.equal(onIOS("Mozilla/5.0 (iPod touch; CPU iPhone OS 15_0 like Mac OS X)", "iPhone", undefined, ""), true);
  assert.equal(onIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5, ""), true);   // iPadOS posing as a Mac
  assert.equal(onIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 0, ""), false);
  assert.equal(onIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", undefined, ""), false);
  assert.equal(onIOS("Mozilla/5.0 (Linux; Android 13; SM-T870) Chrome/120", "Linux armv8l", 5, ""), false);
  assert.equal(onIOS(LINUX, "Linux x86_64", 0, "?sim&ios"), true);
  assert.equal(onIOS(LINUX, "Linux x86_64", 0, "?ios=1"), true);
  assert.equal(onIOS(LINUX, "Linux x86_64", 0, "?ios=0"), false);
  assert.equal(onIOS(LINUX, "Linux x86_64", 0, "?iosx"), false);
});

// download() in a stand-in browser: the share sheet and dialog on iOS, the hidden link elsewhere.
function browser({ ua, share, canShare = () => true, dialogs = true }) {
  const body = el("body"), clicked = [];
  function el(tag) {
    return { tag, children: [], isConnected: true, open: false, listeners: {}, style: {},
      appendChild(c) { this.children.push(c); return c; }, addEventListener(e, f) { this.listeners[e] = f; },
      remove() { this.isConnected = false; }, showModal() { this.open = true; }, click() { clicked.push(this.download); },
      querySelector() { return { before: n => this.children.push(n) }; } };
  }
  const saved = ["document", "location", "navigator", "HTMLDialogElement"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  set("document", { createElement: el, body });
  set("location", { search: "" });
  set("navigator", { userAgent: ua, platform: "", maxTouchPoints: 0, canShare, share });
  if (dialogs) set("HTMLDialogElement", function HTMLDialogElement() {}); else delete globalThis.HTMLDialogElement;
  return { body, clicked, restore: () => {
    body.children.filter(c => c.tag === "dialog").forEach(d => d.listeners.close());   // the module keeps its dialog between tests
    saved.forEach(([k, d]) => (d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]));
  } };
}
const settle = () => new Promise(r => setTimeout(r, 10));

test("on iOS a file goes straight to the share sheet, and a cancelled sheet leaves nothing behind", async () => {
  const shared = [], b = browser({ ua: IPHONE, share: async d => { shared.push(d.files[0].name); if (shared.length === 2) throw Object.assign(new Error(), { name: "AbortError" }); } });
  try {
    download("a.json", "{}"); await settle();
    download("b.json", "{}"); await settle();
    assert.deepEqual(shared, ["a.json", "b.json"]);
    assert.equal(b.body.children.length, 0);
    assert.deepEqual(b.clicked, []);
  } finally { b.restore(); }
});

test("on iOS the files of one row share together in one sheet", async () => {
  const shared = [], b = browser({ ua: IPHONE, share: async d => shared.push(d.files.map(f => f.name)) });
  try {
    download("a.jsonl", "x", "application/x-ndjson"); download("a.json", "{}"); download("a.fit", new Uint8Array([1]), "application/vnd.ant.fit");
    await settle();
    assert.deepEqual(shared, [["a.jsonl", "a.json", "a.fit"]]);
    assert.equal(b.body.children.length, 0);
  } finally { b.restore(); }
});

test("on iOS files that cannot go in one sheet wait in the dialog, each by itself", async () => {
  const shared = [], b = browser({ ua: IPHONE, share: async d => shared.push(d), canShare: d => d.files.length === 1 });
  try {
    download("a.json", "{}"); download("b.json", "{}");
    await settle();
    assert.deepEqual(shared, []);
    assert.equal(b.body.children[0].children.length, 2);
  } finally { b.restore(); }
});

test("on iOS a refused share sheet, and the files that come while one is open, wait in a dialog", async () => {
  let refuse = true;
  const b = browser({ ua: IPHONE, share: async () => { if (refuse) throw Object.assign(new Error(), { name: "NotAllowedError" }); } });
  try {
    download("a.jsonl", "x", "application/x-ndjson"); download("b.json", "{}"); download("c.fit", new Uint8Array([1]), "application/vnd.ant.fit");
    await settle();
    const dialog = b.body.children[0];
    assert.equal(b.body.children.length, 1);
    assert.equal(dialog.open, true);
    assert.deepEqual(dialog.children.map(row => row.children[0].textContent).sort(), ["a.jsonl", "b.json", "c.fit"]);
  } finally { b.restore(); }
});

test("on iOS files that arrive while a share sheet is open wait in the dialog", async () => {
  let release;
  const shared = [], b = browser({ ua: IPHONE, share: d => { shared.push(d.files.map(f => f.name)); return new Promise(r => { release = r; }); } });
  try {
    download("a.json", "{}"); await settle();
    download("b.json", "{}"); await settle();
    assert.deepEqual(shared, [["a.json"]]);
    assert.deepEqual(b.body.children[0].children.map(row => row.children[0].textContent), ["b.json"]);
    release(); await settle();
  } finally { b.restore(); }
});

test("outside iOS a download is still the hidden link", async () => {
  const shared = [], b = browser({ ua: LINUX, share: async d => shared.push(d) });
  try {
    download("a.json", "{}"); await settle();
    assert.deepEqual(b.clicked, ["a.json"]);
    assert.deepEqual(shared, []);
    assert.ok(b.body.children.every(c => c.tag !== "dialog"));
  } finally { b.restore(); }
});

test("on iOS a button in the list shares its file", async () => {
  const shared = [], b = browser({ ua: IPHONE, share: async d => { if (!shared.length && shared.push("refused")) throw Object.assign(new Error(), { name: "NotAllowedError" }); shared.push(d.files[0].name); } });
  try {
    download("a.json", "{}"); await settle();
    b.body.children[0].children[0].children[0].listeners.click(); await settle();
    assert.deepEqual(shared, ["refused", "a.json"]);
  } finally { b.restore(); }
});

test("on iOS a share that throws at once, or a browser that cannot share files, still leaves the files reachable", async () => {
  const b = browser({ ua: IPHONE, share: () => { throw new TypeError("nope"); } });
  try {
    download("a.json", "{}"); await settle();
    assert.equal(b.body.children[0].children.length, 1);
  } finally { b.restore(); }
  const c = browser({ ua: IPHONE, share: async () => {}, canShare: () => false });
  try {
    download("a.json", "{}"); await settle();
    assert.deepEqual(c.clicked, ["a.json"]);   // the hidden link, as before
  } finally { c.restore(); }
  const d = browser({ ua: IPHONE, share: async () => {}, dialogs: false });
  try {
    download("a.json", "{}"); await settle();
    assert.deepEqual(d.clicked, ["a.json"]);   // no <dialog> (iOS before 15.4): the hidden link
  } finally { d.restore(); }
});
