import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from 'react';
import { showView, slotRef, useViewFade } from './viewport/viewFade';
import { useModel } from './useModel';
import { useApp, pickDesign } from './store';
import { modelSnapshot, testsSnapshot } from './project';
import { FileMenu, FileTitle, Notice } from './panels/FileMenu';
import { ViewMenu } from './panels/ViewMenu';
import { UnitsMenu } from './panels/UnitsMenu';
import { DeviceMenu } from './panels/DeviceMenu';
import { OptimizeMenu } from './panels/OptimizeMenu';
import { StrengthMenu, useCarsPartWorst } from './panels/StrengthMenu';
import { partPaint, useStrengthBy } from './strengthPaint';
import { TestsSidebar as TestsSidebarRaw, TestResults as TestResultsRaw, TestViewBar as TestViewBarRaw, useActiveTest } from './panels/TestsPanels';
import { CourseViewport, useTestView, setTestView } from './viewport/CourseView';
import { NodeView } from './nodes/NodeView';
import { useNodeView, setNodesOn } from './nodes/nodeViewStore';

// The Tests panels read the store themselves: memoized so the vehicle model changing (every playback
// frame) doesn't re-render them.
const TestsSidebar = memo(TestsSidebarRaw);
const TestResults = memo(TestResultsRaw);
const TestViewBar = memo(TestViewBarRaw);

/** Tests: the Static view (the car in place) or the Dynamic one (driving the course); one or the other. */
function TestsViewSwitch() {
  const mode = useTestView((s) => s.mode);
  return (
    <div className="view-mode-switch" role="tablist" aria-label="Test view">
      <button role="tab" aria-selected={mode === 'static'} className={`chip${mode === 'static' ? ' on' : ''}`} onClick={() => setTestView({ mode: 'static' })} title="The car in place, posed for the selected segment or the playback moment">Static</button>
      <button role="tab" aria-selected={mode === 'dynamic'} className={`chip${mode === 'dynamic' ? ' on' : ''}`} onClick={() => setTestView({ mode: 'dynamic' })} title="The course in 3D with the car driving it (Play)">Dynamic</button>
    </div>
  );
}

/**
 * Round 24, Y1: the view area shows the 3D view or the node view (in every tab); in Tests, with the 3D view, the
 * Static / Dynamic switch beside it.
 */
function ViewModeBar({ tests }: { tests: boolean }) {
  const on = useNodeView((s) => s.on);
  return (
    <div className="view-mode-bar">
      <div className="view-mode-switch" role="tablist" aria-label="View area">
        <button role="tab" aria-selected={!on} className={`chip${!on ? ' on' : ''}`} onClick={() => setNodesOn(false)} title="The 3D view">3D</button>
        <button role="tab" aria-selected={on} className={`chip${on ? ' on' : ''}`} onClick={() => setNodesOn(true)} title="The node view: every part as a node, wired as they connect (like Blender's node editor)">Nodes</button>
      </div>
      {tests && !on && <TestsViewSwitch />}
    </div>
  );
}

/**
 * A 3D view kept alive while another one is shown: built once, then only hidden (it neither draws nor
 * re-renders from its props while hidden). Rebuilding a view on every tab change left the screen blank
 * while its 3D context and shaders started up, which flashed and hid the camera's sweep.
 */
type SlotState = 'active' | 'leaving' | 'hidden';
const Keep = memo(function Keep({ viewKey, state, children }: { viewKey: string; state: SlotState; children: ReactNode }) {
  const ref = useMemo(() => slotRef(viewKey), [viewKey]);
  return <div ref={ref} className={`view-slot${state === 'active' ? '' : ` ${state}`}`} aria-hidden={state !== 'active'}>{children}</div>;
}, (a, b) => a.state === 'hidden' && b.state === 'hidden');

