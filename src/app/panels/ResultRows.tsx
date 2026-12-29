/**
 * Round 38, step 3: result rows with their pins. A pinned row (★, the same pins as the Results tab's) is also shown at
 * the top of the results, whatever the topic, so the few numbers you work to stay in sight.
 */
import type { ResultRow } from '../resultRows';
import { togglePin, useCompareView } from '../compareView';
import { useDisplay } from '../units';
import { fmt } from './FieldRows';

export type ResultSet = 'corner' | 'vehicle';
export const pinKey = (set: ResultSet, r: ResultRow) => `${set}|${r.group}|${r.label}`;

export function ResultTable({ set, rows, pinned = false }: { set: ResultSet; rows: ResultRow[]; pinned?: boolean }) {
  const d = useDisplay();
  const pins = useCompareView((s) => s.pins);
  return (
    <table className={`readout${pinned ? ' pinned' : ''}`}>
      <tbody>
        {rows.map((r) => {
          const key = pinKey(set, r), on = pins.includes(key);
          const shown = d.text(r.text ?? (r.of !== undefined ? `${fmt(r.value, r.digits)} of ${fmt(r.of, r.digits)}` : fmt(r.value, r.digits)), r.unit);
          return (
            <tr key={key} title={r.hint} data-result={key}>
              <td>{r.label}</td>
              <td className={`num${shown.text.length > 14 ? ' words' : ''}`}>{shown.text}</td>
              <td className="unit">{shown.unit}</td>
              <td className="pin-cell"><button className={`pin${on ? ' on' : ''}`} aria-pressed={on} aria-label={`${on ? 'Unpin' : 'Pin'} ${r.label}`} title={on ? 'Unpin' : 'Pin: also at the top of the results'} onClick={() => togglePin(key)}>{on ? '★' : '☆'}</button></td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** The pinned rows of these results, over their topics. */
export function PinnedResults({ set, rows }: { set: ResultSet; rows: ResultRow[] }) {
  const pins = useCompareView((s) => s.pins);
  const list = pins.flatMap((k) => rows.filter((r) => pinKey(set, r) === k));
  return list.length ? <div className="pinned-results"><ResultTable set={set} rows={list} pinned /></div> : null;
}
