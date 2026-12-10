import { describe, expect, it } from 'vitest';
import { addedTests, importTests, serializeTests } from '../src/app/project';
import { TEST_PRESETS } from '../src/app/tests';

// Round 6 (user): importing tests can add them after the current ones instead of replacing them.
describe('importing tests to add to the current ones', () => {
  it('keeps the incoming order; a name already used (or used twice in the file) gets a number', () => {
    const cur = [{ name: 'Drop Test' }, { name: 'Autocross' }];
    const out = addedTests(cur, [{ name: 'Drop Test', k: 1 }, { name: 'Hills', k: 2 }, { name: 'Hills', k: 3 }, { name: 'Drop Test', k: 4 }]);
    expect(out.map((t) => t.name)).toEqual(['Drop Test (2)', 'Hills', 'Hills (2)', 'Drop Test (3)']);
    expect(out.map((t) => t.k)).toEqual([1, 2, 3, 4]);
    // Nothing to add to: names kept.
    expect(addedTests([], [{ name: 'A' }]).map((t) => t.name)).toEqual(['A']);
  });
  it('a tests file read back adds as tests', () => {
    const t = { ...TEST_PRESETS[0]!.make(), id: 't1' };
    const file = JSON.parse(JSON.stringify(serializeTests({ tests: [t] }, 'x')));
    const r = importTests(file);
    const added = addedTests([{ name: t.name }], r.tests);
    expect(added).toHaveLength(1);
    expect(added[0]!.name).toBe(`${t.name} (2)`);
    expect(added[0]!.segments.length).toBe(t.segments.length);
  });
});
