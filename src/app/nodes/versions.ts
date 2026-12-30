/**
 * Round 38, step 5: a node's versions — two or more sets of its values to switch between, for the nodes there is one of
 * (an arm, the coilover, a corner's whole design, the body, an axle's bar), where two nodes can't be wired into a Switch.
 *
 * The design always has the picked version's values; the others are kept as they were when they were last used. Editing the
 * node edits the version in use.
 *
 * Pure functions (no store); `edits.ts` applies them.
 */
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { componentDefs } from '../components';
import { resolvedCorner, rootOf, SCALAR_KEYS, type Axle, type ComponentId, type CornerDesign, type DesignState, type EditableGeometry, type PointKey } from '../store';
import type { GraphNode, NodeGraph, NodeLevel, NodeRow } from './graph';

export interface PartVersions {
  id: string;
  level: NodeLevel;
  /** The node (`design-FL` on the car: the design of the corners that share it). */
  node: string;
  names: string[];
  pick: number;
  /** Each version's values (the picked one's: as they were; the design has them now). */
  values: unknown[];
}
export const MOST_VERSIONS = 8;
export const isVersionId = (id: string) => /^ver-\d{1,4}$/.test(id);
export const newVersionId = (list: PartVersions[] | undefined) => { const t = new Set((list ?? []).map((s) => s.id)); for (let i = 1; ; i++) if (!t.has(`ver-${i}`)) return `ver-${i}`; };

type Obj = Record<string, unknown>;
const pick = (o: object, keys: readonly string[]): Obj => Object.fromEntries(keys.filter((k) => k in o).map((k) => [k, (o as Obj)[k]]));
const omit = (o: object, keys: readonly string[]): Obj => Object.fromEntries(Object.entries(o).filter(([k]) => !keys.includes(k)));

const DESIGN_KEYS: (keyof CornerDesign)[] = ['geom', 'spring', 'damper', 'bumpStop', 'bumpStopKind', 'damperMode', 'damperCurve', 'tireModel', 'tire', 'volumeChange', 'tireSizeText'];
const LAYOUT_KEYS: (keyof EditableGeometry)[] = ['springLayout', 'damperArm', 'pushrodOn'];
const CAR_ELSEWHERE = ['driveSplit'];

/** What a node's versions are of, or null (it has none: two of it can be wired into a Switch, or it has no values). */
export function versionKey(level: NodeLevel, node: string, d: DesignState): string | null {
  if (level === 'car') {
    const c = /^corner-(\w\w)$/.exec(node);
    if (c) return `design-${rootOf(c[1] as CornerId, d.links)}`;
    return ['body', 'tow', 'steering', 'mc', 'axle-front', 'axle-rear'].includes(node) ? node : null;
  }
  const kind = resolvedCorner(d, level).geom.kind ?? 'doubleWishbone';
  if (node === 'linkage') return resolvedCorner(d, level).geom.custom ? node : null;
  const part = /^part-(\w+)$/.exec(node)?.[1] as ComponentId | undefined;
  if (!part) return null;
  return part === 'spring' || part === 'wheel' || (kind !== 'custom' && pointsOf(d, level, part).length) ? node : null;
}

/** The points a part has. */
function pointsOf(d: DesignState, level: CornerId, part: ComponentId): PointKey[] {
  const g = resolvedCorner(d, level).geom;
  return componentDefs(g.damperArm, g.kind ?? 'doubleWishbone', g.springLayout ?? 'coilover', g.pushrodOn ?? 'lca', g.steerMechanism ?? 'rack', !!g.steeredAxle, g.second)[part]?.points ?? [];
}

/** A node's values now. */
export function valuesOf(d: DesignState, level: NodeLevel, node: string): unknown {
  if (level === 'car') {
    const c = /^design-(\w\w)$/.exec(node);
    if (c) return pick(resolvedCorner(d, c[1] as CornerId), DESIGN_KEYS);
    const axle = /^axle-(front|rear)$/.exec(node);
    if (axle) return { ...d.shared[axle[1] as Axle] };
    if (node === 'body') return omit(d.vehicle, CAR_ELSEWHERE);
    if (node === 'tow') return { ...d.tow };
    if (node === 'steering') return omit(d.steer, ['assistPower']);
    // (Two master cylinders or one is the wiring's.)
    return omit(d.brakes, ['dualMc']);
  }
  const c = resolvedCorner(d, level);
  if (node === 'linkage') return { custom: c.geom.custom };
  const part = node.slice(5) as ComponentId;
  const points = pick(c.geom.points, pointsOf(d, level, part));
  if (part === 'spring') return { points, layout: pick(c.geom, LAYOUT_KEYS as string[]), design: pick(c, ['spring', 'damper', 'bumpStop', 'bumpStopKind', 'damperMode', 'damperCurve']) };
  if (part === 'second') return { points, second: c.geom.second };
  if (part === 'wheel') return { points, scalars: pick(c.geom.scalars, SCALAR_KEYS), dual: c.geom.dual ?? null, design: pick(c, ['tireModel', 'tire', 'volumeChange', 'tireSizeText']) };
  return { points };
}

