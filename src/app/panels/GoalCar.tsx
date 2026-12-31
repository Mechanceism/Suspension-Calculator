/**
 * Round 39, W1: the car of a goal or a limit, drawn and played (goalCar.ts works out what is where). Its own small 3D
 * view: turn it by dragging, as the main one; Play moves it through its travel, its turn or its load, or drag the slider.
 * It plays three times by itself when a goal is picked, then rests at the end that shows the most.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode, type RefObject } from 'react';
import { Canvas, useFrame, useThree } from '@react-three/fiber';
import { CameraControls, OrthographicCamera } from '@react-three/drei';
import * as THREE from 'three';
import type { Vec3 } from '../../core/math/vec3';
import { isLeft, type ChassisPose } from '../../core/vehicle/vehicle';
import type { CarCorner, CarFrame, CarMark, CarScene, GhostWheel, Reading, Role, Said, Shell, View } from '../goalCar';
import { useCanvasSettings } from '../device';
import { PAINT_NONE, type PieceKey } from '../strengthPaint';
import { toDisplay, useDisplay } from '../units';
import { GroundGrid } from '../viewport/GroundGrid';
import { linkageShape } from '../viewport/linkageShape';
import { Arrow, Coilover, Joint, Line, Polyline, Seg, Tri, Wheels } from '../viewport/primitives';
import { COLORS, CustomDrawing } from '../viewport/Scene';
import { DevProjectBridge } from '../viewport/Viewport';
import { fmt } from './FieldRows';
import { Slider } from './Slider';

const COLOR: Record<Role, string> = { now: '#5b9cf5', aim: '#4cd08e', allowed: '#4cd08e', was: '#8f97a3', part: '#7b8490', force: '#f5d547', warn: '#ef5f5f' };
const FAINT = '#59616c';
type V3 = [number, number, number];
const arr = (v: Vec3): V3 => [v.x, v.y, v.z];

// ---------------------------------------------------------------- the pieces

const BEAMS = ['beam4', 'beam3', 'beamWatts', 'beamLeaf', 'twistBeam'];
function Corner({ c }: { c: CarCorner }) {
  const p = c.pts, one = BEAMS.includes(c.kind), sh = linkageShape(p, c.kind, one ? (isLeft(c.id) ? 'left' : 'right') : 'whole');
  const painted = !!c.paint, w = c.bright ? 3 : 1.5, o = c.bright ? 1 : 0.4;
  const col = (k: PieceKey, usual: string) => (painted ? c.paint![k] ?? PAINT_NONE : c.bright ? usual : FAINT);
  const joint = (q: Vec3, k: PieceKey, usual: string) => c.bright && c.kind !== 'custom' && <Joint p={q} color={col(k, usual)} r={painted ? 13 : 9} />;
  return (
    <group>
      {sh.ucaTri && c.bright && <Tri a={sh.ucaTri[0]} b={sh.ucaTri[1]} c={sh.ucaTri[2]} color={painted ? PAINT_NONE : COLORS.uca} opacity={0.22} />}
      {sh.lcaTri && c.bright && <Tri a={sh.lcaTri[0]} b={sh.lcaTri[1]} c={sh.lcaTri[2]} color={painted ? PAINT_NONE : COLORS.lca} opacity={0.22} />}
      {sh.uca.map(([a, b], i) => <Seg key={`u${i}`} a={a} b={b} color={col(`uca${i}` as PieceKey, COLORS.uca)} width={painted ? w + 2 : w} opacity={o} />)}
      {sh.lca.map(([a, b], i) => <Seg key={`l${i}`} a={a} b={b} color={col(`lca${i}` as PieceKey, COLORS.lca)} width={painted ? w + 2 : w} opacity={o} />)}
      {c.kind !== 'macpherson' && joint(p.ucaOut, 'ucaOut', COLORS.uca)}
      {joint(p.lcaOut, 'lcaOut', COLORS.lca)}
      <Polyline pts={sh.upright} color={col('upright', COLORS.upright)} width={w} opacity={o} />
      {c.kind === 'custom' && <CustomDrawing p={p} width={w} opacity={o} />}
      {((!one && c.kind !== 'custom') || (!!p.crossTieRod && isLeft(c.id))) && <Seg a={p.trInner} b={p.trOuter} color={col('tieRod', COLORS.tieRod)} width={painted ? w + 2 : w} opacity={o} />}
      {p.crossTieRod && isLeft(c.id) && <Seg a={p.crossTieRod[0]} b={p.crossTieRod[1]} color={c.bright ? COLORS.tieRod : FAINT} width={w} opacity={o} />}
      {p.damperChassis && p.damperArm && (c.bright ? <Coilover a={p.damperChassis} b={p.damperArm} color={col('spring', COLORS.spring)} radius={22} coils={7} /> : <Seg a={p.damperChassis} b={p.damperArm} color={FAINT} width={w} opacity={o} />)}
      {p.secondChassis && p.secondArm && c.bright && <Coilover a={p.secondChassis} b={p.secondArm} color={col('second', COLORS.second)} radius={16} coils={7} />}
      {p.rockerPivot1 && p.pushrodUpper && p.pushrodLower && p.damperArm && c.bright && (
        <>
          <Polyline pts={[p.rockerPivot1, p.pushrodUpper, p.damperArm, p.rockerPivot1]} color={col('rocker', COLORS.spring)} width={w} />
          <Seg a={p.pushrodLower} b={p.pushrodUpper} color={col('pushrod', COLORS.tieRod)} width={w} />
        </>
      )}
      <Wheels dual={c.profile.dualSpacing} center={c.center} axis={c.axis} radius={c.profile.radius} width={c.profile.width} rimRadius={c.profile.rimRadius} shoulder={c.profile.shoulderRadius}
        color={painted ? PAINT_NONE : c.bright ? COLORS.wheel : FAINT} simple={!c.bright} {...(c.tint ? { fill: c.tint } : {})} />
    </group>
  );
}

const CIRCLE = Array.from({ length: 65 }, (_, i): [number, number] => [Math.cos((i * Math.PI) / 32), Math.sin((i * Math.PI) / 32)]);
/** A wheel somewhere else (the target, a limit, the start): the outline of its tire. */
function Ghost({ g }: { g: GhostWheel }) {
  const quat = useMemo(() => new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), new THREE.Vector3(g.axis.x, g.axis.y, g.axis.z)), [g.axis]);
  const { radius: r, width, dualSpacing: dual = 0 } = g.profile, h = width / 2 + dual / 2;
  const lines = useMemo(() => {
    const at = (y: number): V3[] => CIRCLE.map(([c, s]) => [r * c, y, r * s]);
    return [at(-h), at(h), ...[0, 16, 32, 48].map((i): V3[] => { const [c, s] = CIRCLE[i]!; return [[r * c, -h, r * s], [r * c, h, r * s]]; })];
  }, [r, h]);
  return <group position={arr(g.center)} quaternion={quat}>{lines.map((p, i) => <Line key={i} points={p} color={COLOR[g.role]} lineWidth={g.role === 'was' ? 1.5 : 2.25} transparent opacity={g.role === 'was' ? 0.75 : 1} dashed={g.role !== 'was'} dashSize={r * 0.11} gapSize={r * 0.07} />)}</group>;
}

