import { describe, expect, it, vi } from 'vitest';
import { optimizeCorner, cornerMisses, type CornerProblem, type GoalMisses } from '../src/core/optimize/corner';
import { optimizeVehicle, vehicleBounds, vehicleMisses, type VehicleProblem } from '../src/core/optimize/vehicle';
import { betterThan, changed, findInTheWay, goalRefs, linesOf, mustGuard, type Outcome } from '../src/app/inTheWay';
import { buildProblem, buildVehicleProblem } from '../src/app/optimizer';
import { chartOrder, lineMeta, missOf } from '../src/app/panels/GoalsChart';
import { relaxed, rowOfLine } from '../src/app/optimizeRuns';
import { newRow, type GoalRow } from '../src/app/goalList';
import { importProject, serializeProject } from '../src/app/project';
import { DEFAULT_WAY_CHECK, defaultDesign, useApp, type AppState } from '../src/app/store';

vi.setConfig({ testTimeout: 120_000 });
const f = (v: number) => ({ value: v, text: String(v) });
const row = (kind: string, target: number, more: Partial<GoalRow> = {}): GoalRow => ({ ...newRow(kind as never), target: f(target), ...more });
const design = (goals: GoalRow[]) => { const d = defaultDesign(); return { ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals, limits: [] } } as unknown as AppState; };
const cornerOf = (goals: GoalRow[]) => buildProblem(design(goals)).problem;
const carOf = (goals: GoalRow[]) => buildVehicleProblem(design(goals)).problem;

/** A car with few designs, a run going to the best of those it can get to: what each kind of answer comes from. */
const goalsOf = (levels: (string | undefined)[] = []) => ({ geometry: {}, variables: [], goals: ['kpi', 'scrubRadius', 'caster'].map((kind, i) => ({ kind, target: 0, weight: 1, ...(levels[i] ? { level: levels[i] } : {}) })) }) as unknown as CornerProblem;
function toy(designs: number[][], reach: (from: number) => number[], o: { ends?: boolean } = {}) {
  const misses = (x: number[]): GoalMisses => ({ goals: designs[x[0]!]!.map((m) => ({ miss: m, cost: (m * m) / 2 })), rest: 0 });
  const out = (i: number): Outcome => ({ goals: designs[i]!.map((m, k) => ({ kind: ['kpi', 'scrubRadius', 'caster'][k]!, target: 0, before: 9, after: m })), variables: [{ point: 'lbj', axis: 1, after: i, atLimit: !!o.ends }] });
  let runs = 0;
  const run = async (p: CornerProblem) => {
    runs++;
    const cost = (i: number) => p.goals.reduce((s, g, k) => s + g.weight * (g.level === 'first' ? 1e6 : 1) * Math.max(0, designs[i]![k]! - (g.level === 'first' ? 1 : 0)) ** 2, 0);
    return out(reach(p.from![0]!).reduce((a, b) => (cost(b) < cost(a) ? b : a)));
  };
  return { misses, out, run, runs: () => runs };
}
const all = (n: number) => () => Array.from({ length: n }, (_, i) => i);

