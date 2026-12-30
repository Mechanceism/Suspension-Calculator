// 2026-12-30 (the user: "What happened to the expanding nodes ability?"): the corners expanded among the car's nodes.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, resolvedCorner } from '../src/app/store';
import { nodeGraph, nodeHeight, nodeWidth, placed, type GraphNode, type WireOp } from '../src/app/nodes/graph';
import { applyWire, applyEdit, addSecond, colorNodes, expandCorner, groupNodes, openGroup, removeDiffNode, ungroupCorner, ungroupNodes } from '../src/app/nodes/edits';
import { inkOn, NODE_PALETTE } from '../src/app/nodes/nodeColors';
import { wireInfo } from '../src/app/nodes/wireInfo';
import { withGroups } from '../src/app/nodes/nodeGroups';
import { cardKey, frameId, originKey, reached, splitNode, wireShown, withCorners } from '../src/app/nodes/cornerExpand';
import { mountOn } from '../src/app/nodes/mounts';
import { serializeProject, importProject } from '../src/app/project';
import { SUSPENSION_KINDS } from '../src/core/suspension/doubleWishbone';

beforeEach(() => { useApp.getState().applyDesign(defaultDesign(), null, null); });
const st = () => useApp.getState();
const shown = () => { const d = pickDesign(st()); return withCorners(withGroups(placed(nodeGraph(d, 'car'), 'car', d.nodeLayout), d, 'car'), d); };
const sock = (s: string) => ({ node: s.split(':')[0]!, row: s.split(':')[1]! });
const tryWire = (a: string, b: string) => wireShown(sock(a), sock(b), st());
const over = (a: GraphNode, b: GraphNode) => a.x < b.x + nodeWidth(b) && b.x < a.x + nodeWidth(a) && a.y < b.y + nodeHeight(b) && b.y < a.y + nodeHeight(a);
const clear = (g: ReturnType<typeof shown>) => {
  for (const [i, a] of g.nodes.entries()) for (const b of g.nodes.slice(i + 1)) expect(over(a, b), `${a.id} on ${b.id}`).toBe(false);
};
/** Every wire has both its sockets. */
const whole = (g: ReturnType<typeof shown>) => {
  const row = (n: string, r: string) => g.nodes.find((x) => x.id === n)?.rows.find((x) => x.id === r);
  for (const e of g.edges) {
    expect(row(e.from, e.fromRow)?.out, `${e.id}: from`).toBeTruthy();
    expect(row(e.to, e.toRow)?.in, `${e.id}: to`).toBeTruthy();
  }
  expect(new Set(g.nodes.map((n) => n.id)).size).toBe(g.nodes.length);
  expect(new Set(g.edges.map((e) => e.id)).size).toBe(g.edges.length);
};

