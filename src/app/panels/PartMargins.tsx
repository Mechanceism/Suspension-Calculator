/**
 * Round 23, step 3: the parts' margins from the tests — each part's strength ÷ the most a test loaded it
 * (RideMeasures.partUse), against the safety factor it needs. In a test's results: its weakest parts; in the Strength
 * menu: each part's worst over every test's last run on the design as it is.
 */
import { useApp } from '../store';
import { strengthRoot, factorOf } from '../../core/suspension/strength';
import { loadText, type PartWorst, type PartUse } from '../../core/tests/partUse';
import type { Snapshot } from '../snapshots';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import type { TestRun } from '../../core/tests/run';
import { openWindow } from '../windows/windowStore';
import { Local } from './UnitText';

/** A part's worst in one run, or over several: its corner, the test's name, and its moment. */
export interface PartWorstAt { id: CornerId; part: string; test?: string; w: PartWorst }

/** A run's parts (or a saved run's, `PartUse`), weakest first (the smallest margin). */
export function weakestParts(r: TestRun | PartUse | undefined): PartWorstAt[] {
  const use = r && 'segments' in r ? (r as TestRun).ride?.metrics?.partUse : (r as PartUse | undefined);
  if (!use) return [];
  return CORNER_IDS.flatMap((id) => Object.entries(use[id] ?? {}).map(([part, w]) => ({ id, part, w }))).sort((a, b) => b.w.use - a.w.use);
}

/** Each part's worst over runs (name and run, or a saved run's part loads, each), keyed `${corner} ${part}`. */
export function worstOver(runs: { name: string; run: TestRun | PartUse | undefined }[]): Map<string, PartWorstAt> {
  const out = new Map<string, PartWorstAt>();
  for (const { name, run } of runs) for (const x of weakestParts(run)) {
    const k = `${x.id} ${x.part}`, was = out.get(k);
    if (!was || x.w.use > was.w.use) out.set(k, { ...x, test: name });
  }
  return out;
}

/**
 * Round 23 (the user: "Snapshots and exports should save part loads"): a snapshot's parts' worst over its saved
 * results (each test's, as saved with it), keyed `${corner} ${part}`.
 */
export const snapshotPartWorst = (sn: Snapshot): Map<string, PartWorstAt> =>
  worstOver(sn.design.tests.map((t) => ({ name: t.name, run: sn.results[t.id]?.partUse })));

/** A margin in words: "2.05×" (∞ for no load). */
export const marginText = (use: number) => (use > 0 ? `${(1 / use).toFixed(1 / use < 10 ? 2 : 1)}×` : '∞');

/** Open the Strength window at a part (its corner made the active one, the part selected). */
export function showPart(id: CornerId) {
  const app = useApp.getState();
  if (app.activeCorner !== id) app.setActiveCorner(id);
  openWindow('strength');
}

/** A test's weakest parts (its results; round 23, step 3). */
export function PartMargins({ r, open }: { r: TestRun; /** Every part, unfolded (its own topic). */ open?: boolean }) {
  const strength = useApp((s) => s.strength);
  const list = weakestParts(r);
  if (!list.length) return null;
  const rows = open ? list : list.slice(0, 5);
  const factor = (x: PartWorstAt) => factorOf(strength.parts[strengthRoot(x.id, strength.links)]?.[x.part], strength);
  const under = list.filter((x) => x.w.use * factor(x) > 1).length;
  return (
    <details className="sub-fold part-margins" open={open || under > 0}>
      <summary title="Round 23: each part's strength (Strength window: the estimate, your figures, a tube, a catalog rating) ÷ the most this test loaded it, against the safety factor it needs">
        Weakest parts: {marginText(list[0]!.w.use)} margin ({list[0]!.id} {list[0]!.part}){under ? <span className="warn-text"> · {under} under {under > 1 ? 'their' : 'its'} safety factor</span> : null}
      </summary>
      <table className="corner-table">
        <thead><tr><th>Part</th><th title="Its strength ÷ the most this test loaded it">Margin</th><th title="The safety factor it needs (Strength window)">Needs</th><th>When</th><th>Load then</th></tr></thead>
        <tbody>
          {rows.map((x) => {
            const f = factor(x);
            return (
              <tr key={`${x.id} ${x.part}`} className={x.w.use * f > 1 ? 'warn' : ''} onClick={() => showPart(x.id)} style={{ cursor: 'pointer' }} title="Open the Strength window at this corner">
                <td>{x.id} {x.part}</td>
                <td>{marginText(x.w.use)}</td>
                <td>{+f.toFixed(2)}×</td>
                <td>{x.w.t.toFixed(1)} s</td>
                <td><Local text={loadText(x.w.load)} /></td>
              </tr>
            );
          })}
        </tbody>
      </table>
      {list.length > rows.length && <p className="muted small-text">{list.length - rows.length} more parts, each with more margin: the Strength window lists them all.</p>}
    </details>
  );
}
