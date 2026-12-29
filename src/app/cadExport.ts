/**
 * Round 25, Z5–Z6: the car as the CAD exports see it — every corner's points in whole-car coordinates (the CAD frame
 * of *Measured from → My CAD*: its axes and origin), grouped into the parts they belong to (`componentDefs`), and the
 * links between them (the lines a sketch or a rig is built from). The Fusion script (fusionExport.ts) and the Blender
 * script (blenderExport.ts) both start here.
 */
import { CORNER_IDS, isFront, isLeft, type CornerId } from '../core/vehicle/vehicle';
import { isBeam, DoubleWishbone, type SuspensionKind } from '../core/suspension/doubleWishbone';
import {
  mergedCorners, rootOf, toGeometry, activePointKeys, layoutOf, forCorner, POINT_NAMES, SCALAR_KEYS, SCALAR_META, SPRING_META,
  type DesignState, type EditableGeometry, type PointKey,
} from './store';
import { secondArm } from './second';
import { componentDefs, pointLabel } from './components';
import { columns, defaultMeasureFrame, toShown, DIR_LABELS, type CadFrame, type MeasureFrame } from './measureFrame';
import {
  defaultPlacementFor, baseFrame, postOf, applyPost, cadAxisDirs, upOf, refOrigin, splitPost, IDENTITY_POST,
  type Placement, type PlaceTarget, type Post, type PlaceRef, type RefInputs, type V3,
} from './placement';

export interface CadPoint { name: string; corner: CornerId; key: PointKey; label: string; p: [number, number, number]; parts: string[] }
export interface CadLine { a: string; b: string; part: string }
export interface CadPart { name: string; corner: CornerId | null; label: string; points: string[] }
export interface CadModel {
  points: CadPoint[]; lines: CadLine[]; parts: CadPart[]; frame: CadFrame;
  /** Round 27: the placement's rotation, mirror and move, applied to the points (absent: none). */
  post?: Post;
  /** Round 27, P7: Fusion's component's position (its rotation and the move, mm), the points being inside it. */
  place?: Post;
}

/** The CAD frame the exports use (Measured from's *My CAD*, whatever the points page shows). */
export const cadFrameOf = (s: DesignState): CadFrame => (s.measureFrame ?? defaultMeasureFrame()).cad;
const asCad = (cad: CadFrame): MeasureFrame => ({ ...defaultMeasureFrame(), mode: 'cad', cad });

/** The ground's height in the tool's frame (the lowest tire contact at the design position; 0 when none solves). */
export function groundOf(s: DesignState): number {
  const corners = mergedCorners(s);
  let ground = Infinity;
  for (const c of CORNER_IDS) {
    try {
      const st = new DoubleWishbone(toGeometry(corners[rootOf(c, s.links)].geom)).design();
      ground = Math.min(ground, st.points.contact.y);
    } catch { /* (a corner that doesn't solve: its tire left out of the ground) */ }
  }
  return Number.isFinite(ground) ? ground : 0;
}

/** The app's own car frame (x left, y up from the frame bottom, z forward of the front axle): points as the car has them. */
export const CAR_FRAME: CadFrame = { axes: ['L', 'U', 'F'], origin: [0, 0, 0] };

/** Round 27, P6: each hardpoint in the car frame (for choosing a reference). */
export const carPoints = (s: DesignState): CadPoint[] => cadModel(s, CAR_FRAME).points;

/** Round 27, P6: what a reference is measured from (refOrigin's inputs). */
export function refInputs(s: DesignState, ref: PlaceRef, pts: CadPoint[] | null = null): RefInputs {
  const ground = groundOf(s);
  const all = pts ?? carPoints(s);
  const hubY = (a: CornerId, b: CornerId) => {
    const ys = all.filter((q) => (q.corner === a || q.corner === b) && q.key === 'wheelCenter').map((q) => q.p[1]);
    return ys.length ? ys.reduce((x, y) => x + y, 0) / ys.length : ground;
  };
  const v = s.vehicle;
  const pt = ref.at === 'point' ? all.find((q) => q.name === ref.point)?.p ?? null : null;
  return { ground, wheelbase: v.wheelbase.value, cg: [v.cgX.value, ground + v.cgY.value, v.cgZ.value], axleY: { front: hubY('FL', 'FR'), rear: hubY('RL', 'RR') }, point: pt ? [...pt] as V3 : null };
}

