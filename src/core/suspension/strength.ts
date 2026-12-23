/**
 * Round 23, step 1: how strong each part is, and how much of that a load uses (docs/MATH.md § Part strength).
 *
 * A part's strength comes from one of four sources (`StrengthSource`):
 *   estimate  — the app's generic rating (round 11, M4b): the worst of the 1-2-3 cases × the limit ÷ 3, per newton of
 *               the corner's static load — the same margin for every part;
 *   entered   — the user's own figure (a test, a calculation, a supplier): tension and compression, N;
 *   tube      — a round tube's: material (yield, modulus), outside diameter and wall, and the part's length; tension at
 *               yield, compression by buckling (Johnson's parabola for short tubes, Euler's for long, ends pinned);
 *   catalog   — a joint's catalog ratings (a rod end's or ball joint's static radial load, and its axial), N.
 *
 * A load (`PartLoad`, from partForces.ts) is a link's force along it (+ tension), an arm leg's force along it and across
 * it at its pivot end, or a joint's force across and along its axis. Its *use* of the part's strength is a share (1: at
 * the strength; above 1 it breaks): the interaction of what the part's strength is given for.
 */

/** A material's handbook values (yield strength MPa = N/mm², Young's modulus GPa). */
export interface Material { id: string; label: string; yieldMPa: number; modulusGPa: number; note?: string }

/**
 * Typical handbook values (ASM / MatWeb data sheets; docs/MATH.md § Part strength cites each). Suppliers' minimums can be
 * lower, and welding weakens the metal beside the weld (4130 and 6061-T6 most): enter your own for a welded part.
 */
export const MATERIALS: readonly Material[] = [
  { id: 'mild', label: 'Mild steel (1020, hot rolled)', yieldMPa: 210, modulusGPa: 200 },
  { id: 'dom1020', label: 'DOM steel tube (1020, cold drawn)', yieldMPa: 350, modulusGPa: 200 },
  { id: '4130', label: 'Chromoly 4130 (normalized)', yieldMPa: 460, modulusGPa: 205, note: 'Welded: weaker beside the weld unless heat treated after.' },
  { id: '6061', label: 'Aluminium 6061-T6', yieldMPa: 276, modulusGPa: 68.9, note: 'Welded: about half as strong beside the weld.' },
  { id: '7075', label: 'Aluminium 7075-T6', yieldMPa: 503, modulusGPa: 71.7, note: 'Not for welding.' },
  { id: 'ti64', label: 'Titanium Ti-6Al-4V (annealed)', yieldMPa: 880, modulusGPa: 113.8 },
];
export const materialOf = (id: string | undefined): Material | undefined => MATERIALS.find((m) => m.id === id);

export type StrengthSource = 'estimate' | 'entered' | 'tube' | 'catalog';

/** One part's strength as the user set it (absent: the estimate, at the overall factor). Forces N, lengths mm. */
export interface PartStrengthSpec {
  source: StrengthSource;
  /** Entered: the force it holds pulled (or, for a joint, any way), and pushed (absent: the same). */
  tension?: number; compression?: number;
  /** Tube: a material from MATERIALS, or 'custom' with its own yield (MPa) and modulus (GPa). */
  material?: string; yieldMPa?: number; modulusGPa?: number;
  /** Tube: outside diameter and wall (mm). */
  od?: number; wall?: number;
  /** Catalog: the static radial rating, and the axial (absent: not rated that way — the radial taken for it too). */
  radial?: number; axial?: number;
  /** This part's own required safety factor (absent: the overall one). */
  factor?: number;
}

/** The strength settings of a design (round 23): the overall factor, the left / right links, each part's own. */
export interface StrengthSettings {
  /** The safety factor every part needs unless it has its own (the test's worst load × this ≤ the strength). */
  factor: number;
  /** Left and right of an axle share their parts' strengths (separate from the dimension links). */
  links: { front: boolean; rear: boolean };
  /** Per strength group (its root corner: FL / RL when linked), part name → its strength. */
  parts: Partial<Record<'FL' | 'FR' | 'RL' | 'RR', Record<string, PartStrengthSpec>>>;
}
export const DEFAULT_STRENGTH: StrengthSettings = { factor: 1.5, links: { front: true, rear: true }, parts: {} };

const SOURCES: readonly StrengthSource[] = ['estimate', 'entered', 'tube', 'catalog'];
const NUM_KEYS = ['tension', 'compression', 'yieldMPa', 'modulusGPa', 'od', 'wall', 'radial', 'axial', 'factor'] as const;
const isRec = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);

