/**
 * Round 38, step 5: the Switch node (the user: "a generic node to all node spaces called switch and case/If … if I have 2
 * steering nodes because I can't decide which I can have both connected through switch and can toggle between them easily
 * to change the output without having to change values or unconnect and reconnect 2 sets of nodes").
 *
 * Two or more like nodes are wired in and one is passed on. The design's own wires always are the ones in use: picking an
 * input makes the same wire the user would have drawn from it to each thing the Switch feeds, so everything that reads the
 * design (the panels, the solver, the optimizers) is unchanged. The Switch only remembers the other inputs. A thing it fed
 * that has since been wired from somewhere else is no longer the Switch's.
 *
 * By itself (`auto`): during a run the input follows a reading of the car (its speed, the steering…), for what can change
 * while driving. Outside runs the picked input counts.
 *
 * Versions (`PartVersions`): a node there is one of (an arm, the coilover, the body) with two or more sets of its values,
 * switched the same way.
 *
 * Pure functions (no store); `edits.ts` applies them.
 */
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { PER_WHEEL, SIGNAL_SOURCES, isSignalId, type SignalNodeSpec, type SignalSource } from '../signalNodes';
import { rootOf, type DesignState } from '../store';
import { plainGraph, wireFor, type GraphEdge, type GraphNode, type NodeGraph, type NodeLevel, type NodeRow, type SocketKind, type WireOp } from './graph';
import type { Refusal } from './mounts';
import { versionsGraph } from './versions';

/** A socket: `node:row`. */
export type Socket = string;
export interface SwitchAuto {
  /** What it goes by: a reading, or the signal node wired into it (`signal`). */
  source: SignalSource | 'signal';
  corner?: CornerId;
  signal?: string;
  /** Where each input after the first takes over (the reading at or above it), lowest first. */
  at: number[];
  /** How long a change takes, s. */
  blend: number;
}
export interface SwitchSpec {
  id: string;
  level: NodeLevel;
  /** What is wired into each input (null: nothing). */
  inputs: (Socket | null)[];
  /** The input passed on. */
  pick: number;
  /** What it feeds. */
  to: Socket[];
  auto?: SwitchAuto;
}

export const MOST_INPUTS = 6;
export const DEFAULT_BLEND = 0.2;
export const isSwitchId = (id: string) => /^sw-\d{1,4}$/.test(id);
export const newSwitchId = (list: SwitchSpec[] | undefined) => { const t = new Set((list ?? []).map((s) => s.id)); for (let i = 1; ; i++) if (!t.has(`sw-${i}`)) return `sw-${i}`; };
export const newSwitch = (id: string, level: NodeLevel): SwitchSpec => ({ id, level, inputs: [null, null], pick: 0, to: [] });
export const socket = (s: Socket) => { const i = s.indexOf(':'); return { node: s.slice(0, i), row: s.slice(i + 1) }; };
const key = (s: { node: string; row: string }): Socket => `${s.node}:${s.row}`;

export type SwitchOp =
  | { op: 'switchIn'; id: string; input: number; from: Socket | null }
  | { op: 'switchOut'; id: string; to: Socket; on: boolean }
  | { op: 'switchWhen'; id: string; from: string | null }
  // An Aero node on the body, or not (its On / Off).
  | { op: 'air'; node: string; on: boolean };

/** The switches at a level (inside a corner: its design's). */
export const switchesAt = (d: Pick<DesignState, 'switches' | 'links'>, level: NodeLevel) =>
  (d.switches ?? []).filter((s) => (level === 'car' ? s.level === 'car' : s.level !== 'car' && rootOf(s.level, d.links) === rootOf(level, d.links)));

/** What each kind of wire is, for the Switch's own words. */
const KIND_WORDS: Partial<Record<SocketKind, string>> = {
  steer: 'Steering', drive: 'Drive', brake: 'Brakes', grip: 'Tires', signal: 'Signals', air: 'Aero', mount: 'Mount', ball: 'Mount',
};
/** The kinds that can change while driving (the others: between runs). */
export const AUTO_KINDS: SocketKind[] = ['steer', 'brake', 'air'];

