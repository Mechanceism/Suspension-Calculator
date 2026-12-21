// `npm run speed`: this computer's speed check (scripts/speedCheck.ts) against the reference, and the factor the tests'
// time limits get. On the reference computer, put the time it prints into tests/speedReference.json.
import { readFileSync } from 'node:fs';
import { measureSpeed, testThreads } from './speedCheck';

const ref = JSON.parse(readFileSync(new URL('../tests/speedReference.json', import.meta.url), 'utf8')) as { ms: number; computer: string; measured: boolean };
const ms = await measureSpeed();
console.log(`Speed check: ${ms.toFixed(0)} ms with ${testThreads()} threads at once.`);
console.log(`Reference: ${ref.ms} ms (${ref.computer}${ref.measured ? '' : ', estimated'}). Time limits here: × ${Math.max(1, ms / ref.ms).toFixed(2)}.`);
