//! Searching: random numbers that repeat, spread samples, several starts, what matters most, and a model-based search.
use super::least_squares::*;
use crate::jsm::*;
use crate::math::solve_linear;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

#[derive(Clone, Debug)]
pub struct Rng(u32);
impl Rng {
    pub fn new(seed: u32) -> Rng { Rng(seed) }
    pub fn next(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x6d2b79f5);
        let mut t = self.0;
        t = (t ^ (t >> 15)).wrapping_mul(t | 1);
        t ^= t.wrapping_add((t ^ (t >> 7)).wrapping_mul(t | 61));
        (t ^ (t >> 14)) as f64 / 4294967296.0
    }
}
/// `n` points in `d` dimensions, every part of every range visited once.
pub fn latin_hypercube(n: usize, d: usize, rand: &mut Rng) -> Vec<Vec<f64>> {
    let mut out = vec![vec![0.0; d]; n];
    for j in 0..d {
        let mut perm: Vec<usize> = (0..n).collect();
        for i in (1..n).rev() { let k = (rand.next() * (i + 1) as f64).floor() as usize; perm.swap(i, k); }
        for i in 0..n { out[i][j] = (perm[i] as f64 + rand.next()) / n as f64; }
    }
    out
}
pub(super) fn by(a: f64, b: f64) -> Ordering { a.partial_cmp(&b).unwrap_or(Ordering::Equal) }
#[derive(Clone, Debug, Serialize)]
pub struct Started { #[serde(flatten)] pub lsq: LsqResult, pub start: usize, pub starts: usize }
/// Least squares from the design as it is and, asked for several starts, from the best of some spread points.
pub fn multi_start(f: &mut Batch, x0: &[f64], lo: &[f64], hi: &[f64], o: &LsqOptions, starts: f64, on: &mut OnIteration) -> Started {
    let starts = max(1.0, round(starts)) as usize;
    let first = least_squares(f, x0, lo, hi, o, on);
    if starts == 1 { return Started { lsq: first, start: 0, starts: 1 }; }
    let mut stopped = first.status == LsqStatus::Cancelled;
    let mut rand = Rng::new(7);
    let xs: Vec<Vec<f64>> = latin_hypercube((8 * starts).max(12), x0.len(), &mut rand).into_iter().map(|u| u.iter().enumerate().map(|(i, v)| lo[i] + v * (hi[i] - lo[i])).collect()).collect();
    let rs = if stopped { vec![] } else { f(&xs) };
    let mut scored: Vec<(Vec<f64>, f64)> = xs.into_iter().zip(rs).filter_map(|(x, r)| { let c = r.map_or(INF, |r| half2(&r)); c.is_finite().then_some((x, c)) }).collect();
    scored.sort_by(|a, b| by(a.1, b.1));
    let (mut base, cost0) = (first.iterations, first.cost0);
    let (mut best, mut start) = (first, 0);
    for (k, s) in scored.iter().take(starts - 1).enumerate() {
        if stopped { break; }
        let r = least_squares(f, &s.0, lo, hi, o, &mut |i| on(LsqInfo { iteration: base + i.iteration, cost0, ..i }));
        base += r.iterations;
        if r.status == LsqStatus::Cancelled { stopped = true; }
        if r.cost < best.cost { best = LsqResult { cost0, ..r }; start = k + 1; }
    }
    Started { lsq: best, start, starts }
}
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Effect { pub index: usize, pub effect: f64 }
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct Interaction { pub a: usize, pub b: usize, pub effect: f64 }
/// How much each variable moves a result over its whole range, and pairs of them together.
#[derive(Clone, Debug, Serialize, Deserialize)]
/// `held`: samples far outside the rest, held at the edge before the fit (X10: one design in 74 had swamped it).
pub struct Sensitivity { pub effects: Vec<Effect>, pub interactions: Vec<Interaction>, pub r2: f64, pub samples: usize, #[serde(default)] pub held: usize }
fn fit(rows: &[Vec<f64>], y: &[f64]) -> Option<Vec<f64>> {
    let m = rows.first().map_or(0, |r| r.len());
    let mut a = vec![vec![0.0; m]; m]; let mut b = vec![0.0; m];
    for (i, row) in rows.iter().enumerate() { for p in 0..m { b[p] += row[p] * y[i]; for c in 0..m { a[p][c] += row[p] * row[c]; } } }
    for p in 0..m { a[p][p] += 1e-9 * (1.0 + a[p][p]); }
    solve_linear(&a, &b)
}
pub fn sensitivity(us: &[Vec<f64>], ys: &[f64], top_for: usize) -> Option<Sensitivity> {
    let ok: Vec<(&Vec<f64>, f64)> = us.iter().zip(ys).filter(|s| s.1.is_finite()).map(|(u, &y)| (u, y)).collect();
    if ok.len() < 3 { return None; }
    let d = ok[0].0.len();
    let code = |u: &[f64]| u.iter().map(|v| 2.0 * v - 1.0).collect::<Vec<_>>();
    let rows: Vec<Vec<f64>> = ok.iter().map(|s| { let mut r = vec![1.0]; r.extend(code(s.0)); r }).collect();
    let (y, held) = held_in(&ok.iter().map(|s| s.1).collect::<Vec<_>>());
    let beta = fit(&rows, &y)?;
    let mean = y.iter().fold(0.0, |a, v| a + v) / y.len() as f64;
    let ss = or(y.iter().fold(0.0, |a, v| a + sq(v - mean)), 1.0);
    let pred = |row: &[f64], b: &[f64]| row.iter().zip(b).fold(0.0, |a, (v, b)| a + v * b);
    let left = |rows: &[Vec<f64>], b: &[f64]| 1.0 - rows.iter().zip(&y).fold(0.0, |a, (row, y)| a + sq(y - pred(row, b))) / ss;
    let ranked = |b: &[f64]| { let mut e: Vec<Effect> = (0..d).map(|j| Effect { index: j, effect: 2.0 * b[j + 1] }).collect(); e.sort_by(|a, b| by(b.effect.abs(), a.effect.abs())); e };
    let mut r2 = left(&rows, &beta);
    let mut effects = ranked(&beta);
    let top: Vec<usize> = effects.iter().take(top_for.min(d)).map(|e| e.index).collect();
    let pairs: Vec<(usize, usize)> = (0..top.len()).flat_map(|a| (a + 1..top.len()).map(move |b| (a, b))).map(|(a, b)| (top[a], top[b])).collect();
    let mut interactions = vec![];
    if !pairs.is_empty() && ok.len() > d + 1 + pairs.len() + 2 {
        let rows2: Vec<Vec<f64>> = ok.iter().map(|s| { let c = code(s.0); let mut r = vec![1.0]; r.extend(&c); r.extend(pairs.iter().map(|&(a, b)| c[a] * c[b])); r }).collect();
        if let Some(b2) = fit(&rows2, &y) {
            interactions = pairs.iter().enumerate().map(|(k, &(a, b))| Interaction { a, b, effect: 2.0 * b2[d + 1 + k] }).collect::<Vec<_>>();
            interactions.sort_by(|p, q| by(q.effect.abs(), p.effect.abs()));
            effects = ranked(&b2);
            r2 = max(r2, left(&rows2, &b2));
        }
    }
    Some(Sensitivity { effects, interactions, r2: max(0.0, min(1.0, r2)), samples: ok.len(), held })
}
/// The values with those far outside the rest held at the edge: 8 spreads from the median (the spread from the median's
/// typical distance, else the middle 80 %'s width); how many were.
pub fn held_in(y: &[f64]) -> (Vec<f64>, usize) {
    let mut s = y.to_vec();
    s.sort_by(|a, b| by(*a, *b));
    let at = |q: f64| s[min((q * (s.len() - 1) as f64).round(), (s.len() - 1) as f64) as usize];
    let med = at(0.5);
    let mut d: Vec<f64> = y.iter().map(|v| (v - med).abs()).collect();
    d.sort_by(|a, b| by(*a, *b));
    let mad = 1.4826 * d[d.len() / 2];
    let spread = if mad > 0.0 { mad } else { (at(0.9) - at(0.1)) / 2.56 };
    if !(spread > 0.0) { return (y.to_vec(), 0); }
    let (lo, hi) = (med - 8.0 * spread, med + 8.0 * spread);
    let mut n = 0;
    (y.iter().map(|&v| if v < lo { n += 1; lo } else if v > hi { n += 1; hi } else { v }).collect(), n)
}

fn matern52(r: f64, l: f64) -> f64 { let s = (sqrt(5.0) * r) / l; (1.0 + s + (s * s) / 3.0) * exp(-s) }
fn cholesky(a: &[Vec<f64>]) -> Option<Vec<Vec<f64>>> {
    let n = a.len();
    let mut l = vec![vec![0.0; n]; n];
    for i in 0..n { for j in 0..=i {
        let mut s = a[i][j];
        for k in 0..j { s -= l[i][k] * l[j][k]; }
        if i == j { if !(s > 0.0) { return None; } l[i][i] = sqrt(s); } else { l[i][j] = s / l[j][j]; }
    } }
    Some(l)
}
fn solve_l(l: &[Vec<f64>], b: &[f64]) -> Vec<f64> { let n = b.len(); let mut x = vec![0.0; n]; for i in 0..n { let mut s = b[i]; for k in 0..i { s -= l[i][k] * x[k]; } x[i] = s / l[i][i]; } x }
fn solve_lt(l: &[Vec<f64>], b: &[f64]) -> Vec<f64> { let n = b.len(); let mut x = vec![0.0; n]; for i in (0..n).rev() { let mut s = b[i]; for k in i + 1..n { s -= l[k][i] * x[k]; } x[i] = s / l[i][i]; } x }
fn dist(a: &[f64], b: &[f64]) -> f64 { sqrt(a.iter().zip(b).fold(0.0, |s, (v, b)| s + sq(v - b))) }
fn norm_pdf(z: f64) -> f64 { exp(-0.5 * z * z) / sqrt(2.0 * PI) }
fn norm_cdf(z: f64) -> f64 { 0.5 * (1.0 + erf(z / std::f64::consts::SQRT_2)) }
fn erf(x: f64) -> f64 {
    let (s, x) = (sign(x), x.abs());
    let t = 1.0 / (1.0 + 0.3275911 * x);
    s * (1.0 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * exp(-x * x))
}
fn unit(v: f64) -> f64 { min(1.0, max(0.0, v)) }
struct Model<'a> { xs: &'a [Vec<f64>], l: f64, chol: Vec<Vec<f64>>, alpha: Vec<f64>, yn: Vec<f64> }
const NOISE: f64 = 1e-4;
impl Model<'_> {
    fn predict(&self, x: &[f64]) -> (f64, f64) {
        let k: Vec<f64> = self.xs.iter().map(|a| matern52(dist(a, x), self.l)).collect();
        let mu = k.iter().zip(&self.alpha).fold(0.0, |a, (v, b)| a + v * b);
        let v = solve_l(&self.chol, &k);
        (mu, sqrt(max(1e-12, 1.0 + NOISE - v.iter().fold(0.0, |a, q| a + q * q))))
    }
}
/// A search for costly functions: a smooth model of what was tried says where to try next. All numbers 0–1.
pub struct BayesOpt { pub dim: usize, pub xs: Vec<Vec<f64>>, pub ys: Vec<f64>, rand: Rng, initial: Vec<Vec<f64>>, served: usize }
impl BayesOpt {
    pub fn new(dim: usize, seed: u32) -> BayesOpt {
        let mut rand = Rng::new(seed);
        let initial = latin_hypercube((2 * dim + 2).min(12).max(4), dim, &mut rand);
        BayesOpt { dim, xs: vec![], ys: vec![], rand, initial, served: 0 }
    }
    pub fn observe(&mut self, x: &[f64], y: f64) {
        self.xs.push(x.iter().map(|&v| unit(v)).collect());
        let worst = self.ys.iter().filter(|y| y.is_finite()).fold(None, |m: Option<f64>, &y| Some(m.map_or(y, |m| max(m, y))));
        self.ys.push(if y.is_finite() { y } else { worst.map_or(1e6, |w| w * 1.5 + 1.0) });
    }
    fn random(&mut self) -> Vec<f64> { (0..self.dim).map(|_| self.rand.next()).collect() }
    pub fn suggest(&mut self) -> Vec<f64> {
        if self.served < self.initial.len() { self.served += 1; return self.initial[self.served - 1].clone(); }
        let mut rand = self.rand.clone();
        let Some(best) = self.search(&mut rand) else { return self.random() };
        self.rand = rand;
        best
    }
    fn search(&self, rand: &mut Rng) -> Option<Vec<f64>> {
        let model = self.model()?;
        let y_best = model.yn.iter().fold(INF, |a, &b| min(a, b));
        let ei = |x: &[f64]| {
            let (mu, sd) = model.predict(x);
            if sd < 1e-9 { return 0.0; }
            let z = (y_best - mu - 0.01) / sd;
            (y_best - mu - 0.01) * norm_cdf(z) + sd * norm_pdf(z)
        };
        let mut cands: Vec<Vec<f64>> = (0..1500).map(|_| (0..self.dim).map(|_| rand.next()).collect()).collect();
        let mut order: Vec<usize> = (0..self.ys.len()).collect();
        order.sort_by(|&a, &b| by(self.ys[a], self.ys[b]));
        for &i in order.iter().take(5) { for _ in 0..60 { cands.push(self.xs[i].iter().map(|v| unit(v + (rand.next() - 0.5) * 0.2)).collect()); } }
        let (mut best_x, mut best_e) = (cands[0].clone(), -INF);
        for c in cands { let e = ei(&c); if e > best_e { best_e = e; best_x = c; } }
        let mut step = 0.05;
        for _ in 0..30 {
            let c: Vec<f64> = best_x.iter().map(|v| unit(v + (rand.next() - 0.5) * 2.0 * step)).collect();
            let e = ei(&c);
            if e > best_e { best_e = e; best_x = c; } else { step *= 0.9; }
        }
        Some(best_x)
    }
    /// Several to try at the same time.
    pub fn suggest_batch(&mut self, q: usize) -> Vec<Vec<f64>> {
        let mut out = vec![];
        let lie = if self.ys.is_empty() { 0.0 } else { self.ys.iter().fold(INF, |a, &b| min(a, b)) };
        for _ in 0..q.max(1) {
            let u = self.suggest();
            self.xs.push(u.iter().map(|&v| unit(v)).collect()); self.ys.push(lie);
            out.push(u);
        }
        self.xs.truncate(self.xs.len() - out.len()); self.ys.truncate(self.ys.len() - out.len());
        out
    }
    fn model(&self) -> Option<Model<'_>> {
        let n = self.xs.len();
        let mean = self.ys.iter().fold(0.0, |a, v| a + v) / n as f64;
        let sd = or(sqrt(self.ys.iter().fold(0.0, |a, v| a + sq(v - mean)) / n as f64), 1.0);
        let yn: Vec<f64> = self.ys.iter().map(|v| (v - mean) / sd).collect();
        let mut best: Option<(f64, f64, Vec<Vec<f64>>, Vec<f64>)> = None;
        for f in [0.08, 0.12, 0.18, 0.27, 0.4, 0.6, 0.9, 1.3] {
            let l = f * sqrt(self.dim as f64);
            let k: Vec<Vec<f64>> = self.xs.iter().enumerate().map(|(i, a)| self.xs.iter().enumerate().map(|(j, b)| matern52(dist(a, b), l) + if i == j { NOISE } else { 0.0 }).collect()).collect();
            let Some(c) = cholesky(&k) else { continue };
            let alpha = solve_lt(&c, &solve_l(&c, &yn));
            let ll = -0.5 * yn.iter().zip(&alpha).fold(0.0, |a, (v, b)| a + v * b) - c.iter().enumerate().fold(0.0, |a, (i, row)| a + log(row[i]));
            if best.as_ref().is_none_or(|b| ll > b.0) { best = Some((ll, l, c, alpha)); }
        }
        best.map(|(_, l, chol, alpha)| Model { xs: &self.xs, l, chol, alpha, yn })
    }
}

#[cfg(test)]
mod held_tests {
    use super::*;
    /// X10: one sample far outside the rest doesn't swamp the fit: it is held at the edge.
    #[test]
    fn an_extreme_sample_is_held() {
        let mut y: Vec<f64> = (0..73).map(|i| 1.0 + 0.01 * f64::from(i % 10)).collect();
        y.push(8.1e83);
        let (h, n) = held_in(&y);
        assert_eq!(n, 1);
        assert!(h[73] < 2.0, "{}", h[73]);
        assert_eq!(&h[..73], &y[..73]);
        assert_eq!(held_in(&[1.0, 1.0, 1.0]).1, 0);
    }
}
