/**
 * Round 24, Y2: the edits the node view's rows make — the same store calls the panels make, so Undo, the locks and
 * the held dimensions work as they do there. A corner design's value goes to the design the node is on: its corner
 * is made the active one first (as clicking that corner would).
 */
import {
  useApp, rootOf, PT_KEYS, PT_META, ELECTRIC_DEFAULTS, defaultPowertrain,
  type DiffType, type SharedDesign, type SpringLayout, type SteerMechanism, type PowertrainSettings, type NodeMode,
} from '../store';
import { formatValue } from '../../core/units/units';
import type { SuspensionKind } from '../../core/suspension/doubleWishbone';
import type { CornerId } from '../../core/vehicle/vehicle';
import type { EditTo, ChoiceTo, WireOp, ModeTo } from './graph';

/** Make a corner the active one when it isn't (or another corner sharing its design isn't). */
export function activate(corner: CornerId) {
  const s = useApp.getState();
  if (rootOf(s.activeCorner, s.links) !== rootOf(corner, s.links)) s.setActiveCorner(corner);
}

/** Switching to electric from the (gas) defaults takes typical electric values (the Powertrain panel's switch). */
export function switchPowertrainKind(kind: PowertrainSettings['kind']) {
  const s = useApp.getState();
  const pt = s.powertrain;
  if (kind === 'electric' && pt.kind !== 'electric') {
    const d = defaultPowertrain();
    const untouched = PT_KEYS.every((k) => pt[k].value === d[k].value);
    if (untouched) {
      const patch: Partial<PowertrainSettings> = { kind };
      for (const [k, v] of Object.entries(ELECTRIC_DEFAULTS) as [keyof typeof ELECTRIC_DEFAULTS, number][]) patch[k] = { text: formatValue(v, PT_META[k].quantity), value: v };
      s.setPowertrain(patch);
      return;
    }
  }
  s.setPowertrain({ kind });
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
    case 'powertrain': return s.setPowertrainField(to.key, text);
    case 'tow': return s.setTowField(to.key, text);
    case 'point': return s.setPoint(to.key, to.axis, text);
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
    case 'ptKind': return switchPowertrainKind(value as PowertrainSettings['kind']);
    case 'diff': return s.setCornerSetting(to.corner, 'diff', value as DiffType);
    case 'arb': return s.setShared(to.axle, { antiRollBar: value as SharedDesign['antiRollBar'] });
    case 'heave': return s.setShared(to.axle, { heaveSpring: value as SharedDesign['heaveSpring'] });
    case 'kind': return s.setSuspensionKindFor(to.corner, value as SuspensionKind);
    case 'layout': if (corner) activate(corner); return useApp.getState().setSpringLayout(value as SpringLayout);
    case 'steered': return s.setCornerSetting(to.corner, 'steered', !!value);
    case 'powered': return s.setCornerSetting(to.corner, 'powered', !!value);
  }
}

/**
 * Round 24, W3: a wire drawn or taken away. The steering: the corner steers (straight, or through the power
 * steering) or doesn't. The brakes: the corner gets a brake (at the wheel) or none.
 */
export function applyWire(op: WireOp) {
  const s = useApp.getState();
  if (op.op === 'steer') return s.wireSteer(op.corner, op.via);
  if (op.on === (s.settings[op.corner].brake !== 'none')) return;
  return s.setCornerSetting(op.corner, 'brake', op.on ? 'outboard' : 'none');
}

/** Round 24, W3: a node's mode switched (On / Off / Bypass). */
export function applyMode(to: ModeTo, mode: NodeMode) {
  const s = useApp.getState();
  switch (to) {
    case 'aero': return s.setAero({ on: mode === 'on' });
    case 'tow': return s.setTow({ on: mode === 'on' });
    // (The hydraulics bypassed: always enough pressure.)
    case 'hydraulics': return s.setBrakes({ on: mode === 'on' });
    case 'powerSteering': return s.setPowerSteeringMode(mode);
  }
}
