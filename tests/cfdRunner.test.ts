import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn, spawnSync, type ChildProcess } from 'child_process';
import { cfdRunnerPy } from '../src/app/cfd/runnerPy';
import { makeFakeOpenfoam, FAKE_FORCES } from './fakeOpenfoam';
import { genericBody } from '../src/core/cfd/genericBody';
import { openfoamCase, type CaseInfo } from '../src/core/cfd/openfoamCase';
import { caseResult, aeroFileFromResults, type ForcesFiles } from '../src/core/cfd/results';
import { tunnelFrame, sixFromForces } from '../src/core/cfd/tunnel';
import { readAero6 } from '../src/core/vehicle/aeroTable';
import type { P3 } from '../src/core/cfd/mesh';

// Round 32, C6: the runner (Python, as downloaded) run against a stand-in OpenFOAM, linked over a real WebSocket.
const python = ['python3', 'python'].find((p) => spawnSync(p, ['--version']).status === 0);
const gitBash = 'C:/Program Files/Git/bin/bash.exe';
const bash = process.platform === 'win32' ? (fs.existsSync(gitBash) ? gitBash : undefined) : (spawnSync('bash', ['--version']).status === 0 ? 'bash' : undefined);
const can = !!python && !!bash;

const shape = genericBody({
  wheelbase: 2600, groundY: -300, floor: { front: 140, rear: 150 }, around: 16, along: 12,
  wheels: (['FL', 'FR', 'RL', 'RR'] as const).map((id) => ({ id, center: [id.endsWith('L') ? 760 : -760, -10, id.startsWith('F') ? 0 : -2600] as P3, radius: 315, width: 205 })),
});
const design = { wheelbase: 2600, rhF: 300, rhR: 300, groundY: -300, floorF: 140 };
const ref: P3 = [0, 0, -1300];
const caseFor = (name: string, yaw: number) => openfoamCase({ name, shape, design, condition: { rhF: 300, rhR: 300, yaw, roll: 0, speed: 30 }, ref, mesh: 'coarse', iterations: 150, average: 60 });

interface Link { ws: WebSocket; got: Record<string, unknown>[]; wait: (pred: (m: Record<string, unknown>) => boolean, ms?: number) => Promise<Record<string, unknown>>; ask: (m: object) => void }

