/**
 * A pool of web workers (one per spare CPU core) for work that splits into independent evaluations:
 * the vehicle optimizer's Jacobian columns and damping trials, DOE samples, Bayesian batches of rates,
 * several tests at once (docs/MATH.md § Parallel evaluation).
 *
 * Every worker gets the same context once (`init`: e.g. the vehicle problem); then `run(task)` sends a
 * task to the next free worker and resolves with its answer. `terminate()` stops them all (pending tasks
 * reject), which is how a Stop button cancels.
 */

/** The threads the browser reports (logical processors; 2 when it doesn't say). */
export const deviceThreads = () => Math.max(1, (typeof navigator !== 'undefined' && navigator.hardwareConcurrency) || 2);

/**
 * Round 14, P1: the Device menu's *Auto*: half the threads (about the physical cores). Measured on a 12-core / 24-thread
 * CPU (GOALS round 14): each run slows as more run at once (10.8 s alone, 19.8 s with 8, 26.7 s with 12, 50.7 s with
 * 23), the runs per minute peak at about 12 workers and fall past 16 — they share the memory, not only the cores.
 * Round 19: no longer at least 8 (the workers only set the speed now; a 2-core / 4-thread laptop gets 2, its cores).
 */
export const autoWorkers = (threads = deviceThreads()) => Math.max(1, Math.round(threads / 2));

/**
 * Round 14 (the user: a RAM cap in the Device menu, by default half the computer's): the memory the browser reports
 * (navigator.deviceMemory: rounded down to a power of 2 and capped — 8 GB in older browsers, 32 GB in newer Chrome; 8 when it doesn't say).
 */
export const reportedRamGB = () => {
  const m = typeof navigator !== 'undefined' ? (navigator as { deviceMemory?: number }).deviceMemory : undefined;
  return typeof m === 'number' && m > 0 ? m : 8;
};
/** The Device menu's memory *Auto*: half of what the browser reports. */
export const autoRamCapGB = (reported = reportedRamGB()) => reported / 2;
/** The memory setting saved in this browser (GB; 0 = Auto). */
export function storedRamCap(): number {
  try { const v = Number(globalThis.localStorage?.getItem('susp.ramCap') ?? 0); return Number.isFinite(v) && v > 0 ? v : 0; } catch { return 0; }
}
/** The memory cap for a setting (GB; 0 = Auto). */
export const ramCapFor = (asked: number) => (asked > 0 ? asked : autoRamCapGB());
/** The cap in use (GB): a live binding, as POOL_SIZE. */
export let RAM_CAP_GB = ramCapFor(storedRamCap());
export function setRamCapGB(gb: number) { RAM_CAP_GB = gb > 0 ? gb : autoRamCapGB(); }
/**
 * A worker's memory while it drives a test, with room (measured, scratchpad r14/scale.js: about 120 MB each, 1.45 GB
 * for 12 at once). The workers stay within 80 % of the cap (the rest: the page and the remembered runs).
 */
export const WORKER_MB = 150;
export const workersInCap = (capGB = RAM_CAP_GB) => Math.max(1, Math.floor((capGB * 1024 * 0.8) / WORKER_MB));

/** The workers for a Device setting (0 = Auto); at least 1, at most the threads and what the memory cap holds. */
export const workersFor = (asked: number, threads = deviceThreads(), capGB = RAM_CAP_GB) =>
  Math.min(workersInCap(capGB), asked > 0 ? Math.max(1, Math.min(threads, Math.round(asked))) : autoWorkers(threads));

/** The Device setting saved in this browser (0 = Auto). */
export function storedWorkers(): number {
  try { const v = Number(globalThis.localStorage?.getItem('susp.workers') ?? 0); return Number.isFinite(v) && v > 0 ? Math.round(v) : 0; } catch { return 0; }
}

/**
 * Workers to use (round 14: the Device menu; before, the threads less one, at most 8). A live binding: every pool
 * started after a change uses the new number.
 */
export let POOL_SIZE = workersFor(storedWorkers());
export function setPoolSize(n: number) { POOL_SIZE = Math.max(1, Math.round(n)); }

/** What a pool worker holds while it evaluates tasks. */
export type PoolContext =
  | { type: 'vehicle'; problem: unknown }
  | { type: 'rates'; problem: unknown; tests: unknown; vars: unknown; mode: 'pass' | 'improve' };

export type PoolTask =
  | { kind: 'residuals'; x: number[] }
  | { kind: 'report'; x: number[] }
  | { kind: 'sensitivity'; x: number[] }
  | { kind: 'score'; x: number[] };

export interface Pool {
  readonly size: number;
  run<T>(task: PoolTask): Promise<T>;
  /** Run tasks over the free workers; answers in the tasks' order. */
  map<T>(tasks: PoolTask[]): Promise<T[]>;
  terminate(): void;
}

export function createPool(ctx: PoolContext, size = POOL_SIZE): Pool {
  interface Pending { task: PoolTask; resolve: (v: unknown) => void; reject: (e: unknown) => void }
  const queue: Pending[] = [];
  const workers = Array.from({ length: Math.max(1, size) }, () => {
    const w = new Worker(new URL('./optimizer.worker.ts', import.meta.url), { type: 'module' });
    w.postMessage({ kind: 'pool-init', ctx });
    return { w, busy: null as Pending | null };
  });
  let dead = false;
  const pump = () => {
    for (const slot of workers) {
      if (slot.busy || !queue.length) continue;
      const job = queue.shift()!;
      slot.busy = job;
      slot.w.onmessage = (e: MessageEvent) => {
        const m = e.data as { type: 'pool-result'; result: unknown } | { type: 'error'; message: string };
        const j = slot.busy!;
        slot.busy = null;
        if (m.type === 'error') j.reject(new Error(m.message)); else j.resolve(m.result);
        pump();
      };
      slot.w.onerror = (e) => { const j = slot.busy; slot.busy = null; j?.reject(new Error(e.message || 'Worker failed')); pump(); };
      slot.w.postMessage({ kind: 'pool-task', task: job.task });
    }
  };
  const run = <T>(task: PoolTask) => new Promise<T>((resolve, reject) => {
    if (dead) { reject(new Error('stopped')); return; }
    queue.push({ task, resolve: resolve as (v: unknown) => void, reject });
    pump();
  });
  return {
    size: workers.length,
    run,
    map: <T>(tasks: PoolTask[]) => Promise.all(tasks.map((t) => run<T>(t))),
    terminate: () => {
      dead = true;
      for (const slot of workers) { slot.w.terminate(); slot.busy?.reject(new Error('stopped')); slot.busy = null; }
      for (const j of queue.splice(0)) j.reject(new Error('stopped'));
    },
  };
}

/**
 * Run up to `limit` async jobs at once (e.g. tests, each in its own worker); results in the inputs' order.
 * `stopped()` ends it early (jobs not started yet are skipped and left undefined).
 */
export async function runLimited<T, R>(items: T[], limit: number, job: (item: T, index: number) => Promise<R>, stopped: () => boolean = () => false): Promise<(R | undefined)[]> {
  const out: (R | undefined)[] = new Array(items.length);
  let next = 0;
  const lane = async () => {
    while (next < items.length && !stopped()) {
      const i = next++;
      out[i] = await job(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, lane));
  return out;
}
