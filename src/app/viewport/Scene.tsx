import { createContext, useContext, useMemo, useRef, useState } from 'react';
import { useDesignApp } from '../designOverride';
import { GroundGrid } from './GroundGrid';
import { useStrengthHover } from '../strengthTable';
import type { ThreeEvent } from '@react-three/fiber';
import type * as THREE from 'three';
import { vec3, sub, add, scale, normalize, length, type Vec3 } from '../../core/math/vec3';
import { closestPointOnLine, lineThrough } from '../../core/math/geom';
import { DoubleWishbone, isBeam, type CornerPoints, type CornerState } from '../../core/suspension/doubleWishbone';
import type { Characteristics } from '../../core/suspension/characteristics';
import type { LoadedCorner } from '../../core/suspension/loaded';
import { anyAxisLocked } from '../locks';
import { layoutOf, activePointKeys, useApp, mountedTireWidth, POINT_NAMES, forCorner, selectedPoints, rootOf, wheelEt, type AnchorId, type ComponentId, type PointKey, type VisKey } from '../store';
import type { Model, Sample, Current } from '../useModel';
import { STATE_KEY, anchorPosition, drawnAt } from '../anchors';
import { Joint, Seg, Polyline, Tri, Wheel, Wheels, Label, PatchMesh, Coilover, HitLink, HubFace, Arrow } from './primitives';
import { MoveGizmo, AxisGizmo, SceneFrame } from './JointGizmo';
import { edgeId, edgesOf, edgesToPick } from '../edges';
import { componentDefs, ownersOf } from '../components';
import { linkageShape, customShape } from './linkageShape';
import { MeasureOverlay } from './MeasureOverlay';
import { DimensionsOverlay } from './DimensionsOverlay';

export const COLORS = {
  chassis: '#8b93a1',
  /** Locked joints (fixed for the optimizer). */
  locked: '#ffd60a',
  uca: '#5b9cf5',
  lca: '#36c2b4',
  upright: '#f0a03c',
  tieRod: '#d36ef0',
  wheel: '#c9ced6',
  steering: '#f5d547',
  ic: '#ff6b6b',
  rc: '#7ee081',
  ground: '#3a4150',
  patch: '#ffb347',
  spring: '#ff7eb6',
  second: '#e58bff',
  select: '#ffffff',
};

const TRAIL_KEYS: { key: keyof CornerPoints; color: string }[] = [
  { key: 'ucaOut', color: COLORS.uca },
  { key: 'lcaOut', color: COLORS.lca },
  { key: 'trOuter', color: COLORS.tieRod },
  { key: 'wheelCenter', color: COLORS.upright },
  { key: 'contact', color: COLORS.wheel },
];

/** Ignore clicks that were really camera drags. */
const isDrag = (e: ThreeEvent<MouseEvent>) => e.delta > 4;

/** True when a pickable joint is anywhere under the pointer (joints win over parts, e.g. inside the tire). */
const jointUnderPointer = (e: ThreeEvent<MouseEvent | PointerEvent>, hub = true) =>
  e.intersections.some((i) => {
    for (let o: THREE.Object3D | null = i.object; o; o = o.parent) if (o.userData.joint) return hub || !o.userData.hub;
    return false;
  });

const isIn = (i: { object: THREE.Object3D }, mark: 'edge' | 'through') => { for (let o: THREE.Object3D | null = i.object; o; o = o.parent) if (o.userData[mark]) return true; return false; };
/**
 * V1: what is under the pointer, nearest first, but a line seen through the tire or the hub's face before them: the
 * knuckle is inside the wheel, which would take every click on its sides.
 */
export function linesFirst<T extends { object: THREE.Object3D }>(items: T[]): T[] {
  const k = items.findIndex((i) => isIn(i, 'edge'));
  return k > 0 && items.slice(0, k).every((i) => isIn(i, 'through')) ? [items[k]!, ...items.slice(0, k), ...items.slice(k + 1)] : items;
}

/** Upright spindle: from the wheel center to its foot on the steering axis. */
function spindleFoot(p: CornerPoints): Vec3 {
  return closestPointOnLine(lineThrough(p.steerLower, p.steerUpper), p.wheelCenter);
}

/**
 * Round 16, R2: false in Results → Corners — the corners are shown and measured, never selected or moved (that is
 * the Corner page's work; the car drawn may be a snapshot).
 */
export const SceneEditable = createContext(true);
/**
 * Round 22, W3: false in All's quarters other than the active corner's — their parts can still be clicked (the press
 * makes that corner the active one first), but the selection, the move arrows and a measurement show in the active
 * corner's quarter only (they belong to the active corner).
 */
export const SceneActive = createContext(true);

const EDGE_VIS: Record<ComponentId, VisKey> = { chassis: 'chassis', rack: 'chassis', uca: 'uca', lca: 'lca', upright: 'upright', tieRod: 'tieRod', spring: 'spring', second: 'spring', wheel: 'wheel' };

/**
 * Round 39, L1 and T6 (the user: "Parts and edges shouldn't be 2 seperate selections. Both can exist at the same time"):
 * the edges, picked by a click on their line, beside the parts, picked by a click on their face; Shift or Ctrl adds an
 * edge's two points. The edge picked clicked again picks its part (a set of links has no face to click).
 */
