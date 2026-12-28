/**
 * The road in the world (round 11, M3a; docs/MATH.md § Tests, the road in the world): where a point of the
 * ground plane (x, y, m — the course's top view: heading 0 = +x, + = left) is on the course — which segment,
 * how far along it, how far off its centerline — and the road's height and surface normal there.
 *
 * The course is the one drawn (course.ts): straights and arcs of the segments' radius, each segment's grades
 * (a transition's changing evenly) and bank (+ = the left side lower), its rough surface and bumps / potholes
 * across its width. Before the start and past the end the road goes straight on at the first / last grade.
 * Where the bank changes from one segment to the next it eases across the join, over 1 m of road per cm the
 * edge 1 m out rises or falls (at least 4 m, at most half of either segment): a step would be a ledge under the
 * outer wheels, and a short ease a ramp that throws a fast car into the air.
 *
 * A lookup starts from the segment found last time (`hint`), so a car on a course that passes near itself
 * stays on the part it is driving; the others are searched only when that fails.
 */
import { gradeAlong, heightAlong, gradeParts, startGrade, endGrade, type SegmentSpec } from './segments';
import { roadHeight } from './road';

export type SurfaceSegment = Pick<SegmentSpec, 'distance' | 'path' | 'radius' | 'grade' | 'gradeEnd' | 'gradeIn' | 'gradeOut' | 'bank' | 'road'>;

interface Piece {
  sg: SurfaceSegment;
  /** Start: top view (m), height (m), heading (rad), distance from the course start (m). */
  x0: number; y0: number; z0: number; h0: number; total0: number;
  /** Curvature per road distance, 1/m (+ = left: a turn's angle is its distance / radius, as the course is drawn); length along the road, m. */
  c: number; d: number;
  /** Its grade, part by part (gradeParts). */
  parts: ReturnType<typeof gradeParts>;
}

/**
 * Round 34, L2: what a tire's lookup needs of a segment, worked out once (surfaceInto). Only a segment at one grade
 * (`even`), its bank its neighbours' too, has its own fast way (a turn between two others, or any straight); the rest go
 * the general way.
 */
interface FastPiece {
  even: boolean;
  /** Its grade: sin, cos; its start heading: sin, cos; sin / cos of heading ± grade; its bank: the angle, tan, cos (at least 0.05). */
  sG: number; cG: number; sH: number; cH: number;
  sHp: number; cHp: number; sHm: number; cHm: number;
  bank: number; tB: number; cB: number;
  /** A turn's circle: its centre, the heading at its middle, its radius over the ground (Infinity on a straight). */
  cx: number; cy: number; mid: number; rIn: number;
  grade: number;
  /** The joins at its start and end: whether the grade changes there, and whether it falls. */
  kink0: boolean; kink1: boolean; crest: boolean;
}

export interface SurfaceMap {
  pieces: Piece[];
  /** The whole course's length along the road, m. */
  length: number;
  fast: FastPiece[];
  /** Whether any of it has rough surface, bumps or potholes. */
  anyRoad: boolean;
}

/** Where a ground point is on the course. */
export interface CourseWhere {
  segment: number;
  /** Along the segment and from the course start, m (negative before the start; past its distance after the end). */
  s: number;
  total: number;
  /** Off the centerline, m, horizontal (+ = left). */
  lateral: number;
  /** The centerline's heading there (rad), its grade (rad, + = uphill), the bank (rad, + = left lower), curvature (1/m along the road, + = left). */
  heading: number;
  grade: number;
  bank: number;
  curvature: number;
}

export interface SurfacePoint {
  /** The road's height, m. */
  z: number;
  /** Its surface normal (unit, z up). */
  normal: { x: number; y: number; z: number };
  where: CourseWhere;
  /** Round 11, M3c2 (with a footprint): the road under a tire without its rough surface and bumps / potholes — height (m) and normal. */
  base: { z: number; normal: { x: number; y: number; z: number } };
  /** Round 11, M3c2 (with a footprint): rough surface or bumps / potholes within reach, the most they rise above `base` (m) and their shortest shape (m); null on smooth road. */
  rough: { up: number; fine: number } | null;
  /** Round 11 (with a footprint): the footprint spans a join where the grade changes — `base` the plane through both sides. */
  kink?: boolean;
}

/** The shortest bank ease (m), and its runoff: the rise of the road 1 m out from the centerline per metre along (1 cm per m). */
const BANK_EASE = 4;
const BANK_RUNOFF = 0.01;

