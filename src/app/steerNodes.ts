/**
 * Round 24, W7: several Steering and Power steering nodes (the user: "the ability to do all the different conbinations
 * like that of nodes"; a second Steering node: "Another rack, own ratio"; several Power steering nodes: "each its own
 * assist").
 *
 * - The first Steering node is the car's steering (its ratio, curve and travel limit, as before). A Steering node added
 *   is another rack or steering box on the same steering wheel — a rear rack for four-wheel steering, say — with its own
 *   travel per steering-wheel turn (negative: it steers the other way) and its own ± travel limit. Its ratio is fixed:
 *   its travel is the first rack's times the ratio of the two per-turn travels (at center), held within its own limit.
 * - A Power steering node added is an assist of its own (its own power; the feel, taper and rated speed are the
 *   steering system's), wired from one Steering node. On, Off (its corners don't steer, their wires stay) or Bypass
 *   (they steer by hand).
 * - A corner is wired from one node. The ones wired to the first Steering or Power steering node keep their usual
 *   settings (`steered`, `powerSteering`); one wired to a node added is listed in `corners`, with `steered` set while
 *   its node lets it steer and `powerSteering` set behind an assist.
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { Field, NodeMode } from './store';

export const MAIN_RACK = 'steering';
export const MAIN_ASSIST = 'psteer';

/** A Steering node added: its travel per steering-wheel turn (mm, or ° for an arm) and its ± travel limit. */
export interface SteerRackSpec { id: string; cFactor: Field; rackLimit: Field }
/** A Power steering node added: the Steering node it's wired from, its mode and its power (W). */
export interface AssistSpec { id: string; from: string; mode: NodeMode; assistPower: Field }
export interface SteerNodes {
  racks?: SteerRackSpec[];
  assists?: AssistSpec[];
  /** The corners wired to a node added (the others: as their settings say). */
  corners?: Partial<Record<CornerId, string>>;
  /** The Steering node the first Power steering node is wired from (absent: the first Steering node). */
  mainFrom?: string;
}

interface SteerState {
  settings: Record<CornerId, { steered: boolean; powerSteering?: boolean }>;
  nodeModes?: { powerSteering?: Exclude<NodeMode, 'on'> };
  steerNodes?: SteerNodes;
}

export const isRackId = (id: string) => id === MAIN_RACK || /^steering-\d{1,4}$/.test(id);
export const isAssistId = (id: string) => id === MAIN_ASSIST || /^psteer-\d{1,4}$/.test(id);

/** The node a corner's steering is wired from (null: none). */
export function steerSourceOf(d: SteerState, id: CornerId): string | null {
  const own = d.steerNodes?.corners?.[id];
  if (own) return own;
  const s = d.settings[id];
  if (!s.steered) return s.powerSteering === true && d.nodeModes?.powerSteering === 'off' ? MAIN_ASSIST : null;
  return s.powerSteering === false ? MAIN_RACK : MAIN_ASSIST;
}

/** A Power steering node's mode (the first: the store's). */
export function assistModeOf(d: SteerState, id: string): NodeMode {
  if (id === MAIN_ASSIST) return d.nodeModes?.powerSteering ?? 'on';
  return d.steerNodes?.assists?.find((a) => a.id === id)?.mode ?? 'on';
}

/** The Steering node behind a node (a Steering node: itself; a Power steering node: the one it's wired from). */
export function rackOfNode(d: SteerState, id: string): string {
  if (isRackId(id)) return id;
  if (id === MAIN_ASSIST) return d.steerNodes?.mainFrom ?? MAIN_RACK;
  return d.steerNodes?.assists?.find((a) => a.id === id)?.from ?? MAIN_RACK;
}

/** Whether a node wired to a corner lets it steer (a Steering node: yes; a Power steering node: not when Off). */
export const lets = (d: SteerState, node: string) => isRackId(node) || assistModeOf(d, node) !== 'off';

/** The next free id for a node added (`steering-2`, `psteer-2`…). */
export function newSteerId(sn: SteerNodes | undefined, kind: 'rack' | 'assist'): string {
  const taken = new Set([...(sn?.racks ?? []).map((r) => r.id), ...(sn?.assists ?? []).map((a) => a.id)]);
  const head = kind === 'rack' ? 'steering' : 'psteer';
  let n = 2;
  while (taken.has(`${head}-${n}`)) n++;
  return `${head}-${n}`;
}

