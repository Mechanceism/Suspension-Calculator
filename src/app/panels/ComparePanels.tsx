/**
 * The Results tab (R9; "Compare" until round 5): the results of the cars ticked — the current design and any others
 * (snapshots, the base vehicle, car profiles), as many as wanted, or one alone — side by side, a column each.
 * - Left: the cars (take, import, add, tick the ones compared, remove), what to compare, and running it.
 * - Right: *Vehicles* — each car's Corner results (the active corner, at the current travel / steer), their curves
 *   overlaid, and the design values that differ; *Tests* — every car on all their tests (the scores side by side,
 *   with a snapshot's saved last run), and each whole car's results.
 *   Any row can be pinned (☆): pinned rows are listed first, so the ones that matter needn't be searched for.
 * Round 10, L5e: the cars are ticked (they were one snapshot against the current design). The first ticked is the
 * one driven in the 3D views, drawn solid; the others are drawn see-through in their colors, each on its own run.
 */
import { Fragment, memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { create, type StoreApi, type UseBoundStore } from 'zustand';
import { useApp, pickDesign, type CornerSettings } from '../store';
import { useShallow } from 'zustand/react/shallow';
import { DesignOverride, withActiveCorner, type DesignOverrideValue } from '../designOverride';
import { useModel, type Model } from '../useModel';
import { useVehicle, type VehicleModel } from '../useVehicle';
import { cornerResultRows, vehicleResultRows, type ResultRow } from '../resultRows';
import {
  useSnapshots, takeSnapshot, importSnapshots, removeSnapshot, listCurrent, usePendingAdopt, setShown, compareWithBase, compareWithProfile, snapshotOrigin, comparedCars, useComparedCars, carsKey, renameSnapshot,
  CURRENT, CURRENT_COLOR, DEFAULT_CAR_ID, moveCar, moveCarTo, makeReference, setVisible, refOf, refFirst, useListedCars, shownCars, CURRENT_ALONE, type ComparedCar,
} from '../snapshots';
import { CAR_PROFILES } from '../carProfiles';
import { useCompareView, CORNER_COLORS, carDash, type CompareMode } from '../compareView';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { useCompare, runCompare, keptRun, designDifferences, compareTests, testSets, type CompareTest } from '../compare';
import { useRun, currentResult } from './TestsPanels';
import { Section, fmt } from './FieldRows';
import { CharacterPanel } from './CharacterPanel';
import { StrengthResults } from './StrengthResults';
import { Swatch, CarBadge, CarName } from './CarName';
import { Plots, type PlotLine } from './Plots';
import { CornerButtons, cornerFlags } from './CornerButtons';
import { useDisplay } from '../units';
import type { TestRun, PlaybackFrame } from '../../core/tests/run';
import { usePlayback, framePatch, frameAt, GHOST_COLOR, type PlaybackState } from './Playback';
import type { SavedResult } from '../savedResults';
import type { Severity } from '../../core/tests/checks';

export { useCompareView, type CompareMode } from '../compareView';
/** Vehicles: the cars at the Vehicle view's sliders (no playback pose). */
export function setCompareMode(mode: CompareMode) {
  useCompareView.setState({ mode });
  if (mode !== 'tests') { usePlayback.setState({ playing: false }); useApp.setState({ rideView: null, gripView: null, loadView: null, spinView: null }); }
  else { const row = pickedRow(); if (row) pickRow(row); }
}
/** The tests the cars ticked are compared on (every car on each). */
export const compareRows = (cars: ComparedCar[] = comparedCars()): CompareTest[] => compareTests(testSets(cars, useApp.getState().tests));
/** The row shown in the 3D views and played (Tests). */
export const pickedRow = (): CompareTest | null => {
  const rows = compareRows();
  return rows.find((r) => r.key === useCompareView.getState().picked) ?? rows[0] ?? null;
};
/**
 * A car's run of a row: from Run here (round 15, Q7: while the car is as it was run), or (the current design) the
 * Tests tab's up-to-date result of its own copy of the test (if the design hasn't changed since).
 */
export const runOf = (row: CompareTest, car: ComparedCar): TestRun | undefined =>
  keptRun(row, car) ?? (car.id === CURRENT && row.tests[CURRENT] ? currentResult(row.tests[CURRENT]!.id) ?? undefined : undefined);
/** Round 15, Q7: the runs a Run would drive — each row and car with no run of the car as it is. */
export const missingRuns = (cars: ComparedCar[]): { row: CompareTest; car: ComparedCar }[] =>
  compareRows(cars).flatMap((row) => cars.filter((car) => !runOf(row, car)).map((car) => ({ row, car })));
/** Round 15, Q3: the playhead to the reference car's start of a segment (paused), the others on their own clocks. */
export function seekToSegment(row: CompareTest, seg: number): boolean {
  pickRow(row);
  const p = usePlayback.getState();
  if (p.testId !== row.test.id) return false;
  const f = p.frames.find((x) => x.segment === seg);
  if (!f) return false;
  usePlayback.setState({ t: f.t, playing: false, follow: false });
  useApp.setState(framePatch(f));
  return true;
}
/** A car's frames of a row (none before it is run). */
export const carFrames = (row: CompareTest | null, car: ComparedCar): PlaybackFrame[] => (row ? runOf(row, car)?.ride?.frames ?? [] : []);
const sameAlongside = (a: PlaybackState['alongside'], b: PlaybackState['alongside']) => a === b || (!!a && !!b && a.frames === b.frames && a.end === b.end && a.ghosts.length === b.ghosts.length
  && a.ghosts.every((g, i) => g.frames === b.ghosts[i]!.frames && g.color === b.ghosts[i]!.color && g.label === b.ghosts[i]!.label));
/** Show a row in the 3D views: the reference car's run driven (the playback's frames), the others' played alongside. */
export function pickRow(row: CompareTest) {
  useCompareView.setState({ picked: row.key });
  const [main, ...rest] = refFirst(comparedCars());
  const frames = main ? carFrames(row, main) : [];
  // The others' runs play alongside, each on its own clock: a slower one is played on to its finish.
  const ghosts = rest.flatMap((c) => { const f = carFrames(row, c); return f.length ? [{ frames: f, color: c.color, label: c.tag }] : []; });
  const alongside = frames.length && ghosts.length ? { frames, ghosts, end: Math.max(...ghosts.map((g) => g.frames[g.frames.length - 1]!.t)) } : null;
  // Already loaded (the row picked again, or the panel drawn again as Play starts): the playback goes on where it is.
  const p = usePlayback.getState();
  if (p.testId === row.test.id && p.frames === frames && frames.length) {
    if (!sameAlongside(p.alongside, alongside)) usePlayback.setState({ alongside });
    return;
  }
  const s = useApp.getState();
  // The same test with another car driven (round 15: the reference changed): the playhead stays where it is.
  const t = p.testId === row.test.id && frames.length ? Math.min(p.t, frames[frames.length - 1]!.t) : 0;
  usePlayback.setState({ testId: row.test.id, frames, t, playing: false, alongside, error: null, computing: false, from: { geom: s.geom, corners: s.corners, test: row.test } });
  const f = frames.length ? frameAt(frames, t) : undefined;
  if (f) useApp.setState(framePatch(f));
}
function togglePin(key: string) {
  const pins = useCompareView.getState().pins;
  const next = pins.includes(key) ? pins.filter((k) => k !== key) : [...pins, key];
  useCompareView.setState({ pins: next });
  try { localStorage.setItem('susp.comparePins', JSON.stringify(next)); } catch { /* private mode */ }
}

const SEV_ICON: Record<Severity, string> = { pass: '✓', warn: '⚠', fail: '✗' };

/**
 * Round 15, Q5: a snapshot's name in the list — double-click to rename it (Enter or leaving keeps it, Esc undoes);
 * where its label differs (told apart by when it was taken), that instead. A click on the name doesn't tick or untick
 * the car (its double-click would do both); the rest of the entry does.
 */
function SnapName({ id, name, label }: { id: string; name: string; label: string | undefined }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(name);
  if (editing) {
    const done = (keep: boolean) => { if (keep) renameSnapshot(id, text); setEditing(false); };
    return <input className="value-input snap-rename" autoFocus value={text} aria-label="Snapshot name" onChange={(e) => setText(e.target.value)}
      onClick={(e) => e.preventDefault()} onBlur={() => done(true)} onKeyDown={(e) => { if (e.key === 'Enter') done(true); else if (e.key === 'Escape') done(false); }} />;
  }
  return <b className="snap-name" title="Double-click to rename" onClick={(e) => e.preventDefault()} onDoubleClick={(e) => { e.preventDefault(); setText(name); setEditing(true); }}>{label && label !== name ? label : name}</b>;
}

/**
 * Round 15, Q7: Run drives only the runs missing (a car ticked since, a test added, the current design changed); with
 * none missing, *Run all again*. (Every car runs every test any of them has: a track several have runs once per car.)
 */
function RunButtons({ cars }: { cars: ComparedCar[] }) {
  useCompare((s) => s.runs);
  useRun((s) => s.results);
  // (Drawn again as the design changes: the current design's runs go stale.)
  useApp(useShallow(pickDesign));
  const missing = missingRuns(cars);
  const total = compareRows(cars).length * cars.length;
  if (!cars.length) return <button className="wide-btn primary" disabled>▶ Run all tests</button>;
  const all = cars.length === 2 ? '▶ Run both on both sets of tests' : cars.length > 2 ? `▶ Run all ${cars.length} cars on all their tests` : '▶ Run all tests';
  if (!missing.length || missing.length === total) {
    return (
      <button className="wide-btn primary" onClick={() => void runCompare(cars, { all: true })}
        title={cars.length > 1 ? 'Run every car ticked on every enabled test any of them has (a track several have runs once per car)' : 'Run the car on every enabled test'}>
        {missing.length ? all : total ? '↻ Run all again' : all}
      </button>
    );
  }
  const who = [...new Set(missing.map((m) => m.car.tag))];
  return (
    <div className="jm-row">
      <button className="wide-btn primary" onClick={() => void runCompare(cars, { have: (row, car) => !!runOf(row, car) })}
        title={`Only what has no up-to-date run: ${missing.map((m) => `${m.car.tag} on ${m.row.name}`).join('; ')}. The others' runs are kept.`}>
        ▶ Run the {missing.length} missing ({who.join(', ')})
      </button>
      <button className="wide-btn" onClick={() => void runCompare(cars, { all: true })} title="Every car on every test again, the runs kept too">↻ All</button>
    </div>
  );
}

/**
 * Round 15: the cars, in their order — a car's place is its number (①②③) and its column. Each: ticked to compare
 * (tables and tests), 👁 shown in the 3D views (to tell which is which), ↑ ↓ or dragged to move it, ✕ to remove it.
 */
function CarList() {
  const listed = useListedCars();
  const [drag, setDrag] = useState<{ id: string; over: number | null } | null>(null);
  const drop = (to: number) => { if (drag) moveCarTo(drag.id, to > listed.findIndex((c) => c.id === drag.id) ? to - 1 : to); setDrag(null); };
  return (
    <ul className="snapshot-list" onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDrag((d) => (d ? { ...d, over: null } : d)); }}>
      {listed.map((c, i) => {
        const sn = c.snap;
        const origin = sn
          ? `${snapshotOrigin(sn)} · ${sn.design.tests.length} test${sn.design.tests.length === 1 ? '' : 's'} · ${Object.keys(sn.results).length} result${Object.keys(sn.results).length === 1 ? '' : 's'}`
          : 'the design being edited';
        const over = drag && drag.id !== c.id && drag.over !== null ? (drag.over === i ? ' drop-before' : drag.over === i + 1 && i === listed.length - 1 ? ' drop-after' : '') : '';
        return (
          <li key={c.id} className={`${c.ticked ? 'on' : ''}${drag?.id === c.id ? ' dragging' : ''}${over}`} draggable
            onDragStart={(e) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.id); setDrag({ id: c.id, over: null }); }}
            onDragOver={(e) => { if (!drag) return; e.preventDefault(); const r = e.currentTarget.getBoundingClientRect(); const at = e.clientY > r.top + r.height / 2 ? i + 1 : i; setDrag((d) => (d && d.over !== at ? { ...d, over: at } : d)); }}
            onDrop={(e) => { e.preventDefault(); drop(drag?.over ?? i); }} onDragEnd={() => setDrag(null)}>
            <label title={sn ? `${sn.fileName || sn.name} — double-click the name to rename it; tick to compare it` : 'The design being edited; tick to compare it'}>
              <input type="checkbox" checked={c.ticked} onChange={(e) => setShown(c.id, e.target.checked)} />
              <span><Swatch color={c.color} /><CarBadge car={c} />{sn ? <SnapName id={sn.id} name={sn.name} label={c.label} /> : <b>Current design</b>}{c.ref && listed.filter((x) => x.ticked).length > 1 && <span className="ref-badge" title="The reference: every difference is car − it; drawn solid in the 3D views">ref</span>}<br /><span className="muted small-text">{origin}</span></span>
            </label>
            <span className="car-tools">
              {/* Q11 / Q12: the eye alone, a click shows or hides the car (faded = hidden). */}
              <button className={`icon-btn vis-check${c.hidden ? ' off' : ''}`} disabled={!c.ticked} aria-pressed={!c.hidden} aria-label={`Show ${c.tag} in the 3D views`} onClick={() => setVisible(c.id, !!c.hidden)}
                title={c.ticked ? (c.hidden ? 'Hidden in the 3D views: click to show it' : 'Shown in the 3D views: click to hide it (it stays in the tables)') : 'Tick the car to compare it first'}>👁</button>
              <span className="car-order">
                <button className="icon-btn" disabled={i === 0} onClick={() => moveCar(c.id, -1)} title={`Move ${c.tag} up (it becomes ${i > 0 ? listed[i - 1]!.badge : ''})`}>↑</button>
                <button className="icon-btn" disabled={i === listed.length - 1} onClick={() => moveCar(c.id, 1)} title={`Move ${c.tag} down`}>↓</button>
              </span>
              <span className="drag-handle" title="Drag to move it up or down the list" aria-hidden>⠿</span>
              {sn && <button className="icon-btn" title={`Use “${sn.name}” as the current design: its model (and tests) brought in to edit — asks first (save, keep the current one as a snapshot)`} onClick={() => usePendingAdopt.setState({ id: sn.id })}>⤒</button>}
              <button className="icon-btn" title={sn ? `Remove “${sn.name}” from the list${sn.source === 'taken' || sn.source === 'imported' ? ' (its file stays)' : ''}` : 'Take the current design off the list (Current design, above, brings it back); it stays as it is'} onClick={() => removeSnapshot(c.id)}>✕</button>
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** Left: the cars and what to compare. */
export function CompareSidebar() {
  const list = useSnapshots((st) => st.list), currentListed = useSnapshots((st) => st.currentListed);
  const cars = useComparedCars();
  const mode = useCompareView((s) => s.mode);
  const input = useRef<HTMLInputElement>(null);
  const cmp = useCompare();
  const opened = useApp((s) => s.opened);
  return (
    <div className="compare-side">
      <Section title="Cars compared">
        <p className="hint">Add the cars to compare — the current design, a snapshot (model, tests and their last results, each its own file), the base vehicle (the car the project started from), the app's default car, or a car profile — as many as wanted, a column each, or one alone; tick the ones to compare. A car's place in the list is its number (drag it or ↑ ↓); the reference (“ref” in a Results heading; every difference is car − it) is drawn solid in the 3D views, the others see-through in their colors, 👁 hides one. The list lasts while the page is open.</p>
        <div className="jm-row">
          <button className="wide-btn" onClick={() => takeSnapshot()} title="Save the current design (model, tests and their up-to-date results) as a file and add it here">Take snapshot</button>
          <button className="wide-btn" onClick={() => input.current?.click()} title="Project files as snapshots — one or several at once (the current design stays as it is)">Import…</button>
        </div>
        <div className="jm-row">
          <button className="wide-btn" disabled={!opened} onClick={() => compareWithBase()}
            title={`The car this work started from${opened?.name ? ` (“${opened.name}”)` : ''}: the car the page started with or a new one (File → New), or a file's own saved base — saved in the project file, so saving, reloading and opening it again keep it. Opening a file that has none (saved before this) keeps the base you had, so an optimized car opened on a fresh page compares with the car you started with.`}>Base vehicle</button>
          <select className="wide-btn" value="" onChange={(e) => { if (e.target.value) compareWithProfile(e.target.value); }} title="A car profile (as File → New from car profile makes it), run on the current tests">
            <option value="" disabled>Car profile…</option>
            <option value={DEFAULT_CAR_ID}>Default car (the app's starting car)</option>
            {CAR_PROFILES.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </div>
        <div className="jm-row">
          <button className="wide-btn" disabled={currentListed} onClick={() => listCurrent()}
            title={currentListed ? 'The current design is in the list (✕ there takes it off)' : 'The design being edited, in the list beside the others (not there by default: compare snapshots alone)'}>Current design</button>
        </div>
        <input ref={input} type="file" accept=".json,application/json" multiple hidden onChange={(e) => { const fs = [...(e.target.files ?? [])]; if (fs.length) void importSnapshots(fs); e.target.value = ''; }} />
        <CarList />
        {!list.length && !currentListed && <p className="muted small-text">Nothing to compare yet (above: take a snapshot, import one, or add the base vehicle, a car profile or the current design).</p>}
      </Section>
      <Section title="Show">
        <div className="jm-row" role="tablist">
          <button className={`chip${mode === 'corners' ? ' on' : ''}`} onClick={() => setCompareMode('corners')} title="The cars' corners, as on the Corner page: the corner in 3D (each car in its color), the travel / steering / load sliders moving them all, their curves and results — one corner or all four">Corners</button>
          <button className={`chip${mode === 'vehicles' ? ' on' : ''}`} onClick={() => setCompareMode('vehicles')} title="The whole cars at the Vehicle view's sliders: their results and the design values that differ">Vehicles</button>
          <button className={`chip${mode === 'tests' ? ' on' : ''}`} onClick={() => setCompareMode('tests')} title="Every car on all their tests: the scores side by side, and the whole car's results">Tests</button>
          <button className={`chip${mode === 'character' ? ' on' : ''}`} onClick={() => setCompareMode('character')} title="The setup's character: each axle's characteristics against the ranges typical for each kind of driving (the current design, and the first other car ticked)">Character</button>
          <button className={`chip${mode === 'strength' ? ' on' : ''}`} onClick={() => setCompareMode('strength')} title="Round 23: the parts coloured by how near the tests brought them to breaking — the current design's from each test's last run, a snapshot's as saved with it (the Strength menu sets each part's strength and safety factor)">Strength</button>
        </div>
        {mode === 'corners' && <CornerPicker />}
        {mode === 'tests' && (
          <>
            {!cmp.running
              ? <RunButtons cars={cars} />
              : <div className="jm-row"><span className="muted">Running {cmp.done} of {cmp.total}…</span><button className="wide-btn" onClick={() => cmp.cancel?.()}>Stop</button></div>}
            {cmp.error && <p className="hint warn-text">{cmp.error}</p>}
          </>
        )}
        {mode === 'strength' && <p className="hint">The current design&apos;s parts from each test&apos;s last run on it as it is (the Tests tab, or Run all there); a snapshot&apos;s from the part loads saved with its results. The 3D view colours the reference car.</p>}
        {!cars.length && <p className="hint">{mode === 'corners' || mode === 'vehicles' || mode === 'strength' ? 'Nothing ticked: the current design is shown on its own; tick cars above to compare them.' : 'Nothing ticked: tick a car above to see its results.'}</p>}
        {cars.length === 1 && <p className="hint">{cars[0]!.snap ? `“${cars[0]!.tag}”` : 'The current design'} alone; tick others above to see them beside it.</p>}
      </Section>
    </div>
  );
}

/**
 * A car's design as the model hooks should see it: the same active corner as the app; comparing tests, posed by
 * its own run at the playhead. Each consumer works its models out itself under a DesignOverride — nothing is
 * handed back up (an earlier hand-over through the App's state, repeated at every slider / playback tick, piled
 * up into React's "maximum update depth" inside the play loop, which then stopped while still showing ❚❚).
 */
function useCarDesign(car: ComparedCar, corner?: CornerId): DesignOverrideValue | null {
  const snap = car.snap;
  const appCorner = useApp((s) => s.activeCorner);
  const activeCorner = corner ?? appCorner;
  const mode = useCompareView((s) => s.mode);
  const picked = useCompareView((s) => s.picked);
  const runs = useCompare((s) => s.runs);
  const t = usePlayback((s) => (mode === 'tests' ? s.t : 0));
  const base = useMemo(() => (snap ? withActiveCorner(snap.design, activeCorner) : null), [snap, activeCorner]);
  const frames = useMemo(() => (snap && mode === 'tests' ? carFrames(pickedRow(), car) : []), [snap, car, mode, picked, runs]); // eslint-disable-line react-hooks/exhaustive-deps
  const frame = frames.length ? frameAt(frames, t) : undefined;
  return useMemo(() => (base && frame ? { ...base, ...framePatch(frame) } : base), [base, frame]);
}

/** One car compared and its models (the corner's only where asked for). */
export interface CarModels { car: ComparedCar; corner: Model | null; vehicle: VehicleModel | null }
type EachProps = {
  cars: ComparedCar[]; on: boolean;
  /** Work out each car's Corner model too (the tables), not only its whole car (the 3D views); 'only': the corner alone (round 16, R2: Results → Corners). */
  withCorner?: boolean | 'only';
  /** Round 16, R2: every car at this corner (the current design's too), not at the app's active corner. */
  corner?: CornerId;
  /** While playing, follow the playback 5 times a second (the tables), not every frame. */
  slow?: boolean;
  /** The current design's models (worked out by the App). */
  current: { corner: Model | null; vehicle: VehicleModel | null };
  children: (models: CarModels[]) => ReactNode;
};
/**
 * Each car's models (none while `on` is off), worked out by the same hooks under its own design: one car a level,
 * each level's DesignOverride inside the last (so nothing is handed up).
 */
export function EachCar(p: EachProps) { return <CarStep {...p} i={0} got={[]} />; }

/**
 * Round 11 (M2): the cars' models handed to a store instead of to children, so what shows them (a 3D view) keeps its
 * place in the tree whatever the number of cars. Under EachCar's nesting the view moved a level with each car, so
 * every change of tab to or from Results rebuilt it (a new 3D context: the screen blank, then the fade).
 */
export type CarModelsStore = UseBoundStore<StoreApi<{ models: CarModels[] }>>;
export const carModelsStore = (): CarModelsStore => create<{ models: CarModels[] }>(() => ({ models: [] }));
export function useCarModelsStore(): CarModelsStore { return useState(carModelsStore)[0]; }
/** EachCar, its models into `store` (the same list while none changed, so nothing loops). */
export function EachCarTo({ store, ...p }: Omit<EachProps, 'children'> & { store: CarModelsStore }) {
  return <EachCar {...p}>{(ms) => <HandOver store={store} models={ms} />}</EachCar>;
}
function HandOver({ store, models }: { store: CarModelsStore; models: CarModels[] }) {
  // Before the paint: a tab shown with the last tab's cars would draw them for a frame.
  useLayoutEffect(() => { if (store.getState().models !== models) store.setState({ models }); }, [store, models]);
  return null;
}
/** The models EachCarTo handed over, to what shows them: its own place in the tree, beside EachCarTo. */
export function CarsFrom({ store, children }: { store: CarModelsStore; children: (models: CarModels[]) => ReactNode }) {
  const models = store((s) => s.models);
  return <>{children(models)}</>;
}
function CarStep(p: EachProps & { i: number; got: CarModels[] }) {
  if (!p.on || p.i >= p.cars.length) return <CarsDone got={p.on ? p.got : []}>{p.children}</CarsDone>;
  const car = p.cars[p.i]!;
  if (!car.snap && p.corner) return <CurrentAt corner={p.corner} withCorner={p.withCorner ?? false} current={p.current}>{(m) => <CarStep {...p} i={p.i + 1} got={[...p.got, { car, ...m }]} />}</CurrentAt>;
  if (!car.snap) return <CarStep {...p} i={p.i + 1} got={[...p.got, { car, ...p.current }]} />;
  return <CarDesign car={car} withCorner={p.withCorner ?? false} slow={!!p.slow} {...(p.corner ? { corner: p.corner } : {})}>{(m) => <CarStep {...p} i={p.i + 1} got={[...p.got, { car, ...m }]} />}</CarDesign>;
}
/** Round 16, R2: the current design at `corner` (its own models when that isn't the app's active corner). */
function CurrentAt({ corner, withCorner, current, children }: { corner: CornerId; withCorner: boolean | 'only'; current: EachProps['current']; children: ModelsOf }) {
  const active = useApp((s) => s.activeCorner);
  const value = useApp((s) => (s.activeCorner === corner ? null : withActiveCorner(s, corner)));
  if (corner === active || !value) return <>{children(current)}</>;
  return <DesignOverride.Provider value={value}>{withCorner === 'only' ? <CornerOnly>{children}</CornerOnly> : withCorner ? <CornerAndCar>{children}</CornerAndCar> : <CarOnly>{children}</CarOnly>}</DesignOverride.Provider>;
}
/** The cars' models handed on as the same list while none of them changed (so what they feed isn't drawn again). */
function CarsDone({ got, children }: { got: CarModels[]; children: (models: CarModels[]) => ReactNode }) {
  const kept = useRef(got);
  const was = kept.current;
  if (was.length !== got.length || got.some((m, i) => m.car !== was[i]!.car || m.corner !== was[i]!.corner || m.vehicle !== was[i]!.vehicle)) kept.current = got;
  return <>{children(kept.current)}</>;
}
type ModelsOf = (m: { corner: Model | null; vehicle: VehicleModel | null }) => ReactNode;
function CarDesign({ car, withCorner, slow, corner, children }: { car: ComparedCar; withCorner: boolean | 'only'; slow: boolean; corner?: CornerId; children: ModelsOf }) {
  const playing = usePlaying();
  const value = useThrottled(useCarDesign(car, corner), 200, slow && playing);
  return <DesignOverride.Provider value={value}>{withCorner === 'only' ? <CornerOnly>{children}</CornerOnly> : withCorner ? <CornerAndCar>{children}</CornerAndCar> : <CarOnly>{children}</CarOnly>}</DesignOverride.Provider>;
}
/** The corner alone (Results → Corners: no whole car worked out for it). */
function CornerOnly({ children }: { children: ModelsOf }) {
  const m = useModel();
  const corner = useMemo(() => m, [m.error, m.corner, m.sweep, m.current, m.steerSweep, m.damperLimits]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{children({ corner, vehicle: null })}</>;
}
function CarOnly({ children }: { children: ModelsOf }) {
  const vehicle = useVehicle(true);
  return <>{children({ corner: null, vehicle })}</>;
}
function CornerAndCar({ children }: { children: ModelsOf }) {
  const m = useModel();
  const vehicle = useVehicle(true);
  // useModel answers a new object each render: one per set of parts, so the tables redraw only when they change.
  const corner = useMemo(() => m, [m.error, m.corner, m.sweep, m.current, m.steerSweep, m.damperLimits]); // eslint-disable-line react-hooks/exhaustive-deps
  return <>{children({ corner, vehicle })}</>;
}

/**
 * A value that, while `on`, changes at most every `ms` (the last one shown after a pause). The tables follow the
 * playback a few times a second instead of every frame: in turns each frame costs more to work out, and the
 * panel recomputing the cars and redrawing all their rows each frame made the playback lag.
 */
function useThrottled<T>(v: T, ms: number, on: boolean): T {
  const [shown, setShown] = useState(v);
  const last = useRef(0);
  const latest = useRef(v);
  latest.current = v;
  const timer = useRef(0);
  useEffect(() => {
    if (!on || timer.current) return;
    // Outside React's commit (a timer), so a stream of ticks never chains updates.
    timer.current = window.setTimeout(() => { timer.current = 0; last.current = performance.now(); setShown(latest.current); }, Math.max(0, ms - (performance.now() - last.current)));
  }, [v, on, ms]);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  return on ? shown : v;
}
const usePlaying = () => {
  const pb = usePlayback((s) => s.playing);
  const app = useApp((s) => s.playingLateral || s.playingLongitudinal || s.playingSteer);
  return pb || app;
};

/** Right: the comparison (the cars' models worked out here; while playing, 5 times a second). */
export function CompareResults({ corner, vehicle }: { corner: Model; vehicle: VehicleModel | null }) {
  const mode = useCompareView((s) => s.mode);
  // Round 22, W3: Corners and Vehicles show the current design alone when nothing is ticked.
  const listed = useComparedCars();
  const cars = useMemo(() => shownCars(listed, mode), [listed, mode]);
  const playing = usePlaying();
  const cornerT = useThrottled(corner, 200, playing), vehicleT = useThrottled(vehicle, 200, playing);
  const current = useMemo(() => ({ corner: cornerT, vehicle: vehicleT }), [cornerT, vehicleT]);
  // F29 / N5: the setup's character of every car ticked, each in its color.
  if (mode === 'character') return <CharacterPanel cars={cars} />;
  if (mode === 'strength') return <StrengthResults cars={cars} />;
  if (!cars.length) return <section className="panel compare-panel"><h2>Results</h2><p className="muted small-text">Nothing ticked: add or tick a car (left) to see its results.</p></section>;
  // Round 16, R2: the corners worked out for Results → Corners only (Vehicles and Tests show whole cars).
  return <EachCar cars={cars} on withCorner={mode === 'corners' ? 'only' : false} slow current={current}>{(models) => <CompareBody models={models} />}</EachCar>;
}

/** A car's damper at `corner` (its settings for the corner's result rows). */
const damperAt = (car: ComparedCar, corner: CornerId) => withActiveCorner(car.snap ? car.snap.design : useApp.getState(), corner).damper;
export const cornerRowsOf = (m: CarModels, corner: CornerId): ResultRow[] => {
  if (!m.corner) return [];
  const d = damperAt(m.car, corner);
  return cornerResultRows(m.corner, { bump: d.bumpDamping.value, rebound: d.reboundDamping.value });
};

/**
 * Round 16, R2: which corner Results → Corners shows (the app's active corner, as the Corner page's), or all four.
 * Round 22, W3: beside the Corners button (left), in the Corner tab's buttons.
 */
function CornerPicker() {
  const active = useApp((s) => s.activeCorner);
  const all = useCompareView((s) => s.allCorners);
  // The flags (steers, powered, brakes) of the car drawn solid: the reference, or the current design alone.
  const listed = useComparedCars();
  const ref = refOf(shownCars(listed, 'corners'));
  const own = useApp((s) => s.settings);
  const settings = ref?.snap ? ref.snap.design.settings : own;
  return <CornerPickerView active={active} all={all} settings={settings} />;
}
export function CornerPickerView({ active, all, settings }: { active: CornerId; all: boolean; settings?: Record<CornerId, CornerSettings> }) {
  return (
    <CornerButtons active={active} all={all} label="Corner shown" titleOf={(id) => `The ${id} corner: the view, the sliders, the curves and the table (the Corner page's corner too)`}
      {...(settings ? { flagsOf: (id: CornerId) => cornerFlags(settings[id]) } : {})} />
  );
}

/**
 * Round 16, R2 / round 22, W3: every car at each corner — the active corner's models as already worked out, the
 * other three's worked out here (each car under its design at that corner) — handed to `children` by corner.
 */
function EachCorner({ cars, active, models, children }: { cars: ComparedCar[]; active: CornerId; models: CarModels[]; children: (by: Record<CornerId, CarModels[]>) => ReactNode }) {
  const none = useMemo(() => ({ corner: null, vehicle: null }), []);
  const rest = CORNER_IDS.filter((id) => id !== active);
  const step = (i: number, got: Partial<Record<CornerId, CarModels[]>>): ReactNode => (i >= rest.length
    ? children({ ...got, [active]: models } as Record<CornerId, CarModels[]>)
    : <EachCar cars={cars} on withCorner="only" corner={rest[i]!} slow current={none}>{(ms) => step(i + 1, { ...got, [rest[i]!]: ms })}</EachCar>);
  return <>{step(0, {})}</>;
}

const CORNER_WIDTHS = [5, 3.6, 2.3, 1.2];
/** Round 22, W3: All four — the four corners' tables, then the curves with a line for each corner (of each car). */
function AllCorners({ by, cars }: { by: Record<CornerId, CarModels[]>; cars: ComparedCar[] }) {
  return (
    <>
      {CORNER_IDS.map((id) => <MultiTable key={id} title={`Corner results (${id})`} rows={multiRows('corner', by[id].map((m) => cornerRowsOf(m, id)))} cars={cars} />)}
      <AllCornerPlots by={by} cars={cars} />
    </>
  );
}

/** Round 22, W3: the Corner tab's curves — the active corner's, or with All a line for each corner of the current design. */
export function CornerCurves({ model }: { model: Model }) {
  const all = useCompareView((s) => s.allCorners);
  const active = useApp((s) => s.activeCorner);
  return <CornerCurvesView model={model} all={all} active={active} />;
}
export function CornerCurvesView({ model, all, active }: { model: Model; all: boolean; active: CornerId }) {
  const cars = useMemo(() => [CURRENT_ALONE], []);
  const models = useMemo(() => [{ car: CURRENT_ALONE, corner: model, vehicle: null }], [model]);
  if (!all) return <Plots model={model} />;
  return <EachCorner cars={cars} active={active} models={models}>{(by) => <AllCornerPlots by={by} cars={cars} />}</EachCorner>;
}

/** All four's curves: a line for each corner (its color) of each car (its dashes), FL widest. */
function AllCornerPlots({ by, cars }: { by: Record<CornerId, CarModels[]>; cars: ComparedCar[] }) {
  const order = refFirst(cars);
  // Each corner a little narrower than the one before (FL widest), so corners with the same curve — a symmetric car's
  // left and right — show as stripes of their colors, not the last one drawn alone.
  const lines: PlotLine[] = CORNER_IDS.flatMap((id, c) => order.flatMap((car, k) => {
    const m = by[id].find((x) => x.car === car)?.corner;
    return m && !car.hidden ? [{ model: m, color: CORNER_COLORS[id], width: CORNER_WIDTHS[c]!, ...(carDash(k) ? { dash: carDash(k) } : {}) }] : [];
  }));
  const main = by[CORNER_IDS[0]].find((x) => x.car === order[0])?.corner ?? lines[0]?.model;
  const legend = (
    <span className="muted small-text corner-legend">
      {' — '}{CORNER_IDS.map((id) => <Fragment key={id}><span className="corner-key" style={{ background: CORNER_COLORS[id] }} />{id} </Fragment>)}
      {order.length > 1 && order.map((car, k) => (
        <Fragment key={car.id}> · <svg className="dash-sample" width="22" height="6" aria-hidden><line x1="0" x2="22" y1="3" y2="3" strokeDasharray={carDash(k) || undefined} /></svg> {car.tag}</Fragment>
      ))}
    </span>
  );
  return main ? <Plots model={main} lines={lines} legend={legend} /> : null;
}

/** One result row of every car (a value each, by the cars' order). */
interface Multi { key: string; group: string; label: string; unit: string; digits: number; hint?: string; vals: (ResultRow | undefined)[] }
export const multiRows = (prefix: string, lists: ResultRow[][]): Multi[] => {
  const out = new Map<string, Multi>();
  lists.forEach((rows, i) => {
    for (const r of rows) {
      const key = `${prefix}|${r.group}|${r.label}`;
      const p = out.get(key) ?? { key, group: r.group, label: r.label, unit: r.unit, digits: r.digits, ...(r.hint ? { hint: r.hint } : {}), vals: lists.map(() => undefined) };
      p.vals[i] = r;
      out.set(key, p);
    }
  });
  return [...out.values()];
};
const twoDiffer = (x: ResultRow | undefined, y: ResultRow | undefined, digits: number) => {
  const a = x?.value, b = y?.value;
  if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b)) return (x?.text ?? String(a)) !== (y?.text ?? String(b));
  return Math.abs(a - b) >= 0.5 * 10 ** -digits;
};
/** Any car's value differs from the first's. */
export const differs = (p: Multi) => p.vals.some((v, i) => i > 0 && twoDiffer(p.vals[0], v, p.digits));

const CompareBody = memo(function CompareBody({ models }: { models: CarModels[] }) {
  const mode = useCompareView((s) => s.mode);
  const damper = useApp((s) => s.damper);
  const current = useApp((s) => s.corners), geom = useApp((s) => s.geom), links = useApp((s) => s.links);
  const activeCorner = useApp((s) => s.activeCorner);
  const cars = useMemo(() => models.map((m) => m.car), [models]);
  const allCorners = useCompareView((s) => s.allCorners);
  const cornerRows = useMemo(() => multiRows('corner', models.map((m) => cornerRowsOf(m, activeCorner))), [models, activeCorner, damper]); // eslint-disable-line react-hooks/exhaustive-deps
  const vehicleRows = multiRows('vehicle', models.map((m) => vehicleResultRows(m.vehicle)));
  // The design values that differ from the first car's (recomputed when a design changes).
  const diffs = useMemo(() => designDiffRows(cars), [cars, current, geom, links]); // eslint-disable-line react-hooks/exhaustive-deps
  const main = models.find((m) => m.car.ref) ?? models[0]!;
  const ref = main.car;
  return (
    <section className="panel compare-panel">
      <h2>Results</h2>
      <p className="small-text muted compare-who">
        {models.length > 1 && <b>Reference: </b>}
        {refFirst(cars).map((c, i) => <Fragment key={c.id}>{i === 1 ? ' — compared: ' : i > 1 ? ' · ' : ''}<span title={c.snap ? snapshotOrigin(c.snap) : 'The design being edited'}><CarName car={c} name={c.snap ? `“${c.label}”` : 'Current design'} /></span></Fragment>)}
        {models.length === 1 && ' (nothing else ticked)'}
        {models.length > 1 && <><br />Every difference is car − reference ({ref.tag}); “ref” in a column's heading makes that car the reference; the list (left) sets the order and the numbers.</>}
      </p>
      {mode === 'corners' ? (
        <>
          {allCorners
            ? <EachCorner cars={cars} active={activeCorner} models={models}>{(by) => <AllCorners by={by} cars={cars} />}</EachCorner>
            : <>
                <MultiTable title={`Corner results (${activeCorner})`} rows={cornerRows} cars={cars} />
                {main.corner && <Plots model={main.corner} label={main.car.tag} others={models.filter((m) => m !== main).flatMap((m) => (m.corner ? [{ model: m.corner, color: m.car.color, label: m.car.tag }] : []))} />}
              </>}
        </>
      ) : mode === 'vehicles' ? (
        <>
          {cars.length > 1 && (
            <Section title={`Design values that differ (${diffs.length})`} open={diffs.length > 0 && diffs.length < 40}>
              {diffs.length ? <DiffTable diffs={diffs} cars={cars} /> : <p className="muted small-text">The models are the same.</p>}
            </Section>
          )}
          <MultiTable title="Vehicle results (the Vehicle view’s state)" rows={vehicleRows} cars={cars} />
        </>
      ) : (
        <>
          <TestScores cars={cars} />
          <MultiTable title="Vehicle results (the Vehicle view’s state)" rows={vehicleRows} cars={cars} />
        </>
      )}
    </section>
  );
});

/** The design values in which any car differs from the reference: each car's value (the reference's where it is the same), by the cars' order. */
export function designDiffRows(cars: ComparedCar[]): { path: string; vals: string[] }[] {
  if (cars.length < 2) return [];
  const designOf = (c: ComparedCar) => (c.snap ? c.snap.design : useApp.getState());
  const ref = refOf(cars)!;
  const first = designOf(ref);
  const per = cars.map((c) => (c === ref ? null : new Map(designDifferences(first, designOf(c)).map((d) => [d.path, d]))));
  const paths = [...new Set(per.flatMap((m) => (m ? [...m.keys()] : [])))];
  return paths.map((path) => {
    const a = per.map((m) => m?.get(path)).find((d) => d)!.a;
    return { path, vals: per.map((m) => (m ? m.get(path)?.b ?? a : a)) };
  });
}

/**
 * A car's column heading: its color mark, number and short name; the reference (of several) marked (round 12, N4),
 * the others with a button to make it the reference — it keeps its place (round 15: the order is the list's).
 */
const CarHead = ({ car, cars }: { car: ComparedCar; i?: number; cars: ComparedCar[] }) => {
  const n = cars.length, ref = car.ref && n > 1, R = refOf(cars)!;
  return (
    <th className={ref ? 'car-ref' : undefined} title={`${car.snap ? `“${car.snap.name}” (${snapshotOrigin(car.snap)})` : 'The design being edited'}${ref ? ' — the reference: every difference is car − it' : n > 1 ? ` — its differences are ${car.tag} − ${R.tag}` : ''}`}>
      <CarName car={car} />
      {ref && <span className="ref-badge">ref</span>}
      {n > 1 && (
        <span className="car-move">
          {!ref && <button onClick={() => makeReference(car.id)} title={`Make ${car.tag} the reference: every difference is then car − ${car.tag}; it keeps its place`}>ref</button>}
        </span>
      )}
    </th>
  );
};
/** Who each difference is against: the reference, in words. */
const vsRef = (cars: ComparedCar[]) => `vs ${refOf(cars)!.tag}`;
/** The reference's column, and (two cars) the other's. */
const refCols = (cars: ComparedCar[]) => { const ri = Math.max(0, cars.findIndex((c) => c.ref)); return { ri, oi: ri === 0 ? 1 : 0 }; };

/**
 * Rows of every car: pinned first, then by group; optionally only the ones that differ. Two cars: a Δ column (the
 * second − the first, the reference); more: each other car's difference from the reference under its value.
 */
export function MultiTable({ title, rows, cars }: { title: string; rows: Multi[]; cars: ComparedCar[] }) {
  const pins = useCompareView((s) => s.pins);
  const onlyDiff = useCompareView((s) => s.onlyDiff);
  const d = useDisplay();
  const single = cars.length < 2, two = cars.length === 2;
  const { ri, oi } = refCols(cars);
  const R = cars[ri];
  const pinned = rows.filter((p) => pins.includes(p.key));
  const rest = rows.filter((p) => !pins.includes(p.key) && (single || !onlyDiff || differs(p)));
  const groups = [...new Set(rest.map((p) => p.group))];
  const cell = (r: ResultRow | undefined, unit: string, digits: number) => (r?.text ?? (r?.value === undefined || !Number.isFinite(r.value) ? '—' : d.text(fmt(r.value, digits), unit).text));
  const delta = (p: Multi, x?: ResultRow, y?: ResultRow) => {
    const a = x?.value, b = y?.value;
    if (a === undefined || b === undefined || !Number.isFinite(a) || !Number.isFinite(b) || !twoDiffer(x, y, p.digits)) return '';
    const t = d.text(fmt(a - b, p.digits), p.unit).text;
    return a - b > 0 ? `+${t}` : t;
  };
  const Row = ({ p }: { p: Multi }) => (
    <tr className={!single && differs(p) ? 'differs' : ''} title={p.hint}>
      <td><button className={`pin${pins.includes(p.key) ? ' on' : ''}`} onClick={() => togglePin(p.key)} title={pins.includes(p.key) ? 'Unpin' : 'Pin: listed first'}>{pins.includes(p.key) ? '★' : '☆'}</button></td>
      <td>{p.label}</td>
      {cars.map((c, i) => {
        const dd = !two && i !== ri ? delta(p, p.vals[i], p.vals[ri]) : '';
        return <td key={c.id} className="num">{cell(p.vals[i], p.unit, p.digits)}{dd && <><br /><span className="delta small-text" title={`${c.tag} − ${R!.tag} (the reference)`}>{dd}</span></>}</td>;
      })}
      {two && <td className="num delta">{delta(p, p.vals[oi], p.vals[ri])}</td>}
      <td className="unit">{d.conv(p.unit).unit}</td>
    </tr>
  );
  const head = single
    ? <thead><tr><th /><th /><th>{cars[0] ? <CarName car={cars[0]} /> : 'Current'}</th><th /></tr></thead>
    : <thead><tr><th /><th />{cars.map((c, i) => <CarHead key={c.id} car={c} i={i} cars={cars} />)}{two && <th title={`${cars[oi]!.tag} − ${R!.tag} (the reference): negative = ${cars[oi]!.tag} is lower`}>Δ {cars[oi]!.tag} {vsRef(cars)}</th>}<th /></tr></thead>;
  return (
    <Section title={title} extra={single ? undefined : <label className="small-text muted" title="Hide the rows that are the same for every car"><input type="checkbox" checked={onlyDiff} onChange={() => useCompareView.setState({ onlyDiff: !onlyDiff })} /> only differences</label>}>
      {pinned.length > 0 && (
        <table className="compare-table pinned">
          <caption>Pinned</caption>
          {head}
          <tbody>{pinned.map((p) => <Row key={p.key} p={p} />)}</tbody>
        </table>
      )}
      {groups.map((g) => (
        <table key={g} className="compare-table">
          <caption>{g}</caption>
          {head}
          <tbody>{rest.filter((p) => p.group === g).map((p) => <Row key={p.key} p={p} />)}</tbody>
        </table>
      ))}
      {!pinned.length && !groups.length && <p className="muted small-text">{!single && onlyDiff ? 'Nothing differs.' : 'No results.'}</p>}
    </Section>
  );
}

function DiffTable({ diffs, cars }: { diffs: { path: string; vals: string[] }[]; cars: ComparedCar[] }) {
  const [filter, setFilter] = useState('');
  const shown = diffs.filter((x) => !filter || x.path.toLowerCase().includes(filter.toLowerCase()));
  return (
    <>
      {diffs.length > 8 && <input className="value-input" placeholder="Filter (e.g. FL, UCA, spring)" value={filter} onChange={(e) => setFilter(e.target.value)} />}
      <table className="compare-table diffs">
        <thead><tr><th />{cars.map((c, i) => <CarHead key={c.id} car={c} i={i} cars={cars} />)}</tr></thead>
        <tbody>{shown.slice(0, 300).map((x) => <tr key={x.path}><td className="small-text">{x.path}</td>{x.vals.map((v, i) => <td key={i} className={`num${i !== refCols(cars).ri && v !== x.vals[refCols(cars).ri] ? ' delta' : ''}`}>{v}</td>)}</tr>)}</tbody>
      </table>
      {shown.length > 300 && <p className="muted small-text">…and {shown.length - 300} more (filter to narrow).</p>}
    </>
  );
}

/**
 * The test scores: every car on each row's test, and a snapshot's saved last run. The current design's runs are
 * from here, or else its up-to-date results from the Tests tab.
 */
function TestScores({ cars }: { cars: ComparedCar[] }) {
  const cmp = useCompare();
  const pins = useCompareView((s) => s.pins);
  const [open, setOpen] = useState<string | null>(null);
  const picked = useCompareView((s) => s.picked);
  const tests = useApp((s) => s.tests);
  useRun((s) => s.results); // (re-render when the Tests tab's results change)
  // The playhead: the segment being driven (of the picked test).
  const playSeg = usePlayback((s) => (s.frames.length ? frameAt(s.frames, s.t)?.segment : undefined));
  const rows = useMemo(() => compareTests(testSets(cars, tests)), [cars, tests]);
  // (Again when the reference changes: it is the car driven.)
  const key = `${carsKey(cars)}|ref:${refOf(cars)?.id ?? ''}`;
  const n = cars.length, two = n === 2;
  const { ri, oi } = refCols(cars);
  const R = cars[ri];
  const runs = rows.map((row) => cars.map((c) => runOf(row, c)));
  const have = runs.some((rs) => rs.some((r) => r));
  const missing = runs.some((rs) => rs.some((r) => !r));
  // When the runs are in, show the first test (or the one picked) in the 3D views — again when other cars are ticked.
  useEffect(() => { if (have && !cmp.running) { const row = pickedRow(); if (row) pickRow(row); } }, [have, cmp.running, cmp.runs, key]); // eslint-disable-line react-hooks/exhaustive-deps
  // Two cars, the second another design: its own results saved with it (its last run) in a column of its own; else in its cells' tip.
  const lastRun = two && !!cars[oi]!.snap;
  const savedOf = (row: CompareTest, c: ComparedCar) => (c.snap && row.tests[c.id] ? c.snap.results[row.tests[c.id]!.id] : undefined);
  const order = rows.map((row, i) => ({ row, rs: runs[i]! })).sort((x, y) => Number(pins.includes(`test|${y.row.name}`)) - Number(pins.includes(`test|${x.row.name}`)));
  // A run that went off course / spun didn't finish: no time (round 4, F25).
  const dnf = (r: TestRun | SavedResult) => r.segments.some((s) => s.findings.some((f) => f.check === 'offCourse' || (f.check === 'rollover' && f.text.startsWith('Rolled over'))));
  const scoreText = (r: TestRun | SavedResult) => `${SEV_ICON[r.severity]}${dnf(r) ? ' did not finish' : typeof r.time === 'number' ? ` ${r.time.toFixed(2)} s` : ''}`;
  const score = (r: TestRun | SavedResult | undefined) => (r ? <span className={`sev-text-${r.severity}`}>{scoreText(r)}</span> : <span className="muted">—</span>);
  const timeOf = (r: TestRun | undefined) => (r && !dnf(r) ? r.time : undefined);
  const dt = (x?: number, y?: number) => {
    if (typeof x !== 'number' || typeof y !== 'number') return '';
    const d = Math.abs(x - y) < 0.005 ? 0 : x - y;
    return `${d > 0 ? '+' : ''}${d.toFixed(2)} s`;
  };
  const label = (id: string) => cars.find((c) => c.id === id)?.tag ?? id;
  const fromText = (row: CompareTest) => (row.from.length === n ? (two ? 'both' : 'all') : row.from.map(label).join(', '));
  const total = totalOf(rows, runs, n, dnf);
  const cols = 1 + n + (two ? 1 : 0) + (lastRun ? 1 : 0);
  return (
    <Section title="Test scores">
      {!n && <p className="muted small-text">Nothing ticked: tick a car (left) to see its scores.</p>}
      {n > 0 && !rows.length && <p className="muted small-text">{cmp.running ? 'Running…' : 'No enabled tests (Tests tab).'}</p>}
      {rows.length > 0 && missing && !cmp.running && <p className="hint">{n > 1 ? 'Run the cars on their tests (left) to compare their scores.' : 'Run the tests (left) for the scores.'}</p>}
      {rows.length > 0 && (
        <table className="compare-table">
          <thead><tr>
            <th /><th>Test</th>
            {n > 1 ? cars.map((c, i) => <CarHead key={c.id} car={c} i={i} cars={cars} />) : <th>Result</th>}
            {two && <th title={`${cars[oi]!.tag} − ${R!.tag} (the reference): negative = ${cars[oi]!.tag} is quicker`}>Δ time {vsRef(cars)}</th>}
            {lastRun && <th title={`${cars[oi]!.tag}'s own results, saved with it (its last run)`}>Last run</th>}
          </tr></thead>
          <tbody>
            {order.map(({ row, rs }) => {
              const first = rs[ri];
              const k = `test|${row.name}`;
              const rowDiffers = rs.some((r, i) => i !== ri && r && first && (r.severity !== first.severity || Math.abs((r.time ?? 0) - (first.time ?? 0)) > 0.005));
              const isOpen = open === row.key || (open === null && picked === row.key);
              const segsShown = isOpen && rs.some((r) => r);
              return (
                <Fragment key={row.key}>
                  <tr className={`test-row${rowDiffers ? ' differs' : ''}${picked === row.key ? ' picked' : ''}${segsShown ? ' open' : ''}`}>
                    <td><button className={`pin${pins.includes(k) ? ' on' : ''}`} onClick={() => togglePin(k)} title="Pin: listed first">{pins.includes(k) ? '★' : '☆'}</button></td>
                    <td><button className="link-btn" onClick={() => { setOpen(open === row.key ? null : row.key); pickRow(row); }}
                      title={`${n > 1 ? (row.from.length === n ? `A track ${two ? 'both' : 'all the'} designs have` : `${row.from.map(label).join(', ')}’s test`) + ' — ' : ''}click for its segments; it is shown and played in the 3D views${n > 1 ? ` (${R!.tag} driven, the others see-through, each on its own run)` : ''}`}><span className="test-caret" aria-hidden>{isOpen ? '▾' : '▸'}</span>{row.name}</button>
                      {n > 1 && <> <span className="muted small-text">{fromText(row)}</span></>}</td>
                    {cars.map((c, i) => {
                      const saved = lastRun ? undefined : savedOf(row, c);
                      const d = !two && i !== ri ? dt(timeOf(rs[i]), timeOf(first)) : '';
                      return (
                        <td key={c.id} className="num" title={saved ? `Its last run (saved with it): ${scoreText(saved)}` : undefined}>
                          {score(rs[i])}{d && <><br /><span className="delta small-text" title={`${c.tag} − ${R!.tag} (the reference): negative = quicker`}>{d}</span></>}
                        </td>
                      );
                    })}
                    {two && <td className="num delta">{dt(timeOf(rs[oi]), timeOf(first))}</td>}
                    {lastRun && <td className="num">{score(savedOf(row, cars[oi]!))}</td>}
                  </tr>
                  {segsShown && (
                    <tr key={`${row.key}-segs`} className="segs"><td /><td colSpan={cols}>
                      <table className="compare-table inner">
                        <thead><tr><th>Segment</th>{n > 1 ? cars.map((c) => <th key={c.id}><CarName car={c} /></th>) : <th>Result</th>}</tr></thead>
                        <tbody>
                          {row.test.segments.map((sg, i) => {
                            const ss = rs.map((r) => r?.segments[i]);
                            const cellOf = (s?: TestRun['segments'][number]) => (s ? <span className={`sev-text-${s.severity}`} title={s.findings.filter((f) => f.severity !== 'pass').map((f) => f.text).join('\n')}>{SEV_ICON[s.severity]}{typeof s.time === 'number' ? ` ${s.time.toFixed(2)} s` : ''} · {Math.round(s.maxUtilization * 100)} %</span> : '—');
                            const segDiffers = ss.some((s, j) => j !== ri && s && ss[ri] && s.severity !== ss[ri].severity);
                            // Round 15, Q3: a click puts the playhead at the reference car's start of the segment.
                            return (
                              <tr key={sg.id} className={`seg-row${segDiffers ? ' differs' : ''}${picked === row.key && playSeg === i ? ' playing' : ''}`}
                                onClick={() => seekToSegment(row, i)} title={rs[ri] ? `Click: go to where ${n > 1 ? `${R!.tag} starts` : 'it starts'} this segment in the 3D views${n > 1 ? ' (the others on their own runs: a quicker car is ahead)' : ''}` : `${R!.tag} has no run of this test to go to`}>
                                <td className="small-text">{sg.name}</td>{ss.map((s, j) => <td key={cars[j]!.id} className="num">{cellOf(s)}</td>)}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </td></tr>
                  )}
                </Fragment>
              );
            })}
            {total && (
              // Round 15, Q4: the tests' times summed (not pinned, no segments).
              <tr className="total-row">
                <td />
                <td title={total.of < rows.length ? `Only the tests every car has: ${total.names.join(', ')}` : `All ${total.of} tests: ${total.names.join(', ')}`}>
                  <b>Total</b> <span className="muted small-text">{total.of < rows.length ? `${total.of} of ${rows.length} tests (the ones every car has)` : `${total.of} tests`}</span>
                </td>
                {cars.map((c, i) => {
                  const t = total.cars[i]!;
                  const d = !two && i !== ri ? dt(t.sum, total.cars[ri]!.sum) : '';
                  return (
                    <td key={c.id} className="num" title={t.why.length ? `No total: ${t.why.join('; ')}` : undefined}>
                      {t.sum !== undefined ? <b>{t.sum.toFixed(2)} s</b> : <span className="muted">—</span>}
                      {d && <><br /><span className="delta small-text" title={`${c.tag} − ${R!.tag} (the reference): negative = quicker`}>{d}</span></>}
                    </td>
                  );
                })}
                {two && <td className="num delta" title={total.cars.some((t) => t.sum === undefined) ? 'A car has no total (hover its —)' : undefined}>{dt(total.cars[oi]!.sum, total.cars[ri]!.sum)}</td>}
                {lastRun && <td />}
              </tr>
            )}
          </tbody>
        </table>
      )}
    </Section>
  );
}

/**
 * Round 15, Q4: each car's time over the tests every car has (two or more of them; null otherwise): the sum, or none
 * with why (a test not run, not finished, or without a time).
 */
export function totalOf(rows: CompareTest[], runs: (TestRun | undefined)[][], n: number, dnf: (r: TestRun) => boolean): { of: number; names: string[]; cars: { sum: number | undefined; why: string[] }[] } | null {
  const shared = rows.map((row, i) => ({ row, rs: runs[i]! })).filter((x) => x.row.from.length === n);
  if (shared.length < 2 || !n) return null;
  const cars = Array.from({ length: n }, (_, i) => {
    const why: string[] = [];
    let sum = 0;
    for (const { row, rs } of shared) {
      const r = rs[i];
      if (!r) why.push(`${row.name}: not run`);
      else if (dnf(r)) why.push(`${row.name}: did not finish`);
      else if (typeof r.time !== 'number') why.push(`${row.name}: no time`);
      else sum += r.time;
    }
    return { sum: why.length ? undefined : sum, why };
  });
  return { of: shared.length, names: shared.map((x) => x.row.name), cars };
}
