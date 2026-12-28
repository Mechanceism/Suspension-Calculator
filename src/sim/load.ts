import url from './sim.wasm?url';
import { useEngine } from './engine';

/** Fetch and compile the engine; before anything that calls it. */
export async function loadEngine(): Promise<void> {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`The simulation engine could not be loaded (${r.status}).`);
  useEngine(await WebAssembly.compile(await r.arrayBuffer()));
}
