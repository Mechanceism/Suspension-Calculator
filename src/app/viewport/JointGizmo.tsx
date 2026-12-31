/**
 * Mini X/Y/Z axes for moving hardpoints. Shown at a selected joint, or at the center of a selected
 * part / multi-selection, where dragging moves every selected point by the same amount.
 * Drag an arrow to move along that axis (the move snaps to the grid when enabled). The arrows keep a
 * constant size on screen, and updates are limited to one per frame so dragging stays smooth.
 */
import { create } from 'zustand';
import { createContext, useContext, useEffect, useMemo, useRef, useState, type RefObject } from 'react';

/**
 * The object a scene is drawn in when it isn't the world (the Corner view draws a right-hand corner
 * mirrored, as it is on the car): the arrows take the pointer's ray into it, so a drag moves the design's
 * own coordinate and the point follows the pointer.
 */
export const SceneFrame = createContext<RefObject<THREE.Object3D | null> | null>(null);
import { useFrame, useThree, type ThreeEvent } from '@react-three/fiber';
import * as THREE from 'three';
import { cross, dot, sub, vec3, type Vec3 } from '../../core/math/vec3';
import { AXIS, asDrawn, axesFor, middleOf, placeOf, turned, turnLock, turnsWheel, useEdgeTool, useReference, aboutOf, type Axes } from '../edges';
import { layoutOf, useApp, rootOf, wheelEt, type PointKey } from '../store';
import { lockKeys, pointAxisLocked } from '../locks';
import { drawnAt } from '../anchors';
import type { Current } from '../useModel';
import { QuarterView } from './SafeHtml';

const AXES = [
  { label: 'X', color: '#ff5c5c', dir: new THREE.Vector3(1, 0, 0) },
  { label: 'Y', color: '#5cdc6a', dir: new THREE.Vector3(0, 1, 0) },
  { label: 'Z', color: '#5c9dff', dir: new THREE.Vector3(0, 0, 1) },
] as const;
const SCREEN_PX = 70;

/** Parameter t along the axis line (origin o, unit dir u) closest to the ray. */
function axisParam(ray: THREE.Ray, o: THREE.Vector3, u: THREE.Vector3): number | null {
  const w = o.clone().sub(ray.origin);
  const b = u.dot(ray.direction);
  const denom = 1 - b * b;
  if (denom < 1e-6) return null; // looking straight down the axis
  return (b * ray.direction.dot(w) - u.dot(w)) / denom;
}

type Controls = { enabled: boolean } | null;

/**
 * Axis letter drawn as a sprite (a canvas texture), not a DOM label: the gizmo mounts and unmounts
 * with the selection, and DOM labels (separate React roots) can't unmount cleanly mid-render.
 */
function AxisLabel({ text, color }: { text: string; color: string }) {
  const tex = useMemo(() => {
    const c = document.createElement('canvas');
    c.width = 128; c.height = 48;
    const g = c.getContext('2d');
    if (g) {
      g.font = 'bold 30px ui-monospace, Consolas, monospace';
      g.textAlign = 'center'; g.textBaseline = 'middle';
      g.lineWidth = 5; g.strokeStyle = 'rgba(22, 25, 30, 0.85)';
      g.strokeText(text, 64, 25);
      g.fillStyle = color;
      g.fillText(text, 64, 25);
    }
    const t = new THREE.CanvasTexture(c);
    t.colorSpace = THREE.SRGBColorSpace;
    return t;
  }, [text, color]);
  useEffect(() => () => tex.dispose(), [tex]);
  return (
    <sprite position={[0, 1.2, 0]} scale={[0.6, 0.225, 1]} renderOrder={10}>
      <spriteMaterial map={tex} depthTest={false} transparent />
    </sprite>
  );
}

/**
 * One drag arrow. Along a coordinate axis (`axis`) it moves that coordinate of every id; along a
 * `line` (any direction) it slides them along that direction, changing X, Y and Z together (`axis` with it: one of
 * three such axes, drawn in that axis's color).
 */