/** The body: a see-through shape so the suspension stays in view, or only its outline. */
function Body({ shell, pose, role }: { shell: Shell; pose: ChassisPose; role?: Role }) {
  const { faces, edges } = useMemo(() => {
    const pos: number[] = [], edges: V3[][] = [];
    const solid = (side: [number, number][], half: (y: number) => number) => {
      const at = (i: number, s: number): V3 => { const [z, y] = side[(i + side.length) % side.length]!; return [s * half(y), y, z]; };
      for (const t of THREE.ShapeUtils.triangulateShape(side.map(([z, y]) => new THREE.Vector2(z, y)), [])) for (const s of [-1, 1]) for (const i of t) pos.push(...at(i!, s));
      side.forEach((_, i) => { const [a, b, c, d] = [at(i, -1), at(i, 1), at(i + 1, 1), at(i + 1, -1)]; pos.push(...a, ...b, ...c, ...a, ...c, ...d); edges.push([a, b]); });
      for (const s of [-1, 1]) edges.push([...side.map((_, i) => at(i, s)), at(0, s)]);
    };
    const belt = shell.cabin[0]![1], roof = shell.cabin[1]![1];
    solid(shell.low, () => shell.half);
    solid(shell.cabin, (y) => shell.half + (shell.roof - shell.half) * Math.min(1, Math.max(0, (y - belt) / (roof - belt))));
    return { faces: new Float32Array(pos), edges };
  }, [shell]);
  const color = role ? COLOR[role] : '#aeb8c6';
  return (
    <group position={[0, pose.heave, 0]} rotation={[pose.pitch, 0, pose.roll, 'ZXY']}>
      {!role && (
        <mesh>
          <bufferGeometry><bufferAttribute attach="attributes-position" args={[faces, 3]} /></bufferGeometry>
          <meshBasicMaterial color={color} transparent opacity={0.055} side={THREE.DoubleSide} depthWrite={false} />
        </mesh>
      )}
      {edges.map((e, i) => <Line key={i} points={e} color={color} lineWidth={role === 'aim' || role === 'allowed' ? 1.75 : 1.25} transparent opacity={role ? 0.9 : 0.42} dashed={role === 'aim' || role === 'allowed'} dashSize={55} gapSize={35} />)}
    </group>
  );
}

