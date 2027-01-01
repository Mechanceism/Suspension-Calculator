/**
 * Round 44: the design map in the Results tab. Left (`MapSettings`): the test, the two axes, the grid, filling it, and
 * which drives are shown. Right (`DesignMapView`): the lap over the two coordinates, each cell a drive of the library;
 * hovered, what it is; clicked, a button to go to that design.
 */
import { useEffect, useMemo, useState } from 'react';

import { create } from 'zustand';
import { useApp, type AppState } from '../store';
import { useLibrary, libraryBriefs } from '../designLibrary';
import {
  useMapFill, fillMap, mapGroups, mapCells, mapAxesOf, axisId, parseAxis, axisLabel, axisValueOf, designRoots, pointsNow, goToDrive,
  useGoalGrid, fillGoalGrid, stopGoalGrid, goalGridId, goalCells, goToCell, mapGoalsOf,
  type MapAxis, type MapCells, type MapPoint,
} from '../designMap';
import { driveRestOf } from './TestsPanels';
import { durationText } from '../duration';
import { Hint } from './info';
/** An element's width in CSS pixels, followed as it changes (the map is drawn at it, so its text stays its own size). */
function useWidth(el: HTMLElement | null): number {
  const [w, setW] = useState(0);
  useEffect(() => {
    if (!el) return;
    const ro = new ResizeObserver(([e]) => { const v = Math.round(e!.contentRect.width); setW((o) => (Math.abs(o - v) >= 4 ? v : o)); });
    ro.observe(el);
    return () => ro.disconnect();
  }, [el]);
  return w;
}


interface MapView {
  testId: string | null; x: string | null; y: string | null; span: number; step: number;
  /** The group shown: null, the fill's or the current design's on the test. */
  rest: string | null; smooth: boolean;
  /** What the map shows: 'lap' (the test's lap, from the library's drives) or a goal's key (worked out over the grid). */
  show: string;
}
export const useMapView = create<MapView>(() => ({ testId: null, x: null, y: null, span: 10, step: 1, rest: null, smooth: false, show: 'lap' }));

/** The map's axes and test, with their first choices: the first design's lower arm front pivot height, and its tie rod's. */
function useChoices() {
  const s = useApp();
  const v = useMapView();
  const axes = useMemo(() => mapAxesOf(s), [s.links]); // eslint-disable-line react-hooks/exhaustive-deps
  const roots = useMemo(() => designRoots(s), [s.links]); // eslint-disable-line react-hooks/exhaustive-deps
  const first = roots[0]!;
  const x = (v.x && parseAxis(v.x)) || { root: first, key: 'lcaFwd' as const, axis: 1 as const };
  const y = (v.y && parseAxis(v.y)) || { root: first, key: 'trInner' as const, axis: 1 as const };
  const test = s.tests.find((t) => t.id === v.testId) ?? s.tests.find((t) => t.id === s.activeTestId) ?? s.tests[0] ?? null;
  return { s, v, axes, roots, x, y, test };
}

/** The group shown: as picked; else the fill's; else the current design's on the test, if the library has it; else the newest. */
function useShownGroup() {
  const { s, v, test } = useChoices();
  const count = useLibrary((l) => l.count);
  const fillRest = useMapFill((f) => f.rest);
  const groups = useMemo(() => mapGroups(), [count]); // eslint-disable-line react-hooks/exhaustive-deps
  const mine = useMemo(() => { try { return test ? driveRestOf(s as AppState, test) : null; } catch { return null; } }, [s.geom, s.corners, s.vehicle, s.settings, test]); // eslint-disable-line react-hooks/exhaustive-deps
  const rest = v.rest && groups.some((g) => g.rest === v.rest) ? v.rest
    : fillRest && groups.some((g) => g.rest === fillRest) ? fillRest
    : mine && groups.some((g) => g.rest === mine) ? mine : groups[0]?.rest ?? null;
  return { groups, rest, mine };
}

