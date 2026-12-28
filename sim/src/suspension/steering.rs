//! The steering: how the rack or arm turns the wheel, and what the tires put back into it.
use super::wishbone::*;
use crate::jsm::*;
use crate::m3::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CenterLinkGeometry { pub pivot1: Vec3, pub pivot2: Vec3, pub pitman_end: Vec3, pub idler_pivot1: Vec3, pub idler_pivot2: Vec3, pub idler_end: Vec3 }
pub fn heading_angle(spin: Vec3) -> f64 { let f = normalize(cross(spin, Y_AXIS)); atan2(f.x, f.z) }
pub fn lower_arm_angle(g: &CornerGeometry, s: &CornerState) -> f64 {
    let l = &g.lca;
    if length(sub(l.fwd, l.aft)) < 1e-9 { return 0.0; }
    let u = normalize(sub(l.fwd, l.aft));
    let (r0, r) = (reject_from(sub(l.out, l.aft), u), reject_from(sub(s.points.lca_out, l.aft), u));
    atan2(dot(u, cross(r0, r)), dot(r0, r))
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TireForces { pub vertical: f64, pub lateral: f64, pub longitudinal: f64, pub pneumatic_trail: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteeringLoads { pub axis_torque: f64, pub tie_rod_force: f64, pub steering_arm: f64, pub rack_force: f64, pub steering_wheel_torque: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub arm_torque: Option<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum SteeringMechanism { Rack { axis: Vec3 }, Arm { pivot: Vec3, axis: Vec3, #[serde(default, skip_serializing_if = "Option::is_none")] rate: Option<Vec3> } }
pub fn steering_arm_lever(s: &CornerState) -> f64 {
    let p = &s.points;
    let u = normalize(sub(p.steer_upper, p.steer_lower));
    let d = normalize(sub(p.tr_inner, p.tr_outer));
    dot(u, cross(sub(p.tr_outer, p.steer_lower), d))
}
pub fn steering_loads(s: &CornerState, contact: Vec3, f: &TireForces, mech: &SteeringMechanism, c_factor: f64) -> SteeringLoads {
    let p = &s.points;
    let u = normalize(sub(p.steer_upper, p.steer_lower));
    let heading = normalize(cross(s.spin_axis, Y_AXIS));
    let lateral_point = add_scaled(contact, heading, -f.pneumatic_trail);
    let q = p.steer_lower;
    let axis_torque = dot(u, cross(sub(contact, q), vec3(0.0, f.vertical, 0.0))) + dot(u, cross(sub(contact, q), vec3(0.0, 0.0, f.longitudinal))) + dot(u, cross(sub(lateral_point, q), vec3(f.lateral, 0.0, 0.0)));
    let lever = steering_arm_lever(s);
    let d = normalize(sub(p.tr_inner, p.tr_outer));
    let tie_rod_force = if lever.abs() > 1e-9 { -axis_torque / lever } else { f64::NAN };
    match mech {
        SteeringMechanism::Arm { pivot, axis, rate } => {
            let push = scale(d, -tie_rod_force);
            let arm_torque = (match rate { Some(r) => dot(*r, push), None => dot(normalize(*axis), cross(sub(p.tr_inner, *pivot), push)) }) / 1000.0;
            SteeringLoads { axis_torque, tie_rod_force, steering_arm: lever, rack_force: f64::NAN, arm_torque: Some(arm_torque), steering_wheel_torque: (arm_torque * c_factor) / 360.0 }
        }
        SteeringMechanism::Rack { axis } => {
            let rack_force = tie_rod_force * dot(d, normalize(*axis));
            SteeringLoads { axis_torque, tie_rod_force, steering_arm: lever, rack_force, arm_torque: None, steering_wheel_torque: (rack_force * c_factor) / (2.0 * PI) / 1000.0 }
        }
    }
}
pub fn parking_torque(points: &[Vec3], weights: &[f64], axis_ground: Vec3, vertical: f64, mu: f64) -> f64 {
    let area = weights.iter().fold(0.0, |s, w| s + w);
    if area <= 0.0 { return 0.0; }
    let mut moment = 0.0;
    for (pt, w) in points.iter().zip(weights) { let r = sub(*pt, axis_ground); moment += w * length(vec3(r.x, 0.0, r.z)); }
    (mu * vertical * moment) / area
}
/// The center link at a pitman arm angle: its turn, where its pitman end is and was.
pub fn center_link_pose(c: &CenterLinkGeometry, angle_deg: f64) -> Option<(Mat3, Vec3, Vec3)> {
    let (up, ui) = (normalize(sub(c.pivot2, c.pivot1)), normalize(sub(c.idler_pivot2, c.idler_pivot1)));
    let a = rotate_about(c.pitman_end, c.pivot1, up, (angle_deg * PI) / 180.0);
    let len = length(sub(c.idler_end, c.pitman_end));
    let f = |phi: f64| length(sub(rotate_about(c.idler_end, c.idler_pivot1, ui, phi), a)) - len;
    let mut phi = 0.0;
    for _ in 0..30 {
        let v = f(phi);
        if v.abs() < 1e-9 { break; }
        let d = (f(phi + 1e-6) - f(phi - 1e-6)) / 2e-6;
        if d.abs() < 1e-12 { return None; }
        phi -= v / d;
    }
    if f(phi).abs() > 1e-6 { return None; }
    let bn = rotate_about(c.idler_end, c.idler_pivot1, ui, phi);
    let (d0, d1) = (normalize(sub(c.idler_end, c.pitman_end)), normalize(sub(bn, a)));
    let axis = cross(d0, d1); let (s, co) = (length(axis), dot(d0, d1));
    let r = if s < 1e-12 { IDENTITY } else { from_axis_angle(scale(axis, 1.0 / s), atan2(s, co)) };
    Some((r, a, c.pitman_end))
}
pub fn steering_mechanism(rack_axis: Vec3, g: &CornerGeometry, input: f64) -> SteeringMechanism {
    match &g.steering {
        Some(Steering::CenterLink(s)) => {
            let at = |a: f64| center_link_pose(s, a).map(|(r, a, a0)| add(a, mul_vec(&r, sub(g.tie_rod.inner, a0))));
            let (a, b) = (at(input - 0.05), at(input + 0.05));
            let k = 180.0 / PI / 0.1;
            SteeringMechanism::Arm { pivot: s.pivot1, axis: normalize(sub(s.pivot2, s.pivot1)), rate: a.zip(b).map(|(a, b)| scale(sub(b, a), k)) }
        }
        Some(Steering::Arm { pivot1, pivot2 }) => SteeringMechanism::Arm { pivot: *pivot1, axis: normalize(sub(*pivot2, *pivot1)), rate: None },
        _ => SteeringMechanism::Rack { axis: rack_axis },
    }
}
