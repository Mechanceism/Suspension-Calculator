import { describe, expect, it } from 'vitest';
import { DoubleWishbone, rockerFromCoilover, customFromWishbone, assembleVehicle, DEFAULT_MF, type DoubleWishboneGeometry, type VehicleProblem, type TireForceModel } from '../src/core';
import { vec3, sub, dot, distance, type Vec3 } from '../src/core/math/vec3';
import { partsOf, RATED_CASES, tireForceInCorner } from '../src/core/suspension/partForces';
import { worstPart } from '../src/core/tests/rideWorld';
import { brokeFindings } from '../src/core/tests/ride';
import type { Finding } from '../src/core';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING, SAMPLE_MACPHERSON, SAMPLE_MULTILINK, SAMPLE_SWING_ARM, SAMPLE_TRAILING_ARM, SAMPLE_BEAM4, SAMPLE_TWIST_BEAM } from '../src/examples/sampleLayouts';

// Round 11, M4b: the force in each part of a corner from its joints (Jᵀλ = −f), the coilover holding the wheel; each part
// rated by its largest force over the 1-2-3 cases; the part furthest past its own rating named at a break.
const C = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const lay = rockerFromCoilover(C.damper!.chassis, C.damper!.armPoint, 'lca');
const ROCKER: DoubleWishboneGeometry = { ...C, rocker: lay.rocker, damper: { chassis: lay.damper.chassis, arm: 'rocker', armPoint: lay.damper.armPoint } };
const CUSTOM: DoubleWishboneGeometry = { ...C, kind: 'custom', custom: customFromWishbone(C) };
const TYPES: [string, DoubleWishboneGeometry][] = [
  ['double wishbone', C], ['pushrod and rocker', ROCKER], ['MacPherson', SAMPLE_MACPHERSON], ['multilink', SAMPLE_MULTILINK],
  ['swing arm', SAMPLE_SWING_ARM], ['trailing arm', SAMPLE_TRAILING_ARM], ['custom', CUSTOM],
];
const coil = (parts: { part: string; force: number }[]) => parts.find((p) => p.part === 'coilover and its mounts' || p.part === 'strut')!.force;
const len = (s: ReturnType<DoubleWishbone['design']>) => distance(s.points.damperChassis!, s.points.damperArm!);

describe('part forces (round 11, M4b)', () => {
  it.each(TYPES)('%s: the coilover holds the wheel (virtual work: F · δcontact = its force · δlength)', (_, g) => {
    const c = new DoubleWishbone(g);
    const s0 = c.design();
    const q = c.designPointOf(s0, 'upright', s0.points.contact);
    const a = c.solve({ travel: -0.5 }), b = c.solve({ travel: 0.5 });
    const dp = sub(c.pointOn(b, 'upright', q), c.pointOn(a, 'upright', q)), dl = len(b) - len(a);
    const forces: Vec3[] = [vec3(0, 1000, 0), vec3(-600, 800, 0), vec3(0, 800, -700)];
    const parts = c.partForces(s0, forces)!;
    expect(parts).toHaveLength(3);
    forces.forEach((F, i) => expect(Math.abs(dot(F, dp)) / (coil(parts[i]!) * Math.abs(dl))).toBeCloseTo(1, 3));
  });

  it('names the parts: arm legs, ball joints, tie rod, pushrod and rocker, the strut, links, a custom linkage\'s joints', () => {
    const names = (g: DoubleWishboneGeometry) => new DoubleWishbone(g).partForces(new DoubleWishbone(g).design(), [vec3(0, 1000, 0)])![0]!.map((p) => p.part);
    expect(names(C)).toEqual(['upper arm, front leg', 'upper arm, rear leg', 'lower arm, front leg', 'lower arm, rear leg', 'upper ball joint', 'lower ball joint', 'tie rod', 'coilover and its mounts']);
    expect(names(ROCKER)).toEqual(expect.arrayContaining(['rocker pivot', 'pushrod', 'coilover and its mounts']));
    expect(names(SAMPLE_MACPHERSON)).toEqual(['lower arm, front leg', 'lower arm, rear leg', 'lower ball joint', 'strut (side load)', 'tie rod', 'strut']);
    expect(names(SAMPLE_MULTILINK)).toEqual(['upper front link', 'upper rear link', 'lower front link', 'lower rear link', 'tie rod', 'coilover and its mounts']);
    expect(names(SAMPLE_SWING_ARM)).toEqual(expect.arrayContaining(['arm, front pivot', 'arm, rear pivot', 'kingpin']));
    expect(names(SAMPLE_TRAILING_ARM)).toEqual(expect.arrayContaining(['arm, inner pivot', 'arm, outer pivot']));
    // The custom copy of the wishbone: its own joints' names, the same forces.
    const cu = new DoubleWishbone(CUSTOM), dw = new DoubleWishbone(C);
    const f1 = cu.partForces(cu.design(), [vec3(-500, 1000, 0)])![0]!, f0 = dw.partForces(dw.design(), [vec3(-500, 1000, 0)])![0]!;
    expect(f1.map((p) => p.part)).toContain('Lower ball joint');
    expect(f1.find((p) => p.part === 'Lower ball joint')!.force).toBeCloseTo(f0.find((p) => p.part === 'lower ball joint')!.force, 3);
    expect(coil(f1)).toBeCloseTo(coil(f0), 3);
  });

  it('a hinge\'s two pivots share the force along its axis', () => {
    const p = partsOf({ name: 'LCA pivot', lambda: [0, 0, 100, 0, 0] }, { axis: vec3(0, 0, -1) });
    expect(p.map((x) => x.force)).toEqual([50, 50]);
    const q = partsOf({ name: 'UCA pivot', lambda: [30, 40, 0, 6, 8] }, { axis: vec3(0, 0, 1) });
    expect(q.map((x) => [x.part, x.force])).toEqual([['upper arm, front leg', 50], ['upper arm, rear leg', 10]]);
    expect(partsOf({ name: 'travel (wheel center)', lambda: [5] })).toEqual([]);
  });

  it('solid axles and the twist beam have no parts of their own (the corner is named alone)', () => {
    for (const g of [SAMPLE_BEAM4, SAMPLE_TWIST_BEAM]) {
      const c = new DoubleWishbone(g);
      expect(c.partForces(c.design(), [vec3(0, 1000, 0)])).toBeNull();
      expect(c.partRatings()).toBeNull();
    }
  });

  it('the ratings: each part\'s largest force over the 1-2-3 cases, per newton of static load', () => {
    const c = new DoubleWishbone(C);
    const r = c.partRatings()!;
    const f = c.partForces(c.design(), RATED_CASES)!;
    for (const [part, v] of r) expect(v).toBeCloseTo(Math.max(...f.map((l) => l.find((x) => x.part === part)!.force)), 9);
    // The coilover's from the 3 g bump: 3 ÷ its motion ratio.
    const a = c.solve({ travel: -0.5 }), b = c.solve({ travel: 0.5 });
    expect(r.get('coilover and its mounts')!).toBeCloseTo(3 / Math.abs(len(b) - len(a)), 2);
  });

  it('a tire\'s force in its corner\'s frame (x outboard, y up, z forward): its left is outboard on a left corner, inboard on a right one', () => {
    const ax = vec3(1, 0, 0);
    const L = tireForceInCorner(ax, true, -100, 200, 3000), R = tireForceInCorner(ax, false, -100, 200, 3000);
    expect([L.x, L.y, L.z].map((v) => Math.round(v))).toEqual([200, 3000, -100]);
    expect([R.x, R.y, R.z].map((v) => Math.round(v))).toEqual([-200, 3000, -100]);
  });
});

