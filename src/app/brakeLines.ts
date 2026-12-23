/**
 * Round 24, W5: the brakes as wired in the node view — the master cylinder, the proportioning valve and the handbrake
 * (the user: "a master brake cylinder node that goes to a proportional valve that then goes to the corners. The
 * master cylinder can go straight to the corners but that would just bypass setting brake proportioning. This way it
 * keeps the hydraulics modeled normally"; "I like the seperate handbrake").
 *
 * - A corner with a brake is wired from the valve (the usual) or straight from the master cylinder (`direct`). Both
 *   corners of an axle share its circuit, so they're wired from the same place.
 * - The valve can only lower a circuit's pressure: the one that would get too much is trimmed to the bias set, so the
 *   axle that needs more sets the pedal force. An axle wired straight from the master cylinder gets its full pressure:
 *   with the valve on both axles the bias is the one set; on the rears only, never less to the front than the
 *   hydraulics' own split (the larger of the two); on the fronts only, the smaller; on neither, the hydraulics' own.
 * - Off: the master cylinder Off brakes nothing, the valve Off passes nothing to its corners, Bypass passes the
 *   pressure straight (as wired from the master cylinder). A corner wired to a part that's Off keeps its wire (faint)
 *   and its brake (`brakesWired`), back when that's on.
 * - The handbrake holds the corners wired to it (absent: the rears with a brake); Off: none.
 */
import { CORNER_IDS, isFront, type BrakeMount, type CornerId } from '../core/vehicle/vehicle';

export interface BrakeLines {
  /** The corners wired straight from the master cylinder (the others with a brake: through the valve). */
  direct?: CornerId[];
  /** The corners wired to the handbrake (absent: the rears with a brake). */
  handbrake?: CornerId[];
}
export type BrakeSource = 'mc' | 'valve';
/** The parts' modes that reach the brakes (the store's `NodeModes`). */
export interface BrakeModes {
  brakes?: 'off';
  valve?: 'off' | 'bypass';
  handbrake?: 'off';
  brakesWired?: Partial<Record<CornerId, BrakeMount>>;
}
interface BrakeState {
  settings: Record<CornerId, { brake: BrakeMount }>;
  nodeModes?: BrakeModes;
  brakeLines?: BrakeLines;
}

const partner = (id: CornerId): CornerId => ({ FL: 'FR', FR: 'FL', RL: 'RR', RR: 'RL' } as const)[id];

/** The brake a corner is wired for (braking now, or wired to a part that's Off), or none. */
export const brakeWired = (d: BrakeState, id: CornerId): Exclude<BrakeMount, 'none'> | null => {
  const b = d.settings[id].brake;
  if (b !== 'none') return b;
  return (d.nodeModes?.brakesWired?.[id] as Exclude<BrakeMount, 'none'> | undefined) ?? null;
};
/** Where a corner's brake is wired from. */
export const brakeSource = (d: BrakeState, id: CornerId): BrakeSource => (d.brakeLines?.direct?.includes(id) ? 'mc' : 'valve');
/** The master cylinder's mode, and the valve's. */
export const mcMode = (d: BrakeState): 'on' | 'off' => (d.nodeModes?.brakes === 'off' ? 'off' : 'on');
export const valveMode = (d: BrakeState): 'on' | 'off' | 'bypass' => d.nodeModes?.valve ?? 'on';
/** The pressure reaches a corner wired from this source (the master cylinder on; through the valve, it not Off). */
export const pressureReaches = (d: BrakeState, src: BrakeSource) => mcMode(d) === 'on' && (src === 'mc' || valveMode(d) !== 'off');

/**
 * The corners' brakes from the wiring and the modes: a wired corner the pressure reaches has its brake, one it
 * doesn't is remembered in `brakesWired` (its brake back when it does).
 */
export function settleBrakes<S extends BrakeState['settings'][CornerId]>(
  settings: Record<CornerId, S>, nodeModes: BrakeModes | undefined, lines: BrakeLines | undefined,
): { settings: Record<CornerId, S>; brakesWired: Partial<Record<CornerId, BrakeMount>> | undefined } {
  const d: BrakeState = { settings, nodeModes, brakeLines: lines };
  const out = { ...settings };
  const wired: Partial<Record<CornerId, BrakeMount>> = {};
  for (const id of CORNER_IDS) {
    const m = brakeWired(d, id);
    if (!m) { if (out[id].brake !== 'none') out[id] = { ...out[id], brake: 'none' }; continue; }
    if (pressureReaches(d, brakeSource(d, id))) { if (out[id].brake !== m) out[id] = { ...out[id], brake: m }; }
    else { wired[id] = m; if (out[id].brake !== 'none') out[id] = { ...out[id], brake: 'none' }; }
  }
  return { settings: out, brakesWired: Object.keys(wired).length ? wired : undefined };
}

