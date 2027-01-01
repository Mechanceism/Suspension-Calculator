//! Bounded least squares (Levenberg–Marquardt, finite differences), asking for many points at once so they can be worked out together.
use crate::jsm::*;
use crate::math::solve_linear;
use serde::Serialize;

/// Works out the residuals at some points; none where the design can't be built.
pub type Batch<'a> = dyn FnMut(&[Vec<f64>]) -> Vec<Option<Vec<f64>>> + 'a;
#[derive(Clone, Copy, Debug)]
pub struct LsqOptions { pub max_iterations: usize, pub step: f64, pub rel_tol: f64, pub x_tol: f64, /** Step sizes tried together: part of the method, so the same on every computer. */ pub parallel: usize, /** Round 41, T3: stop once the last `.0` passes together took less than `.1` of the cost off (it has stopped gaining). */ pub flat: Option<(usize, f64)>, /** Round 41, T3: passes between two full slope passes (0: every pass), the slopes in between updated from each step taken (Broyden). */ pub broyden: usize, pub central: bool, pub damp_floor: f64 }
impl Default for LsqOptions { fn default() -> Self { LsqOptions { max_iterations: 60, step: 0.01, rel_tol: 1e-6, x_tol: 1e-5, parallel: 1, central: false, damp_floor: 0.0, flat: None, broyden: 0 } } }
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

/// Broyden's update of the slopes `jac` (m × n, by rows) from a step taken: from `x` to `xn`, the residuals `r` to `rn`.
/// The slopes along the step become what it measured; the others are kept.
fn broyden_update(mut jac: Vec<f64>, xn: &[f64], x: &[f64], rn: &[f64], r: &[f64], n: usize) -> Vec<f64> {
    let d: Vec<f64> = xn.iter().zip(x).map(|(a, b)| a - b).collect();
    let dd: f64 = d.iter().map(|v| v * v).sum();
    if !(dd > 0.0) { return jac; }
    for i in 0..r.len() {
        let row = &mut jac[i * n..(i + 1) * n];
        let jd: f64 = row.iter().zip(&d).map(|(a, b)| a * b).sum();
        let u = (rn[i] - r[i] - jd) / dd;
        if u != 0.0 { for (a, b) in row.iter_mut().zip(&d) { *a += u * b; } }
    }
    jac
}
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
    // (T3: the slopes kept from the last pass, updated by its step, and how many passes since they were measured.)
    let mut kept: Option<Vec<f64>> = None;
    let mut since = 0;
    while it < o.max_iterations {
        if cost == 0.0 { status = LsqStatus::Converged; break; }
        let m = r.len();
        let reused = o.broyden > 0 && since < o.broyden && kept.as_ref().is_some_and(|j| j.len() == m * n);
        let jac = if reused { kept.take().unwrap() } else {
            since = 0;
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
            jac
        };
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
                    if o.broyden > 0 && rn.len() == m { kept = Some(broyden_update(jac.clone(), &xn, &x, &rn, &r, n)); since += 1; }
                    x = xn; r = rn; cost = cn;
                    lambda = max(lam / 3.0, 1e-9);
                    accepted = true;
                    history.push(cost);
                    if rel < o.rel_tol || moved < o.x_tol { status = LsqStatus::Converged; }
                    break;
                }
            }
        }
        // (Slopes kept from earlier and no step taken: measured again, in full, before giving up.)
        if !accepted && reused { kept = None; since = o.broyden; continue; }
        it += 1;
        if !on(LsqInfo { iteration: it, cost, cost0, x: x.clone(), evaluations }) { status = LsqStatus::Cancelled; break; }
        if !accepted { status = LsqStatus::Stalled; break; }
        if let Some((k, share)) = o.flat { if history.len() > k { let then = history[history.len() - 1 - k]; if then - cost <= share * then { status = LsqStatus::Converged; } } }
        if status == LsqStatus::Converged { break; }
    }
    LsqResult { at_bound: bounds(&x), x, cost0, cost, iterations: it, evaluations, status, history }
}

#[cfg(test)]
mod round41_tests {
    use super::*;
    /// A smooth least squares with coupled terms (extended Rosenbrock-like), solved from a fixed start.
    fn run(o: &LsqOptions) -> LsqResult { run_with(o, 0.0) }
    /// `floor`: a residual no design changes (the cost levels off at ½ floor²).
    fn run_with(o: &LsqOptions, floor: f64) -> LsqResult {
        let n = 8;
        let mut f = one_by_one(|x: &[f64]| Some((0..x.len() - 1).flat_map(|i| [10.0 * (x[i + 1] - x[i] * x[i]), 1.0 - x[i]]).chain([floor]).collect()));
        least_squares(&mut f, &vec![-1.2; n], &vec![-5.0; n], &vec![5.0; n], o, &mut |_| true)
    }
    /// T3: reused slopes reach the same minimum with fewer designs judged.
    #[test]
    fn reused_slopes_judge_fewer_designs() {
        let base = LsqOptions { max_iterations: 200, step: 1e-6, rel_tol: 1e-14, x_tol: 1e-12, ..Default::default() };
        let (a, b) = (run(&base), run(&LsqOptions { broyden: 3, ..base }));
        assert!(a.cost < 1e-10 && b.cost < 1e-10, "{} {}", a.cost, b.cost);
        assert!(b.evaluations < a.evaluations, "{} vs {}", b.evaluations, a.evaluations);
    }
    /// T3: stopped once three passes together gained less than the share asked (and not before).
    #[test]
    fn flat_stop_ends_when_it_stops_gaining() {
        let base = LsqOptions { max_iterations: 200, step: 1e-6, rel_tol: 1e-14, x_tol: 1e-12, ..Default::default() };
        let (a, b) = (run_with(&base, 3.0), run_with(&LsqOptions { flat: Some((3, 0.01)), ..base }, 3.0));
        assert!(b.iterations < a.iterations, "{} vs {}", b.iterations, a.iterations);
        let h = &b.history;
        let k = h.len() - 1;
        assert!(k >= 3 && h[k - 3] - h[k] <= 0.01 * h[k - 3]);
        assert!((0..k.saturating_sub(3)).all(|j| h[j] - h[j + 3] > 0.01 * h[j]));
    }
}
