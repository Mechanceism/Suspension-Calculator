import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest } from '../src/core';
import { driverNumbers } from './driverNumbers';
import { type AppState, defaultDesign } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slow } from './slow';

const { PEDAL_APPLY, PEDAL_RELEASE, PEDAL_SWITCH, LIFT_BAND } = driverNumbers;

// Round 13, O10: the driver's feet. Before O10 the force on the pedals was taken at once every 5 ms step, and the lift
// rules (running wide) flicked it between the throttle and the brake: 545 moves on the user's Autocross (complex)
// planned once, 749 for the default car. With a person's feet (a squeeze and release rate, a move between the pedals, the
// lift rules held until the car is back inside) the moves are the plan's and a few of the driver's.
const user = () => importProject(JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
const drive = (d: AppState, label: string, feet: boolean) => {
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id: 't' } as TestDesign;
  const { problem: p } = buildVehicleProblem(d);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), {
    onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false), ...(feet ? {} : { feet: false, lineEase: false }), // (round 34, L7: eased by how far wide, the lift itself hardly flicks any more: before O10 it was all at once)
  });
};

describe('O10: pedals like a person’s', () => {
  it('the constants are a person’s', () => {
    expect(PEDAL_APPLY).toBeGreaterThan(0);
    expect(PEDAL_RELEASE).toBeGreaterThanOrEqual(PEDAL_APPLY);
    expect(PEDAL_SWITCH).toBeGreaterThan(0.05);
    expect(PEDAL_SWITCH).toBeLessThan(0.4);
    expect(LIFT_BAND).toBeGreaterThan(0);
  });

  it('the user’s car on Autocross (complex), planned once: the pedals change far less, and it finishes', () => {
    const before = drive(user(), 'Autocross (complex)', false);
    const after = drive(user(), 'Autocross (complex)', true);
    expect(before.ride!.metrics!.pedalSwaps!).toBeGreaterThan(200);
    expect(after.ride!.metrics!.pedalSwaps!).toBeLessThan(50);
    expect(after.ended).toBeFalsy();
    // (A person's feet cost a little time: 38.8 s against 37.7 s.)
    expect(after.time!).toBeLessThan(before.time! + 2);
  }, slow(600000));

  it('the default car on Autocross (complex), planned once: no more flicking between the pedals', () => {
    const before = drive({ ...defaultDesign(), tests: [] } as unknown as AppState, 'Autocross (complex)', false);
    const after = drive({ ...defaultDesign(), tests: [] } as unknown as AppState, 'Autocross (complex)', true);
    expect(before.ride!.metrics!.pedalSwaps!).toBeGreaterThan(200);
    expect(after.ride!.metrics!.pedalSwaps!).toBeLessThan(50);
    expect(after.ended).toBeFalsy();
  }, slow(600000));
});
