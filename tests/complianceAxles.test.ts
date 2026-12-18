// Round 17, R9: compliance steer for solid axles and custom linkages (and the multilink's links).
import { describe, it, expect } from 'vitest';
import { SolidAxle, DoubleWishbone, mirroredLinks, vec3, type SolidAxleGeometry } from '../src/core';
import { customFromWishbone } from '../src/core/suspension/customLinkage';
import { SAMPLE_LAYOUTS } from '../src/examples/sampleLayouts';
import { editableFromLayout, convertGeometry, toGeometry } from '../src/app/store';

const threeLink: SolidAxleGeometry = {
  kind: 'solidAxle',
  wheel: { center: vec3(650, 300, 0), spinAxis: vec3(1, 0, 0), radius: 300, width: 250 },
  links: [
    ...mirroredLinks([{ name: 'lower', chassis: vec3(450, 100, 500), axle: vec3(450, 100, 0) }]),
    { name: 'upper (center)', chassis: vec3(0, 250, 400), axle: vec3(0, 300, 0) },
    { name: 'Panhard rod', chassis: vec3(-450, 300, -50), axle: vec3(450, 300, -50) },
  ],
};
const C = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;

describe('compliance steer of a solid axle', () => {
  const a = new SolidAxle(threeLink);
  it('braking at one wheel yaws the axle on its link bushings: toe, scaling as 1 / stiffness', () => {
    const soft = a.compliance({}, { radial: 2000, axial: 600 })!;
    const stiff = a.compliance({}, { radial: 20000, axial: 6000 })!;
    expect(soft).not.toBeNull();
    expect(Math.abs(soft.braking.toe)).toBeGreaterThan(1e-3);
    expect(soft.braking.toe / stiff.braking.toe).toBeCloseTo(10, 1);
    // Braking the left wheel pulls its side of the axle back: the axle yaws so the left wheel toes out (−).
    expect(soft.braking.toe).toBeLessThan(0);
    // A side force at the ground, ahead of the Panhard rod, turns the axle a little too; the axle can't lean
    // (both wheels held at their travel).
    expect(Math.abs(soft.lateral.toe)).toBeGreaterThan(1e-4);
    expect(Math.abs(soft.lateral.camber)).toBeLessThan(1e-6);
    const rigid = a.compliance({}, { radial: 1e9, axial: 1e9 })!;
    expect(Math.abs(rigid.braking.toe) + Math.abs(rigid.lateral.toe)).toBeLessThan(1e-4);
  });
  it('an axle its links don\'t locate has none; a beam-type corner reports its own', () => {
    expect(new SolidAxle({ ...threeLink, links: threeLink.links.slice(0, 3) }).compliance({})).toBeNull();
    const beam = toGeometry(convertGeometry(editableFromLayout('C'), 'beam4'));
    const c = new DoubleWishbone(beam);
    const r = c.compliance(c.design())!;
    expect(r).not.toBeNull();
    expect(Math.abs(r.braking.toe)).toBeGreaterThan(1e-4);
  });
});

describe('compliance of custom linkages and multilinks', () => {
  it('a custom linkage copied from a double wishbone has the same compliance', () => {
    const dw = new DoubleWishbone(C);
    const cu = new DoubleWishbone({ ...C, kind: 'custom', custom: customFromWishbone(C) });
    const a = dw.compliance(dw.design())!, b = cu.compliance(cu.design())!;
    expect(b).not.toBeNull();
    for (const k of ['lateral', 'braking'] as const) {
      expect(b[k].toe).toBeCloseTo(a[k].toe, 6);
      expect(b[k].camber).toBeCloseTo(a[k].camber, 6);
    }
  });
  it('a custom arm on a rod to the frame: the rod\'s end bushings count', () => {
    const base = customFromWishbone(C);
    // The lower arm's hinge replaced by a ball mount at its front and two rods to the frame at its rear (across and up:
    // the five the hinge held).
    const aft = C.lca.aft;
    const custom = {
      ...base,
      joints: [
        ...base.joints.filter((j) => j.id !== 'j2'),
        { id: 'j2a', kind: 'ball' as const, name: 'Lower arm front mount', a: 'chassis', b: 'lca', p: C.lca.fwd },
        { id: 'j2b', kind: 'rod' as const, name: 'Rear rod, across', a: 'chassis', b: 'lca', p: vec3(aft.x - 150, aft.y, aft.z), q: aft },
        { id: 'j2c', kind: 'rod' as const, name: 'Rear rod, up', a: 'chassis', b: 'lca', p: vec3(aft.x, aft.y + 150, aft.z), q: aft },
      ],
    };
    const cu = new DoubleWishbone({ ...C, kind: 'custom', custom });
    const s = cu.design();
    expect(s.solve.status).toBe('converged');
    const r = cu.compliance(s)!;
    expect(r).not.toBeNull();
    const dw = new DoubleWishbone(C).compliance(new DoubleWishbone(C).design())!;
    // Not the hinge's: the mounts are rubber in other ways (a ball mount every way, the rods along themselves).
    expect(Math.abs(r.lateral.camber - dw.lateral.camber) + Math.abs(r.braking.toe - dw.braking.toe)).toBeGreaterThan(1e-4);
  });
  it('a multilink\'s links flex at their ends (it had none before)', () => {
    const ml = new DoubleWishbone(toGeometry(convertGeometry(editableFromLayout('C'), 'multilink')));
    const soft = ml.compliance(ml.design(), { radial: 2000, axial: 600 })!;
    const stiff = ml.compliance(ml.design(), { radial: 20000, axial: 6000 })!;
    expect(Math.abs(soft.lateral.toe) + Math.abs(soft.lateral.camber)).toBeGreaterThan(1e-3);
    expect(soft.lateral.camber / stiff.lateral.camber).toBeCloseTo(10, 1);
  });
});
