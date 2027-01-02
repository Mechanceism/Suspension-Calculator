/** Round 47, B2: File → *Data folder…* (desktop): where the user's data is, and Open, Move to…, Use another folder. */
import { useEffect, useRef } from 'react';
import { create } from 'zustand';
import { call } from './desktop';
import { useDataFolder, openDataFolder, moveDataFolder, useAnotherDataFolder, rebasedPath, type DataFolder } from './dataFolder';
import { readFolderIn, refreshLibraryFolder } from './libraryFolder';
import { setProjectFile, useProjectFile } from './projects';
import { confirmDiscard, useDirtyParts } from '../fileActions';
import { sizeText } from '../designLibrary';

const useOpen = create<{ open: boolean }>(() => ({ open: false }));
export const openDataFolderDialog = () => {
  useOpen.setState({ open: true });
  useDataFolder.setState({ said: null, error: null });
  void call<DataFolder>('data_folder').then((at) => useDataFolder.setState({ at }), () => undefined);
};

export function DataFolderDialog() {
  const { open } = useOpen();
  const d = useDataFolder();
  const parts = useDirtyParts();
  const close = () => { if (!d.busy) useOpen.setState({ open: false }); };
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') latest.current(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  if (!open) return null;
  const move = () => moveDataFolder(async (m) => {
    // The project shown, if its file was in the folder, is where the copy is now.
    const f = useProjectFile.getState();
    const p = f.path ? rebasedPath(f.path, m.from, m.folder) : null;
    if (p && f.name) setProjectFile({ path: p, name: f.name });
    await refreshLibraryFolder();
  });
  const another = async () => {
    // (The page starts again with the settings there: anything unsaved would be lost then.)
    if (!await confirmDiscard(parts)) return;
    if (!await useAnotherDataFolder()) return;
    useDataFolder.setState({ busy: 'Reading the design library there…' });
    await readFolderIn();
    location.reload();
  };
  const at = d.at;
  return (
    <div className="modal-backdrop">
      <div className="modal data-folder" role="dialog" aria-label="Data folder">
        <h3>Data folder</h3>
        <p>Your projects, snapshots, the design library and your settings are kept in one folder of yours. It stays if the app is updated or uninstalled.</p>
        {at ? <>
          <p><code className="path-text">{at.folder}</code>{at.folder === at.usual ? <span className="muted"> (the usual folder)</span> : null}</p>
          <p className="hint">{at.exists ? `${at.projects} project${at.projects === 1 ? '' : 's'} · ${at.library} library file${at.library === 1 ? '' : 's'} · ${at.settings ? 'your settings' : 'no settings yet'} · ${sizeText(at.bytes)} in all` : 'Nothing is kept there yet.'}</p>
        </> : <p className="hint">Looking…</p>}
        <p className="hint"><b>Move to…</b> moves everything for you: every file is copied and checked against the original, the app switches to the copies, and only then are the old ones removed. If anything fails, nothing changes. <b>Use another folder</b> uses one as it is, such as a data folder you moved yourself or one on another drive; the app then starts again with the settings there.</p>
        {d.busy && <p role="status">{d.busy}</p>}
        {d.said && <p role="status">{d.said}</p>}
        {d.error && <p className="warn-text" role="alert">{d.error}</p>}
        <div className="modal-actions">
          <button onClick={() => { void openDataFolder(); }} disabled={!!d.busy}>Open</button>
          <button onClick={() => { void move(); }} disabled={!!d.busy} title="Pick where: a Suspension Calculator folder is made there and everything moved into it">Move to…</button>
          <button onClick={() => { void another(); }} disabled={!!d.busy} title="Use a data folder that is already there (nothing is copied)">Use another folder…</button>
          <button className="primary" onClick={close} disabled={!!d.busy}>Close</button>
        </div>
      </div>
    </div>
  );
}