/** Round 27, P6: the placement's reference in the car frame (the CAD's origin). */
export const refOf = (s: DesignState, p: Placement): V3 => refOrigin(p.ref, refInputs(s, p.ref));

/** Round 27, P6: the reference in words. */
export function refText(r: PlaceRef, hasPoint = true): string {
  const at = r.at === 'point' && !hasPoint ? 'middle' : r.at;
  const what = at === 'front' ? 'the front axle' : at === 'rear' ? 'the rear axle' : at === 'cg' ? 'the CG' : at === 'point' ? r.point : 'the middle of the wheelbase';
  const h = r.height === 'ground' ? 'on the ground' : r.height === 'frame' ? 'at the frame bottom' : at === 'point' ? 'at its height' : at === 'cg' ? 'at its height' : 'at the wheel centers';
  return `${what}${at === 'point' || at === 'cg' ? (r.center ? ', on the centerline' : '') : ''}, ${h}${r.at === 'point' && !hasPoint ? ` (${r.point || 'no point chosen'} isn't in the design)` : ''}`;
}

/** The project's placement for Fusion or Blender (Fusion's default: My CAD's frame when the points are entered in it). */
export function placementOf(s: DesignState, target: PlaceTarget): Placement {
  return s.placement?.[target] ?? defaultPlacementFor(target, s.measureFrame?.mode);
}

/** The car placed for Fusion or Blender: the points in the base frame, then rotated, mirrored and moved. */
export function placedModel(s: DesignState, target: PlaceTarget, seenUp: 'Z' | 'Y' | null = null): CadModel & { post: Post } {
  const p = placementOf(s, target);
  const base = baseFrame(p, refOf(s, p), cadFrameOf(s), seenUp);
  const post = postOf(p);
  const m = cadModel(s, base);
  return { ...m, points: m.points.map((q) => ({ ...q, p: applyPost(post, q.p) })), post };
}

/**
 * Round 27, P7: the car for Fusion's component *Suspension Calculator*: the points inside it (the base frame,
 * mirrored as the placement says), and the component's position (the turn and move). In Fusion the two together are
 * placedModel's points.
 */
export function fusionModel(s: DesignState, seenUp: 'Z' | 'Y' | null = null): CadModel & { post: Post; place: Post } {
  const p = placementOf(s, 'fusion');
  const base = baseFrame(p, refOf(s, p), cadFrameOf(s), seenUp);
  const { inner, place } = splitPost(postOf(p), p.mirror);
  const m = cadModel(s, base);
  return { ...m, points: m.points.map((q) => ({ ...q, p: applyPost(inner, q.p) })), post: inner, place };
}

/** The placement in words (for the scripts' notes). */
export function placementText(p: Placement, m: CadModel, seenUp: 'Z' | 'Y' | null = null): string {
  const up = upOf(p.frame, seenUp);
  const dirs = cadAxisDirs(m.frame.axes, m.post ?? IDENTITY_POST);
  const axes = dirs.map((d, i) => `${'XYZ'[i]} ${d ? DIR_LABELS[d] : '(turned)'}`).join(', ');
  const extra = [
    p.rotate.some((v) => v) ? `turned ${p.rotate.map((v, i) => `${v}° about ${'XYZ'[i]}`).filter((_, i) => p.rotate[i]).join(', then ')}` : '',
    p.mirror.some((v) => v) ? `mirrored in ${p.mirror.map((v, i) => (v ? 'XYZ'[i] : '')).join('')}` : '',
    p.move.some((v) => v) ? `moved ${p.move.map((v) => `${v}`).join(', ')} mm` : '',
  ].filter(Boolean).join('; ');
  return `${up ? `${up} up, the origin at ${refText(p.ref, p.ref.at !== 'point' || m.points.some((q) => q.name === p.ref.point))}` : 'My CAD\'s frame'} (${axes})${extra ? `; ${extra}` : ''}`;
}

/** A corner's links: [from, to, part id] (a part's lines; the upright drawn as a star from the hub). */
export function cornerLinks(g: EditableGeometry): [PointKey, PointKey, string][] {
  const kind: SuspensionKind = g.kind ?? 'doubleWishbone';
  const keys = activePointKeys(kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second);
  const has = (k: PointKey) => keys.includes(k);
  const multi = kind === 'multilink';
  const beam = isBeam(kind);
  const out: [PointKey, PointKey, string][] = [];
  const add = (a: PointKey, b: PointKey, part: string) => { if (has(a) && has(b) && a !== b) out.push([a, b, part]); };
  add('ucaFwd', 'ucaOut', 'uca'); add('ucaAft', multi ? 'ucaOut2' : 'ucaOut', 'uca');
  add('lcaFwd', 'lcaOut', 'lca'); add('lcaAft', multi ? 'lcaOut2' : 'lcaOut', 'lca');
  add('phChs', 'phAxle', 'locate');
  add('trInner', 'trOuter', 'tieRod');
  if (layoutOf(g) === 'rocker') {
    add('rkrPiv1', 'rkrPiv2', 'rocker'); add('prArm', 'prRkr', 'pushrod'); add('prRkr', 'dmpArm', 'rocker');
  }
  add('dmpChassis', 'dmpArm', 'spring');
  add('secChassis', 'secArm', 'second');
  add('strPiv1', 'strPiv2', 'steer'); add('strPiv2', 'trInner', 'steer');
  add('pitEnd', 'idlEnd', 'steer'); add('idlPiv1', 'idlPiv2', 'steer'); add('idlPiv2', 'idlEnd', 'steer');
  // The upright / axle housing: its points to the hub.
  if (kind === 'doubleWishbone' || kind === 'rigid') add('ucaOut', 'lcaOut', 'upright');
  const hubbed: PointKey[] = beam
    ? ['lcaOut', 'ucaOut', 'dmpArm', 'phAxle', 'ucaOut2', 'lcaOut2']
    : kind === 'macpherson' ? ['lcaOut', 'dmpArm', 'trOuter']
      : kind === 'singleArm' || kind === 'twistBeam' ? ['lcaOut', 'ucaOut', 'trOuter', 'dmpArm']
        : ['ucaOut', 'lcaOut', 'ucaOut2', 'lcaOut2', 'trOuter', ...(g.damperArm === 'upright' ? ['dmpArm' as PointKey] : [])];
  if (kind !== 'custom' && secondArm(g) === 'upright') hubbed.push('secArm');
  for (const k of hubbed) add(k, 'wheelCenter', 'upright');
  // (A twist beam's arm and beam; a leaf's eyes to the seat.)
  return out;
}

/** The whole car in the CAD frame. */
export function cadModel(s: DesignState, cad: CadFrame = cadFrameOf(s)): CadModel {
  const corners = mergedCorners(s);
  const wb = s.vehicle.wheelbase.value;
  const mf = asCad(cad);
  const points: CadPoint[] = [];
  const lines: CadLine[] = [];
  const parts: CadPart[] = [];
  for (const c of CORNER_IDS) {
    const g = corners[rootOf(c, s.links)].geom;
    const kind = g.kind ?? 'doubleWishbone';
    const keys = activePointKeys(kind, layoutOf(g), g.steerMechanism, g.steeredAxle, g.second);
    const cols = columns(mf, c, wb);
    const defs = componentDefs(g.damperArm, kind, layoutOf(g), g.pushrodOn, g.steerMechanism, g.steeredAxle, g.second);
    const n = (k: PointKey) => forCorner(c, POINT_NAMES[k]);
    const partName = (id: string) => `${c}_${id}`;
    for (const k of keys) {
      const p = toShown(cols, g.points[k].map((f) => f.value) as [number, number, number]);
      const inParts = Object.values(defs).filter((d) => !d.absent && d.points.includes(k)).map((d) => partName(d.id));
      points.push({ name: n(k), corner: c, key: k, label: pointLabel(k, kind, layoutOf(g)), p, parts: inParts });
    }
    for (const d of Object.values(defs)) {
      if (d.absent || d.id === 'chassis') continue;
      const pts = d.points.filter((k) => keys.includes(k)).map(n);
      if (pts.length) parts.push({ name: partName(d.id), corner: c, label: `${c} ${d.label}`, points: [...new Set(pts)] });
    }
    for (const [a, b, part] of cornerLinks(g)) lines.push({ a: n(a), b: n(b), part: partName(part) });
  }
  // A solid axle: one housing across both wheels.
  for (const axle of ['front', 'rear'] as const) {
    const [l, r] = axle === 'front' ? ['FL', 'FR'] as const : ['RL', 'RR'] as const;
    if (isBeam(corners[rootOf(l, s.links)].geom.kind)) lines.push({ a: forCorner(l, POINT_NAMES.wheelCenter), b: forCorner(r, POINT_NAMES.wheelCenter), part: `${axle}_axle` });
  }
  const chassis = points.filter((p) => p.parts.some((x) => x.endsWith('_chassis'))).map((p) => p.name);
  parts.unshift({ name: 'chassis', corner: null, label: 'Chassis / frame', points: chassis });
  return { points, lines, parts, frame: cad };
}

export interface FusionParam { name: string; expr: string; unit: string; comment: string }
const mm = (v: number) => `${Number(v.toFixed(3))} mm`;

/** The user parameters: every point's X, Y and Z (the CAD frame), and what to model the rest from. */
export function fusionParams(s: DesignState, model: CadModel, opts: { sizes: boolean; car: boolean; springs: boolean }): FusionParam[] {
  const out: FusionParam[] = [];
  const axes = cadAxisDirs(model.frame.axes, model.post ?? IDENTITY_POST);
  const dirWord: Record<string, string> = { F: 'forward', B: 'back', L: 'left', R: 'right', U: 'up', D: 'down' };
  for (const p of model.points) {
    p.p.forEach((v, i) => out.push({ name: `${p.name}_${'XYZ'[i]}`, expr: mm(v), unit: 'mm', comment: `${p.corner} ${p.label}, ${'XYZ'[i]}${axes[i] ? ` (${dirWord[axes[i]!]})` : ''}` }));
  }
  const corners = mergedCorners(s);
  if (opts.sizes) {
    for (const c of CORNER_IDS) {
      const g = corners[rootOf(c, s.links)].geom;
      for (const k of SCALAR_KEYS) {
        const f = g.scalars[k];
        if (!Number.isFinite(f.value)) continue;
        const angle = SCALAR_META[k].quantity === 'angle';
        out.push({ name: forCorner(c, SCALAR_META[k].name), expr: angle ? `${Number(f.value.toFixed(4))} deg` : mm(f.value), unit: angle ? 'deg' : 'mm', comment: `${c} ${SCALAR_META[k].label}` });
      }
    }
  }
  if (opts.car) {
    out.push({ name: 'Wheelbase', expr: mm(s.vehicle.wheelbase.value), unit: 'mm', comment: 'Wheelbase (front to rear wheel centers)' });
    for (const [axle, l] of [['Front', 'FL'], ['Rear', 'RL']] as const) {
      const g = corners[rootOf(l, s.links)].geom;
      out.push({ name: `${axle}_Track`, expr: mm(2 * Math.abs(g.points.wheelCenter[0].value)), unit: 'mm', comment: `${axle} track at the hub faces (twice the hub's X)` });
    }
    if (s.rideHeight.on) {
      out.push({ name: 'Ride_Height_Front', expr: mm(s.rideHeight.front.value), unit: 'mm', comment: 'Frame bottom above the ground at rest, front' });
      out.push({ name: 'Ride_Height_Rear', expr: mm(s.rideHeight.rear.value), unit: 'mm', comment: 'Frame bottom above the ground at rest, rear' });
    }
  }
  if (opts.springs) {
    for (const c of CORNER_IDS) {
      const d = corners[rootOf(c, s.links)];
      out.push({ name: forCorner(c, SPRING_META.springRate.name), expr: String(Number(d.spring.springRate.value.toFixed(3))), unit: '', comment: `${c} spring rate, N/mm (unitless here)` });
      out.push({ name: forCorner(c, SPRING_META.freeLength.name), expr: mm(d.spring.freeLength.value), unit: 'mm', comment: `${c} spring free length` });
    }
  }
  return out;
}

/** Which side a corner's names say (for the exports' notes). */
export const sideOf = (c: CornerId) => `${isFront(c) ? 'front' : 'rear'} ${isLeft(c) ? 'left' : 'right'}`;
