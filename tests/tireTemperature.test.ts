// Round 18, S8 (GOALS): "Tire temperature from physics: heat in = the friction power F_x·(slip ratio·v) + F_y·(tan α·v) (a
// share into the tire) + rolling resistance; out by convection (with speed) and into the road; the tread and the
// inflation air as two temperatures; pressure by the ideal gas law (absolute pressures) from the pressure set at its set
// temperature; each test's air and track temperature (the tires start soaked at the air's); grip against temperature a
// generic curve per tire type … The line-lock then warms the rears."
import { describe, it, expect } from 'vitest';
import { runTest } from '../src/core';
import type { VehicleProblem, TireForceModel } from '../src/core';
import {
  gripAtTemperature, COMPOUND_CURVES, hotPressure, stiffnessAt, thermalSpec, heatStep, convection, FRICTION_SHARE, type TireHeat,
} from '../src/core/tire/thermal';
import { ambientPressure } from '../src/core/tire/model';
import { worldCar } from '../src/core/tests/world';
import { surfaceMap } from '../src/core/tests/surface';
import { assembleVehicle } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import type { CornerId } from '../src/core/vehicle/vehicle';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, type TestDesign } from '../src/app/tests';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { slow } from './slow';

const profile = { radius: 300, width: 225, shoulderRadius: 25, rimRadius: 210 };
const gas = (setPressure = 220, setTemperature = 20, operatingTemperature = 20): Extract<TireForceModel, { kind: 'gas' }> => ({ kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure, setAltitude: 0, setTemperature, operatingAltitude: 0, operatingTemperature } });

describe('grip against temperature (S8)', () => {
  it('none: the grip as given at any temperature; each kind its best at its best temperature, falling either side to its floor', () => {
    for (const T of [-20, 20, 150]) expect(gripAtTemperature('none', T)).toBe(1);
    for (const [k, c] of Object.entries(COMPOUND_CURVES)) {
      const g = (T: number) => gripAtTemperature(k as keyof typeof COMPOUND_CURVES, T);
      expect(g(c.best)).toBeCloseTo(1, 12);
      expect(g(c.best - 10)).toBeLessThan(1);
      expect(g(c.best - 30)).toBeLessThan(g(c.best - 10));
      expect(g(c.best + 30)).toBeLessThan(g(c.best + 10));
      expect(g(c.best - 400)).toBeCloseTo(c.floor, 6);
    }
    // A street tire works cold; a slick doesn't.
    expect(gripAtTemperature('street', 20)).toBeGreaterThan(0.95);
    expect(gripAtTemperature('slick', 20)).toBeLessThan(0.65);
  });
});

describe('the pressure: the ideal gas law (S8)', () => {
  it('absolute pressures, from the pressure set at its set temperature', () => {
    const m = gas(220, 20);
    expect(hotPressure(m, 20)).toBeCloseTo(220, 9);
    expect(hotPressure(m, 60)).toBeCloseTo(((220 + 101.325) * 333.15) / 293.15 - 101.325, 9);
    // Set warm in the pits: cold on the grid it reads lower.
    expect(hotPressure(gas(220, 40), 20)!).toBeLessThan(220 - 15);
    // Driven high up it reads higher (less air outside).
    const up: TireForceModel = { ...m, conditions: { ...m.conditions, operatingAltitude: 2000 } } as TireForceModel;
    expect(hotPressure(up, 20)!).toBeCloseTo(220 + ambientPressure(0) - ambientPressure(2000), 9);
    // The tire's air spring with it, against its table's operating temperature; a stiffness tire has none.
    expect(stiffnessAt(m, 60)).toBeCloseTo(hotPressure(m, 60)! / 220, 9);
    expect(stiffnessAt(gas(220, 20, 60), 60)).toBeCloseTo(1, 9);
    expect(hotPressure({ kind: 'stiffness', rate: 200 }, 60)).toBeUndefined();
    expect(stiffnessAt({ kind: 'stiffness', rate: 200 }, 60)).toBe(1);
  });
});

describe('the heat (S8)', () => {
  const spec = thermalSpec(profile);
  it('the friction power warms the tread at its share over the layer\'s heat capacity', () => {
    const s: TireHeat = { tread: 20, air: 20 };
    heatStep(s, spec, { friction: 10000, rolling: 0, speed: 0, load: 0 }, 20, 20, 0.01);
    expect(s.tread - 20).toBeCloseTo((FRICTION_SHARE * 10000 * 0.01) / spec.treadC, 9);
    expect(s.air).toBe(20);
  });

  it('it settles where the heat in is carried away: by the air (more with speed), the road and the sidewalls', () => {
    const settle = (speed: number, load: number, friction: number) => {
      const s: TireHeat = { tread: 20, air: 20 };
      for (let i = 0; i < 20000; i++) heatStep(s, spec, { friction, rolling: 200, speed, load, pressure: 220 }, 20, 30, 0.1);
      return s;
    };
    const slow = settle(10, 4000, 2000), fast = settle(40, 4000, 2000);
    expect(slow.tread).toBeGreaterThan(fast.tread);
    // The balance at the end: the tread's heat in equals what leaves it.
    const h = convection(10), patch = 4000 / 220e3;
    const out = h * spec.treadArea * (slow.tread - 20) + 1500 * patch * (slow.tread - 30) + spec.toAir * (slow.tread - slow.air);
    expect(out).toBeCloseTo(FRICTION_SHARE * 2000 + 100, 0);
    // Off the road no heat goes into it.
    const air = settle(10, 0, 2000);
    expect(air.tread).toBeGreaterThan(slow.tread);
  });
});

