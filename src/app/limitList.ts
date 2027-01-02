/**
 * Round 39 (the user: "The user should be able to set any characteristic as a limit and also to remove lines … the limits
 * need to be like the goals where corners can be selected and multiple could be set. Essentially, format the limits like
 * how we did the goals"; "By default, each limit should be off unless the user does an action that would indicate that"):
 * the project's limits, one list for every optimizer. Each row: a characteristic, the corners it is about, a minimum, a
 * maximum or both. A limit is a wall: nothing changes inside it, past it costs heavily; one already passed at the start is
 * held to no worse than it was.
 *
 *  - The Whole car and Tests optimizers keep every row; the Corner optimizer the ones on its own design's numbers.
 *  - The longest test time is kept by the Tests optimizer alone (each round's drive, in its score).
 *  - Rows that can't be met together (or a goal asking for what a limit forbids) are marked and left out (`rowBlocks`).
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { Bound } from '../core/optimize/vehicle';
import type { CornerBound } from '../core/optimize/corner';
import type { Field } from './store';
import type { Range, RowKey } from '../core/vehicle/character';
import {
  bandOf, cornerKindOf, inKindOrder, isScoped, KINDS_BY_TYPE, LIST_KINDS, metaOf, missingKinds, newRowId, rowCorners, scopeText,
  type GoalRow, type ListKind, type ListRow,
} from './goalList';

export interface LimitRow extends ListRow {
  /** Absent: no limit on that side. */
  min?: Field;
  max?: Field;
  /** What turned it on, in words (the user's own: absent). */
  by?: string;
  /** The goal whose range it follows (its id). */
  goal?: string;
  /** Round 47, B5: its largest value is the car's CG height (the roll centre below the CG), kept up with it. */
  toCg?: boolean;
}

/** Every kind a limit can be on (a scrub limit is one on the scrub radius, the test reserve one on the grip used). */
export const LIMIT_KINDS: readonly ListKind[] = LIST_KINDS.filter((k) => k !== 'scrubLimit' && k !== 'testReserve');
const LIMITS_BY_TYPE = KINDS_BY_TYPE.filter((k) => LIMIT_KINDS.includes(k));

/**
 * The ends a new row has. The first ten are the usual ones: wide, the same for every car, past which few would build
 * (they were on for every project before format 96); the rest are a start to edit.
 */
const ENDS: Partial<Record<ListKind, [number | null, number | null]>> = {
  camberGain: [-6, 1], rollCenter: [-50, 250], bumpSteer: [null, 2], trackChange: [-20, 20], kpi: [0, 20], caster: [-1, 12],
  scrubRadius: [-40, 80], trail: [-10, 60], antiDive: [-20, 100], antiSquat: [-20, 120],
  grip: [0.9, null], lateralLimit: [0.8, null], brakingLimit: [0.6, null], contactArea: [500, null], inclination: [-3, 1],
  roll: [null, 3], lltd: [40, 65], rollStiffness: [40, 65], pitch: [null, 2], rollover: [1.2, null], drop: [0.5, null],
  rcMigration: [-100, 100], casterGain: [-3, 3], antiAngle: [-3, 10], ackermann: [-50, 120], motionRatio: [0.4, 1.2],
  steeringEffort: [null, 8], parkingEffort: [null, 20], shimmy: [0.05, null], recentering: [1, null], returnTime: [null, 1.5], returnOvershoot: [null, 15],
  partStrength: [null, 100], testPass: [null, 100], testTime: [null, 60],
};
/** The kinds with usual ends: what a design is checked against when no limit is on. */
export const USUAL_KINDS: readonly ListKind[] = ['camberGain', 'rollCenter', 'bumpSteer', 'trackChange', 'kpi', 'caster', 'scrubRadius', 'trail', 'antiDive', 'antiSquat'];
/** Kinds with a largest value only (a size, a share or a time: smaller is always fine). */
export const MAX_ONLY: readonly ListKind[] = ['bumpSteer', 'partStrength', 'testPass', 'testTime'];

