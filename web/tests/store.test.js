// Row names come from files a person picks, so only a start time is accepted as one; on an iPhone or iPad a row's files go to the share sheet together.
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

// download() in a stand-in browser: the share sheet on iOS, the hidden link elsewhere.
function browser({ ua, share, canShare = () => true }) {
  const clicked = [];
  const el = () => ({ appendChild() {}, remove() {}, click() { clicked.push(this.download); } });
  const saved = ["document", "location", "navigator"].map(k => [k, Object.getOwnPropertyDescriptor(globalThis, k)]);
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  set("document", { createElement: el, body: el() });
  set("location", { search: "" });
  set("navigator", { userAgent: ua, platform: "", maxTouchPoints: 0, canShare, share });
  return { clicked, restore: () => saved.forEach(([k, d]) => (d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k])) };
}
const settle = () => new Promise(r => setTimeout(r, 10));
const fail = name => { throw Object.assign(new Error(), { name }); };
const row = () => { download("a.jsonl", "x", "application/x-ndjson"); download("a.json", "{}"); download("a.fit", new Uint8Array([1]), "application/vnd.ant.fit"); };
const ROW = ["a.jsonl", "a.json", "a.fit"];

test("on iOS the files of one row share together in one sheet, and a later file gets its own", async () => {
  const shared = [], b = browser({ ua: IPHONE, share: async d => { shared.push(d.files.map(f => f.name)); } });
  try {
    row(); await settle();
    download("b.json", "{}"); await settle();
    assert.deepEqual(shared, [ROW, ["b.json"]]);
    assert.deepEqual(b.clicked, []);
  } finally { b.restore(); }
});

test("on iOS closing the share sheet does nothing more; any other failure tries the hidden link", async () => {
  for (const [share, clicked] of [[async () => fail("AbortError"), []], [async () => fail("NotAllowedError"), ROW], [() => fail("TypeError"), ROW]]) {
    const b = browser({ ua: IPHONE, share });
    try { row(); await settle(); assert.deepEqual(b.clicked, clicked); } finally { b.restore(); }
  }
});

test("outside iOS, or where files cannot be shared, a download is still the hidden link", async () => {
  for (const opts of [{ ua: LINUX }, { ua: IPHONE, canShare: () => false }, { ua: IPHONE, canShare: undefined }]) {
    const shared = [], b = browser({ share: async d => { shared.push(d); }, ...opts });
    if ("canShare" in opts && !opts.canShare) delete navigator.canShare;
    try { row(); await settle(); assert.deepEqual(b.clicked, ROW); assert.deepEqual(shared, []); } finally { b.restore(); }
  }
});
