/**
 * Round 32, C7: the app's link to the OpenFOAM runner (runnerPy.ts) — a WebSocket to it on this computer, paired by
 * its code; sends a sweep's cases, follows their progress, and imports their results into the Aero panel.
 */
import { create } from 'zustand';
import { CFD_PORT } from './runnerPy';
import { cfdCarOf, cfdCases, cfdAeroText, DEFAULT_CFD, type CfdOptions } from './cfdSetup';
import { caseResult, type ForcesFiles } from '../../core/cfd/results';
import type { CaseInfo } from '../../core/cfd/openfoamCase';
import { useApp } from '../store';
import { importAeroText } from '../panels/AeroPanel';
import { LIVE_PROTOCOL } from '../live/liveServerPy';
import { useLive, onLiveMesh, type MeshMessage } from '../live/liveLink';
import { guessUnits, triCount, type OwnModel } from './ownShape';
import type { Surface, Tri, P3 } from '../../core/cfd/mesh';

export interface CfdCaseSummary { name: string; status: 'queued' | 'running' | 'done' | 'failed' | 'cancelled'; note?: string | null; error?: string | null; started?: string | null; finished?: string | null }
export interface CfdJobSummary { id: string; name: string; created: string; cases: CfdCaseSummary[] }
export interface CfdProgress { job: string; case: string; stage: string | null; iteration?: number; iterations?: number; residuals?: Record<string, number>; cells?: number }
export interface CfdRunnerInfo { runner: number; openfoam: { version: string; dir: string } | null; cores: number; cpus: number; wsl: boolean; folder: string }

/** The runner installing OpenFOAM (its `cfd.setup`): the step it's at (steps.length: done), bytes, what went wrong. */
export interface CfdSetupState { step: number; steps: string[]; done: number | null; total: number | null; error: string | null; ready: boolean }

export interface CfdLinkState {
  status: 'off' | 'connecting' | 'linked' | 'error';
  error: string | null;
  runner: CfdRunnerInfo | null;
  jobs: CfdJobSummary[];
  progress: CfdProgress | null;
  /** Round 35: the installation, once the runner has said something about it. */
  setup: CfdSetupState | null;
  /** The jobs whose results were imported. */
  imported: string[];
  /** The CFD settings (kept in this browser). */
  options: CfdOptions;
  /** Round 32, C3: your model of the car, when the shape is yours (kept until the app is closed). */
  own: OwnModel | null;
  /** Whether the CFD uses it (else the body from the car's sizes). */
  useOwn: boolean;
}

const KEY = 'susp.cfd.v1';
export const useCfd = create<CfdLinkState>(() => ({ status: 'off', error: null, runner: null, jobs: [], progress: null, setup: null, imported: savedCfd().imported ?? [], options: { ...DEFAULT_CFD, ...savedCfd().options }, own: null, useOwn: false }));

/** The CFD car as it is now: this design, the settings, your model if there is one. */
export const ownNow = () => (useCfd.getState().useOwn ? useCfd.getState().own : null);
export const cfdCarNow = () => cfdCarOf(useApp.getState(), useCfd.getState().options, ownNow(), useLive.getState().seenUp);

/** Round 32, C3: the model Fusion or Blender sent, as your model (its parts in its units, placed as the car there). */
export function ownFromMesh(m: MeshMessage, target: 'fusion' | 'blender', host: string): OwnModel {
  const parts: Surface[] = [];
  let bad = 0;
  for (const p of Array.isArray(m.parts) ? m.parts : []) {
    const v = Array.isArray(p.v) ? p.v : [], f = Array.isArray(p.f) ? p.f : [];
    const at = (i: number): P3 | null => (Number.isInteger(i) && i >= 0 && 3 * i + 2 < v.length ? [v[3 * i]!, v[3 * i + 1]!, v[3 * i + 2]!] : null);
    const tris: Tri[] = [];
    for (let k = 0; k + 2 < f.length; k += 3) {
      const a = at(f[k]!), b = at(f[k + 1]!), c = at(f[k + 2]!);
      if (a && b && c && [a, b, c].every((q) => q.every(Number.isFinite))) tris.push([a, b, c]); else bad++;
    }
    if (tris.length) parts.push({ name: String(p.name || 'part'), tris });
  }
  const s = useApp.getState();
  return {
    name: `${m.file ? String(m.file).replace(/\.[^.]+$/, '') : host}${m.selected ? ' (picked)' : ''}`, from: target, parts,
    units: m.units === 'm' ? 'm' : m.units === 'mm' ? 'mm' : guessUnits(parts, s.vehicle.wheelbase.value), frame: target, wheels: useCfd.getState().own?.wheels ?? 'model',
    notes: bad ? [`${bad} triangles with corners that weren't sent left out.`] : [],
  };
}

