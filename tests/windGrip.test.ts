// Round 18, S6b/c (user): "I would like to add the slight grip changes and perhaps an overall wind that would only apply
// with aero on (default off for wind)" — on the varied roads, between optimize rounds.
import { describe, it, expect } from 'vitest';
import { assembleVehicle, type VehicleProblem, type TireForceModel } from '../src/core';
import { worldCar, type WorldDrive } from '../src/core/tests/world';
import { surfaceMap, type SurfaceSegment } from '../src/core/tests/surface';
import type { AeroModel } from '../src/core/vehicle/aero';
import { scaleGrip, mfPeaks, DEFAULT_MF } from '../src/core/tire/magicFormula';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { roadWeather, GRIP_VARY, WIND_MAX, variedTest, TEST_PRESETS } from '../src/app/tests';
import { gripScaledState, windState, aeroOf } from '../src/app/optimizer';
import { useApp, defaultDesign } from '../src/app/store';

const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const base = (over: Partial<VehicleProblem> = {}): VehicleProblem => ({
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  ...over,
});
const flat: SurfaceSegment[] = [{ distance: 400, path: 'straight', radius: 0, grade: 0, bank: 0 }];
const car = (p: VehicleProblem) => worldCar(p, assembleVehicle(p, { FL: geom })!, surfaceMap(flat));
const NONE: WorldDrive = {};
const model: AeroModel = { name: 'test', CdA: 0.9, ClAf: 0, ClAr: 0, rideHeightRef: 'absolute', dragHeight: 400, CsA: 0.05, sideCp: 1200 };

describe('wind (S6c)', () => {
  it('the air the car meets is its motion less the wind: a headwind adds drag, a tailwind takes it away', () => {
    const dragAt = (wind?: [number, number, number]) => {
      const c = car(base({ aero: { model, rho: 1.2, ...(wind ? { wind } : {}) } }));
      const st = c.place(10);
      st.v = [30, 0, 0];
      for (let n = 0; n < 20; n++) c.step(st, 0.002, NONE);
      const e = c.step(st, 0.002, NONE);
      const u = Math.hypot(...c.centerOfMass(st).v);
      return { drag: e.aero!.drag, u, side: e.aero!.side ?? 0 };
    };
    const still = dragAt(), head = dragAt([-5, 0, 0]), tail = dragAt([5, 0, 0]);
    expect(still.drag / (0.5 * 1.2 * 0.9 * still.u ** 2)).toBeCloseTo(1, 2);
    expect(head.drag / (0.5 * 1.2 * 0.9 * (head.u + 5) ** 2)).toBeCloseTo(1, 2);
    expect(tail.drag / (0.5 * 1.2 * 0.9 * (tail.u - 5) ** 2)).toBeCloseTo(1, 2);
    // A crosswind: the air comes at the car from the side — a side force where there was none.
    const cross = dragAt([0, 5, 0]);
    expect(Math.abs(still.side)).toBeLessThan(1);
    expect(Math.abs(cross.side)).toBeGreaterThan(5);
  });

  it('a road’s weather: the grip within ± GRIP_VARY, the wind up to WIND_MAX, repeatable; only what is ticked', () => {
    const t = { ...TEST_PRESETS[0]!.make(), id: 't', vary: { on: true, grip: true, wind: true, seed: 3 } };
    const fs: number[] = [], ws: number[] = [];
    for (let k = 1; k <= 60; k++) {
      const w = roadWeather([t], 3, k);
      fs.push(w.grip); ws.push(Math.hypot(...w.wind));
      expect(w).toEqual(roadWeather([t], 3, k));
      expect(w.wind[2]).toBe(0);
    }
    expect(Math.min(...fs)).toBeGreaterThanOrEqual(1 - GRIP_VARY);
    expect(Math.max(...fs)).toBeLessThanOrEqual(1 + GRIP_VARY);
    expect(Math.max(...fs) - Math.min(...fs)).toBeGreaterThan(GRIP_VARY);
    expect(Math.max(...ws)).toBeLessThanOrEqual(WIND_MAX + 1e-9);
    expect(Math.max(...ws)).toBeGreaterThan(WIND_MAX / 2);
    // Road 0, or not ticked: none.
    expect(roadWeather([t], 3, 0)).toEqual({ grip: 1, wind: [0, 0, 0] });
    expect(roadWeather([{ ...t, vary: { on: true, seed: 3 } }], 3, 5)).toEqual({ grip: 1, wind: [0, 0, 0] });
    // (The road itself varies with the road option, the weather with its own.)
    expect(variedTest({ ...t, vary: { on: false, grip: true } }, 3, 2)).toEqual({ ...t, vary: { on: false, grip: true } });
  });
});

describe('grip (S6b)', () => {
  it('scaled grip: the tire’s peak friction × f, both ways, for the simple model and a .tir', () => {
    const at = { fz: 3000, gamma: 0 };
    const p0 = mfPeaks(DEFAULT_MF, at), p1 = mfPeaks(scaleGrip(DEFAULT_MF, 1.03), at);
    expect(p1.y / p0.y).toBeCloseTo(1.03, 6);
    expect(p1.x / p0.x).toBeCloseTo(1.03, 6);
    const tir = { kind: 'tir' as const, name: 'x', fittyp: 61, version: '6.1' as const, fnomin: 4000, nompres: 0, p: { LMUX: 0.9 } };
    const s = scaleGrip(tir, 0.97) as typeof tir;
    expect(s.p.LMUX).toBeCloseTo(0.873, 9);
    expect((s.p as Record<string, number>).LMUY).toBeCloseTo(0.97, 9);
    expect(scaleGrip(DEFAULT_MF, 1)).toBe(DEFAULT_MF);
  });

  it('the state a varied road drives: every tire’s grip scaled; the wind only with aero on', () => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    const s = useApp.getState();
    const g = gripScaledState(s, 1.02);
    expect(g.tires[0]!.grip.pDy1.value / s.tires[0]!.grip.pDy1.value).toBeCloseTo(1.02, 9);
    expect(g.tires[0]!.grip.pDx1.value / s.tires[0]!.grip.pDx1.value).toBeCloseTo(1.02, 9);
    expect(gripScaledState(s, 1)).toBe(s);
    const off = windState(s, [3, 1, 0]);
    expect(aeroOf(off)).toBeUndefined();
    const on = windState({ ...s, aero: { ...s.aero, on: true } }, [3, 1, 0]);
    expect(aeroOf(on)!.wind).toEqual([3, 1, 0]);
    expect(aeroOf({ ...s, aero: { ...s.aero, on: true } })!.wind).toBeUndefined();
  });
});
