/**
 * The search's index (round 8, J4; round 38, step 3: results too, and beside it the commands, commands.ts): the inputs
 * of Design, Tests and Aero, built from the same label records the panels show, so a search finds a field by the words
 * on screen. Picking one goes to its page and topic and reveals it there (panels/SearchBox.tsx).
 */
import {
  SCALAR_META, TIRE_META, SPRING_META, DAMPER_META, STEER_META, SHARED_META, VEHICLE_META, BRAKE_META, FADE_META,
  BRAKE_MORE_META, SHIMMY_META, TOW_META, AERO_META, PT_META, MF_META, POINT_NAMES, activePointKeys, layoutOf, forCorner,
  type EditableGeometry,
} from './store';
import { SECOND_META, secondKeys, secondOf } from './second';
import type { CornerId } from '../core/vehicle/vehicle';
import { pointLabel } from './components';
import { CORNER_TOPIC, VEHICLE_TOPIC } from './topics';
import { RESULT_LABELS } from './resultRows';
import type { TestTopic } from './testTopic';

export type SettingPage = 'corner' | 'vehicle' | 'tests' | 'aero';

export interface SettingEntry {
  /** What the result list shows. */
  label: string;
  /** "Whole car → Brake system". */
  where: string;
  page: SettingPage;
  /** The text on screen that marks it: a field's label or a section's title (matched from the start). */
  find: string;
  /** The section (title on screen) it's in: opened when the field itself isn't shown with the current choices. */
  section?: string;
  /** More words it answers to (e.g. "weight" for mass). */
  keywords?: string;
  /** A result: its row's key in the results (`corner|Geometry|Camber`). */
  result?: string;
  /** Tests: the topic it's in. */
  topic?: TestTopic;
}

/** The whole car's topics with inputs, by title. */
export const VEHICLE_SECTIONS = Object.keys(VEHICLE_TOPIC);
/** One corner's. */
export const CORNER_SECTIONS = Object.keys(CORNER_TOPIC);

/** Other words people use for the same thing. */
const SYNONYMS: [RegExp, string][] = [
  [/mass/i, 'weight'],
  [/anti-roll|bar/i, 'sway bar arb stabilizer anti-roll'],
  [/damp/i, 'shock absorber'],
  [/spring/i, 'coilover'],
  [/\bCG\b/, 'center of gravity centre'],
  [/ride height/i, 'ground clearance'],
  [/tire|tyre/i, 'tyre wheel'],
  [/toe/i, 'alignment'],
  [/camber/i, 'alignment'],
  [/rack/i, 'steering'],
  [/powertrain|torque|power/i, 'engine motor'],
  [/trailer|hitch|tongue/i, 'tow'],
];

const keywordsFor = (text: string) => SYNONYMS.filter(([re]) => re.test(text)).map(([, k]) => k).join(' ') || undefined;

