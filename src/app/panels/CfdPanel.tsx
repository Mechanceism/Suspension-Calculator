/**
 * Round 32, C7: CFD with OpenFOAM, in the Aero tab (round 38; the Aero panel before) — this car's sweep run in a virtual wind tunnel, three ways, all
 * opt-in: import a file (the Aero panel's Import), export the case folders to run yourself, or the linked runner
 * (one Python script where OpenFOAM is). The results come back as a version 2 aero file.
 */
import { useContext, useMemo, useRef, useState } from 'react';
import { Hint } from './info';
import { useApp } from '../store';
import { MESH_LEVELS, openfoamCase, type MeshLevel } from '../../core/cfd/openfoamCase';
import { cfdCarOf, cfdZip, cfdResultsFromFiles, cfdAeroText, caseName } from '../cfd/cfdSetup';
import { useCfd, setCfdOptions, connectCfd, disconnectCfd, submitSweep, cancelJob, removeJob, importJob, setRunnerCores, refreshCfd, savedCfd } from '../cfd/cfdLink';
import { guessUnits, sidewaysText, UNIT_MM, type OwnModel, type OwnUnits, type OwnFrame } from '../cfd/ownShape';
import { parseMeshFile } from '../../core/cfd/importMesh';
import { bounds } from '../../core/cfd/mesh';
import { useLive, requestLiveMesh, codeFromText, LIVE_TARGET_NAME } from '../live/liveLink';
import { cfdRunnerPy, CFD_RUNNER_FILE, CFD_PORT } from '../cfd/runnerPy';
import { ShownContext } from './shown';
import { setupPs1, setupSh, SETUP_PS1_FILE, SETUP_SH_FILE, SETUP_STEPS } from '../cfd/setupScripts';
import { importAeroText } from './AeroPanel';
import { downloadBlob, downloadText } from '../fileActions';
import { More, fmt } from './FieldRows';
import { exportAeroSweep } from '../aeroSweepExport';
import { useDisplay } from '../units';
import { isDesktop } from '../desktop/desktop';
import { AeroSetupRow } from '../desktop/AeroSetup';

