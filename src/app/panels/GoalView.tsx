/**
 * Round 39, O6: the Optimize tab's middle — the goal or limit clicked in the list. What it is now and what the row asks,
 * on a scale; and by kind the curve through the travel, the corner to scale, the tires of a load case, a lean, or the
 * parts' strength (goalPicture.ts). During a run (and with its result) the design found so far is drawn over the one it
 * started from, with every goal's start, best so far and target. The 3D view is a click away (the switch at the top).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';
import type { DoubleWishboneGeometry } from '../../core/suspension/doubleWishbone';
import { goalValue, GOAL_META, reportCorner, sampleCorner, type CornerProblem, type CornerSamples, type GoalKind } from '../../core/optimize/corner';
import { evaluateVehicle, reportVehicle, vehicleGoalValue, VEHICLE_GOAL_META, type VehicleEval, type VehicleGoalKind, type VehicleProblem } from '../../core/optimize/vehicle';
import { fmt } from './FieldRows';
import { cornerKindOf, isScoped, metaOf, rowCorners, rowCovers, scopeText, usedByCar, type GoalRow, type ListKind } from '../goalList';
import { limitMeta, type LimitRow } from '../limitList';
import { ackermannDrawing, aimEnds, antiBasis, aimOfGoal, aimOfLimit, carCurveAim, carCurveOf, caseFor, curveAim, curveOf, cutAt, dropDrawing, frontDrawing, meets, pictureOf, scaleSpan, shownUntil, sideDrawing, tipDrawing, tireBars, type Aim, type Curve, type Drawing, type P2 } from '../goalPicture';
import { pickRow, useGoalView, useOptimizeMenu } from '../optimizeMenuStore';
import { rootOf, useApp } from '../store';
import { toDisplay, useDisplay } from '../units';
import { currentResult, useRun as useTestRun } from './TestsPanels';
import { goalNumber, sampleOf, solvedNow, useBlocks, useCarProblem, useCornerProblem, useCornerRun, useVehicleRun } from './OptimizePanel';
import { numbersOf, scaleText, ticksOf } from './Slider';

type Geoms = Partial<Record<CornerId, DoubleWishboneGeometry>>;
type ReportRow = { kind: string; target: number; before: number | null; after: number | null; lo?: number; hi?: number; corners?: CornerId[]; root?: CornerId };
/** The design a run has so far (or ended with), and its goals before and after. */
interface Found { geoms: Geoms; car: VehicleEval | null; rows: ReportRow[] }

const isCar = (p: CornerProblem | VehicleProblem): p is VehicleProblem => 'designs' in p;
const at = <T,>(m: Partial<Record<CornerId, T>>, root: CornerId): T | undefined => m[root];

/** A box's size as it is drawn. */
function useBox(): [React.RefObject<HTMLDivElement | null>, { w: number; h: number }] {
  const ref = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState({ w: 640, h: 320 });
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const look = () => { if (el.clientWidth) setBox({ w: el.clientWidth, h: el.clientHeight }); };
    look();
    const o = new ResizeObserver(look);
    o.observe(el);
    return () => o.disconnect();
  }, []);
  return [ref, box];
}