describe('in the world model (S8)', () => {
  it('its grip and stiffness as the run sets them', () => {
    const p = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
    const car = worldCar(p, assembleVehicle(p, geoms as never)!, surfaceMap([{ distance: 400, path: 'straight', radius: 0, grade: 0, bank: 0 }]));
    const st = car.place(10);
    st.v = [10, 0, 0];
    const at = (g: number | null, k: number | null) => {
      car.setTireHeat(g === null ? null : { FL: g }, k === null ? null : { FL: k });
      return car.evaluate(st, {}).tires.FL;
    };
    const base = at(null, null), half = at(0.5, null), stiff = at(null, 1.2);
    expect(half.capY).toBeCloseTo(base.capY * 0.5, 6);
    expect(half.capX).toBeCloseTo(base.capX * 0.5, 6);
    expect(stiff.load).toBeGreaterThan(base.load * 1.15);
    expect(at(null, null).load).toBeCloseTo(base.load, 9);
  });
});

describe('over a run (S8)', () => {
  const v = (x: number) => ({ text: String(x), value: x });
  const run = (p: VehicleProblem, t: TestDesign) =>
    runTest(p, Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry])) as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });

  it('the tires start soaked at the air\'s temperature and the line-lock warms the rears (a slick then grips better)', () => {
    const d = defaultDesign();
    // (Round 24, W13: the rears on a Tire model node of their own, a slick.)
    const tires = [{ ...d.tires[0]!, corners: ['FL', 'FR'] as CornerId[] }, { ...d.tires[0]!, id: 'tire-2', corners: ['RL', 'RR'] as CornerId[], compound: 'slick' as const }];
    const p = buildVehicleProblem({ ...d, tires } as unknown as AppState).problem;
    expect(p.tireCompound).toEqual({ front: 'none', rear: 'slick' });
    const t: TestDesign = {
      ...TEST_PRESETS[0]!.make(), id: 'd', style: 'drag', weather: { air: 30, track: 40 },
      segments: [newSegment({ name: 'Launch', distance: v(30), speedStart: v(0), speedEnd: v(40 * 0.44704) })],
    };
    expect(segmentSpec(t.segments[0]!, t).weather).toEqual({ air: 30, track: 40 });
    const r = run(p, t);
    const f0 = r.ride!.frames[0]!.tireTemp!;
    expect(f0.FL.air).toBeCloseTo(30, 1);
    expect(f0.FL.tread).toBeCloseTo(30, 0);
    const end = r.segments[0]!.tireTemp!;
    const m = /the rears' tread warmed from (\d+) to (\d+) °C/.exec(r.segments[0]!.technique ?? '');
    expect(m).not.toBeNull();
    expect(Number(m![2])).toBeGreaterThan(Number(m![1]));
    expect((end.RL.tread + end.RR.tread) / 2).toBeGreaterThan((end.FL.tread + end.FR.tread) / 2 + 1);
    expect(gripAtTemperature('slick', end.RL.tread)).toBeGreaterThan(gripAtTemperature('slick', 30));
    // The pressure followed the air inside.
    expect(end.RL.pressure).toBeCloseTo(hotPressure(p.designs[p.roots.RL]!.model, end.RL.air)!, 6);
  }, slow(240000));
});

describe('saved (S8)', () => {
  it('the compound with the car, the temperatures with the test; older files: none, the operating temperature', () => {
    const d = defaultDesign();
    const t: TestDesign = { ...TEST_PRESETS[0]!.make(), id: 'w', weather: { air: 35, track: 50 } };
    // (Round 24, W13: each Tire model node's.)
    const tires = [{ ...d.tires[0]!, corners: ['FL', 'FR'] as CornerId[], compound: 'performance' as const }, { ...d.tires[0]!, id: 'tire-2', corners: ['RL', 'RR'] as CornerId[], compound: 'slick' as const }];
    const file = JSON.parse(JSON.stringify(serializeProject({ ...d, tires, tests: [t] } as never, 'T')));
    expect(file.formatVersion).toBe(FORMAT_VERSION);
    const back = importProject(file);
    expect(back.warnings).toEqual([]);
    expect(back.design.tires.map((x) => x.compound)).toEqual(['performance', 'slick']);
    expect(back.design.tests[0]!.weather).toEqual({ air: 35, track: 50 });
    const plain = JSON.parse(JSON.stringify(serializeProject(d, 'P')));
    expect(plain.tires[0].compound).toBeUndefined();
    expect(importProject(plain).design.tires.map((x) => x.compound)).toEqual(['none']);
    file.tests[0].weather = { air: 'hot', track: 500 };
    expect(importProject(file).design.tests[0]!.weather).toBeUndefined();
  });
});
