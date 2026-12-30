// Round 38, step 5: the Switch node (the user: "if I have 2 steering nodes because I can't decide which I can have both
// connected through switch and can toggle between them easily to change the output without having to change values or
// unconnect and reconnect 2 sets of nodes"), a node's versions, the user's own node groups, and + Add in every corner.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, resolvedCorner } from '../src/app/store';
import { nodeGraph, nodeHeight, nodeWidth, wireFor, placed, type NodeLevel, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, applyAct, applyMode, addSwitch, addSteerRack, addAero, addMotor, addBrakePart, addVersions, groupNodes, openGroup, ungroupNodes, putSwitchIn, removeDiffNode } from '../src/app/nodes/edits';
import { withGroups, realSocket } from '../src/app/nodes/nodeGroups';
import { addMenu } from '../src/app/nodes/addMenu';
import { answerAsk } from '../src/app/ask';
import { serializeProject, importProject } from '../src/app/project';
import { drivelineOf, sourceOf } from '../src/app/driveline';
import { brakeSource } from '../src/app/brakeLines';
import { steeringOf } from '../src/app/optimizer';
import { undo, initHistory, resetHistory } from '../src/app/history';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';

beforeEach(() => { useApp.getState().applyDesign(defaultDesign(), null, null); });
const st = () => useApp.getState();
const graph = (level: NodeLevel = 'car') => nodeGraph(pickDesign(st()), level);
const tryWire = (from: string, to: string, level: NodeLevel = 'car') => {
  const [a, b] = [from, to].map((s) => ({ node: s.split(':')[0]!, row: s.split(':')[1]! }));
  return wireFor(a!, b!, st(), level);
};
const wire = (from: string, to: string, level: NodeLevel = 'car') => { const r = tryWire(from, to, level); expect(r).not.toHaveProperty('refused'); applyWire(r as WireOp); };
const edges = (level: NodeLevel = 'car') => graph(level).edges.map((e) => `${e.from}:${e.fromRow}>${e.to}:${e.toRow}${e.off ? ' (off)' : ''}`);
const sw = () => st().switches![0]!;
const file = () => importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'test')))).design;

