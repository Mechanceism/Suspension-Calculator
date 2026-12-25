// Round 28, C2: every corner type as a custom linkage that moves exactly as it does — camber, toe, the coilover's
// length (its motion ratio), KPI, caster and the roll center through travel, and toe with steering.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, toGeometry } from '../src/app/store';
import { DoubleWishbone, characteristics, customFreedom, customProblems } from '../src/core';
import { customOf, customRefusal } from '../src/core/suspension/asCustom';
import type { DoubleWishboneGeometry } from '../src/core/suspension/doubleWishbone';

const travels = [-45, -20, 0, 25, 50];

/** The active corner's design after `setup`. */
function geometryAfter(setup: () => void): DoubleWishboneGeometry {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  useApp.getState().setActiveCorner('FL');
  setup();
  return toGeometry(useApp.getState().geom);
}

function sameMotion(g: DoubleWishboneGeometry) {
  const c = customOf(g);
  if ('refused' in c) throw new Error(c.refused);
  expect(customProblems(c)).toEqual([]);
  expect(customFreedom(c)).toBe(1);
  // (As the store builds it: a custom linkage's coilover from its body; no separate rocker.)
  const { rocker: _r, ...rest } = g;
  const cg: DoubleWishboneGeometry = { ...rest, kind: 'custom', custom: c, ...(g.damper ? { damper: { ...g.damper, arm: 'upright' } } : {}) };
  const a = new DoubleWishbone(g).sweep(travels, (t) => ({ travel: t }));
  const b = new DoubleWishbone(cg).sweep(travels, (t) => ({ travel: t }));
  a.forEach((s, i) => {
    expect(b[i]!.solve.status).toBe('converged');
    const ca = characteristics(s), cb = characteristics(b[i]!);
    expect(cb.camber).toBeCloseTo(ca.camber, 7);
    expect(cb.toe).toBeCloseTo(ca.toe, 7);
    expect(cb.damperLength!).toBeCloseTo(ca.damperLength!, 5);
    expect(cb.kpi).toBeCloseTo(ca.kpi, 2);
    expect(cb.caster).toBeCloseTo(ca.caster, 2);
    if (ca.rollCenterHeight !== null && Math.abs(ca.rollCenterHeight) < 2000) expect(cb.rollCenterHeight!).toBeCloseTo(ca.rollCenterHeight, -0.5);
  });
  for (const rack of [-12, 12]) {
    expect(characteristics(new DoubleWishbone(cg).solve({ rack })).toe).toBeCloseTo(characteristics(new DoubleWishbone(g).solve({ rack })).toe, 7);
  }
  return c;
}

beforeEach(() => { useApp.getState().applyDesign(defaultDesign(), null, null); });

describe('a corner type as a custom linkage moves as it does', () => {
  it('double wishbone: the coilover on the lower arm, the upper arm, the upright', () => {
    expect(sameMotion(geometryAfter(() => {})).damperBody).toBe('lca');
    expect(sameMotion(geometryAfter(() => useApp.getState().setDamperArm('uca'))).damperBody).toBe('uca');
    expect(sameMotion(geometryAfter(() => useApp.getState().setDamperArm('upright'))).damperBody).toBe('upright');
  });
  it('double wishbone with a pushrod and rocker: the rocker a body, the coilover on it', () => {
    const c = sameMotion(geometryAfter(() => useApp.getState().setSpringLayout('rocker')));
    expect(c.damperBody).toBe('rocker');
    expect(c.joints.map((j) => j.name)).toEqual(expect.arrayContaining(['Rocker pivot', 'Pushrod']));
    sameMotion(geometryAfter(() => { useApp.getState().setSpringLayout('rocker'); useApp.getState().setPushrodOn('upright'); }));
  });
  it('MacPherson strut: the strut rod on the top mount, sliding in the knuckle', () => {
    const c = sameMotion(geometryAfter(() => useApp.getState().setSuspensionKind('macpherson')));
    expect(c.joints.find((j) => j.name === 'Strut tube')!.kind).toBe('slider');
  });
  it('multilink: four rods (and with a rocker)', () => {
    sameMotion(geometryAfter(() => useApp.getState().setSuspensionKind('multilink')));
    sameMotion(geometryAfter(() => { useApp.getState().setSuspensionKind('multilink'); useApp.getState().setSpringLayout('rocker'); }));
  });
  it('single arm: the knuckle on a kingpin hinge on the arm; the coilover on the arm or the knuckle', () => {
    sameMotion(geometryAfter(() => useApp.getState().setSuspensionKind('singleArm')));
    sameMotion(geometryAfter(() => { useApp.getState().setSuspensionKind('singleArm'); useApp.getState().setDamperArm('upright'); }));
  });
  it('with a steering arm in place of the rack', () => {
    sameMotion(geometryAfter(() => useApp.getState().setSteerMechanism('arm')));
  });
});

describe('types that can’t be one', () => {
  it('a solid axle, a twist beam and no suspension, each saying why', () => {
    for (const k of ['beam4', 'beam3', 'beamWatts', 'beamLeaf'] as const) expect(customRefusal(k)).toMatch(/solid axle/);
    expect(customRefusal('twistBeam')).toMatch(/twist beam/);
    expect(customRefusal('rigid')).toMatch(/no travel/);
    expect(customOf(geometryAfter(() => useApp.getState().setSuspensionKind('rigid')))).toHaveProperty('refused');
  });
});
