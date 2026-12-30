/** Round 35, T4: *Set up Aero* — the button in the CFD section, and its window: what it does, its progress, *Aero ready*. */
import { useEffect } from 'react';
import { stopSetupCfd, useCfd } from '../cfd/cfdLink';
import { installAero, linkAeroIfSetUp, openAeroSetup, pickAeroFolder, useAero } from './aero';

const mb = (n: number) => `${Math.round(n / 1e6)} MB`;

/** In the CFD section (desktop): the state in a line, and the button while it isn't set up. */
export function AeroSetupRow() {
  const { has, step } = useAero();
  const cfd = useCfd();
  useEffect(() => { void linkAeroIfSetUp(); }, []);
  const of = cfd.status === 'linked' ? cfd.runner?.openfoam : null;
  if (of) return <p className="small-text" title={has?.program ? `OpenFOAM is in ${has.program}\nThe runs are kept in ${has.runs}` : undefined}><b>Aero ready</b> (OpenFOAM {of.version}).</p>;
  if (step === 'working') return <div className="jm-row"><button className="chip" onClick={() => useAero.setState({ open: true })}>Setting up Aero…</button></div>;
  if (cfd.status === 'connecting') return <p className="small-text">Starting the wind tunnel…</p>;
  if (!has?.can) return null;
  if (has.installed && cfd.status !== 'linked') return <div className="jm-row"><button className="chip" onClick={() => { void linkAeroIfSetUp(); }}>Start the wind tunnel</button></div>;
  return (
    <div className="jm-row">
      <button className="primary" onClick={openAeroSetup} title="Installs OpenFOAM, the free wind-tunnel program this uses">Set up Aero</button>
      <span className="small-text">One time, about 200 MB to download.</span>
    </div>
  );
}

/** Where things go; before the setup, with a way to put them elsewhere. */
function AeroFolders({ change = false }: { change?: boolean }) {
  const has = useAero((s) => s.has);
  if (!has?.program) return null;
  const row = (which: 'program' | 'runs', label: string, tip: string, path: string, usual: boolean) => (
    <div className="aero-folder" title={tip}>
      <span className="muted">{label}</span>
      {change && <span className="aero-folder-do">
        <button className="chip" onClick={() => { void pickAeroFolder(which); }}>Change…</button>
        {!usual && <button className="chip" onClick={() => { void pickAeroFolder(which, true); }}>Usual folder</button>}
      </span>}
      <code>{path}</code>
    </div>
  );
  return (
    <div className="aero-folders">
      {row('program', 'OpenFOAM goes in', 'About 1 GB. A folder of its own is made inside the one you pick, so taking it away touches nothing else.', has.program, has.programDefault)}
      {row('runs', 'Wind-tunnel runs are kept in', 'About 40 MB a Coarse case, 0.5 GB a Medium one, 1 GB a Fine one: a 17-case Medium sweep is about 8 GB.', has.runs, has.runsDefault)}
    </div>
  );
}

export function AeroSetupDialog() {
  const { open, step, first, error, has } = useAero();
  const setup = useCfd((s) => s.setup);
  if (!open) return null;
  const close = () => useAero.setState(step === 'working' ? { open: false } : { open: false, step: 'asking' });
  const stop = () => { void stopSetupCfd(); };
  const at = first ? { text: 'Getting ready', done: first[0], total: first[1] }
    : setup && !setup.ready ? { text: setup.steps[setup.step] ?? 'Working', done: setup.done, total: setup.total } : { text: 'Starting', done: null, total: null };
  return (
    <div className="modal-backdrop">
      <div className="modal" role="dialog" aria-label="Set up Aero">
        <h3>{step === 'ready' ? 'Aero ready' : 'Set up Aero'}</h3>
        {step === 'asking' && <>
          <p>The wind tunnel uses <b>OpenFOAM</b>, a free program. The app can install it for you now.</p>
          <ul className="small-text">
            <li>Download: about 210 MB. It needs 4 GB free while installing and about 1 GB after.</li>
            <li>Everything it installs goes in the folder below. No administrator, no restart.</li>
            <li>To take it away again: Windows Settings → Apps → <i>Suspension Calculator Aero (OpenFOAM)</i>.</li>
          </ul>
          <AeroFolders change />
          {(error ?? has?.trouble) && <p className="warn-text small-text" role="alert">{error ?? has?.trouble}</p>}
        </>}
        {step === 'working' && <>
          <p role="status">{at.text}{at.done != null && at.total ? `: ${mb(at.done)} of ${mb(at.total)}` : '…'}</p>
          <progress style={{ width: '100%' }} {...(at.done != null && at.total ? { value: at.done, max: at.total } : {})} />
          <p className="hint">You can go on working: this window comes back when it’s done.</p>
        </>}
        {step === 'ready' && <><p role="status">OpenFOAM is installed and tested. Aero → Run runs this car’s sweep with it.</p><AeroFolders /></>}
        {step === 'failed' && <p className="warn-text" role="alert">{error}</p>}
        <div className="modal-actions">
          {step === 'asking' && <><button onClick={close}>Not now</button><button className="primary" disabled={!!has?.trouble} onClick={() => { void installAero(); }}>Install</button></>}
          {step === 'working' && <><button onClick={stop} disabled={!setup}>Stop</button><button onClick={close}>Hide</button></>}
          {step === 'failed' && <><button onClick={close}>Close</button><button className="primary" onClick={() => { void installAero(); }}>Try again</button></>}
          {step === 'ready' && <button className="primary" onClick={close}>Close</button>}
        </div>
      </div>
    </div>
  );
}
