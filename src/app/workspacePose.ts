/**
 * Each side keeps its own pose (round 10, L2 review). The Tests / Results playback and a picked test state pose the
 * car through the same accelerations, road and bumps the Vehicle view's sliders set, so before this a played run left
 * the Vehicle view in its last frame (cornering, braking, its tires coloured). Now going into Tests / Results keeps
 * the design side's pose (Corner / Vehicle) and brings back the test side's last one; coming out puts the design
 * side's back (and stops the playback). "Show in Vehicle view" carries the state over on purpose: carryPoseOver().
 */
import { useApp, type AppState } from './store';
import { usePlayback } from './panels/Playback';

const POSE_KEYS = ['lateralG', 'longitudinalG', 'roadGrade', 'roadBank', 'wheelBumps', 'rack', 'rideView', 'gripView', 'loadView', 'spinView', 'testView'] as const;
type Pose = Pick<AppState, (typeof POSE_KEYS)[number]>;

const isPlaybackSide = (w: AppState['workspace']) => w === 'tests' || w === 'compare';
const poseOf = (s: AppState): Pose => Object.fromEntries(POSE_KEYS.map((k) => [k, s[k]])) as Pose;

let designPose: Pose | null = null;
let testPose: Pose | null = null;
let carry = false;

/** The next switch out of Tests / Results keeps the state shown (Show in Vehicle view). */
export function carryPoseOver(): void { carry = true; }

/** Forget both saved poses (tests). */
export function resetWorkspacePoses(): void { designPose = null; testPose = null; carry = false; }

let installed = false;
export function installWorkspacePoses(): void {
  if (installed) return;
  installed = true;
  useApp.subscribe((s, prev) => {
    if (s.workspace === prev.workspace) return;
    const to = isPlaybackSide(s.workspace);
    if (to === isPlaybackSide(prev.workspace)) return;
    const now = poseOf(s);
    if (to) {
      designPose = now;
      if (testPose) useApp.setState(testPose);
    } else {
      testPose = now;
      if (usePlayback.getState().playing) usePlayback.setState({ playing: false });
      // The design side never shows a playback frame's grip / loads.
      if (carry || !designPose) useApp.setState({ gripView: null, loadView: null, spinView: null, testView: null, rideView: null });
      else useApp.setState(designPose);
    }
    carry = false;
  });
}
