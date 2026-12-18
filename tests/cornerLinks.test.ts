/**
 * Round 17, R11c: links between corners on different axles — a spring (and damper) at the wheel on two corners'
 * travels' sum or difference, front to rear along a side or diagonally.
 */
import { describe, it, expect } from 'vitest';
import { assembleVehicle, solveCase, DEFAULT_MF, type DoubleWishboneGeometry, type SegmentSpec } from '../src/core';
import { linkForce, type CornerLink } from '../src/core/vehicle/vehicle';
import { rideWorld } from '../src/core/tests/rideWorld';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { defaultDesign } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';
import { cornerLinksOf } from '../src/app/optimizer';

const C = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const NONE = { kind: 'none' as const };
const gas = { kind: 'gas' as const, volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const d = (geometry: DoubleWishboneGeometry) => ({ geometry, profile: { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 }, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 15, damping: { bump: 1500, rebound: 2500 } });
const car = (links?: CornerLink[]) => ({
  designs: { FL: d(C), RL: d(C) }, roots: { FL: 'FL', FR: 'FL', RL: 'RL', RR: 'RL' } as const,
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } } as const,
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: NONE, heaveSpring: NONE }, rear: { antiRollBar: NONE, heaveSpring: NONE } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [], tireGrip: DEFAULT_MF,
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 }, steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ...(links ? { links } : {}),
});
const solve = (p: ReturnType<typeof car>, c: { lateralG?: number; brakingG?: number; gravityScale?: number; groundOffset?: Record<string, number> } = {}) => {
  const asm = assembleVehicle(p as never, { FL: C, RL: C })!;
  const r = solveCase(p as never, asm, { name: 's', kind: 'state', g: 0, lateralG: c.lateralG ?? 0, brakingG: c.brakingG ?? 0, accelG: 0, ...(c.gravityScale ? { gravityScale: c.gravityScale } : {}), ...(c.groundOffset ? { groundOffset: c.groundOffset } : {}) })!.result;
  expect(r.converged).toBe(true);
  return r;
};
const side = (mode: 'sum' | 'difference', rate = 25): CornerLink[] => [{ a: 'FL', b: 'RL', mode, rate }, { a: 'FR', b: 'RR', mode, rate }];

