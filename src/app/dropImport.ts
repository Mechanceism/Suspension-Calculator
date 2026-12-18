/**
 * Round 15, Q20 (user: "allow drag and dropping of the accepted files onto the screen … as if you clicked import. If
 * there were multiple … list out the options for each file"; "If multiple project files are imported, perhaps prompt
 * the user which is the main file or if all/none of the files are for snapshots"): files dropped anywhere in the app,
 * each file's kind read from its contents, one dialog with a row and a choice per file.
 */
import { create } from 'zustand';
import { useApp } from './store';
import { FILE_FORMAT, TESTS_FORMAT } from './project';
import { SETTINGS_FORMAT } from './settingsFile';
import { parseTir } from '../core/tire/tir';
import { parseAero } from '../core/vehicle/aero';
import { importParts, importSettings } from './fileActions';
import { importTireFile } from './tireActions';
import { importAeroFile } from './panels/AeroPanel';
import { importSnapshots, takenText } from './snapshots';

export type DropKind = 'project' | 'tests' | 'settings' | 'tire' | 'aero' | 'unknown';
export type DropChoice = 'open' | 'model' | 'tests-add' | 'tests-replace' | 'snapshot' | 'apply' | 'front' | 'rear' | 'both' | 'skip';
/**
 * A dropped file and its choice. `at` (round 16, R1; the user: snapshots of one project share a name): when the file
 * was saved (its `savedAt`, which a snapshot taken from it keeps), else the file's own date (`atFile`).
 */
export interface DropRow { file: File; kind: DropKind; choice: DropChoice; why?: string; at?: string; atFile?: boolean }

/** When `file` was saved: the `savedAt` it holds, else the file's own date (`atFile`). */
export function fileTime(file: File, savedAt: unknown): { at?: string; atFile?: boolean } {
  if (typeof savedAt === 'string' && !Number.isNaN(new Date(savedAt).getTime())) return { at: savedAt };
  return file.lastModified > 0 ? { at: new Date(file.lastModified).toISOString(), atFile: true } : {};
}
/** The saved time as shown beside a file (*Dec 17 14:32*, *(file date)* when it is only the file's). */
export const timeText = (r: { at?: string; atFile?: boolean }): string =>
  r.at ? `${takenText(r.at, 1)}${r.atFile ? ' (file date)' : ''}` : '';
/** A file's saved time (`fileTime`), read from it. */
export async function readFileTime(file: File): Promise<{ at?: string; atFile?: boolean }> {
  let data: unknown;
  try { data = JSON.parse(await file.text()); } catch { data = undefined; }
  return fileTime(file, data !== null && typeof data === 'object' ? (data as { savedAt?: unknown }).savedAt : undefined);
}

export const KIND_TEXT: Record<DropKind, string> = {
  project: 'Project', tests: 'Tests', settings: 'Settings', tire: 'Tire model', aero: 'Aero data', unknown: 'Not readable',
};
/** What each kind of file can do, its choices in order. */
export const CHOICES: Record<DropKind, { value: DropChoice; label: string }[]> = {
  project: [
    { value: 'open', label: 'Open (replace model and tests)' },
    { value: 'model', label: 'Model only' },
    { value: 'tests-add', label: 'Tests only: add to yours' },
    { value: 'tests-replace', label: 'Tests only: replace yours' },
    { value: 'snapshot', label: 'Snapshot (to compare)' },
    { value: 'skip', label: 'Skip' },
  ],
  tests: [{ value: 'tests-add', label: 'Add to your tests' }, { value: 'tests-replace', label: 'Replace your tests' }, { value: 'skip', label: 'Skip' }],
  settings: [{ value: 'apply', label: 'Apply' }, { value: 'skip', label: 'Skip' }],
  tire: [{ value: 'both', label: 'All four tires' }, { value: 'front', label: 'Front tires' }, { value: 'rear', label: 'Rear tires' }, { value: 'skip', label: 'Skip' }],
  aero: [{ value: 'apply', label: 'Apply' }, { value: 'skip', label: 'Skip' }],
  unknown: [{ value: 'skip', label: 'Skip' }],
};

