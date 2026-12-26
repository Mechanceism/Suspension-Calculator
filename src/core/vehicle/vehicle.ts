/**
 * Vehicle-level quasi-static equilibrium (L6, docs/MATH.md § L6).
 *
 * Vehicle frame: X = left (the FL corner's outboard), Y up (0 = frame bottom), Z forward
 * (0 = front axle). Each corner keeps its own local frame (X outboard, Y up, Z forward from its own
 * axle); left corners map X as-is, right corners mirror X, and rear corners shift Z by −wheelbase.
 *
 * Unknowns: chassis heave dz, roll φ (about +Z) and pitch θ (about +X) relative to the design pose.
 * For a given chassis pose each corner settles independently: the travel q where the virtual work
 * of the tire force, its lateral force, the unsprung weight / inertia and the spring balances along
 * the corner's one degree of freedom. Jacking forces through the instant centers come out of this
 * automatically. Then the whole car must balance: vertical force, roll moment and pitch moment.
 * Lateral tire forces are shared in proportion to each tire's vertical load.
 */
import { pedalForceNeeded, biasAt, type BiasCurve } from './brakes';
import { hitchPoint, hitchForce, type TrailerSpec } from './towing';
import { type Vec3, vec3, add, sub, cross } from '../math/vec3';
import { illinois } from '../math/roots';
import { solveLinear } from '../math/linalg';
import { localPatch, type TireProfile } from '../tire/geometry';
import { tireForce, solveLoadedHeight, usesPenetration, type TireForceModel } from '../tire/model';
import { springForce, type SpringSpec } from '../suspension/spring';
import type { CornerSampleAt } from './cornerTable';
import type { AxleTable, AxleSampleAt } from './axleTable';

/** What the vehicle solve needs of a corner's tabulated kinematics (independent corner or one wheel of a solid axle). */
export interface CornerTableLike { readonly lo: number; readonly hi: number; at(q: number): CornerSampleAt; /** Only `at(q).wc`, faster (M3g). */ wcAt?(q: number): CornerSampleAt['wc']; /** As `at(q)` / `wcAt(q)`, into the caller's own record (round 14). */ atInto?(q: number, out: CornerSampleAt): CornerSampleAt; wcInto?(q: number, out: { x: number; y: number; z: number }): CornerSampleAt['wc'] }
import { mfPeaks, mfSlipAngle, mfSlipRatio, type TireGrip } from '../tire/magicFormula';
import { aeroForces, aeroLoads, loadsSummary, type AeroInput, type AeroLoad } from './aero';
import { shaftMoment, shaftTorque, coupleForce, type TorqueReaction } from './torqueReaction';

export type CornerId = 'FL' | 'FR' | 'RL' | 'RR';
export const CORNER_IDS: CornerId[] = ['FL', 'FR', 'RL', 'RR'];
export const isFront = (id: CornerId) => id === 'FL' || id === 'FR';
export const isLeft = (id: CornerId) => id === 'FL' || id === 'RL';

const G = 9.80665;

/**
 * none / outboard (at the wheel) / inboard (on the chassis, one per side) — a brake at each corner — or
 * driveline: before the differential, one transaxle brake for the axle (a riding mower's), shared by the
 * differential as it shares the drive; reacted by the chassis like an inboard brake (round 5).
 */
export type BrakeMount = 'none' | 'outboard' | 'inboard' | 'driveline';
/** The brake torque goes into the chassis (inboard or through the driveline): the braking force acts at the wheel center. */
export const brakeOnChassis = (b: BrakeMount | undefined) => b === 'inboard' || b === 'driveline';
/**
 * Drive for a powered corner. chassis: diff on the chassis, torque through a halfshaft, so the
 * drive force acts at the wheel center. hub: hub motor, torque reacted by the upright, so the force
 * acts at the contact patch. none: not powered.
 */
export type DriveMount = 'none' | 'chassis' | 'hub';

export interface VehicleCorner {
  id: CornerId;
  /** Tabulated kinematics. If an anti-roll bar uses drop links, the table tracks the drop-link mount. */
  table: CornerTableLike;
  /**
   * One wheel of a solid axle: its motion depends on both sides' travel (the table gives the derivatives
   * with respect to the other side too), so the two wheels are always settled together.
   */
  axle?: { table: AxleTable; side: 'L' | 'R' };
  spring: SpringSpec;
  /** kg */
  unsprungMass: number;
  /** Tire geometry, vertical force model and, when this corner's tire differs from the car's, its grip model. */
  tire: { profile: TireProfile; model: TireForceModel; grip?: TireGrip };
  /**
   * Brake mounting. Outboard: the brake torque is reacted by the upright, so the braking force acts
   * at the contact patch. Inboard: reacted by the chassis, so it acts at the wheel center. Driveline: one
   * brake for the axle through its differential (both corners of the axle), reacted by the chassis.
   */
  brake?: BrakeMount;
  drive?: DriveMount;
  /** Anti-lock brakes (default true). Without ABS a tire braked past its grip locks and slides. */
  abs?: boolean;
  /**
   * Round 24, W14: its ABS channel also brakes the other wheel of its axle (select-low): both get the same pressure,
   * held where the one with less grip is at its limit — neither locks, and the axle brakes at twice the lesser grip.
   */
  absLow?: boolean;
  /** Damper at the damper (coaxial with the spring): bump = compression, rebound = extension. */
  damper?: DamperSpec;
  /** No suspension: the corner's travel is held at 0 (only the tire is compliant). */
  rigid?: boolean;
  /** Fast vertical tire force (N) from the wheel-center height above the ground h0 (mm) and tilt (a lookup table). */
  tireForceAt?: (h0: number, tilt: number) => number;
}

export type DiffType = 'open' | 'locked' | 'lsd';

/**
 * Round 24, W4: the front share of the push a center differential lets through, as [least, most]: open, the drive
 * split (as the model always shared it); limited-slip, a torque bias of up to 3.5 either way (as an axle's
 * limited-slip, 3.5 × the lighter); locked, any (each axle as much as its grip takes).
 */
export function driveBand(center: DiffType | undefined, split: number): [number, number] {
  const s = Math.min(1, Math.max(0, split));
  if (center === 'locked') return [0, 1];
  if (center === 'lsd') return [Math.min(s, 1 / 4.5), Math.max(s, 3.5 / 4.5)];
  return [s, s];
}

/**
 * Damper force curve, N·s/m and m/s. Linear: F = c·v. Two-stage (digressive when the high-speed rate is
 * lower): F = c_low·v up to the knee speed, then c_low·v_knee + c_high·(v − v_knee). Bump = compression
 * (the damper shortens), rebound = extension.
 */
export interface DamperSpec {
  bump: number;
  rebound: number;
  bumpHigh?: number;
  reboundHigh?: number;
  bumpKnee?: number;
  reboundKnee?: number;
  /**
   * A measured (dyno) curve per direction: [shaft speed m/s, force N] from 0 out, both growing. When given it
   * replaces the rates: linear between the points, the last segment's slope beyond them.
   */
  curve?: { bump: [number, number][]; rebound: [number, number][] };
}

/** Force (N) on a dyno curve at speed s ≥ 0 (m/s); from (0, 0) through the points, the end slope beyond. */
export function curveForce(pts: [number, number][], s: number): number {
  const p: [number, number][] = [[0, 0], ...pts.filter(([v]) => v > 0)];
  if (p.length < 2) return 0;
  let i = 0;
  while (i < p.length - 2 && s > p[i + 1]![0]) i++;
  const [v0, f0] = p[i]!, [v1, f1] = p[i + 1]!;
  return f0 + ((f1 - f0) * (s - v0)) / ((v1 - v0) || 1);
}

/** Read "shaft speed mm/s, force N" pairs, one per line (or ';'), as a curve (m/s, N); the lines it couldn't read. */
export function parseDamperCurve(text: string): { pts: [number, number][]; bad: string[] } {
  const pts: [number, number][] = [];
  const bad: string[] = [];
  for (const line of text.split(/[\n;]+/).map((l) => l.trim()).filter(Boolean)) {
    const m = /^(-?\d+(?:\.\d+)?)\s*[, \t]\s*(-?\d+(?:\.\d+)?)$/.exec(line);
    if (!m) { bad.push(line); continue; }
    pts.push([Math.abs(Number(m[1])) / 1000, Math.abs(Number(m[2]))]);
  }
  return { pts: pts.sort((a, b) => a[0] - b[0]), bad };
}

/** A clicker between two curves (full soft at t = 0, full firm at 1), blended at every speed either has. */
export function blendCurves(soft: [number, number][], firm: [number, number][], t: number): [number, number][] {
  if (!firm.length || !(t > 0)) return soft;
  if (!soft.length || t >= 1) return firm;
  const speeds = [...new Set([...soft, ...firm].map(([v]) => v))].sort((a, b) => a - b);
  return speeds.map((v) => [v, (1 - t) * curveForce(soft, v) + t * curveForce(firm, v)]);
}

/** Damper force (N) at shaft speed v (m/s, + = extending): the sign of v (it resists the motion). */
export function damperForce(d: DamperSpec, v: number): number {
  const ext = v > 0;
  const cv = d.curve && (ext ? d.curve.rebound : d.curve.bump);
  if (cv && cv.length) return Math.sign(v) * curveForce(cv, Math.abs(v));
  const c = ext ? d.rebound : d.bump;
  const ch = ext ? d.reboundHigh : d.bumpHigh;
  const knee = ext ? d.reboundKnee : d.bumpKnee;
  const s = Math.abs(v);
  const f = ch === undefined || knee === undefined || !(knee > 0) || s <= knee ? c * s : c * knee + ch * (s - knee);
  return Math.sign(v) * f;
}

/** Round 18, S5: the shaft speeds a damper dyno sheet reads (m/s; about 2, 4, 10 and 20 in/s). */
export const DYNO_SPEEDS = [0.05, 0.1, 0.25, 0.5] as const;

/**
 * Round 18, S5: a damper as a dyno sheet reads it — the force at the shock (N, not at the wheel) at each shaft speed,
 * in bump (compressing) and rebound (extending): the values to look for in a shock, or to have one valved to.
 */
export function damperSheet(d: DamperSpec, speeds: readonly number[] = DYNO_SPEEDS): { v: number; bump: number; rebound: number }[] {
  return speeds.map((v) => ({ v, bump: Math.abs(damperForce(d, -v)), rebound: Math.abs(damperForce(d, v)) }));
}

/** Anti-roll bar between the two corners of an axle. */
export type AntiRollBar =
  | { kind: 'none' }
  /** Rate at the wheel, N/mm of left/right travel difference. */
  | { kind: 'wheelRate'; rate: number }
  /**
   * Torsion bar with drop links to a point on each arm (the corner tables track that point).
   * barRate in N·mm per radian of twist; lever = bar arm length (mm). `ends` (round 17, R11a): the bar's geometry, its
   * ends held on the chassis — the bar turns about the car's lateral axis through `pivot` (where the bar runs through
   * its bushing on the chassis) and its arm ends at `tip`, the drop link from there to the mount on the suspension (each
   * in the corner's frame, mirrored on the right): the twist from how far each arm turns as its drop link (of fixed
   * length) follows the mount, exactly, in place of the mount's rise ÷ the lever (which assumes a vertical drop link and a
   * level arm).
   */
  | { kind: 'torsionBar'; barRate: number; lever: number; ends?: BarEnds };

/** Round 17, R11a: a torsion bar's geometry (corner frame, mm): the bar's axis point on the chassis and its arm's tip. */
export interface BarEnds { pivot: Vec3; tip: Vec3 }

/**
 * Round 17, R11a: how far a bar's arm has turned (rad, + = its tip up for an arm reaching forward) to keep its drop link's
 * length L to the mount M (corner frame), and its derivative by M. The arm turns about the lateral (x) axis through the
 * pivot; Newton's method from the design angle 0 (the drop link's length is the design's, so 0 solves the design mount).
 */
export function barArmAngle(e: BarEnds, M0: Vec3, M: Vec3): { angle: number; dM: Vec3 } | null {
  const ry = e.tip.y - e.pivot.y, rz = e.tip.z - e.pivot.z, rx = e.tip.x - e.pivot.x;
  const L2 = (e.tip.x - M0.x) ** 2 + (e.tip.y - M0.y) ** 2 + (e.tip.z - M0.z) ** 2;
  let th = 0;
  for (let i = 0; i < 30; i++) {
    const c = Math.cos(th), s = Math.sin(th);
    const d = vec3(e.pivot.x + rx - M.x, e.pivot.y + ry * c - rz * s - M.y, e.pivot.z + ry * s + rz * c - M.z);
    const g = d.x * d.x + d.y * d.y + d.z * d.z - L2;
    const gth = 2 * (d.y * (-ry * s - rz * c) + d.z * (ry * c - rz * s));
    if (!(Math.abs(gth) > 1e-9)) return null;
    const step = g / gth;
    th -= Math.max(-0.3, Math.min(0.3, step));
    if (Math.abs(step) < 1e-12) {
      // g(θ, M) = 0: dθ/dM = −g_M / g_θ, g_M = −2 d.
      return { angle: th, dM: vec3((2 * d.x) / gth, (2 * d.y) / gth, (2 * d.z) / gth) };
    }
  }
  return null;
}
const dotV = (a: Vec3, b: Vec3) => a.x * b.x + a.y * b.y + a.z * b.z;

