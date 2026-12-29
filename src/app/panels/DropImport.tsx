/**
 * Round 15, Q20: drop files anywhere in the app to import them — an outline while they're dragged over, then one
 * dialog: a row per file with its choice beside it, a main-file picker where there are several project files, and
 * Save / Save as once when something unsaved would be replaced.
 */
import { useEffect } from 'react';
import { useDirtyParts } from '../fileActions';
import { useDropImport, openDrop, applyRows, choose, setMain, mainOf, replacedText, needsSave, CHOICES, KIND_TEXT, timeText, type DropRow, type DropChoice } from '../dropImport';
import { saveThen, saveAsThen } from './FileMenu';

const hasFiles = (e: DragEvent) => !!e.dataTransfer && [...e.dataTransfer.types].includes('Files');

export function DropImport() {
  const rows = useDropImport((s) => s.rows);
  const over = useDropImport((s) => s.over);
  const parts = useDirtyParts();
  useEffect(() => {
    // Counted: dragenter / dragleave come for every element the pointer crosses.
    let depth = 0;
    const enter = (e: DragEvent) => { if (!hasFiles(e)) return; depth++; useDropImport.setState({ over: true }); };
    const leave = (e: DragEvent) => { if (!hasFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) useDropImport.setState({ over: false }); };
    // Without this the browser opens a dropped file in place of the app.
    const dragOver = (e: DragEvent) => { if (!hasFiles(e)) return; e.preventDefault(); e.dataTransfer!.dropEffect = 'copy'; };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      depth = 0;
      useDropImport.setState({ over: false });
      const files = [...(e.dataTransfer?.files ?? [])];
      if (files.length) void openDrop(files);
    };
    window.addEventListener('dragenter', enter);
    window.addEventListener('dragleave', leave);
    window.addEventListener('dragover', dragOver);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragenter', enter);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('dragover', dragOver);
      window.removeEventListener('drop', drop);
    };
  }, []);
  return (
    <>
      {over && <div className="drop-overlay"><div>Drop to import — project files, tests, settings, a tire model (.tir) or aero data</div></div>}
      {rows && <DropDialog rows={rows} parts={parts} setRows={(r) => useDropImport.setState({ rows: r })} />}
    </>
  );
}

/** The dialog's view: `rows` the files and their choices, `parts` what has unsaved changes. */
export function DropDialog({ rows, parts, setRows }: { rows: DropRow[]; parts: { model: boolean; tests: boolean }; setRows: (rows: DropRow[]) => void }) {
  const close = () => useDropImport.setState({ rows: null });
  const go = () => { close(); void applyRows(rows); };
  const projects = rows.map((r, i) => ({ r, i })).filter((x) => x.r.kind === 'project');
  const main = mainOf(rows);
  const replaced = replacedText(rows);
  const save = needsSave(rows, parts);
  const nothing = rows.every((r) => r.choice === 'skip');
  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal drop-dialog" role="dialog" aria-label="Import dropped files" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Import {rows.length === 1 ? `“${rows[0]!.file.name}”` : `${rows.length} files`}</h3>
        {projects.length > 1 && (
          <label className="drop-main" title="The project file to open as the design being edited; the other project files come in as snapshots to compare">
            Main file:{' '}
            <select value={main ?? ''} onChange={(e) => setRows(setMain(rows, e.target.value === '' ? null : Number(e.target.value)))}>
              <option value="">None — all of them snapshots</option>
              {projects.map(({ r, i }) => <option key={i} value={i}>{r.file.name}{r.at ? ` · ${timeText(r)}` : ''}</option>)}
            </select>
          </label>
        )}
        <table className="drop-rows">
          <tbody>
            {rows.map((r, i) => (
              <tr key={i} className={r.choice === 'skip' ? 'skipped' : ''}>
                <td className="drop-file" title={r.file.name}>{r.file.name}{r.at && <span className="drop-time muted small-text">{r.atFile ? 'File date' : 'Saved'} {timeText({ at: r.at })}</span>}</td>
                <td className="muted">{KIND_TEXT[r.kind]}</td>
                <td>
                  {CHOICES[r.kind].length > 1
                    ? <select value={r.choice} aria-label={`What to do with ${r.file.name}`} onChange={(e) => setRows(choose(rows, i, e.target.value as DropChoice))}>
                      {CHOICES[r.kind].map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
                    </select>
                    : <span className="muted">Skipped{r.why ? `: ${r.why}` : ''}</span>}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <p>{replaced ? `This will replace ${replaced}.` : 'Nothing of yours is replaced.'}{save ? ' You have unsaved changes there.' : ''}</p>
        {save && <p className="hint">Save / Save as keep the current version on this computer (File → Recents) first.</p>}
        <div className="modal-actions">
          <button onClick={close}>Cancel</button>
          {save && <button onClick={() => saveThen(go, close)}>Save</button>}
          {save && <button onClick={() => saveAsThen(go, close)}>Save as</button>}
          <button className="primary" disabled={nothing} onClick={go}>Import</button>
        </div>
      </div>
    </div>
  );
}
