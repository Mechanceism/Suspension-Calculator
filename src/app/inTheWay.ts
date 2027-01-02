/**
 * Round 40 (the user: "goals could be limiting, restricting, or halting other goals from reaching their targets. Is there a
 * way to detect that a goal is doing this"): what keeps a goal from its target after a run. No guessing — each answer is a
 * run of the optimizer:
 *
 *  1. The missed goal put first, above all others, from the result. If even that doesn't get it there, no goal is in its
 *     way: a limit, the end of a range, or something locked is.
 *  2. The goals that got worse for it are the suspects: each is left out in turn. One is in the way if the missed goal
 *     gets there without it.
 *  3. From every design found that way the search goes on with all the goals as they are. A run can stop early, in a place
 *     where every small step is worse (measured: KPI and scrub radius looked at odds and both could be met): then there is
 *     a better design, and it is kept to be offered.
 *
 * The runs are given in, so the same logic serves the Corner, Whole car and Tests optimizers (and the tests of it).
 */
import type { CornerProblem, GoalLevel, GoalMisses, Want } from '../core/optimize/corner';
import { GOAL_META } from '../core/optimize/corner';
import { VEHICLE_GOAL_META, type ActiveBound, type VehicleProblem } from '../core/optimize/vehicle';
import type { CornerId } from '../core/vehicle/vehicle';

export type OptimizerProblem = CornerProblem | VehicleProblem;
export const isCarProblem = (p: OptimizerProblem): p is VehicleProblem => 'designs' in p;

/** A goal's row in a report: its numbers before and after. */
export interface GoalLine { kind: string; target: number; before: number | null; after: number | null; lo?: number; hi?: number; corners?: CornerId[]; root?: CornerId; want?: Want; inside?: number }
/** What a run answers, as far as this needs it. */
export interface Outcome {
  goals: GoalLine[]; designGoals?: GoalLine[];
  variables: { root?: CornerId; point: string; axis: number; after: number; atLimit: boolean }[];
  atBounds?: ActiveBound[];
}
export const linesOf = (o: Pick<Outcome, 'goals' | 'designGoals'>): GoalLine[] => [...o.goals, ...(o.designGoals ?? [])];
export const placeOf = (o: Pick<Outcome, 'variables'>): number[] => o.variables.map((v) => v.after);

/** A goal of the problem, by its line in the report. */
export interface GoalRef {
  line: number; kind: string; root?: CornerId; level: GoalLevel;
  /** Its place in the engine's misses (only goals of a weight are there). */
  miss: number | null;
  /** It has a target (not as much or as little as possible). */
  aims: boolean;
  from: { list: 'goals' | 'designGoals'; i: number };
}
const aims = (kind: string, own: boolean) => {
  const m = own ? GOAL_META[kind as keyof typeof GOAL_META] : VEHICLE_GOAL_META[kind as keyof typeof VEHICLE_GOAL_META];
  return !m.maximize && !('minimize' in m && m.minimize) && kind !== 'testReserve';
};
/** The goals in the report's order: the car's as listed, then each design's own, design by design. */
export function goalRefs(p: OptimizerProblem): GoalRef[] {
  const car = isCarProblem(p), own = car ? p.designGoals ?? [] : [];
  const roots = [...new Set(own.map((d) => d.root))];
  const list = [
    ...p.goals.map((g, i) => ({ g, root: undefined as CornerId | undefined, from: { list: 'goals' as const, i } })),
    ...roots.flatMap((root) => own.flatMap((d, i) => (d.root === root ? [{ g: d.goal, root: root as CornerId | undefined, from: { list: 'designGoals' as const, i } }] : []))),
  ];
  let n = 0;
  return list.map(({ g, root, from }, line) => ({
    line, kind: g.kind, ...(root ? { root } : {}), level: g.level ?? 'normal', miss: g.weight > 0 ? n++ : null, aims: aims(g.kind, !car || !!root), from,
  }));
}
/**
 * The most steps a check's run takes a level (the optimizer's own takes 40 to 60). Measured on two cases (anti angle against
 * anti-dive; six kinematic goals with a run stopped early): 8, 15 and 40 steps found the same goals in the way and the same
 * better design, in 23–38, 43–46 and 54–78 s. The design offered is then run on to its end.
 */