function Fill({ pts, color, opacity }: { pts: Vec3[]; color: string; opacity: number }) {
  return <>{pts.slice(2).map((q, i) => <Tri key={i} a={pts[0]!} b={pts[i + 1]!} c={q} color={color} opacity={opacity} />)}</>;
}
function Mark({ m, dot }: { m: CarMark; dot: number }) {
  const color = 'color' in m && m.color ? m.color : COLOR[m.role], strong = m.role === 'now' || m.role === 'warn';
  switch (m.t) {
    case 'line': return <Seg a={m.a} b={m.b} color={color} width={strong ? 3 : m.role === 'part' ? 1.25 : 2} dashed={m.role === 'aim' || m.role === 'allowed'} opacity={m.role === 'part' ? 0.6 : 1} />;
    case 'path': return <Polyline pts={m.pts} color={color} width={m.role === 'part' ? 1.5 : 2} opacity={m.role === 'part' ? 0.75 : 1} />;
    case 'dot': return <Joint p={m.p} color={color} r={strong ? dot : dot * 0.8} />;
    case 'arrow': return <Arrow from={m.from} vec={m.vec} color={color} width={3.5} />;
    case 'fill': return <Fill pts={m.pts} color={color} opacity={m.role === 'part' ? 0.3 : m.role === 'allowed' ? 0.2 : 0.65} />;
  }
}

// ---------------------------------------------------------------- the camera and the words

/** Azimuth and height of the standard looks, °. (From the side: the front of the car to the left.) */
const LOOK: Record<View, [number, number]> = { front: [0, 1.5], rear: [180, 1.5], side: [90, 1.5], top: [180, 89.9], high: [28, 34], low: [24, 13], near: [22, 24], chase: [198, 24] };

