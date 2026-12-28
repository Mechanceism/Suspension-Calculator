// Round 12, N7 (user): "I have the offcourse/spun slow down option selected so why on autocross simple does the car go
// offcourse and fail the test?" — the spin began in the hairpin (only Warnings there), and the exit after it failed
// however slowly the driver took the exit. "Yes, trying slowing down in the segment before only if slowing down in the
// segment doesn't work. Perhaps chain this … add a setting to limit how many segments back it can slow. By default is 2."
// The fixture is the user's car (their file, the design and that test only).
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, SLOW_BACK_DEFAULT, type TestDesign } from '../src/app/tests';
import { importProject, serializeProject, FORMAT_VERSION } from '../src/app/project';
import { slow } from './slow';

const file = () => JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'));
const drive = (slowBack?: number) => {
  const { design } = importProject(file());
  const d = design as unknown as AppState;
  const { problem: p } = buildVehicleProblem(d);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
  const t0 = d.tests[0]! as TestDesign;
  const t = { ...t0, centerLine: true, ...(slowBack === undefined ? {} : { slowBack }) }; // (The case as found, on the road's center: round 13, O4's planned line drives it otherwise.)
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t), catchSlides: false, feet: false, lineEase: false }); // (O6, O10, round 34's L7: the driver as the case was found, before it caught slides, before a person's feet and easing off by how far wide — with them the exit holds at full push)
};
const HAIRPIN = 3, EXIT = 4;

describe('slowing down in the segments before one that slowing alone doesn’t cure (N7)', () => {
  it('off (0): the hairpin at full push, the exit fails however slowly it is taken — as the user found', () => {
    const r = drive(0);
    expect(r.segments[HAIRPIN]!.gripTarget).toBeCloseTo(0.95, 9);
    expect(r.segments[EXIT]!.passed).toBe(false);
    expect(r.segments[EXIT]!.findings.some((f) => f.check === 'offCourse')).toBe(true);
    // (N8: tried every way and down to its lowest push, it is reported failing there.)
    expect(r.segments[EXIT]!.findings.find((f) => f.check === 'gripTarget')!.text).toMatch(/slowing down more didn't help|even at \d+ % it still fails there/);
  }, slow(300000));

  it('by default (2 back): the hairpin is slowed a little, the exit goes back up, the test finishes', () => {
    expect(SLOW_BACK_DEFAULT).toBe(2);
    const r = drive();
    expect(r.passed).toBe(true);
    expect(r.segments.every((s) => s.findings.every((f) => f.check !== 'offCourse'))).toBe(true);
    const hp = r.segments[HAIRPIN]!, ex = r.segments[EXIT]!;
    expect(hp.gripTarget!).toBeLessThan(0.95);
    expect(hp.gripTarget!).toBeGreaterThan(0.85); // (no slower than does any good: tried back up halfway, twice)
    expect(hp.findings.find((f) => f.check === 'gripTarget')!.text).toMatch(/^Slowed down here for “Exit 22–45”: the driver's push lowered to \d+ % of the grip \(from 95 %\)/);
    expect(ex.gripTarget!).toBeGreaterThan(0.85); // (back up from 76 %; N8: ≈ 88 %, the sweeper before it now taken quicker)
    expect(ex.findings.find((f) => f.check === 'gripTarget')?.text ?? '').not.toMatch(/didn't help \(tried/);
    // The segments before the sweeper are as they were (N8: the sweeper is taken a little slower, not held at the hairpin's speed).
    for (const k of [0, 1]) expect(r.segments[k]!.gripTarget).toBeCloseTo(0.95, 9);
    expect(r.segments[2]!.approach).toBe('plan');
    // N8: the hairpin is slowed down only over its end, going into the exit.
    expect(hp.pushFrom!).toBeGreaterThan(0);
    expect(hp.findings.find((f) => f.check === 'gripTarget')!.text).toMatch(/\(from 95 %\) over its last \d+ m \(from \d+ m in\) so the car goes into it in shape/);
  }, slow(300000));

  it('the setting is saved with the test (format 63); a test without it has the default', () => {
    const f = file();
    expect(importProject(f).design.tests[0]!.slowBack).toBeUndefined();
    f.tests[0].slowBack = 1;
    const d = importProject(f).design;
    expect(d.tests[0]!.slowBack).toBe(1);
    const back = JSON.parse(JSON.stringify(serializeProject(d, 'x')));
    expect(back.formatVersion).toBe(FORMAT_VERSION);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(63);
    expect(back.tests[0].slowBack).toBe(1);
    expect((planOption(d.tests[0]!) as { plan: { back: number } }).plan.back).toBe(1);
    expect((planOption({ ...d.tests[0]!, slowBack: undefined }) as { plan: { back: number } }).plan.back).toBe(2);
  });
});
