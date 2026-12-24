// Rowing against an earlier row or a steady pace, on the page: the choice under Today's row (or
// under "Set up the PM5" on the classic page), the tile while rowing, and the force-curve card when
// the row ends. The maths is in against.js. The choice is worked out when it is made, so the row
// named under it is the row followed, and a finished row never becomes its own opponent.
import * as A from "./against.js";
import * as C from "./csafe.js";
import { pieceOf } from "./progress.js";

const KEY = "pm5_against", LISTED = 12;   // rows offered by name
const load = () => { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch { return {}; } };

export class AgainstUI {
  /** S: the dashboard's state. listSessions(): the saved rows. named(): the workouts by name. */
  constructor({ $, S, render, listSessions, named }) {
    Object.assign(this, { $, S, render, listSessions, named });
    this.boat = null; this.suspended = false; this.sessions = []; this.turn = 0; this.curves = null;
    const saved = load();
    this.who = saved.who || "";
    $("ag_pace").value = saved.pace || ""; $("ag_show").value = saved.show === "effort" ? "effort" : "metres";
    $("ag_who").addEventListener("change", () => { this.who = $("ag_who").value; this.save(); this.resolve(); });
    $("ag_pace").addEventListener("input", () => { this.save(); this.resolve(); });
    $("ag_show").addEventListener("change", () => { this.save(); this.resolve(); });
    for (const id of ["wo_spec", "wo_named"]) for (const ev of ["input", "change"]) $(id).addEventListener(ev, () => this.resolve());
    for (const r of document.querySelectorAll('input[name="flow_kind"]')) r.addEventListener("change", () => this.resolve());
    window.addEventListener("pm5:finished", ({ detail }) => this.finished(detail));
    new ResizeObserver(() => this.draw()).observe($("cmp_curve"));   // it has no size until its screen is shown
  }
  save() { try { localStorage.setItem(KEY, JSON.stringify({ who: this.who, pace: this.$("ag_pace").value, show: this.$("ag_show").value })); } catch { /* private window */ } }

  /** "just", "piece" or "guided". The classic page has no such choice: a typed piece is a piece. */
  kind() {
    const r = document.querySelector('input[name="flow_kind"]:checked');
    return r ? r.value : this.$("wo_spec").value.trim() ? "piece" : "just";
  }
  /** The piece in the set-up box: {piece} for a distance or a time, {why} for anything else. */
  typed() {
    const text = this.$("wo_spec").value.trim();
    if (!text) return { why: "Set the piece above to find your earlier rows of it." };
    let desc; try { desc = C.describe(C.parseSpec(text, this.named())); } catch { return { why: "Set the piece above to find your earlier rows of it." }; }
    const piece = pieceOf({ workout: desc });
    return piece ? { piece } : { why: "Only a single distance or time can be rowed against an earlier row, not intervals or calories." };
  }

  /** Read the saved rows again, then work out the choice. The row that has just been saved may now
   *  be the last one, so if it is still on the rowing screen it is from here on a saved row being
   *  looked at, not one being rowed. */
  async refresh() {
    if (this.over && this.S.strokes.get(this.over.stroke_count) === this.over) this.S.viewing = true;
    this.over = null;
    try { this.sessions = A.rowables(await this.listSessions()); } catch { this.sessions = []; }
    this.resolve();
  }

  resolve() {
    const $ = this.$, kind = this.kind(), sel = $("ag_who"), note = $("ag_note");
    $("against").hidden = kind === "guided";
    // the list: a row picked by name that has since been deleted falls back to nobody
    if (this.who && !["last", "best", "pace"].includes(this.who) && !this.sessions.some(s => s.started === this.who)) this.who = "";
    const opt = (value, text) => { const o = document.createElement("option"); o.value = value; o.textContent = text; return o; };
    const list = [opt("", "nobody"), opt("last", kind === "piece" ? "my last row of this piece" : "my last row"), opt("best", "my best row of this piece"), opt("pace", "a steady pace")];
    list[1].disabled = !this.sessions.length; list[2].disabled = !this.sessions.length || kind !== "piece";
    if (this.sessions.length) {
      const g = document.createElement("optgroup"); g.label = "one of my rows";
      const rows = this.sessions.slice(0, LISTED), picked = this.sessions.find(s => s.started === this.who);
      if (picked && !rows.includes(picked)) rows.push(picked);
      g.append(...rows.map(s => opt(s.started, A.describeRow(s)))); list.push(g);
    }
    sel.replaceChildren(...list); sel.value = this.who;
    $("ag_pace_l").hidden = this.who !== "pace";
    $("ag_show_l").hidden = !this.who || this.who === "pace";
    this.boat = null; let say = "";
    if (kind === "guided" || !this.who) { /* nobody */ }
    else if (this.who === "pace") {
      const p = A.parsePace($("ag_pace").value);
      if (p) this.boat = A.paceBoat(p); else say = "Type a pace per 500 m, such as 2:05.";
    } else {
      const t = kind === "piece" ? this.typed() : {}, byRule = this.who === "last" || this.who === "best";
      if (byRule && t.why) say = t.why;
      else if (this.who === "best" && !t.piece) say = "Your best row needs a set piece: choose \"Set a piece on the monitor\".";
      else {
        const s = A.pick(this.sessions, this.who, t.piece || null);
        if (!s) say = !t.piece ? "No saved row to row against yet." : this.who === "best" ? `No finished row of ${t.piece.name} is saved here yet.` : `No row of ${t.piece.name} is saved here yet.`;
        else { this.boat = A.rowBoat(s); say = [byRule ? A.describeRow(s) : "", this.show() === "effort" && !s.strokes.some(x => x.hr) ? "That row has no heart rate, so only its watts can be compared." : ""].filter(Boolean).join(". "); }   // a row picked by name is described in the list
      }
    }
    note.textContent = say;
    this.render();
  }
  show() { return this.$("ag_show").value; }

