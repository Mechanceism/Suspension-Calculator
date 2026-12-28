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
import { call, Kept, keepIn, sentAs } from '../../sim/engine';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { CornerId, VehicleResult } from '../vehicle/vehicle';
import type { TireGrip } from '../tire/magicFormula';
import type { SurfaceMap } from './surface';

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

export interface WorldCar {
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
  memory(): Kept;
  recall(m: Kept): void;
  /**
   * M3e3: the ground held raised under single wheels (mm; a segment's `bumps`: a block or a hole under one wheel for the
   * whole segment, as the old model's ground offsets). Each tire meets its road raised by that much; the road frame and
   * the ride heights keep the road itself (so the result reads it as the corner's ground offset).
   */
  hold(offsets: Partial<Record<CornerId, number>>): void;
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

/** A tire's peaks by load and camber, tabulated as the driving model reads them (past `fzMax` the Magic Formula itself). */
export function peaksTable(grip: TireGrip, pressure: number | undefined, topLoad: number) {
  const make = () => call<{ df: number; fzMax: number; id: number }>('peaksTable', [grip, pressure, topLoad]);
  const { id, ...grid } = make(), t = new Kept(id, () => make().id);
  return { ...grid, at: (fz: number, gamma: number) => call<{ x: number; slideX: number; ky: number; y: number }>('peaksRead', [t, fz, gamma]) };
}

/** An evaluation goes back to the engine as its number (it keeps the car's last 64). */
const evaluation = ({ n, ...e }: WorldEval & { n: number }): WorldEval => Object.defineProperty(e, 'toJSON', { value: () => ({ $e: n }), enumerable: false });

/** The car in motion on a course, kept by the engine. */
export function worldCar(p: VehicleProblem, asm: AssembledVehicle, map: SurfaceMap): WorldCar {
  type Data = Pick<WorldCar, 'sprung' | 'totalMass' | 'staticLoad' | 'steady' | 'footprint' | 'trailer'>;
  const make = () => call<Data & { id: number }>('worldCar', [p, asm, map]);
  const { id, ...data } = make(), k = new Kept(id, () => make().id);
  const ask = <T>(name: string, ...a: unknown[]) => call<T>(name, [k, ...a]);
  return sentAs({
    ...data,
    place: (total) => ask('worldPlace', total),
    evaluate: (st, drive) => evaluation(ask('worldEvaluate', st, drive)),
    step: (st, h, drive) => { const r = ask<{ st: WorldState; e: WorldEval & { n: number } }>('worldStep', st, h, drive); Object.assign(st, r.st); return evaluation(r.e); },
    centerOfMass: (st) => ask('worldCenterOfMass', st),
    energy: (st) => ask('worldEnergy', st),
    angularMomentum: (st) => ask('worldAngularMomentum', st),
    attitude: (st) => ask('worldAttitude', st),
    result: (st, e, o) => ask('worldResult', st, e, o),
    roadFrame: (st, e) => ask('worldRoadFrame', st, e),
    trailerAt: (st) => ask('worldTrailerAt', st),
    memory: () => keepIn('worldMemory', k),
    recall: (m) => ask('worldRecall', m),
    hold: (offsets) => ask('worldHold', offsets),
    setFrameGive: (at) => ask('worldSetFrameGive', at),
    frameGave: () => ask('worldFrameGave'),
    setTireHeat: (grip, stiff) => ask('worldSetTireHeat', grip, stiff),
  } satisfies WorldCar, k);
}
