import { useEffect, useLayoutEffect, useMemo, useRef, type ComponentRef, type ReactNode } from 'react';
import { Canvas, useFrame, useThree, events as pointerEvents } from '@react-three/fiber';
import { CameraControls, CameraControlsImpl, OrthographicCamera, PerspectiveCamera } from '@react-three/drei';
import * as THREE from 'three';
import { MeasurePanel } from '../panels/MeasurePanel';
import { useApp, type FocusKey, type ViewName } from '../store';
import type { Model } from '../useModel';
import type { Vec3 } from '../../core/math/vec3';
import { angleBetween, armPlane, directionOf, edgeAngles, edgesFor, placeOf, planeAngles, referenceDir, useReference } from '../edges';
import { ReferencePick } from '../panels/EdgePanel';
import { useTurning } from './JointGizmo';
import { Scene, SceneEditable, SceneActive, CornerGhost, linesFirst } from './Scene';
import { DesignOverride, withActiveCorner, type DesignOverrideValue } from '../designOverride';
import { SceneFrame } from './JointGizmo';
import { CORNER_IDS, isLeft, type CornerId } from '../../core/vehicle/vehicle';
import { CORNER_COLORS } from '../compareView';
import { QuarterView, type QuarterViewValue } from './SafeHtml';
import { between, cornerFrame, ease, lastCamera, onScreen, placeFor, recallView, rememberView, resized, sameFrame, sweepStep, viewHeight, type CamPose } from './cameraMemory';
import { FadeRoot, fadeIn, isLeaving } from './viewFade';
import { RestWhenStill } from './RestWhenStill';
import { Local } from '../panels/UnitText';
import { useCanvasSettings } from '../device';

/** Camera azimuth (about +Y, from +Z toward +X) and polar (from +Y) for each standard view. */
export const VIEWS: Record<ViewName, { azimuth: number; polar: number; label: string }> = {
  front: { azimuth: 0, polar: Math.PI / 2, label: 'Front' },
  rear: { azimuth: Math.PI, polar: Math.PI / 2, label: 'Rear' },
  outboard: { azimuth: Math.PI / 2, polar: Math.PI / 2, label: 'Outboard' },
  inboard: { azimuth: -Math.PI / 2, polar: Math.PI / 2, label: 'Inboard' },
  top: { azimuth: Math.PI, polar: 1e-4, label: 'Top' }, // front of vehicle toward screen top
  bottom: { azimuth: 0, polar: Math.PI - 1e-4, label: 'Bottom' },
  iso: { azimuth: Math.PI / 4, polar: Math.PI / 3, label: 'Iso' },
};

function focusSphere(model: Model, focus: FocusKey, radius: number): { center: Vec3; radius: number } | null {
  const s = model.current?.state;
  if (!s) return null;
  const p = s.points;
  const trail = s.kind === 'twistBeam' || s.kind === 'beamLeaf';
  const cpts = s.kind === 'custom' ? (p.customJoints ?? []).flatMap((j) => j.pts) : [];
  const top = { x: p.wheelCenter.x, y: p.wheelCenter.y + radius, z: p.wheelCenter.z };
  const second = p.secondChassis && p.secondArm ? [p.secondChassis, p.secondArm] : [p.wheelCenter];
  const groups: Record<FocusKey, Vec3[]> = s.kind === 'custom' ? {
    corner: [...cpts, p.contact, top], wheel: [p.wheelCenter, p.contact, top], upright: [p.wheelCenter, ...cpts], uca: cpts, lca: cpts,
    tieRod: cpts, rack: cpts, chassis: cpts, spring: p.damperChassis && p.damperArm ? [p.damperChassis, p.damperArm] : [p.wheelCenter], second, contact: [p.contact],
  } : trail ? {
    corner: [p.lcaFwd, p.lcaAft, p.lcaOut, p.contact, top], wheel: [p.wheelCenter, p.contact, top],
    upright: [p.lcaOut, p.wheelCenter], uca: [p.lcaOut], lca: [p.lcaFwd, p.lcaAft, p.lcaOut], tieRod: [p.wheelCenter], rack: [p.wheelCenter],
    chassis: [p.lcaFwd, p.lcaAft], spring: p.damperChassis && p.damperArm ? [p.damperChassis, p.damperArm] : [p.lcaOut], second, contact: [p.contact],
  } : {
    corner: [...(s.kind === 'macpherson' ? [p.steerUpper] : s.kind === 'rigid' || s.kind === 'singleArm' ? [p.ucaOut] : [p.ucaFwd, p.ucaAft, p.ucaOut]), ...(s.kind === 'rigid' ? [] : [p.lcaFwd, p.lcaAft]), p.lcaOut, p.trInner, p.trOuter, p.contact,
      { x: p.wheelCenter.x, y: p.wheelCenter.y + radius, z: p.wheelCenter.z }],
    wheel: [p.wheelCenter, p.contact, { x: p.wheelCenter.x, y: p.wheelCenter.y + radius, z: p.wheelCenter.z }],
    upright: [p.steerUpper, p.lcaOut, p.trOuter, p.wheelCenter, ...(p.ucaOut2 ? [p.ucaOut2] : []), ...(p.lcaOut2 ? [p.lcaOut2] : [])],
    uca: s.kind === 'macpherson' ? [p.steerUpper] : [p.ucaFwd, p.ucaAft, p.ucaOut, ...(p.ucaOut2 ? [p.ucaOut2] : [])],
    lca: [p.lcaFwd, p.lcaAft, p.lcaOut, ...(p.lcaOut2 ? [p.lcaOut2] : [])],
    tieRod: [p.trInner, p.trOuter],
    rack: [p.trInner],
    chassis: s.kind === 'singleArm' ? [p.lcaFwd, p.lcaAft] : s.kind === 'rigid' ? [p.ucaOut, p.lcaOut] : s.kind === 'macpherson' ? [p.steerUpper, p.lcaFwd, p.lcaAft] : [p.ucaFwd, p.ucaAft, p.lcaFwd, p.lcaAft],
    spring: p.damperChassis && p.damperArm ? [p.damperChassis, p.damperArm] : [p.wheelCenter],
    second,
    contact: [p.contact],
  };
  const box = new THREE.Box3();
  for (const q of groups[focus]) box.expandByPoint(new THREE.Vector3(q.x, q.y, q.z));
  const sphere = box.getBoundingSphere(new THREE.Sphere());
  return { center: { x: sphere.center.x, y: sphere.center.y, z: sphere.center.z }, radius: Math.max(sphere.radius, 80) };
}

