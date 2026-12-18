import { describe, expect, it } from 'vitest';
import { DoubleWishbone, rockerFromCoilover, customFromWishbone, type DoubleWishboneGeometry } from '../src/core';
import { vec3, normalize, scale, dot } from '../src/core/math/vec3';
import { directionWords, worstDirections, RATED_CASES } from '../src/core/suspension/partForces';
import { SAMPLE_LAYOUTS, SAMPLE_MACPHERSON, SAMPLE_MULTILINK, SAMPLE_SWING_ARM, SAMPLE_TRAILING_ARM, SAMPLE_BEAM4 } from '../src/examples/sampleLayouts';

// Round 17, R10: each part's worst tire force direction (within the grip cone) and the least tire force that breaks it.
const C = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const lay = rockerFromCoilover(C.damper!.chassis, C.damper!.armPoint, 'lca');
const ROCKER: DoubleWishboneGeometry = { ...C, rocker: lay.rocker, damper: { chassis: lay.damper.chassis, arm: 'rocker', armPoint: lay.damper.armPoint } };
const CUSTOM: DoubleWishboneGeometry = { ...C, kind: 'custom', custom: customFromWishbone(C) };
const TYPES: [string, DoubleWishboneGeometry][] = [
  ['double wishbone', C], ['pushrod and rocker', ROCKER], ['MacPherson', SAMPLE_MACPHERSON], ['multilink', SAMPLE_MULTILINK],
  ['swing arm', SAMPLE_SWING_ARM], ['trailing arm', SAMPLE_TRAILING_ARM], ['custom', CUSTOM],
];

describe('part strength (round 17, R10)', () => {
  it.each(TYPES)('%s: every rated part has a strength, a direction in the grip cone (μ 2) and a place', (_, g) => {
    const c = new DoubleWishbone(g);
    const s = c.partStrength()!;
    expect(s.length).toBeGreaterThan(2);
    for (const p of s) {
      expect(p.multiple).toBeGreaterThan(0);
      expect(Math.hypot(p.dir.x, p.dir.y, p.dir.z)).toBeCloseTo(1, 9);
      expect(p.dir.y).toBeGreaterThan(0);
      expect(Math.hypot(p.dir.x, p.dir.z) / p.dir.y).toBeLessThanOrEqual(2 + 1e-9);
      expect(p.at).not.toBeNull();
    }
    // Weakest first.
    for (let i = 1; i < s.length; i++) expect(s[i]!.multiple).toBeGreaterThanOrEqual(s[i - 1]!.multiple);
  });

  it('no direction in the cone breaks a part with less force than its strength says (checked against partForces)', () => {
    const c = new DoubleWishbone(C);
    const st = c.design();
    const strength = c.partStrength()!;
    const rated = c.partRatings()!;
    // Sample the cone again on a different grid: each part's force per newton never beats its worst direction's.
    const dirs = [];
    for (let a = -2; a <= 2; a += 0.25) for (let b = -2; b <= 2; b += 0.25) if (Math.hypot(a, b) <= 2) dirs.push(normalize(vec3(a, 1, b)));
    const f = c.partForces(st, dirs)!;
    for (const p of strength) {
      const gain = (rated.get(p.part)! * 4.5) / 3 / p.multiple;
      for (const list of f) expect(list.find((q) => q.part === p.part)!.force).toBeLessThanOrEqual(gain * (1 + 1e-6));
      // And the worst direction does load it that much.
      const at = c.partForces(st, [p.dir])![0]!.find((q) => q.part === p.part)!.force;
      expect(at).toBeCloseTo(gain, 6);
    }
  });

  it('the worst direction is at least as bad as any rated case (so no part is stronger than its rating says)', () => {
    const c = new DoubleWishbone(C);
    for (const p of c.partStrength()!) {
      // A rated case's force (per N static) loads the part at most r0; per N of tire force at most r0 / |case|. The worst
      // direction's force per N is ≥ every case's per N, so the breaking multiple is ≤ limit ÷ 3 × the case's size.
      expect(p.multiple).toBeLessThanOrEqual((4.5 / 3) * Math.max(...RATED_CASES.map((v) => Math.hypot(v.x, v.y, v.z))) + 1e-9);
    }
  });

  it('a coilover is loaded most by a force that moves the wheel up along its travel (up, not sideways)', () => {
    const c = new DoubleWishbone(C);
    const coil = c.partStrength()!.find((p) => p.part === 'coilover and its mounts')!;
    expect(coil.dir.y).toBeGreaterThan(0.55);
  });

  it('a wider grip cone can only find a weaker direction; a narrower only a stronger', () => {
    const c = new DoubleWishbone(C);
    const by = (grip: number) => new Map(c.partStrength(4.5, grip)!.map((p) => [p.part, p.multiple]));
    const narrow = by(0.5), mid = by(2), wide = by(3);
    for (const [part, m] of mid) {
      expect(m).toBeLessThanOrEqual(narrow.get(part)! * (1 + 1e-6));
      expect(wide.get(part)!).toBeLessThanOrEqual(m * (1 + 1e-6));
    }
  });

  it('scales with the limit', () => {
    const c = new DoubleWishbone(C);
    const a = c.partStrength(4.5)!, b = c.partStrength(3)!;
    for (const p of a) expect(b.find((q) => q.part === p.part)!.multiple).toBeCloseTo((p.multiple * 3) / 4.5, 9);
  });

  it('none for a solid axle', () => {
    expect(new DoubleWishbone(SAMPLE_BEAM4).partStrength()).toBeNull();
  });

  it('worstDirections: one part loaded by a fixed direction is worst along it (clamped to the cone)', () => {
    const u = normalize(vec3(0.3, 1, -0.4));
    const basis = [[{ name: 'rod', lambda: [u.x] }], [{ name: 'rod', lambda: [u.y] }], [{ name: 'rod', lambda: [u.z] }]];
    const [w] = worstDirections(basis, (j) => [{ part: j.name, force: Math.abs(j.lambda[0]!) }]);
    expect(dot(w!.dir, u)).toBeCloseTo(1, 6);
    expect(w!.gain).toBeCloseTo(1, 6);
    // Outside the cone: the best is on its edge, toward it.
    const v = normalize(vec3(4, 1, 0));
    const [x] = worstDirections([[{ name: 'rod', lambda: [v.x] }], [{ name: 'rod', lambda: [v.y] }], [{ name: 'rod', lambda: [v.z] }]], (j) => [{ part: j.name, force: Math.abs(j.lambda[0]!) }]);
    expect(x!.dir.x / x!.dir.y).toBeCloseTo(2, 6);
    expect(x!.dir.z).toBeCloseTo(0, 6);
    expect(scale(x!.dir, 1).y).toBeGreaterThan(0);
  });

  it('directionWords: the larger parts first, small ones left out', () => {
    expect(directionWords(normalize(vec3(0.05, 0.8, -0.6)))).toBe('up 80 %, back 60 %');
    expect(directionWords(normalize(vec3(-1, 1, 0)))).toBe('up 71 %, in 71 %');
  });
});
