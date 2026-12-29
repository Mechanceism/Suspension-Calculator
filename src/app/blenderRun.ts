/**
 * Round 25, Z7: a test run for the Blender script (the user: "Track and run exports to blender too would be cool"). The
 * run's playback frames resampled at the scene's frame rate: each corner's travel and the rack (for the rig's bake,
 * blenderExport.ts), where the car is (the rig object's world motion: the body's world pose from the run's world model,
 * as the Tests tab's Dynamic view draws it), each wheel's turn (its spin bone), the road as a mesh (the course's centre
 * line across its width, with its bank, grade and the road's bumps), and where the trackside cameras stand.
 *
 * Blender's world is the run's: metres, x and y level, z up (the course starts at the origin heading +x).
 */
import { course, courseRoadHeights, placeOnCourse } from '../core/tests/course';
import type { PlaybackFrame } from '../core/tests/run';
import { CORNER_IDS, isLeft, type CornerId } from '../core/vehicle/vehicle';
import type { CadFrame, Dir } from './measureFrame';
import { segmentSpec, runTrackWidths, type TestDesign } from './tests';

type V3 = [number, number, number];
type Q = [number, number, number, number];

/** A run to export: its course (the segments as the run took them, each one's half width, m) and its frames. */
export interface BlenderRun { name: string; segs: Parameters<typeof course>[0]; halfWidth: number[]; frames: PlaybackFrame[] }

/** A test and its run's frames as the export takes them: the course as the Dynamic view draws it (carWidth: m). */
export function blenderRunOf(test: TestDesign, frames: PlaybackFrame[], carWidth: number): BlenderRun {
  const segs = test.segments.map((sg) => segmentSpec(sg, test));
  const widths = runTrackWidths(test, carWidth);
  return { name: test.name, segs, halfWidth: segs.map((_, i) => (widths[i] ?? carWidth * 2) / 2), frames };
}

export interface RunBake {
  /** Each output frame's corner travels (mm) and main rack travel (mm). */
  inputs: { travel: Record<CornerId, number>; rack: number }[];
  markers: [string, number][];
  /** The rig's motion each frame (the car's frame in Blender → the world): x y z, then w x y z. */
  rig: number[];
  /** Each wheel's turn each frame about its outboard axis (rad; the sign so it rolls forward). */
  spin: Partial<Record<CornerId, number[]>>;
  road: { verts: number[]; faces: number[] };
  ground: { center: V3; size: V3 };
  /** The trackside cameras' places (m). */
  trackside: V3[];
  /** The car's forward direction in its Blender frame. */
  forward: V3;
  duration: number;
  notes: string[];
}

const r5 = (v: number) => Math.round(v * 1e5) / 1e5;
const r6 = (v: number) => Math.round(v * 1e6) / 1e6;

/** Unit quaternion [w, x, y, z] → rotation matrix (row-major). */
function matOf(q: Q): number[] {
  const [w, x, y, z] = q;
  return [
    1 - 2 * (y * y + z * z), 2 * (x * y - z * w), 2 * (x * z + y * w),
    2 * (x * y + z * w), 1 - 2 * (x * x + z * z), 2 * (y * z - x * w),
    2 * (x * z - y * w), 2 * (y * z + x * w), 1 - 2 * (x * x + y * y),
  ];
}
const mul = (a: number[], b: number[]) => { const o = new Array(9).fill(0) as number[]; for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) o[3 * i + j] += a[3 * i + k]! * b[3 * k + j]!; return o; };
const mv = (a: number[], v: V3): V3 => [0, 1, 2].map((i) => a[3 * i]! * v[0] + a[3 * i + 1]! * v[1] + a[3 * i + 2]! * v[2]) as V3;
/** Rotation matrix → unit quaternion [w, x, y, z]. */
function quatOf(m: number[]): Q {
  const [a, b, c, d, e, f, g, h, i] = m as [number, number, number, number, number, number, number, number, number];
  const tr = a + e + i;
  let q: Q;
  if (tr > 0) { const S = Math.sqrt(tr + 1) * 2; q = [S / 4, (h - f) / S, (c - g) / S, (d - b) / S]; }
  else if (a > e && a > i) { const S = Math.sqrt(1 + a - e - i) * 2; q = [(h - f) / S, S / 4, (b + d) / S, (c + g) / S]; }
  else if (e > i) { const S = Math.sqrt(1 + e - a - i) * 2; q = [(c - g) / S, (b + d) / S, S / 4, (f + h) / S]; }
  else { const S = Math.sqrt(1 + i - a - e) * 2; q = [(d - b) / S, (c + g) / S, (f + h) / S, S / 4]; }
  const n = Math.hypot(...q);
  return q.map((v) => v / n) as Q;
}
/** Between two unit quaternions (the shorter way, normalized). */
function nlerp(a: Q, b: Q, u: number): Q {
  const s = a[0] * b[0] + a[1] * b[1] + a[2] * b[2] + a[3] * b[3] < 0 ? -1 : 1;
  const q = a.map((v, i) => v + (s * b[i]! - v) * u) as Q;
  const n = Math.hypot(...q);
  return q.map((v) => v / n) as Q;
}