export type FocusTarget = { center: Vec3; radius: number } | null;

/**
 * Middle-drag zooms in an orthographic view too (round 15, Q16; drag up = zoom out, as in perspective). The controls'
 * defaults kept the middle button on dolly there — moving the camera along its line, which an orthographic picture
 * doesn't show except as the near plane sliding through the car. Their own drag zoom (Q21) built each step on the zoom
 * still easing toward the last one, so most of a drag was lost (150 px: 1.46× where dolly gives 2.6×): in orthographic
 * the middle button is taken off the controls and `orthoDragZoom` zooms from where the drag began.
 */
export function middleDragZooms(c: { mouseButtons: { middle: number } }, camera: THREE.Camera) {
  c.mouseButtons.middle = (camera as THREE.OrthographicCamera).isOrthographicCamera ? CameraControlsImpl.ACTION.NONE : CameraControlsImpl.ACTION.DOLLY;
}
/** An orthographic middle-drag's zoom: `up` px dragged up from where it began (at `start`) — the controls' dolly rate (0.95 per 8 px). */
export const orthoDragZoom = (start: number, up: number, speed = 1) => start * Math.pow(0.95, (up / 8) * speed);
/**
 * Round 22, W4: a touchpad pinch — a wheel event with Ctrl held, its deltaY about −100·ln(the fingers' spread) — as
 * a scale: the picture grows as far as the fingers spread. (The camera controls took a pinch at a tenth of a wheel
 * step, so a pinch barely zoomed; in perspective it changed the lens, not the distance, and from far off the
 * narrowed lens magnified the ground grid's rounding into shaking, broken lines.)
 */
export const pinchScale = (deltaY: number, deltaMode = 0) => Math.exp(-(deltaMode === 1 ? deltaY * 33 : deltaY) / 100);
/**
 * Round 15, Q21: the perspective camera's near plane follows its distance (1 % of it, at least 1 mm). At 1 mm with
 * the far plane at 200 m the depth buffer's steps were millimetres at the car, and what lies on the ground a hair above
 * the grid (the front arrow 1 mm, the contact patches 0.6 mm) fought it: the ground flickered as the camera moved.
 */
export const perspectiveNear = (distance: number) => Math.max(1, distance / 100);

/**
 * Camera controls with standard views, fit-to-target and optional follow. Each view (`memoryKey`) remembers
 * its camera: on being shown (`active`) the camera starts where the last view's camera was around the car
 * (`frame` maps this view's coordinates to / from the vehicle frame) and sweeps to where this view was left,
 * or to its default (Iso, fitted) the first time — or where `fallbackKey` was left (Vehicle and Tests static
 * show the same car, so the first visit to one keeps the other's camera).
 * The opening runs on the view's first drawn frames: one to jump to the last camera, then — once frames come
 * steadily (a view being shown can stall a few frames while it catches up, and the controls would cover a
 * stalled frame's whole step at once, cutting the sweep short) — the sweep.
 */