/** A limit's name, unit and explanation: its characteristic's, but for the few that read as a goal. */
export function limitMeta(k: ListKind): { short: string; unit: string; hint: string } {
  const m = metaOf(k);
  if (k === 'testPass') return { short: 'Grip used', unit: '%', hint: 'The most of its grip any tire uses in any load case (100 % = sliding).' };
  if (k === 'testTime') return { short: 'Test time', unit: 's', hint: 'The longest a test with planned speeds may take. The Tests optimizer keeps it, checking each design it drives.' };
  if (k === 'bumpSteer') return { short: m.short, unit: '°', hint: 'The most each design’s wheel steers itself anywhere in the travel.' };
  if (k === 'rollCenter') return { short: 'Roll center height', unit: m.unit, hint: m.hint };
  if (k === 'drop') return { short: 'Survives a drop of', unit: m.unit, hint: m.hint };
  return { short: m.short, unit: m.unit, hint: m.hint };
}

const fieldOf = (v: number): Field => ({ text: String(v), value: v });
/** The ends as fields. */
export const endFields = (min: number | null | undefined, max: number | null | undefined): Pick<LimitRow, 'min' | 'max'> => ({ ...(min != null ? { min: fieldOf(min) } : {}), ...(max != null ? { max: fieldOf(max) } : {}) });
/** A new row of `kind` with its first ends, about `corners` (none: all four). */
export function newLimit(kind: ListKind, corners?: CornerId[], on = true): LimitRow {
  const [min, max] = ENDS[kind] ?? [null, null];
  return { id: newRowId(), kind, on, ...endFields(min, max), ...(isScoped(kind) && corners?.length && corners.length < 4 ? { corners: [...corners] } : {}) };
}
/** A list with a row, off, for every kind it has none of, type by type. */
export function withEveryLimit(rows: readonly LimitRow[]): LimitRow[] {
  const add = missingKinds(rows, LIMITS_BY_TYPE).map((k): LimitRow => ({ ...newLimit(k, undefined, false), id: `limit:${k}` }));
  return [...rows, ...add].map((r, i) => ({ r, i })).sort((a, b) => LIMITS_BY_TYPE.indexOf(a.r.kind) - LIMITS_BY_TYPE.indexOf(b.r.kind) || a.i - b.i).map((x) => x.r);
}
/** Every limit listed, none on (an older project without limits reads as this). */
export const defaultLimits = (): LimitRow[] => withEveryLimit([]);

/**
 * Round 47, B5 (the user: "the original limits were set too limiting … with more reasonable limits, this doesn't sound like
 * an issue"): what is a bad idea past it on nearly any car, on in a new project. Only these ends; the other rows off.
 */
export const BY_SAFE = 'a new project: past it is a known bad idea';
export const SAFE_LIMITS: readonly { kind: ListKind; min?: number; max?: number; corners?: CornerId[]; toCg?: true; why: string }[] = [
  { kind: 'caster', min: 1, corners: ['FL', 'FR'], why: 'weak centring; the outside wheel loses the camber caster gives it in a turn' },
  { kind: 'trail', min: 0, corners: ['FL', 'FR'], why: 'negative trail pulls the steering into the turn' },
  { kind: 'kpi', max: 20, corners: ['FL', 'FR'], why: 'the car lifts hard as it steers' },
  { kind: 'camberGain', max: 0.5, why: 'the wheel leans out as it loads' },
  { kind: 'bumpSteer', max: 2, why: 'the car steers itself over bumps' },
  { kind: 'antiDive', max: 100, why: 'the car rises under braking and is harsh over bumps' },
  { kind: 'antiSquat', max: 120, why: 'the car rises under power and is harsh over bumps' },
  { kind: 'motionRatio', min: 0.4, why: 'the spring hardly moves and takes huge loads' },
  { kind: 'rollCenter', toCg: true, why: 'above the CG the car jacks itself up in turns' },
];
/** A new project's limits: every one listed, the known bad ideas on. */
export const starterLimits = (): LimitRow[] => SAFE_LIMITS.reduce((rows, l) => {
  const out = turnOnLimit(rows, l.kind, { min: l.min ?? null, max: l.max ?? null, ...(l.corners ? { corners: [...l.corners] } : {}), by: BY_SAFE });
  return l.toCg ? out.map((r) => (r.kind === l.kind && r.by === BY_SAFE ? { ...r, toCg: true } : r)) : out;
}, defaultLimits());