  /** The rowing screen's tile, or null for none: nobody chosen, a guided session (which sets its own
   *  targets), intervals (whose clock restarts), or a saved row being looked at. */
  tile() {
    const S = this.S;
    if (!this.boat || this.suspended || S.viewing || A.isIntervals(S.status.workout_type)) return null;
    // once the piece has ended the monitor goes back to its menu and its clock to zero
    const here = S.summary.distance_m != null ? { t: S.summary.elapsed_s, d: S.summary.distance_m } : S.here;
    return A.tileText(this.boat, this.show(), { here, strokes: [...S.strokes.values()], drag: S.status.drag_factor });
  }

  /** The card on the Finished screen (a panel on the classic page). */
  async finished({ data, replay }) {
    const $ = this.$, boat = this.suspended || data.guided ? null : this.boat, turn = ++this.turn;
    this.over = data.strokes[0] || null;
    $("cmp_card").hidden = true; this.curves = null;
    let saved = []; try { saved = replay ? [] : await this.listSessions(); } catch { /* no storage: the row on its own */ }
    if (turn !== this.turn) return;   // another row has finished meanwhile
    const r = A.compareRow(data, saved, boat && boat.sess), lines = r ? r.lines : [];
    const result = boat && !(boat.kind === "row" && this.show() === "effort") ? A.resultText(boat, data) : null;
    if (!r && !result) return;
    $("cmp_title").textContent = r ? r.title : `Against ${boat.long}`;
    $("cmp_text").replaceChildren(...[result, ...lines].filter(Boolean).map(t => { const p = document.createElement("p"); p.textContent = t; return p; }));
    this.curves = r; $("cmp_curve").hidden = $("cmp_legend").hidden = !r;
    if (r) $("cmp_legend").replaceChildren(...r.curves.map((c, i) => { const s = document.createElement("span"), k = document.createElement("i"); k.className = i ? "swatch dash" : "swatch"; k.style.borderColor = `var(--${i ? "s2" : "s1"})`; s.append(k, c.label); return s; }));
    $("cmp_card").hidden = false;
    this.draw();
  }

  draw() {
    const c = this.$("cmp_curve"), w = c.clientWidth, h = c.clientHeight; if (!this.curves || !w || !h) return;
    const dpr = window.devicePixelRatio || 1, g = c.getContext("2d"), css = v => getComputedStyle(document.documentElement).getPropertyValue(v).trim();
    c.width = w * dpr; c.height = h * dpr; g.setTransform(dpr, 0, 0, dpr, 0, 0);
    const size = Math.round(11 * (parseFloat(css("--text")) || 1)), pad = { l: size * 3 + 8, r: 14, t: 10, b: size * 3 + 8 }, pw = w - pad.l - pad.r, ph = h - pad.t - pad.b;
    const top = 1.08 * Math.max(...this.curves.curves.flatMap(x => x.curve)), X = i => pad.l + i / 100 * pw, Y = f => pad.t + ph - f / top * ph;
    g.font = `${size}px -apple-system, sans-serif`; g.fillStyle = css("--ink3"); g.strokeStyle = css("--grid"); g.lineWidth = 1;
    g.textAlign = "right"; for (let f = 0; f <= top; f += top > 120 ? 50 : 25) { g.beginPath(); g.moveTo(pad.l, Y(f)); g.lineTo(w - pad.r, Y(f)); g.stroke(); g.fillText(`${f}`, pad.l - 6, Y(f) + size / 3); }
    g.textAlign = "center"; for (let p = 0; p <= 100; p += 20) g.fillText(`${p}%`, X(p), pad.t + ph + size + 5);
    g.fillText(this.curves.key === "force_curve_v2" ? "share of the handle's travel" : "share of the drive's time", pad.l + pw / 2, h - 5);
    g.save(); g.translate(size, pad.t + ph / 2); g.rotate(-Math.PI / 2); g.fillText("force (lbf)", 0, 0); g.restore();
    this.curves.curves.map((x, i) => [x.curve, i]).reverse().forEach(([curve, i]) => {   // this row on top
      g.setLineDash(i ? [6, 5] : []); g.strokeStyle = css(i ? "--s2" : "--s1"); g.lineWidth = i ? 2 : 3;
      g.beginPath(); curve.forEach((v, k) => (k ? g.lineTo(X(k), Y(v)) : g.moveTo(X(k), Y(v)))); g.stroke();
    });
    g.setLineDash([]);
  }
}