function Edges({ state }: { state: CornerState }) {
  const geom = useDesignApp((s) => s.geom), vis = useApp((s) => s.visibility), select = useApp((s) => s.select), measuring = useApp((s) => s.measureMode);
  const editable = useContext(SceneEditable), active = useContext(SceneActive);
  const on = editable && !measuring;
  const picked = useApp((s) => (editable && active && s.selection?.kind === 'edge' ? edgeId(s.selection) : null));
  const [over, setOver] = useState<string | null>(null);
  const all = useMemo(() => edgesOf(geom), [geom]), pick = useMemo(() => new Set(edgesToPick(geom).map(edgeId)), [geom]);
  if (!on) return null;
  const p = state.points;
  return (
    <group userData={{ edge: true }}>
      {all.map((e) => {
        const a = p[STATE_KEY[e.a]] as Vec3 | undefined, b = p[STATE_KEY[e.b]] as Vec3 | undefined, id = edgeId(e), it = id === picked;
        const can = pick.has(id) && (vis[EDGE_VIS[e.part]] || (!!e.mounts && vis.chassis));
        if (!a || !b || !(it || can)) return null;
        // (The frame's rails are drawn a little past the mounts: they pick them too.)
        const u = e.mounts && length(sub(b, a)) > 1 ? scale(normalize(sub(b, a)), 60) : null;
        return (
          <group key={id} {...(can ? {
            onClick: (ev: ThreeEvent<MouseEvent>) => {
              if (isDrag(ev) || jointUnderPointer(ev, false)) return; // (The hub's face gives way to a line across it.)
              ev.stopPropagation();
              const n = ev.nativeEvent, was = useApp.getState().selection;
              if (n.shiftKey || n.ctrlKey || n.metaKey) useApp.getState().toggleSelectPoints([e.a, e.b]);
              else if (was?.kind === 'edge' && edgeId(was) === id) select({ kind: 'component', id: e.part });
              else select({ kind: 'edge', a: e.a, b: e.b });
            },
            onPointerOver: (ev: ThreeEvent<PointerEvent>) => { ev.stopPropagation(); setOver(id); document.body.style.cursor = 'pointer'; },
            onPointerOut: () => { setOver((o) => (o === id ? null : o)); document.body.style.cursor = ''; },
          } : {})}>
            {(it || over === id) && <Seg a={a} b={b} color={it ? COLORS.select : '#ffd166'} width={it ? 7 : 6} />}
            {can && <HitLink a={u ? sub(a, u) : a} b={u ? add(b, u) : b} radius={15} />}
          </group>
        );
      })}
    </group>
  );
}

