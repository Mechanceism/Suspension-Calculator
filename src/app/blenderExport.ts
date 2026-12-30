/**
 * Round 25, Z6: the Blender script (the user: "Ideally, your could render the design in blender if you wanted to with
 * its motions"; "Let the user decide if its just point and line data, generic size, or size based on strength. By
 * default use the point nd line data since the user can easily attach their own models to that with bones").
 *
 * A Python script for Blender that builds, in a collection of its own (rebuilt on each run):
 *   - an empty for every hardpoint (Blender's frame: Z up, metres), its location keyed through the sweeps;
 *   - an armature with a bone for every link. A link on one rigid part (an arm's leg, the upright's lines to the hub)
 *     turns exactly as that part does (the solver's own rotation), so a model parented to the bone follows it; a rod
 *     between parts (a tie rod, a multilink link, the Panhard rod) is aimed from end to end; the spring and damper
 *     also stretches. A wheel bone sits on each hub along its spin axis, with a spin bone under it for a wheel model
 *     (turned by a run, Z7);
 *   - optionally, models on the bones: tubes of a generic size, or of the tubes set in the Strength window, and the
 *     wheels and tires at their sizes;
 *   - the sweeps baked as keyframes: bump and droop, roll, and steering lock to lock, each marked on the timeline.
 *
 * The points come from the same model as the Fusion script (cadExport.ts), in a frame fixed for Blender: Z up, the car
 * facing −Y (Blender's front view) or +Y, the origin on the ground under the middle of the wheelbase.
 */
import { CORNER_IDS, isFront, isLeft, type CornerId } from '../core/vehicle/vehicle';
import { DoubleWishbone, type CornerState } from '../core/suspension/doubleWishbone';
import { strengthRoot } from '../core/suspension/strength';
import { cornerRack } from '../core/tests/steer';
import type { Mat3 } from '../core/math/mat3';
import { mergedCorners, rootOf, toGeometry, wheelEt, type DesignState, type PointKey } from './store';
import { cadModel, refOf, placementOf, type CadModel } from './cadExport';
import { axesFor, isIdentityPost, type Post } from './placement';
import { columns, defaultMeasureFrame, type CadFrame, type Column } from './measureFrame';
import { STATE_KEY } from './anchors';
import { racksOf } from './steerNodes';
import { zipFiles } from './zip';
import { bakeRun, type BlenderRun, type RunBake } from './blenderRun';

export type { BlenderRun } from './blenderRun';

export const BLENDER_SCRIPT = 'SuspensionRig';
export const BLENDER_COLLECTION = 'Suspension Calculator';
export type BlenderDetail = 'points' | 'generic' | 'strength';
export interface BlenderOptions {
  detail: BlenderDetail;
  sweeps: { bump: boolean; roll: boolean; steer: boolean };
  fps: 24 | 30 | 60;
  /** Which way the car faces: −Y (Blender's front view looks at its front) or +Y. */
  forward: '-Y' | '+Y' | '+X' | '-X';
  /** The motion: the sweeps, or a test run on its course (Z7). */
  motion: 'sweeps' | 'run';
  /** A run: switch between the trackside cameras as the car passes them (timeline markers bound to them). */
  trackside: boolean;
  /** Round 27, P1: the placement's turn, mirror and move (an empty the collection's objects hang on; absent: none). */
  post?: Post;
}
export const DEFAULT_BLENDER: BlenderOptions = { detail: 'points', sweeps: { bump: true, roll: true, steer: true }, fps: 24, forward: '-Y', motion: 'sweeps', trackside: false };

/** The sweeps' lengths (s). */
const SWEEP_SECONDS = { bump: 2, roll: 2, steer: 3 } as const;

/** Generic tube diameters (mm) by part, for *Generic sizes* and where the Strength window gives no tube. */
const GENERIC_DIA: Record<string, number> = {
  uca: 25, lca: 28, tieRod: 18, pushrod: 20, rocker: 22, spring: 55, locate: 30, steer: 20, upright: 35, axle: 75, chassis: 16,
};
const genericDia = (part: string) => GENERIC_DIA[part] ?? 20;

type V3 = [number, number, number];
type ShownState = { pts: Map<string, V3>; bodies: Map<string, { R: number[]; t: V3 }>; spin: V3 };

/** Blender's frame for the car, as a CAD frame: Z up, the car facing −Y or +Y; the origin on the ground mid-car. */
export function blenderFrame(s: DesignState, forward: BlenderOptions['forward']): CadFrame {
  // (Round 27, P6: the origin at the placement's reference.)
  return { axes: axesFor('Z', forward), origin: refOf(s, placementOf(s, 'blender')) };
}

const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** A rotation matrix (row-major) as a unit quaternion [w, x, y, z]. */
export function quatOf(m: number[]): [number, number, number, number] {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  const tr = a + e + i;
  let w: number, x: number, y: number, z: number;
  if (tr > 0) { const S = Math.sqrt(tr + 1) * 2; w = S / 4; x = (h - f) / S; y = (c - g) / S; z = (d - b) / S; }
  else if (a > e && a > i) { const S = Math.sqrt(1 + a - e - i) * 2; w = (h - f) / S; x = S / 4; y = (b + d) / S; z = (c + g) / S; }
  else if (e > i) { const S = Math.sqrt(1 + e - a - i) * 2; w = (c - g) / S; x = (b + d) / S; y = S / 4; z = (f + h) / S; }
  else { const S = Math.sqrt(1 + i - a - e) * 2; w = (d - b) / S; x = (c + g) / S; y = (f + h) / S; z = S / 4; }
  const n = Math.hypot(w, x, y, z);
  return [w / n, x / n, y / n, z / n];
}

/** One frame's inputs: each corner's travel and the main rack's travel. */
export interface FrameInput { travel: Record<CornerId, number>; rack: number }

