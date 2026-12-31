/**
 * Round 26, L5: Linking → *Blender…* / *Fusion 360…*: Blender or Fusion, the add-on's download and how to install and start it, the
 * code, Connect; while linked, its state. And the top bar's badge while a link is on (a click opens the dialog).
 */
import { useState } from 'react';
import { useApp } from '../store';
import { create } from 'zustand';
import { useLive, connectLive, disconnectLive, resolveSync, takeOriginFit, savedLink, setLivePaused, codeFromText, LIVE_TARGET_NAME, type LiveTarget } from '../live/liveLink';
import { LIVE_PORT } from '../live/liveServerPy';
import { blenderAddonZip, BLENDER_ADDON } from '../live/blenderAddon';
import { fusionAddinZip, FUSION_ADDIN } from '../live/fusionAddin';
import { downloadBlob } from '../fileActions';
import { DETAILS } from './CadExportDialog';
import { PlacementPanel } from './PlacementPanel';

export const useLiveDialog = create<{ open: boolean; target?: LiveTarget }>(() => ({ open: false }));
/** Opened at an add-on (from the Linking menu), or as it was left. */
export const openLiveLink = (target?: LiveTarget) => useLiveDialog.setState({ open: true, ...(target ? { target } : {}) });

export function LiveLinkDialog() {
  const open = useLiveDialog((s) => s.open);
  const live = useLive();
  const target = useLiveDialog((s) => s.target) ?? live.target;
  const setTarget = (t: LiveTarget) => useLiveDialog.setState({ target: t });
  const [code, setCode] = useState(() => savedLink()?.code ?? '');
  const [port, setPort] = useState(String(live.port));
  const [pasteError, setPasteError] = useState<string | null>(null);
  if (!open) return null;
  const close = () => useLiveDialog.setState({ open: false });
  const on = live.status === 'paired' || live.status === 'connecting' || live.status === 'waiting';
  const shown: LiveTarget = on ? live.target : target;
  const name = LIVE_TARGET_NAME[shown];
  const portN = Number(port);
  const portOk = Number.isInteger(portN) && portN >= 1024 && portN <= 65535;
  const connect = () => connectLive(target, code, portN);
  // Round 27, P10: the code just copied in the add-on (its Copy code), pasted and linked in one press.
  const pasteConnect = async () => {
    setPasteError(null);
    let text = '';
    try { text = await navigator.clipboard.readText(); }
    catch { setPasteError('The browser didn\u2019t let the app read the clipboard: paste the code in the box (Ctrl+V), then Connect.'); return; }
    const c = codeFromText(text);
    if (!c) { setPasteError(`The clipboard holds no six-digit code${text.trim() ? ` (it has \u201c${text.trim().slice(0, 24)}\u201d)` : ''}: press Copy code in ${name} first.`); return; }
    setCode(c);
    connectLive(target, c, portN);
  };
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
          ? <>In the 3D view press <b>N</b> for the sidebar: the <b>Suspension</b> tab → <b>Start</b>. It shows a six-digit code (<i>Copy</i> beside it copies it, for <b>Paste and connect</b> below).</>
          : <>Open (or create) a parametric design, then Utilities → Add-Ins → <b>Suspension Calculator live</b>. Its dialog shows a six-digit code (<i>Copy code</i> copies it, for <b>Paste and connect</b> below), and says <i>Connected</i> once the app links (then OK). Pressed while linked, it asks whether to stop.</>}</p>
        <p className="hint small-text">The code is kept on both sides: next time (the app or {name} opened again) the app links again by itself, and if the two differ it asks which to keep. {shown === 'blender' ? 'The panel\u2019s' : 'The dialog\u2019s'} <i>New code</i> makes another.</p>
        <h4>3. Its code</h4>
        {!on ? (
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <input aria-label="Code" value={code} placeholder="123456" inputMode="numeric" maxLength={8} style={{ width: 90, fontSize: '1.1em', letterSpacing: 2 }} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && code.trim() && portOk) connect(); }} />
            <button className="primary" disabled={!code.trim() || !portOk} onClick={connect}>Connect</button>
            <button disabled={!portOk} onClick={() => void pasteConnect()} title={`The code you copied in ${name} (its Copy code), pasted and linked in one press`}>Paste and connect</button>
            <label className="hint small-text" title={`The add-on's port (${LIVE_PORT} unless you changed it there)`}>Port <input value={port} style={{ width: 64 }} onChange={(e) => setPort(e.target.value)} /></label>
          </div>
        ) : (
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <span>{live.status === 'connecting' ? `Connecting to ${name}…` : live.status === 'waiting' ? <>Waiting for {name}: the app links again by itself once its live link is running (it tries every few seconds).</> : <>Linked to <b>{live.host}</b>{live.file ? <> ({live.file})</> : null} · {live.sent} sent, {live.received} values received</>}</span>
            <button onClick={disconnectLive} title={live.status === 'waiting' ? 'Stop trying (Connect again to link)' : 'Disconnect (the app won\u2019t link again by itself until you Connect)'}>{live.status === 'waiting' ? 'Stop' : 'Disconnect'}</button>
          </div>
        )}
        {live.error && !on ? <p className="warn-text">{live.error}</p> : null}
        {pasteError && !on ? <p className="warn-text">{pasteError}</p> : null}
        {shown === 'blender' ? <>
          <h4>In Blender</h4>
          <div className="row" style={{ gap: 18 }}>
            {DETAILS.map((d) => (
              <label key={d.id} className="check-row" style={{ margin: 0 }} title={d.hint}><input type="radio" name="live-detail" checked={live.blender.detail === d.id} onChange={() => useLive.setState({ blender: { ...live.blender, detail: d.id } })} /> {d.label}</label>
            ))}
          </div>
          <h4>Placement in Blender</h4>
          <PlacementPanel target="blender" />
          <p className="hint small-text">The rig (collection &quot;Suspension Calculator&quot;) follows the design, and the pose the Corner sliders give (their travel and steering on all four corners) or a Tests playback. A hardpoint moved while the car is posed is, as Blender&apos;s panel chooses, locked until the design pose, or taken back to where it would be on the design: said here, with Undo. A point you&apos;ve locked here stays: the move is put back.</p>
        </> : <>
          <h4>Placement in Fusion</h4>
          <PlacementPanel target="fusion" />
          <p className="hint small-text">The user parameters (<code>FL_UCA_Out_X</code>…) and the sketch &quot;Suspension hardpoints&quot; follow the design, in the component <b>Suspension Calculator</b>, placed as above (saved with the project; the Fusion script uses it too). Move, turn or joint that component in Fusion and the placement&apos;s turn and move here follow it (the points&apos; parameters are in the component&apos;s own frame). In a <i>Part</i> design (Fusion allows only one component there) the sketch is in its root instead, placed by the add-in as above; use an Assembly design to move it with Fusion&apos;s Move. Change a parameter there (a point&apos;s, the wheelbase, a track, a ride height, a size, a spring) or drag a sketch point, and the design changes here, as if typed here (the wheelbase and tracks as Whole car → Key dimensions sets them; Undo works). A value you&apos;ve locked here stays: the change is put back.</p>
        </>}
        <div className="modal-actions"><button onClick={close}>Close</button></div>
      </div>
    </div>
  );
}

