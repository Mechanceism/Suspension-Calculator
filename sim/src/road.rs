//! Rough roads, bumps and potholes: the road's height over its smooth shape.
use crate::jsm::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

/// A rough surface from a seed (so the same every time): the highest bump (mm), the size of the bumps (m), the share covered.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoughSurface { pub seed: f64, pub max_height: f64, pub scale: f64, pub coverage: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum FeatureKind { Bump, Pothole }
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Side { Left, Right, #[default] Both }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct RoadFeature { pub kind: FeatureKind, pub at: f64, pub length: f64, pub height: f64, #[serde(default)] pub side: Side }
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RoadSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rough: Option<RoughSurface>,
    #[serde(default)] pub features: Vec<RoadFeature>,
}

/// JavaScript's `| 0`: whole numbers wrapped to 32 bits.
#[inline(always)]
fn to_int32(x: f64) -> i32 {
    if x.abs() < 9e18 { return x as i64 as i32; }
    if !x.is_finite() { return 0; }
    let m = x.trunc() % 4294967296.0;
    (if m < 0.0 { m + 4294967296.0 } else { m }) as u32 as i32
}
#[inline(always)]
fn hash(ix: f64, iy: f64, seed: f64) -> f64 {
    let h = to_int32(ix * 374761393.0 + iy * 668265263.0 + seed * 2246822519.0) as u32;
    let mut h = (h ^ (h >> 13)).wrapping_mul(1274126177);
    h ^= h >> 16;
    h as f64 / 4294967296.0
}
#[inline(always)] fn smooth(t: f64) -> f64 { t * t * (3.0 - 2.0 * t) }
#[inline]
fn value_noise(x: f64, y: f64, seed: f64) -> f64 {
    let (ix, iy) = (x.floor(), y.floor());
    let (fx, fy) = (smooth(x - ix), smooth(y - iy));
    let v = |i: f64, j: f64| hash(ix + i, iy + j, seed) * 2.0 - 1.0;
    let v00 = v(0.0, 0.0);
    let a = v00 + (v(1.0, 0.0) - v00) * fx;
    let v01 = v(0.0, 1.0);
    let b = v01 + (v(1.0, 1.0) - v01) * fx;
    a + (b - a) * fy
}
pub fn rough_height(r: &RoughSurface, s: f64, y: f64) -> f64 {
    if !(r.max_height > 0.0) || !(r.scale > 0.0) { return 0.0; }
    let (x, z) = (s / r.scale, y / r.scale);
    let (mut sum, mut amp, mut norm, mut f) = (0.0, 1.0, 0.0, 1.0);
    for o in 0..3 {
        sum += amp * value_noise(x * f, z * f, r.seed + o as f64 * 101.0);
        norm += amp; amp *= 0.5; f *= 2.0;
    }
    let base = sum / norm / 0.6;
    let cov = min(1.0, max(0.0, r.coverage));
    let mask = if cov >= 0.999 { 1.0 } else { min(1.0, max(0.0, ((value_noise(x / 4.0, z / 4.0, r.seed + 977.0) * 0.5 + 0.5) - (1.0 - cov)) / 0.15)) };
    max(-1.0, min(1.0, base)) * r.max_height * mask
}
pub fn feature_height(fs: &[RoadFeature], s: f64, y: f64) -> f64 {
    let mut h = 0.0;
    for f in fs {
        if !(f.length > 0.0) || s < f.at || s > f.at + f.length { continue; }
        if f.side == Side::Left && y < 0.0 { continue; }
        if f.side == Side::Right && y > 0.0 { continue; }
        let u = (s - f.at) / f.length;
        h += (if f.kind == FeatureKind::Bump { 1.0 } else { -1.0 }) * f.height * (1.0 - cos(2.0 * PI * u)) / 2.0;
    }
    h
}
/// The road's height over its smooth shape (mm) at `s` m along and `y` m left of the middle.
pub fn road_height(r: &RoadSpec, s: f64, y: f64) -> f64 {
    (match &r.rough { Some(g) => rough_height(g, s, y), None => 0.0 }) + feature_height(&r.features, s, y)
}
pub fn wheel_heights(r: &RoadSpec, s: f64, wheelbase: f64, half_track: f64) -> [f64; 4] {
    let rear = s - wheelbase;
    let at = |ss: f64, y: f64| if ss < 0.0 { 0.0 } else { road_height(r, ss, y) };
    let mut h = [0.0; 4];
    h[FL] = at(s, half_track); h[FR] = at(s, -half_track); h[RL] = at(rear, half_track); h[RR] = at(rear, -half_track);
    h
}
/// Where the road lifts, drops and twists the car the most (m along).
pub fn worst_road_spots(r: &RoadSpec, length: f64, wheelbase: f64, half_track: f64) -> Vec<f64> {
    if r.rough.is_none() && r.features.is_empty() { return vec![]; }
    let mut best = [(0.0, 0.0); 3];
    let mut s = 0.0;
    while s <= length + wheelbase {
        let h = wheel_heights(r, s, wheelbase, half_track);
        let up = h.iter().fold(-INF, |a, &b| max(a, b));
        let down = -h.iter().fold(INF, |a, &b| min(a, b));
        let warp = ((h[FL] + h[RR]) - (h[FR] + h[RL])).abs();
        for (b, v) in best.iter_mut().zip([up, down, warp]) { if v > b.1 { *b = (s, v); } }
        s += 0.1;
    }
    let mut out: Vec<f64> = vec![];
    for (s, v) in best { if v > 0.5 { let x: f64 = fixed(s, 1).parse().unwrap(); if !out.contains(&x) { out.push(x); } } }
    out
}