/** The design found so far, worked out from the run's numbers every now and then (it takes 5–600 ms each time). */
function useFound(corner: boolean, root: CornerId, needCar: boolean): Found | null {
  const useRun = corner ? useCornerRun : useVehicleRun;
  const { running, progress, result, problem } = useRun();
  const [live, setLive] = useState<Found | null>(null);
  const timer = useRef<number>(0), wait = useRef(300), want = useRef(needCar);
  want.current = needCar;
  const of = (p: CornerProblem | VehicleProblem, r: object): Found => {
    const x = r as { geometry?: DoubleWishboneGeometry; geometries?: Geoms; goals: ReportRow[]; designGoals?: ReportRow[] };
    const geoms = x.geometries ?? { [root]: x.geometry };
    return { geoms, car: isCar(p) && want.current ? evaluateVehicle(p, geoms) : null, rows: [...x.goals, ...(x.designGoals ?? [])] };
  };
  useEffect(() => {
    if (!running) { window.clearTimeout(timer.current); timer.current = 0; wait.current = 300; setLive(null); return; }
    if (!progress || !problem || timer.current) return;
    timer.current = window.setTimeout(() => {
      timer.current = 0;
      const x = useRun.getState().progress?.x, t0 = performance.now();
      try { if (x) setLive(of(problem, isCar(problem) ? reportVehicle(problem, x) : reportCorner(problem, x))); } catch { /* the next one */ }
      wait.current = Math.max(1500, 8 * (performance.now() - t0));
    }, wait.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [running, progress, problem]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const ended = useMemo(() => (result && problem ? of(problem, result) : null), [result, problem, needCar]);
  return running ? live : ended;
}

/** The car solved as it is now, once the user stops changing it. */
function useSolved(p: VehicleProblem | null): VehicleEval | null | undefined {
  const interacting = useApp((s) => s.interacting);
  const [got, setGot] = useState<{ p: VehicleProblem; e: VehicleEval | null } | null>(null);
  useEffect(() => {
    if (!p || interacting) return;
    const t = window.setTimeout(() => { try { setGot({ p, e: solvedNow(p) }); } catch { setGot({ p, e: null }); } }, 500);
    return () => window.clearTimeout(t);
  }, [p, interacting]);
  // (The last one stays up while the next is worked out.)
  return p ? got?.e : null;
}

export function GoalView() {
  const tab = useOptimizeMenu((s) => s.tab);
  const topic = useOptimizeMenu((s) => s.topic[tab]);
  const picked = useGoalView((s) => s.picked);
  const goals = useApp((s) => s.vehicleOptimizer.goals);
  const limits = useApp((s) => s.vehicleOptimizer.limits);
  const links = useApp((s) => s.links);
  const active = useApp((s) => rootOf(s.activeCorner, s.links));
  const corner = tab === 'corner';
  // The rows this optimizer has; the one clicked, else the first one on of the list shown.
  const mine = (r: { kind: ListKind; corners?: CornerId[] }) => !corner || (!!cornerKindOf(r.kind) && CORNER_IDS.some((id) => rootOf(id, links) === active && rowCovers(r, id)));
  const G = goals.filter(mine), L = limits.filter(mine);
  const chosen = picked && (picked.list === 'goals' ? G : L).find((r) => r.id === picked.id);
  const list = chosen ? picked!.list : topic === 'limits' && L.some((l) => l.on) ? 'limits' : 'goals';
  const row = chosen ?? (list === 'limits' ? L.find((l) => l.on) : G.find((g) => g.on) ?? G[0] ?? L[0]);
  if (!row) return <div className="goal-slot"><p className="hint goal-none">No goals or limits yet: add one in the list, then click its name to see it here.</p></div>;
  return <Picked key={`${tab}:${list}:${row.id}`} list={chosen || list === 'limits' ? list : G.includes(row as GoalRow) ? 'goals' : 'limits'} row={row} corner={corner} active={active} />;
}

function Picked({ list, row, corner, active }: { list: 'goals' | 'limits'; row: GoalRow | LimitRow; corner: boolean; active: CornerId }) {
  const links = useApp((s) => s.links);
  const blocked = useBlocks().get(row.id);
  const disp = useDisplay();
  const kind = row.kind, ck = cornerKindOf(kind);
  // A design's own number (one per design in scope), or the car's.
  const ofDesign = corner || usedByCar(kind) === 'design';
  const picture = pictureOf(kind, corner);
  const roots = corner ? [active] : kind === 'antiDive' ? [rootOf('FL', links)] : kind === 'antiSquat' ? [rootOf('RL', links)]
    : [...new Set(rowCorners(row).map((id) => rootOf(id, links)))];
  const [rootPick, setRoot] = useState<CornerId | null>(null);
  const root = rootPick && roots.includes(rootPick) ? rootPick : roots.includes(active) ? active : roots[0]!;
  const steered = ['scrubLimit', 'parkingEffort', 'steeringEffort', 'recentering'].includes(kind);
  const drawsDesign = picture === 'curve' || picture === 'front' || picture === 'side' || picture === 'top';

  const cornerP = useCornerProblem().problem, carP = useCarProblem().problem;
  const mode = corner ? useCornerRun : useVehicleRun;
  const runP = mode((s) => (s.running || s.result ? s.problem ?? null : null));
  const running = mode((s) => s.running);
  const problem = runP ?? (corner ? cornerP : carP);
  const car = isCar(problem) ? problem : null;
  const found = useFound(corner, active, !ofDesign);
  const solved = useSolved(car && !ofDesign ? car : null);

  const geomNow = isCar(problem) ? problem.designs[root]?.geometry : problem.geometry;
  const geomNew = found ? at(found.geoms, root) : undefined;
  /** As the lists work a value out (the same samples), and finer for a curve. */
  const look = (g: DoubleWishboneGeometry | undefined, fine: boolean): CornerSamples | null => {
    if (!g || !ck) return null;
    try {
      if (!isCar(problem)) return sampleOf(fine ? { ...problem, samples: 21 } : problem, g);
      return sampleCorner(g, { droop: -Math.abs(problem.droop), bump: Math.abs(problem.bump), samples: fine ? 21 : 9, wheelbase: problem.wheelbase, goals: [{ kind: ck, target: GOAL_META[ck].target, weight: 1 }] });
    } catch { return null; }
  };
  const drawK = ck ?? 'antiAngle';
  const samples = (g: DoubleWishboneGeometry | undefined) => {
    if (!g || !(drawsDesign || ofDesign)) return null;
    if (ck) return { rough: ofDesign ? look(g, false) : null, fine: look(g, true) };
    return { rough: null, fine: isCar(problem) ? sampleCorner(g, { droop: -Math.abs(problem.droop), bump: Math.abs(problem.bump), samples: 21, wheelbase: problem.wheelbase, goals: [{ kind: drawK, target: 0, weight: 1 }] }) : null };
  };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const now = useMemo(() => samples(geomNow), [geomNow, problem, kind, corner]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const next = useMemo(() => samples(geomNew), [geomNew, problem, kind, corner]);

  const slope = 'target' in row ? row.target.value : 0;
  const valueOf = (s: ReturnType<typeof samples>, e: VehicleEval | null | undefined): number | null => {
    if (ofDesign) return s?.rough && ck ? goalValue(ck, s.rough, slope) : null;
    if (!e || !car) return null;
    const v = vehicleGoalValue(kind as VehicleGoalKind, car, e, isScoped(kind) && row.corners?.length ? row.corners : undefined);
    return v !== null && Number.isFinite(v) ? v : null;
  };
  const start = valueOf(now, solved), best = found ? valueOf(next, found.car) : null;
  const value = found ? best : start;

  const isGoal = list === 'goals';
  const m = corner && ck ? GOAL_META[ck] : metaOf(kind);
  const unit = isGoal ? (kind === 'bumpSteer' ? '°' : m.unit) : limitMeta(kind).unit;
  const aim = isGoal ? aimOfGoal(row as GoalRow) : aimOfLimit(row as LimitRow);
  const say = (v: number | null) => { const t = disp.text(goalNumber(unit, v), unit); return `${t.text}${v === null || !t.unit ? '' : ` ${t.unit}`}`; };
  const good = meets(aim, value, isGoal ? m.tolerance : 1e-9);
  const off = value === null ? 0 : Math.max(aim.lo - value, value - aim.hi, 0);
  const extra = isGoal && kind === 'bumpSteer' && corner && slope ? ` along ${disp.text(fmt(slope, 3), '°/100 mm').text} ${disp.conv('°/100 mm').unit}` : '';
  const wants = aim.wants === 'more' ? 'as much as possible' : aim.wants === 'less' ? 'as little as possible'
    : kind === 'bumpSteer' && isGoal ? `none${extra}`
    : aim.lo === aim.hi ? say(aim.lo) : aim.lo === -Infinity && aim.hi === Infinity ? 'not set' : aim.lo === -Infinity ? `at most ${say(aim.hi)}` : aim.hi === Infinity ? `at least ${say(aim.lo)}` : `${say(aim.lo)} to ${say(aim.hi)}`;
  const name = isGoal ? m.label : limitMeta(kind).short;
  return (
    <div className="goal-slot">
      <div className="goal-view">
        <header className="goal-title">
          <h3>{name}</h3>
          <span className="muted">{isGoal ? 'Goal' : 'Limit'}{isScoped(kind) || corner ? ` · ${corner ? `${active} design` : scopeText(row)}` : ' · whole car'}{row.on ? '' : ' · off'}</span>
          {drawsDesign && roots.length > 1 && (
            <span className="goal-roots" role="group" aria-label="Which design is drawn">
              {roots.map((r) => <button key={r} className={`chip${r === root ? ' on' : ''}`} onClick={() => setRoot(r)} title={`Draw the ${r} design`}>{r}</button>)}
            </span>
          )}
        </header>
        {blocked && <p className="hint warn-text">⛔ {blocked} Left out of a run.</p>}
        <div className="goal-read">
          {found && <Read label="Start" text={say(start)} />}
          <Read label={found ? (running ? 'Best so far' : 'Result') : 'Now'} text={value === null && (solved === undefined && !ofDesign) ? '…' : say(value)} main />
          <Read label={isGoal ? 'Target' : 'Allowed'} text={wants} />
          {good !== null && <Read label={isGoal ? 'Miss' : 'Past it by'} text={good ? (isGoal ? '✓ met' : '✓ inside') : say(off)} tone={good ? 'ok' : isGoal ? undefined : 'warn'} />}
        </div>
        {value !== null && <Scale unit={unit} aim={aim} start={found ? start : null} value={value} tolerance={m.tolerance} />}
        {value === null && !(solved === undefined && !ofDesign) && (
          <p className="hint">{ofDesign ? 'This design has no such number (it doesn’t steer, or has no damper).' : kind === 'testTime' ? 'Its number is the tests’ times, below.' : row.on ? 'The load cases in use give no number for it.' : 'Worked out only while it is on: turn it on in the list to see its number.'}</p>
        )}
        <div className="goal-picture">
          <PictureOf {...{ kind, picture, aim, slope: isGoal ? slope : 0, corner, root, row, car }}
            wheelbase={isCar(problem) ? problem.wheelbase : problem.wheelbase ?? 1550} found={found?.geoms ?? null}
            now={now?.fine ?? null} next={next?.fine ?? null} geomNow={geomNow} geomNew={geomNew} carNow={solved ?? null} carNew={found?.car ?? null} start={start} value={value} running={!!found} />
        </div>
        <p className="hint goal-about">{(isGoal ? m.hint : limitMeta(kind).hint)}{steered ? ' The design drawn is the steered one picked above.' : ''}</p>
        {(running || found) && <Board rows={found?.rows ?? []} corner={corner} done={!running} />}
      </div>
    </div>
  );
}

const Read = ({ label, text, main, tone }: { label: string; text: string; main?: boolean; tone?: 'ok' | 'warn' }) => (
  <div className={`goal-fig${main ? ' main' : ''}${tone ? ` ${tone}` : ''}`}><span>{label}</span><b>{text}</b></div>
);

// ---------------------------------------------------------------- the scale

/** Where the number is, where it should be, and (in a run) where it started. */
function Scale({ unit: base, aim, start, value, tolerance }: { unit: string; aim: Aim; start: number | null; value: number; tolerance: number }) {
  const disp = useDisplay();
  const c = disp.conv(base), to = (v: number) => (Number.isFinite(v) ? toDisplay(v, c) : v);
  const [ref, { w }] = useBox();
  const [lo, hi] = scaleSpan([start, value], aim, tolerance).map(to) as [number, number];
  const L = 14, W = Math.max(120, w - 2 * L);
  const x = (v: number) => L + ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo)) * W;
  const ticks = ticksOf(lo, hi, W);
  // (The ends are where the scale stops, not round numbers: no label there.)
  const nums = numbersOf(ticks, x).slice(1, -1);
  const [a, b] = [to(aim.lo), to(aim.hi)], v = to(value), s = start === null ? null : to(start);
  const open = aim.wants !== 'within' || (aim.lo === -Infinity && aim.hi === Infinity);
  const target = aim.lo === aim.hi;
  return (
    <div className="goal-scale" ref={ref}>
      <svg width={w} height={74} role="img" aria-label={`The number on a scale from ${scaleText(lo)} to ${scaleText(hi)} ${c.unit}`}>
        {!open && !target && <rect className="allowed" x={x(a)} width={Math.max(2, x(b) - x(a))} y={24} height={20} />}
        <line className="axis" x1={L} x2={L + W} y1={44} y2={44} />
        {ticks.slice(1, -1).map((t) => <line key={t.at} className="axis" x1={x(t.at)} x2={x(t.at)} y1={44} y2={t.main ? 51 : 48} />)}
        {nums.map((n) => <text key={n.at} className="tick" x={x(n.at)} y={64} textAnchor="middle">{n.text}</text>)}
        {!open && [...new Set([a, b])].filter(Number.isFinite).map((e) => (
          <g key={e}>
            <line className="aim" x1={x(e)} x2={x(e)} y1={18} y2={44} />
            <text className="lab" x={Math.min(w - 26, Math.max(26, x(e)))} y={12} textAnchor="middle">{target ? 'target' : e === a ? 'at least' : 'at most'}</text>
          </g>
        ))}
        {s !== null && <><line className="path" x1={x(s)} x2={x(v)} y1={34} y2={34} /><circle className="start" cx={x(s)} cy={34} r={5}><title>Start</title></circle></>}
        <circle className="value" cx={x(v)} cy={34} r={6.5} />
      </svg>
    </div>
  );
}

// ---------------------------------------------------------------- the pictures

function PictureOf(p: {
  kind: ListKind; picture: ReturnType<typeof pictureOf>; aim: Aim; slope: number; corner: boolean; root: CornerId; row: GoalRow | LimitRow; car: VehicleProblem | null;
  wheelbase: number; found: Geoms | null;
  now: CornerSamples | null; next: CornerSamples | null; geomNow?: DoubleWishboneGeometry; geomNew?: DoubleWishboneGeometry;
  carNow: VehicleEval | null; carNew: VehicleEval | null; start: number | null; value: number | null; running: boolean;
}): ReactNode {
  const { kind, aim } = p;
  if (p.picture === 'curve') {
    const now = p.now && curveOf(kind, p.now), next = p.next && curveOf(kind, p.next);
    return now ? <CurveChart now={next ?? now} start={next ? now : null} aim={curveAim(kind, aim, p.slope, now.x)} target={!aim.limit && aim.lo === aim.hi} /> : null;
  }
  if (p.picture === 'front' || p.picture === 'side') {
    const c = p.now?.chars[p.now.i0], n = p.next?.chars[p.next.i0];
    if (!c || !p.geomNow) return null;
    const make = (g: DoubleWishboneGeometry, x: typeof c, v: number | null) => (p.picture === 'front' ? frontDrawing(kind, g, x, aim) : sideDrawing(kind, g, x, aim, !isFront(p.root), p.car && (kind === 'antiDive' || kind === 'antiSquat') ? antiBasis(kind, p.car, v, x) : undefined));
    const old = make(p.geomNow, c, p.start);
    return n && p.geomNew ? <DrawingOf d={make(p.geomNew, n, p.value)} was={old} /> : <DrawingOf d={old} />;
  }
  if (p.picture === 'carCurve') return p.car && <CarCurve kind={kind} car={p.car} aim={aim} found={p.found} />;
  if (p.picture === 'top') {
    const c = p.now?.chars[p.now.i0], n = p.next?.chars[p.next.i0], tire = p.geomNow && { radius: p.geomNow.wheel.radius, width: p.geomNow.wheel.width ?? 160 };
    if (!c || !tire || p.value === null) return null;
    const make = (x: typeof c, v: number) => ackermannDrawing(v, aim, p.wheelbase, 2 * Math.abs((x.steeringAxisAtGround ?? x.contactPoint).x), tire);
    return <DrawingOf d={make(n ?? c, p.value)} was={p.running && p.start !== null ? make(c, p.start) : undefined} />;
  }
  if (p.picture === 'tip' || p.picture === 'drop') {
    const e = p.carNew ?? p.carNow, g = Object.values(e?.geometries ?? {})[0];
    if (!e || !g || !p.car || p.value === null) return null;
    const tire = { radius: g.wheel.radius, width: g.wheel.width ?? 160 }, car = p.car;
    const make = (x: VehicleEval, v: number) => (p.picture === 'drop' ? dropDrawing(v, aim, car.wheelbase, tire.radius, x.drop)
      : tipDrawing(v, aim, car.cg.height, CORNER_IDS.reduce((t, id) => t + Math.abs(x.chars[id].halfTrack), 0) / 4, tire));
    return <DrawingOf d={make(e, p.value)} was={p.running && p.carNow && p.start !== null ? make(p.carNow, p.start) : undefined} />;
  }
  if (p.picture === 'axles') return <Axles kind={kind} now={p.carNew ?? p.carNow} was={p.carNew ? p.carNow : null} />;
  if (p.picture === 'times') return <Times />;
  if (p.picture === 'tires') return <Tires kind={kind} now={p.carNew ?? p.carNow} was={p.carNew ? p.carNow : null} corners={rowCorners(p.row)} />;
  if (p.picture === 'lean') return p.value === null ? null : <Lean kind={kind} value={p.value} was={p.running ? p.start : null} aim={aim} />;
  if (p.picture === 'parts') return <Parts now={p.carNew ?? p.carNow} />;
  return null;
}

/** The shimmy margin over the speeds, or the steering let go: worked out here from the car's problem. */
function CarCurve({ kind, car, aim, found }: { kind: ListKind; car: VehicleProblem; aim: Aim; found: Geoms | null }) {
  const now = useMemo(() => { try { return carCurveOf(kind, car); } catch { return null; } }, [kind, car]);
  const next = useMemo(() => { try { return found ? carCurveOf(kind, car, found) : null; } catch { return null; } }, [kind, car, found]);
  if (!now) return null;
  const all = next ? [next, now] : [now], end = kind === 'shimmy' ? Infinity : shownUntil(all, aim);
  const [a, b] = all.map((c) => cutAt(c, end));
  return <CurveChart now={a!} start={b ?? null} aim={carCurveAim(kind, aim, a!.x)} target={false} />;
}

/** The two axles where the car runs out of cornering grip: which goes first, and what the other has left. */
function Axles({ kind, now, was }: { kind: ListKind; now: VehicleEval | null; was: VehicleEval | null }) {
  const of = (e: VehicleEval | null) => (kind === 'brakingLimit' ? e?.brakeLimit : e?.limit) ?? null;
  const l = of(now), l0 = of(was);
  if (!l) return null;
  const use = (x: typeof l, axle: 'front' | 'rear') => (x.axle === axle ? 1 : x.other);
  return (
    <figure className="goal-chart">
      <figcaption>Grip used by each axle at {fmt(l.g, 2)} g{kind === 'brakingLimit' ? ', while braking' : ''} <span className="muted">(100 % = sliding)</span></figcaption>
      <div className="goal-parts">
        {(['front', 'rear'] as const).map((axle) => (
          <div key={axle}>
            <span>{axle === 'front' ? 'Front axle' : 'Rear axle'}</span>
            <span className="part-bar"><i className={l.axle === axle ? 'over' : ''} style={{ width: `${100 * Math.min(1, use(l, axle))}%` }} /></span>
            <b>{fmt(100 * use(l, axle), 0)} %{l0 && <span className="muted small-text"> (start {fmt(100 * use(l0, axle), 0)} %)</span>}</b>
          </div>
        ))}
      </div>
      <p className="hint">{l.axle === 'front' ? 'The front goes first: the car pushes wide (understeer).' : 'The rear goes first: the car spins (oversteer).'} The nearer the other axle is to 100 % too, the more of the car’s grip is used.</p>
    </figure>
  );
}

/** Where the tests' time goes: each segment's, from the last runs on the design as it is. */
function Times() {
  const tests = useApp((s) => s.tests), results = useTestRun((s) => s.results);
  const [pick, setPick] = useState<string | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const runs = useMemo(() => tests.flatMap((t) => { const r = currentResult(t.id); return r?.time !== undefined ? [{ t, r, time: r.time }] : []; }), [tests, results]);
  const one = runs.find((x) => x.t.id === pick) ?? runs[0];
  if (!one) return <p className="hint">Run the tests (Tests tab) with their speeds as maximums to see here where the time goes.</p>;
  const rows = one.r.segments.filter((s) => s.time !== undefined), most = Math.max(...rows.map((s) => s.time!), 1e-9);
  return (
    <figure className="goal-chart">
      <figcaption>Time in each segment of
        <span className="goal-roots">{runs.map((x) => <button key={x.t.id} className={`chip${x === one ? ' on' : ''}`} onClick={() => setPick(x.t.id)}>{x.t.name} · {fmt(x.time, 2)} s</button>)}</span>
      </figcaption>
      <div className="goal-parts">
        {rows.map((s) => (
          <div key={s.index}>
            <span>{one.t.segments[s.index]?.name || `Segment ${s.index + 1}`}</span>
            <span className="part-bar"><i style={{ width: `${(100 * s.time!) / most}%` }} /></span>
            <b>{fmt(s.time, 2)} s</b>
          </div>
        ))}
      </div>
    </figure>
  );
}

/** A curve through the travel (or along what it says), with what the row asks of it. */
function CurveChart({ now, start, aim, target }: { now: Curve; start: Curve | null; aim: { lo: number[]; hi: number[] } | null; target: boolean }) {
  const disp = useDisplay();
  const [ref, { w, h }] = useBox();
  const [hover, setHover] = useState<number | null>(null);
  const along = now.along ?? { text: 'through the travel', unit: 'mm', digits: 0, ends: ['droop', 'bump'] };
  const cy = disp.conv(now.unit), cx = disp.conv(along.unit);
  const Y = (v: number) => (Number.isFinite(v) ? toDisplay(v, cy) : v), X = (v: number) => toDisplay(v, cx);
  const pad = { l: 58, r: 74, t: 14, b: 40 };
  const seen = [...now.y, ...(start?.y ?? [])].filter(Number.isFinite).map(Y);
  if (seen.length < 2) return null;
  // (A limit far from the curve doesn't flatten it: the scale goes to three times the curve's own size.)
  const size = Math.max(...seen.map(Math.abs), Math.abs(Y(now.small ?? (now.unit === '°' ? 0.05 : 1))));
  const asked = aim ? [...aim.lo, ...aim.hi].filter(Number.isFinite).map(Y).filter((v) => Math.abs(v) <= 3 * size) : [];
  const top = Math.max(...seen, ...asked, 0), low = Math.min(...seen, ...asked, 0), room = Math.max((top - low) * 0.12, size * 0.05);
  const [y0, y1] = [low - room, top + room], xs = now.x.map(X), [x0, x1] = [xs[0]!, xs.at(-1)!];
  const sx = (x: number) => pad.l + ((x - x0) / (x1 - x0)) * (w - pad.l - pad.r);
  const sy = (y: number) => pad.t + ((y1 - Math.min(y1, Math.max(y0, y))) / (y1 - y0)) * (h - pad.t - pad.b);
  const path = (ys: readonly number[]) => ys.map((y, i) => (Number.isFinite(y) ? `${i && Number.isFinite(ys[i - 1]!) ? 'L' : 'M'}${sx(xs[i]!).toFixed(1)},${sy(Y(y)).toFixed(1)}` : '')).join('');
  const both = aim && [...xs.map((x, i) => `${sx(x)},${sy(Y(aim.hi[i]!))}`), ...xs.map((x, i) => `${sx(x)},${sy(Y(aim.lo[i]!))}`).reverse()].join(' ');
  const yt = ticksOf(y0, y1, h - pad.t - pad.b).filter((t) => t.main).slice(1, -1), xt = numbersOf(ticksOf(x0, x1, w - pad.l - pad.r), sx);
  const end = (y: readonly number[]) => sy(Y(y.at(-1)!));
  const labels = [{ text: start ? 'best' : 'now', y: end(now.y) }, ...(start ? [{ text: 'start', y: end(start.y) }] : []), ...(aim && target ? [{ text: 'target', y: end(aim.hi) }] : [])].filter((l) => Number.isFinite(l.y)).sort((a, b) => a.y - b.y);
  labels.forEach((l, i) => { if (i && l.y - labels[i - 1]!.y < 15) l.y = labels[i - 1]!.y + 15; });
  const move = (e: PointerEvent<SVGSVGElement>) => {
    const u = e.clientX - e.currentTarget.getBoundingClientRect().left;
    setHover(xs.reduce((b, x, i) => (Math.abs(sx(x) - u) < Math.abs(sx(xs[b]!) - u) ? i : b), 0));
  };
  const num = (v: number) => fmt(Y(v), now.digits);
  return (
    <figure className="goal-chart">
      <figcaption>{now.title} <span className="muted">{cy.unit ? `(${cy.unit}) ` : ''}{along.text}</span>{aim && !target && <span className="muted key"><i className="allowed" />allowed</span>}</figcaption>
      <div className="goal-canvas" ref={ref}>
        <svg width={w} height={h} role="img" aria-label={`${now.title} ${along.text}`} onPointerMove={move} onPointerLeave={() => setHover(null)}>
          {yt.map((t) => <g key={t.at}><line className="grid" x1={pad.l} x2={w - pad.r} y1={sy(t.at)} y2={sy(t.at)} /><text className="tick" x={pad.l - 8} y={sy(t.at) + 4} textAnchor="end">{scaleText(t.at)}</text></g>)}
          {both && !target && <polygon className="allowed" points={both} />}
          <line className="axis" x1={pad.l} x2={w - pad.r} y1={h - pad.b} y2={h - pad.b} />
          {x0 <= 0 && <line className="axis" x1={sx(0)} x2={sx(0)} y1={pad.t} y2={h - pad.b} />}
          {now.along && y0 < 0 && <line className="axis" x1={pad.l} x2={w - pad.r} y1={sy(0)} y2={sy(0)} />}
          {xt.map((n) => <text key={n.at} className="tick" x={sx(n.at)} y={h - pad.b + 16} textAnchor="middle">{n.text}</text>)}
          <text className="lab" x={pad.l} y={h - 6}>{along.ends[0]}</text>
          <text className="lab" x={w - pad.r} y={h - 6} textAnchor="end">{along.ends[1]} ({cx.unit})</text>
          {aim && target && <path className="aim" d={path(aim.hi)} />}
          {start && <path className="line start" d={path(start.y)} />}
          <path className="line value" d={path(now.y)} />
          {labels.map((l) => <text key={l.text} className="lab" x={w - pad.r + 8} y={l.y + 4}>{l.text}</text>)}
          {hover !== null && Number.isFinite(now.y[hover]!) && <><line className="cross" x1={sx(xs[hover]!)} x2={sx(xs[hover]!)} y1={pad.t} y2={h - pad.b} /><circle className="value" cx={sx(xs[hover]!)} cy={sy(Y(now.y[hover]!))} r={5} /></>}
        </svg>
        {hover !== null && (
          <div className="goal-tip" style={sx(xs[hover]!) > w / 2 ? { right: w - sx(xs[hover]!) + 10 } : { left: sx(xs[hover]!) + 10 }}>
            <span className="muted">at {fmt(xs[hover]!, along.digits)} {cx.unit}</span>
            <b>{num(now.y[hover]!)} {cy.unit}</b>
            {start && <span>start {num(start.y[hover]!)}</span>}
            {aim && target && <span>target {num(aim.hi[hover]!)}</span>}
            {aim && !target && <span>allowed {[aim.lo[hover]!, aim.hi[hover]!].map((v) => (Number.isFinite(v) ? num(v) : v < 0 ? 'any less' : 'any more')).join(' to ')}</span>}
          </div>
        )}
      </div>
    </figure>
  );
}

/** The corner to scale, from the front or the side. */
function DrawingOf({ d, was }: { d: Drawing; was?: Drawing }) {
  const disp = useDisplay();
  const [ref, { w, h }] = useBox();
  const boxes = [d.box, ...(was ? [was.box] : [])];
  const u0 = Math.min(...boxes.map((b) => b.u0)), u1 = Math.max(...boxes.map((b) => b.u1)), v0 = Math.min(...boxes.map((b) => b.v0)), v1 = Math.max(...boxes.map((b) => b.v1));
  const padX = 24, padT = 10, padB = 44;
  const k = Math.max(0.01, Math.min((w - 2 * padX) / (u1 - u0), (h - padT - padB) / (v1 - v0)));
  const ox = (w - k * (u1 - u0)) / 2;
  const X = (p: P2) => ox + k * (p.u - u0), Y = (p: P2) => padT + k * (v1 - p.v);
  const g = Y({ u: 0, v: 0 });
  // (Lengths along the ground, one under the other.)
  let row = 0;
  const mm = (x: number) => { const t = disp.text(fmt(Math.abs(x), 1), 'mm'); return `${t.text} ${t.unit}`; };
  const draw = (q: Drawing['marks'][number], i: number, old = false): ReactNode => {
    if (old && (q.t === 'poly' || q.t === 'span' || q.t === 'circle' || (q.t !== 'line' && q.role === 'part') || ('role' in q && (q.role === 'aim' || q.role === 'faint')))) return null;
    const cls = old ? 'was' : 'role' in q ? q.role : '';
    switch (q.t) {
      case 'line': return <line key={i} className={`d-line ${cls}${old && q.role === 'now' ? ' lead' : ''}`} x1={X(q.a)} y1={Y(q.a)} x2={X(q.b)} y2={Y(q.b)} />;
      case 'circle': return <circle key={i} className="d-wheel" cx={X(q.p)} cy={Y(q.p)} r={k * q.r} />;
      case 'poly': return <polygon key={i} className={q.role === 'wheel' ? 'd-wheel' : 'allowed'} points={q.pts.map((p) => `${X(p)},${Y(p)}`).join(' ')} />;
      case 'dot': return <g key={i}><circle className={`d-dot ${cls}`} cx={X(q.p)} cy={Y(q.p)} r={old ? 4 : q.role === 'part' ? 3.5 : 5.5} />{q.label && !old && <text className="lab" x={X(q.p) + 10} y={Y(q.p) + (q.role === 'aim' ? 14 : -8)}>{q.label}</text>}</g>;
      case 'span': {
        const y = g + 14 + 16 * row++, [a, b] = [X({ u: q.from, v: 0 }), X({ u: q.to, v: 0 })], right = Math.max(a, b);
        return <g key={i}><line className={`d-span ${q.role}`} x1={a} x2={b} y1={y} y2={y} /><line className={`d-span ${q.role}`} x1={a} x2={a} y1={y - 4} y2={y + 4} /><line className={`d-span ${q.role}`} x1={b} x2={b} y1={y - 4} y2={y + 4} /><text className="lab" x={right + 8} y={y + 4}>{q.role === 'aim' ? 'target ' : ''}{mm(q.to - q.from)}</text></g>;
      }
    }
  };
  const aimed = d.marks.some((m) => 'role' in m && m.role === 'aim'), banded = d.marks.some((m) => 'role' in m && m.role === 'band');
  return (
    <figure className="goal-chart">
      <figcaption>
        {d.title?.[0] ?? (d.view === 'front' ? 'From the front, to scale' : 'From the side, to scale')} <span className="muted">({d.title?.[1] ?? (d.view === 'front' ? 'the middle of the car is to the left' : 'the front of the car is to the left')})</span>
        <span className="muted key"><i className="k-value" />{was ? 'best' : 'now'}{was && <><i className="k-start" />start</>}{aimed && <><i className="k-aim" />target</>}{banded && <><i className="allowed" />allowed</>}</span>
      </figcaption>
      <div className="goal-canvas" ref={ref}>
        <svg width={w} height={h} role="img" aria-label={`${d.title?.[0] ?? 'The corner drawn to scale'}, with this number marked`}>
          {d.view !== 'top' && <line className="d-ground" x1={0} x2={w} y1={g} y2={g} />}
          {was?.marks.map((m, i) => draw(m, i, true))}
          {d.marks.map((m, i) => draw(m, i))}
        </svg>
      </div>
      {d.note && <p className="hint">{d.note}</p>}
    </figure>
  );
}

const CASE_NAMES: Record<string, string> = { lateral: 'Cornering', braking: 'Braking', accel: 'Accelerating', combined: 'Braking in a turn', exit: 'Accelerating out of a turn' };

/** The four tires in a load case, seen from above. */
function Tires({ kind, now, was, corners }: { kind: ListKind; now: VehicleEval | null; was: VehicleEval | null; corners: readonly CornerId[] }) {
  const disp = useDisplay();
  const [pick, setPick] = useState<number | null>(null);
  if (!now?.cases.length) return null;
  const i = pick !== null && pick < now.cases.length ? pick : caseFor(kind, now.cases);
  const b = tireBars(kind, now.cases[i]!), old = was?.cases[i] ? tireBars(kind, was.cases[i]!) : null;
  if (!b) return null;
  const full = b.full ?? Math.max(...CORNER_IDS.map((id) => Math.max(b.values[id], old?.values[id] ?? 0)), 1e-9);
  const say = (v: number) => { const t = disp.text(fmt(v, b.digits), b.unit); return `${t.text} ${t.unit}`; };
  return (
    <figure className="goal-chart">
      <figcaption>{b.title} <span className="muted">in</span>
        {now.cases.length <= 6
          ? <span className="goal-roots">{now.cases.map((c, j) => <button key={c.name} className={`chip${j === i ? ' on' : ''}`} onClick={() => setPick(j)}>{CASE_NAMES[c.name] ?? c.name}</button>)}</span>
          : <select value={i} onChange={(e) => setPick(Number(e.target.value))}>{now.cases.map((c, j) => <option key={`${c.name}${j}`} value={j}>{c.name}</option>)}</select>}
      </figcaption>
      <div className="goal-tires">
        <span className="muted end">front of the car</span>
        {CORNER_IDS.map((id) => {
          const v = b.values[id], over = !!b.full && v > b.full, part = Math.min(1, Math.max(0, v / full));
          return (
            <div key={id} className={`goal-tire ${id}${corners.includes(id) ? '' : ' out'}`}>
              <span className="tire-box" title={`${id}: ${say(v)}`}><i className={over ? 'over' : ''} style={{ height: `${100 * part}%` }} />{old && <u style={{ bottom: `${100 * Math.min(1, Math.max(0, old.values[id] / full))}%` }} />}</span>
              <span className="tire-text"><b>{id}</b><span className={over ? 'warn-text' : ''}>{over ? '⚠ ' : ''}{say(v)}</span>{old && <span className="muted">start {say(old.values[id])}</span>}</span>
            </div>
          );
        })}
      </div>
    </figure>
  );
}

/** A wheel's or the body's lean, larger than life. */
function Lean({ kind, value, was, aim }: { kind: ListKind; value: number; was: number | null; aim: Aim }) {
  const [ref, { w, h }] = useBox();
  const ends = aimEnds(aim), most = Math.max(...[value, was ?? 0, ...ends].map(Math.abs), 0.1);
  const times = Math.max(1, Math.min(10, Math.floor(20 / most)));
  // (+: a wheel's top outboard and the body rolling outward lean right; the nose going down, front to the left, turns the other way.)
  const turn = (v: number) => (kind === 'pitch' ? -1 : 1) * v * times;
  const wheel = kind === 'inclination', S = Math.min(h - 60, 260), cx = w / 2, foot = h - 34;
  const pivot = wheel ? foot : foot - S * 0.3;
  const body = (v: number, cls: string) => (
    <g transform={`rotate(${turn(v)} ${cx} ${pivot})`} className={cls}>
      {wheel ? <><rect x={cx - S * 0.13} y={foot - S} width={S * 0.26} height={S} rx={8} /><line x1={cx} x2={cx} y1={foot} y2={foot - S - 12} /></>
        : <><rect x={cx - S * 0.75} y={pivot - S * 0.36} width={S * 1.5} height={S * 0.36} rx={8} /><line x1={cx - S * 0.9} x2={cx + S * 0.9} y1={pivot} y2={pivot} /></>}
    </g>
  );
  const title = wheel ? 'The outside wheel, from the front' : kind === 'roll' ? 'The body from the front, in a 1 g turn' : 'The body from the side, braking';
  return (
    <figure className="goal-chart">
      <figcaption>{title} <span className="muted">({wheel ? 'the middle of the car is to the left; ' : kind === 'pitch' ? 'front to the left; ' : ''}{times > 1 ? `angles drawn ${times}× larger` : 'to scale'})</span>
        <span className="muted key"><i className="k-value" />{was !== null ? 'best' : 'now'}{was !== null && <><i className="k-start" />start</>}{ends.length > 0 && <><i className="k-aim" />{aim.lo === aim.hi ? 'target' : 'allowed ends'}</>}</span></figcaption>
      <div className="goal-canvas" ref={ref}>
        <svg width={w} height={h} role="img" aria-label={`${title}, leaning ${fmt(value, 2)}°`}>
          <line className="d-ground" x1={0} x2={w} y1={foot} y2={foot} />
          {!wheel && [-1, 1].map((s) => <circle key={s} className="d-wheel" cx={cx + s * S * 0.62} cy={foot - S * 0.16} r={S * 0.16} />)}
          {was !== null && body(was, 'lean was')}
          {body(value, 'lean value')}
          {ends.map((e) => body(e, 'lean aim'))}
        </svg>
      </div>
    </figure>
  );
}

/** The parts the goal judges, the nearest to their strength first. */
function Parts({ now }: { now: VehicleEval | null }) {
  const own = [...(now?.parts ?? [])].filter((p) => p.own).sort((a, b) => b.share - a.share).slice(0, 12);
  if (!own.length) return <p className="hint">No part has a strength or a safety factor of its own yet (the part strengths), so there is nothing to judge.</p>;
  const full = Math.max(1, own[0]!.share);
  return (
    <figure className="goal-chart">
      <figcaption>Each part’s load × its safety factor, of its strength <span className="muted">(100 % = at its safety factor)</span></figcaption>
      <div className="goal-parts">
        {own.map((p) => (
          <div key={`${p.id}.${p.part}`} title={`Worst in: ${CASE_NAMES[p.case] ?? p.case}`}>
            <span>{p.id} {p.part}</span>
            <span className="part-bar"><i className={p.share > 1 ? 'over' : ''} style={{ width: `${(100 * p.share) / full}%` }} /></span>
            <b className={p.share > 1 ? 'warn-text' : ''}>{p.share > 1 ? '⚠ ' : ''}{fmt(100 * p.share, 0)} %</b>
          </div>
        ))}
      </div>
    </figure>
  );
}

// ---------------------------------------------------------------- the run

/** Every goal of the run: start, best so far, target, and how far along it is. */
function Board({ rows, corner, done }: { rows: ReportRow[]; corner: boolean; done: boolean }) {
  const disp = useDisplay();
  const goals = useApp((s) => s.vehicleOptimizer.goals);
  const links = useApp((s) => s.links);
  if (!rows.length) return <p className="hint">Looking at the first designs…</p>;
  const item = (r: ReportRow) => {
    const m = corner || r.root ? GOAL_META[r.kind as GoalKind] : VEHICLE_GOAL_META[r.kind as VehicleGoalKind];
    const unit = r.kind === 'bumpSteer' ? '°' : m.unit;
    const say = (v: number | null) => disp.text(goalNumber(unit, v), unit).text;
    const max = !!m.maximize, min = 'minimize' in m && !!m.minimize;
    const aim: Aim = max || min ? { lo: -Infinity, hi: Infinity, wants: max ? 'more' : 'less', limit: false } : r.kind === 'bumpSteer' ? { lo: 0, hi: 0, wants: 'within', limit: false }
      : m.limit || r.kind === 'testPass' ? { lo: r.lo ?? -Infinity, hi: r.target, wants: 'within', limit: false } : m.atLeast ? { lo: r.target, hi: Infinity, wants: 'within', limit: false }
      : { lo: r.lo ?? r.target, hi: r.hi ?? r.target, wants: 'within', limit: false };
    const miss = (v: number) => Math.max(aim.lo - v, v - aim.hi, 0);
    const ok = meets(aim, r.after, m.tolerance);
    const gained = r.before === null || r.after === null ? null : aim.wants === 'within' ? miss(r.before) - miss(r.after) : (max ? 1 : -1) * (r.after - r.before);
    const word = ok ? '✓ met' : gained === null ? '' : say(r.before) === say(r.after) ? '– the same' : gained > 0 ? '▲ better' : '▼ worse';
    const row = goals.find((g) => (r.root || corner ? cornerKindOf(g.kind) === r.kind : g.kind === r.kind) && g.on && (!r.root || rowCorners(g).some((id) => rootOf(id, links) === r.root))
      && (!r.corners || r.corners.every((id) => rowCovers(g, id))));
    return { m, unit, say, aim, ok, word, row };
  };
  return (
    <table className="opt-table goal-board">
      <thead><tr><th>Goal</th><th>Start</th><th>{done ? 'Result' : 'Best so far'}</th><th>Target</th><th /></tr></thead>
      <tbody>
        {rows.map((r, i) => {
          const { m, unit, say, aim, ok, word, row } = item(r);
          const name = `${m.short}${r.root ? ` (${r.root} design)` : r.corners?.length && r.corners.length < 4 ? ` (${r.corners.join(', ')})` : ''}`;
          return (
            <tr key={i}>
              <td>{row ? <button className="link-btn" onClick={() => pickRow('goals', row.id)} title="Show this goal">{name}</button> : name}</td>
              <td className="mono muted">{say(r.before)}</td>
              <td className="mono"><b>{say(r.after)}</b></td>
              <td className="mono muted">{aim.wants === 'more' ? 'max' : aim.wants === 'less' ? 'min' : aim.lo === aim.hi ? say(aim.lo) : aim.lo === -Infinity ? `≤ ${say(aim.hi)}` : aim.hi === Infinity ? `≥ ${say(aim.lo)}` : `${say(aim.lo)} – ${say(aim.hi)}`} {disp.conv(unit).unit}</td>
              <td className={ok ? 'ok-text' : word.startsWith('▼') ? 'warn-text' : 'muted'}>{word}</td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
