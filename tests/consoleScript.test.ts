// Round 29, K2: the console's JavaScript mode — a script with `app`, loops and maths, one Undo step a script.
import { beforeEach, describe, expect, it } from 'vitest';
import { useApp, defaultDesign, pickDesign, resolvedCorner } from '../src/app/store';
import { runScript } from '../src/app/console/script';
import { submitScript, useConsole } from '../src/app/console/consoleStore';
import { undo, initHistory, resetHistory } from '../src/app/history';

const st = () => pickDesign(useApp.getState());

beforeEach(() => {
  useApp.getState().applyDesign(defaultDesign(), null, null);
  const s = useApp.getState();
  s.setLink('frontPair', false);
  s.setLink('rearPair', false);
  s.setLink('rearFromFront', false);
  initHistory();
  resetHistory();
});

describe('a script', () => {
  it('runs commands, gets and sets rows, reads the characteristics, prints; what it returns is shown', async () => {
    const printed: string[] = [];
    const r = await runScript(`
      const before = app.get('FL/part-uca/pt-ucaOut');
      for (const y of [320, 330, 340]) {
        await app.set('FL/part-uca/pt-ucaOut.y', y);
        app.print(y, typeof app.results('FL').camberGain);
      }
      await app.run('set car/body/mass 1250');
      return { before, mass: app.get('car/body/mass'), mech: app.get('car/steering/mech') };`, (t) => printed.push(t));
    expect(r.ok).toBe(true);
    expect(printed).toEqual(['320 number', '330 number', '340 number']);
    expect(resolvedCorner(st(), 'FL').geom.points.ucaOut[1].value).toBe(340);
    const v = r.data as { before: number[]; mass: number; mech: string };
    expect(v.before).toHaveLength(3);
    expect(v.mass).toBe(1250);
    expect(v.mech).toBe('rack');
    expect(r.text).toMatch(/"mass": 1250/);
  });

  it('the whole script is one Undo step', async () => {
    await runScript(`for (let m = 1000; m <= 1400; m += 100) await app.set('car/body/mass', m);`, () => {});
    expect(st().vehicle.mass.value).toBe(1400);
    undo();
    expect(st().vehicle.mass.value).toBe(300);
  });

  it('a mistake stops it, saying what; what it changed before stays, one Undo step', async () => {
    const r = await runScript(`await app.set('car/body/mass', 900); await app.set('car/body/nope', 1);`, () => {});
    expect(r.ok).toBe(false);
    expect(r.text).toMatch(/^Error: .*show car\/body/);
    expect(st().vehicle.mass.value).toBe(900);
    undo();
    expect(st().vehicle.mass.value).toBe(300);
    expect((await runScript('this is not javascript', () => {})).text).toMatch(/^SyntaxError/);
  });

  it('app.state is a copy: changing it changes nothing; app.store is the store', async () => {
    const r = await runScript(`const v = app.state('vehicle'); v.mass.value = 1; return [app.state('vehicle').mass.value, typeof app.store.getState().setPoint];`, () => {});
    expect(r.data).toEqual([300, 'function']);
    expect(st().vehicle.mass.value).toBe(300);
  });
});

describe('in the console', () => {
  it('logged as a script: what it prints as it comes, then what it returned; kept with the scripts before', async () => {
    await submitScript(`app.print('a'); app.print({ b: 1 }); return 7;\n`);
    const e = useConsole.getState().entries.at(-1)!;
    expect(e).toMatchObject({ script: true, ok: true, running: false, line: `app.print('a'); app.print({ b: 1 }); return 7;` });
    expect(e.out).toBe('a\n{\n "b": 1\n}\n7');
    expect(useConsole.getState().scripts.at(-1)).toBe(`app.print('a'); app.print({ b: 1 }); return 7;`);
    await submitScript(`throw new Error('no')`);
    expect(useConsole.getState().entries.at(-1)).toMatchObject({ ok: false, out: 'Error: no\n(What it changed before that is one Undo step.)' });
  });
});
