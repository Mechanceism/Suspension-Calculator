/**
 * Round 26, L2: what the live link sends Blender, and what it makes of a point moved there.
 *   - The rig: the Blender script's data (blenderExport.ts) without keys, its bones fitted on a few poses (bump,
 *     droop, roll each way, lock each way) instead of the sweeps, so it's quick enough to send at each change.
 *   - The pose: one frame's solve (the Corner sliders' travel and rack, or a Tests playback's travels): each part's
 *     motion from the design and every point, in Blender's frame (metres).
 *   - A point moved while posed (the add-on's *Taken back to design*): back through the motion of the part that
 *     carries it to where it would be on the design.
 */
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import type { CornerState } from '../../core/suspension/doubleWishbone';
import type { DesignState } from '../store';
import {
  blenderData, blenderFrame, rigSolver, quatOf, DEFAULT_BLENDER,
  type BlenderData, type BlenderDetail, type BlenderOptions, type FrameInput,
} from '../blenderExport';
import type { Post } from '../placement';

type V3 = [number, number, number];
export interface LiveBlenderOptions { detail: BlenderDetail; forward: BlenderOptions['forward']; /** Round 27: the placement's turn, mirror and move. */ post?: Post }
export const DEFAULT_LIVE_BLENDER: LiveBlenderOptions = { detail: 'points', forward: '-Y' };

/** The rig as the add-on builds it: the export's data, no keys; `liveBodies` the parts its bones ride on. */
export type LiveRigData = BlenderData & { liveBodies: string[] };
/** A pose: each part's motion from the design ([x y z, w x y z], Blender's frame) and every point; `design` when at rest. */
export interface LivePose { bodies: Record<string, number[]>; points: Record<string, V3>; design: boolean }

const still = (): FrameInput => ({ travel: { FL: 0, FR: 0, RL: 0, RR: 0 }, rack: 0 });
const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** The poses the live rig's bones are fitted on: which part carries each bone through all of them. */
export function liveFrames(range: { bump: number; droop: number; rack: number }): FrameInput[] {
  const all = (t: number): FrameInput => ({ travel: { FL: t, FR: t, RL: t, RR: t }, rack: 0 });
  const a = Math.min(range.bump, range.droop);
  const out = [still(), all(range.bump), all(-range.droop), all(range.bump / 2),
    { travel: { FL: a, RL: a, FR: -a, RR: -a }, rack: 0 }, { travel: { FL: -a, RL: -a, FR: a, RR: a }, rack: 0 }];
  if (range.rack > 0) out.push({ ...still(), rack: range.rack }, { ...still(), rack: -range.rack }, { ...all(range.bump / 2), rack: range.rack / 2 });
  return out;
}

/**
 * Round 27, P9: a pose of the design, solved (warm-started from the last) in a CAD frame (metres), and a point moved
 * while posed taken back to where it would be on the design. Blender's rig and Fusion's sketch both use it: the app
 * keeps the pose, the add-ons only show it.
 */
export interface Poser {
  /** Solve one pose: every corner's points and parts' motions from the design, in the solver's frame. */
  solve(f: FrameInput): ReturnType<ReturnType<typeof rigSolver>['showState']>;
  /** Where a point moved to `x` (metres, the solver's frame) while posed would be on the design (null: no part carries it). */
  takeBack(name: string, x: V3): V3 | null;
}

/** Whether a pose is the design position (no travel, no steering). */
export const isDesignPose = (f: FrameInput) => CORNER_IDS.every((c) => Math.abs(f.travel[c]) < 1e-9) && Math.abs(f.rack) < 1e-9;

