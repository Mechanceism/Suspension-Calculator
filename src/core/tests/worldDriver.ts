/**
 * Round 11, M3d: the driver in the world frame.
 *
 * The world model (world.ts) moves the car in 3D on the course; this is who drives it. Each step the driver finds the
 * car on the course with the surface lookup — the front axle's distance along it (how far it has come: the segment's
 * progress), the CG's offset from the line and its heading off the line's — and from those, as the handling model's
 * driver does:
 *  - steers: a look-ahead point D = max(5, 0.7 u) m along where the car is going, back onto the line's offset there
 *    (pathOffset over the course's curvature), the learned understeer on top, through the hands' lag, rate limit and
 *    full lock (steerStep), to each wheel by the steering kinematics (the steer table);
 *  - works the pedals (the pedal driver as in the old model, rideOn, on the car's own speed now, not a speed state of its own): the
 *    target speed is the segment's plan (or its v0 → v1 profile), lowered so the tires can corner a bend up to 40 m
 *    ahead; the push asked is the target's acceleration plus 1.5 / s × the speed error, plus the grade and the
 *    resistances; lifting when running wide; within what is left of the tires' grip after their side force (per axle
 *    as the differentials and brakes share it) and the powertrain; the driving styles (drift: the handbrake into the
 *    turns; rally: left-foot braking into turns and crests; drag: the line-lock at the launch);
 *  - or, with the set speeds held exactly, a stiff speed control (8 / s on the speed error, no grip estimate: the tires
 *    themselves give what they can). Where the set speed steps between segments (M3e3: the old model's speed jumped
 *    there; a car can't), the target eases across the step: braking at the driver's braking rate before a step down
 *    so the next segment starts at its set speed, speeding up from a step up at what the driven wheels can push, never
 *    above either segment's set speed.
 * The push is shared out to the wheels by the drive split / brake bias, within an axle as its differential or brakes
 * would (open: equal; limited-slip, locked, hub motors, brake traction control, ABS: by each wheel's grip left).
 */
import { call, engine, engineAsking, Kept } from '../../sim/engine';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { SegmentSpec } from './segments';
import type { SurfaceMap, CourseWhere } from './surface';
import type { DriverSpec } from './handling';
import type { WorldCar, WorldState, WorldDrive, WorldEval } from './world';
import type { PlannedLine } from './line';
import type { DriftPlan } from './driftSteady';

/** What the driver reads off a segment: its distance, speeds and plan, coasting and style. */
export type DriverSegment = Pick<SegmentSpec, 'distance' | 'v0' | 'v1' | 'plan' | 'coast' | 'style' | 'styleValues'> & { drift?: DriftPlan };

export interface WorldDriverOptions extends DriverSpec {
  /** Hold exactly: the set speeds by a stiff speed control (no grip estimate, no driving style). */
  exact?: boolean;
  /** Understeer to start from, rad per g (default 0; learned as it drives). */
  K0?: number;
  /** The resistances the model applies at a speed (drag, rolling), N: the driver expects them (default none). */
  resist?: (u: number) => number;
  /** The powertrain's most push at a speed, N (default: the car's, from its powertrain; null: only the tires limit it). */
  power?: ((u: number) => number) | null;
  /**
   * Round 13, O4: the planned line (line.ts) to steer along — its offset from the road's center and its curvature — in
   * place of the road's center; the bends ahead and running wide are the line's too. Absent: the road's center.
   */
  line?: PlannedLine;
  /** Round 13, O6: false — no catching slides (the driver before it; for the tests that reproduce cases found then). */
  catchSlides?: boolean;
  /**
   * Round 13, O8: per segment, how far the car's center may be from the road's center with its edges on the track, m
   * ((track − car width) / 2: the *Off the line* check's). Given, running wide is judged by the room to the track's edge (by the line only with a tire at its grip, WIDE_AT_LIMIT);
   * absent, by the distance off the line (before O8).
   */
  room?: number[];
  /** Round 13, O10: false — the pedals take the force at once and the lift rules don't hold (before O10). */
  feet?: boolean;
  /** Round 33, D1: false — the throttle held until a slide is caught (SLIDE_PEDALS), then back over SLIDE_BACK (before D1). */
  slideEase?: boolean;
  /** Round 34, L7: false — the lift rules hold the throttle off all at once, as O10 had them. */
  lineEase?: boolean;
}

/** Where the car is on the course. */
export interface CarOnCourse {
  /** The front axle (the body origin) over the course: its segment, distance along it and from the start, m. */
  segment: number;
  s: number;
  total: number;
  /** The CG: off the line (m, + left), heading off the line's (rad, + left), its speed forward and to the left (m/s, horizontal). */
  eY: number;
  ePsi: number;
  u: number;
  v: number;
  /** The course under the CG. */
  where: CourseWhere;
}

