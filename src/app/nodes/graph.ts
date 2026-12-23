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
  resolvedCorner, rootOf, canSteer, rockerAllowed, layoutOf, STEER_META, SPRING_META, DAMPER_META, SHARED_META, AERO_META, PT_META, TOW_META, VEHICLE_META,
  type CornerDesign, type DesignState, type ComponentId, type PointKey, type Axle, type Field, type VehicleKey, type SteerKey,
  type SpringKey, type DamperKey, type ScalarKey, type SharedFieldKey, type AeroKey, type PtKey, type TowKey,
} from '../store';
import { componentDefs, pointLabel } from '../components';
import { lockKeys } from '../locks';
import { SUSPENSION_KINDS, SUSPENSION_LABELS, type SuspensionKind } from '../../core/suspension/doubleWishbone';
import { strengthRoot, type PartStrengthSpec } from '../../core/suspension/strength';
import { partPlace } from '../strengthTable';
import { outputsOf, axleRollStiffness, OUTPUT_META, type OutputKey, type DesignOutputs } from './outputs';
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';

/** What a socket carries (its colour): a joint's kind inside a corner, or what reaches a corner on the car. */
export type SocketKind = 'pivot' | 'ball' | 'mount' | 'hub' | 'body' | 'steer' | 'drive' | 'brake' | 'bar' | 'grip' | 'contact' | 'link' | 'air' | 'hitch';

/**
 * Round 24, Y2: what a row's typed value changes, as data (the view makes the store call — the same one the panels
 * make, so Undo, locks and the held dimensions work as there). A corner design's value is written to the design the
 * node is on (the view makes its corner the active one first).
 */
export type EditTo =
  | { op: 'vehicle'; key: VehicleKey } | { op: 'steer'; key: SteerKey } | { op: 'spring'; key: SpringKey }
  | { op: 'damper'; key: DamperKey } | { op: 'scalar'; key: ScalarKey } | { op: 'shared'; axle: Axle; key: SharedFieldKey }
  | { op: 'aero'; key: AeroKey } | { op: 'powertrain'; key: PtKey } | { op: 'tow'; key: TowKey }
  | { op: 'point'; key: PointKey; axis: 0 | 1 | 2 } | { op: 'factor' };
/** A typed value on a row: its field (base units), the unit it's in, what it changes, its lock. */
export interface RowInput { field: Field; unit: string; to: EditTo; lockKey?: string; title?: string }
/** What a row's drop-down or tick box changes. */
export type ChoiceTo =
  | { op: 'aeroOn' } | { op: 'towOn' } | { op: 'brakesOn' } | { op: 'steerMech' } | { op: 'ptKind' }
  | { op: 'diff'; corner: CornerId } | { op: 'arb'; axle: Axle } | { op: 'heave'; axle: Axle }
  | { op: 'kind'; corner: CornerId } | { op: 'layout' } | { op: 'steered'; corner: CornerId } | { op: 'powered'; corner: CornerId };
export interface RowChoice { value: string; options: [string, string][]; to: ChoiceTo }
export interface RowCheck { label: string; value: boolean; to: ChoiceTo; disabled?: boolean; title?: string }

