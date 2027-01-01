/**
 * Round 39 (the user: "The optimize button on the right window needs to be more clear since there are multiple
 * optimizes that it could be"): under every optimizer's run button, what it works with — the goals and the limits that
 * are on, each opening its list.
 */
import { useApp, rootOf } from '../store';
import type { CornerId } from '../../core/vehicle/vehicle';
import { cornerKindOf, isScoped, metaOf, rowCorners, rowCovers, scopeText, TEST_KINDS, type GoalRow } from '../goalList';
import { testsOfSource } from '../tests';
import { cornerLimitKind, limitName, rowBlocks, type LimitRow } from '../limitList';
import { setOptimizeTopic, type OptimizeMenuTab } from '../optimizeMenuStore';
import { openWindow } from '../windows/windowStore';

/** Names in a list, the rest counted. */
export const named = (names: string[], most = 6): string => (names.length <= most ? names.join(', ') : `${names.slice(0, most - 1).join(', ')} and ${names.length - most + 1} more`);
const goalName = (r: GoalRow) => `${metaOf(r.kind).short}${isScoped(r.kind) && rowCorners(r).length < 4 ? ` (${scopeText(r)})` : ''}`;

export function RunWith({ tab, root, rules }: { tab: OptimizeMenuTab; root?: CornerId; /** Also the tests' own rules. */ rules?: string }) {
  const rows = useApp((s) => s.vehicleOptimizer.goals);
  const list = useApp((s) => s.vehicleOptimizer.limits);
  const links = useApp((s) => s.links);
  const here = (r: GoalRow | LimitRow, kind: unknown) => r.on && (tab !== 'corner' || (!!kind && (['FL', 'FR', 'RL', 'RR'] as const).some((id) => rootOf(id, links) === root && rowCovers(r, id))));
  const fixed = useApp((s) => !s.vehicleOptimizer.caseSource || (s.vehicleOptimizer.caseSource !== 'all' && !testsOfSource(s.tests, s.vehicleOptimizer.caseSource).length));
  const out = rowBlocks(rows, list, (id) => rootOf(id, links));
  const mine = rows.filter((r) => here(r, cornerKindOf(r.kind))
    // (The pass rules are said as such; on fixed load cases the tests' goals aren't used.)
    && !(tab === 'tests' ? r.kind === 'testPass' : fixed && TEST_KINDS.includes(r.kind)));
  const held = list.filter((l) => here(l, cornerLimitKind(l.kind)) && !(tab === 'vehicle' && l.kind === 'testTime'));
  const goals = [...(rules ? [rules] : []), ...mine.filter((r) => !out.has(r.id)).map(goalName)];
  const limits = held.filter((l) => !out.has(l.id)).map(limitName);
  const left = [...mine.filter((r) => out.has(r.id)).map((r) => ({ id: r.id, topic: 'goals' as const, name: goalName(r) })), ...held.filter((l) => out.has(l.id)).map((l) => ({ id: l.id, topic: 'limits' as const, name: `limit ${limitName(l)}` }))];
  const open = (topic: 'goals' | 'limits') => { setOptimizeTopic(tab, topic); openWindow('inputs'); };
  return (
    <dl className="run-with small-text">
      <dt><button className="link-btn" onClick={() => open('goals')} title="Show the goals">Goals</button></dt><dd>{goals.length ? named(goals) : <span className="warn-text">none: turn one on</span>}</dd>
      <dt><button className="link-btn" onClick={() => open('limits')} title="Show the limits">Limits</button></dt><dd>{limits.length ? named(limits) : 'none'}</dd>
      {left.length > 0 && <><dt className="warn-text">Left out</dt><dd>{left.map((l, i) => <span key={l.id}>{i ? ', ' : ''}<button className="link-btn warn-text" title={out.get(l.id)} onClick={() => open(l.topic)}>⛔ {l.name}</button></span>)}</dd></>}
    </dl>
  );
}
