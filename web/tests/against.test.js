// Rowing against an earlier row or a steady pace, and the force curve against last time, on
// synthetic rows whose answers are known.
import { test } from "node:test";
import assert from "node:assert/strict";
import * as A from "../against.js";
import { pieceOf } from "../progress.js";
import * as C from "../csafe.js";

/** A stroke's curve over handle travel, peaking at `peakAt` of the drive with `lbf` at the peak. */
const curveAt = (peakAt, lbf, n = 40) => Array.from({ length: n }, (_, i) => { const x = (i + 0.5) / n; return Math.max(1, Math.round(lbf * (x < peakAt ? 1 - ((peakAt - x) / peakAt) ** 2 : 1 - ((x - peakAt) / (1 - peakAt)) ** 2))); });
/** A row at a steady speed: a stroke every 4 s; hr, watts, peakAt, lbf and drive may be functions of time. */
function row({ started = "2026-11-14_080000", seconds = 1800, speed = 4, hr = 140, watts = 150, workout = "30:00, 5:00 splits", drag = 115, peakAt = 0.4, lbf = 120, drive = 1.45,
  key = "force_curve_v2", type = 5, summary = true, spm = 15 } = {}) {
  const v = (f, t) => (typeof f === "function" ? f(t) : f), strokes = [];
  for (let t = 4, n = 1; t < seconds; t += 4, n++) strokes.push({ stroke_count: n, elapsed_s: t, distance_m: speed * t, hr: v(hr, t), power_w: v(watts, t), spm,
    peak_force_lbf: v(lbf, t), drive_length_m: v(drive, t), ...(key ? { [key]: curveAt(v(peakAt, t), v(lbf, t)) } : {}) });
  return { started, workout, strokes, summary: summary ? { elapsed_s: seconds, distance_m: speed * seconds, drag_factor_avg: drag, workout_type: type } : {} };
}
const near = (a, b, tol = 1e-6) => assert.ok(Math.abs(a - b) <= tol, `${a} is not ${b}`);

// ---------- which row ----------
test("the last row is the newest of the same piece, or of any piece when none is set", () => {
  const rows = [row({ started: "2026-11-01_080000" }), row({ started: "2026-11-05_080000", seconds: 1250, workout: "5000 m, 1000 m splits" }), row({ started: "2026-10-20_080000" })];
  const half = pieceOf({ workout: "30:00, 5:00 splits" });
  assert.equal(A.pick(rows, "last", half).started, "2026-11-01_080000");
  assert.equal(A.pick(rows, "last").started, "2026-11-05_080000");
  assert.equal(A.pick(rows, "last", pieceOf({ workout: "2000 m" })), null, "no earlier row of that piece");
  assert.equal(A.pick(rows, "2026-10-20_080000").started, "2026-10-20_080000");
  assert.equal(A.pick(rows, "2020-01-01_000000"), null, "a deleted row");
});

test("the best row is the fastest of a distance and the furthest of a time, finished rows only", () => {
  const k = s => row({ started: s.started, seconds: s.seconds, speed: 5000 / s.seconds, workout: "5000 m, 1000 m splits" });
  const fives = [k({ started: "2026-11-01_080000", seconds: 1300 }), k({ started: "2026-11-02_080000", seconds: 1250 }), k({ started: "2026-11-03_080000", seconds: 1280 })];
  assert.equal(A.pick(fives, "best", pieceOf(fives[0])).started, "2026-11-02_080000");
  const halves = [row({ started: "2026-11-01_080000", speed: 3.9 }), row({ started: "2026-11-02_080000", speed: 4.1 }), row({ started: "2026-11-03_080000", speed: 4.5, seconds: 900 })];
  assert.equal(A.pick(halves, "best", pieceOf(halves[0])).started, "2026-11-02_080000", "the quicker row stopped at half way");
  assert.equal(A.pick(halves, "best", null), null, "best of what?");
});

test("intervals, a clock that restarts and a handful of strokes can't be rowed against", () => {
  assert.equal(A.rowable(row()), true);
  assert.equal(A.rowable(row({ type: 6 })), false, "timed intervals");
  const restarts = row({ summary: false }); restarts.strokes.slice(200).forEach(s => { s.elapsed_s -= 700; });
  assert.equal(A.rowable(restarts), false);
  assert.equal(A.rowable(row({ seconds: 30 })), false);
  assert.equal(A.rowable({ started: "x", strokes: [] }), false);
});

test("a piece typed as an hour is the same piece as a row of an hour", () => {
  const typed = pieceOf({ workout: C.describe(C.parseSpec("1:00:00")) });
  assert.deepEqual(typed, { kind: "time", target: 3600, name: "60:00" });
  assert.equal(A.pick([row({ seconds: 3600, speed: 4.01, workout: "" })], "last", typed).started, "2026-11-14_080000");
});

