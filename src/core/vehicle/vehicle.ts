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
import { call, engine } from '../../sim/engine';
import type { BiasCurve } from './brakes';
import type { TrailerSpec } from './towing';
import { type Vec3, vec3, add } from '../math/vec3';
import type { TireProfile } from '../tire/geometry';
import type { TireForceModel } from '../tire/model';
import type { SpringSpec } from '../suspension/spring';
import type { CornerSampleAt } from './cornerTable';
import type { AxleTable } from './axleTable';

/** What the vehicle solve needs of a corner's tabulated kinematics (independent corner or one wheel of a solid axle). */
export interface CornerTableLike { readonly lo: number; readonly hi: number; at(q: number): CornerSampleAt; /** Only `at(q).wc`, faster (M3g). */ wcAt?(q: number): CornerSampleAt['wc']; /** As `at(q)` / `wcAt(q)`, into the caller's own record (round 14). */ atInto?(q: number, out: CornerSampleAt): CornerSampleAt; wcInto?(q: number, out: { x: number; y: number; z: number }): CornerSampleAt['wc'] }
import type { TireGrip } from '../tire/magicFormula';
import type { AeroInput, AeroLoad } from './aero';
import type { TorqueReaction } from './torqueReaction';

export type CornerId = 'FL' | 'FR' | 'RL' | 'RR';
export const CORNER_IDS: CornerId[] = ['FL', 'FR', 'RL', 'RR'];
export const isFront = (id: CornerId) => id === 'FL' || id === 'FR';
export const isLeft = (id: CornerId) => id === 'FL' || id === 'RL';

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
  /** Round 38, step 6: a second spring, damper or both (its table follows its lower mount). */
  second?: { table: CornerTableLike; chassis: Vec3; spring?: SpringSpec | null; damper?: DamperSpec | null };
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
export const driveBand: (center: DiffType | undefined, split: number) => [number, number] = engine('driveBand');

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
export const curveForce: (pts: [number, number][], s: number) => number = engine('curveForce');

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
export const blendCurves: (soft: [number, number][], firm: [number, number][], t: number) => [number, number][] = engine('blendCurves');

/** Damper force (N) at shaft speed v (m/s, + = extending): the sign of v (it resists the motion). */
export const damperForce: (d: DamperSpec, v: number) => number = engine('damperForce');

/** Round 18, S5: the shaft speeds a damper dyno sheet reads (m/s; about 2, 4, 10 and 20 in/s). */
export const DYNO_SPEEDS = [0.05, 0.1, 0.25, 0.5] as const;

/**
 * Round 18, S5: a damper as a dyno sheet reads it — the force at the shock (N, not at the wheel) at each shaft speed,
 * in bump (compressing) and rebound (extending): the values to look for in a shock, or to have one valved to.
 */
export function damperSheet(d: DamperSpec, speeds: readonly number[] = DYNO_SPEEDS): { v: number; bump: number; rebound: number }[] {
  const f = call<number[]>('damperForces', [d, speeds.flatMap((v) => [-v, v])]);
  return speeds.map((v, k) => ({ v, bump: Math.abs(f[2 * k]!), rebound: Math.abs(f[2 * k + 1]!) }));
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
export const barArmAngle: (e: BarEnds, M0: Vec3, M: Vec3) => { angle: number; dM: Vec3 } | null = engine('barArmAngle');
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
export const linkForce = (links: readonly CornerLink[] | undefined, id: CornerId, q: number, travelOf: (id: CornerId) => number): number =>
  call('linkForceAt', [links, id, q, Object.fromEntries(CORNER_IDS.map((o) => [o, travelOf(o)]))]);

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
  /** The second spring's push, N (a corner that has one). */
  secondForce?: number;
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

/** Round 31, R1: an axle's driveshaft torque and the moment it puts on what it drives (N·m; torqueReaction.ts). */
export interface AxleReaction { torque: number; moment: number; on: 'axle' | 'frame' }

export const NO_SHARED: AxleShared = { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } };
/**
 * Generalized force (N, along this corner's travel q) from the axle's shared components, with the
 * partner corner's travel held at `qOther`. Energy-based so left and right get equal and opposite
 * (anti-roll bar) or equal (heave spring) shares.
 */
export const sharedForce: (c: VehicleCorner, partnerC: VehicleCorner | undefined, axle: AxleShared, q: number, qOther: number) => number = engine('sharedForce');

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
export const brakeSplit: (input: VehicleInput, l: CornerId, r: CornerId, loads: Record<CornerId, number>) => [number, number] = engine('brakeSplit');

