/**
 * Round 10, L4c: the score graph's Kept / All buttons — a tried design hundreds of points worse no longer flattens
 * the kept line.
 */
import { describe, it, expect } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ScoreGraph, scoreRange } from '../src/app/panels/ScoreGraph';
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
