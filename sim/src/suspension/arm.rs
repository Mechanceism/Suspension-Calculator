//! An arm's lengths and angles.
use super::wishbone::ArmPoints;
use crate::jsm::*;
use crate::m3::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ArmMetrics { pub front_leg: f64, pub rear_leg: f64, pub length: f64, pub pivot_spacing: f64, pub inclination: f64, pub plan_angle: f64, pub front_view_angle: f64, pub foot: Vec3 }
pub fn arm_metrics(a: &ArmPoints) -> ArmMetrics {
    let foot = closest_point_on_line(&line_through(a.aft, a.fwd), a.out);
    let (d, r) = (sub(a.fwd, a.aft), sub(a.out, foot));
    ArmMetrics {
        front_leg: length(sub(a.out, a.fwd)), rear_leg: length(sub(a.out, a.aft)), length: length(r), pivot_spacing: length(d), inclination: atan2(d.y, d.z), plan_angle: atan2(d.x, d.z),
        front_view_angle: atan2(r.y, hypot2(r.x, r.z) * sign(or(r.x, 1.0))), foot,
    }
}
