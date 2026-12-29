/**
 * Round 18, S3: what the lap responds to. The optimize loop logs every try's change in each design's
 * characteristics (camber gain, roll center, …) and in the score / lap time; this fits a line through the origin
 * for each characteristic, ranks them by correlation (the table), and plots the strongest four (small multiples:
 * Δcharacteristic across, Δscore or Δlap time up; kept tries filled, the rest rings; hover a dot for its move).
 */
import { useMemo, useState, type PointerEvent } from 'react';
import { Hint } from './info';
import type { MoveRecord } from '../testOptimize';
import { HELD_META, responseSlopes, type ResponseSlope } from '../../core/optimize/characteristicMoves';
import { niceStep } from './PowertrainChart';

const W = 150;
const H = 112;
const PAD = { l: 34, r: 6, t: 6, b: 18 };
const INK = '#5b9cf5'; // (the app's accent: one series; kept vs tried is told by the shape, filled vs ring)
const SHOWN = 4;

type Measure = 'score' | 'time';
const UNIT_OF = new Map(Object.values(HELD_META).map((m) => [m.label, m.unit]));
/** "fl Camber gain" → its unit ("°/100 mm"). */
export const unitOfKey = (key: string) => UNIT_OF.get(key.slice(key.indexOf(' ') + 1)) ?? '';

const fmtN = (v: number, d = 2) => (Math.abs(v) >= 100 ? v.toFixed(0) : Math.abs(v) >= 1 ? v.toFixed(Math.min(d, 1)) : v.toPrecision(2));

function axisOf(vals: number[]) {
  let lo = Math.min(0, ...vals), hi = Math.max(0, ...vals);
  if (!(hi - lo > 1e-12)) { lo -= 1; hi += 1; }
  const step = niceStep((hi - lo) / 1.5);
  return { lo: Math.floor(lo / step) * step, hi: Math.ceil(hi / step) * step, step };
}

