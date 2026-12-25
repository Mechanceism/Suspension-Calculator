/**
 * Round 27, P1: where the car sits in Fusion or Blender (the user: Fusion showed "the car ... sitting vertically"; "We
 * need the option to change orientation with an optional translate/rotate offset and mirror directions"; "Its own
 * placement").
 *
 * A placement is a base frame (the CAD's up axis and which way the car faces; or *My CAD*'s frame from Measured from)
 * and, on top of it, an optional rotation (degrees about the CAD's X, then Y, then Z), mirror (of each CAD axis) and
 * move (mm along the CAD's axes):  p_cad = move + Mirror · Rz · Ry · Rx · p_base.
 * The base frames that aren't My CAD's sit the car on the ground under its middle (half the wheelbase back from the
 * front axle, on the centerline), as Blender's export always has. Saved with the project (one for Fusion, one for
 * Blender); the Fusion script and the live link use the same one.
 */
import type { Dir, CadFrame } from './measureFrame';
import { rightHanded } from './measureFrame';

export type PlaceTarget = 'fusion' | 'blender';
/** auto: Fusion's own setting (Z or Y up: the add-in says; Z when not linked). */
export type PlaceFrame = 'auto' | 'zUp' | 'yUp' | 'cad';
export type SignedAxis = '+X' | '-X' | '+Y' | '-Y' | '+Z' | '-Z';
export type V3 = [number, number, number];

/**
 * Round 27, P6: what sits at the CAD's origin (the user: "Not everyone uses the center or cg ... let the user choose on
 * the frame or a spot relative to the frame as the reference location"). It's what stays still in Fusion or Blender
 * when the design changes: the front axle, and a new wheelbase moves only the rear.
 * at: along the car (the middle of the wheelbase, an axle, the CG, or a hardpoint); height: on the ground, at the
 * frame bottom (the app's height datum) or its own (an axle's wheel centers, the CG's, the point's); center: on the
 * centerline (a hardpoint's own side otherwise). Only for the Z-up and Y-up frames (My CAD's has its own origin).
 */
export type RefAt = 'middle' | 'front' | 'rear' | 'cg' | 'point';
export type RefHeight = 'ground' | 'frame' | 'own';
export interface PlaceRef { at: RefAt; point: string; height: RefHeight; center: boolean }
export const DEFAULT_REF: PlaceRef = { at: 'middle', point: '', height: 'ground', center: true };
export const REF_AT: RefAt[] = ['middle', 'front', 'rear', 'cg', 'point'];
export const REF_HEIGHTS: RefHeight[] = ['ground', 'frame', 'own'];

/** What the reference is measured from, in the app's car frame (x left, y up from the frame bottom, z forward of the
 *  front axle), mm. `point`: the chosen hardpoint's position (null when the design hasn't got it). */
export interface RefInputs { ground: number; wheelbase: number; cg: V3; axleY: { front: number; rear: number }; point: V3 | null }

/** The reference's place in the car frame: the CAD's origin. A hardpoint the design hasn't got: the middle. */
export function refOrigin(ref: PlaceRef, k: RefInputs): V3 {
  const at = ref.at === 'point' && !k.point ? 'middle' : ref.at;
  const own: V3 = at === 'front' ? [0, k.axleY.front, 0]
    : at === 'rear' ? [0, k.axleY.rear, -k.wheelbase]
    : at === 'cg' ? k.cg
    : at === 'point' ? k.point!
    : [0, (k.axleY.front + k.axleY.rear) / 2, -k.wheelbase / 2];
  const y = ref.height === 'ground' ? k.ground : ref.height === 'frame' ? 0 : own[1];
  return [ref.center ? 0 : own[0], y, own[2]];
}

export interface Placement {
  frame: PlaceFrame;
  /** Round 27, P6: what sits at the origin (the Z-up and Y-up frames). */
  ref: PlaceRef;
  /** Which CAD axis the car faces along (one across the up axis). */
  forward: SignedAxis;
  move: V3;
  rotate: V3;
  mirror: [boolean, boolean, boolean];
}

