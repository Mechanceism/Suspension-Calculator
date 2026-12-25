// Round 29, K1: the console's commands — the node view's rows by their paths, the types, links, tests, views, undo,
// and `state` / `call`; each change one Undo step; Tab completion.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, resolvedCorner } from '../src/app/store';
import { runLine, words, complete, effectOf } from '../src/app/console/commands';
import { submit, useConsole } from '../src/app/console/consoleStore';
import { undo, initHistory, resetHistory } from '../src/app/history';

const st = () => pickDesign(useApp.getState());
const run = async (line: string) => { const r = await runLine(line); if (!r.ok) throw new Error(`${line}: ${r.text}`); return r; };

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  s.setActiveCorner('FL');
  initHistory();
  resetHistory();
});

describe('words', () => {
  it('spaces split them, quotes keep spaces, # starts a comment', () => {
    expect(words('set car/body/mass  1250 # the lot')).toEqual(['set', 'car/body/mass', '1250']);
    expect(words(`rename car/diff-rear "Rear diff" ''`)).toEqual(['rename', 'car/diff-rear', 'Rear diff', '']);
    expect(words('set "FL/upper control arm/upper ball joint" 1 2 3')[1]).toBe('FL/upper control arm/upper ball joint');
    expect(words('state brakes {"on":true}')).toEqual(['state', 'brakes', '{"on":true}']);
  });
});

describe('the rows by their paths', () => {
  it('get and set a value, a point (one axis or all three), a choice; ids or names', async () => {
    await run('set car/body/mass 1250');
    expect(st().vehicle.mass.value).toBe(1250);
    expect((await run('get car/Body/Mass (all of it)')).text).toBe('Mass (all of it): 1250 kg');
    await run('set FL/part-uca/pt-ucaOut.y 330');
    expect(resolvedCorner(st(), 'FL').geom.points.ucaOut[1].value).toBe(330);
    await run('set "FL/upper control arm/upper ball joint" 535 331 2');
    expect(resolvedCorner(st(), 'FL').geom.points.ucaOut.map((f) => f.value)).toEqual([535, 331, 2]);
    await run('set car/steering/mech arm');
    expect(st().geom.steerMechanism ?? resolvedCorner(st(), 'FL').geom.steerMechanism).toBe('arm');
    await run('set car/axle-front/arbType wheelRate');
    expect(st().shared.front.antiRollBar).toBe('wheelRate');
  });

  it('refused with what to do: a level, a node, a row, a value that isn’t an option', async () => {
    expect((await runLine('set XX/body/mass 1')).text).toMatch(/isn’t a level/);
    expect((await runLine('set car/nope/mass 1')).text).toMatch(/nodes car/);
    expect((await runLine('set car/body/nope 1')).text).toMatch(/show car\/body/);
    expect((await runLine('set car/steering/mech sideways')).text).toMatch(/one of rack/);
    expect((await runLine('frobnicate')).text).toMatch(/help/);
  });

  it('modes, wires (a mount moved; beyond the type with accept), add and remove, rename', async () => {
    await run('mode car/psteer off');
    expect((await run('show car/psteer')).text).toMatch(/mode: off/);
    await run('wire FL part-uca:pt-dmpArm part-spring:pt-dmpArm');
    expect(resolvedCorner(st(), 'FL').geom.damperArm).toBe('uca');
    expect((await runLine('wire FL part-uca:join part-upright:join')).text).toMatch(/Add `accept`/);
    await run('wire FL part-uca:join part-upright:join accept');
    expect(resolvedCorner(st(), 'FL').geom.kind).toBe('custom');
    const added = await run('add diff');
    const id = /Added (diff-[\w-]+)/.exec(added.text)![1]!;
    await run(`rename car/${id} "Centre diff"`);
    expect((await run('nodes car')).text).toMatch(new RegExp(`${id}\\s+Centre diff`));
    await run(`remove car/${id}`);
    expect((await run('nodes car')).text).not.toMatch(new RegExp(id));
    expect((await runLine('remove car/body')).ok).toBe(false);
  });

  it('unwire: the wires into an input', async () => {
    await run('unwire car corner-FL:steer');
    expect((await run('show car/corner-FL')).text).not.toMatch(/→ corner-FL:steer/);
  });
});