/**
 * Heave (third) spring shared by the two corners of an axle: rate at the wheel, N/mm, on the average travel. Round 17,
 * R11b, a **monoshock**: one spring and damper for both wheels (on a rocker both pushrods work, turning freely in roll:
 * no roll stiffness of its own), so the corners' own springs and dampers aren't used (their bump stops are). Its rate at
 * the wheel on the average travel, its force at each wheel at travel 0 (`preload`, N; the car's assembly fits it to
 * the ride height with auto preload) and its damping at the wheel on the average travel's speed.
 */
export type HeaveSpring = { kind: 'none' } | { kind: 'wheelRate'; rate: number }
  | { kind: 'monoshock'; rate: number; preload?: number; damper?: DamperSpec };

export interface AxleShared {
  antiRollBar: AntiRollBar;
  heaveSpring: HeaveSpring;
}

/**
 * Round 17, R11c: a link between two corners on different axles (front and rear on one side, or diagonally across):
 * a spring at the wheel, N/mm, on their travels' `sum` (both up works it: a 2CV's front-to-rear interconnect, stiff in
 * heave and free in pitch) or `difference` (one up and the other down works it: an anti-roll bar's way, here between
 * axles), with a damper on the same motion over time (N·s/m at the wheel). Along one side a sum works heave and roll, a
 * difference pitch and warp; diagonally a sum heave and warp, a difference pitch and roll.
 */
export interface CornerLink { a: CornerId; b: CornerId; mode: 'sum' | 'difference'; rate: number; damper?: DamperSpec }

/** Round 17, R11c: the links' generalized force on a corner's travel at q (mm), the other corners' travels from `travelOf` (N, as the shared parts'). */
export function linkForce(links: readonly CornerLink[] | undefined, id: CornerId, q: number, travelOf: (id: CornerId) => number): number {
  let f = 0;
  if (links) for (const l of links) {
    if (l.a !== id && l.b !== id) continue;
    const qo = travelOf(l.a === id ? l.b : l.a);
    f -= l.mode === 'sum' ? (l.rate * (q + qo)) / 2 : l.rate * (q - qo);
  }
  return f;
}

export interface VehicleInput {
  /** Round 17, R11c: links between corners on different axles. */
  links?: CornerLink[];
  corners: VehicleCorner[];
  /** Total vehicle mass including unsprung masses, kg. */
  totalMass: number;
  /** Total CG at the static design position, vehicle frame (mm). */
  cg: Vec3;
  /** Front axle (Z = 0) to rear axle, mm. */
  wheelbase: number;
  /**
   * Ground height in the vehicle frame at the design position (mm). The hardpoints describe the car
   * at static ride height on level ground, so this includes the static tire compression
   * (see designGroundY).
   */
  groundY: number;
  /** Lateral acceleration, g (+ = toward +X, a left turn). */
  lateralG: number;
  /** Braking deceleration, g (≥ 0). */
  brakingG?: number;
  /** Fraction of the braking force on the front axle (0–1). */
  brakeBias?: number;
  /** Round 24, W9: the bias as the braking force rises (a valve's knee); absent: `brakeBias`. */
  brakeBiasCurve?: BiasCurve;
  /** Forward acceleration, g (≥ 0), driven by the powered corners. */
  accelG?: number;
  /** Fraction of the drive force on the front axle when both axles are powered (0–1). */
  driveSplit?: number;
  /** Shared components per axle. */
  shared?: { front: AxleShared; rear: AxleShared };
  /**
   * Share of gravity normal to the road (cos grade · cos bank, default 1). Grade and bank also add to
   * the longitudinal / lateral accelerations the tires must provide; the caller folds those in.
   */
  gravityScale?: number;
  /** Ground height change under each wheel, mm (+ = bump, − = pothole). */
  groundOffset?: Partial<Record<CornerId, number>>;
  /**
   * Tire grip model (Magic Formula). When given: lateral force within each axle is shared so both tires
   * use the same fraction of their grip (friction ellipse with their braking / drive force), and the
   * result reports grip use, slip angles and slip ratios. Without it, lateral force follows tire load.
   */
  tireGrip?: TireGrip;
  /**
   * Brake hydraulics: the most braking force each axle's brakes make at the most pedal force (N, at the
   * tires) and that pedal force (N). Omit = the brakes are always strong enough.
   */
  brakeLimit?: { front: number; rear: number; maxPedal: number };
  /** Towing a trailer (static: it follows the car's accelerations; forces at the hitch). Omit = none. */
  trailer?: TrailerSpec;
  /** Rolling resistance coefficient (rolling only): the tires' drag, force ÷ load. Omit = none. */
  rollingResistance?: number;
  /**
   * The car's speed (m/s) and yaw rate (rad/s, + = turning left), for a locked axle's wheel slips. Without
   * the yaw rate a steady turn's is used (lateral g · g ÷ speed).
   */
  speed?: number;
  yawRate?: number;
  /** Aerodynamics at the car's speed (drag on the body, lift / downforce at each axle). Omit = none. */
  aero?: AeroInput;
  /** Differential per axle for chassis-driven corners (default open). */
  diff?: { front?: DiffType; rear?: DiffType };
  /** Round 24, W4: the center differential (both axles driven through differentials; absent: by the drive split). */
  centerDiff?: DiffType;
  /** Limited-slip torque bias ratio (default 2.5). */
  lsdBias?: number;
  /**
   * Round 5: driving and braking at once (by driving style — the drift handbrake, the rally driver's left foot, the
   * drag line-lock): on top of what the pedals net to (accelG / brakingG), more drive on the powered wheels, more
   * braking through the pedal (shared by the bias) or on given wheels (a handbrake / line-lock), and the drive cut
   * from given wheels (clutch in). The car's acceleration stays accelG − brakingG: the extra drive and braking
   * cancel or are part of it (`net`, N: what the overlap adds to the tires' push — already in accelG / brakingG).
   */
  overlap?: Overlap;
  /**
   * Brake-based traction control (per car, off by default): on an open-differential axle a wheel spinning past
   * its grip is braked, so the differential sends the drive to the other — the axle gives up to both wheels' grip
   * (by load) instead of twice the lighter one's.
   */
  brakeTC?: boolean;
  /**
   * Round 31, R1: the driveshafts' torque reaction (absent: none). On a solid axle driven through a lengthwise shaft
   * (`on: 'axle'`) the shaft turns the housing about the car's length, the motor's mounts taking the opposite into the
   * frame: a force couple on the axle's wheel centers, inside the car (torqueReaction.ts).
   */
  torqueReaction?: TorqueReaction;
  /** Round 31, R2: the frame twists (absent: rigid). */
  frameTwist?: FrameTwist;
}

export interface Overlap {
  /** More drive on the powered wheels (split as the pedal's), N. */
  drive?: number;
  /** More braking through the pedal (shared by the bias), N. */
  pedalBrake?: number;
  /** Braking on given wheels (a handbrake, a line-lock), N each. */
  brake?: Partial<Record<CornerId, number>>;
  /** Wheels the drive is cut from (clutch in): the others take it. */
  cut?: CornerId[];
}
/** What an overlap adds to the tires' push along the road, N (+ forward). */
export const overlapNet = (o: Overlap | undefined) =>
  o ? (o.drive ?? 0) - (o.pedalBrake ?? 0) - Object.values(o.brake ?? {}).reduce((a, b) => a + (b ?? 0), 0) : 0;

export type SlipState = 'grip' | 'sliding' | 'abs-limit' | 'locked' | 'wheelspin';

export interface CornerGrip {
  /** Peak force the tire can carry in the direction of its force (friction ellipse), N. */
  capacity: number;
  /** Peak lateral force toward the turn (camber thrust included) and peak longitudinal force, N. */
  capY: number;
  capX: number;
  /** √((Fx/capX)² + (Fy/capY)²) (> 1 = more than the tire can do), at most U_MAX. */
  utilization: number;
  /** Slip angle (deg, sign of the lateral force) and slip ratio the tire needs; NaN past its peak. */
  slipAngle: number;
  slipRatio: number;
  /** Inclination toward the turn, deg (+ = top leaning into the turn: camber thrust helps). */
  camberToTurn: number;
  state: SlipState;
  /** Force the tire actually delivers when over its limit (sliding: sliding friction; ABS: peak), N. */
  deliverable: number;
  /** Required − deliverable, N (0 when gripping). */
  shortfall: number;
}

export type LimitKind = 'understeer' | 'oversteer' | 'braking' | 'lock-up' | 'traction';

export interface GripSummary {
  corners: Record<CornerId, CornerGrip>;
  /** Lateral grip use per axle (the axle's share of the cornering force ÷ what its tires can still give). */
  axles: { front: number; rear: number };
  /** Every tire within its grip? */
  passed: boolean;
  /** What limits the car here (empty when passed). */
  limits: { kind: LimitKind; corners: CornerId[]; text: string }[];
  /** Worst tire grip use. */
  maxUtilization: number;
}

/** Corner frame → vehicle frame. */
export const placement = (id: CornerId, wheelbase: number) => {
  const side = isLeft(id) ? 1 : -1;
  const dz = isFront(id) ? 0 : -wheelbase;
  return {
    point: (p: Vec3) => vec3(side * p.x, p.y, p.z + dz),
    dir: (d: Vec3) => vec3(side * d.x, d.y, d.z),
  };
};

export interface ChassisPose {
  heave: number;
  roll: number;
  pitch: number;
  /** Round 31, R2: with a frame twist, the rear half's turn from the front's about the twist axis, rad (+ lifts its left side). */
  twist?: number;
}

/**
 * Round 31, R2: a frame that twists — two halves, front and rear, joined by a torsion spring about the car's centre line
 * at `axisY`; the rear corners on the rear half. Each half carries its share of the sprung mass (by the CG between the
 * axles) and of the roll inertia.
 */
export interface FrameTwist {
  /** Torsional stiffness, N·m/rad (> 0). */
  stiffness: number;
  /** Its damping ratio over time (default 0.05). */
  damping?: number;
  /** The twist axis' height in the vehicle frame, mm (along the centre line, x = 0). */
  axisY: number;
}

/** Round 31, R2: the pose of a corner's half of the frame (the rear half turned by the twist about its axis). */
export function cornerPoseFns(pose: ChassisPose, rear: boolean, axisY = 0) {
  const P = poseFns(pose);
  const t = pose.twist ?? 0;
  if (!rear || !t) return P;
  const c = Math.cos(t), s = Math.sin(t);
  const tw = (p: Vec3) => vec3(p.x * c - (p.y - axisY) * s, axisY + p.x * s + (p.y - axisY) * c, p.z);
  const twd = (d: Vec3) => vec3(d.x * c - d.y * s, d.x * s + d.y * c, d.z);
  return { rot: (d: Vec3) => P.rot(twd(d)), point: (p: Vec3) => P.point(tw(p)) };
}

/** Round 31, R2: the sprung mass split between the halves: the rear's share, and each half's CG (together the sprung CG). */
export function frameHalves(sp: { mass: number; cg: Vec3 }, wheelbase: number) {
  const s = Math.min(0.95, Math.max(0.05, wheelbase > 0 ? -sp.cg.z / wheelbase : 0.5));
  return { rear: s, cgF: vec3(sp.cg.x, sp.cg.y, sp.cg.z + s * wheelbase), cgR: vec3(sp.cg.x, sp.cg.y, sp.cg.z - (1 - s) * wheelbase) };
}

/** Chassis pose: world = Rz(roll)·Rx(pitch)·p + (0, heave, 0). + pitch = nose down. */
export function poseFns(pose: ChassisPose) {
  const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll);
  const cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
  const rot = (p: Vec3): Vec3 => {
    // Rx(pitch) then Rz(roll)
    const y1 = p.y * cp - p.z * sp;
    const z1 = p.y * sp + p.z * cp;
    return vec3(p.x * cr - y1 * sr, p.x * sr + y1 * cr, z1);
  };
  return { rot, point: (p: Vec3) => add(rot(p), vec3(0, pose.heave, 0)) };
}

export type CornerStatus = 'ok' | 'droop-limit' | 'bump-limit';

export interface CornerResult {
  id: CornerId;
  /** Wheel-center travel, mm (+ bump). */
  travel: number;
  status: CornerStatus;
  /** Vertical tire load, N. */
  tireLoad: number;
  /** Lateral tire force, N (world X). */
  lateralForce: number;
  /** Longitudinal tire force, N (world Z; braking is negative, drive positive). */
  longitudinalForce: number;
  /** Braking part (≤ 0) and drive part (≥ 0) of the longitudinal force, N. */
  brakeForce: number;
  driveForce: number;
  /** Spring force, N. */
  springForce: number;
  /** Generalized force from shared components (anti-roll bar + heave spring), N at the wheel. */
  sharedForce: number;
  /** Contact point and wheel center in world coordinates. */
  contact: Vec3;
  wheelCenter: Vec3;
  /** Wheel inclination to the ground, rad, + = top toward the corner's outboard side. */
  inclination: number;
  /** Spin axis in world coordinates (outboard). */
  axisWorld: Vec3;
  /** Spring length, mm, and whether the bump stop is engaged. */
  springLength: number;
  onBumpStop: boolean;
  /** Ground height under this wheel (world Y), mm. */
  groundY: number;
}

