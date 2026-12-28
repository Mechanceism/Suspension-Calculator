//! The brakes: what the hydraulics can do, the front share, the pedal's travel.
use crate::jsm::*;
use crate::v3::Ends;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrakeKind { #[default] Disc, Drum }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeAxle {
    #[serde(default)] pub kind: BrakeKind,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rotors: Option<f64>,
    pub mc_bore: f64, pub piston_diameter: f64, pub pistons_per_side: f64, pub pad_mu: f64, pub rotor_radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub wheel_cylinder: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub drum_radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub brake_factor: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub fade_sensitivity: Option<f64>,
}
pub fn area(d: f64) -> f64 { (PI / 4.0) * d * d }
/// The torque (N·mm) of one wheel's brake at a pressure (MPa).
pub fn wheel_torque(a: &BrakeAxle, p: f64) -> f64 {
    if a.kind == BrakeKind::Drum { return max(0.0, a.brake_factor.unwrap_or(2.0)) * p * area(a.wheel_cylinder.unwrap_or(0.0)) * max(0.0, a.drum_radius.unwrap_or(0.0)); }
    2.0 * a.pad_mu * p * area(a.piston_diameter) * max(0.0, a.pistons_per_side) * a.rotor_radius
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeSystem {
    pub max_pedal_force: f64, pub pedal_ratio: f64, pub boost: f64, pub dual_mc: bool, pub balance_front: f64, pub front: BrakeAxle, pub rear: BrakeAxle,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub gain: Option<Ends<f64>>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct BiasCurve { pub force: Vec<f64>, pub bias: Vec<f64> }
/// The front share at a braking force (N).
pub fn bias_at(fixed: f64, curve: Option<&BiasCurve>, f: f64) -> f64 {
    let Some(c) = curve else { return fixed };
    let n = c.force.len();
    if n < 2 || n != c.bias.len() { return fixed; }
    if !(f > c.force[0]) { return c.bias[0]; }
    if f >= c.force[n - 1] { return c.bias[n - 1]; }
    let mut k = 1;
    while k < n - 1 && c.force[k] < f { k += 1; }
    let (f0, f1) = (c.force[k - 1], c.force[k]);
    let t = if f1 > f0 { (f - f0) / (f1 - f0) } else { 0.0 };
    c.bias[k - 1] + t * (c.bias[k] - c.bias[k - 1])
}
/// The most braking both axles can give together at their shares.
pub fn most_braking(front: f64, rear: f64, fixed: f64, curve: Option<&BiasCurve>) -> f64 {
    let clamp_b = |b: f64| min(0.999, max(0.001, b));
    if curve.is_none() { let b = clamp_b(fixed); return min(front / b, rear / (1.0 - b)); }
    let ok = |f: f64| { let b = clamp_b(bias_at(fixed, curve, f)); f * b <= front + 1e-9 && f * (1.0 - b) <= rear + 1e-9 };
    let (mut lo, mut hi) = (0.0, max(0.0, front) + max(0.0, rear));
    if ok(hi) { return hi; }
    for _ in 0..40 { let mid = (lo + hi) / 2.0; if ok(mid) { lo = mid; } else { hi = mid; } }
    lo
}
fn gain(b: &BrakeSystem) -> Ends<f64> { let g = b.gain.unwrap_or(Ends { front: 1.0, rear: 1.0 }); Ends { front: max(0.0, min(1.0, g.front)), rear: max(0.0, min(1.0, g.rear)) } }
fn mc_share(b: &BrakeSystem) -> Ends<f64> { if b.dual_mc { let f = min(1.0, max(0.0, b.balance_front)); Ends { front: f, rear: 1.0 - f } } else { Ends { front: 1.0, rear: 1.0 } } }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeCapacity { pub pressure: Ends<f64>, pub torque: Ends<f64>, pub axle_force: Ends<f64>, pub bias: Option<f64> }
pub fn brake_capacity(b: &BrakeSystem, tire_radius: Ends<f64>) -> BrakeCapacity {
    let pedal = max(0.0, b.max_pedal_force) * max(0.0, b.pedal_ratio) * max(0.0, b.boost);
    let (share, g) = (mc_share(b), gain(b));
    let axle = |a: &BrakeAxle, s: f64, r: f64, g: f64| {
        let p = if a.mc_bore > 0.0 { ((pedal * s) / area(a.mc_bore)) * g } else { 0.0 };
        let torque = wheel_torque(a, p);
        (p * 1000.0, torque / 1000.0, if r > 0.0 { (a.rotors.unwrap_or(2.0) * torque) / r } else { 0.0 })
    };
    let f = axle(&b.front, share.front, tire_radius.front, g.front); let r = axle(&b.rear, share.rear, tire_radius.rear, g.rear);
    BrakeCapacity { pressure: Ends { front: f.0, rear: r.0 }, torque: Ends { front: f.1, rear: r.1 }, axle_force: Ends { front: f.2, rear: r.2 }, bias: if f.2 + r.2 > 0.0 { Some(f.2 / (f.2 + r.2)) } else { None } }
}
pub fn pedal_force_needed(demand: Ends<f64>, cap: Ends<f64>, max_pedal: f64) -> f64 {
    let need = |d: f64, c: f64| if d > 1e-9 { if c > 0.0 { (d / c) * max_pedal } else { INF } } else { 0.0 };
    max(need(demand.front, cap.front), need(demand.rear, cap.rear))
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeDetail { pub mc_stroke: f64, pub max_pedal_travel: f64, pub pad_clearance: f64, pub shoe_clearance: f64, pub compliance: Ends<f64> }
pub fn circuit_volume(a: &BrakeAxle, d: &BrakeDetail, compliance: f64, p: f64) -> f64 {
    let close = if a.kind == BrakeKind::Drum { 2.0 * area(a.wheel_cylinder.unwrap_or(0.0)) * d.shoe_clearance } else { 2.0 * area(a.piston_diameter) * max(0.0, a.pistons_per_side) * d.pad_clearance };
    a.rotors.unwrap_or(2.0) * close + max(0.0, compliance) * max(0.0, p)
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PedalTravel { pub pedal: f64, pub mc: Ends<f64>, pub stroke_use: f64 }
pub fn pedal_travel(b: &BrakeSystem, d: &BrakeDetail, pedal_share: f64) -> PedalTravel {
    let push = max(0.0, b.max_pedal_force) * max(0.0, b.pedal_ratio) * max(0.0, b.boost) * max(0.0, pedal_share);
    let (share, g) = (mc_share(b), gain(b));
    let x = |a: &BrakeAxle, s: f64, c: f64, g: f64| { let aa = area(a.mc_bore); if aa > 0.0 { circuit_volume(a, d, c, ((push * s) / aa) * g) / aa } else { 0.0 } };
    let (xf, xr) = (x(&b.front, share.front, d.compliance.front, g.front), x(&b.rear, share.rear, d.compliance.rear, g.rear));
    let rod = if b.dual_mc { share.front * xf + share.rear * xr } else { xf + xr };
    let stroke_use = if d.mc_stroke > 0.0 { (if b.dual_mc { max(xf, xr) } else { xf + xr }) / d.mc_stroke } else { INF };
    PedalTravel { pedal: rod * max(0.0, b.pedal_ratio), mc: Ends { front: xf, rear: xr }, stroke_use }
}
