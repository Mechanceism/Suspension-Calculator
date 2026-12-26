/**
 * Round 24, Y2: the edits the node view's rows make — the same store calls the panels make, so Undo, the locks and
 * the held dimensions work as they do there. A corner design's value goes to the design the node is on: its corner
 * is made the active one first (as clicking that corner would).
 */
import {
  useApp, rootOf, PT_KEYS, PT_META, ELECTRIC_DEFAULTS, defaultPowertrain, AERO_META, parseField,
  type DiffType, type SharedDesign, type SpringLayout, type SteerMechanism, type PowertrainSettings, type NodeMode,
} from '../store';
import { formatValue } from '../../core/units/units';
import type { SuspensionKind } from '../../core/suspension/doubleWishbone';
import type { CornerId } from '../../core/vehicle/vehicle';
import type { EditTo, ChoiceTo, WireOp, ModeTo } from './graph';
import { mountOn, brakeCornersOf, armOf, movedNotice, MOUNT_POINT, type MountOp, type ToCustomOp } from './mounts';
import { customOf } from '../../core/suspension/asCustom';
import { joined, withKind, withoutJoint, withBody, withoutBody, isBodyNode, bodyOfNode, cornerOfBodyNode, bodyNode, JOINT_KIND_LABEL, type LinkageOp } from './linkageNodes';
import { parseValue } from '../../core/units/units';
import { vec3 } from '../../core/math/vec3';
import type { CustomLinkage } from '../../core/suspension/customLinkage';
import { toGeometry, fittedSpring } from '../store';
import { DoubleWishbone } from '../../core/suspension/doubleWishbone';
import { CORNER_IDS, isFront } from '../../core/vehicle/vehicle';
import { drivelineOf, cutDrive, wireDrive, newDiffId, removeDiff, newMotorId, removeMotor, MAIN_MOTOR, type DiffSpec } from '../driveline';
import { newSteerId, removeSteerNode, MAIN_RACK } from '../steerNodes';
import { isMcId, isValveId, isAbsId, type McType } from '../brakeLines';
import { isTireId } from '../tireNodes';
import type { TireCompound } from '../../core/tire/thermal';
import {
  isSignalId, newSignal, newSignalId, removeSignal, wireSignal, withOp, PER_WHEEL,
  type SignalKind, type SignalNodeSpec, type SignalOp, type SignalSource,
} from '../signalNodes';

/** Make a corner the active one when it isn't (or another corner sharing its design isn't). */
export function activate(corner: CornerId) {
  const s = useApp.getState();
  if (rootOf(s.activeCorner, s.links) !== rootOf(corner, s.links)) s.setActiveCorner(corner);
}

/**
 * Switching to electric from the (gas) defaults takes typical electric values (the Powertrain panel's switch). W6: of
 * a motor added (`motor`), or the first one.
 */
export function switchPowertrainKind(kind: PowertrainSettings['kind'], motor: string = MAIN_MOTOR) {
  const s = useApp.getState();
  const pt = motor === MAIN_MOTOR ? s.powertrain : drivelineOf(s).motors?.find((m) => m.id === motor)?.pt;
  if (!pt) return;
  if (kind === 'electric' && pt.kind !== 'electric') {
    const d = defaultPowertrain();
    const untouched = PT_KEYS.every((k) => pt[k].value === d[k].value);
    if (untouched) {
      const patch: Partial<PowertrainSettings> = { kind };
      for (const [k, v] of Object.entries(ELECTRIC_DEFAULTS) as [keyof typeof ELECTRIC_DEFAULTS, number][]) patch[k] = { text: formatValue(v, PT_META[k].quantity), value: v };
      s.setMotor(motor, patch);
      return;
    }
  }
  s.setMotor(motor, { kind });
}

