/**
 * Powertrain graphs (round 10, L1): torque and power against rpm (two charts — one axis each, never a second
 * y-scale), and the push at the wheels against road speed with the drag it works against (where they cross is
 * the top speed). Hover for the values at any point. The numbers are also in the table below them.
 */
import { useState, type PointerEvent } from 'react';
import { useDisplay, toDisplay } from '../units';
import type { Conversion } from '../units';

const W = 300;
const H = 118;
const PAD = { l: 42, r: 10, t: 14, b: 20 };
const PUSH = '#5b9cf5'; // (the app's accent)
const DRAG = '#d9784a'; // (validated against the panel surface with the push blue: CVD and lightness)

/**
 * A line. Round 21, V9 (all the tests' curves on one chart): its stroke width; faint (thin, muted: context, drawn under
 * the rest); left out of the hover readout; broken where it has no value (NaN) over more than `breaks` along x, rather
 * than joined across.
 */
export interface ChartSeries { name: string; color: string; points: { x: number; y: number }[]; unit: string; width?: number; faint?: boolean; noTip?: boolean; breaks?: number }
export interface ChartMark { x: number; label: string }
export interface ChartDot { x: number; y: number; label: string; series: number }

/** A round step for ticks. */
function step(span: number): number {
  const raw = span / 4, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
  return (m < 1.5 ? 1 : m < 3 ? 2 : m < 7 ? 5 : 10) * p;
}
export const niceStep = step;

