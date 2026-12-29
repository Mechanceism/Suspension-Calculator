/**
 * Round 9, K3: the Key dimensions page — the first tab of the Vehicle sidebar, for designing a car from the few
 * numbers that decide it. A spec-sheet drawing (front and side) carries every key dimension the app knows: the
 * added ones bold in their state's colour (Known = locked, Find it for me = free with a min–max, Not sure =
 * estimated), the rest faint (click to add). Below: the added ones with their value, state, range, *How to
 * measure* and *Show in 3D*; the ones not added; suggestions per use case; a status line; and *Find the best
 * design*, which runs the whole-car optimizer. Everything is written to the locks and the free ranges (keyDims.ts,
 * keyDimActions.ts): this page keeps no copy of its own, only which Not sure ones are listed (`keyDims`).
 */
import { useState, type ReactNode } from 'react';
import { Hint } from './info';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { frameGroups, type KeyDim } from '../../core/optimize/keyDims';
import { getPoint, type HardpointId } from '../../core/optimize/corner';
import { useApp, rootOf, mergedCorners, toGeometry, type AppState, type HeldDimension } from '../store';
import { isAngleMeasure } from '../../core/suspension/dimensions';
import { dimensionLabel, holdLabel, outsideRange } from '../heldDimensions';
import { keyMeasures, measuredChoice, measuredNow, removeMeasured, setMeasuredBound, setMeasuredChoice, setMeasuredValue, type MeasuredChoice } from '../keyMeasureActions';
import { goToDimension } from './LocksPanel';
import type { VehicleModel } from '../useVehicle';
import {
  CAR_DIMS, DIM_HINT, DIM_LABEL, DIM_MEASURE, DIM_SHORT, USE_CASE_DIMS, allDims, dimCounts, dimState, dimValueNow, isAdded, isMirrored, rideNow,
  type DimItem,
} from '../keyDims';
import { addDim, applySuggestions, removeDim, showDim } from '../keyDimActions';
import { USE_CASES } from '../useCases';
import { CHOICE_LABEL, DimChoiceSelect, DimNow, DimRange, NumBox, hasRangeRow, r1, useDimSubscriptions } from './KeyDimensions';
import { requestVehicleRun } from './OptimizePanel';
import { Section } from './FieldRows';

/** How a dimension is drawn and listed: its state, or not added. */
export type DimLook = 'known' | 'find' | 'est' | 'linked' | 'off';
export function lookOf(s: AppState, root: CornerId, d: KeyDim): DimLook {
  const st = dimState(s, root, d);
  if (st === 'known' || st === 'find' || st === 'linked') return st;
  return isAdded(s, root, d) ? 'est' : 'off';
}
const LOOK_NAME: Record<DimLook, string> = { known: 'Known (locked)', find: 'Find it for me', est: 'Not sure (estimated)', linked: 'Follows the lower frame width', off: 'Not added: click to add' };

type Ride = { front: number; rear: number } | null;
/** A dimension's value now (ground clearance from the ride heights given). */
const valueOf = (s: AppState, root: CornerId, d: KeyDim, ride: Ride) =>
  (d === 'groundClearance' ? (ride ? Math.min(ride.front, ride.rear) : NaN) : dimValueNow(s, root, d));

/** Which corners a design is for, in words ('' when it is the whole car's). */
function tagOf(s: AppState, root: CornerId, d: KeyDim) {
  if (CAR_DIMS.includes(d)) return '';
  const cs = CORNER_IDS.filter((c) => rootOf(c, s.links) === root);
  if (cs.length === 4) return '';
  if (cs.length === 2 && cs.every((c) => c[0] === 'F')) return 'front';
  if (cs.length === 2 && cs.every((c) => c[0] === 'R')) return 'rear';
  return root;
}

