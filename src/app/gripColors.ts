/**
 * Tire colours (round 10, L2), in the Vehicle view and the test playback, with a key; on / off and what they show in
 * the View menu (or the key's Grip / Load switch).
 * - Grip use: grey (little of its grip used) through yellow to orange as it nears its limit, red at 100 % (past its
 *   grip: sliding, locked or spinning).
 * - Load: the tire's load against its load at rest: blue when lighter (full blue at half, and a lifted wheel), grey
 *   at rest, orange when heavier (full at 1½×). Shows the load transfer: in a turn the outside tires warm, the inside
 *   ones cool.
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { VehicleModel } from './useVehicle';

export interface ColorStop { at: number; color: string }

/** The grip ramp's stops: grip use (0–1) and colour. Red is a step at 1, not part of the blend. */
export const GRIP_STOPS: readonly ColorStop[] = [
  { at: 0, color: '#9aa1ab' },
  { at: 0.6, color: '#f2d14b' },
  { at: 0.9, color: '#f5922f' },
];
export const GRIP_OVER = '#e5484d';

/**
 * The load ramp's stops: load ÷ load at rest (diverging about 1, grey), full blue at half (and less: a lifted wheel),
 * full orange at 1½× and more — tight enough that a moderate turn (±20 %) shows.
 */
export const LOAD_STOPS: readonly ColorStop[] = [
  { at: 0.5, color: '#3d8ef0' },
  { at: 1, color: '#9aa1ab' },
  { at: 1.5, color: '#f2792b' },
];

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** Linear RGB blend along the stops, held at the ends. */
export function rampColor(stops: readonly ColorStop[], x: number): string {
  const first = stops[0]!, last = stops[stops.length - 1]!;
  if (x <= first.at) return first.color;
  if (x >= last.at) return last.color;
  let k = 0;
  while (k + 1 < stops.length && x > stops[k + 1]!.at) k++;
  const a = stops[k]!, b = stops[k + 1]!;
  const t = (x - a.at) / (b.at - a.at);
  const ca = rgb(a.color), cb = rgb(b.color);
  return hex(ca.map((v, i) => v + (cb[i]! - v) * t));
}

const finite = (u: number | undefined | null): u is number => u !== undefined && u !== null && Number.isFinite(u);

/** The colour for a grip use (1 = all of the tire's grip); null when there's none to show (in the air, no grip model). */
export function gripColor(u: number | undefined | null): string | null {
  if (!finite(u) || u < 0) return null;
  return u >= 1 ? GRIP_OVER : rampColor(GRIP_STOPS, u);
}

/** The colour for a load ratio (load ÷ load at rest; 0 = off the ground); null when there's none. */
export function loadColor(r: number | undefined | null): string | null {
  return finite(r) ? rampColor(LOAD_STOPS, Math.max(0, r)) : null;
}

/** Each corner's colour (missing / NaN corners: null); null when no corner has one. */
export function colorsFor(
  values: Partial<Record<CornerId, number>> | null | undefined, color: (v: number | undefined) => string | null,
): Record<CornerId, string | null> | null {
  if (!values) return null;
  const out = {} as Record<CornerId, string | null>;
  let any = false;
  for (const id of CORNER_IDS) { out[id] = color(values[id]); if (out[id]) any = true; }
  return any ? out : null;
}
export const gripColorsFor = (use: Partial<Record<CornerId, number>> | null | undefined) => colorsFor(use, gripColor);

/**
 * Each tire's grip use for the colours (round 10, L2): in Tests / Compare playback the frame's own numbers (those the
 * playback panel lists), otherwise the solved car's. A tire off the ground (or loaded past the grip curves' range)
 * has none to show.
 */
export function tireGripUse(model: VehicleModel | null, frame: Record<CornerId, number> | null): Partial<Record<CornerId, number>> | null {
  if (frame) return frame;
  const r = model?.result;
  if (!r?.grip) return null;
  return Object.fromEntries(CORNER_IDS.map((id) => {
    const u = r.grip!.corners[id]?.utilization ?? NaN;
    return [id, (r.corners[id]?.tireLoad ?? 0) > 25 && u < 100 ? u : NaN];
  }));
}

/**
 * Each tire's load ÷ its load at rest (the car standing level): from the playback frame's loads when given, otherwise
 * the solved car's. NaN where the load at rest is unknown.
 */
export function tireLoadRatio(model: VehicleModel | null, frame: Record<CornerId, number> | null): Partial<Record<CornerId, number>> | null {
  const loads = frame ?? (model?.result ? Object.fromEntries(CORNER_IDS.map((id) => [id, model.result!.corners[id]?.tireLoad ?? NaN])) : null);
  if (!loads || !model) return null;
  return Object.fromEntries(CORNER_IDS.map((id) => {
    const rest = model.staticLoads[id] ?? 0;
    return [id, rest > 0 ? (loads[id] ?? NaN) / rest : NaN];
  }));
}

/** The tire colours to draw: by grip use or by load, from the frame (playback) or the solved car. */
export function tireColors(
  by: 'grip' | 'load', model: VehicleModel | null, frame: { use: Record<CornerId, number> | null; load: Record<CornerId, number> | null } | null,
): Record<CornerId, string | null> | null {
  // A playback frame without loads (none recorded) shows none rather than the solved car's.
  if (by === 'load') return frame && !frame.load ? null : colorsFor(tireLoadRatio(model, frame?.load ?? null), loadColor);
  return gripColorsFor(tireGripUse(model, frame?.use ?? null));
}
