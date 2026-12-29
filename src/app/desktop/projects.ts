/**
 * Round 35, T2: the projects you saved — in the desktop app files (`<name>.susp.json`, in Documents\Suspension Calculator
 * or wherever you put them), in the browser version entries in the browser's storage (library.ts). The File menu and the
 * console see the same list either way.
 */
import { create } from 'zustand';
import { call, isDesktop } from './desktop';
import { getLayout, listLayouts, removeLayout } from '../library';

/** A saved project: `id` is its file's path (desktop) or its name (browser). */
export interface SavedProject { id: string; name: string; savedAt: string; usedAt: string }
export interface OpenedFile { path: string; name: string; text: string }

/** The file the project shown was opened from or saved to (desktop); null: not a file yet. */
export const useProjectFile = create<{ path: string | null; name: string | null }>(() => ({ path: null, name: null }));
export const setProjectFile = (f: { path: string; name: string } | null) => useProjectFile.setState({ path: f?.path ?? null, name: f?.name ?? null });
/** Its path, if the project still goes by that name (a new or imported project isn't that file). */
export const projectPath = (fileName: string | null): string | null => {
  const f = useProjectFile.getState();
  return f.path && f.name === fileName ? f.path : null;
};

const iso = (ms: number) => (ms > 0 ? new Date(ms).toISOString() : '');

/** The saved projects, last used first. */
export async function savedProjects(): Promise<SavedProject[]> {
  if (!isDesktop()) return listLayouts().map((e) => ({ id: e.name, name: e.name, savedAt: e.savedAt, usedAt: e.usedAt }));
  const list = await call<{ path: string; name: string; saved: number; used: number }[]>('projects_list');
  return list.sort((a, b) => Math.max(b.used, b.saved) - Math.max(a.used, a.saved)).map((e) => ({ id: e.path, name: e.name, savedAt: iso(e.saved), usedAt: iso(e.used) }));
}

/** A saved project's contents (the file's JSON); null when it is gone (browser). */
export async function readProject(id: string): Promise<{ name: string; data: unknown; path?: string } | null> {
  if (!isDesktop()) { const e = getLayout(id); return e ? { name: e.name, data: e.data } : null; }
  const f = await call<OpenedFile>('project_read', { path: id });
  return { name: f.name, data: JSON.parse(f.text) as unknown, path: f.path };
}

/** Off the list: the browser's entry is deleted, a file stays where it is. */
export async function forgetProject(id: string): Promise<void> {
  if (isDesktop()) await call('project_forget', { path: id }); else removeLayout(id);
}

/** Bytes to a file you pick (desktop); null when cancelled. */
export async function exportBytes(blob: Blob, name: string): Promise<string | null> {
  return call<string | null>('export_save', new Uint8Array(await blob.arrayBuffer()), { name: encodeURIComponent(name) });
}
