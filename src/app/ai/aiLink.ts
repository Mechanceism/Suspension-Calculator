/**
 * Round 29, K3: the AI link — the app links to the AI bridge (bridge.mjs, an MCP server your AI client runs) on this
 * computer with its six-digit code, as with Fusion and Blender. The AI sends console commands; they run in the
 * console marked as the AI's, and it gets back what they gave (never the files). K6: if you let it, it can send a
 * JavaScript script too, which always waits for you to read it and Allow it.
 */
import { create } from 'zustand';
import { submit, submitScript, note, askAllow, answerAsk } from '../console/consoleStore';
import { savedApproval, keepApproval, linesToAsk, type Approval } from './approval';
import { useWindows, openWin, updateWindows } from '../windows/windowStore';
import { commandReference } from '../console/commands';
import { codeFromText } from '../live/liveLink';
import { useApp } from '../store';

export const AI_PORT = 47914;
export const AI_PROTOCOL = 1;
export type AiStatus = 'off' | 'connecting' | 'paired' | 'waiting' | 'error';
export interface AiLinkState {
  status: AiStatus;
  port: number;
  /** The AI client the bridge serves ("claude-code"). */
  client: string | null;
  error: string | null;
  /** Commands the AI sent this link. */
  runs: number;
  /** (K4) How much it asks first (kept in this browser). */
  approval: Approval;
  /** (K4) Paused: its requests are turned away (nothing runs) until you carry on. */
  paused: boolean;
  /** (K6) It may send JavaScript scripts (each one still waits for your Allow). Off unless you turn it on. */
  scripts: boolean;
  /** (K6) The bridge's version (1: from before scripts). */
  bridge: number | null;
}

export interface SavedAiLink { code: string; port: number; auto: boolean }
const KEY = 'suspension-calculator.ai-link';
export function savedAiLink(): SavedAiLink | null {
  try {
    const r = JSON.parse(globalThis.localStorage?.getItem(KEY) ?? 'null') as Partial<SavedAiLink> | null;
    if (!r) return null;
    return { code: typeof r.code === 'string' ? r.code : '', port: Number.isInteger(r.port) ? r.port! : AI_PORT, auto: r.auto === true };
  } catch { return null; }
}
function saveAiLink(p: Partial<SavedAiLink>): void {
  try { globalThis.localStorage?.setItem(KEY, JSON.stringify({ ...(savedAiLink() ?? { code: '', port: AI_PORT, auto: false }), ...p })); } catch { /* not kept */ }
}

const SCRIPTS_KEY = 'suspension-calculator.ai-scripts';
const savedScripts = () => { try { return globalThis.localStorage?.getItem(SCRIPTS_KEY) === '1'; } catch { return false; } };

export const useAiLink = create<AiLinkState>(() => ({ status: 'off', port: savedAiLink()?.port ?? AI_PORT, client: null, error: null, runs: 0, approval: savedApproval(), paused: false, scripts: savedScripts(), bridge: null }));

/** (K6) Let the AI send scripts (each one waits for your Allow), or not. Kept in this browser. */
export function setAiScripts(on: boolean): void {
  try { globalThis.localStorage?.setItem(SCRIPTS_KEY, on ? '1' : '0'); } catch { /* not kept */ }
  useAiLink.setState({ scripts: on });
  const st = useAiLink.getState();
  if (on && st.status === 'paired' && (st.bridge ?? 1) < 2) note('This AI link was downloaded before scripts: download it again (File → AI link…) and restart your AI for it to send them.');
}

/** (K4) The setting: how much the AI asks first. */
export function setApproval(a: Approval): void { keepApproval(a); useAiLink.setState({ approval: a }); }
/** (K4) Pause the AI (a request waiting for you is turned down), or carry on. */
export function setAiPaused(on: boolean): void {
  if (useAiLink.getState().paused === on) return;
  useAiLink.setState({ paused: on });
  if (on) answerAsk(false);
  note(on ? 'The AI is paused: what it sends is turned away until you carry on.' : 'The AI can carry on.');
}

