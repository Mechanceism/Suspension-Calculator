/**
 * Speeds as maximums (user review 4, U4e): plan the speed along a whole test from what the car can do at a
 * grip target, never above a segment's set speeds.
 *
 * The car's limits at the grip target t (a share of the tires' peak grip, default 95 %):
 *   cornering   a_y ≤ t · min(μ_front, μ_rear) · g   (bank helps: v² ≤ g (a_y,max + sign(κ) sin θ) / (|κ| cos θ))
 *   braking     each braked axle carries its share of the braking (the bias) within its grip, with the load
 *               moving forward by x·h/L: front β x ≤ t μ_f (f + x h/L), rear (1 − β) x ≤ t μ_r (r − x h/L), and
 *               within the brake system's force per axle (when modeled)
 *   driving     the driven axles (split d to the front): d x ≤ t μ_f (f − x h/L), (1 − d) x ≤ t μ_r (r + x h/L)
 * with f, r the static load shares and x in g. Braking and driving share each axle's tires with its cornering
 * (combinedLimit: the grip ellipse at the axle's load after the weight transfer); grade and rolling
 * resistance add or take away.
 * The profile v(s) on a ≈ 1 m grid: v ≤ the set speed (each segment's v₀ → v₁, as maximums) and the cornering
 * speed; a forward pass accelerates as the drive allows, a backward pass brakes as the brakes allow, so the car
 * brakes **earlier** (in the segments before) to arrive at what a turn or a braking segment needs.
 *
 * Shapes (the driver's ways of taking a segment, tried in turn when one fails over time): the plan as above
 * (brake before, hold, accelerate out); brake in / accelerate out (no throttle in the first half); coast in /
 * accelerate out (no pedals in the first half); hold the segment's lowest speed throughout; speed up in /
 * slow down out (lower at the ends, its lowest speed at the middle).
 */
import { engine, engineAsking } from '../../sim/engine';
import { G, type SegmentSpec } from './segments';

/** What the car can do (from its static grip). */
export interface PlanCar {
  /** Peak side grip ÷ load per axle at static (the tire model, load sensitivity included). */
  muFront: number;
  muRear: number;
  /** Peak braking / driving grip ÷ load per axle (default: the side grip). */
  muLongFront?: number;
  muLongRear?: number;
  /** Static front load share (0–1), CG height and wheelbase (mm). */
  frontShare: number;
  cgHeight: number;
  wheelbase: number;
  /** Track (mm): cornering moves load to the outside wheels (the inside one locks / spins first). */
  track?: number;
  /** Front shares of the braking and of the drive (0–1). */
  brakeBias: number;
  driveSplit: number;
  /** Round 24, W4: a center differential that isn't open: the front shares of the drive it allows (the best is taken). */
  driveBand?: [number, number];
  brakesFront: boolean;
  brakesRear: boolean;
  drivenFront: boolean;
  drivenRear: boolean;
  /** Brake system: the most braking force per axle (N), when modeled. */
  brakeForce?: { front: number; rear: number };
  mass: number;
  rollingResistance?: number;
  /** Powertrain (F5): the most force it pushes the car with at speed v (m/s), N. None: only the tires limit the drive. */
  drive?: (v: number) => number;
  /**
   * Powertrain: the most speed its one gear allows (m/s, the most rpm). The plan never goes faster: down a hill
   * the driver brakes to hold it (round 4, F26 — the riding lawnmower, governed to 9 km/h, was planned to roll
   * down the Rally stage's 8 % downhill to 28 km/h and spun in the next turn).
   */
  gearTop?: number;
  /**
   * Round 24, W6: several motors — the most each axle's motors push at speed v (N; Infinity: the tires only). The drive's
   * front share is then whatever the tires and these allow (`drive` the most of all of them together).
   */
  driveAxles?: (v: number) => { front: number; rear: number };
  /** Aero drag ÷ speed², N/(m/s)² (½ ρ CdA; 0 / none = no drag). */
  dragArea?: number;
  /**
   * Side grip ÷ load per axle measured in turns of these radii (m, ascending) at the planned push — e.g. a
   * locked axle scrubs more in a tight turn. Between them by curvature, beyond them the nearest; none: the
   * constant `muFront` / `muRear`.
   */
  lateralAt?: { radius: number; front: number; rear: number }[];
}

/** Each axle's side grip ÷ load in a turn of curvature `kappa` (1/m; 0 = straight). */
export const lateralMu: (car: PlanCar, kappa?: number) => { front: number; rear: number } = engine('lateralMu');

export type PlanShape = 'plan' | 'brakeIn' | 'coastIn' | 'hold' | 'accelIn';

