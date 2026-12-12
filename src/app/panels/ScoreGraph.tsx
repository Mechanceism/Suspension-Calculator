/**
 * The optimize loop's score over time (round 10, L4): every design the loop drove through the tests (a dot), and
 * the design it kept as a step line — lower is better. Hover for a point's time and score.
 * L4c: *Kept* scales the graph to the kept line (tried designs far off it — a step that failed, hundreds of points
 * worse — show as a mark at the edge, their score on hover); *All* shows every point.
 * L4j: *Log* puts the score on a log scale (log₁₀(1 + score ÷ 0.1): a drop from 100 to 3 leaves the small gains after it
 * readable); clicking a point zooms the graph to start there (*From … ✕* goes back to the whole run).
 */
import { useState, type PointerEvent } from 'react';
import type { ScorePoint } from '../testOptimize';
import { niceStep } from './PowertrainChart';

const W = 300;
const H = 110;
const PAD = { l: 42, r: 10, t: 14, b: 20 };
const KEPT = '#5b9cf5'; // (the app's accent)
const TRIED = '#8a93a3'; // (the muted ink: a tried design the loop didn't keep)

export type ScoreView = 'kept' | 'all';
const VIEW_KEY = 'susp.scoreGraphView';
const loadView = (): ScoreView => {
  try { return localStorage.getItem(VIEW_KEY) === 'all' ? 'all' : 'kept'; } catch { return 'kept'; }
};

/**
 * The score axis: `all` from every point; `kept` from the kept designs, with room around them (a quarter of their
 * spread, at least 0.5 % of the score) so the tried designs near the line show. Rounded out to the tick step.
 */
export function scoreRange(points: ScorePoint[], view: ScoreView): { y0: number; y1: number; step: number } {
  const kept = points.filter((p) => p.kept);
  const use = view === 'kept' && kept.length ? kept : points;
  let lo = Math.min(...use.map((p) => p.score)), hi = Math.max(...use.map((p) => p.score));
  if (view === 'kept' && kept.length) {
    const pad = Math.max((hi - lo) * 0.25, Math.abs(hi) * 0.005, 1e-3);
    lo -= pad; hi += pad;
  }
  const step = niceStep(Math.max(hi - lo, 1e-3));
  const y0 = Math.floor(lo / step) * step;
  return { y0, y1: Math.max(Math.ceil(hi / step) * step, y0 + step), step };
}

const LOG_KEY = 'susp.scoreGraphLog';
const loadLog = () => { try { return localStorage.getItem(LOG_KEY) === '1'; } catch { return false; } };

/**
 * The log scale's map and its inverse: log₁₀(1 + score ÷ 0.1) — a log scale down to a tenth of a point, and 0 stays
 * 0 (scores are ≥ 0; a negative one mirrored).
 */
const LOG_C = 0.1;
export const logOf = (y: number) => Math.sign(y) * Math.log10(1 + Math.abs(y) / LOG_C);
export const unLog = (v: number) => Math.sign(v) * (10 ** Math.abs(v) - 1) * LOG_C;

/** The score axis as drawn: the map from a score to the axis, the axis' ends (mapped), its ticks (scores). */
export interface ScoreAxis { f: (y: number) => number; y0: number; y1: number; ticks: number[]; digits: number }

/**
 * L4j: the axis linear (as `scoreRange`) or log. Log: the ends from the scores (Kept view: with room around the kept
 * line, 8 % of its spread on the log scale); ticks at 0 and 1, 2, 5 × 10ⁿ (only the powers of ten when there
 * are many), or linear ticks when the range is too narrow for them.
 */
export function scoreAxis(points: ScorePoint[], view: ScoreView, log: boolean): ScoreAxis {
  if (!log) {
    const { y0, y1, step } = scoreRange(points, view);
    const ticks: number[] = [];
    for (let y = y0; y <= y1 + step * 1e-6; y += step) ticks.push(y);
    return { f: (y) => y, y0, y1, ticks, digits: step < 1 ? Math.min(3, Math.ceil(-Math.log10(step))) : 0 };
  }
  const kept = points.filter((p) => p.kept);
  const use = view === 'kept' && kept.length ? kept : points;
  let lo = Math.min(...use.map((p) => logOf(p.score))), hi = Math.max(...use.map((p) => logOf(p.score)));
  const pad = Math.max((hi - lo) * (view === 'kept' && kept.length ? 0.08 : 0.02), 0.002);
  lo = Math.max(lo - pad, Math.min(lo, 0)); hi += pad;
  const inside = (y: number) => logOf(y) >= lo - 1e-9 && logOf(y) <= hi + 1e-9;
  const cands = [0];
  for (let k = -2; k <= 7; k++) for (const m of [1, 2, 5]) cands.push(m * 10 ** k);
  let ticks = cands.filter(inside);
  if (ticks.length > 7) ticks = ticks.filter((y) => y === 0 || Math.abs(Math.log10(y) - Math.round(Math.log10(y))) < 1e-9);
  let digits = 0;
  if (ticks.length < 3) {
    // Too narrow for log ticks: nice linear ones between the ends.
    const a = unLog(lo), b = unLog(hi);
    const step = niceStep(Math.max(b - a, 1e-6));
    ticks = [];
    for (let y = Math.ceil(a / step) * step; y <= b + step * 1e-6; y += step) ticks.push(y);
    digits = step < 1 ? Math.min(3, Math.ceil(-Math.log10(step))) : 0;
  } else digits = ticks.some((y) => y > 0 && y < 1) ? 2 : 0;
  return { f: logOf, y0: lo, y1: hi, ticks, digits };
}