export interface VehicleResult {
  pose: ChassisPose;
  corners: Record<CornerId, CornerResult>;
  converged: boolean;
  iterations: number;
  /** Residuals: vertical force (N), roll and pitch moments (N·m). */
  residual: [number, number, number];
  sprungMass: number;
  sprungCg: Vec3;
  /** Things the user should know about the inputs (e.g. acceleration without powered corners). */
  notes: string[];
  /** Grip use and slip per tire (when a grip model is given). */
  grip?: GripSummary;
  /**
   * Velocity changes only come from the tires: acceleration needs powered wheels, braking needs braked
   * wheels. When asked for one without the other, it is left out of the solve and flagged here.
   * brakeCapacity: the brakes (hydraulics) can't make the braking asked even at full pedal force.
   */
  unmet: { accel: boolean; brake: boolean; brakeCapacity?: boolean };
  /** Aero forces at the solved pose, N (drag rearward; lift + up, − = downforce). */
  aero?: { drag: number; liftF: number; liftR: number; outside?: string[] };
  /** Brake hydraulics given: the pedal force this braking needs and the most the driver applies, N. */
  brakePedal?: { needed: number; max: number };
  /** Towing: the hitch (vehicle frame, design position, mm) and the trailer's force on the car there, N. */
  hitch?: { point: Vec3; force: Vec3 };
  /** Round 31, R1: the driveshafts' torque and moment per driven axle (N·m), when the car has them. */
  torqueReaction?: { front?: AxleReaction; rear?: AxleReaction };
}

export function sprungProperties(input: VehicleInput) {
  let m = input.totalMass;
  let sum = vec3(input.cg.x * m, input.cg.y * m, input.cg.z * m);
  for (const c of input.corners) {
    const wc = placement(c.id, input.wheelbase).point(c.table.at(0).wc);
    m -= c.unsprungMass;
    sum = sub(sum, vec3(wc.x * c.unsprungMass, wc.y * c.unsprungMass, wc.z * c.unsprungMass));
  }
  return { mass: m, cg: vec3(sum.x / m, sum.y / m, sum.z / m) };
}

export const NO_SHARED: AxleShared = { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } };
const partner = (id: CornerId): CornerId => ({ FL: 'FR', FR: 'FL', RL: 'RR', RR: 'RL' } as const)[id];

/**
 * Generalized force (N, along this corner's travel q) from the axle's shared components, with the
 * partner corner's travel held at `qOther`. Energy-based so left and right get equal and opposite
 * (anti-roll bar) or equal (heave spring) shares.
 */
export function sharedForce(c: VehicleCorner, partnerC: VehicleCorner | undefined, axle: AxleShared, q: number, qOther: number): number {
  let f = 0;
  const arb = axle.antiRollBar;
  if (arb.kind === 'wheelRate') f -= arb.rate * (q - qOther);
  else if (arb.kind === 'torsionBar' && arb.ends && partnerC && c.axle && partnerC.axle && c.axle.table === partnerC.axle.table) {
    // Round 17, R11a: the bar's own geometry on one axle: θ of each arm from its mount's place (both travels move both).
    const t = c.axle.table, me = c.axle.side, it = partnerC.axle.side;
    const a = t.at(me, q, qOther), b = t.at(it, qOther, q);
    const A = barArmAngle(arb.ends, t.at(me, 0, 0).ex, a.ex), B = barArmAngle(arb.ends, t.at(it, 0, 0).ex, b.ex);
    if (A && B) f -= arb.barRate * (A.angle - B.angle) * (dotV(A.dM, a.dex) - dotV(B.dM, b.dexX));
  } else if (arb.kind === 'torsionBar' && arb.ends && partnerC) {
    // Round 17, R11a: E = ½ k (θ_self − θ_other)², so the force on this travel is −k (θ_self − θ_other) dθ_self/dq.
    const a = c.table.at(q), b = partnerC.table.at(qOther);
    const A = barArmAngle(arb.ends, c.table.at(0).ex, a.ex), B = barArmAngle(arb.ends, partnerC.table.at(0).ex, b.ex);
    if (A && B) f -= arb.barRate * (A.angle - B.angle) * dotV(A.dM, a.dex);
  } else if (arb.kind === 'torsionBar' && partnerC && arb.lever > 0 && c.axle && partnerC.axle && c.axle.table === partnerC.axle.table) {
    // One axle (solid axle, twist beam): both mounts move with both travels. U = ½ k θ², θ = (Δy_self − Δy_other) / lever,
    // so the force on this travel is −k θ / lever · (∂y_self/∂q_self − ∂y_other/∂q_self).
    const t = c.axle.table, me = c.axle.side, it = partnerC.axle.side;
    const a = t.at(me, q, qOther), b = t.at(it, qOther, q);
    const a0 = t.at(me, 0, 0), b0 = t.at(it, 0, 0);
    const twist = ((a.ex.y - a0.ex.y) - (b.ex.y - b0.ex.y)) / arb.lever;
    f -= ((arb.barRate * twist) / arb.lever) * (a.dex.y - b.dexX.y);
  } else if (arb.kind === 'torsionBar' && partnerC && arb.lever > 0) {
    // Twist = (drop-link mount height on this side − other side) / lever; torque = barRate · twist.
    const a = c.table.at(q);
    const b = partnerC.table.at(qOther);
    const y0a = c.table.at(0).ex.y;
    const y0b = partnerC.table.at(0).ex.y;
    const twist = ((a.ex.y - y0a) - (b.ex.y - y0b)) / arb.lever;
    f -= ((arb.barRate * twist) / arb.lever) * a.dex.y;
  }
  const hs = axle.heaveSpring;
  if (hs.kind === 'wheelRate') f -= hs.rate * (q + qOther) / 2;
  // Round 17, R11b: the monoshock carries the car (its preload) as well.
  else if (hs.kind === 'monoshock') f -= (hs.preload ?? 0) + hs.rate * (q + qOther) / 2;
  return f;
}

export interface CornerLoads {
  lateral: number;
  /** Braking force (≤ 0) and drive force (≥ 0), N along world Z. */
  brake: number;
  drive: number;
  /** Longitudinal acceleration of the car, m/s² (+ forward). */
  aZ: number;
  /**
   * Round 31, R1: the driveshaft's torque on a solid axle, as a force on this wheel's center along the body's up (N;
   * + on the left wheel, − on the right: a couple). Inside the car: it works on the travels only.
   */
  couple?: number;
}

/**
 * Virtual work along the corner's travel (N) at q, with the partner corner at qOther. Decreasing in q.
 * `tireExtra` adds to the vertical tire force while the tire touches the ground (ride model: tire damping).
 */
export function cornerWork(
  c: VehicleCorner, input: VehicleInput, pose: ChassisPose, f: CornerLoads,
  shared: { partner: VehicleCorner | undefined; axle: AxleShared; link?: (q: number) => number }, q: number, qOther: number, tireExtra = 0,
) {
  const pl = placement(c.id, input.wheelbase);
  // (Round 31, R2: a rear corner on the twisted rear half.)
  const P = cornerPoseFns(pose, !!input.frameTwist && !isFront(c.id), input.frameTwist?.axisY);
  const inboard = brakeOnChassis(c.brake);
  const hub = c.drive === 'hub';
  const s: CornerSampleAt & Partial<Pick<AxleSampleAt, 'dwcX' | 'dcpmX' | 'dLX'>> = c.axle ? c.axle.table.at(c.axle.side, q, qOther) : c.table.at(q);
  const wc = P.point(pl.point(s.wc));
  const axis = P.rot(pl.dir(s.axis));
  // Tire forces work through the material point at the contact (not the lowest-point path).
  const dcp = P.rot(pl.dir(s.dcpm));
  const dwc = P.rot(pl.dir(s.dwc));
  const gY = input.groundY + (input.groundOffset?.[c.id] ?? 0);
  const h0 = wc.y - gY;
  // Tilt toward the corner's own outboard direction (mirrored axis already points outboard).
  let ft: number;
  if (c.tireForceAt) {
    const f0 = c.tireForceAt(h0, axis.y);
    ft = f0 > 0 ? Math.max(0, f0 + tireExtra) : 0;
  } else {
    const patch = localPatch(c.tire.profile, h0, axis.y, usesPenetration(c.tire.model));
    ft = patch.inContact ? Math.max(0, tireForce(c.tire.model, c.tire.profile, patch).force + tireExtra) : 0;
  }
  const fs = Number.isFinite(s.L) ? springForce(c.spring, s.L) : 0;
  const fShared = sharedForce(c, shared.partner, shared.axle, q, qOther) + (shared.link ? shared.link(q) : 0);
  const work = ft * dcp.y + f.lateral * dcp.x
    // Braking force: at the patch (outboard brake) or the wheel center (inboard brake).
    + f.brake * (inboard ? dwc.z : dcp.z)
    // Drive force: at the wheel center (chassis diff, halfshaft) or the patch (hub motor).
    + f.drive * (hub ? dcp.z : dwc.z)
    - c.unsprungMass * G * (input.gravityScale ?? 1) * dwc.y
    - c.unsprungMass * input.lateralG * G * dwc.x
    - c.unsprungMass * f.aZ * dwc.z
    + (Number.isFinite(s.dL) ? fs * s.dL : 0)
    + fShared
    // (Round 31, R1: the shaft's couple on a solid axle, along the body's up at the wheel center.)
    + (f.couple ? f.couple * pl.dir(s.dwc).y : 0);
  // Solid axle: the same forces do work on the other side's travel too (the axle tilts / moves with it).
  let cross = 0;
  if (s.dwcX && s.dcpmX) {
    const dcpX = P.rot(pl.dir(s.dcpmX)), dwcX = P.rot(pl.dir(s.dwcX));
    cross = ft * dcpX.y + f.lateral * dcpX.x + f.brake * (inboard ? dwcX.z : dcpX.z) + f.drive * (hub ? dcpX.z : dwcX.z)
      - c.unsprungMass * G * (input.gravityScale ?? 1) * dwcX.y - c.unsprungMass * input.lateralG * G * dwcX.x - c.unsprungMass * f.aZ * dwcX.z
      + (Number.isFinite(s.dLX ?? NaN) ? fs * s.dLX! : 0)
      + (f.couple ? f.couple * pl.dir(s.dwcX).y : 0);
  }
  return { work, cross, ft, fs, fShared, s, wc, axis, P, pl, gY };
}

export function cornerResult(c: VehicleCorner, input: VehicleInput, f: CornerLoads, q: number, status: CornerStatus, r: ReturnType<typeof cornerWork>): CornerResult {
  const cpWorld = r.P.point(r.pl.point(r.s.cp));
  return {
    id: c.id, travel: q, status, tireLoad: r.ft, lateralForce: f.lateral, longitudinalForce: f.brake + f.drive,
    brakeForce: f.brake, driveForce: f.drive,
    springForce: r.fs, sharedForce: r.fShared,
    contact: vec3(cpWorld.x, r.gY, cpWorld.z), wheelCenter: r.wc,
    // Axis points outboard; its upward component means the top leans inboard (negative camber sense).
    inclination: -Math.asin(Math.max(-1, Math.min(1, r.axis.y))),
    axisWorld: r.axis, groundY: r.gY,
    springLength: r.s.L,
    onBumpStop: c.spring.bumpStopLength !== undefined && Number.isFinite(r.s.L) && r.s.L < c.spring.bumpStopLength,
  };
}

/** 1-D settle of a corner with the partner's travel held fixed (bracketed, so it always converges). */
function settle1(work: (q: number) => number, lo: number, hi: number, guess?: number): { q: number; status: CornerStatus } {
  const wLo = work(lo);
  const wHi = work(hi);
  if (wLo <= 0) return { q: lo, status: 'droop-limit' };
  if (wHi >= 0) return { q: hi, status: 'bump-limit' };
  let a = lo, b = hi, fa = wLo, fb = wHi;
  if (guess !== undefined) {
    // Narrow bracket around the guess first (animation / Newton steps move q only a little).
    const ga = Math.max(lo, guess - 3), gb = Math.min(hi, guess + 3);
    const wa = work(ga), wb = work(gb);
    if (wa > 0 && wb < 0) { a = ga; b = gb; fa = wa; fb = wb; }
  }
  return { q: illinois(work, a, b, fa, fb, 1e-5), status: 'ok' };
}

/**
 * Settle both corners of an axle together when an anti-roll bar or heave spring couples them:
 * 2-unknown Newton on (q_left, q_right), then any corner pushed past its travel limit is held there
 * and the other re-settled.
 */
