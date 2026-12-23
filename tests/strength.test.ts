// Round 23, step 1 (the user: a list of all the parts "with their strength, lengths, material, and etc", tubes,
// catalog ratings; a safety margin per part and overall): how strong each part is, and each part's load with its sign.
import { describe, expect, it } from 'vitest';
import { DoubleWishbone } from '../src/core';
import { vec3 } from '../src/core/math/vec3';
import { SAMPLE_LAYOUTS, SAMPLE_MACPHERSON, SAMPLE_MULTILINK } from '../src/examples/sampleLayouts';
import {
  tubeSection, tubeAxialStrength, strengthUse, strengthForces, factorOf, marginOf, strengthRoot, sourcesFor, loadSize,
  MATERIALS, DEFAULT_STRENGTH, readStrength, strengthToJson, legMoments, type PartLoad,
} from '../src/core/suspension/strength';
import { legLoad, nearerLeg } from '../src/core/suspension/partForces';
import { defaultDesign } from '../src/app/store';
import { FORMAT_VERSION, serializeProject, importProject } from '../src/app/project';

const C = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
// 3/4" × 0.049" 4130 (19.05 × 1.24 mm), as an FSAE arm.
const T = { od: 19.05, wall: 1.24, yieldMPa: 460, modulusGPa: 205 };

describe('tube strength', () => {
  it('section by hand: area, second moment, radius of gyration', () => {
    const s = tubeSection(T.od, T.wall)!;
    const d = T.od - 2 * T.wall;
    expect(s.area).toBeCloseTo((Math.PI / 4) * (T.od ** 2 - d ** 2), 9);
    expect(s.inertia).toBeCloseTo((Math.PI / 64) * (T.od ** 4 - d ** 4), 6);
    expect(s.gyration).toBeCloseTo(Math.sqrt(s.inertia / s.area), 12);
    expect(s.area).toBeCloseTo(69.4, 1);
    expect(tubeSection(0, 1)).toBeNull();
  });

  it('pulled: the yield load; pushed, short: Johnson (27.8 kN at 300 mm), long: Euler, and the two meet at the transition', () => {
    const s = tubeSection(T.od, T.wall)!;
    const a = tubeAxialStrength(T, 300)!;
    expect(a.tension).toBeCloseTo(460 * s.area, 6);
    expect(a.mode).toBe('johnson');
    const lam = 300 / s.gyration;
    expect(a.compression).toBeCloseTo(s.area * (460 - (460 * lam / (2 * Math.PI)) ** 2 / 205000), 6);
    expect(a.compression / 1000).toBeCloseTo(27.8, 1);
    const long = tubeAxialStrength(T, 1500)!;
    expect(long.mode).toBe('euler');
    expect(long.compression).toBeCloseTo((Math.PI ** 2 * 205000 * s.area) / (1500 / s.gyration) ** 2, 6);
    // At λc = √(2π²E / σy) both give half the yield load.
    const Lc = Math.sqrt((2 * Math.PI ** 2 * 205000) / 460) * s.gyration;
    expect(tubeAxialStrength(T, Lc - 1e-6)!.compression).toBeCloseTo(s.area * 460 / 2, 3);
    expect(tubeAxialStrength(T, Lc + 1e-6)!.compression).toBeCloseTo(s.area * 460 / 2, 3);
    // Longer is never stronger pushed.
    let last = Infinity;
    for (let L = 50; L <= 2000; L += 50) { const c = tubeAxialStrength(T, L)!.compression; expect(c).toBeLessThanOrEqual(last + 1e-9); last = c; }
  });

  it('the materials are complete and in sensible ranges', () => {
    for (const m of MATERIALS) {
      expect(m.yieldMPa).toBeGreaterThan(100);
      expect(m.modulusGPa).toBeGreaterThan(50);
    }
  });
});

