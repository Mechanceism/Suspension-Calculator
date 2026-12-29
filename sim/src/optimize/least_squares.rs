//! Bounded least squares (Levenberg–Marquardt, finite differences), asking for many points at once so they can be worked out together.
use crate::jsm::*;
use crate::math::solve_linear;
use serde::Serialize;

/// Works out the residuals at some points; none where the design can't be built.
pub type Batch<'a> = dyn FnMut(&[Vec<f64>]) -> Vec<Option<Vec<f64>>> + 'a;
#[derive(Clone, Copy, Debug)]
pub struct LsqOptions { pub max_iterations: usize, pub step: f64, pub rel_tol: f64, pub x_tol: f64, /** Step sizes tried together: part of the method, so the same on every computer. */ pub parallel: usize, pub central: bool, pub damp_floor: f64 }
impl Default for LsqOptions { fn default() -> Self { LsqOptions { max_iterations: 60, step: 0.01, rel_tol: 1e-6, x_tol: 1e-5, parallel: 1, central: false, damp_floor: 0.0 } } }
#[derive(Clone, Debug, Serialize)]
pub struct LsqInfo { pub iteration: usize, pub cost: f64, pub cost0: f64, pub evaluations: usize, pub x: Vec<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "kebab-case")]
pub enum LsqStatus { Converged, MaxIterations, Stalled, Cancelled, InfeasibleStart }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LsqResult { pub x: Vec<f64>, pub cost0: f64, pub cost: f64, pub iterations: usize, pub evaluations: usize, pub status: LsqStatus, pub at_bound: Vec<i32>, pub history: Vec<f64> }
/// After every iteration; false stops it.
pub type OnIteration<'a> = dyn FnMut(LsqInfo) -> bool + 'a;

pub fn half2(r: &[f64]) -> f64 { 0.5 * r.iter().fold(0.0, |a, v| a + v * v) }
/// The residuals one after another.
pub fn one_by_one<'a>(mut f: impl FnMut(&[f64]) -> Option<Vec<f64>> + 'a) -> impl FnMut(&[Vec<f64>]) -> Vec<Option<Vec<f64>>> + 'a { move |xs| xs.iter().map(|x| f(x)).collect() }

