/**
 * Round 25, Z5–Z6: the car as the CAD exports see it — every corner's points in whole-car coordinates (the CAD frame
 * of *Measured from → My CAD*: its axes and origin), grouped into the parts they belong to (`componentDefs`), and the
 * links between them (the lines a sketch or a rig is built from). The Fusion script (fusionExport.ts) and the Blender
 * script (blenderExport.ts) both start here.
 */
import { CORNER_IDS, isFront, isLeft, type CornerId } from '../core/vehicle/vehicle';
import { isBeam, type SuspensionKind } from '../core/suspension/doubleWishbone';
import {
  mergedCorners, rootOf, activePointKeys, layoutOf, forCorner, POINT_NAMES, SCALAR_KEYS, SCALAR_META, SPRING_META,
  type DesignState, type EditableGeometry, type PointKey,
} from './store';
import { componentDefs, pointLabel } from './components';
import { columns, defaultMeasureFrame, toShown, type CadFrame, type MeasureFrame } from './measureFrame';

export interface CadPoint { name: string; corner: CornerId; key: PointKey; label: string; p: [number, number, number]; parts: string[] }
export interface CadLine { a: string; b: string; part: string }
export interface CadPart { name: string; corner: CornerId | null; label: string; points: string[] }
export interface CadModel { points: CadPoint[]; lines: CadLine[]; parts: CadPart[]; frame: CadFrame }

/** The CAD frame the exports use (Measured from's *My CAD*, whatever the points page shows). */
export const cadFrameOf = (s: DesignState): CadFrame => (s.measureFrame ?? defaultMeasureFrame()).cad;
const asCad = (cad: CadFrame): MeasureFrame => ({ ...defaultMeasureFrame(), mode: 'cad', cad });

/** A corner's links: [from, to, part id] (a part's lines; the upright drawn as a star from the hub). */
export function cornerLinks(g: EditableGeometry): [PointKey, PointKey, string][] {
  const kind: SuspensionKind = g.kind ?? 'doubleWishbone';
  const keys = activePointKeys(kind, layoutOf(g), g.steerMechanism, g.steeredAxle);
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
  add('strPiv1', 'strPiv2', 'steer'); add('strPiv2', 'trInner', 'steer');
  add('pitEnd', 'idlEnd', 'steer'); add('idlPiv1', 'idlPiv2', 'steer'); add('idlPiv2', 'idlEnd', 'steer');
  // The upright / axle housing: its points to the hub.
  if (kind === 'doubleWishbone' || kind === 'rigid') add('ucaOut', 'lcaOut', 'upright');
  const hubbed: PointKey[] = beam
    ? ['lcaOut', 'ucaOut', 'dmpArm', 'phAxle', 'ucaOut2', 'lcaOut2']
    : kind === 'macpherson' ? ['lcaOut', 'dmpArm', 'trOuter']
      : kind === 'singleArm' || kind === 'twistBeam' ? ['lcaOut', 'ucaOut', 'trOuter', 'dmpArm']
        : ['ucaOut', 'lcaOut', 'ucaOut2', 'lcaOut2', 'trOuter', ...(g.damperArm === 'upright' ? ['dmpArm' as PointKey] : [])];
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
    const keys = activePointKeys(kind, layoutOf(g), g.steerMechanism, g.steeredAxle);
    const cols = columns(mf, c, wb);
    const defs = componentDefs(g.damperArm, kind, layoutOf(g), g.pushrodOn, g.steerMechanism, g.steeredAxle);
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
  const axes = model.frame.axes;
  const dirWord: Record<string, string> = { F: 'forward', B: 'back', L: 'left', R: 'right', U: 'up', D: 'down' };
  for (const p of model.points) {
    p.p.forEach((v, i) => out.push({ name: `${p.name}_${'XYZ'[i]}`, expr: mm(v), unit: 'mm', comment: `${p.corner} ${p.label}, ${'XYZ'[i]} (${dirWord[axes[i]!]})` }));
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