describe.skipIf(!can)('the OpenFOAM runner (round 32, C6)', () => {
  let dir: string, of: string, runnerFile: string;
  const procs: ChildProcess[] = [];

  beforeAll(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sc-cfd-'));
    of = makeFakeOpenfoam(dir);
    runnerFile = path.join(dir, 'sc_cfd_runner.py');
    fs.writeFileSync(runnerFile, cfdRunnerPy());
  });
  /**
   * On Windows, the stand-in's programs left running (Git Bash's processes lose their Windows parent, so no tree-kill
   * reaches them; on Linux the runner stops a step's whole process group): found by this test's folder in their
   * command line.
   */
  const killStrays = () => {
    if (process.platform !== 'win32') return;
    const tag = path.basename(dir);
    spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*${tag}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
  };
  /** Stop the runner of a folder alone, whatever it started left running (Windows; elsewhere `stop` does). */
  const killRunner = (folder: string) => {
    if (process.platform !== 'win32') return;
    spawnSync('powershell', ['-NoProfile', '-Command', `Get-CimInstance Win32_Process | Where-Object { $_.ProcessId -ne $PID -and $_.CommandLine -like '*--folder*${path.basename(dir)}*${path.basename(folder)}*' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`]);
  };
  afterAll(() => {
    for (const p of procs) p.kill();
    killStrays();
    fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
  });

  /** Start a runner; resolves with its pairing code once it says it. */
  const start = (folder: string, port: number, extra: string[] = [], env: Record<string, string> = {}) => new Promise<{ code: string; proc: ChildProcess; out: () => string }>((resolve, reject) => {
    const p = spawn(python!, ['-u', runnerFile, '--folder', folder, '--port', String(port), '--openfoam', of, '--bash', bash!, '--cores', '1', ...extra], {
      env: { ...process.env, FAKE_PY: python!, FAKE_FORCES: JSON.stringify(FAKE_FORCES), ...env },
    });
    procs.push(p);
    let out = '';
    const t = setTimeout(() => reject(new Error(`no code: ${out}`)), 20000);
    p.stdout!.on('data', (d) => { out += String(d); const m = out.match(/Pairing code: (\d{6})/); if (m) { clearTimeout(t); resolve({ code: m[1]!, proc: p, out: () => out }); } });
    p.stderr!.on('data', (d) => { out += String(d); });
  });
  // (On Windows its whole tree: a program it started would keep its files open.)
  const stop = (p: ChildProcess) => new Promise<void>((resolve) => {
    p.once('exit', () => setTimeout(resolve, process.platform === 'win32' ? 500 : 0));
    if (process.platform === 'win32') spawnSync('taskkill', ['/pid', String(p.pid), '/T', '/F']); else p.kill();
  });

  const link = (port: number, code: string) => new Promise<Link>((resolve, reject) => {
    const ws = new WebSocket(`ws://127.0.0.1:${port}`);
    const got: Record<string, unknown>[] = [];
    const waiters: { pred: (m: Record<string, unknown>) => boolean; res: (m: Record<string, unknown>) => void }[] = [];
    const l: Link = {
      ws, got,
      wait: (pred, ms = 60000) => new Promise((res, rej) => {
        const hit = got.find(pred);
        if (hit) { got.splice(got.indexOf(hit), 1); return res(hit); }
        const t = setTimeout(() => rej(new Error(`timed out; got ${JSON.stringify(got.map((m) => m.type))}`)), ms);
        waiters.push({ pred, res: (m) => { clearTimeout(t); res(m); } });
      }),
      ask: (m) => ws.send(JSON.stringify(m)),
    };
    ws.onmessage = (e) => {
      const m = JSON.parse(String(e.data));
      const w = waiters.find((x) => x.pred(m));
      if (w) { waiters.splice(waiters.indexOf(w), 1); w.res(m); } else got.push(m);
    };
    ws.onerror = () => reject(new Error('no connection'));
    ws.onopen = () => { ws.send(JSON.stringify({ type: 'hello', code, app: 'Suspension Calculator', protocol: 3 })); resolve(l); };
  });

  /** The six components the stand-in's forces make, for a case. */
  const expected = (info: CaseInfo, role: 'car' | 'part' | 'wheel') => {
    const v = FAKE_FORCES[role]!;
    return sixFromForces(tunnelFrame(info.design, info.condition), v.F, v.M, info.air.rho, info.condition.speed);
  };

  it('pairs, says what it found, runs a sweep’s cases in order with progress, and sends results the app reads', async () => {
    const folder = path.join(dir, 'q1'), port = 47950 + Math.floor(Math.random() * 40);
    const r = await start(folder, port, [], { FAKE_DELAY: '0.03' });
    const l = await link(port, r.code);
    await l.wait((m) => m.type === 'welcome');
    const st = await l.wait((m) => m.type === 'cfd.status');
    expect(st).toMatchObject({ openfoam: { dir: of }, cores: 1, jobs: [] });
    const cases = [caseFor('yaw0', 0), caseFor('yaw5', 5)];
    l.ask({ type: 'cfd.submit', id: 1, job: { id: 'sweep1', name: 'Test sweep', cases: cases.map((c) => ({ name: c.info.name, files: c.files })) } });
    expect(await l.wait((m) => m.type === 'cfd.submitted')).toMatchObject({ ok: true, re: 1 });
    // Progress while it solves.
    const prog = await l.wait((m) => m.type === 'cfd.progress' && m.stage === 'simpleFoam' && (m.iteration as number) > 0);
    expect(prog).toMatchObject({ job: 'sweep1', case: 'yaw0' });
    expect((prog.residuals as Record<string, number>).Ux).toBeGreaterThan(0);
    expect(await l.wait((m) => m.type === 'cfd.caseDone' && m.case === 'yaw0')).toMatchObject({ status: 'done' });
    expect(await l.wait((m) => m.type === 'cfd.caseDone' && m.case === 'yaw5')).toMatchObject({ status: 'done' });
    l.ask({ type: 'cfd.results', id: 2, job: 'sweep1' });
    const res = await l.wait((m) => m.type === 'cfd.results');
    const got = res.cases as { name: string; status: string; info: CaseInfo; outputs: Record<string, ForcesFiles> }[];
    expect(got.map((c) => [c.name, c.status])).toEqual([['yaw0', 'done'], ['yaw5', 'done']]);
    const results = got.map((c) => caseResult(c.info, c.outputs));
    for (const [k, c] of results.entries()) {
      const want = expected(got[k]!.info, 'car');
      const body = c.parts.find((p) => p.role === 'car')!.six;
      for (const key of ['CdA', 'CsA', 'ClA', 'CmRollA', 'CmPitchA', 'CmYawA'] as const) expect(body[key]).toBeCloseTo(want[key], 6);
      expect(c.settling.settled).toBe(true);
    }
    const { file } = aeroFileFromResults(results, ref, { name: 'Runner test' });
    const errors: string[] = [];
    expect(readAero6(JSON.parse(JSON.stringify(file)), errors, []).body!.samples).toHaveLength(2);
    expect(errors).toEqual([]);
    // The programs ran in their order (serial: the fields restored after the mesh), the logs kept.
    const caseDir = path.join(folder, 'sweep1', 'yaw0');
    for (const app of ['surfaceFeatureExtract', 'blockMesh', 'snappyHexMesh', 'checkMesh', 'potentialFoam', 'simpleFoam']) expect(fs.existsSync(path.join(caseDir, `log.${app}`)), app).toBe(true);
    expect(fs.existsSync(path.join(caseDir, 'log.decomposePar'))).toBe(false);
    l.ws.close();
    await stop(r.proc);
  }, 180000);

  it('refuses files that would run code, or outside the case', async () => {
    const folder = path.join(dir, 'q2'), port = 47950 + Math.floor(Math.random() * 40);
    const r = await start(folder, port);
    const l = await link(port, r.code);
    await l.wait((m) => m.type === 'cfd.status', 15000).catch((e) => { throw new Error(`${e.message}\n${r.out()}`); });
    const c = caseFor('bad', 0);
    const tries: Record<string, string>[] = [
      { ...c.files, 'system/controlDict': c.files['system/controlDict']!.replace('functions', 'functions\n{ run { type systemCall; executeCalls ("rm -rf ~"); } }\nx') },
      { ...c.files, '0.orig/U': c.files['0.orig/U']!.replace('type noSlip;', 'type codedFixedValue; code #{ system("x"); #};') },
      { ...c.files, 'system/fvSchemes': '#include "/etc/passwd"\n' + c.files['system/fvSchemes'] },
      { ...c.files, '../escape': 'x' },
      { ...c.files, 'Allrun.sh': '#!/bin/sh' },
    ];
    for (const [k, files] of tries.entries()) {
      l.ask({ type: 'cfd.submit', id: k, job: { id: `bad${k}`, cases: [{ name: 'bad', files }] } });
      const ans = await l.wait((m) => m.type === 'cfd.submitted' && m.re === k, 15000);
      expect(ans.ok, String(k)).toBe(false);
      expect(String(ans.error)).toMatch(/not allowed|outside the case|Not a case file/);
    }
    l.ask({ type: 'cfd.status', id: 99 });
    expect((await l.wait((m) => m.type === 'cfd.status' && m.re === 99)).jobs).toEqual([]);
    // A wrong code: refused (one app at a time: after this one has gone).
    l.ws.close();
    await new Promise((res) => setTimeout(res, 800));
    const w = new WebSocket(`ws://127.0.0.1:${port}`);
    const refused = await new Promise<string>((res) => { w.onopen = () => w.send(JSON.stringify({ type: 'hello', code: '000000' })); w.onmessage = (e) => res(String(e.data)); });
    expect(refused).toMatch(/Wrong code/);
    await stop(r.proc);
  }, 60000);

  it('on several cores it decomposes and runs in parallel; a program that fails fails its case, and the queue goes on', async () => {
    const folder = path.join(dir, 'q3'), port = 47950 + Math.floor(Math.random() * 40);
    const r = await start(folder, port, ['--cores', '2'], { FAKE_FAIL: 'snappyHexMesh' });
    const l = await link(port, r.code);
    await l.wait((m) => m.type === 'cfd.status');
    l.ask({ type: 'cfd.submit', job: { id: 'j3', cases: [{ name: 'a', files: caseFor('a', 0).files }, { name: 'b', files: caseFor('b', 0).files }] } });
    const a = await l.wait((m) => m.type === 'cfd.caseDone' && m.case === 'a');
    expect(a.status).toBe('failed');
    expect(String(a.error)).toMatch(/snappyHexMesh stopped \(exit 1\)[\s\S]*asked to fail/);
    expect((await l.wait((m) => m.type === 'cfd.caseDone' && m.case === 'b')).status).toBe('failed');
    const d = path.join(folder, 'j3', 'a');
    expect(fs.readFileSync(path.join(d, 'log.decomposePar'), 'utf8')).toMatch(/fake decomposePar -copyZero/);
    expect(fs.readFileSync(path.join(d, 'system', 'decomposeParDict'), 'utf8')).toMatch(/numberOfSubdomains 2;/);
    expect(fs.existsSync(path.join(d, 'processor1'))).toBe(true);
    expect(fs.readFileSync(path.join(d, 'log.snappyHexMesh'), 'utf8')).toMatch(/\(parallel\)/);
    l.ws.close();
    await stop(r.proc);
  }, 120000);

  it('native Windows OpenFOAM (C12): found by its programs, run directly or through its own MPI; a folder with read-only files goes', () => {
    const base = path.join(dir, 'Jos\u00e9 Smith'), of12 = path.join(base, 'OpenFOAM-v2512'), bin = path.join(of12, 'platforms', 'win64MingwDPInt32Opt', 'bin');
    fs.mkdirSync(bin, { recursive: true });
    fs.mkdirSync(path.join(base, 'mpi'));
    fs.writeFileSync(path.join(bin, 'simpleFoam.exe'), '');
    fs.writeFileSync(path.join(base, 'mpi', 'mpiexec.exe'), '');
    fs.mkdirSync(path.join(base, 'old', 'in'), { recursive: true });
    fs.writeFileSync(path.join(base, 'old', 'in', 'locked'), 'x', { mode: 0o444 });
    const code = `import sys, json, os; sys.path.insert(0, sys.argv[1]); import sc_cfd_runner as r
r.remove_tree(os.path.join(sys.argv[2], 'old'))
of = r.find_openfoam(os.path.join(sys.argv[2], 'OpenFOAM-v2512'))
nat = bool(of and of.get('bin'))
print(json.dumps({'gone': not os.path.exists(os.path.join(sys.argv[2], 'old')), 'nt': os.name == 'nt', 'native': nat, 'version': of and of['version'],
  'one': nat and [os.path.basename(x) for x in r.native_cmd(of, 'blockMesh', [], 1)], 'four': nat and [os.path.basename(x) for x in r.native_cmd(of, 'simpleFoam', [], 4)], 'cores': r.default_cores()}))`;
    const p = spawnSync(python!, ['-c', code, dir, base], { encoding: 'utf8', timeout: 30000 });
    const x = JSON.parse(p.stdout || `{"err":${JSON.stringify(p.stderr)}}`);
    expect(x.gone, p.stderr).toBe(true);
    expect(x.cores).toBeGreaterThan(0);
    if (!x.nt) return; // (Windows' build only)
    expect(x).toMatchObject({ native: true, version: 'v2512', one: ['blockMesh.exe'], four: ['mpiexec.exe', '-n', '4', 'simpleFoam.exe', '-parallel'] });
  });

  it('uses the folders picked in Set up Aero: its own when it is the app\'s copy, else the picked ones, else the usual', () => {
    const local = path.join(dir, 'local'), usual = path.join(local, 'SuspensionCalculator'), at = path.join(dir, 'other drive', 'SuspensionCalculator'), runs = path.join(dir, 'other drive', 'sc-cfd');
    fs.mkdirSync(usual, { recursive: true });
    const ask = (argv0: string) => {
      const code = `import sys, json; sys.path.insert(0, sys.argv[1]); import sc_cfd_runner as r
sys.argv[0] = sys.argv[2]; print(json.dumps([r.app_dir(), r.runs_dir()]))`;
      const p = spawnSync(python!, ['-c', code, dir, argv0], { encoding: 'utf8', timeout: 30000, env: { ...process.env, LOCALAPPDATA: local, PYTHONIOENCODING: 'utf-8' } });
      return (JSON.parse(p.stdout || `["${p.stderr.slice(-200).replace(/[^ -~]|["\\\\]/g, ' ')}"]`) as string[]).map((x) => path.normalize(x));
    };
    const by = path.join(dir, 'sc_cfd_runner.py'), home = path.normalize(path.join(os.homedir(), 'sc-cfd'));
    expect(ask(by)).toEqual([usual, home]);
    fs.writeFileSync(path.join(usual, 'folders.json'), JSON.stringify({ program: at, runs }));
    expect(ask(by)).toEqual([at, runs]);
    // The app's copy, its Python beside it: that folder, whatever is picked since (taking it away must not touch another).
    fs.mkdirSync(path.join(usual, 'python'));
    fs.writeFileSync(path.join(usual, 'python', 'pythonw.exe'), '');
    expect(ask(path.join(usual, 'sc_cfd_runner.py'))[0]).toBe(usual);
    // Not a whole path, or not readable: the usual ones.
    fs.writeFileSync(path.join(usual, 'folders.json'), '{"program":"x","runs":3}');
    expect(ask(by)).toEqual([usual, home]);
    fs.writeFileSync(path.join(usual, 'folders.json'), '{');
    expect(ask(by)).toEqual([usual, home]);
  });

  it('saves its queue though another program has the file open (Windows refuses that): waits for it, and never fails for it', () => {
    const code = `import sys, os, threading, time, json; sys.path.insert(0, sys.argv[1]); import sc_cfd_runner as r
q = r.Runner(os.path.join(sys.argv[1], 'q6'), None, 1, None)
def hold(s):
    f = open(q.queue_path); up.set(); time.sleep(s); f.close()
out = []
for s in (0.5, 4.5):
    up = threading.Event(); t = threading.Thread(target=hold, args=(s,)); t.start(); up.wait()
    q.jobs = [{'id': 'held%s' % s, 'cases': []}]
    q.save(); t.join()
    out.append(json.load(open(q.queue_path))['jobs'])
q.save()
out.append(json.load(open(q.queue_path))['jobs'])
print('RESULT' + json.dumps([[j['id'] for j in x] for x in out]))`;
    const p = spawnSync(python!, ['-c', code, dir], { encoding: 'utf8', timeout: 30000 });
    const x = JSON.parse(p.stdout.split('RESULT')[1] ?? 'null') as string[][] | null;
    expect(x, p.stderr).not.toBeNull();
    expect(x![0]).toEqual(['held0.5']);
    expect(x![2]).toEqual(['held4.5']);
  });

  it('a second runner started by mistake says the first is running, with its code, and leaves its case alone', async () => {
    const folder = path.join(dir, 'q5'), port = 47900 - Math.floor(Math.random() * 40);
    const r = await start(folder, port, [], { FAKE_DELAY: '0.5' });
    const l = await link(port, r.code);
    await l.wait((m) => m.type === 'cfd.status');
    l.ask({ type: 'cfd.submit', job: { id: 'j5', cases: [{ name: 'long', files: caseFor('long', 0).files }] } });
    await l.wait((m) => m.type === 'cfd.progress' && m.stage === 'simpleFoam' && Number(m.iteration) > 0);
    const second = spawnSync(python!, [runnerFile, '--folder', folder, '--port', String(port), '--openfoam', of, '--bash', bash!], { encoding: 'utf8', timeout: 30000 });
    expect(second.status, second.stderr).toBe(1);
    expect(second.stderr).not.toMatch(/Traceback/);
    expect(second.stdout).toMatch(/already in use: most likely the runner is already running/);
    expect(second.stdout).toContain(`its pairing code is ${r.code}`);
    // The queue still has the case running (a second runner used to stop it and queue it again), and it goes on.
    const c = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8')).jobs[0].cases[0];
    expect(c.status).toBe('running');
    expect(c.note).toBeUndefined();
    const seen = Math.max(...l.got.filter((m) => m.type === 'cfd.progress').map((m) => Number(m.iteration) || 0));
    await l.wait((m) => m.type === 'cfd.progress' && Number(m.iteration) > seen);
    l.ws.close();
    await stop(r.proc);
    killStrays();
  }, 120000);

  it('keeps its queue: a case cut off by stopping runs again when it starts again, from the start', async () => {
    const folder = path.join(dir, 'q4'), port = 47950 + Math.floor(Math.random() * 40);
    const r = await start(folder, port, [], { FAKE_DELAY: '0.5' });
    const l = await link(port, r.code);
    await l.wait((m) => m.type === 'cfd.status');
    l.ask({ type: 'cfd.submit', job: { id: 'j4', cases: [{ name: 'long', files: caseFor('long', 0).files }] } });
    await l.wait((m) => m.type === 'cfd.progress' && m.stage === 'simpleFoam');
    l.ws.close();
    // (The runner itself first: with its case's programs stopped a moment before it, a busy computer gave it the time to
    // write the case down as failed.)
    killRunner(folder);
    await stop(r.proc);
    killStrays();
    const q = JSON.parse(fs.readFileSync(path.join(folder, 'queue.json'), 'utf8'));
    expect(q.jobs[0].cases[0], `${JSON.stringify(q.jobs[0].cases[0])}\n${r.out().slice(-1500)}`).toMatchObject({ status: 'running', pid: expect.any(Number) });
    const r2 = await start(folder, port + 1);
    const l2 = await link(port + 1, r2.code);
    const st = await l2.wait((m) => m.type === 'cfd.status');
    // (The same code as before: it's kept.)
    expect(r2.code).toBe(r.code);
    const c0 = (st.jobs as { cases: { status: string; note?: string }[] }[])[0]!.cases[0]!;
    expect(['queued', 'running']).toContain(c0.status);
    expect(c0.note).toMatch(/Cut off/);
    const done4 = await l2.wait((m) => m.type === 'cfd.caseDone');
    expect(done4, JSON.stringify(done4)).toMatchObject({ job: 'j4', case: 'long', status: 'done' });
    // Removed: its folder goes too.
    l2.ask({ type: 'cfd.remove', id: 5, job: 'j4' });
    expect((await l2.wait((m) => m.type === 'cfd.status' && m.re === 5)).jobs).toEqual([]);
    expect(fs.existsSync(path.join(folder, 'j4'))).toBe(false);
    l2.ws.close();
    await stop(r2.proc);
  }, 180000);
});