/** Pointer handlers that select a component (or are inert while measuring / for ghosts / not editable). */
function usePickComponent(id: ComponentId) {
  const select = useApp((s) => s.select);
  const measureMode = useApp((s) => s.measureMode);
  const editable = useContext(SceneEditable);
  const [hover, setHover] = useState(false);
  return {
    hover,
    handlers: measureMode || !editable ? {} : {
      onClick: (e: ThreeEvent<MouseEvent>) => {
        if (isDrag(e) || jointUnderPointer(e)) return; // let the joint handle it
        e.stopPropagation();
        // Shift / Ctrl / Cmd adds the part's points to a multi-selection.
        const n = e.nativeEvent;
        if (n.shiftKey || n.ctrlKey || n.metaKey) { const g = useApp.getState().geom; useApp.getState().toggleSelectPoints(componentDefs(g.damperArm, g.kind, layoutOf(g), g.pushrodOn ?? 'lca', g.steerMechanism, g.steeredAxle, g.second)[id].points); }
        else select({ kind: 'component', id });
      },
      onPointerOver: (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer'; },
      onPointerOut: () => { setHover(false); document.body.style.cursor = ''; },
    },
  };
}

/**
 * Round 23, step 2: the part strengths' row under the pointer, when it is one of this corner's parts (the corner drawn:
 * each of All's quarters its own); the car drawn in the design being edited only.
 */
function useStrengthLit() {
  const corner = useDesignApp((s) => s.activeCorner);
  const editable = useContext(SceneEditable);
  return useStrengthHover((h) => (editable && h.hover && h.hover.corners.includes(corner) ? h.hover : null));
}

function Part({ id, children }: { id: ComponentId; children: (emphasis: number) => React.ReactNode }) {
  const selection = useApp((s) => s.selection);
  const editable = useContext(SceneEditable), active = useContext(SceneActive);
  const { hover, handlers } = usePickComponent(id);
  const lit = useStrengthLit()?.component === id;
  const selected = editable && active && selection?.kind === 'component' && selection.id === id;
  return <group {...handlers}>{children(selected ? 2 : hover || lit ? 1 : 0)}</group>;
}

/** Width/colour emphasis for hover (1) and selection (2). */
const em = (base: number, e: number) => base + e * 1.5;

const BODY_COLORS = ['#8fbaff', '#5fd3c6', '#d7a2ff', '#ffd27f', '#ff9f80', '#a6e36b'];

/** A custom linkage's bodies (stars from their centroids), rods, frame hinges and ball joints. */
export function CustomDrawing({ p, width = 3, opacity = 1 }: { p: CornerState['points']; width?: number; opacity?: number }) {
  const vis = useApp((s) => s.visibility);
  const cs = customShape(p);
  if (!cs) return null;
  return (
    <group>
      {cs.bodies.filter((b) => b.id !== 'upright').map((b, i) => {
        const color = BODY_COLORS[i % BODY_COLORS.length]!;
        return (
          <group key={b.id}>
            {b.pts.length >= 3 && opacity === 1 && <Tri a={b.pts[0]!} b={b.pts[1]!} c={b.pts[2]!} color={color} opacity={0.22} />}
            {b.pts.map((q, k) => <Seg key={k} a={b.centroid} b={q} color={color} width={width} opacity={opacity} />)}
          </group>
        );
      })}
      {cs.rods.map((r, i) => (vis.tieRod || !r.steering) && <Seg key={`r${i}`} a={r.a} b={r.b} color={r.steering ? COLORS.tieRod : COLORS.lca} width={width} opacity={opacity} />)}
      {vis.chassis && cs.frameHinges.map(([a, b], i) => <Seg key={`h${i}`} a={a} b={b} color={COLORS.chassis} width={width + 1} opacity={opacity} />)}
      {opacity === 1 && cs.balls.map((q, i) => <Joint key={`b${i}`} p={q} color={COLORS.uca} r={7} />)}
      {opacity === 1 && cs.rods.flatMap((r, i) => [<Joint key={`ra${i}`} p={r.a} color={COLORS.chassis} r={5} />, <Joint key={`rb${i}`} p={r.b} color={COLORS.lca} r={5} />])}
    </group>
  );
}

/**
 * A custom linkage's joint points, pickable: click one for X / Y / Z arrows that move it (its design
 * position, by how far it is dragged). Measure mode leaves them alone.
 */
function CustomPicks({ state }: { state: CornerState }) {
  const pick = useApp((s) => s.customPick);
  const custom = useApp((s) => s.geom.custom);
  const measureMode = useApp((s) => s.measureMode);
  const start = useRef<{ joint: string; which: 'p' | 'q'; v: Vec3 } | null>(null);
  const noFrame = useRef<THREE.Object3D | null>(null);
  const js = state.points.customJoints;
  if (!js || !custom || measureMode) return null;
  const at = (j: (typeof js)[number], which: 'p' | 'q') => (which === 'q' ? j.pts[1] : j.pts[0]);
  const picked = pick ? js.find((j) => j.id === pick.joint) : undefined;
  const pickedAt = picked && pick ? at(picked, pick.which) : undefined;
  const begin = () => {
    const c = useApp.getState().geom.custom;
    const j = c?.joints.find((x) => x.id === pick?.joint);
    if (!j || !pick) return false;
    const v = pick.which === 'q' ? j.q : j.p;
    if (!v) return false;
    start.current = { joint: j.id, which: pick.which, v };
    return true;
  };
  const move = (axis: 'x' | 'y' | 'z') => (d: number) => {
    const s = useApp.getState(), c = s.geom.custom, st = start.current;
    if (!c || !st) return;
    const v = { ...st.v, [axis]: Number((st.v[axis] + d).toFixed(4)) };
    s.setCustom({ ...c, joints: c.joints.map((j) => (j.id === st.joint ? { ...j, [st.which]: v } : j)) });
  };
  return (
    <group>
      {js.flatMap((j) => (['p', 'q'] as const).filter((w) => at(j, w)).map((w) => {
        const q = at(j, w)!;
        const on = pick?.joint === j.id && pick.which === w;
        return (
          <mesh key={`${j.id}-${w}`} position={[q.x, q.y, q.z]} userData={{ joint: true }}
            onClick={(e) => { e.stopPropagation(); useApp.getState().select(null); useApp.setState({ customPick: on ? null : { joint: j.id, which: w } }); }}
            onPointerOver={(e) => { e.stopPropagation(); document.body.style.cursor = 'pointer'; }}
            onPointerOut={() => { document.body.style.cursor = ''; }}>
            <sphereGeometry args={[on ? 11 : 8, 14, 10]} />
            <meshBasicMaterial color={on ? '#ffffff' : '#ffd166'} depthTest={false} transparent opacity={0.85} />
          </mesh>
        );
      }))}
      {pickedAt && (
        <AxisGizmo at={pickedAt} frame={noFrame} axes={[
          { onStart: begin, onDelta: move('x') }, { onStart: begin, onDelta: move('y') }, { onStart: begin, onDelta: move('z') },
        ]} />
      )}
    </group>
  );
}

/** The optimizer's result before applying (Optimize → Preview): its linkage, dashed, at the same travel and steering. */
function OptimizedGhost({ travel, rack }: { travel: number; rack: number }) {
  const g = useApp((s) => s.previewGeometry);
  const st = useMemo(() => {
    if (!g) return null;
    try { const s = new DoubleWishbone(g).solve({ travel, rack }); return s.solve.status === 'converged' ? s : null; } catch { return null; }
  }, [g, travel, rack]);
  if (!st) return null;
  return <Linkage state={st} faint tint="#7ee787" />;
}

function Linkage({ state, faint = false, tint }: { state: CornerState; faint?: boolean; tint?: string }) {
  const vis = useApp((s) => s.visibility);
  const secondWhat = useDesignApp((s) => s.geom.second?.what), et = useDesignApp((s) => wheelEt(s.geom));
  const p = state.points, hub = drawnAt('wheelCenter', state, et)!;
  const sh = linkageShape(p, state.kind);
  const custom = state.kind === 'custom';
  if (faint) {
    const o = tint ? 0.75 : 0.3, w = tint ? 2 : 1;
    const c = (base: string) => tint ?? base;
    return (
      <group>
        {custom && <CustomDrawing p={p} width={w} opacity={o} />}
        {vis.uca && sh.uca.map(([a, b], i) => <Seg key={i} a={a} b={b} color={c(COLORS.uca)} width={w} opacity={o} dashed={!!tint} />)}
        {vis.lca && sh.lca.map(([a, b], i) => <Seg key={i} a={a} b={b} color={c(COLORS.lca)} width={w} opacity={o} dashed={!!tint} />)}
        {vis.upright && <Polyline pts={sh.upright} color={c(COLORS.upright)} width={w} opacity={o} />}
        {tint && <Seg a={spindleFoot(p)} b={p.wheelCenter} color={tint} width={w} opacity={o} />}
        {vis.tieRod && (!isBeam(state.kind) || !!p.crossTieRod) && state.kind !== 'twistBeam' && !custom && <Seg a={p.trInner} b={p.trOuter} color={c(COLORS.tieRod)} width={w} opacity={o} dashed={!!tint} />}
        {vis.spring && p.damperChassis && p.damperArm && <Seg a={p.damperChassis} b={p.damperArm} color={c(COLORS.spring)} width={w} opacity={o} />}
        {vis.spring && p.secondChassis && p.secondArm && <Seg a={p.secondChassis} b={p.secondArm} color={c(COLORS.second)} width={w} opacity={o} />}
      </group>
    );
  }
  return (
    <group>
      {custom && <CustomDrawing p={p} />}
      {custom && <CustomPicks state={state} />}
      {vis.uca && sh.uca.length > 0 && (
        <Part id="uca">{(e) => (
          <>
            {sh.ucaTri && <Tri a={sh.ucaTri[0]} b={sh.ucaTri[1]} c={sh.ucaTri[2]} color={e ? '#8fbaff' : COLORS.uca} opacity={0.25 + e * 0.1} />}
            {sh.uca.map(([a, b], i) => (
              <group key={i}>
                <Seg a={a} b={b} color={e === 2 ? COLORS.select : COLORS.uca} width={em(3, e)} />
                {!sh.ucaTri && <HitLink a={a} b={b} radius={12} />}
              </group>
            ))}
          </>
        )}</Part>
      )}
      {vis.lca && sh.lca.length > 0 && (
        <Part id="lca">{(e) => (
          <>
            {sh.lcaTri && <Tri a={sh.lcaTri[0]} b={sh.lcaTri[1]} c={sh.lcaTri[2]} color={e ? '#7fe3d8' : COLORS.lca} opacity={0.25 + e * 0.1} />}
            {sh.lca.map(([a, b], i) => (
              <group key={i}>
                <Seg a={a} b={b} color={e === 2 ? COLORS.select : COLORS.lca} width={em(3, e)} />
                {!sh.lcaTri && <HitLink a={a} b={b} radius={12} />}
              </group>
            ))}
          </>
        )}</Part>
      )}
      {vis.upright && (
        <Part id="upright">{(e) => (
          <>
            {sh.upright.length >= 3 && <Tri a={sh.upright[0]!} b={sh.upright[1]!} c={sh.upright[2]!} color={COLORS.upright} opacity={0.35 + e * 0.1} />}
            <Polyline pts={sh.upright} color={e === 2 ? COLORS.select : COLORS.upright} width={em(3, e)} />
            <Seg a={spindleFoot(p)} b={hub} color={e === 2 ? COLORS.select : COLORS.upright} width={em(3, e)} />
            <HitLink a={spindleFoot(p)} b={hub} radius={12} />
          </>
        )}</Part>
      )}
      {vis.tieRod && (!isBeam(state.kind) || !!p.crossTieRod) && state.kind !== 'twistBeam' && !custom && (
        <Part id="tieRod">{(e) => (
          <>
            <Seg a={p.trInner} b={p.trOuter} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(3, e)} />
            <HitLink a={p.trInner} b={p.trOuter} radius={12} />
            {p.crossTieRod && <Seg a={p.crossTieRod[0]} b={p.crossTieRod[1]} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(3, e)} />}
          </>
        )}</Part>
      )}
      {vis.spring && p.secondChassis && p.secondArm && (
        <Part id="second">{(e) => (
          <>
            <Coilover a={p.secondChassis!} b={p.secondArm!} color={e === 2 ? COLORS.select : COLORS.second} radius={18} what={secondWhat} />
            <HitLink a={p.secondChassis!} b={p.secondArm!} radius={24} />
          </>
        )}</Part>
      )}
      {vis.spring && p.damperChassis && p.damperArm && (
        <Part id="spring">{(e) => (
          <>
            <Coilover a={p.damperChassis!} b={p.damperArm!} color={e === 2 ? COLORS.select : COLORS.spring} />
            <HitLink a={p.damperChassis!} b={p.damperArm!} radius={30} />
            {p.rockerPivot1 && p.rockerPivot2 && p.pushrodUpper && p.pushrodLower && (() => {
              const c = scale(add(p.rockerPivot1!, p.rockerPivot2!), 0.5);
              return (
                <>
                  <Tri a={c} b={p.pushrodUpper!} c={p.damperArm!} color={COLORS.spring} opacity={0.3 + e * 0.1} />
                  <Polyline pts={[c, p.pushrodUpper!, p.damperArm!, c]} color={e === 2 ? COLORS.select : COLORS.spring} width={em(3, e)} />
                  <Seg a={p.rockerPivot1!} b={p.rockerPivot2!} color={COLORS.chassis} width={em(3, e)} />
                  <Seg a={p.pushrodLower!} b={p.pushrodUpper!} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(3, e)} />
                  <HitLink a={p.pushrodLower!} b={p.pushrodUpper!} radius={14} />
                </>
              );
            })()}
          </>
        )}</Part>
      )}
    </group>
  );
}

