import { ask, askText } from '../ask';
import { useEffect, useRef, useState } from 'react';
import { useApp } from '../store';
import { offer } from '../commands';
import { hasLayout } from '../library';
import { isDesktop } from '../desktop/desktop';
import { forgetProject, savedProjects, type SavedProject } from '../desktop/projects';
import { CarryDialog, openCarry } from '../desktop/CarryDialog';
import { DataFolderDialog, openDataFolderDialog } from '../desktop/DataFolderDialog';
import { AeroSetupDialog } from '../desktop/AeroSetup';
import { UpdateDialog, checkForUpdate } from '../desktop/UpdateDialog';
import { HardpointCsvDialog, openCsvDialog } from './HardpointCsvDialog';
import { CadExportDialog, openCadExport } from './CadExportDialog';
import { useDirtyParts, newFromProfile, save, saveAs, requestSaveAs, openFile, openLayout, exportParts, importParts, exportSettings, importSettings, usePendingImport, setAfterSave, download, type Part } from '../fileActions';
import { exportSettingsFile } from '../settingsFile';
import { importTireFile } from '../tireActions';
import { openWizard } from './SetupWizard';
import { openStartChoice } from '../startChoice';
import { CAR_PROFILES } from '../carProfiles';
import { importAeroFile } from './AeroPanel';
import { Local, Val } from './UnitText';
import { DropImport } from './DropImport';
import { readFileTime, timeText } from '../dropImport';
import { takeSnapshot, importSnapshots, useSnapshots, usePendingAdopt, adoptSnapshot, adoptsModelOnly, type Snapshot } from '../snapshots';

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
};

/** The project's name in the top bar, left of File, with a dot while there are unsaved changes. */
export function FileTitle() {
  const fileName = useApp((s) => s.fileName);
  const parts = useDirtyParts();
  const dirty = parts.model || parts.tests;
  return (
    <span className="file-title" data-tauri-drag-region title={`${fileName ?? 'Untitled'}: ${dirty ? `unsaved changes to ${[parts.model && 'the model', parts.tests && 'the tests'].filter(Boolean).join(' and ')} since the last save / export` : 'saved'}`}>
      <span className="file-name">{fileName ?? 'Untitled'}</span>
      {dirty && <span className="dirty-dot" aria-label="Unsaved changes"> •</span>}
    </span>
  );
}

