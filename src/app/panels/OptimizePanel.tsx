/**
 * Optimizer panels, all shown in the Optimize tab (top bar):
 *  - CornerOptimizeRun + CornerGoals, CornerSearch: one corner design, kinematic + per-tire grip goals.
 *  - VehicleOptimizeRun + VehicleGoals, VehicleCases, Limits, VehicleSearch + VehicleWhatMatters: every corner design at once, goals from
 *    the whole-car solve in chosen load cases (cornering, braking, accelerating).
 * Both: pick goals and free coordinates (each with a range), run in the background, review
 * before → after, Apply (with Undo). Locked coordinates never move; locked arm dimensions are held.
 */
import { useEffect, useMemo, useState, type ReactNode } from 'react';
import { Hint } from './info';
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { parseValue, type Quantity } from '../../core/units/units';
import {
  GOAL_META, sampleCorner, goalValue, SCALAR_VARIABLES, LOWER_LIMIT_GOALS, WANTS, WANT_LABEL, wantValues,
  type GoalMeta, type Want, type ProgressInfo, type HardpointId, type Variable, type Hold,
} from '../../core/optimize/corner';
import {
  VEHICLE_GOAL_META, evaluateVehicle, vehicleGoalValue, designSamples, LIMIT_BRAKING_G, type LateralLimit, type FixedCaseKind,
  type VehicleGoalMeta, type VehicleReport, type ActiveBound,
} from '../../core/optimize/vehicle';
import {
  LIST_KINDS, newRow, isScoped, cornerKindOf, metaOf, rangeable, rowCorners, rowCovers, scopeText, usedByCar, goalOn, goalConflicts,
  cornerGoalsOf, TEST_KINDS, FIXED_WANT, INSIDE_DEFAULT, pairOf, wantOf, PRIORITIES, priorityOf, withPriority, type Priority, type GoalRow, type ListKind, type ListRow,
} from '../goalList';
import { testsOfSource } from '../tests';
import { cornerLimitKind, endsOf, followGoals, limitMeta, LIMIT_KINDS, MAX_ONLY, newLimit, rowBlocks, type LimitRow } from '../limitList';
import { useRun as useTestRuns } from './TestsPanels';
import { layoutOf, toGeometry,
  useApp, rootOf, defaultOptimizerSetup, defaultVehicleOptimizerSetup, mergedCorners,
  POINT_NAMES, activeParam, activePointKeys, OPT_DEFAULT_RANGE, GRIP_KEYS, GRIP_META,
  type Field, type OptimizerSetup, type PointKey, type GoalSetting, type CornerDesign,
  type VehScalar,
} from '../store';
import { adjustmentRanges } from '../testOptimize';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { POINT_LABELS, pointLabel } from '../components';
import type { DoubleWishboneGeometry } from '../../core/suspension/doubleWishbone';
import { lockKeys, pointAxisLocked, type Locks } from '../locks';
import { armMetrics } from '../../core/suspension/armGeometry';
import {
  buildProblem, buildVehicleProblem, runOptimizer, runVehicleOptimizer, vehUpdatesOf, vehVarLabel, vehScalarKey, parseVehScalarKey, varKey, parseVarKey, vehVarKey, parseVehVarKey, customVarKey, customOfVariable,
  pointKeyOf, designRoots, runDropJob, freeCornerRanges, freeVehicleRanges, type RunHandle, type RunResult,
} from '../optimizer';
import { useWorkerValue } from '../workerValue';
import { goalCheck, checkDesigns, type GoalNote } from '../goalCheck';
import { antiClash } from '../goalPicture';
import type { DropResult } from '../../core/tests/drop';
import { ValueInput } from './ValueInput';
import { KeyDimensions } from './KeyDimensions';
import { parseDimRangeKey, DIM_LABEL, CAR_DIMS, dimRangeKey, dimsOf } from '../keyDims';
import { keyDimOf, dimensionMoves } from '../../core/optimize/keyDims';
import { withVariables, getPoint, type CornerProblem } from '../../core/optimize/corner';
import type { VehicleProblem } from '../../core/optimize/vehicle';
import { Section, FieldRows, fmt } from './FieldRows';
import { useDisplay } from '../units';
import { SearchSelect, SensitivityReport } from './SearchTools';
import { switchWorkspace } from '../viewport/SafeHtml';
import { openOptimizeSettings, pickRow, setOptimizeTopic, useGoalView, useOptimizeMenu, type PickedRow } from '../optimizeMenuStore';
import { setNodesOn } from '../nodes/nodeViewStore';
import { RunWith } from './RunWith';
import { backToEarlier, launch, useCornerRun, useVehicleRun, type Report, type RunStore } from '../optimizeRuns';
import { WayInRun, WaySetting } from './WayCheck';
import { RowTable } from './RowTable';
import { OutsideUsual, outsideOfCar, outsideOfCorner, type Outside } from './OutsideUsual';
import { dropCheckText, type DropCheck } from '../../core/tests/drop';

const FREE_VALUES_ID = 'free-values';
/** Go to a page's Locks tab, scrolled to its free values (from the Optimize tab, which stays open). */
export function goToFreeValues(workspace: 'corner' | 'vehicle'): void {
  switchWorkspace(workspace);
  const st = useApp.getState();
  if (workspace === 'corner') st.set('leftTab', 'locks'); else st.set('vehicleTab', 'locks');
  setTimeout(() => document.getElementById(FREE_VALUES_ID)?.scrollIntoView({ block: 'start', behavior: 'smooth' }), 50);
}
import { Local, Val } from './UnitText';

const AXES = ['X', 'Y', 'Z'] as const;

const parseField = (text: string, q: Quantity, prev: Field): Field => {
  const r = parseValue(text, q);
  return r.ok ? { text, value: r.value } : { ...prev, text, error: r.error };
};
const numField = (x: number): Field => ({ text: String(Number(x.toFixed(2))), value: x });

/** Highlight a point in the viewport without leaving this tab. */
const highlight = (k: PointKey) => useApp.setState({ selection: { kind: 'point', id: k } });

// ---------------------------------------------------------------- shared pieces

type AnyMeta = GoalMeta | VehicleGoalMeta;
/**
 * Round 40, X10: *Back to center* past the check's 5 s isn't a time (the goal's number then: how far off it stayed and how
 * weakly it pulls back): said in words, not as seconds (the user's "13.12 s").
 */
export const notBack = (kind: string, v: number | null | undefined): string | null => (kind === 'returnTime' && v !== null && v !== undefined && v > 5 + 1e-9 ? (v > 35 ? 'runs to lock' : 'not back in 5 s') : null);
export const goalNumber = (unit: string, v: number | null) =>
  (v === null ? '—' : fmt(v, unit === '' || unit === 'g' || unit === '°' ? 3 : unit === 'cm²' || unit === 'N' ? 1 : 2));

/** N3: an optional value's box: blank = none. */
const BLANK: Field = { text: '', value: 0 };

/**
 * N3: a goal's target cell. A limit with a lower limit (steering effort): ≥ [lo] ≤ [max], the lower end optional
 * (blank = none). A goal that allows a range: its target, or ↔ for a range [lo] – [hi] (only outside counts).
 */
function GoalTarget({ kind, m, g, ranged, onChange }: { kind: string; m: AnyMeta; g: GoalSetting; ranged: boolean; onChange: (patch: Partial<GoalSetting>) => void }) {
  const target = <ValueInput field={g.target} unit={m.unit} width={50} onCommit={(t) => onChange({ target: parseField(t, 'ratio', g.target) })} />;
  if (m.limit && LOWER_LIMIT_GOALS.includes(kind)) {
    return (
      <span className="goal-band" title="Only a value outside counts: above the limit, or below the lower limit when one is set (blank = none)">
        <span className="muted">≥ </span>
        <ValueInput field={g.lo ?? BLANK} unit={m.unit} width={38} onCommit={(t) => onChange({ lo: t.trim() === '' ? undefined : parseField(t, 'ratio', g.lo ?? g.target) })} />
        <span className="muted"> ≤ </span>{target}
      </span>
    );
  }
  if (!ranged) return <>{m.limit && <span className="muted" title="A limit: only a value above it counts">≤ </span>}{'atLeast' in m && m.atLeast && <span className="muted" title="A floor: only a value below it counts">≥ </span>}{target}</>;
  const toggle = () => {
    if (g.range) { onChange({ range: false }); return; }
    // A first range: the target ± a tenth of it (at least 5 tolerances).
    const w = Math.max(Math.abs(g.target.value) * 0.1, m.tolerance * 5);
    onChange({ range: true, lo: g.lo ?? numField(g.target.value - w), hi: g.hi ?? numField(g.target.value + w) });
  };
  const btn = (
    <button className={`icon-btn goal-range-btn${g.range ? ' on' : ''}`} onClick={toggle}
      title={g.range ? 'A range: only a value outside it counts. Click to use one target instead.' : 'Use a range instead of one target (only a value outside it counts).'}>↔</button>
  );
  if (!g.range || !g.lo || !g.hi) return <span className="goal-band">{target}{btn}</span>;
  return (
    <span className="goal-band">
      <ValueInput field={g.lo} unit={m.unit} width={38} onCommit={(t) => onChange({ lo: parseField(t, 'ratio', g.lo!) })} />
      <span className="muted"> – </span>
      <ValueInput field={g.hi} unit={m.unit} width={38} onCommit={(t) => onChange({ hi: parseField(t, 'ratio', g.hi!) })} />
      {btn}
    </span>
  );
}

/** G1 (round 42): what each want asks, for its title. */
const WANT_TITLE: Record<Want, string> = {
  exactly: 'Exactly this value (within the goal’s tolerance).',
  below: 'Below this value: only a value above it counts.',
  above: 'Above this value: only a value below it counts.',
  between: 'Between two values: only a value outside them counts.',
  outside: 'Outside two values: only a value between them counts (the range not wanted).',
  lowest: 'As low as possible: no value to set.',
  highest: 'As high as possible: no value to set.',
};
/**
 * G1, G2 (round 42): a goal's *Want* and its value(s): one (Exactly, Below, Above), two (Between, Outside) or none (Lowest,
 * Highest); and how far inside a bound the optimizer aims (percent; *met* is still judged at the bound). The kinds with one
 * meaning keep their own cell.
 */
function GoalAsk({ kind, m, g, onChange }: { kind: ListKind; m: AnyMeta; g: GoalSetting; onChange: (patch: Partial<GoalSetting>) => void }) {
  if (FIXED_WANT.includes(kind)) {
    return m.maximize ? <span className="muted" title="Maximized: as large as possible">max</span>
      : 'minimize' in m && m.minimize ? <span className="muted" title="Minimized: as short as possible">min</span>
      : <GoalTarget kind={kind} m={m} g={g} ranged={rangeable(kind)} onChange={onChange} />;
  }
  const want = wantOf(kind, g), n = wantValues(want);
  const pick = (w: Want) => {
    if (w === want) return;
    const k = wantValues(w), [lo, hi] = pairOf(g);
    const patch: Partial<GoalSetting> = { want: w, range: w === 'between' };
    if (k === 2 && n !== 2) {
      // A first pair: the value ± a tenth of it (at least 5 tolerances), or the lower limit it had.
      const t = g.target.value, d = Math.max(Math.abs(t) * 0.1, m.tolerance * 5);
      Object.assign(patch, g.lo && g.hi ? {} : g.lo ? { hi: numField(t) } : { lo: numField(t - d), hi: numField(t + d) });
    }
    if (k === 1 && n === 2) Object.assign(patch, { target: numField(w === 'below' ? hi : w === 'above' ? lo : (lo + hi) / 2) });
    onChange(patch);
  };
  const inside = g.inside ?? numField(INSIDE_DEFAULT);
  const box = (f: Field, set: (f: Field) => void, width = 48) => <ValueInput field={f} unit={m.unit} width={width} onCommit={(t) => set(parseField(t, 'ratio', f))} />;
  const [lo, hi] = pairOf(g);
  return (
    <span className="goal-band goal-ask">
      <select className="want-pick" aria-label="Want" value={want} title={WANT_TITLE[want]} onChange={(e) => pick(e.target.value as Want)}>
        {WANTS.map((w) => <option key={w} value={w} title={WANT_TITLE[w]}>{WANT_LABEL[w]}</option>)}
      </select>
      {n === 1 && box(g.target, (target) => onChange({ target }))}
      {n === 2 && <>{box(g.lo ?? numField(lo), (f) => onChange({ lo: f }), 48)}<span className="muted"> – </span>{box(g.hi ?? numField(hi), (f) => onChange({ hi: f }), 48)}</>}
      {n > 0 && want !== 'exactly' && (
        <span className="goal-inside" title="Aim inside by: how far inside the bound the optimizer aims, in percent of the value (a range: of its width; a bound at 0: one tolerance). Met is still judged at the bound, so a design that only just meets it isn’t offered.">
          <span className="muted"> in </span>
          <ValueInput field={inside} unit="%" width={30} onCommit={(t) => onChange({ inside: parseField(t, 'ratio', inside) })} />
        </span>
      )}
    </span>
  );
}

