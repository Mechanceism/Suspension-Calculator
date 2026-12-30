/**
 * Round 39 (the user: "The optimize button on the right window needs to be more clear since there are multiple
 * optimizes that it could be"): under every optimizer's run button, what it works with — the goals and the limits that
 * are on, each opening its list.
 */
import { useApp, rootOf } from '../store';
import type { CornerId } from '../../core/vehicle/vehicle';
import { BOUND_KINDS, BOUND_META } from '../../core/optimize/vehicle';
import { cornerKindOf, isScoped, metaOf, rowCorners, rowCovers, scopeText, type GoalRow } from '../goalList';
import { setOptimizeTopic, type OptimizeMenuTab } from '../optimizeMenuStore';
import { openWindow } from '../windows/windowStore';

/** Names in a list, the rest counted. */
export const named = (names: string[], most = 6): string => (names.length <= most ? names.join(', ') : `${names.slice(0, most - 1).join(', ')} and ${names.length - most + 1} more`);
const goalName = (r: GoalRow) => `${metaOf(r.kind).short}${isScoped(r.kind) && rowCorners(r).length < 4 ? ` (${scopeText(r)})` : ''}`;

export function RunWith({ tab, root, rules }: { tab: OptimizeMenuTab; root?: CornerId; /** Also the tests' own rules. */ rules?: string }) {
  const rows = useApp((s) => s.vehicleOptimizer.goals);
  const bounds = useApp((s) => s.vehicleOptimizer.bounds);
  const links = useApp((s) => s.links);
  const mine = rows.filter((r) => r.on && (tab !== 'corner' || (cornerKindOf(r.kind) && (['FL', 'FR', 'RL', 'RR'] as const).some((id) => rootOf(id, links) === root && rowCovers(r, id))))
    && !(tab === 'tests' && ['testPass', 'testReserve', 'testTime'].includes(r.kind)));
  const goals = [...(rules ? [rules] : []), ...mine.map(goalName)];
  const limits = BOUND_KINDS.filter((k) => bounds[k].on).map((k) => BOUND_META[k].label);
  const open = (topic: 'goals' | 'limits') => { setOptimizeTopic(tab, topic); openWindow('inputs'); };
  return (
    <dl className="run-with small-text">
      <dt><button className="link-btn" onClick={() => open('goals')} title="Show the goals">Goals</button></dt><dd>{goals.length ? named(goals) : <span className="warn-text">none: turn one on</span>}</dd>
      {tab !== 'corner' && <><dt><button className="link-btn" onClick={() => open('limits')} title="Show the limits">Limits</button></dt><dd>{limits.length ? named(limits) : 'none'}</dd></>}
    </dl>
  );
}