function settleAxle(
  cs: [VehicleCorner, VehicleCorner], input: VehicleInput, pose: ChassisPose, f: [CornerLoads, CornerLoads],
  axle: AxleShared, guess: [number | undefined, number | undefined], links?: [((q: number) => number) | undefined, ((q: number) => number) | undefined],
): [CornerResult, CornerResult] {
  const [a, b] = cs;
  const la = links?.[0], lb = links?.[1];
  // Both travels' generalized forces at once: each its own wheel's work, plus (solid axle) the other
  // wheel's work on it. One evaluation = two corner evaluations.
  const both = (qa: number, qb: number): [number, number] => {
    const ra = cornerWork(a, input, pose, f[0], { partner: b, axle, link: la }, qa, qb);
    const rb = cornerWork(b, input, pose, f[1], { partner: a, axle, link: lb }, qb, qa);
    return [ra.work + (b.axle ? rb.cross : 0), rb.work + (a.axle ? ra.cross : 0)];
  };
  const wA = (qa: number, qb: number) => both(qa, qb)[0];
  const wB = (qb: number, qa: number) => both(qa, qb)[1];
  let qa = guess[0] ?? 0;
  let qb = guess[1] ?? 0;
  const clampA = (q: number) => Math.min(a.table.hi, Math.max(a.table.lo, q));
  const clampB = (q: number) => Math.min(b.table.hi, Math.max(b.table.lo, q));
  // Remaining generalized force, not counting a corner held at a travel limit that pushes it further.
  const miss = (qa_: number, qb_: number, g: [number, number]) => Math.hypot(
    (qa_ <= a.table.lo + 1e-6 && g[0] < 0) || (qa_ >= a.table.hi - 1e-6 && g[0] > 0) ? 0 : g[0],
    (qb_ <= b.table.lo + 1e-6 && g[1] < 0) || (qb_ >= b.table.hi - 1e-6 && g[1] > 0) ? 0 : g[1]);
  const tol = 1e-6;
  let g = both(qa, qb);
  // Damped Newton: the step is cut back until the miss drops (the work changes slope sharply where a tire
  // leaves the ground, and a full step can jump between the two regimes without settling).
  for (let it = 0; it < 30 && miss(qa, qb, g) > tol; it++) {
    const [ga, gb] = g;
    const h = 1e-3;
    const [pa1, pb1] = both(qa + h, qb), [pa2, pb2] = both(qa, qb + h);
    const j11 = (pa1 - ga) / h;
    const j12 = (pa2 - ga) / h;
    const j21 = (pb1 - gb) / h;
    const j22 = (pb2 - gb) / h;
    const det = j11 * j22 - j12 * j21;
    if (!Number.isFinite(det) || Math.abs(det) < 1e-12) break;
    let da = (-ga * j22 + gb * j12) / det;
    let db = (-gb * j11 + ga * j21) / det;
    const m = Math.max(Math.abs(da), Math.abs(db));
    if (m > 10) { da *= 10 / m; db *= 10 / m; }
    const m0 = miss(qa, qb, g);
    let moved = false;
    for (let k = 0; k < 12; k++, da /= 2, db /= 2) {
      const na = clampA(qa + da), nb = clampB(qb + db);
      const gn = both(na, nb);
      if (miss(na, nb, gn) < m0) { moved = Math.abs(na - qa) > 1e-9 || Math.abs(nb - qb) > 1e-9; qa = na; qb = nb; g = gn; break; }
    }
    if (!moved) break;
  }
  // Fallback when Newton stalls: settle each wheel in turn with the other held (each 1-D settle is bracketed,
  // so it always lands on that wheel's equilibrium), repeated until both agree, then a few Newton-free sweeps.
  for (let sweep = 0; sweep < 60 && miss(qa, qb, g) > tol; sweep++) {
    qa = settle1((q) => wA(q, qb), a.table.lo, a.table.hi, qa).q;
    qb = settle1((q) => wB(q, qa), b.table.lo, b.table.hi, qb).q;
    g = both(qa, qb);
  }
  // Limits: if either corner is pinned, hold it and settle the other on its own.
  let sa: CornerStatus = 'ok';
  let sb: CornerStatus = 'ok';
  const pinned = (q: number, c: VehicleCorner, w: number) =>
    (q <= c.table.lo + 1e-6 && w < 0) ? 'droop-limit' : (q >= c.table.hi - 1e-6 && w > 0) ? 'bump-limit' : 'ok';
  sa = pinned(qa, a, wA(qa, qb));
  sb = pinned(qb, b, wB(qb, qa));
  if (sa !== 'ok' && sb === 'ok') ({ q: qb, status: sb } = settle1((q) => wB(q, qa), b.table.lo, b.table.hi, qb));
  else if (sb !== 'ok' && sa === 'ok') ({ q: qa, status: sa } = settle1((q) => wA(q, qb), a.table.lo, a.table.hi, qa));
  const ra = cornerWork(a, input, pose, f[0], { partner: b, axle, link: la }, qa, qb);
  const rb = cornerWork(b, input, pose, f[1], { partner: a, axle, link: lb }, qb, qa);
  return [cornerResult(a, input, f[0], qa, sa, ra), cornerResult(b, input, f[1], qb, sb, rb)];
}

/** Moments about the vehicle origin: [roll about Z, pitch about X]. */
function momentOf(r: Vec3, f: Vec3): [number, number] {
  const m = cross(r, f);
  return [m.z, m.x];
}

export interface VehicleSolveOptions {
  guess?: ChassisPose;
  cornerGuess?: Partial<Record<CornerId, number>>;
  maxIterations?: number;
  /** Internal (`levelHeave`): find only the heave that carries the car, roll and pitch held at the guess's, by bisection. */
  heaveOnly?: boolean;
}

/**
 * Within an axle, the braking split (shares of the axle's force, summing to 1) as the wheels and brakes really
 * share it (round 5): with ABS each wheel brakes up to its own grip (by load); without ABS a brake on each wheel
 * gets the same line pressure — the same force — unless the wheels are tied together (a driven axle's locked or
 * limited-slip differential: by load, the limited-slip within its bias); a brake before the differential is
 * shared as the differential shares the drive (open: equal; locked: by load; limited-slip: within its bias).
 * (It was by load in every case, as only ABS does.)
 */
export function brakeSplit(input: VehicleInput, l: CornerId, r: CornerId, loads: Record<CornerId, number>): [number, number] {
  const cl = input.corners.find((c) => c.id === l), cr = input.corners.find((c) => c.id === r);
  const braked = [cl, cr].map((c) => !!c && (c.brake ?? 'outboard') !== 'none');
  if (!braked[0] || !braked[1]) return braked[0] ? [1, 0] : braked[1] ? [0, 1] : [0.5, 0.5];
  const byLoad = (): [number, number] => { const a = Math.max(0, loads[l]), b = Math.max(0, loads[r]); return a + b > 0 ? [a / (a + b), b / (a + b)] : [0.5, 0.5]; };
  // (Round 24, W14: one ABS channel on both wheels — select-low — gives them the same pressure: as without ABS.)
  if (cl!.abs !== false && cr!.abs !== false && !(cl!.absLow && cr!.absLow)) return byLoad();
  const front = isFront(l);
  const driven = [cl, cr].some((c) => (c!.drive ?? 'none') === 'chassis');
  const throughDiff = cl!.brake === 'driveline' || cr!.brake === 'driveline';
  const diff: DiffType = (front ? input.diff?.front : input.diff?.rear) ?? 'open';
  // The wheels are tied together only through a differential that isn't open (on a driven axle or a driveline brake).
  return diffSplit(driven || throughDiff ? diff : 'open', loads[l], loads[r], input.lsdBias ?? 2.5);
}

/** Braking-force shares: front axle gets the bias, split within each axle by brakeSplit among braked corners. */
function brakeShares(input: VehicleInput, loads: Record<CornerId, number>): Record<CornerId, number> {
  const out: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  const braked = (id: CornerId) => (input.corners.find((c) => c.id === id)?.brake ?? 'outboard') !== 'none';
  const axleLoad = (ids: CornerId[]) => ids.filter(braked).reduce((s, id) => s + Math.max(0, loads[id]), 0);
  const front: CornerId[] = ['FL', 'FR'];
  const rear: CornerId[] = ['RL', 'RR'];
  // (Round 24, W9: at this braking's force, when a valve's knee moves the bias with it.)
  let bias = Math.min(1, Math.max(0, biasAt(input.brakeBias ?? 0.6, input.brakeBiasCurve, Math.abs(input.brakingG ?? 0) * input.totalMass * 9.81)));
  if (axleLoad(front) <= 0) bias = 0;
  if (axleLoad(rear) <= 0) bias = axleLoad(front) > 0 ? 1 : bias;
  for (const [ids, share] of [[front, bias], [rear, 1 - bias]] as const) {
    const [a, b] = brakeSplit(input, ids[0], ids[1], loads);
    out[ids[0]] = share * a; out[ids[1]] = share * b;
  }
  return out;
}

/**
 * Share an axle's lateral force F between its tires so both use the same fraction u of their grip
 * (friction ellipse with their longitudinal forces Fx; `capX` defaults to `cap`, a circle).
 * Returns the lateral forces and u.
 */
export function shareLateral(F: number, fx: number[], cap: number[], capX: number[] = cap): { fy: number[]; u: number } {
  const need = Math.abs(F);
  // Friction ellipse: (Fx/capX)² + (Fy/capY)² = u².
  const lat = (u: number) => cap.map((c, i) => c * Math.sqrt(Math.max(0, u * u - (fx[i]! / Math.max(capX[i]!, 1e-9)) ** 2)));
  // (Round 14: lat(u) summed in order without its array — the bisection asks 60+ times a call, twice a step.)
  const n = cap.length;
  const total = (u: number) => {
    let s = 0;
    for (let i = 0; i < n; i++) s = s + cap[i]! * Math.sqrt(Math.max(0, u * u - (fx[i]! / Math.max(capX[i]!, 1e-9)) ** 2));
    return s;
  };
  if (cap.every((c) => !(c > 0))) return { fy: cap.map(() => F / cap.length), u: Infinity };
  let lo = 0, hi = 1;
  while (total(hi) < need && hi < 1e3) hi *= 2;
  for (let i = 0; i < 60; i++) { const m = (lo + hi) / 2; if (total(m) < need) lo = m; else hi = m; }
  const u = hi;
  const f = lat(u);
  const sum = f.reduce((a, b) => a + b, 0) || 1;
  return { fy: f.map((v) => (Math.sign(F) * v * need) / sum), u };
}

/** Tires' longitudinal slip stiffness per unit load (force per unit slip ÷ load): ≈ 15–25 for car tires. */
export const SLIP_STIFFNESS = 18;

/**
 * A locked axle (no differential) while turning at yaw rate r: both wheels turn at the same speed, but the
 * outside one has farther to go, so it is dragged back and the inside one pushes. Each wheel's slip
 * κ = (ωR − v) / v with v = u ∓ r · (half track) (left wheel at +y); force = C · κ, C = SLIP_STIFFNESS × load;
 * ωR so that the two add up to the drive asked (coasting: 0). A pair of forces against the yaw: the kart's
 * push (why karts lift the inside rear). Each is capped at its tire's grip. Returns [left, right], N.
 */
export function lockedAxleForces(drive: number, u: number, yaw: number, halfTrack: [number, number], loads: [number, number], peaks: [number, number] | null): [number, number] {
  const v = [u - yaw * halfTrack[0], u + yaw * halfTrack[1]].map((x) => Math.max(x, 0.3));
  const C = loads.map((fz) => SLIP_STIFFNESS * Math.max(fz, 0));
  const sumC = C[0]! + C[1]!;
  if (!(sumC > 0)) return [drive / 2, drive / 2];
  // Σ C_i (ωR − v_i) / v_i = drive → ωR.
  const a = C[0]! / v[0]! + C[1]! / v[1]!;
  const wR = (drive + C[0]! + C[1]!) / a;
  const f = [C[0]! * (wR - v[0]!) / v[0]!, C[1]! * (wR - v[1]!) / v[1]!];
  const cap = (x: number, i: number) => { const p = peaks ? peaks[i]! : Infinity; return Math.max(-p, Math.min(p, x)); };
  return [cap(f[0]!, 0), cap(f[1]!, 1)];
}

/** Within-axle drive split for a differential (forces in proportion; sums to 1). */
function diffSplit(diff: DiffType, loadL: number, loadR: number, bias: number): [number, number] {
  if (diff === 'open') return [0.5, 0.5];
  const l = Math.max(loadL, 0), r = Math.max(loadR, 0);
  if (l + r <= 0) return [0.5, 0.5];
  let a = l / (l + r);
  if (diff === 'lsd') {
    // The more-loaded side can take at most `bias` times the other side's torque.
    const lim = bias / (1 + bias);
    a = Math.min(lim, Math.max(1 - lim, a));
  }
  return [a, 1 - a];
}

