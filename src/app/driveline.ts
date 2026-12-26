/**
 * Round 24, W4: the drive as the user wires it in the node view (the user: "a motor node … can go directly to a corner
 * and that would act like a hub, theres a diff node that can split the motor out to 2 ouputs that the user can select
 * goes to which corners they want … a diff between 2 diffs too … welded/locked, open, or LSD … passthrough … would
 * mean welded/locked").
 *
 * A tree: the motor's wires (to a corner: a hub motor; to a differential), and each differential's two outputs (to a
 * corner, or to another differential). The corners' settings (`powered`, `drive`, the axle's `diff`) are worked out
 * from it, so everything that reads them is unchanged; a design without a tree of its own has the one its settings
 * make (`canonicalDriveline`), and a tree that no longer matches its settings (changed elsewhere) gives way to it.
 *
 * What the simulation can drive (`checkDriveline`): one differential per axle, between that axle's two corners, and
 * one between the front and the rear (a center differential). Across corners (front left and rear right) it can't.
 *
 * Pure functions (no store): the store and the node view use them.
 */
import type { CornerSettings, DiffType, PowertrainSettings } from './store';
import { CORNER_IDS, isFront, type CornerId } from '../core/vehicle/vehicle';

/** A differential node: its type, its mode (Off: passes no drive; Bypass: locked), what each of its two outputs drives. */
export interface DiffSpec {
  id: string;
  type: DiffType;
  mode?: 'off' | 'bypass';
  /** Round 31, R1: its final-drive (ring and pinion) ratio (absent: 3.5), for the driveshaft's torque reaction. */
  finalDrive?: number;
  /** Each output: a corner, another differential's id, or nothing. */
  outs: [string | null, string | null];
}
/**
 * The motor's wires (corners and differentials) and the differentials. W6: the motors added (`motors`, each with its
 * own wires and engine); `motor` is the first one's wires (the Powertrain, id `powertrain`, its engine the design's
 * `powertrain`).
 */
export interface Driveline { motor: string[]; diffs: DiffSpec[]; motors?: MotorSpec[] }
/** W6: a motor added (each its own engine or motor, gear and wires: hub motors, an electric front and a gas rear…). */
export interface MotorSpec { id: string; to: string[]; pt: PowertrainSettings }
/** W6: the first motor's id (the design's `powertrain`). */
export const MAIN_MOTOR = 'powertrain';

/** Where a corner or a differential gets its drive: a motor (W6: which), a differential's output, or nothing. */
export type DriveSource = { from: 'motor'; motor: string } | { from: string; out: 0 | 1 } | null;
/** W6: where a wire starts: the first motor (`'motor'`), another motor, or a differential's output. */
export type DriveFrom = 'motor' | { motor: string } | { diff: string; out: 0 | 1 };

/** W6: every motor's id, the first one first. */
export const motorIds = (dl: Driveline) => [MAIN_MOTOR, ...(dl.motors ?? []).map((m) => m.id)];

const CORNERS = new Set<string>(CORNER_IDS);
export const isCornerTarget = (t: string): t is CornerId => CORNERS.has(t);
const axleOf = (id: CornerId) => (isFront(id) ? 'front' : 'rear');
const LEFT_RIGHT: Record<'front' | 'rear', [CornerId, CornerId]> = { front: ['FL', 'FR'], rear: ['RL', 'RR'] };

/** Where `target` (a corner or a differential) is wired from. */
export function sourceOf(dl: Driveline, target: string): DriveSource {
  if (dl.motor.includes(target)) return { from: 'motor', motor: MAIN_MOTOR };
  for (const m of dl.motors ?? []) if (m.to.includes(target)) return { from: 'motor', motor: m.id };
  for (const d of dl.diffs) {
    const k = d.outs.indexOf(target);
    if (k >= 0) return { from: d.id, out: k as 0 | 1 };
  }
  return null;
}

/** The differential's effective type: Bypass passes the drive straight through (locked). */
export const diffTypeOf = (d: DiffSpec): DiffType => (d.mode === 'bypass' ? 'locked' : d.type);

/** The corners a target drives (itself, or every corner below a differential). */
function cornersBelow(dl: Driveline, target: string, seen = new Set<string>()): CornerId[] {
  if (isCornerTarget(target)) return [target];
  if (seen.has(target)) return [];
  seen.add(target);
  const d = dl.diffs.find((x) => x.id === target);
  return d ? d.outs.flatMap((o) => (o ? cornersBelow(dl, o, seen) : [])) : [];
}

/** Whether a differential is between the front and the rear (its outputs drive corners on both axles). */
export function isCenter(dl: Driveline, id: string): boolean {
  return new Set(cornersBelow(dl, id).map(axleOf)).size === 2;
}

