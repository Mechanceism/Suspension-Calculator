import { readFileSync } from 'node:fs';
import { expect, it } from 'vitest';
import { engineSource } from '../scripts/engineSource.mjs';

it('the engine the page loads is built from the source as it is now (else: npm run engine)', () => {
  expect((JSON.parse(readFileSync('src/sim/sim.source.json', 'utf8')) as { source: string }).source).toBe(engineSource());
});
