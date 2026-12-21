import { describe, it, expect } from 'vitest';
import { rideRun, DEFAULT_MF, type VehicleProblem, type TireForceModel, type SegmentSpec } from '../src/core';
import { spinSpeed, treadSpeed, wheelGroundSpeeds, WheelSpin, ABS_SLIP, type WheelMoment } from '../src/core/tests/wheelSpin';
import { SAMPLE_LAYOUTS, SAMPLE_SPRING } from '../src/examples/sampleLayouts';
import { slow } from './slow';

// Round 10, L5: each wheel turns by its own speed — a locked wheel stops, a spinning one turns faster than the car.
const wheel = (over: Partial<WheelMoment> = {}): WheelMoment => ({ ground: 20, radius: 0.25, load: 1500, brake: 0, ...over });
const grip = (state: string, slipRatio = 0, deliverable = 0, shortfall = 0) => ({ state, slipRatio, deliverable, shortfall }) as WheelMoment['grip'];

describe('a wheel\'s tread speed', () => {
  it('rolls at its ground speed × (1 + slip ratio); locked: 0; ABS at its limit: near the peak slip', () => {
    expect(treadSpeed(wheel(), 0)).toBe(20);
    expect(treadSpeed(wheel({ grip: grip('grip', 0.05) }), 0)).toBeCloseTo(21, 9);
    expect(treadSpeed(wheel({ grip: grip('sliding', -0.03) }), 0)).toBeCloseTo(19.4, 9);
    expect(treadSpeed(wheel({ grip: grip('locked', -1) }), 20)).toBe(0);
    expect(treadSpeed(wheel({ grip: grip('abs-limit', NaN) }), 20)).toBeCloseTo(20 * (1 + ABS_SLIP), 9);
    expect(treadSpeed(wheel({ grip: grip('abs-limit', -0.08) }), 20)).toBeCloseTo(20 * 0.92, 9);
  });

  it('in the air it keeps turning as it was; a braked one stops', () => {
    expect(treadSpeed(wheel({ load: 0, ground: 5 }), 30)).toBe(30);
    expect(treadSpeed(wheel({ load: 0, brake: -200 }), 30)).toBe(0);
  });

  it('wheelspin: spins up until the powertrain\'s push falls to what the tire delivers (on the power curve v ≈ P ÷ F)', () => {
    // 60 kW, 6 kN at most: power-limited above 10 m/s, nothing past 80 m/s (the rev limit).
    const push = (v: number) => (v > 80 ? 0 : Math.min(6000, 60000 / Math.max(v, 1e-6)));
    // From rest the tires deliver a third of the 6 kN asked: the wheels spin until 60 kW ÷ v = 2 kN → 30 m/s.
    expect(spinSpeed(0, 2000, 6000, push)).toBeCloseTo(30, 3);
    // Asking more than the rev limit allows: bounded by it.
    expect(spinSpeed(0, 100, 6000, push)).toBeLessThanOrEqual(80 + 1e-6);
    // Through the tire state.
    expect(treadSpeed(wheel({ ground: 0, grip: grip('wheelspin', 1, 2000, 4000) }), 0, push)).toBeCloseTo(30, 3);
    // Without a powertrain: an estimate past the ground speed.
    expect(spinSpeed(10, 1000, 2000)).toBeCloseTo(10 * 1.1 + 15 * 0.5, 9);
    expect(spinSpeed(10, 2000, 2000)).toBeCloseTo(11, 9);
  });

  it('the inside wheels of a turn go slower', () => {
    const g = wheelGroundSpeeds(10, 0.5, 0.6); // turning left at 0.5 rad/s
    expect(g.FL).toBeCloseTo(9.7, 9);
    expect(g.RL).toBeCloseTo(9.7, 9);
    expect(g.FR).toBeCloseTo(10.3, 9);
    expect(g.RR).toBeCloseTo(10.3, 9);
  });

  it('angles add up: v ÷ r × dt each step, each wheel its own', () => {
    const s = new WheelSpin(10);
    const all = (w: WheelMoment) => ({ FL: w, FR: w, RL: w, RR: { ...w, grip: grip('locked', -1) } });
    for (let k = 0; k < 10; k++) s.step(0.1, all(wheel({ ground: 10 })));
    const a = s.snapshot();
    expect(a.FL).toBeCloseTo(10 / 0.25, 9); // 10 m at 0.25 m: 40 rad
    expect(a.RR).toBe(0);
    s.angle.FL = 0;
    expect(a.FL).toBeCloseTo(40, 9); // a copy
  });
});

