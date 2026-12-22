// Round 21: drifts can be turned off for a test (Allow drifts) or a segment (no drift in this segment).
import { describe, expect, it } from 'vitest';
import { runTest, DEFAULT_STYLE_VALUES } from '../src/core';
import type { VehicleProblem } from '../src/core/optimize/vehicle';
import { defaultDesign, type AppState } from '../src/app/store';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem } from '../src/app/optimizer';
import { FORMAT_VERSION, serializeProject, importProject } from '../src/app/project';
import { TEST_PRESETS, segmentSpec, planOption, driverSpeedOf, newSegment, styleOf, styleAsked, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
const v = (x: number) => ({ text: String(x), value: x });
const MPH = 0.44704;
const driftTest = (extra: Partial<TestDesign> = {}, noDrift = false): TestDesign => ({
  ...TEST_PRESETS[0]!.make(), id: 'd', style: 'drift', styleValues: { ...DEFAULT_STYLE_VALUES, driftAngle: 15 },
  segments: [newSegment({ name: 'Turn', path: 'left', radius: v(15), distance: v(50), speedStart: v(20 * MPH), speedEnd: v(20 * MPH), ...(noDrift ? { noDrift: true } : {}) })],
  ...extra,
});
const runIt = (p: VehicleProblem, t: TestDesign) =>
  runTest(p, geoms(p) as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t) });

describe('turning drifts off', () => {
  it('the test tick and the segment tick take the Drift style off (Auto by the pass rules too); other styles stay', () => {
    const t = driftTest(), s = t.segments[0]!;
    expect(styleOf(t, s)).toBe('drift');
    expect(styleOf({ ...t, noDrifts: true }, s)).toBeUndefined();
    expect(styleAsked({ ...t, noDrifts: true }, s)).toBe('drift');
    expect(styleOf(t, { ...s, noDrift: true })).toBeUndefined();
    // Auto, by the Drift pass rules.
    const auto = { ...t, style: undefined, profile: 'drift' };
    expect(styleOf(auto, s)).toBe('drift');
    expect(styleOf({ ...auto, noDrifts: true }, s)).toBeUndefined();
    // Rally and drag aren't drifts.
    expect(styleOf({ ...t, style: 'rally', noDrifts: true }, { ...s, noDrift: true })).toBe('rally');
    // The core's segment: no style, so no drift plan or entry.
    expect(segmentSpec(s, { ...t, noDrifts: true }).style).toBeUndefined();
    expect(segmentSpec({ ...s, noDrift: true }, t).style).toBeUndefined();
    expect(segmentSpec(s, t).style).toBe('drift');
  });

  it('saves and reads both ticks (format 76); older files allow drifts', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(76);
    const d = defaultDesign();
    const trip = (x: unknown) => importProject(JSON.parse(JSON.stringify(serializeProject(x as never, 'S')))).design;
    const t = driftTest({ noDrifts: true }, true);
    const back = trip({ ...d, tests: [t] }).tests[0]!;
    expect(back.noDrifts).toBe(true);
    expect(back.segments[0]!.noDrift).toBe(true);
    const plain = trip({ ...d, tests: [driftTest()] }).tests[0]!;
    expect(plain.noDrifts).toBeUndefined();
    expect(plain.segments[0]!.noDrift).toBeUndefined();
  });

  it('a drift turn with its drift off is driven by grip: no handbrake, no drift held', () => {
    const p = buildVehicleProblem(carProfileDesign('formula') as unknown as AppState).problem;
    for (const t of [driftTest({ noDrifts: true }), driftTest({}, true)]) {
      const r = runIt(p, t);
      const s = r.segments[0]!;
      expect(s.drift).toBeUndefined();
      expect(s.technique ?? '').not.toMatch(/handbrake|held a drift|clutch kick/);
    }
  }, slow(300000));
});
