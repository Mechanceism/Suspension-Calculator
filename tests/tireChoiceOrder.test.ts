// Round 19: the same input gives the same result. The tire choice scored each candidate as its runs finished, with each
// test's reference time from the first to finish — so the ranking could change with the workers and the timing. Now the
// scores are worked out after, in the list's order (the tire now first).
import { describe, expect, it, vi } from 'vitest';
import type { TestRun } from '../src/core/tests/run';
import type { VehicleProblem } from '../src/core/optimize/vehicle';

const order = { reverse: false };
vi.mock('../src/app/optimizer', async (orig) => {
  const m = await orig<typeof import('../src/app/optimizer')>();
  return {
    ...m,
    // Each candidate's time from its design (any fixed function of it); the later in the list, the sooner it finishes
    // (or the other way round).
    runTestJob: (p: VehicleProblem) => {
      const time = 10 + (JSON.stringify(p.designs).length % 997) / 100;
      const delay = order.reverse ? Math.round(200 - time * 10) : Math.round(time * 10 - 90);
      return {
        cancel() {},
        done: new Promise<TestRun>((res) => setTimeout(() => res({
          severity: 'pass', passed: true, states: [], time, distance: 100,
          segments: [{ index: 0, severity: 'pass', passed: true, maxUtilization: 0.9, impossible: false, steer: null, findings: [] }],
        } as TestRun), Math.max(0, delay))),
      };
    },
  };
});

describe('round 19: the tire choice ranks the same however its runs finish', () => {
  it('the same scores with the runs finishing in either order, and with one worker or eight', async () => {
    const { useApp, defaultDesign } = await import('../src/app/store');
    const { rankTires, useTireChoice } = await import('../src/app/tireChoice');
    const { setPoolSize, POOL_SIZE } = await import('../src/app/workerPool');
    const { withUseCase } = await import('../src/app/useCases');
    const d0 = defaultDesign();
    useApp.getState().applyDesign({ ...d0, ...withUseCase(d0, 'track') } as never, 'Tires', null);
    const tests = useApp.getState().tests.filter((t) => t.name === 'Autocross (simple)');
    expect(tests).toHaveLength(1);
    // (The car's wheels are 13".)
    const sizes = ['175/70R13', '185/60R13', '195/55R13', '205/50R13'];
    const scores = async (workers: number, reverse: boolean) => {
      setPoolSize(workers);
      order.reverse = reverse;
      await rankTires(tests, sizes);
      return Object.fromEntries(useTireChoice.getState().results.filter((r) => r.score !== undefined).map((r) => [r.text, r.score]));
    };
    const was = POOL_SIZE;
    try {
      const a = await scores(8, false);
      expect(Object.keys(a).length).toBeGreaterThanOrEqual(3);
      expect(await scores(8, true)).toEqual(a);
      expect(await scores(1, false)).toEqual(a);
    } finally { setPoolSize(was); }
  });
});
