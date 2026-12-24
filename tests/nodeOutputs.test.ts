// Round 24, Y3: characteristic outputs on the nodes that set them (KPI and caster on the upright, roll center and
// camber gain on the corner, roll stiffness on the axle…) and, on hover, how much each point moves them.
import { describe, expect, it } from 'vitest';
import { defaultDesign, resolvedCorner, activePointKeys, layoutOf, type DesignState } from '../src/app/store';
import { nodeGraph } from '../src/app/nodes/graph';
import { outputsOf, cornerOutputs, axleRollStiffness, sensitivities } from '../src/app/nodes/outputs';

const unlinked = (): DesignState => ({ ...defaultDesign(), links: { frontPair: false, rearPair: false, rearFromFront: false } });
const rowText = (d: DesignState, level: 'car' | 'FL', node: string, id: string) =>
  nodeGraph(d, level).nodes.find((n) => n.id === node)?.rows.find((r) => r.id === id)?.text;

describe('the design’s characteristics', () => {
  it('the default corner: the same values as the Corner results at travel 0', () => {
    const o = cornerOutputs(defaultDesign(), 'FL')!;
    expect(o.kpi).toBeCloseTo(6.12, 2);
    expect(o.caster).toBeCloseTo(0, 2);
    expect(o.camberGain).toBeCloseTo(-0.0286, 4);
    expect(o.bumpSteer).toBeCloseTo(0.008, 4);
    expect(o.scrub).toBeCloseTo(25, 1);
    expect(o.trail).toBeCloseTo(0, 1);
    expect(o.rcHeight).toBeCloseTo(50, 1);
    expect(o.rcMigration).toBeCloseTo(-1.4, 2);
    expect(o.wheelRate).toBeCloseTo(resolvedCorner(defaultDesign(), 'FL').spring.springRate.value * o.motionRatio! ** 2, 9);
  });

  it('shown on the nodes that set them: the upright, the wheel, the spring, the corner’s output, its group node, the axle', () => {
    const d = unlinked();
    expect(rowText(d, 'FL', 'part-upright', 'out-kpi')).toBe('6.12 °');
    expect(rowText(d, 'FL', 'part-wheel', 'out-camberGain')).toBe('-0.0286 °/mm');
    expect(rowText(d, 'FL', 'part-spring', 'out-motionRatio')).toMatch(/^\d\.\d{3}$/);
    expect(rowText(d, 'FL', 'out', 'out-rcHeight')).toBe('50.0 mm');
    expect(rowText(d, 'car', 'corner-FL', 'out-rcHeight')).toBe('50.0 mm');
    expect(rowText(d, 'car', 'axle-front', 'out-roll')).toMatch(/^\d+ N·m\/°$/);
    const up = nodeGraph(d, 'FL').nodes.find((n) => n.id === 'part-upright')!.rows.find((r) => r.id === 'out-kpi')!;
    expect(up.result).toMatchObject({ key: 'kpi', corner: 'FL' });
  });

  it('the axle’s roll stiffness: the wheel rates and the bar over the track', () => {
    const d = unlinked();
    const kNone = axleRollStiffness(d, 'front')!;
    const fl = cornerOutputs(d, 'FL')!, fr = cornerOutputs(d, 'FR')!;
    // No bar: (k_wheel ÷ 2) × track² in N·m per degree.
    const t = 1200;
    expect(kNone).toBeCloseTo((((fl.wheelRate! + fr.wheelRate!) / 2 / 2) * t * t * Math.PI / 180) / 1000, 0);
    const withBar = { ...d, shared: { ...d.shared, front: { ...d.shared.front, antiRollBar: 'wheelRate' as const, arbRate: { text: '20', value: 20 } } } };
    expect(axleRollStiffness(withBar, 'front')! - kNone).toBeCloseTo((20 * t * t * Math.PI / 180) / 1000, 0);
  });

  it('a geometry that can’t be worked out gives no values (no rows), not an error or a wrong number', () => {
    const d = unlinked();
    const g = resolvedCorner(d, 'FL').geom;
    const broken = { ...g, points: { ...g.points, ucaOut: [{ text: '?', value: NaN }, g.points.ucaOut[1], g.points.ucaOut[2]] as typeof g.points.ucaOut } };
    const o = outputsOf(broken, 50);
    expect(o === null || Object.values(o).every((v) => Number.isFinite(v))).toBe(true);
    expect(o?.kpi).toBeUndefined();
  });
});

describe('what moves a result (hover)', () => {
  it('each point’s coordinate, per mm, the largest first — and it agrees with moving the point', () => {
    const d = defaultDesign();
    const c = resolvedCorner(d, 'FL');
    const g = c.geom;
    const pts = activePointKeys(g.kind ?? 'doubleWishbone', layoutOf(g), g.steerMechanism ?? 'rack', !!g.steeredAxle);
    const s = sensitivities(g, c.spring.springRate.value, pts)!;
    const rc = s.rcHeight!;
    expect(rc.length).toBeGreaterThan(3);
    for (let i = 1; i < rc.length; i++) expect(Math.abs(rc[i - 1]!.perMm)).toBeGreaterThanOrEqual(Math.abs(rc[i]!.perMm));
    // Raise the top one by 2 mm: the roll center moves by about 2 × its sensitivity.
    const top = rc[0]!;
    const p = [...g.points[top.point]] as typeof g.points.ucaOut;
    p[top.axis] = { text: '', value: p[top.axis].value + 2 };
    const moved = outputsOf({ ...g, points: { ...g.points, [top.point]: p } }, c.spring.springRate.value)!;
    expect(moved.rcHeight! - cornerOutputs(d, 'FL')!.rcHeight!).toBeCloseTo(2 * top.perMm, 0);
    // The steering points move the bump steer; the springs' mounts the motion ratio.
    expect(s.bumpSteer!.slice(0, 3).some((x) => x.point === 'trInner' || x.point === 'trOuter')).toBe(true);
    expect(s.motionRatio!.slice(0, 3).some((x) => x.point === 'dmpArm' || x.point === 'dmpChassis')).toBe(true);
  });
});
