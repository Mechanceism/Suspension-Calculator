//! Gauss-Legendre nodes with a cosine map (for integrands with square-root ends), and bisection.
use crate::jsm::*;
use std::sync::OnceLock;

pub fn gauss_legendre(n: usize) -> (Vec<f64>, Vec<f64>) {
    let nf = n as f64;
    let (mut x, mut w) = (vec![0.0; n], vec![0.0; n]);
    for i in 0..(n + 1) / 2 {
        let mut z = cos((PI * (i as f64 + 0.75)) / (nf + 0.5));
        let mut dp = 0.0;
        for _ in 0..100 {
            let (mut p0, mut p1) = (1.0, z);
            for k in 2..=n {
                let k = k as f64;
                let p2 = ((2.0 * k - 1.0) * z * p1 - (k - 1.0) * p0) / k;
                p0 = p1; p1 = p2;
            }
            dp = (nf * (z * p1 - p0)) / (z * z - 1.0);
            let dz = p1 / dp;
            z -= dz;
            if dz.abs() < 1e-15 { break; }
        }
        x[i] = -z; x[n - 1 - i] = z;
        let v = 2.0 / ((1.0 - z * z) * dp * dp);
        w[i] = v; w[n - 1 - i] = v;
    }
    (x, w)
}
pub struct CosMap { pub theta: Vec<f64>, pub w: Vec<f64>, pub c: Vec<f64>, pub k: Vec<f64> }
pub fn cos_map() -> &'static CosMap {
    static M: OnceLock<CosMap> = OnceLock::new();
    M.get_or_init(|| {
        let (x, w) = gauss_legendre(24);
        let theta: Vec<f64> = x.iter().map(|x| (PI / 2.0) * (x + 1.0)).collect();
        let c = theta.iter().map(|&t| 1.0 - cos(t)).collect();
        let k = theta.iter().zip(&w).map(|(&t, &w)| sin(t) * (PI / 2.0) * w).collect();
        CosMap { theta, w, c, k }
    })
}
pub fn integrate_cosine_map(a: f64, b: f64, f: impl Fn(f64) -> f64) -> f64 {
    if !(b > a) { return 0.0; }
    let m = cos_map();
    let half = (b - a) / 2.0;
    let mut sum = 0.0;
    for i in 0..m.theta.len() {
        let s = a + half * (1.0 - cos(m.theta[i]));
        let jac = half * sin(m.theta[i]) * (PI / 2.0) * m.w[i];
        sum += f(s) * jac;
    }
    sum
}
pub fn bisect(mut f: impl FnMut(f64) -> f64, mut a: f64, mut b: f64, tol: f64) -> f64 {
    let mut fa = f(a);
    let mut i = 0;
    while i < 200 && b - a > tol {
        let m = 0.5 * (a + b);
        let fm = f(m);
        if fm == 0.0 { return m; }
        if (fa < 0.0) == (fm < 0.0) { a = m; fa = fm; } else { b = m; }
        i += 1;
    }
    0.5 * (a + b)
}
