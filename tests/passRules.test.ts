import { describe, expect, it } from 'vitest';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { runTest } from '../src/core';
import { useApp } from '../src/app/store';
import { buildVehicleProblem } from '../src/app/optimizer';
import { TEST_PRESETS, segmentSpec, defaultChecks, type TestDesign } from '../src/app/tests';
import { CHECK_IDS, effectiveChecks, rulesSummary, type CheckProfile } from '../src/core/tests/checks';
import { serializeProject, importProject } from '../src/app/project';
import { TestsSidebar, ChecksTable, rulesKey, withoutIgnore, onlyIgnoreChanged, keepIgnored, ignoredChecks } from '../src/app/panels/TestsPanels';
import { useTestTopic } from '../src/app/testTopic';
import { shown } from './shown';
import { slow } from './slow';

const ignoring = (c: CheckProfile, ...ids: (keyof CheckProfile)[]): CheckProfile => ({ ...c, ...Object.fromEntries(ids.map((id) => [id, { ...c[id], ignore: true }])) });

// Round 8, J5: pass rules easy to find, each with an Ignore tick.
describe('ignoring a pass rule', () => {
  it('counts it as Pass and keeps its severity; nothing ignored = the same rules', () => {
    const c = defaultChecks();
    expect(effectiveChecks(c)).toBe(c);
    const e = effectiveChecks(ignoring(c, 'nearLimit', 'understeer'));
    expect(e.nearLimit.severity).toBe('pass');
    expect(e.understeer.severity).toBe('pass');
    expect(e.oversteer.severity).toBe(c.oversteer.severity);
    expect(ignoring(c, 'understeer').understeer.severity).toBe('fail'); // kept for when it's ticked back on
  });

  it('says how many rules fail, warn and are ignored', () => {
    const c = defaultChecks();
    const fail = CHECK_IDS.filter((id) => c[id].severity === 'fail').length;
    const warn = CHECK_IDS.filter((id) => c[id].severity === 'warn').length;
    expect(rulesSummary(c)).toBe(`${fail} Fail · ${warn} Warning`);
    expect(rulesSummary(ignoring(c, 'nearLimit', 'understeer'))).toBe(`${fail - 1} Fail · ${warn - 1} Warning · 2 ignored`);
  });

  it('reaches the run through the segment spec (the test\'s rules, or the segment\'s own)', () => {
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Pothole'))!.make(), id: 't' } as TestDesign;
    t.checks = ignoring(t.checks, 'nearLimit');
    expect(segmentSpec(t.segments[0]!, t).checks!.nearLimit.severity).toBe('pass');
    t.segments[0] = { ...t.segments[0]!, checks: ignoring(defaultChecks(), 'wheelLift') };
    const own = segmentSpec(t.segments[0]!, t).checks!;
    expect(own.wheelLift.severity).toBe('pass');
    expect(own.nearLimit.severity).toBe('warn');
    expect([...ignoredChecks(t, 0)]).toEqual(['wheelLift']);
  });

  it('a run with the rule ignored has none of its findings', () => {
    const p = buildVehicleProblem(useApp.getState()).problem;
    const geoms = Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]));
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Pothole'))!.make(), id: 't' } as TestDesign;
    const run = (test: TestDesign) => runTest(p, geoms, test.segments.map((s) => segmentSpec(s, test)), { onFail: 'report', ride: true, handling: true });
    // (Wheel lift: on the world model this run isn't near the limit, M3e3.)
    const before = run(t).segments.flatMap((s) => s.findings);
    expect(before.some((f) => f.check === 'wheelLift')).toBe(true);
    const after = run({ ...t, checks: ignoring(t.checks, 'wheelLift') }).segments.flatMap((s) => s.findings);
    expect(after.some((f) => f.check === 'wheelLift')).toBe(false);
  }, slow(120000));

  it('is saved with the project, and the rules key changes with it', () => {
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Pothole'))!.make(), id: 't' } as TestDesign;
    const ignored = { ...t, checks: ignoring(t.checks, 'nearLimit') };
    expect(rulesKey(ignored)).not.toBe(rulesKey(t));
    const s = useApp.getState();
    const file = serializeProject({ ...s, tests: [ignored] } as never, 'x');
    const back = importProject(JSON.parse(JSON.stringify(file)));
    const tests = back.design.tests;
    expect(back.warnings).toEqual([]);
    expect(tests[0]!.checks.nearLimit.ignore).toBe(true);
    expect(tests[0]!.checks.understeer.ignore).toBeUndefined();
  });

  it('ticks don\'t make the profile "custom", carry over to another profile and aren\'t saved in a profile', () => {
    const c = defaultChecks();
    expect(onlyIgnoreChanged(c, ignoring(c, 'nearLimit'))).toBe(true);
    expect(onlyIgnoreChanged(c, { ...c, nearLimit: { ...c.nearLimit, severity: 'fail' } })).toBe(false);
    expect(withoutIgnore(ignoring(c, 'nearLimit')).nearLimit.ignore).toBeUndefined();
    const other = { ...defaultChecks(), nearLimit: { ...c.nearLimit, threshold: 20 } };
    const kept = keepIgnored(ignoring(c, 'nearLimit'), other);
    expect(kept.nearLimit).toEqual({ ...other.nearLimit, ignore: true });
  });
});

