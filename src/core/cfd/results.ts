/**
 * Round 32, C4: an OpenFOAM case's output read back — each part's forces and moments (the forces function objects'
 * files), averaged over the last iterations, as the six coefficient areas in the car's heading axes; and a sweep's
 * cases as an aero version 2 file (aeroTable.ts) the Aero panel imports.
 *
 * The files (postProcessing/<forces>/<start time>/): ESI's force.dat and moment.dat (columns named: Time, total_x …,
 * pressure_x …, viscous_x …), or the older single forces.dat (Time ((pressure) (viscous) (porous)) ((…) (…) (…))).
 * A run restarted has a folder per start time: give them all; they're joined by iteration (a later one wins).
 */
import type { P3 } from './mesh';
import { tunnelFrame, sixFromForces } from './tunnel';
import type { CaseInfo } from './openfoamCase';
import { AERO_COMPONENTS, type AeroSix } from '../vehicle/aeroTable';

export interface Series { time: number[]; v: P3[] }

/** One function object's files (each may be several, one per start time). */
export interface ForcesFiles { force?: string[]; moment?: string[]; forces?: string[] }

const nums = (s: string) => (s.match(/[-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?/g) ?? []).map(Number);

/** A force.dat or moment.dat (ESI's named columns): the total vector each iteration. */
export function parseVectorDat(text: string): Series {
  const out: Series = { time: [], v: [] };
  let cols: string[] | null = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const h = line.replace(/^#\s*/, '');
      if (/^Time\b/i.test(h)) cols = h.split(/\s+/).map((c) => c.toLowerCase());
      continue;
    }
    const n = nums(line);
    if (n.length < 4) continue;
    const at = (name: string) => (cols ? cols.indexOf(name) : -1);
    let v: P3;
    if (at('total_x') > 0) v = [n[at('total_x')]!, n[at('total_y')]!, n[at('total_z')]!];
    else if (at('pressure_x') > 0) {
      const sum = (k: string) => ['pressure', 'viscous', 'porous'].reduce((a, part) => { const i = at(`${part}_${k}`); return a + (i > 0 ? n[i]! : 0); }, 0);
      v = [sum('x'), sum('y'), sum('z')];
    } else v = [n[1]!, n[2]!, n[3]!];
    out.time.push(n[0]!);
    out.v.push(v);
  }
  return out;
}

/** The older forces.dat: force and moment, each the pressure + viscous (+ porous) parts. */
export function parseForcesDat(text: string): { force: Series; moment: Series } {
  const force: Series = { time: [], v: [] }, moment: Series = { time: [], v: [] };
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line.startsWith('#')) continue;
    const n = nums(line);
    if (n.length < 13) continue;
    const t = n[0]!, rest = n.slice(1);
    // 12 numbers: force (pressure, viscous) and moment (pressure, viscous); 18 with porous.
    const per = rest.length >= 18 ? 3 : 2;
    const vecAt = (k: number): P3 => [rest[3 * k]!, rest[3 * k + 1]!, rest[3 * k + 2]!];
    const total = (from: number): P3 => [0, 1, 2].map((c) => Array.from({ length: per }, (_, j) => vecAt(from + j)[c]!).reduce((a, b) => a + b, 0)) as P3;
    force.time.push(t); force.v.push(total(0));
    moment.time.push(t); moment.v.push(total(per));
  }
  return { force, moment };
}

/** Several start times' series joined by iteration (a later file's value for the same iteration wins). */
export function joinSeries(parts: Series[]): Series {
  const by = new Map<number, P3>();
  for (const s of parts) s.time.forEach((t, k) => by.set(t, s.v[k]!));
  const time = [...by.keys()].sort((a, b) => a - b);
  return { time, v: time.map((t) => by.get(t)!) };
}

export function readForces(f: ForcesFiles): { force: Series; moment: Series } {
  if (f.force?.length || f.moment?.length) return { force: joinSeries((f.force ?? []).map(parseVectorDat)), moment: joinSeries((f.moment ?? []).map(parseVectorDat)) };
  const old = (f.forces ?? []).map(parseForcesDat);
  return { force: joinSeries(old.map((o) => o.force)), moment: joinSeries(old.map((o) => o.moment)) };
}

