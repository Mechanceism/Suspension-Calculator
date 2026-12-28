/**
 * Round 23, step 3: each part's worst load in a test against its own strength (suspension/strength.ts): through the
 * drive, the share of its strength each part uses (strengthUse), the most per part, when and in which segment, with
 * the load then (its sign kept: pulled or pushed, across or along).
 *
 * Cheap enough to run on every corner through the drive: the linkage is solved once per position (travel in 5 mm
 * steps, the rack in 1.5 mm; kept across runs of the same geometry), for the three unit forces at the contact
 * (DoubleWishbone.partLoadBasis); any tire force's part loads there are those combined. Each corner is looked at every
 * 10 ms while its tire's force is within 60 % of the most it has reached, every 50 ms otherwise, and at once when the
 * force has grown by a tenth since it was last looked at (a bump's peak between two looks).
 */
import { CORNER_IDS, isLeft, type CornerId } from '../vehicle/vehicle';
import { tireForceInCorner } from '../suspension/partForces';
import { tieRodParkingForce } from '../suspension/steeringEffort';
import { inputPerRev, cornerRack } from './steer';
import { strengthRoot, strengthUse, factorOf, DEFAULT_STRENGTH, type PartLoad, type PartStrengthSpec, type StrengthSettings } from '../suspension/strength';
import type { DoubleWishbone } from '../suspension/doubleWishbone';
import type { AssembledVehicle, VehicleProblem } from '../optimize/vehicle';
import type { Vec3 } from '../math/vec3';
import type { Finding, Severity } from './checks';

/** One part's worst moment in a run: the share of its strength used (1: at it), when, in which segment, and its load then. */
export interface PartWorst { use: number; t: number; segment: number; load: PartLoad }
/** Each corner's parts' worst moments (round 23: RideMeasures.partUse). */
export type PartUse = Partial<Record<CornerId, Record<string, PartWorst>>>;

/** A tracker's state at a checkpoint (`save` / `restore`). */
export interface PartUseState { run: PartUse; gate: ([number, number, number] | null)[] }

/**
 * The tire's force on a corner at a moment (N, in the tire's frame) and its travel (mm) and rack (mm). `force`: the
 * force already in the corner's frame (x outboard, y up, z forward; the optimizer's solved cases), used instead.
 */
export interface PartMomentIn { fx: number; fy: number; load: number; travel: number; rack: number; force?: Vec3 }

/** Round 21: each assembly's steered corners' tie rod steering case (per newton of static load), worked out once. */
const steerRatings = new WeakMap<AssembledVehicle, Map<string, ReadonlyMap<string, number> | undefined>>();
/**
 * Round 21 (V6's gap): a steered corner's other rated cases — the tie rod's force turning the wheels at standstill
 * (steeringEffort.ts tieRodParkingForce), per newton of its static load — or none. (Round 23, step 5: here from
 * rideWorld.ts, for the optimizer's part goal too.)
 */
export function steerRatingOf(p: VehicleProblem, asm: AssembledVehicle, id: CornerId, staticLoad: number): ReadonlyMap<string, number> | undefined {
  if (!p.steering?.steered[id] || !(staticLoad > 0)) return undefined;
  let byCorner = steerRatings.get(asm);
  if (!byCorner) steerRatings.set(asm, (byCorner = new Map()));
  const key = `${id}|${staticLoad}`; // (the exact load: rounded, a load would get the answer of the one asked first)
  if (byCorner.has(key)) return byCorner.get(key);
  let out: ReadonlyMap<string, number> | undefined;
  try {
    const c = asm.built.get(p.roots[id]), tire = asm.corners.find((x) => x.id === id)?.tire;
    const st = c?.design();
    const f = c && st && st.solve.status === 'converged'
      ? tieRodParkingForce(c, st, { cFactor: inputPerRev(0, p.steering), load: staticLoad, ...(tire ? { tire: { profile: tire.profile, model: tire.model } } : {}) })
      : null;
    if (f !== null && f > 0) out = new Map([['tie rod', f / staticLoad]]);
  } catch { out = undefined; }
  byCorner.set(key, out);
  return out;
}

// (Measured on the default car, Autocross (simple): the tracking 0.37 s of a 7.6 s run, 0.17 s with the positions
// already solved; each part's worst within 0.5 % of looking every 5 ms at 4 mm / 1 mm.)
const TRAVEL_STEP = 5, RACK_STEP = 1.5, LOOK_EVERY = 0.01, LOOK_SELDOM = 0.05, NEAR = 0.6, GROWN = 1.1;

