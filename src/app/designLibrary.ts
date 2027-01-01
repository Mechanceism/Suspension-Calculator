/**
 * Round 42, G10 (the user, on the ideas for later: "Begin mapping out the permutations … create a database"; then "Every
 * design including the rejected ones", "One folder … so every project can use it", "keep all the trials saved in browser
 * like how designs are and have an export option … Then people can share and grow libraries too"; "We need to make sure
 * there is a way it isn't forgotten"): the design library — every test drive, kept for good, one for every project.
 *
 * Each record: the drive's result (its run without the playback frames: all of the rest, so a drive given back scores as
 * it did; stored compressed, about 30 kB), the test, when, and three keys —
 *  - `key`: everything that decides the result (the car as built for the drive, the course, the options, the engine's
 *    version): a drive asked again with the same key is the same result, so it is given back instead of driven again;
 *  - `design`: the suspension design itself (its geometry), and `rest`: everything else. The same design on another car,
 *    course or engine has the same `design` and another `rest`: not reused as a time, still there to learn from (the map
 *    and the learned model, rounds 44–45).
 * A physics change (a new engine) makes every older record out of date: it stays, marked so, and is never given back.
 *
 * Kept in the browser's database storage (IndexedDB; the desktop app's window has one too), asked to be kept for good
 * (the browser says whether it promises it: when it doesn't, the Results tab says so and offers the export). The desktop
 * app also writes it to a folder of its own (designLibraryFolder.ts), read back when the window's storage is empty (after
 * a reinstall). Export / Import: a `.susplib` file (gzip of one JSON line a record), to move it or share it; an import
 * adds, a record already there is kept once, and the same key with another time is flagged (it should never happen: the
 * runs are deterministic). Nothing is ever deleted by itself; past 1 GB the Results tab warns.
 */
import { create } from 'zustand';
import type { TestRun } from '../core/tests/run';
import engineBuild from '../sim/sim.source.json';
import { hashText } from './runMemo';

/** The engine's version: its source's hash (what decides the physics). */
export const ENGINE_VERSION: string = (engineBuild as { source: string }).source.slice(0, 16);
export const LIBRARY_FORMAT = 'suspension-calculator-library';
export const LIBRARY_EXT = '.susplib';
/** Past this the Results tab warns (nothing is deleted). */
export const LIBRARY_WARN_BYTES = 2 ** 30;

export interface DesignRecord {
  key: string;
  design: string;
  rest: string;
  engine: string;
  /** The test's name, and when it was driven (ISO). */
  test: string;
  at: string;
  /** Driven here, or imported from a file (never the last word: the design a run keeps is driven again here). */
  from: 'here' | 'import';
  /** In short: the test's time (s; null: none), whether it passed, how. */
  time: number | null;
  passed: boolean;
  severity: string;
  /** The run as driven, without its playback frames. */
  run: TestRun;
  /** The design's geometry (each design by its root corner), to go back to it. */
  geometry: unknown;
  /**
   * The rest of the car as built for the drive (the problem without the geometry, about 9 kB): with the geometry, all that
   * is needed to work out any of the design's values again (its goal values, for the map: round 44).
   */
  car: unknown;
  /** About how many bytes it takes. */
  bytes: number;
}
/** What the Results tab shows of it. */
export interface LibraryState {
  ready: boolean;
  count: number;
  bytes: number;
  /** Records made by another engine (out of date), and drives whose time differed from one already kept. */
  stale: number;
  differed: number;
  /** Whether the browser promises to keep it ('yes'), might clear it when space runs low ('no'), or can't say. */
  kept: 'yes' | 'no' | 'unknown';
  /** Drives given back from the library instead of driven (since the page opened). */
  reused: number;
  error: string | null;
}
export const useLibrary = create<LibraryState>(() => ({ ready: false, count: 0, bytes: 0, stale: 0, differed: 0, kept: 'unknown', reused: 0, error: null }));

// ---------------------------------------------------------------- where it is kept

