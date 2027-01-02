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
import { GOAL_META, CORNER_RANGE_GOALS, LOWER_LIMIT_GOALS, wantValues, type Goal, type GoalKind, type GoalMeta, type Want } from '../core/optimize/corner';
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

/**
 * Round 21, V4 (the user: some goals should be on by default to help set up the vehicle optimizer): a new design's
 * goals — the steering's limits, all "only past the limit counts", so they don't pull a design that is within them: back
 * to center, overshoot, effort at speed and parking, the scrub radius. Caster comes from these (with the tests), not a
 * target. A use case sets its own (useCases.ts).
 */
export const STARTER_GOALS: readonly ListKind[] = ['returnTime', 'returnOvershoot', 'steeringEffort', 'parkingEffort', 'scrubLimit'];
/** Round 40: the tests' own goals, on from the start (a run on the tests always counted them, while the list showed them off). */
export const TEST_KINDS: readonly ListKind[] = ['testPass', 'testReserve', 'testTime'];
/** What the tests' time counts in their score: the *Test time* goal's weight (off, or not in the list: nothing). */
export const timeWeightOf = (rows: readonly GoalRow[]): number => { const g = goalOf(rows, 'testTime'); return g?.on ? Math.max(0, g.weight.value) : 0; };
export const starterGoals = (): GoalRow[] => withEveryGoal(STARTER_GOALS.map((k) => ({ ...newRow(k), id: `start:${k}` })));

/** The corners a row is about (all four when it has none, or for the car's own kinds). */
export const rowCorners = (r: Pick<GoalRow, 'kind' | 'corners'>): readonly CornerId[] => (isScoped(r.kind) && r.corners?.length ? r.corners : CORNER_IDS);
/** Whether a row is about `id`. */
export const rowCovers = (r: Pick<GoalRow, 'kind' | 'corners'>, id: CornerId): boolean => rowCorners(r).includes(id);
/** Its scope as text: *All*, *Front*, *Rear*, *Left*, *Right* or the corners. */
export function scopeText(r: Pick<GoalRow, 'kind' | 'corners'>): string {
  const c = [...rowCorners(r)].sort((a, b) => CORNER_IDS.indexOf(a) - CORNER_IDS.indexOf(b)).join(',');
  return ({ 'FL,FR,RL,RR': 'All', 'FL,FR': 'Front', 'RL,RR': 'Rear', 'FL,RL': 'Left', 'FR,RR': 'Right' } as Record<string, string>)[c] ?? c.replace(/,/g, ' ');
}

/**
 * Round 47, B1 (the user: "what if the user wants to lower a priority of just 1 goal … they also would have to judge how
 * many goals there are to then rank them"): a goal's **Priority**, one choice in place of a weight and a level. Must and
 * If possible are levels (met first; met only as far as it costs nothing above); High, Normal and Low are weights within
 * the normal level, ×4, ×1 and ×¼ (a goal's points, or its squared miss in the geometry optimizers, times its weight);
 * Custom keeps any other weight.
 */
