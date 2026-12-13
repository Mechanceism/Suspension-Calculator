/**
 * Round 11, M3f: the towed trailer drawn on the course in 3D, from the run's frames (`frame.world.trailer`: its hitch ball
 * and its orientation, as the world model has them, and its shape). Between frames its ball moves along a line and its turn
 * is slerped, as the car's body (worldPose.ts). A plain open box trailer (`trailerParts`); its body turns red while it sways
 * more than 5° (as on the track map). The car's receiver (a bar from the ball forward) turns with the car's body. A ghost
 * run's trailer (Compare) is drawn see-through in the ghost's color.
 */
import { useMemo, useRef } from 'react';
import { useFrame } from '@react-three/fiber';
import * as THREE from 'three';
import type { PlaybackFrame } from '../../core/tests/run';
import { usePlayback } from '../panels/Playback';
import { trailerPlacement, trailerParts, type TrailerPart } from './worldPose';

const BODY = '#c9d1d9', SWAY = '#e5534b', METAL = '#59616b', TIRE = '#1d2126';
const UP = new THREE.Vector3(0, 1, 0);
/** m → mm (the scene's units). */
const mm = (p: [number, number, number]) => new THREE.Vector3(p[0] * 1000, p[1] * 1000, p[2] * 1000);

function Part({ part, body, metal, tire }: { part: TrailerPart; body: THREE.Material; metal: THREE.Material; tire: THREE.Material }) {
  if (part.kind === 'box') {
    return <mesh position={mm(part.at)} material={part.what === 'body' ? body : metal}><boxGeometry args={[part.size[0] * 1000, part.size[1] * 1000, part.size[2] * 1000]} /></mesh>;
  }
  if (part.kind === 'ball') return <mesh position={mm(part.at)} material={metal}><sphereGeometry args={[part.radius * 1000, 16, 12]} /></mesh>;
  if (part.kind === 'wheel') {
    return (
      <mesh position={mm(part.at)} rotation={[0, 0, Math.PI / 2]} material={tire}>
        <cylinderGeometry args={[part.radius * 1000, part.radius * 1000, part.width * 1000, 28]} />
      </mesh>
    );
  }
  const a = mm(part.from), b = mm(part.to), d = b.clone().sub(a), len = d.length();
  const q = new THREE.Quaternion().setFromUnitVectors(UP, d.normalize());
  return <mesh position={a.clone().add(b).multiplyScalar(0.5)} quaternion={q} material={metal}><cylinderGeometry args={[part.thick * 500, part.thick * 500, len, 10]} /></mesh>;
}

/** The trailer of a run at the playback time (nothing for a run without one). `color`: a ghost's, drawn see-through. */
export function TrailerOnCourse({ frames, color }: { frames: PlaybackFrame[]; color?: string }) {
  const trailer = useRef<THREE.Group>(null), receiver = useRef<THREE.Group>(null);
  const size = frames.find((f) => f.world?.trailer)?.world!.trailer!.size;
  const parts = useMemo(() => (size ? trailerParts(size) : []), [size?.length, size?.hitchHeight, size?.track, size?.cgUp]); // eslint-disable-line react-hooks/exhaustive-deps
  const mats = useMemo(() => {
    const m = (c: string) => (color
      ? new THREE.MeshStandardMaterial({ color, transparent: true, opacity: 0.35, depthWrite: false })
      : new THREE.MeshStandardMaterial({ color: c, roughness: 0.7, metalness: c === METAL ? 0.4 : 0.05 }));
    return { body: m(BODY), metal: m(METAL), tire: m(TIRE) };
  }, [color]);
  useFrame(() => {
    const g = trailer.current, rc = receiver.current;
    if (!g || !rc) return;
    const t = usePlayback.getState().t;
    let lo = 0, hi = frames.length - 1;
    while (lo < hi) { const m = (lo + hi + 1) >> 1; if (frames[m]!.t <= t) lo = m; else hi = m - 1; }
    const fa = frames[lo], fb = frames[Math.min(frames.length - 1, lo + 1)];
    const at = fa && fb ? trailerPlacement(fa, fb, fb.t > fa.t ? Math.min(1, Math.max(0, (t - fa.t) / (fb.t - fa.t))) : 0) : null;
    g.visible = rc.visible = !!at;
    if (!at) return;
    g.position.copy(at.pos); g.quaternion.copy(at.turn);
    rc.position.copy(at.pos); rc.quaternion.copy(at.car);
    if (!color) (mats.body as THREE.MeshStandardMaterial).color.set((fa!.handling?.trailer?.sway ?? 0) > 5 ? SWAY : BODY);
  });
  if (!size) return null;
  return (
    <>
      <group ref={trailer}>{parts.map((p, i) => <Part key={i} part={p} body={mats.body} metal={mats.metal} tire={mats.tire} />)}</group>
      {/* The receiver on the car: from the ball forward, under the car's body. */}
      <group ref={receiver}>
        <Part part={{ kind: 'bar', what: 'metal', from: [0, -0.04, 0], to: [0, -0.04, 0.5], thick: 0.05 }} body={mats.body} metal={mats.metal} tire={mats.tire} />
        <Part part={{ kind: 'bar', what: 'metal', from: [0, -0.04, 0.02], to: [0, -0.005, 0.02], thick: 0.025 }} body={mats.body} metal={mats.metal} tire={mats.tire} />
      </group>
    </>
  );
}