/** A drive in short: what the Results tab lists, and what is read as the library opens (not the runs themselves). */
export interface DesignBrief {
  key: string; test: string; at: string; time: number | null; passed: boolean; engine: string; bytes: number; here: boolean;
  /** Round 44: everything but the geometry (the same car, course and engine): the drives a map compares. */
  rest: string;
  /** Round 44: each design's main points (MAP_POINTS, x y z each), by its root corner: where the drive sits on a map. */
  pts: Record<string, number[]>;
}
/** Round 44: the points a map can be drawn over, as the engine's geometry names them. */
export const MAP_POINTS = [['uca', 'fwd'], ['uca', 'aft'], ['uca', 'out'], ['lca', 'fwd'], ['lca', 'aft'], ['lca', 'out'], ['tieRod', 'inner'], ['tieRod', 'outer']] as const;
/** The main points of each design's geometry (3 numbers a point; NaN where a design hasn't it). */
export function pointsOf(geometry: unknown): Record<string, number[]> {
  const out: Record<string, number[]> = {};
  for (const [root, g] of Object.entries((geometry ?? {}) as Record<string, Record<string, Record<string, { x: number; y: number; z: number }>> | null>)) {
    if (!g) continue;
    out[root] = MAP_POINTS.flatMap(([a, b]) => { const p = g[a]?.[b]; return p ? [p.x, p.y, p.z] : [NaN, NaN, NaN]; });
  }
  return out;
}
const brief = (r: Pick<DesignRecord, 'key' | 'test' | 'at' | 'time' | 'passed' | 'engine' | 'bytes' | 'from' | 'rest' | 'geometry'>): DesignBrief => ({
  key: r.key, test: r.test, at: r.at, time: r.time, passed: r.passed, engine: r.engine, bytes: r.bytes, here: r.from === 'here', rest: r.rest, pts: pointsOf(r.geometry),
});
/**
 * A record as stored: its run compressed (gzip of its JSON: about a third of the 90-odd kB a drive's run takes; where the
 * browser can't compress, as it is). `bytes`: what it takes stored.
 */
/**
 * JSON that keeps what plain JSON loses: NaN and ±Infinity (a run's unfinished values) come back as they were, so a drive
 * given back scores exactly as when it was driven.
 */
const NON_FINITE = '$num';
const keepNumbers = (_k: string, v: unknown) => (typeof v === 'number' && !Number.isFinite(v) ? { [NON_FINITE]: String(v) } : v);
const backNumbers = (_k: string, v: unknown) => (v && typeof v === 'object' && !Array.isArray(v) && Object.keys(v).length === 1 && typeof (v as Record<string, unknown>)[NON_FINITE] === 'string' ? Number((v as Record<string, string>)[NON_FINITE]) : v);
export const toJson = (v: unknown): string => JSON.stringify(v, keepNumbers);
export const fromJson = <T>(text: string): T => JSON.parse(text, backNumbers) as T;
type Stored = Omit<DesignRecord, 'run' | 'car'> & { run?: TestRun; car?: unknown; packed?: ArrayBuffer };
async function pack(r: DesignRecord): Promise<Stored> {
  if (typeof CompressionStream === 'undefined') return { ...r, bytes: toJson(r).length };
  const text = toJson({ run: r.run, car: r.car });
  const packed = await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer();
  const { run: _r, car: _c, ...rest } = r;
  return { ...rest, packed, bytes: packed.byteLength + JSON.stringify(rest).length };
}
async function unpack(s: Stored): Promise<DesignRecord> {
  if (s.run || !s.packed) return s as DesignRecord;
  const { packed, ...rest } = s;
  const { run, car } = fromJson<{ run: TestRun; car: unknown }>(await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).text());
  return { ...rest, run, car };
}