export function MapSettings() {
  const { s, v, axes, roots, x, y, test } = useChoices();
  const fill = useMapFill();
  const { groups, rest, mine } = useShownGroup();
  const [, tick] = useState(0);
  useEffect(() => { if (!fill.running) return; const t = setInterval(() => tick((n) => n + 1), 1000); return () => clearInterval(t); }, [fill.running]);
  const same = axisId(x) === axisId(y);
  const goals = useMemo(() => mapGoalsOf(s as AppState), [s.geom, s.corners, s.links]); // eslint-disable-line react-hooks/exhaustive-deps
  const lap = v.show === 'lap' || !goals.some((g) => g.key === v.show);
  const grid = useGoalGrid((g) => g.grid);
  const n = Math.min(20, Math.round(v.span / Math.max(v.step, 0.01))), cells = (2 * n + 1) ** 2;
  const left = fill.running && fill.done > fill.reused ? ((Date.now() - fill.startedAt) / 1000 / Math.max(1, fill.done - fill.reused)) * (fill.total - fill.done) : null;
  const axisPick = (which: 'x' | 'y', a: MapAxis) => (
    <select className="wide-btn" value={axisId(a)} onChange={(e) => useMapView.setState({ [which]: e.target.value })} title={`The map's ${which === 'x' ? 'across' : 'up'} axis: one coordinate of one of the design's points`}>
      {axes.map((o) => <option key={axisId(o)} value={axisId(o)}>{axisLabel(o, roots)}</option>)}
    </select>
  );
  return (
    <>
      <Hint>The lap over two of the design&apos;s point coordinates, from the design library. <b>Fill</b> drives a grid around the current design (its drives are kept: stopped and started again it goes on where it was). Round 43 found <i>Autocross (simple)</i>, <i>Autocross (complex)</i> on some cars and the <i>Drag strip</i> smooth enough to map; on others the driver&apos;s choices make jumps, and the map says how large its noise is.</Hint>
      <div className="map-form">
        <label>Show</label>
        <select className="wide-btn" value={lap ? 'lap' : v.show} onChange={(e) => useMapView.setState({ show: e.target.value })} title="The test's lap (from its drives), or one of the goals (worked out from the geometry, no drive: quick)">
          <option value="lap">Lap time</option>
          {goals.length > 0 && <optgroup label="Goals">{goals.map((g) => <option key={g.key} value={g.key}>{g.name}</option>)}</optgroup>}
        </select>
        {lap && <label>Test</label>}
        {lap && (
        <select className="wide-btn" value={test?.id ?? ''} onChange={(e) => useMapView.setState({ testId: e.target.value, rest: null })}>
          {s.tests.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>)}
        <label>Across</label>{axisPick('x', x)}
        <label>Up</label>{axisPick('y', y)}
        <label>Each way</label>
        <span><input className="num-input" type="number" min={0.5} max={50} step={0.5} value={v.span} onChange={(e) => useMapView.setState({ span: Math.max(0.5, Number(e.target.value) || 10) })} /> mm, steps of <input className="num-input" type="number" min={0.1} max={10} step={0.1} value={v.step} onChange={(e) => useMapView.setState({ step: Math.max(0.1, Number(e.target.value) || 1) })} /> mm</span>
      </div>
      {lap ? (<>
      <p className="hint">Around {axisValueOf(s as AppState, x).toFixed(1)} × {axisValueOf(s as AppState, y).toFixed(1)} mm: {cells} drives{test ? ` of ${test.name}` : ''}.</p>
      {same && <p className="hint warn-text">Pick two different coordinates.</p>}
      <div className="jm-row">
        {!fill.running
          ? <button className="wide-btn primary" disabled={!test || same} onClick={() => { useMapView.setState({ rest: null }); void fillMap({ testId: test!.id, x, y, span: v.span, step: v.step }); }}>Fill the map</button>
          : <button className="wide-btn" onClick={() => fill.stop?.()}>Stop</button>}
      </div>
      {(fill.running || fill.done > 0) && (
        <div className="map-progress">
          <div className="round-bar"><div className="round-bar-track"><i style={{ width: `${(100 * fill.done) / Math.max(1, fill.total)}%` }} /></div></div>
          <p className="hint">{fill.done} of {fill.total} drives{fill.reused ? ` (${fill.reused} driven before, given back)` : ''}{fill.running ? ` · ${durationText((Date.now() - fill.startedAt) / 1000)} so far${left !== null ? `, about ${durationText(left)} left` : ''}` : ' · stopped or done: Fill again goes on where it was'}</p>
        </div>
      )}
      {fill.error && <p className="hint warn-text">{fill.error}</p>}
      <label className="check-row"><input type="checkbox" checked={v.smooth} onChange={(e) => useMapView.setState({ smooth: e.target.checked })} /> Smooth (each cell the median of it and its neighbours)</label>
      {groups.length > 0 && (
        <>
          <label className="small-text muted">Drives shown</label>
          <select className="wide-btn" value={rest ?? ''} onChange={(e) => useMapView.setState({ rest: e.target.value })} title="The drives of one test on one car (everything but the design's points the same)">
            {groups.map((g) => <option key={g.rest} value={g.rest}>{g.test} · {g.count} drives{g.rest === mine ? ' · this car now' : ''}</option>)}
          </select>
        </>
      )}
      </>) : (<>
      {same && <p className="hint warn-text">Pick two different coordinates.</p>}
      <p className="hint">Around {axisValueOf(s as AppState, x).toFixed(1)} × {axisValueOf(s as AppState, y).toFixed(1)} mm: {cells} designs, each worked out as it is (no drive), as the Tests optimizer reads its goals.</p>
      {grid && grid.goal === v.show && (
        <div className="map-progress">
          <div className="round-bar"><div className="round-bar-track"><i style={{ width: `${(100 * grid.done) / Math.max(1, grid.xs.length * grid.ys.length)}%` }} /></div></div>
          <p className="hint">{grid.done} of {grid.xs.length * grid.ys.length} worked out{grid.running ? '' : ' · done'}</p>
          {grid.running && <button className="wide-btn" onClick={stopGoalGrid}>Stop</button>}
        </div>
      )}
      </>)}
    </>
  );
}

const ramp = (f: number) => {
  // Quicker is brighter: one hue (the accent's blue), from dim to bright.
  const a = [35, 52, 74], b = [156, 198, 255], k = Math.max(0, Math.min(1, f));
  return `rgb(${a.map((v, i) => Math.round(v + (b[i]! - v) * k)).join(',')})`;
};

export function DesignMapView() {
  const { s, v, roots, x, y } = useChoices();
  const { rest } = useShownGroup();
  const count = useLibrary((l) => l.count);
  const fill = useMapFill();
  const [hover, setHover] = useState<MapPoint | null>(null);
  const [picked, setPicked] = useState<MapPoint | null>(null);
  const [said, setSaid] = useState<string | null>(null);
  const [box, setBox] = useState<HTMLElement | null>(null);
  const width = useWidth(box);
  // (A point picked on one map isn't on another: cleared when what's shown or an axis changes.)
  useEffect(() => { setPicked(null); setHover(null); setSaid(null); }, [v.show, axisId(x), axisId(y)]); // eslint-disable-line react-hooks/exhaustive-deps
  const ref = useMemo(() => (fill.rest === rest && fill.around ? fill.around : pointsNow(s as AppState)), [fill.rest, fill.around, rest, s.geom, s.corners]); // eslint-disable-line react-hooks/exhaustive-deps
  // A goal shown: worked out over the grid around the design now (again when the design, the axes or the grid change).
  const goals = useMemo(() => mapGoalsOf(s as AppState), [s.geom, s.corners, s.links]); // eslint-disable-line react-hooks/exhaustive-deps
  const goal = v.show !== 'lap' ? goals.find((g) => g.key === v.show) ?? null : null;
  const grid = useGoalGrid((g) => g.grid);
  const gid = useMemo(() => (goal ? goalGridId(s as AppState, { x, y, span: v.span, step: v.step }, goal.key) : null),
    [goal?.key, axisId(x), axisId(y), v.span, v.step, s.geom, s.corners]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (gid && goal && useGoalGrid.getState().grid?.id !== gid) void fillGoalGrid({ x, y, span: v.span, step: v.step }, goal.key); }, [gid]); // eslint-disable-line react-hooks/exhaustive-deps
  const lapCells: MapCells | null = useMemo(() => (!goal && rest ? mapCells(libraryBriefs().filter((b) => b.rest === rest), x, y, ref, v.smooth) : null),
    [goal, rest, count, axisId(x), axisId(y), ref, v.smooth, fill.done]); // eslint-disable-line react-hooks/exhaustive-deps
  const m: MapCells | null = goal ? (grid && grid.id === gid ? goalCells(grid) : null) : lapCells;
  if (goal && (!m || !m.points.some((p) => p.time !== null))) {
    return <section className="panel compare-panel"><h2>Design map</h2><p className="muted small-text">Working out {goal.name} over the grid…</p></section>;
  }
  if (!m || !m.points.length) {
    return <section className="panel compare-panel"><h2>Design map</h2><p className="muted small-text">No drives of this test on the map yet: fill it (left), or run the tests or the optimizer (every drive is kept in the design library).</p></section>;
  }
  const W = Math.max(260, Math.min(900, width || 520)), H = Math.round(W * 0.85), pad = { l: 56, r: 16, t: 14, b: 46 };
  const xs = m.points.map((p) => p.x), ys = m.points.map((p) => p.y);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const dx = m.xs.length > 1 ? (m.xs[m.xs.length - 1]! - m.xs[0]!) / (m.xs.length - 1) : 1, dy = m.ys.length > 1 ? (m.ys[m.ys.length - 1]! - m.ys[0]!) / (m.ys.length - 1) : 1;
  const ex = Math.max(dx / 2, (x1 - x0) * 0.02 || 0.5), ey = Math.max(dy / 2, (y1 - y0) * 0.02 || 0.5);
  const sx = (u: number) => pad.l + ((u - (x0 - ex)) / (x1 - x0 + 2 * ex)) * (W - pad.l - pad.r);
  const sy = (u: number) => H - pad.b - ((u - (y0 - ey)) / (y1 - y0 + 2 * ey)) * (H - pad.t - pad.b);
  const frac = (t: number | null) => (t === null || !(m.hi > m.lo) ? 0.5 : (m.hi - t) / (m.hi - m.lo));
  const cw = Math.abs(sx(x0 + dx) - sx(x0)), ch = Math.abs(sy(y0 + dy) - sy(y0));
  const shown = picked ?? hover;
  const here = { x: axisValueOf(s as AppState, x), y: axisValueOf(s as AppState, y) };
  const off = m.points.filter((p) => !p.slice);
  const slice = m.points.filter((p) => p.slice);
  const fails = slice.filter((p) => !p.passed).length;
  const ticks = (a: number, b: number) => (b - a > 1e-6 ? [a, (a + b) / 2, b] : [a]);
  const nearest = (px: number, py: number) => m.points.reduce<MapPoint | null>((best, p) => {
    const d = (sx(p.x) - px) ** 2 + (sy(p.y) - py) ** 2;
    return !best || d < (sx(best.x) - px) ** 2 + (sy(best.y) - py) ** 2 ? p : best;
  }, null);
  const at = (e: React.MouseEvent<SVGSVGElement>) => { const r = e.currentTarget.getBoundingClientRect(); return nearest(((e.clientX - r.left) / r.width) * W, ((e.clientY - r.top) / r.height) * H); };
  return (
    <section className="panel compare-panel design-map" ref={setBox}>
      <h2>Design map</h2>
      {goal ? (
        <p className="small-text muted">
          {goal.name}{Number.isFinite(m.lo) ? `: ${m.lo.toFixed(3)}–${m.hi.toFixed(3)} ${goal.unit}` : ''}{goal.target !== null ? ` · target ${goal.target} ${goal.unit}` : ''} · around the design now, worked out from the geometry (no drive)
        </p>
      ) : (
      <p className="small-text muted">
        {slice.length} drives on the grid{off.length ? `, ${off.length} more with other points moved too (dots)` : ''}
        {Number.isFinite(m.lo) ? ` · lap ${m.lo.toFixed(3)}–${m.hi.toFixed(3)} s` : ''}
        {m.noise !== null ? ` · noise about ±${m.noise.toFixed(m.noise < 10 ? 1 : 0)} ms` : ''}{fails ? ` · ${fails} failed` : ''}
      </p>)}
      {m.noise !== null && Number.isFinite(m.lo) && m.noise / 1000 > (m.hi - m.lo) / 8 && <p className="hint warn-text">The noise is large next to the change over the map: the driver&apos;s choices make jumps on this test (round 43). Smooth, or map a smoother test.</p>}
      <svg className="map-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Lap time over ${axisLabel(x, roots)} and ${axisLabel(y, roots)}`}
        onMouseMove={(e) => setHover(at(e))} onMouseLeave={() => setHover(null)} onClick={(e) => { setPicked(at(e)); setSaid(null); }}>
        <rect x={pad.l} y={pad.t} width={W - pad.l - pad.r} height={H - pad.t - pad.b} className="map-bg" />
        {m.cell.map((row, j) => row.map((c, i) => c && (
          <rect key={`${i}.${j}`} x={sx(m.xs[i]!) - cw / 2 + 1} y={sy(m.ys[j]!) - ch / 2 + 1} width={Math.max(1, cw - 2)} height={Math.max(1, ch - 2)} rx={2}
            fill={c.passed && c.time !== null ? ramp(frac(c.time)) : 'var(--border)'} className={c.passed ? undefined : 'map-fail'} />
        )))}
        {m.cell.map((row, j) => row.map((c, i) => c && !c.passed && <text key={`f${i}.${j}`} x={sx(m.xs[i]!)} y={sy(m.ys[j]!) + 4} className="map-x">✕</text>))}
        {off.map((p) => <circle key={p.key} cx={sx(p.x)} cy={sy(p.y)} r={4} fill="none" stroke={p.passed ? ramp(frac(p.time)) : 'var(--bad)'} strokeWidth={2} />)}
        <circle cx={sx(here.x)} cy={sy(here.y)} r={6} className="map-here" />
        {shown && <rect x={sx(shown.x) - Math.max(cw, 10) / 2} y={sy(shown.y) - Math.max(ch, 10) / 2} width={Math.max(cw, 10)} height={Math.max(ch, 10)} className="map-pick" rx={2} />}
        {ticks(x0, x1).map((t, k) => <text key={`x${k}`} x={sx(t)} y={H - pad.b + 16} className="map-tick">{t.toFixed(1)}</text>)}
        {ticks(y0, y1).map((t, k) => <text key={`y${k}`} x={pad.l - 6} y={sy(t) + 4} className="map-tick map-tick-y">{t.toFixed(1)}</text>)}
        <text x={(pad.l + W - pad.r) / 2} y={H - 8} className="map-label">{axisLabel(x, roots)}, mm</text>
        <text x={14} y={(pad.t + H - pad.b) / 2} className="map-label" transform={`rotate(-90 14 ${(pad.t + H - pad.b) / 2})`}>{axisLabel(y, roots)}, mm</text>
      </svg>
      <div className="map-legend">
        <span>{goal ? 'lower' : 'quicker'}</span><span className="map-ramp" style={{ background: `linear-gradient(90deg, ${ramp(1)}, ${ramp(0)})` }} /><span>{goal ? 'higher' : 'slower'}</span>
        <span className="map-key-fail">{goal ? '✕ no value' : '✕ failed'}</span><span className="map-key-here">● the design now</span>
      </div>
      {shown && (
        <div className="map-info">
          <b>{shown.x.toFixed(2)} × {shown.y.toFixed(2)} mm</b>: {goal ? (shown.time === null ? 'no value' : `${shown.time.toFixed(3)} ${goal.unit}`) : <>{shown.time === null ? 'no lap time' : `${shown.time.toFixed(3)} s`}{shown.passed ? '' : ', failed'}</>}{shown.slice ? '' : ' (other points moved too)'}
          {picked && <> <button className="wide-btn" onClick={() => (picked.key.startsWith('@') ? setSaid(goToCell(x, y, picked)) : void goToDrive(picked.key).then(setSaid))} title="Set the design's main points as they were in this drive (Undo takes it back)">Go to this design</button></>}
          {said && <span className="muted"> {said}</span>}
        </div>
      )}
    </section>
  );
}
