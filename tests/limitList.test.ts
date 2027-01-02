/** Round 39, O4 + O5: the limits as rows on any characteristic, the ones that contradict each other, and what turns them on. */
import { describe, expect, it } from 'vitest';
import { BY_RANGES, carLimitsOf, characterLimits, cornerLimitsOf, defaultLimits, endsText, followGoals, LIMIT_KINDS, newLimit, pastUsual, rowBlocks, takeBack, turnOnLimit, useCaseLimits, usedRows, USUAL_KINDS, type LimitRow } from '../src/app/limitList';
import { newRow, type GoalRow, type ListKind } from '../src/app/goalList';
import { buildProblem, buildVehicleProblem } from '../src/app/optimizer';
import { defaultDesign, type AppState } from '../src/app/store';
import { boundValues, evaluateVehicle, vehicleBounds, reportVehicle, boundsGuard, type VehicleProblem } from '../src/core/optimize/vehicle';
import { optimizeCorner } from '../src/core/optimize/corner';
import { DEFAULT_REFERENCES } from '../src/core/vehicle/character';
import type { CornerId } from '../src/core/vehicle/vehicle';
import { at } from './usualLimits';

const own = (id: CornerId) => id;
const front = (id: CornerId): CornerId => (id === 'FR' ? 'FL' : id === 'RR' ? 'RL' : id);
const limit = (id: string, kind: ListKind, min: number | null, max: number | null, corners?: CornerId[]): LimitRow =>
  ({ id, kind, on: true, ...(min !== null ? { min: at(min) } : {}), ...(max !== null ? { max: at(max) } : {}), ...(corners ? { corners } : {}) });
const goal = (id: string, kind: ListKind, p: Partial<GoalRow> = {}): GoalRow => ({ ...newRow(kind), id, ...p });

describe('the limit list', () => {
  it('every kind once, none on (an older file); a new project has the known bad ideas limited', () => {
    const l = defaultLimits();
    expect(l.map((x) => x.kind).sort()).toEqual([...LIMIT_KINDS].sort());
    expect(l.some((x) => x.on)).toBe(false);
    const d = defaultDesign() as unknown as AppState;
    expect(buildVehicleProblem({ ...d, vehicleOptimizer: { ...d.vehicleOptimizer, limits: l } }).problem.bounds).toBeUndefined();
    // (Round 47, B5.)
    expect(buildVehicleProblem(d).problem.bounds).toBeDefined();
  });
  it('several of a kind, each on its own corners, one end or both', () => {
    const rows = [limit('a', 'camberGain', -4, null, ['FL', 'FR']), limit('b', 'camberGain', -2, 0, ['RL', 'RR']), limit('c', 'testTime', null, 60), limit('d', 'roll', null, 3)];
    expect(rowBlocks([], rows, front).size).toBe(0);
    expect(carLimitsOf(usedRows([], rows, front).limits)).toEqual([
      { id: 'd', kind: 'roll', max: 3 }, { id: 'b', kind: 'camberGain', min: -2, max: 0, corners: ['RL', 'RR'] }, { id: 'a', kind: 'camberGain', min: -4, corners: ['FL', 'FR'] },
    ]);
    expect(cornerLimitsOf(rows, 'RL', front)).toEqual([{ id: 'b', kind: 'camberGain', min: -2, max: 0 }]);
    expect(rows.map(endsText)).toEqual(['at least -4 °/100 mm', '-2 to 0 °/100 mm', 'at most 60 s', 'at most 3 °/g']);
  });
});

