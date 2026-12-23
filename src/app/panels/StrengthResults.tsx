/**
 * Round 23, step 4: Results → Strength's panel — every part of the current design by how near the tests brought it
 * to breaking (each test's last run on the design as it is), the nearest first, in the 3D view's colours. A row
 * opens the Strength menu at its corner.
 */
import { useMemo } from 'react';
import { useApp } from '../store';
import { factorOf, strengthRoot } from '../../core/suspension/strength';
import { loadText } from '../../core/tests/partUse';
import { gripColor } from '../gripColors';
import { shareOf, useStrengthBy, PAINT_NONE } from '../strengthPaint';
import { useTestsPartWorst } from './StrengthMenu';
import { marginText, showPart, type PartWorstAt } from './PartMargins';
import { Local } from './UnitText';

export function StrengthResults() {
  const worst = useTestsPartWorst();
  const strength = useApp((s) => s.strength);
  const tests = useApp((s) => s.tests);
  const by = useStrengthBy((s) => s.by);
  const rows = useMemo(() => [...worst.values()].map((x) => {
    const factor = factorOf(strength.parts[strengthRoot(x.id, strength.links)]?.[x.part], strength);
    return { ...x, factor, share: shareOf(x.w.use, factor, by) };
  }).sort((a, b) => b.share - a.share), [worst, strength, by]);
  const under = rows.filter((x) => x.w.use * x.factor > 1).length;
  const broke = rows.filter((x) => x.w.use > 1).length;
  const ran = new Set(rows.map((x) => x.test)).size;
  return (
    <section className="panel compare-panel strength-results">
      <h2>Part strength</h2>
      {!rows.length ? (
        <p className="muted small-text">No test has been run on the design as it is{tests.length ? '' : ' (there are no tests yet)'}. Run the tests (the Tests tab, or <i>Run all</i> there) and each part&apos;s worst load shows here, and its colour in the 3D view.</p>
      ) : (
        <>
          <p className="small-text">
            From {ran} of {tests.length} test{tests.length === 1 ? '' : 's'}: the least margin <b>{marginText(rows.reduce((a, b) => (b.w.use > a.w.use ? b : a)).w.use)}</b>
            {broke ? <span className="warn-text"> · {broke} part{broke > 1 ? 's' : ''} would have broken</span> : under ? <span className="warn-text"> · {under} under {under > 1 ? 'their' : 'its'} safety factor</span> : <> · every part within its safety factor</>}
          </p>
          <p className="hint">The colour: the part&apos;s worst load {by === 'factor' ? '× the safety factor it needs ' : ''}as a share of its strength (the switch at the 3D view&apos;s bottom right). Parts on the estimate share one general rating; give a part its own strength in the Strength menu (a row opens it there).</p>
          <table className="corner-table strength-results-table">
            <thead><tr><th /><th>Part</th><th title="Its strength ÷ the most any test loaded it">Margin</th><th title="The safety factor it needs (Strength menu)">Needs</th><th>Test</th><th>Load then</th></tr></thead>
            <tbody>
              {rows.map((x: PartWorstAt & { factor: number; share: number }) => (
                <tr key={`${x.id} ${x.part}`} className={x.w.use * x.factor > 1 ? 'warn' : ''} onClick={() => showPart(x.id)} style={{ cursor: 'pointer' }} title="Open the Strength menu at this corner">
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
      )}
    </section>
  );
}
