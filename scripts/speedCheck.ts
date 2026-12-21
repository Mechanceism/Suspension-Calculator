/**
 * Round 19: how fast this computer runs the kind of work the tests do — double-precision sums, small linear solves,
 * many short-lived arrays (the world model's step: docs/MATH.md, round 14 P9) — so the tests' time limits can grow on a
 * slower one (vitest.config.ts). The workload runs on as many threads at once as Vitest runs test files (they share
 * the cores and the memory, as the tests do); the slowest thread's time counts, the fastest of a few tries.
 * `npm run speed` prints it: on the reference computer, write it into tests/speedReference.json.
 */
import { Worker } from 'node:worker_threads';
import { availableParallelism } from 'node:os';

export function speedWorkload(): number {
  let sink = 0;
  for (let rep = 0; rep < 48000; rep++) {
    // An 8×8 system, new arrays each time (as a step's mass matrix and forces), solved by elimination.
    const n = 8;
    const a: number[][] = [];
    const b: number[] = [];
    for (let i = 0; i < n; i++) {
      const row: number[] = [];
      for (let j = 0; j < n; j++) row.push(Math.sin(rep * 0.001 + i * 1.3 + j * 0.7) + (i === j ? n : 0));
      a.push(row);
      b.push(Math.cos(rep * 0.002 + i));
    }
    for (let k = 0; k < n; k++) {
      let p = k;
      for (let i = k + 1; i < n; i++) if (Math.abs(a[i]![k]!) > Math.abs(a[p]![k]!)) p = i;
      const ta = a[k]!; a[k] = a[p]!; a[p] = ta;
      const tb = b[k]!; b[k] = b[p]!; b[p] = tb;
      for (let i = k + 1; i < n; i++) {
        const f = a[i]![k]! / a[k]![k]!;
        for (let j = k; j < n; j++) a[i]![j]! -= f * a[k]![j]!;
        b[i]! -= f * b[k]!;
      }
    }
    const x = new Array<number>(n).fill(0);
    for (let i = n - 1; i >= 0; i--) {
      let s = b[i]!;
      for (let j = i + 1; j < n; j++) s -= a[i]![j]! * x[j]!;
      x[i] = s / a[i]![i]!;
    }
    // A few objects per step, as the model's state and records.
    const rec = x.map((v, i) => ({ i, v, w: Math.sqrt(Math.abs(v) + 1) }));
    sink += rec.reduce((s, r) => s + r.v * r.w, 0);
  }
  return sink;
}

/** The test files Vitest runs at once by default (`vitest run`: the threads less one). */
export const testThreads = () => Math.max(1, availableParallelism() - 1);

/** One thread: the workload once to warm up, then `runs` times; each time in ms. */
const threadCode = (runs: number) => `
const { parentPort } = require('node:worker_threads');
const speedWorkload = ${speedWorkload.toString()};
speedWorkload();
const times = [];
for (let r = 0; r < ${runs}; r++) { const t0 = performance.now(); speedWorkload(); times.push(performance.now() - t0); }
parentPort.postMessage(times);
`;

/**
 * The workload's time on this computer, ms, with `threads` running it at once: for each try the slowest thread's,
 * then the fastest try (the least disturbed by anything else running).
 */
export async function measureSpeed(threads = testThreads(), runs = 3): Promise<number> {
  const all = await Promise.all(Array.from({ length: threads }, () => new Promise<number[]>((res, rej) => {
    const w = new Worker(threadCode(runs), { eval: true });
    w.once('message', (t: number[]) => { res(t); void w.terminate(); });
    w.once('error', rej);
  })));
  let best = Infinity;
  for (let r = 0; r < runs; r++) best = Math.min(best, Math.max(...all.map((t) => t[r]!)));
  return best;
}
