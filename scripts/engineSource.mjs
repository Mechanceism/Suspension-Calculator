import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';

/** A fingerprint of the engine's source (line endings aside). */
export function engineSource() {
  const h = createHash('sha256');
  const files = readdirSync('sim/src', { recursive: true }).map((f) => `sim/src/${String(f).replaceAll('\\', '/')}`).filter((f) => f.endsWith('.rs')).sort();
  for (const f of ['sim/Cargo.toml', 'sim/Cargo.lock', ...files]) h.update(f).update(readFileSync(f, 'utf8').replaceAll('\r\n', '\n'));
  return h.digest('hex');
}