function Arrow({ axis, line, origin, ids, locked, frame, sign = 1, onStart, onDelta, lockedText }: {
  axis?: 0 | 1 | 2; line?: { dir: THREE.Vector3; label: string }; origin: THREE.Vector3; ids: PointKey[]; locked: boolean;
  /** Drawn inside this object (e.g. the posed chassis): pointer rays are taken into its frame. */
  frame?: RefObject<THREE.Object3D | null>;
  /** −1 when the drawn axis is the design's axis mirrored (a right-hand corner's X in the vehicle view). */
  sign?: number;
  onStart?: () => boolean | void;
  /** Drive something other than points: called with the move along the arrow (mm) as it drags. */
  onDelta?: (delta: number) => void;
  /** Why it is locked (shown when it is grabbed). */
  lockedText?: string;
}) {
  const sceneFrame = useContext(SceneFrame);
  const localRay = (r: THREE.Ray) => {
    const f = frame?.current ?? sceneFrame?.current;
    return f ? r.clone().applyMatrix4(f.matrixWorld.clone().invert()) : r;
  };
  const label = line ? line.label : AXES[axis!].label;
  const along = line?.dir;
  const dir = line ? line.dir : AXES[axis!].dir;
  const color = locked ? '#5b616d' : axis === undefined ? '#ffd166' : AXES[axis].color;
  const controls = useThree((s) => s.controls) as unknown as Controls;
  const [hover, setHover] = useState(false);
  const drag = useRef<{ t0: number; starts: number[]; from: number[][]; dir: THREE.Vector3; origin: THREE.Vector3; pending: number | null; raf: number } | null>(null);
  const quat = useMemo(() => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir), [dir]);

  const flush = () => {
    const d = drag.current;
    if (!d || d.pending === null) return;
    const delta = d.pending;
    d.pending = null;
    d.raf = 0;
    if (onDelta) { onDelta(delta); return; }
    if (line) {
      const v = [d.dir.x, d.dir.y, d.dir.z];
      useApp.getState().setPointsAxis(ids.flatMap((key, i) => ([0, 1, 2] as const).filter((a) => Math.abs(v[a]!) > 1e-9)
        .map((a) => ({ key, axis: a, value: Number((d.from[i]![a]! + v[a]! * delta).toFixed(6)) }))));
      return;
    }
    useApp.getState().setPointsAxis(ids.map((key, i) => ({ key, axis: axis!, value: Number((d.starts[i]! + sign * delta).toFixed(6)) })));
  };

  const onDown = (e: ThreeEvent<PointerEvent>) => {
    e.stopPropagation();
    if (locked) { useApp.getState().notify(lockedText ?? `${label} is locked for this selection`, lockedText ? 'info' : undefined); return; }
    const t0 = axisParam(localRay(e.ray), origin, dir);
    if (t0 === null) return;
    if (onStart?.() === false) return;
    (e.target as unknown as Element).setPointerCapture(e.pointerId);
    const s = useApp.getState();
    const starts = onDelta || line ? [] : ids.map((k) => s.geom.points[k][axis!].value), from = ids.map((k) => s.geom.points[k].map((f) => f.value));
    drag.current = { t0, starts, from, dir: (along ?? dir).clone(), origin: origin.clone(), pending: null, raf: 0 };
    if (controls) controls.enabled = false;
    s.set('interacting', true);
  };
  const onMove = (e: ThreeEvent<PointerEvent>) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    const t = axisParam(localRay(e.ray), d.origin, d.dir);
    if (t === null) return;
    const s = useApp.getState();
    let delta = t - d.t0;
    if (s.snapToGrid && s.gridSize > 0) {
      // One point: snap its coordinate to the grid. Several: snap the move, keeping their spacing.
      delta = ids.length === 1 && !line
        ? sign * (Math.round((d.starts[0]! + sign * delta) / s.gridSize) * s.gridSize - d.starts[0]!)
        : Math.round(delta / s.gridSize) * s.gridSize;
    }
    d.pending = delta;
    if (!d.raf) d.raf = requestAnimationFrame(flush);
  };
  const onUp = (e: ThreeEvent<PointerEvent>) => {
    const d = drag.current;
    if (!d) return;
    e.stopPropagation();
    (e.target as unknown as Element).releasePointerCapture(e.pointerId);
    if (d.raf) cancelAnimationFrame(d.raf);
    flush();
    drag.current = null;
    if (controls) controls.enabled = true;
    useApp.getState().set('interacting', false);
  };

  const active = hover;
  return (
    <group quaternion={quat}>
      <group
        onPointerDown={onDown} onPointerMove={onMove} onPointerUp={onUp}
        onPointerOver={(e) => { e.stopPropagation(); setHover(!locked); document.body.style.cursor = locked ? 'not-allowed' : 'grab'; }}
        onPointerOut={() => { setHover(false); document.body.style.cursor = ''; }}
        onClick={(e) => e.stopPropagation()}
      >
        <mesh position={[0, 0.42, 0]}>
          <cylinderGeometry args={[active ? 0.045 : 0.03, active ? 0.045 : 0.03, 0.84, 8]} />
          <meshBasicMaterial color={color} depthTest={false} transparent opacity={active ? 1 : 0.85} />
        </mesh>
        <mesh position={[0, 0.92, 0]}>
          <coneGeometry args={[active ? 0.11 : 0.085, 0.24, 14]} />
          <meshBasicMaterial color={color} depthTest={false} />
        </mesh>
        {/* Generous invisible grab area */}
        <mesh position={[0, 0.55, 0]}>
          <cylinderGeometry args={[0.14, 0.14, 1.1, 8]} />
          <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
        </mesh>
      </group>
      <AxisLabel text={locked ? `${label} 🔒` : label} color={color} />
    </group>
  );
}

