/**
 * Ride over time (Phase B): the whole car driven through a test as a dynamic system with 7 degrees of
 * freedom — body heave h, roll φ and pitch θ, and each corner's wheel travel q — integrated in time
 * (docs/MATH.md § Tests, Phase B).
 *
 *   M(x)·ẍ = Q(x, ẋ, t)
 *
 * Q uses the same forces as the steady solve (vehicle.ts): tire forces at the contacts (vertical from the
 * tire model at the road height under each wheel, plus tire damping; lateral / braking / drive from the
 * segment's accelerations, shared as in the steady solve), weight and the steady inertia of every mass,
 * springs, bump stops and anti-roll bars along each travel (virtual work), plus the dampers:
 * −c·(dL/dq)²·q̇ with c = bump rate while the damper shortens, rebound rate while it extends.
 * M comes from the kinetic energy of the sprung body (mass at its CG, roll and pitch inertia about it)
 * and the four unsprung masses moving with the body and along their wheel paths.
 *
 * The road comes in at the car's speed: each wheel follows the rough surface / bumps at its own position.
 * Accelerations change smoothly over a short ramp at segment boundaries (the driver steers / brakes
 * in). Travel limits are hard stops. RK4 with a fixed step; frames are recorded at `hz` and checked with
 * the pass rules like steady states.
 *
 * With `handling` (Phase C, handling.ts) a driver steers the car along the path: each tire's side force
 * comes from its slip angle, the car yaws and slides, and the lateral acceleration the ride model feels is
 * what the tires actually give (not the path's u²/R). New checks: distance off the line and sideslip.
 */
import { assembleVehicle, vehicleInputOf, type VehicleProblem, type AssembledVehicle } from '../optimize/vehicle';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import {
  CORNER_IDS, isFront, placement, poseFns, forceSetup, solveVehicle, tireForcesFor, bodyResidual, cornerWork, cornerResult,
  capacities, gripSummary, sprungProperties, NO_SHARED, damperForce, tirePressure, isLeft,
  type CornerId, type ChassisPose, type CornerResult, type CornerStatus, type VehicleCorner, type VehicleResult, type TireCaps, type Overlap,
} from '../vehicle/vehicle';
import { solveLinear } from '../math/linalg';
import { tireTable, rimDamping } from './tireTable';
import { localPatch } from '../tire/geometry';
import { tireForce } from '../tire/model';
import { segmentLatG, roadEffective, G, type RoadState, gradeAlong, heightAlong, horizAlong } from './segments';
import { wheelHeights, roadHeight } from './road';
import { groundPlane } from '../vehicle/frame';
import { aeroForces } from '../vehicle/aero';
import { swayTrailer, newSwayState, coupleTrailer, stepTrailer, followTrailer, swayOf, type SwayState } from './trailerSway';
import { classifyState, worstSeverity, PROFILES, laneShare, type Finding, type CheckProfile } from './checks';
import { steerForTurn, steeringWheelAngle, type SteerNeed } from './steer';
import {
  handlingCar, handlingForces, stepHandling, driverCommand, wheelAngles, rackFor, effAt, kinematicForces, slipUse, handlingGrip,
  KINEMATIC_SPEED, type HandlingState, type HandlingForces, type TireNow, type DriverSpec, type SteerTable,
} from './handling';
import { planAt, planAtTime, planDuration } from './plan';
import { stateFacts, frameFacts, slipDifference, dimsOf, powertrainForce, type PlaybackFrame, type TestSegmentSpec } from './run';
import { steeringEffort } from '../suspension/steeringEffort';
import { steeringLoads } from '../suspension/steering';
import { characteristics } from '../suspension/characteristics';
import { inputPerRev } from './steer';
import { vec3, sub, dot, cross, normalize } from '../math/vec3';
import { WheelSpin, wheelGroundSpeeds } from './wheelSpin';

export interface RideOptions {
  /** Time step, s (default 2 ms). */
  dt?: number;
  /** Frames per second recorded (default 25). */
  hz?: number;
  /** Time over which accelerations change at a segment boundary, s (default 0.3). */
  ramp?: number;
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
  stopWhen?: (segment: number, findings: Finding[]) => boolean;
  /** Time between recorded frames, s (default from the test's length); a resumed run keeps its checkpoint's. */
  frameDt?: number;
  /**
   * Each frame as it is recorded, with its index in the whole run (a resumed run counts on from its checkpoint):
   * round 10, L4 — the playback shows the run while it computes.
   */
  onFrame?: (frame: PlaybackFrame, index: number) => void;
}

/** The car's whole state at the start of a segment (opaque), to resume a ride from there. */
export interface RideCheckpoint {
  segment: number;
  /** Frames recorded before it (over the whole run). */
  frameCount: number;
  frameDt: number;
  state: unknown;
}

/** Whether the rear wheels are powered (the handbrake note: the clutch goes in). */
const cut0 = (p: VehicleProblem) => (['RL', 'RR'] as const).some((id) => (p.settings[id]?.drive ?? 'none') !== 'none');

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
  /** How long each segment took as driven, s (with the pedal driver: until its distance was covered). */
  times?: (number | undefined)[];
  /** Round 5: what the driver did with both pedals (or the handbrake) in each segment, by the driving style. */
  technique?: (string | undefined)[];
  /** The run ended early: the car went off course or spun (round 4, F25) — in this segment, at this time. */
  ended?: RideEnd;
}

/** Where and why a run ended before the end of the test (did not finish). */
export interface RideEnd { segment: number; t: number; why: 'offCourse' | 'spun' | 'rolledOver' | 'stuck'; text: string }

/**
 * Off course / spun (round 4, F25): with the driver steering, the run ends — did not finish — when the car's
 * center is more than OFF_COURSE_WIDTHS of its own width off the line (and at least one width past the pass
 * rules' lane), or it points more than SPUN_ANGLE away from the path (across it or back). Past that the planar
 * model (made for moderate sliding, its sideslip held at ≈ 40°) and a driver steering at full lock toward a
 * line metres away mean nothing: the run used to go on, the car weaving or crawling backwards far from the course.
 */
export const OFF_COURSE_WIDTHS = 2;
export const SPUN_ANGLE = Math.PI / 2;

/** How far off the line (m) the car may go before it is off course, for a lane (share of its width, 2 = 200 %). */
export const offCourseLimit = (carWidth: number, lane: number) => Math.max(OFF_COURSE_WIDTHS * carWidth, ((lane - 1) / 2) * carWidth + carWidth);

/** Off course or spun now (null: still on it). `ePsi`: the car's heading from the path's (rad). */
export function offCourseOf(eY: number, ePsi: number, limit: number): { why: 'offCourse' | 'spun'; text: string } | null {
  const turned = Math.abs(ePsi);
  if (turned > SPUN_ANGLE) return { why: 'spun', text: `Spun: the car turned ${(turned * DEG).toFixed(0)}° from the path${turned > Math.PI ? ' (around)' : ' (across it / backwards)'}, ${Math.abs(eY).toFixed(1)} m off the line` };
  if (Math.abs(eY) > limit) return { why: 'offCourse', text: `Off course: ${Math.abs(eY).toFixed(1)} m ${eY > 0 ? 'left' : 'right'} of the line (more than ${limit.toFixed(1)} m), turned ${(turned * DEG).toFixed(0)}° from the path` };
  return null;
}

/**
 * A resumed run (from segment `from`) joined to the run it resumed: what came before `from` from the old one,
 * the rest from the new one (its metrics: they carry on from the checkpoint). Segments past where the new
 * one stopped have no findings or checkpoints yet.
 */
export function joinRide(prev: RideRun, next: RideRun, from: number): RideRun {
  if (from <= 0) return next;
  const n = Math.max(prev.findings.length, next.findings.length);
  const cut = next.checkpoints?.[from]?.frameCount ?? prev.checkpoints?.[from]?.frameCount ?? prev.frames.length;
  const cps = Array.from({ length: n + 1 }, (_, i) => (i < from ? prev.checkpoints?.[i] : next.checkpoints?.[i]));
  return {
    frames: [...prev.frames.slice(0, cut), ...next.frames],
    findings: Array.from({ length: n }, (_, i) => (i < from ? prev.findings[i] ?? [] : next.findings[i] ?? [])),
    metrics: next.metrics,
    ...(next.error ?? prev.error ? { error: next.error ?? prev.error } : {}),
    checkpoints: cps,
    times: Array.from({ length: n }, (_, i) => (i < from ? prev.times?.[i] : next.times?.[i])),
    technique: Array.from({ length: n }, (_, i) => (i < from ? prev.technique?.[i] : next.technique?.[i])),
    ...(next.frameDt ?? prev.frameDt ? { frameDt: next.frameDt ?? prev.frameDt } : {}),
    ...(next.last !== undefined ? { last: next.last } : {}),
    // (A run that ended before `from` isn't resumed; the new part's end, if any, is the one that counts.)
    ...(prev.ended && prev.ended.segment < from ? { ended: prev.ended } : next.ended ? { ended: next.ended } : {}),
  };
}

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
   * Energy (J): what the road's push on the bump faces took from (+) or gave to the forward motion, and
   * what the dampers and the tires' damping turned into heat. Over a run that ends settled the two match.
   */
  bumpWork?: number;
  dissipated?: number;
  /** Largest steering-wheel kick (N·m): the jolt above the 0.3 s running mean (front tires' forces). */
  maxKickback?: number;
  /**
   * Closest to tipping over (round 5): the smallest margin — where the whole car's CG is between the lines through
   * its left and right contact patches, 1 = centered, 0 = over one of them (tipping) — when, the speed and the
   * lateral g then.
   */
  rollMargin?: { margin: number; t: number; speed: number; ay: number };
}

const NO_METRICS: RideMeasures = { liftTime: 0, bumpStopTime: 0, loadVariation: 0, heaveAccRms: 0, duration: 0 };
const DEG = 180 / Math.PI;

export { rimDamping } from './tireTable';
const DEFAULT_RIDE = { rollInertia: 35, pitchInertia: 100, tireDamping: 100 };


/**
 * The landing checks' view of a tire (round 5): its air pressure at a load (gas model, from the squashed air
 * volume; null for a tire without one), the pressure it's judged against (the sidewall maximum when given, else the
 * cold set pressure) and its rated load (the sidewall's when given, else its load at 15 % of its section height
 * squashed at the set pressure).
 */
export interface TireRating { pressureAt: ((load: number) => number) | null; refPressure: number; ratedLoad: number }
const RATINGS = new Map<string, TireRating>();
export function tireRating(c: VehicleCorner): TireRating {
  const key = JSON.stringify([c.tire.profile, c.tire.model]);
  const hit = RATINGS.get(key);
  if (hit) return hit;
  const prof = c.tire.profile, model = c.tire.model;
  const R = prof.radius;
  const loads: number[] = [], pressures: number[] = [];
  for (let h = R + 2; h >= R - 90; h -= 0.5) {
    const patch = localPatch(prof, h, 0);
    const f = patch.inContact ? tireForce(model, prof, patch) : { force: 0 };
    loads.push(f.force);
    pressures.push(f.pressureGauge ?? NaN);
  }
  const at = (h: number) => { const patch = localPatch(prof, h, 0); return patch.inContact ? tireForce(model, prof, patch).force : 0; };
  const ratedLoad = model.ratedLoad && model.ratedLoad > 0 ? model.ratedLoad : at(R - 0.15 * Math.max(1, R - prof.rimRadius));
  const gas = model.kind === 'gas';
  const r: TireRating = {
    pressureAt: gas ? (load: number) => {
      // Loads rise as the tire squashes: interpolate the pressure at this load (beyond the table, its last).
      let k = 0;
      while (k < loads.length - 1 && loads[k + 1]! < load) k++;
      const a = loads[k]!, b = loads[Math.min(k + 1, loads.length - 1)]!;
      const u = b > a ? Math.min(1, Math.max(0, (load - a) / (b - a))) : 1;
      return pressures[k]! + (pressures[Math.min(k + 1, pressures.length - 1)]! - pressures[k]!) * u;
    } : null,
    refPressure: gas ? (model.maxPressure && model.maxPressure > 0 ? model.maxPressure : model.conditions.setPressure) : NaN,
    ratedLoad,
  };
  if (RATINGS.size > 32) RATINGS.delete(RATINGS.keys().next().value!);
  RATINGS.set(key, r);
  return r;
}

const smooth = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));
const PARTNER: Record<CornerId, CornerId> = { FL: 'FR', FR: 'FL', RL: 'RR', RR: 'RL' };

/** Steady accelerations of a segment at speed v (g) and its road tilt. */
function segmentAccel(sg: TestSegmentSpec, v: number, a: number) {
  const ay = segmentLatG(sg, v);
  const ax = sg.longG !== null && sg.longG !== undefined && Number.isFinite(sg.longG) ? sg.longG : a / G;
  return { ay, ax, grade: sg.grade, bank: sg.bank };
}

