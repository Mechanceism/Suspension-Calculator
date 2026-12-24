// Round 24, W7: several Steering and Power steering nodes (the user: "the ability to do all the different conbinations
// like that of nodes"; a second Steering node: "Another rack, own ratio"; several Power steering nodes: "each its own
// assist"). A Steering node added is another rack on the same steering wheel (a rear rack: four-wheel steering), its
// travel the first's times the ratio of their per-turn travels, within its own limit; a Power steering node added
// assists only the corners wired through it.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { nodeGraph, wireFor, ADDABLE, ONE_ONLY, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, applyMode, addSteerRack, addAssist, removeDiffNode } from '../src/app/nodes/edits';
import { serializeProject, importProject } from '../src/app/project';
import { undo, initHistory, resetHistory } from '../src/app/history';
import { buildVehicleProblem, effortSpecOf } from '../src/app/optimizer';
import { assembleVehicle, type VehicleProblem } from '../src/core/optimize/vehicle';
import { steerTable } from '../src/core/tests/handling';
import { cornerRack, steerForTurn } from '../src/core/tests/steer';
import { steerLimit, steerLimitBy, driverFor, driverShare, DEFAULT_STEER_SYSTEM } from '../src/core/tests/steerTorque';
import { runTest } from '../src/core';
import { segmentSpec, planOption, driverSpeedOf, TEST_PRESETS, type TestDesign } from '../src/app/tests';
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
const geoms = (p: VehicleProblem) => Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
const wire = (from: string, row: string, to: string, toRow: string) => {
  const r = wireFor({ node: from, row }, { node: to, row: toRow }, st());
  expect(r).not.toHaveProperty('refused');
  applyWire(r as WireOp);
  return r;
};
const steerEdges = () => graph().edges.filter((e) => e.kind === 'steer').map((e) => `${e.from}>${e.to}${e.off ? ' (off)' : ''}`).sort();

/** A rear rack steering the rears the other way, at 0.3 of the front's travel. */
function rearRack(): string {
  const r = addSteerRack();
  applyEdit({ op: 'steerRack', id: r, key: 'cFactor' }, String(-0.3 * st().steer.cFactor.value));
  wire(r, 'steer', 'corner-RL', 'steer');
  wire(r, 'steer', 'corner-RR', 'steer');
  return r;
}

