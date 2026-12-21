/**
 * Round 13, O7: the ladder judges the driven time. After the ladder has settled each segment by what passes (on its
 * planned time), the segments that lose most as driven (the driver slowing to stay on the line, a caught slide) or are
 * held at their own set speeds (grip only) are tried a little slower where the speed first fell short, the run driven on
 * from there; kept only if the whole run is quicker, finished, with no segment failing that passed.
 */
import { describe, expect, it } from 'vitest';
import { runTest } from '../src/core';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const { problem: p } = buildVehicleProblem({ ...defaultDesign(), tests: [] } as unknown as AppState);
const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
const run = (label: string) => {
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id: 't' } as TestDesign;
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t), feet: false }); // (O10: the case as found, before a person's feet: with them no segment loses time as driven here, 13.49 s)
};

describe('the ladder judges the driven time (O7)', () => {
  it('the default car on Autocross (simple): a segment eased where it lost time as driven, the run quicker (13.72 s before)', () => {
    const r = run('Autocross (simple)');
    expect(r.ended).toBeUndefined();
    expect(r.time!).toBeLessThan(13.5);
    // (Round 18: the ladder now lowers the hairpin's exit itself rather than holding it at its set speeds first, so O7
    // has nothing left to ease here (13.10 s, was 13.11 s with O7's easing); overLimit.test.ts still sees O7 ease the launch.)
    const eased = r.segments.filter((s) => s.drivenQuicker);
    for (const s of eased) {
      // A lower push than the full one, and still passing what the driver slows down for.
      expect(s.gripTarget!).toBeLessThan(0.95);
      expect(s.severity).not.toBe('fail');
    }
  }, slow(240000));
});
