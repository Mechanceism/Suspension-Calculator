/**
 * Round 24, W5: the brakes as wired in the node view — the master cylinder, the proportioning valve and the handbrake
 * (the user: "a master brake cylinder note that goes to a proportional valve that then goes to the corners. The
 * master cylinder can go straight to the corners but that would just bypass setting brake proportioning. This way it
 * keeps the hydraulics modeled normally"; "I like the seperate handbrake").
 *
 * W8 (the user: "Master cylinder and proportioning valve should be allowed to have multiple … a handbrake is a type of
 * master cylinder"; "2 master cylinders on the same pedal where 1 goes to both front tires and the other goes to both
 * rear"; a valve: "1 input and 1, 2, or 4 outputs … 50% would be 50% of the flow to output 1 in a setup with 2"):
 *
 * - Master cylinders, as many as wanted, each a *type*: Pedal (on the brake pedal; several share it through a balance
 *   bar), Handbrake (locks the corners wired to it when pulled, as the handbrake did) or Steering brake (a lever that
 *   brakes the corner wired to it: used by the tests from W10). The first two are the car's `mc` (Pedal) and
 *   `handbrake` (Handbrake); their modes are the store's `nodeModes.brakes` / `.handbrake`, an added one's its own.
 * - Proportioning valves, as many as wanted: one input (a Pedal master cylinder), 1, 2 or 4 outputs. Fixed %: with two
 *   or four outputs, each output's share of the braking its outputs make, the shares adding to 100 % (the valve can only
 *   lower a pressure: the output that would get more than its share is trimmed); with one, the share of its input's
 *   pressure it passes. The first valve, `valve`, starts with two outputs (the fronts on the first, the rears on the
 *   second), its first output's share the car's *Brake bias* — as the one valve was. A new one: equal shares (50 %).
 * - A corner's pedal brake is wired from a Pedal master cylinder (its full pressure) or a valve's output. Both corners
 *   of an axle share its circuit, so they're wired from the same place. Off: the master cylinder Off brakes nothing,
 *   a valve Off passes nothing, Bypass passes its input straight. A corner wired to a part that's Off keeps its wire
 *   (faint) and its brake (`brakesWired`), back when that's on.
 * - The simulation brakes each axle as a whole: each axle's master cylinder (`dualOf`: the axles on two of them) and
 *   its valve output's pressure share (`valveGains`) give the hydraulics' split, the brake bias the tests use.
 */
import { CORNER_IDS, isFront, type BrakeMount, type CornerId } from '../core/vehicle/vehicle';

/** W8: what a master cylinder works from. */
export type McType = 'pedal' | 'handbrake' | 'steer';
export const MC_TYPES: [McType, string][] = [['pedal', 'Pedal'], ['handbrake', 'Handbrake'], ['steer', 'Steering brake']];
/** W8: a master cylinder (the first two: a type set other than their own; the others: added). */
export interface McSpec {
  id: string;
  type: McType;
  /** An added one Off (the first two: the store's node modes). */
  off?: boolean;
  /** A Handbrake or Steering brake one: the corners wired to it (the first Handbrake's: `BrakeLines.handbrake`). */
  corners?: CornerId[];
  /** W10: a Steering brake one: where it starts, % of the steering's travel to the lock (absent: STEER_BRAKE_FROM). */
  from?: number;
  /** W11: a Steering brake one: the signal node wired to its Pull (how hard, 0–1, in place of its own rule). */
  pull?: string;
}
/** W10: a steering brake starts at this share of the steering's travel to the lock (%), reaching the wheel's grip at the lock. */
export const STEER_BRAKE_FROM = 70;
/** W8: a proportioning valve: the master cylinder it's wired from, its mode, its outputs and their shares (%). */
export interface ValveSpec {
  id: string;
  from: string;
  mode?: 'off' | 'bypass';
  outputs: 1 | 2 | 4;
  /** Each output's share (%; absent: the first valve's from the Brake bias with two outputs, else equal / 50 % with one). */
  shares?: number[];
  /**
   * W9: *Knee and slope* (absent: *Fixed %*): each output passes the full pressure up to its knee (bar), then its slope
   * (%) of each bar above it.
   */
  kind?: 'knee';
  knees?: number[];
  slopes?: number[];
}
/** W9: a valve's kinds. */
export const VALVE_KINDS: [string, string][] = [['fixed', 'Fixed %'], ['knee', 'Knee and slope']];
/** W9: an output's knee (bar) and slope (%) as set, else the first's 30 bar and 100 % (none taken off), the others' 20 bar and 50 %. */
export const kneeOf = (v: ValveSpec, k: number) => v.knees?.[k] ?? (k === 0 ? 30 : 20);
export const slopeOf = (v: ValveSpec, k: number) => v.slopes?.[k] ?? (k === 0 ? 100 : 50);
/** W9: the pressure an output passes for a pressure in (bar). */
export function kneeOut(v: ValveSpec, k: number, p: number): number {
  const knee = Math.max(0, kneeOf(v, k)), s = Math.max(0, Math.min(100, slopeOf(v, k))) / 100;
  return p <= knee ? p : knee + s * (p - knee);
}