/** The course laid out once: each segment's start, heading and curvature. */
export function surfaceMap(segs: SurfaceSegment[]): SurfaceMap {
  const pieces: Piece[] = [];
  let x = 0, y = 0, z = 0, h = 0, total = 0;
  for (const sg of segs) {
    const d = Math.max(0, sg.distance);
    const c = sg.path === 'straight' ? 0 : (sg.path === 'left' ? 1 : -1) / Math.max(sg.radius, 0.1);
    pieces.push({ sg, x0: x, y0: y, z0: z, h0: h, total0: total, c, d, parts: gradeParts(sg) });
    const e = plan(pieces[pieces.length - 1]!, d);
    x = e.x; y = e.y; h = e.h;
    z += heightAlong(sg, d);
    total += d;
  }
  const m: SurfaceMap = { pieces, length: total, fast: [], anyRoad: pieces.some((p) => !!p.sg.road) };
  m.fast = pieces.map((_, i) => fastPiece(m, i));
  return m;
}

function fastPiece(m: SurfaceMap, i: number): FastPiece {
  const ps = m.pieces, p = ps[i]!, sg = p.sg, g = sg.grade, h = p.h0, bank = sg.bank ?? 0;
  const oneGrade = gradeParts(sg).length === 1 && gradeParts(sg)[0]!.g0 === g && (sg.gradeEnd === undefined || sg.gradeEnd === g);
  const bankOf = (j: number) => (j >= 0 && j < ps.length ? ps[j]!.sg.bank ?? 0 : bank), sameBank = bankOf(i - 1) === bank && bankOf(i + 1) === bank;
  const straight = Math.abs(p.c) < 1e-12, inner = i > 0 && i < ps.length - 1, cg = Math.max(Math.cos(g), 0.05);
  return {
    even: oneGrade && sameBank && !sg.road && p.d > 0 && (p.c === 0 || (!straight && inner)),
    sG: Math.sin(g), cG: Math.cos(g), sH: Math.sin(h), cH: Math.cos(h),
    sHp: Math.sin(g + h), cHp: Math.cos(g + h), sHm: Math.sin(h - g), cHm: Math.cos(h - g),
    bank, tB: Math.tan(bank), cB: Math.max(Math.cos(bank), 0.05),
    cx: straight ? 0 : p.x0 - (cg * Math.sin(h)) / p.c, cy: straight ? 0 : p.y0 + (cg * Math.cos(h)) / p.c,
    mid: h + (p.c * p.d) / 2, rIn: straight ? Infinity : Math.cos(g) / Math.abs(p.c),
    grade: g, kink0: kinkAt(m, i), kink1: kinkAt(m, i + 1), crest: crestAt(m, i) || crestAt(m, i + 1),
  };
}

/** ∫₀ˢ cos(a + b·t) dt and ∫₀ˢ sin(a + b·t) dt. */
const iCos = (a: number, b: number, s: number) => (Math.abs(b * s) < 1e-9 ? s * Math.cos(a) - (b * s * s * Math.sin(a)) / 2 : (Math.sin(a + b * s) - Math.sin(a)) / b);
const iSin = (a: number, b: number, s: number) => (Math.abs(b * s) < 1e-9 ? s * Math.sin(a) + (b * s * s * Math.cos(a)) / 2 : (Math.cos(a) - Math.cos(a + b * s)) / b);

/**
 * The centerline's top-view point and heading at road distance s along a piece: heading h₀ + c·s, over the
 * ground at cos(grade) of the road's length — ∫ cos γ(t)·(cos h(t), sin h(t)) dt, exact (both change evenly).
 * Outside [0, d] the piece goes on at its end grades, still turning (for the lookup's search only).
 */