/** A row's ends as numbers (±∞: open); with `cg` (the CG height), a row up to the CG has it as its largest. */
export const endsOf = (r: Pick<LimitRow, 'min' | 'max' | 'toCg'>, cg?: number): [number, number] => {
  const hi = r.max && Number.isFinite(r.max.value) ? r.max.value : Infinity;
  return [r.min && Number.isFinite(r.min.value) ? r.min.value : -Infinity, r.toCg && cg !== undefined && Number.isFinite(cg) ? Math.min(hi, cg) : hi];
};
/** *4 – 8 °*, *at most 2 °*, *at least 0.5 m*. */
export function endsText(r: Pick<LimitRow, 'kind' | 'min' | 'max' | 'toCg'>): string {
  const [lo, hi] = endsOf(r), u = limitMeta(r.kind).unit, unit = u ? ` ${u}` : '';
  if (r.toCg && hi === Infinity) return lo > -Infinity ? `${lo}${unit} to the CG height` : 'below the CG';
  return lo > -Infinity && hi < Infinity ? `${lo} to ${hi}${unit}` : hi < Infinity ? `at most ${hi}${unit}` : lo > -Infinity ? `at least ${lo}${unit}` : 'no ends set';
}
/** Its name with the corners it is about, when not all. */
export const limitName = (r: Pick<LimitRow, 'kind' | 'corners'>): string => `${limitMeta(r.kind).short}${isScoped(r.kind) && rowCorners(r).length < 4 ? ` (${scopeText(r)})` : ''}`;

// ---------------------------------------------------------------- rows that can't be met together

/** What a goal asks of its characteristic: the values that meet it (null: it only wants more, or less). */
function aimOf(g: GoalRow): { kind: ListKind; lo: number; hi: number } | null {
  const m = metaOf(g.kind), t = g.target.value;
  if (g.kind === 'bumpSteer' || m.maximize || ('minimize' in m && m.minimize)) return null;
  if (g.kind === 'scrubLimit') return { kind: 'scrubRadius', lo: -t, hi: t };
  const b = bandOf(g.kind, g);
  if (m.limit || g.kind === 'testPass') return { kind: g.kind, lo: b.lo ?? -Infinity, hi: t };
  if ('atLeast' in m && m.atLeast) return { kind: g.kind, lo: t, hi: Infinity };
  return { kind: g.kind, lo: b.lo ?? t, hi: b.hi ?? t };
}
/** Whether two rows of one kind are about a design in common (total grip and area: only the same tires can be compared). */
function meet(kind: ListKind, a: Pick<ListRow, 'kind' | 'corners'>, b: Pick<ListRow, 'kind' | 'corners'>, rootOf: (id: CornerId) => CornerId): boolean {
  if (!isScoped(kind)) return true;
  const ca = rowCorners(a), cb = rowCorners(b);
  if (kind === 'grip' || kind === 'contactArea') return CORNER_IDS.every((id) => ca.includes(id) === cb.includes(id));
  return ca.some((x) => cb.some((y) => rootOf(x) === rootOf(y)));
}

/**
 * The rows (goals and limits that are on) that can't be met, each with why: a limit with no room between its ends or none
 * set, two limits on one design that share no value (both: which of them is meant is the user's to say), and a goal asking
 * for a value a limit forbids. They are left out of a run.
 */
export function rowBlocks(goals: readonly GoalRow[], limits: readonly LimitRow[], rootOf: (id: CornerId) => CornerId): Map<string, string> {
  const out = new Map<string, string>();
  const on = limits.filter((l) => l.on);
  for (const l of on) {
    const [lo, hi] = endsOf(l);
    if (lo === -Infinity && hi === Infinity && !l.toCg) out.set(l.id, 'Give it a minimum or a maximum.');
    else if (lo > hi) out.set(l.id, 'Its minimum is above its maximum.');
  }
  const good = on.filter((l) => !out.has(l.id));
  for (const a of good) {
    const [lo, hi] = endsOf(a);
    const b = good.find((x) => { if (x === a || x.kind !== a.kind || !meet(a.kind, a, x, rootOf)) return false; const [l, h] = endsOf(x); return l > hi || h < lo; });
    if (b) out.set(a.id, `Can’t be met together with the limit ${limitName(b)}: ${endsText(b)}. Change one of them or their corners.`);
  }
  const held = good.filter((l) => !out.has(l.id));
  for (const g of goals) {
    const aim = g.on ? aimOf(g) : null;
    const l = aim && held.find((x) => { if (x.kind !== aim.kind || !meet(aim.kind, g, x, rootOf)) return false; const [lo, hi] = endsOf(x); return lo > aim.hi || hi < aim.lo; });
    if (l) out.set(g.id, `The limit ${limitName(l)}: ${endsText(l)} forbids it. Change its target, or the limit.`);
  }
  return out;
}

