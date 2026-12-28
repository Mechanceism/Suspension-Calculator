/**
 * Run a test (a chain of segments) on the whole car: every segment's speed samples are solved as steady
 * states and classified by the segment's checks (Pass / Warning / Fail, see checks.ts). Failing segments
 * get their speed limit (the fastest speed scale with no Fail), and with "driver lifts" the segment is
 * re-run at that speed.
 */
import { assembleVehicle, solveCase, type VehicleProblem, type AssembledVehicle } from '../optimize/vehicle';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import { CORNER_IDS, driveBand, type CornerId, type ChassisPose, type CornerStatus, type GripSummary, type VehicleResult } from '../vehicle/vehicle';
import { segmentStates, segmentLatG, roadEffective, topSpeed, G, DEFAULT_STYLE_VALUES, type RoadState, type SegmentSpec, type CarDims, gradeAlong, vertCurvature } from './segments';
import { planAt, planDuration, planSpeeds, SHAPE_LABEL, LAUNCH_SPEED, type PlanCar, type PlanShape, type SegmentPlan } from './plan';
import { wheelHeights } from './road';
import { frameClearance, groundPlane, railPlace } from '../vehicle/frame';
import { steerForTurn, type SteerNeed } from './steer';
import { joinRide, type RideMeasures, type RideEnd, type RideOptions, type RideRun, type SegmentDrive } from './ride';
import { rideWorld } from './rideWorld';
import type { TrailerSize } from './world';
import { classifyState, fadeFindings, pedalFindings, worstSeverity, slowsFor, PROFILES, CHECK_META, type CheckProfile, type CheckId, type Finding, type Severity } from './checks';
import { brakeStep, padFactors, type AxleTemps } from '../vehicle/brakeThermal';
import { gripAtTemperature, type TireTemps } from '../tire/thermal';
import { surfaceMap, centerOn } from './surface';

import { pedalTravel, biasAt } from '../vehicle/brakes';
import { shimmyKicks } from '../optimize/shimmyOf';
import { aeroForces } from '../vehicle/aero';
import { wheelDrive, rpmTopSpeed } from '../vehicle/powertrain';
import { powerUse, type PowerUse } from './powerUse';
import { WheelSpin, wheelGroundSpeeds } from './wheelSpin';
import { driftCarOf, driftPlan, driftText, driftAim, type DriftPlan } from './driftSteady';
import { plannedLine, lineAt, LINE_MARGIN_SHARE, type PlannedLine, type LineOptions } from './line';

export interface StateResult {
  state: RoadState;
  converged: boolean;
  pose: ChassisPose | null;
  corners: Record<CornerId, { tireLoad: number; lateralForce: number; longitudinalForce: number; brakeForce: number; travel: number; status: CornerStatus; inclination: number; onBumpStop: boolean }> | null;
  grip: GripSummary | null;
  findings: Finding[];
  severity: Severity;
  /** No Fail finding. */
  passed: boolean;
  /** Steering the state needs (turns only), slip angles included. */
  steer?: SteerNeed | null;
}

export interface SegmentResult {
  index: number;
  severity: Severity;
  /** No Fail finding in any sample. */
  passed: boolean;
  /** Worst tire grip use across the segment's samples. */
  maxUtilization: number;
  /** Findings across the samples (one per check and text). */
  findings: Finding[];
  /** Asks for more than the tires can give at its own speed: no suspension can pass it. */
  impossible: boolean;
  /** Steering the turn needs (turns only). */
  steer?: SteerNeed | null;
  /** Fastest speed scale (× the segment's speeds) with no Fail, when searched. */
  speedLimit?: number;
  /** "Driver lifts": the segment re-run at its speed limit (and judged there). */
  lifted?: StateResult[];
  /** "Driver lifts": the speed scale it was driven at over time (× its speeds, < 1 when the driver lifted there). */
  drivenScale?: number;
  /** Passes as steady states but fails over time (ride: bumps, transients). */
  rideFail?: boolean;
  /** Round 5: driving and braking at once, by the driving style (the handbrake, left-foot braking, the line-lock). */
  technique?: string;
  /** Round 18, S9: a drift turn's steady drift worked out ahead, in words (or why this car can't hold it). */
  drift?: string;
  /** Round 18, S8: each tire's temperatures (tread, inflation air, °C) and pressure (kPa gauge) at the end of the segment (over time). */
  tireTemp?: TireTemps;
  /** Planned speeds: what it was planned at, how (the way of taking it and the grip target), and its time (s): as
   * driven when the pedal driver drove it (`driven`), else the plan's; `plannedTime` the plan's. */
  plannedTime?: number;
  driven?: boolean;
  plan?: SegmentPlan;
  approach?: PlanShape;
  gripTarget?: number;
  /**
   * Round 12, N8: the way and push apply from this far into the segment (m) to its end — the stretch where it went
   * wrong; before it the driver pushes to the test's own share. Absent: the whole segment.
   */
  pushFrom?: number;
  /**
   * Round 13, O5, on the planned line: which of the line's variants the test took (an index in LINE_VARIANTS: the same in
   * every segment) and, where the car couldn't hold it, how much gentler the line is here (an index in LINE_SHARES).
   */
  lineVariant?: number;
  lineLevel?: number;
  /** Round 13, O11 (grip only): taken on a wider line (more of the room), and its turn at this share of the push's speed. */
  wider?: boolean;
  cornerSpeed?: number;
  /** Round 17, R12a: failing over a crest, taken over it keeping this share of the tires' load (0.3 otherwise). */
  crestKeep?: number;
  /** O5: failing for how it holds the line, gentler lines were tried here (how many) and didn't cure it: back on the test's line. */
  lineTried?: number;
  /** Round 13, O7: taken slower than its ladder left it because the run was quicker so as driven. */
  drivenQuicker?: boolean;
  time?: number;
  /** Brake fade modeled: rotor temperatures at the start and end of the segment, °C. */
  brakeTemp?: { start: AxleTemps; end: AxleTemps };
  /** Planned speeds: what it asks of the powertrain (F7). */
  power?: PowerUse;
  /** Grip only: the ladder drove it at its own set speeds (they passed at the full push where its grip didn't). */
  capped?: boolean;
  /** Over time the car went off course or spun before it got here (round 4, F25): not driven; its time is the plan's. */
  notReached?: boolean;
}

export interface TestRunOptions {
  /** Round 13, O2: in an optimize run, the car's width as the run started (m): the Off the line lane is a share of it (RideOptions). */
  laneCarWidth?: number;
  /** Round 13, O6: false — the driver doesn't catch slides (RideOptions; the tests that reproduce cases found before it). */
  catchSlides?: boolean;
  /** Round 13, O8: false — running wide judged by the distance off the line (RideOptions; before O8). */
  edgeRoom?: boolean;
  /** Round 13, O10: false — the pedals at once, the lift rules not held (RideOptions; before O10). */
  feet?: boolean;
  /** Round 33, D1: false — the throttle held until a slide is caught, then back over a full second (RideOptions; before D1). */
  slideEase?: boolean;
  /** Round 34, L7: false — the driver lifts all at once for running wide (before L7: the tests that reproduce cases found then). */
  lineEase?: boolean;
  /** What to do when a segment fails. */
  onFail: 'report' | 'lift';
  /** Search the speed limit of failing segments (always on for 'lift'). */
  speedLimits?: boolean;
  /** Also drive the test over time (Phase B ride) and check every moment. */
  ride?: boolean;
  /** Over time, a driver steers along the path (Phase C handling; with `ride`). */
  handling?: boolean;
  /** With handling: the driver also works the throttle and brakes (the speeds become targets; lifts when running wide). */
  driverSpeed?: boolean;
  /**
   * Speeds as maximums (plan.ts): the set speeds are the most the driver may go; the speeds are planned to
   * this share of the tires' grip (0–1), and a segment that still fails over time is tried other ways and
   * then at lower grip targets. Omitted: the set speeds are held exactly (with `onFail`).
   */
  plan?: {
    gripTarget: number; /** Try other ways / lower targets when a segment fails (default on; optimizers plan once). */ ladder?: boolean; /** Grip only: no set-speed caps (plan.ts § PlanOptions). */ gripOnly?: boolean;
    /**
     * Where each segment's ladder starts (null: the plan at the test's target): a run's choices — how it was taken,
     * the driver's push, driven at its set speeds — so a run without the ladder drives what an earlier run with it
     * settled on (round 4: the springs and dampers tuner, which plans once, scored segments the ladder would have
     * slowed as failing, so its scores didn't match the optimize loop's).
     */
    start?: (PlanStart | null)[];
    /** Round 13, O11: false — a grip-only segment that fails goes to its set speeds first, as before O11 (no wider line, no slower turn at the push). */
    o11?: boolean;
    /**
     * Round 12, N7: how many segments back the driver may slow down for a segment that still fails when slowed down on
     * its own (the car going into it already out of shape: a spin begun in a hairpin, failing on the exit after it);
     * the one just before first, down to its limit, then the one before that. Default 2; 0 = only the segment itself.
     */
    back?: number;
    /**
     * Round 13, O4: plan and drive on the planned line (line.ts: the least curvature within the track less the car's
     * width) — the planner's cornering from the line's curvature, the driver steering along it. Absent: the road's center.
     */
    line?: boolean;
  };
  /**
   * Also record the playback frames when the test isn't driven over time (round 10, L3: Run = Play, one calculation):
   * the test driven state to state as the run judged it (its planned speeds, or the speed the driver lifted to).
   * Over time the ride's frames are the playback already. Off for the optimizers (they don't play).
   */
  frames?: boolean;
  /**
   * Over time: each frame as the ride records it, with its index in the run (round 10, L4: the playback shows the run
   * while it computes). A ladder driving a segment again counts from an earlier index: what came after it is redone.
   * (Not sent to the worker: the worker sets it to post the frames.)
   */
  onFrame?: (frame: PlaybackFrame, index: number) => void;
  /**
   * Round 22: called once, over time, when the line picked by planned time (not the least curvature) is running late —
   * a frame's time past VARIANT_SLACK × the plan's time at the end of its segment — so O5's check is likely due: the page
   * starts the drive on the least curvature alongside then (started at the pick, it slowed runs that didn't need it: two
   * cores shared). Not sent to the worker.
   */
  onLate?: () => void;
  /**
   * Round 22: called once the line's variant is picked by planned time, before any driving (an index in LINE_VARIANTS;
   * above 0, O5's check may come due) — with workers to spare the page starts the least curvature alongside then.
   */
  onLine?: (variant: number) => void;
}

/** A segment's place on the ladder (TestRunOptions.plan.start): from a run's segment results. */
export interface PlanStart {
  shape: PlanShape; target: number; capped?: boolean; /** N8: where in the segment (m) its push and way begin. */ from?: number;
  /** O5: how much gentler its line is (an index in LINE_SHARES; absent: the test's line), and which of the line's variants the test took. */
  lineLevel?: number; lineVariant?: number;
  /** O11: a wider line here, and the speed through its turn (a share of the push's). */
  wider?: boolean; corner?: number;
  /** R12a: its rung on CREST_KEEPS. */
  crest?: number;
}

/** Each segment's ladder choices in a run (for TestRunOptions.plan.start). */
export const planStartOf = (r: TestRun | undefined): (PlanStart | null)[] | undefined =>
  r?.segments.map((s) => (s.gripTarget !== undefined ? { shape: s.approach ?? 'plan', target: s.gripTarget, ...(s.capped ? { capped: true } : {}), ...(s.pushFrom ? { from: s.pushFrom } : {}),
    ...(s.lineLevel ? { lineLevel: s.lineLevel } : {}), ...(s.lineVariant !== undefined ? { lineVariant: s.lineVariant } : {}),
    ...(s.wider ? { wider: true } : {}), ...(s.cornerSpeed !== undefined && s.cornerSpeed < 1 ? { corner: s.cornerSpeed } : {}),
    ...(s.crestKeep ? { crest: CREST_KEEPS.indexOf(s.crestKeep) + 1 } : {}) } : null));

export interface TestRun {
  severity: Severity;
  passed: boolean;
  states: StateResult[];
  segments: SegmentResult[];
  /** Assembly failed (geometry can't be built). */
  error?: string;
  /** The ride over time (Phase B) when asked for: frames for playback. */
  ride?: { frames: PlaybackFrame[]; metrics?: RideMeasures; error?: string };
  /** Without the ride: the playback frames, state to state (TestRunOptions.frames). */
  frames?: PlaybackFrame[];
  /**
   * Brake hydraulics: the most each axle's braking asks of its (faded) capacity over the steady states
   * (1 = the most pedal force; > 1 = too weak), and with the detailed hydraulics the longest pedal and the
   * most master-cylinder stroke used.
   */
  brakeUse?: { front: number; rear: number; pedal?: number; strokeUse?: number };
  /** Shimmy check: the fastest speed tried where the wheels kept wobbling (and with which parts). */
  shimmy?: { speed: number; worn: boolean; fresh: boolean };
  /** Planned speeds: the test's time (s) — as driven when the pedal driver drove it (`driven`), else the plan's — the plan's (`plannedTime`), and its distance (m). */
  time?: number;
  plannedTime?: number;
  driven?: boolean;
  distance?: number;
  /** Planned speeds: what the test asks of the powertrain over the whole test (F7; each segment's is on it). */
  power?: PowerUse;
  /**
   * Did not finish (round 4, F25): over time the car went off course or spun in this segment, at this time (s),
   * and the run ended there. A Fail; the segments after it weren't driven (their time is the plan's).
   */
  ended?: { segment: number; t: number; why: 'offCourse' | 'spun' | 'rolledOver' | 'stuck'; text: string };
  /**
   * Round 22 (O5's check, said): the line picked by planned time drove more than VARIANT_SLACK over its plan, so the
   * test was driven again on the least curvature — the chosen line's planned and driven times (s), the other's driven
   * time (absent: it didn't finish) and which was kept.
   */
  lineCheck?: { planned: number; driven: number; other?: number; kept: 'chosen' | 'smoothest' };
  /** Round 30, A2: the conditions (rhF, rhR, yaw, roll, speed) the run went past the aero version 2 table's samples in, held at their edges. */
  aeroOutside?: string[];
}

/** Segment physics plus the checks that decide its pass / fail. */
export type TestSegmentSpec = SegmentSpec & {
  checks?: CheckProfile; weight?: number;
  /** Round 18, S9: a drift turn's steady drift, worked out ahead (the planner's speed there, the driver's countersteer and push). */
  drift?: DriftPlan;
};