/** The index for the app's current state (the point names follow the active corner and suspension type). */
export function settingsIndex(s: { activeCorner: CornerId; geom: EditableGeometry }): SettingEntry[] {
  const out: SettingEntry[] = [];
  const seen = new Set<string>();
  const add = (page: SettingPage, where: string, label: string, section?: string, find = label) => {
    const key = `${where}|${label}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ label, where, page, find, ...(section ? { section } : {}), ...(keywordsFor(`${label} ${section ?? ''}`) ? { keywords: keywordsFor(`${label} ${section ?? ''}`) } : {}) });
  };
  const corner = (section: string, label: string, find = label) => add('corner', `One corner → ${section}`, label, section, find);
  const vehicle = (section: string, label: string, find = label) => add('vehicle', `Whole car → ${section}`, label, section, find);

  // One corner
  for (const t of CORNER_SECTIONS) add('corner', 'One corner', t, t);
  for (const t of ['Steers', 'Powered', 'Drive', 'Differential', 'Brake', 'Front left / right same dimensions', 'Rear left / right same dimensions', 'Rear same dimensions as front']) corner('Corner', t);
  corner('Hardpoints', 'Suspension type', `${s.activeCorner} type`);
  corner('Hardpoints', 'Preset (sample layout)', 'Preset');
  corner('Hardpoints', SCALAR_META.staticCamber.label);
  corner('Hardpoints', SCALAR_META.staticToe.label);
  corner('Hardpoints', 'Upper arm length');
  corner('Hardpoints', 'Lower arm length');
  corner('Hardpoints', 'All point coordinates (X / Y / Z)…');
  const kind = s.geom.kind ?? 'doubleWishbone';
  const layout = layoutOf(s.geom);
  for (const k of activePointKeys(kind, layout, s.geom.steerMechanism, s.geom.steeredAxle, s.geom.second)) {
    const name = forCorner(s.activeCorner, POINT_NAMES[k]);
    corner('Hardpoints', `${pointLabel(k, kind, layout)} (${name})`, name);
  }
  for (const m of Object.values(SPRING_META)) corner('Spring & load', m.label);
  for (const t of ['Second spring / damper', ...(secondOf(s.geom) ? ['Its lower end on', ...secondKeys(secondOf(s.geom)!).map((k) => SECOND_META[k].label)] : [])]) corner('Spring & load', t);
  for (const m of Object.values(DAMPER_META)) corner('Damper & bump stop', m.label);
  corner('Damper & bump stop', 'Damper curve');
  corner('Damper & bump stop', 'Target ζ');
  for (const t of ['Droop travel', 'Bump travel']) corner('Damper & bump stop', t);
  for (const t of ['Corner load', 'Installed length (mount to mount)']) corner('Spring & load', t);
  for (const t of ['Arm bushings, radial', 'Arm bushings, axial']) corner('Corner', t);
  for (const m of Object.values(STEER_META)) corner('Steering', m.label);
  corner('Steering', 'Mechanism');
  for (const t of ['Steers', 'Power steering']) corner('Steering', t);
  corner('Steering', 'Tire forces at the patch…');
  for (const k of ['tireDiameter', 'tireWidth', 'rimDiameter', 'shoulderRadius', 'wheelOffset', 'rimWidth'] as const) corner('Tire', SCALAR_META[k].label);
  for (const m of Object.values(TIRE_META)) corner('Tire', m.label);
  corner('Tire', 'Tire size', 'Size');
  corner('Tire', 'Dually: two tires side by side');
  if (s.geom.dual) corner('Tire', 'Between the two tires (middle to middle)');

  // Whole car
  for (const t of VEHICLE_SECTIONS) add('vehicle', 'Whole car', t, t);
  for (const m of Object.values(VEHICLE_META)) vehicle('Vehicle', m.label);
  for (const m of Object.values(MF_META)) vehicle('Tire grip model', m.label);
  for (const m of Object.values(AERO_META)) add('aero', 'Aero → In use', m.label);
  vehicle('Static ride height', 'Set spring preload per corner for design ride height');
  for (const m of Object.values(PT_META)) vehicle('Powertrain', m.label);
  for (const t of ['Powered', 'Drive', 'Differential']) vehicle('Powertrain', t);
  vehicle('Powertrain', VEHICLE_META.driveSplit.label);
  for (const t of ['Steers', 'Power steering', 'Mechanism']) vehicle('Steering', t);
  for (const m of Object.values(STEER_META)) vehicle('Steering', m.label);
  for (const t of ['Brake', 'ABS', VEHICLE_META.brakeBias.label]) vehicle('Brake system', t);
  for (const m of Object.values(TOW_META)) vehicle('Towing', m.label);
  for (const m of [...Object.values(BRAKE_META), ...Object.values(FADE_META), ...Object.values(BRAKE_MORE_META)]) vehicle('Brake system', m.label);
  for (const m of Object.values(SHIMMY_META)) vehicle('Shimmy / death wobble', m.label);
  for (const t of ['Anti-roll bar', 'Heave spring', 'Drop link on', 'Drop link mount']) vehicle('Shared components (per axle)', t);
  for (const m of Object.values(SHARED_META)) vehicle('Shared components (per axle)', m.label);

  // Tests
  const test = (topic: TestTopic, title: string, labels: string[]) => {
    for (const t of [title, ...labels]) out.push({ label: t, where: t === title ? 'Tests' : `Tests → ${title}`, page: 'tests', find: t, topic, ...(keywordsFor(t) ? { keywords: keywordsFor(t) } : {}) });
  };
  test('list', 'Tests (in order)', ['Presets']);
  test('setup', 'Test setup', ['Test priority', 'Course type', 'Broken part']);
  test('segments', 'Segments (in order)', []);
  test('driver', 'Driver and speeds', ['Ride over time', 'Handling', 'Driving style', 'Speeds', 'Slow down before', 'When a segment fails']);
  test('road', 'Road and weather', ['Temperatures', 'Vary the road', 'Crests and dips']);
  test('rules', 'Pass rules', []);
  // The results' rows.
  for (const [set, groups] of Object.entries(RESULT_LABELS) as ['corner' | 'vehicle', Record<string, string[]>][]) {
    for (const [group, labels] of Object.entries(groups)) for (const l of labels) {
      out.push({ label: l, where: `${set === 'corner' ? 'One corner' : 'Whole car'} → Results → ${group}`, page: set, find: l, result: `${set}|${group}|${l}`, ...(keywordsFor(l) ? { keywords: keywordsFor(l) } : {}) });
    }
  }
  return out;
}

export const normalize = (t: string) => t.toLowerCase().replace(/[()…/,·]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The best matches for a query: every word must appear in the label, its section or its keywords;
 * a label that starts with the query comes first, then one that contains it, then all words in the label; what can be
 * set before what comes out.
 */
export function searchSettings<T extends { label: string; where: string; keywords?: string; result?: string }>(index: T[], query: string, max = 12): T[] {
  const q = normalize(query);
  const words = q.split(' ').filter(Boolean);
  if (!words.length) return [];
  const scored: { e: T; score: number }[] = [];
  for (const e of index) {
    const label = normalize(e.label);
    const hay = `${label} ${normalize(e.where)} ${e.keywords ? normalize(e.keywords) : ''}`;
    if (!words.every((w) => hay.includes(w))) continue;
    const score = label === q ? -1 : label.startsWith(q) ? 0 : label.includes(q) ? 1 : words.every((w) => label.includes(w)) ? 2 : 3;
    // (A result after the settings that have the words in their names, unless it is the very name typed.)
    scored.push({ e, score: score >= 0 && e.result ? score + 1.5 : score });
  }
  scored.sort((a, b) => a.score - b.score || a.e.label.length - b.e.label.length);
  return scored.slice(0, max).map((x) => x.e);
}
