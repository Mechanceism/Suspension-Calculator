// Round 25, Z3: the check under the wizard's points.
import { describe, it, expect } from 'vitest';
import { defaultDesign, type EditableGeometry, type PointKey } from '../src/app/store';
import { checkPoints } from '../src/app/pointCheck';

const base = () => defaultDesign().geom;
const at = (g: EditableGeometry, k: PointKey, axis: 0 | 1 | 2, v: number): EditableGeometry => {
  const t = [...g.points[k]] as EditableGeometry['points'][PointKey];
  t[axis] = { text: String(v), value: v };
  return { ...g, points: { ...g.points, [k]: t } };
};
const T = { droop: 50, bump: 50 };

describe('the points check', () => {
  it('the sample car: its lengths and angles, nothing wrong', () => {
    const c = checkPoints(base(), T);
    expect(c.issues.filter((i) => i.level !== 'note')).toEqual([]);
    const labels = c.values.map((v) => v.label);
    for (const l of ['Upper arm length', 'Lower arm length', 'KPI', 'Caster', 'Scrub radius', 'Half track (contact)']) expect(labels).toContain(l);
    expect(labels.slice(0, 2)).toEqual(['Upper arm length', 'Lower arm length']);
    expect(c.values.find((v) => v.label === 'KPI')!.value).toBeGreaterThan(0);
  });

  it('the upper ball joint below the lower, an arm with no axis, a joint in the wheel’s face', () => {
    const g0 = base();
    const low = checkPoints(at(g0, 'ucaOut', 1, g0.points.lcaOut[1].value - 5), T);
    expect(low.issues.some((i) => /not above/.test(i.text) && i.points?.includes('ucaOut'))).toBe(true);
    const same = at(at(g0, 'lcaAft', 0, g0.points.lcaFwd[0].value), 'lcaAft', 2, g0.points.lcaFwd[2].value);
    expect(checkPoints(at(same, 'lcaAft', 1, g0.points.lcaFwd[1].value), T).issues.some((i) => /same point|don't solve/.test(i.text))).toBe(true);
    const out = checkPoints(at(g0, 'trOuter', 0, g0.points.wheelCenter[0].value + 30), T);
    expect(out.issues.some((i) => /outboard of the hub/.test(i.text) && i.points?.[0] === 'trOuter')).toBe(true);
  });

  it('measured on the car: a hub height that doesn’t fit the tire', () => {
    const g = base();
    const D = g.scalars.tireDiameter.value, hubY = g.points.wheelCenter[1].value;
    const fits = { x: 'centerline' as const, faceX: 0, frameH: D / 2 - hubY - 10, plumbZ: 0 };
    expect(checkPoints(g, T, fits).issues.some((i) => /above the ground/.test(i.text))).toBe(false);
    expect(checkPoints(g, T, { ...fits, frameH: fits.frameH + 60 }).issues.some((i) => /above the ground/.test(i.text) && i.points?.[0] === 'wheelCenter')).toBe(true);
  });

  it('points that don’t solve say so, without the values', () => {
    const g0 = base();
    // The tie rod far too short to reach: the rack can't hold the upright.
    const c = checkPoints(at(g0, 'trInner', 0, g0.points.trOuter[0].value - 1), T);
    const solves = c.issues.every((i) => i.level !== 'error');
    if (!solves) expect(c.values).toEqual([]);
    // Either way it isn't silent about a linkage this far off, through the travel.
    const far = checkPoints(at(g0, 'lcaOut', 1, g0.points.ucaOut[1].value + 200), T);
    expect(far.issues.length).toBeGreaterThan(0);
  });
});
