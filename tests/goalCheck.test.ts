/** Round 16, R4c: the goal check above Run. */
import { describe, it, expect } from 'vitest';
import { goalCheck, checkDesigns, type CheckDesign, type FreeValue } from '../src/app/goalCheck';
import { newRow, type GoalRow } from '../src/app/goalList';
import { defaultDesign, type AppState } from '../src/app/store';

const front: CheckDesign = { root: 'FL', steered: ['FL', 'FR'] };
const rear: CheckDesign = { root: 'RL', steered: [] };
const fore = (root: FreeValue['root'] = 'FL'): FreeValue => ({ root, point: 'ucaOut', axis: 2 });
const side = (root: FreeValue['root'] = 'FL'): FreeValue => ({ root, point: 'lcaOut', axis: 0 });
const keys = (rows: GoalRow[], free: FreeValue[], o: Partial<Parameters<typeof goalCheck>[0]> = {}) =>
  goalCheck({ rows, designs: [front, rear], free, car: false, ...o }).map((n) => n.key);

describe('goalCheck', () => {
  it('flags a free steering axis with nothing holding the trail, and offers Recentering for the steered corners', () => {
    const n = goalCheck({ rows: [], designs: [front, rear], free: [fore()], car: false });
    expect(n.map((x) => x.key)).toEqual(['recenter.FL']);
    expect(n[0]!.add).toEqual({ kind: 'recentering', label: 'Recentering', corners: ['FL', 'FR'] });
    expect(n[0]!.text).toMatch(/caster and trail are free/);
  });
  it('a recentering, caster or trail goal on those corners, or a limit above 0, holds it', () => {
    for (const k of ['recentering', 'caster', 'trail'] as const) expect(keys([newRow(k)], [fore()])).toEqual([]);
    expect(keys([newRow('trail', ['RL', 'RR'])], [fore()])).toEqual(['recenter.FL']);
    expect(keys([{ ...newRow('caster'), on: false }], [fore()])).toEqual(['recenter.FL']);
    expect(keys([], [fore()], { bounds: [{ kind: 'trail', min: 5, max: 60 }] })).toEqual([]);
    // The default limits let the trail reach 0 or below: not held.
    expect(keys([], [fore()], { bounds: [{ kind: 'trail', min: -10, max: 60 }, { kind: 'caster', min: -1, max: 12 }] })).toEqual(['recenter.FL']);
  });
  it('flags a free scrub radius unless a scrub goal or limit holds it', () => {
    expect(keys([], [side()])).toEqual(['scrub.FL']);
    expect(keys([newRow('scrubLimit')], [side()])).toEqual([]);
    expect(keys([newRow('scrubRadius')], [side()])).toEqual([]);
    expect(keys([], [side()], { bounds: [{ kind: 'scrubRadius', min: -40, max: 80 }] })).toEqual([]);
  });
  it('says nothing about designs that do not steer, or points that do not place the axis', () => {
    expect(keys([], [fore('RL'), side('RL')])).toEqual([]);
    expect(keys([], [{ root: 'FL', point: 'lcaFwd', axis: 2 }, { root: 'FL', point: 'trInner', axis: 0 }])).toEqual([]);
  });
  it('flags grip goals with no rollover goal on the whole car only', () => {
    const free = [{ root: 'FL' as const, point: 'lcaFwd', axis: 1 }];
    expect(keys([newRow('grip')], free, { car: true })).toEqual(['rollover']);
    expect(keys([newRow('grip')], free)).toEqual([]);
    expect(keys([newRow('grip'), newRow('rollover')], free, { car: true })).toEqual([]);
    expect(keys([newRow('roll')], free, { car: true })).toEqual([]);
    expect(keys([newRow('grip')], [], { car: true })).toEqual([]);
  });
  it('reads the designs from the app: the default car steers its front design', () => {
    const s = defaultDesign() as AppState;
    const d = checkDesigns(s);
    expect(d.find((x) => x.root === 'FL')!.steered).toEqual(['FL', 'FR']);
    expect(d.filter((x) => x.root !== 'FL').every((x) => x.steered.length === 0)).toBe(true);
    expect(checkDesigns(s, 'FL').map((x) => x.root)).toEqual(['FL']);
  });
});
