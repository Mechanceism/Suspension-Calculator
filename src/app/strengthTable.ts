/**
 * Round 23, step 2: the Strength window's list — every part of each strength group (a linked axle once, else each
 * corner; the strength links are apart from the dimension links), with its length, its strength as set and the
 * estimate it would have, worked out from the design (docs/MATH.md § Part strength: each part's own).
 *
 * Also where each part is in the 3D view (its part there, and its joint when it is one), so a row can show its part
 * and a part picked in the view can find its rows.
 */
import { create } from 'zustand';
import { DoubleWishbone } from '../core/suspension/doubleWishbone';
import { RATED_CASES } from '../core/suspension/partForces';
import { partRows, strengthRoot, type PartRow } from '../core/suspension/strength';
import { tieRodParkingForce } from '../core/suspension/steeringEffort';
import { inputPerRev } from '../core/tests/steer';
import { PROFILES } from '../core/tests/checks';
import { CORNER_IDS, type CornerId } from '../core/vehicle/vehicle';
import {
  mergedCorners, rootOf, toGeometry, toProfile, toForceModel, vehicleStaticLoads, ratioSpecOf,
  type DesignState, type ComponentId, type PointKey, type Selection,
} from './store';

/** A row with where its part is in the 3D view. */
export interface StrengthTableRow extends PartRow {
  component: ComponentId | null;
  point: PointKey | null;
}
/** One strength group: the corners that share its strengths, and its parts (null: none to list, with why). */
export interface StrengthGroup {
  root: CornerId;
  corners: CornerId[];
  staticLoad: number;
  rows: StrengthTableRow[] | null;
  note?: string;
}

/** The *Part overloaded* rule's limit (the estimate's basis: × limit ÷ 3). */
export const STRENGTH_LIMIT = PROFILES.default.checks.partOverload?.threshold ?? 4.5;

const LINK_POINTS: Record<string, [PointKey, ComponentId]> = {
  'upper front link': ['ucaFwd', 'uca'], 'upper rear link': ['ucaAft', 'uca'],
  'lower front link': ['lcaFwd', 'lca'], 'lower rear link': ['lcaAft', 'lca'],
};

/** Where a part is in the 3D view: its part, and its joint (the hardpoint) when it is one. */
export function partPlace(part: string): { component: ComponentId | null; point: PointKey | null } {
  const at = (component: ComponentId | null, point: PointKey | null = null) => ({ component, point });
  switch (part) {
    case 'upper arm, front leg': case 'upper arm, rear leg': return at('uca');
    case 'upper arm, front pivot': return at('uca', 'ucaFwd');
    case 'upper arm, rear pivot': return at('uca', 'ucaAft');
    case 'lower arm, front leg': case 'lower arm, rear leg': return at('lca');
    case 'lower arm, front pivot': return at('lca', 'lcaFwd');
    case 'lower arm, rear pivot': return at('lca', 'lcaAft');
    case 'upper ball joint': return at('uca', 'ucaOut');
    case 'lower ball joint': return at('lca', 'lcaOut');
    case 'tie rod': return at('tieRod');
    case 'tie rod, inner end': return at('tieRod', 'trInner');
    case 'tie rod, outer end': return at('tieRod', 'trOuter');
    case 'pushrod': return at('spring');
    case 'pushrod, lower end': return at('spring', 'prArm');
    case 'pushrod, upper end': return at('spring', 'prRkr');
    case 'rocker pivot': return at('spring', 'rkrPiv1');
    case 'coilover and its mounts': case 'strut': return at('spring');
    case 'second spring and its mounts': return at('second');
    case 'strut (side load)': return at('spring', 'dmpChassis');
    case 'kingpin': return at('upright');
  }
  if (part.startsWith('arm, ')) return at('lca', /front|inner/.test(part) && !/outer/.test(part) ? 'lcaFwd' : 'lcaAft');
  const m = /^(.+ link)(?:, (chassis|upright) end)?$/.exec(part);
  const link = m ? LINK_POINTS[m[1]!] : undefined;
  if (link) {
    const out: Record<string, PointKey> = { ucaFwd: 'ucaOut', ucaAft: 'ucaOut2', lcaFwd: 'lcaOut', lcaAft: 'lcaOut2' };
    return at(link[1], m![2] === 'chassis' ? link[0] : m![2] === 'upright' ? out[link[0]]! : null);
  }
  if (m) return at('tieRod', m[2] === 'chassis' ? 'trInner' : m[2] === 'upright' ? 'trOuter' : null);
  return at(null);
}