export function FileMenu() {
  const [open, setOpen] = useState(false);
  const [recentsOpen, setRecentsOpen] = useState(false);
  const [profilesOpen, setProfilesOpen] = useState(false);
  const [recents, setRecents] = useState<SavedProject[]>([]);
  const desktop = isDesktop();
  const listRecents = () => { savedProjects().then(setRecents, (e: Error) => useApp.getState().notify(`The saved projects couldn’t be listed: ${e.message}`, 'error')); };
  const parts = useDirtyParts();
  const importInput = useRef<HTMLInputElement>(null);
  const settingsInput = useRef<HTMLInputElement>(null);
  const tireInput = useRef<HTMLInputElement>(null);
  const aeroInput = useRef<HTMLInputElement>(null);
  const snapshotInput = useRef<HTMLInputElement>(null);
  const snapshots = useSnapshots((st) => st.list.length);
  const importPart = useRef<Part>('all');
  const pickImport = (part: Part) => { importPart.current = part; importInput.current?.click(); };
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    listRecents();
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) { setOpen(false); setRecentsOpen(false); } };
    window.addEventListener('mousedown', close);
    return () => window.removeEventListener('mousedown', close);
  }, [open]);

  // For the search box: this menu's commands (they need its file pickers).
  useEffect(() => {
    const cmd = (label: string, go: () => void, more: { keys?: string; keywords?: string } = {}) => ({ where: 'File', label, run: go, ...more });
    offer('file', [
      cmd('New…', () => openStartChoice(), { keywords: 'start project' }),
      cmd('Setup wizard', () => openWizard(), { keywords: 'model my car' }),
      ...(desktop ? [cmd('Open…', () => { void openFile(parts); }, { keys: 'Ctrl+O' })] : []),
      cmd('Save', () => { void save(); }, { keys: 'Ctrl+S' }),
      cmd('Save as…', () => { void requestSaveAs(); }, { keys: 'Ctrl+Shift+S' }),
      ...CAR_PROFILES.map((c) => cmd(`New from car profile: ${c.label}`, () => newFromProfile(c.id, parts))),
      cmd('Export model and tests', () => { void exportParts('all'); }), cmd('Export model only', () => { void exportParts('model'); }), cmd('Export tests only', () => { void exportParts('tests'); }),
      cmd('Hardpoints CSV…', openCsvDialog, { keywords: 'import export spreadsheet' }),
      cmd('Export a Fusion script…', () => openCadExport('fusion'), { keywords: 'cad' }), cmd('Export a Blender script…', () => openCadExport('blender')),
      cmd('Import model and tests', () => pickImport('all')), cmd('Import model only', () => pickImport('model')), cmd('Import tests only', () => pickImport('tests')),
      cmd('Import a tire model (.tir)', () => tireInput.current?.click(), { keywords: 'magic formula' }), cmd('Import aero data…', () => aeroInput.current?.click()),
      cmd('Take a snapshot', () => { takeSnapshot(); }, { keywords: 'compare' }), cmd('Import snapshots…', () => snapshotInput.current?.click(), { keywords: 'compare' }),
      cmd('Export settings', () => { void exportSettings(); }), cmd('Import settings', () => settingsInput.current?.click()),
      ...(desktop ? [cmd('Check for updates…', () => { void checkForUpdate(true); })] : []),
    ]);
  }, [parts, desktop]); // eslint-disable-line react-hooks/exhaustive-deps

  const run = (fn: () => void) => () => { setOpen(false); setRecentsOpen(false); setProfilesOpen(false); fn(); };

  return (
    <div className="file-menu" ref={root}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}>File</button>
      {open && (
        <div className="menu" role="menu">
          <button role="menuitem" onClick={run(() => openStartChoice())} title="Start a project: design a car (Key dimensions), model your car (setup wizard) or explore a car profile">New…</button>
          <div className="menu-sub" onMouseEnter={() => setProfilesOpen(true)} onMouseLeave={() => setProfilesOpen(false)}>
            <button role="menuitem" aria-haspopup="menu" onClick={() => setProfilesOpen(!profilesOpen)} title="A whole car to start from: every corner's type and points, springs, dampers, tires and the vehicle inputs">New from car profile<span className="menu-arrow">▸</span></button>
            {profilesOpen && (
              <div className="menu submenu" role="menu">
                {CAR_PROFILES.map((c) => (
                  <button key={c.id} role="menuitem" title={c.hint} onClick={run(() => newFromProfile(c.id, parts))}>{c.label}</button>
                ))}
              </div>
            )}
          </div>
          <button role="menuitem" onClick={run(() => openWizard())} title="Enter your car step by step: easy values first, measuring tools included">Setup wizard</button>
          {desktop && <button role="menuitem" onClick={run(() => { void openFile(parts); })} title="A project file (.susp.json); saving goes back to it">Open…<kbd>Ctrl+O</kbd></button>}
          <button role="menuitem" onClick={run(() => { void save(); })}>Save<kbd>Ctrl+S</kbd></button>
          <button role="menuitem" onClick={run(() => { void requestSaveAs(); })}>Save as…<kbd>Ctrl+Shift+S</kbd></button>
          <div className="menu-sub" onMouseEnter={() => setRecentsOpen(true)} onMouseLeave={() => setRecentsOpen(false)}>
            <button role="menuitem" aria-haspopup="menu" onClick={() => setRecentsOpen(!recentsOpen)}>Recents<span className="menu-arrow">▸</span></button>
            {recentsOpen && (
              <div className="menu submenu" role="menu">
                {recents.length === 0 && <div className="menu-empty">No saved layouts yet</div>}
                {recents.map((r) => (
                  <div key={r.id} className="menu-recent">
                    <button role="menuitem" title={desktop ? r.id : undefined} onClick={run(() => { void openLayout(r.id, parts); })}>
                      <span>{r.name}</span><span className="muted small-text">{when(r.savedAt)}</span>
                    </button>
                    <button
                      className="icon-btn" title={`Remove “${r.name}” from Recents`}
                      onClick={() => { void ask(desktop ? `Take “${r.name}” off this list?` : `Delete “${r.name}” from this browser?`, desktop ? { text: 'Its file stays where it is (one in the projects folder is still listed).', yes: 'Take off' } : { yes: 'Delete', danger: true }).then((yes) => { if (yes) void forgetProject(r.id).then(listRecents); }); }}
                    >✕</button>
                  </div>
                ))}
              </div>
            )}
          </div>
          <div className="menu-sep" />
          <div className="menu-head">Export to file</div>
          <button role="menuitem" onClick={run(() => { void exportParts('all'); })}>Model and tests{parts.model || parts.tests ? <span className="dirty-dot">•</span> : null}</button>
          <button role="menuitem" onClick={run(() => { void exportParts('model'); })}>Model only{parts.model ? <span className="dirty-dot">•</span> : null}</button>
          <button role="menuitem" onClick={run(() => { void exportParts('tests'); })}>Tests only{parts.tests ? <span className="dirty-dot">•</span> : null}</button>
          <button role="menuitem" onClick={run(openCsvDialog)} title="Every corner's points as a CSV, in the frame and units you choose (and read one back)">Hardpoints CSV…</button>
          <button role="menuitem" onClick={run(() => openCadExport('fusion'))} title="A Fusion script: the points as user parameters (and the sizes, springs…), and a 3D sketch of the points and links">Fusion 360 script…</button>
          <button role="menuitem" onClick={run(() => openCadExport('blender'))} title="A Blender script: the points as empties, a rig with a bone per link to attach your models to, optional models, and the sweeps keyed (bump, roll, steering)">Blender script…</button>
          <div className="menu-sep" />
          <div className="menu-head">Import from file</div>
          <button role="menuitem" onClick={run(() => pickImport('all'))} title="Replace the model and the tests">Model and tests</button>
          <button role="menuitem" onClick={run(() => pickImport('model'))} title="Replace the model, keep the current tests">Model only</button>
          <button role="menuitem" onClick={run(() => pickImport('tests'))} title="Add tests from a tests or project file to the current ones, or replace them">Tests only</button>
          <button role="menuitem" onClick={run(() => tireInput.current?.click())} title="Use a fitted Magic Formula tire model (.tir file) for all four tires. Front and rear can differ: Whole car → Tire grip model">Tire (.tir)</button>
          <button role="menuitem" onClick={run(() => aeroInput.current?.click())} title="Aerodynamic characteristics: constant coefficients or a ride-height map (JSON or CSV, e.g. from a CFD tool)">Aero data</button>
          <button role="menuitem" onClick={run(openCsvDialog)} title="Points from a CSV (CAD, a spreadsheet, or one exported here), in the frame and units you choose">Hardpoints CSV…</button>
          <div className="menu-sep" />
          <div className="menu-head">Snapshots (to compare){snapshots ? <span className="muted"> · {snapshots} this session</span> : null}</div>
          <button role="menuitem" onClick={run(() => { takeSnapshot(); })} title="Save the current design (model, tests and their up-to-date results: scores and each part's worst load) as a file, and add it to the snapshots to compare with (Results tab)">Take snapshot</button>
          <button role="menuitem" onClick={run(() => snapshotInput.current?.click())} title="Project files as snapshots to compare with — one or several at once (the current design stays as it is)">Import snapshots…</button>
          <div className="menu-sep" />
          <div className="menu-head">Settings (units, view, pass-rule profiles)</div>
          <button role="menuitem" onClick={run(() => { void exportSettings(); })}>Export settings</button>
          <button role="menuitem" onClick={run(() => settingsInput.current?.click())}>Import settings</button>
          {desktop && <>
            <div className="menu-sep" />
            <button role="menuitem" onClick={run(openDataFolderDialog)} title="Where your projects, the design library and your settings are kept: open it, move it, or use another">Data folder…</button>
            <button role="menuitem" onClick={run(openCarry)} title="The projects and settings kept by the version you ran in the browser">Bring over from the browser…</button>
            <button role="menuitem" onClick={run(() => { void checkForUpdate(true); })}>Check for updates…</button>
          </>}
        </div>
      )}
      <input
        ref={importInput} type="file" accept=".json,application/json" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) usePendingImport.setState({ file: f, part: importPart.current }); e.target.value = ''; }}
      />
      <input
        ref={snapshotInput} type="file" accept=".json,application/json" multiple hidden
        onChange={(e) => { const fs = [...(e.target.files ?? [])]; if (fs.length) void importSnapshots(fs); e.target.value = ''; }}
      />
      <input
        ref={settingsInput} type="file" accept=".json,application/json" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) usePendingImport.setState({ file: f, part: 'settings' }); e.target.value = ''; }}
      />
      <input
        ref={tireInput} type="file" accept=".tir,.TIR,.txt" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) usePendingImport.setState({ file: f, part: 'tire' }); e.target.value = ''; }}
      />
      <input
        ref={aeroInput} type="file" accept=".json,.csv,.txt" hidden
        onChange={(e) => { const f = e.target.files?.[0]; if (f) usePendingImport.setState({ file: f, part: 'aero' }); e.target.value = ''; }}
      />
      <SaveAsDialog />
      {desktop && <><CarryDialog /><DataFolderDialog /><UpdateDialog /><AeroSetupDialog /></>}
      <HardpointCsvDialog />
      <CadExportDialog />
      <ImportPrompt />
      <AdoptPrompt />
      <DropImport />
    </div>
  );
}

