/**
 * Round 40, X11 (the user: the goals left unmet on the tests "I don't necessarily want it tied ONLY to the time. Perhaps a
 * user isn't racing and has no care for it … make the 'sacrifice' able to be more than just time"): the Tests optimizer
 * keeps a move when it is better by the goal list, level by level — not by the tests' score alone, which left every goal
 * that cost a little lap time unmet (the user's run: rounds 3–7 "no step better: undone").
 *
 * What is compared, in order:
 *  1. the tests' Fails (the pass rules always come first);
 *  2. the goals that must be met (and *Test time* / *Test reserve* when set to Must);
 *  3. the score: the tests' own (time and reserve at their weights, grip over the limit, the ride) plus the normal goals'
 *     points;
 *  4. the goals *If possible* (and the tests' rows set so), only where the score is no worse.
 *
 * The exchange rate: a goal off by one tolerance step (how near counts as met) counts as 1 % of the tests' time, at the
 * weights set (GOAL_POINT). A goal with no target (as much / as little as possible): 1 % of its value at the start.
 */
import { GOAL_META, type GoalLevel, type GoalMisses } from '../core/optimize/corner';
import { VEHICLE_GOAL_META, vehicleBounds, type VehicleProblem } from '../core/optimize/vehicle';
import { startJob } from '../sim/jobs';
import { POOL_SIZE } from './workerPool';
import { goalRefs, type GoalRef } from './inTheWay';
import { goalOf, TEST_KINDS, type GoalRow } from './goalList';

/** Points for a goal off by one tolerance step (1 point = 1 % of the tests' time at weight 1). */
export const GOAL_POINT = 1;
/** The rate in use (a trial or a test can change it; GOAL_POINT otherwise). */
export const goalTradeRate = { points: GOAL_POINT };
/** Differences this small in the Must and If-possible levels count as none (points). */
const LEVEL_EPS = 0.05;

/** One goal's share of the points: its name, how far off it is (tolerance steps, or % past its start) and its points. */
export interface GoalShare { key: string; name: string; off: number; points: number; level: GoalLevel; aims: boolean }
export interface GoalPoints { must: number; normal: number; ifPossible: number; each: GoalShare[] }
export const NO_POINTS: GoalPoints = { must: 0, normal: 0, ifPossible: 0, each: [] };

/** A design judged: `score` (level 3, what is graphed and logged), the Fails, and the other two levels. */
export interface Judged { score: number; fails: number; must: number; ifPossible: number; goals: GoalShare[] }

/** The goals that count here: those of a weight, not the tests' own (the runs stand for those). */
export function countedGoals(p: VehicleProblem): GoalRef[] {
  return goalRefs(p).filter((r) => r.miss !== null && !(TEST_KINDS as readonly string[]).includes(r.kind));
}
const keyOf = (r: GoalRef) => `${r.kind}.${r.root ?? ''}.${r.from.list}.${r.from.i}`;
const goalOfRef = (p: VehicleProblem, r: GoalRef) => (r.from.list === 'goals' ? p.goals[r.from.i] : p.designGoals?.[r.from.i]?.goal);

/** The first value of each goal without a target (a run's start): the 1 % it is measured by. */
export type StartMisses = Map<string, number>;

/**
 * The points of the goals at a place, level by level. `starts`: each target-less goal's miss at the run's start (filled
 * here the first time). Null misses: the car can't be solved there.
 */
export function goalPoints(p: VehicleProblem, m: GoalMisses | null, starts: StartMisses): GoalPoints | null {
  if (!m) return null;
  const out: GoalPoints = { must: 0, normal: 0, ifPossible: 0, each: [] };
  for (const r of countedGoals(p)) {
    const g = goalOfRef(p, r), miss = m.goals[r.miss!]?.miss;
    if (!g || miss === undefined || !Number.isFinite(miss)) return null;
    const meta = r.root ? GOAL_META[r.kind as keyof typeof GOAL_META] : VEHICLE_GOAL_META[r.kind as keyof typeof VEHICLE_GOAL_META];
    let off: number;
    if (r.aims) off = Math.max(0, miss - 1);
    else {
      const k = keyOf(r);
      if (!starts.has(k)) starts.set(k, miss);
      const s = starts.get(k)!;
      // (Its miss goes as the start's value over the value now: 1 % of the start's value is 1 % of the miss.)
      off = s > 0 ? 100 * (miss / s - 1) : 0;
    }
    const points = goalTradeRate.points * g.weight * off, level = g.level ?? 'normal';
    out[level === 'must' ? 'must' : level === 'ifPossible' ? 'ifPossible' : 'normal'] += points;
    out.each.push({ key: keyOf(r), name: `${meta.short}${r.root ? ` (${r.root})` : ''}`, off, points, level, aims: r.aims });
  }
  return out;
}

