/**
 * Round 26, L5: File → *Live link…*: Blender or Fusion, the add-on's download and how to install and start it, the
 * code, Connect; while linked, its state. And the top bar's badge while a link is on (a click opens the dialog).
 */
import { useState } from 'react';
import { create } from 'zustand';
import { useLive, connectLive, disconnectLive, LIVE_TARGET_NAME, type LiveTarget } from '../live/liveLink';
import { LIVE_PORT } from '../live/liveServerPy';
import { blenderAddonZip, BLENDER_ADDON } from '../live/blenderAddon';
import { fusionAddinZip, FUSION_ADDIN } from '../live/fusionAddin';
import { downloadBlob } from '../fileActions';
import { DETAILS } from './CadExportDialog';

export const useLiveDialog = create<{ open: boolean }>(() => ({ open: false }));
export const openLiveLink = () => useLiveDialog.setState({ open: true });

export function LiveLinkDialog() {
  const open = useLiveDialog((s) => s.open);
  const live = useLive();
  const [target, setTarget] = useState<LiveTarget>(live.target);
  const [code, setCode] = useState('');
  const [port, setPort] = useState(String(live.port));
  if (!open) return null;
  const close = () => useLiveDialog.setState({ open: false });
  const on = live.status === 'paired' || live.status === 'connecting';
  const shown: LiveTarget = on ? live.target : target;
  const name = LIVE_TARGET_NAME[shown];
  const portN = Number(port);
  const portOk = Number.isInteger(portN) && portN >= 1024 && portN <= 65535;
  const connect = () => connectLive(target, code, portN);
  const download = () => {
    if (shown === 'blender') downloadBlob(new Blob([blenderAddonZip() as BlobPart], { type: 'application/zip' }), `${BLENDER_ADDON}.zip`);
    else downloadBlob(new Blob([fusionAddinZip() as BlobPart], { type: 'application/zip' }), `${FUSION_ADDIN}.zip`);
  };
  return (
    <div className="modal-backdrop csv-dialog" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label="Live link" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(680px, 94vw)' }}>
        <h3>Live link</h3>
        <p className="hint">Keep the design up to date in Blender or Fusion as you work, and change it from there: a point moved in Blender or Fusion changes the design here (Undo works). Only this computer can connect, and only with the code the add-on shows.</p>
        <div className="row" style={{ gap: 18 }}>
          {(['blender', 'fusion'] as const).map((t) => (
            <label key={t} className="check-row" style={{ margin: 0 }} title={on ? 'Disconnect first to link the other' : undefined}>
              <input type="radio" name="live-target" checked={shown === t} disabled={on} onChange={() => setTarget(t)} /> {t === 'blender' ? 'Blender' : 'Fusion 360'}
            </label>
          ))}
        </div>
        <h4>1. The {shown === 'blender' ? 'add-on' : 'add-in'} (once)</h4>
        <div className="row" style={{ gap: 10, alignItems: 'baseline' }}>
          <button onClick={download} style={{ flex: "none", whiteSpace: "nowrap" }}>Download the {name} {shown === 'blender' ? 'add-on' : 'add-in'}</button>
          {shown === 'blender'
            ? <span className="hint small-text">Blender 4.2 or later: Edit → Preferences → Add-ons, the ▾ menu at the top right → <b>Install from Disk…</b>, pick the zip (don&apos;t unzip it) and tick it.</span>
            : <span className="hint small-text">Unzip it; in Fusion: Utilities → Add-Ins → Scripts and Add-Ins, the <b>Add-Ins</b> tab, <b>+</b>: pick the {FUSION_ADDIN} folder and Run (tick Run on Startup to keep it).</span>}
        </div>
        <h4>2. Start it</h4>
        <p className="hint small-text">{shown === 'blender'
          ? <>In the 3D view press <b>N</b> for the sidebar: the <b>Suspension</b> tab → <b>Start</b>. It shows a six-digit code.</>
          : <>Open (or create) a parametric design, then Utilities → Add-Ins → <b>Suspension Calculator live</b>. It shows a six-digit code (press it again for the link&apos;s state, or to stop it).</>}</p>
        <h4>3. Its code</h4>
        {!on ? (
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <input aria-label="Code" value={code} placeholder="123456" inputMode="numeric" maxLength={8} style={{ width: 90, fontSize: '1.1em', letterSpacing: 2 }} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && code.trim() && portOk) connect(); }} />
            <button className="primary" disabled={!code.trim() || !portOk} onClick={connect}>Connect</button>
            <label className="hint small-text" title={`The add-on's port (${LIVE_PORT} unless you changed it there)`}>Port <input value={port} style={{ width: 64 }} onChange={(e) => setPort(e.target.value)} /></label>
          </div>
        ) : (
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <span>{live.status === 'connecting' ? `Connecting to ${name}…` : <>Linked to <b>{live.host}</b>{live.file ? <> ({live.file})</> : null} · {live.sent} sent, {live.received} points received</>}</span>
            <button onClick={disconnectLive}>Disconnect</button>
          </div>
        )}
        {live.error && !on ? <p className="warn-text">{live.error}</p> : null}
        {shown === 'blender' ? <>
          <h4>In Blender</h4>
          <div className="row" style={{ gap: 18 }}>
            {DETAILS.map((d) => (
              <label key={d.id} className="check-row" style={{ margin: 0 }} title={d.hint}><input type="radio" name="live-detail" checked={live.blender.detail === d.id} onChange={() => useLive.setState({ blender: { ...live.blender, detail: d.id } })} /> {d.label}</label>
            ))}
          </div>
          <label className="check-row" title="Which way the car faces in Blender (its front view looks along +Y, at a car facing −Y)">The car faces <select value={live.blender.forward} onChange={(e) => useLive.setState({ blender: { ...live.blender, forward: e.target.value as '-Y' | '+Y' } })}><option value="-Y">−Y (Blender&apos;s front view)</option><option value="+Y">+Y</option></select></label>
          <p className="hint small-text">The rig (collection &quot;Suspension Calculator&quot;) follows the design, and the pose the Corner sliders give (their travel and steering on all four corners) or a Tests playback. A hardpoint moved while the car is posed is, as Blender&apos;s panel chooses, locked until the design pose, or taken back to where it would be on the design: said here, with Undo. A point you&apos;ve locked here stays: the move is put back.</p>
        </> : <>
          <h4>In Fusion</h4>
          <p className="hint small-text">The user parameters (<code>FL_UCA_Out_X</code>…) and the sketch &quot;Suspension hardpoints&quot; follow the design, in My CAD&apos;s frame (set under File → Export → Fusion 360 script…). Change a point&apos;s parameters or drag its sketch point and the design changes here. Only the points come back: the sizes, the car and the springs are set from here. A point you&apos;ve locked here stays: the move is put back.</p>
        </>}
        <div className="modal-actions"><button onClick={close}>Close</button></div>
      </div>
    </div>
  );
}

/** The top bar's badge while linked (or linking). */
export function LiveBadge() {
  const status = useLive((s) => s.status);
  const host = useLive((s) => s.host);
  const target = useLive((s) => s.target);
  if (status !== 'paired' && status !== 'connecting') return null;
  return (
    <button className={`live-badge${status === 'paired' ? ' on' : ''}`} onClick={openLiveLink} title={status === 'paired' ? `Live link to ${host}: click for its state, or to disconnect` : `Connecting to ${LIVE_TARGET_NAME[target]}…`}>
      <span className="live-dot" aria-hidden="true" />Live: {LIVE_TARGET_NAME[target]}
    </button>
  );
}