/**
 * W9: an ABS module: the corners wired to it have anti-lock brakes (the first's: each corner's ABS tick, `settings.abs`;
 * one added: `corners`). Off: none of its corners have it (their wires stay, faint).
 */
export interface AbsSpec { id: string; off?: boolean; corners?: CornerId[] }
export const MAIN_ABS = 'abs';
export const isAbsId = (id: string) => id === MAIN_ABS || /^abs-\d{1,4}$/.test(id);
export interface BrakeLines {
  /** The corners wired straight from the first master cylinder. */
  direct?: CornerId[];
  /** W8: the corners wired from anything else (an added master cylinder's id, or `valve id:output`), not the usual. */
  pedal?: Partial<Record<CornerId, string>>;
  /** The corners wired to the first handbrake (absent: the rears with a brake). */
  handbrake?: CornerId[];
  /** W8: the master cylinders added, and the first two's types when changed. */
  mcs?: McSpec[];
  /** W8: the valves added, and the first's own settings when changed. */
  valves?: ValveSpec[];
  /** W9: the ABS modules added (the first's corners are the corners' ABS ticks; its mode the node modes'). */
  abs?: AbsSpec[];
}
/** Where a corner's pedal brake comes from: a master cylinder's id, or `valve id:output`. */
export type BrakeSource = string;
/** The parts' modes that reach the brakes (the store's `NodeModes`). */
export interface BrakeModes {
  brakes?: 'off';
  valve?: 'off' | 'bypass';
  handbrake?: 'off';
  /** W9: the first ABS module Off. */
  abs?: 'off';
  brakesWired?: Partial<Record<CornerId, BrakeMount>>;
}
interface BrakeState {
  settings: Record<CornerId, { brake: BrakeMount; abs?: boolean }>;
  nodeModes?: BrakeModes;
  brakeLines?: BrakeLines;
  /** The first valve's share to its first output, with two outputs (%). */
  vehicle?: { brakeBias: { value: number } };
}

export const MAIN_MC = 'mc';
export const MAIN_HANDBRAKE = 'handbrake';
export const MAIN_VALVE = 'valve';
const partner = (id: CornerId): CornerId => ({ FL: 'FR', FR: 'FL', RL: 'RR', RR: 'RL' } as const)[id];

// ── The parts ────────────────────────────────────────────────────────────────────────────────────────────────

/** Every master cylinder: the first two (their types as set), then those added. */
export function mcsOf(d: Pick<BrakeState, 'brakeLines'>): McSpec[] {
  const own = d.brakeLines?.mcs ?? [];
  const first = (id: string, type: McType): McSpec => ({ ...(own.find((m) => m.id === id) ?? {}), id, type: own.find((m) => m.id === id)?.type ?? type });
  return [first(MAIN_MC, 'pedal'), first(MAIN_HANDBRAKE, 'handbrake'), ...own.filter((m) => m.id !== MAIN_MC && m.id !== MAIN_HANDBRAKE)];
}
export const mcOf = (d: Pick<BrakeState, 'brakeLines'>, id: string) => mcsOf(d).find((m) => m.id === id);
export const isMcId = (id: string) => id === MAIN_MC || id === MAIN_HANDBRAKE || /^mc-\d{1,4}$/.test(id);
/** A master cylinder On (the first two: the store's node modes). */
export function mcOn(d: Pick<BrakeState, 'brakeLines' | 'nodeModes'>, id: string): boolean {
  if (id === MAIN_MC) return d.nodeModes?.brakes !== 'off';
  if (id === MAIN_HANDBRAKE) return d.nodeModes?.handbrake !== 'off';
  return !mcOf(d, id)?.off;
}

