/**
 * Round 41, T5: what judging one design costs, and how much of it each goal adds (the user: "where is it coming from?").
 * One design is judged with no goals (the load states the problem holds, and its limits), then with each goal alone, all
 * at the same time, each on a worker of its own; a goal's cost is its time past the first. Measured once at a run's
 * start, beside its first drive; nothing in the run depends on it.
 */
import { GOAL_META, type GoalKind } from '../core/optimize/corner';
import { VEHICLE_GOAL_META, vehicleBounds, type VehicleProblem } from '../core/optimize/vehicle';
import { startJob } from '../sim/jobs';

export interface GoalCost { name: string; ms: number }
/** `states`: the load states judged; `base`: one design with no goals (ms); `goals`: each goal's time past it (ms). */
export interface DesignCost { states: number; base: number; goals: GoalCost[] }

/** How many times the design is judged in each job (the job's start counts once among them). */
const REPEATS = 2;

export async function designCost(p: VehicleProblem): Promise<DesignCost | null> {
  const x0 = vehicleBounds(p).x0, xs = Array.from({ length: REPEATS }, () => x0);
  const time = async (q: VehicleProblem) => {
    const t = performance.now();
    await startJob('vehicleMissesAt', { problem: q, xs }, undefined, 1).done;
    return (performance.now() - t) / REPEATS;
  };
  const none = { ...p, goals: [], designGoals: [] };
  const each: { name: string; q: VehicleProblem }[] = [
    ...p.goals.map((g) => ({ name: VEHICLE_GOAL_META[g.kind]?.short ?? g.kind, q: { ...none, goals: [g] } })),
    ...(p.designGoals ?? []).map((d) => ({ name: `${GOAL_META[d.goal.kind as GoalKind]?.label ?? d.goal.kind} (${d.root})`, q: { ...none, designGoals: [d] } })),
  ];
  try {
    const [base, ...ts] = await Promise.all([time(none), ...each.map((e) => time(e.q))]);
    return { states: p.states?.length ?? 0, base: base!, goals: each.map((e, i) => ({ name: e.name, ms: Math.max(0, ts[i]! - base!) })) };
  } catch { return null; }
}

const secs = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`);
/**
 * The Run window's line: the states first, then the goals that add a noticeable share, the rest together; and what a
 * pass of the points step takes (a design for each free value's slope and 4 steps tried together, over the workers).
 */
export function costText(c: DesignCost, free: number, workers: number): string {
  const total = c.base + c.goals.reduce((s, g) => s + g.ms, 0);
  const big = c.goals.filter((g) => g.ms >= Math.max(0.05 * total, 20)).sort((a, b) => b.ms - a.ms);
  const rest = c.goals.filter((g) => !big.includes(g)), restMs = rest.reduce((s, g) => s + g.ms, 0);
  const parts = [`${c.states ? `the ${c.states} load states` : 'the car itself'} ${secs(c.base)}`, ...big.map((g) => `${g.name} ${secs(g.ms)}`)];
  if (rest.length) parts.push(`the other ${rest.length === 1 ? 'goal' : `${rest.length} goals`} ${restMs < 20 ? 'next to nothing' : secs(restMs)}`);
  const pass = Math.ceil((free + 4) / Math.max(1, workers)) * total;
  return `Judging one design takes about ${secs(total)}: ${parts.join(', ')}. A pass of the points step judges at least ${free + 4} designs (one a free value, 4 steps tried): about ${secs(pass)} ${workers > 1 ? `over ${workers} workers` : 'on one worker (the browser; the desktop app uses them all)'}.`;
}