/** A file's kind, from what it holds (a .json can be a project, tests, settings or aero data; a .txt a tire or aero). */
export async function dropKind(file: File): Promise<{ kind: DropKind; why?: string; at?: string; atFile?: boolean }> {
  let text: string;
  try { text = await file.text(); } catch { return { kind: 'unknown', why: "couldn't be read" }; }
  const name = file.name.replace(/\.[^.]+$/, '');
  let data: unknown;
  try { data = JSON.parse(text); } catch { data = undefined; }
  if (data !== null && typeof data === 'object') {
    const f = (data as { format?: unknown }).format;
    const at = fileTime(file, (data as { savedAt?: unknown }).savedAt);
    if (f === FILE_FORMAT) return { kind: 'project', ...at };
    if (f === TESTS_FORMAT) return { kind: 'tests', ...at };
    if (f === SETTINGS_FORMAT) return { kind: 'settings', ...at };
    if (parseAero(text, name).model) return { kind: 'aero', ...at };
    return { kind: 'unknown', why: 'a JSON file this app doesn’t read' };
  }
  if (parseTir(text, file.name).model) return { kind: 'tire', ...fileTime(file, undefined) };
  if (parseAero(text, name).model) return { kind: 'aero', ...fileTime(file, undefined) };
  return { kind: 'unknown', why: 'not a project, tests, settings, tire (.tir) or aero file' };
}

type Target = 'model' | 'tests' | 'tireF' | 'tireR' | 'aero' | 'settings';
/** What a row's choice replaces (two rows can't replace the same thing). */
export function targets(r: Pick<DropRow, 'kind' | 'choice'>): Target[] {
  switch (r.choice) {
    case 'open': return ['model', 'tests'];
    case 'model': return ['model'];
    case 'tests-replace': return ['tests'];
    case 'front': return ['tireF'];
    case 'rear': return ['tireR'];
    case 'both': return ['tireF', 'tireR'];
    case 'apply': return r.kind === 'settings' ? ['settings'] : ['aero'];
    default: return [];
  }
}
/** A row's choice when another takes what it would replace: a project a snapshot, tests added, the rest skipped. */
const fallback = (kind: DropKind): DropChoice => (kind === 'project' ? 'snapshot' : kind === 'tests' ? 'tests-add' : 'skip');
const overlaps = (a: Target[], b: Target[]) => a.some((t) => b.includes(t));

/**
 * The rows as dropped. On Results project files come in as snapshots; elsewhere one project file opens, several come
 * in as snapshots (the main file picked in the dialog). A later file that would replace what an earlier one does falls back.
 */
export function defaultRows(found: { file: File; kind: DropKind; why?: string; at?: string; atFile?: boolean }[], onResults: boolean): DropRow[] {
  const projects = found.filter((f) => f.kind === 'project').length;
  const taken: Target[] = [];
  return found.map((f) => {
    const want: DropChoice = f.kind === 'project' ? (onResults || projects > 1 ? 'snapshot' : 'open')
      : f.kind === 'tests' ? 'tests-add' : f.kind === 'tire' ? 'both' : f.kind === 'unknown' ? 'skip' : 'apply';
    const t = targets({ kind: f.kind, choice: want });
    const choice = overlaps(t, taken) ? fallback(f.kind) : want;
    taken.push(...targets({ kind: f.kind, choice }));
    return { ...f, choice };
  });
}

/** Row `i` set to `choice`; any other row that would replace the same thing falls back (a project to a snapshot). */
export function choose(rows: DropRow[], i: number, choice: DropChoice): DropRow[] {
  const mine = targets({ kind: rows[i]!.kind, choice });
  return rows.map((r, j) => (j === i ? { ...r, choice } : overlaps(targets(r), mine) ? { ...r, choice: fallback(r.kind) } : r));
}
/** The main file: the project row opened (or its model taken), or null (every project file a snapshot or skipped). */
export const mainOf = (rows: DropRow[]): number | null => {
  const i = rows.findIndex((r) => r.kind === 'project' && (r.choice === 'open' || r.choice === 'model'));
  return i < 0 ? null : i;
};
/** Pick the main file (opened, the other project files snapshots), or none: every project file a snapshot. */
export function setMain(rows: DropRow[], i: number | null): DropRow[] {
  if (i !== null) return choose(rows, i, 'open');
  return rows.map((r) => (r.kind === 'project' && (r.choice === 'open' || r.choice === 'model') ? { ...r, choice: 'snapshot' } : r));
}