const NO_MEASURE: AnchorId[] = [];
/** A clickable hardpoint: selects the point (opening the joint menu) or adds it to a measurement. */
function PickJoint({ id, p, color, r = 7 }: { id: AnchorId; p: Vec3; color: string; r?: number }) {
  const measureMode = useApp((s) => s.measureMode);
  const select = useApp((s) => s.select);
  const addMeasureAnchor = useApp((s) => s.addMeasureAnchor);
  const editable = useContext(SceneEditable), active = useContext(SceneActive);
  const selection = useApp((s) => (editable && active ? s.selection : null));
  const measure = useApp((s) => (active ? s.measure : NO_MEASURE));
  const [hoverHere, setHover] = useState(false);
  const lit = useStrengthLit()?.point === id;
  const hover = hoverHere || lit;
  const isPoint = id in STATE_KEY;
  const locked = useApp((s) => isPoint && anyAxisLocked(s.locks, rootOf(s.activeCorner, s.links), id as PointKey, s.geom.damperArm, s.geom.kind, layoutOf(s.geom), s.geom.steerMechanism, s.geom.steeredAxle, s.geom.second));
  const selected = (selection?.kind === 'point' && selection.id === id)
    || (selection?.kind === 'points' && selection.ids.includes(id as PointKey))
    || (selection?.kind === 'edge' && (selection.a === id || selection.b === id))
    || measure.includes(id);
  return (
    <group
      userData={{ joint: true }}
      onClick={(e) => {
        if (isDrag(e)) return;
        e.stopPropagation();
        const n = e.nativeEvent;
        if (measureMode) addMeasureAnchor(id, p);
        else if (!editable) return;
        else if (isPoint && (n.shiftKey || n.ctrlKey || n.metaKey)) useApp.getState().toggleSelectPoints([id as PointKey]);
        else if (isPoint) select({ kind: 'point', id: id as PointKey });
      }}
      onPointerOver={(e) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer'; }}
      onPointerOut={() => { setHover(false); document.body.style.cursor = ''; }}
    >
      <Joint p={p} color={selected ? COLORS.select : locked ? COLORS.locked : color} r={r * (hover || selected ? 1.6 : 1)} />
    </group>
  );
}

/** T8: the hub's face, picked as the hub's point: its arrows move it, its rings turn it (camber and toe), ET slides the tire on it. */
function Hub({ state }: { state: CornerState }) {
  const select = useApp((s) => s.select), editable = useContext(SceneEditable), active = useContext(SceneActive);
  const et = useDesignApp((s) => wheelEt(s.geom)), rim = useDesignApp((s) => s.geom.scalars.rimDiameter.value / 2);
  const picked = useApp((s) => editable && active && ((s.selection?.kind === 'point' && s.selection.id === 'wheelCenter') || (s.selection?.kind === 'points' && s.selection.ids.includes('wheelCenter'))));
  const [hover, setHover] = useState(false);
  const at = drawnAt('wheelCenter', state, et)!;
  return (
    <group userData={{ joint: true, hub: true, through: true }} {...(editable ? {
      onClick: (e: ThreeEvent<MouseEvent>) => {
        // (A joint behind the face, or before it, has the click.)
        const joint = e.intersections.some((i) => { let j = false; for (let o: THREE.Object3D | null = i.object; o; o = o.parent) { if (o.userData.hub) return false; if (o.userData.joint) j = true; } return j; });
        if (isDrag(e) || joint) return;
        e.stopPropagation();
        const n = e.nativeEvent;
        if (n.shiftKey || n.ctrlKey || n.metaKey) useApp.getState().toggleSelectPoints(['wheelCenter']);
        else select({ kind: 'point', id: 'wheelCenter' });
      },
      onPointerOver: (e: ThreeEvent<PointerEvent>) => { e.stopPropagation(); setHover(true); document.body.style.cursor = 'pointer'; },
      onPointerOut: () => { setHover(false); document.body.style.cursor = ''; },
    } : {})}>
      <HubFace center={at} axis={state.spinAxis} radius={Math.min(78, rim * 0.55)} color={picked ? COLORS.select : hover ? '#ffd166' : COLORS.upright} strong={picked || hover} />
    </group>
  );
}

function Joints({ state, cur }: { state: CornerState; cur: Current }) {
  const vis = useApp((s) => s.visibility);
  const measureMode = useApp((s) => s.measureMode);
  const p = state.points;
  return (
    <group>
      {vis.chassis && (state.kind === 'custom' ? ([] as const) : state.kind === 'twistBeam' ? (['lcaFwd', 'lcaAft'] as const) : state.kind === 'beamLeaf' ? (['lcaFwd', 'lcaAft'] as const) : state.kind === 'beam4' || state.kind === 'beam3' ? (['lcaFwd', 'ucaFwd'] as const) : state.kind === 'rigid' ? ([] as const) : state.kind === 'macpherson' || state.kind === 'singleArm' ? (['lcaFwd', 'lcaAft'] as const) : (['ucaFwd', 'ucaAft', 'lcaFwd', 'lcaAft'] as const)).map((k) => <PickJoint key={k} id={k} p={p[k]} color={COLORS.chassis} />)}
      {(vis.uca || vis.upright) && state.kind !== 'macpherson' && state.kind !== 'twistBeam' && state.kind !== 'beamLeaf' && state.kind !== 'custom' && <PickJoint id="ucaOut" p={p.ucaOut} color={COLORS.uca} r={9} />}
      {(vis.lca || vis.upright) && state.kind !== 'custom' && <PickJoint id="lcaOut" p={p.lcaOut} color={COLORS.lca} r={9} />}
      {state.kind === 'multilink' && (vis.uca || vis.upright) && p.ucaOut2 && <PickJoint id="ucaOut2" p={p.ucaOut2} color={COLORS.uca} r={9} />}
      {state.kind === 'multilink' && (vis.lca || vis.upright) && p.lcaOut2 && <PickJoint id="lcaOut2" p={p.lcaOut2} color={COLORS.lca} r={9} />}
      {p.crossTieRod && vis.upright && <PickJoint id="ucaOut2" p={p.steerUpper} color={COLORS.upright} r={9} />}
      {p.crossTieRod && vis.upright && <PickJoint id="lcaOut2" p={p.steerLower} color={COLORS.upright} r={9} />}
      {vis.tieRod && (!isBeam(state.kind) || !!p.crossTieRod) && state.kind !== 'twistBeam' && state.kind !== 'custom' && <PickJoint id="trInner" p={p.trInner} color={COLORS.chassis} />}
      {p.panhardChassis && <PickJoint id="phChs" p={p.panhardChassis} color={COLORS.chassis} />}
      {p.panhardAxle && <PickJoint id="phAxle" p={p.panhardAxle} color={COLORS.lca} />}
      {vis.chassis && p.steerPivot1 && <PickJoint id="strPiv1" p={p.steerPivot1} color={COLORS.chassis} />}
      {vis.chassis && p.steerPivot2 && <PickJoint id="strPiv2" p={p.steerPivot2} color={COLORS.chassis} />}
      {vis.chassis && p.pitmanEnd && <PickJoint id="pitEnd" p={p.pitmanEnd} color={COLORS.tieRod} />}
      {vis.chassis && p.idlerPivot1 && <PickJoint id="idlPiv1" p={p.idlerPivot1} color={COLORS.chassis} />}
      {vis.chassis && p.idlerPivot2 && <PickJoint id="idlPiv2" p={p.idlerPivot2} color={COLORS.chassis} />}
      {vis.chassis && p.idlerEnd && <PickJoint id="idlEnd" p={p.idlerEnd} color={COLORS.tieRod} />}
      {vis.spring && p.damperChassis && <PickJoint id="dmpChassis" p={p.damperChassis} color={COLORS.chassis} />}
      {vis.spring && p.damperArm && <PickJoint id="dmpArm" p={p.damperArm} color={COLORS.spring} />}
      {vis.spring && p.secondChassis && <PickJoint id="secChassis" p={p.secondChassis} color={COLORS.chassis} />}
      {vis.spring && p.secondArm && <PickJoint id="secArm" p={p.secondArm} color={COLORS.second} />}
      {vis.spring && p.rockerPivot1 && <PickJoint id="rkrPiv1" p={p.rockerPivot1} color={COLORS.chassis} />}
      {vis.spring && p.rockerPivot2 && <PickJoint id="rkrPiv2" p={p.rockerPivot2} color={COLORS.chassis} />}
      {vis.spring && p.pushrodLower && <PickJoint id="prArm" p={p.pushrodLower} color={COLORS.tieRod} />}
      {vis.spring && p.pushrodUpper && <PickJoint id="prRkr" p={p.pushrodUpper} color={COLORS.spring} />}
      {(vis.tieRod || vis.upright) && (!isBeam(state.kind) || !!p.crossTieRod) && state.kind !== 'twistBeam' && state.kind !== 'custom' && <PickJoint id="trOuter" p={p.trOuter} color={COLORS.tieRod} />}
      {(vis.wheel || vis.upright) && !measureMode && <Hub state={state} />}
      {vis.wheel && measureMode && <PickJoint id="wheelCenter" p={p.wheelCenter} color={COLORS.upright} r={6} />}
      {vis.wheel && <PickJoint id="contact" p={p.contact} color={COLORS.wheel} r={6} />}
      {/* Derived points are pickable for measuring. */}
      {measureMode && (['patchCentroid', 'axisGround', 'rollCenter', 'frontViewIC'] as const).map((id) => {
        const q = anchorPosition(id, cur);
        return q && length(sub(q, p.contact)) < 20000 ? <PickJoint key={id} id={id} p={q} color={COLORS.steering} r={6} /> : null;
      })}
    </group>
  );
}

function Chassis({ state, rackLimit, rackAxis }: { state: CornerState; rackLimit: number; rackAxis: Vec3 }) {
  const p = state.points;
  const rackCenter = sub(p.trInner, scale(rackAxis, state.inputs.rack));
  const ext = (a: Vec3, b: Vec3, e = 60) => {
    const d = normalize(sub(b, a));
    return [sub(a, scale(d, -e)), add(b, scale(d, -e))] as const;
  };
  // Chassis rails along the arms' pivot lines (a MacPherson has no upper arm: its rail is at the top mount).
  const rail = (q: Vec3) => ext(add(q, vec3(-120, 0, 120)), add(q, vec3(-120, 0, -120)));
  const beam = isBeam(state.kind) || state.kind === 'twistBeam';
  const stub = (q: Vec3) => ext(add(q, vec3(0, 0, 60)), add(q, vec3(0, 0, -60)));
  const [u1, u2] = state.kind === 'twistBeam' || state.kind === 'beamLeaf' ? stub(p.lcaFwd) : beam ? stub(p.ucaFwd) : state.kind === 'rigid' ? rail(p.ucaOut) : state.kind === 'singleArm' ? ext(p.lcaFwd, p.lcaAft) : state.kind === 'macpherson' && p.strutTop ? ext(add(p.strutTop, vec3(0, 0, 120)), sub(p.strutTop, vec3(0, 0, 120))) : ext(p.ucaFwd, p.ucaAft);
  const [l1, l2] = state.kind === 'twistBeam' ? stub(p.lcaFwd) : state.kind === 'beamLeaf' ? stub(p.lcaAft) : beam ? stub(p.lcaFwd) : state.kind === 'rigid' ? rail(p.lcaOut) : ext(p.lcaFwd, p.lcaAft);
  const geom = useDesignApp((s) => s.geom), sel = useApp((s) => (s.selection?.kind === 'component' ? s.selection.id : null));
  const apart = useMemo(() => edgesOf(geom).filter((e) => e.mounts && (e.part === 'uca' || e.part === 'lca')).length === (state.kind === 'macpherson' || state.kind === 'singleArm' ? 1 : 2), [geom, state.kind]);
  const r1 = add(rackCenter, scale(rackAxis, -rackLimit));
  const r2 = add(rackCenter, scale(rackAxis, rackLimit));
  return (
    <group>
      {/* (T6: each rail picks its own arm's mounts: Edges. Where there are none, the rails are the chassis.) */}
      {apart && [[u1, u2], [l1, l2]].map(([a, b], i) => <Seg key={i} a={a!} b={b!} color={sel === 'chassis' ? COLORS.select : COLORS.chassis} width={em(4, sel === 'chassis' ? 2 : 0)} />)}
      <Part id="chassis">{(e) => (
        <>
          {state.kind !== 'custom' && !apart && (
            <>
              <Seg a={u1} b={u2} color={e === 2 ? COLORS.select : COLORS.chassis} width={em(4, e)} />
              <Seg a={l1} b={l2} color={e === 2 ? COLORS.select : COLORS.chassis} width={em(4, e)} />
              <HitLink a={u1} b={u2} radius={14} />
              <HitLink a={l1} b={l2} radius={14} />
            </>
          )}
          <Polyline
            pts={[vec3(0, 0, -400), vec3(0, 0, 400), vec3(0, 450, 400), vec3(0, 450, -400), vec3(0, 0, -400)]}
            color={COLORS.chassis} width={1} opacity={0.35}
          />
        </>
      )}</Part>
      {(!beam || !!p.crossTieRod) && state.kind !== 'custom' && <Part id="rack">{(e) => p.pitmanEnd && p.idlerEnd && p.idlerPivot1 && p.idlerPivot2 && p.steerPivot1 && p.steerPivot2 ? (
        <>
          {/* Center link: the pitman and idler arms on their pivot axes, the link between their ends, the inner joint on it. */}
          <Seg a={p.steerPivot1} b={p.steerPivot2} color={e === 2 ? COLORS.select : COLORS.chassis} width={em(3, e)} />
          <Seg a={p.idlerPivot1} b={p.idlerPivot2} color={e === 2 ? COLORS.select : COLORS.chassis} width={em(3, e)} />
          <Seg a={closestPointOnLine(lineThrough(p.steerPivot1, p.steerPivot2), p.pitmanEnd)} b={p.pitmanEnd} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(3, e)} />
          <Seg a={closestPointOnLine(lineThrough(p.idlerPivot1, p.idlerPivot2), p.idlerEnd)} b={p.idlerEnd} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(3, e)} />
          <Seg a={p.pitmanEnd} b={p.idlerEnd} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(4, e)} />
          <Seg a={p.pitmanEnd} b={p.trInner} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(3, e)} />
          <HitLink a={p.pitmanEnd} b={p.idlerEnd} radius={14} />
        </>
      ) : p.steerPivot1 && p.steerPivot2 ? (
        <>
          {/* Steering arm / plate: its pivot axis and the arm out to the inner tie-rod joint. */}
          <Seg a={p.steerPivot1} b={p.steerPivot2} color={e === 2 ? COLORS.select : COLORS.chassis} width={em(3, e)} />
          <Seg a={closestPointOnLine(lineThrough(p.steerPivot1, p.steerPivot2), p.trInner)} b={p.trInner} color={e === 2 ? COLORS.select : COLORS.tieRod} width={em(3, e)} />
          <HitLink a={p.steerPivot1} b={p.steerPivot2} radius={14} />
        </>
      ) : (
        <>
          <Seg a={r1} b={r2} color={e === 2 ? COLORS.select : COLORS.chassis} width={em(2, e)} dashed={e === 0} />
          <HitLink a={r1} b={r2} radius={14} />
        </>
      )}</Part>}
    </group>
  );
}

