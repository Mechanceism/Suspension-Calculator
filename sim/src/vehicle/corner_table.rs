//! A corner's movement against its wheel's travel, in a table with smooth curves between its rows.
use crate::jsm::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CornerSampleAt {
    pub wc: Vec3, pub cp: Vec3, pub axis: Vec3, pub l: f64, pub ex: Vec3,
    /// Per mm of travel: the wheel center, the contact point, the contact point as a part of the wheel, the damper's length, the extra point.
    pub dwc: Vec3, pub dcp: Vec3, pub dcpm: Vec3, pub dl: f64, pub dex: Vec3,
}
/// The channels: wheel center 0–2, contact 3–5, spin axis 6–8, damper length 9, extra point 10–12, the contact's movement as a part of the wheel 13–15.
pub const K: usize = 16;
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CornerTable { pub lo: f64, pub hi: f64, pub step: f64, pub n: usize, pub data: Vec<f64> }
#[inline(always)]
fn row_at(d: &[f64], n: usize, j: isize, k: usize) -> f64 {
    if j < 0 { return 2.0 * d[k] - d[(if n > 1 { 1 } else { 0 }) * K + k]; }
    if j as usize > n - 1 { return 2.0 * d[(n - 1) * K + k] - d[n.saturating_sub(2) * K + k]; }
    d[j as usize * K + k]
}
pub fn normalize(v: Vec3) -> Vec3 {
    let len = sqrt(v.x * v.x + v.y * v.y + v.z * v.z);
    let il = 1.0 / len;
    vec3(v.x * il, v.y * il, v.z * il)
}
impl CornerTable {
    #[inline(always)]
    fn place(&self, q: f64) -> (usize, f64) {
        let f = (min(self.hi, max(self.lo, q)) - self.lo) / self.step;
        let i = min(self.n as f64 - 2.0, max(0.0, f.floor()));
        (max(0.0, i) as usize, f - i)
    }
    #[inline(always)]
    fn curve(&self, i: usize, k: usize, inside: bool) -> (f64, f64, f64, f64) {
        let d = &self.data; let o = i * K; let ii = i as isize;
        let (p0, p1, p2, p3) = if inside { (d[o - K + k], d[o + k], d[o + K + k], d[o + 2 * K + k]) } else { (row_at(d, self.n, ii - 1, k), row_at(d, self.n, ii, k), row_at(d, self.n, ii + 1, k), row_at(d, self.n, ii + 2, k)) };
        (2.0 * p1, -p0 + p2, 2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3, -p0 + 3.0 * p1 - 3.0 * p2 + p3)
    }
    fn fill(&self, q: f64) -> ([f64; K], [f64; K]) {
        let (i, t) = self.place(q);
        let (t2, t3) = (t * t, t * t * t);
        let inside = i >= 1 && i + 2 <= self.n - 1;
        let (mut val, mut der) = ([0.0; K], [0.0; K]);
        for k in 0..K {
            let (p, a1, a2, a3) = self.curve(i, k, inside);
            val[k] = 0.5 * (p + a1 * t + a2 * t2 + a3 * t3);
            der[k] = (0.5 * (a1 + 2.0 * a2 * t + 3.0 * a3 * t2)) / self.step;
        }
        (val, der)
    }
    pub fn at(&self, q: f64) -> CornerSampleAt {
        let (v, d) = self.fill(q);
        let g = |a: &[f64; K], k: usize| vec3(a[k], a[k + 1], a[k + 2]);
        CornerSampleAt { wc: g(&v, 0), cp: g(&v, 3), axis: normalize(g(&v, 6)), l: v[9], ex: g(&v, 10), dwc: g(&d, 0), dcp: g(&d, 3), dcpm: g(&v, 13), dl: d[9], dex: g(&d, 10) }
    }
    pub fn wc_at(&self, q: f64) -> Vec3 {
        let (i, t) = self.place(q);
        let (t2, t3) = (t * t, t * t * t);
        let inside = i >= 1 && i + 2 <= self.n - 1;
        let v = |k| { let (p, a1, a2, a3) = self.curve(i, k, inside); 0.5 * (p + a1 * t + a2 * t2 + a3 * t3) };
        vec3(v(0), v(1), v(2))
    }
    /// The channels a drive needs, into its own arrays.
    #[inline(always)]
    pub fn read(&self, q: f64, wc_only: bool, val: &mut [f64; K], der: &mut [f64; K]) {
        let (i, t) = self.place(q);
        let (t2, t3) = (t * t, t * t * t);
        let inside = i >= 1 && i + 2 <= self.n - 1;
        if inside {
            // Bounds checked once.
            let d: &[f64; 4 * K] = self.data[(i - 1) * K..(i + 3) * K].try_into().unwrap();
            let mut go = |k: usize, slope: bool| {
                let (p0, p1, p2, p3) = (d[k], d[K + k], d[2 * K + k], d[3 * K + k]);
                let (a1, a2, a3) = (-p0 + p2, 2.0 * p0 - 5.0 * p1 + 4.0 * p2 - p3, -p0 + 3.0 * p1 - 3.0 * p2 + p3);
                val[k] = 0.5 * (2.0 * p1 + a1 * t + a2 * t2 + a3 * t3);
                if slope { der[k] = (0.5 * (a1 + 2.0 * a2 * t + 3.0 * a3 * t2)) / self.step; }
            };
            if wc_only { go(0, false); go(1, false); go(2, false); return; }
            for k in [0, 1, 2, 9, 11] { go(k, true); }
            for k in [6, 7, 8, 13, 14, 15] { go(k, false); }
            return;
        }
        let mut go = |k: usize, slope: bool| {
            let (p, a1, a2, a3) = self.curve(i, k, false);
            val[k] = 0.5 * (p + a1 * t + a2 * t2 + a3 * t3);
            if slope { der[k] = (0.5 * (a1 + 2.0 * a2 * t + 3.0 * a3 * t2)) / self.step; }
        };
        if wc_only { go(0, false); go(1, false); go(2, false); return; }
        for k in [0, 1, 2, 9, 11] { go(k, true); }
        for k in [6, 7, 8, 13, 14, 15] { go(k, false); }
    }
}
