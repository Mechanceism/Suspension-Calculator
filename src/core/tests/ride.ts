/**
 * Ride over time (Phase B): the run's options and result (`RideOptions`, `RideRun`, the checkpoints, the ride measures), and
 * what it is judged by, one by one: the course limits (off course, spun), the spells over the limit, the parts and the
 * driver, the notes. The run itself is `rideWorld` (rideWorld.ts; docs/MATH.md § Tests, Phase B). All of it is the
 * engine's (sim/src/ride.rs).
 */
import { call, engine, keepIn, Kept, sentAs } from '../../sim/engine';
import type { VehicleProblem } from '../optimize/vehicle';
import type { CornerId, VehicleResult } from '../vehicle/vehicle';
import type { TireTemps } from '../tire/thermal';
import type { Finding, CheckProfile, CheckSetting } from './checks';
import type { Axis } from './injury';
import type { DriverSpec } from './handling';
import type { PlaybackFrame, TestSegmentSpec } from './run';
import type { PlannedLine } from './line';
import type { DrivePoint } from './driveUse';
import type { PartUse } from './partUse';

export interface RideOptions {
  /** Time step, s (default 2 ms). */
  dt?: number;
  /** Frames per second recorded (default 25). */
  hz?: number;
  /** Most frames recorded (longer tests record less often). */
  maxFrames?: number;
  /** How often the pass rules are checked, s (default 0.01). */
  checkEvery?: number;
  /**
   * A grip problem (sliding, under / oversteer, ABS, wheelspin, near the limit) counts only when it lasts
   * this long, s (default 0.1): a tire overloaded for a few milliseconds as a bump unloads it doesn't
   * make the car slide. Wheel lift, bump-stop contact and bottoming count at once.
   */
  gripTime?: number;
  /** A driver steers the car along the path; tire side forces from slip angles (Phase C). */
  handling?: boolean;
  /**
   * With handling: the driver also works the throttle and brakes. The segments' speeds become targets; the
   * driver accelerates / brakes toward them within what the tires can give with the cornering they do,
   * and lifts when the car runs wide of the line. The car's speed and distance are then states.
   */
  driverSpeed?: boolean;
  driver?: DriverSpec;
  /**
   * Resume from the car's state saved at the start of a segment (`RideRun.checkpoints`), the segments before
   * it the same as when it was saved: only that segment on is driven (frames and findings from it on).
   */
  resume?: RideCheckpoint;
  /** Stop after this segment (index): a ladder judging one segment needn't drive the rest. */
  stopAfter?: number;
  /** Stop after the first segment this says yes to (given its findings over time): a ladder fixing segments in order. */
  stopWhen?: (segment: number, findings: Finding[], how?: SegmentDrive) => boolean;
  /** Time between recorded frames, s (default from the test's length); a resumed run keeps its checkpoint's. */
  frameDt?: number;
  /**
   * Each frame as it is recorded, with its index in the whole run (a resumed run counts on from its checkpoint):
   * round 10, L4 — the playback shows the run while it computes.
   */
  onFrame?: (frame: PlaybackFrame, index: number) => void;
  /**
   * Round 13, O2: in an optimize run, the car's width (track + tire width, m) as the run started: where no track width is
   * set, the Off the line lane is a share of it, not of the car driven (widening the car doesn't widen the track).
   */
  laneCarWidth?: number;
  /** Round 13, O4: the planned line the driver steers along (line.ts); absent: the road's center. */
  line?: PlannedLine;
  /** Round 13, O6: false — the driver doesn't catch slides (as before round 13: the tests that reproduce cases found then). */
  catchSlides?: boolean;
  /** Round 13, O8: false — running wide is judged by the distance off the line, not the room to the track's edge (before O8). */
  edgeRoom?: boolean;
  /** Round 13, O10: false — the pedals follow the driver's wish at once and the lift rules don't hold (before O10). */
  feet?: boolean;
  /** Round 33, D1: false — the throttle held until a slide is caught, then back over a full second (before D1). */
  slideEase?: boolean;
  /** Round 34, L7: false — the driver lifts all at once for running wide (before L7: the tests that reproduce cases found then). */
  lineEase?: boolean;
}

/** The car's whole state at the start of a segment (kept by the engine), to resume a ride from there. */
export interface RideCheckpoint {
  segment: number;
  /** Frames recorded before it (over the whole run). */
  frameCount: number;
  frameDt: number;
}