const CHECK_STEPS = 12;
/** The problem with some goals changed, searched from `from`. */
export function changed<P extends OptimizerProblem>(p: P, refs: readonly GoalRef[], how: Record<number, { weight?: number; level?: GoalLevel }>, from: number[]): P {
  const at = (list: 'goals' | 'designGoals', i: number) => { const r = refs.find((q) => q.from.list === list && q.from.i === i); return r ? how[r.line] ?? {} : {}; };
  const q = { ...p, goals: p.goals.map((g, i) => ({ ...g, ...at('goals', i) })), from, maxIterations: Math.min(p.maxIterations ?? CHECK_STEPS, CHECK_STEPS) };
  return (isCarProblem(p) && p.designGoals ? { ...q, designGoals: p.designGoals.map((d, i) => ({ ...d, goal: { ...d.goal, ...at('designGoals', i) } })) } : q) as P;
}

/** Within this many tolerances a goal is met (a goal held at its tolerance has a little slack). */
const MET = 1.2;
const LEVELS: GoalLevel[] = ['first', 'must', 'normal', 'ifPossible'];
/**
 * Whether `a` is a better design than `b` by the goals as they are: level by level, in order. Of every level but the last
 * only what is past a tolerance counts (within it a goal is met); of the last, what the search itself goes by. It must show:
 * a goal closer or further by a tolerance, and at the level that decides no fewer goals met.
 */
export function betterThan(a: GoalMisses, b: GoalMisses, refs: readonly GoalRef[]): boolean {
  const on = refs.filter((r) => r.miss !== null), levels = LEVELS.filter((l) => on.some((r) => r.level === l));
  const cost = (m: GoalMisses, level: GoalLevel, last: boolean) => on.filter((r) => r.level === level)
    .reduce((s, r) => { const g = m.goals[r.miss!]!; return s + (last ? g.cost : g.miss > MET ? g.cost : 0); }, last ? m.rest : 0);
  if (!on.some((r) => Math.abs(a.goals[r.miss!]!.miss - b.goals[r.miss!]!.miss) > 1)) return false;
  const met = (m: GoalMisses, level: GoalLevel) => on.filter((r) => r.level === level && r.aims && m.goals[r.miss!]!.miss <= 1).length;
  for (const [i, l] of levels.entries()) {
    const last = i === levels.length - 1, x = cost(a, l, last), y = cost(b, l, last);
    if (Math.abs(x - y) > Math.max(0.5, 0.02 * Math.max(x, y))) return x < y && met(a, l) >= met(b, l);
  }
  return false;
}

/**
 * The Tests optimizer's driving search picks designs by how they drive, not by the goals: it turns down a try that takes a
 * goal that must be met (not the tests' own, which the driving judges) out of its tolerance, or further out than at `x0`.
 */
export function mustGuard(p: VehicleProblem, x0: number[], misses: (p: VehicleProblem, x: number[]) => GoalMisses | null): (x: number[]) => boolean {
  const must = goalRefs(p).filter((r) => r.level === 'must' && r.miss !== null && r.aims && !r.kind.startsWith('test'));
  const at0 = must.length ? misses(p, x0) : null;
  if (!at0) return () => true;
  return (x) => { const m = misses(p, x); return !!m && must.every((r) => m.goals[r.miss!]!.miss <= Math.max(MET, at0.goals[r.miss!]!.miss + 0.05)); };
}

/** What is in a goal's way. */
export interface Finding {
  /** The goal's line in the report. */
  line: number;
  /**
   * `free`: nothing — the run had stopped early, and the better design meets it. `goal`: each of `by` alone. `several`:
   * those of `by` together. `else`: no goal.
   */
  what: 'free' | 'goal' | 'several' | 'else';
  /** The goals in the way, and what the missed goal reaches without each. */
  by: { line: number; without: number | null }[];
  /** With the goal put first: every line's value. */
  first: (number | null)[];
  /** `else`: the limits it's at, and the free values at the end of their ranges. */
  bounds: ActiveBound[];
  ends: Outcome['variables'];
}
export interface WayFound<R extends Outcome> { findings: Finding[]; /** A better design than the run's, by the goals as they are. */ better: R | null; }
/** `phase` of `phases`: where in the goal's check (X7: the bar); `run`: which of the check's runs this is (from 1). */
export interface WayStep { line: number; n: number; of: number; doing: string; phase?: number; phases?: number }