/** Drop empty parts (absent when nothing is added or wired to one). */
export function tidySteerNodes(sn: SteerNodes): SteerNodes | undefined {
  const corners = Object.fromEntries(Object.entries(sn.corners ?? {}).filter(([, v]) => !!v));
  const out: SteerNodes = {
    ...(sn.racks?.length ? { racks: sn.racks } : {}),
    ...(sn.assists?.length ? { assists: sn.assists } : {}),
    ...(Object.keys(corners).length ? { corners } : {}),
    ...(sn.mainFrom && sn.mainFrom !== MAIN_RACK ? { mainFrom: sn.mainFrom } : {}),
  };
  return Object.keys(out).length ? out : undefined;
}

/**
 * The settings and wires after a corner is wired from a node (null: unwired). The first Steering / Power steering
 * node: its usual settings; a node added: listed, steering while the node lets it.
 */
export function wireSteerTo(d: SteerState, id: CornerId, node: string | null): { steered: boolean; powerSteering: boolean; steerNodes: SteerNodes | undefined } {
  const corners = { ...(d.steerNodes?.corners ?? {}) };
  delete corners[id];
  const added = !!node && node !== MAIN_RACK && node !== MAIN_ASSIST;
  if (added) corners[id] = node!;
  const steerNodes = tidySteerNodes({ ...(d.steerNodes ?? {}), corners });
  if (!node) return { steered: false, powerSteering: false, steerNodes };
  const behind = isAssistId(node);
  return { steered: lets({ ...d, steerNodes }, node), powerSteering: behind, steerNodes };
}

/**
 * The car's racks for the core (`SteeringSpec.racks`): each steered corner on a Steering node added, its travel per mm
 * of the first rack and its limit. Absent when none is.
 */
export function racksOf(d: SteerState, main: { cFactor: number }): Partial<Record<CornerId, { scale: number; limit: number }>> | undefined {
  const out: Partial<Record<CornerId, { scale: number; limit: number }>> = {};
  for (const id of CORNER_IDS) {
    if (!d.settings[id].steered) continue;
    const src = steerSourceOf(d, id);
    if (!src) continue;
    const rack = rackOfNode(d, src);
    if (rack === MAIN_RACK) continue;
    const r = d.steerNodes?.racks?.find((x) => x.id === rack);
    if (!r) continue;
    const scale = Math.abs(main.cFactor) > 1e-9 ? r.cFactor.value / main.cFactor : 0;
    out[id] = { scale, limit: Math.abs(r.rackLimit.value) };
  }
  return Object.keys(out).length ? out : undefined;
}

/**
 * Each steered corner's assist power (W; 0: by hand) when any Power steering node added, or any rack added, is in use
 * (absent otherwise: the steering system's one assist, as before). `mainPower`: the first Power steering node's.
 */
export function assistsOf(d: SteerState, mainPower: number): Partial<Record<CornerId, number>> | undefined {
  const sn = d.steerNodes;
  if (!sn?.corners || !Object.keys(sn.corners).length) {
    if (!sn?.mainFrom || sn.mainFrom === MAIN_RACK) return undefined;
  }
  const out: Partial<Record<CornerId, number>> = {};
  for (const id of CORNER_IDS) {
    if (!d.settings[id].steered) continue;
    const src = steerSourceOf(d, id);
    if (!src) continue;
    if (isRackId(src)) { out[id] = 0; continue; }
    const mode = assistModeOf(d, src);
    out[id] = mode !== 'on' ? 0 : src === MAIN_ASSIST ? mainPower : Math.max(0, sn?.assists?.find((a) => a.id === src)?.assistPower.value ?? 0);
  }
  return out;
}

/** A node added taken away: the corners wired to it stop steering (unwired); a Power steering node wired from a rack taken away goes back to the first. */
export function removeSteerNode(d: SteerState, node: string): { settings: SteerState['settings']; steerNodes: SteerNodes | undefined } {
  const sn = d.steerNodes ?? {};
  const settings = { ...d.settings };
  const corners = { ...(sn.corners ?? {}) };
  for (const id of CORNER_IDS) {
    if (corners[id] !== node) continue;
    delete corners[id];
    settings[id] = { ...settings[id], steered: false, powerSteering: false };
  }
  const steerNodes = tidySteerNodes({
    ...sn, corners,
    racks: (sn.racks ?? []).filter((r) => r.id !== node),
    assists: (sn.assists ?? []).filter((a) => a.id !== node).map((a) => (a.from === node ? { ...a, from: MAIN_RACK } : a)),
    ...(sn.mainFrom === node ? { mainFrom: undefined } : {}),
  });
  return { settings, steerNodes };
}
