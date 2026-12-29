//! The tire's grip: the simple Magic Formula (sliders) or a measured .tir, behind the same questions.
use super::tir::{self, TirModel};
use crate::jsm::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[allow(non_snake_case)]
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct MFCoeffs {
    pub fz0: f64, pub p0: f64,
    pub pCy1: f64, pub pDy1: f64, pub pDy2: f64, pub pDy3: f64, pub pEy1: f64, pub pEy2: f64, pub pKy1: f64, pub pKy2: f64, pub pKy3: f64, pub pVy3: f64, pub ppy1: f64, pub ppy3: f64,
    pub pCx1: f64, pub pDx1: f64, pub pDx2: f64, pub pDx3: f64, pub pEx1: f64, pub pKx1: f64, pub ppx3: f64,
}
pub const DEFAULT_MF: MFCoeffs = MFCoeffs {
    fz0: 1000.0, p0: 83.0, pCy1: 1.3, pDy1: 1.0, pDy2: -0.1, pDy3: 12.0, pEy1: -0.5, pEy2: 0.0, pKy1: 22.0, pKy2: 1.7, pKy3: 0.5, pVy3: 1.0, ppy1: 0.0, ppy3: -0.1,
    pCx1: 1.5, pDx1: 1.05, pDx2: -0.1, pDx3: 5.0, pEx1: 0.0, pKx1: 20.0, ppx3: -0.1,
};
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(untagged)]
pub enum TireGrip { Tir(Arc<TirModel>), Mf(MFCoeffs) }
impl Default for TireGrip { fn default() -> Self { TireGrip::Mf(DEFAULT_MF) } }

