// Builds the simulation engine (sim/, Rust) for the page and the tests: src/sim/sim.wasm, with a note of the source it's
// from (tests/engineBuild.test.ts checks it's the current one). Needs Rust with the wasm32-unknown-unknown target.
import { execFileSync } from 'node:child_process';
import { copyFileSync, writeFileSync } from 'node:fs';
import { engineSource } from './engineSource.mjs';

execFileSync('cargo', ['build', '--release', '--lib', '--target', 'wasm32-unknown-unknown'], { cwd: 'sim', stdio: 'inherit' });
copyFileSync('sim/target/wasm32-unknown-unknown/release/sim.wasm', 'src/sim/sim.wasm');
writeFileSync('src/sim/sim.source.json', `${JSON.stringify({ source: engineSource() })}\n`);
