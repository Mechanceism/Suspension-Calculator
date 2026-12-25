/**
 * Round 29, K4: the console's `file` command — new, open, save, export, as the File menu does (the projects kept in
 * this browser; an export is a download). New and Open replace the project and can't be undone: with unsaved changes
 * they ask for `discard` (no browser box: an AI may be the one asking).
 */
import { useApp, pickDesign, defaultDesign } from '../store';
import { modelSnapshot, testsSnapshot } from '../project';
import { listLayouts, hasLayout } from '../library';
import { newFromProfile, openLayout, saveAs, exportParts } from '../fileActions';
import { exportAeroSweep } from '../aeroSweepExport';
import { CAR_PROFILES } from '../carProfiles';
import { resetHistory } from '../history';
import type { Command, CommandResult } from './commands';

const ok = (text: string, data?: unknown): CommandResult => ({ ok: true, text, ...(data !== undefined ? { data } : {}) });
const fail = (text: string): CommandResult => ({ ok: false, text });
const norm = (s: string) => s.toLowerCase().replace(/[\s_-]+/g, '');

/** What's unsaved now (as the File menu's dots). */
export function unsavedNow(): { model: boolean; tests: boolean } {
  const s = useApp.getState();
  const d = pickDesign(s);
  return { model: modelSnapshot(d) !== s.savedSnapshot, tests: testsSnapshot(d) !== (s.savedTests ?? testsSnapshot({ tests: [] })) };
}
const unsavedText = (u: { model: boolean; tests: boolean }) => [u.model && 'the model', u.tests && 'the tests'].filter(Boolean).join(' and ');

const profileOf = (w: string) => {
  const n = Number(w);
  if (Number.isInteger(n) && n >= 1) return CAR_PROFILES[n - 1];
  return CAR_PROFILES.find((p) => norm(p.id) === norm(w)) ?? CAR_PROFILES.find((p) => norm(p.label).startsWith(norm(w))) ?? CAR_PROFILES.find((p) => norm(p.label).includes(norm(w)));
};

export const FILE_COMMAND: Command = {
  name: 'file',
  usage: 'file [list|new|open|save|export] …',
  effect: (args) => (!args[0] || args[0].toLowerCase() === 'list' ? 'read' : 'file'),
  help: [
    'The project, as the File menu: `file` (or `file list`) says its name, what’s unsaved, the projects kept in this browser and the car profiles;',
    '`file new [<car profile number or name>] [discard]` (no profile: the sample layout, the tests too; a profile replaces the model and keeps the tests);',
    '`file open <saved project> [discard]`; `file save [<name>]` (in this browser, as Save / Save as); `file export [all|model|tests|aero-sweep]` (downloads a file; aero-sweep: the conditions for a CFD project to run, as a CSV to fill in and import).',
    'New and Open replace the project and can’t be undone: with unsaved changes, add `discard` to go ahead (or `file save` first).',
  ].join('\n'),
  run: (args) => {
    const s = useApp.getState();
    const [sub = 'list', ...rest0] = args;
    const discard = rest0.some((w) => w.toLowerCase() === 'discard');
    const rest = rest0.filter((w) => w.toLowerCase() !== 'discard');
    const want = rest.join(' ').trim();
    const unsaved = unsavedNow();
    const guard = (what: { model: boolean; tests: boolean }) => {
      const lose = { model: unsaved.model && what.model, tests: unsaved.tests && what.tests };
      return (lose.model || lose.tests) && !discard ? `Unsaved changes to ${unsavedText(lose)}: add \`discard\` to lose them, or \`file save <name>\` first.` : null;
    };
    switch (sub.toLowerCase()) {
      case 'list': {
        const saved = listLayouts();
        return ok([
          `Project: ${s.fileName ?? 'Untitled'}${unsaved.model || unsaved.tests ? ` (unsaved: ${unsavedText(unsaved)})` : ' (saved)'}`,
          `Saved in this browser: ${saved.length ? saved.map((e) => `“${e.name}”`).join(', ') : 'none'}`,
          'Car profiles (`file new <number or name>`):',
          ...CAR_PROFILES.map((p, i) => `${i + 1}. ${p.label} (${p.id})`),
        ].join('\n'), { project: s.fileName, unsaved, saved: saved.map((e) => e.name), profiles: CAR_PROFILES.map((p) => p.id) });
      }
      case 'new': {
        if (!want) {
          const g = guard({ model: true, tests: true });
          if (g) return fail(g);
          const d = defaultDesign();
          s.applyDesign(d, null, modelSnapshot(d), testsSnapshot(d));
          resetHistory();
          return ok('New project: the sample layout (no tests). Undo starts again from here.');
        }
        const p = profileOf(want);
        if (!p) return fail(`No car profile “${want}”: \`file list\` lists them.`);
        const g = guard({ model: true, tests: false });
        if (g) return fail(g);
        newFromProfile(p.id, false);
        return ok(`New ${p.label} (the tests kept): ${p.hint} Undo starts again from here.`);
      }
      case 'open': {
        if (!want) return fail('`file open <name>`: `file list` lists the saved projects.');
        const name = hasLayout(want) ? want : listLayouts().find((e) => norm(e.name) === norm(want))?.name;
        if (!name) return fail(`No saved project “${want}”: \`file list\` lists them.`);
        const g = guard({ model: true, tests: true });
        if (g) return fail(g);
        openLayout(name, false);
        const after = useApp.getState();
        return after.fileName === name ? ok(`Opened “${name}”.${after.notice?.kind === 'warn' ? `\n${after.notice.text}` : ''}`) : fail(after.notice?.text ?? `Couldn’t open “${name}”.`);
      }
      case 'save': {
        const name = want || s.fileName;
        if (!name) return fail('Not saved yet: give a name (`file save <name>`).');
        saveAs(name);
        const after = useApp.getState();
        return after.fileName === name && !unsavedNow().model ? ok(`Saved “${name}” in this browser (model and tests).`) : fail(after.notice?.text ?? 'Couldn’t save.');
      }
      case 'export': {
        const part = (want || 'all').toLowerCase();
        // (Round 30, A5: the aero sweep plan for a CFD project.)
        if (part === 'aero-sweep') { const f = exportAeroSweep(); return f ? ok(`Downloaded ${f}.`) : fail('The car can’t be built, so there is no sweep plan.'); }
        if (part !== 'all' && part !== 'model' && part !== 'tests') return fail('`file export all`, `model`, `tests` or `aero-sweep`.');
        exportParts(part);
        return ok(useApp.getState().notice?.text ?? 'Exported.');
      }
      default:
        return fail('`file list`, `new`, `open`, `save` or `export`: `help file`.');
    }
  },
};