/** The chain from a target up to the motor (the differentials on the way), or null when it doesn't reach the motor. */
function chainUp(dl: Driveline, target: string): DiffSpec[] | null {
  const chain: DiffSpec[] = [];
  let t = target;
  for (let i = 0; i <= dl.diffs.length; i++) {
    const s = sourceOf(dl, t);
    if (!s) return null;
    if (s.from === 'motor') return chain;
    const d = dl.diffs.find((x) => x.id === s.from);
    if (!d) return null;
    chain.push(d);
    t = d.id;
  }
  return null; // (a loop)
}

/** Whether a target gets drive: wired up to the motor, through no differential that's Off. */
export function driven(dl: Driveline, target: string): boolean {
  const chain = chainUp(dl, target);
  return !!chain && chain.every((d) => d.mode !== 'off');
}

/** W6: the motor a target's drive comes from (up through its differentials), or null. */
export function motorOf(dl: Driveline, target: string): string | null {
  const chain = chainUp(dl, target);
  if (!chain) return null;
  const top = chain.length ? chain[chain.length - 1]!.id : target;
  const s = sourceOf(dl, top);
  return s && s.from === 'motor' && 'motor' in s ? s.motor : null;
}

/** W6: what each motor drives — its corners getting drive, and how it shares it between the front and the rear. */
export interface DriveUnit { motor: string; corners: CornerId[]; center?: DiffType }

/**
 * How a motor shares its drive between the front and the rear, when it drives both through differentials: the type of
 * the nearest one between them; wired straight from the motor, the shafts are tied (locked); otherwise (a hub motor on
 * either end, or one end only) undefined: by the drive split, as before.
 */
function unitCenter(dl: Driveline, made: Record<CornerId, CornerSettings>, motor: string): DiffType | undefined {
  const chassis = (axle: 'front' | 'rear') => LEFT_RIGHT[axle].filter((id) => made[id].powered && made[id].drive === 'chassis' && motorOf(dl, id) === motor);
  const f = chassis('front'), r = chassis('rear');
  if (!f.length || !r.length) return undefined;
  const up = (id: CornerId) => (chainUp(dl, id) ?? []).map((d) => d.id);
  const fUp = new Set(up(f[0]!));
  const meet = up(r[0]!).find((id) => fUp.has(id));
  const m = meet ? dl.diffs.find((d) => d.id === meet) : undefined;
  return m ? diffTypeOf(m) : 'locked';
}

/** W6: each motor with the corners it drives (none: drives nothing yet), the first one first. */
export function driveUnits(dl: Driveline, settings: Record<CornerId, CornerSettings>): DriveUnit[] {
  const made = driveSettings(dl, settings).settings;
  return motorIds(dl).map((motor) => {
    const corners = CORNER_IDS.filter((id) => made[id].powered && motorOf(dl, id) === motor);
    const center = unitCenter(dl, made, motor);
    return { motor, corners, ...(center ? { center } : {}) };
  });
}

/**
 * Why the simulation can't drive this tree, or null. A wire to an input replaces the one there (`wireDrive`), so each
 * input has one source; here: no loops, each differential between two corners of one axle or between the front and
 * the rear, one differential per axle.
 */
export function checkDriveline(dl: Driveline): string | null {
  for (const d of dl.diffs) {
    if (chainUp(dl, d.id) === null && hasLoop(dl, d.id)) return 'A differential can’t drive itself (the wires make a loop).';
  }
  // Each axle's corners take their drive from one differential (the one between them); one with a single output
  // wired passes it all on. A differential whose outputs reach both ends shares it between the front and the rear —
  // front left and rear right too, one corner at each end — but each of its outputs to one end only.
  const perAxle: Record<'front' | 'rear', Set<string>> = { front: new Set(), rear: new Set() };
  for (const d of dl.diffs) {
    for (const o of d.outs) if (o && isCornerTarget(o)) perAxle[axleOf(o)].add(d.id);
    const axles = d.outs.map((o) => new Set((o ? cornersBelow(dl, o) : []).map(axleOf)));
    if (d.outs[0] && d.outs[1] && new Set([...axles[0]!, ...axles[1]!]).size === 2 && (axles[0]!.size !== 1 || axles[1]!.size !== 1)) {
      return 'A differential between the front and the rear sends each output to one end. Here one output reaches both ends, which the simulation can’t share yet.';
    }
  }
  for (const axle of ['front', 'rear'] as const) if (perAxle[axle].size > 1) return `Two differentials on the ${axle} axle: the simulation shares an axle’s drive through one differential, between its two corners.`;
  return null;
}

function hasLoop(dl: Driveline, start: string): boolean {
  let t = start;
  for (let i = 0; i <= dl.diffs.length; i++) {
    const s = sourceOf(dl, t);
    if (!s || s.from === 'motor') return false;
    if (s.from === start) return true;
    t = s.from;
  }
  return true;
}

