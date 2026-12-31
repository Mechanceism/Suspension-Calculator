/**
 * Tests: the Dynamic view (round 3, V2; docs/MATH.md § Tests, dynamic view): the course in 3D from the
 * segments (turns, bank, grade, the road's bumps / potholes / rough patches, the path and the line driven)
 * with the car driving along it from the playback frames. One timeline with the Static view (Playback.tsx).
 * Several runs can be shown at once (`ghosts`: other frame sets drawn as see-through cars), so the compare
 * window (R9) can race a snapshot on the same course.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { OrbitControls, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { create } from 'zustand';
import { useApp, mergedCorners, overallTireWidth, rootOf } from '../store';
import { segmentSpec, runTrackWidths, usesLine, type TestDesign } from '../tests';
import { course, courseRoadHeights, placeOnCourse, type CoursePoint } from '../../core/tests/course';
import type { PlaybackFrame } from '../../core/tests/run';
import type { CornerId } from '../../core/vehicle/vehicle';
import type { ChassisPose } from '../../core/vehicle/vehicle';
import type { VehicleModel } from '../useVehicle';
import { VehicleScene, GhostScene, GripKey, vehicleTarget, aeroArrows } from './VehicleView';
import { COLORS } from './Scene';
import { usePlayback, shownHeave, shownPitch, truePoseOf } from '../panels/Playback';
import { useRun } from '../panels/TestsPanels';
import { LINE_VARIANTS, LINE_SHARES } from '../../core/tests/run';
import { worldPlacement } from './worldPose';
import { TrailerOnCourse } from './TrailerView';
import { Line } from './primitives';
import { plannedLine } from '../../core/tests/line';
import { carWidthOf } from '../../core/tests/rideWorld';
import { buildVehicleProblem } from '../optimizer';
import { between, ease, lastCamera, onScreen, placeFor, recallView, rememberView, resized, sweepStep, viewHeight, type ScreenRect } from './cameraMemory';
import { VIEWS, pinchScale } from './Viewport';
import type { ViewName } from '../store';
import { FadeRoot, fadeIn, isLeaving } from './viewFade';
import { RestWhenStill } from './RestWhenStill';
import { useCanvasSettings } from '../device';
import { CarTagsSync, CarTagsLayer, useCarTagRefs, useCarFlags, carRef, carBox, type CarTag } from './CarTags';

/**
 * Chase follows the car (any view round it: behind, Top, Front…); locked rides with a part of it (the frame or a wheel's
 * hub: that part stays still on screen); free is unlocked from it on the track. (Overhead, before: chase's Top.)
 */
export type CourseCamera = 'chase' | 'locked' | 'free';
export type CourseFollow = 'vehicle' | 'track';
/**
 * What the locked camera rides with: `frame` (the sprung body, by default), or a part picked on the car (*Select on
 * vehicle*): `FL:hub` (the wheel and its upright: travel, steer, camber; not the spin), `FL:lca` / `FL:uca` (an arm),
 * `FL:lca0`… (a link), `FL:tieRod`, `FL:crossTieRod`, `FL:spring` (the coilover), `FL:rocker`, `FL:pushrod`.
 */
export type CourseLock = string;
const PART_NAMES: Record<string, string> = { hub: 'wheel and upright', uca: 'upper arm', lca: 'lower arm', tieRod: 'tie rod', crossTieRod: 'cross tie rod', spring: 'coilover', rocker: 'rocker', pushrod: 'pushrod' };
/** A lock's name for people: *Frame*, *FL lower arm*, *RL lower link 2*… */
export function lockLabel(key: CourseLock): string {
  if (key === 'frame') return 'Frame';
  const [corner, part = ''] = key.split(':');
  const link = /^(uca|lca)(\d+)$/.exec(part);
  return `${corner} ${link ? `${link[1] === 'uca' ? 'upper' : 'lower'} link ${Number(link[2]) + 1}` : PART_NAMES[part] ?? part}`;
}
const isLock = (k: unknown): k is CourseLock => typeof k === 'string' && (k === 'frame' || /^(FL|FR|RL|RR):\w+$/.test(k));
interface TestViewState {
  /** Static: the car in place; Dynamic: driving the course. */
  mode: 'static' | 'dynamic';
  camera: CourseCamera;
  /** Chase follows the car itself, or the point of the track's center line nearest it. */
  follow: CourseFollow;
  /** What the locked camera rides with (the frame by default). */
  lockTo: CourseLock;
  /** This view's own projection (the other views share the app's): perspective by default. */
  projection: 'perspective' | 'orthographic';
  /**
   * Round 10, L5d — with other cars on the course (Results): which one chase goes round: `current` (the
   * current design's), another car by its label, or `between` (the middle of them all, the camera drawn back to see them).
   */
  focus: string;
  /** Round 13, O3: the planned line drawn on the road. */
  showLine: boolean;
}
const load = (): Partial<TestViewState> => {
  try {
    const s = JSON.parse(localStorage.getItem('susp.testView') ?? '{}') as Partial<TestViewState>;
    // (A saved overhead camera is chase now: its Top view. A lock to a corner, before parts could be picked, is its hub.)
    const lock = /^(FL|FR|RL|RR)$/.test(String(s.lockTo)) ? `${String(s.lockTo)}:hub` : isLock(s.lockTo) ? s.lockTo : 'frame';
    // (Round 13, O9: the road is drawn at the run's own width; a saved road width setting is dropped.)
    const { widthFactor: _w, ...rest } = s as Partial<TestViewState> & { widthFactor?: number };
    return { ...((rest.camera as string) === 'overhead' ? { ...rest, camera: 'chase' as const } : rest), lockTo: lock };
  } catch { return {}; }
};
export const useTestView = create<TestViewState>(() => ({ mode: 'static', camera: 'chase', follow: 'vehicle', lockTo: 'frame', projection: 'perspective', focus: 'current', showLine: true, ...load() }));
export function setTestView(patch: Partial<TestViewState>) {
  useTestView.setState(patch);
  try { localStorage.setItem('susp.testView', JSON.stringify(useTestView.getState())); } catch { /* private mode */ }
}

const SEV: Record<string, string> = { pass: '#5cdc6a', warn: '#ffb703', fail: '#ff5c5c' };
/** Course (m, top view x / y, height z) → scene (mm; X left, Y up, Z forward at heading 0). */
const toScene = (x: number, y: number, z: number) => new THREE.Vector3(y * 1000, z * 1000, x * 1000);

/**
 * Where a run is at time t on the course: between its frames. `onCenter`: the point of the track's center
 * line at the car's distance along (no offset from the line, no sideslip), for a camera that follows the track.
 */
export function poseAt(points: CoursePoint[], segStart: number[], frames: PlaybackFrame[], t: number, onCenter = false, drawn?: Drawn): { pos: THREE.Vector3; heading: number; grade: number; bank: number; heave: number; offset: THREE.Vector3; world: number } | null {
  if (!frames.length || !points.length) return null;
  let lo = 0, hi = frames.length - 1;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (frames[m]!.t <= t) lo = m; else hi = m - 1; }
  const fa = frames[lo]!, fb = frames[Math.min(frames.length - 1, lo + 1)]!;
  const u = fb.t > fa.t ? Math.min(1, Math.max(0, (t - fa.t) / (fb.t - fa.t))) : 0;
  const strip = (f: PlaybackFrame) => (onCenter ? { ...f, handling: undefined } : f);
  const a = placeOnCourse(points, segStart, strip(fa)), b = placeOnCourse(points, segStart, strip(fb));
  const L = (p: number, q: number) => p + (q - p) * u;
  // The body's height over the road (mm, normal to it): in the air it is far above it (round 6: the chase camera follows it up).
  const ha = shownHeave(fa), hb = shownHeave(fb);
  const heave = onCenter ? 0 : L(ha, hb);
  // The car is drawn with the heave and pitch of the model on screen (drawn: the frame the app last drew, which can lag
  // the playback time by a screen refresh or more; else the frame at or before t), but placed on the road between
  // frames: moved by the difference too (round 6: off a drop the road falls ~1 m between frames under a flying car —
  // placed on the falling road with an older frame's heave, it sank into the ground and snapped back up, flickering).
  // Its pitch the same way: the world's (the body's on the road's grade) between frames, the car turned so that the
  // pitch drawn comes to it (round 6: rolling down a slope the frames go between the road's frame — pitch along the
  // slope — and the air's — the world's; between two, the road's grade and one frame's pitch put the mower in the hill).
  // Round 11: a run on the world model places the car from the body's own world pose between frames, turned so the pose
  // the 3D car shows puts its body there (worldPose.ts).
  const wp = onCenter ? null : worldPlacement(fa, fb, u, L(a.heading, b.heading), drawn?.pose);
  if (wp) return { ...wp, heave: drawn?.heave ?? fa.ride!.pose.heave, offset: new THREE.Vector3() };
  const wa = shownPitch(fa) - fa.grade, wb = shownPitch(fb) - fb.grade;
  const road = L(a.grade, b.grade), heading = L(a.heading, b.heading), bank = L(a.bank, b.bank);
  const grade = onCenter ? road : (drawn?.pitch ?? shownPitch(fa)) - L(wa, wb);
  // The heave is along the road's up (as the frames have it); the body is drawn at its own heave along the car's.
  const up = (g: number, h: number) => new THREE.Vector3(0, h, 0).applyEuler(new THREE.Euler(-g, heading, -bank, 'YXZ'));
  const offset = onCenter ? new THREE.Vector3() : up(road, heave).sub(up(grade, drawn?.heave ?? ha));
  return { pos: toScene(L(a.x, b.x), L(a.y, b.y), L(a.z, b.z)), heading, grade, bank, heave, offset, world: onCenter ? -road : L(wa, wb) };
}

