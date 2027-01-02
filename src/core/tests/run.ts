/**
 * Run a test (a chain of segments) on the whole car: every segment's speed samples are solved as steady
 * states and classified by the segment's checks (Pass / Warning / Fail, see checks.ts). Failing segments
 * get their speed limit (the fastest speed scale with no Fail), and with "driver lifts" the segment is
 * re-run at that speed. The run is the engine's: sim/src/test_run.rs, ladder.rs.
 */
import { call, engine, engineAsking, Kept } from '../../sim/engine';
import type { VehicleProblem, AssembledVehicle } from '../optimize/vehicle';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import type { CornerId, ChassisPose, CornerStatus, GripSummary, VehicleResult } from '../vehicle/vehicle';
import type { RoadState, SegmentSpec } from './segments';
import type { PlanCar, PlanShape, SegmentPlan } from './plan';
import type { SteerNeed } from './steer';
import type { RideMeasures } from './ride';
import type { TrailerSize } from './world';
import type { CheckProfile, Finding, Severity } from './checks';
import type { AxleTemps } from '../vehicle/brakeThermal';
import type { TireTemps } from '../tire/thermal';
import type { PowerUse } from './powerUse';
import type { DriftPlan } from './driftSteady';
import type { LineOptions } from './line';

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
    /** Round 47, B9: every way driven — each line variant, and O11 off too when the best went wider — and the best drive kept. */
    compare?: boolean;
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

/** Front − rear mean slip angle (rad, + = understeer) of a solved state; 0 without grip data. */
export const slipDifference: (r: VehicleResult | null | undefined) => number = engine('slipDifference');

/** The planner's cars the engine keeps, by the page's own. */
const planCars = new WeakMap<PlanCar, Kept>();
/** A car planCarOf gave, as the engine keeps it. */
export function planCarKept(car: PlanCar): Kept {
  const k = planCars.get(car);
  if (!k) throw new Error("This planner's car is not one planCarOf gave.");
  return k;
}
/**
 * Speeds as maximums: the car's limits for the planner — braking / driving from its static grip (each axle's
 * peak force over its load, at rest on the level), cornering from turns of the test's radii at the push the
 * driver plans to (`target`).
 */
export function planCarOf(p: VehicleProblem, asm: AssembledVehicle, target = 0.95, radii: number[] = []): PlanCar | null {
  const make = () => call<{ data: PlanCar; drive: boolean; driveAxles: boolean; id: number } | null>('planCarOf', [p, asm, target, radii]);
  const m = make();
  if (!m) return null;
  const k = new Kept(m.id, () => make()!.id);
  const car: PlanCar = Object.fromEntries(Object.entries(m.data).filter(([, v]) => v !== null)) as unknown as PlanCar;
  if (m.drive) car.drive = (v) => call('planCarDrive', [k, v]);
  if (m.driveAxles) car.driveAxles = (v) => call('planCarAxles', [k, v]);
  planCars.set(car, k);
  return car;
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
export const drivenRadius: (p: VehicleProblem, asm: AssembledVehicle) => number = engine('drivenRadius');

/**
 * The powertrain's push at speed v (m/s), N — null without a powertrain or powered wheels. Round 24, W6: with several
 * motors, all of theirs together (null when one of them has no powertrain: the tires alone limit it).
 */
export function powertrainForce(p: VehicleProblem, asm: AssembledVehicle): ((v: number) => number) | null {
  const at = (v: number) => call<number | null>('powertrainForceAt', [p, asm, v]);
  return at(0) === null ? null : (v) => at(v)!;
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
export const driveUnitsOf = (p: VehicleProblem, asm: AssembledVehicle): DriveUnit[] =>
  call<(Pick<DriveUnit, 'corners'> & { top: number | null; centerDiff: DriveUnit['centerDiff'] | null; limited: boolean })[]>('driveUnitsOf', [p, asm]).map((u, i) => ({
    corners: u.corners, force: u.limited ? (v) => call('driveUnitForce', [p, asm, i, v]) : null, ...(u.top !== null ? { top: u.top } : {}), ...(u.centerDiff ? { centerDiff: u.centerDiff } : {}),
  }));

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
export const LINE_SHARES = [0.35, 0.65, 0.8, 0.95];
const plain = engine<typeof runTest>('runTest');
const watched = engineAsking<(p: VehicleProblem, geometries: Parameters<typeof runTest>[1], segments: TestSegmentSpec[], opts: TestRunOptions, on: NonNullable<TestRunOptions['onFrame']>) => TestRun>('runTestWatched');
/**
 * A test run here and now. Round 13, O5: a variant of the line other than the least curvature, picked by its planned time,
 * that drove over 1.04 of its plan (the ladder had to slow it) — the least curvature driven too, the better kept
 * (finished, then the severity, then the time).
 */
export function runTest(p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], opts: TestRunOptions): TestRun {
  const { onFrame, ...o } = opts;
  return onFrame ? watched(p, geometries, segments, o, onFrame) : plain(p, geometries, segments, o);
}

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
  /** Round 38: the input each Switch that works by itself is on (in `VehicleProblem.switches`' order); with one between steerings, each corner's rack, as the first rack's travel. */
  switches?: number[]; racks?: Record<CornerId, number>;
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
export const playbackFrames: (p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], hz?: number, maxFrames?: number) => PlaybackFrame[] = engine('playbackFrames');
