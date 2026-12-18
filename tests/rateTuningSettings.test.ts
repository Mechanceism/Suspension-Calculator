// Round 10, L4k: the springs & dampers tuning's settings moved to the Optimize menu; the Tests page keeps its run
// with a line saying what it will tune.
import { describe, it, expect } from 'vitest';
import { rateTuningSummary, RATE_SPREAD_CHOICES, RATE_BUDGET_CHOICES, setRateSettings, useLoop } from '../src/app/testOptimize';

describe('rate tuning settings (L4k)', () => {
  it('says what is tuned, how far and how many tries', () => {
    expect(rateTuningSummary({ springs: true, dampers: true, knees: false, bars: false, spread: 2, budget: 30, withLoop: false }))
      .toBe('springs, dampers · range ÷/× 2 · 30 tries');
    // Round 16 R5d: the knees too (on unless unticked).
    expect(rateTuningSummary({ springs: false, dampers: true, bars: false, spread: 2, budget: 30, withLoop: false }))
      .toBe('dampers (with knees) · range ÷/× 2 · 30 tries');
    expect(rateTuningSummary({ springs: false, dampers: false, bars: true, spread: 1.5, budget: 15, withLoop: true }))
      .toBe('anti-roll bars · range ÷/× 1.5 · 15 tries · also inside Optimize / Improve');
    expect(rateTuningSummary({ springs: false, dampers: false, bars: false, spread: 4, budget: 100, withLoop: false }))
      .toMatch(/^nothing/);
  });

  it('offers the choices the defaults are among', () => {
    const r = useLoop.getState().rates;
    expect(RATE_SPREAD_CHOICES).toContain(r.spread);
    expect(RATE_BUDGET_CHOICES).toContain(r.budget);
  });

  it('a change in the menu is what the page line shows', () => {
    setRateSettings({ springs: true, dampers: false, bars: false, spread: 2.5, budget: 60, withLoop: true });
    expect(rateTuningSummary(useLoop.getState().rates)).toBe('springs · range ÷/× 2.5 · 60 tries · also inside Optimize / Improve');
  });
});