/** Every valve: the first (its settings as set), then those added. */
export function valvesOf(d: Pick<BrakeState, 'brakeLines'>): ValveSpec[] {
  const own = d.brakeLines?.valves ?? [];
  const first = own.find((v) => v.id === MAIN_VALVE);
  return [{ from: MAIN_MC, outputs: 2, ...(first ?? {}), id: MAIN_VALVE }, ...own.filter((v) => v.id !== MAIN_VALVE)];
}
export const valveOf = (d: Pick<BrakeState, 'brakeLines'>, id: string) => valvesOf(d).find((v) => v.id === id);
export const isValveId = (id: string) => id === MAIN_VALVE || /^valve-\d{1,4}$/.test(id);
/** A valve's mode (the first: the store's node modes). */
export function valveModeOf(d: Pick<BrakeState, 'brakeLines' | 'nodeModes'>, id: string): 'on' | 'off' | 'bypass' {
  if (id === MAIN_VALVE) return d.nodeModes?.valve ?? 'on';
  return valveOf(d, id)?.mode ?? 'on';
}
/** A valve's output shares (%): as set, the first's from the Brake bias with two outputs, else equal (one output: 50 %). */
export function valveShares(d: BrakeState, v: ValveSpec): number[] {
  if (v.shares && v.shares.length === v.outputs) return v.shares;
  if (v.id === MAIN_VALVE && v.outputs === 2 && d.vehicle) { const b = d.vehicle.brakeBias.value; return [b, 100 - b]; }
  return v.outputs === 1 ? [50] : Array.from({ length: v.outputs }, () => 100 / v.outputs);
}

/** A source split: a master cylinder's id, or a valve's output. */
export function parseSource(src: BrakeSource): { mc: string } | { valve: string; out: number } {
  const m = /^(.+):(\d)$/.exec(src);
  return m ? { valve: m[1]!, out: Number(m[2]) } : { mc: src };
}

// ── The corners' pedal brakes ─────────────────────────────────────────────────────────────────────────────────

/** The brake a corner is wired for (braking now, or wired to a part that's Off), or none. */
export const brakeWired = (d: BrakeState, id: CornerId): Exclude<BrakeMount, 'none'> | null => {
  const b = d.settings[id].brake;
  if (b !== 'none') return b;
  return (d.nodeModes?.brakesWired?.[id] as Exclude<BrakeMount, 'none'> | undefined) ?? null;
};
/** The first valve's usual output for a corner: the fronts its first, the rears its second (one output: the first). */
const usualOut = (d: Pick<BrakeState, 'brakeLines'>, id: CornerId) => `${MAIN_VALVE}:${isFront(id) || valveOf(d, MAIN_VALVE)!.outputs === 1 ? 0 : 1}`;
/** Where a corner's brake is wired from (a master cylinder's id, or `valve id:output`). */
export function brakeSource(d: Pick<BrakeState, 'brakeLines'>, id: CornerId): BrakeSource {
  if (d.brakeLines?.direct?.includes(id)) return MAIN_MC;
  const own = d.brakeLines?.pedal?.[id];
  if (own) return own;
  return usualOut(d, id);
}
/** The node and output row a source is (for the wires drawn). */
export function sourceNode(src: BrakeSource): { node: string; row: string } {
  const p = parseSource(src);
  return 'mc' in p ? { node: p.mc, row: 'brake' } : { node: p.valve, row: `out${p.out}` };
}
/** The master cylinder's mode, and the first valve's (W5). */
export const mcMode = (d: Pick<BrakeState, 'brakeLines' | 'nodeModes'>): 'on' | 'off' => (mcOn(d, MAIN_MC) ? 'on' : 'off');
export const valveMode = (d: Pick<BrakeState, 'brakeLines' | 'nodeModes'>): 'on' | 'off' | 'bypass' => valveModeOf(d, MAIN_VALVE);
/** The master cylinder a source's pressure comes from (null: none there). */
export function sourceMc(d: Pick<BrakeState, 'brakeLines'>, src: BrakeSource): string | null {
  const p = parseSource(src);
  if ('mc' in p) return mcOf(d, p.mc)?.type === 'pedal' ? p.mc : null;
  const v = valveOf(d, p.valve);
  if (!v || p.out >= v.outputs) return null;
  return mcOf(d, v.from)?.type === 'pedal' ? v.from : null;
}
/** The pressure reaches a corner wired from this source (its master cylinder On; through a valve, it not Off). */
export function pressureReaches(d: Pick<BrakeState, 'brakeLines' | 'nodeModes'>, src: BrakeSource): boolean {
  const mc = sourceMc(d, src);
  if (!mc || !mcOn(d, mc)) return false;
  const p = parseSource(src);
  return 'mc' in p || valveModeOf(d, p.valve) !== 'off';
}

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

