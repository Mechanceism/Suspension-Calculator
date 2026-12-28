/**
 * Round 34, L7: a car changed by half a millimetre drives nearly the same time (consistency.test.ts has the rest; a file
 * of its own, so the two run at once). Before L7 the driver lifted all at once 0.25 m wide of the line: the user's
 * Visceral 2 on *Balanced* drove 36.06 s, and 37.38 s with its lower ball joint 0.5 mm higher.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest } from '../src/core/tests/run';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slow } from './slow';

const base = importProject(JSON.parse(readFileSync(new URL('./fixtures/slideCliff.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;

/** The user's Balanced, the front lower ball joints dy mm higher. */
function drive(dy: number) {
  const d = structuredClone(base);
  for (const c of ['FL', 'FR'] as const) {
    const f = d.corners[c].geom.points.lcaOut[1];
    f.value += dy; f.text = String(f.value);
  }
  const { problem: p } = buildVehicleProblem(d);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([id, x]) => [id, x!.geometry]));
  const t = d.tests[2]! as TestDesign;
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: t.onFail, speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
}
const steps = (times: number[]) => times.slice(1).map((t, i) => Math.abs(t - times[i]!));

describe('a small change to the car is a small change in its time (round 34, L7)', () => {
  it('half a millimetre changes Balanced a little, not by a second', () => {
    const t = [-1, -0.5, 0, 0.5, 1].map((dy) => drive(dy).time!);
    expect(Math.max(...steps(t)), t.join(' ')).toBeLessThan(0.2);
  }, slow(240000));
});
