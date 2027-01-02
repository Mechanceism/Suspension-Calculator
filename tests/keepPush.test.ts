import { describe, expect, it } from 'vitest';
import { planSpeeds, type PlanCar } from '../src/core/tests/plan';
import { G, type SegmentSpec } from '../src/core/tests/segments';
import { driverNumbers } from './driverNumbers';
import { readFileSync } from 'fs';
import { runTest } from '../src/core';
import type { AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { importProject } from '../src/app/project';
import { slowsFor } from '../src/core/tests/checks';
import { carProfileDesign } from '../src/app/carProfiles';
import { slow } from './slow';
import { withGenericTires } from './genericTires';

const { O11_STEP, O11_STEPS, O11_WIDE_SHARE, LINE_SHARES } = driverNumbers;

// Round 13, O11: the grip-only ladder keeps the push (the user: "keep the target grip, maybe increase radius or decrease
// speed at the current radius"): a failing segment is taken on a wider line at the turn's speed, then through its turn a
// little slower at a time — braking into it and accelerating out still at the push; its set speeds last.
const car: PlanCar = {
  muFront: 1, muRear: 1, frontShare: 0.5, cgHeight: 500, wheelbase: 2500, track: 1500, brakeBias: 0.65, driveSplit: 0,
  brakesFront: true, brakesRear: true, drivenFront: false, drivenRear: true, mass: 1000,
};
const seg = (o: Partial<SegmentSpec>): SegmentSpec => ({ distance: 100, v0: 30, v1: 30, path: 'straight', radius: 0, grade: 0, bank: 0, ...o });

describe('O11: the turn slower at the push', () => {
  it('the steps', () => {
    expect(O11_WIDE_SHARE).toBeLessThan(LINE_SHARES[0]!);
    expect(O11_STEP).toBeGreaterThan(0.9);
    expect(O11_STEP).toBeLessThan(1);
    expect(O11_STEP ** O11_STEPS).toBeGreaterThan(0.8);
  });

  it('the planner: the turn at a share of the push’s speed, braked into and accelerated out of at the push', () => {
    const segs = [seg({ distance: 150 }), seg({ distance: 40, path: 'left', radius: 25 }), seg({ distance: 100 })];
    const full = planSpeeds(segs, car, [0.95, 0.95, 0.95], [], { gripOnly: {} }).plans;
    const slow = planSpeeds(segs, car, [0.95, 0.95, 0.95], [], { gripOnly: {}, corner: [1, 0.9, 1] }).plans;
    const vTurn = Math.min(...full[1]!.v);
    expect(Math.min(...slow[1]!.v)).toBeCloseTo(0.9 * vTurn, 2);
    for (const v of slow[1]!.v) expect(v).toBeLessThanOrEqual(0.9 * vTurn + 1e-6);
    // Braking into it and accelerating out: at the push (the same rates where the speeds are the same, the grip the
    // turn leaves aside), not a lower push all through as a lower grip target would.
    const decel = (pl: { s: number[]; v: number[] }) => Math.max(...pl.v.slice(1).map((v, k) => (pl.v[k]! ** 2 - v ** 2) / (2 * (pl.s[k + 1]! - pl.s[k]!))));
    expect(decel(slow[0]!)).toBeCloseTo(decel(full[0]!), 1);
    const lower = planSpeeds(segs, car, [0.95, 0.8, 0.95], [], { gripOnly: {} }).plans;
    expect(Math.min(...lower[1]!.v)).toBeLessThan(vTurn);
    // The straight after it starts slower and accelerates as hard.
    const accel = (pl: { s: number[]; v: number[] }) => (pl.v[1]! ** 2 - pl.v[0]! ** 2) / (2 * (pl.s[1]! - pl.s[0]!));
    expect(accel(slow[2]!)).toBeGreaterThanOrEqual(accel(full[2]!) - 1e-6);
    // Absent or 1: the plan as before.
    expect(planSpeeds(segs, car, [0.95, 0.95, 0.95], [], { gripOnly: {}, corner: [1, 1, 1] }).plans[1]!.v).toEqual(full[1]!.v);
    expect(vTurn).toBeCloseTo(Math.sqrt(0.95 * G * 25), 0);
  });
});

describe('O11: the ladder keeps the push', () => {
  // (Round 17, R12b: with the yaw rate in the slide catch the user's car no longer needs O11's steps anywhere — its
  // Autocross (simple) with the SCCA course and its Balanced pass at the push — so they are shown on the kart's
  // Autocross (complex), cut to the stretches that still take them.)
  const kart = () => {
    // (Round 47, B11: on its generic tires, where these cases were found; on its own the kart grips more.)
    const d = { ...withGenericTires('kart'), tests: [] } as unknown as AppState;
    const { problem: p } = buildVehicleProblem(d);
    return { p, geoms: Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry])) };
  };
  const complex = (a: number, b: number, course: boolean): TestDesign => {
    const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (complex)'))!.make(), id: 't' } as TestDesign;
    return { ...t0, course: { ...t0.course!, on: course }, segments: t0.segments.slice(a, b) };
  };

  it('the kart on Autocross (complex), the SCCA course, its last five segments: the last turn failing at the push goes on a wider line, at the push; every way driven keeps the quicker', () => {
    const { p, geoms } = kart();
    const t = complex(15, 20, true);
    const run = (o11: boolean, compare = false) => runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), {
      onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), plan: { ...planOption(t).plan!, o11, compare },
      slideEase: false, // (Round 33, D1: the case as found — with the throttle eased as a slide starts the last turn passes at the push on its own line.)
    });
    const before = run(false), after = run(true);
    const last = (r: typeof before) => r.segments[r.segments.length - 1]!;
    expect(last(before).wider).toBeFalsy();
    expect(last(after).wider).toBe(true);
    expect(last(after).capped).toBeFalsy();
    expect(last(after).gripTarget).toBeCloseTo(0.95, 6);
    expect(last(after).severity).not.toBe('fail');
    expect(after.ended).toBeFalsy();
    // (O11 on its own, with the kart's 14° of caster since round 47: the wider line at the push on the last turn is 0.22 s
    // slower than the turn taken a little slower, 14.40 → 14.62 s: it goes wider without comparing.)
    expect(after.time! - before.time!).toBeGreaterThan(0.1);
    // Round 47, B9: every way driven — O11 off too, the wider line taken — keeps the quicker.
    const both = run(true, true);
    expect(both.time!).toBeLessThan(after.time! - 0.1);
    expect(both.time!).toBeLessThanOrEqual(before.time! + 1e-6);
  }, slow(600000));

  it('the kart on Autocross (complex), segments 10–15: its last turn slower at the push', () => {
    const { p, geoms } = kart();
    const t = complex(9, 15, false);
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
    const last = r.segments[r.segments.length - 1]!;
    expect(last.cornerSpeed!).toBeLessThan(1);
    expect(last.gripTarget).toBeCloseTo(0.95, 6);
    expect(r.ended).toBeFalsy();
  }, slow(600000));

  it('the user’s Balanced: the crest not bottoming (Bottoming slows the driver by default)', () => {
    const d = importProject(JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'))).design as unknown as AppState;
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 't' } as TestDesign;
    expect(slowsFor(t.checks, 'bottoming')).toBe(true);
    const { problem: p } = buildVehicleProblem(d);
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
    const r = runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
    // (The crest — Over the top — was bottoming, a Fail, until the driver slowed for it (O11b); since R12b 36.50 s, Warnings.)
    expect(r.segments[8]!.findings.some((f) => f.check === 'bottoming' && f.severity === 'fail')).toBe(false);
    expect(r.severity).not.toBe('fail');
    expect(r.ended).toBeFalsy();
  }, slow(600000));
});