export function rideRun(
  p: VehicleProblem, geometries: Partial<Record<CornerId, DoubleWishboneGeometry>>, segments: TestSegmentSpec[], o: RideOptions = {},
): RideRun {
  const asm = assembleVehicle(p, geometries);
  if (!asm) return { frames: [], findings: segments.map(() => []), metrics: { ...NO_METRICS }, error: 'The suspension geometry cannot be assembled.' };
  return rideOn(p, asm, segments, o);
}


/**
 * Being over the limit costs speed only through what the tires can't deliver in the direction the car is
 * trying to go (round 4, F10): Σ over the corners of the force shortfall's longitudinal part ÷ the mass, m/s²
 * (its sideways part makes the car run wide, judged by Off the line).
 */
export function lostAcceleration(r: VehicleResult, mass: number): number {
  if (!r.grip || !(mass > 0)) return 0;
  let lost = 0;
  for (const id of CORNER_IDS) {
    const g = r.grip.corners[id], c = r.corners[id];
    const fx = Math.abs(c.longitudinalForce), need = Math.hypot(fx, c.lateralForce);
    if (g.shortfall > 0 && need > 1e-6) lost += (g.shortfall * fx) / need;
  }
  return lost / mass;
}

/** Round 6: a change of grade between the axles past this (rad, ≈ 3°) with an axle off the ground is a ledge: the car flies. */
const LEDGE = 0.05;

/** One spell over the limit that loses this much speed (m/s, ≈ 1 km/h) fails; less is noted. */
export const LOST_SPEED_FAIL = 1 / 3.6;

// ── Round 11, M3e2: what rideOn and rideWorld judge alike ──

/** The checks that count at once; the rest only once they last `gripTime`. Driven by a driver, a moment at full lock (catching a slide) isn't a failure; running off the line is. */
export const instantChecks = (handling: boolean) => new Set(['wheelLift', 'bumpStop', 'bottoming', 'frameGround', 'rollover', 'noSolution', ...(handling ? ['pathError', 'spin', 'trailerSway'] : ['steerLimit'])]);
/**
 * Over the limit is judged by what it costs (round 4, F10): with the driver steering, a tire past its grip for a moment
 * (like a squeal) is noted; it fails only when the speed it loses — the drive / brake force the tires can't deliver, in
 * the direction the car is trying to go — reaches LOST_SPEED_FAIL in one spell. Its sideways part shows as running off
 * the line (Off the line fails).
 */
const OVER_LIMIT = new Set(['understeer', 'oversteer', 'wheelspin', 'lockup', 'absActive']);

/** A segment's spells of each check: a check that holds now continues (or starts) its spell, the others end theirs. */
export function spellBook(instant: Set<string>, gripTime: number) {
  /** Per check: when the current spell began, whether it was reported, how many spells counted, the speed lost. */
  const spells = new Map<string, { since: number; first: Finding; reported: boolean; count: number; countedThis?: boolean; firstT?: number; lost: number; worst: number }>();
  return {
    /** The findings at time t; `lostAcc`: what being over the limit costs now (m/s², lostAcceleration). */
    see(fnd: Finding[], t: number, lostAcc: number, checkDt: number) {
      const now = new Set<string>();
      for (const x of fnd) {
        now.add(x.check);
        let sp = spells.get(x.check);
        if (!sp) {
          sp = { since: t, first: x, reported: false, count: 0, lost: 0, worst: 0 };
          spells.set(x.check, sp);
        } else if (sp.since < 0) {
          sp.since = t;
          sp.countedThis = false;
          sp.lost = 0;
        }
        sp.lost += lostAcc * checkDt;
        sp.worst = Math.max(sp.worst, sp.lost);
        const lasted = t - sp.since + checkDt;
        if (lasted + 1e-9 >= (instant.has(x.check) ? 0 : gripTime) && sp.since >= 0 && !sp.countedThis) {
          sp.count++;
          sp.countedThis = true;
          if (!sp.reported) { sp.reported = true; sp.first = x; sp.firstT = sp.since; }
        }
      }
      for (const [k, sp] of spells) if (!now.has(k) && sp.since >= 0) { sp.since = -1; sp.countedThis = false; }
    },
    /** One finding per check: when it first happened and how often (over the limit with a driver: what it cost). */
    report(out: Finding[], handling: boolean) {
      for (const sp of spells.values()) {
        if (!sp.reported) continue;
        const x = sp.first;
        const ft = sp.firstT ?? 0;
        const at = ` (at ${ft.toFixed(1)} s${sp.count > 1 ? `, ${sp.count} times` : ''})`;
        if (handling && OVER_LIMIT.has(x.check)) {
          const kmh = sp.worst * 3.6;
          const cost = kmh >= 0.05 ? `costs ≈ ${kmh.toFixed(1)} km/h of speed` : 'costs no speed';
          const brief = sp.worst < LOST_SPEED_FAIL;
          out.push({ ...x, severity: brief && x.severity === 'fail' ? 'warn' : x.severity, t: ft, text: `${x.text}${at}: ${brief ? `brief, ${cost} (like a tire squeal: noted)` : cost}` });
        } else out.push({ ...x, t: ft, text: `${x.text}${at}` });
      }
    },
  };
}

/**
 * The landing checks' peaks over a segment (round 5): tire pressure (share of its reference), tire load (× its rating), the
 * body's vertical acceleration (g) — each with where and when; judged at the segment's end: a Warning above the second
 * threshold, the rule's severity above the first.
 */
export function landingPeaks(byId: Record<CornerId, VehicleCorner>) {
  const peak = { press: { r: 0, id: '' as CornerId | '', t: 0, kPa: 0 }, load: { r: 0, id: '' as CornerId | '', t: 0, N: 0 }, g: { v: 0, t: 0 } };
  return {
    /** At time t: the body's vertical acceleration (g) and each tire's load (N). */
    note(t: number, gv: number, loads: Record<CornerId, number>) {
      if (gv > peak.g.v) peak.g = { v: gv, t };
      for (const id of CORNER_IDS) {
        const rt = tireRating(byId[id]);
        const load = loads[id];
        if (rt.ratedLoad > 0 && load / rt.ratedLoad > peak.load.r) peak.load = { r: load / rt.ratedLoad, id, t, N: load };
        if (rt.pressureAt && rt.refPressure > 0) {
          const kPa = rt.pressureAt(load);
          if (kPa / rt.refPressure > peak.press.r) peak.press = { r: kPa / rt.refPressure, id, t, kPa };
        }
      }
    },
    judge(checks: CheckProfile, out: Finding[]) {
      const judge = (id: 'blowout' | 'impact' | 'tireOverload', value: number, text: (lvl: string) => string, t: number, limits?: { fail: number; warn: number }) => {
        const cs = checks[id] ?? PROFILES.default.checks[id];
        if (!cs || cs.severity === 'pass') return;
        const fail = limits?.fail ?? cs.threshold ?? Infinity, warn = limits?.warn ?? cs.threshold2 ?? Infinity;
        if (value > fail) out.push({ check: id, severity: cs.severity, text: text('over the limit'), t });
        else if (value > warn) out.push({ check: id, severity: 'warn', text: text('high'), t });
      };
      const pr = peak.press;
      if (pr.id) {
        const rt = tireRating(byId[pr.id]);
        const given = byId[pr.id].tire.model.kind === 'gas' && !!(byId[pr.id].tire.model as { maxPressure?: number }).maxPressure;
        // With the sidewall maximum given: past it, it blows out (a Warning within 10 % of it); else the shares over the cold pressure.
        const pct = (pr.r - 1) * 100;
        judge('blowout', pct, (lvl) => `Tire pressure ${lvl}: ${pr.id} reaches ${pr.kPa.toFixed(0)} kPa, ${pct >= 0 ? `${pct.toFixed(0)} % over` : `${(-pct).toFixed(0)} % under`} its ${given ? 'sidewall maximum' : 'cold pressure'} (${rt.refPressure.toFixed(0)} kPa) at ${pr.t.toFixed(1)} s${lvl === 'over the limit' ? ': it blows out' : ''}`, pr.t, given ? { fail: 0, warn: -10 } : undefined);
      }
      judge('impact', peak.g.v, (lvl) => `Impact ${lvl}: the body's vertical acceleration reaches ${peak.g.v.toFixed(1)} g at ${peak.g.t.toFixed(1)} s`, peak.g.t);
      const ld = peak.load;
      if (ld.id) { const lid = ld.id; judge('tireOverload', ld.r, (lvl) => `Tire load ${lvl}: ${lid} carries ${(ld.N / 1000).toFixed(1)} kN, ${ld.r.toFixed(1)} × its ${(byId[lid].tire.model.ratedLoad ?? 0) > 0 ? 'rated' : 'estimated rated'} load at ${ld.t.toFixed(1)} s`, ld.t); }
    },
  };
}

/**
 * Kickback: each steered front corner's design state, its steering ratio and the forces' torque about its steering axis
 * (brake / drive at the contact through the scrub radius, side force through the trail, load through the axis's tilt,
 * and the bump's push through the wheel center: the kingpin offset there). Net at the steering wheel: left − right (each
 * corner's + turns its wheel's front outboard). `torque`: N·m at the steering wheel from the corners' results and each
 * one's push along the road (N, + forward).
 */
export function kickbackOf(p: VehicleProblem, asm: AssembledVehicle) {
  const kickers = p.steering ? (['FL', 'FR'] as const).filter((id) => p.steering!.steered[id]).flatMap((id) => {
    const corner = asm.built.get(p.roots[id]);
    if (!corner) return [];
    const st0 = corner.solve({ travel: 0 });
    if (st0.solve.status !== 'converged') return [];
    const eff = steeringEffort(corner, st0, { cFactor: inputPerRev(0, p.steering!), mu: 1, load: 1, lateralG: 0, pneumaticTrail: 0 });
    return eff ? [{ id, st0, ratio: eff.ratio, contact: characteristics(st0).contactPoint }] : [];
  }) : [];
  const torque = (res: Record<CornerId, CornerResult>, push: Record<CornerId, number>) => {
    let t = 0;
    for (const k of kickers) {
      const r = res[k.id];
      const side = isLeft(k.id) ? 1 : -1;
      const pt = k.st0.points;
      const u = normalize(sub(pt.steerUpper, pt.steerLower));
      const contactT = steeringLoads(k.st0, k.contact, { vertical: r.tireLoad, lateral: side * r.lateralForce, longitudinal: r.longitudinalForce, pneumaticTrail: p.pneumaticTrail ?? 0 }, vec3(1, 0, 0), 1).axisTorque;
      const pushT = dot(u, cross(sub(pt.wheelCenter, pt.steerLower), vec3(0, 0, push[k.id])));
      t += side * (contactT + pushT) * k.ratio / 1000; // N·m at the steering wheel
    }
    return t;
  };
  return { count: kickers.length, torque };
}

/** Kickback over a segment: its biggest jolt (N·m) at time t, judged. */
export function kickbackFinding(checks: CheckProfile, kick: number, t: number, out: Finding[]) {
  const kc = checks.kickback ?? PROFILES.default.checks.kickback;
  if (kc && kc.severity !== 'pass' && kick > (kc.threshold ?? 5)) out.push({ check: 'kickback', severity: kc.severity, text: `Kickback: a ${kick.toFixed(1)} N·m jolt at the steering wheel (bump / braking forces through the scrub radius and the kingpin offset) at ${t.toFixed(1)} s`, t });
}

/** The run ended (did not finish): its finding. */
export const endFinding = (e: RideEnd): Finding => ({ check: e.why === 'rolledOver' ? 'rollover' : e.why === 'stuck' ? 'speedNotReached' : 'offCourse', severity: 'fail', t: e.t, text: `${e.text}: the run ended at ${e.t.toFixed(1)} s (did not finish)` });

/** Stuck: held at a crawl for this long, s (or not there in the time allowed); `back`: it rolled back (the world model: nothing holds it at a crawl). */
export const stuckText = (crawl: number, sNow: number, distance: number, back = false) => `Stuck: the car couldn't keep moving by itself (${back ? 'it rolled back' : `held at a crawl for ${crawl.toFixed(0)} s`}) ${Math.max(0, sNow).toFixed(1)} m into this segment's ${distance.toFixed(1)} m`;

/**
 * The pedal driver lifted, or the tires / pedals couldn't hold the speed, and the car ended well short of it: the note
 * (null: none). `lifted`, `slowed`, `held`: how long (s); `uEnd`, `vMin`: its speed at the end and its least (m/s).
 */
