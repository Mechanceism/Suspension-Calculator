/**
 * The optimize loop's score over time (round 10, L4): every design the loop drove through the tests (a dot), and
 * the design it kept as a step line — lower is better. Hover for a point's time and score.
 * L4c: *Kept* scales the graph to the kept line (tried designs far off it — a step that failed, hundreds of points
 * worse — show as a mark at the edge, their score on hover); *All* shows every point.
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

export function ScoreGraph({ points, now }: { points: ScorePoint[]; /** While running: the time so far (s), the line runs to it. */ now?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const [view, setViewState] = useState<ScoreView>(loadView);
  const setView = (v: ScoreView) => { setViewState(v); try { localStorage.setItem(VIEW_KEY, v); } catch { /* private mode */ } };
  if (!points.length) return null;
  const tEnd = Math.max(now ?? 0, ...points.map((p) => p.t));
  const minutes = tEnd > 120;
  const tx = (t: number) => (minutes ? t / 60 : t);
  const x0 = 0, x1 = Math.max(tx(tEnd), minutes ? 0.1 : 1);
  const { y0, y1, step: ys } = scoreRange(points, view);
  const sx = (x: number) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - y0) / (y1 - y0)) * (H - PAD.t - PAD.b);
  // Off the axis (Kept view): drawn at the edge.
  const off = (y: number) => (y > y1 + ys * 1e-6 ? 1 : y < y0 - ys * 1e-6 ? -1 : 0);
  const cy = (y: number) => sy(Math.min(y1, Math.max(y0, y)));
  const yticks: number[] = [];
  for (let y = y0; y <= y1 + ys * 1e-6; y += ys) yticks.push(y);
  const xs = niceStep(x1 - x0);
  const xticks: number[] = [];
  for (let x = 0; x <= x1 + xs * 1e-6; x += xs) xticks.push(x);
  const yDigits = ys < 1 ? Math.min(3, Math.ceil(-Math.log10(ys))) : 0;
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
  const h = hover !== null ? points[hover] : null;
  const tipW = 132, tipH = 26;
  const tipX = h ? (sx(tx(h.t)) > W / 2 ? sx(tx(h.t)) - tipW - 6 : sx(tx(h.t)) + 6) : 0;
  const tipY = h && cy(h.score) < (PAD.t + H - PAD.b) / 2 ? H - PAD.b - tipH - 2 : PAD.t;
  const best = Math.min(...points.map((p) => p.score));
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
        <span className="small-text muted">Lower is better · best {best.toFixed(2)} · {points.length} design{points.length === 1 ? '' : 's'} driven{hidden ? ` · ${hidden} off the scale (▲▼)` : ''}</span>
        <span className="score-view" role="group" aria-label="Score axis">
          <button type="button" className={`chip${view === 'kept' ? ' on' : ''}`} aria-pressed={view === 'kept'} onClick={() => setView('kept')} title="Scale to the kept design's line (tried designs far off it show as marks at the edge)">Kept</button>
          <button type="button" className={`chip${view === 'all' ? ' on' : ''}`} aria-pressed={view === 'all'} onClick={() => setView('all')} title="Full scale: every design tried">All</button>
        </span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="The optimize loop's score over time: each design tried, and the design kept" onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {yticks.map((y) => (
          <g key={y}>
            <line className="grid" x1={PAD.l} x2={W - PAD.r} y1={sy(y)} y2={sy(y)} />
            <text className="tick" x={PAD.l - 4} y={sy(y) + 3} textAnchor="end">{y.toFixed(yDigits)}</text>
          </g>
        ))}
        {xticks.map((x) => <text key={x} className="tick" x={sx(x)} y={H - 6} textAnchor="middle">{x.toFixed(xs < 1 ? 1 : 0)}</text>)}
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
            <text className="pt-tip-text" x={tipX + 6} y={tipY + 22}>{h.kept ? 'kept' : 'tried, not kept'}</text>
          </g>
        )}
      </svg>
    </figure>
  );
}
