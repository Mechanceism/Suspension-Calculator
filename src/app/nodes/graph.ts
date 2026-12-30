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
import { drivelineOf, driven, sourceOf, wireDrive, isCornerTarget, isCenter, driveUnits, motorOf, MAIN_MOTOR, type Driveline, type DriveFrom } from '../driveline';
import { motorLayout, motorPt, axleShafts, DEFAULT_FINAL_DRIVE } from '../torqueReaction';
import {
  brakeWired, brakeSource, pressureReaches, handbrakeCorners, steerBrakeCorners, leverCorners, mcsOf, valvesOf, mcOn, mcOf, valveModeOf,
  valveShares, dualOf, axleMc, sourceMc, sourceNode, isMcId, isValveId, MC_TYPES, MAIN_MC, MAIN_HANDBRAKE, MAIN_VALVE,
  VALVE_KINDS, kneeOf, slopeOf, absModulesOf, absWiredTo, absCorners, isAbsId, MAIN_ABS, STEER_BRAKE_FROM,
  chainOf, feedRefusal, channelsOf, absInput, absModeOf, absLowFor, parseSource,
  type BrakeSource, type McSpec, type ValveSpec,
} from '../brakeLines';
import { tiedToPartner } from '../../core/tests/steerBrake';
import {
  SIGNAL_KINDS, SIGNAL_SOURCES, PER_WHEEL, isSignalId, wireSignal, opsLike, opLabel, opInputs, sourceOf as signalSourceOf, signalTitle, type SignalNodeSpec,
} from '../signalNodes';
import { steerSourceOf, rackOfNode, lets, isRackId, isAssistId, MAIN_RACK, MAIN_ASSIST } from '../steerNodes';
import { cornersOfTire, tireName, tireOf, tireWired, isTireId } from '../tireNodes';
import { TIRE_COMPOUNDS, COMPOUND_LABEL } from '../../core/tire/thermal';
import {
  resolvedCorner, rootOf, canSteer, rockerAllowed, layoutOf, powerSteeringMode, brakesMode, AERO_PART_KEYS, STEER_META, SPRING_META, DAMPER_META, SHARED_META, AERO_META, PT_META, TOW_META, VEHICLE_META, BRAKE_META,
  type CornerDesign, type DesignState, type ComponentId, type PointKey, type Axle, type Field, type VehicleKey, type SteerKey,
  type SpringKey, type DamperKey, type ScalarKey, type SharedFieldKey, type AeroKey, type PtKey, type TowKey, type NodeMode, type BrakeKey,
  type PowertrainSettings,
} from '../store';
import { brakesOf } from '../optimizer';
import { componentDefs, pointLabel } from '../components';
import { mountChoices, mountOn, mountWire, brakeCornersOf, twinBody, MOUNT_POINT, type MountKind, type MountOp, type ToCustomOp, type Refusal } from './mounts';
import { SECOND_META, SECOND_WHAT, secondArm, secondArms, secondKeys, type SecondKey, type SecondWhat } from '../second';
import { customRefusal } from '../../core/suspension/asCustom';
import { switchWire, withSwitches, type SwitchOp } from './switches';
import { bodyNode, bodyRows, jointWires, linkageRows, linkageWire, type JointEdit, type LinkageOp } from './linkageNodes';
import { movingBodies, type CustomJointKind } from '../../core/suspension/customLinkage';
import { lockKeys } from '../locks';
import { SUSPENSION_KINDS, SUSPENSION_LABELS, type SuspensionKind } from '../../core/suspension/doubleWishbone';
import { strengthRoot, type PartStrengthSpec } from '../../core/suspension/strength';
import { partPlace } from '../strengthTable';
import { outputsOf, axleRollStiffness, OUTPUT_META, type OutputKey, type DesignOutputs } from './outputs';
import { CORNER_IDS, isFront, type CornerId } from '../../core/vehicle/vehicle';

/** What a socket carries (its colour): a joint's kind inside a corner, or what reaches a corner on the car. */
export type SocketKind = 'pivot' | 'ball' | 'mount' | 'hub' | 'body' | 'steer' | 'drive' | 'brake' | 'hand' | 'steerBrake' | 'abs' | 'bar' | 'grip' | 'contact' | 'link' | 'air' | 'hitch' | 'signal'
  // (Round 38: a Switch nothing is wired to yet; a node's versions.)
  | 'any';

/**
 * Round 24, Y2: what a row's typed value changes, as data (the view makes the store call — the same one the panels
 * make, so Undo, locks and the held dimensions work as there). A corner design's value is written to the design the
 * node is on (the view makes its corner the active one first).
 */
export type EditTo =
  | { op: 'vehicle'; key: VehicleKey } | { op: 'steer'; key: SteerKey } | { op: 'spring'; key: SpringKey }
  | { op: 'second'; key: SecondKey }
  | { op: 'damper'; key: DamperKey } | { op: 'scalar'; key: ScalarKey } | { op: 'shared'; axle: Axle; key: SharedFieldKey }
  // (W6: `motor`, a motor added; none: the first, the design's powertrain.)
  | { op: 'aero'; key: AeroKey } | { op: 'powertrain'; key: PtKey; motor?: string } | { op: 'tow'; key: TowKey }
  | { op: 'point'; key: PointKey; axis: 0 | 1 | 2 } | { op: 'factor' } | { op: 'brake'; key: BrakeKey }
  // (W6: an aero part's value.)
  | { op: 'aeroPart'; id: string; key: (typeof AERO_PART_KEYS)[number] }
  // (W7: a Steering node added — its travel per turn, its limit; a Power steering node added — its power.)
  | { op: 'steerRack'; id: string; key: 'cFactor' | 'rackLimit' } | { op: 'assistPower'; id: string }
  // (W8: the rear master cylinder's balance bar share — 100 % less the front's; a valve output's share.)
  | { op: 'balanceRear' } | { op: 'valveShare'; id: string; out: number }
  // (W9: a Knee-and-slope valve output's knee, bar, or slope, %.)
  | { op: 'valveKnee'; id: string; out: number; key: 'knee' | 'slope' }
  // (W10: where a steering brake starts, % of the steering's travel to the lock.)
  | { op: 'steerBrakeFrom'; id: string }
  // (W11: a signal node's number — a Value's, a range's ends.)
  | { op: 'signalNum'; id: string; key: 'value' | 'lo' | 'hi' }
  // (Round 31, R1: a differential's final-drive ratio.)
  | { op: 'diffFinal'; id: string }
  // (Round 38: where a Switch's input takes over — by its number — or how long a change takes.)
  | { op: 'switchNum'; id: string; key: number | 'blend' }
  // (Round 28, C3: a custom linkage joint's point.)
  | JointEdit;
/** A typed value on a row: its field (base units), the unit it's in, what it changes, its lock. */
export interface RowInput { field: Field; unit: string; to: EditTo; lockKey?: string; title?: string }
/** What a row's drop-down or tick box changes. */
export type ChoiceTo =
  | { op: 'aeroOn' } | { op: 'towOn' } | { op: 'brakesOn' } | { op: 'steerMech' } | { op: 'ptKind'; motor?: string }
  // (Round 38, step 6: what a second spring / damper is, and what its lower end is on.)
  | { op: 'secondWhat' } | { op: 'secondArm' }
  | { op: 'diff'; corner: CornerId } | { op: 'arb'; axle: Axle } | { op: 'heave'; axle: Axle }
  | { op: 'kind'; corner: CornerId } | { op: 'layout' } | { op: 'steered'; corner: CornerId } | { op: 'powered'; corner: CornerId }
  | { op: 'diffType'; id: string } | { op: 'hydraulics' }
  // (W8: a master cylinder's type; a valve's number of outputs.)
  | { op: 'mcType'; id: string } | { op: 'valveOutputs'; id: string }
  // (W9: a valve's kind, Fixed % or Knee and slope; W14: an ABS module's number of channels.)
  | { op: 'valveKind'; id: string } | { op: 'absChannels'; id: string }
  // (W11: a signal node's op, an Input's source and its corner.)
  | { op: 'signalOp'; id: string } | { op: 'signalSource'; id: string } | { op: 'signalCorner'; id: string }
  // (W13: a Tire model node's grip against temperature.)
  | { op: 'tireCompound'; id: string }
  // (Round 31, R1: a motor's torque reaction, on or off, and how it sits.)
  | { op: 'ptLayout'; key: 'reaction' | 'shaft' | 'spin' | 'sits'; motor?: string }
  // (Round 38: a Switch by hand or by itself, and the reading it goes by.)
  | { op: 'switchHow'; id: string } | { op: 'switchSource'; id: string } | { op: 'switchCorner'; id: string };
/** Round 38: what a small button on a row does: a Switch's input picked, inputs added; a node's versions. */
export type ActTo =
  | { op: 'switchPick'; id: string; input: number } | { op: 'switchInputs'; id: string; by: 1 | -1 }
  | { op: 'versionPick' | 'versionName' | 'versionRemove'; id: string; input: number } | { op: 'versionAdd'; id: string };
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
  /** Round 38: one of a few, this one in use or not (a Switch's inputs, a node's versions). */
  radio?: { on: boolean; disabled?: boolean; to: ActTo; title?: string };
  /** Round 38: small buttons. */
  acts?: { label: string; title: string; to: ActTo }[];
  /** Y2: a button (opens the Strength window at the node's corner). */
  action?: { label: string; to: 'strength'; title?: string };
  /**
   * Y3: a characteristic this node sets (its value in `text`), of the design `corner` uses; hovering it shows how
   * much each of that design's points moves it (none for the axle's roll stiffness: `of` is the axle then).
   */
  result?: { key: OutputKey | 'rollStiffness'; corner: CornerId; hint: string };
  /** W3: its socket takes (or gives) wires the user draws — wiring it changes the car (`wireFor`). */
  wire?: boolean;
  /** Round 28, C1: what dragging from its socket does (its tooltip), where it isn't the car's usual. */
  hint?: string;
  /** An expanded corner's own node: its right side goes to its parts, and whether a wire can be drawn from there. */
  outWire?: boolean;
  outHint?: string;
  /** Round 28, C3: a sentence (what's wrong with a linkage): its text wraps. */
  wrap?: boolean;
}

/**
 * Round 24, W3: what a wire the user draws or takes away does. Steering: the corner steers, straight from the
 * steering or through the power steering, or (`via` null) doesn't. Brake: the corner has a brake or none.
 */
export type WireOp =
  // (W7: `node`, a Steering or Power steering node added it's wired from.)
  | { op: 'steer'; corner: CornerId; via: 'direct' | 'assist' | null; node?: string }
  // W7: a Power steering node wired from a Steering node.
  | { op: 'assistFrom'; assist: string; rack: string }
  // W5: a corner's brake from a master cylinder or a proportioning valve's output (null: none); the handbrake on a corner.
  | { op: 'brake'; corner: CornerId; from: BrakeSource | null } | { op: 'hand'; corner: CornerId; on: boolean }
  // W8: a valve wired from a (Pedal) master cylinder (W14: or an ABS channel); a Handbrake or Steering brake master
  // cylinder on a corner.
  | { op: 'valveFrom'; valve: string; from: BrakeSource } | { op: 'lever'; corner: CornerId; mc: string; on: boolean }
  // W14: an ABS channel's line in, from a Pedal master cylinder or a valve's output (null: taken away).
  | { op: 'absIn'; abs: string; ch: number; from: BrakeSource | null }
  // W11: a signal node into another's input (null: taken away), or into a steering brake's Pull.
  | { op: 'signal'; to: string; input: 'a' | 'b'; from: string | null } | { op: 'pull'; mc: string; from: string | null }
  // W13: a corner wired to a Tire model node (null: taken away — it has the first one's tire).
  | { op: 'tire'; corner: CornerId; tire: string | null }
  // W4: the drive — from the motor or a differential's output to a corner (the motor straight to one: a hub motor) or
  // to a differential; `to` a corner or a differential's id. A cut takes the wire into `to` away.
  // (W6: from a motor added too.)
  | { op: 'drive'; from: DriveFrom; to: string } | { op: 'driveCut'; to: string }
  // Round 28, C1: inside a corner design, a mount moved to another part (`mounts.ts`); C3: a custom linkage's joints
  // and bodies (`linkageNodes.ts`).
  | MountOp | LinkageOp
  // Round 38: a Switch's wires, and an Aero node on the body (`switches.ts`).
  | SwitchOp
  // (C4: made a custom linkage, then the rewire done in it.)
  | ToCustomOp;
