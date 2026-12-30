/**
 * Round 38, step 5: the Switches that work by themselves while driving, for the engine (`sim/src/switches.rs`). Each of
 * a Switch's inputs is worked out as the car would be with it passed on — the same wires the user would draw, on a copy
 * of the design — and the engine is given only what can change in a run: the steering, the brakes' split, the aero.
 *
 * Pure: the design itself isn't touched.
 */
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import type { AutoSwitchSpec, AutoSwitchSet } from '../core/optimize/vehicle';
import { absFor, absLowFor, brakeWired, dualOf, putAbsInput, putValve, settleBrakes, valveOf, wireBrakeLines, compactLines, type BrakeLines } from './brakeLines';
import { aeroOf, brakeBiasCurveOf, brakeBiasOf, brakesOf, steeringOf } from './optimizer';
import { MAIN_ASSIST, MAIN_RACK, tidySteerNodes, wireSteerTo } from './steerNodes';
import type { AppState } from './store';
import { autoSignals, feeds, inputName, socket, switchKind, type SwitchSpec } from './nodes/switches';
import { plainGraph, wireFor, type NodeGraph } from './nodes/graph';

const KINDS = { steer: 'steer', brake: 'brake', air: 'air' } as const;

/** The design with its brake lines changed: each corner's brake, and one or two master cylinders, as they'd follow. */
function withLines(s: AppState, lines: BrakeLines | undefined, settings = s.settings): AppState {
  const settled = settleBrakes(settings, s.nodeModes, lines);
  const { brakesWired: _w, ...modes } = s.nodeModes ?? {};
  const nodeModes = { ...modes, ...(settled.brakesWired ? { brakesWired: settled.brakesWired } : {}) };
  return { ...s, settings: settled.settings, nodeModes, brakeLines: lines, brakes: { ...s.brakes, dualMc: dualOf({ settings: settled.settings, nodeModes, brakeLines: lines }) } };
}

/** A copy of the design with a Switch's input passed on (null: the car can't have it, or it can't change in a run). */
export function withInput(s: AppState, g: NodeGraph, sw: SwitchSpec, input: number): AppState | null {
  const src = sw.inputs[input];
  if (!src) return null;
  let d = s;
  const on = feeds(g, sw);
  if (/^aero(-\d+)?:air$/.test(src)) {
    const among = new Set(sw.inputs.filter((x): x is string => !!x).map((x) => socket(x).node));
    const node = socket(src).node;
    const is = (id: string, now: boolean) => (among.has(id) ? id === node : now);
    return { ...d, aero: { ...d.aero, on: is('aero', d.aero.on) }, ...(d.aeroParts ? { aeroParts: d.aeroParts.map((x) => ({ ...x, on: is(x.id, x.on) })) } : {}) };
  }
  for (const t of on) {
    const w = wireFor(socket(src), socket(t), undefined, 'car');
    if ('refused' in w) return null;
    if (w.op === 'steer') {
      const r = wireSteerTo(d, w.corner, w.node ?? (w.via === 'assist' ? MAIN_ASSIST : MAIN_RACK));
      d = { ...d, settings: { ...d.settings, [w.corner]: { ...d.settings[w.corner], steered: r.steered, powerSteering: r.powerSteering } }, steerNodes: r.steerNodes };
    } else if (w.op === 'assistFrom') {
      const sn = d.steerNodes ?? {};
      d = { ...d, steerNodes: tidySteerNodes(w.assist === MAIN_ASSIST ? { ...sn, mainFrom: w.rack } : { ...sn, assists: (sn.assists ?? []).map((a) => (a.id === w.assist ? { ...a, from: w.rack } : a)) }) };
    } else if (w.op === 'brake') {
      d = withLines(d, wireBrakeLines(d, w.corner, w.from).lines, { ...d.settings, [w.corner]: { ...d.settings[w.corner], brake: brakeWired(d, w.corner) ?? 'outboard' } });
    } else if (w.op === 'valveFrom') {
      const v = valveOf(d, w.valve);
      if (!v) return null;
      d = withLines(d, { ...(d.brakeLines ?? {}), valves: putValve(d.brakeLines ?? {}, { ...v, from: w.from }) });
    } else if (w.op === 'absIn') d = withLines(d, compactLines(putAbsInput(d, { ...(d.brakeLines ?? {}) }, w.abs, w.ch, w.from)));
    else return null;
  }
  return d;
}

/** The engine's switches, and the signals they go by with the design's own (undefined: none works by itself). */
export function autoSwitchesOf(s: AppState): { switches: AutoSwitchSpec[]; signals: ReturnType<typeof autoSignals>['nodes'] } | undefined {
  const r = autoOf(s);
  return r && { switches: r.switches, signals: r.signals };
}
/** Each one's inputs in words, in the runs' order (`PlaybackFrame.switches`). */
export function autoSwitchNames(s: AppState): string[][] {
  const r = autoOf(s);
  return r ? r.of.map((sw) => sw.inputs.map((x, i) => (x ? inputName(s, 'car', r.g, x) : `input ${i + 1}`))) : [];
}
function autoOf(s: AppState) {
  if (!s.switches?.some((x) => x.auto && x.level === 'car')) return undefined;
  const g = plainGraph(s, 'car');
  const { nodes, of } = autoSignals(s);
  const switches: AutoSwitchSpec[] = [], used: SwitchSpec[] = [];
  for (const sw of s.switches) {
    const kind = switchKind(g, sw);
    if (!sw.auto || sw.level !== 'car' || !sw.inputs[sw.pick] || !kind || !(kind in KINDS) || !feeds(g, sw).length) continue;
    const aeroNow = kind === 'air' ? aeroOf(s) : undefined;
    const own: AutoSwitchSet = aeroNow ? { aero: aeroNow } : {};
    const sets = sw.inputs.map((_, i): AutoSwitchSet => {
      if (i === sw.pick) return own;
      const d = withInput(s, g, sw, i);
      if (!d) return own;
      if (kind === 'steer') return { steering: steeringOf(d) };
      if (kind === 'air') { const aero = aeroOf(d); return aero ? { aero } : {}; }
      const curve = brakeBiasCurveOf(d);
      const each = (f: (id: CornerId) => boolean) => Object.fromEntries(CORNER_IDS.map((id) => [id, f(id)])) as Record<CornerId, boolean>;
      return { brake: { bias: brakeBiasOf(d, brakesOf(d)), ...(curve ? { curve } : {}), abs: each((id) => absFor(d, id)), absLow: each((id) => absLowFor(d, id)) } };
    });
    // (An input nothing is wired to, or that can't change in a run: the car stays as it's described there.)
    if (sets.every((x) => x === own)) continue;
    const at = sw.auto.at.slice(0, sw.inputs.length - 1);
    used.push(sw);
    switches.push({ kind: KINDS[kind as keyof typeof KINDS], ...(of[sw.id] ? { signal: of[sw.id] } : {}), at, blend: sw.auto.blend, pick: sw.pick, sets });
  }
  return switches.length ? { switches, signals: nodes, of: used, g } : undefined;
}
