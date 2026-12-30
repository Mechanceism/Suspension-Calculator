/**
 * Round 32, C5 / C7: the app's side of the CFD — the car's shape from its sizes, one OpenFOAM case per sweep
 * condition, the case folders as a zip to run yourself (with a run script and a README), and the results read back
 * from a run's folder (or from the runner) into the Aero panel as a version 2 file.
 */
import { sweepPlan, DEFAULT_SWEEP, type SweepOptions, type SweepRow } from '../../core/vehicle/aeroSweep';
import { genericBody, type CarShape } from '../../core/cfd/genericBody';
import { openfoamCase, MESH_LEVELS, type FoamCase, type MeshLevel, type CaseInfo } from '../../core/cfd/openfoamCase';
import { caseResult, aeroFileFromResults, type CaseResult, type ForcesFiles } from '../../core/cfd/results';
import type { CfdDesign } from '../../core/cfd/tunnel';
import type { P3 } from '../../core/cfd/mesh';
import { placement, CORNER_IDS } from '../../core/vehicle/vehicle';
import { frameBottomY } from '../../core/vehicle/frame';
import { sweepCarOf } from '../aeroSweepExport';
import { zipFiles } from '../zip';
import type { AppState } from '../store';
import { placeOwn, triCount, type OwnModel } from './ownShape';

export interface CfdOptions {
  mesh: MeshLevel;
  /** Cores a case runs on in the exported scripts (the runner uses its own). */
  cores: number;
  /** The wheels as Aero parts of their own (else in the car's own numbers). */
  wheelsAsParts: boolean;
  sweep: SweepOptions;
}

export const DEFAULT_CFD: CfdOptions = { mesh: 'coarse', cores: 1, wheelsAsParts: false, sweep: DEFAULT_SWEEP };

export interface CfdCar {
  name: string;
  design: CfdDesign;
  shape: CarShape;
  plan: SweepRow[];
  /** The forces' reference point (mm: on the road at the wheelbase's middle, as the sweep plan's CSV). */
  ref: P3;
  /** What the shape is (a body from the sizes, or your model) and what to say about it. */
  shapeFrom: string;
  notes: string[];
}

/** The car for a CFD sweep: a body from its sizes, its design, its sweep plan. */
export function cfdCarOf(s: AppState, o: CfdOptions = DEFAULT_CFD, own: OwnModel | null = null, seenUp: 'Z' | 'Y' | null = null): CfdCar | null {
  const c = sweepCarOf(s);
  if (!c) return null;
  const { asm, prob, car } = c;
  const wb = prob.wheelbase;
  const wheels = CORNER_IDS.flatMap((id) => {
    const vc = asm.corners.find((x) => x.id === id);
    const g = prob.designs[prob.roots[id]]?.geometry;
    if (!vc || !g) return [];
    const p = placement(id, wb).point(g.wheel.center);
    return [{ id, center: [p.x, p.y, p.z] as P3, radius: vc.tire.profile.radius, width: vc.tire.profile.width + (vc.tire.profile.dualSpacing ?? 0) }]; // (A dually's two as one wide wheel.)
  });
  if (wheels.length < 4) return null;
  // The floor: the frame's bottom at each axle, or under half a wheel's radius without a frame.
  const floorAt = (axle: 'front' | 'rear') => {
    const y = asm.frame ? frameBottomY(asm.frame, axle) : NaN;
    const r = Math.min(...wheels.filter((w) => (axle === 'front') === w.id.startsWith('F')).map((w) => w.radius));
    return Number.isFinite(y) && y - asm.groundY > 20 ? y - asm.groundY : Math.max(60, 0.45 * r);
  };
  const floor = { front: floorAt('front'), rear: floorAt('rear') };
  const generic = genericBody({ wheelbase: wb, groundY: asm.groundY, wheels, floor });
  let shape = generic, floorF = floor.front, shapeFrom = 'a body from the car\u2019s sizes', notes: string[] = [];
  if (own) {
    // (Your model: its lowest body point the floor the car pitches about.)
    const p = placeOwn(s, own, wheels, generic.parts.filter((x) => /^wheel_/.test(x.name)), seenUp);
    shape = p.shape; floorF = Math.max(5, p.floorY - asm.groundY); notes = p.notes;
    shapeFrom = `${own.name} (${p.shape.parts.length - p.shape.wheels.length} part${p.shape.parts.length - p.shape.wheels.length === 1 ? '' : 's'}, ${p.ownWheels ? 'its own wheels' : 'the app\u2019s wheels'}, ${triCount(p.tris)} triangles)`;
  }
  const design: CfdDesign = { wheelbase: wb, rhF: car.rideHeight.front, rhR: car.rideHeight.rear, groundY: asm.groundY, floorF };
  return { name: c.name, design, shape, plan: sweepPlan(car, o.sweep), ref: [0, 0, -wb / 2], shapeFrom, notes };
}

