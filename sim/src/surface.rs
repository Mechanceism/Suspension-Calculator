//! The course as a surface: where a point is along it, how high and how sloped the road is there.
use crate::jsm::*;
use crate::road::road_height;
use crate::segments::*;

#[derive(Clone, Debug)]
pub struct Piece { pub sg: SegmentSpec, pub x0: f64, pub y0: f64, pub z0: f64, pub h0: f64, pub total0: f64, pub c: f64, pub d: f64, pub parts: GradeParts }
/// What an even piece (one slope, one bank, no bumps) needs, worked out once.
#[derive(Clone, Debug)]
struct FastPiece {
    even: bool, s_g: f64, c_g: f64, s_h: f64, c_h: f64, s_hp: f64, c_hp: f64, s_hm: f64, c_hm: f64, bank: f64, t_b: f64,
    cx: f64, cy: f64, mid: f64, r_in: f64, grade: f64, kink0: bool, kink1: bool, crest: bool,
}
#[derive(Clone, Debug)]
pub struct SurfaceMap { pub pieces: Vec<Piece>, pub length: f64, fast: Vec<FastPiece>, any_road: bool }
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
pub struct CourseWhere { pub segment: usize, pub s: f64, pub total: f64, pub lateral: f64, pub heading: f64, pub grade: f64, pub bank: f64, pub curvature: f64 }
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize)]
pub struct Rough { pub up: f64, pub fine: f64 }
#[derive(Clone, Copy, Debug)]
pub struct SurfacePoint { pub z: f64, pub normal: [f64; 3], pub at: CourseWhere, pub base_z: f64, pub base_normal: [f64; 3], pub rough: Option<Rough>, pub kink: bool }
#[derive(Clone, Copy, Debug, serde::Deserialize)]
pub struct Footprint { pub half: f64, pub reach: f64 }
#[derive(Clone, Copy, Debug, Default)]
pub struct SurfaceSlot { pub z: f64, pub nx: f64, pub ny: f64, pub nz: f64, pub at: CourseWhere, pub rough: Option<Rough>, pub kink: bool, pub crest: bool }

const BANK_EASE: f64 = 4.0;
const BANK_RUNOFF: f64 = 0.01;