describe('The Switch node', () => {
  /** Two racks through a Switch to both fronts. */
  function twoRacks() {
    const r = addSteerRack();
    applyEdit({ op: 'steerRack', id: r, key: 'cFactor' }, '80');
    const id = addSwitch('car');
    wire('steering:steer', `${id}:in0`);
    wire(`${r}:steer`, `${id}:in1`);
    wire(`${id}:out`, 'corner-FL:steer');
    wire(`${id}:out`, 'corner-FR:steer');
    return { r, id };
  }

  it('two steering nodes: both stay wired, one click changes which one steers', () => {
    const { r, id } = twoRacks();
    expect(edges()).toEqual(expect.arrayContaining([`steering:steer>${id}:in0`, `${r}:steer>${id}:in1 (off)`, `${id}:out>corner-FL:steer`, `${id}:out>corner-FR:steer`]));
    expect(steeringOf(st()).racks).toBeUndefined();
    applyAct({ op: 'switchPick', id, input: 1 });
    expect(edges()).toEqual(expect.arrayContaining([`steering:steer>${id}:in0 (off)`, `${r}:steer>${id}:in1`, `${id}:out>corner-FL:steer`]));
    // (The design itself has the other rack: everything that reads it follows.)
    expect(steeringOf(st()).racks?.FL?.scale).toBeCloseTo(80 / st().steer.cFactor.value, 9);
    expect(graph().nodes.find((n) => n.id === 'steering')?.off).toBe(true);
    applyAct({ op: 'switchPick', id, input: 0 });
    expect(steeringOf(st()).racks).toBeUndefined();
  });

  it('is saved with the project, and one Undo takes a change of input back', () => {
    const { id } = twoRacks();
    expect(file().switches).toEqual(st().switches);
    initHistory(); resetHistory();
    applyAct({ op: 'switchPick', id, input: 1 });
    expect(sw().pick).toBe(1);
    undo();
    expect(sw().pick).toBe(0);
    expect(steeringOf(st()).racks).toBeUndefined();
  });

  it('a corner wired from elsewhere is no longer the Switch’s; unlike nodes and two Switches in a row are refused', () => {
    const { id } = twoRacks();
    wire('psteer:steer', 'corner-FR:steer');
    expect(edges()).not.toContain(`${id}:out>corner-FR:steer`);
    applyAct({ op: 'switchPick', id, input: 1 });
    expect(st().steerNodes?.corners?.FR).toBeUndefined();
    expect(tryWire('mc:brake', `${id}:in1`)).toHaveProperty('refused');
    expect(tryWire(`${id}:out`, 'corner-RL:brake')).toHaveProperty('refused');
    expect(tryWire(`${addSwitch('car')}:out`, `${id}:in1`)).toHaveProperty('refused');
    expect(tryWire('body:chassis', `${id}:in1`)).toHaveProperty('refused');
  });

  it('its output first: what the socket had becomes its first input; put in a wire, the same', () => {
    const id = addSwitch('car');
    wire(`${id}:out`, 'corner-FL:steer');
    expect(sw().inputs[0]).toBe('psteer:steer');
    expect(edges()).toContain(`${id}:out>corner-FL:steer`);
    const b = putSwitchIn('car', 'psteer:steer', 'corner-FR:steer');
    expect(edges()).toEqual(expect.arrayContaining([`psteer:steer>${b}:in0`, `${b}:out>corner-FR:steer`]));
  });

  it('two motors, two valves, two Aero nodes', () => {
    const m = addMotor(), id = addSwitch('car');
    const to = drivelineOf(st()).motor[0]!, row = /^diff/.test(to) ? `${to}:in` : `corner-${to}:drive`;
    wire(`${id}:out`, row);
    wire(`${m}:drive`, `${id}:in1`);
    applyAct({ op: 'switchPick', id, input: 1 });
    expect(sourceOf(drivelineOf(st()), to)).toEqual({ from: 'motor', motor: m });
    applyAct({ op: 'switchPick', id, input: 0 });
    expect(sourceOf(drivelineOf(st()), to)).toEqual({ from: 'motor', motor: 'powertrain' });

    const v = addBrakePart('valve'), b = addSwitch('car');
    const had = brakeSource(st(), 'FL');
    wire(`${b}:out`, 'corner-FL:brake');
    wire(`${v}:out0`, `${b}:in1`);
    applyAct({ op: 'switchPick', id: b, input: 1 });
    expect(brakeSource(st(), 'FL')).toBe(`${v}:0`);
    applyAct({ op: 'switchPick', id: b, input: 0 });
    expect(brakeSource(st(), 'FL')).toBe(had);

    const x = addAero(), a = addSwitch('car');
    applyMode('aero', 'on');
    applyMode({ aeroPart: x }, 'off');
    wire('aero:air', `${a}:in0`);
    wire(`${x}:air`, `${a}:in1`);
    wire(`${a}:out`, 'body:aero');
    applyAct({ op: 'switchPick', id: a, input: 1 });
    expect([st().aero.on, st().aeroParts![0]!.on]).toEqual([false, true]);
    applyAct({ op: 'switchPick', id: a, input: 0 });
    expect([st().aero.on, st().aeroParts![0]!.on]).toEqual([true, false]);
  });

  it('inside a corner: the coilover’s lower end on one arm or the other', () => {
    const id = addSwitch('FL');
    wire('part-lca:pt-dmpArm', `${id}:in0`, 'FL');
    wire(`${id}:out`, 'part-spring:pt-dmpArm', 'FL');
    wire('part-uca:pt-dmpArm', `${id}:in1`, 'FL');
    applyAct({ op: 'switchPick', id, input: 1 });
    expect(st().geom.damperArm).toBe('uca');
    applyAct({ op: 'switchPick', id, input: 0 });
    expect(st().geom.damperArm).toBe('lca');
  });

  it('taking a node out takes its wires off the Switch; the input in use taken away, the other takes over', () => {
    const { r, id } = twoRacks();
    applyAct({ op: 'switchPick', id, input: 1 });
    removeDiffNode(r);
    expect(sw().inputs).toEqual(['steering:steer', null]);
    removeDiffNode(id);
    expect(st().switches).toBeUndefined();
    const again = twoRacks();
    applyWire(graph().edges.find((e) => e.to === again.id && e.toRow === 'in0')!.cut!);
    expect(sw().pick).toBe(1);
    expect(st().steerNodes?.corners?.FL).toBe(again.r);
  });
});

