// Round 23, step 3 (the user: "a saftey margin … one for each part and an overall"): each part's worst load through a
// test, judged against its own strength and safety factor (*Part under its safety factor*).
import { describe, expect, it } from 'vitest';
import { DoubleWishbone, runTest } from '../src/core';
import { vec3 } from '../src/core/math/vec3';
import { SAMPLE_LAYOUTS, SAMPLE_MULTILINK } from '../src/examples/sampleLayouts';
import { partUseTracker, ownStrength, loadText } from '../src/core/tests/partUse';
import { DEFAULT_STRENGTH, strengthRoot, type PartLoad } from '../src/core/suspension/strength';
import { defaultDesign, type AppState } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { assembleVehicle } from '../src/core/optimize/vehicle';
import { CORNER_IDS } from '../src/core/vehicle/vehicle';
import { weakestParts, worstOver, marginText } from '../src/app/panels/PartMargins';
import { slow } from './slow';

const numbers = (l: PartLoad) => Object.entries(l).filter(([, v]) => typeof v === 'number') as [string, number][];

describe('the load basis (any tire force from three solved unit forces)', () => {
  for (const [name, g] of [['double wishbone C', SAMPLE_LAYOUTS.find((l) => l.id === 'C')!.geometry], ['multilink', SAMPLE_MULTILINK]] as const) {
    it(`${name}: the same part loads as solving that force, in bump and droop`, () => {
      const c = new DoubleWishbone(g);
      for (const travel of [-30, 0, 40]) {
        const st = c.solve({ travel });
        const F = vec3(-1830, 2470, 4120);
        const direct = c.partLoads(st, [F])![0]!;
        const viaBasis = c.partLoadBasis(st)!(F);
        expect(viaBasis.map((l) => l.part)).toEqual(direct.map((l) => l.part));
        direct.forEach((l, i) => {
          for (const [k, v] of numbers(l)) expect((viaBasis[i] as unknown as Record<string, number>)[k]).toBeCloseTo(v, 3);
        });
      }
    });
  }
});

describe('the tracker', () => {
  const d0 = defaultDesign() as unknown as AppState;
  const { problem: p } = buildVehicleProblem(d0);
  const asm = assembleVehicle(p, Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry])) as never)!;
  const staticLoad = Object.fromEntries(CORNER_IDS.map((id) => [id, 3000])) as Record<(typeof CORNER_IDS)[number], number>;
  const tracker = () => partUseTracker(p, asm, staticLoad, 4.5, (_id, c) => c.loadRatings());

  it('keeps each part’s worst moment, its segment’s own too, and carries a checkpoint’s worst', () => {
    const u = tracker();
    u.startSegment();
    u.step(0, { fx: 0, fy: 800, load: 3000, travel: 0, rack: 0 }, 0, 0);
    u.step(0, { fx: -2000, fy: 4000, load: 6000, travel: 20, rack: 5 }, 0.1, 0);
    u.step(0, { fx: 0, fy: 500, load: 3000, travel: 0, rack: 0 }, 0.2, 0);
    const fl = u.run.FL!;
    expect(Object.keys(fl).length).toBeGreaterThan(5);
    // The hard moment (0.1 s) is every loaded part's worst.
    for (const w of Object.values(fl)) expect(w.t).toBe(0.1);
    expect(u.segment().FL).toEqual(fl);
    u.startSegment();
    expect(u.segment()).toEqual({});
    // A re-drive from a checkpoint starts from the worst before it.
    const saved = u.save();
    const v = tracker();
    v.restore(JSON.parse(JSON.stringify(saved)));
    v.startSegment();
    v.step(0, { fx: 0, fy: 500, load: 3000, travel: 0, rack: 0 }, 5, 1);
    for (const [part, w] of Object.entries(saved.run.FL!)) expect(v.run.FL![part]!.use).toBeGreaterThanOrEqual(w.use);
    // When each corner was last looked at comes back too (a resumed drive looks at the same moments).
    expect(v.save().gate[1]).toEqual(saved.gate[1]);
    expect(v.save().gate[0]![0]).toBe(5);
  });

  it('a part of its own: a strength or a factor; the estimate alone is not', () => {
    expect(ownStrength(undefined)).toBe(false);
    expect(ownStrength({ source: 'estimate' })).toBe(false);
    expect(ownStrength({ source: 'estimate', factor: 2 })).toBe(true);
    expect(ownStrength({ source: 'entered', tension: 1000 })).toBe(true);
  });

  it('loads in words', () => {
    expect(loadText({ part: 'x', kind: 'link', axial: -12400, length: 300 })).toBe('pushed 12.4 kN');
    expect(loadText({ part: 'x', kind: 'joint', radial: 8100, axial: 600 } as PartLoad)).toBe('8.10 kN across, 0.60 kN along');
    expect(marginText(0.5)).toBe('2.00×');
  });
});