function SaveAsDialog() {
  const openDialog = useApp((s) => s.saveAsOpen);
  const fileName = useApp((s) => s.fileName);
  const set = useApp((s) => s.set);
  const [name, setName] = useState('');
  useEffect(() => { if (openDialog) setName(fileName ?? 'My layout'); }, [openDialog, fileName]);
  if (!openDialog) return null;
  const cancel = () => { setAfterSave(null); set('saveAsOpen', false); };
  const submit = async () => {
    const n = name.trim();
    if (!n) return;
    if (n !== fileName && hasLayout(n) && !await ask(`Replace “${n}”?`, { text: 'A saved layout already has this name.', yes: 'Replace', danger: true })) return;
    void saveAs(n);
  };
  return (
    <div className="modal-backdrop" onMouseDown={cancel}>
      <div className="modal" role="dialog" aria-label="Save layout as" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Save layout as</h3>
        <input
          autoFocus className="text-input" value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') cancel(); }}
        />
        <p className="hint">Saved in this browser and listed under File → Recents. Use Export to share or back up as a file.</p>
        <div className="modal-actions">
          <button onClick={cancel}>Cancel</button>
          <button className="primary" onClick={submit} disabled={!name.trim()}>Save</button>
        </div>
      </div>
    </div>
  );
}

