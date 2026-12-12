/**
 * Tire grip-use colours (round 10, L2): a tire shades from grey (little of its grip used) through yellow to orange as
 * it nears its limit, and turns red at 100 % (past its grip: sliding, locked or spinning). Used by the Vehicle view
 * and the test playback, with a key; on / off in the View menu.
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { VehicleModel } from './useVehicle';

/** The ramp's stops: grip use (0–1) and colour. Red is a step at 1, not part of the blend. */
export const GRIP_STOPS: readonly { at: number; color: string }[] = [
  { at: 0, color: '#9aa1ab' },
  { at: 0.6, color: '#f2d14b' },
  { at: 0.9, color: '#f5922f' },
];
export const GRIP_OVER = '#e5484d';

const rgb = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));
const hex = (c: number[]) => '#' + c.map((v) => Math.round(Math.max(0, Math.min(255, v))).toString(16).padStart(2, '0')).join('');

/** The colour for a grip use (1 = all of the tire's grip); null when there's none to show (in the air, no grip model). */
export function gripColor(u: number | undefined | null): string | null {
  if (u === undefined || u === null || !Number.isFinite(u) || u < 0) return null;
  if (u >= 1) return GRIP_OVER;
  const stops = GRIP_STOPS;
  if (u >= stops[stops.length - 1]!.at) return stops[stops.length - 1]!.color;
  let k = 0;
  while (k + 1 < stops.length && u > stops[k + 1]!.at) k++;
  const a = stops[k]!, b = stops[k + 1]!;
  const t = (u - a.at) / (b.at - a.at);
  const ca = rgb(a.color), cb = rgb(b.color);
  return hex(ca.map((v, i) => v + (cb[i]! - v) * t));
}

/** Each corner's colour from grip uses (missing / NaN corners: null). */
export function gripColorsFor(use: Partial<Record<CornerId, number>> | null | undefined): Record<CornerId, string | null> | null {
  if (!use) return null;
  const out = {} as Record<CornerId, string | null>;
  let any = false;
  for (const id of CORNER_IDS) { out[id] = gripColor(use[id]); if (out[id]) any = true; }
  return any ? out : null;
}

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
