/**
 * Round 18, S5 (user: click numbers are "way too specific… they just need values to look for or to set to"): a
 * damper as a dyno sheet reads it — the force at the shock (not at the wheel) at 0.05, 0.1, 0.25 and 0.5 m/s shaft
 * speed (about 2, 4, 10 and 20 in/s), bump and rebound. What to look for in a shock, or to have one valved to.
 */
import { useState } from 'react';
import { DYNO_SPEEDS, damperSheet, type DamperSpec } from '../../core/vehicle/vehicle';
import { useApp, mergedCorners } from '../store';
import { damperOf, designRoots } from '../optimizer';
import { useDisplay, conversionFor, toDisplay, type DisplayQuantity } from '../units';

/** The shaft speed and force as shown, for display units: in/s when lengths show in inches, else m/s. */
export function shaftSpeedOf(units: Record<DisplayQuantity, string>) {
  const inches = units.length === 'in';
  const fc = conversionFor('N', units);
  const forceNum = (f: number) => toDisplay(f, fc).toFixed(0);
  return {
    unit: inches ? 'in/s' : 'm/s',
    show: (v: number) => (inches ? (v / 0.0254).toFixed(1) : v.toFixed(2)),
    force: (f: number) => `${forceNum(f)} ${fc.unit}`,
    forceUnit: fc.unit,
    forceNum,
  };
}
export const useShaftSpeed = () => shaftSpeedOf(useDisplay().units);

/** The sheet as text (tab-separated, the display units), for the clipboard. */
export function sheetText(rows: { label: string; spec: DamperSpec }[], sp: ReturnType<typeof shaftSpeedOf>): string {
  const lines = [`Shaft speed (${sp.unit})\t${rows.map((r) => `${r.label} bump (${sp.forceUnit})\t${r.label} rebound (${sp.forceUnit})`).join('\t')}`];
  const sheets = rows.map((r) => damperSheet(r.spec));
  DYNO_SPEEDS.forEach((v, i) => lines.push([sp.show(v), ...sheets.flatMap((s) => [sp.forceNum(s[i]!.bump), sp.forceNum(s[i]!.rebound)])].join('\t')));
  return lines.join('\n');
}

function CopyButton({ text }: { text: string }) {
  const [done, setDone] = useState(false);
  return (
    <button type="button" className="chip" title="Copy the table (tab-separated: pastes into a spreadsheet or an email to the shock builder)"
      onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }, () => {}); }}>
      {done ? '✓ Copied' : '⧉ Copy'}
    </button>
  );
}

/** One damper's sheet (the Corner's damper panel). */
export function DamperSheet({ spec }: { spec: DamperSpec }) {
  const sp = useShaftSpeed();
  const sheet = damperSheet(spec);
  return (
    <div className="damper-sheet">
      <div className="damper-sheet-head small-text">
        <span className="muted" title="Force at the shock itself (not at the wheel) at each shaft speed: what a damper dyno sheet reads">At the shock, as a dyno sheet reads</span>
        <CopyButton text={sheetText([{ label: 'Damper', spec }], sp)} />
      </div>
      <table className="damper-sheet-table small-text">
        <thead><tr><th>Shaft speed</th><th>Bump</th><th>Rebound</th></tr></thead>
        <tbody>
          {sheet.map((r) => (
            <tr key={r.v}><td>{sp.show(r.v)} {sp.unit}</td><td className="num">{sp.force(r.bump)}</td><td className="num">{sp.force(r.rebound)}</td></tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Every design's dampers as dyno sheets (Tests → springs & dampers: what the tuning gave, to look for in a shock). */
export function AllDamperSheets() {
  // (A string from the store, so the panel redraws only when a damper changes.)
  const key = useApp((s) => { const all = mergedCorners(s); return JSON.stringify(designRoots(s).map(({ root, corners }) => ({ label: corners.join(' + '), spec: damperOf(all[root]) }))); });
  const rows = JSON.parse(key) as { label: string; spec: DamperSpec }[];
  const sp = useShaftSpeed();
  const sheets = rows.map((r) => damperSheet(r.spec));
  return (
    <details className="damper-sheet">
      <summary className="small-text">Dampers at the shock (bump / rebound, as a dyno sheet reads)</summary>
      <div className="damper-sheet-head small-text">
        <span className="muted">Force at each shaft speed — what to look for in a shock, or to have one valved to.</span>
        <CopyButton text={sheetText(rows, sp)} />
      </div>
      <table className="damper-sheet-table small-text">
        <thead><tr><th>Shaft speed</th>{rows.map((r) => <th key={r.label}>{r.label}</th>)}</tr></thead>
        <tbody>
          {DYNO_SPEEDS.map((v, i) => (
            <tr key={v}>
              <td>{sp.show(v)} {sp.unit}</td>
              {sheets.map((sh, j) => <td key={j} className="num">{sp.forceNum(sh[i]!.bump)} / {sp.forceNum(sh[i]!.rebound)}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
      <p className="hint small-text">Forces in {sp.forceUnit}, bump / rebound.</p>
    </details>
  );
}
