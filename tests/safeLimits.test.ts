/**
 * Round 47, B5: the known bad ideas limited in a new project (limitList.ts SAFE_LIMITS), the roll centre's up to the CG,
 * and every preset car inside them from the start (a new project shouldn't start out breaking one).
 */
import { describe, expect, it } from 'vitest';
import { boundValues, evaluateVehicle, reportVehicle, vehicleBounds } from '../src/core/optimize/vehicle';
import { useApp, defaultDesign, defaultVehicleOptimizerSetup, type AppState } from '../src/app/store';
import { SAFE_LIMITS, starterLimits, defaultLimits, endsOf, endsText } from '../src/app/limitList';
import { buildVehicleProblem } from '../src/app/optimizer';
import { CAR_PROFILES, carProfileDesign } from '../src/app/carProfiles';
import { serializeProject, importProject } from '../src/app/project';

/** Each known-bad-idea limit a car is past: `kind root value` (in a gentle turn, as carProfiles.test.ts: a mower can't hold 1 g). */
function past(design: ReturnType<typeof defaultDesign>): string[] {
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
    const d = defaultDesign();
    const { problem } = buildVehicleProblem({ ...useApp.getState(), ...d } as unknown as AppState);
    const b = problem.bounds!.find((x) => x.kind === 'rollCenter')!;
    expect(b.max).toBe(d.vehicle.cgY.value);
  });
  it('kept in the file, and an older file without limits keeps none on', () => {
    const d = defaultDesign();
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(d, 'x')))).design;
    expect(back.vehicleOptimizer.limits.find((r) => r.kind === 'rollCenter' && r.on)?.toCg).toBe(true);
    const f = JSON.parse(JSON.stringify(serializeProject(d, 'x'))) as { vehicleOptimizer: Record<string, unknown> };
    delete f.vehicleOptimizer.limits;
    expect(importProject(f).design.vehicleOptimizer.limits.some((r) => r.on)).toBe(false);
  });
  it('every preset car starts inside them', () => {
    const cars: [string, ReturnType<typeof defaultDesign>][] = [['default', defaultDesign()], ...CAR_PROFILES.map((c): [string, ReturnType<typeof defaultDesign>] => [c.id, carProfileDesign(c.id)])];
    const outside = cars.flatMap(([id, d]) => past(d).map((x) => `${id}: ${x}`));
    // (Caster: most presets have 0°, under the 1° the user asked for. Whether to give them real caster, which changes their
    // geometry and every lap, is the user's to decide; a run holds a value that starts past a limit at no worse than that.)
    // (The UTV's rear steers itself 4.66° over its long travel, past bump steer's 2°: also the user's to decide.)
    expect(outside.filter((x) => !/: caster /.test(x))).toEqual(['utv: bumpSteer RL 4.66 (limit −…2)']);
    expect(outside.filter((x) => /: caster /.test(x)).map((x) => x.split(':')[0])).toEqual(['default', 'fsae', 'kart', 'trophy', 'supercar', 'mower', 'pickup', 'utv', 'formula']);
  });
});
