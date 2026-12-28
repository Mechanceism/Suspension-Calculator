/**
 * Contact-patch grip (L7): pressure distribution over the patch and load-sensitive rubber friction.
 *
 * Pressure. The air carries load uniformly (gauge pressure over the patch); the carcass and belt
 * carry load where the tire is pushed in most. A share β of the load follows the local deflection
 * δ (how far the undeformed tire would sink below the ground at that point, a Winkler foundation),
 * the rest is spread evenly:
 *
 *   p(x) = (1 − β)·Fz / A  +  β·Fz·δ(x) / ∫δ dA
 *
 * A level wheel gives a fairly even pressure; an inclined wheel gives a wedge of δ, so one shoulder
 * carries much more pressure than the other.
 *
 * Friction. Rubber friction falls as contact pressure rises (load sensitivity):
 *
 *   μ(p) = μ_ref · (p / p_ref)^(−n)        friction capacity  F = ∫ μ(p)·p dA
 *
 * Because p^(1−n) is concave, for a given load F is highest when the pressure is even and the area
 * large. So "largest contact area, then highest friction" falls out of one number. This is a
 * placeholder model until real tire data is available: μ_ref, p_ref, n and β are user inputs.
 * It does not include camber thrust (most tires peak at slightly negative inclination); use the
 * inclination goal for that.
 */
import { engine } from '../../sim/engine';
import type { Vec3 } from '../math/vec3';
import type { Ground, TireProfile } from './geometry';

export interface GripModel {
  /** Friction coefficient at the reference pressure. */
  muRef: number;
  /** Reference contact pressure, kPa. */
  pRef: number;
  /** Load-sensitivity exponent n (0 = none; rubber is typically 0.1–0.3). */
  sensitivity: number;
  /** Share of the load carried in proportion to local deflection (0 = even pressure, 1 = all). */
  carcassShare: number;
}

export const DEFAULT_GRIP: GripModel = { muRef: 1.0, pRef: 100, sensitivity: 0.2, carcassShare: 0.5 };

export interface PatchGrip {
  /** Contact area, mm². */
  area: number;
  /** Friction capacity (largest horizontal force the patch can carry), N. */
  capacity: number;
  /** Effective friction coefficient = capacity / load. */
  mu: number;
  /** Mean and peak contact pressure, kPa. */
  pMean: number;
  pMax: number;
  /** Pressure-weighted center across the tread (+ outboard), mm from the tire center plane. */
  pressureCenterS: number;
}

/**
 * Grip of a tire carrying `load` (N) with its center at `center` and outboard spin axis `spinAxis`,
 * against `ground`. The geometry sets the patch shape; the load scales the pressures.
 */
export const patchGrip: (center: Vec3, spinAxis: Vec3, ground: Ground, p: TireProfile, load: number, m: GripModel, nS?: number, nT?: number) => PatchGrip = engine('patchGrip');
