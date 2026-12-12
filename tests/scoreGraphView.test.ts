/**
 * Round 10, L4c: the score graph's Kept / All buttons — a tried design hundreds of points worse no longer flattens
 * the kept line.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScoreGraph, scoreRange, scoreAxis, pointsFrom, logOf, unLog } from '../src/app/panels/ScoreGraph';
import type { ScorePoint } from '../src/app/testOptimize';

// The loop's trace on Autocross (complex) (L4a check): kept 100.76 → 100.17, tries up to 7405.
const TRACE: ScorePoint[] = [
  { t: 10, score: 100.76, kept: true },
  { t: 240, score: 100.17, kept: false }, { t: 255, score: 100.43, kept: false }, { t: 270, score: 100.59, kept: false }, { t: 276, score: 100.17, kept: true },
  { t: 330, score: 7404.98, kept: false }, { t: 350, score: 200.09, kept: false }, { t: 370, score: 3896.29, kept: false },
];

describe('round 10 L4c: score graph Kept / All', () => {
  it('Kept scales to the kept line (with room around it); All to every point', () => {
    const k = scoreRange(TRACE, 'kept');
    expect(k.y0).toBeLessThanOrEqual(100.17);
    expect(k.y1).toBeGreaterThanOrEqual(100.76);
    // The kept line's 0.6-point change fills a good part of the axis.
    expect((100.76 - 100.17) / (k.y1 - k.y0)).toBeGreaterThan(0.25);
    const a = scoreRange(TRACE, 'all');
    expect(a.y0).toBeLessThanOrEqual(100.17);
    expect(a.y1).toBeGreaterThanOrEqual(7404.98);
    expect((100.76 - 100.17) / (a.y1 - a.y0)).toBeLessThan(0.001);
  });

  it('one kept design: still a usable axis around it, and only a little room around the line', () => {
    const one = scoreRange([{ t: 0, score: 50, kept: true }], 'kept');
    expect(one.y0).toBeLessThan(50);
    expect(one.y1).toBeGreaterThan(50);
    expect(one.y1 - one.y0).toBeLessThan(5);
    const r = scoreRange([{ t: 0, score: 10, kept: true }, { t: 1, score: 9, kept: true }, { t: 2, score: 9.05, kept: false }], 'kept');
    expect(r.y0).toBeLessThanOrEqual(9);
    expect(r.y0).toBeGreaterThan(8);
  });

  it('draws the far tries as marks at the edge, counted in the caption, with both buttons', () => {
    const html = renderToStaticMarkup(createElement(ScoreGraph, { points: TRACE }));
    expect(html).toContain('>Kept</button>');
    expect(html).toContain('>All</button>');
    expect(html).toMatch(/aria-pressed="true"[^>]*>Kept</);
    expect(html.match(/class="pt-off"/g)).toHaveLength(3);
    expect(html).toContain('3 off the scale (▲▼)');
    // Every kept design is a dot on the line; the near tries are dots too.
    expect(html.match(/<circle/g)).toHaveLength(2 + 3);
  });
});

// L4j (user, after a 9-minute run 100.76 → 3.27): the small gains after the first big drop couldn't be seen.
const DROP: ScorePoint[] = [
  { t: 10, score: 100.76, kept: true }, { t: 60, score: 99.2, kept: true }, { t: 120, score: 4.1, kept: true },
  { t: 200, score: 3.9, kept: true }, { t: 300, score: 3.5, kept: true }, { t: 400, score: 3.27, kept: true }, { t: 410, score: 3.4, kept: false },
];

describe('round 10 L4j: score graph log scale and zoom from a point', () => {
  it('log scale: the gains after the drop get a share of the axis they lack on the linear one', () => {
    const share = (a: ReturnType<typeof scoreAxis>) => (a.f(4.1) - a.f(3.27)) / (a.y1 - a.y0);
    const lin = scoreAxis(DROP, 'kept', false), lg = scoreAxis(DROP, 'kept', true);
    expect(share(lin)).toBeLessThan(0.01);
    expect(share(lg)).toBeGreaterThan(0.05);
    // Ticks: 0 / 1, 2, 5 × 10ⁿ within the axis, in score units.
    expect(lg.ticks).toEqual(expect.arrayContaining([5, 10, 20, 50, 100]));
    for (const y of lg.ticks) { expect(lg.f(y)).toBeGreaterThanOrEqual(lg.y0 - 1e-9); expect(lg.f(y)).toBeLessThanOrEqual(lg.y1 + 1e-9); }
    expect(unLog(logOf(3.27))).toBeCloseTo(3.27, 9);
    expect(logOf(0)).toBe(0);
  });

  it('log scale, a narrow range: linear ticks inside it', () => {
    const a = scoreAxis([{ t: 0, score: 3.5, kept: true }, { t: 1, score: 3.27, kept: true }], 'kept', true);
    expect(a.ticks.length).toBeGreaterThanOrEqual(2);
    for (const y of a.ticks) { expect(y).toBeGreaterThan(3); expect(y).toBeLessThan(4); }
    expect(a.digits).toBeGreaterThan(0);
  });

  it('zoom from a point: the points from then on, the design kept then carried to the start', () => {
    const z = pointsFrom(DROP, 150);
    expect(z[0]).toEqual({ t: 150, score: 4.1, kept: true });
    expect(z.slice(1).map((p) => p.t)).toEqual([200, 300, 400, 410]);
    // From a kept point: no duplicate.
    expect(pointsFrom(DROP, 200).map((p) => p.t)).toEqual([200, 300, 400, 410]);
    expect(pointsFrom(DROP, 0)).toBe(DROP);
    // Zoomed, the kept line's 4.1 → 3.27 fills the axis even on the linear scale.
    const a = scoreAxis(z, 'kept', false);
    expect((a.f(4.1) - a.f(3.27)) / (a.y1 - a.y0)).toBeGreaterThan(0.4);
  });

  it('a Log button', () => {
    const html = renderToStaticMarkup(createElement(ScoreGraph, { points: DROP }));
    expect(html).toMatch(/aria-pressed="false"[^>]*>Log</);
    expect(html).toContain('zoom-in');
  });
});
