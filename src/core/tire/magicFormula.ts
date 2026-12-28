/**
 * Official tire grip model: Magic Formula (Pacejka), a compact subset of MF 5.2 / 6.1 (docs/MATH.md
 * § Tire grip: Magic Formula). Steady-state force vs. slip for one tire:
 *
 *   F(s) = D · sin(C · atan(B·s − E·(B·s − atan(B·s)))) + S_V
 *
 *   lateral, s = slip angle α (rad):
 *     dfz = (Fz − Fz0)/Fz0,  dp = (p − p0)/p0
 *     D  = (pDy1 + pDy2·dfz)·(1 + ppy3·dp)·(1 − pDy3·γ²)·Fz          peak (load sensitivity, camber, pressure)
 *     K  = pKy1·Fz0·sin(2·atan(Fz / (pKy2·Fz0)))·(1 − pKy3·|γ|)·(1 + ppy1·dp)   cornering stiffness, N/rad
 *     C = pCy1,  B = K / (C·D),  E = pEy1 + pEy2·dfz (≤ 1)
 *     S_V = pVy3·γ·Fz                                                  camber thrust
 *   longitudinal, s = slip ratio κ:
 *     D = (pDx1 + pDx2·dfz)·(1 + ppx3·dp)·(1 − pDx3·γ²)·Fz,  K = pKx1·Fz,  C = pCx1,  E = pEx1
 *
 * γ is the inclination to the road (rad), signed so + leans the top of the wheel toward + force:
 * a wheel leaning into the turn gets camber thrust on top of its peak, one leaning out loses it.
 * With C ≥ 1 the peak is D (+ S_V); far past the peak the force falls to D·sin(C·π/2): the sliding
 * friction. Combined slip uses the friction ellipse (Fx/Dx)² + (Fy/Dy)² ≤ 1.
 *
 * The default coefficients are GENERIC (a plausible tire, not fitted to any real one).
 */

import { engine } from '../../sim/engine';
import type { TirModel } from './tir';

/** The tire grip model: the simple generic subset (editable) or a full model loaded from a `.tir` file. */
export type TireGrip = MFCoeffs | TirModel;
const isTir = (m: TireGrip): m is TirModel => (m as TirModel).kind === 'tir';
/** Nominal load of either model, N. */
export const nominalLoad = (m: TireGrip) => (isTir(m) ? m.fnomin : m.fz0);
/**
 * Round 18, S6b: the tire on a road with f × the grip (a varied road's slightly different surface): its friction —
 * the peak and the sliding force — × f, both ways, the stiffness unchanged. The simple model's μ terms (pDx1, pDx2,
 * pDy1, pDy2: μ = pD1 + pD2·dfz) × f; a .tir's friction scaling factors LMUX, LMUY × f. f = 1: the model itself.
 */
export function scaleGrip(m: TireGrip, f: number): TireGrip {
  if (f === 1 || !(f > 0)) return m;
  if (isTir(m)) return { ...m, p: { ...m.p, LMUX: (m.p.LMUX ?? 1) * f, LMUY: (m.p.LMUY ?? 1) * f } };
  return { ...m, pDx1: m.pDx1 * f, pDx2: m.pDx2 * f, pDy1: m.pDy1 * f, pDy2: m.pDy2 * f };
}

export interface MFCoeffs {
  /** Nominal load Fz0, N. */
  fz0: number;
  /** Nominal (reference) inflation pressure p0, kPa. */
  p0: number;
  // Lateral
  pCy1: number; pDy1: number; pDy2: number; pDy3: number; pEy1: number; pEy2: number;
  pKy1: number; pKy2: number; pKy3: number; pVy3: number; ppy1: number; ppy3: number;
  // Longitudinal
  pCx1: number; pDx1: number; pDx2: number; pDx3: number; pEx1: number; pKx1: number; ppx3: number;
}

/** Generic coefficients: a plausible tire, NOT fitted to any real tire. */
export const DEFAULT_MF: MFCoeffs = {
  fz0: 1000, p0: 83,
  pCy1: 1.3, pDy1: 1.0, pDy2: -0.1, pDy3: 12, pEy1: -0.5, pEy2: 0,
  pKy1: 22, pKy2: 1.7, pKy3: 0.5, pVy3: 1.0, ppy1: 0, ppy3: -0.1,
  pCx1: 1.5, pDx1: 1.05, pDx2: -0.1, pDx3: 5, pEx1: 0, pKx1: 20, ppx3: -0.1,
};

export interface MFInputs {
  /** Vertical load, N. */
  fz: number;
  /** Inclination to the road, rad (+ = top of the wheel leaning toward + force). */
  gamma?: number;
  /** Inflation pressure, kPa (omit = nominal). */
  pressure?: number;
}

/**
 * Inclination is held within ±GAMMA_MAX rad (≈ ±8.6°, the range the curves — and a .tir's peak table — are fitted
 * over). Past it their camber terms (grip ∝ 1 − p·γ², stiffness ∝ 1 − p·|γ|, camber thrust ∝ γ) run away: a car rolled
 * 20° up on its outside tires got a side force pointing the wrong way (round 5, rolling over).
 */
export const GAMMA_MAX = 0.15;

/** Lateral force at slip angle α (rad), N. */
export const mfLateral: (m: TireGrip, alpha: number, i: MFInputs) => number = engine('mfLateral');
/** Longitudinal force at slip ratio κ, N. */
export const mfLongitudinal: (m: TireGrip, kappa: number, i: MFInputs) => number = engine('mfLongitudinal');

export interface MFPeaks {
  /** Peak lateral force in the + direction (camber thrust included), N. */
  y: number;
  /** Peak longitudinal force, N. */
  x: number;
  /** Force far past the peak ÷ peak force: the sliding friction share (lateral, longitudinal). */
  slideY: number;
  slideX: number;
  /** Cornering stiffness (N/rad) and slip stiffness (N per unit slip). */
  ky: number;
  kx: number;
}

export const mfPeaks: (m: TireGrip, i: MFInputs) => MFPeaks = engine('mfPeaks');

/** Slip angle (rad) that gives lateral force fy, NaN beyond the peak. */
export const mfSlipAngle: (m: TireGrip, fy: number, i: MFInputs) => number = engine('mfSlipAngle');
/** Slip ratio that gives longitudinal force fx, NaN beyond the peak. */
export const mfSlipRatio: (m: TireGrip, fx: number, i: MFInputs) => number = engine('mfSlipRatio');

/** Peak slip angle (rad) and slip ratio: past these the tire slides. */
export const mfPeakSlips: (m: TireGrip, i: MFInputs) => { alpha: number; kappa: number } = engine('mfPeakSlips');