/** The car's Blender frame (m) → the vehicle frame (m: x left, y up, z forward, the design's origin): v = A·b + c. */
function carToVehicle(cad: CadFrame): { A: number[]; c: V3 } {
  const tool: Record<Dir, [number, number]> = { L: [0, 1], R: [0, -1], U: [1, 1], D: [1, -1], F: [2, 1], B: [2, -1] };
  const A = new Array(9).fill(0) as number[];
  cad.axes.forEach((d, i) => { const [t, s] = tool[d]; A[3 * t + i] = s; });
  return { A, c: cad.origin.map((v) => v / 1000) as V3 };
}

/** World (m) from scene axes (the Dynamic view's: X = world y, Y = world z, Z = world x). */
const SCENE_TO_WORLD = [0, 0, 1, 1, 0, 0, 0, 1, 0];
/** The road's turn as the Dynamic view places a car (scene axes; Euler YXZ of −grade, heading, −bank). */
function roadMatrix(heading: number, grade: number, bank: number): number[] {
  const cy = Math.cos(heading), sy = Math.sin(heading), cx = Math.cos(-grade), sx = Math.sin(-grade), cz = Math.cos(-bank), sz = Math.sin(-bank);
  const Ry = [cy, 0, sy, 0, 1, 0, -sy, 0, cy], Rx = [1, 0, 0, 0, cx, -sx, 0, sx, cx], Rz = [cz, -sz, 0, sz, cz, 0, 0, 0, 1];
  return mul(mul(Ry, Rx), Rz);
}
/** The body's turn in the car's frame, as poseFns: Rz(roll)·Rx(pitch). */
function poseRot(roll: number, pitch: number): number[] {
  const cr = Math.cos(roll), sr = Math.sin(roll), cp = Math.cos(pitch), sp = Math.sin(pitch);
  return mul([cr, -sr, 0, sr, cr, 0, 0, 0, 1], [1, 0, 0, 0, cp, -sp, 0, sp, cp]);
}

