/**
 * What the 3D views can draw or hide, in the View menu's groups (round 39, V4; the user: "The view dropdown needs a
 * proper overhaul since it is very crouded and hard to find things. Please organize and reformat the layout. Perhaps make
 * it a window too and offer pinning certain ones to the top"): one list for the menu, its window and the search. Labels
 * are short; what an item does is its `tip`.
 */
import { create } from 'zustand';
import { useApp, type AppState, type VisKey, type ComponentId } from './store';
import { COLORS } from './viewport/Scene';
import { setCarFlags, useCarFlags } from './viewport/CarTags';

export type ViewGroup = 'parts' | 'geometry' | 'values' | 'tire' | 'motion' | 'scene';
export const VIEW_GROUPS: { id: ViewGroup; label: string }[] = [
  { id: 'parts', label: 'Parts' }, { id: 'geometry', label: 'Geometry' }, { id: 'values', label: 'Names and values' },
  { id: 'tire', label: 'Tire' }, { id: 'motion', label: 'Motion' }, { id: 'scene', label: 'Scene and camera' },
];

type Flag = 'trails' | 'ghosts' | 'followFocus' | 'simpleTire' | 'gripColors' | 'wheelSpin';
export type ViewItemId = VisKey | Flag | 'carFlags';
export interface ViewItem {
  id: ViewItemId; group: ViewGroup; label: string; tip: string;
  /** The color it is drawn in (its checkbox's). */
  color?: string;
  /** Drawn in one corner's view only, or in the whole car's only (none: in every view). */
  where?: 'corner' | 'car';
  /** The part it is, to pick and edit. */
  part?: ComponentId;
  /** More words to find it by. */
  also?: string;
}

export const VIEW_ITEMS: ViewItem[] = [
  { id: 'chassis', group: 'parts', label: 'Frame mounts and rack', tip: 'The frame’s rails, the arms’ mounts on it and the steering rack', color: COLORS.chassis, part: 'chassis', also: 'chassis pivots' },
  { id: 'uca', group: 'parts', label: 'Upper control arm', tip: 'The upper arm, or the upper links', color: COLORS.uca, part: 'uca', also: 'uca wishbone' },
  { id: 'lca', group: 'parts', label: 'Lower control arm', tip: 'The lower arm, or the lower links', color: COLORS.lca, part: 'lca', also: 'lca wishbone' },
  { id: 'upright', group: 'parts', label: 'Knuckle and hub', tip: 'The knuckle (upright) and the face the wheel bolts to', color: COLORS.upright, part: 'upright', also: 'upright' },
  { id: 'tieRod', group: 'parts', label: 'Tie rod', tip: 'The tie rod or toe link', color: COLORS.tieRod, part: 'tieRod', also: 'toe link steering' },
  { id: 'spring', group: 'parts', label: 'Spring and damper', tip: 'The coilover or strut, with its pushrod and rocker', color: COLORS.spring, part: 'spring', also: 'coilover shock' },
  { id: 'wheel', group: 'parts', label: 'Wheel and tire', tip: 'The rim and the tire', color: COLORS.wheel, part: 'wheel', also: 'rim' },
  { id: 'arb', group: 'parts', label: 'Anti-roll bars', tip: 'The anti-roll bars and their links', color: '#c77dff', where: 'car', also: 'arb sway bar links' },

  { id: 'steeringAxis', group: 'geometry', label: 'Steering axis', tip: 'The line the wheel steers about, down to the ground', color: COLORS.steering, where: 'corner', also: 'kingpin' },
  { id: 'rollCenter', group: 'geometry', label: 'Roll center', tip: 'The roll center of the corner, or of each axle', color: COLORS.rc },
  { id: 'icConstruction', group: 'geometry', label: 'Instant center lines', tip: 'From the front: the arms’ lines to their instant center, and from there to the tire', color: COLORS.ic, where: 'corner', also: 'ic front view construction' },
  { id: 'ackermann', group: 'geometry', label: 'Ackermann lines', tip: 'From above: the steering arms’ lines and where they cross. Drag the crossing to move the tie rod joints', color: COLORS.steering, where: 'car', also: 'steering' },
  { id: 'cg', group: 'geometry', label: 'Center of gravity', tip: 'The sprung, unsprung and total centers of gravity', color: '#ffffff', where: 'car', also: 'cg mass' },

  { id: 'labels', group: 'values', label: 'Labels', tip: 'The names of points and markers, each only while its item is shown', also: 'names text' },
  { id: 'dimensions', group: 'values', label: 'Held dimensions', tip: 'The dimensions you have locked, drawn between their points', color: '#ffd60a', where: 'corner', also: 'locks' },
  { id: 'strength', group: 'values', label: 'Part strength', tip: 'Each part’s weakest way, as the tire force that breaks it: red under 3 × the static load', color: '#ff4d4d', where: 'corner', also: 'break force' },
  { id: 'carFlags', group: 'values', label: 'Car numbers', tip: 'In Results, a flag over each car compared, with its column’s number ①②③', where: 'car', also: 'compare badge' },

  { id: 'patch', group: 'tire', label: 'Contact patch', tip: 'Where the loaded tire meets the ground', color: COLORS.patch },
  { id: 'gripColors', group: 'tire', label: 'Tire colors', tip: 'Grip: grey to yellow to orange as more of it is used, red past it. Load: blue is lighter than at rest, orange heavier. The key is at the view’s bottom right', where: 'car', also: 'colours grip load' },
  { id: 'simpleTire', group: 'tire', label: 'Plain tire shape', tip: 'The tire as a plain cylinder, without rounded shoulders', also: 'cylinder shoulders' },

  { id: 'trails', group: 'motion', label: 'Motion trails', tip: 'The path each joint takes through the travel', where: 'corner', also: 'path' },
  { id: 'ghosts', group: 'motion', label: 'Ghosts at the travel limits', tip: 'The corner at full bump and full droop, faintly', where: 'corner', also: 'bump droop' },
  { id: 'wheelSpin', group: 'motion', label: 'Wheels turn in playback', tip: 'Spokes and tread marks show each wheel’s own speed', where: 'car', also: 'spin roll' },

  { id: 'ground', group: 'scene', label: 'Ground', tip: 'The ground’s grid', also: 'plane grid road' },
  { id: 'datum', group: 'scene', label: 'Origin axes', tip: 'X, Y and Z at the corner’s origin', where: 'corner', also: 'datum' },
  { id: 'followFocus', group: 'scene', label: 'Camera follows the part', tip: 'The camera stays on the part you focused as it moves', where: 'corner', also: 'focus track' },
];
export const viewItem = (id: string): ViewItem | undefined => VIEW_ITEMS.find((x) => x.id === id);
/** The items a search finds: every word in the label, the group or its other words. */
export const findViewItems = (text: string): ViewItem[] => {
  const words = text.toLowerCase().split(/\s+/).filter(Boolean);
  return VIEW_ITEMS.filter((x) => { const all = `${x.label} ${x.also ?? ''} ${VIEW_GROUPS.find((g) => g.id === x.group)!.label}`.toLowerCase(); return words.every((w) => all.includes(w)); });
};