const MESH_NAMES: Record<MeshLevel, string> = { coarse: 'Coarse', medium: 'Medium', fine: 'Fine' };
const MESH_HINT: Record<MeshLevel, string> = {
  coarse: 'To try it out: quick, but its numbers are rough.',
  medium: 'For sweeps: the surface refined more, two layers on the walls, small cells in the gap under the floor. In a trial, within 2 % of Fine on drag and lift.',
  fine: 'A check on the numbers that matter: more than twice the cells of Medium, and hours a case.',
};
const millions = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)} M` : `${Math.round(n / 1e3)} k`);
/** Only what the import reads from a run's folder. */
const WANTED = /(^|\/)caseInfo\.json$|(^|\/)postProcessing\/[^/]+\/[^/]+\/(force|moment|forces)\.dat$/;

/**
 * Round 38 (U4): the Aero tab's wind-tunnel steps, one shown at a time. (The tunnel's shape and its case are most of what
 * an edit would cost: only the step shown builds them, and not while its window is out of sight.)
 */
export function CfdStep({ step }: { step: 'shape' | 'mesh' | 'conditions' | 'run' }) {
  return useContext(ShownContext) ? <CfdOpen step={step} /> : null;
}

function CfdOpen({ step }: { step: 'shape' | 'mesh' | 'conditions' | 'run' }) {
  const vehicle = useApp((s) => s.vehicle), corners = useApp((s) => s.corners), tests = useApp((s) => s.tests);
  const notify = useApp((s) => s.notify);
  const cfd = useCfd();
  const disp = useDisplay();
  const o = cfd.options;
  const folder = useRef<HTMLInputElement>(null);
  const modelFile = useRef<HTMLInputElement>(null);
  const live = { status: useLive((x) => x.status), target: useLive((x) => x.target), seenUp: useLive((x) => x.seenUp) };
  const own = cfd.useOwn ? cfd.own : null;
  const [code, setCode] = useState(() => savedCfd().code ?? '');
  const [busy, setBusy] = useState(false);
  const [pasteError, setPasteError] = useState<string | null>(null);
  // The car, its sweep, and one case's mesh (its size; every case's is about the same).
  const built = useMemo(() => {
    try { return { car: cfdCarOf(useApp.getState(), o, own, live.seenUp), error: null }; } catch (e) { return { car: null, error: (e as Error).message }; }
  }, [vehicle, corners, tests, o, own, live.seenUp]);
  const car = built.car;
  // (Your model as it sits in the car: its size and how far its floor is off the road, to see it's placed right.)
  const fit = useMemo(() => {
    if (!car || !own) return null;
    const body = car.shape.parts.filter((p) => !car.shape.wheels.some((w) => w.name === p.name));
    const b = bounds(body);
    return { long: b.hi[2] - b.lo[2], wide: b.hi[0] - b.lo[0], high: b.hi[1] - b.lo[1], floor: b.lo[1] - car.design.groundY, front: b.hi[2], rear: b.lo[2], left: b.hi[0], right: b.lo[0] };
  }, [car, own]);
  const setOwn = (patch: Partial<OwnModel>) => { if (cfd.own) useCfd.setState({ own: { ...cfd.own, ...patch } }); };
  const loadModel = async (f: File | undefined) => {
    if (!f) return;
    const m = parseMeshFile(new Uint8Array(await f.arrayBuffer()), f.name);
    if (!m.parts.length) { notify(`No surface in ${f.name}: an STL or OBJ with triangles (or faces) is needed.`, 'warn'); return; }
    const wb = useApp.getState().vehicle.wheelbase.value;
    useCfd.setState({ own: { name: f.name.replace(/\.[^.]+$/, ''), from: 'file', parts: m.parts, units: guessUnits(m.parts, wb), frame: cfd.own?.frame ?? 'app', wheels: cfd.own?.wheels ?? 'model', notes: m.notes }, useOwn: true });
  };
  const cells = useMemo(() => (car && car.plan[0] ? Object.fromEntries((Object.keys(MESH_LEVELS) as MeshLevel[]).map((m) => [m,
    openfoamCase({ name: caseName(0, car.plan[0]!), shape: car.shape, design: car.design, ref: car.ref, mesh: m, condition: car.plan[0]! }).info.cellsEstimate])) as Record<MeshLevel, number> : null), [car]);
  const desktop = isDesktop();
  const linked = cfd.status === 'linked';

  const exportZip = () => {
    if (!car) return;
    const z = cfdZip(car, o);
    downloadBlob(new Blob([z.bytes as BlobPart], { type: 'application/zip' }), `${z.folder}.zip`);
    notify(`Exported ${z.cases} cases (${MESH_NAMES[o.mesh]}, about ${millions(z.cells)} cells each) as ${z.folder}.zip. Unzip it where OpenFOAM is and run: sh ./Allrun-all (the README says how). Then Import results and pick the folder.`, 'info');
  };
  const importFolder = async (list: FileList | null) => {
    if (!list?.length) return;
    const picked = [...list].filter((f) => WANTED.test(f.webkitRelativePath || f.name));
    const files = await Promise.all(picked.map(async (f) => ({ path: f.webkitRelativePath || f.name, text: await f.text() })));
    const r = cfdResultsFromFiles(files);
    if (!r.results.length) { notify(`No results in that folder${r.skipped.length ? `:\n${r.skipped.join('\n')}` : ': pick the folder the cases are in (with their caseInfo.json files), after running them.'}`, 'warn'); return; }
    const name = (files[0]?.path.split('/')[0] ?? 'CFD').replace(/-cfd$/, '');
    const { text, unsettled } = cfdAeroText(r.results, r.ref ?? car?.ref ?? [0, 0, 0], { name: `${name} (OpenFOAM)`, wheelsAsParts: o.wheelsAsParts });
    importAeroText(text, `${name} (OpenFOAM).json`, [
      ...r.skipped,
      ...(unsettled.length ? [`Not settled (the forces still moving at the end; more iterations or a finer mesh): ${unsettled.join(', ')}.`] : []),
    ]);
  };
  const paste = async () => {
    setPasteError(null);
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { setPasteError('The browser didn\u2019t let the app read the clipboard: paste the code in the box (Ctrl+V), then Connect.'); return; }
    const c = codeFromText(text);
    if (!c) { setPasteError('The clipboard holds no six-digit code: copy the code the runner printed first.'); return; }
    setCode(c);
    connectCfd(c);
  };
  const send = async () => {
    setBusy(true);
    const r = await submitSweep();
    setBusy(false);
    if (r.error) notify(`CFD: ${r.error}`, 'error');
  };

  if (!car) return <p className="hint">{built.error ? `Your model can\u2019t be used: ${built.error}` : 'The car can\u2019t be built yet, so there is nothing to run.'}{built.error && <> <button className="chip" onClick={() => useCfd.setState({ useOwn: false })}>Use the body from the sizes</button></>}</p>;
  return (
    <>
      {step === 'shape' && (
        <>
          <Hint>What goes in the virtual wind tunnel. The wheels turn at the road&apos;s speed.</Hint>
          <div className="jm-row" title="What is put in the tunnel: a body from the car's sizes, or your model of it (from a file, Fusion or Blender)">
            <span className="small-text">Shape</span>
            <button className={`chip${!own ? ' on' : ''}`} onClick={() => useCfd.setState({ useOwn: false })} title="A closed, rounded body over the wheelbase, tracks and ride heights, with the car's wheels and tires">A body from the sizes</button>
            {cfd.own && <button className={`chip${own ? ' on' : ''}`} onClick={() => useCfd.setState({ useOwn: true })}>{cfd.own.name}</button>}
            <button className="chip" onClick={() => modelFile.current?.click()} title="An STL (text or binary: its solids are its parts) or OBJ (its objects or groups)">Load a model…</button>
            {live.status === 'paired' && <button className="chip" onClick={() => { if (requestLiveMesh()) notify(`Asked ${LIVE_TARGET_NAME[live.target]} for the model: the bodies picked there, or every visible one.`, 'info'); }} title={`The bodies picked in ${LIVE_TARGET_NAME[live.target]} (or every visible one, not the app's own), placed as the car is there`}>From {LIVE_TARGET_NAME[live.target]}</button>}
            <input ref={modelFile} type="file" accept=".stl,.obj" hidden onChange={(e) => { void loadModel(e.target.files?.[0]); e.target.value = ''; }} />
          </div>
          {own && cfd.own && (
            <>
              <div className="jm-row">
                <label className="small-text" title="The model's unit (guessed from its size against the wheelbase)">Units{' '}
                  <select value={cfd.own.units} onChange={(e) => setOwn({ units: e.target.value as OwnUnits })}>{(Object.keys(UNIT_MM) as OwnUnits[]).map((u) => <option key={u} value={u}>{u}</option>)}</select>
                </label>
                <label className="small-text" title="Where its axes are: as the car is placed in Fusion or in Blender (each one's Placement), or the app's own (x left, y up, z forward; y 0 at the frame bottom, z 0 at the front axle)">Axes{' '}
                  <select value={cfd.own.frame} onChange={(e) => setOwn({ frame: e.target.value as OwnFrame })}>
                    <option value="fusion">as placed in Fusion</option><option value="blender">as placed in Blender</option><option value="app">the app&apos;s</option>
                  </select>
                </label>
                <label className="small-text" title="Its own wheels (parts named wheel, tire or rim, or of a wheel's size at a wheel) spin with the road; or the app's wheels in their place">Wheels{' '}
                  <select value={cfd.own.wheels} onChange={(e) => setOwn({ wheels: e.target.value as OwnModel['wheels'] })}><option value="model">its own</option><option value="app">the app&apos;s</option></select>
                </label>
              </div>
              {fit && (
                <p className="small-text">
                  In the car: {Math.round(fit.long)} × {Math.round(fit.wide)} × {Math.round(fit.high)} mm (long, wide, high), {Math.round(fit.front)} mm ahead of the front axle to {Math.round(-fit.rear)} mm behind it; {sidewaysText(fit.right, fit.left)}; its floor {Math.round(fit.floor)} mm off the road.
                  {fit.floor < 0 ? <b> Below the road: check its axes and units.</b> : fit.long < 0.8 * car.design.wheelbase || fit.long > 3 * car.design.wheelbase ? <b> Not the car&apos;s length: check its units.</b> : null}
                </p>
              )}
              <p className="small-text"><b>Shape</b>: {car.shapeFrom}. Kept until the app is closed (load it again after).</p>
              {car.notes.map((n, i) => <p key={i} className="hint">{n}</p>)}
            </>
          )}
          {!own && <p className="small-text">A closed, rounded body from the car&apos;s sizes: wheelbase, tracks, ride heights, wheels and tires. Load your own model for its real shape.</p>}
        </>
      )}
      {step === 'mesh' && (
        <>
          <div className="jm-row" title="How fine the mesh is: the cells a case has, and the iterations simpleFoam runs (the last of them averaged).">
            <span className="small-text">Mesh</span>
            {(Object.keys(MESH_LEVELS) as MeshLevel[]).map((m) => (
              <button key={m} className={`chip${o.mesh === m ? ' on' : ''}`} onClick={() => setCfdOptions({ mesh: m })} title={MESH_HINT[m]}>
                {MESH_NAMES[m]}{cells ? ` · ${millions(cells[m])} cells` : ''}
              </button>
            ))}
          </div>
          <Hint>{MESH_HINT[o.mesh]} {MESH_LEVELS[o.mesh].iterations} iterations a case, the last {MESH_LEVELS[o.mesh].average} averaged; about 2.5 GB of memory per million cells.</Hint>
          <label className="check-row" title="Each wheel's forces as an Aero part of its own (a node you can turn off), not in the car's own numbers.">
            <input type="checkbox" checked={o.wheelsAsParts} onChange={() => setCfdOptions({ wheelsAsParts: !o.wheelsAsParts })} />
            The wheels as Aero parts of their own
          </label>

        </>
      )}
      {step === 'conditions' && (
        <>
          <Hint>
            The sweep plan: the ride heights through the car&apos;s travel, yaw and roll, at the tests&apos; speeds, so the result covers how the car is driven.
            Running your own CFD or a wind tunnel? Take the plan as a file, and import the results under <i>In use</i>.
          </Hint>
          <div className="jm-row"><button className="chip" onClick={() => exportAeroSweep()} title="A CSV with a row a condition, its forces to fill in">Export the plan (.csv)</button></div>
          <table className="small-table">
            <thead><tr><th>#</th><th>For</th><th>Speed</th><th title="Ride height at the front / rear axle">Ride height</th><th>Yaw</th><th>Roll</th></tr></thead>
            <tbody>
              {car.plan.map((c, k) => (
                <tr key={k}><td>{k + 1}</td><td>{c.why}</td><td>{disp.format(c.speed, 'm/s', 0)}</td><td>{disp.format(c.rhF, 'mm', 0)} / {disp.format(c.rhR, 'mm', 0)}</td><td>{fmt(c.yaw, 0)}°</td><td>{fmt(c.roll, 1)}°</td></tr>
              ))}
            </tbody>
          </table>
        </>
      )}
      {step === 'run' && (
        <>
          <p className="hint">
            <b>OpenFOAM</b> (openfoam.com, free) runs the {car.plan.length} conditions on the {MESH_NAMES[o.mesh]} mesh{cells ? ` (about ${millions(cells[o.mesh])} cells a case)` : ''}. {desktop ? 'Set up Aero installs what it needs; or run the cases yourself.' : 'Nothing is installed for this: link the runner, or run the cases yourself.'}
          </p>
          {desktop && <AeroSetupRow />}
          {!(desktop && linked) && <h4>The linked runner</h4>}
          <More label={desktop ? 'Advanced: a runner of your own (Linux, WSL, another folder)…' : 'Set up the runner…'}>
            <p className="small-text">
              <b>The setup does it for you:</b>{' '}
              <button className="chip" onClick={() => downloadText(setupPs1(), SETUP_PS1_FILE, 'text/plain')} title="Windows: right-click the file and choose Run with PowerShell">Download the setup for Windows</button>{' '}
              (right-click it → <i>Run with PowerShell</i>) ·{' '}
              <button className="chip" onClick={() => downloadText(setupSh(), SETUP_SH_FILE, 'text/x-shellscript')} title="Linux (Ubuntu or Debian): bash setup-openfoam.sh">for Linux</button>{' '}
              (<code>bash {SETUP_SH_FILE}</code>). Each step is checked first and done only if it&apos;s missing, so it&apos;s safe to run again; at the end it starts the runner, which shows the code to type below.
            </p>
            <ol className="small-text cfd-steps">
              {SETUP_STEPS.map((st) => (
                <li key={st.id} title={`If not: ${st.fix}`}><b>{st.title}</b>{st.windows && !st.linux ? ' (Windows)' : ''}: {st.check}</li>
              ))}
            </ol>
            <p className="small-text">Windows asks for administrator approval once (to install WSL) and to restart once; the setup starts again by itself after the restart. The download is about 2–3 GB. Or by hand:</p>
            <ol className="small-text cfd-steps">
              <li><b>Windows</b>: in PowerShell as administrator, <code>wsl --install</code>, then restart and make a Ubuntu user (about 2–3 GB with OpenFOAM). <b>Linux</b>: nothing to add.</li>
              <li>In Ubuntu: <code>curl https://dl.openfoam.com/add-debian-repo.sh | sudo bash</code>, then <code>sudo apt-get install openfoam2512-default</code> (or the newest that <code>apt-cache search openfoam</code> lists).</li>
              <li><button className="chip" onClick={() => downloadText(cfdRunnerPy(), CFD_RUNNER_FILE, 'text/x-python')}>Download the runner</button> ({CFD_RUNNER_FILE}: Python 3, nothing else to install). In WSL, copy it in: <code>cp /mnt/c/Users/&lt;you&gt;/Downloads/{CFD_RUNNER_FILE} ~/</code></li>
              <li>Start it: <code>python3 ~/{CFD_RUNNER_FILE}</code>. It prints a code: type or paste it below. It keeps its queue in <code>~/sc-cfd</code>, so a sweep carries on if the app is closed. (If the app can&apos;t reach it in WSL, start it with <code>--host 0.0.0.0</code>.)</li>
            </ol>
          </More>
          {!linked && !(desktop && cfd.status === 'connecting') && (
            <div className="jm-row">
              <input aria-label="Runner code" value={code} placeholder="123456" inputMode="numeric" maxLength={8} style={{ width: 90, letterSpacing: 2 }} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && code.trim()) connectCfd(code); }} />
              <button className="chip" disabled={!code.trim() || cfd.status === 'connecting'} onClick={() => connectCfd(code)}>{cfd.status === 'connecting' ? 'Connecting…' : 'Connect'}</button>
              <button className="chip" onClick={() => void paste()} title="Paste the code you copied from the runner, and connect">Paste &amp; connect</button>
            </div>
          )}
          {pasteError && !linked && <p className="hint">{pasteError}</p>}
          {cfd.status === 'error' && cfd.error && <p className="hint">{cfd.error} (port {CFD_PORT})</p>}
          {linked && cfd.runner && (
            <>
              <p className="small-text">
                Linked: {cfd.runner.openfoam ? <>OpenFOAM <b>{cfd.runner.openfoam.version}</b></> : <b>OpenFOAM not found</b>}{cfd.runner.wsl ? ' in WSL' : ''} · cases on{' '}
                <input type="number" min={1} max={cfd.runner.cpus} value={cfd.runner.cores} style={{ width: 44 }} onChange={(e) => void setRunnerCores(Number(e.target.value) || 1)} /> of its {cfd.runner.cpus} cores ·{' '}
                <button className="chip" onClick={() => void refreshCfd()}>Refresh</button> <button className="chip" onClick={disconnectCfd}>Disconnect</button>
              </p>
              {!cfd.runner.openfoam && !desktop && <p className="hint">The runner didn&apos;t find OpenFOAM: install it (Set up, step 2), or start the runner with <code>--openfoam /usr/lib/openfoam/openfoam2512</code>.</p>}
              <div className="jm-row">
                <button className="chip" disabled={busy || !cfd.runner.openfoam} onClick={() => void send()}>Run this car&apos;s sweep ({car.plan.length} cases, {MESH_NAMES[o.mesh]})</button>
              </div>
            </>
          )}
          <h4>Run it yourself</h4>
          <div className="jm-row">
            <button className="chip" onClick={exportZip} title="A folder each case, a script that runs them all (Allrun-all) and a README">Export the cases (.zip)</button>
            <label className="small-text" title="The cores each case runs on in the exported scripts">
              on <input type="number" min={1} max={64} value={o.cores} style={{ width: 48 }} onChange={(e) => setCfdOptions({ cores: Math.max(1, Math.min(64, Math.round(Number(e.target.value) || 1))) })} /> cores
            </label>
            <button className="chip" onClick={() => folder.current?.click()} title="Pick the folder you ran (the one with the cases in it): only their caseInfo.json and force files are read">Import results…</button>
            <input ref={folder} type="file" hidden multiple {...{ webkitdirectory: '', directory: '' }} onChange={(e) => { void importFolder(e.target.files); e.target.value = ''; }} />
          </div>

        </>
      )}
    </>
  );
}

