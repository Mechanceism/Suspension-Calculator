/**
 * A corner expanded in the car's nodes (2026-12-30; the user: "Certain nodes like the corners are compressed node groups.
 * It would be nice … to expand them in the overall node tree", then "What happened to the expanding nodes ability?").
 *
 * The corner's own node stays, with all the car's wires on it; its design's parts stand beside it in a frame, wired from
 * it (in place of *From the car*) and from the wheel to the road (in place of *To the car*). They are the same nodes as on
 * the corner's own page: a part's id has the corner before it (`FL~part-spring`), and a wire between two of them does
 * what it does there.
 */
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { rootOf, type DesignState } from '../store';
import { cornerNode, designGroups, designTypeName, layoutKey, nodeGraph, nodeHeight, nodeWidth, placed, wireFor, type GraphEdge, type GraphNode, type NodeGraph, type NodeLevel, type WireOp } from './graph';
import { mountOn } from './mounts';
import { boxOf, realSocket, withGroups, type GroupFrame } from './nodeGroups';

export type OpenCorners = Pick<DesignState, 'openCorners'>;
const inCorner = (corner: CornerId, id: string) => `${corner}~${id}`;
/** A node's corner when it's a part shown in the car's nodes, and its id on that corner's own page. */
export function splitNode(id: string): { corner: CornerId | null; id: string } {
  const m = /^(FL|FR|RL|RR)~(.+)$/.exec(id);
  return m ? { corner: m[1] as CornerId, id: m[2]! } : { corner: null, id };
}
export const plainId = (id: string) => splitNode(id).id;
export const frameId = (corner: CornerId) => inCorner(corner, 'frame');
/** Where an expanded corner stands once the user has moved it: its own node, and where its page's origin is. */
export const cardKey = (corner: CornerId) => `car/${inCorner(corner, 'card')}`;
export const originKey = (corner: CornerId) => `car/${inCorner(corner, 'origin')}`;

/** Read from a file. */
export const readOpenCorners = (raw: unknown): CornerId[] | undefined => {
  const l = Array.isArray(raw) ? CORNER_IDS.filter((c) => raw.includes(c)) : [];
  return l.length ? l : undefined;
};

export type CornerOrigins = Partial<Record<CornerId, [number, number]>>;
export type ShownGraph = NodeGraph & { frames: GroupFrame[]; origins: CornerOrigins };

const touches = (n: GraphNode, b: { x: number; y: number; w: number; h: number }) => n.x < b.x + b.w && n.x + nodeWidth(n) > b.x && n.y < b.y + b.h && n.y + nodeHeight(n) > b.y;