const FLAGS: readonly string[] = ['trails', 'ghosts', 'followFocus', 'simpleTire', 'gripColors', 'wheelSpin'] satisfies Flag[];
const isFlag = (id: ViewItemId): id is Flag => FLAGS.includes(id);
export const itemOn = (s: Pick<AppState, 'visibility' | Flag>, carFlags: boolean, id: ViewItemId): boolean => (id === 'carFlags' ? carFlags : isFlag(id) ? s[id] : s.visibility[id]);
/** Show or hide items, all at once. */
export function showItems(ids: readonly ViewItemId[], on: boolean): void {
  const s = useApp.getState(), keys = ids.filter((id): id is VisKey => id !== 'carFlags' && !isFlag(id));
  if (keys.length) s.set('visibility', { ...s.visibility, ...Object.fromEntries(keys.map((k) => [k, on])) });
  for (const id of ids) { if (id === 'carFlags') setCarFlags(on); else if (isFlag(id)) s.set(id, on); }
}
export const toggleItem = (id: ViewItemId): void => showItems([id], !itemOn(useApp.getState(), useCarFlags.getState().on, id));
/** Everything shown as in a new project. */
export function showUsual(): void {
  const was = useApp.getInitialState();
  for (const on of [true, false]) showItems(VIEW_ITEMS.filter((x) => itemOn(was, true, x.id) === on).map((x) => x.id), on);
  useApp.getState().set('tireColorBy', was.tireColorBy);
}

// ---------------------------------------------------------------- the ones pinned to the top (kept between visits)

const PINS_KEY = 'susp.viewPins';
export const USUAL_PINS: ViewItemId[] = ['labels', 'dimensions', 'wheel'];
export function readPins(raw: string | null): ViewItemId[] {
  try { const v = JSON.parse(raw ?? 'null') as unknown; return Array.isArray(v) ? [...new Set(v)].filter((x): x is ViewItemId => typeof x === 'string' && !!viewItem(x)) : USUAL_PINS; } catch { return USUAL_PINS; }
}
const saved = () => { try { return globalThis.localStorage?.getItem(PINS_KEY) ?? null; } catch { return null; } };
export const useViewPins = create<{ pins: ViewItemId[] }>(() => ({ pins: readPins(saved()) }));
export function togglePin(id: ViewItemId): void {
  const was = useViewPins.getState().pins, pins = was.includes(id) ? was.filter((x) => x !== id) : [...was, id];
  useViewPins.setState({ pins });
  try { globalThis.localStorage?.setItem(PINS_KEY, JSON.stringify(pins)); } catch { /* private mode */ }
}
