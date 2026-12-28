/**
 * Round 32, C3: your own model of the car for the CFD — from an STL / OBJ file, or sent by Fusion or Blender over the
 * live link — put into the car's frame (x left, y up, z forward, mm) the way the live links place the car: as it sits
 * in Fusion, as it sits in Blender, or already in the app's axes. Its wheels are found (named wheel / tire / rim, or
 * the size and place of one) and spin with the road; or the app's own wheels are used in their place.
 */
import { bounds, closedCheck, type P3, type Surface, type Tri } from '../../core/cfd/mesh';
import type { CarShape, WheelSpin } from '../../core/cfd/genericBody';
import { baseFrame, postOf, unapplyPost, blenderForward, type V3 } from '../placement';
import { placementOf, refOf, cadFrameOf } from '../cadExport';
import { blenderFrame } from '../blenderExport';
import { dirAxis, type CadFrame } from '../measureFrame';
import type { DesignState } from '../store';

export type OwnUnits = 'mm' | 'cm' | 'm' | 'in';
export const UNIT_MM: Record<OwnUnits, number> = { mm: 1, cm: 10, m: 1000, in: 25.4 };
/** Where the model's axes are: as the car is placed in Fusion, in Blender, or the app's own. */
export type OwnFrame = 'fusion' | 'blender' | 'app';
export type OwnWheels = 'model' | 'app';

export interface OwnModel {
  name: string;
  from: 'file' | 'fusion' | 'blender';
  /** In the model's units and axes. */
  parts: Surface[];
  units: OwnUnits;
  frame: OwnFrame;
  wheels: OwnWheels;
  notes: string[];
}

/** A point of the CAD's base frame (mm) in the car's frame. */
function fromCad(f: CadFrame, p: V3): P3 {
  const out: P3 = [f.origin[0], f.origin[1], f.origin[2]];
  for (let i = 0; i < 3; i++) { const [ax, sign] = dirAxis(f.axes[i]!); out[ax] += sign * p[i]!; }
  return out;
}

/** The model's points in the car's frame (mm). */
export function toCarFrame(s: DesignState, m: Pick<OwnModel, 'units' | 'frame'>, seenUp: 'Z' | 'Y' | null = null): (p: P3) => P3 {
  const k = UNIT_MM[m.units];
  if (m.frame === 'app') return (p) => [p[0] * k, p[1] * k, p[2] * k];
  const pl = placementOf(s, m.frame);
  const post = postOf(pl);
  const base: CadFrame = m.frame === 'blender' ? blenderFrame(s, blenderForward(pl)) : baseFrame(pl, refOf(s, pl), cadFrameOf(s), seenUp);
  return (p) => fromCad(base, unapplyPost(post, [p[0] * k, p[1] * k, p[2] * k]));
}

