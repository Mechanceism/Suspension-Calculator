//! Shimmy: whether the steered wheels' wobble about their steering axes dies out.
use crate::jsm::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Hands { pub stiffness: f64, pub damping: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShimmyAxle { pub inertia: f64, pub stiffness: f64, pub damping: f64, pub height: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShimmyParams {
    pub trail: f64, pub pneumatic_trail: f64, pub relaxation: f64, pub cornering: f64, pub knuckle_inertia: f64, pub wheel_inertia: f64, pub stiffness: f64, pub free_play: f64, pub damper: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub hands: Option<Hands>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub kingpin_offset: Option<f64>,
    pub spin_inertia: f64, pub radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub axle: Option<ShimmyAxle>,
}
/// What worn parts do: free play (rad), the share of the stiffness and of the damping left.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Wear { pub free_play: f64, pub stiffness: f64, pub damper: f64 }
pub fn dead_zone_gain(b: f64, a: f64) -> f64 {
    if !(b > 0.0) { return 1.0; }
    if a <= b { return 0.0; }
    let r = b / a;
    1.0 - (2.0 / PI) * (asin(r) + r * sqrt(1.0 - r * r))
}
pub fn worn_params(p: &ShimmyParams, w: &Wear) -> ShimmyParams {
    ShimmyParams { free_play: w.free_play, stiffness: p.stiffness * w.stiffness * dead_zone_gain(w.free_play, 2.0 * w.free_play), damper: p.damper * w.damper, ..*p }
}
const N: usize = 7;
type Mat = [[f64; N]; N];
/// The wobble's equations at a speed, and how many there are.
pub fn shimmy_matrix(p: &ShimmyParams, u: f64) -> (Mat, usize) {
    let mut a = [[0.0; N]; N];
    let uu = max(u, 0.1);
    let (e, tp, c, s) = (p.trail, p.pneumatic_trail, p.cornering, max(p.relaxation, 1e-3));
    let g = (2.0 * p.spin_inertia * uu) / max(p.radius, 1e-3);
    let (ik, it) = (max(p.knuckle_inertia, 1e-6), max(p.wheel_inertia, 1e-6));
    let (ch, kh) = p.hands.map_or((0.0, 0.0), |h| (h.stiffness, h.damping));
    a[0][1] = 1.0;
    a[1][0] = -p.stiffness / ik; a[1][1] = -p.damper / ik; a[1][2] = p.stiffness / ik; a[1][4] = -(e + tp) / ik;
    a[2][3] = 1.0;
    a[3][0] = p.stiffness / it; a[3][2] = -(p.stiffness + ch) / it; a[3][3] = -kh / it;
    let k = uu / s;
    a[4][4] = -k; a[4][0] = k * c; a[4][1] = (k * c * e) / uu;
    if let Some(ax) = &p.axle {
        let i_f = max(ax.inertia, 1e-6);
        a[1][6] = g / ik;
        a[4][6] = -(k * c * ax.height) / uu;
        a[5][6] = 1.0;
        a[6][5] = -ax.stiffness / i_f; a[6][6] = -ax.damping / i_f; a[6][4] = ax.height / i_f; a[6][1] = -g / i_f;
    }
    (a, if p.axle.is_some() { 7 } else { 5 })
}
type Cx = (f64, f64);
/// The eigenvalues (real, imaginary) of the first `n` rows and columns.
pub fn eigenvalues(m: &Mat, n: usize) -> Vec<Cx> {
    let mut w0 = 1e-9;
    for r in &m[..n] { for v in &r[..n] { w0 = max(w0, v.abs()); } }
    let mut a = [[0.0; N]; N];
    for i in 0..n { for j in 0..n { a[i][j] = m[i][j] / w0; } }
    let mut c = [0.0; N + 1];
    c[0] = 1.0;
    let mut mk = [[0.0; N]; N];
    for k in 1..=n {
        let prev = mk;
        for i in 0..n { for j in 0..n {
            let mut sum = 0.0;
            for q in 0..n { sum += a[i][q] * prev[q][j]; }
            mk[i][j] = sum + if i == j { c[k - 1] } else { 0.0 };
        } }
        let mut tr = 0.0;
        for i in 0..n { for q in 0..n { tr += a[i][q] * mk[q][i]; } }
        c[k] = -tr / k as f64;
    }
    let ev = |z: Cx| {
        let (mut p, mut dp): (Cx, Cx) = ((1.0, 0.0), (0.0, 0.0));
        for &ck in &c[1..=n] {
            dp = (dp.0 * z.0 - dp.1 * z.1 + p.0, dp.0 * z.1 + dp.1 * z.0 + p.1);
            p = (p.0 * z.0 - p.1 * z.1 + ck, p.0 * z.1 + p.1 * z.0);
        }
        (p, dp)
    };
    let div = |a: Cx, b: Cx| -> Cx { let d = or(b.0 * b.0 + b.1 * b.1, 1e-300); ((a.0 * b.0 + a.1 * b.1) / d, (a.1 * b.0 - a.0 * b.1) / d) };
    let r = 1.0 + c[1..=n].iter().fold(-INF, |m, x| max(m, x.abs()));
    let mut z: Vec<Cx> = (0..n).map(|k| { let th = (2.0 * PI * k as f64) / n as f64 + 0.4; (r * 0.9 * cos(th), r * 0.9 * sin(th)) }).collect();
    for _ in 0..500 {
        let mut moved = 0.0;
        let next = z.iter().enumerate().map(|(i, &zi)| {
            let (p, dp) = ev(zi);
            let ratio = div(p, dp);
            let mut s: Cx = (0.0, 0.0);
            for (j, zj) in z.iter().enumerate() { if j != i { let d = div((1.0, 0.0), (zi.0 - zj.0, zi.1 - zj.1)); s = (s.0 + d.0, s.1 + d.1); } }
            let w = div(ratio, (1.0 - (ratio.0 * s.0 - ratio.1 * s.1), -(ratio.0 * s.1 + ratio.1 * s.0)));
            moved = max(moved, hypot2(w.0, w.1));
            (zi.0 - w.0, zi.1 - w.1)
        }).collect();
        z = next;
        if moved < 1e-13 * r { break; }
    }
    z.iter().map(|v| (v.0 * w0, v.1 * w0)).collect()
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct ShimmyAt { pub speed: f64, pub zeta: f64, pub frequency: f64 }
pub const SHIMMY_MIN_HZ: f64 = 3.0;
/// The least damped wobble at a speed.
pub fn shimmy_at(p: &ShimmyParams, u: f64) -> ShimmyAt {
    let (mut zeta, mut frequency) = (INF, 0.0);
    let (m, n) = shimmy_matrix(p, u);
    for l in eigenvalues(&m, n) {
        let f = l.1.abs() / (2.0 * PI);
        if f < SHIMMY_MIN_HZ { continue; }
        let z = -l.0 / hypot2(l.0, l.1);
        if z < zeta { zeta = z; frequency = f; }
    }
    ShimmyAt { speed: u, zeta: if zeta.is_finite() { zeta } else { 1.0 }, frequency }
}
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ShimmyScan { pub points: Vec<ShimmyAt>, pub min_zeta: f64, pub worst_speed: f64, pub onset: Option<f64> }
pub fn shimmy_scan(p: &ShimmyParams, to: f64, from: f64, steps: usize) -> ShimmyScan {
    let points: Vec<ShimmyAt> = (0..=steps).map(|i| shimmy_at(p, from + ((to - from) * i as f64) / steps as f64)).collect();
    let mut worst = points[0];
    for q in &points { if q.zeta < worst.zeta { worst = *q; } }
    ShimmyScan { min_zeta: worst.zeta, worst_speed: worst.speed, onset: points.iter().find(|q| q.zeta < 0.0).map(|q| q.speed), points }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct ShimmyKick { pub shimmies: bool, pub early: f64, pub late: f64, pub ratio: f64 }
/// The front wheels knocked once: whether they keep wobbling. `imbalance`: a wheel out of balance (N·m).
pub fn shimmy_kick(p: &ShimmyParams, u: f64, imbalance: f64) -> ShimmyKick {
    const T: f64 = 3.0; const DT: f64 = 1e-3;
    let (lin, n) = shimmy_matrix(&ShimmyParams { stiffness: 0.0, ..*p }, u);
    let (ik, it) = (max(p.knuckle_inertia, 1e-6), max(p.wheel_inertia, 1e-6));
    let b = max(0.0, p.free_play);
    let spring = |d: f64| p.stiffness * if d.abs() <= b { 0.0 } else { d - sign(d) * b };
    let omega = max(u, 0.1) / max(p.radius, 1e-3);
    let f = |t: f64, x: &[f64; N]| {
        let mut dx = [0.0; N];
        for i in 0..n { let mut a = 0.0; for j in 0..n { a += lin[i][j] * x[j]; } dx[i] = a; }
        let ts = spring(x[0] - x[2]);
        dx[1] = dx[1] - ts / ik + (imbalance * sin(omega * t)) / ik;
        dx[3] += ts / it;
        dx
    };
    let mut x = [0.0; N];
    x[1] = 1.0;
    let (mut early, mut late) = (0.0, 0.0);
    let at = |x: &[f64; N], h: f64, k: &[f64; N]| { let mut o = [0.0; N]; for j in 0..n { o[j] = x[j] + h * k[j]; } o };
    for i in 0..round(T / DT) as usize {
        let t = i as f64 * DT;
        let k1 = f(t, &x);
        let k2 = f(t + DT / 2.0, &at(&x, DT / 2.0, &k1));
        let k3 = f(t + DT / 2.0, &at(&x, DT / 2.0, &k2));
        let k4 = f(t + DT, &at(&x, DT, &k3));
        for j in 0..n { x[j] += (DT / 6.0) * (k1[j] + 2.0 * k2[j] + 2.0 * k3[j] + k4[j]); }
        if !x[..n].iter().all(|v| v.is_finite()) || x[0].abs() > 1.0 { return ShimmyKick { shimmies: true, early, late: INF, ratio: INF }; }
        let a = x[0].abs() * (180.0 / PI);
        if t >= 0.1 && t < 0.8 { early = max(early, a); }
        if t >= T - 1.0 { late = max(late, a); }
    }
    let ratio = if early > 0.0 { late / early } else { 0.0 };
    ShimmyKick { shimmies: ratio > 0.8 && late > max(1.5 * ((b * 180.0) / PI), 0.05), early, late, ratio }
}

#[cfg(test)]
mod tests {
    use super::*;
    fn of(rows: &[&[f64]]) -> Vec<Cx> { let mut m: Mat = [[0.0; N]; N]; for (i, r) in rows.iter().enumerate() { m[i][..r.len()].copy_from_slice(r); } eigenvalues(&m, rows.len()) }
    #[test]
    fn eigenvalues_of_small_matrices() {
        let e = of(&[&[0.0, 1.0], &[-4.0, -0.4]]);
        assert!(e.iter().all(|x| (x.0 + 0.2).abs() < 1e-9 && (x.1.abs() - (4.0f64 - 0.04).sqrt()).abs() < 1e-9));
        let mut d: Vec<f64> = of(&[&[-1.0, 0.0, 0.0], &[0.0, -2.0, 0.0], &[0.0, 0.0, 3.0]]).iter().map(|x| x.0).collect();
        d.sort_by(f64::total_cmp);
        for (a, b) in d.iter().zip([-2.0, -1.0, 3.0]) { assert!((a - b).abs() < 1e-8); }
    }
}