/** The turn being dragged (°), written beside the angles. */
export const useTurning = create<{ by: number | null }>(() => ({ by: null }));
const RING = 1.5;

/**
 * Round 39, L1: a ring to turn the points about one of the axes (the car's, or the reference's: T7; drag it round). With the grid's snap on it goes in the step
 * picked in the inspector; Ctrl: in 5° steps.
 */
function Ring({ axis, axes, drawn, at, ids, wheel, center }: { axis: 0 | 1 | 2; axes: Axes; /** The axes as drawn (V2: at the corner's travel and steering). */ drawn: Axes; /** Where the turn's center is drawn. */ at: Vec3; ids: PointKey[]; wheel: boolean; /** …and in the design. */ center: Vec3 }) {
  const sceneFrame = useContext(SceneFrame);
  const controls = useThree((s) => s.controls) as unknown as Controls;
  const [hover, setHover] = useState(false);
  const geom = useApp((s) => s.geom), locks = useApp((s) => s.locks), root = useApp((s) => rootOf(s.activeCorner, s.links));
  const why = turnLock(geom, locks, root, ids, center, axes[axis], wheel);
  const drag = useRef<{ geom: typeof geom; axes: Axes; drawn: Axes; at: Vec3; center: Vec3; last: number; sum: number; pending: number | null; raf: number } | null>(null);
  // (A drag keeps the axes it began with, though they turn with what is turned.)
  const own = drag.current?.drawn ?? drawn, n = own[axis], u = own[(axis + 1) % 3]!, v = cross(n, u);
  const quat = useMemo(() => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 0, 1), new THREE.Vector3(n.x, n.y, n.z)), [n.x, n.y, n.z]);
  /** The pointer's angle round the ring, rad (null: the ring is seen edge-on). */
  const angle = (r0: THREE.Ray, c: Vec3): number | null => {
    const f = sceneFrame?.current, r = f ? r0.clone().applyMatrix4(f.matrixWorld.clone().invert()) : r0;
    const o = vec3(r.origin.x, r.origin.y, r.origin.z), d = vec3(r.direction.x, r.direction.y, r.direction.z), k = dot(d, n);
    if (Math.abs(k) < 0.03 * Math.hypot(d.x, d.y, d.z)) return null;
    const t = dot(sub(c, o), n) / k, q = sub(vec3(o.x + t * d.x, o.y + t * d.y, o.z + t * d.z), c);
    return Math.atan2(dot(q, v), dot(q, u));
  };
  const flush = () => {
    const d = drag.current;
    if (!d || d.pending === null) return;
    const by = d.pending;
    d.pending = null; d.raf = 0;
    useApp.getState().place(turned(d.geom, ids, d.center, d.axes[axis], by, wheel), d.geom);
    useTurning.setState({ by: axis === 0 ? -by : by }); // (as the Inspector's Turn: + = the front end up)
  };
  const color = why ? '#5b616d' : AXES[axis].color;
  // Seen edge-on it can't be turned, and would lie over an arrow: not drawn.
  const [edgeOn, setEdgeOn] = useState(false), holder = useRef<THREE.Group>(null), quarter = useContext(QuarterView);
  useFrame(({ camera: main }) => {
    const g = holder.current, camera = quarter ? quarter.camera() : main;
    if (!g || drag.current) return;
    const m = g.matrixWorld.elements, along = new THREE.Vector3(m[8], m[9], m[10]).normalize();
    const look = (camera as THREE.OrthographicCamera).isOrthographicCamera ? new THREE.Vector3(0, 0, -1).transformDirection(camera.matrixWorld)
      : new THREE.Vector3(m[12], m[13], m[14]).sub(new THREE.Vector3().setFromMatrixPosition(camera.matrixWorld)).normalize();
    const flat = Math.abs(along.dot(look)) < 0.12;
    if (flat !== edgeOn) setEdgeOn(flat);
  });
  if (edgeOn) return <group ref={holder} quaternion={quat} />;
  return (
    <group ref={holder} quaternion={quat}
      onPointerDown={(e) => {
        e.stopPropagation();
        if (why) { useApp.getState().notify(`Can’t turn it this way: ${why}`, 'info'); return; }
        const a = angle(e.ray, at);
        if (a === null) return;
        (e.target as unknown as Element).setPointerCapture(e.pointerId);
        drag.current = { geom: useApp.getState().geom, axes, drawn, at, center, last: a, sum: 0, pending: null, raf: 0 };
        if (controls) controls.enabled = false;
        useApp.getState().set('interacting', true);
      }}
      onPointerMove={(e) => {
        const d = drag.current;
        if (!d) return;
        e.stopPropagation();
        const a = angle(e.ray, d.at);
        if (a === null) return;
        const step = a - d.last;
        d.sum += step > Math.PI ? step - 2 * Math.PI : step < -Math.PI ? step + 2 * Math.PI : step;
        d.last = a;
        const by = (d.sum * 180) / Math.PI, s = useApp.getState(), k = e.nativeEvent.ctrlKey || e.nativeEvent.metaKey ? 5 : s.snapToGrid ? useEdgeTool.getState().step : 0;
        d.pending = k ? Math.round(by / k) * k : by;
        if (!d.raf) d.raf = requestAnimationFrame(flush);
      }}
      onPointerUp={(e) => {
        const d = drag.current;
        if (!d) return;
        e.stopPropagation();
        (e.target as unknown as Element).releasePointerCapture(e.pointerId);
        if (d.raf) cancelAnimationFrame(d.raf);
        flush();
        drag.current = null;
        if (controls) controls.enabled = true;
        useTurning.setState({ by: null });
        useApp.getState().set('interacting', false);
      }}
      onPointerOver={(e) => { e.stopPropagation(); setHover(!why); document.body.style.cursor = why ? 'not-allowed' : 'grab'; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = ''; }}
      onClick={(e) => e.stopPropagation()}
    >
      <mesh>
        <torusGeometry args={[RING, hover ? 0.035 : 0.018, 8, 72]} />
        <meshBasicMaterial color={color} depthTest={false} transparent opacity={hover ? 1 : 0.6} />
      </mesh>
      <mesh>
        <torusGeometry args={[RING, 0.1, 6, 40]} />
        <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
      </mesh>
    </group>
  );
}

