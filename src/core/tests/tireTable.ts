/**
 * A tire's vertical force by wheel-center height and tilt, tabulated once per tire (moved from ride.ts in round 11,
 * M3b, for the world-frame model too), and the damping of a tire bottomed on its rim.
 */
import { localPatch } from '../tire/geometry';
import { tireForce } from '../tire/model';
import type { VehicleCorner } from '../vehicle/vehicle';
import { G } from './segments';

/** Tire tables already built, by tire (profile + force model): reused across runs (optimizers run many). */
const TABLES = new Map<string, (h0: number, tilt: number) => number>();

/**
 * Round 6: the damping (N·s/m) of a tire bottomed on its rim — from 85 % of its section height, eased in over 5 mm, up to
 * critical damping on its stiffness there with the corner's static load: a rim hit is close to inelastic.
 */
export function rimDamping(c: Pick<VehicleCorner, 'tire' | 'tireForceAt'>, h0: number, tilt: number, staticLoad: number): number {
  const R = c.tire.profile.radius, rim = c.tire.profile.rimRadius;
  if (!c.tireForceAt || !(R > rim) || !(staticLoad > 0)) return 0;
  const over = R - h0 - 0.85 * (R - rim);
  if (over <= 0) return 0;
  const k = (c.tireForceAt(h0 - 1, tilt) - c.tireForceAt(h0, tilt)) * 1000; // N/m
  return k > 0 ? Math.min(1, over / 5) * 2 * Math.sqrt((k * staticLoad) / G) : 0;
}

/** Vertical tire force vs wheel-center height above the ground and tilt, tabulated once per tire. */
export function tireTable(c: VehicleCorner): (h0: number, tilt: number) => number {
  const key = JSON.stringify([c.tire.profile, c.tire.model]);
  const hit = TABLES.get(key);
  if (hit) return hit;
  const fn = buildTireTable(c);
  if (TABLES.size > 32) TABLES.delete(TABLES.keys().next().value!);
  TABLES.set(key, fn);
  return fn;
}

function buildTireTable(c: VehicleCorner): (h0: number, tilt: number) => number {
  const R = c.tire.profile.radius;
  const hLo = R - 90, hHi = R + 2, dh = 0.5;
  const tLo = -0.2, tHi = 0.2, dtl = 0.025;
  const nh = Math.round((hHi - hLo) / dh) + 1, nt = Math.round((tHi - tLo) / dtl) + 1;
  const data = new Float64Array(nh * nt);
  for (let i = 0; i < nh; i++) {
    for (let j = 0; j < nt; j++) {
      const patch = localPatch(c.tire.profile, hLo + i * dh, tLo + j * dtl);
      data[i * nt + j] = patch.inContact ? tireForce(c.tire.model, c.tire.profile, patch).force : 0;
    }
  }
  return (h0, tilt) => {
    if (h0 >= hHi) return 0;
    const fi = Math.max(0, (h0 - hLo) / dh), fj = Math.min(nt - 1, Math.max(0, (tilt - tLo) / dtl));
    const i = Math.min(nh - 2, Math.floor(fi)), j = Math.min(nt - 2, Math.floor(fj));
    const a = Math.min(1, fi - i), b = fj - j;
    const v = (ii: number, jj: number) => data[ii * nt + jj]!;
    const f = (1 - a) * ((1 - b) * v(i, j) + b * v(i, j + 1)) + a * ((1 - b) * v(i + 1, j) + b * v(i + 1, j + 1));
    // Below the table (a huge deflection): keep the last slope so the tire still pushes back.
    return h0 >= hLo ? f : f + ((hLo - h0) / dh) * (v(0, j) - v(1, j));
  };
}

