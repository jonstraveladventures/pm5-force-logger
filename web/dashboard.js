// The live dashboard: tiles, the force curve with its shape measures, trends and the stroke
// table, fed through H (the event handlers): by the page's own Session when it holds the PM5,
// or by the Python logger's server-sent events when the logger serves the page (logger-feed.js).
import { trim, resample, metrics, smoothed, channelFor, noCurveText, CM_PER_POINT } from "./curve.js";
import { herePoint } from "./against.js";
export { trim, resample, metrics };
export const S = { strokes: new Map(), status: {}, summary: {}, device: {}, splits: new Map(), hrSeen: null,   // hrSeen: the last heart rate and when
  here: null, viewing: false };   // here: the last time and distance from one packet; viewing: a saved row, not one being rowed
// Characteristic 0x0043 is force against handle travel: each reading is 3.5/3 inches of the handle
// moving away from the flywheel (Concept2, for RowErg models B to D). 0x003D is force against time.
const handleCm = pts => { const t = trim(pts); return t ? t.length * CM_PER_POINT : null; };
const $ = id => document.getElementById(id);

const TARGETS = {  // Kleshnev (2011), Biomechanics of Rowing, via biomex.studio; on-water gate force, so guides not rules
  a100: { lo: 0, hi: 40, label: "≤40%" }, a70: { lo: 0, hi: 17, label: "≤17%" },
  d70: { lo: 28, hi: 40, label: "28–40%" }, ram: { lo: 38, hi: 64, label: "38–64%" }, dips: { lo: 0, hi: 0, label: "none" },
};
// Reference shape built to meet those targets: peak position 33%, catch gradient 13%, finish plateau 33%, rectangle index 61%. A template, not a measured curve.
const KLESHNEV_PTS = [[0, 0], [.06, .4], [.18, .85], [.36, 1], [.66, .72], [.8, .25], [.92, .1], [1, 0]];
// The other school: RP3 Rowing's rounded "Schubschlag" curve, peak just before the oar is square (their training guide v1.2,
// 2025, and force-curve white paper v1.3, 2023). Only the peak position has a number; the rest is "full and smooth", which
// their portal scores as the fit to a parabola. Their peak band is from a dynamic erg, so a guide here too.
const RP3 = { a100: { lo: 40, hi: 50, label: "40–50% (RP3: ideal 43–48%)" }, a70: null, d70: null, ram: null, dips: { lo: 0, hi: 0, label: "none" } };
const SCHOOLS = { kleshnev: TARGETS, rp3: RP3 };
// RP3's guideline bands (training guide v1.2, appendix), restated. Their erg is dynamic and its force is not the PM5's handle
// force, so this places a number roughly; it is not a ranking. Drive length is for a rower of average height.
const BANDS = {
  men: { work: [[350, "club"], [500, "intermediate"], [650, "elite"]], peak_n: [[250, "club"], [330, "intermediate"], [460, "elite"]],
         drive: [[1.30, "beginner"], [1.35, "intermediate"], [1.40, "expert"]], height: "1.75–1.85 m" },
  women: { work: [[300, "club"], [400, "intermediate"], [480, "elite"]], peak_n: [[200, "club"], [250, "intermediate"], [350, "elite"]],
           drive: [[1.20, "beginner"], [1.25, "intermediate"], [1.35, "expert"]], height: "1.65–1.75 m" },
};
function bandOf(v, list) { let name = "below " + list[0][1]; for (const [lo, label] of list) if (v >= lo) name = label; return name; }
const bandText = list => list.map(([lo, l]) => `${l} ${lo}+`).join(", ");
// Body mass, shared with the fitness settings (localStorage pm5_fitness.PM5_MASS_KG): per-kilogram work and force
// compare rowers of different sizes without inventing weight bands.
function massKg() { try { const v = parseFloat((JSON.parse(localStorage.getItem("pm5_fitness")) || {}).PM5_MASS_KG); return v > 0 ? v : null; } catch { return null; } }
function setMassKg(v) { try { const f = JSON.parse(localStorage.getItem("pm5_fitness")) || {}; if (v > 0) f.PM5_MASS_KG = String(v); else delete f.PM5_MASS_KG; localStorage.setItem("pm5_fitness", JSON.stringify(f)); } catch {} }
const RP3_SHAPE = Array.from({ length: 101 }, (_, i) => { const x = i / 100, p = 0.45; return x < p ? 1 - ((p - x) / p) ** 2 : 1 - ((x - p) / (1 - p)) ** 2; });

// ---------- curve maths ----------
function fromControl(pts, n = 101) { // monotone-ish piecewise cubic (Catmull-Rom, clamped)
  const out = []; for (let i = 0; i < n; i++) { const x = i / (n - 1); let k = 0; while (k < pts.length - 2 && x > pts[k + 1][0]) k++;
    const p0 = pts[Math.max(0, k - 1)], p1 = pts[k], p2 = pts[k + 1], p3 = pts[Math.min(pts.length - 1, k + 2)]; const t = (x - p1[0]) / (p2[0] - p1[0] || 1);
    const t2 = t * t, t3 = t2 * t; const y = 0.5 * ((2 * p1[1]) + (-p0[1] + p2[1]) * t + (2 * p0[1] - 5 * p1[1] + 4 * p2[1] - p3[1]) * t2 + (-p0[1] + 3 * p1[1] - 3 * p2[1] + p3[1]) * t3);
    out.push(Math.max(0, y)); } return out; }
