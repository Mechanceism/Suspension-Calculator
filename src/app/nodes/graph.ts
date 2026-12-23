/**
 * Round 24, Y1: the node view's graph, worked out from the design (no drawing here, so it can be tested).
 *
 * Two levels, as Blender's node groups: the car (the body, the systems that feed the corners, each axle's shared
 * parts, the tires' grip, a group node per corner design and the road), and inside each group node that design's
 * parts. A wire is a real connection: inside a corner, each joint two parts share (a pivot, a ball joint, a mount,
 * the hub); on the car, what reaches a corner (the body it hangs from, the steering, the bar, the drive, the brakes,
 * the tires' grip) and its contact patch on the road. Linked corners share one design, so they show as one group.
 *
 * Values are written in base units (mm, kg, N/mm…): the view puts them in the display units.
 */
import {
  resolvedCorner, rootOf, type CornerDesign, type DesignState, type ComponentId, type PointKey, type Axle,
} from '../store';
import { componentDefs, pointLabel } from '../components';
import { SUSPENSION_LABELS } from '../../core/suspension/doubleWishbone';
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';

/** What a socket carries (its colour): a joint's kind inside a corner, or what reaches a corner on the car. */
export type SocketKind = 'pivot' | 'ball' | 'mount' | 'hub' | 'body' | 'steer' | 'drive' | 'brake' | 'bar' | 'grip' | 'contact' | 'link' | 'air' | 'hitch';

export interface NodeRow {
  /** Unique within its node (a socket's id). */
  id: string;
  label: string;
  /** Its value, in base units (the view localizes it). */
  text?: string;
  /** A socket on the left (something reaches the node here) or the right (it goes on from here). */
  in?: SocketKind;
  out?: SocketKind;
  /** The hardpoint this row is (picked with it). */
  point?: PointKey;
}

/** What a node is (its header colour): a part of a corner, or one of the car's. */
export type NodeTone = ComponentId | 'body' | 'system' | 'axle' | 'grip' | 'group' | 'road' | 'groupIo' | 'linkage';

export interface GraphNode {
  id: string;
  tone: NodeTone;
  title: string;
  subtitle?: string;
  rows: NodeRow[];
  /** Where the layout puts it (the view may have it where the user dragged it). */
  x: number;
  y: number;
  /** Turned off in the design (drawn dim). */
  off?: boolean;
  /** Picking it: the part and the corner it is on. */
  pick?: { corner: CornerId; component?: ComponentId };
  /** A group node: the corner design it opens. */
  opens?: CornerId;
}

export interface GraphEdge {
  id: string;
  from: string;
  fromRow: string;
  to: string;
  toRow: string;
  kind: SocketKind;
}

export interface NodeGraph { nodes: GraphNode[]; edges: GraphEdge[] }

/** The car, or inside a corner design (its root corner). */
export type NodeLevel = 'car' | CornerId;

/** A corner design and the corners that use it. */
export interface DesignGroup { root: CornerId; corners: CornerId[]; title: string }

/** The room between columns (for the wires) and between nodes in a column. */
const COL_GAP = 90;
const GAP = 28;
/** About how tall a node is (its header and rows), for stacking a column. */
export const nodeHeight = (n: Pick<GraphNode, 'rows' | 'subtitle'>) => 34 + (n.subtitle ? 16 : 0) + n.rows.length * 24 + 8;
/** About how wide a node is drawn (its widest row or title; 12 px text), between its least and most width. */
export const nodeWidth = (n: Pick<GraphNode, 'rows' | 'title' | 'subtitle'>) => Math.min(340, Math.max(230,
  24 + 7.2 * n.title.length, 24 + 6 * (n.subtitle?.length ?? 0),
  ...n.rows.map((r) => 34 + 6.4 * r.label.length + (r.text ? 6.6 * r.text.length : 0))));

const f1 = (v: number) => (Math.abs(v) < 0.05 ? 0 : v).toFixed(1);
const f0 = (v: number) => (Math.abs(v) < 0.5 ? 0 : v).toFixed(0);
const xyz = (p: [{ value: number }, { value: number }, { value: number }]) => `${f1(p[0].value)} / ${f1(p[1].value)} / ${f1(p[2].value)} mm`;