export function CameraRig({ target, memoryKey, fallbackKey, frame = sameFrame, active = true, mirror = false }: {
  target: FocusTarget; memoryKey: string; fallbackKey?: string; active?: boolean;
  /** The scene is drawn mirrored in X (a right-hand corner): the standard views turn round with it (Outboard still looks at the outboard side). */
  mirror?: boolean;
  frame?: { toVehicle: (v: THREE.Vector3) => THREE.Vector3; fromVehicle: (v: THREE.Vector3) => THREE.Vector3 };
}) {
  const controls = useRef<ComponentRef<typeof CameraControls>>(null);
  const viewOf = (n: ViewName) => (mirror ? { ...VIEWS[n], azimuth: -VIEWS[n].azimuth } : VIEWS[n]);
  // CameraControls is rebuilt when the default camera changes, so view requests re-apply then too.
  const camera = useThree((s) => s.camera);
  const gl = useThree((s) => s.gl);
  useEffect(() => {
    const c = controls.current;
    if (!c) return;
    middleDragZooms(c, camera);
    if (!(camera as THREE.OrthographicCamera).isOrthographicCamera) return;
    let drag: { y: number; zoom: number } | null = null;
    const down = (e: PointerEvent) => { if (e.button === 1 && c.enabled) drag = { y: e.clientY, zoom: (camera as THREE.OrthographicCamera).zoom }; };
    const move = (e: PointerEvent) => { if (drag) void c.zoomTo(orthoDragZoom(drag.zoom, drag.y - e.clientY, c.dollySpeed), true); };
    const up = (e: PointerEvent) => { if (e.button === 1) drag = null; };
    gl.domElement.addEventListener('pointerdown', down);
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    return () => { gl.domElement.removeEventListener('pointerdown', down); window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); };
  }, [camera, gl]);
  // Round 22, W4: a touchpad pinch zooms by the fingers' spread — orthographic: the zoom; perspective: the camera's
  // distance, as the wheel does (never the lens). Taken before the controls see it (they listen further out).
  const connected = useThree((s) => s.events.connected) as HTMLElement | null | undefined;
  useEffect(() => {
    const el = connected ?? gl.domElement;
    const pinch = (e: WheelEvent) => {
      const c = controls.current;
      if (!e.ctrlKey || !c || !c.enabled) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      const k = pinchScale(e.deltaY, e.deltaMode);
      const o = camera as THREE.OrthographicCamera;
      if (o.isOrthographicCamera) void c.zoomTo(o.zoom * k, false);
      else void c.dollyTo(c.distance / k, false);
    };
    el.addEventListener('wheel', pinch, { capture: true, passive: false });
    return () => el.removeEventListener('wheel', pinch, { capture: true });
  }, [camera, gl, connected]);
  useFrame(() => {
    const c = controls.current, cam = camera as THREE.PerspectiveCamera;
    if (!c || !cam.isPerspectiveCamera) return;
    const near = perspectiveNear(c.distance);
    if (Math.abs(cam.near - near) > near * 0.02) { cam.near = near; cam.updateProjectionMatrix(); }
  });
  const request = useApp((s) => s.cameraRequest);
  const follow = useApp((s) => s.followFocus);
  const targetRef = useRef(target);
  targetRef.current = target;
  const frameRef = useRef(frame);
  frameRef.current = frame;
  // The request seen when this view was shown: only newer ones (a button pressed here) move the camera.
  const openedAt = useRef(request.nonce);
  // Opening steps: 'jump' (to the last camera), 'sweep' (to this view's own), then remembering each frame.
  const phase = useRef<'off' | 'jump' | 'settle' | 'sweep' | 'on'>('off');
  const settle = useRef({ smooth: 0, waited: 0 });
  const hasTarget = !!target;
  // Before the first frame is drawn (a layout effect), so it never shows this view's old camera first.
  const sweep = useRef<{ from: CamPose; to: CamPose; u: number } | null>(null);
  useLayoutEffect(() => {
    if (!active) {
      phase.current = 'off';
      if (sweep.current && controls.current) controls.current.enabled = true;
      sweep.current = null;
      return;
    }
    if (!hasTarget || phase.current === 'on') return;
    openedAt.current = useApp.getState().cameraRequest.nonce;
    phase.current = 'jump';
  }, [active, camera, hasTarget]);
  const fit = (c: NonNullable<typeof controls.current>, t: NonNullable<FocusTarget>, animate: boolean) =>
    void c.fitToSphere(new THREE.Sphere(new THREE.Vector3(t.center.x, t.center.y, t.center.z), t.radius * 1.15), animate);

  // Standard view / refocus requests made while this view is shown.
  useEffect(() => {
    const c = controls.current;
    const t = targetRef.current;
    if (!active || !c || !t || request.nonce === openedAt.current) return;
    if (request.view) {
      const v = viewOf(request.view);
      void c.rotateTo(v.azimuth, v.polar, true);
    }
    fit(c, t, true);
  }, [request.nonce, request.view, camera]); // eslint-disable-line react-hooks/exhaustive-deps

  // Lock the camera to the focused component as it moves. Done every frame, just before rendering,
  // so the camera and the parts move together (an effect after the render made it stutter).
  const tmp = useMemo(() => new THREE.Vector3(), []);
  const from = useRef<ReturnType<typeof lastCamera>>(null);
  const size = useThree((s) => s.size);
  // Show a remembered camera with this camera: its direction, and its scale as a zoom (orthographic) or a distance.
  // (Round 20: a pose kept with its canvas's size is shown at its scale on screen in this canvas as it is now — the
  // canvas can change size just after a tab change, so this is done each time, not once at the handover.)
  const put = (c: NonNullable<typeof controls.current>, p0: CamPose, animate: boolean) => {
    const p = onScreen(p0, rectOf(), camera.up);
    const at = placeFor(p, camera, size.height, 6000);
    void c.setLookAt(at.pos.x, at.pos.y, at.pos.z, p.target.x, p.target.y, p.target.z, animate);
    if (at.zoom) void c.zoomTo(at.zoom, animate);
  };
  // The camera now (as drawn) and where it is heading (the controls' own smoothing).
  const poseOf = (c: NonNullable<typeof controls.current>, heading: boolean): CamPose => {
    const q = { pos: new THREE.Vector3(), target: new THREE.Vector3() };
    c.getPosition(q.pos, heading);
    c.getTarget(q.target, heading);
    return { ...q, height: viewHeight(camera, q.pos, q.target, size.height), rect: rectOf() };
  };
  // This canvas on the page (round 20: a camera handed over keeps its scale and place on screen, `onScreen`).
  const rectOf = () => ({ left: size.left, top: size.top, width: size.width, height: size.height });
  const lastHere = () => lastCamera(frameRef.current.fromVehicle);
  // Round 39, T2: the window sized, or another layout: the same picture, larger or smaller with it.
  const drawnAt = useRef({ width: size.width, height: size.height });
  useLayoutEffect(() => {
    const was = drawnAt.current, c = controls.current;
    drawnAt.current = { width: size.width, height: size.height };
    if (!c || !active || phase.current !== 'on' || sweep.current || was.width < 2 || was.height < 2 || size.width < 2 || size.height < 2) return;
    const k = resized(was, size), o = camera as THREE.OrthographicCamera;
    if (o.isOrthographicCamera) void c.zoomTo(o.zoom * k.zoom, false);
    else void c.dollyTo(c.distance * k.distance, false);
    c.update(0);
  }, [size.width, size.height]); // eslint-disable-line react-hooks/exhaustive-deps
  // The other side's corner chosen (the scene mirrored in X): sweep the camera to the mirrored place, so it
  // looks at the new corner from the same side of it as it did at the old one.
  const lastMirror = useRef(mirror);
  useEffect(() => {
    if (lastMirror.current === mirror) return;
    lastMirror.current = mirror;
    const c = controls.current;
    if (!c || !active || phase.current !== 'on') return;
    const from = poseOf(c, false);
    const to = poseOf(c, true);
    to.pos.x = -to.pos.x; to.target.x = -to.target.x;
    sweep.current = { from, to, u: 0 };
    c.enabled = false;
  }, [mirror]); // eslint-disable-line react-hooks/exhaustive-deps

  useFrame((_, delta) => {
    const c = controls.current;
    const t = targetRef.current;
    if (!c) return;
    // Still drawn under the view now shown (fading out): follow its camera around the car.
    if (phase.current === 'off') {
      if (isLeaving(memoryKey)) {
        const last = lastHere();
        if (last) { put(c, last, false); c.update(0); }
      } else if (active && !t) fadeIn(memoryKey, 1); // nothing to show the camera round
      return;
    }
    if (phase.current === 'jump' && t) {
      from.current = lastHere();
      const f = from.current;
      if (f) {
        put(c, f, false);
        c.update(0);
        phase.current = 'settle';
        settle.current = { smooth: 0, waited: 0 };
        return;
      }
      phase.current = 'sweep'; // the first view shown: straight to its own camera, no sweep
    }
    if (phase.current === 'settle') {
      // Five steady frames in a row (or 1.2 s at most), then sweep.
      settle.current.waited += delta;
      settle.current.smooth = delta < 0.05 ? settle.current.smooth + 1 : 0;
      if (settle.current.smooth < 5 && settle.current.waited < 1.2) return;
      phase.current = 'sweep';
    }
    if (phase.current === 'sweep' && t) {
      const f = from.current;
      let to = recallView(memoryKey) ?? (fallbackKey ? recallView(fallbackKey) : null);
      if (!to) {
        // The default (Iso, fitted): set it at once to read it, then put the camera back where it starts.
        const v = viewOf(useApp.getState().cameraRequest.view ?? 'iso');
        void c.rotateTo(v.azimuth, v.polar, false);
        fit(c, t, false);
        c.update(0);
        to = poseOf(c, true);
        if (f) { put(c, f, false); c.update(0); }
      }
      if (f) {
        // The sweep runs frame by frame (below), so the fade goes with it and a view shown again mid-way turns from where it is.
        sweep.current = { from: f, to, u: 0 };
        c.enabled = false;
      } else {
        put(c, to, false);
        c.update(0);
        fadeIn(memoryKey, 1);
      }
      phase.current = 'on';
    }
    const sw = sweep.current;
    if (sw) {
      sw.u = Math.min(1, sw.u + sweepStep(delta));
      put(c, between(onScreen(sw.from, rectOf(), camera.up), onScreen(sw.to, rectOf(), camera.up), ease(sw.u)), false);
      c.update(0);
      fadeIn(memoryKey, sw.u);
      if (sw.u >= 1) { sweep.current = null; c.enabled = true; }
    }
    // Remember where this view's camera is heading (its own memory), and where it is now (the next view starts there).
    if (phase.current === 'on') rememberView(memoryKey, poseOf(c, false), frameRef.current.toVehicle, sw ? sw.to : poseOf(c, true));
    if (!follow || !t) return;
    c.getTarget(tmp);
    const dx = t.center.x - tmp.x, dy = t.center.y - tmp.y, dz = t.center.z - tmp.z;
    if (dx * dx + dy * dy + dz * dz < 1e-6) return;
    // Shift camera and target together so the view direction and zoom stay put.
    c.getPosition(tmp);
    void c.setLookAt(tmp.x + dx, tmp.y + dy, tmp.z + dz, t.center.x, t.center.y, t.center.z, false);
    c.update(0);
  }, -2);

  return <CameraControls ref={controls} makeDefault smoothTime={0.25} />;
}