function plan(p: Piece, s: number): { x: number; y: number; h: number } {
  return planInto(p, s, { x: 0, y: 0, h: 0 });
}
type Plan = { x: number; y: number; h: number };
/** One stretch of plan (from x, y, h at grade gA changing by gk a metre, L along) into out. */
function partInto(p: Piece, x: number, y: number, h: number, gA: number, gk: number, L: number, out: Plan): Plan {
  const nx = x + (iCos(gA - h, gk - p.c, L) + iCos(gA + h, gk + p.c, L)) / 2;
  const ny = y + (iSin(h + gA, p.c + gk, L) + iSin(h - gA, p.c - gk, L)) / 2;
  out.x = nx; out.y = ny; out.h = h + p.c * L;
  return out;
}
/** As plan, into out (round 14, the restructure: the lookups ask it in their Newton steps; the same arithmetic). */
function planInto(p: Piece, s: number, out: Plan): Plan {
  const parts = p.parts;
  if (parts.length > 1) {
    // Round 16, R7: a rounded segment, part by part (straight on at its end grade past the end).
    if (s < 0) return partInto(p, p.x0, p.y0, p.h0, parts[0]!.g0, 0, s, out);
    let x = p.x0, y = p.y0, h = p.h0, done = 0;
    for (const q of parts) {
      const L = Math.min(q.len, s - done);
      partInto(p, x, y, h, q.g0, q.k, L, out);
      done += L; x = out.x; y = out.y; h = out.h;
      if (s - done <= 0) return out;
    }
    return partInto(p, x, y, h, endGrade(p.sg), 0, s - done, out);
  }
  const g0 = p.sg.grade, k = p.sg.gradeEnd !== undefined && p.d > 0 ? (p.sg.gradeEnd - g0) / p.d : 0;
  if (s <= p.d || k === 0) return partInto(p, p.x0, p.y0, p.h0, g0, s < 0 ? 0 : k, s, out);
  partInto(p, p.x0, p.y0, p.h0, g0, k, p.d, out);
  return partInto(p, out.x, out.y, out.h, g0 + k * p.d, 0, s - p.d, out);
}
/** Scratch plans for the lookups (read before the next ask). */
const PQ: Plan = { x: 0, y: 0, h: 0 }, PT: Plan = { x: 0, y: 0, h: 0 }, PL: Plan = { x: 0, y: 0, h: 0 };

const wrap = (a: number) => a - 2 * Math.PI * Math.round(a / (2 * Math.PI));
const gradeOf = (p: Piece, s: number) => gradeAlong(p.sg, Math.min(Math.max(s, 0), p.d));

/** A point's road distance along a piece (the nearest centerline point; Newton from the arc's circle) and its offset from it. */
function project(p: Piece, x: number, y: number, out: { s: number; n: number } = { s: 0, n: 0 }): { s: number; n: number } {
  let s: number;
  if (Math.abs(p.c) < 1e-12) {
    s = ((x - p.x0) * Math.cos(p.h0) + (y - p.y0) * Math.sin(p.h0)) / Math.max(Math.cos(p.sg.grade), 0.05);
  } else {
    // The circle at the mean grade: plan radius cos γ / |c|.
    const cg = Math.max(Math.cos(gradeOf(p, p.d / 2)), 0.05);
    const cx = p.x0 - (cg * Math.sin(p.h0)) / p.c, cy = p.y0 + (cg * Math.cos(p.h0)) / p.c;
    const px = x - cx, py = y - cy;
    const h = p.c > 0 ? Math.atan2(px, -py) : Math.atan2(-px, py);
    const mid = p.h0 + (p.c * p.d) / 2;
    s = p.d / 2 + wrap(h - mid) / p.c;
  }
  let n = 0;
  for (let k = 0; k < 8; k++) {
    const q = planInto(p, s, PQ);
    const dx = x - q.x, dy = y - q.y;
    const a = dx * Math.cos(q.h) + dy * Math.sin(q.h);
    n = -dx * Math.sin(q.h) + dy * Math.cos(q.h);
    if (Math.abs(a) < 1e-10) break;
    const den = Math.cos(gradeOf(p, s)) - p.c * n;
    if (!(Math.abs(den) > 1e-6)) break;
    s += a / den;
  }
  out.s = s; out.n = n;
  return out;
}

type Hit = { i: number; s: number; n: number; ext?: boolean };

/**
 * Which segment a ground point is on: the one it projects inside (nearest the centerline) — the hint's and its
 * neighbours first; else the nearest end of any (before the start / past the end the road goes straight on).
 */
const PICK_TOL = 1e-7;
const PR = { s: 0, n: 0 };
/** Segment i's hit if the point projects inside it (a new Hit only then). */
function insideHit(ps: Piece[], i: number, x: number, y: number): Hit | null {
  const p = ps[i]!;
  const pr = project(p, x, y, PR);
  const inner = Math.abs(p.c) < 1e-12 || Math.sign(p.c) * pr.n < Math.cos(gradeOf(p, pr.s)) / Math.abs(p.c);
  return pr.s >= -PICK_TOL && pr.s <= p.d + PICK_TOL && inner ? { i, s: pr.s, n: pr.n } : null;
}
/** The course's two ends go straight on along their tangents (s past the end: by the road's length at its grade). */
function tangentHit(ps: Piece[], i: number, atEnd: boolean, x: number, y: number): Hit | null {
  const p = ps[i]!;
  const e = planInto(p, atEnd ? p.d : 0, PT);
  const dx = x - e.x, dy = y - e.y;
  const a = dx * Math.cos(e.h) + dy * Math.sin(e.h);
  if (atEnd ? !(a > PICK_TOL) : !(a < -PICK_TOL)) return null;
  const cg = Math.max(Math.cos(atEnd ? endGrade(p.sg) : startGrade(p.sg)), 0.05);
  return { i, s: atEnd ? p.d + a / cg : a / cg, n: -dx * Math.sin(e.h) + dy * Math.cos(e.h), ext: true };
}
/** c if it is nearer the centerline than best (by more than 1e-9), else best. */
const nearer = (c: Hit | null, best: Hit | null): Hit | null => (c && (!best || Math.abs(c.n) < Math.abs(best.n) - 1e-9) ? c : best);
/** Segment i's candidates (inside it, and the course's ends) against best. */
function considerHit(ps: Piece[], i: number, x: number, y: number, best: Hit | null): Hit | null {
  const N = ps.length;
  best = nearer(insideHit(ps, i, x, y), best);
  if (i === 0) best = nearer(tangentHit(ps, 0, false, x, y), best);
  if (i === N - 1) best = nearer(tangentHit(ps, N - 1, true, x, y), best);
  return best;
}

