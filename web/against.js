// Rowing against an earlier row of your own, or a steady pace, and what changed in the force curve
// since. The maths only: against-ui.js puts it on the page, tests/against.test.js checks it.
//  - An opponent is a distance at every moment. An earlier row's comes from its strokes (each has
//    its time and distance), joined by straight lines; a steady pace's is the pace.
//  - On an easy row the metres are the wrong thing to chase, so the same earlier row can be
//    followed by heart rate and watts instead, each averaged over the last minute.
import { trim, resample, metrics, CHANNELS } from "./curve.js";
import { pieceOf, rowMeasures, mmss, mmss1 } from "./progress.js";

export const WINDOW_S = 60;            // heart rate and watts are averaged over this long
export const MIN_ROW_STROKES = 10;
export const DRAG_RATIO = 1.1;         // drag factors further apart than this are mentioned beside the watts
const INTERVALS = new Set([6, 7, 8, 9, 12]);   // the PM5's interval workout types, whose clock restarts

const mean = xs => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** "2026-11-14_080000" -> "14 Nov" or "14 Nov 2026". */
export function dayOf(started, year = false) {
  const m = /^(\d{4})-(\d\d)-(\d\d)/.exec(started || ""); if (!m) return "an earlier row";
  return `${+m[3]} ${MONTHS[+m[2] - 1]}${year ? ` ${m[1]}` : ""}`;
}
export const isIntervals = type => INTERVALS.has(type);

// ---------- which row ----------
/** Can this row be rowed against? One continuous piece, with a time and a distance on every stroke. */
export function rowable(sess) {
  const st = (sess && sess.strokes) || [];
  if (st.length < MIN_ROW_STROKES || isIntervals((sess.summary || {}).workout_type)) return false;
  return st.every((s, i) => s.elapsed_s >= 0 && s.distance_m >= 0 && (!i || (s.elapsed_s >= st[i - 1].elapsed_s && s.distance_m >= st[i - 1].distance_m)));
}
/** The rows that can be rowed against, newest first. */
export const rowables = sessions => sessions.filter(rowable).sort((a, b) => b.started.localeCompare(a.started));
const samePiece = (sess, piece) => { const p = pieceOf(sess); return !!p && p.name === piece.name; };

/** The row `who` means: "last" (of this piece when one is set, else of any), "best" (the fastest
 *  finished row of a distance, the furthest of a time), or a row's own start time. Null if none. */
export function pick(sessions, who, piece = null) {
  const rows = rowables(sessions);
  if (who === "last") return rows.find(s => !piece || samePiece(s, piece)) || null;
  if (who === "best") {
    if (!piece) return null;
    const done = rows.filter(s => samePiece(s, piece)).map(s => ({ s, m: rowMeasures(s, { ceiling: null, hr_rest: null }) })).filter(r => r.m.finished);
    done.sort((a, b) => (piece.kind === "distance" ? a.m.seconds - b.m.seconds : b.m.distance - a.m.distance));
    return done.length ? done[0].s : null;
  }
  return rows.find(s => s.started === who) || null;
}

/** "14 Nov 2026: 3600 m in 15:00.0, 150 W, 140 bpm (stopped short of 30:00)" */
export function describeRow(sess) {
  const m = rowMeasures(sess, { ceiling: null, hr_rest: null });
  return `${dayOf(sess.started, true)}: ${[`${Math.round(m.distance)} m in ${mmss1(m.seconds)}`, m.watts != null ? `${Math.round(m.watts)} W` : null,
    m.hr != null ? `${Math.round(m.hr)} bpm` : "no heart rate"].filter(Boolean).join(", ")}${m.piece && !m.finished ? ` (stopped short of ${m.piece.name})` : ""}`;
}

/** "2:05" or "2:05.5" as seconds per 500 m, or null for anything a rower couldn't hold. */
export function parsePace(text) {
  const m = /^\s*(\d):([0-5]\d(?:\.\d)?)\s*$/.exec(text || ""), s = m ? +m[1] * 60 + +m[2] : 0;
  return s >= 60 && s <= 300 ? s : null;
}

