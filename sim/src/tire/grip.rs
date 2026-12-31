//! Grip from the pressure over the contact patch (its area and how evenly it's loaded).
use super::geometry::*;
use crate::jsm::*;
use crate::m3::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GripModel { pub mu_ref: f64, pub p_ref: f64, pub sensitivity: f64, pub carcass_share: f64 }
pub const DEFAULT_GRIP: GripModel = GripModel { mu_ref: 1.0, p_ref: 100.0, sensitivity: 0.2, carcass_share: 0.5 };
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PatchGrip { pub area: f64, pub capacity: f64, pub mu: f64, pub p_mean: f64, pub p_max: f64, pub pressure_center_s: f64 }
pub fn patch_grip(center: Vec3, spin: Vec3, ground: Vec3, normal: Vec3, p: &TireProfile, load: f64, m: &GripModel) -> PatchGrip {
    let (ns, nt) = (if p.dual().is_some() { 64 } else { 32 }, 12);
    if !(load > 0.0) { return PatchGrip::default(); }
    let (a, n) = (normalize(spin), normalize(normal));
    let sin_g = dot(n, a);
    let cos_g = sqrt(max(1e-12, 1.0 - sin_g * sin_g));
    let h0 = dot(n, add(center, scale(ground, -1.0)));
    let local = local_patch(p, h0, sin_g, true);
    if !local.in_contact { return PatchGrip::default(); }
    let ds = (local.s_max - local.s_min) / ns as f64;
    // Every cell: its area, how far the tire is squashed there, how far off the middle.
    let mut cells: Vec<(f64, f64, f64)> = Vec::with_capacity(ns * nt);
    for i in 0..ns {
        let s = local.s_min + (i as f64 + 0.5) * ds;
        let r = slice_radius(p, s);
        let d = (h0 + s * sin_g) / cos_g;
        if !(r > d) { continue; }
        let half = sqrt(r * r - d * d);
        for j in 0..nt {
            let v = -half + ((j as f64 + 0.5) * 2.0 * half) / nt as f64;
            cells.push((((2.0 * half) / nt as f64) * ds / cos_g, max(0.0, (sqrt(max(0.0, r * r - v * v)) - d) * cos_g), s));
        }
    }
    let area = cells.iter().fold(0.0, |x, c| x + c.0);
    if !(area > 0.0) { return PatchGrip::default(); }
    let da = cells.iter().fold(0.0, |x, c| x + c.1 * c.0);
    let beta = if da > 0.0 { min(1.0, max(0.0, m.carcass_share)) } else { 0.0 };
    let (mut capacity, mut p_max, mut ps) = (0.0, 0.0, 0.0);
    let p_ref = m.p_ref / 1000.0;
    for &(w, delta, s) in &cells {
        let pr = (1.0 - beta) * (load / area) + if beta > 0.0 { (beta * load * delta) / da } else { 0.0 };
        if pr <= 0.0 { continue; }
        capacity += m.mu_ref * pow(pr / p_ref, -m.sensitivity) * pr * w;
        p_max = max(p_max, pr);
        ps += pr * w * s;
    }
    PatchGrip { area, capacity, mu: capacity / load, p_mean: (load / area) * 1000.0, p_max: p_max * 1000.0, pressure_center_s: ps / load }
}
