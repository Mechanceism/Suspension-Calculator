// Run before `npm test` / `npm run test:watch` (npm's pretest hooks): deletes Vitest's module cache.
// Vitest 5.1.1's file cache (node_modules/.vitest-cache) sometimes ends up broken when many test files start
// from cold, and then every file fails with "Cannot read properties of undefined (reading 'config')".
// The cache is now off in vitest.config.ts (fsModuleCache: false); this removes one left from before.
import { rmSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

rmSync(fileURLToPath(new URL('../node_modules/.vitest-cache', import.meta.url)), { recursive: true, force: true });
