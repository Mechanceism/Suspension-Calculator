/**
 * Round 33, D2: *Over the end speed* — a segment left faster than its end speed by more than a margin (5 km/h by default)
 * fails, and the driver slows down for it. Found with D1: the old driver, caught sliding into *Autocross (complex)*'s last
 * stop, wasn't braked (O6) and crossed the end at 4.35 m/s, its time the quicker for it — and nothing said so.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { endSpeedNote } from '../src/core/tests/ride';
import { PROFILES, CHECK_META, ENDSPEED_DEFAULT, type CheckProfile } from '../src/core/tests/checks';
import { runTest, type TestSegmentSpec } from '../src/core/tests/run';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, defaultChecks, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slow } from './slow';

const stop = (o: Partial<TestSegmentSpec> = {}) => ({ path: 'straight', radius: 0, v0: 17, v1: 0, distance: 30, plan: { s: [0, 30], v: [17, 0] }, ...o }) as unknown as TestSegmentSpec;
const base = PROFILES.default.checks;

describe('Over the end speed (D2)', () => {
  it('the rule: a Fail by default, 5 km/h allowed, the driver slows for it', () => {
    expect(ENDSPEED_DEFAULT).toBe(5);
    expect(base.endSpeed).toEqual({ severity: 'fail', threshold: 5 });
    expect(CHECK_META.endSpeed.slows).toBe(true);
    expect(defaultChecks().endSpeed).toEqual({ severity: 'fail', threshold: 5 });
  });

  it('a stop crossed at 4.35 m/s fails; within the margin, coasting or the rule off: nothing', () => {
    const f = endSpeedNote(stop(), base, { uEnd: 4.35, t: 36.6 })!;
    expect(f).toMatchObject({ check: 'endSpeed', severity: 'fail', t: 36.6 });
    expect(f.text).toBe("Over the end speed: 16 km/h at the end instead of 0 km/h (planned) — the driver didn't slow down in time (more than 5 km/h over)");
    expect(endSpeedNote(stop(), base, { uEnd: 1.3, t: 1 })).toBeNull(); // (4.7 km/h)
    expect(endSpeedNote(stop({ coast: true } as never), base, { uEnd: 10, t: 1 })).toBeNull();
    expect(endSpeedNote(stop({ style: 'drift' } as never), base, { uEnd: 10, t: 1 })).toBeNull(); // (its throttle holds the angle)
    const off: CheckProfile = { ...base, endSpeed: { severity: 'pass', threshold: 5 } };
    expect(endSpeedNote(stop(), off, { uEnd: 10, t: 1 })).toBeNull();
    // A margin and severity of its own; the set end speed where there's no plan.
    const own: CheckProfile = { ...base, endSpeed: { severity: 'warn', threshold: 20 } };
    expect(endSpeedNote(stop(), own, { uEnd: 5, t: 1 })).toBeNull(); // (18 km/h)
    expect(endSpeedNote(stop({ plan: undefined } as never), own, { uEnd: 6, t: 1 })).toMatchObject({ severity: 'warn' });
    // An older profile without the rule: the default's.
    const old = { ...base } as Partial<CheckProfile>;
    delete old.endSpeed;
    expect(endSpeedNote(stop(), old as CheckProfile, { uEnd: 4.35, t: 1 })).toMatchObject({ severity: 'fail' });
  });

  it("the user's car on Autocross (complex) with the throttle held to the catch: no longer crosses the stop at speed", () => {
    const d = importProject(JSON.parse(readFileSync(new URL('./fixtures/slideCliff.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
    const t = d.tests[1]! as TestDesign;
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), {
      onFail: t.onFail, speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t), slideEase: false,
    });
    // (Before D2: over the end at 4.35 m/s, 36.60 s, nothing said.) The ladder slows the stop for it: stopped at the end.
    expect(r.ride!.frames.at(-1)!.speed).toBeLessThan(ENDSPEED_DEFAULT / 3.6);
    expect(r.ended).toBeFalsy();
  }, slow(300000));
});
