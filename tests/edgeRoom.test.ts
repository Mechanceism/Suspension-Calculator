/**
 * Round 13, O8: running wide judged by the room to the track's edge. The driver lifted / braked whenever its center was
 * more than 0.25 m outside the planned line where the line bent at all — on the exits of turns too, while the plan
 * accelerated. Now it lifts only when the car's outside edge, a moment ahead, would come near the track's edge.
 */
import { describe, expect, it } from 'vitest';
import { runTest } from '../src/core';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';

const { problem: p } = buildVehicleProblem({ ...defaultDesign(), tests: [] } as unknown as AppState);
const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
/** The default car round Autocross (complex) with the SCCA course (wide), planned once (no ladder). */
const run = (edgeRoom: boolean) => {
  const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (complex)'))!.make(), id: 't' } as TestDesign;
  const t = { ...t0, course: { ...t0.course!, on: true } };
  const po = planOption(t);
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), {
    onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...po,
    plan: { ...po.plan!, ladder: false }, ...(edgeRoom ? {} : { edgeRoom: false }),
  });
};

describe('running wide judged by the room to the track (O8)', () => {
  it('with room to the edge the driver keeps the plan\'s speed out of the turns: quicker', () => {
    const before = run(false), after = run(true);
    expect(after.ended).toBeUndefined();
    expect(after.time!).toBeLessThan(before.time! - 0.3);
  }, 240000);
});