/** Dev only: lets automated UI checks turn a 3D point into screen pixels (window.__project). */
export function DevProjectBridge() {
  const camera = useThree((s) => s.camera);
  const size = useThree((s) => s.size);
  const gl = useThree((s) => s.gl);
  const project = useMemo(() => (x: number, y: number, z: number): [number, number] => {
    const v = new THREE.Vector3(x, y, z).project(camera);
    const r = gl.domElement.getBoundingClientRect();
    return [r.left + ((v.x + 1) / 2) * size.width, r.top + ((1 - v.y) / 2) * size.height];
  }, [camera, size, gl]);
  // Set while this view draws (several views stay mounted; only the one shown draws frames).
  useFrame(() => {
    if (!import.meta.env.DEV && !window.location.search.includes('debug')) return;
    (window as unknown as { __project?: typeof project }).__project = project;
    (window as unknown as { __camZoom?: () => number }).__camZoom = () => (camera as THREE.PerspectiveCamera).zoom;
  });
  return null;
}

/**
 * Double middle-click anywhere in a viewport: fit everything in view. (Browsers fire no dblclick for
 * the middle button, so two middle presses within 400 ms count.)
 */
export function useMiddleDoubleClick() {
  const last = useRef(0);
  return (e: { button: number; preventDefault: () => void }) => {
    if (e.button !== 1) return;
    e.preventDefault(); // no auto-scroll
    const t = performance.now();
    if (t - last.current < 400) { useApp.getState().focusOn('corner'); last.current = 0; }
    else last.current = t;
  };
}

