/// <reference lib="webworker" />
/** Runs optimizers (corner / whole vehicle) and tests off the main thread; posts progress after every iteration. */
import { optimizeCorner, type CornerProblem } from '../core/optimize/corner';
import { optimizeVehicle, vehicleSensitivity, vehicleObjective, reportVehicle, sensitivitySample, assembleVehicle, vehicleInputOf, type VehicleProblem } from '../core/optimize/vehicle';
import { rolloverStats } from '../core/vehicle/rollover';
import { dropHeightOf, dropCheck, dropCalibrationOf } from '../core/tests/drop';
import { tuneRates, scoreTests, withRates, type RateVar, type RateTest } from '../core/optimize/rates';
import type { PoolContext, PoolTask } from './workerPool';
import { fitTire, type TireSample } from '../core/tire/fit';
import { runTest, runChosenLine, runSmoothestLine, type TestRunOptions, type PlaybackFrame } from '../core/tests/run';
import type { SegmentSpec } from '../core/tests/segments';

type Job =
  | { kind: 'corner'; problem: CornerProblem }
  | { kind: 'vehicle'; problem: VehicleProblem }
  /**
   * A test; round 22, `line`: only the run on the line picked (posting when it runs late, and answering whether O5's
   * check is due) or only the run on the least curvature — the page drives the two at once (runTestJob).
   */
  | { kind: 'test'; problem: VehicleProblem; segments: SegmentSpec[]; opts: TestRunOptions; stream?: boolean; line?: 'chosen' | 'smoothest' }
  | { kind: 'sensitivity'; problem: VehicleProblem; samples: number }
  | { kind: 'tirefit'; samples: TireSample[]; name: string; unloadedRadius?: number }
  | { kind: 'rates'; problem: VehicleProblem; tests: RateTest[]; vars: RateVar[]; budget: number; mode: 'pass' | 'improve'; batch?: number }
  | { kind: 'rollover'; problem: VehicleProblem }
  | { kind: 'drop'; problem: VehicleProblem }
  | { kind: 'dropAt'; problem: VehicleProblem; height: number }
  | { kind: 'dropCal'; problem: VehicleProblem };

// Pool worker (workerPool.ts): one context, then many small tasks.
let pool: { ctx: PoolContext; obj?: ReturnType<typeof vehicleObjective> } | null = null;
function poolTask(t: PoolTask): unknown {
  if (!pool) throw new Error('Pool worker has no context');
  const c = pool.ctx;
  if (c.type === 'rates') {
    const p = c.problem as VehicleProblem;
    return [scoreTests(withRates(p, c.vars as RateVar[], t.x), c.tests as RateTest[], c.mode).score];
  }
  const p = c.problem as VehicleProblem;
  if (t.kind === 'report') return reportVehicle(p, t.x);
  pool.obj ??= vehicleObjective(p);
  if (t.kind === 'sensitivity') return sensitivitySample(p, pool.obj, t.x);
  return pool.obj.residuals(t.x);
}

/**
 * Round 10, L4: the frames of a test as they're worked out, posted at most every 100 ms — from the first one
 * changed since the last post (a ladder driving a segment again goes back), so the page can show the run as it goes.
 */
function streamFrames(): NonNullable<TestRunOptions['onFrame']> {
  // Every frame written is kept (`all`); the run as it stands is the first `n`. Round 13, O7: a drive that stops early
  // (at a new failure) leaves the run shorter, and the next one resumes from a checkpoint further on — the frames between
  // are the ones driven there before (they were a hole: the page's playback read past it and threw).
  const all: PlaybackFrame[] = [];
  let n = 0, dirty = Infinity, last = 0;
  return (f, i) => {
    dirty = Math.min(dirty, i, n);
    all[i] = f;
    n = i + 1;
    const now = performance.now();
    if (now - last < 100) return;
    last = now;
    const from = Math.min(dirty, n);
    for (let k = from; k < n; k++) if (!all[k]) return; // (never sent with a hole: wait for the run to fill it)
    const frames = all.slice(from, n);
    self.postMessage({ type: 'frames', from, frames });
    dirty = Infinity;
  };
}