const mean = (xs: number[]) => xs.reduce((a, b) => a + b, 0) / (xs.length || 1);
const tail = (s: Series, n: number) => s.v.slice(Math.max(0, s.v.length - n));
const meanVec = (vs: P3[]): P3 => [0, 1, 2].map((k) => mean(vs.map((v) => v[k]!))) as P3;

export interface Settling {
  /** Iterations run, and how many were averaged. */
  iterations: number;
  averaged: number;
  /**
   * Over the averaged iterations, as a share of the force's size: the drag's and the lift's spread (standard
   * deviation: how much they swing from one iteration to the next; an unsteady wake makes the lift swing 4–13 % on a
   * Coarse mesh) and drift: how far their averages still move (the larger of the two), the averaged iterations
   * against as many before them (or, with fewer run, the second half against the first).
   */
  dragSpread: number;
  liftSpread: number;
  drift: number;
  /**
   * The averages still within 2 % (drift), and enough iterations. The swing itself doesn't count: averaged out, it
   * leaves the answer steady (round 32 in real OpenFOAM: 17 Coarse cases swung up to 13 %, their averages moved ≤ 1.8 %).
   */
  settled: boolean;
}

export interface CaseResult {
  name: string;
  condition: CaseInfo['condition'];
  /** The whole car (all parts and wheels). */
  total: AeroSix;
  /** Each patch on its own, with its role. */
  parts: { name: string; role: CaseInfo['parts'][number]['role']; six: AeroSix }[];
  settling: Settling;
  /** What's missing or odd. */
  notes: string[];
}

/** One case's result from its function objects' files (by function object name). */
export function caseResult(info: CaseInfo, files: Record<string, ForcesFiles>): CaseResult {
  const frame = tunnelFrame(info.design, info.condition);
  const notes: string[] = [];
  const six = (fo: string) => {
    const f = files[fo];
    if (!f) { notes.push(`No output from ${fo}.`); return null; }
    const { force, moment } = readForces(f);
    if (!force.v.length) { notes.push(`${fo}: no forces in its files.`); return null; }
    const F = meanVec(tail(force, info.average)), M = moment.v.length ? meanVec(tail(moment, info.average)) : ([0, 0, 0] as P3);
    if (!moment.v.length) notes.push(`${fo}: no moments (taken as 0).`);
    return { six: sixFromForces(frame, F, M, info.air.rho, info.condition.speed), force };
  };
  const tot = six(info.total);
  const parts = info.parts.map((p) => {
    const r = six(p.forces);
    return { name: p.name, role: p.role, six: r?.six ?? zero() };
  });
  // The total from the parts when its own function object wrote nothing.
  const total = tot?.six ?? sumSix(parts.map((p) => p.six));
  // How well it settled: from the total's drag (along the air) and lift.
  const series = tot?.force ?? (files[info.parts[0]?.forces ?? ''] ? readForces(files[info.parts[0]!.forces]!).force : { time: [], v: [] });
  const last = tail(series, info.average);
  const drag = last.map((v) => v[0]), lift = last.map((v) => v[2]);
  const size = Math.max(1e-9, Math.hypot(mean(drag), mean(lift)));
  const sd = (xs: number[]) => { const m = mean(xs); return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))); };
  // How far the averages still move: against the iterations before (as many), or else the halves.
  const n = last.length, before = n && series.v.length >= 2 * n ? series.v.slice(series.v.length - 2 * n, series.v.length - n) : null;
  const half = Math.floor(n / 2);
  const moved = (k: 0 | 2) => {
    const xs = last.map((v) => v[k]);
    if (before) return Math.abs(mean(xs) - mean(before.map((v) => v[k]))) / size;
    return half ? Math.abs(mean(xs.slice(half)) - mean(xs.slice(0, half))) / size : 1;
  };
  const drift = Math.max(moved(0), moved(2));
  const iterations = series.time.length ? series.time.at(-1)! : 0;
  const settling: Settling = {
    iterations, averaged: n, dragSpread: sd(drag) / size, liftSpread: sd(lift) / size, drift,
    settled: n >= Math.min(info.average, 50) && drift < 0.02,
  };
  if (iterations && iterations < info.iterations) notes.push(`Stopped at iteration ${iterations} of ${info.iterations} (settled early, or cut short).`);
  return { name: info.name, condition: info.condition, total, parts, settling, notes };
}