interface Store {
  /** Every drive in short (the library opening). */
  briefs(): Promise<DesignBrief[]>;
  /** Every record (an export, a folder newly set). */
  all(): Promise<DesignRecord[]>;
  get(key: string): Promise<DesignRecord | undefined>;
  /** Written; what each takes stored. */
  put(records: readonly DesignRecord[]): Promise<DesignBrief[]>;
}
/** The browser's database storage: the records, and beside them each in short. */
function indexedStore(): Store | null {
  if (typeof indexedDB === 'undefined') return null;
  let db: Promise<IDBDatabase> | null = null;
  const open = () => (db ??= new Promise<IDBDatabase>((ok, fail) => {
    const r = indexedDB.open('suspension-calculator-library', 3);
    r.onupgradeneeded = (e) => {
      const d = r.result, t = r.transaction!;
      if (!d.objectStoreNames.contains('designs')) d.createObjectStore('designs', { keyPath: 'key' });
      // (Version 1 had the records only, version 2 short entries without the points: each one's made again from it.)
      if (d.objectStoreNames.contains('briefs') && e.oldVersion < 3) d.deleteObjectStore('briefs');
      if (!d.objectStoreNames.contains('briefs')) {
        const b = d.createObjectStore('briefs', { keyPath: 'key' });
        if (e.oldVersion >= 1) t.objectStore('designs').openCursor().onsuccess = (c) => {
          const at = (c.target as IDBRequest<IDBCursorWithValue | null>).result;
          if (at) { b.put(brief(at.value as DesignRecord)); at.continue(); }
        };
      }
    };
    r.onsuccess = () => ok(r.result);
    r.onerror = () => fail(r.error ?? new Error('The browser storage could not be opened.'));
  }));
  const tx = async <T>(names: string[], mode: IDBTransactionMode, f: (t: IDBTransaction) => IDBRequest<T> | void): Promise<T> => {
    const d = await open();
    return new Promise<T>((ok, fail) => {
      const t = d.transaction(names, mode), r = f(t);
      t.oncomplete = () => ok(r ? r.result : (undefined as T));
      t.onerror = () => fail(t.error ?? new Error('The library could not be read or written.'));
      t.onabort = () => fail(t.error ?? new Error('The library could not be written (the disk may be full).'));
    });
  };
  return {
    briefs: () => tx<DesignBrief[]>(['briefs'], 'readonly', (t) => t.objectStore('briefs').getAll() as IDBRequest<DesignBrief[]>),
    all: async () => Promise.all((await tx<Stored[]>(['designs'], 'readonly', (t) => t.objectStore('designs').getAll() as IDBRequest<Stored[]>)).map(unpack)),
    get: async (key) => { const s = await tx<Stored | undefined>(['designs'], 'readonly', (t) => t.objectStore('designs').get(key) as IDBRequest<Stored | undefined>); return s && unpack(s); },
    put: async (records) => {
      // (Compressed first: a transaction ends as soon as it waits on anything else.)
      const stored = await Promise.all(records.map(pack));
      const briefs = stored.map(brief);
      await tx<void>(['designs', 'briefs'], 'readwrite', (t) => {
        const d = t.objectStore('designs'), b = t.objectStore('briefs');
        stored.forEach((s, i) => { d.put(s); b.put(briefs[i]); });
      });
      return briefs;
    },
  };
}
/** In memory only (no database storage: the tests, a private window that refuses it); stored the same way. */
function memoryStore(): Store {
  const m = new Map<string, Stored>();
  return {
    briefs: async () => [...m.values()].map(brief),
    all: async () => Promise.all([...m.values()].map(unpack)),
    get: async (k) => { const s = m.get(k); return s && unpack(s); },
    put: async (rs) => { const out: DesignBrief[] = []; for (const r of rs) { const s = await pack(r); m.set(r.key, s); out.push(brief(s)); } return out; },
  };
}
let store: Store = memoryStore();
/** Opened (the app opens it as it starts): until then nothing is kept or given back (the tests that don't open it). */
let opened = false;
/** Each drive in short, in memory, so a drive can be looked up at once. */
const index = new Map<string, DesignBrief>();
/** The desktop app's folder, once it's set up (designLibraryFolder.ts): told of each batch written. */
export const libraryMirror: { write: ((records: readonly DesignRecord[]) => Promise<void>) | null } = { write: null };

const totals = () => {
  let bytes = 0, stale = 0;
  for (const e of index.values()) { bytes += e.bytes; if (e.engine !== ENGINE_VERSION) stale++; }
  return { count: index.size, bytes, stale };
};
/**
 * The library opened (once, as the app starts): its keys read into memory, and the browser asked to keep it for good. `over`:
 * another store (the tests).
 */
export async function openLibrary(over?: { memory: boolean }): Promise<void> {
  try {
    opened = true;
    store = over?.memory ? memoryStore() : indexedStore() ?? memoryStore();
    index.clear();
    for (const b of await store.briefs()) index.set(b.key, b);
    useLibrary.setState({ ready: true, error: null, ...totals(), kept: over?.memory ? 'unknown' : await keptForGood() });
  } catch (e) {
    store = memoryStore();
    useLibrary.setState({ ready: true, error: `The library can’t be kept in this browser (${e instanceof Error ? e.message : String(e)}): drives are kept until the page closes. Export to keep them.` });
  }
}
/** Asks the browser to keep the storage for good, and says whether it does. */
async function keptForGood(): Promise<LibraryState['kept']> {
  try {
    const s = typeof navigator !== 'undefined' ? navigator.storage : undefined;
    if (!s?.persist) return 'unknown';
    if (await s.persisted()) return 'yes';
    return (await s.persist()) ? 'yes' : 'no';
  } catch { return 'unknown'; }
}
/** Ask again (a button: a browser may say yes once the site is used more, or bookmarked). */
export async function askToKeep(): Promise<void> { useLibrary.setState({ kept: await keptForGood() }); }

