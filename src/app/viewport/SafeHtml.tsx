/**
 * drei's <Html> renders each label into its own React root. If the whole 3D view unmounts while
 * those roots are still mounted (e.g. switching Corner ↔ Vehicle), React reports an unmount-during-
 * render error. Labels are hidden for a frame before such a switch (see switchWorkspace), so they
 * unmount cleanly first.
 */
import { Html } from '@react-three/drei';
import { createContext, useContext, useMemo, type ComponentProps } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { useApp, type Workspace } from '../store';

/**
 * Round 22, W3: a quarter of All's grid (0 FL, 1 FR above; 2 RL, 3 RR below) and the camera it is drawn by (the one
 * camera, or for a right-hand corner its mirror image): what is drawn in it — page labels, the move arrows' size —
 * is placed in that quarter by that camera.
 */
export interface QuarterViewValue { index: number; camera: () => THREE.Camera }
export const QuarterView = createContext<QuarterViewValue | null>(null);

const at = new THREE.Vector3();
/** A point's place on the canvas (CSS px from its top left) when drawn in quarter `q`. */
export function quarterPosition(q: QuarterViewValue, p: THREE.Vector3, size: { width: number; height: number }): [number, number] {
  const v = at.copy(p).project(q.camera());
  const w = size.width / 2, h = size.height / 2;
  return [(q.index % 2) * w + ((v.x + 1) * w) / 2, (q.index >> 1) * h + ((1 - v.y) * h) / 2];
}

export function SafeHtml(props: ComponentProps<typeof Html>) {
  const suspended = useApp((s) => s.suspendHtml);
  // One fixed container per canvas: drei otherwise mounts into whatever element receives the events, which
  // changes once the controls connect (the first label was lost, and later ones removed from the wrong node).
  const gl = useThree((st) => st.gl);
  const portal = useMemo(() => ({ current: gl.domElement.parentNode as HTMLElement }), [gl]);
  const q = useContext(QuarterView);
  const place = useMemo(() => (q ? { calculatePosition: (el: THREE.Object3D, _c: THREE.Camera, size: { width: number; height: number }) => quarterPosition(q, new THREE.Vector3().setFromMatrixPosition(el.matrixWorld), size) } : {}), [q]);
  return suspended ? null : <Html wrapperClass="safe-html" portal={portal} {...place} {...props} />;
}

/**
 * Switch workspace. The 3D views stay mounted (App's ViewStack only hides them), so their labels don't
 * unmount and nothing has to wait for them any more (it used to hide the labels for a few frames first).
 */
export function switchWorkspace(w: Workspace): void {
  const s = useApp.getState();
  if (s.workspace !== w) s.set('workspace', w);
}
