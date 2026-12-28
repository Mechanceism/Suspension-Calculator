/**
 * Round 17, R12b: the driver catching a slide also steers against the yaw rate past the line's (SLIDE_YAW): the kart on
 * *Balanced*, planned once, spun in its first turn — its light inside rear on the locked axle let go, and the countersteer
 * by the sideslip (which lags the yaw) was still on as it snapped back the other way, off the course at 15.4 s.
 */
import { describe, expect, it } from 'vitest';
import { runTest } from '../src/core';
import { driverNumbers } from './driverNumbers';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { carProfileDesign } from '../src/app/carProfiles';
import { slow } from './slow';

const { SLIDE_YAW } = driverNumbers;

describe('R12b: catching a slide by the yaw rate too', () => {
  it('the kart planned once through Balanced’s first turn: caught, on the course', () => {
    expect(SLIDE_YAW).toBeGreaterThan(0);
    const d = { ...carProfileDesign('kart'), tests: [] } as unknown as AppState;
    const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 't' } as TestDesign;
    const t: TestDesign = { ...t0, segments: t0.segments.slice(0, 4) };
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const po = planOption(t);
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...po, plan: { ...po.plan!, ladder: false } });
    expect(r.ended).toBeFalsy();
    // (It slid — about 7–11°, as before — and was caught: before, it snapped back to 11.9° the other way and left the course.)
    const beta = Math.max(...(r.ride?.frames ?? []).filter((f) => f.segment === 2).map((f) => Math.abs(f.handling?.sideslip ?? 0)));
    expect(beta).toBeGreaterThan(3.4);
    expect(beta).toBeLessThan(12);
  }, slow(600000));
});
