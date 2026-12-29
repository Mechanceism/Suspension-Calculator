/**
 * Snapshots (R9): other designs to compare the current one with. A snapshot is a whole design — the model,
 * its tests and their last results (scores) — kept as its own model-and-tests file, not inside the current
 * project. Take one (File → Take snapshot: the current design is downloaded as a file and added to the
 * list) or import any project file as one. The list lasts while the page is open. Round 10, L4l: the base
 * vehicle (the design as opened) and the car profiles can be added too, without a file. Round 10, L5e: the
 * Results compare the cars ticked — the current design and any of the list, as many as wanted (a column each).
 */
import { useMemo } from 'react';
import { create } from 'zustand';
import { useApp, pickDesign, defaultDesign, type DesignState } from './store';
import { serializeProject, importProject } from './project';
import { currentResults, download, importedName } from './fileActions';
import { call, isDesktop } from './desktop/desktop';
import type { SavedResult } from './savedResults';
import { CAR_PROFILES, carProfileDesign } from './carProfiles';
import { resetHistory } from './history';

export interface Snapshot {
  id: string;
  /** The design's name (the project's, or the file's). */
  name: string;
  /** The file it was saved to or read from. */
  fileName: string;
  /** When it was taken (or the file saved), ISO. */
  takenAt: string;
  /** The model and its tests, as the file holds them. */
  design: DesignState;
  /** Its tests' last results (scores) saved with it, by test id. */
  results: Record<string, SavedResult>;
  /** Taken from the current design, imported from a file, the base vehicle (as opened), or a car profile. */
  /** 'kept': the current design kept (no file) when a snapshot replaced it (round 15, Q19). */
  source: 'taken' | 'imported' | 'base' | 'profile' | 'kept';
  /** A car profile's id (source 'profile'). */
  profileId?: string;
  /** Its car's color in the 3D views and on the track map (given when added; kept, so ticking others never repaints it). */
  color?: string;
  /** Round 15, Q5: renamed by the user (a double-click in the list): its name is then its label, a base or profile's too. */
  renamed?: boolean;
}

interface SnapshotState {
  list: Snapshot[];
  /** The ones ticked to compare (ids; shown in the list's order). */
  shown: string[];
  /** The current design ticked (when listed). */
  currentOn: boolean;
  /**
   * Round 15, Q14: the current design in the list (its *Current design* button adds it, ✕ takes it off): not by
   * default, so a few snapshots can be compared alone.
   */
  currentListed: boolean;
  /**
   * The list's order as the user set it (ids, the current design's CURRENT among them; round 12, N4; round 15: dragged
   * or ↑ ↓ in the list). A car's place in the list is its number (①②③) and its column. Cars not in it keep their own
   * place after.
   */
  order: string[];
  /**
   * Round 15: the reference (an id; null or not ticked: the first car ticked) — every difference is car − it, and it
   * is the car driven and drawn solid in the 3D views. Choosing it no longer moves it.
   */
  ref: string | null;
  /** Round 15: the cars hidden in the 3D views (ids; still compared in the tables). */
  hidden: string[];
}
export const useSnapshots = create<SnapshotState>(() => ({ list: [], shown: [], currentOn: true, currentListed: false, order: [], ref: null, hidden: [] }));

/** The current design's id among the cars compared, and its color (it is drawn as itself; this marks it in the lists). */
export const CURRENT = 'current';
export const CURRENT_COLOR = '#e6edf3';
/**
 * The cars' colors in the 3D views and on the track map (the current design is drawn as itself), each given the
 * first one the list isn't using — apart from the grip colors' yellow → red.
 */
export const CAR_COLORS = ['#b48cff', '#4dd4c6', '#f78fb3', '#7aa2ff', '#c3e88d', '#e0a3ff'];
/**
 * One of the cars compared: the current design (snap null) or one of the list. Round 15, Q5: `num` its place in the
 * list (1, 2…, ticked or not, so ticking others never renumbers it), `badge` that as a circled number (①②③, told apart
 * without color), `tag` the badge and label together (the 3D views, tips and legends); `ref` the reference, `hidden`
 * not drawn in the 3D views.
 */
export interface ComparedCar { id: string; label: string; color: string; snap: Snapshot | null; num: number; badge: string; tag: string; ref: boolean; hidden: boolean }

/** Round 15, Q5: a car's number as a badge: ① … ⑳, then (21)… */
export const carBadge = (n: number): string => (n >= 1 && n <= 20 ? String.fromCodePoint(0x245f + n) : `(${n})`);