function rmsePct(a, b) { if (!a || !b) return null; let s = 0; for (let i = 0; i < a.length; i++) s += (a[i] - b[i]) ** 2; return 100 * Math.sqrt(s / a.length); }
function meanCurve(list) { const c = list.filter(Boolean); if (!c.length) return null; const m = c[0].map((_, i) => c.reduce((s, x) => s + x[i], 0) / c.length); const mx = Math.max(...m); return m.map(v => v / mx); }

// ---------- formatting ----------
const fmtPace = s => !s ? "—" : `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;
export const fmtTime = s => s == null ? "—" : `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;
const n0 = v => v == null || Number.isNaN(v) ? "—" : Math.round(v).toString();
const n1 = v => v == null || Number.isNaN(v) ? "—" : v.toFixed(1);
const n2 = v => v == null || Number.isNaN(v) ? "—" : v.toFixed(2);

// ---------- tiles ----------
const TILE_DEFS = [
  ["time", "Time"], ["dist", "Distance"], ["against", "Against"], ["pace", "Pace /500m"], ["rate", "Rate"], ["power", "Power"], ["hr", "Heart rate"],
  ["peak", "Peak force"], ["drive", "Drive"], ["ratio", "Drive : recovery"], ["stroke", "Per stroke"], ["drag", "Drag factor"], ["cal", "Calories"],
];
$("tiles").innerHTML = TILE_DEFS.map(([k, l]) => `<div class="tile" id="tile_${k}"><div class="label">${l}</div><div class="value" id="v_${k}">—</div><div class="sub" id="s_${k}"></div></div>`).join("");
const setTile = (k, v, sub = "") => { $("v_" + k).textContent = v; $("s_" + k).textContent = sub; };
// The row or pace being rowed against (against-ui.js): a function giving that tile's label, value
// and small print, or null, when the tile is not there at all.
let againstTile = () => null;
export const setAgainst = fn => { againstTile = fn; };
function renderTiles() {
  const st = S.status, last = lastStroke();
  const target = st.workout_type != null && st.workout_type > 1;  // projections mean nothing on a Just Row (types 0, 1)
  setTile("time", fmtTime(st.elapsed_s), target && st.projected_time_s ? `projected ${fmtTime(st.projected_time_s)}` : "");
  setTile("dist", st.distance_m != null ? `${Math.round(st.distance_m)} m` : "—", target && st.projected_distance_m ? `projected ${st.projected_distance_m} m` : "");
  setTile("pace", fmtPace(st.pace_s), st.avg_pace_s ? `average ${fmtPace(st.avg_pace_s)}` : "");
  setTile("rate", n0(st.stroke_rate), "strokes/min");
  setTile("power", last && last.power_w != null ? `${last.power_w} W` : "—", st.avg_power_w ? `average ${st.avg_power_w} W` : "");
  // a heart rate that has dropped out shows its last value, dimmed, with how long ago it was read
  const lostS = !st.hr && S.hrSeen ? Math.round((Date.now() - S.hrSeen.at) / 1000) : null;
  setTile("hr", st.hr ? n0(st.hr) : lostS != null ? n0(S.hrSeen.hr) : "—", st.hr ? "bpm" : lostS != null ? `lost ${lostS} s ago` : "no HR source paired");
  $("tile_hr").classList.toggle("stale", lostS != null);
  setTile("peak", last ? `${n0(last.peak_force_lbf)}` : "—", last ? `lbf · average ${n0(last.avg_force_lbf)}` : "");
  setTile("drive", last ? `${n2(last.drive_length_m)} m` : "—", last ? `${n2(last.drive_time_s)} s` : "");
  const prev = S.strokes.get(last && last.stroke_count - 1); const rec = last && (last.recovery_time_s ?? (prev && prev.recovery_time_s));
  setTile("ratio", last && rec ? `1 : ${n1(rec / last.drive_time_s)}` : "—", "target about 1 : 2");
  setTile("stroke", last ? `${n1(last.stroke_distance_m)} m` : "—", last ? `work ${n0(last.work_j)} J` : "");
  setTile("drag", n0(st.drag_factor), S.summary.drag_factor_avg ? `session ${S.summary.drag_factor_avg}` : "");
  setTile("cal", n0(st.calories_total), "kcal");
  const ag = againstTile(); $("tile_against").hidden = !ag;
  if (ag) { $("tile_against").firstElementChild.textContent = ag.label; setTile("against", ag.value, ag.sub); }
  const bt = $("battery"); if (bt) bt.textContent = st.battery_pct ? `PM5 battery ${st.battery_pct}%` : "";
}