const REPLACES: Record<Part | 'settings' | 'tire' | 'aero', string> = {
  all: 'your current model and tests', model: 'your current model (the tests stay)', tests: 'your current tests', settings: 'your current settings (units, view options, pass-rule profiles)',
  tire: 'the tire grip model of all four tires (the rest of the model stays)',
  aero: 'the aerodynamic characteristics (and turns aero on)',
};

/**
 * Round 15, Q18: the file being imported added to the snapshots instead (the whole project file, its model and tests,
 * to compare in Results): nothing of the current design is replaced.
 */
export function importPendingAsSnapshot() {
  const { file } = usePendingImport.getState();
  if (!file) return;
  usePendingImport.setState({ file: null });
  void importSnapshots([file]);
}

/** Save the project, then `go` (before something replaces it); one not yet named: Save as first (`close` the prompt meanwhile). */
export function saveThen(go: () => void, close: () => void) {
  const s = useApp.getState();
  if (s.fileName) { setAfterSave(go); void save(); return; }
  saveAsThen(go, close);
}
/** Save as (its dialog), then `go`. */
export function saveAsThen(go: () => void, close: () => void) {
  setAfterSave(go);
  close();
  void requestSaveAs();
}

/** Round 15, Q19: before a snapshot becomes the current design (⤒ in the Results list). */
export function AdoptPrompt() {
  const id = usePendingAdopt((st) => st.id);
  const sn = useSnapshots((st) => st.list.find((x) => x.id === id));
  const parts = useDirtyParts();
  return sn ? <AdoptDialog key={sn.id} sn={sn} parts={parts} /> : null;
}
/** Its view: model and tests or the model only, keep the current design as a snapshot, then save first, save as, replace, or cancel. */
export function AdoptDialog({ sn, parts }: { sn: Snapshot; parts: { model: boolean; tests: boolean } }) {
  const only = adoptsModelOnly(sn);
  const [part, setPart] = useState<'all' | 'model'>(only ? 'model' : 'all');
  const [keep, setKeep] = useState(true);
  const close = () => usePendingAdopt.setState({ id: null });
  const go = () => { close(); adoptSnapshot(sn.id, part, keep); };
  const unsaved = parts.model || (part === 'all' && parts.tests);
  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label="Use this design" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Use “{sn.name}” as the current design</h3>
        <p>This will replace {REPLACES[part]}. The project keeps its name and its base vehicle.{unsaved ? ' You have unsaved changes there.' : ''}</p>
        <div className="radio-col">
          <label title={only ? 'A car profile has no tests of its own (it runs on yours)' : undefined}><input type="radio" name="adopt-part" checked={part === 'all'} disabled={only} onChange={() => setPart('all')} /> Model and tests</label>
          <label><input type="radio" name="adopt-part" checked={part === 'model'} onChange={() => setPart('model')} /> Model only (your tests kept)</label>
          <label title="Your design as it is now goes to the list first (no file), to compare with or to bring back the same way"><input type="checkbox" checked={keep} onChange={(e) => setKeep(e.target.checked)} /> Keep the current design as a snapshot</label>
        </div>
        <p className="hint">Save / Save as keep the current version on this computer (File → Recents) first.</p>
        <div className="modal-actions">
          <button onClick={close}>Cancel</button>
          <button onClick={() => saveThen(go, close)}>Save</button>
          <button onClick={() => saveAsThen(go, close)}>Save as</button>
          <button className="primary" onClick={go}>Replace</button>
        </div>
      </div>
    </div>
  );
}