/** The heave (mm) and pitch (rad) of the body on screen. */
export type Drawn = { heave: number; pitch: number; /** The run's pose of the frame shown (not × the motion factor). */ pose?: ChassisPose };
const drawnOf = (m: VehicleModel | null | undefined): Drawn | undefined => (m?.result ? { heave: m.result.pose.heave, pitch: m.result.pose.pitch, pose: truePoseOf(m.result.pose) } : undefined);

/** The road: a ribbon across its width with the bank, grade and road heights; rough / bumpy parts shaded. */
function Road({ points, segs, halfWidth }: { points: CoursePoint[]; segs: ReturnType<typeof segmentSpec>[]; halfWidth: (seg: number) => number }) {
  const geo = useMemo(() => {
    const M = 9; // across
    const pos: number[] = [], col: number[] = [], idx: number[] = [];
    const base = new THREE.Color('#3a4150'), rough = new THREE.Color('#4d4a3a'), up = new THREE.Color('#ffb703'), down = new THREE.Color('#4cc9f0');
    const heights = courseRoadHeights(segs, points.flatMap((p) => Array.from({ length: M }, (_, j) => ({ segment: p.segment, s: p.s, lateral: halfWidth(p.segment) * ((2 * j) / (M - 1) - 1) }))));
    points.forEach((p, i) => {
      const w = halfWidth(p.segment);
      const sg = segs[p.segment];
      const isRough = !!sg?.road?.rough;
      for (let j = 0; j < M; j++) {
        const lat = -w + (2 * w * j) / (M - 1); // + = left
        const h = heights[i * M + j]!; // mm
        const zz = p.z - lat * Math.sin(p.bank); // + bank: the left side lower
        const v = toScene(p.x - lat * Math.sin(p.heading), p.y + lat * Math.cos(p.heading), zz);
        v.y += h;
        pos.push(v.x, v.y, v.z);
        const c = (isRough ? rough : base).clone();
        if (Math.abs(h) > 2) c.lerp(h > 0 ? up : down, Math.min(1, Math.abs(h) / 40));
        col.push(c.r, c.g, c.b);
        if (i > 0 && j > 0) {
          const a = (i - 1) * M + (j - 1), b = (i - 1) * M + j, c2 = i * M + (j - 1), d = i * M + j;
          idx.push(a, c2, b, b, c2, d);
        }
      }
    });
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
    g.setIndex(idx);
    g.computeVertexNormals();
    return g;
  }, [points, segs, halfWidth]);
  return (
    <mesh geometry={geo} receiveShadow>
      {/* Its top face only (it faces up): from below, the car is seen through it, as in the Vehicle view. */}
      <meshStandardMaterial vertexColors side={THREE.FrontSide} roughness={0.95} fog={false} />
    </mesh>
  );
}

export type Pose = {
  pos: THREE.Vector3; heading: number; grade: number; bank: number;
  /** The body's heave over the road, mm (the car's own pose). */ heave?: number;
  /** Where to move the drawn car (scene, mm) so its body, drawn at its own heave, is where the run has it between frames. */ offset?: THREE.Vector3;
  /** The car's pitch in the world (rad, + nose down), and how far a following camera is turned with it. */ world?: number; tilt?: number;
  /** A locked camera's pivot: the part's whole turn in the world (in place of heading and tilt). */ quat?: THREE.Quaternion;
};
/** Round 10, L5d: the focus asked for, if it is there (a car by its label, or between them), else the current car. */
export const focusIn = (asked: string, others: string[]): string => (others.length && (asked === 'between' || others.includes(asked)) ? asked : 'current');
/** The middle of several cars (the camera's pivot between them): their mean place, heading, grade, bank and pitch. */
export function middleOfCars(on: Pose[]): Pose | null {
  const n = on.length;
  if (!n) return null;
  const mean = (f: (p: Pose) => number) => on.reduce((a, p) => a + f(p), 0) / n;
  return {
    pos: on.reduce((a, p) => a.add(p.pos), new THREE.Vector3()).divideScalar(n),
    heading: Math.atan2(mean((p) => Math.sin(p.heading)), mean((p) => Math.cos(p.heading))),
    grade: mean((p) => p.grade), bank: mean((p) => p.bank), world: mean((p) => p.world ?? 0),
  };
}
/** Place a car's group: on the road, turned with it, lifted by the heave since its posing frame. */
function placeGroup(g: THREE.Group, at: Pose) {
  g.rotation.set(-at.grade, at.heading, -at.bank, 'YXZ');
  g.position.copy(at.pos);
  if (at.offset) g.position.add(at.offset);
}

/**
 * The ground: a plain dark plane just below the course's lowest point with a 5 m grid on it (ordinary
 * materials, drawn with the logarithmic depth buffer, so it doesn't fight the road). It fades into the
 * background with distance (fog, the road kept clear of it), scaled to the camera's height, so the grid
 * lines don't crowd into shimmering bands toward the horizon.
 */
function CourseGround({ center, low, span, bg }: { center: THREE.Vector3; low: number; span: number; bg: string }) {
  const scene = useThree((st) => st.scene);
  const fog = useMemo(() => new THREE.Fog(bg, 30000, 150000), [bg]);
  useEffect(() => { scene.fog = fog; return () => { scene.fog = null; }; }, [scene, fog]);
  useFrame(({ camera }) => {
    // Orthographic: no fade (no horizon for the lines to crowd into, and the camera stands far back).
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) { fog.near = 1e9; fog.far = 2e9; return; }
    // From a few camera heights away to six times that: a low chase camera sees the ground fade within
    // some 30 m (where its lines would crowd together), a high free camera sees the whole track's.
    fog.near = Math.max(5000, (camera.position.y - low) * 2.5);
    fog.far = fog.near * 6;
  });
  const side = Math.ceil((span * 3 + 100000) / 10000) * 10000;
  const cells = Math.min(400, Math.round(side / 5000));
  const grid = useMemo(() => {
    const g = new THREE.GridHelper(side, cells, '#566075', COLORS.ground);
    const mats = Array.isArray(g.material) ? g.material : [g.material];
    for (const mt of mats) { mt.transparent = true; mt.opacity = 0.55; mt.depthWrite = false; }
    return g;
  }, [side, cells]);
  useEffect(() => () => { grid.geometry.dispose(); (Array.isArray(grid.material) ? grid.material : [grid.material]).forEach((mt) => mt.dispose()); }, [grid]);
  return (
    <group position={[center.x, low - 150, center.z]}>
      <mesh rotation={[-Math.PI / 2, 0, 0]} position={[0, -5, 0]}>
        <planeGeometry args={[side, side]} />
        <meshBasicMaterial color="#1c2027" />
      </mesh>
      <primitive object={grid} />
    </group>
  );
}

/** The car placed on the course at the playback time (its own model, posed by the playback). */
function CarOnCourse({ model, poseNow, drawn, pickPart, frameRef, hidden = false }: { model: VehicleModel | null; poseNow: () => Pose | null; drawn: { current: Drawn | undefined }; pickPart?: ((key: string) => void) | undefined; frameRef?: (o: THREE.Object3D | null) => void; hidden?: boolean }) {
  const group = useRef<THREE.Group>(null);
  // The heave of the body on screen, set when it is drawn (the placement on the road is matched to it each refresh).
  useLayoutEffect(() => { drawn.current = drawnOf(model); }, [model, drawn]);
  // Round 30, A4: the aero on the car at this moment's speed and sideslip (the Vehicle view's Aero force toggle).
  const showAero = useApp((s) => s.forceVis.aero);
  const arrows = useMemo(() => (showAero && model ? aeroArrows(model) : []), [showAero, model]);
  useFrame(() => {
    const at = poseNow();
    if (!at || !group.current) return;
    placeGroup(group.current, at);
  });
  if (!model?.result) return null;
  return (
    <group ref={group}>
      {/* The car's own frame has the ground at groundY: lift it onto the road. */}
      <group position={[0, -model.groundY, 0]} ref={frameRef}>
        <VehicleScene model={model} arrows={arrows} ground={false} lockTags editable={false} pickPart={pickPart} hideCar={hidden} />
      </group>
    </group>
  );
}

/** Another run on the same course, from its frames: its own car drawn see-through (Compare: the snapshot, posed by its own run). */
function GhostCar({ frames, points, segStart, model, color, frameRef }: { frames: PlaybackFrame[]; points: CoursePoint[]; segStart: number[]; model?: VehicleModel | null; color: string; frameRef?: (o: THREE.Object3D | null) => void }) {
  const group = useRef<THREE.Group>(null);
  const drawn = useRef<Drawn | undefined>(undefined);
  useLayoutEffect(() => { drawn.current = drawnOf(model); }, [model]);
  useFrame(() => {
    const at = poseAt(points, segStart, frames, usePlayback.getState().t, false, drawn.current);
    if (!at || !group.current) return;
    placeGroup(group.current, at);
  });
  return (
    <group ref={group}>
      {model?.result && <group position={[0, -model.groundY, 0]} ref={frameRef}><GhostScene model={model} color={color} /></group>}
    </group>
  );
}

/** The car's frame on the course: vehicle frame (ground at groundY) → scene. */
function carMatrix(p: Pose, groundY: number, out = new THREE.Matrix4()): THREE.Matrix4 {
  out.makeRotationFromEuler(new THREE.Euler(-p.grade, p.heading, -p.bank, 'YXZ')).setPosition(p.offset ? p.pos.clone().add(p.offset) : p.pos);
  return out.multiply(new THREE.Matrix4().makeTranslation(0, -groundY, 0));
}

/** A camera view: where it is, what it looks at, how much it shows there (visible height at the target, mm). */
type View = { pos: THREE.Vector3; target: THREE.Vector3; height: number; rect?: ScreenRect };
const UP = new THREE.Vector3(0, 1, 0), ACROSS = new THREE.Vector3(1, 0, 0);
/** This view's slot in the view stack (viewFade.ts). */
const SLOT = 'testsDynamic';
/** The default views' scale is set as for a 45° perspective camera at their distance. */
const TAN_HALF_45 = Math.tan(Math.PI / 8);