export function speedNote(sg: TestSegmentSpec, checks: CheckProfile, d: { lifted: number; slowed: number; held: number; uEnd: number; vMin: number; canDrive: boolean; t: number }): Finding | null {
  const vEnd = sg.plan && sg.plan.v.length ? sg.plan.v[sg.plan.v.length - 1]! : sg.v1;
  if (sg.coast || !(d.lifted > 0 || d.slowed > 0 || d.held > 0.2) || !(d.uEnd < vEnd - 0.5)) return null;
  const sev = (checks.speedNotReached ?? PROFILES.default.checks.speedNotReached).severity;
  // (Not the "Driver lifts" option: the pedal driver slows down by itself when the car runs wide.)
  const why = d.lifted > 0 ? `slowed down to stay on the line (for ${d.lifted.toFixed(1)} s)` : d.slowed > 0 ? 'slowed for the turn (the tires cannot take it at the set speed)' : `couldn't hold the speed (${!d.canDrive ? 'no powered wheels against drag, grade and rolling resistance' : 'not enough grip or brakes'})`;
  const low = Number.isFinite(d.vMin) && d.vMin < d.uEnd - 0.5 ? `down to ${(d.vMin * 3.6).toFixed(0)} km/h, ` : '';
  // Planned speeds: being slower than the plan is noted — the driven time shows what it cost.
  const sevNow = sg.plan && sev === 'fail' ? 'warn' : sev;
  if (sevNow === 'pass') return null;
  return { check: 'speedNotReached', severity: sevNow, text: `The driver ${why}: ${low}${(d.uEnd * 3.6).toFixed(0)} km/h at the end instead of ${(vEnd * 3.6).toFixed(0)} km/h${sg.plan ? ' (planned)' : ''}`, t: d.t };
}

/** What the driver did with both pedals (or the handbrake) in a segment, by the driving style (undefined: nothing). */
export function techniqueText(tech: { hbPulls: number; hbTime: number; lfb: number; ll: number }, p: VehicleProblem): string | undefined {
  const did: string[] = [];
  if (tech.hbPulls) did.push(`handbrake into ${tech.hbPulls === 1 ? 'the turn' : `${tech.hbPulls} turns`} (${tech.hbTime.toFixed(1)} s, the rear wheels braked to their grip${cut0(p) ? ', clutch in' : ''}) to start the slide`);
  if (tech.lfb > 0.05) did.push(`left-foot braking into the turns / crests (${tech.lfb.toFixed(1)} s, the throttle kept on)`);
  if (tech.ll > 0.05) did.push(`line-lock burnout before the launch (${tech.ll.toFixed(1)} s, the front brakes holding the car while the rears spun; not timed — tire temperature isn't modeled)`);
  return did.length ? did.join('; ') : undefined;
}

/** The driver's steering as a steering need (for the Steering lock check and the display): the hands' state on a steer table. */
export function driverSteerNeed(p: VehicleProblem, tb: SteerTable, L: number, hs: { cmd: number; rack: number; want: number; eY: number }, straight: boolean, kappa: number): SteerNeed | null {
  if (tb.ideal || (tb.none && straight)) return null;
  const lockEff = Math.abs(effAt(tb, Math.sign(hs.cmd || hs.rack || 1) * tb.limit, 0));
  const wheel = hs.want;
  const turn = Math.atan(L * kappa);
  // Mostly steering back toward the line (well off it, and most of the angle isn't the turn's).
  const recovering = Math.abs(hs.eY) > 0.5 && Math.abs(wheel - turn) > Math.abs(turn);
  return {
    rack: hs.cmd, rackUsed: hs.rack, wheelAngle: wheel * DEG, slip: (wheel - turn) * DEG, maxAngle: lockEff * DEG,
    steeringWheel: p.steering && p.steering.cFactor > 0 ? steeringWheelAngle(hs.cmd, p.steering) : NaN,
    limit: tb.limit, over: tb.none || Math.abs(hs.cmd) > tb.limit + 1e-6, none: tb.none,
    ...(recovering ? { offLine: hs.eY, turnAngle: turn * DEG } : {}),
  };
}