const VIEW_NAME = { front: 'front view', side: 'side view', top: 'top view' } as const;
/** Round 39, L1: the angles of the edge, link or arm picked, on the view; while a ring is dragged, by how much. T7: the angle to the reference, and what that is. */
function AngleReadout() {
  const sel = useApp((s) => s.selection), geom = useApp((s) => s.geom), turning = useTurning((s) => s.by), shown = useApp((s) => s.interacting);
  const edges = sel?.kind === 'point' ? [] : edgesFor(geom, sel), three = armPlane(geom, sel);
  const plane = three && planeAngles(placeOf(geom, three[0]), placeOf(geom, three[1]), placeOf(geom, three[2]));
  const one = !plane && edges.length === 1 ? edges[0]! : null;
  const name = plane ? (sel?.kind === 'points' ? 'The three points’ plane' : sel?.kind === 'component' && sel.id === 'uca' ? 'Upper arm' : 'Lower arm') : one?.label;
  const angles = plane ?? (one ? edgeAngles(placeOf(geom, one.a), placeOf(geom, one.b)) : null);
  const ref = useReference(geom, sel), of = ref === 'own' ? null : referenceDir(geom, sel, ref), mine = directionOf(geom, sel);
  if (!sel) return null;
  return (
    <div className="angle-readout" data-live={shown || undefined}>
      {name && <b>{name}</b>}
      {angles?.map((x) => <span key={x.view} title={`+ = ${x.plus}`}>{x.value.toFixed(2)}° <i>from {x.from}, {VIEW_NAME[x.view]}</i></span>)}
      {of && mine && <span>{angleBetween(mine, of).toFixed(2)}° <i>to: {of.label}</i></span>}
      {turning !== null && <span className="turning">turned {turning > 0 ? '+' : ''}{turning.toFixed(2)}°</span>}
      <ReferencePick sel={sel} />
    </div>
  );
}

