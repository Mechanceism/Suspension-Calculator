/**
 * Round 35, T6: a newer version of the desktop app. Looked for once a day when the app opens (quietly) and from
 * File → *Check for updates…*; installed only when you say so. The update is signed: the app takes no other.
 */
import { create } from 'zustand';
import { check, type Update } from '@tauri-apps/plugin-updater';
import { relaunch } from '@tauri-apps/plugin-process';
import { isDesktop } from './desktop';
import { useApp } from '../store';
import { useDirty } from '../fileActions';

const LAST = 'susp.updateLooked';
const useUpdate = create<{ update: Update | null; done: number; total: number; busy: boolean; error: string | null }>(() => ({ update: null, done: 0, total: 0, busy: false, error: null }));

/** Looks for a newer version; `asked`: from the menu, so the answer is said even when there is none. */
export async function checkForUpdate(asked = false): Promise<void> {
  if (!isDesktop()) return;
  try {
    const update = await check({ timeout: 15000 });
    try { localStorage.setItem(LAST, new Date().toISOString()); } catch { /* not kept */ }
    if (update) useUpdate.setState({ update, done: 0, total: 0, busy: false, error: null });
    else if (asked) useApp.getState().notify('You have the newest version.');
  } catch (e) {
    const text = e instanceof Error ? e.message : String(e);
    if (asked) useApp.getState().notify(/release JSON/i.test(text) ? 'No newer version was found (none is published, or there is no internet connection).' : `Couldn’t look for updates: ${text}`, 'warn');
  }
}

/** When the app opens: at most once a day. */
export function checkForUpdateDaily(now = Date.now()): void {
  if (!isDesktop()) return;
  let last = 0;
  try { last = Date.parse(localStorage.getItem(LAST) ?? '') || 0; } catch { /* (look) */ }
  if (now - last > 24 * 3600e3) void checkForUpdate();
}

export function UpdateDialog() {
  const { update, done, total, busy, error } = useUpdate();
  const dirty = useDirty();
  if (!update) return null;
  const install = async () => {
    useUpdate.setState({ busy: true, error: null });
    try {
      await update.downloadAndInstall((e) => {
        if (e.event === 'Started') useUpdate.setState({ total: e.data.contentLength ?? 0, done: 0 });
        else if (e.event === 'Progress') useUpdate.setState((s) => ({ done: s.done + e.data.chunkLength }));
      });
      await relaunch();
    } catch (e) { useUpdate.setState({ busy: false, error: e instanceof Error ? e.message : String(e) }); }
  };
  const mb = (n: number) => (n / 1e6).toFixed(0);
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label="Update">
        <h3>Version {update.version} is available</h3>
        <p>You have {update.currentVersion}. The app closes, installs it and opens again.</p>
        {update.body && <p className="hint" style={{ whiteSpace: 'pre-wrap' }}>{update.body}</p>}
        {dirty && <p className="warn-text">You have unsaved changes: save them first.</p>}
        {busy && <p role="status">{total ? `Downloading: ${mb(done)} of ${mb(total)} MB` : 'Downloading…'}</p>}
        {error && <p className="warn-text" role="alert">{error}</p>}
        <div className="modal-actions">
          <button disabled={busy} onClick={() => useUpdate.setState({ update: null })}>Later</button>
          <button className="primary" disabled={busy || dirty} onClick={() => { void install(); }}>Update now</button>
        </div>
      </div>
    </div>
  );
}