export interface PlanOptions {
  /**
   * Grip only (round 4, F6): the segments' set speeds aren't caps — the turns, braking and accelerating are
   * limited by the grip alone, the straights by the powertrain, the drag and the rolling resistance; without a
   * powertrain by the grip and the drag alone (round 13, O5b: the top speed that stood in for it is gone — it held
   * back optimizing). The test still starts at its first segment's start speed and ends at most at its last
   * segment's end speed.
   */
  gripOnly?: { /** Segments the ladder drives at their own set speeds after all (round 4, F11). */ capped?: boolean[] };
  /**
   * Per segment (round 5): keep the wheels down over a crest (the pass rules want at least 3 on the ground): the plan
   * slows so the tires keep 30 % of their load — over a transition by its own curvature, at an abrupt crest by the
   * grade change spread over the wheelbase. Absent / false: the car may take a crest flat out (and fly).
   */
  wheelsDown?: boolean[];
  /**
   * Round 17, R12a: per segment, the share of the tires' load (0–1) to keep over a crest where `wheelsDown` (at an abrupt
   * one between two segments, the more of theirs): the ladder's crest rungs (CREST_KEEPS). Absent: 0.3.
   */
  crestKeep?: number[];
  /**
   * Round 12, N8 (the user: "a segment can be broken into smaller accelerate and braking chunks … the segments were
   * designed to be building blocks for the user, not necessarily the driver's limitation"): per segment, where (m into
   * it) its grip target and way of taking it begin — from there to its end; before it the car is driven at `base`
   * (the test's push) its own planned way. Absent / 0: the whole segment.
   */
  from?: number[];
  /** The push outside a segment's stretch (`from`); absent: the segment's own target throughout. */
  base?: number;
  /**
   * Round 13, O4: the planned line (line.ts): its curvature (1/m, + left) and its length per metre of road at a distance s
   * along segment i. The cornering limits then come from the line's curvature at each point (not the segment's one
   * radius) and the speeds change over the line's length; the plans carry both (`k`, `l`). Absent: the road's center.
   * (A segment with a lateral g set keeps it.)
   */
  line?: (segment: number, s: number) => { k: number; stretch: number };
  /**
   * Round 13, O11: per segment, the speed through its turns as a share of what its push corners at (within its stretch,
   * `from`): the turn taken slower while the braking into it and the accelerating out keep the push. Absent / 1: all of it.
   */
  corner?: number[];
  /**
   * Round 18, S9: per segment, its steady drift's acceleration toward the turn's centre (V² / R, m/s²; null: not a
   * drift): through its turn no faster than the drift holds there (√(that ÷ the curvature)).
   */
  drift?: (number | null)[];
  /**
   * Round 18, S12: per segment, the share of their grip the tires have at their temperature as the driver feels it (the
   * last drive's as it began the segment; on the first, soaked at the air's): its grip targets that much lower (cold
   * slicks taken gently, warm ones pushed). Absent / 1: all of it.
   */
  gripFeel?: number[];
  /**
   * Round 18, S13: the wind along the course felt (m/s, + against the car's motion) at a distance s along segment i: the
   * drag on the speed through the air (v + it). Absent: still air.
   */
  headwind?: (segment: number, s: number) => number;
}

/** The most speed over a crest of curvature κ (1/m, < 0) that leaves the tires `keep` of their load (30 %): √((1 − keep)·g·cos γ ÷ |κ|). */
export const crestSpeed = (kappa: number, grade = 0, keep = 0.3) => (kappa < 0 ? Math.sqrt((Math.max(0, 1 - keep) * G * Math.cos(grade)) / -kappa) : Infinity);
export const SHAPE_LABEL: Record<PlanShape, string> = {
  plan: 'brake before, accelerate out', brakeIn: 'brake in, accelerate out', coastIn: 'coast in, accelerate out',
  hold: 'hold the speed', accelIn: 'speed up in, slow down out',
};

/**
 * A segment's planned speeds: v at distances s along it (m, m/s; s from 0 to its distance, piecewise constant acceleration).
 * Round 13, O4, on the planned line: `k` the line's curvature at each point (1/m, + left) and `l` the distance along the
 * line from the segment's start (m) — the time and the acceleration are over the line's length.
 */
export interface SegmentPlan { s: number[]; v: number[]; k?: number[]; l?: number[] }

/** The most braking and driving (in g, before cornering takes its share) at a grip target. */
export const longLimits: (car: PlanCar, target: number, kappa?: number) => { brake: number; drive: number; lateral: number } = engine('longLimits');

/**
 * The most braking or driving (g) while cornering at a_y (g): each axle within its grip ellipse at its load
 * after the fore-aft weight transfer, (F_x / μ_x W_axle)² + (F_y / μ_y W_axle)² ≤ t², with the cornering
 * split by the static loads (F_y = share · a_y) and the braking / driving by the bias / split; within the
 * brake system's force. Solved by bisection (the use grows with x).
 */
export const combinedLimit: (car: PlanCar, target: number, ay: number, kind: 'brake' | 'drive', kappa?: number) => number = engine('combinedLimit');

/**
 * Round 24, W6: the most driving (g) with each axle's own motors (`push`, N): the best front share s within the tires'
 * combined limit, with F·s ≤ the front's push and F·(1 − s) ≤ the rear's.
 */
export const axlesDriveLimit: (car: PlanCar, target: number, ay: number, kappa: number, push: { front: number; rear: number }) => number = engine('axlesDriveLimit');

/**
 * Plan the speeds of a chain of segments. `target` and `shape` per segment (a grip target and a way of taking
 * it); the result has each segment's planned speeds and the whole test's time.
 */
export const planSpeeds: (segments: SegmentSpec[], car: PlanCar, target: number[], shapeIn?: PlanShape[], opts?: PlanOptions) => { plans: SegmentPlan[]; time: number } = engineAsking('planSpeeds');

// ---------------------------------------------------------------- reading a plan

/** Time to cover a plan (constant acceleration between its points). */
export const planDuration: (pl: SegmentPlan) => number = engine('planDuration');
/** O4: the planned line's curvature at distance s along the segment (1/m, + left; null: planned on the road's center). */
export const planCurvature: (pl: SegmentPlan, s: number) => number | null = engine('planCurvature');

/** Planned speed and acceleration at distance s along the segment. */
export const planAt: (pl: SegmentPlan, s: number) => { v: number; a: number } = engine('planAt');
/** Where the car is t seconds into the segment: distance, speed, acceleration. */
export const planAtTime: (pl: SegmentPlan, t: number) => { s: number; v: number; a: number } = engine('planAtTime');
