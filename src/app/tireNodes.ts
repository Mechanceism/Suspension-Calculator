/**
 * Round 24, W13: the tires as Tire model nodes (the user: "just create a tire model node that can connect to multiple
 * corners. That way if there are multiple tire types they can have their own nodes going to which tires have them").
 * Each node is one kind of tire: its own grip model (the simple Magic Formula coefficients, or a .tir file), its own
 * grip against temperature (its compound), and the corners that have it. A corner is on one node at most; a corner on
 * none has the first node's tire (every corner has a tire).
 *
 * Pure functions on the list (no store here), so they can be tested.
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { TirModel } from '../core/tire/tir';
import type { TireCompound } from '../core/tire/thermal';
import type { Field, MFKey } from './store';

export interface TireSpec {
  /** `tire-1`, `tire-2`… (its name, as every node's, in the design's node names). */
  id: string;
  /** The corners with this tire (each corner on one node at most). */
  corners: CornerId[];
  /** Its simple model's coefficients (used while it has no file). */
  grip: Record<MFKey, Field>;
  /** Its .tir file (null: the simple coefficients). */
  file: TirModel | null;
  /** Its grip against tread temperature ('none': as the model gives at any temperature). */
  compound: TireCompound;
}

export const MAIN_TIRE = 'tire-1';
export const isTireId = (id: string) => /^tire-\d+$/.test(id);

/** The node a corner's tire is (the one it's wired to, else the first). */
export function tireOf(tires: readonly TireSpec[], id: CornerId): TireSpec {
  return tires.find((t) => t.corners.includes(id)) ?? tires[0]!;
}
/** Whether a corner is wired to a tire node (else it has the first one's). */
export const tireWired = (tires: readonly TireSpec[], id: CornerId) => tires.some((t) => t.corners.includes(id));

/** A new node's id (the lowest free number). */
export function newTireId(tires: readonly TireSpec[]): string {
  let n = 1;
  while (tires.some((t) => t.id === `tire-${n}`)) n++;
  return `tire-${n}`;
}

/** A corner wired to a node: off any other (a corner has one tire). */
export function wireTire(tires: readonly TireSpec[], tireId: string, corner: CornerId): TireSpec[] {
  if (!tires.some((t) => t.id === tireId)) return [...tires];
  return tires.map((t) => (t.id === tireId
    ? (t.corners.includes(corner) ? t : { ...t, corners: CORNER_IDS.filter((c) => c === corner || t.corners.includes(c)) })
    : t.corners.includes(corner) ? { ...t, corners: t.corners.filter((c) => c !== corner) } : t));
}

/** A corner's tire wire taken away (it has the first node's tire then). */
export function unwireTire(tires: readonly TireSpec[], corner: CornerId): TireSpec[] {
  return tires.map((t) => (t.corners.includes(corner) ? { ...t, corners: t.corners.filter((c) => c !== corner) } : t));
}

/** A node added: a copy of `from`'s tire (else the first's), wired to no corner. */
export function addTire(tires: readonly TireSpec[], from?: string): { tires: TireSpec[]; id: string } {
  const src = tires.find((t) => t.id === from) ?? tires[0]!;
  const id = newTireId(tires);
  return { tires: [...tires, { ...src, id, corners: [] }], id };
}

/** A node taken out (not the last: a car has a tire); its corners have the first node's tire then. */
export function removeTire(tires: readonly TireSpec[], id: string): TireSpec[] {
  if (tires.length < 2 || !tires.some((t) => t.id === id)) return [...tires];
  return tires.filter((t) => t.id !== id);
}

/**
 * The tires of these corners changed (`f`: the change to a node), as a panel or an import does for an axle or a
 * corner: a node only on these corners changes; one also on others is split, the copy on these corners changed (so the
 * others keep their tire). A corner on no node has the first node's tire, so it counts as on the first node (and is
 * wired to it, or to its changed copy, after).
 */
export function changeTiresOn(tires: readonly TireSpec[], corners: readonly CornerId[], f: (t: TireSpec) => TireSpec): TireSpec[] {
  const want = new Set(corners);
  const loose = CORNER_IDS.filter((c) => !tires.some((t) => t.corners.includes(c)));
  const all = tires.map((t, i) => (i === 0 && loose.length ? { ...t, corners: CORNER_IDS.filter((c) => t.corners.includes(c) || loose.includes(c)) } : t));
  const out: TireSpec[] = [];
  for (const t of all) {
    const on = t.corners.filter((c) => want.has(c));
    if (!on.length) { out.push(t); continue; }
    if (on.length === t.corners.length) { out.push(f(t)); continue; }
    out.push({ ...t, corners: t.corners.filter((c) => !want.has(c)) });
    out.push({ ...f({ ...t, corners: on }), id: newTireId([...all, ...out]) });
  }
  return out;
}

/**
 * All four corners on one tire changed (`f`), as importing one .tir for every tire does: the first node takes every
 * corner, the others go.
 */
export function oneTireForAll(tires: readonly TireSpec[], f: (t: TireSpec) => TireSpec): TireSpec[] {
  return [f({ ...tires[0]!, corners: [...CORNER_IDS] })];
}

/** A node's name: the one given it in the node view (`car/<id>`), else *Tire model* (numbered when there are more). */
export function tireName(tires: readonly TireSpec[], id: string, names?: Record<string, string>): string {
  const own = names?.[`car/${id}`];
  if (own) return own;
  return tires.length > 1 ? `Tire model ${tires.findIndex((t) => t.id === id) + 1}` : 'Tire model';
}

/** The corners with a node's tire: those wired to it (and, for the first node, those wired to none). */
export const cornersOfTire = (tires: readonly TireSpec[], id: string): CornerId[] => CORNER_IDS.filter((c) => tireOf(tires, c).id === id);

/** The nodes in order, each corner on one at most, unknown corners dropped (a file's list). */
export function tidyTires(tires: readonly TireSpec[]): TireSpec[] {
  const seen = new Set<CornerId>();
  return tires.map((t) => {
    const corners = CORNER_IDS.filter((c) => t.corners.includes(c) && !seen.has(c));
    for (const c of corners) seen.add(c);
    return { ...t, corners };
  });
}