function pick(m: SurfaceMap, x: number, y: number, hint: number): Hit {
  // (Round 14, the restructure: the candidates by module functions, not closures made each lookup; the same order.)
  const ps = m.pieces;
  const N = ps.length;
  const h0 = Math.min(Math.max(0, Math.round(hint) || 0), N - 1);
  let best: Hit | null = null;
  // Near the hint: the hint's segment, then outward. Accept the first ring that has one.
  for (let r = 0; r <= 2 && !best; r++) {
    if (r === 0) best = considerHit(ps, h0, x, y, best);
    else { if (h0 - r >= 0) best = considerHit(ps, h0 - r, x, y, best); if (h0 + r < N) best = considerHit(ps, h0 + r, x, y, best); }
  }
  if (best) return best;
  for (let i = 0; i < N; i++) best = considerHit(ps, i, x, y, best);
  if (best) return best;
  // Outside every segment (off to one side of a join, or past an arc's centre): the nearest segment end.
  let near: Hit & { dist: number } = { i: 0, s: 0, n: 0, dist: Infinity };
  ps.forEach((p, i) => {
    for (const s of [0, p.d]) {
      const e = plan(p, s);
      const dist = Math.hypot(x - e.x, y - e.y);
      if (dist < near.dist - 1e-9) near = { i, s, n: -(x - e.x) * Math.sin(e.h) + (y - e.y) * Math.cos(e.h), dist };
    }
  });
  return near;
}

/** Where a ground point is on the course. `hint`: the segment found last time. */
export function locate(m: SurfaceMap, x: number, y: number, hint = 0): CourseWhere {
  if (!m.pieces.length) return { segment: 0, s: x, total: x, lateral: y, heading: 0, grade: 0, bank: 0, curvature: 0 };
  const { i, s, n, ext } = pick(m, x, y, hint);
  const p = m.pieces[i]!;
  // Past the course's ends the centerline goes straight on.
  const heading = ext ? planInto(p, s < 0 ? 0 : p.d, PL).h : planInto(p, Math.min(Math.max(s, 0), p.d), PL).h;
  return { segment: i, s, total: p.total0 + s, lateral: n, heading, grade: gradeOf(p, s), bank: bankAt(m, i, s), curvature: ext ? 0 : p.c };
}

/** The bank eased across a join from a to bNext (segments dA, dB long) at u past it (− before it); null outside the ease. */
function bankEase(a: number, bNext: number, dA: number, dB: number, u: number): number | null {
  // u: distance past the join (− before it); half-length: by the runoff (at least 2 m), at most half of either segment.
  const full = Math.max(BANK_EASE, Math.abs(Math.tan(bNext) - Math.tan(a)) / BANK_RUNOFF);
  const half = Math.min(full / 2, dA / 2, dB / 2);
  if (!(half > 0) || Math.abs(u) >= half) return null;
  return a + ((bNext - a) * (u + half)) / (2 * half);
}

/** The bank at distance s along segment i, eased across the joins. */
function bankAt(m: SurfaceMap, i: number, s: number): number {
  const ps = m.pieces;
  const p = ps[i]!;
  const b = p.sg.bank ?? 0;
  const d = Math.max(0, p.sg.distance);
  if (i > 0) {
    const q = ps[i - 1]!;
    const e = bankEase(q.sg.bank ?? 0, b, Math.max(0, q.sg.distance), d, s);
    if (e !== null) return e;
  }
  if (i < ps.length - 1) {
    const q = ps[i + 1]!;
    const e = bankEase(b, q.sg.bank ?? 0, d, Math.max(0, q.sg.distance), s - d);
    if (e !== null) return e;
  }
  return b;
}

