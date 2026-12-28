/**
 * The simulation engine (Rust, sim/) as WebAssembly, for quick answers right where they're needed: the page, the
 * workers and the tests. Arguments and answers travel as JSON. Long work goes through jobs.ts, which uses the desktop
 * app's own copy of the same code on all cores.
 */
interface Exports {
  memory: WebAssembly.Memory;
  start(): void;
  text_room(n: number): number;
  call(p: number, name: number, n: number): number;
  work(p: number, name: number, n: number): number;
  answer_length(): number;
}

const enc = new TextEncoder(), dec = new TextDecoder();
let module: WebAssembly.Module | null = null;
let w: Exports | null = null;
let onNews: ((json: string) => void) | null = null;
let crash = '';

function instance(): Exports {
  if (w) return w;
  if (!module) throw new Error('The simulation engine is not loaded yet.');
  const text = (p: number, n: number) => dec.decode(new Uint8Array(w!.memory.buffer, p, n));
  w = new WebAssembly.Instance(module, {
    page: { tell: (p: number, n: number) => onNews?.(text(p, n)), now: () => performance.now(), crashed: (p: number, n: number) => { crash = text(p, n); } },
  }).exports as unknown as Exports;
  w.start();
  return w;
}

/** The compiled engine (given to a worker, so it isn't compiled again there). */
export const engineModule = () => module;
/** Use this engine from now on. */
export function useEngine(m: WebAssembly.Module) { module = m; w = null; }

/** JSON as the engine writes it: not-a-number is the text "NaN" (infinity reads as itself). */
export const fromEngine = <T>(t: string): T => (t.includes('"NaN"') ? JSON.parse(t, (_k, v: unknown) => (v === 'NaN' ? NaN : v)) : JSON.parse(t)) as T;

function ask(how: 'call' | 'work', name: string, args: unknown): string {
  const x = instance(), n = enc.encode(name), a = enc.encode(JSON.stringify(args)), len = n.length + a.length;
  const p = x.text_room(len), room = new Uint8Array(x.memory.buffer, p, len);
  room.set(n);
  room.set(a, n.length);
  let q: number;
  try {
    crash = '';
    q = x[how](p, n.length, len);
  } catch (e) {
    // The engine's own state can't be trusted after a crash: the next call starts a fresh one.
    w = null;
    throw new Error(`The simulation engine crashed (${name}): ${crash || String(e)}`);
  }
  const l = x.answer_length(), t = dec.decode(new Uint8Array(x.memory.buffer, q, l < 0 ? -l - 1 : l));
  if (l < 0) throw new Error(t);
  return t;
}

/** Call one of the engine's functions (sim/src/api.rs). What it can't work out it throws. */
export const call = <T>(name: string, args: unknown): T => fromEngine<T>(ask('call', name, args));

/** Do a piece of long work here and now (sim/src/live.rs), told how it goes. */
export function work<T>(name: string, args: unknown, news?: (m: unknown) => void): T {
  onNews = news ? (t) => news(fromEngine(t)) : null;
  try { return fromEngine<T>(ask('work', name, args)); } finally { onNews = null; }
}