/**
 * Round 18, S9: each drift turn's steady drift at the angle asked (driftSteady.ts), on the planner's car with the world
 * model's tires; the segments returned carry it. Segments in no drift turn are left as they are.
 */
function withDriftPlans(p: VehicleProblem, asm: AssembledVehicle, segments: TestSegmentSpec[]): TestSegmentSpec[] {
  const turns = segments.map((sg) => sg.style === 'drift' && sg.path !== 'straight' && sg.radius > 0 && !(sg.latG !== null && sg.latG !== undefined && Number.isFinite(sg.latG)));
  if (!turns.some(Boolean)) return segments;
  const car = planCarOf(p, asm, 0.95, []);
  if (!car) return segments;
  const dc = driftCarOf(p, asm, car);
  return segments.map((sg, i) => (turns[i] ? { ...sg, drift: driftPlan(dc, sg.radius, ((sg.styleValues ?? DEFAULT_STYLE_VALUES).driftAngle * Math.PI) / 180) } : sg));
}

/** Front − rear mean slip angle (rad, + = understeer) of a solved state; 0 without grip data. */
export function slipDifference(r: VehicleResult | null | undefined): number {
  const g = r?.grip;
  if (!g) return 0;
  const mean = (ids: CornerId[]) => ids.reduce((a, id) => a + Math.abs(g.corners[id].slipAngle), 0) / ids.length;
  const d = (mean(['FL', 'FR']) - mean(['RL', 'RR'])) * (Math.PI / 180);
  return Number.isFinite(d) ? d : 0;
}

/** Steering a segment's turn needs at a solved state (null on a straight or without steering data). */
export const steerNeedOf = (p: VehicleProblem, asm: AssembledVehicle, seg: Pick<SegmentSpec, 'path' | 'radius'>, result?: VehicleResult | null): SteerNeed | null =>
  (p.steering ? steerForTurn(asm.built, p.roots, p.steering, p.wheelbase, seg.path, seg.radius, slipDifference(result)) : null);

export function stateFacts(p: VehicleProblem, asm: AssembledVehicle, st: RoadState, result: VehicleResult | null, steer?: SteerNeed | null) {
  const track = Math.abs(asm.chars.FL.contactPoint.x) + Math.abs(asm.chars.RL.contactPoint.x); // average track
  const along = st.accelG - st.brakingG;
  return {
    result, lateralG: st.lateralG, rolloverG: track / 2 / Math.max(p.cg.height, 1),
    weight: p.mass * G * st.gravityScale, brakeForce: p.mass * G * st.brakingG,
    requiredG: Math.hypot(st.lateralG, along) / Math.max(st.gravityScale, 1e-6),
    availableG: availableG(p, asm), steer,
    ...(asm.frame && result?.converged ? { frame: frameFacts(asm, result.pose, groundPlane(asm.groundY, st.groundOffset, p.wheelbase, Math.abs(asm.chars.FL.contactPoint.x))) } : {}),
    ...(p.trailer ? { hitch: { load: result?.hitch ? -result.hitch.force.y : NaN, limit: p.trailer.tongueLimit ?? 0, share: p.trailer.tongueShare } } : {}),
  };
}

/** The frame's clearance to the ground (round 9, K1) at a pose, with the ground's height at a point of the car's plan. */
export function frameFacts(asm: AssembledVehicle, pose: ChassisPose, groundAt: (x: number, z: number) => number): { clearance: number; where: string } {
  const c = frameClearance(asm.frame!, pose, groundAt);
  return { clearance: c.clearance, where: `${railPlace(c.share)} (${c.side})` };
}

/** Most the tires can give with the car at rest on level ground, g (cached per assembled car). */
const restGrip = new WeakMap<AssembledVehicle, number>();
function availableG(p: VehicleProblem, asm: AssembledVehicle): number {
  const c = restGrip.get(asm);
  if (c !== undefined) return c;
  const e = solveCase(p, asm, { name: 'rest', kind: 'state', g: 0, lateralG: 0, brakingG: 0, accelG: 0 });
  const g = e?.result.grip;
  const v = g ? CORNER_IDS.reduce((a, id) => a + g.corners[id].capacity, 0) / (p.mass * G) : Infinity;
  restGrip.set(asm, v);
  return v;
}

function evalState(p: VehicleProblem, asm: AssembledVehicle, st: RoadState, checks: CheckProfile, guess?: ChassisPose, seg?: Pick<SegmentSpec, 'path' | 'radius'>): StateResult {
  const spec = {
    name: st.name, kind: 'state' as const, g: Math.hypot(st.ay, st.ax), lateralG: st.lateralG, brakingG: st.brakingG, accelG: st.accelG,
    gravityScale: st.gravityScale, groundOffset: st.groundOffset, state: st,
  };
  let e = solveCase(p, asm, spec, guess);
  // The previous state's pose is usually a good start, but a very different state (a bump, a dip) can
  // send the solver astray from it: try again from the design pose.
  if (guess && !e?.result.converged) {
    const cold = solveCase(p, asm, spec);
    if (cold && (cold.result.converged || !e)) e = cold;
  }
  const steer = seg ? steerNeedOf(p, asm, seg, e?.result) : null;
  if (steer) st.rack = steer.rackUsed;
  const findings = classifyState(stateFacts(p, asm, st, e?.result ?? null, steer), checks);
  const severity = worstSeverity(findings);
  if (!e) return { state: st, converged: false, pose: null, corners: null, grip: null, findings, severity, passed: false, steer };
  const r = e.result;
  const corners = Object.fromEntries(CORNER_IDS.map((id) => {
    const c = r.corners[id];
    return [id, { tireLoad: c.tireLoad, lateralForce: c.lateralForce, longitudinalForce: c.longitudinalForce, brakeForce: c.brakeForce, travel: c.travel, status: c.status, inclination: c.inclination, onBumpStop: c.onBumpStop }];
  })) as StateResult['corners'];
  const out: StateResult = { state: st, converged: true, pose: r.pose, corners, grip: r.grip ?? null, findings, severity, passed: severity !== 'fail', steer };
  rawResults.set(out, r);
  return out;
}

/** The full solve behind each state result (for checks made after the solve, e.g. brake fade). */
const rawResults = new WeakMap<StateResult, VehicleResult>();
const AERO_ORDER = ['rhF', 'rhR', 'yaw', 'roll', 'speed'];

const dedupe = (fs: Finding[]): Finding[] => {
  const seen = new Map<string, Finding>();
  for (const f of fs) if (!seen.has(`${f.check}|${f.text}`)) seen.set(`${f.check}|${f.text}`, f);
  // Fails first.
  return [...seen.values()].sort((a, b) => (a.severity === b.severity ? 0 : a.severity === 'fail' ? -1 : 1));
};

/** Fastest speed scale (0–1) at which every sample of the segment has no Fail. */
function speedLimitOf(p: VehicleProblem, asm: AssembledVehicle, seg: TestSegmentSpec, index: number, checks: CheckProfile): number {
  const passes = (k: number) => segmentStates(seg, index, k, dimsOf(p, asm)).every((st) => evalState(p, asm, st, checks, undefined, seg).passed);
  if (!passes(0.02)) return 0;
  let lo = 0.02, hi = 1;
  for (let i = 0; i < 12; i++) {
    const m = (lo + hi) / 2;
    if (passes(m)) lo = m; else hi = m;
  }
  return lo;
}

/**
 * Speeds as maximums: the car's limits for the planner — braking / driving from its static grip (each axle's
 * peak force over its load, at rest on the level), cornering from turns of the test's radii at the push the
 * driver plans to (`target`).
 */
export function planCarOf(p: VehicleProblem, asm: AssembledVehicle, target = 0.95, radii: number[] = []): PlanCar | null {
  const st: RoadState = { name: 'rest', segment: 0, speed: 10, ay: 0, ax: 0, lateralG: 0, brakingG: 0, accelG: 0, gravityScale: 1, groundOffset: {}, grade: 0, bank: 0 };
  const r = evalState(p, asm, st, PROFILES.default.checks);
  if (!r.grip || !r.corners) return null;
  const axle = (ids: CornerId[]) => {
    const load = ids.reduce((a, id) => a + Math.max(1, r.corners![id].tireLoad), 0);
    return { y: ids.reduce((a, id) => a + r.grip!.corners[id].capY, 0) / load, x: ids.reduce((a, id) => a + r.grip!.corners[id].capX, 0) / load, load };
  };
  const fr = axle(['FL', 'FR']), rr = axle(['RL', 'RR']);
  // Cornering as the car really does it (load moving to the outside wheels, the tires' load sensitivity, the
  // wheels' lean, a locked axle's scrub, aero at that speed), at the push the driver plans to: in a turn of each
  // of the test's radii, find the lateral g at which the harder-working axle uses `target` of its grip, and
  // read each axle's grip there (round 4: it was read in one turn at 60 % of the static grip at 12 m/s, where
  // the geometry's effect near the limit hardly shows, and a kart's tight turns scrub more than that one).
  const t = Math.min(0.99, Math.max(0.3, target));
  const turnAt = (ay: number, radius: number) => {
    const v = Math.sqrt(ay * G * radius);
    const turn: RoadState = { name: 'turn', segment: 0, speed: v, ay, ax: 0, ...roadEffective(ay, 0, 0, 0), groundOffset: {}, grade: 0, bank: 0 };
    const rt = evalState(p, asm, turn, PROFILES.default.checks, undefined, { path: 'left', radius });
    const a = rt.grip?.axles;
    return a && a.front > 0.05 && a.rear > 0.05 ? a : null;
  };
  /** Secant on the worst axle's grip use (a few whole-car solves); null = no turn could be solved. */
  const atTarget = (radius: number, g0: number) => {
    let a0 = turnAt(g0, radius);
    if (!a0) return null;
    let best = { g: g0, a: a0 };
    const miss = (a: { front: number; rear: number }) => Math.abs(Math.max(a.front, a.rear) - t);
    let g1 = Math.max(0.05, (g0 * t) / Math.max(a0.front, a0.rear));
    for (let k = 0; k < 6 && miss(best.a) >= 0.002; k++) {
      const a1 = turnAt(g1, radius);
      if (!a1) break;
      if (miss(a1) <= miss(best.a)) best = { g: g1, a: a1 };
      const u0 = Math.max(a0.front, a0.rear), u1 = Math.max(a1.front, a1.rear);
      const slope = (u1 - u0) / (g1 - g0);
      const g2 = slope > 1e-6 ? g1 + (t - u1) / slope : g1 * Math.sqrt(t / u1);
      g0 = g1; a0 = a1; g1 = Math.min(3 * g1, Math.max(0.5 * g1, g2));
    }
    // No speed brings it down to the target (e.g. a locked axle's scrub in a tight turn uses the grip at any
    // speed): slowing down doesn't help, so this radius isn't planned from (the checks report it).
    if (miss(best.a) > 0.02) return null;
    return { front: Math.min(fr.y, best.g / best.a.front), rear: Math.min(rr.y, best.g / best.a.rear) };
  };
  // The radii: the test's turns (at most five, spread from the tightest to the widest), else one 20 m turn.
  const all = [...new Set(radii.filter((r) => r > 0.5 && Number.isFinite(r)).map((r) => Math.round(r * 2) / 2))].sort((a, b) => a - b);
  const pick = all.length <= 5 ? all : [0, 1, 2, 3, 4].map((k) => all[Math.round((k * (all.length - 1)) / 4)]!);
  const lateralAt: { radius: number; front: number; rear: number }[] = [];
  let warm = t * Math.min(fr.y, rr.y);
  for (const radius of pick.length ? [...new Set(pick)] : [20]) {
    const m = atTarget(radius, 0.8 * warm);
    if (!m) continue;
    lateralAt.push({ radius, ...m });
    warm = t * Math.min(m.front, m.rear);
  }
  if (!lateralAt.length && pick.length) { const m = atTarget(20, 0.8 * warm); if (m) lateralAt.push({ radius: 20, ...m }); }
  // Straights and fixed-g turns: the widest measured turn.
  const wide = lateralAt[lateralAt.length - 1];
  const muF = wide ? wide.front : fr.y, muR = wide ? wide.rear : rr.y;
  const set = p.settings;
  const drive = powertrainForce(p, asm);
  // (W6: several motors — each axle's own push, and the slowest motor's top speed: past it, that one would over-rev.)
  const axles = axlePushOf(p, asm);
  const tops = p.motors?.length ? driveUnitsOf(p, asm).flatMap((u) => (u.top !== undefined ? [u.top] : [])) : [];
  return {
    muFront: muF, muRear: muR, muLongFront: fr.x, muLongRear: rr.x, ...(lateralAt.length > 1 ? { lateralAt } : {}),
    frontShare: fr.load / (fr.load + rr.load), cgHeight: p.cg.height, wheelbase: p.wheelbase, track: 2 * dimsOf(p, asm).halfTrack,
    // (Round 24, W9: a bias that moves with the force: the plan's at a stop near the grip.)
    brakeBias: biasAt(p.brakeBias, p.brakeBiasCurve, 0.9 * Math.max(fr.x, rr.x) * p.mass * G), driveSplit: p.driveSplit,
    ...(p.centerDiff && p.centerDiff !== 'open' ? { driveBand: driveBand(p.centerDiff, p.driveSplit) } : {}),
    brakesFront: set.FL.brake !== 'none' || set.FR.brake !== 'none', brakesRear: set.RL.brake !== 'none' || set.RR.brake !== 'none',
    drivenFront: set.FL.drive !== 'none' || set.FR.drive !== 'none', drivenRear: set.RL.drive !== 'none' || set.RR.drive !== 'none',
    ...(p.brakeLimit ? { brakeForce: { front: p.brakeLimit.front, rear: p.brakeLimit.rear } } : {}),
    mass: p.mass, rollingResistance: p.rollingResistance ?? 0,
    ...(p.motors?.length
      ? { ...(drive ? { drive } : {}), ...(axles ? { driveAxles: axles } : {}), ...(tops.length ? { gearTop: Math.min(...tops) } : {}) }
      : drive ? { drive, ...(p.powertrain ? { gearTop: rpmTopSpeed(p.powertrain, drivenRadius(p, asm)) } : {}) } : {}),
    ...(p.aero ? { dragArea: aeroForces({ model: p.aero.model, rho: p.aero.rho, speed: 10 }, { front: -asm.groundY, rear: -asm.groundY }, { front: -asm.groundY, rear: -asm.groundY }).drag / 100 } : {}),
  };
}

