/** Small reusable 3D pieces. Scene units are mm; axes map 1:1 (X outboard, Y up, Z forward). */
import { memo, useEffect, useLayoutEffect, useMemo, useRef } from 'react';
import * as THREE from 'three';
import { useThree } from '@react-three/fiber';
import { Line2 } from 'three/examples/jsm/lines/Line2.js';
import { LineGeometry } from 'three/examples/jsm/lines/LineGeometry.js';
import { LineSegments2 } from 'three/examples/jsm/lines/LineSegments2.js';
import { LineSegmentsGeometry } from 'three/examples/jsm/lines/LineSegmentsGeometry.js';
import { LineMaterial } from 'three/examples/jsm/lines/LineMaterial.js';
import { SafeHtml as Html } from './SafeHtml';
import type { Vec3 } from '../../core/math/vec3';
import { patchLoops } from './patchShape';

export type V3 = [number, number, number];
export const arr = (v: Vec3): V3 => [v.x, v.y, v.z];

const samePlace = (a: unknown, b: unknown): boolean => {
  if (Object.is(a, b)) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  if (Array.isArray(a)) return Array.isArray(b) && a.length === b.length && a.every((x, i) => samePlace(x, b[i]));
  if (!('x' in a) || !('x' in b)) return false;
  const p = a as Vec3, q = b as Vec3;
  return p.x === q.x && p.y === q.y && p.z === q.z;
};
/**
 * Whether a piece is drawn just as it was: its points compared by where they are. Every position of the car makes new
 * points for all of it, but what's on the chassis stays put in the chassis's own frame (round 37).
 */
const drawnTheSame = (a: object, b: object) => {
  const k = Object.keys(a), q = b as Record<string, unknown>;
  return k.length === Object.keys(b).length && k.every((n) => samePlace((a as Record<string, unknown>)[n], q[n]));
};

/**
 * A fat line (Line2) whose points update in place. drei's <Line> builds a new geometry for every change
 * of its points and disposes its material with it, so while the car moves (playback, dragging) every
 * line's material was thrown away each frame and the line shader recompiled: most of the playback lag.
 * Here one geometry and one material live as long as the line; the vertex buffer is rewritten.
 */
export const Line = memo(function Line({ points, color, lineWidth = 1, transparent = false, opacity = 1, dashed = false, dashSize = 1, gapSize = 1 }: {
  points: V3[]; color: string; lineWidth?: number; transparent?: boolean; opacity?: number; dashed?: boolean; dashSize?: number; gapSize?: number;
}) {
  const size = useThree((st) => st.size);
  // Both sides: a scene drawn mirrored (a right-hand corner in the Corner view) turns the lines' screen-space
  // quads round, and one-sided they'd be culled.
  const line = useMemo(() => { const m = new LineMaterial(); m.side = THREE.DoubleSide; return new Line2(new LineGeometry(), m); }, []);
  useEffect(() => () => { line.geometry.dispose(); line.material.dispose(); }, [line]);
  useLayoutEffect(() => {
    const m = line.material;
    m.color.set(color);
    m.linewidth = lineWidth;
    if (m.transparent !== transparent) { m.transparent = transparent; m.needsUpdate = true; }
    m.opacity = opacity;
    if (m.dashed !== dashed) m.dashed = dashed;
    m.dashSize = dashSize;
    m.gapSize = gapSize;
  }, [line, color, lineWidth, transparent, opacity, dashed, dashSize, gapSize]);
  useLayoutEffect(() => { line.material.resolution.set(size.width, size.height); }, [line, size.width, size.height]);
  useLayoutEffect(() => {
    if (points.length < 2) { line.visible = false; return; }
    line.visible = true;
    if (!setSegmentsInPlace(line.geometry, points)) {
      // A different number of points: a new geometry (rare).
      const g = new LineGeometry();
      g.setPositions(points.flat());
      line.geometry.dispose();
      line.geometry = g;
    }
    if (dashed) lineDistancesInPlace(line);
  }, [line, points, dashed]);
  return <primitive object={line} />;
}, drawnTheSame);