describe('A corner expanded among the car’s nodes', () => {
  it('its parts stand beside its node in a frame, wired from it, and its wheel to the road; the rest is as it was', () => {
    const before = shown();
    expandCorner(['FL'], true);
    const g = shown();
    const page = nodeGraph(pickDesign(st()), 'FL').nodes.filter((n) => n.id !== 'in' && n.id !== 'out').map((n) => `FL~${n.id}`);
    expect(g.nodes.map((n) => n.id).sort()).toEqual([...before.nodes.map((n) => n.id), ...page].sort());
    const e = g.edges.map((x) => `${x.from}:${x.fromRow}>${x.to}:${x.toRow}`);
    expect(e).toEqual(expect.arrayContaining(['psteer:steer>corner-FL:steer', 'corner-FL:steer>FL~part-rack:in-steer', 'corner-FL:brake>FL~part-upright:in-brake', 'FL~part-wheel:contact>road:contact', 'corner-FR:contact>road:contact']));
    expect(e).not.toContain('corner-FL:contact>road:contact');
    expect(g.frames.map((f) => [f.id, f.corner])).toEqual([[frameId('FL'), 'FL']]);
    expect(g.frames[0]!.name).toMatch(/^Front left · Design A · /);
    // (Its parts are the corner's: picking or typing on them is on it.)
    expect(g.nodes.filter((n) => splitNode(n.id).corner).every((n) => !n.pick || n.pick.corner === 'FL')).toBe(true);
    whole(g); clear(g);
    expandCorner(['FL'], false);
    expect(shown()).toEqual(before);
    expect(st().openCorners).toBeUndefined();
  });

  it('every type, one corner or all four: no node on another, nothing else in a frame, every wire whole', () => {
    for (const kind of SUSPENSION_KINDS) {
      st().applyDesign(defaultDesign(), null, null);
      st().setSuspensionKind(kind);
      for (const which of [['RL'], ['FL', 'FR', 'RL', 'RR']] as const) {
        expandCorner([...which], true);
        const g = shown();
        whole(g); clear(g);
        for (const f of g.frames) {
          const within = g.nodes.filter((n) => n.x < f.x + f.w && n.x + nodeWidth(n) > f.x && n.y < f.y + f.h && n.y + nodeHeight(n) > f.y).map((n) => n.id);
          expect(within.sort(), `${kind} ${f.id}`).toEqual([...f.nodes].sort());
        }
      }
    }
  });

  it('a wire between its parts does what it does on its page; from the car onto a part, what it does on the corner', () => {
    expandCorner(['FL', 'RR'], true);
    // (The brake moved inboard by a wire from the corner's own node.)
    const w = tryWire('corner-FL:brake', 'FL~part-chassis:in-brake');
    expect(w).toMatchObject({ op: 'mount', mount: 'brake', on: 'chassis' });
    applyWire(w as WireOp);
    expect(mountOn(st(), 'FL', 'brake')).toBe('chassis');
    expect(shown().edges.map((x) => `${x.from}:${x.fromRow}>${x.to}:${x.toRow}`)).toContain('corner-FL:brake>FL~part-chassis:in-brake');
    expect(tryWire('steering:steer', 'FL~part-rack:in-steer')).toMatchObject({ op: 'steer', corner: 'FL', via: 'direct' });
    expect(reached(sock('steering:steer'), sock('corner-FR:steer'))).toMatchObject({ level: 'car' });
    // Refused, with why: to another corner's parts, from a part to the car, from the node's right side to the car.
    for (const [a, b] of [['FL~part-lca:pt-dmpArm', 'RR~part-spring:pt-dmpArm'], ['FL~part-lca:pt-dmpArm', 'corner-FR:steer'], ['corner-FL:steer', 'corner-FR:steer'], ['corner-FL:brake', 'RR~part-chassis:in-brake'], ['mc:brake', 'FL~part-upright:in-brake']] as const) {
      expect((tryWire(a, b) as { refused: string }).refused, `${a} to ${b}`).toBeTruthy();
    }
    expect(tryWire('corner-FL:link', 'corner-FR:link')).not.toEqual(tryWire('corner-FL:steer', 'corner-FR:link'));
  });

  it('a value typed there is the corner’s design’s; a part taken out is taken from it', () => {
    expandCorner(['RR'], true);
    const n = shown().nodes.find((x) => x.id === 'RR~part-spring')!;
    applyEdit(n.rows.find((r) => r.id === 'springRate')!.inputs![0]!.to, '77', n.pick!.corner);
    expect(resolvedCorner(st(), 'RR').spring.springRate.value).toBe(77);
    addSecond('RR', 'coilover');
    expect(shown().nodes.some((x) => x.id === 'RR~part-second')).toBe(true);
    removeDiffNode('RR~part-second');
    expect(resolvedCorner(st(), 'RR').geom.second).toBeFalsy();
  });

  it('where the user puts it is kept, and forgotten when it is closed; the parts keep their places on their page', () => {
    expandCorner(['FL'], true);
    const g = shown(), card = g.nodes.find((n) => n.id === 'corner-FL')!, o = g.origins.FL!;
    useApp.setState({ nodeLayout: { [cardKey('FL')]: [card.x + 500, card.y - 300], [originKey('FL')]: [o[0] + 500, o[1] - 300] } });
    const m = shown();
    for (const n of m.nodes.filter((x) => x.id === 'corner-FL' || splitNode(x.id).corner)) {
      const was = g.nodes.find((x) => x.id === n.id)!;
      expect([Math.round(n.x - was.x), Math.round(n.y - was.y)]).toEqual([500, -300]);
    }
    useApp.setState({ nodeLayout: { ...st().nodeLayout, 'FL/part-spring': [1234, 56] } });
    const s = shown().nodes.find((n) => n.id === 'FL~part-spring')!;
    expect([s.x, s.y]).toEqual([1234 + o[0] + 500, 56 + o[1] - 300]);
    expandCorner(['FL'], false);
    expect(st().nodeLayout).toEqual({ 'FL/part-spring': [1234, 56] });
  });

  it('a group made of its parts, and a corner that is in a closed group', () => {
    expandCorner(['FL'], true);
    const id = groupNodes('FL', ['part-uca', 'part-lca'])!;
    let g = shown();
    expect(g.nodes.some((n) => n.id === `FL~${id}`)).toBe(true);
    whole(g);
    openGroup(`FL~${id}`, true);
    g = shown();
    expect(g.frames.map((f) => f.id)).toEqual([frameId('FL'), `FL~${id}`]);
    whole(g);
    const car = groupNodes('car', ['corner-FL', 'corner-FR'])!;
    g = shown();
    expect(g.nodes.some((n) => n.id === car)).toBe(true);
    expect(g.nodes.some((n) => splitNode(n.id).corner)).toBe(false);
  });

  it('saved with the project; anything else in a file is left out', () => {
    expandCorner(['RR', 'FL'], true);
    const raw = JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'test')));
    expect(importProject(raw).design.openCorners).toEqual(['FL', 'RR']);
    raw.openCorners = ['XX', 3];
    expect(importProject(raw).design.openCorners).toBeUndefined();
  });
});

