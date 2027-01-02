/**
 * Round 47, B5: the known bad ideas limited in a new project (limitList.ts SAFE_LIMITS), the roll centre's up to the CG,
 * and every preset car inside them from the start (a new project shouldn't start out breaking one).
 */
import { describe, expect, it } from 'vitest';
import { boundValues, evaluateVehicle, reportVehicle, vehicleBounds } from '../src/core/optimize/vehicle';
import { useApp, baseDesign, defaultDesign, defaultVehicleOptimizerSetup, type AppState } from '../src/app/store';
import { SAFE_LIMITS, starterLimits, defaultLimits, endsOf, endsText } from '../src/app/limitList';
import { buildVehicleProblem } from '../src/app/optimizer';
import { CAR_PROFILES, carProfileDesign } from '../src/app/carProfiles';
import { serializeProject, importProject } from '../src/app/project';

/** Each known-bad-idea limit a car is past: `kind root value` (in a gentle turn, as carProfiles.test.ts: a mower can't hold 1 g). */
function past(design: ReturnType<typeof baseDesign>): string[] {
  const s = { ...useApp.getState(), ...design, vehicleOptimizer: { ...design.vehicleOptimizer, limits: starterLimits(), lateralG: { text: '0.3', value: 0.3 }, brakingG: { text: '0', value: 0 } } } as unknown as AppState;
  const { problem } = buildVehicleProblem(s);
  const e = evaluateVehicle(problem, reportVehicle(problem, vehicleBounds(problem).x0).geometries);
  if (!e) return ['the car could not be put together'];
  const bounds = new Map((problem.bounds ?? []).map((b) => [b.id, b]));
  return boundValues(problem, e).flatMap((v) => {
    const b = bounds.get(v.id);
    if (!b || v.value === null) return [];
    const out = (b.min !== undefined && v.value < b.min - 1e-9) || (b.max !== undefined && v.value > b.max + 1e-9);
    return out ? [`${v.kind} ${v.root ?? 'car'} ${v.value.toFixed(2)} (limit ${b.min ?? '−'}…${b.max ?? '−'})`] : [];
  });
}

describe('known bad ideas limited in a new project (round 47, B5)', () => {
  it('a new project has exactly these on, with their ends; the rest listed and off', () => {
    const rows = defaultVehicleOptimizerSetup().limits;
    const on = rows.filter((r) => r.on);
    expect(on.map((r) => r.kind).sort()).toEqual(SAFE_LIMITS.map((l) => l.kind).sort());
    for (const l of SAFE_LIMITS) {
      const r = on.find((x) => x.kind === l.kind)!;
      expect(r.min?.value).toBe(l.min);
      expect(r.max?.value).toBe(l.max);
      if (l.corners) expect(r.corners).toEqual(l.corners);
    }
    expect(rows.length).toBe(defaultLimits().length);
  });
  it('the roll centre is held below the CG, at the car’s CG height', () => {
    const rc = starterLimits().find((r) => r.kind === 'rollCenter' && r.on)!;
    expect(rc.toCg).toBe(true);
    expect(endsOf(rc)).toEqual([-Infinity, Infinity]);
    expect(endsOf(rc, 440)).toEqual([-Infinity, 440]);
    expect(endsText(rc)).toBe('below the CG');
    const d = baseDesign();
    const { problem } = buildVehicleProblem({ ...useApp.getState(), ...d } as unknown as AppState);
    const b = problem.bounds!.find((x) => x.kind === 'rollCenter')!;
    expect(b.max).toBe(d.vehicle.cgY.value);
  });
  it('kept in the file, and an older file without limits keeps none on', () => {
    const d = baseDesign();
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(d, 'x')))).design;
    expect(back.vehicleOptimizer.limits.find((r) => r.kind === 'rollCenter' && r.on)?.toCg).toBe(true);
    const f = JSON.parse(JSON.stringify(serializeProject(d, 'x'))) as { vehicleOptimizer: Record<string, unknown> };
    delete f.vehicleOptimizer.limits;
    expect(importProject(f).design.vehicleOptimizer.limits.some((r) => r.on)).toBe(false);
  });
  it('every preset car starts inside them', () => {
    const cars: [string, ReturnType<typeof baseDesign>][] = [['default', defaultDesign()], ...CAR_PROFILES.map((c): [string, ReturnType<typeof baseDesign>] => [c.id, carProfileDesign(c.id)])];
    const outside = cars.flatMap(([id, d]) => past(d).map((x) => `${id}: ${x}`));
    // (Round 47: the presets given their class's caster and the UTV's rear bump steer taken out (presetCharacteristics.test.ts);
    // B10: the default car is the FSAE one, so it is inside them too. The generic design underneath, one sample layout on
    // all four corners with its kingpin upright, has no caster: it isn't a car anyone starts from.)
    expect(outside).toEqual([]);
    expect(past(baseDesign())).toEqual(['caster FL 0.00 (limit 1…−)']);
  });
});
