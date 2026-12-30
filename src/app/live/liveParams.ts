/**
 * Round 27, P2: Fusion's parameters back to the app (the user: "allow the change throughout both programs since
 * changing other parameters changes between each other. It would be too confusing to allow some but not others").
 * Every parameter the Fusion script and the live link set comes back: a point's X, Y and Z (as the points do,
 * liveLink.ts), and here the rest, set as the app's own fields set them:
 *   - Wheelbase, Front_Track, Rear_Track: as Whole car → Key dimensions does (the CG at the same share of the wheelbase;
 *     the wheel and upright moved out or in, the frame kept), so the rear corners and the hubs move in Fusion too;
 *   - Ride_Height_Front / _Rear: the ride heights (set);
 *   - a corner's sizes, static camber and toe (FL_Tire_Dia…) and springs (FL_Sprg_Rate…): its design's (a linked
 *     corner's mirror follows).
 * A locked value holds (the app's goes back to Fusion), as the points' locks do.
 */
import { useApp, mergedCorners, rootOf, forCorner, SCALAR_KEYS, SCALAR_META, SPRING_META, type ScalarKey, type SpringKey, type CornerDesign } from '../store';
import { CORNER_IDS, type CornerId } from '../../core/vehicle/vehicle';
import { lockKeys } from '../locks';
import { dimLockKey, dimsOf, isMirrored } from '../keyDims';
import { setDimValue } from '../keyDimActions';

export interface ParamsMessage { type: 'params'; params: [string, number, string?][] }
export interface ParamsResult { set: string[]; locked: string[]; unknown: string[]; refused: { name: string; why: string }[] }

type Target =
  | { kind: 'wheelbase' }
  | { kind: 'track'; axle: 'front' | 'rear' }
  | { kind: 'ride'; axle: 'front' | 'rear' }
  | { kind: 'scalar'; corner: CornerId; key: ScalarKey }
  | { kind: 'spring'; corner: CornerId; key: SpringKey };

/** What a parameter's name sets (null: not one of the app's). */
export function paramTarget(name: string): Target | null {
  if (name === 'Wheelbase') return { kind: 'wheelbase' };
  if (name === 'Front_Track' || name === 'Rear_Track') return { kind: 'track', axle: name === 'Front_Track' ? 'front' : 'rear' };
  if (name === 'Ride_Height_Front' || name === 'Ride_Height_Rear') return { kind: 'ride', axle: name === 'Ride_Height_Front' ? 'front' : 'rear' };
  for (const c of CORNER_IDS) {
    for (const k of SCALAR_KEYS) if (forCorner(c, SCALAR_META[k].name) === name) return { kind: 'scalar', corner: c, key: k };
    for (const k of ['springRate', 'freeLength'] as const) if (forCorner(c, SPRING_META[k].name) === name) return { kind: 'spring', corner: c, key: k };
  }
  return null;
}

const fieldOf = (v: number) => ({ text: String(Number(v.toFixed(3))), value: v });
const near = (a: number, b: number) => Math.abs(a - b) < 1e-6;

/** A design's patch (the active one is the store's own fields). */
function patchDesign(root: CornerId, patch: (d: CornerDesign) => Partial<Pick<CornerDesign, 'geom' | 'spring'>>): void {
  const s = useApp.getState();
  const d = mergedCorners(s)[root];
  const p = patch(d);
  if (root === rootOf(s.activeCorner, s.links)) useApp.setState({ ...p, presetId: 'custom' });
  else useApp.setState({ corners: { ...s.corners, [root]: { ...s.corners[root], ...p } }, presetId: 'custom' });
}

export function applyFusionParams(msg: ParamsMessage): ParamsResult {
  const out: ParamsResult = { set: [], locked: [], unknown: [], refused: [] };
  for (const item of Array.isArray(msg.params) ? msg.params : []) {
    const [name, v] = item;
    const t = typeof name === 'string' ? paramTarget(name) : null;
    if (!t || !Number.isFinite(v)) { out.unknown.push(String(name)); continue; }
    const s = useApp.getState();
    const locks = s.locks;
    if (t.kind === 'wheelbase') {
      if (locks[dimLockKey('FL', 'wheelbase')]) { out.locked.push(name); continue; }
      if (!(v > 0)) { out.refused.push({ name, why: 'a wheelbase above 0' }); continue; }
      if (near(s.vehicle.wheelbase.value, v)) continue;
      setDimValue(rootOf('FL', s.links), 'wheelbase', v);
    } else if (t.kind === 'track') {
      const corners: CornerId[] = t.axle === 'front' ? ['FL', 'FR'] : ['RL', 'RR'];
      const roots = [...new Set(corners.map((c) => rootOf(c, s.links)))];
      if (roots.some((r) => !dimsOf(s, r).includes('track'))) { out.refused.push({ name, why: 'a solid axle: its track is its hubs\u2019 points' }); continue; }
      if (roots.some((r) => locks[dimLockKey(r, 'track')])) { out.locked.push(name); continue; }
      if (!(v > 0)) { out.refused.push({ name, why: 'a track above 0' }); continue; }
      const half = Math.abs(mergedCorners(s)[roots[0]!].geom.points.wheelCenter[0].value);
      if (near(2 * half, v)) continue;
      for (const r of roots) setDimValue(r, 'track', isMirrored(useApp.getState().links, r) ? v : v / 2);
    } else if (t.kind === 'ride') {
      if (locks['vehicle.groundClearance']) { out.locked.push(name); continue; }
      if (s.rideHeight.on && near(s.rideHeight[t.axle].value, v)) continue;
      useApp.setState({ rideHeight: { ...s.rideHeight, on: true, [t.axle]: fieldOf(v) } });
    } else if (t.kind === 'scalar') {
      const root = rootOf(t.corner, s.links);
      if (locks[lockKeys.field(root, 'scalar', t.key)]) { out.locked.push(name); continue; }
      if (near(mergedCorners(s)[root].geom.scalars[t.key].value, v)) continue;
      patchDesign(root, (d) => ({ geom: { ...d.geom, scalars: { ...d.geom.scalars, [t.key]: fieldOf(v) } } }));
    } else {
      const root = rootOf(t.corner, s.links);
      if (locks[lockKeys.field(root, 'spring', t.key)]) { out.locked.push(name); continue; }
      if (!(v > 0)) { out.refused.push({ name, why: 'above 0' }); continue; }
      if (near(mergedCorners(s)[root].spring[t.key].value, v)) continue;
      patchDesign(root, (d) => ({ spring: { ...d.spring, [t.key]: fieldOf(v) } }));
    }
    out.set.push(name);
  }
  return out;
}
