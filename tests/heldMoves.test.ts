/** Round 18, S3: characteristic-held moves — one characteristic changed, the others held (to first order). */
import { describe, it, expect } from 'vitest';
import { defaultDesign, toGeometry, activePointKeys, layoutOf } from '../src/app/store';
import { STATE_KEY } from '../src/app/anchors';
import { withVariables, type Variable } from '../src/core/optimize/corner';
import { HELD_KINDS, designCharacteristics, designJacobian, heldMove, heldCandidates, responseSlopes, type HeldKind } from '../src/core/optimize/characteristicMoves';
import { slow } from './slow';

const d = defaultDesign();
const g = toGeometry(d.geom);
const keys = activePointKeys(d.geom.kind, layoutOf(d.geom), d.geom.steerMechanism, d.geom.steeredAxle);
const vars: Variable[] = keys.flatMap((k) => [0, 1, 2].map((a) => ({ point: STATE_KEY[k] as Variable['point'], axis: a as 0 | 1 | 2, lo: -1e4, hi: 1e4 })));
const x0 = vars.map((v, j) => d.geom.points[keys[Math.floor(j / 3)]!][v.axis].value);
const travel = { droop: 50, bump: 50 };
const scale = vars.map(() => 50);
const cols = vars.map((_, j) => j);

describe('held moves', () => {
  const t0 = performance.now();
  const jac = designJacobian(g, vars, cols, x0, travel, HELD_KINDS)!;
  const ms = performance.now() - t0;

  it('the Jacobian of the default design: every characteristic, every coordinate, quickly', () => {
    expect(jac).not.toBeNull();
    expect(jac.kinds.length).toBeGreaterThanOrEqual(8);
    expect(jac.J[0]!.length).toBe(vars.length);
    // (One travel sweep per coordinate: well under a second for ~33 coordinates.)
    expect(ms).toBeLessThan(slow(3000));
  });

  for (const [kind, delta] of [['caster', 1], ['rollCenter', 15], ['camberGain', 0.3], ['toeGain', 0.1]] as [HeldKind, number][]) {
    it(`${kind} changed by ${delta}, the others held`, () => {
      const dx = heldMove(jac, kind, delta, scale, vars.length);
      expect(dx).not.toBeNull();
      const c1 = designCharacteristics(withVariables(g, vars, x0.map((v, j) => v + dx![j]!)), travel)!;
      const c0 = jac.c0;
      expect(c1[kind]! - c0[kind]!).toBeCloseTo(delta, 0);
      expect(Math.abs(c1[kind]! - c0[kind]! - delta)).toBeLessThan(Math.abs(delta) * 0.25);
      // The others: small next to what an ordinary move of the same size does to them.
      const size = Math.hypot(...dx!);
      for (const k of jac.kinds) {
        if (k === kind) continue;
        const i = jac.kinds.indexOf(k);
        const typical = Math.hypot(...jac.J[i]!) * size;
        expect(Math.abs(c1[k]! - c0[k]!)).toBeLessThan(Math.max(0.2 * typical, 1e-6));
      }
    });
  }

  it('candidates: mirrored pairs, named, within the ranges', () => {
    let seed = 3;
    const rand = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const lo = x0.map((v) => v - 25), hi = x0.map((v) => v + 25);
    const r = heldCandidates(x0, lo, hi, scale, [{ root: 'FL', jac }], 0.05, 8, { rand });
    expect(r.cands.length).toBe(8);
    expect(r.names[0]).toMatch(/^FL .+ [+−]$/);
    for (const c of r.cands) c.forEach((v, j) => { expect(v).toBeGreaterThanOrEqual(lo[j]! - 1e-9); expect(v).toBeLessThanOrEqual(hi[j]! + 1e-9); });
    // A pair: x + d and x − d.
    const s = r.cands[0]!.map((v, j) => v + r.cands[1]![j]! - 2 * x0[j]!);
    expect(Math.max(...s.map(Math.abs))).toBeLessThan(1e-9);
  });
});

describe('response slopes (the move log)', () => {
  it('finds the characteristic the score answers, its slope, and ranks it first', () => {
    let s = 7;
    const rand = () => ((s = (s * 16807) % 2147483647) / 2147483647) - 0.5;
    const recs = Array.from({ length: 60 }, () => {
      const a = rand(), b = rand();
      return { dc: { 'fl Camber gain': a, 'fl Track change': b }, dy: 3 * a + 0.05 * rand() };
    });
    const out = responseSlopes(recs);
    expect(out[0]!.key).toBe('fl Camber gain');
    expect(out[0]!.slope).toBeCloseTo(3, 1);
    expect(out[0]!.r).toBeGreaterThan(0.99);
    expect(Math.abs(out[1]!.r)).toBeLessThan(0.4);
    expect(out[0]!.n).toBe(60);
  });
  it('leaves out characteristics with too few tries or no change', () => {
    const recs = [
      ...Array.from({ length: 4 }, (_, i) => ({ dc: { few: i + 1 }, dy: i })),
      ...Array.from({ length: 6 }, () => ({ dc: { flat: 0 }, dy: 1 })),
    ];
    expect(responseSlopes(recs)).toEqual([]);
    expect(responseSlopes(recs, 3).map((r) => r.key)).toEqual(['few']);
  });
});