/** Separate straight pieces (each a pair of points) drawn as one: for marks that never change. */
const Pieces = memo(function Pieces({ pairs, color, lineWidth, opacity = 1 }: { pairs: V3[][]; color: string; lineWidth: number; opacity?: number }) {
  const size = useThree((st) => st.size);
  const lines = useMemo(() => {
    const g = new LineSegmentsGeometry();
    g.setPositions(pairs.flat(2));
    return new LineSegments2(g, new LineMaterial({ side: THREE.DoubleSide, linewidth: lineWidth, transparent: opacity < 1, opacity }));
  }, [pairs, lineWidth, opacity]);
  useEffect(() => () => { lines.geometry.dispose(); lines.material.dispose(); }, [lines]);
  useLayoutEffect(() => { lines.material.color.set(color); lines.material.resolution.set(size.width, size.height); }, [lines, color, size.width, size.height]);
  return <primitive object={lines} />;
});

/** Write a polyline into a line geometry's segment buffer when it has room for exactly these points. */
function setSegmentsInPlace(g: LineGeometry, pts: V3[]): boolean {
  const start = g.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute | undefined;
  const n = pts.length - 1;
  if (!start || start.data.array.length !== n * 6) return false;
  const a = start.data.array as Float32Array;
  for (let i = 0; i < n; i++) {
    const p = pts[i]!, q = pts[i + 1]!;
    a[6 * i] = p[0]; a[6 * i + 1] = p[1]; a[6 * i + 2] = p[2];
    a[6 * i + 3] = q[0]; a[6 * i + 4] = q[1]; a[6 * i + 5] = q[2];
  }
  start.data.needsUpdate = true;
  g.computeBoundingBox();
  g.computeBoundingSphere();
  return true;
}

/** Dash distances along the line, rewritten in place when the buffer exists. */
function lineDistancesInPlace(line: Line2) {
  const g = line.geometry;
  const d = g.getAttribute('instanceDistanceStart') as THREE.InterleavedBufferAttribute | undefined;
  const start = g.getAttribute('instanceStart') as THREE.InterleavedBufferAttribute;
  if (!d || d.data.array.length !== 2 * start.count) { line.computeLineDistances(); return; }
  const a = d.data.array as Float32Array;
  const s = start.data.array as Float32Array;
  let acc = 0;
  for (let i = 0; i < start.count; i++) {
    const len = Math.hypot(s[6 * i + 3]! - s[6 * i]!, s[6 * i + 4]! - s[6 * i + 1]!, s[6 * i + 5]! - s[6 * i + 2]!);
    a[2 * i] = acc; a[2 * i + 1] = acc + len; acc += len;
  }
  d.data.needsUpdate = true;
}

export const Joint = memo(function Joint({ p, color, r = 7 }: { p: Vec3; color: string; r?: number }) {
  return (
    <mesh position={arr(p)}>
      <sphereGeometry args={[r, 16, 12]} />
      <meshStandardMaterial color={color} />
    </mesh>
  );
}, drawnTheSame);

export const Seg = memo(function Seg({ a, b, color, width = 2, dashed = false, opacity = 1 }: {
  a: Vec3; b: Vec3; color: string; width?: number; dashed?: boolean; opacity?: number;
}) {
  return (
    <Line
      points={[arr(a), arr(b)]} color={color} lineWidth={width}
      dashed={dashed} dashSize={20} gapSize={12} transparent={opacity < 1} opacity={opacity}
    />
  );
}, drawnTheSame);

export const Polyline = memo(function Polyline({ pts, color, width = 2, opacity = 1, dashed = false }: {
  pts: Vec3[]; color: string; width?: number; opacity?: number; dashed?: boolean;
}) {
  if (pts.length < 2) return null;
  return (
    <Line
      points={pts.map(arr)} color={color} lineWidth={width}
      transparent={opacity < 1} opacity={opacity} dashed={dashed} dashSize={20} gapSize={12}
    />
  );
}, drawnTheSame);

