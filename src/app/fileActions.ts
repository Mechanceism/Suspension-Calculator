/**
 * File menu actions: New from car profile (New…: startChoice.ts), Save, Save as, Recents, and Export / Import in three parts: model and tests,
 * model only, tests only. Plus settings export / import (preferences, not the project).
 * Unsaved changes are tracked per part (model, tests) since the last save or export of that part.
 */
import { ask } from './ask';
import { useMemo, useRef } from 'react';
import { CAR_PROFILES, carProfileDesign } from './carProfiles';
import { useShallow } from 'zustand/react/shallow';
import { useApp, pickDesign } from './store';
import { serializeProject, importProject, modelSnapshot, testsSnapshot, serializeTests, importTests, addedTests } from './project';
import { saveLayout, touchLayout } from './library';
import { call, isDesktop } from './desktop/desktop';
import { exportBytes, projectPath, readProject, setProjectFile, type OpenedFile } from './desktop/projects';
import { resetHistory } from './history';
import { exportSettingsFile, applySettingsFile } from './settingsFile';
import { newTestId } from './tests';
import { create } from 'zustand';
import type { SavedResult } from './savedResults';

/** An import waiting for the user's answer (it replaces something). */
export const usePendingImport = create<{ file: File | null; part: Part | 'settings' | 'tire' | 'aero' }>(() => ({ file: null, part: 'all' }));
/** Run after the next successful save (Save as dialog → then import). */
let afterSave: (() => void) | null = null;
export const setAfterSave = (fn: (() => void) | null) => { afterSave = fn; };

export type Part = 'all' | 'model' | 'tests';

/**
 * The tests' last results worth saving (a model-and-tests file): those run on the design as it is now and on
 * the test as it is now (a stale result isn't saved).
 */
let resultsSource: () => Record<string, SavedResult> = () => ({});
export const setResultsSource = (fn: () => Record<string, SavedResult>) => { resultsSource = fn; };
export const currentResults = () => resultsSource();

/** Which parts differ from their last save / export (while something is dragged, as they were when the drag began: round 37). */
export function useDirtyParts(): { model: boolean; tests: boolean } {
  const design = useApp(useShallow(pickDesign));
  const savedModel = useApp((s) => s.savedSnapshot);
  const savedTests = useApp((s) => s.savedTests);
  const dragging = useApp((s) => s.interacting);
  const last = useRef<{ model: boolean; tests: boolean } | null>(null);
  return useMemo(() => (dragging && last.current ? last.current : last.current = {
    model: modelSnapshot(design) !== savedModel,
    tests: testsSnapshot(design) !== (savedTests ?? testsSnapshot({ tests: [] })),
  }), [design, savedModel, savedTests, dragging]);
}

/** True when anything is unsaved. */
export function useDirty(): boolean {
  const d = useDirtyParts();
  return d.model || d.tests;
}

const partsText = (d: { model: boolean; tests: boolean }) => [d.model && 'the model', d.tests && 'the tests'].filter(Boolean).join(' and ');
/** Unsaved changes: anything, or per part. */
export type Dirty = boolean | { model: boolean; tests: boolean };
/** Ask before unsaved changes (in the parts `what` replaces) are lost; true = go ahead. */
export async function confirmDiscard(dirty: Dirty, what: { model: boolean; tests: boolean } = { model: true, tests: true }): Promise<boolean> {
  const d = typeof dirty === 'boolean' ? { model: dirty, tests: dirty } : dirty;
  const lose = { model: d.model && what.model, tests: d.tests && what.tests };
  if (!lose.model && !lose.tests) return true;
  return ask(`Discard unsaved changes to ${partsText(lose)}?`, { text: 'They have not been saved or exported since the last change.', yes: 'Discard', danger: true });
}

const currentSnapshots = () => { const d = pickDesign(useApp.getState()); return { model: modelSnapshot(d), tests: testsSnapshot(d) }; };

/** File → New from car profile: a whole-car starting point (carProfiles.ts). */
export async function newFromProfile(id: string, dirty: boolean | { model: boolean; tests: boolean }): Promise<void> {
  // A car profile replaces the model only (like importing a model): the tests stay, with their saved state.
  if (await confirmDiscard(dirty, { model: true, tests: false })) takeProfile(id);
}
/** The same without asking (the console). */
export function takeProfile(id: string): void {
  const p = CAR_PROFILES.find((c) => c.id === id);
  if (!p) return;
  const s = useApp.getState();
  const d = { ...carProfileDesign(id), tests: s.tests };
  s.applyDesign(d, null, modelSnapshot(d), s.savedTests);
  useApp.getState().set('activeTestId', s.activeTestId && s.tests.some((t) => t.id === s.activeTestId) ? s.activeTestId : s.tests[0]?.id ?? null);
  resetHistory();
  useApp.getState().notify(`New ${p.label} (your tests kept): ${p.hint} Springs from a ride frequency, dampers from critical damping; every value is a starting point to edit.`);
}