// ---------- metres ahead or behind ----------
test("metres and seconds against an earlier row are the known ones, between strokes as well", () => {
  const boat = A.rowBoat(row({ speed: 4 }));
  const g = A.gap(boat, { t: 602.5, d: 2422 });          // the earlier row was at 2410 m
  near(g.metres, 12); near(g.seconds, 3);
  const b = A.gap(boat, { t: 602.5, d: 2400 });
  near(b.metres, -10); near(b.seconds, -2.5);
});

test("a steady pace is a boat at that pace", () => {
  const g = A.gap(A.paceBoat(125), { t: 1250, d: 5010 });
  near(g.metres, 10); near(g.seconds, 2.5);
  assert.equal(A.parsePace("2:05"), 125); assert.equal(A.parsePace(" 1:59.5 "), 119.5);
  for (const bad of ["", "205", "2:75", "0:30", "9:00", "2:05x"]) assert.equal(A.parsePace(bad), null, bad);
  assert.equal(A.paceBoat(119.5).label, "1:59.5");
});

test("an earlier row that finished its distance waits on the line; one that stopped early is over", () => {
  const five = A.rowBoat(row({ seconds: 1250, speed: 4, workout: "5000 m, 1000 m splits", type: 3 }));
  near(A.gap(five, { t: 1260, d: 4970 }).metres, -30);
  assert.deepEqual(A.gap(five, { t: 1400, d: 5400 }), { over: 1250 }, "a longer row today goes past the line");
  const half = A.rowBoat(row({ seconds: 900 }));
  assert.deepEqual(A.gap(half, { t: 901, d: 3700 }), { over: 900 });
  assert.equal(A.tileText(half, "metres", { here: { t: 901, d: 3700 } }).sub, "that row ended at 15:00");
  assert.equal(A.gap(half, { t: 890, d: 3700 }).seconds, null, "the earlier row never got this far");
});

test("distance and time are read from the same packet", () => {
  let h = A.herePoint(null, { elapsed_s: 10, distance_m: 40 });
  h = A.herePoint(h, { elapsed_s: 10.5, distance_m: 40 });           // 0x0032's clock, no new distance
  assert.deepEqual(h, { t: 10, d: 40 });
  h = A.herePoint(h, { elapsed_s: 10.5, distance_m: 42 });
  assert.deepEqual(h, { t: 10.5, d: 42 });
  assert.equal(A.herePoint(null, {}), null);
});

test("the tile says ahead, behind, level and waiting in plain words", () => {
  const boat = A.rowBoat(row()), tile = here => A.tileText(boat, "metres", { here });
  assert.deepEqual(tile({ t: 600, d: 2412 }), { label: "Against 14 Nov", value: "+12 m", sub: "ahead · 3.0 s" });
  assert.deepEqual(tile({ t: 600, d: 2392 }), { label: "Against 14 Nov", value: "−8 m", sub: "behind · 2.0 s" });
  assert.deepEqual(tile({ t: 600, d: 2400.3 }), { label: "Against 14 Nov", value: "0 m", sub: "level" });
  assert.equal(tile(null).sub, "from your first stroke");
  assert.equal(tile({ t: 0, d: 0 }).value, "—");
});

test("the finish line of the report agrees with the gap", () => {
  const boat = A.rowBoat(row());
  assert.equal(A.resultText(boat, row({ started: "2026-12-06_080000", speed: 4.02 })), "You finished 36 m ahead of your row of 14 Nov 2026.");
  assert.equal(A.resultText(boat, row({ speed: 3.98 })), "You finished 36 m behind your row of 14 Nov 2026 (9.0 s).");
  assert.equal(A.resultText(A.paceBoat(125), row()), "You finished level with a steady 2:05/500 m.");
  assert.equal(A.resultText(A.rowBoat(row({ seconds: 900 })), row()), null, "the earlier row stopped half way");
});

// ---------- heart rate and watts ----------
test("the easy-row tile compares the last minute with the same minute then", () => {
  const boat = A.rowBoat(row({ hr: t => 120 + t / 60, watts: 150 })), today = row({ hr: t => 116 + t / 60, watts: 153 });
  const tile = A.tileText(boat, "effort", { here: { t: 1200, d: 4800 }, strokes: today.strokes, drag: 115 });
  assert.deepEqual(tile, { label: "Against 14 Nov", value: "−4 bpm", sub: "136 now, 140 then · +3 W" });
  // only strokes up to now count, though the row in hand has later ones; and the first minute is not compared
  assert.equal(A.tileText(boat, "effort", { here: { t: 40, d: 160 }, strokes: today.strokes }).value, "—");
  assert.match(A.tileText(boat, "effort", { here: { t: 1801, d: 7300 }, strokes: today.strokes }).sub, /ended at 30:00/);
});

