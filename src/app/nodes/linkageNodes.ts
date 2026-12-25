/**
 * Round 28, C3: a custom linkage in nodes. Inside a custom corner each body is a node — the frame, the steering rack
 * and the knuckle always there, and each body of its own — and each joint a wire between the two bodies it joins,
 * its kind (ball, hinge, rod, slide and turn, slider) chosen on the wire (its right-click menu), its points typed on
 * the rows. A joint is added by wiring two bodies' *New joint* sockets (a rod to start), taken away as any wire is; a
 * body is added from the Add menu and taken out with its ✕. The coilover's lower end goes on a body by wiring it, as
 * on the other types (C1). The freedom count and what's wrong are on the Linkage node, live.
 */
import { customFreedom, customOrigin, customProblems, movingBodies, type CustomJoint, type CustomJointKind, type CustomLinkage } from '../../core/suspension/customLinkage';
import { vec3, distance, type Vec3 } from '../../core/math/vec3';
import type { CornerId } from '../../core/vehicle/vehicle';
import type { Field, PointKey } from '../store';

export const JOINT_KINDS: CustomJointKind[] = ['ball', 'hinge', 'rod', 'cylinder', 'slider'];
export const JOINT_KIND_LABEL: Record<CustomJointKind, string> = {
  ball: 'Ball joint', hinge: 'Hinge / bushing', rod: 'Rod (two ball ends)', cylinder: 'Slide and turn', slider: 'Slide only',
};
export const JOINT_KIND_HINT: Record<CustomJointKind, string> = {
  ball: 'The two bodies share a point and turn freely about it (3 constraints)',
  hinge: 'The two bodies turn about a common axis through two points, like a pivot bushing (5 constraints)',
  rod: 'A fixed-length link with ball joints at its ends (1 constraint)',
  cylinder: 'The two bodies slide along and turn about a common axis, like a strut tube (4 constraints)',
  slider: 'The two bodies only slide along a common axis, without turning (5 constraints)',
};

const FIXED = ['chassis', 'rack'];
const CORNER = '(FL|FR|RL|RR)';

/** The node a body of a custom linkage is. */
export const bodyNode = (root: CornerId, body: string) =>
  body === 'chassis' ? 'part-chassis' : body === 'rack' ? 'part-rack' : body === 'upright' ? 'part-upright' : `body-${root}-${body}`;
/** A body node added by the user (`body-<corner>-<id>`). */
export const isBodyNode = (node: string) => new RegExp(`^body-${CORNER}-`).test(node);
/** The body a node is (null: not a body). */
export function bodyOfNode(node: string): string | null {
  if (node === 'part-chassis') return 'chassis';
  if (node === 'part-rack') return 'rack';
  if (node === 'part-upright') return 'upright';
  return new RegExp(`^body-${CORNER}-(.+)$`).exec(node)?.[2] ?? null;
}
export const cornerOfBodyNode = (node: string) => (new RegExp(`^body-${CORNER}-`).exec(node)?.[1] ?? null) as CornerId | null;

/** Left to right: the frame and the steering, the bodies, the knuckle (a wire goes left to right). */
const depthOf = (body: string) => (FIXED.includes(body) ? 0 : body === 'upright' ? 2 : 1);

export const bodyName = (c: CustomLinkage, body: string) =>
  body === 'chassis' ? 'Frame' : body === 'rack' ? 'Steering rack' : body === 'upright' ? 'Knuckle (wheel)' : c.bodies.find((b) => b.id === body)?.name ?? body;

/** What a row's joint point changes. */
export type JointEdit = { op: 'joint'; id: string; end: 'p' | 'q'; axis: 0 | 1 | 2 };

/** The socket colour a joint's wire is. */
export const jointSocket = (k: CustomJointKind) => (k === 'ball' ? 'ball' : k === 'hinge' ? 'pivot' : k === 'rod' ? 'link' : 'mount') as 'ball' | 'pivot' | 'link' | 'mount';

const field = (v: number): Field => ({ text: String(Number(v.toFixed(3))), value: v });
const xyzOf = (v: Vec3) => [v.x, v.y, v.z];

/** A row of a body node (the graph's own shape, kept loose here). */
export interface LinkRow {
  id: string; label: string; text?: string; in?: string; out?: string; wire?: boolean; hint?: string;
  inputs?: { field: Field; unit: string; to: JointEdit; title?: string }[];
}

const pointInputs = (j: CustomJoint, end: 'p' | 'q'): LinkRow['inputs'] =>
  xyzOf(end === 'p' ? j.p : j.q!).map((v, axis) => ({ field: field(v), unit: 'mm', to: { op: 'joint', id: j.id, end, axis: axis as 0 | 1 | 2 }, title: 'XYZ'[axis]! }));

/** The rows a body's node has for the linkage: each joint on it, its New joint socket. */
export function bodyRows(c: CustomLinkage, body: string): LinkRow[] {
  const rows: LinkRow[] = [];
  for (const j of c.joints) {
    if (j.a !== body && j.b !== body) continue;
    const other = j.a === body ? j.b : j.a;
    // (The wire goes left to right: from the body nearer the frame.)
    const src = depthOf(j.a) <= depthOf(j.b) ? j.a : j.b;
    const socket = { [src === body ? 'out' : 'in']: jointSocket(j.kind), wire: true, hint: `${JOINT_KIND_LABEL[j.kind]} to ${bodyName(c, other)}: right-click the wire to change its kind or take it away` };
    const kindText = JOINT_KIND_LABEL[j.kind];
    if (j.kind === 'rod') {
      rows.push({ id: `j-${j.id}`, label: `${j.name} (end)`, ...socket, inputs: pointInputs(j, j.a === body ? 'p' : 'q') });
    } else if (j.a === body) {
      rows.push({ id: `j-${j.id}`, label: `${j.name} · ${kindText}`, ...socket, inputs: pointInputs(j, 'p') });
      if (j.kind !== 'ball' && j.q) rows.push({ id: `j-${j.id}-q`, label: 'its axis, point 2', inputs: pointInputs(j, 'q') });
    } else {
      rows.push({ id: `j-${j.id}`, label: `${j.name} · ${kindText}`, text: `its points on ${bodyName(c, other)}`, ...socket });
    }
  }
  rows.push({ id: 'join', label: 'New joint', in: 'ball', out: 'ball', wire: true, hint: 'Drag from here to another body’s New joint to join them (a rod to start: right-click its wire to change its kind)' });
  return rows;
}

