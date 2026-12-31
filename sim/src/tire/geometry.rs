//! The contact patch: the tire's shape cut by the road (one plane, or the road's bumps under it).
use crate::jsm::*;
use crate::quadrature::*;
use serde::{Deserialize, Serialize};
use std::cell::Cell;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TireProfile {
    pub radius: f64, pub width: f64, pub shoulder_radius: f64, pub rim_radius: f64,
    /// Two of them side by side on the hub (a dually): from the middle of one to the middle of the other, mm.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub dual_spacing: Option<f64>,
}
impl TireProfile {
    /// The two tires' distance, for a dually.
    #[inline] pub fn dual(&self) -> Option<f64> { self.dual_spacing.filter(|&s| s > 0.0) }
    /// One of the two (or the only one).
    #[inline] pub fn single(&self) -> TireProfile { TireProfile { dual_spacing: None, ..*self } }
    /// The overall width.
    #[inline] pub fn span(&self) -> f64 { self.width + self.dual().unwrap_or(0.0) }
}

fn effective_shoulder(p: &TireProfile) -> f64 { max(0.0, min3(p.shoulder_radius, p.width / 2.0, p.radius - p.rim_radius)) }
pub fn slice_radius(p: &TireProfile, s: f64) -> f64 {
    if let Some(w) = p.dual() { return slice_radius(&p.single(), s.abs() - w / 2.0); }
    let half = p.width / 2.0;
    let a = s.abs();
    if a > half { return 0.0; }
    let re = effective_shoulder(p);
    let flat = half - re;
    if a <= flat { return p.radius; }
    let u = a - flat;
    p.radius - re + sqrt(max(0.0, re * re - u * u))
}
#[inline] fn chord(r: f64, d: f64) -> f64 { if d.abs() >= r { 0.0 } else { 2.0 * sqrt(r * r - d * d) } }
#[inline] fn segment(r: f64, d: f64) -> f64 { if d >= r { 0.0 } else if d <= -r { PI * r * r } else { r * r * acos(d / r) - d * sqrt(r * r - d * d) } }

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LocalPatch {
    pub in_contact: bool, pub area: f64, pub volume: f64, pub centroid_s: f64, pub centroid_d: f64, pub s_min: f64, pub s_max: f64, pub length: f64,
    pub penetration: f64, pub bottomed_out: bool,
    /// A dually's two (the inner, the outer): each carries by its own patch.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub pair: Option<[PatchPart; 2]>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchPart { pub in_contact: bool, pub area: f64, pub volume: f64, pub penetration: f64 }
impl PatchPart {
    fn of(p: &LocalPatch) -> PatchPart { PatchPart { in_contact: p.in_contact, area: p.area, volume: p.volume, penetration: p.penetration } }
    pub fn patch(&self) -> LocalPatch { LocalPatch { in_contact: self.in_contact, area: self.area, volume: self.volume, penetration: self.penetration, ..Default::default() } }
}
/// The two tires' patches as the wheel's one: `w` between them.
fn joined(inner: LocalPatch, outer: LocalPatch, w: f64) -> LocalPatch {
    let pair = Some([PatchPart::of(&inner), PatchPart::of(&outer)]);
    let shifted = |p: LocalPatch, by: f64| LocalPatch { centroid_s: p.centroid_s + by, s_min: p.s_min + by, s_max: p.s_max + by, pair, ..p };
    let (a, b) = (shifted(inner, -w / 2.0), shifted(outer, w / 2.0));
    if !b.in_contact { return if a.in_contact { a } else { LocalPatch { pair, ..Default::default() } }; }
    if !a.in_contact { return b; }
    let area = a.area + b.area; let mix = |x: f64, y: f64| (x * a.area + y * b.area) / area;
    LocalPatch {
        in_contact: true, area, volume: a.volume + b.volume, centroid_s: mix(a.centroid_s, b.centroid_s), centroid_d: mix(a.centroid_d, b.centroid_d),
        s_min: min(a.s_min, b.s_min), s_max: max(a.s_max, b.s_max), length: max(a.length, b.length), penetration: max(a.penetration, b.penetration),
        bottomed_out: a.bottomed_out || b.bottomed_out, pair,
    }
}

pub fn local_patch(p: &TireProfile, h0: f64, tilt: f64, sampled: bool) -> LocalPatch {
    if let Some(w) = p.dual() {
        let (one, up) = (p.single(), w / 2.0 * max(-0.999999, min(0.999999, tilt)));
        return joined(local_patch(&one, h0 - up, tilt, sampled), local_patch(&one, h0 + up, tilt, sampled), w);
    }
    let sin_g = max(-0.999999, min(0.999999, tilt));
    let cos_g = sqrt(1.0 - sin_g * sin_g);
    let half = p.width / 2.0;
    let re = effective_shoulder(p);
    let flat = half - re;
    let r0 = p.radius;
    let rad = |s: f64| {
        let a = s.abs();
        if a > half { return 0.0; }
        if a <= flat { return r0; }
        let u = a - flat;
        r0 - re + sqrt(max(0.0, re * re - u * u))
    };
    let d = |s: f64| (h0 + s * sin_g) / cos_g;
    let f = |s: f64| rad(s) - d(s);
    let mut cuts: Vec<f64> = vec![-half, half];
    if flat > 0.0 { cuts.push(-flat); cuts.push(flat); }
    let beta = sin_g / cos_g;
    if flat > 0.0 && sin_g.abs() > 1e-15 { let s = (r0 * cos_g - h0) / sin_g; if s > -flat && s < flat { cuts.push(s); } }
    if re > 0.0 {
        for side in [1.0, -1.0] {
            let alpha = (h0 + side * flat * sin_g) / cos_g - (r0 - re);
            let b = side * beta;
            let (a_, b_, c_) = (1.0 + b * b, 2.0 * alpha * b, alpha * alpha - re * re);
            let disc = b_ * b_ - 4.0 * a_ * c_;
            if disc < 0.0 { continue; }
            let sq = sqrt(disc);
            for u in [(-b_ - sq) / (2.0 * a_), (-b_ + sq) / (2.0 * a_)] {
                if u > 0.0 && u < re && alpha + b * u >= -1e-9 { cuts.push(side * (flat + u)); }
            }
        }
    }
    cuts.sort_by(|x, y| x.partial_cmp(y).unwrap_or(std::cmp::Ordering::Equal));
    let mut iv: Vec<(f64, f64)> = vec![];
    for k in 0..cuts.len() - 1 {
        let (a, b) = (cuts[k], cuts[k + 1]);
        if !(b - a > 1e-12) { continue; }
        if f((a + b) / 2.0) > 0.0 { iv.push((a, b)); }
    }
    if iv.is_empty() { return LocalPatch::default(); }
    let (mut sl, mut sa, mut sls, mut sld) = (0.0, 0.0, 0.0, 0.0);
    let m = cos_map();
    for &(a, b) in &iv {
        let hab = (b - a) / 2.0;
        for i in 0..m.c.len() {
            let s = a + hab * m.c[i];
            let jac = hab * m.k[i];
            let r = rad(s);
            let ds = d(s);
            let l = chord(r, ds);
            sl += l * jac; sa += segment(r, ds) * jac; sls += l * s * jac; sld += l * ds * jac;
        }
    }
    let s_min = iv[0].0;
    let s_max = iv[iv.len() - 1].1;
    let (mut length, mut pen, mut bottom) = (0.0, 0.0, false);
    if sampled {
        for i in 0..=64 {
            let s = s_min + ((s_max - s_min) * i as f64) / 64.0;
            let r = rad(s);
            length = max(length, chord(r, d(s)));
            pen = max(pen, r * cos_g - (h0 + s * sin_g));
            if d(s) < p.rim_radius { bottom = true; }
        }
    }
    LocalPatch {
        in_contact: sl > 0.0, area: sl / cos_g, volume: sa, centroid_s: if sl > 0.0 { sls / sl } else { 0.0 }, centroid_d: if sl > 0.0 { sld / sl } else { 0.0 },
        s_min, s_max, length, penetration: pen, bottomed_out: bottom, pair: None,
    }
}

pub struct RoadPatch { pub patch: LocalPatch, pub flat: LocalPatch, pub lean: f64, pub x: f64, pub y: f64 }
/// The patch over bumps: `rise(s, x, d)` is the road's height (mm) under a point of the tire's width and length.
pub fn road_patch(p: &TireProfile, h0: f64, tilt: f64, rise: impl Fn(f64, f64, f64) -> f64, up: f64, step: f64) -> RoadPatch {
    let Some(w) = p.dual() else { return road_patch_one(p, h0, tilt, rise, up, step) };
    // A dually: each tire on the road under it.
    let (one, half) = (p.single(), w / 2.0); let lift = half * max(-0.999999, min(0.999999, tilt));
    let a = road_patch_one(&one, h0 - lift, tilt, |s, x, d| rise(s - half, x, d), up, step);
    let b = road_patch_one(&one, h0 + lift, tilt, |s, x, d| rise(s + half, x, d), up, step);
    let (la, lb) = (a.patch.area, b.patch.area); let (va, vb) = (a.patch.volume, b.patch.volume);
    let mix = |x: f64, y: f64, p: f64, q: f64, none: f64| if p + q > 0.0 { (x * p + y * q) / (p + q) } else { none };
    RoadPatch {
        lean: mix(a.lean, b.lean, la, lb, 0.0), x: mix(a.x, b.x, va, vb, 0.0), y: mix(a.y, b.y, va, vb, (a.y + b.y) / 2.0),
        patch: joined(a.patch, b.patch, w), flat: joined(a.flat, b.flat, w),
    }
}
fn road_patch_one(p: &TireProfile, h0: f64, tilt: f64, rise: impl Fn(f64, f64, f64) -> f64, up: f64, step: f64) -> RoadPatch {
    let (nt, nsh, nx0) = (5usize, 4usize, 25usize);
    let sin_g = max(-0.999999, min(0.999999, tilt));
    let cos_g = sqrt(1.0 - sin_g * sin_g);
    let half = p.width / 2.0; let re = effective_shoulder(p); let flat = half - re;
    let dd = |s: f64| (h0 + s * sin_g) / cos_g;
    let lift = max(0.0, up) / cos_g;
    let ymin = min(dd(-half), dd(half)) - lift;
    let r0 = p.radius;
    if ymin >= r0 { return RoadPatch { patch: LocalPatch::default(), flat: LocalPatch::default(), lean: 0.0, x: 0.0, y: h0 / cos_g }; }
    let xx = if ymin <= 0.0 { 0.999 * r0 } else { min(0.999 * r0, sqrt(r0 * r0 - ymin * ymin)) };
    let ng = min(49.0, max(5.0, ((2.0 * xx) / max(step, 1e-3)).ceil() + 1.0)) as usize;
    let nx = nx0.max(2 * ng - 1);
    let mut grid = [0.0f64; 3 * 49];
    for k in 0..3 {
        let s = (k as f64 - 1.0) * half;
        for j in 0..ng { grid[k * ng + j] = rise(s, -xx + (2.0 * xx * j as f64) / (ng as f64 - 1.0), dd(s)) / cos_g; }
    }
    let g_max = grid[..3 * ng].iter().fold(0.0, |a: f64, &b| if b > a { b } else { a });
    let (mut l, mut a, mut ls, mut pen, mut len, mut smin, mut smax, mut bottom) = (0.0, 0.0, 0.0, 0.0, 0.0, INF, -INF, false);
    let (mut l0, mut a0, mut ls0, mut pen0, mut len0, mut smin0, mut smax0, mut bottom0) = (0.0, 0.0, 0.0, 0.0, 0.0, INF, -INF, false);
    let (mut t_, mut ax, mut ay, mut at) = (0.0, 0.0, 0.0, 0.0);
    let dx = (2.0 * xx) / (nx as f64 - 1.0);
    for i in 0..nt + 2 * nsh {
        let (s, w);
        if i < nt { w = (2.0 * flat) / nt as f64; s = -flat + (i as f64 + 0.5) * w; }
        else { let k = i - nt; let side = if k < nsh { -1.0 } else { 1.0 }; let kk = (k % nsh) as f64; w = re / nsh as f64; s = side * (flat + (kk + 0.5) * w); }
        if !(w > 0.0) { continue; }
        let r = slice_radius(p, s);
        if !(r > 0.0) { continue; }
        let d = dd(s);
        if d - lift >= r { continue; }
        let u = s / half;
        let ka = if u < 0.0 { 0 } else { 1 }; let fu = if u < 0.0 { u + 1.0 } else { u };
        let (mut sl, mut sa, mut smx, mut sl0, mut sa0, mut smx0) = (0.0, 0.0, -INF, 0.0, 0.0, -INF);
        let (mut pt, mut pt0, mut px) = (0.0, 0.0, 0.0);
        // Only the middle can touch: further out than this the tire is above the highest bump (a little margin for rounding).
        let low = d - g_max - 1e-6;
        let (j0, j1) = if low <= 0.0 { (0, nx) } else if low >= r { continue } else {
            let reach = sqrt(r * r - low * low) + 1e-6;
            ((((xx - reach) / dx).floor() - 1.0).max(0.0) as usize, (((xx + reach) / dx).ceil() + 2.0).min(nx as f64) as usize)
        };
        for j in j0..j1 {
            let x = -xx + j as f64 * dx;
            if x.abs() >= r { pt = -1.0; pt0 = -1.0; px = x; continue; }
            let y = sqrt(r * r - x * x);
            let gj = ((x + xx) / (2.0 * xx)) * (ng as f64 - 1.0);
            let j0 = min(ng as f64 - 2.0, gj.floor()); let fj = gj - j0; let j0 = j0 as usize;
            let g0 = grid[ka * ng + j0] * (1.0 - fj) + grid[ka * ng + j0 + 1] * fj;
            let g1 = grid[(ka + 1) * ng + j0] * (1.0 - fj) + grid[(ka + 1) * ng + j0 + 1] * fj;
            let t0 = y - d; let t = t0 + g0 + (g1 - g0) * fu;
            if t > smx { smx = t; }
            if t0 > smx0 { smx0 = t0; }
            if j > j0 {
                for pass in 0..2 {
                    let (ta, tb) = if pass == 1 { (pt0, t0) } else { (pt, t) };
                    if ta <= 0.0 && tb <= 0.0 { continue; }
                    let (ln, ar, xm, tm);
                    if ta >= 0.0 && tb >= 0.0 { ln = dx; ar = (dx * (ta + tb)) / 2.0; xm = px + dx / 2.0; tm = (ta + tb) / 2.0; }
                    else {
                        let xc = px + (dx * ta) / (ta - tb); let tp = max(ta, tb);
                        ln = if ta > 0.0 { xc - px } else { x - xc }; ar = (ln * tp) / 2.0; xm = if ta > 0.0 { (px + xc) / 2.0 } else { (xc + x) / 2.0 }; tm = tp / 3.0;
                    }
                    if pass == 1 { sl0 += ln; sa0 += ar; continue; }
                    sl += ln; sa += ar;
                    let yc = sqrt(max(r * r - xm * xm, 1e-9));
                    t_ += (w * ln * xm) / yc;
                    ax += w * ar * xm; ay += w * ar * (yc - tm); at += w * ar;
                }
            }
            pt = t; pt0 = t0; px = x;
        }
        if sl > 0.0 {
            l += w * sl; a += w * sa; ls += w * sl * s; len = max(len, sl); pen = max(pen, smx * cos_g);
            smin = min(smin, s - w / 2.0); smax = max(smax, s + w / 2.0);
            if d - smx < p.rim_radius { bottom = true; }
        }
        if sl0 > 0.0 {
            l0 += w * sl0; a0 += w * sa0; ls0 += w * sl0 * s; len0 = max(len0, sl0); pen0 = max(pen0, smx0 * cos_g);
            smin0 = min(smin0, s - w / 2.0); smax0 = max(smax0, s + w / 2.0);
            if d - smx0 < p.rim_radius { bottom0 = true; }
        }
    }
    let out = |l: f64, a: f64, ls: f64, ln: f64, pn: f64, lo: f64, hi: f64, b: bool| if l > 0.0 {
        LocalPatch { in_contact: true, area: l / cos_g, volume: a, centroid_s: ls / l, centroid_d: 0.0, s_min: lo, s_max: hi, length: ln, penetration: pn, bottomed_out: b, pair: None }
    } else { LocalPatch::default() };
    RoadPatch {
        patch: out(l, a, ls, len, pen, smin, smax, bottom), flat: out(l0, a0, ls0, len0, pen0, smin0, smax0, bottom0),
        lean: if l > 0.0 { t_ / l } else { 0.0 }, x: if at > 0.0 { ax / at } else { 0.0 }, y: if at > 0.0 { ay / at } else { h0 / cos_g },
    }
}

/// The air inside the tire (mm³). The last one asked for is remembered.
pub fn air_volume(p: &TireProfile) -> f64 {
    if p.dual().is_some() { return 2.0 * air_volume(&p.single()); }
    thread_local!(static LAST: Cell<Option<(TireProfile, f64)>> = const { Cell::new(None) });
    if let Some((q, v)) = LAST.get() { if q == *p { return v; } }
    let half = p.width / 2.0;
    let re = effective_shoulder(p);
    let mut v = 0.0;
    for (a, b) in [(-half, -(half - re)), (-(half - re), half - re), (half - re, half)] {
        if !(b > a) { continue; }
        v += integrate_cosine_map(a, b, |s| { let r = slice_radius(p, s); PI * max(0.0, r * r - p.rim_radius * p.rim_radius) });
    }
    LAST.set(Some((*p, v)));
    v
}
/// Points over the patch with the area each stands for.
/// A patch placed in the world, with its closed outline on the ground.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ContactPatch {
    #[serde(flatten)] pub local: LocalPatch,
    pub inclination: f64, pub center_height: f64, pub centroid: Option<crate::v3::Vec3>, pub outline: Vec<crate::v3::Vec3>,
}
pub fn contact_patch(center: crate::v3::Vec3, spin: crate::v3::Vec3, ground: crate::v3::Vec3, normal: crate::v3::Vec3, p: &TireProfile, n_out: usize) -> ContactPatch {
    use crate::m3::*; use crate::v3::*;
    let n_out = if p.dual().is_some() { 2 * n_out } else { n_out };
    let (a, n) = (normalize(spin), normalize(normal));
    let sin_g = dot(n, a);
    let cos_g = sqrt(max(1e-12, 1.0 - sin_g * sin_g));
    let h0 = dot(n, add(center, scale(ground, -1.0)));
    let local = local_patch(p, h0, sin_g, true);
    let inclination = -asin(max(-1.0, min(1.0, sin_g)));
    if !local.in_contact { return ContactPatch { local, inclination, center_height: h0, centroid: None, outline: vec![] }; }
    // Down in the wheel's plane, and the rolling direction.
    let u = normalize(add_scaled(scale(n, -1.0), a, sin_g));
    let t = cross(a, u);
    let at = |s: f64, d: f64| add_scaled(add_scaled(center, a, s), u, d);
    let edge = |i: usize, side: f64| {
        let s = local.s_min + ((local.s_max - local.s_min) * i as f64) / n_out as f64;
        let d = (h0 + s * sin_g) / cos_g;
        add_scaled(at(s, d), t, side * chord(slice_radius(p, s), d) / 2.0)
    };
    let outline = (0..=n_out).map(|i| edge(i, 1.0)).chain((0..=n_out).rev().map(|i| edge(i, -1.0))).chain([edge(0, 1.0)]).collect();
    ContactPatch { local, inclination, center_height: h0, centroid: Some(at(local.centroid_s, local.centroid_d)), outline }
}
pub fn patch_samples(center: crate::v3::Vec3, spin: crate::v3::Vec3, ground: crate::v3::Vec3, normal: crate::v3::Vec3, p: &TireProfile, ns: usize, nt: usize) -> (Vec<crate::v3::Vec3>, Vec<f64>) {
    use crate::m3::*; use crate::v3::*;
    let ns = if p.dual().is_some() { 2 * ns } else { ns };
    let (a, n) = (normalize(spin), normalize(normal));
    let sin_g = dot(n, a);
    let cos_g = sqrt(max(1e-12, 1.0 - sin_g * sin_g));
    let h0 = dot(n, add(center, scale(ground, -1.0)));
    let local = local_patch(p, h0, sin_g, false);
    let (mut points, mut weights) = (vec![], vec![]);
    if !local.in_contact { return (points, weights); }
    let u = normalize(add_scaled(scale(n, -1.0), a, sin_g));
    let t = cross(a, u);
    let ds = (local.s_max - local.s_min) / ns as f64;
    for i in 0..ns {
        let s = local.s_min + (i as f64 + 0.5) * ds;
        let d = (h0 + s * sin_g) / cos_g;
        let l = chord(slice_radius(p, s), d);
        if l <= 0.0 { continue; }
        let m = add_scaled(add_scaled(center, a, s), u, d);
        for j in 0..nt {
            points.push(add_scaled(m, t, -l / 2.0 + ((j as f64 + 0.5) * l) / nt as f64));
            weights.push(((l / nt as f64) * ds) / cos_g);
        }
    }
    (points, weights)
}