/** The road's height (m) at a ground point, and where it is; `bumps`: the rough surface's and bumps' / potholes' share of it (m). */
export function roadZ(m: SurfaceMap, x: number, y: number, hint = 0): { z: number; where: CourseWhere; bumps: number } {
  const w = locate(m, x, y, hint);
  const p = m.pieces[w.segment];
  if (!p) return { z: 0, where: w, bumps: 0 };
  // Centerline height: the segment's rise (straight on at its grade before the start / past the end).
  const zc = w.s < 0 ? p.z0 + w.s * Math.sin(startGrade(p.sg)) : p.z0 + heightAlong(p.sg, w.s);
  // Across: the bank tilts it (+ = left lower); the rough surface and bumps / potholes by the distance across it.
  const across = w.lateral / Math.max(Math.cos(w.bank), 0.05);
  const onRoad = w.s >= 0 && w.s <= p.sg.distance;
  const bumps = onRoad && p.sg.road ? roadHeight(p.sg.road, w.s, across) / 1000 : 0;
  return { z: zc - w.lateral * Math.tan(w.bank) + bumps, where: w, bumps };
}

/** A road distance s along segment i moved onto the segment it falls in (before the start / past the end: the first / last). */
function onSegment(m: SurfaceMap, i: number, s: number): { i: number; s: number } {
  const ps = m.pieces;
  while (s < 0 && i > 0) { i--; s += ps[i]!.d; }
  while (s > ps[i]!.d && i < ps.length - 1) { s -= ps[i]!.d; i++; }
  return { i, s };
}

/** The road's height without its rough surface and bumps (m), at road distance s along segment i (any: it moves on across the joins) and `lateral` off the centerline. */
function baseZ(m: SurfaceMap, i0: number, s0: number, lateral: number): number {
  const { i, s } = onSegment(m, i0, s0);
  const p = m.pieces[i]!;
  const zc = s < 0 ? p.z0 + s * Math.sin(startGrade(p.sg)) : p.z0 + heightAlong(p.sg, s);
  return zc - lateral * Math.tan(bankAt(m, i, s));
}

/**
 * The rough surface's and bumps' / potholes' height (m, vertical) at a ground point offset from a located one by `along`
 * (m, over the ground along the centerline's heading there) and `across` (m, + = left) — for points under a tire, without a
 * new lookup: the distance along the road from the offset over the ground (1 / (cos γ (1 − κ_h n)) of road a metre, as in
 * surfaceAt), across it by the bank; it moves on across the joins.
 */
export function bumpsNear(m: SurfaceMap, w: CourseWhere, along: number, across: number): number {
  if (!m.pieces.length) return 0;
  const cg = Math.max(Math.cos(w.grade), 0.05);
  const ds = along / (cg * Math.max(1 - (w.curvature / cg) * w.lateral, 0.05));
  const { i, s } = onSegment(m, w.segment, w.s + ds);
  const sg = m.pieces[i]!.sg;
  if (!sg.road || !(s >= 0 && s <= sg.distance)) return 0;
  return roadHeight(sg.road, s, (w.lateral + across) / Math.max(Math.cos(w.bank), 0.05)) / 1000;
}

/**
 * Round 11, M3c2: is there rough surface or a bump / pothole within `reach` (m along the road) of a located point — the
 * tire follows the real road there — the most it can rise above the road without them (m; rough surface's largest
 * height plus every bump's there) and its shortest shape (m: the rough surface's feature size, the shortest bump's or
 * pothole's length). Null on smooth road.
 */
function roughWithin(m: SurfaceMap, w: CourseWhere, reach: number): { up: number; fine: number } | null {
  const ps = m.pieces;
  if (!ps.length) return null;
  const at = ps[w.segment]!.total0 + w.s;
  let up = -1, fine = Infinity;
  // (M3g: from the last piece starting before the reach: every piece before it ends before the reach too.)
  let j = w.segment;
  while (j > 0 && ps[j]!.total0 >= at - reach) j--;
  for (let i = j; i < ps.length; i++) {
    const p = ps[i]!;
    if (p.total0 > at + reach) break;
    const lo = at - reach - p.total0, hi = at + reach - p.total0;
    const r = p.sg.road;
    if (!r || hi < 0 || lo > p.sg.distance) continue;
    if (r.rough && r.rough.maxHeight > 0 && r.rough.scale > 0) { up = Math.max(up, 0) + r.rough.maxHeight; fine = Math.min(fine, r.rough.scale); }
    for (const f of r.features ?? []) {
      if (f.length > 0 && f.at <= hi && f.at + f.length >= lo) { up = Math.max(up, 0) + (f.kind === 'bump' ? f.height : 0); fine = Math.min(fine, f.length); }
    }
  }
  return up < 0 ? null : { up: up / 1000, fine };
}