/** The three rings, about the turn's center (a point of the selection, else its middle), the same size on screen. */
function Rings({ ids, cur, wheel, axes, shown }: { ids: PointKey[]; cur: Current; wheel: boolean; axes: Axes; /** …as drawn. */ shown: Axes }) {
  const about = aboutOf(useEdgeTool((s) => s.about), ids);
  const geom = useApp((s) => s.geom);
  const drawn = (about ? [about] : ids).map((k) => drawnAt(k, cur.state, wheelEt(geom))).filter((p): p is Vec3 => !!p);
  const group = useRef<THREE.Group>(null);
  useScreenSize(group);
  if (!drawn.length) return null;
  const at = middleOf(drawn), center = about ? placeOf(geom, about) : middleOf(ids.map((k) => placeOf(geom, k)));
  return (
    <group ref={group} position={[at.x, at.y, at.z]}>
      {([0, 1, 2] as const).map((a) => <Ring key={a} axis={a} axes={axes} drawn={shown} at={at} ids={ids} wheel={wheel} center={center} />)}
    </group>
  );
}

/** Keeps a group the same size on screen (round 22, W3: in All's quarter, half the canvas's height, by the quarter's camera). */
function useScreenSize(group: RefObject<THREE.Group | null>) {
  const quarter = useContext(QuarterView);
  useFrame(({ camera: main, size }) => {
    const g = group.current;
    if (!g) return;
    const camera = quarter ? quarter.camera() : main, height = quarter ? size.height / 2 : size.height;
    let mmPerPx: number;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const c = camera as THREE.OrthographicCamera;
      mmPerPx = (c.top - c.bottom) / c.zoom / height;
    } else {
      const c = camera as THREE.PerspectiveCamera;
      const dist = new THREE.Vector3().setFromMatrixPosition(c.matrixWorld).distanceTo(g.getWorldPosition(new THREE.Vector3()));
      mmPerPx = (2 * dist * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)) / height;
    }
    g.scale.setScalar(SCREEN_PX * mmPerPx);
  });
}