// ---------- the opponent ----------
export function paceBoat(pace_s) {
  const label = Number.isInteger(pace_s) ? mmss(pace_s) : mmss1(pace_s);
  return { kind: "pace", label, long: `a steady ${label}/500 m`, dist: t => 500 * t / pace_s, time: d => d * pace_s / 500 };
}

const between = (pts, from, to, v) => {   // the point's `to` where its `from` is v, on straight lines between points
  let lo = 0, hi = pts.length - 1;
  while (hi - lo > 1) { const mid = (lo + hi) >> 1; if (pts[mid][from] <= v) lo = mid; else hi = mid; }
  const a = pts[lo], b = pts[hi], span = b[from] - a[from];
  return span > 0 ? a[to] + (b[to] - a[to]) * (v - a[from]) / span : b[to];
};

export function rowBoat(sess) {
  const pts = [{ t: 0, d: 0 }], add = (t, d) => { const p = pts[pts.length - 1]; if (t > p.t && d >= p.d) pts.push({ t, d }); };
  for (const s of sess.strokes) add(s.elapsed_s, s.distance_m);
  const sm = sess.summary || {}; if (sm.elapsed_s != null && sm.distance_m != null) add(sm.elapsed_s, sm.distance_m);   // the run after the last stroke
  const end = pts[pts.length - 1], m = rowMeasures(sess, { ceiling: null, hr_rest: null });
  return { kind: "row", label: dayOf(sess.started), long: `your row of ${dayOf(sess.started, true)}`, sess, end, drag: sm.drag_factor_avg ?? null,
    crossed: !!(m.piece && m.piece.kind === "distance" && m.finished),   // it reached its line, so it waits there
    dist(t) { return t <= end.t ? between(pts, "t", "d", t) : null; },
    time(d) { return d <= end.d ? between(pts, "d", "t", d) : null; } };
}

// ---------- the comparison while rowing ----------
/** Time and distance from the same packet. The status is merged from several characteristics, and
 *  only 0x0031 carries distance, so its time is the one shown when the distance changes. */
export function herePoint(prev, status) {
  if (status.distance_m == null || status.elapsed_s == null) return prev;
  return prev && prev.d === status.distance_m ? prev : { t: status.elapsed_s, d: status.distance_m };
}

/** {metres, seconds} ahead (positive) or behind, {wait} before the first metres, or {over} once the
 *  earlier row has ended. seconds is null when the earlier row never got this far. */
export function gap(boat, here) {
  if (!here || !(here.d > 0)) return { wait: true };
  let d = boat.dist(here.t);
  if (d === null && boat.crossed && here.d <= boat.end.d + 1) d = boat.end.d;
  if (d === null) return { over: boat.end.t };
  const t = boat.time(here.d);
  return { metres: here.d - d, seconds: t === null ? null : t - here.t };
}

/** Mean heart rate and watts over the minute up to t; each null when too few strokes carry it. */
export function lastMinute(strokes, t) {
  const w = strokes.filter(s => s.elapsed_s > t - WINDOW_S && s.elapsed_s <= t), of = k => { const xs = w.map(s => s[k]).filter(Boolean); return xs.length >= 3 && xs.length >= w.length / 2 ? mean(xs) : null; };
  return { hr: of("hr"), watts: of("power_w") };
}
export function effort(boat, strokes, here) {
  if (!here || here.t < WINDOW_S) return { wait: true };
  if (here.t > boat.end.t) return { over: boat.end.t };
  return { now: lastMinute(strokes, here.t), then: lastMinute(boat.sess.strokes, here.t) };
}

