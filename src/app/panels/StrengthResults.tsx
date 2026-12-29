/**
 * Round 23, step 4: Results → Strength's panel — every part by how near the tests brought it to breaking, the nearest
 * first, in the 3D view's colours. The current design's from each test's last run on it as it is; a snapshot's from
 * the part loads saved with its results (round 23: "Snapshots and exports should save part loads as it is part of
 * the vehicle"). One car: its parts in detail (a row of the current design's opens the Strength window at its corner);
 * several: each part's margin in each car, the reference car's order.
 */
import { useMemo } from 'react';
import { Hint } from './info';
import { useApp } from '../store';
import { factorOf, strengthRoot, type StrengthSettings } from '../../core/suspension/strength';
import { loadText } from '../../core/tests/partUse';
import { gripColor } from '../gripColors';
import { shareOf, useStrengthBy, PAINT_NONE, type StrengthBy } from '../strengthPaint';
import { useCarsPartWorst, type CarParts } from './StrengthMenu';
import { marginText, showPart, type PartWorstAt } from './PartMargins';
import { Local } from './UnitText';
import type { ComparedCar } from '../snapshots';

type Row = PartWorstAt & { factor: number; share: number };
const rowsOf = (worst: Map<string, PartWorstAt>, strength: StrengthSettings, by: StrengthBy): Row[] => [...worst.values()].map((x) => {
  const factor = factorOf(strength.parts[strengthRoot(x.id, strength.links)]?.[x.part], strength);
  return { ...x, factor, share: shareOf(x.w.use, factor, by) };
}).sort((a, b) => b.share - a.share);

export function StrengthResults({ cars }: { cars: ComparedCar[] }) {
  const parts = useCarsPartWorst(cars);
  const by = useStrengthBy((s) => s.by);
  return (
    <section className="panel compare-panel strength-results">
      <h2>Part strength</h2>
      {parts.length > 1 ? <ManyCars parts={parts} by={by} /> : parts[0] ? <OneCar p={parts[0]} by={by} /> : null}
    </section>
  );
}

/** One car's parts in detail. */
function OneCar({ p, by }: { p: CarParts; by: StrengthBy }) {
  const currentTests = useApp((s) => s.tests);
  const tests = p.car.snap ? p.car.snap.design.tests : currentTests;
  const rows = useMemo(() => rowsOf(p.worst, p.strength, by), [p, by]);
  const under = rows.filter((x) => x.w.use * x.factor > 1).length;
  const broke = rows.filter((x) => x.w.use > 1).length;
  const ran = new Set(rows.map((x) => x.test)).size;
  const own = !p.car.snap;
  if (!rows.length) return own
    ? <p className="muted small-text">No test has been run on the design as it is{tests.length ? '' : ' (there are no tests yet)'}. Run the tests (the Tests tab, or <i>Run all</i> there) and each part&apos;s worst load shows here, and its colour in the 3D view.</p>
    : <p className="muted small-text">“{p.car.tag}” has no part loads saved with it: its file was saved before they were, or its tests hadn&apos;t been run. Open it, run its tests and take or export it again to keep them.</p>;
  return (
    <>
      <p className="small-text">
        {own ? '' : <>“{p.car.tag}” · </>}From {ran} of {tests.length} test{tests.length === 1 ? '' : 's'}: the least margin <b>{marginText(rows.reduce((a, b) => (b.w.use > a.w.use ? b : a)).w.use)}</b>
        {broke ? <span className="warn-text"> · {broke} part{broke > 1 ? 's' : ''} would have broken</span> : under ? <span className="warn-text"> · {under} under {under > 1 ? 'their' : 'its'} safety factor</span> : <> · every part within its safety factor</>}
      </p>
      <Hint>The colour: the part&apos;s worst load {by === 'factor' ? '× the safety factor it needs ' : ''}as a share of its strength (the switch at the 3D view&apos;s bottom right). Parts on the estimate share one general rating; give a part its own strength in the Strength window{own ? ' (a row opens it there)' : ''}.</Hint>
      <table className="corner-table strength-results-table">
        <thead><tr><th /><th>Part</th><th title="Its strength ÷ the most any test loaded it">Margin</th><th title="The safety factor it needs (Strength window)">Needs</th><th>Test</th><th>Load then</th></tr></thead>
        <tbody>
          {rows.map((x) => (
            <tr key={`${x.id} ${x.part}`} className={x.w.use * x.factor > 1 ? 'warn' : ''} {...(own ? { onClick: () => showPart(x.id), style: { cursor: 'pointer' }, title: 'Open the Strength window at this corner' } : {})}>
              <td><span className="strength-dot" style={{ background: gripColor(x.share) ?? PAINT_NONE }} /></td>
              <td>{x.id} {x.part}</td>
              <td className="mono">{marginText(x.w.use)}</td>
              <td className="mono">{+x.factor.toFixed(2)}×</td>
              <td className="small-text">{x.test} · {x.w.t.toFixed(1)} s</td>
              <td className="small-text"><Local text={loadText(x.w.load)} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </>
  );
}

/** Several cars: each part's margin in each, in the reference car's order (then the others' nearest). */
function ManyCars({ parts, by }: { parts: CarParts[]; by: StrengthBy }) {
  const each = useMemo(() => parts.map((p) => new Map(rowsOf(p.worst, p.strength, by).map((r) => [`${r.id} ${r.part}`, r]))), [parts, by]);
  const keys = useMemo(() => {
    const top = new Map<string, number>();
    each.forEach((m, i) => m.forEach((r, k) => { const s = i === 0 ? r.share + 1e6 : r.share; if (!(top.get(k)! >= s)) top.set(k, s); }));
    return [...top.entries()].sort((a, b) => b[1] - a[1]).map(([k]) => k);
  }, [each]);
  const missing = parts.filter((p) => !p.worst.size);
  return (
    <>
      <Hint>Each part&apos;s margin (its strength ÷ the most any of that car&apos;s tests loaded it) in each car, coloured as the 3D view (the reference car, {parts[0]!.car.tag}, is the one coloured there). The current design&apos;s from its tests&apos; last runs; a snapshot&apos;s as saved with it.</Hint>
      {missing.length > 0 && <p className="muted small-text">No part loads for {missing.map((p) => `“${p.car.tag}”`).join(', ')}: {missing.some((p) => !p.car.snap) ? 'run the current design’s tests; ' : ''}a snapshot saved before part loads were kept, or without its tests run, has none.</p>}
      {keys.length > 0 && (
        <table className="corner-table strength-results-table">
          <thead><tr><th>Part</th>{parts.map((p) => <th key={p.car.id} style={{ color: p.car.color }} title={p.car.tag}>{p.car.badge}</th>)}</tr></thead>
          <tbody>
            {keys.map((k) => (
              <tr key={k}>
                <td>{k}</td>
                {each.map((m, i) => {
                  const r = m.get(k);
                  return (
                    <td key={parts[i]!.car.id} className={`mono${r && r.w.use * r.factor > 1 ? ' warn-text' : ''}`}
                      title={r ? `${parts[i]!.car.tag}: needs ${+r.factor.toFixed(2)}× · ${r.test} at ${r.w.t.toFixed(1)} s · ${loadText(r.w.load)}` : `${parts[i]!.car.tag}: no load saved for it`}>
                      {r ? <><span className="strength-dot" style={{ background: gripColor(r.share) ?? PAINT_NONE }} /> {marginText(r.w.use)}</> : '—'}
                    </td>
                  );
                })}
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </>
  );
}