const zero = (): AeroSix => ({ CdA: 0, CsA: 0, ClA: 0, CmRollA: 0, CmPitchA: 0, CmYawA: 0 });
function sumSix(xs: AeroSix[]): AeroSix {
  const s = zero();
  for (const x of xs) for (const k of AERO_COMPONENTS) s[k] += x[k];
  return s;
}

const r6 = (v: number) => Number(v.toPrecision(6));
const sample = (c: CaseInfo['condition'], s: AeroSix) => ({ rhF: c.rhF, rhR: c.rhR, yaw: c.yaw, roll: c.roll, speed: c.speed, ...Object.fromEntries(AERO_COMPONENTS.map((k) => [k, r6(s[k])])) });

/**
 * A sweep's results as an aero version 2 file: the car (its body, and the wheels unless `wheelsAsParts`) and each of
 * its own parts, about the reference point, the ride heights absolute (as the sweep plan writes them), one side only
 * (read mirrored). Cases that didn't settle are kept but listed, so you can decide.
 */
export function aeroFileFromResults(results: CaseResult[], ref: P3, o: { name: string; wheelsAsParts?: boolean } ): { file: Record<string, unknown>; unsettled: string[] } {
  const carSix = (r: CaseResult) => sumSix(r.parts.filter((p) => p.role === 'car' || (p.role === 'wheel' && !o.wheelsAsParts)).map((p) => p.six));
  const own = [...new Set(results.flatMap((r) => r.parts.filter((p) => p.role === 'part' || (p.role === 'wheel' && o.wheelsAsParts)).map((p) => p.name)))];
  const refObj = { x: ref[0], y: ref[1], z: ref[2] };
  const file: Record<string, unknown> = {
    format: 'suspension-aero', version: 2, name: o.name, rideHeightRef: 'absolute', symmetric: true,
    ref: refObj, samples: results.map((r) => sample(r.condition, carSix(r))),
    ...(own.length ? { parts: own.map((name) => ({ name, ref: refObj, samples: results.flatMap((r) => { const p = r.parts.find((x) => x.name === name); return p ? [sample(r.condition, p.six)] : []; }) })) } : {}),
    source: { tool: 'OpenFOAM (ESI)', cases: results.map((r) => ({ name: r.name, settled: r.settling.settled, iterations: r.settling.iterations })) },
  };
  return { file, unsettled: results.filter((r) => !r.settling.settled).map((r) => r.name) };
}

export interface SolverProgress {
  /** The last iteration (simpleFoam's Time = n). */
  iteration: number;
  /** The last initial residual of each field solved. */
  residuals: Record<string, number>;
  /** "SIMPLE solution converged", or the run reached End. */
  converged: boolean;
  finished: boolean;
  /** A FOAM FATAL ERROR's first lines. */
  error?: string;
}

/** Progress from a solver's log so far. */
export function solverProgress(log: string): SolverProgress {
  const p: SolverProgress = { iteration: 0, residuals: {}, converged: false, finished: false };
  const lines = log.split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i]!;
    const t = l.match(/^Time = ([\d.eE+-]+)\s*$/);
    if (t) { p.iteration = Number(t[1]); continue; }
    const r = l.match(/Solving for (\w+), Initial residual = ([\d.eE+-]+)/);
    if (r) { p.residuals[r[1]!] = Number(r[2]); continue; }
    if (/solution converged in/i.test(l)) p.converged = true;
    if (/^End\s*$/.test(l.trim())) p.finished = true;
    if (/FOAM FATAL (IO )?ERROR/.test(l)) p.error = lines.slice(i, i + 6).map((x) => x.trim()).filter(Boolean).join(' ').slice(0, 400);
  }
  return p;
}