/** A dimension line in the drawing: ticks at the ends, its name and value, clickable. */
function DimMark({ x1, y1, x2, y2, item, look, shown, value, labelAt = 'above', onPick }: {
  x1: number; y1: number; x2: number; y2: number; item: DimItem; look: DimLook; shown: boolean; value: number;
  labelAt?: 'above' | 'below' | 'right' | 'left'; onPick: (it: DimItem) => void;
}) {
  const vertical = x1 === x2;
  const t = 4;
  const tick = (x: number, y: number) => (vertical ? <line x1={x - t} y1={y} x2={x + t} y2={y} /> : <line x1={x} y1={y - t} x2={x} y2={y + t} />);
  const mx = (x1 + x2) / 2, my = (y1 + y2) / 2;
  const text = `${DIM_SHORT[item.d]} ${Number.isFinite(value) ? r1(value) : '?'}`;
  const label = labelAt === 'above' ? <text x={mx} y={my - 3} textAnchor="middle">{text}</text>
    : labelAt === 'below' ? <text x={mx} y={my + 11} textAnchor="middle">{text}</text>
    : labelAt === 'right' ? <text x={mx + 6} y={my + 3} textAnchor="start">{text}</text>
    : <text x={mx - 6} y={my + 3} textAnchor="end">{text}</text>;
  return (
    <g className={`kd-dim ${look}${shown ? ' shown' : ''}`} data-kd={item.key} onClick={() => onPick(item)}>
      <title>{`${DIM_LABEL[item.d]}: ${LOOK_NAME[look]}`}</title>
      <line className="kd-hit" x1={x1} y1={y1} x2={x2} y2={y2} />
      <line x1={x1} y1={y1} x2={x2} y2={y2} />
      {tick(x1, y1)}{tick(x2, y2)}
      {label}
    </g>
  );
}

const W = 300, PAD = 12;

/** The front view of one design: wheels, arms, frame pivots; track, frame widths, ground clearance. */
function FrontView({ s, root, ride, mark }: { s: AppState; root: CornerId; ride: Ride; mark: (d: KeyDim, x1: number, y1: number, x2: number, y2: number, at?: 'above' | 'below' | 'right' | 'left') => ReactNode }) {
  const g = toGeometry(mergedCorners(s)[root].geom);
  const wc = g.wheel.center, r = g.wheel.radius, tw = g.wheel.width ?? 200;
  const gy = wc.y - r; // the ground, in the corner's frame (the design position)
  const fg = frameGroups(g);
  const mean = (ids: HardpointId[]) => {
    const p = ids.map((id) => getPoint(g, id)).filter((q): q is NonNullable<typeof q> => !!q);
    return p.length ? { x: p.reduce((a, q) => a + q.x, 0) / p.length, h: p.reduce((a, q) => a + q.y, 0) / p.length - gy } : null;
  };
  const lo = fg.lower ? mean(fg.lower.points) : null, up = fg.upper ? mean(fg.upper.points) : null;
  const lout = getPoint(g, 'lcaOut'), uout = getPoint(g, 'ucaOut');
  const mirror = isMirrored(s.links, root);
  const halfW = Math.abs(wc.x) + tw / 2;
  const k = (W - 2 * PAD) / (2 * halfW);
  const topMm = Math.max(2 * r, (up?.h ?? 0) + 100, (lo?.h ?? 0) + 200);
  const yTop = 50, yG = yTop + topMm * k, H = yG + 38;
  const X = (x: number) => W / 2 + x * k, Y = (h: number) => yG - h * k;
  const cs = CORNER_IDS.filter((c) => rootOf(c, s.links) === root);
  const axleRide = !ride ? null : cs.some((c) => c[0] === 'F') && cs.some((c) => c[0] === 'R') ? Math.min(ride.front, ride.rear) : cs.some((c) => c[0] === 'F') ? ride.front : ride.rear;
  const bx = Math.max(Math.abs(lo?.x ?? 0), Math.abs(up?.x ?? 0), 200) + 15;
  const sides = [1, -1];
  const from = (x: number) => (mirror ? X(-Math.abs(x)) : X(0));
  return (
    <svg className="kd-drawing" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Front view">
      <text className="kd-view" x={4} y={12}>Front{cs.length === 2 && cs.every((c) => c[0] === 'R') ? ' (rear design)' : ''}</text>
      {axleRide !== null && <rect className="kd-body" x={X(-bx)} y={Y(topMm - 20)} width={X(bx) - X(-bx)} height={Math.max(0, Y(axleRide) - Y(topMm - 20))} rx={6} />}
      <line className="kd-ground" x1={0} y1={yG} x2={W} y2={yG} />
      {sides.map((sg) => (
        <g key={sg}>
          <rect className="kd-tire" x={X(sg * wc.x) - (tw * k) / 2} y={Y(2 * r)} width={tw * k} height={2 * r * k} rx={4} />
          {lo && lout && <line className="kd-arm" x1={X(sg * lo.x)} y1={Y(lo.h)} x2={X(sg * lout.x)} y2={Y(lout.y - gy)} />}
          {up && uout && <line className="kd-arm" x1={X(sg * up.x)} y1={Y(up.h)} x2={X(sg * uout.x)} y2={Y(uout.y - gy)} />}
          {up && !uout && lout && <line className="kd-arm" x1={X(sg * up.x)} y1={Y(up.h)} x2={X(sg * lout.x)} y2={Y(lout.y - gy)} />}
          {lout && uout && <line className="kd-arm" x1={X(sg * lout.x)} y1={Y(lout.y - gy)} x2={X(sg * uout.x)} y2={Y(uout.y - gy)} />}
          {lo && <circle className="kd-pivot" cx={X(sg * lo.x)} cy={Y(lo.h)} r={2.5} />}
          {up && <circle className="kd-pivot" cx={X(sg * up.x)} cy={Y(up.h)} r={2.5} />}
          <circle className="kd-pivot" cx={X(sg * wc.x)} cy={Y(r)} r={2} />
        </g>
      ))}
      {/* Extension lines from the pivots up to their dimension lines. */}
      {lo && sides.map((sg) => <line key={`el${sg}`} className="kd-ext" x1={X(sg * lo.x)} y1={Y(lo.h)} x2={X(sg * lo.x)} y2={yTop - 10} />)}
      {up && sides.map((sg) => <line key={`eu${sg}`} className="kd-ext" x1={X(sg * up.x)} y1={Y(up.h)} x2={X(sg * up.x)} y2={yTop - 32} />)}
      {lo && mark('frameLower', from(lo.x), yTop - 10, X(Math.abs(lo.x)), yTop - 10)}
      {up && mark('frameUpper', from(up.x), yTop - 32, X(Math.abs(up.x)), yTop - 32)}
      {mark('track', from(wc.x), yG + 18, X(Math.abs(wc.x)), yG + 18, 'below')}
      {axleRide !== null && mark('groundClearance', X(0), yG, X(0), Y(axleRide), 'right')}
    </svg>
  );
}