/** One part's strength as saved: only the values it has (a plain estimate at the overall factor saves nothing). */
function specToJson(p: PartStrengthSpec): Record<string, unknown> | null {
  const out: Record<string, unknown> = { source: p.source };
  if (p.material) out.material = p.material;
  for (const k of NUM_KEYS) if (typeof p[k] === 'number' && Number.isFinite(p[k])) out[k] = p[k];
  return p.source === 'estimate' && Object.keys(out).length === 1 ? null : out;
}

/** The strength settings as saved in a project file (format 78); null when they are all the defaults. */
export function strengthToJson(s: StrengthSettings): Record<string, unknown> | null {
  const parts: Record<string, Record<string, unknown>> = {};
  for (const [root, byPart] of Object.entries(s.parts)) {
    const kept = Object.fromEntries(Object.entries(byPart ?? {}).map(([name, p]) => [name, specToJson(p)]).filter(([, j]) => j));
    if (Object.keys(kept).length) parts[root] = kept as Record<string, unknown>;
  }
  const plain = s.factor === DEFAULT_STRENGTH.factor && s.links.front && s.links.rear && !Object.keys(parts).length;
  return plain ? null : { factor: s.factor, links: { ...s.links }, parts };
}

/** Reads saved strength settings (absent or unreadable values: the defaults). */
export function readStrength(raw: unknown): StrengthSettings {
  const r = isRec(raw) ? raw : {};
  const links = isRec(r.links) ? r.links : {};
  const parts: StrengthSettings['parts'] = {};
  const byRoot = isRec(r.parts) ? r.parts : {};
  for (const root of ['FL', 'FR', 'RL', 'RR'] as const) {
    const g = byRoot[root];
    if (!isRec(g)) continue;
    const specs: Record<string, PartStrengthSpec> = {};
    for (const [name, p] of Object.entries(g)) {
      if (!isRec(p) || !SOURCES.includes(p.source as StrengthSource)) continue;
      const spec: PartStrengthSpec = { source: p.source as StrengthSource };
      if (typeof p.material === 'string') spec.material = p.material;
      for (const k of NUM_KEYS) if (typeof p[k] === 'number' && Number.isFinite(p[k]) && (p[k] as number) > 0) spec[k] = p[k] as number;
      specs[name] = spec;
    }
    if (Object.keys(specs).length) parts[root] = specs;
  }
  return {
    factor: typeof r.factor === 'number' && r.factor > 0 ? r.factor : DEFAULT_STRENGTH.factor,
    links: { front: links.front !== false, rear: links.rear !== false },
    parts,
  };
}

/** One part's strength set (round 23, step 2), or cleared (undefined: the estimate at the overall factor). */
export function withPartSpec(s: StrengthSettings, root: 'FL' | 'FR' | 'RL' | 'RR', part: string, spec: PartStrengthSpec | undefined): StrengthSettings {
  const group = { ...(s.parts[root] ?? {}) };
  if (spec && (spec.source !== 'estimate' || spec.factor! > 0)) group[part] = spec; else delete group[part];
  const parts = { ...s.parts, [root]: group };
  if (!Object.keys(group).length) delete parts[root];
  return { ...s, parts };
}

/**
 * An axle's left / right strength link on or off (round 23, step 2). Unlinking gives the right side a copy of the
 * left's parts (they start the same and then go their own ways); linking keeps the left's and drops the right's.
 */
export function withStrengthLink(s: StrengthSettings, axle: 'front' | 'rear', on: boolean): StrengthSettings {
  const [l, r] = axle === 'front' ? (['FL', 'FR'] as const) : (['RL', 'RR'] as const);
  const parts = { ...s.parts };
  if (on) delete parts[r];
  else if (parts[l]) parts[r] = JSON.parse(JSON.stringify(parts[l])) as Record<string, PartStrengthSpec>;
  return { ...s, links: { ...s.links, [axle]: on }, parts };
}

/** Where a corner's part strengths are kept: the axle's left corner while its sides are linked. */
export function strengthRoot(id: 'FL' | 'FR' | 'RL' | 'RR', links: StrengthSettings['links']): 'FL' | 'FR' | 'RL' | 'RR' {
  if (id === 'FR' && links.front) return 'FL';
  if (id === 'RR' && links.rear) return 'RL';
  return id;
}

