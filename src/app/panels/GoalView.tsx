/**
 * Round 39, O6: the Optimize tab's middle — the goal or limit clicked in the list. What it is now and what the row asks,
 * on a scale; and (W1) the car itself showing it (goalCar.ts, GoalCar.tsx), with the curve, the parts' strength or the
 * tests' times beside it. During a run (and with its result) the design found so far is shown over the one it started
 * from, with every goal's start, best so far and target. The 3D view is a click away (the switch at the top).
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent, type ReactNode } from 'react';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import type { DoubleWishboneGeometry } from '../../core/suspension/doubleWishbone';
import { goalValue, GOAL_META, reportCorner, sampleCorner, type CornerProblem, type CornerSamples, type GoalKind } from '../../core/optimize/corner';
import { evaluateVehicle, reportVehicle, vehicleGoalValue, VEHICLE_GOAL_META, type VehicleEval, type VehicleGoalKind, type VehicleProblem } from '../../core/optimize/vehicle';
import { fmt } from './FieldRows';
import { cornerKindOf, isScoped, metaOf, rowCorners, rowCovers, scopeText, usedByCar, type GoalRow, type ListKind } from '../goalList';
import { limitMeta, type LimitRow } from '../limitList';
import { ABOUT_DESIGN, aimEnds, aimOfGoal, aimOfLimit, BESIDE, carCurveAim, carCurveOf, curveAim, curveOf, cutAt, meets, scaleSpan, shownUntil, type Aim, type Curve } from '../goalPicture';
import { caseName, carScene, type CarScene, type Role } from '../goalCar';
import { pickRow, showAllGoals, useGoalView, useOptimizeMenu } from '../optimizeMenuStore';
import { rootOf, useApp } from '../store';
import { toDisplay, useDisplay } from '../units';
import { currentResult, useRun as useTestRun } from './TestsPanels';
import { GoalCar } from './GoalCar';
import { GoalsChart, useRunCount } from './GoalsChart';
import { goalNumber, notBack, sampleOf, solvedNow, useBlocks, useCarProblem, useCornerProblem, useCornerRun, useVehicleRun } from './OptimizePanel';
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

/** Round 40: the goal clicked, or every goal's start, result and target after a run. */
export function GoalView() {
  const all = useGoalView((s) => s.all), tab = useOptimizeMenu((s) => s.tab);
  // X6 (the user read "One goal / All goals" as "check one or all"): what each shows, and the run's count.
  const count = useRunCount(tab);
  return (
    <div className="goal-slot">
      <div className="goal-which" role="tablist" aria-label="What is shown of the goals">
        {!all && count && <button className="wide-btn goal-back" onClick={() => showAllGoals()} title="Back to every goal of the last run">← Run results{count}</button>}
        <button role="tab" aria-selected={!all} className={`chip${all ? '' : ' on'}`} onClick={() => showAllGoals(false)} title="The goal or limit clicked in the list (its name), shown on the car">Goal picture</button>
        <button role="tab" aria-selected={all} className={`chip${all ? ' on' : ''}`} onClick={() => showAllGoals()} title="Every goal of the last run: where it started, what was reached and what was asked, and what is in the way of the missed ones">Run results{count}</button>
      </div>
      {all ? <GoalsChart which={tab} /> : <OneGoal />}
    </div>
  );
}

function OneGoal() {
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
  if (!row) return <p className="hint goal-none">No goals or limits yet: add one in the list, then click its name to see it here.</p>;
  return <Picked key={`${tab}:${list}:${row.id}`} list={chosen || list === 'limits' ? list : G.includes(row as GoalRow) ? 'goals' : 'limits'} row={row} corner={corner} active={active} />;
}