/** What a load case asks of the tires, independent of the pose (see solveVehicle). */
export interface ForceSetup {
  /** Gravity share normal to the road and the car's weight on it, N. */
  gs: number;
  W: number;
  /** Total lateral (+ left), braking (magnitude) and drive force the tires must give, N; aZ in m/s² (+ forward). */
  latTotal: number;
  brakeTotal: number;
  driveTotal: number;
  aZ: number;
  driveShares: Record<CornerId, number>;
  /** Front share of the cornering force (yaw balance). */
  frontLatShare: number;
  notes: string[];
  unmet: { accel: boolean; brake: boolean; brakeCapacity?: boolean };
  /** Pedal force the braking needs (with brake hydraulics), N. */
  brakePedal?: { needed: number; max: number };
  /** Towing: hitch point (design, vehicle frame) and the trailer's force on the car, N. */
  hitch?: { point: Vec3; force: Vec3 };
}

export function forceSetup(input: VehicleInput): ForceSetup {
  const gs = input.gravityScale ?? 1;
  const W = input.totalMass * G * gs;
  const latTotalCar = input.totalMass * input.lateralG * G;
  const notes: string[] = [];
  // The car's own acceleration (inertia) and what the tires must push: drag adds to the drive needed
  // (or takes from the braking), at the design ride height.
  const kinematicZ = (Math.max(0, input.accelG ?? 0) - Math.max(0, input.brakingG ?? 0)) * G;
  const rh0 = { front: -input.groundY, rear: -input.groundY };
  const drag = input.aero ? aeroForces(input.aero, rh0, rh0).drag : 0;
  // Towing: the trailer's pull / push and side force at the hitch (it follows the car's accelerations).
  const hitch = input.trailer
    ? { point: hitchPoint(input.trailer, input.groundY, input.wheelbase), force: hitchForce(input.trailer, input.lateralG, kinematicZ / G, gs) }
    : undefined;
  // Rolling resistance: the tires' own drag (load × coefficient), pushed against like the air's.
  const rolling = Math.max(0, input.rollingResistance ?? 0) * gs;
  // (Round 5: the pedals' part — what an overlap of drive and braking adds is taken out here and added back below.)
  const tireNet = (input.accelG ?? 0) - (input.brakingG ?? 0) + drag / (input.totalMass * G) + rolling - (hitch ? hitch.force.z / (input.totalMass * G) : 0)
    - overlapNet(input.overlap) / (input.totalMass * G);
  let brakingG = Math.max(0, -tireNet);
  const powered = input.corners.filter((c) => (c.drive ?? 'none') !== 'none');
  const braked = input.corners.filter((c) => (c.brake ?? 'outboard') !== 'none');
  let accelG = Math.max(0, tireNet);
  const unmet: ForceSetup['unmet'] = { accel: false, brake: false };
  if (accelG > 1e-9 && powered.length === 0) {
    notes.push('No powered corners: the car cannot accelerate (mark corners as Powered).');
    accelG = 0;
    unmet.accel = true;
  }
  if (brakingG > 1e-9 && braked.length === 0) {
    notes.push('No brakes: the car cannot slow down.');
    brakingG = 0;
    unmet.brake = true;
  }
  const ov = input.overlap;
  const brakeTotal = input.totalMass * brakingG * G + (braked.length ? Math.max(0, ov?.pedalBrake ?? 0) : 0); // magnitude; acts rearward (−Z) on the tires
  const driveTotal = input.totalMass * accelG * G + (powered.length ? Math.max(0, ov?.drive ?? 0) : 0); // acts forward (+Z) on the powered tires
  // Inertia follows the car's acceleration (what the tires can't deliver is flagged as unmet).
  const aZ = unmet.accel || unmet.brake ? (accelG - brakingG - rolling) * G - drag / input.totalMass : kinematicZ;
  // Drive shares: front/rear by the split (or all to the only powered axle), equal per powered
  // wheel within an axle (open differential).
  const driveShares: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  {
    // (Wheels with the drive cut — a handbrake with the clutch in — take none: the others take it all.)
    const live = powered.filter((c) => !ov?.cut?.includes(c.id));
    const fp = live.filter((c) => isFront(c.id));
    const rp = live.filter((c) => !isFront(c.id));
    // (Round 24, W4: through a center differential that isn't open, steady: by the static loads, within its band.)
    const [blo, bhi] = driveBand(input.centerDiff, input.driveSplit ?? 0.5);
    const staticFront = input.wheelbase > 0 ? Math.min(1, Math.max(0, (input.wheelbase + input.cg.z) / input.wheelbase)) : 0.5;
    const split = fp.length && rp.length ? (bhi - blo > 1e-9 ? Math.min(bhi, Math.max(blo, staticFront)) : blo) : fp.length ? 1 : 0;
    for (const c of fp) driveShares[c.id] = split / fp.length;
    for (const c of rp) driveShares[c.id] = (1 - split) / rp.length;
  }
  // Cornering force: front/rear shares come from the CG position (yaw balance), not from the tires.
  const L = input.wheelbase;
  // The tires give the car's cornering force less what the hitch gives (the trailer pulls it outward).
  const latTotal = latTotalCar - (hitch?.force.x ?? 0);
  // Yaw balance about the front axle: rear tires · (−L) + hitch force · z_hitch = m · a_y · z_cg.
  let frontLatShare = L > 0 ? Math.min(1, Math.max(0, (L + input.cg.z) / L)) : 0.5;
  if (hitch && L > 0 && Math.abs(latTotal) > 1e-9) {
    const rear = (hitch.force.x * hitch.point.z - latTotalCar * input.cg.z) / L;
    frontLatShare = Math.min(1, Math.max(0, 1 - rear / latTotal));
  }
  // Brake hydraulics: the pedal force this braking needs (the bias splits it front / rear).
  let brakePedal: ForceSetup['brakePedal'];
  if (input.brakeLimit && brakeTotal > 0) {
    const bias = Math.min(1, Math.max(0, biasAt(input.brakeBias ?? 0.6, input.brakeBiasCurve, brakeTotal)));
    const L = input.brakeLimit;
    const needed = pedalForceNeeded({ front: brakeTotal * bias, rear: brakeTotal * (1 - bias) }, L, L.maxPedal);
    brakePedal = { needed, max: L.maxPedal };
    if (needed > L.maxPedal * (1 + 1e-6)) {
      unmet.brakeCapacity = true;
      notes.push(`The brakes can't make this braking: it needs ${Number.isFinite(needed) ? needed.toFixed(0) : '∞'} N of pedal force (most ${L.maxPedal.toFixed(0)} N).`);
    }
  }
  return { gs, W, latTotal, brakeTotal, driveTotal, aZ, driveShares, frontLatShare, notes, unmet, ...(brakePedal ? { brakePedal } : {}), ...(hitch ? { hitch } : {}) };
}

/**
 * Lateral, braking and drive force of each tire for the current tire loads: braking by bias then load,
 * drive by split and differential, cornering by yaw balance front / rear and, within an axle, so both
 * tires use the same share of their grip (when their peaks are known) or by load.
 */
export function tireForcesFor(input: VehicleInput, fs: ForceSetup, loads: Record<CornerId, number>, caps: Record<CornerId, TireCaps> | null): Record<CornerId, CornerLoads> {
  const bShares = brakeShares(input, loads);
  const dShares = { ...fs.driveShares };
  const diffOf = (front: boolean): DiffType => (front ? input.diff?.front : input.diff?.rear) ?? 'open';
  const chassisAxle = (l: CornerId, r: CornerId) => [l, r].every((id) => (input.corners.find((c) => c.id === id)?.drive ?? 'none') === 'chassis');
  // A locked axle while turning: forces from the wheels' slips (below), not shares of the drive.
  const lockedDrive: Partial<Record<CornerId, number>> = {};
  for (const [l, r, front] of [['FL', 'FR', true], ['RL', 'RR', false]] as const) {
    if (!chassisAxle(l, r)) continue;
    const axleShare = dShares[l] + dShares[r];
    const u = input.speed ?? 0;
    const yaw = input.yawRate ?? (u > 0.5 ? (input.lateralG * G) / u : 0);
    if (diffOf(front) === 'locked' && u > 0.5 && Math.abs(yaw) > 1e-4) {
      const lc = input.corners.find((c) => c.id === l), rc = input.corners.find((c) => c.id === r);
      if (lc && rc) {
        const ht = (c: VehicleCorner) => Math.abs(c.table.at(0).cp.x) / 1000;
        const f = lockedAxleForces(fs.driveTotal * axleShare, u, yaw, [ht(lc), ht(rc)], [loads[l], loads[r]], caps ? [caps[l].x, caps[r].x] : null);
        lockedDrive[l] = f[0]; lockedDrive[r] = f[1];
        continue;
      }
    }
    // Brake traction control on an open differential: equal drive (as the differential gives it) until the lighter
    // wheel is at its grip; past that it is braked to hold it there and the rest goes to the other, up to its grip.
    if (diffOf(front) === 'open' && input.brakeTC && caps) {
      const D = fs.driveTotal * axleShare, half = D / 2;
      const cl = Math.max(0, caps[l].x), cr = Math.max(0, caps[r].x);
      if (half > Math.min(cl, cr)) {
        if (cl <= cr) { lockedDrive[l] = cl; lockedDrive[r] = Math.min(D - cl, cr); }
        else { lockedDrive[r] = cr; lockedDrive[l] = Math.min(D - cr, cl); }
        continue;
      }
    }
    const [a, b] = diffSplit(diffOf(front), loads[l], loads[r], input.lsdBias ?? 2.5);
    dShares[l] = axleShare * a; dShares[r] = axleShare * b;
  }
  const brakeF = (id: CornerId) => -fs.brakeTotal * bShares[id] - Math.max(0, input.overlap?.brake?.[id] ?? 0);
  const driveF = (id: CornerId) => lockedDrive[id] ?? fs.driveTotal * dShares[id];
  const couples = axleCouples(input, driveF);
  const lat: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  for (const [l, r, share] of [['FL', 'FR', fs.frontLatShare], ['RL', 'RR', 1 - fs.frontLatShare]] as const) {
    const F = fs.latTotal * share;
    if (caps) {
      const sh = shareLateral(F, [brakeF(l) + driveF(l), brakeF(r) + driveF(r)], [caps[l].y, caps[r].y], [caps[l].x, caps[r].x]);
      lat[l] = sh.fy[0]!; lat[r] = sh.fy[1]!;
    } else {
      const t = Math.max(0, loads[l]) + Math.max(0, loads[r]);
      lat[l] = t > 0 ? (F * Math.max(0, loads[l])) / t : F / 2;
      lat[r] = F - lat[l];
    }
  }
  return Object.fromEntries(CORNER_IDS.map((id) => [id, { lateral: lat[id], brake: brakeF(id), drive: driveF(id), aZ: fs.aZ, ...(couples[id] ? { couple: couples[id] } : {}) }])) as Record<CornerId, CornerLoads>;
}

/** Round 31, R1: an axle's driveshaft reaction at this drive: the shaft's torque and its moment on what it drives (N·m). */
export interface AxleReaction { torque: number; moment: number; on: 'axle' | 'frame' }

/** The wheel radius (m) and the wheel centers' spacing (m) of an axle, at the design position. */
function axleSizes(input: VehicleInput, l: CornerId, r: CornerId): { radius: number; track: number } | null {
  const cl = input.corners.find((c) => c.id === l), cr = input.corners.find((c) => c.id === r);
  if (!cl || !cr) return null;
  const a = cl.table.at(0).wc, b = cr.table.at(0).wc;
  return { radius: Math.max(0.05, ((a.y + b.y) / 2 - input.groundY) / 1000), track: (Math.abs(a.x) + Math.abs(b.x)) / 1000 };
}

/** Round 31, R1: each driven axle's shaft torque and moment for these drive forces (N at each tire). */
export function axleReactions(input: VehicleInput, driveF: (id: CornerId) => number): { front?: AxleReaction; rear?: AxleReaction } {
  const out: { front?: AxleReaction; rear?: AxleReaction } = {};
  for (const [axle, l, r] of [['front', 'FL', 'FR'], ['rear', 'RL', 'RR']] as const) {
    const shaft = input.torqueReaction?.[axle];
    if (!shaft) continue;
    const z = axleSizes(input, l, r);
    if (!z) continue;
    const wheelTorque = (driveF(l) + driveF(r)) * z.radius;
    out[axle] = { torque: shaftTorque(shaft, wheelTorque), moment: shaftMoment(shaft, wheelTorque), on: shaft.on };
  }
  return out;
}

/** Round 31, R1: the couple (N, along the body's up at each wheel center) a shaft puts on a solid axle it turns. */
function axleCouples(input: VehicleInput, driveF: (id: CornerId) => number): Partial<Record<CornerId, number>> {
  if (!input.torqueReaction) return {};
  const out: Partial<Record<CornerId, number>> = {};
  const rx = axleReactions(input, driveF);
  for (const [axle, l, r] of [['front', 'FL', 'FR'], ['rear', 'RL', 'RR']] as const) {
    const x = rx[axle];
    const cl = input.corners.find((c) => c.id === l), cr = input.corners.find((c) => c.id === r);
    if (!x || x.on !== 'axle' || !cl?.axle || !cr?.axle) continue;
    const F = coupleForce(x.moment, axleSizes(input, l, r)!.track);
    out[l] = F; out[r] = -F;
  }
  return out;
}