/** A source as it's kept: `valve` alone (W5) is the first valve's usual output for the corner. */
const normal = (d: Pick<BrakeState, 'brakeLines'>, id: CornerId, src: BrakeSource) => (src === MAIN_VALVE ? usualOut(d, id) : src);

/**
 * Wiring a corner's brake from a source (or none), and the other corner of its axle moved with it when it's wired from
 * elsewhere (an axle's two brakes share one circuit). `moved`: that corner.
 */
export function wireBrakeLines(d: BrakeState, id: CornerId, src0: BrakeSource | null): { lines: BrakeLines | undefined; moved?: CornerId } {
  const src = src0 && normal(d, id, src0);
  let lines: BrakeLines = { ...(d.brakeLines ?? {}) };
  const put = (c: CornerId, s: BrakeSource | null) => {
    const direct = new Set(lines.direct ?? []);
    const pedal = { ...(lines.pedal ?? {}) };
    direct.delete(c); delete pedal[c];
    if (s === MAIN_MC) direct.add(c);
    else if (s && s !== usualOut({ brakeLines: lines }, c)) pedal[c] = s;
    const { direct: _d, pedal: _p, ...rest } = lines;
    const list = CORNER_IDS.filter((x) => direct.has(x));
    lines = { ...rest, ...(list.length ? { direct: list } : {}), ...(Object.keys(pedal).length ? { pedal } : {}) };
  };
  put(id, src);
  const o = partner(id);
  let moved: CornerId | undefined;
  // (The partner on the same circuit: the same master cylinder straight, or the same valve output.)
  if (src && brakeWired(d, o) && normal(d, o, brakeSource(d, o)) !== normal(d, o, src)) { put(o, src); moved = o; }
  return { lines: Object.keys(lines).length ? lines : undefined, ...(moved ? { moved } : {}) };
}

// ── The axles, for the simulation ────────────────────────────────────────────────────────────────────────────

/** An axle's braked corners' source (both share it), or null: no brakes. */
function axleSource(d: BrakeState, front: boolean): BrakeSource | null {
  const id = CORNER_IDS.find((c) => isFront(c) === front && d.settings[c].brake !== 'none');
  return id ? brakeSource(d, id) : null;
}
/** An axle's circuit: through a valve (it On), from a master cylinder (or a valve bypassed), or no brakes. */
export function axleCircuit(d: BrakeState, front: boolean): 'valve' | 'mc' | null {
  const src = axleSource(d, front);
  if (!src) return null;
  const p = parseSource(src);
  return 'valve' in p && valveModeOf(d, p.valve) === 'on' ? 'valve' : 'mc';
}
/** No axle through a valve: the bias is the hydraulics' own (none set). */
export const hydraulicSplit = (d: BrakeState) => axleCircuit(d, true) !== 'valve' && axleCircuit(d, false) !== 'valve';
/** The master cylinder an axle's brakes are on (null: none braked). */
export const axleMc = (d: BrakeState, front: boolean): string | null => { const s = axleSource(d, front); return s ? sourceMc(d, s) : null; };
/** The axles on two master cylinders (on a balance bar), not one tandem. */
export function dualOf(d: BrakeState): boolean {
  const f = axleMc(d, true), r = axleMc(d, false);
  return !!f && !!r && f !== r;
}

