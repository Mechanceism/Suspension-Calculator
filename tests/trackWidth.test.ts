/**
 * Round 13, O1: the track's width — the test's course type (when on) over each segment's own width, else none
 * (the Off the line lane counts); the kinds of course with their real-world widths; saved with the test (format 64).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'fs';
import { trackWidths, courseSets, COURSE_KINDS, COURSE_KIND_IDS } from '../src/core/tests/track';
import { TEST_PRESETS, segmentSpec, testTrackWidths, newSegment, type TestDesign } from '../src/app/tests';
import { importProject, serializeProject, FORMAT_VERSION } from '../src/app/project';

const S = { path: 'straight' as const }, L = { path: 'left' as const };
const field = (value: number) => ({ text: String(value), value });

describe('the track width that counts', () => {
  it('none set: no width (the Off the line lane)', () => {
    expect(trackWidths([S, L])).toEqual([undefined, undefined]);
    expect(trackWidths([{ ...S, width: 0 }, { ...L, width: NaN }])).toEqual([undefined, undefined]);
  });
  it("each segment's own width", () => {
    expect(trackWidths([{ ...S, width: 6 }, L])).toEqual([6, undefined]);
  });
  it('a custom course type overrides every segment; off or blank it does not', () => {
    const segs = [{ ...S, width: 6 }, L];
    expect(trackWidths(segs, { on: true, kind: 'custom', width: 5 })).toEqual([5, 5]);
    expect(trackWidths(segs, { on: false, kind: 'custom', width: 5 })).toEqual([6, undefined]);
    expect(trackWidths(segs, { on: true, kind: 'custom', width: NaN })).toEqual([6, undefined]);
    expect(courseSets({ on: true, kind: 'custom', width: NaN })).toBe(false);
    expect(courseSets({ on: true, kind: 'sccaAutocross', width: NaN })).toBe(true);
  });
  it('a kind of course: its width, its wider start (the straights from the start) and wider corners', () => {
    expect(trackWidths([S, L, S], { on: true, kind: 'sccaAutocross', width: NaN })).toEqual([4.6, 4.6, 4.6]);
    // A road circuit's grid: the straights before the first turn; later straights are the circuit's width.
    expect(trackWidths([S, S, L, S], { on: true, kind: 'roadCircuit', width: NaN })).toEqual([15, 15, 12, 12]);
    expect(trackWidths([L, S], { on: true, kind: 'kartLow', width: NaN })).toEqual([6, 6]);
    // Trails widen at the corners.
    expect(trackWidths([S, L, S], { on: true, kind: 'utvTrail', width: NaN })).toEqual([3.7, 4.3, 3.7]);
  });
  it('every kind has a width, a label and its source', () => {
    for (const k of COURSE_KIND_IDS) {
      const c = COURSE_KINDS[k];
      expect(c.width).toBeGreaterThan(2);
      expect(c.label.length).toBeGreaterThan(3);
      expect(c.source.length).toBeGreaterThan(20);
    }
    // The UTV profile (1.81 m wide over its tires) fits a UTV trail.
    expect(COURSE_KINDS.utvTrail.width).toBeGreaterThan(1.81);
  });
});

describe('tests carry the width', () => {
  const test = (over: Partial<TestDesign> = {}): TestDesign => {
    const a = { ...newSegment(), path: 'straight' as const, width: field(7) };
    const b = { ...newSegment(), path: 'left' as const };
    return { ...TEST_PRESETS.find((p) => p.label === 'Empty test')!.make(), id: 't', segments: [a, b], ...over };
  };
  it("the segment's core spec has the width that counts", () => {
    const t = test();
    expect(segmentSpec(t.segments[0]!, t).trackWidth).toBe(7);
    expect(segmentSpec(t.segments[1]!, t).trackWidth).toBeUndefined();
    const c = test({ course: { on: true, kind: 'fsaeAutocross', width: { text: '', value: NaN } } });
    expect(testTrackWidths(c)).toEqual([3.5, 3.5]);
    expect(segmentSpec(c.segments[1]!, c).trackWidth).toBe(3.5);
  });
  it('the presets carry their kind of course, off: nothing changes until it is ticked', () => {
    const kinds = Object.fromEntries(TEST_PRESETS.map((p) => { const t = p.make(); return [t.name, t.course]; }));
    expect(kinds['Autocross (complex)']).toMatchObject({ on: false, kind: 'sccaAutocross' });
    expect(kinds['Drag strip']).toMatchObject({ on: false, kind: 'dragLane' });
    expect(kinds['Oval: banked turns']).toMatchObject({ on: false, kind: 'shortOval' });
    expect(kinds['Rally stage']).toBeUndefined();
    for (const p of TEST_PRESETS) {
      const t = { ...p.make(), id: 'x' };
      for (const s of t.segments) expect(segmentSpec(s, t).trackWidth).toBeUndefined();
    }
  });
  it('the course type is saved with the test (format 64); older files have none', () => {
    const f = JSON.parse(readFileSync(new URL('./fixtures/hairpinSpin.susp.json', import.meta.url), 'utf8'));
    expect(f.formatVersion).toBeLessThan(64);
    const d0 = importProject(f).design;
    expect(d0.tests[0]!.course).toBeUndefined();
    const d = { ...d0, tests: d0.tests.map((t) => ({ ...t, course: { on: true, kind: 'custom' as const, width: field(5.5) } })) };
    const back = JSON.parse(JSON.stringify(serializeProject(d, 'x')));
    expect(back.formatVersion).toBe(FORMAT_VERSION);
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(64);
    const again = importProject(back).design.tests[0]!;
    expect(again.course).toEqual({ on: true, kind: 'custom', width: field(5.5) });
    expect(testTrackWidths(again).every((w) => w === 5.5)).toBe(true);
    // A blank custom width and an unknown kind.
    back.tests[0].course = { on: true, kind: 'custom', width: { text: '', value: null } };
    expect(importProject(back).design.tests[0]!.course).toMatchObject({ on: true, kind: 'custom' });
    expect(Number.isNaN(importProject(back).design.tests[0]!.course!.width.value)).toBe(true);
    back.tests[0].course = { on: true, kind: 'moon base', width: field(3) };
    expect(importProject(back).design.tests[0]!.course).toBeUndefined();
  });
});
