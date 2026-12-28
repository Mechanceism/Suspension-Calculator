/**
 * Round 21, V1 + V2: the steering's forces in the drive (docs/MATH.md § Steering forces in the drive).
 *
 * The torque the tires put on the steering wheel, each step: every steered front tire's forces (its load along the road's
 * normal, its forward and side forces, the side force a pneumatic trail behind the contact) taken about its steering axis,
 * τ = ((r_contact − r_axis) × F) · û, and carried to the steering wheel by virtual work (the rack's generalized force
 * Q = Σ τ dθ/dr, then T = Q · c / 2π, c the rack travel per steering-wheel turn there). So a turn's side force on the trail
 * pushes the wheel back toward center, the vertical loads through the kingpin angle and caster lift the car as it steers,
 * and brake or drive forces act through the scrub radius — winding in fights what unwinding is helped by.
 *
 * The driver turns the steering wheel against that (and the steering's friction) with their strength, less the faster
 * the hands move (T_hand(ω) = T_max (1 − ω / ω_max)), with power steering's help: the assist gives at most its power ÷ the
 * steering-wheel speed (rated at a typical speed: the most force it gives turning slowly), less with speed (taper), and
 * leaves the driver a share of the effort (feel). The fastest the wheel can turn each way follows; a driver who can't hold
 * the wheel against the tires is pushed back.
 */
import { call, engine, keepIn } from '../../sim/engine';
import type { CornerId } from '../vehicle/vehicle';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { WorldTire } from './world';

/** The steering system and the driver's hands (round 21). */
export interface SteerSystem {
  /** Power steering's power, W (0 = manual steering). */
  assistPower: number;
  /** The share of the effort the driver still feels with the assist working (0–1). */
  assistFeel: number;
  /** The share of the assist taken away at 100 km/h (0–1; linear in the speed up to there). */
  assistTaper: number;
  /** The steering-wheel speed its power is rated at, rad/s: the most torque it adds is power ÷ this (turning slower than this, no more). */
  assistSpeed: number;
  /** Friction in the steering, at the steering wheel, N·m. */
  friction: number;
  /** The driver's strength at the steering wheel, N·m. */
  driverTorque: number;
  /** The driver's fastest hand speed at the steering wheel, rad/s. */
  handSpeed: number;
  /** V3: the return-to-center check — let go at this speed (m/s) from a turn at this lateral g. */
  returnSpeed: number;
  returnG: number;
}

const DEG = Math.PI / 180;
/** Defaults: manual steering; estimates for the driver (see docs/MATH.md: a firm two-handed push, a quick hand). */
export const DEFAULT_STEER_SYSTEM: SteerSystem = {
  assistPower: 0, assistFeel: 0.25, assistTaper: 0.5, assistSpeed: 360 * DEG, friction: 1, driverTorque: 40, handSpeed: 900 * DEG,
  returnSpeed: 80 / 3.6, returnG: 0.4,
};

/** The most torque the assist adds at the steering wheel at a steering-wheel speed (rad/s) and road speed (m/s), N·m. */
export const assistMax: (s: SteerSystem, omega: number, u: number) => number = engine('assistMax');

/**
 * The driver's torque for a net effort E (N·m: what turning the wheel needs, friction included) at a steering-wheel speed
 * and road speed: all of it without assist; with it, the feel's share, or what the assist can't give.
 */
export const driverShare: (s: SteerSystem, E: number, omega: number, u: number) => number = engine('driverShare');

export interface SteerLimit {
  /** The fastest the steering wheel can turn toward + rack and toward − rack, rad/s (≥ 0). */
  up: number;
  down: number;
  /** Not held: the tires push the wheel this way (+1 / −1) at `back` rad/s; 0 when the driver holds it. */
  pushed: number;
  back: number;
  /** The driver's torque to hold the wheel still here, N·m, and as a share of their strength. */
  hold: number;
  share: number;
}

/**
 * How fast the steering wheel can turn each way, against the tires' torque on it (N·m, + toward + rack) at a road speed.
 * Moving one way needs E = friction − dir · T_tires (friction always against the motion); the hand speed is the fastest
 * where the driver's share of it is within their strength left at that speed (both monotone: bisection).
 */
export const steerLimit: (s: SteerSystem, tires: number, u: number) => SteerLimit = engine('steerLimit');

/** A tire's place and forces, as far as its torque about the steering axis needs them (world frame, m and N). */
export type SteerTire = Pick<WorldTire, 'load' | 'normal' | 'contact' | 'wheelCenter' | 'axis' | 'fx' | 'fy' | 'capY'>;
/**
 * The tires' torque on the steering wheel (N·m, + toward + rack) of a car at a rack travel (mm), its wheels straight ahead:
 * each steered tire's forces about its steering axis, carried by virtual work. `o`: the body's orientation; `trail`: the
 * pneumatic trail, m. Null: no steering axes known.
 */
export function tireSteerTorque(p: VehicleProblem, asm: AssembledVehicle): ((rack: number, tires: Partial<Record<CornerId, SteerTire>>, o: [number, number, number, number], trail: number) => number) | null {
  if (call('steerLevers', [p, asm]) === null) return null;
  const L = keepIn('steerLevers', p, asm);
  return (rack, tires, o, trail) => call('tireSteerTorque', [L, p, rack, tires, o, trail]);
}

/** Round 24, W7: the tires' torque through one end's rack or gear (N·m at the steering wheel) and its assist's power (W). */
export interface SteerGroup { tires: number; power: number }

/** The driver's torque to turn the wheel one way (dir) with several racks or gears, each with its own assist. */
export const driverFor: (s: SteerSystem, groups: SteerGroup[], dir: number, omega: number, u: number) => number = engine('driverFor');

/** steerLimit with several racks or gears, each with its own assist. */
export const steerLimitBy: (s: SteerSystem, groups: SteerGroup[], u: number) => SteerLimit = engine('steerLimitBy');
