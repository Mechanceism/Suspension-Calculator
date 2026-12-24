// Round 24, Y1 (the user: the hierarchy view "as nodes like blenders node editor … One maybe complex viewer that can
// show every node and settings attatched throughout in one place"; the whole car from the start, flowing down to the
// corners): the node view's graph — the car's level, inside each corner design, the wires, the saved layout.
import { describe, expect, it } from 'vitest';
import { defaultDesign, convertGeometry, type DesignState } from '../src/app/store';
import { nodeGraph, designGroups, placed, layoutKey, jointKind, nodeHeight, type NodeGraph } from '../src/app/nodes/graph';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';
import { serializeProject, importProject } from '../src/app/project';

/** Every wire runs from a row with a socket on the right to a row with a socket on the left, of its kind. */
function expectWired(g: NodeGraph) {
  const ids = new Set(g.nodes.map((n) => n.id));
  expect(ids.size).toBe(g.nodes.length);
  for (const e of g.edges) {
    const from = g.nodes.find((n) => n.id === e.from), to = g.nodes.find((n) => n.id === e.to);
    expect(from, e.id).toBeDefined();
    expect(to, e.id).toBeDefined();
    expect(from!.rows.find((r) => r.id === e.fromRow)?.out, e.id).toBe(e.kind);
    expect(to!.rows.find((r) => r.id === e.toRow)?.in, e.id).toBe(e.kind);
  }
}

const unlinked = (): DesignState => {
  const d = defaultDesign();
  return { ...d, links: { frontPair: false, rearPair: false, rearFromFront: false } };
};

