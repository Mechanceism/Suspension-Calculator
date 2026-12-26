/**
 * Round 31, R1: the driveshafts' torque reaction as the car is wired (the user: "the torque reaction can be disabled but
 * is enabled by default. Gas and electric follow what their settings are. No engine option uses the torque experienced
 * from the test").
 *
 * Each motor says how it sits: its shaft lengthwise or crosswise, which way it spins seen from the front, and the half of
 * the frame it sits in (or on the axle: an e-axle), each with an automatic default; each differential its final-drive
 * ratio. From those and the wiring, each driven axle's driveshaft (core `TorqueReaction`): a lengthwise shaft reaches an
 * axle unless the motor drives it beside itself crosswise (a transaxle) or sits on it. The shaft's torque is the axle's
 * wheel torque ÷ the final drive whatever the engine (gas and electric: from their curves; none: what the test asks).
 */
import type { DesignState, PowertrainSettings } from './store';
import { mergedCorners, rootOf } from './store';
import { drivelineOf, driveSettings, driveUnits, motorOf, MAIN_MOTOR, type Driveline } from './driveline';
import { isFront, type CornerId } from '../core/vehicle/vehicle';
import { isBeam } from '../core/suspension/doubleWishbone';
import type { AxleShaft, ShaftSpin, TorqueReaction } from '../core/vehicle/torqueReaction';

export type ShaftLay = 'auto' | 'lengthwise' | 'crosswise';
export type MotorSits = 'auto' | 'front' | 'rear' | 'axle';
/** A differential's final drive when none is set (a ring and pinion of about 3.5). */
export const DEFAULT_FINAL_DRIVE = 3.5;

/** How a motor sits (the settings, `auto` worked out from what it drives). */
export interface MotorLayout { reaction: boolean; shaft: 'lengthwise' | 'crosswise'; spin: ShaftSpin; sits: 'front' | 'rear' | 'axle' }

/**
 * The motor's layout. Automatic: crosswise when it drives only the front (a front-drive transaxle), else lengthwise;
 * a crosswise one sits by the axle it drives (the front if it drives the front), a lengthwise one in the front half.
 */
export function motorLayout(pt: PowertrainSettings, corners: CornerId[]): MotorLayout {
  const f = corners.some(isFront), r = corners.some((c) => !isFront(c));
  const shaft = pt.shaft && pt.shaft !== 'auto' ? pt.shaft : f && !r ? 'crosswise' : 'lengthwise';
  const sits = pt.sits && pt.sits !== 'auto' ? pt.sits : shaft === 'crosswise' ? (f ? 'front' : 'rear') : 'front';
  return { reaction: pt.reaction !== false, shaft, spin: pt.spin ?? 'cw', sits };
}

/** The motor's settings by id (the first: the design's powertrain). */
export const motorPt = (s: Pick<DesignState, 'powertrain'>, dl: Driveline, id: string): PowertrainSettings | undefined =>
  id === MAIN_MOTOR ? s.powertrain : dl.motors?.find((m) => m.id === id)?.pt;

/** Each driven axle's driveshaft as wired (any kind of axle, `on` saying where its differential is). */
export function axleShafts(s: DesignState): TorqueReaction {
  const dl = drivelineOf(s);
  const made = driveSettings(dl, s.settings).settings;
  const units = driveUnits(dl, s.settings);
  const all = mergedCorners(s);
  const out: TorqueReaction = {};
  for (const [axle, l, r] of [['front', 'FL', 'FR'], ['rear', 'RL', 'RR']] as const) {
    if (![l, r].every((id) => made[id].powered && made[id].drive === 'chassis')) continue;
    const motor = motorOf(dl, l);
    if (!motor || motorOf(dl, r) !== motor) continue;
    const pt = motorPt(s, dl, motor);
    if (!pt) continue;
    const lay = motorLayout(pt, units.find((u) => u.motor === motor)?.corners ?? []);
    if (!lay.reaction || lay.sits === 'axle' || (lay.shaft === 'crosswise' && lay.sits === axle)) continue;
    // The axle's own differential: the one with this axle's corners on its outputs.
    const diff = dl.diffs.find((d) => d.outs.includes(l) || d.outs.includes(r));
    if (!diff) continue;
    const shaft: AxleShaft = {
      finalDrive: diff.finalDrive && diff.finalDrive > 0 ? diff.finalDrive : DEFAULT_FINAL_DRIVE,
      spin: lay.spin, from: lay.sits, on: isBeam(all[rootOf(l, s.links)].geom.kind) ? 'axle' : 'frame',
    };
    out[axle] = shaft;
  }
  return out;
}

/**
 * The torque reaction for the core: the shafts that do something to this car (on a rigid frame, those turning a solid
 * axle). Absent when none does, so a car it doesn't touch keeps its runs' keys.
 */
export function torqueReactionOf(s: DesignState): TorqueReaction | undefined {
  const all = axleShafts(s);
  const out: TorqueReaction = {};
  // (Round 31, R2: with a frame that twists, a shaft from one half to the other twists it.)
  const twists = s.vehicle.frameStiffness.value > 0;
  for (const axle of ['front', 'rear'] as const) {
    const sh = all[axle];
    if (sh && (sh.on === 'axle' || (twists && sh.from !== axle))) out[axle] = sh;
  }
  return out.front || out.rear ? out : undefined;
}