// ---------- charts ----------
function setupCanvas(c) { const dpr = window.devicePixelRatio || 1, w = c.clientWidth, h = c.clientHeight; if (c.width !== w * dpr || c.height !== h * dpr) { c.width = w * dpr; c.height = h * dpr; } const g = c.getContext("2d"); g.setTransform(dpr, 0, 0, dpr, 0, 0); g.clearRect(0, 0, w, h); return [g, w, h]; }
const css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
const canvasFont = () => `${Math.round(11 * (parseFloat(css("--text")) || 1))}px -apple-system, sans-serif`;
const src = () => $("src").value;
// The Curve menu follows the channel the PM5 sends until the rower picks one themselves.
let srcChosen = false;
function followChannel() { if (srcChosen) return; const c = channelFor(S.strokes.values()); if ($("src").value !== c) $("src").value = c; }
// the curve as analysed: raw, or smoothed if the Smoothing choice says so
const pts = s => smoothed(s[src()], $("smooth") && $("smooth").value === "5");
const refKey = () => $("refsel").value;
const KLESHNEV = fromControl(KLESHNEV_PTS);
function reference() { if (refKey() === "mine") { try { return JSON.parse(localStorage.getItem("pm5_my_reference")); } catch { return null; } } return refKey() === "rp3" ? RP3_SHAPE : KLESHNEV; }
const school = () => SCHOOLS[$("school").value] || TARGETS;
const bands = () => BANDS[$("bands").value] || null;
function rememberChoices() { try { localStorage.setItem("pm5_choices", JSON.stringify({ ref: refKey(), school: $("school").value, bands: $("bands").value, smooth: $("smooth").value })); } catch {} }
(function restoreChoices() { try { const c = JSON.parse(localStorage.getItem("pm5_choices")) || {}; for (const [id, k] of [["refsel", "ref"], ["school", "school"], ["bands", "bands"], ["smooth", "smooth"]]) if (c[k]) $(id).value = c[k]; } catch {} })();
const strokesWithCurves = () => [...S.strokes.values()].filter(s => trim(pts(s))).sort((a, b) => a.stroke_count - b.stroke_count);
const lastStroke = () => { const all = [...S.strokes.values()]; return all.length ? all.reduce((a, b) => b.stroke_count > a.stroke_count ? b : a) : null; };

let hoverX = null;
function drawCurve() {
  const c = $("curve"); const [g, w, h] = setupCanvas(c);
  const pad = { l: 44, r: 16, t: 10, b: 44 }, pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
  const list = strokesWithCurves(); const cur = list[list.length - 1];
  const recent = list.slice(-9, -1);
  const series = list.map(s => metrics(pts(s))).filter(Boolean);
  const avg = meanCurve(series.map(m => m.norm));
  const ymax = Math.max(40, ...list.slice(-9).map(s => Math.max(...trim(pts(s))))) * 1.1;
  g.strokeStyle = css("--grid"); g.lineWidth = 1; g.fillStyle = css("--ink3"); g.font = canvasFont();
  for (let f = 0; f <= ymax; f += ymax > 150 ? 50 : 25) { const y = pad.t + ph - f / ymax * ph; g.beginPath(); g.moveTo(pad.l, y); g.lineTo(w - pad.r, y); g.stroke(); g.textAlign = "right"; g.fillText(`${f}`, pad.l - 6, y + 4); }
  g.textAlign = "center";
  const lenCm = src() === "force_curve_v2" && cur ? handleCm(pts(cur)) : null;
  for (let p = 0; p <= 100; p += 20) g.fillText(lenCm ? `${Math.round(p / 100 * lenCm)}` : `${p}%`, pad.l + p / 100 * pw, pad.t + ph + 16);
  g.fillText(lenCm ? "handle travel from first force, cm (this stroke)" : "drive time, from first force to release (normalised)", pad.l + pw / 2, h - 6);
  g.save(); g.translate(12, pad.t + ph / 2); g.rotate(-Math.PI / 2); g.fillText("force (lbf)", 0, 0); g.restore();
  g.textAlign = "left";
  const X = i => pad.l + i / 100 * pw, Y = f => pad.t + ph - f / ymax * ph;
  const line = (arr, color, width, dash = [], scale = 1) => { if (!arr) return; g.setLineDash(dash); g.strokeStyle = color; g.lineWidth = width; g.beginPath(); arr.forEach((v, i) => i ? g.lineTo(X(i), Y(v * scale)) : g.moveTo(X(i), Y(v * scale))); g.stroke(); g.setLineDash([]); };
  recent.forEach(s => line(resample(trim(pts(s))), "rgba(57,135,229,.28)", 1.5));
  const curM = cur ? metrics(pts(cur)) : null; const scale = curM ? curM.fmax : (series.length ? series[series.length - 1].fmax : 1);
  line(reference(), css("--s2"), 2, [6, 5], scale);            // shapes scaled to this stroke's peak, so shape is what differs
  line(avg, css("--s3"), 2, [], scale);
  if (cur) line(resample(trim(pts(cur))), css("--s1"), 3);
  if (curM) { g.fillStyle = css("--s1"); g.beginPath(); g.arc(X(curM.a100), Y(curM.fmax), 4, 0, 7); g.fill(); }
  if (hoverX != null && cur) { const i = Math.round(Math.max(0, Math.min(100, (hoverX - pad.l) / pw * 100))); g.strokeStyle = css("--ink3"); g.beginPath(); g.moveTo(X(i), pad.t); g.lineTo(X(i), pad.t + ph); g.stroke();
    const r = resample(trim(pts(cur))); const ref = reference();
    $("hover").textContent = `${i}% of drive${lenCm ? ` (${Math.round(i / 100 * lenCm)} cm)` : ""} · this stroke ${n0(r[i])} lbf · average ${avg ? n0(avg[i] * scale) : "—"} · reference ${ref ? n0(ref[i] * scale) : "—"}`; }
  else $("hover").textContent = cur ? `stroke ${cur.stroke_count}: hover the chart to read values` : noCurveText(S.strokes.values(), src());
}
$("curve").addEventListener("mousemove", e => { hoverX = e.offsetX; drawCurve(); });
$("curve").addEventListener("mouseleave", () => { hoverX = null; drawCurve(); });

