/**
 * Round 16, R3 (the user: the Corner goals didn't reach the Tests optimizer; "goals should have a scope … only refers
 * to the front tires or left tires … multiple of the same type of goals"; "merging the lists make sense. I just don't
 * want to lose the direct optimize without a test"): one goal list for the whole project. Each row: a kind, the
 * corners it is about (tick boxes FL / FR / RL / RR; none = all four) for the goals about tires and corners, a target
 * or a range, a weight. A kind may be added more than once.
 *
 *  - The Corner optimizer keeps the rows that cover a corner of the design it moves (their Corner meaning:
 *    outside-tire inclination = the outside wheel at the roll angle; grip / area its own tire).
 *  - The Whole car optimizer (fixed load cases, or the tests' states) keeps every row: the car's own goals, the
 *    scoped whole-car goals on the corners ticked, and the Corner-only goals (camber gain, roll center, KPI…) for each
 *    design in scope.
 */
import { VEHICLE_GOAL_KINDS, VEHICLE_GOAL_META, VEHICLE_RANGE_GOALS, SCOPED_GOALS, type VehicleGoal, type VehicleGoalKind, type VehicleGoalMeta, type DesignGoal } from '../core/optimize/vehicle';
import { GOAL_META, CORNER_RANGE_GOALS, LOWER_LIMIT_GOALS, type Goal, type GoalKind, type GoalMeta } from '../core/optimize/corner';
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { Field, GoalSetting } from './store';

/** The Corner goals with no whole-car counterpart: kinematics of one design. */
export const CORNER_ONLY = ['camberGain', 'rollCenter', 'rcMigration', 'kpi', 'caster', 'casterGain', 'scrubRadius', 'trail', 'antiAngle', 'trackChange', 'ackermann', 'motionRatio'] as const;
export type CornerOnlyKind = (typeof CORNER_ONLY)[number];
export type ListKind = VehicleGoalKind | CornerOnlyKind;
/** Every kind a row can be, in the order offered. */
export const LIST_KINDS: readonly ListKind[] = [...VEHICLE_GOAL_KINDS, ...CORNER_ONLY];

export interface GoalRow extends GoalSetting {
  /** Stable within the list (for editing and removing). */
  id: string;
  kind: ListKind;
  /** The corners it is about (scoped kinds only); absent or all four = every corner. */
  corners?: CornerId[];
}

const isCornerOnly = (k: string): k is CornerOnlyKind => (CORNER_ONLY as readonly string[]).includes(k);
const isVehicleKind = (k: string): k is VehicleGoalKind => (VEHICLE_GOAL_KINDS as readonly string[]).includes(k);
/** A kind that takes a scope (about tires or corners). */
export const isScoped = (k: ListKind): boolean => isCornerOnly(k) || (SCOPED_GOALS as readonly string[]).includes(k);
/** The kind's Corner meaning (null: the car's own, not the Corner optimizer's). */
export function cornerKindOf(k: ListKind): GoalKind | null {
  if (k === 'inclination') return 'rollCamber';
  if (isCornerOnly(k)) return k;
  return (['grip', 'contactArea', 'bumpSteer', 'steeringEffort', 'parkingEffort', 'scrubLimit', 'recentering'] as string[]).includes(k) ? (k as GoalKind) : null;
}
/** A Corner kind's row kind (the outside wheel's inclination in roll is the whole car's outside-tire inclination). */
export const listKindOfCorner = (k: GoalKind): ListKind => (k === 'rollCamber' ? 'inclination' : (k as ListKind));
/** What the Whole car optimizer does with a kind: its own goal, or a Corner goal for each design in scope. */
export const usedByCar = (k: ListKind): 'car' | 'design' => (isVehicleKind(k) ? 'car' : 'design');

/** The row's label, unit and defaults (the whole car's wording where both have it). */
export function metaOf(k: ListKind): (VehicleGoalMeta | GoalMeta) & { short: string; label: string; unit: string; target: number; hint: string } {
  return isVehicleKind(k) ? VEHICLE_GOAL_META[k] : GOAL_META[k];
}
/** N3: the kinds that may be a range instead of a target. */
export const rangeable = (k: ListKind): boolean => (VEHICLE_RANGE_GOALS as readonly string[]).includes(k) || (CORNER_RANGE_GOALS as readonly string[]).includes(cornerKindOf(k) ?? '');

/** The default lower limit of the steering effort at speed (N·m): not so light that a hair steers the car. */
export const EFFORT_FLOOR = 2;
const fieldOf = (v: number): Field => ({ text: String(v), value: v });
let nextId = 1;
export const newRowId = (): string => `g${Date.now().toString(36)}${(nextId++).toString(36)}`;
/** A new row of `kind` (on, its default target, weight 1), about `corners` (none: all four). */
export function newRow(kind: ListKind, corners?: CornerId[], on = true): GoalRow {
  const m = metaOf(kind);
  return {
    id: newRowId(), kind, on, target: fieldOf(m.target), weight: fieldOf(1),
    ...(kind === 'steeringEffort' ? { lo: fieldOf(EFFORT_FLOOR) } : {}),
    ...(isScoped(kind) && corners?.length && corners.length < 4 ? { corners: [...corners] } : {}),
  };
}

