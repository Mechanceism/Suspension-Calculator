/**
 * Round 42, G10: the design library in the Results tab: how much is kept and where, whether the browser keeps it for
 * good, Export / Import (.susplib, to share and grow libraries), and the newest drives.
 */
import { useRef, useState } from 'react';
import { Section } from './FieldRows';
import { Hint } from './info';
import {
  useLibrary, askToKeep, exportLibrary, importLibrary, libraryRecent, sizeText, LIBRARY_EXT, LIBRARY_WARN_BYTES, ENGINE_VERSION,
} from '../designLibrary';
import { downloadBlob } from '../fileActions';
import { isDesktop } from '../desktop/desktop';
import { useLibraryFolder, moveLibraryFolder } from '../desktop/libraryFolder';

const when = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso : d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
};

export function LibraryPanel() {
  const lib = useLibrary();
  const folder = useLibraryFolder();
  const input = useRef<HTMLInputElement>(null);
  const [said, setSaid] = useState<string | null>(null);
  const desktop = isDesktop();
  const recent = lib.ready ? libraryRecent(12) : [];
  const doExport = async () => {
    setSaid('Exporting…');
    try {
      const where = await downloadBlob(await exportLibrary(), `Design library${LIBRARY_EXT}`);
      setSaid(where === null ? null : `Exported ${lib.count} drives${where ? ` to ${where}` : ''}.`);
    } catch (e) { setSaid(`Not exported: ${e instanceof Error ? e.message : String(e)}`); }
  };
  const doImport = async (files: File[]) => {
    const said: string[] = [];
    for (const f of files) {
      try {
        const r = await importLibrary(f);
        said.push(`${f.name}: ${r.added} added, ${r.same} already kept${r.differed ? `, ${r.differed} with another time than kept` : ''}${r.bad ? `, ${r.bad} lines not read` : ''}.`);
      } catch (e) { said.push(`${f.name}: not read (${e instanceof Error ? e.message : String(e)}).`); }
    }
    setSaid(said.join(' '));
  };
  return (
    <Section title="Design library" open={false} id="design-library">
      <Hint>Every design the tests drive (rejected tries too) with its time, for every project. A drive made before is given back instead of driven again; later the map and the learned model are built from it. Only drives made here by this engine are given back — imported ones are kept for the map, but a design a run keeps is always driven here.</Hint>
      {!lib.ready
        ? <p className="muted">Opening…</p>
        : (
          <>
            <p>{lib.count ? `${lib.count.toLocaleString()} drives kept (${sizeText(lib.bytes)}).` : 'No drives kept yet: run a test.'}{lib.reused ? ` ${lib.reused.toLocaleString()} given back since the app opened.` : ''}</p>
            {lib.stale > 0 && <p className="hint">{lib.stale.toLocaleString()} were driven by another version of the engine: kept, but not given back (the physics may differ).</p>}
            {lib.differed > 0 && <p className="hint warn-text">{lib.differed.toLocaleString()} drives gave another time than the one kept for the same design. The same run should give the same time: please report it.</p>}
            {lib.bytes > LIBRARY_WARN_BYTES && <p className="hint warn-text">The library is over {sizeText(LIBRARY_WARN_BYTES)}. Nothing is deleted by itself: export it to keep a copy elsewhere if space runs low.</p>}
            {!desktop && lib.kept === 'yes' && <p className="hint">The browser keeps it for good (it isn&apos;t cleared when space runs low). Clearing the site&apos;s data still removes it: export a copy now and then.</p>}
            {!desktop && lib.kept !== 'yes' && (
              <div className="hint warn-text">
                {lib.kept === 'no'
                  ? 'The browser hasn’t promised to keep it: it may clear it when space runs low. Bookmarking the page or using it more often can change that. Export a copy to be sure.'
                  : 'This browser can’t say whether it keeps it for good. Export a copy to be sure.'}
                {' '}<button className="link-btn" onClick={() => void askToKeep()}>Ask again</button>
              </div>
            )}
            {desktop && (folder.at?.folder
              ? <p className="hint">Kept in {folder.at.folder} ({folder.at.keep ? 'left there if the app is uninstalled' : 'with the app’s data: removed with it'}{folder.at.files ? `, ${folder.at.files} files` : ''}).</p>
              : <p className="hint">Where to keep it is asked when the first drive is kept.</p>)}
            {desktop && (
              <div className="jm-row">
                <button className="wide-btn" onClick={() => void moveLibraryFolder(true, true)} title="Keep it in a folder of yours, left there if the app is uninstalled (it gets the whole library)">Choose folder…</button>
                <button className="wide-btn" onClick={() => void moveLibraryFolder(!folder.at?.keep, false)}
                  title={folder.at?.keep ? `With the app’s own data (${folder.at?.withApp ?? ''}), removed if it is uninstalled` : `In ${folder.at?.kept ?? 'Documents'}, left there if the app is uninstalled`}>
                  {folder.at?.keep ? 'Keep with the app' : 'Keep in the data folder'}
                </button>
              </div>
            )}
            {folder.error && <p className="hint warn-text">The library&apos;s folder: {folder.error}</p>}
            <div className="jm-row">
              <button className="wide-btn" disabled={!lib.count} onClick={() => void doExport()} title={`All of it as one file (${LIBRARY_EXT}), to keep a copy or share it`}>Export…</button>
              <button className="wide-btn" onClick={() => input.current?.click()} title={`Add a library file (${LIBRARY_EXT}): designs already kept stay as they are`}>Import…</button>
            </div>
            <input ref={input} type="file" accept={`${LIBRARY_EXT},application/gzip`} multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; if (fs.length) void doImport(fs); e.target.value = ''; }} />
            {said && <p className="hint">{said}</p>}
            {lib.error && <p className="hint warn-text">{lib.error}</p>}
            {recent.length > 0 && (
              <table className="lib-table">
                <thead><tr><th>Test</th><th>Time</th><th>When</th></tr></thead>
                <tbody>
                  {recent.map((r) => (
                    <tr key={r.key} className={r.engine === ENGINE_VERSION ? undefined : 'muted'} title={`${r.here ? 'Driven here' : 'Imported'}${r.engine === ENGINE_VERSION ? '' : ', by another engine version'}`}>
                      <td>{r.test || '—'}</td>
                      <td>{r.time === null ? '—' : `${r.time.toFixed(2)} s`}{r.passed ? '' : ' ✕'}</td>
                      <td>{when(r.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </>
        )}
    </Section>
  );
}
