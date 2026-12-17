/**
 * Round 15, Q6: the cars compared, told apart in the 3D views without color. A small flag over each car with its
 * number badge (①②③, its Results column), in its color (View menu *Car numbers*; shown only while more than one car
 * is drawn), and, hovering a car, its badge and name by the pointer — the see-through cars too: the hover is the
 * view's own test against each car's box, so they still take no click or drag.
 *
 * Each car registers the group whose own frame is its vehicle frame (`carRef`); its box there comes from its model
 * (`carBox`): the wheels' extent, up to a little above the tire tops.
 */
import { useEffect, useMemo, useRef, type RefObject } from 'react';
import { useThree } from '@react-three/fiber';
import * as THREE from 'three';
import { create } from 'zustand';
import { CORNER_IDS } from '../../core/vehicle/vehicle';
import type { VehicleModel } from '../useVehicle';

/** A car as the views tag it; `main` the one drawn solid (the reference). */
export interface CarTag { id: string; badge: string; name: string; color: string; main?: boolean }
/** Its box in its own (vehicle) frame, mm; `flag` where its flag stands (over the middle of its wheels). */
export interface CarBox { min: [number, number, number]; max: [number, number, number]; flag: [number, number, number] }

const loadFlags = (): boolean => { try { return localStorage.getItem('susp.carFlags') !== '0'; } catch { return true; } };
/** View menu → *Car numbers*: the flags over the cars (on by default; remembered). */
export const useCarFlags = create<{ on: boolean }>(() => ({ on: loadFlags() }));
export function setCarFlags(on: boolean) {
  useCarFlags.setState({ on });
  try { localStorage.setItem('susp.carFlags', on ? '1' : '0'); } catch { /* private mode */ }
}

/**
 * A car's box in its vehicle frame: across and along its wheels (each tire's width and radius beyond its center),
 * from the ground to 1.2 tire radii above the highest wheel center (about the top of a low car). Null with no result.
 */
export function carBox(model: VehicleModel | null | undefined): CarBox | null {
  const r = model?.result;
  if (!r) return null;
  const min: [number, number, number] = [Infinity, Infinity, Infinity], max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  // The flag over the wheels' middle at 1.2 mean tire radii above their mean center: averaged, so one wheel's hop
  // over a bump doesn't lift it (the highest wheel did: the flags bounced).
  const flag: [number, number, number] = [0, 0, 0];
  for (const id of CORNER_IDS) {
    const c = r.corners[id];
    const rad = Math.max(1, c.wheelCenter.y - c.contact.y);
    flag[0] += c.wheelCenter.x / 4; flag[1] += (c.wheelCenter.y + rad * 1.2) / 4 + 20; flag[2] += c.wheelCenter.z / 4;
  }
  for (const id of CORNER_IDS) {
    const c = r.corners[id];
    const rad = Math.max(1, c.wheelCenter.y - c.contact.y);
    const half = rad * 0.4;
    min[0] = Math.min(min[0], c.wheelCenter.x - half, c.contact.x - half); max[0] = Math.max(max[0], c.wheelCenter.x + half, c.contact.x + half);
    min[1] = Math.min(min[1], c.contact.y); max[1] = Math.max(max[1], c.wheelCenter.y + rad * 1.2);
    min[2] = Math.min(min[2], c.wheelCenter.z - rad); max[2] = Math.max(max[2], c.wheelCenter.z + rad);
  }
  return { min, max, flag };
}

/** The cars' groups (each one's frame its vehicle frame), by car id. */
export type CarObjects = { current: Map<string, THREE.Object3D> };
/** A ref callback registering a car's group. */
export const carRef = (objs: CarObjects, id: string) => (o: THREE.Object3D | null) => { if (o) objs.current.set(id, o); else objs.current.delete(id); };

/** What a view keeps for its tags: the cars' groups, the flags' layer, the hover's box. */
export function useCarTagRefs() {
  const objs = useRef(new Map<string, THREE.Object3D>());
  const layer = useRef<HTMLDivElement>(null);
  const tip = useRef<HTMLDivElement>(null);
  return { objs, layer, tip };
}

/** The cars under a ray (world), nearest first: each car's box tested in its own frame. */
export function carsUnder(ray: THREE.Ray, cars: (CarTag & { box: CarBox | null })[], objs: CarObjects): CarTag[] {
  const inv = new THREE.Matrix4(), local = new THREE.Ray(), b = new THREE.Box3(), at = new THREE.Vector3();
  const hits: { car: CarTag; d: number }[] = [];
  for (const c of cars) {
    const o = objs.current.get(c.id);
    if (!o || !c.box) continue;
    inv.copy(o.matrixWorld).invert();
    local.copy(ray).applyMatrix4(inv);
    b.min.set(...c.box.min); b.max.set(...c.box.max);
    if (!local.intersectBox(b, at)) continue;
    hits.push({ car: c, d: at.applyMatrix4(o.matrixWorld).distanceTo(ray.origin) });
  }
  return hits.sort((x, y) => x.d - y.d).map((h) => h.car);
}