function Construction({ state, chars, loaded }: { state: CornerState; chars: Characteristics; loaded: LoadedCorner | null }) {
  const vis = useApp((s) => s.visibility);
  const p = state.points;
  const cp = chars.contactPoint;
  const ic = chars.frontViewIC;
  const icNear = ic && length(sub(ic, cp)) < 20000 ? ic : null;
  const rc = chars.rollCenterHeight !== null ? vec3(0, chars.groundY + chars.rollCenterHeight, cp.z) : null;
  const axisTop = add(p.steerUpper, scale(sub(p.steerUpper, p.steerLower), 0.35));
  // A corner whose type doesn't steer (twist beam, unsteered solid axle) has no steering axis to show.
  const axisGround = !chars.steeringAxisAtGround ? null : loaded ? loaded.steeringAxisAtGround : chars.steeringAxisAtGround;
  return (
    <group>
      {vis.steeringAxis && axisGround && (
        <>
          <Seg a={axisGround} b={axisTop} color={COLORS.steering} width={1.5} dashed />
          <Joint p={axisGround} color={COLORS.steering} r={5} />
        </>
      )}
      {vis.icConstruction && icNear && (
        <>
          <Seg a={p.steerUpper} b={icNear} color={COLORS.ic} width={1} dashed opacity={0.8} />
          <Seg a={p.steerLower} b={icNear} color={COLORS.ic} width={1} dashed opacity={0.8} />
          <Joint p={icNear} color={COLORS.ic} r={10} />
        </>
      )}
      {vis.rollCenter && rc && (
        <>
          <Seg a={cp} b={rc} color={COLORS.rc} width={1.5} dashed />
          <Seg a={vec3(-cp.x, cp.y, cp.z)} b={rc} color={COLORS.rc} width={1} dashed opacity={0.4} />
          <Joint p={rc} color={COLORS.rc} r={10} />
        </>
      )}
    </group>
  );
}

