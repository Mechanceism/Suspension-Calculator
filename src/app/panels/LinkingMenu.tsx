/**
 * Round 38 (U6): the top bar's Linking menu: Blender, Fusion 360 and an AI, each with whether it is connected now.
 * (One-off scripts and files stay in File: they are exports.)
 */
import { useEffect, useRef, useState } from 'react';
import { useLive, disconnectLive, LIVE_TARGET_NAME, type LiveTarget } from '../live/liveLink';
import { useAiLink, disconnectAi, clientLabel } from '../ai/aiLink';
import { AiLinkDialog, openAiLink } from './AiLinkDialog';
import { LiveLinkDialog, LiveSyncDialog, openLiveLink } from './LiveLinkDialog';

type State = 'on' | 'wait' | 'error' | 'off';
const stateOf = (status: string): State => (status === 'paired' ? 'on' : status === 'connecting' || status === 'waiting' ? 'wait' : status === 'error' ? 'error' : 'off');
const WORDS: Record<State, string> = { on: 'Connected', wait: 'Waiting for it…', error: 'Couldn’t connect', off: 'Not connected' };

export function LinkingMenu() {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const live = useLive();
  const ai = useAiLink();
  useEffect(() => {
    if (!open) return;
    const close = (e: MouseEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    window.addEventListener('mousedown', close);
    window.addEventListener('keydown', esc);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('keydown', esc); };
  }, [open]);
  const row = (name: string, what: string, st: State, detail: string | null, go: () => void, stop: () => void) => (
    <div className="link-row" key={name}>
      <button role="menuitem" title={what} onClick={() => { setOpen(false); go(); }}>
        <span className={`link-dot ${st}`} aria-hidden />
        <span className="link-name">{name}<span className="muted small-text">{st === 'on' && detail ? `Connected: ${detail}` : WORDS[st]}</span></span>
      </button>
      {(st === 'on' || st === 'wait') && <button className="chip" onClick={stop} title={st === 'on' ? `Disconnect ${name}` : `Stop waiting for ${name}`}>{st === 'on' ? 'Disconnect' : 'Stop'}</button>}
    </div>
  );
  const cad = (t: LiveTarget) => row(t === 'fusion' ? 'Fusion 360…' : `${LIVE_TARGET_NAME[t]}…`,
    `Keep ${LIVE_TARGET_NAME[t]} up to date as you work, and change the points from there (its add-on, the code, the state)`,
    live.target === t ? stateOf(live.status) : 'off', live.paused ? `${live.host ?? ''} (poses paused)` : live.host, () => openLiveLink(t), disconnectLive);
  const any = stateOf(live.status) === 'on' || stateOf(ai.status) === 'on';
  return (
    <div className="file-menu" ref={root}>
      <button className={`menu-btn${open ? ' on' : ''}`} onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
        title="Other programs working with this one: Blender, Fusion 360, an AI">Linking{any && <span className="link-dot on" aria-label="(connected)" />}</button>
      {open && (
        <div className="menu linking-menu" role="menu">
          <div className="menu-head">Models, both ways</div>
          {cad('blender')}
          {cad('fusion')}
          <div className="menu-sep" />
          <div className="menu-head">An AI at the console</div>
          {row('AI…', 'Let an AI (Claude Code, Claude Desktop…) use this app through its console: change cars, run tests, read the results', stateOf(ai.status), ai.client ? clientLabel(ai.client) : null, openAiLink, disconnectAi)}
        </div>
      )}
      <LiveLinkDialog />
      <LiveSyncDialog />
      <AiLinkDialog />
    </div>
  );
}
