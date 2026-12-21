/**
 * Round 13, O3: the planned line — the least curvature (with a term on its change) within the track less the car's
 * width and a margin; outside – apex – outside, not the shortest.
 */
import { describe, expect, it } from 'vitest';
import { plannedLine, lineAt, solveBoxQP, bandedCholeskySolve, LINE_MARGIN, LINE_MARGIN_SHARE, type LineSegment } from '../src/core/tests/line';
import { slow } from './slow';

const seg = (path: 'straight' | 'left' | 'right', distance: number, radius = 0, trackWidth?: number): LineSegment =>
  ({ distance, path, radius, grade: 0, bank: 0, ...(trackWidth !== undefined ? { trackWidth } : {}) });
const maxAbs = (a: Float64Array, from = 0, to = a.length) => { let m = 0; for (let i = from; i < to; i++) m = Math.max(m, Math.abs(a[i]!)); return m; };

describe('the solver', () => {
  it('banded Cholesky solves a banded system', () => {
    // Tridiagonal 4 −1: A x = b with x = [1, 2, 3, 4].
    const A = [0, 1, 2, 3].map((i) => Float64Array.from([4, i < 3 ? -1 : 0]));
    const x = [1, 2, 3, 4];
    const b = Float64Array.from(x.map((v, i) => 4 * v - (i > 0 ? x[i - 1]! : 0) - (i < 3 ? x[i + 1]! : 0)));
    const s = bandedCholeskySolve(A, b);
    x.forEach((v, i) => expect(s[i]!).toBeCloseTo(v, 10));
  });
  it('box bounds: the unconstrained answer clamped where it must be, the rest re-solved', () => {
    // min ½ Σ (x_i − t_i)² + ½ Σ (x_{i+1} − x_i)² with x ≤ 1: H tridiagonal.
    const t = [0, 3, 0];
    const Hb = [Float64Array.from([2, -1]), Float64Array.from([3, -1]), Float64Array.from([2, 0])];
    const g = Float64Array.from(t.map((v) => -v));
    const r = solveBoxQP(Hb, g, Float64Array.from([-9, -9, -9]), Float64Array.from([9, 1, 9]));
    expect(r.x[1]!).toBeCloseTo(1, 12);
    // The others then minimise (x0 − 0)² + (1 − x0)²: 0.5.
    expect(r.x[0]!).toBeCloseTo(0.5, 10);
    expect(r.x[2]!).toBeCloseTo(0.5, 10);
  });
});