export type Priority = 'must' | 'high' | 'normal' | 'low' | 'ifPossible' | 'custom';
export const PRIORITY_WEIGHTS = { high: 4, normal: 1, low: 0.25 } as const;
export const PRIORITIES: readonly { id: Priority; label: string; title: string }[] = [
  { id: 'must', label: 'Must', title: 'Must be met: met before any other goal is looked at. The others only get what doesn’t take it out of its tolerance.' },
  { id: 'high', label: 'High', title: 'High: counts 4 times as much as a Normal goal.' },
  { id: 'normal', label: 'Normal', title: 'Normal: the usual priority. Lower or raise one goal without touching the others.' },
  { id: 'low', label: 'Low', title: 'Low: counts a quarter as much as a Normal goal.' },
  { id: 'ifPossible', label: 'If possible', title: 'If possible: only met as far as it costs no goal above it.' },
  { id: 'custom', label: 'Custom…', title: 'Custom: your own weight against the Normal goals (1 = Normal, 2 = twice as much, 0 = not counted).' },
];
/** A goal's priority, from its level and weight (a weight of another value: Custom). */
export function priorityOf(g: Pick<GoalSetting, 'level' | 'weight'>): Priority {
  if (g.level) return g.level;
  const w = g.weight.value;
  return w === PRIORITY_WEIGHTS.high ? 'high' : w === PRIORITY_WEIGHTS.normal ? 'normal' : w === PRIORITY_WEIGHTS.low ? 'low' : 'custom';
}
/** What choosing a priority sets: the level and the weight (Must and If possible: weight 1; Custom: the weight kept). */
export function withPriority(p: Priority, g: Pick<GoalSetting, 'weight'>): { level: GoalSetting['level']; weight: Field } {
  if (p === 'must' || p === 'ifPossible') return { level: p, weight: fieldOf(1) };
  if (p === 'custom') return { level: undefined, weight: g.weight };
  return { level: undefined, weight: fieldOf(PRIORITY_WEIGHTS[p]) };
}

/** N3: a row's range or lower limit, as the optimizers take it. */
export function bandOf(kind: ListKind, g: GoalSetting): { lo?: number; hi?: number } {
  if (LOWER_LIMIT_GOALS.includes(kind)) return g.lo && Number.isFinite(g.lo.value) ? { lo: g.lo.value } : {};
  if (g.range && rangeable(kind) && g.lo && g.hi) return { lo: Math.min(g.lo.value, g.hi.value), hi: Math.max(g.lo.value, g.hi.value) };
  return {};
}

/** G1 (round 42): the kinds whose number only has one meaning (the tests' own, bump steer's stray from its slope): no *Want*. */
export const FIXED_WANT: readonly ListKind[] = ['testPass', 'testReserve', 'testTime', 'bumpSteer'];
/** G1: what a row without a *Want* of its own asks (older files): the kind's usual way, its range or lower limit when set. */
export function usualWant(kind: ListKind, g: Pick<GoalSetting, 'lo' | 'hi' | 'range'>): Want {
  const m = metaOf(kind);
  if (m.maximize) return 'highest';
  if ('minimize' in m && m.minimize) return 'lowest';
  if (kind === 'bumpSteer') return 'exactly';
  if (m.limit || kind === 'testPass') return LOWER_LIMIT_GOALS.includes(kind) && g.lo && Number.isFinite(g.lo.value) ? 'between' : 'below';
  if ('atLeast' in m && m.atLeast) return 'above';
  return g.range && rangeable(kind) && g.lo && g.hi ? 'between' : 'exactly';
}
/** What a row asks. */
export const wantOf = (kind: ListKind, g: Pick<GoalSetting, 'want' | 'lo' | 'hi' | 'range'>): Want => (FIXED_WANT.includes(kind) || !g.want ? usualWant(kind, g) : g.want);
/** G2: the margin a row aims inside its bounds, in percent, unless it sets one. */
export const INSIDE_DEFAULT = 5;
/**
 * A row's two values (*Between*, *Outside*), in order: its `lo` and `hi` — or, with one missing (a lower limit under its
 * maximum, an older file's), the target for it.
 */
export function pairOf(g: Pick<GoalSetting, 'target' | 'lo' | 'hi'>): [number, number] {
  const a = g.lo?.value ?? g.target.value, b = g.hi?.value ?? g.target.value;
  return [Math.min(a, b), Math.max(a, b)];
}
/**
 * G1, G2: what a row asks, as the optimizers take it: its want, its value(s) and how far inside its bound to aim (the
 * goal's unit: `inside` percent of the bound's value, or of a pair's width; one tolerance when that is 0).
 */
