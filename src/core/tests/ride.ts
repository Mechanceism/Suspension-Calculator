/**
 * Ride over time (Phase B): what the run over time shares — its options and result (`RideOptions`, `RideRun`, the
 * checkpoints, the ride measures), the course limits (off course, spun), the tire ratings, and the bookkeeping the run
 * judges by (the instant checks and their spells, landing peaks, kickback, the end / stuck texts, the speed note, the
 * techniques, the driver's steering need). The run itself is on the 3D world model: `rideWorld` (rideWorld.ts, world.ts;
 * docs/MATH.md § Tests, Phase B). Round 11, M3f2: the old road-frame model (`rideOn`: 7 degrees of freedom in a frame that
 * follows the road, with its flight code) is gone.
 */
import type { VehicleProblem, AssembledVehicle } from '../optimize/vehicle';
import { CORNER_IDS, isLeft, type CornerId, type CornerResult, type VehicleCorner, type VehicleResult } from '../vehicle/vehicle';
import { localPatch } from '../tire/geometry';
import type { TireTemps } from '../tire/thermal';
import { tireForce } from '../tire/model';
import { PROFILES, type Finding, type CheckProfile, type CheckSetting } from './checks';
import { injuryDirection, type Axis } from './injury';
import { steeringWheelAngle, type SteerNeed } from './steer';
import { effAt, type DriverSpec, type SteerTable } from './handling';
import type { PlaybackFrame, TestSegmentSpec } from './run';
import type { PlannedLine } from './line';
import type { DrivePoint } from './driveUse';
import type { PartUse } from './partUse';
import { steerBrakeTied } from './steerBrake';
import { steeringEffort } from '../suspension/steeringEffort';
import { steeringLoads } from '../suspension/steering';
import { characteristics } from '../suspension/characteristics';
import { inputPerRev } from './steer';
import { vec3, sub, dot, cross, normalize } from '../math/vec3';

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

/** The car's whole state at the start of a segment (opaque), to resume a ride from there. */
export interface RideCheckpoint {
  segment: number;
  /** Frames recorded before it (over the whole run). */
  frameCount: number;
  frameDt: number;
  state: unknown;
}

/** Whether the rear wheels are powered (the handbrake note: the clutch goes in). */
const cut0 = (p: VehicleProblem) => (p.handbrake ?? ['RL', 'RR'] as const).some((id) => (p.settings[id]?.drive ?? 'none') !== 'none');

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

/**
 * Off course / spun (round 4, F25): with the driver steering, the run ends — did not finish — when the car's
 * center is more than OFF_COURSE_WIDTHS of its own width off the line (and at least one width past the pass
 * rules' lane), or it points more than SPUN_ANGLE away from the path (across it or back). Past that the planar
 * model (made for moderate sliding, its sideslip held at ≈ 40°) and a driver steering at full lock toward a
 * line metres away mean nothing: the run used to go on, the car weaving or crawling backwards far from the course.
 */
export const OFF_COURSE_WIDTHS = 2;
export const SPUN_ANGLE = Math.PI / 2;

/**
 * How far off the line (m) the car's center may go before it is off course. With a track width (round 13, O2: the
 * course type or the segment's own): the whole car past the track's edge, (track + car width) / 2. Else for a lane (share
 * of the car's width, 2 = 200 %; in an optimize run of the starting car's width `laneCar`): a car width past the lane's
 * edge, at least OFF_COURSE_WIDTHS car widths.
 */
export const offCourseLimit = (carWidth: number, lane: number, track?: number, laneCar?: number) => {
  if (track !== undefined && track > 0) return (track + carWidth) / 2;
  const t = lane * (laneCar !== undefined && laneCar > 0 ? laneCar : carWidth);
  return Math.max(OFF_COURSE_WIDTHS * carWidth, (t - carWidth) / 2 + carWidth);
};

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
    how: Array.from({ length: n }, (_, i) => (i < from ? prev.how?.[i] : next.how?.[i])),
    technique: Array.from({ length: n }, (_, i) => (i < from ? prev.technique?.[i] : next.technique?.[i])),
    tireTemps: Array.from({ length: n }, (_, i) => (i < from ? prev.tireTemps?.[i] : next.tireTemps?.[i])),
    tireStart: Array.from({ length: n }, (_, i) => (i < from ? prev.tireStart?.[i] : next.tireStart?.[i])),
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

const DEG = 180 / Math.PI;

export { rimDamping } from './tireTable';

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

/** One spell over the limit that loses this much speed (m/s, ≈ 1 km/h) fails; less is noted. */
export const LOST_SPEED_FAIL = 1 / 3.6;