/**
 * Round 34, L6: how a segment was driven: what the driver had to do for the car in it (s: lifted to stay on the line, slowed
 * for a bend past the plan, held back by the tires or pedals, caught a slide), how long it took, and the car at its end
 * (speeds in m/s, the offset from the road's center in m, angles in rad, the tires' treads in °C).
 */
export interface SegmentDrive {
  lifted: number; slowed: number; held: number; slide: number; time: number;
  end: { u: number; v: number; yaw: number; eY: number; ePsi: number; roll: number; heave: number; steer: number; tread: number };
}

export interface RideRun {
  frames: PlaybackFrame[];
  /** Findings over time per segment (first time each one happens). */
  findings: Finding[][];
  /** Smooth measures of how well the car rode (for tuning springs and dampers). */
  metrics: RideMeasures;
  error?: string;
  /** The state at the start of each segment driven, and after the last one (index = segment). */
  checkpoints?: (RideCheckpoint | undefined)[];
  frameDt?: number;
  /** The last segment driven (index). */
  last?: number;
  /** How each segment was driven (L6). */
  how?: (SegmentDrive | undefined)[];
  /** How long each segment took as driven, s (with the pedal driver: until its distance was covered). */
  times?: (number | undefined)[];
  /** Round 5: what the driver did with both pedals (or the handbrake) in each segment, by the driving style. */
  technique?: (string | undefined)[];
  /** Round 18, S8: each tire's temperatures and pressure at the end of each segment driven. */
  tireTemps?: (TireTemps | undefined)[];
  /** Round 18, S12: each tire's temperatures as the driver began each segment driven (after a line-lock's burnout). */
  tireStart?: (TireTemps | undefined)[];
  /** The run ended early: the car went off course or spun (round 4, F25) — in this segment, at this time. */
  ended?: RideEnd;
  /** Round 30, A2: the conditions the car went past the aero version 2 table's samples in (each held at its edge). */
  aeroOutside?: string[];
}

/** Where and why a run ended before the end of the test (did not finish). */
export interface RideEnd { segment: number; t: number; why: 'offCourse' | 'spun' | 'rolledOver' | 'stuck'; text: string }

/** A run as the engine answers it, with its checkpoints and itself kept there. */
interface RideAnswer { run: RideRun; checkpoints: (RideCheckpoint & { id: number } | null)[]; id: number }
const gone = (): never => { throw new Error('The simulation engine was started again since: drive the test again.'); };
export function rideFrom({ run, checkpoints, id }: RideAnswer): RideRun {
  const cps = checkpoints.map((k) => (k ? sentAs({ segment: k.segment, frameCount: k.frameCount, frameDt: k.frameDt }, new Kept(k.id, gone)) : undefined));
  // (A segment not reached has none of these: undefined, as a list that stops short reads.)
  const had = <T>(l: (T | undefined)[] | undefined) => l?.map((x) => x ?? undefined);
  return sentAs({ ...run, checkpoints: cps, times: had(run.times), how: had(run.how), technique: had(run.technique), tireTemps: had(run.tireTemps), tireStart: had(run.tireStart) }, new Kept(id, gone));
}

/**
 * How far off the line (m) the car's center may go before it is off course. With a track width (round 13, O2: the
 * course type or the segment's own): the whole car past the track's edge, (track + car width) / 2. Else for a lane (share
 * of the car's width, 2 = 200 %; in an optimize run of the starting car's width `laneCar`): a car width past the lane's
 * edge, at least two car widths.
 */
export const offCourseLimit: (carWidth: number, lane: number, track?: number, laneCar?: number) => number = engine('offCourseLimit');

/**
 * Off course / spun (round 4, F25): with the driver steering, the run ends — did not finish — when the car's
 * center is more than two of its own widths off the line (and at least one width past the pass
 * rules' lane), or it points more than 90° away from the path (across it or back). Past that the planar
 * model (made for moderate sliding, its sideslip held at ≈ 40°) and a driver steering at full lock toward a
 * line metres away mean nothing: the run used to go on, the car weaving or crawling backwards far from the course.
 */
export const offCourseOf: (eY: number, ePsi: number, limit: number) => { why: 'offCourse' | 'spun'; text: string } | null = engine('offCourseOf');

/**
 * A resumed run (from segment `from`) joined to the run it resumed: what came before `from` from the old one,
 * the rest from the new one (its metrics: they carry on from the checkpoint). Segments past where the new
 * one stopped have no findings or checkpoints yet.
 */