export function MoveGizmo({ ids, cur }: { ids: PointKey[]; cur: Current }) {
  const wheel = useApp((s) => turnsWheel(s.selection));
  const et = useApp((s) => wheelEt(s.geom));
  const positions = ids.map((k) => drawnAt(k, cur.state, et)).filter((p): p is Vec3 => Boolean(p));
  const group = useRef<THREE.Group>(null);
  const origin = useMemo(() => new THREE.Vector3(), []);
  const locks = useApp((s) => s.locks);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const damperArm = useApp((s) => s.geom.damperArm);
  const kind = useApp((s) => s.geom.kind);
  const layout = useApp((s) => layoutOf(s.geom));
  const steerMech = useApp((s) => s.geom.steerMechanism ?? 'rack');
  const steeredAxle = useApp((s) => !!s.geom.steeredAxle);
  const second = useApp((s) => s.geom.second);
  // Point editor's "along the line toward…": an extra (yellow) arrow along that line.
  const lineMove = useApp((s) => s.lineMove);
  const geom = useApp((s) => s.geom);
  const lineArrow = useMemo(() => {
    if (ids.length !== 1 || !lineMove || lineMove.id !== ids[0]) return null;
    const p = geom.points[lineMove.id], q = geom.points[lineMove.toward];
    const d = new THREE.Vector3(q[0].value - p[0].value, q[1].value - p[1].value, q[2].value - p[2].value);
    if (d.lengthSq() < 1e-12) return null;
    return { dir: d.normalize(), label: '→' };
  }, [ids, lineMove, geom]);
  if (positions.length) {
    origin.set(0, 0, 0);
    for (const p of positions) origin.add(new THREE.Vector3(p.x, p.y, p.z));
    origin.multiplyScalar(1 / positions.length);
  }

  // T7: the arrows and rings along the car's axes, or the reference's. V2: drawn along it as it stands at the corner's
  // travel and steering, and the arrows move along what is drawn; a turn is about the design's own.
  const sel = useApp((s) => s.selection), ref = useReference(geom, sel), state = cur.state;
  const { axes, of } = useMemo(() => axesFor(geom, sel, ref), [geom, sel, ref]);
  const shown = useMemo(() => (of ? axesFor(asDrawn(geom, (k) => drawnAt(k, state, et), state.spinAxis), sel, ref).axes : axes), [geom, sel, ref, of, axes, state, et]);
  const lines = useMemo(() => (of ? shown.map((v, i) => ({ dir: new THREE.Vector3(v.x, v.y, v.z), label: `${AXES[i]!.label}′` })) : null), [shown, of]);
  const stuck = (dir: THREE.Vector3) => ids.some((k) => ([0, 1, 2] as const).some((a) => Math.abs([dir.x, dir.y, dir.z][a]!) > 1e-9 && pointAxisLocked(locks, root, k, a, damperArm, kind, layout, steerMech, steeredAxle, second)));

  useScreenSize(group);
  if (!positions.length) return null;
  return (
    <>
    {(ids.length > 1 || wheel) && <Rings ids={ids} cur={cur} wheel={wheel} axes={axes} shown={shown} />}
    {wheel && sel && !(sel.kind === 'component' && sel.id === 'upright') && <OffsetArrow cur={cur} />}
    <group ref={group} position={[origin.x, origin.y, origin.z]}>
      <mesh>
        {ids.length > 1 ? <boxGeometry args={[0.16, 0.16, 0.16]} /> : <sphereGeometry args={[0.09, 16, 12]} />}
        <meshBasicMaterial color="#ffffff" depthTest={false} />
      </mesh>
      {lines ? ([0, 1, 2] as const).map((a) => <Arrow key={`own${a}`} axis={a} line={lines[a]!} origin={origin} ids={ids} locked={stuck(lines[a]!.dir)} />)
        : ([0, 1, 2] as const).map((a) => <Arrow key={a} axis={a} origin={origin} ids={ids} locked={ids.some((k) => pointAxisLocked(locks, root, k, a, damperArm, kind, layout, steerMech, steeredAxle, second))} />)}
      {lineArrow && (
        <Arrow line={lineArrow} origin={origin} ids={ids}
          locked={([0, 1, 2] as const).some((a) => Math.abs([lineArrow.dir.x, lineArrow.dir.y, lineArrow.dir.z][a]!) > 1e-9 && pointAxisLocked(locks, root, ids[0]!, a, damperArm, kind, layout, steerMech, steeredAxle, second))} />
      )}
    </group>
    </>
  );
}

