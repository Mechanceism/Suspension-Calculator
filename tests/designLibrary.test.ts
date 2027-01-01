import { describe, it, expect, beforeEach } from 'vitest';
import {
  openLibrary, driveKeys, libraryAdd, libraryHas, libraryRun, flushLibrary, exportLibrary, importLibrary, readLibraryBytes, libraryBytes,
  libraryRecent, libraryRecords, libraryMirror, useLibrary, sizeText, ENGINE_VERSION, LIBRARY_FORMAT, type DesignRecord,
} from '../src/app/designLibrary';
import type { TestRun } from '../src/core/tests/run';

const run = (time: number, passed = true): TestRun => ({
  severity: passed ? 'pass' : 'fail', passed, states: [], segments: [], time,
  ride: { frames: [{ t: 0 } as never, { t: 1 } as never], metrics: { roll: 1 } as never }, frames: [{ t: 0 } as never],
} as unknown as TestRun);
const problem = (x: number) => ({ designs: { FL: { geometry: { x }, mass: 1 } }, mass: 600 });
const segs = [{ distance: 50 }];
const opts = { onFail: 'report', ride: true };

describe('round 42, G10: the design library', () => {
  beforeEach(async () => {
    libraryMirror.write = null;
    useLibrary.setState({ reused: 0, differed: 0 });
    await openLibrary({ memory: true });
  });

  it('a drive\'s key is all of its inputs with the engine; the design part is its geometry alone', () => {
    const k = driveKeys(problem(1), segs, opts);
    expect(driveKeys(problem(1), segs, { ...opts, frames: true }).key).toBe(k.key);
    const moved = driveKeys(problem(2), segs, opts);
    expect(moved.key).not.toBe(k.key);
    expect(moved.design).not.toBe(k.design);
    expect(moved.rest).toBe(k.rest); // (the same test, the same car apart from its points)
    const other = driveKeys(problem(1), [{ distance: 51 }], opts);
    expect(other.design).toBe(k.design);
    expect(other.rest).not.toBe(k.rest);
    expect(k.geometry).toEqual({ FL: { x: 1 } });
    expect(k.car).toEqual({ designs: { FL: { geometry: null, mass: 1 } }, mass: 600 }); // (the rest of the car, kept to work its values out again)
    expect(ENGINE_VERSION).toHaveLength(16);
  });

  it('every drive is kept (a failed one too) and given back without its playback frames, counted as reused', async () => {
    const a = driveKeys(problem(1), segs, opts), b = driveKeys(problem(2), segs, opts);
    libraryAdd(a, 'Skidpad', run(12.5));
    libraryAdd(b, 'Skidpad', run(13, false));
    expect(libraryHas(a.key)).toBe(true); // (at once, before it is written)
    await flushLibrary();
    expect(useLibrary.getState().count).toBe(2);
    const back = (await libraryRun(b.key))!;
    expect(back.time).toBe(13);
    expect((await libraryRecords()).find((r) => r.key === b.key)!.car).toEqual({ designs: { FL: { geometry: null, mass: 1 } }, mass: 600 });
    expect(back.passed).toBe(false);
    expect(back.ride!.frames).toEqual([]);
    expect((back as { frames?: unknown }).frames).toBeUndefined();
    expect((back.ride as unknown as { metrics: unknown }).metrics).toEqual({ roll: 1 });
    expect(useLibrary.getState().reused).toBe(1);
    expect(await libraryRun('nothing')).toBeUndefined();
  });

  it('kept compressed, and what JSON can\'t hold (NaN, infinity) comes back as it was', async () => {
    const a = driveKeys(problem(1), segs, opts);
    const r = { ...run(12.5), plannedTime: Number.NaN, power: { peak: Number.POSITIVE_INFINITY, low: Number.NEGATIVE_INFINITY, list: [1, Number.NaN] } } as unknown as TestRun;
    libraryAdd(a, 'A', r);
    const guess = useLibrary.getState().bytes;
    await flushLibrary();
    expect(useLibrary.getState().bytes).toBeLessThan(guess * 2); // (what it takes stored)
    const back = (await libraryRun(a.key))! as unknown as { plannedTime: number; power: { peak: number; low: number; list: number[] } };
    expect(back.plannedTime).toBeNaN();
    expect(back.power.peak).toBe(Number.POSITIVE_INFINITY);
    expect(back.power.low).toBe(Number.NEGATIVE_INFINITY);
    expect(back.power.list[1]).toBeNaN();
    // And through a file.
    const file = await exportLibrary();
    await openLibrary({ memory: true });
    await importLibrary(file, { own: true, mirror: false });
    expect(((await libraryRun(a.key))! as unknown as { power: { peak: number } }).power.peak).toBe(Number.POSITIVE_INFINITY);
  });

  it('a drive asked for before it is written is given back from those waiting', async () => {
    const a = driveKeys(problem(1), segs, opts);
    libraryAdd(a, 'A', run(4));
    expect((await libraryRun(a.key))!.time).toBe(4);
  });

  it('the same design driven again is kept once; another time for it is flagged (the same run must give the same time)', async () => {
    const a = driveKeys(problem(1), segs, opts);
    libraryAdd(a, 'Skidpad', run(12.5));
    libraryAdd(a, 'Skidpad', run(12.5));
    expect(useLibrary.getState().differed).toBe(0);
    libraryAdd(a, 'Skidpad', run(12.6));
    expect(useLibrary.getState().differed).toBe(1);
    await flushLibrary();
    expect(useLibrary.getState().count).toBe(1);
    expect((await libraryRun(a.key))!.time).toBe(12.5);
  });

  it('the desktop folder is told of each batch written', async () => {
    const batches: number[] = [];
    libraryMirror.write = async (rs) => { batches.push(rs.length); };
    libraryAdd(driveKeys(problem(1), segs, opts), 'A', run(1));
    libraryAdd(driveKeys(problem(2), segs, opts), 'A', run(2));
    await flushLibrary();
    await flushLibrary(); // (nothing waiting: nothing written)
    expect(batches).toEqual([2]);
  });

  it('exported and imported: added as imported (kept, not given back); read back from the app\'s own folder, as it was', async () => {
    const a = driveKeys(problem(1), segs, opts), b = driveKeys(problem(2), segs, opts);
    libraryAdd(a, 'A', run(1));
    libraryAdd(b, 'B', run(2));
    const file = await exportLibrary();
    expect(file.size).toBeGreaterThan(0);
    expect((await readLibraryBytes(file)).records.map((r) => r.key).sort()).toEqual([a.key, b.key].sort());

    await openLibrary({ memory: true });
    expect(useLibrary.getState().count).toBe(0);
    const got = await importLibrary(file);
    expect(got).toEqual({ added: 2, same: 0, differed: 0, bad: 0 });
    expect(useLibrary.getState().count).toBe(2);
    expect(libraryHas(a.key)).toBe(false); // (imported: never the last word)
    expect((await libraryRecords()).every((r) => r.from === 'import')).toBe(true);
    expect(await importLibrary(file)).toEqual({ added: 0, same: 2, differed: 0, bad: 0 });

    await openLibrary({ memory: true });
    await importLibrary(file, { own: true, mirror: false });
    expect(libraryHas(a.key)).toBe(true);
  });

  it('a file\'s lines that aren\'t records are counted and left out; a file that isn\'t a library is refused', async () => {
    const good = (await readLibraryBytes(await libraryBytes([]))).records;
    expect(good).toEqual([]);
    const head = JSON.stringify({ format: LIBRARY_FORMAT, version: 1 });
    const rec: Partial<DesignRecord> = { key: 'k', design: 'd', rest: 'r', engine: ENGINE_VERSION, test: 'T', at: '2027-01-01T00:00:00Z', from: 'here', time: 3, passed: true, severity: 'pass', run: run(3), geometry: null, bytes: 10 };
    const text = [head, JSON.stringify(rec), '{"key":5}', 'not json', JSON.stringify({ ...rec, key: 'k2', time: 'fast' })].join('\n');
    const r = await readLibraryBytes(new Blob([text]));
    expect(r.records.map((x) => x.key)).toEqual(['k']);
    expect(r.bad).toBe(3);
    await expect(readLibraryBytes(new Blob(['{"hello":1}\n']))).rejects.toThrow(/design library/);
    await expect(readLibraryBytes(new Blob(['garbage']))).rejects.toThrow(/design library/);
  });

  it('the newest drives first, for the Results tab; sizes in words', async () => {
    libraryAdd(driveKeys(problem(1), segs, opts), 'First', run(1));
    await new Promise((ok) => setTimeout(ok, 5));
    libraryAdd(driveKeys(problem(2), segs, opts), 'Second', run(2));
    expect(libraryRecent(5).map((r) => r.test)).toEqual(['Second', 'First']);
    expect(libraryRecent(1)).toHaveLength(1);
    expect(sizeText(500)).toBe('1 kB');
    expect(sizeText(3 * 2 ** 20)).toBe('3.0 MB');
    expect(sizeText(1.5 * 2 ** 30)).toBe('1.5 GB');
  });
});