/** W3: what a node's mode switch changes (W4: the Brakes — W5: the master cylinder —, a differential; W5: the valve, the handbrake). */
export type ModeTo = 'aero' | 'tow' | 'powerSteering' | 'brakes' | 'valve' | 'handbrake' | { diff: string } | { aeroPart: string } | { assist: string }
  // (W8: a master cylinder or a valve added; W9: the first ABS module, or one added.)
  | { mc: string } | { valve: string } | 'abs' | { abs: string };
/** W3: a node's mode (On / Off / Bypass, those it has) and what it means there. */
export interface NodeModeSwitch { value: NodeMode; options: NodeMode[]; to: ModeTo; hints: Partial<Record<NodeMode, string>> }

/** What a node is (its header colour): a part of a corner, or one of the car's. */
export type NodeTone = ComponentId | 'body' | 'system' | 'axle' | 'grip' | 'group' | 'road' | 'groupIo' | 'linkage' | 'signal' | 'switch' | 'userGroup';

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
  /** W3: its mode (On / Off / Bypass), switched in its header. */
  mode?: NodeModeSwitch;
  /** W4: its name can be changed (`level/node id` in the design's `nodeNames`), and the name it has without one. */
  nameKey?: string;
  defaultTitle?: string;
  /** A corner node whose parts are shown beside it (`cornerExpand.ts`). */
  expanded?: boolean;
  /** What is left of a corner's node once it's ungrouped: its type and links, its parts free among the car's nodes. */
  loose?: boolean;
  /** A part of an ungrouped corner: which corner it is of (shown before its title). */
  tag?: string;
  /** Round 38: it can have versions of its values (what they're of: `versions.ts`); a group of the user's, closed. */
  versions?: string;
  userGroup?: boolean;
  /** W4: it can be taken out (a differential the user added or the settings made). */
  removable?: boolean;
}

/** W4: the nodes that can be added on the car (Add menu), and those the car has one of. */
export const ADDABLE = [
  { kind: 'diff', label: 'Differential', hint: 'Splits the drive between its two outputs: wire them to two corners of an axle, or to two differentials (between the front and the rear)' },
  // W6: as many motors as wanted — a hub motor at each wheel, an electric front and a gas rear.
  { kind: 'motor', label: 'Motor (Powertrain)', hint: 'A motor or engine of its own, with its own gear: wire it straight to a corner (a hub motor) or to a differential' },
  // W6: aero parts (a front wing, a rear wing), added together on the body.
  { kind: 'aero', label: 'Aero', hint: 'Drag and downforce of its own (a front wing, a rear wing…): added to the others on the body' },
  // W7: another rack on the same steering wheel (a rear rack for four-wheel steering), and assists of their own.
  { kind: 'steering', label: 'Steering', hint: 'Another rack or steering box on the same steering wheel, with its own ratio and travel limit (a rear rack for four-wheel steering: a negative ratio steers the other way). Wire it to the corners it steers' },
  { kind: 'psteer', label: 'Power steering', hint: 'An assist of its own, with its own power: wire a Steering node into it and it to the corners it assists' },
  // W8: master cylinders (on the pedal, a handbrake, a steering brake) and proportioning valves, as many as wanted.
  { kind: 'mc', label: 'Master cylinder', hint: 'On the brake pedal (two share it through a balance bar: one to the fronts, one to the rears), a handbrake, or a steering brake: its type in the node' },
  { kind: 'valve', label: 'Proportioning valve', hint: 'One input from a pedal master cylinder or an ABS channel, 1, 2 or 4 outputs: each output’s share of the braking, or (Knee and slope) the full pressure up to a knee, then a share of each bar above it' },
  // W9: ABS modules (W14: in the line, 1–4 channels).
  { kind: 'abs', label: 'ABS module', hint: 'In the brake line: 1 to 4 channels, each a line in (a pedal master cylinder or a valve’s output) and out (to corners or a valve). The corners it feeds don’t lock; a channel on both wheels of an axle holds them together (select-low)' },
  // W13: a kind of tire, wired to the corners that have it.
  { kind: 'tire', label: 'Tire model', hint: 'A kind of tire of its own (its grip model and grip vs temperature, a copy of the first one’s to start): wire it to the corners that have it' },
  // W11: signal and logic nodes (into a steering brake's Pull).
  ...SIGNAL_KINDS.map(([k, label, hint]) => ({ kind: `signal:${k}` as const, label, hint })),
  // Round 38: one of two or more like nodes passed on.
  { kind: 'switch', label: 'Switch', hint: 'Wire two or more like nodes in (two Steering nodes, two valves, two motors…) and its output to what they feed: pick the one in use, or let it change by itself while driving. The others stay connected' },
] as const;
export const ONE_ONLY = [
  { label: 'Trailer', hint: 'One trailer at the hitch' },
] as const;

