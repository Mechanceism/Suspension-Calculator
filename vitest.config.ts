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
    // Vitest 5.1.1's file cache of transformed modules (node_modules/.vitest-cache) breaks now and then — even from
    // empty, a new test file failed "Cannot read properties of undefined (reading 'config')" at its first describe —
    // so it's off (`npm test` also deletes any left from before).
    fsModuleCache: false,
  },
});