onLiveMesh((m, target, host) => {
  const own = ownFromMesh(m, target, host);
  if (!own.parts.length) { useApp.getState().notify(`${host}: no bodies with a surface to send${m.selected ? ' among those picked' : ' (none visible)'}. The CFD's shape is as it was.`, 'warn'); return; }
  useCfd.setState({ own, useOwn: true });
  const n = own.parts.reduce((t, p) => t + p.tris.length, 0);
  useApp.getState().notify(`CFD: the model from ${host}: ${own.parts.length} part${own.parts.length === 1 ? '' : 's'}${m.selected ? ' (the ones picked)' : m.other ? ' (all visible: what is picked there has no body)' : ' (all visible)'}, ${triCount(n)} triangles, placed as the car is there. Aero → CFD shows it.`, 'info');
});

/** Change the CFD settings (kept in this browser). */
export function setCfdOptions(patch: Partial<CfdOptions>) {
  const options = { ...useCfd.getState().options, ...patch };
  useCfd.setState({ options });
  save({ options: { mesh: options.mesh, cores: options.cores, wheelsAsParts: options.wheelsAsParts } });
}

type Sock = Pick<WebSocket, 'send' | 'close' | 'readyState'> & { onopen: ((e: Event) => void) | null; onmessage: ((e: MessageEvent) => void) | null; onclose: ((e: CloseEvent) => void) | null; onerror: ((e: Event) => void) | null };
let makeSocket: (url: string) => Sock = (url) => new WebSocket(url) as unknown as Sock;
/** (Tests: a stand-in socket.) */
export function setCfdSocketMaker(f: (url: string) => Sock) { makeSocket = f; }

let sock: Sock | null = null;
let nextId = 1;
const waiting = new Map<number, (m: Record<string, unknown>) => void>();

type Saved = { code?: string; port?: number; imported?: string[]; options?: Partial<CfdOptions> };
export function savedCfd(): Saved {
  try { return JSON.parse(localStorage.getItem(KEY) ?? '{}'); } catch { return {}; }
}
function save(patch: Saved) {
  try { localStorage.setItem(KEY, JSON.stringify({ ...savedCfd(), ...patch })); } catch { /* (no storage: not kept) */ }
}

function send(m: Record<string, unknown>): Promise<Record<string, unknown>> {
  const id = nextId++;
  return new Promise((resolve, reject) => {
    if (!sock || useCfd.getState().status !== 'linked') { reject(new Error('The runner isn’t linked.')); return; }
    waiting.set(id, resolve);
    sock.send(JSON.stringify({ ...m, id }));
  });
}

function onMessage(m: Record<string, unknown>) {
  const re = typeof m.re === 'number' ? waiting.get(m.re) : undefined;
  if (re) { waiting.delete(m.re as number); re(m); }
  const st = useCfd.getState();
  switch (m.type) {
    case 'welcome':
      useCfd.setState({ status: 'linked', error: null });
      void refreshCfd();
      break;
    case 'error':
      useCfd.setState({ status: 'error', error: String(m.text ?? 'The runner refused the link.') });
      break;
    case 'cfd.status': {
      const { jobs, progress, setup, ...info } = m as unknown as CfdRunnerInfo & { jobs: CfdJobSummary[]; progress: CfdProgress | null; setup?: CfdSetupState | null };
      useCfd.setState({ runner: { runner: info.runner, openfoam: info.openfoam, cores: info.cores, cpus: info.cpus, wsl: info.wsl, folder: info.folder }, jobs: jobs ?? [], progress: progress ?? null, setup: setup ?? null });
      break;
    }
    case 'cfd.setup': {
      const { type: _, re: __, ...setup } = m as unknown as CfdSetupState & { type: string; re?: number };
      useCfd.setState({ setup });
      break;
    }
    case 'cfd.progress':
      useCfd.setState({ progress: m as unknown as CfdProgress });
      break;
    case 'cfd.caseDone': {
      const jobs = st.jobs.map((j) => (j.id !== m.job ? j : { ...j, cases: j.cases.map((c) => (c.name !== m.case ? c : { ...c, status: m.status as CfdCaseSummary['status'], error: (m.error as string) ?? null })) }));
      useCfd.setState({ jobs, progress: st.progress?.case === m.case ? null : st.progress });
      const job = jobs.find((j) => j.id === m.job);
      if (job && job.cases.every((c) => c.status !== 'queued' && c.status !== 'running')) {
        const done = job.cases.filter((c) => c.status === 'done').length;
        useApp.getState().notify(`CFD: “${job.name}” has finished: ${done} of ${job.cases.length} cases ran. Aero → Wind-tunnel sweeps → Import to use them.`, done === job.cases.length ? 'info' : 'warn');
      }
      break;
    }
    case 'cfd.error':
      if (re) break; // (the request that got it says so)
      useApp.getState().notify(`CFD runner: ${String(m.text)}`, 'error');
      break;
  }
}