const wires = (g: ReturnType<typeof shown>) => g.edges.map((x) => `${x.from}:${x.fromRow}>${x.to}:${x.toRow}`);

describe('A corner ungrouped (the user: “make the corner nodes considered groups so I could "ungroup"”)', () => {
  it('no frame: the car’s wires go straight to its parts, which say their corner; grouped again it is as before', () => {
    const before = shown();
    ungroupCorner(['FL']);
    const g = shown(), e = wires(g);
    expect(g.frames).toEqual([]);
    expect(e).toEqual(expect.arrayContaining(['body:chassis>FL~part-chassis:in-body', 'psteer:steer>FL~part-rack:in-steer', 'abs:ch0>FL~part-upright:in-brake', 'axle-front:bar>FL~part-lca:in-bar', 'tire-1:grip>FL~part-wheel:in-grip', 'FL~part-wheel:contact>road:contact']));
    expect(e.filter((x) => x.includes('corner-FL:'))).toEqual(e.filter((x) => /corner-FL:(link|version)/.test(x)));
    const left = g.nodes.find((n) => n.id === 'corner-FL')!;
    expect(left.loose).toBe(true);
    expect(left.rows.map((r) => r.id)).toEqual(expect.arrayContaining(['kind', 'shared', 'link']));
    expect(left.rows.some((r) => ['steer', 'brake', 'drive', 'contact'].includes(r.id))).toBe(false);
    expect(g.nodes.filter((n) => n.id.startsWith('FL~')).every((n) => n.tag === 'FL')).toBe(true);
    whole(g); clear(g);
    expandCorner(['FL'], false);
    expect(shown()).toEqual(before);
    expect(st().looseCorners).toBeUndefined();
  });

  it('from expanded, its parts stay where they are', () => {
    expandCorner(['FL'], true);
    const at = new Map(shown().nodes.map((n) => [n.id, [n.x, n.y]]));
    ungroupCorner(['FL']);
    for (const n of shown().nodes) expect([n.x, n.y], n.id).toEqual(at.get(n.id));
  });

  it('every type, one corner or all four: no node on another, every wire whole, each of the car’s wires still there', () => {
    for (const kind of SUSPENSION_KINDS) {
      st().applyDesign(defaultDesign(), null, null);
      st().setSuspensionKind(kind);
      const car = nodeGraph(pickDesign(st()), 'car').edges;
      for (const which of [['RL'], ['FL', 'FR', 'RL', 'RR']] as const) {
        ungroupCorner([...which]);
        const g = shown();
        whole(g); clear(g);
        for (const e of car) expect(g.edges.some((x) => x.id === e.id && JSON.stringify(x.cut) === JSON.stringify(e.cut)), `${kind} ${e.id}`).toBe(true);
      }
    }
  });

  it('wires drawn to its parts do what they did on its node; its brake line or bar on another part moves it there', () => {
    ungroupCorner(['FL']);
    for (const [a, b, on] of [['steering:steer', 'FL~part-rack:in-steer', 'steer'], ['mc:brake', 'FL~part-upright:in-brake', 'brake'], ['tire-1:grip', 'FL~part-wheel:in-grip', 'grip'], ['powertrain:drive', 'FL~part-upright:in-drive', 'drive']] as const) {
      expect(tryWire(a, b), b).toEqual(tryWire(a, `corner-FL:${on}`));
      expect(shown().nodes.find((n) => n.id === b.split(':')[0])!.rows.find((r) => r.id === b.split(':')[1])!.wire, b).toBe(true);
    }
    // (A corner that doesn't steer: its rack's socket is there to wire.)
    const cut = shown().edges.find((x) => x.to === 'FL~part-rack' && x.toRow === 'in-steer')!.cut!;
    applyWire(cut);
    expect(st().settings.FL.steered).toBe(false);
    whole(shown());
    const g = shown(), rack = g.nodes.find((n) => n.id === 'FL~part-rack');
    expect(rack ? rack.rows.some((r) => r.id === 'in-steer' && r.wire) : g.nodes.find((n) => n.id === 'corner-FL')!.rows.some((r) => r.id === 'steer' && r.wire)).toBe(true);
    const w = tryWire('abs:ch0', 'FL~part-chassis:in-brake');
    expect(w).toMatchObject({ op: 'mount', mount: 'brake', on: 'chassis' });
    applyWire(w as WireOp);
    expect(wires(shown())).toContain('abs:ch0>FL~part-chassis:in-brake');
    expect(tryWire('axle-front:bar', 'FL~part-uca:in-bar')).toMatchObject({ op: 'mount', mount: 'bar', on: 'uca' });
    expect(tryWire('axle-rear:bar', 'FL~part-uca:in-bar')).toHaveProperty('refused');
    expect(tryWire('steering:steer', 'FL~part-upright:in-brake')).toHaveProperty('refused');
  });

  it('its parts can be put in groups of the user’s, closed or open, and it’s saved with the project', () => {
    ungroupCorner(['FL', 'RR']);
    const id = groupNodes('FL', ['part-uca', 'part-lca', 'part-upright'])!;
    whole(shown()); expect(shown().nodes.some((n) => n.id === `FL~${id}`)).toBe(true);
    expect(tryWire('mc:brake', `FL~${id}:part-upright|in-brake`)).toMatchObject({ op: 'brake', corner: 'FL' });
    openGroup(id, true); whole(shown());
    colorNodes(['car/corner-FL', `FL/${id}`], '#D9534F');
    const back = importProject(JSON.parse(JSON.stringify(serializeProject(pickDesign(st()), 'x')))).design;
    expect(back.looseCorners).toEqual(['FL', 'RR']); expect(back.openCorners).toEqual(['FL', 'RR']);
    expect(back.nodeColors).toEqual({ 'car/corner-FL': '#d9534f', [`FL/${id}`]: '#d9534f' });
    // (Taken apart: its color goes with it.)
    ungroupNodes(id);
    expect(st().nodeColors).toEqual({ 'car/corner-FL': '#d9534f' });
    colorNodes(['car/corner-FL'], null);
    expect(st().nodeColors).toBeUndefined();
  });

  it('the text on every color offered reads (WCAG 4.5:1)', () => {
    const L = (c: string) => [1, 3, 5].map((i) => { const v = parseInt(c.slice(i, i + 2), 16) / 255; return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }).reduce((a, v, i) => a + v * [0.2126, 0.7152, 0.0722][i]!, 0);
    for (const [name, c] of NODE_PALETTE) { const a = L(c), b = L(inkOn(c)); expect((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05), name).toBeGreaterThan(4.5); }
  });

  it('every wire says what it is, and why when it can’t be taken away', () => {
    ungroupCorner(['FL']); expandCorner(['RR'], true);
    const g = shown(), d = pickDesign(st());
    for (const e of g.edges) {
      const i = wireInfo(e, g, d, 'car');
      expect(i.what, e.id).not.toMatch(/\?|undefined/);
      expect(!!i.why, e.id).toBe(!e.cut);
    }
    expect(wireInfo(g.edges.find((e) => e.id.startsWith('RR~part-chassis'))!, g, d, 'car').custom).toBe('RR');
  });
});