/** Filled triangle whose vertices update in place (no geometry churn while animating). */
export const Tri = memo(function Tri({ a, b, c, color, opacity = 0.35 }: { a: Vec3; b: Vec3; c: Vec3; color: string; opacity?: number }) {
  const positions = useMemo(() => new Float32Array(9), []);
  const geom = useRef<THREE.BufferGeometry>(null);
  useLayoutEffect(() => {
    positions.set([a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z]);
    const g = geom.current;
    if (!g) return;
    g.getAttribute('position').needsUpdate = true;
    g.computeVertexNormals();
    g.computeBoundingSphere();
  }, [a, b, c, positions]);
  return (
    <mesh>
      <bufferGeometry ref={geom}>
        <bufferAttribute attach="attributes-position" args={[positions, 3]} />
      </bufferGeometry>
      {/* (Flat: one pass draws both sides. Without it three.js draws twice and looks its shader up again each time.) */}
      <meshStandardMaterial color={color} side={THREE.DoubleSide} forceSinglePass transparent opacity={opacity} depthWrite={false} />
    </mesh>
  );
}, drawnTheSame);

const circlePoints = (r: number, y: number, n = 72): V3[] =>
  Array.from({ length: n + 1 }, (_, i) => {
    const t = (i / n) * Math.PI * 2;
    return [r * Math.cos(t), y, r * Math.sin(t)];
  });

/**
 * Tire cross-section (radius vs. position across the tread), revolved about the spin axis:
 * sidewall from the rim up, quarter-circle shoulder, flat tread, shoulder, sidewall back down.
 * Same profile as the contact-patch math (docs/MATH.md § L3).
 */
function tireProfile(radius: number, width: number, shoulder: number, rimRadius: number): THREE.Vector2[] {
  const half = width / 2;
  const re = Math.max(0, Math.min(shoulder, half, radius - rimRadius));
  const pts: THREE.Vector2[] = [new THREE.Vector2(rimRadius, -half)];
  const arc = (cy: number, from: number, to: number) => {
    for (let i = 0; i <= 12; i++) {
      const t = from + ((to - from) * i) / 12;
      pts.push(new THREE.Vector2(radius - re + re * Math.cos(t), cy + re * Math.sin(t)));
    }
  };
  if (re > 0) {
    arc(-half + re, -Math.PI / 2, 0); // inboard shoulder: side → tread
    arc(half - re, 0, Math.PI / 2); // outboard shoulder: tread → side
  } else {
    pts.push(new THREE.Vector2(radius, -half), new THREE.Vector2(radius, half));
  }
  pts.push(new THREE.Vector2(rimRadius, half));
  return pts;
}

