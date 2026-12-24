// Round 24, W11: signal and logic nodes (the user: "a speed range and steering angle nodes so the user can set stuff up
// for this … regular logic nodes like add/subtract/multiply/divide/or/and/nor/xor and all those should be added"). Inputs
// read the car each step of a run; ranges, math and logic combine them (a logic input is true above 0.5); what reaches a
// steering brake's Pull sets how hard it brakes (0–1 of the wheel's grip), in place of its own rule.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { nodeGraph, wireFor, ADDABLE, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, applyChoice, addBrakePart, addSignal, removeDiffNode } from '../src/app/nodes/edits';
import { serializeProject, importProject, FORMAT_VERSION } from '../src/app/project';
import { buildVehicleProblem } from '../src/app/optimizer';
import { readSignals } from '../src/app/signalNodes';
import { evalSignals, makesLoop, zeroFrame, SIGNAL_OPS, type SignalNodeSpec } from '../src/core/tests/signals';
import { runTest } from '../src/core';
import { newSegment, segmentSpec, defaultChecks, type TestDesign } from '../src/app/tests';
import { slow } from './slow';

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  s.setActiveCorner('FL');
});

const st = () => useApp.getState();
const graph = () => nodeGraph(pickDesign(st()), 'car');
const wire = (from: string, row: string, to: string, toRow: string) => {
  const r = wireFor({ node: from, row }, { node: to, row: toRow }, st());
  expect(r).not.toHaveProperty('refused');
  applyWire(r as WireOp);
};

describe('worked out (core)', () => {
  const f = { ...zeroFrame(), speed: 30, steerLock: -80, throttle: 0.4 };
  const run = (nodes: SignalNodeSpec[], id: string) => evalSignals(nodes, f).get(id);
  it('inputs, values, ranges and math', () => {
    expect(run([{ id: 's', op: 'input', source: 'speed' }], 's')).toBe(30);
    expect(run([{ id: 'v', op: 'value', value: 2.5 }], 'v')).toBe(2.5);
    const sp = { id: 's', op: 'input', source: 'speed' } as SignalNodeSpec, two = { id: 't', op: 'value', value: 2 } as SignalNodeSpec;
    for (const [op, want] of [['add', 32], ['sub', 28], ['mul', 60], ['div', 15], ['min', 2], ['max', 30], ['gt', 1], ['lt', 0]] as const) {
      expect(run([sp, two, { id: 'm', op, a: 's', b: 't' }], 'm')).toBe(want);
    }
    expect(run([sp, { id: 'd', op: 'div', a: 's' }], 'd')).toBe(0); // (by nothing: 0)
    expect(run([sp, { id: 'r', op: 'inRange', a: 's', lo: 20, hi: 40 }], 'r')).toBe(1);
    expect(run([sp, { id: 'r', op: 'inRange', a: 's', lo: 31, hi: 40 }], 'r')).toBe(0);
    expect(run([sp, { id: 'c', op: 'scale', a: 's', lo: 20, hi: 40 }], 'c')).toBeCloseTo(0.5, 12);
    expect(run([{ id: 'l', op: 'input', source: 'steerLock' }, { id: 'a', op: 'abs', a: 'l' }], 'a')).toBe(80);
  });
  it('logic: true above 0.5', () => {
    const t = { id: 'T', op: 'value', value: 1 } as SignalNodeSpec, F = { id: 'F', op: 'value', value: 0.5 } as SignalNodeSpec;
    const table = (op: SignalNodeSpec['op'], a: string, b?: string) => run([t, F, { id: 'x', op, a, ...(b ? { b } : {}) }], 'x');
    expect([table('and', 'T', 'T'), table('and', 'T', 'F')]).toEqual([1, 0]);
    expect([table('or', 'F', 'F'), table('or', 'T', 'F')]).toEqual([0, 1]);
    expect([table('not', 'T'), table('not', 'F')]).toEqual([0, 1]);
    expect([table('nand', 'T', 'T'), table('nor', 'F', 'F')]).toEqual([0, 1]);
    expect([table('xor', 'T', 'F'), table('xor', 'T', 'T'), table('xnor', 'T', 'T')]).toEqual([1, 0, 1]);
    expect(SIGNAL_OPS.map(([o]) => o)).toEqual(expect.arrayContaining(['add', 'sub', 'mul', 'div', 'and', 'or', 'not', 'nand', 'nor', 'xor', 'xnor']));
  });
  it('a loop reads 0 (and wiring one is refused)', () => {
    const nodes: SignalNodeSpec[] = [{ id: 'a', op: 'add', a: 'b' }, { id: 'b', op: 'add', a: 'a' }];
    expect(run(nodes, 'a')).toBe(0);
    expect(makesLoop([{ id: 'a', op: 'add' }, { id: 'b', op: 'add', a: 'a' }], 'b', 'a')).toBe(true);
  });
});