export function poserOf(solver: ReturnType<typeof rigSolver>, rests?: Map<string, V3>): Poser {
  const partsOf = new Map(solver.model.points.map((p) => [p.name, p.parts.map((x) => x.replace(/^(FL|FR|RL|RR)_/, ''))]));
  const cornerOf = new Map(solver.model.points.map((p) => [p.name, p.corner]));
  const restOf = rests ?? new Map(solver.model.points.map((p) => [p.name, p.p.map((v) => v / 1000) as V3]));
  let prev: Partial<Record<CornerId, CornerState>> = {};
  let last: ReturnType<typeof solver.showState> | null = null;
  const solve = (f: FrameInput) => {
    const st = solver.solveFrame(f, prev);
    for (const c of CORNER_IDS) if (st[c] && st[c]!.solve.status !== 'converged') st[c] = prev[c] ?? st[c];
    prev = st;
    last = solver.showState(st);
    return last;
  };
  const takeBack = (name: string, x: V3): V3 | null => {
    const c = cornerOf.get(name), rest = restOf.get(name);
    if (!c || !rest) return null;
    if (!last) return x;
    const posed = last[c].pts.get(name);
    if (!posed) return null;
    const near = (a: V3, b: V3, tol: number) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]) < tol;
    if (near(posed, rest, 2e-5)) return x; // (on the chassis, or not moved by this pose; the rest is rounded to 0.01 mm)
    // The part that carries it in this pose: its own parts first (an arm before the upright), then the upright, the axle.
    const ids = [...(partsOf.get(name) ?? []).filter((id) => id !== 'chassis'), 'upright', 'axle'];
    for (const id of ids) {
      const d = last[c].bodies.get(id);
      if (!d) continue;
      const carried: V3 = [0, 1, 2].map((i) => d.R[3 * i]! * rest[0] + d.R[3 * i + 1]! * rest[1] + d.R[3 * i + 2]! * rest[2] + d.t[i]!) as V3;
      if (!near(carried, posed, 1e-4)) continue;
      const v = [x[0] - d.t[0], x[1] - d.t[1], x[2] - d.t[2]];
      return [0, 1, 2].map((j) => d.R[j]! * v[0]! + d.R[3 + j]! * v[1]! + d.R[6 + j]! * v[2]!) as V3; // Rᵀ(x − t)
    }
    return null;
  };
  return { solve, takeBack };
}

export interface LiveBlender {
  rig: LiveRigData;
  /** Solve one pose (warm-started from the last). */
  pose(f: FrameInput): LivePose;
  /** Where a point moved to `x` while posed would be on the design (null: no part carries it in that pose). */
  takeBack(name: string, x: V3): V3 | null;
}

export function liveBlender(s: DesignState & { droop?: number; bump?: number }, opts: LiveBlenderOptions = DEFAULT_LIVE_BLENDER, name = 'Untitled'): LiveBlender {
  const range = { bump: Math.abs(s.bump ?? 50), droop: Math.abs(s.droop ?? 50), rack: Math.abs(s.steer.rackLimit.value) };
  const steeredAny = CORNER_IDS.some((c) => s.settings[c]?.steered);
  const full = blenderData(s, { ...DEFAULT_BLENDER, ...opts, motion: 'sweeps' }, name, null, liveFrames({ ...range, rack: steeredAny ? range.rack : 0 }));
  const rig: LiveRigData = {
    ...full, frameEnd: 1, markers: [], run: null,
    points: full.points.map((p) => ({ ...p, keys: null })),
    bodies: [], liveBodies: full.bodies.map((b) => b.name),
  };
  const solver = rigSolver(s, blenderFrame(s, opts.forward));
  const poser = poserOf(solver, new Map(rig.points.map((p) => [p.name, p.rest])));
  const lastQ = new Map<string, number[]>();

  const pose = (f: FrameInput): LivePose => {
    const shown = poser.solve(f);
    const bodies: Record<string, number[]> = {};
    for (const key of rig.liveBodies) {
      const i = key.indexOf('_');
      const d = shown[key.slice(0, i) as CornerId]?.bodies.get(key.slice(i + 1));
      if (!d) continue;
      let q = quatOf(d.R);
      const lq = lastQ.get(key);
      if (lq && q[0] * lq[0]! + q[1] * lq[1]! + q[2] * lq[2]! + q[3] * lq[3]! < 0) q = q.map((v) => -v) as typeof q;
      lastQ.set(key, q);
      bodies[key] = [...d.t.map(r5), ...q.map(r6)];
    }
    const points: Record<string, V3> = {};
    for (const p of rig.points) {
      const v = shown[p.corner]?.pts.get(p.name);
      if (v) points[p.name] = v.map(r5) as V3;
    }
    return { bodies, points, design: isDesignPose(f) };
  };

  return { rig, pose, takeBack: poser.takeBack };
}