/** A typed value's edit, on the node's corner design (`corner`). */
export function applyEdit(to: EditTo, text: string, corner?: CornerId) {
  if (corner) activate(corner);
  const s = useApp.getState();
  switch (to.op) {
    case 'vehicle': return s.setVehicleField(to.key, text);
    case 'steer': return s.setSteerField(to.key, text);
    case 'spring': return s.setSpringField(to.key, text);
    case 'damper': return s.setDamperField(to.key, text);
    case 'scalar': return s.setScalar(to.key, text);
    case 'shared': return s.setSharedField(to.axle, to.key, text);
    case 'aero': return s.setAeroField(to.key, text);
    case 'powertrain': return to.motor ? s.setMotorField(to.motor, to.key, text) : s.setPowertrainField(to.key, text);
    case 'tow': return s.setTowField(to.key, text);
    case 'brake': return s.setBrakeField(to.key, text);
    case 'point': return s.setPoint(to.key, to.axis, text);
    // (Round 28, C3: a custom linkage joint's point.)
    case 'joint': {
      const c = s.geom.custom, r = parseValue(text, 'length');
      if (!c || !r.ok) return;
      return s.setCustom({ ...c, joints: c.joints.map((j) => {
        if (j.id !== to.id) return j;
        const v = to.end === 'p' ? j.p : j.q ?? j.p;
        const next = vec3(to.axis === 0 ? r.value : v.x, to.axis === 1 ? r.value : v.y, to.axis === 2 ? r.value : v.z);
        return to.end === 'p' ? { ...j, p: next } : { ...j, q: next };
      }) });
    }
    case 'aeroPart': return s.setAeroParts((s.aeroParts ?? []).map((x) => (x.id === to.id ? { ...x, [to.key]: parseField(text, AERO_META[to.key].quantity, x[to.key]) } : x)));
    case 'steerRack': return s.setSteerRackField(to.id, to.key, text);
    case 'assistPower': return s.setAssistField(to.id, text);
    // (W8: the rear master cylinder's balance bar share is the rest of the front's.)
    case 'balanceRear': {
      const v = Number(text.replace(/%\s*$/, ''));
      if (Number.isFinite(v)) s.setBrakeField('balanceFront', String(Math.max(0, Math.min(100, 100 - v))));
      return;
    }
    case 'valveShare': return s.setValveShare(to.id, to.out, text);
    case 'valveKnee': return s.setValveKnee(to.id, to.out, to.key, text);
    case 'steerBrakeFrom': return s.setSteerBrakeFrom(to.id, text);
    // (Round 31, R1: a differential's final-drive ratio, more than 0.)
    case 'diffFinal': {
      const v = Number(text.replace(/:\s*1\s*$/, '').trim());
      if (Number.isFinite(v) && v > 0) editDiff(to.id, (d) => ({ ...d, finalDrive: v }));
      return;
    }
    case 'signalNum': {
      const v = Number(text.trim());
      if (Number.isFinite(v)) editSignal(to.id, (n) => ({ ...n, [to.key]: v }));
      return;
    }
    case 'factor': {
      const v = Number(text.replace(/[×x]\s*$/, ''));
      if (Number.isFinite(v) && v > 0) s.set('strength', { ...s.strength, factor: v });
      return;
    }
  }
}

