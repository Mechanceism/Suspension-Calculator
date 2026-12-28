/** Before every test file: the simulation engine (src/sim/sim.wasm), as the page loads it before the app. */
import { readFileSync } from 'node:fs';
import { useEngine } from '../src/sim/engine';

useEngine(new WebAssembly.Module(readFileSync(new URL('../src/sim/sim.wasm', import.meta.url))));