/** A row's current value: one, or one a design (`label`) when the row covers designs that differ. */
/** A Now value; `text` in place of the number (R4: the real drop height still being worked out, or why there is none). */
type NowCell = { label?: string; v: number | null; text?: string };

/** R4c: the goal check above Run (goalCheck.ts): each note, why, and a button that adds the goal holding it. */
function GoalCheckNotes({ notes }: { notes: readonly GoalNote[] }) {
  const update = useApp((s) => s.updateVehicleOptimizer);
  if (!notes.length) return null;
  return (
    <div className="goal-check">
      {notes.map((n) => (
        <p key={n.key} className="hint">
          <span className="warn-text">⚠ {n.text}</span> {n.why}{' '}
          <button className="chip" onClick={() => update((v) => ({ ...v, goals: [...v.goals, newRow(n.add.kind, n.add.corners)] }))}
            title="Add this goal to the goal list (on, its default target)">+ Add goal: {n.add.label}</button>
        </p>
      ))}
    </div>
  );
}

/** R4: the Survives-a-drop row's Now: the real drop height (as Vehicle results → Drop height), per design. */
const dropNowCache = new WeakMap<object, DropResult | null>();
function dropNowCell(d: DropResult | null | undefined): NowCell {
  if (d === undefined) return { v: null, text: '…' };
  if (d === null) return { v: null };
  if ('why' in d) return { v: null, text: 'none' };
  return { v: d.height, ...(d.above ? { label: '≥' } : {}) };
}

/**
 * Round 16, R3: the one goal list (round 39: `RowTable`, the limits' too). Each row: on/off, the goal, its corners, target
 * (or max / min, or N3: a range), weight, current value.
 */
function GoalList({ rows, show, now, onChange, kinds, addCorners, conflicts, empty, metaFor = metaOf, lead, notes }: {
  rows: readonly GoalRow[];
  /** The group listed first. */
  lead?: string;
  /** A line under a row, by id. */
  notes?: ReadonlyMap<string, string>;
  /** A kind's label, unit and hint here (the Corner tab: its Corner meaning). */
  metaFor?: (k: ListKind) => AnyMeta & { short: string; label: string; unit: string; hint: string };
  show?: (r: GoalRow) => boolean;
  now: ((r: GoalRow) => NowCell[]) | null;
  onChange: (rows: GoalRow[]) => void;
  kinds: readonly ListKind[];
  /** A new row's corners (none: all four). */
  addCorners?: CornerId[];
  /** Ids of the rows that pull a design two ways. */
  conflicts: ReadonlySet<string>;
  empty: ReactNode;
}) {
  const disp = useDisplay();
  const blocks = useBlocks();
  const picking = usePicking('goals');
  const nowText = (g: GoalRow, unit: string, cells: NowCell[]) => {
    const has = cells.filter((c) => g.on || c.text || (c.v !== null && Number.isFinite(c.v)));
    return has.map((c) => `${c.label ? `${c.label} ` : ''}${c.text ?? notBack(g.kind, c.v) ?? disp.text(goalNumber(unit, c.v), unit).text}`).join(' · ');
  };
  return (
    <RowTable<GoalRow>
      what={['goal', 'goals']} rows={rows} {...(show ? { show } : {})} kinds={kinds} onChange={onChange} notes={new Map<string, { text: ReactNode; blocked?: boolean }>([...[...(notes ?? [])].map(([id, text]): [string, { text: ReactNode }] => [id, { text }]), ...rowNotes(blocks)])} warn={conflicts} empty={empty} {...(lead ? { lead } : {})}
      {...picking} nameOf={(k) => metaFor(k).short} make={(k, on) => newRow(k, addCorners, on)}
      titleOf={(g) => { const m = metaFor(g.kind); return `${m.label}${m.unit ? ` (${m.unit})` : ''}. ${m.hint}${usedByCar(g.kind) === 'design' ? ' Kept for each design in its corners.' : ''}${conflicts.has(g.id) ? ' ⚠ Another row of this goal with another target covers a design this one covers: the optimizer settles between them.' : ''}`; }}
      columns={<><th title="What the goal wants: exactly a value, below or above one, between or outside two, or as low or high as possible">Want</th><th title="How much a goal counts: Must goals are met first, then High, Normal and Low ones by how much each counts, then the If possible ones. Every goal starts at Normal: change one without touching the others.">Priority</th><th>Now</th></>}
      cells={(g, patch) => {
        const m = metaFor(g.kind);
        return (
          <>
            <td className="nowrap">
              <GoalAsk kind={g.kind} m={m} g={g} onChange={patch} />
            </td>
            <td className="goal-counts">
              <PriorityPick g={g} levels={g.kind !== 'testTime'} onChange={patch} />
            </td>
            <td className="mono muted goal-now">{now ? nowText(g, m.unit, now(g)) : '…'} <span className="unit nowrap">{g.kind === 'bumpSteer' ? '° (max)' : disp.conv(m.unit).unit}</span></td>
          </>
        );
      }}
    />
  );
}
/**
 * Round 47, B1: a goal's priority, one dropdown (Must, High, Normal, Low, If possible, Custom…); Custom shows the weight.
 * `levels` false (Test time, which has no level): High, Normal, Low and Custom only.
 */
function PriorityPick({ g, levels, onChange }: { g: GoalRow; levels: boolean; onChange: (p: Partial<GoalRow>) => void }) {
  const now = priorityOf(g);
  // Custom chosen stays open while its weight is typed (even at a value High, Normal or Low also have).
  const [custom, setCustom] = useState(false);
  const at: Priority = custom && !g.level ? 'custom' : now;
  const choices = PRIORITIES.filter((p) => levels || (p.id !== 'must' && p.id !== 'ifPossible'));
  const title = PRIORITIES.find((p) => p.id === at)?.title ?? '';
  const weighted = at === 'custom' || (!!g.level && g.weight.value !== 1);
  return (
    <>
      <select className={`level-pick ${at}`} aria-label="Priority" value={at} title={title}
        onChange={(e) => { const p = e.target.value as Priority; setCustom(p === 'custom'); onChange(withPriority(p, g)); }}>
        {choices.map((p) => <option key={p.id} value={p.id} title={p.title}>{p.label}</option>)}
      </select>
      {weighted && <span title="The weight against the Normal goals: 1 = Normal, 2 = twice as much, 0 = not counted">
        <ValueInput field={g.weight} unit="" width={36} onCommit={(t) => onChange({ weight: parseField(t, 'ratio', g.weight) })} /></span>}
    </>
  );
}
/** O6: a row's name shows it in the tab's middle (not in the Optimize window beside another tab: there's no such view there). */
function usePicking(list: PickedRow['list']) {
  const here = useApp((s) => s.workspace === 'optimize');
  const picked = useGoalView((s) => (s.on && s.picked?.list === list ? s.picked.id : null));
  return here ? { picked, onPick: (r: { id: string }) => { setNodesOn(false); pickRow(list, r.id); } } : {};
}
/** The goals changed: a limit that follows a goal's range follows it (limitList.ts). */
const setGoals = (goals: GoalRow[]) => useApp.getState().updateVehicleOptimizer((v) => ({ ...v, goals, limits: followGoals(v.goals, goals, v.limits) }));

/** R3: the rows' conflicts as a set of row ids. */
const clashIds = (rows: readonly GoalRow[], links: Parameters<typeof rootOf>[1]): Set<string> =>
  new Set(goalConflicts(rows, (id) => rootOf(id, links)).flatMap((c) => [c.a, c.b]));

type RangeMap = Record<string, { lo: Field; hi: Field }>;

/**
 * Round 18, S1: a coordinate in the free list. Every coordinate not locked is free (the user: "if the user didn't set
 * a distance or lock something then it's fine to move"): within its own range when the user set one, else ±25 mm
 * about where it is now.
 */
interface FreeRow {
  key: string;
  k?: PointKey;
  label: string;
  now: number;
  /** The user's range (stored); none: ±25 mm about where it is now. */
  range?: { lo: Field; hi: Field };
  locked: boolean;
  /** The lock the 🔒 button toggles (none: locked another way — with its part, in Locks). */
  lockKey?: string;
}

/** A design's hardpoints (every one its type uses), free or locked. */
function pointRows(root: CornerId, g: CornerDesign['geom'], locks: Locks, ranges: RangeMap, key: (k: PointKey, a: 0 | 1 | 2) => string): FreeRow[] {
  const layout = layoutOf(g);
  return activePointKeys(g.kind, layout, g.steerMechanism, g.steeredAxle, g.second).flatMap((k) => ([0, 1, 2] as const).map((a) => {
    const locked = pointAxisLocked(locks, root, k, a, g.damperArm, g.kind, layout, g.steerMechanism, g.steeredAxle, g.second);
    const lk = lockKeys.point(root, k, a);
    return { key: key(k, a), k, label: `${pointLabel(k, g.kind, layout)} ${AXES[a]}`, now: g.points[k][a].value, range: ranges[key(k, a)], locked, ...(!locked || locks[lk] ? { lockKey: lk } : {}) };
  }));
}

/** A custom linkage's joint points, free or locked. */
function customRows(root: CornerId, g: CornerDesign['geom'], locks: Locks, ranges: RangeMap): FreeRow[] {
  if (g.kind !== 'custom' || !g.custom) return [];
  return g.custom.joints.flatMap((j) => (j.kind === 'ball' ? ['p'] as const : ['p', 'q'] as const).flatMap((w) => {
    const pt = w === 'q' ? j.q : j.p;
    if (!pt) return [];
    return ([0, 1, 2] as const).map((a) => {
      const lk = lockKeys.custom(root, j.id, w, a);
      const key = customVarKey(j.id, w, a);
      return { key, label: `${j.name}${j.kind === 'ball' ? '' : w === 'p' ? ' (1)' : ' (2)'} ${AXES[a]}`, now: [pt.x, pt.y, pt.z][a]!, range: ranges[key], locked: !!locks[lk], lockKey: lk };
    });
  }));
}