#[derive(Clone, Copy, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct MFInputs { pub fz: f64, #[serde(default)] pub gamma: f64, #[serde(default)] pub pressure: Option<f64> }
pub const GAMMA_MAX: f64 = 0.15;
fn gam(g: f64) -> f64 { max(-GAMMA_MAX, min(GAMMA_MAX, g)) }
#[derive(Clone, Copy)]
struct Curve { b: f64, c: f64, d: f64, e: f64, sv: f64 }
fn dfz_of(m: &MFCoeffs, fz: f64) -> f64 { (fz - m.fz0) / m.fz0 }
fn dp_of(m: &MFCoeffs, p: Option<f64>) -> f64 { match p { Some(p) if p.is_finite() && m.p0 > 0.0 => (p - m.p0) / m.p0, _ => 0.0 } }
fn lateral_curve(m: &MFCoeffs, i: &MFInputs) -> Curve {
    let fz = max(i.fz, 0.0); let g = gam(i.gamma); let dfz = dfz_of(m, fz); let dp = dp_of(m, i.pressure);
    let c = m.pCy1;
    let d = max(0.0, (m.pDy1 + m.pDy2 * dfz) * (1.0 + m.ppy3 * dp) * (1.0 - m.pDy3 * g * g)) * fz;
    let k = m.pKy1 * m.fz0 * sin(2.0 * atan(fz / max(m.pKy2 * m.fz0, 1e-9))) * max(0.0, 1.0 - m.pKy3 * g.abs()) * (1.0 + m.ppy1 * dp);
    Curve { b: if d > 0.0 && c != 0.0 { k / (c * d) } else { 0.0 }, c, d, e: min(1.0, m.pEy1 + m.pEy2 * dfz), sv: m.pVy3 * g * fz }
}
fn longitudinal_curve(m: &MFCoeffs, i: &MFInputs) -> Curve {
    let fz = max(i.fz, 0.0); let g = gam(i.gamma); let dfz = dfz_of(m, fz); let dp = dp_of(m, i.pressure);
    let c = m.pCx1;
    let d = max(0.0, (m.pDx1 + m.pDx2 * dfz) * (1.0 + m.ppx3 * dp) * (1.0 - m.pDx3 * g * g)) * fz;
    let k = m.pKx1 * fz;
    Curve { b: if d > 0.0 && c != 0.0 { k / (c * d) } else { 0.0 }, c, d, e: min(1.0, m.pEx1), sv: 0.0 }
}
fn curve(c: &Curve, s: f64) -> f64 {
    let bs = c.b * s;
    c.d * sin(c.c * atan(bs - c.e * (bs - atan(bs)))) + c.sv
}
fn peak_slip(c: &Curve, top: f64) -> f64 {
    if !(c.b > 0.0) || c.c <= 1.0 { return top; }
    let target = tan(PI / (2.0 * c.c));
    let x = |s: f64| { let bs = c.b * s; bs - c.e * (bs - atan(bs)) };
    if x(top) < target { return top; }
    let (mut lo, mut hi) = (0.0, top);
    for _ in 0..60 { let mid = (lo + hi) / 2.0; if x(mid) < target { lo = mid; } else { hi = mid; } }
    (lo + hi) / 2.0
}
pub fn lateral(m: &TireGrip, alpha: f64, i: &MFInputs) -> f64 {
    match m {
        TireGrip::Tir(t) => { let s = sign(or(alpha, 1.0)); s * tir::lateral_toward(t, alpha.abs(), i.fz, s * gam(i.gamma), i.pressure) }
        TireGrip::Mf(m) => curve(&lateral_curve(m, i), alpha),
    }
}
pub fn longitudinal(m: &TireGrip, kappa: f64, i: &MFInputs) -> f64 {
    match m {
        TireGrip::Tir(t) => sign(or(kappa, 1.0)) * tir::longitudinal_toward(t, kappa.abs(), i.fz, gam(i.gamma), i.pressure),
        TireGrip::Mf(m) => curve(&longitudinal_curve(m, i), kappa),
    }
}
/// The lateral curve with everything that doesn't change in a drive worked out once.
pub type LateralSetup = [f64; 13];
pub fn lateral_setup(m: &TireGrip, pressure: Option<f64>) -> Option<LateralSetup> {
    let TireGrip::Mf(m) = m else { return None };
    let dp = dp_of(m, pressure);
    Some([m.fz0, m.pCy1, m.pDy1, m.pDy2, 1.0 + m.ppy3 * dp, m.pDy3, m.pKy1 * m.fz0, max(m.pKy2 * m.fz0, 1e-9), m.pKy3, 1.0 + m.ppy1 * dp, m.pEy1, m.pEy2, m.pVy3])
}
#[inline]
pub fn lateral_by(c: &LateralSetup, alpha: f64, fz: f64, gamma: f64) -> f64 {
    let g = max(-GAMMA_MAX, min(GAMMA_MAX, gamma)); let fz0 = c[0]; let dfz = (fz - fz0) / fz0; let cc = c[1];
    let d = max(0.0, (c[2] + c[3] * dfz) * c[4] * (1.0 - c[5] * g * g)) * fz;
    let k = c[6] * sin(2.0 * atan(fz / c[7])) * max(0.0, 1.0 - c[8] * g.abs()) * c[9];
    let b = if d > 0.0 && cc != 0.0 { k / (cc * d) } else { 0.0 }; let e = min(1.0, c[10] + c[11] * dfz);
    let bs = b * alpha;
    d * sin(cc * atan(bs - e * (bs - atan(bs)))) + c[12] * g * fz
}
#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct MFPeaks { pub y: f64, pub x: f64, pub slide_y: f64, pub slide_x: f64, pub ky: f64, pub kx: f64 }
const ALPHA_MAX: f64 = 1.2;
const KAPPA_MAX: f64 = 1.0;
pub fn peaks(m: &TireGrip, i: &MFInputs) -> MFPeaks {
    match m {
        TireGrip::Tir(t) => tir_peaks_cached(t, i),
        TireGrip::Mf(m) => {
            let (cy, cx) = (lateral_curve(m, i), longitudinal_curve(m, i));
            let y = max(0.0, curve(&cy, peak_slip(&cy, ALPHA_MAX)));
            let x = max(0.0, curve(&cx, peak_slip(&cx, KAPPA_MAX)));
            let slide = |c: &Curve, peak: f64| if peak > 0.0 { max(0.0, min(1.0, (c.d * sin((c.c * PI) / 2.0) + c.sv) / peak)) } else { 1.0 };
            MFPeaks { y, x, slide_y: slide(&cy, y), slide_x: slide(&cx, x), ky: cy.b * cy.c * cy.d, kx: cx.b * cx.c * cx.d }
        }
    }
}
fn invert(c: &Curve, f: f64, top: f64) -> f64 {
    let sp = peak_slip(c, top);
    let (mut lo, mut hi) = (-sp, sp);
    let (flo, fhi) = (curve(c, lo), curve(c, hi));
    if f < min(flo, fhi) - 1e-9 || f > max(flo, fhi) + 1e-9 { return f64::NAN; }
    for _ in 0..60 { let mid = (lo + hi) / 2.0; if curve(c, mid) < f { lo = mid; } else { hi = mid; } }
    (lo + hi) / 2.0
}
pub fn slip_angle(m: &TireGrip, fy: f64, i: &MFInputs) -> f64 {
    match m {
        TireGrip::Tir(t) => invert_toward(|a| tir::lateral_toward(t, a, i.fz, gam(i.gamma), i.pressure), fy, TIR_ALPHA),
        TireGrip::Mf(m) => invert(&lateral_curve(m, i), fy, ALPHA_MAX),
    }
}
pub fn slip_ratio(m: &TireGrip, fx: f64, i: &MFInputs) -> f64 {
    match m {
        TireGrip::Tir(t) => invert_toward(|k| tir::longitudinal_toward(t, k, i.fz, gam(i.gamma), i.pressure), fx, TIR_KAPPA),
        TireGrip::Mf(m) => invert(&longitudinal_curve(m, i), fx, KAPPA_MAX),
    }
}
/// The slip angle and the slip ratio of the most grip.
pub fn peak_slips(m: &TireGrip, i: &MFInputs) -> (f64, f64) { (peak_slip_angle(m, i), peak_slip_ratio(m, i)) }
pub fn peak_slip_angle(m: &TireGrip, i: &MFInputs) -> f64 {
    match m {
        TireGrip::Tir(t) => scan_peak(|a| tir::lateral_toward(t, a, i.fz, gam(i.gamma), i.pressure), TIR_ALPHA).0,
        TireGrip::Mf(m) => peak_slip(&lateral_curve(m, i), ALPHA_MAX),
    }
}
pub fn peak_slip_ratio(m: &TireGrip, i: &MFInputs) -> f64 {
    match m {
        TireGrip::Tir(t) => scan_peak(|k| tir::longitudinal_toward(t, k, i.fz, gam(i.gamma), i.pressure), TIR_KAPPA).0,
        TireGrip::Mf(m) => peak_slip(&longitudinal_curve(m, i), KAPPA_MAX),
    }
}
const TIR_ALPHA: f64 = 0.6;
const TIR_KAPPA: f64 = 0.5;
fn scan_peak(f: impl Fn(f64) -> f64, top: f64) -> (f64, f64) {
    let n = 60.0;
    let (mut bi, mut bv) = (0.0, -INF);
    for k in 0..=60 { let k = k as f64; let v = f((top * k) / n); if v > bv { bv = v; bi = k; } }
    let (mut a, mut b) = ((top * max(0.0, bi - 1.0)) / n, (top * min(n, bi + 1.0)) / n);
    let r = (sqrt(5.0) - 1.0) / 2.0;
    let mut c = b - r * (b - a); let mut d = a + r * (b - a); let mut fc = f(c); let mut fd = f(d);
    for _ in 0..30 {
        if fc > fd { b = d; d = c; fd = fc; c = b - r * (b - a); fc = f(c); } else { a = c; c = d; fc = fd; d = a + r * (b - a); fd = f(d); }
    }
    let at = (a + b) / 2.0; let v = f(at);
    if v >= bv { (at, v) } else { ((top * bi) / n, bv) }
}
fn invert_toward(f: impl Fn(f64) -> f64, force: f64, top: f64) -> f64 {
    let target = force.abs();
    let (at, value) = scan_peak(&f, top);
    if target > value + 1e-9 { return f64::NAN; }
    if target <= f(0.0) { return 0.0; }
    let (mut lo, mut hi) = (0.0, at);
    for _ in 0..50 { let mid = (lo + hi) / 2.0; if f(mid) < target { lo = mid; } else { hi = mid; } }
    sign(or(force, 1.0)) * (lo + hi) / 2.0
}
fn tir_peaks_raw(m: &TirModel, fz: f64, gamma: f64, pressure: Option<f64>) -> MFPeaks {
    let fy = |a: f64| tir::lateral_toward(m, a, fz, gamma, pressure);
    let fx = |k: f64| tir::longitudinal_toward(m, k, fz, gamma, pressure);
    let (py, px) = (scan_peak(fy, TIR_ALPHA).1, scan_peak(fx, TIR_KAPPA).1);
    let h = 1e-4;
    MFPeaks {
        y: max(0.0, py), x: max(0.0, px),
        slide_y: if py > 0.0 { max(0.0, min(1.0, fy(1.2) / py)) } else { 1.0 }, slide_x: if px > 0.0 { max(0.0, min(1.0, fx(1.0) / px)) } else { 1.0 },
        ky: (fy(h) - fy(-h)) / (2.0 * h), kx: (fx(h) - fx(0.0)) / h,
    }
}
/// A measured tire's peaks on a grid of load and lean (working one out takes hundreds of evaluations).
#[derive(Debug)]
pub struct PeakGrid { fz_max: f64, data: Vec<MFPeaks> }
const NF: usize = 25; const NG: usize = 13; const G_MAX: f64 = 0.15;
fn tir_peaks_cached(m: &Arc<TirModel>, i: &MFInputs) -> MFPeaks {
    let key = match i.pressure { Some(p) if p.is_finite() => fixed(p, 1), _ => "-".into() };
    let t = {
        let mut by = m.peaks.get_or_init(Default::default).lock().unwrap();
        by.entry(key).or_insert_with(|| {
            let fz_max = 4.0 * m.fnomin;
            let mut data = Vec::with_capacity(NF * NG);
            for a in 0..NF { for b in 0..NG {
                data.push(tir_peaks_raw(m, or((fz_max * a as f64) / (NF as f64 - 1.0), 1.0), -G_MAX + (2.0 * G_MAX * b as f64) / (NG as f64 - 1.0), i.pressure));
            } }
            Arc::new(PeakGrid { fz_max, data })
        }).clone()
    };
    let (nf, ng) = (NF as f64, NG as f64);
    let fa = min(nf - 1.0, max(0.0, (max(0.0, i.fz) / t.fz_max) * (nf - 1.0)));
    let gb = min(ng - 1.0, max(0.0, ((gam(i.gamma) + G_MAX) / (2.0 * G_MAX)) * (ng - 1.0)));
    let (a0, b0) = (min(nf - 2.0, fa.floor()), min(ng - 2.0, gb.floor()));
    let (u, v) = (fa - a0, gb - b0);
    let (a0, b0) = (a0 as usize, b0 as usize);
    let at = |a: usize, b: usize| &t.data[a * NG + b];
    let (p, q, r, s) = (at(a0, b0), at(a0, b0 + 1), at(a0 + 1, b0), at(a0 + 1, b0 + 1));
    let mix = |f: fn(&MFPeaks) -> f64| (1.0 - u) * ((1.0 - v) * f(p) + v * f(q)) + u * ((1.0 - v) * f(r) + v * f(s));
    let mut out = MFPeaks { y: mix(|k| k.y), x: mix(|k| k.x), slide_y: mix(|k| k.slide_y), slide_x: mix(|k| k.slide_x), ky: mix(|k| k.ky), kx: mix(|k| k.kx) };
    if i.fz > t.fz_max { out.y *= i.fz / t.fz_max; out.x *= i.fz / t.fz_max; }
    out
}