/**
 * Wiring a corner's brake from a source (or none): `direct` changed, and the other corner of its axle moved with it
 * when it's wired from the other one (an axle's two brakes share one circuit). `moved`: that corner.
 */
export function wireBrakeLines(d: BrakeState, id: CornerId, src: BrakeSource | null): { lines: BrakeLines | undefined; moved?: CornerId } {
  const direct = new Set(d.brakeLines?.direct ?? []);
  let moved: CornerId | undefined;
  if (src === 'mc') direct.add(id); else direct.delete(id);
  const o = partner(id);
  if (src && brakeWired(d, o) && brakeSource(d, o) !== src) {
    if (src === 'mc') direct.add(o); else direct.delete(o);
    moved = o;
  }
  const list = CORNER_IDS.filter((c) => direct.has(c));
  const { direct: _, ...rest } = d.brakeLines ?? {};
  const lines: BrakeLines = { ...rest, ...(list.length ? { direct: list } : {}) };
  return { lines: Object.keys(lines).length ? lines : undefined, ...(moved ? { moved } : {}) };
}

/** An axle's circuit: through the valve (it On), from the master cylinder (or the valve bypassed), or no brakes. */
export function axleCircuit(d: BrakeState, front: boolean): 'valve' | 'mc' | null {
  const ids = CORNER_IDS.filter((id) => isFront(id) === front && d.settings[id].brake !== 'none');
  if (!ids.length) return null;
  return ids.some((id) => brakeSource(d, id) === 'valve') && valveMode(d) === 'on' ? 'valve' : 'mc';
}

/** No axle through the valve: the bias is the hydraulics' own (none set). */
export const hydraulicSplit = (d: BrakeState) => axleCircuit(d, true) !== 'valve' && axleCircuit(d, false) !== 'valve';

/**
 * The front share of the braking (0–1): the bias set (`set`), the hydraulics' own split (`natural`, from the master
 * cylinders and calipers), or between them as the valve can trim (above). Without a split from the hydraulics, the
 * one set.
 */
export function brakeBias(d: BrakeState, set: number, natural: number): number {
  if (!Number.isFinite(natural)) return set;
  const f = axleCircuit(d, true), r = axleCircuit(d, false);
  // (One axle braked: the bias doesn't share anything.)
  if (!f || !r) return f === 'valve' || r === 'valve' ? set : natural;
  if (f === 'valve' && r === 'valve') return set;
  if (r === 'valve') return Math.max(natural, set);
  if (f === 'valve') return Math.min(natural, set);
  return natural;
}

/** The handbrake's corners until it's wired: the rears with a brake (wired: the handbrake works them mechanically). */
const handbrakeDefault = (d: BrakeState) => CORNER_IDS.filter((id) => !isFront(id) && !!brakeWired(d, id));
/** The corners wired to the handbrake (On or Off). */
export const handbrakeWired = (d: BrakeState): CornerId[] => d.brakeLines?.handbrake ?? handbrakeDefault(d);
/** The corners the handbrake holds (Off: none). */
export function handbrakeCorners(d: BrakeState): CornerId[] {
  if (d.nodeModes?.handbrake === 'off') return [];
  return handbrakeWired(d);
}
/**
 * What the simulation is told: the handbrake's corners, when they can differ from its own default (the rears braking:
 * the handbrake wired or Off, or a brake remembered while the pressure doesn't reach it).
 */
export const handbrakeFor = (d: BrakeState): CornerId[] | undefined =>
  (d.nodeModes?.handbrake === 'off' || d.brakeLines?.handbrake || d.nodeModes?.brakesWired ? handbrakeCorners(d) : undefined);

/** The handbrake wired to a corner, or taken off it. */
export function wireHandbrake(d: BrakeState, id: CornerId, on: boolean): BrakeLines {
  const now = new Set(d.brakeLines?.handbrake ?? handbrakeDefault(d));
  if (on) now.add(id); else now.delete(id);
  return { ...(d.brakeLines ?? {}), handbrake: CORNER_IDS.filter((c) => now.has(c)) };
}
