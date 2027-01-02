/**
 * Round 13, O4: planned and driven on the planned line — the speed planner corners on the line's curvature at each point
 * and changes speed over its length, the steady states judge the line's cornering, the driver steers along it; tests
 * with planned speeds drive it unless kept to the road's center (format 65; the racing line option is gone).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { planSpeeds, planDuration, planAt, planCurvature, type PlanCar } from '../src/core/tests/plan';
import { plannedLine, lineAt } from '../src/core/tests/line';
import { segmentStates } from '../src/core/tests/segments';
import { runTest } from '../src/core';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { carWidthOf } from '../src/core/tests/rideWorld';
import { TEST_PRESETS, segmentSpec, newSegment, planOption, driverSpeedOf, usesLine, type TestDesign } from '../src/app/tests';
import { importProject, serializeProject, FORMAT_VERSION } from '../src/app/project';
import { slow } from './slow';

const car: PlanCar = {
  muFront: 1, muRear: 1, frontShare: 0.5, cgHeight: 300, wheelbase: 1550, brakeBias: 0.6, driveSplit: 0,
  brakesFront: true, brakesRear: true, drivenFront: false, drivenRear: true, mass: 300,
};
const mk = (path: 'straight' | 'left' | 'right', distance: number, radius: number, width: number) =>
  newSegment({ path, distance: { text: String(distance), value: distance }, radius: { text: String(radius), value: radius }, width: { text: String(width), value: width } });
// A 90° left of 20 m on an 8 m track between two straights, speeds as maximums.
const R = 20;
const test = { id: 't', segments: [mk('straight', 40, 0, 8), mk('left', (Math.PI / 2) * R, R, 8), mk('straight', 40, 0, 8)], speedMode: 'max' } as unknown as TestDesign;
const specs = test.segments.map((s) => segmentSpec(s, test)).map((s) => ({ ...s, v0: 30, v1: 30 }));

describe('the planner on the line', () => {
  const line = plannedLine(specs, { carWidth: 1.4 });
  const starts = [0, 40, 40 + (Math.PI / 2) * R];
  const lineOf = (i: number, s: number) => { const q = lineAt(line, starts[i]! + s); return { k: q.k, stretch: q.stretch }; };
  const center = planSpeeds(specs, car, [0.95, 0.95, 0.95]);
  const onLine = planSpeeds(specs, car, [0.95, 0.95, 0.95], [], { line: lineOf });
  it('corners on the line’s curvature: faster through the turn than on the road’s center, a shorter time', () => {
    const vC = Math.min(...center.plans[1]!.v), vL = Math.min(...onLine.plans[1]!.v);
    // On the center the turn's speed is √(0.95 g R) (no bank); the line's radius is larger.
    expect(vC).toBeCloseTo(Math.sqrt(0.95 * 9.80665 * R), 1);
    expect(vL).toBeGreaterThan(vC * 1.05);
    expect(onLine.time).toBeLessThan(center.time);
  });
  it('the plans carry the line’s curvature and its length; the time and the acceleration are over that length', () => {
    const pl = onLine.plans[1]!;
    expect(pl.k!.length).toBe(pl.s.length);
    expect(pl.l!.length).toBe(pl.s.length);
    // On the inside of the turn the line is shorter than the road.
    expect(pl.l![pl.l!.length - 1]!).toBeLessThan(pl.s[pl.s.length - 1]!);
    expect(planCurvature(pl, 15)).toBeCloseTo(lineAt(line, 40 + 15).k, 3);
    expect(planCurvature(center.plans[1]!, 15)).toBeNull();
    // The time over the line's length: the same speeds over the road's would take longer.
    expect(planDuration(pl)).toBeLessThan(planDuration({ s: pl.s, v: pl.v }));
    // The acceleration between two points: Δ(v²) / 2 Δl.
    const k = 3, dl = pl.l![k + 1]! - pl.l![k]!;
    const a = planAt(pl, (pl.s[k]! + pl.s[k + 1]!) / 2).a;
    expect(a).toBeCloseTo((pl.v[k + 1]! ** 2 - pl.v[k]! ** 2) / (2 * dl), 9);
  });
  it('the steady states judge the line’s cornering, not the segment’s radius', () => {
    const sg = { ...specs[1]!, plan: onLine.plans[1]! };
    const states = segmentStates(sg, 1, 1);
    const most = Math.max(...states.map((st) => Math.abs(st.ay)));
    const planned = Math.max(...onLine.plans[1]!.v.map((v, i) => (v * v * Math.abs(onLine.plans[1]!.k![i]!)) / 9.80665));
    expect(most).toBeCloseTo(planned, 2);
    // At the road's radius the same speeds would ask more than the 0.95 g planned.
    expect(Math.max(...onLine.plans[1]!.v) ** 2 / (9.80665 * R)).toBeGreaterThan(0.95);
  });
});

describe('the run on the line', () => {
  const d = { ...defaultDesign(), tests: [] } as unknown as AppState;
  const { problem: p } = buildVehicleProblem(d);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
  const run = (t: TestDesign) => runTest(p, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });
  it('the default car on Autocross (simple) with the SCCA course: on the line it is quicker, and drives across the track', () => {
    const t0 = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (simple)'))!.make(), id: 'a' } as TestDesign;
    const t = { ...t0, course: { ...t0.course!, on: true } };
    const lined = run(t), centered = run({ ...t, centerLine: true });
    expect(lined.ended).toBeFalsy();
    expect(centered.ended).toBeFalsy();
    expect(lined.time!).toBeLessThan(centered.time!); // (0.2 s quicker before O7 eased both where they lost time as driven)
    // The line keeps the car's edges 0.45 m or 35 % of the room inside the track's (O8b; O4: the middle 35 %).
    const room = (4.6 - carWidthOf(p)!) / 2, half = room - Math.max(0.45, 0.35 * room);
    const mean = (r: typeof lined) => { const fs = r.ride!.frames; return fs.reduce((a, f) => a + Math.abs(f.handling?.pathError ?? 0), 0) / fs.length; };
    // On average across the track: 0.09 m off the center driving the center, 0.33 m on the line (half its room, ≈ 0.55 m).
    // (O6, O7: the center 0.11 m, the line 0.32 m.)
    expect(mean(lined)).toBeGreaterThan(2.5 * mean(centered));
    expect(mean(lined)).toBeGreaterThan(0.4 * half);
  }, slow(120000));
  it('a straight line (the drag strip, no width): the same time on the line as on the center', () => {
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Drag'))!.make(), id: 'd' } as TestDesign;
    const lined = run(t), centered = run({ ...t, centerLine: true });
    expect(lined.time!).toBeCloseTo(centered.time!, 1);
  }, slow(120000));
});

describe('the test option (format 65)', () => {
  it('planned speeds drive the line unless kept to the center; set speeds keep to the center', () => {
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Balanced'))!.make(), id: 'b' } as TestDesign;
    expect(usesLine(t)).toBe(true);
    expect(planOption(t).plan?.line).toBe(true);
    expect(usesLine({ ...t, centerLine: true })).toBe(false);
    expect(planOption({ ...t, centerLine: true }).plan?.line).toBeUndefined();
    expect(usesLine({ ...t, speedMode: 'hold' })).toBe(false);
  });
  it('kept to the center is saved; an older file’s racing line tick is dropped (the line replaces it)', () => {
    const f = JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'));
    f.tests[0].racingLine = true;
    const d = importProject(f).design;
    expect('racingLine' in d.tests[0]!).toBe(false);
    expect(d.tests[0]!.centerLine).toBeUndefined();
    const kept = { ...d, tests: [{ ...d.tests[0]!, centerLine: true }] };
    const back = JSON.parse(JSON.stringify(serializeProject(kept as never, 'x')));
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(65);
    expect(back.formatVersion).toBe(FORMAT_VERSION);
    expect(importProject(back).design.tests[0]!.centerLine).toBe(true);
  });
  it('round 47, B9: every way is driven unless the test says one way; the choice is saved', () => {
    const f = JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'));
    const d = importProject(f).design;
    expect(d.tests[0]!.oneWay).toBeUndefined();
    expect(planOption({ ...d.tests[0]!, speedMode: 'grip' }).plan?.compare).toBe(true);
    expect(planOption({ ...d.tests[0]!, speedMode: 'grip', oneWay: true }).plan?.compare).toBeUndefined();
    const one = { ...d, tests: [{ ...d.tests[0]!, oneWay: true }] };
    expect(importProject(JSON.parse(JSON.stringify(serializeProject(one as never, 'x')))).design.tests[0]!.oneWay).toBe(true);
    expect(importProject(JSON.parse(JSON.stringify(serializeProject(d as never, 'x')))).design.tests[0]!.oneWay).toBeUndefined();
  });
});