/** The sweeps' frames and their markers. */
export function sweepFrames(opts: BlenderOptions, range: { bump: number; droop: number; rack: number }): { frames: FrameInput[]; markers: [string, number][] } {
  const still = (): FrameInput => ({ travel: { FL: 0, FR: 0, RL: 0, RR: 0 }, rack: 0 });
  const frames: FrameInput[] = [still()];
  const markers: [string, number][] = [['Design', 1]];
  const wave = (sec: number, at: (u: number) => FrameInput, name: string) => {
    const n = Math.max(2, Math.round(sec * opts.fps));
    markers.push([name, frames.length + 1]);
    for (let i = 1; i <= n; i++) frames.push(at(Math.sin((2 * Math.PI * i) / n)));
  };
  const half = (u: number, up: number, down: number) => (u >= 0 ? u * up : u * down);
  if (opts.sweeps.bump) wave(SWEEP_SECONDS.bump, (u) => { const t = half(u, range.bump, range.droop); return { travel: { FL: t, FR: t, RL: t, RR: t }, rack: 0 }; }, 'Bump and droop');
  if (opts.sweeps.roll) {
    const a = Math.min(range.bump, range.droop);
    wave(SWEEP_SECONDS.roll, (u) => ({ travel: { FL: a * u, RL: a * u, FR: -a * u, RR: -a * u }, rack: 0 }), 'Roll');
  }
  if (opts.sweeps.steer && range.rack > 0) wave(SWEEP_SECONDS.steer, (u) => ({ ...still(), rack: range.rack * u }), 'Steering, lock to lock');
  return { frames, markers };
}

/** A body's motion from the design: x ↦ P + R R₀ᵀ (x − P₀) (the corner's frame, mm). */
function delta(p: { position: { x: number; y: number; z: number }; rotation: Mat3 }, p0: { position: { x: number; y: number; z: number }; rotation: Mat3 }) {
  const R = p.rotation as unknown as number[], R0 = p0.rotation as unknown as number[];
  const M = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) M[3 * i + j] = R[3 * i]! * R0[3 * j]! + R[3 * i + 1]! * R0[3 * j + 1]! + R[3 * i + 2]! * R0[3 * j + 2]!;
  const P = [p.position.x, p.position.y, p.position.z], P0 = [p0.position.x, p0.position.y, p0.position.z];
  const t = [0, 1, 2].map((i) => P[i]! - (M[3 * i]! * P0[0]! + M[3 * i + 1]! * P0[1]! + M[3 * i + 2]! * P0[2]!));
  return { M, t };
}

/** That motion seen in a shown frame (columns: shown = S p + o; metres): R = S M Sᵀ, t = (S (t + M ... )) / 1000. */
function shownDelta(cols: [Column, Column, Column], d: { M: number[]; t: number[] }): { R: number[]; t: V3 } {
  const S = (i: number, j: number) => (cols[i]!.tool === j ? cols[i]!.sign : 0);
  const R = [0, 0, 0, 0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    let v = 0;
    for (let a = 0; a < 3; a++) for (let b = 0; b < 3; b++) v += S(i, a) * d.M[3 * a + b]! * S(j, b);
    R[3 * i + j] = v;
  }
  // y' = S (M Sᵀ (y − o) + t) + o = R y + [S t + o − R o]
  const o = cols.map((c) => c.offset);
  const t = [0, 1, 2].map((i) => {
    let st = 0; for (let a = 0; a < 3; a++) st += S(i, a) * d.t[a]!;
    let ro = 0; for (let j = 0; j < 3; j++) ro += R[3 * i + j]! * o[j]!;
    return (st + o[i]! - ro) / 1000;
  }) as V3;
  return { R, t };
}

const apply = (d: { R: number[]; t: V3 }, p: V3): V3 => [0, 1, 2].map((i) => d.R[3 * i]! * p[0] + d.R[3 * i + 1]! * p[1] + d.R[3 * i + 2]! * p[2] + d.t[i]!) as V3;
const turn = (d: { R: number[] }, v: V3): V3 => [0, 1, 2].map((i) => d.R[3 * i]! * v[0] + d.R[3 * i + 1]! * v[1] + d.R[3 * i + 2]! * v[2]) as V3;
const dist = (a: V3, b: V3) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

export interface BlenderBone { name: string; a: string; b: string; body: string | null; stretch: boolean; part: string; radius: number; sized: 'generic' | 'strength' }
export interface BlenderWheel { corner: CornerId; name: string; hub: string; center: V3; axis: V3; body: string | null; radius: number; width: number; rim: number }
export interface BlenderData {
  name: string; source: string; collection: string; fps: number; frameEnd: number; markers: [string, number][];
  detail: BlenderDetail; forward: BlenderOptions['forward'];
  /** Round 27: the placement empty's matrix (4×4, row-major, metres; null: none). */
  placement: number[] | null;
  points: { name: string; label: string; corner: CornerId; rest: V3; keys: number[] | null }[];
  bodies: { name: string; keys: number[] }[];
  bones: BlenderBone[];
  wheels: BlenderWheel[];
  notes: string[];
  /** A test run (Z7): the rig's motion, the wheels' turn, the road, the cameras. */
  run: (Omit<RunBake, 'inputs' | 'markers' | 'notes'> & { name: string; switchCameras: boolean; chase: [number, number] }) | null;
}

/** The strength part a link is (its tube in the Strength window), by its ends. */
function strengthPartOf(part: string, a: PointKey, b: PointKey, multi: boolean): string[] {
  const has = (k: PointKey) => a === k || b === k;
  if (part === 'uca' || part === 'lca') {
    const arm = part === 'uca' ? 'upper' : 'lower';
    const front = has(part === 'uca' ? 'ucaFwd' : 'lcaFwd');
    const fr = front ? 'front' : 'rear';
    if (multi) return [`${arm} ${fr} link`];
    return [`${arm} arm, ${fr} leg`, `arm, ${fr} leg`, `arm, ${fr} pivot`];
  }
  if (part === 'tieRod') return ['tie rod'];
  if (part === 'pushrod') return ['pushrod'];
  return [];
}

/**
 * Each corner's solver and one frame's solve shown in Blender's frame (metres): the export's frames, and (round 26) the
 * live rig's pose.
 */