function renderMetrics() {
  const list = strokesWithCurves(); const cur = list[list.length - 1]; const el = $("metrics");
  if (!cur) { const why = noCurveText(S.strokes.values(), src()); el.innerHTML = `<div class="note">${why === "waiting for the first stroke…" ? "Force-curve metrics appear after the first stroke." : why[0].toUpperCase() + why.slice(1)}</div>`; return; }
  const m = metrics(pts(cur)); const series = list.map(s => metrics(pts(s))).filter(Boolean); const avg = meanCurve(series.map(x => x.norm));
  const ref = reference(), T = school(), B = bands(); const inRange = (v, t) => v >= t.lo && v <= t.hi;
  const flag = (v, t, lowWord, highWord) => !t ? "" : inRange(v, t) ? `<span class="flag ok">✓ in range</span>` : `<span class="flag off">▲ ${v > t.hi ? highWord : lowWord}</span>`;
  const label = t => t ? t.label : "no target in this school";
  const peakN = cur.peak_force_lbf ? cur.peak_force_lbf * 4.448 : null, mass = massKg();
  const bandRow = (name, value, unit, key, note) => B && value != null ? [[name, `${unit === "m" ? n2(value) : n0(value)} ${unit}`, `RP3 ${$("bands").value}: ${bandText(B[key])}`, `<span class="flag">${bandOf(value, B[key])}</span>`, note]] : [];
  const rows = [
    ["Peak position", src() === "force_curve_v2" ? `${m.a100}% · ${Math.round(m.a100 / 100 * handleCm(pts(cur)))} cm` : `${m.a100}%`, label(T.a100), flag(m.a100, T.a100, "early", "late"), "Where in the drive force peaks. Kleshnev's crews peak early (legs); RP3's rounded stroke peaks just before the oar is square, around 43–48%. Later than about 55% is a late peak; compare it with your own curves at a similar power and rate before reading a cause into it."],
    ["Catch gradient", `${m.a70}%`, label(T.a70), flag(m.a70, T.a70, "", "slow"), "How far into the drive before force reaches 70% of peak: how quickly the legs load."],
    ["Finish plateau", `${m.d70}%`, label(T.d70), flag(m.d70, T.d70, "short", "long"), "How long force stays above 70% of peak after the peak: the back and arms carrying it on."],
    ["Rectangle index", `${n0(m.ram)}%`, label(T.ram), flag(m.ram, T.ram, "peaky", "flat"), "Average force as a share of peak. Higher is a fuller curve; a parabola scores 67%."],
    ["Parabola fit", `${n0(100 * m.r2)}%`, "higher = rounder", "", "How closely the curve follows a parabola, RP3's stroke-quality score. Effective work per stroke is work × this."],
    ["Blips", `${m.dips}`, label(T.dips), m.dips ? `<span class="flag off">▲ dip in the rise</span>` : `<span class="flag ok">✓ smooth</span>`, "A dip on the way up, usually the handover from legs to back."],
    ["Shape vs reference", ref ? `${n1(rmsePct(m.norm, ref))}%` : "—", "lower = closer", "", "Typical gap between this stroke's shape and the reference, as % of peak (both scaled to the same peak)."],
    ["Stroke-to-stroke", avg && series.length > 1 ? `${n1(rmsePct(m.norm, avg))}%` : "—", "lower = steadier", "", "Gap between this stroke's shape and your session average."],
    ...bandRow("Work per stroke", cur.work_j, "J", "work", `Energy into the flywheel this stroke${cur.work_j ? `; × parabola fit = ${n0(cur.work_j * m.r2)} J effective (RP3)` : ""}. RP3's bands come from a dynamic erg, so a rough placement, not a ranking.`),
    ...bandRow("Peak force", peakN, "N", "peak_n", "Peak handle force in newtons. RP3's bands are not from PM5 handle force, so treat the placement loosely."),
    ...bandRow("Drive length", cur.drive_length_m, "m", "drive", `RP3's bands for a rower of ${B ? B.height : ""}; taller rowers row longer.`),
    ...(mass && cur.work_j ? [["Work per kg", `${n1(cur.work_j / mass)} J/kg`, "higher = more work for your size", "", `Work per stroke divided by your body mass (${mass} kg): the fairer comparison between rowers of different sizes.`]] : []),
    ...(mass && peakN ? [["Peak force per kg", `${n2(peakN / mass)} N/kg`, "for your size", "", `Peak handle force divided by your body mass (${mass} kg).`]] : []),
    ...(!mass ? [["Per kilogram", "—", "enter your mass (kg) above", "", "With your body mass, work and peak force are also shown per kilogram, which compares rowers of different sizes without weight classes."]] : []),
  ];
  el.innerHTML = rows.map(([k, v, t, f, note]) => `<div>${k}<div class="t">target ${t} ${f}</div></div><div></div><div class="v">${v}</div><div class="note">${note}</div>`).join("");
  $("shapeTitle").textContent = `Curve shape, stroke ${cur.stroke_count}`;
}