/** Tire with rounded shoulders, aligned with the spin axis, plus center-plane and tread-edge circles. */
export const Wheel = memo(function Wheel({ center, axis, radius, width, color, ghost = false, shoulder = 0, rimRadius, simple = false, fill, spin, name }: {
  center: Vec3; axis: Vec3; radius: number; width: number; color: string; ghost?: boolean;
  shoulder?: number; rimRadius?: number;
  /** Plain open cylinder (tread only), less busy than the full tire. */
  simple?: boolean;
  /** The tire's body colour, drawn stronger (round 10, L2: grip use); default: `color`, faint. */
  fill?: string;
  /**
   * Round 10, L5: the wheel turned this far about its axis (rad, right-handed about `axis`): drawn with spokes and
   * tread marks so the turning shows. None: no spokes (a still wheel).
   */
  spin?: number;
  /** The hub's group name (its place and turn, not the spin): the dynamic view's Locked camera finds it by this. */
  name?: string;
}) {
  const quat = useMemo(
    () => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(axis.x, axis.y, axis.z)),
    [axis],
  );
  const rim = rimRadius ?? radius * 0.62;
  const re = Math.max(0, Math.min(shoulder, width / 2, radius - rim));
  const geometry = useMemo(
    () => (ghost ? null : simple
      ? new THREE.CylinderGeometry(radius, radius, width, 72, 1, true)
      : new THREE.LatheGeometry(tireProfile(radius, width, shoulder, rim), 72)),
    [ghost, simple, radius, width, shoulder, rim],
  );
  useEffect(() => () => geometry?.dispose(), [geometry]);
  const mid = useMemo(() => circlePoints(radius, 0), [radius]);
  const outer = useMemo(() => circlePoints(radius, width / 2 - re), [radius, width, re]);
  const inner = useMemo(() => circlePoints(radius, -width / 2 + re), [radius, width, re]);
  const rimOut = useMemo(() => circlePoints(rim, width / 2), [rim, width]);
  const rimIn = useMemo(() => circlePoints(rim, -width / 2), [rim, width]);
  const turning = spin !== undefined && !ghost;
  // Spokes on the outer face (to the rim) and marks across the tread, turned with the wheel.
  const marks = useMemo(() => {
    if (!turning) return null;
    const spokes: V3[][] = [], tread: V3[][] = [];
    const hub = rim * 0.18, y = width / 2;
    for (let k = 0; k < 5; k++) {
      const a = (k * 2 * Math.PI) / 5;
      spokes.push([[hub * Math.cos(a), y, hub * Math.sin(a)], [rim * Math.cos(a), y, rim * Math.sin(a)]]);
    }
    const r = radius * 1.003, half = Math.max(1, width / 2 - re);
    for (let k = 0; k < 8; k++) {
      const a = (k * 2 * Math.PI) / 8 + Math.PI / 8;
      tread.push([[r * Math.cos(a), -half, r * Math.sin(a)], [r * Math.cos(a), half, r * Math.sin(a)]]);
    }
    return { spokes, tread };
  }, [turning, rim, radius, width, re]);
  return (
    <group position={arr(center)} quaternion={quat} {...(name ? { name } : {})}><group rotation={[0, turning ? spin! : 0, 0]}>
      {/* The far side, then the near one, each its own material: a two-sided one is switched between them, its shader
          looked up again, at every draw (round 37). */}
      {geometry && ([THREE.BackSide, THREE.FrontSide] as const).map((side) => (
        <mesh key={side} geometry={geometry}>
          <meshStandardMaterial color={fill ?? color} transparent opacity={fill ? 0.5 : 0.16} side={side} depthWrite={false} />
        </mesh>
      ))}
      <Line points={mid} color={color} lineWidth={ghost ? 1 : 1.5} transparent opacity={ghost ? 0.35 : 0.9} dashed={!ghost} dashSize={25} gapSize={15} />
      {!ghost && <Line points={outer} color={color} lineWidth={2} />}
      {!ghost && <Line points={inner} color={color} lineWidth={2} />}
      {!ghost && !simple && <Line points={rimOut} color={color} lineWidth={1} transparent opacity={0.45} />}
      {!ghost && !simple && <Line points={rimIn} color={color} lineWidth={1} transparent opacity={0.45} />}
      {marks && <Pieces pairs={marks.spokes} color={color} lineWidth={2} />}
      {marks && <Pieces pairs={marks.tread} color={color} lineWidth={1.5} opacity={0.8} />}
    </group></group>
  );
}, drawnTheSame);

/** A wheel, or a dually's two either side of the hub. */
export function Wheels({ dual, center, axis, name, ...rest }: React.ComponentProps<typeof Wheel> & { dual?: number | undefined }) {
  if (!dual) return <Wheel center={center} axis={axis} {...(name ? { name } : {})} {...rest} />;
  const at = (s: number) => ({ x: center.x + axis.x * s, y: center.y + axis.y * s, z: center.z + axis.z * s });
  return (
    <>
      {/* (The inner one carries the hub's name: the Locked camera's place.) */}
      <Wheel center={at(-dual / 2)} axis={axis} {...(name ? { name } : {})} {...rest} />
      <Wheel center={at(dual / 2)} axis={axis} {...rest} />
    </>
  );
}