describe('the car’s level', () => {
  it('the body, the systems, each axle, a node per corner (W3), the road; wired as the car is built', () => {
    const d = defaultDesign();
    const g = nodeGraph(d, 'car');
    expectWired(g);
    const ids = g.nodes.map((n) => n.id);
    for (const id of ['body', 'aero', 'tow', 'steering', 'psteer', 'powertrain', 'mc', 'valve', 'handbrake', 'axle-front', 'axle-rear', 'tire-1', 'road']) expect(ids).toContain(id);
    for (const c of ['FL', 'FR', 'RL', 'RR'] as const) {
      const id = `corner-${c}`;
      expect(ids).toContain(id);
      // Opening it opens the design it uses (all four share one by default).
      expect(g.nodes.find((n) => n.id === id)!.opens).toBe('FL');
      // Every corner hangs from the body and stands on the road.
      expect(g.edges.some((e) => e.from === 'body' && e.to === id && e.kind === 'body')).toBe(true);
      expect(g.edges.some((e) => e.from === id && e.to === 'road' && e.kind === 'contact')).toBe(true);
    }
    // Left to right: the body before the corners, the corners before the road.
    const x = (id: string) => g.nodes.find((n) => n.id === id)!.x;
    expect(x('body')).toBeLessThan(x('steering'));
    expect(x('steering')).toBeLessThan(x('corner-FL'));
    expect(x('corner-FL')).toBeLessThan(x('road'));
    // Off: no aero, no trailer — the nodes dim, their sockets and wires still there (the wires faint).
    expect(g.nodes.find((n) => n.id === 'aero')!.off).toBe(true);
    expect(g.edges.filter((e) => e.from === 'aero' || e.from === 'tow').map((e) => [e.toRow, e.off])).toEqual([['aero', true], ['hitch', true]]);
    const body = g.nodes.find((n) => n.id === 'body')!;
    expect(body.rows.filter((r) => r.in).map((r) => r.id)).toEqual(['aero', 'hitch']);
    expect(g.nodes.find((n) => n.id === 'aero')!.rows.some((r) => r.out === 'air')).toBe(true);
    // Turned on: the same wire, no longer faint.
    const on = nodeGraph({ ...unlinked(), aero: { ...unlinked().aero, on: true } }, 'car');
    expect(on.edges.find((e) => e.from === 'aero')!.off).toBeUndefined();
  });

  it('a socket never disappears when its feature is off (the user): every corner keeps steering, bar, drive, brake and link', () => {
    const d = unlinked();
    d.settings = { ...d.settings, RL: { ...d.settings.RL, steered: false, powered: false, brake: 'none' } };
    const g = nodeGraph(d, 'car');
    for (const n of g.nodes.filter((x) => x.id.startsWith('corner-'))) {
      // (W14: one Brake socket — the pedal's line, a handbrake, a steering brake.)
      expect(n.rows.filter((r) => r.in).map((r) => r.id)).toEqual(['body', 'steer', 'bar', 'drive', 'brake', 'grip', 'link']);
    }
    // (W5: the master cylinder always feeds the proportioning valve; the corners' brakes come from the valve, until wired
    // straight — W8: the fronts from its first output, the rears its second; W14: through the ABS module's channels.)
    expect(g.edges.some((e) => e.from === 'mc' && e.to === 'valve' && e.toRow === 'in')).toBe(true);
    expect(g.edges.filter((e) => e.to === 'abs').map((e) => `${e.from}:${e.fromRow}→${e.toRow}`)).toEqual(['valve:out0→ch0', 'valve:out0→ch1', 'valve:out1→ch2', 'valve:out1→ch3']);
    expect(g.edges.filter((e) => e.kind === 'brake' && e.to.startsWith('corner-')).map((e) => `${e.from}:${e.fromRow}→${e.to}`)).toEqual(['abs:ch0→corner-FL', 'abs:ch1→corner-FR', 'abs:ch3→corner-RR', 'handbrake:hand→corner-RR']);
    // (W4: the differentials are nodes the user adds and takes out — here the rear's, which still drives RR; a
    // differential keeps its input and both outputs, wired or not.)
    const diffs = g.nodes.filter((n) => n.id.startsWith('diff-'));
    expect(diffs.map((n) => [n.id, n.title, n.removable])).toEqual([['diff-rear', 'Differential', true]]);
    expect(diffs[0]!.rows.filter((r) => r.in || r.out).map((r) => r.id)).toEqual(['in', 'out0', 'out1']);
    expect(g.edges.filter((e) => e.from === 'diff-rear').map((e) => [e.fromRow, e.to])).toEqual([['out1', 'corner-RR']]);
    // Inside a corner: the car's inputs all kept on "From the car".
    const inside = nodeGraph(d, 'RL');
    expect(inside.nodes.find((n) => n.id === 'in')!.rows.map((r) => r.id)).toEqual(['body', 'steer', 'bar', 'drive', 'brake', 'grip']);
    expect(inside.edges.some((e) => e.kind === 'drive' || e.kind === 'brake' || e.kind === 'steer')).toBe(false);
  });

  it('the steering reaches only the corners wired to it (through the power steering by default); the drive only the powered ones', () => {
    const d = unlinked();
    d.settings = { ...d.settings, FL: { ...d.settings.FL, steered: true, powered: false }, FR: { ...d.settings.FR, steered: true, powered: false }, RL: { ...d.settings.RL, steered: false, powered: true, drive: 'chassis' }, RR: { ...d.settings.RR, steered: false, powered: true, drive: 'chassis' } };
    const g = nodeGraph(d, 'car');
    expectWired(g);
    expect(designGroups(d).map((x) => x.root)).toEqual(['FL', 'FR', 'RL', 'RR']);
    const to = (from: string) => g.edges.filter((e) => e.from === from).map((e) => e.to).sort();
    // (The default: the front corners steer with power steering — through the power steering node.)
    expect(to('steering')).toEqual(['psteer']);
    expect(to('psteer')).toEqual(['corner-FL', 'corner-FR']);
    // (W4: the drive as the settings make it — the motor into the rear differential, its outputs to RL and RR.)
    expect(to('powertrain')).toEqual(['diff-rear']);
    expect(g.edges.filter((e) => e.from === 'powertrain').map((e) => [e.to, !!e.off, e.cut])).toEqual([['diff-rear', false, { op: 'driveCut', to: 'diff-rear' }]]);
    expect(to('diff-rear')).toEqual(['corner-RL', 'corner-RR']);
    expect(g.nodes.some((n) => n.id === 'diff-front')).toBe(false);
    // A hub motor: straight from the powertrain.
    d.settings = { ...d.settings, RL: { ...d.settings.RL, drive: 'hub' }, RR: { ...d.settings.RR, drive: 'hub' } };
    expect(nodeGraph(d, 'car').edges.filter((e) => e.from === 'powertrain' && !e.off).map((e) => e.to).sort()).toEqual(['corner-RL', 'corner-RR']);
  });

  it('four corner nodes, linked ones sharing a design (W3: as a Blender node group used more than once)', () => {
    const d = defaultDesign();
    const both = { ...d, links: { frontPair: true, rearPair: true, rearFromFront: false } };
    expect(designGroups(both).map((x) => [x.root, x.corners, x.title])).toEqual([['FL', ['FL', 'FR'], 'Front, left and right'], ['RL', ['RL', 'RR'], 'Rear, left and right']]);
    const g = nodeGraph(both, 'car');
    const corner = (id: string) => g.nodes.find((n) => n.id === `corner-${id}`)!;
    expect(['FL', 'FR', 'RL', 'RR'].map((c) => [corner(c).opens, corner(c).subtitle?.split(' · ')[0]])).toEqual([['FL', 'Design A'], ['FL', 'Design A'], ['RL', 'Design B'], ['RL', 'Design B']]);
    expect(corner('FR').rows.find((r) => r.id === 'shared')!.text).toBe('FL');
    expect(corner('RL').rows.find((r) => r.id === 'shared')!.text).toBe('RR');
    const all = { ...d, links: { frontPair: true, rearPair: true, rearFromFront: true } };
    expect(designGroups(all).map((x) => x.title)).toEqual(['All four corners']);
    expect(nodeGraph(all, 'car').nodes.filter((n) => n.opens).length).toBe(4);
    expect(nodeGraph(unlinked(), 'car').nodes.find((n) => n.id === 'corner-RR')!.rows.find((r) => r.id === 'shared')!.text).toBe('none (its own)');
  });
});