/** What the driver did this step (for the run's notes and checks). */
export interface DriverNote {
  /** The target speed and the set one (before the bends ahead lowered it), m/s. */
  target: number;
  set: number;
  /** The push asked along the road (+ drive, − brake), N, and whether the tires / pedals held it back. */
  force: number;
  held: boolean;
  /** Lifted / braked for running wide; slowed for a bend ahead. */
  lifted: boolean;
  slowed: boolean;
  /** Driving and braking at once: handbrake, left-foot braking, line-lock. */
  tech: 'hb' | 'lfb' | 'll' | 'clutch' | 'power' | null;
  /** O6: catching a slide (a steady throttle, no braking). */
  slide?: boolean;
  /** Round 24, W10: a steering brake pulled on the inside of the turn: how far (0–1, its share of the wheel's grip). */
  steerBrake?: number;
  /** Round 17, R12c: holding a drift (drift style, in a turn): the sideslip it held, rad (+ the car moving left of where it points). */
  drift?: number;
  /** S11: a clutch kick or powering over begun into a turn (once a turn: the throttle may come and go in it). */
  entry?: boolean;
  /**
   * Round 21, V5: the clutch kick asked for this turn was swapped for the handbrake (even a kick at KICK_MIN of the rears'
   * grip swings the rear past what the steering's lock catches), or held below its full spin to fit it (set while it kicks).
   */
  kickSwap?: boolean;
  kickSized?: boolean;
}

export interface WorldDriverState {
  /** The hands: effective steer angle (rad), rack (mm), the command and the rack it needs, at full lock. */
  delta: number;
  rack: number;
  cmd: number;
  atLock: boolean;
  want: number;
  /** Learned understeer, rad per g. */
  K: number;
  /** The lookups' segment hints (front axle, CG). */
  hint: number;
  hintCg: number;
  /**
   * The driving style's state: handbrake time left and the turn it was pulled for, line-lock time left and done; S9: the
   * time since the drift's entry began (s; Infinity: none) and the turn's side (+1 left).
   */
  sty: { hb: number; turn: number; ll: number; llDone: boolean; en: number; side: number; onset: number; kicked?: boolean; swap?: boolean };
  /** Not steered yet: the first command is taken at once (the car starts on its line). */
  fresh: boolean;
  /**
   * Round 21, V2 (with the problem's steerSystem): the steering this step — the tires' torque on the steering wheel (N·m,
   * + toward + rack), the driver's torque to hold or turn it (N·m) and its share of their strength, and whether the
   * steering's forces held the wheel back from where the driver wanted it (slower than the hands' rate, or pushed back).
   */
  steerFx?: { tires: number; driver: number; share: number; limited: boolean; pushed: boolean };
  /**
   * Round 13, O6: the slide as the driver feels it — the sideslip past a normal turn's (rad, + the car moving to the left
   * of where it points), followed with a person's delay — and the time since the last one ended (s). Round 33, D1: `m`, the
   * slide the throttle is eased for (rad, at most SLIDE_PEDALS): the felt one, where the sideslip is heading, or what is left
   * of a bigger one fading out; `pb` the sideslip a step before and `r` its rate (rad/s, over SLIDE_RATE_FEEL).
   */
  slide: { b: number; since: number; m?: number; pb?: number; r?: number };
  /** Round 17, R12c: holding a drift, the whole sideslip as felt (rad), followed with the same delay. */
  drift?: { b: number; on: boolean };
  /**
   * Round 13, O10: the feet. The force on the pedals (N, + throttle, − brake), the pedal last pressed (+1, −1, 0 none
   * yet), the time both have been off (s), and the lift rules holding (running wide of the line, at the edge).
   */
  pedal?: { F: number; side: number; off: number; line: boolean; edge: boolean };
  /** Round 34, L7: the share of the push eased off for running wide (0–1), fading once the car is back. */
  ease?: number;
}

export interface WorldDriver {
  /** The driver's state now. */
  readonly st: WorldDriverState;
  /** The car on the course now. */
  locate(s: WorldState): CarOnCourse;
  /** What the wheels are asked for the next h seconds, from the car now and its tires at the last step (null: evaluated here). */
  command(s: WorldState, last: WorldEval | null, h: number): { drive: WorldDrive; on: CarOnCourse; note: DriverNote };
}

/**
 * The share of a full clutch kick that swings the rear no further than the steering's lock catches: `ay` the side
 * acceleration (m/s²), `L` the wheelbase (m), `room` the sideslip to spare (rad; none known: a full kick).
 */
export const kickShare: (ay: number, L: number, room: number | undefined) => number = engine('kickShare');

/** The driver of a car on a course, kept by the engine. */
export function worldDriver(car: WorldCar, p: VehicleProblem, asm: AssembledVehicle, map: SurfaceMap, segments: DriverSegment[], o: WorldDriverOptions = {}): WorldDriver {
  const { K0, ...rest } = o;
  // (Asked at once, not kept as functions: the engine keeps what the driver expects at each speed.)
  const make = () => engineAsking<(...a: unknown[]) => number>('worldDriver')(car, p, asm, map, segments, { ...rest, k0: K0, noPower: o.power === null });
  const d = new Kept(make(), make);
  return {
    get st() { return call<WorldDriverState>('driverState', [d]); },
    locate: (s) => call('driverLocate', [d, car, s]),
    command: (s, last, h) => call('driverCommand', [d, car, s, last, h]),
  };
}
