/**
 * The shimmy model's parameters from a design (round 3, R8; docs/MATH.md § Shimmy): the steered front
 * design at ride height gives the trail, the kingpin offset at the wheel center, the steering ratio and
 * (a solid axle) the tramp; the front tires their cornering stiffness at the static load, their radius,
 * vertical rate and an estimated pneumatic trail / relaxation length when those inputs are 0; the user's
 * steering inputs the stiffness, damper, steering-wheel inertia, hands and wear.
 */
import { engine } from '../../sim/engine';
import type { VehicleProblem } from './vehicle';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import type { ShimmyParams, ShimmyScan, ShimmyKick, Wear } from '../vehicle/shimmy';
import type { CornerId } from '../vehicle/vehicle';
import type { SteerReturn } from '../vehicle/steerReturn';

/** The user's shimmy inputs (all at the knuckles unless said). */
export interface ShimmySpec {
  /** Steering-system stiffness between the front wheels and the steering wheel, N·m/rad. */
  stiffness: number;
  /** Steering damper (plus the system's own friction), N·m·s/rad. */
  damper: number;
  /** Steering-wheel inertia, kg·m² (at the steering wheel). */
  steeringWheelInertia: number;
  /** The driver's hands lightly on the wheel (else hands off: the worst case). */
  handsOn: boolean;
  /** Worn: free play (rad, at the knuckles) and the stiffness / damping left (shares). */
  wear: Wear;
  /** Fastest speed to check, m/s. */
  maxSpeed: number;
  /** Wheel imbalance, kg·m (mass × radius), shaking the wheels in the kick test. */
  imbalance: number;
  /** Check shimmy in the tests (kick test, worn parts). */
  check: boolean;
}

export const shimmyParams: (p: VehicleProblem, geometries?: Partial<Record<CornerId, DoubleWishboneGeometry>>) => ShimmyParams | null = engine('shimmyParams');

export interface ShimmyReport {
  params: ShimmyParams;
  /** Small-motion scan to the fastest speed: new parts and worn ones. */
  fresh: ShimmyScan;
  worn: ShimmyScan;
}

/** The scan for a design (new and worn); `steps` speeds from 3 m/s to the fastest. */
export const shimmyReport: (p: VehicleProblem, geometries?: Partial<Record<CornerId, DoubleWishboneGeometry>>, steps?: number) => ShimmyReport | null = engine('shimmyReport');

/** Kick test with worn parts (real free play, imbalance) and with new parts at a speed. */
export const shimmyKicks: (p: VehicleProblem, u: number, geometries?: Partial<Record<CornerId, DoubleWishboneGeometry>>) => { fresh: ShimmyKick; worn: ShimmyKick } | null = engine('shimmyKicks');

/**
 * Round 21, V3: the steering let go mid-turn (vehicle/steerReturn.ts) for a design: the speed and lateral g the
 * problem's steering system gives, the car's mass, yaw inertia and CG, each axle's cornering stiffness at its static
 * load, the front's trail (mechanical + pneumatic) and the steering's inertia and damper at the knuckles from the shimmy
 * inputs (hands off), its friction carried from the steering wheel to the knuckles by the ratio. Null when it can't be
 * worked out (no steering system or shimmy inputs, the front not steered).
 */
export const steerReturnOf: (p: VehicleProblem, geometries?: Partial<Record<CornerId, DoubleWishboneGeometry>>) => SteerReturn | null = engine('steerReturnOf');
/** The same check's steering angle over its 5 s: [time (s), % of the angle it was let go at], every 0.01 s. */
export const steerReturnTrace: (p: VehicleProblem, geometries?: Partial<Record<CornerId, DoubleWishboneGeometry>>) => [number, number][] | null = engine('steerReturnTrace');