/**
 * Round 25, Z5–Z6: File → Export → *Fusion 360 script…* and *Blender script…*: what to include and the download (a
 * zipped script folder), with how to run it. Fusion: the CAD frame (My CAD's axes and origin). Blender: its own frame
 * (Z up, the car facing −Y or +Y), the detail (points and links; generic sizes; the Strength window's tubes), the sweeps.
 */
import { useState } from 'react';
import { create } from 'zustand';
import { useApp } from '../store';
import { fusionZip, fusionData, DEFAULT_FUSION, FUSION_SCRIPT, type FusionOptions } from '../fusionExport';
import { blenderZip, sweepFrames, DEFAULT_BLENDER, BLENDER_SCRIPT, BLENDER_COLLECTION, type BlenderOptions, type BlenderDetail } from '../blenderExport';
import { cadModel, fusionModel, placementOf } from '../cadExport';
import { blenderForward, postOf } from '../placement';
import { useLive } from '../live/liveLink';
import { PlacementPanel } from './PlacementPanel';
import { blenderRunOf } from '../blenderRun';
import { mergedCorners, overallTireWidth, rootOf } from '../store';
import { currentResult } from './TestsPanels';
import type { PlaybackFrame } from '../../core/tests/run';
import { downloadBlob } from '../fileActions';

export type CadTarget = 'fusion' | 'blender';
export const useCadExport = create<{ open: CadTarget | null }>(() => ({ open: null }));
export const openCadExport = (t: CadTarget) => useCadExport.setState({ open: t });

export function CadExportDialog() {
  const open = useCadExport((s) => s.open);
  useApp((s) => s.measureFrame); useApp((s) => s.placement); useApp((s) => s.geom); useApp((s) => s.corners);
  if (!open) return null;
  const close = () => useCadExport.setState({ open: null });
  return (
    <div className="modal-backdrop csv-dialog" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label={open === 'fusion' ? 'Fusion 360 script' : 'Blender script'} onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(720px, 94vw)' }}>
        {open === 'fusion' ? <FusionPage /> : <BlenderPage />}
        <div className="modal-actions"><button onClick={close}>Close</button></div>
      </div>
    </div>
  );
}

const fileBase = (fileName: string | null) => (fileName || 'Untitled').replace(/\.susp\.json$/i, '');