export interface GraphEdge {
  id: string;
  from: string;
  fromRow: string;
  to: string;
  toRow: string;
  kind: SocketKind;
  /** What it carries is off (aero off, no bar, an axle not driven): drawn faint, still connected. */
  off?: boolean;
  /** W3: a wire the user can take away (dragged off its input, or picked and Delete), and what that does. */
  cut?: WireOp;
  /** Round 28, C3: a custom linkage's joint (its kind chosen on the wire's menu). */
  joint?: { corner: CornerId; id: string; kind: CustomJointKind };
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
  if (r.acts) return r.acts.reduce((w, a) => w + 14 + 6.6 * a.label.length, 0) + (r.text ? 6.6 * r.text.length : 0) + (r.radio ? 20 : 0);
  if (r.radio) return 20;
  if (r.checks) return r.checks.reduce((w, c) => w + 26 + 6.4 * c.label.length, 0) + (r.text ? 6.6 * r.text.length : 0);
  if (r.action) return 20 + 6.6 * r.action.label.length + (r.text ? 6.6 * r.text.length : 0);
  return r.text ? 6.6 * r.text.length : 0;
};
/** About how wide a node is drawn (its widest row or title), between its least and most width. */
export const nodeWidth = (n: Pick<GraphNode, 'rows' | 'title' | 'subtitle'> & Partial<Pick<GraphNode, 'mode' | 'opens' | 'userGroup' | 'loose' | 'tag'>>) => Math.min(400, Math.max(230,
  // (W3: the title beside its mode switch, ~46 px a choice; W4: and its rename / take-out buttons.)
  24 + 7.2 * n.title.length + (n.tag ? 30 : 0) + 62 + (n.mode ? 12 + 46 * n.mode.options.length : 0) + (n.userGroup ? 145 : n.loose ? 60 : n.opens ? 160 : 0), 24 + 6 * (n.subtitle?.length ?? 0),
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

/**
 * W3: what feeds a corner's steering — the steering, the power steering, or nothing. A corner behind the power
 * steering while it's Off is wired to it but doesn't steer (`powerSteering` set, `steered` not).
 */
export function steerVia(d: DesignState, id: CornerId): 'direct' | 'assist' | null {
  // (W7: wired to a node added — a rack straight, an assist through.)
  const own = d.steerNodes?.corners?.[id];
  if (own) return isAssistId(own) ? 'assist' : 'direct';
  const s = d.settings[id];
  if (!s.steered) return s.powerSteering === true && powerSteeringMode(d.nodeModes) === 'off' ? 'assist' : null;
  return s.powerSteering === false ? 'direct' : 'assist';
}

/** W3: a corner node's id (four on the car, one per corner). */
export const cornerNode = (id: CornerId) => `corner-${id}`;
const cornerOfNode = (nodeId: string): CornerId | null => {
  const m = /^corner-(FL|FR|RL|RR)$/.exec(nodeId);
  return m ? m[1] as CornerId : null;
};

/**
 * W3: what a wire the user draws from one socket to another does, or why it can't be drawn. The steering (straight,
 * or through the power steering) and the brakes reach the corners they're wired to; the rest of the car's wires are
 * fixed for now.
 */
export function wireFor(from: { node: string; row: string }, to: { node: string; row: string }, d?: DesignState, level: NodeLevel = 'car'): WireOp | Refusal {
  // Round 38: into or out of a Switch.
  const sw = switchWire(from, to, d, level);
  if (sw) return sw;
  // Round 28, C1: inside a corner design, a wire moves a mount.
  if (level !== 'car') {
    const root = d ? rootOf(level, d.links) : level;
    // (C3: in a custom corner, its joints and the coilover's body first.)
    const c = d ? resolvedCorner(d, root).geom : null;
    if (c && c.kind === 'custom' && c.custom) { const r = linkageWire(from, to, c.custom, root); if (r) return r; }
    return mountWire(from, to, d, root);
  }
  // (Round 38: an Aero node on the body: On.)
  if (from.row === 'air') return to.node === 'body' && to.row === 'aero' ? { op: 'air', node: from.node, on: true } : { refused: 'Aero goes on the body.' };
  const corner = cornerOfNode(to.node);
  const src = `${from.node}:${from.row}`;
  // W4: the drive — the motor's Drive or a differential's output, into a corner's Drive or a differential's input.
  const diffOut = /^(diff-[\w-]+):out([01])$/.exec(src);
  // (W6: from any motor — the first, the Powertrain, or one added.)
  const motorOut = /^(powertrain|motor-\d+):drive$/.exec(src);
  if (motorOut || diffOut) {
    const target = corner && to.row === 'drive' ? corner : /^diff-[\w-]+$/.test(to.node) && to.row === 'in' ? to.node : null;
    if (!target) return { refused: 'The drive goes to a corner’s Drive socket or a differential’s input.' };
    const from: DriveFrom = diffOut ? { diff: diffOut[1]!, out: Number(diffOut[2]) as 0 | 1 } : motorOut![1] === MAIN_MOTOR ? 'motor' : { motor: motorOut![1]! };
    const op: WireOp = { op: 'drive', from, to: target };
    if (d) { const r = wireDrive(drivelineOf(d), op.from, target); if ('refused' in r) return r; }
    return op;
  }
  // (W7: from any Steering or Power steering node — the first or one added; a Steering node into a Power steering node.)
  if (from.row === 'steer' && (isRackId(from.node) || isAssistId(from.node))) {
    if (isRackId(from.node) && isAssistId(to.node) && to.row === 'in') return { op: 'assistFrom', assist: to.node, rack: from.node };
    if (!corner || to.row !== 'steer') return { refused: isRackId(from.node) ? 'Steering goes to a corner’s Steering socket, or into a Power steering node.' : 'Power steering goes to a corner’s Steering socket.' };
    const node = from.node === MAIN_RACK || from.node === MAIN_ASSIST ? undefined : from.node;
    return { op: 'steer', corner, via: isAssistId(from.node) ? 'assist' : 'direct', ...(node ? { node } : {}) };
  }
  // W5, W8: a corner's brake from a Pedal master cylinder (its full pressure) or a valve's output; a valve's input from
  // a Pedal master cylinder; W14 (the user: "Pedal,abs,propotioning valve and then to the corner"): an ABS channel in
  // the line, from a Pedal master cylinder or a valve's output, to a corner or a valve's input — one valve and one ABS
  // module to a line, in either order. A Handbrake or Steering brake master cylinder to the same Brake socket (the
  // user: "allow more than one source into that corner's brake input").
  const valveOut = /^(valve(?:-\d+)?):out(\d)$/.exec(src);
  const absOut = /^(abs(?:-\d+)?):ch(\d)$/.exec(src);
  const toAbs = isAbsId(to.node) ? /^ch(\d)$/.exec(to.row) : null;
  const pressure = isMcId(from.node) && from.row === 'brake' ? from.node : valveOut ? `${valveOut[1]}:${valveOut[2]}` : absOut ? `${absOut[1]}:${absOut[2]}` : null;
  if (pressure) {
    if (isMcId(from.node) && d && mcOf(d, from.node)?.type !== 'pedal') return { refused: 'Only a pedal master cylinder gives pressure.' };
    if (isValveId(to.node) && to.row === 'in') {
      if (valveOut) return { refused: 'A proportioning valve’s output goes to a corner’s Brake socket or an ABS channel.' };
      if (d) { const no = feedRefusal(d, { valve: to.node }, pressure); if (no) return { refused: no }; }
      return { op: 'valveFrom', valve: to.node, from: pressure };
    }
    if (toAbs) {
      if (absOut) return { refused: 'An ABS channel goes to a corner’s Brake socket or a proportioning valve’s input.' };
      const ch = Number(toAbs[1]);
      if (d) { const no = feedRefusal(d, { abs: to.node, ch }, pressure); if (no) return { refused: no }; }
      return { op: 'absIn', abs: to.node, ch, from: pressure };
    }
    if (!corner || to.row !== 'brake') return { refused: valveOut ? 'A proportioning valve’s output goes to a corner’s Brake socket or an ABS channel.' : absOut ? 'An ABS channel goes to a corner’s Brake socket or a proportioning valve’s input.' : 'A master cylinder goes to a corner’s Brake socket, a proportioning valve’s input or an ABS channel.' };
    return { op: 'brake', corner, from: pressure };
  }
  if (isMcId(from.node) && (from.row === 'hand' || from.row === 'steerBrake')) {
    if (!corner || to.row !== 'brake') return { refused: from.row === 'hand' ? 'A handbrake goes to a corner’s Brake socket.' : 'A steering brake goes to a corner’s Brake socket.' };
    return { op: 'lever', corner, mc: from.node, on: true };
  }
  // W13: a Tire model node to a corner's Tire socket (the corner off its other tire).
  if (isTireId(from.node) && from.row === 'grip') {
    if (!corner || to.row !== 'grip') return { refused: 'A tire model goes to a corner’s Tire socket.' };
    return { op: 'tire', corner, tire: from.node };
  }
  // W11: a signal node's output into another's input, or a steering brake's Pull.
  if (isSignalId(from.node) && from.row === 'out') {
    if (isSignalId(to.node) && (to.row === 'a' || to.row === 'b')) {
      if (d) { const r = wireSignal(d.signals ?? [], from.node, to.node, to.row); if ('refused' in r) return r; }
      return { op: 'signal', to: to.node, input: to.row, from: from.node };
    }
    if (isMcId(to.node) && to.row === 'pull') {
      if (d && mcOf(d, to.node)?.type !== 'steer') return { refused: 'Only a steering brake has a Pull.' };
      return { op: 'pull', mc: to.node, from: from.node };
    }
    return { refused: 'A signal goes into another signal node’s input, or a steering brake’s Pull.' };
  }
  return { refused: 'This wire is fixed: the steering, the power steering, the brakes, the handbrakes, the drive, the tires and the signals can be wired.' };
}

/** W4: a corner's brake in a word or two (shown on its Brake socket; W5: and where it's wired from). */
function brakeWords(d: DesignState, id: CornerId): string {
  const m = brakeWired(d, id);
  if (!m) return 'none';
  if (d.settings[id].brake === 'none') return 'off';
  return m === 'inboard' ? 'inboard' : m === 'driveline' ? 'before the diff' : 'outboard';
}
/** W4: how a corner is driven (shown on its Drive socket). */
function driveWords(d: DesignState, dl: Driveline, id: CornerId): string {
  const src = sourceOf(dl, id);
  if (!src) return 'not driven';
  if (!driven(dl, id)) return 'off';
  return src.from === 'motor' ? 'hub motor' : 'through a differential';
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
  const psMode = powerSteeringMode(d.nodeModes);
  const angleSteer = d.geom.steerMechanism === 'arm' || d.geom.steerMechanism === 'centerLink';

  const veh = (id: string, label: string, k: VehicleKey): NodeRow => valueRow(id, label, input(v[k], VEHICLE_META[k].unit, { op: 'vehicle', key: k }, `vehicle.${k}`));
  const factor = d.strength.factor;
  const body: GraphNode = {
    id: 'body', tone: 'body', title: 'Body', subtitle: 'Sprung mass and chassis', x: 0, y: 0,
    // Every socket is always there (the user: a connection shouldn't disappear when a feature is off; the node
    // says it's off and its wire is faint).
    rows: [
      { id: 'aero', label: 'Aero', in: 'air', wire: true, hint: 'Aero nodes, or a Switch between them' },
      { id: 'hitch', label: 'Trailer hitch', in: 'hitch' },
      veh('mass', 'Mass (all of it)', 'mass'),
      veh('cgY', 'CG height', 'cgY'),
      veh('cgZ', 'CG from front axle (+ ahead)', 'cgZ'),
      veh('wb', 'Wheelbase', 'wheelbase'),
      // Round 31, R2: the frame twisting between its halves (0: rigid).
      veh('frameK', 'Frame twist stiffness (0 = rigid)', 'frameStiffness'),
      ...(v.frameStiffness.value > 0 ? [veh('frameAxis', 'Twist axis height (0 = automatic)', 'frameAxis'), veh('frameDamp', 'Twist damping', 'frameDamping')] : []),
      { id: 'factor', label: 'Parts’ safety factor', inputs: [{ field: { text: String(factor), value: factor }, unit: '×', to: { op: 'factor' }, title: 'The factor every part needs unless it has its own (Strength window)' }] },
      { id: 'chassis', label: 'Chassis mounts', out: 'body' },
    ],
  };
  // W3: on / off in the node's header (its mode), as every node that can be switched.
  const aero: GraphNode = {
    id: 'aero', tone: 'system', title: 'Aero', x: 0, y: 0, off: !d.aero.on,
    mode: { value: d.aero.on ? 'on' : 'off', options: ['on', 'off'], to: 'aero', hints: { on: 'Drag and downforce on the body', off: 'No aero forces (negligible)' } },
    rows: [
      ...(d.aero.on
        ? (['CdA', 'downF', 'downR'] as const).map((k) => valueRow(k, k === 'CdA' ? 'Drag area' : k === 'downF' ? 'Downforce area, front' : 'Downforce area, rear', input(d.aero[k], AERO_META[k].unit, { op: 'aero', key: k })))
        : []),
      { id: 'air', label: 'On the body', out: 'air', wire: true },
    ],
  };
  // W6 (the user: "Please also check for that same kind of connection for all the other nodes"): more Aero nodes — a front
  // wing, a rear wing… — each its own drag and downforce, added to the Aero's on the body.
  // Round 30, A3: a part of the aero file (version 2): its forces are the file's, On or Off; it stays while the file has it.
  const filePartOf = (name: string) => d.aero.file?.six?.parts.find((p) => p.name.toLowerCase() === name.toLowerCase());
  const aeroParts: GraphNode[] = (d.aeroParts ?? []).map((x) => (x.filePart ? {
    id: x.id, tone: 'system', title: x.filePart, subtitle: 'From the aero file', x: 0, y: 0, off: !x.on || !d.aero.on, removable: false,
    mode: { value: x.on ? 'on' : 'off', options: ['on', 'off'], to: { aeroPart: x.id }, hints: { on: 'Its forces and moments from the aero file, on the body', off: 'Left out (the rest of the file still counts)' } },
    rows: [
      { id: 'file', label: 'Aero file', text: (() => { const p = filePartOf(x.filePart); return p ? `${p.table.samples.length} sample${p.table.samples.length === 1 ? '' : 's'} at (${p.table.ref.x}, ${p.table.ref.y}, ${p.table.ref.z}) mm` : 'not in the file'; })() },
      { id: 'air', label: 'On the body', out: 'air' },
    ],
  } : {
    id: x.id, tone: 'system', title: 'Aero', subtitle: 'Added to the body’s aero', x: 0, y: 0, off: !x.on, removable: true,
    mode: { value: x.on ? 'on' : 'off', options: ['on', 'off'], to: { aeroPart: x.id }, hints: { on: 'Its drag and downforce on the body, added to the others', off: 'Not counted' } },
    rows: [
      ...(x.on ? AERO_PART_KEYS.map((k) => valueRow(k, k === 'CdA' ? 'Drag area' : k === 'downF' ? 'Downforce area, front' : 'Downforce area, rear', input(x[k], AERO_META[k].unit, { op: 'aeroPart', id: x.id, key: k }))) : []),
      { id: 'air', label: 'On the body', out: 'air', wire: true },
    ],
  }));
  const tow: GraphNode = {
    id: 'tow', tone: 'system', title: 'Trailer', x: 0, y: 0, off: !d.tow.on,
    mode: { value: d.tow.on ? 'on' : 'off', options: ['on', 'off'], to: 'tow', hints: { on: 'Towing a trailer', off: 'No trailer' } },
    rows: [
      ...(d.tow.on ? [valueRow('mass', 'Trailer mass', input(d.tow.trailerMass, TOW_META.trailerMass.unit, { op: 'tow', key: 'trailerMass' }))] : []),
      { id: 'hitch', label: 'At the hitch', out: 'hitch' },
    ],
  };
  const steerIn = (k: SteerKey) => input(d.steer[k], angleSteer ? (k === 'rackLimit' ? '°' : '°/rev') : STEER_META[k].unit, { op: 'steer', key: k }, `steer.${k}`);
  // (W7: the corners each Steering node reaches — straight, or through a Power steering node wired from it.)
  const rackUsed = (rack: string) => CORNER_IDS.some((id) => { const src = steerSourceOf(d, id); return !!src && rackOfNode(d, src) === rack; });
  const steering: GraphNode = {
    id: 'steering', tone: 'system', title: 'Steering', x: 0, y: 0,
    off: !rackUsed(MAIN_RACK),
    rows: [
      { id: 'mech', label: 'Mechanism', choice: { value: d.geom.steerMechanism ?? 'rack', options: [['rack', 'Rack'], ['arm', 'Steering arm'], ['centerLink', 'Pitman arm, center link']], to: { op: 'steerMech' } } },
      valueRow('ratio', 'Per steering-wheel turn', steerIn('cFactor')),
      valueRow('limit', 'Travel limit (±)', steerIn('rackLimit')),
      // W3: wired by the user — to a corner (it steers by hand) or to the power steering.
      { id: 'steer', label: 'Steering out', out: 'steer', wire: true },
    ],
  };
  // W3 (the user: "a power steering node can be put inbetween if it has power steering"): the corners wired from it
  // steer with its assist. Bypass: they steer by hand; Off: they don't steer (their wires stay, faint).
  const psUsed = CORNER_IDS.some((id) => steerSourceOf(d, id) === MAIN_ASSIST);
  const psteer: GraphNode = {
    id: 'psteer', tone: 'system', title: 'Power steering', x: 0, y: 0, off: psMode === 'off' || !psUsed,
    mode: {
      value: psMode, options: ['on', 'off', 'bypass'], to: 'powerSteering',
      hints: { on: 'Assists the steering of the corners wired from it', off: 'Stops the steering: the corners wired from it don’t steer', bypass: 'Passes the steering straight through: those corners steer by hand' },
    },
    rows: [
      // (W7: wired by the user from any Steering node.)
      { id: 'in', label: 'From the steering', in: 'steer', wire: true },
      psMode === 'on' ? valueRow('assist', 'Assist power', steerIn('assistPower')) : { id: 'assist', label: 'Assist', text: psMode === 'bypass' ? 'Bypassed: by hand' : 'Off: no steering' },
      { id: 'steer', label: 'To the corners', out: 'steer', wire: true },
    ],
  };
  // W7 (the user: a second Steering node is "another rack, own ratio"; several Power steering nodes, "each its own
  // assist"): the Steering and Power steering nodes added.
  const sn = d.steerNodes;
  const racks: GraphNode[] = (sn?.racks ?? []).map((r) => ({
    id: r.id, tone: 'system', title: 'Steering', subtitle: 'Another rack on the same steering wheel', x: 0, y: 0, off: !rackUsed(r.id), removable: true,
    rows: [
      valueRow('ratio', 'Per steering-wheel turn (− the other way)', input(r.cFactor, angleSteer ? '°/rev' : STEER_META.cFactor.unit, { op: 'steerRack', id: r.id, key: 'cFactor' })),
      valueRow('limit', 'Travel limit (±)', input(r.rackLimit, angleSteer ? '°' : STEER_META.rackLimit.unit, { op: 'steerRack', id: r.id, key: 'rackLimit' })),
      { id: 'steer', label: 'Steering out', out: 'steer', wire: true },
    ],
  }));
  const assists: GraphNode[] = (sn?.assists ?? []).map((a) => {
    const used = CORNER_IDS.some((id) => steerSourceOf(d, id) === a.id);
    return {
      id: a.id, tone: 'system', title: 'Power steering', subtitle: 'An assist of its own', x: 0, y: 0, off: a.mode === 'off' || !used, removable: true,
      mode: {
        value: a.mode, options: ['on', 'off', 'bypass'], to: { assist: a.id },
        hints: { on: 'Assists the steering of the corners wired from it', off: 'Stops the steering: the corners wired from it don’t steer', bypass: 'Passes the steering straight through: those corners steer by hand' },
      },
      rows: [
        { id: 'in', label: 'From the steering', in: 'steer', wire: true },
        a.mode === 'on' ? valueRow('assist', 'Assist power', input(a.assistPower, STEER_META.assistPower.unit, { op: 'assistPower', id: a.id })) : { id: 'assist', label: 'Assist', text: a.mode === 'bypass' ? 'Bypassed: by hand' : 'Off: no steering' },
        { id: 'steer', label: 'To the corners', out: 'steer', wire: true },
      ],
    };
  });
  // W4: the drive as wired — the motor's wires and the differentials (`driveline.ts`).
  const dl = drivelineOf(d);
  // W6 (the user: "the ability to have miltiple motors … hub motors are a seperate motor per wheel. Or, Maybe the rear
  // wheels are a gas motor and the front are electric"): each motor a node — its engine, its gear, its wires.
  const units = driveUnits(dl, d.settings);
  const motorNode = (id: string, pt: PowertrainSettings, removable: boolean): GraphNode => {
    const motor = id === MAIN_MOTOR ? undefined : id;
    const ptIn = (row: string, label: string, k: PtKey) => valueRow(row, label, input(pt[k], PT_META[k].unit, { op: 'powertrain', key: k, ...(motor ? { motor } : {}) }));
    const u = units.find((x) => x.motor === id);
    const f = u?.corners.some(isFront), r = u?.corners.some((c) => !isFront(c));
    // Round 31, R1: its torque reaction, and how it sits (automatic: from what it drives).
    const lay = motorLayout(pt, u?.corners ?? []);
    const lt = (key: 'reaction' | 'shaft' | 'spin' | 'sits') => ({ op: 'ptLayout' as const, key, ...(motor ? { motor } : {}) });
    const SITS: Record<string, string> = { front: 'In the front half', rear: 'In the rear half', axle: 'On the axle (an e-axle)' };
    const reactionRows = ((): NodeRow[] => {
      if (!u?.corners.length) return [];
      const head: NodeRow = { id: 'reaction', label: 'Torque reaction', checks: [{ label: 'On', value: lay.reaction, to: lt('reaction'), title: 'The driveshaft’s torque turns a solid axle it drives about the car’s length (moving load between its wheels) and the frame the other way' }] };
      if (!lay.reaction) return [head];
      const shafts = axleShafts(d);
      const what = (['front', 'rear'] as const).flatMap((axle) => {
        const sh = shafts[axle];
        if (!sh || motorOf(dl, axle === 'front' ? 'FL' : 'RL') !== id) return [];
        return [`${axle === 'front' ? 'Front' : 'Rear'}: ${sh.on === 'axle' ? 'turns the axle' : 'inside the frame'}`];
      });
      return [head,
        { id: 'shaft', label: 'Shaft', choice: { value: pt.shaft ?? 'auto', options: [['auto', `Automatic (${lay.shaft})`], ['lengthwise', 'Lengthwise'], ['crosswise', 'Crosswise']], to: lt('shaft') } },
        { id: 'spin', label: 'Spins, seen from the front', choice: { value: lay.spin, options: [['cw', 'Clockwise'], ['ccw', 'Counter-clockwise']], to: lt('spin') } },
        { id: 'sits', label: 'Sits', choice: { value: pt.sits ?? 'auto', options: [['auto', `Automatic (${SITS[lay.sits]!.toLowerCase()})`], ['front', SITS.front!], ['rear', SITS.rear!], ['axle', SITS.axle!]], to: lt('sits') } },
        { id: 'reacts', label: 'Reaction', text: what.length ? what.join('; ') : 'none (no lengthwise shaft)' },
      ];
    })();
    return {
      id, tone: 'system', title: 'Powertrain', subtitle: 'A motor or engine', x: 0, y: 0, off: !u?.corners.length, ...(removable ? { removable } : {}),
      rows: [
        { id: 'kind', label: 'Engine', choice: { value: pt.kind, options: [['none', 'None: the tires set the drive'], ['electric', 'Electric motor'], ['gas', 'Gas engine']], to: { op: 'ptKind', ...(motor ? { motor } : {}) } } },
        ...(pt.kind === 'none' ? [] : [ptIn('power', 'Peak power', 'peakPower'), ptIn('torque', 'Peak torque', 'peakTorque'), ptIn('ratio', 'Gear ratio', 'ratio')]),
        // (It drives both ends, not through one differential between them — a hub motor on one: by the drive split.)
        ...(f && r && u?.center === undefined ? [veh('split', 'Drive split, front', 'driveSplit')] : []),
        ...reactionRows,
        // W4: wired by the user — straight to a corner (a hub motor), or to a differential.
        { id: 'drive', label: 'Drive', out: 'drive', wire: true, ...(u?.corners.length ? { text: u.corners.join(', ') } : {}) },
      ],
    };
  };
  const powertrain = motorNode(MAIN_MOTOR, d.powertrain, false);
  const motors = (dl.motors ?? []).map((m) => motorNode(m.id, m.pt, true));
  // W5 (the user: "a master brake cylinder note that goes to a proportional valve that then goes to the corners. The
  // master cylinder can go straight to the corners but that would just bypass setting brake proportioning"; "Powered
  // … its own setting from the whole brakes on/off/passthrough"): the master cylinder (On / Off; the hydraulics
  // modelled or not its own setting), the proportioning valve (On / Off / Bypass) and the handbrake (On / Off).
  // W8 (the user: "Master cylinder and proportioning valve should be allowed to have multiple … a handbrake is a type of
  // master cylinder"): each master cylinder a node, its type in a drop-down; each valve a node, 1, 2 or 4 outputs.
  const b = d.brakes;
  const brIn = (id: string, label: string, k: BrakeKey) => valueRow(id, label, input(b[k], BRAKE_META[k].unit, { op: 'brake', key: k }));
  // (The hydraulics' split, front: from the master cylinders, calipers and valves, even with the hydraulics not modelled.)
  const own = brakesOf({ ...d, brakes: { ...b, on: true } })?.capacity.bias;
  const mcList = mcsOf(d), valveList = valvesOf(d);
  const firstPedal = mcList.find((m) => m.type === 'pedal')?.id;
  const dual = dualOf(d);
  const pedalCorners = (src: (s: string) => boolean) => CORNER_IDS.filter((id) => brakeWired(d, id) && src(brakeSource(d, id)));
  // (W10: the wheels tied on an axle, as the simulation sees them: a locked differential driving both, a brake before it.)
  const tieInfo = {
    settings: Object.fromEntries(CORNER_IDS.map((id) => [id, { brake: d.settings[id].brake, drive: d.settings[id].powered ? d.settings[id].drive : 'none' }])) as Parameters<typeof tiedToPartner>[0]['settings'],
    diff: { front: d.settings.FL.diff, rear: d.settings.RL.diff },
  };
  // (W14: a brake part's name in a line's words — its own name, else its kind and number.)
  const partName = (id: string) => {
    const own = d.nodeNames?.[`car/${id}`];
    if (own) return own;
    const base = isValveId(id) ? 'Valve' : isAbsId(id) ? 'ABS' : 'Master cylinder';
    const k = /-(\d+)$/.exec(id)?.[1];
    return k ? `${base} ${k}` : base;
  };
  const lineFrom = (src: BrakeSource | null) => {
    if (!src) return 'none';
    const p = parseSource(src);
    return 'mc' in p ? partName(p.mc) : 'valve' in p ? `${partName(p.valve)} out ${p.out + 1}` : `${partName(p.abs)} ch ${p.ch + 1}`;
  };
  const mcNode = (m: McSpec): GraphNode => {
    const on = mcOn(d, m.id);
    const to: ModeTo = m.id === MAIN_MC ? 'brakes' : m.id === MAIN_HANDBRAKE ? 'handbrake' : { mc: m.id };
    const typeRow: NodeRow = { id: 'type', label: 'Type', choice: { value: m.type, options: MC_TYPES, to: { op: 'mcType', id: m.id } } };
    const removable = m.id !== MAIN_MC && m.id !== MAIN_HANDBRAKE;
    if (m.type !== 'pedal') {
      const steer = m.type === 'steer';
      const used = leverCorners(d, m.id).length > 0;
      // (W10: a steering brake's corner tied to the other wheel on its axle brakes both, as a handbrake.)
      const tied = steer && on ? leverCorners(d, m.id).filter((c) => tiedToPartner(tieInfo, c)) : [];
      const from = m.from ?? STEER_BRAKE_FROM;
      return {
        id: m.id, tone: 'system', title: 'Master cylinder', subtitle: steer ? 'A steering brake lever' : 'A handbrake lever', x: 0, y: 0, off: !on || !used, ...(removable ? { removable } : {}),
        mode: { value: on ? 'on' : 'off', options: ['on', 'off'], to, hints: { on: steer ? 'Brakes the corner wired to it, on the inside of a tight turn' : 'Locks the corners wired to it when pulled', off: steer ? 'No steering brake' : 'No handbrake' } },
        rows: [
          typeRow,
          steer
            ? valueRow('from', 'Starts at', { ...input({ text: String(+from.toFixed(1)), value: from }, '%', { op: 'steerBrakeFrom', id: m.id }), title: 'Of the steering’s travel to the lock: past it, the corner wired here on the inside of the turn is braked, more as the steering turns, to its grip at the lock' })
            : { id: 'use', label: 'Pulled', text: 'by the Drift style, into each turn' },
          ...(steer ? [{ id: 'use', label: 'Pulled', text: m.pull ? 'by its signal, on the inside wheel' : 'on the inside wheel of a tight turn' } as NodeRow] : []),
          // (W11: its Pull, from a signal node: how hard, 0–1, in place of Starts at's rule.)
          ...(steer ? [{ id: 'pull', label: 'Signal in', in: 'signal', wire: true, text: m.pull ? 'how hard, 0–1: the signal wired here' : 'none: Starts at’s rule' } as NodeRow] : []),
          ...(tied.length ? [{ id: 'tied', label: '⚠ Tied', text: `${tied.join(', ')}: a locked differential or a brake before it ties the wheels, so it brakes both, as a handbrake` } as NodeRow] : []),
          // (W14: into the corners' Brake socket, with their pedal line.)
          steer ? { id: 'steerBrake', label: 'To the corners', out: 'brake', wire: true } : { id: 'hand', label: 'To the corners', out: 'brake', wire: true },
        ],
      };
    }
    // A Pedal one: the circuits it feeds (straight, or through a valve wired from it) set which bore it shows.
    const feeds = (['front', 'rear'] as const).filter((a) => axleMc(d, a === 'front') === m.id);
    // (W14: straight, or through a valve and an ABS module, in either order.)
    const used = pedalCorners((s) => sourceMc(d, s) === m.id).length > 0;
    return {
      id: m.id, tone: 'system', title: 'Master cylinder', subtitle: 'On the brake pedal', x: 0, y: 0, off: !on || !used, ...(removable ? { removable } : {}),
      mode: { value: on ? 'on' : 'off', options: ['on', 'off'], to, hints: { on: 'The pedal’s pressure to the corners and valves wired to it', off: 'No pressure: the corners wired to it or its valves don’t brake (their wires stay, faint)' } },
      rows: [
        typeRow,
        ...(m.id === firstPedal ? [
          { id: 'hyd', label: 'Hydraulics', choice: { value: b.on ? 'on' : 'off', options: [['on', 'Modelled'], ['off', 'Not modelled: always enough']], to: { op: 'hydraulics' } } } as NodeRow,
          ...(b.on ? [brIn('pedal', 'Most pedal force', 'maxPedalForce'), brIn('ratio', 'Pedal ratio', 'pedalRatio'), brIn('boost', 'Booster gain', 'boost')] : []),
        ] : [{ id: 'pedalShared', label: 'Pedal', text: 'shared: its force, ratio and booster on the first' } as NodeRow]),
        ...(b.on ? (feeds.length === 2
          ? [brIn('boreF', 'Bore, front circuit', 'mcBoreF'), brIn('boreR', 'Bore, rear circuit', 'mcBoreR')]
          : feeds.length === 1 ? [brIn('bore', 'Bore', feeds[0] === 'front' ? 'mcBoreF' : 'mcBoreR')]
          : [{ id: 'bore', label: 'Bore', text: 'set once it feeds an axle' } as NodeRow]) : []),
        // (Two on the pedal: a balance bar shares its force between them.)
        ...(b.on && dual && feeds.length === 1 ? [feeds[0] === 'front'
          ? brIn('balance', 'Balance bar share', 'balanceFront')
          : valueRow('balance', 'Balance bar share', input({ text: String(+(100 - b.balanceFront.value).toFixed(2)), value: 100 - b.balanceFront.value }, '%', { op: 'balanceRear' }))] : []),
        ...(m.id === firstPedal && own !== undefined && Number.isFinite(own) ? [{ id: 'own', label: 'The hydraulics’ split, front', text: `${(own * 100).toFixed(1)} %` } as NodeRow] : []),
        // Wired by the user: straight to a corner (its full pressure), or to a valve's input.
        { id: 'brake', label: 'Pressure', out: 'brake', wire: true },
      ],
    };
  };
  const mcNodes = mcList.map(mcNode);
  // W8 (the user: a valve is "1 input and 1, 2, or 4 outputs with a valve to control flow between each. 50% would be
  // 50% of the flow to output 1 in a setup with 2"): Fixed %, each output's share of the braking its outputs make.
  const valveNode = (v: ValveSpec): GraphNode => {
    const vm = valveModeOf(d, v.id);
    const used = pedalCorners((s) => chainOf(d, s).valve?.id === v.id).length > 0;
    const shares = valveShares(d, v);
    const knee = v.kind === 'knee';
    const num = (x: number) => ({ text: String(+x.toFixed(2)), value: x });
    const outRow = (k: number): NodeRow => {
      const label = v.outputs === 1 ? (knee ? 'Output: knee, slope' : 'Pressure passed') : `Output ${k + 1}${knee ? ': knee, slope' : ''}`;
      if (vm !== 'on') return { id: `out${k}`, label, text: vm === 'bypass' ? 'bypassed: full pressure' : 'off: no pressure', out: 'brake', wire: true };
      // (W9: Knee and slope — the full pressure up to its knee, then its slope of each bar above it.)
      if (knee) {
        return {
          id: `out${k}`, label, out: 'brake', wire: true,
          inputs: [
            { ...input(num(kneeOf(v, k)), 'bar', { op: 'valveKnee', id: v.id, out: k, key: 'knee' }), title: 'Knee: the full pressure passes up to it' },
            { ...input(num(slopeOf(v, k)), '%', { op: 'valveKnee', id: v.id, out: k, key: 'slope' }), title: 'Slope: the share of each bar above the knee it passes' },
          ],
        };
      }
      const f = shares[k] ?? 0;
      return { ...valueRow(`out${k}`, label, input(num(f), '%', { op: 'valveShare', id: v.id, out: k })), out: 'brake', wire: true };
    };
    return {
      id: v.id, tone: 'system', title: 'Proportioning valve', subtitle: v.outputs === 1 ? 'Lowers its circuit’s pressure' : 'Shares the braking between its outputs', x: 0, y: 0,
      off: !pressureReaches(d, v.from) || vm === 'off' || !used, ...(v.id !== MAIN_VALVE ? { removable: true } : {}),
      mode: {
        value: vm, options: ['on', 'off', 'bypass'], to: v.id === MAIN_VALVE ? 'valve' : { valve: v.id },
        hints: {
          on: knee ? 'Each output passes the full pressure up to its knee, then its slope of each bar above it: the bias moves with how hard the car brakes'
            : v.outputs === 1 ? 'Passes the share of its input’s pressure set' : 'Each output gets its share of the braking: the one that would get more is lowered (it can’t raise one)',
          off: 'Passes no pressure: the corners wired from it don’t brake (their wires stay, faint)',
          bypass: 'Passes the pressure straight through: those corners brake as if wired from the master cylinder',
        },
      },
      rows: [
        { id: 'in', label: 'Pressure in', in: 'brake', wire: true, text: lineFrom(v.from) },
        // (W9: Fixed % or Knee and slope.)
        { id: 'kind', label: 'Valve', choice: { value: knee ? 'knee' : 'fixed', options: VALVE_KINDS, to: { op: 'valveKind', id: v.id } } },
        { id: 'outputs', label: 'Outputs', choice: { value: String(v.outputs), options: [['1', '1'], ['2', '2'], ['4', '4']], to: { op: 'valveOutputs', id: v.id } } },
        ...Array.from({ length: v.outputs }, (_, k) => outRow(k)),
        ...(!knee && vm === 'on' && v.outputs > 1 && Math.abs(shares.reduce((a, x) => a + x, 0) - 100) > 0.01 ? [{ id: 'sum', label: 'Shares add to', text: `${shares.reduce((a, x) => a + x, 0).toFixed(1)} % (used as their parts of it)` } as NodeRow] : []),
      ],
    };
  };
  const valveNodes = valveList.map(valveNode);
  // W9 (the user: "we need a node for an ABS module"); W14 (the user: "Pedal,abs,propotioning valve and then to the
  // corner"; "Channels 1–4"): each ABS module in the line, each channel a line in and a line out.
  const absList = absModulesOf(d);
  const absNodes: GraphNode[] = absList.map((a) => {
    const am = absModeOf(d, a.id);
    const n = channelsOf(a);
    const used = absWiredTo(d, a.id).length > 0;
    const chRow = (k: number): NodeRow => {
      const on = absWiredTo(d, a.id, k);
      const valves = valveList.filter((v) => v.from === `${a.id}:${k}`).map((v) => partName(v.id));
      const to = [...on, ...valves];
      // (Select-low: one channel on both wheels of an axle.)
      const low = on.some((c) => absLowFor(d, c));
      return { id: `ch${k}`, label: n === 1 ? 'Channel' : `Channel ${k + 1}`, in: 'brake', out: 'brake', wire: true, text: `${lineFrom(absInput(d, a, k))} → ${to.length ? to.join(', ') : 'none'}${low ? ' (select-low)' : ''}` };
    };
    return {
      id: a.id, tone: 'system', title: 'ABS module', subtitle: n === 1 ? 'Anti-lock brakes, one channel' : `Anti-lock brakes, ${n} channels`, x: 0, y: 0, off: am === 'off' || !used, ...(a.id !== MAIN_ABS ? { removable: true } : {}),
      mode: {
        value: am, options: ['on', 'off', 'bypass'], to: a.id === MAIN_ABS ? 'abs' : { abs: a.id },
        hints: {
          on: 'The corners it feeds don’t lock: a tire braked past its grip is held at it (a channel on both wheels of an axle holds both at the grip of the one with less: select-low)',
          off: 'Passes no pressure: the corners it feeds don’t brake (their wires stay, faint)',
          bypass: 'Passes the pressure straight through, no anti-lock: a tire braked past its grip locks and slides',
        },
      },
      rows: [
        { id: 'channels', label: 'Channels', choice: { value: String(n), options: [['1', '1'], ['2', '2'], ['3', '3'], ['4', '4']], to: { op: 'absChannels', id: a.id } } },
        ...Array.from({ length: n }, (_, k) => chRow(k)),
      ],
    };
  });
  // W11 (the user: "a speed range and steering angle nodes … regular logic nodes like add/subtract/multiply/divide/or/
  // and/nor/xor"): the signal and logic nodes, each its inputs, its settings and its output.
  const sigList = d.signals ?? [];
  const signalNodes: GraphNode[] = sigList.map((n: SignalNodeSpec): GraphNode => {
    const num = (key: 'value' | 'lo' | 'hi', label: string, title: string) => {
      const v = n[key] ?? (key === 'hi' ? 1 : 0);
      return valueRow(key, label, { ...input({ text: String(+v.toFixed(4)), value: v }, '', { op: 'signalNum', id: n.id, key }), title });
    };
    const ins = opInputs(n.op);
    const rows: NodeRow[] = [];
    if (n.op === 'input') {
      rows.push({ id: 'source', label: 'Reads', choice: { value: n.source ?? 'speed', options: SIGNAL_SOURCES.map(([s, l, u]) => [s, `${l} (${u})`] as [string, string]), to: { op: 'signalSource', id: n.id } } });
      if (PER_WHEEL.includes(n.source ?? 'speed')) rows.push({ id: 'corner', label: 'Wheel', choice: { value: n.corner ?? 'FL', options: CORNER_IDS.map((c) => [c, c] as [string, string]), to: { op: 'signalCorner', id: n.id } } });
    } else if (n.op === 'value') rows.push(num('value', 'Value', 'The number it gives'));
    else {
      const ops = opsLike(n.op);
      if (ops.length > 1) rows.push({ id: 'op', label: 'Does', choice: { value: n.op, options: ops.map((o) => [o, opLabel(o)] as [string, string]), to: { op: 'signalOp', id: n.id } } });
      rows.push({ id: 'a', label: ins === 2 ? 'A' : 'In', in: 'signal', wire: true });
      if (ins === 2) rows.push({ id: 'b', label: 'B', in: 'signal', wire: true });
      if (n.op === 'inRange' || n.op === 'scale') {
        rows.push(num('lo', 'From', n.op === 'inRange' ? 'Its low end: 1 from here to its high end' : 'Its low end: 0 here'));
        rows.push(num('hi', 'To', n.op === 'inRange' ? 'Its high end' : 'Its high end: 1 here'));
      }
    }
    const unit = n.op === 'input' ? signalSourceOf(n.source)[2] : ['gt', 'lt', 'inRange', 'and', 'or', 'not', 'nand', 'nor', 'xor', 'xnor'].includes(n.op) ? '1 or 0' : n.op === 'scale' ? '0–1' : '';
    rows.push({ id: 'out', label: unit ? `Out (${unit})` : 'Out', out: 'signal', wire: true });
    const subtitle = n.op === 'input' ? `${signalSourceOf(n.source)[1]}${PER_WHEEL.includes(n.source ?? 'speed') ? `, ${n.corner ?? 'FL'}` : ''}` : n.op === 'value' ? undefined : opLabel(n.op);
    return { id: n.id, tone: 'signal', title: signalTitle(n), ...(subtitle ? { subtitle } : {}), x: 0, y: 0, removable: true, rows };
  });
  const absOn = absCorners(d);
  const hbCorners = handbrakeCorners(d), sbCorners = steerBrakeCorners(d);
  const leverWired = (type: 'handbrake' | 'steer', id: CornerId) => mcList.some((m) => m.type === type && leverCorners(d, m.id).includes(id));
  /** W14: what reaches a corner's one Brake socket, in a few words: its brake, ABS, a handbrake, a steering brake. */
  const brakeText = (id: CornerId) => {
    const parts = [brakeWords(d, id)];
    if (brakeWired(d, id) && d.settings[id].brake !== 'none' && absOn.includes(id)) parts.push(absLowFor(d, id) ? 'ABS, select-low' : 'ABS');
    if (hbCorners.includes(id)) parts.push('handbrake'); else if (leverWired('handbrake', id)) parts.push('handbrake off');
    if (sbCorners.includes(id)) parts.push('steering brake'); else if (leverWired('steer', id)) parts.push('steering brake off');
    return parts.join(' · ');
  };

  // W4 (the user: "theres a diff node that can split the motor out to 2 ouputs that the user can select goes to which
  // corners they want … a diff between 2 diffs too"; "the front and rear diff don't need to be titled differently"):
  // each differential a node of its own — its input, its type, two outputs — added, wired and taken out by the user.
  const diffs: GraphNode[] = dl.diffs.map((x): GraphNode => {
    const live = driven(dl, x.id) && x.mode !== 'off';
    // (Between the front and the rear: open, it shares the drive by the split.)
    const between = isCenter(dl, x.id);
    return {
      id: x.id, tone: 'system', title: 'Differential', x: 0, y: 0, off: !live, removable: true,
      mode: {
        value: x.mode ?? 'on', options: ['on', 'off', 'bypass'], to: { diff: x.id },
        hints: { on: 'Splits the drive as its type says', off: 'Passes no drive: what it’s wired to isn’t driven (the wires stay, faint)', bypass: 'Passes the drive straight through: locked' },
      },
      rows: [
        { id: 'in', label: 'Drive in', in: 'drive', wire: true },
        x.mode === 'bypass'
          ? { id: 'type', label: 'Type', text: 'Bypassed: locked' }
          : { id: 'type', label: 'Type', choice: { value: x.type, options: [['open', 'Open'], ['lsd', 'Limited-slip'], ['locked', 'Locked / welded']], to: { op: 'diffType', id: x.id } } },
        ...(between && x.type === 'open' && x.mode !== 'bypass' ? [veh('split', 'Split, front', 'driveSplit')] : []),
        // Round 31, R1: an axle's differential: its ring and pinion (the driveshaft's torque is the wheels' ÷ it).
        ...(between ? [] : ((): NodeRow[] => {
          const fd = x.finalDrive && x.finalDrive > 0 ? x.finalDrive : DEFAULT_FINAL_DRIVE;
          const rows: NodeRow[] = [valueRow('final', 'Final drive ratio', input({ text: String(+fd.toFixed(3)), value: fd }, ':1', { op: 'diffFinal', id: x.id }))];
          const m = x.outs.map((o) => (o ? motorOf(dl, o) : null)).find((v) => v);
          const pt = m ? motorPt(d, dl, m) : undefined;
          if (pt && pt.kind !== 'none' && fd > pt.ratio.value) rows.push({ id: 'finalNote', label: 'Note', text: `More than the motor’s overall gear ratio (${+pt.ratio.value.toFixed(2)}:1)`, wrap: true });
          return rows;
        })()),
        { id: 'out0', label: 'Output 1', out: 'drive', wire: true },
        { id: 'out1', label: 'Output 2', out: 'drive', wire: true },
      ],
    };
  });
  // Each axle: its shared parts, its tires' grip.
  const axles: GraphNode[] = [];
  const grips: GraphNode[] = [];
  for (const axle of ['front', 'rear'] as const) {
    const ids = CORNER_IDS.filter((id) => axleOf(id) === axle);
    const name = axle === 'front' ? 'Front' : 'Rear';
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
  }
  // W13: each kind of tire a Tire model node (the user: "a tire model node that can connect to multiple corners"),
  // wired to the corners that have it.
  for (const t of d.tires) {
    const on = cornersOfTire(d.tires, t.id);
    grips.push({
      id: t.id, tone: 'grip', title: 'Tire model', subtitle: on.length ? `On ${on.length === 4 ? 'every corner' : on.join(', ')}` : 'On no corner', x: 0, y: 0,
      off: !on.length, ...(d.tires.length > 1 ? { removable: true } : {}),
      rows: [
        { id: 'model', label: 'Model', text: t.file ? t.file.name : 'Simple coefficients' },
        { id: 'temp', label: 'Grip vs temperature', choice: { value: t.compound, options: TIRE_COMPOUNDS.map((c): [string, string] => [c, COMPOUND_LABEL[c]]), to: { op: 'tireCompound', id: t.id } } },
        { id: 'grip', label: 'To the tires', out: 'grip', wire: true },
      ],
    });
  }

  const links = d.cornerLinks ?? [];
  // W3 (the user agreed: four corner nodes, as Blender's node groups): one node per corner, each with its own wires.
  // Linked corners use one design (a node group used more than once): each says which design and who shares it,
  // and opening any of them edits that design.
  const letter = (root: CornerId) => 'ABCD'[groups.findIndex((g) => g.root === root)] ?? '?';
  const cornerNodes: GraphNode[] = CORNER_IDS.map((id) => {
    const root = rootOf(id, d.links);
    const g = groups.find((x) => x.root === root)!;
    const c = resolvedCorner(d, root);
    const others = g.corners.filter((x) => x !== id);
    const s = d.settings[id];
    return {
      id: cornerNode(id), tone: 'group', title: ONE_NAME[id], subtitle: `Design ${letter(root)} · ${kindName(c)}`, x: 0, y: 0, opens: root, pick: { corner: id },
      // Every input always has its socket; its wire shows whether it reaches this corner (steering and brakes: wire them).
      rows: [
        { id: 'body', label: 'Body', in: 'body' },
        { id: 'steer', label: 'Steering', in: 'steer', wire: true },
        { id: 'bar', label: 'Axle bar / heave', in: 'bar' },
        // W4: the drive and the brake each on its own socket, with what it is (the user: "Powered should be its own
        // setting"): wired from the motor (a hub motor) or a differential; from the brakes.
        { id: 'drive', label: 'Drive', in: 'drive', wire: true, text: driveWords(d, dl, id) },
        // W14 (the user: "only have 1 brake on the corners instead of a brake/handbrake/abs/steering brake … allow more
        // than one source into that corner's brake input"): the pedal's line (through its valve and ABS channel, as
        // wired), a handbrake and a steering brake, all into the one Brake socket; what reaches it in its words.
        { id: 'brake', label: 'Brake', in: 'brake', wire: true, text: brakeText(id) },
        // (W13: from the Tire model node it's wired to; none: the first one's.)
        { id: 'grip', label: 'Tire', in: 'grip', wire: true, text: tireWired(d.tires, id) ? tireName(d.tires, tireOf(d.tires, id).id, d.nodeNames) : `none: ${tireName(d.tires, d.tires[0]!.id, d.nodeNames)}’s` },
        { id: 'link', label: 'Link to another corner', in: 'link', out: 'link' },
        { id: 'shared', label: 'Design shared with', text: others.length ? others.join(', ') : 'none (its own)' },
        { id: 'kind', label: 'Type', choice: { value: c.geom.kind ?? 'doubleWishbone', options: SUSPENSION_KINDS.map((k): [string, string] => [k, SUSPENSION_LABELS[k].replace(/\s*\(.*$/, '')]), to: { op: 'kind', corner: id } } },
        valueRow('spring', 'Spring rate', input(c.spring.springRate, SPRING_META.springRate.unit, { op: 'spring', key: 'springRate' }, lockKeys.field(root, 'spring', 'springRate'))),
        ...resultRows(designOut(c), ['rcHeight', 'camberGain'], id),
        { id: 'tire', label: 'Tire', text: `${c.geom.dual ? '2 × ' : ''}${c.tireSizeText || `${f0(c.geom.scalars.tireDiameter.value)} mm`}` },
        { id: 'contact', label: 'Contact patch', out: 'contact' },
      ],
    };
  });
  const road: GraphNode = { id: 'road', tone: 'road', title: 'Road', subtitle: 'The tests drive the car on it', x: 0, y: 0, rows: [{ id: 'contact', label: 'Contact patches', in: 'contact' }] };

  // Left to right as the car is built: the body and what acts on it, the systems, what each axle shares (the diffs
  // the powertrain feeds, the bars, the tires' grip), the corners, the road under them.
  // (W11: the signal nodes in a column of their own at the left, feeding the systems.)
  stack([...(signalNodes.length ? [signalNodes] : []), [body, aero, ...aeroParts, tow], [steering, ...racks, psteer, ...assists, powertrain, ...motors, ...mcNodes], [...valveNodes, ...absNodes, ...diffs], [...axles, ...grips], cornerNodes, [road]]);
  const nodes = [...signalNodes, body, aero, ...aeroParts, tow, steering, ...racks, psteer, ...assists, powertrain, ...motors, ...mcNodes, ...valveNodes, ...absNodes, ...diffs, ...axles, ...grips, ...cornerNodes, road];

  // Two kinds of wire. Between the car's own systems (aero and the trailer on the body, the steering into the power
  // steering, the powertrain to each differential, each axle's bar to its corners) the wire is always drawn, faint
  // while what it carries is off. To a corner from the steering, the power steering, the brakes or the drive, the
  // wire is what the corner gets: the steering and the brakes are wired by the user (`cut`: taking it away).
  const edges: GraphEdge[] = [];
  edges.push(edge('aero', 'air', 'body', 'aero', 'air', !d.aero.on));
  for (const x of d.aeroParts ?? []) edges.push(edge(x.id, 'air', 'body', 'aero', 'air', !x.on));
  edges.push(edge('tow', 'hitch', 'body', 'hitch', 'hitch', !d.tow.on));
  // (W7: each Power steering node from the Steering node it's wired from.)
  edges.push(edge(rackOfNode(d, MAIN_ASSIST), 'steer', 'psteer', 'in', 'steer', !psUsed));
  for (const a of sn?.assists ?? []) edges.push(edge(a.from, 'steer', a.id, 'in', 'steer', !CORNER_IDS.some((id) => steerSourceOf(d, id) === a.id)));
  // W5, W8: each valve from the master cylinder it's wired to (faint while it's Off or the valve feeds no corner). A
  // valve always has one: wiring another master cylinder into it moves the wire.
  // W11: the signals' wires, and each steering brake's Pull.
  for (const n of sigList) for (const k of ['a', 'b'] as const) {
    const from = n[k];
    if (from) edges.push({ ...edge(from, 'out', n.id, k, 'signal'), cut: { op: 'signal', to: n.id, input: k, from: null } });
  }
  for (const m of mcList) if (m.type === 'steer' && m.pull) edges.push({ ...edge(m.pull, 'out', m.id, 'pull', 'signal', !mcOn(d, m.id)), cut: { op: 'pull', mc: m.id, from: null } });
  for (const v of valveList) {
    // (W14: from a master cylinder or an ABS channel.)
    const used = pedalCorners((s) => chainOf(d, s).valve?.id === v.id).length > 0;
    const n = sourceNode(v.from);
    edges.push(edge(n.node, n.row, v.id, 'in', 'brake', !pressureReaches(d, v.from) || !used));
  }
  // W14: each ABS channel's line in (faint where the pressure doesn't reach it or it feeds nothing).
  for (const a of absList) {
    for (let k = 0; k < channelsOf(a); k++) {
      const src = absInput(d, a, k);
      if (!src) continue;
      const n = sourceNode(src);
      const used = pedalCorners((s) => { const c = chainOf(d, s).abs; return c?.id === a.id && c.ch === k; }).length > 0;
      edges.push({ ...edge(n.node, n.row, a.id, `ch${k}`, 'brake', !pressureReaches(d, src) || !used), cut: { op: 'absIn', abs: a.id, ch: k, from: null } });
    }
  }
  for (const id of CORNER_IDS) {
    const cid = cornerNode(id);
    const s = d.settings[id];
    const axle = axleOf(id);
    edges.push(edge('body', 'chassis', cid, 'body', 'body'));
    // (W7: from whichever Steering or Power steering node it's wired to; faint behind one that's Off.)
    const src = steerSourceOf(d, id);
    if (src) edges.push({ ...edge(src, 'steer', cid, 'steer', 'steer', !lets(d, src)), cut: { op: 'steer', corner: id, via: null } });
    // (W4–W5: from a master cylinder or a valve's output; where the pressure doesn't reach — either Off — the wire stays, faint.)
    if (brakeWired(d, id)) {
      const src = brakeSource(d, id);
      const n = sourceNode(src);
      edges.push({ ...edge(n.node, n.row, cid, 'brake', 'brake', !pressureReaches(d, src)), cut: { op: 'brake', corner: id, from: null } });
    }
    // (W8: each Handbrake and Steering brake master cylinder to the corners wired to it — W14: into their Brake socket.)
    for (const m of mcList) {
      if (m.type === 'pedal' || !leverCorners(d, m.id).includes(id)) continue;
      const row = m.type === 'steer' ? 'steerBrake' : 'hand';
      edges.push({ ...edge(m.id, row, cid, 'brake', 'brake', !mcOn(d, m.id)), cut: { op: 'lever', corner: id, mc: m.id, on: false } });
    }
    edges.push(edge(`axle-${axle}`, 'bar', cid, 'bar', 'bar', !axleOn(d, axle)));
    // (W13: from its Tire model node, when wired to one.)
    const tire = d.tires.find((t) => t.corners.includes(id));
    if (tire) edges.push({ ...edge(tire.id, 'grip', cid, 'grip', 'grip'), cut: { op: 'tire', corner: id, tire: null } });
    edges.push(edge(cid, 'contact', 'road', 'contact', 'contact'));
  }
  // W4: the drive as wired: the motor's wires and each differential's two outputs, faint where no drive gets through
  // (a differential Off on the way, or not wired to the motor).
  const nodeOf = (t: string) => (isCornerTarget(t) ? { node: cornerNode(t), row: 'drive' } : { node: t, row: 'in' });
  for (const [id, to] of [[MAIN_MOTOR, dl.motor], ...(dl.motors ?? []).map((m) => [m.id, m.to] as const)] as const) {
    for (const t of to) { const n = nodeOf(t); edges.push({ ...edge(id, 'drive', n.node, n.row, 'drive', !driven(dl, t)), cut: { op: 'driveCut', to: t } }); }
  }
  for (const x of dl.diffs) x.outs.forEach((t, k) => {
    if (!t) return;
    const n = nodeOf(t);
    edges.push({ ...edge(x.id, `out${k}`, n.node, n.row, 'drive', !driven(dl, t)), cut: { op: 'driveCut', to: t } });
  });
  for (const l of links) if (l.a !== l.b) edges.push(edge(cornerNode(l.a), 'link', cornerNode(l.b), 'link', 'link'));
  return { nodes, edges: dedupe(edges) };
}

const dedupe = (edges: GraphEdge[]) => [...new Map(edges.map((e) => [e.id, e])).values()];

// ── Inside a corner design ───────────────────────────────────────────────────────────────────────────────────

const PIVOTS = new Set<PointKey>(['ucaFwd', 'ucaAft', 'lcaFwd', 'lcaAft', 'rkrPiv1', 'rkrPiv2', 'strPiv1', 'strPiv2', 'idlPiv1', 'idlPiv2', 'phChs']);
const MOUNTS = new Set<PointKey>(['dmpChassis', 'dmpArm', 'secChassis', 'secArm']);
/** What kind of joint a hardpoint is (its wire's colour). */
export const jointKind = (k: PointKey): SocketKind => (k === 'wheelCenter' ? 'hub' : PIVOTS.has(k) ? 'pivot' : MOUNTS.has(k) ? 'mount' : 'ball');

const PART_ORDER: ComponentId[] = ['chassis', 'rack', 'uca', 'lca', 'tieRod', 'spring', 'second', 'upright', 'wheel'];
/** The parts the Strength window lists rows for (its arms, links, joints, tie rod, pushrod and coilover). */
const STRENGTH_PARTS: ComponentId[] = ['uca', 'lca', 'tieRod', 'spring', 'second'];
const BEAMS: SuspensionKind[] = ['twistBeam', 'beamLeaf', 'beam4', 'beam3', 'beamWatts'];

function groupGraph(d: DesignState, level: CornerId): NodeGraph {
  const group = designGroups(d).find((g) => g.root === rootOf(level, d.links)) ?? { root: level, corners: [level], title: ONE_NAME[level] };
  const c = resolvedCorner(d, group.root);
  const g = c.geom;
  const kind = g.kind ?? 'doubleWishbone';
  const layout = g.springLayout ?? 'coilover';
  const defs = componentDefs(g.damperArm, kind, layout, g.pushrodOn ?? 'lca', g.steerMechanism ?? 'rack', !!g.steeredAxle, g.second);
  // (C3: a custom linkage's steering rack is a body of it: its node is there for its joints.)
  const link = kind === 'custom' ? g.custom : undefined;
  const present = PART_ORDER.filter((id) => (!defs[id].absent || (link && id === 'rack')) && (defs[id].points.length > 0 || id === 'wheel' || id === 'upright' || (link && id === 'rack')));
  const parentsOf = (id: ComponentId) => defs[id].parents.filter((p) => present.includes(p));
  const childrenOf = (id: ComponentId) => present.filter((c2) => parentsOf(c2).includes(id));
  const shared = (a: ComponentId, b: ComponentId) => defs[a].points.filter((k) => defs[b].points.includes(k));

  const steers = group.corners.some((id) => d.settings[id].steered);
  const powered = group.corners.some((id) => d.settings[id].powered);
  const brakes = group.corners.map((id) => d.settings[id].brake).filter((b) => b !== 'none');
  const barAxles = [...new Set(group.corners.map(axleOf))].filter((a) => axleOn(d, a));
  // (C1: where the drop link and the brake are; each part they may go on has their socket, wired or not.)
  const barPart = mountOn(d, group.root, 'bar');
  const brakePart = mountOn(d, group.root, 'brake');
  const choices = mountChoices(d, group.root);
  const brakeMoves = brakeCornersOf(d, group.root).length > 0;

  // Where each input from the car lands. Every one keeps its socket (the user: a connection shouldn't disappear when
  // a feature is off): the wire shows whether it reaches this corner (none when it doesn't steer, isn't driven or has
  // no brake; faint when its axle has no bar or heave spring).
  type Input = { id: string; label: string; kind: SocketKind; part: ComponentId; wire: boolean; off?: boolean };
  const allInputs: Input[] = [
    { id: 'body', label: 'Body', kind: 'body', part: 'chassis', wire: true },
    { id: 'steer', label: 'Steering', kind: 'steer', part: 'rack', wire: steers },
    { id: 'bar', label: 'Axle bar / heave', kind: 'bar', part: barPart, wire: true, off: !barAxles.length },
    { id: 'drive', label: 'Drive', kind: 'drive', part: 'upright', wire: powered },
    // (W14: one Brake input — the pedal's line, a handbrake, a steering brake —, worked at the wheel or inboard, as its
    // brake is.)
    { id: 'brake', label: 'Brake', kind: 'brake', part: brakePart, wire: brakes.length > 0 || group.corners.some((id) => handbrakeCorners(d).includes(id) || steerBrakeCorners(d).includes(id)) },
    { id: 'grip', label: 'Tire grip', kind: 'grip', part: 'wheel', wire: true },
  ];
  /** The inputs whose part this design has (a corner that doesn't steer has no rack). */
  const inputs = allInputs.filter((i) => present.includes(i.part));
  // (C4: a type that can be a custom linkage: its parts that are bodies of it, for the sockets beyond the type.)
  const twin = !link && !customRefusal(kind) ? new Map(present.map((p) => [p, twinBody(d, group.root, p)])) : new Map<ComponentId, string | null>();
  /** C1: a mount's sockets can be wired when it has somewhere else to go. */
  const targets = (m: MountKind) => present.filter((p) => choices[m].includes(p));
  const movable = (m: MountKind) => targets(m).length > 1 && (m !== 'brake' || brakeMoves);
  const inputMount = (id: string): MountKind | null => (id === 'bar' ? 'bar' : id === 'brake' ? 'brake' : null);
  /** C1: the spare sockets on a part a mount isn't on (yet), with what wiring them does. */
  const spareRows = (id: ComponentId): NodeRow[] => {
    const rows: NodeRow[] = [];
    for (const m of ['bar', 'brake'] as const) {
      const i = allInputs.find((x) => x.id === m)!;
      if (i.part !== id && choices[m].includes(id) && movable(m)) rows.push({ id: `in-${m}`, label: i.label, text: m === 'bar' ? 'Not on this part' : id === 'chassis' ? 'Not inboard' : 'Not at the wheel', in: i.kind, wire: true });
    }
    for (const m of ['damper', 'pushrod', 'second'] as const) {
      const k = MOUNT_POINT[m]!;
      const on = mountOn(d, group.root, m);
      if (id !== 'spring' && id !== 'second' && id !== on && targets(m).includes(id) && movable(m) && !defs[id].points.includes(k)) {
        rows.push({ id: `pt-${k}`, label: pointLabel(k, kind, layout), text: 'Not on this part', out: jointKind(k), wire: true, hint: `Drag from here to the ${m === 'damper' ? 'coilover' : m === 'second' ? 'second spring / damper' : 'pushrod'}’s lower end to put it on this part (its point stays where it is)` });
      }
    }
    // (C4: a part that's a body of the custom twin can be joined to another — beyond the type.)
    if (twin.get(id)) rows.push({ id: 'join', label: 'New joint', in: 'ball', out: 'ball', wire: true, hint: 'Drag from here to another part’s New joint to join them with a rod: beyond this type, so it offers to make the corner a custom linkage' });
    return rows;
  };
  const mountRow = (k: PointKey) => (k === 'dmpArm' && movable('damper')) || (k === 'prArm' && movable('pushrod')) || (k === 'secArm' && movable('second'));

  const root = group.root;
  // The parts' own strengths (the Strength window's: its groups follow the strength links, not the dimension links).
  const specs = Object.entries(d.strength.parts[strengthRoot(root, d.strength.links)] ?? {}) as [string, PartStrengthSpec][];
  const strengthRow = (id: ComponentId): NodeRow[] => {
    if (!STRENGTH_PARTS.includes(id) || kind === 'custom' || BEAMS.includes(kind)) return [];
    const own = specs.filter(([part, s]) => partPlace(part).component === id && (s.source !== 'estimate' || s.factor! > 0)).length;
    return [{ id: 'strength', label: 'Strength', text: own ? `${own} set by you` : 'Estimate', action: { label: 'Edit…', to: 'strength', title: 'Open the Strength window at this corner' } }];
  };
  const pointRow = (k: PointKey, ins: Set<PointKey>, outs: Set<PointKey>): NodeRow => ({
    id: `pt-${k}`, label: pointLabel(k, kind, layout), text: xyz(g.points[k]), point: k,
    inputs: ([0, 1, 2] as const).map((axis) => ({ field: g.points[k][axis], unit: 'mm', to: { op: 'point', key: k, axis } as EditTo, title: `${'XYZ'[axis]}` })),
    lockKeys: ([0, 1, 2] as const).map((axis) => lockKeys.point(root, k, axis)),
    ...(ins.has(k) ? { in: jointKind(k) } : {}), ...(outs.has(k) ? { out: jointKind(k) } : {}),
    ...(mountRow(k) ? { wire: true, ...(outs.has(k) ? { hint: 'This part carries it: drag from another part’s socket to the lower end to move it' } : {}) } : {}),
  });
  const out = designOut(c);
  const partNodes: GraphNode[] = present.map((id) => {
    const def = defs[id];
    const ins = new Set(parentsOf(id).flatMap((p) => shared(id, p)));
    const outs = new Set(childrenOf(id).flatMap((ch) => shared(id, ch)));
    const rows: NodeRow[] = [
      ...inputs.filter((i) => i.part === id).map((i) => { const m = inputMount(i.id); return { id: `in-${i.id}`, label: i.label, in: i.kind, ...(m && movable(m) ? { wire: true } : {}) }; }),
      ...[...new Set(def.points)].map((k) => pointRow(k, ins, outs)),
      ...spareRows(id),
    ];
    if (id === 'spring') {
      // (C3: not a custom linkage's — its rocker is a body of it.)
      if (rockerAllowed(kind) && kind !== 'custom') rows.push({ id: 'layout', label: 'Layout', choice: { value: layoutOf(g), options: [['coilover', kind === 'multilink' ? 'Coilover, upright → chassis' : 'Coilover, arm → chassis'], ['rocker', 'Pushrod / pullrod + rocker']], to: { op: 'layout' } } });
      const sp = (k: SpringKey, label: string) => valueRow(k, label, input(c.spring[k], SPRING_META[k].unit, { op: 'spring', key: k }, lockKeys.field(root, 'spring', k)));
      const dm = (k: DamperKey, label: string) => valueRow(k, label, input(c.damper[k], DAMPER_META[k].unit, { op: 'damper', key: k }, lockKeys.field(root, 'damper', k)));
      rows.push(sp('springRate', 'Spring rate'), sp('freeLength', 'Free length'));
      if (c.damperMode === 'curve') rows.push({ id: 'damper', label: 'Damper', text: 'Dyno curves (Inspector)' });
      else rows.push(dm('bumpDamping', c.damperMode === 'twoStage' ? 'Bump, low speed' : 'Damping, bump'), dm('reboundDamping', c.damperMode === 'twoStage' ? 'Rebound, low speed' : 'Damping, rebound'));
      rows.push(...resultRows(out, ['motionRatio', 'wheelRate'], root));
    }
    if (id === 'second' && g.second) {
      const u = g.second, arms = secondArms(g);
      rows.push({ id: 'what', label: 'What it is', choice: { value: u.what, options: (Object.keys(SECOND_WHAT) as SecondWhat[]).map((w) => [w, SECOND_WHAT[w]]), to: { op: 'secondWhat' } } });
      if (arms.length > 1) rows.push({ id: 'on', label: 'Lower end on', choice: { value: secondArm(g), options: arms.map((a) => [a.id, a.label]), to: { op: 'secondArm' } } });
      rows.push(...secondKeys(u).map((k) => valueRow(k, SECOND_META[k].label.replace(/^Second /, '').replace(/^./, (x) => x.toUpperCase()), input(u[k], SECOND_META[k].unit, { op: 'second', key: k }))));
    }
    if (id === 'upright') rows.push(...resultRows(out, ['kpi', 'caster', 'scrub', 'trail'], root));
    if (id === 'wheel') {
      const sc = (k: ScalarKey, label: string, unit: string) => valueRow(k, label, input(g.scalars[k], unit, { op: 'scalar', key: k }, lockKeys.field(root, 'scalar', k)));
      rows.push({ id: 'tire', label: 'Tire', text: `${g.dual ? '2 × ' : ''}${c.tireSizeText || `${f0(g.scalars.tireDiameter.value)} mm`}` });
      rows.push(sc('staticCamber', 'Static camber', 'deg'), sc('staticToe', 'Static toe (+ in)', 'deg'));
      rows.push(...resultRows(out, ['camberGain', 'bumpSteer'], root));
      rows.push({ id: 'contact', label: 'Contact patch', out: 'contact' });
    }
    rows.push(...strengthRow(id));
    // (C3: the frame's, the steering rack's and the knuckle's joints in a custom linkage; the coilover's lower end.)
    if (link && (id === 'chassis' || id === 'rack' || id === 'upright')) {
      // (Before its results and strength rows.)
      const at = rows.findIndex((r) => r.result || r.id === 'strength');
      rows.splice(at < 0 ? rows.length : at, 0, ...(bodyRows(link, id) as NodeRow[]), ...(id === 'upright' ? damperRows('upright') : []));
    }
    if (link && id === 'second') { const r = rows.find((x) => x.id === 'pt-secArm'); if (r) Object.assign(r, { in: 'mount' }); }
    if (link && id === 'spring') { const r = rows.find((x) => x.id === 'pt-dmpArm'); if (r) Object.assign(r, { in: 'mount', wire: true, hint: 'Wire a body’s coilover socket here to put the lower end on it' }); }
    return { id: `part-${id}`, tone: id === 'rack' && link ? 'linkage' : id, title: id === 'rack' && link ? 'Steering rack' : def.label, x: 0, y: 0, ...(id === 'second' ? { removable: true } : {}), rows, pick: { corner: root, component: id } };
  });
  /** C3: the coilover's lower end on a body (its point), or a spare socket to wire it there. */
  function damperRows(body: string): NodeRow[] {
    if (!link) return [];
    if ((link.damperBody ?? 'upright') === body) return [{ ...pointRow('dmpArm', new Set(), new Set(['dmpArm'])), wire: true, hint: 'The coilover’s lower end is on this body: wire another body’s socket to the coilover to move it' }];
    return [{ id: 'pt-dmpArm', label: pointLabel('dmpArm', kind, layout), text: 'Not on this body', out: 'mount', wire: true, hint: 'Drag from here to the coilover’s lower end to put it on this body (its point stays where it is)' }];
  }
  const bodyNodes: GraphNode[] = link ? link.bodies.map((b) => ({
    id: bodyNode(root, b.id), tone: 'linkage' as const, title: b.name, subtitle: 'A body of the linkage', x: 0, y: 0, removable: true,
    rows: [...bodyRows(link, b.id) as NodeRow[], ...damperRows(b.id), ...(g.second && secondArm(g) === b.id ? [pointRow('secArm', new Set(), new Set(['secArm']))] : [])], pick: { corner: root },
  })) : [];
  const linkage: GraphNode[] = link
    ? [{ id: 'linkage', tone: 'linkage', title: 'Linkage', subtitle: 'Its bodies and joints: here, or the Linkage editor', x: 0, y: 0, rows: linkageRows(link), pick: { corner: group.root } }]
    : kind === 'custom' ? [{ id: 'linkage', tone: 'linkage', title: 'Linkage', subtitle: 'Edit it in the Linkage editor', x: 0, y: 0, rows: [], pick: { corner: group.root } }] : [];
  const groupIn: GraphNode = { id: 'in', tone: 'groupIo', title: 'From the car', x: 0, y: 0, rows: allInputs.map((i) => { const m = inputMount(i.id); return { id: i.id, label: i.label, out: i.kind, ...(m && movable(m) ? { wire: true, hint: m === 'bar' ? 'Drag from here to the part the drop link goes on' : 'Drag from here to the upright (at the wheel) or the chassis (inboard)' } : {}) }; }) };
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
  const partNode = (id: ComponentId) => partNodes.filter((n) => n.pick!.component === id);
  // (C3: a custom linkage left to right — the frame and the steering, its bodies, the knuckle and the coilover, the wheel.)
  if (link) columns.push([...partNode('chassis'), ...partNode('rack')], bodyNodes, [...partNode('upright'), ...partNode('spring'), ...partNode('second')], partNode('wheel'));
  else for (let i = 0; i <= maxDepth; i++) columns.push(partNodes.filter((n) => depth.get(n.pick!.component!) === i));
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
  if (link) {
    // (C3: each joint a wire between its bodies — taken away as any wire is; the coilover's lower end from its body.)
    for (const w of jointWires(link, root)) edges.push({ ...edge(w.from, w.row, w.to, w.row, w.kind), cut: { op: 'linkUnjoin', corner: root, joint: w.joint.id }, joint: w.joint });
    const db = link.damperBody && movingBodies(link).includes(link.damperBody) ? link.damperBody : 'upright';
    edges.push(edge(bodyNode(root, db), 'pt-dmpArm', 'part-spring', 'pt-dmpArm', 'mount'));
    // (The second spring's, from the body it's on: the knuckle's is a shared point like any part's.)
    if (g.second && secondArm(g) !== 'upright') edges.push(edge(bodyNode(root, secondArm(g)), 'pt-secArm', 'part-second', 'pt-secArm', 'mount'));
  }
  return { nodes: [...linkage, groupIn, ...partNodes, ...bodyNodes, groupOut], edges: dedupe(edges) };
}

/** The design's own graph at a level: without its Switches, versions and names (Round 38). */
export const plainGraph = (d: DesignState, level: NodeLevel): NodeGraph => (level === 'car' ? carGraph(d) : groupGraph(d, level));

/** The node view's graph at a level (inside a corner: the design that corner uses). */
export function nodeGraph(d: DesignState, level: NodeLevel): NodeGraph {
  const g = withSwitches(plainGraph(d, level), d, level);
  // W4: every node can be given a name of its own (the user: "edit node names to help with user clearifications like
  // the front and rear"); its usual one stays as `defaultTitle`.
  const names = d.nodeNames ?? {};
  return { ...g, nodes: g.nodes.map((n) => { const key = layoutKey(level, n.id); return { ...n, nameKey: key, defaultTitle: n.title, ...(names[key] ? { title: names[key]! } : {}) }; }) };
}

/** A node's key in the saved layout (inside a group, the level is its design's root corner). */
export const layoutKey = (level: NodeLevel, id: string) => `${level}/${id}`;

/** The graph with each node where the user dragged it (else where the layout puts it). */
export function placed(g: NodeGraph, level: NodeLevel, layout: DesignState['nodeLayout']): NodeGraph {
  if (!layout) return g;
  return { ...g, nodes: g.nodes.map((n) => { const p = layout[layoutKey(level, n.id)]; return p ? { ...n, x: p[0], y: p[1] } : n; }) };
}