/** Aero forces at a body pose (ride heights from the pose), or null without aero. */
export function aeroAt(input: VehicleInput, pose: ChassisPose): { drag: number; liftF: number; liftR: number; outside?: string[]; loads?: AeroLoad[] } | null {
  if (!input.aero) return null;
  const P = poseFns(pose);
  const rh = { front: P.point(vec3(0, 0, 0)).y - input.groundY, rear: P.point(vec3(0, 0, -input.wheelbase)).y - input.groundY };
  const rh0 = { front: -input.groundY, rear: -input.groundY };
  if (input.aero.model.six) {
    // Round 30, A2: version 2's loads (the steady states have no sideslip: yaw 0; the pose's roll).
    const loads = aeroLoads(input.aero, { rh, rh0, yaw: 0, roll: pose.roll, wheelbase: input.wheelbase });
    const s = loadsSummary(loads, input.wheelbase);
    const outside = [...new Set(loads.flatMap((l) => l.outside))];
    return { drag: s.drag, liftF: s.liftF, liftR: s.liftR, loads, ...(outside.length ? { outside } : {}) };
  }
  const f = aeroForces(input.aero, rh, rh0, { roll: pose.roll });
  return { drag: f.drag, liftF: f.liftF, liftR: f.liftR };
}

/**
 * Round 30, A4: the aero loads at a body pose, to draw (body frame, the body's own axes; N, N·m, mm): version 2's
 * tables at the pose's ride heights, this yaw (the sideslip, rad) and the pose's roll; version 1 as its drag (at the
 * drag height under the CG), its lift at each axle and its side force (at the side force's point).
 */
export function aeroLoadsAt(input: Pick<VehicleInput, 'aero' | 'groundY' | 'wheelbase' | 'cg'>, pose: ChassisPose, yaw = 0): AeroLoad[] {
  const a = input.aero;
  if (!a) return [];
  const P = poseFns(pose);
  const rh = { front: P.point(vec3(0, 0, 0)).y - input.groundY, rear: P.point(vec3(0, 0, -input.wheelbase)).y - input.groundY };
  const rh0 = { front: -input.groundY, rear: -input.groundY };
  if (a.model.six) return aeroLoads(a, { rh, rh0, yaw, roll: pose.roll, wheelbase: input.wheelbase });
  const f = aeroForces(a, rh, rh0, { roll: pose.roll, sideslip: yaw }, input.wheelbase);
  const one = (name: string, force: [number, number, number], at: [number, number, number]): AeroLoad => ({ name, force, moment: [0, 0, 0], at, outside: [] });
  return [
    ...(f.drag ? [one('Drag', [0, 0, -f.drag], [0, input.groundY + a.model.dragHeight, input.cg.z])] : []),
    ...(f.liftF ? [one('Lift, front', [0, f.liftF, 0], [0, 0, 0])] : []),
    ...(f.liftR ? [one('Lift, rear', [0, f.liftR, 0], [0, 0, -input.wheelbase])] : []),
    ...(f.side ? [one('Side force', [f.side, 0, 0], [0, input.cg.y, -(a.model.sideCp ?? 0.6 * input.wheelbase)])] : []),
  ];
}

/**
 * A load's line of action: the point along it nearest its reference point, where the force alone has the load's
 * moment (r = F × M / |F|², the moment's part along F can't move there and stays a twist); mm, body frame.
 */
export function lineOfAction(l: AeroLoad, most = 3000): [number, number, number] {
  const [fx, fy, fz] = l.force;
  const F2 = fx * fx + fy * fy + fz * fz;
  if (!(F2 > 1e-9)) return l.at;
  const [mx, my, mz] = l.moment.map((m) => m * 1000);
  let r: [number, number, number] = [(fy * mz - fz * my) / F2, (fz * mx - fx * mz) / F2, (fx * my - fy * mx) / F2];
  const n = Math.hypot(...r);
  if (n > most) r = r.map((v) => (v * most) / n) as [number, number, number];
  return [l.at[0] + r[0], l.at[1] + r[1], l.at[2] + r[2]];
}

/**
 * External forces on the whole car as generalized forces of the body pose: net vertical force (N) and
 * roll / pitch moments about the origin (N·m). Zero in equilibrium; in the ride model they drive the
 * body (tire forces at the contacts, weight and the steady inertia of every mass).
 */
export function bodyResidual(input: VehicleInput, sp: { mass: number; cg: Vec3 }, fs: ForceSetup, pose: ChassisPose, corners: Record<CornerId, CornerResult>): [number, number, number] {
  const P = poseFns(pose);
  let fy = 0, mRoll = 0, mPitch = 0;
  const add2 = ([a, b]: [number, number]) => { mRoll += a; mPitch += b; };
  // Aero on the body: lift / downforce at each axle (ride heights of this pose), drag at its height.
  const aero = aeroAt(input, pose);
  if (aero?.loads) {
    // Version 2: each force at its point (moving with the body) and its moment, in the car's level axes (the table at
    // these ride heights and this roll is the pitched, rolled car's already: not turned again).
    for (const l of aero.loads) {
      const F = vec3(l.force[0], l.force[1], l.force[2]), M = vec3(l.moment[0], l.moment[1], l.moment[2]);
      fy += F.y;
      add2(momentOf(P.point(vec3(l.at[0], l.at[1], l.at[2])), F));
      add2([M.z * 1000, M.x * 1000]); // (N·m → N·mm, as the points' moments)
    }
  } else if (aero) {
    const f = P.point(vec3(0, 0, 0)), r = P.point(vec3(0, 0, -input.wheelbase));
    fy += aero.liftF + aero.liftR;
    add2(momentOf(f, vec3(0, aero.liftF, 0)));
    add2(momentOf(r, vec3(0, aero.liftR, 0)));
    add2(momentOf(vec3(0, input.groundY + input.aero!.model.dragHeight, P.point(sp.cg).z), vec3(0, 0, -aero.drag)));
  }
  // Towing: the trailer's force on the body at the hitch.
  if (fs.hitch) {
    fy += fs.hitch.force.y;
    add2(momentOf(P.point(fs.hitch.point), fs.hitch.force));
  }
  for (const c of input.corners) {
    const r = corners[c.id];
    fy += r.tireLoad;
    add2(momentOf(r.contact, vec3(r.lateralForce, r.tireLoad, r.longitudinalForce)));
    // Unsprung weight and inertia (lateral, braking) at the wheel center.
    add2(momentOf(r.wheelCenter, vec3(-c.unsprungMass * input.lateralG * G, -c.unsprungMass * G * fs.gs, -c.unsprungMass * fs.aZ)));
  }
  const sprungAt = (m: number, p: Vec3) => add2(momentOf(p, vec3(-m * input.lateralG * G, -m * G * fs.gs, -m * fs.aZ)));
  if (input.frameTwist && pose.twist) {
    // (Round 31, R2: each half's share at its own CG, the rear's on the twisted half.)
    const h = frameHalves(sp, input.wheelbase);
    sprungAt(sp.mass * (1 - h.rear), P.point(h.cgF));
    sprungAt(sp.mass * h.rear, cornerPoseFns(pose, true, input.frameTwist.axisY).point(h.cgR));
  } else sprungAt(sp.mass, P.point(sp.cg));
  return [fy - fs.W, mRoll / 1000, mPitch / 1000];
}

/**
 * Round 31, R2: the rear half's balance about the twist axis (N·m): with the rear corners, what the ground and their
 * weight and inertia, its own share of the sprung mass, the hitch and the driveshafts crossing between the halves put on
 * it, less the torsion spring's k·twist. Zero where it settles.
 */
export function twistResidual(input: VehicleInput, sp: { mass: number; cg: Vec3 }, fs: ForceSetup, pose: ChassisPose, corners: Record<CornerId, CornerResult>): number {
  const ft = input.frameTwist!;
  const P = poseFns(pose), Pr = cornerPoseFns(pose, true, ft.axisY);
  const A = P.point(vec3(0, ft.axisY, 0)), u = P.rot(vec3(0, 0, 1));
  let m = 0;
  const about = (r: Vec3, F: Vec3) => { m += dotV(cross(sub(r, A), F), u); };
  for (const id of ['RL', 'RR'] as const) {
    const r = corners[id], c = input.corners.find((x) => x.id === id);
    if (!r || !c) continue;
    about(r.contact, vec3(r.lateralForce, r.tireLoad, r.longitudinalForce));
    about(r.wheelCenter, vec3(-c.unsprungMass * input.lateralG * G, -c.unsprungMass * G * fs.gs, -c.unsprungMass * fs.aZ));
  }
  const h = frameHalves(sp, input.wheelbase), mr = sp.mass * h.rear;
  about(Pr.point(h.cgR), vec3(-mr * input.lateralG * G, -mr * G * fs.gs, -mr * fs.aZ));
  if (fs.hitch) about(Pr.point(fs.hitch.point), fs.hitch.force);
  // A driveshaft from one half to the other: what it drives takes M, the motor's half −M (each a moment about the axis).
  const rx = axleReactions(input, (id) => corners[id]?.driveForce ?? 0);
  let shafts = 0;
  for (const axle of ['front', 'rear'] as const) {
    const x = rx[axle], sh = input.torqueReaction?.[axle];
    if (x && sh) shafts += x.moment * ((axle === 'rear' ? 1 : 0) - (sh.from === 'rear' ? 1 : 0));
  }
  return m / 1000 + shafts - ft.stiffness * (pose.twist ?? 0);
}

/**
 * The car at a given body pose and wheel travels, without solving for equilibrium (the ride model's
 * state, for drawing and checks): corner forces, tire loads and grip.
 */
export function vehicleAt(input: VehicleInput, pose: ChassisPose, travel: Record<CornerId, number>, status?: Partial<Record<CornerId, CornerStatus>>): VehicleResult {
  const sp = sprungProperties(input);
  const fs = forceSetup(input);
  const byId = Object.fromEntries(input.corners.map((c) => [c.id, c])) as Partial<Record<CornerId, VehicleCorner>>;
  const partnerOf = (id: CornerId) => byId[partner(id)];
  let loads: Record<CornerId, number> = { FL: fs.W / 4, FR: fs.W / 4, RL: fs.W / 4, RR: fs.W / 4 };
  let caps: Record<CornerId, TireCaps> | null = null;
  let corners = {} as Record<CornerId, CornerResult>;
  for (let pass = 0; pass < 3; pass++) {
    const f = tireForcesFor(input, fs, loads, caps);
    corners = {} as Record<CornerId, CornerResult>;
    for (const c of input.corners) {
      const axle = (isFront(c.id) ? input.shared?.front : input.shared?.rear) ?? NO_SHARED;
      const w = cornerWork(c, input, pose, f[c.id], { partner: partnerOf(c.id), axle, ...(input.links?.length ? { link: (q: number) => linkForce(input.links, c.id, q, (o) => travel[o]) } : {}) }, travel[c.id], travel[partner(c.id)]);
      corners[c.id] = cornerResult(c, input, f[c.id], travel[c.id], status?.[c.id] ?? 'ok', w);
    }
    loads = Object.fromEntries(CORNER_IDS.map((id) => [id, corners[id]?.tireLoad ?? 0])) as Record<CornerId, number>;
    if (input.tireGrip) caps = capacities(input, corners, Math.sign(fs.latTotal));
  }
  const out: VehicleResult = {
    pose, corners, converged: true, iterations: 0, residual: bodyResidual(input, sp, fs, pose, corners),
    sprungMass: sp.mass, sprungCg: sp.cg, notes: fs.notes, unmet: fs.unmet, ...(fs.brakePedal ? { brakePedal: fs.brakePedal } : {}), ...(fs.hitch ? { hitch: fs.hitch } : {}),
  };
  if (input.tireGrip && caps) out.grip = gripSummary(input, out, caps, fs.frontLatShare, fs.latTotal);
  return out;
}

export function solveVehicle(input: VehicleInput, options: VehicleSolveOptions = {}): VehicleResult {
  const r = solveVehicleOnce(input, options);
  const acc = Math.abs(input.lateralG) + Math.abs(input.brakingG ?? 0) + Math.abs(input.accelG ?? 0);
  const settled = (x: VehicleResult) => x.converged && !liftedUnexpectedly(input, x);
  if (settled(r)) return r;
  // From the car at rest (round 10, L4a): the design pose (heave 0) can be far from where the car sits — a car
  // that sits 35 mm lower, at 1 g, had its steps run away from there (the body jacked up 150–250 mm on its
  // inside wheels' droop: "can't settle" on 45 of 59 states), and from the rest pose every one settled.
  const rest = restPose(input, options);
  if (rest) {
    const fromRest = solveVehicleOnce(input, { ...options, guess: rest });
    if (settled(fromRest)) return fromRest;
  }
  const viaAcc = acc < 1e-9 ? null : rampAccelerations(input, options, r, rest);
  if (viaAcc) return viaAcc;
  // (Also when it settled with an axle or a side off the ground that a rigid car would keep loaded.)
  const viaGround = rampGround(input, options, rest);
  if (viaGround) return viaGround;
  return r;
}