// A ride: the frames carry the wheels' angles, about the distance ÷ the rolling radius.
const geom = SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry;
const profile = { radius: 260, width: 205, shoulderRadius: 25, rimRadius: 165 };
const gas: TireForceModel = { kind: 'gas', volumeChange: true, volumeFactor: 1, conditions: { setPressure: 83, setAltitude: 0, setTemperature: 20, operatingAltitude: 0, operatingTemperature: 20 } };
const des = { geometry: geom, profile, model: gas, springRate: SAMPLE_SPRING.rate, freeLength: SAMPLE_SPRING.freeLength, unsprungMass: 12, damping: { bump: 1500, rebound: 2500 } };
const problem: VehicleProblem = {
  designs: { FL: des }, roots: { FL: 'FL', FR: 'FL', RL: 'FL', RR: 'FL' },
  settings: { FL: { brake: 'outboard', drive: 'none' }, FR: { brake: 'outboard', drive: 'none' }, RL: { brake: 'outboard', drive: 'chassis' }, RR: { brake: 'outboard', drive: 'chassis' } },
  mass: 300, cg: { x: 0, height: 280, z: -0.47 * 1550 }, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0.5, autoPreload: true,
  shared: { front: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } }, rear: { antiRollBar: { kind: 'none' }, heaveSpring: { kind: 'none' } } },
  dropLinks: { front: null, rear: null }, droop: 50, bump: 50, cases: { lateralG: 0, brakingG: 0, accelG: 0 }, goals: [], variables: [],
  steering: { steered: { FL: true, FR: true }, rackLimit: 30, cFactor: 75 },
  ride: { rollInertia: 35, pitchInertia: 100, tireDamping: 100 },
  tireGrip: DEFAULT_MF,
};

describe('the wheels turn in a ride', () => {
  it('a steady 10 m/s over 20 m: each wheel turns about 20 m ÷ its rolling radius', () => {
    const segs: SegmentSpec[] = [{ distance: 20, v0: 10, v1: 10, path: 'straight', radius: 0, grade: 0, bank: 0 } as SegmentSpec];
    const r = rideRun(problem, { FL: geom }, segs, {});
    const fr = r.frames.filter((f) => f.wheelRotation);
    expect(fr.length).toBeGreaterThan(5);
    const first = fr[0]!, last = fr[fr.length - 1]!;
    const dist = last.s - first.s;
    expect(dist).toBeGreaterThan(10);
    for (const id of ['FL', 'FR', 'RL', 'RR'] as const) {
      const turned = last.wheelRotation![id] - first.wheelRotation![id];
      // A rolling radius between 0.22 and 0.27 m (a 260 mm tire, loaded).
      expect(turned).toBeGreaterThan(dist / 0.27);
      expect(turned).toBeLessThan(dist / 0.22);
    }
    // Increasing frame to frame.
    for (let k = 1; k < fr.length; k++) expect(fr[k]!.wheelRotation!.FL).toBeGreaterThanOrEqual(fr[k - 1]!.wheelRotation!.FL);
  }, slow(120000));
});

describe('the View menu switch (L5a)', () => {
  it('Wheels turn in playback: on by default, saved and read back with the view settings', async () => {
    const { useApp } = await import('../src/app/store');
    const { exportSettingsFile, applySettingsFile } = await import('../src/app/settingsFile');
    expect(useApp.getState().wheelSpin).toBe(true);
    useApp.getState().set('wheelSpin', false);
    const file = JSON.parse(JSON.stringify(exportSettingsFile()));
    expect(file.view.wheelSpin).toBe(false);
    useApp.getState().set('wheelSpin', true);
    applySettingsFile(file);
    expect(useApp.getState().wheelSpin).toBe(false);
    useApp.getState().set('wheelSpin', true);
  });
});