/** The goals' misses at each place, over the workers (none counted: none asked for). */
export async function missesAt(p: VehicleProblem, xs: number[][]): Promise<(GoalMisses | null)[]> {
  if (!xs.length || !countedGoals(p).length) return xs.map(() => ({ goals: [], rest: 0 }));
  return startJob<(GoalMisses | null)[]>('vehicleMissesAt', { problem: p, xs }, undefined, POOL_SIZE).done;
}
/** The points at the design itself (its problem's start). */
export async function pointsNow(p: VehicleProblem, starts: StartMisses): Promise<GoalPoints | null> {
  if (!countedGoals(p).length) return NO_POINTS;
  const [m] = await missesAt(p, [vehicleBounds(p).x0]);
  return goalPoints(p, m ?? null, starts);
}

/** The tests' parts (priority-weighted over the tests): Fails, time, reserve and the rest (grip over the limit, the ride, a time limit). */
export interface RunParts { fails: number; time: number; reserve: number; rest: number }
/** Where *Test time* and *Test reserve* count (their rows' levels; off: they count nothing anyway). */
const levelOf = (rows: readonly GoalRow[], kind: 'testTime' | 'testReserve'): GoalLevel => goalOf(rows, kind)?.level ?? 'normal';

/** A design's judgement from its runs' parts and its goals' points. */
export function judged(parts: RunParts, pts: GoalPoints, rows: readonly GoalRow[]): Judged {
  const at = { must: pts.must, normal: parts.rest + pts.normal, ifPossible: pts.ifPossible };
  for (const [k, v] of [['testTime', parts.time], ['testReserve', parts.reserve]] as const) {
    const l = levelOf(rows, k);
    at[l === 'must' ? 'must' : l === 'ifPossible' ? 'ifPossible' : 'normal'] += v;
  }
  // (The score keeps the Fails in it, as it always had: the graph and the log read as before.)
  return { score: parts.fails + at.normal, fails: parts.fails, must: at.must, ifPossible: at.ifPossible, goals: pts.each };
}

/**
 * Whether `next` is kept over `kept`: fewer Fails; else the Must level lower; else the score lower (by more than `rel` of
 * it); else, the score no worse, the If-possible level lower.
 */
export function keeps(next: Judged, kept: Judged, rel = 1e-6): boolean {
  if (next.fails !== kept.fails) return next.fails < kept.fails;
  if (next.must < kept.must - LEVEL_EPS) return true;
  if (next.must > kept.must + LEVEL_EPS) return false;
  const tiny = (f: number) => Math.max(Math.abs(kept.score) * f, 1e-9);
  if (next.score < kept.score - tiny(rel)) return true;
  return next.score <= kept.score + tiny(1e-6) && next.ifPossible < kept.ifPossible - LEVEL_EPS;
}
/** The best of several (null: not driven or not solved), if it is kept over `kept`; else −1. */
export function bestKept(js: readonly (Judged | null)[], kept: Judged, rel = 1e-4): number {
  let best = -1;
  js.forEach((j, i) => { if (j && Number.isFinite(j.score) && (best < 0 || keeps(j, js[best]!, 0))) best = i; });
  return best >= 0 && keeps(js[best]!, kept, rel) ? best : -1;
}

/** What a kept move traded, in words: the goals that moved most (tolerance steps off, or % past the start). */
export function tradeText(from: Judged, to: Judged): string {
  const was = new Map(from.goals.map((g) => [g.key, g]));
  const moved = to.goals.map((g) => ({ g, d: g.points - (was.get(g.key)?.points ?? g.points), w: was.get(g.key) }))
    .filter((x) => x.w && Math.abs(x.d) >= 0.5).sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 3);
  if (!moved.length) return '';
  const say = (g: GoalShare) => (g.aims ? (g.off <= 0 ? 'met' : `${g.off.toFixed(1)} steps off`) : `${g.off >= 0 ? '+' : ''}${g.off.toFixed(1)} % from its start`);
  return moved.map(({ g, w }) => `${g.name} ${say(w!)} → ${say(g)}`).join(', ');
}