const TARGET_TEXT: Record<Target, string> = {
  model: 'your model', tests: 'your tests', tireF: 'the front tire model', tireR: 'the rear tire model', aero: 'the aero data', settings: 'your settings',
};
/** What the rows replace, in words ('' for nothing). */
export function replacedText(rows: DropRow[]): string {
  const all = new Set(rows.flatMap(targets));
  const four = all.has('tireF') && all.has('tireR');
  const parts = (['model', 'tests', 'tireF', 'tireR', 'aero', 'settings'] as Target[]).filter((t) => all.has(t) && !(four && t === 'tireR'))
    .map((t) => (four && t === 'tireF' ? 'the tire model of all four tires' : TARGET_TEXT[t]));
  return parts.length <= 1 ? parts.join('') : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
}
/** Something with unsaved changes would be replaced: offer Save / Save as first. */
export function needsSave(rows: DropRow[], dirty: { model: boolean; tests: boolean }): boolean {
  const all = new Set(rows.flatMap(targets));
  return (dirty.model && (all.has('model') || all.has('tireF') || all.has('tireR') || all.has('aero'))) || (dirty.tests && all.has('tests'));
}

/**
 * Import the rows: what replaces the model or tests first (so the rest applies to it), then tests added, tires, aero,
 * settings, and the snapshots last; one notice for them all.
 */
export async function applyRows(rows: DropRow[]): Promise<void> {
  const notes: { text: string; kind: 'info' | 'warn' | 'error' }[] = [];
  const step = async (f: () => Promise<unknown>) => {
    useApp.setState({ notice: null });
    await f();
    const n = useApp.getState().notice;
    if (n) notes.push({ text: n.text, kind: n.kind });
  };
  const of = (...c: DropChoice[]) => rows.filter((r) => c.includes(r.choice));
  for (const r of of('open', 'model')) await step(() => importParts(r.file, r.choice === 'open' ? 'all' : 'model'));
  for (const r of of('tests-replace')) await step(() => importParts(r.file, 'tests'));
  for (const r of of('tests-add')) await step(() => importParts(r.file, 'tests', true));
  for (const r of rows.filter((x) => x.kind === 'tire' && x.choice !== 'skip')) await step(() => importTireFile(r.file, r.choice as 'front' | 'rear' | 'both'));
  for (const r of rows.filter((x) => x.kind === 'aero' && x.choice === 'apply')) await step(() => importAeroFile(r.file));
  for (const r of rows.filter((x) => x.kind === 'settings' && x.choice === 'apply')) await step(() => importSettings(r.file));
  const snaps = of('snapshot').map((r) => r.file);
  if (snaps.length) await step(() => importSnapshots(snaps));
  const skipped = rows.filter((r) => r.choice === 'skip');
  if (skipped.length) notes.push({ text: `Skipped: ${skipped.map((r) => r.file.name).join(', ')}.`, kind: 'info' });
  const worst = notes.some((n) => n.kind === 'error') ? 'error' : notes.some((n) => n.kind === 'warn') ? 'warn' : 'info';
  useApp.getState().notify(notes.map((n) => n.text).join('\n') || 'Nothing imported.', worst);
}

/** The files dropped (their dialog open while set) and whether files are being dragged over the app. */
export const useDropImport = create<{ rows: DropRow[] | null; over: boolean }>(() => ({ rows: null, over: false }));
/** Files dropped: read each one's kind, then the dialog. */
export async function openDrop(files: File[]): Promise<void> {
  const found = await Promise.all(files.map(async (file) => ({ file, ...(await dropKind(file)) })));
  useDropImport.setState({ rows: defaultRows(found, useApp.getState().workspace === 'compare'), over: false });
}