/** A drop-down's or tick box's edit (as the panels make it). */
export function applyChoice(to: ChoiceTo, value: string | boolean, corner?: CornerId) {
  const s = useApp.getState();
  switch (to.op) {
    case 'aeroOn': return s.setAero({ on: !!value });
    case 'towOn': return s.setTow({ on: !!value });
    case 'brakesOn': return s.setBrakes({ on: !!value });
    case 'steerMech': return s.setSteerMechanism(value as SteerMechanism);
    case 'ptKind': return switchPowertrainKind(value as PowertrainSettings['kind'], to.motor);
    case 'diff': return s.setCornerSetting(to.corner, 'diff', value as DiffType);
    case 'arb': return s.setShared(to.axle, { antiRollBar: value as SharedDesign['antiRollBar'] });
    case 'heave': return s.setShared(to.axle, { heaveSpring: value as SharedDesign['heaveSpring'] });
    case 'kind': return s.setSuspensionKindFor(to.corner, value as SuspensionKind);
    case 'layout': if (corner) activate(corner); return useApp.getState().setSpringLayout(value as SpringLayout);
    case 'steered': return s.setCornerSetting(to.corner, 'steered', !!value);
    case 'powered': return s.setCornerSetting(to.corner, 'powered', !!value);
    case 'diffType': return editDiff(to.id, (d) => ({ ...d, type: value as DiffType }));
    // W5: the master cylinder's hydraulics modelled or not. W8: a master cylinder's type; a valve's outputs.
    case 'hydraulics': return s.setBrakes({ on: value === 'on' });
    case 'mcType': return s.setMcType(to.id, value as McType);
    case 'valveOutputs': return s.setValveOutputs(to.id, Number(value) as 1 | 2 | 4);
    case 'valveKind': return s.setValveKind(to.id, value === 'knee' ? 'knee' : 'fixed');
    // (W14: an ABS module's channels.)
    case 'absChannels': return s.setAbsChannels(to.id, Math.max(1, Math.min(4, Number(value) || 1)) as 1 | 2 | 3 | 4);
    // (W11: a signal node's op, an Input's source — one read at a wheel starts at FL — and its wheel.)
    case 'signalOp': return editSignal(to.id, (n) => withOp(n, value as SignalOp));
    case 'signalSource': return editSignal(to.id, (n) => {
      const source = value as SignalSource;
      const { corner: _c, ...rest } = n;
      return { ...rest, source, ...(PER_WHEEL.includes(source) ? { corner: n.corner ?? 'FL' } : {}) };
    });
    case 'signalCorner': return editSignal(to.id, (n) => ({ ...n, corner: value as CornerId }));
    // (W13: a Tire model node's grip against temperature.)
    case 'tireCompound': return s.setTireNode(to.id, { compound: value as TireCompound });
    // (Round 31, R1: a motor's torque reaction, on or off, and how it sits.)
    case 'ptLayout': return s.setMotor(to.motor ?? MAIN_MOTOR, to.key === 'reaction' ? { reaction: !!value } : { [to.key]: value } as Partial<PowertrainSettings>);
  }
}

/** W13: a Tire model node added (a copy of the first one's tire), on no corner, where it's put. */
export function addTireModel(at?: [number, number]): string {
  const id = useApp.getState().addTireNode();
  place(id, at);
  return id;
}

/** W11: one signal node changed. */
function editSignal(id: string, f: (n: SignalNodeSpec) => SignalNodeSpec) {
  const s = useApp.getState();
  s.setSignals((s.signals ?? []).map((n) => (n.id === id ? f(n) : n)));
}

/** W11: a signal node added (its kind's first op), unwired. */
export function addSignal(kind: SignalKind, at?: [number, number]): string {
  const s = useApp.getState();
  const id = newSignalId(s.signals);
  s.setSignals([...(s.signals ?? []), newSignal(kind, id)]);
  place(id, at);
  return id;
}

/** W4: one differential changed (its type, its mode), as one edit of the wired drive. */
function editDiff(id: string, f: (d: DiffSpec) => DiffSpec) {
  const s = useApp.getState();
  const dl = drivelineOf(s);
  s.setDriveline({ ...dl, diffs: dl.diffs.map((d) => (d.id === id ? f(d) : d)) });
}

/**
 * Round 24, W3: a wire drawn or taken away. The steering: the corner steers (straight, or through the power
 * steering) or doesn't. The brakes: the corner gets a brake (at the wheel) or none. W4, the drive: a wire from the
 * motor or a differential's output (one that the simulation can't drive is refused, with why).
 */