describe('Versions of a node', () => {
  it('an arm: two sets of its points, the one in use edited, switched and saved', () => {
    const v = addVersions('FL', 'part-lca');
    const was = st().geom.points.lcaFwd[1].value;
    applyEdit({ op: 'point', key: 'lcaFwd', axis: 1 }, String(was + 12), 'FL');
    applyAct({ op: 'versionPick', id: v, input: 0 });
    expect(st().geom.points.lcaFwd[1].value).toBe(was);
    const d = file();
    expect(d.versions).toHaveLength(1);
    st().applyDesign(d, null, null);
    applyAct({ op: 'versionPick', id: v, input: 1 });
    expect(st().geom.points.lcaFwd[1].value).toBe(was + 12);
    expect(graph('FL').edges.some((e) => e.from === v && e.to === 'part-lca')).toBe(true);
  });

  it('a corner’s whole design, the body, the coilover, the wheel', () => {
    st().setLink('rearFromFront', false);
    const v = addVersions('car', 'design-RL');
    st().setSuspensionKindFor('RL', 'macpherson');
    applyAct({ op: 'versionPick', id: v, input: 0 });
    expect(resolvedCorner(st(), 'RL').geom.kind ?? 'doubleWishbone').toBe('doubleWishbone');
    expect(resolvedCorner(st(), 'FL').geom.kind ?? 'doubleWishbone').toBe('doubleWishbone');
    applyAct({ op: 'versionPick', id: v, input: 1 });
    expect(resolvedCorner(st(), 'RL').geom.kind).toBe('macpherson');
    const b = addVersions('car', 'body');
    applyEdit({ op: 'vehicle', key: 'mass' }, '900');
    applyAct({ op: 'versionPick', id: b, input: 0 });
    expect(st().vehicle.mass.value).not.toBe(900);
    const c = addVersions('FL', 'part-spring');
    applyEdit({ op: 'spring', key: 'springRate' }, '77', 'FL');
    applyAct({ op: 'versionPick', id: c, input: 0 });
    expect(resolvedCorner(st(), 'FL').spring.springRate.value).not.toBe(77);
    applyAct({ op: 'versionPick', id: c, input: 1 });
    expect(resolvedCorner(st(), 'FL').spring.springRate.value).toBe(77);
  });

  it('a damaged file’s version can’t put anything but values of the same kind in', () => {
    addVersions('car', 'body');
    const raw = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'test')));
    raw.versions[0].values[0] = { mass: 'heavy', cgY: { text: 5, value: 'x' }, wheelbase: [1] };
    const d = importProject(raw).design;
    expect((d.versions![0]!.values[0] as typeof d.vehicle).mass).toEqual(d.vehicle.mass);
    expect((d.versions![0]!.values[0] as typeof d.vehicle).cgY).toEqual(d.vehicle.cgY);
  });
});

describe('The user’s own node groups', () => {
  const shown = () => { const d = pickDesign(st()); return withGroups(placed(nodeGraph(d, 'car'), 'car', d.nodeLayout), d, 'car'); };
  it('two nodes as one, with the sockets that reach outside it; wiring it wires them; opened in place; saved', () => {
    const id = groupNodes('car', ['steering', 'psteer'])!;
    const g = shown(), n = g.nodes.find((x) => x.id === id)!;
    expect(g.nodes.some((x) => x.id === 'steering')).toBe(false);
    expect(n.rows.map((r) => r.id)).toContain('psteer|steer');
    // (The wire between the two is inside.)
    expect(n.rows.map((r) => r.id)).not.toContain('psteer|in');
    expect(g.edges.filter((e) => e.from === id).map((e) => e.to)).toEqual(expect.arrayContaining(['corner-FL', 'corner-FR']));
    expect(realSocket({ node: id, row: 'psteer|steer' })).toEqual({ node: 'psteer', row: 'steer' });
    openGroup(id, true);
    expect(shown().nodes.some((x) => x.id === 'steering')).toBe(true);
    expect(shown().frames.map((f) => f.nodes)).toEqual([['steering', 'psteer']]);
    expect(file().nodeGroups).toEqual(st().nodeGroups);
    ungroupNodes(id);
    expect(st().nodeGroups).toBeUndefined();
    expect(groupNodes('car', ['steering'])).toBeNull();
  });
  it('nodes side by side stay where they were when their group is opened, the others making room for its frame', () => {
    const clear = (g: ReturnType<typeof withGroups>) => {
      const f = g.frames[0]!;
      expect(g.nodes.filter((n) => n.x < f.x + f.w && n.x + nodeWidth(n) > f.x && n.y < f.y + f.h && n.y + nodeHeight(n) > f.y).map((n) => n.id).sort()).toEqual([...f.nodes].sort());
      for (const [i, a] of g.nodes.entries()) for (const b of g.nodes.slice(i + 1)) expect(a.x < b.x + nodeWidth(b) && b.x < a.x + nodeWidth(a) && a.y < b.y + nodeHeight(b) && b.y < a.y + nodeHeight(a), `${a.id} on ${b.id}`).toBe(false);
    };
    for (const ids of [['steering', 'psteer'], ['powertrain', 'mc'], ['corner-FL', 'corner-FR'], ['corner-FR', 'corner-RL']]) {
      const was = graph().nodes;
      const id = groupNodes('car', ids)!;
      openGroup(id, true);
      const g = shown();
      clear(g);
      for (const n of g.nodes.filter((x) => ids.includes(x.id))) { const w = was.find((x) => x.id === n.id)!; expect(n.x).toBe(w.x); expect(Math.abs(n.y - w.y)).toBeLessThan(80); }
      ungroupNodes(id);
      expect(graph().nodes).toEqual(was);
    }
  });
  it('an open group’s frame holds only its own nodes, wherever they were', () => {
    const id = groupNodes('car', ['mc', 'valve', 'abs', 'handbrake'])!;
    openGroup(id, true);
    const g = withGroups(graph(), pickDesign(st()), 'car'), f = g.frames[0]!;
    const within = g.nodes.filter((n) => n.x < f.x + f.w && n.x + nodeWidth(n) > f.x && n.y < f.y + f.h && n.y + nodeHeight(n) > f.y).map((n) => n.id);
    expect(within.sort()).toEqual(['abs', 'handbrake', 'mc', 'valve']);
  });
  it('every edge of a closed group ends on a row that’s there', () => {
    groupNodes('car', ['mc', 'valve', 'abs', 'handbrake']);
    groupNodes('car', ['corner-FL', 'corner-FR', 'axle-front']);
    const g = shown();
    for (const e of g.edges) for (const [n, r] of [[e.from, e.fromRow], [e.to, e.toRow]] as const) expect(g.nodes.find((x) => x.id === n)?.rows.some((x) => x.id === r), `${n}:${r}`).toBe(true);
  });
});

