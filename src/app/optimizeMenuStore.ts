/**
 * Round 6 (H3), round 7, round 38 (U4): the optimizers live in the Optimize tab — which one it shows: the active corner
 * design's, the whole car's, or the tests'. (Its window, *Optimize* in the Window menu, shows the same beside the other
 * tabs.)
 */
import { create } from 'zustand';
import { useApp } from './store';

export type OptimizeMenuTab = 'corner' | 'vehicle' | 'tests';
export const useOptimizeMenu = create<{ tab: OptimizeMenuTab }>(() => ({ tab: 'vehicle' }));

/** The Optimize tab at an optimizer (from a page's link); with `section`, scrolled to that section (its element id) and opened. */
export function openOptimizeSettings(tab: OptimizeMenuTab, section?: string) {
  useOptimizeMenu.setState({ tab });
  if (useApp.getState().workspace !== 'optimize') useApp.getState().set('workspace', 'optimize');
  if (!section || typeof document === 'undefined') return;
  // After the tab has rendered.
  setTimeout(() => {
    const el = document.getElementById(section);
    if (!el) return;
    if (el instanceof HTMLDetailsElement) el.open = true;
    el.scrollIntoView({ block: 'start', behavior: 'smooth' });
  }, 50);
}