export function applyWire(op: WireOp) {
  // (Round 28, C1: a mount moved inside a corner design.)
  if (op.op === 'mount') return wireMount(op);
  // (C3: a custom linkage's joints and the coilover's body.)
  if (op.op === 'linkJoin' || op.op === 'linkUnjoin' || op.op === 'linkKind' || op.op === 'linkDamper') return wireLinkage(op);
  // (C4: beyond the type — made a custom linkage first.)
  if (op.op === 'toCustom') return toCustom(op);
  const s = useApp.getState();
  // (W7: from a Steering or Power steering node added; a Power steering node from a Steering node.)
  if (op.op === 'steer') return op.node ? s.wireSteerNode(op.corner, op.node) : s.wireSteer(op.corner, op.via);
  if (op.op === 'assistFrom') return s.wireAssistFrom(op.assist, op.rack);
  if (op.op === 'brake') return s.wireBrake(op.corner, op.from);
  if (op.op === 'hand') return s.wireHandbrake(op.corner, op.on);
  // (W8: a valve from a master cylinder — W14: or an ABS channel; a handbrake or steering brake master cylinder on a corner.)
  if (op.op === 'valveFrom') return s.wireValveFrom(op.valve, op.from);
  if (op.op === 'lever') return s.wireLever(op.corner, op.mc, op.on);
  // (W14: an ABS channel's line in.)
  if (op.op === 'absIn') return s.wireAbsInput(op.abs, op.ch, op.from);
  // (W11: a signal into another signal node's input, or a steering brake's Pull.)
  if (op.op === 'signal') {
    const next = wireSignal(s.signals ?? [], op.from, op.to, op.input);
    if ('refused' in next) return s.notify(next.refused, 'warn');
    return s.setSignals(next);
  }
  if (op.op === 'pull') return s.wirePull(op.mc, op.from);
  // (W13: a corner wired to a Tire model node, or its wire taken away.)
  if (op.op === 'tire') return s.wireTireCorner(op.corner, op.tire);
  const dl = drivelineOf(s);
  if (op.op === 'driveCut') return s.setDriveline(cutDrive(dl, op.to));
  const next = wireDrive(dl, op.from, op.to);
  if ('refused' in next) return s.notify(next.refused, 'warn');
  s.setDriveline(next);
}

/**
 * Round 28, C1: a mount wired to another part of a corner design. Its point stays where it is (the user: "Stays where
 * it is"), carried by the new part from then on; a notice says it may sit off that part, with Select. One undo step.
 */
function wireMount(op: MountOp) {
  activate(op.corner);
  const s = useApp.getState();
  if (mountOn(s, op.corner, op.mount) === op.on) return;
  const corners = op.mount === 'brake' ? brakeCornersOf(s, op.corner) : [];
  if (op.mount === 'damper' || op.mount === 'pushrod') {
    const next = op.mount === 'damper' ? { ...s.geom, damperArm: armOf(op.on) } : { ...s.geom, pushrodOn: armOf(op.on) };
    try { new DoubleWishbone(toGeometry(next)).design(); } catch (err) {
      return s.notify(`Can’t move it there: ${err instanceof Error ? err.message : String(err)}`, 'error');
    }
    useApp.setState({ geom: next, presetId: 'custom', ...(op.mount === 'damper' ? { spring: fittedSpring(next, s.spring) } : {}) });
  } else if (op.mount === 'bar') {
    // (The drop link is its axle's: every axle this design is on.)
    const axles = [...new Set(CORNER_IDS.filter((id) => rootOf(id, s.links) === rootOf(op.corner, s.links)).map((id): 'front' | 'rear' => (isFront(id) ? 'front' : 'rear')))];
    const dropLinkOn = op.on === 'spring' ? 'rocker' as const : armOf(op.on);
    useApp.setState({ shared: { ...s.shared, ...Object.fromEntries(axles.map((a) => [a, { ...s.shared[a], dropLinkOn }])) } as typeof s.shared });
  } else {
    const brake = op.on === 'upright' ? 'outboard' as const : 'inboard' as const;
    useApp.setState({ settings: { ...s.settings, ...Object.fromEntries(corners.map((id) => [id, { ...s.settings[id], brake }])) } as typeof s.settings });
  }
  const point = MOUNT_POINT[op.mount];
  s.notify(movedNotice(op.mount, op.on, corners), 'info', point ? { label: 'Select', run: () => useApp.getState().select({ kind: 'point', id: point }) } : undefined);
}

