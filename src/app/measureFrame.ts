/**
 * Round 25, Z2: what the points are measured from (the user: "my intuitive answer is could be both"; the three
 * choices agreed). The points stay in the tool's own frame (each corner's: X outboard from the car's centerline, Y up
 * from the frame bottom, Z forward from its axle); this only changes the zero and the direction of each axis the
 * point pages, the CSV (Z4) and the CAD exports show and read.
 *
 * - **The tool's frame**: as stored.
 * - **On the car** (a tape measure in a garage), per axle: X from the car's centerline, or in from the tire's outer
 *   face; Y up from the ground, the car measured with the frame bottom a set height above it; Z forward from the
 *   hub's plumb mark. The references are numbers the user can change (taken from the design when first chosen, and
 *   not moved by the points after: a point measured from the tire's face doesn't move the face).
 * - **My CAD**: one frame for the whole car: where its origin is (in the car: forward of the front axle, left of the
 *   centerline, above the frame bottom) and which way each of its axes points.
 *
 * Every choice is a shift and a sign on one of the tool's axes (`columns`), so a value typed in one column changes
 * one coordinate of the point.
 */
import { isFront, isLeft, type CornerId } from '../core/vehicle/vehicle';

export type MeasureMode = 'tool' | 'car' | 'cad';
/** On the car, one axle's references (mm, the tool's frame). */
export interface CarRef {
  x: 'centerline' | 'face';
  /** The tire's outer face, mm outboard of the centerline (with `x: 'face'`). */
  faceX: number;
  /** The frame bottom (Y 0) above the ground where the car was measured, mm. */
  frameH: number;
  /** The hub's plumb mark (Z of the hub center), mm forward of the axle. */
  plumbZ: number;
}
/** A direction in the car: forward, back, left, right, up, down. */
export type Dir = 'F' | 'B' | 'L' | 'R' | 'U' | 'D';
export const DIRS: Dir[] = ['F', 'B', 'L', 'R', 'U', 'D'];
export const DIR_LABELS: Record<Dir, string> = { F: 'forward', B: 'back', L: 'left', R: 'right', U: 'up', D: 'down' };
export interface CadFrame {
  /** Where the CAD's X, Y and Z point. */
  axes: [Dir, Dir, Dir];
  /** The CAD's origin in the car: [left of the centerline, above the frame bottom, forward of the front axle], mm. */
  origin: [number, number, number];
}
export interface MeasureFrame { mode: MeasureMode; front: CarRef; rear: CarRef; cad: CadFrame }

/** Common CAD frames (the vehicle-dynamics standards and the body grid most car CAD uses). */
export const CAD_PRESETS: { id: string; label: string; axes: [Dir, Dir, Dir] }[] = [
  { id: 'tool', label: 'X left, Y up, Z forward (the tool’s)', axes: ['L', 'U', 'F'] },
  { id: 'iso', label: 'X forward, Y left, Z up (ISO 8855)', axes: ['F', 'L', 'U'] },
  { id: 'sae', label: 'X forward, Y right, Z down (SAE J670)', axes: ['F', 'R', 'D'] },
  { id: 'body', label: 'X back, Y right, Z up (car body grid)', axes: ['B', 'R', 'U'] },
  { id: 'yup', label: 'X right, Y up, Z back (Y-up CAD, front view)', axes: ['R', 'U', 'B'] },
];

/** The car frame's axis (0 left, 1 up, 2 forward) and sign of a direction. */
const AXIS: Record<Dir, [0 | 1 | 2, 1 | -1]> = { L: [0, 1], R: [0, -1], U: [1, 1], D: [1, -1], F: [2, 1], B: [2, -1] };
export const dirAxis = (d: Dir) => AXIS[d];

/** Three directions along three different axes? */
export function axesValid(axes: [Dir, Dir, Dir]): boolean {
  return new Set(axes.map((d) => AXIS[d][0])).size === 3;
}
/** Right-handed (as the tool, Fusion and Blender are)? */
export function rightHanded(axes: [Dir, Dir, Dir]): boolean {
  const v = axes.map((d) => { const [a, s] = AXIS[d]; const e = [0, 0, 0]; e[a] = s; return e; });
  const [a, b, c] = v as [number[], number[], number[]];
  const det = a[0]! * (b[1]! * c[2]! - b[2]! * c[1]!) - a[1]! * (b[0]! * c[2]! - b[2]! * c[0]!) + a[2]! * (b[0]! * c[1]! - b[1]! * c[0]!);
  return det > 0;
}

