/**
 * Round 13, O8: running wide judged by the room to the track's edge. The driver lifted / braked whenever its center was
 * more than 0.25 m outside the planned line where the line bent at all — on the exits of turns too, while the plan
 * accelerated. Now it lifts when the car's outside edge, a moment ahead, would come near the track's edge, and by the
 * line only with a tire at its grip (the car can't turn more).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest } from '../src/core';
import { type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { importProject } from '../src/app/project';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const user = importProject(JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
const { problem: p } = buildVehicleProblem(user);
const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
/** The user's car round Autocross (complex) with the SCCA course (wide), planned once (no ladder, as an optimizer runs it). */
const once = (edgeRoom: boolean) => {
  const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (complex)'))!.make(), id: 't' } as TestDesign;
  const t = { ...t0, course: { ...t0.course!, on: true } };
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), {
    onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false),
    ...(edgeRoom ? {} : { edgeRoom: false }),
    feet: false, // (O10: the case as found, before a person's feet; with them the lift by the line holds the throttle off and it gets round either way)
  });
};

describe('running wide judged by the room to the track (O8)', () => {
  it('the user’s car, planned once on the wide course: judged by the line it goes off, by the edges it gets round', () => {
    // (On O8b's line: by the line it left the course at 29.5 s; by the edges round in 33.2 s. Since round 17, R12b — the
    // slide caught by the yaw rate too — it gets round judged by the line as well, slower.)
    const line = once(false), edges = once(true);
    expect(edges.ended).toBeUndefined();
    if (!line.ended) expect(edges.time!).toBeLessThan(line.time!);
  }, slow(240000));
});