describe('how much of a part’s strength a load uses', () => {
  const tube = { source: 'tube' as const, material: '4130', od: T.od, wall: T.wall };
  const link = (axial: number): PartLoad => ({ part: 'tie rod', kind: 'link', axial, length: 300 });
  it('a link: pulled against the yield load, pushed against buckling', () => {
    const a = tubeAxialStrength(T, 300)!;
    expect(strengthUse(link(10000), tube, null)).toBeCloseTo(10000 / a.tension, 9);
    expect(strengthUse(link(-10000), tube, null)).toBeCloseTo(10000 / a.compression, 9);
    expect(strengthUse(link(-10000), tube, null)!).toBeGreaterThan(strengthUse(link(10000), tube, null)!);
  });

  it('a leg: its bending adds (the force across it × its length, at the ball joint end)', () => {
    const s = tubeSection(T.od, T.wall)!;
    const leg: PartLoad = { part: 'lower arm, front leg', kind: 'leg', axial: -5000, transverse: 200, length: 300 };
    const along = 5000 / tubeAxialStrength(T, 300)!.compression;
    expect(strengthUse(leg, tube, null)).toBeCloseTo(along + (200 * 300 * s.c) / s.inertia / 460, 9);
  });

  it('a leg with a mount on it, by hand: the moment along it, the worst section, the twist from its offset', () => {
    // A 300 mm leg along x, 100 N up at its pivot, 400 N down at a mount 100 mm along it.
    const P = vec3(0, 0, 0), A = vec3(300, 0, 0), F0 = vec3(0, 100, 0), Fm = vec3(0, -400, 0);
    const none = legLoad('leg', F0, P, A) as Extract<PartLoad, { kind: 'leg' }>;
    expect(none.bending).toBeUndefined();
    expect(legMoments(none)).toEqual({ bending: 100 * 300, torsion: 0 });
    // On its line: 100 × 100 at the mount, |100 × 300 − 400 × 200| = 50 000 at the ball joint: the worst.
    const on = legLoad('leg', F0, P, A, [{ what: 'coilover', at: vec3(100, 0, 0), F: Fm }]) as Extract<PartLoad, { kind: 'leg' }>;
    expect(on.bending).toBeCloseTo(50000, 6);
    expect(on.torsion).toBeCloseTo(0, 6);
    expect(on.axialOut).toBeCloseTo(0, 9);
    expect(on.mount).toEqual({ what: 'coilover', along: 1 / 3, off: 0 });
    // 50 mm off its line: the mount's force twists it, 400 × 50 = 20 000 from the mount on; the worst section still the
    // ball joint's (√(50 000² + ¾ 20 000²) against √(10 000² + ¾ 20 000²) at the mount).
    const off = legLoad('leg', F0, P, A, [{ what: 'coilover', at: vec3(100, 0, 50), F: Fm }]) as Extract<PartLoad, { kind: 'leg' }>;
    expect(off.bending).toBeCloseTo(50000, 6);
    expect(off.torsion).toBeCloseTo(20000, 6);
    expect(off.mount!.off).toBeCloseTo(50, 9);
    // As a tube: the two as one stress.
    const s = tubeSection(T.od, T.wall)!;
    const along = Math.max(100 / tubeAxialStrength(T, 300)!.tension, 0);
    expect(strengthUse({ ...off, axial: 100, axialOut: 0 }, tube, null)).toBeCloseTo(along + (Math.hypot(50000, Math.sqrt(0.75) * 20000) * s.c) / s.inertia / 460, 9);
    // The nearer leg: a point by the rear leg of a triangle goes on it.
    expect(nearerLeg(vec3(100, 0, -95), [vec3(0, 0, 100), vec3(0, 0, -100)], vec3(300, 0, 0))).toBe(1);
  });

  it('a joint: radial and axial shares added; an axial rating left out counts as the radial', () => {
    const j: PartLoad = { part: 'upper ball joint', kind: 'joint', radial: 6000, axial: -2000 };
    expect(strengthUse(j, { source: 'catalog', radial: 20000, axial: 5000 }, null)).toBeCloseTo(6000 / 20000 + 2000 / 5000, 12);
    expect(strengthUse(j, { source: 'catalog', radial: 20000 }, null)).toBeCloseTo(8000 / 20000, 12);
  });

  it('entered and estimated: the force against the figure; nothing known, no answer', () => {
    expect(strengthUse(link(-3000), { source: 'entered', tension: 9000, compression: 6000 }, null)).toBeCloseTo(0.5, 12);
    expect(strengthUse(link(3000), { source: 'entered', tension: 9000 }, null)).toBeCloseTo(1 / 3, 12);
    expect(strengthUse(link(3000), undefined, 6000)).toBeCloseTo(0.5, 12);
    expect(strengthUse(link(3000), undefined, null)).toBeNull();
    expect(strengthUse(link(3000), { source: 'tube', material: '4130' }, null)).toBeNull(); // no sizes yet
    expect(strengthForces({ source: 'catalog', radial: 9000, axial: 1000 }, 'joint', 0, null)).toEqual({ radial: 9000, axial: 1000 });
  });

  it('the factor: the part’s own, else the overall; the margin is 1 ÷ the use', () => {
    expect(factorOf(undefined, DEFAULT_STRENGTH)).toBe(1.5);
    expect(factorOf({ source: 'estimate', factor: 2 }, DEFAULT_STRENGTH)).toBe(2);
    expect(marginOf(0.5)).toBe(2);
    expect(marginOf(0)).toBe(Infinity);
    expect(marginOf(null)).toBeNull();
  });

  it('left and right share their strengths only while their strength link is on (not the dimension links)', () => {
    expect(strengthRoot('FR', { front: true, rear: true })).toBe('FL');
    expect(strengthRoot('FR', { front: false, rear: true })).toBe('FR');
    expect(strengthRoot('RR', { front: false, rear: true })).toBe('RL');
    expect(strengthRoot('RL', { front: true, rear: true })).toBe('RL');
    expect(sourcesFor('joint')).toContain('catalog');
    expect(sourcesFor('link')).toContain('tube');
    expect(sourcesFor('other')).toEqual(['estimate', 'entered']);
  });
});

