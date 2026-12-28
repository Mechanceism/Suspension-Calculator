/**
 * Handling over time (Phase C; docs/MATH.md § Tests, Phase C): the pieces the world driver (worldDriver.ts) and the world
 * model's read-back (world.ts) share — the car's steering table (each wheel's road-wheel angle vs rack travel, from its
 * own steering kinematics, so Ackermann / anti-Ackermann is in it; the rack stops at its limit), the driver's hands
 * (`steerStep`: a steering lag and a rate limit toward the command), the path ahead (`pathOffset`) and the grip rule (a
 * tire past its peak slip angle slides). Round 11, M3f2: the old planar handling model (the car's lateral velocity, yaw
 * rate and path errors on top of the old road-frame ride model, with its own driver) is gone with that model.
 */
import { engine, engineAsking } from '../../sim/engine';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { CornerId } from '../vehicle/vehicle';

/** Road-wheel angle of each wheel vs rack travel (from the steering kinematics, at ride height). */
export interface SteerTable {
  /** Rack travel samples, mm (left corner's rack input), from −limit to +limit. */
  rack: number[];
  /** Each wheel's heading change, rad (+ = front of the wheel toward the left). */
  wheel: Record<CornerId, number[]>;
  /** Effective steer angle: mean steered front angle − mean steered rear angle, rad. */
  eff: number[];
  limit: number;
  /** No steered wheels (or the rack doesn't turn them). */
  none: boolean;
  /** No steering data: the front wheels take the commanded angle, no limit. */
  ideal: boolean;
}

export const steerTable: (p: VehicleProblem, asm: AssembledVehicle) => SteerTable = engine('steerTable');

/** Rack travel (mm) for an effective steer angle, clamped to the limit; atLock when it needs more. */
export const rackFor: (t: SteerTable, eff: number) => { rack: number; needed: number; atLock: boolean } = engine('rackFor');

/** The effective steer angle (rad) at a rack travel; without steering data, the angle asked. */
export const effAt: (t: SteerTable, rack: number, effIdeal: number) => number = engine('effAt');

/** Lateral offset of the path D metres ahead, in the frame of its tangent here (m, + left). */
export const pathOffset: (kappaAt: (s: number) => number, s: number, D: number) => number = engineAsking('pathOffset');

export interface DriverSpec {
  /** Preview time, s (default 0.7). */
  preview?: number;
  /** Steering lag, s (default 0.05). */
  lag?: number;
  /** Most road-wheel steering rate, rad/s (default 0.9 ≈ 50°/s). */
  rate?: number;
}

