import { describe, expect, it } from 'vitest';
import { compareTests, designDifferences, type CompareTest } from '../src/app/compare';
import type { TestDesign } from '../src/app/tests';
import { withDesign } from '../src/app/designOverride';
import { buildVehicleProblem } from '../src/app/optimizer';
import { useApp, defaultDesign } from '../src/app/store';
import { TEST_PRESETS } from '../src/app/tests';
import { serializeProject, importProject } from '../src/app/project';

// R9 compare: both models on both sets of tests; a track both have runs once per model.
// (Round 10, L5e: any number of sets, by car id.)
const sets = (...ts: TestDesign[][]) => ts.map((tests, i) => ({ id: 'ABC'[i]!, tests }));
const from = (r: CompareTest) => r.from.join('+');
describe('compare', () => {
  const preset = (label: string, id: string) => ({ ...TEST_PRESETS.find((x) => x.label.startsWith(label))!.make(), id });

  it('pairs the tests: a track both designs have is one row (whatever its id, name or segment ids)', () => {
    const a1 = preset('Balanced', 'a1'), a2 = preset('Hills', 'a2');
    const b1 = { ...preset('Balanced', 'b1'), name: 'Balanced (old)', segments: preset('Balanced', 'x').segments.map((sg, i) => ({ ...sg, id: `other-${i}` })) };
    const b2 = preset('Oval', 'b2');
    const rows = compareTests(sets([a1, a2], [b1, b2]));
    expect(rows.map((r) => [from(r), r.tests.A?.id, r.tests.B?.id, r.test.id])).toEqual([['A+B', 'a1', 'b1', 'a1'], ['A', 'a2', undefined, 'a2'], ['B', undefined, 'b2', 'b2']]);
    expect(rows[0]!.name).toBe('Balanced / Balanced (old)');
    // A changed track is its own row; unticked tests are left out.
    const changed = { ...b1, segments: b1.segments.map((sg, i) => (i === 0 ? { ...sg, distance: { ...sg.distance, value: 99 } } : sg)) };
    expect(compareTests(sets([a1], [changed])).map(from)).toEqual(['A', 'B']);
    expect(compareTests(sets([{ ...a1, enabled: false }], [b1])).map(from)).toEqual(['B']);
  });

  it('three sets: a track all have is one row, one two have another (L5e)', () => {
    const a1 = preset('Balanced', 'a1'), a2 = preset('Hills', 'a2');
    const b1 = preset('Balanced', 'b1'), c1 = { ...preset('Balanced', 'c1'), name: 'Old balanced' }, c2 = { ...a2, id: 'c2' }, c3 = preset('Oval', 'c3');
    const rows = compareTests(sets([a1, a2], [b1], [c1, c2, c3]));
    expect(rows.map((r) => [from(r), r.test.id])).toEqual([['A+B+C', 'a1'], ['A+C', 'a2'], ['C', 'c3']]);
    expect(rows[0]!.name).toBe(`${a1.name} / Old balanced`); // (one name once)
    expect(rows[0]!.tests).toEqual({ A: a1, B: b1, C: c1 });
    // Keyed by the track, whichever car's copy is first (the runs stay with it as cars are ticked or unticked).
    const keys = Object.fromEntries(rows.map((r) => [r.test.id, r.key]));
    expect(compareTests(sets([c3, c2], [a2])).map((r) => [r.key, from(r)])).toEqual([[keys.c3, 'A'], [keys.a2, 'A+B']]);
    // A design with the same track twice: two rows.
    expect(new Set(compareTests(sets([a1, { ...a1, id: 'again' }])).map((r) => r.key)).size).toBe(2);
  });

  it('a snapshot’s own tests, read back from its file, are the same tracks', () => {
    const d = { ...defaultDesign(), tests: [preset('Balanced', 'a1'), preset('Autocross (simple)', 'a2')] };
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(d, 'x')))).design;
    expect(compareTests(sets(d.tests, back.tests)).map(from)).toEqual(['A+B', 'A+B']);
  });

  it('lists the model values that differ (not the tests, file bookkeeping or optimizer setup)', () => {
    const d = defaultDesign();
    const e = { ...d, vehicle: { ...d.vehicle, mass: { text: '380', value: 380 } }, tests: [preset('Balanced', 'z')], fileName: 'other' } as typeof d;
    const diffs = designDifferences(d, e);
    expect(diffs).toEqual([{ path: 'vehicle › mass', a: d.vehicle.mass.text, b: '380' }]);
    expect(designDifferences(d, d)).toEqual([]);
  });

  it('model B is the snapshot’s design with the app as it is otherwise', () => {
    const s = useApp.getState();
    const other = defaultDesign();
    const heavier = { ...other, vehicle: { ...other.vehicle, mass: { ...other.vehicle.mass, value: other.vehicle.mass.value + 200 } } };
    const m = withDesign(s, heavier);
    expect(m.vehicle.mass.value).toBe(other.vehicle.mass.value + 200);
    expect(m.workspace).toBe(s.workspace); // the app's own state kept
    expect(withDesign(s, heavier)).toBe(m); // the same merged state each time (stable for the selectors)
    expect(buildVehicleProblem(m).problem.mass).toBe(other.vehicle.mass.value + 200);
    expect(buildVehicleProblem(s).problem.mass).toBe(s.vehicle.mass.value);
  });
});