/** Where the car sits at rest on level ground (no accelerations), from the design pose; null if it doesn't settle there either. */
function restPose(input: VehicleInput, options: VehicleSolveOptions): ChassisPose | null {
  const acc = Math.abs(input.lateralG) + Math.abs(input.brakingG ?? 0) + Math.abs(input.accelG ?? 0);
  const level = !input.groundOffset || !CORNER_IDS.some((id) => Math.abs(input.groundOffset![id] ?? 0) > 1e-9);
  const { guess: _g, cornerGuess: _c, ...rest } = options;
  const restIn = { ...input, lateralG: 0, brakingG: 0, accelG: 0, groundOffset: undefined };
  const settled = (x: VehicleResult) => x.converged && !liftedUnexpectedly(restIn, x);
  // (The rest case itself, solved from the design pose already: straight to the level start.)
  if (acc >= 1e-9 || !level || options.guess) {
    const at = solveVehicleOnce(restIn, rest);
    if (settled(at)) return at.pose;
  }
  // From the heave that carries the car level (the solid-axle examples, whose springs reach their free length about 36 mm
  // below the design ride height: the first Newton step overshot into where no spring pushes, the forces there don't
  // change with the pose, and the steps wandered to a "stoppie" on the front wheels, pitched 67°).
  const heave = levelHeave(restIn, rest);
  if (heave === null) return null;
  const from = solveVehicleOnce(restIn, { ...rest, guess: { heave, roll: 0, pitch: 0 } });
  return settled(from) ? from.pose : null;
}

/** The heave (mm) at which the car, level, is carried by its tires (bisection on the vertical force, which falls as the body rises); null if not bracketed. */
function levelHeave(input: VehicleInput, options: VehicleSolveOptions): number | null {
  const r = solveVehicleOnce(input, { ...options, guess: { heave: 0, roll: 0, pitch: 0 }, heaveOnly: true });
  return r.converged ? r.pose.heave : null;
}

/**
 * Ground continuation (round 4, F26): on uneven ground (a rough patch under the wheels) the solve can start
 * with wheels hanging past their droop — nothing then holds the body's pitch or roll and the steps run away
 * (the riding lawnmower, 10 mm of droop on a patch 16 mm lower in front, ended 800 mm up and pitched 40°:
 * "can't settle" on every rough sample). The ground is brought in from level in steps, each from the last
 * pose. Only when the direct solve failed (or found such a far balance); null when the ramp doesn't settle
 * either, or settles there too.
 */
function rampGround(input: VehicleInput, options: VehicleSolveOptions, start?: ChassisPose | null): VehicleResult | null {
  const go = input.groundOffset;
  if (!go || !CORNER_IDS.some((id) => Math.abs(go[id] ?? 0) > 1e-9)) return null;
  let pose: ChassisPose | undefined = start ?? undefined;
  let cornerGuess: Partial<Record<CornerId, number>> | undefined;
  let last: VehicleResult | null = null;
  const n = 8;
  for (let k = 1; k <= n; k++) {
    const f = k / n;
    const groundOffset = Object.fromEntries(CORNER_IDS.filter((id) => go[id] !== undefined).map((id) => [id, go[id]! * f])) as Partial<Record<CornerId, number>>;
    const step = { ...input, groundOffset, lateralG: input.lateralG * f, brakingG: (input.brakingG ?? 0) * f, accelG: (input.accelG ?? 0) * f };
    last = solveVehicleOnce(step, { ...options, guess: pose ?? { heave: 0, roll: 0, pitch: 0 }, ...(cornerGuess ? { cornerGuess } : {}) });
    if (!last.converged) return null;
    pose = last.pose;
    cornerGuess = Object.fromEntries(CORNER_IDS.map((id) => [id, last!.corners[id]?.travel]));
  }
  return last && last.converged && !liftedUnexpectedly(input, last) ? last : null;
}

/** Load continuation (see solveVehicle); null when it does no better than the direct answer `r`. */
function rampAccelerations(input: VehicleInput, options: VehicleSolveOptions, r: VehicleResult, start?: ChassisPose | null): VehicleResult | null {
  // Load continuation: ramp the accelerations up from rest, each step starting from the last. From rest
  // the solver can otherwise land on the far, unstable balance (e.g. a "stoppie" on the front wheels)
  // or stall. The direct answer is kept when the ramp does no better. (From the rest pose when there is one.)
  let pose: ChassisPose | undefined = start ?? undefined;
  let cornerGuess: Partial<Record<CornerId, number>> | undefined;
  let last: VehicleResult | null = null;
  const n = 6;
  for (let k = 1; k <= n; k++) {
    const f = k / n;
    const step = { ...input, lateralG: input.lateralG * f, brakingG: (input.brakingG ?? 0) * f, accelG: (input.accelG ?? 0) * f };
    last = solveVehicleOnce(step, { ...options, guess: pose ?? { heave: 0, roll: 0, pitch: 0 }, ...(cornerGuess ? { cornerGuess } : {}) });
    if (!last.converged) break;
    pose = last.pose;
    cornerGuess = Object.fromEntries(CORNER_IDS.map((id) => [id, last!.corners[id]?.travel]));
  }
  if (last && last.converged && (!r.converged || !liftedUnexpectedly(input, last))) return last;
  return null;
}

/**
 * An axle or a side off the ground that a rigid car would keep loaded (static share minus the rigid load
 * transfer, with 2 % of the weight to spare): the solve found a far, unstable balance.
 */
export function liftedUnexpectedly(input: VehicleInput, r: VehicleResult): boolean {
  const W = input.totalMass * G * (input.gravityScale ?? 1);
  const h = input.cg.y - input.groundY;
  const L = input.wheelbase;
  const lon = (input.brakingG ?? 0) - (input.accelG ?? 0);
  const front = W * (L + input.cg.z) / L + lon * input.totalMass * G * h / L;
  const rear = W - front;
  const ids = (input.corners.map((c) => c.id));
  const off = (list: CornerId[]) => list.every((id) => !ids.includes(id) || (r.corners[id]?.tireLoad ?? 0) <= 1e-6);
  const xs = input.corners.map((c) => Math.abs(r.corners[c.id]?.contact.x ?? 0)).filter((x) => x > 0);
  const track = xs.length ? (2 * xs.reduce((a, b) => a + b, 0)) / xs.length : 0;
  const side = track > 0 ? W / 2 - Math.abs(input.lateralG) * input.totalMass * G * h / track : 0;
  const spare = 0.02 * W;
  return (off(['FL', 'FR']) && front > spare) || (off(['RL', 'RR']) && rear > spare)
    || ((off(['FL', 'RL']) || off(['FR', 'RR'])) && side > spare);
}

function solveVehicleOnce(input: VehicleInput, options: VehicleSolveOptions = {}): VehicleResult {
  const sp = sprungProperties(input);
  const fs = forceSetup(input);
  const { W, latTotal, notes, unmet, frontLatShare } = fs;
  let caps: Record<CornerId, TireCaps> | null = null;
  const latSign = Math.sign(latTotal);
  const byId = Object.fromEntries(input.corners.map((c) => [c.id, c])) as Partial<Record<CornerId, VehicleCorner>>;
  const axleOf = (id: CornerId) => (isFront(id) ? input.shared?.front : input.shared?.rear) ?? NO_SHARED;
  const isCoupled = (a: AxleShared) => a.antiRollBar.kind !== 'none' || a.heaveSpring.kind !== 'none';

  // Tire-force shares (lateral by load; braking by bias then load) follow the solved loads.
  let loads: Record<CornerId, number> = { FL: W / 4, FR: W / 4, RL: W / 4, RR: W / 4 };
  const cornerGuess: Partial<Record<CornerId, number>> = { ...(options.cornerGuess ?? {}) };

  const evaluate = (pose: ChassisPose) => {
    const f = tireForcesFor(input, fs, loads, caps);
    const corners = {} as Record<CornerId, CornerResult>;
    // Round 17, R11c: links between the axles: each axle settled with the other's travels held, front and rear in turn
    // until they agree (block Gauss–Seidel; without links one pass, as before).
    const links = input.links?.length ? input.links : undefined;
    const held: Record<CornerId, number> = { FL: cornerGuess.FL ?? 0, FR: cornerGuess.FR ?? 0, RL: cornerGuess.RL ?? 0, RR: cornerGuess.RR ?? 0 };
    const linkOf = (id: CornerId) => (links ? (q: number) => linkForce(links, id, q, (o) => held[o]) : undefined);
    const settlePair = (l: CornerId, r: CornerId) => {
      const cl = byId[l];
      const cr = byId[r];
      const axle = axleOf(l);
      if (cl && cr && (isCoupled(axle) || cl.axle || cr.axle) && !cl.rigid && !cr.rigid) {
        const [rl, rr] = settleAxle([cl, cr], input, pose, [f[l], f[r]], axle, [links ? held[l] : cornerGuess[l], links ? held[r] : cornerGuess[r]], [linkOf(l), linkOf(r)]);
        corners[l] = rl; corners[r] = rr;
        return;
      }
      for (const c of [cl, cr]) {
        if (!c) continue;
        const fc = f[c.id];
        const sh = { partner: undefined, axle: NO_SHARED, link: linkOf(c.id) };
        const work = (q: number) => cornerWork(c, input, pose, fc, sh, q, 0).work;
        const { q, status } = c.rigid ? { q: 0, status: 'ok' as CornerStatus } : settle1(work, c.table.lo, c.table.hi, links ? held[c.id] : cornerGuess[c.id]);
        corners[c.id] = cornerResult(c, input, fc, q, status, cornerWork(c, input, pose, fc, sh, q, 0));
      }
    };
    for (let sweep = 0; sweep < (links ? 40 : 1); sweep++) {
      const before = { ...held };
      for (const [l, r] of [['FL', 'FR'], ['RL', 'RR']] as const) {
        settlePair(l, r);
        held[l] = corners[l]?.travel ?? held[l]; held[r] = corners[r]?.travel ?? held[r];
      }
      if (links && CORNER_IDS.every((id) => Math.abs(held[id] - before[id]) < 1e-5)) break;
    }
    // (Round 31, R2: with a frame twist, the rear half's balance about its axis too.)
    const res: number[] = bodyResidual(input, sp, fs, pose, corners);
    if (input.frameTwist) res.push(twistResidual(input, sp, fs, pose, corners));
    return { corners, res };
  };

  let pose: ChassisPose = options.guess ?? { heave: 0, roll: 0, pitch: 0 };
  if (input.frameTwist && pose.twist === undefined) pose = { ...pose, twist: 0 };
  if (!input.frameTwist && pose.twist !== undefined) { const { twist: _t, ...rest } = pose; pose = rest; }
  let cur = evaluate(pose);
  const norm = (r: number[]) => Math.hypot(...r.map((v) => v / Math.max(W, 1)));
  const res3 = (r: number[]): [number, number, number] => [r[0]!, r[1]!, r[2]!];
  if (options.heaveOnly) {
    // The vertical force (tires − weight) falls as the body rises: bracket a sign change in 25 mm steps, then bisect.
    const fAt = (h: number) => { pose = { ...pose, heave: h }; cur = evaluate(pose); return cur.res[0]; };
    let a = NaN, b = NaN;
    for (let h = -300; h < 400; h += 25) { if (fAt(h) > 0 && fAt(h + 25) <= 0) { a = h; b = h + 25; break; } }
    if (Number.isNaN(a)) return { pose, corners: cur.corners, converged: false, iterations: 0, residual: res3(cur.res), sprungMass: sp.mass, sprungCg: sp.cg, notes, unmet };
    for (let k = 0; k < 40 && b - a > 1e-6; k++) { const m = (a + b) / 2; if (fAt(m) > 0) a = m; else b = m; }
    fAt((a + b) / 2);
    return { pose, corners: cur.corners, converged: true, iterations: 40, residual: res3(cur.res), sprungMass: sp.mass, sprungCg: sp.cg, notes, unmet };
  }
  const tolN = 1e-7;
  let it = 0;
  const maxIt = options.maxIterations ?? 40;
  for (; it < maxIt; it++) {
    // Update the tire-force shares and partner travels from the latest solution.
    const nextLoads = Object.fromEntries(CORNER_IDS.map((id) => [id, cur.corners[id]?.tireLoad ?? 0])) as Record<CornerId, number>;
    let loadsMoved = CORNER_IDS.some((id) => Math.abs(nextLoads[id] - loads[id]) > 1e-4 * W);
    loads = nextLoads;
    if (input.tireGrip) {
      const next = capacities(input, cur.corners, latSign);
      if (!caps || CORNER_IDS.some((id) => Math.abs(next[id].y - caps![id].y) > 1e-4 * W || Math.abs(next[id].x - caps![id].x) > 1e-4 * W)) loadsMoved = true;
      caps = next;
    }
    if (loadsMoved) cur = evaluate(pose);
    for (const id of CORNER_IDS) cornerGuess[id] = cur.corners[id]?.travel;
    if (norm(cur.res) < tolN && !loadsMoved) break;

    // Newton step with a numeric Jacobian.
    const keys: ('heave' | 'roll' | 'pitch' | 'twist')[] = input.frameTwist ? ['heave', 'roll', 'pitch', 'twist'] : ['heave', 'roll', 'pitch'];
    const n = keys.length;
    const h = [0.01, 1e-5, 1e-5, 1e-5];
    const J = keys.map(() => new Array<number>(n).fill(0));
    keys.forEach((k, j) => {
      const p2 = { ...pose, [k]: (pose[k] ?? 0) + h[j]! };
      const r2 = evaluate(p2).res;
      for (let i = 0; i < n; i++) J[i]![j] = (r2[i]! - cur.res[i]!) / h[j]!;
    });
    const step = solveLinear(J, cur.res.map((v) => -v));
    if (!step) break;
    // Limit the step (scaled as a whole: clipping one component alone turns the step off the Newton
    // direction, and it may then not go downhill at all), then backtrack until the residual drops.
    const lim = [20, 0.05, 0.05, 0.05];
    const fit = Math.min(1, ...step.map((v, i) => (Math.abs(v) > lim[i]! ? lim[i]! / Math.abs(v) : 1)));
    let s = step.map((v) => v * fit);
    let accepted = false;
    for (let k = 0; k < 8; k++) {
      const trial: ChassisPose = { heave: pose.heave + s[0]!, roll: pose.roll + s[1]!, pitch: pose.pitch + s[2]!, ...(n > 3 ? { twist: (pose.twist ?? 0) + s[3]! } : {}) };
      const rt = evaluate(trial);
      if (norm(rt.res) < norm(cur.res) || k === 7) { pose = trial; cur = rt; accepted = true; break; }
      s = s.map((v) => v / 2);
    }
    if (!accepted) break;
  }
  const out: VehicleResult = {
    pose, corners: cur.corners, converged: norm(cur.res) < 1e-5, iterations: it, residual: res3(cur.res),
    sprungMass: sp.mass, sprungCg: sp.cg, notes, unmet, ...(fs.brakePedal ? { brakePedal: fs.brakePedal } : {}), ...(fs.hitch ? { hitch: fs.hitch } : {}),
  };
  if (input.tireGrip) out.grip = gripSummary(input, out, capacities(input, cur.corners, latSign), frontLatShare, latTotal);
  const aero = aeroAt(input, pose);
  if (aero) out.aero = { drag: aero.drag, liftF: aero.liftF, liftR: aero.liftR, ...(aero.outside ? { outside: aero.outside } : {}) };
  if (input.torqueReaction) {
    const rx = axleReactions(input, (id) => cur.corners[id]?.driveForce ?? 0);
    if (rx.front || rx.rear) out.torqueReaction = rx;
  }
  return out;
}