function Trails({ sweep }: { sweep: Sample[] }) {
  // Only the points this type really has as moving joints (others, e.g. an unused upper ball joint on a
  // MacPherson or twist beam, or a solid axle's tie rod when it doesn't steer, would leave stray trails).
  const g = useApp((s) => s.geom);
  const keys = new Set<string>(activePointKeys(g.kind ?? 'doubleWishbone', layoutOf(g), g.steerMechanism ?? 'rack', g.steeredAxle, g.second));
  return (
    <group>
      {TRAIL_KEYS.filter(({ key }) => key === 'wheelCenter' || key === 'contact' || keys.has(key)).map(({ key, color }) => (
        <Polyline key={key} pts={sweep.map((s) => s.state.points[key] as Vec3)} color={color} width={2} opacity={0.9} />
      ))}
    </group>
  );
}

function Ghosts({ sweep, radius }: { sweep: Sample[]; radius: number }) {
  const vis = useApp((s) => s.visibility);
  if (sweep.length < 2) return null;
  const ends = [sweep[0]!, sweep[sweep.length - 1]!];
  return (
    <group>
      {ends.map((s, i) => (
        <group key={i}>
          <Linkage state={s.state} faint />
          {vis.wheel && <Wheel center={s.state.points.wheelCenter} axis={s.state.spinAxis} radius={radius} width={0} color={COLORS.wheel} ghost />}
        </group>
      ))}
    </group>
  );
}