pub fn least_squares(f: &mut Batch, x0: &[f64], lo: &[f64], hi: &[f64], o: &LsqOptions, on: &mut OnIteration) -> LsqResult {
    let (n, h, par) = (x0.len(), o.step, o.parallel.max(1));
    let clip = |v: f64, i: usize| min(hi[i], max(lo[i], v));
    let mut evaluations = 0;
    let mut many = |xs: &[Vec<f64>], evaluations: &mut usize| -> Vec<Option<Vec<f64>>> {
        if xs.is_empty() { return vec![]; }
        *evaluations += xs.len();
        f(xs).into_iter().map(|r| r.filter(|r| r.iter().all(|v| v.is_finite()))).collect()
    };
    let bounds = |x: &[f64]| x.iter().enumerate().map(|(i, &v)| if v <= lo[i] + 1e-12 { -1 } else if v >= hi[i] - 1e-12 { 1 } else { 0 }).collect::<Vec<i32>>();
    let mut x: Vec<f64> = x0.iter().enumerate().map(|(i, &v)| clip(v, i)).collect();
    let Some(mut r) = many(std::slice::from_ref(&x), &mut evaluations).pop().flatten() else {
        return LsqResult { at_bound: bounds(&x), x, cost0: INF, cost: INF, iterations: 0, evaluations, status: LsqStatus::InfeasibleStart, history: vec![] };
    };
    let cost0 = half2(&r);
    let mut cost = cost0;
    let mut history = vec![cost];
    let mut lambda = 1e-3;
    let mut status = LsqStatus::MaxIterations;
    let mut it = 0;
    while it < o.max_iterations {
        if cost == 0.0 { status = LsqStatus::Converged; break; }
        let m = r.len();
        // The slopes: a step forward, back where that can't be built.
        let fwd: Vec<Vec<f64>> = (0..n).map(|j| { let mut xp = x.clone(); xp[j] = x[j] + if x[j] + h > hi[j] { -h } else { h }; xp }).collect();
        let rf = many(&fwd, &mut evaluations);
        let retry: Vec<Option<Vec<f64>>> = (0..n).map(|j| {
            if rf[j].is_some() { return None; }
            let mut xp = x.clone(); xp[j] = clip(x[j] - (fwd[j][j] - x[j]), j);
            (xp[j] != x[j]).then_some(xp)
        }).collect();
        let mut rr = many(&retry.iter().flatten().cloned().collect::<Vec<_>>(), &mut evaluations).into_iter();
        let back: Vec<Option<Vec<f64>>> = (0..n).map(|j| {
            if !o.central || rf[j].is_none() || fwd[j][j] < x[j] { return None; }
            let mut xm = x.clone(); xm[j] = clip(x[j] - h, j);
            (xm[j] != x[j]).then_some(xm)
        }).collect();
        let mut rb = many(&back.iter().flatten().cloned().collect::<Vec<_>>(), &mut evaluations).into_iter();
        let mut jac = vec![0.0; m * n];
        for (j, rfj) in rf.into_iter().enumerate() {
            let (mut xp, mut rp) = (&fwd[j], rfj);
            if rp.is_none() { if let Some(q) = &retry[j] { xp = q; rp = rr.next().flatten(); } }
            // (The step back was asked for either way.)
            let Some(rp) = rp.filter(|rp| rp.len() == m) else { continue };
            let bj = back[j].as_ref().and_then(|b| rb.next().flatten().filter(|q| q.len() == m).map(|q| (b, q)));
            let (xm, rm) = match &bj { Some((b, q)) => (*b, q), None => (&x, &r) };
            let d = xp[j] - xm[j];
            for i in 0..m { jac[i * n + j] = (rp[i] - rm[i]) / d; }
        }
        let mut g = vec![0.0; n];
        let mut a = vec![vec![0.0; n]; n];
        for i in 0..m {
            let ji = &jac[i * n..(i + 1) * n];
            for p in 0..n {
                if ji[p] == 0.0 { continue; }
                g[p] += ji[p] * r[i];
                for q in p..n { a[p][q] += ji[p] * ji[q]; }
            }
        }
        for p in 0..n { for q in 0..p { a[p][q] = a[q][p]; } }
        let idx: Vec<usize> = (0..n).filter(|&i| !((x[i] <= lo[i] + 1e-12 && g[i] > 0.0) || (x[i] >= hi[i] - 1e-12 && g[i] < 0.0))).collect();
        let floor = if o.damp_floor != 0.0 { o.damp_floor * max(idx.iter().fold(-INF, |m, &i| max(m, a[i][i])), 0.0) } else { 0.0 };
        if idx.is_empty() || idx.iter().fold(-INF, |m, &i| max(m, g[i].abs())) < 1e-12 { status = LsqStatus::Converged; break; }
        let mut accepted = false;
        let mut tries = 0;
        while tries < 12 && !accepted {
            let mut cands: Vec<(Vec<f64>, f64)> = vec![];
            let mut lam = lambda;
            while tries < 12 && cands.len() < par {
                tries += 1;
                let ar: Vec<Vec<f64>> = idx.iter().map(|&p| idx.iter().map(|&q| a[p][q] + if p == q { lam * (a[p][p] + floor + 1e-9) } else { 0.0 }).collect()).collect();
                let Some(d) = solve_linear(&ar, &idx.iter().map(|&p| -g[p]).collect::<Vec<_>>()) else { lam *= 10.0; continue };
                let mut xn = x.clone();
                for (q, &p) in idx.iter().enumerate() { xn[p] = clip(x[p] + d[q], p); }
                cands.push((xn, lam));
                lam *= 4.0;
            }
            lambda = lam;
            let rs = many(&cands.iter().map(|c| c.0.clone()).collect::<Vec<_>>(), &mut evaluations);
            for ((xn, lam), rn) in cands.into_iter().zip(rs) {
                let Some(rn) = rn else { continue };
                let cn = half2(&rn);
                if cn < cost {
                    let moved = xn.iter().zip(&x).fold(-INF, |m, (a, b)| max(m, (a - b).abs()));
                    let rel = (cost - cn) / max(cost, 1e-300);
                    x = xn; r = rn; cost = cn;
                    lambda = max(lam / 3.0, 1e-9);
                    accepted = true;
                    history.push(cost);
                    if rel < o.rel_tol || moved < o.x_tol { status = LsqStatus::Converged; }
                    break;
                }
            }
        }
        it += 1;
        if !on(LsqInfo { iteration: it, cost, cost0, x: x.clone(), evaluations }) { status = LsqStatus::Cancelled; break; }
        if !accepted { status = LsqStatus::Stalled; break; }
        if status == LsqStatus::Converged { break; }
    }
    LsqResult { at_bound: bounds(&x), x, cost0, cost, iterations: it, evaluations, status, history }
}