/** The joints' wires (each with its kind, for the wire's menu). */
export function jointWires(c: CustomLinkage, root: CornerId) {
  return c.joints.filter((j) => j.a !== j.b).map((j) => {
    const [s, t] = depthOf(j.a) <= depthOf(j.b) ? [j.a, j.b] : [j.b, j.a];
    return { from: bodyNode(root, s), to: bodyNode(root, t), row: `j-${j.id}`, kind: jointSocket(j.kind), joint: { corner: root, id: j.id, kind: j.kind } };
  });
}

/** The Linkage node's rows: its bodies and joints, the free motions, what's wrong. */
export function linkageRows(c: CustomLinkage): { id: string; label: string; text: string; wrap?: boolean }[] {
  const problems = customProblems(c);
  const f = customFreedom(c);
  return [
    { id: 'bodies', label: 'Bodies', text: String(c.bodies.length) },
    { id: 'joints', label: 'Joints', text: String(c.joints.length) },
    { id: 'free', label: 'Free motions', text: problems.length ? `${f} (needs 1)` : `✓ ${f} (the travel)` },
    ...problems.map((p, i) => ({ id: `problem-${i}`, label: '⚠', text: p, wrap: true })),
  ];
}

export type LinkageOp =
  | { op: 'linkJoin'; corner: CornerId; a: string; b: string }
  | { op: 'linkUnjoin'; corner: CornerId; joint: string }
  | { op: 'linkKind'; corner: CornerId; joint: string; kind: CustomJointKind }
  | { op: 'linkDamper'; corner: CornerId; body: string };

/**
 * What a wire drawn inside a custom corner does (null: it isn't the linkage's): two bodies' New joint sockets, or a
 * body's coilover socket to the coilover's lower end.
 */
export function linkageWire(from: { node: string; row: string }, to: { node: string; row: string }, c: CustomLinkage, root: CornerId): LinkageOp | { refused: string } | null {
  const a = bodyOfNode(from.node), b = bodyOfNode(to.node);
  if (from.row === 'join' && to.row === 'join') {
    if (!a || !b) return { refused: 'A joint joins two bodies.' };
    if (a === b) return { refused: 'A joint joins two different bodies.' };
    if (FIXED.includes(a) && FIXED.includes(b)) return { refused: 'The frame and the steering rack don’t move against each other: join a moving body to one of them.' };
    return { op: 'linkJoin', corner: root, a, b };
  }
  if (from.row === 'pt-dmpArm' && to.node === 'part-spring' && to.row === 'pt-dmpArm') {
    if (!a || FIXED.includes(a)) return { refused: 'The coilover’s lower end goes on a moving body (the knuckle or a body of the linkage).' };
    if (!movingBodies(c).includes(a)) return { refused: 'That body isn’t in this linkage.' };
    return { op: 'linkDamper', corner: root, body: a };
  }
  return null;
}

const newId = (prefix: string, taken: string[]) => { let n = 1; while (taken.includes(`${prefix}${n}`)) n++; return `${prefix}${n}`; };

/** A rod between two bodies, from one's middle to the other's (150 mm inboard when they coincide). */
export function joined(c: CustomLinkage, a: string, b: string, wheelCenter: Vec3): CustomLinkage {
  const p = customOrigin(c, a, wheelCenter);
  let q = customOrigin(c, b, wheelCenter);
  if (distance(p, q) < 1) q = vec3(q.x - 150, q.y, q.z);
  const id = newId('j', c.joints.map((j) => j.id));
  return { ...c, joints: [...c.joints, { id, kind: 'rod', name: `Rod ${id}`, a, b, p, q }] };
}

/** A joint of another kind (a second point made for it when it needs an axis). */
export function withKind(c: CustomLinkage, joint: string, kind: CustomJointKind): CustomLinkage {
  return { ...c, joints: c.joints.map((j) => (j.id === joint ? { ...j, kind, ...(kind !== 'ball' && !j.q ? { q: { ...j.p, z: j.p.z - 150 } } : {}) } : j)) };
}

export const withoutJoint = (c: CustomLinkage, joint: string): CustomLinkage => ({ ...c, joints: c.joints.filter((j) => j.id !== joint) });

/** A body of its own added (unjoined: the Linkage node says so until it's wired). */
export function withBody(c: CustomLinkage): { c: CustomLinkage; id: string } {
  const id = newId('b', c.bodies.map((b) => b.id));
  return { c: { ...c, bodies: [...c.bodies, { id, name: `Body ${c.bodies.length + 1}` }] }, id };
}

/** A body taken out, with its joints (the coilover back on the knuckle if it was on it). */
export const withoutBody = (c: CustomLinkage, body: string): CustomLinkage => ({
  ...c,
  bodies: c.bodies.filter((b) => b.id !== body),
  joints: c.joints.filter((j) => j.a !== body && j.b !== body),
  ...(c.damperBody === body ? { damperBody: 'upright' } : {}),
});

/** The point a coilover lower end row edits (its corner's). */
export const DAMPER_POINT: PointKey = 'dmpArm';