/** Where the free camera's pivot is along the track (m from the start); kept while the page is open. */
let freeAt: number | null = null;
/** Chase following the track: how far the pivot has been panned along it from the car (m; + ahead). */
let trackAhead = 0;

/**
 * A part's turn from its points (world): along its first two, and across the plane of its first three (a rigid
 * triangle: an arm, a rocker); a two-point part (a link, the coilover) is completed with `ref`'s up (the frame's: its
 * turn about its own length is the frame's). Too few points: `ref`.
 */
export function frameFromPoints(w: THREE.Vector3[], ref: THREE.Quaternion): THREE.Quaternion {
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(ref);
  let x: THREE.Vector3 | null = null, z: THREE.Vector3 | null = null;
  if (w.length >= 2) { const d = w[1]!.clone().sub(w[0]!); if (d.lengthSq() > 1e-6) x = d.normalize(); }
  if (x && w.length >= 3) { const n = x.clone().cross(w[2]!.clone().sub(w[0]!)); if (n.lengthSq() > 1e-6) z = n.normalize(); }
  if (x && !z) { const n = x.clone().cross(up); if (n.lengthSq() > 1e-6) z = n.normalize(); }
  if (!x || !z) return ref.clone();
  const y = z.clone().cross(x);
  return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, y, z));
}

/** A view asked for by the buttons: a standard one round the followed frame (as in the Vehicle view), or fit (the default distance, the pan undone). */
export type CourseViewRequest = { n: number; view: ViewName | 'fit' };

/**
 * Cameras. Both orbit around a point that carries them along and turns them with it (drag to orbit all the
 * way round, above and below, scroll to zoom); clicking the active button again sweeps the camera back to its default.
 * - **Chase** (behind and above by default; the view buttons put it in front, to a side, on top, below…)
 *   follows the car, or the point of the track's center line nearest it (steadier: the car's wander off the
 *   line and its sideslip don't swing the view). Right-drag (or Shift + drag) pans: following the car, in the
 *   car's own frame (the camera keeps moving with it, aimed off its middle); following the track, along the
 *   track from the car (the pivot slides along the course ahead of or behind it, turning with the road) and across.
 * - **Locked** rides with a part of the car (the frame by default, or a wheel's hub): the camera is carried by the part's
 *   whole motion as drawn — heave, roll, pitch; a hub's travel, steer and camber too — and turned with it (its "up"
 *   too), so the part stays still on screen and the road and the rest of the car move round it. Right-drag pans in its frame.
 * - **Free** unlocks the camera from the car where it is: it then orbits a pivot on the track's center line
 *   (where the car was), and right-drag (or Shift + drag) slides that pivot along the track like grabbing
 *   the ground (and across it), so the view "scrolls" along the course, turning with it as chase does.
 * Perspective (by default) or orthographic: this view's own setting, apart from the other views'. Every change of camera sweeps
 * smoothly (orbiting round the target, not cutting through it, the scale eased); each camera remembers
 * where it was left; on opening, the camera starts where the last view's was around the car, at the same
 * scale (cameraMemory.ts), and sweeps from there. The car and the camera read the same pose each frame.
 */