// ── Round 11, M3e2: how a run is judged (shared by the old model, rideOn, until M3f2, and rideWorld) ──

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

/**
 * Round 21, V2: *Steering too heavy* over a segment — the driver's most torque on the steering wheel as a share of their
 * strength, when, and how long the steering held them back (pushed: the tires turned the wheel against them).
 */
export function steerHeavyFinding(checks: CheckProfile, peak: { share: number; torque: number; t: number }, limited: number, pushed: boolean, out: Finding[]) {
  const c = checks.steerHeavy ?? PROFILES.default.checks.steerHeavy;
  if (!c || c.severity === 'pass' || !(peak.share > 0)) return;
  const failAt = (c.threshold ?? 100) / 100, warnAt = (c.threshold2 ?? 80) / 100;
  const pct = Math.round(peak.share * 100), nm = peak.torque < 10 ? peak.torque.toFixed(1) : peak.torque.toFixed(0);
  const held = limited > 0.05 ? `; the steering held the driver back for ${limited.toFixed(1)} s${pushed ? ' (the tires pushed the wheel back against them)' : ''}` : pushed ? '; the tires pushed the wheel back against them' : '';
  if (peak.share >= failAt - 0.005 || pushed) out.push({ check: 'steerHeavy', severity: c.severity, t: peak.t, text: `Steering too heavy: the driver needed ${nm} N·m at the steering wheel at ${peak.t.toFixed(1)} s (${pct} % of their strength)${held}` });
  else if (peak.share > warnAt) out.push({ check: 'steerHeavy', severity: 'warn', t: peak.t, text: `Heavy steering: ${nm} N·m at the steering wheel at ${peak.t.toFixed(1)} s (${pct} % of the driver's strength; warn at ${Math.round(warnAt * 100)} %)${held}` });
}

/** The run ended (did not finish): its finding. */
export const endFinding = (e: RideEnd): Finding => ({ check: e.why === 'rolledOver' ? 'rollover' : e.why === 'stuck' ? 'speedNotReached' : 'offCourse', severity: 'fail', t: e.t, text: `${e.text}: the run ended at ${e.t.toFixed(1)} s (did not finish)` });

/** A multiple for a message: 4.5, 3 (no trailing zeros). */
export const fmtX = (x: number) => String(Number(x.toFixed(2)));

/** A multiple reached, against a limit: to 1 decimal, or 2 where 1 would read as the limit itself (4.52 past 4.5). */
export const reachedX = (r: number, limit: number) => (Number(r.toFixed(1)) === Number(limit.toFixed(2)) ? r.toFixed(2) : r.toFixed(1));

/**
 * Part overloaded (round 11, M4a), at a segment's end when nothing broke: the highest force at a tire as a multiple of its
 * corner's static load (`part`). Above its second threshold: a Warning; past the corner's rating with every part within
 * its own (`over`): it held, a Warning. Past the rating with a part past its own (or, `over` not given, a corner without
 * parts of its own): broken, as `brokeFindings`.
 */
export function partFinding(po: CheckSetting, part: { r: number; id: CornerId; t: number }, out: Finding[], over?: PartOver | null): void {
  if (po.severity === 'pass' || !(part.r > 0)) return;
  const limit = po.threshold ?? 4.5, warn = po.threshold2 ?? 3;
  // Not given: a corner without parts of its own (its rating decides).
  const o = over === undefined ? (part.r > limit ? { ...part, ratio: part.r / limit, worst: null } : null) : over;
  if (o && o.ratio > 1) return brokeFindings(po, [{ id: o.id, part: o.worst?.part ?? null, t: o.t, r: o.r, ratio: o.worst?.ratio ?? o.ratio, again: [] }], out);
  const x = `${reachedX(part.r, part.r > limit ? limit : warn)}× its static load`;
  // Past the corner's rating, every part within its own: it held.
  if (part.r > limit) out.push({ check: 'partOverload', severity: 'warn', corners: [part.id], t: part.t, text: `${part.id} loaded hard: the force at its tire reached ${x} at ${part.t.toFixed(1)} s, past its rating (${fmtX(limit)}×), but none of its parts past their own${o?.worst ? ` (the most, its ${o.worst.part}: ${o.worst.ratio.toFixed(2)}×)` : ''}: it held` });
  else if (part.r > warn) out.push({ check: 'partOverload', severity: 'warn', corners: [part.id], t: part.t, text: `${part.id} loaded hard: the force at its tire reached ${x} at ${part.t.toFixed(1)} s (warn at ${fmtX(warn)}×, it breaks at ${fmtX(limit)}×)` });
}

/** Round 11, M4c: the driver's most injury risk over a segment (β against a risk level's limits) and when; its top direction. */
export interface InjuryPeak { beta: number; axis: Axis; dr: number; limit: number; t: number }

