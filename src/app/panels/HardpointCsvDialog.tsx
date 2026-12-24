/**
 * Round 25, Z4: the hardpoint CSV dialog (File → Hardpoints CSV…, and the wizard's points page): what the points are
 * measured from, the units, Export (a download) and Import (a file or pasted text), with what the import did.
 */
import { useRef, useState } from 'react';
import { create } from 'zustand';
import { useApp } from '../store';
import { hardpointCsv, parseHardpointCsv, applyHardpointCsv, writeHardpoints, frameText, type CsvUnits } from '../hardpointCsv';
import { downloadText } from '../fileActions';
import { MeasureFromPanel } from './MeasureFrom';

export const useCsvDialog = create<{ open: boolean }>(() => ({ open: false }));
export const openCsvDialog = () => useCsvDialog.setState({ open: true });

export function HardpointCsvDialog() {
  const open = useCsvDialog((s) => s.open);
  const mf = useApp((s) => s.measureFrame);
  const fileName = useApp((s) => s.fileName);
  const [units, setUnits] = useState<CsvUnits>('mm');
  const [paste, setPaste] = useState('');
  const [result, setResult] = useState<{ set: number; warnings: string[] } | null>(null);
  const input = useRef<HTMLInputElement>(null);
  if (!open) return null;
  const close = () => { useCsvDialog.setState({ open: false }); setResult(null); };
  const name = (fileName || 'Untitled').replace(/\.susp\.json$/i, '');
  const importText = (text: string) => {
    const s = useApp.getState();
    const a = applyHardpointCsv(s, parseHardpointCsv(text), units);
    if (a.set) writeHardpoints(a);
    setResult({ set: a.set, warnings: a.warnings });
    if (a.set) s.notify(`Hardpoints CSV: ${a.set} point${a.set === 1 ? '' : 's'} set${a.warnings.length ? ` (${a.warnings.length} note${a.warnings.length === 1 ? '' : 's'})` : ''}. Ctrl+Z undoes it.`, a.warnings.length ? 'warn' : 'info');
  };
  return (
    <div className="modal-backdrop csv-dialog" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label="Hardpoints CSV" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(720px, 94vw)' }}>
        <h3>Hardpoints CSV</h3>
        <p className="hint">One row per point of every corner (<code>FL_UCA_Fwd, FL, X, Y, Z, description</code>). The file says the frame and units it was written in; reading it back uses those units (the frame is the one chosen here).</p>
        <MeasureFromPanel corner="FL" />
        <div className="row">
          <span className="muted">Units</span>
          <select value={units} onChange={(e) => setUnits(e.target.value as CsvUnits)}>
            <option value="mm">mm</option>
            <option value="in">inches</option>
          </select>
        </div>
        <p className="hint small-text">Frame: {frameText(mf)}.</p>
        <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
          <button className="primary" onClick={() => downloadText(hardpointCsv(useApp.getState(), units), `${name} hardpoints.csv`, 'text/csv')}>Export CSV</button>
          <button onClick={() => input.current?.click()} title="Read a CSV file: each design's points from its corner's rows">Import a CSV file…</button>
        </div>
        <details>
          <summary>Or paste the rows</summary>
          <textarea className="csv-paste" rows={6} value={paste} onChange={(e) => setPaste(e.target.value)} placeholder={'Name,X,Y,Z\nFL_UCA_Fwd,250,283,150\n…'} />
          <div className="jm-row"><button disabled={!paste.trim()} onClick={() => importText(paste)}>Import the pasted rows</button></div>
        </details>
        {result && (
          <div className="csv-result">
            <p className={result.set ? 'ok-text' : 'warn-text'}>{result.set ? `${result.set} point${result.set === 1 ? '' : 's'} set (Ctrl+Z undoes it).` : 'Nothing was set.'}</p>
            {result.warnings.length > 0 && <ul>{result.warnings.map((w) => <li key={w} className="warn-text">{w}</li>)}</ul>}
          </div>
        )}
        <input ref={input} type="file" accept=".csv,.txt,.tsv,text/csv" hidden onChange={(e) => {
          const f = e.target.files?.[0];
          if (f) void f.text().then(importText);
          e.target.value = '';
        }} />
        <div className="modal-actions"><button onClick={close}>Close</button></div>
      </div>
    </div>
  );
}