self.onmessage = (e: MessageEvent<Job | { kind: 'pool-init'; ctx: PoolContext } | { kind: 'pool-task'; task: PoolTask }>) => {
  try {
    const m = e.data;
    if (m.kind === 'pool-init') { pool = { ctx: m.ctx }; return; }
    if (m.kind === 'pool-task') { self.postMessage({ type: 'pool-result', result: poolTask(m.task) }); return; }
    const j = m;
    if (j.kind === 'tirefit') {
      const r = fitTire(j.samples, { name: j.name, ...(j.unloadedRadius ? { unloadedRadius: j.unloadedRadius } : {}) }, (stage, iteration) => { self.postMessage({ type: 'progress', info: { stage, iteration } }); });
      self.postMessage({ type: 'done', result: r });
      return;
    }
    if (j.kind === 'sensitivity') {
      const r = vehicleSensitivity(j.problem, j.samples, (k, n) => { self.postMessage({ type: 'progress', info: { sample: k, of: n } }); });
      self.postMessage({ type: 'done', result: r });
      return;
    }
    if (j.kind === 'rates') {
      const r = tuneRates(j.problem, j.tests, j.vars, { budget: j.budget, mode: j.mode, ...(j.batch ? { batch: j.batch } : {}) }, (info) => { self.postMessage({ type: 'progress', info }); });
      self.postMessage({ type: 'done', result: r });
      return;
    }
    if (j.kind === 'rollover') {
      const geometries = Object.fromEntries(Object.entries(j.problem.designs).map(([r, d]) => [r, d!.geometry]));
      const asm = assembleVehicle(j.problem, geometries);
      self.postMessage({ type: 'done', result: asm ? rolloverStats(vehicleInputOf(j.problem, asm, { lateralG: 0, brakingG: 0, accelG: 0 }), j.problem.ride?.rollInertia ?? 0) : null });
      return;
    }
    if (j.kind === 'dropAt') {
      const geometries = Object.fromEntries(Object.entries(j.problem.designs).map(([r, d]) => [r, d!.geometry]));
      self.postMessage({ type: 'done', result: dropCheck(j.problem, geometries, j.height) });
      return;
    }
    if (j.kind === 'dropCal') {
      const geometries = Object.fromEntries(Object.entries(j.problem.designs).map(([r, d]) => [r, d!.geometry]));
      self.postMessage({ type: 'done', result: dropCalibrationOf(j.problem, geometries) });
      return;
    }
    if (j.kind === 'drop') {
      const geometries = Object.fromEntries(Object.entries(j.problem.designs).map(([r, d]) => [r, d!.geometry]));
      self.postMessage({ type: 'done', result: dropHeightOf(j.problem, geometries) });
      return;
    }
    if (j.kind === 'test') {
      const geometries = Object.fromEntries(Object.entries(j.problem.designs).map(([r, d]) => [r, d!.geometry]));
      const opts = j.stream ? { ...j.opts, onFrame: streamFrames() } : j.opts;
      if (j.line === 'chosen') {
        self.postMessage({ type: 'done', result: runChosenLine(j.problem, geometries, j.segments, { ...opts, onLine: (variant) => { self.postMessage({ type: 'line', variant }); }, onLate: () => { self.postMessage({ type: 'late' }); } }) });
        return;
      }
      if (j.line === 'smoothest') { self.postMessage({ type: 'done', result: runSmoothestLine(j.problem, geometries, j.segments, opts) }); return; }
      self.postMessage({ type: 'done', result: runTest(j.problem, geometries, j.segments, opts) });
      return;
    }
    const progress = (info: unknown) => { self.postMessage({ type: 'progress', info }); };
    const result = j.kind === 'vehicle' ? optimizeVehicle(j.problem, progress) : optimizeCorner(j.problem, progress);
    self.postMessage({ type: 'done', result });
  } catch (err) {
    self.postMessage({ type: 'error', message: err instanceof Error ? err.message : String(err) });
  }
};
