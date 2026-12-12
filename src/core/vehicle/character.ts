/**
 * F29 (round 5): the setup's character — each axle's characteristics and adjustments set against the ranges that
 * are typical for each kind of driving, and how well the car as a whole matches each. A car optimized on rally and
 * autocross tests should land between those two.
 *
 * The reference ranges are typical published / workshop values, rounded and wide (a car of one kind can sit outside
 * one of its ranges and still be a good car of that kind); they are only a guide, and editable in the app. The
 * optimizer doesn't aim for them (its Limits are generic bounds; its goals, the tests).
 */

/**
 * Round 6 (H4): "Autocross / track" split in two — a road-based car at an autocross (street / R-compound tires, no
 * real aero) and a circuit / formula car (Formula Student included): their ride frequencies, KPI, caster and roll
 * centers differ (OptimumG; Gillespie; Formula Student design guides). `track` keeps its key (edited ranges kept).
 */
export type Style = 'autocross' | 'track' | 'road' | 'offroad' | 'drift' | 'drag' | 'towing';
export const STYLES: Style[] = ['autocross', 'track', 'road', 'offroad', 'drift', 'drag', 'towing'];
export const STYLE_LABEL: Record<Style, string> = {
  autocross: 'Autocross (road-based car)', track: 'Circuit / formula', road: 'Road car', offroad: 'Rally / off-road', drift: 'Drift', drag: 'Drag', towing: 'Towing / utility',
};

/** A characteristic: per axle (front / rear) or for the car. */
export type CharKey =
  | 'staticCamber' | 'staticToe' | 'caster' | 'kpi' | 'camberGain' | 'rollCenter' | 'rideHeight' | 'rideFrequency'
  | 'rollShare' | 'antiDive' | 'antiSquat';
export type Where = 'front' | 'rear' | 'car';
export interface CharMeta { label: string; unit: string; digits: number; where: Where[]; hint: string }
export const CHAR_META: Record<CharKey, CharMeta> = {
  staticCamber: { label: 'Static camber', unit: '°', digits: 2, where: ['front', 'rear'], hint: 'At ride height (− = top in).' },
  staticToe: { label: 'Static toe', unit: '°', digits: 2, where: ['front', 'rear'], hint: 'Per wheel (+ = toe-in).' },
  caster: { label: 'Caster', unit: '°', digits: 1, where: ['front'], hint: 'Steered axle.' },
  kpi: { label: 'KPI', unit: '°', digits: 1, where: ['front'], hint: 'Kingpin inclination, steered axle.' },
  camberGain: { label: 'Camber gain', unit: '°/100 mm', digits: 2, where: ['front', 'rear'], hint: 'Camber change per 100 mm of bump (− = top in).' },
  rollCenter: { label: 'Roll center height', unit: 'mm', digits: 0, where: ['front', 'rear'], hint: 'Static, above the ground.' },
  rideHeight: { label: 'Ride height', unit: 'mm', digits: 0, where: ['front', 'rear'], hint: 'Ground clearance under the body at rest (the axle\'s static ride height).' },
  rideFrequency: { label: 'Ride frequency', unit: 'Hz', digits: 2, where: ['front', 'rear'], hint: 'The axle\'s natural heave frequency: √(wheel rate with the tire ÷ sprung mass on the wheel) / 2π. Soft road cars ≈ 1–1.5 Hz, race cars 2–4 Hz.' },
  rollShare: { label: 'Front roll stiffness share', unit: '%', digits: 0, where: ['car'], hint: 'Above ~50 % the car tends to understeer.' },
  antiDive: { label: 'Anti-dive', unit: '%', digits: 0, where: ['car'], hint: 'Front, braking.' },
  antiSquat: { label: 'Anti-squat', unit: '%', digits: 0, where: ['car'], hint: 'Rear, accelerating.' },
};
export const CHAR_KEYS = Object.keys(CHAR_META) as CharKey[];

/** A row: a characteristic at one place (`front.caster`, `car.antiSquat`). */
export type RowKey = `${Where}.${CharKey}`;
export const ROW_KEYS: RowKey[] = CHAR_KEYS.flatMap((k) => CHAR_META[k].where.map((w) => `${w}.${k}` as RowKey));
export type Range = [number, number];
export type References = Record<Style, Partial<Record<RowKey, Range>>>;