/** The side view: both axles, the body's rake; wheelbase and ground clearance. */
function SideView({ s, ride, mark }: { s: AppState; ride: Ride; mark: (d: KeyDim, x1: number, y1: number, x2: number, y2: number, at?: 'above' | 'below' | 'right' | 'left') => ReactNode }) {
  const merged = mergedCorners(s);
  const rF = toGeometry(merged[rootOf('FL', s.links)].geom).wheel.radius;
  const rR = toGeometry(merged[rootOf('RL', s.links)].geom).wheel.radius;
  const L = s.vehicle.wheelbase.value;
  const z0 = -(rF + 160), z1 = L + rR + 160;
  const k = (W - 2 * PAD) / (z1 - z0);
  const topMm = Math.max(2 * rF, 2 * rR) + 260;
  const yTop = 18, yG = yTop + topMm * k, H = yG + 38;
  const X = (z: number) => PAD + (z - z0) * k, Y = (h: number) => yG - h * k;
  const fr = ride?.front ?? NaN, rr = ride?.rear ?? NaN;
  const bottom = (z: number) => fr + ((rr - fr) * z) / L; // the frame bottom along the car (the rake)
  const lowZ = fr <= rr ? 0 : L;
  const gcX = lowZ === 0 ? rF + 70 : L - rR - 70;
  return (
    <svg className="kd-drawing" viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Side view">
      <text className="kd-view" x={4} y={12}>Side</text>
      {ride && <polygon className="kd-body" points={[[z0 + 60, bottom(z0 + 60)], [z1 - 60, bottom(z1 - 60)], [z1 - 60, topMm - 20], [z0 + 60, topMm - 20]].map(([z, h]) => `${X(z!)},${Y(h!)}`).join(' ')} />}
      <line className="kd-ground" x1={0} y1={yG} x2={W} y2={yG} />
      <circle className="kd-tire" cx={X(0)} cy={Y(rF)} r={rF * k} />
      <circle className="kd-tire" cx={X(L)} cy={Y(rR)} r={rR * k} />
      <circle className="kd-pivot" cx={X(0)} cy={Y(rF)} r={2} />
      <circle className="kd-pivot" cx={X(L)} cy={Y(rR)} r={2} />
      <text className="kd-view" x={X(0)} y={yG + 32} textAnchor="middle">front</text>
      <line className="kd-ext" x1={X(0)} y1={Y(rF)} x2={X(0)} y2={yG + 18} />
      <line className="kd-ext" x1={X(L)} y1={Y(rR)} x2={X(L)} y2={yG + 18} />
      {mark('wheelbase', X(0), yG + 18, X(L), yG + 18, 'below')}
      {ride && mark('groundClearance', X(gcX), yG, X(gcX), Y(bottom(gcX)), lowZ === 0 ? 'right' : 'left')}
    </svg>
  );
}