/** The unit normal of a road sloping dz/ds along (per road distance) and dz/dn across (per metre over the ground) at a located point. */
function normalOf(w: CourseWhere, dzds: number, dzdn: number): { x: number; y: number; z: number } {
  // Over the ground: a metre along the heading is 1 / (cos γ (1 − κ_h n)) of road (κ_h = κ / cos γ, the turn's plan curvature).
  const cg = Math.max(Math.cos(w.grade), 0.05);
  const gAlong = dzds / (cg * Math.max(1 - (w.curvature / cg) * w.lateral, 0.05));
  const ch = Math.cos(w.heading), sh = Math.sin(w.heading);
  const gx = gAlong * ch - dzdn * sh, gy = gAlong * sh + dzdn * ch;
  const k = 1 / Math.sqrt(1 + gx * gx + gy * gy);
  return { x: -gx * k, y: -gy * k, z: k };
}

/** A tire's footprint for surfaceAt: half its length (m) and how far from its center the road can reach it (m). */
export interface Footprint { half: number; reach: number }

/**
 * The road's height and surface normal at a ground point. `hint`: the segment found last time. The slope comes from
 * the road itself — its grade along, the bank (and its easing) across, a distance along stretched by 1 / (1 − κ n)
 * off the centerline of a turn — and the rough surface's and bumps' own slope over ±5 mm: one lookup.
 *
 * Round 11, M3c2, for a tire (`foot`): `base`, the road without its rough surface and bumps as the footprint sees it —
 * the tangent plane, but within half a footprint of a join where the grade changes (a kink) the plane through the road's
 * heights half a footprint either side and under its center (a tire's patch rests on both sides of a kink); and `rough`,
 * whether rough surface or bumps / potholes are within reach (the tire then follows the real road).
 */
/** A kink: the grade at join j is not the next segment's (a grade change from one to the next). */
function kinkAt(m: SurfaceMap, j: number): boolean {
  const N = m.pieces.length;
  return j > 0 && j < N && Math.abs(gradeOf(m.pieces[j - 1]!, m.pieces[j - 1]!.d) - gradeOf(m.pieces[j]!, 0)) > 1e-9;
}

/** Join j falls: the grade after it lower than before (a crest, a ledge's lip). */
function crestAt(m: SurfaceMap, j: number): boolean {
  const ps = m.pieces;
  return j > 0 && j < ps.length && gradeOf(ps[j]!, 0) < gradeOf(ps[j - 1]!, ps[j - 1]!.d) - 1e-9;
}

/** A tire's lookup, written into one record kept by the caller (surfaceInto). */
export class SurfaceSlot {
  /** As surfaceAt's `base`: height and normal. */
  z = 0.5; nx = 0.5; ny = 0.5; nz = 0.5;
  where: CourseWhere = { segment: 0, s: 0.5, total: 0.5, lateral: 0.5, heading: 0.5, grade: 0.5, bank: 0.5, curvature: 0.5 };
  rough: { up: number; fine: number } | null = null;
  kink = false;
  /** A join where the grade falls is at one of this segment's ends (crestNear is worth asking). */
  crest = false;
}

/**
 * Round 34, L2: as surfaceAt for a tire (its `base`, `where`, `rough` and `kink`), into `out`: the driving model asks it
 * twenty times a step. Along the middle of a smooth segment at one grade and bank, it is worked out here from
 * what the map keeps of the segment, the same sums as the general way (so the same numbers to the last digit;
 * tests/surfaceFast.test.ts); anywhere else, the general way.
 */
