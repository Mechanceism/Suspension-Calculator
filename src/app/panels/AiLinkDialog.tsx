/**
 * Round 29, K3: File → *AI link…* (and the console's *AI link* button): the bridge's download, the line that adds it to
 * Claude Code or Claude Desktop, the code, Connect; while linked, its state.
 */
import { useState } from 'react';
import { create } from 'zustand';
import { useAiLink, connectAi, disconnectAi, savedAiLink, clientLabel, setApproval, setAiPaused, setAiScripts, AI_PORT } from '../ai/aiLink';
import { APPROVALS } from '../ai/approval';
import { bridgeScript, AI_BRIDGE_FILE, defaultBridgePath, claudeCodeLine, claudeDesktopConfig } from '../ai/aiBridge';
import { codeFromText } from '../live/liveLink';
import { downloadText } from '../fileActions';

export const useAiDialog = create<{ open: boolean }>(() => ({ open: false }));
export const openAiLink = () => useAiDialog.setState({ open: true });

function Copyable({ text, label }: { text: string; label: string }) {
  const [done, setDone] = useState(false);
  return (
    <div className="ai-copy">
      <pre aria-label={label}>{text}</pre>
      <button className="chip" onClick={() => { void navigator.clipboard?.writeText(text).then(() => { setDone(true); setTimeout(() => setDone(false), 1500); }); }}>{done ? 'Copied' : 'Copy'}</button>
    </div>
  );
}