/** Round 18, S1: every coordinate of a design — free ones with their range (the user's or ±25 mm), locked ones greyed; 🔒 locks or unlocks one. */
function FreeCoordinates({ rows, header, update }: { rows: FreeRow[]; header?: ReactNode; update: (fn: (r: RangeMap) => RangeMap) => void }) {
  const disp = useDisplay();
  const toggleLock = useApp((s) => s.toggleLock);
  const free = rows.filter((r) => !r.locked);
  const own = free.filter((r) => r.range);
  const locked = rows.length - free.length;
  const rangeOf = (r: FreeRow) => r.range ?? { lo: numField(r.now - OPT_DEFAULT_RANGE), hi: numField(r.now + OPT_DEFAULT_RANGE) };
  const setRange = (r: FreeRow, which: 'lo' | 'hi', text: string) => update((m) => {
    const cur = m[r.key] ?? rangeOf(r);
    return { ...m, [r.key]: { ...cur, [which]: parseField(text, 'length', cur[which]) } };
  });
  const reset = (keys: string[]) => update((m) => { const n = { ...m }; for (const k of keys) delete n[k]; return n; });
  return (
    <Section title={`Free coordinates (${free.length})`}>
      {header}
      <Hint>Every coordinate that isn&apos;t locked is free: the optimizer may move it within ±{OPT_DEFAULT_RANGE} mm of where it is, unless you give it its own range (Min / Max). 🔒 keeps one where it is.</Hint>
      {own.length > 0 && (
        <div className="jm-row">
          <button className="chip" title="Forget the ranges you set (and the ones a Tests optimize run widened): back to ±25 mm about where each coordinate is now"
            onClick={() => reset(own.map((r) => r.key))}>Reset {own.length} range{own.length === 1 ? '' : 's'} to ±{OPT_DEFAULT_RANGE} mm</button>
        </div>
      )}
      <details className="opt-picker free-list">
        <summary>{free.length} free{own.length ? ` · ${own.length} with their own range` : ''}{locked ? ` · ${locked} locked` : ''}</summary>
        <table className="opt-table">
          <thead><tr><th>Coordinate</th><th>Now</th><th>Min</th><th>Max</th><th /></tr></thead>
          <tbody>
            {rows.map((r) => {
              const rg = rangeOf(r);
              const outside = !r.locked && (r.now < Math.min(rg.lo.value, rg.hi.value) - 1e-9 || r.now > Math.max(rg.lo.value, rg.hi.value) + 1e-9);
              return (
                <tr key={r.key} className={r.locked ? 'off' : r.range ? '' : 'free-default'}>
                  <td>{r.k ? <button className="link-btn" title={`${activeParam(POINT_NAMES[r.k])} — highlight in the view`} onClick={() => highlight(r.k!)}>{r.label}</button> : <span>{r.label}</span>}</td>
                  <td className={`mono nowrap${outside ? ' warn-text' : ''}`} title={outside ? 'Outside its range: the optimizer starts from the nearest limit' : undefined}>{disp.text(fmt(r.now, 1), 'mm').text}</td>
                  {r.locked ? <td colSpan={2} className="muted">locked</td> : (
                    <>
                      <td title={r.range ? undefined : `±${OPT_DEFAULT_RANGE} mm about where it is (type to set its own)`}><ValueInput field={rg.lo} unit="mm" width={50} onCommit={(t) => setRange(r, 'lo', t)} /></td>
                      <td title={r.range ? undefined : `±${OPT_DEFAULT_RANGE} mm about where it is (type to set its own)`}><ValueInput field={rg.hi} unit="mm" width={50} onCommit={(t) => setRange(r, 'hi', t)} /></td>
                    </>
                  )}
                  <td className="nowrap">
                    {r.range && !r.locked ? <button className="icon-btn" title={`Back to ±${OPT_DEFAULT_RANGE} mm about where it is`} onClick={() => reset([r.key])}>↺</button> : null}
                    <button className="icon-btn" disabled={!r.lockKey}
                      title={!r.lockKey ? 'Locked with its part (Locks above)' : r.locked ? 'Locked: click to free it' : 'Free: click to lock it where it is'}
                      onClick={() => r.lockKey && toggleLock(r.lockKey)}>{r.locked ? '🔒' : '🔓'}</button>
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </details>
    </Section>
  );
}

export { useCornerRun, useVehicleRun } from '../optimizeRuns';

/** Round 9, K3: run the vehicle optimizer from another page — the Optimize tab opens at Whole car and starts it there. */
export function requestVehicleRun() {
  useVehicleRun.setState({ startRequested: true });
  openOptimizeSettings('vehicle');
}

function RunArea({ which, useRun, problem, blockers, notes, label, works, current, meta, onApply, undo, preview, outside }: {
  which: 'corner' | 'vehicle';
  useRun: RunStore;
  problem: CornerProblem | VehicleProblem;
  blockers: string[]; notes: ReactNode; label: string;
  /** What it works with (its goals and limits), under the button. */
  works: ReactNode;
  current: unknown;
  meta: Record<string, AnyMeta>;
  onApply: (r: Report) => void;
  /** O5: what of a result is outside its usual range (of one design: `root`). */
  outside?: { find: (r: Report) => Outside[]; root?: CornerId };
  undo: { available: boolean; run: () => void };
  /** The result's geometry, to show as a ghost in the Corner view before applying. */
  preview?: (r: Report) => DoubleWishboneGeometry | null;
}) {
  const run = useRun();
  const previewing = useApp((s) => !!s.previewGeometry);
  const clearPreview = () => useApp.setState({ previewGeometry: null });
  const disp = useDisplay();
  const go = () => {
    clearPreview();
    launch(which, problem, current);
  };
  useEffect(() => {
    if (!run.startRequested) return;
    useRun.setState({ startRequested: false });
    if (!run.running && !blockers.length) go();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [run.startRequested]);
  const stale = !!run.result && run.from !== current;
  const p = run.progress;
  const pct = (a: number, b: number) => (a > 0 ? `${fmt(100 * (1 - b / a), 1)}%` : '—');
  // (A whole-car result's other variables and key dimensions in words too.)
  const coordLabel = (v: Report['variables'][number]) => (v.root ? vehVarLabel(v as never) : keyDimOf(v.point) ? DIM_LABEL[keyDimOf(v.point)!] : `${POINT_LABELS[pointKeyOf(v.point as HardpointId)]} ${AXES[v.axis]}`);
  const unitOf = (v: Report['variables'][number]) => (v.point === 'staticCamber' || v.point === 'staticToe' ? '°' : v.point === 'tirePressure' ? 'kPa' : v.point === 'springRate' ? 'N/mm' : v.point === 'barRate' ? barUnit(v.root === 'RL' ? 'rear' : 'front') : 'mm');

  return (
    <div className="opt-run">
      {blockers.map((b) => <p key={b} className="hint warn-text">{b}</p>)}
      {notes}
      <div className="jm-row">
        {!run.running
          ? <button className="wide-btn primary" disabled={blockers.length > 0} onClick={go}>▶ {label}</button>
          : <button className="wide-btn" onClick={() => run.handle?.stop()}>■ Stop (keep best so far)</button>}
      </div>
      {works}
      <WaySetting tests={false} />
      {run.running && (
        <p className="mono small-text">
          {p ? `Iteration ${p.iteration} · miss ${fmt(p.cost0, 1)} → ${fmt(p.cost, 3)} (−${pct(p.cost0, p.cost)}) · ${p.evaluations} solves` : 'Starting…'}
        </p>
      )}
      {run.error && <p className="hint warn-text">Optimizer failed: {run.error}</p>}
      {run.result && (
        <div className="opt-result">
          <div className="locks-head">
            Result <span className="muted">({run.result.status}, {run.result.iterations} iterations, miss {run.result.cost > run.result.cost0 ? '+' : '−'}{pct(run.result.cost0, run.result.cost).replace('-', '')})</span>
          </div>
          <WayInRun which={which} />
          {run.earlier && <p className="small-text run-earlier">This took the place of an earlier result. <button className="link-btn" onClick={() => { clearPreview(); backToEarlier(which); }}>Back to that one</button></p>}
          <table className="opt-table">
            <thead><tr><th>Goal</th><th>Before</th><th>After</th><th>Target</th></tr></thead>
            <tbody>
              {[
                ...run.result.goals.map((g) => ({ g, m: meta[g.kind]!, tag: g.corners?.length && g.corners.length < 4 ? scopeText({ kind: g.kind as ListKind, corners: g.corners }) : '' })),
                ...(run.result.designGoals ?? []).map((g) => ({ g, m: GOAL_META[g.kind as keyof typeof GOAL_META] as AnyMeta, tag: `${g.root} design` })),
              ].map(({ g, m, tag }, i) => {
                return (
                  <tr key={i}>
                    <td title={m.label}>{m.short}{tag && <span className="muted"> ({tag})</span>}</td>
                    <td className="mono">{notBack(g.kind, g.before) ?? disp.text(goalNumber(m.unit, g.before), m.unit).text}</td>
                    <td className="mono"><b>{notBack(g.kind, g.after) ?? disp.text(goalNumber(m.unit, g.after), m.unit).text}</b></td>
                    <td className="mono muted nowrap">
                      {m.maximize ? 'max' : g.kind === 'bumpSteer' ? '0°'
                        // N3: a range, or a limit with its lower limit.
                        : g.lo !== undefined && g.hi !== undefined ? `${disp.text(fmt(g.lo, 2), m.unit).text} – ${disp.text(fmt(g.hi, 2), m.unit).text}`
                        : g.lo !== undefined && m.limit ? `${disp.text(fmt(g.lo, 2), m.unit).text} – ${disp.text(fmt(g.target, 2), m.unit).text}`
                        : `${m.limit ? '≤ ' : 'atLeast' in m && m.atLeast ? '≥ ' : ''}${disp.text(fmt(g.target, 2), m.unit).text}`}{' '}
                      <span className="unit">{m.maximize || g.kind === 'bumpSteer' ? '' : disp.conv(m.unit).unit}</span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
          <table className="opt-table">
            <thead><tr><th>Coordinate</th><th>Before</th><th>After</th><th>Δ</th></tr></thead>
            <tbody>
              {run.result.variables.map((v) => (
                <tr key={`${v.root ?? ''}.${v.point}.${v.axis}`}>
                  <td className="nowrap">{pointKeyOf(v.point as HardpointId)
                    ? <button className="link-btn" onClick={() => highlight(pointKeyOf(v.point as HardpointId))}>{coordLabel(v)}</button>
                    : coordLabel(v)}</td>
                  <td className="mono">{disp.text(fmt(v.before, 2), unitOf(v)).text}</td>
                  <td className="mono">{disp.text(fmt(v.after, 2), unitOf(v)).text}</td>
                  <td className="mono nowrap">
                    {disp.text(fmt(v.after - v.before, 2), unitOf(v)).text}
                    {v.atLimit && <span className="warn-text" title="Stopped at its range limit: widen the range or free more coordinates for a better result"> ⚠ limit</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
          {!!run.result.atBounds?.length && (
            <p className="hint warn-text" title="The result sits at (or past) these characteristic limits: widen them under Limits to let it go further">
              At a limit: {atBoundsText(run.result.atBounds)}.
            </p>
          )}
          {outside && <OutsideUsual key="out" of={run.result} find={() => outside.find(run.result!)} {...(outside.root ? { root: outside.root } : {})} />}
          {run.result.dropCheck && (
            <p className={`hint${run.result.dropCheck.passes ? '' : ' warn-text'}`}
              title="The Survives-a-drop goal's real check: the result dropped flat from the goal's height (parts and the driver judged as in Vehicle results → Drop height). A failed one raises the energy goal 10 % and the run goes on (at most twice).">
              {run.result.dropCheck.passes ? '✓' : '⚠'} Real drop from {disp.text(fmt(run.result.dropCheck.height, 2), 'm').text} {disp.conv('m').unit}: {dropCheckText(run.result.dropCheck)}
              {run.result.dropRecheck ? ` (it failed before: the drop asked of the energy goal was raised ${run.result.dropRecheck}× and the run went on)` : ''}.
            </p>
          )}
          {stale && <p className="hint warn-text">The design changed since this run. Run again before applying.</p>}
          <div className="jm-row">
            <button className="wide-btn primary" disabled={stale} onClick={() => { clearPreview(); onApply(run.result!); useRun.setState({ result: null, from: null, way: null, earlier: null }); }}>Apply to design</button>
            <button className="wide-btn" onClick={() => { clearPreview(); useRun.setState({ result: null, from: null, way: null, earlier: null }); }}>Discard</button>
          </div>
          {preview && preview(run.result) && (
            <label className="check-row" title="Draw the optimized design faintly over the current one in the Corner view (it follows the travel and steering sliders) before deciding">
              <input type="checkbox" checked={previewing} onChange={(e) => useApp.setState({ previewGeometry: e.target.checked ? preview(run.result!) : null })} /> Preview in the view (ghost)
            </label>
          )}
        </div>
      )}
      {undo.available && !run.result && (
        <div className="jm-row">
          <span className="muted">Optimization applied.</span>
          <button className="chip" onClick={undo.run}>Undo</button>
        </div>
      )}
    </div>
  );
}

const holdLabel = (h: Hold & { root?: string }) => {
  const r = h.root ? `${h.root} ` : '';
  if ('dimension' in h) {
    const d = h.dimension;
    return `${r}${POINT_LABELS[pointKeyOf(d.a)]} → ${POINT_LABELS[pointKeyOf(d.b)]} ${MEASURE_SHORT[d.measure]}`;
  }
  return `${r}${h.arm.toUpperCase()} ${h.which === 'planAngle' ? 'plan angle' : h.which === 'frontViewAngle' ? 'front-view angle' : h.which}`;
};
const MEASURE_SHORT: Record<string, string> = { distance: 'distance', dx: 'ΔX', dy: 'ΔY', dz: 'ΔZ', front: 'front-view angle', side: 'side-view angle', top: 'top-view angle', slope: 'slope' };

const ANGLE_MEASURES = new Set(['front', 'side', 'top', 'slope']);
type KeptRange = { hold: Hold; lo: number; hi: number; root?: string };
const keptLabel = (r: KeptRange) => {
  const deg = 'dimension' in r.hold && ANGLE_MEASURES.has(r.hold.dimension.measure);
  const f = (v: number) => (Math.round(v * 10) / 10).toString();
  return `${holdLabel({ ...r.hold, root: r.root })} ${f(r.lo)}–${f(r.hi)}${deg ? '°' : ' mm'}`;
};
const skippedNote = (skipped: string[], label: (k: string) => string, holds: (Hold & { root?: string })[], byDims: string[] = [], kept: KeptRange[] = []) => (
  <>
    {skipped.length > 0 && <p className="hint">Skipped (locked): {skipped.map(label).join(', ')}</p>}
    {byDims.length > 0 && <p className="hint">Set by a key dimension: {byDims.map(label).join(', ')}</p>}
    {holds.length > 0 && <p className="hint">Held (locked): {holds.map(holdLabel).join(', ')}</p>}
    {kept.length > 0 && <p className="hint">Kept within (key dimensions to find): {kept.map(keptLabel).join(', ')}</p>}
  </>
);

/** Inputs that the problems depend on (memo key). */
const useProblemDeps = () => [
  useApp((s) => s.optimizer), useApp((s) => s.vehicleOptimizer), useApp((s) => s.geom), useApp((s) => s.corners),
  useApp((s) => s.locks), useApp((s) => s.links), useApp((s) => s.activeCorner), useApp((s) => s.droop), useApp((s) => s.bump),
  useApp((s) => s.settings), useApp((s) => s.tire), useApp((s) => s.tireModel), useApp((s) => s.volumeChange), useApp((s) => s.spring),
  useApp((s) => s.damper), useApp((s) => s.bumpStop), useApp((s) => s.vehicle), useApp((s) => s.grip), useApp((s) => s.shared),
  useApp((s) => s.cornerLoadMode), useApp((s) => s.autoPreload), useApp((s) => s.tests), useApp((s) => s.steer), useApp((s) => s.steerCurve),
  useApp((s) => s.frameLinks), useApp((s) => s.rideHeight), useApp((s) => s.dimensions),
];

/** Built once for every part of the tab that asks (the lists, the run, the goal's picture), again when an input changes. */
const once = <B,>(build: () => B) => {
  let last: { deps: unknown[]; built: B } | null = null;
  return (deps: unknown[]): B => {
    if (!last || last.deps.some((d, i) => d !== deps[i])) last = { deps, built: build() };
    return last.built;
  };
};
const cornerProblem = once(() => buildProblem(useApp.getState()));
const carProblem = once(() => buildVehicleProblem(useApp.getState()));
export const useCornerProblem = () => cornerProblem(useProblemDeps());
export const useCarProblem = () => carProblem(useProblemDeps());
/** A problem's car solved as it is now (0.1–0.3 s), kept with the problem. */
const carSolved = new WeakMap<VehicleProblem, ReturnType<typeof evaluateVehicle>>();
export function solvedNow(p: VehicleProblem) {
  if (!carSolved.has(p)) carSolved.set(p, evaluateVehicle(p, Object.fromEntries(Object.entries(p.designs).map(([r, d]) => [r, d!.geometry]))));
  return carSolved.get(p)!;
}
/** The corner problem's design (or another geometry of it) through its travel. */
export const sampleOf = (p: CornerProblem, g: DoubleWishboneGeometry = p.geometry) =>
  sampleCorner(g, { droop: p.droop, bump: p.bump, samples: p.samples, rackPositions: p.rackPositions, rollAngle: p.rollAngle, wheelbase: p.wheelbase, tire: p.tire, steering: p.steering });

// ---------------------------------------------------------------- corner optimizer

function useSetup(): OptimizerSetup {
  const stored = useApp((s) => s.optimizer[rootOf(s.activeCorner, s.links)]);
  return useMemo(() => stored ?? defaultOptimizerSetup(), [stored]);
}

function CornerPresets() {
  const update = useApp((s) => s.updateOptimizer);
  const updateVehicle = useApp((s) => s.updateVehicleOptimizer);
  const geom = useApp((s) => s.geom);
  const locks = useApp((s) => s.locks);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  // Round 18, S1: a preset sets goals only (every unlocked coordinate is free; it no longer replaces the free list).
  const preset = (on: ListKind[]) => {
  // R3: the goals into the one list — switched on where a row covers this design, added for its corners where none does.
  updateVehicle((v) => {
    const st = useApp.getState();
    const mine = CORNER_IDS.filter((id) => rootOf(id, st.links) === root);
    let goals = [...v.goals];
    for (const k of on) {
      const zero = k === 'bumpSteer' ? { target: { text: '0', value: 0 } } : {};
      // (An all-corners row that is off would switch the other designs' on too.)
      const have = goals.filter((r) => r.kind === k && mine.some((id) => rowCovers(r, id)) && (r.on || rowCorners(r).every((id) => mine.includes(id))));
      goals = have.length ? goals.map((r) => (have.includes(r) ? { ...r, on: true } : r)) : [...goals, { ...newRow(k, mine), ...zero }];
    }
    return { ...v, goals };
  }); };
  return (
    <div className="jm-row">
      {/* Classic bump-steer knobs: both tie-rod heights and the tie-rod length (inner end, along the rack). */}
      <button className="chip on" onClick={() => preset(['bumpSteer'])}
        title="Goal: bump steer (switched on, or added for this design). It moves every free coordinate: lock what should stay (e.g. all but the tie-rod ends for the classic fix).">
        Bump steer
      </button>
      <button className="chip on" onClick={() => preset(['grip', 'bumpSteer'])}
        title="Goals: grip (static + outside wheel in roll) and bump steer (switched on, or added for this design). It moves every free coordinate.">
        Grip + bump steer
      </button>
      <button className="chip" onClick={() => update(() => defaultOptimizerSetup())}>Reset</button>
    </div>
  );
}

/** Setup values the corner optimizer can move (key → label, typical ± range, hint). */
const SCALAR_LABEL: Record<string, { label: string; range: number; hint: string }> = {
  staticCamber: { label: 'Static camber (°)', range: 1, hint: 'The wheel\'s camber at ride height (deg): moves with the grip and inclination goals' },
  staticToe: { label: 'Static toe (°)', range: 0.3, hint: 'The wheel\'s toe at ride height (deg)' },
  tirePressure: { label: 'Tire pressure (kPa)', range: 20, hint: 'The set pressure (gas tire model): changes the contact patch and the grip goals' },
};

/** Arm and tie-rod lengths the optimizer must keep within a min / max. */
function LengthRanges({ setup, update }: { setup: OptimizerSetup; update: (fn: (o: OptimizerSetup) => OptimizerSetup) => void }) {
  const geom = useApp((s) => s.geom);
  const g = toGeometry(geom);
  const now = { uca: armMetrics(g.uca).length, lca: armMetrics(g.lca).length, tieRod: Math.hypot(g.tieRod.outer.x - g.tieRod.inner.x, g.tieRod.outer.y - g.tieRod.inner.y, g.tieRod.outer.z - g.tieRod.inner.z) };
  const label = { uca: 'Upper arm length', lca: 'Lower arm length', tieRod: 'Tie-rod length' } as const;
  const lr = setup.lengthRanges ?? {};
  const set = (k: keyof typeof now, v: { lo: Field; hi: Field } | undefined) => update((o) => {
    const next = { ...(o.lengthRanges ?? {}) };
    if (v) next[k] = v; else delete next[k];
    return { ...o, lengthRanges: next };
  });
  return (
    <Section title={`Length ranges (${Object.keys(lr).length})`} open={Object.keys(lr).length > 0}>
      <Hint>Keep a length between a min and max while the points move (an arm: pivot axis to ball joint). Lock it instead to hold it exactly.</Hint>
      <table className="opt-table">
        <thead><tr><th /><th>Now</th><th>Min</th><th>Max</th></tr></thead>
        <tbody>
          {(Object.keys(now) as (keyof typeof now)[]).map((k) => {
            const r = lr[k];
            return (
              <tr key={k}>
                <td><label className="check-label"><input type="checkbox" checked={!!r} onChange={(e) => set(k, e.target.checked ? { lo: numField(Math.round(now[k] - 10)), hi: numField(Math.round(now[k] + 10)) } : undefined)} /> {label[k]}</label></td>
                <td className="mono">{fmt(now[k], 1)}</td>
                <td>{r && <ValueInput field={r.lo} unit="mm" width={56} onCommit={(t) => set(k, { ...r, lo: parseField(t, 'length', r.lo) })} />}</td>
                <td>{r && <ValueInput field={r.hi} unit="mm" width={56} onCommit={(t) => set(k, { ...r, hi: parseField(t, 'length', r.hi) })} />}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}

/** The *Now* values of the active corner's design (none while dragging). */
function useCornerNow(built: ReturnType<typeof buildProblem>): ((r: ListRow & { target?: Field }) => NowCell[]) | null {
  const interacting = useApp((s) => s.interacting);
  return useMemo(() => {
    if (interacting) return null;
    const s = sampleOf(built.problem);
    if (!s) return null;
    return (r) => { const k = cornerKindOf(r.kind); return [{ v: k ? goalValue(k, s, r.target?.value) : null }]; };
  }, [built, interacting]);
}

/** Optimize → Corner → Goals: the rows about the active corner's design, and its presets. */
export function CornerGoals() {
  const rows = useApp((s) => s.vehicleOptimizer.goals);
  const droop = useApp((s) => s.droop);
  const bump = useApp((s) => s.bump);
  const interacting = useApp((s) => s.interacting);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const links = useApp((s) => s.links);
  const sharers = CORNER_IDS.filter((id) => rootOf(id, links) === root);
  const built = useCornerProblem();

  const now = useCornerNow(built);
  // R3: the rows about this design (a corner of it ticked) that the Corner optimizer uses.
  const mine = (r: GoalRow) => !!cornerKindOf(r.kind) && sharers.some((id) => rowCovers(r, id));

  return (
    <div className="inspector optimize-panel">
      <CornerPresets />
      <Hint>
        The <b>{root}</b> design{sharers.length > 1 ? ` (shared with ${sharers.filter((s) => s !== root).join(', ')})` : ''} (the active corner's): the
        optimizer moves only the free coordinates, each within its range, to meet the goals. Locked values never move; locked arm dimensions are held.
        Travel range <Val v={-Math.abs(droop)} unit="mm" digits={0} /> to +<Val v={Math.abs(bump)} unit="mm" digits={0} /> (motion bar).
      </Hint>
        <Hint>
          The goals about the {root} design (one of its corners ticked). It is one list with the Whole car tab's: a goal added
          here is for {sharers.join(', ')}; there you see them all.
        </Hint>
        <GoalList rows={rows} show={mine} now={now} onChange={setGoals}
          kinds={LIST_KINDS.filter((k) => !!cornerKindOf(k))} addCorners={sharers} conflicts={clashIds(rows, links)} metaFor={(k) => GOAL_META[cornerKindOf(k)!]}
          empty={<>No goals for this design yet: add one below, or use a preset above.</>} />
    </div>
  );
}

/** Optimize → Corner → Search: how the design is judged and searched, and what may move. */
export function CornerSearch() {
  const setup = useSetup();
  const update = useApp((s) => s.updateOptimizer);
  // (The count of free values follows the design, its locks and the ranges.)
  useProblemDeps();
  const setField = (k: 'rollAngle' | 'rackCheck' | 'keepClose' | 'rollLoadFactor', q: Quantity, text: string) =>
    update((o) => ({ ...o, [k]: parseField(text, q, o[k]) }));

  return (
    <div className="inspector optimize-panel">
      <table className="opt-table">
        <tbody>
          <tr title="Body roll for the outside-wheel inclination, contact-area and grip goals">
            <td>Roll angle</td>
            <td className="nowrap"><ValueInput field={setup.rollAngle} unit="°" width={52} onCommit={(t) => setField('rollAngle', 'angle', t)} /> °</td>
          </tr>
          <tr title="Outside-wheel tire load in roll, as a multiple of the static corner load (contact-area and grip goals)">
            <td>Outside-wheel load in roll</td>
            <td className="nowrap"><ValueInput field={setup.rollLoadFactor} unit="×" width={52} onCommit={(t) => setField('rollLoadFactor', 'ratio', t)} /> × static</td>
          </tr>
          <tr title="Bump steer is also checked with the rack moved this far each way (0 = straight ahead only)">
            <td>Bump steer also at rack ±</td>
            <td className="nowrap"><ValueInput field={setup.rackCheck} unit="mm" width={52} onCommit={(t) => setField('rackCheck', 'length', t)} /> mm</td>
          </tr>
          <tr title="Keeps the result near the current design when the goals alone don't pin it down. 0 = off.">
            <td>Prefer small changes</td>
            <td><ValueInput field={setup.keepClose} unit="" width={52} onCommit={(t) => setField('keepClose', 'ratio', t)} /></td>
          </tr>
          <tr>
            <td>Search</td>
            <td><SearchSelect value={setup.starts} onChange={(n) => update((o) => ({ ...o, starts: n }))} /></td>
          </tr>
        </tbody>
      </table>
      <FreeLine count={Object.keys(freeCornerRanges(useApp.getState()).ranges).length + Object.keys(setup.lengthRanges ?? {}).length} what="Free coordinates, setup values and length ranges" workspace="corner" />
    </div>
  );
}

/** Round 7 (I3): what the corner optimizer may move — in One corner → Locks, under the locks (it isn't locked). */
export function CornerFreeValues() {
  const setup = useSetup();
  const update = useApp((s) => s.updateOptimizer);
  const geom = useApp((s) => s.geom);
  const tirePr = useApp((s) => s.tire.pressure.value);
  const gas = useApp((s) => s.tireModel === 'gas');
  const locks = useApp((s) => s.locks);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const disp = useDisplay();
  // Round 18, S1: every coordinate of the design (free unless locked) and a custom linkage's joint points.
  const rows = [...pointRows(root, geom, locks, setup.ranges, varKey), ...customRows(root, geom, locks, setup.ranges)];
  // R5a: the design's key dimensions set to Find (shared with the Whole car optimizer).
  const vRanges = useApp((s) => s.vehicleOptimizer.ranges);
  const dimsFound = dimsOf(useApp.getState(), root).filter((d) => !CAR_DIMS.includes(d) && vRanges[dimRangeKey(root, d)]).length;
  // Setup values (static camber / toe, tire pressure): free only when you free them.
  const scalarNow = (k: string) => (k === 'staticCamber' ? geom.scalars.staticCamber.value : k === 'staticToe' ? geom.scalars.staticToe.value : tirePr);
  const scalarsOn = Object.keys(setup.ranges).filter((k) => k.startsWith('scalar.') && SCALAR_LABEL[k.slice(7)]).length;
  const free = rows.filter((r) => !r.locked).length;

  return (
    <FreeValues n={free + scalarsOn + Object.keys(setup.lengthRanges ?? {}).length + dimsFound}
      hint={<>What the <b>{root}</b> design&apos;s optimizer (Optimize tab → Corner) may move: every coordinate that isn&apos;t locked, and the setup values you free.</>}>
      <FreeCoordinates rows={rows} update={(fn) => update((o) => ({ ...o, ranges: fn(o.ranges) }))} />
      <Section title="Setup values">
        <Hint>Not moved unless you free them.</Hint>
        <table className="opt-table">
          <thead><tr><th>Value</th><th /><th>Min</th><th>Max</th></tr></thead>
          <tbody>
            {Object.entries(SCALAR_LABEL).filter(([k]) => k !== 'tirePressure' || gas).map(([k, m]) => {
              const key = `scalar.${k}`, r = setup.ranges[key];
              const isLocked = !!locks[k === 'tirePressure' ? lockKeys.field(root, 'tire', 'pressure') : lockKeys.field(root, 'scalar', k)];
              const q: Quantity = k === 'tirePressure' ? 'pressure' : 'angle';
              const unit = k === 'tirePressure' ? 'kPa' : '°';
              const setSide = (which: 'lo' | 'hi', text: string) => update((o) => ({ ...o, ranges: { ...o.ranges, [key]: { ...o.ranges[key]!, [which]: parseField(text, q, o.ranges[key]![which]) } } }));
              return (
                <tr key={k} title={m.hint} className={r ? '' : 'off'}>
                  <td>{m.label} <span className="muted mono">{disp.text(fmt(scalarNow(k), 2), unit).text}</span></td>
                  <td><button className={`chip axis-chip${r ? ' on' : ''}${isLocked ? ' locked' : ''}`} disabled={isLocked && !r}
                    title={isLocked ? 'Locked — the optimizer keeps it' : r ? 'Free: click to keep it' : 'Kept: click to let the optimizer move it'} onClick={() => update((o) => {
                    const n = { ...o.ranges };
                    if (n[key]) delete n[key];
                    else { const now = scalarNow(k); n[key] = { lo: numField(now - m.range), hi: numField(now + m.range) }; }
                    return { ...o, ranges: n };
                  })}>{isLocked ? 'kept🔒' : r ? 'free' : 'kept'}</button></td>
                  {r ? <>
                    <td><ValueInput field={r.lo} unit={unit} width={56} onCommit={(t) => setSide('lo', t)} /></td>
                    <td><ValueInput field={r.hi} unit={unit} width={56} onCommit={(t) => setSide('hi', t)} /></td>
                  </> : <td colSpan={2} />}
                </tr>
              );
            })}
          </tbody>
        </table>
      </Section>
      <LengthRanges setup={setup} update={update} />
      <KeyDimensions roots={[root]} geometryOnly />
    </FreeValues>
  );
}

/** The Optimize tab's Corner, top: run the corner optimizer (its settings follow it in the menu). */
export function CornerOptimizeRun() {
  const setup = useSetup();
  const rows = useApp((s) => s.vehicleOptimizer.goals);
  const geom = useApp((s) => s.geom);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const links = useApp((s) => s.links);
  const optUndo = useApp((s) => s.optUndo);
  const applyOptimized = useApp((s) => s.applyOptimized);
  const undoOptimized = useApp((s) => s.undoOptimized);
  const notify = useApp((s) => s.notify);
  const sharers = CORNER_IDS.filter((id) => rootOf(id, links) === root);
  const built = useCornerProblem();
  const settings = useApp((s) => s.settings);
  // R4c: the goal check (this design only).
  const check = useMemo(() => goalCheck({
    rows, designs: checkDesigns(useApp.getState(), root), car: false, bounds: built.problem.bounds,
    free: built.problem.variables.map((v) => ({ root, point: v.point, axis: v.axis })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [rows, built, root, settings, links]);
  return (
    <div className="inspector optimize-panel">
      <Section title="Run">
        <p className="small-text opt-summary">One corner on its own, by its geometry through the travel. Free: <b>{built.problem.variables.length || 'none'}</b></p>
        <RunArea
          which="corner" useRun={useCornerRun} problem={built.problem} blockers={built.blockers} meta={GOAL_META} current={geom}
          label={`Optimize the ${sharers.join(' + ')} corner design`}
          works={<RunWith tab="corner" root={root} />}
          notes={<>{skippedNote(built.skippedLocked, (k) => {
            if (k.startsWith('scalar.')) return SCALAR_LABEL[k.slice(7) as keyof typeof SCALAR_LABEL]?.label ?? k;
            const v = parseVarKey(k);
            return v ? `${POINT_LABELS[v.k]} ${AXES[v.axis]}` : k;
          }, built.problem.holds ?? [], built.skippedDims ?? [], (built.problem.ranges ?? []).filter((r) => 'dimension' in r.hold))}<GoalCheckNotes notes={check} /></>}
          outside={{ root, find: (r) => { const g = (r as unknown as { geometry?: DoubleWishboneGeometry }).geometry; return g ? outsideOfCorner(built.problem, g, sharers.some((id) => settings[id].steered)) : []; } }}
          preview={(r) => (r as unknown as { geometry?: DoubleWishboneGeometry }).geometry ?? null}
          onApply={(r) => {
            // Setup values into their fields.
            const st = useApp.getState();
            for (const v of r.variables) {
              if (v.point === 'staticCamber' || v.point === 'staticToe') st.setScalar(v.point, String(Number(v.after.toFixed(4))));
              else if (v.point === 'tirePressure') st.setTireField('pressure', String(Number(v.after.toFixed(2))));
            }
            // Hardpoints through the optimizer's apply (its Undo); a custom linkage's joint points into the linkage.
            const pts = r.variables.filter((v) => !customOfVariable(v.point) && !keyDimOf(v.point) && !(SCALAR_VARIABLES as readonly string[]).includes(v.point));
            const moves = pts.map((v) => ({ key: pointKeyOf(v.point as HardpointId), axis: v.axis, value: v.after }));
            // R5a: a key dimension moves its points' X together (their places in the result's geometry).
            const pv = built.problem.variables, x = pv.map((_, i) => r.variables[i]?.after ?? NaN);
            const dimIdx = pv.map((v, i) => (keyDimOf(v.point) ? i : -1)).filter((i) => i >= 0);
            if (dimIdx.length && x.every(Number.isFinite)) {
              const after = withVariables(built.problem.geometry, pv, x);
              for (const id of dimensionMoves(built.problem.geometry, dimIdx.map((i) => pv[i]!), dimIdx.map((i) => x[i]!)).keys()) {
                const pt = getPoint(after, id);
                if (pt && pointKeyOf(id)) moves.push({ key: pointKeyOf(id), axis: 0, value: pt.x });
              }
            }
            if (moves.length) applyOptimized(moves);
            const cust = r.variables.filter((v) => customOfVariable(v.point));
            const c0 = useApp.getState().geom.custom;
            if (cust.length && c0) {
              const joints = c0.joints.map((j) => {
                let out = j;
                for (const v of cust) {
                  const cv = customOfVariable(v.point)!;
                  if (cv.joint !== j.id) continue;
                  const p = cv.which === 'q' ? out.q : out.p;
                  if (!p) continue;
                  const np = { ...p, [AXES[v.axis].toLowerCase()]: v.after };
                  out = { ...out, [cv.which]: np };
                }
                return out;
              });
              useApp.getState().setCustom({ ...c0, joints });
            }
            notify(`Optimized design applied to ${sharers.join(', ')}. Undo is in the Optimize tab (Corner).`);
          }}
          undo={{ available: !!optUndo && optUndo.root === root, run: undoOptimized }}
        />
      </Section>
    </div>
  );
}

// ---------------------------------------------------------------- vehicle optimizer

function VehiclePresets() {
  const update = useApp((s) => s.updateVehicleOptimizer);
  // Round 18, S1: a preset sets goals only (every unlocked coordinate is free; it no longer replaces the free list).
  const preset = (on: ListKind[]) => update((o) => {
    // R3: only these goals on (rows for all four corners added where there are none).
    let goals = o.goals.map((r) => ({ ...r, on: on.includes(r.kind) }));
    for (const k of on) if (!goals.some((r) => r.kind === k)) goals = [...goals, newRow(k)];
    return { ...o, goals };
  });
  return (
    <div className="jm-row">
      <button className="chip on" onClick={() => preset(['grip', 'bumpSteer'])}
        title="Goals: total grip and bump steer. It moves every free coordinate of every design.">
        Grip + bump steer
      </button>
      <button className="chip on" onClick={() => preset(['lltd', 'bumpSteer'])}
        title="Goals: front share of lateral load transfer and bump steer. It moves every free coordinate of every design.">
        Load-transfer split + bump steer
      </button>
      <button className="chip" onClick={() => update(() => defaultVehicleOptimizerSetup())}>Reset</button>
    </div>
  );
}

/** "KPI (FL, FR) 20° max · Trail (RL) 0 mm min" — the limits a result is at, grouped by row and side. */
export function atBoundsText(list: ActiveBound[]): string {
  const groups = new Map<string, { a: ActiveBound; roots: string[] }>();
  for (const a of list) {
    const k = `${a.id ?? a.kind}.${a.side}`;
    const g = groups.get(k) ?? { a, roots: [] };
    if (a.root) g.roots.push(a.root);
    groups.set(k, g);
  }
  return [...groups.values()].map(({ a, roots }) => {
    const m = limitMeta(a.kind === 'rollCamber' ? 'inclination' : a.kind);
    return `${m.short}${roots.length ? ` (${roots.join(', ')})` : ''} ${fmt(a.bound, 2)}${m.unit ? ` ${m.unit}` : ''} ${a.side}${a.held ? ` (held at its start value, past the ${fmt(a.set!, 2)} limit)` : ''}`;
  }).join(' · ');
}

/** The rows that can't be met (limitList.ts), by id, with why. */
export const useBlocks = (): ReadonlyMap<string, string> => {
  const goals = useApp((s) => s.vehicleOptimizer.goals), limits = useApp((s) => s.vehicleOptimizer.limits), links = useApp((s) => s.links);
  return useMemo(() => rowBlocks(goals, limits, (id) => rootOf(id, links)), [goals, limits, links]);
};
/** What a list writes under its rows: why one can't be met (it's left out of a run), else what turned a limit on. */
const rowNotes = (blocks: ReadonlyMap<string, string>, limits: readonly LimitRow[] = []): Map<string, { text: ReactNode; blocked?: boolean }> => new Map<string, { text: ReactNode; blocked?: boolean }>([
  ...limits.filter((l) => l.on && l.by).map((l) => [l.id, { text: `Turned on by ${l.by}` }] as const),
  ...[...blocks].map(([id, why]) => [id, { text: `${why} Left out of a run.`, blocked: true }] as const),
]);

/**
 * F28 (round 5), round 39 (limitList.ts): the limits, a table as the goals'. Inside them the optimizer is free; past one
 * costs heavily. Each row: on / off, the characteristic, its corners, min, max, the value now.
 */
function LimitList({ kinds, show, addCorners, now }: { kinds: readonly ListKind[]; show?: (r: LimitRow) => boolean; addCorners?: CornerId[]; now: ((r: ListRow) => NowCell[]) | null }) {
  const limits = useApp((s) => s.vehicleOptimizer.limits);
  const ask = useApp((s) => s.vehicleOptimizer.askLimits);
  const update = useApp((s) => s.updateVehicleOptimizer);
  const blocks = useBlocks();
  const picking = usePicking('limits');
  const disp = useDisplay();
  const setEnd = (r: LimitRow, which: 'min' | 'max', text: string, patch: (p: Partial<LimitRow>) => void) => {
    // (The user's own from now on: no longer the goal's or the setting's.)
    const end = text.trim() === '' ? undefined : parseField(text, 'ratio', r[which] ?? BLANK);
    patch({ [which]: end, by: undefined, goal: undefined, ...(which === 'max' ? { toCg: undefined } : {}) });
  };
  const cg = useApp((s) => s.vehicle.cgY.value);
  return (
    <>
      <label className="check-row" title="When the Tests optimizer reaches a limit (or an adjustment's range end), ask whether to let it go further. Off: it stays within them.">
        <input type="checkbox" checked={ask} onChange={(e) => update((v) => ({ ...v, askLimits: e.target.checked }))} /> Ask before going past a limit
      </label>
      <RowTable<LimitRow>
        what={['limit', 'limits']} rows={limits} {...(show ? { show } : {})} kinds={kinds} onChange={(rows) => update((v) => ({ ...v, limits: rows }))} notes={rowNotes(blocks, limits)}
        empty={<>No limits listed: add one below.</>}
        {...picking} nameOf={(k) => limitMeta(k).short} make={(k, on) => newLimit(k, addCorners, on)}
        titleOf={(r) => { const m = limitMeta(r.kind); return `${m.short}${m.unit ? ` (${m.unit})` : ''}. ${m.hint}`; }}
        columns={<><th title="Blank: no minimum">Min</th><th title="Blank: no maximum">Max</th><th>Now</th></>}
        cells={(r, patch) => {
          const m = limitMeta(r.kind);
          const [lo, hi] = endsOf(r, cg);
          const cells = (now?.(r) ?? []).filter((c) => c.text || (c.v !== null && Number.isFinite(c.v)));
          return (
            <>
              <td>{MAX_ONLY.includes(r.kind) ? <span className="muted" title="Only a largest value: less is always fine">—</span> : <ValueInput field={r.min ?? BLANK} unit={m.unit} width={50} onCommit={(t) => setEnd(r, 'min', t, patch)} />}</td>
              <td>{r.toCg
                ? <button className="chip" title={`Round 47: its largest is the car's CG height (now ${disp.text(String(cg), 'mm').text} ${disp.conv('mm').unit}), kept up with it. Click to type a number instead.`}
                  onClick={() => patch({ toCg: undefined, max: { text: String(cg), value: cg }, by: undefined })}>CG</button>
                : <ValueInput field={r.max ?? BLANK} unit={m.unit} width={50} onCommit={(t) => setEnd(r, 'max', t, patch)} />}</td>
              <td className="mono muted goal-now">
                {now ? cells.map((c, i) => {
                  const out = r.on && !c.text && (c.v! < lo - 1e-9 || c.v! > hi + 1e-9);
                  return <span key={c.label ?? i} className={out ? 'warn-text' : undefined} title={out ? 'Past the limit now: a run holds it to no worse than this' : undefined}>{i ? ' · ' : ''}{c.label ? `${c.label} ` : ''}{c.text ?? disp.text(goalNumber(m.unit, c.v), m.unit).text}</span>;
                }) : '…'} <span className="unit nowrap">{disp.conv(m.unit).unit}</span>
              </td>
            </>
          );
        }}
      />
    </>
  );
}

/** Optimize → Whole car / Tests → Limits: every limit of the project. */
export function Limits() {
  const limits = useApp((s) => s.vehicleOptimizer.limits);
  const built = useCarProblem();
  const car = useCarNow(built, limits, limits.some((l) => l.kind === 'drop' && l.on));
  const results = useTestRuns((s) => s.results);
  const longest = Math.max(0, ...Object.values(results).map((r) => r.result.time ?? 0));
  return (
    <div className="inspector optimize-panel">
      <Hint>
        A limit is a wall: inside it the optimizer is free, past it costs heavily, so it stops there. One the car is already past is
        held to no worse than it is. Every characteristic can have one, on all corners or some, a minimum, a maximum or both. None is
        on until you, or a setting you pick, turns it on. One list for the whole project.
      </Hint>
      <LimitList kinds={LIMIT_KINDS} now={car.now && ((r) => (r.kind === 'testTime' ? (longest ? [{ v: longest }] : []) : car.now!(r)))} />
    </div>
  );
}

/** Optimize → Corner → Limits: the ones on the active corner's design's own numbers. */
export function CornerLimits() {
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const links = useApp((s) => s.links);
  const sharers = CORNER_IDS.filter((id) => rootOf(id, links) === root);
  const built = useCornerProblem();
  const now = useCornerNow(built);
  return (
    <div className="inspector optimize-panel">
      <Hint>The limits on the {root} design's own numbers ({sharers.join(', ')}). It is one list with the Whole car's: there you see them all, the car's own included.</Hint>
      <LimitList kinds={LIMIT_KINDS.filter((k) => !!cornerLimitKind(k))} show={(r) => sharers.some((id) => rowCovers(r, id))} addCorners={sharers} now={now} />
    </div>
  );
}

const ADJ_LABEL: Record<VehScalar, string> = { staticCamber: 'Static camber', staticToe: 'Static toe', tirePressure: 'Tire pressure', rideHeight: 'Ride height', springRate: 'Spring rate', barRate: 'Anti-roll bar' };
const ADJ_UNIT: Record<VehScalar, string> = { staticCamber: '°', staticToe: '°', tirePressure: 'kPa', rideHeight: 'mm', springRate: 'N/mm', barRate: 'N/mm' };
/** R5c: a bar's unit (a torsion bar's rate is N·m/°). */
const barUnit = (axle: 'front' | 'rear') => (useApp.getState().shared[axle].antiRollBar === 'torsionBar' ? 'N·m/°' : 'N/mm');

/**
 * Round 5: the vehicle optimizer's other variables — what a mechanic adjusts without moving a pickup point: each
 * design's static camber, toe and tire pressure, each axle's static ride height. Free / fixed and their ranges.
 */
function Adjustments({ roots, all, ranges, update }: {
  roots: CornerId[]; all: Record<CornerId, CornerDesign>; ranges: Record<string, { lo: Field; hi: Field }>;
  update: (fn: (r: Record<string, { lo: Field; hi: Field }>) => Record<string, { lo: Field; hi: Field }>) => void;
}) {
  const rideHeight = useApp((s) => s.rideHeight);
  const shared = useApp((s) => s.shared);
  const rows: { key: string; label: string; name: VehScalar; now: string; unit?: string }[] = [];
  for (const root of roots) {
    const d = all[root];
    rows.push({ key: vehScalarKey(root, 'staticCamber'), label: `${root} static camber`, name: 'staticCamber', now: d.geom.scalars.staticCamber.text });
    rows.push({ key: vehScalarKey(root, 'staticToe'), label: `${root} static toe`, name: 'staticToe', now: d.geom.scalars.staticToe.text });
    if (d.tireModel === 'gas') rows.push({ key: vehScalarKey(root, 'tirePressure'), label: `${root} tire pressure`, name: 'tirePressure', now: d.tire.pressure.text });
    // R5c: the spring (a rigid design has none).
    if (d.geom.kind !== 'rigid') rows.push({ key: vehScalarKey(root, 'springRate'), label: `${root} spring rate`, name: 'springRate', now: d.spring.springRate.text });
  }
  for (const [root, axle] of [['FL', 'front'], ['RL', 'rear']] as const) {
    rows.push({ key: vehScalarKey(root, 'rideHeight'), label: `Ride height, ${axle}`, name: 'rideHeight', now: rideHeight.on ? rideHeight[axle].text : 'design' });
  }
  // R5c: each axle's anti-roll bar, where it has one.
  for (const [root, axle] of [['FL', 'front'], ['RL', 'rear']] as const) {
    const a = shared[axle];
    if (a.antiRollBar === 'none') continue;
    rows.push({ key: vehScalarKey(root, 'barRate'), label: `Anti-roll bar, ${axle}`, name: 'barRate', now: a.antiRollBar === 'torsionBar' ? a.barRate.text : a.arbRate.text, unit: barUnit(axle) });
  }
  // (Open at first when one is free; unticking the last mustn't fold it.)
  const [startOpen] = useState(() => rows.some((x) => ranges[x.key]));
  const setBound = (key: string, which: 'lo' | 'hi', text: string) => update((r) => {
    const n = Number(text);
    return r[key] && Number.isFinite(n) ? { ...r, [key]: { ...r[key]!, [which]: { text, value: n } } } : r;
  });
  const free = (key: string, on: boolean) => update((r) => {
    if (!on) { const { [key]: _drop, ...rest } = r; void _drop; return rest; }
    const def = adjustmentRanges(useApp.getState())[key];
    return def ? { ...r, [key]: def } : r;
  });
  return (
    <Section title="Adjustments" open={startOpen}>
      <Hint>What a mechanic sets without moving a pickup point: static camber and toe (the wheel's alignment at the design position — moving points changes how they change with travel, not these), tire pressure (gas tire model), ride height (the spring preload), and the spring and anti-roll bar rates (judged here in the steady cases; the Tests optimizer also tunes them on the tests driven over time). Free ones move with the points; locked ones (Locks tab) can't be freed.</Hint>
      <div className="jm-row">
        <button className="chip" onClick={() => update((r) => ({ ...r, ...adjustmentRanges(useApp.getState()) }))} title="Free every adjustment that isn't locked, with its default range">Free all</button>
        <button className="chip" onClick={() => update((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !parseVehScalarKey(k))))} title="Fix every adjustment">Fix all</button>
      </div>
      <table className="opt-table">
        <thead><tr><th>Free</th><th>Adjustment</th><th>Now</th><th>Range</th></tr></thead>
        <tbody>
          {rows.map((x) => {
            const r = ranges[x.key];
            return (
              <tr key={x.key}>
                <td><input type="checkbox" checked={!!r} onChange={(e) => free(x.key, e.target.checked)} /></td>
                <td>{x.label}</td>
                <td className="num">{x.now} {x.now !== 'design' ? x.unit ?? ADJ_UNIT[x.name] : ''}</td>
                <td className="nowrap">{r ? (
                  <>
                    <input type="number" style={{ width: 64 }} defaultValue={r.lo.text} onBlur={(e) => setBound(x.key, 'lo', e.target.value)} />
                    {' – '}
                    <input type="number" style={{ width: 64 }} defaultValue={r.hi.text} onBlur={(e) => setBound(x.key, 'hi', e.target.value)} /> {x.unit ?? ADJ_UNIT[x.name]}
                  </>
                ) : <span className="muted">fixed</span>}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </Section>
  );
}

/**
 * The rows' *Now* values from the whole-car solve, debounced (one evaluation takes ~0.1–0.3 s): a car row's value (its
 * corners), a design row's at each design in scope (one sweep a design). `drop`: the real drop height is wanted too.
 */
function useCarNow(built: ReturnType<typeof buildVehicleProblem>, rows: readonly ListRow[], drop: boolean): { now: ((r: ListRow & { target?: Field }) => NowCell[]) | null; limit: LateralLimit | null } {
  const links = useApp((s) => s.links);
  const interacting = useApp((s) => s.interacting);
  const [now, setNow] = useState<((r: ListRow & { target?: Field }) => NowCell[]) | null>(null);
  // R4: the drop row's Now is the real drop height (in a worker, 0.5–3 s), not the calibrated energy estimate.
  const dropNow = useWorkerValue(drop ? built : undefined, dropNowCache, runDropJob, 800);
  const [limit, setLimit] = useState<LateralLimit | null>(null);
  useEffect(() => {
    if (interacting) return;
    setNow(null);
    setLimit(null);
    const t = setTimeout(() => {
      const p = built.problem;
      const e = solvedNow(p);
      const sweeps = new Map<CornerId, ReturnType<typeof designSamples>>();
      const kinds = [...new Set(rows.flatMap((r) => cornerKindOf(r.kind) ?? []))];
      const sweep = (root: CornerId) => {
        if (!sweeps.has(root)) {
          const g = p.designs[root]?.geometry;
          sweeps.set(root, g ? designSamples(p, g, kinds.map((kind) => ({ kind, target: GOAL_META[kind].target, weight: 1 }))) : null);
        }
        return sweeps.get(root) ?? null;
      };
      setNow(() => (r: ListRow & { target?: Field }): NowCell[] => {
        if (usedByCar(r.kind) === 'car') return [{ v: e ? vehicleGoalValue(r.kind as Parameters<typeof vehicleGoalValue>[0], p, e, isScoped(r.kind) && r.corners?.length ? r.corners : undefined) : null }];
        const roots = [...new Set(rowCorners(r).map((id) => rootOf(id, links)))];
        return roots.map((root) => {
          const s = sweep(root);
          return { ...(roots.length > 1 ? { label: root } : {}), v: s ? goalValue(cornerKindOf(r.kind)!, s, r.target?.value) : null };
        });
      });
      setLimit(e?.limit ?? null);
    }, 500);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [built, interacting]);
  return { now: now && ((r) => (r.kind === 'drop' ? (r.on ? [dropNowCell(dropNow)] : []) : now(r))), limit };
}

/** Optimize → Whole car → Goals: the project's one goal list, with its presets. */
export function VehicleGoals() {
  const o = useApp((s) => s.vehicleOptimizer);
  const links = useApp((s) => s.links);
  const built = useCarProblem();
  const roots = designRoots({ links });
  const conflicts = useMemo(() => clashIds(o.goals, links), [o.goals, links]);
  const anti = useMemo(() => antiClash(o.goals, built.problem), [o.goals, built]);
  // Round 40: the tests' own goals: first in the list with the tests' optimizer; on fixed load cases, said to wait for one.
  const forTests = useOptimizeMenu((s) => s.tab === 'tests');
  const tests = useApp((s) => s.tests);
  const waiting = o.caseSource && (o.caseSource === 'all' || testsOfSource(tests, o.caseSource).length) ? undefined : o.goals.filter((g) => g.on && TEST_KINDS.includes(g.kind)).at(-1);
  const idle = waiting && new Map([[waiting.id, 'The test goals are used on the tests (Optimize → Tests), and here once the load cases are a test’s.']]);
  const span = ([a, b]: [number, number]) => (Math.abs(a - b) < 0.5 ? `${fmt(a, 0)} %` : `${fmt(a, 0)} to ${fmt(b, 0)} %`);
  const { now: nowRow, limit: limitNow } = useCarNow(built, o.goals, o.goals.some((r) => r.kind === 'drop' && r.on));

  return (
    <div className="inspector optimize-panel">
      <Hint>
        Every corner design together, judged by the whole-car solve. The Tests optimizer uses these settings too: it
        moves what is free here and stays within the limits (its goals are the tests' pass rules; the goals here are kept alongside).
        Designs: {roots.map((r) => `${r.root}${r.corners.length > 1 ? ` (${r.corners.join(', ')})` : ''}`).join(' · ')}.
        Locked values never move; locked arm dimensions are held.
      </Hint>
      <VehiclePresets />
        <Hint>
          One list for the whole project: the Corner optimizer shows the rows about its design. Goals about tires and corners take
          the corners ticked; a kind may be added again for other corners or another target. Kinematic goals (camber gain,
          roll center…) are kept for each design in scope.
        </Hint>
        {conflicts.size > 0 && (
          <p className="hint warn-text">⚠ Rows marked ⚠ ask one design for two different values: the optimizer settles between them. Change a target or the corners.</p>
        )}
        {anti && (
          <p className="hint warn-text">⚠ <i>Anti angle</i> and <i>Anti-dive</i> ask the front for different things: that anti angle gives {span(anti.angleAs)} anti-dive on this car,
            and the anti-dive goal asks for {span(anti.diveAsks)}. The optimizer settles between them. Change one, turn one off, or keep the anti angle for the rear corners only.</p>
        )}
        <GoalList rows={o.goals} now={nowRow} onChange={setGoals} kinds={LIST_KINDS} conflicts={conflicts} {...(forTests ? { lead: 'tests' } : idle ? { notes: idle } : {})}
          empty={<>No goals yet: add one below, or use a preset above.</>} />
        {goalOn(o.goals, 'lateralLimit') && limitNow && (
          <p className="hint">
            Now: the {limitNow.axle} axle runs out of grip first at {limitNow.g.toFixed(3)} g, with the {limitNow.axle === 'front' ? 'rear' : 'front'} at {(limitNow.other * 100).toFixed(0)}%
            {limitNow.axle === 'front' ? ' (the car pushes wide at the limit).' : ' (the rear slides at the limit).'} The closer the other axle is to 100%, the more of the car's grip is used.
          </p>
        )}
    </div>
  );
}

/** Optimize → Whole car → Load cases: the states the car is judged in. */
export function VehicleCases() {
  const o = useApp((s) => s.vehicleOptimizer);
  const update = useApp((s) => s.updateVehicleOptimizer);
  const tests = useApp((s) => s.tests);
  const built = useCarProblem();
  const setField = (k: 'lateralG' | 'brakingG' | 'accelG' | 'combinedLatG' | 'combinedBrakeG' | 'exitLatG' | 'exitAccelG', text: string) =>
    update((v) => ({ ...v, [k]: parseField(text, 'ratio', v[k] ?? { text: '0', value: 0 }) }));
  const zeroG = { text: '0', value: 0 };
  const weightCell = (k: FixedCaseKind, on: boolean) => (
    <td title="Weight of this case in the averaged goals (total grip, contact area, test reserve) and in Test passes">
      {on && <input type="number" min={0} step={0.5} style={{ width: 48 }} value={o.caseWeights?.[k] ?? 1}
        onChange={(e) => { const n = Number(e.target.value); if (Number.isFinite(n) && n >= 0) update((v) => ({ ...v, caseWeights: { ...v.caseWeights, [k]: n } })); }} />}
    </td>
  );
  const combinedOn = !!(o.combinedLatG?.value && o.combinedBrakeG?.value);
  const exitOn = !!(o.exitLatG?.value && o.exitAccelG?.value);

  return (
    <div className="inspector optimize-panel">
        <div className="jm-row">
          <span className="muted">Use</span>
          <select value={o.caseSource && (o.caseSource === 'all' || tests.some((t) => t.id === o.caseSource)) ? o.caseSource : ''}
            onChange={(e) => update((v) => ({ ...v, caseSource: e.target.value || undefined }))}
            title="Fixed cases below, every segment of one test, or all tests weighted by their priority (Tests workspace)">
            <option value="">Fixed cases (below)</option>
            {tests.length > 1 && <option value="all">All tests (by priority)</option>}
            {tests.map((t) => <option key={t.id} value={t.id}>Test: {t.name}</option>)}
          </select>
        </div>
        {built.problem.states && (
          <Hint>Every segment's speed samples of that test are load cases ({built.problem.states?.length ?? 0} states). Turn on <b>Test passes</b> to make every tire stay within its grip.</Hint>
        )}
        <table className="opt-table">
          <thead><tr><th /><th>g</th><th>Weight</th></tr></thead>
          <tbody>
            <tr><td>Cornering (left turn)</td><td className="nowrap"><ValueInput field={o.lateralG} unit="g" width={52} onCommit={(t) => setField('lateralG', t)} /> g</td>{weightCell('lateral', o.lateralG.value > 0)}</tr>
            <tr><td>Braking</td><td className="nowrap"><ValueInput field={o.brakingG} unit="g" width={52} onCommit={(t) => setField('brakingG', t)} /> g</td>{weightCell('braking', o.brakingG.value > 0)}</tr>
            <tr title="Needs powered corners"><td>Accelerating</td><td className="nowrap"><ValueInput field={o.accelG} unit="g" width={52} onCommit={(t) => setField('accelG', t)} /> g</td>{weightCell('accel', o.accelG.value > 0)}</tr>
            <tr title="Trail braking: cornering and braking at once (both on = the case is on). The outside front tire carries the most load.">
              <td>Braking in a turn</td>
              <td className="nowrap">
                <ValueInput field={o.combinedLatG ?? zeroG} unit="g" width={44} onCommit={(t) => setField('combinedLatG', t)} /> lat
                {' '}<ValueInput field={o.combinedBrakeG ?? zeroG} unit="g" width={44} onCommit={(t) => setField('combinedBrakeG', t)} /> brake
              </td>
              {weightCell('combined', combinedOn)}
            </tr>
            <tr title="Power-on exit: cornering and accelerating at once (both on = the case is on; needs powered corners). The inside driven tire carries the least load: where it spins, and the rear squats.">
              <td>Accelerating out of a turn</td>
              <td className="nowrap">
                <ValueInput field={o.exitLatG ?? zeroG} unit="g" width={44} onCommit={(t) => setField('exitLatG', t)} /> lat
                {' '}<ValueInput field={o.exitAccelG ?? zeroG} unit="g" width={44} onCommit={(t) => setField('exitAccelG', t)} /> accel
              </td>
              {weightCell('exit', exitOn)}
            </tr>
          </tbody>
        </table>
        <Hint>0 = off. Grip, contact area and test reserve are averaged over the cases that are on, by weight. The cornering limit goals find their own cases (while braking: at the braking g of Braking in a turn, else {LIMIT_BRAKING_G} g).</Hint>
    </div>
  );
}

/** Optimize → Whole car → Search: how hard it looks, and what may move. */
export function VehicleSearch() {
  const o = useApp((s) => s.vehicleOptimizer);
  const update = useApp((s) => s.updateVehicleOptimizer);
  useProblemDeps();
  return (
    <div className="inspector optimize-panel">
        <table className="opt-table">
          <tbody>
            <tr title="Keeps the result near the current design when the goals alone don't pin it down. 0 = off.">
              <td>Prefer small changes</td>
              <td><ValueInput field={o.keepClose} unit="" width={52} onCommit={(t) => update((v) => ({ ...v, keepClose: parseField(t, 'ratio', v.keepClose) }))} /></td>
            </tr>
            <tr>
              <td>Search</td>
              <td><SearchSelect value={o.starts} onChange={(n) => update((v) => ({ ...v, starts: n }))} /></td>
            </tr>
          </tbody>
        </table>
      <FreeLine count={Object.keys(freeVehicleRanges(useApp.getState()).ranges).length} what="Free coordinates and adjustments" workspace="vehicle" />
    </div>
  );
}


/** Round 7 (I3): what the vehicle (and Tests) optimizer may move — in Whole car → Locks, under the locks. */
export function VehicleFreeValues() {
  const o = useApp((s) => s.vehicleOptimizer);
  const update = useApp((s) => s.updateVehicleOptimizer);
  const links = useApp((s) => s.links);
  const locks = useApp((s) => s.locks);
  const deps = useProblemDeps();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const all = useMemo(() => mergedCorners(useApp.getState()), deps);
  const roots = designRoots({ links });
  const [pickRoot, setPickRoot] = useState<CornerId | null>(null);
  const picked = pickRoot && roots.some((r) => r.root === pickRoot) ? pickRoot : roots[0]!.root;
  // Round 18, S1: every coordinate of the picked design (free unless locked); the count over every design.
  const rows = pointRows(picked, all[picked].geom, locks, o.ranges, (k, a) => vehVarKey(picked, k, a));
  const freeAll = roots.reduce((n, r) => n + pointRows(r.root, all[r.root].geom, locks, o.ranges, (k, a) => vehVarKey(r.root, k, a)).filter((x) => !x.locked).length, 0);
  const others = Object.keys(o.ranges).filter((k) => !parseVehVarKey(k)).length;

  return (
    <FreeValues n={freeAll + others}
      hint={<>What the whole-car optimizer and the Tests optimizer (Optimize tab) may move: every coordinate that isn&apos;t locked, and the adjustments you free.</>}>
      <FreeCoordinates
        rows={rows} update={(fn) => update((v) => ({ ...v, ranges: fn(v.ranges) }))}
        header={roots.length > 1 && (
          <div className="jm-row">
            <span className="muted">Design</span>
            {roots.map((r) => (
              <button key={r.root} className={`chip${r.root === picked ? ' on' : ''}`} onClick={() => setPickRoot(r.root)} title={`Used by ${r.corners.join(', ')}`}>{r.root}</button>
            ))}
          </div>
        )}
      />
      <Adjustments roots={roots.map((r) => r.root)} all={all} ranges={o.ranges} update={(fn) => update((v) => ({ ...v, ranges: fn(v.ranges) }))} />
      <KeyDimensions roots={roots.map((r) => r.root)} />
    </FreeValues>
  );
}

/** The free list's frame in the Locks tab: its own heading and look, so it doesn't read as more locks. */
function FreeValues({ n, hint, children }: { n: number; hint: ReactNode; children: ReactNode }) {
  return (
    <div className="free-values" id={FREE_VALUES_ID}>
      <div className="free-head">↔ Free for the optimizer <span className="muted">({n})</span></div>
      <Hint>{hint}</Hint>
      {children}
    </div>
  );
}

/** The Optimize tab's line about the free values, with the way to them (the page's Locks tab). */
function FreeLine({ count, what, workspace }: { count: number; what: string; workspace: 'corner' | 'vehicle' }) {
  return (
    <p className="small-text opt-summary free-line">
      {what}: <b>{count || 'none'}</b> ·{' '}
      <button className="link-btn" onClick={() => goToFreeValues(workspace)} title="Where they are picked: under the locks in that page's Locks tab">
        edit in {workspace === 'corner' ? 'One corner' : 'Whole car'} → Locks
      </button>
    </p>
  );
}

/** The Optimize tab's Whole car, top: run the vehicle optimizer (its settings follow it in the menu). */
export function VehicleOptimizeRun() {
  const o = useApp((s) => s.vehicleOptimizer);
  const links = useApp((s) => s.links);
  const vehOptUndo = useApp((s) => s.vehOptUndo);
  const applyVehicleOptimized = useApp((s) => s.applyVehicleOptimized);
  const undoVehicleOptimized = useApp((s) => s.undoVehicleOptimized);
  const notify = useApp((s) => s.notify);
  const tests = useApp((s) => s.tests);
  const built = useCarProblem();
  const roots = designRoots({ links });
  // A result goes stale only when the geometry it started from changes.
  const geomNow = useApp((s) => s.geom);
  const cornersNow = useApp((s) => s.corners);
  const geometryKey = useMemo(() => ({}), [geomNow, cornersNow, links]);
  const settings = useApp((s) => s.settings);
  // R4c: the goal check (every design, the limits that are on, the rollover margin).
  const check = useMemo(() => goalCheck({
    rows: built.problem.states ? o.goals : o.goals.filter((g) => !TEST_KINDS.includes(g.kind)), designs: checkDesigns(useApp.getState()), car: true, bounds: built.problem.bounds,
    free: built.problem.variables.map((v) => ({ root: v.root, point: v.point, axis: v.axis })),
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [o.goals, built, settings, links]);
  const cases = o.caseSource === 'all' ? 'all enabled tests’ load cases' : o.caseSource && tests.some((t) => t.id === o.caseSource) ? `the load cases of “${tests.find((t) => t.id === o.caseSource)!.name}”` : 'the fixed load cases';
  return (
    <div className="inspector optimize-panel">
      {goalOn(o.goals, 'lltd') && !roots.some((r) => r.corners.includes('RL') && !r.corners.includes('FL')) && (
        <p className="hint warn-text">
          Front and rear share one design, so the optimizer can't make them differ, and the front share of load transfer
          (LLTD) depends on exactly that difference. Untick “Rear same dimensions as front” (One corner → Corner) to optimize them separately.
        </p>
      )}
      <Section title="Run">
        <p className="small-text opt-summary">
          Every corner design together, on <button className="link-btn" onClick={() => setOptimizeTopic('vehicle', 'cases')} title="Pick the load cases">{cases}</button>. Free: <b>{built.problem.variables.length || 'none'}</b>.
          Every step solves the whole car, so a run takes seconds to a minute.
        </p>
        <RunArea
          which="vehicle" useRun={useVehicleRun} problem={built.problem} blockers={built.blockers} meta={VEHICLE_GOAL_META} current={geometryKey}
          label={`Optimize the whole car on ${cases}`}
          works={<RunWith tab="vehicle" />}
          notes={<>{skippedNote(built.skippedLocked, (k) => {
            const dk = parseDimRangeKey(k);
            if (dk) return CAR_DIMS.includes(dk.dim) ? DIM_LABEL[dk.dim] : `${dk.root} ${DIM_LABEL[dk.dim]}`;
            const sv = parseVehScalarKey(k); if (sv) return `${sv.name === 'rideHeight' || sv.name === 'barRate' ? (sv.root === 'FL' ? 'front' : 'rear') : sv.root} ${ADJ_LABEL[sv.name].toLowerCase()}`;
            const v = parseVehVarKey(k)!; return `${v.root} ${POINT_LABELS[v.k]} ${AXES[v.axis]}`;
          }, built.problem.holds ?? [], built.skippedDims, built.problem.ranges ?? [])}<GoalCheckNotes notes={check} /></>}
          outside={{ find: (r) => outsideOfCar(built.problem, (r as unknown as VehicleReport).geometries) }}
          onApply={(r) => {
            applyVehicleOptimized(vehUpdatesOf(built.problem, r.variables as never, r.variables.map((v) => v.after)));
            notify('Optimized geometry applied to the corner designs. Undo is in the Optimize tab (Whole car).');
          }}
          undo={{ available: !!vehOptUndo, run: undoVehicleOptimized }}
        />
      </Section>
    </div>
  );
}

/** The Optimize tab's Whole car, bottom: which free values move the optimizer's miss the most. */
export function VehicleWhatMatters() {
  const geomNow = useApp((s) => s.geom);
  const cornersNow = useApp((s) => s.corners);
  const links = useApp((s) => s.links);
  const geometryKey = useMemo(() => ({}), [geomNow, cornersNow, links]);
  return (
    <Section title="What matters most" open={false}>
      <SensitivityReport build={() => buildVehicleProblem(useApp.getState())} current={geometryKey} what="the optimizer's miss" />
    </Section>
  );
}