/**
 * Driver injury (round 11, M4c), at a segment's end: past the limits for about 5 % risk (× the rule's threshold) with the
 * rule's severity; else past those for about 0.5 % (× its second threshold) a Warning. `med` and `low`: the most β against
 * each level's limits.
 */
export function injuryFinding(set: CheckSetting, med: InjuryPeak | null, low: InjuryPeak | null, out: Finding[]): void {
  if (set.severity === 'pass') return;
  const fAt = set.threshold ?? 1, wAt = set.threshold2 ?? 1;
  const dr = (m: InjuryPeak) => `thrown ${injuryDirection(m.axis, m.dr)} at ${m.t.toFixed(1)} s, a dynamic response of ${Math.abs(m.dr).toFixed(1)}`;
  if (med && med.beta > fAt) {
    out.push({ check: 'driverInjury', severity: set.severity, t: med.t, text: `Driver injury: ${dr(med)} (the limit for about 5 % risk of injury: ${Math.abs(med.limit).toFixed(1)}${fAt !== 1 ? `, failing at ${fmtX(fAt)}× it` : ''}); all directions together ${med.beta.toFixed(2)}× their limits` });
  } else if (low && low.beta > wAt) {
    out.push({ check: 'driverInjury', severity: 'warn', t: low.t, text: `Driver shaken hard: ${dr(low)}, past ${Math.abs(low.limit).toFixed(1)} (about 0.5 % risk of injury; all directions together ${low.beta.toFixed(2)}× those limits${med ? `, ${med.beta.toFixed(2)}× the 5 % ones` : ''})` });
  }
}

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

/** The times a corner broke again (to 0.1 s, each once), at most 5 listed. */
const againNote = (a: string[]) => {
  if (!a.length) return '';
  return `, again at ${a.slice(0, 5).join(', ')} s${a.length > 5 ? ` and ${a.length - 5} more time${a.length > 6 ? 's' : ''}` : ''}`;
};

/**
 * The segment's breaks, one finding per corner in the order they first broke: a Fail, when it broke (and again), its
 * parts that broke (the furthest past its own rating first; one that first broke later: from when), the most the force at
 * its tire reached. Each part mended, the run went on. With parts set not to break (*breaks* unticked): noted as
 * overloaded with the rule's severity.
 */
export function brokeFindings(po: CheckSetting, broken: Broken[], out: Finding[]): void {
  if (po.severity === 'pass') return;
  const limit = po.threshold ?? 4.5;
  const byCorner = new Map<CornerId, Broken[]>();
  for (const b of broken) byCorner.set(b.id, [...(byCorner.get(b.id) ?? []), b]);
  const corners = [...byCorner.values()].map((bs) => ({ bs, t: Math.min(...bs.map((b) => b.t)) })).sort((x, y) => x.t - y.t);
  for (const { bs, t } of corners) {
    const id = bs[0]!.id, at = t.toFixed(1);
    const again = [...new Set(bs.flatMap((b) => [b.t, ...b.again]).map((x) => x.toFixed(1)))].filter((x) => x !== at).sort((x, y) => Number(x) - Number(y));
    const r = Math.max(...bs.map((b) => b.r));
    const parts = bs.filter((b) => b.part).sort((x, y) => y.ratio - x.ratio)
      .map((b, k) => `${b.part} ${b.ratio.toFixed(2)}×${k ? '' : ' its own rating'}${b.t.toFixed(1) !== at ? ` (from ${b.t.toFixed(1)} s)` : ''}`);
    const which = parts.length ? `${parts.join(' · ')}; ` : '';
    const force = `the force at its tire reached ${reachedX(r, limit)}× its static load`;
    out.push(po.noBreak
      ? { check: 'partOverload', severity: po.severity, corners: [id], t, text: `${id} overloaded at ${at} s${againNote(again)}: ${which}${force}, past its rating (${fmtX(limit)}×) (parts set not to break)` }
      : { check: 'partOverload', severity: 'fail', corners: [id], t, text: `${id} broke at ${at} s${againNote(again)}: ${which}${force} (it breaks at ${fmtX(limit)}×); mended${again.length ? ' each time' : ''}, the run went on` });
  }
}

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

/**
 * Round 33, D2: the pedal driver left the segment faster than its end speed (the plan's, else the set one) by more than
 * the rule's margin (km/h): it didn't slow down in time (null: within it, a coasted segment, one driven in the *Drift*
 * style — its throttle sets the drift's angle, not the speed (R12c): the supercar's powered-over drift turn left at 42
 * km/h against 32 planned, and failing it the ladder slowed the turn until it didn't drift — or the rule off).
 */
