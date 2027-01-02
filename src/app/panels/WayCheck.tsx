/** Round 40: what is in a goal's way, in words; what can be done about it; and when it is looked for. */
import { useEffect, useState } from 'react';
import { durationText } from '../duration';
import { linesOf, type Finding, type GoalLine } from '../inTheWay';
import { choose, keepAsIs, relaxedTo, runStoreOf, stopWay, takeBetter, wayCheckOf, type WayState, type Which } from '../optimizeRuns';
import { keeps } from '../goalTrade';
import { showAllGoals } from '../optimizeMenuStore';
import { vehUpdatesOf, vehVarLabel } from '../optimizer';
import { useApp, type WayCheck } from '../store';
import { useDisplay } from '../units';
import type { VehicleProblem } from '../../core/optimize/vehicle';
import { lineMeta, missOf } from './GoalsChart';
import { atBoundsText, goalNumber, notBack } from './OptimizePanel';
import { meets } from '../goalPicture';

type Own = (l: GoalLine) => boolean;
type Disp = ReturnType<typeof useDisplay>;
const list = (names: string[]) => (names.length < 2 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names.at(-1)}`);
const valueText = (l: GoalLine, own: Own, v: number | null, disp: Disp) => { const nb = notBack(l.kind, v); if (nb) return nb; const { unit } = lineMeta(l, own(l)), t = disp.text(goalNumber(unit, v), unit); return `${t.text}${!t.unit ? '' : t.unit === '°' ? '°' : `\u00a0${t.unit}`}`; };

/** The missed goal isn't met even put first: as a *Must* it would take all it can from the others and still miss. */
const outOfReach = (f: Finding, l: GoalLine, own: Own): boolean => { const { m, aim } = lineMeta(l, own(l)), v = f.first[f.line] ?? null; return v !== null && missOf(aim, v) > 2 * m.tolerance; };
/** X8: on the tests, the better design as driven against the design now (null: not driven). */
export type DrivenPair = NonNullable<WayState['driven']> | null | undefined;
/** A finding as a sentence or two. `driven` (the Tests): what the tests made of the better design that meets it. */
export function wayText(f: Finding, lines: readonly GoalLine[], own: Own, disp: Disp, driven?: DrivenPair): string {
  const l = lines[f.line]!, name = (i: number) => lineMeta(lines[i]!, own(lines[i]!)).name, val = (i: number, v: number | null) => valueText(lines[i]!, own, v, disp);
  if (f.what === 'free') {
    // (X8: on the tests the run didn't stop early there: the tests' own score turned those moves down — say which.)
    const a = driven?.now, b = driven?.better;
    if (a && b) {
      if (!b.passed && a.passed) return 'The tests are in its way: the design that meets it fails a test.';
      if (!keeps(b.judged, a.judged)) return `The tests are in its way: the design that meets it ${b.time !== null && a.time !== null && b.time > a.time ? `drives ${(b.time - a.time).toFixed(2)} s slower` : 'scores worse on the tests'}, and at these weights that costs more than the goals gain. Raise this goal’s weight or set it to “Must meet”, or lower “Test time”’s weight.`;
      return 'No other goal is in its way, and the tests aren’t either: the better design found above meets it and is better by your goal list (the run had stopped where every small change was worse).';
    }
    return driven === null
      ? 'No other goal is in its way. The better design found above meets it; it is being driven on the tests, which may be what held it back.'
      : 'No other goal is in its way: the run had stopped where every small change was worse. The better design found above meets it.';
  }
  // What putting it first costs the goals in its way.
  const cost = f.first.length ? `Put first, it reaches ${val(f.line, f.first[f.line] ?? null)}${f.by.length ? `, and ${list(f.by.map((b) => `${name(b.line)} goes from ${val(b.line, lines[b.line]!.after)} to ${val(b.line, f.first[b.line] ?? null)}`))}` : ''}.${outOfReach(f, l, own) ? ` That is still short: as a “Must” it would take all it can from the others for it, so asking for less may suit better.` : ''}` : '';
  if (f.what === 'goal') return `${list(f.by.map((b) => name(b.line)))} ${f.by.length > 1 ? 'are each' : 'is'} in its way: ${list(f.by.map((b) => `without ${name(b.line)} it reaches ${val(f.line, b.without)}`))}. ${cost}`;
  if (f.what === 'several') return f.by.length ? `Several goals hold it back together, ${list(f.by.map((b) => name(b.line)))} the most: leaving out one alone isn’t enough. ${cost}` : `Several goals hold it back a little each. ${cost}`;
  const at = [
    ...(f.bounds.length ? [`the limits ${atBoundsText(f.bounds)}`] : []),
    ...(f.ends.length ? [`the end of the range of ${list([...f.ends.slice(0, 4).map((v) => (v.root ? vehVarLabel(v as never) : vehVarLabel({ ...v, root: undefined } as never))), ...(f.ends.length > 4 ? [`${f.ends.length - 4} more`] : [])])}`] : []),
  ];
  const best = f.first[f.line] ?? null;
  return `No other goal is in its way: even put first it reaches ${val(f.line, best)}. ${at.length ? `What stops it is ${at.join(', or ')}.` : 'What is locked, or this type of suspension, doesn’t let it go further.'}`;
}

/** What can be done about it. Nothing changes until one is picked. */
export function Choices({ which, finding: f, lines, own }: { which: Which; finding: Finding; lines: readonly GoalLine[]; own: Own }) {
  const disp = useDisplay();
  if (f.what === 'free') return null;
  const name = (i: number) => lineMeta(lines[i]!, own(lines[i]!)).name, over = f.by.map((b) => b.line);
  const less = relaxedTo(which, f.line);
  const then = which === 'tests' ? ' Used by the next run.' : ' The run then goes on from this design.';
  return (
    <div className="jm-row way-choices">
      {f.what !== 'else' && <button className="chip" onClick={() => choose(which, { do: 'favor', line: f.line, over })} title={`Sets ${name(f.line)} to “Must meet”.${then}`}>Favor {name(f.line)}</button>}
      {f.what === 'goal' && over.map((i) => <button key={i} className="chip" onClick={() => choose(which, { do: 'favor', line: i, over: [f.line] })} title={`Sets ${name(i)} to “Must meet”.${then}`}>Favor {name(i)}</button>)}
      {less !== null && <button className="chip" onClick={() => choose(which, { do: 'relax', line: f.line })} title={`Changes what ${name(f.line)} asks for to what was reached, rounded.${then}`}>Ask for {valueText(lines[f.line]!, own, less, disp)} instead</button>}
      <button className="chip" onClick={() => keepAsIs(which, f.line)} title="Changes nothing">Keep as it is</button>
    </div>
  );
}

export function WayStatus({ way, lines, own }: { way: WayState; lines: readonly GoalLine[]; own: Own }) {
  const s = way.step, part = way.part ?? 0;
  // X7 (the user: "a proper loading bar and message more than checking goal (# of #)"): the bar, the goal and what is
  // being tried, the time taken and about how long is left (from the part done so far).
  const [, tick] = useState(0);
  useEffect(() => { const t = window.setInterval(() => tick((n) => n + 1), 1000); return () => window.clearInterval(t); }, []);
  const spent = way.startedAt ? (performance.now() - way.startedAt) / 1000 : 0;
  const left = part > 0.04 && spent > 5 ? (spent / part) * (1 - part) : null;
  const finishing = s && s.of === 1 && s.phases === 1;
  return (
    <span className="way-status small-text" role="status">
      <span className="way-bar" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(part * 100)}><i style={{ width: `${Math.round(part * 100)}%` }} /></span>
      <span><span className="spinner" /> {s ? (finishing ? 'Finishing the better design found (run to its end)' : `${lineMeta(lines[s.line]!, own(lines[s.line]!)).name} (missed goal ${s.n} of ${s.of}): ${s.doing}, step ${(s.phase ?? 0) + 1} of ${s.phases ?? 1}`) : 'Starting the check'}
        {' · '}{durationText(spent)} so far{left !== null ? `, about ${durationText(left)} left` : ''}.</span>
      <span className="muted">The result can be used meanwhile.</span>
    </span>
  );
}

/** X8: the better design on the tests, in words (the time, the pass rules, the goal list). */
function drivenText(d: DrivenPair): string {
  const a = d?.now, b = d?.better;
  if (!d) return 'It is being driven on the tests…';
  if (!a || !b) return 'It couldn’t be driven on the tests.';
  const time = a.time !== null && b.time !== null ? `the time ${a.time.toFixed(2)} → ${b.time.toFixed(2)} s, ` : '';
  const pass = b.passed ? 'it passes' : 'it fails a test';
  const list = keeps(b.judged, a.judged) ? 'better by your goal list' : 'worse by your goal list at these priorities';
  return `Driven on the tests: ${time}${pass}; ${list} (score ${a.judged.score.toFixed(2)} → ${b.judged.score.toFixed(2)}).`;
}

/** The better design a check found: what it changes, and taking it. */
export function BetterDesign({ which }: { which: Which }) {
  const { result, way, problem } = runStoreOf(which)();
  const disp = useDisplay();
  const notify = useApp((s) => s.notify);
  if (!result || !problem || !way?.better) return null;
  const car = 'designs' in problem, own: Own = (l) => !car || !!l.root, a = linesOf(result), b = linesOf(way.better);
  const met = (ls: readonly GoalLine[]) => ls.filter((l) => { const { m, aim } = lineMeta(l, own(l)); return aim.wants === 'within' && l.after !== null && meets(aim, l.after, m.tolerance); }).length;
  const changes = b.flatMap((l, i) => { const { m, name, aim } = lineMeta(l, own(l)), was = a[i]!; return Math.abs(missOf(aim, l.after) - missOf(aim, was.after)) > m.tolerance ? [`${name} ${valueText(was, own, was.after, disp)} → ${valueText(l, own, l.after, disp)}`] : []; });
  const take = () => {
    if (which !== 'tests') { takeBetter(which); return; }
    const p = problem as VehicleProblem, vs = way.better!.variables;
    useApp.getState().applyVehicleOptimized(vehUpdatesOf(p, vs as never, vs.map((v) => v.after)));
    notify('The better design is applied. Run the tests to see how it drives. Undo is in the Optimize tab (Whole car).');
  };
  return (
    <div className="way-better">
      <p><b>A better design was found while checking</b>{met(b) > met(a) ? `: ${met(b)} goals met instead of ${met(a)}` : ''}. {changes.slice(0, 5).join(', ')}{changes.length > 5 ? ` and ${changes.length - 5} more` : ''}{changes.length ? '.' : ''}{which === 'tests' ? ` ${drivenText(way.driven)}` : ''}</p>
      <button className="wide-btn primary" onClick={take}>{which === 'tests' ? 'Apply the better design' : 'Use the better design'}</button>
    </div>
  );
}

/** Under a result in the Run window: the way to the chart, and the check in progress. */
export function WayInRun({ which }: { which: Which }) {
  const { result, way, problem } = runStoreOf(which)();
  if (!result || !problem) return null;
  const car = 'designs' in problem;
  return (
    <>
      <p className="small-text way-show"><button className="link-btn" onClick={() => showAllGoals()}>Show every goal’s start, result and target</button></p>
      {way?.running && <div className="jm-row"><WayStatus way={way} lines={linesOf(result)} own={(l) => !car || !!l.root} /><button className="chip" onClick={() => stopWay(which)}>■ Stop checking</button></div>}
      <BetterDesign which={which} />
    </>
  );
}

/** When what is in a goal's way is looked for after a run. */
export function WaySetting({ tests }: { tests: boolean }) {
  const c = useApp(wayCheckText), update = useApp((s) => s.updateVehicleOptimizer);
  const now = JSON.parse(c) as ReturnType<typeof wayCheckOf>, when = tests ? now.tests : now.runs;
  const set = (p: Partial<typeof now>) => update((v) => ({ ...v, wayCheck: { ...wayCheckOf({ vehicleOptimizer: v }), ...p } }));
  return (
    <div className="way-setting small-text">
      <label title="For a missed goal the optimizer is run again with it put first, and without the goals that cost, to see what is really in its way. It takes a few runs a goal; the result can be used meanwhile.">
        After a run, check what’s in a goal’s way{' '}
        <select value={when} onChange={(e) => set(tests ? { tests: e.target.value as WayCheck } : { runs: e.target.value as WayCheck })}>
          <option value="always">for every missed goal</option>
          <option value="past">for goals far off</option>
          <option value="click">only when I click</option>
        </select>
      </label>
      {when === 'past' && (
        <label title="Each goal has a tolerance it counts as met within: 0.1° for KPI, 1 mm for scrub radius. Far off is this many of them.">
          {' '}by more than <input type="number" min={1} step={1} value={now.past} onChange={(e) => { const v = Number(e.target.value); if (v >= 1) set({ past: v }); }} style={{ width: 44 }} /> × its tolerance
        </label>
      )}
    </div>
  );
}
const wayCheckText = (s: Parameters<typeof wayCheckOf>[0]) => JSON.stringify(wayCheckOf(s));
/**
 * G6 (round 42; the user: "Add a setting checkbox to auto test why after the optimize"): beside the check's button, whether it
 * runs by itself after each run (for the goals far off: the setting above says how far) or only on a click.
 */
export function AutoWayCheck({ which }: { which: 'corner' | 'vehicle' | 'tests' }) {
  const c = useApp(wayCheckText), update = useApp((s) => s.updateVehicleOptimizer);
  const now = JSON.parse(c) as ReturnType<typeof wayCheckOf>, tests = which === 'tests', when = tests ? now.tests : now.runs;
  const set = (on: boolean) => update((v) => {
    const w: WayCheck = on ? 'past' : 'click', cur = wayCheckOf({ vehicleOptimizer: v });
    return { ...v, wayCheck: { ...cur, ...(tests ? { tests: w } : { runs: w }) } };
  });
  return (
    <label className="check-label small-text auto-way" title={`Checks what is in the way of the goals missed by more than ${now.past} × their tolerance, by itself after each ${tests ? 'Tests ' : ''}run (it takes a few runs a goal; the result can be used meanwhile). Off: only when you click.`}>
      <input type="checkbox" checked={when !== 'click'} onChange={(e) => set(e.target.checked)} /> check by itself after each run
    </label>
  );
}
