/**
 * Tire vertical force models (L4, docs/MATH.md § L4). Pressures in kPa, forces in N, lengths in mm.
 * 1 kPa = 0.001 N/mm².
 */
import { engine } from '../../sim/engine';
import type { LocalPatch, TireProfile } from './geometry';

/** Standard-atmosphere ambient pressure at altitude (m), kPa. */
export const ambientPressure: (altitudeM: number) => number = engine('ambientPressure');

export interface TireConditions {
  /** Gauge pressure the tire was set to, kPa. */
  readonly setPressure: number;
  /** Altitude (m) and temperature (°C) where the pressure was set. */
  readonly setAltitude: number;
  readonly setTemperature: number;
  /** Altitude (m) and temperature (°C) while driving. */
  readonly operatingAltitude: number;
  readonly operatingTemperature: number;
}

export type TireForceModel =
  | { readonly kind: 'stiffness'; /** N/mm */ readonly rate: number; /** Rated load (sidewall), N (round 5; absent: estimated). */ readonly ratedLoad?: number }
  | {
      readonly kind: 'gas';
      /** Round 5, the landing checks: the sidewall's maximum pressure (kPa gauge) and rated load (N); absent: not given. */
      readonly maxPressure?: number;
      readonly ratedLoad?: number;
      readonly conditions: TireConditions;
      /** Apply the air-volume change from the displaced volume (toggle). */
      readonly volumeChange: boolean;
      /** Fraction of the geometric displaced volume actually lost from the air volume (0–1). */
      readonly volumeFactor: number;
      /** Optional carcass/sidewall stiffness added on top of the air spring, N/mm. */
      readonly carcassRate?: number;
    };

export interface TireForce {
  force: number;
  /** Operating gauge pressure, kPa (gas model). */
  pressureGauge?: number;
  /** Air volume after deflection, mm³ (gas model). */
  airVolume?: number;
  /** Relative air-volume change, (V₂ − V₁)/V₁ (gas model). */
  volumeChangeRatio?: number;
}

/** Vertical tire force for a given patch. */
export const tireForce: (model: TireForceModel, profile: TireProfile, patch: LocalPatch) => TireForce = engine('tireForce');

/** Vertical tire stiffness at a load, N/mm (central difference on the back-solved height). */
export const tireRate: (model: TireForceModel, profile: TireProfile, tilt: number, load: number) => number = engine('tireRate');

export interface LoadedTire {
  /** Wheel center height above the ground that carries the load, mm. */
  centerHeight: number;
  patch: LocalPatch;
  result: TireForce;
  /** The load could not be carried before the ground reached the rim. */
  bottomedOut: boolean;
}

/**
 * Back-solve the wheel-center height at which the tire carries `load` (N), at axle tilt n·a.
 * Force decreases monotonically with height, so a bracketed bisection always converges.
 */
export const solveLoadedHeight: (model: TireForceModel, profile: TireProfile, tilt: number, load: number) => LoadedTire = engine('solveLoadedHeight');

/**
 * Set pressure with no load (gauge, kPa) from a pressure measured with the tire carrying `load` (N) at the
 * set conditions: the loaded tire's air volume is smaller, so its gauge reads higher than when it was
 * unloaded (p · V constant at the same temperature). Fixed-point on the gas model; the stiffness model
 * has no air, so the reading is returned as is.
 */
export function unloadedSetPressure(model: TireForceModel, profile: TireProfile, measuredGauge: number, load: number): number {
  if (model.kind !== 'gas' || !model.volumeChange || !(load > 0)) return measuredGauge;
  const c = model.conditions;
  const at = (p: number): TireForceModel => ({ ...model, conditions: { ...c, setPressure: p, operatingAltitude: c.setAltitude, operatingTemperature: c.setTemperature } });
  let p = measuredGauge;
  for (let i = 0; i < 30; i++) {
    const loaded = tireForce(at(p), profile, solveLoadedHeight(at(p), profile, 0, load).patch).pressureGauge ?? measuredGauge;
    const next = p + (measuredGauge - loaded);
    if (Math.abs(next - p) < 1e-6) return next;
    p = next;
  }
  return p;
}