/** The design with a node's values put in (inside a corner, or for a corner's design: that corner is the active one). */
export function withValues(d: DesignState, level: NodeLevel, node: string, values: unknown): Partial<DesignState> {
  const v = values as Obj;
  if (level === 'car') {
    // (A design without its bump stop's kind or dyno curves: put back to none.)
    if (node.startsWith('design-')) return { bumpStopKind: undefined, damperCurve: undefined, ...v, presetId: 'custom' } as Partial<DesignState>;
    const axle = /^axle-(front|rear)$/.exec(node);
    if (axle) return { shared: { ...d.shared, [axle[1]!]: v } as unknown as DesignState['shared'] };
    if (node === 'body') return { vehicle: { ...d.vehicle, ...v } as DesignState['vehicle'] };
    if (node === 'tow') return { tow: v as unknown as DesignState['tow'] };
    if (node === 'steering') return { steer: { ...d.steer, ...v } as DesignState['steer'] };
    return { brakes: { ...d.brakes, ...v } as DesignState['brakes'] };
  }
  if (node === 'linkage') return { geom: { ...d.geom, custom: v.custom as EditableGeometry['custom'] }, presetId: 'custom' };
  const geom: EditableGeometry = {
    ...d.geom, points: { ...d.geom.points, ...(v.points as object) },
    ...(v.scalars ? { scalars: { ...d.geom.scalars, ...(v.scalars as object) } } : {}),
    ...(v.dual !== undefined ? { dual: (v.dual ?? undefined) as EditableGeometry['dual'] } : {}),
    ...(v.second ? { second: v.second as EditableGeometry['second'] } : {}),
    ...(v.layout ? { springLayout: undefined, pushrodOn: undefined, ...(v.layout as object) } : {}),
  };
  return { geom, presetId: 'custom', ...(node === 'part-spring' ? { bumpStopKind: undefined, damperCurve: undefined } : {}), ...((v.design ?? {}) as object) } as Partial<DesignState>;
}

export const versionsAt = (d: Pick<DesignState, 'versions' | 'links'>, level: NodeLevel) =>
  (d.versions ?? []).filter((s) => (level === 'car' ? s.level === 'car' : s.level !== 'car' && rootOf(s.level, d.links) === rootOf(level, d.links)));

/** The graph with its nodes' versions: a node each, wired into what it sets; and which nodes can have them. */
export function versionsGraph(g: NodeGraph, d: DesignState, level: NodeLevel): NodeGraph {
  const list = versionsAt(d, level);
  const keyOf = new Map(g.nodes.map((n) => [n.id, versionKey(level, n.id, d)]));
  const has = new Map(list.map((v) => [v.node, v]));
  const edges = [...g.edges];
  const nodes: GraphNode[] = g.nodes.map((n) => {
    const k = keyOf.get(n.id);
    if (!k) return n;
    const v = has.get(k);
    if (!v) return { ...n, versions: k };
    edges.push({ id: `${v.id}:out->${n.id}:version`, from: v.id, fromRow: 'out', to: n.id, toRow: 'version', kind: 'any' });
    return { ...n, rows: [{ id: 'version', label: 'Version', in: 'any', text: v.names[v.pick] ?? '' }, ...n.rows] };
  });
  for (const v of list) {
    const of = nodes.filter((n) => keyOf.get(n.id) === v.node);
    if (!of.length) continue;
    const design = v.node.startsWith('design-');
    nodes.push({
      id: v.id, tone: 'switch', title: `Versions: ${design ? of.map((n) => n.id.slice(7)).join(', ') : of[0]!.title.toLowerCase()}`, subtitle: design ? 'The corner’s whole design' : 'Its values: editing it edits the one in use',
      x: of[0]!.x - 300, y: of[0]!.y - 150, removable: true,
      rows: [
        ...v.names.map((name, i): NodeRow => ({
          id: `v${i}`, label: name, radio: { on: i === v.pick, to: { op: 'versionPick', id: v.id, input: i }, title: `Use ${name}` },
          acts: [
            { label: '✎', title: `Rename ${name}`, to: { op: 'versionName', id: v.id, input: i } },
            ...(i !== v.pick && v.names.length > 2 ? [{ label: '✕', title: `Remove ${name}`, to: { op: 'versionRemove' as const, id: v.id, input: i } }] : []),
          ],
        })),
        ...(v.names.length < MOST_VERSIONS ? [{ id: 'add', label: '', acts: [{ label: '+ Version', title: 'Another version, a copy of the one in use', to: { op: 'versionAdd' as const, id: v.id } }] } as NodeRow] : []),
        { id: 'out', label: `Uses ${v.names[v.pick] ?? ''}`, out: 'any' },
      ],
    });
  }
  return { nodes, edges };
}