/**
 * Round 39, T8 (the user: "the inner mating surface the hub connects to needs to be a clearer surface"): the hub's face
 * the wheel bolts to, solid, with its rim, its bore and five studs standing outboard; the hub behind it. Drawn at a
 * usual size (`radius`): only its place and turn are the design's.
 */
export const HubFace = memo(function HubFace({ center, axis, radius, color, strong }: { center: Vec3; axis: Vec3; radius: number; color: string; strong: boolean }) {
  const quat = useMemo(() => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(axis.x, axis.y, axis.z)), [axis]);
  const edge = useMemo(() => circlePoints(radius, 0.5), [radius]), bore = useMemo(() => circlePoints(radius * 0.36, 0.5), [radius]);
  const studs = useMemo(() => [0, 1, 2, 3, 4].map((k) => { const a = (k * 2 * Math.PI) / 5; return [radius * 0.72 * Math.cos(a), 11, radius * 0.72 * Math.sin(a)] as V3; }), [radius]);
  return (
    <group position={arr(center)} quaternion={quat}>
      <mesh position={[0, -6, 0]}>
        <cylinderGeometry args={[radius, radius, 12, 48]} />
        <meshStandardMaterial color={color} emissive={color} emissiveIntensity={strong ? 0.5 : 0.18} metalness={0.2} roughness={0.55} />
      </mesh>
      <mesh position={[0, -28, 0]}>
        <cylinderGeometry args={[radius * 0.5, radius * 0.42, 34, 32]} />
        <meshStandardMaterial color="#7d838c" metalness={0.3} roughness={0.6} />
      </mesh>
      {studs.map((s, i) => (
        <mesh key={i} position={s}>
          <cylinderGeometry args={[radius * 0.075, radius * 0.075, 22, 12]} />
          <meshStandardMaterial color="#c9ced6" metalness={0.3} roughness={0.5} />
        </mesh>
      ))}
      <Line points={edge} color="#ffffff" lineWidth={strong ? 2.5 : 1.5} />
      <Line points={bore} color="#2a2d32" lineWidth={2} />
    </group>
  );
}, drawnTheSame);

/** Force arrow: shaft from `from` along `vec` (already scaled to mm) with a cone head. */
export const Arrow = memo(function Arrow({ from, vec, color, width = 3 }: { from: Vec3; vec: Vec3; color: string; width?: number }) {
  const geo = useMemo(() => {
    const len = Math.hypot(vec.x, vec.y, vec.z);
    if (len < 1) return null;
    const dir = new THREE.Vector3(vec.x, vec.y, vec.z).divideScalar(len);
    const head = Math.min(45, Math.max(12, len * 0.25));
    const tip = new THREE.Vector3(from.x + vec.x, from.y + vec.y, from.z + vec.z);
    const base = tip.clone().addScaledVector(dir, -head);
    return {
      shaft: [[from.x, from.y, from.z], [base.x, base.y, base.z]] as V3[],
      headPos: tip.clone().addScaledVector(dir, -head / 2),
      quat: new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir),
      head,
    };
  }, [from, vec]);
  if (!geo) return null;
  return (
    <group>
      <Line points={geo.shaft} color={color} lineWidth={width} />
      <mesh position={geo.headPos} quaternion={geo.quat} scale={geo.head}>
        <coneGeometry args={[0.38, 1, 14]} />
        <meshBasicMaterial color={color} />
      </mesh>
    </group>
  );
}, drawnTheSame);

/** Invisible, clickable cylinder along a link (thin lines are hard to hit with the mouse). */
export const HitLink = memo(function HitLink({ a, b, radius }: { a: Vec3; b: Vec3; radius: number }) {
  const { position, quaternion, len } = useMemo(() => {
    const A = new THREE.Vector3(a.x, a.y, a.z);
    const B = new THREE.Vector3(b.x, b.y, b.z);
    const dir = B.clone().sub(A);
    const q = new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), dir.clone().normalize());
    return { position: A.add(B).multiplyScalar(0.5), quaternion: q, len: dir.length() };
  }, [a, b]);
  return (
    // (One shape, stretched: a length of its own would build it again at every position.)
    <mesh position={position} quaternion={quaternion} scale={[radius, len, radius]}>
      <cylinderGeometry args={[1, 1, 1, 8, 1]} />
      <meshBasicMaterial transparent opacity={0} depthWrite={false} colorWrite={false} />
    </mesh>
  );
}, drawnTheSame);