/**
 * Round 17, R12a: the crest's rungs on the ladder: a segment that fails over a crest (bottoming — a wheel topping out —
 * or too few wheels down) is first taken over it keeping more of the tires' load (the plan's `crestKeep`; 0.3 before),
 * the push and the rest of it kept. The user's car topped out over the *Rally stage*'s crest at 0.35 of its load: soft
 * springs, 50 mm of droop, and the body swinging past the crest's sudden lightness. Slowing the push didn't cure it —
 * the crest's speed comes from the wheels-down cap, not the push.
 */
export const CREST_KEEPS = [0.45, 0.6, 0.75];

/** The driven wheels' loaded radius, m (wheel center above the contact point, averaged). */
export function drivenRadius(p: VehicleProblem, asm: AssembledVehicle): number {
  const ids = CORNER_IDS.filter((id) => p.settings[id].drive !== 'none');
  const use = ids.length ? ids : CORNER_IDS;
  return use.reduce((a, id) => a + (asm.chars[id].wheelCenter.y - asm.chars[id].contactPoint.y), 0) / use.length / 1000;
}

/**
 * The powertrain's push at speed v (m/s), N — null without a powertrain or powered wheels. Round 24, W6: with several
 * motors, all of theirs together (null when one of them has no powertrain: the tires alone limit it).
 */
export function powertrainForce(p: VehicleProblem, asm: AssembledVehicle): ((v: number) => number) | null {
  if (p.motors?.length) {
    const units = driveUnitsOf(p, asm);
    if (!units.length || units.some((u) => !u.force)) return null;
    return (v: number) => units.reduce((a, u) => a + u.force!(v), 0);
  }
  const pt = p.powertrain;
  if (!pt || !CORNER_IDS.some((id) => p.settings[id].drive !== 'none')) return null;
  const r = drivenRadius(p, asm);
  return (v: number) => wheelDrive(pt, v, r).force;
}

/** Round 24, W6: a motor as the simulation drives it — its corners, its push at speed v (N; null: the tires only). */
export interface DriveUnit {
  corners: CornerId[];
  force: ((v: number) => number) | null;
  /** Its gear's top speed (m/s, its most rpm); none without a powertrain. */
  top?: number;
  centerDiff?: VehicleProblem['centerDiff'];
}

/**
 * W6: each motor and the driven corners it drives: the first (`powertrain`) those no other drives, then each added one
 * (a corner it names that isn't driven is left out; a motor that drives nothing isn't one). One motor (no `motors`):
 * every driven corner, as before.
 */
export function driveUnitsOf(p: VehicleProblem, asm: AssembledVehicle): DriveUnit[] {
  const driven = CORNER_IDS.filter((id) => p.settings[id].drive !== 'none');
  const extra = (p.motors ?? []).map((m) => ({ ...m, corners: m.corners.filter((c) => driven.includes(c)) })).filter((m) => m.corners.length);
  const claimed = new Set(extra.flatMap((m) => m.corners));
  const first = driven.filter((id) => !claimed.has(id));
  const unit = (corners: CornerId[], pt: VehicleProblem['powertrain'], centerDiff: VehicleProblem['centerDiff']): DriveUnit => {
    const r = corners.reduce((a, id) => a + (asm.chars[id].wheelCenter.y - asm.chars[id].contactPoint.y), 0) / corners.length / 1000;
    return { corners, force: pt ? (v: number) => wheelDrive(pt, v, r).force : null, ...(pt ? { top: rpmTopSpeed(pt, r) } : {}), ...(centerDiff ? { centerDiff } : {}) };
  };
  return [...(first.length ? [unit(first, p.powertrain, p.centerDiff)] : []), ...extra.map((m) => unit(m.corners, m.powertrain, m.centerDiff))];
}

/**
 * W6: with several motors, the most each axle's motors push at speed v (N; Infinity where one has no powertrain): a motor
 * driving both ends shares its push by its center differential (open: the drive split; otherwise up to all of it at
 * either end — the total is held to theirs too, by `drive`). None with one motor.
 */
function axlePushOf(p: VehicleProblem, asm: AssembledVehicle): ((v: number) => { front: number; rear: number }) | null {
  if (!p.motors?.length) return null;
  const units = driveUnitsOf(p, asm);
  if (units.length < 2) return null;
  return (v: number) => {
    let front = 0, rear = 0;
    for (const u of units) {
      const F = u.force ? Math.max(0, u.force(v)) : Infinity;
      const f = u.corners.some((id) => id === 'FL' || id === 'FR'), r = u.corners.some((id) => id === 'RL' || id === 'RR');
      if (f && r) { const [lo, hi] = driveBand(u.centerDiff, p.driveSplit); front += F * hi; rear += F * (1 - lo); }
      else if (f) front += F;
      else rear += F;
    }
    return { front, rear };
  };
}

/**
 * Speeds as maximums: what a failing segment tries next, in order — the other ways of taking it at the
 * test's grip target, then lower grip targets (with a finding saying so).
 */
export const PLAN_SHAPES: PlanShape[] = ['brakeIn', 'coastIn', 'hold', 'accelIn'];
/** Failures over time that taking a segment another way or slower can cure. */
// Round 11 (the user, 2026-12-13): the rules' *Slows* ticks decide (checks.ts § slowsFor; by default these:
// understeer, oversteer, off the line, spin, off course, wheels on the ground, wheel lift, rolled over, trailer sway, near
// the limit, lock-up, wheelspin, steering lock, speed not reached).
/** The checks among a segment's Fails the driver slows down for (its rules' *Slows* ticks). */
const slowingFor = (rules: CheckProfile, fs: Finding[]) => fs.filter((f) => f.severity === 'fail' && slowsFor(rules, f.check)).map((f) => f.check);
/** Its Fails that keep the driver's speed (a break, the driver hurt: found, not avoided), unless ticked to slow for. */
const holdingFor = (rules: CheckProfile, fs: Finding[]) => [...new Set(fs.filter((f) => f.severity === 'fail' && CHECK_META[f.check]?.holds && !slowsFor(rules, f.check)).map((f) => f.check))];

/** Failures over time that driving slower can cure (Driver lifts). */
const LIFT_HELPS = new Set(['understeer', 'oversteer', 'pathError', 'spin', 'offCourse', 'wheelLift', 'rollover', 'trailerSway', 'nearLimit']);
/** O5: the Fails a gentler line can help (how the car holds the line). */
const LINE_HELPS = new Set<string>(['pathError', 'offCourse', 'spin', 'oversteer', 'understeer', 'steerLimit']);
/**
 * O5: the line's variants, the quickest by planned time taken: the least curvature; a later apex (the exits straightened:
 * on the throttle sooner); an earlier one; and one that weighs the line's length too (the shorter way where the
 * curvature costs little).
 */
export const LINE_VARIANTS: { label: string; o: Partial<LineOptions> }[] = [
  { label: 'least curvature', o: {} },
  { label: 'later apex', o: { apex: 0.5 } },
  { label: 'earlier apex', o: { apex: -0.5 } },
  { label: 'shorter', o: { distWeight: 0.02 } },
];
/** O5: the share of the room either side kept off the line, the test's (index 0) and gentler, as the ladder steps a segment's line. */
export const LINE_SHARES = [LINE_MARGIN_SHARE, 0.65, 0.8, 0.95];
/**
 * Round 13, O11 (the user: "keep the target grip, maybe increase radius or decrease speed at the current radius"): a
 * grip-only segment that fails is first taken on a wider line — this share of the room kept off it, so the margin at its
 * least, LINE_MARGIN — at the speed its turn had (the bigger radius asks less grip), then through its turn O11_STEP
 * slower at a time (each ≈ 6 % less side grip), up to O11_STEPS times, braking and accelerating still at the push —
 * while a step plans quicker than its own set speeds (else those are tried first, and failing, the steps go on);
 * none curing it, both are undone and the ladder goes on as before: the other ways or a lower push. The benchmark:
 * 544.6 → 543.4 s, 8 segments kept at the push that went to their set speeds.
 */
export const O11_WIDE_SHARE = 0;
export const O11_STEP = 0.97;
export const O11_STEPS = 5;

export function runTest(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], opts: TestRunOptions,
): TestRun {
  const { run: r, check } = runChosenLine(p, geometries, segments, opts);
  return check ? keepBetterLine(r, runSmoothestLine(p, geometries, segments, opts), check) : r;
}

/**
 * Round 13, O5: a variant other than the least curvature, picked by its planned time, that drove well over its plan
 * (the ladder had to slow it: the default car's Oval on the shorter line planned 0.2 s quicker, drove 2.2 s slower) —
 * the least curvature driven too, the better kept (finished, then the severity, then the time). Round 22: in three
 * parts, so the page can drive the two lines at once (runTest drives them one after the other): the run on the line
 * picked, and whether the check is due (its planned and driven times); the run on the least curvature; the better.
 */
export function runChosenLine(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], opts: TestRunOptions,
): { run: TestRun; check: { planned: number; driven: number } | null } {
  const r = runOnce(p, geometries, segments, opts);
  const planned = variantPlanned.get(r);
  const due = planned !== undefined && r.segments[0]?.lineVariant! > 0 && r.time !== undefined && r.time > planned * VARIANT_SLACK;
  return { run: r, check: due ? { planned: planned!, driven: r.time! } : null };
}
/** O5's second run: the test on the least curvature (the same options, its start on variant 0). */
export function runSmoothestLine(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], opts: TestRunOptions,
): TestRun {
  const start = segments.map((_, i) => (i ? null : { shape: 'plan' as const, target: Math.min(1, Math.max(0.3, opts.plan?.gripTarget ?? 0.95)), lineVariant: 0 }));
  return runOnce(p, geometries, segments, { ...opts, plan: { ...opts.plan!, start } });
}
/** O5: the better of the two lines' runs, with the check said on it (`lineCheck`). */
export function keepBetterLine(r: TestRun, alt: TestRun, check: { planned: number; driven: number }): TestRun {
  const rank = (x: TestRun) => [x.ended ? 1 : 0, x.severity === 'fail' ? 2 : x.severity === 'warn' ? 1 : 0, x.time ?? Infinity];
  const a = rank(alt), b = rank(r);
  const smooth = a[0]! < b[0]! || (a[0] === b[0] && (a[1]! < b[1]! || (a[1] === b[1] && a[2]! < b[2]! - 1e-6)));
  const lineCheck: NonNullable<TestRun['lineCheck']> = { ...check, ...(!alt.ended && alt.time !== undefined ? { other: alt.time } : {}), kept: smooth ? 'smoothest' : 'chosen' };
  return { ...(smooth ? alt : r), lineCheck };
}
/** O5: a run's planned time on the variant it picked, before its ladder (runTest drives the least curvature too past VARIANT_SLACK of it). */
const variantPlanned = new WeakMap<TestRun, number>();
/** Round 13, O7: the drives the driven-time pass may spend per test, the time a segment must lose to be tried (s), and the gain a change must make (s). */
const O7_DRIVES = 12, O7_LOST = 0.1, O7_GAIN = 0.02;
/**
 * Round 34, L6: when a try is decided before the test's end. The car back as it was at the end of a segment (within these:
 * speeds in m/s, yaw rate in rad/s, the offset in m, angles in rad) and no quicker by then: what comes after is the same
 * drive again, so the try is over. Or behind by O7_BEHIND s, past the segment tried. Of 230 tries on the benchmark one had
 * won back more than 0.1 s.
 */
const BACK_AS_IT_WAS = { u: 0.05, v: 0.03, yaw: 0.02, eY: 0.02, ePsi: 0.004, roll: 0.003, steer: 0.004 }, O7_BEHIND = 0.15;
const asItWas = (a: SegmentDrive, b: SegmentDrive) => (Object.keys(BACK_AS_IT_WAS) as (keyof typeof BACK_AS_IT_WAS)[]).every((k) => Math.abs(a.end[k] - b.end[k]) < BACK_AS_IT_WAS[k]);
/** Round 18, S12, S13: the drives again with what the driver felt (the tires' grip at their temperature, the wind). */
const LEARN_DRIVES = 2;
/** O5: driven over this share of its planned time, a picked variant is checked against the least curvature driven. */
const VARIANT_SLACK = 1.04;

