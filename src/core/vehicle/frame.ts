/**
 * The frame's bottom and the ground (round 9, K1).
 *
 * The frame bottom of an axle is its lowest frame (chassis-side) mount — an arm's pivot, a spring / strut top,
 * a rocker pivot, a leaf hanger, a Panhard rod's frame end — less an optional offset (a skid plate, a frame rail
 * below the mounts). The static ride height is the frame bottom's height above the ground at rest, per axle.
 * Between the axles the frame is taken as a straight rail from the front bottom point to the rear one, on both
 * sides (the mounts' lateral position), so riding over a crest high-centres it.
 *
 * Ground clearance (shown at rest) is the lowest of the frame bottom and the suspension's low parts (the points
 * that aren't frame mounts: ball joints, the axle, link ends…); the test check (*Frame hits the ground*) judges
 * the frame only — the parts reaching the ground first means they're at their limit too, which is secondary.
 */
import { vec3, type Vec3 } from '../math/vec3';
import type { DoubleWishboneGeometry } from '../suspension/doubleWishbone';
import { isBeam } from '../suspension/doubleWishbone';
import { CORNER_IDS, placement, poseFns, type ChassisPose, type CornerId } from './vehicle';

export interface NamedPoint { name: string; p: Vec3 }

/** The frame (chassis-side) mounts of a corner's geometry, in its own corner frame. */
export function frameMounts(g: DoubleWishboneGeometry): NamedPoint[] {
  const k = g.kind ?? 'doubleWishbone';
  const out: NamedPoint[] = [];
  const add = (name: string, p: Vec3 | undefined) => { if (p && Number.isFinite(p.y)) out.push({ name, p }); };
  const damper = () => add(k === 'macpherson' ? 'strut top mount' : 'spring / damper top mount', g.damper?.chassis);
  const rocker = () => { if (g.rocker) { add('rocker pivot', g.rocker.pivot1); add('rocker pivot', g.rocker.pivot2); } };
  switch (k) {
    case 'doubleWishbone':
    case 'multilink':
      add('upper arm pivot', g.uca.fwd); add('upper arm pivot', g.uca.aft);
      add('lower arm pivot', g.lca.fwd); add('lower arm pivot', g.lca.aft);
      damper(); rocker();
      break;
    case 'macpherson':
    case 'singleArm':
      add(k === 'singleArm' ? 'arm pivot' : 'lower arm pivot', g.lca.fwd); add(k === 'singleArm' ? 'arm pivot' : 'lower arm pivot', g.lca.aft);
      damper(); rocker();
      break;
    case 'twistBeam':
      add('trailing arm pivot', g.lca.fwd); damper();
      break;
    case 'beamLeaf':
      add('leaf spring hanger', g.lca.fwd); add('leaf spring hanger', g.lca.aft);
      break;
    case 'beam4':
    case 'beam3':
    case 'beamWatts':
      add('lower link frame mount', g.lca.fwd); add('upper link frame mount', g.uca.fwd);
      damper(); add('Panhard rod frame mount', g.panhard?.chassis);
      break;
    case 'rigid':
      add('kingpin mount', g.uca.out); add('kingpin mount', g.lca.out);
      break;
    case 'custom':
      damper();
      for (const j of g.custom?.joints ?? []) {
        if (j.kind === 'rod') {
          if (j.a === 'chassis') add(`${j.name} (frame end)`, j.p);
          if (j.b === 'chassis') add(`${j.name} (frame end)`, j.q);
        } else if (j.a === 'chassis' || j.b === 'chassis') {
          add(j.name, j.p); if (j.q) add(j.name, j.q);
        }
      }
      break;
  }
  return out;
}

/** The suspension's other (moving) points of a corner's geometry, corner frame: the "low parts". */
export function movingParts(g: DoubleWishboneGeometry): NamedPoint[] {
  const k = g.kind ?? 'doubleWishbone';
  const out: NamedPoint[] = [];
  const add = (name: string, p: Vec3 | undefined) => { if (p && Number.isFinite(p.y)) out.push({ name, p }); };
  const beam = isBeam(k);
  if (k === 'doubleWishbone' || k === 'multilink') add('upper ball joint', g.uca.out);
  if (k !== 'rigid' && k !== 'custom') add(beam ? 'lower link (axle end)' : k === 'twistBeam' ? 'trailing arm (hub end)' : k === 'singleArm' ? 'arm (knuckle end)' : 'lower ball joint', g.lca.out);
  if (k === 'multilink') { add('upper link (upright end)', g.uca.out2); add('lower link (upright end)', g.lca.out2); }
  if (beam && k !== 'beamLeaf') add('upper link (axle end)', g.uca.out);
  if (!beam && k !== 'twistBeam') add('tie rod end', g.tieRod.outer);
  if (g.damper && k !== 'macpherson') add('spring / damper lower mount', g.damper.armPoint);
  add('Panhard rod (axle end)', g.panhard?.axle);
  if (g.rocker) add('pushrod lower end', g.rocker.pushrodLower);
  return out;
}

/** One axle's frame bottom point, vehicle frame (mm; x = the mount's distance from the center line). */
export interface FrameBottomPoint { x: number; y: number; z: number; name: string }
export interface FrameRail { front: FrameBottomPoint; rear: FrameBottomPoint; offset: number }