/**
 * Typical ranges, rounded and wide (round 6, H4: re-based on published values where they exist — see
 * REFERENCE_SOURCES and docs/CHARACTER_SOURCES.md; the rest stay judgment, marked so). Editable in the app.
 */
export const DEFAULT_REFERENCES: References = {
  autocross: {
    'front.staticCamber': [-3.5, -1], 'rear.staticCamber': [-2.5, -0.5], 'front.staticToe': [-0.15, 0.05], 'rear.staticToe': [0, 0.15],
    'front.caster': [4, 8], 'front.kpi': [8, 15], 'front.camberGain': [-4, -1], 'rear.camberGain': [-3.5, -1],
    'front.rollCenter': [0, 90], 'rear.rollCenter': [20, 120], 'front.rideHeight': [80, 140], 'rear.rideHeight': [80, 150],
    'front.rideFrequency': [1.5, 2.2], 'rear.rideFrequency': [1.5, 2.4], 'car.rollShare': [48, 62], 'car.antiDive': [5, 40], 'car.antiSquat': [10, 60],
  },
  track: {
    'front.staticCamber': [-3, -0.5], 'rear.staticCamber': [-2.5, -0.5], 'front.staticToe': [-0.15, 0.05], 'rear.staticToe': [0, 0.15],
    'front.caster': [3, 8], 'front.kpi': [0, 8], 'front.camberGain': [-6, -2], 'rear.camberGain': [-5, -1.5],
    'front.rollCenter': [0, 50], 'rear.rollCenter': [0, 80], 'front.rideHeight': [25, 110], 'rear.rideHeight': [25, 120],
    'front.rideFrequency': [2, 4], 'rear.rideFrequency': [2, 4], 'car.rollShare': [45, 60], 'car.antiDive': [0, 30], 'car.antiSquat': [0, 40],
  },
  road: {
    'front.staticCamber': [-1, 0.2], 'rear.staticCamber': [-1.5, 0], 'front.staticToe': [0, 0.15], 'rear.staticToe': [0.05, 0.25],
    'front.caster': [3, 7], 'front.kpi': [10, 15], 'front.camberGain': [-3, -0.5], 'rear.camberGain': [-3, -0.5],
    'front.rollCenter': [30, 100], 'rear.rollCenter': [60, 130], 'front.rideHeight': [110, 170], 'rear.rideHeight': [110, 180],
    'front.rideFrequency': [0.9, 1.5], 'rear.rideFrequency': [1, 1.7], 'car.rollShare': [55, 72], 'car.antiDive': [5, 40], 'car.antiSquat': [15, 75],
  },
  offroad: {
    'front.staticCamber': [-1.5, 0.5], 'rear.staticCamber': [-1, 0.5], 'front.staticToe': [-0.1, 0.15], 'rear.staticToe': [0, 0.2],
    'front.caster': [4, 9], 'front.kpi': [6, 14], 'front.camberGain': [-3, 0], 'rear.camberGain': [-2.5, 0],
    'front.rollCenter': [60, 300], 'rear.rollCenter': [80, 400], 'front.rideHeight': [150, 380], 'rear.rideHeight': [150, 400],
    'front.rideFrequency': [0.8, 1.6], 'rear.rideFrequency': [0.9, 1.7], 'car.rollShare': [48, 62], 'car.antiDive': [5, 40], 'car.antiSquat': [20, 70],
  },
  drift: {
    'front.staticCamber': [-5.5, -2.5], 'rear.staticCamber': [-1.5, 0.5], 'front.staticToe': [-0.3, 0], 'rear.staticToe': [-0.05, 0.15],
    'front.caster': [6, 12], 'front.kpi': [4, 12], 'front.camberGain': [-5, -1.5], 'rear.camberGain': [-3, -0.5],
    'front.rollCenter': [0, 80], 'rear.rollCenter': [20, 120], 'front.rideHeight': [70, 130], 'rear.rideHeight': [70, 140],
    'front.rideFrequency': [1.6, 3], 'rear.rideFrequency': [1.4, 3], 'car.rollShare': [38, 52], 'car.antiDive': [0, 30], 'car.antiSquat': [20, 70],
  },
  drag: {
    'front.staticCamber': [-0.5, 0.5], 'rear.staticCamber': [-0.25, 0.25], 'front.staticToe': [0, 0.1], 'rear.staticToe': [-0.05, 0.05],
    'front.caster': [4, 10], 'front.kpi': [6, 14], 'front.camberGain': [-2, 0], 'rear.camberGain': [-1, 0],
    'front.rollCenter': [40, 160], 'rear.rollCenter': [60, 250], 'front.rideHeight': [90, 160], 'rear.rideHeight': [90, 160],
    'front.rideFrequency': [1, 1.8], 'rear.rideFrequency': [1, 1.8], 'car.rollShare': [40, 65], 'car.antiDive': [0, 30], 'car.antiSquat': [80, 140],
  },
  towing: {
    'front.staticCamber': [-0.75, 0.5], 'rear.staticCamber': [-0.5, 0.5], 'front.staticToe': [0, 0.15], 'rear.staticToe': [0, 0.15],
    'front.caster': [3.5, 7], 'front.kpi': [8, 15], 'front.camberGain': [-2.5, 0], 'rear.camberGain': [-1.5, 0],
    'front.rollCenter': [40, 160], 'rear.rollCenter': [80, 350], 'front.rideHeight': [150, 260], 'rear.rideHeight': [150, 280],
    'front.rideFrequency': [1.1, 1.6], 'rear.rideFrequency': [1.3, 2], 'car.rollShare': [55, 70], 'car.antiDive': [10, 40], 'car.antiSquat': [20, 70],
  },
};