/**
 * Each axle's pressure share through its valve output (1: its master cylinder's full pressure), from the axles'
 * braking force at full pressure (`natural`, N). A valve with two or four outputs: each wired output gets its share of
 * the braking those outputs make, the one that would get more trimmed (none raised). With one output: its share of the
 * pressure.
 */
export function valveGains(d: BrakeState, natural: { front: number; rear: number }, pressure?: { front: number; rear: number }): { front: number; rear: number } {
  const g = { front: 1, rear: 1 };
  // (W9: a Knee-and-slope valve: each output its own, at the pressure its axle's master cylinder makes, bar.)
  for (const axle of ['front', 'rear'] as const) {
    const src = axleSource(d, axle === 'front');
    const p = src ? parseSource(src) : null;
    if (!p || !('valve' in p) || valveModeOf(d, p.valve) !== 'on') continue;
    const v = valveOf(d, p.valve);
    const bar = pressure?.[axle] ?? 0;
    if (v?.kind === 'knee' && bar > 0) g[axle] = Math.max(0, Math.min(1, kneeOut(v, p.out, bar) / bar));
  }
  const on: { axle: 'front' | 'rear'; valve: ValveSpec; out: number }[] = [];
  for (const axle of ['front', 'rear'] as const) {
    const src = axleSource(d, axle === 'front');
    if (!src) continue;
    const p = parseSource(src);
    if (!('valve' in p) || valveModeOf(d, p.valve) !== 'on') continue;
    const v = valveOf(d, p.valve);
    if (v && v.kind !== 'knee') on.push({ axle, valve: v, out: p.out });
  }
  for (const v of new Set(on.map((x) => x.valve.id))) {
    const here = on.filter((x) => x.valve.id === v);
    const spec = here[0]!.valve;
    const shares = valveShares(d, spec);
    if (spec.outputs === 1) { for (const x of here) g[x.axle] = Math.max(0, Math.min(100, shares[0] ?? 50)) / 100; continue; }
    // The outputs wired: each its share (of theirs), over the braking it makes at full pressure.
    const outs = [...new Set(here.map((x) => x.out))];
    const sum = outs.reduce((a, k) => a + Math.max(0, shares[k] ?? 0), 0);
    if (!(sum > 0)) { for (const x of here) g[x.axle] = 0; continue; }
    const want = (k: number) => {
      const F = here.filter((x) => x.out === k).reduce((a, x) => a + natural[x.axle], 0);
      return F > 0 ? Math.max(0, shares[k] ?? 0) / sum / F : 0;
    };
    const top = Math.max(...outs.map(want));
    for (const x of here) g[x.axle] = top > 0 ? want(x.out) / top : 0;
  }
  return g;
}

/**
 * The front share of the braking (0–1) when every braked axle is on one valve's outputs (exact: their shares), else
 * null (from the hydraulics with the valves' pressure shares).
 */
export function valveBias(d: BrakeState): number | null {
  const f = axleSource(d, true), r = axleSource(d, false);
  if (!f || !r) {
    // (One axle braked: the bias doesn't share anything — all on it.)
    return f ? 1 : r ? 0 : null;
  }
  const pf = parseSource(f), pr = parseSource(r);
  if (!('valve' in pf) || !('valve' in pr) || pf.valve !== pr.valve || valveModeOf(d, pf.valve) !== 'on') return null;
  const v = valveOf(d, pf.valve)!;
  // (W9: a knee moves the bias with the pressure: from the hydraulics, through its curve.)
  if (v.kind === 'knee' || v.outputs === 1 || pf.out === pr.out) return null;
  const s = valveShares(d, v);
  const a = Math.max(0, s[pf.out] ?? 0), b = Math.max(0, s[pr.out] ?? 0);
  return a + b > 0 ? a / (a + b) : null;
}