describe('in the node view', () => {
  it('in the Add menu; added, set, wired into each other, a loop refused, taken out', () => {
    expect(ADDABLE.map((a) => a.kind)).toEqual(expect.arrayContaining(['signal:input', 'signal:value', 'signal:range', 'signal:math', 'signal:logic']));
    const i = addSignal('input'), r = addSignal('range'), g = addSignal('logic');
    expect([i, r, g]).toEqual(['sig-1', 'sig-2', 'sig-3']);
    applyChoice({ op: 'signalSource', id: i }, 'steerLock');
    applyEdit({ op: 'signalNum', id: r, key: 'lo' }, '60');
    applyEdit({ op: 'signalNum', id: r, key: 'hi' }, '100');
    wire(i, 'out', r, 'a');
    wire(r, 'out', g, 'a');
    expect(st().signals).toEqual([
      { id: 'sig-1', op: 'input', source: 'steerLock' },
      { id: 'sig-2', op: 'inRange', lo: 60, hi: 100, a: 'sig-1' },
      { id: 'sig-3', op: 'and', a: 'sig-2' },
    ]);
    // (Its node: what it reads, its unit; a wheel to read at for a wheel's slip.)
    expect(graph().nodes.find((n) => n.id === i)!.rows.map((x) => x.label)).toEqual(['Reads', 'Out (%)']);
    applyChoice({ op: 'signalSource', id: i }, 'slip');
    expect(graph().nodes.find((n) => n.id === i)!.rows.map((x) => x.id)).toEqual(['source', 'corner', 'out']);
    expect(graph().edges.filter((e) => e.kind === 'signal').map((e) => `${e.from}>${e.to}:${e.toRow}`)).toEqual(['sig-1>sig-2:a', 'sig-2>sig-3:a']);
    expect(wireFor({ node: g, row: 'out' }, { node: r, row: 'a' }, st())).toHaveProperty('refused'); // (a loop)
    expect(wireFor({ node: g, row: 'out' }, { node: 'corner-RL', row: 'brake' }, st())).toHaveProperty('refused');
    applyChoice({ op: 'signalOp', id: g }, 'not');
    expect(st().signals![2]).toEqual({ id: 'sig-3', op: 'not', a: 'sig-2' });
    // Its wire taken away, and a node taken out (what it fed reads 0).
    applyWire(graph().edges.find((e) => e.to === g)!.cut!);
    expect(st().signals![2]!.a).toBeUndefined();
    removeDiffNode(i);
    expect(st().signals!.map((n) => n.id)).toEqual(['sig-2', 'sig-3']);
    expect(st().signals![0]!.a).toBeUndefined();
  });

  it('into a steering brake’s Pull: the tests told; only a steering brake has one; taken out, its own rule again', () => {
    const mc = addBrakePart('mc');
    applyChoice({ op: 'mcType', id: mc }, 'steer');
    wire(mc, 'steerBrake', 'corner-RL', 'steerBrake');
    const v = addSignal('value');
    applyEdit({ op: 'signalNum', id: v, key: 'value' }, '0.5');
    expect(wireFor({ node: v, row: 'out' }, { node: 'mc', row: 'pull' }, st())).toHaveProperty('refused');
    wire(v, 'out', mc, 'pull');
    const p = buildVehicleProblem(st()).problem;
    expect(p.steerBrakes).toEqual([{ corners: ['RL'], from: 0.7, pull: v }]);
    expect(p.signals).toEqual([{ id: v, op: 'value', value: 0.5 }]);
    expect(graph().nodes.find((n) => n.id === mc)!.rows.find((r) => r.id === 'pull')!.text).toMatch(/the signal wired here/);
    removeDiffNode(v);
    expect(buildVehicleProblem(st()).problem.steerBrakes).toEqual([{ corners: ['RL'], from: 0.7 }]);
    expect(buildVehicleProblem(st()).problem.signals).toBeUndefined();
  });
});

