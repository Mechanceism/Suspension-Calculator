//! The torque at the steering wheel: parked and at speed.
use super::characteristics::characteristics;
use super::steering::*;
use super::wishbone::*;
use crate::jsm::*;
use crate::m3::*;
use crate::steer_torque::SteerSystem;
use crate::tire::geometry::{patch_samples, TireProfile};
use crate::tire::model::{solve_loaded_height, TireForceModel};
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct EffortTire { pub profile: TireProfile, pub model: TireForceModel }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EffortSpec { pub c_factor: f64, pub mu: f64, pub load: f64, pub lateral_g: f64, pub pneumatic_trail: f64, #[serde(default)] pub tire: Option<EffortTire>, #[serde(default)] pub assist: Option<SteerSystem> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Recenter { pub slow: f64, pub speed: Option<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unassisted { pub parking: f64, pub at_speed: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteeringEffort {
    pub parking: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub recenter: Option<Recenter>, pub at_speed: f64, pub ratio: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub unassisted: Option<Unassisted>,
}
fn flat(v: Vec3, u: Vec3) -> Vec3 { normalize(add_scaled(v, u, -dot(v, u))) }
pub fn steering_effort(c: &Corner, st: &CornerState, s: &EffortSpec, recenter: bool) -> Option<SteeringEffort> {
    if !(s.c_factor > 0.0) { return None; }
    let h = 0.5;
    let r0 = st.inputs.rack;
    let a = c.solve(&CornerInputs { rack: r0 + h, ..st.inputs }, Some(&st.poses));
    let b = c.solve(&CornerInputs { rack: r0 - h, ..st.inputs }, Some(&st.poses));
    if !a.solve.converged() || !b.solve.converged() { return None; }
    let p = &st.points;
    let u = normalize(sub(p.steer_upper, p.steer_lower));
    let (fa, fb) = (flat(a.spin_axis, u), flat(b.spin_axis, u));
    let d_theta = atan2(length(cross(fa, fb)), dot(fa, fb)) / (2.0 * h);
    let ratio = (d_theta * s.c_factor) / (2.0 * PI);
    if !(ratio > 0.0) || !ratio.is_finite() { return None; }
    let ch = characteristics(st);
    let mut ground_y = ch.contact_point.y;
    let (mut pts, mut wts) = (vec![ch.contact_point], vec![1.0]);
    if let Some(t) = &s.tire {
        ground_y = p.wheel_center.y - solve_loaded_height(&t.model, &t.profile, dot(Y_AXIS, st.spin_axis), max(s.load, 1.0)).center_height;
        let (ps, ws) = patch_samples(p.wheel_center, st.spin_axis, vec3(0.0, ground_y, 0.0), Y_AXIS, &t.profile, 24, 10);
        if !ps.is_empty() { pts = ps; wts = ws; }
    }
    if u.y.abs() < 1e-9 { return None; }
    let axis_ground = add_scaled(p.steer_lower, u, (ground_y - p.steer_lower.y) / u.y);
    let park = parking_torque(&pts, &wts, axis_ground, s.load, s.mu);
    let contact = vec3(ch.contact_point.x, ground_y, ch.contact_point.z);
    let side = |trail: f64| steering_loads(st, contact, &TireForces { vertical: 0.0, lateral: -s.lateral_g * s.load, longitudinal: 0.0, pneumatic_trail: trail }, &SteeringMechanism::Rack { axis: X_AXIS }, s.c_factor).axis_torque;
    let lat = side(s.pneumatic_trail);
    let (parking, at_speed) = ((2.0 * park.abs() * ratio) / 1000.0, (2.0 * lat.abs() * ratio) / 1000.0);
    let mut out = match s.assist.filter(|a| a.assist_power > 0.0) {
        Some(a) => SteeringEffort { parking: a.driver_share(parking, a.assist_speed, 0.0), recenter: None, at_speed: a.driver_share(at_speed, a.assist_speed, 100.0 / 3.6), ratio, unassisted: Some(Unassisted { parking, at_speed }) },
        None => SteeringEffort { parking, recenter: None, at_speed, ratio, unassisted: None },
    };
    if recenter {
        let speed = if s.lateral_g > 0.0 { Some((sign(ch.mechanical_trail) * 2.0 * side(0.0).abs() * ratio) / 1000.0) } else { None };
        out.recenter = weight_lift(c, st, s).map(|slow| Recenter { slow, speed });
    }
    Some(out)
}
pub const PARK_RATE_MU: f64 = 1.0;
/// The tie rod's push to turn the wheel parked (N).
pub fn tie_rod_parking_force(c: &Corner, st: &CornerState, c_factor: f64, load: f64, tire: Option<EffortTire>, mu: Option<f64>) -> Option<f64> {
    let g = &c.geometry;
    if g.steering.as_ref().is_some_and(|s| !matches!(s, Steering::Rack)) { return None; }
    let e = steering_effort(c, st, &EffortSpec { c_factor, mu: mu.unwrap_or(PARK_RATE_MU), load, lateral_g: 0.0, pneumatic_trail: 0.0, tire, assist: None }, false)?;
    if !(e.parking > 0.0) { return None; }
    let rack = ((e.parking / 2.0) * (2.0 * PI)) / (c_factor / 1000.0);
    let p = &st.points;
    let (tr, ax) = (sub(p.tr_outer, p.tr_inner), g.rack_axis.unwrap_or(X_AXIS));
    if !(length(tr) > 0.0) || !(length(ax) > 0.0) { return None; }
    Some(rack / max(dot(normalize(tr), normalize(ax)).abs(), 0.2))
}
/// The weight's own push back to straight, from the car lifting as it steers.
fn weight_lift(c: &Corner, st: &CornerState, s: &EffortSpec) -> Option<f64> {
    let p = &st.points;
    let r0 = st.inputs.rack;
    let u = normalize(sub(p.steer_upper, p.steer_lower));
    let f0 = flat(st.spin_axis, u);
    let reach = |a: Vec3| sqrt(max(0.0, 1.0 - a.y * a.y));
    let r = (p.wheel_center.y - p.contact.y) / max(reach(st.spin_axis), 1e-6);
    let low = |wc: Vec3, a: Vec3| wc.y - r * reach(a);
    let y0 = low(p.wheel_center, st.spin_axis);
    let y = |dr: f64| {
        let s1 = c.solve(&CornerInputs { rack: r0 + dr, ..st.inputs }, Some(&st.poses));
        if !s1.solve.converged() { return None; }
        let f1 = flat(s1.spin_axis, u);
        let th = atan2(dot(u, cross(f0, f1)), dot(f0, f1));
        let wc = rotate_about(p.wheel_center, p.steer_lower, u, th);
        let a = sub(rotate_about(add_scaled(p.steer_lower, st.spin_axis, 1.0), p.steer_lower, u, th), p.steer_lower);
        Some(low(wc, a))
    };
    let lift = |r: f64| { let (a, b) = (y(r), y(-r)); Some(s.load * (y0 - a? + (y0 - b?))) };
    for q in [s.c_factor / 4.0, s.c_factor / 8.0] {
        let d = max(0.05, q * 0.05);
        if let (Some(a), Some(b)) = (lift(q + d), lift(q - d)) { return Some((((a - b) / (2.0 * d)) * (s.c_factor / (2.0 * PI))) / 1000.0); }
    }
    None
}