describe('inside a corner design', () => {
  it('a double wishbone: each part a node, a wire for each joint two parts share, from the chassis out to the wheel', () => {
    const d = unlinked();
    const g = nodeGraph(d, 'FL');
    expectWired(g);
    const parts = g.nodes.filter((n) => n.pick?.component).map((n) => n.pick!.component);
    expect(parts.sort()).toEqual(['chassis', 'lca', 'rack', 'spring', 'tieRod', 'uca', 'upright', 'wheel']);
    const joints = (a: string, b: string) => g.edges.filter((e) => e.from === `part-${a}` && e.to === `part-${b}`).map((e) => [e.fromRow, e.kind]);
    expect(joints('chassis', 'uca')).toEqual([['pt-ucaFwd', 'pivot'], ['pt-ucaAft', 'pivot']]);
    expect(joints('uca', 'upright')).toEqual([['pt-ucaOut', 'ball']]);
    expect(joints('tieRod', 'upright')).toEqual([['pt-trOuter', 'ball']]);
    expect(joints('upright', 'wheel')).toEqual([['pt-wheelCenter', 'hub']]);
    expect(joints('lca', 'spring')).toEqual([['pt-dmpArm', 'mount']]);
    // Every wire runs left to right (the chassis's side first).
    for (const e of g.edges) expect(g.nodes.find((n) => n.id === e.from)!.x).toBeLessThan(g.nodes.find((n) => n.id === e.to)!.x);
    // What reaches the corner from the car, and its contact patch back.
    expect(g.edges.some((e) => e.from === 'in' && e.to === 'part-chassis' && e.kind === 'body')).toBe(true);
    expect(g.edges.some((e) => e.from === 'part-wheel' && e.to === 'out' && e.kind === 'contact')).toBe(true);
    // A point's row carries its coordinates (base units: the view localizes them).
    const ball = g.nodes.find((n) => n.id === 'part-uca')!.rows.find((r) => r.point === 'ucaOut')!;
    expect(ball.text).toMatch(/^-?\d+\.\d \/ -?\d+\.\d \/ -?\d+\.\d mm$/);
  });

  it('a steered corner: the steering reaches its rack; a corner that doesn’t steer has none', () => {
    const d = unlinked();
    d.settings = { ...d.settings, FL: { ...d.settings.FL, steered: true }, RL: { ...d.settings.RL, steered: false } };
    expect(nodeGraph(d, 'FL').edges.some((e) => e.kind === 'steer' && e.to === 'part-rack')).toBe(true);
    expect(nodeGraph(d, 'RL').edges.some((e) => e.kind === 'steer')).toBe(false);
  });

  it('every suspension type builds a wired graph (MacPherson: no upper arm, the strut on the upright)', () => {
    for (const kind of SUSPENSION_KINDS) {
      const d = unlinked();
      const geom = convertGeometry(d.geom, kind);
      const g = nodeGraph({ ...d, geom }, 'FL');
      expectWired(g);
      expect(g.nodes.some((n) => n.pick?.component === 'wheel'), kind).toBe(true);
      if (kind === 'macpherson') {
        expect(g.nodes.some((n) => n.pick?.component === 'uca')).toBe(false);
        expect(g.edges.some((e) => e.from === 'part-spring' && e.to === 'part-upright' && e.fromRow === 'pt-dmpArm')).toBe(true);
      }
      if (kind === 'custom') expect(g.nodes.some((n) => n.id === 'linkage')).toBe(true);
    }
  });

  it('joint kinds; a node’s height grows with its rows', () => {
    expect([jointKind('ucaFwd'), jointKind('lcaOut'), jointKind('dmpChassis'), jointKind('wheelCenter')]).toEqual(['pivot', 'ball', 'mount', 'hub']);
    expect(nodeHeight({ rows: [{ id: 'a', label: 'a' }, { id: 'b', label: 'b' }] })).toBeGreaterThan(nodeHeight({ rows: [{ id: 'a', label: 'a' }] }));
  });
});

