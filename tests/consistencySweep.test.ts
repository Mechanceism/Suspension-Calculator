import { describe, it, expect } from 'vitest';
import { quadAt, split, MOVES } from '../scripts/consistency';

describe('round 43: the consistency sweeps\' trend and jumps', () => {
  it('the local trend is a quadratic fitted to the neighbours', () => {
    const xs = [-2, -1, 0, 1, 2, 3], f = (x: number) => 3 + 2 * x - 0.5 * x * x;
    expect(quadAt(xs, xs.map(f), 0.5)).toBeCloseTo(f(0.5), 9);
    expect(quadAt([0, 1], [1, 3], 0)).toBe(2); // (too few: their mean)
  });

  it('a smooth curve with a little noise has its floor; a step in it is a jump, found where it is', () => {
    const xs = Array.from({ length: 41 }, (_, i) => -10 + i * 0.5);
    const noise = (i: number) => ((i * 7919) % 13) / 13 - 0.5; // (between -0.5 and 0.5 ms, fixed)
    const smooth = xs.map((x, i) => 34000 + 3 * x + 0.2 * x * x + noise(i));
    const a = split(xs, smooth, 2.5);
    expect(a.jumps).toEqual([]);
    expect(a.floor).toBeGreaterThan(0.05);
    expect(a.floor).toBeLessThan(1);
    const stepped = smooth.map((t, i) => (i === 24 ? t - 300 : t)); // (one design 0.3 s quicker: another way taken)
    const b = split(xs, stepped, 2.5);
    expect(b.jumps).toContain(24);
    expect(Math.abs(b.res[24]!)).toBeGreaterThan(250);
  });

  it('each move is a point\'s coordinate on a front or rear design', () => {
    for (const m of Object.values(MOVES)) {
      expect(['FL', 'RL']).toContain(m.root);
      expect(m.pts.every((p) => /^(uca|lca|tieRod)\.(fwd|aft|out|inner)$/.test(p))).toBe(true);
    }
  });
});