/**
 * A part's load (N; lengths mm):
 *   link  — a rod with a joint at each end (tie rod, pushrod, coilover, a multilink link): its force along it, + pulled;
 *   leg   — an arm's leg from a chassis pivot to the ball joint: its force along it (+ pulled) and across it at the pivot
 *           (bending the leg, most at the ball joint end: × its length). With something mounted on it (`mount`: a
 *           coilover or pushrod; round 23), its worst section's `bending` and `torsion` (N·mm) from the pivot's force and
 *           the mount's together, and its force along it past the mount (`axialOut`) — see partForces.ts legLoad;
 *   joint — a ball joint, rod end or bushing: its force across its axis (radial) and along it (axial);
 *   other — a part known only by the size of its force (a custom linkage's joint).
 */
export type PartLoad =
  | { part: string; kind: 'link'; axial: number; length: number }
  | { part: string; kind: 'leg'; axial: number; transverse: number; length: number; bending?: number; torsion?: number; axialOut?: number; mount?: LegMountAt }
  | { part: string; kind: 'joint'; radial: number; axial: number }
  | { part: string; kind: 'other'; force: number };

export type LoadKind = PartLoad['kind'];

/** What is mounted on a leg and where: its share of the way from the pivot to the ball joint, and how far off the leg's line (mm). */
export interface LegMountAt { what: string; along: number; off: number }

/** A leg's worst bending and twist (N·mm): its own, or the force across it × its length (nothing mounted on it). */
export const legMoments = (l: Extract<PartLoad, { kind: 'leg' }>) => ({ bending: l.bending ?? l.transverse * l.length, torsion: l.torsion ?? 0 });

/** A part's load in a few words (its biggest force, N, for tables). */
export function loadSize(l: PartLoad): number {
  switch (l.kind) {
    case 'link': return Math.abs(l.axial);
    case 'leg': return Math.hypot(l.axial, l.transverse);
    case 'joint': return Math.hypot(l.radial, l.axial);
    case 'other': return l.force;
  }
}

/** A round tube's section: area (mm²), second moment (mm⁴), radius of gyration (mm), outer fibre (mm). Null: not a tube. */
export function tubeSection(od: number, wall: number): { area: number; inertia: number; gyration: number; c: number } | null {
  if (!(od > 0) || !(wall > 0)) return null;
  const id = Math.max(0, od - 2 * wall);
  const area = (Math.PI / 4) * (od ** 2 - id ** 2);
  const inertia = (Math.PI / 64) * (od ** 4 - id ** 4);
  return { area, inertia, gyration: Math.sqrt(inertia / area), c: od / 2 };
}

/**
 * A tube's strength along it (N): pulled, at yield (σ_y A); pushed, the buckling load with its ends pinned (K = 1) —
 * Euler's π² E A / λ² for a slender tube (λ = L / r ≥ λc = √(2π² E / σ_y)), Johnson's A (σ_y − (σ_y λ / 2π)² / E) for a
 * short one, where Euler's would overstate it (it is at most the yield load). `mode`: which held.
 */
export function tubeAxialStrength(t: { od: number; wall: number; yieldMPa: number; modulusGPa: number }, length: number): { tension: number; compression: number; mode: 'yield' | 'johnson' | 'euler' } | null {
  const s = tubeSection(t.od, t.wall);
  if (!s || !(t.yieldMPa > 0) || !(t.modulusGPa > 0)) return null;
  const Sy = t.yieldMPa, E = t.modulusGPa * 1000;
  const tension = Sy * s.area;
  if (!(length > 0)) return { tension, compression: tension, mode: 'yield' };
  const lam = length / s.gyration;
  const lamC = Math.sqrt((2 * Math.PI ** 2 * E) / Sy);
  if (lam >= lamC) return { tension, compression: (Math.PI ** 2 * E * s.area) / lam ** 2, mode: 'euler' };
  return { tension, compression: s.area * (Sy - (Sy * lam / (2 * Math.PI)) ** 2 / E), mode: 'johnson' };
}

/** A spec's tube values (its material's, or its own custom ones), or null when it isn't a complete tube. */
export function tubeOf(spec: PartStrengthSpec): { od: number; wall: number; yieldMPa: number; modulusGPa: number } | null {
  if (spec.source !== 'tube' || !(spec.od! > 0) || !(spec.wall! > 0)) return null;
  const m = materialOf(spec.material);
  const yieldMPa = m ? m.yieldMPa : spec.yieldMPa ?? 0, modulusGPa = m ? m.modulusGPa : spec.modulusGPa ?? 0;
  if (!(yieldMPa > 0) || !(modulusGPa > 0)) return null;
  return { od: spec.od!, wall: Math.min(spec.wall!, spec.od! / 2), yieldMPa, modulusGPa };
}

