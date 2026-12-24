/**
 * Round 24, W11: the signal and logic nodes as the design keeps them (the core works them out: `core/tests/signals.ts`).
 * Each is `sig-N`; its inputs are the signal nodes wired into them. A Steering brake master cylinder's *Pull* is wired
 * from one (`McSpec.pull`).
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import { SIGNAL_OPS, SIGNAL_SOURCES, PER_WHEEL, opInputs, makesLoop, type SignalNodeSpec, type SignalOp, type SignalSource } from '../core/tests/signals';

export type { SignalNodeSpec, SignalOp, SignalSource };
export { SIGNAL_OPS, SIGNAL_SOURCES, PER_WHEEL, opInputs, makesLoop };

export const isSignalId = (id: string) => /^sig-\d{1,4}$/.test(id);

/** The kinds the Add menu offers: an Input, a Value, a range, math, logic (each its first op). */
export type SignalKind = 'input' | 'value' | 'range' | 'math' | 'logic';
export const SIGNAL_KINDS: [SignalKind, string, string][] = [
  ['input', 'Input (a car reading)', 'Speed, the steering, the pedals, the car’s motion, a wheel’s slip or load, at each step of a run'],
  ['value', 'Value', 'A number to compare with or add'],
  ['range', 'Range', 'In range: 1 between its ends, else 0; or scaled from its ends to 0–1'],
  ['math', 'Math', 'Add, subtract, multiply, divide, minimum, maximum, compare'],
  ['logic', 'Logic', 'AND, OR, NOT, NAND, NOR, XOR, XNOR (true above 0.5)'],
];
const MATH: SignalOp[] = ['add', 'sub', 'mul', 'div', 'min', 'max', 'gt', 'lt', 'abs'];
const LOGIC: SignalOp[] = ['and', 'or', 'not', 'nand', 'nor', 'xor', 'xnor'];
const RANGE: SignalOp[] = ['inRange', 'scale'];
/** The ops a node can switch between (its kind's). */
export const opsLike = (op: SignalOp): SignalOp[] => (MATH.includes(op) ? MATH : LOGIC.includes(op) ? LOGIC : RANGE.includes(op) ? RANGE : [op]);
export const opLabel = (op: SignalOp) => SIGNAL_OPS.find(([o]) => o === op)?.[1] ?? op;
export const sourceOf = (src: SignalSource | undefined) => SIGNAL_SOURCES.find(([s]) => s === (src ?? 'speed'))!;
/** A node's title in the view. */
export const signalTitle = (n: SignalNodeSpec) => (n.op === 'input' ? 'Input' : n.op === 'value' ? 'Value' : RANGE.includes(n.op) ? 'Range' : MATH.includes(n.op) ? 'Math' : 'Logic');

/** The next free id. */
export function newSignalId(list: SignalNodeSpec[] | undefined): string {
  const taken = new Set((list ?? []).map((n) => n.id));
  for (let i = 1; ; i++) if (!taken.has(`sig-${i}`)) return `sig-${i}`;
}
/** A new node of a kind. */
export function newSignal(kind: SignalKind, id: string): SignalNodeSpec {
  switch (kind) {
    case 'input': return { id, op: 'input', source: 'speed' };
    case 'value': return { id, op: 'value', value: 0 };
    case 'range': return { id, op: 'inRange', lo: 0, hi: 1 };
    case 'math': return { id, op: 'add' };
    case 'logic': return { id, op: 'and' };
  }
}

/** A node changed to another op (its inputs kept as far as the new one takes them). */
export function withOp(n: SignalNodeSpec, op: SignalOp): SignalNodeSpec {
  const k = opInputs(op);
  const { a, b, ...rest } = n;
  return { ...rest, op, ...(k >= 1 && a ? { a } : {}), ...(k >= 2 && b ? { b } : {}) };
}

/** Wired: `from` into input `input` of node `to` (null: its wire taken away). A loop is refused. */
export function wireSignal(list: SignalNodeSpec[], from: string | null, to: string, input: 'a' | 'b'): SignalNodeSpec[] | { refused: string } {
  const n = list.find((x) => x.id === to);
  if (!n) return list;
  if (from && (from === to || makesLoop(list, from, to))) return { refused: 'That would make a loop: a signal can’t depend on itself.' };
  const { [input]: _old, ...rest } = n;
  return list.map((x) => (x.id === to ? (from ? { ...rest, [input]: from } : rest) : x));
}

/** A node taken out: what it fed reads 0 there. */
export function removeSignal(list: SignalNodeSpec[], id: string): SignalNodeSpec[] {
  return list.filter((x) => x.id !== id).map((x) => {
    const y = { ...x };
    if (y.a === id) delete y.a;
    if (y.b === id) delete y.b;
    return y;
  });
}

/** Read from a file: the nodes that are ones (their wires to nodes that are there). */
export function readSignals(raw: unknown, warnings: string[]): SignalNodeSpec[] | undefined {
  if (!Array.isArray(raw)) return undefined;
  const ops = new Set(SIGNAL_OPS.map(([o]) => o)), sources = new Set(SIGNAL_SOURCES.map(([s]) => s));
  const num = (x: unknown) => (typeof x === 'number' && Number.isFinite(x) ? x : undefined);
  const out: SignalNodeSpec[] = [];
  for (const x of raw) {
    const o = x as Record<string, unknown>;
    if (!o || typeof o !== 'object' || typeof o.id !== 'string' || !isSignalId(o.id) || !ops.has(o.op as SignalOp) || out.some((n) => n.id === o.id)) { warnings.push('signals: a signal node that isn’t one, ignored'); continue; }
    const op = o.op as SignalOp;
    const n: SignalNodeSpec = { id: o.id, op };
    if (op === 'input') {
      n.source = sources.has(o.source as SignalSource) ? (o.source as SignalSource) : 'speed';
      if (PER_WHEEL.includes(n.source)) n.corner = CORNER_IDS.includes(o.corner as CornerId) ? (o.corner as CornerId) : 'FL';
    }
    for (const k of ['value', 'lo', 'hi'] as const) { const v = num(o[k]); if (v !== undefined) n[k] = v; }
    for (const k of ['a', 'b'] as const) if (typeof o[k] === 'string') n[k] = o[k] as string;
    out.push(n);
  }
  // (Wires to nodes that aren't there, or past what the op takes, dropped; then any loop broken.)
  const ids = new Set(out.map((n) => n.id));
  let list = out.map((n) => {
    const k = opInputs(n.op), y = { ...n };
    if (y.a && (!ids.has(y.a) || k < 1)) delete y.a;
    if (y.b && (!ids.has(y.b) || k < 2)) delete y.b;
    return y;
  });
  for (const n of list) for (const k of ['a', 'b'] as const) {
    const from = n[k];
    if (!from) continue;
    const rest = list.map((x) => (x.id === n.id ? (() => { const y = { ...x }; delete y[k]; return y; })() : x));
    if (makesLoop(rest, from, n.id)) { list = rest; warnings.push('signals: a wire that made a loop, taken away'); }
  }
  return list.length ? list : undefined;
}
