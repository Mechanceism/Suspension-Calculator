/**
 * Camera memory across the workspaces (Corner, Vehicle, Tests static / dynamic): each view keeps where its
 * camera was, and the last camera is kept in the vehicle's own frame, so the next view can start from the same
 * viewpoint around the car and sweep from there to where it was left (or to its default the first time).
 * Not saved with the project: it lasts while the page is open.
 */
import * as THREE from 'three';
import { isFront, isLeft, type CornerId } from '../../core/vehicle/vehicle';

/**
 * A camera: where it is, what it looks at, and how much it shows there (`height`: the visible height at the
 * target, mm). The height is what carries the scale from one view to the next, so an orthographic view
 * (scale = its zoom) and a perspective one (scale = its distance) hand over without a jump in size.
 */
export interface CamPose { pos: THREE.Vector3; target: THREE.Vector3; height?: number; rect?: ScreenRect }
/** Where a view's canvas is on the page (CSS px): its pixels set the scale on screen with `height`. */
export interface ScreenRect { left: number; top: number; width: number; height: number }

const views = new Map<string, CamPose>();
/** The last camera of any view, in the vehicle frame (mm; X left, Y up from the chassis datum, Z forward). */
let lastInVehicle: CamPose | null = null;
if (import.meta.env.DEV && typeof window !== 'undefined') (window as unknown as { __camMem?: unknown }).__camMem = () => ({ views: Object.fromEntries([...views].map(([k, v]) => [k, [v.pos.toArray().map(Math.round), v.target.toArray().map(Math.round), v.height && Math.round(v.height), v.rect && [v.rect.left, v.rect.top, v.rect.width, v.rect.height].map(Math.round)]])), last: lastInVehicle && [lastInVehicle.pos.toArray().map(Math.round), lastInVehicle.target.toArray().map(Math.round), lastInVehicle.height && Math.round(lastInVehicle.height), lastInVehicle.rect && [lastInVehicle.rect.left, lastInVehicle.rect.top, lastInVehicle.rect.width, lastInVehicle.rect.height].map(Math.round)] });

const extras = (p: CamPose) => ({ ...(p.height !== undefined ? { height: p.height } : {}), ...(p.rect ? { rect: { ...p.rect } } : {}) });
const copy = (p: CamPose): CamPose => ({ pos: p.pos.clone(), target: p.target.clone(), ...extras(p) });

/** `own`: the pose as the view keeps it, when not the scene's (a chase camera keeps it in the car's frame). */
export function rememberView(key: string, pose: CamPose, toVehicle: (v: THREE.Vector3) => THREE.Vector3, own?: CamPose): void {
  views.set(key, copy(own ?? pose));
  lastInVehicle = { pos: toVehicle(pose.pos.clone()), target: toVehicle(pose.target.clone()), ...extras(pose) };
}
export const recallView = (key: string): CamPose | null => { const p = views.get(key); return p ? copy(p) : null; };
/** The last camera mapped into a view's own frame (null on the first view shown). */
export function lastCamera(fromVehicle: (v: THREE.Vector3) => THREE.Vector3): CamPose | null {
  return lastInVehicle ? { pos: fromVehicle(lastInVehicle.pos.clone()), target: fromVehicle(lastInVehicle.target.clone()), ...extras(lastInVehicle) } : null;
}

/** Quite another place or size: its middle a quarter of the canvas away, or a third narrower or lower (or as much larger). */
const elsewhere = (a: ScreenRect, b: ScreenRect, dx: number, dy: number) => {
  const far = (d: number, x: number, y: number) => Math.abs(d) > 0.25 * Math.min(x, y), other = (x: number, y: number) => Math.min(x, y) < 0.67 * Math.max(x, y);
  return far(dx, a.width, b.width) || far(dy, a.height, b.height) || other(a.width, b.width) || other(a.height, b.height);
};
type Size = Pick<ScreenRect, 'width' | 'height'>;
/** How much larger a canvas is than another: by the smaller of height and width, a view wider than 4:3 counted by its height. */
export const grown = (from: Size, to: Size): number => {
  const room = (r: Size) => Math.max(1, Math.min(r.height, r.width * 0.75));
  return room(to) / room(from);
};
/**
 * Round 39, T2 (the user: changing layouts "can messup … the viewer zoom distance"): the canvas made larger or smaller
 * under a camera. What it looks at stays in the middle, drawn larger or smaller with the canvas, so the car fills as
 * much of the view as before, and a layout tried and left gives the same picture again. (An orthographic camera had
 * kept its scale: the car cut off in a small view, tiny in a large one; a perspective one went by the height alone.)
 * `zoom`: what an orthographic zoom is multiplied by; `distance`: a perspective camera's distance.
 */
export const resized = (from: Size, to: Size) => { const k = grown(from, to); return { zoom: k, distance: to.height / Math.max(1, from.height) / k }; };
const WORLD_UP = new THREE.Vector3(0, 1, 0);
/**
 * Round 20: a camera shown in a canvas of another size or place — the same scale on screen (mm a pixel) and each point
 * where it was on the page, so nothing jumps; the canvas shows more or less round it. The workspaces' panels under the
 * views differ (the Vehicle tab's is taller: 562 px of view against the Corner tab's 701 on a 900 px window), and a
 * camera handed over by its visible height alone was drawn 20 % smaller there, its middle 70 px higher — the car
 * jumped, then swept. `up`: the camera's up (the world's unless it rolls with a part). Looking straight along `up`
 * (Top, Bottom) only the scale is kept.
 *
 * Round 38: the view is a window, put anywhere at any size (each tab's own layout, or a window of its own on another
 * screen). In a quite different place or size the car would be off to a side: there it keeps its place in the canvas
 * instead, scaled with the canvas.
 */