/** The sweeps on the linked runner, and the way their results come in (the Aero tab's results). */
export function CfdJobs() {
  const cfd = useCfd();
  const [importing, setImporting] = useState<string | null>(null);
  if (cfd.status !== 'linked') return <p className="muted small-text">No runner linked: its sweeps show here (step <i>Run</i>).</p>;
  if (!cfd.jobs.length) return <p className="muted small-text">No sweeps yet: start one in step <i>Run</i>.</p>;
  return (
    <table className="small-table">
      <thead><tr><th>Sweep</th><th>Cases</th><th>Now</th><th /></tr></thead>
      <tbody>
        {cfd.jobs.map((j) => {
          const n = (s: string) => j.cases.filter((c) => c.status === s).length;
          const open = n('queued') + n('running') > 0;
          const p = cfd.progress?.job === j.id ? cfd.progress : null;
          const failed = j.cases.filter((c) => c.status === 'failed');
          return (
            <tr key={j.id}>
              <td>{j.name}</td>
              <td title={failed.map((c) => `${c.name}: ${c.error ?? 'failed'}`).join('\n') || undefined}>{n('done')} of {j.cases.length} done{failed.length ? `, ${failed.length} failed` : ''}{n('cancelled') ? `, ${n('cancelled')} cancelled` : ''}</td>
              <td>{p ? `${p.case}: ${p.stage ?? '…'}${p.iteration != null ? ` ${p.iteration}${p.iterations ? ` / ${p.iterations}` : ''}` : ''}` : open ? 'waiting' : cfd.imported.includes(j.id) ? 'imported' : '—'}</td>
              <td>
                {open && <button className="chip" onClick={() => void cancelJob(j.id)}>Cancel</button>}
                {n('done') > 0 && <button className="chip" disabled={importing === j.id} onClick={() => { setImporting(j.id); void importJob(j.id).finally(() => setImporting(null)); }} title={open ? 'Import the cases done so far' : 'Into the Aero panel as a version 2 file'}>{importing === j.id ? 'Importing…' : 'Import'}</button>}
                {!open && <button className="chip" onClick={() => void removeJob(j.id)} title="Delete its cases on the runner">Remove</button>}
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}

/** Each step in short, for the list of steps. */
export function cfdStepNotes(): Record<'shape' | 'mesh' | 'run', string> {
  const c = useCfd.getState(), open = c.jobs.some((j) => j.cases.some((x) => x.status === 'queued' || x.status === 'running'));
  return {
    shape: c.useOwn && c.own ? c.own.name : 'from the car’s sizes', mesh: MESH_NAMES[c.options.mesh],
    run: open ? 'running' : c.status === 'linked' ? (c.runner?.openfoam ? `OpenFOAM ${c.runner.openfoam.version}` : 'linked') : 'not set up',
  };
}