/** The other cars compared, for a 3D view: see-through over the first, each in its color. */
// (The reference first: drawn solid; round 15: a car hidden with its 👁 isn't drawn.)
const ghostsOf = (ms: CarModels[]) => ms.slice(1).filter((m) => !m.car.hidden).map((m) => ({ model: m.vehicle, color: m.car.color, id: m.car.id }));
/** Round 15, Q6: the cars drawn, for their number flags and the hover (two or more). */
const tagsOf = (ms: CarModels[]) => {
  const shown = ms.filter((m) => !m.car.hidden);
  return ms.length > 1 && shown.length ? shown.map((m) => ({ id: m.car.id, badge: m.car.badge, name: m.car.label, color: m.car.color, main: m === ms[0] })) : undefined;
};

type ViewKey = 'corner' | 'vehicle' | 'testsStatic' | 'testsDynamic';
const VIEW_KEYS: ViewKey[] = ['corner', 'vehicle', 'testsStatic', 'testsDynamic'];

/**
 * All the 3D views in one place: the active one shown, the others kept (built on first use, or soon after
 * start). A view shown fades in over the last one with its camera's sweep (viewFade.ts); the last one is drawn
 * underneath until then.
 */
function ViewStack({ corner, vehicle, active, cars = [], course }: {
  corner: ReturnType<typeof useModel>; vehicle: ReturnType<typeof useVehicle>; active: ViewKey;
  /**
   * Results (L5e): the cars ticked — the first drawn as the car (the current design, or another when that's
   * unticked), the others see-through over it in their colors (Vehicle and Tests views).
   */
  cars?: ComparedCar[];
  /** Results: the course to show (the picked test) and the other cars' runs on it, as see-through cars. */
  course?: { test: TestDesign | null; ghosts: { id: string; frames: PlaybackFrame[]; color: string; label: string; wheelbase?: number }[] };
}) {
  const activeTest = useActiveTest();
  const test = course ? course.test : activeTest;
  const [built, setBuilt] = useState<Record<ViewKey, boolean>>(() => ({ corner: false, vehicle: false, testsStatic: false, testsDynamic: false, [active]: true }));
  useEffect(() => { setBuilt((b) => (b[active] ? b : { ...b, [active]: true })); }, [active]);
  // Before the first frame is drawn: the view shown starts hidden over the last one (which stays drawn).
  useLayoutEffect(() => showView(active), [active]);
  const leaving = useViewFade((s) => s.leaving);
  const st = (k: ViewKey): SlotState => (k === active ? 'active' : leaving.includes(k) ? 'leaving' : 'hidden');
  // Drawn: shown, or fading out under the one shown (a ghost car stays in it until it's gone).
  const drawn = (k: ViewKey) => st(k) !== 'hidden';
  const current = useMemo(() => ({ corner: null, vehicle }), [vehicle]);
  // Round 11 (M2): each view's cars worked out beside it (EachCarTo) and handed over (CarsFrom), so the view keeps its
  // place — and its 3D context — when the number of cars changes (to and from Results).
  const sVehicle = useCarModelsStore(), sStatic = useCarModelsStore(), sDynamic = useCarModelsStore(), sCorner = useCarModelsStore();
  const cornerCurrent = useMemo(() => ({ corner, vehicle: null }), [corner]);
  const activeCorner = useApp((s) => s.activeCorner);
  // Joints are moved in the Corner and Vehicle tabs only: Results (and Tests) show the car (measuring still works).
  const inResults = useApp((s) => s.workspace === 'compare');
  // Round 22, W3: All (the Corner tab, Results → Corners) draws the four corners in a grid — Results' cars, the
  // Corner tab's current design.
  const allCorners = useCompareView((s) => s.allCorners), resultsCorners = useCompareView((s) => s.mode === 'corners');
  const inCorner = useApp((s) => s.workspace === 'corner');
  const gridOn = allCorners && (inCorner || (inResults && resultsCorners));
  const gridCars = inResults ? cars : ALONE;
  // Round 23, step 4: Results → Strength colours the car's parts by the tests' worst loads (undefined: not shown) —
  // the reference car's (the solid one; a snapshot's from the part loads saved with its results).
  const strengthOn = useCompareView((s) => s.mode === 'strength') && inResults;
  const refCar = useMemo(() => cars.slice(0, 1), [cars]);
  const [refParts] = useCarsPartWorst(refCar, strengthOn);
  const by = useStrengthBy((s) => s.by);
  const paint = useMemo(() => (strengthOn ? (refParts ? partPaint(refParts.worst, refParts.strength, by) : null) : undefined), [strengthOn, refParts, by]);
  const sGrid = [useCarModelsStore(), useCarModelsStore(), useCarModelsStore(), useCarModelsStore()];
  // Round 24, Y1: with the node view shown, no 3D view draws (it stays underneath, as it was).
  const nodesOn = useNodeView((s) => s.on);
  const live = (k: ViewKey) => active === k && !nodesOn;
  // Build the others a little after start, one at a time, so the first visit to each doesn't flash either.
  useEffect(() => {
    const timers = VIEW_KEYS.map((k, i) => window.setTimeout(() => setBuilt((b) => (b[k] ? b : { ...b, [k]: true })), 2500 + i * 700));
    return () => timers.forEach((t) => window.clearTimeout(t));
  }, []);
  return (
    <div className="viewport-stack">
      {built.corner && <Keep viewKey="corner" state={st('corner')}>
        {/* Round 16, R2: in Results, each car's corner (the reference solid, the others see-through in their colors). */}
        <EachCarTo store={sCorner} cars={cars} on={inResults && cars.length > 0 && drawn('corner')} withCorner="only" current={cornerCurrent} />
        {/* Round 22, W3: All four — every car at each corner, for the grid. */}
        {CORNER_IDS.map((id, i) => <EachCarTo key={id} store={sGrid[i]!} cars={gridCars} on={gridOn && gridCars.length > 0 && drawn('corner')} withCorner="only" corner={id} current={cornerCurrent} />)}
        <CarsFrom store={sCorner}>{(ms) => {
          const shown = inResults ? ms : [];
          const main = shown[0];
          return (
            <GridFrom stores={sGrid} on={gridOn}>{(grid) => (
              <Viewport model={main?.corner ?? corner} active={live('corner')} editable={!inResults}
                design={main?.car.snap ? withActiveCorner(main.car.snap.design, activeCorner) : null} mainHidden={!!main?.car.hidden}
                ghosts={shown.slice(1).filter((m) => !m.car.hidden && m.corner).map((m) => ({ model: m.corner!, color: m.car.color, id: m.car.id }))}
                {...(grid ? { grid } : {})} />
            )}</GridFrom>
          );
        }}</CarsFrom>
      </Keep>}
      {built.vehicle && <Keep viewKey="vehicle" state={st('vehicle')}>
        <EachCarTo store={sVehicle} cars={cars} on={cars.length > 0 && drawn('vehicle')} current={current} />
        <CarsFrom store={sVehicle}>{(ms) => <VehicleViewport model={ms[0]?.vehicle ?? vehicle} active={live('vehicle')} ghosts={ghostsOf(ms)} tags={tagsOf(ms)} mainHidden={!!ms[0]?.car.hidden} editable={!inResults} paint={paint} />}</CarsFrom>
      </Keep>}
      {built.testsStatic && <Keep viewKey="testsStatic" state={st('testsStatic')}>
        <EachCarTo store={sStatic} cars={cars} on={cars.length > 0 && drawn('testsStatic')} current={current} />
        <CarsFrom store={sStatic}>{(ms) => <VehicleViewport model={ms[0]?.vehicle ?? vehicle} memoryKey="testsStatic" active={live('testsStatic')} ghosts={ghostsOf(ms)} tags={tagsOf(ms)} mainHidden={!!ms[0]?.car.hidden} editable={false} />}</CarsFrom>
      </Keep>}
      {built.testsDynamic && <Keep viewKey="testsDynamic" state={st('testsDynamic')}>
        <EachCarTo store={sDynamic} cars={cars} on={cars.length > 0 && !!course && drawn('testsDynamic')} current={current} />
        <CarsFrom store={sDynamic}>{(ms) => (
          <CourseViewport model={ms[0]?.vehicle ?? vehicle} test={test} active={live('testsDynamic')} {...(ms[0] ? { mainLabel: ms[0].car.tag } : {})} tags={tagsOf(ms)} mainHidden={!!ms[0]?.car.hidden}
            ghosts={course?.ghosts.map((x) => ({ ...x, model: ms.find((m) => m.car.id === x.id)?.vehicle ?? null }))} />
        )}</CarsFrom>
      </Keep>}
      {nodesOn && <div className="node-slot"><NodeView /></div>}
      <ViewModeBar tests={active === 'testsStatic' || active === 'testsDynamic'} />
    </div>
  );
}

