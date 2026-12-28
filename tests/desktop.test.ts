/** Round 35: the desktop app's parts that are the page's (the app's own, in Rust, are tested in src-tauri). */
import { describe, expect, it } from 'vitest';
import { existsSync, readFileSync } from 'fs';
import { carried } from '../src/app/desktop/carry';
import { cfdRunnerPy, CFD_PORT } from '../src/app/cfd/runnerPy';
import { projectPath, setProjectFile } from '../src/app/desktop/projects';
import { AI_PORT } from '../src/app/ai/aiLink';
import { LIVE_PORT } from '../src/app/live/liveServerPy';

const read = (p: string) => readFileSync(new URL(`../src-tauri/${p}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n');

describe('the desktop app (round 35)', () => {
  it('what the browser kept: projects oldest first, the rest as it was, nothing of other pages', () => {
    const lib = [{ name: 'New', usedAt: '2026-12-02', data: { a: 1 } }, { name: 'Old', usedAt: '2026-11-01', data: { a: 2 } }, { name: 'Broken' }, null];
    const r = carried(JSON.stringify({ 'suspension-calculator:library:v1': JSON.stringify(lib), 'susp.workers': '6', 'suspension-calculator.units': '{}', other: 'x' }));
    expect(r.projects.map((p) => p.name)).toEqual(['Old', 'New']);
    expect(JSON.parse(r.projects[1]!.text)).toEqual({ a: 1 });
    expect(r.rest).toEqual([['susp.workers', '6'], ['suspension-calculator.units', '{}']]);
    expect(carried(JSON.stringify({ 'suspension-calculator:library:v1': 'not json' }))).toEqual({ projects: [], rest: [] });
  });

  it('the runner built into the app is this one (npm run desktop:runner writes it), on its port', () => {
    expect(existsSync(new URL('../src-tauri/resources/sc_cfd_runner.py', import.meta.url))).toBe(true);
    expect(read('resources/sc_cfd_runner.py')).toBe(cfdRunnerPy().replace(/\r\n/g, '\n'));
    expect(read('src/aero.rs')).toContain(`const PORT: u16 = ${CFD_PORT};`);
  });

  it('the links have ports of their own (the AI link takes the next free one of ten)', () => {
    const ai = Array.from({ length: 10 }, (_, k) => AI_PORT + k);
    expect(ai).not.toContain(CFD_PORT);
    expect(ai).not.toContain(LIVE_PORT);
    expect(CFD_PORT).not.toBe(LIVE_PORT);
  });

  it('a project keeps its file only while it goes by its name (a new or imported one asks where)', () => {
    setProjectFile({ path: 'C:\\x\\My car.susp.json', name: 'My car' });
    expect(projectPath('My car')).toBe('C:\\x\\My car.susp.json');
    expect(projectPath(null)).toBeNull();
    expect(projectPath('Other')).toBeNull();
    setProjectFile(null);
    expect(projectPath('My car')).toBeNull();
  });
});
