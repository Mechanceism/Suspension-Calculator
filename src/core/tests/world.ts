/**
 * The car in one world frame (round 11, M3b; docs/MATH.md § Tests, the ride in one world frame).
 *
 * The body's position and orientation (6 movements) and the four wheel travels, in world coordinates (m; x, y the
 * course's top view, z up) — no road frame, no switch to a level frame in the air. Each tire pushes along the road's
 * normal under it by how far it is squashed against the road there (surface.ts); a wheel off the ground carries
 * nothing; the body turns about its own center of mass whatever touches.
 *
 * Generalized speeds u = (v, ω, q̇): the body origin's velocity and the body's angular velocity (both world), and each
 * travel's rate. Every mass is a point on the body or a wheel center (the sprung body also has its inertia about its
 * CG); a point's velocity is J·u with J = [I | −[r]× | ∂p/∂q], so the mass matrix is Σ m JᵀJ (+ the body's inertia)
 * and the generalized forces Σ JᵀF, less the velocity terms m Jᵀ(ω×(ω×r) + 2 ω×ṗ_q) and ω×(Iω) (Kane's equations).
 * The suspension's own forces (springs and bump stops, the anti-roll bar / heave spring, the dampers) act along the
 * travels as in the steady solve.
 *
 * The body's axes are the vehicle frame's (x left, y up, z forward, front axle at z = 0, mm in the corner tables);
 * its orientation R takes them to the world (a unit quaternion).
 *
 * M3c, the tires along the road (given a `WorldDrive`: each wheel's steer angle, drive force and brake): in the road's
 * plane at each contact, the wheel's heading (its spin axis there, turned by its steer angle) and the contact's own
 * velocity give the side force by the tire's Magic Formula (load, camber to the road, pressure) through its slip angle,
 * and the drive and brake forces as asked, within the friction ellipse (the handling model's rules). Two small states per
 * tire carry the low speeds: the side force follows the slip over a relaxation length (at rest a spring, so a car parked
 * across a slope stays put), and the brake grips through a short stick-slip deflection (so a braked car stops and holds).
 *
 * M3c2, the tire on the road's own shape (the surface decides): on smooth road the tire stands on an effective plane (the
 * tangent plane, or across a grade change the plane through the road under its footprint) and its force comes from its
 * table; where rough surface or a bump / pothole is in reach the patch follows the real road (roadPatch: the slices cut
 * by the road under them), so a tire straddles a ridge, bridges a short pothole, and an edge ahead pushes it back.
 *
 * M3e1, the air and the rolling (given a `WorldDrive`): drag against the body's motion through the air at the drag height,
 * lift / downforce at each axle by the body's ride height there over the road, the side force against the sideslip at its
 * center of pressure; each rolling tire's resistance (crr × its load) against its rolling, at its wheel center. And each
 * world state read back as the steady solve's `VehicleResult` (`result`): in a road frame under the car, for the checks.
 *
 * M3f, towing: the trailer is a second body on the hitch ball (its three turns; its place follows from the car's), its mass
 * at its CG with its inertia about it, its two tires on the road under them (a spring and damper each, pressed to its static
 * load at rest; the side force by its slip through a relaxation length; its brakes, its rolling resistance). The hitch's
 * force on the car comes out of the trailer's own motion; sway and jackknifing are its motion.
 */
import type { VehicleProblem, AssembledVehicle } from '../optimize/vehicle';
import { vehicleInputOf } from '../optimize/vehicle';
import {
  CORNER_IDS, placement, sprungProperties, solveVehicle, sharedForce, linkForce, damperForce, isFront, isLeft, NO_SHARED, brakeOnChassis, tirePressure,
  capacities, gripSummary, frameHalves, type CornerId, type VehicleCorner, type VehicleResult, type CornerResult,
} from '../vehicle/vehicle';
import { mfLateral, mfLateralSetup, mfLateralBy, mfPeaks, mfPeakSlips, DEFAULT_MF, type TireGrip } from '../tire/magicFormula';
import { aeroForces, aeroLoads, loadsSummary } from '../vehicle/aero';
import { shaftMoment, coupleForce, type AxleShaft } from '../vehicle/torqueReaction';
import { handlingGrip } from './handling';
import { springForce } from '../suspension/spring';
import { solveLinear } from '../math/linalg';
import { G, type BrokenPart } from './segments';
import { tireTable, rimDamping, TIRE_GRID, type TireTable } from './tireTable';
import { surfaceAt, surfaceInto, SurfaceSlot, centerAt, bumpsNear, crestNear, type SurfaceMap, type Footprint } from './surface';
import { roadPatch } from '../tire/geometry';
import { tireForce, solveLoadedHeight } from '../tire/model';
import { hitchPoint } from '../vehicle/towing';
import { CornerTable, type CornerSampleAt } from '../vehicle/cornerTable';
import type { AxleSampleAt } from '../vehicle/axleTable';

export type V3 = [number, number, number];
type Quat = [number, number, number, number];

export interface WorldState {
  /** The body origin (the vehicle frame's: the front axle's center at its design height), m, world. */
  p: V3;
  /** Orientation: unit quaternion (w, x, y, z) taking the vehicle frame's axes to the world's. */
  o: [number, number, number, number];
  /** Travels, m (+ bump), FL FR RL RR. */
  q: [number, number, number, number];
  /** Velocity of the body origin and angular velocity (world), m/s and rad/s; travel rates, m/s. */
  v: V3;
  w: V3;
  qd: [number, number, number, number];
  /** Each tire's side deflection, m (+ left: the slip angle it gives is atan(η / σ)), and its brake's stick deflection, m (M3c). */
  eta: [number, number, number, number];
  /** Round 31, R2: with a frame twist, the rear half's twist from the front's (rad, + lifts its left side) and its rate (rad/s). */
  tw?: [number, number];
  xi: [number, number, number, number];
  /** M3f, towing: the trailer's orientation (unit quaternion: its axes — x left, y up, z forward, as the car's — to the world's), its angular velocity (world, rad/s) and its tires' side deflections (m; left, right). Its hitch ball is the car's. */
  trailer?: { o: Quat; w: V3; eta: [number, number] };
}

/** One tire's contact now. */
export interface WorldTire {
  /** Vertical (normal) load, N, and the road's normal there. */
  load: number;
  normal: V3;
  /** Contact point and wheel center, world, m; spin axis (outboard), world. */
  contact: V3;
  wheelCenter: V3;
  axis: V3;
  /** Wheel-center height over the road along its normal, mm, and the wheel's tilt to it (axis · normal). */
  h0: number;
  tilt: number;
  /** The road under it: segment (the lookup's hint). */
  segment: number;
  /** M3c2: the patch follows the road's own shape (rough surface, a bump / pothole in reach); false: on an effective plane. On the road's shape `normal` is the force's direction (leaning back from an edge ahead) and h0 the height on flat ground that squashes the tire as deep. */
  follows: boolean;
  /** Along the road (M3c; 0 without a WorldDrive): force forward along the wheel's heading and to its left, N; the slip angle the force sees (rad); the contact's speed along and across the wheel, m/s; camber to the road (rad, + top to the left); the tire's longitudinal peak, N; whether its forward force was held at the grip (wheelspin, lock-up, ABS). */
  fx: number;
  fy: number;
  slip: number;
  vx: number;
  vy: number;
  gamma: number;
  capX: number;
  /** Its side peak, N (M3d: what's left of its grip along the road for the driver is capX √(1 − (fy / capY)²)). */
  capY: number;
  atLimit: boolean;
  /** M3e1: the drive and brake forces asked (before the grip holds them: the brake's ≤ 0 rolling forward), N; the rolling resistance, N (along the wheel, − against its rolling). */
  driveAsk: number;
  brakeAsk: number;
  roll: number;
  /** M3e1: the contact on the effective plane (the road without its rough surface and bumps), world, m: the ground for ride heights. */
  plane: V3;
  /** Round 11: on a join where the grade changes — its footprint spanning it, or on a crest's / ledge's edge: its normal is the plane through both sides' or the edge's push, not the road's on either side. */
  edge: boolean;
}

export interface WorldEval {
  /** u̇ = (v̇, ω̇, q̈). */
  acc: number[];
  tires: Record<CornerId, WorldTire>;
  /** Each corner's spring force (N) and spring length (mm). */
  spring: Record<CornerId, { force: number; length: number }>;
  /** The tire states' rates (η̇, ξ̇), m/s. */
  rates: { eta: number[]; xi: number[] };
  /** M3e1: the aero forces now, N (drag against the motion; lift + up along the body, − = downforce; side + to the body's left); null without aero or at rest. */
  aero: { drag: number; liftF: number; liftR: number; side: number; outside?: string[] } | null;
  /** M3e2: the power the dampers and the tires' damping turn into heat now, W. */
  diss: number;
  /** M3f: the trailer now (towing), else null. */
  trailer: TrailerEval | null;
}

/** M3f: the trailer's shape for drawing it (m): hitch to axle, the ball's height over the ground, its track, its CG's height over the ball. */
export interface TrailerSize { length: number; hitchHeight: number; track: number; cgUp: number }

/** M3f: the trailer at an evaluation. */
export interface TrailerEval {
  /** The hitch ball (world, m), its velocity (m/s), and the trailer's force on the car there (world, N). */
  hitch: V3;
  hitchV: V3;
  force: V3;
  /** Its forward and up axes (world, unit). */
  fwd: V3;
  up: V3;
  /** Its tires (left, right): load (N), contact (world, m), the road's normal, side force (N, to the wheel's left), forward force (N), speed along the wheel (m/s). */
  tires: { load: number; contact: V3; normal: V3; fy: number; fx: number; vx: number }[];
  /** Its tires' side deflection rates, m/s. */
  etaRate: [number, number];
}

/** M3e2: the road's plane under the car (through the four contacts' ground, at their mean normal): the body origin's foot on it and its axes (world, unit; forward along the body's heading in it). */
export interface RoadFrame { O: V3; left: V3; up: V3; fwd: V3; /** The body origin's height above it, m. */ h: number }

/**
 * What the wheels are asked to do (M3c). Given (even empty), the tires push along the road too; without it only along
 * its normal (M3b). Steer: each wheel's heading change, rad (+ = its front toward the left); drive: its forward force, N
 * (− = engine braking); brake: the most braking force its brake can give, N (≥ 0; it opposes the wheel's rolling).
 */
export interface WorldDrive {
  steer?: Partial<Record<CornerId, number>>;
  drive?: Partial<Record<CornerId, number>>;
  brake?: Partial<Record<CornerId, number>>;
  /** M3f, towing: the most the trailer's brakes give (both tires), N. */
  trailerBrake?: number;
}

/** Below this contact speed (m/s) the tire's low-speed damping comes in (full at rest), as the handling model's kinematic speed. */
export const LOW_SPEED = 3;
/** Shortest relaxation length (m), and per m/s of speed (s: the slip settles within two 2 ms steps at any speed). */
const RELAX_MIN = 0.02, RELAX_PER_SPEED = 0.004;
/** Round 18, S7: a rubber bump stop's hysteresis turns over within this speed of its compression, m/s (none at rest). */
const HYST_SPEED = 0.01;
/** The brake's stick deflection before it slips, m. */
const HOLD = 0.005;
/** Damping ratio of the tire's rest stiffness at low speed (on the corner's static share of the mass). */
const ZETA = 0.5;
/** M3f: the trailer tires' (and springs') static deflection, m, and their damping ratio; the trailer tires' friction (the old sway model's) and cornering stiffness per N of load (per rad). */
const T_SAG = 0.04, T_ZETA = 0.3, T_MU = 0.9, T_CS = 7;
/** A tire off the road lets go of its deflections at this rate, 1/s. */
const AIR_RATE = 50;
/** The side deflection stops at this slip angle (rad, ≈ 40°: the handling model's limit). */
const SLIP_LIMIT = 0.7;
/** Rolling resistance fades through rest over this rolling speed, m/s (tanh). */
const ROLL_FADE = 0.3;

export interface WorldCar {
  corners: VehicleCorner[];
  /** The sprung body: mass (kg), CG (vehicle frame, mm) and inertia about it (kg·m²: pitch about x, yaw about y, roll about z). */
  sprung: { mass: number; cg: { x: number; y: number; z: number }; inertia: V3 };
  totalMass: number;
  /** Each tire's load at rest (the steady solve). */
  staticLoad: Record<CornerId, number>;
  /** The steady solve at rest on level ground. */
  steady: VehicleResult;
  /** At rest on the course at a distance from its start (the front axle over it; settled as on level ground, then turned with the road). */
  place(total: number): WorldState;
  evaluate(st: WorldState, drive?: WorldDrive): WorldEval;
  /** One step of h seconds (RK4; wheels stopped at their travel limits by an impulse). */
  step(st: WorldState, h: number, drive?: WorldDrive): WorldEval;
  /** The whole car's center of mass (world, m) and its velocity. */
  centerOfMass(st: WorldState): { p: V3; v: V3 };
  /** Kinetic + gravity + spring + tire energy, J (for checks). */
  energy(st: WorldState): number;
  /** Angular momentum about the whole car's center of mass, world, kg·m²/s (for checks). */
  angularMomentum(st: WorldState): V3;
  /** Heading (rad, from +x toward +y), pitch (rad, + nose up) and roll (rad, + right side down) of the body. */
  attitude(st: WorldState): { heading: number; pitch: number; roll: number };
  /**
   * M3e1: a world state read back as the steady solve's result (for the checks), from its evaluation with a drive. The
   * frame: the road's plane under the car (through the four contacts' ground, at their mean normal), z its heading along
   * that plane, the design ground at y = groundY under the body origin: the pose is the body's heave, roll and pitch to the
   * road, each corner's contact, wheel center and axis are in it. Forces are the tires' (the side force they give, the
   * drive and brake asked); the grip as the driven car uses it (a tire past its peak slip slides).
   */
  result(st: WorldState, e: WorldEval, o?: { notes?: string[]; unmet?: VehicleResult['unmet'] }): VehicleResult;
  /** M3e2: the frame `result` reads the state in. */
  roadFrame(st: WorldState, e: WorldEval): RoadFrame;
  /**
   * M3f: towing, the trailer's mass (kg), the share of its own braking its brakes give, hitch to axle (m); null without one.
   * For drawing it (M3f, in its own frame from the ball, m): `size` — hitch to axle, the ball's height over the ground, its
   * track, its CG's height over the ball.
   */
  trailer: { mass: number; brakeShare: number; hitchToAxle: number; size: TrailerSize } | null;
  /** M3f: the trailer's place in a state (its hitch ball in the world, m, and its orientation), for drawing it; null without one. */
  trailerAt(st: WorldState): { hitch: V3; o: Quat } | null;
  /** M3e2: the road lookups' guesses (each wheel's segment and last contact) to save with a state, and to restore them (resuming a run). */
  memory(): unknown;
  recall(m: unknown): void;
  /**
   * M3e3: the ground held raised under single wheels (mm; a segment's `bumps`: a block or a hole under one wheel for the
   * whole segment, as the old model's ground offsets). Each tire meets its road raised by that much; the road frame and
   * the ride heights keep the road itself (so the result reads it as the corner's ground offset).
   */
  hold(offsets: Partial<Record<CornerId, number>>): void;
  /** Round 17, R10b: a part broken from now on (the failure test), or none; `lost`: the wheels left without drive or brakes by it (read by the driver). */
  setBroken(b: BrokenPart | null): void;
  lost: { drive: Record<CornerId, boolean>; brake: Record<CornerId, boolean> };
  /**
   * Round 18, S7: the frame's rating at each wheel's bump travel stop (N at its tire; null: it never gives). Past it the frame
   * gives way at that force and doesn't spring back: the wheel goes up into the body (corners on their own tables only).
   */
  setFrameGive(at: Partial<Record<CornerId, number>> | null): void;
  /** What has given way since the car was placed: each corner's wheel moved up into the body (mm) and the energy it took (J). */
  frameGave(): Record<CornerId, { mm: number; J: number }>;
  /**
   * Round 18, S8: each tire's grip as a share of its grip as given (its tread's temperature) and its stiffness as a share of
   * its table's (its air's pressure against the operating one); null: 1. Kept until set again.
   */
  setTireHeat(grip: Partial<Record<CornerId, number>> | null, stiff: Partial<Record<CornerId, number>> | null): void;
  /** Round 11, M4a: each tire's patch length at its static load and its radius (m): the run eases a held block on over them (the tire envelopes a step edge). */
  footprint: Record<CornerId, { length: number; radius: number }>;
}

