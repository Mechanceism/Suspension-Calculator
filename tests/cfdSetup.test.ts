import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign } from '../src/app/store';
import { cfdCarOf, cfdCases, cfdZip, cfdResultsFromFiles, caseName, DEFAULT_CFD } from '../src/app/cfd/cfdSetup';
import { useCfd, setCfdSocketMaker, connectCfd, disconnectCfd, submitSweep, importJob } from '../src/app/cfd/cfdLink';
import { closedCheck } from '../src/core/cfd/mesh';
import type { CaseInfo } from '../src/core/cfd/openfoamCase';
import { aeroOf } from '../src/app/optimizer';

// Round 32, C5 / C7: the CFD cases built from the app's car, the case folders' zip, the results read back from a
// run's folder, and the link to the runner (here a stand-in on a fake socket).
const st = () => useApp.getState();

beforeEach(() => {
  st().applyDesign(defaultDesign(), null, null);
  useApp.setState({ notice: null });
});

function unzip(b: Uint8Array): { path: string; text: string; mode: number }[] {
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  const end = b.length - 22;
  const n = v.getUint16(end + 10, true);
  let at = v.getUint32(end + 16, true);
  const dec = new TextDecoder();
  const out: { path: string; text: string; mode: number }[] = [];
  for (let i = 0; i < n; i++) {
    const size = v.getUint32(at + 20, true), nameLen = v.getUint16(at + 28, true), off = v.getUint32(at + 42, true);
    const path = dec.decode(b.subarray(at + 46, at + 46 + nameLen));
    const lnl = v.getUint16(off + 26, true);
    out.push({ path, text: dec.decode(b.subarray(off + 30 + lnl, off + 30 + lnl + size)), mode: (v.getUint32(at + 38, true) >>> 16) & 0o777 });
    at += 46 + nameLen;
  }
  return out;
}

/** ESI's force.dat / moment.dat: a constant vector, n iterations. */
const dat = (kind: string, v: number[], n: number) => [`# ${kind}`, '#', '# Time  total_x  total_y  total_z',
  ...Array.from({ length: n }, (_, k) => [k + 1, ...v].join('\t'))].join('\n');
/** A finished case's postProcessing files, as a folder's paths. */
function ranFiles(dir: string, info: CaseInfo, n = 800): { path: string; text: string }[] {
  const out = [{ path: `${dir}/caseInfo.json`, text: JSON.stringify(info) }];
  for (const fo of [...info.parts.map((p) => p.forces), info.total]) {
    const F = fo === info.total ? [200, 10, -150] : [50, 2, -30];
    out.push({ path: `${dir}/postProcessing/${fo}/0/force.dat`, text: dat('Force', F, n) });
    out.push({ path: `${dir}/postProcessing/${fo}/0/moment.dat`, text: dat('Moment', [1, -20, 1], n) });
  }
  return out;
}

describe('the CFD cases from the app\'s car (round 32, C5)', () => {
  it('builds the car\'s body and wheels from its sizes, and a case per sweep condition', () => {
    const car = cfdCarOf(st())!;
    expect(car).not.toBeNull();
    expect(car.shape.parts.map((p) => p.name)).toContain('body');
    expect(car.shape.wheels).toHaveLength(4);
    for (const p of car.shape.parts) expect(closedCheck(p).closed, p.name).toBe(true);
    expect(car.design.rhF).toBeGreaterThan(0);
    expect(car.design.floorF).toBeGreaterThan(20);
    expect(car.plan.length).toBeGreaterThan(3);
    const cases = cfdCases(car);
    expect(cases).toHaveLength(car.plan.length);
    expect(new Set(cases.map((c) => c.info.name)).size).toBe(cases.length);
    expect(cases[0]!.info.name).toMatch(/^c01_/);
    expect(cases.every((c) => /^[A-Za-z0-9_]+$/.test(c.info.name))).toBe(true);
    expect(caseName(9, { rhF: 0, rhR: 0, yaw: 5, roll: 0, speed: 30, why: 'Yaw +5°, design' })).toBe('c10_Yaw_5_design');
  });

  it('zips the cases with their run scripts runnable and a README', () => {
    const car = cfdCarOf(st())!;
    const z = cfdZip(car, { ...DEFAULT_CFD, cores: 2 });
    const files = unzip(z.bytes);
    const root = z.folder;
    expect(files.find((f) => f.path === `${root}/Allrun-all`)!.mode).toBe(0o755);
    expect(files.find((f) => f.path === `${root}/README.txt`)!.text).toContain('sh ./Allrun-all');
    const allruns = files.filter((f) => f.path.endsWith('/Allrun') && f.path !== `${root}/Allrun-all`);
    expect(allruns).toHaveLength(z.cases);
    expect(allruns.every((f) => f.mode === 0o755)).toBe(true);
    expect(allruns[0]!.text).toContain('decomposePar');
    expect(files.filter((f) => f.path.endsWith('caseInfo.json'))).toHaveLength(z.cases);
    expect(files.some((f) => /constant\/triSurface\/body\.stl$/.test(f.path))).toBe(true);
    expect(files.filter((f) => !f.path.endsWith('/Allrun') && !f.path.endsWith('Allrun-all')).every((f) => f.mode === 0)).toBe(true);
  });

  it('reads a run\'s folder back (any folder above it, a restart\'s later times) and imports it as the aero file', () => {
    const car = cfdCarOf(st())!;
    const cases = cfdCases(car).slice(0, 3);
    const files = [
      ...ranFiles(`picked/${cases[0]!.info.name}`, cases[0]!.info),
      ...ranFiles(`picked/${cases[1]!.info.name}`, cases[1]!.info),
      { path: `picked/${cases[2]!.info.name}/caseInfo.json`, text: JSON.stringify(cases[2]!.info) },
      { path: 'picked/other/caseInfo.json', text: '{"format":"else"}' },
    ];
    const r = cfdResultsFromFiles(files);
    expect(r.results.map((x) => x.name)).toEqual([cases[0]!.info.name, cases[1]!.info.name]);
    expect(r.skipped.join('\n')).toMatch(/no forces yet/);
    expect(r.skipped.join('\n')).toMatch(/not a Suspension Calculator case/);
    expect(r.ref).toEqual(car.ref);
    // (q·CdA = the drag: along the car's heading at yaw 0, so the tunnel's X.)
    const q = 0.5 * 1.225 * cases[0]!.info.condition.speed ** 2;
    expect(r.results[0]!.total.CdA).toBeCloseTo(200 / q, 3);
  });
});

