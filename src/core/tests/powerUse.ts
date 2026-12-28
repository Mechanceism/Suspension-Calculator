/**
 * What a planned test asks of the powertrain (round 4, F7), segment by segment and over the whole test:
 * walking each segment's planned speeds (constant acceleration per step), the drive force it needs
 * F = m a + ½ ρ C_d A v² + m g (sin grade + C_rr) where that is a push, and from it
 *  - the wheel torque (F · r, all driven wheels together) and wheel power (F · v),
 *  - with a powertrain: the motor / engine rpm and the torque it uses (F · r ÷ (ratio · η)),
 *  - where the car accelerates flat out, what limits it: the powertrain or the tires (time in each),
 *  - the power the motor would need for the tires to be the limit everywhere it accelerated flat out, at the
 *    speeds it drove: max (the tires' push at the driver's push · v) ÷ η.
 */
import { engineAsking } from '../../sim/engine';
import type { SegmentSpec } from './segments';
import type { PlanCar, SegmentPlan } from './plan';
import type { Powertrain } from '../vehicle/powertrain';

export interface PowerUse {
  /** Time and distance covered, s and m. */
  time: number;
  distance: number;
  /** Most wheel torque (N·m, all driven wheels together) and wheel power (kW) it asked for. */
  wheelTorque: number;
  wheelPower: number;
  /** With a powertrain: the most motor / engine rpm and the most torque it used (N·m), and its most power (kW). */
  rpm?: number;
  motorTorque?: number;
  motorPower?: number;
  /** Accelerating flat out: the time the powertrain was the limit, and the time the tires were (s). */
  powerLimited: number;
  gripLimited: number;
  /** Power at the motor (kW) for the tires to be the limit everywhere it accelerated flat out, at the speeds driven. */
  powerNeeded: number;
}

/**
 * `targets`: each segment's grip target (the driver's push) as planned; `radius`: the driven wheels' loaded
 * radius (m); `pt`: the powertrain (none: only the tires limit the drive).
 */
export const powerUse = (plans: SegmentPlan[], segments: SegmentSpec[], car: PlanCar, targets: number[], radius: number, pt?: Powertrain) =>
  ask(segments.map((sg, i) => ({ ...sg, plan: plans[i] })), car, targets, radius, pt);
const ask = engineAsking<(segments: SegmentSpec[], car: PlanCar, targets: number[], radius: number, pt?: Powertrain) => { segments: PowerUse[]; total: PowerUse }>('powerUse');
