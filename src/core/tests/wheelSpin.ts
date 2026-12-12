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
import type { CornerId, CornerGrip } from '../vehicle/vehicle';

export const CORNERS: readonly CornerId[] = ['FL', 'FR', 'RL', 'RR'];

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

/** ABS holds a tire near its peak slip; this when the tire's curve gives none. */
export const ABS_SLIP = -0.1;
/** In the air below this load (N), as the ride's lift checks. */
export const AIR_LOAD = 25;

/**
 * Tread speed of a spinning wheel (m/s): where the powertrain's push falls to what the tire delivers. `push(v)`: the
 * push at tread speed v (N, falling to 0 past the rev limit). Without one: the ground speed + 10 % + up to 15 m/s by
 * how far the ask is past the grip (an estimate: nothing bounds it but the tire).
 */
export function spinSpeed(ground: number, delivered: number, asked: number, push?: ((v: number) => number) | null): number {
  const v0 = Math.max(0, ground);
  const over = asked > 1e-9 && delivered >= 0 ? Math.max(0, asked - delivered) / Math.max(asked, 1e-9) : 0;
  if (!push) return v0 * 1.1 + 15 * Math.min(1, over);
  const target = push(v0) * (1 - over);
  if (!(push(v0) > 0) || over <= 0) return v0 * 1.1;
  // Push falls with tread speed (power-limited, then 0 past the rev limit): bisect for push(v) = target.
  let lo = v0, hi = Math.max(v0 * 2, v0 + 10);
  for (let i = 0; i < 40 && push(hi) > target; i++) hi *= 2;
  if (push(hi) > target) return hi;
  for (let i = 0; i < 40; i++) {
    const mid = (lo + hi) / 2;
    if (push(mid) > target) lo = mid; else hi = mid;
  }
  return Math.max(v0 * 1.1, (lo + hi) / 2);
}

/** A wheel's tread speed now (m/s); `prev`: its tread speed a moment ago (a wheel in the air keeps it). */
export function treadSpeed(w: WheelMoment, prev: number, push?: ((v: number) => number) | null): number {
  if (w.load < AIR_LOAD) return w.brake < -1 ? 0 : prev;
  const g = w.grip;
  const k = (x: number) => (Number.isFinite(x) ? Math.max(-1, Math.min(1, x)) : 0);
  if (!g) return w.ground;
  switch (g.state) {
    case 'locked': return 0;
    case 'abs-limit': return w.ground * (1 + (Number.isFinite(g.slipRatio) && g.slipRatio < 0 ? k(g.slipRatio) : ABS_SLIP));
    case 'wheelspin': return spinSpeed(w.ground, g.deliverable, g.deliverable + g.shortfall, push);
    default: return w.ground * (1 + k(g.slipRatio));
  }
}

/**
 * Each wheel's ground speed (m/s): the car's speed less (left) or plus (right) the yaw rate × half the track — the
 * inside wheels of a turn go slower. `yawRate`: rad/s, + turning left.
 */
export function wheelGroundSpeeds(speed: number, yawRate: number, halfTrack: number): Record<CornerId, number> {
  const d = yawRate * halfTrack;
  return { FL: speed - d, RL: speed - d, FR: speed + d, RR: speed + d };
}

/** The wheels' angles over a run: step it each moment, read `angle` for a frame. */
export class WheelSpin {
  angle: Record<CornerId, number> = { FL: 0, FR: 0, RL: 0, RR: 0 };
  tread: Record<CornerId, number>;
  constructor(start = 0) { this.tread = { FL: start, FR: start, RL: start, RR: start }; }
  /** Advance by dt (s) with the wheels as they are now. */
  step(dt: number, wheels: Record<CornerId, WheelMoment>, push?: ((v: number) => number) | null) {
    for (const id of CORNERS) {
      const w = wheels[id];
      const v = treadSpeed(w, this.tread[id], push);
      this.tread[id] = v;
      if (dt > 0) this.angle[id] += (v / Math.max(w.radius, 0.05)) * dt;
    }
  }
  /** The angles now, for a frame (a copy). */
  snapshot(): Record<CornerId, number> { return { ...this.angle }; }
}