const pad2 = (n: number) => String(n).padStart(2, '0');
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
/** When a snapshot was taken, as short as tells it apart: 00:47, then Dec 17 00:47, then 00:47:12. */
export function takenText(iso: string, detail: 0 | 1 | 2): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
  return detail === 0 ? hm : detail === 1 ? `${MONTHS[d.getMonth()]} ${d.getDate()} ${hm}` : `${hm}:${pad2(d.getSeconds())}`;
}

/**
 * Round 15, Q5: labels made unique. Cars sharing a name (snapshots of one project) are told apart by when each was
 * taken (*Visceral 2 · 00:47*), as finely as needed; any still the same (taken the same second, or with no time) keep
 * their name with (2), (3)…
 */
export function uniqueLabels(cars: { label: string; snap: Snapshot | null }[]): string[] {
  const out = cars.map((c) => c.label);
  const dupes = () => { const n = new Map<string, number>(); out.forEach((l) => n.set(l, (n.get(l) ?? 0) + 1)); return n; };
  const base = cars.map((c) => c.label);
  const clash = dupes();
  const shared = base.map((l) => (clash.get(l) ?? 0) > 1);
  for (const detail of [0, 1, 2] as const) {
    const now = dupes();
    if (![...now.values()].some((k) => k > 1)) break;
    cars.forEach((c, i) => {
      if (!shared[i] || !c.snap || (now.get(out[i]!) ?? 0) < 2) return;
      const t = takenText(c.snap.takenAt, detail);
      if (t) out[i] = `${base[i]} · ${t}`;
    });
  }
  // Not told apart by their times (taken the same second): their own names, numbered.
  const left = dupes();
  out.forEach((l, i) => { if ((left.get(l) ?? 0) > 1) out[i] = base[i]!; });
  const seen = new Map<string, number>();
  return out.map((l) => { const k = (seen.get(l) ?? 0) + 1; seen.set(l, k); return k > 1 ? `${l} (${k})` : l; });
}

let counter = 0;
const add = (sn: Omit<Snapshot, 'id'>): Snapshot => {
  const used = useSnapshots.getState().list.map((x) => x.color);
  const color = CAR_COLORS.find((c) => !used.includes(c)) ?? CAR_COLORS[useSnapshots.getState().list.length % CAR_COLORS.length]!;
  const full = { ...sn, color, id: `snap-${Date.now().toString(36)}-${(counter++).toString(36)}` };
  // (Added to compare it: ticked.)
  useSnapshots.setState((st) => ({ list: [...st.list, full], shown: [...st.shown, full.id] }));
  return full;
};

const stamp = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;