describe('round 40: what is in a goal’s way', () => {
  it('one goal: named, with what the missed one reaches without it', async () => {
    const t = toy([[4, 4, 0], [0, 9, 0]], all(2));
    const steps: string[] = [];
    const r = await findInTheWay({ problem: goalsOf(), result: t.out(0), past: 3, lines: [0], run: t.run, misses: t.misses, onStep: (s) => steps.push(s.doing) });
    expect(r.findings).toHaveLength(1);
    expect(r.findings[0]).toMatchObject({ line: 0, what: 'goal', by: [{ line: 1, without: 0 }], first: [0, 9, 0] });
    expect(r.better).toBeNull();
    expect(steps[0]).toBe('putting it first');
  });
  it('several together: neither alone gives it way', async () => {
    // (Without scrub, caster still holds it; without caster, scrub does.)
    const t = toy([[4, 0, 0], [0, 9, 9]], all(2));
    const r = await findInTheWay({ problem: goalsOf(), result: t.out(0), past: 3, run: t.run, misses: t.misses });
    expect(r.findings[0]).toMatchObject({ line: 0, what: 'several', by: [{ line: 1, without: null }, { line: 2, without: null }] });
  });
  it('no goal: it says what the design is at the end of', async () => {
    const t = toy([[8, 0, 0], [7, 5, 0]], all(2), { ends: true });
    const r = await findInTheWay({ problem: goalsOf(), result: t.out(0), past: 3, run: t.run, misses: t.misses });
    expect(r.findings[0]!.what).toBe('else');
    expect(r.findings[0]!.ends).toHaveLength(1);
  });
  it('a run that stopped early: nothing is in the way, and the better design is offered', async () => {
    // From 0 only 1 (its KPI met, its scrub far out) can be got to; from 1, 2 as well, which meets all.
    const t = toy([[9, 1, 0], [0, 25, 0], [0, 0, 0]], (from) => (from === 0 ? [0, 1] : [1, 2]));
    const r = await findInTheWay({ problem: goalsOf(), result: t.out(0), past: 3, run: t.run, misses: t.misses });
    expect(r.findings[0]!.what).toBe('free');
    expect(linesOf(r.better!).map((l) => l.after)).toEqual([0, 0, 0]);
  });
  it('looks only at goals past the tolerance set, and stops when told', async () => {
    const t = toy([[2, 0, 0], [0, 9, 0]], all(2));
    const o = { problem: goalsOf(), result: t.out(0), run: t.run, misses: t.misses };
    expect((await findInTheWay({ ...o, past: 3 })).findings).toEqual([]);
    expect((await findInTheWay({ ...o, past: 1, stopped: () => true })).findings).toEqual([]);
    expect(t.runs()).toBe(0);
    expect((await findInTheWay({ ...o, past: 1 })).findings).toHaveLength(1);
  });
  it('compares designs level by level', () => {
    const m = (a: number, b: number): GoalMisses => ({ goals: [a, b, 0].map((x) => ({ miss: x, cost: (x * x) / 2 })), rest: 0 });
    const must = goalRefs(goalsOf(['must'])), same = goalRefs(goalsOf());
    expect(betterThan(m(0, 9), m(4, 0), must)).toBe(true);
    expect(betterThan(m(0, 9), m(4, 0), same)).toBe(false);
    expect(betterThan(m(1, 9), m(1, 9), same)).toBe(false);
    // (A smaller sum that shows nowhere, or that meets fewer goals, isn't offered.)
    expect(betterThan(m(9, 9), m(9.9, 9.9), same)).toBe(false);
    expect(betterThan(m(3, 3), m(0, 9), same)).toBe(false);
    expect(betterThan(m(0, 3), m(0, 9), same)).toBe(true);
  });

  it('for real: KPI, scrub radius and caster of the default corner', async () => {
    const p = cornerOf([row('kpi', 8), row('scrubRadius', 10), row('caster', 5)]);
    const r = optimizeCorner(p);
    const found = await findInTheWay({ problem: p, result: r as unknown as Outcome, past: 1, lines: [0], run: async (q) => optimizeCorner(q as CornerProblem) as unknown as Outcome, misses: (x) => cornerMisses(p, x) });
    expect(found.findings).toHaveLength(1);
    // Whatever it finds, a design offered is a better one by the goals as they are.
    if (found.better) expect(betterThan(cornerMisses(p, found.better.variables.map((v) => v.after))!, cornerMisses(p, r.variables.map((v) => v.after))!, goalRefs(p))).toBe(true);
  });
});

