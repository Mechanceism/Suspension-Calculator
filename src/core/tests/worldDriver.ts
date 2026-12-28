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
import { CORNER_IDS, driveBand, isLeft, type CornerId, type VehicleCorner } from '../vehicle/vehicle';
import { evalSignals, zeroFrame, type SignalFrame } from './signals';
import { steeringWheelAngle } from './steer';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import { G, gradeAlong, DEFAULT_STYLE_VALUES, type SegmentSpec } from './segments';
import { planAt } from './plan';
import { locate, type SurfaceMap, type CourseWhere } from './surface';
import { steerTable, wheelAngles, pathOffset, steerStep, rackFor, effAt, KINEMATIC_SPEED, type SteerTable, type DriverSpec } from './handling';
import { powertrainForce, driveUnitsOf, type DriveUnit } from './run';
import type { WorldCar, WorldState, WorldDrive, WorldEval, WorldTire } from './world';
import { lineAt, type PlannedLine } from './line';
import { driftAim, type DriftPlan } from './driftSteady';
import { steerLevers, tireSteerTorque, steerLimit, roadPerWheel, driverShare, steerGroups, steerLimitBy, driverFor } from './steerTorque';
import { pneumaticTrailOf } from '../optimize/shimmyOf';
import { biasAt, mostBraking } from '../vehicle/brakes';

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
  st: WorldDriverState;
  table: SteerTable;
  /** The car on the course now. */
  locate(s: WorldState): CarOnCourse;
  /** What the wheels are asked for the next h seconds, from the car now and its tires at the last step (null: evaluated here). */
  command(s: WorldState, last: WorldEval | null, h: number): { drive: WorldDrive; on: CarOnCourse; note: DriverNote };
}

/**
 * O4: on the line, where it bends or moves across the road within the look-ahead, the push leaves the tires this share
 * of their side grip (the grip ellipse: 89 % of the push at most). The FSAE car, traction-limited at 98 % of its rear
 * tires' grip, spun on a line drifting 0.6 m across a 40 m straight: no side grip was left for it (on the road's center
 * nothing asked any). 0.2 changed nothing (98 % of the push), 0.6 slowed the launches; not on a straight line.
 */
export const LINE_RESERVE = 0.45;
/**
 * Round 13, O6: the driver catches slides. The sideslip at the CG a normal turn shows, rad (past it the car slides: the
 * front wheels are turned toward where it is going — countersteer — by the excess, through the hands' lag and rate);
 * how quickly the driver feels it, s (a person's, not the model's: spins stay realistic, the user's round-10 answer);
 * the felt excess past which the pedals hold a steady throttle (no braking: that lightens the rear further), and how
 * long the push takes to come back after it, s (back to the planned speed gradually, not flooring it).
 */
export const SLIDE_BETA = 0.06;
export const SLIDE_FEEL = 0.15;
export const SLIDE_PEDALS = 0.02;
export const SLIDE_BACK = 1.0;
/**
 * Round 33, D1 (the user: the driver "easing the throttle as the rear nears its grip ... instead of only after it"): the
 * push above the steady throttle is eased by the slide as it starts — none at a normal turn's sideslip, all of it at
 * SLIDE_PEDALS (where O6 catches it, as before) — and comes back as the slide fades (a full one over SLIDE_BACK, as
 * before; a smaller one sooner, by its size). The slide eased for: the felt one, or where the sideslip is heading — its
 * rate (followed over SLIDE_RATE_FEEL, s) SLIDE_LEAD s on — the rear stepping out felt as it starts, as R12b's yaw is.
 * Before D1 the throttle was held to the catch: the user's Visceral 2 on *Autocross (simple)* lost 0.39 s out of the
 * hairpin for a slide felt 0.001 rad past it, nothing for one just short (the lower ball joint 4 mm up against 3.5 mm).
 * Measured (the lower ball joint ±10 mm, 0.5 mm steps): the felt slide alone made the cliff a 1 mm ramp (it is felt
 * 0.15 s late); with SLIDE_LEAD 0.15 the steps were at most 0.14 s, but the design itself 0.17 s slower (easing for
 * sideslips that never slid); 0.075: steps at most 0.06 s on that side, the design's own time kept (13.075 s). The
 * benchmark (5 cars × the 8 test presets and the Visceral 2's own three): 1039.7 → 1041.5 s, the same 3 not finishing.
 */
export const SLIDE_LEAD = 0.075;
export const SLIDE_RATE_FEEL = 0.05;
/**
 * Round 17, R12b: while catching a slide (and SLIDE_BACK after it), the driver also steers against the car's yaw rate
 * past the line's (r − u·κ), times this (s): turning faster than the bend asks is countered sooner than the sideslip
 * shows it, and the car swinging back is met by unwinding the countersteer — the sideslip, lagging the yaw, kept the kart
 * countersteered as it snapped back the other way (*Balanced*, planned once: off the course at 15.4 s). The benchmark (33
 * runs, the kart added): 848.3 → 842.6 s, the same Fails; 0.2 and 0.3 spun the kart later.
 */
export const SLIDE_YAW = 0.1;
/**
 * Round 17, R12c: the driver holds a drift (the *Drift* style, in a turn, a car with driven rears), once the handbrake
 * is let go with the rear out past a normal turn's sideslip (SLIDE_BETA) and less than twice the angle asked
 * (`StyleValues.driftAngle`): the front wheels kept along the car's path (the whole sideslip as countersteer, with
 * SLIDE_YAW against the yaw past the line's), and the driven rears' push set by the angle short of the one asked:
 * DRIFT_GAIN × the car's weight per rad short (more throttle swings the rear out further, less lets it grip), past
 * the rears' grip up to DRIFT_SPIN times it, and no more than the slide's steady throttle above DRIFT_OVER × the plan.
 * Below DRIFT_MIN_SPEED (m/s) it isn't held. Slides in a drift test are otherwise not caught, as before.
 * Limits (the probes, a 20 m turn at 25–30 mph): it holds what the handbrake leaves, it doesn't make a drift: the
 * user's car spins on the handbrake (3 rad/s, faster than the driver's delay can answer), the default car grips again
 * as it is let go, and powering over (more than the plan's speed) only sent the cars off the outside. A gain of 1.5
 * ran the default car off at 20 mph with 15° asked; 0.5 and 0 both finish.
 */
export const DRIFT_GAIN = 0.5;
export const DRIFT_MIN_SPEED = 5;
export const DRIFT_SPIN = 2;
export const DRIFT_OVER = 1.1;
/**
 * Round 18, S9: starting the drift (StyleValues.driftEntry). The handbrake as before (R8), let go once the rear's swing
 * read HB_LEAD s ahead (its sideslip plus its yaw rate past the line's for that long) reaches the angle aimed for. The
 * clutch kick: for CLUTCH_TIME s the rears pushed at DRIFT_SPIN times their grip, within CLUTCH_KICK × the powertrain's
 * push (the flywheel's jolt), ended sooner once the swing read ENTRY_LEAD s ahead reaches the angle. Powering over: the
 * throttle at DRIFT_SPIN × the rears' grip (within the powertrain) until the rear lets go (past SLIDE_BETA) or swings out
 * half the angle, at most POWER_TIME s. Where the turn's steady drift can be held (driftSteady.ts), the countersteer is
 * begun with the entry, committed rather than answered: toward the steady drift's sideslip over ENTRY_RAMP s from the
 * handbrake's pull (the other ways: from the moment the rear lets go), the larger of it and the sideslip felt, until
 * ENTRY_MAX s or the rear is out past twice the angle.
 *
 * S11, held (the angle aimed for: the one asked, else the most the car holds there, not under 5°): the steering holds the
 * yaw rate — the line's, but no more than what keeps the sideslip closing on the angle at DRIFT_BETA_RATE — through the
 * fronts' slip angle (closed on at DRIFT_YAW_RATE, I_z ≈ m a b, at most DRIFT_FRONT_SLIP); the push holds the angle (the
 * steady drift's push × 1 + DRIFT_PUSH_GAIN × the share short, read HOLD_LEAD s ahead, 0 to DRIFT_PUSH_MAX; off at the
 * lock past the angle); the front brakes take off the speed past the drift's (DRIFT_SCRUB g per m/s, within the grip
 * the fronts have left). A drift lost, or one that never got going with the car DRIFT_OVER × the plan's speed, hands
 * back to the pedals. A turn the car can't hold a drift through is entered with the handbrake (R12c's hold).
 * The probes (a 15 m turn at 20 mph, 15° and 25°; the Visceral 2, the formula car, the supercar): S9's push feed-forward
 * and three variants of it (scanned) finished at most 9 of the 18 (handbrake, clutch, power), holding 4–8° (the flick,
 * since dropped, started none). Holding the angle with the steering and the yaw with the push spun them (more front force
 * turns the car faster too). These finish 16 of 18, most holding 6–16°, and the default car (which can't hold one) all 6
 * through the handbrake (R12c's hold of its slide, 0.7 s at 11–12°); the Visceral 2's clutch kick went off (its kick, at
 * twice its rears' grip, swung the rear past what its 15° lock catches: 23° at 25° asked). Round 21, V5 (kickShare): the
 * kick held to the swing the lock catches; the Visceral 2 finishes both (at 15° its hold settles near 5°: the hold's push,
 * at most DRIFT_PUSH_MAX of the steady drift's, doesn't swing it further), the formula car as before.
 */
