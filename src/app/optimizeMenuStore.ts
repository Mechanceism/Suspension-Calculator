/**
 * Round 6 (H3), round 7: the optimizers live in the Optimize menu in the top bar — their run buttons, results and
 * settings in one place (the Tests page keeps its own run, with the menu's settings). The menu's state: open or not,
 * and which optimizer it shows (the whole car's — Vehicle and Tests — or the active corner design's).
 */
import { create } from 'zustand';
import type { Workspace } from './store';

export type OptimizeMenuTab = 'vehicle' | 'corner';
export const useOptimizeMenu = create<{ open: boolean; tab: OptimizeMenuTab; from?: Workspace }>(() => ({ open: false, tab: 'vehicle' }));

/** Open the Optimize menu at a tab (from a page's "Settings…" link); with `section`, scrolled to that section (its
 * element id) and opened. */
export function openOptimizeSettings(tab: OptimizeMenuTab, section?: string) {
  useOptimizeMenu.setState({ open: true, tab });
  if (!section || typeof document === 'undefined') return;
  // After the menu has rendered.
  setTimeout(() => {
    const el = document.getElementById(section);
    if (!el) return;
    if (el instanceof HTMLDetailsElement) el.open = true;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, 50);
}

/** The menu's own button: it opens at the tab for the page you are on (Corner → the corner's, any other → the whole
 * car's); a tab picked by hand is kept until the page changes. */
export function toggleOptimizeMenu(workspace: Workspace) {
  const m = useOptimizeMenu.getState();
  if (m.open) { useOptimizeMenu.setState({ open: false }); return; }
  const tab = m.from === workspace ? m.tab : workspace === 'corner' ? 'corner' : 'vehicle';
  useOptimizeMenu.setState({ open: true, tab, from: workspace });
}
