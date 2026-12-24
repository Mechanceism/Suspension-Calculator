/**
 * Round 25, Z5–Z6: File → Export → *Fusion 360 script…* and *Blender script…*: what to include and the download (a
 * zipped script folder), with how to run it. Fusion: the CAD frame (My CAD's axes and origin). Blender: its own frame
 * (Z up, the car facing −Y or +Y), the detail (points and links; generic sizes; the Strength menu's tubes), the sweeps.
 */
import { useState } from 'react';
import { create } from 'zustand';
import { useApp } from '../store';
import { fusionZip, fusionData, DEFAULT_FUSION, FUSION_SCRIPT, type FusionOptions } from '../fusionExport';
import { blenderZip, sweepFrames, DEFAULT_BLENDER, BLENDER_SCRIPT, BLENDER_COLLECTION, type BlenderOptions, type BlenderDetail } from '../blenderExport';
import { cadModel } from '../cadExport';
import { downloadBlob } from '../fileActions';
import { MeasureFromPanel } from './MeasureFrom';

export type CadTarget = 'fusion' | 'blender';
export const useCadExport = create<{ open: CadTarget | null }>(() => ({ open: null }));
export const openCadExport = (t: CadTarget) => useCadExport.setState({ open: t });

export function CadExportDialog() {
  const open = useCadExport((s) => s.open);
  useApp((s) => s.measureFrame); useApp((s) => s.geom); useApp((s) => s.corners);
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
  const name = fileBase(fileName);
  const s = useApp.getState();
  const model = cadModel(s);
  const data = fusionData(s, fusion, name, model);
  const tick = (k: keyof FusionOptions, label: string, hint: string) => (
    <label className="check-row" title={hint}><input type="checkbox" checked={fusion[k]} onChange={(e) => setFusion({ ...fusion, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <>
      <h3>Fusion 360 script</h3>
      <p className="hint">A script for Fusion that sets the design&apos;s <b>user parameters</b> (every point&apos;s X, Y and Z, named like <code>FL_UCA_Out_X</code>) and builds a <b>3D sketch</b> of the points and links. Run it again after a new export: the parameters update in place, so whatever in your model refers to them follows, and the sketch is rebuilt.</p>
      <h4>The CAD frame</h4>
      <MeasureFromPanel corner="FL" cadOnly />
      <h4>Include</h4>
      {tick('sketch', 'The hardpoint sketch (points and links)', 'Rebuilt from the parameters each run: "Suspension hardpoints" in the root component')}
      {tick('sizes', 'Wheel and tire sizes, static camber and toe (per corner)', 'FL_Tire_Dia, FL_Rim_Wid, FL_Whl_Offset, FL_Whl_Camber…')}
      {tick('car', 'Wheelbase, tracks and ride heights', 'Wheelbase, Front_Track, Rear_Track, Ride_Height_Front / Rear (when set)')}
      {tick('springs', 'Spring rates and free lengths', 'FL_Sprg_Rate (N/mm, unitless in Fusion), FL_Sprg_FreeLen')}
      <p className="hint small-text">{data.parameters.length} parameters, {model.points.length} points, {model.lines.length} links.</p>
      <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="primary" onClick={() => downloadBlob(new Blob([fusionZip(useApp.getState(), fusion, name) as BlobPart], { type: 'application/zip' }), `${FUSION_SCRIPT}.zip`)}>Download the script (.zip)</button>
      </div>
      <ol className="hint small-text">
        <li>Unzip it; keep the <code>{FUSION_SCRIPT}</code> folder (the <code>.py</code> and <code>.manifest</code> inside).</li>
        <li>In Fusion: <b>Utilities → Add-Ins → Scripts and Add-Ins</b>, then <b>+</b> and pick that folder.</li>
        <li>Open your design (with design history on), select <b>{FUSION_SCRIPT}</b> and <b>Run</b>.</li>
      </ol>
      <p className="hint small-text">A live link (changes here showing in Fusion as you make them) comes with the add-in, later.</p>
    </>
  );
}

const DETAILS: { id: BlenderDetail; label: string; hint: string }[] = [
  { id: 'points', label: 'Points and links', hint: 'An empty per hardpoint and a bone per link: parent your own models to the bones (the default).' },
  { id: 'generic', label: 'Generic sizes', hint: 'Also a tube on every link, a ball on every joint, and the wheels and tires at their sizes, to render as it is.' },
  { id: 'strength', label: 'Sizes from the Strength menu', hint: 'As generic, but each link given a tube in the Strength menu at that tube\u2019s diameter (shown in orange); the rest generic.' },
];

function BlenderPage() {
  const fileName = useApp((s) => s.fileName);
  const [o, setO] = useState<BlenderOptions>(DEFAULT_BLENDER);
  const [busy, setBusy] = useState(false);
  const name = fileBase(fileName);
  const s = useApp.getState();
  const model = cadModel(s);
  const steered = Object.values(s.settings).some((x) => x?.steered);
  const { frames, markers } = sweepFrames({ ...o, sweeps: { ...o.sweeps, steer: o.sweeps.steer && steered } }, { bump: Math.abs(s.bump), droop: Math.abs(s.droop), rack: Math.abs(s.steer.rackLimit.value) });
  const sweep = (k: keyof BlenderOptions['sweeps'], label: string, hint: string, off?: string) => (
    <label className="check-row" title={off ?? hint}><input type="checkbox" checked={o.sweeps[k] && !off} disabled={!!off} onChange={(e) => setO({ ...o, sweeps: { ...o.sweeps, [k]: e.target.checked } })} /> {label}</label>
  );
  const download = () => {
    setBusy(true);
    // (Solving every frame takes a moment: let the button show it first.)
    setTimeout(() => {
      try { downloadBlob(new Blob([blenderZip(useApp.getState(), o, name) as BlobPart], { type: 'application/zip' }), `${BLENDER_SCRIPT}.zip`); }
      catch (e) { useApp.getState().notify(`The Blender script couldn't be built: ${e instanceof Error ? e.message : String(e)}`, 'warn'); }
      finally { setBusy(false); }
    }, 30);
  };
  return (
    <>
      <h3>Blender script</h3>
      <p className="hint">A script for Blender that builds the car&apos;s suspension in the collection <b>{BLENDER_COLLECTION}</b>: an <b>empty</b> per hardpoint and an armature with a <b>bone</b> per link (and a wheel bone per hub), with the sweeps keyed on the timeline. Parent your own models to the bones and they move as the parts do; or have the script add simple models to render as they are. Run it again after a new export: the collection is rebuilt.</p>
      <h4>Detail</h4>
      <div className="row" style={{ gap: 18 }}>
        {DETAILS.map((d) => (
          <label key={d.id} className="check-row" style={{ margin: 0 }} title={d.hint}><input type="radio" name="blender-detail" checked={o.detail === d.id} onChange={() => setO({ ...o, detail: d.id })} /> {d.label}</label>
        ))}
      </div>
      <p className="hint small-text">{DETAILS.find((d) => d.id === o.detail)!.hint}</p>
      <h4>Motion</h4>
      {sweep('bump', `Bump and droop (+${Math.abs(s.bump)} / \u2212${Math.abs(s.droop)} mm, the Corner tab's range)`, 'Every wheel up to full bump and down to full droop together, 2 s')}
      {sweep('roll', 'Roll (left up, right down, and back)', 'The left wheels up as the right go down, by the smaller of bump and droop, 2 s')}
      {sweep('steer', 'Steering, lock to lock', 'The rack to each lock and back, 3 s', steered ? undefined : 'No corner steers (Vehicle tab)')}
      <div className="row" style={{ flexWrap: 'wrap', gap: 16 }}>
        <label title="The scene's frame rate (the sweeps keep their length in seconds)">Frame rate{' '}
          <select value={o.fps} onChange={(e) => setO({ ...o, fps: Number(e.target.value) as BlenderOptions['fps'] })}>
            {[24, 30, 60].map((f) => <option key={f} value={f}>{f} fps</option>)}
          </select>
        </label>{' '}
        <label title="Blender's front view looks along +Y, so a car facing −Y shows its front there">The car faces{' '}
          <select value={o.forward} onChange={(e) => setO({ ...o, forward: e.target.value as BlenderOptions['forward'] })}>
            <option value="-Y">−Y (front view shows its front)</option>
            <option value="+Y">+Y</option>
          </select>
        </label>
      </div>
      <p className="hint small-text">{model.points.length} points, {model.lines.length} links, {frames.length} frames{markers.length > 1 ? ` (${markers.slice(1).map((m) => m[0].toLowerCase()).join(', ')})` : ' (no motion)'}. Metres, Z up, the origin on the ground under the middle of the wheelbase.</p>
      <div className="modal-actions" style={{ justifyContent: 'flex-start' }}>
        <button className="primary" disabled={busy} onClick={download}>{busy ? 'Building\u2026' : 'Download the script (.zip)'}</button>
      </div>
      <ol className="hint small-text">
        <li>Unzip it. In Blender (2.93 or later), open the <b>Scripting</b> workspace.</li>
        <li><b>Text → Open</b>, pick <code>{BLENDER_SCRIPT}.py</code>, then <b>Run Script</b>.</li>
        <li>To attach a model: select it, then the rig; in Pose Mode select the bone; <b>Ctrl+P → Bone</b>. Wheels go on the <code>FL_Wheel_Spin</code> bones.</li>
      </ol>
      <p className="hint small-text">The course and a test run (the car driven round it, with cameras) come next; a live link, later.</p>
    </>
  );
}