/** Which sources make sense for a load: a link or leg can be a tube; a joint has catalog ratings; any part can be entered. */
export function sourcesFor(kind: LoadKind): StrengthSource[] {
  if (kind === 'link' || kind === 'leg') return ['estimate', 'entered', 'tube'];
  if (kind === 'joint') return ['estimate', 'entered', 'catalog'];
  return ['estimate', 'entered'];
}

/**
 * A part's strength as forces (N): what it holds pulled and pushed (a joint: radial and axial). `estimate`: the app's
 * generic rating for it (N). Null: not enough set to say (a tube without its sizes, say).
 */
export function strengthForces(spec: PartStrengthSpec | undefined, kind: LoadKind, length: number, estimate: number | null): { tension: number; compression: number } | { radial: number; axial: number } | null {
  const s = spec ?? { source: 'estimate' as const };
  if (s.source === 'entered') {
    if (!(s.tension! > 0)) return null;
    return kind === 'joint' ? { radial: s.tension!, axial: s.compression! > 0 ? s.compression! : s.tension! } : { tension: s.tension!, compression: s.compression! > 0 ? s.compression! : s.tension! };
  }
  if (s.source === 'tube' && (kind === 'link' || kind === 'leg')) {
    const t = tubeOf(s);
    const a = t ? tubeAxialStrength(t, length) : null;
    return a ? { tension: a.tension, compression: a.compression } : null;
  }
  if (s.source === 'catalog' && kind === 'joint') {
    if (!(s.radial! > 0)) return null;
    return { radial: s.radial!, axial: s.axial! > 0 ? s.axial! : s.radial! };
  }
  if (!(estimate! > 0)) return null;
  return kind === 'joint' ? { radial: estimate!, axial: estimate! } : { tension: estimate!, compression: estimate! };
}

/**
 * How much of a part's strength a load uses (1: at its strength). Each way the strength is given, its share, added
 * (a linear interaction: conservative, the usual check when the combined rating isn't known):
 *   link / leg — |force along it| ÷ its strength that way (pulled or pushed; a leg with a mount on it, the worse of
 *                its two stretches); a tube leg adds its bending, the force across it × its length (the most moment, at
 *                the ball joint end) as a stress M c / I, ÷ the yield — with a mount on it, its worst section's bending
 *                and twist as one stress √(σ² + 3τ²);
 *   joint      — radial ÷ the radial strength + axial ÷ the axial strength;
 *   estimate / entered on other parts — the force's size ÷ the strength.
 * Null: the strength isn't known.
 */
export function strengthUse(load: PartLoad, spec: PartStrengthSpec | undefined, estimate: number | null): number | null {
  const s = spec ?? { source: 'estimate' as const };
  const length = load.kind === 'link' || load.kind === 'leg' ? load.length : 0;
  // The generic estimate rates a part by its force's size, as the tests' part check always has.
  if (s.source === 'estimate') return estimate! > 0 ? loadSize(load) / estimate! : null;
  const f = strengthForces(s, load.kind, length, estimate);
  if (!f) return null;
  if ('radial' in f) {
    if (load.kind !== 'joint') return loadSize(load) / f.radial;
    return load.radial / f.radial + Math.abs(load.axial) / f.axial;
  }
  if (load.kind === 'joint' || load.kind === 'other') return loadSize(load) / f.tension;
  const alongOf = (x: number) => (x >= 0 ? x / f.tension : -x / f.compression);
  // A leg with a mount on it: the worse of its force along it at the pivot and past the mount.
  const along = Math.max(alongOf(load.axial), load.kind === 'leg' && load.axialOut !== undefined ? alongOf(load.axialOut) : 0);
  if (load.kind !== 'leg') return along;
  const { bending, torsion } = legMoments(load);
  if (!(bending > 0) && !(torsion > 0)) return along;
  const t = tubeOf(s);
  const sec = t ? tubeSection(t.od, t.wall) : null;
  // Entered: only the force along it is rated (its across is said apart: bendingNote).
  if (!t || !sec) return along;
  // The worst section's bending and twist as one stress (von Mises: σ = M c / I, τ = T c / 2I).
  return along + (Math.hypot(bending, Math.sqrt(0.75) * torsion) * sec.c) / sec.inertia / t.yieldMPa;
}

/**
 * Round 23, step 2: the assembly a part belongs to, for the Strength menu's list (the user: "grouped by their
 * connections"): an arm with its legs, pivots and ball joint; a rod with its ends; the spring and damper; the rest.
 */