/** The tool's own frame and a car's references, as a new design starts. */
export function defaultMeasureFrame(): MeasureFrame {
  const ref: CarRef = { x: 'centerline', faceX: 0, frameH: 0, plumbZ: 0 };
  return { mode: 'tool', front: { ...ref }, rear: { ...ref }, cad: { axes: ['L', 'U', 'F'], origin: [0, 0, 0] } };
}

/** A shown column: the tool's axis it is, and shown = sign · tool + offset. */
export interface Column { tool: 0 | 1 | 2; sign: 1 | -1; offset: number; label: string }

/** The three columns a corner's points are shown in. */
export function columns(mf: MeasureFrame | undefined, corner: CornerId, wheelbase: number): [Column, Column, Column] {
  if (!mf || mf.mode === 'tool') return [
    { tool: 0, sign: 1, offset: 0, label: 'X' }, { tool: 1, sign: 1, offset: 0, label: 'Y' }, { tool: 2, sign: 1, offset: 0, label: 'Z' },
  ];
  if (mf.mode === 'car') {
    const r = isFront(corner) ? mf.front : mf.rear;
    return [
      r.x === 'face' ? { tool: 0, sign: -1, offset: r.faceX, label: 'X in from the tire face' } : { tool: 0, sign: 1, offset: 0, label: 'X from the centerline' },
      { tool: 1, sign: 1, offset: r.frameH, label: 'Y above the ground' },
      { tool: 2, sign: 1, offset: -r.plumbZ, label: 'Z forward of the hub' },
    ];
  }
  // My CAD: shown_i = s · (car[a] − origin[a]); car X = side · x, car Z = z + (rear: −wheelbase).
  const side = isLeft(corner) ? 1 : -1;
  const dz = isFront(corner) ? 0 : -wheelbase;
  return mf.cad.axes.map((d, i) => {
    const [a, s] = AXIS[d];
    const toolSign = (a === 0 ? s * side : s) as 1 | -1;
    const offset = s * ((a === 2 ? dz : 0) - mf.cad.origin[a]);
    return { tool: a, sign: toolSign, offset, label: `${'XYZ'[i]} (${DIR_LABELS[d]})` };
  }) as [Column, Column, Column];
}

/** A point as shown (three numbers in the column order). */
export function toShown(cols: [Column, Column, Column], p: [number, number, number]): [number, number, number] {
  return cols.map((c) => c.sign * p[c.tool] + c.offset) as [number, number, number];
}
/** A shown value back to the tool's: the axis and its value. */
export function fromShown(col: Column, v: number): { axis: 0 | 1 | 2; value: number } {
  return { axis: col.tool, value: col.sign * (v - col.offset) };
}

/** An axle's references taken from the design (when *On the car* is first chosen). */
export function carRefFrom(d: { hubX: number; tireWidth: number; tireDiameter: number; hubY: number; hubZ: number; rideHeight: number | null }): CarRef {
  return {
    x: 'centerline',
    faceX: Math.round((d.hubX + d.tireWidth / 2) * 10) / 10,
    frameH: Math.round((d.rideHeight ?? d.tireDiameter / 2 - d.hubY) * 10) / 10,
    plumbZ: Math.round(d.hubZ * 10) / 10,
  };
}

/** A saved frame, checked (anything odd: the default's). */
export function readMeasureFrame(raw: unknown): MeasureFrame | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const o = raw as Record<string, unknown>;
  const def = defaultMeasureFrame();
  const num = (v: unknown, d: number) => (typeof v === 'number' && Number.isFinite(v) ? v : d);
  const ref = (v: unknown): CarRef => {
    const r = v && typeof v === 'object' ? v as Record<string, unknown> : {};
    return { x: r.x === 'face' ? 'face' : 'centerline', faceX: num(r.faceX, 0), frameH: num(r.frameH, 0), plumbZ: num(r.plumbZ, 0) };
  };
  const c = o.cad && typeof o.cad === 'object' ? o.cad as Record<string, unknown> : {};
  const axes = Array.isArray(c.axes) && c.axes.length === 3 && c.axes.every((d) => DIRS.includes(d as Dir)) && axesValid(c.axes as [Dir, Dir, Dir])
    ? c.axes as [Dir, Dir, Dir] : def.cad.axes;
  const origin = Array.isArray(c.origin) && c.origin.length === 3 ? c.origin.map((v) => num(v, 0)) as [number, number, number] : def.cad.origin;
  const mode: MeasureMode = o.mode === 'car' || o.mode === 'cad' ? o.mode : 'tool';
  return { mode, front: ref(o.front), rear: ref(o.rear), cad: { axes, origin } };
}

/** Is it the default (nothing to save)? */
export function isDefaultFrame(mf: MeasureFrame | undefined): boolean {
  return !mf || JSON.stringify(mf) === JSON.stringify(defaultMeasureFrame());
}
