import { defineConfig } from 'vitest/config';

// Tests get their own config and cache folder so they don't share Vite's cache with a running
// dev server (which rewrites it when files change).
export default defineConfig({
  cacheDir: 'node_modules/.vitest',
  test: {
    include: ['tests/**/*.test.ts'],
    // Vitest's default pool (forks). The vmThreads pool, used while the default pools failed to
    // start on this machine (fixed by Vitest 5), runs the numeric code about 15x slower: the ride's
    // rough-road speed test took 38 s there and 2.5 s here (round 11, M3g).
    testTimeout: 120_000,
  },
});