const rowOf = (g: NodeGraph, s: Socket): { node: GraphNode; row: NodeRow } | null => {
  const { node, row } = socket(s);
  const n = g.nodes.find((x) => x.id === node), r = n?.rows.find((x) => x.id === row);
  return n && r ? { node: n, row: r } : null;
};
/** What a switch carries (from what's wired to it; null: nothing yet). */
export function switchKind(g: NodeGraph, s: SwitchSpec): SocketKind | null {
  for (const i of s.inputs) { const k = i ? rowOf(g, i)?.row.out : undefined; if (k) return k; }
  for (const t of s.to) { const k = rowOf(g, t)?.row.in; if (k) return k; }
  return null;
}
/** Whether an edge of the plain graph is in use as a wire (an Aero that's Off stays drawn). */
const carries = (e: GraphEdge) => !(e.kind === 'air' && e.off);

/** What a switch really feeds: those of its list still wired from the picked input (it has none: from nothing). */
export function feeds(g: NodeGraph, s: SwitchSpec): Socket[] {
  const src = s.inputs[s.pick] ?? null;
  return s.to.filter((t) => {
    if (!rowOf(g, t)) return false;
    const into = g.edges.filter((e) => `${e.to}:${e.toRow}` === t && carries(e));
    return src ? into.some((e) => `${e.from}:${e.fromRow}` === src) : !into.length;
  });
}

/** A node's own name, or its usual one. */
const nameOf = (d: DesignState, level: NodeLevel, n: GraphNode) => {
  const root = level === 'car' ? 'car' : rootOf(level, d.links);
  return d.nodeNames?.[`${root}/${n.id}`] ?? n.title;
};
/** An input in words: its node, and which output when it has more than one. */
export function inputName(d: DesignState, level: NodeLevel, g: NodeGraph, s: Socket): string {
  const r = rowOf(g, s);
  if (!r) return 'no longer there';
  const outs = r.node.rows.filter((x) => x.out && x.wire);
  const same = g.nodes.filter((n) => nameOf(d, level, n) === nameOf(d, level, r.node));
  const which = same.length > 1 ? ` ${same.findIndex((n) => n.id === r.node.id) + 1}` : '';
  return `${nameOf(d, level, r.node)}${which}${outs.length > 1 ? `, ${r.row.label.replace(/:.*$/, '').toLowerCase()}` : ''}`;
}

