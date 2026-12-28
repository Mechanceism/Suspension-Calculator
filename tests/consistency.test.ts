/**
 * Round 34, L7 (the user: "We are looking for realism and consistancy when no changes are made. If we can trust the runs
 * are consistant then we can trust the optimizer isn't having a systemic error drift from the test itself"): the same car
 * drives the same time to the last digit, whatever was driven before it; and a car changed by a hair, or by half a
 * millimetre, drives nearly the same time. Before L7 the driver lifted all at once 0.25 m wide of the line: the user's
 * Visceral 2 on *Balanced* drove 36.06 s, and 37.38 s with its lower ball joint 0.5 mm higher.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest, type TestRun } from '../src/core/tests/run';
import { peaksTable } from '../src/core/tests/world';
import { DEFAULT_MF } from '../src/core/tire/magicFormula';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slow } from './slow';

const base = importProject(JSON.parse(readFileSync(new URL('./fixtures/slideCliff.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;

/** Test k of the user's three (Autocross (simple), Autocross (complex), Balanced), the front lower ball joints dy mm higher. */
function drive(k: number, dy = 0): TestRun {
  const d = structuredClone(base);
  if (dy) for (const c of ['FL', 'FR'] as const) {
    const f = d.corners[c].geom.points.lcaOut[1];
    f.value += dy; f.text = String(f.value);
  }
  const { problem: p } = buildVehicleProblem(d);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([id, x]) => [id, x!.geometry]));
  const t = d.tests[k]! as TestDesign;
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: t.onFail, speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
}
const steps = (times: number[]) => times.slice(1).map((t, i) => Math.abs(t - times[i]!));

describe('the tests are consistent (round 34, L7)', () => {
  it('the same car drives the same to the last digit, another car driven in between', () => {
    const a = drive(0);
    const other = drive(0, 3);
    const b = drive(0);
    expect(other.time).not.toBe(a.time);
    expect(b.time).toBe(a.time);
    expect(b.segments.map((s) => s.time)).toEqual(a.segments.map((s) => s.time));
    expect(b.ride!.frames.at(-1)).toEqual(a.ride!.frames.at(-1));
  }, slow(120000));

  it("a tire's peak table doesn't depend on which car asked first", () => {
    // (Its key had the top load rounded, the table the exact one: a nearly equal car got the table of the car driven
    // before it, and the FSAE car drove Autocross (simple) in 13.92 s alone, 13.67 s after itself 1 mm different.)
    const a = peaksTable(DEFAULT_MF, undefined, 7000.4), b = peaksTable(DEFAULT_MF, undefined, 6999.6);
    expect(a.fzMax).toBe(7000);
    expect({ fzMax: b.fzMax, df: b.df, at: b.at(3210, 0.02) }).toEqual({ fzMax: a.fzMax, df: a.df, at: a.at(3210, 0.02) });
  });

  it('a hair changes nothing that matters', () => {
    for (const k of [0, 1]) {
      const t = [0, 0.01, 0.05].map((dy) => drive(k, dy).time!);
      expect(Math.max(...steps(t)), `${k}: ${t.join(' ')}`).toBeLessThan(0.03);
    }
  }, slow(240000));
});