function runOnce(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], opts: TestRunOptions,
): TestRun {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return { severity: 'fail', passed: false, states: [], segments: [], error: 'The suspension geometry cannot be assembled.' };
  segments = withDriftPlans(p, asm, segments);
  const states: StateResult[] = [];
  const segs: SegmentResult[] = [];
  let guess: ChassisPose | undefined;
  // Brake fade: the rotors heat through the test (both hydraulics and fade modeled).
  const th = p.brakeLimit ? p.brakeThermal : undefined;
  let temp: AxleTemps | null = th ? { front: th.start, rear: th.start } : null;
  const fadeOf = (rs: StateResult[], seg: TestSegmentSpec, checks: CheckProfile): { start: AxleTemps; end: AxleTemps } | undefined => {
    if (!th || !temp || !p.brakeLimit) return undefined;
    // Energy into the brakes ≈ the samples' mean braking force × the distance (∫ F v dt = ∫ F ds).
    const ok = rs.filter((r) => r.corners);
    const mean = (f: (r: StateResult) => number) => (ok.length ? ok.reduce((a, r) => a + f(r), 0) / ok.length : 0);
    const force = { front: mean((r) => -(r.corners!.FL.brakeForce + r.corners!.FR.brakeForce)), rear: mean((r) => -(r.corners!.RL.brakeForce + r.corners!.RR.brakeForce)) };
    const T = seg.plan && seg.plan.s.length > 1 ? planDuration(seg.plan) : seg.distance / Math.max(0.1, (seg.v0 + seg.v1) / 2);
    const v = Math.max(0.1, seg.distance / Math.max(T, 1e-6));
    const start = temp, end = brakeStep(th, temp, force, v, T);
    temp = end;
    // Check every sample at the hottest the segment gets.
    const peak = { front: Math.max(start.front, end.front), rear: Math.max(start.rear, end.rear) };
    const fade = { temp: peak, factor: padFactors(th, peak) };
    for (const r of rs) {
      const st = rawResults.get(r);
      const extra = fadeFindings(st ?? null, fade, p.brakeLimit, checks);
      if (!extra.length) continue;
      r.findings = [...r.findings, ...extra];
      r.severity = worstSeverity(r.findings);
      r.passed = r.severity !== 'fail';
    }
    return { start, end };
  };
  // How much of each axle's (faded) brake capacity the stops ask; with the detailed hydraulics, the pedal.
  let brakeUse: TestRun['brakeUse'];
  const brakeUseOf = (rs: StateResult[], temps: { start: AxleTemps; end: AxleTemps } | undefined, checks: CheckProfile) => {
    const L = p.brakeLimit;
    if (!L) return;
    const factor = th && temps ? padFactors(th, { front: Math.max(temps.start.front, temps.end.front), rear: Math.max(temps.start.rear, temps.end.rear) }) : { front: 1, rear: 1 };
    brakeUse ??= { front: 0, rear: 0 };
    for (const r of rs) {
      if (!r.corners) continue;
      const use = (d: number, cap: number, f: number) => (d > 1e-9 ? (cap * f > 0 ? d / (cap * f) : Infinity) : 0);
      const uf = use(-(r.corners.FL.brakeForce + r.corners.FR.brakeForce), L.front, factor.front);
      const ur = use(-(r.corners.RL.brakeForce + r.corners.RR.brakeForce), L.rear, factor.rear);
      brakeUse.front = Math.max(brakeUse.front, uf);
      brakeUse.rear = Math.max(brakeUse.rear, ur);
      const share = Math.max(uf, ur);
      if (!p.brakeDetail || !(share > 0)) continue;
      // The driver pushes at most the most pedal force; the pressure (and the fluid) follow the pedal.
      const t = pedalTravel(p.brakeDetail.system, p.brakeDetail.detail, Math.min(1, share));
      brakeUse.pedal = Math.max(brakeUse.pedal ?? 0, t.pedal);
      brakeUse.strokeUse = Math.max(brakeUse.strokeUse ?? 0, t.strokeUse);
      const extra = pedalFindings(t, p.brakeDetail.detail.maxPedalTravel, checks);
      if (!extra.length) continue;
      r.findings = [...r.findings, ...extra];
      r.severity = worstSeverity(r.findings);
      r.passed = r.severity !== 'fail';
    }
  };
  // Speeds as maximums: plan, check it (steady states and over time), and take each segment that still fails
  // up the ladder — the other ways of taking it, then lower grip targets (each about 15 % slower there) —
  // until it passes or the ladder ends.
  const gripTarget = Math.min(1, Math.max(0.3, opts.plan?.gripTarget ?? 0.95));
  // Round 13, O4: the planned line, for this car's width (in an optimize run the lane from the starting car's).
  let line: PlannedLine | null = null;
  let lineBase: LineOptions | null = null;
  /** O5: the line's variant taken (an index in LINE_VARIANTS). */
  let variant = 0, firstPlanned: number | undefined;
  if (opts.plan?.line && segments.length) {
    const carWidth = (2 * dimsOf(p, asm).halfTrack + Math.max(0, ...asm.corners.map((c) => c.tire.profile.width))) / 1000;
    lineBase = { carWidth, ...(opts.laneCarWidth ? { laneCar: opts.laneCarWidth } : {}) };
    line = plannedLine(segments, lineBase);
  }
  // Round 22: each segment's latest on time for the line picked (cumulative planned time × VARIANT_SLACK), set at the
  // pick; a segment begun past the one before's says the run is late (opts.onLate), once — the check's own test, so
  // far. (Autocross (complex): the default car 4 % behind by segment 4 of 21, the road car by 19.)
  let lateEnds: number[] | null = null, lateSaid = false;
  const onFrame = opts.onLate
    ? (f: PlaybackFrame, i: number) => {
      opts.onFrame?.(f, i);
      if (lateEnds && !lateSaid && f.segment > 0 && f.t > lateEnds[f.segment - 1]!) { lateSaid = true; opts.onLate!(); }
    }
    : opts.onFrame;
  const rideOpts: RideOptions = { handling: !!opts.handling, driverSpeed: !!opts.handling && !!opts.driverSpeed, ...(onFrame ? { onFrame } : {}), ...(opts.laneCarWidth ? { laneCarWidth: opts.laneCarWidth } : {}), ...(line ? { line } : {}), ...(opts.catchSlides === false ? { catchSlides: false } : {}), ...(opts.edgeRoom === false ? { edgeRoom: false } : {}), ...(opts.feet === false ? { feet: false } : {}), ...(opts.slideEase === false ? { slideEase: false } : {}), ...(opts.lineEase === false ? { lineEase: false } : {}) };
  const ride1 = (segs: TestSegmentSpec[], o: RideOptions): RideRun => rideWorld(p, asm, segs, o);
  let planRide: RideRun | null = null;
  /**
   * Per segment: the way it is taken (rung of PLAN_SHAPES) and its grip target; once lowered, the lowest
   * target known to fail (`failAt`), and while trying halfway back up, the one known to pass (`passAt`).
   */
  let tries: {
    shape: number; target: number; lowered?: boolean; failAt?: number; passAt?: number; ups?: number;
    /** Grip only: driven at its own set speeds (tried before the push is lowered), and whether that was tried. */
    capped?: boolean; capTried?: boolean;
    /** Lowering: what it fails for (the checks), since which target, how many lowerings in a row it stayed the same; done: slowing doesn't cure it. */
    why?: string; whySince?: number; same?: number; done?: boolean; lowerings?: number; lowest?: number;
    /**
     * Round 12, N7 — slowed down for a later segment (`backFor`) that slowing alone didn't cure: its target before that
     * (`backFrom`), how many lowerings (`backLowerings`), and whether it can go no lower for it (`backDone`). On the
     * failing segment: how many segments before it were tried (`backTried`), and whether that didn't help (`backFailed`).
     */
    backFor?: number; backFrom?: number; backLowerings?: number; backDone?: boolean; backTried?: number; backFailed?: boolean;
    /** It passes now, with a segment before it slowed: tried again back up toward the full push (once). */
    backReopened?: boolean;
    /** Round 13, O2b: the second pass of slowing the segments before it — it starts its own ladder over each time. */
    backReset?: boolean;
    /** Round 13, O5: its line made gentler (an index in LINE_SHARES; absent / 0: the test's line). */
    lineLevel?: number;
    /** O5: how its ladder ended on the test's line, failing — taken back if no gentler line cures it either; `lineDone`: no gentler line left to try. */
    prior?: object; lineDone?: boolean;
    /** O5: the gentler lines tried that didn't cure it (how many: indices 1… in LINE_SHARES). */
    lineTried?: number;
    /** O7: made slower by the driven-time pass (quicker as driven). */
    o7?: boolean;
    /**
     * Round 13, O11 (grip only): on a wider line (O11_WIDE_SHARE), the speed through its turn as a share of the push's
     * (`corner`), how many O11_STEPs it was taken down, and whether these were tried (`o11Done`: undone, the ladder on as before).
     */
    wider?: boolean; corner?: number; cornerSteps?: number; o11Done?: boolean;
    /** O11: the wider line tried; where the steps stopped while its set speeds are tried (planned quicker). */
    widerTried?: boolean; o11Keep?: { wider?: boolean; corner?: number };
    /** Round 17, R12a: its rung on CREST_KEEPS (1 = the first; absent: 0.3 of the load kept over a crest). */
    crest?: number;
    /**
     * Round 12, N8: the stretch its way and push apply to, from `from` (m into it) to its end (absent / 0: all of it);
     * `at`: where the trouble began (m); `widened`: how often the stretch was made longer (it failed before it);
     * `tried`: the ways tried at the full push; `fromBack`: its stretch before it was slowed for a later segment.
     */
    from?: number; at?: number; widened?: number; tried?: number[]; fromBack?: number;
    /** N8: where lowering the push ended (it didn't cure it; the other ways tried after it): its target and lowest tried. */
    lowEnd?: { target: number; lowest: number };
  }[] = [];
  const tryOf = (i: number): { shape: PlanShape; target: number } => {
    const t = tries[i];
    return t ? { shape: t.shape < 0 ? 'plan' : PLAN_SHAPES[t.shape]!, target: t.target } : { shape: 'plan', target: gripTarget };
  };
  // Steady states of a planned segment, kept while its plan is the same (the ladder and the results share them).
  const steadyCache = new Map<string, StateResult[]>();
  // (O6: on the line its curvature too — a gentler line or another variant with the same speeds is driven again, and
  // its steady states are the line's: they corner at v² κ.)
  const planKey = (i: number, sg: TestSegmentSpec) => `${i}|${sg.plan ? sg.plan.v.map((x) => x.toFixed(2)).join(',') : `${sg.v0},${sg.v1}`}${sg.plan?.k ? `|${sg.plan.k.map((x) => x.toFixed(4)).join(',')}` : ''}`;
  const steadyOf = (i: number, sg: TestSegmentSpec) => {
    const key = planKey(i, sg);
    let rs = steadyCache.get(key);
    if (!rs) { rs = segmentStates(sg, i, 1, dimsOf(p, asm)).map((st) => evalState(p, asm, st, sg.checks ?? PROFILES.default.checks, undefined, sg)); steadyCache.set(key, rs); }
    return rs;
  };
  let planCar: PlanCar | null = null;
  if (opts.plan) {
    const car = planCar = planCarOf(p, asm, gripTarget, segments.filter((sg) => sg.path !== 'straight' && !(sg.latG !== null && sg.latG !== undefined && Number.isFinite(sg.latG))).map((sg) => sg.radius));
    if (car) {
      const base = segments;
      // The pass rules that want 3 or more wheels on the ground: the plan keeps them down over crests (round 5) — when the
      // driver slows down for it (its Slows tick).
      const wheelsDown = base.map((sg) => { const c = sg.checks ?? PROFILES.default.checks, a = c.airborne ?? PROFILES.default.checks.airborne; return !!a && a.severity !== 'pass' && (a.threshold ?? 3) >= 3 && slowsFor(c, 'airborne'); });
      // Round 17, R12a: the load kept over each segment's crests (its rung, CREST_KEEPS; 0.3 at the start).
      const crestKeepOf = () => tries.map((t) => (t?.crest ? CREST_KEEPS[Math.min(t.crest, CREST_KEEPS.length) - 1]! : 0.3));
      tries = base.map((_, i) => {
        const s0 = opts.plan?.start?.[i];
        if (!s0 || !(s0.target > 0)) return { shape: -1, target: gripTarget };
        const target = Math.min(gripTarget, Math.max(0.2, s0.target));
        return { shape: s0.shape === 'plan' ? -1 : Math.max(-1, PLAN_SHAPES.indexOf(s0.shape)), target, ...(target < gripTarget - 1e-9 ? { lowered: true } : {}), ...(s0.capped ? { capped: true, capTried: true } : {}), ...(s0.from && s0.from > 0 ? { from: s0.from } : {}), ...(s0.lineLevel ? { lineLevel: s0.lineLevel } : {}),
          ...(s0.wider ? { wider: true } : {}), ...(s0.corner !== undefined && s0.corner < 1 ? { corner: s0.corner } : {}), ...(s0.crest ? { crest: s0.crest } : {}) };
      });
      // O4: the line's curvature and length along each segment, for the planner.
      const segStart: number[] = [];
      base.reduce((a, sg) => { segStart.push(a); return a + sg.distance; }, 0);
      const lineOf = line ? (i: number, s: number) => { const q = lineAt(line!, segStart[i]! + s); return { k: q.k, stretch: q.stretch }; } : null;
      // Round 13, O5: the line for the variant taken and each segment's gentler line, where the ladder made it so (solved
      // once each: plannedLine keeps the ones it solved); the ride drives it.
      const lineNow = () => {
        if (!lineBase) return;
        // (O11: a wider line, unless made gentler since.)
        const shares = tries.map((t) => (!t?.lineLevel && t?.wider ? O11_WIDE_SHARE : LINE_SHARES[Math.min(t?.lineLevel ?? 0, LINE_SHARES.length - 1)]!));
        line = plannedLine(base, { ...lineBase, ...LINE_VARIANTS[variant]!.o, shares });
        rideOpts.line = line;
      };
      // Round 18, S12: the grip the driver feels at the tires' temperature, per segment (the lesser axle's share of its grip,
      // to 2 %): on the first drive soaked at the air's, then as the last drive began each segment (over time only: the
      // steady states have no temperatures). S13: the wind along the course, once a drive has felt it (aero on).
      const opTemp = (() => { const m = asm.corners[0]?.tire.model; return m?.kind === 'gas' ? m.conditions.operatingTemperature : 20; })();
      const soak = base[0]?.weather?.air ?? opTemp;
      const feelAt = (t: TireTemps | undefined) => {
        if (!opts.ride) return 1;
        // (Round 24, W13: each corner's own compound, else its axle's.)
        const ax = (ids: CornerId[], k: 'front' | 'rear') => ids.reduce((a, id) => a + gripAtTemperature(p.tireCompoundCorners?.[id] ?? p.tireCompound?.[k], t ? t[id].tread : soak), 0) / ids.length;
        return Math.round(Math.min(ax(['FL', 'FR'], 'front'), ax(['RL', 'RR'], 'rear')) * 50) / 50;
      };
      let feel = base.map(() => feelAt(undefined));
      const wind = p.aero?.wind;
      const courseMap = opts.ride && wind && Math.hypot(wind[0], wind[1]) > 1e-6 ? surfaceMap(base) : null;
      const headwind = courseMap && wind ? (i: number, s: number) => { const c = centerOn(courseMap, i, s); return -(wind[0] * Math.cos(c.heading) + wind[1] * Math.sin(c.heading)); } : null;
      let windKnown = false, learned = 0;
      /** S12, S13: what a drive felt — true when that changes what the driver plans with. */
      const learn = (r: RideRun): boolean => {
        const next = base.map((_, i) => feelAt(r.tireStart?.[i] ?? (i > 0 ? r.tireTemps?.[i - 1] : undefined)));
        const changed = next.some((f, i) => f !== feel[i]) || (!!headwind && !windKnown);
        feel = next; windKnown = true;
        return changed;
      };
      // Round 13, O2b: where each segment's ladder started (a segment the one before it is slowed for starts over from here).
      const initial = tries.map((t) => ({ ...t, ...(t.tried ? { tried: [...t.tried] } : {}) }));
      const planned = () => (lineNow(), planSpeeds(base, car, base.map((_, i) => tryOf(i).target), base.map((_, i) => tryOf(i).shape),
        { ...(opts.plan?.gripOnly ? { gripOnly: { capped: tries.map((t) => !!t?.capped) } } : {}), wheelsDown, crestKeep: crestKeepOf(),
          from: tries.map((t) => t?.from ?? 0), base: gripTarget, ...(lineOf ? { line: lineOf } : {}),
          ...(tries.some((t) => t?.corner !== undefined && t.corner < 1) ? { corner: tries.map((t) => t?.corner ?? 1) } : {}),
          // (S9: a drift turn at its drift's speed.)
          ...(base.some((sg) => driftAim(sg.drift)) ? { drift: base.map((sg) => { const a = driftAim(sg.drift); return a ? a.v ** 2 / sg.radius : null; }) } : {}),
          ...(feel.some((f) => f < 1) ? { gripFeel: feel } : {}), ...(windKnown && headwind ? { headwind } : {}) }));
      // O5: the line's variants planned as the ladder starts, the quickest by planned time kept (planning is cheap,
      // driving isn't); a run that starts from an earlier run's choices takes its variant.
      if (lineBase) {
        const given = opts.plan?.start?.find((x) => x?.lineVariant !== undefined)?.lineVariant;
        if (given !== undefined && given >= 0 && given < LINE_VARIANTS.length) variant = given;
        else {
          let best = Infinity, pick = 0;
          for (let k = 0; k < LINE_VARIANTS.length; k++) { variant = k; const tm = planned().time; if (tm < best - 1e-6) { best = tm; pick = k; } }
          variant = pick;
          firstPlanned = best;
          if (opts.onLate && pick > 0) { let acc = 0; lateEnds = planned().plans.map((pl) => (acc += pl ? planDuration(pl) : 0) * VARIANT_SLACK); }
          opts.onLine?.(pick);
        }
      }
      const build = () => { const pl = planned(); return base.map((sg, i) => ({ ...sg, plan: pl.plans[i]! })); };
      const rulesOf = (i: number) => base[i]!.checks ?? PROFILES.default.checks;
      const steadyFs = (i: number) => steadyOf(i, segments[i]!).flatMap((r) => r.findings);
      /**
       * Segment i should be taken slower (or another way): a Fail it slows down for, steady or over time (`fs`) — unless a
       * Fail that holds the speed is there too (a break, the driver hurt: the user wants to know it happens, 2026-12-13),
       * and the run didn't end in it (then nothing after it is driven).
       */
      const slower = (i: number, fs: Finding[], ended = false): boolean => {
        const rules = rulesOf(i);
        return slowingFor(rules, [...steadyFs(i), ...fs]).length > 0 && (ended || !holdingFor(rules, fs).length);
      };
      /**
       * Segment i up the ladder one rung (`fs`: what it fails for now; `at`: where in it the trouble began, m, when
       * known); false at its end.
       */
      const climb = (i: number, fs: Finding[] = [], at?: number): boolean => {
        const sg = segments[i]!, t = tries[i]!;
        if (t.done) return false;
        // Halfway back up failed: back to the target that passed (that one is the answer, unless it's worth another try).
        if (t.passAt !== undefined) { t.failAt = t.target; t.target = t.passAt; t.passAt = undefined; return true; }
        // Round 17, R12a: failing over a crest (a wheel topping out or bottoming, or too few down) with the plan keeping
        // the wheels down there: the crest taken keeping more of the load first, a rung at a time, while that changes the plan.
        if (wheelsDown[i] && fs.some((f) => f.severity === 'fail' && (f.check === 'bottoming' || f.check === 'airborne'))) {
          const now = planKey(i, sg);
          while ((t.crest ?? 0) < CREST_KEEPS.length) {
            t.crest = (t.crest ?? 0) + 1;
            if (planKey(i, build()[i]!) !== now) return true;
          }
        }
        // N8: the driver eases off only from a little before where it went wrong to the segment's end — the first time
        // it fails; failing before that stretch later, the stretch is made longer (at most three times, then all of it).
        if (at !== undefined) t.at = at;
        if (t.from === undefined) t.from = at !== undefined ? stretchFrom(i, at) : 0;
        else if (t.from > 0 && at !== undefined && at < t.from - 1 && (t.target < gripTarget - 1e-9 || t.shape >= 0 || t.capped)) {
          const now = planKey(i, sg);
          t.widened = (t.widened ?? 0) + 1;
          t.from = t.widened >= 3 ? 0 : Math.min(t.from, stretchFrom(i, at));
          if (planKey(i, build()[i]!) !== now) return true;
        }
        // The other ways (at the test's own grip target only) or a lower push, the one planned quickest first (N8: the
        // ladder took the first way that passed — the user's sweeper held at the hairpin's speed for all its 40 m,
        // coasting at less than half its grip, where pushing a little less was quicker), skipping any that plans the
        // same speeds here (e.g. coasting in when the segment is held at its set speed anyway).
        /**
         * The other ways (at the test's own grip target only) or a lower push, the one planned quickest first (N8: the
         * ladder took the first way that passed — the user's sweeper held at the hairpin's speed for all its 40 m,
         * coasting at less than half its grip, where pushing a little less was quicker), skipping any that plans the
         * same speeds here (e.g. coasting in when the segment is held at its set speed anyway). Returns the one picked
         * (a way is set; a lower push is left to the lowering below), null when none is left.
         */
        const pickWay = (): 'cap' | 'shape' | 'lower' | null => {
          const now = planKey(i, sg);
          const keep = { capped: t.capped, shape: t.shape, target: t.target, tried: [...(t.tried ?? [])] };
          type Way = { kind: 'cap' | 'shape' | 'lower'; shape: number; time: number };
          const ways: Way[] = [];
          const tryWay = (kind: Way['kind'], shape: number, set: () => void) => {
            set();
            const pl = planned();
            const key = planKey(i, { ...segments[i]!, plan: pl.plans[i]! });
            if (key !== now) ways.push({ kind, shape, time: pl.time });
            t.capped = keep.capped; t.shape = keep.shape; t.target = keep.target;
          };
          // Grip only: its own set speeds at the full push are one of the ways, taken when they plan the quickest (ties: them
          // first). Round 4, F11 / N8 tried them before anything else (a kart's sweeper held at 44 km/h where its set
          // 56 km/h passes); round 18 (the user, 2026-12-19): only where they plan quicker — the Visceral 2's *Between the
          // gates* ran 1 cm off its line at the full push and was held at its set 40 km/h (58 % of its grip, 1.79 s) where
          // easing off there plans about 1.4 s; the small fixes first, the set speeds once those fail (the lowering's end).
          if (opts.plan?.gripOnly && !t.capTried) tryWay('cap', -1, () => { t.capped = true; t.shape = -1; });
          for (let k = 0; k < PLAN_SHAPES.length; k++) if (!keep.tried.includes(k)) tryWay('shape', k, () => { t.capped = false; t.shape = k; });
          const lower = !t.lowEnd && t.target > 0.2 + 1e-9 ? lowerTarget(i) : t.target;
          if (lower < t.target - 1e-9) tryWay('lower', -1, () => { t.capped = false; t.shape = -1; t.target = lower; });
          // (Ties: the set speeds, then the ways in their old order, then a lower push.)
          const best = ways.reduce<Way | null>((b, w) => (!b || w.time < b.time - 1e-6 ? w : b), null);
          if (best?.kind === 'cap') { t.capTried = true; t.capped = true; t.shape = -1; return 'cap'; }
          if (best?.kind === 'shape') { t.capped = false; t.shape = best.shape; (t.tried ??= []).push(best.shape); return 'shape'; }
          return best ? 'lower' : null;
        };
        // Round 13, O11 (grip only): the push kept — a wider line at the turn's speed as it was, then the turn a little
        // slower at a time while that is planned quicker than its set speeds (else those are tried first: the user's car
        // at full lock in *Balanced*'s right turns passed at 88.5 % of the turn's speed, 4.21 s, where its set speeds
        // passed in 3.59 s; they failing too, on down from there); none curing it, all undone and on as before.
        if (opts.plan?.gripOnly && opts.plan.o11 !== false && !t.o11Done && !t.lowered && t.shape < 0 && !t.lowEnd) {
          const now = planKey(i, sg);
          const keyNow = () => planKey(i, build()[i]!);
          // Its set speeds failed too: back to where the steps stopped.
          if (t.capped) { t.capped = false; if (t.o11Keep) { t.wider = t.o11Keep.wider; t.corner = t.o11Keep.corner; t.o11Keep = undefined; } }
          // The slowest it goes through its stretch (its turn).
          const turnV = (pl: NonNullable<TestSegmentSpec['plan']>) => pl.v.reduce((m, v, k) => (pl.s[k]! >= (t.from ?? 0) - 1e-9 ? Math.min(m, v) : m), Infinity);
          if (!t.widerTried && lineBase && !t.lineLevel) {
            t.widerTried = true;
            const pre = keyNow(), was = turnV(build()[i]!.plan!), keep = t.corner;
            t.wider = true;
            const wide = turnV(build()[i]!.plan!);
            if (wide > was + 1e-3) t.corner = (t.corner ?? 1) * (was / wide);
            const k = keyNow();
            if (k !== pre && k !== now) return true;
            t.wider = false; t.corner = keep;
          }
          if ((t.cornerSteps ?? 0) < O11_STEPS) {
            const keep = t.corner, pre = keyNow();
            t.corner = (t.corner ?? 1) * O11_STEP;
            const k = keyNow();
            if (k !== pre) {
              // (Its set speeds planned quicker, not yet tried: those first, the steps kept for after.)
              let capT = Infinity;
              if (!t.capTried) {
                const w = t.wider, c = t.corner;
                t.capped = true; t.wider = false; t.corner = undefined;
                capT = planDuration(build()[i]!.plan!);
                t.capped = false; t.wider = w; t.corner = c;
              }
              if (planDuration(build()[i]!.plan!) <= capT + 1e-9) { t.cornerSteps = (t.cornerSteps ?? 0) + 1; return true; }
              t.corner = keep;
              t.o11Keep = { wider: t.wider, corner: t.corner };
              t.wider = false; t.corner = undefined;
            } else {
              t.corner = keep;
              t.o11Done = true; t.wider = false; t.corner = undefined;
            }
          } else { t.o11Done = true; t.wider = false; t.corner = undefined; }
        }
        if (!t.lowered) {
          const way = pickWay();
          if (way === 'cap' || way === 'shape') return true;
          // Every way failed after a lower push didn't cure it either: back to where the lowering ended.
          if (!way && t.lowEnd) { t.target = t.lowEnd.target; t.lowest = t.lowEnd.lowest; t.shape = -1; t.capped = false; t.lowered = t.target < gripTarget - 1e-9; t.done = true; return true; }
          // (A lower push, below: the plan's own way — or nothing left to try but that.)
        }
        // A lower grip target, slow enough to take about 15 % off its speed — unless slowing doesn't cure it: failing
        // for the same checks after two lowerings in a row, it goes back to the target where that began (no slower than
        // does any good) and is reported failing there.
        const why = [...new Set(slowingFor(rulesOf(i), [...fs, ...steadyOf(i, sg).flatMap((r) => r.findings)]))].sort().join(',');
        if (why !== t.why) { t.why = why; t.whySince = t.target; t.same = 0; } else t.same = (t.same ?? 0) + 1;
        if ((t.same ?? 0) >= 2 || (t.lowerings ?? 0) >= 4 || t.target <= 0.2 + 1e-9) {
          const end = t.whySince === undefined ? t.target : t.whySince, driven = t.target;
          // N8: a lower push was tried before the other ways (it planned quicker): those are tried now, at the full push.
          if (!t.lowEnd) {
            t.lowEnd = { target: end, lowest: driven };
            t.target = gripTarget; t.lowered = false; t.shape = -1; t.capped = false;
            t.failAt = undefined; t.passAt = undefined; t.why = undefined; t.whySince = undefined; t.same = 0; t.lowerings = 0; t.ups = 0;
            const way = pickWay();
            if (way === 'cap' || way === 'shape') return true;
          }
          // Back to the target where that began (no slower than does any good), reported failing there.
          t.done = true;
          t.lowest = t.lowEnd.lowest;
          t.target = t.lowEnd.target; t.shape = -1; t.capped = false; t.lowered = t.target < gripTarget - 1e-9;
          return Math.abs(t.target - driven) > 1e-9;
        }
        const next = lowerTarget(i);
        t.shape = -1; // the plan's own way, at the lower target
        t.lowered = true;
        t.failAt = t.target;
        t.lowerings = (t.lowerings ?? 0) + 1;
        t.target = next;
        return true;
      };
      /**
       * A lowered segment that passes: try halfway back up toward the lowest target known to fail, while the gap
       * is over 2 points (at most four times: each try drives the segment again) — nearer the highest that passes
       * than the first that did (round 4: was 4 points, twice, and stopped after a raise that passed: the default car's Autocross (simple) hairpin stayed at 75 %, now 92.5 %).
       */
      // (Asked only while the segment passes: a `passAt` still set then means the raised target passed too, so it
      // is the new one that passes — round 4: it used to stop there, after one raise.)
      // A segment slowed for a later one (N7) is raised only once that one is seen to pass (`passes`; not mid-drive).
      const canRaise = (i: number, passes?: (f: number) => boolean) => {
        const t = tries[i]!;
        if (!(!!t.lowered && t.failAt !== undefined && t.failAt - t.target > 0.02 && (t.ups ?? 0) < 4)) return false;
        return t.backFor === undefined || (!!passes && passes(t.backFor));
      };
      /**
       * N8: where the driver begins to ease off for trouble at `at` (m into segment i): about a second of driving before
       * it (at least 5 m); from the start when that leaves less than 5 m before it.
       */
      const stretchFrom = (i: number, at: number) => {
        const sg = segments[i]!;
        const v = sg.plan ? planAt(sg.plan, at).v : Math.max(sg.v0, sg.v1);
        const from = at - Math.max(5, v * 1);
        return from < 5 ? 0 : Math.min(from, Math.max(0, sg.distance - 5));
      };
      /** The lower target for segment i: about 15 % off its lowest speed (in a turn), else 20 % off the target. */
      const lowerTarget = (i: number) => {
        const sg = segments[i]!, t = tries[i]!;
        const v = sg.plan?.v ?? [sg.v0, sg.v1];
        // N8: the first time, from the speed where the trouble began (its lowest in the segment can be far below it —
        // e.g. a sweeper's end, braked for the hairpin after it); after that from its lowest (a bigger step: slowing
        // down that doesn't cure it after two lowerings is given up — the Rally stage's rough left needs 43 %).
        const vAt = sg.plan && t.at !== undefined && !t.lowerings && t.backFor === undefined ? planAt(sg.plan, t.at).v : NaN;
        const vLow = vAt > 0.5 ? vAt : Math.min(...v.filter((x) => x > 0.5));
        // (O4: a turn on the line, its sharpest bend in the segment.)
        const k = sg.path === 'straight' ? 0 : sg.plan?.k ? Math.max(0, ...sg.plan.k.map(Math.abs)) : 1 / Math.max(sg.radius, 0.1);
        const forSpeed = k > 0 && Number.isFinite(vLow) ? ((0.85 * vLow) ** 2 * k) / (G * Math.min(car.muFront, car.muRear)) : t.target * 0.8;
        return Math.max(0.2, Math.min(t.target * 0.85, forSpeed));
      };
      const backLimit = Math.max(0, Math.round(opts.plan?.back ?? 2));
      /**
       * Round 12, N7 (the user: "trying slowing down in the segment before only if slowing down in the segment doesn't
       * work … chain this if it still is deemed impossible"): segment f still fails with its own ladder done — the
       * segment just before it is slowed down a step (down to its limit), then the one before that, up to `back`
       * segments. Returns the segment slowed, or -1 when there's none left to slow.
       */
      const climbBack = (f: number): number => {
        const tf = tries[f]!;
        for (let j = f - 1; j >= Math.max(0, f - backLimit); j--) {
          const t = tries[j]!;
          if (t.backDone && t.backFor === f) continue;
          // Raised halfway back up and f failed again: back to the target that passed, no more raising.
          if (t.backFor === f && t.passAt !== undefined) { t.failAt = t.target; t.target = t.passAt; t.passAt = undefined; t.ups = 4; return j; }
          if (t.backFor !== f) {
            t.backFor = f; t.backFrom = t.target; t.backLowerings = 0; t.backDone = false; t.ups = 0; t.passAt = undefined;
            // N8: slowed down over its end only (going into f), unless it is lowered further in already for itself.
            t.fromBack = t.from;
            const sj = segments[j]!, end = stretchFrom(j, sj.distance);
            t.from = t.target < gripTarget - 1e-9 ? Math.min(t.from ?? 0, end) : end;
          } else if ((t.backLowerings ?? 0) >= 1 && (t.from ?? 0) > 0) t.from = (t.from ?? 0) > 10 ? (t.from ?? 0) / 2 : 0; // (longer each time)
          if ((t.backLowerings ?? 0) >= 4 || t.target <= 0.2 + 1e-9) { t.backDone = true; continue; }
          t.failAt = t.target;
          t.target = lowerTarget(j);
          t.shape = -1; t.lowered = true;
          t.backLowerings = (t.backLowerings ?? 0) + 1;
          tf.backTried = Math.max(tf.backTried ?? 0, f - j);
          if (tf.backReset) {
            // Round 13, O2b, the second pass: f starts its own ladder over from where it began each time (its push lowered
            // with the car coming in out of shape can be what makes it fail: planned slowly, the driver brakes hard as the
            // car comes in sliding — the FSAE car on Autocross (complex) with a wider track kept a gate at 61 % while the
            // one before it was slowed, and spun). What it was slowed for a later segment (its own back… fields) is kept.
            tries[f] = {
              ...initial[f]!, ...(initial[f]!.tried ? { tried: [...initial[f]!.tried!] } : {}),
              backTried: tf.backTried, backReset: true, ...(tf.lineLevel ? { lineLevel: tf.lineLevel, prior: tf.prior } : {}),
              ...(tf.backFor !== undefined ? { backFor: tf.backFor, backFrom: tf.backFrom, backLowerings: tf.backLowerings, backDone: tf.backDone, fromBack: tf.fromBack } : {}),
              ...(tf.backReopened ? { backReopened: true } : {}),
            };
            return j;
          }
          // f may go back up toward the full push once it passes (its own ladder had settled it with the car coming in out of shape).
          tf.done = false; tf.ups = 0; tf.passAt = undefined; tf.failAt = gripTarget; tf.same = 0;
          return j;
        }
        return -1;
      };
      /**
       * Slowing down before f didn't help either: the segments before it back as they were (no slower than does any good).
       * Round 13, O2b: the first time, once more with f starting its own ladder over each time the one before it is slowed
       * (`backReset`), from f as it began; only then given up.
       */
      const giveUpBack = (f: number): boolean => {
        const tf0 = tries[f]!;
        if (!tf0.backReset) {
          let reset = false;
          for (let j = f - 1; j >= Math.max(0, f - backLimit); j--) {
            const t = tries[j]!;
            if (t.backFor !== f || t.backFrom === undefined) continue;
            t.target = t.backFrom; t.lowered = t.target < gripTarget - 1e-9; t.shape = -1; t.from = t.fromBack;
            t.failAt = undefined; t.passAt = undefined; t.ups = 0; t.backFor = undefined; t.backFrom = undefined; t.backLowerings = 0; t.backDone = false;
            reset = true;
          }
          if (reset) {
            tries[f] = { ...initial[f]!, ...(initial[f]!.tried ? { tried: [...initial[f]!.tried!] } : {}), backReset: true, ...(tf0.lineLevel ? { lineLevel: tf0.lineLevel, prior: tf0.prior } : {}),
              ...(tf0.backFor !== undefined ? { backFor: tf0.backFor, backFrom: tf0.backFrom, backLowerings: tf0.backLowerings, backDone: tf0.backDone, fromBack: tf0.fromBack } : {}) };
            return true;
          }
        }
        let changed = false;
        for (let j = f - 1; j >= Math.max(0, f - backLimit); j--) {
          const t = tries[j]!;
          if (t.backFor !== f || t.backFrom === undefined) continue;
          t.target = t.backFrom; t.lowered = t.target < gripTarget - 1e-9; t.shape = -1; t.from = t.fromBack;
          t.failAt = undefined; t.passAt = undefined; t.ups = 4; t.backFor = undefined; t.backFrom = undefined;
          changed = true;
        }
        if (changed) { const tf = tries[f]!; tf.backFailed = true; tf.done = true; }
        return changed;
      };
      /**
       * O5: segment k fails after everything else (its own ladder, slowing the segments before it): failing for how the
       * car holds the line (off it, off course, spinning, sliding, at full lock), it is driven as its ladder left it on a
       * line nearer the road's middle here (more of the room left for the driver's error, a little slower planned), then
       * nearer still. A gentler line is kept only if it cures it: failing on every one, the segment goes back to the
       * test's line. Last, not first: tried first (benchmark +8.5 s), or before the segments before it are slowed
       * (+3.7 s), it cost more than it saved — a lower push, or slowing down before, is the usual cure. (O6: each step
       * once restarted the segment's whole ladder — a turn narrower than the car ran the ladder out of steps mid-way.)
       */
      const gentlerLine = (k: number, fs: Finding[]): boolean => {
        const t = tries[k]!;
        if (!lineBase || t.lineDone) return false;
        if ((t.lineLevel ?? 0) < LINE_SHARES.length - 1 && fs.some((f) => f.severity === 'fail' && LINE_HELPS.has(f.check))) {
          const { prior, ...end } = t;
          tries[k] = { ...end, ...(end.tried ? { tried: [...end.tried] } : {}), done: true, backFailed: true, lineLevel: (t.lineLevel ?? 0) + 1,
            prior: prior ?? { ...end, ...(end.tried ? { tried: [...end.tried] } : {}) } };
          return true;
        }
        t.lineDone = true;
        if (t.prior) { tries[k] = { ...(t.prior as typeof t), lineDone: true, lineTried: t.lineLevel }; return true; }
        return false;
      };
      const raise = (i: number) => { const t = tries[i]!; t.passAt = t.target; t.target = (t.target + t.failAt!) / 2; t.ups = (t.ups ?? 0) + 1; };
      segments = build();
      const ladder = opts.plan.ladder !== false;
      if (!opts.ride) {
        // Steady states only: every failing segment up a rung at once, then plan again.
        for (let iter = 0; ladder && iter <= PLAN_SHAPES.length + 12; iter++) {
          let changed = false;
          segments.forEach((_, i) => { if (slower(i, []) && climb(i)) changed = true; });
          if (!changed) break;
          segments = build();
        }
      } else {
        // Over time, in order along the test: the first segment that fails (and can still climb) goes up a
        // rung, and the ride is driven again only from the first segment whose speeds that changed (braking
        // earlier can reach back into the segments before) up to it — the car's state saved at each
        // segment's start, so what comes before is not driven again — then on from there.
        const n = segments.length;
        // Driving on stops at the first segment that fails and can still climb (no use driving past it).
        const canClimb = (k: number) => (!tries[k]!.done && (tries[k]!.passAt !== undefined || tries[k]!.target > 0.2 + 1e-9))
          || (backLimit > 0 && k > 0 && !tries[k]!.backFailed);
        const stopWhen = ladder ? (k: number, fs: Finding[]) => (slower(k, fs) ? canClimb(k) : canRaise(k)) : undefined;
        let run = ride1(segments, { ...rideOpts, ...(stopWhen ? { stopWhen } : {}) });
        const frameDt = run.frameDt;
        let valid = (run.last ?? n - 1) + 1; // segments whose ride results are up to date: [0, valid)
        /**
         * N8: where in segment k the trouble began over time (m into it): its first Fail the driver slows down for, or a
         * slide / running wide that came before it there. Unknown (all of it) when one of its steady states fails too.
         */
        const troubleAt = (k: number): number | undefined => {
          const rules = rulesOf(k), fs = run.findings[k] ?? [];
          if (slowingFor(rules, steadyFs(k)).length) return undefined;
          const timed = (f: Finding) => f.t !== undefined && Number.isFinite(f.t);
          const fails = fs.filter((f) => timed(f) && f.severity === 'fail' && slowsFor(rules, f.check));
          const end = run.ended?.segment === k ? run.ended.t : Infinity;
          const tFail = Math.min(end, ...fails.map((f) => f.t!));
          if (!Number.isFinite(tFail)) return undefined;
          const t0 = Math.min(tFail, ...fs.filter((f) => timed(f) && f.severity !== 'pass' && f.t! <= tFail && LIFT_HELPS.has(f.check)).map((f) => f.t!));
          const fr = run.frames.find((x) => x.segment === k && x.t >= t0 - 1e-9);
          return fr ? Math.max(0, fr.s) : undefined;
        };
        for (let guard = 0; ladder && guard < 40 * n; guard++) {
          let i = -1;
          const passes = (f: number) => valid > f && !slower(f, run.findings[f] ?? [], run.ended?.segment === f);
          for (let k = 0; k < valid; k++) {
            if (slower(k, run.findings[k] ?? [], run.ended?.segment === k)) {
              if (climb(k, run.findings[k], troubleAt(k))) { i = k; break; }
              // Slowing down here alone didn't cure it: slow down in the segments before it (N7), else put them back.
              if (!tries[k]!.backFailed) {
                if (climbBack(k) >= 0 || giveUpBack(k)) { i = k; break; }
                tries[k]!.backFailed = true; // (nothing before it to slow)
              }
              if (gentlerLine(k, run.findings[k] ?? [])) { i = k; break; }
            } else {
              // N7: passing now that a segment before it was slowed — its own lowering was for the car coming in out of
              // shape: try it halfway back up toward the full push (a raise that fails goes back to this one).
              const t = tries[k]!;
              if (t.backTried && !t.backReopened && t.target < gripTarget - 0.02) { t.backReopened = true; t.done = false; t.failAt = gripTarget; t.ups = 0; t.passAt = undefined; }
              if (canRaise(k, passes)) { raise(k); i = k; break; }
            }
          }
          if (i < 0) {
            // (A run that went off course or spun isn't driven on: the test didn't finish.)
            if (run.ended) break;
            if (valid >= n) {
              // Round 18, S12, S13: driven to the end — again with what the driver felt (the tires' grip at their
              // temperature, the wind), from the first segment that plans differently, at most LEARN_DRIVES times.
              if (learned >= LEARN_DRIVES || !learn(run)) break;
              learned++;
              const before = segments;
              segments = build();
              const from = segments.findIndex((sg, k) => planKey(k, sg) !== planKey(k, before[k]!));
              if (from < 0) break;
              const cp = from > 0 ? run.checkpoints?.[from] : undefined;
              run = cp ? joinRide(run, ride1(segments, { ...rideOpts, resume: cp, frameDt, stopWhen }), from) : ride1(segments, { ...rideOpts, frameDt, stopWhen });
              valid = (run.last ?? n - 1) + 1;
              continue;
            }
            const cp = run.checkpoints?.[valid];
            run = cp ? joinRide(run, ride1(segments, { ...rideOpts, resume: cp, frameDt, stopWhen }), valid) : ride1(segments, { ...rideOpts, frameDt, stopWhen });
            valid = (run.last ?? n - 1) + 1;
            continue;
          }
          const before = segments;
          segments = build();
          let from = segments.findIndex((sg, k) => planKey(k, sg) !== planKey(k, before[k]!));
          if (from < 0) continue; // the same speeds (the ladder moves on next time)
          from = Math.min(from, i);
          const cp = from > 0 ? run.checkpoints?.[from] : undefined;
          const part = ride1(segments, { ...rideOpts, frameDt, stopAfter: i, ...(cp ? { resume: cp } : {}) });
          run = cp ? joinRide(run, part, from) : part;
          valid = i + 1;
        }
        if (valid < n && !run.ended) run = ride1(segments, { ...rideOpts, frameDt }); // the ladder's guard ran out mid-way
        /**
         * Round 13, O7: the ladder judges the driven time. The ladder above settles each segment by what passes, on its
         * planned time; driven, a segment can pass and still lose time (the driver slowing to stay on the line, lifting,
         * a caught slide — O6) or be held at its own set speeds (grip only) where a lower push at its grip is quicker.
         * The ones losing most are tried a little slower where the speed first fell short of the plan (N8's stretch:
         * the push 5 % lower from there; held at its set speeds, at its grip 15 % lower) and the run driven on from that
         * segment's start (its exit speed carries into the ones after): kept if the run is quicker in all, as finished
         * and with no segment failing that passed, else undone; a kept one is tried a step lower again.
         */
        if (ladder && opts.driverSpeed && !run.ended && run.times && valid >= n) {
          const driven = (r: RideRun) => (r.times ?? []).reduce<number>((a, x) => a + (x ?? Infinity), 0);
          // (Round 13, O11: any Fail, not only one the driver slows down for — a crest's bottoming, newly failing in the
          // user's *Balanced*, was kept for 0.1 s.)
          const failing = (r: RideRun) => segments.map((_, k) => slower(k, r.findings[k] ?? []) || (r.findings[k] ?? []).some((f) => f.severity === 'fail'));
          let budget = O7_DRIVES;
          const tried = new Set<number>();
          while (budget > 0) {
            // The candidates, the most time to win first: lost as driven, or (held at its set speeds) its plan at grip quicker.
            let pick = -1, most = O7_LOST;
            for (let k = 0; k < n; k++) {
              const sg = segments[k]!, t = tries[k]!, dt = run.times?.[k];
              // (Not one that keeps its speed for a break or the driver hurt: that is found at the push, not eased — M4c3.)
              if (tried.has(k) || !sg.plan || dt === undefined || slower(k, run.findings[k] ?? []) || holdingFor(rulesOf(k), run.findings[k] ?? []).length) continue;
              // (L6: only where the driver had to do something for the car — lift, catch a slide — or held the set speeds: of the
              // benchmark's tries elsewhere, following a little behind the plan, 3 of 64 gained, 0.15 s in all.)
              const h = run.how?.[k];
              if (!t.capped && h && !(h.lifted > 0 || h.slide > 0)) continue;
              const lost = t.capped ? Math.max(O7_LOST + 1e-6, dt - planDuration(sg.plan) + O7_LOST) : dt - planDuration(sg.plan);
              if (lost > most) { most = lost; pick = k; }
            }
            if (pick < 0) break;
            tried.add(pick);
            const k = pick, sg = segments[k]!;
            // Where the speed first fell short of the plan (0.5 m/s), as N8 eases off from a little before it.
            const short = run.frames.find((f) => f.segment === k && f.speed < planAt(sg.plan!, f.s).v - 0.5);
            for (let step = 0; step < 3 && budget > 0; step++) {
              const t = tries[k]!, keep = { ...t, ...(t.tried ? { tried: [...t.tried] } : {}) };
              const was = failing(run);
              if (t.capped) { t.capped = false; t.shape = -1; t.target = Math.max(0.2, gripTarget * 0.85); t.from = 0; }
              else {
                const at = short ? Math.max(0, short.s) : 0;
                t.from = Math.min(t.from ?? Infinity, stretchFrom(k, at));
                if (!(t.from > 0)) t.from = 0;
                t.target = Math.max(0.2, t.target * 0.95);
              }
              t.lowered = t.target < gripTarget - 1e-9;
              const before = segments;
              segments = build();
              const from = Math.min(k, ...segments.map((g, j) => (planKey(j, g) !== planKey(j, before[j]!) ? j : n)));
              if (from >= n) { tries[k] = keep; segments = before; break; }
              budget--;
              const cp = from > 0 ? run.checkpoints?.[from] : undefined;
              // (Stopped at the first segment that fails and passed before: it isn't kept anyway.)
              let change = 0, decided = false;
              const stopTry = (j: number, fs: Finding[], how?: SegmentDrive) => {
                if (slower(j, fs) && !was[j]) return true;
                const old = run.how?.[j];
                if (!how || !old) return false;
                change += how.time - old.time;
                decided = j >= k && (change > O7_BEHIND || (change > -O7_GAIN && asItWas(how, old)));
                return decided;
              };
              const part = ride1(segments, { ...rideOpts, frameDt, ...(cp ? { resume: cp } : {}), stopWhen: stopTry });
              if (decided) { tries[k] = keep; segments = before; break; }
              const next = cp ? joinRide(run, part, from) : part;
              const now = failing(next);
              if (!next.ended && now.every((f, j) => !f || was[j]) && driven(next) < driven(run) - O7_GAIN) { run = next; t.o7 = true; continue; }
              tries[k] = keep; segments = before;
              break;
            }
          }
        }
        planRide = run;
      }
    }
  }
  segments.forEach((seg, i) => {
    const checks = seg.checks ?? PROFILES.default.checks;
    const rs = opts.plan && seg.plan ? steadyOf(i, seg) : segmentStates(seg, i, 1, dimsOf(p, asm)).map((st) => {
      const r = evalState(p, asm, st, checks, guess, seg);
      if (r.pose) guess = r.pose;
      return r;
    });
    const brakeTemp = fadeOf(rs, seg, checks);
    brakeUseOf(rs, brakeTemp, checks);
    states.push(...rs);
    const findings = dedupe(rs.flatMap((r) => r.findings));
    const severity = worstSeverity(findings);
    const res: SegmentResult = {
      index: i, severity, passed: severity !== 'fail', findings,
      maxUtilization: Math.max(...rs.map((r) => r.grip?.maxUtilization ?? Infinity)),
      impossible: findings.some((f) => f.check === 'beyondGrip'),
      // The sample needing the most steering.
      steer: rs.reduce<SteerNeed | null>((a, x) => (x.steer && (!a || Math.abs(x.steer.wheelAngle) > Math.abs(a.wheelAngle)) ? x.steer : a), null),
      ...(brakeTemp ? { brakeTemp } : {}),
      // (S9: a drift turn's steady drift, in words.)
      ...(seg.drift ? { drift: driftText(seg.drift) } : {}),
    };
    if (!opts.plan && !res.passed && (opts.onFail === 'lift' || opts.speedLimits)) {
      res.speedLimit = speedLimitOf(p, asm, seg, i, checks);
      if (opts.onFail === 'lift' && res.speedLimit > 0) {
        res.lifted = segmentStates(seg, i, res.speedLimit, dimsOf(p, asm)).map((st) => evalState(p, asm, st, checks, undefined, seg));
        // The driver lifts: the segment is judged at the speed it is driven at.
        res.findings = dedupe(res.lifted.flatMap((r) => r.findings));
        res.severity = worstSeverity(res.findings);
        res.passed = res.severity !== 'fail';
      }
    }
    segs.push(res);
  });
  let ride: TestRun['ride'];
  let rideOutside: string[] | undefined;
  // With the pedal driver: how long each segment took as driven (the test's time is that, not the plan's).
  let drivenTimes: (number | undefined)[] | undefined;
  let ended: RideEnd | undefined;
  if (opts.ride) {
    // Driver lifts: over time the segments are driven at the speed scale that passed the steady check, and a
    // segment still failing over time (running wide, sliding, spinning, lifting a wheel) is driven 12 % slower
    // again, up to six times.
    const lift = !opts.plan && opts.onFail === 'lift';
    const scale = segs.map((sr) => (lift && sr.lifted && sr.speedLimit && sr.speedLimit > 0 ? sr.speedLimit : 1));
    const driven = () => segments.map((sg, i) => (scale[i]! < 1 ? { ...sg, v0: sg.v0 * scale[i]!, v1: sg.v1 * scale[i]! } : sg));
    let rr = planRide ?? ride1(driven(), rideOpts);
    if (lift) {
      for (let k = 0; k < 6; k++) {
        const bad = rr.findings.map((fs, i) => {
          const rules = segments[i]?.checks ?? PROFILES.default.checks;
          return slowingFor(rules, fs).some((c) => LIFT_HELPS.has(c)) && (rr.ended?.segment === i || !holdingFor(rules, fs).length);
        });
        let changed = false;
        bad.forEach((b, i) => { if (b && scale[i]! > 0.3) { scale[i] = scale[i]! * 0.88; changed = true; } });
        if (!changed) break;
        rr = ride1(driven(), rideOpts);
      }
      scale.forEach((sc, i) => { if (sc < 1 && segs[i]) { segs[i]!.drivenScale = sc; segs[i]!.speedLimit = Math.min(segs[i]!.speedLimit ?? 1, sc); } });
    }
    ride = { frames: withBrakeTemps(p, rr.frames), metrics: rr.metrics, ...(rr.error ? { error: rr.error } : {}) };
    rideOutside = rr.aeroOutside;
    if (opts.handling && opts.driverSpeed && !rr.error) drivenTimes = rr.times;
    // Round 5: what the driver did with both pedals (or the handbrake) by the driving style.
    rr.technique?.forEach((t, i) => { if (t && segs[i]) segs[i]!.technique = t; });
    rr.tireTemps?.forEach((t, i) => { if (t && segs[i]) segs[i]!.tireTemp = t; });
    if (rr.ended) {
      ended = rr.ended;
      segs.forEach((sr, i) => { if (i > rr.ended!.segment) sr.notReached = true; });
    }
    segs.forEach((sr, i) => {
      // Add what only shows over time (the steady samples already report the rest).
      const steadyKeys = new Set(sr.findings.map((f) => `${f.check}|${(f.corners ?? []).join(',')}`));
      const extra = (rr.findings[i] ?? []).filter((f) => !steadyKeys.has(`${f.check}|${(f.corners ?? []).join(',')}`));
      if (!extra.length) return;
      sr.findings = dedupe([...sr.findings, ...extra]);
      const sev = worstSeverity(sr.findings);
      if (sr.passed && sev === 'fail') sr.rideFail = true;
      sr.severity = sev;
      sr.passed = sev !== 'fail';
    });
  }
  // Shimmy: the wheels kicked at the test's fastest speeds (new and worn parts); reported on the fastest segment.
  let shimmy: TestRun['shimmy'];
  if (p.shimmy?.check && segments.length) {
    const fastest = segments.reduce((bi, sg, i) => (topSpeed(sg) > topSpeed(segments[bi]!) ? i : bi), 0);
    const top = topSpeed(segments[fastest]!);
    for (const k of [1, 0.8, 0.6]) {
      const u = top * k;
      if (u < 3) continue;
      const kk = shimmyKicks(p, u, geometries);
      if (!kk) break;
      if (kk.fresh.shimmies || kk.worn.shimmies) {
        shimmy = { speed: u, worn: kk.worn.shimmies, fresh: kk.fresh.shimmies };
        const checks = segments[fastest]!.checks ?? PROFILES.default.checks;
        const sev = (checks.shimmy ?? PROFILES.default.checks.shimmy)?.severity ?? 'fail';
        if (sev !== 'pass') {
          const sr = segs[fastest]!;
          sr.findings = dedupe([...sr.findings, { check: 'shimmy', severity: sev, text: `Shimmy: knocked at ${(u * 3.6).toFixed(0)} km/h the front wheels keep wobbling ${kk.fresh.shimmies ? 'even with new parts' : 'with worn parts (free play, softer steering, weaker damper)'}` }]);
          sr.severity = worstSeverity(sr.findings);
          sr.passed = sr.severity !== 'fail';
        }
        break;
      }
    }
  }
  // Speeds as maximums: how each segment was taken, and a finding where the grip target had to come down.
  let time: number | undefined;
  let plannedTime = 0;
  if (opts.plan && segments.every((sg) => sg.plan)) {
    time = 0;
    const pct = (x: number) => `${Math.round(x * 100)} %`;
    segs.forEach((sr, i) => {
      const sg = segments[i]!, t = tryOf(i);
      sr.plan = sg.plan; sr.approach = t.shape; sr.gripTarget = t.target;
      if (tries[i]?.capped) sr.capped = true;
      if (tries[i]?.o7) sr.drivenQuicker = true;
      if (tries[i]?.wider) sr.wider = true;
      if (tries[i]?.crest) sr.crestKeep = CREST_KEEPS[Math.min(tries[i]!.crest!, CREST_KEEPS.length) - 1];
      if (tries[i]?.corner !== undefined && tries[i]!.corner! < 1 - 1e-9) sr.cornerSpeed = tries[i]!.corner;
      if (lineBase) { sr.lineVariant = variant; if (tries[i]?.lineLevel && !sr.notReached) sr.lineLevel = tries[i]!.lineLevel; /* (one not reached: a gentler line still on trial) */ if (tries[i]?.lineTried && sr.severity === 'fail') sr.lineTried = tries[i]!.lineTried; }
      // N8: the way and push apply from partway in (when they aren't the plan's own at the full push).
      const from = tries[i]?.from ?? 0;
      const eased = t.target < gripTarget - 1e-9 || t.shape !== 'plan';
      if (eased && from > 0.5 && from < sg.distance - 0.5) sr.pushFrom = from;
      const stretch = sr.pushFrom ? ` over its last ${Math.round(sg.distance - sr.pushFrom)} m (from ${Math.round(sr.pushFrom)} m in)` : '';
      // The time it took as driven (the pedal driver, within the tires and the powertrain as they are each
      // moment), else the plan's; the plan's is kept beside it.
      sr.plannedTime = planDuration(sg.plan!);
      const driven = drivenTimes?.[i];
      sr.time = driven !== undefined && Number.isFinite(driven) && driven > 0 ? driven : sr.plannedTime;
      if (driven !== undefined) sr.driven = true;
      time! += sr.time;
      plannedTime += sr.plannedTime;
      // (The grip target is shown as the driver's push: how much of the tires' grip the driver plans to use.)
      const lowest = tries[i]?.lowest;
      // N7: the segments before it slowed down for it (and it passes): say so instead of how low it was tried alone.
      const helpers = tries.map((x, k) => (x.backFor === i && x.backFrom !== undefined && x.target < x.backFrom - 1e-9 ? k : -1)).filter((k) => k >= 0);
      const tried = helpers.length && sr.passed
        ? `; with ${helpers.map((k) => (segments[k]?.name ? `“${segments[k]!.name}”` : `segment ${k + 1}`)).join(' and ')} before it slowed down too (slowing down here alone didn't cure it)`
        : lowest !== undefined && lowest < t.target - 1e-9 ? `; slowing down more didn't help (tried down to ${pct(lowest)})` : '';
      const checks = sg.checks ?? PROFILES.default.checks;
      const sev = (checks.gripTarget ?? PROFILES.default.checks.gripTarget)?.severity ?? 'warn';
      let text = '';
      const bf = tries[i]?.backFor;
      const segName = (k: number) => `${segments[k]?.name ? `“${segments[k]!.name}”` : `segment ${k + 1}`}`;
      if (bf !== undefined && t.target < gripTarget - 1e-9) {
        // N7: slowed down here for a later segment that slowing down alone didn't cure.
        text = `Slowed down here for ${segName(bf)}: the driver's push lowered to ${pct(t.target)} of the grip (from ${pct(tries[i]!.backFrom ?? gripTarget)})${stretch} so the car goes into it in shape — slowing down in ${segName(bf)} alone didn't cure it`;
      } else if (t.target < gripTarget - 1e-9) {
        const still = !sr.passed ? `; even at ${pct(t.target)} it still fails there` : '';
        // (N8: the ways are tried quickest first, so a lower push can come before the slower ways: say which were tried.)
        const ways = (tries[i]?.tried ?? []).map((k) => SHAPE_LABEL[PLAN_SHAPES[k]!]);
        const also = sg.v0 < LAUNCH_SPEED ? ' (from a standstill only its own plan applies)' : ways.length ? ` (also tried: ${ways.join('; ')})` : ' (a lower push planned quicker than the other ways)';
        text = `Had to lower the driver's push to ${pct(t.target)} of the grip (from ${pct(gripTarget)})${stretch}: at ${pct(gripTarget)} it failed over time${also}${still}${tried}`;
      } else if (tried && !sr.passed) text = `Slowing down doesn't cure it: it fails with the driver pushing to ${pct(t.target)} of the grip${tried}`;
      const bt = tries[i]?.backTried;
      if (tries[i]?.backFailed && bt && !sr.passed) text = `${text ? `${text}; ` : ''}slowing down in the ${bt === 1 ? 'segment' : `${bt} segments`} before it didn't help either`;
      // Kept at its speed by a break or the driver hurt (found, not avoided), where it fails what the driver slows for.
      const by = opts.plan?.ladder !== false && ended?.segment !== i ? holdingFor(checks, sr.findings) : [];
      const why = by.length ? [...new Set(slowingFor(checks, sr.findings))] : [];
      if (why.length) {
        const names = (ids: CheckId[]) => ids.map((x) => CHECK_META[x].label).join(', ');
        text = `${text ? `${text}. ` : ''}The driver kept the speed here (pushing to ${pct(t.target)} of the grip): ${names(by)} failed, and the driver doesn't slow down to avoid that (its Slows tick), so it fails ${names(why)} too`;
      }
      if (text && sev !== 'pass') {
        sr.findings = dedupe([...sr.findings, { check: 'gripTarget', severity: sev, text }]);
        sr.severity = worstSeverity(sr.findings);
        sr.passed = sr.severity !== 'fail';
      }
    });
  }
  // What it asks of the powertrain (and what the tires alone would want).
  let power: PowerUse | undefined;
  if (time !== undefined && planCar) {
    // (W6: with several motors, the push they give together — no one motor's rpm or torque.)
    const use = powerUse(segments.map((sg) => sg.plan!), segments, planCar, segs.map((sr) => sr.gripTarget ?? gripTarget), drivenRadius(p, asm), p.motors?.length ? undefined : p.powertrain);
    use.segments.forEach((u, i) => { segs[i]!.power = u; });
    power = use.total;
  }
  // Run = Play (round 10, L3): the frames the playback shows, driven as this run judged the test.
  let frames: PlaybackFrame[] | undefined;
  if (opts.frames && !opts.ride) {
    const driven = segments.map((sg, i) => {
      const sr = segs[i];
      if (sr?.plan) return { ...sg, plan: sr.plan };
      const k = opts.onFail === 'lift' ? sr?.drivenScale ?? (sr?.lifted && sr.speedLimit && sr.speedLimit > 0 ? sr.speedLimit : 1) : 1;
      return k < 1 ? { ...sg, v0: sg.v0 * k, v1: sg.v1 * k } : sg;
    });
    frames = playbackFrames(p, geometries, driven);
  }
  const severity = worstSeverity(segs.flatMap((s) => s.findings));
  const out: TestRun = {
    ...(power ? { power } : {}), ...(frames ? { frames } : {}),
    severity, passed: severity !== 'fail', states, segments: segs, ...(ride ? { ride } : {}), ...(brakeUse ? { brakeUse } : {}), ...(shimmy ? { shimmy } : {}),
    ...(time !== undefined ? { time, plannedTime, driven: segs.some((s) => s.driven), distance: segments.reduce((a, sg) => a + sg.distance, 0) } : {}),
    ...(ended ? { ended } : {}),
  };
  // The aero table's edges, where the steady states or the ride went past them.
  const aeroOutside = new Set<string>(ride ? rideOutside ?? [] : []);
  for (const s of states) for (const k of rawResults.get(s)?.aero?.outside ?? []) aeroOutside.add(k);
  if (aeroOutside.size) out.aeroOutside = AERO_ORDER.filter((k) => aeroOutside.has(k));
  if (firstPlanned !== undefined) variantPlanned.set(out, firstPlanned);
  return out;
}