describe('each part’s load, with its sign (double wishbone C)', () => {
  const c = new DoubleWishbone(C);
  const st = c.design();
  const loadsUnder = (F: ReturnType<typeof vec3>) => new Map(c.partLoads(st, [F])![0]!.map((l) => [l.part, l]));
  const oldUnder = (F: ReturnType<typeof vec3>) => new Map(c.partForces(st, [F])![0]!.map((l) => [l.part, l.force]));

  it('the same sizes as the tests’ part check (each pivot, ball joint, the tie rod and coilover)', () => {
    for (const F of [vec3(0, 1000, 0), vec3(-1000, 1000, 0), vec3(0, 1000, -1500)]) {
      const now = loadsUnder(F), old = oldUnder(F);
      for (const arm of ['upper arm', 'lower arm']) for (const end of ['front', 'rear']) {
        // The old part "…, front leg" was the force at its pivot: the bushing's, and the leg's at that end.
        const f = old.get(`${arm}, ${end} leg`)!;
        expect(loadSize(now.get(`${arm}, ${end} pivot`)!)).toBeCloseTo(f, 6);
        expect(loadSize(now.get(`${arm}, ${end} leg`)!)).toBeCloseTo(f, 6);
      }
      for (const part of ['upper ball joint', 'lower ball joint', 'tie rod', 'coilover and its mounts']) expect(loadSize(now.get(part)!)).toBeCloseTo(old.get(part)!, 6);
      expect(loadSize(now.get('tie rod, inner end')!)).toBeCloseTo(old.get('tie rod')!, 6);
    }
  });

  it('bump: the coilover is pushed (compression)', () => {
    const l = loadsUnder(vec3(0, 1000, 0)).get('coilover and its mounts')!;
    expect(l.kind).toBe('link');
    expect((l as { axial: number }).axial).toBeLessThan(0);
  });

  it('a cornering force pushing the tire in: the lower arm pushed, the upper arm pulled', () => {
    const m = loadsUnder(vec3(-1000, 0, 0));
    const sum = (arm: string) => ['front', 'rear'].reduce((a, e) => a + (m.get(`${arm}, ${e} leg`) as { axial: number }).axial, 0);
    expect(sum('lower arm')).toBeLessThan(0);
    expect(sum('upper arm')).toBeGreaterThan(0);
    // And the other way round for a force pulling it out.
    const o = loadsUnder(vec3(1000, 0, 0));
    expect(['front', 'rear'].reduce((a, e) => a + (o.get(`lower arm, ${e} leg`) as { axial: number }).axial, 0)).toBeGreaterThan(0);
  });

  it('the coilover on the lower arm: on the nearer of its legs, its force bending that leg between its ends', () => {
    const m = loadsUnder(vec3(0, 1000, 0));
    type Leg = Extract<PartLoad, { kind: 'leg' }>;
    const legs = ['front', 'rear'].map((e) => m.get(`lower arm, ${e} leg`) as Leg);
    const on = legs.filter((l) => l.mount);
    expect(on).toHaveLength(1);
    expect(on[0]!.mount!.what).toBe('coilover');
    expect(on[0]!.mount!.along).toBeGreaterThan(0);
    expect(on[0]!.mount!.along).toBeLessThan(1);
    expect(on[0]!.bending).toBeGreaterThan(0);
    // Bump pushes the coilover, so it pushes the arm down hard: the leg's bending is far from the pivot's alone.
    expect(Math.abs(on[0]!.bending! - on[0]!.transverse * on[0]!.length)).toBeGreaterThan(0.1 * on[0]!.bending!);
    for (const e of ['front', 'rear']) expect((m.get(`upper arm, ${e} leg`) as Leg).mount).toBeUndefined();
    // A tube there: judged by the bending at its worst point, not the pivot's force × its length.
    const tube = { source: 'tube' as const, material: '4130', od: T.od, wall: T.wall };
    const plain: PartLoad = { ...on[0]!, bending: undefined, torsion: undefined, axialOut: undefined, mount: undefined };
    expect(strengthUse(on[0]!, tube, null)).not.toBeCloseTo(strengthUse(plain, tube, null)!, 3);
  });

  it('the ball joints: across and along the steering axis, adding up to the force through them', () => {
    const j = loadsUnder(vec3(0, 1000, 0)).get('lower ball joint') as { radial: number; axial: number };
    expect(Math.hypot(j.radial, j.axial)).toBeCloseTo(oldUnder(vec3(0, 1000, 0)).get('lower ball joint')!, 6);
    expect(Math.abs(j.axial)).toBeGreaterThan(0);
  });

  it('the 1-2-3 ratings for every new part (the estimate’s basis)', () => {
    const r = c.loadRatings()!;
    for (const part of ['upper arm, front leg', 'upper arm, front pivot', 'tie rod', 'tie rod, outer end', 'lower ball joint']) expect(r.get(part)).toBeGreaterThan(0);
    // The tie rod's steering case reaches its ends too.
    const big = c.loadRatings(new Map([['tie rod', 50]]))!;
    expect(big.get('tie rod, inner end')).toBe(50);
  });
});

