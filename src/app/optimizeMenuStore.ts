/**
 * Round 6 (H3), round 7, round 38 (U4): the optimizers live in the Optimize tab — which one it shows: the active corner
 * design's, the whole car's, or the tests'. (Its window, *Optimize* in the Window menu, shows the same beside the other
 * tabs.)
 */
import { create } from 'zustand';
import { useApp } from './store';

export type OptimizeMenuTab = 'corner' | 'vehicle' | 'tests';
/** Round 38, step 3: what the optimizer shown works with, one topic at a time. */
export type OptimizeTopic = 'loop' | 'rates' | 'goals' | 'cases' | 'limits' | 'search';
export const useOptimizeMenu = create<{ tab: OptimizeMenuTab; topic: Record<OptimizeMenuTab, OptimizeTopic> }>(() => ({
  tab: 'vehicle', topic: { corner: 'goals', vehicle: 'goals', tests: 'loop' },
}));
/**
 * Round 39, O6: what the Optimize tab's middle shows — the goal or limit clicked (`picked`: its list and row; null: the
 * first one on), or, off, the 3D view.
 */
export type PickedRow = { list: 'goals' | 'limits'; id: string };
export const useGoalView = create<{ on: boolean; picked: PickedRow | null }>(() => ({ on: true, picked: null }));
export const showGoalView = (on: boolean) => useGoalView.setState({ on });
export const pickRow = (list: PickedRow['list'], id: string) => useGoalView.setState({ on: true, picked: { list, id } });

export const setOptimizeTopic = (tab: OptimizeMenuTab, topic: OptimizeTopic) => useOptimizeMenu.setState((s) => ({ topic: { ...s.topic, [tab]: topic } }));

/** The Optimize tab at an optimizer (from a page's link), and at a topic of it. */
export function openOptimizeSettings(tab: OptimizeMenuTab, topic?: OptimizeTopic) {
  useOptimizeMenu.setState({ tab });
  if (topic) setOptimizeTopic(tab, topic);
  if (useApp.getState().workspace !== 'optimize') useApp.getState().set('workspace', 'optimize');
}