export const ENTRY_RAMP = 0.4;
export const ENTRY_MAX = 1.5;
export const CLUTCH_TIME = 0.3;
export const CLUTCH_KICK = 1.5;
export const POWER_TIME = 1.0;
export const ENTRY_LEAD = 0.5;
/** S11: the handbrake let go once the rear's swing read HB_LEAD s ahead reaches the angle aimed for. */
export const HB_LEAD = 0.3;
/**
 * Round 21, V5: the clutch kick sized to the rotation the steering's lock can still catch. A drive share s of the rears'
 * grip leaves them 1 − √(1 − s²) of their side force less (the friction ellipse; spinning, none); the side force the turn
 * asked of them (m·a_y·a/L) then turns the car at α = (a_y / L)·(1 − √(1 − s²)) (I_z ≈ m·a·b, as the hold's steering
 * has it), and over the kick (CLUTCH_TIME) and the lead its end reads ahead (ENTRY_LEAD: the countersteer coming on) the
 * rear swings α·(½T² + T·lead). The share is kept to what lands within the steady drift's catch (DriftState.catch: the
 * largest sideslip the full lock holds); below KICK_MIN of the grip it doesn't start a slide, and the handbrake is taken
 * instead, said in the results.
 */
export const KICK_MIN = 0.8;
/** V5: the most drive share of the rears' grip a clutch kick may use (Infinity: any), at side acceleration ay (m/s²) on wheelbase L (m) with the catch (rad). */
export function kickShare(ay: number, L: number, room: number | undefined): number {
  const per = (Math.abs(ay) / Math.max(L, 0.1)) * (0.5 * CLUTCH_TIME ** 2 + CLUTCH_TIME * ENTRY_LEAD);
  if (room === undefined || !(per > 0)) return Infinity;
  const f = room / per;
  return f >= 1 ? Infinity : Math.sqrt(Math.max(0, 1 - (1 - f) ** 2));
}
/** S11: the angle a held drift's push answers, read HOLD_LEAD s ahead. */
export const HOLD_LEAD = 0.3;
export const DRIFT_PUSH_GAIN = 1.5;
/** S11: the rate a held drift's sideslip closes on the angle aimed for (1/s), and the most of a rear's drive peak asked. */
export const DRIFT_BETA_RATE = 1.5;
export const DRIFT_PUSH_MAX = 1.2;
/** S11: the rate a held drift's yaw rate closes on the path's (1/s), and the most front slip angle steered to (rad). */
export const DRIFT_YAW_RATE = 4;
export const DRIFT_FRONT_SLIP = 0.15;
/** S11: the front braking per m/s a held drift is over its speed (in g), scrubbing it off. */
export const DRIFT_SCRUB = 0.3;
/**
 * Round 13, O8: running wide by the track's edges. The driver looks this far ahead (s) at where the car is going across
 * the road, and lifts / brakes when its outside edge would come within this margin of the track's edge (m) — on the
 * outside of the bend under the car, or on a straight; never for the inside (lifting tightens the turn).
 */
export const WIDE_LOOK = 0.3;
export const WIDE_MARGIN = 0.1;
/** O8: a line bending less than this (1/m) counts as straight for running wide. */
const WIDE_STRAIGHT = 1 / 200;
/**
 * O8: past this share of its grip at any tire, running wide of the line is the car not turning more (at its limit, not
 * the driver's error): it lifts as before O8. Edge-only (none at the limit), more runs planned once spun or left the
 * course (10 of 23 against 6): the lifts out of the turns had kept the car under plans it couldn't hold; at 0.95 the
 * benchmark 550.1 s, at 0.9 548.4 s (planned once 8 of 23 not finishing).
 */
export const WIDE_AT_LIMIT = 0.9;
/** Round 21: below this speed (m/s) the driver doesn't lift for running wide (there it tightens nothing). */
export const LINE_CRAWL = 2;
/**
 * Round 13, O10: pedals as a person's feet. How fast a pedal is squeezed on and let off (g of the car's pull per s), how
 * long the right foot takes from one pedal to the other (s: none after that long off both, none with the left foot on
 * the brake — rally), and the smallest push the other way that moves the foot (g: less is off both pedals). Before O10
 * the force was taken at once every 5 ms step: the lift rules flicked it between throttle and brake (545 changes on the
 * user's *Autocross (complex)* planned once, 33 after). The benchmark: 541.6 s → 546.9 s with the ladder (the rallies
 * +1.6 and +2.0 s), none more not finishing; 8 / 12 g/s or a 0.1 s move changed little (planned once 518–520 s against
 * 517.3 s, a run more not finishing with the quicker squeeze).
 */
export const PEDAL_APPLY = 5;
export const PEDAL_RELEASE = 10;
export const PEDAL_SWITCH = 0.15;
export const PEDAL_DEAD = 0.03;
/**
 * O10: how far ahead in time (s) the driver reads the plan's slowing, for the feet's lag: the move between the pedals
 * and the squeeze to the braking (0.5 g at PEDAL_APPLY: 0.1 s). The plan brakes at the grip with nothing spare: read
 * where the car is, the default car came into *Balanced*'s first turn too fast and slid off under the braking. (Only
 * its rate, as feed-forward: the speed itself read ahead held the target 2 m/s under the car all through the braking
 * and the driver braked past the grip. Without the lead a run more didn't finish planned once.)
 */
export const PEDAL_LEAD = PEDAL_SWITCH + 0.1;
/**
 * O10: once a lift rule lifts, it holds the throttle off until the car is this much further inside its threshold (m):
 * running wide of the line back under 0.25 − this, the spare room to the edge past WIDE_MARGIN + this. 0.1 m held the
 * default car's rally off the throttle until it went off the course (planned once); 0.05 m finishes as many as before O10.
 */
export const LIFT_BAND = 0.05;
/**
 * Round 34, L7: the driver eases off as the car runs wide, not all at once. Before, 0.25 m wide of the line at the grip (or
 * 0.1 m from the track's edge) took the throttle off and put 0.15 g of braking on, and a car a centimetre less wide did
 * nothing: the user's Visceral 2 on *Balanced* drove 36.06 s, and 37.38 s with a lower ball joint 0.5 mm higher. Now the push is
 * eased in proportion: running wide of the line from LINE_EASE_FROM (m) to all of it at LINE_WIDE, by how near the tires
 * are to their grip (none at LINE_GRIP_FROM of it, all at WIDE_AT_LIMIT); toward the track's edge over EDGE_EASE (m) before
 * WIDE_MARGIN; past those, braking that grows from nothing (LINE_BRAKE g per m, at most 0.5 g). It comes back over
 * LINE_EASE_BACK (s).
 */
export const LINE_EASE_FROM = 0.1;
export const LINE_WIDE = 0.25;
export const LINE_GRIP_FROM = 0.8;
export const EDGE_EASE = 0.2;
export const LINE_BRAKE = 1.6;
export const LINE_EASE_BACK = 0.5;
const ramp = (x: number, from: number, to: number) => Math.max(0, Math.min(1, (x - from) / (to - from)));
const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const REARS: CornerId[] = ['RL', 'RR'];
const FRONTS: CornerId[] = ['FL', 'FR'];