export function endSpeedNote(sg: TestSegmentSpec, checks: CheckProfile, d: { uEnd: number; t: number }): Finding | null {
  if (sg.coast || sg.style === 'drift') return null;
  const c = checks.endSpeed ?? PROFILES.default.checks.endSpeed;
  if (c.severity === 'pass') return null;
  const vEnd = sg.plan && sg.plan.v.length ? sg.plan.v[sg.plan.v.length - 1]! : sg.v1;
  const margin = (c.threshold ?? 0) / 3.6;
  if (!(d.uEnd > vEnd + margin)) return null;
  const kmh = (v: number) => (v * 3.6).toFixed(0);
  return { check: 'endSpeed', severity: c.severity, t: d.t, text: `Over the end speed: ${kmh(d.uEnd)} km/h at the end instead of ${kmh(vEnd)} km/h${sg.plan ? ' (planned)' : ''} — the driver didn't slow down in time (more than ${(c.threshold ?? 0).toFixed(0)} km/h over)` };
}

/** What the driver did with both pedals (or the handbrake) in a segment, by the driving style (undefined: nothing). */
export function techniqueText(tech: { hbPulls: number; hbTime: number; lfb: number; ll: number; sbTime?: number; sbMost?: number; slides?: number; slideTime?: number; driftTime?: number; driftSum?: number; llTread?: [number, number]; entries?: { clutch: number; power: number; swapped?: number; sized?: number } }, p: VehicleProblem): string | undefined {
  const did: string[] = [];
  // Round 17, R12c: a drift held through the turns.
  if ((tech.driftTime ?? 0) > 0.05) did.push(`held a drift (${tech.driftTime!.toFixed(1)} s at ${((tech.driftSum! / tech.driftTime!) * 180 / Math.PI).toFixed(0)}° on average: countersteering, the throttle setting the angle)`);
  // Round 13, O6: the slides the driver caught.
  if (tech.slides && (tech.slideTime ?? 0) > 0.05) did.push(`caught ${tech.slides === 1 ? 'a slide' : `${tech.slides} slides`} (${(tech.slideTime ?? 0).toFixed(1)} s: countersteering, a steady throttle, no braking)`);
  // Round 18, S9: the other ways into a drift, the countersteer begun with them.
  const into = (n: number) => (n === 1 ? 'the turn' : `${n} turns`);
  if (tech.entries?.clutch) did.push(`clutch kick into ${into(tech.entries.clutch)} (the rears spun up${tech.entries.sized ? `, ${tech.entries.sized === tech.entries.clutch ? '' : `${tech.entries.sized} of them `}held to the swing the steering's lock can catch` : ''}) to start the slide`);
  // (Round 21, V5: the kick asked for, swapped for the handbrake: even a gentle one swings the rear past what the lock catches.)
  if (tech.entries?.swapped) did.push(`the handbrake in place of the clutch kick asked for into ${into(tech.entries.swapped)} (even a gentle kick would swing the rear past what the steering's lock can catch)`);
  if (tech.entries?.power) did.push(`powered over into ${into(tech.entries.power)} (the throttle past the rears' grip) to start the slide`);
  if (tech.hbPulls) did.push(`handbrake into ${tech.hbPulls === 1 ? 'the turn' : `${tech.hbPulls} turns`} (${tech.hbTime.toFixed(1)} s, ${p.handbrake ? `${p.handbrake.join(', ')} braked` : 'the rear wheels braked'} to their grip${cut0(p) ? ', clutch in' : ''}) to start the slide`);
  // (Round 24, W10: the steering brake, past its share of the lock.)
  if ((tech.sbTime ?? 0) > 0.05) {
    const tied = steerBrakeTied(p);
    did.push(`the steering brake on the inside wheel (${tech.sbTime!.toFixed(1)} s, at most ${((tech.sbMost ?? 0) * 100).toFixed(0)} % of its grip) to pivot the car${tied.length ? ` — ${tied.join(', ')} tied to the other wheel on the axle (a locked differential or a brake before it), so it braked both, as a handbrake` : ''}`);
  }
  if (tech.lfb > 0.05) did.push(`left-foot braking into the turns / crests (${tech.lfb.toFixed(1)} s, the throttle kept on)`);
  // (Round 18, S8: the rears' tread warmed by it.)
  const warmed = tech.llTread ? `, the rears' tread warmed from ${tech.llTread[0].toFixed(0)} to ${tech.llTread[1].toFixed(0)} °C` : '';
  if (tech.ll > 0.05) did.push(`line-lock burnout before the launch (${tech.ll.toFixed(1)} s, the front brakes holding the car while the rears spun${warmed}; not timed)`);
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