function Picked({ list, row, corner, active }: { list: 'goals' | 'limits'; row: GoalRow | LimitRow; corner: boolean; active: CornerId }) {
  const links = useApp((s) => s.links);
  const blocked = useBlocks().get(row.id);
  const disp = useDisplay();
  const kind = row.kind, ck = cornerKindOf(kind);
  // A design's own number (one per design in scope), or the car's.
  const ofDesign = corner || usedByCar(kind) === 'design';
  const roots = corner ? [active] : kind === 'antiDive' ? [rootOf('FL', links)] : kind === 'antiSquat' ? [rootOf('RL', links)]
    : [...new Set(rowCorners(row).map((id) => rootOf(id, links)))];
  const [rootPick, setRoot] = useState<CornerId | null>(null);
  const root = rootPick && roots.includes(rootPick) ? rootPick : roots.includes(active) ? active : roots[0]!;
  const steered = ['scrubLimit', 'parkingEffort', 'steeringEffort', 'recentering'].includes(kind);
  const drawsDesign = ABOUT_DESIGN.has(kind);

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
  const samples = (g: DoubleWishboneGeometry | undefined) => {
    return g && ck && (ofDesign || BESIDE[kind] === 'curve') ? { rough: ofDesign ? look(g, false) : null, fine: BESIDE[kind] === 'curve' ? look(g, true) : null } : null;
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
  const say = (v: number | null) => { const n = notBack(kind, v); if (n) return n; const t = disp.text(goalNumber(unit, v), unit); return `${t.text}${v === null || !t.unit ? '' : ` ${t.unit}`}`; };
  const good = meets(aim, value, isGoal ? m.tolerance : 1e-9);
  const off = value === null ? 0 : Math.max(aim.lo - value, value - aim.hi, 0);
  const extra = isGoal && kind === 'bumpSteer' && corner && slope ? ` along ${disp.text(fmt(slope, 3), '°/100 mm').text} ${disp.conv('°/100 mm').unit}` : '';
  const wants = aim.wants === 'more' ? 'as much as possible' : aim.wants === 'less' ? 'as little as possible'
    : kind === 'bumpSteer' && isGoal ? `none${extra}`
    : aim.lo === aim.hi ? say(aim.lo) : aim.lo === -Infinity && aim.hi === Infinity ? 'not set' : aim.lo === -Infinity ? `at most ${say(aim.hi)}` : aim.hi === Infinity ? `at least ${say(aim.lo)}` : `${say(aim.lo)} to ${say(aim.hi)}`;
  const name = isGoal ? m.label : limitMeta(kind).short;
  return (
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
          <p className="hint">{ofDesign ? 'This design has no such number (it doesn’t steer, or has no damper).' : kind === 'testTime' ? 'Its number is the tests’ times, beside the car.' : row.on ? 'The load cases in use give no number for it.' : 'Worked out only while it is on: turn it on in the list to see its number.'}</p>
        )}
        <div className="goal-picture">
          <CarPicture {...{ kind, aim, slope: isGoal ? slope : 0, root, value }} car={car ?? carP} rollAngle={isCar(problem) ? undefined : problem.rollAngle ?? 2}
            found={found?.geoms ?? null} now={now?.fine ?? null} next={next?.fine ?? null} geomNow={geomNow} geomNew={geomNew} carNew={found?.car ?? null} parts={(found?.car ?? solved)?.parts ?? null} />
        </div>
        <p className="hint goal-about">{(isGoal ? m.hint : limitMeta(kind).hint)}{steered ? ' The design drawn is the steered one picked above.' : ''}</p>
        {running && <Board rows={found?.rows ?? []} corner={corner} />}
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

// ---------------------------------------------------------------- the car, and what stands beside it

/** The runs of the tests on the design as it is, with their times. */
function useTimed() {
  const tests = useApp((s) => s.tests), results = useTestRun((s) => s.results);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  return useMemo(() => tests.flatMap((t) => { const r = currentResult(t.id); return r?.time !== undefined ? [{ t, r, time: r.time }] : []; }), [tests, results]);
}
const NO_ROLES = { was: false, aim: false, allowed: false };
/** Which colors a scene uses, for its key. */
function rolesOf(s: CarScene): typeof NO_ROLES {
  const f = s.frame(s.control.hi), all = new Set<Role>([...f.marks, ...f.ghosts, ...f.outlines].map((m) => m.role));
  return { was: all.has('was'), aim: all.has('aim'), allowed: all.has('allowed') };
}

function CarPicture(p: {
  kind: ListKind; aim: Aim; slope: number; root: CornerId; car: VehicleProblem; value: number | null; rollAngle?: number; found: Geoms | null;
  now: CornerSamples | null; next: CornerSamples | null; geomNow?: DoubleWishboneGeometry; geomNew?: DoubleWishboneGeometry; carNew: VehicleEval | null; parts: VehicleEval['parts'] | null;
}): ReactNode {
  const { kind, aim, slope, root, found, geomNow, geomNew, value, rollAngle, carNew } = p, beside = BESIDE[kind];
  const interacting = useApp((s) => s.interacting);
  // (While a point is dragged the car stays as it was: solving it anew takes up to a quarter of a second.)
  const kept = useRef(p.car);
  if (!interacting) kept.current = p.car;
  const car = kept.current;
  const [pick, setPick] = useState<number | null>(null), [run, setRun] = useState<string | null>(null);
  const timed = useTimed(), drive = beside === 'times' ? timed.find((x) => x.t.id === run) ?? timed[0] ?? null : null;
  const scene = useMemo(() => {
    try {
      const own = Object.fromEntries(Object.entries(car.designs).map(([r, d]) => [r, d!.geometry])) as Geoms, start = { ...own, ...(geomNow ? { [root]: geomNow } : {}) };
      const best = found ? { ...start, ...Object.fromEntries(Object.entries(found).filter(([, g]) => g)), ...(geomNew ? { [root]: geomNew } : {}) } : start;
      const frames = drive?.r.ride?.frames ?? drive?.r.frames;
      const s = carScene({ kind, aim, slope, root, p: car, geoms: best, was: found ? start : null, e: carNew, value, pick, rollAngle, trip: drive && frames ? { frames, names: drive.t.segments.map((g) => g.name) } : null });
      return s && { s, roles: rolesOf(s) };
    } catch { return null; }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [car, kind, aim.lo, aim.hi, aim.limit, slope, root, found, geomNow, geomNew, pick, rollAngle, drive, carNew]);
  if (!scene) return <p className="hint">The car can’t be shown doing this: {['ackermann', 'shimmy', 'returnTime', 'returnOvershoot'].includes(kind) ? 'it doesn’t steer.' : 'it can’t be solved as it is now.'}</p>;
  const side = beside === 'curve' ? (x: number, put: (x: number) => void) => {
    const now = p.now && curveOf(kind, p.now), next = p.next && curveOf(kind, p.next);
    return now && <CurveChart now={next ?? now} start={next ? now : null} aim={curveAim(kind, aim, slope, now.x)} target={!aim.limit && aim.lo === aim.hi} at={x} onPick={put} />;
  } : beside === 'carCurve' ? (x: number, put: (x: number) => void) => <CarCurve kind={kind} car={car} aim={aim} found={found} {...(kind === 'shimmy' ? {} : { at: x, onPick: put })} />
    : beside === 'parts' && p.parts?.some((x) => x.own) ? () => <Parts parts={p.parts!} />
    : beside === 'times' && drive ? (x: number) => <Times runs={timed} one={drive} onPick={setRun} segment={scene.s.segment?.(x)} /> : undefined;
  return <GoalCar key={`${kind}:${root}:${drive?.t.id ?? ''}`} scene={scene.s} nonce={`${kind}:${root}`} roles={scene.roles} onCase={setPick} side={side} />;
}

/** The shimmy margin over the speeds, or the steering let go: worked out here from the car's problem. */
function CarCurve({ kind, car, aim, found, at, onPick }: { kind: ListKind; car: VehicleProblem; aim: Aim; found: Geoms | null; at?: number; onPick?: (x: number) => void }) {
  const now = useMemo(() => { try { return carCurveOf(kind, car); } catch { return null; } }, [kind, car]);
  const next = useMemo(() => { try { return found ? carCurveOf(kind, car, found) : null; } catch { return null; } }, [kind, car, found]);
  if (!now) return null;
  const all = next ? [next, now] : [now], end = kind === 'shimmy' ? Infinity : shownUntil(all, aim);
  const [a, b] = all.map((c) => cutAt(c, end));
  return <CurveChart now={a!} start={b ?? null} aim={carCurveAim(kind, aim, a!.x)} target={false} at={at} onPick={onPick} />;
}

/** Where the tests' time goes: each segment's, from the last runs on the design as it is; the one being driven stands out. */
type Timed = ReturnType<typeof useTimed>[number];
function Times({ runs, one, onPick, segment }: { runs: Timed[]; one: Timed; onPick: (id: string) => void; segment?: number }) {
  const rows = one.r.segments.filter((s) => s.time !== undefined), most = Math.max(...rows.map((s) => s.time!), 1e-9);
  return (
    <figure className="goal-chart">
      <figcaption>Time in each segment of
        <span className="goal-roots">{runs.map((x) => <button key={x.t.id} className={`chip${x === one ? ' on' : ''}`} onClick={() => onPick(x.t.id)}>{x.t.name} · {fmt(x.time, 2)} s</button>)}</span>
      </figcaption>
      <div className="goal-parts">
        {rows.map((s) => (
          <div key={s.index} className={s.index === segment ? 'here' : undefined}>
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
function CurveChart({ now, start, aim, target, at, onPick }: {
  now: Curve; start: Curve | null; aim: { lo: number[]; hi: number[] } | null; target: boolean;
  /** Where the car beside it is; a click on the graph puts it there. */
  at?: number; onPick?: (x: number) => void;
}) {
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
  // Where the car is, on the curve.
  const j = at === undefined ? -1 : Math.max(1, now.x.findIndex((v) => v >= at)), [xa, xb] = [now.x[j - 1]!, now.x[j]!], k = at === undefined ? 0 : Math.min(1, Math.max(0, (at - xa) / (xb - xa || 1)));
  const here = at === undefined || !Number.isFinite(now.y[j]!) ? null : { x: sx(X(xa + k * (xb - xa))), y: sy(Y(now.y[j - 1]! + k * (now.y[j]! - now.y[j - 1]!))) };
  return (
    <figure className="goal-chart">
      <figcaption>{now.title} <span className="muted">{cy.unit ? `(${cy.unit}) ` : ''}{along.text}</span>{aim && !target && <span className="muted key"><i className="allowed" />allowed</span>}</figcaption>
      <div className="goal-canvas" ref={ref}>
        <svg width={w} height={h} role="img" aria-label={`${now.title} ${along.text}`} className={onPick ? 'pickable' : undefined} onPointerMove={move} onPointerLeave={() => setHover(null)} onClick={() => { if (onPick && hover !== null) onPick(now.x[hover]!); }}>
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
          {here && <><line className="cross here" x1={here.x} x2={here.x} y1={pad.t} y2={h - pad.b} /><circle className="value" cx={here.x} cy={here.y} r={6} /></>}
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

/** The parts the goal judges, the nearest to their strength first. */
function Parts({ parts }: { parts: NonNullable<VehicleEval['parts']> }) {
  const own = [...parts].filter((p) => p.own).sort((a, b) => b.share - a.share).slice(0, 12);
  const full = Math.max(1, own[0]!.share);
  return (
    <figure className="goal-chart">
      <figcaption>Each part’s load × its safety factor, of its strength <span className="muted">(100 % = at its safety factor)</span></figcaption>
      <div className="goal-parts">
        {own.map((p) => (
          <div key={`${p.id}.${p.part}`} title={`Worst in: ${caseName(p.case)}`}>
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
function Board({ rows, corner }: { rows: ReportRow[]; corner: boolean }) {
  const disp = useDisplay();
  const goals = useApp((s) => s.vehicleOptimizer.goals);
  const links = useApp((s) => s.links);
  if (!rows.length) return <p className="hint">Looking at the first designs…</p>;
  const item = (r: ReportRow) => {
    const m = corner || r.root ? GOAL_META[r.kind as GoalKind] : VEHICLE_GOAL_META[r.kind as VehicleGoalKind];
    const unit = r.kind === 'bumpSteer' ? '°' : m.unit;
    const say = (v: number | null) => notBack(r.kind, v) ?? disp.text(goalNumber(unit, v), unit).text;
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
      <thead><tr><th>Goal</th><th>Start</th><th>Best so far</th><th>Target</th><th /></tr></thead>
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
