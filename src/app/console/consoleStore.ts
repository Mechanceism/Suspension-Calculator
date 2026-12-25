/**
 * Round 29, K1: the console's log and the lines typed. Each line runs in turn (a script is lines); what it gave back
 * goes under it in the log, marked as yours or (K3) the AI's.
 */
import { create } from 'zustand';
import { runLine, words, type CommandResult, type Source } from './commands';
import { runScript } from './script';

export interface ConsoleEntry {
  id: number;
  source: Source | 'system';
  line: string;
  out?: string;
  ok?: boolean;
  /** Still running (a test). */
  running?: boolean;
  /** (K2) A JavaScript script, not a command. */
  script?: boolean;
}

interface ConsoleState {
  entries: ConsoleEntry[];
  /** The lines you typed, newest last (Up / Down bring them back). */
  history: string[];
  /** (K2) The scripts you ran, newest last. */
  scripts: string[];
  /** (K2) What the box takes: commands, or JavaScript. */
  mode: 'commands' | 'js';
  /** (K4) The AI's request waiting for you: its lines, and those the setting asks about; (K6) or its script. */
  asking: { lines: string[]; asked: string[]; script?: string } | null;
}

const KEEP = 500;
const HISTORY_KEY = 'susp.console.history.v1';
const SCRIPTS_KEY = 'susp.console.scripts.v1';
const MODE_KEY = 'susp.console.mode.v1';
const readList = (key: string, n: number): string[] => {
  try { const r = JSON.parse(globalThis.localStorage?.getItem(key) ?? '[]'); return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string').slice(-n) : []; } catch { return []; }
};
const keep = (key: string, value: unknown) => { try { globalThis.localStorage?.setItem(key, JSON.stringify(value)); } catch { /* not kept */ } };
const readMode = (): ConsoleState['mode'] => { try { return globalThis.localStorage?.getItem(MODE_KEY) === '"js"' ? 'js' : 'commands'; } catch { return 'commands'; } };

export const useConsole = create<ConsoleState>(() => ({ entries: [], history: readList(HISTORY_KEY, 200), scripts: readList(SCRIPTS_KEY, 50), mode: readMode(), asking: null }));

let answer: ((allow: boolean) => void) | null = null;
/** (K4) Ask you to allow the AI's request (shown above the console's box); true: allowed. One at a time. */
export function askAllow(lines: string[], asked: string[], script?: string): Promise<boolean> {
  answer?.(false);
  return new Promise((resolve) => {
    answer = (allow) => { answer = null; useConsole.setState({ asking: null }); resolve(allow); };
    useConsole.setState({ asking: { lines, asked, ...(script !== undefined ? { script } : {}) } });
  });
}
/** (K4) Your answer to the request waiting (none waiting: nothing happens). */
export const answerAsk = (allow: boolean) => { answer?.(allow); };

export const setConsoleMode = (mode: ConsoleState['mode']) => { useConsole.setState({ mode }); keep(MODE_KEY, mode); };

let nextId = 1;
const push = (e: Omit<ConsoleEntry, 'id'>): number => {
  const id = nextId++;
  useConsole.setState((s) => ({ entries: [...s.entries, { ...e, id }].slice(-KEEP) }));
  return id;
};
const update = (id: number, patch: Partial<ConsoleEntry>) =>
  useConsole.setState((s) => ({ entries: s.entries.map((e) => (e.id === id ? { ...e, ...patch } : e)) }));

/** A line from the app itself (the link opened, a note). */
export const note = (text: string) => { push({ source: 'system', line: '', out: text, ok: true }); };

export const clearConsole = () => useConsole.setState({ entries: [] });

/** Run a line (several: one after another, stopping at the first that fails), logged; what each gave back. */
export async function submit(text: string, source: Source = 'user'): Promise<CommandResult[]> {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => words(l).length);
  if (source === 'user' && text.trim()) {
    useConsole.setState((s) => {
      const history = [...s.history.filter((h) => h !== text.trim()), text.trim()].slice(-200);
      keep(HISTORY_KEY, history);
      return { history };
    });
  }
  const out: CommandResult[] = [];
  for (const line of lines) {
    const id = push({ source, line, running: true });
    const r = await runLine(line, source);
    update(id, { out: r.text, ok: r.ok, running: false });
    out.push(r);
    if (!r.ok) break;
  }
  return out;
}

/**
 * (K2) Run a JavaScript script, logged: what it prints goes under it as it comes, then what it returned (or what went
 * wrong). Yours, or (K6) the AI's once you've allowed it (marked AI; not kept with your scripts). `text`: all it showed.
 */
export async function submitScript(code: string, source: Source = 'user'): Promise<CommandResult> {
  const src = code.replace(/\s+$/, '');
  if (source === 'user') useConsole.setState((s) => {
    const scripts = [...s.scripts.filter((h) => h !== src), src].slice(-50);
    keep(SCRIPTS_KEY, scripts);
    return { scripts };
  });
  const id = push({ source, line: src, running: true, script: true });
  const printed: string[] = [];
  const r = await runScript(src, (t) => { printed.push(t); update(id, { out: printed.join('\n') }); });
  const tail = r.ok ? (r.data === undefined && printed.length ? '' : r.text)
    : `${r.text}\n(What it changed before that is one Undo step.)`;
  const shown = [...printed, tail].filter(Boolean).join('\n');
  update(id, { out: shown, ok: r.ok, running: false });
  return { ...r, text: shown || 'Done.' };
}