/** One added dimension: its value, state, range, how to measure, show in 3D, remove. */
function DimCard({ s, it, look, shown }: { s: AppState; it: DimItem; look: DimLook; shown: boolean }) {
  const [measure, setMeasure] = useState(false);
  const tag = tagOf(s, it.root, it.d);
  return (
    <div className={`kd-item ${look}${shown ? ' shown' : ''}`} data-kd-item={it.key}>
      <div className="kd-line">
        <span className="kd-name" title={DIM_HINT[it.d]}>{DIM_LABEL[it.d]}{tag && <span className="muted"> · {tag}</span>}</span>
        <DimChoiceSelect root={it.root} d={it.d} maxWidth={130} />
      </div>
      <div className="kd-line"><DimNow root={it.root} d={it.d} width={80} />
        {it.d === 'groundClearance' && !s.rideHeight.on && <span className="muted small-text">(design ride height)</span>}
      </div>
      {hasRangeRow(it.root, it.d) && <div className="kd-line"><DimRange root={it.root} d={it.d} /></div>}
      <div className="kd-actions">
        <button className="link-btn" onClick={() => setMeasure(!measure)} aria-expanded={measure}>How to measure</button>
        <button className="link-btn" onClick={() => showDim(it.key)}>{shown ? 'Hide in 3D' : 'Show in 3D'}</button>
        <button className="link-btn" onClick={() => removeDim(it.root, it.d)} title="Take it off the list: back to Not sure, unlocked, its range dropped">Remove</button>
      </div>
      {measure && <p className="hint kd-measure">{DIM_MEASURE[it.d]}</p>}
    </div>
  );
}

const MEASURED_LOOK: Record<MeasuredChoice, DimLook> = { known: 'known', find: 'find', unsure: 'est' };

/**
 * Round 9, K4: a key dimension added from the Measure tool (or a held one): any two joints, any measure. Known =
 * held at its value; Find it for me = the optimizers keep it within the range (it doesn't drive points); Not sure =
 * only shown.
 */
function MeasuredCard({ s, d }: { s: AppState; d: HeldDimension }) {
  const [measure, setMeasure] = useState(false);
  const choice = measuredChoice(d);
  const now = measuredNow(s, d);
  const unit = isAngleMeasure(d.measure) ? '°' : 'mm';
  const outside = outsideRange(d, now);
  const bad = choice === 'known' && s.dimViolations.includes(d.id);
  const shown = (d: HeldDimension) => d.root === rootOf(s.activeCorner, s.links) && s.measure.length >= 2
    && ((s.measure[0] === d.a && s.measure[1] === d.b) || (s.measure[0] === d.b && s.measure[1] === d.a));
  return (
    <div className={`kd-item ${MEASURED_LOOK[choice]}${shown(d) ? ' shown' : ''}`} data-kd-measured={d.id}>
      <div className="kd-line">
        <span className="kd-name" title={`Measured between two joints of the ${d.root} design, ${holdLabel(d.travel)}`}>
          {dimensionLabel(d)} <span className="muted">· {d.root}{d.travel ? ` · ${holdLabel(d.travel)}` : ''}</span>
        </span>
        <select value={choice} style={{ maxWidth: 130 }} onChange={(e) => setMeasuredChoice(d.id, e.target.value as MeasuredChoice)}
          title="Known: held at its value · Find it for me: the optimizer keeps it within the range · Not sure: left as it is">
          {(['known', 'find', 'unsure'] as const).map((c) => <option key={c} value={c}>{CHOICE_LABEL[c]}</option>)}
        </select>
      </div>
      <div className="kd-line">
        <span className="muted">now</span>
        <NumBox value={now === null ? '' : r1(now)} width={80} onSet={(n) => setMeasuredValue(d.id, n)}
          title={choice === 'known' ? 'Held at this value: type one to move the points' : 'Type a value to move the points'} /> {unit}
        {bad && <span className="kd-warn" title="The held value can't be met with the points free to move">⚠ not met</span>}
      </div>
      {choice === 'find' && (
        <div className="kd-line">
          <span className="muted">range </span>
          <NumBox value={d.lo === undefined ? '' : r1(d.lo)} width={64} onSet={(n) => setMeasuredBound(d.id, 'lo', n)} />
          {' – '}
          <NumBox value={d.hi === undefined ? '' : r1(d.hi)} width={64} onSet={(n) => setMeasuredBound(d.id, 'hi', n)} /> {unit}
          {outside && <span className="kd-warn" title="The design is outside the range now: Find the best design brings it in">⚠ outside</span>}
        </div>
      )}
      <div className="kd-actions">
        <button className="link-btn" onClick={() => setMeasure(!measure)} aria-expanded={measure}>How to measure</button>
        <button className="link-btn" onClick={() => goToDimension(d.root, d.a, d.b)}>Show in 3D</button>
        <button className="link-btn" onClick={() => removeMeasured(d.id)}
          title={choice === 'known' ? 'Take it off the list (it stays held: Locks → Held dimensions)' : 'Take it off the list (dropped)'}>Remove</button>
      </div>
      {measure && (
        <p className="hint kd-measure">
          {isAngleMeasure(d.measure)
            ? 'With the car level at ride height, measure the angle between the two joint centres in that view (an angle finder on a straight edge held across both).'
            : `Between the two joint centres${d.measure === 'distance' ? ', straight' : d.measure === 'dx' ? ', across the car only' : d.measure === 'dy' ? ', height only (from a level surface)' : ', along the car only'}, with the car at ride height${d.travel ? ` moved ${holdLabel(d.travel).replace('at ', 'to ')}` : ''}.`}
        </p>
      )}
    </div>
  );
}

