import { readFileSync } from 'node:fs';
import { defineConfig } from 'vitest/config';
import { measureSpeed } from './scripts/speedCheck.ts';

/**
 * Round 19: the tests' time limits scaled by this computer's speed — a slower one takes longer, and that's no failure.
 * The speed check (scripts/speedCheck.ts, about a second) against the reference computer's (tests/speedReference.json):
 * the factor is at least 1, so a faster computer keeps the limits as written. SUSP_SPEED_FACTOR set beforehand skips the
 * check. Tests read it with `slow(ms)` (tests/slow.ts).
 */
async function speedFactor(): Promise<number> {
  const given = Number(process.env.SUSP_SPEED_FACTOR);
  if (given > 0) return Math.max(1, given);
  const ref = JSON.parse(readFileSync(new URL('./tests/speedReference.json', import.meta.url), 'utf8')) as { ms: number };
  return Math.max(1, (await measureSpeed()) / ref.ms);
}

// Tests get their own config and cache folder so they don't share Vite's cache with a running
// dev server (which rewrites it when files change).
export default defineConfig(async () => {
  const factor = await speedFactor();
  return {
    cacheDir: 'node_modules/.vitest',
    test: {
      include: ['tests/**/*.test.ts'],
      setupFiles: ['tests/engineSetup.ts'],
      // Vitest's default pool (forks). The vmThreads pool, used while the default pools failed to
      // start on this machine (fixed by Vitest 5), runs the numeric code about 15x slower: the ride's
      // rough-road speed test took 38 s there and 2.5 s here (round 11, M3g).
      testTimeout: Math.round(120_000 * factor),
      hookTimeout: Math.round(10_000 * factor),
      // (Round 19: the factor for the tests' own limits, tests/slow.ts.)
      env: { SUSP_SPEED_FACTOR: factor.toFixed(3) },
      // Vitest 5.1.1's file cache of transformed modules (node_modules/.vitest-cache) breaks now and then — even from
      // empty, a new test file failed "Cannot read properties of undefined (reading 'config')" at its first describe —
      // so it's off (`npm test` also deletes any left from before).
      fsModuleCache: false,
    },
  };
});