// ── small vector helpers (arrays, for speed) ──
/** Math.hypot(a, b, c), the engine's own way (scaled, its rounding error carried) written out: the same number, over twice as fast. */
function hypot3(a: number, b: number, c: number): number {
  const x = Math.abs(a), y = Math.abs(b), z = Math.abs(c), xy = x > y ? x : y, m = z > xy ? z : xy;
  if (m === 0) return 0;
  const u = x / m, s1 = u * u, v = y / m, t2 = v * v, s2 = s1 + t2, e2 = (s2 - s1) - t2, w = z / m;
  return Math.sqrt(s2 + (w * w - e2)) * m;
}
const sub3 = (a: V3, b: V3): V3 => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
const add3 = (a: V3, b: V3): V3 => [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
const scl3 = (a: V3, s: number): V3 => [a[0] * s, a[1] * s, a[2] * s];
const dot3 = (a: V3, b: V3) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
const crs3 = (a: V3, b: V3): V3 => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
const ZERO3: V3 = [0, 0, 0];
const norm3 = (a: V3): V3 => { const l = Math.hypot(a[0], a[1], a[2]) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Rotation matrix (rows) of a unit quaternion. */
function matOf(o: WorldState['o']): number[][] {
  const [w, x, y, z] = o;
  return [
    [1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
    [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
    [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)],
  ];
}
/** A vector the world model's corner records reuse (round 14). */
class SlotVec { x = 0.5; y = 0.5; z = 0.5; }
/** As matOf, into R (round 14). */
function matOfInto(o: WorldState['o'], R: number[][]): number[][] {
  const [w, x, y, z] = o;
  const r0 = R[0]!, r1 = R[1]!, r2 = R[2]!;
  r0[0] = 1 - 2 * (y * y + z * z); r0[1] = 2 * (x * y - w * z); r0[2] = 2 * (x * z + w * y);
  r1[0] = 2 * (x * y + w * z); r1[1] = 1 - 2 * (x * x + z * z); r1[2] = 2 * (y * z - w * x);
  r2[0] = 2 * (x * z - w * y); r2[1] = 2 * (y * z + w * x); r2[2] = 1 - 2 * (x * x + y * y);
  return R;
}
const mul = (R: number[][], a: { x: number; y: number; z: number }, s = 1): V3 => [
  (R[0]![0]! * a.x + R[0]![1]! * a.y + R[0]![2]! * a.z) * s,
  (R[1]![0]! * a.x + R[1]![1]! * a.y + R[1]![2]! * a.z) * s,
  (R[2]![0]! * a.x + R[2]![1]! * a.y + R[2]![2]! * a.z) * s,
];
/** Unit quaternion of a rotation matrix. */
function quatOf(m: number[][]): WorldState['o'] {
  const t = m[0]![0]! + m[1]![1]! + m[2]![2]!;
  let w: number, x: number, y: number, z: number;
  if (t > 0) {
    const s = Math.sqrt(t + 1) * 2;
    w = s / 4; x = (m[2]![1]! - m[1]![2]!) / s; y = (m[0]![2]! - m[2]![0]!) / s; z = (m[1]![0]! - m[0]![1]!) / s;
  } else if (m[0]![0]! > m[1]![1]! && m[0]![0]! > m[2]![2]!) {
    const s = Math.sqrt(1 + m[0]![0]! - m[1]![1]! - m[2]![2]!) * 2;
    w = (m[2]![1]! - m[1]![2]!) / s; x = s / 4; y = (m[0]![1]! + m[1]![0]!) / s; z = (m[0]![2]! + m[2]![0]!) / s;
  } else if (m[1]![1]! > m[2]![2]!) {
    const s = Math.sqrt(1 + m[1]![1]! - m[0]![0]! - m[2]![2]!) * 2;
    w = (m[0]![2]! - m[2]![0]!) / s; x = (m[0]![1]! + m[1]![0]!) / s; y = s / 4; z = (m[1]![2]! + m[2]![1]!) / s;
  } else {
    const s = Math.sqrt(1 + m[2]![2]! - m[0]![0]! - m[1]![1]!) * 2;
    w = (m[1]![0]! - m[0]![1]!) / s; x = (m[0]![2]! + m[2]![0]!) / s; y = (m[1]![2]! + m[2]![1]!) / s; z = s / 4;
  }
  const l = Math.hypot(w, x, y, z);
  return [w / l, x / l, y / l, z / l];
}
const matMul = (A: number[][], B: number[][]) => A.map((r) => [0, 1, 2].map((j) => r[0]! * B[0]![j]! + r[1]! * B[1]![j]! + r[2]! * B[2]![j]!));
/** The vehicle frame's axes in a level world at heading 0: x (left) → +y, y (up) → +z, z (forward) → +x. */
const AXES = [[0, 0, 1], [1, 0, 0], [0, 1, 0]];

const PARTNER: Record<CornerId, CornerId> = { FL: 'FR', FR: 'FL', RL: 'RR', RR: 'RL' };

type Peaks = { x: number; slideX: number; ky: number; y: number };
/** The table as a function, with its numbers (round 34, L2: the evaluation reads them itself): rows by load every df, 17 leans, 4 values. */
type PeaksTable = ((fz: number, gamma: number) => Peaks) & { grid: { data: Float64Array; df: number; fzMax: number } };
const PEAKS = new Map<string, PeaksTable>();
/**
 * A tire's longitudinal peak, its sliding share, its cornering stiffness and its side peak by load and camber, tabulated once per tire
 * (the Magic Formula's peak search is ≈ 20 µs a call, 16 calls a step): loads 0 … fzMax in 80 steps, camber ±0.2 rad in
 * 0.025 steps, bilinear between (within 0.5 %); past fzMax (a hard landing) the Magic Formula itself.
 */
export function peaksTable(grip: TireGrip, pressure: number | undefined, topLoad: number): PeaksTable {
  // (Built from the same whole newtons the key has: a car's table must not depend on which car was driven before it.)
  const fzMax = Math.max(1, Math.round(topLoad));
  const key = JSON.stringify([grip, pressure, fzMax]);
  const hit = PEAKS.get(key);
  if (hit) return hit;
  const nf = 81, ng = 17, g0 = -0.2, dg = 0.025, df = fzMax / (nf - 1);
  const data = new Float64Array(nf * ng * 4);
  for (let i = 0; i < nf; i++) for (let j = 0; j < ng; j++) {
    const pk = mfPeaks(grip, { fz: Math.max(i * df, 1e-3), gamma: g0 + j * dg, pressure });
    data.set([pk.x, pk.slideX, pk.ky, pk.y], (i * ng + j) * 4);
  }
  const at = (fz: number, gamma: number): Peaks => {
    if (fz > fzMax) { const pk = mfPeaks(grip, { fz, gamma, pressure }); return { x: pk.x, slideX: pk.slideX, ky: pk.ky, y: pk.y }; }
    const fi = Math.max(0, fz / df), fj = Math.min(ng - 1, Math.max(0, (gamma - g0) / dg));
    const i = Math.min(nf - 2, Math.floor(fi)), j = Math.min(ng - 2, Math.floor(fj));
    const a = fi - i, b = fj - j;
    const v = (k: number) => {
      const d = (ii: number, jj: number) => data[(ii * ng + jj) * 4 + k]!;
      return (1 - a) * ((1 - b) * d(i, j) + b * d(i, j + 1)) + a * ((1 - b) * d(i + 1, j) + b * d(i + 1, j + 1));
    };
    return { x: Math.max(0, v(0)), slideX: Math.min(1, Math.max(0, v(1))), ky: Math.max(0, v(2)), y: Math.max(0, v(3)) };
  };
  const fn = Object.assign(at, { grid: { data, df, fzMax } });
  if (PEAKS.size > 32) PEAKS.delete(PEAKS.keys().next().value!);
  PEAKS.set(key, fn);
  return fn;
}

// ── the evaluation's own arrays (round 34, L2) ──
// Everything it works with is in flat arrays of doubles made once, here, and refilled by each evaluation (a run allocated
// ~1.8 GB/s before round 14's P9, mostly short-lived arrays: with many runs at once they share the memory, not the cores).
// They belong to the module, not to a car: the engine then knows where they are, and an evaluation leaves nothing in them
// that the next one reads (what a car keeps between evaluations — its lookups' guesses, its tires' heat — is its own). The
// arithmetic and its order are as they were written with vectors, so the numbers are the same to the last digit.
/** The most unknowns (body 6, travels 4, trailer 3, frame twist 1): the mass matrix's row length. */
const NM = 14, NA = NM + 1;
/** The mass matrix by rows: its upper triangle is summed (the two bodies' own turning in full), the rest filled in for the solve. */
const Mm = new Float64Array(NM * NM), Qv = new Float64Array(NM), acc = new Float64Array(NM);
const Aug = new Float64Array(NM * NA), pivRow = new Int32Array(NM);
/** Whether cell (i, j) of Mm is summed itself (else it is (j, i)'s); `trailer`: its turning is unknowns 10–12. */
const summed = (i: number, j: number, trailer: boolean) => i <= j || (i >= 3 && i < 6 && j >= 3 && j < 6) || (trailer && i >= 10 && i < 13 && j >= 10 && j < 13);
/** solveLinear(Mm, Qv) (linalg.ts) of the first n unknowns into acc: the same operations in the same order, so the same result (0 where it can't be solved). */
function solveM(n: number, trailer: boolean): void {
  const A = Aug;
  for (let i = 0; i < n; i++) {
    const r = i * NA, m = i * NM;
    pivRow[i] = r;
    for (let j = i; j < n; j++) A[r + j] = Mm[m + j]!;
    for (let j = 0; j < i; j++) A[r + j] = Mm[j * NM + i]!;
    A[r + n] = Qv[i]!;
  }
  for (let b = 3; b <= (trailer ? 10 : 3); b += 7) { A[(b + 1) * NA + b] = Mm[(b + 1) * NM + b]!; A[(b + 2) * NA + b] = Mm[(b + 2) * NM + b]!; A[(b + 2) * NA + b + 1] = Mm[(b + 2) * NM + b + 1]!; }
  for (let col = 0; col < n; col++) {
    let piv = col, best = Math.abs(A[pivRow[col]! + col]!);
    for (let r = col + 1; r < n; r++) { const v = Math.abs(A[pivRow[r]! + col]!); if (v > best) { best = v; piv = r; } }
    if (best < 1e-300) { acc.fill(0); return; }
    const pr = pivRow[piv]!; pivRow[piv] = pivRow[col]!; pivRow[col] = pr;
    const pv = A[pr + col]!;
    for (let r = col + 1; r < n; r++) {
      const row = pivRow[r]!, f = A[row + col]! / pv;
      if (f === 0) continue;
      for (let c = col; c <= n; c++) A[row + c]! -= f * A[pr + c]!;
    }
  }
  for (let r = n - 1; r >= 0; r--) {
    const row = pivRow[r]!;
    let s = A[row + n]!;
    for (let c = r + 1; c < n; c++) s -= A[row + c]! * acc[c]!;
    acc[r] = s / A[row + r]!;
  }
}
// Each corner's kinematics at its travel: CornerTable's 16 channels and their slopes; the spin axis, unit; on an axle table
// the same by the other wheel's travel (wheel center, contact, spring length).
const val = CORNER_IDS.map(() => new Float64Array(16)), der = CORNER_IDS.map(() => new Float64Array(16));
const wcV = new Float64Array(3), wcA = new Float64Array(3), wcO = new Float64Array(3), wcD = new Float64Array(16);
const axS = new Float64Array(12), dwcX = new Float64Array(12), dcpX = new Float64Array(12), dLX = new Float64Array(4);
// Which travels move a point, and how it moves with each (world, per travel): eight points, the wheel centers (k) and the
// tires' contacts (4 + k); at most three each (its own travel, on an axle its partner's, the frame's twist).
const colN = new Int32Array(8), colI = new Int32Array(24), colT = new Float64Array(72);
const addCol = (set: number, i: number, x: number, y: number, z: number): void => {
  const j = set * 3 + colN[set]!++;
  colI[j] = i; colT[j * 3] = x; colT[j * 3 + 1] = y; colT[j * 3 + 2] = z;
};
// The points from the body origin (world, m): the wheel centers, the contacts (4 + k), the sprung CG (8); the curve of a
// wheel center's own path; the force being put on; the masses (the wheels', the sprung).
const rP = new Float64Array(27), aP = new Float64Array(3), Fv = new Float64Array(3);
const massOf = new Float64Array(5);
const Rm = new Float64Array(9), wv3 = new Float64Array(3), qdN = new Float64Array(8), Qi = new Float64Array(4), fSpring = new Float64Array(4);
/** Each tire's road at this evaluation. */
const road = [new SurfaceSlot(), new SurfaceSlot(), new SurfaceSlot(), new SurfaceSlot()];
const pk = new Float64Array(4);
// What the wheels are asked to do, by corner (askDrive), and each tire state's rates.
const cosS = new Float64Array(4), sinS = new Float64Array(4), driveF = new Float64Array(4), brakeF4 = new Float64Array(4);
const etaR = new Float64Array(4), xiR = new Float64Array(4);
/** Each tire's record of an evaluation: WorldTire's fields by these places, REC a corner. */
const REC = 34;
const LOAD = 0, NORMAL = 1, CONTACT = 4, CENTER = 7, AXIS = 10, H0 = 13, TILT = 14, SEG = 15, FOLLOWS = 16, FX = 17, FY = 18, SLIP = 19, VX = 20, VY = 21, GAMMA = 22, CAPX = 23, CAPY = 24, LIMIT = 25, DRIVE = 26, BRAKE = 27, ROLL = 28, PLANE = 29, EDGE = 32;
const T = new Float64Array(4 * REC);
const recV = (k: number, at: number): V3 => { const o = k * REC + at; return [T[o]!, T[o + 1]!, T[o + 2]!]; };
const setV = (k: number, at: number, a: V3) => { const o = k * REC + at; T[o] = a[0]; T[o + 1] = a[1]; T[o + 2] = a[2]; };
const TAN_SLIP = Math.tan(SLIP_LIMIT);
const dissNow = new Float64Array(1);

/** The force Fv (world, N) at point ri (rP) on a point moving along the travels by a column set (−1: none). */
const push = (ri: number, set: number): void => {
  const F0 = Fv[0]!, F1 = Fv[1]!, F2 = Fv[2]!, o = ri * 3, r0 = rP[o]!, r1 = rP[o + 1]!, r2 = rP[o + 2]!;
  Qv[0]! += F0; Qv[1]! += F1; Qv[2]! += F2;
  Qv[3]! += r1 * F2 - r2 * F1; Qv[4]! += r2 * F0 - r0 * F2; Qv[5]! += r0 * F1 - r1 * F0;
  if (set >= 0) for (let j = set * 3, e = j + colN[set]!; j < e; j++) {
    const c = j * 3;
    Qv[6 + colI[j]!]! += F0 * colT[c]! + F1 * colT[c + 1]! + F2 * colT[c + 2]!;
  }
};
/** Point mass mi (massOf) at rP's point ri, moving along the travels by a column set: its mass, and its velocity terms with its own path's curve aP. */
const addPoint = (mi: number, ri: number, set: number): void => {
  const M = Mm, n = NM, m = massOf[mi]!, o = ri * 3, r0 = rP[o]!, r1 = rP[o + 1]!, r2 = rP[o + 2]!, rr = r0 * r0 + r1 * r1 + r2 * r2;
  const w0 = wv3[0]!, w1 = wv3[1]!, w2 = wv3[2]!;
  M[0]! += m; M[n + 1]! += m; M[2 * n + 2]! += m;
  const m01 = m * (0 - r0 * r1), m02 = m * (0 - r0 * r2), m12 = m * (0 - r1 * r2), e3 = 3 * n, e4 = 4 * n, e5 = 5 * n;
  M[e3 + 3]! += m * (rr - r0 * r0); M[e3 + 4]! += m01; M[e3 + 5]! += m02;
  M[e4 + 3]! += m01; M[e4 + 4]! += m * (rr - r1 * r1); M[e4 + 5]! += m12;
  M[e5 + 3]! += m02; M[e5 + 4]! += m12; M[e5 + 5]! += m * (rr - r2 * r2);
  // v–ω: m·(−[r]×).
  M[4]! += m * r2; M[5]! -= m * r1; M[n + 3]! -= m * r2; M[n + 5]! += m * r0; M[2 * n + 3]! += m * r1; M[2 * n + 4]! -= m * r0;
  let v0 = 0, v1 = 0, v2 = 0;
  if (set >= 0) for (let j = set * 3, e = j + colN[set]!; j < e; j++) {
    const c = j * 3, k = 6 + colI[j]!, T0 = colT[c]!, T1 = colT[c + 1]!, T2 = colT[c + 2]!;
    M[k]! += m * T0; M[n + k]! += m * T1; M[2 * n + k]! += m * T2;
    M[e3 + k]! += m * (r1 * T2 - r2 * T1); M[e4 + k]! += m * (r2 * T0 - r0 * T2); M[e5 + k]! += m * (r0 * T1 - r1 * T0);
    for (let i = set * 3; i < e; i++) {
      const l = 6 + colI[i]!;
      if (l >= k) M[k * n + l]! += m * (T0 * colT[i * 3]! + T1 * colT[i * 3 + 1]! + T2 * colT[i * 3 + 2]!);
    }
    const qd = qdN[colI[j]!]!;
    v0 = v0 + T0 * qd; v1 = v1 + T1 * qd; v2 = v2 + T2 * qd;
  }
  // Velocity terms: a = ω×(ω×r) + 2 ω×(Σ T q̇) + the curve of the point's own path (Σ ∂²p/∂q_k∂q_l q̇_k q̇_l).
  const c0 = w1 * r2 - w2 * r1, c1 = w2 * r0 - w0 * r2, c2 = w0 * r1 - w1 * r0;
  const u0 = w1 * v2 - w2 * v1, u1 = w2 * v0 - w0 * v2, u2 = w0 * v1 - w1 * v0;
  Fv[0] = ((w1 * c2 - w2 * c1 + u0 * 2) + aP[0]!) * -m; Fv[1] = ((w2 * c0 - w0 * c2 + u1 * 2) + aP[1]!) * -m; Fv[2] = ((w0 * c1 - w1 * c0 + u2 * 2) + aP[2]!) * -m;
  push(ri, set);
};
/** One contact between the evaluation and the rare parts below: the wheel center (3), the axis (3), the plane's normal (3), the guess (2), the height, tilt and distance, the contact (3), the road under it (3), the vertical force, its direction (3). */
const C = new Float64Array(24);
/** The RK4's states and slopes (a packed state: at most 40 numbers). */
const yS = new Float64Array(40), yO = new Float64Array(40), k1 = new Float64Array(40), k2 = new Float64Array(40), k3 = new Float64Array(40), k4 = new Float64Array(40);

export function worldCar(p: VehicleProblem, asm: AssembledVehicle, map: SurfaceMap): WorldCar {
  const ride = p.ride ?? { rollInertia: 35, pitchInertia: 100, tireDamping: 100 };
  const corners: VehicleCorner[] = asm.corners.map((c) => ({ ...c, tireForceAt: tireTable(c) }));
  const byId = Object.fromEntries(corners.map((c) => [c.id, c])) as Record<CornerId, VehicleCorner>;
  const in0 = { ...vehicleInputOf(p, asm, { lateralG: 0, brakingG: 0, accelG: 0 }), corners };
  const steady = solveVehicle(in0);
  const sp = sprungProperties(in0);
  const staticLoad = Object.fromEntries(CORNER_IDS.map((id) => [id, steady.corners[id].tireLoad])) as Record<CornerId, number>;
  const pl = Object.fromEntries(CORNER_IDS.map((id) => [id, placement(id, in0.wheelbase)])) as Record<CornerId, ReturnType<typeof placement>>;
  const shared = Object.fromEntries(CORNER_IDS.map((id) => [id, { partner: byId[PARTNER[id]], axle: (isFront(id) ? in0.shared?.front : in0.shared?.rear) ?? NO_SHARED }])) as Record<CornerId, { partner: VehicleCorner; axle: typeof NO_SHARED }>;
  const totalMass = in0.totalMass;
  // Round 17, R10b: a broken part (the failure test): each corner's spring now (null: none, a broken pushrod), its axle's
  // shared parts (the bar gone), no damper; the wheels without drive or brakes.
  const springNow = Object.fromEntries(CORNER_IDS.map((id) => [id, byId[id].spring])) as Record<CornerId, VehicleCorner['spring'] | null>;
  const axleNow = Object.fromEntries(CORNER_IDS.map((id) => [id, shared[id].axle])) as Record<CornerId, typeof NO_SHARED>;
  const noDamper: Record<CornerId, boolean> = { FL: false, FR: false, RL: false, RR: false };
  const lost = { drive: { FL: false, FR: false, RL: false, RR: false }, brake: { FL: false, FR: false, RL: false, RR: false } };
  const setBroken = (b: BrokenPart | null) => {
    for (const id of CORNER_IDS) {
      const on = b?.corner === id ? b.part : null;
      springNow[id] = on === 'pushrod' ? null : on === 'spring' ? { ...byId[id].spring, rate: 0 } : byId[id].spring;
      noDamper[id] = on === 'damper' || on === 'pushrod';
      axleNow[id] = b?.part === 'antiRollBar' && (b.corner === id || b.corner === PARTNER[id]) ? { ...shared[id].axle, antiRollBar: { kind: 'none' } } : shared[id].axle;
      lost.brake[id] = on === 'brake';
      // A drive shaft: an open differential sends the other wheel of the axle no drive either (it gives both the same torque).
      const partnerShaft = b?.part === 'driveShaft' && b.corner === PARTNER[id] && byId[id].drive !== 'hub' && ((isFront(id) ? p.diff?.front : p.diff?.rear) ?? 'open') === 'open';
      lost.drive[id] = on === 'driveShaft' || partnerShaft;
    }
  };
  // The sprung body's yaw inertia: the whole car's (about its CG; *Yaw inertia*, default m (0.45 L)²) less what the
  // sprung CG's offset and the wheels carry.
  const wcDesign = (id: CornerId) => pl[id].point(byId[id].table.at(0).wc);
  const cgT = in0.cg;
  const horiz2 = (a: { x: number; z: number }) => ((a.x - cgT.x) ** 2 + (a.z - cgT.z) ** 2) / 1e6;
  const yawTotal = p.ride?.yawInertia ?? p.mass * (0.45 * in0.wheelbase / 1000) ** 2;
  const yawS = Math.max(0.1 * yawTotal, yawTotal - sp.mass * horiz2(sp.cg) - CORNER_IDS.reduce((a, id) => a + byId[id].unsprungMass * horiz2(wcDesign(id)), 0));
  const inertia: V3 = [Math.max(ride.pitchInertia, 1e-3), Math.max(yawS, 1e-3), Math.max(ride.rollInertia, 1e-3)];
  const cgB = { x: sp.cg.x / 1000, y: sp.cg.y / 1000, z: sp.cg.z / 1000 };
  const hints = [0, 0, 0, 0];
  /** Where each corner's contact was at the last evaluation: the road normal and the distance from the wheel center (m), the guess for the next lookup. */
  const tireRadius = Object.fromEntries(CORNER_IDS.map((id) => [id, byId[id].tire.profile.radius / 1000])) as Record<CornerId, number>;
  const held: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  const lastN = Float64Array.of(0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1), lastT = Float64Array.from(CORNER_IDS, (id) => tireRadius[id]);
  const status: Record<CornerId, 'ok' | 'droop' | 'bump'> = { FL: 'ok', FR: 'ok', RL: 'ok', RR: 'ok' };
  // M3c: each tire's grip (its own, else the car's, else the default), pressure, lock (no ABS), mounts, relaxation.
  const grip = Object.fromEntries(CORNER_IDS.map((id) => [id, byId[id].tire.grip ?? p.tireGrip ?? DEFAULT_MF])) as Record<CornerId, TireGrip>;
  const pressure = Object.fromEntries(CORNER_IDS.map((id) => [id, tirePressure(byId[id].tire.model)])) as Record<CornerId, number | undefined>;
  const locks = Object.fromEntries(CORNER_IDS.map((id) => [id, byId[id].abs === false])) as Record<CornerId, boolean>;
  const relax = Math.max(0, (p.ride?.relaxation ?? 0) / 1000);
  // M3e1: rolling resistance (× each rolling tire's load) and the air.
  const crr = Math.max(0, p.rollingResistance ?? 0);
  const air = p.aero && p.aero.rho > 0 ? p.aero : null;
  const rhDesign = { front: -in0.groundY, rear: -in0.groundY };
  // Round 31, R1: the driveshafts that turn a solid axle (the differential in its housing): each wheel's drive force at the
  // road and its radius, and the wheel center's travel columns, gathered in the corner loop; the couple after it.
  // (Round 31, R2: with a frame twist, every shaft: one from one half to the other twists it.)
  const shafts: { l: number; r: number; shaft: AxleShaft; couple: boolean; rear: boolean }[] = [];
  for (const [axle, l, r] of [['front', 0, 1], ['rear', 2, 3]] as const) {
    const sh = p.torqueReaction?.[axle];
    const couple = !!sh && sh.on === 'axle' && !!byId[CORNER_IDS[l]!].axle && !!byId[CORNER_IDS[r]!].axle;
    if (sh && (couple || in0.frameTwist)) shafts.push({ l, r, shaft: sh, couple, rear: axle === 'rear' });
  }
  const shaftDrive = [0, 0, 0, 0], shaftRadius = [0, 0, 0, 0];
  const shaftOn = [false, false, false, false];
  const fzTop = 5 * Math.max(...CORNER_IDS.map((id) => staticLoad[id]), 100);
  const peaks = Object.fromEntries(CORNER_IDS.map((id) => [id, peaksTable(grip[id], pressure[id], fzTop)])) as Record<CornerId, PeaksTable>;
  // M3c2: each tire's footprint for the road under it: half its patch's length at its static load, and its radius (how far
  // ahead / behind the road can reach it).
  const foot = Object.fromEntries(CORNER_IDS.map((id) => {
    const t = byId[id].tire;
    const half = solveLoadedHeight(t.model, t.profile, 0, staticLoad[id]).patch.length / 2000;
    return [id, { half: Math.max(half, 0.02), reach: t.profile.radius / 1000 }];
  })) as Record<CornerId, Footprint>;

  // M3f, towing: the trailer on the hitch ball (vehicle frame, design: towing.ts). In its own frame (from the ball, m) its CG
  // is back by L_t (1 − τ) (so its axle carries (1 − τ) of its weight, the hitch τ) and up by its CG's height over the
  // ball's; its tires' ground points L_t back, the ball's height down, at the car's rear track apart. Inertia: yaw and pitch
  // m k² (k its yaw radius of gyration, default 0.45 L_t), roll m (0.35 track)².
  const tSpec = p.trailer && p.trailer.mass > 0 ? p.trailer : null;
  const tr = tSpec ? (() => {
    const m = tSpec.mass, tau = Math.min(0.9, Math.max(-0.5, tSpec.tongueShare));
    const Lt = Math.max(tSpec.hitchToAxle, 100) / 1000, hh = Math.max(0, tSpec.hitchHeight) / 1000;
    const k = (tSpec.yawRadius && tSpec.yawRadius > 0 ? tSpec.yawRadius : 0.45 * tSpec.hitchToAxle) / 1000;
    const track = Math.abs(wcDesign('RL').x - wcDesign('RR').x) / 1000 || 1.5;
    const fz0 = Math.max(1, (m * G * (1 - tau)) / 2);
    const kz = fz0 / T_SAG;
    const hp = hitchPoint(tSpec, in0.groundY, in0.wheelbase);
    return {
      m, Lt, hh, fz0, kz, cz: 2 * T_ZETA * Math.sqrt((kz * fz0) / G), beta: Math.min(1, Math.max(0, tSpec.brakeShare)),
      hitch: { x: hp.x / 1000, y: hp.y / 1000, z: hp.z / 1000 },
      cg: { x: 0, y: (tSpec.cgHeight - tSpec.hitchHeight) / 1000, z: -Lt * (1 - tau) },
      wheels: [{ x: track / 2, y: -hh, z: -Lt }, { x: -track / 2, y: -hh, z: -Lt }],
      inertia: [m * k * k, m * k * k, m * (0.35 * track) ** 2] as V3,
    };
  })() : null;
  // Round 31, R2: the frame's twist — one more unknown (after the trailer's): the rear corners and the rear half's share of
  // the sprung mass on it (its coupling to the body only: the body's own mass and inertia are the whole's), a torsion spring.
  const ftw = in0.frameTwist ?? null;
  const NU = (tr ? 13 : 10) + (ftw ? 1 : 0), TWI = NU - 1, TWK = TWI - 6;
  const halves = frameHalves(sp, in0.wheelbase);
  const twAy = (ftw?.axisY ?? 0) / 1000, twMr = sp.mass * halves.rear;
  const twCgR = { x: halves.cgR.x / 1000, y: halves.cgR.y / 1000, z: halves.cgR.z / 1000 };
  // (Its damping on the rear half's and the rear wheels' inertia about the axis.)
  const twJ = halves.rear * Math.max(ride.rollInertia, 1e-3) + twMr * (twCgR.y - twAy) ** 2
    + (['RL', 'RR'] as const).reduce((a, id) => { const wc = wcDesign(id); return a + byId[id].unsprungMass * ((wc.x / 1000) ** 2 + (wc.y / 1000 - twAy) ** 2); }, 0);
  const twC = ftw ? 2 * (ftw.damping ?? 0.05) * Math.sqrt(ftw.stiffness * twJ) : 0;
  const twRbuf: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const tHints = [0, 0];
  const anyRigid = CORNER_IDS.some((id) => byId[id].rigid);
  // Round 18, S7: the frame giving way at a wheel's bump travel stop, past its rating (giveAt, N at the tire; null: it never
  // gives): the wheel pushed up into the body (crush, mm, body y; never back) at the rating's force, and the energy it took
  // (J). S14: a solid axle's frame gives way as one — both its wheels pushed up by the more either needs.
  const crush = [0, 0, 0, 0], crushJ = [0, 0, 0, 0];
  let giveAt: number[] | null = null, crushOn = false;
  const kOf = Object.fromEntries(CORNER_IDS.map((id, k) => [id, k])) as Record<CornerId, number>;
  // Round 18, S8: each tire's grip (a share of its grip as given: its tread's temperature) and its stiffness (its air
  // spring with its air's temperature against the operating temperature its table was made at), set by the run.
  const heatGrip = [1, 1, 1, 1], heatStiff = [1, 1, 1, 1];
  /** A sample of a corner's own table with its crush added (its wheel center and contact raised; the slopes unchanged). */
  const crushed = <S extends { wc: { y: number }; cp: { y: number } }>(s: S, k: number): S => {
    const d = crush[k]!;
    if (d) { (s.wc as { y: number }).y += d; (s.cp as { y: number }).y += d; }
    return s;
  };
  const crushedWc = <V extends { y: number }>(v: V, k: number): V => { const d = crush[k]!; if (d) (v as { y: number }).y += d; return v; };
  /** A corner's kinematics at the travels (mm), in the vehicle frame. */
  const sample = (id: CornerId, qmm: number, qpmm: number) => {
    const c = byId[id];
    if (c.axle) { const s = c.axle.table.at(c.axle.side, qmm, qpmm); return crushOn ? crushed(s, kOf[id]) : s; }
    return crushOn ? crushed(c.table.at(qmm), kOf[id]) : c.table.at(qmm);
  };
  /** Its wheel center alone (as `sample(…).wc`). */
  const wcOf = (id: CornerId, qmm: number, qpmm: number) => {
    const c = byId[id];
    if (c.axle) { const v = c.axle.table.at(c.axle.side, qmm, qpmm).wc; return crushOn ? crushedWc(v, kOf[id]) : v; }
    const v = c.table.wcAt ? c.table.wcAt(qmm) : c.table.at(qmm).wc;
    return crushOn ? crushedWc(v, kOf[id]) : v;
  };

  // Round 14: the corner reads outside the evaluation (the center of mass) go into records kept here, one set per corner
  // (mirrored corners may share a corner table, so never one per table).
  // (Their own class, made with doubles: V8 keeps its fields as numbers, where a plain { x, y, z } shares its shape with
  // every other one in the program and may box each number it is given.)
  const v3o = () => new SlotVec();
  const slots: CornerSampleAt[] = CORNER_IDS.map(() => ({ wc: v3o(), cp: v3o(), axis: v3o(), L: 0, ex: v3o(), dwc: v3o(), dcp: v3o(), dcpm: v3o(), dL: 0, dex: v3o() }));
  const sideOf = CORNER_IDS.map((id) => (isLeft(id) ? 1 : -1));
  const cornerOf = CORNER_IDS.map((id) => byId[id]), partnerOf = CORNER_IDS.map((id) => CORNER_IDS.indexOf(PARTNER[id]));
  const dzOf = CORNER_IDS.map((id) => (isFront(id) ? 0 : -in0.wheelbase));
  // (Arrays made with doubles, so their elements are kept as doubles from the start.)
  const v3a = (): V3 => [0.5, 0.5, 0.5];
  const Rbuf: number[][] = [[0.5, 0, 0], [0.5, 0, 0], [0.5, 0, 0]], IwBuf: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  /** A corner's kinematics into its own record (as `sample`). */
  const sampleInto = (k: number, id: CornerId, qmm: number, qpmm: number) => {
    const c = byId[id];
    if (c.axle) { const s = c.axle.table.at(c.axle.side, qmm, qpmm); return crushOn ? crushed(s, k) : s; }
    const s = c.table.atInto ? c.table.atInto(qmm, slots[k]!) : c.table.at(qmm);
    return crushOn ? crushed(s, k) : s;
  };
  /** mul(R, a, s) into out (the same sums). */
  const mulInto = (R: number[][], ax: number, ay: number, az: number, s: number, out: V3): V3 => {
    out[0] = (R[0]![0]! * ax + R[0]![1]! * ay + R[0]![2]! * az) * s;
    out[1] = (R[1]![0]! * ax + R[1]![1]! * ay + R[1]![2]! * az) * s;
    out[2] = (R[2]![0]! * ax + R[2]![1]! * ay + R[2]![2]! * az) * s;
    return out;
  };
  /**
   * The contact on a plane (normal n through height z at `at`) for a wheel at wc with spin axis `axis`: its height over the
   * plane, the contact point, the tilt, the distance from the wheel center. (The vector sums of before written out.)
   */
  const contactOnAt = (wc: V3, axis: V3, n: V3, z: number, at: V3) => {
    const h = (wc[0] - at[0]) * n[0] + (wc[1] - at[1]) * n[1] + (wc[2] - z) * n[2];
    const na = n[0] * axis[0] + n[1] * axis[1] + n[2] * axis[2];
    const d0 = n[0] * -1 + axis[0] * na, d1 = n[1] * -1 + axis[1] * na, d2 = n[2] * -1 + axis[2] * na;
    const l = Math.hypot(d0, d1, d2) || 1;
    const t = h / Math.max(Math.sqrt(Math.max(0, 1 - na * na)), 0.05);
    const cp: V3 = [wc[0] + (d0 / l) * t, wc[1] + (d1 / l) * t, wc[2] + (d2 / l) * t];
    return { h, cp, tilt: na, t };
  };

  /** The suspension's own generalized force on each travel (springs, bump stops, bar / heave spring), N; no dampers. */
  const internal = (q: number[]): number[] => {
    const Q = [0, 0, 0, 0];
    CORNER_IDS.forEach((id, k) => {
      const c = byId[id];
      if (c.rigid) return;
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const s = sample(id, q[k]! * 1000, q[kp]! * 1000) as ReturnType<typeof sample> & { dLX?: number };
      const sn = springNow[id];
      const fs = sn && Number.isFinite(s.L) ? springForce(sn, s.L) : 0;
      Q[k] += (Number.isFinite(s.dL) ? fs * s.dL : 0) + sharedForce(c, shared[id].partner, axleNow[id], q[k]! * 1000, q[kp]! * 1000)
        // Round 17, R11c: links to corners on the other axle.
        + (in0.links?.length ? linkForce(in0.links, id, q[k]! * 1000, (o) => q[CORNER_IDS.indexOf(o)]! * 1000) : 0);
      if (c.axle && Number.isFinite(s.dLX ?? NaN)) Q[kp] += fs * s.dLX!;
    });
    return Q;
  };

  const tabOf = CORNER_IDS.map((id) => (!byId[id].axle && byId[id].table instanceof CornerTable ? byId[id].table as CornerTable : null));
  const ex0 = Float64Array.from(CORNER_IDS, (id) => (byId[id].axle ? NaN : byId[id].table.at(0).ex.y));
  const massNow = Float64Array.from([...CORNER_IDS.map((id) => byId[id].unsprungMass), sp.mass]);
  /** A corner's kinematics at travel q (its partner's qp), mm. */
  const readCorner = (k: number, q: number, qp: number): void => {
    const v = val[k]!, d = der[k]!, t = tabOf[k]!, c = cornerOf[k]!;
    if (t) {
      t.read(q, false, v, d);
      const ax = v[6]!, ay = v[7]!, az = v[8]!, len = Math.sqrt(ax * ax + ay * ay + az * az);
      if (len < 1e-15) throw new Error('Cannot normalize a zero-length vector');
      const il = 1 / len;
      axS[k * 3] = ax * il; axS[k * 3 + 1] = ay * il; axS[k * 3 + 2] = az * il;
    } else {
      const s = (c.axle ? c.axle.table.at(c.axle.side, q, qp) : c.table.at(q)) as CornerSampleAt & Partial<AxleSampleAt>;
      v[0] = s.wc.x; v[1] = s.wc.y; v[2] = s.wc.z; v[9] = s.L; v[11] = s.ex.y; v[13] = s.dcpm.x; v[14] = s.dcpm.y; v[15] = s.dcpm.z;
      d[0] = s.dwc.x; d[1] = s.dwc.y; d[2] = s.dwc.z; d[9] = s.dL; d[11] = s.dex.y;
      axS[k * 3] = s.axis.x; axS[k * 3 + 1] = s.axis.y; axS[k * 3 + 2] = s.axis.z;
      if (c.axle) {
        dwcX[k * 3] = s.dwcX!.x; dwcX[k * 3 + 1] = s.dwcX!.y; dwcX[k * 3 + 2] = s.dwcX!.z;
        dcpX[k * 3] = s.dcpmX!.x; dcpX[k * 3 + 1] = s.dcpmX!.y; dcpX[k * 3 + 2] = s.dcpmX!.z; dLX[k] = s.dLX!;
      }
    }
    if (crushOn) v[1]! += crush[k]!;
  };
  /** Its wheel center alone, into out. */
  const readWc = (k: number, q: number, qp: number, out: Float64Array): void => {
    const t = tabOf[k]!, c = cornerOf[k]!;
    if (t) t.read(q, true, out, wcD);
    else { const w = c.axle ? c.axle.table.at(c.axle.side, q, qp).wc : c.table.at(q).wc; out[0] = w.x; out[1] = w.y; out[2] = w.z; }
    if (crushOn && crush[k]!) out[1]! += crush[k]!;
  };
  const footOf = CORNER_IDS.map((id) => foot[id]), radOf = CORNER_IDS.map((id) => tireRadius[id]);
  // Each tire's vertical force table, its grip's peaks and its side force, read here directly.
  const tireGrid = CORNER_IDS.map((id) => (byId[id].tireForceAt as TireTable).grid);
  const peakGrid = CORNER_IDS.map((id) => peaks[id].grid);
  const latOf = CORNER_IDS.map((id) => mfLateralSetup(grip[id], pressure[id]));
  const rimFrom = CORNER_IDS.map((id) => { const t = byId[id].tire.profile; return { R: t.radius, over: 0.85 * (t.radius - t.rimRadius) }; });
  let trailerBrake = 0;
  let aeroNow: WorldEval['aero'] = null, trailerNow: TrailerEval | null = null;
  /** Its axle's shared parts' force along corner k's travel (sharedForce, vehicle.ts; a plain torsion bar from the corners' kinematics read already), N. */
  const sharedAt = (k: number, q: number, qp: number): number => {
    const id = CORNER_IDS[k]!, ax = axleNow[id], arb = ax.antiRollBar, hs = ax.heaveSpring;
    if (arb.kind === 'none' && hs.kind === 'none') return 0;
    if (arb.kind !== 'torsionBar' || arb.ends || !(arb.lever > 0) || !tabOf[k] || !tabOf[partnerOf[k]!]) return sharedForce(cornerOf[k]!, shared[id].partner, ax, q, qp);
    const kp = partnerOf[k]!, twist = ((val[k]![11]! - ex0[k]!) - (val[kp]![11]! - ex0[kp]!)) / arb.lever;
    let f = 0 - ((arb.barRate * twist) / arb.lever) * der[k]![11]!;
    if (hs.kind === 'wheelRate') f -= hs.rate * (q + qp) / 2;
    else if (hs.kind === 'monoshock') f -= (hs.preload ?? 0) + hs.rate * (q + qp) / 2;
    return f;
  };
  /** What the wheels are asked to do, read once for a step's evaluations. */
  const askDrive = (d: WorldDrive | undefined): void => {
    if (!d) return;
    for (let k = 0; k < 4; k++) {
      const id = CORNER_IDS[k]!, s = d.steer?.[id] ?? 0;
      cosS[k] = Math.cos(s); sinS[k] = Math.sin(s);
      driveF[k] = lost.drive[id] ? 0 : d.drive?.[id] ?? 0;
      brakeF4[k] = lost.brake[id] ? 0 : Math.max(0, d.brake?.[id] ?? 0);
    }
    trailerBrake = d.trailerBrake ?? 0;
  };

  /** Round 17, R11c: the links to corners on the other axle, their force along a corner's travel (q, mm) in a packed state, N. */
  const linksAt = (id: CornerId, q: number, y: Float64Array): number => linkForce(in0.links, id, q, (o) => y[7 + CORNER_IDS.indexOf(o)]! * 1000);
  /** A contact where the ground is held raised, or a crest is near: the road's plane under it, or the crest's other side or edge (in and out of C); whether it is on the edge. */
  const crestOrHeld = (k: number, sl: SurfaceSlot, hk: number): boolean => {
    const wc: V3 = [C[0]!, C[1]!, C[2]!], axis: V3 = [C[3]!, C[4]!, C[5]!], n: V3 = [C[6]!, C[7]!, C[8]!], guess: V3 = [C[9]!, C[10]!, 0], cp: V3 = [C[14]!, C[15]!, C[16]!];
    let edge = false;
    // (The road itself under a held block / hole: the ground for the road frame and the ride heights.)
    let onRoad: V3 = hk !== 0 ? contactOnAt(wc, axis, n, sl.z, guess).cp : cp;
    // Over a crest or a ledge's lip (the road falling away past a join within the tire's reach): the contact on this
    // side's plane can fall across the join, onto the plane's extension — above the road there, in the air. Then the
    // other side's plane if the contact on it is on it, else the join's edge itself: pressing on the tire as a plane
    // square to the line from it to the wheel center would.
    const cr = sl.crest ? crestNear(map, sl.where, 2 * radOf[k]!, footOf[k]!.half) : null;
    if (cr) {
      const across = (q: V3) => (dot3(sub3(q, cr.at), cr.fwd) > 0) !== (cr.side === 1);
      if (across(cp)) {
        const so = surfaceAt(map, cp[0], cp[1], cr.other);
        let nn: V3 = [so.base.normal.x, so.base.normal.y, so.base.normal.z];
        const at: V3 = [cp[0], cp[1], 0];
        let ct = contactOnAt(wc, axis, nn, so.base.z + hk, at);
        if (across(ct.cp)) onRoad = hk !== 0 ? contactOnAt(wc, axis, nn, so.base.z, at).cp : ct.cp;
        else {
          const da = dot3(cr.dir, axis);
          const E = add3(cr.at, scl3(cr.dir, Math.abs(da) > 0.1 ? dot3(sub3(wc, cr.at), axis) / da : 0));
          nn = norm3(sub3(wc, E)); ct = contactOnAt(wc, axis, nn, E[2] + hk, E); edge = true;
          onRoad = hk !== 0 ? contactOnAt(wc, axis, nn, E[2], E).cp : ct.cp;
        }
        C[6] = nn[0]; C[7] = nn[1]; C[8] = nn[2]; C[11] = ct.h; C[12] = ct.tilt; C[13] = ct.t; C[14] = ct.cp[0]; C[15] = ct.cp[1]; C[16] = ct.cp[2];
      }
    }
    C[17] = onRoad[0]; C[18] = onRoad[1]; C[19] = onRoad[2];
    return edge;
  };
  /** A tire on the road's own shape (rough surface, a bump or pothole in reach), in and out of C. */
  const onRough = (k: number, where: SurfaceSlot['where'], rough: { up: number; fine: number }, stiff: number): void => {
    // The road's own shape: the slices cut by the road over the plane (its rise along the normal under each point, the
    // ground point found from the located one without a new lookup). The force is the table's on the plane plus what the
    // rise changes (the patch on the road less the same slices on the plane: on flat road exactly the table's).
    const nn: V3 = [C[6]!, C[7]!, C[8]!], axis: V3 = [C[3]!, C[4]!, C[5]!], gx = C[9]!, gy = C[10]!, h0 = C[11]!, tilt = C[12]!, c = cornerOf[k]!, c0 = C[0]!, c1 = C[1]!;
    const prof = c.tire.profile;
    const dn = norm3(add3(scl3(nn, -1), scl3(axis, tilt)));
    const e = crs3(dn, axis);
    const ch = Math.cos(where.heading), sh = Math.sin(where.heading);
    const rise = (s: number, x: number, u: number) => {
      const ox = c0 + (s * axis[0] + x * e[0] + u * dn[0]) / 1000 - gx, oy = c1 + (s * axis[1] + x * e[1] + u * dn[1]) / 1000 - gy;
      return bumpsNear(map, where, ox * ch + oy * sh, -ox * sh + oy * ch) * 1000 * nn[2];
    };
    const rp = roadPatch(prof, h0, tilt, rise, rough.up * 1000 * nn[2] + 2, (rough.fine * 1000) / 6);
    const fr = (pt: typeof rp.patch) => (pt.inContact ? tireForce(c.tire.model, prof, pt).force : 0);
    C[20] = rp.patch.inContact ? Math.max(0, C[20]! + (fr(rp.patch) - fr(rp.flat)) * stiff) : 0;
    if (rp.patch.inContact) {
      // Leaning back from the plane's normal, in the wheel's plane, by the buried outline; at the buried part's center.
      const cosG = Math.sqrt(Math.max(1e-12, 1 - tilt * tilt));
      const inPlane = norm3(add3(scl3(e, -rp.lean), scl3(dn, -1)));
      const dir = norm3(add3(scl3(inPlane, cosG), scl3(axis, tilt)));
      const cp = add3([c0, c1, C[2]!], add3(scl3(e, rp.x / 1000), scl3(dn, rp.y / 1000)));
      C[21] = dir[0]; C[22] = dir[1]; C[23] = dir[2]; C[14] = cp[0]; C[15] = cp[1]; C[16] = cp[2];
      C[11] = h0 - (rp.patch.penetration - rp.flat.penetration);
    }
  };
  /** Round 31, R1: the driveshafts' couples, from the drive forces the corners gave. */
  const turnShafts = (): void => {
    const up = mul(Rbuf, { x: 0, y: 1, z: 0 });
    for (const { l, r, shaft, couple, rear } of shafts) {
      const moment = shaftMoment(shaft, shaftDrive[l]! * shaftRadius[l]! + shaftDrive[r]! * shaftRadius[r]!);
      // Round 31, R2: between the halves — the motor's half takes −M; a differential on the frame passes +M to its half
      // (on a solid axle the couple below gives it, through the rear corners' twist columns).
      if (ftw) Qv[TWI]! += moment * ((!couple && rear ? 1 : 0) - (shaft.from === 'rear' ? 1 : 0));
      if (!couple) continue;
      const F = coupleForce(moment, Math.hypot(...sub3(recV(l, CENTER), recV(r, CENTER))));
      if (!F) continue;
      for (const [k, f] of [[l, F], [r, -F]] as const) {
        if (shaftOn[k]) for (let j = k * 3, e = j + colN[k]!; j < e; j++) Qv[6 + colI[j]!]! += f * (up[0] * colT[j * 3]! + up[1] * colT[j * 3 + 1]! + up[2] * colT[j * 3 + 2]!);
      }
    }
    for (let k = 0; k < 4; k++) { shaftDrive[k] = 0; shaftOn[k] = false; }
  };
  /** The air's forces at a packed state, from the tires' records. */
  const airForces = (y: Float64Array): void => {
    const force = (F: V3, r: V3) => { Fv[0] = F[0]; Fv[1] = F[1]; Fv[2] = F[2]; rP[24] = r[0]; rP[25] = r[1]; rP[26] = r[2]; push(8, -1); };
    const air = p.aero!, w: V3 = [y[14]!, y[15]!, y[16]!], bv: V3 = [y[11]!, y[12]!, y[13]!], bp: V3 = [y[0]!, y[1]!, y[2]!], rCg: V3 = [rP[24]!, rP[25]!, rP[26]!];
    const vCg = air.wind ? sub3(add3(bv, crs3(w, rCg)), air.wind) : add3(bv, crs3(w, rCg));
    const speed = Math.hypot(...vCg);
    if (speed > 1e-3) {
      const left = mul(Rbuf, { x: 1, y: 0, z: 0 }), up = mul(Rbuf, { x: 0, y: 1, z: 0 }), fwd = mul(Rbuf, { x: 0, y: 0, z: 1 });
      const ground = (a: number, b: number) => ({ c: scl3(add3(recV(a, PLANE), recV(b, PLANE)), 0.5), n: norm3(add3(recV(a, NORMAL), recV(b, NORMAL))) });
      const gf = ground(0, 1), gr = ground(2, 3);
      const rF: V3 = [0, 0, 0], rR = mul(Rbuf, { x: 0, y: 0, z: -in0.wheelbase }, 1 / 1000);
      const rh = { front: 1000 * dot3(sub3(bp, gf.c), gf.n), rear: 1000 * dot3(sub3(add3(bp, rR), gr.c), gr.n) };
      const nG = norm3(add3(gf.n, gr.n));
      const roll = Math.asin(Math.max(-1, Math.min(1, dot3(left, nG))));
      const sideslip = Math.atan2(dot3(vCg, left), Math.abs(dot3(vCg, fwd)));
      if (air.model.six) {
        // Round 30, A2: version 2 — each table's force at its reference point (moving with the body) and its moment,
        // in the car's level axes: along its heading, square to the road (the table at these ride heights and this
        // roll is the pitched, rolled car's already, as a sweep measures it).
        const loads = aeroLoads({ model: air.model, rho: air.rho, speed }, { rh, rh0: rhDesign, yaw: sideslip, roll, wheelbase: in0.wheelbase });
        const fH = norm3(sub3(fwd, scl3(nG, dot3(fwd, nG)))), lH = crs3(nG, fH);
        const inLevel = (v: [number, number, number]): V3 => add3(add3(scl3(lH, v[0]), scl3(nG, v[1])), scl3(fH, v[2]));
        const outside = new Set<string>();
        for (const l of loads) {
          force(inLevel(l.force), mul(Rbuf, { x: l.at[0], y: l.at[1], z: l.at[2] }, 1 / 1000));
          const Mw = inLevel(l.moment);
          Qv[3]! += Mw[0]; Qv[4]! += Mw[1]; Qv[5]! += Mw[2];
          for (const k of l.outside) outside.add(k);
        }
        aeroNow = { ...loadsSummary(loads, in0.wheelbase), ...(outside.size ? { outside: [...outside] } : {}) };
      } else {
        const f = aeroForces({ model: air.model, rho: air.rho, speed }, rh, rhDesign, { roll, sideslip });
        force(scl3(vCg, -f.drag / speed), mul(Rbuf, { x: cgB.x * 1000, y: in0.groundY + air.model.dragHeight, z: cgB.z * 1000 }, 1 / 1000));
        force(scl3(up, f.liftF), rF);
        force(scl3(up, f.liftR), rR);
        if (f.side) force(scl3(left, f.side), mul(Rbuf, { x: cgB.x * 1000, y: cgB.y * 1000, z: -(air.model.sideCp ?? 0.6 * in0.wheelbase) }, 1 / 1000));
        aeroNow = f;
      }
    }
  };
  /** M3f: the trailer at a packed state: its mass, forces and tires into the sums; what the hitch's force needs kept. */
  let tSum: V3 = ZERO3, rhoCg: V3 = ZERO3, rH: V3 = ZERO3;
  const towed = (y: Float64Array, drive: boolean): void => {
    if (!tr) return;
    const M = Mm, n = NM, w: V3 = [y[14]!, y[15]!, y[16]!], Rt = matOf([y[29]!, y[30]!, y[31]!, y[32]!]), wt: V3 = [y[33]!, y[34]!, y[35]!];
    tSum = [0, 0, 0];
    rH = mul(Rbuf, tr.hitch);
    const H = add3([y[0]!, y[1]!, y[2]!], rH), vH = add3([y[11]!, y[12]!, y[13]!], crs3(w, rH));
    const ix = [0, 1, 2, 3, 4, 5, 10, 11, 12];
    const negX = (r: V3) => [[0, r[2], -r[1]], [-r[2], 0, r[0]], [r[1], -r[0], 0]];
    const forceT = (F: V3, rho: V3) => {
      const a = crs3(rH, F), b = crs3(rho, F);
      for (let j = 0; j < 3; j++) { Qv[j]! += F[j]!; Qv[3 + j]! += a[j]!; Qv[10 + j]! += b[j]!; }
    };
    const massT = (m: number, rho: V3) => {
      const XH = negX(rH), XR = negX(rho);
      const J = [0, 1, 2].map((a) => { const row = new Array<number>(13).fill(0); row[a] = 1; for (let b = 0; b < 3; b++) { row[3 + b] = XH[a]![b]!; row[10 + b] = XR[a]![b]!; } return row; });
      for (const i of ix) for (const j of ix) if (summed(i, j, true)) M[i * n + j]! += m * (J[0]![i]! * J[0]![j]! + J[1]![i]! * J[1]![j]! + J[2]![i]! * J[2]![j]!);
      forceT(scl3(add3(crs3(w, crs3(w, rH)), crs3(wt, crs3(wt, rho))), -m), rho);
    };
    rhoCg = mul(Rt, tr.cg);
    massT(tr.m, rhoCg);
    forceT([0, 0, -tr.m * G], rhoCg);
    const It = [0, 1, 2].map((a) => [0, 1, 2].map((b) => Rt[a]![0]! * tr.inertia[0] * Rt[b]![0]! + Rt[a]![1]! * tr.inertia[1] * Rt[b]![1]! + Rt[a]![2]! * tr.inertia[2] * Rt[b]![2]!));
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[(10 + a) * n + 10 + b]! += It[a]![b]!;
    const gt = crs3(wt, [dot3(It[0] as V3, wt), dot3(It[1] as V3, wt), dot3(It[2] as V3, wt)]);
    for (let j = 0; j < 3; j++) Qv[10 + j]! -= gt[j]!;
    const fwdT = mul(Rt, { x: 0, y: 0, z: 1 });
    const tires: TrailerEval['tires'] = [];
    const etaRate: [number, number] = [0, 0];
    tr.wheels.forEach((b, j) => {
      // Its tire: pressed into the road under its ground point (the road's own height there, rough surface and bumps
      // included) by T_SAG at its static load; damped on the rate it closes on the road.
      const rho = mul(Rt, b);
      const P = add3(H, rho);
      const sf = surfaceAt(map, P[0], P[1], tHints[j]);
      tHints[j] = sf.where.segment;
      const nn: V3 = [sf.normal.x, sf.normal.y, sf.normal.z];
      const sq = T_SAG + (sf.z - P[2]) * nn[2];
      const vP = add3(vH, crs3(wt, rho));
      const close = dot3(vP, nn);
      const load = sq > 0 ? Math.max(0, tr.kz * sq - tr.cz * close) : 0;
      if (load > 0) dissNow[0]! += tr.cz * close * close;
      const tire = { load, contact: [P[0], P[1], sf.z] as V3, normal: nn, fy: 0, fx: 0, vx: 0 };
      let F = scl3(nn, load);
      const eta = y[36 + j]!;
      if (drive) {
        const fw = norm3(sub3(fwdT, scl3(nn, dot3(fwdT, nn)))), lw = crs3(nn, fw);
        const vx = dot3(vP, fw), vy = dot3(vP, lw), ax = Math.abs(vx);
        tire.vx = vx;
        if (load > 0) {
          // As the car's tires: the side deflection settles over the relaxation length, its slip the side force's (the old
          // sway model's tire: μ F_z tanh(C α / μ F_z), C = 7 F_z / rad), damped on its rate at low speed; the brakes and the
          // rolling resistance along the wheel within the friction circle.
          const sigma = Math.max(relax, RELAX_MIN, ax * RELAX_PER_SPEED);
          let de = -vy - (ax * eta) / sigma;
          if (Math.abs(eta) >= sigma * TAN_SLIP && de * eta > 0) de = 0;
          etaRate[j] = de;
          const slip = Math.atan(eta / sigma), lim = T_MU * load;
          const low = Math.max(0, 1 - ax / LOW_SPEED);
          let fx = -(trailerBrake / 2 + crr * load) * Math.tanh(vx / ROLL_FADE);
          if (Math.abs(fx) > lim) fx = Math.sign(fx) * lim;
          const fy = lim * Math.tanh((T_CS * slip) / T_MU) * Math.sqrt(Math.max(0, 1 - (fx / lim) ** 2))
            + low * 2 * ZETA * Math.sqrt(((T_CS * load) / sigma) * (tr.fz0 / G)) * de;
          tire.fx = fx; tire.fy = fy;
          F = add3(F, add3(scl3(lw, fy), scl3(fw, fx)));
        } else etaRate[j] = -AIR_RATE * eta;
      }
      tSum = add3(tSum, F);
      forceT(F, rho);
      tires.push(tire);
    });
    trailerNow = { hitch: H, hitchV: vH, force: [0, 0, 0], fwd: fwdT, up: mul(Rt, { x: 0, y: 1, z: 0 }), tires, etaRate };
  };

  const hitchForce = (y: Float64Array): void => {
    if (!tr || !trailerNow) return;
    // The hitch's force on the trailer: what its CG's acceleration needs beyond its weight and its tires; the car takes the opposite.
    const w: V3 = [y[14]!, y[15]!, y[16]!], wt: V3 = [y[33]!, y[34]!, y[35]!], wd: V3 = [acc[3]!, acc[4]!, acc[5]!], wtd: V3 = [acc[10]!, acc[11]!, acc[12]!];
    const aH = add3(add3([acc[0]!, acc[1]!, acc[2]!], crs3(wd, rH)), crs3(w, crs3(w, rH)));
    const aCg = add3(add3(aH, crs3(wtd, rhoCg)), crs3(wt, crs3(wt, rhoCg)));
    trailerNow.force = scl3(sub3(scl3(aCg, tr.m), add3(tSum, [0, 0, -tr.m * G])), -1);
  };

  /**
   * The evaluation at a packed state (`pack`), into the arrays above: the accelerations (acc), the tire states' rates, each
   * tire's record (T), the springs (fSpring), the mass matrix; `record` makes a WorldEval of them.
   */
  const evaluateAt = (y: Float64Array, drive: boolean): void => {
    const p0 = y[0]!, p1 = y[1]!, p2 = y[2]!, qw = y[3]!, qx = y[4]!, qy = y[5]!, qz = y[6]!, V0 = y[11]!, V1 = y[12]!, V2 = y[13]!, w0 = y[14]!, w1 = y[15]!, w2 = y[16]!;
    // The body's axes in the world (matOf), by rows; Rbuf the same for the parts written with vectors.
    const R00 = 1 - 2 * (qy * qy + qz * qz), R01 = 2 * (qx * qy - qw * qz), R02 = 2 * (qx * qz + qw * qy);
    const R10 = 2 * (qx * qy + qw * qz), R11 = 1 - 2 * (qx * qx + qz * qz), R12 = 2 * (qy * qz - qw * qx);
    const R20 = 2 * (qx * qz - qw * qy), R21 = 2 * (qy * qz + qw * qx), R22 = 1 - 2 * (qx * qx + qy * qy);
    const R = Rbuf, M = Mm, n = NM;
    R[0]![0] = R00; R[0]![1] = R01; R[0]![2] = R02; R[1]![0] = R10; R[1]![1] = R11; R[1]![2] = R12; R[2]![0] = R20; R[2]![1] = R21; R[2]![2] = R22;
    Rm[0] = R00; Rm[1] = R01; Rm[2] = R02; Rm[3] = R10; Rm[4] = R11; Rm[5] = R12; Rm[6] = R20; Rm[7] = R21; Rm[8] = R22;
    M.fill(0); Qv.fill(0);
    massOf.set(massNow);
    wv3[0] = w0; wv3[1] = w1; wv3[2] = w2;
    // The sprung body: its CG and its inertia about it (world: R I Rᵀ), the gyroscopic term ω×(Iω).
    rP[24] = R00 * cgB.x + R01 * cgB.y + R02 * cgB.z; rP[25] = R10 * cgB.x + R11 * cgB.y + R12 * cgB.z; rP[26] = R20 * cgB.x + R21 * cgB.y + R22 * cgB.z;
    aP[0] = 0; aP[1] = 0; aP[2] = 0;
    addPoint(4, 8, -1);
    Fv[0] = 0; Fv[1] = 0; Fv[2] = -sp.mass * G;
    push(8, -1);
    const I0 = inertia[0], I1 = inertia[1], I2 = inertia[2], Iw = IwBuf;
    for (let a = 0; a < 3; a++) {
      const ra = a * 3, A0 = Rm[ra]! * I0, A1 = Rm[ra + 1]! * I1, A2 = Rm[ra + 2]! * I2, row = Iw[a]!;
      for (let b = 0; b < 3; b++) { const rb = b * 3, v = A0 * Rm[rb]! + A1 * Rm[rb + 1]! + A2 * Rm[rb + 2]!; row[b] = v; M[(3 + a) * n + 3 + b]! += v; }
    }
    {
      const a = Iw[0]!, b = Iw[1]!, c = Iw[2]!;
      const h0 = a[0]! * w0 + a[1]! * w1 + a[2]! * w2, h1 = b[0]! * w0 + b[1]! * w1 + b[2]! * w2, h2 = c[0]! * w0 + c[1]! * w1 + c[2]! * w2;
      Qv[3]! -= w1 * h2 - w2 * h1; Qv[4]! -= w2 * h0 - w0 * h2; Qv[5]! -= w0 * h1 - w1 * h0;
    }
    // (The travel rates, and the twist's, by column.)
    for (let k = 0; k < 4; k++) qdN[k] = y[17 + k]!;
    // Round 31, R2: the twist — the rear half's frame (R·Rz(φ) about the axis), its share of the sprung mass, the spring.
    let twR: number[][] | null = null;
    const twOff: V3 = ftw ? [0, 0, 0] : ZERO3;
    let twU: V3 = ZERO3, twA: V3 = ZERO3, twRate = 0;
    if (ftw) {
      const w: V3 = [w0, w1, w2], phi = y[TWY]!;
      twRate = y[TWY + 1]!;
      qdN[TWK] = twRate;
      const c = Math.cos(phi), s = Math.sin(phi);
      twR = twRbuf;
      for (let i = 0; i < 3; i++) { twR[i]![0] = R[i]![0]! * c + R[i]![1]! * s; twR[i]![1] = -R[i]![0]! * s + R[i]![1]! * c; twR[i]![2] = R[i]![2]!; }
      for (let i = 0; i < 3; i++) twOff[i] = R[i]![0]! * s * twAy + R[i]![1]! * (1 - c) * twAy;
      twU = [R[0]![2]!, R[1]![2]!, R[2]![2]!];
      twA = [R[0]![1]! * twAy, R[1]![1]! * twAy, R[2]![1]! * twAy];
      const rR = add3(mul(twR, twCgR), twOff), X = crs3(twU, sub3(rR, twA)), rX = crs3(rR, X);
      const IwU: V3 = [dot3(Iw[0] as V3, twU), dot3(Iw[1] as V3, twU), dot3(Iw[2] as V3, twU)];
      for (let a = 0; a < 3; a++) {
        M[a * n + TWI]! += twMr * X[a]!;
        M[(3 + a) * n + TWI]! += twMr * rX[a]! + halves.rear * IwU[a]!;
      }
      M[TWI * n + TWI]! += twMr * dot3(X, X) + halves.rear * dot3(twU, IwU);
      Qv[TWI]! += -twMr * G * X[2] - twMr * dot3(X, crs3(w, crs3(w, rR))) - ftw.stiffness * phi - twC * twRate;
    }
    // The suspension's own forces along the travels (as `internal`): each corner's kinematics read once here, for its
    // springs and below (M3g).
    for (let k = 0; k < 4; k++) { readCorner(k, y[7 + k]! * 1000, y[7 + partnerOf[k]!]! * 1000); Qi[k] = 0; }
    const links = in0.links;
    for (let k = 0; k < 4; k++) {
      const c = cornerOf[k]!, id = CORNER_IDS[k]!, L = val[k]![9]!, dL = der[k]![9]!, sn = springNow[id];
      const fs = sn && Number.isFinite(L) ? springForce(sn, L) : 0;
      fSpring[k] = fs;
      if (c.rigid) continue;
      const kp = partnerOf[k]!, q = y[7 + k]! * 1000;
      Qi[k]! += (Number.isFinite(dL) ? fs * dL : 0) + sharedAt(k, q, y[7 + kp]! * 1000)
        // Round 17, R11c: links to corners on the other axle.
        + (links?.length ? linksAt(id, q, y) : 0);
      if (c.axle && Number.isFinite(dLX[k]!)) Qi[kp]! += fs * dLX[k]!;
    }
    for (let k = 0; k < 4; k++) { Qv[6 + k]! += Qi[k]!; etaR[k] = 0; xiR[k] = 0; }
    let diss = 0;
    for (let k = 0; k < 4; k++) {
      const id = CORNER_IDS[k]!, c = cornerOf[k]!, kp = partnerOf[k]!, v = val[k]!, d = der[k]!, sd = sideOf[k]!, tk = k * REC, rw = k * 3, rc = 12 + rw;
      // (Its points through the body's axes: side × x, z + the axle's offset. Round 31, R2: a rear corner on the twisted half.)
      const onTw = twR !== null && k >= 2;
      let a00 = R00, a01 = R01, a02 = R02, a10 = R10, a11 = R11, a12 = R12, a20 = R20, a21 = R21, a22 = R22;
      if (onTw) { const t = twR!; a00 = t[0]![0]!; a01 = t[0]![1]!; a02 = t[0]![2]!; a10 = t[1]![0]!; a11 = t[1]![1]!; a12 = t[1]![2]!; a20 = t[2]![0]!; a21 = t[2]![1]!; a22 = t[2]![2]!; }
      const wx = sd * v[0]!, wy = v[1]!, wz = v[2]! + dzOf[k]!, mm = 1 / 1000;
      let rW0 = (a00 * wx + a01 * wy + a02 * wz) * mm, rW1 = (a10 * wx + a11 * wy + a12 * wz) * mm, rW2 = (a20 * wx + a21 * wy + a22 * wz) * mm;
      if (onTw) { rW0 += twOff[0]; rW1 += twOff[1]; rW2 += twOff[2]; }
      rP[rw] = rW0; rP[rw + 1] = rW1; rP[rw + 2] = rW2;
      const c0 = p0 + rW0, c1 = p1 + rW1, c2 = p2 + rW2;
      const sx = sd * axS[rw]!, sy = axS[rw + 1]!, sz = axS[rw + 2]!;
      const ax0 = a00 * sx + a01 * sy + a02 * sz, ax1 = a10 * sx + a11 * sy + a12 * sz, ax2 = a20 * sx + a21 * sy + a22 * sz;
      const rigid = !!c.rigid, onAxle = !!c.axle;
      colN[k] = 0; colN[4 + k] = 0;
      if (!rigid) {
        const dx = sd * d[0]!, dy = d[1]!, dz = d[2]!, ex = sd * v[13]!, ey = v[14]!, ez = v[15]!;
        const j = k * 3, jw = j * 3, jc = (12 + j) * 3;
        colN[k] = 1; colN[4 + k] = 1; colI[j] = k; colI[12 + j] = k;
        colT[jw] = a00 * dx + a01 * dy + a02 * dz; colT[jw + 1] = a10 * dx + a11 * dy + a12 * dz; colT[jw + 2] = a20 * dx + a21 * dy + a22 * dz;
        colT[jc] = a00 * ex + a01 * ey + a02 * ez; colT[jc + 1] = a10 * ex + a11 * ey + a12 * ez; colT[jc + 2] = a20 * ex + a21 * ey + a22 * ez;
        if (onAxle) {
          const fx = sd * dwcX[rw]!, fy = dwcX[rw + 1]!, fz = dwcX[rw + 2]!, gx = sd * dcpX[rw]!, gy = dcpX[rw + 1]!, gz = dcpX[rw + 2]!;
          addCol(k, kp, a00 * fx + a01 * fy + a02 * fz, a10 * fx + a11 * fy + a12 * fz, a20 * fx + a21 * fy + a22 * fz);
          addCol(4 + k, kp, a00 * gx + a01 * gy + a02 * gz, a10 * gx + a11 * gy + a12 * gz, a20 * gx + a21 * gy + a22 * gz);
        }
      }
      // (The twist turns the rear corner's points about the axis: u × (r − A); the contact's filled once it's found.)
      let twWc: V3 = ZERO3;
      if (onTw) { twWc = crs3(twU, sub3([rW0, rW1, rW2], twA)); addCol(k, TWK, twWc[0], twWc[1], twWc[2]); addCol(4 + k, TWK, 0, 0, 0); }
      const qd = y[17 + k]!, qdp = y[17 + kp]!;
      // The wheel: its mass at its center, its weight. Its path curves: the second difference of the center along the
      // travels' speeds, over δ that moves them 0.5 mm (the tables are smooth in slope).
      aP[0] = 0; aP[1] = 0; aP[2] = 0;
      if (!rigid) {
        const vp = onAxle ? qdp : 0, spd = Math.max(Math.abs(qd), Math.abs(vp));
        if (spd > 1e-6) {
          // The three points kept inside the tables (they hold still past their ends).
          const dt = 5e-4 / spd, dk = dt * qd * 1000, dp = dt * vp * 1000, t = c.table;
          const qk = Math.min(t.hi - Math.abs(dk), Math.max(t.lo + Math.abs(dk), y[7 + k]! * 1000));
          let qp = 0;
          if (onAxle) { const tp = cornerOf[kp]!.table; qp = Math.min(tp.hi - Math.abs(dp), Math.max(tp.lo + Math.abs(dp), y[7 + kp]! * 1000)); }
          readWc(k, qk + dk, qp + dp, wcA); readWc(k, qk, qp, wcO); readWc(k, qk - dk, qp - dp, wcV);
          const x = sd * (wcA[0]! - 2 * wcO[0]! + wcV[0]!), yy = wcA[1]! - 2 * wcO[1]! + wcV[1]!, z = wcA[2]! - 2 * wcO[2]! + wcV[2]!, s = 1 / (1000 * dt * dt);
          aP[0] = (a00 * x + a01 * yy + a02 * z) * s; aP[1] = (a10 * x + a11 * yy + a12 * z) * s; aP[2] = (a20 * x + a21 * yy + a22 * z) * s;
        }
      }
      if (onTw && twRate) { const a = add3([aP[0]!, aP[1]!, aP[2]!], scl3(crs3(twU, twWc), twRate * twRate)); aP[0] = a[0]; aP[1] = a[1]; aP[2] = a[2]; }
      addPoint(k, k, k);
      Fv[0] = 0; Fv[1] = 0; Fv[2] = -c.unsprungMass * G;
      push(k, k);
      const L = v[9]!;
      // Damper along the travel(s).
      if (!rigid) {
        const dL = Number.isFinite(d[9]!) ? d[9]! : 0, dX = onAxle && Number.isFinite(dLX[k]!) ? dLX[k]! : 0;
        const Ld = dL * qd + dX * qdp;
        const fd = c.damper && !noDamper[id] ? damperForce(c.damper, Ld) : 0;
        diss += fd * Ld;
        Qv[6 + k]! -= dL * fd;
        if (dX) Qv[6 + kp]! -= dX * fd;
        // Round 18, S7: a bump stop that absorbs, while it's pressed: rubber / urethane by hysteresis (a third more force
        // going on than coming off: half its energy given back), hydraulic by a damper over its travel (eased in over its
        // first 5 mm; its rate is the gas spring that pushes it back out).
        const sn = springNow[id];
        if (sn?.bumpStopKind && sn.bumpStopKind !== 'elastic' && sn.bumpStopLength !== undefined && Number.isFinite(L) && L < sn.bumpStopLength) {
          const x = sn.bumpStopLength - L;
          const fb = sn.bumpStopKind === 'rubber'
            ? ((sn.bumpStopRate ?? 0) * x / 3) * Math.tanh(-Ld / HYST_SPEED)
            : (sn.bumpStopDamping ?? 0) * Math.max(0, -Ld) * Math.min(1, x / 5);
          diss -= fb * Ld;
          Qv[6 + k]! += dL * fb;
          if (dX) Qv[6 + kp]! += dX * fb;
        }
        // Round 17, R11c: a link's damper to the other axle, on the same motion as its spring.
        if (links) for (const l of links) {
          if (!l.damper || (l.a !== id && l.b !== id)) continue;
          const ko = CORNER_IDS.indexOf(l.a === id ? l.b : l.a);
          const sgn = l.mode === 'sum' ? 1 : -1;
          const Ls = -(qd + sgn * y[17 + ko]!) / (l.mode === 'sum' ? 2 : 1), fm = damperForce(l.damper, Ls);
          diss -= fm * qd;
          Qv[6 + k]! += fm;
        }
        // Round 17, R11b: a monoshock's damping at the wheel, on the average travel's speed (its length shortens in bump).
        const hsk = axleNow[id].heaveSpring;
        if (hsk.kind === 'monoshock' && hsk.damper && !noDamper[id] && !noDamper[PARTNER[id]]) {
          const Ls = -(qd + qdp) / 2, fm = damperForce(hsk.damper, Ls);
          diss -= fm * qd;
          Qv[6 + k]! += fm;
        }
      }
      // The road under the wheel: one lookup, where the last evaluation put the contact (the wheel center pushed out along
      // that contact's direction and distance), then the contact on the road's plane there.
      let gx: number, gy: number;
      {
        const l0 = lastN[rw]!, l1 = lastN[rw + 1]!, l2 = lastN[rw + 2]!, dn = l0 * ax0 + l1 * ax1 + l2 * ax2, t = lastT[k]!;
        const g0 = l0 * -1 + ax0 * dn, g1 = l1 * -1 + ax1 * dn, g2 = l2 * -1 + ax2 * dn, gl = hypot3(g0, g1, g2) || 1;
        gx = c0 + (g0 / gl) * t; gy = c1 + (g1 / gl) * t;
      }
      const sl = road[k]!, hk = held[id];
      surfaceInto(map, gx, gy, hints[k]!, footOf[k]!, sl);
      const seg = hints[k] = sl.where.segment;
      // M3c2: the effective plane under the footprint (the road without its rough surface and bumps). contactOnAt, written out.
      let n0 = sl.nx, n1 = sl.ny, n2 = sl.nz;
      let h: number, tilt: number, tC: number, q0: number, q1: number, q2: number;
      {
        h = (c0 - gx) * n0 + (c1 - gy) * n1 + (c2 - (sl.z + hk)) * n2;
        tilt = n0 * ax0 + n1 * ax1 + n2 * ax2;
        const e0 = n0 * -1 + ax0 * tilt, e1 = n1 * -1 + ax1 * tilt, e2 = n2 * -1 + ax2 * tilt, l = hypot3(e0, e1, e2) || 1;
        tC = h / Math.max(Math.sqrt(Math.max(0, 1 - tilt * tilt)), 0.05);
        q0 = c0 + (e0 / l) * tC; q1 = c1 + (e1 / l) * tC; q2 = c2 + (e2 / l) * tC;
      }
      let edge = sl.kink;
      let g0 = q0, g1 = q1, g2 = q2;
      if (hk !== 0 || sl.crest) {
        C[0] = c0; C[1] = c1; C[2] = c2; C[3] = ax0; C[4] = ax1; C[5] = ax2; C[6] = n0; C[7] = n1; C[8] = n2; C[9] = gx; C[10] = gy; C[11] = h; C[12] = tilt; C[13] = tC; C[14] = q0; C[15] = q1; C[16] = q2;
        if (crestOrHeld(k, sl, hk)) edge = true;
        n0 = C[6]!; n1 = C[7]!; n2 = C[8]!; h = C[11]!; tilt = C[12]!; tC = C[13]!; q0 = C[14]!; q1 = C[15]!; q2 = C[16]!; g0 = C[17]!; g1 = C[18]!; g2 = C[19]!;
      }
      lastN[rw] = n0; lastN[rw + 1] = n1; lastN[rw + 2] = n2; lastT[k] = Math.min(Math.max(tC, 0), 2 * radOf[k]!);
      // The tire's vertical force by its table (tireTable's function, its numbers read here).
      let h0 = h * 1000, f0 = 0;
      const tg = tireGrid[k]!, stiff = heatStiff[k]!;
      if (!(h0 >= tg.hHi)) {
        const nt = TIRE_GRID.cols, D = tg.data;
        const fi = Math.max(0, (h0 - tg.hLo) / TIRE_GRID.dh), fj = Math.min(nt - 1, Math.max(0, (tilt - TIRE_GRID.t0) / TIRE_GRID.dt));
        const i = Math.min(tg.rows - 2, Math.floor(fi)), j = Math.min(nt - 2, Math.floor(fj)), a = Math.min(1, fi - i), b = fj - j, o = i * nt + j;
        const f = (1 - a) * ((1 - b) * D[o]! + b * D[o + 1]!) + a * ((1 - b) * D[o + nt]! + b * D[o + nt + 1]!);
        f0 = h0 >= tg.hLo ? f : f + ((tg.hLo - h0) / TIRE_GRID.dh) * (D[j]! - D[nt + j]!);
      }
      f0 *= stiff;
      let d0 = n0, d1 = n1, d2 = n2;
      const rough = sl.rough;
      if (rough) {
        C[0] = c0; C[1] = c1; C[2] = c2; C[3] = ax0; C[4] = ax1; C[5] = ax2; C[6] = n0; C[7] = n1; C[8] = n2; C[9] = gx; C[10] = gy; C[11] = h0; C[12] = tilt; C[14] = q0; C[15] = q1; C[16] = q2; C[20] = f0; C[21] = d0; C[22] = d1; C[23] = d2;
        onRough(k, sl.where, rough, stiff);
        h0 = C[11]!; q0 = C[14]!; q1 = C[15]!; q2 = C[16]!; f0 = C[20]!; d0 = C[21]!; d1 = C[22]!; d2 = C[23]!;
      }
      let load = 0;
      if (f0 > 0) {
        // Tire damping on the rate it closes on the road (the road's own rise under a moving wheel included: v·n).
        let x0 = V0 + (w1 * rW2 - w2 * rW1), x1 = V1 + (w2 * rW0 - w0 * rW2), x2 = V2 + (w0 * rW1 - w1 * rW0);
        for (let j = k * 3, e = j + colN[k]!; j < e; j++) { const u = qdN[colI[j]!]!; x0 = x0 + colT[j * 3]! * u; x1 = x1 + colT[j * 3 + 1]! * u; x2 = x2 + colT[j * 3 + 2]! * u; }
        const rim = rimFrom[k]!;
        const cT = ride.tireDamping + (rim.R - h0 - rim.over > 0 ? rimDamping(c, h0, tilt, staticLoad[id]) : 0);
        const close = x0 * d0 + x1 * d1 + x2 * d2;
        load = Math.max(0, f0 - cT * close);
        diss += cT * close * close;
      }
      const s0 = q0 - p0, s1 = q1 - p1, s2 = q2 - p2;
      rP[rc] = s0; rP[rc + 1] = s1; rP[rc + 2] = s2;
      if (onTw) { const t = crs3(twU, sub3([s0, s1, s2], twA)), o = ((4 + k) * 3 + colN[4 + k]! - 1) * 3; colT[o] = t[0]; colT[o + 1] = t[1]; colT[o + 2] = t[2]; }
      if (load > 0) { Fv[0] = d0 * load; Fv[1] = d1 * load; Fv[2] = d2 * load; push(4 + k, 4 + k); }
      // Camber to the road, + top to the left (the steady solve's inclination, signed per side).
      const gamma = -Math.asin(Math.max(-1, Math.min(1, tilt * sd)));
      T[tk + LOAD] = load; T[tk + NORMAL] = d0; T[tk + NORMAL + 1] = d1; T[tk + NORMAL + 2] = d2; T[tk + CONTACT] = q0; T[tk + CONTACT + 1] = q1; T[tk + CONTACT + 2] = q2;
      T[tk + CENTER] = c0; T[tk + CENTER + 1] = c1; T[tk + CENTER + 2] = c2; T[tk + AXIS] = ax0; T[tk + AXIS + 1] = ax1; T[tk + AXIS + 2] = ax2;
      T[tk + H0] = h0; T[tk + TILT] = tilt; T[tk + SEG] = seg; T[tk + FOLLOWS] = rough ? 1 : 0; T[tk + GAMMA] = gamma; T[tk + EDGE] = edge ? 1 : 0;
      T[tk + PLANE] = g0; T[tk + PLANE + 1] = g1; T[tk + PLANE + 2] = g2;
      T[tk + FX] = 0; T[tk + FY] = 0; T[tk + SLIP] = 0; T[tk + VX] = 0; T[tk + VY] = 0; T[tk + CAPX] = 0; T[tk + CAPY] = 0; T[tk + LIMIT] = 0; T[tk + DRIVE] = 0; T[tk + BRAKE] = 0; T[tk + ROLL] = 0;
      if (drive) {
        // The wheel's heading in the road's plane: its spin axis (to the left) flattened onto the plane, turned by its steer.
        const aL0 = ax0 * sd, aL1 = ax1 * sd, aL2 = ax2 * sd, an = aL0 * n0 + aL1 * n1 + aL2 * n2;
        const t0 = aL0 - n0 * an, t1 = aL1 - n1 * an, t2 = aL2 - n2 * an, tl = hypot3(t0, t1, t2) || 1;
        const l0 = t0 / tl, l1 = t1 / tl, l2 = t2 / tl;
        const u0 = l1 * n2 - l2 * n1, u1 = l2 * n0 - l0 * n2, u2 = l0 * n1 - l1 * n0, cd = cosS[k]!, sn = sinS[k]!;
        const fw0 = u0 * cd + l0 * sn, fw1 = u1 * cd + l1 * sn, fw2 = u2 * cd + l2 * sn;
        const lw0 = n1 * fw2 - n2 * fw1, lw1 = n2 * fw0 - n0 * fw2, lw2 = n0 * fw1 - n1 * fw0;
        // The contact's own velocity (the upright's point there), along and across the wheel.
        let y0 = V0 + (w1 * s2 - w2 * s1), y1 = V1 + (w2 * s0 - w0 * s2), y2 = V2 + (w0 * s1 - w1 * s0);
        for (let j = (4 + k) * 3, e = j + colN[4 + k]!; j < e; j++) { const u = qdN[colI[j]!]!; y0 = y0 + colT[j * 3]! * u; y1 = y1 + colT[j * 3 + 1]! * u; y2 = y2 + colT[j * 3 + 2]! * u; }
        const vx = y0 * fw0 + y1 * fw1 + y2 * fw2, vy = y0 * lw0 + y1 * lw1 + y2 * lw2, ax = Math.abs(vx);
        const sigma = Math.max(relax, RELAX_MIN, ax * RELAX_PER_SPEED), hold = Math.max(HOLD, ax * RELAX_PER_SPEED);
        const eta = y[21 + k]!, xi = y[25 + k]!;
        T[tk + VX] = vx; T[tk + VY] = vy;
        if (load > 0) {
          // Side deflection: the slip it gives settles over the relaxation length (η̇ = −v_y − |v_x| η / σ: steady,
          // η / σ = −v_y / |v_x|, the slip angle); the brake's stick deflection likewise over its hold (Dahl).
          let de = -vy - (ax * eta) / sigma;
          if (Math.abs(eta) >= sigma * TAN_SLIP && de * eta > 0) de = 0;
          const dx = vx - (ax * xi) / hold;
          etaR[k] = de;
          xiR[k] = dx;
          // The grip's peaks at this load and camber (peaksTable's function, its numbers read here).
          const pg = peakGrid[k]!;
          if (load > pg.fzMax) { const v4 = peaks[id](load, gamma); pk[0] = v4.x; pk[1] = v4.slideX; pk[2] = v4.ky; pk[3] = v4.y; }
          else {
            const D = pg.data, ng = 17, fi = Math.max(0, load / pg.df), fj = Math.min(ng - 1, Math.max(0, (gamma - -0.2) / 0.025));
            const i = Math.min(79, Math.floor(fi)), j = Math.min(ng - 2, Math.floor(fj)), a = fi - i, b = fj - j;
            for (let m = 0, o = (i * ng + j) * 4; m < 4; m++, o++) pk[m] = (1 - a) * ((1 - b) * D[o]! + b * D[o + 4]!) + a * ((1 - b) * D[o + ng * 4]! + b * D[o + ng * 4 + 4]!);
            pk[0] = Math.max(0, pk[0]!); pk[1] = Math.min(1, Math.max(0, pk[1]!)); pk[2] = Math.max(0, pk[2]!); pk[3] = Math.max(0, pk[3]!);
          }
          const gT = heatGrip[k]!;
          const low = Math.max(0, 1 - ax / LOW_SPEED), mC = staticLoad[id] / G;
          const slip = Math.atan(eta / sigma);
          // At low speed both deflections are damped on their own rates (zero while the tire slides steadily, so a rolling
          // or sliding tire feels none of it): ζ = 0.5 on their stiffness at rest with the corner's static mass.
          const lc = latOf[k]!;
          const lat = (lc ? mfLateralBy(lc, slip, load, gamma) : mfLateral(grip[id], slip, { fz: load, gamma, pressure: pressure[id] })) * gT + (low > 0 ? low * 2 * ZETA * Math.sqrt((Math.max(pk[2]!, 0) / sigma) * mC) * de : 0);
          const B = brakeF4[k]!, Dr = driveF[k]!;
          const brakeF = B > 0 ? (-B * xi) / hold - (low > 0 ? low * 2 * ZETA * Math.sqrt((B / hold) * mC) * dx : 0) : 0;
          const want = Dr + brakeF;
          const capX = Math.max(pk[0]!, 0) * gT;
          // Friction ellipse (the handling model's rules): within the grip the side force keeps √(1 − (F_x / peak)²) of
          // itself; past it the forward force is held at the peak (ABS, traction) and 20 % of the side grip is left, a
          // locked wheel (no ABS) braking while it rolls slides at the sliding share and has no side grip.
          let scale = 1, side = 1, atLimit = false;
          if (!(capX > 1e-6)) { scale = 0; side = 0; atLimit = want !== 0; }
          else if (Math.abs(want) > capX) {
            const braking = brakeF !== 0 && Math.sign(want) === Math.sign(brakeF);
            const locked = locks[id] && braking && ax > 0.5;
            scale = ((locked ? pk[1]! : 1) * capX) / Math.abs(want);
            side = locked ? 0 : 0.2;
            atLimit = true;
          } else { const u = want / capX; side = Math.sqrt(1 - u * u); }
          const fy = lat * side;
          // Brake force at the contact (outboard) or the wheel center (on the chassis), drive at the wheel center (chassis
          // differential) or the contact (hub motor): for the travels; the body takes them all at the contact.
          Fv[0] = lw0 * fy; Fv[1] = lw1 * fy; Fv[2] = lw2 * fy; push(4 + k, 4 + k);
          if (brakeF) { const f = brakeF * scale; Fv[0] = fw0 * f; Fv[1] = fw1 * f; Fv[2] = fw2 * f; push(4 + k, brakeOnChassis(c.brake) ? k : 4 + k); }
          if (Dr) { const f = Dr * scale; Fv[0] = fw0 * f; Fv[1] = fw1 * f; Fv[2] = fw2 * f; push(4 + k, c.drive === 'hub' ? 4 + k : k); }
          if (shafts.length) { shaftDrive[k] = Dr * scale; shaftRadius[k] = Math.max(0.05, h0 / 1000); shaftOn[k] = true; }
          T[tk + FX] = want * scale; T[tk + FY] = fy; T[tk + SLIP] = slip; T[tk + CAPX] = capX; T[tk + CAPY] = Math.max(pk[3]!, 0) * gT; T[tk + LIMIT] = atLimit ? 1 : 0; T[tk + DRIVE] = Dr; T[tk + BRAKE] = brakeF;
          // Rolling resistance against the rolling (faded through rest), on the upright at the wheel center.
          if (crr > 0) {
            // (tanh is 1 to the last digit from 22 on.)
            const u = vx / ROLL_FADE, roll = -crr * load * (u >= 22 ? 1 : u <= -22 ? -1 : Math.tanh(u));
            T[tk + ROLL] = roll;
            Fv[0] = fw0 * roll; Fv[1] = fw1 * roll; Fv[2] = fw2 * roll; push(4 + k, k);
          }
        } else {
          etaR[k] = -AIR_RATE * eta;
          xiR[k] = -AIR_RATE * xi;
        }
      }
    }
    // Round 31, R1: each driveshaft's torque turns its solid axle about the car's length, the motor's mounts taking the
    // opposite into the body: a couple along the body's up at the wheel centers, on the travels only (inside the car).
    if (drive && shafts.length) turnShafts();
    // The air (M3e1): on the body's motion through it (the sprung CG's velocity less the wind, round 18, S6c), the ride
    // heights over the road under each axle (its tires' ground), the sideslip and the roll to the road.
    aeroNow = null;
    if (air && drive) airForces(y);
    // M3f: the trailer. A point of it at ρ from the ball (world) moves at v + ω × r_H + ω_t × ρ (r_H the ball from the body
    // origin): J = [I | −[r_H]× | 0 | −[ρ]×]; its mass adds m JᵀJ, a force F adds JᵀF (F, r_H × F, ρ × F), the velocity
    // terms −m (ω × (ω × r_H) + ω_t × (ω_t × ρ)); its inertia about its CG and ω_t × (I_t ω_t) on its turn.
    trailerNow = null;
    dissNow[0] = diss;
    if (tr) towed(y, drive);
    // A rigid corner (no suspension) has no travel: its row and column drop out.
    if (anyRigid) for (let k = 0; k < 4; k++) if (cornerOf[k]!.rigid) {
      for (let j = 0; j < NU; j++) { M[(6 + k) * n + j] = 0; M[j * n + 6 + k] = 0; }
      M[(6 + k) * n + 6 + k] = 1; Qv[6 + k] = 0;
    }
    solveM(NU, !!tr);
    if (tr) hitchForce(y);
  };

  /** The evaluation just made, as a WorldEval of its own. */
  const record = (): WorldEval => {
    const tires = {} as Record<CornerId, WorldTire>, spring = {} as Record<CornerId, { force: number; length: number }>;
    for (let k = 0; k < 4; k++) {
      const id = CORNER_IDS[k]!, o = k * REC;
      tires[id] = {
        load: T[o + LOAD]!, normal: recV(k, NORMAL), contact: recV(k, CONTACT), wheelCenter: recV(k, CENTER), axis: recV(k, AXIS), h0: T[o + H0]!, tilt: T[o + TILT]!, segment: T[o + SEG]!, follows: T[o + FOLLOWS] !== 0,
        fx: T[o + FX]!, fy: T[o + FY]!, slip: T[o + SLIP]!, vx: T[o + VX]!, vy: T[o + VY]!, gamma: T[o + GAMMA]!, capX: T[o + CAPX]!, capY: T[o + CAPY]!, atLimit: T[o + LIMIT] !== 0,
        driveAsk: T[o + DRIVE]!, brakeAsk: T[o + BRAKE]!, roll: T[o + ROLL]!, plane: recV(k, PLANE), edge: T[o + EDGE] !== 0,
      };
      spring[id] = { force: fSpring[k]!, length: val[k]![9]! };
    }
    return { acc: Array.from(acc.subarray(0, NU)), tires, spring, rates: { eta: Array.from(etaR), xi: Array.from(xiR) }, aero: aeroNow, diss: dissNow[0]!, trailer: trailerNow };
  };

  // A state as one row of numbers (the RK4's): p, o, q, v, w, q̇, η, ξ (29), the trailer's o, w, η, and the frame twist and
  // its rate last (round 31, R2).
  const TWY = tr ? 38 : 29, NY = TWY + (ftw ? 2 : 0);
  const pack = (st: WorldState, y: Float64Array): void => {
    y[0] = st.p[0]; y[1] = st.p[1]; y[2] = st.p[2];
    for (let j = 0; j < 4; j++) { y[3 + j] = st.o[j]!; y[7 + j] = st.q[j]!; y[17 + j] = st.qd[j]!; y[21 + j] = st.eta[j]!; y[25 + j] = st.xi[j]!; }
    for (let j = 0; j < 3; j++) { y[11 + j] = st.v[j]!; y[14 + j] = st.w[j]!; }
    if (tr && st.trailer) {
      for (let j = 0; j < 4; j++) y[29 + j] = st.trailer.o[j]!;
      for (let j = 0; j < 3; j++) y[33 + j] = st.trailer.w[j]!;
      y[36] = st.trailer.eta[0]; y[37] = st.trailer.eta[1];
    }
    if (ftw) { y[TWY] = st.tw?.[0] ?? 0; y[TWY + 1] = st.tw?.[1] ?? 0; }
  };
  const unpack = (y: Float64Array): WorldState => ({
    p: [y[0]!, y[1]!, y[2]!], o: [y[3]!, y[4]!, y[5]!, y[6]!], q: [y[7]!, y[8]!, y[9]!, y[10]!],
    v: [y[11]!, y[12]!, y[13]!], w: [y[14]!, y[15]!, y[16]!], qd: [y[17]!, y[18]!, y[19]!, y[20]!],
    eta: [y[21]!, y[22]!, y[23]!, y[24]!], xi: [y[25]!, y[26]!, y[27]!, y[28]!],
    ...(tr ? { trailer: { o: [y[29]!, y[30]!, y[31]!, y[32]!], w: [y[33]!, y[34]!, y[35]!], eta: [y[36]!, y[37]!] } } : {}),
    ...(ftw ? { tw: [y[TWY]!, y[TWY + 1]!] as [number, number] } : {}),
  });
  /** ȯ = ½ (0, ω) ⊗ o (ω in the world), for the quaternion at o and the angular velocity at w of y, into d at o. */
  const turnRate = (y: Float64Array, o: number, w: number, d: Float64Array): void => {
    const qw = y[o]!, qx = y[o + 1]!, qy = y[o + 2]!, qz = y[o + 3]!, wx = y[w]!, wy = y[w + 1]!, wz = y[w + 2]!;
    d[o] = (-wx * qx - wy * qy - wz * qz) / 2; d[o + 1] = (wx * qw + wy * qz - wz * qy) / 2; d[o + 2] = (wy * qw + wz * qx - wx * qz) / 2; d[o + 3] = (wz * qw + wx * qy - wy * qx) / 2;
  };
  const deriv = (y: Float64Array, drive: boolean, d: Float64Array): void => {
    evaluateAt(y, drive);
    d[0] = y[11]!; d[1] = y[12]!; d[2] = y[13]!;
    turnRate(y, 3, 14, d);
    for (let j = 0; j < 4; j++) { d[7 + j] = y[17 + j]!; d[21 + j] = etaR[j]!; d[25 + j] = xiR[j]!; }
    for (let j = 0; j < 10; j++) d[11 + j] = acc[j]!;
    if (tr) { turnRate(y, 29, 33, d); for (let j = 0; j < 3; j++) d[33 + j] = acc[10 + j]!; d[36] = trailerNow!.etaRate[0]; d[37] = trailerNow!.etaRate[1]; }
    if (ftw) { d[TWY] = y[TWY + 1]!; d[TWY + 1] = acc[TWI]!; }
  };
  const evaluate = (st: WorldState, drive?: WorldDrive): WorldEval => {
    askDrive(drive);
    pack(st, yO);
    evaluateAt(yO, !!drive);
    return record();
  };

  const step = (st: WorldState, h: number, drive?: WorldDrive): WorldEval => {
    const y = yS, o = yO, on = !!drive;
    askDrive(drive);
    pack(st, y);
    deriv(y, on, k1);
    for (let j = 0; j < NY; j++) o[j] = y[j]! + k1[j]! * (h / 2);
    deriv(o, on, k2);
    for (let j = 0; j < NY; j++) o[j] = y[j]! + k2[j]! * (h / 2);
    deriv(o, on, k3);
    for (let j = 0; j < NY; j++) o[j] = y[j]! + k3[j]! * h;
    deriv(o, on, k4);
    for (let j = 0; j < NY; j++) o[j] = y[j]! + (h / 6) * (k1[j]! + 2 * k2[j]! + 2 * k3[j]! + k4[j]!);
    const n = unpack(o);
    const l = Math.hypot(...n.o);
    n.o = [n.o[0] / l, n.o[1] / l, n.o[2] / l, n.o[3] / l];
    if (n.trailer) { const lt = Math.hypot(...n.trailer.o); n.trailer.o = n.trailer.o.map((x) => x / lt) as Quat; }
    // Hard travel limits: a wheel at its limit is stopped by an impulse through the mass matrix (the body and the
    // other wheels take their share: an inelastic hit), as in the road-frame model.
    const stops: number[] = [];
    CORNER_IDS.forEach((id, k) => {
      const c = byId[id];
      status[id] = 'ok';
      if (c.rigid) { n.q[k] = 0; n.qd[k] = 0; return; }
      const qmm = n.q[k] * 1000;
      if (qmm < c.table.lo) { n.q[k] = c.table.lo / 1000; status[id] = 'droop'; if (n.qd[k] < 0) stops.push(k); }
      else if (qmm > c.table.hi) { n.q[k] = c.table.hi / 1000; status[id] = 'bump'; if (n.qd[k] > 0) stops.push(k); }
    });
    let e = evaluate(n, drive);
    // The tire deflections stay within their limits (the side one at the slip limit, the brake's at its hold).
    if (drive) {
      CORNER_IDS.forEach((id, k) => {
        const ax = Math.abs(e.tires[id].vx);
        const eMax = Math.max(relax, RELAX_MIN, ax * RELAX_PER_SPEED) * Math.tan(SLIP_LIMIT), xMax = Math.max(HOLD, ax * RELAX_PER_SPEED);
        n.eta[k] = Math.max(-eMax, Math.min(eMax, n.eta[k]));
        n.xi[k] = Math.max(-xMax, Math.min(xMax, n.xi[k]));
      });
      if (n.trailer && e.trailer) for (let j = 0; j < 2; j++) {
        const eMax = Math.max(relax, RELAX_MIN, Math.abs(e.trailer.tires[j]!.vx) * RELAX_PER_SPEED) * Math.tan(SLIP_LIMIT);
        n.trailer.eta[j] = Math.max(-eMax, Math.min(eMax, n.trailer.eta[j]!));
      }
    }
    if (stops.length) {
      for (let pass = 0; pass < 3; pass++) {
        let u = [...n.v, ...n.w, ...n.qd, ...(n.trailer ? n.trailer.w : []), ...(ftw ? [n.tw?.[1] ?? 0] : [])];
        for (const k of stops) {
          const qd = u[6 + k]!;
          if (status[CORNER_IDS[k]!] === 'droop' ? qd >= 0 : qd <= 0) continue;
          const ek = new Array<number>(NU).fill(0); ek[6 + k] = 1;
          const wv = solveLinear(ek.map((_, i) => ek.map((__, j) => Mm[summed(i, j, !!tr) ? i * NM + j : j * NM + i]!)), ek);
          if (!wv || !(Math.abs(wv[6 + k]!) > 1e-12)) { u[6 + k] = 0; continue; }
          const lam = -qd / wv[6 + k]!;
          u = u.map((ui, j) => ui + wv[j]! * lam);
        }
        n.v = [u[0]!, u[1]!, u[2]!]; n.w = [u[3]!, u[4]!, u[5]!]; n.qd = [u[6]!, u[7]!, u[8]!, u[9]!];
        if (n.trailer) n.trailer.w = [u[10]!, u[11]!, u[12]!];
        if (ftw && n.tw) n.tw = [n.tw[0], u[TWI]!];
      }
      e = evaluate(n, drive);
    }
    // Round 18, S7: the frame gives way at a wheel on its bump travel stop whose tire pushes past the rating: the wheel goes
    // up into the body by what brings its tire back to the rating (the tire's rate there), at the rating's force (the work
    // taken, never given back).
    if (giveAt) {
      // (S14: a solid axle's two wheels by the more either needs, each at its own force through the frame.)
      const own = [0, 0, 0, 0];
      for (let k = 0; k < 4; k++) {
        const id = CORNER_IDS[k]!, c = byId[id], F = giveAt[k]!;
        if (c.rigid || !(F > 0) || !(n.q[k]! * 1000 >= c.table.hi - 1e-6)) continue;
        const T = e.tires[id];
        if (!(T.load > F) || !c.tireForceAt) continue;
        const kt = Math.max(1, (c.tireForceAt(T.h0 - 1, T.tilt) - c.tireForceAt(T.h0, T.tilt)) * heatStiff[k]!);
        own[k] = (T.load - F) / kt;
      }
      let gave = false;
      for (let k = 0; k < 4; k++) {
        const c = byId[CORNER_IDS[k]!], dc = c.axle ? Math.max(own[k]!, own[partnerOf[k]!]!) : own[k]!;
        if (!(dc > 0)) continue;
        const F = own[k]! > 0 ? giveAt[k]! : Math.max(0, Math.min(giveAt[k]!, e.tires[CORNER_IDS[k]!].load));
        crush[k] += dc; crushJ[k] += (F * dc) / 1000; gave = true;
      }
      if (gave) e = evaluate(n, drive);
    }
    Object.assign(st, n);
    return e;
  };

  /** Every mass point: (mass, offset from the body origin, velocity), world. */
  const masses = (st: WorldState) => {
    const R = matOf(st.o);
    const out: { m: number; r: V3; v: V3 }[] = [];
    const rCg = mul(R, cgB);
    out.push({ m: sp.mass, r: rCg, v: add3(st.v, crs3(st.w, rCg)) });
    CORNER_IDS.forEach((id, k) => {
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const s = sampleInto(k, id, st.q[k]! * 1000, st.q[kp]! * 1000) as ReturnType<typeof sample> & { dwcX?: { x: number; y: number; z: number } };
      const r = mul(R, pl[id].point(s.wc), 1 / 1000);
      let v = add3(st.v, crs3(st.w, r));
      if (!byId[id].rigid) {
        v = add3(v, scl3(mul(R, pl[id].dir(s.dwc)), st.qd[k]!));
        if (byId[id].axle && s.dwcX) v = add3(v, scl3(mul(R, pl[id].dir(s.dwcX)), st.qd[kp]!));
      }
      out.push({ m: byId[id].unsprungMass, r, v });
    });
    return { out, R };
  };

  /** As masses then Σ m r / Σ m and Σ m v / Σ m (round 14: written out, the same sums in the same order — the driver and
   * the tipping check ask it every step). */
  const comR = v3a(), comT = v3a(), comRm: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  // (Round 17, R12d: the last state's answer kept — the ride's tipping check and the driver ask it of the same state, one
  // after the other — and given again, as new vectors, for the same numbers.)
  const comKey = new Float64Array(21).fill(NaN), comP: V3 = [0, 0, 0], comV: V3 = [0, 0, 0];
  const centerOfMass = (st: WorldState) => {
    let same = true, j = 0;
    for (const a of [st.p, st.o, st.q, st.v, st.w, st.qd]) for (let i = 0; i < a.length; i++, j++) {
      if (!Object.is(comKey[j], a[i])) { same = false; comKey[j] = a[i]!; }
    }
    if (same && j === 21) return { p: [comP[0], comP[1], comP[2]] as V3, v: [comV[0], comV[1], comV[2]] as V3 };
    const out = centerOfMassOf(st);
    comP[0] = out.p[0]; comP[1] = out.p[1]; comP[2] = out.p[2]; comV[0] = out.v[0]; comV[1] = out.v[1]; comV[2] = out.v[2];
    return out;
  };
  const centerOfMassOf = (st: WorldState) => {
    const R = matOfInto(st.o, comRm), w = st.w;
    let m = 0, p0 = 0, p1 = 0, p2 = 0, v0 = 0, v1 = 0, v2 = 0;
    // A point of mass mi at r (from the body origin) moving at st.v + ω × r + e0..2.
    const add = (mi: number, r: V3, e0: number, e1: number, e2: number) => {
      m += mi;
      p0 = p0 + r[0] * mi; p1 = p1 + r[1] * mi; p2 = p2 + r[2] * mi;
      v0 = v0 + e0 * mi; v1 = v1 + e1 * mi; v2 = v2 + e2 * mi;
    };
    let r = mulInto(R, cgB.x, cgB.y, cgB.z, 1, comR);
    add(sp.mass, r, st.v[0] + (w[1] * r[2] - w[2] * r[1]), st.v[1] + (w[2] * r[0] - w[0] * r[2]), st.v[2] + (w[0] * r[1] - w[1] * r[0]));
    for (let k = 0; k < 4; k++) {
      const id = CORNER_IDS[k]!;
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const s = sampleInto(k, id, st.q[k]! * 1000, st.q[kp]! * 1000) as ReturnType<typeof sample> & { dwcX?: { x: number; y: number; z: number } };
      const sd = sideOf[k]!;
      r = mulInto(R, sd * s.wc.x, s.wc.y, s.wc.z + dzOf[k]!, 1 / 1000, comR);
      let e0 = st.v[0] + (w[1] * r[2] - w[2] * r[1]), e1 = st.v[1] + (w[2] * r[0] - w[0] * r[2]), e2 = st.v[2] + (w[0] * r[1] - w[1] * r[0]);
      if (!byId[id].rigid) {
        const T = mulInto(R, sd * s.dwc.x, s.dwc.y, s.dwc.z, 1, comT), qd = st.qd[k]!;
        e0 = e0 + T[0] * qd; e1 = e1 + T[1] * qd; e2 = e2 + T[2] * qd;
        if (byId[id].axle && s.dwcX) {
          const X2 = mulInto(R, sd * s.dwcX.x, s.dwcX.y, s.dwcX.z, 1, comT), qp = st.qd[kp]!;
          e0 = e0 + X2[0] * qp; e1 = e1 + X2[1] * qp; e2 = e2 + X2[2] * qp;
        }
      }
      add(byId[id].unsprungMass, r, e0, e1, e2);
    }
    const im = 1 / m;
    return { p: [st.p[0] + p0 * im, st.p[1] + p1 * im, st.p[2] + p2 * im] as V3, v: [v0 * im, v1 * im, v2 * im] as V3 };
  };

  const angularMomentum = (st: WorldState): V3 => {
    const { out, R } = masses(st);
    const G0 = centerOfMass(st);
    let H: V3 = [0, 0, 0];
    for (const x of out) H = add3(H, scl3(crs3(sub3(add3(st.p, x.r), G0.p), sub3(x.v, G0.v)), x.m));
    const Iw = [0, 1, 2].map((a) => [0, 1, 2].map((b) => R[a]![0]! * inertia[0] * R[b]![0]! + R[a]![1]! * inertia[1] * R[b]![1]! + R[a]![2]! * inertia[2] * R[b]![2]!));
    return add3(H, [dot3(Iw[0] as V3, st.w), dot3(Iw[1] as V3, st.w), dot3(Iw[2] as V3, st.w)]);
  };

  const energy = (st: WorldState) => {
    const { out, R } = masses(st);
    let E = 0;
    for (const x of out) E += 0.5 * x.m * dot3(x.v, x.v) + x.m * G * (st.p[2] + x.r[2]);
    // The body's rotation about its CG.
    const wb = [0, 1, 2].map((a) => R[0]![a]! * st.w[0] + R[1]![a]! * st.w[1] + R[2]![a]! * st.w[2]);
    E += 0.5 * (inertia[0] * wb[0]! ** 2 + inertia[1] * wb[1]! ** 2 + inertia[2] * wb[2]! ** 2);
    // Springs: −∫ of their generalized force along the straight path from zero travel (they are conservative).
    const n = 60;
    for (let j = 0; j < n; j++) {
      const sMid = (j + 0.5) / n;
      const Qi = internal(st.q.map((q) => q * sMid));
      for (let k = 0; k < 4; k++) E -= (Qi[k]! * st.q[k]!) / n;
    }
    // Tires: ∫ of the force over how far each is squashed (from just touching, by its table; on the road's own shape at the
    // height on flat ground that squashes it as deep).
    const e = evaluate({ ...st, v: [0, 0, 0], w: [0, 0, 0], qd: [0, 0, 0, 0] });
    for (const id of CORNER_IDS) {
      const t = e.tires[id];
      const c = byId[id];
      for (let h = t.h0; h < c.tire.profile.radius + 2; h += 0.05) E += c.tireForceAt!(h + 0.025, t.tilt) * 0.05 / 1000;
    }
    // The trailer: its motion, its height, its tires' springs (½ k δ², δ how far each is pressed in).
    if (tr && st.trailer) {
      const Rt = matOf(st.trailer.o), wt = st.trailer.w;
      const rH = mul(R, tr.hitch), rho = mul(Rt, tr.cg);
      const vc = add3(add3(st.v, crs3(st.w, rH)), crs3(wt, rho));
      const wb = [0, 1, 2].map((a) => Rt[0]![a]! * wt[0] + Rt[1]![a]! * wt[1] + Rt[2]![a]! * wt[2]);
      E += 0.5 * tr.m * dot3(vc, vc) + tr.m * G * (st.p[2] + rH[2] + rho[2]) + 0.5 * (tr.inertia[0] * wb[0]! ** 2 + tr.inertia[1] * wb[1]! ** 2 + tr.inertia[2] * wb[2]! ** 2);
      for (const b of tr.wheels) {
        const P = add3(add3(st.p, rH), mul(Rt, b));
        const sf = surfaceAt(map, P[0], P[1], tHints[0]);
        const sq = T_SAG + (sf.z - P[2]) * sf.normal.z;
        if (sq > 0) E += 0.5 * tr.kz * sq * sq;
      }
    }
    return E;
  };

  const attitude = (st: WorldState) => {
    const R = matOf(st.o);
    const fwd = mul(R, { x: 0, y: 0, z: 1 }), left = mul(R, { x: 1, y: 0, z: 0 });
    const heading = Math.atan2(fwd[1], fwd[0]);
    const pitch = Math.asin(Math.max(-1, Math.min(1, fwd[2])));
    // Roll: the left axis's rise out of the level plane through the forward axis (+ = left up, right side down).
    const roll = Math.asin(Math.max(-1, Math.min(1, left[2] / Math.max(Math.cos(pitch), 1e-9))));
    return { heading, pitch, roll };
  };

  const place = (total: number): WorldState => {
    crush.fill(0); crushJ.fill(0); crushOn = giveAt !== null;
    const c = centerAt(map, total);
    const a = surfaceAt(map, c.x, c.y);
    const grade = a.where.grade, heading = c.heading, bank = a.where.bank;
    // World turn of the level car: heading about z, then the grade (nose up) and the bank (+ left lower).
    const ch = Math.cos(heading), sh = Math.sin(heading), cg = Math.cos(grade), sg = Math.sin(grade), cb = Math.cos(bank), sb = Math.sin(bank);
    const Rz = [[ch, -sh, 0], [sh, ch, 0], [0, 0, 1]];
    const Ry = [[cg, 0, -sg], [0, 1, 0], [sg, 0, cg]];
    const Rx = [[1, 0, 0], [0, cb, sb], [0, -sb, cb]];
    // The steady pose in the vehicle frame: Rz(roll)·Rx(pitch) (+ pitch nose down; + roll right side down).
    const cr = Math.cos(steady.pose.roll), sr = Math.sin(steady.pose.roll), cp = Math.cos(steady.pose.pitch), spp = Math.sin(steady.pose.pitch);
    const Rpose = matMul([[cr, -sr, 0], [sr, cr, 0], [0, 0, 1]], [[1, 0, 0], [0, cp, -spp], [0, spp, cp]]);
    const Rroad = matMul(Rz, matMul(Ry, Rx));
    const R = matMul(Rroad, matMul(AXES, Rpose));
    const up = mul(matMul(Rroad, AXES), { x: 0, y: (steady.pose.heave - in0.groundY) / 1000, z: 0 });
    for (let k = 0; k < 4; k++) { hints[k] = c.segment; lastN[k * 3] = a.base.normal.x; lastN[k * 3 + 1] = a.base.normal.y; lastN[k * 3 + 2] = a.base.normal.z; lastT[k] = radOf[k]!; }
    const p0 = add3([c.x, c.y, a.z], up);
    // The trailer straight behind along the road, pitched about the ball until its tires' ground points are on the road (where
    // they carry their static load).
    let trailer: WorldState['trailer'];
    if (tr) {
      tHints[0] = tHints[1] = c.segment;
      const H = add3(p0, mul(R, tr.hitch));
      const base = matMul(Rroad, AXES);
      const turned = (th: number) => matMul(base, [[1, 0, 0], [0, Math.cos(th), -Math.sin(th)], [0, Math.sin(th), Math.cos(th)]]);
      const gap = (th: number) => {
        const P = add3(H, mul(turned(th), { x: 0, y: -tr.hh, z: -tr.Lt }));
        const sf = surfaceAt(map, P[0], P[1], c.segment);
        return (P[2] - sf.z) * sf.normal.z;
      };
      let t0 = 0, t1 = 0.01, g0 = gap(t0), g1 = gap(t1);
      for (let it = 0; it < 12 && Math.abs(g1) > 1e-7 && Math.abs(g1 - g0) > 1e-12; it++) {
        const t2 = t1 - (g1 * (t1 - t0)) / (g1 - g0);
        t0 = t1; g0 = g1; t1 = t2; g1 = gap(t1);
      }
      trailer = { o: quatOf(turned(t1)), w: [0, 0, 0], eta: [0, 0] };
    }
    return {
      ...(trailer ? { trailer } : {}),
      p: p0, o: quatOf(R),
      q: CORNER_IDS.map((id) => steady.corners[id].travel / 1000) as WorldState['q'],
      v: [0, 0, 0], w: [0, 0, 0], qd: [0, 0, 0, 0], eta: [0, 0, 0, 0], xi: [0, 0, 0, 0],
      // (Round 31, R2: twisted as it rests.)
      ...(ftw ? { tw: [steady.pose.twist ?? 0, 0] as [number, number] } : {}),
    };
  };

  const inGrip = { ...in0, tireGrip: in0.tireGrip ?? DEFAULT_MF };
  /**
   * The road frame under the car: the plane through the contacts' ground at their mean normal; its left the body's left
   * laid in it (so the body has no yaw to it), its forward left × up; the body origin's foot on it.
   *
   * Only the tires on the road count (the user's drop test: rolling off a ledge, the fronts' ground was the drop's face
   * below them, and the plane through all four leaned halfway down it under the rears still on the flat). With none on
   * it, in the air, the road under the middle of the car (its wheel centers' mean) is the frame.
   */
  const roadFrame = (st: WorldState, e: WorldEval): RoadFrame => {
    let c: V3 = [0, 0, 0], nn: V3 = [0, 0, 0];
    const on = CORNER_IDS.filter((id) => e.tires[id].load > 0);
    if (on.length) {
      // (A tire on a join where the grade changes — over it or on a crest's edge: its ground point counts, its normal only
      // if all on the road are so: the user's drop test, the fronts over the lip leaned the frame under the rears on the flat.)
      const flat = on.filter((id) => !e.tires[id].edge);
      for (const id of on) c = add3(c, scl3(e.tires[id].plane, 1 / on.length));
      for (const id of flat.length ? flat : on) nn = add3(nn, e.tires[id].normal);
    } else {
      let m: V3 = [0, 0, 0];
      for (const id of CORNER_IDS) m = add3(m, scl3(e.tires[id].wheelCenter, 0.25));
      const sf = surfaceAt(map, m[0], m[1], e.tires.FL.segment);
      c = [m[0], m[1], sf.base.z];
      nn = [sf.base.normal.x, sf.base.normal.y, sf.base.normal.z];
    }
    const up = norm3(nn);
    const bl = mul(matOf(st.o), { x: 1, y: 0, z: 0 });
    const left = norm3(sub3(bl, scl3(up, dot3(bl, up))));
    const fwd = crs3(left, up);
    const h = dot3(sub3(st.p, c), up);
    return { O: sub3(st.p, scl3(up, h)), left, up, fwd, h };
  };
  const memory = () => structuredClone({ hints, lastN, lastT, tHints, crush, crushJ });
  const hold = (offsets: Partial<Record<CornerId, number>>) => { for (const id of CORNER_IDS) held[id] = (offsets[id] ?? 0) / 1000; };
  const recall = (m: unknown) => {
    const x = m as { hints: number[]; lastN: Float64Array; lastT: Float64Array; tHints?: number[] };
    for (let k = 0; k < 4; k++) hints[k] = x.hints[k]!;
    lastN.set(x.lastN); lastT.set(x.lastT);
    if (x.tHints) tHints.splice(0, 2, ...x.tHints);
    const y = m as { crush?: number[]; crushJ?: number[] };
    for (let k = 0; k < 4; k++) { crush[k] = y.crush?.[k] ?? 0; crushJ[k] = y.crushJ?.[k] ?? 0; }
    crushOn = giveAt !== null || crush.some((d) => d !== 0);
  };
  const setFrameGive = (at: Partial<Record<CornerId, number>> | null) => {
    giveAt = at ? CORNER_IDS.map((id) => at[id] ?? 0) : null;
    crushOn = giveAt !== null || crush.some((d) => d !== 0);
  };
  const setTireHeat = (grip: Partial<Record<CornerId, number>> | null, stiff: Partial<Record<CornerId, number>> | null) => {
    for (let k = 0; k < 4; k++) { heatGrip[k] = grip?.[CORNER_IDS[k]!] ?? 1; heatStiff[k] = stiff?.[CORNER_IDS[k]!] ?? 1; }
  };
  const frameGave = () => Object.fromEntries(CORNER_IDS.map((id, k) => [id, { mm: crush[k]!, J: crushJ[k]! }])) as Record<CornerId, { mm: number; J: number }>;
  const result = (st: WorldState, e: WorldEval, o: { notes?: string[]; unmet?: VehicleResult['unmet'] } = {}): VehicleResult => {
    const R = matOf(st.o);
    const { O, left, up, fwd, h } = roadFrame(st, e);
    const bl = mul(R, { x: 1, y: 0, z: 0 });
    const vec = (a: V3) => ({ x: dot3(a, left), y: dot3(a, up), z: dot3(a, fwd) });
    const pt = (a: V3) => { const d = vec(sub3(a, O)); return { x: d.x * 1000, y: d.y * 1000 + in0.groundY, z: d.z * 1000 }; };
    // Pose: R to the frame = Rz(roll)·Rx(pitch) (vehicle.ts poseFns).
    const c0 = vec(bl), c2 = vec(mul(R, { x: 0, y: 0, z: 1 }));
    const roll = Math.atan2(c0.y, c0.x);
    const pitch = Math.atan2(Math.sin(roll) * c2.x - Math.cos(roll) * c2.y, c2.z);
    const pose = { heave: h * 1000 + in0.groundY, roll, pitch, ...(ftw ? { twist: st.tw?.[0] ?? 0 } : {}) };
    const corners = {} as Record<CornerId, CornerResult>;
    CORNER_IDS.forEach((id, k) => {
      const cc = byId[id], t = e.tires[id];
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const q = st.q[k]! * 1000, qp = st.q[kp]! * 1000;
      const axis = vec(t.axis), contact = pt(t.contact), L = e.spring[id].length;
      corners[id] = {
        id, travel: q, status: cc.rigid ? 'ok' : q <= cc.table.lo + 1e-6 ? 'droop-limit' : q >= cc.table.hi - 1e-6 ? 'bump-limit' : 'ok',
        tireLoad: t.load, lateralForce: t.fy, longitudinalForce: t.driveAsk + t.brakeAsk, brakeForce: t.brakeAsk, driveForce: t.driveAsk,
        springForce: e.spring[id].force, sharedForce: cc.rigid ? 0 : sharedForce(cc, shared[id].partner, axleNow[id], q, qp),
        contact, wheelCenter: pt(t.wheelCenter), inclination: -Math.asin(Math.max(-1, Math.min(1, axis.y))), axisWorld: axis,
        springLength: L, onBumpStop: !!springNow[id] && cc.spring.bumpStopLength !== undefined && Number.isFinite(L) && L < cc.spring.bumpStopLength, groundY: contact.y,
      };
    });
    const out: VehicleResult = {
      pose, corners, converged: true, iterations: 0, residual: [0, 0, 0], sprungMass: sp.mass, sprungCg: sp.cg,
      notes: o.notes ?? [], unmet: o.unmet ?? { accel: false, brake: false },
      ...(e.aero ? { aero: { drag: e.aero.drag, liftF: e.aero.liftF, liftR: e.aero.liftR, ...(e.aero.outside ? { outside: e.aero.outside } : {}) } } : {}),
      // Towing: the ball and the trailer's force on the car (as the steady solve has it: in the frame, N).
      ...(e.trailer ? { hitch: { point: pt(e.trailer.hitch), force: vec(e.trailer.force) } } : {}),
    };
    // Grip: each tire's peaks at its load and camber toward its force, its use of them; a tire past its peak slip angle
    // slides (its force can't pass the peak, so the force alone wouldn't show it).
    const latTotal = CORNER_IDS.reduce((a, id) => a + corners[id].lateralForce, 0);
    const caps = capacities(inGrip, corners, Math.sign(latTotal));
    const front = Math.abs(latTotal) > 1e-6 ? (corners.FL.lateralForce + corners.FR.lateralForce) / latTotal : 0.5;
    out.grip = gripSummary(inGrip, out, caps, front, latTotal);
    const use = Object.fromEntries(CORNER_IDS.map((id) => {
      const t = e.tires[id];
      if (!(t.load > 25) || !t.slip) return [id, 0];
      const pk = mfPeakSlips(grip[id], { fz: t.load, gamma: Math.sign(t.slip) * t.gamma, pressure: pressure[id] }).alpha;
      return [id, pk > 1e-6 ? Math.abs(t.slip) / pk : 0];
    })) as Record<CornerId, number>;
    const fx = Object.fromEntries(CORNER_IDS.map((id) => [id, corners[id].longitudinalForce])) as Record<CornerId, number>;
    const fy = Object.fromEntries(CORNER_IDS.map((id) => [id, corners[id].lateralForce])) as Record<CornerId, number>;
    handlingGrip(out.grip, fx, fy, caps, use);
    return out;
  };

  const trailerInfo = tr ? { mass: tr.m, brakeShare: tr.beta, hitchToAxle: tr.Lt, size: { length: tr.Lt, hitchHeight: tr.hh, track: -2 * tr.wheels[1]!.x, cgUp: tr.cg.y } } : null;
  const trailerAt = (st: WorldState) => (tr && st.trailer ? { hitch: add3(st.p, mul(matOf(st.o), tr.hitch)), o: [...st.trailer.o] as Quat } : null);
  return { corners, sprung: { mass: sp.mass, cg: sp.cg, inertia }, totalMass, staticLoad, steady, place, evaluate, step, centerOfMass, energy, angularMomentum, attitude, result, roadFrame, memory, recall, hold, setBroken, setFrameGive, frameGave, setTireHeat, lost, footprint: Object.fromEntries(CORNER_IDS.map((id) => [id, { length: 2 * foot[id].half, radius: foot[id].reach }])) as Record<CornerId, { length: number; radius: number }>, trailer: trailerInfo, trailerAt };
}