/** The Corner tab's one car (its grid: the current design at each corner). */
const ALONE = [CURRENT_ALONE];
/** The Corner tab's curves (round 22, W3: a line a corner with All). */
const CornerCurvesM = memo(CornerCurves);

/**
 * Round 22, W3: All four's grid from the four corners' models — each corner's first car drawn as the car (a
 * snapshot's design at that corner), the others see-through in their colors; none until every corner has its models.
 */
function GridFrom({ stores, on, children }: { stores: CarModelsStore[]; on: boolean; children: (grid: GridCorner[] | null) => ReactNode }) {
  const l0 = stores[0]!((s) => s.models), l1 = stores[1]!((s) => s.models), l2 = stores[2]!((s) => s.models), l3 = stores[3]!((s) => s.models);
  const grid = useMemo(() => {
    if (!on) return null;
    const out = [l0, l1, l2, l3].map((ms, i): GridCorner | null => {
      const id = CORNER_IDS[i]!, main = ms[0];
      if (!main?.corner) return null;
      return {
        id, model: main.corner, design: main.car.snap ? withActiveCorner(main.car.snap.design, id) : null, mainHidden: !!main.car.hidden,
        ghosts: ms.slice(1).filter((m) => !m.car.hidden && m.corner).map((m) => ({ model: m.corner!, color: m.car.color, id: m.car.id })),
      };
    });
    return out.every((c) => c) ? (out as GridCorner[]) : null;
  }, [on, l0, l1, l2, l3]);
  return <>{children(grid)}</>;
}
import { HelpOverlay } from './panels/HelpOverlay';
import { BusyIndicator } from './panels/BusyIndicator';
import { SetupWizard } from './panels/SetupWizard';
import { StartChoice } from './panels/StartChoice';
import { LimitAskDialog } from './panels/TestsPanels';
import { openStartChoice, startsWithChoice } from './startChoice';
import { initHistory, undo, redo, useHistory } from './history';
import { initHeldDimensions } from './heldDimensions';
import { save, useDirty } from './fileActions';
import { Viewport, type GridCorner } from './viewport/Viewport';
import { CORNER_IDS } from '../core/vehicle/vehicle';
import { LeftSidebar as LeftSidebarLive } from './panels/LeftSidebar';
import { MotionBar } from './panels/MotionBar';
import { Readout as ReadoutLive } from './panels/Readout';
import { useCalm } from './playLoop';
import { useVehicle } from './useVehicle';
import { VehicleViewport } from './viewport/VehicleView';
import { switchWorkspace } from './viewport/SafeHtml';
import { SettingsSearch } from './panels/SettingsSearch';
import { VehicleSidebar as VehicleSidebarLive, VehicleResults as VehicleResultsLive, VehicleMotionBar } from './panels/VehiclePanels';
import { withActiveCorner } from './designOverride';
import { CompareSidebar, CompareResults, CornerCurves, EachCarTo, CarsFrom, useCarModelsStore, useCompareView, pickedRow, carFrames, type CarModels, type CarModelsStore } from './panels/ComparePanels';
import { useComparedCars, refFirst, shownCars, CURRENT_ALONE, type ComparedCar } from './snapshots';
import { useCompare } from './compare';
import { PlaybackBar } from './panels/Playback';
import type { TestDesign } from './tests';
import type { PlaybackFrame } from '../core/tests/run';
import { installWorkspacePoses } from './workspacePose';