describe('the link to the CFD runner (round 32, C7)', () => {
  it('pairs, submits the sweep, follows it, and imports its results into the Aero panel', async () => {
    const sent: Record<string, unknown>[] = [];
    let job: { id: string; name: string; cases: { name: string; files: Record<string, string> }[] } | null = null;
    type H<E> = ((e: E) => void) | null;
    const fake: { readyState: number; onopen: H<Event>; onmessage: H<MessageEvent>; onclose: H<CloseEvent>; onerror: H<Event>; send(t: string): void; close(): void } = {
      readyState: 1, onopen: null, onmessage: null, onclose: null, onerror: null,
      send(t: string) {
        const m = JSON.parse(t);
        sent.push(m);
        const reply = (x: object) => queueMicrotask(() => fake.onmessage?.({ data: JSON.stringify({ ...x, ...(m.id ? { re: m.id } : {}) }) } as MessageEvent));
        const summary = () => (job ? [{ id: job.id, name: job.name, created: '', cases: job.cases.map((c) => ({ name: c.name, status: 'done' })) }] : []);
        if (m.type === 'hello') reply(m.code === '123456' ? { type: 'welcome' } : { type: 'error', text: 'Wrong code' });
        else if (m.type === 'cfd.status') reply({ type: 'cfd.status', runner: 1, openfoam: { version: 'v2512', dir: '/usr/lib/openfoam/openfoam2512' }, cores: 3, cpus: 4, wsl: true, folder: '~/sc-cfd', jobs: summary(), progress: null });
        else if (m.type === 'cfd.submit') { job = m.job; reply({ type: 'cfd.submitted', ok: true, job: m.job.id }); }
        else if (m.type === 'cfd.results') {
          reply({ type: 'cfd.results', job: m.job, cases: job!.cases.map((c) => {
            const info = JSON.parse(c.files['caseInfo.json']!) as CaseInfo;
            const outputs: Record<string, { force: string[]; moment: string[] }> = {};
            for (const f of ranFiles('x', info)) {
              const mm = f.path.match(/postProcessing\/([^/]+)\/0\/(force|moment)\.dat$/);
              if (mm) (outputs[mm[1]!] ??= { force: [], moment: [] })[mm[2] as 'force' | 'moment'].push(f.text);
            }
            return { name: c.name, status: 'done', info, outputs };
          }) });
        }
      },
      close() { fake.onclose?.({} as CloseEvent); },
    };
    setCfdSocketMaker(() => { queueMicrotask(() => fake.onopen?.({} as Event)); return fake as never; });
    const tick = () => new Promise((r) => setTimeout(r, 0));

    connectCfd('111111');
    await tick(); await tick();
    expect(useCfd.getState().status).toBe('error');
    connectCfd('123456');
    await tick(); await tick(); await tick();
    expect(useCfd.getState().status).toBe('linked');
    expect(useCfd.getState().runner?.openfoam?.version).toBe('v2512');

    const r = await submitSweep();
    expect(r.error).toBeUndefined();
    expect(job!.cases.length).toBe(cfdCarOf(st())!.plan.length);
    expect(Object.keys(job!.cases[0]!.files)).toContain('system/snappyHexMeshDict');
    expect(useCfd.getState().jobs).toHaveLength(1);

    // The runner's push when the last case is done says so.
    fake.onmessage!({ data: JSON.stringify({ type: 'cfd.caseDone', job: job!.id, case: job!.cases.at(-1)!.name, status: 'done' }) } as MessageEvent);
    expect(st().notice?.text).toMatch(/has finished: \d+ of \d+ cases ran/);

    expect(await importJob(job!.id)).toBe(true);
    expect(aeroOf(st())?.model.name).toMatch(/OpenFOAM/);
    expect(st().aero?.on).toBe(true);
    expect(useCfd.getState().imported).toContain(job!.id);
    disconnectCfd();
    expect(useCfd.getState().status).toBe('off');
  });
});
