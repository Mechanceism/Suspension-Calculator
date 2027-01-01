/**
 * Each side keeps its own pose (round 10, L2 review). The Tests / Results playback and a picked test state pose the
 * car through the same accelerations, road and bumps the Vehicle view's sliders set, so before this a played run left
 * the Vehicle view in its last frame (cornering, braking, its tires coloured). Now going into Tests / Results keeps
 * the design side's pose (Corner / Vehicle) and brings back the test side's last one; coming out puts the design
 * side's back (and stops the playback). "Show in Vehicle view" carries the state over on purpose: carryPoseOver().
 *
 * Results but for its Tests page compares the cars at the sliders, so it never shows a playback frame's pose (round 38:
 * opened after a played test, every car compared had the frame's roll, pitch and heave). The Tests tab gets it back.
 */
import { useApp, type AppState } from './store';
import { catchUp, usePlayback } from './panels/Playback';
import { useCompareView } from './compareView';
import { playbackShown, useGoalView, useOptimizeMenu } from './optimizeMenuStore';

const POSE_KEYS = ['lateralG', 'longitudinalG', 'roadGrade', 'roadBank', 'wheelBumps', 'rack', 'rideView', 'gripView', 'loadView', 'spinView', 'testView'] as const;
type Pose = Pick<AppState, (typeof POSE_KEYS)[number]>;

const poseOf = (s: AppState): Pose => Object.fromEntries(POSE_KEYS.map((k) => [k, s[k]])) as Pose;

let designPose: Pose | null = null;
let testPose: Pose | null = null;
let carry = false;
/** The playback's pose put aside while Results shows the cars at the sliders. */
let aside: Pose | null = null;

const NO_FRAME = { rideView: null, gripView: null, loadView: null, spinView: null };
const atSliders = (w: AppState['workspace']) => w === 'compare' && useCompareView.getState().mode !== 'tests';
/** Into Results at the sliders: the playback stops and its frame's pose is put aside. */
function putAside(): void {
  const s = useApp.getState();
  if (!s.rideView && !s.gripView && !s.loadView && !s.spinView) return;
  aside = poseOf(s);
  if (usePlayback.getState().playing) usePlayback.setState({ playing: false });
  useApp.setState(NO_FRAME);
}

/** The next switch out of Tests / Results keeps the state shown (Show in Vehicle view). */
export function carryPoseOver(): void { carry = true; }

/** Forget both saved poses (tests). */
export function resetWorkspacePoses(): void { designPose = null; testPose = null; aside = null; carry = false; at = { workspace: useApp.getState().workspace, side: playbackShown() }; }

let installed = false;
/** Where the page was when last looked at: its tab, and whether that showed a run (round 40: the Optimize tab's course does too). */
let at: { workspace: AppState['workspace']; side: boolean } = { workspace: 'vehicle', side: false };
export function installWorkspacePoses(): void {
  if (installed) return;
  installed = true;
  at = { workspace: useApp.getState().workspace, side: playbackShown() };
  const look = () => {
    const s = useApp.getState(), prev = at, to = playbackShown();
    if (s.workspace === prev.workspace && to === prev.side) return;
    at = { workspace: s.workspace, side: to };
    // Out of Results: the frame put aside is the test side's again (unless Results' own playback posed the car since).
    const back = prev.workspace === 'compare' && !s.rideView ? aside : null;
    if (prev.workspace === 'compare') aside = null;
    if (to === prev.side) {
      if (atSliders(s.workspace)) putAside();
      else if (back) useApp.setState(back);
      return;
    }
    const now = poseOf(s);
    if (to) {
      designPose = now;
      if (testPose) useApp.setState(testPose);
      if (atSliders(s.workspace)) putAside();
      else catchUp();
    } else {
      testPose = back ?? now;
      if (usePlayback.getState().playing) usePlayback.setState({ playing: false });
      // The design side never shows a playback frame's grip / loads.
      if (carry || !designPose) useApp.setState({ gripView: null, loadView: null, spinView: null, testView: null, rideView: null });
      else useApp.setState(designPose);
    }
    carry = false;
  };
  useApp.subscribe(look);
  useGoalView.subscribe(look);
  useOptimizeMenu.subscribe(look);
}