/** The graph with this level's switches in it: what a switch feeds hangs from it, its inputs not picked faint. */
export function withSwitches(g: NodeGraph, d: DesignState, level: NodeLevel): NodeGraph {
  const list = switchesAt(d, level);
  let { nodes, edges } = versionsGraph(g, d, level);
  if (!list.length) return { nodes, edges };
  nodes = [...nodes];
  for (const [ix, s] of list.entries()) {
    const kind = switchKind(g, s);
    const k: SocketKind = kind ?? 'any';
    const on = feeds(g, s);
    const inputs = new Set(s.inputs.filter((x): x is Socket => !!x));
    // (Its inputs' own wires to what it feeds go through it.)
    edges = edges.filter((e) => !(inputs.has(`${e.from}:${e.fromRow}`) && on.includes(`${e.to}:${e.toRow}`)));
    const names = s.inputs.map((x) => (x ? inputName(d, level, g, x) : null));
    const auto = s.auto;
    const canAuto = !kind || AUTO_KINDS.includes(kind);
    const rows: NodeRow[] = s.inputs.map((x, i): NodeRow => ({
      id: `in${i}`, label: names[i] ?? `Input ${i + 1}: wire something here`, in: k, wire: true,
      radio: { on: i === s.pick, disabled: !x, to: { op: 'switchPick', id: s.id, input: i }, title: x ? `Use ${names[i]}` : 'Nothing is wired here yet' },
      hint: 'Wire like nodes in: one of them is passed on, the others stay connected',
    }));
    rows.push({ id: 'inputs', label: 'Inputs', text: String(s.inputs.length), acts: [
      ...(s.inputs.length > 2 && s.inputs[s.inputs.length - 1] === null ? [{ label: '−', title: 'One input fewer', to: { op: 'switchInputs' as const, id: s.id, by: -1 as const } }] : []),
      ...(s.inputs.length < MOST_INPUTS ? [{ label: '+', title: 'Another input', to: { op: 'switchInputs' as const, id: s.id, by: 1 as const } }] : []),
    ] });
    if (canAuto && level === 'car') {
      rows.push({ id: 'how', label: 'Switches', choice: { value: auto ? 'auto' : 'hand', options: [['hand', 'By hand'], ['auto', 'By itself, while driving']], to: { op: 'switchHow', id: s.id } } });
      if (auto) {
        rows.push({ id: 'source', label: 'Goes by', choice: { value: auto.source, options: [...SIGNAL_SOURCES.map(([v, l, u]) => [v, `${l} (${u})`] as [string, string]), ['signal', 'A signal wired in']], to: { op: 'switchSource', id: s.id } } });
        if (auto.source !== 'signal' && PER_WHEEL.includes(auto.source)) rows.push({ id: 'corner', label: 'Wheel', choice: { value: auto.corner ?? 'FL', options: CORNER_IDS.map((c) => [c, c] as [string, string]), to: { op: 'switchCorner', id: s.id } } });
        if (auto.source === 'signal') rows.push({ id: 'when', label: 'Signal in', in: 'signal', wire: true, ...(auto.signal ? {} : { text: 'none: the first input' }), hint: 'Wire a signal node here' });
        for (let i = 1; i < s.inputs.length; i++) {
          const v = auto.at[i - 1] ?? 0;
          rows.push({ id: `at${i}`, label: `Input ${i + 1} from`, inputs: [{ field: { text: String(+v.toFixed(4)), value: v }, unit: auto.source === 'signal' ? '' : SIGNAL_SOURCES.find(([x]) => x === auto.source)![2].replace('0–1', ''), to: { op: 'switchNum', id: s.id, key: i - 1 }, title: 'The reading at or above this: this input' }] });
        }
        rows.push({ id: 'blend', label: 'Changes over', inputs: [{ field: { text: String(auto.blend), value: auto.blend }, unit: 's', to: { op: 'switchNum', id: s.id, key: 'blend' }, title: 'How long a change takes' }] });
      }
    } else rows.push({ id: 'how', label: 'Switches', text: 'by hand, between runs' });
    rows.push({ id: 'out', label: names[s.pick] ? `Passes on ${names[s.pick]}` : 'Out', out: k, wire: true, hint: 'Drag from here to what the picked input feeds' });
    const ends = on.map((t) => nodes.find((n) => n.id === socket(t).node)).filter((n): n is GraphNode => !!n);
    const from = [...inputs].map((x) => nodes.find((n) => n.id === socket(x).node)).filter((n): n is GraphNode => !!n);
    nodes.push({
      id: s.id, tone: 'switch', title: 'Switch', subtitle: kind ? KIND_WORDS[kind] ?? 'Mount' : 'Wire like nodes in, and out to what they feed',
      // (Unless it's been put somewhere: above what it's between.)
      x: ends[0] ? ends[0].x - 330 : from[0] ? from[0].x + 330 : ix * 300, y: Math.min(0, ...nodes.map((n) => n.y)) - 330 - ix * 60,
      off: !on.length, removable: true, rows,
    });
    s.inputs.forEach((x, i) => {
      if (!x || !rowOf(g, x)) return;
      const { node, row } = socket(x);
      edges.push({ id: `${x}->${s.id}:in${i}`, from: node, fromRow: row, to: s.id, toRow: `in${i}`, kind: k, ...(i !== s.pick || !on.length ? { off: true } : {}), cut: { op: 'switchIn', id: s.id, input: i, from: null } });
    });
    for (const t of on) {
      const { node, row } = socket(t);
      edges.push({ id: `${s.id}:out->${t}`, from: s.id, fromRow: 'out', to: node, toRow: row, kind: k, ...(s.inputs[s.pick] ? {} : { off: true }), cut: { op: 'switchOut', id: s.id, to: t, on: false } });
    }
    if (auto?.source === 'signal' && auto.signal && g.nodes.some((n) => n.id === auto.signal)) {
      edges.push({ id: `${auto.signal}:out->${s.id}:when`, from: auto.signal, fromRow: 'out', to: s.id, toRow: 'when', kind: 'signal', cut: { op: 'switchWhen', id: s.id, from: null } });
    }
  }
  return { nodes, edges };
}

