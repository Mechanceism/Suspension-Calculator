//! A trailer: what it does at the hitch.
use crate::jsm::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};
const G: f64 = 9.80665;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailerSpec {
    pub mass: f64, pub tongue_share: f64, pub hitch_height: f64, pub hitch_behind_rear: f64, pub hitch_to_axle: f64, pub cg_height: f64, pub brake_share: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub yaw_radius: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub tongue_limit: Option<f64>,
}
pub fn hitch_point(t: &TrailerSpec, ground_y: f64, wheelbase: f64) -> Vec3 { vec3(0.0, ground_y + t.hitch_height, -wheelbase - t.hitch_behind_rear) }
/// The trailer's push on the car at the hitch (N).
pub fn hitch_force(t: &TrailerSpec, lateral_g: f64, long_g: f64, gravity_scale: f64) -> Vec3 {
    let m = max(0.0, t.mass); let tau = min(1.0, max(0.0, t.tongue_share));
    let (ax, ay) = (long_g * G, lateral_g * G);
    let ft = m * ax - if ax < 0.0 { min(1.0, max(0.0, t.brake_share)) * m * ax } else { 0.0 };
    let l = max(t.hitch_to_axle, 1.0);
    let v = m * G * gravity_scale * tau + (t.hitch_height * ft - t.cg_height * m * ax) / l;
    vec3(-m * ay * tau, -v, -ft)
}