export function rigSolver(s: DesignState, cad: CadFrame, model: CadModel = cadModel(s, cad)) {
  const wb = s.vehicle.wheelbase.value;
  const mf = { ...defaultMeasureFrame(), mode: 'cad' as const, cad };
  const corners = mergedCorners(s);
  const ownRacks = racksOf(s, { cFactor: s.steer.cFactor.value });

  // Each corner's solver, its design state, and its points' design positions (shown, metres).
  const built = CORNER_IDS.map((c) => {
    const g = corners[rootOf(c, s.links)].geom;
    const corner = new DoubleWishbone(toGeometry(g));
    const cols = columns(mf, c, wb);
    return { c, g, corner, cols, beam: corner.solidAxle || corner.twistBeam };
  });
  const show = (cols: [Column, Column, Column], p: { x: number; y: number; z: number }): V3 => cols.map((k) => (k.sign * [p.x, p.y, p.z][k.tool]! + k.offset) / 1000) as V3;
  const showDir = (cols: [Column, Column, Column], v: { x: number; y: number; z: number }): V3 => cols.map((k) => k.sign * [v.x, v.y, v.z][k.tool]!) as V3;

  // Solve every frame (each corner warm-started from the last; a frame that doesn't solve holds the one before).
  const solveFrame = (f: FrameInput, prev: Partial<Record<CornerId, CornerState>>): Partial<Record<CornerId, CornerState>> => {
    const out: Partial<Record<CornerId, CornerState>> = {};
    for (const b of built) {
      if (out[b.c]) continue;
      const steered = !!s.settings[b.c]?.steered;
      if (b.beam) {
        const l: CornerId = isFront(b.c) ? 'FL' : 'RL', r: CornerId = isFront(b.c) ? 'FR' : 'RR';
        const axRack = b.corner.geometry.steeredAxle && steered ? f.rack : 0;
        try {
          const pair = b.corner.solveAxle({ left: f.travel[l], right: f.travel[r], rack: axRack });
          out[l] = pair.left; out[r] = pair.right;
        } catch { out[l] = prev[l]; out[r] = prev[r]; }
        continue;
      }
      const own = ownRacks?.[b.c] ? cornerRack({ racks: ownRacks }, b.c, f.rack) : f.rack;
      const rack = steered ? (isLeft(b.c) ? own : -own) : 0;
      try { out[b.c] = b.corner.solve({ travel: f.travel[b.c], rack }, prev[b.c]?.poses); }
      catch { out[b.c] = prev[b.c]; }
    }
    return out;
  };
  // (The design position: the rest pose every motion is from.)
  const design = solveFrame({ travel: { FL: 0, FR: 0, RL: 0, RR: 0 }, rack: 0 }, {});
  // A frame's corners: their points and their bodies' motions from the design, in Blender's frame.
  const showState = (st: Partial<Record<CornerId, CornerState>>): Record<CornerId, ShownState> => {
    const rec = {} as Record<CornerId, ShownState>;
    for (const b of built) {
      const cs = st[b.c], d0 = design[b.c];
      const pts = new Map<string, V3>();
      const bodies = new Map<string, { R: number[]; t: V3 }>();
      if (cs && d0) {
        for (const [id, pose] of Object.entries(cs.poses)) {
          const p0 = d0.poses[id];
          if (p0) bodies.set(id, shownDelta(b.cols, delta(pose, p0)));
        }
      }
      rec[b.c] = { pts, bodies, spin: cs ? showDir(b.cols, cs.spinAxis) : [1, 0, 0] };
      const et = wheelEt(b.g);
      for (const p of model.points.filter((x) => x.corner === b.c)) {
        const solved = cs ? (cs.points as unknown as Record<string, { x: number; y: number; z: number } | undefined>)[STATE_KEY[p.key]] : undefined;
        if (solved) {
          // (The solver's wheel center is the tire's centerline: the hub face is the wheel offset outboard of it.)
          const q = p.key === 'wheelCenter' && cs ? { x: solved.x + et * cs.spinAxis.x, y: solved.y + et * cs.spinAxis.y, z: solved.z + et * cs.spinAxis.z } : solved;
          pts.set(p.name, show(b.cols, q));
        }
      }
      // A point the solver doesn't give (a steered beam axle's kingpin, a Watt's axle's Panhard points): on the axle, or
      // fixed on the chassis.
      for (const p of model.points.filter((x) => x.corner === b.c && !pts.has(x.name))) {
        const rest: V3 = p.p.map((v) => v / 1000) as V3;
        const onChassis = p.parts.some((x) => x.endsWith('_chassis'));
        const body = onChassis ? undefined : bodies.get('axle') ?? bodies.get('upright');
        pts.set(p.name, body ? apply(body, rest) : rest);
      }
    }
    return rec;
  };
  return { model, built, solveFrame, design, showState };
}

/**
 * The script's data: the points, the solver's bodies' motions, the bones, the wheels, through the sweeps. `s` is the
 * design with the motion's range (the app's droop and bump; 50 mm each when absent).
 */