/** Round 28, C3: a custom linkage changed from its nodes (one undo step each). */
function wireLinkage(op: LinkageOp) {
  activate(op.corner);
  const s = useApp.getState();
  const c = s.geom.custom;
  if (s.geom.kind !== 'custom' || !c) return;
  const hub = s.geom.points.wheelCenter;
  const next: CustomLinkage = op.op === 'linkJoin' ? joined(c, op.a, op.b, vec3(hub[0].value, hub[1].value, hub[2].value))
    : op.op === 'linkUnjoin' ? withoutJoint(c, op.joint)
    : op.op === 'linkKind' ? withKind(c, op.joint, op.kind)
    : { ...c, damperBody: op.body };
  s.setCustom(next);
  if (op.op === 'linkJoin') s.notify(`A rod now joins them (${next.joints.at(-1)!.name}): right-click its wire to make it a ${JOINT_KIND_LABEL.ball.toLowerCase()}, a hinge or a slider, and type its points on the rows.`, 'info');
  if (op.op === 'linkDamper') s.notify(`The coilover’s lower end is now on ${op.body === 'upright' ? 'the knuckle' : c.bodies.find((b) => b.id === op.body)?.name ?? op.body}, its point where it was: it may sit off that body, so check it there.`, 'info', { label: 'Select', run: () => useApp.getState().select({ kind: 'point', id: 'dmpArm' }) });
}

/**
 * Round 28, C4: a rewire beyond the corner's type — the corner made a custom linkage that moves exactly as it does now
 * (C2: its arms, links, strut and rocker as bodies and joints), with the rewire applied. One undo step.
 */
function toCustom(op: ToCustomOp) {
  activate(op.corner);
  const s = useApp.getState();
  const own = customOf(toGeometry(s.geom));
  if ('refused' in own) return s.notify(own.refused, 'warn');
  const hub = s.geom.points.wheelCenter;
  const then = op.then;
  const c = then.op === 'linkJoin' ? joined(own, then.a, then.b, vec3(hub[0].value, hub[1].value, hub[2].value))
    : then.op === 'linkDamper' ? { ...own, damperBody: then.body } : own;
  const from = s.geom.kind ?? 'doubleWishbone';
  useApp.setState({ geom: { ...s.geom, kind: 'custom', springLayout: 'coilover', custom: c }, presetId: 'custom', selection: null });
  s.notify(`This corner is now a custom linkage that moved as the ${from === 'doubleWishbone' ? 'double wishbone' : from === 'macpherson' ? 'MacPherson strut' : from === 'singleArm' ? 'single arm' : from} did${then.op === 'linkJoin' ? `, with a rod joining them (${c.joints.at(-1)!.name}): the Linkage node says what to change for one free motion` : ''}. Undo puts it back.`, 'info');
}

/** C3: a body added to a corner's custom linkage, where it's put in the node view. */
export function addLinkBody(corner: CornerId, at?: [number, number]): string | null {
  activate(corner);
  const s = useApp.getState();
  const c = s.geom.custom;
  if (s.geom.kind !== 'custom' || !c) return null;
  const r = withBody(c);
  const root = rootOf(corner, s.links);
  useApp.setState({
    geom: { ...s.geom, custom: r.c }, presetId: 'custom',
    ...(at ? { nodeLayout: { ...(s.nodeLayout ?? {}), [`${root}/${bodyNode(root, r.id)}`]: [Math.round(at[0]), Math.round(at[1])] as [number, number] } } : {}),
  });
  return r.id;
}

