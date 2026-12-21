import { describe, expect, it } from 'vitest';
import { defaultDesign, type AppState } from '../src/app/store';
import { newRow } from '../src/app/goalList';
import { buildVehicleProblem as buildVehicleProblem0 } from '../src/app/optimizer';
import { onlyPicked } from './onlyPicked';
import { TEST_PRESETS } from '../src/app/tests';
import { evaluateVehicle, vehicleObjective } from '../src/core/optimize/vehicle';
import { slow } from './slow';
// Round 18, S1: written when only the picked coordinates were free.
const buildVehicleProblem = (s: Parameters<typeof buildVehicleProblem0>[0], o?: Parameters<typeof buildVehicleProblem0>[1]) => buildVehicleProblem0(onlyPicked(s), o);

// Round 4 (F3): the tests optimizer's *Improve* goal (Test reserve) is one residual per test state, the worst
// states counting most — it had fallen into the generic "maximize" goals (one ratio to the start), where a 1 %
// lower grip use weighed less than the keep-close term for a few mm, so each round stalled after a tiny step.
describe('Test reserve goal: per state', () => {
  it('one residual per state: √weight · worst grip use ÷ 5 %', () => {
    const d = defaultDesign();
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 'b' };
    d.tests = [t];
    d.vehicleOptimizer = { ...d.vehicleOptimizer, caseSource: 'b', ranges: {}, goals: [newRow('testReserve')] };
    const p = buildVehicleProblem(d as unknown as AppState).problem;
    expect(p.goals.map((g) => g.kind)).toEqual(['testReserve']);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
    const e = evaluateVehicle(p, geoms)!;
    expect(e.cases.length).toBeGreaterThan(10);
    const r = vehicleObjective(p).residuals([])!;
    const w = Math.sqrt(p.goals[0]!.weight);
    const want = e.cases.map((c) => (w * Math.sqrt(c.weight) * (c.result.grip?.maxUtilization ?? 1)) / 0.05);
    for (let i = 0; i < want.length; i++) expect(r[i]!).toBeCloseTo(want[i]!, 3); // the solver's tolerance (warm-started)
    // Its cost is far above the old single ratio's ½ · 1², so geometry that lowers grip use is worth moving for.
    expect(0.5 * want.reduce((a, v) => a + v * v, 0)).toBeGreaterThan(50);
  }, slow(120000));
});
