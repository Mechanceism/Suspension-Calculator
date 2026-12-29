//! Magic Formula coefficients from measured tire data (each group by bounded least squares).
use super::tir::*;
use crate::jsm::*;
use crate::optimize::least_squares::*;
use serde::{Deserialize, Serialize};

/// One measured row: rad, slip ratio, N, kPa, N·m.
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct TireSample { pub sa: f64, pub sl: f64, pub fz: f64, pub ia: f64, #[serde(default)] pub p: Option<f64>, #[serde(default)] pub fx: Option<f64>, #[serde(default)] pub fy: Option<f64>, #[serde(default)] pub mz: Option<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FitQuality { pub rows: usize, pub rms_n: f64, pub r2: f64 }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TireFitResult { pub model: TirModel, pub lateral: Option<FitQuality>, pub longitudinal: Option<FitQuality>, pub combined_lateral: Option<FitQuality>, pub combined_longitudinal: Option<FitQuality>, pub moment: Option<FitQuality>, pub warnings: Vec<String> }
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct TireFitOptions { pub name: Option<String>, pub fnomin: Option<f64>, pub nompres: Option<f64>, pub max_rows: Option<usize>, pub unloaded_radius: Option<f64> }

type Spec = (&'static str, f64, f64, f64);
type Force = fn(&TirModel, &TireSample) -> f64;
fn median(xs: impl Iterator<Item = f64>) -> f64 { let mut s: Vec<f64> = xs.collect(); s.sort_by(f64::total_cmp); s.get(s.len() / 2).copied().unwrap_or(f64::NAN) }
fn inputs(s: &TireSample, kappa: f64, alpha: f64) -> TirInputs { TirInputs { fz: s.fz, kappa, alpha, gamma: s.ia, pressure: s.p } }
struct Fit<'a> { base: TirModel, max: usize, samples: &'a [TireSample], on: &'a mut dyn FnMut(&str, usize) }
impl Fit<'_> {
    fn rows(&self, keep: impl Fn(&TireSample) -> bool) -> Vec<TireSample> {
        let all: Vec<TireSample> = self.samples.iter().filter(|s| keep(s)).copied().collect();
        let every = all.len().div_ceil(self.max).max(1);
        all.into_iter().step_by(every).collect()
    }
    fn set(&mut self, k: &str, v: f64) { *self.base.p.at_mut(k).expect("a coefficient of the model") = Some(v); }
    fn one(&mut self, stage: &str, rows: &[TireSample], specs: &[Spec], pred: Force, meas: Force, norm: f64) -> Option<FitQuality> {
        let mut m = self.base.clone();
        let mut f = one_by_one(|x: &[f64]| {
            for (s, &v) in specs.iter().zip(x) { *m.p.at_mut(s.0).expect("a coefficient of the model") = Some(v); }
            Some(rows.iter().map(|s| (pred(&m, s) - meas(&m, s)) / norm).collect())
        });
        let of = |k: fn(&Spec) -> f64| specs.iter().map(k).collect::<Vec<f64>>();
        let o = LsqOptions { max_iterations: 80, step: 1e-4, rel_tol: 1e-9, ..Default::default() };
        let on = &mut *self.on;
        let r = least_squares(&mut f, &of(|s| s.1), &of(|s| s.2), &of(|s| s.3), &o, &mut |i| { on(stage, i.iteration); true });
        drop(f);
        for (s, &v) in specs.iter().zip(&r.x) { self.set(s.0, v); }
        let y: Vec<f64> = rows.iter().map(|s| meas(&self.base, s)).collect();
        let mean = y.iter().fold(0.0, |a, b| a + b) / y.len() as f64;
        let (mut ss, mut st) = (0.0, 0.0);
        for (s, y) in rows.iter().zip(&y) { ss += sq(pred(&self.base, s) - y); st += sq(y - mean); }
        Some(FitQuality { rows: rows.len(), rms_n: sqrt(ss / rows.len() as f64), r2: if st > 0.0 { 1.0 - ss / st } else { 0.0 } })
    }
}
/// `on`: told which group is being fitted, and its step.
pub fn fit_tire(samples: &[TireSample], o: &TireFitOptions, on: &mut dyn FnMut(&str, usize)) -> TireFitResult {
    let mut warnings = vec![];
    let fnomin = round(o.fnomin.unwrap_or_else(|| median(samples.iter().map(|s| s.fz))));
    let ps: Vec<f64> = samples.iter().filter_map(|s| s.p).collect();
    let nompres = o.nompres.unwrap_or(if ps.is_empty() { 0.0 } else { round(median(ps.iter().copied())) });
    let top = |v: &mut dyn Iterator<Item = f64>| v.fold(-INF, max);
    let spread = if ps.is_empty() { 0.0 } else { top(&mut ps.iter().copied()) + top(&mut ps.iter().map(|p| -p)) };
    let (leans, pressed) = (!samples.is_empty() && top(&mut samples.iter().map(|s| s.ia.abs())) > 0.01, spread > 5.0 && nompres > 0.0);
    let base = TirModel { kind: TirKind::Tir, name: o.name.clone().unwrap_or("fitted.tir".into()), fittyp: 61.0, version: "6.1".into(), fnomin, nompres, p: Coef::default(), signs: Default::default(), peaks: Default::default() };
    let mut f = Fit { base, max: o.max_rows.unwrap_or(2500), samples, on };
    f.set("PKY4", 2.0);
    if let Some(r) = o.unloaded_radius.filter(|&r| r != 0.0 && !r.is_nan()) { f.set("UNLOADED_RADIUS", r); }
    let few = |n: usize, what: &str| format!("Only {n} {what}");

    let rows = f.rows(|s| s.fy.is_some() && s.sl.abs() < 0.02);
    let lateral = if rows.len() >= 30 {
        let near = || rows.iter().filter(|s| s.sa.abs() < 0.035 && s.ia.abs() < 0.01);
        let (sxy, sxx) = (near().fold(0.0, |a, s| a + s.sa * s.fy.unwrap_or(0.0) / s.fz), near().fold(0.0, |a, s| a + s.sa * s.sa));
        let slope = if sxx > 0.0 { sxy / sxx } else { -15.0 };
        let mu = top(&mut rows.iter().map(|s| s.fy.unwrap_or(0.0).abs() / s.fz));
        let mut sp: Vec<Spec> = vec![("PCY1", 1.4, 0.8, 2.5), ("PDY1", mu, 0.1, 4.0), ("PDY2", -0.1, -1.0, 0.5), ("PEY1", -0.5, -10.0, 1.0), ("PEY2", 0.0, -5.0, 5.0),
            ("PKY1", slope / sin(2.0 * atan(1.0 / 1.7)), if slope < 0.0 { -200.0 } else { 0.5 }, if slope < 0.0 { -0.5 } else { 200.0 }), ("PKY2", 1.7, 0.3, 6.0), ("PHY1", 0.0, -0.05, 0.05), ("PVY1", 0.0, -0.3, 0.3)];
        if leans { sp.extend([("PDY3", 5.0, -20.0, 60.0), ("PKY6", 1.0, -10.0, 10.0), ("PVY3", 0.0, -5.0, 5.0)]); }
        if pressed { sp.extend([("PPY1", 0.0, -3.0, 3.0), ("PPY3", 0.0, -3.0, 3.0)]); }
        f.one("lateral", &rows, &sp, |m, s| fy0(m, &inputs(s, 0.0, s.sa)).fy, |_, s| s.fy.unwrap_or(0.0), fnomin)
    } else { warnings.push(few(rows.len(), "pure-cornering rows (slip ratio near 0): lateral coefficients not fitted.")); None };
    let rows = f.rows(|s| s.fx.is_some() && s.sa.abs() < 0.01);
    let longitudinal = if rows.len() >= 30 {
        let mu = top(&mut rows.iter().map(|s| s.fx.unwrap_or(0.0).abs() / s.fz));
        let mut sp: Vec<Spec> = vec![("PCX1", 1.6, 0.8, 2.5), ("PDX1", mu, 0.1, 4.0), ("PDX2", -0.1, -1.0, 0.5), ("PEX1", 0.0, -10.0, 1.0), ("PKX1", 20.0, 1.0, 200.0), ("PKX2", 0.0, -50.0, 50.0), ("PHX1", 0.0, -0.05, 0.05), ("PVX1", 0.0, -0.3, 0.3)];
        if leans { sp.push(("PDX3", 0.0, -20.0, 60.0)); }
        if pressed { sp.extend([("PPX1", 0.0, -3.0, 3.0), ("PPX3", 0.0, -3.0, 3.0)]); }
        f.one("longitudinal", &rows, &sp, |m, s| fx0(m, &inputs(s, s.sl, 0.0)).0, |_, s| s.fx.unwrap_or(0.0), fnomin)
    } else { warnings.push(few(rows.len(), "pure braking / driving rows (slip angle near 0): longitudinal coefficients not fitted (generic ones used).")); None };
    if lateral.is_none() { for (k, v) in [("PCY1", 1.3), ("PDY1", 1.0), ("PKY1", -15.0), ("PKY2", 1.7), ("PEY1", -0.5)] { f.set(k, v); } }
    if longitudinal.is_none() { let mu = f.base.p.PDY1.unwrap_or(1.0); for (k, v) in [("PCX1", 1.5), ("PDX1", mu * 1.05), ("PKX1", 20.0)] { f.set(k, v); } }

    let both = |s: &TireSample| s.sa.abs() > 0.03 && s.sl.abs() > 0.02;
    let some = samples.iter().any(both);
    let rows = f.rows(|s| both(s) && s.fx.is_some());
    let combined_longitudinal = if rows.len() >= 30 {
        f.one("combined (longitudinal)", &rows, &[("RBX1", 10.0, 1.0, 60.0), ("RBX2", 6.0, -20.0, 40.0), ("RCX1", 1.0, 0.5, 2.0), ("REX1", 0.0, -5.0, 1.0), ("RHX1", 0.0, -0.1, 0.1)], |m, s| forces(m, &inputs(s, s.sl, s.sa)).0, |_, s| s.fx.unwrap_or(0.0), fnomin)
    } else { if some { warnings.push(few(rows.len(), "combined-slip rows with Fx: combined longitudinal coefficients not fitted.")); } None };
    let rows = f.rows(|s| both(s) && s.fy.is_some());
    let combined_lateral = if rows.len() >= 30 {
        f.one("combined (lateral)", &rows, &[("RBY1", 8.0, 1.0, 60.0), ("RBY2", 6.0, -20.0, 40.0), ("RBY3", 0.0, -0.2, 0.2), ("RCY1", 1.0, 0.5, 2.0), ("REY1", 0.0, -5.0, 1.0), ("RHY1", 0.0, -0.1, 0.1)], |m, s| forces(m, &inputs(s, s.sl, s.sa)).1, |_, s| s.fy.unwrap_or(0.0), fnomin)
    } else { if some { warnings.push(few(rows.len(), "combined-slip rows with Fy: combined lateral coefficients not fitted.")); } None };
    let rows = f.rows(|s| s.mz.is_some() && s.sl.abs() < 0.02);
    let moment = if rows.len() >= 30 {
        if f.base.p.UNLOADED_RADIUS.is_none() { warnings.push("No unloaded radius given: the aligning moment is fitted with R0 = 0.3 m (its coefficients scale with it).".into()); }
        let r0 = f.base.p.UNLOADED_RADIUS.unwrap_or(0.3);
        let mut sp: Vec<Spec> = vec![("QBZ1", 10.0, 1.0, 60.0), ("QBZ2", 0.0, -20.0, 20.0), ("QCZ1", 1.2, 0.8, 2.5), ("QDZ1", 0.1, -1.0, 1.0), ("QDZ2", 0.0, -1.0, 1.0), ("QEZ1", -1.0, -10.0, 1.0), ("QEZ2", 0.0, -5.0, 5.0), ("QHZ1", 0.0, -0.05, 0.05), ("QDZ6", 0.0, -0.1, 0.1), ("QBZ10", 0.0, -2.0, 2.0)];
        if leans { sp.extend([("QDZ3", 0.0, -10.0, 10.0), ("QDZ8", 0.0, -2.0, 2.0), ("QHZ3", 0.0, -1.0, 1.0)]); }
        f.one("aligning moment", &rows, &sp, |m, s| mz0(m, &inputs(s, 0.0, s.sa)).0, |_, s| s.mz.unwrap_or(0.0), fnomin * r0)
    } else { if samples.iter().any(|s| s.mz.is_some()) { warnings.push(few(rows.len(), "pure-cornering rows with Mz: aligning-moment coefficients not fitted.")); } None };
    TireFitResult { model: f.base, lateral, longitudinal, combined_lateral, combined_longitudinal, moment, warnings }
}