function CourseCamera({ active, mode, follow, lockTo, focus, spread, followPose, carPose, carDistance, trackAt, roadUnder, length, groundY, size, reach, resetKey, viewRequest, fitSphere, frameSphere, hubRadius }: {
  active: boolean; mode: CourseCamera; follow: CourseFollow; followPose: () => Pose | null; carPose: () => Pose | null;
  /** What is followed (a change sweeps the camera over), and how far apart the cars followed are (mm; 0: one car). */
  focus: string; spread: () => number;
  /** The road's height (scene, mm) under a scene point near the car, or null off the course. */
  roadUnder: (at: THREE.Vector3) => number | null;
  carDistance: () => number; trackAt: (d: number) => Pose | null; length: number; groundY: number; size: number;
  /** How far an orthographic camera stands back from what it looks at (clear of the whole course). */
  reach: number; resetKey: number; viewRequest: CourseViewRequest;
  /** The car's sphere as the Vehicle view fits it, in the followed frame (its middle at road level), for the quick views; null: none. */
  fitSphere: { center: THREE.Vector3; radius: number } | null;
  /** Locked: what it rides with; the car's sphere in the frame's own coordinates (the vehicle frame), and a wheel's radius (a hub's views fit its wheel). */
  lockTo: CourseLock; frameSphere: { center: THREE.Vector3; radius: number } | null; hubRadius: number;
}) {
  const cam = useThree((st) => st.camera);
  const gl = useThree((st) => st.gl);
  const vh = useThree((st) => st.size.height);
  const vw = useThree((st) => st.size.width);
  // This canvas on the page (round 20: a camera handed over keeps its scale and place on screen, `onScreen`).
  const vsize = useThree((st) => st.size);
  const rectOf = () => ({ left: vsize.left, top: vsize.top, width: vsize.width, height: vsize.height });
  const ortho = (cam as THREE.OrthographicCamera).isOrthographicCamera === true;
  const controls = useRef<{ target: THREE.Vector3; update: () => void; enabled: boolean } | null>(null);
  const prev = useRef<Pose | null>(null);
  const key = `testsDynamic:${mode}${mode === 'locked' ? `:${lockTo}` : ''}`;
  const scene = useThree((st) => st.scene);
  // Locked: the part drawn (found by its name in the scene), and a hub's turn against the frame's when it was locked.
  const lockObj = useRef<THREE.Object3D | null>(null);
  const hubRef = useRef<THREE.Quaternion | null>(null);
  // (A picked part's size: its points' reach from their middle, mm, for its fitted views.)
  const partReach = useRef(0);
  const inScene = (o: THREE.Object3D) => { let x = o; while (x.parent) x = x.parent; return x === scene; };
  const partNow = (name: string): { pos: THREE.Vector3; quat: THREE.Quaternion; o: THREE.Object3D } | null => {
    let o = name === lockObj.current?.name ? lockObj.current : null;
    if (!o || !inScene(o)) o = scene.getObjectByName(name) ?? null;
    if (!o) return null;
    // (Its world matrix as drawn this frame: the car was placed on the road just before, in its own frame callback.)
    o.updateWorldMatrix(true, false);
    const pos = new THREE.Vector3(), quat = new THREE.Quaternion();
    o.matrixWorld.decompose(pos, quat, new THREE.Vector3());
    return { pos, quat, o };
  };
  const isHub = lockTo.endsWith(':hub');
  const lockName = lockTo === 'frame' ? 'lock:frame' : isHub ? `lock:hub:${lockTo.split(':')[0]}` : `part:${lockTo}`;
  const lockedPose = (): Pose | null => {
    const at = partNow(lockName);
    if (!at) return null;
    lockObj.current = at.o;
    if (lockTo === 'frame') return { pos: at.pos, heading: 0, grade: 0, bank: 0, quat: at.quat };
    const f = partNow('lock:frame');
    let { pos, quat } = at;
    const pts = at.o.userData.pts as { x: number; y: number; z: number }[] | undefined;
    if (!isHub && pts?.length) {
      // A part drawn as lines: its frame from its points as drawn (in the world), its place their middle.
      const w = pts.map((q) => new THREE.Vector3(q.x, q.y, q.z).applyMatrix4(at.o.matrixWorld));
      pos = w.reduce((a, q) => a.add(q), new THREE.Vector3()).divideScalar(w.length);
      partReach.current = Math.max(...w.map((q) => q.distanceTo(pos)));
      quat = frameFromPoints(w, f?.quat ?? new THREE.Quaternion());
    }
    // Its turn since it was locked, from the frame's turn then (so its views still look along the car).
    if (!hubRef.current) hubRef.current = quat.clone().invert().multiply(f?.quat ?? new THREE.Quaternion());
    quat = quat.clone().multiply(hubRef.current);
    return { pos, heading: 0, grade: 0, bank: 0, quat };
  };
  // What the camera goes round: the car (or the track by it), or the free pivot. Following, it is turned with the car's
  // pitch too (eased, at most ~57°: round 6 — down a 45° slope a camera kept level behind the car was behind the
  // lip, which hid the car).
  const tilt = useRef(0);
  const alongTrack = mode === 'free' || follow === 'track';
  const pivot = (): Pose | null => {
    if (mode === 'locked') return lockedPose() ?? followPose();
    let p = mode === 'free' ? trackAt(freeAt ?? carDistance()) : followPose();
    if (p && mode !== 'free' && follow === 'track' && trackAhead !== 0) {
      // Panned along the track: the followed point moved by the track's own move and turn over that distance.
      const d = carDistance(), a = trackAt(d), b = trackAt(Math.max(0, Math.min(length, d + trackAhead)));
      if (a && b) p = { ...p, pos: p.pos.clone().add(b.pos).sub(a.pos), heading: p.heading + b.heading - a.heading };
    }
    return p ? { ...p, tilt: mode === 'free' ? 0 : tilt.current } : null;
  };
  // Views are kept in the pivot's own frame (turned with its heading and tilt; locked, with the part's whole turn).
  const toWorld = (p: Pose, v: THREE.Vector3) => (p.quat ? v.clone().applyQuaternion(p.quat).add(p.pos) : v.clone().applyAxisAngle(ACROSS, p.tilt ?? 0).applyAxisAngle(UP, p.heading).add(p.pos));
  const toLocal = (p: Pose, v: THREE.Vector3) => (p.quat ? v.clone().sub(p.pos).applyQuaternion(p.quat.clone().invert()) : v.clone().sub(p.pos).applyAxisAngle(UP, -p.heading).applyAxisAngle(ACROSS, -(p.tilt ?? 0)));
  const local = (p: Pose, v: View): View => ({ pos: toLocal(p, v.pos), target: toLocal(p, v.target), height: v.height, ...(v.rect ? { rect: v.rect } : {}) });
  const world = (p: Pose, v: View): View => ({ pos: toWorld(p, v.pos), target: toWorld(p, v.target), height: v.height, ...(v.rect ? { rect: v.rect } : {}) });
  // (Round 20: a view kept with its canvas's size, shown at its scale on screen in this canvas as it is now.)
  const here = (v: View): View => onScreen(v, rectOf(), cam.up) as View;
  const view = (pos: THREE.Vector3, target: THREE.Vector3): View => ({ pos, target, height: 2 * pos.distanceTo(target) * TAN_HALF_45 });
  const home = (): View => (mode === 'chase'
    ? view(new THREE.Vector3(0, size * 0.9, -size * 2.2), new THREE.Vector3(0, size * 0.25, 0))
    : mode === 'locked'
      // Locked: the frame from behind and above as chase, fitted; a hub from its outboard front quarter (Iso), fitted to its wheel.
      ? (lockTo === 'frame' ? fitted(new THREE.Vector3(0, 0.9, -2.2).normalize()) : fitted(isoOutboard()))
      : view(new THREE.Vector3(size * 2.2, size * 2.4, -size * 3.2), new THREE.Vector3()));
  // A standard view round the pivot (the Vehicle view's directions, in the followed frame: Z forward, X left), or
  // fit (the direction kept): fitted to the car as the Vehicle view fits it (its sphere × 1.15 filling the view's
  // narrower side), aimed at the sphere's middle.
  // (Locked: the frame's sphere in its own coordinates, or a hub's wheel round its center.)
  const sphereNow = (): { center: THREE.Vector3; radius: number } | null =>
    (mode !== 'locked' ? fitSphere : lockTo === 'frame' ? frameSphere
      : { center: new THREE.Vector3(), radius: isHub ? hubRadius * 1.6 : Math.max(200, partReach.current * 1.4) });
  const fitted = (dir: THREE.Vector3): View => {
    const sp = sphereNow();
    const at = sp ? sp.center.clone() : new THREE.Vector3(0, size * 0.2, 0);
    const r = (sp?.radius ?? size * 0.5) * 1.15;
    const half = Math.atan(Math.tan(Math.PI / 8) * Math.min(1, vw / Math.max(1, vh)));
    return view(at.clone().addScaledVector(dir, r / Math.sin(half)), at);
  };
  const dirOf = (n: ViewName) => {
    const v = VIEWS[n];
    return new THREE.Vector3(Math.sin(v.polar) * Math.sin(v.azimuth), Math.cos(v.polar), Math.sin(v.polar) * Math.cos(v.azimuth));
  };
  // A right hub's outboard side is −X: its Iso mirrored.
  const isoOutboard = () => { const d = dirOf('iso'); if (lockTo.startsWith('FR') || lockTo.startsWith('RR')) d.x = -d.x; return d; };
  const standard = (asked: ViewName | 'fit', p: Pose): View => {
    if (asked !== 'fit') return fitted(dirOf(asked));
    const now = local(p, current());
    return fitted(now.pos.clone().sub(now.target).normalize());
  };
  // The camera now, and showing a view with this camera (its direction; its scale as a distance or a zoom).
  const current = (): View => ({ pos: cam.position.clone(), target: controls.current!.target.clone(), height: viewHeight(cam, cam.position, controls.current!.target, vh), rect: rectOf() });
  const show = (v0: View) => {
    const v = here(v0);
    const c = controls.current!;
    const at = placeFor(v, cam, vh, reach);
    cam.position.copy(at.pos);
    if (at.zoom) { (cam as THREE.OrthographicCamera).zoom = at.zoom; (cam as THREE.OrthographicCamera).updateProjectionMatrix(); }
    c.target.copy(v.target);
    c.update();
  };
  // A sweep under way: from a view (in the pivot's frame) to this camera's own.
  // Its progress goes by frame time capped at 50 ms a frame, so a stalled frame slows it rather than jumping.
  const anim = useRef<{ from: View; dest: View; u: number } | null>(null);
  // Following several cars (between): the camera drawn back by this factor so they all stay in view — over the scale
  // the user left it at, which is what scrolling changes (eased, so it widens and closes smoothly as they part).
  const fitK = useRef(1);
  const fit = (delta: number) => {
    const c = controls.current!;
    const apart = spread();
    if (!apart && fitK.current === 1) return;
    const off = cam.position.clone().sub(c.target);
    const o = cam as THREE.OrthographicCamera;
    // The user's scale: the distance (or zoom) without the fit.
    const base = ortho ? o.zoom * fitK.current : off.length() / fitK.current;
    // What sees all of them, with a car's size to spare: the visible height (orthographic) or distance (45° view).
    const span = apart + size * 1.2;
    const want = apart ? Math.max(1, ortho ? base / (vh / span) : span / 2 / TAN_HALF_45 / Math.max(base, 1)) : 1;
    const k = fitK.current + (want - fitK.current) * Math.min(1, delta / 0.4);
    fitK.current = Math.abs(k - 1) < 1e-3 && !apart ? 1 : k;
    if (ortho) { o.zoom = base / fitK.current; o.updateProjectionMatrix(); }
    else cam.position.copy(c.target).add(off.setLength(base * fitK.current));
    c.update();
  };
  const opened = useRef(false);
  const lastMode = useRef(mode);
  const lastFollow = useRef(follow);
  const sweepTo = (dest: View) => {
    const c = controls.current;
    const p = pivot();
    if (!c || !p) return;
    anim.current = { from: local(p, current()), dest, u: 0 };
    c.enabled = false;
  };
  // Opening: start from the last view's camera around the car (same scale), then sweep to this camera's own.
  // Changing to chase (or what it follows): sweep to where that camera was left (or its default).
  // Changing to free: unlock where the camera is (its pivot: the track where the car is now).
  useEffect(() => {
    const c = controls.current, car = carPose();
    if (!active) { opened.current = false; anim.current = null; if (c) c.enabled = true; return; }
    if (!c) return;
    const switchedToFree = opened.current && mode === 'free' && lastMode.current !== 'free';
    // (A pan along the track is from the car it follows: undone when what's followed changes.)
    if (lastMode.current !== mode || lastFollow.current !== follow) trackAhead = 0;
    // (Locked: find the part again, and take a hub's turn against the frame's from now.)
    lockObj.current = null; hubRef.current = null;
    lastMode.current = mode;
    lastFollow.current = follow;
    if (switchedToFree) {
      anim.current = null; c.enabled = true;
      freeAt = carDistance();
      prev.current = pivot();
      return;
    }
    if (mode === 'free' && freeAt === null) freeAt = carDistance();
    if (!opened.current) {
      opened.current = true;
      const last = car ? lastAroundCar() : null;
      const p = pivot(), h = home();
      if (last) show(last);
      else if (p) show(world(p, h));
    }
    prev.current = pivot();
    const mem = recallView(key);
    sweepTo(mem ? { pos: mem.pos, target: mem.target, height: mem.height ?? view(mem.pos, mem.target).height } : home());
  }, [mode, follow, focus, active, lockTo]); // eslint-disable-line react-hooks/exhaustive-deps
  // Round 39, T2: the window sized, or another layout: the same picture, larger or smaller with it.
  const drawnAt = useRef({ width: vw, height: vh });
  useLayoutEffect(() => {
    const was = drawnAt.current, c = controls.current;
    drawnAt.current = { width: vw, height: vh };
    if (!c || !active || !opened.current || anim.current || Math.min(was.width, was.height, vw, vh) < 2) return;
    const k = resized(was, drawnAt.current), o = cam as THREE.OrthographicCamera;
    if (ortho) { o.zoom *= k.zoom; o.updateProjectionMatrix(); } else cam.position.sub(c.target).multiplyScalar(k.distance).add(c.target);
    c.update();
  }, [vw, vh]); // eslint-disable-line react-hooks/exhaustive-deps
  // The button clicked again: back to the default (free: back to the car).
  const firstReset = useRef(resetKey);
  useEffect(() => {
    if (resetKey === firstReset.current) return;
    if (mode === 'free') { const c = controls.current, p0 = pivot(); freeAt = carDistance(); const p1 = pivot(); if (c && p0 && p1) { prev.current = p1; cam.position.copy(toWorld(p1, toLocal(p0, cam.position))); c.target.copy(toWorld(p1, toLocal(p0, c.target))); } }
    trackAhead = 0;
    sweepTo(home());
  }, [resetKey]); // eslint-disable-line react-hooks/exhaustive-deps
  // A view button (or Fit): sweep to that view round the car (free: round its pivot), the pan undone.
  const firstView = useRef(viewRequest.n);
  useEffect(() => {
    if (viewRequest.n === firstView.current || !active) return;
    trackAhead = 0;
    const p = pivot();
    if (p) sweepTo(standard(viewRequest.view, p));
  }, [viewRequest.n]); // eslint-disable-line react-hooks/exhaustive-deps

  // Free, and chase following the track: right-drag (or Shift + drag) slides the pivot along the track, like grabbing
  // the ground (free: where it stands; chase: how far from the car), and the rest of the drag pans across the screen.
  // (Chase following the car pans with the orbit controls' own right-drag, carried in the car's frame.)
  useEffect(() => {
    if (!alongTrack || !active) return;
    const el = gl.domElement;
    let last: { x: number; y: number } | null = null;
    const toPx = (v: THREE.Vector3, r: DOMRect) => { const q = v.clone().project(cam); return new THREE.Vector2(((q.x + 1) / 2) * r.width, ((1 - q.y) / 2) * r.height); };
    const down = (e: PointerEvent) => {
      if (e.button !== 2 && !(e.button === 0 && e.shiftKey)) return;
      e.preventDefault(); e.stopPropagation();
      last = { x: e.clientX, y: e.clientY };
      el.setPointerCapture(e.pointerId);
    };
    const move = (e: PointerEvent) => {
      if (!last) return;
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      last = { x: e.clientX, y: e.clientY };
      const free = mode === 'free';
      const car = free ? 0 : carDistance();
      const d0 = free ? freeAt ?? 0 : Math.max(0, Math.min(length, car + trackAhead));
      const a = trackAt(d0), c = controls.current;
      if (!a || !c) return;
      const r = el.getBoundingClientRect();
      // The track's directions on screen at what the camera looks at (pixels per metre): along it and across it (to the left).
      const heading = a.heading;
      const T =new THREE.Vector3(Math.sin(heading), 0, Math.cos(heading)), N = new THREE.Vector3(Math.cos(heading), 0, -Math.sin(heading));
      const perM = (w: THREE.Vector3) => toPx(c.target.clone().addScaledVector(w, 500), r).sub(toPx(c.target.clone().addScaledVector(w, -500), r));
      const vT = perM(T), vN = perM(N);
      const det = vT.x * vN.y - vT.y * vN.x;
      let da = 0, dn = 0, rx = dx, ry = dy;
      if (vT.lengthSq() >= 4 && vN.lengthSq() >= 4 && Math.abs(det) > 0.2 * vT.length() * vN.length()) {
        // Grab the ground: the point under the cursor follows it (the pivot moves the other way), along and across the track.
        da = -(dx * vN.y - dy * vN.x) / det;
        dn = -(vT.x * dy - vT.y * dx) / det;
        rx = 0; ry = 0;
      } else if (vT.lengthSq() >= 4) {
        // The ground seen edge-on (a side view): along the track as it shows, the rest of the drag pans in the screen's plane.
        const k = (dx * vT.x + dy * vT.y) / vT.lengthSq();
        da = -k; rx = dx - k * vT.x; ry = dy - k * vT.y;
      }
      const step = Math.max(-5, Math.min(5, da)); // at most 5 m per move
      const d1 = Math.max(0, Math.min(length, d0 + step));
      if (free) freeAt = d1; else trackAhead = d1 - car;
      const shift = N.clone().multiplyScalar(Math.max(-5, Math.min(5, dn)) * 1000);
      if (rx * rx + ry * ry > 1e-6) {
        const perPx = viewHeight(cam, cam.position, c.target, vh) / Math.max(1, r.height);
        const right = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 0), upv = new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld, 1);
        shift.add(right.multiplyScalar(-rx * perPx)).add(upv.multiplyScalar(ry * perPx));
      }
      if (shift.lengthSq() < 1e-6) return;
      cam.position.add(shift);
      c.target.add(shift);
      c.update();
    };
    const up = (e: PointerEvent) => { if (last) { last = null; try { el.releasePointerCapture(e.pointerId); } catch { /* gone */ } } };
    const menu = (e: Event) => e.preventDefault();
    el.addEventListener('pointerdown', down, { capture: true });
    el.addEventListener('pointermove', move);
    el.addEventListener('pointerup', up);
    el.addEventListener('contextmenu', menu);
    return () => {
      el.removeEventListener('pointerdown', down, { capture: true });
      el.removeEventListener('pointermove', move);
      el.removeEventListener('pointerup', up);
      el.removeEventListener('contextmenu', menu);
    };
  }, [mode, alongTrack, active, gl, cam, trackAt, length, carDistance, vh]); // eslint-disable-line react-hooks/exhaustive-deps

  // Dev only: lets automated UI checks read the camera (window.__courseCam).
  useEffect(() => {
    if (!import.meta.env.DEV) return;
    const w = window as unknown as { __courseCam?: () => unknown; __partOnScreen?: (key: string) => number[] | null };
    // (Where on the canvas, in pixels, a part's first line is: halfway along it, to click it.)
    w.__partOnScreen = (key) => {
      const o = scene.getObjectByName(`part:${key}`);
      const pts = o?.userData.pts as { x: number; y: number; z: number }[] | undefined;
      if (!o || !pts || pts.length < 2) return null;
      o.updateWorldMatrix(true, false);
      const a = new THREE.Vector3(pts[0]!.x, pts[0]!.y, pts[0]!.z), b = new THREE.Vector3(pts[pts.length - 1]!.x, pts[pts.length - 1]!.y, pts[pts.length - 1]!.z);
      const s = a.add(b).multiplyScalar(0.5).applyMatrix4(o.matrixWorld).project(cam);
      const r = gl.domElement.getBoundingClientRect();
      return [r.left + (s.x + 1) / 2 * r.width, r.top + (1 - s.y) / 2 * r.height];
    };
    w.__courseCam = () => ({ pos: cam.position.toArray(), target: controls.current?.target.toArray(), car: carPose()?.pos.toArray(), freeAt, trackAhead, anim: !!anim.current, ortho, height: controls.current ? current().height : null,
      // (Locked: the camera in the part's frame, and the part's place on screen: both still while the car moves.)
      ...(() => { const p = mode === 'locked' ? lockedPose() : null; if (!p) return {}; const s = p.pos.clone().project(cam); return { partLocal: toLocal(p, cam.position).toArray(), partScreen: [s.x, s.y], up: cam.up.toArray() }; })() });
  });
  const inv = useMemo(() => new THREE.Matrix4(), []);
  // The last view's camera around the car (the same scale), as a view here.
  const lastAroundCar = (): View | null => {
    const car = carPose();
    const last = car ? lastCamera((v) => v.applyMatrix4(carMatrix(car, groundY))) : null;
    return last ? { pos: last.pos, target: last.target, height: last.height ?? 2 * last.pos.distanceTo(last.target) * TAN_HALF_45, ...(last.rect ? { rect: last.rect } : {}) } : null;
  };
  useFrame((_, delta) => {
    const c = controls.current;
    if (!c) return;
    // Still drawn under the view now shown (fading out): follow its camera around the car.
    if (!active) {
      cam.up.copy(UP);
      const last = isLeaving(SLOT) ? lastAroundCar() : null;
      if (last) show(last);
      return;
    }
    {
      const w = mode === 'free' ? 0 : followPose()?.world ?? 0;
      tilt.current += (Math.max(-1, Math.min(1, w)) - tilt.current) * Math.min(1, delta / 0.3);
    }
    const p = pivot();
    if (!p) return;
    const a = anim.current;
    // The camera's "up": locked, the part's own (so it rolls and pitches with it: the part stays still on screen); else
    // the world's. Eased while a sweep turns it from one to the other.
    const wantUp = p.quat ? UP.clone().applyQuaternion(p.quat) : UP;
    if (a) cam.up.lerp(wantUp, Math.min(1, delta / 0.25)).normalize();
    else cam.up.copy(wantUp);
    if (a) {
      // Sweep: the target slides across, the camera orbits round it, the scale eases (log); the view fades in with it.
      a.u = Math.min(1, a.u + sweepStep(delta));
      fitK.current = 1;
      show(between(here(world(p, a.from)), here(world(p, a.dest)), ease(a.u)) as View);
      fadeIn(SLOT, a.u);
      if (a.u >= 1) { anim.current = null; c.enabled = true; }
    } else {
      if (opened.current) fadeIn(SLOT, 1);
      // Carry the camera: move by the pivot's move, turn by its turn about it.
      const pr = prev.current ?? p;
      cam.position.copy(toWorld(p, toLocal(pr, cam.position)));
      c.target.copy(toWorld(p, toLocal(pr, c.target)));
      c.update();
      if (mode === 'chase') fit(delta);
    }
    // Never under the road (round 6: down a steep slope the camera, carried level behind the car, went into the hill
    // behind it and the road hid the car), while it looks from above: orbited below the car (its frame's horizon),
    // it goes under on purpose (the road is drawn from above only, so the car is seen through it). Only looking down by
    // more than 5°: a level view (Front, Outboard…) stays level (lifted, it looked down at the car).
    const off = toLocal(p, cam.position).sub(toLocal(p, c.target));
    const above = off.y > off.length() * Math.sin((5 * Math.PI) / 180);
    // (Locked rides with its part: nothing moves the camera off it.)
    if (!ortho && above && mode !== 'locked') {
      const ry = roadUnder(cam.position);
      if (ry !== null && cam.position.y < ry + size * 0.25) { cam.position.y = ry + size * 0.25; c.update(); }
    }
    prev.current = { ...p, pos: p.pos.clone(), ...(p.quat ? { quat: p.quat.clone() } : {}) };
    // Remember this camera (in its own frame; mid-sweep, where it is heading) and the camera around the car
    // now (the next view opened starts there).
    const car = carPose();
    if (car && opened.current) {
      inv.copy(carMatrix(car, groundY)).invert();
      const now = current();
      rememberView(key, now, (v) => v.applyMatrix4(inv), anim.current ? anim.current.dest : local(p, now));
    }
  });
  // Middle-drag up zooms out, as in the other views (round 15, Q21).
  useEffect(() => (controls.current ? dragUpZoomsOut(controls.current as unknown as DollyControls, gl.domElement) : undefined), [cam, gl]);
  // The wheel and a touchpad pinch zoom by their size (round 22, W5), heard where the controls listen, before them.
  const connected = useThree((st) => st.events.connected) as HTMLElement | null | undefined;
  useEffect(() => (controls.current ? wheelZoomsBySize(controls.current as unknown as WheelControls, connected ?? gl.domElement) : undefined), [cam, gl, connected]);
  // (Panning: the controls' own following the car — the carry above keeps it in the car's frame; along the track, the drag above.)
  return <OrbitControls ref={controls as never} makeDefault enableDamping={false} enablePan={!alongTrack}
    maxDistance={size * 40} minDistance={size * 0.3} minZoom={vh / (size * 60)} maxZoom={vh / (size * 0.4)} />;
}