function Scatter({ fit, recs, measure }: { fit: ResponseSlope; recs: MoveRecord[]; measure: Measure }) {
  const [hover, setHover] = useState<number | null>(null);
  const pts = recs
    .map((r) => ({ x: r.dc[fit.key], y: measure === 'score' ? r.dScore : r.dTime, r }))
    .filter((p): p is { x: number; y: number; r: MoveRecord } => p.x !== undefined && Number.isFinite(p.x) && Number.isFinite(p.y));
  const ax = axisOf(pts.map((p) => p.x)), ay = axisOf(pts.map((p) => p.y));
  const sx = (x: number) => PAD.l + ((x - ax.lo) / (ax.hi - ax.lo)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - ay.lo) / (ay.hi - ay.lo)) * (H - PAD.t - PAD.b);
  // The fitted line through the origin, clipped to the plot.
  const ends = [ax.lo, ax.hi].map((x) => ({ x, y: fit.slope * x })).map(({ x, y }) => (y > ay.hi ? { x: ay.hi / fit.slope, y: ay.hi } : y < ay.lo ? { x: ay.lo / fit.slope, y: ay.lo } : { x, y }));
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const b = e.currentTarget.getBoundingClientRect();
    const mx = ((e.clientX - b.left) / b.width) * W, my = ((e.clientY - b.top) / b.height) * H;
    let best = -1, bd = 14;
    pts.forEach((p, i) => { const d = Math.hypot(sx(p.x) - mx, sy(p.y) - my); if (d < bd) { bd = d; best = i; } });
    setHover(best >= 0 ? best : null);
  };
  const h = hover !== null ? pts[hover] : null;
  const unit = unitOfKey(fit.key);
  const yUnit = measure === 'score' ? 'score' : 's';
  const sorted = [...pts.keys()].sort((a, b) => Number(pts[a]!.r.kept) - Number(pts[b]!.r.kept));
  // (0's label left out when it would sit on an end's.)
  const yLabels = [ay.lo, ay.hi, ...(Math.min(sy(0) - sy(ay.hi), sy(ay.lo) - sy(0)) > 10 ? [0] : [])];
  return (
    <div className="mr-cell">
    <div className="mr-title small-text">{fit.key} <span className="muted">({unit})</span></div>
    <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${fit.key}: change against change in ${measure === 'score' ? 'score' : 'lap time'}, r ${fit.r.toFixed(2)}`} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
      {yLabels.map((y) => <text key={`y${y}`} className="tick" x={PAD.l - 3} y={sy(y) + 3} textAnchor="end">{fmtN(y)}</text>)}
      {[ax.lo, ax.hi].map((x) => <text key={`x${x}`} className="tick" x={sx(x)} y={H - 5} textAnchor={x === ax.lo ? 'start' : 'end'}>{fmtN(x)}</text>)}
      <line className="zero" x1={PAD.l} x2={W - PAD.r} y1={sy(0)} y2={sy(0)} />
      <line className="zero" x1={sx(0)} x2={sx(0)} y1={PAD.t} y2={H - PAD.b} />
      <line className="axis" x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} />
      <line className="mr-fit" x1={sx(ends[0]!.x)} y1={sy(ends[0]!.y)} x2={sx(ends[1]!.x)} y2={sy(ends[1]!.y)} style={{ stroke: INK }} />
      {sorted.map((i) => {
        const p = pts[i]!;
        return p.r.kept
          ? <circle key={i} className="pt-dot" cx={sx(p.x)} cy={sy(p.y)} r={4} style={{ fill: INK }} />
          : <circle key={i} className="mr-ring" cx={sx(p.x)} cy={sy(p.y)} r={3} style={{ stroke: INK }} />;
      })}
      {h && <circle className="mr-hit" cx={sx(h.x)} cy={sy(h.y)} r={6} pointerEvents="none" />}
    </svg>
    {h && (
      <div className="mr-tip small-text" style={{ [sy(h.y) < H / 2 ? 'bottom' : 'top']: 4, [sx(h.x) > W / 2 ? 'left' : 'right']: 0 }}>
        <div>{h.r.kind} · round {h.r.round}{h.r.kept ? ' · kept' : ''}</div>
        <div>{h.r.name || '—'}</div>
        <div>Δ {fmtN(h.x)} {unit} → Δ {fmtN(h.y)} {yUnit}</div>
      </div>
    )}
    </div>
  );
}

export function MoveResponse({ moves }: { moves: MoveRecord[] }) {
  const [measure, setMeasure] = useState<Measure>('score');
  // (Held only by default once there are held moves: a far move that changes everything at once blurs every line.)
  const [heldPick, setHeldOnly] = useState<boolean | null>(null);
  const anyHeld = moves.some((m) => m.kind === 'held');
  const heldOnly = anyHeld && (heldPick ?? true);
  const recs = useMemo(() => (heldOnly ? moves.filter((m) => m.kind === 'held') : moves), [moves, heldOnly]);
  const fits = useMemo(() => responseSlopes(recs.map((r) => ({ dc: r.dc, dy: measure === 'score' ? r.dScore : r.dTime }))), [recs, measure]);
  if (!moves.length) return null;
  const yName = measure === 'score' ? 'score' : 'lap time (s)';
  return (
    <figure className="chart pt-chart move-response">
      <figcaption>
        What the lap responds to
        <span className="pt-legend">
          <span><i className="dot" style={{ background: INK }} />Kept</span>
          <span><i className="dot ring" style={{ borderColor: INK }} />Tried</span>
          <span><i style={{ background: INK }} />Fit</span>
        </span>
      </figcaption>
      <div className="score-graph-head">
        <span className="small-text muted">{recs.length} tr{recs.length === 1 ? 'y' : 'ies'} logged · Δ{yName} against each change, lower is better</span>
        <span className="score-view" role="group" aria-label="Response measure">
          <button type="button" className={`chip${measure === 'score' ? ' on' : ''}`} aria-pressed={measure === 'score'} onClick={() => setMeasure('score')} title="Change in the tests' score">Score</button>
          <button type="button" className={`chip${measure === 'time' ? ' on' : ''}`} aria-pressed={measure === 'time'} onClick={() => setMeasure('time')} title="Change in the total lap / run time">Time</button>
          <button type="button" className={`chip${heldOnly ? ' on' : ''}`} aria-pressed={heldOnly} disabled={!anyHeld} onClick={() => setHeldOnly(!heldOnly)} title={anyHeld ? 'Only the held moves (one characteristic changed, the rest held): the cleanest lines' : 'No held moves yet: set the driving search to Characteristics or Both'}>Held only</button>
        </span>
      </div>
      {fits.length === 0
        ? <p className="small-text muted">Not enough tries yet to fit a line (5 a characteristic).</p>
        : (
          <>
            <div className="mr-grid">{fits.slice(0, SHOWN).map((f) => <Scatter key={f.key} fit={f} recs={recs} measure={measure} />)}</div>
            <table className="mr-table small-text">
              <thead><tr><th>Characteristic</th><th title={`Change in ${yName} per unit of the characteristic`}>Δ / unit</th><th title="Correlation: ±1 a clean line, 0 none">r</th><th title="Tries">n</th></tr></thead>
              <tbody>
                {fits.slice(0, 12).map((f) => (
                  <tr key={f.key}>
                    <td>{f.key} <span className="muted">({unitOfKey(f.key)})</span></td>
                    <td className="num">{fmtN(f.slope, 3)}</td>
                    <td className="num">{f.r.toFixed(2)}</td>
                    <td className="num">{f.n}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <Hint>A steep line with |r| near 1: the lap answers that characteristic (negative slope: raising it helps). Moves that change several at once blur the lines; <b>Held only</b> keeps them apart.</Hint>
          </>
        )}
    </figure>
  );
}