type Sock = Pick<WebSocket, 'send' | 'close' | 'readyState'> & {
  onopen: ((e: Event) => void) | null; onmessage: ((e: MessageEvent) => void) | null;
  onclose: ((e: CloseEvent) => void) | null; onerror: ((e: Event) => void) | null;
};
/** (Tests may swap the socket.) */
export let makeAiSocket = (url: string): Sock => new WebSocket(url) as Sock;
export function setAiSocketMaker(f: (url: string) => Sock): void { makeAiSocket = f; }

export const AI_RETRY_MS = 5000;
let ws: Sock | null = null;
let retry: ReturnType<typeof setTimeout> | null = null;
/** The AI's commands run one message after another (each its lines in turn). */
let queue: Promise<void> = Promise.resolve();

const send = (msg: object) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };

/** What the AI gets back for its lines: each line and what it gave. */
export function replyText(lines: { line: string; text: string; ok: boolean }[], all: number): string {
  const parts = lines.map((l) => `> ${l.line}\n${l.text}`);
  if (lines.length < all) parts.push(`(Stopped at the first that failed: the ${all - lines.length === 1 ? 'line' : `${all - lines.length} lines`} after it didn't run.)`);
  return parts.join('\n\n');
}

/** Run the AI's commands: paused, turned away; asking first where the setting says to (K4). */
export async function runForAi(commands: string): Promise<{ ok: boolean; text: string }> {
  const lines = commands.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  useAiLink.setState((s) => ({ runs: s.runs + 1 }));
  if (useAiLink.getState().paused) return { ok: false, text: 'The user paused the AI link: nothing ran. Wait for them to carry on (or ask them to).' };
  const asked = linesToAsk(lines, useAiLink.getState().approval);
  if (asked.length) {
    // (The console shown, so the question is seen.)
    if (useWindows.getState().wins.console.place === 'closed') updateWindows((w) => openWin(w, 'console'));
    useApp.getState().notify(`${clientLabel(useAiLink.getState().client)} asks to run ${asked.length === 1 ? `“${asked[0]}”` : `${asked.length} commands`}: Allow or Deny in the console.`, 'warn');
    const allow = await askAllow(lines, asked);
    if (!allow) {
      note(`Not allowed: ${asked.join(' · ')}`);
      return { ok: false, text: `The user didn't allow ${asked.length === 1 ? `“${asked[0]}”` : 'it'}: nothing ran.` };
    }
  }
  const results = await submit(commands, 'ai');
  const done = results.map((r, i) => ({ line: lines[i] ?? '', text: r.text, ok: r.ok }));
  return { ok: results.every((r) => r.ok), text: replyText(done, lines.length) };
}

/**
 * (K6) Run the AI's script: only if you've let it, never while paused, and always after you've read it and allowed it
 * (whatever the approval setting: a script can do anything the page can). What it printed and returned goes back.
 */
export async function runScriptForAi(code: string): Promise<{ ok: boolean; text: string }> {
  useAiLink.setState((s) => ({ runs: s.runs + 1 }));
  const st = useAiLink.getState();
  if (!st.scripts) return { ok: false, text: 'The user hasn\'t let the AI run scripts (File → AI link… → Let the AI run scripts). Use run_commands instead, or ask them to turn scripts on.' };
  if (st.paused) return { ok: false, text: 'The user paused the AI link: nothing ran. Wait for them to carry on (or ask them to).' };
  if (useWindows.getState().wins.console.place === 'closed') updateWindows((w) => openWin(w, 'console'));
  useApp.getState().notify(`${clientLabel(st.client)} asks to run a script: read it, then Allow or Deny in the console.`, 'warn');
  const allow = await askAllow([], [], code);
  if (!allow) {
    note('The AI’s script was not allowed.');
    return { ok: false, text: 'The user didn\'t allow the script: nothing ran.' };
  }
  const r = await submitScript(code, 'ai');
  return { ok: r.ok, text: r.text };
}