/** What `dragUpZoomsOut` uses of the orbit controls (three-stdlib's, through drei). */
export interface DollyControls {
  mouseButtons: { MIDDLE: number };
  enabled: boolean;
  enableZoom: boolean;
  dollyIn(scale?: number): void;
  dollyOut(scale?: number): void;
}
/**
 * Round 15, Q21: middle-drag up zooms out here too, as in the other views (the orbit controls zoom in, and have no
 * setting for it: their drag zoom is inside them, and a negative zoom speed would turn the wheel round as well). The
 * middle button is taken off them and each move of a middle-drag takes their own zoom step (one per move, as theirs),
 * the other way round — so the same speed. `el` the canvas; `win` where the moves are heard. Returns the undo.
 */
export function dragUpZoomsOut(c: DollyControls, el: EventTarget, win: EventTarget = window): () => void {
  c.mouseButtons.MIDDLE = -1;
  let last: number | null = null;
  const down = (e: Event) => { const p = e as PointerEvent; if (p.button === 1 && c.enabled && c.enableZoom) last = p.clientY; };
  const move = (e: Event) => {
    if (last === null) return;
    const y = (e as PointerEvent).clientY, dy = y - last;
    last = y;
    if (dy < 0) c.dollyOut(); else if (dy > 0) c.dollyIn();
  };
  const up = (e: Event) => { if ((e as PointerEvent).button === 1) last = null; };
  el.addEventListener('pointerdown', down);
  win.addEventListener('pointermove', move);
  win.addEventListener('pointerup', up);
  return () => { el.removeEventListener('pointerdown', down); win.removeEventListener('pointermove', move); win.removeEventListener('pointerup', up); };
}