/** The rows a run works with: the ones on that can be met, in an order of their own (the user's is only for reading). */
export function usedRows(goals: readonly GoalRow[], limits: readonly LimitRow[], rootOf: (id: CornerId) => CornerId): { goals: GoalRow[]; limits: LimitRow[] } {
  const out = rowBlocks(goals, limits, rootOf);
  return { goals: inKindOrder(goals.filter((g) => g.on && !out.has(g.id))), limits: inKindOrder(limits.filter((l) => l.on && !out.has(l.id))) };
}

const endsIn = (r: LimitRow, cg?: number): { min?: number; max?: number } => { const [lo, hi] = endsOf(r, cg); return { ...(lo > -Infinity ? { min: lo } : {}), ...(hi < Infinity ? { max: hi } : {}) }; };
/** The whole car's limits as the engine takes them (the test time is the Tests optimizer's own). */
export const carLimitsOf = (used: readonly LimitRow[], cg?: number): Bound[] => used.filter((l) => l.kind !== 'testTime')
  .map((l) => ({ id: l.id, kind: l.kind as Bound['kind'], ...endsIn(l, cg), ...(isScoped(l.kind) && l.corners?.length && l.corners.length < 4 ? { corners: [...l.corners] } : {}) }));
/** The kinds the Corner optimizer keeps: its design's own numbers (grip and area are one tire's there, not the car's). */
export const cornerLimitKind = (k: ListKind) => (k === 'grip' || k === 'contactArea' || k === 'scrubLimit' ? null : cornerKindOf(k));
/** The Corner optimizer's limits: the rows about the design `root`. */
export const cornerLimitsOf = (used: readonly LimitRow[], root: CornerId, rootOf: (id: CornerId) => CornerId, cg?: number): CornerBound[] => used
  .flatMap((l) => { const kind = cornerLimitKind(l.kind); return kind && rowCorners(l).some((id) => rootOf(id) === root) ? [{ id: l.id, kind, ...endsIn(l, cg) }] : []; });

// ---------------------------------------------------------------- limits a setting turns on

/**
 * A limit turned on by something other than the list (`by` says what): the list's own row for the kind when it is off and
 * no one's, else a new one.
 */
export function turnOnLimit(rows: readonly LimitRow[], kind: ListKind, o: { min?: number | null; max?: number | null; corners?: CornerId[]; by?: string; goal?: string }): LimitRow[] {
  const spare = rows.find((r) => r.kind === kind && !r.on && !r.goal);
  const row: LimitRow = {
    id: spare?.id ?? newRowId(), kind, on: true, ...endFields(o.min, o.max),
    ...(isScoped(kind) && o.corners?.length && o.corners.length < 4 ? { corners: [...o.corners] } : {}), ...(o.by ? { by: o.by } : {}), ...(o.goal ? { goal: o.goal } : {}),
  };
  if (spare) return rows.map((r) => (r === spare ? row : r));
  const last = rows.map((r) => r.kind).lastIndexOf(kind);
  return last < 0 ? [...rows, row] : [...rows.slice(0, last + 1), row, ...rows.slice(last + 1)];
}

/** Whether a goal has a range that a limit can follow. */
const ranged = (g: GoalRow | undefined): g is GoalRow => !!g?.on && !!g.range && !!g.lo && !!g.hi && LIMIT_KINDS.includes(g.kind);
/**
 * The limits after the goals change: a goal given a range (instead of one target) turns on a limit with the same ends and
 * corners, which follows it until the range or the goal goes.
 */