/** Before an import replaces something: save first, save as, overwrite, or cancel — or (a project file) add it as a snapshot. */
export function ImportPrompt() {
  const { file, part } = usePendingImport();
  const parts = useDirtyParts();
  // Round 16, R1: when the file was saved, read from it (a snapshot taken from it keeps that time).
  const [at, setAt] = useState<{ file: File; at?: string; atFile?: boolean } | null>(null);
  useEffect(() => {
    if (!file) return;
    let live = true;
    void readFileTime(file).then((t) => { if (live) setAt({ file, ...t }); });
    return () => { live = false; };
  }, [file]);
  return file ? <ImportDialog file={file} part={part} parts={parts} at={at?.file === file ? at : undefined} /> : null;
}
/** The import prompt for `file` (as `part`); `parts`: which of the model and tests have unsaved changes. */
export function ImportDialog({ file, part, parts, at }: { file: File; part: Part | 'settings' | 'tire' | 'aero'; parts: { model: boolean; tests: boolean }; at?: { at?: string; atFile?: boolean } }) {
  const close = () => usePendingImport.setState({ file: null });
  const go = () => {
    close();
    if (part === 'settings') void importSettings(file);
    else if (part === 'tire') void importTireFile(file, 'both');
    else if (part === 'aero') void importAeroFile(file);
    else void importParts(file, part);
  };
  // Tests only: add them after the current tests instead (nothing is replaced, so nothing to save first).
  const add = () => { close(); void importParts(file, 'tests', true); };
  const project = part === 'all' || part === 'model' || part === 'tests';
  const unsaved = part === 'settings' ? false : part === 'tire' || part === 'aero' ? parts.model : (part !== 'tests' && parts.model) || (part !== 'model' && parts.tests);
  const saveFirst = () => {
    if (part === 'settings') { exportSettings(); go(); return; }
    saveThen(go, close);
  };
  const saveAsFirst = async () => {
    if (part === 'settings') {
      const name = await askText('Save the current settings as', 'My settings', { yes: 'Save' });
      if (!name) return;
      download(exportSettingsFile(), `${name}.susp-settings.json`);
      go();
      return;
    }
    saveAsThen(go, close);
  };
  return (
    <div className="modal-backdrop" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label="Import" onMouseDown={(e) => e.stopPropagation()}>
        <h3>Import “{file.name}”</h3>
        {at?.at && <p className="muted small-text import-time">{at.atFile ? 'File date' : 'Saved'} {timeText({ at: at.at })}</p>}
        <p>{part === 'tests' ? 'Add these tests after your current tests, or replace your current tests with them.' : `This will replace ${REPLACES[part]}.`}{unsaved ? ' You have unsaved changes there.' : ''}</p>
        <p className="hint">
          {part === 'settings'
            ? 'Save / Save as export the current settings to a file first.'
            : 'Save / Save as keep the current version on this computer (File → Recents) first.'}
          {project && ' Add as snapshot keeps your design as it is and puts the file beside it in Results, to compare.'}
        </p>
        <div className="modal-actions">
          <button onClick={close}>Cancel</button>
          {project && <button onClick={importPendingAsSnapshot} title="Replace nothing: the whole file (its model and tests) goes to the snapshots, to compare in the Results tab">Add as snapshot</button>}
          <button onClick={saveFirst}>Save</button>
          <button onClick={saveAsFirst}>Save as</button>
          <button className={part === 'tests' ? undefined : 'primary'} onClick={go} title={part === 'tests' ? 'Replace your current tests with the imported ones' : undefined}>{part === 'tests' ? 'Replace' : 'Overwrite'}</button>
          {part === 'tests' && <button className="primary" onClick={add} title="Keep your current tests and add the imported ones after them (a name already used gets a number)">Add to current</button>}
        </div>
      </div>
    </div>
  );
}

/** Short-lived message for saves, imports and their warnings. */
export function Notice() {
  const notice = useApp((s) => s.notice);
  const set = useApp((s) => s.set);
  useEffect(() => {
    // Info notices close by themselves, unless they offer something to do.
    if (!notice || notice.kind !== 'info' || notice.action) return;
    const t = setTimeout(() => set('notice', null), 3500);
    return () => clearTimeout(t);
  }, [notice, set]);
  if (!notice) return null;
  return (
    <div className={`notice notice-${notice.kind}`} role="status">
      <pre><Local text={notice.text} /></pre>
      {notice.action && <button className="chip" onClick={() => { const a = notice.action!; set('notice', null); a.run(); }}>{notice.action.label}</button>}
      <button className="icon-btn" onClick={() => set('notice', null)} title="Dismiss">✕</button>
    </div>
  );
}