export const SIGNED_AXES: SignedAxis[] = ['+X', '-X', '+Y', '-Y', '+Z', '-Z'];

/** The front view of each: Fusion's and Blender's front views look at a car facing −Y (Z up) or +Z (Y up). */
export const defaultForward = (up: 'Z' | 'Y'): SignedAxis => (up === 'Z' ? '-Y' : '+Z');

export function defaultPlacement(target: PlaceTarget): Placement {
  return { frame: target === 'blender' ? 'zUp' : 'auto', ref: { ...DEFAULT_REF }, forward: '-Y', move: [0, 0, 0], rotate: [0, 0, 0], mirror: [false, false, false] };
}

/** The project's default: Fusion's is My CAD's frame when the points are entered in it (`measureMode` 'cad'). */
export function defaultPlacementFor(target: PlaceTarget, measureMode?: string): Placement {
  const d = defaultPlacement(target);
  return target === 'fusion' && measureMode === 'cad' ? { ...d, frame: 'cad' } : d;
}

export const isDefaultPlacement = (p: Placement | undefined, target: PlaceTarget, measureMode?: string): boolean =>
  !p || JSON.stringify(p) === JSON.stringify(defaultPlacementFor(target, measureMode));

/** The up axis a frame means (`seenUp`: what the Fusion add-in last said its designs use). */
export function upOf(frame: PlaceFrame, seenUp: 'Z' | 'Y' | null = null): 'Z' | 'Y' | null {
  if (frame === 'zUp') return 'Z';
  if (frame === 'yUp') return 'Y';
  if (frame === 'auto') return seenUp ?? 'Z';
  return null;
}

/** The forward axes a car may face with this up axis. */
export const forwardsFor = (up: 'Z' | 'Y'): SignedAxis[] => SIGNED_AXES.filter((a) => a[1] !== up);

/** The base frame's axes: up, the car's forward (or back) and, for a right-handed frame, left or right. */
export function axesFor(up: 'Z' | 'Y', forward: SignedAxis): [Dir, Dir, Dir] {
  const fwd = forward[1] === up ? defaultForward(up) : forward;
  const ui = up === 'Z' ? 2 : 1;
  const fi = 'XYZ'.indexOf(fwd[1]!);
  const oi = 3 - ui - fi;
  const axes: Dir[] = ['L', 'L', 'L'];
  axes[ui] = 'U';
  axes[fi] = fwd[0] === '+' ? 'F' : 'B';
  axes[oi] = 'L';
  if (!rightHanded(axes as [Dir, Dir, Dir])) axes[oi] = 'R';
  return axes as [Dir, Dir, Dir];
}

/** The rotation, mirror and move on top of the base frame. `m` row-major 3×3 (orthogonal), `t` mm. */
export interface Post { m: number[]; t: V3 }
export const IDENTITY_POST: Post = { m: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

const mul = (a: number[], b: number[]) => {
  const out = new Array(9).fill(0) as number[];
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) out[i * 3 + j]! += a[i * 3 + k]! * b[k * 3 + j]!;
  return out;
};

export function postOf(p: Placement): Post {
  const r = p.rotate.map((d) => (d * Math.PI) / 180);
  const [cx, sx, cy, sy, cz, sz] = [Math.cos(r[0]!), Math.sin(r[0]!), Math.cos(r[1]!), Math.sin(r[1]!), Math.cos(r[2]!), Math.sin(r[2]!)];
  const rx = [1, 0, 0, 0, cx, -sx, 0, sx, cx];
  const ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy];
  const rz = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  const mir = [p.mirror[0] ? -1 : 1, 0, 0, 0, p.mirror[1] ? -1 : 1, 0, 0, 0, p.mirror[2] ? -1 : 1];
  // (Exact zeros and ones for the right angles, so a 90° turn gives clean numbers.)
  const m = mul(mir, mul(rz, mul(ry, rx))).map((v) => (Math.abs(v) < 1e-12 ? 0 : Math.abs(Math.abs(v) - 1) < 1e-12 ? Math.sign(v) : v));
  return { m, t: [...p.move] as V3 };
}

