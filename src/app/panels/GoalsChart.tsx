/**
 * Round 40 (the user: "The user might not know how far something is off by, so maybe a graph or chart of the expected value vs
 * achieved of all the goals enabled … display this after an optimize"): every goal of a run on its own scale — where it
 * started, what was reached and what was asked — the furthest off first; what is in a goal's way under it, and what can be
 * done about it.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { GOAL_META } from '../../core/optimize/corner';
import { VEHICLE_GOAL_META } from '../../core/optimize/vehicle';
import { aimMiss, aimOfWant, meets, scaleSpan, type Aim } from '../goalPicture';
import { usualWant, type ListKind } from '../goalList';
import { goalRefs, isCarProblem, linesOf, type Finding, type GoalLine } from '../inTheWay';
import { designOf, goalsPreview, lineKey, lookInTheWay, rowOfLine, runStoreOf, stopWay, testsGoalsNow, TESTS_OWN, type Which } from '../optimizeRuns';
import type { RunState } from '../optimizeRuns';
import { pickRow } from '../optimizeMenuStore';
import { useApp } from '../store';
import { toDisplay, useDisplay } from '../units';
import { goalNumber, notBack } from './OptimizePanel';
import { numbersOf, ticksOf } from './Slider';
import { AutoWayCheck, BetterDesign, Choices, WayStatus, wayText } from './WayCheck';

/** A line's meaning: its wording, its unit and what it asks. `own`: a design's goal (the Corner optimizer's, or kept for a design). */
export function lineMeta(l: GoalLine, own: boolean) {
  const m = own ? GOAL_META[l.kind as keyof typeof GOAL_META] : VEHICLE_GOAL_META[l.kind as keyof typeof VEHICLE_GOAL_META];
  // G1: what the line asked (an older report, or a kind with one meaning: the kind's usual way).
  const kind = (own && l.kind === 'rollCamber' ? 'inclination' : l.kind) as ListKind;
  const want = l.want ?? usualWant(kind, { ...(l.lo !== undefined ? { lo: { text: '', value: l.lo } } : {}), ...(l.hi !== undefined ? { hi: { text: '', value: l.hi } } : {}), range: l.lo !== undefined && l.hi !== undefined });
  const aim: Aim = aimOfWant(l.kind, want, l.target, l.lo, want === 'between' && l.hi === undefined ? l.target : l.hi);
  const name = `${m.short}${l.root ? ` (${l.root} design)` : l.corners?.length && l.corners.length < 4 ? ` (${l.corners.join(', ')})` : ''}`;
  return { m, name, unit: l.kind === 'bumpSteer' ? '°' : m.unit, aim };
}
export const missOf = (aim: Aim, v: number | null): number => aimMiss(aim, v);
/** What an aim asks, in short: max, min, a value, ≤ / ≥ one, a range, or (G1) outside one. */
export const askText = (aim: Aim, say: (v: number) => string): string =>
  aim.wants === 'more' ? 'max' : aim.wants === 'less' ? 'min' : aim.out ? `outside ${say(aim.lo)} – ${say(aim.hi)}` : aim.lo === aim.hi ? say(aim.lo)
    : aim.lo === -Infinity ? `≤ ${say(aim.hi)}` : aim.hi === Infinity ? `≥ ${say(aim.lo)}` : `${say(aim.lo)} – ${say(aim.hi)}`;
/** The report's lines in the chart's order: the furthest from what was asked (in tolerances) first, then the met ones, then those with no target. */
export function chartOrder(lines: readonly GoalLine[], own: (l: GoalLine) => boolean): number[] {
  const rank = lines.map((l) => {
    const { m, aim } = lineMeta(l, own(l));
    return aim.wants !== 'within' ? -2 : l.after === null ? -3 : meets(aim, l.after, m.tolerance) ? -1 : missOf(aim, l.after) / m.tolerance;
  });
  return lines.map((_, i) => i).sort((a, b) => rank[b]! - rank[a]! || a - b);
}