/**
 * Share an axle's lateral force F between its tires so both use the same fraction u of their grip
 * (friction ellipse with their longitudinal forces Fx; `capX` defaults to `cap`, a circle).
 * Returns the lateral forces and u.
 */
export const shareLateral: (F: number, fx: number[], cap: number[], capX?: number[]) => { fy: number[]; u: number } = engine('shareLateral');

/** Tires' longitudinal slip stiffness per unit load (force per unit slip ÷ load): ≈ 15–25 for car tires. */
export const SLIP_STIFFNESS = 18;

/**
 * A locked axle (no differential) while turning at yaw rate r: both wheels turn at the same speed, but the
 * outside one has farther to go, so it is dragged back and the inside one pushes. Each wheel's slip
 * κ = (ωR − v) / v with v = u ∓ r · (half track) (left wheel at +y); force = C · κ, C = SLIP_STIFFNESS × load;
 * ωR so that the two add up to the drive asked (coasting: 0). A pair of forces against the yaw: the kart's
 * push (why karts lift the inside rear). Each is capped at its tire's grip. Returns [left, right], N.
 */
export const lockedAxleForces: (drive: number, u: number, yaw: number, halfTrack: [number, number], loads: [number, number], peaks: [number, number] | null) => [number, number] = engine('lockedAxleForces');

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

export const forceSetup: (input: VehicleInput) => ForceSetup = engine('forceSetup');

/**
 * Lateral, braking and drive force of each tire for the current tire loads: braking by bias then load,
 * drive by split and differential, cornering by yaw balance front / rear and, within an axle, so both
 * tires use the same share of their grip (when their peaks are known) or by load.
 */
export const tireForcesFor: (input: VehicleInput, loads: Record<CornerId, number>, caps?: Record<CornerId, TireCaps>) => Record<CornerId, CornerLoads> = engine('tireForcesFor');

/**
 * Round 30, A4: the aero loads at a body pose, to draw (body frame, the body's own axes; N, N·m, mm): version 2's
 * tables at the pose's ride heights, this yaw (the sideslip, rad) and the pose's roll; version 1 as its drag (at the
 * drag height under the CG), its lift at each axle and its side force (at the side force's point).
 */
export const aeroLoadsAt: (input: Pick<VehicleInput, 'aero' | 'groundY' | 'wheelbase' | 'cg'>, pose: ChassisPose, yaw?: number) => AeroLoad[] = engine('aeroLoadsAt');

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
 * The car at a given body pose and wheel travels, without solving for equilibrium (the ride model's
 * state, for drawing and checks): corner forces, tire loads and grip.
 */
export const vehicleAt: (input: VehicleInput, pose: ChassisPose, travel: Record<CornerId, number>, status?: Partial<Record<CornerId, CornerStatus>>) => VehicleResult = engine('vehicleAt');

export const solveVehicle: (input: VehicleInput, options?: VehicleSolveOptions) => VehicleResult = engine('solveVehicle');

/**
 * An axle or a side off the ground that a rigid car would keep loaded (static share minus the rigid load
 * transfer, with 2 % of the weight to spare): the solve found a far, unstable balance.
 */
export const liftedUnexpectedly: (input: VehicleInput, r: VehicleResult) => boolean = engine('liftedUnexpectedly');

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

/** The most grip use a tire is given (1000 %): only a tire with next to no load is asked for more. */
export const U_MAX = 10;

/**
 * Static corner weights from the CG (N), treating each axle as a beam: front/rear split by the CG's
 * Z position, left/right within each axle by its X position. Used to fit springs and as the default
 * corner load in the Corner workbench.
 */
export const staticCornerLoads: (totalMass: number, cg: Vec3, wheelbase: number, contactX: Record<CornerId, number>) => Record<CornerId, number> = engine('staticCornerLoads');

/** Kinematic roll center of an axle from its two corners (world/vehicle front view). */
export const axleRollCenter: (left: { contact: Vec3; ic: Vec3 | null; dir?: Vec3 }, right: { contact: Vec3; ic: Vec3 | null; dir?: Vec3 }) => { x: number; y: number } | null = engine('axleRollCenter');

/**
 * Design ground height: the rigid-tire contact height raised by the average static tire compression so the car sits at its design ride height under static load.
 */
export const designGroundY: (corners: { contactY: number; profile: TireProfile; model: TireForceModel; staticLoad: number; tilt: number }[]) => number = engine('designGroundY');
