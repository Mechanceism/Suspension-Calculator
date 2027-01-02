/**
 * Round 47, B2: the data folder in the desktop app (src-tauri/src/data.rs; the user: an update or an uninstall must never
 * take the user's data, and the app moves the folder itself when asked). The projects, snapshots and the design library
 * were files there already; now the app-wide settings are too (`Settings\settings.json`): what the window's storage keeps
 * (units, profiles, view pins, character ranges, the optimizer's settings, the start screen …) is written there as it
 * changes, and read back when the window's storage was wiped (a reinstall that took the app's data).
 */
import { create } from 'zustand';
import { call, isDesktop } from './desktop';
import { ask } from '../ask';

export interface DataFolder { folder: string; usual: string; chosen: boolean; exists: boolean; projects: number; library: number; bytes: number; settings: boolean }
export interface Moved { from: string; folder: string; files: number; left: number }

/** The browser version's own project list (files in the app) and the mark below: not settings. */
const BROWSER_PROJECTS = 'suspension-calculator:library:v1';
/** Set once this window's storage has the data folder's settings (missing: it was wiped, or this is the first start). */
export const SEEN = 'susp.dataFolderSeen';

type Kept = Pick<Storage, 'length' | 'key' | 'getItem' | 'setItem'>;
/** A key of the app's settings (what the browser version keeps as well, carry.ts). */
export const isSetting = (k: string): boolean => /^susp/.test(k) && k !== BROWSER_PROJECTS && k !== SEEN;
/** The settings the window's storage holds, by key (sorted, so the same settings give the same text). */
export function settingsOf(store: Kept): Record<string, string> {
  const out: Record<string, string> = {};
  const keys: string[] = [];
  for (let i = 0; i < store.length; i++) { const k = store.key(i); if (k !== null && isSetting(k)) keys.push(k); }
  for (const k of keys.sort()) { const v = store.getItem(k); if (v !== null) out[k] = v; }
  return out;
}
/** Settings from the folder put in the window's storage (only the app's keys); how many. */
export function applySettings(store: Kept, text: string): number {
  const kept = JSON.parse(text) as { settings?: Record<string, unknown> };
  let n = 0;
  for (const [k, v] of Object.entries(kept.settings ?? {})) if (isSetting(k) && typeof v === 'string') { store.setItem(k, v); n++; }
  return n;
}
export const settingsText = (store: Kept): string => JSON.stringify({ format: 'suspension-calculator-settings', settings: settingsOf(store) }, null, 1);

export const useDataFolder = create<{ at: DataFolder | null; busy: string | null; said: string | null; error: string | null }>(() => ({ at: null, busy: null, said: null, error: null }));

/**
 * Before the app's modules load (they read their settings as they load): the window's storage wiped, or a new start, and
 * the folder has settings: they're put back.
 */
export async function restoreSettings(): Promise<void> {
  if (!isDesktop()) return;
  try {
    if (localStorage.getItem(SEEN) !== null) return;
    const text = await call<string | null>('settings_read');
    if (text) applySettings(localStorage, text);
    localStorage.setItem(SEEN, '1');
  } catch { /* (no folder yet, or unreadable: the app starts with what it has) */ }
}

let last = '';
let timer: ReturnType<typeof setInterval> | null = null;
/** The settings written to the folder when they changed (checked every few seconds, and as the window closes). */
async function mirror() {
  // (Storage cleared while the app runs: its mark went too. The folder's settings are kept, not replaced by nothing.)
  if (localStorage.getItem(SEEN) === null) return;
  const text = settingsText(localStorage);
  if (text === last) return;
  try { await call('settings_write', { text }); last = text; } catch (e) { useDataFolder.setState({ error: e instanceof Error ? e.message : String(e) }); }
}
const refresh = async () => { useDataFolder.setState({ at: await call<DataFolder>('data_folder') }); };

/** First start: where to keep it (a folder already there, such as after a reinstall, is used without asking). */
async function firstStart(at: DataFolder): Promise<void> {
  if (at.chosen) return;
  if (at.exists) { await call('data_use', { pick: false }); return; }
  const usual = await ask('Where should the app keep your data?', {
    text: `Your projects, snapshots, the design library and your settings go in one folder of yours. It stays if the app is updated or uninstalled, and you can move it later (File → Data folder…).\n\nSuggested: ${at.usual}`,
    yes: 'Use this folder', no: 'Choose another…',
  });
  const set = await call<DataFolder>('data_use', { pick: !usual });
  if (!set.chosen) await call('data_use', { pick: false });
}

/** As the app starts (desktop): the folder set up, asked the first time, and its settings kept up to date. */
export async function setUpDataFolder(): Promise<void> {
  if (!isDesktop()) return;
  try {
    await firstStart(await call<DataFolder>('data_folder'));
    await refresh();
    await mirror();
    timer ??= setInterval(() => { void mirror(); }, 3000);
    window.addEventListener('pagehide', () => { void mirror(); });
  } catch (e) { useDataFolder.setState({ error: e instanceof Error ? e.message : String(e) }); }
}

/** `p` with the folder `from` at its start replaced by `to` (case ignored, as Windows does); null: not in it. */
export function rebasedPath(p: string, from: string, to: string): string | null {
  const norm = (s: string) => s.replace(/\//g, '\\').replace(/\\+$/, '');
  const [a, f] = [norm(p), norm(from)];
  if (a.toLowerCase() !== f.toLowerCase() && !a.toLowerCase().startsWith(`${f.toLowerCase()}\\`)) return null;
  return norm(to) + a.slice(f.length);
}

export const openDataFolder = () => call('data_open').catch((e: unknown) => useDataFolder.setState({ error: e instanceof Error ? e.message : String(e) }));

/** *Move to…*: where asked; every file copied and checked, then the app uses the copies and the originals are removed. */
export async function moveDataFolder(after: (m: Moved) => void | Promise<void>): Promise<void> {
  useDataFolder.setState({ busy: 'Moving: copying every file and checking each against the original…', said: null, error: null });
  try {
    await mirror();
    const m = await call<Moved | null>('data_move');
    if (m) {
      await after(m);
      useDataFolder.setState({ said: `Moved ${m.files} file${m.files === 1 ? '' : 's'} to ${m.folder}.${m.left ? ` ${m.left} of the old ones couldn’t be removed (in use): they’re still in ${m.from}, the app uses the copies.` : ''}` });
    }
    await refresh();
  } catch (e) { useDataFolder.setState({ error: e instanceof Error ? e.message : String(e) }); }
  useDataFolder.setState({ busy: null });
}

/**
 * *Use another folder*: one picked (a data folder moved before, or on another drive), used as it is. Its settings are put
 * in the window's storage; true when the folder changed (the page then starts again with them).
 */
export async function useAnotherDataFolder(): Promise<boolean> {
  useDataFolder.setState({ busy: 'Choosing…', said: null, error: null });
  try {
    await mirror();
    const before = useDataFolder.getState().at?.folder ?? null;
    const at = await call<DataFolder>('data_use', { pick: true });
    useDataFolder.setState({ at });
    if (at.folder === before) return false;
    const text = await call<string | null>('settings_read');
    if (text) applySettings(localStorage, text);
    last = '';
    return true;
  } catch (e) { useDataFolder.setState({ error: e instanceof Error ? e.message : String(e) }); return false; } finally { useDataFolder.setState({ busy: null }); }
}
