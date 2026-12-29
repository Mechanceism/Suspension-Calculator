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
/** Counts the engines started: what one kept, the next doesn't know. */
let started = 0;

/** The page's functions the engine may ask during a call, by number, and what the last one gave. */
let asked: ((...a: never[]) => unknown)[] = [];
let gave: number[] = [];
const numbers = (r: unknown): number[] => (typeof r === 'object' && r !== null ? Object.values(r as Record<string, number>).map(Number) : [Number(r)]);

function instance(): Exports {
  if (w) return w;
  if (!module) throw new Error('The simulation engine is not loaded yet.');
  const text = (p: number, n: number) => dec.decode(new Uint8Array(w!.memory.buffer, p, n));
  w = new WebAssembly.Instance(module, {
    page: { tell: (p: number, n: number) => onNews?.(text(p, n)), now: () => performance.now(), crashed: (p: number, n: number) => { crash = text(p, n); },
      ask: (f: number, a: number, b: number, c: number) => { gave = numbers((asked[f] as unknown as (...x: number[]) => unknown)(a, b, c)); return gave[0]!; }, more: (i: number) => gave[i]!,
      // A yes or no, or a list (its length first; −1: no answer).
      ask_with: (f: number, p: number, n: number) => { const r = (asked[f] as unknown as (...x: unknown[]) => unknown)(...fromEngine<unknown[]>(text(p, n))); gave = Array.isArray(r) ? [r.length, ...(r as number[])] : [-1]; return r === false ? 0 : 1; } },
  }).exports as unknown as Exports;
  w.start();
  started++;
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

/** Call one of the engine's functions (sim/src/calls.rs, sim/src/api.rs). What it can't work out it throws. */
export const call = <T>(name: string, args: unknown): T => fromEngine<T>(ask('call', name, args));

/** Do a piece of long work here and now (sim/src/live.rs), told how it goes. */
export function work<T>(name: string, args: unknown, news?: (m: unknown) => void): T {
  onNews = news ? (t) => news(fromEngine(t)) : null;
  try { return fromEngine<T>(ask('work', name, args)); } finally { onNews = null; }
}

/** Something the engine keeps, as an argument. */
export interface Sent { $: number }
/**
 * Something the engine keeps between calls (a built car, a corner's solver, a table): sent as its number. `make` makes it
 * again when the engine was started anew (after a crash).
 */
export class Kept {
  private at = started;
  constructor(private id: number, private readonly make: () => number) { forgetting.register(this, { id, at: this.at }); }
  toJSON(): Sent {
    instance();
    if (this.at !== started) { this.id = this.make(); this.at = started; forgetting.register(this, { id: this.id, at: this.at }); }
    return { $: this.id };
  }
}
/** Kept things the page has dropped are dropped in the engine too. */
const forgetting = new FinalizationRegistry<{ id: number; at: number }>((k) => { if (k.at === started && w) call('forget', [k.id]); });
/** Make something the engine keeps: `name` gives its number. */
export const keepIn = (name: string, ...a: unknown[]): Kept => { const make = () => call<number>(name, a); return new Kept(make(), make); };
/** An object that travels as something kept. (Not one of its listed fields: comparing two objects compares what they say.) */
export const sentAs = <T extends object>(o: T, k: Kept): T => Object.defineProperty(o, 'toJSON', { value: () => k.toJSON(), enumerable: false, configurable: true });

/** A function of the engine's, by its name there (sim/src/calls.rs). */
export const engine = <F extends (...a: never[]) => unknown>(name: string): F => ((...a: unknown[]) => call(name, a)) as unknown as F;
/** As `engine`, for one whose arguments hold functions (or whose options do): the engine asks them as it goes. */
export const engineAsking = <F extends (...a: never[]) => unknown>(name: string): F => ((...a: unknown[]) => {
  const before = asked;
  asked = [...before];
  const sent = (v: unknown): unknown => (typeof v === 'function' ? { $fn: asked.push(v as (typeof asked)[number]) - 1 } : v);
  const withFns = (v: unknown): unknown => (v && typeof v === 'object' && !Array.isArray(v) && !('toJSON' in v) && Object.values(v).some((x) => typeof x === 'function') ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, sent(x)])) : sent(v));
  try { return call(name, a.map(withFns)); } finally { asked = before; }
}) as unknown as F;