describe('Steering and Power steering nodes added', () => {
  it('both can be added now; each its own node, removable, starting from the first one’s values', () => {
    expect(ADDABLE.map((a) => a.kind)).toEqual(expect.arrayContaining(['steering', 'psteer']));
    expect(ONE_ONLY.map((a) => a.label as string)).not.toContain('Steering');
    expect(ONE_ONLY.map((a) => a.label as string)).not.toContain('Power steering');
    const r = addSteerRack([10, 20]);
    const a = addAssist();
    expect([r, a, addSteerRack()]).toEqual(['steering-2', 'psteer-2', 'steering-3']);
    expect(st().nodeLayout?.['car/steering-2']).toEqual([10, 20]);
    const g = graph();
    const n = g.nodes.find((x) => x.id === r)!;
    expect([n.title, n.removable, n.off]).toEqual(['Steering', true, true]);
    expect(st().steerNodes!.racks![0]!.cFactor.value).toBe(st().steer.cFactor.value);
    const p = g.nodes.find((x) => x.id === a)!;
    expect([p.title, p.removable, p.mode?.value]).toEqual(['Power steering', true, 'on']);
    expect(st().steerNodes!.assists![0]!.assistPower.value).toBe(st().steer.assistPower.value);
    // (Wired from the first Steering node to start with.)
    expect(steerEdges()).toContain('steering>psteer-2 (off)');
    // Unwired, nothing changes for the tests.
    const { problem } = buildVehicleProblem(st());
    expect([problem.steering!.racks, problem.steering!.assist]).toEqual([undefined, undefined]);
  });

  it('a rear rack: four-wheel steering, its own ratio and limit; the rears steer from it alone', () => {
    const r = rearRack();
    expect((['RL', 'RR'] as const).map((c) => [st().settings[c].steered, st().settings[c].powerSteering])).toEqual([[true, false], [true, false]]);
    expect(st().steerNodes!.corners).toEqual({ RL: r, RR: r });
    expect(steerEdges()).toEqual(expect.arrayContaining([`${r}>corner-RL`, `${r}>corner-RR`, 'psteer>corner-FL', 'psteer>corner-FR']));
    expect(graph().nodes.find((x) => x.id === r)!.off).toBe(false);
    applyEdit({ op: 'steerRack', id: r, key: 'rackLimit' }, '8');
    const { problem: p } = buildVehicleProblem(st());
    expect(p.steering!.racks!.RL!.scale).toBeCloseTo(-0.3, 6);
    expect(p.steering!.racks!.RR!.limit).toBe(8);
    expect(p.steering!.racks!.FL).toBeUndefined();
    // Each corner's assist: the fronts the first Power steering's, the rears by hand.
    expect(p.steering!.assist).toEqual({ FL: p.steerSystem!.assistPower, FR: p.steerSystem!.assistPower, RL: 0, RR: 0 });
    // The rack's own travel: the first's times its ratio, held within its own limit.
    expect(cornerRack(p.steering!, 'RL', 10)).toBeCloseTo(-3, 6);
    expect(cornerRack(p.steering!, 'RL', 40)).toBe(-8);
    expect(cornerRack(p.steering!, 'FL', 40)).toBe(40);
  });

  it('counter-phase rear steer tightens the turn: less rack travel for the same radius', () => {
    const front = buildVehicleProblem(st()).problem;
    rearRack();
    const four = buildVehicleProblem(st()).problem;
    const asmF = assembleVehicle(front, geoms(front) as never)!, asm4 = assembleVehicle(four, geoms(four) as never)!;
    const tF = steerTable(front, asmF), t4 = steerTable(four, asm4);
    const span = (t: typeof tF) => Math.abs(t.eff[t.eff.length - 1]! - t.eff[0]!);
    expect(span(t4)).toBeGreaterThan(span(tF) * 1.1);
    // The rears turn the other way from the fronts.
    const k = t4.rack.length - 1;
    expect(Math.sign(t4.wheel.RL[k]!)).toBe(-Math.sign(t4.wheel.FL[k]!));
    const nF = steerForTurn(asmF.built, front.roots, front.steering!, front.wheelbase, 'left', 12)!;
    const n4 = steerForTurn(asm4.built, four.roots, four.steering!, four.wheelbase, 'left', 12)!;
    expect(Math.abs(n4.rack)).toBeLessThan(Math.abs(nF.rack));
  });

  it('a Power steering node of its own: wired from a Steering node, its own power, On / Off / Bypass', () => {
    const r = rearRack();
    const a = addAssist();
    expect(wireFor({ node: r, row: 'steer' }, { node: a, row: 'in' })).toEqual({ op: 'assistFrom', assist: a, rack: r });
    wire(r, 'steer', a, 'in');
    wire(a, 'steer', 'corner-RL', 'steer');
    applyEdit({ op: 'assistPower', id: a }, '300');
    expect(steerEdges()).toEqual(expect.arrayContaining([`${r}>${a}`, `${a}>corner-RL`, `${r}>corner-RR`]));
    let p = buildVehicleProblem(st()).problem;
    expect([p.steering!.assist!.RL, p.steering!.assist!.RR]).toEqual([300, 0]);
    // (Still on the rear rack, through the assist.)
    expect(p.steering!.racks!.RL!.scale).toBeCloseTo(-0.3, 6);
    // Its corner's steering effort uses its assist, and its rack's travel per turn.
    const e = effortSpecOf(st(), 3000, 'RL');
    expect(e.assist!.assistPower).toBe(300);
    expect(e.cFactor).toBeCloseTo(effortSpecOf(st(), 3000).cFactor * 0.3, 6);
    applyMode({ assist: a }, 'off');
    expect(st().settings.RL.steered).toBe(false);
    expect(steerEdges()).toContain(`${a}>corner-RL (off)`);
    applyMode({ assist: a }, 'bypass');
    p = buildVehicleProblem(st()).problem;
    expect([st().settings.RL.steered, p.steering!.assist!.RL]).toEqual([true, 0]);
    // The first Power steering node going Off leaves the corners on the added nodes alone.
    applyMode('powerSteering', 'off');
    expect((['FL', 'FR', 'RL', 'RR'] as const).map((c) => st().settings[c].steered)).toEqual([false, false, true, true]);
  });

  it('taken away: its corners stop steering, an assist wired from it goes back to the first; the Vehicle panel’s Steers wires the first', () => {
    const r = rearRack();
    const a = addAssist();
    wire(r, 'steer', a, 'in');
    wire(a, 'steer', 'corner-RL', 'steer');
    removeDiffNode(r);
    expect([st().settings.RR.steered, st().settings.RL.steered]).toEqual([false, true]);
    expect(st().steerNodes!.assists![0]!.from).toBe('steering');
    expect(st().steerNodes!.corners).toEqual({ RL: a });
    st().setCornerSetting('RL', 'steered', false);
    st().setCornerSetting('RL', 'steered', true);
    expect(st().steerNodes!.corners).toBeUndefined();
    expect(steerEdges()).toContain('psteer>corner-RL');
    // A wire taken off a corner: unwired.
    wire(a, 'steer', 'corner-RR', 'steer');
    applyWire({ op: 'steer', corner: 'RR', via: null });
    expect([st().settings.RR.steered, st().steerNodes!.corners]).toEqual([false, undefined]);
    // The Vehicle panel's Power steering tick: the first Power steering node's (or, unticked, the first Steering node).
    wire(a, 'steer', 'corner-FL', 'steer');
    st().setCornerSetting('FL', 'powerSteering', false);
    expect(st().steerNodes!.corners).toBeUndefined();
    expect(steerEdges()).toContain('steering>corner-FL');
  });

  it('saved (format 84) and read back; one Undo takes a node added away', () => {
    const r = rearRack();
    const a = addAssist();
    wire(r, 'steer', a, 'in');
    wire(a, 'steer', 'corner-RL', 'steer');
    applyMode({ assist: a }, 'bypass');
    const saved = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'w7')));
    expect(saved.formatVersion).toBeGreaterThanOrEqual(84);
    const back = importProject(saved).design;
    expect(back.steerNodes).toEqual(st().steerNodes);
    expect((['RL', 'RR'] as const).map((c) => back.settings[c].steered)).toEqual([true, true]);
    // A wire to a node that isn't there is dropped.
    saved.steerNodes.corners.RR = 'steering-9';
    expect(importProject(saved).design.steerNodes!.corners).toEqual({ RL: a });
    useApp.getState().applyDesign(defaultDesign(), null, null);
    initHistory();
    resetHistory();
    addSteerRack();
    expect(st().steerNodes!.racks).toHaveLength(1);
    undo();
    expect(st().steerNodes).toBeUndefined();
  });
});

