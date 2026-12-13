/**
 * Round 11, M4c: driver injury from the seat's motion — the Brinkley Dynamic Response Criterion (BDRC), as NASA uses it
 * for crew seats (Somers, Gohmert & Brinkley, NASA/TM-2013-217380-REV1, 2017: Equations 2–4, Tables 7–9).
 *
 * Each body axis is a spring and damper under the occupant, driven by the seat's acceleration A at the seat's critical
 * point (in the seat's own axes, rotating with it): δ̈ + 2ζωn δ̇ + ωn² δ = A(t), δ the body's compression (+ toward the
 * seat). Its dynamic response DR = ωn² δ / g; ωn and ζ change with the sign of δ (Table 8). The injury risk criterion
 * β(t) = √(Σ (DR / DRlim)²) over the three axes, against the limits of a risk level (Table 9); its most over the run is
 * the IRC, ≤ 1 at that level's risk (Table 7: low ≈ 0.5 %, medium ≈ 5 %, high ≈ 50 %). The vertical axis (eyeballs down)
 * is the Dynamic Response Index, the best backed by data: its risks come from USAF ejection seats' spinal injuries
 * (medium limit 18.0). The model is for an upright, belted occupant.
 *
 * A here is the acceleration the seat feels (what an accelerometer on it reads: its acceleration less gravity), so at
 * rest the spine carries 1 g (DR 1) and in free flight nothing; axes: x forward, y to the left, z up.
 */

export type Axis = 'x' | 'y' | 'z';
export const AXES: readonly Axis[] = ['x', 'y', 'z'];
/** Table 8: ωn (rad/s) and ζ for δ < 0 and δ > 0. */
const MODEL: Record<Axis, { neg: { wn: number; zeta: number }; pos: { wn: number; zeta: number } }> = {
  x: { neg: { wn: 56.0, zeta: 0.04 }, pos: { wn: 62.8, zeta: 0.2 } },
  y: { neg: { wn: 58.0, zeta: 0.07 }, pos: { wn: 58.0, zeta: 0.07 } },
  z: { neg: { wn: 47.1, zeta: 0.24 }, pos: { wn: 52.9, zeta: 0.224 } },
};
export type RiskLevel = 'low' | 'medium' | 'high';
/** Table 9: each level's DR limits (magnitudes) for δ < 0 and δ > 0. */
export const DR_LIMITS: Record<RiskLevel, Record<Axis, { neg: number; pos: number }>> = {
  low: { x: { neg: 28, pos: 35 }, y: { neg: 15, pos: 15 }, z: { neg: 13.4, pos: 15.2 } },
  medium: { x: { neg: 35, pos: 40 }, y: { neg: 20, pos: 20 }, z: { neg: 16.5, pos: 18.0 } },
  high: { x: { neg: 46, pos: 46 }, y: { neg: 30, pos: 30 }, z: { neg: 20.4, pos: 22.8 } },
};
/** Table 7: each level's approximate injury risk. */
export const RISK: Record<RiskLevel, string> = { low: '0.5 %', medium: '5 %', high: '50 %' };
const G = 9.81;

/** The model's state: each axis's compression (m) and its rate (m/s); null until the first step (it starts settled). */
export interface SpineState { d: [number, number, number]; dd: [number, number, number]; started: boolean }
export const newSpine = (): SpineState => ({ d: [0, 0, 0], dd: [0, 0, 0], started: false });

/**
 * One step of h seconds with the seat's felt acceleration A (m/s², x forward, y left, z up) held through it (the change of
 * the seat's velocity over the step ÷ h: a hard stop's impulse is kept whole). Exact for a constant A, with ωn and ζ by
 * the sign of δ at the step's start. The first step starts settled under A.
 */
export function spineStep(s: SpineState, A: [number, number, number], h: number): void {
  for (let k = 0; k < 3; k++) {
    const m = MODEL[AXES[k]!];
    if (!s.started) {
      const p = A[k]! >= 0 ? m.pos : m.neg;
      s.d[k] = A[k]! / (p.wn * p.wn); s.dd[k] = 0;
      continue;
    }
    const { wn, zeta } = s.d[k]! >= 0 ? m.pos : m.neg;
    const u0 = s.d[k]! - A[k]! / (wn * wn), v0 = s.dd[k]!;
    const a = zeta * wn, wd = wn * Math.sqrt(1 - zeta * zeta);
    const ex = Math.exp(-a * h), c = Math.cos(wd * h), sn = Math.sin(wd * h);
    const B = (v0 + a * u0) / wd;
    s.d[k] = A[k]! / (wn * wn) + ex * (u0 * c + B * sn);
    s.dd[k] = ex * (v0 * c - (a * B + u0 * wd) * sn);
  }
  s.started = true;
}

/** Each axis's dynamic response now (ωn² δ / g, with ωn by δ's sign). */
export const dynamicResponse = (s: SpineState): [number, number, number] =>
  [0, 1, 2].map((k) => { const m = MODEL[AXES[k]!], p = s.d[k]! >= 0 ? m.pos : m.neg; return (p.wn * p.wn * s.d[k]!) / G; }) as [number, number, number];

/** β against a level's limits, and the axis that gives the most of it (its DR and its limit, signed). */
export function riskCriterion(dr: [number, number, number], level: RiskLevel): { beta: number; axis: Axis; dr: number; limit: number } {
  let sum = 0, top = -1, axis: Axis = 'z', lim = 1;
  for (let k = 0; k < 3; k++) {
    const L = DR_LIMITS[level][AXES[k]!], l = dr[k]! >= 0 ? L.pos : -L.neg;
    const r = dr[k]! / l;
    sum += r * r;
    if (r * r > top) { top = r * r; axis = AXES[k]!; lim = l; }
  }
  return { beta: Math.sqrt(sum), axis, dr: dr[AXES.indexOf(axis)]!, limit: lim };
}

/** What an axis's response means for the driver, by its sign (y: + = the seat pushed to the left, the driver thrown right). */
export function injuryDirection(axis: Axis, dr: number): string {
  if (axis === 'z') return dr >= 0 ? 'down into the seat (the spine compressed)' : 'up out of the seat (against the belts)';
  if (axis === 'x') return dr >= 0 ? 'back into the seat' : 'forward into the belts';
  return dr >= 0 ? 'sideways, to the right' : 'sideways, to the left';
}