/**
 * Round 16, R2: another car's corner in Results → Corners — its linkage and wheel see-through in the car's color, at
 * the same sliders.
 */
export function CornerGhost({ model, color }: { model: Model; color: string }) {
  const vis = useApp((s) => s.visibility);
  const st = model.current?.state;
  if (!st) return null;
  const radius = model.corner?.geometry.wheel.radius ?? 0;
  return (
    <group>
      <Linkage state={st} faint tint={color} />
      {vis.wheel && <Wheel center={st.points.wheelCenter} axis={st.spinAxis} radius={radius} width={0} color={color} ghost />}
    </group>
  );
}

/** A part's visibility switch (the rack is drawn with the chassis, a second spring with the spring). */
const visOf = (c: ComponentId): VisKey => (c === 'rack' ? 'chassis' : c === 'second' ? 'spring' : c);

function Labels({ state }: { state: CornerState }) {
  // (The corner drawn: Results → Corners' All four draws each corner under its own design — round 22, W3.)
  const active = useDesignApp((s) => s.activeCorner);
  const vis = useApp((s) => s.visibility);
  const g = useDesignApp((s) => s.geom);
  const p = state.points;
  // A point's name shows only while one of the parts it belongs to is shown.
  const defs = componentDefs(g.damperArm, g.kind, layoutOf(g), g.pushrodOn ?? 'lca', g.steerMechanism, g.steeredAxle, g.second);
  const shown = (k: PointKey) => { const owners = ownersOf(k, defs); return !owners.length || owners.some((c) => vis[visOf(c)]); };
  const entries: [Vec3, string][] = (Object.keys(STATE_KEY) as PointKey[])
    .filter(shown)
    .map((k) => [drawnAt(k, state, wheelEt(g)), forCorner(active, POINT_NAMES[k])] as const)
    .filter((e): e is [Vec3, string] => Boolean(e[0]));
  if (vis.wheel || vis.patch) entries.push([p.contact, 'Contact']);
  return <>{entries.map(([q, t]) => <Label key={t} p={q} text={t} />)}</>;
}

