/**
 * Settings search (round 8, J4): an index of the inputs on the Corner, Vehicle and Tests pages, built
 * from the same label records the panels show, so a search finds a field by the words on screen.
 * Picking a result goes to its page and tab and reveals it there (SettingsSearch.tsx).
 */
import {
  SCALAR_META, TIRE_META, SPRING_META, DAMPER_META, STEER_META, SHARED_META, VEHICLE_META, BRAKE_META, FADE_META,
  BRAKE_MORE_META, SHIMMY_META, TOW_META, AERO_META, PT_META, MF_META, POINT_NAMES, activePointKeys, layoutOf, forCorner,
  type EditableGeometry,
} from './store';
import type { CornerId } from '../core/vehicle/vehicle';
import { pointLabel } from './components';

export type SettingPage = 'corner' | 'vehicle' | 'tests' | 'aero';

export interface SettingEntry {
  /** What the result list shows. */
  label: string;
  /** "Whole car → Inputs → Brake system". */
  where: string;
  page: SettingPage;
  /** The text on screen that marks it: a field's label or a section's title (matched from the start). */
  find: string;
  /** The section (title on screen) it's in: opened when the field itself isn't shown with the current choices. */
  section?: string;
  /** More words it answers to (e.g. "weight" for mass). */
  keywords?: string;
}

/** The Whole car → Inputs sections, in order. */
export const VEHICLE_SECTIONS = ['Vehicle', 'Tire grip model', 'Aerodynamics', 'Static ride height', 'Powertrain', 'Towing', 'Brake system', 'Shimmy / death wobble', 'Shared components (per axle)'];
/** The One corner → Inputs blocks, in order. */
export const CORNER_SECTIONS = ['Hardpoints', 'Spring & load', 'Steering', 'Tire'];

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
  const corner = (section: string, label: string, find = label) => add('corner', `One corner → Inputs → ${section}`, label, section, find);
  const vehicle = (section: string, label: string, find = label) => add('vehicle', `Whole car → Inputs → ${section}`, label, section, find);

  // One corner → Inputs
  for (const t of CORNER_SECTIONS) add('corner', 'One corner → Inputs', t, undefined);
  corner('Hardpoints', 'Suspension type', `${s.activeCorner} type`);
  corner('Hardpoints', 'Preset (sample layout)', 'Preset');
  corner('Hardpoints', SCALAR_META.staticCamber.label);
  corner('Hardpoints', SCALAR_META.staticToe.label);
  corner('Hardpoints', 'Upper arm length');
  corner('Hardpoints', 'Lower arm length');
  corner('Hardpoints', 'All point coordinates (X / Y / Z)…');
  const kind = s.geom.kind ?? 'doubleWishbone';
  const layout = layoutOf(s.geom);
  for (const k of activePointKeys(kind, layout, s.geom.steerMechanism, s.geom.steeredAxle)) {
    const name = forCorner(s.activeCorner, POINT_NAMES[k]);
    corner('Hardpoints', `${pointLabel(k, kind, layout)} (${name})`, name);
  }
  for (const m of Object.values(SPRING_META)) corner('Spring & load', m.label);
  for (const m of Object.values(DAMPER_META)) corner('Spring & load', m.label);
  corner('Spring & load', 'Damper & bump stop');
  for (const m of Object.values(STEER_META)) corner('Steering', m.label);
  corner('Steering', 'Mechanism');
  corner('Steering', 'Tire forces at the patch…');
  for (const k of ['tireDiameter', 'tireWidth', 'rimDiameter', 'shoulderRadius', 'wheelOffset', 'rimWidth'] as const) corner('Tire', SCALAR_META[k].label);
  for (const m of Object.values(TIRE_META)) corner('Tire', m.label);
  corner('Tire', 'Tire size', 'Size');

  // Whole car → Inputs
  for (const t of VEHICLE_SECTIONS) add('vehicle', 'Whole car → Inputs', t, undefined);
  for (const m of Object.values(VEHICLE_META)) vehicle('Vehicle', m.label);
  for (const m of Object.values(MF_META)) vehicle('Tire grip model', m.label);
  for (const m of Object.values(AERO_META)) add('aero', 'Aero → In use', m.label);
  vehicle('Static ride height', 'Set spring preload per corner for design ride height');
  for (const m of Object.values(PT_META)) vehicle('Powertrain', m.label);
  for (const m of Object.values(TOW_META)) vehicle('Towing', m.label);
  for (const m of [...Object.values(BRAKE_META), ...Object.values(FADE_META), ...Object.values(BRAKE_MORE_META)]) vehicle('Brake system', m.label);
  for (const m of Object.values(SHIMMY_META)) vehicle('Shimmy / death wobble', m.label);
  for (const t of ['Anti-roll bar', 'Heave spring', 'Drop link on', 'Drop link mount']) vehicle('Shared components (per axle)', t);
  for (const m of Object.values(SHARED_META)) vehicle('Shared components (per axle)', m.label);

  // Tests
  for (const t of ['Pass rules', 'Tests optimizer', 'Test priority', 'Ride over time', 'Handling', 'Presets', 'Tests (in order)']) add('tests', 'Tests', t);
  return out;
}

export const normalize = (t: string) => t.toLowerCase().replace(/[()…/,·]/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * The best matches for a query: every word must appear in the label, its section or its keywords;
 * a label that starts with the query comes first, then one that contains it, then all words in the label.
 */
export function searchSettings(index: SettingEntry[], query: string, max = 12): SettingEntry[] {
  const q = normalize(query);
  const words = q.split(' ').filter(Boolean);
  if (!words.length) return [];
  const scored: { e: SettingEntry; score: number }[] = [];
  for (const e of index) {
    const label = normalize(e.label);
    const hay = `${label} ${normalize(e.where)} ${e.keywords ? normalize(e.keywords) : ''}`;
    if (!words.every((w) => hay.includes(w))) continue;
    const score = label.startsWith(q) ? 0 : label.includes(q) ? 1 : words.every((w) => label.includes(w)) ? 2 : 3;
    scored.push({ e, score });
  }
  scored.sort((a, b) => a.score - b.score || a.e.label.length - b.e.label.length);
  return scored.slice(0, max).map((x) => x.e);
}