describe('saved and opened', () => {
  it('the nodes, their wires and a steering brake’s Pull; a file’s bad wires dropped', () => {
    expect(FORMAT_VERSION).toBeGreaterThanOrEqual(88);
    const mc = addBrakePart('mc');
    applyChoice({ op: 'mcType', id: mc }, 'steer');
    wire(mc, 'steerBrake', 'corner-RR', 'steerBrake');
    const i = addSignal('input'), m = addSignal('math');
    wire(i, 'out', m, 'a');
    wire(m, 'out', mc, 'pull');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w11')))).design;
    expect(back.signals).toEqual(st().signals);
    expect(back.brakeLines).toEqual(st().brakeLines);
    const w: string[] = [];
    expect(readSignals([{ id: 'sig-1', op: 'add', a: 'sig-9' }, { id: 'nope', op: 'add' }, { id: 'sig-2', op: 'value', a: 'sig-1' }], w)).toEqual([{ id: 'sig-1', op: 'add' }, { id: 'sig-2', op: 'value' }]);
    expect(w.length).toBe(1);
  });
});

describe('over time', () => {
  const v = (x: number) => ({ text: String(x), value: x });
  const MPH = 0.44704;
  const t = { id: 't', name: 't', checks: defaultChecks(), segments: [
    newSegment({ name: 'Lead', distance: v(10), speedStart: v(5 * MPH), speedEnd: v(5 * MPH) }),
    newSegment({ name: 'Turn', path: 'left', radius: v(6), distance: v(12), speedStart: v(5 * MPH), speedEnd: v(5 * MPH) }),
  ] } as unknown as TestDesign;
  it('a steering brake pulled by its own signals — below 20 km/h AND past 50 % of the lock — in a tight turn', () => {
    const mc = addBrakePart('mc');
    applyChoice({ op: 'mcType', id: mc }, 'steer');
    wire(mc, 'steerBrake', 'corner-RL', 'steerBrake');
    wire(mc, 'steerBrake', 'corner-RR', 'steerBrake');
    const speed = addSignal('input'), low = addSignal('range'), lock = addSignal('input'), abs = addSignal('math'), far = addSignal('range'), both = addSignal('logic');
    applyEdit({ op: 'signalNum', id: low, key: 'lo' }, '0');
    applyEdit({ op: 'signalNum', id: low, key: 'hi' }, '20');
    applyChoice({ op: 'signalSource', id: lock }, 'steerLock');
    applyChoice({ op: 'signalOp', id: abs }, 'abs');
    applyEdit({ op: 'signalNum', id: far, key: 'lo' }, '50');
    applyEdit({ op: 'signalNum', id: far, key: 'hi' }, '100');
    wire(speed, 'out', low, 'a');
    wire(lock, 'out', abs, 'a');
    wire(abs, 'out', far, 'a');
    wire(low, 'out', both, 'a');
    wire(far, 'out', both, 'b');
    wire(both, 'out', mc, 'pull');
    const { problem } = buildVehicleProblem(st());
    const geoms = Object.fromEntries(Object.entries(problem.designs).map(([r, x]) => [r, x!.geometry]));
    const out = runTest(problem, geoms as never, t.segments.map((s) => segmentSpec(s, t)), { onFail: 'report', ride: true, handling: true, driverSpeed: true });
    expect(out.ended).toBeUndefined();
    expect(out.segments[1]!.technique).toMatch(/the steering brake on the inside wheel \([\d.]+ s, at most 100 % of its grip\)/);
  }, slow(300000));
});