export function ViewButtons({ measure = true }: { measure?: boolean }) {
  const requestView = useApp((s) => s.requestView);
  const focusOn = useApp((s) => s.focusOn);
  const projection = useApp((s) => s.projection);
  const set = useApp((s) => s.set);
  const measureMode = useApp((s) => s.measureMode);
  const toggleMeasure = useApp((s) => s.toggleMeasure);
  return (
    <div className="view-buttons">
      {measure && <button className={measureMode ? 'toggle on' : 'toggle'} onClick={toggleMeasure} title="Measure between two points (M)">📏 Measure</button>}
      {(Object.keys(VIEWS) as ViewName[]).map((v) => (
        <button key={v} onClick={() => requestView(v)}>{VIEWS[v].label}</button>
      ))}
      <button
        className="toggle"
        onClick={() => set('projection', projection === 'orthographic' ? 'perspective' : 'orthographic')}
        title="Toggle projection"
      >
        {projection === 'orthographic' ? 'Ortho' : 'Persp'}
      </button>
      <button onClick={() => focusOn('corner')} title="Fit everything in view (or double middle-click)">⤢ Fit</button>
    </div>
  );
}

type Ghost = { model: Model; color: string; id: string };
/** Round 22, W3: one corner of All four's grid — its first car (`design`: a snapshot's, else the current design's), the others see-through. */
export interface GridCorner { id: CornerId; model: Model; design: DesignOverrideValue | null; ghosts: Ghost[]; mainHidden: boolean }

const MIRROR_X = new THREE.Matrix4().makeScale(-1, 1, 1);
/** A right-hand corner's left-hand partner (All's camera works in the left-hand corners' coordinates). */
const leftOf = (id: CornerId): CornerId => (id === 'FR' ? 'FL' : id === 'RR' ? 'RL' : id);

/** Round 22, W3: what picking in All's grid needs — filled in by the grid while it is drawn (off otherwise). */
interface GridPick { on: boolean; ids: CornerId[]; flip: boolean[]; groups: (THREE.Group | null)[]; mirrored: THREE.Camera | null; quarter: number; held: number | null; down: boolean }
const newGridPick = (): GridPick => ({ on: false, ids: [], flip: [], groups: [], mirrored: null, quarter: 0, held: null, down: false });

type Events = ReturnType<typeof pointerEvents>;
/**
 * Round 22, W3: the pointer over All's grid. It is in one quarter: its ray is cast through that quarter's camera from
 * its place in the quarter, and only that corner's parts are hit. A press on a part of a corner other than the active
 * one makes that corner the active one first (the selection, the move arrows and a measurement are the active
 * corner's), then the click or drag goes on as in the one-corner view. A drag stays with the quarter it began in.
 */
function quarterEvents(pick: { current: GridPick }) {
  return (store: Parameters<typeof pointerEvents>[0]): Events => {
    const base = pointerEvents(store);
    const compute: NonNullable<Events['compute']> = (event, state) => {
      const p = pick.current;
      if (!p.on) {
        state.pointer.set((event.offsetX / state.size.width) * 2 - 1, -(event.offsetY / state.size.height) * 2 + 1);
        state.raycaster.setFromCamera(state.pointer, state.camera);
        return;
      }
      const w = state.size.width / 2, h = state.size.height / 2;
      const here = (event.offsetY < h ? 0 : 2) + (event.offsetX < w ? 0 : 1);
      if (event.type === 'pointerdown') p.held = here;
      const i = p.held ?? here;
      if (event.type === 'pointerup' || event.type === 'pointercancel') p.held = null;
      p.quarter = i;
      p.down = event.type === 'pointerdown';
      const qx = i % 2, qy = i >> 1;
      state.pointer.set(((event.offsetX - qx * w) / w) * 2 - 1, 1 - ((event.offsetY - qy * h) / h) * 2);
      state.raycaster.setFromCamera(state.pointer, p.flip[i] && p.mirrored ? p.mirrored : state.camera);
    };
    const filter: NonNullable<Events['filter']> = (hits) => {
      const p = pick.current;
      if (!p.on) return linesFirst(hits);
      const g = p.groups[p.quarter];
      const mine = hits.filter((it) => { for (let o: THREE.Object3D | null = it.object; o; o = o.parent) if (o === g) return true; return false; });
      const id = p.ids[p.quarter], s = useApp.getState();
      if (p.down && mine.length && id && id !== s.activeCorner) s.setActiveCorner(id);
      return linesFirst(mine);
    };
    return { ...base, compute, filter };
  };
}