export interface NodeRow {
  /** Unique within its node (a socket's id). */
  id: string;
  label: string;
  /** Its value, in base units (the view localizes it; shown when the row has nothing to edit). */
  text?: string;
  /** A socket on the left (something reaches the node here) or the right (it goes on from here). */
  in?: SocketKind;
  out?: SocketKind;
  /** The hardpoint this row is (picked with it). */
  point?: PointKey;
  /** Y2: values typed here (a point: its X, Y, Z). */
  inputs?: RowInput[];
  /** Y2: a lock for the whole row (a point: its three coordinates). */
  lockKeys?: string[];
  /** Y2: a drop-down. */
  choice?: RowChoice;
  /** Y2: tick boxes. */
  checks?: RowCheck[];
  /** Y2: a button (opens the Strength menu at the node's corner). */
  action?: { label: string; to: 'strength'; title?: string };
  /**
   * Y3: a characteristic this node sets (its value in `text`), of the design `corner` uses; hovering it shows how
   * much each of that design's points moves it (none for the axle's roll stiffness: `of` is the axle then).
   */
  result?: { key: OutputKey | 'rollStiffness'; corner: CornerId; hint: string };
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
  /** What it carries is off (aero off, no bar, an axle not driven): drawn faint, still connected. */
  off?: boolean;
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
export const nodeHeight = (n: Pick<GraphNode, 'rows' | 'subtitle'>) => 34 + (n.subtitle ? 16 : 0) + n.rows.length * 26 + 8;
/** What a row's value part takes (12 px text; a typed value's box 58 px, a lock 22, a drop-down its longest option). */
const valueWidth = (r: NodeRow) => {
  if (r.inputs?.length) return r.inputs.length * (r.inputs.length > 1 ? 56 : 66) + (r.lockKeys || r.inputs.some((i) => i.lockKey) ? 24 : 0) + (r.inputs.length > 1 ? 0 : 34);
  if (r.choice) return 30 + 6.4 * Math.max(...r.choice.options.map((o) => o[1].length));
  if (r.checks) return r.checks.reduce((w, c) => w + 26 + 6.4 * c.label.length, 0) + (r.text ? 6.6 * r.text.length : 0);
  if (r.action) return 20 + 6.6 * r.action.label.length + (r.text ? 6.6 * r.text.length : 0);
  return r.text ? 6.6 * r.text.length : 0;
};
/** About how wide a node is drawn (its widest row or title), between its least and most width. */
export const nodeWidth = (n: Pick<GraphNode, 'rows' | 'title' | 'subtitle'>) => Math.min(400, Math.max(230,
  24 + 7.2 * n.title.length, 24 + 6 * (n.subtitle?.length ?? 0),
  ...n.rows.map((r) => 34 + 6.4 * r.label.length + valueWidth(r))));

/** A typed value from its field (and the lock the panels give it). */
const input = (field: Field, unit: string, to: EditTo, lockKey?: string): RowInput => ({ field, unit, to, ...(lockKey ? { lockKey } : {}) });
/** A row with one typed value. */
const valueRow = (id: string, label: string, i: RowInput): NodeRow => ({ id, label, inputs: [i] });

/** Y3: result rows for these characteristics of a design (those it has: none when the linkage can't be solved). */
const resultRows = (out: DesignOutputs | null, keys: OutputKey[], corner: CornerId): NodeRow[] => keys.flatMap((k) => {
  const v = out?.[k];
  if (v === undefined) return [];
  const m = OUTPUT_META[k];
  return [{ id: `out-${k}`, label: m.label, text: `${(Math.abs(v) < 0.5 * 10 ** -m.digits ? 0 : v).toFixed(m.digits)}${m.unit ? ` ${m.unit}` : ''}`, result: { key: k, corner, hint: m.hint } }];
});
/** A design's characteristics (its spring rate for the wheel rate). */
const designOut = (c: CornerDesign) => outputsOf(c.geom, c.spring.springRate.value);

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

/** A corner's brake (and hub motor) in a few words. */
function brakeWords(d: DesignState, id: CornerId): string {
  const s = d.settings[id];
  const brake = s.brake === 'none' ? 'no brake' : s.brake === 'inboard' ? 'inboard brake' : s.brake === 'driveline' ? 'brake before diff' : 'brake';
  return [s.powered && s.drive === 'hub' ? 'hub motor' : '', brake].filter(Boolean).join(', ');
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

const edge = (from: string, fromRow: string, to: string, toRow: string, kind: SocketKind, off = false): GraphEdge =>
  ({ id: `${from}:${fromRow}->${to}:${toRow}`, from, fromRow, to, toRow, kind, ...(off ? { off } : {}) });

// ── The car ──────────────────────────────────────────────────────────────────────────────────────────────────

function carGraph(d: DesignState): NodeGraph {
  const v = d.vehicle;
  const groups = designGroups(d);
  const groupOfCorner = (id: CornerId) => `group-${rootOf(id, d.links)}`;
  const anyPowerSteering = CORNER_IDS.some((id) => d.settings[id].steered && d.settings[id].powerSteering !== false);
  const angleSteer = d.geom.steerMechanism === 'arm' || d.geom.steerMechanism === 'centerLink';

  const veh = (id: string, label: string, k: VehicleKey): NodeRow => valueRow(id, label, input(v[k], VEHICLE_META[k].unit, { op: 'vehicle', key: k }, `vehicle.${k}`));
  const factor = d.strength.factor;
  const body: GraphNode = {
    id: 'body', tone: 'body', title: 'Body', subtitle: 'Sprung mass and chassis', x: 0, y: 0,
    // Every socket is always there (the user: a connection shouldn't disappear when a feature is off; the node
    // says it's off and its wire is faint).
    rows: [
      { id: 'aero', label: 'Aero', in: 'air' },
      { id: 'hitch', label: 'Trailer hitch', in: 'hitch' },
      veh('mass', 'Mass (all of it)', 'mass'),
      veh('cgY', 'CG height', 'cgY'),
      veh('cgZ', 'CG from front axle (+ ahead)', 'cgZ'),
      veh('wb', 'Wheelbase', 'wheelbase'),
      { id: 'factor', label: 'Parts’ safety factor', inputs: [{ field: { text: String(factor), value: factor }, unit: '×', to: { op: 'factor' }, title: 'The factor every part needs unless it has its own (Strength menu)' }] },
      { id: 'chassis', label: 'Chassis mounts', out: 'body' },
    ],
  };
  const onCheck = (label: string, value: boolean, to: ChoiceTo): NodeRow => ({ id: 'on', label, checks: [{ label: 'On', value, to }] });
  const aero: GraphNode = {
    id: 'aero', tone: 'system', title: 'Aero', x: 0, y: 0, off: !d.aero.on,
    rows: [
      onCheck(d.aero.on ? 'Aerodynamics' : 'Off (negligible)', d.aero.on, { op: 'aeroOn' }),
      ...(d.aero.on
        ? (['CdA', 'downF', 'downR'] as const).map((k) => valueRow(k, k === 'CdA' ? 'Drag area' : k === 'downF' ? 'Downforce area, front' : 'Downforce area, rear', input(d.aero[k], AERO_META[k].unit, { op: 'aero', key: k })))
        : []),
      { id: 'air', label: 'On the body', out: 'air' },
    ],
  };
  const tow: GraphNode = {
    id: 'tow', tone: 'system', title: 'Trailer', x: 0, y: 0, off: !d.tow.on,
    rows: [
      onCheck(d.tow.on ? 'Towing' : 'No trailer', d.tow.on, { op: 'towOn' }),
      ...(d.tow.on ? [valueRow('mass', 'Trailer mass', input(d.tow.trailerMass, TOW_META.trailerMass.unit, { op: 'tow', key: 'trailerMass' }))] : []),
      { id: 'hitch', label: 'At the hitch', out: 'hitch' },
    ],
  };
  const steerIn = (k: SteerKey) => input(d.steer[k], angleSteer ? (k === 'rackLimit' ? '°' : '°/rev') : STEER_META[k].unit, { op: 'steer', key: k }, `steer.${k}`);
  const steering: GraphNode = {
    id: 'steering', tone: 'system', title: 'Steering', x: 0, y: 0,
    off: !CORNER_IDS.some((id) => d.settings[id].steered),
    rows: [
      { id: 'mech', label: 'Mechanism', choice: { value: d.geom.steerMechanism ?? 'rack', options: [['rack', 'Rack'], ['arm', 'Steering arm'], ['centerLink', 'Pitman arm, center link']], to: { op: 'steerMech' } } },
      valueRow('ratio', 'Per steering-wheel turn', steerIn('cFactor')),
      valueRow('limit', 'Travel limit (±)', steerIn('rackLimit')),
      anyPowerSteering ? valueRow('assist', 'Power steering', steerIn('assistPower')) : { id: 'assist', label: 'Power steering', text: 'By hand' },
      { id: 'steer', label: 'To the steered corners', out: 'steer' },
    ],
  };
  const pt = d.powertrain;
  const ptIn = (id: string, label: string, k: PtKey) => valueRow(id, label, input(pt[k], PT_META[k].unit, { op: 'powertrain', key: k }));
  const powertrain: GraphNode = {
    id: 'powertrain', tone: 'system', title: 'Powertrain', x: 0, y: 0,
    off: !CORNER_IDS.some((id) => d.settings[id].powered),
    rows: [
      { id: 'kind', label: 'Engine', choice: { value: pt.kind, options: [['none', 'None: the tires set the drive'], ['electric', 'Electric motor'], ['gas', 'Gas engine']], to: { op: 'ptKind' } } },
      ...(pt.kind === 'none' ? [] : [ptIn('power', 'Peak power', 'peakPower'), ptIn('torque', 'Peak torque', 'peakTorque'), ptIn('ratio', 'Gear ratio', 'ratio')]),
      { id: 'drive', label: 'Drive', out: 'drive' },
    ],
  };
  const brakes: GraphNode = {
    id: 'brakes', tone: 'system', title: 'Brakes', x: 0, y: 0,
    rows: [
      { id: 'hyd', label: d.brakes.on ? 'Hydraulics modelled' : 'Hydraulics off (always enough)', checks: [{ label: 'On', value: d.brakes.on, to: { op: 'brakesOn' } }] },
      veh('bias', 'Brake bias, front', 'brakeBias'),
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
    // Each axle's differential is always there: off when no corner on the axle is driven through it.
    const driven = ids.find((id) => d.settings[id].powered && d.settings[id].drive !== 'hub');
    const diffCorner = driven ?? ids[0]!;
    diffs.push({
      id: `diff-${axle}`, tone: 'system', title: `${name} differential`, x: 0, y: 0, off: !driven,
      rows: [
        { id: 'in', label: 'From the powertrain', in: 'drive' },
        { id: 'type', label: driven ? 'Type' : 'Not driven · type', choice: { value: d.settings[diffCorner].diff, options: [['open', 'Open'], ['lsd', 'Limited-slip'], ['locked', 'Locked / spool']], to: { op: 'diff', corner: diffCorner } } },
        { id: 'drive', label: 'Halfshafts', out: 'drive' },
      ],
    });
    const sh = d.shared[axle];
    const shIn = (id: string, label: string, k: SharedFieldKey) => valueRow(id, label, input(sh[k], SHARED_META[k].unit, { op: 'shared', axle, key: k }, `shared.${axle}.${k}`));
    axles.push({
      id: `axle-${axle}`, tone: 'axle', title: `${name} axle`, subtitle: 'Shared by left and right', x: 0, y: 0, off: !axleOn(d, axle),
      rows: [
        { id: 'arbType', label: 'Anti-roll bar', choice: { value: sh.antiRollBar, options: [['none', 'None'], ['wheelRate', 'Rate at the wheel'], ['torsionBar', 'Torsion bar']], to: { op: 'arb', axle } } },
        ...(sh.antiRollBar === 'wheelRate' ? [shIn('arb', 'Bar rate at the wheel', 'arbRate')] : sh.antiRollBar === 'torsionBar' ? [shIn('arb', 'Torsion bar rate', 'barRate')] : []),
        { id: 'heaveType', label: 'Heave spring', choice: { value: sh.heaveSpring, options: [['none', 'None'], ['wheelRate', 'Rate at the wheel'], ['monoshock', 'Monoshock']], to: { op: 'heave', axle } } },
        ...(sh.heaveSpring !== 'none' ? [shIn('heave', 'Heave rate at the wheel', 'heaveRate')] : []),
        ...((): NodeRow[] => {
          const k = axleRollStiffness(d, axle);
          return k === null ? [] : [{
            id: 'out-roll', label: 'Roll stiffness ≈', text: `${f0(k)} N·m/°`,
            result: { key: 'rollStiffness', corner: ids[0]!, hint: 'The springs (wheel rate) and the bar over the track, as built (a torsion bar by its lever model). The Vehicle results give it from the whole car in a turn.' },
          }];
        })(),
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
    // Every input always has its socket; its wire shows whether it reaches this corner.
    return {
      id: `group-${g.root}`, tone: 'group', title: g.title, subtitle: kindName(c), x: 0, y: 0, opens: g.root, pick: { corner: g.root },
      rows: [
        { id: 'body', label: 'Body', in: 'body' },
        { id: 'steer', label: 'Steering', in: 'steer' },
        { id: 'bar', label: 'Axle bar / heave', in: 'bar' },
        { id: 'drive', label: 'Drive', in: 'drive' },
        { id: 'brake', label: 'Brake', in: 'brake' },
        { id: 'grip', label: 'Tire grip', in: 'grip' },
        { id: 'link', label: 'Link to another corner', in: 'link', out: 'link' },
        { id: 'kind', label: 'Type', choice: { value: c.geom.kind ?? 'doubleWishbone', options: SUSPENSION_KINDS.map((k): [string, string] => [k, SUSPENSION_LABELS[k].replace(/\s*\(.*$/, '')]), to: { op: 'kind', corner: g.root } } },
        ...g.corners.map((id): NodeRow => ({
          id: `role-${id}`, label: id, text: brakeWords(d, id),
          checks: [
            { label: 'Steers', value: d.settings[id].steered, to: { op: 'steered', corner: id }, disabled: !canSteer(c.geom.kind) && !d.settings[id].steered, ...(canSteer(c.geom.kind) ? {} : { title: 'A twist beam doesn’t steer' }) },
            { label: 'Powered', value: d.settings[id].powered, to: { op: 'powered', corner: id } },
          ],
        })),
        valueRow('spring', 'Spring rate', input(c.spring.springRate, SPRING_META.springRate.unit, { op: 'spring', key: 'springRate' }, lockKeys.field(g.root, 'spring', 'springRate'))),
        ...resultRows(designOut(c), ['rcHeight', 'camberGain'], g.root),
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

  // Two kinds of wire. Between the car's own systems (aero and the trailer on the body, the powertrain to each
  // differential, each axle's bar to its corners) the wire is always drawn, faint while what it carries is off. To a
  // corner from steering, the brakes or the drive, the wire shows which corners get it: none, no wire (the socket stays).
  const edges: GraphEdge[] = [];
  edges.push(edge('aero', 'air', 'body', 'aero', 'air', !d.aero.on));
  edges.push(edge('tow', 'hitch', 'body', 'hitch', 'hitch', !d.tow.on));
  for (const g of groups) {
    const gid = `group-${g.root}`;
    edges.push(edge('body', 'chassis', gid, 'body', 'body'));
    if (g.corners.some((id) => d.settings[id].steered)) edges.push(edge('steering', 'steer', gid, 'steer', 'steer'));
    if (g.corners.some((id) => d.settings[id].brake !== 'none')) edges.push(edge('brakes', 'brake', gid, 'brake', 'brake'));
    for (const axle of ['front', 'rear'] as const) {
      const here = g.corners.filter((id) => axleOf(id) === axle);
      if (!here.length) continue;
      edges.push(edge(`axle-${axle}`, 'bar', gid, 'bar', 'bar', !axleOn(d, axle)));
      edges.push(edge(`grip-${axle}`, 'grip', gid, 'grip', 'grip'));
      if (here.some((id) => d.settings[id].powered && d.settings[id].drive !== 'hub')) edges.push(edge(`diff-${axle}`, 'drive', gid, 'drive', 'drive'));
      if (here.some((id) => d.settings[id].powered && d.settings[id].drive === 'hub')) edges.push(edge('powertrain', 'drive', gid, 'drive', 'drive'));
    }
    edges.push(edge(gid, 'contact', 'road', 'contact', 'contact'));
  }
  for (const n of diffs) edges.push(edge('powertrain', 'drive', n.id, 'in', 'drive', !!n.off));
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
/** The parts the Strength menu lists rows for (its arms, links, joints, tie rod, pushrod and coilover). */
const STRENGTH_PARTS: ComponentId[] = ['uca', 'lca', 'tieRod', 'spring'];
const BEAMS: SuspensionKind[] = ['twistBeam', 'beamLeaf', 'beam4', 'beam3', 'beamWatts'];

function groupGraph(d: DesignState, level: CornerId): NodeGraph {
  const group = designGroups(d).find((g) => g.root === rootOf(level, d.links)) ?? { root: level, corners: [level], title: ONE_NAME[level] };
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

  // Where each input from the car lands. Every one keeps its socket (the user: a connection shouldn't disappear when
  // a feature is off): the wire shows whether it reaches this corner (none when it doesn't steer, isn't driven or has
  // no brake; faint when its axle has no bar or heave spring).
  type Input = { id: string; label: string; kind: SocketKind; part: ComponentId; wire: boolean; off?: boolean };
  const allInputs: Input[] = [
    { id: 'body', label: 'Body', kind: 'body', part: 'chassis', wire: true },
    { id: 'steer', label: 'Steering', kind: 'steer', part: 'rack', wire: steers },
    { id: 'bar', label: 'Axle bar / heave', kind: 'bar', part: barPart, wire: true, off: !barAxles.length },
    { id: 'drive', label: 'Drive', kind: 'drive', part: 'upright', wire: powered },
    { id: 'brake', label: 'Brake', kind: 'brake', part: brakePart, wire: brakes.length > 0 },
    { id: 'grip', label: 'Tire grip', kind: 'grip', part: 'wheel', wire: true },
  ];
  /** The inputs whose part this design has (a corner that doesn't steer has no rack). */
  const inputs = allInputs.filter((i) => present.includes(i.part));

  const root = group.root;
  // The parts' own strengths (the Strength menu's: its groups follow the strength links, not the dimension links).
  const specs = Object.entries(d.strength.parts[strengthRoot(root, d.strength.links)] ?? {}) as [string, PartStrengthSpec][];
  const strengthRow = (id: ComponentId): NodeRow[] => {
    if (!STRENGTH_PARTS.includes(id) || kind === 'custom' || BEAMS.includes(kind)) return [];
    const own = specs.filter(([part, s]) => partPlace(part).component === id && (s.source !== 'estimate' || s.factor! > 0)).length;
    return [{ id: 'strength', label: 'Strength', text: own ? `${own} set by you` : 'Estimate', action: { label: 'Edit…', to: 'strength', title: 'Open the Strength menu at this corner' } }];
  };
  const pointRow = (k: PointKey, ins: Set<PointKey>, outs: Set<PointKey>): NodeRow => ({
    id: `pt-${k}`, label: pointLabel(k, kind, layout), text: xyz(g.points[k]), point: k,
    inputs: ([0, 1, 2] as const).map((axis) => ({ field: g.points[k][axis], unit: 'mm', to: { op: 'point', key: k, axis } as EditTo, title: `${'XYZ'[axis]}` })),
    lockKeys: ([0, 1, 2] as const).map((axis) => lockKeys.point(root, k, axis)),
    ...(ins.has(k) ? { in: jointKind(k) } : {}), ...(outs.has(k) ? { out: jointKind(k) } : {}),
  });
  const out = designOut(c);
  const partNodes: GraphNode[] = present.map((id) => {
    const def = defs[id];
    const ins = new Set(parentsOf(id).flatMap((p) => shared(id, p)));
    const outs = new Set(childrenOf(id).flatMap((ch) => shared(id, ch)));
    const rows: NodeRow[] = [
      ...inputs.filter((i) => i.part === id).map((i) => ({ id: `in-${i.id}`, label: i.label, in: i.kind })),
      ...[...new Set(def.points)].map((k) => pointRow(k, ins, outs)),
    ];
    if (id === 'spring') {
      if (rockerAllowed(kind)) rows.push({ id: 'layout', label: 'Layout', choice: { value: layoutOf(g), options: [['coilover', kind === 'multilink' ? 'Coilover, upright → chassis' : 'Coilover, arm → chassis'], ['rocker', 'Pushrod / pullrod + rocker']], to: { op: 'layout' } } });
      const sp = (k: SpringKey, label: string) => valueRow(k, label, input(c.spring[k], SPRING_META[k].unit, { op: 'spring', key: k }, lockKeys.field(root, 'spring', k)));
      const dm = (k: DamperKey, label: string) => valueRow(k, label, input(c.damper[k], DAMPER_META[k].unit, { op: 'damper', key: k }, lockKeys.field(root, 'damper', k)));
      rows.push(sp('springRate', 'Spring rate'), sp('freeLength', 'Free length'));
      if (c.damperMode === 'curve') rows.push({ id: 'damper', label: 'Damper', text: 'Dyno curves (Inspector)' });
      else rows.push(dm('bumpDamping', c.damperMode === 'twoStage' ? 'Bump, low speed' : 'Damping, bump'), dm('reboundDamping', c.damperMode === 'twoStage' ? 'Rebound, low speed' : 'Damping, rebound'));
      rows.push(...resultRows(out, ['motionRatio', 'wheelRate'], root));
    }
    if (id === 'upright') rows.push(...resultRows(out, ['kpi', 'caster', 'scrub', 'trail'], root));
    if (id === 'wheel') {
      const sc = (k: ScalarKey, label: string, unit: string) => valueRow(k, label, input(g.scalars[k], unit, { op: 'scalar', key: k }, lockKeys.field(root, 'scalar', k)));
      rows.push({ id: 'tire', label: 'Tire', text: c.tireSizeText || `${f0(g.scalars.tireDiameter.value)} mm` });
      rows.push(sc('staticCamber', 'Static camber', 'deg'), sc('staticToe', 'Static toe (+ in)', 'deg'));
      rows.push(...resultRows(out, ['camberGain', 'bumpSteer'], root));
      rows.push({ id: 'contact', label: 'Contact patch', out: 'contact' });
    }
    rows.push(...strengthRow(id));
    return { id: `part-${id}`, tone: id, title: def.label, x: 0, y: 0, rows, pick: { corner: root, component: id } };
  });
  const linkage: GraphNode[] = kind === 'custom'
    ? [{ id: 'linkage', tone: 'linkage', title: 'Linkage', subtitle: 'Edit it in the Linkage editor', x: 0, y: 0, rows: [{ id: 'bodies', label: 'Bodies', text: String(g.custom?.bodies.length ?? 0) }, { id: 'joints', label: 'Joints', text: String(g.custom?.joints.length ?? 0) }], pick: { corner: group.root } }]
    : [];
  const groupIn: GraphNode = { id: 'in', tone: 'groupIo', title: 'From the car', x: 0, y: 0, rows: allInputs.map((i) => ({ id: i.id, label: i.label, out: i.kind })) };
  const groupOut: GraphNode = { id: 'out', tone: 'groupIo', title: 'To the car', x: 0, y: 0, rows: [{ id: 'contact', label: 'Contact patch', in: 'contact' }, ...resultRows(out, ['rcHeight', 'rcMigration'], root)] };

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
  for (const i of inputs) if (i.wire) edges.push(edge('in', i.id, `part-${i.part}`, `in-${i.id}`, i.kind, !!i.off));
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