describe('links between the axles (round 17, R11c)', () => {
  it('linkForce: the sum on both, the difference against each other', () => {
    const t = { FL: 10, FR: 0, RL: 4, RR: 0 } as const;
    expect(linkForce([{ a: 'FL', b: 'RL', mode: 'sum', rate: 20 }], 'FL', 10, (o) => t[o])).toBeCloseTo(-140, 9);
    expect(linkForce([{ a: 'FL', b: 'RL', mode: 'sum', rate: 20 }], 'RL', 4, (o) => t[o])).toBeCloseTo(-140, 9);
    expect(linkForce([{ a: 'FL', b: 'RL', mode: 'difference', rate: 20 }], 'FL', 10, (o) => t[o])).toBeCloseTo(-120, 9);
    expect(linkForce([{ a: 'FL', b: 'RL', mode: 'difference', rate: 20 }], 'RL', 4, (o) => t[o])).toBeCloseTo(120, 9);
    expect(linkForce([{ a: 'FL', b: 'RL', mode: 'sum', rate: 20 }], 'FR', 0, (o) => t[o])).toBe(0);
  });

  it('at rest nothing changes (a link at travel 0 holds nothing); differences along the sides stiffen pitch, sums heave', () => {
    const plain = solve(car()), sum = solve(car(side('sum'))), diff = solve(car(side('difference')));
    for (const r of [sum, diff]) expect(Math.abs(r.corners.FL.travel - plain.corners.FL.travel)).toBeLessThan(0.5);
    // Braking 0.7 g: pitch (front down, rear up) — the difference links hold it, the sums hardly.
    const b = (p: ReturnType<typeof car>) => solve(p, { brakingG: 0.7 }).pose.pitch;
    expect(Math.abs(b(car(side('difference'))))).toBeLessThan(0.8 * Math.abs(b(car())));
    expect(Math.abs(b(car(side('sum'))) / b(car()) - 1)).toBeLessThan(0.15);
    // 1.3 g of load (heave): the sums hold it, the differences don't.
    const h = (p: ReturnType<typeof car>) => solve(p, { gravityScale: 1.3 }).corners.FL.travel;
    expect(h(car(side('sum')))).toBeLessThan(0.85 * h(car()));
    expect(Math.abs(h(car(side('difference'))) / h(car()) - 1)).toBeLessThan(0.05);
  });

  it('diagonal sums stiffen warp: a block under FL lifts RR\'s load less without them', () => {
    const warp = (p: ReturnType<typeof car>) => { const r = solve(p, { groundOffset: { FL: 30 } }); return r.corners.FL.tireLoad + r.corners.RR.tireLoad - r.corners.FR.tireLoad - r.corners.RL.tireLoad; };
    const diag: CornerLink[] = [{ a: 'FL', b: 'RR', mode: 'sum', rate: 25 }, { a: 'FR', b: 'RL', mode: 'sum', rate: 25 }];
    expect(warp(car(diag))).toBeGreaterThan(1.2 * warp(car()));
  });

  it('over time its damper damps the motion it works', () => {
    const S = (distance: number, extra = {}) => ({ distance, path: 'straight', radius: 0, grade: 0, bank: 0, v0: 10, v1: 10, ...extra }) as SegmentSpec;
    const segs = [S(10), S(30, { bumps: { FL: 25, FR: 25 } })];
    // Corners without dampers of their own, so the links' damping is what settles the car.
    const run = (damper?: { bump: number; rebound: number }) => {
      const p = { ...car([{ a: 'FL', b: 'RL', mode: 'difference', rate: 15, ...(damper ? { damper } : {}) }, { a: 'FR', b: 'RR', mode: 'difference', rate: 15, ...(damper ? { damper } : {}) }]), designs: { FL: { ...d(C), damping: undefined }, RL: { ...d(C), damping: undefined } } };
      const r = rideWorld(p as never, assembleVehicle(p as never, { FL: C, RL: C })!, segs, { hz: 100 });
      const f = r.frames.filter((x) => x.t > r.times![0]! + 0.4).map((x) => x.ride!.pose.pitch);
      const m = f.reduce((a, b) => a + b, 0) / f.length;
      return Math.sqrt(f.reduce((a, b) => a + (b - m) ** 2, 0) / f.length);
    };
    expect(run()).toBeGreaterThan(1.3 * run({ bump: 2500, rebound: 2500 }));
  });

  it('the app: into the problem (a damper only with damping); saved and read back (a link within one axle dropped)', () => {
    const f = (v: number) => ({ text: String(v), value: v });
    const links = [{ id: 'l1', a: 'FL' as const, b: 'RL' as const, mode: 'sum' as const, rate: f(20), bump: f(0), rebound: f(0) }, { id: 'l2', a: 'FR' as const, b: 'RL' as const, mode: 'difference' as const, rate: f(10), bump: f(800), rebound: f(900) }];
    expect(cornerLinksOf(links)).toEqual([{ a: 'FL', b: 'RL', mode: 'sum', rate: 20 }, { a: 'FR', b: 'RL', mode: 'difference', rate: 10, damper: { bump: 800, rebound: 900 } }]);
    const dd = defaultDesign();
    const file = JSON.parse(JSON.stringify(serializeProject({ ...dd, cornerLinks: links } as never, 'S')));
    expect(importProject(file).design.cornerLinks!.map((l) => [l.a, l.b, l.mode, l.rate.value, l.rebound.value])).toEqual([['FL', 'RL', 'sum', 20, 0], ['FR', 'RL', 'difference', 10, 900]]);
    file.cornerLinks.push({ id: 'x', a: 'FL', b: 'FR', mode: 'sum', rate: { text: '5', value: 5 } });
    expect(importProject(file).design.cornerLinks).toHaveLength(2);
    expect(importProject(JSON.parse(JSON.stringify(serializeProject(dd as never, 'S')))).design.cornerLinks).toBeUndefined();
  });
});