/**
 * Inside the Canvas: moves each flag over its car every frame, and answers the pointer's hover with the cars under it
 * (the nearest first; in the Vehicle view the cars stand in one place, so all of them). `spread` (the Vehicle view)
 * sets the flags side by side, as the cars there are drawn over each other. The flags are placed once the frame is
 * drawn (the scene's onAfterRender): by then every car and the camera are where they are on screen. Placed in a
 * useFrame they could be a frame behind the car (whichever moved after them), and on the course they jumped about.
 */
export function CarTagsSync({ cars, objs, layer, tip, flags, spread = false }: {
  cars: (CarTag & { box: CarBox | null })[]; objs: CarObjects; layer: RefObject<HTMLDivElement | null>; tip: RefObject<HTMLDivElement | null>; flags: boolean; spread?: boolean;
}) {
  const { camera, gl, scene, get } = useThree();
  const v = useMemo(() => new THREE.Vector3(), []);
  const latest = useRef(cars);
  latest.current = cars;
  const flagsOn = useRef(flags);
  flagsOn.current = flags;
  useEffect(() => {
    const before = scene.onAfterRender;
    scene.onAfterRender = function (this: THREE.Scene, ...args: Parameters<THREE.Scene['onAfterRender']>) {
      before.apply(this, args);
      const cam = args[2];
      const el = layer.current;
      if (!el) return;
      const size = get().size, list = latest.current;
      list.forEach((c, i) => {
        const node = el.children[i] as HTMLElement | undefined;
        if (!node) return;
        const o = objs.current.get(c.id);
        if (!flagsOn.current || !o || !c.box) { node.style.display = 'none'; return; }
        v.set(...c.box.flag).applyMatrix4(o.matrixWorld).project(cam);
        const visible = v.z > -1 && v.z < 1;
        node.style.display = visible ? '' : 'none';
        const dx = spread ? (i - (list.length - 1) / 2) * 34 : 0;
        node.style.transform = `translate(${((v.x + 1) / 2) * size.width + dx}px, ${((1 - v.y) / 2) * size.height}px) translate(-50%, -100%)`;
      });
    };
    return () => { scene.onAfterRender = before; };
  }, [scene, get, layer, objs, v, spread]);
  // The hover: the cars under the pointer, by its own test (the see-through cars take no pointer events).
  useEffect(() => {
    const canvas = gl.domElement;
    const ray = new THREE.Raycaster();
    const ndc = new THREE.Vector2();
    let frame = 0, last: PointerEvent | null = null;
    const show = () => {
      frame = 0;
      const box = tip.current, e = last;
      if (!box || !e) return;
      const r = canvas.getBoundingClientRect();
      ndc.set(((e.clientX - r.left) / r.width) * 2 - 1, -((e.clientY - r.top) / r.height) * 2 + 1);
      ray.setFromCamera(ndc, camera);
      const under = e.buttons ? [] : carsUnder(ray.ray, latest.current, objs);
      if (!under.length) { box.style.display = 'none'; return; }
      box.replaceChildren(...under.map((c) => {
        const line = document.createElement('div');
        const mark = document.createElement('i');
        mark.className = 'car-swatch';
        mark.style.background = c.color;
        const badge = document.createElement('b');
        badge.textContent = `${c.badge} `;
        line.append(mark, badge, document.createTextNode(c.name));
        return line;
      }));
      box.style.display = '';
      box.style.transform = `translate(${e.clientX - r.left + 14}px, ${e.clientY - r.top + 14}px)`;
    };
    const move = (e: PointerEvent) => { last = e; if (!frame) frame = requestAnimationFrame(show); };
    const leave = () => { last = null; if (tip.current) tip.current.style.display = 'none'; };
    canvas.addEventListener('pointermove', move);
    canvas.addEventListener('pointerleave', leave);
    return () => { canvas.removeEventListener('pointermove', move); canvas.removeEventListener('pointerleave', leave); cancelAnimationFrame(frame); };
  }, [gl, camera, objs, tip]);
  return null;
}

/** Outside the Canvas: the flags (one per car, moved by CarTagsSync) and the hover's box. */
export function CarTagsLayer({ cars, layer, tip }: { cars: CarTag[]; layer: RefObject<HTMLDivElement | null>; tip: RefObject<HTMLDivElement | null> }) {
  return (
    <>
      <div className="car-flags" ref={layer} aria-hidden>
        {cars.map((c) => <div key={c.id} className="car-flag" style={{ background: c.color, borderColor: c.color }} title={`${c.badge} ${c.name}`}>{c.badge}</div>)}
      </div>
      <div className="car-hover" ref={tip} style={{ display: 'none' }} />
    </>
  );
}