function onMessage(raw: string): void {
  let msg: { type?: string; id?: number; commands?: string; code?: string; client?: string; reason?: string; version?: string };
  try { msg = JSON.parse(raw); } catch { return; }
  switch (msg.type) {
    case 'welcome': {
      useAiLink.setState({ status: 'paired', client: msg.client ?? null, error: null, runs: 0, bridge: Number(msg.version) || 1 });
      saveAiLink({ auto: true });
      const who = clientLabel(msg.client ?? null);
      note(`The AI link is on: ${who} can use this console. What it runs shows here, marked AI.`);
      useApp.getState().notify(`Linked to ${who}: its commands show in the console, marked AI.`, 'info');
      return;
    }
    case 'refused':
      useAiLink.setState({ status: 'error', error: msg.reason ?? 'The AI link refused.' });
      saveAiLink({ auto: false });
      return;
    case 'reference':
      send({ type: 'result', id: msg.id, ok: true, text: commandReference() });
      return;
    case 'script': {
      const id = msg.id, code = String(msg.code ?? '');
      queue = queue.then(async () => {
        let r: { ok: boolean; text: string };
        try { r = await runScriptForAi(code); } catch (e) { r = { ok: false, text: `The app couldn't run that: ${e instanceof Error ? e.message : String(e)}` }; }
        send({ type: 'result', id, ...r });
      });
      return;
    }
    case 'run': {
      const id = msg.id, commands = String(msg.commands ?? '');
      queue = queue.then(async () => {
        let r: { ok: boolean; text: string };
        try { r = await runForAi(commands); } catch (e) { r = { ok: false, text: `The app couldn't run that: ${e instanceof Error ? e.message : String(e)}` }; }
        send({ type: 'result', id, ...r });
      });
      return;
    }
  }
}

export const clientLabel = (c: string | null) => !c ? 'your AI' : /claude-code/i.test(c) ? 'Claude Code' : /claude/i.test(c) ? 'Claude' : c;

/** Link to the bridge with its code (`retry`: linking again by itself, quietly, until the bridge is there). */
export function connectAi(code: string, port = useAiLink.getState().port, opts: { retry?: boolean } = {}): void {
  if (retry) { clearTimeout(retry); retry = null; }
  closeSock();
  const c = codeFromText(code) ?? code.trim();
  saveAiLink({ code: c, port });
  useAiLink.setState({ status: opts.retry ? 'waiting' : 'connecting', port, error: null, client: null });
  let sock: Sock;
  try { sock = makeAiSocket(`ws://127.0.0.1:${port}/`); } catch (e) {
    useAiLink.setState({ status: 'error', error: `Couldn't open the link: ${(e as Error).message}` });
    return;
  }
  ws = sock;
  sock.onopen = () => sock.send(JSON.stringify({ type: 'hello', code: c, app: 'Suspension Calculator', protocol: AI_PROTOCOL }));
  sock.onmessage = (e) => { if (ws === sock) onMessage(String(e.data)); };
  sock.onerror = () => { /* (the close says) */ };
  sock.onclose = () => {
    if (ws !== sock) return;
    ws = null;
    answerAsk(false);
    const st = useAiLink.getState();
    const auto = savedAiLink()?.auto === true;
    const again = () => { retry = setTimeout(() => { retry = null; connectAi(c, port, { retry: true }); }, AI_RETRY_MS); };
    if (st.status === 'paired') {
      note(auto ? 'The AI link closed (the AI session ended?). The app links again by itself when it’s back.' : 'The AI link closed.');
      useAiLink.setState({ status: auto ? 'waiting' : 'off', client: null });
      if (auto) again();
    } else if (st.status === 'waiting' && auto) again();
    else if (st.status === 'connecting' || st.status === 'waiting') {
      useAiLink.setState({ status: 'error', error: `Couldn't reach the AI link on port ${port}. Is your AI client running with the Suspension Calculator added (ask it for the code: it starts the link)?` });
    }
  };
}

function closeSock(): void {
  const s = ws;
  ws = null;
  if (s) { try { s.close(); } catch { /* */ } }
}

/** Disconnect (the user): no linking again by itself until Connect is pressed (the code is kept). */
export function disconnectAi(): void {
  if (retry) { clearTimeout(retry); retry = null; }
  saveAiLink({ auto: false });
  closeSock();
  useAiLink.setState({ status: 'off', client: null });
}

/** At the app's start: linked last time (and not disconnected): link again, quietly, when the bridge is there. */
export function startAiAutoLink(): void {
  const s = savedAiLink();
  if (s?.auto && s.code && useAiLink.getState().status === 'off') connectAi(s.code, s.port, { retry: true });
}
