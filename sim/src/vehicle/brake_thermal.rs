//! The rotors' temperature through a stop, and how much of their grip hot pads lose.
use crate::jsm::*;
use crate::v3::Ends;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeThermal {
    pub rotor_mass: Ends<f64>, pub cooling: f64, pub fade_start: f64, pub fade_end: f64, pub fade_loss: f64, pub air: f64, pub start: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub sensitivity: Option<Ends<f64>>,
}
pub const ROTOR_SPECIFIC_HEAT: f64 = 460.0;
const V100: f64 = 100.0 / 3.6;
pub fn cooling_at(th: &BrakeThermal, v: f64) -> f64 { max(1e-6, th.cooling * (0.2 + 0.8 * max(0.0, v) / V100)) }
pub fn pad_factor(th: &BrakeThermal, t: f64) -> f64 {
    let loss = min(1.0, max(0.0, th.fade_loss));
    if !(t > th.fade_start) { return 1.0; }
    if !(th.fade_end > th.fade_start) || t >= th.fade_end { return 1.0 - loss; }
    1.0 - loss * (t - th.fade_start) / (th.fade_end - th.fade_start)
}
pub fn rotor_step(th: &BrakeThermal, mass: f64, t0: f64, p: f64, v: f64, dt: f64) -> f64 {
    let c = max(1e-6, mass) * ROTOR_SPECIFIC_HEAT;
    let h_a = cooling_at(th, v);
    let t_inf = th.air + max(0.0, p) / h_a;
    t_inf + (t0 - t_inf) * exp((-h_a * max(0.0, dt)) / c)
}
/// The rotors after braking with these axle forces (N) for a while.
pub fn brake_step(th: &BrakeThermal, t: Ends<f64>, force: Ends<f64>, v: f64, dt: f64) -> Ends<f64> {
    Ends { front: rotor_step(th, th.rotor_mass.front, t.front, (max(0.0, force.front) * v) / 2.0, v, dt), rear: rotor_step(th, th.rotor_mass.rear, t.rear, (max(0.0, force.rear) * v) / 2.0, v, dt) }
}
pub fn pad_factors(th: &BrakeThermal, t: Ends<f64>) -> Ends<f64> {
    let s = th.sensitivity;
    Ends { front: pow(pad_factor(th, t.front), max(1.0, s.map_or(1.0, |s| s.front))), rear: pow(pad_factor(th, t.rear), max(1.0, s.map_or(1.0, |s| s.rear))) }
}