/**
 * Rotor temperatures for frames that don't carry them (the ride over time): the braking force from each
 * frame's deceleration and grade, m·g·(−a_x − sin grade), split by the brake bias (no drag), integrated
 * frame to frame. Frames are returned unchanged when fade isn't modeled.
 */
export function withBrakeTemps(p: VehicleProblem, frames: PlaybackFrame[]): PlaybackFrame[] {
  const th = p.brakeLimit ? p.brakeThermal : undefined;
  if (!th || !frames.length || frames.every((f) => f.brakeTemp)) return frames;
  let temp: AxleTemps = { front: th.start, rear: th.start };
  return frames.map((f, i) => {
    const out = { ...f, brakeTemp: temp };
    const dt = i + 1 < frames.length ? Math.max(0, frames[i + 1]!.t - f.t) : 0;
    const F = Math.max(0, p.mass * G * (-f.ax - Math.sin(f.grade)));
    // (Round 24, W9: at this braking's force.)
    const bias = Math.min(1, Math.max(0, biasAt(p.brakeBias ?? 0.6, p.brakeBiasCurve, F)));
    temp = brakeStep(th, temp, { front: F * bias, rear: F * (1 - bias) }, f.speed, dt);
    return out;
  });
}

/** Wheelbase and half track of the assembled car, mm. */
export const dimsOf = (p: VehicleProblem, asm: AssembledVehicle): CarDims => ({
  wheelbase: p.wheelbase, halfTrack: (Math.abs(asm.chars.FL.contactPoint.x) + Math.abs(asm.chars.RL.contactPoint.x)) / 2,
});