// ---------------------------------------------------------------- drives in, drives back

/** A drive's keys: all of its inputs with the engine's version, the design alone, and the rest. */
export function driveKeys(problem: { designs: Partial<Record<string, { geometry?: unknown } | undefined>> }, segments: unknown, opts: object): { key: string; design: string; rest: string; geometry: unknown; car: unknown } {
  const { frames: _f, onFrame: _o, ...o } = opts as { frames?: unknown; onFrame?: unknown };
  const geometry = Object.fromEntries(Object.entries(problem.designs).map(([k, d]) => [k, d?.geometry ?? null]));
  // (The optimizer's own bounds, `variables`, move with the design and no drive reads them (the engine's car has no such
  // field): left out, or every design moved would be a different car.)
  const { variables: _v, ...kept } = problem as typeof problem & { variables?: unknown };
  const without = { ...kept, designs: Object.fromEntries(Object.entries(problem.designs).map(([k, d]) => [k, d ? { ...d, geometry: null } : d])) };
  const rest = hashText(JSON.stringify([without, segments, o, ENGINE_VERSION]));
  const design = hashText(JSON.stringify(geometry));
  return { key: hashText(`${design}|${rest}`), design, rest, geometry, car: without };
}
/** The run without what only replays it. */
const slim = (run: TestRun): TestRun => {
  const { frames: _f, ride, ...rest } = run;
  return { ...rest, ...(ride ? { ride: { ...ride, frames: [] } } : {}) } as TestRun;
};
/**
 * Whether a drive with this key is kept, driven here by this engine: only then is it given back (an imported one is never the
 * last word: it is driven again).
 */
export const libraryHas = (key: string): boolean => { if (!opened) return false; const e = index.get(key); return !!e && e.here && e.engine === ENGINE_VERSION; };
/** The kept run of a drive (counted as reused), or undefined. */
export async function libraryRun(key: string): Promise<TestRun | undefined> {
  if (!libraryHas(key)) return undefined;
  try {
    const r = queue.find((q) => q.key === key) ?? await store.get(key);
    if (r) useLibrary.setState((s) => ({ reused: s.reused + 1 }));
    return r?.run;
  } catch { return undefined; }
}
let queue: DesignRecord[] = [];
let flushing: Promise<void> | null = null;
/** A drive kept (written a moment later, with the others of its batch). */
export function libraryAdd(keys: ReturnType<typeof driveKeys>, test: string, run: TestRun): void {
  if (!opened) return;
  const had = index.get(keys.key);
  const time = run.time ?? null;
  if (had && had.engine === ENGINE_VERSION && had.here) {
    if (had.time !== time && !(had.time !== null && time !== null && Math.abs(had.time - time) < 1e-9)) useLibrary.setState((s) => ({ differed: s.differed + 1 }));
    return;
  }
  const r: DesignRecord = { ...keys, engine: ENGINE_VERSION, test, at: new Date().toISOString(), from: 'here', time, passed: run.passed, severity: run.severity, run: slim(run), bytes: 0 };
  r.bytes = toJson(r).length;
  index.set(r.key, brief(r));
  queue.push(r);
  useLibrary.setState(totals());
  if (!flushing) flushing = new Promise((ok) => setTimeout(ok, 1000)).then(flushLibrary);
}
/** The drives waiting written now (a run ending, the page closing, a test). */
export async function flushLibrary(): Promise<void> {
  const batch = queue;
  queue = [];
  flushing = null;
  if (!batch.length) return;
  try {
    // (What each takes stored, compressed, in place of the guess made when it was added.)
    for (const b of await store.put(batch)) if (index.has(b.key)) index.set(b.key, b);
    useLibrary.setState(totals());
    await libraryMirror.write?.(batch);
  } catch (e) { useLibrary.setState({ error: `Some drives couldn’t be kept (${e instanceof Error ? e.message : String(e)}).` }); }
}

// ---------------------------------------------------------------- export, import