/**
 * Round 22, W3: All in one canvas — each corner drawn in its quarter (FL FR above, RL RR below) by the one camera, so
 * the four turn and zoom together. The camera works in a left-hand corner's coordinates; a right-hand corner is drawn
 * mirrored (as on the car) by the camera mirrored in X, so each corner is seen from its own outboard side. Each quarter
 * places its labels and sizes its move arrows by its own camera (QuarterView), and is picked through it (quarterEvents).
 */
function CornerGrid({ grid, editable, active, pick }: { grid: GridCorner[]; editable: boolean; active: CornerId; pick: { current: GridPick } }) {
  const camera = useThree((s) => s.camera);
  const mirrored = useMemo(() => { const c = camera.clone(); c.matrixAutoUpdate = false; c.matrixWorldAutoUpdate = false; return c; }, [camera]);
  const groups = useRef<(THREE.Group | null)[]>([]);
  const frames = useMemo(() => CORNER_IDS.map(() => ({ current: null as THREE.Group | null })), []);
  const ids = grid.map((c) => c.id).join();
  const views = useMemo(() => grid.map((c, i): QuarterViewValue => ({ index: i, camera: () => (isLeft(c.id) ? camera : mirrored) })), [ids, camera, mirrored]); // eslint-disable-line react-hooks/exhaustive-deps
  useLayoutEffect(() => { Object.assign(pick.current, { on: true, ids: grid.map((c) => c.id), flip: grid.map((c) => !isLeft(c.id)), groups: groups.current, mirrored }); });
  useEffect(() => () => { pick.current.on = false; pick.current.held = null; }, [pick]);
  // The mirrored camera follows the one camera: after the controls move it, before the labels and arrows are placed.
  const follow = () => {
    camera.updateMatrixWorld();
    mirrored.matrixWorld.copy(MIRROR_X).multiply(camera.matrixWorld).multiply(MIRROR_X);
    mirrored.matrixWorldInverse.copy(mirrored.matrixWorld).invert();
    mirrored.projectionMatrix.copy(camera.projectionMatrix);
    mirrored.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
  };
  useFrame(follow, -0.5);
  useFrame(({ gl, scene, size }) => {
    follow();
    const w = size.width / 2, h = size.height / 2, gs = groups.current;
    gl.setScissorTest(true);
    for (let i = 0; i < 4; i++) {
      const x = (i % 2) * w, y = i < 2 ? h : 0; // (the GL viewport's y counts from the bottom)
      gs.forEach((g, k) => { if (g) g.visible = k === i; });
      gl.setViewport(x, y, w, h);
      gl.setScissor(x, y, w, h);
      gl.render(scene, isLeft(grid[i]!.id) ? camera : mirrored);
    }
    gs.forEach((g) => { if (g) g.visible = true; });
    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
  }, 1);
  return (
    <>
      {grid.map((c, i) => (
        <group key={c.id} ref={(g) => { groups.current[i] = g; frames[i]!.current = g; }} scale={[isLeft(c.id) ? 1 : -1, 1, 1]}>
          <QuarterView.Provider value={views[i]!}>
            <SceneFrame.Provider value={frames[i]!}>
              <AtCorner id={c.id} design={c.design}>
                <SceneEditable.Provider value={editable}>
                  <SceneActive.Provider value={c.id === active}><Scene model={c.model} hideCar={c.mainHidden} /></SceneActive.Provider>
                </SceneEditable.Provider>
              </AtCorner>
              {c.ghosts.map((g) => <CornerGhost key={g.id} model={g.model} color={g.color} />)}
            </SceneFrame.Provider>
          </QuarterView.Provider>
        </group>
      ))}
    </>
  );
}
/** The current design at corner `id` (no override at the active corner), or the snapshot's design given. */
function AtCorner({ id, design, children }: { id: CornerId; design: DesignOverrideValue | null; children: ReactNode }) {
  const own = useApp((s) => (s.activeCorner === id ? null : withActiveCorner(s, id)));
  return <DesignOverride.Provider value={design ?? own}>{children}</DesignOverride.Provider>;
}
/** Round 22, W3: the grid's labels, each corner in its color (a click makes it the active corner: the sliders' and the camera's). */
function GridLabels({ active }: { active: CornerId }) {
  return (
    <div className="quarter-grid" aria-label="The four corners">
      {CORNER_IDS.map((id) => (
        <div key={id} className="quarter-cell">
          <button className={`corner-tag${id === active ? ' on' : ''}`} style={{ borderColor: CORNER_COLORS[id] }}
            onClick={() => useApp.getState().setActiveCorner(id)} title={`The ${id} corner${id === active ? ' (the active one: the camera fits it, the sliders and the Corner page work on it)' : ': make it the active corner'}`}>
            <span className="corner-key" style={{ background: CORNER_COLORS[id] }} />{id}
          </button>
        </div>
      ))}
    </div>
  );
}

