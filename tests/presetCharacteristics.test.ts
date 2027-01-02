/**
 * Round 47 (the user: "check all the characteristics of the presets and see if they are reasonable … make them more
 * realistic"): each preset car's characteristics at ride height, against the usual for its class (MATH § *The preset
 * cars' characteristics*). The sample layouts they are scaled from have the kingpin upright and level pivots; each axle's
 * `tune` (carProfiles.ts) gives it the class's caster, trail, anti-dive and anti-squat, the struts' and the multilink's
 * roll centres off the ground, and takes out the bump steer the caster brought.
 */
import { describe, expect, it } from 'vitest';
import { boundValues, evaluateVehicle, reportVehicle, vehicleBounds } from '../src/core/optimize/vehicle';
import { useApp, type AppState } from '../src/app/store';
import { defaultLimits } from '../src/app/limitList';
import { buildVehicleProblem } from '../src/app/optimizer';
import { CAR_PROFILES, carProfileDesign } from '../src/app/carProfiles';
import { slow } from './slow';

const big = { text: '1e9', value: 1e9 }, small = { text: '-1e9', value: -1e9 };
/** Every characteristic a limit can hold, at ride height (a gentle turn, as carProfiles.test.ts: a mower can't hold 1 g). */
function measure(id: string): Record<string, number> {
  const design = carProfileDesign(id);
  const limits = defaultLimits().map((r) => ({ ...r, on: true, min: small, max: big }));
  const s = { ...useApp.getState(), ...design, vehicleOptimizer: { ...design.vehicleOptimizer, limits, lateralG: { text: '0.3', value: 0.3 }, brakingG: { text: '0', value: 0 } } } as unknown as AppState;
  const { problem } = buildVehicleProblem(s);
  const e = evaluateVehicle(problem, reportVehicle(problem, vehicleBounds(problem).x0).geometries)!;
  const out: Record<string, number> = {};
  for (const v of boundValues(problem, e)) if (v.value !== null) out[`${v.kind}${v.root ? ' ' + v.root : ''}`] = v.value;
  return out;
}

// [caster °, trail mm, anti-dive %, anti-squat %] aimed at (null: not the class's, or left as it was).
const AIMS: Record<string, [number, number | null, number | null, number | null]> = {
  road: [4.5, 22, null, null], ev: [4.5, 22, null, null], fsae: [5, 20, 15, 15], kart: [14, null, null, null],
  trophy: [10, 50, 10, null], supercar: [7, 25, 20, 25], mower: [3, null, null, null], pickup: [4, null, 10, null],
  utv: [8, 35, 10, 20], formula: [6, 20, 15, 20],
};

describe('the preset cars’ characteristics (round 47)', () => {
  it('each has its class’s caster, trail, anti-dive and anti-squat, little bump steer, and the roll centres above the ground', () => {
    for (const c of CAR_PROFILES) {
      const m = measure(c.id), [caster, trail, dive, squat] = AIMS[c.id]!;
      const at = (k: string) => m[k]!;
      expect(at('caster FL'), c.id).toBeCloseTo(caster, 1);
      if (trail !== null) expect(Math.abs(at('trail FL') - trail), c.id).toBeLessThan(1);
      else expect(at('trail FL'), c.id).toBeGreaterThan(5);
      if (dive !== null) expect(Math.abs(at('antiDive') - dive), c.id).toBeLessThan(0.5);
      if (squat !== null) expect(Math.abs(at('antiSquat') - squat), c.id).toBeLessThan(0.5);
      // (Bump steer: the most the wheel steers itself over the whole travel; the UTV's rear over 380 mm of it.)
      expect(at('bumpSteer FL'), c.id).toBeLessThan(0.35);
      if (m['bumpSteer RL'] !== undefined) expect(at('bumpSteer RL'), c.id).toBeLessThan(1.5);
      expect(at('kpi FL'), c.id).toBeLessThan(14);
      expect(at('rollCenter FL'), c.id).toBeGreaterThan(15);
      expect(at('rollCenter RL'), c.id).toBeGreaterThanOrEqual(0);
    }
  }, slow(300000));
  it('the struts’ and the multilink’s roll centres raised off the ground (50 and 60 mm)', () => {
    for (const id of ['road', 'ev']) expect(measure(id)['rollCenter FL']!, id).toBeCloseTo(50, 0);
    expect(measure('road')['rollCenter RL']!).toBeCloseTo(60, 0);
  }, slow(120000));
});
