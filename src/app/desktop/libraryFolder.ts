/**
 * Round 42, G10: the design library's folder in the desktop app (src-tauri/src/library.rs). Asked at first use: kept if the
 * app is uninstalled (Documents\Suspension Calculator\Library, or a folder picked) or with the app's data. Each batch of
 * drives is written there as a file; when the window's storage is empty (after a reinstall) they're read back; a folder
 * newly set gets the whole library at once.
 */
import { create } from 'zustand';
import { call, isDesktop } from './desktop';
import { ask } from '../ask';
import { importLibrary, libraryBytes, libraryMirror, libraryRecords, useLibrary, type DesignRecord } from '../designLibrary';

export interface LibraryFolder { folder: string | null; keep: boolean; kept: string; withApp: string; files: number; bytes: number }
export const useLibraryFolder = create<{ at: LibraryFolder | null; error: string | null }>(() => ({ at: null, error: null }));
/** The folder that has the whole library (set when a folder is newly used, so it gets all of it once). */
const FULL = 'susp.libraryFolderFull';

const write = async (records: readonly DesignRecord[]) => {
  if (!useLibraryFolder.getState().at?.folder || !records.length) return;
  const blob = await libraryBytes(records);
  await call('library_write', new Uint8Array(await blob.arrayBuffer()));
  useLibraryFolder.setState({ at: await call<LibraryFolder>('library_folder') });
};
/** The whole library written to the folder once (a folder newly set). */
async function fillFolder(at: LibraryFolder) {
  if (!at.folder) return;
  let full = '';
  try { full = localStorage.getItem(FULL) ?? ''; } catch { /* (none) */ }
  if (full === at.folder) return;
  const all = await libraryRecords();
  if (all.length) await write(all);
  try { localStorage.setItem(FULL, at.folder); } catch { /* (not kept: it is written again next time) */ }
}
/** The folder's files read into the window's storage (it was empty: a reinstall, another computer's folder). */
async function readBack(at: LibraryFolder) {
  if (!at.folder || !at.files || useLibrary.getState().count) return;
  for (const name of await call<string[]>('library_files')) {
    const bytes = await call<ArrayBuffer>('library_file', { name });
    await importLibrary(new Blob([bytes]), { own: true, mirror: false });
  }
  try { localStorage.setItem(FULL, at.folder); } catch { /* (none) */ }
}
/** First use: where to keep it (two questions), then the folder set up. */
async function firstUse(): Promise<LibraryFolder> {
  const keep = await ask('Keep the design library if the app is uninstalled?', {
    text: 'The design library keeps every design the tests drive (rejected tries too) with its times, for every project: designs driven before aren’t driven again, and later the map and the learned model use them. It can grow to hundreds of MB.\n\nKeep it: in a folder of yours, left alone when the app is uninstalled. Or keep it with the app’s own data, taken away with it.',
    yes: 'Keep it', no: 'With the app',
  });
  if (!keep) return call<LibraryFolder>('library_set', { keep: false, pick: false });
  const at = await call<LibraryFolder>('library_folder');
  const usual = await ask('Where should it be kept?', { text: `Suggested: ${at.kept}`, yes: 'Use this folder', no: 'Choose another…' });
  const set = await call<LibraryFolder>('library_set', { keep: true, pick: !usual });
  return set.folder ? set : call<LibraryFolder>('library_set', { keep: true, pick: false });
}
let asking: Promise<LibraryFolder> | null = null;
/** A batch of drives kept: written to the folder; the first time, where it goes is asked first (then it gets them all). */
async function mirror(records: readonly DesignRecord[]) {
  try {
    if (useLibraryFolder.getState().at?.folder) return await write(records);
    asking ??= firstUse();
    const at = await asking;
    useLibraryFolder.setState({ at, error: null });
    await fillFolder(at);
  } catch (e) { useLibraryFolder.setState({ error: e instanceof Error ? e.message : String(e) }); }
}
/** Set up as the app starts (after the library is open): the folder's files read back if the window's storage lost them. */
export async function setUpLibraryFolder(): Promise<void> {
  if (!isDesktop()) return;
  libraryMirror.write = mirror;
  try {
    const at = await call<LibraryFolder>('library_folder');
    useLibraryFolder.setState({ at, error: null });
    if (!at.folder) return; // (asked at the first drive kept)
    await readBack(at);
    await fillFolder(await call<LibraryFolder>('library_folder'));
  } catch (e) { useLibraryFolder.setState({ error: e instanceof Error ? e.message : String(e) }); }
}
/** Another folder (the Results tab): kept (Documents, or `pick`ed) or with the app; it then gets the whole library. */
export async function moveLibraryFolder(keep: boolean, pick: boolean): Promise<void> {
  try {
    const at = await call<LibraryFolder>('library_set', { keep, pick });
    useLibraryFolder.setState({ at, error: null });
    await fillFolder(at);
  } catch (e) { useLibraryFolder.setState({ error: e instanceof Error ? e.message : String(e) }); }
}