/** A case folder's name from its row: its number and why it's run. */
export const caseName = (k: number, r: SweepRow) => `c${String(k + 1).padStart(2, '0')}_${r.why.replace(/[^A-Za-z0-9]+/g, '_').replace(/^_+|_+$/g, '')}`.slice(0, 64);

/** One case per row of the sweep plan. */
export function cfdCases(car: CfdCar, o: CfdOptions = DEFAULT_CFD): FoamCase[] {
  return car.plan.map((r, k) => openfoamCase({
    name: caseName(k, r), shape: car.shape, design: car.design, ref: car.ref, mesh: o.mesh, cores: o.cores,
    condition: { rhF: r.rhF, rhR: r.rhR, yaw: r.yaw, roll: r.roll, speed: r.speed },
  }));
}

const folderOf = (name: string) => `${name.replace(/[^A-Za-z0-9_-]+/g, '_').replace(/^_+|_+$/g, '') || 'car'}-cfd`;

/** C5: the cases as a zip to run with OpenFOAM yourself: a folder each, a script to run them all, a README. */
export function cfdZip(car: CfdCar, o: CfdOptions = DEFAULT_CFD): { bytes: Uint8Array; folder: string; cases: number; cells: number } {
  const cases = cfdCases(car, o);
  const root = folderOf(car.name);
  const files: { path: string; text: string; mode?: number }[] = [];
  for (const c of cases) for (const [p, t] of Object.entries(c.files)) files.push({ path: `${root}/${c.info.name}/${p}`, text: t, ...(p === 'Allrun' ? { mode: 0o755 } : {}) });
  const spec = MESH_LEVELS[o.mesh];
  const cells = Math.max(...cases.map((c) => c.info.cellsEstimate));
  files.push({
    path: `${root}/Allrun-all`, mode: 0o755,
    text: ['#!/bin/sh', `# Runs every case of ${car.name}'s aero sweep in turn (ESI OpenFOAM). In an OpenFOAM shell: sh ./Allrun-all`, 'cd "${0%/*}" || exit 1',
      'for d in c*/; do', '    [ -f "$d/Allrun" ] || continue', '    if [ -f "$d/log.simpleFoam" ] && grep -q "^End" "$d/log.simpleFoam"; then echo "$d: done already"; continue; fi',
      '    echo "Running $d"', '    (cd "$d" && sh ./Allrun)', 'done', 'echo "All done: import this folder in the app (Aero -> CFD -> Import results)."', ''].join('\n'),
  });
  files.push({
    path: `${root}/README.txt`,
    text: [
      `${car.name}: an aero sweep for OpenFOAM (ESI, openfoam.com), from Suspension Calculator.`, '',
      `${cases.length} cases, one a condition (ride heights, yaw, roll, speed): ${cases.map((c) => c.info.name).join(', ')}.`,
      `Mesh: ${o.mesh} (about ${(cells / 1e6).toFixed(1)} million cells a case; ${spec.iterations} iterations of simpleFoam, the last ${spec.average} averaged).`,
      `Each case on ${o.cores} core${o.cores > 1 ? 's' : ''} (set in Allrun; ${o.cores > 1 ? 'decomposed with scotch' : 'not decomposed'}).`, '',
      'To run:', '  1. Copy this folder to a computer with ESI OpenFOAM (Linux, or Ubuntu in WSL2 on Windows).',
      '     In WSL2, keep it in the Linux side (e.g. ~/), not under /mnt/c: it runs much faster there.',
      '  2. Open an OpenFOAM shell (e.g. "openfoam2512"), go to this folder and run: sh ./Allrun-all',
      '     (or one case: cd c01_design && sh ./Allrun). Each case writes its logs (log.*) and its forces',
      '     (postProcessing/forces_*/).', '  3. In the app: Aero -> CFD -> Import results, and pick this folder.', '',
      'The car is a body made from its sizes (wheelbase, tracks, ride heights, wheels). Its axes: x left, y up,',
      'z forward (mm); in the tunnel X downstream, Y right, Z up (m). caseInfo.json in each case says what it is.', '',
    ].join('\n'),
  });
  return { bytes: zipFiles(files), folder: root, cases: cases.length, cells };
}