/** Whether a wire from one socket to another could be drawn (what it does: the usual rules). */
function fits(from: Socket, to: Socket, d: DesignState, level: NodeLevel): Refusal | null {
  // (An Aero node on the body: its wire is its On.)
  if (/^aero(-\d+)?:air$/.test(from)) return to === 'body:aero' ? null : { refused: 'Aero goes on the body.' };
  // (By the sockets only: whether the car can have it now is asked when it's picked.)
  const w = wireFor(socket(from), socket(to), level === 'car' ? undefined : d, level);
  return 'refused' in w ? w : null;
}

/** What a wire into or out of a switch does, or why it can't be drawn (null: neither end is a switch). */
export function switchWire(from: { node: string; row: string }, to: { node: string; row: string }, d: DesignState | undefined, level: NodeLevel): WireOp | Refusal | null {
  const a = isSwitchId(from.node), b = isSwitchId(to.node);
  if (!a && !b) return null;
  if (!d) return { refused: '' };
  if (a && b) return { refused: `Wire the nodes themselves into one Switch: it takes up to ${MOST_INPUTS}.` };
  const s = (d.switches ?? []).find((x) => x.id === (a ? from.node : to.node));
  if (!s) return { refused: '' };
  const g = plainGraph(d, level);
  if (b) {
    if (to.row === 'when') return isSignalId(from.node) && from.row === 'out' ? { op: 'switchWhen', id: s.id, from: from.node } : { refused: 'What a Switch goes by is a signal: wire a signal node here.' };
    const input = Number(/^in(\d)$/.exec(to.row)?.[1] ?? NaN);
    const src = rowOf(g, key(from));
    if (!Number.isInteger(input) || input >= s.inputs.length || !src?.row.out) return { refused: 'That doesn’t go through a Switch.' };
    if (!src.row.wire && src.row.out !== 'air') return { refused: 'This wire is fixed, so there’s nothing to switch. To keep two sets of a node’s values and switch between them, use ⇄ on the node.' };
    if (s.inputs.some((x, i) => x === key(from) && i !== input)) return { refused: 'It is already wired into this Switch.' };
    const kind = switchKind(g, { ...s, inputs: s.inputs.map((x, i) => (i === input ? null : x)) });
    if (kind && kind !== src.row.out) return { refused: `This Switch is between ${(KIND_WORDS[kind] ?? 'mounts').toLowerCase()}: its inputs have to be alike.` };
    for (const t of s.to) { const no = fits(key(from), t, d, level); if (no) return no; }
    return { op: 'switchIn', id: s.id, input, from: key(from) };
  }
  if (from.row !== 'out') return { refused: '' };
  const dst = rowOf(g, key(to));
  if (!dst?.row.in) return { refused: 'That doesn’t go through a Switch.' };
  if (!dst.row.wire && dst.row.in !== 'air') return { refused: 'This wire is fixed, so there’s nothing to switch.' };
  for (const i of s.inputs) if (i) { const no = fits(i, key(to), d, level); if (no) return no; }
  return { op: 'switchOut', id: s.id, to: key(to), on: true };
}

/** A switch with its thresholds as many as it needs, lowest first. */
export function tidyAuto(s: SwitchSpec): SwitchSpec {
  if (!s.auto) return s;
  const n = s.inputs.length - 1, at = s.auto.at.slice(0, n);
  while (at.length < n) at.push((at[at.length - 1] ?? 0) + 1);
  return { ...s, auto: { ...s.auto, at } };
}
/** Where a change starts out by default, for a reading. */
export const defaultAt = (source: SwitchAuto['source'], n: number): number[] => {
  const step: Partial<Record<SwitchAuto['source'], number>> = { speed: 60, steerWheel: 90, steerLock: 30, roadSteer: 10, latG: 0.5, lonG: 0.3, yaw: 20, sideslip: 4, slip: 5, load: 3000 };
  const v = step[source] ?? 0.5;
  return Array.from({ length: n }, (_, i) => +(v * (i + 1)).toFixed(3));
};