/** The current design as a snapshot: downloaded as a model-and-tests file (with the results) and added to the list. */
export function takeSnapshot(): Snapshot {
  const s = useApp.getState();
  const name = s.fileName ?? 'Untitled layout';
  const now = new Date();
  const file = serializeProject(pickDesign(s), name, { tests: true, results: currentResults() });
  // (Desktop: kept in the projects folder's Snapshots, without asking.)
  const fileName = `${name} snapshot ${stamp(now)}.susp.json`.replace(/[\\/:*?"<>|]+/g, '_');
  if (isDesktop()) call('snapshot_save', { name: fileName, text: JSON.stringify(file, null, 2) }).catch((e: Error) => s.notify(`The snapshot couldn’t be saved as a file (it is in the Results tab until the app is closed): ${e.message}`, 'error'));
  else void download(file, fileName);
  // What the snapshot holds is what the file holds: read back from it.
  const r = importProject(JSON.parse(JSON.stringify(file)));
  const sn = add({ name, fileName, takenAt: now.toISOString(), design: r.design, results: r.results, source: 'taken' });
  const n = Object.keys(r.results).length;
  s.notify(`Snapshot “${name}” taken (${n ? `${n} test result${n === 1 ? '' : 's'} saved with it` : 'no up-to-date test results to save with it'}), saved as “${fileName}”${isDesktop() ? ' in Documents\\Suspension Calculator\\Snapshots' : ''}. Compare it in the Results tab.`);
  return sn;
}

/** A project file read as a snapshot (added to the list); throws when it isn't one. */
async function readSnapshot(file: File): Promise<{ sn: Snapshot; warnings: string[] }> {
  const data = JSON.parse(await file.text()) as Record<string, unknown>;
  const r = importProject(data);
  const name = importedName(file.name, r.name);
  const sn = add({ name, fileName: file.name, takenAt: typeof data.savedAt === 'string' ? data.savedAt : new Date().toISOString(), design: r.design, results: r.results, source: 'imported' });
  return { sn, warnings: r.warnings };
}

/** Any project file as a snapshot. */
export async function importSnapshot(file: File): Promise<Snapshot | null> {
  return (await importSnapshots([file]))[0] ?? null;
}

/**
 * Round 15, Q17: several project files as snapshots at once (each in turn, in the order given), with one notice for
 * them all: what came in, any notes, and what couldn't be read.
 */
export async function importSnapshots(files: File[]): Promise<Snapshot[]> {
  const s = useApp.getState();
  const got: Snapshot[] = [], notes: string[] = [], failed: string[] = [];
  for (const file of files) {
    try {
      const { sn, warnings } = await readSnapshot(file);
      got.push(sn);
      if (warnings.length) notes.push(files.length > 1 ? `“${sn.name}”: ${warnings.join('; ')}` : warnings.join('\n'));
    } catch (e) {
      failed.push(`Could not import ${file.name} as a snapshot: ${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (!files.length) return got;
  const what = got.length === 1 ? `Imported “${got[0]!.name}” as a snapshot` : got.length ? `Imported ${got.length} snapshots (${got.map((x) => `“${x.name}”`).join(', ')})` : '';
  const text = [what && (notes.length ? `${what} with notes:\n${notes.join('\n')}` : `${what}. Compare ${got.length === 1 ? 'it' : 'them'} in the Results tab.`), ...failed].filter(Boolean).join('\n');
  s.notify(text, failed.length ? 'error' : notes.length ? 'warn' : 'info');
  return got;
}

/**
 * The base vehicle — the design as it was opened, started or imported (a save doesn't change it) — as a snapshot,
 * with the tests it had then; it replaces an earlier base entry. Null when there is none.
 */
export function compareWithBase(): Snapshot | null {
  const s = useApp.getState();
  const o = s.opened;
  if (!o) return null;
  useSnapshots.setState((st) => ({ list: st.list.filter((x) => x.source !== 'base'), shown: st.shown.filter((id) => st.list.some((x) => x.id === id && x.source !== 'base')) }));
  return add({ name: `Base vehicle${o.name ? ` (${o.name})` : ''}`, fileName: o.name ?? '', takenAt: o.at, design: o.design, results: {}, source: 'base' });
}

/** The app's own starting car (an untitled start, File → New… → Design a car): the Results' "Default car". */
export const DEFAULT_CAR_ID = 'default';

/**
 * A car profile (as File → New from car profile makes it) or the default car (DEFAULT_CAR_ID), with no tests of its
 * own: it runs on the current tests.
 */
export function compareWithProfile(id: string): Snapshot | null {
  const p = id === DEFAULT_CAR_ID ? { label: 'Default car' } : CAR_PROFILES.find((c) => c.id === id);
  if (!p) return null;
  const had = useSnapshots.getState().list.find((x) => x.source === 'profile' && x.profileId === id);
  if (had) { setShown(had.id, true); return had; }
  const design = id === DEFAULT_CAR_ID ? defaultDesign() : carProfileDesign(id);
  return add({ name: p.label, fileName: '', takenAt: new Date().toISOString(), design: { ...design, tests: [] }, results: {}, source: 'profile', profileId: id });
}

/** A design's short name, for table columns and its car: Base, the profile's name, or its own name. */
export function snapshotLabel(sn: Snapshot | null): string {
  if (!sn) return 'Current';
  if (sn.renamed) return sn.name || 'Snapshot';
  if (sn.source === 'base') return 'Base';
  if (sn.source === 'profile') return sn.name.split(' (')[0]!;
  return sn.name || 'Snapshot';
}

/** Every car of the list in its order — the current design among them when listed — ticked or not, numbered by its place. */
export interface ListedCar extends ComparedCar { ticked: boolean }
type ListState = Pick<SnapshotState, 'list' | 'shown' | 'currentOn'> & { currentListed?: boolean; order?: string[]; ref?: string | null; hidden?: string[] };
export function listedCars(st: ListState = useSnapshots.getState()): ListedCar[] {
  const car = (id: string, label: string, color: string, snap: Snapshot | null, ticked: boolean): ListedCar =>
    ({ id, label, color, snap, num: 0, badge: '', tag: '', ref: false, hidden: (st.hidden ?? []).includes(id), ticked });
  let cars = [...(st.currentListed ? [car(CURRENT, 'Current', CURRENT_COLOR, null, st.currentOn)] : []), ...st.list.map((sn, i) => car(sn.id, snapshotLabel(sn), sn.color ?? CAR_COLORS[i % CAR_COLORS.length]!, sn, st.shown.includes(sn.id)))];
  const order = st.order ?? [];
  if (order.length) {
    const at = (c: ListedCar, i: number) => { const k = order.indexOf(c.id); return k < 0 ? order.length + i : k; };
    cars = cars.map((c, i) => ({ c, k: at(c, i) })).sort((x, y) => x.k - y.k).map((x) => x.c);
  }
  // (Names told apart over the whole list: a car's name doesn't change as others are ticked.)
  const labels = uniqueLabels(cars);
  cars.forEach((c, i) => { c.label = labels[i]!; c.num = i + 1; c.badge = carBadge(i + 1); c.tag = `${c.badge} ${c.label}`; });
  const ticked = cars.filter((c) => c.ticked);
  const ref = ticked.find((c) => c.id === st.ref) ?? ticked[0];
  if (ref) ref.ref = true;
  return cars;
}

/**
 * The cars compared: the ones ticked, in the list's order (their columns), each numbered by its place in the list; the
 * reference marked (`refOf`).
 */
export function comparedCars(st: ListState = useSnapshots.getState()): ComparedCar[] {
  return listedCars(st).filter((c) => c.ticked).map(({ ticked: _t, ...c }) => c);
}
/** The reference of the cars compared (the first, if none is marked). */
export const refOf = <T extends ComparedCar>(cars: T[]): T | undefined => cars.find((c) => c.ref) ?? cars[0];
/** The cars with the reference first (the one driven and drawn solid; the others alongside). */
export const refFirst = <T extends ComparedCar>(cars: T[]): T[] => { const r = refOf(cars); return r ? [r, ...cars.filter((c) => c !== r)] : cars; };
/**
 * Round 22, W3: the current design alone, as Results → Corners and Vehicles show it with nothing ticked (one object,
 * so what compares cars by identity sees the same car each time).
 */
export const CURRENT_ALONE: ComparedCar = { id: CURRENT, label: 'Current', color: CURRENT_COLOR, snap: null, num: 1, badge: carBadge(1), tag: `${carBadge(1)} Current`, ref: true, hidden: false };
/**
 * The cars a Results view shows: those compared, or (Corners, Vehicles) the current design alone when none is ticked.
 * Round 23: Strength too (a snapshot's parts' loads saved with its results; at first, step 4, the current design alone).
 */
export const shownCars = (cars: ComparedCar[], mode: string): ComparedCar[] => (cars.length || (mode !== 'corners' && mode !== 'vehicles' && mode !== 'strength') ? cars : [CURRENT_ALONE]);
/** The cars compared, following the ticks (a stable list while they don't change). */
export function useComparedCars(): ComparedCar[] {
  const list = useSnapshots((st) => st.list), shown = useSnapshots((st) => st.shown), currentOn = useSnapshots((st) => st.currentOn);
  const currentListed = useSnapshots((st) => st.currentListed);
  const order = useSnapshots((st) => st.order), ref = useSnapshots((st) => st.ref), hidden = useSnapshots((st) => st.hidden);
  return useMemo(() => comparedCars({ list, shown, currentOn, currentListed, order, ref, hidden }), [list, shown, currentOn, currentListed, order, ref, hidden]);
}
/** The whole list (the current design among them when listed), following the store. */
export function useListedCars(): ListedCar[] {
  const st = useSnapshots();
  return useMemo(() => listedCars(st), [st.list, st.shown, st.currentOn, st.currentListed, st.order, st.ref, st.hidden]); // eslint-disable-line react-hooks/exhaustive-deps
}
/** Round 15: move a car of the list to place `to` (0-based; its number then to + 1). */
export function moveCarTo(id: string, to: number) {
  const ids = listedCars().map((c) => c.id);
  const i = ids.indexOf(id);
  if (i < 0) return;
  ids.splice(i, 1);
  ids.splice(Math.max(0, Math.min(ids.length, to)), 0, id);
  useSnapshots.setState({ order: ids });
}
/** Move a car one place up the list (-1) or down (+1). */
export function moveCar(id: string, by: -1 | 1) {
  const i = listedCars().findIndex((c) => c.id === id);
  if (i >= 0) moveCarTo(id, i + by);
}
/** Make a car the reference: every difference is then car − it. It keeps its place (round 15). */
export function makeReference(id: string) {
  useSnapshots.setState({ ref: id });
}
/** Round 15: show (or hide) a car in the 3D views. */
export function setVisible(id: string, on: boolean) {
  useSnapshots.setState((st) => ({ hidden: on ? st.hidden.filter((x) => x !== id) : [...new Set([...st.hidden, id])] }));
}
/** The cars compared, as a key (runs are for one set of cars). */
export const carsKey = (cars: ComparedCar[]) => cars.map((c) => c.id).join('|');

/** Where a snapshot came from, in words (the Results list and heading). */
export function snapshotOrigin(sn: Snapshot): string {
  const at = new Date(sn.takenAt);
  const t = Number.isNaN(at.getTime()) ? '' : ` ${at.toLocaleString()}`;
  switch (sn.source) {
    case 'taken': return `taken${t}`;
    case 'imported': return `imported${t}`;
    case 'base': return `the car this started from${t}`;
    case 'profile': return sn.profileId === DEFAULT_CAR_ID ? "the app's starting car" : 'car profile';
    case 'kept': return `the design kept when another replaced it${t}`;
  }
}

/** Round 15, Q19: the snapshot asked to become the design being edited (its prompt open), or null. */
export const usePendingAdopt = create<{ id: string | null }>(() => ({ id: null }));

/** A car profile's snapshot has no tests of its own (it runs on yours): only its model can be brought in. */
export const adoptsModelOnly = (sn: Snapshot) => sn.source === 'profile';

/** The current design kept as a snapshot — what Take snapshot holds (its up-to-date results too), without a file. */
export function keepCurrentAsSnapshot(): Snapshot {
  const s = useApp.getState();
  const name = s.fileName ?? 'Untitled layout';
  const file = serializeProject(pickDesign(s), name, { tests: true, results: currentResults() });
  const r = importProject(JSON.parse(JSON.stringify(file)));
  return add({ name, fileName: '', takenAt: new Date().toISOString(), design: r.design, results: r.results, source: 'kept' });
}

/**
 * Round 15, Q19 (user: "If I like a design I'm comparing better I can just move that to the project file"): a
 * snapshot becomes the design being edited — its model and tests, or its model only (your tests kept). The project
 * keeps its name and its base vehicle; the change counts as unsaved until saved. `keepCurrent`: the design it
 * replaces goes to the list first (a snapshot of its own, no file). The snapshot stays in the list.
 */
export function adoptSnapshot(id: string, part: 'all' | 'model', keepCurrent = true): boolean {
  const s = useApp.getState();
  const sn = useSnapshots.getState().list.find((x) => x.id === id);
  if (!sn) return false;
  const kept = keepCurrent ? keepCurrentAsSnapshot() : null;
  const modelOnly = part === 'model' || adoptsModelOnly(sn);
  const design: DesignState = { ...structuredClone(sn.design), ...(modelOnly ? { tests: s.tests } : {}) };
  // Saved state as it was (so it shows unsaved); the base vehicle kept.
  s.applyDesign(design, s.fileName, s.savedSnapshot, s.savedTests, 'keep');
  resetHistory();
  useApp.getState().notify(`“${sn.name}” is now the design being edited (${modelOnly ? 'its model; your tests kept' : 'its model and tests'})${kept ? `; the design it replaced is in the list as “${kept.name}”` : ''}. Save to keep it${s.fileName ? ` in “${s.fileName}”` : ''}.`);
  return true;
}

/** Round 15, Q5: rename one of the list (its label everywhere, a base or profile's too); blank keeps the name. */
export function renameSnapshot(id: string, name: string) {
  const v = name.trim();
  if (!v) return;
  useSnapshots.setState((st) => ({ list: st.list.map((x) => (x.id === id ? { ...x, name: v, renamed: true } : x)) }));
}

/** Round 15, Q14: put the current design in the list, ticked (its own button; it isn't listed by default). */
export function listCurrent() {
  useSnapshots.setState({ currentListed: true, currentOn: true });
}

/** Take one off the list: a snapshot, or the current design (CURRENT: back with its button). */
export function removeSnapshot(id: string) {
  if (id === CURRENT) { useSnapshots.setState({ currentListed: false }); return; }
  useSnapshots.setState((st) => ({ list: st.list.filter((x) => x.id !== id), shown: st.shown.filter((x) => x !== id) }));
}
/** Tick (or untick) one of the list, or the current design (CURRENT), to compare. */
export function setShown(id: string, on: boolean) {
  if (id === CURRENT) { useSnapshots.setState({ currentOn: on }); return; }
  useSnapshots.setState((st) => ({ shown: on ? (st.shown.includes(id) ? st.shown : [...st.shown, id]) : st.shown.filter((x) => x !== id) }));
}
/** The first of the list ticked (the one design compared where only one is: the character's, the optimizer's split), or null. */
export const activeSnapshot = (): Snapshot | null => comparedCars().find((c) => c.snap)?.snap ?? null;