/**
 * Round 17, R10: each part's strength as an arrow ending on the part, along the tire force (at the contact) that breaks it
 * with the least force; red: it breaks under less than 3× the static load (the 1-2-3 bump), else amber. Labelled with
 * the multiple. Drawn at the parts' places now (the strength is the design position's).
 */
function StrengthArrows({ model, state, labels }: { model: Model; state: CornerState; labels: boolean }) {
  const st = model.strength, corner = model.corner;
  if (!st || !corner) return null;
  const L = 140;
  return (
    <group>
      {st.parts.map((p) => {
        const at = corner.partPoint(p.part, state.points);
        if (!at) return null;
        const color = p.multiple < 3 ? '#ff4d4d' : '#ffb347';
        return (
          <group key={p.part}>
            <Arrow from={sub(at, scale(p.dir, L))} vec={scale(p.dir, L - 8)} color={color} width={2.5} />
            {labels && <Label p={sub(at, scale(p.dir, L))} text={`${p.part} ${p.multiple.toFixed(1)}×`} />}
          </group>
        );
      })}
    </group>
  );
}

export function Scene({ model, hideCar = false }: { model: Model; hideCar?: boolean }) {
  const vis = useApp((s) => s.visibility);
  const trails = useApp((s) => s.trails);
  const ghosts = useApp((s) => s.ghosts);
  // The design's values from the car drawn (Results → Corners: maybe a snapshot, under its DesignOverride).
  const rackLimit = useDesignApp((s) => s.steer.rackLimit.value);
  const width = useDesignApp((s) => mountedTireWidth(s.geom.scalars));
  const dual = useDesignApp((s) => s.geom.dual?.spacing.value);
  const radius = useDesignApp((s) => s.geom.scalars.tireDiameter.value / 2);
  const shoulder = useDesignApp((s) => s.geom.scalars.shoulderRadius.value);
  const simpleTire = useApp((s) => s.simpleTire);
  const damperArm = useDesignApp((s) => s.geom.damperArm);
  const kind = useDesignApp((s) => s.geom.kind);
  const layout = useDesignApp((s) => layoutOf(s.geom));
  const pushrodOn = useDesignApp((s) => s.geom.pushrodOn ?? 'lca');
  const steerMech = useDesignApp((s) => s.geom.steerMechanism ?? 'rack');
  const steeredAxle = useDesignApp((s) => !!s.geom.steeredAxle);
  const second = useDesignApp((s) => s.geom.second);
  const rimRadius = useDesignApp((s) => s.geom.scalars.rimDiameter.value / 2);
  const editable = useContext(SceneEditable);
  // (All's quarters: the selection, its arrows, the optimizer's preview, a measurement and the held dimensions are the
  // active corner's, drawn in its quarter only.)
  const active = useContext(SceneActive);
  const selection = useApp((s) => (editable && active ? s.selection : null));
  const measureMode = useApp((s) => s.measureMode);
  const cur = model.current;
  if (!cur || !model.corner) return null;
  const { state, chars, loaded } = cur;
  const groundY = loaded ? loaded.groundY : chars.groundY;
  const cx = chars.contactPoint.x;
  const cz = chars.contactPoint.z;
  return (
    <group>
      <ambientLight intensity={0.8} />
      <directionalLight position={[1500, 2500, 2000]} intensity={1.2} />
      {vis.datum && <axesHelper args={[150]} />}
      {vis.ground && (
        <>
          {/* Ground reference lines (the grid is invisible edge-on in front/side views) */}
          <Seg a={vec3(-cx - 300, groundY, cz)} b={vec3(cx + 400, groundY, cz)} color="#566075" width={1.5} />
          <Seg a={vec3(cx, groundY, cz - 600)} b={vec3(cx, groundY, cz + 600)} color="#566075" width={1.5} />
          <GroundGrid position={[0, groundY, 0]} fadeDistance={9000} cellColor={COLORS.ground} sectionColor="#566075" />
        </>
      )}
      {vis.patch && loaded?.patch.inContact && (
        <>
          <PatchMesh outline={loaded.patch.outline} color={loaded.bottomedOut ? '#f06363' : COLORS.patch} />
          <Joint p={loaded.patch.centroid!} color={COLORS.patch} r={6} />
        </>
      )}
      {vis.chassis && !hideCar && <Chassis state={state} rackLimit={rackLimit} rackAxis={model.corner.rackAxis} />}
      {!hideCar && <Linkage state={state} />}
      {editable && active && <OptimizedGhost travel={state.inputs.travel} rack={state.inputs.rack} />}
      {vis.wheel && !hideCar && (
        <group userData={{ through: true }}><Part id="wheel">{(e) => (
          <Wheels dual={dual} center={state.points.wheelCenter} axis={state.spinAxis} radius={radius} width={width} shoulder={simpleTire ? 0 : shoulder} rimRadius={rimRadius} simple={simpleTire} color={e === 2 ? COLORS.select : COLORS.wheel} />
        )}</Part></group>
      )}
      {!hideCar && <Edges state={state} />}
      {!hideCar && <Joints state={state} cur={cur} />}
      {!hideCar && <Construction state={state} chars={chars} loaded={loaded} />}
      {vis.strength && !hideCar && <StrengthArrows model={model} state={state} labels={vis.labels} />}
      {trails && <Trails sweep={model.sweep} />}
      {ghosts && <Ghosts sweep={model.sweep} radius={radius} />}
      {vis.labels && !hideCar && <Labels state={state} />}
      {!measureMode && editable && selection && (
        <MoveGizmo ids={selectedPoints(selection, (c) => componentDefs(damperArm, kind, layout, pushrodOn, steerMech, steeredAxle, second)[c].points)} cur={cur} />
      )}
      {measureMode && active && <MeasureOverlay cur={cur} />}
      {vis.dimensions && active && <DimensionsOverlay cur={cur} />}
    </group>
  );
}
