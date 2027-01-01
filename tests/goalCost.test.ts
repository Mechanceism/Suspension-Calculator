import { describe, expect, it, vi } from 'vitest';
import { costText, designCost } from '../src/app/goalCost';
import { buildVehicleProblem } from '../src/app/optimizer';
import { newRow, type GoalRow } from '../src/app/goalList';
import { defaultDesign, type AppState } from '../src/app/store';
import { slow } from './slow';
import { estimateText } from '../src/app/testOptimize';

// (Engine jobs run on workers in the page; here the same call, in line.)
vi.mock('../src/sim/jobs', async (orig) => {
  const { vehicleMisses } = await import('../src/core/optimize/vehicle');
  return { ...(await orig<typeof import('../src/sim/jobs')>()), startJob: (name: string, args: { problem: never; xs: number[][] }) => {
    if (name !== 'vehicleMissesAt') throw new Error(name);
    return { done: Promise.resolve().then(() => args.xs.map((x) => vehicleMisses(args.problem, x))), cancel() {} };
  } };
});

const on = (kind: string): GoalRow => ({ ...newRow(kind as never), on: true } as GoalRow);

describe('round 41, T5: what judging a design costs', () => {
  it('the load states, each goal past them, and a pass of the points step', () => {
    const t = costText({ states: 87, base: 2300, goals: [{ name: 'Cornering limit', ms: 600 }, { name: 'Back to center', ms: 4 }, { name: 'Overshoot', ms: 3 }] }, 62, 12);
    expect(t).toBe('Judging one design takes about 2.9 s: the 87 load states 2.3 s, Cornering limit 600 ms, the other 2 goals next to nothing. A pass of the points step judges at least 66 designs (one a free value, 4 steps tried): about 17.4 s over 12 workers.');
    expect(costText({ states: 0, base: 15, goals: [] }, 10, 4)).toMatch(/^Judging one design takes about 15 ms: the car itself 15 ms\. /);
    // (The browser runs the points step on one worker.)
    expect(costText({ states: 87, base: 300, goals: [] }, 62, 1)).toMatch(/about 19\.8 s on one worker \(the browser; the desktop app uses them all\)\.$/);
  });
  it('measured on the car: one entry a goal, none below zero', async () => {
    const d = defaultDesign();
    const p = buildVehicleProblem({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals: [on('lateralLimit'), on('returnTime')], limits: [] } } as unknown as AppState).problem!;
    const c = (await designCost(p))!;
    expect(c.goals.map((g) => g.name)).toEqual(['Cornering limit', 'Back to center']);
    expect(c.base).toBeGreaterThan(0);
    expect(c.goals.every((g) => g.ms >= 0)).toBe(true);
  }, slow(60000));
});

describe('round 41, T4: how long the run may still take', () => {
  it('after a round: rounds about their mean; this one its rest; then one more a gain', () => {
    expect(estimateText([], 1, 0)).toBeNull();
    expect(estimateText([300_000, 360_000], 3, 0.25)).toBe('Rounds take about 5 min 30 s; this one about 4 min 8 s more. If it finds nothing more, the run ends with it (or goes on with wider ranges, when a point stopped at its range end); each round that gains adds about 5 min 30 s, at most 37 more.');
  });
});