export function surfaceInto(m: SurfaceMap, x: number, y: number, hint: number, foot: Footprint, out: SurfaceSlot): void {
  const f = m.fast[hint], a = foot.half;
  if (f !== undefined && f.even) {
    const p = m.pieces[hint]!, c = p.c, d = p.d, h0 = p.h0;
    let s: number, n = 0, sh = f.sH, ch = f.cH, ok = false;
    if (c === 0) {
      s = ((x - p.x0) * f.cH + (y - p.y0) * f.sH) / Math.max(f.cG, 0.05);
      for (let k = 0; k < 8; k++) {
        const dx = x - (p.x0 + (s * f.cHm + s * f.cHp) / 2), dy = y - (p.y0 + (s * f.sHp + s * f.sHm) / 2);
        const e = dx * ch + dy * sh;
        n = -dx * sh + dy * ch;
        if (Math.abs(e) < 1e-10) { ok = true; break; }
        const den = f.cG - c * n;
        if (!(Math.abs(den) > 1e-6)) break;
        s += e / den;
      }
    } else {
      const px = x - f.cx, py = y - f.cy;
      s = d / 2 + wrap((c > 0 ? Math.atan2(px, -py) : Math.atan2(-px, py)) - f.mid) / c;
      const level = f.grade === 0;
      for (let k = 0; k < 8; k++) {
        const cs = c * s;
        if (Math.abs(cs) < 1e-9) break;
        // (∫ of the heading's cos and sin at the grade: iCos / iSin at heading ± grade, as partInto.)
        const h = h0 + cs;
        sh = Math.sin(h); ch = Math.cos(h);
        const sp = level ? sh : Math.sin(f.grade + h0 + cs), cp = level ? ch : Math.cos(h0 + f.grade + cs);
        const sm = level ? sh : Math.sin(h0 - f.grade + cs), cm = level ? ch : Math.cos(h0 - f.grade + cs);
        const dx = x - (p.x0 + ((sm - f.sHm) / c + (sp - f.sHp) / c) / 2), dy = y - (p.y0 + ((f.cHp - cp) / c + (f.cHm - cm) / c) / 2);
        const e = dx * ch + dy * sh;
        n = -dx * sh + dy * ch;
        if (Math.abs(e) < 1e-10) { ok = true; break; }
        const den = f.cG - c * n;
        if (!(Math.abs(den) > 1e-6)) break;
        s += e / den;
      }
    }
    // (Inside the segment, not over a join where the grade changes; else the general way.)
    // (On a straight a hair inside: at the course's ends the road past them starts there.)
    const hair = c === 0 ? 1e-6 : 0;
    if (ok && s >= hair && s <= d - hair && (c === 0 || Math.sign(c) * n < f.rIn) && !(s - a < 0 && f.kink0) && !(s + a > d && f.kink1)) {
      const w = out.where, cg = Math.max(f.cG, 0.05);
      w.segment = hint; w.s = s; w.total = p.total0 + s; w.lateral = n; w.heading = h0 + c * s; w.grade = f.grade; w.bank = f.bank; w.curvature = c;
      const zc = p.z0 + s * f.sG, dzdn = -f.tB;
      const gAlong = f.sG / (cg * Math.max(1 - (c / cg) * n, 0.05));
      const gx = gAlong * ch - dzdn * sh, gy = gAlong * sh + dzdn * ch;
      const k = 1 / Math.sqrt(1 + gx * gx + gy * gy);
      out.z = zc - n * f.tB; out.nx = -gx * k; out.ny = -gy * k; out.nz = k;
      out.rough = m.anyRoad ? roughWithin(m, w, foot.reach) : null; out.kink = false; out.crest = f.crest;
      return;
    }
  }
  const g = surfaceAt(m, x, y, hint, foot), b = g.base;
  out.z = b.z; out.nx = b.normal.x; out.ny = b.normal.y; out.nz = b.normal.z;
  const w = out.where, v = g.where;
  w.segment = v.segment; w.s = v.s; w.total = v.total; w.lateral = v.lateral; w.heading = v.heading; w.grade = v.grade; w.bank = v.bank; w.curvature = v.curvature;
  out.rough = g.rough; out.kink = !!g.kink; out.crest = m.fast[v.segment]?.crest ?? false;
}

export function surfaceAt(m: SurfaceMap, x: number, y: number, hint = 0, foot?: Footprint): SurfacePoint {
  const c = roadZ(m, x, y, hint);
  const w = c.where, p = m.pieces[w.segment];
  if (!p) return { z: c.z, normal: { x: 0, y: 0, z: 1 }, where: w, base: { z: c.z, normal: { x: 0, y: 0, z: 1 } }, rough: null };
  const e = 0.005;
  const cb = Math.max(Math.cos(w.bank), 0.05);
  // Height by road distance along (s) and horizontal distance across (n).
  const db = (bankAt(m, w.segment, w.s + e) - bankAt(m, w.segment, w.s - e)) / (2 * e);
  const dzds0 = Math.sin(w.grade) - (w.lateral * db) / (cb * cb);
  const dzdn0 = -Math.tan(w.bank);
  let dzds = dzds0, dzdn = dzdn0;
  const road = p.sg.road;
  if (road && w.s >= 0 && w.s <= p.sg.distance && (road.rough || road.features?.length)) {
    const across = w.lateral / cb;
    dzds += (roadHeight(road, w.s + e, across) - roadHeight(road, w.s - e, across)) / (2 * e) / 1000;
    dzdn += (roadHeight(road, w.s, across + e) - roadHeight(road, w.s, across - e)) / (2 * e) / 1000 / cb;
  }
  const normal = normalOf(w, dzds, dzdn);
  let base = { z: c.z - c.bumps, normal: c.bumps === 0 && dzds === dzds0 && dzdn === dzdn0 ? normal : normalOf(w, dzds0, dzdn0) };
  let rough: { up: number; fine: number } | null = null;
  let spans = false;
  if (foot) {
    const a = foot.half;
    if (a > 0 && ((w.s - a < 0 && kinkAt(m, w.segment)) || (w.s + a > p.d && kinkAt(m, w.segment + 1)))) {
      const zm = baseZ(m, w.segment, w.s - a, w.lateral), zp = baseZ(m, w.segment, w.s + a, w.lateral);
      base = { z: (zm + (c.z - c.bumps) + zp) / 3, normal: normalOf(w, (zp - zm) / (2 * a), dzdn0) };
      spans = true;
    }
    rough = roughWithin(m, w, foot.reach);
  }
  return { z: c.z, normal, where: w, base, rough, ...(spans ? { kink: true } : {}) };
}

