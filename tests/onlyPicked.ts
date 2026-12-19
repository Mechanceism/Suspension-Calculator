/**
 * Round 18, S1: every unlocked coordinate is free now. Tests written when only the picked coordinates (those with a
 * stored range) were free keep their meaning through this: every other point axis (and custom-linkage joint point)
 * is locked.
 */
import { activePointKeys, layoutOf, mergedCorners, type AppState } from '../src/app/store';
import { designRoots, vehVarKey, varKey, customVarKey } from '../src/app/optimizer';
import { lockKeys } from '../src/app/locks';

export function onlyPicked<T extends object>(s: T, which: 'vehicle' | 'corner' | 'both' = 'both'): T {
  const st = s as unknown as AppState;
  const all = mergedCorners(st);
  const locks: Record<string, true> = { ...st.locks };
  const veh = which === 'corner' ? {} : st.vehicleOptimizer.ranges;
  for (const { root } of designRoots(st)) {
    const g = all[root].geom;
    const corner = which === 'vehicle' ? {} : st.optimizer?.[root]?.ranges ?? {};
    for (const k of activePointKeys(g.kind, layoutOf(g), g.steerMechanism, g.steeredAxle)) for (const a of [0, 1, 2] as const) {
      if (veh[vehVarKey(root, k, a)] || corner[varKey(k, a)]) continue;
      locks[lockKeys.point(root, k, a)] = true;
    }
    for (const j of g.kind === 'custom' ? g.custom?.joints ?? [] : []) for (const w of ['p', 'q'] as const) for (const a of [0, 1, 2] as const) {
      if (!corner[customVarKey(j.id, w, a)]) locks[lockKeys.custom(root, j.id, w, a)] = true;
    }
  }
  return { ...s, locks } as T;
}

/** The app store's state with only its picked coordinates free (for tests that drive `useApp`). */
export function storeOnlyPicked(useApp: { getState: () => AppState; setState: (p: Partial<AppState>) => void }, which: 'vehicle' | 'corner' | 'both' = 'both'): void {
  useApp.setState({ locks: onlyPicked(useApp.getState(), which).locks });
}