/** Lowest of a set of named points over the axle's corners, in the vehicle frame. */
function lowestOf(ids: CornerId[], roots: Record<CornerId, CornerId>, geoms: Partial<Record<CornerId, DoubleWishboneGeometry>>, wheelbase: number, pick: (g: DoubleWishboneGeometry) => NamedPoint[]): FrameBottomPoint | null {
  let best: FrameBottomPoint | null = null;
  for (const id of ids) {
    const g = geoms[roots[id]];
    if (!g) continue;
    const pl = placement(id, wheelbase);
    for (const m of pick(g)) {
      const v = pl.point(m.p);
      if (!best || v.y < best.y - 1e-9) best = { x: Math.abs(v.x), y: v.y, z: v.z, name: m.name };
    }
  }
  return best;
}

/**
 * The frame rail (round 9, K1): each axle's lowest frame mount less the offset (mm, + = the frame reaches
 * further down than the mounts). An axle with no frame mount found takes the other's height at its own axle.
 */
export function frameRail(p: { roots: Record<CornerId, CornerId>; wheelbase: number; frameOffset?: number }, geoms: Partial<Record<CornerId, DoubleWishboneGeometry>>): FrameRail | null {
  const off = Number.isFinite(p.frameOffset) ? p.frameOffset! : 0;
  const f = lowestOf(['FL', 'FR'], p.roots, geoms, p.wheelbase, frameMounts);
  const r = lowestOf(['RL', 'RR'], p.roots, geoms, p.wheelbase, frameMounts);
  if (!f && !r) return null;
  const front = f ?? { ...r!, z: 0 }, rear = r ?? { ...f!, z: -p.wheelbase };
  return { front: { ...front, y: front.y - off }, rear: { ...rear, y: rear.y - off }, offset: off };
}

/** The frame bottom's height in the chassis frame at an axle (mm): ride height = this above the ground. */
export const frameBottomY = (rail: FrameRail | null, axle: 'front' | 'rear') => (rail ? rail[axle].y : 0);

/** The lowest moving suspension part over all corners, vehicle frame (design position). */
export function lowestPart(p: { roots: Record<CornerId, CornerId>; wheelbase: number }, geoms: Partial<Record<CornerId, DoubleWishboneGeometry>>): (FrameBottomPoint & { corner: CornerId }) | null {
  let best: (FrameBottomPoint & { corner: CornerId }) | null = null;
  for (const id of CORNER_IDS) {
    const b = lowestOf([id], p.roots, geoms, p.wheelbase, movingParts);
    if (b && (!best || b.y < best.y)) best = { ...b, corner: id };
  }
  return best;
}

/**
 * The frame's least clearance to the ground (mm; < 0 = into it) at a chassis pose, with the ground's height
 * (world y, mm) at a point of the car's plan (x + left, z along the car, vehicle frame mm). The rail is
 * sampled every eighth of its length on both sides.
 */
export function frameClearance(rail: FrameRail, pose: ChassisPose, groundAt: (x: number, z: number) => number): { clearance: number; side: 'left' | 'right'; share: number; x: number; z: number } {
  const P = poseFns(pose);
  let best = { clearance: Infinity, side: 'left' as 'left' | 'right', share: 0, x: 0, z: 0 };
  for (let i = 0; i <= 8; i++) {
    const u = i / 8;
    const y = rail.front.y + (rail.rear.y - rail.front.y) * u;
    const z = rail.front.z + (rail.rear.z - rail.front.z) * u;
    const hx = rail.front.x + (rail.rear.x - rail.front.x) * u;
    for (const side of ['left', 'right'] as const) {
      const w = P.point(vec3(side === 'left' ? hx : -hx, y, z));
      const c = w.y - groundAt(w.x, w.z);
      if (c < best.clearance) best = { clearance: c, side, share: u, x: w.x, z: w.z };
    }
  }
  return best;
}

/** Where along the rail, in words ("at the front axle", "between the axles", …). */
export function railPlace(share: number): string {
  return share < 0.07 ? 'at the front axle' : share > 0.93 ? 'at the rear axle' : share < 0.35 ? 'behind the front axle' : share > 0.65 ? 'ahead of the rear axle' : 'between the axles';
}

/**
 * A flat-plane ground through the four wheels' ground offsets (mm, as the vehicle solve uses them): bilinear
 * between the axles (z 0 … −wheelbase) and the sides (x ± half track), held at the ends.
 */
export function groundPlane(groundY: number, offsets: Partial<Record<CornerId, number>> | undefined, wheelbase: number, halfTrack: number) {
  const o = (id: CornerId) => offsets?.[id] ?? 0;
  return (x: number, z: number) => {
    const u = wheelbase > 0 ? Math.min(1, Math.max(0, -z / wheelbase)) : 0;
    const v = halfTrack > 0 ? Math.min(1, Math.max(0, (x + halfTrack) / (2 * halfTrack))) : 0.5; // 0 = right, 1 = left
    const front = o('FR') + (o('FL') - o('FR')) * v, rear = o('RR') + (o('RL') - o('RR')) * v;
    return groundY + front + (rear - front) * u;
  };
}