export function goalAsk(kind: ListKind, g: GoalSetting): Pick<Goal, 'target' | 'lo' | 'hi' | 'want' | 'inside'> {
  if (FIXED_WANT.includes(kind)) return { target: g.target.value, ...bandOf(kind, g) };
  const want = wantOf(kind, g), n = wantValues(want), tol = metaOf(kind).tolerance;
  const pct = Math.max(0, g.inside && Number.isFinite(g.inside.value) ? g.inside.value : INSIDE_DEFAULT) / 100;
  const inside = (size: number) => (pct > 0 ? (Math.abs(size) > 0 ? Math.abs(size) * pct : tol) : 0);
  if (n === 2) { const [lo, hi] = pairOf(g); return { target: hi, lo, hi, want, inside: inside(hi - lo) }; }
  if (n === 0) return { target: g.target.value, want };
  return { target: g.target.value, want, ...(want === 'exactly' ? {} : { inside: inside(g.target.value) }) };
}

/**
 * The Whole car optimizer's goals from the list: the car's own and the scoped whole-car ones (`goals`), and the
 * Corner-only ones for each design whose corners are in scope (`designGoals`; `rootOf` gives a corner's design).
 */
export function carGoalsOf(rows: readonly GoalRow[], rootOf: (id: CornerId) => CornerId): { goals: VehicleGoal[]; designGoals: DesignGoal[] } {
  const goals: VehicleGoal[] = [];
  const designGoals: DesignGoal[] = [];
  for (const r of inKindOrder(rows)) {
    if (!r.on) continue;
    const base = { weight: r.weight.value, ...goalAsk(r.kind, r), ...(r.level ? { level: r.level } : {}) };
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
  for (const r of inKindOrder(rows)) {
    const kind = cornerKindOf(r.kind);
    if (!r.on || !kind || !rowCorners(r).some((id) => rootOf(id) === root)) continue;
    out.push({ kind, weight: r.weight.value, ...goalAsk(r.kind, r), ...(r.level ? { level: r.level } : {}) });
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
 * G1: whether two rows of a kind can't both be met (Below 50 and Above 10 can; Exactly 8 and Exactly 9, Lowest and
 * Highest, or two ranges that don't meet can't).
 */
function pulls(a: GoalRow, b: GoalRow): boolean {
  const wa = wantOf(a.kind, a), wb = wantOf(b.kind, b);
  const ends = (g: GoalRow, w: Want): [number, number] | null => {
    const t = g.target.value;
    return w === 'exactly' ? [t, t] : w === 'below' ? [-Infinity, t] : w === 'above' ? [t, Infinity] : w === 'between' ? pairOf(g) : null;
  };
  if (wa === 'lowest' || wa === 'highest' || wb === 'lowest' || wb === 'highest') return wa === wb ? false : (wa === 'lowest' && wb === 'highest') || (wa === 'highest' && wb === 'lowest');
  if (wa === 'outside' || wb === 'outside') {
    const [o, g, w] = wa === 'outside' ? [a, b, wb] : [b, a, wa];
    if (w === 'outside') return false;
    const [lo, hi] = pairOf(o), e = ends(g, w)!;
    return e[0] >= lo && e[1] <= hi && !(e[0] === lo || e[1] === hi);
  }
  const x = ends(a, wa)!, y = ends(b, wb)!;
  return Math.max(x[0], y[0]) > Math.min(x[1], y[1]);
}
/**
 * Rows that pull one design two ways: the same kind on (targets or ranges differ) with scopes that share a design.
 * Each a pair of row ids and the design.
 */
export function goalConflicts(rows: readonly GoalRow[], rootOf: (id: CornerId) => CornerId): { a: string; b: string; root: CornerId }[] {
  const out: { a: string; b: string; root: CornerId }[] = [];
  const on = rows.filter((r) => r.on && isScoped(r.kind));
  for (let i = 0; i < on.length; i++) {
    for (let j = i + 1; j < on.length; j++) {
      const a = on[i]!, b = on[j]!;
      if (a.kind !== b.kind || !pulls(a, b)) continue;
      const ra = new Set(rowCorners(a).map(rootOf));
      const shared = rowCorners(b).map(rootOf).find((x) => ra.has(x));
      if (shared) out.push({ a: a.id, b: b.id, root: shared });
    }
  }
  return out;
}

// ---------------------------------------------------------------- round 18, S2: the list shown

/**
 * Round 18, S2 (the user: "keep the whole list of options visible like how it was before … create new ones or
 * duplicate existing ones. By default group the same types of goals together, but also offer group by corner").
 * Round 39: any row can be deleted, dragged to another place, and the kinds left out added back.
 */
export type GoalFamily = 'tires' | 'geometry' | 'body' | 'strength' | 'tests';
export const FAMILY_TITLE: Record<GoalFamily, string> = { tires: 'Tires and grip', geometry: 'Geometry and steering', body: 'Body', strength: 'Part strength', tests: 'Tests' };
const FAMILY_ORDER: readonly GoalFamily[] = ['tires', 'geometry', 'body', 'strength', 'tests'];
const FAMILY_OF: Partial<Record<ListKind, GoalFamily>> = {
  grip: 'tires', lateralLimit: 'tires', brakingLimit: 'tires', contactArea: 'tires', inclination: 'tires',
  roll: 'body', lltd: 'body', rollStiffness: 'body', pitch: 'body', antiDive: 'body', antiSquat: 'body', rollover: 'body', drop: 'body',
  // Round 23, step 5 (the user: a safety margin "would be a good idea for a goal").
  partStrength: 'strength',
  testPass: 'tests', testReserve: 'tests', testTime: 'tests',
};
/** A kind's family (the kinematic and steering ones: geometry and steering). */
export const familyOf = (k: ListKind): GoalFamily => FAMILY_OF[k] ?? 'geometry';

/** A set of corners by name: *Front axle*, *Left side*, *FL + RR (diagonal)*, *All four corners*… */
export function cornerSetName(corners: readonly CornerId[]): string {
  const c = CORNER_IDS.filter((id) => corners.includes(id));
  const key = c.join(',');
  const named: Record<string, string> = {
    FL: 'Front left (FL)', FR: 'Front right (FR)', RL: 'Rear left (RL)', RR: 'Rear right (RR)',
    'FL,FR': 'Front axle (FL + FR)', 'RL,RR': 'Rear axle (RL + RR)', 'FL,RL': 'Left side (FL + RL)', 'FR,RR': 'Right side (FR + RR)',
    'FL,RR': 'FL + RR (diagonal)', 'FR,RL': 'FR + RL (diagonal)', 'FL,FR,RL,RR': 'All four corners',
  };
  return named[key] ?? c.join(' + ');
}
/** The corner sections' order: each corner, each pair, three, all four. */
function cornerSetRank(corners: readonly CornerId[]): number {
  const key = CORNER_IDS.filter((id) => corners.includes(id)).join(',');
  const order = ['FL', 'FR', 'RL', 'RR', 'FL,FR', 'RL,RR', 'FL,RL', 'FR,RR', 'FL,RR', 'FR,RL', 'FL,FR,RL', 'FL,FR,RR', 'FL,RL,RR', 'FR,RL,RR', 'FL,FR,RL,RR'];
  const i = order.indexOf(key);
  return i < 0 ? order.length : i;
}

/** How a list is grouped: by type, by corner, or not (round 39: the user's own order, one list). */
export type GoalGroupMode = 'type' | 'corner' | 'own';
/** What the goal and limit lists have in common. */
export interface ListRow { id: string; kind: ListKind; on: boolean; corners?: CornerId[] }
export interface RowSection<T> { key: string; title: string; rows: T[] }

/**
 * The list as shown, each section's rows in the user's order: by type (families), by corner (a section per set of
 * corners, the car's own under *Whole car*), or one list.
 */
export function rowSections<T extends ListRow>(rows: readonly T[], mode: GoalGroupMode): RowSection<T>[] {
  if (mode === 'own') return rows.length ? [{ key: 'own', title: '', rows: [...rows] }] : [];
  if (mode === 'type') return FAMILY_ORDER.map((f) => ({ key: f, title: FAMILY_TITLE[f], rows: rows.filter((r) => familyOf(r.kind) === f) })).filter((s) => s.rows.length);
  const groups = new Map<string, RowSection<T> & { rank: number }>();
  for (const r of rows) {
    const car = !isScoped(r.kind);
    const corners = rowCorners(r);
    const key = car ? 'car' : CORNER_IDS.filter((id) => corners.includes(id)).join(',');
    if (!groups.has(key)) groups.set(key, { key, title: car ? 'Whole car' : cornerSetName(corners), rows: [], rank: car ? 99 : cornerSetRank(corners) });
    groups.get(key)!.rows.push(r);
  }
  return [...groups.values()].sort((a, b) => a.rank - b.rank).map(({ rank: _r, ...s }) => s);
}

/** A copy of row `id` (a new id) right after it. */
export function duplicateRow<T extends ListRow>(rows: readonly T[], id: string): T[] {
  const i = rows.findIndex((r) => r.id === id);
  if (i < 0) return [...rows];
  const copy: T = { ...rows[i]!, id: newRowId(), ...(rows[i]!.corners ? { corners: [...rows[i]!.corners!] } : {}) };
  return [...rows.slice(0, i + 1), copy, ...rows.slice(i + 1)];
}

/** Round 39 (the user: "reorganize the rows themselves"): row `id` put before (or after) row `to`. Only for reading: the optimizers take the rows in an order of their own (`inKindOrder`). */
export function moveRow<T extends ListRow>(rows: readonly T[], id: string, to: string, after: boolean): T[] {
  const row = rows.find((r) => r.id === id);
  if (!row || id === to || !rows.some((r) => r.id === to)) return [...rows];
  const rest = rows.filter((r) => r !== row);
  const i = rest.findIndex((r) => r.id === to) + (after ? 1 : 0);
  return [...rest.slice(0, i), row, ...rest.slice(i)];
}

/** The kinds with no row in the list. */
export const missingKinds = <K extends ListKind>(rows: readonly { kind: ListKind }[], kinds: readonly K[]): K[] => kinds.filter((k) => !rows.some((r) => r.kind === k));

/** Every kind in the order first listed: type by type. */
export const KINDS_BY_TYPE: readonly ListKind[] = FAMILY_ORDER.flatMap((f) => LIST_KINDS.filter((k) => familyOf(k) === f));
/** The rows in the order the optimizers take them, whatever order the user has them in, so the same rows always give the same run. */
export function inKindOrder<T extends ListRow>(rows: readonly T[]): T[] {
  const text = (r: T) => JSON.stringify({ ...r, id: undefined });
  return [...rows].sort((a, b) => LIST_KINDS.indexOf(a.kind) - LIST_KINDS.indexOf(b.kind) || (text(a) < text(b) ? -1 : text(a) > text(b) ? 1 : 0));
}

/**
 * Round 39 (the user: "By default every row should be there, even if off … they can delete and/or readd later"): a list
 * with a row, off (the tests' own: on), for every kind it has none of, type by type. A new project starts with it; a file saved before format
 * 95 (where the missing kinds showed without being in the list) gets it once.
 */
export function withEveryGoal(rows: readonly GoalRow[]): GoalRow[] {
  const add = missingKinds(rows, KINDS_BY_TYPE).map((k): GoalRow => ({ ...newRow(k, undefined, TEST_KINDS.includes(k)), id: `all:${k}` }));
  return [...rows, ...add].map((r, i) => ({ r, i })).sort((a, b) => KINDS_BY_TYPE.indexOf(a.r.kind) - KINDS_BY_TYPE.indexOf(b.r.kind) || a.i - b.i).map((x) => x.r);
}
