/**
 * Round 36: a test's score is worked out twice: in the engine (sim/src/score.rs), for the searches that run there, and
 * here (src/core/tests/score.ts), for the loop and the graphs. Both must say the same of the same run.
 */
import { describe, expect, it } from 'vitest';
import { runTest } from '../src/core/tests/run';
import { testScore } from '../src/core/tests/score';
import { scoreTests } from '../src/core/optimize/rates';
import { buildVehicleProblem } from '../src/app/optimizer';
import { defaultDesign, type AppState } from '../src/app/store';
import { TEST_PRESETS, segmentSpec, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

describe('the score, in the engine and in the page', () => {
  const p = buildVehicleProblem(defaultDesign() as unknown as AppState).problem;
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry])) as never;
  for (const make of TEST_PRESETS.slice(0, 3)) {
    const t = { ...make.make(), id: 't' } as TestDesign, segments = t.segments.map((s) => segmentSpec(s, t));
    it(t.name, () => {
      const run = runTest(p, geoms, segments, { onFail: 'report', speedLimits: false, ride: true, handling: true });
      for (const mode of ['pass', 'improve'] as const) {
        const here = testScore(run, mode);
        expect(Number.isFinite(here)).toBe(true);
        expect(scoreTests(p, [{ segments, weight: 2, onFail: 'report', handling: true }], mode)).toBeCloseTo(here, 9);
      }
    }, slow(120000));
  }
});
