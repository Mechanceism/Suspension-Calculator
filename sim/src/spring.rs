//! Springs and bump stops, and a few numbers about them.
use crate::jsm::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BumpStopKind { Elastic, Rubber, Hydraulic }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpringSpec {
    pub rate: f64, pub free_length: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bump_stop_length: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bump_stop_rate: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bump_stop_kind: Option<BumpStopKind>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bump_stop_damping: Option<f64>,
}
/// The spring's and the bump stop's push (N) at a length (mm).
#[inline]
pub fn spring_force(s: &SpringSpec, length: f64) -> f64 {
    max(0.0, s.rate * (s.free_length - length)) + match (s.bump_stop_length, s.bump_stop_rate) { (Some(l), Some(r)) if r != 0.0 => max(0.0, r * (l - length)), _ => 0.0 }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RideMetrics { pub ride_rate: f64, pub frequency: f64 }
pub fn ride_metrics(wheel_rate: f64, tire_rate: f64, sprung_mass: f64) -> RideMetrics {
    let ride_rate = if tire_rate.is_finite() { 1.0 / (1.0 / wheel_rate + 1.0 / tire_rate) } else { wheel_rate };
    RideMetrics { ride_rate, frequency: if sprung_mass > 0.0 && ride_rate > 0.0 { sqrt((ride_rate * 1000.0) / sprung_mass) / (2.0 * PI) } else { f64::NAN } }
}
pub fn damping_ratio(damping: f64, motion_ratio: f64, ride_rate: f64, sprung_mass: f64) -> f64 {
    let k = ride_rate * 1000.0;
    (damping * motion_ratio * motion_ratio) / (2.0 * sqrt(max(k * sprung_mass, 1e-12)))
}
pub fn damping_for_ratio(zeta: f64, motion_ratio: f64, ride_rate: f64, sprung_mass: f64) -> f64 {
    let k = ride_rate * 1000.0;
    (zeta * 2.0 * sqrt(max(k * sprung_mass, 0.0))) / max(motion_ratio * motion_ratio, 1e-9)
}