describe('the layout', () => {
  it('a dragged node stays where it was left (per level); the others where the layout puts them', () => {
    const d = defaultDesign();
    const g = nodeGraph(d, 'car');
    const moved = placed(g, 'car', { [layoutKey('car', 'body')]: [-500, 40], [layoutKey('FL', 'body')]: [9, 9] });
    expect(moved.nodes.find((n) => n.id === 'body')).toMatchObject({ x: -500, y: 40 });
    expect(moved.nodes.find((n) => n.id === 'road')).toMatchObject({ x: g.nodes.find((n) => n.id === 'road')!.x });
    expect(layoutKey('FL', 'part-uca')).toBe('FL/part-uca');
  });

  it('saved with the project (format 79); older files have none, quietly', () => {
    const trip = (f: unknown) => importProject(JSON.parse(JSON.stringify(f)));
    const d = { ...defaultDesign(), nodeLayout: { 'car/body': [-120.4, 33.6] as [number, number], 'FL/part-uca': [400, 80] as [number, number] } };
    const back = trip(serializeProject(d as never, 'P'));
    expect(back.design.nodeLayout).toEqual({ 'car/body': [-120, 34], 'FL/part-uca': [400, 80] });
    const plain = JSON.parse(JSON.stringify(serializeProject(defaultDesign() as never, 'P')));
    expect(plain.nodeLayout).toBeUndefined();
    plain.formatVersion = 78;
    const old = trip(plain);
    expect(old.design.nodeLayout).toBeUndefined();
    expect(old.warnings).toContain('Upgraded from file format 78 to 79.');
  });
});