/** The switches after a node is taken out: its wires with it. */
export function withoutNode(list: SwitchSpec[] | undefined, node: string): SwitchSpec[] | undefined {
  if (!list) return list;
  const mine = (s: Socket) => socket(s).node === node;
  const out = list.filter((s) => s.id !== node).map((s) => {
    const inputs = s.inputs.map((x) => (x && mine(x) ? null : x));
    const { signal, ...rest } = s.auto ?? {} as SwitchAuto;
    return {
      ...s, inputs, to: s.to.filter((t) => !mine(t)), pick: inputs[s.pick] ? s.pick : Math.max(0, inputs.findIndex((x) => x)),
      ...(s.auto ? { auto: { ...rest, ...(signal && signal !== node ? { signal } : {}) } as SwitchAuto } : {}),
    };
  });
  return out.length ? out : undefined;
}

const SOCKET = /^[\w-]{1,40}:[\w-]{1,40}$/;
/** Read from a file: the switches that are ones. */
export function readSwitches(raw: unknown, warnings: string[]): SwitchSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const sources = new Set<string>([...SIGNAL_SOURCES.map(([s]) => s), 'signal']);
  const sock = (x: unknown): x is Socket => typeof x === 'string' && SOCKET.test(x);
  const num = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
  const out: SwitchSpec[] = [];
  for (const x of raw) {
    const o = x as Record<string, unknown>;
    if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !isSwitchId(o.id) || out.some((s) => s.id === o.id) || !Array.isArray(o.inputs) || !(o.level === 'car' || CORNER_IDS.includes(o.level as CornerId))) { warnings.push('switches: a Switch that isn’t one, ignored'); continue; }
    const inputs = o.inputs.slice(0, MOST_INPUTS).map((i) => (sock(i) ? i : null));
    while (inputs.length < 2) inputs.push(null);
    const a = o.auto as Record<string, unknown> | undefined;
    const pick = num(o.pick) && Number.isInteger(o.pick) && o.pick >= 0 && o.pick < inputs.length ? o.pick : 0;
    const s: SwitchSpec = { id: o.id, level: o.level as NodeLevel, inputs, pick, to: Array.isArray(o.to) ? [...new Set(o.to.filter(sock))].slice(0, 40) : [] };
    if (a && typeof a === 'object' && sources.has(a.source as string)) {
      s.auto = {
        source: a.source as SwitchAuto['source'], at: Array.isArray(a.at) ? a.at.filter(num) : [], blend: num(a.blend) ? Math.max(0, a.blend) : DEFAULT_BLEND,
        ...(CORNER_IDS.includes(a.corner as CornerId) ? { corner: a.corner as CornerId } : {}), ...(typeof a.signal === 'string' && isSignalId(a.signal) ? { signal: a.signal } : {}),
      };
    }
    out.push(tidyAuto(s));
  }
  return out.length ? out : undefined;
}

/** The readings that are + to the left: a Switch goes by their size, either way. */
export const EITHER_WAY: SwitchAuto['source'][] = ['steerWheel', 'steerLock', 'roadSteer', 'latG', 'yaw', 'sideslip', 'slip'];
/** The signal nodes a run needs for the switches that work by themselves, and which one each goes by. */
export function autoSignals(d: Pick<DesignState, 'signals' | 'switches'>): { nodes: SignalNodeSpec[]; of: Record<string, string> } {
  const nodes = [...(d.signals ?? [])];
  const of: Record<string, string> = {};
  for (const s of d.switches ?? []) {
    if (!s.auto) continue;
    if (s.auto.source === 'signal') { if (s.auto.signal) of[s.id] = s.auto.signal; continue; }
    const id = `by-${s.id}`;
    nodes.push({ id, op: 'input', source: s.auto.source, ...(s.auto.corner ? { corner: s.auto.corner } : {}) });
    of[s.id] = id;
    // (To the left or to the right alike.)
    if (EITHER_WAY.includes(s.auto.source)) { nodes.push({ id: `${id}-size`, op: 'abs', a: id }); of[s.id] = `${id}-size`; }
  }
  return { nodes, of };
}
