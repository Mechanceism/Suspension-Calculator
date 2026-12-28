/**
 * Steering: road-wheel angle, steering-axis torque, tie-rod / rack force and steering-wheel torque
 * (docs/MATH.md § Steering).
 *
 * Torque about the steering axis from a tire force F applied at point p:
 *   T = û · ((p − q) × F)          û = steering-axis unit vector (LBJ → UBJ / strut top / virtual pivot), q = its lower point
 * For an SLA with the spring on an arm, the ball-joint forces act on the axis and the tie rod is the
 * only thing that resists rotation about it, so the tie-rod force follows from the moment balance:
 *   T + f · û · ((r_TR − q) × d) = 0      d = unit vector tie-rod outer → inner, f = tension
 * The rack (pinion) force is the tie-rod force along the rack axis, and the steering-wheel torque is
 *   T_sw = F_rack · c / 2π                c = rack travel per steering-wheel revolution.
 */
import { engine } from '../../sim/engine';
import type { Vec3 } from '../math/vec3';
import type { Mat3 } from '../math/mat3';
import type { CornerState, DoubleWishboneGeometry } from './doubleWishbone';

/** Wheel heading in plan view (rad): + = front of the wheel toward +X (outboard). */
export const headingAngle: (spinAxis: Vec3) => number = engine('headingAngle');

/** Current LCA rotation about its pivot axis relative to design (rad, + = ball joint up). */
export const lowerArmAngle: (geometry: DoubleWishboneGeometry, state: CornerState) => number = engine('lowerArmAngle');

export interface TireForces {
  /** Vertical force from the ground on the tire, N (+ up). */
  vertical: number;
  /** Lateral force, N, along world X (+ outboard). */
  lateral: number;
  /** Longitudinal force, N, along world Z (+ forward = drive; braking is negative). */
  longitudinal: number;
  /** Pneumatic trail, mm: the lateral force acts this far behind the patch center. */
  pneumaticTrail: number;
}

export interface SteeringLoads {
  /** Torque about the steering axis from the tire forces, N·mm. + = turns the front of the wheel outboard. */
  axisTorque: number;
  /** Tie-rod force, N (+ = tension). */
  tieRodForce: number;
  /** Effective steering-arm lever about the axis, mm (tie-rod force → axis torque). */
  steeringArm: number;
  /** Force the rack must apply along the rack axis to hold the wheel, N. */
  rackForce: number;
  /** Steering-wheel torque for this corner, N·m. */
  steeringWheelTorque: number;
  /** Steering-arm mechanism: torque the tie rod puts on the arm about its pivot axis, N·m (rackForce is then NaN). */
  armTorque?: number;
}

/** How the steering input moves the inner tie-rod joint (rack: mm along the rack; arm: degrees about a pivot axis). */
/** `rate`: how fast the inner tie-rod joint moves per radian of input (a center link), when it isn't simply turning about the pivot. */
export type SteeringMechanism = { kind: 'rack'; axis: Vec3 } | { kind: 'arm'; pivot: Vec3; axis: Vec3; rate?: Vec3 };

/** Lever of the tie rod about the steering axis: û · ((r_TR − q) × d), mm. */
export const steeringArmLever: (state: CornerState) => number = engine('steeringArmLever');

/**
 * Steering loads for tire forces applied at `contact` (patch centroid, or the rigid contact point).
 * @param rackAxis unit rack direction
 * @param cFactor  rack travel per steering-wheel revolution, mm/rev
 */
export const steeringLoads: (state: CornerState, contact: Vec3, forces: TireForces, rackAxis: Vec3 | SteeringMechanism, cFactor: number) => SteeringLoads = engine('steeringLoads');

/**
 * Parking (standstill) scrub torque about the steering axis, N·mm: the patch is twisted about the
 * axis's ground point against friction μ, with the vertical load spread evenly over the patch.
 *   T = μ · (F_z / A) · ∫ |r| dA      (page 1 of the hand math, generalized to any patch shape)
 */
export const parkingTorque: (samples: { points: Vec3[]; weights: number[] }, axisGround: Vec3, vertical: number, mu: number) => number = engine('parkingTorque');

/** Center-link steering (pitman arm, idler arm, center link): the points, design positions. */
export interface CenterLinkGeometry {
  /** Pitman arm: its pivot axis on the frame (steering box output) and its ball end on the center link. */
  pivot1: Vec3; pivot2: Vec3; pitmanEnd: Vec3;
  /** Idler arm: its pivot axis on the frame and its ball end on the center link. */
  idlerPivot1: Vec3; idlerPivot2: Vec3; idlerEnd: Vec3;
}

/**
 * The center link's pose for a pitman angle (deg): the pitman end turns about its axis; the idler end stays
 * on its circle at the link's length from it (Newton on the idler angle, from `guess`); the link moves
 * rigidly with the least rotation taking its design direction to the new one. x' = A + R (x − A0).
 */
export const centerLinkPose: (c: CenterLinkGeometry, angleDeg: number, guess?: number) => { R: Mat3; A: Vec3; A0: Vec3 } | null = engine('centerLinkPose');

/** How a corner's steering input moves its inner tie-rod joint (rack, steering arm, or center link at `input` degrees). */
export const steeringMechanism: (c: { rackAxis: Vec3; geometry: DoubleWishboneGeometry }, input?: number) => SteeringMechanism = engine('steeringMechanism');
