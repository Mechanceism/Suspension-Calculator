/**
 * Round 21, V9: the torque and power the driveline delivered, against the driven wheels' real rpm, as driven — the
 * most at each rpm; all the tests' curves as one (the most of all).
 */
import { describe, expect, it } from 'vitest';
import { driveNow, addDrive, driveCurve, driveEnvelope, DRIVE_BIN, type DriveBins } from '../src/core/tests/driveUse';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const rpmOf = (v: number, r: number) => (v / r) * 60 / (2 * Math.PI);

describe('round 21: the drive as used, against wheel rpm', () => {
  it('each driven tire\u2019s delivered force × its radius and × its tread\u2019s real speed; the wheels\u2019 mean rpm', () => {
    const r = 0.3;
    // Two rears driving 1000 N each at 20 m/s: 600 N·m, 40 kW.
    const a = driveNow({ RL: { driveAsk: 1000, brakeAsk: 0, fx: 1000, radius: r, tread: 20 }, RR: { driveAsk: 1000, brakeAsk: 0, fx: 1000, radius: r, tread: 20 } })!;
    expect(a.torque).toBeCloseTo(600, 6);
    expect(a.power).toBeCloseTo(40000, 6);
    expect(a.rpm).toBeCloseTo(rpmOf(20, r), 6);
    // Asked past the grip: what it delivered (held at the grip), not what was asked.
    const held = driveNow({ RL: { driveAsk: 3000, brakeAsk: 0, fx: 1500, radius: r, tread: 20 } })!;
    expect(held.torque).toBeCloseTo(1500 * r, 6);
    // Spinning up (the tread at 30 m/s): the same push takes more power, at the wheel's own rpm.
    const spin = driveNow({ RL: { driveAsk: 1500, brakeAsk: 0, fx: 1500, radius: r, tread: 30 } })!;
    expect(spin.power).toBeCloseTo(1500 * 30, 6);
    expect(spin.rpm).toBeCloseTo(rpmOf(30, r), 6);
    // With the brake pulling too (held at the grip), the drive's share of the tire's force.
    const both = driveNow({ RL: { driveAsk: 2000, brakeAsk: -1000, fx: 500, radius: r, tread: 10 } })!;
    expect(both.torque).toBeCloseTo(1000 * r, 6);
    // Not driving, or backwards: nothing.
    expect(driveNow({ RL: { driveAsk: 0, brakeAsk: -500, fx: -500, radius: r, tread: 10 } })).toBeNull();
    expect(driveNow({ RL: { driveAsk: 500, brakeAsk: 0, fx: 500, radius: r, tread: -2 } })).toBeNull();
  });

  it('the most at each rpm; several runs as one', () => {
    const b: DriveBins = {};
    addDrive(b, { rpm: 101, torque: 300, power: 3000 });
    addDrive(b, { rpm: 99, torque: 250, power: 3500 });
    addDrive(b, { rpm: 500, torque: 200, power: 10000 });
    expect(driveCurve(b)).toEqual([{ rpm: 100, torque: 300, power: 3500 }, { rpm: 500, torque: 200, power: 10000 }]);
    const env = driveEnvelope([driveCurve(b), [{ rpm: 100, torque: 400, power: 1000 }, { rpm: 300, torque: 50, power: 1500 }]]);
    expect(env).toEqual([{ rpm: 100, torque: 400, power: 3500 }, { rpm: 300, torque: 50, power: 1500 }, { rpm: 500, torque: 200, power: 10000 }]);
    expect(DRIVE_BIN).toBe(5);
  });

  it('the road car on the drag strip: held at the tires off the line, then at the engine\u2019s power — not a flat line', () => {
    const d = carProfileDesign('road') as unknown as AppState;
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Drag strip'))!.make(), id: 't' } as TestDesign;
    const r = runTest(p, geoms as never, t.segments.map((g) => segmentSpec(g, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false) });
    const c = r.ride!.metrics!.driveUse!;
    expect(c.length).toBeGreaterThan(50);
    const peakT = Math.max(...c.map((x) => x.torque)), peakP = Math.max(...c.map((x) => x.power));
    // The plan's peaks (kW) agree with what was driven.
    expect(peakP / 1000).toBeGreaterThan(0.9 * r.power!.wheelPower);
    expect(peakP / 1000).toBeLessThan(1.1 * r.power!.wheelPower);
    expect(peakT).toBeGreaterThan(0.9 * r.power!.wheelTorque);
    // No more power at the wheels than the engine's peak.
    expect(peakP).toBeLessThanOrEqual(d.powertrain.peakPower.value * 1000 * 1.001);
    // The torque falls once the power is the limit: the top rpm's well under the peak.
    const top = c[c.length - 1]!;
    expect(top.torque).toBeLessThan(0.9 * peakT);
    // Sorted by rpm, one point per bin.
    expect(c.every((x, i) => i === 0 || x.rpm > c[i - 1]!.rpm)).toBe(true);
  }, slow(240000));
});
