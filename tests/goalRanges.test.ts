import { describe, expect, it } from 'vitest';
import { SAMPLE_LAYOUTS } from '../src/examples/sampleLayouts';
import { goalMiss, limitMiss, cornerGoalResiduals, sampleCorner, goalValue, optimizeCorner } from '../src/core/optimize/corner';
import { defaultDesign, pickDesign, EFFORT_FLOOR, type GoalSetting } from '../src/app/store';
import { bandOf, newRow, goalOf } from '../src/app/goalList';
import { serializeProject, importProject } from '../src/app/project';

// Round 12, N3: a goal can be a range (only outside counts), and a limit can have a lower limit (the user: *Effort
// at speed* went to 0 — then a hair steers the car).
const f = (v: number) => ({ text: String(v), value: v });

describe('goal ranges and lower limits (N3)', () => {
  it('a range counts only outside it; a limit only above it, or below its lower limit', () => {
    expect([goalMiss(5, 8, 4, 6), goalMiss(3, 8, 4, 6), goalMiss(7.5, 8, 4, 6)]).toEqual([0, -1, 1.5]);
    expect(goalMiss(5, 8)).toBe(-3); // no range: from the target
    expect([limitMiss(0, 8, 2), limitMiss(1, 8, 2), limitMiss(5, 8, 2), limitMiss(9, 8, 2), limitMiss(0, 8)]).toEqual([2, 1, 0, 1, 0]);
  });

  it('the optimizer stops at the near end of a range (a target would pull it all the way)', () => {
    const g = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
    const base = { geometry: g, droop: 40, bump: 40, samples: 9 };
    const s0 = sampleCorner(g, base)!;
    const kpi0 = goalValue('kpi', s0)!;
    expect(cornerGoalResiduals({ kind: 'kpi', target: kpi0 + 3, weight: 1, lo: kpi0 - 1, hi: kpi0 + 1 }, s0)).toEqual([0]);
    expect(Math.abs(cornerGoalResiduals({ kind: 'kpi', target: kpi0 + 3, weight: 1 }, s0)[0]!)).toBeGreaterThan(10);
    const variables = [{ point: 'ucaOut' as const, axis: 0 as const, lo: g.uca.out.x - 40, hi: g.uca.out.x + 40 }];
    const run = (goal: { lo?: number; hi?: number }) => {
      const r = optimizeCorner({ ...base, goals: [{ kind: 'kpi', target: kpi0 + 3, weight: 1, ...goal }], variables });
      return goalValue('kpi', sampleCorner(r.geometry, base)!)!;
    };
    expect(run({})).toBeCloseTo(kpi0 + 3, 1);
    const ranged = run({ lo: kpi0 + 1, hi: kpi0 + 5 });
    expect(ranged).toBeGreaterThan(kpi0 + 0.9);
    expect(ranged).toBeLessThan(kpi0 + 1.5);
  });

  it('the app hands the optimizer a range only when chosen, and effort at speed its lower limit (2 N·m by default)', () => {
    const eff = newRow('steeringEffort');
    expect(eff.lo?.value).toBe(EFFORT_FLOOR);
    expect(EFFORT_FLOOR).toBe(2);
    expect(bandOf('steeringEffort', eff)).toEqual({ lo: 2 });
    expect(bandOf('steeringEffort', { ...eff, lo: undefined })).toEqual({});
    expect(bandOf('parkingEffort', newRow('parkingEffort'))).toEqual({});
    const roll: GoalSetting = { ...newRow('roll'), lo: f(1.5), hi: f(0.8) };
    expect(bandOf('roll', roll)).toEqual({}); // not chosen
    expect(bandOf('roll', { ...roll, range: true })).toEqual({ lo: 0.8, hi: 1.5 });
    expect(bandOf('grip', { ...roll, range: true })).toEqual({}); // a goal that can't be a range
  });

  it('ranges and lower limits are saved; a removed lower limit stays removed; an older file gets the default', () => {
    const d = pickDesign(defaultDesign());
    const goals = [{ ...newRow('roll'), range: true, lo: f(0.8), hi: f(1.5) }, { ...newRow('steeringEffort'), lo: undefined }];
    const file = JSON.parse(JSON.stringify(serializeProject({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals } }, 'x')));
    expect(file.vehicleOptimizer.goals.find((g: { kind: string }) => g.kind === 'steeringEffort').lo).toBeNull();
    const back = importProject(file).design.vehicleOptimizer.goals;
    const roll = goalOf(back, 'roll')!;
    expect([roll.range, roll.lo?.value, roll.hi?.value]).toEqual([true, 0.8, 1.5]);
    expect(goalOf(back, 'steeringEffort')!.lo).toBeUndefined();
    // Format 60 (before N3): no lower limit saved → the default one (R3: the goal by kind, on, becomes a row).
    const old = JSON.parse(JSON.stringify(serializeProject(d, 'y')));
    old.formatVersion = 60;
    old.vehicleOptimizer.goals = { steeringEffort: { on: true, target: { text: '5', value: 5 }, weight: { text: '1', value: 1 } } };
    const r = importProject(old);
    expect(goalOf(r.design.vehicleOptimizer.goals, 'steeringEffort')!.lo?.value).toBe(2);
    expect(r.warnings).toContain('Upgraded from file format 60 to 61.');
  });
});