// (One drive each: the default car as it is, then with one part's own tiny strength and another's own factor.)
const runWith = (s: AppState) => {
  const { problem: p } = buildVehicleProblem(s);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry]));
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (simple)'))!.make(), id: 't' } as TestDesign;
  return runTest(p, geoms as never, t.segments.map((g) => segmentSpec(g, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false) });
};

describe('round 23, step 3: the default car on Autocross (simple)', () => {
  it('records every corner’s parts; on the estimate nothing is judged; a part of its own is, and Part overloaded leaves it', () => {
    const d0 = defaultDesign() as unknown as AppState;
    const r = runWith(d0);
    const use = r.ride?.metrics?.partUse;
    expect(use).toBeDefined();
    for (const id of CORNER_IDS) expect(Object.keys(use![id] ?? {}).length).toBeGreaterThan(5);
    const all = r.segments.flatMap((x) => x.findings);
    expect(all.filter((f) => f.check === 'partMargin')).toEqual([]);
    const weak = weakestParts(r);
    expect(weak[0]!.w.use).toBeGreaterThan(0.1);
    expect(weak[0]!.w.use).toBeLessThan(1);
    expect(worstOver([{ name: 'a', run: r }]).size).toBe(weak.length);

    // FL's worst part gets a strength of 1 N (it would have broken), and its second a factor it can't meet.
    const fl = weakestParts(r).filter((x) => x.id === 'FL');
    const [broke, short] = [fl[0]!, fl[1]!];
    const factor = 1.25 / short.w.use;
    const root = strengthRoot('FL', DEFAULT_STRENGTH.links);
    const s = { ...d0, strength: { ...DEFAULT_STRENGTH, parts: { [root]: { [broke.part]: { source: 'entered', tension: 1, compression: 1 }, [short.part]: { source: 'estimate', factor } } } } } as AppState;
    const r2 = runWith(s);
    const found = r2.segments.flatMap((x) => x.findings).filter((f) => f.check === 'partMargin');
    expect(found.length).toBeGreaterThan(0);
    expect(found.every((f) => f.severity === 'fail')).toBe(true);
    expect(found.some((f) => f.corners?.includes('FL'))).toBe(true);
    const text = found.map((f) => f.text).join(' | ');
    expect(text).toContain(`${broke.part} would have broken`);
    expect(text).toContain(`${short.part} at`);
    expect(text).toContain(`(needs ${+factor.toFixed(2)}×)`);
    // FR shares FL's strengths (linked): it is judged too, and the rear isn't.
    expect(found.some((f) => f.corners?.includes('FR'))).toBe(true);
    expect(found.some((f) => f.corners?.includes('RL') || f.corners?.includes('RR'))).toBe(false);
    // Tracking only: the drive itself is the same.
    expect(r2.time).toBe(r.time);
    // Part overloaded no longer names the part with its own strength.
    for (const f of r2.segments.flatMap((x) => x.findings).filter((x) => x.check === 'partOverload' && x.corners?.includes('FL'))) {
      expect(f.text).not.toContain(broke.part);
    }
  }, slow(360000));
});
