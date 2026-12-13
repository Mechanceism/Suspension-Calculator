/**
 * Round 11, M3e3: playback placed from the world pose. A frame of the world model (`frame.world`) carries the body's
 * own position and orientation; its ride pose (heave, roll, pitch) is the body's in the road frame under the car (the
 * frame `car.result` reads it in). The road frame the car is drawn in is the body's orientation with that pose taken
 * off: R_road = R_body · R_pose⁻¹, at the frame's `pos` (the body origin's foot on the road). Drawn there at the same
 * pose, the body lands where the world model has it.
 */
import * as THREE from 'three';
import type { PlaybackFrame } from '../../core/tests/run';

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
