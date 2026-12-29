/**
 * Round 10, L5: how fast each wheel turns, for the playback (the wheels turn by their own speed: a locked wheel stops,
 * a spinning one turns faster than the car goes). Realistic, not capped: at speed the wheels can look as if they turn
 * slowly or backwards, as on film.
 *
 * There is no wheel-rotation degree of freedom in the ride: each moment's tread speed (the wheel's surface speed,
 * ω · r) comes from the tire's state at that moment (vehicle.ts gripSummary):
 *  - gripping or sliding sideways: the wheel's ground speed × (1 + its slip ratio);
 *  - locked: 0;
 *  - ABS at its limit: about the peak slip (−10 % when the tire's curve doesn't give it);
 *  - wheelspin: with a powertrain, the wheel spins up until the powertrain's push at that tread speed falls to what the
 *    tire delivers sliding (push(v_w) = push(v) × delivered ÷ asked) — so a burnout from rest turns the engine's power
 *    into slip (v_w ≈ P ÷ F on the power curve) and the rev limit bounds it; without one, an estimate;
 *  - in the air: it keeps turning as it was, a braked one stops.
 * Angles add up over the run (rad, + = rolling forward).
 */
import { engine, engineAsking } from '../../sim/engine';
import type { CornerId, CornerGrip } from '../vehicle/vehicle';

/** A wheel at one moment. */
export interface WheelMoment {
  /** The wheel's speed over the ground (its centre, along the car), m/s. */
  ground: number;
  /** Rolling radius, m. */
  radius: number;
  /** The tire's grip state now (none: it rolls). */
  grip?: Pick<CornerGrip, 'state' | 'slipRatio' | 'deliverable' | 'shortfall'>;
  /** Tire load, N (under 25 N: in the air). */
  load: number;
  /** Brake force at the tire, N (< 0 braking). */
  brake: number;
}

/**
 * Tread speed of a spinning wheel (m/s): where the powertrain's push falls to what the tire delivers. `push(v)`: the
 * push at tread speed v (N, falling to 0 past the rev limit). Without one: the ground speed + 10 % + up to 15 m/s by
 * how far the ask is past the grip (an estimate: nothing bounds it but the tire).
 */
export const spinSpeed: (ground: number, delivered: number, asked: number, push?: ((v: number) => number) | null) => number = engineAsking('spinSpeed');

/** A wheel's tread speed now (m/s); `prev`: its tread speed a moment ago (a wheel in the air keeps it). */
export const treadSpeed: (w: WheelMoment, prev: number, push?: ((v: number) => number) | null) => number = engineAsking('treadSpeed');

/**
 * Each wheel's ground speed (m/s): the car's speed less (left) or plus (right) the yaw rate × half the track — the
 * inside wheels of a turn go slower. `yawRate`: rad/s, + turning left.
 */
export const wheelGroundSpeeds: (speed: number, yawRate: number, halfTrack: number) => Record<CornerId, number> = engine('wheelGroundSpeeds');