/// The peaks the drive reads: x, slideX, ky, y on a grid of load and lean.
#[derive(Clone, Debug)]
pub struct PeaksTable { pub data: Vec<f64>, pub df: f64, pub fz_max: f64, pub grip: TireGrip, pub pressure: Option<f64> }
pub const PEAK_COLS: usize = 17;
impl PeaksTable {
    pub fn new(grip: &TireGrip, pressure: Option<f64>, top_load: f64) -> PeaksTable {
        let fz_max = max(1.0, round(top_load));
        let (nf, ng) = (81usize, PEAK_COLS);
        let df = fz_max / (nf as f64 - 1.0);
        let mut data = vec![0.0; nf * ng * 4];
        for i in 0..nf { for j in 0..ng {
            let pk = peaks(grip, &MFInputs { fz: max(i as f64 * df, 1e-3), gamma: -0.2 + j as f64 * 0.025, pressure });
            data[(i * ng + j) * 4..][..4].copy_from_slice(&[pk.x, pk.slide_x, pk.ky, pk.y]);
        } }
        PeaksTable { data, df, fz_max, grip: grip.clone(), pressure }
    }
    #[inline]
    pub fn read(&self, load: f64, gamma: f64) -> [f64; 4] {
        if load > self.fz_max { let p = peaks(&self.grip, &MFInputs { fz: load, gamma, pressure: self.pressure }); return [p.x, p.slide_x, p.ky, p.y]; }
        let ng = PEAK_COLS;
        let fi = max(0.0, load / self.df); let fj = min(ng as f64 - 1.0, max(0.0, (gamma - -0.2) / 0.025));
        let i = min(79.0, fi.floor()); let j = min(ng as f64 - 2.0, fj.floor()); let a = fi - i; let b = fj - j;
        let o = (i as usize * ng + j as usize) * 4;
        let d = &self.data[o..o + ng * 4 + 8];
        let mut p = [0.0; 4];
        for m in 0..4 { p[m] = (1.0 - a) * ((1.0 - b) * d[m] + b * d[m + 4]) + a * ((1.0 - b) * d[m + ng * 4] + b * d[m + ng * 4 + 4]); }
        [max(0.0, p[0]), min(1.0, max(0.0, p[1])), max(0.0, p[2]), max(0.0, p[3])]
    }
}