test("without heart rate on either side the easy-row tile gives the watts and says which is missing", () => {
  const none = row({ hr: null, watts: 140 }), some = row({ watts: 150 }), at = { here: { t: 600, d: 2400 } };
  assert.deepEqual(A.tileText(A.rowBoat(none), "effort", { ...at, strokes: some.strokes }), { label: "Against 14 Nov", value: "+10 W", sub: "no heart rate in that row" });
  assert.deepEqual(A.tileText(A.rowBoat(some), "effort", { ...at, strokes: none.strokes }), { label: "Against 14 Nov", value: "−10 W", sub: "no heart rate now" });
});

test("a different drag is mentioned beside the watts, a similar one is not", () => {
  const boat = A.rowBoat(row({ drag: 140 })), at = { here: { t: 600, d: 2400 }, strokes: row().strokes };
  assert.match(A.tileText(boat, "effort", { ...at, drag: 115 }).sub, /drag 115 now, 140 then/);
  assert.doesNotMatch(A.tileText(boat, "effort", { ...at, drag: 135 }).sub, /drag/);
});

// ---------- the force curve ----------
test("the curve comparison finds the changes that were built in, and calls small ones the same", () => {
  const then = row({ peakAt: 0.35, lbf: 120, drive: 1.45 }), now = row({ started: "2026-12-06_080000", peakAt: 0.42, lbf: 132, drive: 1.41 });
  const r = A.compareRow(now, [then, now]);
  assert.equal(r.title, "Force curve against 14 Nov 2026");
  assert.match(r.lines[0], /peak force 10% higher \(132 lbf, was 120\)/);
  assert.match(r.lines[0], /the peak [78] points later/);
  assert.match(r.lines[0], /the drive 4 cm shorter \(1\.41 m, was 1\.45\)/);
  assert.equal(r.curves.length, 2);
  near(Math.max(...r.curves[0].curve), 132, 2); near(Math.max(...r.curves[1].curve), 120, 2);
  const same = A.compareRow(row({ started: "2026-12-06_080000", peakAt: 0.36, lbf: 124, drive: 1.47 }), [then]);
  assert.match(same.lines[0], /peak force about the same .* about the same place .* drive length about the same/);
});

test("the first third is compared with the last", () => {
  const r = A.compareRow(row({ peakAt: t => (t < 600 ? 0.35 : t < 1200 ? 0.4 : 0.45), lbf: t => (t < 900 ? 130 : 117) }), []);
  assert.equal(r.title, "Force curve through the row");
  assert.match(r.lines[0], /^From the first third of this row to the last: peak force 10% lower/);
  assert.match(r.lines[0], /the peak 10 points later/);
  assert.deepEqual(r.curves.map(c => c.label), ["last third of the row", "first third"]);
});

test("a row is compared with an earlier one of the same piece on the same channel, never itself or a later one", () => {
  const now = row({ started: "2026-12-06_080000" });
  const later = row({ started: "2026-12-10_080000" }), other = row({ started: "2026-12-01_080000", seconds: 1250, workout: "5000 m" });
  const byTime = row({ started: "2026-12-02_080000", key: "force_curve" }), good = row({ started: "2026-11-20_080000" });
  assert.equal(A.compareRow(now, [now, later, other, byTime, good]).title, "Force curve against 20 Nov 2026");
  assert.equal(A.compareRow(now, [now, later, other, byTime]).title, "Force curve through the row");
  assert.equal(A.compareRow(now, [good], other).title, "Force curve against 1 Dec 2026", "a row chosen to row against is the one compared");
  assert.equal(A.compareRow({ ...now, started: "replay" }, [good], good).title, "Force curve through the row");
  assert.equal(A.compareRow(row({ key: null }), [good]), null, "no curves in the row");
});

test("different power or rate is said, since it moves the curve by itself", () => {
  const then = row({ watts: 150 }), at = (watts, spm) => A.compareRow(row({ started: "2026-12-06_080000", watts, spm }), [then]).lines.join(" ");
  assert.match(at(180, 15), /180 W and 15\.0 strokes a minute, against 150 W and 15\.0; power and rate change the curve/);
  assert.match(at(150, 18), /power and rate change/);
  assert.doesNotMatch(at(155, 15), /power and rate/);
});

test("a row is described by its result, and one that stopped short says so", () => {
  assert.equal(A.describeRow(row()), "14 Nov 2026: 7200 m in 30:00.0, 150 W, 140 bpm");
  assert.equal(A.describeRow(row({ seconds: 900, hr: null })), "14 Nov 2026: 3600 m in 15:00.0, 150 W, no heart rate (stopped short of 30:00)");
});