describe('the planned line', () => {
  // (The O3 geometry: the margin alone — O4's share of the room tested below.)
  const car = { carWidth: 1.4, marginShare: 0 };
  it('a straight: on the center', () => {
    const l = plannedLine([seg('straight', 100, 0, 6)], car);
    expect(maxAbs(l.n)).toBeLessThan(1e-6);
    expect(l.n.length).toBe(101);
  });
  it('a 90° turn: outside – apex – outside, a larger radius than the road, within the track', () => {
    const R = 20, w = 8;
    const l = plannedLine([seg('straight', 40, 0, w), seg('left', (Math.PI / 2) * R, R, w), seg('straight', 40, 0, w)], car);
    const half = (w - 1.4) / 2 - LINE_MARGIN;
    expect(maxAbs(l.n)).toBeLessThanOrEqual(half + 1e-9);
    const at = (t: number) => lineAt(l, t);
    const apex = 40 + (Math.PI / 4) * R;
    // In from the outside (right, n < 0), the inside (left) at the apex, out to the outside.
    expect(at(30).n).toBeLessThan(-half * 0.5);
    expect(at(apex).n).toBeGreaterThan(half * 0.95);
    // (Out to the outside again gradually: the curvature spread over the straight after it.)
    expect(at(40 + (Math.PI / 2) * R + 20).n).toBeLessThan(-half * 0.5);
    // Its sharpest bend is gentler than the road's 1/20.
    expect(maxAbs(l.k)).toBeLessThan((1 / R) * 0.75);
    expect(l.rounds).toBeLessThan(10 * l.n.length);
  });
  it('no track width: the Off the line lane (200 % of the car) — and narrower for a wider car', () => {
    const R = 15;
    const segs = [seg('straight', 30), seg('right', (Math.PI / 2) * R, R), seg('straight', 30)];
    const a = plannedLine(segs, car), b = plannedLine(segs, { carWidth: 1.4, laneCar: 1.2, marginShare: 0 });
    expect(maxAbs(a.n)).toBeCloseTo(1.4 / 2 - LINE_MARGIN, 6);
    // An optimize run's lane from a narrower starting car: less room.
    expect(maxAbs(b.n)).toBeCloseTo((2 * 1.2 - 1.4) / 2 - LINE_MARGIN, 6);
  });
  it('a slalom: straighter than the road; the curvature-rate term makes the reversals gentler', () => {
    const R = 15, d = 12, w = 5;
    const segs = [seg('straight', 20, 0, w), ...[0, 1, 2, 3, 4].map((i) => seg(i % 2 ? 'right' : 'left', d, R, w)), seg('straight', 20, 0, w)];
    const plain = plannedLine(segs, { ...car, rateLength: 0 });
    const smooth = plannedLine(segs, car);
    expect(maxAbs(plain.k)).toBeLessThan(1 / R);
    // The change of curvature along it, Σ (Δκ)² (what the rate term weighs).
    const jerk = (l: typeof plain) => { let m = 0; for (let i = 2; i < l.k.length - 1; i++) m += (l.k[i]! - l.k[i - 1]!) ** 2; return m; };
    expect(jerk(smooth)).toBeLessThan(jerk(plain));
  });
  it('O8b: by default the line keeps the car’s edges at least 0.45 m or 35 % of the room inside the track’s (O4: the middle 35 %)', () => {
    const R = 20, w = 8;
    const segs = [seg('straight', 40, 0, w), seg('left', (Math.PI / 2) * R, R, w), seg('straight', 40, 0, w)];
    const l = plannedLine(segs, { carWidth: 1.4 });
    const room = (w - 1.4) / 2;
    expect(LINE_MARGIN_SHARE).toBe(0.35);
    expect(LINE_MARGIN).toBe(0.45);
    // (Room 3.3 m: 35 % of it, 1.155 m, is more than 0.45 m.)
    expect(maxAbs(l.half)).toBeCloseTo(room * (1 - LINE_MARGIN_SHARE), 9);
    expect(maxAbs(l.n)).toBeLessThanOrEqual(room * 0.65 + 1e-9);
    // Still outside – apex – outside, less far out.
    expect(lineAt(l, 40 + (Math.PI / 4) * R).n).toBeGreaterThan(room * 0.65 * 0.95);
    // A narrow room: the 0.45 m margin is the larger (room 0.5 m: 35 % is 0.175 m): 0.05 m either way.
    const narrow = plannedLine([seg('left', 30, 20, 2.4)], { carWidth: 1.4 });
    expect(maxAbs(narrow.half)).toBeCloseTo(0.5 - Math.max(LINE_MARGIN, LINE_MARGIN_SHARE * 0.5), 9);
    // The stretch: the line's length per metre of road (shorter on the inside; a little longer crossing the road).
    expect(Math.min(...l.stretch)).toBeLessThan(1);
    expect(Math.max(...l.stretch)).toBeLessThan(1.05);
  });
  it('starts on the center; a segment narrower than the car: the line stays on the center there', () => {
    const l = plannedLine([seg('left', 20, 10, 6), seg('straight', 20, 0, 1.2), seg('right', 20, 10, 6)], car);
    expect(l.n[0]).toBe(0);
    for (let i = 0; i < l.n.length; i++) if (l.segment[i] === 1) expect(Math.abs(l.n[i]!)).toBeLessThan(1e-9);
  });
  it('a long course: at most 2000 points, solved quickly', () => {
    const segs = Array.from({ length: 40 }, (_, i) => seg(i % 3 === 0 ? 'straight' : i % 3 === 1 ? 'left' : 'right', 100, 60, 10));
    const t0 = performance.now();
    const l = plannedLine(segs, car);
    expect(l.n.length).toBeLessThanOrEqual(2000);
    expect(performance.now() - t0).toBeLessThan(slow(2000));
  });
});
