/**
 * Round 13, O6: the driver catches slides — countersteering by the sideslip past a normal turn's (felt with a person's
 * delay, through the hands' lag and rate), a steady throttle and no braking while the rear slides, and the push back
 * gradually after it. Planned once (as an optimizer runs a test: no ladder to slow the car down for it), the user's car
 * used to spin off on both autocrosses; now it gets round.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest } from '../src/core';
import { type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { importProject } from '../src/app/project';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { driverNumbers } from './driverNumbers';
import { slow } from './slow';

const { SLIDE_BETA } = driverNumbers;

const user = importProject(JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
const { problem: p } = buildVehicleProblem(user);
const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
const once = (label: string, course = false, slideEase = true) => {
  const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id: 't' } as TestDesign;
  const t = course ? { ...t0, course: { ...t0.course!, on: true } } : t0;
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false), ...(slideEase ? {} : { slideEase: false, lineEase: false }) }); // (round 34, L7: the drivers as they were lift all at once too)
};
const maxSlip = (r: ReturnType<typeof once>) => Math.max(...r.ride!.frames.map((f) => Math.abs(f.handling?.sideslip ?? 0)));

describe('the driver catches slides (planned once, no ladder)', () => {
  it('the user’s car on Autocross (simple): through the hairpin it used to spin off in (18.5° of sideslip), under 8°', () => {
    // (Round 33, D1: with the throttle held to the catch, as O6 found it, it slides — past a normal turn's sideslip — and
    // is caught; with the throttle eased as the slide starts, it doesn't get that far.)
    const held = once('Autocross (simple)', false, false);
    expect(held.ended).toBeUndefined();
    expect(maxSlip(held)).toBeLessThan(8);
    expect(maxSlip(held)).toBeGreaterThan((SLIDE_BETA * 180) / Math.PI); // (it does slide: past a normal turn's)
    const r = once('Autocross (simple)');
    expect(r.ended).toBeUndefined();
    expect(maxSlip(r)).toBeLessThan(maxSlip(held));
  }, slow(240000));
  it('the user’s car on Autocross (complex) with the SCCA course finishes (it spun off); the slides it caught are noted', () => {
    // (Round 33, D1: the slides as O6 found them, the throttle held to the catch; eased as they start, the car still
    // finishes, with fewer of them caught.)
    const caught = (x: ReturnType<typeof once>) => x.segments.map((s) => s.technique ?? '').filter((t) => /caught (a slide|\d+ slides) \(\d+\.\d s: countersteering, a steady throttle, no braking\)/.test(t));
    const held = once('Autocross (complex)', true, false);
    expect(held.ended).toBeUndefined();
    expect(caught(held).length).toBeGreaterThan(0);
    const r = once('Autocross (complex)', true);
    expect(r.ended).toBeUndefined();
    expect(caught(r).length).toBeLessThan(caught(held).length);
  }, slow(240000));
});