const GROUP_NAMES: Record<string, string> = {
  'FL,FR,RL,RR': 'All four corners', 'FL,FR': 'Front, left and right', 'RL,RR': 'Rear, left and right',
  'FL,RL': 'Left side', 'FR,RR': 'Right side', 'FL,RR': 'Front left and rear right', 'FR,RL': 'Front right and rear left',
  'FL,FR,RL': 'Front and rear left', 'FL,FR,RR': 'Front and rear right', 'FL,RL,RR': 'Front left and the rear', 'FR,RL,RR': 'Front right and the rear',
};
const ONE_NAME: Record<CornerId, string> = { FL: 'Front left', FR: 'Front right', RL: 'Rear left', RR: 'Rear right' };

/** The corner designs, in corner order: linked corners share one (dimension links, as the Corner tab). */
export function designGroups(d: DesignState): DesignGroup[] {
  const roots = [...new Set(CORNER_IDS.map((id) => rootOf(id, d.links)))];
  return roots.map((root) => {
    const corners = CORNER_IDS.filter((id) => rootOf(id, d.links) === root);
    return { root, corners, title: corners.length === 1 ? ONE_NAME[corners[0]!] : GROUP_NAMES[corners.join(',')] ?? corners.join(', ') };
  });
}

/** The short name of a suspension type (before any bracket). */
const kindName = (c: CornerDesign) => SUSPENSION_LABELS[c.geom.kind ?? 'doubleWishbone'].replace(/\s*\(.*$/, '');
/** The suspension type a corner design is (short). */
export const designTypeName = (d: DesignState, root: CornerId) => kindName(resolvedCorner(d, root));

/** A corner's role in a few words: steers, powered, its brake. */
function roleOf(d: DesignState, id: CornerId): string {
  const s = d.settings[id];
  const brake = s.brake === 'none' ? 'no brake' : s.brake === 'inboard' ? 'inboard brake' : s.brake === 'driveline' ? 'brake before the diff' : 'brake';
  return [s.steered ? 'steers' : '', s.powered ? (s.drive === 'hub' ? 'hub motor' : 'powered') : '', brake].filter(Boolean).join(', ');
}

/** Each axle's shared parts (bar, heave spring) in use. */
const axleOn = (d: DesignState, axle: Axle) => d.shared[axle].antiRollBar !== 'none' || d.shared[axle].heaveSpring !== 'none';
const axleOf = (id: CornerId): Axle => (isFront(id) ? 'front' : 'rear');

/** Stack nodes into columns, top to bottom, each column from y = 0 and as far right as the one before is wide. */
function stack(columns: GraphNode[][]): void {
  let x = 0;
  for (const col of columns) {
    let y = 0;
    for (const n of col) { n.x = x; n.y = y; y += nodeHeight(n) + GAP; }
    if (col.length) x += Math.max(...col.map(nodeWidth)) + COL_GAP;
  }
}

const edge = (from: string, fromRow: string, to: string, toRow: string, kind: SocketKind): GraphEdge => ({ id: `${from}:${fromRow}->${to}:${toRow}`, from, fromRow, to, toRow, kind });

// ── The car ──────────────────────────────────────────────────────────────────────────────────────────────────

function carGraph(d: DesignState): NodeGraph {
  const v = d.vehicle;
  const groups = designGroups(d);
  const groupOfCorner = (id: CornerId) => `group-${rootOf(id, d.links)}`;
  const anyPowerSteering = CORNER_IDS.some((id) => d.settings[id].steered && d.settings[id].powerSteering !== false);
  const angleSteer = d.geom.steerMechanism === 'arm' || d.geom.steerMechanism === 'centerLink';

  const body: GraphNode = {
    id: 'body', tone: 'body', title: 'Body', subtitle: 'Sprung mass and chassis', x: 0, y: 0,
    rows: [
      ...(d.aero.on ? [{ id: 'aero', label: 'Aero', in: 'air' as const }] : []),
      ...(d.tow.on ? [{ id: 'hitch', label: 'Trailer hitch', in: 'hitch' as const }] : []),
      { id: 'mass', label: 'Mass', text: `${f0(v.mass.value)} kg` },
      { id: 'cgY', label: 'CG height', text: `${f0(v.cgY.value)} mm` },
      { id: 'cgZ', label: 'CG behind the front axle', text: `${f0(-v.cgZ.value)} mm` },
      { id: 'wb', label: 'Wheelbase', text: `${f0(v.wheelbase.value)} mm` },
      { id: 'chassis', label: 'Chassis mounts', out: 'body' },
    ],
  };
  const aero: GraphNode = {
    id: 'aero', tone: 'system', title: 'Aero', x: 0, y: 0, off: !d.aero.on,
    rows: d.aero.on
      ? [{ id: 'cda', label: 'Drag area', text: `${d.aero.CdA.value.toFixed(2)} m²` }, { id: 'down', label: 'Downforce area F / R', text: `${d.aero.downF.value.toFixed(2)} / ${d.aero.downR.value.toFixed(2)} m²` }, { id: 'air', label: 'On the body', out: 'air' }]
      : [{ id: 'off', label: 'Off (negligible)' }],
  };
  const tow: GraphNode = {
    id: 'tow', tone: 'system', title: 'Trailer', x: 0, y: 0, off: !d.tow.on,
    rows: d.tow.on ? [{ id: 'mass', label: 'Trailer mass', text: `${f0(d.tow.trailerMass.value)} kg` }, { id: 'hitch', label: 'At the hitch', out: 'hitch' }] : [{ id: 'off', label: 'No trailer' }],
  };
  const steering: GraphNode = {
    id: 'steering', tone: 'system', title: 'Steering', x: 0, y: 0,
    off: !CORNER_IDS.some((id) => d.settings[id].steered),
    rows: [
      { id: 'mech', label: 'Mechanism', text: d.geom.steerMechanism === 'arm' ? 'Steering arm' : d.geom.steerMechanism === 'centerLink' ? 'Pitman arm and center link' : 'Rack' },
      { id: 'ratio', label: 'Per steering-wheel turn', text: angleSteer ? `${f1(d.steer.cFactor.value)}°` : `${f1(d.steer.cFactor.value)} mm` },
      { id: 'limit', label: 'Travel limit', text: angleSteer ? `±${f1(d.steer.rackLimit.value)}°` : `±${f1(d.steer.rackLimit.value)} mm` },
      { id: 'assist', label: 'Power steering', text: anyPowerSteering ? `${f0(d.steer.assistPower.value)} W` : 'By hand' },
      { id: 'steer', label: 'To the steered corners', out: 'steer' },
    ],
  };
  const pt = d.powertrain;
  const powertrain: GraphNode = {
    id: 'powertrain', tone: 'system', title: 'Powertrain', x: 0, y: 0,
    off: !CORNER_IDS.some((id) => d.settings[id].powered),
    rows: [
      ...(pt.kind === 'none'
        ? [{ id: 'kind', label: 'Engine', text: 'None: the tires set the drive' }]
        : [
          { id: 'kind', label: 'Engine', text: pt.kind === 'electric' ? 'Electric motor' : 'Gas engine' },
          { id: 'power', label: 'Peak power', text: `${f0(pt.peakPower.value)} kW` },
          { id: 'torque', label: 'Peak torque', text: `${f0(pt.peakTorque.value)} N·m` },
          { id: 'ratio', label: 'Gear ratio', text: `${pt.ratio.value.toFixed(2)}:1` },
        ]),
      { id: 'drive', label: 'Drive', out: 'drive' },
    ],
  };
  const brakes: GraphNode = {
    id: 'brakes', tone: 'system', title: 'Brakes', x: 0, y: 0,
    rows: [
      { id: 'hyd', label: 'Hydraulics', text: d.brakes.on ? 'Modelled' : 'Off (always strong enough)' },
      { id: 'bias', label: 'Brake bias, front', text: `${f0(v.brakeBias.value)} %` },
      { id: 'brake', label: 'To the brakes', out: 'brake' },
    ],
  };

  // Each axle: its differential (powered through the chassis), its shared parts, its tires' grip.
  const diffs: GraphNode[] = [];
  const axles: GraphNode[] = [];
  const grips: GraphNode[] = [];
  for (const axle of ['front', 'rear'] as const) {
    const ids = CORNER_IDS.filter((id) => axleOf(id) === axle);
    const name = axle === 'front' ? 'Front' : 'Rear';
    if (ids.some((id) => d.settings[id].powered && d.settings[id].drive !== 'hub')) {
      const diff = d.settings[ids[0]!].diff;
      diffs.push({
        id: `diff-${axle}`, tone: 'system', title: `${name} differential`, x: 0, y: 0,
        rows: [{ id: 'in', label: 'From the powertrain', in: 'drive' }, { id: 'type', label: 'Type', text: diff === 'locked' ? 'Locked' : diff === 'lsd' ? 'Limited-slip' : 'Open' }, { id: 'drive', label: 'Halfshafts', out: 'drive' }],
      });
    }
    const sh = d.shared[axle];
    axles.push({
      id: `axle-${axle}`, tone: 'axle', title: `${name} axle`, subtitle: 'Shared by left and right', x: 0, y: 0, off: !axleOn(d, axle),
      rows: [
        { id: 'arb', label: 'Anti-roll bar', text: sh.antiRollBar === 'none' ? 'None' : sh.antiRollBar === 'torsionBar' ? `${f1(sh.barRate.value)} N·m/°` : `${f1(sh.arbRate.value)} N/mm` },
        { id: 'heave', label: 'Heave spring', text: sh.heaveSpring === 'none' ? 'None' : sh.heaveSpring === 'monoshock' ? `Monoshock, ${f1(sh.heaveRate.value)} N/mm` : `${f1(sh.heaveRate.value)} N/mm` },
        { id: 'bar', label: 'To both corners', out: 'bar' },
      ],
    });
    const file = axle === 'front' ? d.tireFile : d.tireFileRear === null ? 'same' : d.tireFileRear === 'simple' ? null : d.tireFileRear;
    grips.push({
      id: `grip-${axle}`, tone: 'grip', title: `${name} tire grip`, x: 0, y: 0,
      rows: [
        { id: 'model', label: 'Model', text: file === 'same' ? 'Same as the front' : file ? file.name : 'Simple coefficients' },
        { id: 'temp', label: 'Grip vs temperature', text: d.tireCompound[axle] === 'none' ? 'None' : d.tireCompound[axle] },
        { id: 'grip', label: 'To the tires', out: 'grip' },
      ],
    });
  }

  const links = d.cornerLinks ?? [];
  const groupNodes: GraphNode[] = groups.map((g) => {
    const c = resolvedCorner(d, g.root);
    const steers = g.corners.some((id) => d.settings[id].steered);
    const drives = g.corners.some((id) => d.settings[id].powered);
    const brakesOn = g.corners.some((id) => d.settings[id].brake !== 'none');
    const bar = g.corners.some((id) => axleOn(d, axleOf(id)));
    const linked = links.some((l) => rootOf(l.a, d.links) !== rootOf(l.b, d.links) && (rootOf(l.a, d.links) === g.root || rootOf(l.b, d.links) === g.root));
    return {
      id: `group-${g.root}`, tone: 'group', title: g.title, subtitle: kindName(c), x: 0, y: 0, opens: g.root, pick: { corner: g.root },
      rows: [
        { id: 'body', label: 'Body', in: 'body' },
        ...(steers ? [{ id: 'steer', label: 'Steering', in: 'steer' as const }] : []),
        ...(bar ? [{ id: 'bar', label: 'Axle bar / heave', in: 'bar' as const }] : []),
        ...(drives ? [{ id: 'drive', label: 'Drive', in: 'drive' as const }] : []),
        ...(brakesOn ? [{ id: 'brake', label: 'Brake', in: 'brake' as const }] : []),
        { id: 'grip', label: 'Tire grip', in: 'grip' },
        ...(linked ? [{ id: 'link', label: 'Link to another corner', in: 'link' as const, out: 'link' as const }] : []),
        ...g.corners.map((id) => ({ id: `role-${id}`, label: id, text: roleOf(d, id) })),
        { id: 'spring', label: 'Spring rate', text: `${f1(c.spring.springRate.value)} N/mm` },
        { id: 'tire', label: 'Tire', text: c.tireSizeText || `${f0(c.geom.scalars.tireDiameter.value)} mm` },
        { id: 'contact', label: 'Contact patch', out: 'contact' },
      ],
    };
  });
  const road: GraphNode = { id: 'road', tone: 'road', title: 'Road', subtitle: 'The tests drive the car on it', x: 0, y: 0, rows: [{ id: 'contact', label: 'Contact patches', in: 'contact' }] };

  // Left to right as the car is built: the body and what acts on it, the systems, what each axle shares (the diffs
  // the powertrain feeds, the bars, the tires' grip), the corners, the road under them.
  stack([[body, aero, tow], [steering, powertrain, brakes], [...diffs, ...axles, ...grips], groupNodes, [road]]);
  const nodes = [body, aero, tow, steering, powertrain, brakes, ...diffs, ...axles, ...grips, ...groupNodes, road];

  const edges: GraphEdge[] = [];
  if (d.aero.on) edges.push(edge('aero', 'air', 'body', 'aero', 'air'));
  if (d.tow.on) edges.push(edge('tow', 'hitch', 'body', 'hitch', 'hitch'));
  for (const g of groups) {
    const gid = `group-${g.root}`;
    const node = groupNodes.find((n) => n.id === gid)!;
    const has = (row: string) => node.rows.some((r) => r.id === row);
    edges.push(edge('body', 'chassis', gid, 'body', 'body'));
    if (has('steer')) edges.push(edge('steering', 'steer', gid, 'steer', 'steer'));
    if (has('brake')) edges.push(edge('brakes', 'brake', gid, 'brake', 'brake'));
    for (const axle of ['front', 'rear'] as const) {
      const here = g.corners.filter((id) => axleOf(id) === axle);
      if (!here.length) continue;
      if (has('bar') && axleOn(d, axle)) edges.push(edge(`axle-${axle}`, 'bar', gid, 'bar', 'bar'));
      edges.push(edge(`grip-${axle}`, 'grip', gid, 'grip', 'grip'));
      if (here.some((id) => d.settings[id].powered && d.settings[id].drive !== 'hub')) edges.push(edge(`diff-${axle}`, 'drive', gid, 'drive', 'drive'));
      if (here.some((id) => d.settings[id].powered && d.settings[id].drive === 'hub')) edges.push(edge('powertrain', 'drive', gid, 'drive', 'drive'));
    }
    edges.push(edge(gid, 'contact', 'road', 'contact', 'contact'));
  }
  for (const n of diffs) edges.push(edge('powertrain', 'drive', n.id, 'in', 'drive'));
  for (const l of links) {
    const a = groupOfCorner(l.a), b = groupOfCorner(l.b);
    if (a !== b) edges.push(edge(a, 'link', b, 'link', 'link'));
  }
  return { nodes, edges: dedupe(edges) };
}

const dedupe = (edges: GraphEdge[]) => [...new Map(edges.map((e) => [e.id, e])).values()];

// ── Inside a corner design ───────────────────────────────────────────────────────────────────────────────────

const PIVOTS = new Set<PointKey>(['ucaFwd', 'ucaAft', 'lcaFwd', 'lcaAft', 'rkrPiv1', 'rkrPiv2', 'strPiv1', 'strPiv2', 'idlPiv1', 'idlPiv2', 'phChs']);
const MOUNTS = new Set<PointKey>(['dmpChassis', 'dmpArm']);
/** What kind of joint a hardpoint is (its wire's colour). */
export const jointKind = (k: PointKey): SocketKind => (k === 'wheelCenter' ? 'hub' : PIVOTS.has(k) ? 'pivot' : MOUNTS.has(k) ? 'mount' : 'ball');

const PART_ORDER: ComponentId[] = ['chassis', 'rack', 'uca', 'lca', 'tieRod', 'spring', 'upright', 'wheel'];

function groupGraph(d: DesignState, root: CornerId): NodeGraph {
  const group = designGroups(d).find((g) => g.root === rootOf(root, d.links)) ?? { root, corners: [root], title: ONE_NAME[root] };
  const c = resolvedCorner(d, group.root);
  const g = c.geom;
  const kind = g.kind ?? 'doubleWishbone';
  const layout = g.springLayout ?? 'coilover';
  const defs = componentDefs(g.damperArm, kind, layout, g.pushrodOn ?? 'lca', g.steerMechanism ?? 'rack', !!g.steeredAxle);
  const present = PART_ORDER.filter((id) => !defs[id].absent && (defs[id].points.length > 0 || id === 'wheel' || id === 'upright'));
  const parentsOf = (id: ComponentId) => defs[id].parents.filter((p) => present.includes(p));
  const childrenOf = (id: ComponentId) => present.filter((c2) => parentsOf(c2).includes(id));
  const shared = (a: ComponentId, b: ComponentId) => defs[a].points.filter((k) => defs[b].points.includes(k));

  const steers = group.corners.some((id) => d.settings[id].steered);
  const powered = group.corners.some((id) => d.settings[id].powered);
  const brakes = group.corners.map((id) => d.settings[id].brake).filter((b) => b !== 'none');
  const barAxles = [...new Set(group.corners.map(axleOf))].filter((a) => axleOn(d, a));
  const dropOn = barAxles.length ? d.shared[barAxles[0]!].dropLinkOn ?? 'lca' : 'lca';
  const barPart: ComponentId = dropOn === 'rocker' ? 'spring' : present.includes(dropOn) ? dropOn : 'upright';
  const brakePart: ComponentId = brakes.some((b) => b === 'outboard') ? 'upright' : 'chassis';

  // Where each input from the car lands.
  type Input = { id: string; label: string; kind: SocketKind; part: ComponentId };
  const inputs = ([
    { id: 'body', label: 'Body', kind: 'body', part: 'chassis' },
    ...(steers && present.includes('rack') ? [{ id: 'steer', label: 'Steering', kind: 'steer', part: 'rack' }] : []),
    ...(barAxles.length ? [{ id: 'bar', label: 'Axle bar / heave', kind: 'bar', part: barPart }] : []),
    ...(powered ? [{ id: 'drive', label: 'Drive', kind: 'drive', part: 'upright' }] : []),
    ...(brakes.length ? [{ id: 'brake', label: 'Brake', kind: 'brake', part: brakePart }] : []),
    { id: 'grip', label: 'Tire grip', kind: 'grip', part: 'wheel' },
  ] as Input[]).filter((i) => present.includes(i.part));

  const partNodes: GraphNode[] = present.map((id) => {
    const def = defs[id];
    const ins = new Set(parentsOf(id).flatMap((p) => shared(id, p)));
    const outs = new Set(childrenOf(id).flatMap((ch) => shared(id, ch)));
    const rows: NodeRow[] = [
      ...inputs.filter((i) => i.part === id).map((i) => ({ id: `in-${i.id}`, label: i.label, in: i.kind })),
      ...[...new Set(def.points)].map((k) => ({
        id: `pt-${k}`, label: pointLabel(k, kind, layout), text: xyz(g.points[k]), point: k,
        ...(ins.has(k) ? { in: jointKind(k) } : {}), ...(outs.has(k) ? { out: jointKind(k) } : {}),
      })),
    ];
    if (id === 'spring') {
      rows.push({ id: 'rate', label: 'Spring rate', text: `${f1(c.spring.springRate.value)} N/mm` });
      rows.push({ id: 'damper', label: 'Damper', text: c.damperMode === 'curve' ? 'Dyno curves' : c.damperMode === 'twoStage' ? 'Two-stage' : `${f0(c.damper.bumpDamping.value)} / ${f0(c.damper.reboundDamping.value)} N·s/m` });
    }
    if (id === 'wheel') {
      rows.push({ id: 'tire', label: 'Tire', text: c.tireSizeText || `${f0(g.scalars.tireDiameter.value)} mm` });
      rows.push({ id: 'camber', label: 'Static camber / toe', text: `${g.scalars.staticCamber.value.toFixed(2)}° / ${g.scalars.staticToe.value.toFixed(2)}°` });
      rows.push({ id: 'contact', label: 'Contact patch', out: 'contact' });
    }
    return { id: `part-${id}`, tone: id, title: def.label, x: 0, y: 0, rows, pick: { corner: group.root, component: id } };
  });
  const linkage: GraphNode[] = kind === 'custom'
    ? [{ id: 'linkage', tone: 'linkage', title: 'Linkage', subtitle: 'Edit it in the Linkage editor', x: 0, y: 0, rows: [{ id: 'bodies', label: 'Bodies', text: String(g.custom?.bodies.length ?? 0) }, { id: 'joints', label: 'Joints', text: String(g.custom?.joints.length ?? 0) }], pick: { corner: group.root } }]
    : [];
  const groupIn: GraphNode = { id: 'in', tone: 'groupIo', title: 'From the car', x: 0, y: 0, rows: inputs.map((i) => ({ id: i.id, label: i.label, out: i.kind })) };
  const groupOut: GraphNode = { id: 'out', tone: 'groupIo', title: 'To the car', x: 0, y: 0, rows: [{ id: 'contact', label: 'Contact patch', in: 'contact' }] };

  // Columns by how far each part is from the chassis (its longest chain of parents).
  const depth = new Map<ComponentId, number>();
  const depthOf = (id: ComponentId, seen: ComponentId[] = []): number => {
    if (depth.has(id)) return depth.get(id)!;
    const ps = parentsOf(id).filter((p) => !seen.includes(p));
    const v = ps.length ? 1 + Math.max(...ps.map((p) => depthOf(p, [...seen, id]))) : 0;
    depth.set(id, v);
    return v;
  };
  present.forEach((id) => depthOf(id));
  const maxDepth = Math.max(0, ...depth.values());
  const columns: GraphNode[][] = [[groupIn, ...linkage]];
  for (let i = 0; i <= maxDepth; i++) columns.push(partNodes.filter((n) => depth.get(n.pick!.component!) === i));
  columns.push([groupOut]);
  stack(columns);

  const edges: GraphEdge[] = [];
  for (const i of inputs) edges.push(edge('in', i.id, `part-${i.part}`, `in-${i.id}`, i.kind));
  for (const id of present) {
    for (const p of parentsOf(id)) {
      for (const k of shared(id, p)) edges.push(edge(`part-${p}`, `pt-${k}`, `part-${id}`, `pt-${k}`, jointKind(k)));
    }
  }
  if (present.includes('wheel')) edges.push(edge('part-wheel', 'contact', 'out', 'contact', 'contact'));
  return { nodes: [...linkage, groupIn, ...partNodes, groupOut], edges: dedupe(edges) };
}

/** The node view's graph at a level (inside a corner: the design that corner uses). */
export function nodeGraph(d: DesignState, level: NodeLevel): NodeGraph {
  return level === 'car' ? carGraph(d) : groupGraph(d, level);
}

/** A node's key in the saved layout (inside a group, the level is its design's root corner). */
export const layoutKey = (level: NodeLevel, id: string) => `${level}/${id}`;

/** The graph with each node where the user dragged it (else where the layout puts it). */
export function placed(g: NodeGraph, level: NodeLevel, layout: DesignState['nodeLayout']): NodeGraph {
  if (!layout) return g;
  return { ...g, nodes: g.nodes.map((n) => { const p = layout[layoutKey(level, n.id)]; return p ? { ...n, x: p[0], y: p[1] } : n; }) };
}