const signed = (v, unit) => `${v > 0 ? "+" : v < 0 ? "−" : ""}${Math.abs(v)} ${unit}`;
/** The rowing screen's tile: {label, value, sub}. */
export function tileText(boat, show, { here, strokes = [], drag = null }) {
  const label = `Against ${boat.label}`, over = g => ({ label, value: "—", sub: `that row ended at ${mmss(g.over)}` });
  if (show === "effort" && boat.kind === "row") {
    const e = effort(boat, strokes, here);
    if (e.wait) return { label, value: "—", sub: "starts after the first minute" };
    if (e.over !== undefined) return over(e);
    const { now, then } = e, round = Math.round;
    const w = now.watts != null && then.watts != null ? round(now.watts) - round(then.watts) : null;
    const drags = drag && boat.drag && Math.max(drag, boat.drag) / Math.min(drag, boat.drag) > DRAG_RATIO ? ` · drag ${drag} now, ${boat.drag} then` : "";
    if (now.hr != null && then.hr != null) return { label, value: signed(round(now.hr) - round(then.hr), "bpm"),
      sub: `${round(now.hr)} now, ${round(then.hr)} then${w != null ? ` · ${signed(w, "W")}` : ""}${drags}` };
    const why = now.hr == null ? "no heart rate now" : "no heart rate in that row";
    return { label, value: w != null ? signed(w, "W") : "—", sub: `${why}${drags}` };
  }
  const g = gap(boat, here);
  if (g.wait) return { label, value: "—", sub: "from your first stroke" };
  if (g.over !== undefined) return over(g);
  const m = Math.round(g.metres);
  return { label, value: signed(m, "m"), sub: m === 0 ? "level" : `${m > 0 ? "ahead" : "behind"}${g.seconds != null ? ` · ${Math.abs(g.seconds).toFixed(1)} s` : ""}` };
}

/** One line for the Finished screen, or null when the earlier row says nothing about the finish. */
export function resultText(boat, data) {
  const sm = data.summary || {}, last = (data.strokes || [])[(data.strokes || []).length - 1] || {};
  const g = gap(boat, { t: sm.elapsed_s ?? last.elapsed_s, d: sm.distance_m ?? last.distance_m });
  if (g.metres === undefined) return null;
  const m = Math.round(g.metres);
  return m === 0 ? `You finished level with ${boat.long}.` : `You finished ${Math.abs(m)} m ${m > 0 ? "ahead of" : "behind"} ${boat.long}${g.seconds != null ? ` (${Math.abs(g.seconds).toFixed(1)} s)` : ""}.`;
}

// ---------- the force curve against last time ----------
// Differences smaller than these are called "about the same": one ordinary row differs from the next
// by about this much.
export const SAME = { peak_pct: 4, a100: 3, drive_m: 0.03 };
export const MIN_CURVES = 20;          // strokes with a curve before an average is drawn
const SETTLE = 5;                      // the first strokes, shorter and quicker than the rest
const CAUTION = { watts_pct: 10, spm: 1.5 };

const curved = (strokes, key) => (strokes || []).slice(SETTLE).filter(s => trim(s[key]));
/** The newest force-curve channel on which every one of these rows has enough strokes: a curve over
 *  handle travel and one over time are different shapes, so only like is compared with like. */
export const sharedChannel = (...rows) => CHANNELS.find(k => rows.every(r => curved(r.strokes, k).length >= MIN_CURVES)) || null;

/** The average stroke of a list: its curve in lbf over the drive, and its measures. The peak
 *  position is the mean of each stroke's own, which repeats to a point or two; the highest point of
 *  the averaged curve does not, since a flat top has no one highest point. */
export function average(strokes, key) {
  const st = strokes.filter(s => trim(s[key])); if (st.length < MIN_CURVES) return null;
  const curve = new Array(101).fill(0);
  for (const s of st) resample(trim(s[key])).forEach((v, i) => { curve[i] += v / st.length; });
  const of = k => mean(st.map(s => s[k]).filter(Boolean));
  return { n: st.length, curve, a100: mean(st.map(s => metrics(s[key]).a100)), peak: of("peak_force_lbf"), drive: of("drive_length_m"), watts: of("power_w"), spm: of("spm") };
}