/**
 * The Corner view. Round 16, R2 (Results → Corners): `design` the car drawn when it isn't the current design (a
 * snapshot: its tire, parts and rack from it), `ghosts` the other cars' corners in their colors, `editable` false (the
 * corners are shown and measured, not selected or moved), `mainHidden` the first car hidden with its 👁. Round 22, W3:
 * `grid` the four corners at once (All four), a quarter each.
 */
export function Viewport({ model, active = true, design = null, ghosts = [], editable = true, mainHidden = false, grid }: {
  model: Model; active?: boolean; design?: DesignOverrideValue | null; ghosts?: Ghost[]; editable?: boolean; mainHidden?: boolean; grid?: GridCorner[];
}) {
  const projection = useApp((s) => s.projection);
  const measureMode = useApp((s) => s.measureMode);
  const measureCount = useApp((s) => s.measure.length);
  const select = useApp((s) => s.select);
  const focus = useApp((s) => s.focus);
  const radius = useApp((s) => s.geom.scalars.tireDiameter.value / 2);
  const focused = focusSphere(model, focus, radius);
  const gridOn = !!grid && grid.length === 4;
  const corner = useApp((s) => s.activeCorner);
  // Focus points are in the design's (left-hand) coordinates: mirrored with the scene for a right-hand corner. (All's
  // grid: the camera stays in the left-hand coordinates, a right-hand quarter drawn by its mirror image.)
  const mirror = !isLeft(corner) && !gridOn;
  const target = useMemo(() => (focused && mirror ? { ...focused, center: { ...focused.center, x: -focused.center.x } } : focused), [focused?.center.x, focused?.center.y, focused?.center.z, focused?.radius, mirror]); // eslint-disable-line react-hooks/exhaustive-deps
  const wheelbase = useApp((s) => s.vehicle.wheelbase.value);
  const frame = useMemo(() => cornerFrame(gridOn ? leftOf(corner) : corner, wheelbase), [corner, wheelbase, gridOn]);
  const sceneFrame = useRef<THREE.Group>(null);
  const bg = useMemo(() => getComputedStyle(document.documentElement).getPropertyValue('--viewport-bg').trim() || '#16191e', []);
  const onMiddle = useMiddleDoubleClick();
  const gpu = useCanvasSettings();
  const pick = useRef<GridPick>(newGridPick());
  const events = useMemo(() => quarterEvents(pick), []);
  return (
    <div className="viewport" onMouseDown={onMiddle}>
      <Canvas
        key={`${projection}-${gpu.key}`} dpr={gpu.dpr} gl={gpu.gl} style={{ position: 'absolute', inset: 0 }} frameloop={active ? 'always' : 'never'} events={events}
        onPointerMissed={(e) => { if (e.type === 'click' && !measureMode) select(null); }}
      >
        <color attach="background" args={[bg]} />
        {projection === 'orthographic'
          ? <OrthographicCamera makeDefault position={[300, 150, 5000]} zoom={0.6} near={1} far={100000} />
          : <PerspectiveCamera makeDefault position={[300, 150, 3500]} fov={30} near={1} far={100000} />}
        <CameraRig target={target} memoryKey="corner" frame={frame} active={active} mirror={mirror} />
        <RestWhenStill active={active} />
        <FadeRoot viewKey="corner" />
        <DevProjectBridge />
        {/* A right-hand corner is drawn mirrored (its design is the left one's): the right side, as on the car. */}
        {gridOn ? (
          <CornerGrid grid={grid} editable={editable} active={corner} pick={pick} />
        ) : (
          <group ref={sceneFrame} scale={[mirror ? -1 : 1, 1, 1]}>
            <SceneFrame.Provider value={sceneFrame}>
              <DesignOverride.Provider value={design}>
                <SceneEditable.Provider value={editable}><Scene model={model} hideCar={mainHidden} /></SceneEditable.Provider>
              </DesignOverride.Provider>
              {ghosts.map((g) => <CornerGhost key={g.id} model={g.model} color={g.color} />)}
            </SceneFrame.Provider>
          </group>
        )}
      </Canvas>
      {gridOn && <GridLabels active={corner} />}
      <ViewButtons />
      {editable && !measureMode && <AngleReadout />}
      {measureMode && (
        <div className="viewport-banner">
          {measureCount < 2 ? `Measure: click ${measureCount === 0 ? 'the first' : 'the second'} point` : 'Click another point to start a new measurement'}
          <button className="banner-btn" onClick={() => useApp.getState().toggleMeasure()} title="Leave the measure tool (Esc)">Cancel</button>
        </div>
      )}
      {measureMode && measureCount === 2 && <MeasurePanel cur={model.current} />}
      {model.error && <div className="viewport-error"><Local text={model.error} /></div>}
    </div>
  );
}