/**
 * Round 6 (H4): where each characteristic's ranges come from — a published source, a secondary one, or judgment.
 * (The full list with links: docs/CHARACTER_SOURCES.md.)
 */
export const REFERENCE_SOURCES: Record<CharKey, string> = {
  rideFrequency: 'Sourced: OptimumG, Springs & Dampers tech tip 1 — passenger cars 0.5–1.5 Hz, sedan race cars and moderate-downforce formula cars 1.5–2.0 Hz, high-downforce race cars 3.0–5.0+ Hz; the rear commonly 10–20 % above the front for a flat ride (race cars sometimes the front higher). Formula Student reports use ≈ 2.5 Hz. Off-road, drift, drag, towing: judgment.',
  kpi: 'Sourced: Gillespie, Fundamentals of Vehicle Dynamics (via a course lecture) — passenger cars 10–15°, trucks 0–5°. Formula Student design guides: 0–8°. Others: judgment (road-based cars keep their road car\'s KPI).',
  caster: 'Secondary: street cars about 3–6° (2–8° in some guides); Formula Student guides 3–7°; drift guides 5–12° ("as much as fits", ≈ 7° on most cars). Others: judgment.',
  rollCenter: 'Sourced: Reimpell, The Automotive Chassis (as quoted) — independent suspensions 30–100 mm front, 60–130 mm rear. Formula Student guides: 0–50 mm front, kept low. Others: judgment.',
  staticCamber: 'Secondary: Formula Student guides — adjustable 0 to −4°, ≈ −1.5° front; drift guides −3 to −5° front (−4 to −7° with little gain on lock), rear about 0. Autocross: club practice, varies a lot by car and tire. Road: factory specs. Others: judgment.',
  staticToe: 'Judgment from setup guides: little or no front toe (some toe-out for turn-in), slight rear toe-in for stability; drift: front toe-out common.',
  camberGain: 'Judgment (Formula Student targets are given per degree of roll, ≈ 0.6–0.8° per degree, not per 100 mm of travel).',
  rideHeight: 'Judgment: the kind of car (Formula Student / formula cars 25–60 mm; lowered road cars 80–140 mm; road cars 110–180 mm; off-road far more).',
  rollShare: 'Secondary rule of thumb (Milliken; OptimumG\'s "magic number"): the front share of lateral load transfer about 5 points above the static front weight share. These ranges assume about 45–55 % front weight; road cars more front for safe understeer. Judgment otherwise.',
  antiDive: 'Secondary, and sources disagree: passenger cars 20–40 % in one guide, 5–15 % in another; race cars 0–30 %. Judgment.',
  antiSquat: 'Secondary, sources disagree: passenger cars 50–75 % (one calculator), fast cars 40–70 %; drag cars 100 % and more (to 130 %+). Judgment.',
};