const TRENDS = [
  ["Peak force (lbf)", s => s.peak_force_lbf, null],
  ["Peak position (% of drive)", s => metrics(pts(s))?.a100, () => school().a100, true],   // true: read from the curve
  ["Rectangle index (%)", s => metrics(pts(s))?.ram, () => school().ram, true],
  ["Drive length (m)", s => s.drive_length_m, null],
  ["Power (W)", s => s.power_w, null],
];
$("trends").innerHTML = TRENDS.map((t, i) => `<div class="panel" id="trend${i}"><h2>${t[0]}${t[2] ? ` <span style="font-weight:400;color:var(--ink3)">· shaded: target</span>` : ""}</h2><canvas id="tr${i}"></canvas></div>`).join("");
function drawTrends() {
  const list = [...S.strokes.values()].sort((a, b) => a.stroke_count - b.stroke_count);
  TRENDS.forEach(([name, fn, bandFn, fromCurve], i) => { const band = bandFn ? bandFn() : null;
    const c = $("tr" + i); const [g, w, h] = setupCanvas(c); const pad = { l: 34, r: 8, t: 6, b: 18 };
    const pts = list.map(s => [s.stroke_count, fn(s)]).filter(p => p[1] != null && !Number.isNaN(p[1]));
    g.fillStyle = css("--ink3"); g.font = canvasFont();
    if (!pts.length) { g.fillText(list.length && fromCurve ? noCurveText(list, src()) : "no strokes yet", pad.l, h / 2); return; }
    let lo = Math.min(...pts.map(p => p[1])), hi = Math.max(...pts.map(p => p[1])); if (band) { lo = Math.min(lo, band.lo); hi = Math.max(hi, band.hi); }
    const span = hi - lo || 1; const floor0 = lo >= 0; lo -= span * .1; hi += span * .1; if (floor0) lo = Math.max(0, lo);
    const fmt = v => span < 5 ? v.toFixed(2) : span < 50 ? v.toFixed(1) : Math.round(v).toString();
    const x0 = pts[0][0], x1 = Math.max(pts[pts.length - 1][0], x0 + 1);
    const X = n => pad.l + (n - x0) / (x1 - x0) * (w - pad.l - pad.r), Y = v => pad.t + (1 - (v - lo) / (hi - lo)) * (h - pad.t - pad.b);
    if (band) { g.fillStyle = "rgba(58,166,85,.12)"; g.fillRect(pad.l, Y(band.hi), w - pad.l - pad.r, Y(band.lo) - Y(band.hi)); }
    g.strokeStyle = css("--grid"); g.beginPath(); g.moveTo(pad.l, h - pad.b); g.lineTo(w - pad.r, h - pad.b); g.stroke();
    g.fillStyle = css("--ink3"); g.fillText(fmt(hi), 2, pad.t + 9); g.fillText(fmt(lo), 2, h - pad.b); g.fillText(`stroke ${x0}`, pad.l, h - 4); g.fillText(`${x1}`, w - pad.r - 16, h - 4);
    g.strokeStyle = css("--s1"); g.lineWidth = 2; g.beginPath(); pts.forEach(([n, v], k) => k ? g.lineTo(X(n), Y(v)) : g.moveTo(X(n), Y(v))); g.stroke();
    const [ln, lv] = pts[pts.length - 1]; g.fillStyle = css("--s1"); g.beginPath(); g.arc(X(ln), Y(lv), 3.5, 0, 7); g.fill();
    g.fillStyle = css("--ink"); g.fillText(fmt(lv), Math.min(X(ln) + 6, w - 34), Math.max(12, Y(lv) - 6));
  });
}

function renderSplits() {
  const tb = $("splits"); if (!tb) return;
  const list = [...S.splits.values()].sort((a, b) => a.split_number - b.split_number);
  tb.hidden = !list.length;
  tb.querySelector("tbody").innerHTML = list.map(sp => `<tr><td>${sp.split_number}</td><td>${fmtTime(sp.split_time_s)}</td><td>${sp.split_distance_m ?? "—"}</td><td>${fmtPace(sp.split_pace_s)}</td><td>${sp.split_spm ?? "—"}</td><td>${sp.split_power_w ?? "—"}</td><td>${sp.split_hr ?? "—"}</td><td>${sp.split_drag ?? "—"}</td></tr>`).join("");
}

function renderTable() {
  const list = [...S.strokes.values()].sort((a, b) => b.stroke_count - a.stroke_count).slice(0, uiValue("rows"));
  document.querySelector("#table tbody").innerHTML = list.map(s => { const m = metrics(pts(s)); const ratio = s.recovery_time_s && s.drive_time_s ? `1:${n1(s.recovery_time_s / s.drive_time_s)}` : "—";
    return `<tr><td>${s.stroke_count}</td><td>${n2(s.drive_length_m)}</td><td>${n2(s.drive_time_s)}</td><td>${n2(s.recovery_time_s)}</td><td>${ratio}</td><td>${n2(s.stroke_distance_m)}</td><td>${n0(s.peak_force_lbf)}</td><td>${n0(s.avg_force_lbf)}</td><td>${n0(s.work_j)}</td><td>${n0(s.power_w)}</td><td>${m ? m.a100 + "%" : "—"}</td><td>${m ? n0(m.ram) + "%" : "—"}</td><td>${s.hr ? s.hr : "—"}</td></tr>`; }).join("");
}

