/**
 * Round 22 (the user: running *Autocross (complex)* "looks like it finishes and then starts over"): O5's check — the
 * line picked by planned time driving more than 4 % over its plan gets the test driven again on the least curvature —
 * split so the page drives the two lines at once. The parts give runTest's run exactly; the page's job (two workers,
 * here a stand-in that runs the real worker code) too, saying what it does; the second line started only once the
 * first falls behind its plan, and dropped when not needed after all.
 */
import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import { runTest, runChosenLine, runSmoothestLine, keepBetterLine, type TestRun } from '../src/core/tests/run';
import { defaultDesign, type AppState } from '../src/app/store';
import { carProfileDesign } from '../src/app/carProfiles';
import { buildVehicleProblem, runTestJob, lineSlowText, freeTestWorkers } from '../src/app/optimizer';
import { POOL_SIZE, setPoolSize } from '../src/app/workerPool';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

const setup = (car: string) => {
  const { problem: p } = buildVehicleProblem((car === 'default' ? defaultDesign() : carProfileDesign(car)) as unknown as AppState);
  const geoms = Object.fromEntries(Object.entries(p.designs).map(([k, x]) => [k, x!.geometry])) as never;
  const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Autocross (complex)'))!.make(), id: 't' } as TestDesign;
  const segments = t.segments.map((g) => segmentSpec(g, t));
  // (Round 33, D1: the cases as found, with the throttle held to the catch — eased as a slide starts, the default car's
  // smoothest line no longer goes off course and the FSAE car's no longer does either: no case left for the page's jobs. Round 34, L7: and lifting all at once, for the same reason.)
  const opts = { onFail: 'report' as const, speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false), slideEase: false, lineEase: false };
  return { p, geoms, segments, opts };
};

const EARLY = 'also driving the smoothest line alongside, in case the chosen one drives slower than planned';
const LATE = 'the chosen line is driving slower than planned: also driving the smoothest line alongside';

/** Runs `f` with the Device menu at `workers` (put back after), the stand-ins' record fresh; the stages said. */
async function withWorkers(workers: number, f: (onStage: (s: string | null) => void) => Promise<void>): Promise<(string | null)[]> {
  const was = POOL_SIZE;
  setPoolSize(workers);
  made.length = 0;
  const stages: (string | null)[] = [];
  try { await f((s) => stages.push(s)); } finally { setPoolSize(was); }
  return stages;
}

// The page's workers, stood in for: each runs the real worker code (optimizer.worker.ts) on its own `self`, one job at
// a time (so "at once" runs one after the other here), its messages back to the page; terminated, it says nothing more.
type Handler = (e: { data: unknown }) => void;
let workerCode: Handler | null = null;
const made: { kind: string; line?: string; terminated: boolean }[] = [];
class FakeWorker {
  onmessage: Handler | null = null;
  onerror: ((e: { message: string }) => void) | null = null;
  private rec = { kind: '', line: undefined as string | undefined, terminated: false };
  constructor() { made.push(this.rec); }
  postMessage(msg: { kind: string; line?: string }) {
    this.rec.kind = msg.kind; this.rec.line = msg.line;
    setTimeout(() => {
      if (this.rec.terminated) return;
      (globalThis as { self?: unknown }).self = { postMessage: (m: unknown) => { if (!this.rec.terminated) this.onmessage?.({ data: m }); } };
      workerCode!({ data: msg });
    }, 0);
  }
  terminate() { this.rec.terminated = true; }
}
let saved: { Worker?: unknown; self?: unknown };
beforeAll(async () => {
  const g = globalThis as unknown as { Worker?: unknown; self?: { onmessage?: Handler } };
  saved = { Worker: g.Worker, self: g.self };
  g.self = {};
  await import('../src/app/optimizer.worker');
  workerCode = g.self!.onmessage!;
  g.Worker = FakeWorker;
});
afterAll(() => { const g = globalThis as { Worker?: unknown; self?: unknown }; g.Worker = saved.Worker; g.self = saved.self; });

