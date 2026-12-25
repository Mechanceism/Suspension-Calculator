/**
 * Round 29, K2: the console's JavaScript mode, for scripts of your own (the user: "Both" — the commands, and a
 * JavaScript mode). K6: the AI's too, only if you've let it, each read and allowed by you first. A script runs with `app`:
 *
 *   await app.run('set car/body/mass 1250')   a command (what it gave back: { ok, text, data })
 *   app.get('FL/part-uca/pt-ucaOut')          a row's value: a number, [x, y, z], a choice's value or text
 *   await app.set('FL/part-uca/pt-ucaOut.y', 330)
 *   app.state('vehicle')                      a setting, as a copy (no key: all of them)
 *   app.results('FL')                         a corner's characteristics
 *   app.print(…)                              a line in the console
 *   app.store                                 the app's store itself (useApp: getState(), its actions)
 *
 * Loops and maths are plain JavaScript (`for (const y of [300, 320, 340]) { … }`). The whole script is one Undo step.
 * What it returns is shown.
 */
import { useApp, pickDesign } from '../store';
import { asOneStep } from '../history';
import { runLine, COMMANDS, type CommandResult } from './commands';

export interface ScriptApp {
  run(line: string): Promise<CommandResult>;
  get(path: string): unknown;
  set(path: string, ...values: unknown[]): Promise<CommandResult>;
  state(key?: string): unknown;
  results(corner: string): unknown;
  print(...x: unknown[]): void;
  store: typeof useApp;
}

const show = (x: unknown): string => {
  if (typeof x === 'string') return x;
  try { return JSON.stringify(x, null, 1) ?? String(x); } catch { return String(x); }
};
const copy = <T>(x: T): T => (x === undefined ? x : JSON.parse(JSON.stringify(x)) as T);

/** Run a script; `print` gets its lines as they come. Its returned value (or what went wrong). */
export async function runScript(code: string, print: (text: string) => void): Promise<CommandResult> {
  const quote = (v: unknown) => (typeof v === 'string' && /\s/.test(v) ? `"${v}"` : String(v));
  const app: ScriptApp = {
    run: (line) => runLine(line, 'user'),
    get: (path) => {
      const cmd = COMMANDS.find((c) => c.name === 'get')!;
      const r = cmd.run([path], { source: 'user' }) as CommandResult;
      if (!r.ok) throw new Error(r.text);
      const d = r.data as { inputs?: { value: number }[]; choice?: string; checks?: { label: string; value: boolean }[]; text?: string };
      if (d.inputs?.length) return d.inputs.length === 1 ? d.inputs[0]!.value : d.inputs.map((i) => i.value);
      if (d.choice !== undefined) return d.choice;
      if (d.checks?.length) return Object.fromEntries(d.checks.map((c) => [c.label, c.value]));
      return d.text;
    },
    set: async (path, ...values) => {
      const r = await runLine(`set ${path} ${values.flat().map(quote).join(' ')}`, 'user');
      if (!r.ok) throw new Error(r.text);
      return r;
    },
    state: (key) => { const d = pickDesign(useApp.getState()) as unknown as Record<string, unknown>; return copy(key ? d[key] : d); },
    results: (corner) => {
      const r = COMMANDS.find((c) => c.name === 'results')!.run([corner], { source: 'user' }) as CommandResult;
      if (!r.ok) throw new Error(r.text);
      return r.data;
    },
    print: (...x) => print(x.map(show).join(' ')),
    store: useApp,
  };
  try {
    const AsyncFunction = Object.getPrototypeOf(async () => {}).constructor as new (...a: string[]) => (app: ScriptApp) => Promise<unknown>;
    const fn = new AsyncFunction('app', `"use strict";\n${code}`);
    const value = await asOneStep(() => fn(app));
    return { ok: true, text: value === undefined ? 'Done.' : show(value), data: value };
  } catch (e) {
    return { ok: false, text: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
}