let pending = false;
export function render() { if (pending) return; pending = true; requestAnimationFrame(() => { pending = false; followChannel(); renderTiles(); drawCurve(); renderMetrics(); drawTrends(); renderTable(); renderSplits(); }); }
window.addEventListener("resize", render);

// ---------- display: sizes and what is shown, remembered per browser ----------
// Sliders set a CSS variable (a null property means the value is only read by the code, like the
// number of table rows). Any part in partGroups() can be switched off from the menu, or with the
// ✕ that "click parts off" puts on each one.
const UI = { text: ["--text", 1, v => `${Math.round(v * 100)}%`, v => v],
             h: ["--curve-h", 270, v => `${v} px`, v => `${v}px`],
             w: ["--curve-w", 56, v => `${v}%`, v => `${v}%`],
             tile: ["--tile-w", 150, v => `${v} px`, v => `${v}px`],
             trend: ["--trend-h", 120, v => `${v} px`, v => `${v}px`],
             rows: [null, 12, v => `${v}`, v => v] };
const hidden = new Set();
// A phone opens on the numbers read from the seat, the curve, and the controls for a row; the
// rest is hidden and put after them until the display menu or a drag says otherwise. Hiding a
// part changes only what is drawn: every stroke is still recorded and saved.
const PHONE = matchMedia("(max-width: 640px)").matches;
const PHONE_SHOWN = new Set(["tile_time", "tile_dist", "tile_against", "tile_pace", "tile_rate", "tile_hr", "tile_peak", "panel_curve", "setup", "guided", "sessions"]);
const PHONE_ORDER = ["tiles", "main", "guided", "setup", "more", "trends", "tablewrap"];
function loadUI() { try { return JSON.parse(localStorage.getItem("pm5_display")) || {}; } catch { return {}; } }
const uiValue = k => { const el = $("ui_" + k); const v = el ? parseFloat(el.value) : NaN; return Number.isNaN(v) ? UI[k][1] : v; };

/** Everything that can be hidden, in the order the menu lists it. Parts a page doesn't have (the
 *  Python-served dashboard has no guided or fitness panel) are left out, and so, on the screens
 *  page, are the sections that make up its other screens, where the menu can't reach them. */
