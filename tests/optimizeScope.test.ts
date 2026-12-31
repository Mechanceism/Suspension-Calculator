import { describe, it, expect } from 'vitest';
import { pickedTests, scopeLine, testsInScope, useLoop } from '../src/app/testOptimize';
import { statesForTests, testsOfSource, testsSource, TEST_PRESETS } from '../src/app/tests';
import { runForUser, useRun } from '../src/app/panels/TestsPanels';
import { useOptimizeMenu } from '../src/app/optimizeMenuStore';
import { useApp } from '../src/app/store';

const T = [{ id: 'a' }, { id: 'b', enabled: false }, { id: 'c' }];
describe('round 39: the tests ticked to optimize on', () => {
  it('are the enabled ones until any is ticked', () => {
    expect(useLoop.getState().picked).toBeNull();
    expect(pickedTests(T, null).map((t) => t.id)).toEqual(['a', 'c']);
  });
  it('hold as ticked, in the list’s order, skipped or not', () => {
    expect(pickedTests(T, ['c', 'b']).map((t) => t.id)).toEqual(['b', 'c']);
    expect(pickedTests(T, [])).toEqual([]);
    // Deleted since: back to the enabled ones.
    expect(pickedTests(T, ['gone']).map((t) => t.id)).toEqual(['a', 'c']);
  });
  it("the log's first line names what is scored", () => {
    expect(scopeLine([{ name: 'Skidpad' }, { name: 'Lap' }])).toBe('Scoring: 2 tests (Skidpad, Lap)');
    expect(scopeLine([{ name: 'Lap' }])).toBe('Scoring: Lap');
  });
  it('give the same load cases as every enabled test when they are the same tests', () => {
    const tests = TEST_PRESETS.slice(0, 3).map((p, i) => ({ ...p.make(), id: `t${i}`, enabled: i !== 1 }));
    const ids = tests.filter((t) => t.enabled).map((t) => t.id);
    expect(statesForTests(tests, testsSource(ids))).toEqual(statesForTests(tests, 'all'));
    expect(testsOfSource(tests, testsSource([tests[1]!.id]))).toEqual([tests[1]]);
    useApp.setState({ tests });
    expect(testsInScope(ids, null).map((t) => t.id)).toEqual(ids);
  });
  it('become those the user runs, and the Optimize tab opens on them', () => {
    const tests = useApp.getState().tests;
    useOptimizeMenu.setState({ tab: 'vehicle' });
    // (Nothing driven: no workers here.)
    void runForUser(tests.slice(0, 2)).catch(() => {});
    useRun.getState().cancel?.();
    expect(useLoop.getState().picked).toEqual(tests.slice(0, 2).map((t) => t.id));
    expect(useOptimizeMenu.getState().tab).toBe('tests');
  });
});