/** The project is saved as `name`: marked so, said, and what waited for it (an import) goes on. */
function saved(name: string, snap: { model: string; tests: string }, where = ''): void {
  const s = useApp.getState();
  s.markSaved(name, snap.model, snap.tests);
  s.set('saveAsOpen', false);
  s.notify(`Saved “${name}” (model and tests)${where}.`);
  const next = afterSave;
  afterSave = null;
  next?.();
}
const why = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The project as its file's text, and what is saved with it (the design can change while a file is being written). */
const projectText = (name: string) => {
  const s = useApp.getState();
  return { text: JSON.stringify(serializeProject(pickDesign(s), name, { tests: true, base: s.opened }), null, 2), snap: currentSnapshots() };
};

/** Saved by name: in this browser, or (desktop) in the projects folder, replacing the one of that name. */
export async function saveAs(name: string): Promise<boolean> {
  const s = useApp.getState();
  if (isDesktop()) {
    try {
      const { text, snap } = projectText(name);
      const f = await call<OpenedFile>('project_save_named', { name, text, replace: true });
      setProjectFile(f);
      saved(f.name, snap, `: ${f.path}`);
      return true;
    } catch (e) { s.notify(`Could not save: ${why(e)}`, 'error'); return false; }
  }
  const file = serializeProject(pickDesign(s), name, { tests: true, base: s.opened });
  if (!saveLayout(file)) { s.notify('Could not save: browser storage is unavailable. Use Export instead.', 'error'); return false; }
  saved(name, currentSnapshots());
  return true;
}

/** File → Save: to the file (or the browser entry) it has, else *Save as*. */
export async function save(): Promise<void> {
  const s = useApp.getState();
  if (!isDesktop()) { if (!s.fileName) s.set('saveAsOpen', true); else if (!(await saveAs(s.fileName))) afterSave = null; return; }
  const path = projectPath(s.fileName);
  if (!path || !s.fileName) { await requestSaveAs(); return; }
  try {
    const { text, snap } = projectText(s.fileName);
    await call('project_write', { path, text });
    saved(s.fileName, snap);
  } catch (e) { afterSave = null; s.notify(`Could not save: ${why(e)}`, 'error'); }
}

/** File → Save as…: the system's window (desktop), or the page's own. */
export async function requestSaveAs(): Promise<void> {
  const s = useApp.getState();
  if (!isDesktop()) { s.set('saveAsOpen', true); return; }
  try {
    const f = await call<OpenedFile | null>('project_save_as', { name: s.fileName ?? 'My car', beside: projectPath(s.fileName) });
    if (!f) { afterSave = null; return; }
    const { text, snap } = projectText(f.name);
    await call('project_write', { path: f.path, text });
    setProjectFile(f);
    saved(f.name, snap, `: ${f.path}`);
  } catch (e) { afterSave = null; s.notify(`Could not save: ${why(e)}`, 'error'); }
}

/** A saved project's contents shown as the project. */
function show(name: string, data: unknown, path?: string): void {
  const s = useApp.getState();
  const r = importProject(data);
  s.applyDesign(r.design, name, modelSnapshot(r.design), testsSnapshot(r.design), r.base ?? 'keep');
  setProjectFile(path ? { path, name } : null);
  resetHistory();
  s.notify(r.warnings.length ? `Opened “${name}” with notes:\n${r.warnings.join('\n')}` : `Opened “${name}”.`, r.warnings.length ? 'warn' : 'info');
}

/** File → Recents: a saved project (savedProjects' `id`) opened. */
export async function openLayout(id: string, dirty: boolean | { model: boolean; tests: boolean }): Promise<void> {
  if (!await confirmDiscard(dirty)) return;
  const s = useApp.getState();
  try {
    const p = await readProject(id);
    if (!p) { s.notify(`“${id}” is no longer in Recents.`, 'error'); return; }
    show(p.name, p.data, p.path);
    if (!p.path) touchLayout(p.name);
  } catch (e) {
    s.notify(`Could not open “${id}”: ${why(e)}`, 'error');
  }
}

/** File → Open… (desktop): a project file picked in the system's window; saving goes back to it. */
export async function openFile(dirty: Dirty): Promise<void> {
  if (!await confirmDiscard(dirty)) return;
  try {
    const f = await call<OpenedFile | null>('project_open');
    if (f) show(f.name, JSON.parse(f.text), f.path);
  } catch (e) {
    useApp.getState().notify(`Could not open it: ${why(e)}`, 'error');
  }
}