/** Records as a `.susplib` file's bytes: a header line, then one record a line, compressed. */
export async function libraryBytes(records: readonly DesignRecord[]): Promise<Blob> {
  const head = JSON.stringify({ format: LIBRARY_FORMAT, version: 1, engine: ENGINE_VERSION, count: records.length, exported: new Date().toISOString() });
  const text = [head, ...records.map((r) => toJson(r))].join('\n') + '\n';
  const raw = new Blob([text], { type: 'application/x-ndjson' });
  if (typeof CompressionStream === 'undefined') return raw;
  return new Response(raw.stream().pipeThrough(new CompressionStream('gzip'))).blob();
}
/** The whole library as a file's bytes. */
export async function exportLibrary(): Promise<Blob> {
  await flushLibrary();
  return libraryBytes(await store.all());
}
/** A `.susplib` file's records (gzip or plain), each checked; `bad`: lines that aren't one. */
export async function readLibraryBytes(blob: Blob): Promise<{ records: DesignRecord[]; bad: number }> {
  const head = new Uint8Array(await blob.slice(0, 2).arrayBuffer());
  const zipped = head[0] === 0x1f && head[1] === 0x8b;
  const text = zipped ? await new Response(blob.stream().pipeThrough(new DecompressionStream('gzip'))).text() : await blob.text();
  const lines = text.split('\n').filter((l) => l.trim());
  let first: { format?: string } | null = null;
  try { first = lines.length ? (JSON.parse(lines[0]!) as { format?: string }) : null; } catch { /* (not one) */ }
  if (first?.format !== LIBRARY_FORMAT) throw new Error('This isn’t a design library file (.susplib).');
  const records: DesignRecord[] = [];
  let bad = 0;
  for (const l of lines.slice(1)) {
    try {
      const r = fromJson<DesignRecord>(l);
      const ok = typeof r.key === 'string' && typeof r.design === 'string' && typeof r.rest === 'string' && typeof r.engine === 'string' && typeof r.test === 'string' && typeof r.at === 'string'
        && (r.time === null || typeof r.time === 'number') && typeof r.passed === 'boolean' && !!r.run && typeof r.run === 'object';
      if (ok) records.push({ ...r, bytes: typeof r.bytes === 'number' ? r.bytes : l.length }); else bad++;
    } catch { bad++; }
  }
  return { records, bad };
}
/**
 * A library file added: a record already kept stays as it is (the same time: `same`; another: `differed`, flagged), the
 * others are added (`added`), marked as imported. `mirror`: also written to the desktop app's folder (not when it is read
 * back from there).
 */
export async function importLibrary(blob: Blob, o: { from?: DesignRecord['from']; own?: boolean; mirror?: boolean } = {}): Promise<{ added: number; same: number; differed: number; bad: number }> {
  const { records, bad } = await readLibraryBytes(blob);
  const add: DesignRecord[] = [];
  let same = 0, differed = 0;
  for (const r of records) {
    const had = index.get(r.key);
    if (had) { if (had.engine === r.engine && had.time !== r.time) differed++; else same++; continue; }
    // (`own`: read back from the app's own folder: each as it was kept, driven here or imported.)
    const rec = { ...r, from: o.own ? r.from : o.from ?? 'import' } as DesignRecord;
    index.set(rec.key, brief(rec));
    add.push(rec);
  }
  if (add.length) {
    for (const b of await store.put(add)) index.set(b.key, b);
    if (o.mirror !== false) await libraryMirror.write?.(add);
  }
  useLibrary.setState((s) => ({ ...totals(), differed: s.differed + differed }));
  return { added: add.length, same, differed, bad };
}
/** Every record, for the Results tab (newest first). */
export async function libraryRecords(): Promise<DesignRecord[]> {
  await flushLibrary();
  return (await store.all()).sort((a, b) => b.at.localeCompare(a.at));
}
/** The newest `n` drives in short (the Results tab's list), without reading the records. */
export function libraryRecent(n: number): DesignBrief[] {
  return [...index.values()].sort((a, b) => b.at.localeCompare(a.at)).slice(0, n);
}
/** Round 44: every drive in short (the map's data), without reading the records. */
export const libraryBriefs = (): DesignBrief[] => [...index.values()];
/** Round 44: one drive's whole record (the map going to a design), or undefined. */
export async function libraryRecord(key: string): Promise<DesignRecord | undefined> {
  return queue.find((q) => q.key === key) ?? (await store.get(key).catch(() => undefined));
}
/** The library's size in words. */
export function sizeText(bytes: number): string {
  return bytes >= 2 ** 30 ? `${(bytes / 2 ** 30).toFixed(1)} GB` : bytes >= 2 ** 20 ? `${(bytes / 2 ** 20).toFixed(1)} MB` : `${Math.max(1, Math.round(bytes / 1024))} kB`;
}