/** Suggestions for a use case: which dimensions to set Known and which to let the optimizer find. */
function Suggestions({ s }: { s: AppState }) {
  const useCase = useApp((x) => x.useCase);
  const notify = useApp((x) => x.notify);
  const [pick, setPick] = useState<keyof typeof USE_CASE_DIMS | null>(null);
  const id = pick ?? useCase ?? 'none';
  const items = allDims(s);
  const rows = USE_CASE_DIMS[id].filter((sg) => items.some((it) => it.d === sg.d));
  const done = (d: KeyDim, state: string) => items.filter((it) => it.d === d).every((it) => { const st = dimState(s, it.root, it.d); return st === state || st === 'linked'; });
  const allDone = rows.every((sg) => done(sg.d, sg.state));
  return (
    <Section title="Suggestions" open={!allDone}>
      <div className="kd-line">
        <span className="muted">For</span>
        <select value={id} onChange={(e) => setPick(e.target.value as keyof typeof USE_CASE_DIMS)}>
          <option value="none">any car</option>
          {USE_CASES.map((u) => <option key={u.id} value={u.id}>{u.label}{u.id === useCase ? ' (this design)' : ''}</option>)}
        </select>
      </div>
      <ul className="kd-suggest">
        {rows.map((sg) => (
          <li key={sg.d} className={done(sg.d, sg.state) ? 'done' : ''}>
            <b>{DIM_LABEL[sg.d]}</b>: {sg.state === 'known' ? 'Known' : 'Find it for me'} <span className="muted">— {sg.why}</span>
          </li>
        ))}
      </ul>
      <div className="jm-row">
        <button className="wide-btn" disabled={allDone} onClick={() => {
          const n = applySuggestions(id);
          notify(`${n} key dimension${n === 1 ? '' : 's'} set as suggested. Type the Known ones' values; adjust the Find ranges.`, 'info');
        }}>{allDone ? 'All set as suggested' : 'Use these'}</button>
      </div>
    </Section>
  );
}

