import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { showView, slotRef, useViewFade } from './viewport/viewFade';
import { useModel } from './useModel';
import { useApp, pickDesign } from './store';
import { modelSnapshot, testsSnapshot } from './project';
import { FileMenu, FileTitle, Notice } from './panels/FileMenu';
import { ViewMenu, ViewOptions } from './panels/ViewMenu';
import { StatusBar } from './panels/StatusBar';
import { AskDialog } from './panels/AskDialog';
import { WindowButtons } from './desktop/WindowButtons';
import { Icon, Logo } from './icons';
import { OptimizerPicker, OptimizeRun, OptimizeSettings, OptimizeWindow } from './panels/OptimizeMenu';
import { showDrive, showGoalView, useDriveShown, useGoalView, useOptimizeMenu } from './optimizeMenuStore';
import { watchTestsLoop } from './optimizeRuns';
import { GoalView } from './panels/GoalView';
import { AeroResults, AeroSidebar } from './panels/AeroTab';
import { TabSwitch } from './panels/TabSwitch';
import { StrengthWindow, useCarsPartWorst } from './panels/StrengthMenu';
import { LinkingMenu } from './panels/LinkingMenu';
import { partPaint, useStrengthBy } from './strengthPaint';
import { TestsSidebar as TestsSidebarRaw, TestResults as TestResultsRaw, TestViewBar as TestViewBarRaw, DriveBar, useActiveTest } from './panels/TestsPanels';
import { CourseViewport, useTestView, setTestView } from './viewport/CourseView';
import { NodeView } from './nodes/NodeView';
import { ConsoleWindow } from './console/ConsoleWindow';
import { useNodeView, setNodesOn } from './nodes/nodeViewStore';
import { useWindows, winShown, setTab } from './windows/windowStore';
import { WindowArea, WindowMenu, type WinContents } from './windows/Windows';