describe('the part that broke (round 11, M4b)', () => {
  const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
  const problem = (g: DoubleWishboneGeometry): VehicleProblem => ({
    designs: { FL: { geometry: g, profile: { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 }, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } } },
    roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
    settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
    mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
    shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
    dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
    steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
    ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
    tireGrip: DEFAULT_MF,
  });

  it('at its rated bump the worst part is right at its rating; past it, past; the same on the right (mirrored)', () => {
    const p = problem(C);
    const asm = assembleVehicle(p, { FL: C })!;
    const W = 700;
    const at = (k: number) => ({ fx: 0, fy: 0, load: k * W, travel: 0, rack: 0 });
    const w1 = worstPart(p, asm, 'FL', at(4.5), W, 4.5)!;
    expect(w1.ratio).toBeCloseTo(1, 6);
    expect(worstPart(p, asm, 'FL', at(5.4), W, 4.5)!.ratio).toBeCloseTo(1.2, 6);
    // Braking hard as well: past its rating from the braking share, on either side.
    const hard = { fx: -3 * W, fy: 0, load: 1.5 * W, travel: 0, rack: 0 };
    const l = worstPart(p, asm, 'FL', hard, W, 4.5)!, r = worstPart(p, asm, 'FR', hard, W, 4.5)!;
    expect(l.ratio).toBeCloseTo(1, 6);
    expect(r).toEqual(l);
  });

  it('a solid axle names the corner only', () => {
    const p = problem(SAMPLE_BEAM4);
    const asm = assembleVehicle(p, { FL: SAMPLE_BEAM4 });
    expect(asm).not.toBeNull();
    expect(worstPart(p, asm!, 'FL', { fx: 0, fy: 0, load: 5000, travel: 0, rack: 0 }, 700, 4.5)).toBeNull();
    const po = { severity: 'warn' as const, threshold: 4.5, threshold2: 3 };
    const text = (b: Parameters<typeof brokeFindings>[1]) => { const out: Finding[] = []; brokeFindings(po, b, out); return out.map((f) => f.text); };
    expect(text([{ id: 'RL', part: null, t: 3.04, r: 4.61, ratio: 1.02, again: [] }])).toEqual(['RL broke at 3.0 s: the force at its tire reached 4.6× its static load (it breaks at 4.5×); mended, the run went on']);
    expect(text([{ id: 'RL', part: 'lower arm, rear leg', t: 3.04, r: 4.61, ratio: 1.034, again: [] }]))
      .toEqual(['RL broke at 3.0 s: lower arm, rear leg 1.03× its own rating; the force at its tire reached 4.6× its static load (it breaks at 4.5×); mended, the run went on']);
  });
});
