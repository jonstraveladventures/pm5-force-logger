// Row names come from files a person picks, so only a start time is accepted as one.
import { test } from "node:test";
import assert from "node:assert/strict";
import { isRowId } from "../store.js";

test("only a start time is a row's name", () => {
  assert.ok(isRowId("2026-09-22_164718"));
  for (const bad of ['<img src=x onerror="alert(1)">', '2026-09-22_164718"><b>', "2026-09-22_164718 ", "replay", "", null, 20260922])
    assert.equal(isRowId(bad), false, String(bad));
});

import { onIOS } from "../store.js";
test("iPhone and iPad browsers are told apart, and ?ios stands in for one", () => {
  assert.equal(onIOS("Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)", "iPhone", 5, ""), true);
  assert.equal(onIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 5, ""), true);   // iPadOS posing as a Mac
  assert.equal(onIOS("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)", "MacIntel", 0, ""), false);
  assert.equal(onIOS("Mozilla/5.0 (Linux; Android 13; SM-T870) Chrome/120", "Linux armv8l", 5, ""), false);
  assert.equal(onIOS("Mozilla/5.0 (X11; Linux x86_64) Chrome/120", "Linux x86_64", 0, "?sim&ios"), true);
  assert.equal(onIOS("Mozilla/5.0 (X11; Linux x86_64) Chrome/120", "Linux x86_64", 0, "?iosx"), false);
});