export const joinRide = (prev: RideRun, next: RideRun, from: number): RideRun => rideFrom(call('joinRide', [prev, next, from]));

export interface RideMeasures {
  /** Time a wheel was off the ground, s (summed over the four wheels). */
  liftTime: number;
  /** Time a suspension was on its bump stop, s (summed over the four). */
  bumpStopTime: number;
  /** Tire-load variation: RMS of each tire's load around its 0.5 s running mean ÷ its static load. Grip lost to bouncing. */
  loadVariation: number;
  /** RMS of the body's vertical acceleration, m/s² (comfort). */
  heaveAccRms: number;
  /** Time driven, s. */
  duration: number;
  /** Towing with handling: the largest trailer sway (deg). */
  maxSway?: number;
  /** Handling (driver steering): largest distance off the path (m) and largest sideslip (deg). */
  maxPathError?: number;
  maxSideslip?: number;
  /**
   * Round 13, O10, the driver on the pedals: how many times the force moved from the throttle to the brake or back (each
   * past 0.02 g of the car's pull). Before O10 the lift rules flicked it every few steps (545 on the user's *Autocross
   * (complex)* planned once); a person's feet move far less.
   */
  pedalSwaps?: number;
  /**
   * Energy (J): what the road's push on the bump faces took from (+) or gave to the forward motion, and
   * what the dampers and the tires' damping turned into heat. Over a run that ends settled the two match.
   */
  bumpWork?: number;
  dissipated?: number;
  /** Largest steering-wheel kick (N·m): the jolt above the 0.3 s running mean (front tires' forces). */
  maxKickback?: number;
  /**
   * Round 21, V2 (the steering's forces in the drive): the driver's most torque on the steering wheel (N·m), as a share
   * of their strength, and how long the steering held them back (turning slower than they wanted, or pushed back), s.
   */
  steerEffort?: { torque: number; share: number; limited: number };
  /**
   * Round 21, V9: the most torque (N·m) and power (W) the driveline delivered — all the driven wheels together, after
   * every gear — at each rpm of the driven wheels (their real spin), by rpm (driveUse.ts). Absent: it never drove.
   */
  driveUse?: DrivePoint[];
  /**
   * Round 23, step 3: each corner's parts' worst moment — the most of its strength a part used (1: at it), when, in which
   * segment, and its load then (partUse.ts). Absent: no corner with parts of its own.
   */
  partUse?: PartUse;
  /**
   * Closest to tipping over (round 5): the smallest margin — where the whole car's CG is between the lines through
   * its left and right contact patches, 1 = centered, 0 = over one of them (tipping) — when, the speed and the
   * lateral g then.
   */
  rollMargin?: { margin: number; t: number; speed: number; ay: number };
}

/**
 * Being over the limit costs speed only through what the tires can't deliver in the direction the car is
 * trying to go (round 4, F10): Σ over the corners of the force shortfall's longitudinal part ÷ the mass, m/s²
 * (its sideways part makes the car run wide, judged by Off the line).
 */
export const lostAcceleration: (r: VehicleResult, mass: number) => number = engine('lostAcceleration');

/**
 * A segment's spells of each check: a check that holds now continues (or starts) its spell, the others end theirs. Some
 * count at once (wheel lift, bump-stop contact, bottoming, running off the line…), the rest once they last `gripTime`
 * (s). Over the limit is judged by what it costs (round 4, F10): with the driver steering (`handling`), a tire past its
 * grip for a moment (like a squeal) is noted; it fails only when the speed it loses — the drive / brake force the tires
 * can't deliver, in the direction the car is trying to go — reaches 1 km/h in one spell. Its sideways part shows as
 * running off the line (Off the line fails).
 */
export function spellBook(handling: boolean, gripTime: number) {
  const book = keepIn('spellBook', handling, gripTime);
  return {
    /** The findings at time t; `lostAcc`: what being over the limit costs now (m/s², lostAcceleration). */
    see: (fnd: Finding[], t: number, lostAcc: number, checkDt: number) => { call('spellSee', [book, fnd, t, lostAcc, checkDt]); },
    /** One finding per check: when it first happened and how often (over the limit with a driver: what it cost). */
    report: () => call<Finding[]>('spellReport', [book]),
  };
}

/** Round 11, M4c: the driver's most injury risk over a segment (β against a risk level's limits) and when; its top direction. */
export interface InjuryPeak { beta: number; axis: Axis; dr: number; limit: number; t: number }