export const isIdentityPost = (q: Post) => q.m.every((v, i) => v === IDENTITY_POST.m[i]) && q.t.every((v) => v === 0);

export function applyPost(q: Post, v: V3): V3 {
  const m = q.m;
  return [
    m[0]! * v[0] + m[1]! * v[1] + m[2]! * v[2] + q.t[0],
    m[3]! * v[0] + m[4]! * v[1] + m[5]! * v[2] + q.t[1],
    m[6]! * v[0] + m[7]! * v[1] + m[8]! * v[2] + q.t[2],
  ];
}

/** Back from the CAD to the base frame (m is orthogonal: its inverse is its transpose). */
export function unapplyPost(q: Post, v: V3): V3 {
  const m = q.m, d = [v[0] - q.t[0], v[1] - q.t[1], v[2] - q.t[2]];
  return [
    m[0]! * d[0]! + m[3]! * d[1]! + m[6]! * d[2]!,
    m[1]! * d[0]! + m[4]! * d[1]! + m[7]! * d[2]!,
    m[2]! * d[0]! + m[5]! * d[1]! + m[8]! * d[2]!,
  ];
}

/**
 * Round 27, P7: the post split for Fusion's component (the user: move it "using the move tool in fusion"; "Both
 * ways"). A component's position can turn and move it but not mirror it, so: inside the component, the mirror alone;
 * the component's position, a rotation and the move. post.m = Mi·R = (Mi·R·Mi)·Mi, and Mi·R·Mi is a rotation.
 */
export function splitPost(q: Post, mirror: [boolean, boolean, boolean]): { inner: Post; place: Post } {
  const mi = mirror.map((b) => (b ? -1 : 1));
  const inner: Post = { m: [mi[0]!, 0, 0, 0, mi[1]!, 0, 0, 0, mi[2]!], t: [0, 0, 0] };
  // (M·Mi: each column j of M times mi[j].)
  return { inner, place: { m: q.m.map((v, k) => v * mi[k % 3]!), t: [...q.t] as V3 } };
}

/** The turn (degrees about X, then Y, then Z: R = Rz·Ry·Rx) of a rotation. */
export function eulerOf(m: number[]): V3 {
  const r = (i: number, j: number) => m[i * 3 + j]!;
  const b = Math.asin(Math.max(-1, Math.min(1, -r(2, 0))));
  let a: number, c: number;
  if (Math.abs(Math.cos(b)) > 1e-9) { a = Math.atan2(r(2, 1), r(2, 2)); c = Math.atan2(r(1, 0), r(0, 0)); }
  else { c = 0; a = Math.atan2(-r(1, 2), r(1, 1)); }
  return [a, b, c].map((v) => (v * 180) / Math.PI) as V3;
}

const tidy = (v: number, per: number) => { const x = Math.round(v / per) * per; return Math.abs(x) < per / 2 ? 0 : Number(x.toFixed(6)); };

/** Whether two positions are the same (rotation within 1e-6, move within `tol` mm). */
export function samePlace(a: Post, b: Post, tol = 1e-3): boolean {
  return a.m.every((v, i) => Math.abs(v - b.m[i]!) < 1e-6) && a.t.every((v, i) => Math.abs(v - b.t[i]!) < tol);
}

/**
 * Round 27, P7: the placement a component's position in Fusion means (`m` its rotation, row-major; `t` mm): the turn
 * and move set from it, the frame, reference and mirror kept. null: not a rotation (a scaled or skewed component).
 */