export function blenderData(s: DesignState & { droop?: number; bump?: number }, opts: BlenderOptions = DEFAULT_BLENDER, name = 'Untitled', run?: BlenderRun | null, given?: FrameInput[]): BlenderData {
  const cad = blenderFrame(s, opts.forward);
  const model: CadModel = cadModel(s, cad);
  const corners = mergedCorners(s);
  const notes: string[] = [];
  const range = { bump: Math.abs(s.bump ?? 50), droop: Math.abs(s.droop ?? 50), rack: Math.abs(s.steer.rackLimit.value) };
  const steeredAny = CORNER_IDS.some((c) => s.settings[c]?.steered);
  let frames: FrameInput[], markers: [string, number][];
  let bake: RunBake | null = null;
  if (given) { frames = given; markers = [['Design', 1]]; }
  else if (opts.motion === 'run') {
    if (!run) throw new Error('No test run to export: run a test in the Tests tab first.');
    bake = bakeRun(run, opts.fps, cad);
    frames = bake.inputs; markers = bake.markers; notes.push(...bake.notes);
  } else ({ frames, markers } = sweepFrames({ ...opts, sweeps: { ...opts.sweeps, steer: opts.sweeps.steer && steeredAny } }, range));
  const { built, solveFrame, design, showState } = rigSolver(s, cad, model);
  let held = 0;
  const states: Partial<Record<CornerId, CornerState>>[] = [];
  let prev: Partial<Record<CornerId, CornerState>> = {};
  for (const f of frames) {
    const st = solveFrame(f, prev);
    for (const c of CORNER_IDS) if (st[c] && (st[c]!.solve.status !== 'converged')) { st[c] = prev[c] ?? st[c]; held++; }
    states.push(st); prev = st;
  }
  if (held) notes.push(`${held} corner frames didn't solve and hold the frame before (the linkage locks within the travel).`);
  // The design, then each frame, each corner: its points and its bodies' motions, in Blender's frame.
  const shownAll = [design, ...states].map(showState);
  const rest0 = shownAll[0]!;
  const shown = shownAll.slice(1);

  // The points: their rest positions and, when they move, every frame's.
  const moving = frames.length > 1;
  const points = model.points.map((p) => {
    const rest = rest0[p.corner].pts.get(p.name)!;
    const track = shown.map((f) => f[p.corner].pts.get(p.name)!);
    const moves = moving && track.some((v) => dist(v, rest) > 1e-6);
    return { name: p.name, label: p.label, corner: p.corner, rest: rest.map(r5) as V3, keys: moves ? track.flatMap((v) => v.map(r5)) : null };
  });
  const restOf = new Map(points.map((p) => [p.name, p.rest]));
  const trackOf = (n: string, c: CornerId) => shown.map((f) => f[c].pts.get(n)!);

  // Does a body carry these points through every frame?
  const carries = (c: CornerId, body: string, names: string[]) => shown.every((f) => {
    const d = f[c].bodies.get(body);
    return !!d && names.every((n) => dist(apply(d, restOf.get(n)!), f[c].pts.get(n)!) < 5e-5);
  });
  const usedBodies = new Set<string>();
  const bodyFor = (c: CornerId, part: string, names: string[]): string | null => {
    if (names.every((n) => trackOf(n, c).every((v) => dist(v, restOf.get(n)!) < 1e-6))) return null;
    const ids = [...rest0[c].bodies.keys()].filter((id) => id !== 'chassis');
    const pref = [part, part === 'upright' ? 'axle' : '', 'upright'];
    ids.sort((x, y) => (pref.includes(x) ? pref.indexOf(x) : 9) - (pref.includes(y) ? pref.indexOf(y) : 9));
    for (const id of ids) if (carries(c, id, names)) { usedBodies.add(`${c}:${id}`); return `${c}_${id}`; }
    return null;
  };

  // The bones: one per link.
  const bones: BlenderBone[] = [];
  const pointKey = new Map(model.points.map((p) => [p.name, p]));
  const seen = new Set<string>();
  for (const l of model.lines) {
    const pa = pointKey.get(l.a)!, pb = pointKey.get(l.b)!;
    const c = pa.corner;
    const part = l.part.replace(/^(FL|FR|RL|RR)_/, '');
    if (dist(restOf.get(l.a)!, restOf.get(l.b)!) < 1e-4) continue;
    const short = (n: string) => n.replace(/^(FL|FR|RL|RR)_/, '');
    let bname = `${l.a}-${short(l.b)}`;
    if (/_axle$/.test(l.part)) bname = `${l.part[0]!.toUpperCase()}${l.part.slice(1)} housing`;
    if (seen.has(bname)) continue;
    seen.add(bname);
    const axleLine = /_axle$/.test(l.part);
    let body = axleLine ? null : bodyFor(c, part, [l.a, l.b]);
    if (axleLine) {
      // (A solid axle's housing: on the axle body, as each side sees it.)
      const ids = [...rest0[c].bodies.keys()].filter((id) => id === 'axle' || id === 'upright');
      for (const id of ids) if (shown.every((f) => { const d = f[c].bodies.get(id)!; return dist(apply(d, restOf.get(l.a)!), f[c].pts.get(l.a)!) < 5e-5 && dist(apply(d, restOf.get(l.b)!), f[pb.corner].pts.get(l.b)!) < 5e-5; })) { body = `${c}_${id}`; usedBodies.add(`${c}:${id}`); break; }
    }
    const lens = shown.map((f) => dist(f[c].pts.get(l.a)!, f[pb.corner].pts.get(l.b)!));
    const stretch = !body && (part === 'spring' || part === 'second' || Math.max(...lens) - Math.min(...lens) > 1e-4);
    // Its size: the Strength window's tube, else the generic one.
    let dia = genericDia(axleLine ? 'axle' : part), sized: BlenderBone['sized'] = 'generic';
    if (opts.detail === 'strength') {
      const g = corners[rootOf(c, s.links)].geom;
      const specs = s.strength.parts[strengthRoot(c, s.strength.links)] ?? {};
      for (const n of strengthPartOf(part, pa.key, pb.key, g.kind === 'multilink')) {
        const sp = specs[n];
        if (sp?.source === 'tube' && sp.od && sp.od > 0) { dia = sp.od; sized = 'strength'; break; }
      }
    }
    bones.push({ name: bname, a: l.a, b: l.b, body, stretch, part: axleLine ? 'axle' : part, radius: r5(dia / 2000), sized });
  }

  // The wheels: on the body that carries the hub and turns its spin axis.
  const wheels: BlenderWheel[] = built.flatMap((b) => {
    const hub = `${b.c}_Hub_Ctr`;
    const hubName = model.points.find((p) => p.corner === b.c && p.key === 'wheelCenter')?.name ?? hub;
    const sc = b.g.scalars;
    const axis0 = rest0[b.c].spin;
    const et = wheelEt(b.g);
    const rest = restOf.get(hubName)!;
    const center = [0, 1, 2].map((i) => r5(rest[i]! - (et / 1000) * axis0[i]!)) as V3;
    const ids = [...rest0[b.c].bodies.keys()].filter((id) => id !== 'chassis').sort((x, y) => (x === 'upright' ? -1 : y === 'upright' ? 1 : 0));
    let body: string | null = null;
    for (const id of ids) {
      const ok = shown.every((f) => { const d = f[b.c].bodies.get(id)!; return dist(apply(d, rest), f[b.c].pts.get(hubName)!) < 5e-5 && dist(turn(d, axis0), f[b.c].spin) < 1e-4; });
      if (ok) { body = `${b.c}_${id}`; usedBodies.add(`${b.c}:${id}`); break; }
    }
    if (!body && moving) notes.push(`${b.c}: no part carries the wheel through the motion; its wheel bone stays at the design position.`);
    const one: BlenderWheel = {
      corner: b.c, name: `${b.c}_Wheel`, hub: hubName, center, axis: axis0.map(r6) as V3, body,
      radius: r5(sc.tireDiameter.value / 2000), width: r5(sc.tireWidth.value / 1000), rim: r5(sc.rimDiameter.value / 2000),
    };
    if (!b.g.dual) return [one];
    // (A dually: two wheels either side of the hub, both on its body.)
    const half = b.g.dual.spacing.value / 2000, at = (s: number) => center.map((x, i) => r5(x + s * axis0[i]!)) as V3;
    return [{ ...one, center: at(-half) }, { ...one, name: `${b.c}_Wheel_Outer`, center: at(half) }];
  });

  // The bodies the bones and wheels ride on: their motion every frame (x y z, then w x y z).
  const bodies = moving ? [...usedBodies].map((key) => {
    const [c, id] = key.split(':') as [CornerId, string];
    let last: [number, number, number, number] | null = null;
    const keys = shown.flatMap((f) => {
      const d = f[c].bodies.get(id)!;
      let q = quatOf(d.R);
      if (last && q[0] * last[0] + q[1] * last[1] + q[2] * last[2] + q[3] * last[3] < 0) q = q.map((v) => -v) as typeof q;
      last = q;
      return [...d.t.map(r5), ...q.map(r6)];
    });
    return { name: `${c}_${id}`, keys };
  }) : [];

  const ax = `the car facing ${opts.forward.replace('-', '−')}`;
  const placed = opts.post && !isIdentityPost(opts.post) ? ', then turned, mirrored or moved as the placement says (the empty "Suspension placement")' : '';
  return {
    name, source: `${name}; metres, Z up, ${ax}, the origin on the ground under the middle of the wheelbase${placed}${bake && run ? `; driven in ${run.name}'s world (the course from the origin, heading +X)` : ''}`,
    collection: BLENDER_COLLECTION, fps: opts.fps, frameEnd: frames.length, markers, detail: opts.detail, forward: opts.forward,
    placement: opts.post && !isIdentityPost(opts.post) ? [0, 1, 2].flatMap((i) => [opts.post!.m[i * 3]!, opts.post!.m[i * 3 + 1]!, opts.post!.m[i * 3 + 2]!, r6(opts.post!.t[i] / 1000)]).concat([0, 0, 0, 1]) : null,
    points, bodies, bones, wheels, notes,
    run: bake && run ? {
      name: run.name, rig: bake.rig, spin: bake.spin, road: bake.road, ground: bake.ground, trackside: bake.trackside, forward: bake.forward,
      duration: bake.duration, switchCameras: opts.trackside, chase: [7, 2.2],
    } : null,
  };
}

