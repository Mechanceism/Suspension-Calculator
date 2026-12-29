/**
 * Round 6 (H3), round 7: the optimizers live in the Optimize menu in the top bar — their run buttons, results and
 * settings in one place (the Tests page keeps its own run, with the menu's settings). Which optimizer it shows (the
 * whole car's — Vehicle and Tests — or the active corner design's); round 38: open or not is its window's
 * (windows/windowStore.ts).
 */
import { create } from 'zustand';
import type { Workspace } from './store';
import { useWindows, winShown, openWindow, closeWindow } from './windows/windowStore';

export type OptimizeMenuTab = 'vehicle' | 'corner';
export const useOptimizeMenu = create<{ tab: OptimizeMenuTab; from?: Workspace }>(() => ({ tab: 'vehicle' }));

/** Open the Optimize window at a tab (from a page's "Settings…" link); with `section`, scrolled to that section (its
 * element id) and opened. */
export function openOptimizeSettings(tab: OptimizeMenuTab, section?: string) {
  useOptimizeMenu.setState({ tab });
  openWindow('optimize');
  if (!section || typeof document === 'undefined') return;
  // After the window has rendered.
  setTimeout(() => {
    const el = document.getElementById(section);
    if (!el) return;
    if (el instanceof HTMLDetailsElement) el.open = true;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, 50);
}

/** The window's own button: it opens at the tab for the page you are on (Corner → the corner's, any other → the whole
 * car's); a tab picked by hand is kept until the page changes. */
export function toggleOptimizeMenu(workspace: Workspace) {
  if (winShown(useWindows.getState(), 'optimize')) { closeWindow('optimize'); return; }
  const m = useOptimizeMenu.getState();
  const tab = m.from === workspace ? m.tab : workspace === 'corner' ? 'corner' : 'vehicle';
  useOptimizeMenu.setState({ tab, from: workspace });
  openWindow('optimize');
}
