import { describe, expect, it, vi } from 'vitest';
import type { TestRun } from '../src/core/tests/run';

// Round 5 (user): the Compare tab is now Results — the current design's vehicles, tests and setup character on
// their own; a snapshot is optional. Run without one, only the current design is driven, on its own tests.
const ran: string[] = [];
vi.mock('../src/app/optimizer', async (orig) => {
  const m = await orig<typeof import('../src/app/optimizer')>();
  return {
    ...m,
    runTestJob: (_p: unknown, segments: { name?: string }[]) => ({
      cancel() {},
      done: Promise.resolve().then((): TestRun => {
        ran.push(segments[0]?.name ?? '?');
        return { severity: 'pass', passed: true, states: [], time: 10, distance: 100, segments: [] };
      }),
    }),
  };
});

import { useSnapshots, comparedCars, compareWithProfile, compareWithBase, setShown, CURRENT, DEFAULT_CAR_ID } from '../src/app/snapshots';

describe('Results without a snapshot', () => {
  it('runs the current design alone on its enabled tests; nothing for a snapshot', async () => {
    const { useApp, defaultDesign } = await import('../src/app/store');
    const { TEST_PRESETS } = await import('../src/app/tests');
    const { runCompare, useCompare, runKey } = await import('../src/app/compare');
    const { currentResult } = await import('../src/app/panels/TestsPanels');
    const d = defaultDesign();
    const tests = TEST_PRESETS.slice(0, 2).map((t, i) => ({ ...t.make(), id: `t${i}` }));
    useApp.getState().applyDesign({ ...d, tests } as never, null, null);
    expect(currentResult('t0')).toBeNull(); // never run in the Tests tab
    useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true });
    await runCompare(comparedCars());
    const c = useCompare.getState();
    expect(c.carsKey).toBe(CURRENT);
    expect(c.rows.map((r) => r.from)).toEqual([[CURRENT], [CURRENT]]);
    expect(c.total).toBe(2);
    expect(ran.length).toBe(2);
    for (const row of c.rows) {
      expect(c.runs[runKey(row, CURRENT)]?.time).toBe(10);
    }
    expect(Object.keys(c.runs)).toHaveLength(2);
  });

  // Round 10, L5e: cars compared without the current design — every ticked car on all their tests.
  it('runs the cars ticked, the current design unticked: each on every test any of them has', async () => {
    const { useApp } = await import('../src/app/store');
    const { runCompare, useCompare, runKey } = await import('../src/app/compare');
    ran.length = 0;
    useSnapshots.setState({ list: [], shown: [], currentOn: true, currentListed: true });
    const p1 = compareWithProfile(DEFAULT_CAR_ID)!, base = compareWithBase()!;
    setShown(CURRENT, false);
    const cars = comparedCars();
    expect(cars.map((x) => x.id)).toEqual([p1.id, base.id]);
    await runCompare(cars);
    const c = useCompare.getState();
    expect(c.carsKey).toBe(`${p1.id}|${base.id}`);
    // (The profile runs on the current tests; the base has its own — the same tracks here.)
    expect(c.rows).toHaveLength(useApp.getState().tests.length);
    expect(ran.length).toBe(2 * c.rows.length);
    for (const row of c.rows) for (const car of cars) expect(c.runs[runKey(row, car.id)]?.time).toBe(10);
    // (The current design, unticked, isn't driven; its runs from before are kept — round 15, Q7.)
    expect(c.total).toBe(2 * c.rows.length);
  });
});
