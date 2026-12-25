// Round 29, K4: the AI's approvals (the setting: approve files · approve every change · none), the pause, Allow / Deny,
// and the console's file commands (new, open, save; export is a download, checked in the browser).
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useApp, defaultDesign, pickDesign } from '../src/app/store';
import { runLine } from '../src/app/console/commands';
import { useConsole, answerAsk } from '../src/app/console/consoleStore';
import { runForAi, runScriptForAi, setApproval, setAiPaused, setAiScripts, useAiLink } from '../src/app/ai/aiLink';
import { undo } from '../src/app/history';
import { linesToAsk } from '../src/app/ai/approval';
import { modelSnapshot, testsSnapshot } from '../src/app/project';
import { initHistory, resetHistory } from '../src/app/history';

const kept = new Map<string, string>();
vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });

const mass = () => pickDesign(useApp.getState()).vehicle.mass.value;
const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await new Promise((r) => setTimeout(r, 5)); };

beforeEach(() => {
  kept.clear();
  const d = defaultDesign();
  useApp.getState().applyDesign(d, null, modelSnapshot(d), testsSnapshot(d));
  initHistory();
  resetHistory();
  setAiPaused(false);
  setApproval('files');
  setAiScripts(false);
});

describe('what the setting asks about', () => {
  it('files: only the files; every change: changes and files; none: nothing; reading never', () => {
    const lines = ['show car/body', 'set car/body/mass 1', 'file save x', 'file list', 'test run all'];
    expect(linesToAsk(lines, 'files')).toEqual(['file save x']);
    expect(linesToAsk(lines, 'changes')).toEqual(['set car/body/mass 1', 'file save x']);
    expect(linesToAsk(lines, 'none')).toEqual([]);
  });
});

describe('the AI’s requests', () => {
  it('a change runs at once under the default (shown in the console); a file waits for Allow', async () => {
    expect((await runForAi('set car/body/mass 900')).ok).toBe(true);
    expect(mass()).toBe(900);
    const p = runForAi('set car/body/mass 950\nfile save Mine');
    await until(() => !!useConsole.getState().asking);
    expect(useConsole.getState().asking).toEqual({ lines: ['set car/body/mass 950', 'file save Mine'], asked: ['file save Mine'] });
    expect(mass()).toBe(900);
    answerAsk(true);
    const r = await p;
    expect(r.ok).toBe(true);
    expect(mass()).toBe(950);
    expect(useApp.getState().fileName).toBe('Mine');
    expect(useConsole.getState().asking).toBeNull();
  });

  it('Deny: nothing of the request runs, and the AI is told', async () => {
    const p = runForAi('set car/body/mass 990\nfile save Nope');
    await until(() => !!useConsole.getState().asking);
    answerAsk(false);
    expect(await p).toEqual({ ok: false, text: 'The user didn\'t allow “file save Nope”: nothing ran.' });
    expect(mass()).toBe(300);
  });

  it('approve every change: a set waits too; none: a file runs at once', async () => {
    setApproval('changes');
    const p = runForAi('get car/body/mass\nset car/body/mass 1000');
    await until(() => !!useConsole.getState().asking);
    expect(useConsole.getState().asking!.asked).toEqual(['set car/body/mass 1000']);
    answerAsk(true);
    await p;
    expect(mass()).toBe(1000);
    expect((await runForAi('get car/body/mass')).ok).toBe(true);
    setApproval('none');
    expect((await runForAi('file save Quick')).ok).toBe(true);
    expect(useApp.getState().fileName).toBe('Quick');
  });

  it('paused: turned away, nothing runs; a question waiting is turned down', async () => {
    setAiPaused(true);
    expect(await runForAi('set car/body/mass 777')).toEqual({ ok: false, text: expect.stringMatching(/paused the AI link: nothing ran/) });
    expect(mass()).toBe(300);
    setAiPaused(false);
    const p = runForAi('file save Later');
    await until(() => !!useConsole.getState().asking);
    setAiPaused(true);
    expect((await p).ok).toBe(false);
    expect(useApp.getState().fileName).toBeNull();
    expect(useAiLink.getState().paused).toBe(true);
  });
});