/** The versions as they are once `to` is picked, and the design with its values. */
export function pickVersion(d: DesignState, v: PartVersions, to: number): Partial<DesignState> {
  if (to === v.pick || !(to in v.names)) return {};
  const values = [...v.values];
  values[v.pick] = valuesOf(d, v.level, v.node);
  return { ...withValues(d, v.level, v.node, fitTo(valuesOf(d, v.level, v.node), values[to])), versions: (d.versions ?? []).map((x) => (x.id === v.id ? { ...v, values, pick: to } : x)) };
}

/** Values kept in a file, made to fit what they are of now: anything not of its kind is as it is there now. */
export function fitTo(live: unknown, saved: unknown, depth = 0): unknown {
  if (depth > 12) return live;
  if (Array.isArray(live)) return Array.isArray(saved) && (saved.length === live.length || typeof live[0] === 'object') ? saved.slice(0, 500).map((x, i) => fitTo(live[i] ?? live[0], x, depth + 1)) : live;
  if (live && typeof live === 'object') {
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) return live;
    const L = live as Obj, S = saved as Obj;
    const out: Obj = {};
    for (const k of new Set([...Object.keys(L), ...Object.keys(S)])) {
      if (k === '__proto__') continue;
      if (!(k in S)) { if (typeof L[k] === 'object' && 'value' in ((L[k] ?? {}) as Obj)) out[k] = L[k]; continue; }
      out[k] = k in L && L[k] !== undefined ? fitTo(L[k], S[k], depth + 1) : S[k];
    }
    return out;
  }
  if (typeof live === 'number' && saved === null) return NaN;
  // (Nothing there now: any plain value is taken.)
  if (live === null || live === undefined) return saved;
  return typeof saved === typeof live && (typeof saved !== 'number' || Number.isFinite(saved) || Number.isNaN(live)) ? saved : live;
}

/** Read from a file (the design it's in read already). */
export function readVersions(raw: unknown, d: DesignState, warnings: string[]): PartVersions[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: PartVersions[] = [];
  for (const x of raw) {
    const o = x as Obj;
    const level = o?.level as NodeLevel;
    const ok = o && typeof o === 'object' && typeof o.id === 'string' && isVersionId(o.id) && typeof o.node === 'string' && Array.isArray(o.names) && Array.isArray(o.values) && o.names.length >= 2 && o.names.length === o.values.length && (level === 'car' || CORNER_IDS.includes(level as CornerId));
    const node = ok ? o.node as string : '';
    const known = ok && (level === 'car' ? /^(design-(FL|FR|RL|RR)|body|tow|steering|mc|axle-front|axle-rear)$/.test(node) : versionKey(level, node, d) !== null);
    if (!known || out.some((v) => v.id === o.id || (v.level === level && v.node === node))) { warnings.push('versions: a node’s versions that aren’t ones, ignored'); continue; }
    const live = valuesOf(d, level, node);
    const names = (o.names as unknown[]).slice(0, MOST_VERSIONS).map((n, i) => (typeof n === 'string' && n.trim() ? n.trim().slice(0, 40) : `Version ${'ABCDEFGH'[i]}`));
    const p = typeof o.pick === 'number' && Number.isInteger(o.pick) && o.pick >= 0 && o.pick < names.length ? o.pick : 0;
    out.push({ id: o.id as string, level, node, names, pick: p, values: (o.values as unknown[]).slice(0, MOST_VERSIONS).map((v) => fitTo(live, v)) });
  }
  return out.length ? out : undefined;
}
