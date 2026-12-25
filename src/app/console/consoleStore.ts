/**
 * Round 29, K1: the console's log and the lines typed. Each line runs in turn (a script is lines); what it gave back
 * goes under it in the log, marked as yours or (K3) the AI's.
 */
import { create } from 'zustand';
import { runLine, words, type CommandResult, type Source } from './commands';

export interface ConsoleEntry {
  id: number;
  source: Source | 'system';
  line: string;
  out?: string;
  ok?: boolean;
  /** Still running (a test). */
  running?: boolean;
}

interface ConsoleState {
  entries: ConsoleEntry[];
  /** The lines you typed, newest last (Up / Down bring them back). */
  history: string[];
}

const KEEP = 500;
const HISTORY_KEY = 'susp.console.history.v1';
const readHistory = (): string[] => {
  try { const r = JSON.parse(globalThis.localStorage?.getItem(HISTORY_KEY) ?? '[]'); return Array.isArray(r) ? r.filter((x): x is string => typeof x === 'string').slice(-200) : []; } catch { return []; }
};

export const useConsole = create<ConsoleState>(() => ({ entries: [], history: readHistory() }));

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
      try { globalThis.localStorage?.setItem(HISTORY_KEY, JSON.stringify(history)); } catch { /* not kept */ }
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