export interface PlaybackFrame {
  t: number;
  segment: number;
  /** Distance along the segment, m. */
  s: number;
  speed: number;
  ay: number;
  ax: number;
  grade: number;
  bank: number;
  groundOffset: Partial<Record<CornerId, number>>;
  /** Position on the test track, top view (m) and height (m); heading, rad. */
  pos: { x: number; y: number; z: number };
  heading: number;
  /** Rack travel for the turn, mm (left corner's rack, clamped to the limit). */
  rack: number;
  severity: Severity;
  utilization: Record<CornerId, number>;
  /** Each tire's load (N) in a state-to-state frame (round 10, L2: tire colours by load); over time it's ride.tireLoad. */
  tireLoad?: Record<CornerId, number>;
  findings: string[];
  /** Brake fade modeled: rotor temperatures at this moment, °C. */
  brakeTemp?: AxleTemps;
  /** Round 18, S8: each tire's temperatures and pressure at this moment (over time). */
  tireTemp?: TireTemps;
  /** Round 10, L5: each wheel's angle (rad, + rolling forward), added up from the run's start: its own speed, so a locked one stops and a spinning one turns faster. */
  wheelRotation?: Record<CornerId, number>;
  /** Ride over time (Phase B): the body pose, each travel (mm) and tire load (N) at this moment. */
  ride?: {
    pose: ChassisPose; travel: Record<CornerId, number>; tireLoad: Record<CornerId, number>;
    /** In the air (round 6): how far the pose's heave (mm) is the flight's height over the road, not the suspension's. */
    lift?: number;
  };
  /** Round 11, M3e2 (the world model): the body origin's world position (m; x, y level, z up) and orientation (unit quaternion w, x, y, z: the vehicle frame to the world). */
  world?: {
    p: [number, number, number]; o: [number, number, number, number];
    /** M3f: towing, the trailer: its hitch ball's world position (m), its orientation (unit quaternion w, x, y, z: its frame — x left, y up, z forward, from the ball — to the world) and its shape (m). */
    trailer?: { hitch: [number, number, number]; o: [number, number, number, number]; size: TrailerSize };
  };
  /** Handling (Phase C): distance off the path (m, + left), sideslip (deg), yaw rate (rad/s), mean steer angle (deg), at full lock. */
  handling?: { pathError: number; sideslip: number; yawRate: number; steer: number; atLock: boolean; path: { x: number; y: number }; trailer?: { articulation: number; sway: number } };
}