/**
 * The script's functions (round 26: shared with the live add-on, which sets `DATA` to the rig the app sends and builds
 * it with `run(live=True)`). They read the module's `DATA` and `RIG`.
 */
export const BLENDER_LIB_PY = `

def remove_tree(coll):
    for child in list(coll.children):
        remove_tree(child)
    for o in list(coll.objects):
        data = o.data
        bpy.data.objects.remove(o, do_unlink=True)
        if data is not None and data.users == 0:
            if isinstance(data, bpy.types.Mesh):
                bpy.data.meshes.remove(data)
            elif isinstance(data, bpy.types.Armature):
                bpy.data.armatures.remove(data)
            elif isinstance(data, bpy.types.Camera):
                bpy.data.cameras.remove(data)
    if coll.name != DATA['collection']:
        bpy.data.collections.remove(coll)


def collection(scene):
    coll = bpy.data.collections.get(DATA['collection'])
    if coll is None:
        coll = bpy.data.collections.new(DATA['collection'])
    else:
        remove_tree(coll)
    if coll.name not in [c.name for c in scene.collection.children]:
        scene.collection.children.link(coll)
    for a in list(bpy.data.actions):
        if a.name.startswith('SC ') and a.users == 0:
            bpy.data.actions.remove(a)
    return coll


def sub(parent, name):
    c = bpy.data.collections.new(name)
    parent.children.link(c)
    return c


def material(name, rgba):
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.diffuse_color = rgba
    if hasattr(m, 'use_nodes'):
        m.use_nodes = True
    tree = getattr(m, 'node_tree', None)
    bsdf = tree.nodes.get('Principled BSDF') if tree else None
    if bsdf:
        bsdf.inputs['Base Color'].default_value = rgba
    return m


def cylinder(name, radius, depth, coll, mat, segments=16):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    try:
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, radius1=radius, radius2=radius, depth=depth)
    except TypeError:  # (Blender 2.9x: the radii were called diameter1 / diameter2)
        bmesh.ops.create_cone(bm, cap_ends=True, cap_tris=False, segments=segments, diameter1=radius, diameter2=radius, depth=depth)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    coll.objects.link(o)
    return o


def tire(name, outer, inner, width, coll, mat, segments=48):
    # A tire: the tread and both sidewalls down to the rim (a ring, open in the middle for the rim), along Z.
    verts, faces = [], []
    h = width / 2
    for i in range(segments):
        a = 2 * math.pi * i / segments
        c, s = math.cos(a), math.sin(a)
        verts += [(outer * c, outer * s, -h), (outer * c, outer * s, h), (inner * c, inner * s, h), (inner * c, inner * s, -h)]
    for i in range(segments):
        a, b = 4 * i, 4 * ((i + 1) % segments)
        faces += [(a, b, b + 1, a + 1), (a + 1, b + 1, b + 2, a + 2), (a + 3, a + 2, b + 2, b + 3), (a, a + 3, b + 3, b)]
    me = bpy.data.meshes.new(name)
    me.from_pydata(verts, [], faces)
    me.update()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    coll.objects.link(o)
    return o


def sphere(name, radius, coll, mat):
    me = bpy.data.meshes.new(name)
    bm = bmesh.new()
    try:
        bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, radius=radius)
    except TypeError:  # (Blender 2.9x: diameter, meaning the radius)
        bmesh.ops.create_uvsphere(bm, u_segments=12, v_segments=8, diameter=radius)
    bm.to_mesh(me)
    bm.free()
    me.materials.append(mat)
    o = bpy.data.objects.new(name, me)
    coll.objects.link(o)
    return o


def on_bone(o, rig, bone, local):
    # Parented to a bone: Blender places the child at the bone's tail; local is from the bone's head.
    o.parent = rig
    o.parent_type = 'BONE'
    o.parent_bone = bone.name
    o.matrix_parent_inverse = Matrix.Identity(4)
    o.matrix_basis = Matrix.Translation((0.0, -bone.length, 0.0)) @ local


def fcurves_of(owner):
    ad = owner.animation_data
    try:
        return ad.action.fcurves
    except AttributeError:  # (Blender 5: an action's curves are in its slot's channel bag)
        from bpy_extras import anim_utils
        return anim_utils.action_get_channelbag_for_slot(ad.action, ad.action_slot).fcurves


def key_track(owner, path, frames, values, size):
    # One keyframe per frame on each channel of a property (no per-key operator calls).
    for i in range(size):
        owner.keyframe_insert(data_path=path, index=i, frame=1)
        fc = fcurves_of(owner).find(path, index=i)
        n = len(frames)
        fc.keyframe_points.clear()
        fc.keyframe_points.add(n)
        co = [0.0] * (2 * n)
        for k in range(n):
            co[2 * k] = frames[k]
            co[2 * k + 1] = values[k * size + i]
        fc.keyframe_points.foreach_set('co', co)
        for kp in fc.keyframe_points:
            kp.interpolation = 'LINEAR'
        fc.update()


def look(eye, target):
    # A camera at eye looking at target (its -Z forward, +Y up).
    d = Vector(target) - Vector(eye)
    return d.to_track_quat('-Z', 'Y')


def camera(name, coll, lens=35.0, ortho=None):
    cd = bpy.data.cameras.new(name)
    cd.lens = lens
    cd.clip_end = 5000.0
    if ortho:
        cd.type = 'ORTHO'
        cd.ortho_scale = ortho
    o = bpy.data.objects.new(name, cd)
    coll.objects.link(o)
    o.rotation_mode = 'QUATERNION'
    return o


def key_quats(owner, frames, quats):
    flat, last = [], None
    for q in quats:
        if last is not None and q.dot(last) < 0:
            q = Quaternion((-q[0], -q[1], -q[2], -q[3]))
        last = q
        flat += list(q)
    key_track(owner, 'rotation_quaternion', frames, flat, 4)


def drive(scene, coll, rig, frames, n):
    # A test run (Z7): the road, the car driven along it, its wheels turning, and the cameras.
    RUN = DATA['run']
    course = sub(coll, 'Course')
    cams = sub(coll, 'Cameras')
    road = RUN['road']
    v, f = road['verts'], road['faces']
    me = bpy.data.meshes.new('SC road')
    me.from_pydata([tuple(v[3 * i:3 * i + 3]) for i in range(len(v) // 3)], [], [tuple(f[4 * i:4 * i + 4]) for i in range(len(f) // 4)])
    me.update()
    me.materials.append(material('SC road', (0.12, 0.13, 0.15, 1.0)))
    o = bpy.data.objects.new('Road', me)
    course.objects.link(o)
    g = RUN['ground']
    cx, cy, cz = g['center']
    hx, hy = g['size'][0] / 2, g['size'][1] / 2
    me = bpy.data.meshes.new('SC ground')
    me.from_pydata([(cx - hx, cy - hy, cz), (cx + hx, cy - hy, cz), (cx + hx, cy + hy, cz), (cx - hx, cy + hy, cz)], [], [(0, 1, 2, 3)])
    me.update()
    me.materials.append(material('SC ground', (0.22, 0.26, 0.2, 1.0)))
    o = bpy.data.objects.new('Ground', me)
    course.objects.link(o)

    # The car: the rig (its points and bones with it) along the course.
    rig.rotation_mode = 'QUATERNION'
    k = RUN['rig']
    if not rig.animation_data or not rig.animation_data.action:
        rig.animation_data_create()
        rig.animation_data.action = bpy.data.actions.new('SC rig')
    locs, rots = [], []
    for i in range(n):
        locs += k[7 * i:7 * i + 3]
        rots += k[7 * i + 3:7 * i + 7]
    key_track(rig, 'location', frames, locs, 3)
    key_track(rig, 'rotation_quaternion', frames, rots, 4)
    # The wheels turning (each spin bone about its axle).
    for w in DATA['wheels']:
        a = RUN['spin'].get(w['corner'])
        if not a:
            continue
        pb = rig.pose.bones[w['name'] + '_Spin']
        pb.rotation_mode = 'QUATERNION'
        q = []
        for i in range(n):
            q += [math.cos(a[i] / 2), 0.0, math.sin(a[i] / 2), 0.0]
        key_track(rig, 'pose.bones["{}"].rotation_quaternion'.format(pb.name), frames, q, 4)

    # The cameras: a chase camera behind the car (the scene's), one overhead, and trackside ones turning to follow it.
    car = [Vector(k[7 * i:7 * i + 3]) for i in range(n)]
    turn = [Quaternion(k[7 * i + 3:7 * i + 7]) for i in range(n)]
    up = Vector((0.0, 0.0, 0.6))
    fwd0 = Vector(RUN['forward'])
    back, high = RUN['chase']
    a = 1.0 - math.exp(-1.0 / (DATA['fps'] * 0.6))
    chase = camera('Chase', cams)
    eyes, quats, smooth = [], [], None
    for i in range(n):
        f = turn[i].to_matrix() @ fwd0
        f = Vector((f[0], f[1], 0.0))
        f = f.normalized() if f.length > 1e-6 else Vector((1.0, 0.0, 0.0))
        smooth = f if smooth is None else (smooth * (1.0 - a) + f * a).normalized()
        eye = car[i] - smooth * back + Vector((0.0, 0.0, high))
        eyes += list(eye)
        quats.append(look(eye, car[i] + up))
    chase.animation_data_create()
    chase.animation_data.action = bpy.data.actions.new('SC Chase')
    key_track(chase, 'location', frames, eyes, 3)
    key_quats(chase, frames, quats)
    scene.camera = chase
    span = max(g['size'][0], g['size'][1])
    top = camera('Overhead', cams, ortho=span)
    top.location = (cx, cy, cz + span + 50.0)
    top.rotation_quaternion = (1.0, 0.0, 0.0, 0.0)
    side = []
    for j, p in enumerate(RUN['trackside']):
        c = camera('Trackside {}'.format(j + 1), cams, 50.0)
        c.location = p
        c.animation_data_create()
        c.animation_data.action = bpy.data.actions.new('SC Trackside {}'.format(j + 1))
        key_quats(c, frames, [look(p, car[i] + up) for i in range(n)])
        side.append(c)
    if RUN['switchCameras'] and side:
        # Bind each trackside camera from when the car is nearest it (timeline markers switch the scene's camera).
        last = None
        for i in range(n):
            j = min(range(len(side)), key=lambda m: (Vector(RUN['trackside'][m]) - car[i]).length)
            if j != last:
                m = scene.timeline_markers.new('SC: Camera {}'.format(j + 1), frame=frames[i])
                m.camera = side[j]
                last = j


def bone_basis(b, rest_m, body_m, h, t, h0, t0):
    """A bone's pose (its basis): on a part, the part's motion from the design (body_m); else aimed from its head h to
    its tail t (h0, t0 at the design), stretched along its length if it stretches."""
    if body_m is not None:
        m = body_m @ rest_m
        s = 1.0
    else:
        d0, d = (t0 - h0), (t - h)
        rot = d0.rotation_difference(d).to_matrix().to_4x4()
        m = Matrix.Translation(h) @ rot @ Matrix.Translation(-h0) @ rest_m
        s = d.length / d0.length if b['stretch'] and d0.length > 0 else 1.0
    return rest_m.inverted() @ m @ Matrix.Diagonal((1.0, s, 1.0, 1.0))


def build_models(rig, models_coll):
    """The models: tubes on the link bones, joint balls on the points, wheels and tires on the spin bones."""
    tube = material('SC tube', (0.55, 0.57, 0.6, 1.0))
    strong = material('SC tube (Strength)', (0.85, 0.45, 0.15, 1.0))
    spring = material('SC spring', (0.8, 0.15, 0.12, 1.0))
    rubber = material('SC tire', (0.04, 0.04, 0.045, 1.0))
    rim = material('SC rim', (0.7, 0.72, 0.75, 1.0))
    joint = material('SC joint', (0.25, 0.27, 0.3, 1.0))
    rx = Matrix.Rotation(math.radians(-90.0), 4, 'X')
    for b in DATA['bones']:
        bone = rig.data.bones[b['name']]
        mat = spring if b['part'] in ('spring', 'second') else strong if b['sized'] == 'strength' else tube
        o = cylinder(b['name'], b['radius'], bone.length, models_coll, mat)
        on_bone(o, rig, bone, Matrix.Translation((0.0, bone.length / 2, 0.0)) @ rx)
    for p in DATA['points']:
        o = sphere(p['name'] + ' joint', 0.016, models_coll, joint)
        o.parent = bpy.data.objects[p['name']]
    for w in DATA['wheels']:
        bone = rig.data.bones[w['name'] + '_Spin']
        o = tire(w['name'] + ' tire', w['radius'], w['rim'], w['width'], models_coll, rubber)
        on_bone(o, rig, bone, rx)
        o = cylinder(w['name'] + ' rim', w['rim'], w['width'] * 0.85, models_coll, rim, 32)
        on_bone(o, rig, bone, rx)


def place(coll):
    """Round 27: the placement's turn, mirror and move: an empty the collection's top objects (the rig, a run's road
    and cameras) hang on. None (DATA's placement null): any such empty kept at no turn."""
    m = DATA.get('placement')
    e = next((o for o in coll.objects if o.get('sc_placement')), None)
    if e is None:
        if m is None:
            return None
        e = bpy.data.objects.new('Suspension placement', None)
        e['sc_placement'] = True
        e.empty_display_type = 'ARROWS'
        e.empty_display_size = 0.25
        coll.objects.link(e)
    e.matrix_world = Matrix([m[0:4], m[4:8], m[8:12], m[12:16]]) if m else Matrix.Identity(4)
    for o in coll.objects:
        if o is not e and o.parent is None:
            o.parent = e
            o.matrix_parent_inverse = Matrix.Identity(4)
    return e


def run(live=False):
    """Build the rig (live: the design pose, no keys, the scene's timeline left alone)."""
    scene = bpy.context.scene
    if bpy.context.object and bpy.context.object.mode != 'OBJECT':
        bpy.ops.object.mode_set(mode='OBJECT')
    coll = collection(scene)
    bpy.context.view_layer.update()
    points_coll = sub(coll, 'Hardpoints')
    models_coll = sub(coll, 'Models') if DATA['detail'] != 'points' else None
    n = 1 if live else DATA['frameEnd']
    frames = list(range(1, n + 1))
    if not live:
        scene.render.fps = DATA['fps']
        scene.frame_start = 1
        scene.frame_end = max(n, 2)
        for m in list(scene.timeline_markers):
            if m.name.startswith('SC: '):
                scene.timeline_markers.remove(m)
        for name, f in DATA['markers']:
            scene.timeline_markers.new('SC: ' + name, frame=f)

    # The armature: a bone per link, a wheel bone (and its spin bone) per hub.
    arm = bpy.data.armatures.new(RIG)
    arm.display_type = 'STICK'
    rig = bpy.data.objects.new(RIG, arm)
    coll.objects.link(rig)
    rig.show_in_front = True
    view_layer = bpy.context.view_layer
    for o in list(view_layer.objects.selected):
        if o is not None:  # (an object just removed can linger in the selection until the view layer updates)
            o.select_set(False)
    view_layer.objects.active = rig
    rig.select_set(True)
    rest = {p['name']: Vector(p['rest']) for p in DATA['points']}
    bpy.ops.object.mode_set(mode='EDIT')
    for b in DATA['bones']:
        eb = arm.edit_bones.new(b['name'])
        eb.head = rest[b['a']]
        eb.tail = rest[b['b']]
    for w in DATA['wheels']:
        c, ax = Vector(w['center']), Vector(w['axis'])
        eb = arm.edit_bones.new(w['name'])
        eb.head = c
        eb.tail = c + ax * max(w['width'] / 2, 0.05)
        spin = arm.edit_bones.new(w['name'] + '_Spin')
        spin.head = eb.head
        spin.tail = eb.tail
        spin.roll = eb.roll
        spin.parent = eb
        spin.use_connect = False
    bpy.ops.object.mode_set(mode='OBJECT')

    # The bodies' motions, per frame.
    bodies = {}
    for b in ([] if live else DATA['bodies']):
        k = b['keys']
        bodies[b['name']] = [(Vector(k[7 * i:7 * i + 3]), Quaternion(k[7 * i + 3:7 * i + 7])) for i in range(n)]

    def body_matrix(name, i):
        t, q = bodies[name][i]
        return Matrix.Translation(t) @ q.to_matrix().to_4x4()

    track = {p['name']: p['keys'] for p in DATA['points']}

    def at(name, i):
        k = track[name]
        return Vector(k[3 * i:3 * i + 3]) if k else rest[name]

    # Key the bones (each bone has no parent but the spin bones: its pose is its rest matrix's inverse times where it is).
    if n > 1 and not live:
        rig.animation_data_create()
        rig.animation_data.action = bpy.data.actions.new('SC rig')
        for b in DATA['bones'] + [dict(name=w['name'], body=w['body'], a=None, b=None, stretch=False) for w in DATA['wheels']]:
            pb = rig.pose.bones[b['name']]
            pb.rotation_mode = 'QUATERNION'
            rest_m = pb.bone.matrix_local
            if b['body'] is None and b['a'] is None:
                continue
            moves = b['body'] is not None or (track.get(b['a']) or track.get(b['b']))
            if not moves:
                continue
            locs, rots, scales = [], [], []
            last = None
            h0, t0 = (rest[b['a']], rest[b['b']]) if b['a'] else (None, None)
            for i in range(n):
                if b['body'] is not None:
                    basis = bone_basis(b, rest_m, body_matrix(b['body'], i), None, None, h0, t0)
                else:
                    basis = bone_basis(b, rest_m, None, at(b['a'], i), at(b['b'], i), h0, t0)
                loc, q, sc = basis.decompose()
                if last is not None and q.dot(last) < 0:
                    q.negate()
                last = q
                locs += list(loc)
                rots += list(q)
                scales += list(sc)
            path = 'pose.bones["{}"].'.format(b['name'])
            key_track(rig, path + 'location', frames, locs, 3)
            key_track(rig, path + 'rotation_quaternion', frames, rots, 4)
            if b['stretch']:
                key_track(rig, path + 'scale', frames, scales, 3)

    # The hardpoints: an empty each, on the rig (so a run moves them with it), keyed where they move.
    for p in DATA['points']:
        e = bpy.data.objects.new(p['name'], None)
        e.empty_display_type = 'SPHERE'
        e.empty_display_size = 0.012
        e['label'] = p['label']
        points_coll.objects.link(e)
        e.parent = rig
        e.location = rest[p['name']]
        if p['keys'] and n > 1 and not live:
            e.animation_data_create()
            e.animation_data.action = bpy.data.actions.new('SC ' + p['name'])
            key_track(e, 'location', frames, p['keys'], 3)

    if models_coll is not None:
        build_models(rig, models_coll)

    if DATA['run'] and not live:
        drive(scene, coll, rig, frames, n)

    place(coll)
    if not live:
        scene.frame_set(1)
    msg = 'Suspension Calculator: {} points, {} bones, {} frames.'.format(len(DATA['points']), len(DATA['bones']) + 2 * len(DATA['wheels']), n)
    for note in DATA['notes']:
        msg += ' ' + note
    print(msg)
    return msg


`;