describe('the rest of the app', () => {
  it('types, links, the active corner, the characteristics', async () => {
    await run('type RL multilink');
    expect(resolvedCorner(st(), 'RL').geom.kind).toBe('multilink');
    await run('type FR MacPherson strut');
    expect(resolvedCorner(st(), 'FR').geom.kind).toBe('macpherson');
    await run('link frontPair on');
    expect(useApp.getState().links.frontPair).toBe(true);
    await run('corner RR');
    expect(useApp.getState().activeCorner).toBe('RR');
    const r = await run('results FL');
    expect(r.text).toMatch(/Camber gain: -?\d/);
    expect(r.data).toHaveProperty('kpi');
  });

  it('tests: add from a preset, set a setting as JSON, show, remove', async () => {
    await run('test add drag strip');
    expect((await run('tests')).text).toMatch(/1\. Drag strip/);
    await run('test set 1 speedMode "max"');
    expect(useApp.getState().tests[0]!.speedMode).toBe('max');
    expect((await run('test show drag strip')).text).toMatch(/"speedMode": "max"/);
    await run('test remove 1');
    expect(useApp.getState().tests).toHaveLength(0);
    await run('test add quarter mile');
    expect(useApp.getState().tests[0]!.name).toBe('Drag strip');
    expect((await run('test add')).text).toMatch(/^The presets[\s\S]*\n1\. /);
    expect((await runLine('test add skidpad')).text).toMatch(/No preset “skidpad”/);
  });

  it('state: a setting as JSON, set from JSON; call: any action', async () => {
    expect((await run('state')).text).toMatch(/vehicle/);
    expect(JSON.parse((await run('state links')).text)).toEqual(useApp.getState().links);
    await run('state presetId "mine"');
    expect(useApp.getState().presetId).toBe('mine');
    expect((await run('call')).text).toMatch(/setPoint/);
    await run('call setActiveCorner "FR"');
    await run('call setPoint "ucaOut" 1 "333"');
    expect(resolvedCorner(st(), 'FR').geom.points.ucaOut[1].value).toBe(333);
    await run('state brakes {"on": false, "bias": 0.6}');
    expect(useApp.getState().brakes).toMatchObject({ on: false });
    expect(useApp.getState().activeCorner).toBe('FR');
  });

  it('help: the commands, one in full, the whole reference (each command in it); a value with its unit', async () => {
    const ref = (await run('help reference')).text;
    expect(ref).toMatch(/^# The Suspension Calculator console[\s\S]*## Paths[\s\S]*X outboard, Y up, Z forward[\s\S]*### file \[list/);
    for (const c of ['set', 'wire', 'test', 'state', 'call', 'file']) expect(ref).toContain(`### ${c} `);
    await run('set car/body/mass 2200 lb');
    expect(st().vehicle.mass.value).toBeCloseTo(997.9, 1);
    expect((await run('help')).text).toMatch(/^help/);
    expect((await run('help test')).text).toMatch(/test run <test\|all>/);
  });
});

describe('one Undo step a command', () => {
  it('two commands, two steps (not merged, however quick); a script of lines stops at the first that fails', async () => {
    await run('set car/body/mass 1000');
    await run('set car/body/mass 1100');
    undo();
    expect(st().vehicle.mass.value).toBe(1000);
    undo();
    expect(st().vehicle.mass.value).toBe(300);
    const out = await submit('set car/body/mass 900\nset car/body/nope 1\nset car/body/mass 800');
    expect(out.map((r) => r.ok)).toEqual([true, false]);
    expect(st().vehicle.mass.value).toBe(900);
    expect(useConsole.getState().entries.slice(-2).map((e) => e.ok)).toEqual([true, false]);
  });
  it('what a command does: reads, changes, files', () => {
    expect(effectOf('get car/body/mass')).toBe('read');
    expect(effectOf('set car/body/mass 1')).toBe('change');
    expect(effectOf('test run all')).toBe('read');
    expect(effectOf('test add drag strip')).toBe('change');
  });
});

describe('Tab completion', () => {
  it('a command, a level, a node, a row', () => {
    expect(complete('se')).toEqual(['set']);
    expect(complete('show c')).toEqual(['car']);
    expect(complete('show car/bo')).toEqual(['car/body']);
    expect(complete('get car/body/ma')).toEqual(['car/body/mass']);
  });
});