/** C3: a body node renamed: the body's own name (the Linkage editor's too). */
export function renameLinkBody(node: string, name: string) {
  const corner = cornerOfBodyNode(node), body = bodyOfNode(node);
  if (!corner || !body) return;
  activate(corner);
  const s = useApp.getState();
  const c = s.geom.custom;
  const n = name.trim().slice(0, 60);
  if (!c || !n) return;
  s.setCustom({ ...c, bodies: c.bodies.map((b) => (b.id === body ? { ...b, name: n } : b)) });
}

/** Round 24, W3: a node's mode switched (On / Off / Bypass). */
export function applyMode(to: ModeTo, mode: NodeMode) {
  const s = useApp.getState();
  // (W6: an aero part On or Off.)
  if (typeof to === 'object' && 'aeroPart' in to) return s.setAeroParts((s.aeroParts ?? []).map((x) => (x.id === to.aeroPart ? { ...x, on: mode === 'on' } : x)));
  // (W7: a Power steering node added.)
  if (typeof to === 'object' && 'assist' in to) return s.setAssistMode(to.assist, mode);
  // (W8: a master cylinder or a valve added.)
  if (typeof to === 'object' && 'mc' in to) return s.setMcMode(to.mc, mode === 'off' ? 'off' : 'on');
  if (typeof to === 'object' && 'valve' in to) return s.setValveNodeMode(to.valve, mode);
  // (W9: an ABS module added; W14: On, Off or Bypass.)
  if (typeof to === 'object' && 'abs' in to) return s.setAbsMode(to.abs, mode);
  if (typeof to === 'object') return editDiff(to.diff, (d) => { const { mode: _, ...rest } = d; return mode === 'on' ? rest : { ...rest, mode }; });
  switch (to) {
    case 'aero': return s.setAero({ on: mode === 'on' });
    case 'tow': return s.setTow({ on: mode === 'on' });
    // (W5: the master cylinder On or Off; the valve On, Off or Bypass; the handbrake On or Off.)
    case 'brakes': return s.setBrakesMode(mode === 'off' ? 'off' : 'on');
    case 'valve': return s.setValveMode(mode);
    case 'handbrake': return s.setHandbrakeMode(mode === 'off' ? 'off' : 'on');
    case 'abs': return s.setAbsMode('abs', mode);
    case 'powerSteering': return s.setPowerSteeringMode(mode);
  }
}

/** W4: a differential added on the car (unwired, where it's put: `at`, in the view's coordinates). */
export function addDiff(at?: [number, number]): string {
  const s = useApp.getState();
  const dl = drivelineOf(s);
  const id = newDiffId(dl);
  s.setDriveline({ ...dl, diffs: [...dl.diffs, { id, type: 'open', outs: [null, null] }] });
  if (at) useApp.setState({ nodeLayout: { ...(useApp.getState().nodeLayout ?? {}), [`car/${id}`]: [Math.round(at[0]), Math.round(at[1])] } });
  return id;
}

/**
 * W6: a motor added on the car (unwired, where it's put), with the first one's engine to start from: a second motor is
 * often the same kind (a hub motor at each wheel).
 */
export function addMotor(at?: [number, number]): string {
  const s = useApp.getState();
  const dl = drivelineOf(s);
  const id = newMotorId(dl);
  s.setDriveline({ ...dl, motors: [...(dl.motors ?? []), { id, to: [], pt: { ...s.powertrain } }] });
  if (at) useApp.setState({ nodeLayout: { ...(useApp.getState().nodeLayout ?? {}), [`car/${id}`]: [Math.round(at[0]), Math.round(at[1])] } });
  return id;
}

/**
 * W6: an aero part added on the car (a front wing, a rear wing…), On, with no drag or downforce yet (where it's put).
 */
