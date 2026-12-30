/**
 * Round 38, step 5: the user's own node groups (the user: "Certain nodes like the corners are compressed node groups. It
 * would be nice for the user to make their own compressed node groups and to expand them in the overall node tree").
 *
 * A group only changes how the graph is drawn: its nodes shown as one, with the sockets that reach outside it (and those
 * that can still be wired), or opened in place with a frame round them. What the wires do is the same either way.
 */
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { rootOf, type DesignState } from '../store';
import { nodeHeight, nodeWidth, type GraphEdge, type GraphNode, type NodeGraph, type NodeLevel, type NodeRow } from './graph';

export interface NodeGroupSpec { id: string; level: NodeLevel; name: string; nodes: string[]; open?: boolean }
export const isGroupId = (id: string) => /^grp-\d{1,4}$/.test(id);
export const newGroupId = (list: NodeGroupSpec[] | undefined) => { const t = new Set((list ?? []).map((g) => g.id)); for (let i = 1; ; i++) if (!t.has(`grp-${i}`)) return `grp-${i}`; };
export const groupsAt = (d: Pick<DesignState, 'nodeGroups' | 'links'>, level: NodeLevel) =>
  (d.nodeGroups ?? []).filter((g) => (level === 'car' ? g.level === 'car' : g.level !== 'car' && rootOf(g.level, d.links) === rootOf(level, d.links)));

/** A frame round an open group's nodes. */
export interface GroupFrame { id: string; name: string; x: number; y: number; w: number; h: number; nodes: string[]; /** An expanded corner's (`cornerExpand.ts`). */ corner?: CornerId; /** What its color is kept under. */ nameKey?: string }
const PAD = 22, HEAD = 34;

/** A row of a closed group is one of its nodes' (`node|row`): the socket a wire drawn there really goes to. */
export const groupRow = (node: string, row: string) => `${node}|${row}`;
export const realSocket = (s: { node: string; row: string }): { node: string; row: string } => {
  const i = isGroupId(s.node) ? s.row.indexOf('|') : -1;
  return i < 0 ? s : { node: s.row.slice(0, i), row: s.row.slice(i + 1) };
};

export const boxOf = (mine: GraphNode[]) => {
  const x0 = Math.min(...mine.map((n) => n.x)), y0 = Math.min(...mine.map((n) => n.y));
  const x1 = Math.max(...mine.map((n) => n.x + nodeWidth(n))), y1 = Math.max(...mine.map((n) => n.y + nodeHeight(n)));
  return { x: x0 - PAD, y: y0 - PAD - HEAD, w: x1 - x0 + 2 * PAD, h: y1 - y0 + 2 * PAD + HEAD + 12 };
};
const inBox = (n: GraphNode, b: { x: number; y: number; w: number; h: number }) => n.x < b.x + b.w && n.x + nodeWidth(n) > b.x && n.y < b.y + b.h && n.y + nodeHeight(n) > b.y;
/** Nodes side by side in the columns they were in, each column from the top. */
function packed(mine: GraphNode[], x: number, y: number): Map<string, [number, number]> {
  const out = new Map<string, [number, number]>();
  const cols: GraphNode[][] = [];
  for (const n of [...mine].sort((a, b) => a.x - b.x || a.y - b.y)) { const c = cols.at(-1); if (c && n.x < c[0]!.x + 120) c.push(n); else cols.push([n]); }
  for (const c of cols) {
    let at = y;
    for (const n of c.sort((a, b) => a.y - b.y)) { out.set(n.id, [x, at]); at += nodeHeight(n) + 34; }
    x += Math.max(...c.map(nodeWidth)) + 90;
  }
  return out;
}