export function onScreen(p: CamPose, rect: ScreenRect, up: THREE.Vector3 = WORLD_UP): CamPose {
  if (!p.rect || !p.height || !(p.rect.height > 0) || !(rect.height > 0)) return p;
  const mmPerPx = p.height / p.rect.height;
  // The page's pixels from the old canvas's middle to the new one's (y down the page).
  const dx = rect.left + rect.width / 2 - (p.rect.left + p.rect.width / 2);
  const dy = rect.top + rect.height / 2 - (p.rect.top + p.rect.height / 2);
  if (elsewhere(p.rect, rect, dx, dy)) {
    const scale = mmPerPx / grown(p.rect, rect);
    return { pos: p.pos.clone(), target: p.target.clone(), height: scale * rect.height, rect: { ...rect } };
  }
  const fwd = p.target.clone().sub(p.pos).normalize();
  const right = fwd.clone().cross(up);
  const shift = new THREE.Vector3();
  if (right.lengthSq() > 1e-10) {
    right.normalize();
    const camUp = right.clone().cross(fwd);
    shift.addScaledVector(right, dx * mmPerPx).addScaledVector(camUp, -dy * mmPerPx);
  }
  return { pos: p.pos.clone().add(shift), target: p.target.clone().add(shift), height: mmPerPx * rect.height, rect: { ...rect } };
}

type AnyCamera = THREE.Camera & { isOrthographicCamera?: boolean; zoom?: number; fov?: number };
const tanHalf = (cam: AnyCamera) => Math.tan(((cam.fov ?? 45) * Math.PI) / 360);

/** How much a camera shows at its target: orthographic, the view height ÷ zoom; perspective, 2 d tan(fov / 2). */
export function viewHeight(cam: AnyCamera, pos: THREE.Vector3, target: THREE.Vector3, viewportHeight: number): number {
  return cam.isOrthographicCamera ? viewportHeight / (cam.zoom || 1) : 2 * pos.distanceTo(target) * tanHalf(cam);
}

/**
 * Where to put this camera to show a pose: same direction to the target; perspective, at the distance that
 * shows its height; orthographic, the zoom that shows it (the distance only has to clear what's in view, at
 * least `orthoDistance`).
 */
export function placeFor(pose: CamPose, cam: AnyCamera, viewportHeight: number, orthoDistance = 0): { pos: THREE.Vector3; zoom?: number } {
  const dir = pose.pos.clone().sub(pose.target);
  const d0 = dir.length() || 1;
  dir.divideScalar(d0);
  if (!pose.height) return { pos: pose.pos.clone() };
  if (cam.isOrthographicCamera) return { pos: pose.target.clone().addScaledVector(dir, Math.max(d0, orthoDistance)), zoom: viewportHeight / pose.height };
  return { pos: pose.target.clone().addScaledVector(dir, pose.height / (2 * tanHalf(cam))) };
}

/**
 * The Corner view draws the active corner at its own axle (a rear corner Z + wheelbase from where it is on
 * the car), a right-hand one mirrored as it is on the car (user review 7: it used to show every corner as a
 * left one): to / from the vehicle frame.
 */
export function cornerFrame(id: CornerId, wheelbase: number) {
  const dz = isFront(id) ? 0 : -wheelbase;
  return {
    toVehicle: (v: THREE.Vector3) => v.set(v.x, v.y, v.z + dz),
    fromVehicle: (v: THREE.Vector3) => v.set(v.x, v.y, v.z - dz),
  };
}
export const sameFrame = { toVehicle: (v: THREE.Vector3) => v, fromVehicle: (v: THREE.Vector3) => v };

/** Smooth 0 → 1 (ease in and out). */
export const ease = (u: number) => (u <= 0 ? 0 : u >= 1 ? 1 : u * u * (3 - 2 * u));

/** How long a camera sweep (and the views' fade with it) takes, s. */
export const SWEEP = 0.9;
/** A sweep's step: by frame time, at most 50 ms a frame (a stalled frame slows it rather than jumping it). */
export const sweepStep = (delta: number) => Math.min(delta, 0.05) / SWEEP;

const sa = new THREE.Spherical(), sb = new THREE.Spherical();
/**
 * Part way (`u`, eased) from one camera to another: the target slides across, the camera orbits round it the
 * shorter way (not cutting through it) and the scale eases on a log scale. A pose without a height is taken
 * as a 45° perspective view at its distance.
 */
export function between(f: CamPose, d: CamPose, u: number): CamPose {
  const hOf = (p: CamPose) => Math.max(1, p.height ?? 2 * p.pos.distanceTo(p.target) * Math.tan(Math.PI / 8));
  const target = f.target.clone().lerp(d.target, u);
  sa.setFromVector3(f.pos.clone().sub(f.target));
  sb.setFromVector3(d.pos.clone().sub(d.target));
  let dth = sb.theta - sa.theta;
  dth -= Math.round(dth / (2 * Math.PI)) * 2 * Math.PI;
  const height = Math.exp(Math.log(hOf(f)) * (1 - u) + Math.log(hOf(d)) * u);
  const dist = sa.radius * (1 - u) + sb.radius * u;
  const dir = new THREE.Vector3().setFromSphericalCoords(Math.max(dist, 1), sa.phi + (sb.phi - sa.phi) * u, sa.theta + dth * u);
  return { pos: target.clone().add(dir), target, height };
}