// ── The levers: handbrakes and steering brakes ───────────────────────────────────────────────────────────────

/** The first handbrake's corners until it's wired: the rears with a brake. */
const handbrakeDefault = (d: BrakeState) => CORNER_IDS.filter((id) => !isFront(id) && !!brakeWired(d, id));
/** The corners wired to a Handbrake or Steering brake master cylinder (On or Off). */
export function leverCorners(d: BrakeState, mc: string): CornerId[] {
  const m = mcOf(d, mc);
  if (!m || m.type === 'pedal') return [];
  if (mc === MAIN_HANDBRAKE && m.type === 'handbrake') return d.brakeLines?.handbrake ?? handbrakeDefault(d);
  return m.corners ?? [];
}
/** The corners wired to the first handbrake (On or Off; W5). */
export const handbrakeWired = (d: BrakeState): CornerId[] => leverCorners(d, MAIN_HANDBRAKE);
/** The corners the handbrakes hold: every Handbrake master cylinder On's. */
export function handbrakeCorners(d: BrakeState): CornerId[] {
  const set = new Set<CornerId>();
  for (const m of mcsOf(d)) if (m.type === 'handbrake' && mcOn(d, m.id)) for (const c of leverCorners(d, m.id)) set.add(c);
  return CORNER_IDS.filter((c) => set.has(c));
}
/** W10: what the simulation is told of the steering brakes: each On with corners wired, with where it starts (0–1). */
export function steerBrakesFor(d: BrakeState): { corners: CornerId[]; from: number; pull?: string }[] | undefined {
  const list = mcsOf(d).filter((m) => m.type === 'steer' && mcOn(d, m.id)).map((m) => ({ corners: leverCorners(d, m.id), from: (m.from ?? STEER_BRAKE_FROM) / 100, ...(m.pull ? { pull: m.pull } : {}) })).filter((b) => b.corners.length);
  return list.length ? list : undefined;
}
/** W8: the corners a Steering brake master cylinder On brakes. */
export function steerBrakeCorners(d: BrakeState): CornerId[] {
  const set = new Set<CornerId>();
  for (const m of mcsOf(d)) if (m.type === 'steer' && mcOn(d, m.id)) for (const c of leverCorners(d, m.id)) set.add(c);
  return CORNER_IDS.filter((c) => set.has(c));
}
/**
 * What the simulation is told: the handbrakes' corners, when they can differ from its own default (the rears braking:
 * a handbrake wired, Off, added or changed, or a brake remembered while the pressure doesn't reach it).
 */
export const handbrakeFor = (d: BrakeState): CornerId[] | undefined =>
  (d.nodeModes?.handbrake === 'off' || d.brakeLines?.handbrake || d.brakeLines?.mcs?.length || d.nodeModes?.brakesWired ? handbrakeCorners(d) : undefined);

/** A Handbrake or Steering brake master cylinder wired to a corner, or taken off it. */
export function wireLever(d: BrakeState, id: CornerId, mc: string, on: boolean): BrakeLines {
  const now = new Set(leverCorners(d, mc));
  if (on) now.add(id); else now.delete(id);
  const list = CORNER_IDS.filter((c) => now.has(c));
  const lines = { ...(d.brakeLines ?? {}) };
  if (mc === MAIN_HANDBRAKE && mcOf(d, mc)?.type === 'handbrake') return { ...lines, handbrake: list };
  return { ...lines, mcs: putMc(lines, { ...mcOf(d, mc)!, corners: list }) };
}
/** The first handbrake wired to a corner, or taken off it (W5). */
export const wireHandbrake = (d: BrakeState, id: CornerId, on: boolean) => wireLever(d, id, MAIN_HANDBRAKE, on);

/** W9: whether any braked axle is on a Knee-and-slope valve that's On (its bias moves with the pressure). */
export function kneeOnAxle(d: BrakeState): boolean {
  return [true, false].some((front) => {
    const src = axleSource(d, front);
    const p = src ? parseSource(src) : null;
    return !!p && 'valve' in p && valveModeOf(d, p.valve) === 'on' && valveOf(d, p.valve)?.kind === 'knee';
  });
}