/**
 * The lines the chart shows (furthest off first), which of them are missed, and how many aim at something. `now` (X9): the
 * design as it is now in place of what the run reached (it changed since).
 */
export function chartLines(result: NonNullable<RunState['result']>, problem: NonNullable<RunState['problem']>, which: Which, now?: ReadonlyMap<string, number | null> | null) {
  const car = isCarProblem(problem), refs = goalRefs(problem), lines = linesOf(result), own = (l: GoalLine) => !car || !!l.root;
  const order = chartOrder(lines, own).filter((i) => refs[i] && refs[i]!.miss !== null && !(which === 'tests' && TESTS_OWN.includes(lines[i]!.kind)));
  const at = (l: GoalLine) => (now ? now.get(lineKey(l)) ?? null : l.after);
  const missed = order.filter((i) => { const l = lines[i]!, { m, aim } = lineMeta(l, own(l)), v = at(l); return aim.wants === 'within' && v !== null && !meets(aim, v, m.tolerance); });
  const aimed = order.filter((i) => refs[i]!.aims).length;
  return { car, refs, lines, own, order, missed, aimed, at };
}
/** X6: the run's goals met, for the switch's words ("Run results (3 of 7 met)"). */
export function useRunCount(which: Which): string {
  const { result, problem } = runStoreOf(which)();
  return useMemo(() => {
    if (!result || !problem) return '';
    try { const c = chartLines(result, problem, which); return c.aimed ? ` (${c.aimed - c.missed.length} of ${c.aimed} met)` : ''; } catch { return ''; }
  }, [result, problem, which]);
}

function Bar({ unit, aim, start, value, tolerance, w, now }: { unit: string; aim: Aim; start: number | null; value: number; tolerance: number; w: number; now?: number | null }) {
  const disp = useDisplay(), c = disp.conv(unit), to = (v: number) => (Number.isFinite(v) ? toDisplay(v, c) : v);
  const [lo, hi] = scaleSpan([start, value, ...(now !== undefined && now !== null && Number.isFinite(now) ? [now] : [])], aim, tolerance).map(to) as [number, number];
  const x = (v: number) => 10 + ((Math.min(hi, Math.max(lo, v)) - lo) / (hi - lo || 1)) * (w - 20);
  const [a, b, v, s] = [to(aim.lo), to(aim.hi), to(value), start === null ? null : to(start)];
  const n = now !== undefined && now !== null && Number.isFinite(now) ? to(now) : null;
  const open = aim.wants !== 'within', point = aim.lo === aim.hi, ticks = ticksOf(lo, hi, w - 20);
  return (
    <svg width={w} height={40} aria-hidden>
      {!open && !point && !aim.out && <rect className="allowed" x={x(a)} width={Math.max(2, x(b) - x(a))} y={4} height={16} />}
      {!open && aim.out && <><rect className="allowed" x={10} width={Math.max(0, x(a) - 10)} y={4} height={16} /><rect className="allowed" x={x(b)} width={Math.max(0, w - 10 - x(b))} y={4} height={16} /></>}
      <line className="axis" x1={10} x2={w - 10} y1={20} y2={20} />
      {numbersOf(ticks, x).slice(1, -1).map((n) => <text key={n.at} className="tick" x={x(n.at)} y={35} textAnchor="middle">{n.text}</text>)}
      {!open && [...new Set([a, b])].filter(Number.isFinite).map((e) => <line key={e} className="aim" x1={x(e)} x2={x(e)} y1={2} y2={22} />)}
      {s !== null && <><line className="path" x1={x(s)} x2={x(v)} y1={12} y2={12} /><circle className="start" cx={x(s)} cy={12} r={4.5} /></>}
      <circle className={n !== null ? 'value was' : 'value'} cx={x(v)} cy={12} r={6} />
      {n !== null && <polygon className="now" points={`${x(n)},4 ${x(n) + 7},12 ${x(n)},20 ${x(n) - 7},12`} />}
    </svg>
  );
}