/**
 * What the tree does to the corners' settings: each corner driven or not, by a hub motor (wired from the motor) or
 * through a differential (the chassis), and each axle's differential type (that of the one between its corners; an
 * axle without one keeps its setting). And the center: how the drive is shared between the front and the rear when
 * both are driven through differentials — the type of the one between them; wired straight from the motor, the
 * shafts are tied (locked); otherwise (hub motors) undefined: by the drive split, as before.
 */
export function driveSettings(dl: Driveline, settings: Record<CornerId, CornerSettings>): { settings: Record<CornerId, CornerSettings>; center?: DiffType } {
  const out = { ...settings };
  for (const id of CORNER_IDS) {
    const src = sourceOf(dl, id);
    const on = driven(dl, id);
    const drive = src?.from === 'motor' ? 'hub' : 'chassis';
    out[id] = { ...out[id], powered: on, drive: on ? drive : out[id].drive };
  }
  for (const axle of ['front', 'rear'] as const) {
    const [l, r] = LEFT_RIGHT[axle];
    const d = dl.diffs.find((x) => x.outs.includes(l) || x.outs.includes(r));
    if (d) { const t = diffTypeOf(d); out[l] = { ...out[l], diff: t }; out[r] = { ...out[r], diff: t }; }
  }
  // The center: the nearest point where the front's and the rear's chassis drive meet (W6: the first motor's; each
  // motor added has its own, `driveUnits`).
  const center = unitCenter(dl, out, MAIN_MOTOR);
  return center ? { settings: out, center } : { settings: out };
}

/**
 * The tree a design's settings make (a design without one of its own): hub motors wired from the motor, each axle's
 * chassis-driven corners through its differential (left on the first output, right on the second), and with both
 * axles so a center differential between them, open (shared by the drive split, as the model always did).
 */
export function canonicalDriveline(settings: Record<CornerId, CornerSettings>, center: DiffType = 'open'): Driveline {
  const motor: string[] = [];
  const diffs: DiffSpec[] = [];
  for (const id of CORNER_IDS) if (settings[id].powered && settings[id].drive === 'hub') motor.push(id);
  const axleDiffs: string[] = [];
  for (const axle of ['front', 'rear'] as const) {
    const [l, r] = LEFT_RIGHT[axle];
    const on = (id: CornerId) => settings[id].powered && settings[id].drive === 'chassis';
    if (!on(l) && !on(r)) continue;
    const id = `diff-${axle}`;
    diffs.push({ id, type: settings[l].diff, outs: [on(l) ? l : null, on(r) ? r : null] });
    axleDiffs.push(id);
  }
  if (axleDiffs.length === 2) {
    diffs.push({ id: 'diff-center', type: center, outs: [axleDiffs[0]!, axleDiffs[1]!] });
    motor.push('diff-center');
  } else motor.push(...axleDiffs);
  return { motor, diffs };
}

/** Whether a tree still makes these settings (a corner's drive changed elsewhere: it doesn't). */
export function matchesSettings(dl: Driveline, settings: Record<CornerId, CornerSettings>): boolean {
  const made = driveSettings(dl, settings).settings;
  return CORNER_IDS.every((id) => made[id].powered === settings[id].powered && (!settings[id].powered || made[id].drive === settings[id].drive) && made[id].diff === settings[id].diff);
}

/**
 * A design's tree: its own while it matches its settings, else the one its settings make (W6: keeping the motors added,
 * unwired: the settings drive every corner from the first one).
 */
export function drivelineOf(d: { driveline?: Driveline; settings: Record<CornerId, CornerSettings> }): Driveline {
  return d.driveline && matchesSettings(d.driveline, d.settings) ? d.driveline : keepMotors(d.settings, d.driveline);
}

/** The center differential's type the simulation uses (undefined: shared by the drive split, as before). */
export const centerDiffOf = (d: { driveline?: Driveline; settings: Record<CornerId, CornerSettings> }): DiffType | undefined =>
  driveSettings(drivelineOf(d), d.settings).center;

/** Without `target` anywhere (its wire taken away). */
export function cutDrive(dl: Driveline, target: string): Driveline {
  return {
    motor: dl.motor.filter((t) => t !== target),
    diffs: dl.diffs.map((d) => (d.outs.includes(target) ? { ...d, outs: d.outs.map((o) => (o === target ? null : o)) as DiffSpec['outs'] } : d)),
    ...(dl.motors ? { motors: dl.motors.map((m) => (m.to.includes(target) ? { ...m, to: m.to.filter((t) => t !== target) } : m)) } : {}),
  };
}