/** Puts the camera on the scene when another one is shown, or when asked. */
function Look({ scene, nonce, moved }: { scene: CarScene; nonce: string; moved: () => void }) {
  const ref = useRef<ComponentRef<typeof CameraControls>>(null);
  const camera = useThree((s) => s.camera) as THREE.OrthographicCamera, size = useThree((s) => s.size);
  const done = useRef('');
  useEffect(() => {
    const c = ref.current;
    if (!c || size.width < 20 || size.height < 20) return;
    // (The controls are made anew with the scene's own camera.)
    const key = `${nonce}|${size.width}x${size.height}|${camera.uuid}`;
    if (done.current === key) return;
    done.current = key;
    const [az, el] = LOOK[scene.view].map((d) => (d * Math.PI) / 180) as [number, number];
    const back = new THREE.Vector3(Math.sin(az) * Math.cos(el), Math.sin(el), Math.cos(az) * Math.cos(el)), right = new THREE.Vector3(Math.cos(az), 0, -Math.sin(az)), up = back.clone().cross(right);
    // (Their whole box: from a corner of it, two opposite points say little of its size.)
    const box = new THREE.Box3().setFromPoints(scene.fit.map((q) => new THREE.Vector3(q.x, q.y, q.z))), pts = [0, 1, 2, 3, 4, 5, 6, 7].map((i) => new THREE.Vector3(i & 1 ? box.max.x : box.min.x, i & 2 ? box.max.y : box.min.y, i & 4 ? box.max.z : box.min.z));
    const [u, v, w] = [right, up, back].map((d) => { const s = pts.map((p) => p.dot(d)); return [Math.min(...s), Math.max(...s)] as [number, number]; });
    const middle = new THREE.Vector3().addScaledVector(right, (u![0] + u![1]) / 2).addScaledVector(up, (v![0] + v![1]) / 2).addScaledVector(back, (w![0] + w![1]) / 2);
    const eye = middle.clone().addScaledVector(back, 20000);
    void c.setLookAt(eye.x, eye.y, eye.z, middle.x, middle.y, middle.z, false);
    // (Room for the labels at the edges.)
    void c.zoomTo(Math.min((size.width - 90) / Math.max(1, u![1] - u![0]), (size.height - 70) / Math.max(1, v![1] - v![0])), false);
  }, [scene, nonce, size.width, size.height, camera]);
  return <CameraControls ref={ref} makeDefault smoothTime={0.12} draggingSmoothTime={0.05} onStart={moved} />;
}

interface Tag { p: Vec3; said: Said; role: Role }
const tagsOf = (f: CarFrame): Tag[] => f.marks.flatMap((m): Tag[] => {
  if (m.t === 'fill' || m.t === 'path' || !m.label || (m.label.text === '' && m.label.v === undefined)) return [];
  const p = m.t === 'dot' ? m.p : m.t === 'line' ? m.b : { x: m.from.x + m.vec.x, y: m.from.y + m.vec.y, z: m.from.z + m.vec.z };
  return [{ p, said: m.label, role: m.role }];
});
/** Moves each label to its point on every frame drawn, clear of the ones before it. */
function TagSync({ tags, layer }: { tags: Tag[]; layer: RefObject<HTMLDivElement | null> }) {
  const v = useMemo(() => new THREE.Vector3(), []);
  useFrame(({ camera, size }) => {
    const el = layer.current;
    if (!el) return;
    const taken: { x: number; y: number; w: number }[] = [];
    tags.forEach((t, i) => {
      const n = el.children[i] as HTMLElement | undefined;
      if (!n) return;
      v.set(t.p.x, t.p.y, t.p.z).project(camera);
      const w = n.offsetWidth, x = Math.min(size.width - w / 2 - 4, Math.max(w / 2 + 4, ((v.x + 1) / 2) * size.width));
      let y = Math.min(size.height - 14, Math.max(24, ((1 - v.y) / 2) * size.height - 16));
      for (let k = 0; k < 6; k++) { const hit = taken.find((q) => Math.abs(q.x - x) < (q.w + w) / 2 + 4 && Math.abs(q.y - y) < 19); if (!hit) break; y = hit.y - 19 < 24 ? hit.y + 19 : hit.y - 19; }
      taken.push({ x, y, w });
      n.style.transform = `translate(${x.toFixed(1)}px, ${y.toFixed(1)}px) translate(-50%, -50%)`;
    });
  });
  return null;
}
/** A view that only draws when something changed draws the new frame. */
function DrawAgain({ on }: { on: unknown }) {
  const invalidate = useThree((s) => s.invalidate);
  useLayoutEffect(() => invalidate(), [on, invalidate]);
  return null;
}

// ---------------------------------------------------------------- playing it

