/**
 * Round 25, Z5: File → Export → *Fusion 360 script…*: the CAD frame (My CAD's axes and origin), what to include, and
 * the download (a zipped script folder), with how to run it in Fusion.
 */
import { useState } from 'react';
import { create } from 'zustand';
import { useApp } from '../store';
import { fusionZip, fusionData, DEFAULT_FUSION, FUSION_SCRIPT, type FusionOptions } from '../fusionExport';
import { cadModel } from '../cadExport';
import { downloadBlob } from '../fileActions';
import { MeasureFromPanel } from './MeasureFrom';

export type CadTarget = 'fusion';
export const useCadExport = create<{ open: CadTarget | null }>(() => ({ open: null }));
export const openCadExport = (t: CadTarget) => useCadExport.setState({ open: t });

export function CadExportDialog() {
  const open = useCadExport((s) => s.open);
  const fileName = useApp((s) => s.fileName);
  const [fusion, setFusion] = useState<FusionOptions>(DEFAULT_FUSION);
  useApp((s) => s.measureFrame); useApp((s) => s.geom); useApp((s) => s.corners);
  if (!open) return null;
  const close = () => useCadExport.setState({ open: null });
  const name = (fileName || 'Untitled').replace(/\.susp\.json$/i, '');
  const s = useApp.getState();
  const model = cadModel(s);
  const data = fusionData(s, fusion, name, model);
  const tick = (k: keyof FusionOptions, label: string, hint: string) => (
    <label className="check-row" title={hint}><input type="checkbox" checked={fusion[k]} onChange={(e) => setFusion({ ...fusion, [k]: e.target.checked })} /> {label}</label>
  );
  return (
    <div className="modal-backdrop csv-dialog" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label="Fusion 360 script" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(720px, 94vw)' }}>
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
        <div className="modal-actions"><button onClick={close}>Close</button></div>
      </div>
    </div>
  );
}