describe('the pass rules on the Tests page', () => {
  it('are a topic of their own, with the profile and counts beside its title', () => {
    const t = { ...TEST_PRESETS.find((x) => x.label.startsWith('Pothole'))!.make(), id: 't' } as TestDesign;
    shown(useApp, { tests: [{ ...t, checks: ignoring(t.checks, 'nearLimit') }], activeTestId: 't' });
    shown(useTestTopic, { topic: 'rules' });
    const h = renderToStaticMarkup(createElement(TestsSidebar));
    expect(h).toMatch(/<h2>Pass rules<\/h2>[\s\S]*?<span class="topic-note">[^<]*(<[^>]+>[^<]*)*?Default[^A-Z]*\d+ Fail · \d+ Warning · 1 ignored/);
    expect(h).toContain('checks-table');
    shown(useTestTopic, { topic: 'list' });
    expect(renderToStaticMarkup(createElement(TestsSidebar))).not.toContain('checks-table');
  });

  it('each rule has an Ignore tick (not the fixed ones); an ignored rule is marked and "Ignore none" appears', () => {
    const c = ignoring(defaultChecks(), 'nearLimit');
    const h = renderToStaticMarkup(createElement(ChecksTable, { checks: c, onChange: () => {} }));
    expect(h).toContain('<th title="Ignore for now: counts as Pass; the severity is kept for when it&#x27;s ticked back on">Ignore</th>');
    expect((h.match(/aria-label="Ignore /g) ?? []).length).toBe(CHECK_IDS.length);
    expect(h).toMatch(/<tr[^>]*class="sev-warn ignored"><td class="ignore-cell"><input type="checkbox" aria-label="Ignore Near the grip limit"[^>]*checked=""/);
    expect(h).toContain('Ignore none');
    expect(renderToStaticMarkup(createElement(ChecksTable, { checks: defaultChecks(), onChange: () => {} }))).not.toContain('Ignore none');
  });

  it('Run test stays in sight over the topics, and the results link to the rules', async () => {
    const h = renderToStaticMarkup(createElement(TestsSidebar));
    expect(h.indexOf('Run test')).toBeGreaterThan(-1);
    expect(h.indexOf('Run test')).toBeLessThan(h.indexOf('topic-rail'));
    const { readFileSync } = await import('node:fs');
    expect(readFileSync('src/app/panels/TestsPanels.tsx', 'utf8')).toContain('<RulesLine test={test} ran={entry?.test} />');
  });
});