export function worldDriver(car: WorldCar, p: VehicleProblem, asm: AssembledVehicle, map: SurfaceMap, segments: DriverSegment[], o: WorldDriverOptions = {}): WorldDriver {
  const table = steerTable(p, asm);
  // Round 21, V2: the steering's forces, with the problem's steering system (absent: the fixed hand rate, as before).
  const sys = p.steerSystem;
  const levers = sys ? steerLevers(p, asm, table) : null;
  // (The pneumatic trail at small slip: the input, or the patch's estimate; it shrinks toward the grip limit, below.)
  const tp = sys ? pneumaticTrailOf(p) : 0;
  const effSign = table.eff.length > 1 && table.eff[table.eff.length - 1]! < table.eff[0]! ? -1 : 1;
  const L = Math.max(p.wheelbase, 1) / 1000;
  // (S11: the CG to each axle, m, from the static loads.)
  const bCg = Math.max(0.05 * L, (L * (car.staticLoad.FL + car.staticLoad.FR)) / Math.max(CORNER_IDS.reduce((a, id) => a + car.staticLoad[id], 0), 1e-6)), aCg = Math.max(0.05 * L, L - bCg);
  const mass = car.totalMass;
  // M3f, towing: the mass the car pulls (with the trailer's), and the share of the braking the trailer's brakes take (their
  // share of its own: an electric brake controller set to match).
  const tm = car.trailer?.mass ?? 0;
  const pulled = mass + tm;
  const tShare = car.trailer ? (car.trailer.brakeShare * tm) / pulled : 0;
  const byId = Object.fromEntries(car.corners.map((c) => [c.id, c])) as Record<CornerId, VehicleCorner>;
  // Round 17, R10b: a wheel left without drive or brakes by a broken part (the failure test) isn't asked for them.
  const drives = (id: CornerId) => (byId[id].drive ?? 'none') !== 'none' && !car.lost.drive[id];
  const brakes = (id: CornerId) => (byId[id].brake ?? 'none') !== 'none' && !car.lost.brake[id];
  const canDrive = CORNER_IDS.some(drives), canBrake = CORNER_IDS.some(brakes);
  // Round 24, W5: the corners the handbrake holds — those wired to it (absent: the rears with a brake, as before; a
  // wheel lost to a broken part isn't held).
  const hbIds = (p.handbrake ?? REARS.filter((id) => (byId[id].brake ?? 'none') !== 'none')).filter((id) => !car.lost.brake[id]);
  // Round 24, W10: the steering brakes' corners (with a brake, not lost to a broken part).
  const sBrakes = (p.steerBrakes ?? []).map((b) => ({ from: Math.min(0.99, Math.max(0, b.from)), corners: b.corners.filter(brakes), ...(b.pull ? { pull: b.pull } : {}) } as { from: number; corners: CornerId[]; pull?: string })).filter((b) => b.corners.length);
  const power = o.power === undefined ? powertrainForce(p, asm) : o.power;
  // Round 24, W6: the motors (one, as before, without `motors`): with several, each drives its own corners (`along`,
  // `shareOut`). The drift's and the line-lock's pushes on the rears: the motors that drive them.
  const units: DriveUnit[] = p.motors?.length ? driveUnitsOf(p, asm) : [];
  const multi = units.length > 1 && o.power === undefined;
  const cd0 = p.motors?.length && units.length === 1 ? units[0]!.centerDiff : p.centerDiff;
  let uNow = 0;
  const rearUnits = units.filter((un) => un.corners.some((id) => REARS.includes(id)));
  const rearPower: ((v: number) => number) | null = !multi ? power
    : rearUnits.some((un) => !un.force) ? null : (v: number) => rearUnits.reduce((a, un) => a + un.force!(v), 0);
  const resist = o.resist ?? (() => 0);
  const grip = car.steady.grip;
  const muEst = grip ? CORNER_IDS.reduce((a, id) => a + grip.corners[id].capacity, 0) / (mass * G) : 1;
  /**
   * The braking the driver counts on for a bend ahead: 0.8 of the most the brakes can give at the grip, as the brake bias
   * shares it out with the load moving forward (each axle's share of μ g within μ × its load: β a ≤ μ (W_f + a h / L),
   * (1 − β) a ≤ μ (W_r − a h / L), loads as shares of the weight) — a car biased away from its grip brakes less than μ g.
   */
  const aBrake = (() => {
    const Wf = (car.staticLoad.FL + car.staticLoad.FR) / Math.max(CORNER_IDS.reduce((a, id) => a + car.staticLoad[id], 0), 1e-6);
    const hl = Math.max(0, p.cg.height) / Math.max(p.wheelbase, 1);
    // (Round 24, W9: the bias at about this braking's force, when a valve's knee moves it.)
    const b = Math.min(0.999, Math.max(0.001, biasAt(p.brakeBias, p.brakeBiasCurve, 0.8 * muEst * mass * G)));
    const fronts = FRONTS.some(brakes), rears = REARS.some(brakes);
    const lim = [fronts ? (b - muEst * hl > 1e-6 ? (muEst * Wf) / (b - muEst * hl) : Infinity) : Infinity,
      rears ? (muEst * (1 - Wf)) / (1 - b + muEst * hl) : Infinity];
    const a = fronts && rears ? Math.min(muEst, ...lim) : fronts ? (muEst * Wf) / (1 - muEst * hl) : rears ? (muEst * (1 - Wf)) / (1 + muEst * hl) : 0;
    return (0.8 * Math.max(0.05, Math.min(muEst, a)) * G * mass) / (pulled - tShare * pulled);
  })();
  /** Held exactly, speeding up across a step (M3e3): 0.8 of the most the driven wheels can push at the grip (the rears μ (W_r + a h / L), the fronts μ (W_f − a h / L)). */
  const aDrive = (() => {
    const Wf = (car.staticLoad.FL + car.staticLoad.FR) / Math.max(CORNER_IDS.reduce((a, id) => a + car.staticLoad[id], 0), 1e-6);
    const hl = Math.max(0, p.cg.height) / Math.max(p.wheelbase, 1);
    const fronts = FRONTS.some(drives), rears = REARS.some(drives);
    const a = fronts && rears ? muEst : rears ? (muEst * (1 - Wf)) / Math.max(1 - muEst * hl, 0.2) : fronts ? (muEst * Wf) / (1 + muEst * hl) : 0;
    return (0.8 * Math.max(0.05, Math.min(muEst, a)) * G * mass) / pulled;
  })();
  // The set speeds at each segment's start and end (its plan, or v0 / v1), where each starts along the course.
  const setAt = (sg: (typeof segments)[number], end: boolean) => (sg.plan && sg.plan.s.length > 1 ? planAt(sg.plan, end ? sg.distance : 0).v : end ? sg.v1 : sg.v0);
  const segStarts: number[] = [];
  segments.reduce((a, sg) => { segStarts.push(a); return a + sg.distance; }, 0);
  /**
   * Held exactly, across steps in the set speeds (M3e3): the most the target may be here — braking (at aBrake) down to a
   * step ahead within 200 m, speeding up (at aDrive) from a step behind in this segment — and the rate it follows.
   */
  const stepCap = (i: number, total: number, sIn: number): { v: number; a: number } => {
    let v = Infinity, a = 0;
    for (let k = i + 1; k < segments.length; k++) {
      const d = segStarts[k]! - total;
      if (d > 200) break;
      const lo = setAt(segments[k]!, false);
      if (!(lo < setAt(segments[k - 1]!, true) - 0.01)) continue;
      const c = Math.sqrt(lo * lo + 2 * aBrake * Math.max(0, d));
      if (c < v) { v = c; a = -aBrake; }
    }
    if (i > 0) {
      const from = setAt(segments[i - 1]!, true);
      if (setAt(segments[i]!, false) > from + 0.01) {
        const c = Math.sqrt(from * from + 2 * aDrive * Math.max(0, sIn));
        if (c < v) { v = c; a = aDrive; }
      }
    }
    return { v, a };
  };
  const pieces = map.pieces;
  const pieceOf = (S: number) => {
    let lo = 0, hi = pieces.length - 1;
    if (hi < 0) return -1;
    while (hi > lo) { const m = (lo + hi + 1) >> 1; if (pieces[m]!.total0 <= S) lo = m; else hi = m - 1; }
    return lo;
  };
  /** The course's curvature (1/m, + left) and grade (rad) at a distance from its start (before it, the first's; past it, the last's). */
  const kappaAt = (S: number) => { const k = pieceOf(S); return k < 0 ? 0 : pieces[k]!.c; };
  const slopeAt = (S: number) => { const k = pieceOf(S); return k < 0 ? 0 : gradeAlong(pieces[k]!.sg, S - pieces[k]!.total0); };
  // O4: the line followed — its offset from the road's center (m, + left) and its curvature (1/m, + left) at a distance.
  const line = o.line;
  const lineN = (S: number) => (line ? lineAt(line, S).n : 0);
  const lineK = (S: number) => (line ? lineAt(line, S).k : kappaAt(S));
  /** The road's center D metres ahead in the frame of its heading here: how far it moves across, and its turn. */
  const roadAhead = (S: number, D: number) => {
    const n = 10, ds = D / n;
    let psi = 0, y = 0;
    for (let j = 0; j < n; j++) { const k = kappaAt(S + (j + 0.5) * ds); y += Math.sin(psi + (k * ds) / 2) * ds; psi += k * ds; }
    return { y, psi };
  };

  const st: WorldDriverState = { delta: 0, rack: 0, cmd: 0, atLock: false, want: 0, K: o.K0 ?? 0, hint: 0, hintCg: 0, sty: { hb: 0, turn: 0, ll: 0, llDone: false, en: Infinity, side: 0, onset: Infinity }, fresh: true, slide: { b: 0, since: Infinity }, pedal: { F: NaN, side: 0, off: Infinity, line: false, edge: false } };
  /**
   * O10: the force the feet put on the pedals this step toward what's wanted (want, N): squeezed at PEDAL_APPLY, let off
   * at PEDAL_RELEASE, through zero only after PEDAL_SWITCH off both (none when left-footed). The first step takes it at once.
   */
  const feet = (want: number, h: number, leftFoot: boolean) => {
    const P = (st.pedal ??= { F: NaN, side: 0, off: Infinity, line: false, edge: false });
    if (o.feet === false) { P.F = want; return want; }
    const unit = pulled * G;
    if (!Number.isFinite(P.F)) { P.F = want; P.side = Math.sign(want); P.off = want === 0 ? 0 : Infinity; return want; }
    let w = want;
    // A little the other way: off both pedals rather than moving the foot.
    if (P.side !== 0 && Math.sign(w) === -P.side && Math.abs(w) < PEDAL_DEAD * unit) w = 0;
    const ws = Math.sign(w);
    if (ws !== 0 && P.side !== 0 && ws !== P.side && !leftFoot) {
      if (P.F !== 0) {
        // Letting the pedal off first.
        P.F = P.side > 0 ? Math.max(0, P.F - PEDAL_RELEASE * unit * h) : Math.min(0, P.F + PEDAL_RELEASE * unit * h);
        if (P.F === 0) P.off = 0;
        return P.F;
      }
      if (P.off < PEDAL_SWITCH) { P.off += h; return 0; }
    }
    if (ws !== 0) P.side = ws;
    const was = P.F;
    // (Across zero, left-footed: from zero.)
    const from = ws !== 0 && Math.sign(was) === -ws ? 0 : was;
    const step = (Math.abs(w) > Math.abs(from) ? PEDAL_APPLY : PEDAL_RELEASE) * unit * h;
    P.F = w > from ? Math.min(w, from + step) : Math.max(w, from - step);
    if (P.F === 0) P.off = was === 0 ? P.off + h : 0;
    else P.off = 0;
    return P.F;
  };

  const onCourse = (s: WorldState): CarOnCourse => {
    const front = locate(map, s.p[0], s.p[1], st.hint);
    st.hint = front.segment;
    const cm = car.centerOfMass(s);
    const w = locate(map, cm.p[0], cm.p[1], st.hintCg);
    st.hintCg = w.segment;
    const hd = car.attitude(s).heading;
    const fx = Math.cos(hd), fy = Math.sin(hd);
    return {
      segment: front.segment, s: front.s, total: front.total,
      eY: w.lateral, ePsi: wrap(hd - w.heading),
      u: cm.v[0] * fx + cm.v[1] * fy, v: -cm.v[0] * fy + cm.v[1] * fx, where: w,
    };
  };

  /**
   * The side force each tire is counted on for (N): the bend's, now or 0.3 s ahead (m u² κ shared by the loads; set each
   * command). M3e3: counting only the side force a tire gives now, a tire saturated by braking (which then gives little
   * side force) showed grip left, so the driver kept braking at its limit into the turn and the rear let go.
   */
  const need: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  /** O4: the line bends or moves across the road within the look-ahead (set each command): side grip kept back from the push. */
  let reserveNow = false;
  /** Each tire's grip along the road left after its side force (or the bend's, if more), N. */
  const leftOf = (t: WorldTire, id: CornerId, push = false) => {
    const fy = Math.max(Math.abs(t.fy), need[id], reserveNow && push ? LINE_RESERVE * t.capY : 0);
    return t.capY > 1e-6 ? t.capX * Math.sqrt(Math.max(0, 1 - Math.min(1, fy / t.capY) ** 2)) : 0;
  };

  /**
   * The most push (drive) or braking the car can put down now: per axle as it shares it (an open differential gives
   * both wheels the same push, the lighter one sets it; limited-slip up to 3.5 × the lighter; locked / hub motors each
   * its own; braking with ABS each its own, a brake before an open differential 2 × the easier, separate brakes until
   * the first loaded wheel is at its limit), across the axles by the drive split / brake bias (the old model's rule).
   */
  const alongWith = (which: 'drive' | 'brake', T: Record<CornerId, WorldTire>, cut: CornerId[] = [], cd = cd0) => {
    const axle = (front: boolean) => {
      const ids = (front ? FRONTS : REARS).filter((id) => (which === 'drive' ? drives(id) : brakes(id)) && !cut.includes(id));
      if (!ids.length) return null;
      const each = ids.map((id) => leftOf(T[id], id, which === 'drive'));
      const sum = each.reduce((a, b) => a + b, 0), least = Math.min(...each);
      if (ids.length < 2) return sum;
      if (which === 'brake') {
        // (Round 24, W14: on one ABS channel — select-low — both held at the same force, the lesser's limit.)
        if (ids.every((id) => byId[id].abs !== false)) return ids.every((id) => byId[id].absLow) ? 2 * least : sum;
        const through = ids.some((id) => byId[id].brake === 'driveline');
        const driven = ids.some((id) => byId[id].drive === 'chassis');
        const diff = (front ? p.diff?.front : p.diff?.rear) ?? 'open';
        const tied = driven || through ? diff : 'open';
        if (tied === 'locked') return sum;
        if (tied === 'lsd') return Math.min(sum, 3.5 * least);
        if (through) return 2 * least;
        const loaded = ids.map((id, k) => ({ id, k })).filter(({ id }) => T[id].load > 0.2 * Math.max(car.staticLoad[id], 1));
        if (!loaded.length) return sum;
        const F = Math.min(...loaded.map(({ k }) => each[k]!));
        return each.reduce((a, c) => a + Math.min(F, c), 0);
      }
      if (ids.every((id) => byId[id].drive === 'hub')) return sum;
      const diff = (front ? p.diff?.front : p.diff?.rear) ?? 'open';
      return diff === 'open' ? (p.brakeTC ? sum : 2 * least) : diff === 'lsd' ? Math.min(sum, 3.5 * least) : sum;
    };
    const f = axle(true), r = axle(false);
    if (f === null && r === null) return 0;
    if (f === null) return r!;
    if (r === null) return f;
    // (Round 24, W4: a center differential that isn't open lets the front share be anything in its band — locked,
    // each axle as much as its grip takes: F ≤ f + r, F·lo ≤ f, F·(1 − hi) ≤ r.)
    if (which === 'drive') {
      const [lo, hi] = driveBand(cd, p.driveSplit);
      if (hi - lo > 1e-9) return Math.min(f + r, lo > 1e-6 ? f / lo : Infinity, hi < 1 - 1e-6 ? r / (1 - hi) : Infinity);
    }
    // (W9: braking with the bias moving with the force — the most where both axles' shares fit.)
    if (which === 'brake') return mostBraking(f, r, p.brakeBias, p.brakeBiasCurve);
    const share = Math.min(0.999, Math.max(0.001, p.driveSplit));
    return Math.min(f / share, r / (1 - share));
  };
  /**
   * Round 24, W6: with several motors, each one's drive within its own corners' tires and its own push at the speed now
   * (`uNow`), and together the most of them all; the braking, and one motor, as before.
   */
  const unitCap = (un: DriveUnit, T: Record<CornerId, WorldTire>, cut: CornerId[]) =>
    Math.min(alongWith('drive', T, [...cut, ...CORNER_IDS.filter((id) => !un.corners.includes(id))], un.centerDiff), un.force ? Math.max(0, un.force(uNow)) : Infinity);
  const along = (which: 'drive' | 'brake', T: Record<CornerId, WorldTire>, cut: CornerId[] = []) =>
    which === 'drive' && multi ? units.reduce((a, un) => a + unitCap(un, T, cut), 0) : alongWith(which, T, cut);

  /** A push (drive) or braking force F ≥ 0 shared out to the wheels: across the axles by the split / bias, within one as it would be. */
  /** Towing: what the trailer's brakes give of a braking force (none driving). */
  const trailerBraking = (Ft: number) => (tShare > 0 && Ft < 0 ? { trailerBrake: -Ft * tShare } : {});
  /**
   * W6: with several motors, a push shared between them as each can give it now (its share of what they can together),
   * then each motor's to its own corners as before.
   */
  const shareOut = (F: number, which: 'drive' | 'brake', T: Record<CornerId, WorldTire>, cut: CornerId[] = [], out: Partial<Record<CornerId, number>> = {}) => {
    if (which === 'brake' || !multi) return shareWith(F, which, T, cut, out);
    if (!(F > 0)) return out;
    const caps = units.map((un) => unitCap(un, T, cut));
    const fin = caps.map((c) => (Number.isFinite(c) ? c : 0));
    const sum = fin.reduce((a, b) => a + b, 0);
    // (A motor the tires alone limit and nothing else: by how many corners each drives.)
    const shares = sum > 1e-6 ? fin.map((c) => c / sum) : units.map((un) => un.corners.length / units.reduce((a, x) => a + x.corners.length, 0));
    units.forEach((un, k) => shareWith(F * shares[k]!, 'drive', T, [...cut, ...CORNER_IDS.filter((id) => !un.corners.includes(id))], out, un.centerDiff));
    return out;
  };
  const shareWith = (F: number, which: 'drive' | 'brake', T: Record<CornerId, WorldTire>, cut: CornerId[] = [], out: Partial<Record<CornerId, number>> = {}, cd = cd0) => {
    if (!(F > 0)) return out;
    const has = (id: CornerId) => (which === 'drive' ? drives(id) : brakes(id)) && !cut.includes(id);
    const f = FRONTS.filter(has), r = REARS.filter(has);
    if (!f.length && !r.length) return out;
    let sf = Math.min(1, Math.max(0, which === 'drive' ? p.driveSplit : biasAt(p.brakeBias, p.brakeBiasCurve, F)));
    // (W4: through a center differential that isn't open, by each axle's grip left, within its band.)
    if (which === 'drive' && f.length && r.length) {
      const [lo, hi] = driveBand(cd, p.driveSplit);
      if (hi - lo > 1e-9) {
        const cf = f.reduce((a, id) => a + leftOf(T[id], id, true), 0), cr = r.reduce((a, id) => a + leftOf(T[id], id, true), 0);
        sf = Math.min(hi, Math.max(lo, cf + cr > 1e-6 ? cf / (cf + cr) : p.driveSplit));
      }
    }
    if (!f.length) sf = 0;
    if (!r.length) sf = 1;
    for (const [ids, part, front] of [[f, F * sf, true], [r, F * (1 - sf), false]] as const) {
      if (!ids.length || !(part > 0)) continue;
      const diff = (front ? p.diff?.front : p.diff?.rear) ?? 'open';
      const own = which === 'drive'
        ? ids.every((id) => byId[id].drive === 'hub') || diff !== 'open' || !!p.brakeTC
        : (ids.every((id) => byId[id].abs !== false) && !ids.every((id) => byId[id].absLow)) || diff === 'locked';
      const lefts = ids.map((id) => leftOf(T[id], id, which === 'drive'));
      const sum = lefts.reduce((a, b) => a + b, 0);
      ids.forEach((id, k) => { out[id] = (out[id] ?? 0) + (own && sum > 1e-6 ? (part * lefts[k]!) / sum : part / ids.length); });
    }
    return out;
  };

  /** S11: the steering's path curvature this step (the push in a drift holds the yaw rate to it). */
  let kapNow = 0;
  const command = (s: WorldState, last: WorldEval | null, h: number) => {
    const on = onCourse(s);
    const T = (last ?? car.evaluate(s, {})).tires;
    const u = on.u, w = on.where;
    uNow = Math.max(u, 0);
    const grav = G * Math.sin(w.bank) * Math.cos(w.grade);
    // The understeer the driver learns (as in the old model): the front slip over the rear's per g of the tires' side force.
    if (last && !st.fresh && u >= KINEMATIC_SPEED) {
      const ayT = CORNER_IDS.reduce((a, id) => a + T[id].fy, 0) / (mass * G);
      if (Math.abs(ayT) > 0.15) {
        const sd = (T.FL.slip + T.FR.slip) / 2 - (T.RL.slip + T.RR.slip) / 2;
        st.K += (sd / ayT - st.K) * Math.min(1, h / 1.0);
        st.K = Math.max(-0.05, Math.min(0.15, st.K));
      }
    }
    // Steering: back onto the line at the look-ahead point (the handling driver's command, from the CG).
    const D = Math.max(5, Math.max(u, 0) * (o.preview ?? 0.7));
    if (line) {
      const n0 = lineN(w.total);
      reserveNow = false;
      for (let j = 0; j <= 4 && !reserveNow; j++) { const S = w.total + (D * j) / 4; reserveNow = Math.abs(lineK(S)) > 0.002 || Math.abs(lineN(S) - n0) > 0.05; }
    }
    const chi = on.ePsi + Math.atan2(on.v, Math.max(u, 0.5));
    // (On the line: the road's center there, out across it by the line's offset.)
    const ra = line ? roadAhead(w.total, D) : null;
    const e = (ra ? ra.y + lineN(w.total + D) * Math.cos(ra.psi) : pathOffset(kappaAt, w.total, D)) - (on.eY + D * Math.sin(chi));
    const kap = (2 * e) / (D * D);
    // O6: the slide felt (the sideslip past a normal turn's, through the driver's delay), and countersteer by it.
    const i0 = Math.min(Math.max(on.segment, 0), segments.length - 1);
    // R12c: holding a drift through a turn (0.3 s ahead on the line, as the handbrake reads it).
    const kHold = lineK(w.total + 0.3 * Math.max(u, 0));
    const holdTurn = Math.abs(kHold) > 1 / 120 ? Math.sign(kHold) : 0;
    const beta = Math.atan2(on.v, Math.max(Math.abs(u), 0.5));
    // (S11: the steady drift aimed for — the angle asked when it can be held, else the most it holds there — and its angle.)
    const dPlan = segments[i0]?.drift, held = driftAim(dPlan);
    const asked = held ? held.beta : ((segments[i0]?.styleValues ?? DEFAULT_STYLE_VALUES).driftAngle * Math.PI) / 180;
    // (A drift test's slides aren't caught, as before; in its turns the drift is held once it is under way — the rear out
    // past a normal turn's sideslip, the handbrake let go — to the turn's end, while the rear is out less than twice the angle asked: past that
    // the countersteer only kept a long handbrake pull's spin going, and the car stopped across the road.)
    // (S11: a drift turn the car can't hold a drift through — none to aim for — is entered with the handbrake, as R12c's
    // driver did: the clutch kick and powering over ran those cars off.)
    const driftTurn = segments[i0]?.style === 'drift';
    const inDrift = driftTurn && o.catchSlides !== false && holdTurn !== 0 && u > DRIFT_MIN_SPEED && canDrive
      && REARS.some(drives) && (!(st.sty.hb > 0) || -holdTurn * beta > asked) && -holdTurn * beta < 2 * asked;
    const catches = o.catchSlides !== false && !driftTurn;
    st.drift ??= { b: 0, on: false };
    st.drift.on = inDrift && (st.drift.on || -holdTurn * beta > SLIDE_BETA);
    const holding = st.drift.on;
    // S9: the entry's committed countersteer (toward the steady drift's sideslip from the entry's start); once held, S11's
    // steering below.
    const entryKind0 = dPlan && !held ? 'handbrake' : (segments[i0]?.styleValues ?? DEFAULT_STYLE_VALUES).driftEntry ?? 'handbrake';
    const entryKind = entryKind0 === 'clutch' && st.sty.swap ? 'handbrake' : entryKind0;
    const dSide = st.sty.side, out = -dSide * beta;
    const entering = driftTurn && st.sty.en <= ENTRY_MAX && dSide !== 0 && canDrive && REARS.some(drives) && out < 2 * asked;
    // (From the handbrake's pull; the other ways from the moment the rear lets go.)
    if (entering && st.sty.onset === Infinity && (entryKind === 'handbrake' || out > SLIDE_BETA)) st.sty.onset = st.sty.en;
    const t0 = st.sty.onset;
    const commitTo = held ? held.beta : 0;
    const committed = entering ? commitTo * Math.max(0, Math.min(1, (st.sty.en - t0) / ENTRY_RAMP)) : 0;
    const bAim = entering && committed > out ? -dSide * committed : holding ? beta : 0;
    st.drift.b += (bAim - st.drift.b) * Math.min(1, h / SLIDE_FEEL);
    const bx = catches && u >= KINEMATIC_SPEED ? beta - Math.max(-SLIDE_BETA, Math.min(SLIDE_BETA, beta)) : 0;
    st.slide.b += (bx - st.slide.b) * Math.min(1, h / SLIDE_FEEL);
    const sliding = Math.abs(st.slide.b) > SLIDE_PEDALS;
    st.slide.since = sliding ? 0 : st.slide.since + h;
    // D1: the slide the throttle is eased for — the felt one, or where the sideslip is heading (past a normal turn's, its
    // growth SLIDE_LEAD on: the rear stepping out is felt as it starts), else the last one fading out at SLIDE_PEDALS per
    // SLIDE_BACK.
    const dB = h > 0 && st.slide.pb !== undefined ? (beta - st.slide.pb) / h : 0;
    st.slide.pb = beta;
    st.slide.r = (st.slide.r ?? 0) + (dB - (st.slide.r ?? 0)) * Math.min(1, h / SLIDE_RATE_FEEL);
    const slideAhead = catches && u >= KINEMATIC_SPEED ? Math.max(0, Math.abs(beta + st.slide.r * SLIDE_LEAD) - SLIDE_BETA) : 0;
    st.slide.m = Math.min(SLIDE_PEDALS, Math.max(Math.abs(st.slide.b), slideAhead, (st.slide.m ?? 0) - (h * SLIDE_PEDALS) / SLIDE_BACK));
    const yawX = (holding || (catches && u >= KINEMATIC_SPEED && (sliding || st.slide.since < SLIDE_BACK))) ? SLIDE_YAW * (s.w[2] - u * lineK(w.total)) : 0;
    kapNow = kap;
    let cmd = Math.atan(L * kap) + (st.K * (u * u * kap - grav)) / G + st.slide.b + st.drift.b - yawX;
    if (holding && held && u > KINEMATIC_SPEED) {
      // S11: a steady drift held by the front tires' slip angle: the yaw rate the path wants (the line's curvature at the
      // look-ahead point, as above, times the speed) — no more than what keeps the sideslip closing on the angle aimed for
      // at DRIFT_BETA_RATE (the motion turning with the tires' side force, Σ F_y ÷ m u: faster than the drift holds, the
      // line goes wide rather than the car spin) — closed on at DRIFT_YAW_RATE; the fronts' side force that gives that yaw
      // acceleration with the rears' side force now (I_z ≈ m a b); the slip angle for it from theirs now (their force per
      // radian) and the wheels steered to it from the front axle's direction of motion (no lag: the driver feels it).
      const FyR = REARS.reduce((a2, id) => a2 + T[id].fy, 0), FyAll = CORNER_IDS.reduce((a2, id) => a2 + T[id].fy, 0);
      const rBeta = FyAll / (mass * Math.max(u, 0.5)) + DRIFT_BETA_RATE * (beta - -holdTurn * held.beta);
      const rNow = s.w[2], rDes = holdTurn * Math.min(holdTurn * Math.max(u, 0) * kap, holdTurn * rBeta);
      const FyF = (mass * aCg * bCg * -DRIFT_YAW_RATE * (rNow - rDes) + bCg * FyR) / aCg;
      const fyNow = FRONTS.reduce((a2, id) => a2 + T[id].fy, 0), slipNow = (T.FL.slip + T.FR.slip) / 2;
      const capY = FRONTS.reduce((a2, id) => a2 + Math.max(1e-6, T[id].capY), 0);
      const per = Math.abs(slipNow) > 0.005 && fyNow * slipNow > 0 ? Math.max(fyNow / slipNow, capY / DRIFT_FRONT_SLIP) : capY / DRIFT_FRONT_SLIP;
      const alpha = Math.max(-DRIFT_FRONT_SLIP, Math.min(DRIFT_FRONT_SLIP, Math.max(-0.95 * capY, Math.min(0.95 * capY, FyF)) / per));
      cmd = Math.atan2(on.v + aCg * rNow, Math.max(u, 0.5)) + alpha;
    }
    if (st.fresh) {
      const rk = rackFor(table, cmd);
      Object.assign(st, { delta: effAt(table, rk.rack, cmd), rack: rk.rack, cmd: rk.needed, atLock: rk.atLock, want: cmd, fresh: false });
    } else if (levers && sys) {
      // Round 21, V2: the tires' torque on the steering wheel now, and how fast the driver (with any assist) can turn it
      // each way against it — in road-wheel terms for the hands' step (+ rack turns the effective angle by the table's sign).
      // (Round 24, W7: with several Power steering nodes, each assist against its own corners' torque.)
      const per: Partial<Record<CornerId, number>> | undefined = p.steering?.assist ? {} : undefined;
      const tq = tireSteerTorque(levers, p, st.rack, T, wheelAngles(table, st.rack, st.delta), s.o, tp, per);
      const groups = per ? steerGroups(levers, p, per, sys) : null;
      const lim = groups ? steerLimitBy(sys, groups, u) : steerLimit(sys, tq, u);
      const k = roadPerWheel(table, p, st.rack) || 1e-6;
      const sgn = effSign;
      const toEff = { up: (sgn > 0 ? lim.up : lim.down) * k, down: (sgn > 0 ? lim.down : lim.up) * k, pushed: lim.pushed * sgn, back: lim.back * k };
      const before = st.delta, wantRate = Math.max(-(o.rate ?? 0.9), Math.min(o.rate ?? 0.9, (cmd - st.delta) / (o.lag ?? 0.05)));
      steerStep(table, st, cmd, h, o, toEff);
      const got = (st.delta - before) / h;
      // The driver's torque: to hold, or to turn the wheel as fast as it went (the friction against the motion).
      const wSw = Math.abs(got) / k, dir = Math.sign(got) * sgn;
      const drv = lim.pushed ? sys.driverTorque : dir === 0 ? lim.hold : groups ? driverFor(sys, groups, dir, wSw, u) : driverShare(sys, sys.friction - dir * tq, wSw, u);
      st.steerFx = { tires: tq, driver: drv, share: drv / Math.max(sys.driverTorque, 1e-6), limited: !!lim.pushed || Math.abs(got - wantRate) > 0.02 + 0.05 * Math.abs(wantRate), pushed: !!lim.pushed };
    } else steerStep(table, st, cmd, h, o);
    const steer = wheelAngles(table, st.rack, st.delta);

    // The pedals. The target: the segment's plan here (or its v0 → v1 profile).
    const i = Math.min(Math.max(on.segment, 0), segments.length - 1);
    const sg = segments[i];
    const note: DriverNote = { target: 0, set: 0, force: 0, held: false, lifted: false, slowed: false, tech: null };
    if (!sg) return { drive: { steer }, on, note };
    const sIn = Math.min(Math.max(on.s, 0), sg.distance);
    const planned = sg.plan && sg.plan.s.length > 1 ? planAt(sg.plan, sIn) : null;
    const aProf = sg.distance > 0 ? (sg.v1 * sg.v1 - sg.v0 * sg.v0) / (2 * sg.distance) : 0;
    const vSet = planned ? Math.max(0.1, planned.v) : Math.sqrt(Math.max(0.01, sg.v0 * sg.v0 + 2 * aProf * sIn));
    const aSet = planned ? planned.a : aProf;
    /** The set speed and its rate a distance into segment k (on into the ones after it). */
    const setNear = (k: number, x: number): { v: number; a: number } => {
      while (k < segments.length - 1 && x > segments[k]!.distance) { x -= segments[k]!.distance; k++; }
      const g = segments[k]!;
      x = Math.min(Math.max(x, 0), g.distance);
      if (g.plan && g.plan.s.length > 1) { const q = planAt(g.plan, x); return { v: Math.max(0.1, q.v), a: q.a }; }
      const aP = g.distance > 0 ? (g.v1 * g.v1 - g.v0 * g.v0) / (2 * g.distance) : 0;
      return { v: Math.sqrt(Math.max(0.01, g.v0 * g.v0 + 2 * aP * x)), a: aP };
    };
    const gNow = slopeAt(on.total);
    const gradeF = pulled * G * Math.sin(gNow), res = resist(Math.max(u, 0));
    note.set = vSet;
    const brake: Partial<Record<CornerId, number>> = {};
    let driveF: Partial<Record<CornerId, number>> = {};
    if (o.exact) {
      // Hold exactly: a stiff speed control; the tires give what they can. (Eased across a step in the set speeds.)
      const cap = stepCap(i, on.total, sIn);
      const vX = Math.min(vSet, cap.v), aX = cap.v < vSet ? cap.a : aSet;
      note.target = vX;
      const Ft = pulled * (aX + 8 * (vX - u)) + gradeF + res;
      note.force = Ft;
      if (Ft > 0 && canDrive) shareOut(Ft, 'drive', T, [], driveF);
      else if (Ft < 0 && canBrake) shareOut(-Ft * (1 - tShare), 'brake', T, [], brake);
      steerBraking(brake, T, on.total, note, { u, beta, yaw: s.w[2] ?? 0, Ft, driveMax: canDrive ? along('drive', T, []) : 0 });
      return { drive: { steer, drive: driveF, brake, ...trailerBraking(Ft) }, on, note };
    }
    // Never aiming above what the tires can corner (0.95 μ g / κ) here, or than they can still brake down to for a
    // tighter bend up to 40 m ahead (to its exact start: the course's pieces, not samples, so the target falls smoothly);
    // following that braking curve, its own deceleration is the driver's feed-forward (on the car's own speed the
    // 1.5 / s correction alone lags a falling target by a / 1.5: 5 m/s at 0.8 g).
    // O10: the feet take PEDAL_LEAD to answer, so the driver reads the plan's slowing that far ahead and starts it that
    // much sooner (its rate, as feed-forward: the speed aimed at stays the plan's where the car is — read ahead, it stayed
    // 2 m/s under the car all through a braking zone and the driver braked past the grip).
    const lead = o.feet === false ? 0 : PEDAL_LEAD * Math.max(u, 0);
    const soon = lead > 0 ? setNear(i, sIn + lead) : null;
    const vS = vSet, aS = soon && soon.a < aSet ? soon.a : aSet;
    let cap = Infinity, ahead = false;
    // (On the line: its curvature every metre up to 40 m ahead.)
    if (line) for (let d = 0; d <= 40; d += 1) {
      const kd = Math.abs(lineK(on.total + d));
      if (!(kd > 1e-6)) continue;
      const v = Math.sqrt((0.95 * muEst * G) / kd + 2 * aBrake * d);
      if (v < cap) { cap = v; ahead = d > 0; }
    }
    else for (let k = Math.max(0, pieceOf(on.total)); k < pieces.length; k++) {
      const d = Math.max(0, pieces[k]!.total0 - on.total);
      if (d > 40) break;
      const kd = Math.abs(pieces[k]!.c);
      if (!(kd > 1e-6)) continue;
      const v = Math.sqrt((0.95 * muEst * G) / kd + 2 * aBrake * d);
      if (v < cap) { cap = v; ahead = d > 0; }
    }
    const vT = Math.min(vS, cap);
    note.target = vT;
    note.slowed = vT < vS - 0.05;
    const aT = note.slowed && ahead ? Math.min(aS, -aBrake) : note.slowed ? Math.min(aS, 0) : aS;
    let aCmd = aT + 1.5 * (vT - u);
    // Running wide (toward the outside of the turn): lift / brake to tighten it.
    const kNow = lineK(on.total);
    const room = o.room?.[i];
    // O10: a lift rule, once on, holds the throttle off (no braking) until the car is LIFT_BAND inside where it began.
    const P = (st.pedal ??= { F: NaN, side: 0, off: Infinity, line: false, edge: false });
    let offThrottle = false;
    const band = o.feet === false ? 0 : LIFT_BAND;
    const gradual = o.lineEase !== false;
    let edgeEase = 0, over = 0;
    if (room !== undefined) {
      // O8: by the room left to the track's edge, a moment ahead (the car's center across the road then).
      const eP = on.eY + Math.hypot(u, on.v) * Math.sin(chi) * WIDE_LOOK;
      const side = Math.sign(eP), spare = room - Math.abs(eP);
      const outside = Math.abs(kNow) < WIDE_STRAIGHT || -Math.sign(kNow) === side;
      if (gradual) {
        // (The inside of a bend doesn't count, coming in as the bend straightens to WIDE_STRAIGHT.)
        const counts = -Math.sign(kNow) === side ? 1 : 1 - ramp(Math.abs(kNow), WIDE_STRAIGHT / 2, WIDE_STRAIGHT);
        edgeEase = counts * ramp(WIDE_MARGIN + EDGE_EASE - spare, 0, EDGE_EASE);
        over = counts * Math.max(0, WIDE_MARGIN - spare);
      }
      P.edge = !gradual && outside && !sliding && spare < WIDE_MARGIN + (P.edge ? band : 0);
      if (P.edge) {
        if (spare < WIDE_MARGIN) aCmd = Math.min(aCmd, -G * Math.min(0.5, 0.15 + (WIDE_MARGIN - spare)));
        offThrottle = true; note.lifted = true;
      }
    } else P.edge = false;
    // Wide of the line with a tire at its grip (the car can't turn more): lift to tighten it, as before O8. With grip in
    // hand being off the line is the driver's error, and the room to the edge is used. (O10: once lifting, the throttle
    // stays off without the grip test — lifting takes the tires off their limit, and the test flicked the rule off and on
    // every few steps — but it brakes only at the grip: braking keeps the tires at it, and the user's car, held on the
    // brakes 1.8 m wide on *Balanced*, slowed to a crawl.)
    const useMax = Math.max(...CORNER_IDS.map((id) => (T[id].load > 0 ? Math.hypot(T[id].capX > 1e-6 ? T[id].fx / T[id].capX : 0, T[id].capY > 1e-6 ? T[id].fy / T[id].capY : 0) : 0)));
    const wide = Math.abs(kNow) > 1e-6 ? -Math.sign(kNow) * (on.eY - lineN(w.total)) : 0;
    const atLimit = room === undefined || useMax > WIDE_AT_LIMIT;
    // (Round 21: not at a crawl — there lifting tightens nothing, and the Visceral 2, braked to a stop 1.5 m wide on a
    // drift turn, sat there with the throttle held off until the run called it stuck.)
    P.line = !gradual && !sliding && u > LINE_CRAWL && (P.line && band > 0 ? wide > 0.25 - band : wide > 0.25 && atLimit);
    if (P.line) {
      if (wide > 0.25 && atLimit) aCmd = Math.min(aCmd, -G * Math.min(0.5, 0.15 + (wide - 0.25)));
      offThrottle = true; note.lifted = true;
    }
    let Ft = sg.coast ? 0 : pulled * aCmd + gradeF + res;
    if (offThrottle && o.feet !== false) Ft = Math.min(Ft, 0);
    // L7: how much of the push is eased off for running wide, and the braking past that (a slide's own easing first: no
    // braking then).
    let easeBrake = 0;
    if (gradual) {
      const g = room === undefined ? 1 : ramp(useMax, LINE_GRIP_FROM, WIDE_AT_LIMIT), crawl = ramp(u, LINE_CRAWL, 2 * LINE_CRAWL);
      const calm = catches ? 1 - (st.slide.m ?? 0) / SLIDE_PEDALS : 1;
      const now = Math.max(edgeEase, g * ramp(wide, LINE_EASE_FROM, LINE_WIDE)) * crawl;
      st.ease = Math.max(now, (st.ease ?? 0) - h / LINE_EASE_BACK);
      easeBrake = pulled * G * Math.min(0.5, LINE_BRAKE * Math.max(over, g * Math.max(0, wide - LINE_WIDE))) * crawl * calm;
      note.lifted = st.ease > 0.5;
    }

    // The driving styles.
    const kAhead = lineK(on.total + 0.3 * Math.max(u, 0));
    // The side force of the bend under the car, shared by the loads (what the grip left is counted after; before a bend
    // its braking curve counts on the braking: none is held back for the bend ahead).
    const sumLoad = CORNER_IDS.reduce((a, id) => a + Math.max(0, T[id].load), 0);
    const Fy = mass * Math.max(u, 0) ** 2 * Math.abs(kNow);
    for (const id of CORNER_IDS) need[id] = sumLoad > 0 ? (Fy * Math.max(0, T[id].load)) / sumLoad : 0;
    const turnNow = Math.abs(kAhead) > 1 / 120 ? Math.sign(kAhead) : 0;
    const sv = sg.styleValues ?? DEFAULT_STYLE_VALUES;
    const asked0 = dPlan && !held ? 'handbrake' : sv.driftEntry ?? 'handbrake';
    const aimAngle = held ? held.beta : (sv.driftAngle * Math.PI) / 180;
    // (S11: the speed the drift is held at: the steady drift's, within the plan.)
    const vAim = held ? Math.min(vS, held.v) : vS;
    const turnStart = driftTurn && u > 5 && turnNow !== 0 && turnNow !== st.sty.turn;
    // (V5: a kick that can't fit the lock's catch — at the turn's start, at the speed then — swapped for the handbrake.)
    if (turnStart) st.sty.swap = asked0 === 'clutch' && kickShare(u * u * Math.abs(kAhead), L, held?.catch) < KICK_MIN;
    const kind = asked0 === 'clutch' && st.sty.swap ? 'handbrake' : asked0;
    if (turnStart) {
      if (kind === 'handbrake') st.sty.hb = Math.max(0, sv.handbrake);
      if (st.sty.swap) note.kickSwap = true;
      st.sty.en = 0; st.sty.side = turnNow; st.sty.onset = Infinity; st.sty.kicked = false;
    } else if (st.sty.en < Infinity) st.sty.en += h;
    if (turnNow === 0 && st.sty.en > ENTRY_MAX) { st.sty.en = Infinity; st.sty.side = 0; }
    st.sty.turn = turnNow;
    // (S11: the rear's swing read ahead — the sideslip it will reach ENTRY_LEAD s on at the yaw rate past the path's — and
    // the handbrake let go, a clutch kick ended, once that reaches the angle aimed for.)
    const yawOut = st.sty.side !== 0 ? -st.sty.side * beta : 0, yawAhead = st.sty.side !== 0 ? st.sty.side * (s.w[2] - u * lineK(on.total)) : 0;
    const swing = yawOut + yawAhead * ENTRY_LEAD;
    if (driftTurn && held && st.sty.hb > 0 && st.sty.side !== 0 && yawOut + yawAhead * HB_LEAD >= aimAngle) st.sty.hb = 0;
    const hbOn = driftTurn && st.sty.hb > 0 && hbIds.length > 0;
    const cut = hbOn ? hbIds.filter(drives) : [];
    const llOn = sg.style === 'drag' && !st.sty.llDone && canDrive && REARS.some(drives) && FRONTS.some(brakes)
      && (st.sty.ll > 0 || (on.segment === 0 && on.s <= 0.5 && u <= 0.5));
    if (llOn && st.sty.ll <= 0) st.sty.ll = Math.max(0, sv.lineLock);
    const driveMax = canDrive ? Math.min(along('drive', T, cut), power ? power(Math.max(u, 0)) : Infinity) : 0;
    const brakeMax = canBrake ? along('brake', T) / (1 - tShare) : 0;
    const want = Ft;
    Ft = Math.max(-brakeMax, Math.min(driveMax, Ft));
    if (gradual && !sg.coast) Ft = Ft > 0 ? Math.max(-brakeMax, Ft * (1 - (st.ease ?? 0)) - easeBrake) : Math.min(Ft, Math.max(-brakeMax, -easeBrake));
    // O6: sliding, a steady throttle — enough to hold the speed (the grade, the drag) — and no braking (braking to hold the
    // speed down a slope, the user's car on Hills spun: 83°, where coasting caught the slide); after it the push comes
    // back over SLIDE_BACK seconds.
    const neutral = canDrive && !sg.coast ? Math.max(0, Math.min(gradeF + res, power ? power(Math.max(u, 0)) : Infinity)) : 0;
    // S9: the entry's pedals (the handbrake's below): the clutch's jolt, powering over.
    const rearCap = REARS.filter(drives).reduce((a, id) => a + Math.max(0, T[id].capX), 0);
    const pw = rearPower ? rearPower(Math.max(u, 0)) : Infinity;
    const outNow = -st.sty.side * beta;
    const inEntry = driftTurn && !o.exact && st.sty.side !== 0 && canDrive && REARS.some(drives);
    let entryTech: DriverNote['tech'] = null;
    if (inEntry && kind === 'clutch' && st.sty.en < CLUTCH_TIME && swing < aimAngle) {
      // (V5: within the share of the rears' grip whose swing the lock catches, at the turn's side acceleration now.)
      const full = Math.min(DRIFT_SPIN * rearCap, CLUTCH_KICK * pw), fit = kickShare(u * u * Math.abs(kNow), L, held?.catch) * rearCap;
      Ft = Math.min(full, fit);
      if (fit < full) note.kickSized = true;
      entryTech = 'clutch';
    }
    else if (inEntry && kind === 'power' && st.sty.en < POWER_TIME && st.sty.onset === Infinity && swing < aimAngle / 2) { Ft = Math.min(DRIFT_SPIN * rearCap, pw); entryTech = 'power'; }
    if (entryTech) { note.tech = entryTech; if (!st.sty.kicked) { note.entry = true; st.sty.kicked = true; } }
    // (S11: a drift lost — the rear back in line — with the car faster than the plan, or one that never got going — the rear
    // out less than half the angle — with it DRIFT_OVER × faster: the pedals' own, braking for it.)
    else if (holding && !o.exact && !(held && u > vS && (-holdTurn * beta < SLIDE_BETA / 2 || (u > DRIFT_OVER * vS && -holdTurn * beta < aimAngle / 2)))) {
      // R12c: the drift held by the throttle: the angle short of the one asked (the car moving outward of where it points).
      // (Past the rears' grip — they spin, and a spinning tire holds less to the side: that is what swings the rear out —
      // up to DRIFT_SPIN times it, within the powertrain. Powering over into the turn, before the handbrake, only sent
      // the cars in faster: the handbrake starts the slide.)
      // (S11: with a drift aimed for, the angle read HOLD_LEAD s ahead at the yaw rate past the line's: the throttle eased
      // as the rear swings out toward the angle, and back on as it swings in, before it gets there.)
      const short = aimAngle - (-holdTurn * beta + (held ? holdTurn * (s.w[2] - u * lineK(on.total)) * HOLD_LEAD : 0));
      const spinMax = Math.min(rearPower ? rearPower(Math.max(u, 0)) : Infinity, DRIFT_SPIN * REARS.filter(drives).reduce((a, id) => a + Math.max(0, T[id].capX), 0));
      // (No faster than DRIFT_OVER × the plan: the throttle sets the angle, not the speed — given more, the cars sped up
      // and ran off the outside.)
      const top = u > DRIFT_OVER * vS ? neutral : spinMax;
      if (held) {
        // S11: the steady drift's push, scaled by the angle still short (DRIFT_PUSH_GAIN × the share short: none past 1.5×
        // the angle, at most DRIFT_PUSH_MAX of it), with no cap by the speed: the throttle holds the angle, the steering the
        // yaw and the front brakes the speed (below).
        Ft = Math.max(0, Math.min(spinMax, neutral + (held.push - held.resist) * Math.max(0, Math.min(DRIFT_PUSH_MAX, 1 + (DRIFT_PUSH_GAIN * short) / held.beta))));
        // (Past the angle with the steering at its lock: off the throttle, the rears gripping again to catch it.)
        if (short < 0 && st.atLock) Ft = 0;
      } else Ft = Math.max(0, Math.min(top, neutral + pulled * G * DRIFT_GAIN * short));
      // (S11: faster than the drift holds — a kick gave it speed — the left foot on the front brakes scrubs it,
      // DRIFT_SCRUB per m/s over, within the grip the fronts have left from holding the nose in; braking on the pedal
      // instead took the push off and the rears gripped again, the car running wide at the speed it had.)
      if (held && u > vAim && -holdTurn * beta > SLIDE_BETA) {
        const fb = FRONTS.filter(brakes);
        const left = fb.reduce((a, id) => a + Math.max(0, T[id].capX), 0) * Math.sqrt(Math.max(0, 1 - Math.min(1, held.frontUse) ** 2));
        const Fb = Math.min(DRIFT_SCRUB * pulled * G * (u - vAim), left);
        if (Fb > 0) { for (const id of fb) brake[id] = Fb / fb.length; note.tech = 'lfb'; }
      }
      // (Reported while the rear is out past a normal turn's sideslip.)
      if (-holdTurn * beta > SLIDE_BETA) note.drift = beta;
    } else if (sliding && !o.exact) { Ft = neutral; note.slide = true; }
    // D1: the push above the steady throttle eased by the slide as it starts (none at a normal turn's sideslip, all of it
    // at SLIDE_PEDALS) and back as it fades; before D1 it was held to the catch, then back over SLIDE_BACK.
    else if (Ft > neutral && o.slideEase !== false) Ft = neutral + (Ft - neutral) * (1 - (st.slide.m ?? 0) / SLIDE_PEDALS);
    else if (Ft > neutral && st.slide.since < SLIDE_BACK) Ft = neutral + (Ft - neutral) * (st.slide.since / SLIDE_BACK);
    note.force = Ft;
    if (llOn) {
      // The line-lock: the front brakes held at their grip, the driven rears pushed up to theirs (the burnout); the car stays.
      const fronts = FRONTS.filter(brakes);
      const hold = fronts.reduce((a, id) => a + Math.max(0, T[id].capX), 0);
      const Dl = Math.min(along('drive', T, FRONTS), rearPower ? rearPower(0) : Infinity, hold);
      for (const id of fronts) brake[id] = Math.max(0, T[id].capX);
      shareOut(Dl, 'drive', T, FRONTS, driveF);
      st.sty.ll -= h; note.tech = 'll'; note.force = 0; P.F = NaN;
      if (st.sty.ll <= 0) st.sty.llDone = true;
      return { drive: { steer, drive: driveF, brake }, on, note };
    }
    if (hbOn) {
      // The handbrake pulled hard (twice the rears' grip: they lock and slide, the rear lets go); no pedal braking; a
      // powered front may still pull. (W5: on the corners wired to it.)
      for (const id of hbIds) brake[id] = 2 * Math.max(0, T[id].capX);
      if (Ft > 0) shareOut(Ft, 'drive', T, cut, driveF);
      st.sty.hb -= h; note.tech = 'hb'; P.F = NaN;
      return { drive: { steer, drive: driveF, brake }, on, note };
    }
    note.held = !sg.coast && Math.abs(Ft - want) > 0.02 * mass * G;
    // O10: the feet, toward that (left-footed in a rally segment: no move between the pedals).
    Ft = feet(Ft, h, sg.style === 'rally');
    note.force = Ft;
    if (Ft >= 0) driveF = shareOut(Ft, 'drive', T);
    else {
      let extra = 0;
      if (sg.style === 'rally' && Ft < -0.05 * mass * G && canDrive) {
        // Left-foot braking into a turn or a crest: the throttle kept on (a share of the braking, 30 % by default), the
        // brakes that much more.
        const turnSoon = [0, 5, 10, 15, 20, 25, 30].some((d) => Math.abs(kappaAt(on.total + d)) > 1 / 150);
        const crestSoon = slopeAt(on.total + 20) - slopeAt(on.total) < -0.05;
        if (turnSoon || crestSoon) extra = Math.min(Math.max(0, sv.leftFoot) * -Ft, driveMax);
        if (extra > 0) { note.tech = 'lfb'; driveF = shareOut(extra, 'drive', T); }
      }
      shareOut(-Ft * (1 - tShare) + extra, 'brake', T, [], brake);
    }
    steerBraking(brake, T, on.total, note, { u, beta, yaw: s.w[2] ?? 0, Ft, driveMax });
    return { drive: { steer, drive: driveF, brake, ...trailerBraking(Ft) }, on, note };
  };

  /**
   * Round 24, W10: the steering brake (the user: "used proportionally to the amount of turning after a certain angle of
   * turning"). Past its share of the rack's travel to the lock, the corner of its own on the inside of the turn is braked,
   * from nothing there to its grip at the lock. Only when turning into the line's bend (not countersteering a slide).
   */
  function steerBraking(brake: Partial<Record<CornerId, number>>, T: Record<CornerId, WorldTire>, total: number, note: DriverNote, now: { u: number; beta: number; yaw: number; Ft: number; driveMax: number }) {
    if (!sBrakes.length || table.ideal || table.none || !(table.limit > 0)) return;
    const frac = Math.min(1, Math.abs(st.rack) / table.limit);
    const side = Math.sign(st.delta);
    if (side === 0) return;
    const bend = kappaAt(total), into = Math.abs(bend) > 1e-4 && Math.sign(bend) === side;
    // W11: the signals, when a steering brake's Pull is wired (worked out once a step).
    const sig = sBrakes.some((b) => b.pull) && p.signals?.length ? evalSignals(p.signals, signalFrame(T, frac, now)) : null;
    let most = 0;
    for (const b of sBrakes) {
      let amt: number;
      // (Its Pull wired: how hard is what reaches it, 0–1 — the user's own rule, on the inside wheel of the way it steers.)
      if (b.pull) amt = Math.min(1, Math.max(0, sig?.get(b.pull) ?? 0));
      else { if (!into || frac <= b.from) continue; amt = Math.min(1, (frac - b.from) / (1 - b.from)); }
      if (!(amt > 0)) continue;
      for (const id of b.corners) if (isLeft(id) === side > 0) { brake[id] = Math.max(brake[id] ?? 0, amt * Math.max(0, T[id].capX)); most = Math.max(most, amt); }
    }
    if (most > 0) note.steerBrake = most;
  }
  /** W11: the car now, as the signal nodes read it (+ to the left; the pedals as shares of the most they ask). */
  function signalFrame(T: Record<CornerId, WorldTire>, frac: number, now: { u: number; beta: number; yaw: number; Ft: number; driveMax: number }): SignalFrame {
    const f = zeroFrame();
    const sgn = Math.sign(st.delta) || 1;
    f.speed = Math.max(0, now.u) * 3.6;
    f.steerLock = sgn * frac * 100;
    f.roadSteer = st.delta * (180 / Math.PI);
    f.steerWheel = p.steering ? sgn * Math.abs(steeringWheelAngle(st.rack, p.steering)) : f.roadSteer;
    f.throttle = now.Ft > 0 && now.driveMax > 0 ? Math.min(1, now.Ft / now.driveMax) : 0;
    f.brake = now.Ft < 0 ? Math.min(1, -now.Ft / Math.max(1, muEst * mass * G)) : 0;
    f.latG = CORNER_IDS.reduce((a, id) => a + T[id].fy, 0) / (mass * G);
    f.lonG = CORNER_IDS.reduce((a, id) => a + T[id].fx, 0) / (mass * G);
    f.yaw = now.yaw * (180 / Math.PI);
    f.sideslip = now.beta * (180 / Math.PI);
    for (const id of CORNER_IDS) { f.slip[id] = T[id].slip * (180 / Math.PI); f.load[id] = T[id].load; }
    return f;
  }

  return { st, table, locate: onCourse, command };
}