export function connectCfd(code: string, port = CFD_PORT) {
  disconnectCfd();
  save({ code: code.trim(), port });
  useCfd.setState({ status: 'connecting', error: null });
  const s = makeSocket(`ws://127.0.0.1:${port}`);
  sock = s;
  s.onopen = () => s.send(JSON.stringify({ type: 'hello', code: code.trim(), app: 'Suspension Calculator', protocol: LIVE_PROTOCOL }));
  s.onmessage = (e) => { try { onMessage(JSON.parse(String(e.data))); } catch { /* (not ours) */ } };
  s.onerror = () => { if (sock === s) useCfd.setState({ status: 'error', error: `No runner on port ${port}: start it (python3 sc_cfd_runner.py) where OpenFOAM is.` }); };
  s.onclose = () => {
    if (sock !== s) return;
    sock = null;
    for (const r of waiting.values()) r({ type: 'cfd.error', text: 'The link closed.' });
    waiting.clear();
    const was = useCfd.getState().status;
    useCfd.setState({ status: was === 'error' ? 'error' : 'off', progress: null });
  };
}

export function disconnectCfd() {
  const s = sock;
  sock = null;
  if (s) s.close();
  if (useCfd.getState().status !== 'error') useCfd.setState({ status: 'off', progress: null });
}

/** Send this car's sweep as a job; its id, or an error. */
export async function submitSweep(o: CfdOptions = useCfd.getState().options): Promise<{ id?: string; error?: string }> {
  let car: ReturnType<typeof cfdCarOf>;
  try { car = cfdCarOf(useApp.getState(), o, ownNow(), useLive.getState().seenUp); } catch (e) { return { error: (e as Error).message }; }
  if (!car) return { error: 'The car can’t be built, so there is no sweep for it.' };
  const cases = cfdCases(car, o);
  const id = `sweep-${Date.now().toString(36)}`;
  const name = `${car.name}, ${o.mesh}`;
  const r: Record<string, unknown> = await send({ type: 'cfd.submit', job: { id, name, cases: cases.map((c) => ({ name: c.info.name, files: c.files })) } }).catch((e: Error) => ({ ok: false, error: e.message }));
  if (!r.ok) return { error: String(r.error ?? 'The runner refused the job.') };
  await send({ type: 'cfd.status' }).catch(() => undefined);
  return { id };
}

export const cancelJob = (job: string, kase?: string) => send({ type: 'cfd.cancel', job, ...(kase ? { case: kase } : {}) }).catch(() => undefined);
export const removeJob = (job: string) => send({ type: 'cfd.remove', job }).catch(() => undefined);
export const setRunnerCores = (cores: number) => send({ type: 'cfd.cores', cores }).catch(() => undefined);
/** Round 35: OpenFOAM installed by the runner (Windows), or its installing stopped. */
export const setupCfd = () => send({ type: 'cfd.setup' });
export const stopSetupCfd = () => send({ type: 'cfd.setup', stop: true }).catch(() => undefined);
export const refreshCfd = () => send({ type: 'cfd.status' }).catch(() => undefined);

/** A job's results into the Aero panel (the cases that ran); what was said. */
export async function importJob(job: string, o: { wheelsAsParts: boolean } = useCfd.getState().options): Promise<boolean> {
  const r: Record<string, unknown> = await send({ type: 'cfd.results', job }).catch((e: Error) => ({ type: 'cfd.error', text: e.message }));
  if (r.type !== 'cfd.results') { useApp.getState().notify(`CFD: ${String(r.text ?? 'no results')}`, 'error'); return false; }
  const cases = (r.cases as { name: string; status: string; info?: CaseInfo; outputs?: Record<string, ForcesFiles>; error?: string }[]) ?? [];
  const ran = cases.filter((c) => c.status === 'done' && c.info && c.outputs);
  if (!ran.length) { useApp.getState().notify('CFD: none of its cases has finished yet.', 'warn'); return false; }
  const results = ran.map((c) => caseResult(c.info!, c.outputs!));
  const info0 = ran[0]!.info!;
  const jobName = useCfd.getState().jobs.find((j) => j.id === job)?.name ?? job;
  const { text, unsettled } = cfdAeroText(results, info0.ref, { name: `${jobName} (OpenFOAM)`, wheelsAsParts: o.wheelsAsParts });
  const notes = [
    ...(ran.length < cases.length ? [`${cases.length - ran.length} of its ${cases.length} cases didn't run (${cases.filter((c) => c.status !== 'done').map((c) => `${c.name}: ${c.status}`).join(', ')}).`] : []),
    ...(unsettled.length ? [`Not settled (the forces still moving at the end; more iterations or a finer mesh): ${unsettled.join(', ')}.`] : []),
  ];
  const ok = importAeroText(text, `${jobName} (OpenFOAM).json`, notes);
  if (ok) { const imported = [...new Set([...useCfd.getState().imported, job])]; useCfd.setState({ imported }); save({ imported }); }
  return ok;
}
