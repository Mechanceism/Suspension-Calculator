/**
 * Round 17, R11b: a monoshock — one spring and damper for both wheels of an axle, in heave only (roll-decoupled); the
 * corners' own springs and dampers aren't used, its preload fitted to carry the axle at its ride height.
 */
import { describe, it, expect } from 'vitest';
import { assembleVehicle, solveCase, DEFAULT_MF, type DoubleWishboneGeometry, type SegmentSpec } from '../src/core';
import { rideWorld } from '../src/core/tests/rideWorld';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { defaultDesign } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';
import { toAxleShared } from '../src/app/optimizer';

const C = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const NONE = { kind: 'none' as const };
const gas = { kind: 'gas' as const, volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const d = (geometry: DoubleWishboneGeometry) => ({ geometry, profile: { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 }, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 15, damping: { bump: 1500, rebound: 2500 } });
const car = (front: { antiRollBar: unknown; heaveSpring: unknown }) => ({
  designs: { FL: d(C), RL: d(C) }, roots: { FL: 'FL', FR: 'FL', RL: 'RL', RR: 'RL' } as const,
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } } as const,
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front, rear: { antiRollBar: NONE, heaveSpring: NONE } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [], tireGrip: DEFAULT_MF,
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 }, steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
});
const MONO = (rate = 30, damper: unknown = { bump: 1500, rebound: 2500 }) => ({ antiRollBar: NONE, heaveSpring: { kind: 'monoshock', rate, damper } });
const solve = (p: ReturnType<typeof car>, lateralG = 0, gravityScale?: number) => {
  const asm = assembleVehicle(p as never, { FL: C, RL: C })!;
  const r = solveCase(p as never, asm, { name: 's', kind: 'state', g: lateralG, lateralG, brakingG: 0, accelG: 0, ...(gravityScale ? { gravityScale } : {}) })!.result;
  expect(r.converged).toBe(true);
  return { r, asm };
};

describe('monoshock (round 17, R11b)', () => {
  it('carries the car at its ride height (its preload fitted), the corners\' own springs and dampers gone', () => {
    const { r, asm } = solve(car(MONO()));
    expect(Math.abs(r.corners.FL.travel)).toBeLessThan(1);
    expect(Math.abs(r.corners.FR.travel)).toBeLessThan(1);
    const FL = asm.corners.find((c) => c.id === 'FL')!;
    expect(FL.spring.rate).toBe(0);
    expect(FL.damper).toBeUndefined();
    expect(asm.corners.find((c) => c.id === 'RL')!.spring.rate).toBe(SAMPLE_SPRING.rate);
    const hs = asm.shared!.front.heaveSpring;
    expect(hs.kind === 'monoshock' && hs.preload! > 500).toBe(true); // ≈ the front wheels' sprung load (~ 650 N)
  });

  it('heave only: its rate sets how far the axle sinks under more load; no roll stiffness of its own', () => {
    const soft = solve(car(MONO(20)), 0, 1.3).r, stiff = solve(car(MONO(40)), 0, 1.3).r;
    expect(soft.corners.FL.travel / stiff.corners.FL.travel).toBeCloseTo(2, 0); // twice as far on half the rate
    // In a turn the front has only its roll center (no springs in roll): more roll than with corner springs.
    const springs = solve(car({ antiRollBar: NONE, heaveSpring: NONE }), 0.5).r;
    const mono = solve(car(MONO()), 0.5).r;
    expect(Math.abs(mono.pose.roll)).toBeGreaterThan(1.3 * Math.abs(springs.pose.roll));
    // With a bar the roll is back under control.
    const barred = solve(car({ antiRollBar: { kind: 'wheelRate', rate: 30 }, heaveSpring: { kind: 'monoshock', rate: 30 } }), 0.5).r;
    expect(Math.abs(barred.pose.roll)).toBeLessThan(Math.abs(mono.pose.roll));
  });

  it('over time its damping settles both wheels after a bump under both', () => {
    const S = (distance: number, extra = {}) => ({ distance, path: 'straight', radius: 0, grade: 0, bank: 0, v0: 10, v1: 10, ...extra }) as SegmentSpec;
    const segs = [S(10), S(30, { bumps: { FL: 25, FR: 25 } })];
    const sway = (damper: unknown) => {
      const p = car(MONO(30, damper));
      const r = rideWorld(p as never, assembleVehicle(p as never, { FL: C, RL: C })!, segs, { hz: 100 });
      const f = r.frames.filter((x) => x.t > r.times![0]! + 0.3).map((x) => x.ride!.travel.FL);
      const m = f.reduce((a, b) => a + b, 0) / f.length;
      return Math.sqrt(f.reduce((a, b) => a + (b - m) ** 2, 0) / f.length);
    };
    expect(sway({ bump: 0, rebound: 0 })).toBeGreaterThan(1.3 * sway({ bump: 1500, rebound: 2500 }));
  });

  it('the app: into the problem; saved and read back (files before it: the default damping)', () => {
    const dd = defaultDesign();
    const sh = { ...dd.shared.front, heaveSpring: 'monoshock' as const, heaveRate: { text: '35', value: 35 }, monoBump: { text: '1800', value: 1800 } };
    expect(toAxleShared(sh).heaveSpring).toEqual({ kind: 'monoshock', rate: 35, damper: { bump: 1800, rebound: 2500 } });
    const file = JSON.parse(JSON.stringify(serializeProject({ ...dd, shared: { ...dd.shared, front: sh } } as never, 'S')));
    const back = importProject(file).design.shared.front;
    expect(back.heaveSpring).toBe('monoshock');
    expect(back.monoBump.value).toBe(1800);
    delete file.shared.front.fields.monoBump;
    expect(importProject(file).design.shared.front.monoBump.value).toBe(1500);
  });
});