export function GoalsChart({ which }: { which: Which }) {
  const { result, problem, way, from } = runStoreOf(which)();
  const goals = useApp((s) => s.vehicleOptimizer.goals), links = useApp((s) => s.links);
  const current = useApp((s) => (which === 'tests' ? s.geom : null)), corners = useApp((s) => (which === 'tests' ? s.corners : null));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const moved = useMemo(() => which === 'tests' && !!result && from !== designOf(useApp.getState()), [which, result, from, current, corners, links]);
  const disp = useDisplay();
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(420);
  // X9: changed since the run (the better design applied, an edit): each goal as the design is now, worked out a moment after.
  const [now, setNow] = useState<{ at: unknown; values: Map<string, number | null> | null } | null>(null);
  const at = which === 'tests' ? designOf(useApp.getState()) : null;
  useEffect(() => {
    if (!moved) return;
    const t = window.setTimeout(() => setNow({ at, values: testsGoalsNow() }), 300);
    return () => window.clearTimeout(t);
  }, [moved, at]);
  const nowValues = moved && now?.at === at ? now.values : null;
  // G7 (round 42): before any run, every goal on as the design is now (worked out a moment after a change).
  const geom = useApp((s) => s.geom), allCorners = useApp((s) => s.corners), vo = useApp((s) => s.vehicleOptimizer), cornerSetup = useApp((s) => s.optimizer);
  const [preview, setPreview] = useState<ReturnType<typeof goalsPreview>>(null);
  useEffect(() => {
    if (result) { setPreview(null); return; }
    const t = window.setTimeout(() => setPreview(goalsPreview(which)), 400);
    return () => window.clearTimeout(t);
  }, [which, result, geom, allCorners, links, vo, cornerSetup]);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    // (The scale's column: what the name, the numbers and the word leave.)
    const look = () => setW(Math.max(150, Math.min(560, el.clientWidth - 564)));
    look();
    let frame = 0;
    const o = new ResizeObserver(() => { cancelAnimationFrame(frame); frame = requestAnimationFrame(look); });
    o.observe(el);
    return () => { cancelAnimationFrame(frame); o.disconnect(); };
  }, []);
  const pre = !(result && problem) && !!preview, shownResult = result ?? preview?.result, shownProblem = problem ?? preview?.problem;
  if (!shownResult || !shownProblem) return <p className="hint goal-none">Every goal, what it asks for and where the design is: shown here once the goals can be worked out (turn a goal on, or see the setup’s notes).</p>;
  const { refs, lines, own, order, missed: ranMissed, aimed } = chartLines(shownResult as NonNullable<RunState['result']>, shownProblem as NonNullable<RunState['problem']>, which);
  const nowMissed = nowValues ? chartLines(result!, problem!, which, nowValues).missed : null, missed = nowMissed ?? ranMissed;
  const nowOf = (l: GoalLine) => (nowValues ? nowValues.get(lineKey(l)) ?? null : undefined);
  const ask = (l: GoalLine) => {
    const { unit, aim } = lineMeta(l, own(l)), say = (v: number) => disp.text(goalNumber(unit, v), unit).text;
    return askText(aim, say);
  };
  const finding = (i: number): Finding | undefined => way?.findings.find((f) => f.line === i);
  return (
    <div className="goals-chart" ref={box}>
      <header className="goal-title">
        <h3>{nowValues || pre ? 'Now: ' : ''}{missed.length ? `${aimed - missed.length} of ${aimed} goals met` : aimed ? `All ${aimed} goals met` : 'Goals'}{nowValues && <small className="muted"> · the run reached {aimed - ranMissed.length}</small>}</h3>
        <span className="muted key"><i className="k-start" />start <i className={nowValues ? 'k-value was' : 'k-value'} />reached{nowValues && <><i className="k-now" />now</>} <i className="k-aim" />asked</span>
      </header>
      {pre && <p className="hint">No run yet: every goal that is on, as the design is now. The furthest off come first; run the optimizer to bring them in.</p>}
      {which === 'tests' && !pre && <p className="hint">The goals kept alongside the tests, before and after the run. How the tests themselves went is in the Run window.</p>}
      {moved && <p className="hint">{nowValues ? 'The design has changed since the run: ◆ and Now are the design as it is now; Start and Reached are the run’s.' : now?.at === at ? 'The design has changed since the run, and can’t be worked out as it is now: these are the run’s numbers.' : 'The design has changed since the run: working out its goals as it is now…'}</p>}
      {!moved && <BetterDesign which={which} />}
      {!moved && !pre && missed.length > 0 && (
        <div className="jm-row way-row">
          {way?.running ? <><WayStatus way={way} lines={lines} own={own} /><button className="chip" onClick={() => stopWay(which)}>■ Stop checking</button></>
            : <button className="wide-btn" onClick={() => lookInTheWay(which, missed, 1)} title="Runs the optimizer again for each missed goal: with it put first, and without the goals that cost. The result stays as it is.">{way?.findings.length ? 'Check again' : 'Find what’s in the way'}{missed.length > 1 ? ` (${missed.length} missed goals)` : ''}</button>}
          {!way?.running && <AutoWayCheck which={which} />}
          {way?.error && <span className="warn-text">The check failed: {way.error}</span>}
        </div>
      )}
      <div className="goals-rows" style={{ gridTemplateColumns: `minmax(110px, 1fr) ${w}px 62px 62px ${nowValues ? '62px ' : ''}104px 108px` }}>
        <span className="head">Goal</span><span className="head" /><span className="head num">Start</span><span className="head num">Reached</span>{nowValues && <span className="head num">Now</span>}<span className="head num">Asked</span><span className="head" />
        {order.map((i) => {
          const l = lines[i]!, { m, name, unit, aim } = lineMeta(l, own(l)), row = rowOfLine(l, own(l), goals, links), f = finding(i);
          const say = (v: number | null) => notBack(l.kind, v) ?? disp.text(goalNumber(unit, v), unit).text, off = missed.includes(i);
          const offBy = (v: number | null) => notBack(l.kind, v) ?? `off ${say(missOf(aim, v))}`;
          const level = refs[i]!.level === 'must' ? 'must meet' : refs[i]!.level === 'ifPossible' ? 'if possible' : '';
          return (
            <div key={i} className="goals-line">
              <span title={m.label}>{row ? <button className="link-btn" onClick={() => pickRow('goals', row.id)} title={`${m.label}: show it on the car`}>{name}</button> : name}{level && <small className="muted"> {level}</small>}</span>
              <span className="goal-scale">{l.after !== null && Number.isFinite(l.after) ? <Bar unit={unit} aim={aim} start={l.before} value={l.after} tolerance={m.tolerance} w={w} now={nowOf(l)} /> : <span className="muted">no number here</span>}</span>
              <span className="num muted">{say(l.before)}</span>
              {nowValues ? <><span className="num">{say(l.after)}</span><b className="num">{say(nowOf(l) ?? null)}</b></> : <b className="num">{say(l.after)}</b>}
              <span className="num muted">{ask(l)} {aim.wants === 'within' ? disp.conv(unit).unit : ''}</span>
              <span className="goals-off"><span className={off ? 'off-text' : 'ok-text'}>{aim.wants !== 'within' ? '' : off ? offBy(nowValues ? nowOf(l) ?? null : l.after) : '✓ met'}</span>
                {off && !pre && !f && !moved && !way?.running && missed.length > 1 && <button className="link-btn" onClick={() => lookInTheWay(which, [i], 1)} title={`What is in the way of ${name}? Runs the optimizer again to find out; the result stays as it is.`}>why?</button>}</span>
              {f && !moved && <div className={`goals-way${f.what === 'free' ? ' free' : ''}`}><p>{wayText(f, lines, own, disp, which === 'tests' ? way?.driven ?? null : undefined)}</p><Choices which={which} finding={f} lines={lines} own={own} /></div>}
            </div>
          );
        })}
      </div>
    </div>
  );
}