/** The ride on an already assembled car. */
export function rideOn(p: VehicleProblem, asm: AssembledVehicle, segments: TestSegmentSpec[], o: RideOptions = {}): RideRun {
  const dt = o.dt ?? 0.002;
  const ramp = Math.max(0, o.ramp ?? 0.3);
  const ride = p.ride ?? DEFAULT_RIDE;
  const dims = dimsOf(p, asm);
  // The car's width (track + tire width), m: the off-the-line lane is a share of it.
  const carWidth = (2 * dims.halfTrack + Math.max(0, ...asm.corners.map((c) => c.tire.profile.width))) / 1000;
  const wb = dims.wheelbase / 1000, ht = dims.halfTrack / 1000;
  // Corners with tabulated tire forces (one table per tire design).
  const tables = new Map<object, (h0: number, tilt: number) => number>();
  const corners: VehicleCorner[] = asm.corners.map((c) => {
    const key = c.tire.profile;
    if (!tables.has(key)) tables.set(key, tireTable(c));
    return { ...c, tireForceAt: tables.get(key)! };
  });
  const byId = Object.fromEntries(corners.map((c) => [c.id, c])) as Record<CornerId, VehicleCorner>;
  // A planned segment (speeds as maximums) takes its plan's time; otherwise v₀ → v₁ at constant acceleration.
  const durations = segments.map((sg) => { if (sg.plan && sg.plan.s.length > 1) return planDuration(sg.plan); const v = (sg.v0 + sg.v1) / 2; return v > 0 ? sg.distance / v : 0; });
  const total = durations.reduce((a, b) => a + b, 0);
  const maxFrames = o.maxFrames ?? 1500;
  const resume = o.resume && o.resume.segment > 0 && o.resume.segment < segments.length ? o.resume : undefined;
  const frameDt = resume?.frameDt ?? o.frameDt ?? Math.max(1 / (o.hz ?? 25), total / maxFrames);
  const from = resume?.segment ?? 0;
  let stop = Math.min(segments.length - 1, o.stopAfter ?? segments.length - 1);
  const checkpoints: (RideCheckpoint | undefined)[] = [];
  const findings: Finding[][] = segments.map(() => []);
  const frames: PlaybackFrame[] = [];
  const checkDt = o.checkEvery ?? 0.01;
  const gripTime = o.gripTime ?? 0.1;
  const handling = !!o.handling;
  const INSTANT = instantChecks(handling);
  if (!(total > 0)) return { frames, findings, metrics: { ...NO_METRICS }, frameDt };
  // The path's curvature at a distance along the whole test (1/m, + = left); past the end, the last segment's.
  const starts: number[] = [];
  segments.reduce((a, sg) => { starts.push(a); return a + sg.distance; }, 0);
  const kappaOf = (sg: TestSegmentSpec) => {
    if (sg.path === 'straight') return 0;
    const sign = sg.path === 'left' ? 1 : -1;
    const vm = (sg.v0 + sg.v1) / 2;
    if (sg.latG !== null && sg.latG !== undefined && Number.isFinite(sg.latG) && vm > 1) return (sign * Math.abs(sg.latG) * G) / (vm * vm);
    return sign / Math.max(sg.radius, 0.1);
  };
  const kappas = segments.map(kappaOf);
  // The road's height along the test (m; each segment a straight slope, as the course is drawn), and the grade
  // the car is at: the slope from where its rear axle is to where its front axle is (s is the front axle's
  // distance). Over a change of grade the car pitches as the wheelbase passes it — not in a fixed time — so it
  // sits on the road with both axles (before, the grade eased over 0.3 s from when the front reached it, and
  // the rear sank into the road past a crest).
  const zStart: number[] = [];
  segments.reduce((z, sg) => { zStart.push(z); return z + heightAlong(sg, sg.distance); }, 0);
  const zAt = (S: number) => {
    if (S <= 0 || !segments.length) return S * Math.sin(segments[0]?.grade ?? 0);
    let j = 0;
    while (j < segments.length - 1 && S >= starts[j + 1]!) j++;
    return zStart[j]! + heightAlong(segments[j]!, S - starts[j]!);
  };
  const gradeAt = (S: number) => (wb > 0 ? Math.asin(Math.max(-1, Math.min(1, (zAt(S) - zAt(S - wb)) / wb))) : segments[0]?.grade ?? 0);
  /** The road's own grade at a distance (a straight slope, or changing evenly along a transition; before the start, the first's). */
  const slopeAt = (S: number) => {
    let j = 0;
    while (j < segments.length - 1 && S >= starts[j + 1]!) j++;
    const sg = segments[j];
    return sg ? gradeAlong(sg, S - starts[j]!) : 0;
  };
  // The road's horizontal distance along the test (round 6): in the air the car moves over the ground, not along the road.
  const xStart: number[] = [];
  segments.reduce((X, sg) => { xStart.push(X); return X + horizAlong(sg, sg.distance); }, 0);
  /** Horizontal distance (m) at road distance S. */
  const xAt = (S: number) => {
    if (S <= 0 || !segments.length) return S * Math.cos(segments[0]?.grade ?? 0);
    let j = 0;
    while (j < segments.length - 1 && S >= starts[j + 1]!) j++;
    return xStart[j]! + horizAlong(segments[j]!, S - starts[j]!);
  };
  /** Road distance (m) at horizontal distance X (the inverse of xAt). */
  const sOfX = (X: number) => {
    if (X <= 0 || !segments.length) return X / Math.max(Math.cos(segments[0]?.grade ?? 0), 0.05);
    let j = 0;
    while (j < segments.length - 1 && X >= xStart[j + 1]!) j++;
    const sg = segments[j]!;
    let s = (X - xStart[j]!) / Math.max(Math.cos(sg.grade), 0.05);
    for (let k = 0; k < 8; k++) {
      const e = xStart[j]! + horizAlong(sg, s) - X;
      if (Math.abs(e) < 1e-9) break;
      s -= e / Math.max(Math.cos(gradeAlong(sg, s)), 0.05);
    }
    return starts[j]! + s;
  };
  /**
   * The road frame's motion (round 5, the car isn't glued to the road): the model works in the frame of the line
   * between the road points under the two axles (its ground plane), so where the road's grade changes that frame
   * moves — at the front axle at u·sin(γ_front − γ_chord) normal to itself, and turns at (v_rear − v_front) / wb.
   * Returned as the body's heave velocity (m/s, at the front axle) and pitch rate (rad/s) that ride along with it.
   */
  const frameVel = (S: number, u: number) => {
    const gc = gradeAt(S);
    const vF = u * Math.sin(slopeAt(S) - gc), vR = u * Math.sin(slopeAt(S - wb) - gc);
    return { heave: vF, pitch: wb > 0 ? (vR - vF) / wb : 0 };
  };
  const kappaAt = (S: number) => {
    let j = 0;
    while (j < segments.length - 1 && S >= starts[j + 1]!) j++;
    return kappas[j]!;
  };

  // The road and accelerations at time t.
  const kinAt = (i: number, tt: number, shift = 0) => {
    const sg = segments[i]!;
    if (sg.plan && sg.plan.s.length > 1) { const q = planAtTime(sg.plan, tt); return kinFrom(i, q.s + shift, q.v, q.a, tt); }
    const T = durations[i]!;
    const a = (sg.v1 - sg.v0) / T;
    return kinFrom(i, sg.v0 * tt + 0.5 * a * tt * tt + shift, sg.v0 + a * tt, a, tt);
  };
  /** The road and accelerations at distance s along segment i, speed v, acceleration a (m/s²), tt s into it. */
  const kinFrom = (i: number, s: number, v: number, a: number, tt: number) => {
    const sg = segments[i]!;
    let k = segmentAccel(sg, v, a);
    // Ramp from the previous segment's end over the first `ramp` seconds.
    if (i > 0 && ramp > 0 && tt < ramp && durations[i - 1]! > 0) {
      const pv = segments[i - 1]!;
      const pa = (pv.v1 - pv.v0) / durations[i - 1]!;
      const prev = segmentAccel(pv, pv.v1, pa);
      const u = smooth(tt / ramp);
      k = { ay: prev.ay + (k.ay - prev.ay) * u, ax: prev.ax + (k.ax - prev.ax) * u, grade: prev.grade + (k.grade - prev.grade) * u, bank: prev.bank + (k.bank - prev.bank) * u };
    }
    k = { ...k, grade: gradeAt(starts[i]! + s) };
    const wh = sg.road ? wheelHeights(sg.road, s, wb, ht) : { FL: 0, FR: 0, RL: 0, RR: 0 };
    const ground = {} as Record<CornerId, number>;
    for (const id of CORNER_IDS) ground[id] = (sg.bumps?.[id] ?? 0) + wh[id];
    return { s, v, ...k, ground };
  };
  /**
   * The ground under the frame (round 9, K1), world y (mm) at a point of the car's plan: the plane through the
   * wheels' ground (as the solve has it), plus the road between them the wheels don't see — the course's
   * height off the line between the axles' road points (a crest high-centres the frame, a dip doesn't reach
   * it) and the rough surface / bumps under the frame rather than under the wheels.
   */
  const frameGroundAt = (i: number, k: { s: number; ground: Record<CornerId, number> }) => {
    const sg = segments[i]!;
    const wbmm = dims.wheelbase, htmm = dims.halfTrack;
    const plane = groundPlane(asm.groundY, k.ground, wbmm, htmm);
    const S = starts[i]! + k.s;
    const zF = zAt(S), zR = zAt(S - wb);
    const cosG = Math.cos(gradeAt(S));
    const wh = sg.road ? wheelHeights(sg.road, k.s, wb, ht) : null;
    const whPlane = wh ? groundPlane(0, wh, wbmm, htmm) : null;
    return (x: number, z: number) => {
      const u = wbmm > 0 ? Math.min(1, Math.max(0, -z / wbmm)) : 0;
      const along = z / 1000;
      const dev = (zAt(S + along) - (zF + (zR - zF) * u)) * 1000 * cosG;
      const ss = k.s + along;
      const rough = sg.road && whPlane ? (ss < 0 ? 0 : roadHeight(sg.road, ss, x / 1000)) - whPlane(x, z) : 0;
      return plane(x, z) + dev + rough;
    };
  };
  /** The handling model's yaw rate now (rad/s), once it runs. */
  let yawNow: number | undefined;
  /** Round 5: driving and braking at once now (the driving style's), on top of what the pedals net to. */
  let ovNow: Overlap | undefined;
  /** What the driver is doing on purpose now (the line-lock's spinning rears, the handbrake's locked ones aren't findings). */
  let techNow: 'll' | 'hb' | null = null;
  const inputAt = (k: ReturnType<typeof kinAt>, ayH?: number) => {
    const eff = roadEffective(ayH ?? k.ay, k.ax, k.grade, k.bank);
    // With handling, the car's own yaw rate (a locked axle's wheel slips follow it).
    return {
      ...vehicleInputOf(p, asm, { lateralG: eff.lateralG, brakingG: eff.brakingG, accelG: eff.accelG, gravityScale: eff.gravityScale, groundOffset: k.ground, speed: k.v }), corners,
      ...(yawNow !== undefined ? { yawRate: yawNow } : {}), ...(ovNow ? { overlap: ovNow } : {}),
    };
  };

  // Start from the steady state at t = 0.
  const k0 = kinAt(0, 0);
  const in0 = inputAt(k0);
  const sp = sprungProperties(in0);
  const steady = solveVehicle(in0);
  const x = [steady.pose.heave / 1000, steady.pose.roll, steady.pose.pitch, ...CORNER_IDS.map((id) => steady.corners[id].travel / 1000)];
  const v = [0, 0, 0, 0, 0, 0, 0];
  let loads = Object.fromEntries(CORNER_IDS.map((id) => [id, steady.corners[id].tireLoad])) as Record<CornerId, number>;
  let caps: Record<CornerId, TireCaps> | null = null;
  let groundPrev = { ...k0.ground };
  const staticLoad = { ...loads };
  const loadMean = { ...loads };
  let liftTime = 0, bumpStopTime = 0, loadVarSum = 0, accSum = 0, metricCount = 0, lastMetricT = 0;
  const status: Record<CornerId, CornerStatus> = { FL: 'ok', FR: 'ok', RL: 'ok', RR: 'ok' };

  // Handling: the car, its planar state (from the steady turn at t = 0, settled by driving it for a while).
  const car = handling ? handlingCar(p, asm, Object.fromEntries(asm.corners.map((c) => [c.id, tirePressure(c.tire.model)])) as Record<CornerId, number | undefined>) : null;
  const tireNow = (res: Record<CornerId, CornerResult>) => Object.fromEntries(CORNER_IDS.map((id) => [id, {
    fz: res[id].tireLoad, gammaLeft: res[id].inclination * (isLeft(id) ? 1 : -1), fx: res[id].longitudinalForce,
  }])) as Record<CornerId, TireNow>;
  let tires = tireNow(steady.corners);
  // Speed from forces (driver mode): rolling resistance, drag at the design ride height, the bumps' push.
  const crr = Math.max(0, p.rollingResistance ?? 0);
  const rh0 = { front: -asm.groundY, rear: -asm.groundY };
  const dragAt = (u: number) => (p.aero && u > 0 ? aeroForces({ model: p.aero.model, rho: p.aero.rho, speed: u }, rh0, rh0).drag : 0);
  // The powertrain's push at a speed (F5), N; none = only the tires limit the drive.
  const ptForce = powertrainForce(p, asm);
  // Round 10, L5: each wheel's angle over the run (for the playback), from its tire's state at each check.
  const wheelSpin = new WheelSpin(segments[o.resume?.segment ?? 0]?.v0 ?? 0);
  let bumpPush = 0, bumpWork = 0, dissipated = 0;
  const push = { FL: 0, FR: 0, RL: 0, RR: 0 } as Record<CornerId, number>;
  const kickback = kickbackOf(p, asm);
  let kickMean = NaN, maxKick = 0;
  let H: HandlingState | null = null;
  let maxPathError = 0, maxSideslip = 0, maxSway = 0;
  let rollMargin: { margin: number; t: number; speed: number; ay: number } | null = null;
  /** The road frame's last motion (frameVel): its change each step is taken out of the body's motion relative to it. */
  type FrameV = { heave: number; pitch: number; gc: number; gF: number; u: number };
  type Fly = { z0: number; X: number; Vx: number; Xc: number; tilt: { front: number; rear: number }; push?: Record<CornerId, number> };
  let frameV: FrameV | null = null;
  /**
   * Round 6 — in the air: with no tire on the ground the car is a thrown body, so it is followed in the world (a
   * level frame at road height z0, m; its front axle's horizontal position X, m, and speed Vx, m/s), not in the
   * road's frame — which would carry
   * it along the road as the road falls away (down a steep drop it was dragged down the slope into it). Back on
   * the ground, the road's frame again.
   */
  let fly: Fly | null = null;
  /** The model's origin (front axle) above the ground at the design ride height, m. */
  const gy0 = -(in0.groundY ?? 0) / 1000;
  /**
   * In the air the body turns as far as it does (round 6: the mower rolled off a 45° slope at walking pace, pivoted
   * on its rear wheels and turned past 90°, then was thrown up 2 m over the lip, tumbling): the center of mass goes
   * on at its own horizontal speed Vx (drag, and the road's push where a tire bears on a slope) and the front axle
   * O is placed from it by the pitch — O = C + (a cos θ − d sin θ) for O a ahead of and d below C — with each axle's
   * ground looked up under it where the pitch puts it (the rear a wheelbase·cos θ behind), not at fixed distances.
   * Each tire is round: its ground is where its circle first touches the road (on a lip's edge, or higher on a
   * slope: r (1/cos γ − 1)), and the road pushes it along the line from there to its center — the push's forward
   * part goes into the body as a force at the contact patch (so it pitches the body too: a slope's push, below the
   * center of mass, holds the nose up) and into the center of mass's horizontal speed.
   */
  const cgAhead = -p.cg.z / 1000, cgAbove = p.cg.height / 1000 - gy0;
  const oFromC = (pitch: number) => cgAhead * Math.cos(pitch) - cgAbove * Math.sin(pitch);
  /** O's horizontal speed: the center of mass's less what the pitch rate swings it by. */
  const vxO = (f: Fly) => f.Vx - (cgAhead * Math.sin(x[2]!) + cgAbove * Math.cos(x[2]!)) * v[2]!;
  /** The rear axle's horizontal position in the air. */
  const rearX = (f: Fly) => f.X - wb * Math.cos(x[2]!);
  /** Each axle's tire loaded radius, m. */
  const tireR = { front: Math.max(0.05, (asm.chars.FL.wheelCenter.y - asm.chars.FL.contactPoint.y) / 1000), rear: Math.max(0.05, (asm.chars.RL.wheelCenter.y - asm.chars.RL.contactPoint.y) / 1000) };
  /**
   * The ground a round tire of radius r centered over X meets (m, in the level frame: the height its bottom point would
   * have touching it), and the forward share of the road's push per unit of its vertical part there.
   */
  const tireGround = (f: Fly, X: number, r: number) => {
    let best = -Infinity, uBest = 0;
    for (let j = 0; j <= 12; j++) {
      const u = r * (j / 6 - 1);
      const h = zAt(sOfX(X + u)) - f.z0 + Math.sqrt(Math.max(0, r * r - u * u)) - r;
      if (h > best + 1e-9) { best = h; uBest = u; }
    }
    return { z: best, tilt: Math.max(-3, Math.min(3, -uBest / Math.max(0.2 * r, Math.sqrt(r * r - uBest * uBest)))) };
  };
  /** One step in the air: the center of mass on (drag, and the road's push on any tire bearing), O placed from it by the pitch. */
  const flyStep = (f: Fly, h: number) => {
    const push = {} as Record<CornerId, number>;
    let sum = 0;
    for (const id of CORNER_IDS) { push[id] = loads[id] > 0 ? loads[id] * (isFront(id) ? f.tilt.front : f.tilt.rear) : 0; sum += push[id]; }
    f.push = push;
    f.Vx = Math.max(0.5, f.Vx + (h * (sum - dragAt(f.Vx))) / p.mass);
    f.Xc += f.Vx * h;
    f.X = f.Xc + oFromC(x[2]!);
  };
  /** Leave the road's frame at road distance S, speed u: the body's world position and velocity into the level frame. */
  const takeOff = (S: number, u: number) => {
    const gc = gradeAt(S), fv = frameVel(S, u);
    const r = gy0 + x[0]!;
    const Ox = xAt(S) - r * Math.sin(gc), Oz = zAt(S) + r * Math.cos(gc);
    // As the road's frame has it: the body moving along the chord at u, and normal to it at its own heave velocity
    // plus the frame's (its point on the road, moving along the road at u).
    const Vt = u, Vn = v[0]! + fv.heave;
    const Vx = Vt * Math.cos(gc) - Vn * Math.sin(gc), Vz = Vt * Math.sin(gc) + Vn * Math.cos(gc);
    const z0 = zAt(S);
    x[0] = Oz - z0 - gy0; x[2] = x[2]! - gc; // pitch + = nose down: the world's is the frame's less its grade
    v[0] = Vz; v[2] = v[2]! + fv.pitch;
    const VxC = Vx + (cgAhead * Math.sin(x[2]!) + cgAbove * Math.cos(x[2]!)) * v[2]!;
    fly = { z0, X: Ox, Vx: Math.max(0.5, VxC), Xc: Ox - oFromC(x[2]!), tilt: { front: 0, rear: 0 } };
    frameV = null;
  };
  /** Back on the ground: the road distance under the front axle (O on the chord's normal there) and the speed along it. */
  const land = (): { S: number; u: number } => {
    const f = fly!;
    const Ox = f.X, Oz = f.z0 + gy0 + x[0]!;
    let S = sOfX(Ox);
    for (let k = 0; k < 4; k++) { const g = gradeAt(S); S += (Ox - xAt(S)) * Math.cos(g) + (Oz - zAt(S)) * Math.sin(g); }
    const gc = gradeAt(S);
    const r = -(Ox - xAt(S)) * Math.sin(gc) + (Oz - zAt(S)) * Math.cos(gc);
    const VxO = vxO(f);
    const u = Math.max(0.5, VxO * Math.cos(gc) + v[0]! * Math.sin(gc));
    const fv = frameVel(S, u);
    x[0] = r - gy0; x[2] = x[2]! + gc;
    v[0] = -VxO * Math.sin(gc) + v[0]! * Math.cos(gc) - fv.heave;
    v[2] = v[2]! - fv.pitch;
    frameV = { ...fv, gc, gF: slopeAt(S), u };
    fly = null;
    return { S, u };
  };
  /** In the air, the road and accelerations in the level frame: no grade, no tire forces to accelerate it; each wheel's ground under it. */
  const flightKin = <K extends { s: number; v: number; ground: Record<CornerId, number> }>(k: K, i: number): K => {
    const f = fly!;
    const gF = tireGround(f, f.X, tireR.front), gR = tireGround(f, rearX(f), tireR.rear);
    f.tilt = { front: gF.tilt, rear: gR.tilt };
    const ground = {} as Record<CornerId, number>;
    for (const id of CORNER_IDS) ground[id] = k.ground[id] + (isFront(id) ? gF.z : gR.z) * 1000;
    return { ...k, v: Math.max(0.5, vxO(f)), ay: 0, ax: 0, grade: 0, bank: 0, ground };
  };
  /**
   * A run whose distance is set by time (no driver on the pedals): the distance it is ahead of that (m) — in the air
   * it goes its own way at its own speed, and from where it lands the run carries on.
   */
  let sShift = 0;
  /** After a change of frame the ground's rate isn't taken across it (no false tire damping). */
  let reground = false;
  /** Forces of the tires on the handling state; in the slow (kinematic) mode, what the motion needs. */
  const handlingNow = (u: number, grav: number): HandlingForces => {
    const wheels = wheelAngles(car!.table, H!.rack, H!.delta);
    if (u >= KINEMATIC_SPEED) return handlingForces(car!, H!, u, tires, wheels);
    const total = car!.mass * (u * H!.r - grav);
    const loadsNow = Object.fromEntries(CORNER_IDS.map((id) => [id, tires[id].fz])) as Record<CornerId, number>;
    const fy = kinematicForces(car!, total, loadsNow);
    return { fy, alpha: { FL: 0, FR: 0, RL: 0, RR: 0 }, wheels, sumFy: total, mz: 0 };
  };
  /** Advance the planar state by h (two sub-steps) and learn the understeer; returns the forces at the start. */
  const trailer = p.trailer;
  const hitchZ = trailer ? (-p.wheelbase - trailer.hitchBehindRear - asm.cg.z) / 1000 : 0; // m from the CG (negative: behind)
  // Trailer sway: with a driver steering, the trailer is its own yawing body (trailerSway.ts).
  const tw = trailer && car ? swayTrailer(trailer, -hitchZ * 1000) : null;
  const TS: SwayState | null = tw ? newSwayState() : null;
  let rtdot = 0;
  /**
   * Towing: the hitch's side force. Above walking pace the coupled car + trailer accelerations (returned as
   * the forces that give them); slower, F = −m_t·τ·a with a = (ΣF_tires + F) / m (the trailer follows).
   */
  /** Aero side force against the sideslip, at its center of pressure (yaws the car about the CG). */
  const withAero = (fh: HandlingForces, u: number): HandlingForces => {
    const am = p.aero?.model;
    if (!am?.CsA || !H || !(u > KINEMATIC_SPEED)) return fh;
    const F = aeroForces({ model: am, rho: p.aero!.rho, speed: u }, { front: 0, rear: 0 }, { front: 0, rear: 0 }, { sideslip: Math.atan2(H.v, u) }).side;
    const aCp = (-(am.sideCp ?? p.wheelbase * 0.6) - asm.cg.z) / 1000; // m ahead of the CG
    return { ...fh, sumFy: fh.sumFy + F, mz: fh.mz + aCp * F, tireFy: fh.tireFy ?? fh.sumFy };
  };
  const withHitch = (fh: HandlingForces, u = 0, grav = 0, ax = 0): HandlingForces => {
    if (!trailer || !car) return fh;
    if (tw && TS && H && u >= KINEMATIC_SPEED) {
      const a = coupleTrailer(tw, TS, { m: car.mass, I: car.yawInertia }, u, H.v, H.r, ax, grav, fh.sumFy, fh.mz);
      rtdot = a.rtdot;
      return { ...fh, sumFy: car.mass * (a.vdot + u * H.r - grav), mz: car.yawInertia * a.rdot, tireFy: fh.tireFy ?? fh.sumFy };
    }
    const mt = trailer.mass * Math.min(1, Math.max(0, trailer.tongueShare));
    const F = (-mt * fh.sumFy) / (car.mass + mt);
    return { ...fh, sumFy: fh.sumFy + F, mz: fh.mz + hitchZ * F, tireFy: fh.sumFy };
  };
  const advance = (u: number, S: number, grav: number, h: number, kAt: (s: number) => number, ax = 0): HandlingForces => {
    const cmd = driverCommand(car!, H!, u, kAt, S, grav, o.driver);
    const kap = kAt(S);
    let first: HandlingForces | null = null;
    for (let sub = 0; sub < 2; sub++) {
      const fh = withHitch(withAero(handlingNow(u, grav), u), u, grav, ax);
      if (!first) first = fh;
      stepHandling(car!, H!, u, kap, fh, grav, cmd, h / 2, o.driver);
      if (tw && TS) {
        if (u >= KINEMATIC_SPEED) stepTrailer(tw, TS, u, H!.v, H!.r, rtdot, h / 2);
        else followTrailer(tw, TS, u, H!.v, H!.r, h / 2);
      }
    }
    const ayT = (first!.tireFy ?? first!.sumFy) / (car!.mass * G);
    if (u >= KINEMATIC_SPEED && Math.abs(ayT) > 0.15) {
      const sd = (first!.alpha.FL + first!.alpha.FR) / 2 - (first!.alpha.RL + first!.alpha.RR) / 2;
      H!.K += (sd / ayT - H!.K) * Math.min(1, h / 1.0);
      H!.K = Math.max(-0.05, Math.min(0.15, H!.K));
    }
    return first!;
  };
  if (car) {
    const u0 = k0.v, kap0 = kappaAt(0);
    const K0 = Math.abs(in0.lateralG) > 0.05 ? slipDifference(steady) / Math.abs(in0.lateralG) : 0;
    const grav0 = G * Math.sin(k0.bank) * Math.cos(k0.grade);
    const d0 = Math.atan(car.L * kap0) + (K0 * (u0 * u0 * kap0 - grav0)) / G;
    const rk = rackFor(car.table, d0);
    H = { v: 0, r: u0 * kap0, eY: 0, ePsi: 0, delta: effAt(car.table, rk.rack, d0), rack: rk.rack, cmd: rk.needed, atLock: rk.atLock, K: K0, want: d0 };
    // Settle on the first segment's curve (held at t = 0) before the clock starts (resumed: restored below).
    if (!resume) for (let n = 0; n < 750; n++) advance(u0, 0, grav0, dt, () => kap0);
  }

  /** Accelerations, corner results and body forces at state (x, v). */
  const evaluate = (input: ReturnType<typeof inputAt>, fs: ReturnType<typeof forceSetup>, f: ReturnType<typeof tireForcesFor>, gdot: Record<CornerId, number>, xs: number[], vs: number[]) => {
    const pose: ChassisPose = { heave: xs[0]! * 1000, roll: xs[1]!, pitch: xs[2]! };
    const P = poseFns(pose);
    const q = (k: number) => xs[3 + k]! * 1000;
    const Q = new Array<number>(7).fill(0);
    const M = Array.from({ length: 7 }, () => new Array<number>(7).fill(0));
    const res = {} as Record<CornerId, CornerResult>;
    // Power turned into heat by the dampers and the tires' damping, W.
    let diss = 0;
    // Velocity Jacobian of a point (world, mm) w.r.t. heave (m), roll, pitch: columns, in m per unit.
    const jac = (pt: { x: number; y: number; z: number }) => {
      const rx = pt.x / 1000, ry = (pt.y - pose.heave) / 1000, rz = pt.z / 1000;
      return [[0, 1, 0], [-ry, rx, 0], [0, -rz, ry]] as const;
    };
    const addMass = (m: number, cols: (readonly [number, number, number] | undefined)[]) => {
      for (let a = 0; a < 7; a++) {
        const ca = cols[a];
        if (!ca) continue;
        for (let b = 0; b < 7; b++) {
          const cb = cols[b];
          if (!cb) continue;
          M[a]![b]! += m * (ca[0] * cb[0] + ca[1] * cb[1] + ca[2] * cb[2]);
        }
      }
    };
    CORNER_IDS.forEach((id, k) => {
      const c = byId[id];
      const pl = placement(id, p.wheelbase);
      const axle = (isFront(id) ? p.shared.front : p.shared.rear) ?? NO_SHARED;
      const shared = { partner: byId[PARTNER[id]], axle };
      const qo = q(CORNER_IDS.indexOf(PARTNER[id]));
      // First without tire damping to get the wheel's motion, then with it (the tire force is linear in it).
      const cw0 = cornerWork(c, input, pose, f[id], shared, q(k), qo);
      const s = cw0.s;
      const wc = cw0.wc;
      const dwc = P.rot(pl.dir(s.dwc));
      // Solid axle: the wheel also moves with the other side's travel.
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const sx = s as typeof s & { dwcX?: { x: number; y: number; z: number }; dLX?: number };
      const dwcX = c.axle && sx.dwcX ? P.rot(pl.dir(sx.dwcX)) : null;
      const J = jac(wc);
      // Wheel-center vertical velocity, m/s: body motion at the wheel + travel(s).
      const vy = J[0][1] * vs[0]! + J[1][1] * vs[1]! + J[2][1] * vs[2]! + dwc.y * vs[3 + k]! + (dwcX ? dwcX.y * vs[3 + kp]! : 0);
      // Round 6: a tire squashed onto its rim (past 85 % of its section height) hits like a rim, not a spring — damped
      // critically on the stiffness there (the tire alone gave a hard landing back: the car bounced up and tumbled).
      const cRim = rimDamping(c, cw0.wc.y - cw0.gY, cw0.axis.y, staticLoad[id]);
      const cT = ride.tireDamping + cRim;
      const tireExtra = cT * (gdot[id] - vy);
      const cw = tireExtra ? cornerWork(c, input, pose, f[id], shared, q(k), qo, tireExtra) : cw0;
      const dL = Number.isFinite(s.dL) ? s.dL : 0;
      const dLX = dwcX && Number.isFinite(sx.dLX ?? NaN) ? sx.dLX! : 0;
      const Ldot = dL * vs[3 + k]! + dLX * vs[3 + kp]!;
      const fd = c.damper ? damperForce(c.damper, Ldot) : 0;
      diss += fd * Ldot + cT * (gdot[id] - vy) * (gdot[id] - vy);
      Q[3 + k]! += cw.work - dL * fd;
      if (dwcX) Q[3 + kp]! += cw.cross - dLX * fd;
      res[id] = cornerResult(c, input, f[id], q(k), status[id], cw);
      const cols: (readonly [number, number, number] | undefined)[] = [J[0], J[1], J[2], undefined, undefined, undefined, undefined];
      cols[3 + k] = [dwc.x, dwc.y, dwc.z];
      if (dwcX) cols[3 + kp] = [dwcX.x, dwcX.y, dwcX.z];
      addMass(c.unsprungMass, cols);
    });
    const body = bodyResidual(input, sp, fs, pose, res);
    Q[0] = body[0]; Q[1] = body[1]; Q[2] = body[2];
    const Jc = jac(P.point(sp.cg));
    addMass(sp.mass, [Jc[0], Jc[1], Jc[2]]);
    M[1]![1]! += ride.rollInertia;
    M[2]![2]! += ride.pitchInertia;
    // A rigid corner (no suspension) has no travel: its row and column drop out (q stays 0).
    CORNER_IDS.forEach((id, k) => {
      if (!byId[id].rigid) return;
      for (let j = 0; j < 7; j++) { M[3 + k]![j] = 0; M[j]![3 + k] = 0; }
      M[3 + k]![3 + k] = 1; Q[3 + k] = 0;
    });
    const acc = solveLinear(M, Q) ?? new Array<number>(7).fill(0);
    return { acc, res, pose, diss, M };
  };

  let t0 = 0, nextFrame = 0;
  let x2d = 0, y2d = 0, heading = 0;
  // The driver working the pedals (driverSpeed): speed and distance as states, the profile as targets.
  const drv = handling && !!o.driverSpeed;
  let uDrv = segments[0]?.v0 ?? 0, sCarry = 0;
  // Each tire's side force at the last step: what's left of its grip along the road (the pedal driver's limit).
  let lastFy: Record<CornerId, number> | null = null;
  const times: (number | undefined)[] = segments.map(() => undefined);
  const technique: (string | undefined)[] = segments.map(() => undefined);
  // The driving style's state: the handbrake's time left and the turn it was pulled for (−1 / 0 / 1), the line-lock's
  // time left and whether it was done (once, at the launch).
  let sty = { hb: 0, turn: 0, ll: 0, llDone: false };
  const muEst = steady.grip ? CORNER_IDS.reduce((a, id) => a + steady.grip!.corners[id].capacity, 0) / (p.mass * G * Math.max(in0.gravityScale ?? 1, 0.1)) : 1;
  const canDrive = corners.some((c) => c.drive !== 'none'), canBrake = corners.some((c) => c.brake !== 'none');
  // Save / restore everything that carries from one segment to the next.
  const save = (segment: number): RideCheckpoint => ({
    segment, frameCount: (resume?.frameCount ?? 0) + frames.length, frameDt,
    state: structuredClone({
      x, v, loads, caps, groundPrev, loadMean, status, tires, bumpPush, bumpWork, dissipated, push, kickMean, maxKick, H, TS, rtdot, yawNow,
      maxPathError, maxSideslip, maxSway, t0, nextFrame, x2d, y2d, heading, uDrv, sCarry, liftTime, bumpStopTime, loadVarSum, accSum, metricCount, lastMetricT, lastFy, frameV, rollMargin, sty, fly, sShift,
      wheels: { angle: wheelSpin.angle, tread: wheelSpin.tread },
    }),
  });
  if (resume) {
    const st = structuredClone(resume.state) as {
      x: number[]; v: number[]; loads: typeof loads; caps: typeof caps; groundPrev: typeof groundPrev; loadMean: typeof loadMean; status: typeof status;
      tires: typeof tires; bumpPush: number; bumpWork: number; dissipated: number; push: typeof push; kickMean: number; maxKick: number; H: HandlingState | null;
      TS: SwayState | null; rtdot: number; yawNow: number | undefined; maxPathError: number; maxSideslip: number; maxSway: number; t0: number; nextFrame: number;
      x2d: number; y2d: number; heading: number; uDrv: number; sCarry: number; liftTime: number; bumpStopTime: number; loadVarSum: number; accSum: number;
      metricCount: number; lastMetricT: number; lastFy: Record<CornerId, number> | null; frameV?: FrameV | null; fly?: Fly | null; sShift?: number; rollMargin?: { margin: number; t: number; speed: number; ay: number } | null;
      sty?: typeof sty; wheels?: { angle: WheelSpin['angle']; tread: WheelSpin['tread'] };
    };
    x.splice(0, x.length, ...st.x); v.splice(0, v.length, ...st.v);
    loads = st.loads; caps = st.caps; groundPrev = st.groundPrev; tires = st.tires;
    Object.assign(loadMean, st.loadMean); Object.assign(status, st.status); Object.assign(push, st.push);
    bumpPush = st.bumpPush; bumpWork = st.bumpWork; dissipated = st.dissipated; kickMean = st.kickMean; maxKick = st.maxKick;
    H = st.H; if (TS && st.TS) Object.assign(TS, st.TS); rtdot = st.rtdot; yawNow = st.yawNow;
    maxPathError = st.maxPathError; maxSideslip = st.maxSideslip; maxSway = st.maxSway;
    t0 = st.t0; nextFrame = st.nextFrame; x2d = st.x2d; y2d = st.y2d; heading = st.heading; uDrv = st.uDrv; sCarry = st.sCarry;
    liftTime = st.liftTime; bumpStopTime = st.bumpStopTime; loadVarSum = st.loadVarSum; accSum = st.accSum; metricCount = st.metricCount; lastMetricT = st.lastMetricT;
    lastFy = st.lastFy;
    frameV = st.frameV && Number.isFinite(st.frameV.gc) ? st.frameV : null;
    fly = st.fly ?? null;
    sShift = st.sShift ?? 0;
    rollMargin = st.rollMargin ?? null;
    if (st.sty) sty = st.sty;
    if (st.wheels) { Object.assign(wheelSpin.angle, st.wheels.angle); Object.assign(wheelSpin.tread, st.wheels.tread); }
  }
  let ended: RideEnd | undefined;
  segments.forEach((sg, i) => {
    if (i < from || i > stop || ended) return;
    checkpoints[i] = save(i);
    const T = durations[i]!;
    if (!(T > 0)) return;
    const checks = sg.checks ?? PROFILES.default.checks;
    const offLimit = offCourseLimit(carWidth, laneShare(checks.pathError?.threshold));
    let gone: { why: RideEnd['why']; text: string } | null = null;
    const spells = spellBook(INSTANT, gripTime);
    let nextCheck = t0;
    const nSteps = Math.max(1, Math.ceil(T / dt));
    const h = T / nSteps;
    let lastS = 0;
    // Driver speed control: the segment lasts until its distance is covered — however long that takes while the car
    // keeps going (round 6: the mower, driven at its 9 km/h on a plan made for 60 mph, ran out of a few times the
    // planned time 18 m before the lip and was put at the next segment's start). Held at the driver's crawl (0.5 m/s:
    // it can't hold even that by itself) for 5 s, or not there at a crawl's pace: stuck, the run ends there.
    // Set speeds: the segment's planned time — unless a flight put the car ahead of or behind the plan (sShift), when
    // it lasts until the car reaches the segment's end (round 6: it ran 8 m past the end of the road and sat there).
    const maxSteps = drv ? Math.max(nSteps * 4, Math.ceil(sg.distance / 0.5 / h)) + Math.ceil(5 / h) : nSteps + Math.ceil(5 / h);
    let crawl = 0, stuck: { why: 'stuck'; text: string } | null = null;
    const stuckAt = (sNow: number, n: number) => {
      if (stuck || !(crawl > 5 || n === maxSteps)) return;
      stuck = { why: 'stuck', text: stuckText(crawl, sNow, sg.distance) };
    };
    const vLast = sg.plan && sg.plan.v.length ? sg.plan.v[sg.plan.v.length - 1]! : sg.v1;
    // The set speeds' road and accelerations (past the planned time, behind the plan: on at the end speed).
    const kinSet = (tt: number, shift: number) => {
      if (!(tt > T + 1e-9)) return kinAt(i, tt, shift);
      const kT = kinAt(i, T, shift);
      return kinFrom(i, kT.s + vLast * (tt - T), vLast, 0, tt);
    };
    const aProf = sg.distance > 0 ? (sg.v1 * sg.v1 - sg.v0 * sg.v0) / (2 * sg.distance) : 0;
    let sDrv = sCarry, segEnd = false, tEnd = T, lifted = 0, slowed = 0, held = 0, kickSeg = 0, kickT = 0, vMin = Infinity;
    // Driving and braking at once (round 5), by the driving style: how often and how long, for the segment's note.
    const tech = { hbPulls: 0, hbTime: 0, lfb: 0, ll: 0 };
    // The landing checks' peaks in this segment (round 5).
    const peak = landingPeaks(byId);
    for (let n = 1; n <= maxSteps && !segEnd; n++) {
      const tt = n * h;
      let kin: ReturnType<typeof kinFrom>;
      if (fly && drv) {
        // In the air (round 6): no grip — no drive, brakes or steering force; the car carries on as thrown, over
        // the ground at its own speed (drag only), and the road distance under its front axle follows from that.
        flyStep(fly, h);
        sDrv = sOfX(fly.X) - starts[i]!;
        uDrv = Math.max(0.5, fly.Vx / Math.max(Math.cos(slopeAt(starts[i]! + sDrv)), 0.05));
        segEnd = sDrv >= sg.distance;
        if (segEnd) { tEnd = tt; sCarry = Math.max(0, sDrv - sg.distance); }
        else stuckAt(sDrv, n);
        kin = kinFrom(i, Math.min(Math.max(0, sDrv), sg.distance), uDrv, 0, tt);
      } else if (drv) {
        // Target: the profile's speed here; command: the profile's acceleration plus a correction toward it.
        // The driver never aims above what the tires can corner (0.95 μ g R) here, or than they can still
        // brake down to it for a tighter bend up to 40 m ahead.
        const planned = sg.plan && sg.plan.s.length > 1 ? planAt(sg.plan, Math.min(sDrv, sg.distance)) : null;
        let vT = planned ? Math.max(0.1, planned.v) : Math.sqrt(Math.max(0.01, sg.v0 * sg.v0 + 2 * aProf * Math.min(sDrv, sg.distance)));
        const vSet = vT;
        const aBrake = 0.8 * muEst * G;
        for (let d = 0; d <= 40; d += 2) {
          const kd = Math.abs(kappaAt(starts[i]! + sDrv + d));
          if (kd > 1e-6) vT = Math.min(vT, Math.sqrt((0.95 * muEst * G) / kd + 2 * aBrake * d));
        }
        if (vT < vSet - 0.05) slowed += h;
        let aCmd = (planned ? planned.a : aProf) + 1.5 * (vT - uDrv);
        // Running wide of the line (off it toward the outside of the turn): lift / brake to tighten the line.
        const kap = kappaAt(starts[i]! + sDrv);
        const wide = H && Math.abs(kap) > 1e-6 ? -Math.sign(kap) * H.eY : 0;
        if (wide > 0.25) { aCmd = Math.min(aCmd, -G * Math.min(0.5, 0.15 + (wide - 0.25))); lifted += h; }
        // Within the tires: what is left of their grip after the cornering, and only the pedals the car has.
        const ayNow = (uDrv * uDrv * Math.abs(kap)) / G;
        const axMax = G * Math.sqrt(Math.max(0, muEst * muEst - ayNow * ayNow));
        // Speed from forces: the tires push what the driver asks (the target's acceleration plus the drag,
        // grade and rolling resistance the driver expects), within their grip and the pedals the car has;
        // coasting, nothing. The car then speeds up or slows by what the forces leave, bumps included.
        const mass = p.mass;
        const gNow = gradeAlong(sg, Math.min(sDrv, sg.distance));
        const drag = dragAt(uDrv), gradeF = mass * G * Math.sin(gNow), rr = crr * mass * G * Math.cos(gNow);
        let Ft = sg.coast ? 0 : mass * aCmd + drag + gradeF + rr;
        // Within the tires as they are now (round 4): each driven / braked tire's grip along the road at its load
        // this step, after the side force it carries — a tire going light over a bump or loaded up in a turn
        // gives less — not one grip estimate for the whole car; and within the powertrain.
        // Per axle, as the car shares it out: an open differential gives both driven wheels the same push (the
        // lighter one sets it: 2 × its grip), a limited-slip one up to 2.5 × more to the loaded side (the vehicle solve's bias), a locked
        // one / hub motors each wheel its own; braking, with ABS each wheel its own, without, 2 × the lighter.
        // Across the axles the drive split / brake bias shares it, so the axle that runs out first sets the limit.
        const along = (which: 'drive' | 'brake', cut: CornerId[] = []) => {
          if (!caps) return mass * axMax;
          const axle = (front: boolean) => {
            const ids = (front ? (['FL', 'FR'] as CornerId[]) : (['RL', 'RR'] as CornerId[])).filter((id) => (which === 'drive' ? byId[id].drive : byId[id].brake) !== 'none' && !cut.includes(id));
            if (!ids.length) return null;
            const each = ids.map((id) => caps![id].x * Math.sqrt(Math.max(0, 1 - ((lastFy?.[id] ?? 0) / Math.max(caps![id].y, 1e-6)) ** 2)));
            const sum = each.reduce((x, y) => x + y, 0), least = Math.min(...each);
            if (ids.length < 2) return sum;
            if (which === 'brake') {
              // Braking as the wheels and brakes really share it (round 5; it was 2 × the lighter wheel for every
              // axle without ABS, right only for a brake before an open differential).
              if (ids.every((id) => byId[id].abs !== false)) return sum;
              const through = ids.some((id) => byId[id].brake === 'driveline');
              const driven = ids.some((id) => byId[id].drive === 'chassis');
              const diff = ((front ? p.diff?.front : p.diff?.rear) ?? 'open');
              const tied = driven || through ? diff : 'open';
              // Tied together (a locked axle / differential): both wheels' braking combined; limited-slip: within its bias.
              if (tied === 'locked') return sum;
              if (tied === 'lsd') return Math.min(sum, (1 + 2.5) * least);
              // A brake before an open differential (transaxle brake): equal torque, the easier wheel limits it (a wheel in the
              // air spins backwards and the other gets almost nothing).
              if (through) return 2 * least;
              // A brake on each wheel: the same force on both; the driver brakes until the first wheel carrying real
              // load (over 20 % of its static load) is at its limit — a light or airborne wheel locks harmlessly.
              const loaded = ids.map((id, k) => ({ id, k })).filter(({ id }) => loads[id] > 0.2 * Math.max(staticLoad[id], 1));
              if (!loaded.length) return sum;
              const F = Math.min(...loaded.map(({ k }) => each[k]!));
              return each.reduce((a, c) => a + Math.min(F, c), 0);
            }
            if (ids.every((id) => byId[id].drive === 'hub')) return sum;
            const diff = (front ? p.diff?.front : p.diff?.rear) ?? 'open';
            // Brake traction control: the spinning wheel is braked, so the other gets drive up to its own grip.
            return diff === 'open' ? (p.brakeTC ? sum : 2 * least) : diff === 'lsd' ? Math.min(sum, (1 + 2.5) * least) : sum;
          };
          const f = axle(true), r = axle(false);
          if (f === null && r === null) return 0;
          if (f === null) return r!;
          if (r === null) return f;
          const share = Math.min(0.999, Math.max(0.001, which === 'drive' ? p.driveSplit : p.brakeBias));
          return Math.min(f / share, r / (1 - share));
        };
        // Driving and braking at once (round 5), by the driving style.
        //  Drift: pulling the handbrake entering a turn (or the next one, the other way) for 0.5 s — the rear wheels
        //   braked to their grip (they lock and slide: the rear lets go and the car rotates), the drive cut from them
        //   (clutch in); a powered front keeps pulling.
        //  Rally / off-road: left-foot braking — braking into a turn or a crest, the throttle is kept on (drive of
        //   30 % of the braking, the pedal braking 30 % more): the driven wheels brake less, the others more.
        //  Drag: the line-lock at the launch — the front brakes hold the car while the rear wheels are driven up to
        //   their grip for 1.5 s (the burnout), then let go; not part of the run's time.
        ovNow = undefined;
        techNow = null;
        const ahead = starts[i]! + sDrv + 0.3 * uDrv;
        const kAhead = kappaAt(ahead);
        const turnNow = Math.abs(kAhead) > 1 / 120 ? Math.sign(kAhead) : 0;
        if (sg.style === 'drift' && caps && uDrv > 5) {
          if (turnNow !== 0 && turnNow !== sty.turn) { sty.hb = 0.5; tech.hbPulls++; }
        }
        sty.turn = turnNow;
        // (A handbrake needs brakes on the rear wheels.)
        const hbOn = sg.style === 'drift' && !!caps && sty.hb > 0 && (['RL', 'RR'] as CornerId[]).some((id) => byId[id].brake !== 'none');
        const rears = ['RL', 'RR'] as CornerId[];
        const cut = hbOn ? rears.filter((id) => byId[id].drive !== 'none') : [];
        // (From the very first step: the tires' grip isn't known yet then — the hold uses the car's weight.)
        const llOn = sg.style === 'drag' && !sty.llDone && canDrive && i === 0 && sDrv <= 0 && uDrv <= 0.5 + 1e-9;
        if (llOn && sty.ll <= 0) sty.ll = 1.5;
        const driveMax = canDrive ? (ptForce ? Math.min(along('drive', cut), ptForce(uDrv)) : along('drive', cut)) : 0;
        const brakeMax = canBrake ? along('brake') : 0;
        const want = Ft;
        Ft = Math.max(-brakeMax, Math.min(driveMax, Ft));
        let extra = 0;
        if (hbOn) {
          // No pedal braking with the handbrake pulled (the rears are at their grip); the front may still pull.
          Ft = Math.max(0, Ft);
          const brake: Partial<Record<CornerId, number>> = {};
          for (const id of rears) if (byId[id].brake !== 'none') brake[id] = Math.max(0, caps![id].x);
          ovNow = { brake, ...(cut.length ? { cut } : {}) };
          extra = -Object.values(brake).reduce((a, b) => a + (b ?? 0), 0);
          sty.hb -= h; tech.hbTime += h; techNow = 'hb';
        } else if (sg.style === 'rally' && Ft < -0.05 * mass * G && canDrive) {
          const turnSoon = [0, 5, 10, 15, 20, 25, 30].some((d) => Math.abs(kappaAt(starts[i]! + sDrv + d)) > 1 / 150);
          const crestSoon = slopeAt(starts[i]! + sDrv + 20) - slopeAt(starts[i]! + sDrv) < -0.05;
          if (turnSoon || crestSoon) {
            const D = Math.min(0.3 * -Ft, driveMax);
            if (D > 0) { ovNow = { drive: D, pedalBrake: D }; tech.lfb += h; }
          }
        }
        if (llOn) {
          // The line-lock: the rears driven to their grip against the front brakes; the car stays on the line.
          const fronts = (['FL', 'FR'] as CornerId[]).filter((id) => byId[id].brake !== 'none');
          const hold = caps ? fronts.reduce((a, id) => a + Math.max(0, caps![id].x), 0) : 0.5 * mass * G;
          const D = Math.min(driveMax, hold);
          if (D > 0 && fronts.length) ovNow = { drive: D, brake: Object.fromEntries(fronts.map((id) => [id, D / fronts.length])) };
          Ft = 0; extra = 0;
          sty.ll -= h; tech.ll += h; techNow = 'll';
          if (sty.ll <= 0) sty.llDone = true;
        }
        if (!sg.coast && !hbOn && !llOn && Math.abs(Ft - want) > 0.02 * mass * G) held += h;
        const aSmooth = llOn ? 0 : (Ft + extra - drag - gradeF - rr) / mass;
        if (!llOn) {
          const uFree = uDrv + h * (aSmooth - bumpPush / mass);
          // (Only when the driver wants to go faster: not braking to a stop, not coasting.)
          crawl = uFree < 0.5 && vT > 1 && !sg.coast ? crawl + h : 0;
          uDrv = Math.max(0.5, uFree);
          sDrv += h * uDrv;
        }
        vMin = Math.min(vMin, uDrv);
        segEnd = sDrv >= sg.distance;
        if (segEnd) { tEnd = tt; sCarry = Math.max(0, sDrv - sg.distance); }
        else stuckAt(sDrv, n);
        kin = kinFrom(i, Math.min(sDrv, sg.distance), uDrv, aSmooth, tt);
      } else {
        if (fly) {
          // In the air (round 6): over the ground at its own speed, whatever the set speed.
          flyStep(fly, h);
          sShift = sOfX(fly.X) - starts[i]! - kinSet(tt, 0).s;
        }
        kin = kinSet(tt, sShift);
        const ahead = sShift > 1e-6, behind = sShift < -1e-6;
        segEnd = ahead || behind ? (kin.s >= sg.distance && (ahead || n >= nSteps)) || n === maxSteps : n === nSteps;
        if (segEnd && (ahead || behind)) {
          tEnd = tt;
          // The next segment starts at its plan's start, the car past it by what it ran over this one's end.
          sShift = Math.max(0, kin.s - sg.distance);
        }
      }
      if (fly) kin = flightKin(kin, i);
      if (reground) { groundPrev = { ...kin.ground }; reground = false; }
      // Handling: the tires' side forces now set the lateral acceleration the body feels.
      let hf: HandlingForces | null = null;
      let ayH: number | undefined;
      if (H) {
        const grav = G * Math.sin(kin.bank) * Math.cos(kin.grade);
        hf = advance(kin.v, starts[i]! + kin.s, grav, h, kappaAt, kin.ax * G);
        yawNow = H.r;
        ayH = (hf.sumFy / car!.mass + grav) / (G * Math.max(Math.cos(kin.bank), 0.1));
      }
      const input = inputAt(kin, ayH);
      let fs = forceSetup(input);
      const f = tireForcesFor(input, fs, loads, caps);
      // In the air: no drive or brakes; the road's push on a tire bearing on a slope or an edge, at its contact patch,
      // the body's inertia against it at its center of mass.
      if (fly?.push) {
        const aP = Object.values(fly.push).reduce((a, b) => a + b, 0) / p.mass;
        fs = { ...fs, aZ: aP };
        for (const id of CORNER_IDS) f[id] = { ...f[id], brake: 0, drive: fly.push[id], aZ: aP };
      }
      if (hf) for (const id of CORNER_IDS) f[id] = { ...f[id], lateral: hf.fy[id] };
      const gdot = {} as Record<CornerId, number>;
      for (const id of CORNER_IDS) gdot[id] = (kin.ground[id] - groundPrev[id]) / 1000 / h;
      groundPrev = { ...kin.ground };
      // The car keeps its own momentum when the road frame changes its motion (round 5): where the grade changes,
      // the frame's change of heave velocity and pitch rate comes out of the body's velocity relative to it. Over
      // a crest the road drops away — the car rises off it and flies if the road falls faster than gravity pulls
      // it down, keeping its pitch rate, and lands through its tires and suspension; into a dip it's pressed down.
      // (A smooth vertical curve gives the same gradually: the car goes light by u²/R. The frame's own rotation
      // terms — centrifugal, Coriolis — are left out: small, only while a change of grade is under the car.)
      // Round 6: the body's velocity at the front axle in the world (the frame's point on the road moving along it at
      // u, plus the body's own heave velocity normal to the chord) is split along the new chord — as the chord turns
      // the car's speed along it turns with it (u·Δγ: over a sharp crest the car keeps going straight on).
      if (!fly) {
        const S = starts[i]! + kin.s;
        const fv = frameVel(S, kin.v), gc = gradeAt(S), gF = slopeAt(S);
        if (frameV) {
          v[0] = v[0]! * Math.cos(gc - frameV.gc) + frameV.u * Math.sin(frameV.gF - gc) - kin.v * Math.sin(gF - gc);
          v[2] = v[2]! - (fv.pitch - frameV.pitch);
        }
        frameV = { ...fv, gc, gF, u: kin.v };
      }
      // RK4 on (x, v).
      const deriv = (xs: number[], vs: number[]) => evaluate(input, fs, f, gdot, xs, vs).acc;
      const add = (a: number[], b: number[], s: number) => a.map((ai, j) => ai + b[j]! * s);
      const a1 = deriv(x, v);
      const x2 = add(x, v, h / 2), v2 = add(v, a1, h / 2);
      const a2 = deriv(x2, v2);
      const x3 = add(x, v2, h / 2), v3 = add(v, a2, h / 2);
      const a3 = deriv(x3, v3);
      const x4 = add(x, v3, h), v4 = add(v, a3, h);
      const a4 = deriv(x4, v4);
      for (let j = 0; j < 7; j++) {
        x[j] = x[j]! + (h / 6) * (v[j]! + 2 * v2[j]! + 2 * v3[j]! + v4[j]!);
        v[j] = v[j]! + (h / 6) * (a1[j]! + 2 * a2[j]! + 2 * a3[j]! + a4[j]!);
      }
      // Hard travel limits.
      // Round 6: a wheel stopped at its limit is stopped by an impulse through the mass matrix — the body and the
      // other wheels take their share of it (an inelastic hit) — not by zeroing its travel speed alone, which left
      // the body's speed untouched and handed the wheel the body's speed into the tire: energy from nothing each
      // step it stayed there (a hard landing bounced the car higher than it fell from).
      const stops: number[] = [];
      CORNER_IDS.forEach((id, k) => {
        const c = byId[id];
        const qmm = x[3 + k]! * 1000;
        status[id] = 'ok';
        if (qmm < c.table.lo) { x[3 + k] = c.table.lo / 1000; if (v[3 + k]! < 0) stops.push(k); status[id] = 'droop-limit'; }
        else if (qmm > c.table.hi) { x[3 + k] = c.table.hi / 1000; if (v[3 + k]! > 0) stops.push(k); status[id] = 'bump-limit'; }
      });
      if (stops.length) {
        const Mx = evaluate(input, fs, f, gdot, x, v).M;
        for (let pass = 0; pass < 3; pass++) {
          for (const k of stops) {
            const q = v[3 + k]!;
            if (status[CORNER_IDS[k]!] === 'droop-limit' ? q >= 0 : q <= 0) continue;
            const e = new Array<number>(7).fill(0); e[3 + k] = 1;
            const w = solveLinear(Mx, e);
            if (!w || !(Math.abs(w[3 + k]!) > 1e-12)) { v[3 + k] = 0; continue; }
            const lam = -q / w[3 + k]!;
            for (let j = 0; j < 7; j++) v[j] = v[j]! + w[j]! * lam;
          }
        }
      }
      if (!x.every(Number.isFinite)) return void findings[i]!.push({ check: 'noSolution', severity: 'fail', text: `The ride simulation became unstable at ${(t0 + tt).toFixed(2)} s` });
      const now = evaluate(input, fs, f, gdot, x, v);
      // Round 6: every tire off the ground — a thrown body, followed in the world; one touching down — the road's frame again.
      // (Drawn on the road under the car: the level frame's height above it now.)
      const flyLift = fly ? (fly.z0 - zAt(starts[i]! + kin.s)) * 1000 : 0;
      {
        // An axle off the ground where the grade changes sharply under the car (over a ledge) is a thrown body too:
        // the road frame would turn with the road as it falls away from under the front.
        const off = (ids: CornerId[]) => ids.every((id) => !(now.res[id].tireLoad > 1));
        const frontOff = off(['FL', 'FR']), rearOff = off(['RL', 'RR']);
        const S = starts[i]! + kin.s;
        // (In the air, the road under each axle is straight below it.)
        const sharp = fly ? Math.abs(slopeAt(sOfX(fly.X)) - slopeAt(sOfX(rearX(fly)))) > LEDGE : Math.abs(slopeAt(S) - slopeAt(S - wb)) > LEDGE;
        const airborne = (frontOff && rearOff) || ((frontOff || rearOff) && sharp);
        // Back to the road's frame once both axles bear on the road, or a wheel is down with the body lying along the
        // road under it (not on a lip or nose-first with the other axle in the air).
        const bothDown = !frontOff && !rearOff;
        const along = fly ? Math.abs(x[2]! + gradeAt(sOfX(fly.X))) < LEDGE : true;
        if (!fly && airborne) { takeOff(S, kin.v); reground = true; }
        else if (fly && (bothDown || (!(frontOff && rearOff) && along && !sharp))) {
         
          const L = land();
          if (drv) { sDrv = Math.max(0, L.S - starts[i]!); uDrv = L.u; }
          else sShift += L.S - (starts[i]! + kin.s);
          reground = true;
        }
      }
      // The road's push on the tires climbing (or rolling off) a bump face: the load tilted with the road,
      // horizontal = load × road slope (= load × ground rise speed ÷ car speed), through the wheel center.
      const uNow = Math.max(kin.v, 0.5);
      bumpPush = 0;
      for (const id of CORNER_IDS) {
        push[id] = -now.res[id].tireLoad * gdot[id] / uNow;
        bumpPush -= push[id];
        bumpWork += now.res[id].tireLoad * gdot[id] * h;
      }
      dissipated += (now.diss ?? 0) * h;
      if (kickback.count) {
        const T = kickback.torque(now.res, push);
        kickMean = Number.isFinite(kickMean) ? kickMean + (T - kickMean) * Math.min(1, h / 0.3) : T;
        const kick = Math.abs(T - kickMean);
        if (kick > kickSeg) { kickSeg = kick; kickT = t0 + tt; }
      }
      loads = Object.fromEntries(CORNER_IDS.map((id) => [id, now.res[id].tireLoad])) as Record<CornerId, number>;
      caps = capacities(input, now.res, Math.sign(fs.latTotal));
      tires = tireNow(now.res);
      lastFy = Object.fromEntries(CORNER_IDS.map((id) => [id, now.res[id].lateralForce])) as Record<CornerId, number>;
      // Track position (top view).
      const ds = kin.s - lastS;
      lastS = kin.s;
      const curv = sg.path === 'straight' ? 0 : (sg.path === 'left' ? 1 : -1) / Math.max(sg.radius, 0.1);
      heading += curv * ds;
      x2d += ds * Math.cos(heading);
      y2d += ds * Math.sin(heading);
      const t = t0 + tt;
      const beta = H ? Math.atan2(H.v, Math.max(kin.v, 0.5)) * DEG : 0;
      if (H) { maxPathError = Math.max(maxPathError, Math.abs(H.eY)); if (kin.v >= KINEMATIC_SPEED) maxSideslip = Math.max(maxSideslip, Math.abs(beta)); }
      // Off course or spun: this moment is checked and drawn, then the run ends (did not finish).
      if (H) gone = offCourseOf(H.eY, H.ePsi, offLimit);
      if (!gone && stuck) gone = stuck;
      // Tipping (round 5): the whole car's CG (body and wheels) against the lines through the left and right contact
      // patches, in the road's plane; past one of them the car rolls over and the run ends.
      {
        const P = poseFns(now.pose);
        let m = sp.mass, cx = P.point(sp.cg).x * sp.mass;
        for (const id of CORNER_IDS) { const mu = byId[id].unsprungMass; m += mu; cx += now.res[id].wheelCenter.x * mu; }
        cx /= m;
        const xL = (now.res.FL.contact.x + now.res.RL.contact.x) / 2, xR = (now.res.FR.contact.x + now.res.RR.contact.x) / 2;
        const half = Math.abs(xL - xR) / 2;
        if (half > 1) {
          const lo = Math.min(xL, xR), hi = Math.max(xL, xR);
          const margin = Math.min(hi - cx, cx - lo) / half;
          if (!rollMargin || margin < rollMargin.margin) rollMargin = { margin, t: t0 + tt, speed: kin.v, ay: ayH ?? kin.ay };
          if (margin < 0 && !gone) gone = { why: 'rolledOver', text: `Rolled over: the car's CG passed over its ${cx > hi === (xL > xR) ? 'left' : 'right'} wheels' contact patches at ${(kin.v * 3.6).toFixed(0)} km/h, ${Math.abs(ayH ?? kin.ay).toFixed(2)} g lateral` };
        }
        // End over end (round 6: the mower off the drop, nose into the flat at the bottom, turned over its front wheels
        // and went on tumbling): the CG, straight down (the road's grade tilts that), past the front or rear wheels'
        // contact patches while they bear.
        if (!gone) {
          let cz = P.point(sp.cg).z * sp.mass, cy = P.point(sp.cg).y * sp.mass;
          for (const id of CORNER_IDS) { const mu = byId[id].unsprungMass; cz += now.res[id].wheelCenter.z * mu; cy += now.res[id].wheelCenter.y * mu; }
          cz /= m; cy /= m;
          const tg = Math.tan(Math.max(-1.4, Math.min(1.4, -kin.grade)));
          const axle = (a: CornerId, b: CornerId) => ({ z: (now.res[a].contact.z + now.res[b].contact.z) / 2, y: (now.res[a].contact.y + now.res[b].contact.y) / 2, bears: now.res[a].tireLoad > 1 || now.res[b].tireLoad > 1 });
          const fa = axle('FL', 'FR'), ra = axle('RL', 'RR');
          const over = fa.bears && cz + (cy - fa.y) * tg > fa.z ? 'front' : ra.bears && cz + (cy - ra.y) * tg < ra.z ? 'rear' : null;
          if (over) gone = { why: 'rolledOver', text: `Flipped end over end: the car's CG passed over its ${over} wheels' contact patches at ${(kin.v * 3.6).toFixed(0)} km/h` };
        }
      }
      if (gone) { tEnd = tt; segEnd = true; }
      const isFrame = !(t + 1e-9 < nextFrame && !segEnd);
      const isCheck = isFrame || t + 1e-9 >= nextCheck;
      if (!isCheck) continue;
      // Ride measures, accumulated at each check.
      const dtm = t - lastMetricT;
      lastMetricT = t;
      for (const id of CORNER_IDS) {
        const fz = now.res[id].tireLoad;
        if (fz < 25) liftTime += dtm;
        if (now.res[id].onBumpStop) bumpStopTime += dtm;
        loadMean[id] += (fz - loadMean[id]) * Math.min(1, dtm / 0.5);
        loadVarSum += ((fz - loadMean[id]) / Math.max(staticLoad[id], 1)) ** 2;
      }
      accSum += (now.acc[0] ?? 0) ** 2;
      metricCount++;
      // Landings and big hits (round 5).
      peak.note(t, Math.abs(now.acc[0] ?? 0) / G, loads);
      nextCheck = t + checkDt;
      if (isFrame) nextFrame = t + frameDt;
      // Check this moment (and record a frame).
      const result: VehicleResult = {
        pose: now.pose, corners: now.res, converged: true, iterations: 0, residual: [0, 0, 0],
        sprungMass: sp.mass, sprungCg: sp.cg, notes: fs.notes, unmet: fs.unmet, ...(fs.brakePedal ? { brakePedal: fs.brakePedal } : {}), ...(fs.hitch ? { hitch: fs.hitch } : {}),
      };
      result.grip = gripSummary(input, result, caps, fs.frontLatShare, fs.latTotal);
      {
        // The wheels turn on (L5): each by its ground speed (the inside of a turn slower) and its tire's state.
        const ground = wheelGroundSpeeds(kin.v, H ? H.r : kin.v * curv, ht);
        wheelSpin.step(dtm, Object.fromEntries(CORNER_IDS.map((id) => {
          const c = now.res[id];
          return [id, { ground: ground[id], radius: (c.wheelCenter.y - c.contact.y) / 1000, grip: result.grip!.corners[id], load: c.tireLoad, brake: c.brakeForce }];
        })) as unknown as Parameters<WheelSpin['step']>[1], ptForce);
      }
      if (H && hf && kin.v >= KINEMATIC_SPEED) {
        const fxs = Object.fromEntries(CORNER_IDS.map((id) => [id, now.res[id].longitudinalForce])) as Record<CornerId, number>;
        const fys = Object.fromEntries(CORNER_IDS.map((id) => [id, now.res[id].lateralForce])) as Record<CornerId, number>;
        handlingGrip(result.grip, fxs, fys, caps, slipUse(car!, hf.alpha, tires));
      }
      const ay = ayH ?? kin.ay;
      const eff = roadEffective(ay, kin.ax, kin.grade, kin.bank);
      const offsets = Object.fromEntries(CORNER_IDS.filter((id) => Math.abs(kin.ground[id]) > 1e-6).map((id) => [id, kin.ground[id]])) as Partial<Record<CornerId, number>>;
      const st: RoadState = { name: `${i + 1}@${t.toFixed(2)}s`, segment: i, speed: kin.v, ay, ax: kin.ax, at: kin.s, ...eff, groundOffset: offsets, grade: kin.grade, bank: kin.bank };
      // Steering: what the driver steers (handling), or what the turn needs (slip difference quantized
      // to 0.05° so the rack search is cached).
      const steer = H ? handlingSteer(H, sg.path === 'straight', kappaAt(starts[i]! + kin.s))
        : p.steering && sg.path !== 'straight'
          ? steerForTurn(asm.built, p.roots, p.steering, p.wheelbase, sg.path, sg.radius, Math.round(slipDifference(result) / 8.7e-4) * 8.7e-4) : null;
      st.rack = steer?.rackUsed ?? 0;
      const sw = TS ? swayOf(TS) : null;
      if (sw) maxSway = Math.max(maxSway, sw.sway * DEG);
      const hd = H ? { pathError: H.eY, sideslip: kin.v >= KINEMATIC_SPEED ? beta : 0, atLock: H.atLock, carWidth, ...(sw && TS ? { sway: sw.sway * DEG, jackknife: sw.jackknife, articulation: TS.phi * DEG } : {}) } : undefined;
      const meant = techNow === 'll' ? ['wheelspin', 'lockup', 'absActive'] : techNow === 'hb' ? ['lockup', 'absActive'] : [];
      const fnd = classifyState({ ...stateFacts(p, asm, st, result, steer), handling: hd, ...(asm.frame ? { frame: frameFacts(asm, now.pose, frameGroundAt(i, kin)) } : {}) }, checks).filter((x) => x.check !== 'beyondGrip' && !meant.includes(x.check));
      // What being over the limit costs now: the longitudinal part of the force the tires can't deliver, m/s².
      const lostAcc = lostAcceleration(result, p.mass);
      spells.see(fnd, t, lostAcc, checkDt);
      if (!isFrame) continue;
      // The car on the line it actually drives (handling) or on the path.
      const off = H?.eY ?? 0;
      frames.push({
        t, segment: i, s: kin.s, speed: kin.v, ay, ax: kin.ax, grade: kin.grade, bank: kin.bank,
        groundOffset: flyLift ? Object.fromEntries(CORNER_IDS.map((id) => [id, kin.ground[id] + flyLift])) as Partial<Record<CornerId, number>> : offsets,
        pos: { x: x2d - off * Math.sin(heading), y: y2d + off * Math.cos(heading), z: 0 }, heading: heading + (H?.ePsi ?? 0),
        rack: H ? H.rack : steer?.rackUsed ?? 0, severity: worstSeverity(fnd),
        ...(H ? { handling: { pathError: H.eY, sideslip: beta, yawRate: H.r, steer: H.delta * DEG, atLock: H.atLock, path: { x: x2d, y: y2d }, ...(sw && TS ? { trailer: { articulation: TS.phi * DEG, sway: sw.sway * DEG } } : {}) } } : {}),
        // (A wheel off the ground has no grip to use a share of; a tire loaded far past the grip curves' range — a hard
        // landing at ~10× its rating — has its grip fall to nothing there: both shown as none, not as 10¹¹ %.)
        utilization: Object.fromEntries(CORNER_IDS.map((id) => { const u = result.grip?.corners[id].utilization ?? NaN; return [id, now.res[id].tireLoad > 25 && u < 100 ? u : NaN]; })) as Record<CornerId, number>,
        findings: fnd.filter((x) => x.severity !== 'pass').map((x) => x.text),
        wheelRotation: wheelSpin.snapshot(),
        ride: {
          pose: flyLift ? { ...now.pose, heave: now.pose.heave + flyLift } : now.pose,
          travel: Object.fromEntries(CORNER_IDS.map((id) => [id, now.res[id].travel])) as Record<CornerId, number>,
          tireLoad: Object.fromEntries(CORNER_IDS.map((id) => [id, now.res[id].tireLoad])) as Record<CornerId, number>,
          ...(flyLift ? { lift: flyLift } : {}),
        },
      });
      o.onFrame?.(frames[frames.length - 1]!, (resume?.frameCount ?? 0) + frames.length - 1);
      if (gone) break;
    }
    // One finding per check: when it first happened and how often.
    spells.report(findings[i]!, handling);
    // Landings and big hits (round 5): a Warning above the second threshold, the rule's severity above the first.
    peak.judge(checks, findings[i]!);
    // Kickback: a jolt at the steering wheel above the limit.
    maxKick = Math.max(maxKick, kickSeg);
    kickbackFinding(checks, kickSeg, kickT, findings[i]!);
    if (gone) {
      ended = { segment: i, t: t0 + tEnd, why: gone.why, text: gone.text };
      findings[i]!.push(endFinding(ended));
      times[i] = tEnd;
      t0 += tEnd;
      stop = i;
      return;
    }
    // The driver lifted, or the tires / pedals couldn't hold the speed, and the car ended well short of it: say so.
    if (drv) { const nt = speedNote(sg, checks, { lifted, slowed, held, uEnd: uDrv, vMin, canDrive, t: t0 + tEnd }); if (nt) findings[i]!.push(nt); }
    // (The line-lock before the launch isn't part of the run's time: the clock starts when the car leaves the line.)
    times[i] = drv ? tEnd - tech.ll : tEnd;
    t0 += tEnd;
    technique[i] = techniqueText(tech, p);
    if (i < stop && o.stopWhen?.(i, findings[i]!)) stop = i;
  });
  // (No state to resume from after a run that ended: the car is off the course.)
  if (!ended) checkpoints[stop + 1] = save(stop + 1);
  const nAcc = Math.max(1, metricCount);
  const metrics: RideMeasures = {
    liftTime, bumpStopTime, duration: total,
    loadVariation: Math.sqrt(loadVarSum / Math.max(1, metricCount * 4)),
    heaveAccRms: Math.sqrt(accSum / nAcc),
    ...(H ? { maxPathError, maxSideslip } : {}),
    ...(rollMargin ? { rollMargin } : {}),
    ...(TS ? { maxSway } : {}),
    bumpWork, dissipated, ...(kickback.count ? { maxKickback: maxKick } : {}),
  };
  return { frames, findings, metrics, checkpoints, frameDt, last: stop, times, technique, ...(ended ? { ended } : {}) };

  /** The driver's steering as a steering need (for the Steering lock check and the display). */
  function handlingSteer(hs: HandlingState, straight: boolean, kappa: number): SteerNeed | null {
    return driverSteerNeed(p, car!.table, car!.L, hs, straight, kappa);
  }
}
