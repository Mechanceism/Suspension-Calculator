/**
 * Design → One corner: its results, all in one list or a topic at a time, the pinned ones over them (round 38, step 3;
 * the curves are a window of their own).
 */
import type { Model } from '../useModel';
import { useApp } from '../store';
import { cornerResultRows, type ResultRow } from '../resultRows';
import { useResultsTopic, type CornerResultTopic } from '../resultsTopic';
import { SteeringReadout } from './SteeringPanel';
import { PinnedResults, ResultTable } from './ResultRows';
import { Section } from './FieldRows';
import { Topics, type Topic } from './Topics';

const STATUS_TEXT: Record<string, string> = {
  converged: 'Solved',
  'under-constrained': 'Under-constrained',
  singular: 'Near toggle / singular',
  'not-converged': 'Cannot reach position',
};
const SPRING_STATUS: Record<string, string> = { 'droop-limit': 'At droop limit', 'bump-limit': 'At bump limit' };
const STRENGTH_HINT = 'Each part\u2019s rating as the tests\u2019 part check (its largest force over the 1-2-3 design cases \u00d7 4.5 \u00f7 3) over its force per newton of tire force its worst way, at the design height. 1\u00d7 = this corner\u2019s static load.';

export function Readout({ model }: { model: Model }) {
  const damper = useApp((s) => s.damper);
  const topic = useResultsTopic((s) => s.corner);
  const cur = model.current;
  if (!cur) return <section className="panel"><h2>Characteristics</h2><p className="muted">{model.error ?? 'No solution'}</p></section>;
  const s = cur.state.solve, sp = cur.spring, l = cur.loaded;
  // The rows (shared with the Results tab): name, formatted value, unit, hint.
  const all = cornerResultRows(model, { bump: damper.bumpDamping.value, rebound: damper.reboundDamping.value });
  const of = (group: string): ResultRow[] => all.filter((x) => x.group === group);
  const strength = of('Part strength');
  const table = (group: string) => <ResultTable set="corner" rows={of(group)} />;
  const springBad = sp?.status && sp.status !== 'ok' ? <span className="status status-singular">{SPRING_STATUS[sp.status]}</span> : undefined;
  const pair = l?.patch.pair;
  const flat = l?.bottomedOut ? <span className="status status-not-converged">Bottomed out</span>
    // A dually leaned far enough stands on one of its two.
    : pair && pair[0].inContact !== pair[1].inContact ? <span className="status status-not-converged" title="The wheel leans too far for both tires of the pair to reach the road at this load. A dually wants a camber near 0°.">{pair[0].inContact ? 'Inner' : 'Outer'} tire only</span> : undefined;
  const parts: Topic<CornerResultTopic>[] = [
    { id: 'geometry', short: 'Geometry', icon: 'hardpoints', body: () => table('Geometry') },
    ...(sp ? [{ id: 'spring' as const, short: 'Spring', title: 'Spring & ride', icon: 'spring', note: springBad, body: () => table('Spring & ride') }] : []),
    ...(cur.steering ? [{ id: 'steering' as const, short: 'Steering', icon: 'steering', body: () => <SteeringReadout model={model} /> }] : []),
    ...(l ? [{ id: 'tire' as const, short: 'Tire', title: 'Tire & contact patch', icon: 'tire', note: flat, body: () => table('Tire & contact patch') }] : []),
    ...(strength.length ? [{ id: 'strength' as const, short: 'Strength', title: 'Part strength', icon: 'strength', note: <span title={STRENGTH_HINT}>× the static load</span>, body: () => table('Part strength') }] : []),
  ];
  const every: Topic<CornerResultTopic> = {
    id: 'all', short: 'All', icon: 'all', bare: true,
    body: () => parts.map((t) => <Section key={t.id} title={t.title ?? t.short} extra={t.note}>{t.body()}</Section>),
  };
  return (
    <>
      <div className="results-top">
        <span className={`status status-${s.status}`} title={`RMS residual ${s.residualRms.toExponential(1)} mm · conditioning ${s.conditioning.toExponential(1)}`}>{STATUS_TEXT[s.status] ?? s.status}</span>
        <PinnedResults set="corner" rows={all} />
      </div>
      <Topics label="Results" side="right" topics={[every, ...parts]} active={topic} onPick={(corner) => useResultsTopic.setState({ corner })} />
    </>
  );
}
