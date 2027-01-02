/** Round 47, B4: the wide screen's stages (src/core/optimize/wideScreen.ts). */
import { describe, expect, it } from 'vitest';
import { oneAtATime, coordinateEffects, mattering, latinHypercube, mixedWide, together, modelPool, freeCoords } from '../src/core/optimize/wideScreen';
import { rng } from '../src/core/optimize/search';

const x = [0, 0, 0, 5], lo = [-1, -1, -1, 5], hi = [1, 1, 1, 5], scale = [2, 2, 0, 0];

describe('the wide screen', () => {
  it('each free coordinate alone, both ways, at three sizes (clamped, none repeated)', () => {
    expect(freeCoords(lo, hi, scale)).toEqual([0, 1]);
    const m = oneAtATime(x, lo, hi, scale, 0.1);
    expect(m.length).toBe(12);
    expect(m.filter((q) => q.i === 0).map((q) => q.x[0])).toEqual([0.1, -0.1, 0.2, -0.2, 0.4, -0.4]);
    expect(m.every((q) => q.x.every((v, i) => i === q.i || v === x[i]))).toBe(true);
    // (At its end a coordinate's moves that clamp to the same place are one try.)
    expect(oneAtATime([1, 0, 0, 5], lo, hi, scale, 0.1).filter((q) => q.i === 0).map((q) => q.x[0])).toEqual([0.9, 0.8, 0.6]);
    // (Those `ok` turns down left out.)
    expect(oneAtATime(x, lo, hi, scale, 0.1, (c) => c[1]! >= 0).filter((q) => q.i === 1).every((q) => q.sign === 1)).toBe(true);
  });

  it('keeps the coordinates that change the score, largest first; one that breaks the car counts as large', () => {
    const m = oneAtATime([0, 0, 0, 0], [-1, -1, -1, -1], [1, 1, 1, 1], [2, 2, 2, 2], 0.1, () => true, [1]);
    // coordinate 0: −3 one way; 1: a tiny change; 2: fails one way; 3: +1 both ways
    const sc = [7, 13, 10.001, 10, null, 10, 11, 11];
    const e = coordinateEffects(m, sc, 10);
    expect(e.map((q) => q.i)).toEqual([0, 1, 2, 3]);
    expect(e[0]!.best).toBe(-3);
    expect(e[0]!.move![0]).toBeCloseTo(0.2);
    expect(e[2]!.spread).toBe(3);
    expect(e[3]!.best).toBe(0);
    expect(mattering(e)).toEqual([0, 2, 3]);
    expect(mattering(e, 0.05, 2)).toEqual([0, 2]);
    expect(mattering(coordinateEffects(m, m.map(() => 10), 10))).toEqual([]);
  });

  it('a Latin hypercube: one point in each slice of every coordinate, the same from the same seed', () => {
    const pts = latinHypercube(10, 3, rng(5));
    expect(pts.length).toBe(10);
    for (let d = 0; d < 3; d++) expect(pts.map((p) => Math.floor(((p[d]! + 1) / 2) * 10)).sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    expect(latinHypercube(10, 3, rng(5))).toEqual(pts);
  });

  it('mixed moves in mirrored pairs over the coordinates that matter only; the good single moves together', () => {
    const c = mixedWide(x, lo, hi, scale, [0], 0.1, 6, rng(2));
    expect(c.length).toBe(6);
    for (let k = 0; k < 6; k += 2) expect(c[k]![0]).toBeCloseTo(-c[k + 1]![0]!);
    expect(c.every((q) => q[1] === 0 && q[2] === 0 && Math.abs(q[0]!) <= 0.2 + 1e-12)).toBe(true);
    expect(modelPool(x, lo, hi, scale, [0, 1], 0.2, 10, rng(3)).length).toBe(10);
    const e = [{ i: 0, spread: 1, best: -1, move: [0.2, 0, 0, 5] }, { i: 1, spread: 1, best: -0.5, move: [0, -0.4, 0, 5] }, { i: 2, spread: 1, best: 0, move: null }];
    expect(together(x, e)).toEqual([[0.2, -0.4, 0, 5], [0.1, -0.2, 0, 5], [0.05, -0.1, 0, 5]]);
    expect(together(x, e.slice(0, 1))).toEqual([]);
  });
});