/** A small line chart (one y axis, its unit in the title) with vertical marks, labelled dots and a hover readout. */
export function LineChart({ title, series, xLabel, xDigits = 0, yDigits = 0, marks = [], dots = [], yFrom0 = true, ariaLabel }: {
  title: string; series: ChartSeries[]; xLabel: string; xDigits?: number; yDigits?: number;
  marks?: ChartMark[]; dots?: ChartDot[]; yFrom0?: boolean; ariaLabel: string;
}) {
  const [hover, setHover] = useState<number | null>(null);
  const all = series.flatMap((s) => s.points).filter((p) => Number.isFinite(p.y));
  if (all.length < 2) return null;
  const x0 = Math.min(...all.map((p) => p.x)), x1 = Math.max(...all.map((p) => p.x));
  const yMax = Math.max(...all.map((p) => p.y)), yMin = yFrom0 ? 0 : Math.min(...all.map((p) => p.y));
  const ys = step(Math.max(yMax - yMin, 1e-9));
  const y0 = Math.floor(yMin / ys) * ys, y1 = Math.max(Math.ceil((yMax * 1.04) / ys) * ys, y0 + ys);
  const sx = (x: number) => PAD.l + ((x - x0) / Math.max(x1 - x0, 1e-9)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => H - PAD.b - ((y - y0) / (y1 - y0)) * (H - PAD.t - PAD.b);
  const ticks: number[] = [];
  for (let y = y0; y <= y1 + ys * 1e-6; y += ys) ticks.push(y);
  const xs = step(x1 - x0);
  const xticks: number[] = [];
  for (let x = Math.ceil(x0 / xs) * xs; x <= x1 + xs * 1e-6; x += xs) xticks.push(x);
  const path = (ps: { x: number; y: number }[], breaks = Infinity) => {
    let out = '', pen = false, last = -Infinity;
    for (const p of ps) {
      if (!Number.isFinite(p.y)) continue;
      if (p.x - last > breaks) pen = false;
      last = p.x;
      out += `${pen ? 'L' : 'M'}${sx(p.x).toFixed(1)},${sy(p.y).toFixed(1)}`;
      pen = true;
    }
    return out;
  };
  const tipped = series.map((s, i) => ({ s, i })).filter((x) => !x.s.noTip);
  const legend = series.filter((s, i) => series.findIndex((o) => o.name === s.name) === i);
  const base = series[0]!.points;
  const onMove = (e: PointerEvent<SVGSVGElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const x = x0 + (((e.clientX - r.left) / r.width) * W - PAD.l) / (W - PAD.l - PAD.r) * (x1 - x0);
    let best = 0;
    base.forEach((p, i) => { if (Math.abs(p.x - x) < Math.abs(base[best]!.x - x)) best = i; });
    setHover(best);
  };
  const h = hover !== null ? base[hover] : null;
  const fmt = (v: number, d: number) => v.toFixed(d);
  // The readout box: right of the cursor, or left of it past the middle; at the bottom when the hovered point
  // is in the upper half (so it doesn't cover the curve there), else at the top.
  const tipW = 118, tipH = 14 + 12 * tipped.length;
  const tipX = h ? (sx(h.x) > W / 2 ? sx(h.x) - tipW - 6 : sx(h.x) + 6) : 0;
  const hy = h && Number.isFinite(h.y) ? sy(h.y) : H;
  const tipY = hy < (PAD.t + H - PAD.b) / 2 ? H - PAD.b - tipH - 2 : PAD.t;
  // A dot's label above it, or below when there's no room above (a peak at the top of the plot).
  const labelY = (y: number) => (sy(y) - 6 < PAD.t + 16 ? sy(y) + 14 : sy(y) - 6);
  return (
    <figure className="chart pt-chart">
      <figcaption>
        {title}
        {legend.length > 1 && (
          <span className="pt-legend">
            {legend.map((s) => <span key={s.name}><i style={{ background: s.color, ...(s.faint ? { opacity: 0.5 } : {}) }} />{s.name}</span>)}
          </span>
        )}
      </figcaption>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={ariaLabel} onPointerMove={onMove} onPointerLeave={() => setHover(null)}>
        {ticks.map((y) => (
          <g key={y}>
            <line className="grid" x1={PAD.l} x2={W - PAD.r} y1={sy(y)} y2={sy(y)} />
            <text className="tick" x={PAD.l - 4} y={sy(y) + 3} textAnchor="end">{fmt(y, ys < 1 ? Math.min(3, Math.ceil(-Math.log10(ys))) : 0)}</text>
          </g>
        ))}
        {xticks.map((x) => <text key={x} className="tick" x={sx(x)} y={H - 6} textAnchor="middle">{fmt(x, xs < 1 ? 1 : 0)}</text>)}
        <text className="tick" x={W - PAD.r} y={PAD.t - 4} textAnchor="end">{xLabel}</text>
        <line className="axis" x1={PAD.l} x2={W - PAD.r} y1={H - PAD.b} y2={H - PAD.b} />
        {marks.filter((m) => m.x >= x0 && m.x <= x1).map((m) => (
          <g key={m.label}>
            <line className="pt-mark" x1={sx(m.x)} x2={sx(m.x)} y1={PAD.t} y2={H - PAD.b} />
            <text className="tick" x={sx(m.x) + (sx(m.x) > W - 40 ? -3 : 3)} y={PAD.t + 7} textAnchor={sx(m.x) > W - 40 ? 'end' : 'start'}>{m.label}</text>
          </g>
        ))}
        {[...series.map((s, i) => ({ s, i })).filter((x) => x.s.faint), ...series.map((s, i) => ({ s, i })).filter((x) => !x.s.faint)].map(({ s, i }) => (
          <path key={i} className="pt-line" d={path(s.points, s.breaks)} style={{ stroke: s.color, ...(s.width ? { strokeWidth: s.width } : {}), ...(s.faint ? { opacity: 0.45 } : {}) }} />
        ))}
        {dots.map((d) => (
          <g key={d.label}>
            <circle className="pt-dot" cx={sx(d.x)} cy={sy(d.y)} r={4} style={{ fill: series[d.series]?.color }} />
            <text className="pt-dot-label" x={sx(d.x) + (sx(d.x) > W * 0.7 ? -7 : 7)} y={labelY(d.y)} textAnchor={sx(d.x) > W * 0.7 ? 'end' : 'start'}>{d.label}</text>
          </g>
        ))}
        {h && (
          <g className="pt-hover" pointerEvents="none">
            <line className="cursor" x1={sx(h.x)} x2={sx(h.x)} y1={PAD.t} y2={H - PAD.b} />
            {tipped.map(({ s, i }) => { const p = s.points[hover!]; return p && Number.isFinite(p.y) ? <circle key={i} cx={sx(p.x)} cy={sy(p.y)} r={3.5} style={{ fill: s.color }} className="pt-hover-dot" /> : null; })}
            <rect className="pt-tip" x={tipX} y={tipY} width={tipW} height={tipH} rx={4} />
            <text className="pt-tip-text" x={tipX + 6} y={tipY + 11}>{fmt(h.x, xDigits)} {xLabel}</text>
            {tipped.map(({ s, i }, j) => { const p = s.points[hover!]; return <text key={i} className="pt-tip-text" x={tipX + 6} y={tipY + 23 + 12 * j}>{tipped.length > 1 ? `${s.name} ` : ''}{p && Number.isFinite(p.y) ? fmt(p.y, yDigits) : '—'} {s.unit}</text>; })}
          </g>
        )}
      </svg>
    </figure>
  );
}

const conv = (pts: { x: number; y: number }[], cy: Conversion) => pts.map((p) => ({ x: p.x, y: toDisplay(p.y, cy) }));

/** Torque and power against rpm, with the model's landmarks. */
export function PowertrainCurves({ points, peakT, peakP, marks }: {
  points: { rpm: number; torque: number; power: number }[];
  peakT: { rpm: number; torque: number } | null; peakP: { rpm: number; power: number } | null;
  marks: ChartMark[];
}) {
  const disp = useDisplay();
  const ct = disp.conv('N·m'), cp = disp.conv('kW');
  const tq = conv(points.map((p) => ({ x: p.rpm, y: p.torque })), ct);
  const pw = conv(points.map((p) => ({ x: p.rpm, y: p.power })), cp);
  const rpm = (r: number) => r.toFixed(0);
  return (
    <div className="pt-charts">
      <LineChart
        title={`Torque (${ct.unit})`} xLabel="rpm" ariaLabel="Torque against rpm" marks={marks}
        series={[{ name: 'Torque', color: PUSH, points: tq, unit: ct.unit }]}
        dots={peakT ? [{ x: peakT.rpm, y: toDisplay(peakT.torque, ct), label: `${toDisplay(peakT.torque, ct).toFixed(0)} ${ct.unit} @ ${rpm(peakT.rpm)}`, series: 0 }] : []}
      />
      <LineChart
        title={`Power (${cp.unit})`} xLabel="rpm" ariaLabel="Power against rpm" marks={marks} yDigits={1}
        series={[{ name: 'Power', color: PUSH, points: pw, unit: cp.unit }]}
        dots={peakP ? [{ x: peakP.rpm, y: toDisplay(peakP.power, cp), label: `${toDisplay(peakP.power, cp).toFixed(0)} ${cp.unit} @ ${rpm(peakP.rpm)}`, series: 0 }] : []}
      />
    </div>
  );
}

/** One run's curve of the drive as used: the most torque (N·m) and power (W) at each rpm of the driven wheels. */
export interface DriveCurveLine { name: string; points: { rpm: number; torque: number; power: number }[] }

/**
 * Round 21, V9: the torque and power the driveline delivered as each test was driven, against the driven wheels' rpm —
 * every test that ran (thin, muted: context), the overall (the most of all; blue, the readout's first) and the open
 * test (orange) highlighted. Two charts, one axis each. On one rpm grid (5 rpm bins), each line broken where it didn't
 * drive over more than 25 rpm. With only the open test run there is no overall beside it.
 */
export function DriveUseCharts({ overall, current, others }: { overall: DriveCurveLine['points']; current: DriveCurveLine['points']; others: DriveCurveLine[] }) {
  const disp = useDisplay();
  const ct = disp.conv('N·m'), cp = disp.conv('kW');
  const grid = overall.map((p) => p.rpm);
  const on = (pts: DriveCurveLine['points'], key: 'torque' | 'power', c: Conversion) => {
    const m = new Map(pts.map((p) => [p.rpm, p]));
    return grid.map((x) => { const p = m.get(x); return { x, y: p ? toDisplay(key === 'power' ? p.power / 1000 : p.torque, c) : NaN }; });
  };
  const alone = others.length === 0;
  const lines = (key: 'torque' | 'power', c: Conversion): ChartSeries[] => [
    ...(alone ? [] : [{ name: 'Overall', color: PUSH, points: on(overall, key, c), unit: c.unit, width: 2.5, breaks: 25 }]),
    { name: 'This test', color: DRAG, points: on(current, key, c), unit: c.unit, breaks: 25 },
    ...others.map((o) => ({ name: 'Others', color: 'var(--muted)', points: on(o.points, key, c), unit: c.unit, width: 1, faint: true, noTip: true, breaks: 25 })),
  ];
  return (
    <div className="pt-charts">
      <LineChart title={`Torque used (${ct.unit})`} xLabel="wheel rpm" ariaLabel="Torque used against the driven wheels' rpm, this test and the others" series={lines('torque', ct)} />
      <LineChart title={`Power used (${cp.unit})`} xLabel="wheel rpm" ariaLabel="Power used against the driven wheels' rpm, this test and the others" yDigits={1} series={lines('power', cp)} />
    </div>
  );
}

/** The push at the driven wheels and the drag + rolling resistance (both as g of the car's weight) against road speed. */
export function PushChart({ points, weight, top }: { points: { v: number; push: number; drag: number }[]; weight: number; top: number }) {
  const disp = useDisplay();
  const cv = disp.conv('m/s');
  const g = (n: number) => n / weight;
  const push = points.map((p) => ({ x: toDisplay(p.v, cv), y: g(p.push) }));
  const drag = points.map((p) => ({ x: toDisplay(p.v, cv), y: g(p.drag) }));
  return (
    <LineChart
      title="Push at the wheels and drag (g)" xLabel={cv.unit} ariaLabel="Push and drag against road speed" yDigits={2}
      series={[{ name: 'Push', color: PUSH, points: push, unit: 'g' }, { name: 'Drag', color: DRAG, points: drag, unit: 'g' }]}
      marks={Number.isFinite(top) && top > 0 ? [{ x: toDisplay(top, cv), label: `top ${toDisplay(top, cv).toFixed(0)}` }] : []}
    />
  );
}