/**
 * Round 22, W5 (user: "now tests tab dynamic perspective moves way too sensitive"): how much one wheel event zooms
 * in (> 1) or out (< 1). The orbit controls took a 5 % step for every event, however small: right for a mouse
 * notch (one event of about 100 px), far too much for a touchpad, which sends a swipe as dozens of small events.
 * The page can't tell the two apart, so each event counts by its size: 100 px (or more) the controls' one step,
 * less a share of it. With Ctrl held it is a touchpad pinch, taken by the fingers' spread (`pinchScale`, as in the
 * other views). (Lines, as some mice send: a notch of 3 lines is 100 px; pages: 800 px.)
 */
export function wheelZoomFactor(e: { deltaY: number; deltaMode: number; ctrlKey: boolean }, zoomSpeed = 1): number {
  if (e.ctrlKey) return pinchScale(e.deltaY, e.deltaMode);
  const px = e.deltaMode === 1 ? (e.deltaY * 100) / 3 : e.deltaMode === 2 ? e.deltaY * 800 : e.deltaY;
  return Math.pow(0.95, Math.sign(px) * Math.min(Math.abs(px) / 100, 1) * zoomSpeed);
}
/** What `wheelZoomsBySize` uses of the orbit controls. */
export interface WheelControls { enabled: boolean; enableZoom: boolean; zoomSpeed: number; dollyIn(scale?: number): void }
/**
 * The wheel on `el` (where the orbit controls listen) zooms by `wheelZoomFactor`; the controls' own wheel zoom
 * never sees it (taken in the capture phase, before their listener). Returns the undo.
 */
export function wheelZoomsBySize(c: WheelControls, el: EventTarget): () => void {
  const wheel = (ev: Event) => {
    if (!c.enabled || !c.enableZoom) return;
    const e = ev as WheelEvent;
    e.preventDefault();
    e.stopImmediatePropagation();
    const k = wheelZoomFactor(e, c.zoomSpeed);
    if (k !== 1) c.dollyIn(1 / k);
  };
  el.addEventListener('wheel', wheel, { capture: true, passive: false });
  return () => el.removeEventListener('wheel', wheel, { capture: true });
}

