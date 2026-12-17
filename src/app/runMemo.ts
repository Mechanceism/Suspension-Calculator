/**
 * Round 14, P2: no design driven twice. During an optimize run every test run is remembered by what the worker was
 * given (the car as built for it, the segments, the options); asked again, the remembered result comes back at once.
 * A run is deterministic for its inputs (each runs in a fresh worker), so it is the same result. Found on the user's
 * Improve run (GOALS round 14): rounds 4–9 drove the same four step designs six times.
 *
 * The remembered copies leave out the playback frames (a long run's are megabytes): a remembered result that ends up
 * shown is played by running it again, as for any result without frames.
 */
import type { TestRun } from '../core/tests/run';

/** At most this many runs remembered (the oldest used goes first). */
export const RUN_MEMO_MAX = 400;

const memo = new Map<string, TestRun>();
let hits = 0;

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
  const r = memo.get(key);
  if (!r) return undefined;
  // Most recently used last (the first is the one to drop).
  memo.delete(key);
  memo.set(key, r);
  hits++;
  return r;
}

/** Remember a finished run (its copy without the playback frames). */
export function rememberRun(key: string, run: TestRun) {
  const lean: TestRun = { ...run, ...(run.ride ? { ride: { ...run.ride, frames: [] } } : {}) };
  delete (lean as { frames?: unknown }).frames;
  memo.delete(key);
  memo.set(key, lean);
  while (memo.size > RUN_MEMO_MAX) memo.delete(memo.keys().next().value!);
}

/** Forget every run (an optimize run starts or ends). */
export function clearRuns() { memo.clear(); hits = 0; }

/** How many runs are remembered, and how many were given back since the last clear. */
export const runMemoStats = () => ({ size: memo.size, hits });