describe('other layouts', () => {
  it('MacPherson: the strut, its side load and the lower arm', () => {
    const c = new DoubleWishbone(SAMPLE_MACPHERSON);
    const parts = c.partLoads(c.design(), [vec3(0, 1000, 0)])![0]!.map((l) => l.part);
    expect(parts).toEqual(expect.arrayContaining(['strut', 'strut (side load)', 'lower arm, front leg', 'lower ball joint', 'tie rod']));
  });

  it('multilink: each link with its two ends, its force along it', () => {
    const c = new DoubleWishbone(SAMPLE_MULTILINK);
    const loads = c.partLoads(c.design(), [vec3(-1000, 1000, 0)])![0]!;
    const link = loads.find((l) => l.part === 'lower front link')!;
    expect(link.kind).toBe('link');
    expect(loads.find((l) => l.part === 'lower front link, chassis end')).toBeTruthy();
  });
});

describe('strength settings in the project file (format 78)', () => {
  const trip = (f: unknown) => importProject(JSON.parse(JSON.stringify(f)));

  it('a new design: the estimates at 1.5, both axles linked; nothing saved for them', () => {
    const d = defaultDesign();
    expect(d.strength).toEqual(DEFAULT_STRENGTH);
    expect(strengthToJson(d.strength)).toBeNull();
    expect('strength' in serializeProject(d as never, 'P')).toBe(false);
  });

  it('saves and reads back the factor, the links and each part (a tube, a catalog joint, an override)', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(78);
    const d = defaultDesign();
    const strength = {
      factor: 2,
      links: { front: false, rear: true },
      parts: {
        FL: { 'tie rod': { source: 'tube' as const, material: '4130', od: 15.88, wall: 1.65 }, 'upper ball joint': { source: 'catalog' as const, radial: 30000, axial: 9000, factor: 3 } },
        FR: { 'tie rod': { source: 'entered' as const, tension: 25000, compression: 12000 } },
        RL: { 'lower arm, front leg': { source: 'estimate' as const } },
      },
    };
    const back = trip(serializeProject({ ...d, strength } as never, 'P')).design.strength;
    // The plain estimate saves nothing (it is the default).
    expect(back).toEqual({ ...strength, parts: { FL: strength.parts.FL, FR: strength.parts.FR } });
  });

  it('older files (format 77): the estimates, quietly; unreadable values take the defaults', () => {
    const f = JSON.parse(JSON.stringify(serializeProject(defaultDesign() as never, 'P')));
    f.formatVersion = 77;
    const r = trip(f);
    expect(r.design.strength).toEqual(DEFAULT_STRENGTH);
    expect(r.warnings).toEqual(['Upgraded from file format 77 to 78.']);
    const bad = readStrength({ factor: -1, links: { front: 'no' }, parts: { FL: { x: { source: 'magic' }, y: { source: 'tube', od: -3, wall: 2 } }, ZZ: {} } });
    expect(bad).toEqual({ factor: 1.5, links: { front: true, rear: true }, parts: { FL: { y: { source: 'tube', wall: 2 } } } });
  });
});
