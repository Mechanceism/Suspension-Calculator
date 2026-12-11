/**
 * F29 (round 5): a design's setup character — the values the Compare page sets against the typical ranges per
 * kind of driving (src/core/vehicle/character.ts). Per axle (the front's and the rear's designs, as the left
 * corners use them) and for the car. Pure: works on the current design or a snapshot's.
 */
import { create } from 'zustand';
import { DoubleWishbone } from '../core/suspension/doubleWishbone';
import { solveEquilibrium, rideMetrics, type SpringSpec } from '../core/suspension/spring';
import { tireRate } from '../core/tire/model';
import { sampleCorner, goalValue } from '../core/optimize/corner';
import { evaluateVehicle, vehicleGoalValue, designRideHeight } from '../core/optimize/vehicle';
import { DEFAULT_REFERENCES, STYLES, ROW_KEYS, type References, type RowKey, type Range } from '../core/vehicle/character';
import { toGeometry, toForceModel, toProfile, sprungLoad, vehicleStaticLoads, mergedCorners, type AppState, type DesignState } from './store';
import { buildVehicleProblem } from './optimizer';

const G = 9.80665;

/** One axle's corner (the left one): its kinematic values and its ride frequency. */
function axleValues(s: DesignState, id: 'FL' | 'RL', steered: boolean): Partial<Record<string, number | null>> {
  const corners = mergedCorners(s as AppState);
  const d = corners[id];
  const out: Partial<Record<string, number | null>> = {
    staticCamber: d.geom.scalars.staticCamber.value,
    staticToe: d.geom.scalars.staticToe.value,
  };
  let corner: DoubleWishbone;
  try { corner = new DoubleWishbone(toGeometry(d.geom)); } catch { return out; }
  const kinds = ['camberGain', 'rollCenter', ...(steered ? ['caster', 'kpi'] as const : [])] as const;
  const sm = sampleCorner(corner.geometry, { droop: -Math.abs(s.droop), bump: Math.abs(s.bump), samples: 5, goals: kinds.map((k) => ({ kind: k, target: 0, weight: 1 })) });
  for (const k of kinds) out[k] = sm ? goalValue(k, sm) : null;
  // Ride frequency at the static load: the wheel rate at the spring's equilibrium, in series with the tire.
  try {
    const load = s.cornerLoadMode === 'vehicle' ? vehicleStaticLoads(s.vehicle, corners, s.links)[id] : d.spring.cornerLoad.value;
    const spring = { ...d.spring, cornerLoad: { text: String(load), value: load } };
    const ws = sprungLoad(spring, 1);
    const spec: SpringSpec = {
      rate: d.spring.springRate.value, freeLength: d.spring.freeLength.value,
      ...(d.bumpStop ? { bumpStopLength: d.damper.bumpStopLength.value, bumpStopRate: d.damper.bumpStopRate.value } : {}),
    };
    if (corner.geometry.damper && ws > 0 && spec.rate > 0) {
      const eq = solveEquilibrium(corner, spec, ws, [-Math.abs(s.droop), Math.abs(s.bump)]);
      const model = toForceModel(d.tireModel, d.tire, d.volumeChange);
      const kt = model ? tireRate(model, toProfile(d.geom), eq.load.state.spinAxis.y, Math.max(load, 1)) : Infinity;
      const f = rideMetrics(eq.wheelRate, kt, ws / G).frequency;
      out.rideFrequency = Number.isFinite(f) ? f : null;
    }
  } catch { /* no spring model */ }
  return out;
}

/** The design's values, by row (`front.caster`, `car.antiSquat` …); null where they can't be worked out. */
export function characterValues(s: DesignState): Partial<Record<RowKey, number | null>> {
  const v: Partial<Record<RowKey, number | null>> = {};
  const front = axleValues(s, 'FL', !!s.settings.FL.steered);
  const rear = axleValues(s, 'RL', !!s.settings.RL.steered);
  for (const [w, vals] of [['front', front], ['rear', rear]] as const) for (const [k, x] of Object.entries(vals)) v[`${w}.${k}` as RowKey] = x ?? null;
  try {
    const p = buildVehicleProblem(s as AppState).problem;
    const ride = s.rideHeight.on ? null : designRideHeight(p);
    v['front.rideHeight'] = s.rideHeight.on ? s.rideHeight.front.value : ride!.front;
    v['rear.rideHeight'] = s.rideHeight.on ? s.rideHeight.rear.value : ride!.rear;
    const geometries = Object.fromEntries(Object.entries(p.designs).map(([r, x]) => [r, x!.geometry]));
    const e = evaluateVehicle(p, geometries);
    if (e) {
      v['car.antiDive'] = vehicleGoalValue('antiDive', p, e);
      v['car.antiSquat'] = vehicleGoalValue('antiSquat', p, e);
      v['car.rollShare'] = vehicleGoalValue('rollStiffness', p, e);
    }
  } catch { /* the car can't be assembled */ }
  return v;
}

