/**
 * Round 24, W11: signal and logic nodes (the user: "a speed range and steering angle nodes so the user can set stuff up
 * for this … regular logic nodes like add/subtract/multiply/divide/or/and/nor/xor and all those should be added").
 *
 * A small graph worked out at each step of a run: *Input* nodes read the car (its speed, the steering, the pedals, its
 * motion, each wheel's slip and load), *Value* nodes give a number, and the others combine what is wired into them.
 * A logic input is true above 0.5; a logic or comparison node gives 1 (true) or 0 (false). What reaches a steering
 * brake's *Pull* sets how hard it brakes (0–1 of the wheel's grip), in place of its own rule.
 */
import { CORNER_IDS, type CornerId } from '../vehicle/vehicle';

/** What an Input node reads (units: see SIGNAL_SOURCES). */
export type SignalSource = 'speed' | 'steerWheel' | 'steerLock' | 'roadSteer' | 'throttle' | 'brake' | 'latG' | 'lonG' | 'yaw' | 'sideslip' | 'slip' | 'load';
/** Each source, its label and unit (+ to the left where it has a side). */
export const SIGNAL_SOURCES: [SignalSource, string, string][] = [
  ['speed', 'Speed', 'km/h'],
  ['steerWheel', 'Steering wheel angle', '°'],
  ['steerLock', 'Steering, share of the lock', '%'],
  ['roadSteer', 'Road wheels’ steer angle', '°'],
  ['throttle', 'Throttle', '0–1'],
  ['brake', 'Brake pedal', '0–1'],
  ['latG', 'Lateral g', 'g'],
  ['lonG', 'Longitudinal g', 'g'],
  ['yaw', 'Yaw rate', '°/s'],
  ['sideslip', 'Sideslip', '°'],
  ['slip', 'Wheel slip angle', '°'],
  ['load', 'Wheel load', 'N'],
];
/** The sources read at one corner. */
export const PER_WHEEL: SignalSource[] = ['slip', 'load'];

/** What a signal node does. */
export type SignalOp =
  | 'input' | 'value' | 'inRange' | 'scale' | 'abs'
  | 'add' | 'sub' | 'mul' | 'div' | 'min' | 'max' | 'gt' | 'lt'
  | 'and' | 'or' | 'not' | 'nand' | 'nor' | 'xor' | 'xnor';
/** Each op, its label, and how many inputs it takes (a: the first, b: the second). */
export const SIGNAL_OPS: [SignalOp, string, 0 | 1 | 2][] = [
  ['input', 'Input', 0], ['value', 'Value', 0], ['inRange', 'In range', 1], ['scale', 'Scale to 0–1', 1], ['abs', 'Absolute value', 1],
  ['add', 'Add', 2], ['sub', 'Subtract', 2], ['mul', 'Multiply', 2], ['div', 'Divide', 2], ['min', 'Minimum', 2], ['max', 'Maximum', 2],
  ['gt', 'Greater than', 2], ['lt', 'Less than', 2],
  ['and', 'AND', 2], ['or', 'OR', 2], ['not', 'NOT', 1], ['nand', 'NAND', 2], ['nor', 'NOR', 2], ['xor', 'XOR', 2], ['xnor', 'XNOR', 2],
];
export const opInputs = (op: SignalOp): 0 | 1 | 2 => SIGNAL_OPS.find(([o]) => o === op)?.[2] ?? 0;

export interface SignalNodeSpec {
  id: string;
  op: SignalOp;
  /** An Input's source, and its corner for one read at a wheel. */
  source?: SignalSource;
  corner?: CornerId;
  /** A Value's number; a range's (In range, Scale) ends. */
  value?: number;
  lo?: number;
  hi?: number;
  /** The nodes wired into its inputs (absent: 0). */
  a?: string;
  b?: string;
}

/** The car at a step, in the sources' units. */
export interface SignalFrame {
  speed: number; steerWheel: number; steerLock: number; roadSteer: number; throttle: number; brake: number;
  latG: number; lonG: number; yaw: number; sideslip: number;
  slip: Record<CornerId, number>; load: Record<CornerId, number>;
}
export const zeroFrame = (): SignalFrame => ({
  speed: 0, steerWheel: 0, steerLock: 0, roadSteer: 0, throttle: 0, brake: 0, latG: 0, lonG: 0, yaw: 0, sideslip: 0,
  slip: Object.fromEntries(CORNER_IDS.map((id) => [id, 0])) as Record<CornerId, number>,
  load: Object.fromEntries(CORNER_IDS.map((id) => [id, 0])) as Record<CornerId, number>,
});

const truth = (x: number) => x > 0.5;
const bit = (b: boolean) => (b ? 1 : 0);

/** Every node's value at a frame (a node in a loop, or wired from one that isn't there, reads 0). */
export function evalSignals(nodes: SignalNodeSpec[], f: SignalFrame): Map<string, number> {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const out = new Map<string, number>();
  const busy = new Set<string>();
  const val = (id: string | undefined): number => {
    if (!id) return 0;
    const hit = out.get(id);
    if (hit !== undefined) return hit;
    const n = byId.get(id);
    if (!n || busy.has(id)) return 0;
    busy.add(id);
    const x = one(n);
    busy.delete(id);
    const v = Number.isFinite(x) ? x : 0;
    out.set(id, v);
    return v;
  };
  const one = (n: SignalNodeSpec): number => {
    const a = () => val(n.a), b = () => val(n.b);
    const lo = n.lo ?? 0, hi = n.hi ?? 1;
    switch (n.op) {
      case 'input': {
        const s = n.source ?? 'speed';
        if (s === 'slip' || s === 'load') return f[s][n.corner ?? 'FL'];
        return f[s];
      }
      case 'value': return n.value ?? 0;
      case 'inRange': { const x = a(); return bit(x >= Math.min(lo, hi) && x <= Math.max(lo, hi)); }
      case 'scale': { const x = a(); return hi === lo ? bit(x >= lo) : Math.min(1, Math.max(0, (x - lo) / (hi - lo))); }
      case 'abs': return Math.abs(a());
      case 'add': return a() + b();
      case 'sub': return a() - b();
      case 'mul': return a() * b();
      case 'div': { const d = b(); return Math.abs(d) < 1e-12 ? 0 : a() / d; }
      case 'min': return Math.min(a(), b());
      case 'max': return Math.max(a(), b());
      case 'gt': return bit(a() > b());
      case 'lt': return bit(a() < b());
      case 'and': return bit(truth(a()) && truth(b()));
      case 'or': return bit(truth(a()) || truth(b()));
      case 'not': return bit(!truth(a()));
      case 'nand': return bit(!(truth(a()) && truth(b())));
      case 'nor': return bit(!(truth(a()) || truth(b())));
      case 'xor': return bit(truth(a()) !== truth(b()));
      case 'xnor': return bit(truth(a()) === truth(b()));
    }
    return 0;
  };
  for (const n of nodes) val(n.id);
  return out;
}

/** Whether wiring `from` into `to` would close a loop (`to` already feeds `from`). */
export function makesLoop(nodes: SignalNodeSpec[], from: string, to: string): boolean {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const seen = new Set<string>();
  const up = (id: string | undefined): boolean => {
    if (!id) return false;
    if (id === to) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    const n = byId.get(id);
    return !!n && (up(n.a) || up(n.b));
  };
  return up(from);
}