/**
 * Round 27, P3: on linking, the app's design and Blender's or Fusion's differ (a change made while apart): which to
 * keep. The hint: which side changed since they were last linked (the add-on's file keeps that record).
 */
export function LiveSyncDialog() {
  const sync = useLive((s) => s.sync);
  const target = useLive((s) => s.target);
  const host = useLive((s) => s.host);
  const file = useLive((s) => s.file);
  const fileName = useApp((s) => s.fileName);
  if (!sync) return null;
  const name = LIVE_TARGET_NAME[target];
  const pts = sync.diffs.filter((d) => d.kind === 'point').length, params = sync.diffs.length - pts;
  const what = [pts ? `${pts} point${pts === 1 ? '' : 's'}` : '', params ? `${params} parameter${params === 1 ? '' : 's'}` : ''].filter(Boolean).join(' and ');
  const since = sync.syncedAt ? `Since they were last linked (${sync.syncedAt}${sync.syncedProject ? `, the project ${sync.syncedProject}` : ''}): ` : '';
  const hint = sync.cadChanged === null
    ? `${file ?? `This ${name} file`} has no record of being linked to the app, so it can’t tell which is newer.`
    : sync.cadChanged && sync.appChanged ? `${since}both changed.`
      : sync.cadChanged ? `${since}${name} changed; the app’s design didn’t.`
        : `${since}the app’s design changed; ${name}’s didn’t.`;
  const thisProject = (fileName || 'Untitled').replace(/\.susp\.json$/i, '');
  const other = sync.syncedProject && sync.syncedProject !== thisProject ? <p className="hint warn-text">{file ?? 'That file'} was last linked to the project <b>{sync.syncedProject}</b>; this one is <b>{thisProject}</b>.</p> : null;
  const fmt = (v: number[]) => v.map((x) => Number(x.toFixed(target === 'blender' ? 5 : 3))).join(', ');
  const unit = target === 'blender' ? ' m' : '';
  const shown = sync.diffs.slice(0, 8);
  const appBtn = <button className={sync.recommend === 'app' ? 'primary' : ''} onClick={() => resolveSync('app')} title={`${name} is set to the app's design`}>Use the app&apos;s</button>;
  const cadBtn = <button className={sync.recommend === 'cad' ? 'primary' : ''} onClick={() => resolveSync('cad')} title={`The app's design takes ${name}'s values (Undo works)`}>Use {name}&apos;s</button>;
  return (
    <div className="modal-backdrop csv-dialog">
      <div className="modal" role="dialog" aria-label="Which is newer" style={{ width: 'min(640px, 94vw)' }}>
        <h3>{host ?? name} and the app differ</h3>
        <p>{what} differ between the app&apos;s design and {file ? <b>{file}</b> : `${name}’s`}. Nothing is sent until you choose which to keep.</p>
        <p className="hint">{hint}{sync.recommend ? ` Recommended: ${sync.recommend === 'app' ? 'the app’s' : `${name}’s`}.` : ''}</p>
        {other}
        {sync.fit && (
          <p className="hint" style={{ color: 'var(--text)' }}>
            {sync.fit.kept ? <>{file ?? `This ${name} file`} keeps the origin it was last linked with, and with it the points agree: in {name}</> : <>{sync.fit.same === pts ? 'All' : `${sync.fit.same} of`} {sync.fit.same === pts ? `${pts} points` : pts} are off by the same amount: in {name}</>} the car&apos;s origin is {sync.fit.text}, not where this project has it.{' '}
            <button className="primary" onClick={takeOriginFit} title="This project's Placement takes that origin; then the two are compared again">Use that origin</button>
          </p>
        )}
        <table className="opt-table small-text"><thead><tr><th /><th>The app</th><th>{name}</th></tr></thead><tbody>
          {shown.map((d) => <tr key={d.name}><td><code>{d.name}</code></td><td>{fmt(d.app)}{d.kind === 'point' ? unit : ''}</td><td>{fmt(d.cad)}{d.kind === 'point' ? unit : ''}</td></tr>)}
          {sync.diffs.length > shown.length && <tr><td colSpan={3} className="hint">and {sync.diffs.length - shown.length} more</td></tr>}
        </tbody></table>
        <div className="modal-actions">
          {sync.recommend === 'cad' ? <>{cadBtn}{appBtn}</> : <>{appBtn}{cadBtn}</>}
          <button onClick={disconnectLive} title="Leave both as they are">Disconnect</button>
        </div>
      </div>
    </div>
  );
}