describe('rows that can’t be met', () => {
  const ids = (g: GoalRow[], l: LimitRow[], root = front) => [...rowBlocks(g, l, root).keys()].sort();
  it('a limit with no room, or no end', () => {
    expect(ids([], [limit('a', 'kpi', 12, 8), limit('b', 'caster', null, null), limit('c', 'trail', 5, 5)])).toEqual(['a', 'b']);
  });
  it('two limits on one design that share no value: both, whatever their order; on different designs neither', () => {
    const a = limit('a', 'caster', 2, 4), b = limit('b', 'caster', 6, 8, ['FL', 'FR']), c = limit('c', 'caster', 6, 8, ['RL', 'RR']);
    expect(ids([], [a, b])).toEqual(['a', 'b']);
    expect(ids([], [b, a])).toEqual(['a', 'b']);
    expect(ids([], [b, { ...a, corners: ['RL', 'RR'] }])).toEqual([]);
    expect(ids([], [a, { ...c, on: false }])).toEqual([]);
    // FL and FR share a design: a limit on either is one on both, unless they are their own.
    expect(ids([], [{ ...a, corners: ['FL'] }, { ...b, corners: ['FR'] }])).toEqual(['a', 'b']);
    expect(ids([], [{ ...a, corners: ['FL'] }, { ...b, corners: ['FR'] }], own)).toEqual([]);
  });
  it('a goal for a value a limit forbids: the goal', () => {
    const l = limit('l', 'caster', 3, 6);
    expect(ids([goal('g', 'caster', { target: at(8) })], [l])).toEqual(['g']);
    expect(ids([goal('g', 'caster', { target: at(5) })], [l])).toEqual([]);
    expect(ids([goal('g', 'caster', { range: true, lo: at(5), hi: at(9) })], [l])).toEqual([]);
    expect(ids([goal('g', 'caster', { target: at(8), corners: ['RL'] })], [{ ...l, corners: ['FL'] }])).toEqual([]);
    expect(ids([goal('g', 'caster', { target: at(8), on: false })], [l])).toEqual([]);
    // A maximum, a minimum, the scrub limit's size either way; the largest or shortest of something never.
    expect(ids([goal('g', 'returnTime', { target: at(1) })], [limit('l', 'returnTime', 2, null)])).toEqual(['g']);
    expect(ids([goal('g', 'rollover', { target: at(1.4) })], [limit('l', 'rollover', null, 1.2)])).toEqual(['g']);
    expect(ids([goal('g', 'scrubLimit', { target: at(20) })], [limit('l', 'scrubRadius', 30, 60)])).toEqual(['g']);
    expect(ids([goal('g', 'grip')], [limit('l', 'grip', null, 1)])).toEqual([]);
  });
  it('left out of a run, and a run with no goal left says so', () => {
    const d = defaultDesign();
    const s = { ...d, vehicleOptimizer: { ...d.vehicleOptimizer, goals: [goal('g', 'caster', { target: at(20) })], limits: [limit('l', 'caster', 3, 6), limit('x', 'kpi', 9, 1)] } } as unknown as AppState;
    const b = buildVehicleProblem(s);
    expect(b.problem.designGoals).toBeUndefined();
    expect(b.problem.bounds).toEqual([{ id: 'l', kind: 'caster', min: 3, max: 6 }]);
    expect(b.blockers).toContain('Turn on at least one goal.');
  });
  it('the order they are listed in changes nothing in a run', () => {
    const l = [limit('a', 'kpi', 0, 10), limit('b', 'roll', null, 2), limit('c', 'kpi', 1, 12, ['FL'])], g = [goal('g', 'caster'), goal('h', 'roll')];
    expect(usedRows([...g].reverse(), [...l].reverse(), own)).toEqual(usedRows(g, l, own));
  });
});

describe('what turns a limit on', () => {
  it('takes the kind’s spare row, else adds one beside its own', () => {
    const one = turnOnLimit(defaultLimits(), 'kpi', { min: 4, max: 9, by: 'the use case' });
    expect(one.length).toBe(LIMIT_KINDS.length);
    expect(one.find((l) => l.kind === 'kpi')).toEqual({ id: 'limit:kpi', kind: 'kpi', on: true, min: at(4), max: at(9), by: 'the use case' });
    const two = turnOnLimit(one, 'kpi', { max: 12, corners: ['RL', 'RR'] });
    expect(two.filter((l) => l.on).map((l) => [l.kind, l.corners])).toEqual([['kpi', undefined], ['kpi', ['RL', 'RR']]]);
  });
  it('a goal’s range: a limit that follows it, off again with it', () => {
    const g0 = [goal('g', 'caster', { target: at(5) })];
    const g1 = [{ ...g0[0]!, range: true, lo: at(4), hi: at(6) }];
    const l1 = followGoals(g0, g1, defaultLimits());
    const of = (l: LimitRow[]) => l.filter((x) => x.on).map((x) => [x.kind, x.min?.value, x.max?.value, x.corners, x.goal]);
    expect(of(l1)).toEqual([['caster', 4, 6, undefined, 'g']]);
    const g2 = [{ ...g1[0]!, hi: at(7), corners: ['FL' as const, 'FR' as const] }];
    const l2 = followGoals(g1, g2, l1);
    expect(of(l2)).toEqual([['caster', 4, 7, ['FL', 'FR'], 'g']]);
    // Turned off by hand it stays off; the goal back to a target (or deleted) turns it off.
    const byHand = l2.map((l) => (l.on ? { ...l, on: false } : l));
    expect(of(followGoals(g2, [{ ...g2[0]!, lo: at(3) }], byHand))).toEqual([]);
    expect(of(followGoals(g2, g0, l2))).toEqual([]);
    expect(followGoals(g2, [], l2).length).toBe(LIMIT_KINDS.length);
    // A target change turns nothing on.
    expect(of(followGoals(g0, [{ ...g0[0]!, target: at(6) }], defaultLimits()))).toEqual([]);
  });
});