/**
 * C5: a run's results from its folder's files (paths relative to the folder picked: <case>/caseInfo.json and
 * <case>/postProcessing/<forces>/<time>/{force,moment,forces}.dat; a leading folder is allowed).
 */
export function cfdResultsFromFiles(files: { path: string; text: string }[]): { results: CaseResult[]; skipped: string[]; ref: P3 | null } {
  const norm = files.map((f) => ({ path: f.path.replace(/\\/g, '/'), text: f.text }));
  const infos = norm.filter((f) => /(^|\/)caseInfo\.json$/.test(f.path));
  const results: CaseResult[] = [], skipped: string[] = [], notRun: string[] = [];
  let ref: P3 | null = null;
  for (const f of infos) {
    const dir = f.path.replace(/caseInfo\.json$/, '');
    let info: CaseInfo;
    try { info = JSON.parse(f.text) as CaseInfo; } catch { skipped.push(`${dir || '.'}: caseInfo.json can't be read`); continue; }
    if (info.format !== 'suspension-cfd-case') { skipped.push(`${dir}: not a Suspension Calculator case`); continue; }
    const outputs: Record<string, ForcesFiles> = {};
    for (const g of norm) {
      const m = g.path.startsWith(dir) && g.path.slice(dir.length).match(/^postProcessing\/([^/]+)\/([^/]+)\/(force|moment|forces)\.dat$/);
      if (!m) continue;
      const fo = (outputs[m[1]!] ??= {});
      (fo[m[3] as 'force' | 'moment' | 'forces'] ??= []).push({ t: Number(m[2]), text: g.text } as never);
    }
    // (Start times in order, so a restart's later file wins.)
    for (const fo of Object.values(outputs)) for (const k of ['force', 'moment', 'forces'] as const) {
      const xs = fo[k] as unknown as { t: number; text: string }[] | undefined;
      if (xs) fo[k] = xs.sort((a, b) => a.t - b.t).map((x) => x.text);
    }
    if (!Object.keys(outputs).length) { notRun.push(info.name); continue; }
    ref ??= info.ref;
    results.push(caseResult(info, outputs));
  }
  if (notRun.length) skipped.push(`${notRun.length === 1 ? `${notRun[0]} has` : `${notRun.length} cases have`} no forces yet (not run, or still running)${notRun.length > 1 ? `: ${notRun.sort().join(', ')}` : ''}.`);
  return { results, skipped, ref };
}

/** The results as the Aero panel's file (text), with what to tell you. */
export function cfdAeroText(results: CaseResult[], ref: P3, o: { name: string; wheelsAsParts: boolean }) {
  const { file, unsettled } = aeroFileFromResults(results, ref, o);
  return { text: JSON.stringify(file, null, 1), unsettled };
}