/** The top bar's badge while linked (or linking), with its pause (round 27, P10). */
export function LiveBadge() {
  const status = useLive((s) => s.status);
  const host = useLive((s) => s.host);
  const target = useLive((s) => s.target);
  const paused = useLive((s) => s.paused);
  if (status !== 'paired' && status !== 'connecting' && status !== 'waiting') return null;
  const name = LIVE_TARGET_NAME[target];
  return (
    <span className={`live-badge${status === 'paired' ? ' on' : ''}${paused ? ' paused' : ''}`}>
      <button className="live-badge-main" onClick={() => openLiveLink()} title={status === 'paired' ? `Live link to ${host}${paused ? ': poses paused' : ''}. Click for its state, or to disconnect` : status === 'waiting' ? `Waiting for ${name}: the app links again by itself once its live link is running. Click to stop.` : `Connecting to ${name}…`}>
        <span className="live-dot" aria-hidden="true" />{paused ? 'Paused' : 'Live'}: {name}
      </button>
      <button className="live-badge-pause" aria-label={paused ? 'Carry on sending poses' : 'Pause poses'} aria-pressed={paused} onClick={() => setLivePaused(!paused)}
        title={paused
          ? `Carry on: ${name} gets the pose the app shows now, and follows it again`
          : `Pause the poses going to ${name} (the travel and steering, a test's playback): it stays in the pose it's in. Design changes still go, in that pose.`}>
        {paused ? '\u25B6' : '\u23F8'}
      </button>
    </span>
  );
}