pub fn surface_map(segs: &[SegmentSpec]) -> SurfaceMap {
    let mut pieces: Vec<Piece> = Vec::with_capacity(segs.len());
    let (mut x, mut y, mut z, mut h, mut total) = (0.0, 0.0, 0.0, 0.0, 0.0);
    for sg in segs {
        let d = max(0.0, sg.distance);
        let p = Piece { sg: sg.clone(), x0: x, y0: y, z0: z, h0: h, total0: total, c: sg.curvature(), d, parts: grade_parts(sg) };
        let e = plan(&p, d);
        x = e.x; y = e.y; h = e.h;
        z += height_along(sg, d);
        total += d;
        pieces.push(p);
    }
    let any_road = pieces.iter().any(|p| p.sg.road.is_some());
    let mut m = SurfaceMap { pieces, length: total, fast: vec![], any_road };
    m.fast = (0..m.pieces.len()).map(|i| fast_piece(&m, i)).collect();
    m
}
fn fast_piece(m: &SurfaceMap, i: usize) -> FastPiece {
    let ps = &m.pieces; let p = &ps[i]; let sg = &p.sg; let (g, h, bank) = (sg.grade, p.h0, sg.bank);
    let one_grade = p.parts.len() == 1 && p.parts[0].g0 == g && sg.grade_end.map_or(true, |e| e == g);
    let same_bank = (i == 0 || ps[i - 1].sg.bank == bank) && (i + 1 >= ps.len() || ps[i + 1].sg.bank == bank);
    let straight = p.c.abs() < 1e-12; let inner = i > 0 && i < ps.len() - 1; let cg = max(cos(g), 0.05);
    FastPiece {
        even: one_grade && same_bank && sg.road.is_none() && p.d > 0.0 && (p.c == 0.0 || (!straight && inner)),
        s_g: sin(g), c_g: cos(g), s_h: sin(h), c_h: cos(h), s_hp: sin(g + h), c_hp: cos(g + h), s_hm: sin(h - g), c_hm: cos(h - g),
        bank, t_b: tan(bank),
        cx: if straight { 0.0 } else { p.x0 - (cg * sin(h)) / p.c }, cy: if straight { 0.0 } else { p.y0 + (cg * cos(h)) / p.c },
        mid: h + (p.c * p.d) / 2.0, r_in: if straight { INF } else { cos(g) / p.c.abs() },
        grade: g, kink0: kink_at(m, i), kink1: kink_at(m, i + 1), crest: crest_at(m, i) || crest_at(m, i + 1),
    }
}
fn i_cos(a: f64, b: f64, s: f64) -> f64 { if (b * s).abs() < 1e-9 { s * cos(a) - (b * s * s * sin(a)) / 2.0 } else { (sin(a + b * s) - sin(a)) / b } }
fn i_sin(a: f64, b: f64, s: f64) -> f64 { if (b * s).abs() < 1e-9 { s * sin(a) + (b * s * s * cos(a)) / 2.0 } else { (cos(a) - cos(a + b * s)) / b } }
#[derive(Clone, Copy)]
struct Plan { x: f64, y: f64, h: f64 }
fn part(p: &Piece, x: f64, y: f64, h: f64, ga: f64, gk: f64, l: f64) -> Plan {
    Plan {
        x: x + (i_cos(ga - h, gk - p.c, l) + i_cos(ga + h, gk + p.c, l)) / 2.0,
        y: y + (i_sin(h + ga, p.c + gk, l) + i_sin(h - ga, p.c - gk, l)) / 2.0,
        h: h + p.c * l,
    }
}
fn plan(p: &Piece, s: f64) -> Plan {
    let parts = &p.parts;
    if parts.len() > 1 {
        if s < 0.0 { return part(p, p.x0, p.y0, p.h0, parts[0].g0, 0.0, s); }
        let mut o = Plan { x: p.x0, y: p.y0, h: p.h0 };
        let mut done = 0.0;
        for q in parts.iter() {
            let l = min(q.len, s - done);
            o = part(p, o.x, o.y, o.h, q.g0, q.k, l);
            done += l;
            if s - done <= 0.0 { return o; }
        }
        return part(p, o.x, o.y, o.h, end_grade(&p.sg), 0.0, s - done);
    }
    let g0 = p.sg.grade; let k = match p.sg.grade_end { Some(e) if p.d > 0.0 => (e - g0) / p.d, _ => 0.0 };
    if s <= p.d || k == 0.0 { return part(p, p.x0, p.y0, p.h0, g0, if s < 0.0 { 0.0 } else { k }, s); }
    let o = part(p, p.x0, p.y0, p.h0, g0, k, p.d);
    part(p, o.x, o.y, o.h, g0 + k * p.d, 0.0, s - p.d)
}
fn wrap(a: f64) -> f64 { a - 2.0 * PI * round(a / (2.0 * PI)) }
fn grade_of(p: &Piece, s: f64) -> f64 { grade_along(&p.sg, min(max(s, 0.0), p.d)) }
fn project(p: &Piece, x: f64, y: f64) -> (f64, f64) {
    let mut s;
    if p.c.abs() < 1e-12 { s = ((x - p.x0) * cos(p.h0) + (y - p.y0) * sin(p.h0)) / max(cos(p.sg.grade), 0.05); }
    else {
        let cg = max(cos(grade_of(p, p.d / 2.0)), 0.05);
        let (cx, cy) = (p.x0 - (cg * sin(p.h0)) / p.c, p.y0 + (cg * cos(p.h0)) / p.c);
        let (px, py) = (x - cx, y - cy);
        let h = if p.c > 0.0 { atan2(px, -py) } else { atan2(-px, py) };
        let mid = p.h0 + (p.c * p.d) / 2.0;
        s = p.d / 2.0 + wrap(h - mid) / p.c;
    }
    let mut n = 0.0;
    for _ in 0..8 {
        let q = plan(p, s);
        let (dx, dy) = (x - q.x, y - q.y);
        let (ch, sh) = (cos(q.h), sin(q.h));
        let a = dx * ch + dy * sh;
        n = -dx * sh + dy * ch;
        if a.abs() < 1e-10 { break; }
        let den = cos(grade_of(p, s)) - p.c * n;
        if !(den.abs() > 1e-6) { break; }
        s += a / den;
    }
    (s, n)
}
#[derive(Clone, Copy)]
struct Hit { i: usize, s: f64, n: f64, ext: bool }
const PICK_TOL: f64 = 1e-7;
fn inside_hit(ps: &[Piece], i: usize, x: f64, y: f64) -> Option<Hit> {
    let p = &ps[i];
    let (s, n) = project(p, x, y);
    let inner = p.c.abs() < 1e-12 || sign(p.c) * n < cos(grade_of(p, s)) / p.c.abs();
    if s >= -PICK_TOL && s <= p.d + PICK_TOL && inner { Some(Hit { i, s, n, ext: false }) } else { None }
}
fn tangent_hit(ps: &[Piece], i: usize, at_end: bool, x: f64, y: f64) -> Option<Hit> {
    let p = &ps[i];
    let e = plan(p, if at_end { p.d } else { 0.0 });
    let (dx, dy) = (x - e.x, y - e.y);
    let a = dx * cos(e.h) + dy * sin(e.h);
    if if at_end { !(a > PICK_TOL) } else { !(a < -PICK_TOL) } { return None; }
    let cg = max(cos(if at_end { end_grade(&p.sg) } else { start_grade(&p.sg) }), 0.05);
    Some(Hit { i, s: if at_end { p.d + a / cg } else { a / cg }, n: -dx * sin(e.h) + dy * cos(e.h), ext: true })
}
fn nearer(c: Option<Hit>, best: Option<Hit>) -> Option<Hit> {
    match (c, best) { (Some(a), Some(b)) => if a.n.abs() < b.n.abs() - 1e-9 { c } else { best }, (Some(_), None) => c, _ => best }
}
fn consider(ps: &[Piece], i: usize, x: f64, y: f64, mut best: Option<Hit>) -> Option<Hit> {
    let n = ps.len();
    best = nearer(inside_hit(ps, i, x, y), best);
    if i == 0 { best = nearer(tangent_hit(ps, 0, false, x, y), best); }
    if i == n - 1 { best = nearer(tangent_hit(ps, n - 1, true, x, y), best); }
    best
}
fn pick(m: &SurfaceMap, x: f64, y: f64, hint: usize) -> Hit {
    let ps = &m.pieces; let n = ps.len();
    let h0 = hint.min(n - 1);
    let mut best = None;
    for r in 0..=2 {
        if best.is_some() { break; }
        if r == 0 { best = consider(ps, h0, x, y, best); }
        else { if h0 >= r { best = consider(ps, h0 - r, x, y, best); } if h0 + r < n { best = consider(ps, h0 + r, x, y, best); } }
    }
    if let Some(b) = best { return b; }
    for i in 0..n { best = consider(ps, i, x, y, best); }
    if let Some(b) = best { return b; }
    let mut near = Hit { i: 0, s: 0.0, n: 0.0, ext: false };
    let mut nd = INF;
    for (i, p) in ps.iter().enumerate() { for s in [0.0, p.d] {
        let e = plan(p, s);
        let dist = hypot2(x - e.x, y - e.y);
        if dist < nd - 1e-9 { near = Hit { i, s, n: -(x - e.x) * sin(e.h) + (y - e.y) * cos(e.h), ext: false }; nd = dist; }
    } }
    near
}
/// Where a point is: the segment, how far along it, how far off its middle.
pub fn locate(m: &SurfaceMap, x: f64, y: f64, hint: usize) -> CourseWhere {
    if m.pieces.is_empty() { return CourseWhere { s: x, total: x, lateral: y, ..Default::default() }; }
    let Hit { i, s, n, ext } = pick(m, x, y, hint);
    let p = &m.pieces[i];
    let heading = if ext { plan(p, if s < 0.0 { 0.0 } else { p.d }).h } else { plan(p, min(max(s, 0.0), p.d)).h };
    CourseWhere { segment: i, s, total: p.total0 + s, lateral: n, heading, grade: grade_of(p, s), bank: bank_at(m, i, s), curvature: if ext { 0.0 } else { p.c } }
}
fn bank_ease(a: f64, b_next: f64, d_a: f64, d_b: f64, u: f64) -> Option<f64> {
    let full = max(BANK_EASE, (tan(b_next) - tan(a)).abs() / BANK_RUNOFF);
    let half = min3(full / 2.0, d_a / 2.0, d_b / 2.0);
    if !(half > 0.0) || u.abs() >= half { return None; }
    Some(a + ((b_next - a) * (u + half)) / (2.0 * half))
}
fn bank_at(m: &SurfaceMap, i: usize, s: f64) -> f64 {
    let ps = &m.pieces; let p = &ps[i];
    let b = p.sg.bank;
    if i > 0 { let q = &ps[i - 1]; if let Some(e) = bank_ease(q.sg.bank, b, q.d, p.d, s) { return e; } }
    if i < ps.len() - 1 { let q = &ps[i + 1]; if let Some(e) = bank_ease(b, q.sg.bank, p.d, q.d, s - p.d) { return e; } }
    b
}
/// The road's height at a point (m), and how much of it are the bumps.
pub fn road_z(m: &SurfaceMap, x: f64, y: f64, hint: usize) -> (f64, CourseWhere, f64) {
    let w = locate(m, x, y, hint);
    let Some(p) = m.pieces.get(w.segment) else { return (0.0, w, 0.0) };
    let zc = if w.s < 0.0 { p.z0 + w.s * sin(start_grade(&p.sg)) } else { p.z0 + height_along(&p.sg, w.s) };
    let across = w.lateral / max(cos(w.bank), 0.05);
    let on_road = w.s >= 0.0 && w.s <= p.sg.distance;
    let bumps = match &p.sg.road { Some(r) if on_road => road_height(r, w.s, across) / 1000.0, _ => 0.0 };
    (zc - w.lateral * tan(w.bank) + bumps, w, bumps)
}
fn on_segment(m: &SurfaceMap, mut i: usize, mut s: f64) -> (usize, f64) {
    let ps = &m.pieces;
    while s < 0.0 && i > 0 { i -= 1; s += ps[i].d; }
    while s > ps[i].d && i < ps.len() - 1 { s -= ps[i].d; i += 1; }
    (i, s)
}
fn base_z(m: &SurfaceMap, i0: usize, s0: f64, lateral: f64) -> f64 {
    let (i, s) = on_segment(m, i0, s0);
    let p = &m.pieces[i];
    let zc = if s < 0.0 { p.z0 + s * sin(start_grade(&p.sg)) } else { p.z0 + height_along(&p.sg, s) };
    zc - lateral * tan(bank_at(m, i, s))
}
/// The bumps' height (m) a little along and across from a place.
pub fn bumps_near(m: &SurfaceMap, w: &CourseWhere, along: f64, across: f64) -> f64 { Bumps::new(m, w).at(along, across) }
/// The bumps around a place, for many points of one tire.
pub struct Bumps<'a> { m: &'a SurfaceMap, w: &'a CourseWhere, along: f64, cos_bank: f64 }
impl<'a> Bumps<'a> {
    pub fn new(m: &'a SurfaceMap, w: &'a CourseWhere) -> Self {
        let cg = max(cos(w.grade), 0.05);
        Bumps { m, w, along: cg * max(1.0 - (w.curvature / cg) * w.lateral, 0.05), cos_bank: max(cos(w.bank), 0.05) }
    }
    /// The bumps' height (m) this far along and across (m) from the place.
    #[inline]
    pub fn at(&self, along: f64, across: f64) -> f64 {
        if self.m.pieces.is_empty() { return 0.0; }
        let (i, s) = on_segment(self.m, self.w.segment, self.w.s + along / self.along);
        let sg = &self.m.pieces[i].sg;
        match &sg.road { Some(r) if s >= 0.0 && s <= sg.distance => road_height(r, s, (self.w.lateral + across) / self.cos_bank) / 1000.0, _ => 0.0 }
    }
}
fn rough_within(m: &SurfaceMap, w: &CourseWhere, reach: f64) -> Option<Rough> {
    let ps = &m.pieces;
    if ps.is_empty() { return None; }
    let at = ps[w.segment].total0 + w.s;
    let (mut up, mut fine) = (-1.0, INF);
    let mut j = w.segment;
    while j > 0 && ps[j].total0 >= at - reach { j -= 1; }
    for p in &ps[j..] {
        if p.total0 > at + reach { break; }
        let (lo, hi) = (at - reach - p.total0, at + reach - p.total0);
        let Some(r) = &p.sg.road else { continue };
        if hi < 0.0 || lo > p.sg.distance { continue; }
        if let Some(g) = &r.rough { if g.max_height > 0.0 && g.scale > 0.0 { up = max(up, 0.0) + g.max_height; fine = min(fine, g.scale); } }
        for f in &r.features {
            if f.length > 0.0 && f.at <= hi && f.at + f.length >= lo { up = max(up, 0.0) + if f.kind == crate::road::FeatureKind::Bump { f.height } else { 0.0 }; fine = min(fine, f.length); }
        }
    }
    if up < 0.0 { None } else { Some(Rough { up: up / 1000.0, fine }) }
}
fn normal_of(w: &CourseWhere, dzds: f64, dzdn: f64) -> [f64; 3] {
    let cg = max(cos(w.grade), 0.05);
    let g_along = dzds / (cg * max(1.0 - (w.curvature / cg) * w.lateral, 0.05));
    let (ch, sh) = (cos(w.heading), sin(w.heading));
    let (gx, gy) = (g_along * ch - dzdn * sh, g_along * sh + dzdn * ch);
    let k = 1.0 / sqrt(1.0 + gx * gx + gy * gy);
    [-gx * k, -gy * k, k]
}
fn kink_at(m: &SurfaceMap, j: usize) -> bool {
    let ps = &m.pieces;
    j > 0 && j < ps.len() && (grade_of(&ps[j - 1], ps[j - 1].d) - grade_of(&ps[j], 0.0)).abs() > 1e-9
}
fn crest_at(m: &SurfaceMap, j: usize) -> bool {
    let ps = &m.pieces;
    j > 0 && j < ps.len() && grade_of(&ps[j], 0.0) < grade_of(&ps[j - 1], ps[j - 1].d) - 1e-9
}
/// The road under a wheel (without its bumps), with a short way for even pieces.
pub fn surface_into(m: &SurfaceMap, x: f64, y: f64, hint: usize, foot: Footprint, out: &mut SurfaceSlot) {
    let a = foot.half;
    if let Some(f) = m.fast.get(hint) { if f.even {
        let p = &m.pieces[hint]; let (c, d, h0) = (p.c, p.d, p.h0);
        let (mut s, mut n, mut sh, mut ch, mut ok) = (0.0, 0.0, f.s_h, f.c_h, false);
        let _ = s;
        if c == 0.0 {
            s = ((x - p.x0) * f.c_h + (y - p.y0) * f.s_h) / max(f.c_g, 0.05);
            for _ in 0..8 {
                let dx = x - (p.x0 + (s * f.c_hm + s * f.c_hp) / 2.0); let dy = y - (p.y0 + (s * f.s_hp + s * f.s_hm) / 2.0);
                let e = dx * ch + dy * sh;
                n = -dx * sh + dy * ch;
                if e.abs() < 1e-10 { ok = true; break; }
                let den = f.c_g - c * n;
                if !(den.abs() > 1e-6) { break; }
                s += e / den;
            }
        } else {
            let (px, py) = (x - f.cx, y - f.cy);
            s = d / 2.0 + wrap((if c > 0.0 { atan2(px, -py) } else { atan2(-px, py) }) - f.mid) / c;
            let level = f.grade == 0.0;
            for _ in 0..8 {
                let cs = c * s;
                if cs.abs() < 1e-9 { break; }
                let h = h0 + cs;
                sh = sin(h); ch = cos(h);
                let (sp, cp) = if level { (sh, ch) } else { (sin(f.grade + h0 + cs), cos(h0 + f.grade + cs)) };
                let (sm, cm) = if level { (sh, ch) } else { (sin(h0 - f.grade + cs), cos(h0 - f.grade + cs)) };
                let dx = x - (p.x0 + ((sm - f.s_hm) / c + (sp - f.s_hp) / c) / 2.0); let dy = y - (p.y0 + ((f.c_hp - cp) / c + (f.c_hm - cm) / c) / 2.0);
                let e = dx * ch + dy * sh;
                n = -dx * sh + dy * ch;
                if e.abs() < 1e-10 { ok = true; break; }
                let den = f.c_g - c * n;
                if !(den.abs() > 1e-6) { break; }
                s += e / den;
            }
        }
        let hair = if c == 0.0 { 1e-6 } else { 0.0 };
        if ok && s >= hair && s <= d - hair && (c == 0.0 || sign(c) * n < f.r_in) && !(s - a < 0.0 && f.kink0) && !(s + a > d && f.kink1) {
            let cg = max(f.c_g, 0.05);
            let w = CourseWhere { segment: hint, s, total: p.total0 + s, lateral: n, heading: h0 + c * s, grade: f.grade, bank: f.bank, curvature: c };
            let zc = p.z0 + s * f.s_g; let dzdn = -f.t_b;
            let g_along = f.s_g / (cg * max(1.0 - (c / cg) * n, 0.05));
            let (gx, gy) = (g_along * ch - dzdn * sh, g_along * sh + dzdn * ch);
            let k = 1.0 / sqrt(1.0 + gx * gx + gy * gy);
            *out = SurfaceSlot { z: zc - n * f.t_b, nx: -gx * k, ny: -gy * k, nz: k, at: w, rough: if m.any_road { rough_within(m, &w, foot.reach) } else { None }, kink: false, crest: f.crest };
            return;
        }
    } }
    let g = surface_at(m, x, y, hint, Some(foot));
    let b = g.base_normal;
    *out = SurfaceSlot { z: g.base_z, nx: b[0], ny: b[1], nz: b[2], at: g.at, rough: g.rough, kink: g.kink, crest: m.fast.get(g.at.segment).is_some_and(|f| f.crest) };
}
pub fn surface_at(m: &SurfaceMap, x: f64, y: f64, hint: usize, foot: Option<Footprint>) -> SurfacePoint {
    let (z, w, bumps) = road_z(m, x, y, hint);
    let Some(p) = m.pieces.get(w.segment) else { return SurfacePoint { z, normal: [0.0, 0.0, 1.0], at: w, base_z: z, base_normal: [0.0, 0.0, 1.0], rough: None, kink: false } };
    let e = 0.005;
    let cb = max(cos(w.bank), 0.05);
    let db = (bank_at(m, w.segment, w.s + e) - bank_at(m, w.segment, w.s - e)) / (2.0 * e);
    let dzds0 = sin(w.grade) - (w.lateral * db) / (cb * cb);
    let dzdn0 = -tan(w.bank);
    let (mut dzds, mut dzdn) = (dzds0, dzdn0);
    if let Some(road) = &p.sg.road { if w.s >= 0.0 && w.s <= p.sg.distance && (road.rough.is_some() || !road.features.is_empty()) {
        let across = w.lateral / cb;
        dzds += (road_height(road, w.s + e, across) - road_height(road, w.s - e, across)) / (2.0 * e) / 1000.0;
        dzdn += (road_height(road, w.s, across + e) - road_height(road, w.s, across - e)) / (2.0 * e) / 1000.0 / cb;
    } }
    let normal = normal_of(&w, dzds, dzdn);
    let mut base_z_ = z - bumps;
    let mut base_normal = if bumps == 0.0 && dzds == dzds0 && dzdn == dzdn0 { normal } else { normal_of(&w, dzds0, dzdn0) };
    let (mut rough, mut kink) = (None, false);
    if let Some(foot) = foot {
        let a = foot.half;
        if a > 0.0 && ((w.s - a < 0.0 && kink_at(m, w.segment)) || (w.s + a > p.d && kink_at(m, w.segment + 1))) {
            let (zm, zp) = (base_z(m, w.segment, w.s - a, w.lateral), base_z(m, w.segment, w.s + a, w.lateral));
            base_normal = normal_of(&w, (zp - zm) / (2.0 * a), dzdn0);
            base_z_ = (zm + (z - bumps) + zp) / 3.0;
            kink = true;
        }
        rough = rough_within(m, &w, foot.reach);
    }
    SurfacePoint { z, normal, at: w, base_z: base_z_, base_normal, rough, kink }
}
#[derive(Clone, Copy, Debug, Default, serde::Serialize)]
pub struct CenterPoint { pub x: f64, pub y: f64, pub z: f64, pub heading: f64, pub segment: usize, pub s: f64 }
/// The middle of the track at a distance from the start (m).
pub fn center_at(m: &SurfaceMap, total: f64) -> CenterPoint {
    let ps = &m.pieces;
    if ps.is_empty() { return CenterPoint { x: total, s: total, ..Default::default() }; }
    let mut i = 0;
    while i < ps.len() - 1 && total >= ps[i + 1].total0 { i += 1; }
    let p = &ps[i];
    let s = total - p.total0;
    let z = if s < 0.0 { p.z0 + s * sin(start_grade(&p.sg)) } else { p.z0 + height_along(&p.sg, s) };
    let ext = if s < 0.0 { Some(0.0) } else if s > p.d && i == ps.len() - 1 { Some(p.d) } else { None };
    if let Some(ext) = ext {
        let e = plan(p, ext);
        let r = (s - ext) * cos(grade_of(p, s));
        return CenterPoint { x: e.x + r * cos(e.h), y: e.y + r * sin(e.h), z, heading: e.h, segment: i, s };
    }
    let e = plan(p, s);
    CenterPoint { x: e.x, y: e.y, z, heading: e.h, segment: i, s }
}
#[derive(Clone, Copy, Debug, serde::Serialize)]
pub struct CoursePoint { pub segment: usize, pub s: f64, pub total: f64, pub x: f64, pub y: f64, pub z: f64, pub heading: f64, pub bank: f64, pub grade: f64 }
/// The middle of the track about every `step` m (finer on arcs, and on rough or bumpy segments so their shape shows), plus each segment's ends.
pub fn course(segs: &[SegmentSpec], step: f64) -> Vec<CoursePoint> {
    let m = surface_map(segs);
    let (mut out, mut z, mut total) = (vec![], 0.0, 0.0);
    for (i, sg) in segs.iter().enumerate() {
        let d = max(0.0, sg.distance);
        let curv = if sg.path == PathKind::Straight { 0.0 } else { 1.0 / max(sg.radius, 0.1) };
        let bumpy = sg.road.as_ref().is_some_and(|r| r.rough.is_some() || !r.features.is_empty());
        let mut h = min(step, if bumpy { 0.25 } else { step });
        if curv != 0.0 { h = min(h, (5.0 * std::f64::consts::PI) / 180.0 / curv); }
        let n = max(1.0, (d / max(h, 1e-6)).ceil()) as usize;
        let z0 = z;
        for k in (if i > 0 { 1 } else { 0 })..=n {
            let s = (d * k as f64) / n as f64;
            let (x, y, heading) = center_on(&m, i, s);
            z = z0 + height_along(sg, s);
            out.push(CoursePoint { segment: i, s, total: total + s, x, y, z, heading, bank: sg.bank, grade: grade_along(sg, s) });
        }
        total += d;
    }
    out
}
/// The middle of the track at a place in a segment: x, y, heading.
pub fn center_on(m: &SurfaceMap, i: usize, s: f64) -> (f64, f64, f64) {
    let Some(p) = m.pieces.get(i) else { return (s, 0.0, 0.0) };
    let e = plan(p, min(max(s, 0.0), p.d));
    (e.x, e.y, e.h)
}
#[derive(Clone, Copy, Debug)]
pub struct CrestJoin { pub at: [f64; 3], pub dir: [f64; 3], pub fwd: [f64; 3], pub side: f64, pub other: usize }
/// A crest's edge near a place (where two slopes meet), for a frame or a tire that straddles it.
pub fn crest_near(m: &SurfaceMap, w: &CourseWhere, reach: f64, skip: f64) -> Option<CrestJoin> {
    let p = m.pieces.get(w.segment)?;
    if w.s < 0.0 || w.s > p.d { return None; }
    let (j, side);
    if w.s >= skip && w.s < reach && crest_at(m, w.segment) { j = w.segment; side = 1.0; }
    else if p.d - w.s >= skip && p.d - w.s < reach && crest_at(m, w.segment + 1) { j = w.segment + 1; side = -1.0; }
    else { return None; }
    let (cx, cy, h) = center_on(m, j, 0.0); let l = w.lateral;
    let (sh, ch, tb) = (sin(h), cos(h), tan(bank_at(m, j, 0.0)));
    let k = 1.0 / sqrt(1.0 + tb * tb);
    Some(CrestJoin { at: [cx - l * sh, cy + l * ch, base_z(m, j, 0.0, l)], dir: [-sh * k, ch * k, -tb * k], fwd: [ch, sh, 0.0], side, other: if side == 1.0 { j - 1 } else { j } })
}
