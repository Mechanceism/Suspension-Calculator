//! Measured tires: the Magic Formula 5.2 and 6.1 with the coefficients of a .tir file.
use crate::jsm::*;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

macro_rules! coefficients { ($($n:ident)*) => {
    /// The coefficients the formulas read (the rest of the file is kept as `other`).
    #[allow(non_snake_case)]
    #[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
    pub struct Coef { $(#[serde(default, skip_serializing_if = "Option::is_none")] pub $n: Option<f64>,)* }
    impl Coef {
        /// A coefficient by its name in the file.
        pub fn at_mut(&mut self, name: &str) -> Option<&mut Option<f64>> { Some(match name { $(stringify!($n) => &mut self.$n,)* _ => return None }) }
    }
} }
coefficients! { INFLPRES_KPA UNLOADED_RADIUS LFZO LHX LVX LMUX LCX LKX LEX LCY LMUY LKY LKYC LVY LHY LEY LTR LRES LKZC LXAL LVYKA LYKA
    PHX1 PHX2 PVX1 PVX2 PCX1 PDX1 PDX2 PDX3 PPX1 PPX2 PPX3 PPX4 PKX1 PKX2 PKX3 PEX1 PEX2 PEX3 PEX4
    PCY1 PDY1 PDY2 PDY3 PPY1 PPY2 PPY3 PPY4 PPY5 PKY1 PKY2 PKY3 PKY4 PKY5 PKY6 PKY7 PVY1 PVY2 PVY3 PVY4 PHY1 PHY2 PHY3 PEY1 PEY2 PEY3 PEY4 PEY5
    QHZ1 QHZ2 QHZ3 QHZ4 QBZ1 QBZ2 QBZ3 QBZ5 QBZ6 QBZ9 QBZ10 QCZ1 QDZ1 QDZ2 QDZ3 QDZ4 QDZ6 QDZ7 QDZ8 QDZ9 QDZ10 QDZ11 QEZ1 QEZ2 QEZ3 QEZ4 QEZ5 PPZ1 PPZ2
    RHX1 RBX1 RBX2 RBX3 RCX1 REX1 REX2 RVY1 RVY2 RVY3 RVY4 RVY5 RVY6 RHY1 RHY2 RBY1 RBY2 RBY3 RBY4 RCY1 REY1 REY2 }

#[derive(Debug, Serialize, Deserialize)]
pub struct TirModel {
    pub kind: TirKind, pub name: String, pub fittyp: f64, pub version: String, pub fnomin: f64, pub nompres: f64, pub p: Coef,
    /// Found once: the signs the file's axes use, and the peaks on a grid.
    #[serde(skip)] pub signs: OnceLock<(f64, f64)>,
    #[serde(skip)] pub peaks: OnceLock<std::sync::Mutex<std::collections::HashMap<String, std::sync::Arc<super::magic::PeakGrid>>>>,
}
/// A copy finds its signs and peaks again (its coefficients may be changed).
impl Clone for TirModel {
    fn clone(&self) -> Self { TirModel { kind: self.kind, name: self.name.clone(), fittyp: self.fittyp, version: self.version.clone(), fnomin: self.fnomin, nompres: self.nompres, p: self.p, signs: OnceLock::new(), peaks: OnceLock::new() } }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub enum TirKind { #[serde(rename = "tir")] Tir }

#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TirInputs { pub fz: f64, #[serde(default)] pub kappa: f64, #[serde(default)] pub alpha: f64, #[serde(default)] pub gamma: f64, #[serde(default)] pub pressure: Option<f64> }
const EPS: f64 = 1e-6;
#[inline(always)] fn sgn(x: f64) -> f64 { if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { 0.0 } }
macro_rules! c { ($q:expr, $n:ident) => { $q.$n.unwrap_or(0.0) } }
macro_rules! l { ($q:expr, $n:ident) => { $q.$n.unwrap_or(1.0) } }
struct Common { fz0: f64, fz: f64, dfz: f64, dpi: f64 }
fn common(m: &TirModel, i: &TirInputs) -> Common {
    let fz0 = m.fnomin * l!(m.p, LFZO);
    let fz = max(0.0, i.fz);
    let dpi = match i.pressure.or(m.p.INFLPRES_KPA) { Some(p) if m.nompres > 0.0 && p.is_finite() => (p - m.nompres) / m.nompres, _ => 0.0 };
    Common { fz0, fz, dfz: (fz - fz0) / fz0, dpi }
}
fn mf6(m: &TirModel) -> bool { m.version == "6.1" }

pub fn fx0(m: &TirModel, i: &TirInputs) -> (f64, f64) {
    let q = &m.p; let Common { fz, dfz, dpi, .. } = common(m, i);
    let six = mf6(m); let g = i.gamma;
    let shx = (c!(q, PHX1) + c!(q, PHX2) * dfz) * l!(q, LHX);
    let svx = fz * (c!(q, PVX1) + c!(q, PVX2) * dfz) * l!(q, LVX) * l!(q, LMUX);
    let kx = i.kappa + shx;
    let cx = c!(q, PCX1) * l!(q, LCX);
    let mux = (c!(q, PDX1) + c!(q, PDX2) * dfz) * (if six { 1.0 + c!(q, PPX3) * dpi + c!(q, PPX4) * dpi * dpi } else { 1.0 }) * (1.0 - c!(q, PDX3) * g * g) * l!(q, LMUX);
    let dx = mux * fz;
    let kxx = fz * (c!(q, PKX1) + c!(q, PKX2) * dfz) * exp(c!(q, PKX3) * dfz) * (if six { 1.0 + c!(q, PPX1) * dpi + c!(q, PPX2) * dpi * dpi } else { 1.0 }) * l!(q, LKX);
    let ex = min(1.0, (c!(q, PEX1) + c!(q, PEX2) * dfz + c!(q, PEX3) * dfz * dfz) * (1.0 - c!(q, PEX4) * sgn(kx)) * l!(q, LEX));
    let bx = kxx / (cx * dx + EPS);
    let bk = bx * kx;
    (dx * sin(cx * atan(bk - ex * (bk - atan(bk)))) + svx, mux)
}
pub struct Fy0 { pub fy: f64, pub muy: f64, pub ky: f64, pub by: f64, pub cy: f64, pub shy: f64, pub svy: f64 }
pub fn fy0(m: &TirModel, i: &TirInputs) -> Fy0 {
    let q = &m.p; let Common { fz0, fz, dfz, dpi } = common(m, i);
    let six = mf6(m);
    let gs = if six { sin(i.gamma) } else { i.gamma };
    let cy = c!(q, PCY1) * l!(q, LCY);
    let muy = (c!(q, PDY1) + c!(q, PDY2) * dfz) * (if six { 1.0 + c!(q, PPY3) * dpi + c!(q, PPY4) * dpi * dpi } else { 1.0 }) * (1.0 - c!(q, PDY3) * gs * gs) * l!(q, LMUY);
    let dy = muy * fz;
    let (ky, shy, svy, mut ey);
    if six {
        let pky4 = q.PKY4.unwrap_or(2.0);
        ky = c!(q, PKY1) * fz0 * (1.0 + c!(q, PPY1) * dpi) * (1.0 - c!(q, PKY3) * gs.abs())
            * sin(pky4 * atan(fz / or((c!(q, PKY2) + c!(q, PKY5) * gs * gs) * (1.0 + c!(q, PPY2) * dpi) * fz0, EPS))) * l!(q, LKY);
        let kyg0 = fz * (c!(q, PKY6) + c!(q, PKY7) * dfz) * (1.0 + c!(q, PPY5) * dpi) * l!(q, LKYC);
        let svyg = fz * (c!(q, PVY3) + c!(q, PVY4) * dfz) * gs * l!(q, LKYC) * l!(q, LMUY);
        svy = fz * (c!(q, PVY1) + c!(q, PVY2) * dfz) * l!(q, LVY) * l!(q, LMUY) + svyg;
        shy = (c!(q, PHY1) + c!(q, PHY2) * dfz) * l!(q, LHY) + (kyg0 * gs - svyg) / (ky + if ky >= 0.0 { EPS } else { -EPS });
        let ay = i.alpha + shy;
        ey = (c!(q, PEY1) + c!(q, PEY2) * dfz) * (1.0 + c!(q, PEY5) * gs * gs - (c!(q, PEY3) + c!(q, PEY4) * gs) * sgn(ay)) * l!(q, LEY);
    } else {
        ky = c!(q, PKY1) * fz0 * sin(2.0 * atan(fz / or(c!(q, PKY2) * fz0, EPS))) * (1.0 - c!(q, PKY3) * gs.abs()) * l!(q, LKY);
        shy = (c!(q, PHY1) + c!(q, PHY2) * dfz) * l!(q, LHY) + c!(q, PHY3) * gs;
        svy = fz * ((c!(q, PVY1) + c!(q, PVY2) * dfz) * l!(q, LVY) + (c!(q, PVY3) + c!(q, PVY4) * dfz) * gs) * l!(q, LMUY);
        let ay = i.alpha + shy;
        ey = (c!(q, PEY1) + c!(q, PEY2) * dfz) * (1.0 - (c!(q, PEY3) + c!(q, PEY4) * gs) * sgn(ay)) * l!(q, LEY);
    }
    ey = min(1.0, ey);
    let ay = i.alpha + shy;
    let by = ky / (cy * dy + if cy * dy >= 0.0 { EPS } else { -EPS });
    let ba = by * ay;
    Fy0 { fy: dy * sin(cy * atan(ba - ey * (ba - atan(ba)))) + svy, muy, ky, by, cy, shy, svy }
}
pub fn mz0(m: &TirModel, i: &TirInputs) -> (f64, f64) {
    let q = &m.p; let Common { fz0, fz, dfz, dpi } = common(m, i);
    let six = mf6(m);
    let gs = if six { sin(i.gamma) } else { i.gamma };
    let r0 = q.UNLOADED_RADIUS.unwrap_or(0.3);
    let y = fy0(m, i);
    let fy_flat = fy0(m, &TirInputs { gamma: 0.0, ..*i }).fy;
    let sht = c!(q, QHZ1) + c!(q, QHZ2) * dfz + (c!(q, QHZ3) + c!(q, QHZ4) * dfz) * gs;
    let at = i.alpha + sht;
    let bt = (c!(q, QBZ1) + c!(q, QBZ2) * dfz + c!(q, QBZ3) * dfz * dfz) * (1.0 + c!(q, QBZ5) * gs.abs() + c!(q, QBZ6) * gs * gs) * l!(q, LKY) / l!(q, LMUY);
    let ct = c!(q, QCZ1);
    let dt = fz * (r0 / fz0) * (c!(q, QDZ1) + c!(q, QDZ2) * dfz) * (1.0 - c!(q, PPZ1) * dpi) * l!(q, LTR) * (1.0 + c!(q, QDZ3) * gs.abs() + c!(q, QDZ4) * gs * gs);
    let et = min(1.0, (c!(q, QEZ1) + c!(q, QEZ2) * dfz + c!(q, QEZ3) * dfz * dfz) * (1.0 + (c!(q, QEZ4) + c!(q, QEZ5) * gs) * (2.0 / PI) * atan(bt * ct * at)));
    let b = bt * at;
    let trail = dt * cos(ct * atan(b - et * (b - atan(b)))) * cos(i.alpha);
    let ar = i.alpha + y.shy + y.svy / or(y.ky, EPS);
    let br = c!(q, QBZ9) * l!(q, LKY) / l!(q, LMUY) + c!(q, QBZ10) * y.by * y.cy;
    let dr = fz * r0 * ((c!(q, QDZ6) + c!(q, QDZ7) * dfz) * l!(q, LRES) + ((c!(q, QDZ8) + c!(q, QDZ9) * dfz) * (1.0 + c!(q, PPZ2) * dpi) + (c!(q, QDZ10) + c!(q, QDZ11) * dfz) * gs.abs()) * gs * l!(q, LKZC)) * l!(q, LMUY) * cos(i.alpha);
    (-trail * fy_flat + dr * cos(atan(br * ar)), trail)
}
pub fn forces(m: &TirModel, i: &TirInputs) -> (f64, f64) {
    let q = &m.p; let Common { fz, dfz, .. } = common(m, i);
    let gs = if mf6(m) { sin(i.gamma) } else { i.gamma };
    let fx = fx0(m, i).0;
    let y = fy0(m, i);
    let g = |b: f64, c: f64, e: f64, x: f64| cos(c * atan(b * x - e * (b * x - atan(b * x))));
    let shxa = c!(q, RHX1);
    let bxa = (c!(q, RBX1) + c!(q, RBX3) * gs * gs) * cos(atan(c!(q, RBX2) * i.kappa)) * l!(q, LXAL);
    let cxa = c!(q, RCX1);
    let exa = min(1.0, c!(q, REX1) + c!(q, REX2) * dfz);
    let gxa0 = g(bxa, cxa, exa, shxa);
    let gxa = if gxa0 != 0.0 { g(bxa, cxa, exa, i.alpha + shxa) / gxa0 } else { 1.0 };
    let dvyk = y.muy * fz * (c!(q, RVY1) + c!(q, RVY2) * dfz + c!(q, RVY3) * gs) * cos(atan(c!(q, RVY4) * i.alpha));
    let svyk = dvyk * sin(c!(q, RVY5) * atan(c!(q, RVY6) * i.kappa)) * l!(q, LVYKA);
    let shyk = c!(q, RHY1) + c!(q, RHY2) * dfz;
    let byk = (c!(q, RBY1) + c!(q, RBY4) * gs * gs) * cos(atan(c!(q, RBY2) * (i.alpha - c!(q, RBY3)))) * l!(q, LYKA);
    let cyk = c!(q, RCY1);
    let eyk = min(1.0, c!(q, REY1) + c!(q, REY2) * dfz);
    let gyk0 = g(byk, cyk, eyk, shyk);
    let gyk = if gyk0 != 0.0 { g(byk, cyk, eyk, i.kappa + shyk) / gyk0 } else { 1.0 };
    (gxa * fx, gyk * y.fy + svyk)
}
fn signs(m: &TirModel) -> (f64, f64) {
    *m.signs.get_or_init(|| {
        let at = |alpha: f64, gamma: f64| fy0(m, &TirInputs { fz: m.fnomin, kappa: 0.0, alpha, gamma, pressure: None }).fy;
        (or(sign(at(0.01, 0.0) - at(-0.01, 0.0)), 1.0), or(sign(at(0.0, 0.03) - at(0.0, -0.03)), 1.0))
    })
}
/// The side force toward the turn, averaged over a left and a right turn.
pub fn lateral_toward(m: &TirModel, alpha: f64, fz: f64, gamma: f64, pressure: Option<f64>) -> f64 {
    let (sa, st) = signs(m);
    let mut sum = 0.0;
    for d in [1.0, -1.0] { sum += d * fy0(m, &TirInputs { fz, kappa: 0.0, alpha: d * sa * alpha, gamma: d * st * gamma, pressure }).fy; }
    sum / 2.0
}
pub fn longitudinal_toward(m: &TirModel, kappa: f64, fz: f64, gamma: f64, pressure: Option<f64>) -> f64 {
    (fx0(m, &TirInputs { fz, kappa, alpha: 0.0, gamma, pressure }).0 - fx0(m, &TirInputs { fz, kappa: -kappa, alpha: 0.0, gamma, pressure }).0) / 2.0
}