/**
 * Looks for what is in the way of the goals in `lines` (none given: every goal past `past` tolerances, the first level's
 * and the furthest first). `run`: the optimizer; `misses`: how far off the goals are at a place, by the problem as it is.
 */
export async function findInTheWay<P extends OptimizerProblem, R extends Outcome>(o: {
  problem: P; result: R; lines?: number[] | null; past: number;
  run: (p: P) => Promise<R>; misses: (x: number[]) => GoalMisses | null;
  onStep?: (s: WayStep) => void; onFound?: (f: WayFound<R>) => void; stopped?: () => boolean;
}): Promise<WayFound<R>> {
  const { problem, run } = o, refs = goalRefs(problem), stopped = o.stopped ?? (() => false);
  const found: WayFound<R> = { findings: [], better: null };
  type Design = { r: R; x: number[]; m: GoalMisses };
  const judge = (r: R): Design | null => { const x = placeOf(r), m = o.misses(x); return m && { r, x, m }; };
  const at = async (how: Record<number, { weight?: number; level?: GoalLevel }>, from: number[]) => (stopped() ? null : judge(await run(changed(problem, refs, how, from))));
  let base = judge(o.result);
  if (!base) return found;
  const off = (d: Design, r: GoalRef) => (r.miss === null ? 0 : d.m.goals[r.miss]!.miss);
  const todo = (o.lines ?? refs.filter((r) => r.aims && off(base!, r) > Math.max(MET, o.past))
    .sort((a, b) => LEVELS.indexOf(a.level) - LEVELS.indexOf(b.level) || off(base!, b) - off(base!, a)).map((r) => r.line))
    .map((l) => refs[l]!).filter((r) => r && r.miss !== null);
  for (const [n, goal] of todo.entries()) {
    if (stopped()) break;
    const say = (doing: string, phase = 0) => o.onStep?.({ line: goal.line, n: n + 1, of: todo.length, doing, phase, phases: 3 });
    const none = { line: goal.line, by: [], bounds: [], ends: [], first: [] };
    const miss = off(base, goal);
    // (Met by the better design found for another goal.)
    if (miss <= MET) { found.findings.push({ ...none, what: 'free' }); o.onFound?.({ ...found }); continue; }
    const there = (d: Design) => off(d, goal) <= Math.max(MET, 0.5 * miss);

    say('putting it first');
    const first = await at({ [goal.line]: { level: 'first' } }, base.x);
    if (!first) { if (stopped()) break; continue; }
    const start: Design = base;
    const worse = refs.filter((r) => r !== goal && r.miss !== null && off(first, r) - off(start, r) > 0.5)
      .sort((a, b) => (off(first, b) - off(start, b)) - (off(first, a) - off(start, a))).slice(0, 2);

    say(worse.length ? `leaving out the goal${worse.length > 1 ? 's' : ''} it costs` : 'going on from there', 1);
    const [back, ...without] = await Promise.all([at({}, first.x), ...worse.map((r) => at({ [r.line]: { weight: 0 } }, start.x))]);
    const by = worse.flatMap((r, i) => { const d = without[i]; return d && there(d) ? [{ r, d }] : []; });
    if (stopped()) break;
    if (by.length) say('putting them back', 2);
    const again = await Promise.all(by.map((b) => at({}, b.d.x)));
    for (const d of [back, ...again]) if (d && betterThan(d.m, base.m, refs)) { base = d; found.better = d.r; }
    if (stopped()) break;

    const value = (d: Design, line: number) => linesOf(d.r)[line]?.after ?? null;
    const said = { ...none, first: refs.map((r) => value(first, r.line)) };
    if (off(base, goal) <= MET) found.findings.push({ ...said, what: 'free' });
    else if (by.length) found.findings.push({ ...said, what: 'goal', by: by.map((b) => ({ line: b.r.line, without: value(b.d, goal.line) })) });
    else if (there(first)) found.findings.push({ ...said, what: 'several', by: worse.map((r) => ({ line: r.line, without: null })) });
    else found.findings.push({ ...said, what: 'else', bounds: first.r.atBounds ?? [], ends: first.r.variables.filter((v) => v.atLimit) });
    o.onFound?.({ ...found });
  }
  return found;
}