/** Coilover between two mounts: damper body + shaft, with a helical spring drawn around it (or one of them alone). */
export const Coilover = memo(function Coilover({ a, b, color, coils = 9, radius = 26, what = 'coilover' }: { a: Vec3; b: Vec3; color: string; coils?: number; radius?: number; what?: 'spring' | 'damper' | 'coilover' }) {
  const geo = useMemo(() => {
    const A = new THREE.Vector3(a.x, a.y, a.z);
    const B = new THREE.Vector3(b.x, b.y, b.z);
    const axis = B.clone().sub(A);
    const len = axis.length();
    const u = axis.clone().normalize();
    const helper = Math.abs(u.y) < 0.9 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    const e1 = new THREE.Vector3().crossVectors(u, helper).normalize();
    const e2 = new THREE.Vector3().crossVectors(u, e1);
    // Spring occupies the middle 76% of the length (spring seats at 12% from each end).
    const start = 0.12 * len;
    const span = 0.76 * len;
    const n = coils * 24;
    const helix: V3[] = [];
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const ang = t * coils * Math.PI * 2;
      const p = A.clone().addScaledVector(u, start + span * t)
        .addScaledVector(e1, radius * Math.cos(ang)).addScaledVector(e2, radius * Math.sin(ang));
      helix.push([p.x, p.y, p.z]);
    }
    const bodyEnd = A.clone().addScaledVector(u, 0.55 * len);
    return { helix, body: [[A.x, A.y, A.z], [bodyEnd.x, bodyEnd.y, bodyEnd.z]] as V3[], shaft: [[bodyEnd.x, bodyEnd.y, bodyEnd.z], [B.x, B.y, B.z]] as V3[] };
  }, [a, b, coils, radius]);
  return (
    <group>
      {what !== 'spring' && <Line points={geo.body} color={what === 'damper' ? color : '#6b7280'} lineWidth={what === 'damper' ? 7 : 9} />}
      {what !== 'spring' && <Line points={geo.shaft} color="#cbd2dc" lineWidth={3} />}
      {what !== 'damper' && <Line points={geo.helix} color={color} lineWidth={2} />}
    </group>
  );
}, drawnTheSame);

/** Filled contact patch with its outline, lifted slightly off the ground (a dually's two apart). */
export const PatchMesh = memo(function PatchMesh({ outline, color }: { outline: Vec3[]; color: string }) {
  const lift = 0.6;
  const loops = useMemo(() => patchLoops(outline), [outline]);
  const geometry = useMemo(() => {
    const pos: number[] = [], put = (q: Vec3) => pos.push(q.x, q.y + lift, q.z);
    for (const { rungs } of loops) for (let i = 0; i + 1 < rungs.length; i++) {
      const [a, b] = rungs[i]!, [c, d] = rungs[i + 1]!;
      put(a); put(b); put(c); put(c); put(b); put(d);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    return g;
  }, [loops]);
  useEffect(() => () => geometry.dispose(), [geometry]);
  return (
    <group>
      <mesh geometry={geometry}>
        <meshBasicMaterial color={color} transparent opacity={0.55} side={THREE.DoubleSide} forceSinglePass depthWrite={false} />
      </mesh>
      {loops.map((l, i) => <Line key={i} points={l.loop.map((q) => [q.x, q.y + lift, q.z] as V3)} color={color} lineWidth={2} />)}
    </group>
  );
}, drawnTheSame);

export function Label({ p, text }: { p: Vec3; text: string }) {
  return (
    <Html position={arr(p)} style={{ pointerEvents: 'none' }}>
      <div className="scene-label">{text}</div>
    </Html>
  );
}