/** A wire from a motor or a differential's output to a corner or a differential (replacing what was there). */
export function wireDrive(dl: Driveline, from: DriveFrom, to: string): Driveline | { refused: string } {
  if (typeof from === 'object' && 'diff' in from && from.diff === to) return { refused: 'A differential can’t drive itself.' };
  let next = cutDrive(dl, to);
  if (from === 'motor' || (typeof from === 'object' && 'motor' in from && from.motor === MAIN_MOTOR)) next = { ...next, motor: [...next.motor, to] };
  else if ('motor' in from) {
    const id = from.motor;
    if (!next.motors?.some((m) => m.id === id)) return { refused: 'That motor isn’t there.' };
    next = { ...next, motors: next.motors.map((m) => (m.id === id ? { ...m, to: [...m.to, to] } : m)) };
  } else {
    const d = next.diffs.find((x) => x.id === from.diff);
    if (!d) return { refused: 'That differential isn’t there.' };
    const outs = [...d.outs] as DiffSpec['outs'];
    outs[from.out] = to;
    next = { ...next, diffs: next.diffs.map((x) => (x.id === d.id ? { ...x, outs } : x)) };
  }
  const why = checkDriveline(next);
  return why ? { refused: why } : next;
}

/** A new differential's id (diff-1, diff-2…). */
export function newDiffId(dl: Driveline): string {
  for (let i = 1; ; i++) if (!dl.diffs.some((d) => d.id === `diff-${i}`)) return `diff-${i}`;
}

/** Without a differential (its wires go with it). */
export function removeDiff(dl: Driveline, id: string): Driveline {
  const cut = cutDrive(dl, id);
  return { ...cut, diffs: cut.diffs.filter((d) => d.id !== id) };
}

/** W6: a new motor's id (motor-2, motor-3…: the Powertrain is the first). */
export function newMotorId(dl: Driveline): string {
  for (let i = 2; ; i++) if (!dl.motors?.some((m) => m.id === `motor-${i}`)) return `motor-${i}`;
}

/** W6: without a motor added (its wires go with it: what it drove isn't driven). */
export function removeMotor(dl: Driveline, id: string): Driveline {
  const motors = (dl.motors ?? []).filter((m) => m.id !== id);
  const { motors: _, ...rest } = dl;
  return motors.length ? { ...rest, motors } : rest;
}

/**
 * A corner's drive set elsewhere (the Vehicle panel's Powered, hub or chassis, the axle's differential): the tree
 * changed to match, keeping the rest of it. A chassis-driven corner joins its axle's differential (or a new one,
 * wired where the other axle's drive comes from, else from the motor).
 */
export function reconcileDrive(dl: Driveline, settings: Record<CornerId, CornerSettings>, id: CornerId): Driveline {
  const s = settings[id];
  const partner = LEFT_RIGHT[axleOf(id)].find((x) => x !== id)!;
  let next = cutDrive(dl, id);
  const axleDiff = next.diffs.find((d) => d.outs.includes(partner) || d.outs.includes(id));
  if (s.powered) {
    if (s.drive === 'hub') next = { ...next, motor: [...next.motor, id] };
    else {
      const left = LEFT_RIGHT[axleOf(id)][0] === id;
      const d = axleDiff ?? next.diffs.find((x) => x.outs.every((o) => o === null) && !sourceOf(next, x.id));
      if (d) {
        const outs = [...d.outs] as DiffSpec['outs'];
        const k: number = outs[left ? 0 : 1] === null ? (left ? 0 : 1) : outs[left ? 1 : 0] === null ? (left ? 1 : 0) : -1;
        if (k >= 0) { outs[k as 0 | 1] = id; next = { ...next, diffs: next.diffs.map((x) => (x.id === d.id ? { ...x, outs } : x)) }; }
      } else {
        const nid = newDiffId(next);
        next = { ...next, diffs: [...next.diffs, { id: nid, type: s.diff, outs: left ? [id, null] : [null, id] }], motor: [...next.motor, nid] };
      }
    }
  }
  // The axle's differential type, as set.
  const d = next.diffs.find((x) => x.outs.includes(id) || x.outs.includes(partner));
  if (d && diffTypeOf(d) !== s.diff) next = { ...next, diffs: next.diffs.map((x) => (x.id === d.id ? { ...x, type: s.diff, mode: x.mode === 'bypass' ? undefined : x.mode } : x)) };
  return checkDriveline(next) ? keepMotors(settings, dl) : next;
}

/** W6: the tree the settings make, keeping `dl`'s motors added (unwired); without any: none (the settings' own). */
export function keepMotors(settings: Record<CornerId, CornerSettings>, dl?: Driveline): Driveline {
  const made = canonicalDriveline(settings);
  return dl?.motors?.length ? { ...made, motors: dl.motors.map((m) => ({ ...m, to: [] })) } : made;
}
