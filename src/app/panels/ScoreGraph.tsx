/**
 * The optimize loop's score over time (round 10, L4): every design the loop drove through the tests (a dot), and
 * the design it kept as a step line — lower is better. Hover for a point's time and score.
 */
import { useState, type PointerEvent } from 'react';
import type { ScorePoint } from '../testOptimize';
import { niceStep } from './PowertrainChart';

const W = 300;
const H = 110;
const PAD = { l: 42, r: 10, t: 14, b: 20 };
const KEPT = '#5b9cf5'; // (the app's accent)
const TRIED = '#8a93a3'; // (the muted ink: a tried design the loop didn't keep)

export function ScoreGraph({ points, now }: { points: ScorePoint[]; /** While running: the time so far (s), the line runs to it. */ now?: number }) {
  const [hover, setHover] = useState<number | null>(null);
  if (!points.length) return null;
  const tEnd = Math.max(now ?? 0, ...points.map((p) => p.t));
  const minutes = tEnd > 120;
  const tx = (t: number) => (minutes ? t / 60 : t);
  const x0 = 0, x1 = Math.max(tx(tEnd), minutes ? 0.1 : 1);
  const sMin = Math.min(...points.map((p) => p.score)), sMax = Math.max(...points.map((p) => p.score));
  const ys = niceStep(Math.max(sMax - sMin, 1e-3));
  const y0 = Math.floor(sMin / ys) * ys, y1 = Math.max(Math.ceil(sMax / ys) * ys, y0 + ys);
  const sx = (x: number) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - y0) / (y1 - y0)) * (H - PAD.t - PAD.b);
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
    line += i === 0 ? `M${sx(tx(p.t)).toFixed(1)},${sy(p.score).toFixed(1)}` : `H${sx(tx(p.t)).toFixed(1)}V${sy(p.score).toFixed(1)}`;
  });
  if (kept.length) line += `H${sx(x1).toFixed(1)}`;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - r.left) / r.width) * W, my = ((e.clientY - r.top) / r.height) * H;
    let best = 0, bd = Infinity;
    points.forEach((p, i) => { const d = Math.hypot(sx(tx(p.t)) - mx, (sy(p.score) - my) * 0.5); if (d < bd) { bd = d; best = i; } });
    setHover(best);
  };
  const h = hover !== null ? points[hover] : null;
  const tipW = 132, tipH = 26;
  const tipX = h ? (sx(tx(h.t)) > W / 2 ? sx(tx(h.t)) - tipW - 6 : sx(tx(h.t)) + 6) : 0;
  const tipY = h && sy(h.score) < (PAD.t + H - PAD.b) / 2 ? H - PAD.b - tipH - 2 : PAD.t;
  const best = Math.min(...points.map((p) => p.score));
  return (
    <figure className="chart pt-chart score-graph">
      <figcaption>
        Score over time
        <span className="pt-legend">
          <span><i style={{ background: KEPT }} />Design kept</span>
          <span><i className="dot" style={{ background: TRIED }} />Tried</span>
        </span>
      </figcaption>
      <div className="small-text muted">Lower is better · best {best.toFixed(2)} · {points.length} design{points.length === 1 ? '' : 's'} driven</div>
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
        {points.filter((p) => !p.kept).map((p, i) => <circle key={`t${i}`} className="pt-dot" cx={sx(tx(p.t))} cy={sy(p.score)} r={4} style={{ fill: TRIED }} />)}
        {line && <path className="pt-line" d={line} style={{ stroke: KEPT }} />}
        {kept.map((p, i) => <circle key={`k${i}`} className="pt-dot" cx={sx(tx(p.t))} cy={sy(p.score)} r={4} style={{ fill: KEPT }} />)}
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
