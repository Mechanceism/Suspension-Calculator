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
import { mfLateral, mfPeaks, mfPeakSlips, DEFAULT_MF, type TireGrip } from '../tire/magicFormula';
import { aeroForces, aeroLoads, loadsSummary } from '../vehicle/aero';
import { shaftMoment, coupleForce, type AxleShaft } from '../vehicle/torqueReaction';
import { handlingGrip } from './handling';
import { springForce } from '../suspension/spring';
import { solveLinear } from '../math/linalg';
import { G, type BrokenPart } from './segments';
import { tireTable, rimDamping } from './tireTable';
import { surfaceAt, centerAt, bumpsNear, crestNear, type SurfaceMap, type Footprint } from './surface';
import { roadPatch } from '../tire/geometry';
import { tireForce, solveLoadedHeight } from '../tire/model';
import { hitchPoint } from '../vehicle/towing';
import type { CornerSampleAt } from '../vehicle/cornerTable';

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
  M: number[][];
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
/** Scratch for −[r]× in the mass matrix (its zeros stay zero). */
const X = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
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
const PEAKS = new Map<string, (fz: number, gamma: number) => Peaks>();
/**
 * A tire's longitudinal peak, its sliding share, its cornering stiffness and its side peak by load and camber, tabulated once per tire
 * (the Magic Formula's peak search is ≈ 20 µs a call, 16 calls a step): loads 0 … fzMax in 80 steps, camber ±0.2 rad in
 * 0.025 steps, bilinear between (within 0.5 %); past fzMax (a hard landing) the Magic Formula itself.
 */