/**
 * T8: the wheel offset (ET), on the tire's top: drag it and the tire slides on the hub's face, in or out. A dually has none.
 */
function OffsetArrow({ cur }: { cur: Current }) {
  const geom = useApp((s) => s.geom);
  const locked = useApp((s) => !!s.locks[lockKeys.field(rootOf(s.activeCorner, s.links), 'scalar', 'wheelOffset')]);
  const group = useRef<THREE.Group>(null), start = useRef(0);
  const { x, y, z } = cur.state.spinAxis, c = cur.state.points.wheelCenter, r = geom.scalars.tireDiameter.value / 2;
  const line = useMemo(() => ({ dir: new THREE.Vector3(x, y, z).normalize(), label: 'ET' }), [x, y, z]);
  // (Up the tire's middle plane.)
  const up = new THREE.Vector3(0, 1, 0).addScaledVector(line.dir, -line.dir.y).normalize();
  const origin = new THREE.Vector3(c.x, c.y, c.z).addScaledVector(up, r);
  useScreenSize(group);
  if (geom.dual) return null;
  return (
    <group ref={group} position={origin}>
      <Arrow line={line} origin={origin} ids={[]} locked={locked} lockedText="The wheel offset is locked."
        onStart={() => { start.current = wheelEt(useApp.getState().geom); }}
        onDelta={(by) => useApp.getState().setScalar('wheelOffset', String(Number((start.current - by).toFixed(1))))} />
    </group>
  );
}

