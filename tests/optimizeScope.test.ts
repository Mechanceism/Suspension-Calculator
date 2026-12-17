import { describe, it, expect } from 'vitest';
import { pickScope, scopeLine, useLoop } from '../src/app/testOptimize';

describe('round 15, Q1: the optimize For scope', () => {
  it('defaults to all enabled tests when two or more are enabled, else this test', () => {
    expect(pickScope(null, 0)).toBe('test');
    expect(pickScope(null, 1)).toBe('test');
    expect(pickScope(null, 2)).toBe('all');
    expect(pickScope(null, 5)).toBe('all');
  });
  it("the user's choice holds whatever the count", () => {
    expect(pickScope('test', 3)).toBe('test');
    expect(pickScope('all', 1)).toBe('all');
  });
  it('starts with no choice (not saved: a reload goes back to the default)', () => {
    expect(useLoop.getState().scopePick).toBeNull();
  });
  it("the log's first line names what is scored", () => {
    expect(scopeLine('all', [{ name: 'Skidpad' }, { name: 'Lap' }, { name: 'Bumps' }])).toBe('Scoring: all 3 enabled tests (Skidpad, Lap, Bumps)');
    expect(scopeLine('test', [{ name: 'Lap' }])).toMatch(/^Scoring: this test only \(Lap\)/);
  });
});
