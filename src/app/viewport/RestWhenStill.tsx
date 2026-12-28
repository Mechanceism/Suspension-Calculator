/**
 * Round 37: a view only draws when something in it changed. It used to draw every frame the screen shows (120 a second
 * on a fast one) whether anything moved or not, which kept a laptop's processor and graphics busy — hot, and so slower —
 * all the time, and drew each position of a play about five times over. Inside a view's Canvas:
 *  - anything changed in the app or drawn again by React: the next frame is drawn (and one more once it's quiet);
 *  - the camera moved in the frame just drawn (a sweep, the controls' smoothing, a chase): the next one too;
 *  - the pointer over the view, or held; a key; the view just shown or fading: every frame, till AWAKE s after.
 */
import { useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import { useFrame, useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useApp } from '../store';
import { usePlayback } from '../panels/Playback';
import { useViewFade } from './viewFade';

const AWAKE = 1.5;

/** Moved enough to see: more than a millionth of its size (an eased camera creeps closer for ever). */
const moved = (a: THREE.Matrix4, b: THREE.Matrix4) => a.elements.some((x, i) => Math.abs(x - b.elements[i]!) > 1e-6 * Math.max(1, Math.abs(x)));

/** `clock`: the view moves with the playback's time itself (the car on the course), not only with the car's positions. */
export function RestWhenStill({ active, clock = false }: { active: boolean; clock?: boolean }) {
  const get = useThree((s) => s.get);
  const canvas = useThree((s) => s.gl.domElement);
  const last = useRef(0);
  const seen = useRef({ world: new THREE.Matrix4(), lens: new THREE.Matrix4() });
  const shown = useRef(active);
  shown.current = active;
  const { draw, wake } = useMemo(() => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    // (A view not shown never draws by itself: viewFade.ts draws it while it fades. invalidate() knows.)
    const draw = () => {
      get().invalidate();
      clearTimeout(quiet);
      quiet = setTimeout(() => get().invalidate(), 250);
    };
    const wake = () => {
      last.current = performance.now();
      if (shown.current && get().frameloop === 'demand') { get().setFrameloop('always'); get().invalidate(); }
    };
    return { draw, wake };
  }, [get]);
  useLayoutEffect(draw);
  useEffect(() => {
    if (!active) return;
    const held = (e: PointerEvent) => { if (e.buttons) wake(); };
    const area = canvas.closest('.viewport') ?? canvas;
    const over = ['pointermove', 'pointerdown', 'pointerup', 'pointerleave', 'wheel'] as const;
    over.forEach((n) => area.addEventListener(n, wake, { passive: true }));
    window.addEventListener('pointermove', held);
    window.addEventListener('keydown', wake);
    window.addEventListener('resize', wake);
    const stores = [useApp.subscribe((s, was) => (s.cameraRequest !== was.cameraRequest ? wake() : draw())), ...(clock ? [usePlayback.subscribe(draw)] : []), useViewFade.subscribe(wake)];
    wake();
    return () => {
      over.forEach((n) => area.removeEventListener(n, wake));
      window.removeEventListener('pointermove', held);
      window.removeEventListener('keydown', wake);
      window.removeEventListener('resize', wake);
      stores.forEach((off) => off());
    };
  }, [active, canvas, clock, draw, wake]);
  useFrame(({ camera, frameloop, setFrameloop, invalidate }) => {
    if (!shown.current || frameloop === 'never') return;
    const now = performance.now(), was = seen.current;
    if (useViewFade.getState().leaving.length) last.current = now;
    if (moved(camera.matrixWorld, was.world) || moved(camera.projectionMatrix, was.lens)) {
      was.world.copy(camera.matrixWorld);
      was.lens.copy(camera.projectionMatrix);
      invalidate();
    }
    if (frameloop === 'always' && now - last.current >= AWAKE * 1000) setFrameloop('demand');
  });
  return null;
}