export function addAero(at?: [number, number]): string {
  const s = useApp.getState();
  const parts = s.aeroParts ?? [];
  let n = 2;
  while (parts.some((x) => x.id === `aero-${n}`)) n++;
  const id = `aero-${n}`;
  const zero = { text: '0', value: 0 };
  s.setAeroParts([...parts, { id, on: true, CdA: zero, downF: zero, downR: zero }]);
  if (at) useApp.setState({ nodeLayout: { ...(useApp.getState().nodeLayout ?? {}), [`car/${id}`]: [Math.round(at[0]), Math.round(at[1])] } });
  return id;
}

/**
 * W7: a Steering node added (another rack on the steering wheel: the first's ratio and limit to start from), unwired,
 * where it's put.
 */
export function addSteerRack(at?: [number, number]): string {
  const s = useApp.getState();
  const id = newSteerId(s.steerNodes, 'rack');
  s.setSteerNodes({ ...(s.steerNodes ?? {}), racks: [...(s.steerNodes?.racks ?? []), { id, cFactor: { ...s.steer.cFactor }, rackLimit: { ...s.steer.rackLimit } }] });
  place(id, at);
  return id;
}

/** W7: a Power steering node added (the first one's power to start from), wired from the first Steering node, unwired to corners. */
export function addAssist(at?: [number, number]): string {
  const s = useApp.getState();
  const id = newSteerId(s.steerNodes, 'assist');
  s.setSteerNodes({ ...(s.steerNodes ?? {}), assists: [...(s.steerNodes?.assists ?? []), { id, from: MAIN_RACK, mode: 'on', assistPower: { ...s.steer.assistPower } }] });
  place(id, at);
  return id;
}

/**
 * W8: a master cylinder added (on the pedal, unwired — its type changed in its node), or a proportioning valve (from
 * the first pedal master cylinder, two outputs at 50 %, unwired to corners), where it's put.
 */
export function addBrakePart(kind: 'mc' | 'valve' | 'abs', at?: [number, number]): string {
  const id = useApp.getState().addBrakePart(kind);
  place(id, at);
  return id;
}

const place = (id: string, at?: [number, number]) => {
  if (at) useApp.setState({ nodeLayout: { ...(useApp.getState().nodeLayout ?? {}), [`car/${id}`]: [Math.round(at[0]), Math.round(at[1])] } });
};

/**
 * W4: a differential taken out (its wires with it: what it drove isn't driven). W6: or a motor added; W6: an aero part.
 * W7: or a Steering or Power steering node added (the corners wired to it stop steering).
 */
export function removeDiffNode(id: string) {
  // (Round 28, C3: a body of a custom linkage, with its joints.)
  if (isBodyNode(id)) {
    const corner = cornerOfBodyNode(id)!, body = bodyOfNode(id)!;
    activate(corner);
    const c = useApp.getState().geom.custom;
    if (c) useApp.getState().setCustom(withoutBody(c, body));
    return;
  }
  const s = useApp.getState();
  if (s.aeroParts?.some((x) => x.id === id)) return s.setAeroParts(s.aeroParts.filter((x) => x.id !== id));
  // (W11: a signal node: what it fed reads 0, a steering brake's Pull wired from it goes back to its own rule.)
  if (isSignalId(id)) return s.setSignals(removeSignal(s.signals ?? [], id));
  // (W13: a Tire model node: its corners get the first one's tire.)
  if (isTireId(id)) return s.removeTireNode(id);
  // (W8: a master cylinder or a valve added.)
  if (isMcId(id) || isValveId(id) || isAbsId(id)) return s.removeBrakePart(id);
  if (s.steerNodes?.racks?.some((r) => r.id === id) || s.steerNodes?.assists?.some((a) => a.id === id)) {
    const r = removeSteerNode(s, id);
    useApp.setState({ settings: { ...s.settings, ...r.settings } as typeof s.settings, steerNodes: r.steerNodes, ...(!r.settings[s.activeCorner].steered && s.settings[s.activeCorner].steered ? { rack: 0 } : {}) });
    return;
  }
  const dl = drivelineOf(s);
  s.setDriveline(dl.motors?.some((m) => m.id === id) ? removeMotor(dl, id) : removeDiff(dl, id));
}