/** No other cars (a stable empty list, outside Results). */
const NO_CARS: never[] = [];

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
function ViewModeBar({ tests, optimize }: { tests: boolean; optimize: boolean }) {
  const on = useNodeView((s) => s.on);
  const drive = useDriveShown() && !on, drives = useOptimizeMenu((s) => s.tab === 'tests') && optimize;
  const goal = useGoalView((s) => s.on) && optimize && !on && !drive;
  return (
    <div className="view-mode-bar">
      <div className="view-mode-switch" role="tablist" aria-label="View area">
        {optimize && <button role="tab" aria-selected={goal} className={`chip${goal ? ' on' : ''}`} onClick={() => { setNodesOn(false); showGoalView(true); }} title="The goal or limit clicked in the list: what it is now, what it asks for, and what it means on the car">Goal</button>}
        {drives && <button role="tab" aria-selected={drive} className={`chip${drive ? ' on' : ''}`} onClick={() => { setNodesOn(false); showDrive(); }} title="The car driving the test: each design as the optimizer tries it, or the last run played back">Course</button>}
        <button role="tab" aria-selected={!on && !goal && !drive} className={`chip${!on && !goal && !drive ? ' on' : ''}`} onClick={() => { setNodesOn(false); if (optimize) showGoalView(false); }} title="The 3D view">3D</button>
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
  // (Round 38, U3: nor while its window is closed, behind a tab, or behind one filling the page.)
  const nodesOn = useNodeView((s) => s.on);
  const workspace = useApp((s) => s.workspace);
  const seen = useWindows((s) => winShown(s, 'view'));
  const driving = useDriveShown();
  const goalOn = useGoalView((s) => s.on) && workspace === 'optimize' && !nodesOn && !driving;
  const live = (k: ViewKey) => active === k && !nodesOn && !goalOn && seen;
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
      {goalOn && <GoalView />}
      <ViewModeBar optimize={workspace === 'optimize'} tests={!driving && (active === 'testsStatic' || active === 'testsDynamic')} />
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
import { SetupWizard } from './panels/SetupWizard';
import { StartChoice } from './panels/StartChoice';
import { LimitAskDialog } from './panels/TestsPanels';
import { openStartChoice, startsWithChoice } from './startChoice';
import { initHistory, undo, redo, useHistory } from './history';
import { initHeldDimensions } from './heldDimensions';
import { openFile, requestSaveAs, save, useDirty } from './fileActions';
import { isDesktop } from './desktop/desktop';
import { closeAsks, showTitle } from './desktop/appWindow';
import { checkForUpdateDaily } from './desktop/UpdateDialog';
import { openLibrary, flushLibrary } from './designLibrary';
import { setUpLibraryFolder } from './desktop/libraryFolder';
import { setUpDataFolder } from './desktop/dataFolder';
import { Viewport, type GridCorner } from './viewport/Viewport';
import { CORNER_IDS } from '../core/vehicle/vehicle';
import { LeftSidebar as LeftSidebarLive } from './panels/LeftSidebar';
import { MotionBar } from './panels/MotionBar';
import { Readout as ReadoutLive } from './panels/Readout';
import { useCalm } from './playLoop';
import { useVehicle } from './useVehicle';
import { VehicleViewport } from './viewport/VehicleView';
import { SearchBox } from './panels/SearchBox';
import { VehicleSidebar as VehicleSidebarLive, VehicleResults as VehicleResultsLive, VehicleMotionBar } from './panels/VehiclePanels';
import { withActiveCorner } from './designOverride';
import { CompareSidebar, CompareResults, CornerCurves, EachCarTo, CarsFrom, useCarModelsStore, useCompareView, pickedRow, carFrames, type CarModels, type CarModelsStore } from './panels/ComparePanels';
import { useComparedCars, refFirst, shownCars, CURRENT_ALONE, type ComparedCar } from './snapshots';
import { useCompare } from './compare';
import { PlaybackBar } from './panels/Playback';
import type { TestDesign } from './tests';
import type { PlaybackFrame } from '../core/tests/run';
import { installWorkspacePoses } from './workspacePose';
import { keepForRefresh, openAfterRefresh } from './refreshKeep';
import { startAutoLink } from './live/liveLink';
import { startAiAutoLink } from './ai/aiLink';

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
  // Round 38, U4: the Optimize tab shows what its optimizer works on: the corner, or the car.
  const optimizeCorner = useOptimizeMenu((s) => s.tab === 'corner') && workspace === 'optimize';
  const oneCorner = workspace === 'corner' || compareCorners || optimizeCorner;
  const driving = useDriveShown();
  const activeView: ViewKey = driving ? 'testsDynamic' : workspace === 'tests' || compareTests ? (testMode === 'static' ? 'testsStatic' : 'testsDynamic') : oneCorner ? 'corner' : 'vehicle';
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
    // Round 39, L4: a page refreshed opens the project it had.
    const again = openAfterRefresh();
    const s = useApp.getState();
    if (s.savedSnapshot === null && s.fileName === null) s.markSaved(null, modelSnapshot(pickDesign(s)), testsSnapshot(s));
    // The design the page started with is the base vehicle (Results) until another is opened (round 10, L4l).
    if (!s.opened) useApp.setState({ opened: { design: pickDesign(s), name: s.fileName, at: new Date().toISOString() } });
    initHistory();
    initHeldDimensions();
    // Round 27, P4: linked last time (and not disconnected): the live link made again, quietly.
    startAutoLink();
    // Round 29, K3: and the AI link, the same way.
    startAiAutoLink();
    checkForUpdateDaily();
    // Round 42, G10: the design library (every drive the tests make), and in the desktop app its folder, in the data
    // folder (round 47, B2: asked the first time; the settings kept there as they change).
    void openLibrary().then(setUpDataFolder).then(setUpLibraryFolder);
    // Round 9, K5: an untitled start (no ?options in the address) asks what the project is for.
    if (!again && startsWithChoice(window.location.search, s.fileName)) openStartChoice(true);
    const keepDrives = () => { void flushLibrary(); };
    window.addEventListener('pagehide', keepForRefresh);
    window.addEventListener('pagehide', keepDrives);
    return () => { window.removeEventListener('pagehide', keepForRefresh); window.removeEventListener('pagehide', keepDrives); };
  }, []);
  const [help, setHelp] = useState(false);
  const canUndo = useHistory((h) => h.canUndo);
  const canRedo = useHistory((h) => h.canRedo);

  // Round 35, T2: the desktop window's title says the project; closing it with unsaved changes asks.
  const projectName = useApp((s) => s.fileName);
  const dirtyNow = useRef(dirty);
  dirtyNow.current = dirty;
  useEffect(() => showTitle(projectName, dirty), [projectName, dirty]);
  useEffect(() => closeAsks(() => dirtyNow.current), []);
  useEffect(watchTestsLoop, []);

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
        if (e.shiftKey) void requestSaveAs();
        else void save();
        return;
      }
      if (isDesktop() && (e.ctrlKey || e.metaKey) && (e.key === 'o' || e.key === 'O')) { e.preventDefault(); void openFile(dirtyNow.current); return; }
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

  // Round 38, U3: the page is a grid of windows, each tab with its own layout.
  useLayoutEffect(() => setTab(workspace), [workspace]);
  const goalOn = useGoalView((s) => s.on), nodesOn = useNodeView((s) => s.on);
  const goalShown = goalOn && !nodesOn && workspace === 'optimize' && !driving;
  const bar = driving ? <DriveBar /> : oneCorner ? <MotionBar model={model} /> : compareTests ? <PlaybackBar test={course?.test ?? null} compare /> : workspace === 'tests' ? <TestViewBar /> : <VehicleMotionBar />;
  const contents: WinContents = {
    inputs: workspace === 'corner' ? { title: 'Inputs', body: <LeftSidebar model={panelModel} /> }
      : workspace === 'compare' ? { title: 'Cars', body: <div className="tab-body"><CompareSidebar /></div> }
        : workspace === 'tests' ? { title: 'Tests', body: <TestsSidebar /> }
          : workspace === 'optimize' ? { title: 'Goals and limits', body: <><OptimizerPicker /><OptimizeSettings /></> }
            : workspace === 'aero' ? { title: 'Aerodynamics', body: <AeroSidebar /> }
              : { title: 'Inputs', body: <VehicleSidebar model={panelVehicle} corner={panelModel} /> },
    results: workspace === 'corner' ? { title: 'Results', body: <Readout model={panelModel} /> }
      : workspace === 'compare' ? { title: 'Results', body: <CompareResults corner={model} vehicle={vehicle} /> }
        : workspace === 'tests' ? { title: 'Test results', body: <TestResults /> }
          : workspace === 'optimize' ? { title: 'Run', scroll: true, body: <OptimizeRun /> }
            : workspace === 'aero' ? { title: 'Aero results', scroll: true, body: <AeroResults /> }
              : { title: 'Results', body: <VehicleResults model={panelVehicle} /> },
    curves: { title: 'Curves', scroll: true, body: <CornerCurvesM model={panelModel} />, off: workspace !== 'corner' },
    nodes: { title: 'Nodes', body: <NodeView own /> },
    console: { title: 'Console', body: <ConsoleWindow /> },
    // (One view window for every tab: the 3D views are kept, not rebuilt — no black flash.)
    view: { title: 'View', body: <ViewStack corner={model} vehicle={vehicleShown} active={activeView} cars={inCompare ? cars : NO_CARS} course={course} /> },
    motion: { title: workspace === 'tests' || compareTests || driving ? 'Playback' : 'Motion', body: bar, off: goalShown }, // (O6: it poses the car in the 3D view, which the goal's picture covers.)
    optimize: { title: 'Optimize', body: <OptimizeWindow />, off: workspace === 'optimize' },
    strength: { title: 'Part strengths', scroll: true, body: <StrengthWindow /> },
    show: { title: 'View options', scroll: true, body: <div className="view-window"><ViewOptions /></div> },
  };
  return (
    <div className="app">
      {/* (In the desktop app it is the window's title bar: its bare parts move the window, a double-click fills the screen.) */}
      <header className="topbar" data-tauri-drag-region>
        <div className="topbar-left" data-tauri-drag-region>
          <h1 data-tauri-drag-region><Logo /><span className="sr-only">Suspension Calculator</span></h1>
          <FileMenu />
          <ViewMenu />
          <WindowMenu contents={contents} />
          <LinkingMenu />
          <button className="menu-btn help-btn" onClick={() => setHelp(true)} title="Keyboard & mouse controls (?)">Keybinds</button>
          <div className="history-btns">
            <button className="menu-btn" onClick={undo} disabled={!canUndo} title="Undo (Ctrl+Z)" aria-label="Undo"><Icon name="undo" size={17} /></button>
            <button className="menu-btn" onClick={redo} disabled={!canRedo} title="Redo (Ctrl+Y)" aria-label="Redo"><Icon name="redo" size={17} /></button>
          </div>
        </div>
        <TabSwitch />
        <div className="topbar-right" data-tauri-drag-region>
          <FileTitle />
          <SearchBox />
          <WindowButtons />
        </div>
      </header>
      {help && <HelpOverlay onClose={() => setHelp(false)} />}
      <SetupWizard />
      <StartChoice />
      <LimitAskDialog />
      <Notice />
      <WindowArea contents={contents} />
      <StatusBar view={activeView} editable={!inCompare && workspace !== 'tests' && !driving} />
      <AskDialog />
    </div>
  );
}