/**
 * L4j: the points from a time on (a click on a point zooms there): those at or after it, with the design kept
 * then carried to the start (the kept line runs from it).
 */
export function pointsFrom(points: ScorePoint[], from: number): ScorePoint[] {
  if (!(from > 0)) return points;
  const before = points.filter((p) => p.kept && p.t < from).at(-1);
  const after = points.filter((p) => p.t >= from);
  return before && !after.some((p) => p.kept && p.t === from) ? [{ ...before, t: from }, ...after] : after;
}

export function ScoreGraph({ points, now }: { points: ScorePoint[]; /** While running: the time so far (s), the line runs to it. */ now?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [view, setViewState] = useState<ScoreView>(loadView);
  const setView = (v: ScoreView) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  const [log, setLogState] = useState(loadLog);
  const setLog = (on: boolean) => { setLogState(on); try { localStorage.setItem(LOG_KEY, on ? '1' : '0'); } catch { /* private mode */ } };
  const [fromState, setFrom] = useState(0);
  if (!points.length) return null;
  const tEnd = Math.max(now ?? 0, ...points.map((p) => p.t));
  // (A zoom past the end, e.g. a new run: the whole run.)
  const from = fromState > 0 && fromState < tEnd ? fromState : 0;
  const all = points;
  points = pointsFrom(all, from);
  const minutes = tEnd > 120;
  const tx = (t: number) => (minutes ? t / 60 : t);
  const x0 = tx(from), x1 = Math.max(tx(tEnd), x0 + (minutes ? 0.1 : 1));
  const { f, y0, y1, ticks: yticks, digits: yDigits } = scoreAxis(points, view, log);
  const sx = (x: number) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((f(y) - y0) / (y1 - y0)) * (H - PAD.t - PAD.b);
  // Off the axis (Kept view): drawn at the edge.
  const tol = (y1 - y0) * 1e-6;
  const off = (y: number) => (f(y) > y1 + tol ? 1 : f(y) < y0 - tol ? -1 : 0);
  const cy = (y: number) => H - PAD.b - ((Math.min(y1, Math.max(y0, f(y))) - y0) / (y1 - y0)) * (H - PAD.t - PAD.b);
  const xs = niceStep(x1 - x0);
  const xticks: number[] = [];
  for (let x = Math.ceil(x0 / xs) * xs; x <= x1 + xs * 1e-6; x += xs) xticks.push(x);
  // The kept design's score as a step line: flat until the loop keeps another, on to the end.
  const kept = points.filter((p) => p.kept);
  let line = '';
  kept.forEach((p, i) => {
    line += i === 0 ? `M${sx(tx(p.t)).toFixed(1)},${cy(p.score).toFixed(1)}` : `H${sx(tx(p.t)).toFixed(1)}V${cy(p.score).toFixed(1)}`;
  });
  if (kept.length) line += `H${sx(x1).toFixed(1)}`;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * W, my = ((e.clientY - r.top) / r.height) * H;
    let best = 0, bd = Infinity;
    points.forEach((p, i) => { const d = Math.hypot(sx(tx(p.t)) - mx, (cy(p.score) - my) * 0.5); if (d < bd) { bd = d; best = i; } });
    setHover(best);
  };
  // L4j: a click zooms to start at the point hovered (the kept design carried to it is the zoom's own start).
  const onClick = () => { const p = hover !== null ? points[hover] : null; if (p && p.t > from) setFrom(p.t); };
  const h = hover !== null ? points[hover] : null;
  const tipW = 172, tipH = 26;
  const tipX = h ? (sx(tx(h.t)) > W / 2 ? sx(tx(h.t)) - tipW - 6 : sx(tx(h.t)) + 6) : 0;
  const tipY = h && cy(h.score) < (PAD.t + H - PAD.b) / 2 ? H - PAD.b - tipH - 2 : PAD.t;
  const best = Math.min(...all.map((p) => p.score));
  const hidden = points.filter((p) => off(p.score) !== 0).length;
  // A tried design off the axis: a caret at the edge, pointing the way it lies.
  const caret = (x: number, side: number) => {
    const y = side > 0 ? PAD.t : H - PAD.b;
    return side > 0 ? `M${x - 4},${y + 5}L${x},${y - 1}L${x + 4},${y + 5}Z` : `M${x - 4},${y - 5}L${x},${y + 1}L${x + 4},${y - 5}Z`;
  };
  return (
    <figure className="chart pt-chart score-graph">
      <figcaption>
        Score over time
        <span className="pt-legend">
          <span><i style={{ background: KEPT }} />Design kept</span>
          <span><i className="dot" style={{ background: TRIED }} />Tried</span>
        </span>
      </figcaption>
      <div className="score-graph-head">
        <span className="small-text muted">Lower is better · best {best.toFixed(2)} · {all.length} design{all.length === 1 ? '' : 's'} driven{hidden ? ` · ${hidden} off the scale (▲▼)` : ''}</span>
        <span className="score-view" role="group" aria-label="Score axis">
          {from > 0 && <button type="button" className="chip on score-from" onClick={() => setFrom(0)} title="Show the whole run again">From {minutes ? `${(from / 60).toFixed(1)} min` : `${from.toFixed(0)} s`} ✕</button>}
          <button type="button" className={`chip${log ? ' on' : ''}`} aria-pressed={log} onClick={() => setLog(!log)} title="Log scale: a big drop early on doesn't flatten the small gains after it">Log</button>
          <button type="button" className={`chip${view === 'kept' ? ' on' : ''}`} aria-pressed={view === 'kept'} onClick={() => setView('kept')} title="Scale to the kept design's line (tried designs far off it show as marks at the edge)">Kept</button>
          <button type="button" className={`chip${view === 'all' ? ' on' : ''}`} aria-pressed={view === 'all'} onClick={() => setView('all')} title="Full scale: every design tried">All</button>
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="The optimize loop's score over time: each design tried, and the design kept" onPointerMove={onMove} onPointerLeave={() => setHover(null)} onClick={onClick} style={{ cursor: 'zoom-in' }}>
        {yticks.map((y) => (
          <g key={`y${y}`}>
            <line className="grid" x1={PAD.l} x2={W - PAD.r} y1={sy(y)} y2={sy(y)} />
            <text className="tick" x={PAD.l - 4} y={sy(y) + 3} textAnchor="end">{y.toFixed(yDigits)}</text>
          </g>
        ))}
        {xticks.map((x) => <text key={`x${x}`} className="tick" x={sx(x)} y={H - 6} textAnchor="middle">{x.toFixed(xs < 1 ? 1 : 0)}</text>)}
        <text className="tick" x={W - PAD.r} y={PAD.t - 4} textAnchor="end">{minutes ? 'min' : 's'}</text>
        <line className="axis" x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} />
        {points.filter((p) => !p.kept).map((p, i) => (off(p.score)
          ? <path key={`t${i}`} className="pt-off" d={caret(sx(tx(p.t)), off(p.score))} style={{ fill: TRIED }} />
          : <circle key={`t${i}`} className="pt-dot" cx={sx(tx(p.t))} cy={sy(p.score)} r={4} style={{ fill: TRIED }} />))}
        {line && <path className="pt-line" d={line} style={{ stroke: KEPT }} />}
        {kept.map((p, i) => <circle key={`k${i}`} className="pt-dot" cx={sx(tx(p.t))} cy={cy(p.score)} r={4} style={{ fill: KEPT }} />)}
        {h && (
          <g pointerEvents="none">
            <line className="cursor" x1={sx(tx(h.t))} x2={sx(tx(h.t))} y1={PAD.t} y2={H - PAD.b} />
            <rect className="pt-tip" x={tipX} y={tipY} width={tipW} height={tipH} rx={4} />
            <text className="pt-tip-text" x={tipX + 6} y={tipY + 11}>{minutes ? `${(h.t / 60).toFixed(1)} min` : `${h.t.toFixed(0)} s`} · score {h.score.toFixed(2)}</text>
            <text className="pt-tip-text" x={tipX + 6} y={tipY + 22}>{h.kept ? 'kept' : 'tried, not kept'}{h.t > from ? ' · click: zoom from here' : ''}</text>
          </g>
        )}
      </svg>
    </figure>
  );
}