export function followGoals(before: readonly GoalRow[], after: readonly GoalRow[], limits: readonly LimitRow[]): LimitRow[] {
  let out = [...limits];
  const ends = (g: GoalRow) => { const b = bandOf(g.kind, g); return { min: b.lo ?? null, max: b.hi ?? null }; };
  for (const l of limits) {
    if (!l.goal) continue;
    const g = after.find((x) => x.id === l.goal);
    const { goal: _g, by: _b, ...own } = l;
    out = out.map((x) => (x !== l ? x : ranged(g) && g.kind === l.kind
      ? { id: l.id, kind: l.kind, on: l.on, ...endFields(ends(g).min, ends(g).max), corners: g.corners, by: l.by, goal: l.goal }
      : { ...own, on: false }));
  }
  for (const g of after) {
    if (!ranged(g) || ranged(before.find((x) => x.id === g.id)) || out.some((l) => l.goal === g.id)) continue;
    out = turnOnLimit(out, g.kind, { ...ends(g), corners: g.corners, by: 'the goal’s range', goal: g.id });
  }
  return out.map(clean);
}
/** Without the keys that hold nothing. */
const clean = <T extends object>(o: T): T => Object.fromEntries(Object.entries(o).filter(([, v]) => v !== undefined)) as T;

/** The limits something turned on (its `by` begins with `tag`) off again: its rows gone, a kind left with none listed once, off. */
export function takeBack(rows: readonly LimitRow[], tag: string): LimitRow[] {
  const its = (l: LimitRow) => !!l.by?.startsWith(tag);
  const seen = new Set(rows.filter((l) => !its(l)).map((l) => l.kind));
  return rows.flatMap((l): LimitRow[] => {
    if (!its(l)) return [l];
    if (seen.has(l.kind)) return [];
    seen.add(l.kind);
    return [{ ...newLimit(l.kind, undefined, false), id: `limit:${l.kind}` }];
  });
}
const BY_USE_CASE = 'the use case';
/** A use case picked: the usual limits on (the ones the user has on stay theirs), in place of the last one's. */
export function useCaseLimits(rows: readonly LimitRow[], label: string): LimitRow[] {
  const base = takeBack(rows, BY_USE_CASE);
  return USUAL_KINDS.reduce((out, k) => (base.some((l) => l.kind === k && l.on) ? out : turnOnLimit(out, k, { min: ENDS[k]![0], max: ENDS[k]![1], by: `${BY_USE_CASE} ${label}` })), base);
}

/** The characteristics' rows that a limit can be on, with the kind and the corners (character.ts; the adjustments, the ride height and frequency have their own ranges). */
export const CHARACTER_LIMITS: Partial<Record<RowKey, { kind: ListKind; corners?: CornerId[] }>> = {
  'front.caster': { kind: 'caster', corners: ['FL', 'FR'] }, 'front.kpi': { kind: 'kpi', corners: ['FL', 'FR'] },
  'front.camberGain': { kind: 'camberGain', corners: ['FL', 'FR'] }, 'rear.camberGain': { kind: 'camberGain', corners: ['RL', 'RR'] },
  'front.rollCenter': { kind: 'rollCenter', corners: ['FL', 'FR'] }, 'rear.rollCenter': { kind: 'rollCenter', corners: ['RL', 'RR'] },
  'car.rollShare': { kind: 'rollStiffness' }, 'car.antiDive': { kind: 'antiDive' }, 'car.antiSquat': { kind: 'antiSquat' },
};
export const BY_RANGES = 'the characteristic ranges of';
/** A kind of driving's characteristic ranges as limits, in place of another's. */
export function characterLimits(rows: readonly LimitRow[], ranges: Partial<Record<RowKey, Range>>, label: string): LimitRow[] {
  return (Object.entries(CHARACTER_LIMITS) as [RowKey, { kind: ListKind; corners?: CornerId[] }][])
    .reduce((out, [k, l]) => { const r = ranges[k]; return r ? turnOnLimit(out, l.kind, { min: r[0], max: r[1], corners: l.corners, by: `${BY_RANGES} ${label}` }) : out; }, takeBack(rows, BY_RANGES));
}

/** Where a characteristic is past its usual range (null: within it, or it has none). */
export function pastUsual(kind: ListKind, value: number | null): { side: 'min' | 'max'; end: number } | null {
  const e = USUAL_KINDS.includes(kind) ? ENDS[kind]! : null;
  if (!e || value === null || !Number.isFinite(value)) return null;
  return e[1] !== null && value > e[1] ? { side: 'max', end: e[1] } : e[0] !== null && value < e[0] ? { side: 'min', end: e[0] } : null;
}
/** The usual limit on a kind, turned on for these corners. */
export const addUsual = (rows: readonly LimitRow[], kind: ListKind, corners?: CornerId[]): LimitRow[] => turnOnLimit(rows, kind, { min: ENDS[kind]?.[0], max: ENDS[kind]?.[1], corners, by: 'a result outside it' });
