/**
 * Round 14, P2: no design driven twice. During an optimize run every test run is remembered by what the worker was
 * given (the car as built for it, the segments, the options); asked again, the remembered result comes back at once.
 * A run is deterministic for its inputs (each runs in a fresh worker), so it is the same result. Found on the user's
 * Improve run (GOALS round 14): rounds 4–9 drove the same four step designs six times.
 *
 * Round 14, the Device menu's memory cap: the runs are kept within a share of it (RUN_MEMO_SHARE; the least recently
 * used go first), with their playback frames (before, at most 400 without them, and a remembered result that ended
 * up shown was driven again for Play).
 */
import type { TestRun } from '../core/tests/run';
import { RAM_CAP_GB } from './workerPool';

/** The share of the memory cap the remembered runs may take. */
export const RUN_MEMO_SHARE = 0.1;
/** Their budget, bytes (the cap in use: a live binding). */
export const runMemoBudget = () => RAM_CAP_GB * 2 ** 30 * RUN_MEMO_SHARE;

const memo = new Map<string, { run: TestRun; bytes: number }>();
let hits = 0, bytes = 0;

/**
 * About what a run takes in memory: its JSON without the frames, plus the frames as one of them times their count,
 * twice (a JavaScript object takes more than its JSON; characters are 1–2 bytes).
 */
export function runBytes(run: TestRun): number {
  const frames = run.ride?.frames ?? [];
  const rest = JSON.stringify({ ...run, ...(run.ride ? { ride: { ...run.ride, frames: [] } } : {}), frames: undefined }).length;
  const one = frames.length ? JSON.stringify(frames[0]).length : 0;
  return 2 * (rest + one * frames.length);
}

/** A 53-bit hash of a string (cyrb53): two different runs' inputs sharing one is about 1 in 10^13 per pair. */
export function hashText(s: string, seed = 0): string {
  let h1 = 0xdeadbeef ^ seed, h2 = 0x41c6ce57 ^ seed;
  for (let i = 0; i < s.length; i++) {
    const c = s.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 2654435761);
    h2 = Math.imul(h2 ^ c, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(36) + ':' + s.length.toString(36);
}

/** The key of a run: its inputs, without what only shapes the output (the frames asked for, a frame callback). */
export function runKey(problem: unknown, segments: unknown, opts: object): string {
  const { frames: _f, onFrame: _o, ...rest } = opts as { frames?: unknown; onFrame?: unknown };
  return hashText(JSON.stringify([problem, segments, rest]));
}

/** The run remembered for this key (and counted as reused), or undefined. */
export function recallRun(key: string): TestRun | undefined {
  const e = memo.get(key);
  if (!e) return undefined;
  // Most recently used last (the first is the one to drop).
  memo.delete(key);
  memo.set(key, e);
  hits++;
  return e.run;
}

/** Remember a finished run (with its frames), within the budget: the least recently used go first. */
export function rememberRun(key: string, run: TestRun, budget = runMemoBudget()) {
  const old = memo.get(key);
  if (old) { bytes -= old.bytes; memo.delete(key); }
  const b = runBytes(run);
  if (b > budget) return;
  memo.set(key, { run, bytes: b });
  bytes += b;
  while (bytes > budget && memo.size) { const [k, e] = memo.entries().next().value!; memo.delete(k); bytes -= e.bytes; }
}

/** Forget every run (an optimize run starts or ends). */
export function clearRuns() { memo.clear(); hits = 0; bytes = 0; }

/** How many runs are remembered, about how many bytes they take, and how many were given back since the last clear. */
export const runMemoStats = () => ({ size: memo.size, hits, bytes });