function FusionPage() {
  const fileName = useApp((s) => s.fileName);
  const [fusion, setFusion] = useState<FusionOptions>(DEFAULT_FUSION);
  const seenUp = useLive((x) => x.seenUp);
  const name = fileBase(fileName);
  const s = useApp.getState();
  const model = fusionModel(s, seenUp);
  const data = fusionData(s, fusion, name, model, seenUp);
  const tick = (k: keyof FusionOptions, label: string, hint: string) => (
    <label className="check-row" title={hint}><input type="checkbox" checked={fusion[k]} onChange={(e) => setFusion({ ...fusion, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <>
      <h3>Fusion 360 script</h3>
      <p className="hint">A script for Fusion that sets the design&apos;s <b>user parameters</b> (every point&apos;s X, Y and Z, named like <code>FL_UCA_Out_X</code>) and builds a <b>3D sketch</b> of the points and links. Run it again after a new export: the parameters update in place, so whatever in your model refers to them follows, and the sketch&apos;s points move in place (never rebuilt, so joints, projections and Pipes on them stay).</p>
      <h4>Placement in Fusion</h4>
      <PlacementPanel target="fusion" />
      <h4>Include</h4>
      {tick('sketch', 'The hardpoint sketch (points and links)', 'Kept and brought up to date from the parameters each run (points moved in place; lines you draw in it stay): "Suspension hardpoints" in the component "Suspension Calculator", which the script places as Placement in Fusion says')}
      {tick('sizes', 'Wheel and tire sizes, static camber and toe (per corner)', 'FL_Tire_Dia, FL_Rim_Wid, FL_Whl_Offset, FL_Whl_Camber…')}
      {tick('car', 'Wheelbase, tracks and ride heights', 'Wheelbase, Front_Track, Rear_Track, Ride_Height_Front / Rear (when set)')}
      {tick('springs', 'Spring rates and free lengths', 'FL_Sprg_Rate (N/mm, unitless in Fusion), FL_Sprg_FreeLen')}
      <p className="hint small-text">{data.parameters.length} parameters, {model.points.length} points, {model.lines.length} links.</p>
      <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="primary" onClick={() => downloadBlob(new Blob([fusionZip(useApp.getState(), fusion, name, seenUp) as BlobPart], { type: 'application/zip' }), `${FUSION_SCRIPT}.zip`)}>Download the script (.zip)</button>
      </div>
      <ol className="hint small-text">
        <li>Unzip it; keep the <code>{FUSION_SCRIPT}</code> folder (the <code>.py</code> and <code>.manifest</code> inside).</li>
        <li>In Fusion: <b>Utilities → Add-Ins → Scripts and Add-Ins</b>, then <b>+</b> and pick that folder.</li>
        <li>Open your design (with design history on), select <b>{FUSION_SCRIPT}</b> and <b>Run</b>.</li>
      </ol>
      <p className="hint small-text">For changes here to show in Fusion as you make them (and back), use <b>Linking menu</b> instead: it uses this placement too.</p>
    </>
  );
}

export const DETAILS: { id: BlenderDetail; label: string; hint: string }[] = [
  { id: 'points', label: 'Points and links', hint: 'An empty per hardpoint and a bone per link: parent your own models to the bones (the default).' },
  { id: 'generic', label: 'Generic sizes', hint: 'Also a tube on every link, a ball on every joint, and the wheels and tires at their sizes, to render as it is.' },
  { id: 'strength', label: 'Sizes from the Strength window', hint: 'As generic, but each link given a tube in the Strength window at that tube\u2019s diameter (shown in orange); the rest generic.' },
];

function BlenderPage() {
  const fileName = useApp((s) => s.fileName);
  const [o, setO] = useState<BlenderOptions>(DEFAULT_BLENDER);
  const [busy, setBusy] = useState(false);
  const name = fileBase(fileName);
  const s = useApp.getState();
  const model = cadModel(s);
  const steered = Object.values(s.settings).some((x) => x?.steered);
  // (Z7: the tests with a run of this design to play back, its frames over time or state to state.)
  const runs = s.tests.flatMap((t) => { const r = currentResult(t.id); const f = r?.ride?.frames ?? r?.frames; return f && f.length > 1 ? [{ test: t, frames: f as PlaybackFrame[] }] : []; });
  const [runId, setRunId] = useState<string>(() => runs[0]?.test.id ?? '');
  const picked = runs.find((r) => r.test.id === runId) ?? runs[0];
  const asRun = o.motion === 'run' && !!picked;
  const runOf = () => {
    if (!picked) return null;
    const st = useApp.getState();
    const d = mergedCorners(st)[rootOf('FL', st.links)];
    const carWidth = (2 * Math.abs(d.geom.points.wheelCenter[0].value) + overallTireWidth(d.geom)) / 1000;
    return blenderRunOf(picked.test, picked.frames, carWidth);
  };
  const runSeconds = picked ? picked.frames[picked.frames.length - 1]!.t - picked.frames[0]!.t : 0;
  const { frames, markers } = asRun ? { frames: { length: Math.max(2, Math.floor(runSeconds * o.fps) + 1) }, markers: [] as [string, number][] } : sweepFrames({ ...o, sweeps: { ...o.sweeps, steer: o.sweeps.steer && steered } }, { bump: Math.abs(s.bump), droop: Math.abs(s.droop), rack: Math.abs(s.steer.rackLimit.value) });
  const sweep = (k: keyof BlenderOptions['sweeps'], label: string, hint: string, off?: string) => (
    <label className="check-row" title={off ?? hint}><input type="checkbox" checked={o.sweeps[k] && !off} disabled={!!off} onChange={(e) => setO({ ...o, sweeps: { ...o.sweeps, [k]: e.target.checked } })} /> {label}</label>
  );
  const download = () => {
    setBusy(true);
    // (Solving every frame takes a moment: let the button show it first.)
    setTimeout(() => {
      try { const pl = placementOf(useApp.getState(), 'blender'); downloadBlob(new Blob([blenderZip(useApp.getState(), { ...o, forward: blenderForward(pl), post: postOf(pl), motion: asRun ? 'run' : 'sweeps' }, name, asRun ? runOf() : null) as BlobPart], { type: 'application/zip' }), `${BLENDER_SCRIPT}.zip`); }
      catch (e) { useApp.getState().notify(`The Blender script couldn't be built: ${e instanceof Error ? e.message : String(e)}`, 'warn'); }
      finally { setBusy(false); }
    }, 30);
  };
  return (
    <>
      <h3>Blender script</h3>
      <p className="hint">A script for Blender that builds the car&apos;s suspension in the collection <b>{BLENDER_COLLECTION}</b>: an <b>empty</b> per hardpoint and an armature with a <b>bone</b> per link (and a wheel bone per hub), with its motion keyed on the timeline: the sweeps, or a test run on its course. Parent your own models to the bones and they move as the parts do; or have the script add simple models to render as they are. Run it again after a new export: the collection is rebuilt.</p>
      <h4>Detail</h4>
      <div className="row" style={{ gap: 18 }}>
        {DETAILS.map((d) => (
          <label key={d.id} className="check-row" style={{ margin: 0 }} title={d.hint}><input type="radio" name="blender-detail" checked={o.detail === d.id} onChange={() => setO({ ...o, detail: d.id })} /> {d.label}</label>
        ))}
      </div>
      <p className="hint small-text">{DETAILS.find((d) => d.id === o.detail)!.hint}</p>
      <h4>Motion</h4>
      <div className="row" style={{ gap: 18 }}>
        <label className="check-row" style={{ margin: 0 }} title="The suspension's own motion, the chassis held still"><input type="radio" name="blender-motion" checked={!asRun} onChange={() => setO({ ...o, motion: 'sweeps' })} /> The sweeps</label>
        <label className="check-row" style={{ margin: 0 }} title={runs.length ? 'The car driven round a test\u2019s course as its last run drove it, with the road and cameras' : 'Run a test in the Tests tab first (a run of this design)'}><input type="radio" name="blender-motion" checked={asRun} disabled={!runs.length} onChange={() => setO({ ...o, motion: 'run' })} /> A test run{runs.length ? '' : ' (run a test first)'}</label>
        {asRun && (
          <select value={picked!.test.id} onChange={(e) => setRunId(e.target.value)} title="The test whose last run is played back">
            {runs.map((r) => <option key={r.test.id} value={r.test.id}>{r.test.name}</option>)}
          </select>
        )}
      </div>
      {asRun ? <>
        <p className="hint small-text">The road as a mesh, the car driven along it as the run drove it (its travels, steering and wheels turning), a chase camera (the scene&apos;s), one overhead and trackside cameras that turn to follow the car.</p>
        <label className="check-row" title="Timeline markers bound to the trackside cameras: the scene's camera switches to the nearest as the car passes, as TV coverage does"><input type="checkbox" checked={o.trackside} onChange={(e) => setO({ ...o, trackside: e.target.checked })} /> Switch between the trackside cameras as the car passes them</label>
      </> : <>
      {sweep('bump', `Bump and droop (+${Math.abs(s.bump)} / \u2212${Math.abs(s.droop)} mm, the Corner tab's range)`, 'Every wheel up to full bump and down to full droop together, 2 s')}
      {sweep('roll', 'Roll (left up, right down, and back)', 'The left wheels up as the right go down, by the smaller of bump and droop, 2 s')}
      {sweep('steer', 'Steering, lock to lock', 'The rack to each lock and back, 3 s', steered ? undefined : 'No corner steers (Vehicle tab)')}
      </>}
      <div className="row" style={{ flexWrap: 'wrap', gap: 16 }}>
        <label title="The scene's frame rate (the sweeps keep their length in seconds)">Frame rate{' '}
          <select value={o.fps} onChange={(e) => setO({ ...o, fps: Number(e.target.value) as BlenderOptions['fps'] })}>
            {[24, 30, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
          </select>
        </label>
      </div>
      <h4>Placement in Blender</h4>
      <PlacementPanel target="blender" />
      <p className="hint small-text">{model.points.length} points, {model.lines.length} links, {frames.length} frames{asRun ? ` (${runSeconds.toFixed(1)} s of ${picked!.test.name})` : markers.length > 1 ? ` (${markers.slice(1).map((m) => m[0].toLowerCase()).join(', ')})` : ' (no motion)'}. Metres, Z up{asRun ? '; the car in the run\u2019s world (the course starting at the origin, heading +X)' : ', the origin on the ground under the middle of the wheelbase'}, then the placement.</p>
      <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="primary" disabled={busy} onClick={download}>{busy ? 'Building\u2026' : 'Download the script (.zip)'}</button>
      </div>
      <ol className="hint small-text">
        <li>Unzip it. In Blender (2.93 or later), open the <b>Scripting</b> workspace.</li>
        <li><b>Text → Open</b>, pick <code>{BLENDER_SCRIPT}.py</code>, then <b>Run Script</b>.</li>
        <li>To attach a model: select it, then the rig; in Pose Mode select the bone; <b>Ctrl+P → Bone</b>. Wheels go on the <code>FL_Wheel_Spin</code> bones.</li>
      </ol>
      <p className="hint small-text">For changes here to show in Blender as you make them (and back), use <b>Linking menu</b>: it uses this placement too.</p>
    </>
  );
}