export function placementFromPlace(p: Placement, m: number[], t: number[]): Placement | null {
  if (m.length !== 9 || t.length !== 3 || ![...m, ...t].every((v) => Number.isFinite(v))) return null;
  const det = m[0]! * (m[4]! * m[8]! - m[5]! * m[7]!) - m[1]! * (m[3]! * m[8]! - m[5]! * m[6]!) + m[2]! * (m[3]! * m[7]! - m[4]! * m[6]!);
  if (Math.abs(det - 1) > 1e-4) return null;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const dot = m[i * 3]! * m[j * 3]! + m[i * 3 + 1]! * m[j * 3 + 1]! + m[i * 3 + 2]! * m[j * 3 + 2]!;
    if (Math.abs(dot - (i === j ? 1 : 0)) > 1e-4) return null;
  }
  const mi = p.mirror.map((b) => (b ? -1 : 1));
  const R = m.map((v, k) => mi[Math.floor(k / 3)]! * v * mi[k % 3]!);
  return { ...p, rotate: eulerOf(R).map((v) => tidy(v, 1e-4)) as V3, move: t.map((v) => tidy(v, 1e-4)) as V3 };
}

/** Which way each CAD axis points on the car after the post (null when the rotation leaves it between two). */
export function cadAxisDirs(axes: [Dir, Dir, Dir], q: Post): [Dir | null, Dir | null, Dir | null] {
  // CAD axis i in base coordinates: row i of m (p_cad_i = m_i · p_base).
  return [0, 1, 2].map((i) => {
    const row = [q.m[i * 3]!, q.m[i * 3 + 1]!, q.m[i * 3 + 2]!];
    const j = row.findIndex((v) => Math.abs(Math.abs(v) - 1) < 1e-9);
    if (j < 0) return null;
    const d = axes[j]!;
    if (row[j]! > 0) return d;
    return ({ F: 'B', B: 'F', L: 'R', R: 'L', U: 'D', D: 'U' } as const)[d];
  }) as [Dir | null, Dir | null, Dir | null];
}

/** The base frame, from the placement, its reference's place in the car (`origin`, refOrigin's), and My CAD's frame. */
export function baseFrame(p: Placement, origin: V3, myCad: CadFrame, seenUp: 'Z' | 'Y' | null = null): CadFrame {
  const up = upOf(p.frame, seenUp);
  if (!up) return myCad;
  return { axes: axesFor(up, p.forward), origin: [...origin] as V3 };
}

/** Blender's forward (Z up there: one of ±X, ±Y). */
export function blenderForward(p: Placement): '-Y' | '+Y' | '+X' | '-X' {
  return (['-Y', '+Y', '+X', '-X'] as const).find((a) => a === p.forward) ?? '-Y';
}

export function readPlacement(raw: unknown, target: PlaceTarget): Placement | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const def = defaultPlacement(target);
  const v3 = (v: unknown): V3 => (Array.isArray(v) && v.length === 3 && v.every((x) => typeof x === 'number' && Number.isFinite(x)) ? [v[0], v[1], v[2]] : [0, 0, 0]);
  const frames: PlaceFrame[] = target === 'blender' ? ['zUp'] : ['auto', 'zUp', 'yUp', 'cad'];
  const frame = frames.includes(o.frame as PlaceFrame) ? o.frame as PlaceFrame : def.frame;
  const forward = SIGNED_AXES.includes(o.forward as SignedAxis) ? o.forward as SignedAxis : def.forward;
  const mirror = Array.isArray(o.mirror) && o.mirror.length === 3 ? o.mirror.map((x) => x === true) as [boolean, boolean, boolean] : def.mirror;
  const r = o.ref && typeof o.ref === 'object' ? o.ref as Record<string, unknown> : {};
  const ref: PlaceRef = {
    at: REF_AT.includes(r.at as RefAt) ? r.at as RefAt : DEFAULT_REF.at,
    point: typeof r.point === 'string' ? r.point : '',
    height: REF_HEIGHTS.includes(r.height as RefHeight) ? r.height as RefHeight : DEFAULT_REF.height,
    center: typeof r.center === 'boolean' ? r.center : DEFAULT_REF.center,
  };
  return { frame, ref, forward, move: v3(o.move), rotate: v3(o.rotate), mirror };
}