export function KeyDimensionsPage({ model }: { model: VehicleModel | null }) {
  useDimSubscriptions();
  const shown = useApp((x) => x.keyDimShown);
  useApp((x) => x.dimViolations); useApp((x) => x.measure); useApp((x) => x.activeCorner); // (the measured cards)
  const [view, setView] = useState<'front' | 'rear'>('front');
  const s = useApp.getState();
  const modelRide = model?.rideHeight && Number.isFinite(model.rideHeight.front) && Number.isFinite(model.rideHeight.rear) ? model.rideHeight : null;
  const ride = rideNow(s, modelRide);
  const items = allDims(s);
  if (!items.length) return <div className="inspector"><p className="hint">This car has no key dimensions to set (its suspension types offer none).</p></div>;
  const n = dimCounts(s);
  const measured = keyMeasures(s);
  const added = items.filter((it) => isAdded(s, it.root, it.d));
  const rest = items.filter((it) => !isAdded(s, it.root, it.d));
  const rootF = rootOf('FL', s.links), rootR = rootOf('RL', s.links);
  const frontRoot = view === 'rear' && rootR !== rootF ? rootR : rootF;

  const pick = (it: DimItem) => {
    if (!isAdded(s, it.root, it.d)) { addDim(it.root, it.d); useApp.setState({ keyDimShown: it.key }); }
    else showDim(it.key);
  };
  const markFor = (root: CornerId) => (d: KeyDim, x1: number, y1: number, x2: number, y2: number, at?: 'above' | 'below' | 'right' | 'left') => {
    const r = CAR_DIMS.includes(d) ? rootF : root;
    const it = items.find((x) => x.root === r && x.d === d);
    if (!it) return null;
    return <DimMark key={it.key} x1={x1} y1={y1} x2={x2} y2={y2} item={it} look={lookOf(s, it.root, d)} shown={shown === it.key} value={valueOf(s, it.root, d, ride)} labelAt={at} onPick={pick} />;
  };

  return (
    <div className="inspector key-dims-page">
      <p className="kd-status" title="Known: locked · to find: the optimizer picks them within their ranges · estimated: added but Not sure (left as they are)">
        <b>{n.known}</b> known · <b className="kd-c-find">{n.find}</b> to find · <b className="kd-c-est">{n.estimated}</b> estimated
        {n.linked > 0 && <> · <b>{n.linked}</b> linked</>}
      </p>
      <Hint>
        The numbers you design to. Click a faint one to add it; then say whether you <b>know</b> it (locked), want the optimizer
        to <b>find it for you</b> within a min–max, or are <b>not sure</b> (left as it is, an estimate). Typing a value moves the points.
      </Hint>
      {rootR !== rootF && (
        <nav className="seg-switch" role="tablist">
          <button role="tab" aria-selected={view === 'front'} className={`chip${view === 'front' ? ' on' : ''}`} onClick={() => setView('front')}>Front design</button>
          <button role="tab" aria-selected={view === 'rear'} className={`chip${view === 'rear' ? ' on' : ''}`} onClick={() => setView('rear')}>Rear design</button>
        </nav>
      )}
      <FrontView s={s} root={frontRoot} ride={ride} mark={markFor(frontRoot)} />
      <SideView s={s} ride={ride} mark={markFor(frontRoot)} />
      <p className="kd-legend small-text">
        <span className="kd-dim known">Known</span> · <span className="kd-dim find">Find it for me</span> · <span className="kd-dim est">Not sure</span> · <span className="kd-dim off">not added</span>
        {isMirrored(s.links, frontRoot) ? ' · widths left to right' : ' · widths from the centerline'}
      </p>
      <div className="jm-row">
        <button className="wide-btn primary" onClick={requestVehicleRun}
          title="Run the whole-car optimizer (Optimize → Whole car): it moves the Find it for me dimensions within their ranges, and any other free values, toward its goals; Known ones stay">
          ▶ Find the best design
        </button>
      </div>
      {n.find === 0 && <p className="hint">Nothing is set to <b>Find it for me</b> yet: the optimizer would move only the other free values (Locks → Free for the optimizer).</p>}

      <Section title={`Your key dimensions (${added.length})`}>
        {!added.length && <p className="hint">None yet: click a faint dimension in the drawing or below, or use the suggestions.</p>}
        {added.map((it) => <DimCard key={it.key} s={s} it={it} look={lookOf(s, it.root, it.d)} shown={shown === it.key} />)}
      </Section>
      <Section title={`Measured (${measured.length})`} open={measured.length > 0}>
        {!measured.length && (
          <p className="hint">
            Any dimension between two joints can be a key dimension: in the Corner view, pick two joints with the Measure
            tool and click ☆ next to a value (or ☆ on a held dimension in Locks).
          </p>
        )}
        {measured.map((d) => <MeasuredCard key={d.id} s={s} d={d} />)}
      </Section>
      {rest.length > 0 && (
        <Section title={`Not added (${rest.length})`}>
          <div className="kd-add-list">
            {rest.map((it) => {
              const tag = tagOf(s, it.root, it.d);
              const v = valueOf(s, it.root, it.d, ride);
              return (
                <button key={it.key} className="chip kd-add" data-kd-add={it.key} title={`${DIM_HINT[it.d]} Click to add.`} onClick={() => addDim(it.root, it.d)}>
                  + {DIM_LABEL[it.d]}{tag ? ` · ${tag}` : ''} <span className="muted">{Number.isFinite(v) ? `${r1(v)} mm` : ''}</span>
                </button>
              );
            })}
          </div>
        </Section>
      )}
      <Suggestions s={s} />
    </div>
  );
}