/**
 * Round 11 (M1): the default ranges that rest on a source (published, a textbook as quoted, or setup guides /
 * design reports — docs/CHARACTER_SOURCES.md, "Used for"); every other default range is an estimate (judgment),
 * shown with ≈ in the app. A ballpark is kept rather than no reference at all (user).
 */
export const SOURCED: Record<Style, RowKey[]> = {
  autocross: ['front.rideFrequency', 'rear.rideFrequency', 'car.rollShare'],
  track: ['front.rideFrequency', 'rear.rideFrequency', 'front.kpi', 'front.caster', 'front.rollCenter', 'front.staticCamber', 'car.rollShare'],
  road: ['front.rideFrequency', 'rear.rideFrequency', 'front.kpi', 'front.caster', 'front.rollCenter', 'rear.rollCenter', 'car.antiDive', 'car.antiSquat'],
  offroad: [],
  drift: ['front.staticCamber', 'rear.staticCamber', 'front.caster'],
  drag: ['car.antiSquat'],
  towing: [],
};

/**
 * A kind's range for a row is an estimate: no source behind its default, and not edited (a range the user set is
 * theirs, not ours). `range`: the range in use (the defaults with the user's edits); left out = the default.
 */
export function isEstimate(style: Style, row: RowKey, range?: Range | null): boolean {
  if (SOURCED[style].includes(row)) return false;
  const d = DEFAULT_REFERENCES[style][row];
  if (!d) return false;
  return !range || (range[0] === d[0] && range[1] === d[1]);
}

/** How far a value is outside a range, in range-widths: 0 inside, 1 a whole width outside. */
export function outside(v: number, [lo, hi]: Range): number {
  const a = Math.min(lo, hi), b = Math.max(lo, hi);
  const span = Math.max(b - a, 1e-9);
  return v < a ? (a - v) / span : v > b ? (v - b) / span : 0;
}
/**
 * A row's match: 100 % at the middle of the range, 50 % at its ends, 0 a whole range-width from the middle.
 * (Scored from the middle, not just inside / outside: the kinds' ranges overlap — a track car sits inside most
 * of the drift ranges too — so 100 % anywhere inside couldn't tell them apart.)
 */
export function rowMatch(v: number, [lo, hi]: Range): number {
  const a = Math.min(lo, hi), b = Math.max(lo, hi);
  return Math.max(0, 1 - Math.abs(v - (a + b) / 2) / Math.max(b - a, 1e-9));
}

export interface StyleMatch { style: Style; front: number | null; rear: number | null; car: number | null; overall: number | null; rows: number }

/**
 * Per style: the mean match of the front rows, the rear rows, the car rows, and overall (all rows); null where
 * there is nothing to compare. Values missing (not steered, no model) leave their rows out.
 */
export function styleMatches(values: Partial<Record<RowKey, number | null>>, refs: References = DEFAULT_REFERENCES): StyleMatch[] {
  return STYLES.map((style) => {
    const parts: Record<Where, number[]> = { front: [], rear: [], car: [] };
    for (const k of ROW_KEYS) {
      const v = values[k], r = refs[style][k];
      if (v === null || v === undefined || !Number.isFinite(v) || !r) continue;
      parts[k.split('.')[0] as Where].push(rowMatch(v, r));
    }
    const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
    const all = [...parts.front, ...parts.rear, ...parts.car];
    return { style, front: mean(parts.front), rear: mean(parts.rear), car: mean(parts.car), overall: mean(all), rows: all.length };
  });
}

/** A sentence: the closest style, and whether the car sits between two (both within 10 points of the best). */
export function characterSummary(m: StyleMatch[]): string {
  const ranked = m.filter((x) => x.overall !== null).sort((a, b) => b.overall! - a.overall!);
  if (!ranked.length) return 'Nothing to compare.';
  const [a, b] = ranked;
  const pct = (x: number) => `${Math.round(x * 100)} %`;
  if (b && a.overall! - b.overall! <= 0.1) return `Between ${STYLE_LABEL[a.style].toLowerCase()} (${pct(a.overall!)}) and ${STYLE_LABEL[b.style].toLowerCase()} (${pct(b.overall!)}).`;
  return `Closest to ${STYLE_LABEL[a.style].toLowerCase()} (${pct(a.overall!)})${b ? `; next ${STYLE_LABEL[b.style].toLowerCase()} (${pct(b.overall!)})` : ''}.`;
}