type Basis = { spin: Vec3; at: (F: Vec3) => PartLoad[] } | null;
/**
 * The solved positions of a geometry, kept across runs (the same design is driven again and again: every test of
 * *Run all*, the optimizer's tries, the ladder's re-drives): the last few geometries.
 */
const BASES = new Map<string, Map<string, Basis>>();
function basisFor(c: DoubleWishbone): Map<string, Basis> {
  const key = JSON.stringify(c.geometry);
  let m = BASES.get(key);
  if (m) { BASES.delete(key); BASES.set(key, m); return m; }
  m = new Map();
  BASES.set(key, m);
  if (BASES.size > 12) BASES.delete(BASES.keys().next().value!);
  return m;
}

/** Does this part have a strength of its own (or a factor of its own): judged by *Part under its safety factor*. */
export const ownStrength = (spec: PartStrengthSpec | undefined) => !!spec && (spec.source !== 'estimate' || spec.factor! > 0);

/**
 * A run's tracker of each part's worst use. `ratings(id)`: the corner's ratings per newton of static load (with the tie
 * rod's steering case on a steered corner), as the tests' part check rates parts (the estimate's basis).
 */
export function partUseTracker(p: VehicleProblem, asm: AssembledVehicle, staticLoad: Record<CornerId, number>, limit: number, ratings: (id: CornerId, c: DoubleWishbone) => ReadonlyMap<string, number> | null) {
  const strength: StrengthSettings = p.strength ?? DEFAULT_STRENGTH;
  const corners = CORNER_IDS.map((id) => {
    const c = asm.built.get(p.roots[id]);
    if (!c) return null;
    let r: ReadonlyMap<string, number> | null = null;
    try { r = ratings(id, c); } catch { r = null; }
    // (A corner without parts of its own — solid axles, the twist beam — isn't tracked.)
    try { if (!c.partLoadBasis(c.design())) return null; } catch { return null; }
    const top = r && r.size ? Math.max(...r.values()) : 0;
    const specs = strength.parts[strengthRoot(id, strength.links)] ?? {};
    const est = new Map<string, number | null>();
    const estimate = (part: string) => {
      if (!est.has(part)) { const x = r?.get(part) ?? 0; est.set(part, x > 0 && x >= 0.02 * top ? (x * limit) / 3 * Math.max(staticLoad[id], 1) : null); }
      return est.get(part)!;
    };
    return { id, c, specs, estimate, basis: basisFor(c), lastT: -1e9, lastF: 0, maxF: 0 };
  });
  const run: PartUse = {};
  let seg: PartUse = {};
  const keep = (into: PartUse, id: CornerId, part: string, w: PartWorst) => {
    const m = (into[id] ??= {});
    if (!m[part] || w.use > m[part]!.use) m[part] = w;
  };
  return {
    /** The run's worst so far. */
    run,
    /**
     * For a checkpoint: the worst so far and when each corner was last looked at (its force then, and the most it had
     * reached), so a drive resumed from it looks at the same moments as the whole drive and finds the same worst.
     */
    save(): PartUseState { return { run: JSON.parse(JSON.stringify(run)) as PartUse, gate: corners.map((c) => (c ? [c.lastT, c.lastF, c.maxF] : null)) }; },
    restore(saved: PartUseState | undefined) {
      if (!saved) return;
      for (const [id, m] of Object.entries(saved.run)) run[id as CornerId] = { ...m };
      saved.gate.forEach((g, k) => { const c = corners[k]; if (c && g) [c.lastT, c.lastF, c.maxF] = g; });
    },
    /** Start a segment's own worst (for its findings). */
    startSegment() { seg = {}; },
    segment: () => seg,
    /** A step: look at corner `k` if it's due (or its force grew). */
    step(k: number, at: PartMomentIn, t: number, segment: number) {
      const c = corners[k];
      if (!c) return;
      const f = Math.hypot(at.fx, at.fy, at.load);
      // (Often while the tire's force is near the most it has been, seldom while it is well under it.)
      const dt = t - c.lastT;
      if (!(f > c.lastF * GROWN) && !(dt >= LOOK_EVERY && f >= NEAR * c.maxF) && !(dt >= LOOK_SELDOM)) return;
      c.lastT = t; c.lastF = f; c.maxF = Math.max(c.maxF, f);
      const tv = Math.round(at.travel / TRAVEL_STEP) * TRAVEL_STEP;
      // (Round 24, W7: a corner on a rack of its own at that rack's travel.)
      const own = p.steering ? cornerRack(p.steering, c.id, at.rack) : at.rack;
      const rack = p.steering?.steered[c.id] ? Math.round((isLeft(c.id) ? own : -own) / RACK_STEP) * RACK_STEP : 0;
      const key = `${tv}|${rack}`;
      let b = c.basis.get(key);
      if (b === undefined) {
        b = null;
        try {
          const s = c.c.solve({ travel: tv, rack });
          const at3 = s.solve.status === 'converged' ? c.c.partLoadBasis(s) : null;
          if (at3) b = { spin: s.spinAxis, at: at3 };
        } catch { b = null; }
        if (c.basis.size > 2000) c.basis.clear();
        c.basis.set(key, b);
      }
      if (!b) return;
      const loads = b.at(at.force ?? tireForceInCorner(b.spin, isLeft(c.id), at.fx, at.fy, at.load));
      for (const l of loads) {
        const use = strengthUse(l, c.specs[l.part], c.estimate(l.part));
        if (use === null || !(use > 0)) continue;
        const w = { use, t, segment, load: l };
        keep(run, c.id, l.part, w);
        keep(seg, c.id, l.part, w);
      }
    },
    /** A part's required factor and whether it has its own strength (or factor). */
    specOf(id: CornerId, part: string) { const spec = corners[CORNER_IDS.indexOf(id)]?.specs[part]; return { factor: factorOf(spec, strength), own: ownStrength(spec), spec }; },
    /** A part's estimate (N), or null. */
    estimateOf(id: CornerId, part: string) { return corners[CORNER_IDS.indexOf(id)]?.estimate(part) ?? null; },
  };
}
export type PartUseTracker = ReturnType<typeof partUseTracker>;