const ON_SCREENS = new Set($("screen_today") ? ["setup", "guided", "fitness", "sessions"] : []);
function partGroups() {
  return [["Tiles", TILE_DEFS.map(([k, l]) => ["tile_" + k, l])],
          ["Charts", [["panel_curve", "Force curve"], ["panel_shape", "Curve shape"], ...TRENDS.map((t, i) => ["trend" + i, t[0].replace(/ \(.*/, "")])]],
          ["Sections", [["setup", "Set up the PM5"], ["guided", "Guided session"], ["tablewrap", "Stroke table"], ["fitness", "Fitness panel"], ["sessions", "Saved rows"]]]]
    .map(([g, items]) => [g, items.filter(([id]) => $(id) && !ON_SCREENS.has(id))]).filter(([, items]) => items.length);
}
const allParts = () => partGroups().flatMap(([, items]) => items);
/** Every part the display can hide, and a way to set which are hidden (as the menu would, remembered). */
export const partIds = () => allParts().map(([id]) => id);
export function setHiddenParts(ids) { hidden.clear(); for (const id of ids) hidden.add(id); applyUI(); }

function applyHidden() {
  for (const [id] of allParts()) $(id).classList.toggle("hidden-part", hidden.has(id));
  const m = document.querySelector("main");
  if (m) m.style.gridTemplateColumns = hidden.has("panel_curve") || hidden.has("panel_shape") ? "1fr" : "";
  const tr = $("trends"); if (tr) tr.classList.toggle("hidden-part", TRENDS.every((_, i) => hidden.has("trend" + i)));
  document.querySelectorAll("#ui_parts input[type=checkbox]").forEach(cb => { cb.checked = !hidden.has(cb.dataset.part); });
  document.querySelectorAll(".hidex").forEach(b => b.remove());
  if (!$("ui_customise") || !$("ui_customise").checked) return;
  for (const [id, label] of allParts()) {
    if (hidden.has(id)) continue;
    const el = $(id), b = document.createElement("button");
    el.classList.add("hostx"); b.className = "hidex"; b.textContent = "✕"; b.title = `Hide ${label}`;
    b.addEventListener("click", ev => { ev.stopPropagation(); ev.preventDefault(); hidden.add(id); applyUI(); });
    el.appendChild(b);
  }
}


// ---------- arrange: drag the parts about, resize them by their corner ----------
// Order is saved per container (which parts sit in which order inside the tiles grid, the
// trends grid, the two-panel row and the page itself). Resizing a tile, a trend panel or the
// force-curve panel sets the same value its slider does, so the two stay in step.
const arrangeIds = () => [...allParts().map(([id]) => id), "tiles", "main", "trends", "more"].filter(id => $(id));
const loadLayout = () => { try { return JSON.parse(localStorage.getItem("pm5_layout")) || {}; } catch { return {}; } };
const saveLayout = l => { try { localStorage.setItem("pm5_layout", JSON.stringify(l)); } catch { /* private mode */ } };
const containerId = el => (el.parentElement === document.body ? "body" : el.parentElement.id || null);

function applyOrder() {
  const order = loadLayout().order || (PHONE ? { body: PHONE_ORDER } : {});
  for (const [cid, ids] of Object.entries(order)) {
    const parent = cid === "body" ? document.body : $(cid);
    if (!parent) continue;
    for (const id of ids) { const el = $(id); if (el && el.parentElement === parent) parent.appendChild(el); }
  }
}
function rememberOrder(cid) {
  const parent = cid === "body" ? document.body : $(cid);
  const ids = [...parent.children].map(c => c.id).filter(id => id && arrangeIds().includes(id));
  const l = loadLayout(); l.order = { ...(l.order || {}), [cid]: ids }; saveLayout(l);
}

let dragging = null;
function onDragStart(e) { e.stopPropagation(); dragging = e.currentTarget; e.dataTransfer.effectAllowed = "move"; e.dataTransfer.setData("text/plain", dragging.id); }
function onDragOver(e) {
  if (!dragging || e.currentTarget === dragging || containerId(e.currentTarget) !== containerId(dragging)) return;
  e.preventDefault(); e.stopPropagation();
  const el = e.currentTarget, r = el.getBoundingClientRect();
  const after = (r.width > r.height * 1.5 ? e.clientX - r.left > r.width / 2 : e.clientY - r.top > r.height / 2);
  el.parentElement.insertBefore(dragging, after ? el.nextSibling : el);
}
function onDrop(e) { if (!dragging) return; e.preventDefault(); e.stopPropagation(); rememberOrder(containerId(dragging)); dragging = null; render(); }

/** A dragged size is kept as the part's own size, and for the parts a slider also governs (the
 *  tiles' width, the height of a chart) the slider is moved with it, so the chart inside grows
 *  too and the two controls never disagree. */
function onResized(el) {
  // only a size the user dragged counts: the corner writes it into the element's own style,
  // while the layout's sizes come from the variables, and reading those back would feed on itself
  const w = parseFloat(el.style.width), h = parseFloat(el.style.height);
  if (!w && !h) return;
  const l = loadLayout(); l.size = { ...(l.size || {}) };
  l.size[el.id] = { w: el.style.width || null, h: el.style.height || null };
  saveLayout(l);
  const set = (k, v) => { const s = $("ui_" + k); if (!s) return; const r = Math.round(v); if (s.value === String(r)) return; s.value = r; applyUI(); };
  const canvas = el.querySelector("canvas");
  // how much of the part isn't the chart, measured when the drag began (measuring it now would
  // use the height being dragged, and the new size would come out as the old one)
  const inner = v => v - (el._chrome ?? (el.clientHeight - (canvas ? canvas.clientHeight : 0)));
  if (el.id.startsWith("tile_")) { if (w) set("tile", Math.min(360, Math.max(110, w / (parseFloat(css("--text")) || 1)))); }
  else if (el.id.startsWith("trend")) { if (h && canvas) set("trend", Math.min(300, Math.max(70, inner(h)))); }
  else if (el.id === "panel_curve") {
    const m = $("main"), full = m ? m.clientWidth : window.innerWidth;
    if (w) set("w", Math.min(80, Math.max(30, 100 * w / full)));
    if (h && canvas) set("h", Math.min(640, Math.max(140, inner(h))));
  } else if (el.id === "panel_shape") {
    const m = $("main"), full = m ? m.clientWidth : window.innerWidth;
    if (w) set("w", Math.min(80, Math.max(30, 100 - 100 * w / full)));
  }
}

/** Sizes dragged in an earlier visit. */
function applySizes() {
  const { size = {} } = loadLayout();
  for (const [id, s] of Object.entries(size)) { const el = $(id); if (!el) continue; if (s.w) el.style.width = s.w; if (s.h) el.style.minHeight = s.h; }
}

function applyArrange() {
  const on = $("ui_customise") && $("ui_customise").checked;
  for (const id of arrangeIds()) {
    const el = $(id);
    el.classList.toggle("arranging", on);
    el.draggable = on;
    el.ondragstart = on ? onDragStart : null;
    el.ondragover = on ? onDragOver : null;
    el.ondrop = on ? onDrop : null;
    el.ondragend = on ? () => { dragging = null; } : null;
  }
  if (on && !applyArrange.observer) {
    applyArrange.observer = new ResizeObserver(es => { if ($("ui_customise").checked) for (const e of es) onResized(e.target); });
    for (const id of arrangeIds()) applyArrange.observer.observe($(id));
    // the browser can deliver a resize notice after the drag has ended (and holds them back
    // entirely while the page is in a hidden tab), so read the size here rather than wait for it
    document.addEventListener("pointerdown", e => {
      const el = e.target.closest && e.target.closest(".arranging");
      const canvas = el && el.querySelector("canvas");
      if (canvas) el._chrome = el.getBoundingClientRect().height - canvas.getBoundingClientRect().height;
      if (el && el.style.minHeight) { el.style.height = el.getBoundingClientRect().height + "px"; el.style.minHeight = ""; }
    }, true);
    document.addEventListener("pointerup", () => {
      for (const el of document.querySelectorAll(".arranging")) {
        if (!el.style.width && !el.style.height) continue;
        onResized(el);
        // where a slider governs the size (every tile's width, a chart's height), the part gives
        // its own up, so the one you dragged doesn't end up out of step with the rest
        const w = el.id.startsWith("tile_") || el.id === "panel_curve" || el.id === "panel_shape";
        const h = el.id.startsWith("trend") || el.id === "panel_curve";
        if ((w && el.style.width) || (h && el.style.height)) {
          const l = loadLayout(); l.size = l.size || {}; l.size[el.id] = l.size[el.id] || {};
          if (w) { el.style.width = ""; l.size[el.id].w = null; }
          if (h) { el.style.height = ""; l.size[el.id].h = null; }
          saveLayout(l);
        }
        if (el.style.height) { el.style.minHeight = el.style.height; el.style.height = ""; }
      }
    });
  }
}

function applyUI(save = true) {
  const cur = {};
  for (const [k, [prop, , show, cssv]] of Object.entries(UI)) {
    const el = $("ui_" + k); if (!el) continue;
    const v = parseFloat(el.value); cur[k] = v;
    if (prop) document.documentElement.style.setProperty(prop, cssv(v));
    $(`ui_${k}_v`).textContent = show(v);
  }
  cur.hidden = [...hidden];
  if (save) { try { localStorage.setItem("pm5_display", JSON.stringify(cur)); } catch { /* private mode */ } }
  applyHidden();
  applyArrange();
  render();
}
(function initUI() {
  const saved = loadUI();
  for (const [k, [, dflt]] of Object.entries(UI)) { const el = $("ui_" + k); if (!el) continue; el.value = saved[k] ?? dflt; el.addEventListener("input", () => applyUI()); }
  for (const id of saved.hidden || (PHONE ? allParts().map(([id]) => id).filter(id => !PHONE_SHOWN.has(id)) : [])) hidden.add(id);
  applyOrder(); applySizes();
  $("ui_parts").innerHTML = partGroups().map(([g, items]) =>
    `<div class="pgroup"><b>${g}</b>${items.map(([id, l]) => `<label><input type="checkbox" data-part="${id}"> ${l}</label>`).join("")}</div>`).join("");
  $("ui_parts").addEventListener("change", e => {
    const cb = e.target.closest("input[data-part]"); if (!cb) return;
    if (cb.checked) hidden.delete(cb.dataset.part); else hidden.add(cb.dataset.part);
    applyUI();
  });
  $("ui_customise").addEventListener("change", () => applyUI());
  $("ui_showall").addEventListener("click", () => { hidden.clear(); applyUI(); });
  $("ui_reset").addEventListener("click", () => {
    try { localStorage.removeItem("pm5_display"); localStorage.removeItem("pm5_layout"); } catch { /* private mode */ }
    location.reload();          // the page as written, or the phone's starting layout
  });
  applyUI(false);
})();
$("src").addEventListener("change", () => { srcChosen = true; render(); });
$("refsel").addEventListener("change", () => { rememberChoices(); render(); });
$("school").addEventListener("change", () => { rememberChoices(); render(); });
$("bands").addEventListener("change", () => { rememberChoices(); render(); });
$("smooth").addEventListener("change", () => { rememberChoices(); render(); });
$("mass").value = massKg() ?? "";
$("mass").addEventListener("change", () => { setMassKg(parseFloat($("mass").value)); if ($("fit_mass")) $("fit_mass").value = $("mass").value; render(); });
$("saveref").addEventListener("click", () => {
  const series = strokesWithCurves().map(s => metrics(pts(s))).filter(Boolean); const avg = meanCurve(series.map(m => m.norm));
  if (!avg) { alert("No force curves yet in this session."); return; }
  localStorage.setItem("pm5_my_reference", JSON.stringify(avg)); $("refsel").value = "mine";
  $("banner").textContent = `saved the average of ${series.length} strokes as your reference`; render();
});

// ---------- the event handlers the session feeds ----------
export const H = {
  snapshot: d => { S.hrSeen = S.here = null; S.viewing = false; S.strokes.clear(); d.strokes.forEach(s => S.strokes.set(s.stroke_count, s)); S.status = d.status || {}; S.summary = d.summary || {};
    S.splits.clear(); (d.splits || []).forEach(sp => S.splits.set(sp.split_number, sp)); },
  split: d => { S.splits.set(d.split_number, { ...d }); },
  reset: d => { S.strokes.clear(); S.splits.clear(); S.status = {}; S.summary = {}; S.hrSeen = S.here = null; S.viewing = false; $("banner").textContent = d && d.replay ? `replaying ${d.replay}` : ""; },
  device: d => { S.device = d; $("banner").textContent = `${d.name || "PM5"}${d.firmware_rev ? " · firmware " + d.firmware_rev : ""}${d.workout ? " · " + d.workout : ""}`; },
  status: d => { S.status = d; S.here = herePoint(S.here, d); if (d.hr) S.hrSeen = { hr: d.hr, at: Date.now() }; },
  stroke: d => { S.strokes.set(d.stroke_count, d); },
  stroke_update: d => { const s = S.strokes.get(d.stroke_count); if (s) Object.assign(s, d); },
  curve: d => { const s = S.strokes.get(d.stroke_count); if (s) s[d.key] = d.points; },
  summary: d => { S.summary = d; },
  new_piece: () => { $("banner").textContent = "a new piece started on the PM5: the last one has been saved"; },
  ended: d => { $("banner").textContent = `session ${d.session} saved in this browser`; },
};