/** Is this row the part a 3D selection picks (a part: its rows; a joint: its own)? */
export function rowPicked(row: { component: ComponentId | null; point: PointKey | null }, sel: Selection): boolean {
  if (!sel) return false;
  if (sel.kind === 'component') return row.component === sel.id;
  const ids = sel.kind === 'point' ? [sel.id] : sel.kind === 'edge' ? [sel.a, sel.b] : sel.ids;
  return row.point !== null && ids.includes(row.point);
}

/** The strength groups' roots, in corner order: FL / RL while an axle is linked, else each corner. */
export const strengthGroupRoots = (links: DesignState['strength']['links']): CornerId[] => [...new Set(CORNER_IDS.map((id) => strengthRoot(id, links)))];

// The parts of a geometry (design position) and their ratings per newton, worked out once per geometry and steering.
const cache = new Map<string, { loads: ReturnType<DoubleWishbone['partLoads']>; ratings: Map<string, number> | null } | null>();

function cornerParts(d: DesignState, id: CornerId, staticLoad: number) {
  const all = mergedCorners(d);
  const c = all[rootOf(id, d.links)];
  const steered = !!d.settings[id]?.steered;
  const mainRate = c.geom.second ? c.spring.springRate.value : undefined;
  const key = JSON.stringify([c.geom, mainRate, steered ? [d.steer, d.steerCurve, c.tireModel, c.tire, c.volumeChange, Math.round(staticLoad)] : 0]);
  if (cache.has(key)) return cache.get(key)!;
  let out: { loads: ReturnType<DoubleWishbone['partLoads']>; ratings: Map<string, number> | null } | null = null;
  try {
    const corner = new DoubleWishbone(toGeometry(c.geom, mainRate));
    const st = corner.design();
    if (st.solve.status === 'converged') {
      // (Round 21: a steered corner's tie rod also rated for turning the wheels at standstill, as the tests' check.)
      let extra: Map<string, number> | undefined;
      if (steered && staticLoad > 0) {
        const model = toForceModel(c.tireModel, c.tire, c.volumeChange);
        const f = tieRodParkingForce(corner, st, { cFactor: inputPerRev(0, ratioSpecOf(d)), load: staticLoad, ...(model ? { tire: { profile: toProfile(c.geom), model } } : {}) });
        if (f !== null && f > 0) extra = new Map([['tie rod', f / staticLoad]]);
      }
      out = { loads: corner.partLoads(st, RATED_CASES), ratings: corner.loadRatings(extra) };
    }
  } catch { out = null; }
  if (cache.size > 40) cache.delete(cache.keys().next().value!);
  cache.set(key, out);
  return out;
}

/** The Strength window's groups for a design. */
export function strengthGroups(d: DesignState): StrengthGroup[] {
  const s = d.strength;
  let loads: Record<CornerId, number> | null = null;
  try { loads = vehicleStaticLoads(d.vehicle, mergedCorners(d), d.links); } catch { loads = null; }
  return strengthGroupRoots(s.links).map((root) => {
    const corners = CORNER_IDS.filter((id) => strengthRoot(id, s.links) === root);
    const staticLoad = loads?.[root] ?? 0;
    const kind = mergedCorners(d)[rootOf(root, d.links)].geom.kind ?? 'doubleWishbone';
    if (kind === 'twistBeam' || kind === 'beamLeaf' || kind === 'beam4' || kind === 'beam3' || kind === 'beamWatts') {
      return { root, corners, staticLoad, rows: null, note: 'One axle under both wheels: its parts aren\u2019t worked out one by one (the tests don\u2019t check them either).' };
    }
    const parts = cornerParts(d, root, staticLoad);
    const list = parts?.loads?.[0];
    if (!parts || !list) return { root, corners, staticLoad, rows: null, note: 'The linkage can\u2019t hold the wheel at the design position, so its parts can\u2019t be worked out.' };
    const rows = partRows(list, parts.ratings, staticLoad, STRENGTH_LIMIT, s.parts[root], s).map((r) => ({ ...r, ...partPlace(r.part) }));
    return { root, corners, staticLoad, rows };
  });
}

/** The row the pointer is over in the Strength window (its corners and its part's place), lit in the 3D view. */
export const useStrengthHover = create<{ hover: { corners: CornerId[]; component: ComponentId | null; point: PointKey | null } | null }>(() => ({ hover: null }));
