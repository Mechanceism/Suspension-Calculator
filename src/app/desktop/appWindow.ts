/** Round 35: the desktop app's own window: its title, and asking before it closes with unsaved changes. */
import { getCurrentWindow } from '@tauri-apps/api/window';
import { ask } from '../ask';
import { isDesktop } from './desktop';

export function showTitle(name: string | null, dirty: boolean): void {
  if (!isDesktop()) return;
  void getCurrentWindow().setTitle(`${name ?? 'Untitled'}${dirty ? ' •' : ''} – Suspension Calculator`).catch(() => undefined);
}

/** Closing the window asks when `dirty()` says so. (A page's own warning isn't shown for a window's ✕.) */
export function closeAsks(dirty: () => boolean): (() => void) | undefined {
  if (!isDesktop()) return undefined;
  let asking = false;
  const off = getCurrentWindow().onCloseRequested(async (e) => {
    if (!dirty()) return;
    if (asking) { e.preventDefault(); return; }
    asking = true;
    const go = await ask('Close without saving?', { text: 'The changes since the last save are lost.', yes: 'Close', no: 'Keep working', danger: true });
    asking = false;
    if (!go) e.preventDefault();
  });
  return () => { void off.then((f) => f()); };
}
