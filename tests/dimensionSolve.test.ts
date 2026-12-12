import { describe, expect, it } from 'vitest';
import { defaultDesign, toGeometry } from '../src/app/store';
import { resolveDimensions, dimensionValue, dimensionTolerance, DIM_MEASURES, isAngleMeasure, type DimensionSpec } from '../src/core/suspension/dimensions';
import type { HardpointId } from '../src/core/optimize/corner';
import { boundedLeastSquares } from '../src/core/optimize/leastSquares';

const g = toGeometry(defaultDesign().geom);

/** Ask for the value now + a change, moving only `free` (all three axes). */
function solve(a: HardpointId, b: HardpointId, measure: DimensionSpec['measure'], travel: number | null, change: number, free: HardpointId = b) {
  const now = dimensionValue(g, { a, b, measure, value: 0, travel })!;
  const spec: DimensionSpec = { a, b, measure, value: now + change, travel };
  const r = resolveDimensions(g, [spec], (p) => p !== free);
  return { r, spec, got: dimensionValue(r.geometry, spec)! };
}

// The held-dimension solver with one point free on all three axes (found in round 9, K4: it moved nothing).
describe('held-dimension solver, one point free', () => {
  it('two chassis pivots lined up along the car: every measure, either point', () => {
    // UCA front and rear pivots differ only in Z: X and Y have zero slope for most measures.
    // (Not the front-view angle: lined up along Z, they are one point in the front view — no angle to set.)
    for (const m of DIM_MEASURES.filter((x) => x !== 'front')) {
      const change = isAngleMeasure(m) ? 2 : 5;
      for (const free of ['ucaAft', 'ucaFwd'] as const) {
        const { r, spec, got } = solve('ucaFwd', 'ucaAft', m, null, change, free);
        expect(r.violated, `${m} moving ${free}`).toEqual([]);
        expect(Math.abs(got - spec.value)).toBeLessThan(dimensionTolerance(spec));
      }
    }
  });

  it('at ride height and at a travel position, across the suspension', () => {
    for (const travel of [0, 25, -20]) {
      for (const [a, b] of [['lcaFwd', 'lcaOut'], ['trInner', 'trOuter'], ['ucaOut', 'lcaOut']] as const) {
        for (const m of ['distance', 'dy', 'front'] as const) {
          const { r, spec, got } = solve(a, b, m, travel, m === 'front' ? 1 : 3);
          expect(r.violated, `${a}→${b} ${m} @${travel}`).toEqual([]);
          expect(Math.abs(got - spec.value)).toBeLessThan(dimensionTolerance(spec));
        }
      }
    }
  });

  it('moves the free point as little as possible (along the line for a distance)', () => {
    const { r } = solve('ucaFwd', 'ucaAft', 'distance', null, 5);
    const moved = r.moved.filter((x) => Math.abs(x.value - [g.uca.aft.x, g.uca.aft.y, g.uca.aft.z][x.axis]!) > 1e-3);
    expect(moved.map((x) => x.axis)).toEqual([2]);
  });
});

describe('least squares: central differences', () => {
  // r = (√(x² + 1) − 2)·1e4 has zero slope in y at y = 0 when written as distance from (0, y, z)… a simple stand-in:
  // a distance along z with x, y free, the same shape as the pivots above.
  const f = (x: number[]) => [(Math.hypot(x[0]!, x[1]!, x[2]! + 300) - 305) / 1e-4, ...x.map((v) => v * 1e-3)];
  const lo = [-1000, -1000, -1000], hi = [1000, 1000, 1000];

  it('forward differences alone stall here; central ones (with the damping floor) reach it', () => {
    const fwd = boundedLeastSquares(f, [0, 0, 0], lo, hi, { maxIterations: 80, step: 1e-4, relTol: 1e-12, xTol: 1e-9 });
    expect(fwd.status).toBe('stalled');
    const cen = boundedLeastSquares(f, [0, 0, 0], lo, hi, { maxIterations: 80, step: 1e-4, relTol: 1e-12, xTol: 1e-9, central: true, dampFloor: 1e-6 });
    expect(Math.abs(Math.hypot(cen.x[0]!, cen.x[1]!, cen.x[2]! + 300) - 305)).toBeLessThan(1e-3);
    expect(Math.abs(cen.x[0]!) + Math.abs(cen.x[1]!)).toBeLessThan(1e-3);
  });

  it('central differences step inward at a bound', () => {
    const g1 = (x: number[]) => [x[0]! - 1, x[1]! * 2 - 1];
    const r = boundedLeastSquares(g1, [0, 0], [0, 0], [5, 5], { central: true, step: 0.01 });
    expect(r.x[0]).toBeCloseTo(1, 6);
    expect(r.x[1]).toBeCloseTo(0.5, 6);
  });
});