/** The graph (its nodes placed) with the closed groups as one node each, and the frames of the open ones. */
export function withGroups(g: NodeGraph, d: Pick<DesignState, 'nodeGroups' | 'links' | 'nodeLayout'>, level: NodeLevel): NodeGraph & { frames: GroupFrame[] } {
  const list = groupsAt(d, level);
  const frames: GroupFrame[] = [];
  let { nodes, edges } = g;
  const root = level === 'car' ? 'car' : rootOf(level, d.links);
  for (const s of list) {
    let mine = nodes.filter((n) => s.nodes.includes(n.id));
    if (!mine.length) continue;
    const x0 = Math.min(...mine.map((n) => n.x)), y0 = Math.min(...mine.map((n) => n.y));
    if (s.open) {
      // (A frame holds only its own: with others among them, its nodes stand together under the rest — those the user has
      // put somewhere stay there.)
      const own = new Set(mine.map((n) => n.id));
      const put0 = (n: GraphNode) => !!d.nodeLayout?.[`${root}/${n.id}`];
      const tight = () => { const b = boxOf(mine); return { x: b.x + PAD, y: b.y + PAD + HEAD, w: b.w - 2 * PAD, h: b.h - 2 * PAD - HEAD - 12 }; };
      const among = nodes.some((n) => !own.has(n.id) && inBox(n, tight()));
      // (Only its border on a neighbour: they stay where they were, the group's down for its bar, those under it for its
      // lower edge.)
      if (!among) {
        const b = tight(), box = boxOf(mine);
        const cols = nodes.filter((n) => n.x < box.x + box.w && n.x + nodeWidth(n) > box.x);
        const above = Math.max(-Infinity, ...cols.filter((n) => !own.has(n.id) && n.y < b.y).map((n) => n.y + nodeHeight(n)));
        const top = Math.max(0, above + 14 - box.y);
        const below = Math.min(Infinity, ...cols.filter((n) => !own.has(n.id) && n.y > b.y).map((n) => n.y));
        const foot = Math.max(top, box.y + box.h + top + 14 - below);
        const move = new Map(cols.filter((n) => !put0(n) && n.y >= b.y).map((n) => [n.id, own.has(n.id) ? top : foot]));
        nodes = nodes.map((n) => { const dy = move.get(n.id); return dy && Number.isFinite(dy) ? { ...n, y: n.y + dy } : n; });
        mine = nodes.filter((n) => own.has(n.id));
      }
      const others = nodes.filter((n) => !own.has(n.id));
      if (among) {
        const at = packed(mine, x0, Math.max(...others.map((n) => n.y + nodeHeight(n))) + 2 * PAD + HEAD + 60);
        const put = new Map(mine.map((n) => [n.id, d.nodeLayout?.[`${root}/${n.id}`] ? n : { ...n, x: at.get(n.id)![0], y: at.get(n.id)![1] }]));
        nodes = nodes.map((n) => put.get(n.id) ?? n);
        mine = [...put.values()];
      }
      frames.push({ id: s.id, name: s.name, ...boxOf(mine), nodes: mine.map((n) => n.id), nameKey: `${root}/${s.id}` });
      continue;
    }
    const ids = new Set(mine.map((n) => n.id));
    const used = new Set<string>();
    const moved: GraphEdge[] = [];
    for (const e of edges) {
      const a = ids.has(e.from), b = ids.has(e.to);
      if (a && b) continue;
      if (a) { used.add(`${e.from}|${e.fromRow}|out`); moved.push({ ...e, from: s.id, fromRow: groupRow(e.from, e.fromRow) }); }
      else if (b) { used.add(`${e.to}|${e.toRow}|in`); moved.push({ ...e, to: s.id, toRow: groupRow(e.to, e.toRow) }); }
      else moved.push(e);
    }
    // (Wired only inside it: not a socket of the group.)
    const inside = new Set(edges.filter((e) => ids.has(e.from) && ids.has(e.to)).flatMap((e) => [`${e.from}|${e.fromRow}|out`, `${e.to}|${e.toRow}|in`]));
    const many = mine.length > 1;
    const rows: NodeRow[] = mine.flatMap((n) => n.rows.flatMap((r): NodeRow[] => {
      const show = (side: 'in' | 'out') => used.has(`${n.id}|${r.id}|${side}`) || (!!r.wire && !inside.has(`${n.id}|${r.id}|${side}`));
      const i = r.in && show('in') ? r.in : undefined, o = r.out && show('out') ? r.out : undefined;
      return i || o ? [{ id: groupRow(n.id, r.id), label: many ? `${n.title}: ${r.label}` : r.label, ...(i ? { in: i } : {}), ...(o ? { out: o } : {}), ...(r.wire ? { wire: true } : {}), ...(r.hint ? { hint: r.hint } : {}) }] : [];
    }));
    const at = d.nodeLayout?.[`${root}/${s.id}`];
    const group: GraphNode = {
      id: s.id, tone: 'userGroup', title: s.name, defaultTitle: 'Group', subtitle: `${mine.length} nodes: ${mine.slice(0, 3).map((n) => n.title).join(', ')}${mine.length > 3 ? '…' : ''}`,
      x: at?.[0] ?? x0, y: at?.[1] ?? y0, rows, nameKey: `${root}/${s.id}`, userGroup: true, off: mine.every((n) => n.off),
    };
    nodes = [...nodes.filter((n) => !ids.has(n.id)), group];
    edges = moved;
  }
  return { nodes, edges, frames };
}

/** The groups with one more, of these nodes (a node is in one group; a group picked too gives its nodes). */
export function grouped(list: NodeGroupSpec[] | undefined, level: NodeLevel, ids: string[], name = 'Group'): { list: NodeGroupSpec[]; id: string } | null {
  const all = list ?? [];
  const nodes = [...new Set(ids.flatMap((id) => (isGroupId(id) ? all.find((g) => g.id === id)?.nodes ?? [] : [id])))];
  if (nodes.length < 2) return null;
  const id = newGroupId(all);
  const rest = all.map((g) => (g.level === level ? { ...g, nodes: g.nodes.filter((n) => !nodes.includes(n)) } : g)).filter((g) => g.nodes.length > 0);
  return { list: [...rest, { id, level, name, nodes }], id };
}

/** Read from a file. */
export function readGroups(raw: unknown, warnings: string[]): NodeGroupSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const out: NodeGroupSpec[] = [];
  for (const x of raw) {
    const o = x as Record<string, unknown>;
    const nodes = Array.isArray(o?.nodes) ? [...new Set(o.nodes.filter((n): n is string => typeof n === 'string' && /^[\w-]{1,40}$/.test(n)))].slice(0, 200) : [];
    if (!o || typeof o.id !== 'string' || !isGroupId(o.id) || out.some((g) => g.id === o.id) || !nodes.length || !(o.level === 'car' || CORNER_IDS.includes(o.level as CornerId))) { warnings.push('nodeGroups: a node group that isn’t one, ignored'); continue; }
    const free = nodes.filter((n) => !out.some((g) => g.level === o.level && g.nodes.includes(n)));
    if (free.length) out.push({ id: o.id, level: o.level as NodeLevel, name: typeof o.name === 'string' && o.name.trim() ? o.name.trim().slice(0, 60) : 'Group', nodes: free, ...(o.open === true ? { open: true } : {}) });
  }
  return out.length ? out : undefined;
}