/**
 * The move gizmo in the Vehicle view: at a point of the active corner drawn in the vehicle frame (inside
 * the posed chassis `frame`). A right-hand corner is the design mirrored, so its X arrow moves the design's
 * X the other way. Corners sharing the design move with it (mirrored): `onStart` says so.
 */
export function VehicleMoveGizmo({ ids, at, frame, mirrored, onStart }: { ids: PointKey[]; at: Vec3; frame: RefObject<THREE.Object3D | null>; mirrored: boolean; onStart: () => void }) {
  const group = useRef<THREE.Group>(null);
  const origin = useMemo(() => new THREE.Vector3(at.x, at.y, at.z), [at.x, at.y, at.z]);
  const locks = useApp((s) => s.locks);
  const root = useApp((s) => rootOf(s.activeCorner, s.links));
  const geom = useApp((s) => s.geom);
  useFrame(({ camera, size }) => {
    const g = group.current;
    if (!g) return;
    const wp = g.getWorldPosition(new THREE.Vector3());
    let mmPerPx: number;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const c = camera as THREE.OrthographicCamera;
      mmPerPx = (c.top - c.bottom) / c.zoom / size.height;
    } else {
      const c = camera as THREE.PerspectiveCamera;
      mmPerPx = (2 * c.position.distanceTo(wp) * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)) / size.height;
    }
    g.scale.setScalar(SCREEN_PX * mmPerPx);
  });
  return (
    <group ref={group} position={[at.x, at.y, at.z]}>
      <mesh>
        <sphereGeometry args={[0.09, 16, 12]} />
        <meshBasicMaterial color="#ffffff" depthTest={false} />
      </mesh>
      {([0, 1, 2] as const).map((a) => (
        <Arrow key={a} axis={a} origin={origin} ids={ids} frame={frame} sign={a === 0 && mirrored ? -1 : 1} onStart={onStart}
          locked={ids.some((k) => pointAxisLocked(locks, root, k, a, geom.damperArm, geom.kind, layoutOf(geom), geom.steerMechanism ?? 'rack', geom.steeredAxle, geom.second))} />
      ))}
    </group>
  );
}

/** X / Y / Z arrows at a point (in `frame`) that drive anything: each axis says whether it is locked (and why) and what a move does. */
export interface GizmoAxis { locked?: boolean; lockedText?: string; onStart: () => boolean; onDelta: (delta: number) => void }

export function AxisGizmo({ at, frame, axes }: { at: Vec3; frame: RefObject<THREE.Object3D | null>; axes: [GizmoAxis, GizmoAxis, GizmoAxis] }) {
  const group = useRef<THREE.Group>(null);
  const origin = useMemo(() => new THREE.Vector3(at.x, at.y, at.z), [at.x, at.y, at.z]);
  useFrame(({ camera, size }) => {
    const g = group.current;
    if (!g) return;
    const wp = g.getWorldPosition(new THREE.Vector3());
    let mmPerPx: number;
    if ((camera as THREE.OrthographicCamera).isOrthographicCamera) {
      const c = camera as THREE.OrthographicCamera;
      mmPerPx = (c.top - c.bottom) / c.zoom / size.height;
    } else {
      const c = camera as THREE.PerspectiveCamera;
      mmPerPx = (2 * c.position.distanceTo(wp) * Math.tan(THREE.MathUtils.degToRad(c.fov) / 2)) / size.height;
    }
    g.scale.setScalar(SCREEN_PX * mmPerPx);
  });
  return (
    <group ref={group} position={[at.x, at.y, at.z]}>
      <mesh>
        <sphereGeometry args={[0.09, 16, 12]} />
        <meshBasicMaterial color="#ffffff" depthTest={false} />
      </mesh>
      {([0, 1, 2] as const).map((a) => (
        <Arrow key={a} axis={a} origin={origin} ids={[]} frame={frame} locked={!!axes[a].locked} lockedText={axes[a].lockedText}
          onStart={axes[a].onStart} onDelta={axes[a].onDelta} />
      ))}
    </group>
  );
}
