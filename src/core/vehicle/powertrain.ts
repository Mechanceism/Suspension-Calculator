/**
 * Powertrain (round 4, F5): what the motor or engine can push the car with at each speed, through one gear.
 *
 * - **Electric**: full torque from standstill up to the speed where it reaches its peak power, then constant
 *   power, up to its most rpm (no clutch: one gear is how most electric cars are built).
 * - **Gas** (simple curve): torque rises from idle to its peak at `torqueRpm`, falls to the torque that gives the
 *   peak power at `powerRpm`, and the power eases to 95 % of its peak at the redline (`maxRpm`), where the
 *   limiter cuts it. Below `clutchRpm` the clutch slips (a centrifugal clutch, as on a kart): the engine is held
 *   there and its torque at that speed reaches the wheels.
 *
 * Force at the driven wheels = torque · ratio · efficiency ÷ loaded radius. Gears and shift points come later.
 */

import { engine } from '../../sim/engine';
export type PowertrainKind = 'electric' | 'gas';

export interface Powertrain {
  kind: PowertrainKind;
  /** Peak torque at the motor / crank, N·m, and peak power, kW. */
  peakTorque: number;
  peakPower: number;
  /** Electric: the motor's most rpm; gas: the redline (limiter). */
  maxRpm: number;
  /** Gas: rpm of the peak torque and of the peak power, idle, and where the clutch stops slipping. */
  torqueRpm?: number;
  powerRpm?: number;
  idleRpm?: number;
  clutchRpm?: number;
  /** Overall reduction, motor / crank to wheel (one gear). */
  ratio: number;
  /** Drivetrain efficiency, 0–1. */
  efficiency: number;
}

/** Torque at the motor / crank at this rpm, N·m (0 past the most rpm). */
export const motorTorque: (pt: Powertrain, rpm: number) => number = engine('motorTorque');

export interface WheelDrive {
  /** Most force the powertrain pushes the car with, N (at the driven wheels' contact patches). */
  force: number;
  /** Motor / engine rpm and its torque, N·m. */
  rpm: number;
  torque: number;
  /** Power it makes, kW. */
  power: number;
  /** Gas: the clutch is slipping (the engine held at the clutch rpm). */
  clutchSlip: boolean;
  /** Past the most rpm: the limiter (no push). */
  limited: boolean;
}

/** What the powertrain gives at a road speed `v` (m/s) on wheels of loaded radius `radius` (m). */
export const wheelDrive: (pt: Powertrain, v: number, radius: number) => WheelDrive = engine('wheelDrive');

/** The road speed at the most rpm (m/s): the top speed the gearing allows. */
export const rpmTopSpeed: (pt: Powertrain, radius: number) => number = engine('rpmTopSpeed');

/**
 * Top speed on the level: where the push equals the drag (½ ρ CdA v², `dragArea` = ½ ρ CdA) and rolling
 * resistance (`rolling`, N), or the most rpm — whichever comes first (m/s).
 */
export const topSpeed: (pt: Powertrain, radius: number, dragArea: number, rolling: number) => { v: number; by: 'rpm' | 'drag' } = engine('topSpeed');
