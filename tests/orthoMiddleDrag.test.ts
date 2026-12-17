// Round 15, Q16 (user: "holding middle click and moving up and down only works for perspective … for ortho … it seems
// to be shifting the focal plane and not zooming in and out"): the controls' default kept the middle button on dolly,
// which an orthographic view only shows as the near plane sliding through the car.
// Q21 (user: "Make dragging up zoom out for every view like how it currently is. In static ortho the zoom for middle
// click drag is not fast enough. In static perspective … the ground plane at some angles flickers really bad").
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { OrbitControls } from 'three-stdlib';
import { CameraControlsImpl } from '@react-three/drei';
import { middleDragZooms, orthoDragZoom, perspectiveNear } from '../src/app/viewport/Viewport';
import { dragUpZoomsOut, type DollyControls } from '../src/app/viewport/CourseView';

describe('middle-drag zoom (Q16, Q21)', () => {
  it('perspective: the controls dolly; orthographic: taken off them (zoomed from the drag’s start instead)', () => {
    const c = { mouseButtons: { middle: CameraControlsImpl.ACTION.DOLLY as number } };
    middleDragZooms(c, new THREE.OrthographicCamera());
    expect(c.mouseButtons.middle).toBe(CameraControlsImpl.ACTION.NONE);
    middleDragZooms(c, new THREE.PerspectiveCamera());
    expect(c.mouseButtons.middle).toBe(CameraControlsImpl.ACTION.DOLLY);
  });

  it('orthographic: up zooms out at the dolly’s rate, the whole drag counted (150 px: 2.6×, not the 1.46× the controls gave)', () => {
    expect(orthoDragZoom(1, 150)).toBeCloseTo(Math.pow(0.95, 150 / 8), 12);
    expect(1 / orthoDragZoom(1, 150)).toBeGreaterThan(2.6);
    expect(orthoDragZoom(2, -150)).toBeCloseTo(2 / Math.pow(0.95, 150 / 8), 12);
    // Back to where it began: the same zoom.
    expect(orthoDragZoom(0.6, 0)).toBe(0.6);
  });

  it('the course view: drag up zooms out (the orbit controls zoomed in), a step a move as theirs; the wheel left alone', () => {
    const ev = (type: string, button: number, clientY: number) => Object.assign(new Event(type), { button, clientY });
    const run = (turned: boolean) => {
      const cam = new THREE.PerspectiveCamera();
      cam.position.set(0, 0, 1000);
      const c = new OrbitControls(cam);
      const el = new EventTarget(), win = new EventTarget();
      if (turned) {
        dragUpZoomsOut(c as unknown as DollyControls, el, win);
        expect(c.mouseButtons.MIDDLE).toBe(-1);
        el.dispatchEvent(ev('pointerdown', 1, 300));
        for (const y of [290, 280, 270]) win.dispatchEvent(ev('pointermove', 1, y)); // up
        win.dispatchEvent(ev('pointerup', 1, 270));
        // After the drag, moves zoom nothing.
        win.dispatchEvent(ev('pointermove', 0, 100));
      } else {
        // Their own drag up: three steps in.
        for (let k = 0; k < 3; k++) c.dollyIn();
      }
      return cam.position.length();
    };
    const theirs = run(false), ours = run(true);
    expect(theirs).toBeLessThan(1000);
    expect(ours).toBeGreaterThan(1000);
    expect(ours / 1000).toBeCloseTo(1000 / theirs, 9);
  });

  it('perspective: the near plane at 1 % of the distance, at least 1 mm', () => {
    expect(perspectiveNear(6000)).toBe(60);
    expect(perspectiveNear(50)).toBe(1);
  });
});
