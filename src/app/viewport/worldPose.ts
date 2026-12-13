/**
 * Round 11, M3e3: playback placed from the world pose. A frame of the world model (`frame.world`) carries the body's
 * own position and orientation; its ride pose (heave, roll, pitch) is the body's in the road frame under the car (the
 * frame `car.result` reads it in). The road frame the car is drawn in is the body's orientation with that pose taken
 * off: R_road = R_body · R_pose⁻¹, at the frame's `pos` (the body origin's foot on the road). Drawn there at the same
 * pose, the body lands where the world model has it.
 */
import * as THREE from 'three';
import type { PlaybackFrame } from '../../core/tests/run';
import type { ChassisPose } from '../../core/vehicle/vehicle';

/** World (m) → scene (mm), as the course is drawn. */
const toScene = (x: number, y: number, z: number) => new THREE.Vector3(y * 1000, z * 1000, x * 1000);

/** World (m; x, y level, z up) → scene axes (X = world y, Y = world z, Z = world x), as the course is drawn. */
const S = new THREE.Matrix4().set(
  0, 1, 0, 0,
  0, 0, 1, 0,
  1, 0, 0, 0,
  0, 0, 0, 1,
);

/** The body's turn in the car's frame, as `poseFns`: R = Rz(roll)·Rx(pitch) (+ pitch nose down, + roll right side down). */
export function poseMatrix(pose: { roll: number; pitch: number }): THREE.Matrix4 {
  const cr = Math.cos(pose.roll), sr = Math.sin(pose.roll), cp = Math.cos(pose.pitch), sp = Math.sin(pose.pitch);
  const Rz = new THREE.Matrix4().set(cr, -sr, 0, 0, sr, cr, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1);
  const Rx = new THREE.Matrix4().set(1, 0, 0, 0, 0, cp, -sp, 0, 0, sp, cp, 0, 0, 0, 0, 1);
  return Rz.multiply(Rx);
}

/** The body's orientation in scene axes (vehicle frame: x left, y up, z forward). */
export function bodyQuaternion(o: [number, number, number, number]): THREE.Quaternion {
  const [w, x, y, z] = o;
  const R = new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion(x, y, z, w));
  return new THREE.Quaternion().setFromRotationMatrix(S.clone().multiply(R));
}

/** The road frame the car is drawn in for a world frame (scene axes), or null for a frame of the old model. */
export function roadQuaternion(f: PlaybackFrame): THREE.Quaternion | null {
  if (!f.world || !f.ride) return null;
  const pose = poseMatrix(f.ride.pose);
  const body = new THREE.Matrix4().makeRotationFromQuaternion(bodyQuaternion(f.world.o));
  return new THREE.Quaternion().setFromRotationMatrix(body.multiply(pose.transpose()));
}

/**
 * The road frame between two world frames (u: 0 at a, 1 at b) as the drawn car's angles — Euler YXZ (−grade, heading,
 * −bank), as the course places a car — with the heading kept within half a turn of `near` (the course's own heading,
 * so a car that turned a full circle keeps counting).
 */
export function roadAngles(a: PlaybackFrame, b: PlaybackFrame, u: number, near: number): { heading: number; grade: number; bank: number } | null {
  const qa = roadQuaternion(a), qb = roadQuaternion(b);
  if (!qa || !qb) return null;
  const e = new THREE.Euler().setFromQuaternion(qa.slerp(qb, u), 'YXZ');
  let heading = e.y;
  heading += 2 * Math.PI * Math.round((near - heading) / (2 * Math.PI));
  return { heading, grade: -e.x, bank: -e.z };
}

/**
 * Where to draw a car of the world model between two frames (u: 0 at a, 1 at b) so its body is where the run had it: the
 * body's own position (between the frames' along a line) and turn (slerp) — not the road frame's place, turn and the
 * heave along it each taken between frames (the user's drop test: in the air the road frame went from the flat to the
 * drop's face and back between frames, and the body taken that way bobbed up and down between them).
 *
 * The car is drawn in its frame (ground at groundY) at a pose — `pose`, the run's pose of the frame the 3D car shows
 * (that frame's, × the motion factor if it is drawn so; a: when none is drawn) — so the group it is drawn in is the
 * body's turn with that pose taken off, placed so the body origin lands on the body's position. As `poseAt`: the group's
 * angles (Euler YXZ: −grade, heading, −bank; the heading within half a turn of `near`), its position (scene, mm) and the
 * body's pitch in the world (+ nose down).
 */
export function worldPlacement(a: PlaybackFrame, b: PlaybackFrame, u: number, near: number, pose?: ChassisPose): { pos: THREE.Vector3; heading: number; grade: number; bank: number; world: number } | null {
  if (!a.world || !b.world || !a.ride || !b.ride) return null;
  const qa = roadQuaternion(a)!;
  const L = (p: number, q: number) => p + (q - p) * u;
  const pa = a.world.p, pb = b.world.p;
  const body = toScene(L(pa[0], pb[0]), L(pa[1], pb[1]), L(pa[2], pb[2]));
  const turn = bodyQuaternion(a.world.o).slerp(bodyQuaternion(b.world.o), u);
  const T = pose ?? a.ride.pose;
  const R = new THREE.Matrix4().makeRotationFromQuaternion(turn).multiply(poseMatrix(T).transpose());
  // The car frame's ground (groundY, mm): a's heave less the body origin's height over a's road plane (at its foot, pos).
  const up = new THREE.Vector3(0, 1, 0).applyQuaternion(qa);
  const groundY = a.ride.pose.heave - toScene(pa[0] - a.pos.x, pa[1] - a.pos.y, pa[2] - a.pos.z).dot(up);
  const pos = body.sub(new THREE.Vector3(0, T.heave - groundY, 0).applyMatrix4(R));
  const e = new THREE.Euler().setFromRotationMatrix(R, 'YXZ');
  const heading = e.y + 2 * Math.PI * Math.round((near - e.y) / (2 * Math.PI));
  const fwd = new THREE.Vector3(0, 0, 1).applyQuaternion(turn);
  return { pos, heading, grade: -e.x, bank: -e.z, world: -Math.asin(Math.max(-1, Math.min(1, fwd.y))) };
}