export function assemblyOf(part: string): string {
  if (part.startsWith('upper arm') || part === 'upper ball joint') return 'Upper arm';
  if (part.startsWith('lower arm') || part === 'lower ball joint') return 'Lower arm';
  if (part.startsWith('arm, ') || part === 'kingpin') return 'Arm and kingpin';
  if (part.startsWith('tie rod')) return 'Tie rod';
  if (part.startsWith('pushrod') || part === 'rocker pivot') return 'Pushrod and rocker';
  if (part === 'coilover and its mounts') return 'Spring and damper';
  if (part.startsWith('strut')) return 'Strut';
  const link = /^(.+ link)(, .+)?$/.exec(part);
  if (link) return link[1]!.charAt(0).toUpperCase() + link[1]!.slice(1);
  return 'Other joints';
}

/** One part's line in the Strength menu (round 23, step 2). Forces N, lengths mm. */
export interface PartRow {
  part: string;
  assembly: string;
  kind: LoadKind;
  /** A link's or leg's length (its tube's buckling length); null for a joint. */
  length: number | null;
  /** What is mounted on this leg and where (its bending between the ends is worked out with it); none: nothing. */
  mount?: LegMountAt;
  /** The app's generic estimate (the 1-2-3 rating × limit ÷ 3 × the static load); null: the design cases barely load it. */
  estimate: number | null;
  spec: PartStrengthSpec | undefined;
  /** What it holds as set (a joint: radial and axial); null: not enough set (or barely loaded on the estimate). */
  holds: { tension: number; compression: number } | { radial: number; axial: number } | null;
  /** A tube's way of giving way pushed. */
  mode?: 'yield' | 'johnson' | 'euler';
  /** The safety factor it needs, and whether it is its own. */
  factor: number; ownFactor: boolean;
}

/**
 * Each part's row (round 23, step 2): from a corner's parts at the design position (`loads`: one PartLoad per part,
 * for its kind and length), its ratings per newton of static load (DoubleWishbone.loadRatings), the static load (N)
 * and the limit (the *Part overloaded* rule's, 4.5). A part the cases load under 2 % of the most loaded one has no
 * estimate (as the tests' part check: it isn't judged unless given its own strength).
 */
export function partRows(loads: readonly PartLoad[], ratings: ReadonlyMap<string, number> | null, staticLoad: number, limit: number, specs: Readonly<Record<string, PartStrengthSpec>> | undefined, s: StrengthSettings): PartRow[] {
  const top = ratings && ratings.size ? Math.max(...ratings.values()) : 0;
  const seen = new Set<string>();
  const out: PartRow[] = [];
  for (const l of loads) {
    if (seen.has(l.part)) continue;
    seen.add(l.part);
    const r = ratings?.get(l.part) ?? 0;
    const estimate = r > 0 && r >= 0.02 * top && staticLoad > 0 ? (r * limit) / 3 * staticLoad : null;
    const spec = specs?.[l.part];
    const length = l.kind === 'link' || l.kind === 'leg' ? l.length : null;
    const holds = strengthForces(spec, l.kind, length ?? 0, estimate);
    const t = spec?.source === 'tube' ? tubeOf(spec) : null;
    const mode = t && length !== null ? tubeAxialStrength(t, length)?.mode : undefined;
    out.push({
      part: l.part, assembly: assemblyOf(l.part), kind: l.kind, length, ...(l.kind === 'leg' && l.mount ? { mount: l.mount } : {}), estimate, spec, holds,
      ...(mode ? { mode } : {}), factor: factorOf(spec, s), ownFactor: spec?.factor! > 0,
    });
  }
  // Each assembly's parts together, the assemblies in the order they first come (an arm's ball joint comes after
  // the other arm's pivots in the linkage's own order).
  const first = new Map<string, number>();
  out.forEach((r, i) => { if (!first.has(r.assembly)) first.set(r.assembly, i); });
  return out.map((r, i) => ({ r, i })).sort((a, b) => first.get(a.r.assembly)! - first.get(b.r.assembly)! || a.i - b.i).map((x) => x.r);
}

/** The required factor of a part: its own, or the overall one. */
export const factorOf = (spec: PartStrengthSpec | undefined, s: StrengthSettings) => (spec?.factor! > 0 ? spec!.factor! : s.factor > 0 ? s.factor : 1);

/**
 * Round 23: where *Part overloaded* warns (× the static load): its limit ÷ the overall safety factor (4.5 ÷ 1.5 = 3×,
 * as it always warned), so the overall factor reaches the parts left on the estimate too.
 */
export const partWarnAt = (limit: number, s: StrengthSettings | undefined) => limit / (s?.factor! > 0 ? s!.factor : DEFAULT_STRENGTH.factor);

/** The margin a use leaves: how many times the load the part would hold (∞ for no load). */
export const marginOf = (use: number | null) => (use === null ? null : use > 0 ? 1 / use : Infinity);
