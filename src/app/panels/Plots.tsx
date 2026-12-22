import { Fragment, type ReactNode } from 'react';
import { deg } from '../../core/suspension/characteristics';
import { useDisplay, toDisplay, digitsFor } from '../units';
import type { Model, Sample, SteerSample } from '../useModel';
import { Section } from './FieldRows';
import { useApp } from '../store';

const W = 300;
const H = 120;
const PAD = { l: 44, r: 8, t: 10, b: 22 };

function niceRange(lo: number, hi: number): [number, number] {
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [-1, 1];
  if (hi - lo < 1e-6) { const m = Math.max(Math.abs(lo) * 0.1, 0.05); return [lo - m, hi + m]; }
  const pad = (hi - lo) * 0.08;
  return [lo - pad, hi + pad];
}

type XY = { x: number; y: number };
/** Round 22, W3: one line of a chart: its color and dashes (a car), its own point now (a dot) — All four's corners. */
export interface ChartLine { color: string; dash?: string; width?: number; data: XY[]; current?: XY | null }

function Chart({ title, unit: baseUnit, data: raw, current: rawCurrent, digits: baseDigits = 2, xUnit: baseX = 'mm', others: rawOthers = [], lines: rawLines }: {
  title: string; unit: string; data: XY[]; current: XY | null; digits?: number; xUnit?: string;
  /** Compare: the other designs' curves, drawn dashed over this one, each in its car's color (all in the same scale). */
  others?: { color: string; data: XY[] }[];
  /** Round 22, W3 (All four): these lines instead of `data` and `others`, each with its dot; no value in the caption. */
  lines?: ChartLine[];
}) {
  // Display units (Units menu): convert both axes.
  const disp = useDisplay();
  const cy = disp.conv(baseUnit);
  const cx = disp.conv(baseX);
  const unit = cy.unit;
  const xUnit = cx.unit;
  const digits = digitsFor(baseDigits, cy);
  const conv = (d: XY) => ({ x: toDisplay(d.x, cx), y: toDisplay(d.y, cy) });
  const data = (rawLines ? [] : raw).map(conv);
  const current = !rawLines && rawCurrent ? conv(rawCurrent) : null;
  const pts = data.filter((d) => Number.isFinite(d.y));
  const others = rawOthers.map((o) => ({ color: o.color, pts: o.data.map(conv).filter((d) => Number.isFinite(d.y)) }));
  const lines = (rawLines ?? []).map((l) => ({ color: l.color, dash: l.dash, width: l.width, pts: l.data.map(conv).filter((d) => Number.isFinite(d.y)), dot: l.current && Number.isFinite(l.current.y) ? conv(l.current) : null }));
  const opts = [...others.flatMap((o) => o.pts), ...lines.flatMap((l) => l.pts)];
  if (pts.length < 2 && opts.length < 2) return null;
  const xs = [...pts, ...opts].map((d) => d.x);
  const ys = [...pts, ...opts].map((d) => d.y);
  const [x0, x1] = [Math.min(...xs), Math.max(...xs)];
  const [y0, y1] = niceRange(Math.min(...ys), Math.max(...ys));
  const sx = (x: number) => PAD.l + ((x - x0) / (x1 - x0)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - y0) / (y1 - y0)) * (H - PAD.t - PAD.b);
  const line = (ps: { x: number; y: number }[]) => ps.map((d, i) => `${i ? 'L' : 'M'}${sx(d.x).toFixed(1)},${sy(d.y).toFixed(1)}`).join('');
  const path = line(pts);
  const zeroY = y0 < 0 && y1 > 0 ? sy(0) : null;
  return (
    <figure className="chart">
      <figcaption>
        {title} <span className="muted">({unit})</span>
        {current && Number.isFinite(current.y) && <b className="chart-value">{current.y.toFixed(digits)}</b>}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${title} vs travel`}>
        <line className="axis" x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} />
        {zeroY !== null && <line className="zero" x1={PAD.l} x2={W - PAD.r} y1={zeroY} y2={zeroY} />}
        <line className="zero" x1={sx(0)} x2={sx(0)} y1={PAD.t} y2={H - PAD.b} />
        <text className="tick" x={PAD.l - 4} y={sy(y1) + 4} textAnchor="end">{y1.toFixed(digits)}</text>
        <text className="tick" x={PAD.l - 4} y={sy(y0)} textAnchor="end">{y0.toFixed(digits)}</text>
        <text className="tick" x={PAD.l} y={H - 6} textAnchor="start">{x0.toFixed(digitsFor(0, cx))}</text>
        <text className="tick" x={W - PAD.r} y={H - 6} textAnchor="end">{x1.toFixed(digitsFor(0, cx))} {xUnit}</text>
        {pts.length > 1 && <path className="series" d={path} />}
        {others.map((o, i) => o.pts.length > 1 && <path key={i} className="series other" style={{ stroke: o.color }} d={line(o.pts)} />)}
        {lines[0]?.dot && <line className="cursor" x1={sx(lines[0].dot.x)} x2={sx(lines[0].dot.x)} y1={PAD.t} y2={H - PAD.b} />}
        {lines.map((l, i) => l.pts.length > 1 && <path key={`l${i}`} className="series corner-line" style={{ stroke: l.color, ...(l.dash ? { strokeDasharray: l.dash } : {}), ...(l.width ? { strokeWidth: l.width } : {}) }} d={line(l.pts)} />)}
        {lines.map((l, i) => l.dot && <circle key={`d${i}`} className="dot corner-dot" style={{ fill: l.color }} cx={sx(l.dot.x)} cy={sy(l.dot.y)} r={3} />)}
        {current && Number.isFinite(current.y) && (
          <>
            <line className="cursor" x1={sx(current.x)} x2={sx(current.x)} y1={PAD.t} y2={H - PAD.b} />
            <circle className="dot" cx={sx(current.x)} cy={sy(current.y)} r={3.5} />
          </>
        )}
      </svg>
    </figure>
  );
}

type Getter = (s: Sample) => number;

/** A model's sample nearest zero travel (its design position). */
const staticSample = (m: Model) => m.sweep.reduce<Sample | null>((b, q) => (!b || Math.abs(q.travel) < Math.abs(b.travel) ? q : b), null);
/** Round 22, W3 (All four): a line of every chart — one corner of one car, in the corner's color, dashed by its car. */
export interface PlotLine { model: Model; color: string; dash?: string; width?: number }

/**
 * `others` (Compare): the other cars' corners, their curves drawn dashed over this one's, each in its car's color;
 * `label`: this one's name (the first of the cars compared). `lines` (round 22, W3: All four): every chart draws these
 * instead (each corner of each car, a dot at each one's point now), `legend` saying which is which.
 */
export function Plots({ model, others = [], label = 'current', lines, legend }: {
  model: Model; others?: { model: Model; color: string; label: string }[]; label?: string; lines?: PlotLine[]; legend?: ReactNode;
}) {
  // The current travel from the model given (during a play, its snapshot), not the store: the plots needn't redraw every step.
  const cur = model.current;
  const travel = cur?.travel ?? 0;
  const baseTrack = staticSample(model)?.chars.halfTrack ?? 0;
  // Half-track change is from each design's own static half track.
  const travelData = (m: Model, get: Getter, title: string) => {
    const track = staticSample(m)?.chars.halfTrack ?? 0;
    return m.sweep.map((q) => ({ x: q.travel, y: title === 'Half track change' ? q.chars.halfTrack - track : get(q) }));
  };
  const otherOf = (get: Getter, title: string) => others.map(({ model: other, color }) => ({ color, data: travelData(other, get, title) }));
  const travelLines = (get: Getter, title: string): ChartLine[] | undefined => lines?.map((l) => {
    const c = l.model.current, track = staticSample(l.model)?.chars.halfTrack ?? 0;
    const now = c ? (title === 'Half track change' ? c.chars.halfTrack - track : get(c)) : NaN;
    return { color: l.color, ...(l.dash ? { dash: l.dash } : {}), ...(l.width ? { width: l.width } : {}), data: travelData(l.model, get, title), current: c ? { x: c.travel, y: now } : null };
  });
  const series: { title: string; unit: string; get: Getter; digits?: number }[] = [
    { title: 'Camber', unit: '°', get: (s) => deg(s.chars.camber), digits: 3 },
    { title: 'Toe (bump steer)', unit: '°', get: (s) => deg(s.chars.toe), digits: 3 },
    { title: 'Roll center height', unit: 'mm', get: (s) => s.chars.rollCenterHeight ?? NaN, digits: 1 },
    { title: 'Half track change', unit: 'mm', get: (s) => s.chars.halfTrack - baseTrack, digits: 2 },
    { title: 'Caster', unit: '°', get: (s) => deg(s.chars.caster), digits: 2 },
    { title: 'KPI', unit: '°', get: (s) => deg(s.chars.kpi), digits: 2 },
    { title: 'Mechanical trail', unit: 'mm', get: (s) => s.chars.mechanicalTrail, digits: 1 },
    { title: 'Scrub radius', unit: 'mm', get: (s) => s.chars.scrubRadius, digits: 1 },
  ];
  if (model.sweep.some((s) => s.spring)) {
    series.push(
      { title: 'Motion ratio', unit: 'spring/wheel', get: (s) => s.spring?.motionRatio ?? NaN, digits: 3 },
      { title: 'Wheel rate', unit: 'N/mm', get: (s) => s.spring?.wheelRate ?? NaN, digits: 1 },
    );
  }
  if (cur?.loaded) {
    series.splice(1, 0,
      { title: 'Contact patch area (static load)', unit: 'cm²', get: (s) => (s.loaded ? s.loaded.patch.area / 100 : NaN), digits: 1 },
      { title: 'Patch centroid offset from wheel plane (static load)', unit: 'mm', get: (s) => (s.loaded ? s.loaded.patch.centroidS : NaN), digits: 1 },
    );
    series.push({ title: 'Effective scrub radius', unit: 'mm', get: (s) => (s.loaded ? s.loaded.effectiveScrubRadius : NaN), digits: 1 });
  }
  const curTravel = cur?.travel ?? travel;
  const sw = cur?.steering?.steeringWheelAngle ?? 0;
  const steerSeries: { title: string; unit: string; get: (s: SteerSample) => number; digits?: number; now?: number }[] = [
    { title: 'Road-wheel angle', unit: '°', get: (s) => deg(s.roadWheelAngle), digits: 2, now: cur?.steering ? deg(cur.steering.roadWheelAngle) : undefined },
    { title: 'Camber vs steer', unit: '°', get: (s) => deg(s.camber), digits: 3 },
    { title: 'Ackermann (with the mirrored corner)', unit: '%', get: (s) => s.ackermann, digits: 0 },
    { title: 'Steering jacking (body rise)', unit: 'mm', get: (s) => s.jacking, digits: 2 },
    { title: 'Self-centering wheel torque (vertical load)', unit: 'N·m', get: (s) => s.centeringTorque, digits: 2 },
  ];
  const nearestSteer = (m: Model, x: number) => m.steerSweep.reduce<SteerSample | null>((b, q) => (!b || Math.abs(q.steeringWheelAngle - x) < Math.abs(b.steeringWheelAngle - x) ? q : b), null);
  const ns = nearestSteer(model, sw);
  // All four: the corners that steer (a rear corner that doesn't has no steering sweep).
  const steerLines = (s: (typeof steerSeries)[number]): ChartLine[] | undefined => lines?.filter((l) => l.model.steerSweep.length > 1).map((l) => {
    const at = l.model.current?.steering?.steeringWheelAngle ?? 0, n = nearestSteer(l.model, at);
    const now = s.title === 'Road-wheel angle' && l.model.current?.steering ? deg(l.model.current.steering.roadWheelAngle) : n ? s.get(n) : NaN;
    return { color: l.color, ...(l.dash ? { dash: l.dash } : {}), ...(l.width ? { width: l.width } : {}), data: l.model.steerSweep.map((q) => ({ x: q.steeringWheelAngle, y: s.get(q) })), current: { x: at, y: now } };
  });
  const steers = lines ? lines.some((l) => l.model.steerSweep.length > 1) : model.steerSweep.length > 1;
  return (
    <section className="panel">
      <h2>Curves{lines ? legend : others.length > 0 && <span className="muted small-text"> — {label}{others.map((o) => <Fragment key={o.label}> · <span className="dash-key" style={{ color: o.color }}>- - -</span> {o.label}</Fragment>)}</span>}</h2>
      <Section title="Through travel">
        {series.map((s) => (
          <Chart
            key={s.title} title={s.title} unit={s.unit} digits={s.digits}
            data={model.sweep.map((q) => ({ x: q.travel, y: s.get(q) }))}
            current={cur ? { x: curTravel, y: s.get(cur) } : null}
            others={otherOf(s.get, s.title)}
            {...(lines ? { lines: travelLines(s.get, s.title) } : {})}
          />
        ))}
      </Section>
      {steers && (
        <Section title="Through steering (at current travel)">
          {steerSeries.map((s) => (
            <Chart
              key={s.title} title={s.title} unit={s.unit} digits={s.digits} xUnit="° sw"
              data={model.steerSweep.map((q) => ({ x: q.steeringWheelAngle, y: s.get(q) }))}
              others={others.map(({ model: other, color }) => ({ color, data: other.steerSweep.map((q) => ({ x: q.steeringWheelAngle, y: s.get(q) })) }))}
              current={ns ? { x: sw, y: s.now ?? s.get(ns) } : null}
              {...(lines ? { lines: steerLines(s) } : {})}
            />
          ))}
        </Section>
      )}
    </section>
  );
}