/** A file given to you: downloaded (its name), or (desktop) saved where you say (its path; null: cancelled). */
export function download(data: unknown, filename: string): Promise<string | null> {
  return downloadBlob(new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' }), filename);
}

/** Round 25, Z4: a text file (CSV, a script) or bytes (a zip) downloaded under a safe name. */
export function downloadText(text: string, filename: string, type = 'text/plain'): Promise<string | null> {
  return downloadBlob(new Blob([text], { type }), filename);
}

export async function downloadBlob(blob: Blob, filename: string): Promise<string | null> {
  if (!isDesktop()) return browserDownload(blob, filename);
  try { return await exportBytes(blob, filename); } catch (e) { useApp.getState().notify(`Could not save “${filename}”: ${why(e)}`, 'error'); return null; }
}

function browserDownload(blob: Blob, filename: string): string {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.replace(/[\\/:*?"<>|]+/g, '_');
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return a.download;
}

/** Export model and tests, the model only, or the tests only. */
export async function exportParts(part: Part): Promise<boolean> {
  const s = useApp.getState();
  const name = s.fileName ?? 'Untitled layout';
  const d = pickDesign(s);
  const snap = currentSnapshots();
  if (part === 'tests') {
    const f = await download(serializeTests(d, name), `${name} tests.susp-tests.json`);
    if (!f) return false;
    s.markSaved(s.fileName, undefined, snap.tests);
    s.notify(`Exported ${d.tests.length} test(s) to “${f}”.`);
    return true;
  }
  const file = serializeProject(d, name, { tests: part === 'all', ...(part === 'all' ? { results: currentResults() } : {}), base: s.opened });
  const f = await download(file, `${name}${part === 'model' ? ' model' : ''}.susp.json`);
  if (!f) return false;
  s.markSaved(s.fileName, snap.model, part === 'all' ? snap.tests : undefined);
  s.notify(`Exported ${part === 'all' ? 'model and tests' : 'the model'} to “${f}” (file format v${file.formatVersion}, app ${file.appVersion}).`);
  return true;
}

/**
 * The name an imported file goes by (round 10, L5c): its file name — the user may have renamed it — less the
 * extensions and the suffix its export added; the name saved inside it when the file is still as exported
 * (download names can't hold some characters).
 */
export function importedName(fileName: string, saved: string): string {
  const base = fileName.replace(/\.susp(-tests)?\.json$/i, '').replace(/\.json$/i, '').trim();
  const asDownloaded = saved.replace(/[\\/:*?"<>|]+/g, '_');
  // (As exported: the model, the tests, or a snapshot taken at a time.)
  if (base.startsWith(asDownloaded) && /^( model| tests| snapshot \d{4}-\d\d-\d\d \d\d\.\d\d)?$/.test(base.slice(asDownloaded.length))) return saved;
  return base || saved;
}

/**
 * Import model and tests, the model only (keeps the current tests), or the tests only (replace the
 * current tests, or with `add` added after them — round 6). The user has already agreed (import prompt).
 */
export async function importParts(file: File, part: Part, add = false): Promise<void> {
  const s = useApp.getState();
  try {
    const data = JSON.parse(await file.text()) as unknown;
    if (part === 'tests') {
      const r = importTests(data);
      if (!r.tests.length) { s.notify(`No tests in ${file.name}.`, 'warn'); return; }
      const incoming = addedTests(add ? s.tests : [], r.tests).map((t) => ({ ...t, id: newTestId('test') }));
      s.updateTests((cur) => (add ? [...cur, ...incoming] : incoming));
      s.set('activeTestId', incoming[0]?.id ?? null);
      // Imported tests count as unsaved until saved / exported.
      s.markSaved(s.fileName, undefined, '');
      const how = add ? 'added after the current tests' : 'replacing the current tests';
      s.notify(r.warnings.length ? `Imported ${incoming.length} test(s), ${how}, with notes:\n${r.warnings.join('\n')}` : `Imported ${incoming.length} test(s), ${how}.`, r.warnings.length ? 'warn' : 'info');
      return;
    }
    const r = importProject(data);
    const name = importedName(file.name, r.name);
    const keepTests = part === 'model';
    const design = keepTests ? { ...r.design, tests: s.tests } : r.design;
    // Imported parts count as unsaved in this browser until saved; kept tests keep their saved state.
    s.applyDesign(design, name, null, keepTests ? s.savedTests : null, r.base ? { ...r.base, design: { ...r.base.design, tests: design.tests } } : 'keep');
    setProjectFile(null); // (Save asks where: not over the file that was open)
    resetHistory();
    s.notify(
      r.warnings.length ? `Imported “${name}” (${keepTests ? 'model only' : 'model and tests'}) with notes:\n${r.warnings.join('\n')}` : `Imported “${name}” (${keepTests ? 'model only, current tests kept' : 'model and tests'}). Save to add it to Recents.`,
      r.warnings.length ? 'warn' : 'info',
    );
  } catch (e) {
    s.notify(`Could not import ${file.name}: ${e instanceof Error ? e.message : String(e)}`, 'error');
  }
}

export async function exportSettings(): Promise<void> {
  const f = await download(exportSettingsFile(), 'Suspension Calculator settings.susp-settings.json');
  if (f) useApp.getState().notify(`Exported settings to “${f}”.`);
}

export async function importSettings(file: File): Promise<void> {
  try {
    const notes = applySettingsFile(JSON.parse(await file.text()));
    useApp.getState().notify(notes.length ? `Imported settings with notes:\n${notes.join('\n')}` : 'Imported settings.', notes.length ? 'warn' : 'info');
  } catch (e) {
    useApp.getState().notify(`Could not import ${file.name}: ${e instanceof Error ? e.message : String(e)}`, 'error');
  }
}