/** The car's graph (placed, with the user's groups) with its expanded corners opened out, the rest making room for them. */
export function withCorners(g: NodeGraph & { frames: GroupFrame[] }, d: DesignState): ShownGraph {
  let { nodes, edges } = g;
  const frames = [...g.frames];
  const origins: CornerOrigins = {};
  const layout = d.nodeLayout ?? {};
  const groups = designGroups(d);
  // (Nodes that don't make room: put there by the user, or of a corner expanded already.)
  const kept = (n: GraphNode) => !!layout[layoutKey('car', n.id)] || !!n.expanded || !!splitNode(n.id).corner;
  let widest = 0;
  const open = (d.openCorners ?? []).filter((c) => nodes.some((n) => n.id === cornerNode(c)))
    .sort((a, b) => nodes.find((n) => n.id === cornerNode(a))!.y - nodes.find((n) => n.id === cornerNode(b))!.y);
  for (const c of open) {
    const root = rootOf(c, d.links);
    const page = withGroups(placed(nodeGraph(d, root), root, d.nodeLayout), d, root);
    const from = page.nodes.find((n) => n.id === 'in')!, to = page.nodes.find((n) => n.id === 'out')!;
    const card0 = nodes.find((n) => n.id === cornerNode(c))!;
    const parts = page.nodes.filter((n) => n !== from && n !== to);
    // The corner's own node: what comes to it goes on to the parts; its contact patch is the wheel's now.
    const passes = new Map(from.rows.map((r) => [r.id, r]));
    const card: GraphNode = {
      ...card0, expanded: true,
      rows: [
        ...card0.rows.filter((r) => r.id !== 'contact').map((r) => { const p = passes.get(r.id); return p ? { ...r, out: p.out, outWire: !!p.wire, ...(p.hint ? { outHint: p.hint } : {}) } : r; }),
        ...to.rows.filter((r) => r.result && !card0.rows.some((x) => x.id === r.id)),
      ],
    };
    const cw = nodeWidth(card);
    // As on its own page, the corner's node where *From the car* is there: right edge to right edge, top to top. (What
    // stands under that one — a custom linkage's list — goes under the corner's node.)
    const under = Math.max(0, nodeHeight(card) - nodeHeight(from));
    const place = (n: GraphNode, o: [number, number]) => ({ x: n.x + o[0], y: n.y + o[1] + (!layout[layoutKey(root, n.id)] && n.x < from.x + nodeWidth(from) && n.y > from.y ? under : 0) });
    const originFor = (at: { x: number; y: number }): [number, number] => [at.x + cw - from.x - nodeWidth(from), at.y - from.y];
    const lay = (at: { x: number; y: number }, o = originFor(at)): GraphNode[] => [{ ...card, ...at }, ...parts.map((n) => ({
      ...n, id: inCorner(c, n.id), ...place(n, o), ...(n.pick ? { pick: { ...n.pick, corner: c } } : {}),
    }))];
    // Its top where the corner's was; what is under it moves down, what is right of the corners moves right, except the
    // nodes the user has put somewhere. No room even so (nodes put there): under everything.
    let at = { x: card0.x, y: card0.y };
    let box = boxOf(lay(at));
    at = { x: at.x + (card0.x - box.x), y: at.y + (card0.y - box.y) };
    box = boxOf(lay(at));
    const down = box.h - nodeHeight(card0), right = Math.max(widest, box.w - nodeWidth(card0)) - widest;
    widest += right;
    nodes = nodes.map((n) => {
      if (n.id === card0.id || kept(n)) return n;
      if (n.x >= card0.x + nodeWidth(card0)) return { ...n, x: n.x + right };
      return n.x + nodeWidth(n) > card0.x && n.y > card0.y ? { ...n, y: n.y + down } : n;
    });
    const others = nodes.filter((n) => n.id !== card0.id);
    if (others.some((n) => touches(n, box))) at = { x: at.x, y: at.y - box.y + Math.max(...others.map((n) => n.y + nodeHeight(n))) + 60 };
    const put = layout[cardKey(c)], putO = layout[originKey(c)];
    if (put) at = { x: put[0], y: put[1] };
    const origin = putO ?? originFor(at);
    origins[c] = [origin[0], origin[1]];
    const mine = lay(at, origins[c]);
    nodes = [...nodes.map((n) => (n.id === card0.id ? mine[0]! : n)), ...mine.slice(1)];
    const letter = 'ABCD'[groups.findIndex((x) => x.root === root)] ?? '?';
    frames.push({ id: frameId(c), corner: c, name: `${card.title} · Design ${letter} · ${designTypeName(d, root)}`, ...boxOf(mine), nodes: mine.map((n) => n.id) });
    for (const f of page.frames) frames.push({ ...f, id: inCorner(c, f.id), ...boxOf(mine.filter((n) => f.nodes.includes(plainId(n.id)))), nodes: f.nodes.map((n) => inCorner(c, n)) });
    const id = (n: string) => (n === 'in' ? cornerNode(c) : inCorner(c, n));
    const wheel = page.edges.find((e) => e.to === 'out');
    edges = [
      ...edges.map((e): GraphEdge => (wheel && e.from === card0.id && e.fromRow === 'contact' ? { ...e, from: id(wheel.from), fromRow: wheel.fromRow } : e)),
      ...page.edges.filter((e) => e.to !== 'out').map((e) => ({ ...e, id: inCorner(c, e.id), from: id(e.from), to: id(e.to) })),
    ];
  }
  return { nodes, edges, frames, origins };
}

type Socket = { node: string; row: string };
export interface Reached { level: NodeLevel; from: Socket; to: Socket }
/** Two sockets in the car's nodes: the level a wire between them is at, and its two ends there. */
export function reached(from0: Socket, to0: Socket, d?: DesignState): Reached | { refused: string } {
  const real = (s: Socket) => { const p = splitNode(s.node); return { corner: p.corner, ...realSocket({ node: p.id, row: s.row }) }; };
  const a = real(from0), b = real(to0);
  const from = { node: a.node, row: a.row }, to = { node: b.node, row: b.row };
  // From the corner's own node into its parts: as from *From the car* on its page.
  const passed = !a.corner && /^corner-/.test(a.node) && !['link', 'contact'].includes(a.row) ? a.node.slice(7) as CornerId : null;
  if (a.corner && a.corner === b.corner) return { level: a.corner, from, to };
  if (b.corner && passed === b.corner) return { level: b.corner, from: { node: 'in', row: a.row }, to };
  if (a.corner && b.corner) return { refused: 'These are parts of two corners: a corner’s parts are joined to each other, or through the car.' };
  if (passed) return { refused: 'This side of the corner’s node goes to its own parts.' };
  if (a.corner) return { refused: 'A corner’s part isn’t wired to the car itself: the corner’s own node is.' };
  if (b.corner) {
    // Straight from the car onto the part it reaches: the corner's own socket.
    const row = /^in-(\w+)$/.exec(b.row)?.[1];
    if (!row) return { refused: 'From the car, a wire goes to the corner’s own sockets.' };
    if ((row === 'bar' || row === 'brake') && d && `part-${mountOn(d, rootOf(b.corner, d.links), row)}` !== b.node) return { refused: `To move it onto this part, drag from the right side of the corner’s own ${row === 'bar' ? 'Axle bar' : 'Brake'} row.` };
    return { level: 'car', from, to: { node: cornerNode(b.corner), row } };
  }
  return { level: 'car', from, to };
}
/** What a wire drawn between two sockets of the car's nodes does. */
export function wireShown(from: Socket, to: Socket, d?: DesignState): WireOp | { refused: string; offer?: WireOp } {
  const r = reached(from, to, d);
  return 'refused' in r ? r : wireFor(r.from, r.to, d, r.level);
}