// ── W9: the ABS modules ──────────────────────────────────────────────────────────────────────────────────────

/** Every ABS module: the first (its mode the node modes'), then those added. */
export function absModulesOf(d: Pick<BrakeState, 'brakeLines' | 'nodeModes'>): AbsSpec[] {
  return [{ id: MAIN_ABS, ...(d.nodeModes?.abs === 'off' ? { off: true } : {}) }, ...(d.brakeLines?.abs ?? []).filter((a) => a.id !== MAIN_ABS)];
}
/** The corners wired to an ABS module (On or Off). */
export function absWiredTo(d: BrakeState, id: string): CornerId[] {
  if (id === MAIN_ABS) return CORNER_IDS.filter((c) => d.settings[c].abs !== false);
  return d.brakeLines?.abs?.find((a) => a.id === id)?.corners ?? [];
}
/** The corners with ABS: wired to an ABS module that's On. */
export function absCorners(d: BrakeState): CornerId[] {
  const set = new Set<CornerId>();
  for (const m of absModulesOf(d)) if (!m.off) for (const c of absWiredTo(d, m.id)) set.add(c);
  return CORNER_IDS.filter((c) => set.has(c));
}
/** A corner has ABS (what the simulation is told). */
export const absFor = (d: BrakeState, id: CornerId) => absCorners(d).includes(id);
/** An ABS module added: its spec kept (replacing the one with its id). */
export function putAbs(lines: BrakeLines, a: AbsSpec): AbsSpec[] {
  const own = lines.abs ?? [];
  return own.some((x) => x.id === a.id) ? own.map((x) => (x.id === a.id ? a : x)) : [...own, a];
}

/** A master cylinder's spec kept (replacing the one with its id). */
export function putMc(lines: BrakeLines, m: McSpec): McSpec[] {
  const own = lines.mcs ?? [];
  return own.some((x) => x.id === m.id) ? own.map((x) => (x.id === m.id ? m : x)) : [...own, m];
}
/** A valve's spec kept (replacing the one with its id). */
export function putValve(lines: BrakeLines, v: ValveSpec): ValveSpec[] {
  const own = lines.valves ?? [];
  return own.some((x) => x.id === v.id) ? own.map((x) => (x.id === v.id ? v : x)) : [...own, v];
}
/** The next free id for a part added (`mc-2`, `valve-2`…). */
export function newBrakeId(lines: BrakeLines | undefined, kind: 'mc' | 'valve' | 'abs'): string {
  const taken = new Set([...(lines?.mcs ?? []).map((m) => m.id), ...(lines?.valves ?? []).map((v) => v.id), ...(lines?.abs ?? []).map((a) => a.id)]);
  let n = 2;
  while (taken.has(`${kind}-${n}`)) n++;
  return `${kind}-${n}`;
}

/**
 * The corners wired from a source no longer there (a part taken out, a valve's output gone, a master cylinder no
 * longer a Pedal one): taken off it, so they don't brake. The valves wired from such a master cylinder go to the first.
 */
export function dropDangling(d: BrakeState, lines: BrakeLines | undefined): { lines: BrakeLines | undefined; unwired: CornerId[] } {
  let next: BrakeLines = { ...(lines ?? {}) };
  const st = { ...d, brakeLines: next };
  next = { ...next, ...(next.valves ? { valves: next.valves.map((v) => (mcOf(st, v.from)?.type === 'pedal' ? v : { ...v, from: MAIN_MC })) } : {}) };
  const unwired: CornerId[] = [];
  for (const c of CORNER_IDS) {
    if (!brakeWired(d, c)) continue;
    if (sourceMc({ brakeLines: next }, brakeSource({ brakeLines: next }, c))) continue;
    unwired.push(c);
    const { pedal, direct } = next;
    const p = { ...(pedal ?? {}) }; delete p[c];
    const dl = (direct ?? []).filter((x) => x !== c);
    const { pedal: _p, direct: _d, ...rest } = next;
    next = { ...rest, ...(dl.length ? { direct: dl } : {}), ...(Object.keys(p).length ? { pedal: p } : {}) };
  }
  return { lines: Object.keys(next).length ? next : undefined, unwired };
}