export function peaksTable(grip: TireGrip, pressure: number | undefined, fzMax: number): (fz: number, gamma: number) => Peaks {
  const key = JSON.stringify([grip, pressure, Math.round(fzMax)]);
  const hit = PEAKS.get(key);
  if (hit) return hit;
  const nf = 81, ng = 17, g0 = -0.2, dg = 0.025, df = fzMax / (nf - 1);
  const data = new Float64Array(nf * ng * 4);
  for (let i = 0; i < nf; i++) for (let j = 0; j < ng; j++) {
    const pk = mfPeaks(grip, { fz: Math.max(i * df, 1e-3), gamma: g0 + j * dg, pressure });
    data.set([pk.x, pk.slideX, pk.ky, pk.y], (i * ng + j) * 4);
  }
  const fn = (fz: number, gamma: number): Peaks => {
    if (fz > fzMax) { const pk = mfPeaks(grip, { fz, gamma, pressure }); return { x: pk.x, slideX: pk.slideX, ky: pk.ky, y: pk.y }; }
    const fi = Math.max(0, fz / df), fj = Math.min(ng - 1, Math.max(0, (gamma - g0) / dg));
    const i = Math.min(nf - 2, Math.floor(fi)), j = Math.min(ng - 2, Math.floor(fj));
    const a = fi - i, b = fj - j;
    const v = (k: number) => {
      const at = (ii: number, jj: number) => data[(ii * ng + jj) * 4 + k]!;
      return (1 - a) * ((1 - b) * at(i, j) + b * at(i, j + 1)) + a * ((1 - b) * at(i + 1, j) + b * at(i + 1, j + 1));
    };
    return { x: Math.max(0, v(0)), slideX: Math.min(1, Math.max(0, v(1))), ky: Math.max(0, v(2)), y: Math.max(0, v(3)) };
  };
  if (PEAKS.size > 32) PEAKS.delete(PEAKS.keys().next().value!);
  PEAKS.set(key, fn);
  return fn;
}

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
  const hints: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  /** Where each corner's contact was at the last evaluation: the road normal and the distance from the wheel center (m), the guess for the next lookup. */
  const tireRadius = Object.fromEntries(CORNER_IDS.map((id) => [id, byId[id].tire.profile.radius / 1000])) as Record<CornerId, number>;
  const held: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  const lastContact = Object.fromEntries(CORNER_IDS.map((id) => [id, { n: [0, 0, 1] as V3, t: tireRadius[id] }])) as Record<CornerId, { n: V3; t: number }>;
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
  const shaftCols: [number, V3][][] = [[], [], [], []];
  const fzTop = 5 * Math.max(...CORNER_IDS.map((id) => staticLoad[id]), 100);
  const peaks = Object.fromEntries(CORNER_IDS.map((id) => [id, peaksTable(grip[id], pressure[id], fzTop)])) as Record<CornerId, (fz: number, gamma: number) => Peaks>;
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
  const qdv = [0, 0, 0, 0, 0, 0, 0, 0];
  const twCpBuf: V3[] = [[0, 0, 0], [0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const twRbuf: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  const tHints = [0, 0];
  // Round 14, P9: the mass matrix and its solve reuse these (a run allocated ~1.8 GB/s, mostly short-lived arrays in the
  // evaluation: with many runs at once they share the memory, not the cores). The returned M is valid until the next
  // evaluation (only the hard-stop impulses read it, right after).
  // (Round 17, R12d: its rows typed arrays of doubles, cleared each evaluation: the same numbers.)
  const Mbuf: number[][] = Array.from({ length: NU }, () => new Float64Array(NU) as unknown as number[]);
  const Abuf: number[][] = Array.from({ length: NU }, () => new Array<number>(NU + 1).fill(0));
  /** solveLinear(M, Q) (linalg.ts) on the reused buffer: the same operations in the same order, so the same result. */
  const solveM = (M: number[][], b: number[]): number[] | null => {
    const n = NU;
    for (let i = 0; i < n; i++) { const r = Abuf[i]!, m = M[i]!; for (let j = 0; j < n; j++) r[j] = m[j]!; r[n] = b[i]!; }
    const A = Abuf;
    for (let col = 0; col < n; col++) {
      let piv = col;
      for (let r = col + 1; r < n; r++) if (Math.abs(A[r]![col]!) > Math.abs(A[piv]![col]!)) piv = r;
      if (Math.abs(A[piv]![col]!) < 1e-300) return null;
      const t = A[col]!; A[col] = A[piv]!; A[piv] = t;
      const pr = A[col]!;
      for (let r = col + 1; r < n; r++) {
        const row = A[r]!;
        const f = row[col]! / pr[col]!;
        if (f === 0) continue;
        for (let c = col; c <= n; c++) row[c]! -= f * pr[c]!;
      }
    }
    const x = new Array<number>(n).fill(0);
    for (let r = n - 1; r >= 0; r--) {
      const row = A[r]!;
      let s = row[n]!;
      for (let c = r + 1; c < n; c++) s -= row[c]! * x[c]!;
      x[r] = s / row[r]!;
    }
    return x;
  };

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

  // Round 14, the restructure (after P9): the evaluation's corner reads and short-lived vectors go into records kept here,
  // one set per corner (mirrored corners may share a corner table, so never one per table), with the same arithmetic in
  // the same order — the lap times the same to the last digit. Only what the evaluation hands back (the tire records, their
  // contact and wheel-center points, the springs) is still new each time.
  // (Their own class, made with doubles: V8 keeps its fields as numbers, where a plain { x, y, z } shares its shape with
  // every other one in the program and may box each number it is given.)
  const v3o = () => new SlotVec();
  const slots: CornerSampleAt[] = CORNER_IDS.map(() => ({ wc: v3o(), cp: v3o(), axis: v3o(), L: 0, ex: v3o(), dwc: v3o(), dcp: v3o(), dcpm: v3o(), dL: 0, dex: v3o() }));
  const wcA = v3o(), wcO = v3o(), wcB = v3o();
  const sideOf = CORNER_IDS.map((id) => (isLeft(id) ? 1 : -1));
  const cornerOf = CORNER_IDS.map((id) => byId[id]), partnerOf = CORNER_IDS.map((id) => CORNER_IDS.indexOf(PARTNER[id]));
  /** Round 17, R12d: the records a Runge–Kutta stage's evaluation fills (see evaluate). */
  const stageTire = (): WorldTire => ({ load: 0.5, normal: [0, 0, 1], contact: [0, 0, 0], wheelCenter: [0, 0, 0], axis: [1, 0, 0], h0: 0.5, tilt: 0.5, segment: 0, follows: false, fx: 0.5, fy: 0.5, slip: 0.5, vx: 0.5, vy: 0.5, gamma: 0.5, capX: 0.5, capY: 0.5, atLimit: false, driveAsk: 0.5, brakeAsk: 0.5, roll: 0.5, plane: [0, 0, 0], edge: false });
  const stage = {
    tires: Object.fromEntries(CORNER_IDS.map((id) => [id, stageTire()])) as Record<CornerId, WorldTire>,
    spring: Object.fromEntries(CORNER_IDS.map((id) => [id, { force: 0.5, length: 0.5 }])) as Record<CornerId, { force: number; length: number }>,
    rates: { eta: [0.5, 0.5, 0.5, 0.5], xi: [0.5, 0.5, 0.5, 0.5] },
    wc: CORNER_IDS.map((): V3 => [0.5, 0.5, 0.5]),
  };
  const dzOf = CORNER_IDS.map((id) => (isFront(id) ? 0 : -in0.wheelbase));
  const atBuf: ReturnType<typeof sample>[] = new Array(4);
  // (Arrays made with doubles, so their elements are kept as doubles from the start.)
  const v3a = (): V3 => [0.5, 0.5, 0.5];
  const rWcBuf: V3[] = CORNER_IDS.map(v3a), DwcBuf: V3[] = CORNER_IDS.map(v3a), DcpBuf: V3[] = CORNER_IDS.map(v3a);
  const aPathBuf: V3[] = CORNER_IDS.map(v3a);
  // A corner off an axle table: its travel moves its own wheel only, so its columns are fixed (its vectors refilled).
  const colsWcFix = CORNER_IDS.map((id, k): [number, V3][] => (byId[id].rigid ? [] : [[k, DwcBuf[k]!]]));
  const colsCpFix = CORNER_IDS.map((id, k): [number, V3][] => (byId[id].rigid ? [] : [[k, DcpBuf[k]!]]));
  const guessBuf = v3a(), rCpBuf = v3a(), l0Buf = v3a(), f0Buf = v3a(), fwBuf = v3a(), lwBuf = v3a();
  const Rbuf: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]], IwBuf: number[][] = [[0, 0, 0], [0, 0, 0], [0, 0, 0]];
  /** A corner's kinematics into its own record (as `sample`). */
  const sampleInto = (k: number, id: CornerId, qmm: number, qpmm: number) => {
    const c = byId[id];
    if (c.axle) { const s = c.axle.table.at(c.axle.side, qmm, qpmm); return crushOn ? crushed(s, k) : s; }
    const s = c.table.atInto ? c.table.atInto(qmm, slots[k]!) : c.table.at(qmm);
    return crushOn ? crushed(s, k) : s;
  };
  /** As `wcOf`, into out where the table can. */
  const wcInto = (id: CornerId, qmm: number, qpmm: number, out: { x: number; y: number; z: number }) => {
    const c = byId[id];
    if (c.axle) return wcOf(id, qmm, qpmm);
    if (!c.table.wcInto) return wcOf(id, qmm, qpmm);
    const v = c.table.wcInto(qmm, out);
    return crushOn ? crushedWc(v, kOf[id]) : v;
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
  const internal = (q: number[], at?: ReturnType<typeof sample>[]): number[] => {
    const Q = [0, 0, 0, 0];
    CORNER_IDS.forEach((id, k) => {
      const c = byId[id];
      if (c.rigid) return;
      const kp = CORNER_IDS.indexOf(PARTNER[id]);
      const s = (at?.[k] ?? sample(id, q[k]! * 1000, q[kp]! * 1000)) as ReturnType<typeof sample> & { dLX?: number };
      const sn = springNow[id];
      const fs = sn && Number.isFinite(s.L) ? springForce(sn, s.L) : 0;
      Q[k] += (Number.isFinite(s.dL) ? fs * s.dL : 0) + sharedForce(c, shared[id].partner, axleNow[id], q[k]! * 1000, q[kp]! * 1000)
        // Round 17, R11c: links to corners on the other axle.
        + (in0.links?.length ? linkForce(in0.links, id, q[k]! * 1000, (o) => q[CORNER_IDS.indexOf(o)]! * 1000) : 0);
      if (c.axle && Number.isFinite(s.dLX ?? NaN)) Q[kp] += fs * s.dLX!;
    });
    return Q;
  };

  const evaluate = (st: WorldState, drive?: WorldDrive, scratch = false): WorldEval => {
    const R = matOfInto(st.o, Rbuf);
    const M = Mbuf;
    for (let i = 0; i < NU; i++) M[i]!.fill(0);
    const Q = new Array<number>(NU).fill(0);
    const w = st.w;
    /** A point mass m at r (from the body origin, world) moving along the travels by cols (k → ∂p/∂q_k): its mass and velocity terms. */
    const addPoint = (m: number, r: V3, cols: [number, V3][], aPath: V3 = ZERO3) => {
      const rr = dot3(r, r);
      for (let a = 0; a < 3; a++) {
        M[a]![a]! += m;
        for (let b = 0; b < 3; b++) M[3 + a]![3 + b]! += m * ((a === b ? rr : 0) - r[a]! * r[b]!);
      }
      // v–ω: m·(−[r]×); ω–v: its transpose.
      X[0]![1] = r[2]; X[0]![2] = -r[1]; X[1]![0] = -r[2]; X[1]![2] = r[0]; X[2]![0] = r[1]; X[2]![1] = -r[0];
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) { M[a]![3 + b]! += m * X[a]![b]!; M[3 + b]![a]! += m * X[a]![b]!; }
      for (let i = 0; i < cols.length; i++) {
        const k = cols[i]![0], T = cols[i]![1];
        const rT0 = r[1] * T[2] - r[2] * T[1], rT1 = r[2] * T[0] - r[0] * T[2], rT2 = r[0] * T[1] - r[1] * T[0];
        M[0]![6 + k]! += m * T[0]; M[6 + k]![0]! += m * T[0];
        M[3]![6 + k]! += m * rT0; M[6 + k]![3]! += m * rT0;
        M[1]![6 + k]! += m * T[1]; M[6 + k]![1]! += m * T[1];
        M[4]![6 + k]! += m * rT1; M[6 + k]![4]! += m * rT1;
        M[2]![6 + k]! += m * T[2]; M[6 + k]![2]! += m * T[2];
        M[5]![6 + k]! += m * rT2; M[6 + k]![5]! += m * rT2;
        for (let j = 0; j < cols.length; j++) { const l = cols[j]![0], U = cols[j]![1]; M[6 + k]![6 + l]! += m * (T[0] * U[0] + T[1] * U[1] + T[2] * U[2]); }
      }
      // Velocity terms: a = ω×(ω×r) + 2 ω×(Σ T q̇) + the curve of the point's own path (Σ ∂²p/∂q_k∂q_l q̇_k q̇_l).
      // (P9: written out, the same sums in the same order as add3 / scl3 / crs3.)
      let v0 = 0, v1 = 0, v2 = 0;
      for (let j = 0; j < cols.length; j++) { const T = cols[j]![1], qd = qdv[cols[j]![0]]!; v0 = v0 + T[0] * qd; v1 = v1 + T[1] * qd; v2 = v2 + T[2] * qd; }
      const c0 = w[1] * r[2] - w[2] * r[1], c1 = w[2] * r[0] - w[0] * r[2], c2 = w[0] * r[1] - w[1] * r[0];
      const u0 = w[1] * v2 - w[2] * v1, u1 = w[2] * v0 - w[0] * v2, u2 = w[0] * v1 - w[1] * v0;
      const a0 = (w[1] * c2 - w[2] * c1 + u0 * 2) + aPath[0], a1 = (w[2] * c0 - w[0] * c2 + u1 * 2) + aPath[1], a2 = (w[0] * c1 - w[1] * c0 + u2 * 2) + aPath[2];
      forceXYZ(a0 * -m, a1 * -m, a2 * -m, r, cols);
    };
    /** A force F (world, N) at r (from the body origin) on a point moving along the travels by cols. */
    const forceXYZ = (F0: number, F1: number, F2: number, r: V3, cols: [number, V3][]) => {
      Q[0] += F0; Q[1] += F1; Q[2] += F2;
      Q[3] += r[1] * F2 - r[2] * F1; Q[4] += r[2] * F0 - r[0] * F2; Q[5] += r[0] * F1 - r[1] * F0;
      for (let j = 0; j < cols.length; j++) { const T = cols[j]![1]; Q[6 + cols[j]![0]] += F0 * T[0] + F1 * T[1] + F2 * T[2]; }
    };
    const force = (F: V3, r: V3, cols: [number, V3][]) => forceXYZ(F[0], F[1], F[2], r, cols);
    // The sprung body: its CG and its inertia about it (world: R I Rᵀ), the gyroscopic term ω×(Iω).
    const rCg = mul(R, cgB);
    addPoint(sp.mass, rCg, []);
    force([0, 0, -sp.mass * G], rCg, []);
    const Iw = IwBuf;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) Iw[a]![b] = R[a]![0]! * inertia[0] * R[b]![0]! + R[a]![1]! * inertia[1] * R[b]![1]! + R[a]![2]! * inertia[2] * R[b]![2]!;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[3 + a]![3 + b]! += Iw[a]![b]!;
    const Iww: V3 = [dot3(Iw[0] as V3, w), dot3(Iw[1] as V3, w), dot3(Iw[2] as V3, w)];
    const gyro = crs3(w, Iww);
    Q[3] -= gyro[0]; Q[4] -= gyro[1]; Q[5] -= gyro[2];
    // (The travel rates, and the twist's, by column.)
    for (let k = 0; k < 4; k++) qdv[k] = st.qd[k]!;
    // Round 31, R2: the twist — the rear half's frame (R·Rz(φ) about the axis), its share of the sprung mass, the spring.
    let twR: number[][] | null = null;
    const twOff: V3 = [0, 0, 0];
    let twU: V3 = ZERO3, twA: V3 = ZERO3, twRate = 0;
    if (ftw) {
      const phi = st.tw?.[0] ?? 0;
      twRate = st.tw?.[1] ?? 0;
      qdv[TWK] = twRate;
      const c = Math.cos(phi), s = Math.sin(phi);
      twR = twRbuf;
      for (let i = 0; i < 3; i++) { twR[i]![0] = R[i]![0]! * c + R[i]![1]! * s; twR[i]![1] = -R[i]![0]! * s + R[i]![1]! * c; twR[i]![2] = R[i]![2]!; }
      for (let i = 0; i < 3; i++) twOff[i] = R[i]![0]! * s * twAy + R[i]![1]! * (1 - c) * twAy;
      twU = [R[0]![2]!, R[1]![2]!, R[2]![2]!];
      twA = [R[0]![1]! * twAy, R[1]![1]! * twAy, R[2]![1]! * twAy];
      const rR = add3(mul(twR, twCgR), twOff), T = crs3(twU, sub3(rR, twA)), rT = crs3(rR, T);
      const IwU: V3 = [dot3(Iw[0] as V3, twU), dot3(Iw[1] as V3, twU), dot3(Iw[2] as V3, twU)];
      for (let a = 0; a < 3; a++) {
        M[a]![TWI]! += twMr * T[a]!; M[TWI]![a]! += twMr * T[a]!;
        const rot = twMr * rT[a]! + halves.rear * IwU[a]!;
        M[3 + a]![TWI]! += rot; M[TWI]![3 + a]! += rot;
      }
      M[TWI]![TWI]! += twMr * dot3(T, T) + halves.rear * dot3(twU, IwU);
      Q[TWI] += -twMr * G * T[2] - twMr * dot3(T, crs3(w, crs3(w, rR))) - ftw.stiffness * phi - twC * twRate;
    }
    // The suspension's own forces along the travels.
    // (Each corner's kinematics read once here, for its springs and below: M3g.)
    const at = atBuf;
    for (let k = 0; k < 4; k++) { const id = CORNER_IDS[k]!; at[k] = sampleInto(k, id, st.q[k]! * 1000, st.q[CORNER_IDS.indexOf(PARTNER[id])]! * 1000); }
    const Qi = internal(st.q, at);
    for (let k = 0; k < 4; k++) Q[6 + k] += Qi[k]!;
    // (Round 17, R12d: a Runge–Kutta stage's evaluation — only its rates read, never handed back — fills records kept
    // here instead of new ones: the tires, the springs, the rates, the wheel centers.)
    const tires = scratch ? stage.tires : ({} as Record<CornerId, WorldTire>);
    const spring = scratch ? stage.spring : ({} as Record<CornerId, { force: number; length: number }>);
    const rates = scratch ? stage.rates : { eta: [0, 0, 0, 0], xi: [0, 0, 0, 0] };
    if (scratch) for (let k = 0; k < 4; k++) { rates.eta[k] = 0; rates.xi[k] = 0; }
    let diss = 0;
    // (Round 17, R12d: a plain loop, the corner and its partner by index.)
    for (let k = 0; k < 4; k++) {
      const id = CORNER_IDS[k]!;
      const c = cornerOf[k]!;
      const kp = partnerOf[k]!;
      const s = at[k]! as ReturnType<typeof sample> & { dwcX?: { x: number; y: number; z: number }; dcpmX?: { x: number; y: number; z: number }; dLX?: number };
      const P = pl[id];
      const sd = sideOf[k]!;
      // (P.point / P.dir then mul, into the corner's own vectors: side × x, z + the axle's offset.)
      // (Round 31, R2: a rear corner on the twisted rear half.)
      const onTw = !!twR && k >= 2, Rk = onTw ? twR! : R;
      const rWc = mulInto(Rk, sd * s.wc.x, s.wc.y, s.wc.z + dzOf[k]!, 1 / 1000, rWcBuf[k]!);
      if (onTw) { rWc[0] += twOff[0]; rWc[1] += twOff[1]; rWc[2] += twOff[2]; }
      const wc = scratch ? stage.wc[k]! : ([0, 0, 0] as V3);
      wc[0] = st.p[0] + rWc[0]; wc[1] = st.p[1] + rWc[1]; wc[2] = st.p[2] + rWc[2];
      const axis = mul(Rk, P.dir(s.axis));
      const rigid = !!c.rigid;
      const Dwc = rigid ? null : mulInto(Rk, sd * s.dwc.x, s.dwc.y, s.dwc.z, 1, DwcBuf[k]!);
      const Dcp = rigid ? null : mulInto(Rk, sd * s.dcpm.x, s.dcpm.y, s.dcpm.z, 1, DcpBuf[k]!);
      const DwcX = !rigid && c.axle && s.dwcX ? mul(Rk, P.dir(s.dwcX)) : null;
      const DcpX = !rigid && c.axle && s.dcpmX ? mul(Rk, P.dir(s.dcpmX)) : null;
      let colsWc: [number, V3][], colsCp: [number, V3][];
      if (!c.axle && !onTw) { colsWc = colsWcFix[k]!; colsCp = colsCpFix[k]!; }
      else {
        colsWc = []; colsCp = [];
        if (Dwc) colsWc.push([k, Dwc]);
        if (DwcX) colsWc.push([kp, DwcX]);
        if (Dcp) colsCp.push([k, Dcp]);
        if (DcpX) colsCp.push([kp, DcpX]);
        // (The twist turns the rear corner's points about the axis: u × (r − A); the contact's filled once it's found.)
        if (onTw) { colsWc.push([TWK, crs3(twU, sub3(rWc, twA))]); colsCp.push([TWK, twCpBuf[k]!]); }
      }
      // The wheel: its mass at its center, its weight. Its path curves: the second difference of the center along the
      // travels' speeds, over δ that moves them 0.5 mm (the tables are smooth in slope).
      let aPath: V3 = ZERO3;
      if (!rigid) {
        const vk = st.qd[k]!, vp = c.axle ? st.qd[kp]! : 0, sp = Math.max(Math.abs(vk), Math.abs(vp));
        if (sp > 1e-6) {
          // The three points kept inside the tables (they hold still past their ends).
          const dt = 5e-4 / sp, dk = dt * vk * 1000, dp = dt * vp * 1000;
          const inside = (q: number, d: number, t: { lo: number; hi: number }) => Math.min(t.hi - Math.abs(d), Math.max(t.lo + Math.abs(d), q));
          const qk = inside(st.q[k]! * 1000, dk, c.table), qp = c.axle ? inside(st.q[kp]! * 1000, dp, byId[PARTNER[id]].table) : 0;
          const a = wcInto(id, qk + dk, qp + dp, wcA), o = wcInto(id, qk, qp, wcO), b = wcInto(id, qk - dk, qp - dp, wcB);
          aPath = mulInto(Rk, sd * (a.x - 2 * o.x + b.x), a.y - 2 * o.y + b.y, a.z - 2 * o.z + b.z, 1 / (1000 * dt * dt), aPathBuf[k]!);
        }
      }
      if (onTw && twRate) aPath = add3(aPath, scl3(crs3(twU, crs3(twU, sub3(rWc, twA))), twRate * twRate));
      addPoint(c.unsprungMass, rWc, colsWc, aPath);
      force([0, 0, -c.unsprungMass * G], rWc, colsWc);
      // Damper along the travel(s).
      if (!rigid) {
        const dL = Number.isFinite(s.dL) ? s.dL : 0, dLX = DwcX && Number.isFinite(s.dLX ?? NaN) ? s.dLX! : 0;
        const Ld = dL * st.qd[k]! + dLX * st.qd[kp]!;
        const fd = c.damper && !noDamper[id] ? damperForce(c.damper, Ld) : 0;
        diss += fd * Ld;
        Q[6 + k] -= dL * fd;
        if (dLX) Q[6 + kp] -= dLX * fd;
        // Round 18, S7: a bump stop that absorbs, while it's pressed: rubber / urethane by hysteresis (a third more force
        // going on than coming off: half its energy given back), hydraulic by a damper over its travel (eased in over its
        // first 5 mm; its rate is the gas spring that pushes it back out).
        const sn = springNow[id];
        if (sn?.bumpStopKind && sn.bumpStopKind !== 'elastic' && sn.bumpStopLength !== undefined && Number.isFinite(s.L) && s.L < sn.bumpStopLength) {
          const x = sn.bumpStopLength - s.L;
          const fb = sn.bumpStopKind === 'rubber'
            ? ((sn.bumpStopRate ?? 0) * x / 3) * Math.tanh(-Ld / HYST_SPEED)
            : (sn.bumpStopDamping ?? 0) * Math.max(0, -Ld) * Math.min(1, x / 5);
          diss -= fb * Ld;
          Q[6 + k] += dL * fb;
          if (dLX) Q[6 + kp] += dLX * fb;
        }
        // Round 17, R11c: a link's damper to the other axle, on the same motion as its spring.
        if (in0.links) for (const l of in0.links) {
          if (!l.damper || (l.a !== id && l.b !== id)) continue;
          const ko = CORNER_IDS.indexOf(l.a === id ? l.b : l.a);
          const sgn = l.mode === 'sum' ? 1 : -1;
          const Ls = -(st.qd[k]! + sgn * st.qd[ko]!) / (l.mode === 'sum' ? 2 : 1), fm = damperForce(l.damper, Ls);
          diss -= fm * st.qd[k]!;
          Q[6 + k] += fm;
        }
        // Round 17, R11b: a monoshock's damping at the wheel, on the average travel's speed (its length shortens in bump).
        const hsk = axleNow[id].heaveSpring;
        if (hsk.kind === 'monoshock' && hsk.damper && !noDamper[id] && !noDamper[PARTNER[id]]) {
          const Ls = -(st.qd[k]! + st.qd[kp]!) / 2, fm = damperForce(hsk.damper, Ls);
          diss -= fm * st.qd[k]!;
          Q[6 + k] += fm;
        }
      }
      const sForce = springNow[id] && Number.isFinite(s.L) ? springForce(springNow[id]!, s.L) : 0;
      if (scratch) { const r = stage.spring[id]; r.force = sForce; r.length = s.L; } else spring[id] = { force: sForce, length: s.L };
      // The road under the wheel: one lookup, where the last evaluation put the contact (the wheel center pushed out along
      // that contact's direction and distance), then the contact on the road's plane there.
      const contactOn = (n: V3, z: number, at: V3) => contactOnAt(wc, axis, n, z, at);
      const last = lastContact[id];
      // (add3(wc, scl3(norm3(add3(scl3(n, −1), scl3(axis, n·axis))), t)) written out.)
      const guess = guessBuf;
      {
        const ln = last.n, dn = ln[0] * axis[0] + ln[1] * axis[1] + ln[2] * axis[2];
        const g0 = ln[0] * -1 + axis[0] * dn, g1 = ln[1] * -1 + axis[1] * dn, g2 = ln[2] * -1 + axis[2] * dn;
        const gl = Math.hypot(g0, g1, g2) || 1;
        guess[0] = wc[0] + (g0 / gl) * last.t; guess[1] = wc[1] + (g1 / gl) * last.t; guess[2] = wc[2] + (g2 / gl) * last.t;
      }
      const sf = surfaceAt(map, guess[0], guess[1], hints[id], foot[id]);
      hints[id] = sf.where.segment;
      // M3c2: the effective plane under the footprint (the road without its rough surface and bumps).
      let n: V3 = [sf.base.normal.x, sf.base.normal.y, sf.base.normal.z];
      let ct = contactOn(n, sf.base.z + held[id], guess);
      // (The road itself under a held block / hole: the ground for the road frame and the ride heights.)
      let onRoad = held[id] !== 0 ? contactOn(n, sf.base.z, guess).cp : ct.cp;
      // Over a crest or a ledge's lip (the road falling away past a join within the tire's reach): the contact on this
      // side's plane can fall across the join, onto the plane's extension — above the road there, in the air. Then the
      // other side's plane if the contact on it is on it, else the join's edge itself: pressing on the tire as a plane
      // square to the line from it to the wheel center would.
      const cr = crestNear(map, sf.where, 2 * tireRadius[id], foot[id].half);
      let edge = !!sf.kink;
      if (cr) {
        const across = (q: V3) => (dot3(sub3(q, cr.at), cr.fwd) > 0) !== (cr.side === 1);
        if (across(ct.cp)) {
          const so = surfaceAt(map, ct.cp[0], ct.cp[1], cr.other);
          const no: V3 = [so.base.normal.x, so.base.normal.y, so.base.normal.z];
          const at: V3 = [ct.cp[0], ct.cp[1], 0];
          const co = contactOn(no, so.base.z + held[id], at);
          if (across(co.cp)) {
            n = no; ct = co;
            onRoad = held[id] !== 0 ? contactOn(no, so.base.z, at).cp : co.cp;
          } else {
            const da = dot3(cr.dir, axis);
            const E = add3(cr.at, scl3(cr.dir, Math.abs(da) > 0.1 ? dot3(sub3(wc, cr.at), axis) / da : 0));
            n = norm3(sub3(wc, E)); ct = contactOn(n, E[2] + held[id], E); edge = true;
            onRoad = held[id] !== 0 ? contactOn(n, E[2], E).cp : ct.cp;
          }
        }
      }
      last.n = n; last.t = Math.min(Math.max(ct.t, 0), 2 * tireRadius[id]);
      let h0 = ct.h * 1000, f0 = c.tireForceAt!(h0, ct.tilt) * heatStiff[k]!, dir = n, cp = ct.cp;
      const follows = !!sf.rough;
      if (sf.rough) {
        // The road's own shape: the slices cut by the road over the plane (its rise along the normal under each point, the
        // ground point found from the located one without a new lookup). The force is the table's on the plane plus what the
        // rise changes (the patch on the road less the same slices on the plane: on flat road exactly the table's).
        const prof = c.tire.profile;
        const dn = norm3(add3(scl3(n, -1), scl3(axis, ct.tilt)));
        const e = crs3(dn, axis);
        const ch = Math.cos(sf.where.heading), sh = Math.sin(sf.where.heading);
        const rise = (s: number, x: number, d: number) => {
          const gx = wc[0] + (s * axis[0] + x * e[0] + d * dn[0]) / 1000 - guess[0], gy = wc[1] + (s * axis[1] + x * e[1] + d * dn[1]) / 1000 - guess[1];
          return bumpsNear(map, sf.where, gx * ch + gy * sh, -gx * sh + gy * ch) * 1000 * n[2];
        };
        const rp = roadPatch(prof, h0, ct.tilt, rise, sf.rough.up * 1000 * n[2] + 2, (sf.rough.fine * 1000) / 6);
        const fr = (pt: typeof rp.patch) => (pt.inContact ? tireForce(c.tire.model, prof, pt).force : 0);
        f0 = rp.patch.inContact ? Math.max(0, f0 + (fr(rp.patch) - fr(rp.flat)) * heatStiff[k]!) : 0;
        if (rp.patch.inContact) {
          // Leaning back from the plane's normal, in the wheel's plane, by the buried outline; at the buried part's center.
          const cosG = Math.sqrt(Math.max(1e-12, 1 - ct.tilt * ct.tilt));
          const inPlane = norm3(add3(scl3(e, -rp.lean), scl3(dn, -1)));
          dir = norm3(add3(scl3(inPlane, cosG), scl3(axis, ct.tilt)));
          cp = add3(wc, add3(scl3(e, rp.x / 1000), scl3(dn, rp.y / 1000)));
          h0 -= rp.patch.penetration - rp.flat.penetration;
        }
      }
      let load = 0;
      if (f0 > 0) {
        // Tire damping on the rate it closes on the road (the road's own rise under a moving wheel included: v·n).
        // (P9: add3 / scl3 / crs3 written out, the same sums in the same order.)
        let x0 = st.v[0] + (w[1] * rWc[2] - w[2] * rWc[1]), x1 = st.v[1] + (w[2] * rWc[0] - w[0] * rWc[2]), x2 = st.v[2] + (w[0] * rWc[1] - w[1] * rWc[0]);
        for (let j = 0; j < colsWc.length; j++) { const T = colsWc[j]![1], qd = qdv[colsWc[j]![0]]!; x0 = x0 + T[0] * qd; x1 = x1 + T[1] * qd; x2 = x2 + T[2] * qd; }
        const cT = ride.tireDamping + rimDamping(c, h0, ct.tilt, staticLoad[id]);
        const close = x0 * dir[0] + x1 * dir[1] + x2 * dir[2];
        load = Math.max(0, f0 - cT * close);
        diss += cT * close * close;
      }
      const rCp = rCpBuf;
      rCp[0] = cp[0] - st.p[0]; rCp[1] = cp[1] - st.p[1]; rCp[2] = cp[2] - st.p[2];
      if (onTw) { const t = crs3(twU, sub3(rCp, twA)), b = twCpBuf[k]!; b[0] = t[0]; b[1] = t[1]; b[2] = t[2]; }
      if (load > 0) forceXYZ(dir[0] * load, dir[1] * load, dir[2] * load, rCp, colsCp);
      // Camber to the road, + top to the left (the steady solve's inclination, signed per side).
      const gamma = -Math.asin(Math.max(-1, Math.min(1, ct.tilt * (isLeft(id) ? 1 : -1))));
      let tire: WorldTire;
      if (scratch) {
        tire = stage.tires[id];
        tire.load = load; tire.normal = dir; tire.contact = cp; tire.wheelCenter = wc; tire.axis = axis; tire.h0 = h0; tire.tilt = ct.tilt; tire.segment = sf.where.segment;
        tire.follows = follows; tire.fx = 0; tire.fy = 0; tire.slip = 0; tire.vx = 0; tire.vy = 0; tire.gamma = gamma; tire.capX = 0; tire.capY = 0; tire.atLimit = false;
        tire.driveAsk = 0; tire.brakeAsk = 0; tire.roll = 0; tire.plane = onRoad; tire.edge = edge;
      } else {
        tire = { load, normal: dir, contact: cp, wheelCenter: wc, axis, h0, tilt: ct.tilt, segment: sf.where.segment, follows, fx: 0, fy: 0, slip: 0, vx: 0, vy: 0, gamma, capX: 0, capY: 0, atLimit: false, driveAsk: 0, brakeAsk: 0, roll: 0, plane: onRoad, edge };
        tires[id] = tire;
      }
      if (drive) {
        // The wheel's heading in the road's plane: its spin axis (to the left) flattened onto the plane, turned by its steer.
        // (scl3 / sub3 / norm3 / crs3 / add3 written out into reused vectors, the same sums.)
        const sg = isLeft(id), aL0 = sg ? axis[0] : axis[0] * -1, aL1 = sg ? axis[1] : axis[1] * -1, aL2 = sg ? axis[2] : axis[2] * -1;
        const an = aL0 * n[0] + aL1 * n[1] + aL2 * n[2];
        const t0 = aL0 - n[0] * an, t1 = aL1 - n[1] * an, t2 = aL2 - n[2] * an;
        const tl = Math.hypot(t0, t1, t2) || 1;
        const l0 = l0Buf; l0[0] = t0 / tl; l0[1] = t1 / tl; l0[2] = t2 / tl;
        const f0 = f0Buf;
        f0[0] = l0[1] * n[2] - l0[2] * n[1]; f0[1] = l0[2] * n[0] - l0[0] * n[2]; f0[2] = l0[0] * n[1] - l0[1] * n[0];
        const d = drive.steer?.[id] ?? 0;
        const cd = Math.cos(d), sdd = Math.sin(d);
        const fw = fwBuf; fw[0] = f0[0] * cd + l0[0] * sdd; fw[1] = f0[1] * cd + l0[1] * sdd; fw[2] = f0[2] * cd + l0[2] * sdd;
        const lw = lwBuf;
        lw[0] = n[1] * fw[2] - n[2] * fw[1]; lw[1] = n[2] * fw[0] - n[0] * fw[2]; lw[2] = n[0] * fw[1] - n[1] * fw[0];
        // The contact's own velocity (the upright's point there), along and across the wheel.
        let y0 = st.v[0] + (w[1] * rCp[2] - w[2] * rCp[1]), y1 = st.v[1] + (w[2] * rCp[0] - w[0] * rCp[2]), y2 = st.v[2] + (w[0] * rCp[1] - w[1] * rCp[0]);
        for (let j = 0; j < colsCp.length; j++) { const T = colsCp[j]![1], qd = qdv[colsCp[j]![0]]!; y0 = y0 + T[0] * qd; y1 = y1 + T[1] * qd; y2 = y2 + T[2] * qd; }
        const vx = y0 * fw[0] + y1 * fw[1] + y2 * fw[2], vy = y0 * lw[0] + y1 * lw[1] + y2 * lw[2], ax = Math.abs(vx);
        const sigma = Math.max(relax, RELAX_MIN, ax * RELAX_PER_SPEED), hold = Math.max(HOLD, ax * RELAX_PER_SPEED);
        const eta = st.eta[k]!, xi = st.xi[k]!;
        tire.vx = vx; tire.vy = vy;
        if (load > 0) {
          // Side deflection: the slip it gives settles over the relaxation length (η̇ = −v_y − |v_x| η / σ: steady,
          // η / σ = −v_y / |v_x|, the slip angle); the brake's stick deflection likewise over its hold (Dahl).
          let de = -vy - (ax * eta) / sigma;
          if (Math.abs(eta) >= sigma * Math.tan(SLIP_LIMIT) && de * eta > 0) de = 0;
          const dx = vx - (ax * xi) / hold;
          rates.eta[k] = de;
          rates.xi[k] = dx;
          const inp = { fz: load, gamma, pressure: pressure[id] };
          const pk = peaks[id](load, gamma), gT = heatGrip[k]!;
          const low = Math.max(0, 1 - ax / LOW_SPEED), mC = staticLoad[id] / G;
          const slip = Math.atan(eta / sigma);
          // At low speed both deflections are damped on their own rates (zero while the tire slides steadily, so a rolling
          // or sliding tire feels none of it): ζ = 0.5 on their stiffness at rest with the corner's static mass.
          const lat = mfLateral(grip[id], slip, inp) * gT + low * 2 * ZETA * Math.sqrt((Math.max(pk.ky, 0) / sigma) * mC) * de;
          const B = lost.brake[id] ? 0 : Math.max(0, drive.brake?.[id] ?? 0), D = lost.drive[id] ? 0 : drive.drive?.[id] ?? 0;
          const brakeF = B > 0 ? (-B * xi) / hold - low * 2 * ZETA * Math.sqrt((B / hold) * mC) * dx : 0;
          const want = D + brakeF;
          const capX = Math.max(pk.x, 0) * gT;
          // Friction ellipse (the handling model's rules): within the grip the side force keeps √(1 − (F_x / peak)²) of
          // itself; past it the forward force is held at the peak (ABS, traction) and 20 % of the side grip is left, a
          // locked wheel (no ABS) braking while it rolls slides at the sliding share and has no side grip.
          let scale = 1, side = 1, atLimit = false;
          if (!(capX > 1e-6)) { scale = 0; side = 0; atLimit = want !== 0; }
          else if (Math.abs(want) > capX) {
            const braking = brakeF !== 0 && Math.sign(want) === Math.sign(brakeF);
            const locked = locks[id] && braking && ax > 0.5;
            scale = ((locked ? pk.slideX : 1) * capX) / Math.abs(want);
            side = locked ? 0 : 0.2;
            atLimit = true;
          } else side = Math.sqrt(1 - (want / capX) ** 2);
          const fy = lat * side;
          // Brake force at the contact (outboard) or the wheel center (on the chassis), drive at the wheel center (chassis
          // differential) or the contact (hub motor): for the travels; the body takes them all at the contact.
          const c2 = byId[id];
          forceXYZ(lw[0] * fy, lw[1] * fy, lw[2] * fy, rCp, colsCp);
          if (brakeF) { const f = brakeF * scale; forceXYZ(fw[0] * f, fw[1] * f, fw[2] * f, rCp, brakeOnChassis(c2.brake) ? colsWc : colsCp); }
          if (D) { const f = D * scale; forceXYZ(fw[0] * f, fw[1] * f, fw[2] * f, rCp, c2.drive === 'hub' ? colsCp : colsWc); }
          if (shafts.length) { shaftDrive[k] = D * scale; shaftRadius[k] = Math.max(0.05, h0 / 1000); shaftCols[k] = colsWc; }
          tire.fx = want * scale; tire.fy = fy; tire.slip = slip; tire.capX = capX; tire.capY = Math.max(pk.y, 0) * gT; tire.atLimit = atLimit; tire.driveAsk = D; tire.brakeAsk = brakeF;
          // Rolling resistance against the rolling (faded through rest), on the upright at the wheel center.
          if (crr > 0) {
            tire.roll = -crr * load * Math.tanh(vx / ROLL_FADE);
            force(scl3(fw, tire.roll), rCp, colsWc);
          }
        } else {
          rates.eta[k] = -AIR_RATE * eta;
          rates.xi[k] = -AIR_RATE * xi;
        }
      }
    }
    // Round 31, R1: each driveshaft's torque turns its solid axle about the car's length, the motor's mounts taking the
    // opposite into the body: a couple along the body's up at the wheel centers, on the travels only (inside the car).
    if (drive && shafts.length) {
      const up = mul(R, { x: 0, y: 1, z: 0 });
      for (const { l, r, shaft, couple, rear } of shafts) {
        const M = shaftMoment(shaft, shaftDrive[l]! * shaftRadius[l]! + shaftDrive[r]! * shaftRadius[r]!);
        // Round 31, R2: between the halves — the motor's half takes −M; a differential on the frame passes +M to its half
        // (on a solid axle the couple below gives it, through the rear corners' twist columns).
        if (ftw) Q[TWI] += M * ((!couple && rear ? 1 : 0) - (shaft.from === 'rear' ? 1 : 0));
        if (!couple) continue;
        const F = coupleForce(M, Math.hypot(...sub3(tires[CORNER_IDS[l]!].wheelCenter, tires[CORNER_IDS[r]!].wheelCenter)));
        if (!F) continue;
        for (const [k, f] of [[l, F], [r, -F]] as const) {
          for (const [col, T] of shaftCols[k]!) Q[6 + col] += f * (up[0] * T[0] + up[1] * T[1] + up[2] * T[2]);
        }
      }
      for (let k = 0; k < 4; k++) { shaftDrive[k] = 0; shaftCols[k] = []; }
    }
    // The air (M3e1): on the body's motion through it (the sprung CG's velocity less the wind, round 18, S6c), the ride
    // heights over the road under each axle (its tires' ground), the sideslip and the roll to the road.
    let aero: WorldEval['aero'] = null;
    if (air && drive) {
      const vCg = air.wind ? sub3(add3(st.v, crs3(w, rCg)), air.wind) : add3(st.v, crs3(w, rCg));
      const speed = Math.hypot(...vCg);
      if (speed > 1e-3) {
        const left = mul(R, { x: 1, y: 0, z: 0 }), up = mul(R, { x: 0, y: 1, z: 0 }), fwd = mul(R, { x: 0, y: 0, z: 1 });
        const ground = (a: CornerId, b: CornerId) => ({ c: scl3(add3(tires[a].plane, tires[b].plane), 0.5), n: norm3(add3(tires[a].normal, tires[b].normal)) });
        const gf = ground('FL', 'FR'), gr = ground('RL', 'RR');
        const rF: V3 = [0, 0, 0], rR = mul(R, { x: 0, y: 0, z: -in0.wheelbase }, 1 / 1000);
        const rh = { front: 1000 * dot3(sub3(st.p, gf.c), gf.n), rear: 1000 * dot3(sub3(add3(st.p, rR), gr.c), gr.n) };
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
            force(inLevel(l.force), mul(R, { x: l.at[0], y: l.at[1], z: l.at[2] }, 1 / 1000), []);
            const Mw = inLevel(l.moment);
            Q[3] += Mw[0]; Q[4] += Mw[1]; Q[5] += Mw[2];
            for (const k of l.outside) outside.add(k);
          }
          aero = { ...loadsSummary(loads, in0.wheelbase), ...(outside.size ? { outside: [...outside] } : {}) };
        } else {
        const f = aeroForces({ model: air.model, rho: air.rho, speed }, rh, rhDesign, { roll, sideslip });
        force(scl3(vCg, -f.drag / speed), mul(R, { x: cgB.x * 1000, y: in0.groundY + air.model.dragHeight, z: cgB.z * 1000 }, 1 / 1000), []);
        force(scl3(up, f.liftF), rF, []);
        force(scl3(up, f.liftR), rR, []);
        if (f.side) force(scl3(left, f.side), mul(R, { x: cgB.x * 1000, y: cgB.y * 1000, z: -(air.model.sideCp ?? 0.6 * in0.wheelbase) }, 1 / 1000), []);
        aero = f;
        }
      }
    }
    // M3f: the trailer. A point of it at ρ from the ball (world) moves at v + ω × r_H + ω_t × ρ (r_H the ball from the body
    // origin): J = [I | −[r_H]× | 0 | −[ρ]×]; its mass adds m JᵀJ, a force F adds JᵀF (F, r_H × F, ρ × F), the velocity
    // terms −m (ω × (ω × r_H) + ω_t × (ω_t × ρ)); its inertia about its CG and ω_t × (I_t ω_t) on its turn.
    let trailer: TrailerEval | null = null;
    let tSum: V3 = [0, 0, 0], rhoCg: V3 = [0, 0, 0], rH: V3 = [0, 0, 0];
    if (tr && st.trailer) {
      const Rt = matOf(st.trailer.o), wt = st.trailer.w;
      rH = mul(R, tr.hitch);
      const H = add3(st.p, rH), vH = add3(st.v, crs3(w, rH));
      const ix = [0, 1, 2, 3, 4, 5, 10, 11, 12];
      const negX = (r: V3) => [[0, r[2], -r[1]], [-r[2], 0, r[0]], [r[1], -r[0], 0]];
      const forceT = (F: V3, rho: V3) => {
        const a = crs3(rH, F), b = crs3(rho, F);
        for (let j = 0; j < 3; j++) { Q[j] += F[j]!; Q[3 + j] += a[j]!; Q[10 + j] += b[j]!; }
      };
      const massT = (m: number, rho: V3) => {
        const XH = negX(rH), XR = negX(rho);
        const J = [0, 1, 2].map((a) => { const row = new Array<number>(13).fill(0); row[a] = 1; for (let b = 0; b < 3; b++) { row[3 + b] = XH[a]![b]!; row[10 + b] = XR[a]![b]!; } return row; });
        for (const i of ix) for (const j of ix) M[i]![j]! += m * (J[0]![i]! * J[0]![j]! + J[1]![i]! * J[1]![j]! + J[2]![i]! * J[2]![j]!);
        forceT(scl3(add3(crs3(w, crs3(w, rH)), crs3(wt, crs3(wt, rho))), -m), rho);
      };
      rhoCg = mul(Rt, tr.cg);
      massT(tr.m, rhoCg);
      forceT([0, 0, -tr.m * G], rhoCg);
      const It = [0, 1, 2].map((a) => [0, 1, 2].map((b) => Rt[a]![0]! * tr.inertia[0] * Rt[b]![0]! + Rt[a]![1]! * tr.inertia[1] * Rt[b]![1]! + Rt[a]![2]! * tr.inertia[2] * Rt[b]![2]!));
      for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) M[10 + a]![10 + b]! += It[a]![b]!;
      const gt = crs3(wt, [dot3(It[0] as V3, wt), dot3(It[1] as V3, wt), dot3(It[2] as V3, wt)]);
      for (let j = 0; j < 3; j++) Q[10 + j] -= gt[j]!;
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
        const n: V3 = [sf.normal.x, sf.normal.y, sf.normal.z];
        const sq = T_SAG + (sf.z - P[2]) * n[2];
        const vP = add3(vH, crs3(wt, rho));
        const close = dot3(vP, n);
        const load = sq > 0 ? Math.max(0, tr.kz * sq - tr.cz * close) : 0;
        if (load > 0) diss += tr.cz * close * close;
        const tire = { load, contact: [P[0], P[1], sf.z] as V3, normal: n, fy: 0, fx: 0, vx: 0 };
        let F = scl3(n, load);
        const eta = st.trailer!.eta[j]!;
        if (drive) {
          const fw = norm3(sub3(fwdT, scl3(n, dot3(fwdT, n)))), lw = crs3(n, fw);
          const vx = dot3(vP, fw), vy = dot3(vP, lw), ax = Math.abs(vx);
          tire.vx = vx;
          if (load > 0) {
            // As the car's tires: the side deflection settles over the relaxation length, its slip the side force's (the old
            // sway model's tire: μ F_z tanh(C α / μ F_z), C = 7 F_z / rad), damped on its rate at low speed; the brakes and the
            // rolling resistance along the wheel within the friction circle.
            const sigma = Math.max(relax, RELAX_MIN, ax * RELAX_PER_SPEED);
            let de = -vy - (ax * eta) / sigma;
            if (Math.abs(eta) >= sigma * Math.tan(SLIP_LIMIT) && de * eta > 0) de = 0;
            etaRate[j] = de;
            const slip = Math.atan(eta / sigma), lim = T_MU * load;
            const low = Math.max(0, 1 - ax / LOW_SPEED);
            let fx = -((drive.trailerBrake ?? 0) / 2 + crr * load) * Math.tanh(vx / ROLL_FADE);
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
      trailer = { hitch: H, hitchV: vH, force: [0, 0, 0], fwd: fwdT, up: mul(Rt, { x: 0, y: 1, z: 0 }), tires, etaRate };
    }
    // A rigid corner (no suspension) has no travel: its row and column drop out.
    CORNER_IDS.forEach((id, k) => {
      if (!byId[id].rigid) return;
      for (let j = 0; j < NU; j++) { M[6 + k]![j] = 0; M[j]![6 + k] = 0; }
      M[6 + k]![6 + k] = 1; Q[6 + k] = 0;
    });
    const acc = solveM(M, Q) ?? new Array<number>(NU).fill(0);
    if (trailer && st.trailer) {
      // The hitch's force on the trailer: what its CG's acceleration needs beyond its weight and its tires; the car takes the opposite.
      const wt = st.trailer.w, wd: V3 = [acc[3]!, acc[4]!, acc[5]!], wtd: V3 = [acc[10]!, acc[11]!, acc[12]!];
      const aH = add3(add3([acc[0]!, acc[1]!, acc[2]!], crs3(wd, rH)), crs3(w, crs3(w, rH)));
      const aCg = add3(add3(aH, crs3(wtd, rhoCg)), crs3(wt, crs3(wt, rhoCg)));
      trailer.force = scl3(sub3(scl3(aCg, tr!.m), add3(tSum, [0, 0, -tr!.m * G])), -1);
    }
    return { acc, M, tires, spring, rates, aero, diss, trailer };
  };

  type Y = number[];
  /** (P9: copied in order without spreading.) */
  const put = (y: Y, at: number, a: ArrayLike<number>) => { for (let j = 0; j < a.length; j++) y[at + j] = a[j]!; return at + a.length; };
  const pack = (st: WorldState): Y => {
    const y: Y = new Array<number>((tr && st.trailer ? 38 : 29) + (ftw ? 2 : 0));
    let i = put(y, 0, st.p); i = put(y, i, st.o); i = put(y, i, st.q); i = put(y, i, st.v); i = put(y, i, st.w); i = put(y, i, st.qd); i = put(y, i, st.eta); i = put(y, i, st.xi);
    if (tr && st.trailer) { i = put(y, i, st.trailer.o); i = put(y, i, st.trailer.w); i = put(y, i, st.trailer.eta); }
    // (Round 31, R2: the twist and its rate last.)
    if (ftw) put(y, i, st.tw ?? [0, 0]);
    return y;
  };
  /** Whether a packed state has the trailer's part (the twist's two last, with a frame twist). */
  const hasTrailer = (y: Y) => y.length - (ftw ? 2 : 0) > 29;
  const unpack = (y: Y): WorldState => ({
    p: [y[0]!, y[1]!, y[2]!], o: [y[3]!, y[4]!, y[5]!, y[6]!], q: [y[7]!, y[8]!, y[9]!, y[10]!],
    v: [y[11]!, y[12]!, y[13]!], w: [y[14]!, y[15]!, y[16]!], qd: [y[17]!, y[18]!, y[19]!, y[20]!],
    eta: [y[21]!, y[22]!, y[23]!, y[24]!], xi: [y[25]!, y[26]!, y[27]!, y[28]!],
    ...(hasTrailer(y) ? { trailer: { o: [y[29]!, y[30]!, y[31]!, y[32]!], w: [y[33]!, y[34]!, y[35]!], eta: [y[36]!, y[37]!] } } : {}),
    ...(ftw ? { tw: [y[y.length - 2]!, y[y.length - 1]!] as [number, number] } : {}),
  });
  /** ȯ = ½ (0, ω) ⊗ o (ω in the world). */
  const turnRate = ([qw, qx, qy, qz]: Quat, [wx, wy, wz]: V3) =>
    [(-wx * qx - wy * qy - wz * qz) / 2, (wx * qw + wy * qz - wz * qy) / 2, (wy * qw + wz * qx - wx * qz) / 2, (wz * qw + wx * qy - wy * qx) / 2];
  // (Round 14: the RK4 stages' states into one kept record — evaluate keeps nothing of its state.)
  const dTrailer = { o: [0, 0, 0, 0] as Quat, w: [0, 0, 0] as V3, eta: [0, 0] as [number, number] };
  const dState: WorldState = { p: [0, 0, 0], o: [0, 0, 0, 0], q: [0, 0, 0, 0], v: [0, 0, 0], w: [0, 0, 0], qd: [0, 0, 0, 0], eta: [0, 0, 0, 0], xi: [0, 0, 0, 0] };
  /** As unpack, into dState. */
  const unpackStage = (y: Y): WorldState => {
    const st = dState;
    st.p[0] = y[0]!; st.p[1] = y[1]!; st.p[2] = y[2]!;
    for (let j = 0; j < 4; j++) { st.o[j] = y[3 + j]!; st.q[j] = y[7 + j]!; st.qd[j] = y[17 + j]!; st.eta[j] = y[21 + j]!; st.xi[j] = y[25 + j]!; }
    for (let j = 0; j < 3; j++) { st.v[j] = y[11 + j]!; st.w[j] = y[14 + j]!; }
    if (ftw) { const t = (st.tw ??= [0, 0]); t[0] = y[y.length - 2]!; t[1] = y[y.length - 1]!; }
    if (hasTrailer(y)) {
      for (let j = 0; j < 4; j++) dTrailer.o[j] = y[29 + j]!;
      for (let j = 0; j < 3; j++) dTrailer.w[j] = y[33 + j]!;
      dTrailer.eta[0] = y[36]!; dTrailer.eta[1] = y[37]!;
      st.trailer = dTrailer;
    } else delete st.trailer;
    return st;
  };
  const deriv = (y: Y, drive?: WorldDrive): { d: Y; e: WorldEval } => {
    const st = unpackStage(y);
    const e = evaluate(st, drive, true);
    const d: Y = new Array<number>((st.trailer ? 38 : 29) + (ftw ? 2 : 0));
    let i = put(d, 0, st.v); i = put(d, i, turnRate(st.o, st.w)); i = put(d, i, st.qd);
    for (let j = 0; j < 10; j++) d[i++] = e.acc[j]!;
    i = put(d, i, e.rates.eta); i = put(d, i, e.rates.xi);
    if (st.trailer) { i = put(d, i, turnRate(st.trailer.o, st.trailer.w)); for (let j = 10; j < 13; j++) d[i++] = e.acc[j]!; i = put(d, i, e.trailer?.etaRate ?? [0, 0]); }
    if (ftw) { d[i++] = st.tw?.[1] ?? 0; d[i++] = e.acc[TWI]!; }
    return { d, e };
  };

  const step = (st: WorldState, h: number, drive?: WorldDrive): WorldEval => {
    const y = pack(st);
    const ax = (a: Y, b: Y, s: number) => { const o = new Array<number>(a.length); for (let j = 0; j < a.length; j++) o[j] = a[j]! + b[j]! * s; return o; };
    const k1 = deriv(y, drive).d;
    const k2 = deriv(ax(y, k1, h / 2), drive).d;
    const k3 = deriv(ax(y, k2, h / 2), drive).d;
    const k4 = deriv(ax(y, k3, h), drive).d;
    const yn = new Array<number>(y.length);
    for (let j = 0; j < y.length; j++) yn[j] = y[j]! + (h / 6) * (k1[j]! + 2 * k2[j]! + 2 * k3[j]! + k4[j]!);
    const n = unpack(yn);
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
          const wv = solveLinear(e.M.map((r) => Array.from(r)), ek);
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
    for (const id of CORNER_IDS) { hints[id] = c.segment; lastContact[id] = { n: [a.base.normal.x, a.base.normal.y, a.base.normal.z], t: tireRadius[id] }; }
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
  const memory = () => structuredClone({ hints, lastContact, tHints, crush, crushJ });
  const hold = (offsets: Partial<Record<CornerId, number>>) => { for (const id of CORNER_IDS) held[id] = (offsets[id] ?? 0) / 1000; };
  const recall = (m: unknown) => {
    const x = m as { hints: typeof hints; lastContact: typeof lastContact; tHints?: number[] };
    Object.assign(hints, structuredClone(x.hints));
    Object.assign(lastContact, structuredClone(x.lastContact));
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