export function AiLinkDialog() {
  const open = useAiDialog((s) => s.open);
  const ai = useAiLink();
  const [code, setCode] = useState(() => savedAiLink()?.code ?? '');
  const [port, setPort] = useState(String(ai.port));
  const [file, setFile] = useState(() => defaultBridgePath());
  const [client, setClient] = useState<'code' | 'desktop'>('code');
  const [pasteError, setPasteError] = useState<string | null>(null);
  if (!open) return null;
  const close = () => useAiDialog.setState({ open: false });
  const on = ai.status === 'paired' || ai.status === 'connecting' || ai.status === 'waiting';
  const portN = Number(port);
  const portOk = Number.isInteger(portN) && portN >= 1024 && portN <= 65535;
  const connect = () => connectAi(code, portN);
  const pasteConnect = async () => {
    setPasteError(null);
    let text = '';
    try { text = await navigator.clipboard.readText(); } catch { setPasteError('The browser didn\u2019t let the app read the clipboard: paste the code in the box (Ctrl+V), then Connect.'); return; }
    const c = codeFromText(text);
    if (!c) { setPasteError('The clipboard holds no six-digit code: copy the code your AI gave you first.'); return; }
    setCode(c);
    connectAi(c, portN);
  };
  return (
    <div className="modal-backdrop csv-dialog" onMouseDown={close}>
      <div className="modal" role="dialog" aria-label="AI link" onMouseDown={(e) => e.stopPropagation()} style={{ width: 'min(700px, 94vw)' }}>
        <h3>AI link</h3>
        <p className="hint">Let an AI (Claude Code, Claude Desktop, or another that takes MCP servers) use this app through its console: make and change cars, set up and run tests, read the results, as you can. It sends console commands and sees only what they give back, never your files (scripts, only if you let it below, each read and allowed by you). Everything it runs shows in the console, marked <b>AI</b>, and each change is one Undo step. Only this computer can link, and only with the code.</p>
        <h4>1. The link (once)</h4>
        <div className="row" style={{ gap: 10, alignItems: 'baseline' }}>
          <button style={{ flex: 'none', whiteSpace: 'nowrap' }} onClick={() => downloadText(bridgeScript(), AI_BRIDGE_FILE, 'text/javascript')}>Download {AI_BRIDGE_FILE}</button>
          <span className="hint small-text">A small script your AI client runs (it needs <a href="https://nodejs.org" target="_blank" rel="noreferrer">Node.js</a> 18 or later). Keep it where you like.</span>
        </div>
        <label className="hint small-text" style={{ display: 'block', marginTop: 6 }}>Where you saved it <input aria-label="Where the script is" value={file} spellCheck={false} style={{ width: '100%' }} onChange={(e) => setFile(e.target.value)} /></label>
        <h4>2. Add it to your AI</h4>
        <div className="row" style={{ gap: 18 }}>
          {(['code', 'desktop'] as const).map((c) => (
            <label key={c} className="check-row" style={{ margin: 0 }}><input type="radio" name="ai-client" checked={client === c} onChange={() => setClient(c)} /> {c === 'code' ? 'Claude Code' : 'Claude Desktop'}</label>
          ))}
        </div>
        {client === 'code'
          ? <><p className="hint small-text">Run this once in a terminal, then start (or restart) Claude Code:</p><Copyable label="Claude Code command" text={claudeCodeLine(file)} /></>
          : <><p className="hint small-text">In Claude Desktop: Settings → Developer → <b>Edit Config</b>, put this in <code>claude_desktop_config.json</code> (beside any servers already there), save and restart Claude Desktop:</p><Copyable label="Claude Desktop config" text={claudeDesktopConfig(file)} /></>}
        <p className="hint small-text">Then ask it, for example: <i>&quot;Link to the Suspension Calculator.&quot;</i> It gives you a six-digit code (kept for next time: the app then links again by itself).</p>
        <h4>3. The code</h4>
        {!on ? (
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <input aria-label="AI code" value={code} placeholder="123456" inputMode="numeric" maxLength={8} style={{ width: 90, fontSize: '1.1em', letterSpacing: 2 }} onChange={(e) => setCode(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter' && code.trim() && portOk) connect(); }} />
            <button className="primary" disabled={!code.trim() || !portOk} onClick={connect}>Connect</button>
            <button disabled={!portOk} onClick={() => void pasteConnect()} title="The code you copied from your AI, pasted and linked in one press">Paste and connect</button>
            <label className="hint small-text" title={`The link's port (${AI_PORT} unless your AI says another)`}>Port <input value={port} style={{ width: 64 }} onChange={(e) => setPort(e.target.value)} /></label>
          </div>
        ) : (
          <div className="row" style={{ gap: 10, alignItems: 'center' }}>
            <span>{ai.status === 'connecting' ? 'Connecting…' : ai.status === 'waiting' ? 'Waiting for your AI: the app links again by itself once its session is running (it tries every few seconds).' : <>Linked to <b>{clientLabel(ai.client)}</b> · {ai.runs} {ai.runs === 1 ? 'request' : 'requests'}</>}</span>
            {ai.status === 'paired' && <button onClick={() => setAiPaused(!ai.paused)}>{ai.paused ? 'Carry on' : 'Pause'}</button>}
            <button onClick={disconnectAi}>{ai.status === 'waiting' ? 'Stop' : 'Disconnect'}</button>
          </div>
        )}
        {ai.error && !on ? <p className="warn-text">{ai.error}</p> : null}
        {pasteError && !on ? <p className="warn-text">{pasteError}</p> : null}
        <h4>4. What it asks first</h4>
        {APPROVALS.map((a) => (
          <label key={a.id} className="check-row" style={{ margin: '2px 0', alignItems: 'baseline' }}>
            <input type="radio" name="ai-approval" checked={ai.approval === a.id} onChange={() => setApproval(a.id)} /> <span><b>{a.label}</b>{a.id === 'files' ? ' (the default)' : ''} <span className="hint small-text">{a.hint}</span></span>
          </label>
        ))}
        <label className="check-row" style={{ margin: '8px 0 2px', alignItems: 'baseline' }}>
          <input type="checkbox" checked={ai.scripts} onChange={(e) => setAiScripts(e.target.checked)} /> <span><b>Let the AI run scripts</b> (JavaScript, off by default) <span className="hint small-text">For sweeps that would take it many requests (a loop over values, a test each). Every script it sends waits in the console with its whole code for you to read and Allow, whatever the setting above: a script can do anything this page can, including read what&apos;s kept on this computer.{ai.scripts && ai.status === 'paired' && (ai.bridge ?? 1) < 2 ? ' This link was downloaded before scripts: download it again and restart your AI.' : ''}</span></span>
        </label>
        <p className="hint small-text">When it asks, the console shows what and waits for <b>Allow</b> or <b>Deny</b>. <b>Pause</b> (here or in the console) turns away what it sends until you carry on. Kept on this computer.</p>
        <div className="modal-actions"><button onClick={close}>Close</button></div>
      </div>
    </div>
  );
}