/**
 * The car driven through the test at constant acceleration per segment, solved every 1/hz s (fewer
 * frames for long tests). Each frame is a steady state (Phase A): no transients yet.
 */
export function playbackFrames(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], hz = 10, maxFrames = 600,
): PlaybackFrame[] {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return [];
  const dims = dimsOf(p, asm);
  const durations = segments.map((sg) => {
    const v = (sg.v0 + sg.v1) / 2;
    return v > 0 ? sg.distance / v : 0;
  });
  const total = durations.reduce((a, b) => a + b, 0);
  const dt = Math.max(1 / hz, total / maxFrames);
  const frames: PlaybackFrame[] = [];
  let x = 0, y = 0, z = 0, heading = 0, t0 = 0;
  let guess: ChassisPose | undefined;
  const th = p.brakeLimit ? p.brakeThermal : undefined;
  let temp: AxleTemps | null = th ? { front: th.start, rear: th.start } : null;
  // Round 10, L5: the wheels' angles, each wheel turning by its own speed from frame to frame.
  const spin = new WheelSpin(segments[0]?.v0 ?? 0);
  const push = powertrainForce(p, asm);
  const radius = Object.fromEntries(CORNER_IDS.map((id) => [id, (asm.chars[id].wheelCenter.y - asm.chars[id].contactPoint.y) / 1000])) as Record<CornerId, number>;
  let lastT = 0;
  segments.forEach((sg, i) => {
    const T = durations[i]!;
    if (!(T > 0)) return;
    const a = (sg.v1 - sg.v0) / T; // m/s², constant over the segment
    const checks = sg.checks ?? PROFILES.default.checks;
    let lastS = 0;
    for (let tt = 0; tt < T - 1e-9; tt += dt) {
      const sAlong = sg.v0 * tt + 0.5 * a * tt * tt;
      const v = sg.v0 + a * tt;
      // Advance the track position.
      const ds = sAlong - lastS;
      lastS = sAlong;
      const curv = sg.path === 'straight' ? 0 : (sg.path === 'left' ? 1 : -1) / Math.max(sg.radius, 0.1);
      heading += curv * ds;
      x += ds * Math.cos(heading);
      y += ds * Math.sin(heading);
      z += ds * Math.sin(gradeAlong(sg, sAlong));
      const ay = segmentLatG(sg, v);
      const ax = sg.longG !== null && sg.longG !== undefined && Number.isFinite(sg.longG) ? sg.longG : a / G;
      const wh = sg.road ? wheelHeights(sg.road, sAlong, dims.wheelbase / 1000, dims.halfTrack / 1000) : { FL: 0, FR: 0, RL: 0, RR: 0 };
      const ground: Partial<Record<CornerId, number>> = {};
      for (const id of CORNER_IDS) { const h = (sg.bumps?.[id] ?? 0) + wh[id]; if (Math.abs(h) > 1e-6) ground[id] = h; }
      const st: RoadState = { name: `${i + 1}@${sAlong.toFixed(1)}m`, segment: i, speed: v, ay, ax, at: sAlong, ...roadEffective(ay, ax, gradeAlong(sg, sAlong), sg.bank, (v * v * vertCurvature(sg, sAlong)) / G), groundOffset: ground, grade: gradeAlong(sg, sAlong), bank: sg.bank };
      const r = evalState(p, asm, st, checks, guess, sg);
      if (r.pose) guess = r.pose;
      let brakeTemp: AxleTemps | undefined;
      if (th && temp && p.brakeLimit) {
        const c = r.corners;
        const force = c ? { front: -(c.FL.brakeForce + c.FR.brakeForce), rear: -(c.RL.brakeForce + c.RR.brakeForce) } : { front: 0, rear: 0 };
        const extra = fadeFindings(rawResults.get(r) ?? null, { temp, factor: padFactors(th, temp) }, p.brakeLimit, checks);
        if (extra.length) { r.findings = [...r.findings, ...extra]; r.severity = worstSeverity(r.findings); }
        brakeTemp = temp;
        temp = brakeStep(th, temp, force, v, Math.min(dt, T - tt));
      }
      if (r.corners && r.grip) {
        const gs = wheelGroundSpeeds(v, v * curv, dims.halfTrack / 1000);
        const c = r.corners;
        spin.step(t0 + tt - lastT, Object.fromEntries(CORNER_IDS.map((id) => [id, {
          ground: gs[id], radius: radius[id], grip: r.grip!.corners[id], load: c[id].tireLoad, brake: c[id].brakeForce,
        }])) as unknown as Parameters<WheelSpin['step']>[1], push);
      } else spin.step(t0 + tt - lastT, Object.fromEntries(CORNER_IDS.map((id) => [id, { ground: v, radius: radius[id], load: 1e3, brake: 0 }])) as unknown as Parameters<WheelSpin['step']>[1]);
      lastT = t0 + tt;
      frames.push({
        t: t0 + tt, segment: i, s: sAlong, speed: v, ay, ax, grade: gradeAlong(sg, sAlong), bank: sg.bank, groundOffset: ground,
        pos: { x, y, z }, heading, rack: r.steer?.rackUsed ?? 0, severity: r.severity,
        utilization: Object.fromEntries(CORNER_IDS.map((id) => [id, r.grip?.corners[id].utilization ?? NaN])) as Record<CornerId, number>,
        ...(r.corners ? { tireLoad: Object.fromEntries(CORNER_IDS.map((id) => [id, r.corners![id].tireLoad])) as Record<CornerId, number> } : {}),
        findings: r.findings.filter((f) => f.severity !== 'pass').map((f) => f.text),
        ...(brakeTemp ? { brakeTemp } : {}),
        wheelRotation: spin.snapshot(),
      });
    }
    t0 += T;
  });
  return frames;
}