/** The script's Python (the data embedded). */
export function blenderPython(data: BlenderData): string {
  const json = JSON.stringify(data).replace(/'''/g, "\\'\\'\\'");
  return `# Suspension Calculator -> Blender: the car's hardpoints, links and sweeps.
# Exported from: ${data.source.replace(/\n/g, ' ')}
#
# In Blender (2.93 or later): the Scripting workspace, Text > Open this file, then Run Script (or: blender --python
# ${BLENDER_SCRIPT}.py). It builds the collection "${data.collection}" (rebuilt on each run, so run a new export the same
# way): an empty per hardpoint, an armature "Suspension rig" with a bone per link and a wheel bone per hub, and the
# ${data.run ? `run of ${data.run.name} keyed (the road, the car along it, cameras)` : 'sweeps keyed'} on the timeline (markers: ${data.markers.slice(0, 6).map((m) => m[0]).join(', ')}${data.markers.length > 6 ? '…' : ''}).
#
# To attach your own models: parent a model to a bone (select the model, then the rig, Pose Mode, select the bone,
# Ctrl+P > Bone). A bone on one part (an arm's leg, the upright) turns exactly as the part does; the wheel models go on
# the FL_Wheel_Spin bones (a run turns those).
import bpy, bmesh, json, math
from mathutils import Matrix, Vector, Quaternion

DATA = json.loads(r'''${json}''')
RIG = 'Suspension rig'
${BLENDER_LIB_PY}if __name__ == '__main__':
    run()
`;
}

/** The download: the script and a note on running it. */
export function blenderZip(s: DesignState & { droop?: number; bump?: number }, opts: BlenderOptions = DEFAULT_BLENDER, name = 'Untitled', run?: BlenderRun | null): Uint8Array {
  const data = blenderData(s, opts, name, run);
  return zipFiles([
    { path: `${BLENDER_SCRIPT}/${BLENDER_SCRIPT}.py`, text: blenderPython(data) },
    { path: `${BLENDER_SCRIPT}/README.txt`, text: `Suspension Calculator: Blender script\n\n1. In Blender (2.93 or later), open the Scripting workspace.\n2. Text > Open, pick ${BLENDER_SCRIPT}.py, then Run Script (Alt+P).\n   (Or from a command line: blender yourfile.blend --python ${BLENDER_SCRIPT}.py)\n\nIt builds the collection "${data.collection}": ${data.points.length} hardpoint empties, the armature "Suspension rig" (${data.bones.length} link bones, a wheel bone and a spin bone per hub)${data.detail !== 'points' ? ', and models of the links and wheels' : ''}, and ${data.frameEnd} frames of ${data.run ? `the run of ${data.run.name} (${data.run.duration.toFixed(1)} s: the road, the car driven along it, a chase camera, an overhead one and ${data.run.trackside.length} trackside ones)` : `sweeps (${data.markers.map((m) => m[0]).join(', ')})`}.\nPoints in ${data.source.replace(/^[^;]*; /, '')}.\nRun it again after a new export: the collection is rebuilt (keep your own models outside it).\n\nTo attach a model: select it, then the rig; in Pose Mode select the bone; Ctrl+P > Bone.\n` },
  ]);
}