/** What changed from `then` to `now`, in words. */
export function changeText(now, then) {
  const bits = [], pct = now.peak && then.peak ? 100 * (now.peak - then.peak) / then.peak : null;
  if (pct != null) bits.push(Math.abs(pct) < SAME.peak_pct ? `peak force about the same (${Math.round(now.peak)} lbf)`
    : `peak force ${Math.round(Math.abs(pct))}% ${pct > 0 ? "higher" : "lower"} (${Math.round(now.peak)} lbf, was ${Math.round(then.peak)})`);
  const da = Math.round(now.a100) - Math.round(then.a100);
  bits.push(Math.abs(da) < SAME.a100 ? `the peak in about the same place (${Math.round(now.a100)}% of the way through the drive)`
    : `the peak ${Math.abs(da)} points ${da > 0 ? "later" : "earlier"} (${Math.round(now.a100)}% of the way through the drive, was ${Math.round(then.a100)}%)`);
  if (now.drive && then.drive) {
    const cm = Math.round(100 * now.drive) - Math.round(100 * then.drive);
    bits.push(Math.abs(cm) < 100 * SAME.drive_m ? `drive length about the same (${now.drive.toFixed(2)} m)`
      : `the drive ${Math.abs(cm)} cm ${cm > 0 ? "longer" : "shorter"} (${now.drive.toFixed(2)} m, was ${then.drive.toFixed(2)})`);
  }
  return bits.length > 1 ? `${bits.slice(0, -1).join(", ")} and ${bits[bits.length - 1]}` : bits[0];
}
/** Power and rate move the curve by themselves, so a comparison across different ones says so. */
export function cautionText(now, then) {
  if (!now.watts || !then.watts || !now.spm || !then.spm) return null;
  if (100 * Math.abs(now.watts - then.watts) / then.watts <= CAUTION.watts_pct && Math.abs(now.spm - then.spm) <= CAUTION.spm) return null;
  return `You rowed at ${Math.round(now.watts)} W and ${now.spm.toFixed(1)} strokes a minute, against ${Math.round(then.watts)} W and ${then.spm.toFixed(1)}; power and rate change the curve by themselves.`;
}

/** The Finished screen's force-curve card, or null when the row has too few curves for one.
 *  chosen: the row being rowed against, if any, else the last row of the same piece is used. A
 *  replay is not a row of today's, so it is compared with nothing but itself.
 *  -> {title, lines: [text], curves: [{label, curve}], key}: this row and the earlier one, or, with
 *  no earlier row to compare, the last third of this row and the first. */
export function compareRow(data, sessions = [], chosen = null) {
  const piece = pieceOf(data), before = piece ? rowables(sessions).filter(s => s.started < data.started && samePiece(s, piece)) : [];
  const other = data.started === "replay" ? null : [chosen, ...before].find(s => s && s.started !== data.started && sharedChannel(data, s)) || null;
  const key = other ? sharedChannel(data, other) : sharedChannel(data), lines = [];
  if (!key) return null;
  const st = curved(data.strokes, key), now = average(st, key), third = Math.floor(st.length / 3);
  let title = "Force curve through the row", curves = null;
  if (other) {
    const then = average(curved(other.strokes, key), key), day = dayOf(other.started, true);
    title = `Force curve against ${day}`;
    lines.push(`Against ${day}: ${changeText(now, then)}.`);
    const c = cautionText(now, then); if (c) lines.push(c);
    curves = [{ label: "average stroke, this row", curve: now.curve }, { label: `average stroke, ${day}`, curve: then.curve }];
  }
  const first = average(st.slice(0, third), key), last = average(st.slice(-third), key);
  if (first && last) {
    lines.push(`From the first third of this row to the last: ${changeText(last, first)}.`);
    if (!curves) curves = [{ label: "last third of the row", curve: last.curve }, { label: "first third", curve: first.curve }];
  }
  return curves ? { title, lines, curves, key } : null;
}
