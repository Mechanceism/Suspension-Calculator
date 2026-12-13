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

/**
 * Round 11, M3f: the trailer between two world frames (u: 0 at a, 1 at b): its hitch ball (scene, mm; between the frames'
 * along a line) and its turn in scene axes (slerp), and the car body's turn (for the receiver on the car). Null if
 * either frame has no trailer.
 */
export function trailerPlacement(a: PlaybackFrame, b: PlaybackFrame, u: number): { pos: THREE.Vector3; turn: THREE.Quaternion; car: THREE.Quaternion } | null {
  const ta = a.world?.trailer, tb = b.world?.trailer;
  if (!ta || !tb) return null;
  const L = (p: number, q: number) => p + (q - p) * u;
  return {
    pos: toScene(L(ta.hitch[0], tb.hitch[0]), L(ta.hitch[1], tb.hitch[1]), L(ta.hitch[2], tb.hitch[2])),
    turn: bodyQuaternion(ta.o).slerp(bodyQuaternion(tb.o), u),
    car: bodyQuaternion(a.world!.o).slerp(bodyQuaternion(b.world!.o), u),
  };
}

type P3 = [number, number, number];
/** A part of the drawn trailer, in its frame (m; x left, y up, z forward, from the ball): a box (center, size), a bar (from, to, thickness), a wheel (center, radius, width; axle along x) or a ball. */
export type TrailerPart =
  | { kind: 'box'; what: 'body' | 'metal'; at: P3; size: P3 }
  | { kind: 'bar'; what: 'metal'; from: P3; to: P3; thick: number }
  | { kind: 'wheel'; at: P3; radius: number; width: number }
  | { kind: 'ball'; at: P3; radius: number };

/**
 * Round 11, M3f: a plain open box trailer drawn from the run's shape of it (`size`, m). Its wheels stand on the ground at
 * the axle (hitch to axle back, the ball's height down, the track apart); the box sits between them (or over them, on a
 * narrow track), its floor at the ball's height (above the axle), from 0.35 to 1.15 of hitch to axle back, its sides as
 * high as puts its middle at the CG's height; an A-frame from the coupler to the box; fenders over the wheels.
 */
export function trailerParts(size: { length: number; hitchHeight: number; track: number; cgUp: number }): TrailerPart[] {
  const { length: Lt, hitchHeight: hh, track } = size;
  const r = Math.min(0.33, Math.max(0.15, 0.7 * hh)), tw = 0.16;
  const axleY = -hh + r;
  const between = track - tw - 0.1 >= 0.6;
  const width = between ? track - tw - 0.1 : track + tw + 0.1;
  const floor = between ? Math.max(0, axleY + 0.08) : axleY + r + 0.06;
  const zf = -0.35 * Lt, zr = -1.15 * Lt, len = zf - zr, zm = (zf + zr) / 2;
  const wall = Math.min(2.2, Math.max(0.3, 2 * (size.cgUp - floor)));
  const t = 0.03, yw = floor + wall / 2;
  const parts: TrailerPart[] = [
    { kind: 'box', what: 'body', at: [0, floor - 0.025, zm], size: [width, 0.05, len] },
    { kind: 'box', what: 'body', at: [width / 2 - t / 2, yw, zm], size: [t, wall, len] },
    { kind: 'box', what: 'body', at: [-width / 2 + t / 2, yw, zm], size: [t, wall, len] },
    { kind: 'box', what: 'body', at: [0, yw, zf - t / 2], size: [width, wall, t] },
    { kind: 'box', what: 'body', at: [0, yw, zr + t / 2], size: [width, wall, t] },
    // The A-frame: from the coupler to the box's front corners (under its floor).
    { kind: 'bar', what: 'metal', from: [0, 0, -0.2], to: [width / 2 - 0.05, floor - 0.06, zf], thick: 0.06 },
    { kind: 'bar', what: 'metal', from: [0, 0, -0.2], to: [-width / 2 + 0.05, floor - 0.06, zf], thick: 0.06 },
    { kind: 'box', what: 'metal', at: [0, 0.02, -0.12], size: [0.08, 0.07, 0.24] },
    { kind: 'ball', at: [0, 0, 0], radius: 0.025 },
    { kind: 'bar', what: 'metal', from: [track / 2, axleY, -Lt], to: [-track / 2, axleY, -Lt], thick: 0.05 },
  ];
  for (const s of [1, -1]) {
    parts.push({ kind: 'wheel', at: [(s * track) / 2, axleY, -Lt], radius: r, width: tw });
    if (between) parts.push({ kind: 'box', what: 'body', at: [(s * track) / 2, axleY + r + 0.05, -Lt], size: [tw + 0.06, 0.02, 2 * r + 0.15] });
  }
  return parts;
}