// The reference ranges: the defaults, with the user's edits kept in this browser (a guide, not part of a design).
// Round 6 (H4): only the edited ranges are kept (key v2) — round 5 kept the whole table once one was edited, which
// froze every default; carried over, a range equal to round 5's default is dropped (the new default applies).
const KEY = 'susp.characterRefs.v2';
const KEY_R5 = 'susp.characterRefs';
type Edits = Partial<Record<string, Partial<Record<string, Range>>>>;
const same = (a?: Range, b?: Range) => !!a && !!b && a[0] === b[0] && a[1] === b[1];
/** Round 5's defaults (only to tell its saved defaults from edits). */
const R5: Record<string, Partial<Record<string, Range>>> = {
  track: { 'front.staticCamber': [-3.5, -1.5], 'rear.staticCamber': [-2.5, -1], 'front.staticToe': [-0.15, 0], 'rear.staticToe': [0, 0.15], 'front.caster': [5, 9], 'front.kpi': [3, 10], 'front.camberGain': [-6, -2.5], 'rear.camberGain': [-5, -2], 'front.rollCenter': [0, 70], 'rear.rollCenter': [10, 90], 'front.rideHeight': [30, 110], 'rear.rideHeight': [30, 120], 'front.rideFrequency': [2, 3.5], 'rear.rideFrequency': [2, 3.6], 'car.rollShare': [45, 58], 'car.antiDive': [0, 30], 'car.antiSquat': [10, 50] },
  road: { 'front.staticCamber': [-1, 0.2], 'rear.staticCamber': [-1.5, 0], 'front.staticToe': [0, 0.15], 'rear.staticToe': [0.05, 0.25], 'front.caster': [3, 7.5], 'front.kpi': [8, 15], 'front.camberGain': [-3, -0.5], 'rear.camberGain': [-3, -0.5], 'front.rollCenter': [20, 110], 'rear.rollCenter': [50, 160], 'front.rideHeight': [110, 170], 'rear.rideHeight': [110, 180], 'front.rideFrequency': [1, 1.5], 'rear.rideFrequency': [1.1, 1.7], 'car.rollShare': [55, 72], 'car.antiDive': [10, 40], 'car.antiSquat': [15, 60] },
  drift: { 'front.staticCamber': [-5, -2], 'rear.staticCamber': [-1.5, 0], 'front.caster': [6.5, 12], 'rear.rideFrequency': [1.4, 2.8] },
};
/** The edits stored: from v2, else round 5's whole table less what was its default. */
const loadEdits = (): Edits => {
  try {
    const v2 = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Edits | null;
    if (v2) return v2;
    const r5 = JSON.parse(localStorage.getItem(KEY_R5) ?? 'null') as Edits | null;
    if (!r5) return {};
    const out: Edits = {};
    for (const [st, rows] of Object.entries(r5)) for (const [k, r] of Object.entries(rows ?? {})) {
      const def5 = R5[st]?.[k] ?? DEFAULT_REFERENCES[st as (typeof STYLES)[number]]?.[k as RowKey];
      if (r && !same(r, def5)) (out[st] ??= {})[k] = r;
    }
    return out;
  } catch { return {}; }
};
/** The defaults with the edits over them. */
export function withEdits(edits: Edits): References {
  return Object.fromEntries(STYLES.map((st) => [st, Object.fromEntries(ROW_KEYS.map((k) => [k, edits[st]?.[k] ?? DEFAULT_REFERENCES[st][k]]).filter(([, r]) => r))])) as References;
}
/** Only what differs from the defaults. */
const editsOf = (refs: References): Edits => {
  const out: Edits = {};
  for (const st of STYLES) for (const k of ROW_KEYS) { const r = refs[st][k]; if (r && !same(r, DEFAULT_REFERENCES[st][k])) (out[st] ??= {})[k] = r; }
  return out;
};
export const useCharacterRefs = create<{ refs: References }>(() => ({ refs: withEdits(loadEdits()) }));
export function setReference(style: (typeof STYLES)[number], row: RowKey, range: Range | null) {
  const refs = { ...useCharacterRefs.getState().refs, [style]: { ...useCharacterRefs.getState().refs[style], [row]: range ?? DEFAULT_REFERENCES[style][row] } } as References;
  useCharacterRefs.setState({ refs });
  try { localStorage.setItem(KEY, JSON.stringify(editsOf(refs))); localStorage.removeItem(KEY_R5); } catch { /* private window */ }
}
/** (Tests: read the stored edits again.) */
export const reloadReferences = () => useCharacterRefs.setState({ refs: withEdits(loadEdits()) });
export function resetReferences() {
  useCharacterRefs.setState({ refs: DEFAULT_REFERENCES });
  try { localStorage.removeItem(KEY); localStorage.removeItem(KEY_R5); } catch { /* private window */ }
}