/**
 * *Part under its safety factor* (round 23, step 3) for a segment: each corner's parts with a strength (or factor) of
 * their own whose worst load × their factor came past their strength — the furthest under first (at most 3 named, then
 * how many more). Past the strength itself it would have broken (said so); the run goes on either way.
 */
export function partMarginFindings(severity: Severity, uses: PartUseTracker, out: Finding[]): void {
  const seg = uses.segment();
  for (const id of CORNER_IDS) {
    const m = seg[id];
    if (!m) continue;
    const under = Object.entries(m).map(([part, w]) => ({ part, w, ...uses.specOf(id, part) }))
      .filter((x) => x.own && x.w.use * x.factor > 1)
      .sort((a, b) => b.w.use * b.factor - a.w.use * a.factor);
    if (!under.length) continue;
    const one = (x: (typeof under)[number]) => `${x.part} ${x.w.use > 1 ? 'would have broken' : `at ${(1 / x.w.use).toFixed(2)}× margin (needs ${+x.factor.toFixed(2)}×)`} at ${x.w.t.toFixed(1)} s, ${loadText(x.w.load)}`;
    const more = under.length > 3 ? ` and ${under.length - 3} more` : '';
    out.push({
      check: 'partMargin', severity, corners: [id], t: under[0]!.w.t,
      text: `${id} part${under.length > 1 ? 's' : ''} under ${under.length > 1 ? 'their' : 'its'} safety factor: ${under.slice(0, 3).map(one).join(' · ')}${more}`,
    });
  }
}

/** A load in words (N): "pushed 12.4 kN", "across 8.1 kN, along 0.6 kN". */
export function loadText(l: PartLoad): string {
  const kN = (n: number) => `${(Math.abs(n) / 1000).toFixed(Math.abs(n) < 10000 ? 2 : 1)} kN`;
  switch (l.kind) {
    case 'link': return `${l.axial >= 0 ? 'pulled' : 'pushed'} ${kN(l.axial)}`;
    case 'leg': {
      // With a mount on it: the worse stretch along it, and its worst bending (N·m).
      const ax = l.axialOut !== undefined && Math.abs(l.axialOut) > Math.abs(l.axial) ? l.axialOut : l.axial;
      const bend = l.bending !== undefined && l.bending > 1000 ? `, bent ${(l.bending / 1000).toFixed(0)} N·m by the ${l.mount?.what ?? 'mount'}` : '';
      return `${ax >= 0 ? 'pulled' : 'pushed'} ${kN(ax)}${l.transverse > 1 && !bend ? `, ${kN(l.transverse)} across` : ''}${bend}`;
    }
    case 'joint': return `${kN(l.radial)} across${Math.abs(l.axial) > 1 ? `, ${kN(l.axial)} along` : ''}`;
    case 'other': return kN(l.force);
  }
}