export function CourseViewport({ model, test, ghosts = [], active = true, mainLabel = 'Current', tags, mainHidden = false }: {
  model: VehicleModel | null; test: TestDesign | null; ghosts?: { id?: string; frames: PlaybackFrame[]; color: string; label: string; wheelbase?: number; model?: VehicleModel | null }[]; active?: boolean;
  /** Round 15, Q6: every car drawn, this one first, for their number flags and the hover (with two or more). */
  tags?: CarTag[] | undefined;
  /** Round 15: the driven car hidden (its 👁 in Results): the camera still follows it. */
  mainHidden?: boolean;
  /** The car driven (Results, L5e: the first of the cars compared — the current design, or a snapshot when that's unticked). */
  mainLabel?: string;
}) {
  const tv = useTestView();
  // Round 10, L5d: with other cars on the course, the one in focus (or the middle of them all).
  const focus = focusIn(tv.focus, ghosts.map((g) => g.label));
  const ghostKey = ghosts.map((g) => g.label).join('|');
  // Only the frames (not the playback time: that is read each frame, so the view doesn't re-render per tick).
  const pbFrames = usePlayback((st) => st.frames), pbTest = usePlayback((st) => st.testId);
  const [resetKey, setResetKey] = useState(0);
  const [viewRequest, setViewRequest] = useState<CourseViewRequest>({ n: 0, view: 'fit' });
  const askView = (view: ViewName | 'fit') => setViewRequest((r) => ({ n: r.n + 1, view }));
  const segs = useMemo(() => (test ? test.segments.map((sg) => segmentSpec(sg, test)) : []), [test]);
  const points = useMemo(() => course(segs), [segs]);
  const segStart = useMemo(() => { const o: number[] = []; segs.reduce((a, sg) => { o.push(a); return a + sg.distance; }, 0); return o; }, [segs]);
  // The car's overall width (track + tire): where the run's own measure of it can't be had.
  const corners = useApp((st) => st.corners), geom = useApp((st) => st.geom);
  const dims = useMemo(() => {
    const d = mergedCorners(useApp.getState())[rootOf('FL', useApp.getState().links)];
    const halfTrack = Math.abs(d.geom.points.wheelCenter[0].value) / 1000;
    const tire = overallTireWidth(d.geom) / 1000;
    return { width: 2 * halfTrack + tire, track: 2 * halfTrack * 1000 };
  }, [corners, geom]);
  const frames = useMemo(() => (pbTest === test?.id ? pbFrames : []), [pbTest, pbFrames, test?.id]);
  // Round 13, O3: the planned line (least curvature within the track less the car's width) for the car as a run measures it.
  const carWidth = useMemo(() => {
    try { return carWidthOf(buildVehicleProblem(useApp.getState()).problem) ?? dims.width; } catch { return dims.width; }
  }, [dims.width]);
  // Round 13, O1: the track's width that counts (the course type, else the segment's own). O9: else the Off the line lane
  // as the run takes it (a share of the car's width) — the edges the driver and the check judge by, not a view setting.
  const halfWidth = useMemo(() => {
    const widths = test ? runTrackWidths(test, carWidth) : [];
    return (seg: number) => (widths[seg] ?? carWidth * 2) / 2;
  }, [test, carWidth]);
  // Round 13, O5: the line as the test's last run drove it (its variant, and each segment's gentler line where it took one).
  const runSegs = useRun((st) => (test ? st.results[test.id]?.result.segments : undefined));
  const planned = useMemo(() => {
    if (!tv.showLine || !test || !usesLine(test) || !segs.length || !points.length) return { center: [], edges: [], track: [] };
    const ran = runSegs && runSegs.length === segs.length ? runSegs : undefined;
    const variant = LINE_VARIANTS[ran?.[0]?.lineVariant ?? 0]?.o ?? {};
    const line = plannedLine(segs, { carWidth, ...variant, ...(ran ? { shares: ran.map((s) => LINE_SHARES[s.lineLevel ?? 0] ?? LINE_SHARES[0]!) } : {}) });
    // Round 13, O8b: the car's center on the line, and its two edges (half the car's width either side, across the road).
    // … and the track's edges the run judges by (the course type's width, else the Off the line lane as a share of the car).
    const out: [number, number, number][] = [], left: [number, number, number][] = [], right: [number, number, number][] = [];
    const tl: [number, number, number][] = [], tr: [number, number, number][] = [];
    const lists = [out, left, right, tl, tr], under: { segment: number; s: number; lateral: number }[] = [];
    let j = 0;
    for (let i = 0; i < line.n.length; i++) {
      const d = line.total[i]!;
      while (j + 1 < points.length - 1 && points[j + 1]!.total <= d) j++;
      const a = points[j]!, b = points[Math.min(points.length - 1, j + 1)]!;
      const u = b.total > a.total ? Math.min(1, Math.max(0, (d - a.total) / (b.total - a.total))) : 0;
      const L = (p: number, q: number) => p + (q - p) * u;
      // Placed on the road as its surface is drawn (across at the line's offset, the bank and the road's bumps under it).
      const bank = L(a.bank, b.bank);
      const at = { ...a, x: L(a.x, b.x), y: L(a.y, b.y), z: L(a.z, b.z), heading: L(a.heading, b.heading), bank, s: L(a.s, b.s), total: d };
      const place = (lat: number): [number, number, number] => {
        under.push({ segment: at.segment, s: at.s, lateral: lat });
        const v = toScene(at.x - lat * Math.sin(at.heading), at.y + lat * Math.cos(at.heading), at.z - lat * Math.sin(bank));
        return [v.x, v.y + 30, v.z];
      };
      out.push(place(line.n[i]!));
      left.push(place(line.n[i]! + carWidth / 2));
      right.push(place(line.n[i]! - carWidth / 2));
      const half = halfWidth(line.segment[i]!);
      tl.push(place(half)); tr.push(place(-half));
    }
    courseRoadHeights(segs, under).forEach((h, k) => { const l = lists[k % 5]!; l[Math.floor(k / 5)]![1] += h; });
    return { center: out, edges: [left, right], track: [tl, tr] };
  }, [tv.showLine, test, segs, points, carWidth, runSegs, halfWidth]);
  // The pose now (playback time), shared by the car and the camera; at the start before Play.
  // No test chosen (no course): the car stands at the origin, so the cameras still have it to go round.
  const drawnHeave = useRef<Drawn | undefined>(undefined);
  const poseOf = useMemo(() => (onCenter: boolean): Pose => {
    const at = poseAt(points, segStart, frames, usePlayback.getState().t, onCenter, drawnHeave.current);
    if (at) return at;
    const p0 = points[0];
    return p0 ? { pos: toScene(p0.x, p0.y, p0.z), heading: p0.heading, grade: p0.grade, bank: p0.bank } : { pos: new THREE.Vector3(), heading: 0, grade: 0, bank: 0 };
  }, [points, segStart, frames]);
  const poseNow = useMemo(() => () => poseOf(false), [poseOf]);
  // The car's distance from the start now (m), and a point of the track's center line at a distance (the free pivot).
  const distanceOf = useMemo(() => (fs: PlaybackFrame[], wheelbase: number) => {
    if (!fs.length) return 0;
    const t = usePlayback.getState().t;
    let lo = 0, hi = fs.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (fs[m]!.t <= t) lo = m; else hi = m - 1; }
    const f = fs[lo]!;
    // (The middle of the car, as chase follows: half a wheelbase behind the front axle.)
    return Math.max(0, (segStart[f.segment] ?? 0) + f.s - wheelbase / 2000);
  }, [segStart]);
  // (Of the car in focus — L5d: or the middle of them all.)
  const carDistance = useMemo(() => () => {
    const own = distanceOf(frames, model?.wheelbase ?? 1550);
    if (focus === 'current' || !ghosts.length) return own;
    const ds = ghosts.map((g) => distanceOf(g.frames, g.wheelbase ?? model?.wheelbase ?? 1550));
    if (focus === 'between') return [own, ...ds].reduce((a, b) => a + b, 0) / (ds.length + 1);
    return ds[ghosts.findIndex((g) => g.label === focus)] ?? own;
  }, [frames, distanceOf, model?.wheelbase, focus, ghostKey]); // eslint-disable-line react-hooks/exhaustive-deps
  const length = points.length ? points[points.length - 1]!.total : 0;
  // The road's height under a scene point: the course's point nearest it (top view) within 80 m of the car.
  const roadUnder = useMemo(() => (at: THREE.Vector3): number | null => {
    if (!points.length) return null;
    const d = carDistance(), cx = at.z / 1000, cy = at.x / 1000;
    let best = Infinity, z: number | null = null;
    for (const q of points) {
      if (q.total < d - 80 || q.total > d + 80) continue;
      const e = (q.x - cx) ** 2 + (q.y - cy) ** 2;
      if (e < best) { best = e; z = q.z * 1000; }
    }
    return z;
  }, [points, carDistance]);
  const trackAt = useMemo(() => (d: number): Pose | null => {
    if (!points.length) return { pos: new THREE.Vector3(), heading: 0, grade: 0, bank: 0 };
    let seg = 0;
    while (seg + 1 < segStart.length && segStart[seg + 1]! <= d) seg++;
    const q = placeOnCourse(points, segStart, { segment: seg, s: d - (segStart[seg] ?? 0), grade: 0, bank: 0, handling: undefined });
    return { pos: toScene(q.x, q.y, q.z), heading: q.heading, grade: 0, bank: 0 };
  }, [points, segStart]);
  // Chase goes round the middle of the car (half a wheelbase behind the front axle, which the frames
  // place; in the car's own frame the front axle is at z = 0, the rear at −wheelbase), not its front axle.
  const halfBase = (model?.wheelbase ?? 1550) / 2;
  // Following a car: up and down with its body too (over a jump it leaves the road).
  const middleOf = (p: Pose, half: number): Pose => {
    const back = new THREE.Vector3(0, p.heave ?? 0, -half).applyEuler(new THREE.Euler(-p.grade, p.heading, -p.bank, 'YXZ'));
    return { ...p, pos: p.pos.clone().add(back) };
  };
  // (Read each frame by the camera: the ghosts' list is new every render, so these are too.)
  const others = ghosts.map((g) => ({ frames: g.frames, half: (g.wheelbase ?? model?.wheelbase ?? 1550) / 2 }));
  /** Each car's middle now: the current design's first, then the others (null: not on the course). */
  const carsNow = useMemo(() => (onCenter: boolean): (Pose | null)[] => {
    const t = usePlayback.getState().t;
    return [middleOf(poseOf(onCenter), halfBase), ...others.map((g) => { const p = poseAt(points, segStart, g.frames, t, onCenter); return p ? middleOf(p, g.half) : null; })];
  }, [poseOf, halfBase, others, points, segStart]); // eslint-disable-line react-hooks/exhaustive-deps
  const followPose = useMemo(() => () => {
    const cars = carsNow(tv.follow === 'track');
    if (focus === 'current') return cars[0]!;
    if (focus !== 'between') return cars[1 + ghosts.findIndex((g) => g.label === focus)] ?? cars[0]!;
    return middleOfCars(cars.filter((p): p is Pose => !!p)) ?? cars[0]!;
  }, [carsNow, tv.follow, focus, ghostKey]); // eslint-disable-line react-hooks/exhaustive-deps
  /** Between: how far apart the cars are (mm, the farthest two); else 0. */
  const spread = useMemo(() => () => {
    if (focus !== 'between') return 0;
    const on = carsNow(true).filter((p): p is Pose => !!p);
    let far = 0;
    for (let i = 0; i < on.length; i++) for (let j = i + 1; j < on.length; j++) far = Math.max(far, on[i]!.pos.distanceTo(on[j]!.pos));
    return far;
  }, [carsNow, focus]);
  // The track's middle and size, and the ground just below its lowest point.
  const extent = useMemo(() => {
    if (!points.length) return { center: new THREE.Vector3(), span: 20000, low: 0 };
    const xs = points.map((p) => p.x), ys = points.map((p) => p.y), zs = points.map((p) => p.z);
    const mid = (a: number[]) => (Math.min(...a) + Math.max(...a)) / 2;
    const span = Math.max(Math.max(...xs) - Math.min(...xs), Math.max(...ys) - Math.min(...ys), 20) * 1000;
    return { center: toScene(mid(xs), mid(ys), mid(zs)), span, low: Math.min(...zs) * 1000 };
  }, [points]);
  const groundOn = useApp((st) => st.visibility.ground);
  const bg = useMemo(() => getComputedStyle(document.documentElement).getPropertyValue('--viewport-bg').trim() || '#16191e', []);
  const pathLine = useMemo(() => points.map((p) => [p.y * 1000, p.z * 1000 + 15, p.x * 1000] as [number, number, number]), [points]);
  // The line driven, one piece per segment colored by its result (the worst of its frames).
  const driven = useMemo(() => {
    if (!points.length || !frames.length) return [];
    const rank = { pass: 0, warn: 1, fail: 2 } as Record<string, number>;
    const pieces: { pts: [number, number, number][]; sev: string }[] = [];
    for (const f of frames) {
      const q = placeOnCourse(points, segStart, f);
      const pt: [number, number, number] = [q.y * 1000, q.z * 1000 + 25, q.x * 1000];
      const last = pieces[pieces.length - 1];
      if (!last || (last as { seg?: number }).seg !== f.segment) {
        if (last) last.pts.push(pt); // join the pieces
        pieces.push(Object.assign({ pts: [pt], sev: f.severity }, { seg: f.segment }));
      } else {
        last.pts.push(pt);
        if ((rank[f.severity] ?? 0) > (rank[last.sev] ?? 0)) last.sev = f.severity;
      }
    }
    return pieces.filter((p) => p.pts.length > 1);
  }, [frames, points, segStart]);
  // Towing (M3f): back far enough to see over the trailer (its rear 1.15 × hitch to axle behind the ball).
  const towed = useMemo(() => {
    const f = frames.find((x) => x.world?.trailer);
    if (!f) return 0;
    const { hitch, size: ts } = f.world!.trailer!, p = f.world!.p;
    return (Math.hypot(hitch[0] - p[0], hitch[1] - p[1]) + 1.15 * ts.length) * 1000;
  }, [frames]);
  const size = Math.max(2500, (model?.wheelbase ?? 1550) * 1.6, towed * 0.8);
  // The quick views fit the car as the Vehicle view does: its sphere moved into the followed frame (the car's frame has
  // the front axle at z = 0 and the ground at groundY; the followed point is half a wheelbase back, on the road).
  const fitSphere = useMemo(() => {
    const t = vehicleTarget(model, false); // (no front arrow drawn here)
    if (!t || !model) return null;
    return { center: new THREE.Vector3(t.center.x, t.center.y - model.groundY, t.center.z + model.wheelbase / 2), radius: t.radius };
  }, [model]);
  // Locked to the frame: the same sphere in the frame's own coordinates (the vehicle frame); to a hub: its wheel's size.
  const frameSphere = useMemo(() => {
    const t = vehicleTarget(model, false);
    return t ? { center: new THREE.Vector3(t.center.x, t.center.y, t.center.z), radius: t.radius } : null;
  }, [model]);
  const lockTo: CourseLock = isLock(tv.lockTo) ? tv.lockTo : 'frame';
  const hubRadius = (lockTo !== 'frame' ? model?.corners[lockTo.split(':')[0] as CornerId]?.profile.radius : undefined) ?? 300;
  // Select on vehicle: the next click on a part of the car locks the camera to it (Esc or Cancel: no change).
  const [picking, setPicking] = useState(false);
  useEffect(() => { if (tv.camera !== 'locked' || !active) setPicking(false); }, [tv.camera, active]);
  useEffect(() => {
    if (!picking) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') setPicking(false); };
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [picking]);
  const pickPart = useMemo(() => (picking ? (key: string) => { setTestView({ lockTo: key }); setPicking(false); document.body.style.cursor = ''; } : undefined), [picking]);
  // Perspective (default) or orthographic, this view's own setting; an orthographic camera stands this far back (clear of the course).
  const projection = tv.projection === 'orthographic' ? 'orthographic' : 'perspective';
  const reach = extent.span * 1.5 + 100000;
  const gpu = useCanvasSettings();
  const tagRefs = useCarTagRefs();
  const flagsOn = useCarFlags((s) => s.on);
  const tagged = tags ? tags.map((c) => ({ ...c, box: carBox(c.main ? model : ghosts.find((g) => g.id === c.id)?.model) })) : [];
  return (
    <div className="viewport">
      {/* A logarithmic depth buffer: the road, the ground and the car stay apart from 10 mm to kilometres away. */}
      <Canvas key={`${projection}-${gpu.key}`} dpr={gpu.dpr} style={{ position: 'absolute', inset: 0 }} gl={{ logarithmicDepthBuffer: true, ...gpu.gl }} frameloop={active ? 'always' : 'never'}
        // (A thin line's clicks — picking a part — within 6 px of it.)
        raycaster={{ params: { Mesh: {}, Line: { threshold: 1 }, LOD: {}, Points: { threshold: 1 }, Sprite: {}, Line2: { threshold: 6 } } as THREE.RaycasterParameters }}>
        <color attach="background" args={[bg]} />
        {projection === 'orthographic'
          ? <OrthographicCamera makeDefault position={[0, size, -size * 2]} zoom={0.2} near={1} far={reach * 4} />
          : <PerspectiveCamera makeDefault position={[0, size, -size * 2]} fov={45} near={10} far={2e6} />}
        <ambientLight intensity={0.7} />
        <directionalLight position={[20000, 40000, 10000]} intensity={1.1} />
        {points.length > 1 && <Road points={points} segs={segs} halfWidth={halfWidth} />}
        {pathLine.length > 1 && <Line points={pathLine} color="#8a93a3" lineWidth={1.5} dashed dashSize={1500} gapSize={1000} />}
        {planned.center.length > 1 && <Line points={planned.center} color="#c77dff" lineWidth={2} />}
        {planned.edges.map((e, i) => e.length > 1 && <Line key={i} points={e} color="#c77dff" lineWidth={1} dashed dashSize={600} gapSize={400} />)}
        {planned.track.map((e, i) => e.length > 1 && <Line key={`t${i}`} points={e} color="#e6e9ef" lineWidth={1.5} />)}
        {driven.map((p, i) => <Line key={i} points={p.pts} color={SEV[p.sev] ?? '#ffffff'} lineWidth={2.5} />)}
        <CarOnCourse model={model} poseNow={poseNow} drawn={drawnHeave} pickPart={pickPart} frameRef={carRef(tagRefs.objs, tags?.find((t) => t.main)?.id ?? 'main')} hidden={mainHidden} />
        {/* Towing (round 11, M3f): the trailer from the run's world frames. */}
        {!mainHidden && <TrailerOnCourse frames={frames} />}
        {ghosts.map((g) => <GhostCar key={`${g.label}|${g.color}`} frames={g.frames} model={g.model} color={g.color} points={points} segStart={segStart} {...(g.id ? { frameRef: carRef(tagRefs.objs, g.id) } : {})} />)}
        {ghosts.map((g) => <TrailerOnCourse key={`t|${g.label}|${g.color}`} frames={g.frames} color={g.color} />)}
        {/* The ground just below the course's lowest point (it can't cut through the road), potholes included. */}
        {groundOn && <CourseGround center={extent.center} low={extent.low} span={extent.span} bg={bg} />}
        <RestWhenStill active={active} clock />
        <FadeRoot viewKey={SLOT} />
        <CourseCamera active={active} mode={tv.camera} follow={tv.follow} focus={focus} spread={spread} followPose={followPose} carPose={poseNow} carDistance={carDistance} trackAt={trackAt} roadUnder={roadUnder} length={length} groundY={model?.groundY ?? 0} size={size} reach={reach} resetKey={resetKey} viewRequest={viewRequest} fitSphere={fitSphere} lockTo={lockTo} frameSphere={frameSphere} hubRadius={hubRadius} />
        {tagged.length > 0 && <CarTagsSync cars={tagged} objs={tagRefs.objs} layer={tagRefs.layer} tip={tagRefs.tip} flags={flagsOn} />}
      </Canvas>
      {tagged.length > 0 && <CarTagsLayer cars={tagged} layer={tagRefs.layer} tip={tagRefs.tip} />}
      <GripKey model={model} />
      {ghosts.length > 0 && (
        // Compare: which car is which (each on its own run's clock, so apart where one is quicker).
        <div className="course-legend">
          <span><i style={{ background: '#e6edf3' }} />{mainLabel === 'Current' ? 'Current design' : mainLabel}</span>
          {ghosts.map((g) => <span key={g.label} title="See-through, driven by its own run: ahead or behind where its times differ"><i style={{ background: g.color, opacity: 0.8 }} />{g.label}</span>)}
        </div>
      )}
      <div className="course-controls">
      <div className="course-camera">
        <div className="cam-row">
        {(['chase', 'locked', 'free'] as const).map((c) => (
          <button key={c} className={`chip${tv.camera === c ? ' on' : ''}`}
            title={c === 'chase' ? 'Follow the car: drag to orbit all the way round, right-drag (or Shift + drag) to pan, scroll to zoom; the view buttons put the camera in front, to a side, on top, below\u2026 Click again to get back behind'
              : c === 'locked' ? 'Ride with a part of the car (Lock to: the frame, or a wheel\u2019s hub): the camera moves and turns with it, so it stays still on screen while the road and the rest of the car move round it. Drag to orbit, right-drag to pan, scroll to zoom. Click again to get back to its default view'
              : 'Unlock from the car where the camera is: drag to look round, right-drag (or Shift + drag) to slide along the track and across it, scroll to zoom. Click again to go back to the car'}
            onClick={() => { if (c === tv.camera) setResetKey((k) => k + 1); else setTestView({ camera: c }); }}>{c === 'chase' ? 'Chase' : c === 'locked' ? 'Locked' : 'Free'}</button>
        ))}
        </div>
        <div className="cam-row">
        <span className="muted small-text" title="What the locked camera rides with">Lock to</span>
        <select value={picking ? 'pick' : lockTo} disabled={tv.camera !== 'locked'}
          onChange={(e) => { if (e.target.value === 'pick') setPicking(true); else { setPicking(false); setTestView({ lockTo: e.target.value }); } }}
          title="What the locked camera rides with: the frame (the sprung body: its heave, roll and pitch), or a part you click on the car (an arm, a link, the tie rod, the coilover, the wheel and its upright…)">
          <option value="frame">Frame</option>
          {lockTo !== 'frame' && <option value={lockTo}>{lockLabel(lockTo)}</option>}
          <option value="pick">Select on vehicle…</option>
        </select>
        </div>
        <div className="cam-row">
        <span className="muted small-text" title={tv.camera === 'chase' ? 'What chase follows' : 'For the Chase camera only'}>Follow</span>
        {(['vehicle', 'track'] as const).map((f) => (
          <button key={f} className={`chip${tv.follow === f ? ' on' : ''}`} disabled={tv.camera !== 'chase'}
            title={tv.camera !== 'chase' ? `For the Chase camera only: the ${tv.camera === 'locked' ? 'Locked camera rides with the car' : 'Free camera stays where you put it'}. Press Chase to use it.` : f === 'vehicle' ? 'Follow the car itself; right-drag pans in the car\u2019s own frame (the camera keeps moving with it)' : 'Follow the point of the track\u2019s center line nearest the car (steadier: the car\u2019s wander off the line and its sideslip don\u2019t swing the view); right-drag slides the view along the track from the car, and across it'}
            onClick={() => setTestView({ follow: f })}>{f === 'vehicle' ? 'Vehicle' : 'Track'}</button>
        ))}
        </div>
        {ghosts.length > 0 && (
          // Round 10, L5d: which car chase goes round, or the middle of them (drawn back to see them all).
          <div className="cam-row">
          <span className="muted small-text" title="Which car chase goes round">Focus</span>
          {['current', ...ghosts.map((g) => g.label), 'between'].map((f) => (
            <button key={f} className={`chip${focus === f ? ' on' : ''}`} disabled={tv.camera !== 'chase'}
              title={f === 'current' ? (mainLabel === 'Current' ? 'The current design\u2019s car' : `${mainLabel}\u2019s car (drawn solid)`) : f === 'between' ? 'The middle of the cars, the camera drawn back to keep them all in view as they part (scroll still zooms)' : `${f}\u2019s car`}
              onClick={() => setTestView({ focus: f })}>{f === 'current' ? mainLabel : f === 'between' ? 'Between' : f}</button>
          ))}
          </div>
        )}
        <div className="cam-row">
        <button className={`chip${tv.showLine ? ' on' : ''}`} onClick={() => setTestView({ showLine: !tv.showLine })}
          title="The planned line (violet), which the car is planned and driven on with planned speeds: the least curvature within the track less the car's width, keeping the car's edges (dashed) at least 0.45 m (or 35 % of the room) inside the track's (white) — outside, apex, outside">Line</button>
        </div>
      </div>
      {/* The Vehicle view's quick views, round the car followed (free: round its pivot on the track). */}
      <div className="view-buttons">
        {(Object.keys(VIEWS) as ViewName[]).map((v) => (
          <button key={v} onClick={() => askView(v)} title={`${VIEWS[v].label}, round the ${tv.camera === 'free' ? 'pivot' : tv.camera === 'locked' ? lockLabel(lockTo) : tv.follow === 'track' ? 'track by the car' : 'car'} (the pan undone)`}>{VIEWS[v].label}</button>
        ))}
        <button className="toggle" onClick={() => setTestView({ projection: projection === 'orthographic' ? 'perspective' : 'orthographic' })} title="Toggle projection (this view only; the other views have their own)">
          {projection === 'orthographic' ? 'Ortho' : 'Persp'}
        </button>
        <button onClick={() => askView('fit')} title="Back to the car's middle at the default distance, looking from where the camera is (the pan undone)">⤢ Fit</button>
      </div>
      </div>
      {picking && (
        <div className="viewport-banner">
          Click a part of the car to lock the camera to it (the frame, an arm, a link, the tie rod, the coilover, a wheel…)
          <button className="banner-btn" onClick={() => setPicking(false)} title="Keep the lock as it was (Esc)">Cancel</button>
        </div>
      )}
    </div>
  );
}
