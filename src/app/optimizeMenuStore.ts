/**
 * Round 6 (H3): the optimizer's settings live in one place — the Optimize menu in the top bar — and the Corner,
 * Vehicle and Tests pages keep only their run buttons. The menu's state: open or not, and which optimizer's
 * settings it shows (the whole car's — Vehicle and Tests — or the active corner design's).
 */
import { create } from 'zustand';

export type OptimizeMenuTab = 'vehicle' | 'corner';
export const useOptimizeMenu = create<{ open: boolean; tab: OptimizeMenuTab }>(() => ({ open: false, tab: 'vehicle' }));

/** Open the Optimize menu at a tab (from a page's "Settings…" link). */
export function openOptimizeSettings(tab: OptimizeMenuTab) {
  useOptimizeMenu.setState({ open: true, tab });
}
