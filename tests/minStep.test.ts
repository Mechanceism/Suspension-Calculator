import { describe, it, expect } from 'vitest';
import { roundSteps, stepLabel, setMinStep, useLoop, MIN_STEP_CHOICES } from '../src/app/testOptimize';

// Round 10, L4h: the user picks how far down a round's move is tried.
describe('smallest step of a round', () => {
  it('the steps halve from the full move down to the smallest chosen', () => {
    expect(roundSteps(0.5)).toEqual([1, 0.5]);
    expect(roundSteps(0.25)).toEqual([1, 0.5, 0.25]);
    expect(roundSteps(0.125)).toEqual([1, 0.5, 0.25, 0.125]);
    expect(roundSteps(0.0625)).toEqual([1, 0.5, 0.25, 0.125, 0.0625]);
    // Never fewer than the full and the half.
    expect(roundSteps(1)).toEqual([1, 0.5]);
  });

  it('written as full, ½, ¼, ⅛, 1/16; the choice is kept, ¼ by default', () => {
    expect([1, ...MIN_STEP_CHOICES].map(stepLabel)).toEqual(['full', '½', '¼', '⅛', '1/16']);
    expect(useLoop.getState().minStep).toBe(0.25);
    setMinStep(0.0625);
    expect(useLoop.getState().minStep).toBe(0.0625);
    setMinStep(0.25);
  });
});