/** The units that make the model about the car's length (the longest side 1.2 to 3 wheelbases). */
export function guessUnits(parts: Surface[], wheelbase: number): OwnUnits {
  if (!parts.length) return 'mm';
  const b = bounds(parts);
  const long = Math.max(b.hi[0] - b.lo[0], b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
  const want = 1.8 * wheelbase;
  return (['mm', 'cm', 'm', 'in'] as OwnUnits[]).reduce((best, u) => (Math.abs(Math.log((long * UNIT_MM[u]) / want)) < Math.abs(Math.log((long * UNIT_MM[best]) / want)) ? u : best), 'mm');
}

export interface CarWheel { id: string; center: P3; radius: number; width: number }

/** Which of the car's wheels a part is (by its name or its size and place), or none. */
export function wheelOfPart(p: Surface, wheels: CarWheel[]): CarWheel | null {
  const b = bounds([p]);
  const c: P3 = [(b.lo[0] + b.hi[0]) / 2, (b.lo[1] + b.hi[1]) / 2, (b.lo[2] + b.hi[2]) / 2];
  const named = /wheel|tire|tyre|rim/i.test(p.name);
  let best: CarWheel | null = null, d = Infinity;
  for (const w of wheels) {
    const dd = Math.hypot(c[0] - w.center[0], c[1] - w.center[1], c[2] - w.center[2]);
    if (dd < d) { d = dd; best = w; }
  }
  if (!best) return null;
  const size = Math.max(b.hi[1] - b.lo[1], b.hi[2] - b.lo[2]);
  const near = d < 0.35 * best.radius;
  const wheelSized = size > 1.2 * best.radius && size < 2.6 * best.radius && b.hi[0] - b.lo[0] < 2 * best.width;
  return near && (named || wheelSized) ? best : null;
}

/** A count of triangles as said: 12, 1.2 k, 150 k. */
export const triCount = (n: number) => (n < 1000 ? `${n}` : `${n < 9950 ? (n / 1000).toFixed(1) : Math.round(n / 1000)} k`);

/** Where a model sits sideways, from its right and left ends (mm, + = the car's left). */
export function sidewaysText(right: number, left: number): string {
  if (Math.abs(left + right) <= 10) return 'centred on the car';
  const at = (v: number) => `${Math.abs(Math.round(v))} mm ${v >= 0 ? 'left' : 'right'}`;
  return `off centre: from ${at(left)} of the car\u2019s centreline to ${at(right)} of it`;
}

export interface PlacedOwn { shape: CarShape; floorY: number; notes: string[]; tris: number; ownWheels: boolean }

/**
 * The model as the CFD's shape: its parts in the car's frame, the largest first (the car's own numbers), its wheels
 * named wheel_<corner> and spinning (several parts of one wheel, a tire and a rim, as one); or the app's wheels.
 */
export function placeOwn(s: DesignState, m: OwnModel, wheels: CarWheel[], appWheels: Surface[], seenUp: 'Z' | 'Y' | null = null): PlacedOwn {
  const f = toCarFrame(s, m, seenUp);
  // (A mirror turns the triangles inside out: put back.)
  const flip = (() => { const a = f([0, 0, 0]), x = f([1, 0, 0]), y = f([0, 1, 0]), z = f([0, 0, 1]); const u = x.map((v, i) => v - a[i]!), v = y.map((q, i) => q - a[i]!), w = z.map((q, i) => q - a[i]!); return u[0]! * (v[1]! * w[2]! - v[2]! * w[1]!) - u[1]! * (v[0]! * w[2]! - v[2]! * w[0]!) + u[2]! * (v[0]! * w[1]! - v[1]! * w[0]!) < 0; })();
  const placed = m.parts.map((p) => ({ name: p.name, tris: p.tris.map((t) => (flip ? [f(t[0]), f(t[2]), f(t[1])] : [f(t[0]), f(t[1]), f(t[2])]) as Tri) }));
  const notes = [...m.notes];
  const byWheel = new Map<string, Surface>();
  const body: Surface[] = [];
  for (const p of placed) {
    const w = wheelOfPart(p, wheels);
    if (!w) { body.push(p); continue; }
    if (m.wheels === 'app') continue;
    const name = `wheel_${w.id}`;
    const had = byWheel.get(name);
    if (had) had.tris.push(...p.tris); else byWheel.set(name, { name, tris: [...p.tris] });
  }
  if (!body.length) throw new Error('The model has no part that isn\u2019t a wheel: no body to put in the tunnel.');
  const size = (p: Surface) => { const b = bounds([p]); return (b.hi[0] - b.lo[0]) * (b.hi[1] - b.lo[1]) * (b.hi[2] - b.lo[2]); };
  body.sort((a, b) => size(b) - size(a));
  // (Names as OpenFOAM's patches: unique.)
  const seen = new Set<string>();
  for (const p of body) { let n = p.name || 'part', k = 2; while (seen.has(n.toLowerCase())) n = `${p.name}_${k++}`; seen.add(n.toLowerCase()); p.name = n; }
  const spins: WheelSpin[] = [];
  let wheelParts: Surface[] = [];
  if (m.wheels === 'app' || byWheel.size === 0) {
    wheelParts = appWheels;
    if (m.wheels === 'model') notes.push('No wheels found in the model (parts named wheel, tire or rim, or of a wheel\u2019s size at a wheel): the app\u2019s wheels are used.');
  } else {
    wheelParts = [...byWheel.values()];
    const missing = wheels.filter((w) => !byWheel.has(`wheel_${w.id}`));
    if (missing.length) notes.push(`No wheel in the model at ${missing.map((w) => w.id).join(', ')}: that corner has none in the tunnel.`);
  }
  for (const p of wheelParts) {
    const w = wheels.find((x) => `wheel_${x.id}` === p.name);
    if (w) spins.push({ name: p.name, center: w.center, axis: [1, 0, 0], radius: w.radius });
  }
  const open = [...body, ...(m.wheels === 'model' ? wheelParts : [])].filter((p) => !closedCheck(p, 1e-3).closed).map((p) => p.name);
  if (open.length) notes.push(`Not closed (holes or loose edges): ${open.join(', ')}. The mesher may leak through a hole bigger than its cells near the car; close it in the CAD if a run fails.`);
  const floorY = Math.min(...body.flatMap((p) => p.tris.flatMap((t) => t.map((q) => q[1]))));
  const tris = [...body, ...wheelParts].reduce((n, p) => n + p.tris.length, 0);
  if (tris > 400_000) notes.push(`${Math.round(tris / 1000)} k triangles: each case carries the whole model, so a lighter one (100–300 k) sends and meshes faster.`);
  return { shape: { parts: [...body, ...wheelParts], wheels: spins }, floorY, notes, tris, ownWheels: wheelParts !== appWheels };
}