describe('round 22: the two lines at once', () => {
  it('the default car (its line falls behind early): the parts give runTest\u2019s run; the page\u2019s job too, at once or after, saying so', async () => {
    const { p, geoms, segments, opts } = setup('default');
    const ref = runTest(p, geoms, segments, opts);
    expect(ref.lineCheck).toBeDefined();
    expect(ref.lineCheck!.driven).toBeGreaterThan(1.04 * ref.lineCheck!.planned);
    // (The smoothest line goes off course: the chosen one kept.)
    expect(ref.lineCheck!.kept).toBe('chosen');
    expect(ref.lineCheck!.other).toBeUndefined();
    // The parts: said late once, early on (by segment 4 of 21); the check due; the better of the two.
    const late: number[] = [];
    let frames = 0;
    const a = runChosenLine(p, geoms, segments, { ...opts, onFrame: () => { frames++; }, onLate: () => late.push(frames) });
    expect(late.length).toBe(1);
    expect(late[0]).toBeLessThan(0.3 * frames);
    expect(a.check).toEqual({ planned: ref.lineCheck!.planned, driven: ref.lineCheck!.driven });
    const smooth = runSmoothestLine(p, geoms, segments, { ...opts, onLate: () => late.push(-1) });
    expect(late.length).toBe(1); // (the smoothest line is never late for itself)
    expect(keepBetterLine(a.run, smooth, a.check!)).toEqual(ref);
    // The page's job, by the Device menu's workers: 8 (spare) the second line at the pick, 2 (this laptop's) when the
    // first falls behind, 1 after it; said each time, the same run.
    const slower = lineSlowText(a.check!);
    expect(slower).toMatch(/^the chosen line drove \d+ % slower than planned$/);
    const finishing = `${slower}: finishing the drive on the smoothest line…`;
    const expected: Record<number, (string | null)[]> = {
      8: [EARLY, finishing, null], 2: [LATE, finishing, null], 1: [`driving it again on the smoothest line (${slower})…`, null],
    };
    for (const workers of [8, 2, 1]) {
      const stages = await withWorkers(workers, async (s) => expect(await runTestJob(p, segments, opts, undefined, { onStage: s }).done).toEqual(ref));
      expect(made.map((m) => m.line)).toEqual(['chosen', 'smoothest']);
      expect(stages).toEqual(expected[workers]);
      expect(freeTestWorkers()).toBe(POOL_SIZE); // (every worker given back)
    }
  }, slow(600000));

  it('the road car: the smoothest line kept, its time the run\u2019s', () => {
    const { p, geoms, segments, opts } = setup('road');
    const ref = runTest(p, geoms, segments, opts);
    expect(ref.lineCheck!.kept).toBe('smoothest');
    expect(ref.lineCheck!.other).toBe(ref.time);
    expect(ref.segments[0]?.lineVariant).toBe(0);
  }, slow(600000));

  it('the FSAE car: behind early, then off course with its check not due — the second drive started and dropped', async () => {
    const { p, geoms, segments, opts } = setup('fsae');
    const ref: TestRun = runTest(p, geoms, segments, opts);
    expect(ref.lineCheck).toBeUndefined();
    for (const [workers, stage] of [[8, EARLY], [2, LATE]] as const) {
      const stages = await withWorkers(workers, async (s) => expect(await runTestJob(p, segments, opts, undefined, { onStage: s }).done).toEqual(ref));
      expect(stages).toEqual([stage, null]);
      // (Here the stand-in workers run one at a time: the second, cancelled first, never drove.)
      expect(made.map((m) => [m.line, m.terminated])).toEqual([['chosen', true], ['smoothest', true]]);
    }
    // One worker: none to spare, nothing started alongside.
    expect(await withWorkers(1, async (s) => expect(await runTestJob(p, segments, opts, undefined, { onStage: s }).done).toEqual(ref))).toEqual([null]);
    expect(made.map((m) => m.line)).toEqual(['chosen']);
  }, slow(600000));

  it('workers busy (a batch filling them): the second line waits for the first to finish', async () => {
    // (Stand-ins: the chosen line picked another line and falls behind, its check due; the smoothest answers at once;
    // other tests' jobs hold their workers until stopped.)
    const { p, segments, opts } = setup('fsae');
    const real = workerCode!;
    const run = (time: number) => ({ severity: 'pass', passed: true, states: [], segments: [], time });
    workerCode = (e) => {
      const m = e.data as { line?: string };
      const post = (globalThis as unknown as { self: { postMessage(x: unknown): void } }).self.postMessage;
      if (m.line === 'chosen') { post({ type: 'line', variant: 2 }); post({ type: 'late' }); post({ type: 'done', result: { run: run(31), check: { planned: 29, driven: 31 } } }); }
      else if (m.line === 'smoothest') post({ type: 'done', result: run(30) });
    };
    try {
      // Four workers, three of them taken by other tests' jobs: none to spare for a second line alongside.
      const stages = await withWorkers(4, async (s) => {
        const others = [0, 1, 2].map(() => runTestJob(p, segments, opts));
        expect(freeTestWorkers()).toBe(1);
        const r = await runTestJob(p, segments, opts, undefined, { onStage: s }).done;
        for (const o of others) { o.cancel(); await o.done.catch(() => {}); }
        expect(r.time).toBe(30);
        expect(r.lineCheck).toEqual({ planned: 29, driven: 31, other: 30, kept: 'smoothest' });
        expect(freeTestWorkers()).toBe(4);
      });
      expect(stages).toEqual(['driving it again on the smoothest line (the chosen line drove 7 % slower than planned)…', null]);
    } finally { workerCode = real; }
  });

  it('the smoothest line picked, never behind: no second drive, whatever the workers', async () => {
    // (A stand-in for the chosen line's worker: the least curvature picked, never late, the check not due.)
    const { p, segments, opts } = setup('fsae');
    const real = workerCode!;
    workerCode = (e) => {
      const m = e.data as { line?: string };
      const post = (globalThis as unknown as { self: { postMessage(x: unknown): void } }).self.postMessage;
      if (m.line === 'chosen') { post({ type: 'line', variant: 0 }); post({ type: 'done', result: { run: { severity: 'pass', passed: true, states: [], segments: [] }, check: null } }); }
      else real(e);
    };
    try {
      for (const workers of [8, 2]) {
        const stages = await withWorkers(workers, async (s) => expect((await runTestJob(p, segments, opts, undefined, { onStage: s }).done).passed).toBe(true));
        expect(stages).toEqual([null]);
        expect(made.map((m) => m.line)).toEqual(['chosen']);
      }
    } finally { workerCode = real; }
  });
});
