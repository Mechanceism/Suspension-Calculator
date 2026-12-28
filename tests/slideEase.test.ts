/**
 * Round 33, D1: the driver eases the throttle as a slide starts (the felt one, or where the sideslip is heading) instead
 * of holding it until O6 catches the slide and taking a full second to come back. Found as a cliff in the lap time (P15):
 * the user's Visceral 2 on *Autocross (simple)* lost 0.39 s out of the right hairpin with the lower ball joint 4 mm up
 * against 3.5 mm — a slide felt 0.001 rad past the catch, against none.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { runTest, type TestRun } from '../src/core/tests/run';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slow } from './slow';

const car = () => importProject(JSON.parse(readFileSync(new URL('./fixtures/slideCliff.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
/**
 * The test `k` of the car, its lower ball joints `dy` mm up, with the eased throttle or (false) without — and then as
 * before D2 too (no *Over the end speed*: with it the ladder slows the old driver into the stop) and before round 34's L7
 * (lifting all at once when wide of the line).
 */
function drive(k: number, dy: number, slideEase: boolean): TestRun {
  const d = car();
  for (const c of ['FL', 'FR'] as const) { const f = d.corners[c].geom.points.lcaOut[1]; f.value += dy; f.text = String(f.value); }
  const t0 = d.tests[k]! as TestDesign;
  const t = slideEase ? t0 : { ...t0, checks: { ...t0.checks, endSpeed: { severity: 'pass' as const, threshold: 5 } } };
  const { problem: p } = buildVehicleProblem(d);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([id, x]) => [id, x!.geometry]));
  return runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), {
    onFail: t.onFail, speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t), ...(slideEase ? {} : { slideEase: false, lineEase: false }),
  });
}

describe('the throttle eased as a slide starts (D1)', () => {
  it('Autocross (simple): no cliff between the lower ball joint 3.5 and 4 mm up; the design itself as before', () => {
    const before = { a: drive(0, 3.5, false).time!, b: drive(0, 4, false).time! };
    const now = { a: drive(0, 3.5, true).time!, b: drive(0, 4, true).time! };
    // Before D1: 13.143 → 13.533 s, the 4 mm car caught sliding out of the hairpin (the throttle cut, back over 1 s).
    expect(before.b - before.a).toBeGreaterThan(0.3);
    // Now (round 34, L7, the lift eased too): within 0.1 s of each other.
    expect(Math.abs(now.b - now.a)).toBeLessThan(0.1);
    expect(now.b).toBeLessThan(before.b - 0.1);
    // The design as it is (no slide there): its time kept (13.077 → 13.13 s, the lift eased).
    expect(Math.abs(drive(0, 0, true).time! - drive(0, 0, false).time!)).toBeLessThan(0.1);
  }, slow(240000));

  it('Autocross (complex): no slide into the stop, so it brakes in time and stops at the end (it had crossed it at 4 m/s)', () => {
    const endSpeed = (r: TestRun) => r.ride!.frames.at(-1)!.speed;
    const old = drive(1, 0, false), now = drive(1, 0, true);
    const last = old.segments.length - 1;
    // Before D1: sliding into the last segment, no braking while caught (O6), over the line at 4.35 m/s (36.60 s).
    expect(old.segments[last]!.findings.some((f) => f.check === 'oversteer' && f.severity !== 'pass')).toBe(true);
    expect(endSpeed(old)).toBeGreaterThan(3);
    // Now: no slide there, braked to a stop at the end (37.37 s: the 0.77 s is the stop, not lost).
    expect(now.segments[last]!.findings.some((f) => f.check === 'oversteer' && f.severity !== 'pass')).toBe(false);
    expect(endSpeed(now)).toBeLessThan(1);
    expect(now.time!).toBeGreaterThan(old.time!);
  }, slow(300000));
});