describe('settings that turn limits on', () => {
  const on = (l: LimitRow[]) => l.filter((x) => x.on);
  it('a use case: the usual ones, the user’s own left alone; another use case takes over', () => {
    const mine = turnOnLimit(defaultLimits(), 'kpi', { max: 9 });
    const track = useCaseLimits(mine, 'Autocross / track');
    expect(on(track).map((l) => l.kind).sort()).toEqual([...USUAL_KINDS].sort());
    expect(track.find((l) => l.kind === 'kpi')).toMatchObject({ max: at(9) });
    expect(track.find((l) => l.kind === 'kpi')!.by).toBeUndefined();
    expect(track.find((l) => l.kind === 'caster')!.by).toBe('the use case Autocross / track');
    const road = useCaseLimits(track, 'Road car');
    expect(road.length).toBe(track.length);
    expect(new Set(on(road).map((l) => l.by))).toEqual(new Set([undefined, 'the use case Road car']));
  });
  it('a kind of driving’s ranges: per axle, in place of another’s, and off again', () => {
    const track = characterLimits(defaultLimits(), DEFAULT_REFERENCES.track, 'Circuit');
    const of = (l: LimitRow[], k: string) => on(l).filter((x) => x.kind === k).map((x) => [x.min!.value, x.max!.value, x.corners]);
    expect(of(track, 'camberGain')).toEqual([[-6, -2, ['FL', 'FR']], [-5, -1.5, ['RL', 'RR']]]);
    expect(of(track, 'rollStiffness')).toEqual([[45, 60, undefined]]);
    expect(on(track).length).toBe(9);
    const road = characterLimits(track, DEFAULT_REFERENCES.road, 'Road');
    expect(on(road).length).toBe(9);
    expect(of(road, 'caster')).toEqual([[3, 7, ['FL', 'FR']]]);
    const off = takeBack(road, BY_RANGES);
    expect(on(off)).toEqual([]);
    expect(off.map((l) => l.kind)).toEqual(defaultLimits().map((l) => l.kind));
  });
  it('a value past its usual range', () => {
    expect(pastUsual('kpi', 25)).toEqual({ side: 'max', end: 20 });
    expect(pastUsual('trail', -20)).toEqual({ side: 'min', end: -10 });
    expect([pastUsual('kpi', 10), pastUsual('kpi', null), pastUsual('roll', 9)]).toEqual([null, null, null]);
  });
});

describe('the engine keeps them', () => {
  const f = at;
  const car = (limits: LimitRow[], goals: GoalRow[]) => {
    const d = defaultDesign();
    return { ...d, links: { ...d.links, rearFromFront: false }, vehicleOptimizer: { ...d.vehicleOptimizer, goals, limits, ranges: { 'FL.lcaOut.y': { lo: f(-25), hi: f(25) } } } } as unknown as AppState;
  };
  const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
  it('a limit per axle, and on the car’s own results: each with its row', () => {
    const p = buildVehicleProblem(car([limit('f', 'camberGain', null, 3, ['FL', 'FR']), limit('r', 'camberGain', null, 4, ['RL', 'RR']), limit('roll', 'roll', null, 0.5), limit('o', 'returnTime', null, 9)], [goal('g', 'camberGain')])).problem;
    const v = boundValues(p, evaluateVehicle(p, geoms(p))!);
    expect(v.map((x) => [x.id, x.root])).toEqual(expect.arrayContaining([['f', 'FL'], ['r', 'RL'], ['roll', null], ['o', null]]));
    expect(v.length).toBe(4);
    expect(v.every((x) => x.value !== null && Number.isFinite(x.value))).toBe(true);
    // The roll limit is past at the start: held there, and nothing the driving search tries may be worse.
    const x0 = vehicleBounds(p).x0;
    const roll = reportVehicle(p, x0).atBounds!.find((a) => a.id === 'roll')!;
    expect(roll).toMatchObject({ root: null, side: 'max', held: true, set: 0.5 });
    expect(boundsGuard(p, x0)(x0)).toBe(true);
  });
  it('the Corner optimizer stops at one', () => {
    const goals = [goal('g', 'camberGain', { target: f(-6) })];
    const free = buildProblem(car([], goals)).problem;
    const gain = (p: typeof free) => { const r = optimizeCorner(p); return { v: r.goals[0]!.after!, before: r.goals[0]!.before!, at: r.atBounds }; };
    const a = gain(free);
    expect(a.v).toBeLessThan(a.before - 0.5);
    const half = (a.v + a.before) / 2;
    const held = buildProblem(car([limit('l', 'camberGain', half, null)], goals));
    expect(held.problem.bounds).toEqual([{ id: 'l', kind: 'camberGain', min: half }]);
    // (The goal asks for less than the limit allows: it is left out, so the run is given it here.)
    expect(held.blockers).toContain('Turn on at least one goal.');
    const b = gain({ ...held.problem, goals: free.goals });
    expect(b.v).toBeGreaterThan(half - 0.1);
    expect(b.at).toEqual([expect.objectContaining({ id: 'l', kind: 'camberGain', side: 'min' })]);
  });
});
