// Round 20 (the user: switching into or out of the Vehicle tab snapped the camera to a slightly different place). The
// tabs' panels under the 3D view differ — the Vehicle tab's is taller, its view 562 px high against the Corner tab's
// 701 — and a camera handed over by its visible height alone was drawn 20 % smaller there and 70 px higher. A camera
// is now handed over at its scale on screen, each point where it was on the page.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { onScreen, viewHeight, type CamPose, type ScreenRect } from '../src/app/viewport/cameraMemory';

/** Draw a pose in a canvas (as the views place it) and give the page pixel of a point. */
function pixelOf(p: CamPose, rect: ScreenRect, ortho: boolean, point: THREE.Vector3): [number, number] {
  const w = rect.width, h = rect.height;
  let cam: THREE.Camera;
  const dir = p.pos.clone().sub(p.target).normalize();
  if (ortho) {
    const c = new THREE.OrthographicCamera(-w / 2, w / 2, h / 2, -h / 2, 1, 1e6);
    c.zoom = h / p.height!;
    c.position.copy(p.target.clone().addScaledVector(dir, 6000));
    c.updateProjectionMatrix();
    cam = c;
  } else {
    const c = new THREE.PerspectiveCamera(30, w / h, 1, 1e6);
    c.position.copy(p.target.clone().addScaledVector(dir, p.height! / (2 * Math.tan((15 * Math.PI) / 180))));
    cam = c;
  }
  cam.lookAt(p.target);
  cam.updateMatrixWorld();
  const v = point.clone().project(cam);
  return [rect.left + ((v.x + 1) / 2) * w, rect.top + ((1 - v.y) / 2) * h];
}

const corner: ScreenRect = { left: 335, top: 40, width: 740, height: 701 };
const vehicle: ScreenRect = { left: 335, top: 40, width: 740, height: 562 };

describe('round 20: a camera handed between views of different sizes', () => {
  const pose: CamPose = { pos: new THREE.Vector3(4074, 3160, 3674), target: new THREE.Vector3(400, 160, 0), height: 830, rect: corner };

  for (const ortho of [true, false]) {
    it(`${ortho ? 'orthographic' : 'perspective'}: the same points at the same page pixels in a shorter view`, () => {
      const moved = onScreen(pose, vehicle);
      expect(moved.rect).toEqual(vehicle);
      // The same scale on screen: mm a pixel kept.
      expect(moved.height! / vehicle.height).toBeCloseTo(pose.height! / corner.height, 12);
      // Points on the target's plane (all points, orthographic) where they were on the page.
      const fwd = pose.target.clone().sub(pose.pos).normalize();
      const right = fwd.clone().cross(new THREE.Vector3(0, 1, 0)).normalize();
      const up = right.clone().cross(fwd);
      const pts = [pose.target, pose.target.clone().addScaledVector(right, 300), pose.target.clone().addScaledVector(up, -250).addScaledVector(right, -120)];
      if (ortho) pts.push(new THREE.Vector3(0, 0, 0), new THREE.Vector3(600, 300, 0));
      for (const pt of pts) {
        const [x0, y0] = pixelOf(pose, corner, ortho, pt);
        const [x1, y1] = pixelOf(moved, vehicle, ortho, pt);
        expect(x1).toBeCloseTo(x0, 6);
        expect(y1).toBeCloseTo(y0, 6);
      }
      // Handed back: where it started.
      const back = onScreen(moved, corner);
      expect(back.pos.distanceTo(pose.pos)).toBeLessThan(1e-9);
      expect(back.target.distanceTo(pose.target)).toBeLessThan(1e-9);
      expect(back.height).toBeCloseTo(pose.height!, 9);
    });
  }

  it('before: by the visible height alone the car was drawn 20 % smaller and its middle 70 px higher', () => {
    const [x0, y0] = pixelOf(pose, corner, true, pose.target);
    const [x1, y1] = pixelOf(pose, vehicle, true, pose.target);
    expect(x1).toBeCloseTo(x0, 6);
    expect(y0 - y1).toBeCloseTo((701 - 562) / 2, 6);
    expect(viewHeight({ isOrthographicCamera: true, zoom: vehicle.height / 830 } as never, pose.pos, pose.target, vehicle.height)).toBeCloseTo(830, 9);
  });

  it('a pose without its canvas (an older one), or looking straight down: kept as it is, or only its scale', () => {
    const bare: CamPose = { pos: pose.pos.clone(), target: pose.target.clone(), height: 830 };
    expect(onScreen(bare, vehicle)).toBe(bare);
    const top: CamPose = { pos: new THREE.Vector3(0, 5000, 0), target: new THREE.Vector3(), height: 1000, rect: corner };
    const t = onScreen(top, vehicle);
    expect(t.target.length()).toBe(0);
    expect(t.height).toBeCloseTo((1000 / 701) * 562, 9);
  });

  it('round 38: in a window quite elsewhere (another screen, another layout) the car keeps its place in it, there and back', () => {
    for (const other of [{ left: 0, top: 28, width: 784, height: 498 }, { ...corner, left: corner.left + corner.width * 0.6 }]) {
      const there = onScreen(pose, other);
      expect(there.target.distanceTo(pose.target)).toBe(0);
      expect(there.pos.distanceTo(pose.pos)).toBe(0);
      const room = (r: ScreenRect) => Math.min(r.height, r.width * 0.75); // (as much of the smaller side)
      expect((there.height! / other.height) * room(other)).toBeCloseTo((pose.height! / corner.height) * room(corner), 6);
      expect(onScreen(there, corner).height!).toBeCloseTo(pose.height!, 6); // and back as it was
    }
  });
});
