/**
 * Snapshots (R9): other designs to compare the current one with. A snapshot is a whole design — the model,
 * its tests and their last results (scores) — kept as its own model-and-tests file, not inside the current
 * project. Take one (File → Take snapshot: the current design is downloaded as a file and added to the
 * list) or import any project file as one. The list lasts while the page is open; one of them is the one
 * compared (Compare tab). Round 10, L4l: the base vehicle (the design as opened) and the car profiles can be
 * added too, without a file.
 */
import { create } from 'zustand';
import { useApp, pickDesign, defaultDesign, type DesignState } from './store';
import { serializeProject, importProject } from './project';
import { currentResults, download, importedName } from './fileActions';
import type { SavedResult } from './savedResults';
import { CAR_PROFILES, carProfileDesign } from './carProfiles';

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
  source: 'taken' | 'imported' | 'base' | 'profile';
  /** A car profile's id (source 'profile'). */
  profileId?: string;
}

interface SnapshotState {
  list: Snapshot[];
  /** The snapshot compared with the current design. */
  activeId: string | null;
}
export const useSnapshots = create<SnapshotState>(() => ({ list: [], activeId: null }));

let counter = 0;
const add = (sn: Omit<Snapshot, 'id'>): Snapshot => {
  const full = { ...sn, id: `snap-${Date.now().toString(36)}-${(counter++).toString(36)}` };
  useSnapshots.setState((st) => ({ list: [...st.list, full], activeId: full.id }));
  return full;
};

const stamp = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')} ${String(d.getHours()).padStart(2, '0')}.${String(d.getMinutes()).padStart(2, '0')}`;

/** The current design as a snapshot: downloaded as a model-and-tests file (with the results) and added to the list. */
export function takeSnapshot(): Snapshot {
  const s = useApp.getState();
  const name = s.fileName ?? 'Untitled layout';
  const now = new Date();
  const file = serializeProject(pickDesign(s), name, { tests: true, results: currentResults() });
  const fileName = download(file, `${name} snapshot ${stamp(now)}.susp.json`);
  // What the snapshot holds is what the file holds: read back from it.
  const r = importProject(JSON.parse(JSON.stringify(file)));
  const sn = add({ name, fileName, takenAt: now.toISOString(), design: r.design, results: r.results, source: 'taken' });
  const n = Object.keys(r.results).length;
  s.notify(`Snapshot “${name}” taken (${n ? `${n} test result${n === 1 ? '' : 's'} saved with it` : 'no up-to-date test results to save with it'}), saved as “${fileName}”. Compare it in the Results tab.`);
  return sn;
}

/** Any project file as a snapshot. */
export async function importSnapshot(file: File): Promise<Snapshot | null> {
  const s = useApp.getState();
  try {
    const data = JSON.parse(await file.text()) as Record<string, unknown>;
    const r = importProject(data);
    const name = importedName(file.name, r.name);
    const sn = add({ name, fileName: file.name, takenAt: typeof data.savedAt === 'string' ? data.savedAt : new Date().toISOString(), design: r.design, results: r.results, source: 'imported' });
    s.notify(r.warnings.length ? `Imported “${name}” as a snapshot with notes:\n${r.warnings.join('\n')}` : `Imported “${name}” as a snapshot. Compare it in the Results tab.`, r.warnings.length ? 'warn' : 'info');
    return sn;
  } catch (e) {
    s.notify(`Could not import ${file.name} as a snapshot: ${e instanceof Error ? e.message : String(e)}`, 'error');
    return null;
  }
}

/**
 * The base vehicle — the design as it was opened, started or imported (a save doesn't change it) — as a snapshot,
 * with the tests it had then; it replaces an earlier base entry. Null when there is none.
 */
export function compareWithBase(): Snapshot | null {
  const s = useApp.getState();
  const o = s.opened;
  if (!o) return null;
  useSnapshots.setState((st) => ({ list: st.list.filter((x) => x.source !== 'base') }));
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
  if (had) { setActiveSnapshot(had.id); return had; }
  const design = id === DEFAULT_CAR_ID ? defaultDesign() : carProfileDesign(id);
  return add({ name: p.label, fileName: '', takenAt: new Date().toISOString(), design: { ...design, tests: [] }, results: {}, source: 'profile', profileId: id });
}

/** The compared design's short name, for table columns and the ghost car: Base, the profile's name, or Snapshot. */
export function snapshotLabel(sn: Snapshot | null): string {
  if (sn?.source === 'base') return 'Base';
  if (sn?.source === 'profile') return sn.name.split(' (')[0]!;
  return 'Snapshot';
}
/** The compared design's short name (follows the one picked). */
export function CompareLabel() {
  return useSnapshots((st) => snapshotLabel(st.list.find((x) => x.id === st.activeId) ?? null));
}

/** Where a snapshot came from, in words (the Results list and heading). */
export function snapshotOrigin(sn: Snapshot): string {
  const at = new Date(sn.takenAt);
  const t = Number.isNaN(at.getTime()) ? '' : ` ${at.toLocaleString()}`;
  switch (sn.source) {
    case 'taken': return `taken${t}`;
    case 'imported': return `imported${t}`;
    case 'base': return `the car this started from${t}`;
    case 'profile': return sn.profileId === DEFAULT_CAR_ID ? "the app's starting car" : 'car profile';
  }
}

export function removeSnapshot(id: string) {
  useSnapshots.setState((st) => {
    const list = st.list.filter((x) => x.id !== id);
    return { list, activeId: st.activeId === id ? (list[list.length - 1]?.id ?? null) : st.activeId };
  });
}
export const setActiveSnapshot = (id: string | null) => useSnapshots.setState({ activeId: id });
export const activeSnapshot = (): Snapshot | null => { const st = useSnapshots.getState(); return st.list.find((x) => x.id === st.activeId) ?? null; };
