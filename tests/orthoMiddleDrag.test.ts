// Round 15, Q16 (user: "holding middle click and moving up and down only works for perspective … for ortho … it seems
// to be shifting the focal plane and not zooming in and out"): the controls' default kept the middle button on dolly,
// which an orthographic view only shows as the near plane sliding through the car.
import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { CameraControlsImpl } from '@react-three/drei';
import { middleDragZooms } from '../src/app/viewport/Viewport';

describe('middle-drag zooms in both projections (Q16)', () => {
  it('orthographic: zoom (as the wheel); perspective: dolly (moving in is what makes it bigger)', () => {
    const c = { mouseButtons: { middle: CameraControlsImpl.ACTION.DOLLY as number } };
    middleDragZooms(c, new THREE.OrthographicCamera());
    expect(c.mouseButtons.middle).toBe(CameraControlsImpl.ACTION.ZOOM);
    middleDragZooms(c, new THREE.PerspectiveCamera());
    expect(c.mouseButtons.middle).toBe(CameraControlsImpl.ACTION.DOLLY);
  });
});