describe('several assists at the steering wheel', () => {
  const s = { ...DEFAULT_STEER_SYSTEM, assistPower: 400 };
  it('one group: exactly the steering system’s own limit', () => {
    for (const tq of [-12, -1, 0, 3, 25]) {
      expect(steerLimitBy(s, [{ tires: tq, power: 400 }], 15)).toEqual(steerLimit(s, tq, 15));
      expect(driverFor(s, [{ tires: tq, power: 400 }], 1, 2, 15)).toBe(driverShare(s, s.friction - tq, 2, 15));
    }
  });
  it('each assist helps only against its own corners: a rack by hand leaves the driver its whole torque', () => {
    const assisted = driverFor(s, [{ tires: -10, power: 400 }, { tires: -10, power: 400 }], 1, 1, 10);
    const half = driverFor(s, [{ tires: -10, power: 400 }, { tires: -10, power: 0 }], 1, 1, 10);
    const none = driverFor(s, [{ tires: -10, power: 0 }, { tires: -10, power: 0 }], 1, 1, 10);
    expect(assisted).toBeLessThan(half);
    expect(half).toBeLessThan(none);
    expect(none).toBeCloseTo(s.friction + 20, 9);
    // (Holding still: the same order.)
    const hold = (g: { tires: number; power: number }[]) => steerLimitBy(s, g, 10).hold;
    expect(hold([{ tires: 15, power: 400 }, { tires: 15, power: 400 }])).toBeLessThan(hold([{ tires: 15, power: 400 }, { tires: 15, power: 0 }]));
  });
});

describe('four-wheel steering over time', () => {
  it('the autocross with a rear rack, power-assisted fronts and a rear assist of its own: driven to the end', () => {
    const t = { ...TEST_PRESETS.find((x) => x.label === 'Autocross (simple)')!.make(), id: 't' } as TestDesign;
    const r = rearRack();
    const a = addAssist();
    wire(r, 'steer', a, 'in');
    wire(a, 'steer', 'corner-RL', 'steer');
    wire(a, 'steer', 'corner-RR', 'steer');
    applyEdit({ op: 'assistPower', id: a }, '200');
    const { problem: p } = buildVehicleProblem(st());
    expect(p.steering!.assist).toMatchObject({ RL: 200, RR: 200 });
    const out = runTest(p, geoms(p) as never, t.segments.map((g) => segmentSpec(g, t)), { onFail: 'report', speedLimits: true, ride: true, handling: true, driverSpeed: driverSpeedOf(t), ...planOption(t, false) });
    expect(out.ended).toBeUndefined();
    expect(out.driven).toBe(true);
  }, slow(600000));
});