/** The centerline's ground point and height at a distance from the course start (for placing a car on it). */
export function centerAt(m: SurfaceMap, total: number): { x: number; y: number; z: number; heading: number; segment: number; s: number } {
  const ps = m.pieces;
  if (!ps.length) return { x: total, y: 0, z: 0, heading: 0, segment: 0, s: total };
  let i = 0;
  while (i < ps.length - 1 && total >= ps[i + 1]!.total0) i++;
  const p = ps[i]!;
  const s = total - p.total0;
  const z = s < 0 ? p.z0 + s * Math.sin(startGrade(p.sg)) : p.z0 + heightAlong(p.sg, s);
  // Before the start / past the end: straight on along the tangent at the end's grade.
  const ext = s < 0 ? 0 : s > p.d && i === ps.length - 1 ? p.d : null;
  if (ext !== null) {
    const e = plan(p, ext);
    const r = (s - ext) * Math.cos(gradeOf(p, s));
    return { x: e.x + r * Math.cos(e.h), y: e.y + r * Math.sin(e.h), z, heading: e.h, segment: i, s };
  }
  const e = plan(p, s);
  return { x: e.x, y: e.y, z, heading: e.h, segment: i, s };
}

/** The centerline's ground point and heading at distance s along segment i (0 ≤ s ≤ its distance). */
export function centerOn(m: SurfaceMap, i: number, s: number): { x: number; y: number; heading: number } {
  const p = m.pieces[i];
  if (!p) return { x: s, y: 0, heading: 0 };
  const e = plan(p, Math.min(Math.max(s, 0), p.d));
  return { x: e.x, y: e.y, heading: e.h };
}

/** A join of the road where it falls away past it (a crest, a ledge's lip), across the road at a point's offset from the centerline. */
export interface CrestJoin {
  /** The join's line: a point on it (world, m) and its direction (unit, to the left). */
  at: [number, number, number];
  dir: [number, number, number];
  /** The road's forward there (level, unit). */
  fwd: [number, number, number];
  /** The side of it the located point is on (+1: past it) and the segment on the other side. */
  side: 1 | -1;
  other: number;
}

/**
 * Round 11 (the user's drop test): a located point's join within `reach` (m along the road) where the grade falls (the
 * grade after it lower than before: a crest, a ledge's lip) — not within `skip` of it, where surfaceAt's plane for a
 * footprint already spans the join. A tire's contact on one side's plane can fall across such a join onto that plane's
 * extension, which there is above the road: in the air (just past a 45° lip the drop's face extended back over the edge
 * pressed on the front tires with ~5 kN).
 */
export function crestNear(m: SurfaceMap, w: CourseWhere, reach: number, skip: number): CrestJoin | null {
  const ps = m.pieces, p = ps[w.segment];
  if (!p || w.s < 0 || w.s > p.d) return null;
  const crest = (j: number) => crestAt(m, j);
  let j = -1, side: 1 | -1 = 1;
  if (w.s >= skip && w.s < reach && crest(w.segment)) j = w.segment;
  else if (p.d - w.s >= skip && p.d - w.s < reach && crest(w.segment + 1)) { j = w.segment + 1; side = -1; }
  if (j < 0) return null;
  const c = centerOn(m, j, 0), L = w.lateral;
  const sh = Math.sin(c.heading), ch = Math.cos(c.heading), tb = Math.tan(bankAt(m, j, 0));
  const k = 1 / Math.sqrt(1 + tb * tb);
  return { at: [c.x - L * sh, c.y + L * ch, baseZ(m, j, 0, L)], dir: [-sh * k, ch * k, -tb * k], fwd: [ch, sh, 0], side, other: side === 1 ? j - 1 : j };
}
