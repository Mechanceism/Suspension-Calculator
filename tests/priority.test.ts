/**
 * Round 47, B1: a goal's Priority (Must, High, Normal, Low, If possible, Custom) in place of a weight and a level.
 */
import { describe, expect, it } from 'vitest';
import { PRIORITIES, PRIORITY_WEIGHTS, newRow, priorityOf, withPriority } from '../src/app/goalList';

const f = (v: number) => ({ text: String(v), value: v });

describe('goal priority (round 47, B1)', () => {
  it('lists the choices most important first', () => {
    expect(PRIORITIES.map((p) => p.id)).toEqual(['must', 'high', 'normal', 'low', 'ifPossible', 'custom']);
  });
  it('a new goal is Normal', () => {
    expect(priorityOf(newRow('bumpSteer'))).toBe('normal');
  });
  it('reads a level first, then the weight; another weight is Custom', () => {
    expect(priorityOf({ level: 'must', weight: f(3) })).toBe('must');
    expect(priorityOf({ level: 'ifPossible', weight: f(1) })).toBe('ifPossible');
    expect(priorityOf({ weight: f(4) })).toBe('high');
    expect(priorityOf({ weight: f(0.25) })).toBe('low');
    expect(priorityOf({ weight: f(2.5) })).toBe('custom');
    expect(priorityOf({ weight: f(0) })).toBe('custom');
  });
  it('choosing one sets the level and the weight, and lowering one goal leaves the others as they are', () => {
    expect(withPriority('high', { weight: f(1) })).toEqual({ level: undefined, weight: f(PRIORITY_WEIGHTS.high) });
    expect(withPriority('low', { weight: f(1) })).toEqual({ level: undefined, weight: f(0.25) });
    expect(withPriority('must', { weight: f(4) })).toEqual({ level: 'must', weight: f(1) });
    expect(withPriority('custom', { weight: f(2.5) })).toEqual({ level: undefined, weight: f(2.5) });
    const rows = [newRow('bumpSteer'), newRow('camberGain'), newRow('kpi')];
    const changed = rows.map((r, i) => (i === 1 ? { ...r, ...withPriority('low', r) } : r));
    expect(changed.map(priorityOf)).toEqual(['normal', 'low', 'normal']);
    expect(changed[0]).toBe(rows[0]);
  });
});