// Tests / Results keep their own pose of the car apart from the Corner / Vehicle views'.
installWorkspacePoses();

// The side panels redraw only when the model they're given changes: during a motion play App hands them a
// snapshot about four times a second (useCalm) while the 3D view and the motion bar get every step.
const LeftSidebar = memo(LeftSidebarLive);
const Readout = memo(ReadoutLive);
const VehicleSidebar = memo(VehicleSidebarLive);
const VehicleResults = memo(VehicleResultsLive);

export function App() {
  const liveModel = useModel();
  const workspace = useApp((s) => s.workspace);
  const setWorkspace = switchWorkspace;
  const liveVehicle = useVehicle(workspace !== 'corner');
  const playing = useApp((s) => s.playing || s.playingSteer || s.playingLateral || s.playingLongitudinal);
  const panelModel = useCalm(liveModel, playing);
  const panelVehicle = useCalm(liveVehicle, playing);
  const model = liveModel, vehicle = liveVehicle;
  // The whole car isn't worked out in the Corner workspace; its 3D views keep the last one meanwhile, so the
  // view fading out on entering Corner still shows the car (it went blank: the black flash).
  const lastVehicle = useRef(vehicle);
  if (vehicle) lastVehicle.current = vehicle;
  const vehicleShown = vehicle ?? lastVehicle.current;
  const testMode = useTestView((s) => s.mode);
  // Compare (R9): the cars in the Vehicle view (comparing vehicles), or on the picked test (comparing tests).
  const compareMode = useCompareView((s) => s.mode);
  const comparePicked = useCompareView((s) => s.picked);
  const compareRuns = useCompare((s) => s.runs);
  // Round 15: the reference first (driven, drawn solid), whatever its place in the list.
  const listCars = useComparedCars();
  // Round 22, W3: Results → Corners and Vehicles show the current design alone when nothing is ticked (in Results only:
  // round 23 — the other tabs' views had been handed that one car too).
  const inCompare = workspace === 'compare';
  const cars = useMemo(() => refFirst(inCompare ? shownCars(listCars, compareMode) : listCars), [listCars, compareMode, inCompare]);
  const compareTests = workspace === 'compare' && compareMode === 'tests';
  // Round 16, R2: Results → Corners shows the Corner view (every car's corner), with the Corner page's sliders.
  const compareCorners = workspace === 'compare' && compareMode === 'corners';
  const activeView: ViewKey = workspace === 'tests' || compareTests ? (testMode === 'static' ? 'testsStatic' : 'testsDynamic') : compareCorners ? 'corner' : workspace === 'compare' ? 'vehicle' : workspace;
  const course = useMemo(() => {
    if (!compareTests) return undefined;
    const row = pickedRow();
    // (The first car is driven by the playback; the others alongside, each by its own run.)
    const ghosts = cars.slice(1).filter((c) => !c.hidden).flatMap((c) => {
      const frames = carFrames(row, c);
      const wheelbase = c.snap?.design.vehicle.wheelbase.value;
      return frames.length ? [{ id: c.id, frames, color: c.color, label: c.tag, ...(wheelbase ? { wheelbase } : {}) }] : [];
    });
    return { test: row?.test ?? null, ghosts };
  }, [compareTests, comparePicked, compareRuns, cars]); // eslint-disable-line react-hooks/exhaustive-deps
  const dirty = useDirty();

  // The startup layout counts as "saved" (nothing to lose yet).
  useEffect(() => {
    const s = useApp.getState();
    if (s.savedSnapshot === null && s.fileName === null) s.markSaved(null, modelSnapshot(pickDesign(s)), testsSnapshot(s));
    // The design the page started with is the base vehicle (Results) until another is opened (round 10, L4l).
    if (!s.opened) useApp.setState({ opened: { design: pickDesign(s), name: s.fileName, at: new Date().toISOString() } });
    initHistory();
    initHeldDimensions();
    // Round 9, K5: an untitled start (no ?options in the address) asks what the project is for.
    if (startsWithChoice(window.location.search, s.fileName)) openStartChoice(true);
  }, []);
  const [help, setHelp] = useState(false);
  // The top bar's note on the tab shown (shortened with … when the bar is narrow; the full text on hover).
  const note = workspace === 'corner' ? 'Chassis fixed · one corner' : workspace === 'vehicle' ? 'Whole car · quasi-static' : workspace === 'compare' ? (cars.length > 1 ? `Results · ${cars.length} cars compared` : cars.length ? `Results · ${cars[0]!.snap ? cars[0]!.label : 'current design'}` : 'Results · nothing ticked') : 'Tests · steady states + ride over time';
  const canUndo = useHistory((h) => h.canUndo);
  const canRedo = useHistory((h) => h.canRedo);

  // Warn before closing the tab with unsaved changes.
  useEffect(() => {
    if (!dirty) return;
    const warn = (e: BeforeUnloadEvent) => { e.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [dirty]);

  // Keyboard: Esc closes the measure tool / clears the selection; M toggles measuring.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const typing = e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement || e.target instanceof HTMLTextAreaElement;
      const s = useApp.getState();
      // Undo / redo the design (inside a text box the browser's own undo applies).
      if ((e.ctrlKey || e.metaKey) && !typing && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y')) {
        e.preventDefault();
        if (e.key === 'y' || e.key === 'Y' || e.shiftKey) redo(); else undo();
        return;
      }
      if (!typing && e.key === '?') { setHelp((h) => !h); return; }
      if ((e.ctrlKey || e.metaKey) && (e.key === 's' || e.key === 'S')) {
        e.preventDefault();
        if (e.shiftKey) s.set('saveAsOpen', true);
        else save();
        return;
      }
      if (e.key === 'Escape') {
        if (s.measureMode) s.toggleMeasure();
        else s.select(null);
      } else if (!typing && (e.key === 'm' || e.key === 'M')) {
        s.toggleMeasure();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // Side panel widths: drag the edges to resize (not saved; the defaults come back on reload).
  const [leftW, setLeftW] = useState(330);
  const [rightW, setRightW] = useState(320);

  return (
    // --left-w: the Optimize menu sits beside the left panel and follows its edge (round 8, J2).
    <div className="app" style={{ gridTemplateColumns: `${leftW}px 5px minmax(200px, 1fr) 5px ${rightW}px`, ['--left-w' as string]: `${leftW}px` }}>
      <header className="topbar">
        <div className="topbar-left">
          <h1>Suspension Calculator</h1>
          <FileTitle />
          <FileMenu />
          <div className="history-btns">
            <button className="menu-btn" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)">↶</button>
            <button className="menu-btn" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Y)">↷</button>
          </div>
          <ViewMenu />
          <OptimizeMenu />
          <StrengthMenu />
        </div>
        <nav className="workspace-switch" role="tablist" aria-label="Workspace">
          <button role="tab" aria-selected={workspace === 'corner'} className={workspace === 'corner' ? 'on' : ''} onClick={() => setWorkspace('corner')}>Corner</button>
          <button role="tab" aria-selected={workspace === 'vehicle'} className={workspace === 'vehicle' ? 'on' : ''} onClick={() => setWorkspace('vehicle')}>Vehicle</button>
          <button role="tab" aria-selected={workspace === 'tests'} className={workspace === 'tests' ? 'on' : ''} onClick={() => setWorkspace('tests')} title="Chains of driving segments run on the whole car">Tests</button>
          <button role="tab" aria-selected={workspace === 'compare'} className={workspace === 'compare' ? 'on' : ''} onClick={() => setWorkspace('compare')} title="The current design's results — vehicles, tests, setup character — on their own, or beside a snapshot (another design: File → Take snapshot / Import snapshot)">Results</button>
        </nav>
        <div className="topbar-right">
          <div className="topbar-status">
            <BusyIndicator />
            <span className="muted topbar-note" title={note}>{note}</span>
          </div>
          <button className="menu-btn help-btn" onClick={() => setHelp(true)} title="Keyboard & mouse controls (?)">Keybinds</button>
          <UnitsMenu />
          <DeviceMenu />
        </div>
      </header>
      {help && <HelpOverlay onClose={() => setHelp(false)} />}
      <SetupWizard />
      <StartChoice />
      <LimitAskDialog />
      <Notice />
      {workspace === 'corner' ? (
        <>
          <aside className="left">
            <SettingsSearch />
            <LeftSidebar model={panelModel} />
          </aside>
          <Splitter area="lsplit" width={leftW} setWidth={setLeftW} sign={1} />
          <main className="center">
            <ViewStack corner={model} vehicle={vehicleShown} active={activeView} />
            <MotionBar model={model} />
          </main>
          <Splitter area="rsplit" width={rightW} setWidth={setRightW} sign={-1} />
          <aside className="right">
            <Readout model={panelModel} />
            <CornerCurvesM model={panelModel} />
          </aside>
        </>
      ) : workspace === 'compare' ? (
        <>
          <aside className="left"><div className="tab-body"><CompareSidebar /></div></aside>
          <Splitter area="lsplit" width={leftW} setWidth={setLeftW} sign={1} />
          <main className="center">
            {/* The 3D views first, in the same place as in the other workspaces (else they're rebuilt: a black flash). */}
            <ViewStack corner={model} vehicle={vehicleShown} active={activeView} cars={cars} course={course} />
            {compareTests ? <PlaybackBar test={course?.test ?? null} compare /> : compareCorners ? <MotionBar model={model} /> : <VehicleMotionBar />}
          </main>
          <Splitter area="rsplit" width={rightW} setWidth={setRightW} sign={-1} />
          <aside className="right"><CompareResults corner={model} vehicle={vehicle} /></aside>
        </>
      ) : workspace === 'tests' ? (
        <>
          <aside className="left"><SettingsSearch /><div className="tab-body"><TestsSidebar /></div></aside>
          <Splitter area="lsplit" width={leftW} setWidth={setLeftW} sign={1} />
          <main className="center">
            <ViewStack corner={model} vehicle={vehicleShown} active={activeView} />
            <TestViewBar />
          </main>
          <Splitter area="rsplit" width={rightW} setWidth={setRightW} sign={-1} />
          <aside className="right"><TestResults /></aside>
        </>
      ) : (
        <>
          <aside className="left"><SettingsSearch /><VehicleSidebar model={panelVehicle} /></aside>
          <Splitter area="lsplit" width={leftW} setWidth={setLeftW} sign={1} />
          <main className="center">
            <ViewStack corner={model} vehicle={vehicleShown} active={activeView} />
            <VehicleMotionBar />
          </main>
          <Splitter area="rsplit" width={rightW} setWidth={setRightW} sign={-1} />
          <aside className="right"><VehicleResults model={panelVehicle} /></aside>
        </>
      )}
    </div>
  );
}

/** Drag handle between a side panel and the viewport. */
function Splitter({ area, width, setWidth, sign }: { area: string; width: number; setWidth: (w: number) => void; sign: 1 | -1 }) {
  const [drag, setDrag] = useState<{ x: number; w: number } | null>(null);
  const clamp = (w: number) => Math.round(Math.min(Math.max(w, 220), Math.min(760, window.innerWidth * 0.45)));
  return (
    <div
      className={`splitter${drag ? ' active' : ''}`} style={{ gridArea: area }}
      role="separator" aria-orientation="vertical" title="Drag to resize · double-click to reset"
      onPointerDown={(e: RPointerEvent) => { (e.target as Element).setPointerCapture(e.pointerId); setDrag({ x: e.clientX, w: width }); }}
      onPointerMove={(e: RPointerEvent) => { if (drag) setWidth(clamp(drag.w + sign * (e.clientX - drag.x))); }}
      onPointerUp={(e: RPointerEvent) => { (e.target as Element).releasePointerCapture(e.pointerId); setDrag(null); }}
      onDoubleClick={() => setWidth(sign === 1 ? 330 : 320)}
    />
  );
}