/** Inflation pressure of a tire model, kPa (the air-spring model's set pressure; none for the stiffness model). */
export const tirePressure = (m: TireForceModel): number | undefined => (m.kind === 'gas' ? m.conditions.setPressure : undefined);

/** A tire's peaks at its solved load, inclination and pressure (Magic Formula). */
export interface TireCaps {
  /** Peak lateral force toward the turn, peak longitudinal force, N. */
  y: number;
  x: number;
  slideY: number;
  slideX: number;
  /** Load, inclination toward the turn (rad) and pressure used. */
  fz: number;
  gamma: number;
  pressure?: number;
}

/**
 * Peak forces of each tire. Its inclination counts toward the turn (latSign: +1 left, −1 right): a wheel
 * whose top leans into the turn gets camber thrust on top of its peak. Straight ahead (latSign 0) the
 * camber only lowers the peak, so both lean directions are averaged.
 */
export function capacities(input: VehicleInput, corners: Record<CornerId, CornerResult>, latSign: number): Record<CornerId, TireCaps> {
  const out = {} as Record<CornerId, TireCaps>;
  for (const id of CORNER_IDS) out[id] = { y: 0, x: 0, slideY: 1, slideX: 1, fz: 0, gamma: 0 };
  for (const c of input.corners) {
    const r = corners[c.id];
    if (!r) continue;
    const m = c.tire.grip ?? input.tireGrip!;
    const fz = Math.max(r.tireLoad, 0);
    const pressure = tirePressure(c.tire.model);
    // inclination: + = top toward the outboard side; the outboard side is +X for left corners.
    const toward = r.inclination * (isLeft(c.id) ? 1 : -1) * latSign;
    if (latSign !== 0) {
      const pk = mfPeaks(m, { fz, gamma: toward, pressure });
      out[c.id] = { y: pk.y, x: pk.x, slideY: pk.slideY, slideX: pk.slideX, fz, gamma: toward, pressure };
    } else {
      const a = mfPeaks(m, { fz, gamma: r.inclination, pressure });
      const b = mfPeaks(m, { fz, gamma: -r.inclination, pressure });
      out[c.id] = { y: (a.y + b.y) / 2, x: a.x, slideY: (a.slideY + b.slideY) / 2, slideX: a.slideX, fz, gamma: 0, pressure };
    }
  }
  return out;
}

/** The most grip use a tire is given (1000 %): only a tire with next to no load is asked for more. */
export const U_MAX = 10;
/** Grip use, slip states and what limits the car (see docs/MATH.md § Grip and slip). */
export function gripSummary(input: VehicleInput, r: VehicleResult, cap: Record<CornerId, TireCaps>, frontShare: number, latTotal: number): GripSummary {
  const latSign = Math.sign(latTotal);
  const byId = Object.fromEntries(input.corners.map((c) => [c.id, c])) as Partial<Record<CornerId, VehicleCorner>>;
  const corners = {} as Record<CornerId, CornerGrip>;
  for (const id of CORNER_IDS) {
    const m = byId[id]?.tire.grip ?? input.tireGrip!;
    const c = r.corners[id];
    const k = cap[id];
    const Cy = Math.max(k.y, 1e-9), Cx = Math.max(k.x, 1e-9);
    const fx = c.longitudinalForce, fy = c.lateralForce;
    const need = Math.hypot(fx, fy);
    // At most U_MAX: past it the tire has next to no load (off the ground) and the share means nothing (Compare showed 2·10¹⁰ %).
    const uFull = Math.hypot(fx / Cx, fy / Cy), u = Math.min(U_MAX, uFull);
    // Peak force along the force's direction, and the sliding share there.
    const Cdir = need > 1e-9 && uFull > 0 ? need / uFull : Cy;
    const slide = need > 1e-9 ? (Math.abs(fx) * k.slideX + Math.abs(fy) * k.slideY) / (Math.abs(fx) + Math.abs(fy)) : k.slideY;
    let state: SlipState = 'grip';
    if (c.brakeForce < 0 && Math.abs(fx) > Cx) state = byId[id]?.abs === false ? 'locked' : 'abs-limit';
    else if (c.driveForce > 0 && Math.abs(fx) > Cx) state = 'wheelspin';
    else if (u > 1) state = 'sliding';
    const deliverable = state === 'grip' ? need : state === 'abs-limit' ? Cdir : slide * Cdir;
    // Slip the tire needs: the pure-slip force equivalent on the ellipse, inverted on its curve.
    const inp = { fz: k.fz, gamma: k.gamma, pressure: k.pressure };
    const ex = Math.min(0.9999, (fx / Cx) ** 2), ey = Math.min(0.9999, (fy / Cy) ** 2);
    const dirY = latSign || Math.sign(fy) || 1;
    const alpha = Math.abs(fy) < 1e-6 ? 0 : dirY * mfSlipAngle(m, (dirY * fy) / Math.sqrt(1 - ex), inp);
    const kappa = Math.abs(fx) < 1e-6 ? 0 : mfSlipRatio(m, fx / Math.sqrt(1 - ey), inp);
    corners[id] = {
      capacity: Cdir, capY: k.y, capX: k.x, utilization: u, state, deliverable, shortfall: Math.max(0, need - deliverable),
      slipAngle: (alpha * 180) / Math.PI, slipRatio: kappa, camberToTurn: (k.gamma * 180) / Math.PI,
    };
  }
  const axleU = (l: CornerId, rr: CornerId, share: number) =>
    shareLateral(latTotal * share, [r.corners[l].longitudinalForce, r.corners[rr].longitudinalForce], [cap[l].y, cap[rr].y], [cap[l].x, cap[rr].x]).u;
  const axles = { front: Math.abs(latTotal) > 1e-6 ? axleU('FL', 'FR', frontShare) : 0, rear: Math.abs(latTotal) > 1e-6 ? axleU('RL', 'RR', 1 - frontShare) : 0 };
  const limits: GripSummary['limits'] = [];
  const over = (ids: CornerId[], states: SlipState[]) => ids.filter((id) => states.includes(corners[id].state));
  const locked = over(CORNER_IDS, ['locked']);
  if (locked.length) limits.push({ kind: 'lock-up', corners: locked, text: `${locked.join(', ')} lock up (no ABS): sliding, no steering grip` });
  const abs = over(CORNER_IDS, ['abs-limit']);
  if (abs.length) limits.push({ kind: 'braking', corners: abs, text: `${abs.join(', ')} at the ABS limit: can't brake this hard` });
  const spin = over(CORNER_IDS, ['wheelspin']);
  if (spin.length) limits.push({ kind: 'traction', corners: spin, text: `${spin.join(', ')} wheelspin: not enough traction` });
  if (axles.front > 1 && axles.front >= axles.rear) limits.push({ kind: 'understeer', corners: ['FL', 'FR'], text: `Front axle out of grip (${(axles.front * 100).toFixed(0)}%): understeer, the car runs wide` });
  if (axles.rear > 1 && axles.rear > axles.front) limits.push({ kind: 'oversteer', corners: ['RL', 'RR'], text: `Rear axle out of grip (${(axles.rear * 100).toFixed(0)}%): oversteer, the rear slides` });
  const sliding = over(CORNER_IDS, ['sliding']).filter((id) => !limits.some((l) => l.corners.includes(id)));
  if (sliding.length) limits.push({ kind: isFront(sliding[0]!) ? 'understeer' : 'oversteer', corners: sliding, text: `${sliding.join(', ')} sliding` });
  const maxUtilization = Math.max(...CORNER_IDS.map((id) => corners[id].utilization));
  return { corners, axles, passed: limits.length === 0 && maxUtilization <= 1, limits, maxUtilization };
}

/**
 * Static corner weights from the CG (N), treating each axle as a beam: front/rear split by the CG's
 * Z position, left/right within each axle by its X position. Used to fit springs and as the default
 * corner load in the Corner workbench.
 */
export function staticCornerLoads(totalMass: number, cg: Vec3, wheelbase: number, contactX: Record<CornerId, number>): Record<CornerId, number> {
  const W = totalMass * G;
  const front = W * ((cg.z + wheelbase) / wheelbase);
  const rear = W - front;
  const split = (load: number, xl: number, xr: number) => {
    const left = load * ((cg.x - xr) / (xl - xr));
    return [left, load - left] as const;
  };
  const [fl, fr] = split(front, contactX.FL, -contactX.FR);
  const [rl, rr] = split(rear, contactX.RL, -contactX.RR);
  return { FL: fl, FR: fr, RL: rl, RR: rr };
}

/** Kinematic roll center of an axle from its two corners (world/vehicle front view). */
export function axleRollCenter(
  left: { contact: Vec3; ic: Vec3 | null; dir?: Vec3 }, right: { contact: Vec3; ic: Vec3 | null; dir?: Vec3 },
): { x: number; y: number } | null {
  const line = (c: { contact: Vec3; ic: Vec3 | null; dir?: Vec3 }) => {
    const d = c.ic ? sub(c.ic, c.contact) : c.dir;
    return d ? { p: c.contact, d } : null;
  };
  const a = line(left);
  const b = line(right);
  if (!a || !b) return null;
  const den = a.d.x * b.d.y - a.d.y * b.d.x;
  if (Math.abs(den) < 1e-12) return null;
  const t = ((b.p.x - a.p.x) * b.d.y - (b.p.y - a.p.y) * b.d.x) / den;
  return { x: a.p.x + a.d.x * t, y: a.p.y + a.d.y * t };
}


/**
 * Design ground height: the rigid-tire contact height raised by the average static tire compression so the car sits at its design ride height under static load.
 */
export function designGroundY(
  corners: { contactY: number; profile: TireProfile; model: TireForceModel; staticLoad: number; tilt: number }[],
): number {
  let sum = 0;
  for (const c of corners) {
    const h = solveLoadedHeight(c.model, c.profile, c.tilt, Math.max(c.staticLoad, 1)).centerHeight;
    sum += c.contactY + (c.profile.radius - h);
  }
  return sum / corners.length;
}