/** Where the slider is, `t` seconds into the play: back and forth from rest, or through and again. */
export function placeAt(c: CarScene['control'], t: number): number {
  if (c.once) { const k = t % (c.seconds + 1); return c.lo + (c.hi - c.lo) * Math.min(1, k / Math.max(c.seconds, 0.01)); }
  const a = (2 * Math.PI * t) / c.seconds;
  if (c.lo < c.rest && c.hi > c.rest) { const s = Math.sin(a); return c.rest + s * (s > 0 ? c.hi - c.rest : c.rest - c.lo); }
  // (A load comes on, holds a moment, and goes.)
  return c.lo + (c.hi - c.lo) * Math.min(1, 0.55 * (1 - Math.cos(a)));
}
const TIMES = 3;
const quiet = () => typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches;
/** Where it rests when not playing: where there is the most to see. */
const restAt = (c: CarScene['control']) => (c.once ? (c.rest === c.hi ? c.hi : c.lo) : c.hi);

export function GoalCar({ scene, nonce, roles, onCase, side }: {
  scene: CarScene;
  /** Changes when another goal is shown: the camera and the play start again. */
  nonce: string;
  /** What the colors mean here. */
  roles: { was: boolean; aim: boolean; allowed: boolean };
  onCase?: (i: number) => void;
  /** Beside it: the graph, following the slider. */
  side?: (x: number, put: (x: number) => void) => ReactNode;
}) {
  const disp = useDisplay(), gpu = useCanvasSettings();
  const control = scene.control, moves = control.hi > control.lo && control.seconds > 0;
  const [play, setPlay] = useState(() => moves && !quiet());
  const [share, setShare] = useState(() => (restAt(control) - control.lo) / (control.hi - control.lo || 1));
  const [turned, setTurned] = useState(false), [again, setAgain] = useState(0);
  const now = useRef(control);
  now.current = control;
  const since = useRef(0), alone = useRef(true);
  useEffect(() => {
    if (!play) return;
    let raf = 0, was = performance.now(), drawn = 0;
    const step = (t: number) => {
      const c = now.current, end = (c.once ? c.seconds + 1 : c.seconds) * (c.seconds > 12 ? 1 : TIMES);
      // (A tab in the background doesn't jump ahead.)
      since.current += Math.min(0.1, (t - was) / 1000);
      was = t;
      if (alone.current && since.current >= end) { setShare((restAt(c) - c.lo) / (c.hi - c.lo || 1)); setPlay(false); return; }
      if (t - drawn > 30) { drawn = t; setShare((placeAt(c, since.current) - c.lo) / (c.hi - c.lo || 1)); }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [play]);
  const x = control.lo + share * (control.hi - control.lo);
  const put = (v: number) => { setPlay(false); setShare((Math.min(control.hi, Math.max(control.lo, v)) - control.lo) / (control.hi - control.lo || 1)); };
  const start = () => {
    alone.current = false;
    // (From where the slider is, when it runs through once.)
    since.current = control.once ? (share > 0.995 ? 0 : share * control.seconds) : 0;
    setPlay(true);
  };
  const frame = useMemo(() => scene.frame(x), [scene, x]);
  const tags = tagsOf(frame), layer = useRef<HTMLDivElement>(null);
  const said = (r: Reading | Said) => { if (r.text !== undefined) return r.text; if (r.v === undefined) return '–'; const t = disp.text(fmt(r.v, r.digits ?? 1), r.unit ?? ''); return `${t.text}${t.unit ? ` ${t.unit}` : ''}`; };
  const conv = disp.conv(control.unit), per = toDisplay(1, conv) - toDisplay(0, conv);
  const spread = Math.max(...scene.fit.map((p) => Math.hypot(p.x - scene.fit[0]!.x, p.y - scene.fit[0]!.y, p.z - scene.fit[0]!.z)));
  const bg = useMemo(() => getComputedStyle(document.documentElement).getPropertyValue('--viewport-bg').trim() || '#16191e', []);
  return (
    <div className={`goal-car${side ? ' with-side' : ''}`}>
      <figure className="goal-chart">
        <figcaption>
          {scene.title}
          {scene.times > 1 && <b className="goal-times" title={`Small changes are hard to see, so ${scene.timesOf} is drawn ${scene.times} times as large. The numbers are the real ones.`}>{scene.timesOf} drawn {scene.times}× larger</b>}
          {scene.cases && onCase && (scene.cases.names.length <= 6
            ? <span className="goal-roots" role="group" aria-label="Load case">{scene.cases.names.map((n, i) => <button key={`${n}${i}`} className={`chip${i === scene.cases!.at ? ' on' : ''}`} onClick={() => onCase(i)}>{n}</button>)}</span>
            : <select value={scene.cases.at} onChange={(e) => onCase(Number(e.target.value))} aria-label="Load case">{scene.cases.names.map((n, i) => <option key={`${n}${i}`} value={i}>{n}</option>)}</select>)}
          <span className="muted key">{roles.was && <><i className="k-start" />start</>}{roles.aim && <><i className="k-aim" />target</>}{roles.allowed && <><i className="k-allowed" />allowed</>}</span>
        </figcaption>
        <div className="goal-stage viewport">
          <Canvas key={gpu.key} dpr={gpu.dpr} gl={gpu.gl} frameloop="demand" style={{ position: 'absolute', inset: 0 }} aria-label={`${scene.title}. ${scene.read(x).map((r) => `${r.name}: ${said(r)}`).join('. ')}`}>
            <color attach="background" args={[bg]} />
            <ambientLight intensity={0.9} /><directionalLight position={[3000, 6000, 4000]} intensity={1.4} />
            <OrthographicCamera makeDefault position={[0, 300, 20000]} zoom={0.3} near={1} far={400000} />
            <Look scene={scene} nonce={`${nonce}|${again}`} moved={() => setTurned(true)} />
            <DevProjectBridge />
            <GroundGrid position={[0, scene.ground - 4, 0]} fadeDistance={9000} cellColor="#262b34" sectionColor="#343b47" />
            <Body shell={scene.shell} pose={frame.body} />
            {frame.outlines.map((o, i) => <Body key={`${o.role}${i}`} shell={scene.shell} pose={o.pose} role={o.role} />)}
            {frame.corners.map((c) => <Corner key={c.id} c={c} />)}
            {frame.ghosts.map((g, i) => <Ghost key={i} g={g} />)}
            {frame.marks.map((m, i) => <Mark key={`${m.t}${i}`} m={m} dot={Math.min(22, Math.max(6, spread * 0.009))} />)}
            <TagSync tags={tags} layer={layer} />
            <DrawAgain on={frame} />
          </Canvas>
          <div className="label-layer" ref={layer}>{tags.map((t, i) => <div key={i} className={`goal-tag ${t.role}`}>{said(t.said)}</div>)}</div>
          {turned && <button className="goal-look" onClick={() => { setTurned(false); setAgain((n) => n + 1); }} title="Look at it as it opened">Reset view</button>}
        </div>
        {moves && (
          <div className="goal-play">
            <button className="goal-play-btn" onClick={() => (play ? setPlay(false) : start())} title={play ? 'Stop here' : 'Play it over and over'}>{play ? '❚❚ Pause' : '▶ Play'}</button>
            <label><span>{control.name} <b>{fmt(toDisplay(x, conv), conv.identity ? control.digits : Math.max(control.digits, 2))} {conv.unit}</b></span>
              <Slider min={control.lo} max={control.hi} step={(control.hi - control.lo) / 400} value={x} onChange={put} reset={control.rest} per={per} unit={conv.unit ? ` ${conv.unit}` : ''} centred={false} />
              <span className="goal-ends muted"><span>{control.ends[0]}</span><span>{control.ends[1]}</span></span></label>
          </div>
        )}
        <dl className="goal-live">{scene.read(x).map((r) => <div key={r.name}><dt>{r.name}</dt><dd>{said(r)}</dd></div>)}</dl>
        {scene.note && <p className="hint">{disp.local(scene.note)}</p>}
      </figure>
      {side && <div className="goal-side">{side(x, put)}</div>}
    </div>
  );
}