describe('round 40: levels', () => {
  const at = (p: CornerProblem, kind: string) => optimizeCorner(p).goals.find((g) => g.kind === kind)!.after!;
  // Two targets for one number: only one can be met.
  const two = (a: Partial<GoalRow>, b: Partial<GoalRow>) => cornerOf([row('caster', 4, a), row('trail', 60, b)]);
  it('a goal that must be met is, whatever the others weigh', () => {
    const p = two({ level: 'must' }, { weight: f(50) });
    expect(p.goals.map((g) => g.level)).toEqual(['must', undefined]);
    expect(Math.abs(at(p, 'caster') - 4)).toBeLessThan(0.13);
  });
  it('a goal only if possible costs the others nothing', () => {
    const alone = at(cornerOf([row('caster', 4)]), 'caster');
    expect(Math.abs(at(two({}, { level: 'ifPossible', weight: f(50) }), 'caster') - alone)).toBeLessThan(0.13);
  });
  it('one level for all is the search as it was', () => {
    const plain = optimizeCorner(two({}, {})), must = optimizeCorner(two({ level: 'must' }, { level: 'must' }));
    expect(must.variables.map((v) => v.after)).toEqual(plain.variables.map((v) => v.after));
  });
  it('the whole car takes them too, and the driving search turns down what breaks one', () => {
    const p = carOf([row('kpi', 8, { level: 'must' }), row('roll', 2)]);
    const refs = goalRefs(p), kpi = refs.find((r) => r.kind === 'kpi')!;
    expect(kpi.level).toBe('must');
    const { x0 } = vehicleBounds(p), r = optimizeVehicle(p), x = r.variables.map((v) => v.after);
    expect(vehicleMisses(p, x)!.goals[kpi.miss!]!.miss).toBeLessThan(1.2);
    const keeps = mustGuard(p, x, vehicleMisses);
    expect(keeps(x)).toBe(true);
    expect(vehicleMisses(p, x0)!.goals[kpi.miss!]!.miss).toBeGreaterThan(1.2);
    expect(keeps(x0)).toBe(false);
    // (None must be met: nothing is looked at.)
    const looked = vi.fn();
    expect(mustGuard(carOf([row('kpi', 8)]), x0, looked)(x0)).toBe(true);
    expect(looked).not.toHaveBeenCalled();
  });
  it('a problem changed for a check leaves the first as it was', () => {
    const p: VehicleProblem = carOf([row('roll', 2), row('kpi', 8)]), refs = goalRefs(p);
    const was = JSON.stringify(p.goals) + JSON.stringify(p.designGoals), kpi = refs.find((r) => r.kind === 'kpi')!;
    const q = changed(p, refs, { [kpi.line]: { level: 'first' } }, [1, 2]);
    expect(goalRefs(q).filter((r) => r.level === 'first').map((r) => r.line)).toEqual([kpi.line]);
    expect(q.from).toEqual([1, 2]);
    expect(JSON.stringify(p.goals) + JSON.stringify(p.designGoals)).toBe(was);
  });
});

describe('round 40: the chart and what can be done', () => {
  const line = (kind: string, target: number, after: number | null, more = {}) => ({ kind, target, before: null, after, ...more });
  it('puts the furthest off first, then the met ones, then those without a target', () => {
    const lines = [line('grip', 0, 1), line('kpi', 8, 8), line('caster', 5, 5.5), line('scrubRadius', 10, 40)];
    expect(chartOrder(lines, () => true)).toEqual([3, 2, 1, 0]);
  });
  it('measures a miss from a range’s nearer end', () => {
    const { aim } = lineMeta(line('caster', 5, 9, { lo: 4, hi: 6 }), true);
    expect([missOf(aim, 9), missOf(aim, 5), missOf(aim, 3)]).toEqual([3, 0, 1]);
  });
  it('asks for what was reached, and that is met', () => {
    expect(relaxed(row('kpi', 8), 9.163).target!.value).toBeCloseTo(9.16, 6);
    const r = relaxed(row('caster', 5, { range: true, lo: f(4), hi: f(6) }), 7.123);
    expect(r.lo!.value).toBe(4);
    expect(r.hi!.value).toBeGreaterThanOrEqual(7.123);
  });
  it('finds the list’s row behind a line', () => {
    const rows = [row('kpi', 8, { corners: ['RL', 'RR'] }), row('kpi', 9, { corners: ['FL', 'FR'] })];
    const links = { ...defaultDesign().links };
    expect(rowOfLine(line('kpi', 9, 9, { root: 'FL' }), true, [rows[1]!], links)?.id).toBe(rows[1]!.id);
    expect(rowOfLine(line('roll', 2, 2), false, rows, links)).toBeUndefined();
  });
});

describe('round 40: the project file', () => {
  it('keeps the levels and when to check; an older file has neither', () => {
    const g = [row('kpi', 8, { level: 'must' }), row('caster', 5, { level: 'ifPossible' }), row('trail', 20)];
    const s = design(g), wayCheck = { ...DEFAULT_WAY_CHECK, runs: 'always' as const, past: 5 };
    const file = JSON.parse(JSON.stringify(serializeProject({ ...s, vehicleOptimizer: { ...s.vehicleOptimizer, wayCheck } } as never, 'Levels')));
    const v = importProject(file).design.vehicleOptimizer;
    expect(v.goals.map((x) => x.level)).toEqual(['must', 'ifPossible', undefined]);
    expect(v.wayCheck).toEqual(wayCheck);
    expect(useApp.getState().vehicleOptimizer.wayCheck).toBeUndefined();
  });
});