describe('the AI’s scripts (K6)', () => {
  const code = `for (const m of [1000, 1100]) { await app.set('car/body/mass', m); app.print('mass', app.get('car/body/mass')) }\nreturn 'done'`;
  it('off by default: turned away, nothing runs, the AI told how', async () => {
    expect(useAiLink.getState().scripts).toBe(false);
    expect(await runScriptForAi(code)).toEqual({ ok: false, text: expect.stringMatching(/hasn't let the AI run scripts[\s\S]*run_commands/) });
    expect(useConsole.getState().asking).toBeNull();
    expect(mass()).toBe(300);
  });

  it('on: always waits for Allow, its whole code shown, even with no approvals; then runs as one Undo step, marked AI', async () => {
    setAiScripts(true);
    setApproval('none');
    const p = runScriptForAi(code);
    await until(() => !!useConsole.getState().asking);
    expect(useConsole.getState().asking).toEqual({ lines: [], asked: [], script: code });
    expect(mass()).toBe(300);
    answerAsk(true);
    expect(await p).toEqual({ ok: true, text: 'mass 1000\nmass 1100\ndone' });
    expect(mass()).toBe(1100);
    expect(useConsole.getState().entries.at(-1)).toMatchObject({ source: 'ai', script: true, ok: true });
    expect(useConsole.getState().scripts).not.toContain(code.trim());
    undo();
    expect(mass()).toBe(300);
  });

  it('Deny: nothing runs; paused: turned away; a mistake comes back', async () => {
    setAiScripts(true);
    const p = runScriptForAi(code);
    await until(() => !!useConsole.getState().asking);
    answerAsk(false);
    expect(await p).toEqual({ ok: false, text: 'The user didn\'t allow the script: nothing ran.' });
    expect(mass()).toBe(300);
    setAiPaused(true);
    expect((await runScriptForAi(code)).text).toMatch(/paused/);
    setAiPaused(false);
    const q = runScriptForAi(`await app.set('car/body/nope', 1)`);
    await until(() => !!useConsole.getState().asking);
    answerAsk(true);
    expect(await q).toEqual({ ok: false, text: expect.stringMatching(/^Error: [\s\S]*show car\/body[\s\S]*one Undo step/) });
  });
});

describe('file commands', () => {
  it('list, save (as a name, then again), open', async () => {
    expect((await runLine('file')).text).toMatch(/^Project: Untitled \(saved\)\nSaved in this browser: none\nCar profiles[\s\S]*2\. FSAE car \(fsae\)/);
    expect((await runLine('file save')).text).toMatch(/give a name/);
    await runLine('set car/body/mass 1100');
    expect((await runLine('file')).text).toMatch(/unsaved: the model/);
    expect((await runLine('file save "My car"')).ok).toBe(true);
    await runLine('set car/body/mass 1200');
    expect((await runLine('file save')).text).toBe('Saved “My car” in this browser (model and tests).');
    await runLine('set car/body/mass 1300');
    expect((await runLine('file open my car')).text).toMatch(/Unsaved changes to the model: add `discard`/);
    expect((await runLine('file open my car discard')).text).toBe('Opened “My car”.');
    expect(mass()).toBe(1200);
    expect((await runLine('file open nothing')).text).toMatch(/No saved project/);
  });

  it('new: the sample layout, or a car profile (the tests kept); unsaved changes need discard', async () => {
    await runLine('test add quarter mile');
    await runLine('set car/body/mass 1100');
    expect((await runLine('file new fsae')).ok).toBe(false);
    expect((await runLine('file new fsae discard')).text).toMatch(/^New FSAE car \(the tests kept\)/);
    expect(useApp.getState().tests).toHaveLength(1);
    expect((await runLine('file new kart')).ok).toBe(true);
    expect((await runLine('file new')).text).toMatch(/Unsaved changes to the tests/);
    expect((await runLine('file new discard')).ok).toBe(true);
    expect(useApp.getState().tests).toHaveLength(0);
    expect(mass()).toBe(300);
    expect((await runLine('file new spaceship')).text).toMatch(/No car profile/);
  });
});
