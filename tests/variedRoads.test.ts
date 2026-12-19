// Round 18, S6 (user): "slight randomness to the tests might be beneficial if enabled. Ex: small bumps move around from
// whole iteration or so" — "Start with the road only". Between optimize rounds, never within one.
import { describe, expect, it } from 'vitest';
import { variedTest, newSegment, newFeature, VARY_SHIFT_MAX, VARY_SHIFT_SHARE, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { serializeProject, importProject } from '../src/app/project';

function roadTest(on = true): TestDesign {
  const base = TEST_PRESETS[0]!.make();
  const sg = newSegment();
  sg.distance = { text: '60', value: 60 };
  sg.rough = { ...sg.rough, on: true, seed: 1234 };
  sg.features = [newFeature('bump', 10), newFeature('pothole', 59.5)];
  const short = newSegment();
  short.distance = { text: '8', value: 8 };
  short.features = [newFeature('bump', 3)];
  return { ...base, id: 'vt', segments: [sg, short], vary: { on, seed: 77 } };
}

describe('varied roads (S6)', () => {
  it('road 0, or the option off: the road as designed', () => {
    const t = roadTest();
    expect(variedTest(t, 77, 0)).toBe(t);
    const off = roadTest(false);
    expect(variedTest(off, 77, 3)).toBe(off);
  });

  it('a varied road: rough patches reseeded, placed bumps moved a little, on their segment; repeatable', () => {
    const t = roadTest();
    const r1 = variedTest(t, 77, 1), r2 = variedTest(t, 77, 2);
    expect(r1.segments[0]!.rough.seed).not.toBe(1234);
    expect(r1.segments[0]!.rough.seed).not.toBe(r2.segments[0]!.rough.seed);
    expect(r1.segments[1]!.rough).toEqual(t.segments[1]!.rough); // (off: left alone)
    // The same seed and road: the same road.
    expect(variedTest(t, 77, 1)).toEqual(r1);
    expect(variedTest(t, 78, 1)).not.toEqual(r1);
    // Moves: at most min(2 m, a tenth of the segment), and the bump stays on its segment.
    const moves: number[] = [];
    for (let k = 1; k <= 40; k++) {
      const r = variedTest(t, 77, k);
      t.segments.forEach((sg, i) => sg.features.forEach((ft, j) => {
        const at = r.segments[i]!.features[j]!.at.value;
        const limit = Math.min(VARY_SHIFT_MAX, VARY_SHIFT_SHARE * sg.distance.value);
        expect(Math.abs(at - ft.at.value)).toBeLessThanOrEqual(limit + 0.006);
        expect(at).toBeGreaterThanOrEqual(0);
        expect(at + ft.length.value).toBeLessThanOrEqual(sg.distance.value + 1e-9);
        expect(r.segments[i]!.features[j]!.at.text).toBe(String(at));
        if (i === 0 && j === 0) moves.push(at - ft.at.value);
      }));
    }
    // Both ways, most of the range used.
    expect(Math.min(...moves)).toBeLessThan(-1);
    expect(Math.max(...moves)).toBeGreaterThan(1);
    // The other settings unchanged.
    expect(r1.segments[0]!.features[0]!.height).toEqual(t.segments[0]!.features[0]!.height);
    expect(r1.name).toBe(t.name);
  });

  it('saved with the test and read back (absent in older files: off)', () => {
    useApp.getState().applyDesign(defaultDesign(), 'Mine', null);
    const t = roadTest();
    useApp.setState({ tests: [t, { ...roadTest(), id: 'other', vary: { on: true } }, { ...roadTest(), id: 'none', vary: undefined }] });
    const file = JSON.parse(JSON.stringify(serializeProject(pickDesign(useApp.getState()), 'P', { tests: true })));
    const r = importProject(file);
    expect(r.design.tests[0]!.vary).toEqual({ on: true, seed: 77 });
    expect(r.design.tests[1]!.vary).toEqual({ on: true });
    expect(r.design.tests[2]!.vary).toBeUndefined();
  });
});