/** The corners a row is about (all four when it has none, or for the car's own kinds). */
export const rowCorners = (r: Pick<GoalRow, 'kind' | 'corners'>): readonly CornerId[] => (isScoped(r.kind) && r.corners?.length ? r.corners : CORNER_IDS);
/** Whether a row is about `id`. */
export const rowCovers = (r: Pick<GoalRow, 'kind' | 'corners'>, id: CornerId): boolean => rowCorners(r).includes(id);
/** Its scope as text: *All*, *Front*, *Rear*, *Left*, *Right* or the corners. */
export function scopeText(r: Pick<GoalRow, 'kind' | 'corners'>): string {
  const c = [...rowCorners(r)].sort((a, b) => CORNER_IDS.indexOf(a) - CORNER_IDS.indexOf(b)).join(',');
  return ({ 'FL,FR,RL,RR': 'All', 'FL,FR': 'Front', 'RL,RR': 'Rear', 'FL,RL': 'Left', 'FR,RR': 'Right' } as Record<string, string>)[c] ?? c.replace(/,/g, ' ');
}

/** N3: a row's range or lower limit, as the optimizers take it. */
export function bandOf(kind: ListKind, g: GoalSetting): { lo?: number; hi?: number } {
  if (LOWER_LIMIT_GOALS.includes(kind)) return g.lo && Number.isFinite(g.lo.value) ? { lo: g.lo.value } : {};
  if (g.range && rangeable(kind) && g.lo && g.hi) return { lo: Math.min(g.lo.value, g.hi.value), hi: Math.max(g.lo.value, g.hi.value) };
  return {};
}

/**
 * The Whole car optimizer's goals from the list: the car's own and the scoped whole-car ones (`goals`), and the
 * Corner-only ones for each design whose corners are in scope (`designGoals`; `rootOf` gives a corner's design).
 */
export function carGoalsOf(rows: readonly GoalRow[], rootOf: (id: CornerId) => CornerId): { goals: VehicleGoal[]; designGoals: DesignGoal[] } {
  const goals: VehicleGoal[] = [];
  const designGoals: DesignGoal[] = [];
  for (const r of rows) {
    if (!r.on) continue;
    const base = { target: r.target.value, weight: r.weight.value, ...bandOf(r.kind, r) };
    if (isVehicleKind(r.kind)) {
      const c = isScoped(r.kind) && r.corners?.length && r.corners.length < 4 ? { corners: [...r.corners] } : {};
      goals.push({ kind: r.kind, ...base, ...c });
      continue;
    }
    const roots = [...new Set(rowCorners(r).map(rootOf))];
    for (const root of roots) designGoals.push({ root, goal: { kind: r.kind, ...base } });
  }
  return { goals, designGoals };
}

/** The Corner optimizer's goals for the design `root` (the rows covering one of its corners, in their Corner meaning). */
export function cornerGoalsOf(rows: readonly GoalRow[], root: CornerId, rootOf: (id: CornerId) => CornerId): Goal[] {
  const out: Goal[] = [];
  for (const r of rows) {
    const kind = cornerKindOf(r.kind);
    if (!r.on || !kind || !rowCorners(r).some((id) => rootOf(id) === root)) continue;
    out.push({ kind, target: r.target.value, weight: r.weight.value, ...bandOf(r.kind, r) });
  }
  return out;
}

/** The row of `kind` for all corners (the first such), if any (a row for some corners only is left to the user). */
export const goalOf = (rows: readonly GoalRow[], kind: ListKind): GoalRow | undefined =>
  rows.find((r) => r.kind === kind && rowCorners(r).length === 4);
/** The list with the all-corners row of `kind` changed by `patch` (added, off unless `patch` says, when there is none). */
export function withGoal(rows: readonly GoalRow[], kind: ListKind, patch: Partial<GoalSetting>): GoalRow[] {
  const g = goalOf(rows, kind);
  if (g) return rows.map((r) => (r === g ? { ...r, ...patch } : r));
  return [...rows, { ...newRow(kind, undefined, false), ...patch }];
}
/** Whether a kind has a row switched on. */
export const goalOn = (rows: readonly GoalRow[], kind: ListKind): boolean => rows.some((r) => r.kind === kind && r.on);

/**
 * Rows that pull one design two ways: the same kind on (targets or ranges differ) with scopes that share a design.
 * Each a pair of row ids and the design.
 */
export function goalConflicts(rows: readonly GoalRow[], rootOf: (id: CornerId) => CornerId): { a: string; b: string; root: CornerId }[] {
  const out: { a: string; b: string; root: CornerId }[] = [];
  const on = rows.filter((r) => r.on && isScoped(r.kind));
  const aim = (r: GoalRow) => JSON.stringify([r.target.value, bandOf(r.kind, r)]);
  for (let i = 0; i < on.length; i++) {
    for (let j = i + 1; j < on.length; j++) {
      const a = on[i]!, b = on[j]!;
      if (a.kind !== b.kind || aim(a) === aim(b)) continue;
      const ra = new Set(rowCorners(a).map(rootOf));
      const shared = rowCorners(b).map(rootOf).find((x) => ra.has(x));
      if (shared) out.push({ a: a.id, b: b.id, root: shared });
    }
  }
  return out;
}