/** Round 11, M4b: the corner's part furthest past its own rating, and how far (its force ÷ its rating). */
export interface WorstPart { part: string; ratio: number }
/** Round 11, M4b: a corner past its rating, checked part by part: its force (× static) then, when, the furthest a part went past its own (× it; a corner without parts: its force ÷ its rating) and which. */
export interface PartOver { r: number; id: CornerId; t: number; ratio: number; worst: WorstPart | null }

/**
 * Round 11 (the user, 2026-12-13): a part that broke over a segment. A break doesn't end the run: the part is mended and
 * the run goes on, so one run finds every break. `part`: null for a corner without parts of its own (a solid axle, the
 * twist beam: its rating decides). `t`: when it first broke; `r`, `ratio`: the most the force at its tire reached (× its
 * static load) and the part (× its own rating; a corner without parts: × the corner's); `again`: when it broke again (each
 * later spell of its corner past its rating).
 */
export interface Broken { id: CornerId; part: string | null; t: number; r: number; ratio: number; again: number[] }

/**
 * Part overloaded (round 11, M4a), at a segment's end when nothing broke: the highest force at a tire as a multiple of its
 * corner's static load (`part`). Above its second threshold: a Warning; past the corner's rating with every part within
 * its own (`over`): it held, a Warning. Past the rating with a part past its own (or, `over` not given, a corner without
 * parts of its own): broken, as `brokeFindings`.
 */
export function partFinding(po: CheckSetting, part: { r: number; id: CornerId; t: number }, out: Finding[], over?: PartOver | null): void {
  // (Not given: a corner without parts of its own — its rating decides.)
  const limit = po.threshold ?? 4.5, o = over === undefined ? (part.r > limit ? { ...part, ratio: part.r / limit, worst: null } : null) : over;
  out.push(...call<Finding[]>('partFinding', [po, part, o]));
}

/**
 * Driver injury (round 11, M4c), at a segment's end: past the limits for about 5 % risk (× the rule's threshold) with the
 * rule's severity; else past those for about 0.5 % (× its second threshold) a Warning. `med` and `low`: the most β against
 * each level's limits.
 */
export function injuryFinding(set: CheckSetting, med: InjuryPeak | null, low: InjuryPeak | null, out: Finding[]): void {
  out.push(...call<Finding[]>('injuryFinding', [set, med, low]));
}

/**
 * The segment's breaks, one finding per corner in the order they first broke: a Fail, when it broke (and again), its
 * parts that broke (the furthest past its own rating first; one that first broke later: from when), the most the force at
 * its tire reached. Each part mended, the run went on. With parts set not to break (*breaks* unticked): noted as
 * overloaded with the rule's severity.
 */
export function brokeFindings(po: CheckSetting, broken: Broken[], out: Finding[]): void {
  out.push(...call<Finding[]>('brokeFindings', [po, broken]));
}

/**
 * The pedal driver lifted, or the tires / pedals couldn't hold the speed, and the car ended well short of it: the note
 * (null: none). `lifted`, `slowed`, `held`: how long (s); `uEnd`, `vMin`: its speed at the end and its least (m/s).
 */
export const speedNote: (sg: TestSegmentSpec, checks: CheckProfile, d: { lifted: number; slowed: number; held: number; uEnd: number; vMin: number; canDrive: boolean; t: number }) => Finding | null = engine('speedNote');

/**
 * Round 33, D2: the pedal driver left the segment faster than its end speed (the plan's, else the set one) by more than
 * the rule's margin (km/h): it didn't slow down in time (null: within it, a coasted segment, one driven in the *Drift*
 * style — its throttle sets the drift's angle, not the speed (R12c): the supercar's powered-over drift turn left at 42
 * km/h against 32 planned, and failing it the ladder slowed the turn until it didn't drift — or the rule off).
 */
export const endSpeedNote = (sg: TestSegmentSpec, checks: CheckProfile, d: { uEnd: number; t: number }) => call<Finding | null>('endSpeedNote', [sg, checks, d.uEnd, d.t]);

/** What the driver did with both pedals (or the handbrake) in a segment, by the driving style (undefined: nothing). */
export const techniqueText: (tech: { hbPulls?: number; hbTime?: number; lfb?: number; ll?: number; sbTime?: number; sbMost?: number; slides?: number; slideTime?: number; driftTime?: number; driftSum?: number; llTread?: [number, number]; clutch?: number; power?: number; swapped?: number; sized?: number }, p: VehicleProblem) => string | null = engine('techniqueText');