describe('+ Add, and every socket', () => {
  it('in every corner type there is something to add, and what can’t be says why', () => {
    for (const kind of SUSPENSION_KINDS) {
      st().applyDesign(defaultDesign(), null, null);
      st().setSuspensionKindFor('FL', kind);
      const menu = addMenu(pickDesign(st()), 'FL'), items = menu.flatMap((s) => s.items);
      expect(items.filter((i) => !i.off).length, kind).toBeGreaterThan(1);
      for (const i of items) expect(i.hint.length, `${kind} ${i.label}`).toBeGreaterThan(5);
    }
  });
  it('a linkage part in a standard corner: a custom linkage first, if the user says so', async () => {
    const add = () => addMenu(pickDesign(st()), 'FL').flatMap((s) => s.items).find((i) => i.label === 'Arm or link')!.run([0, 0]);
    add(); answerAsk(null); await Promise.resolve(); await Promise.resolve();
    expect(st().geom.custom).toBeUndefined();
    add(); answerAsk(''); await Promise.resolve(); await Promise.resolve();
    expect(st().geom.kind).toBe('custom');
    const n = st().geom.custom!.bodies.length;
    add();
    expect(st().geom.custom!.bodies.length).toBe(n + 1);
  });
  it('the anti-roll bar, the pushrod, a brake and the steering from inside a corner', () => {
    st().setLink('rearFromFront', false);
    const run = (label: string) => addMenu(pickDesign(st()), 'RL').flatMap((s) => s.items).find((i) => i.label === label)!.run([0, 0]);
    run('Pushrod and rocker');
    expect(resolvedCorner(st(), 'RL').geom.springLayout).toBe('rocker');
    st().setShared('rear', { antiRollBar: 'none' });
    run('Anti-roll bar');
    expect(st().shared.rear.antiRollBar).toBe('wheelRate');
    run('Steering');
    expect(st().settings.RL.steered && st().settings.RR.steered).toBe(true);
  });
  it('every socket that can be wired has something to wire it to (one of each node added)', () => {
    addSteerRack(); addAero(); addMotor(); for (const k of ['mc', 'valve', 'abs'] as const) addBrakePart(k);
    st().addTireNode();
    const lonely: string[] = [];
    const levels: NodeLevel[] = ['car', 'FL'];
    for (const kind of ['doubleWishbone', 'macpherson', 'multilink', 'custom'] as const) {
      st().setSuspensionKindFor('FL', kind);
      for (const level of levels) {
        const g = graph(level), s = st();
        const outs = g.nodes.flatMap((n) => n.rows.filter((r) => r.out && r.wire).map((r) => ({ node: n.id, row: r.id })));
        const ins = g.nodes.flatMap((n) => n.rows.filter((r) => r.in && r.wire).map((r) => ({ node: n.id, row: r.id })));
        const ok = (a: { node: string; row: string }, b: { node: string; row: string }) => { const w = wireFor(a, b, s, level); return !('refused' in w) || ('offer' in w && !!w.offer); };
        for (const o of outs) if (!ins.some((i) => ok(o, i)) && !g.edges.some((e) => e.from === o.node && e.fromRow === o.row)) lonely.push(`${kind} ${level} out ${o.node}:${o.row}`);
        for (const i of ins) if (!outs.some((o) => ok(o, i)) && !g.edges.some((e) => e.to === i.node && e.toRow === i.row)) lonely.push(`${kind} ${level} in ${i.node}:${i.row}`);
      }
    }
    expect([...new Set(lonely)]).toEqual([]);
  });
});