/** The run at the scene's frame rate: the inputs for the rig, its motion, the wheels' turn, the road, the cameras. */
export function bakeRun(run: BlenderRun, fps: number, cad: CadFrame): RunBake {
  const notes: string[] = [];
  const fr = run.frames;
  if (fr.length < 2) throw new Error('This run has no frames to play back: run the test again.');
  const t0 = fr[0]!.t, t1 = fr[fr.length - 1]!.t;
  const n = Math.max(2, Math.floor((t1 - t0) * fps) + 1);
  const points = course(run.segs);
  const segStart: number[] = [];
  run.segs.reduce((a, sg) => { segStart.push(a); return a + sg.distance; }, 0);
  const { A, c } = carToVehicle(cad);
  const ground = cad.origin[1];
  const world = fr.every((f) => f.world && f.ride);
  if (!world) notes.push(fr.some((f) => f.ride) ? 'Placed on the road from the course (this run has no world pose).' : 'This run has no ride over time: the car is drawn level at each moment, its wheels at the design height.');
  const inputs: RunBake['inputs'] = [];
  const markers: [string, number][] = [['Start', 1]];
  const rig: number[] = [];
  const spin: Partial<Record<CornerId, number[]>> = {};
  const hasSpin = fr.every((f) => f.wheelRotation);
  if (hasSpin) for (const id of CORNER_IDS) spin[id] = [];
  let lo = 0, lastSeg = fr[0]!.segment;
  let lastQ: Q | null = null;
  for (let k = 0; k < n; k++) {
    const t = Math.min(t1, t0 + k / fps);
    while (lo < fr.length - 2 && fr[lo + 1]!.t <= t) lo++;
    const a = fr[lo]!, b = fr[lo + 1]!;
    const u = b.t > a.t ? Math.min(1, Math.max(0, (t - a.t) / (b.t - a.t))) : 0;
    const L = (p: number, q: number) => p + (q - p) * u;
    const travel = {} as Record<CornerId, number>;
    for (const id of CORNER_IDS) travel[id] = L(a.ride?.travel[id] ?? 0, b.ride?.travel[id] ?? 0);
    inputs.push({ travel, rack: L(a.rack, b.rack) });
    if (a.segment !== lastSeg) { markers.push([`Segment ${a.segment + 1}`, k + 1]); lastSeg = a.segment; }
    let R: number[], p: V3;
    if (world) {
      const pa = a.world!.p, pb = b.world!.p;
      const o = nlerp(a.world!.o, b.world!.o, u);
      const Ro = matOf(o);
      R = mul(Ro, A);
      const rc = mv(Ro, c);
      p = [L(pa[0], pb[0]) + rc[0], L(pa[1], pb[1]) + rc[1], L(pa[2], pb[2]) + rc[2]];
    } else {
      // (The Dynamic view's road frame: placed on the course at the frame's distance, turned by its heading, grade and bank.)
      const pl = placeOnCourse(points, segStart, a), pm = placeOnCourse(points, segStart, b);
      const pose = { heave: L(a.ride?.pose.heave ?? 0, b.ride?.pose.heave ?? 0), roll: L(a.ride?.pose.roll ?? 0, b.ride?.pose.roll ?? 0), pitch: L(a.ride?.pose.pitch ?? 0, b.ride?.pose.pitch ?? 0) };
      const Rw = mul(SCENE_TO_WORLD, roadMatrix(L(pl.heading, pm.heading), L(pl.grade, pm.grade), L(pl.bank, pm.bank)));
      const Rp = poseRot(pose.roll, pose.pitch);
      R = mul(mul(Rw, Rp), A);
      const v = mv(Rp, c);
      const off = mv(Rw, [v[0], v[1] + (pose.heave - ground) / 1000, v[2]]);
      p = [L(pl.x, pm.x) + off[0], L(pl.y, pm.y) + off[1], L(pl.z, pm.z) + off[2]];
    }
    let q = quatOf(R);
    if (lastQ && q[0] * lastQ[0] + q[1] * lastQ[1] + q[2] * lastQ[2] + q[3] * lastQ[3] < 0) q = q.map((v) => -v) as Q;
    lastQ = q;
    rig.push(...p.map(r5), ...q.map(r6));
    // A wheel rolling forward turns about the car's left: + about the left wheels' outboard axis, − about the right's.
    if (hasSpin) for (const id of CORNER_IDS) spin[id]!.push(r5((isLeft(id) ? 1 : -1) * L(a.wheelRotation![id], b.wheelRotation![id])));
  }

  // The road: the centre line across its width (9 across), the bank and the road's own heights.
  const M = 9;
  const verts: number[] = [], faces: number[] = [];
  let minZ = Infinity;
  const box = [Infinity, -Infinity, Infinity, -Infinity];
  const heights = courseRoadHeights(run.segs, points.flatMap((p) => Array.from({ length: M }, (_, j) => ({ segment: p.segment, s: p.s, lateral: (run.halfWidth[p.segment] ?? 3) * ((2 * j) / (M - 1) - 1) }))));
  points.forEach((pt, i) => {
    const w = run.halfWidth[pt.segment] ?? 3;
    for (let j = 0; j < M; j++) {
      const lat = -w + (2 * w * j) / (M - 1);
      const x = pt.x - lat * Math.sin(pt.heading), y = pt.y + lat * Math.cos(pt.heading);
      const z = pt.z - lat * Math.sin(pt.bank) + heights[i * M + j]! / 1000;
      verts.push(r5(x), r5(y), r5(z));
      minZ = Math.min(minZ, z);
      box[0] = Math.min(box[0]!, x); box[1] = Math.max(box[1]!, x); box[2] = Math.min(box[2]!, y); box[3] = Math.max(box[3]!, y);
      if (i > 0 && j > 0) faces.push((i - 1) * M + (j - 1), (i - 1) * M + j, i * M + j, i * M + (j - 1));
    }
  });
  const margin = 30;
  const groundPlane = { center: [r5((box[0]! + box[1]!) / 2), r5((box[2]! + box[3]!) / 2), r5(minZ - 0.005)] as V3, size: [r5(box[1]! - box[0]! + 2 * margin), r5(box[3]! - box[2]! + 2 * margin), 0] as V3 };

  // The trackside cameras: along the course, on the outside of the turn there (the left on a straight), 1.7 m up.
  const total = points[points.length - 1]?.total ?? 0;
  const step = Math.max(40, total / 30);
  const trackside: V3[] = [];
  for (let d = step / 2, i = 0; d < total; d += step) {
    while (i < points.length - 1 && points[i]!.total < d) i++;
    const pt = points[i]!, before = points[Math.max(0, i - 3)]!, after = points[Math.min(points.length - 1, i + 3)]!;
    const turn = after.heading - before.heading;
    const side = turn > 1e-3 ? -1 : 1; // (a left turn: stand on its right, the outside)
    const lat = side * ((run.halfWidth[pt.segment] ?? 3) + 6);
    trackside.push([r5(pt.x - lat * Math.sin(pt.heading)), r5(pt.y + lat * Math.cos(pt.heading)), r5(pt.z + 1.7)]);
  }
  // The car's forward in its Blender frame (the axis that is the vehicle's +z).
  const fwd = [0, 1, 2].map((i) => A[3 * 2 + i]!) as V3;
  return { inputs, markers, rig, spin, road: { verts, faces }, ground: groundPlane, trackside, forward: fwd, duration: t1 - t0, notes };
}
