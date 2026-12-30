/**
 * Round 23, step 4: Results → Strength — the car's parts coloured by how near the tests brought them to breaking
 * (the user: "showing colors on components to show show close they are to "breaking" in the results tab under another
 * view"), on the tire grip key's scale: grey (little used) through yellow (60 %) and orange (90 %) to red at 100 %.
 *
 * What 100 % is: *Against its safety factor* (the worst load × the factor it needs ÷ its strength: red is a part that
 * fails *Part under its safety factor*, or would fail it with its own strength), or *Near breaking* (the worst load ÷
 * its strength: red would have broken).
 *
 * Each drawn piece of a corner (the Vehicle view's: an arm's two legs, its ball joint, the tie rod, the coilover…)
 * takes the worst of the parts it stands for (a leg: the leg and its pivot).
 */
import { create } from 'zustand';
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import { factorOf, strengthRoot, type StrengthSettings } from '../core/suspension/strength';
import { gripColor } from './gripColors';
import type { PartWorstAt } from './panels/PartMargins';

/** A piece the Vehicle view draws for a corner. */
export type PieceKey = 'uca0' | 'uca1' | 'lca0' | 'lca1' | 'lca2' | 'ucaOut' | 'lcaOut' | 'tieRod' | 'spring' | 'second' | 'pushrod' | 'rocker' | 'upright';
/** Each corner's pieces' colours (a piece left out: no part of it loaded in a test). */
export type PartPaint = Partial<Record<CornerId, Partial<Record<PieceKey, string>>>>;
/** A piece with no loads to show (drawn dim under the colours, so the coloured ones stand out). */
export const PAINT_NONE = '#4a5059';

export type StrengthBy = 'factor' | 'strength';
export const useStrengthBy = create<{ by: StrengthBy }>(() => ({ by: 'factor' }));

const LINKS: Record<string, PieceKey> = { 'upper front link': 'uca0', 'upper rear link': 'uca1', 'lower front link': 'lca0', 'lower rear link': 'lca1' };

/** The drawn piece a part belongs to (null: none drawn for it). */
export function pieceOf(part: string): PieceKey | null {
  const arm = /^(upper arm|lower arm|arm), (.+) (leg|pivot)$/.exec(part);
  if (arm) {
    const front = /front|inner/.test(arm[2]!) && !/outer/.test(arm[2]!);
    return arm[1] === 'upper arm' ? (front ? 'uca0' : 'uca1') : (front ? 'lca0' : 'lca1');
  }
  switch (part) {
    case 'upper ball joint': return 'ucaOut';
    case 'lower ball joint': return 'lcaOut';
    case 'coilover and its mounts': case 'strut': case 'strut (side load)': return 'spring';
    case 'second spring and its mounts': return 'second';
    case 'rocker pivot': return 'rocker';
    case 'kingpin': return 'upright';
  }
  if (part === 'tie rod' || part.startsWith('tie rod, ')) return 'tieRod';
  if (part === 'pushrod' || part.startsWith('pushrod, ')) return 'pushrod';
  const link = /^(.+ link)(?:, (?:chassis|upright) end)?$/.exec(part);
  if (link) return LINKS[link[1]!] ?? 'tieRod';
  return null;
}

/** How near a part came, as the colour's share (1 = red). */
export const shareOf = (use: number, factor: number, by: StrengthBy) => (by === 'factor' ? use * factor : use);

/** Each corner's pieces' colours from each part's worst (keyed `${corner} ${part}`). */
export function partPaint(worst: ReadonlyMap<string, PartWorstAt>, strength: StrengthSettings, by: StrengthBy): PartPaint | null {
  if (!worst.size) return null;
  const top: Partial<Record<CornerId, Partial<Record<PieceKey, number>>>> = {};
  for (const x of worst.values()) {
    const piece = pieceOf(x.part);
    if (!piece) continue;
    const f = factorOf(strength.parts[strengthRoot(x.id, strength.links)]?.[x.part], strength);
    const s = shareOf(x.w.use, f, by);
    const m = (top[x.id] ??= {});
    if (!(m[piece]! >= s)) m[piece] = s;
  }
  const out: PartPaint = {};
  for (const id of CORNER_IDS) {
    const m = top[id];
    if (!m) continue;
    out[id] = Object.fromEntries(Object.entries(m).map(([k, s]) => [k, gripColor(s) ?? PAINT_NONE]));
  }
  return out;
}
