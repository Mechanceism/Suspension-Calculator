//! The engine or motor: its torque against speed, and the push it gives at the wheels.
use crate::jsm::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PowertrainKind { Electric, Gas }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Powertrain {
    pub kind: PowertrainKind, pub peak_torque: f64, pub peak_power: f64, pub max_rpm: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub torque_rpm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub power_rpm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub idle_rpm: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub clutch_rpm: Option<f64>,
    pub ratio: f64, pub efficiency: f64,
}
fn w(rpm: f64) -> f64 { (rpm * 2.0 * PI) / 60.0 }
pub fn motor_torque(pt: &Powertrain, rpm: f64) -> f64 {
    let (t, p) = (max(0.0, pt.peak_torque), max(0.0, pt.peak_power) * 1000.0);
    let top = max(1.0, pt.max_rpm);
    if rpm > top { return 0.0; }
    if pt.kind == PowertrainKind::Electric { return if rpm <= 1e-9 { t } else { min(t, p / w(rpm)) }; }
    let idle = max(0.0, min(pt.idle_rpm.unwrap_or(0.15 * top), top));
    let tq = max(idle + 1.0, min(pt.torque_rpm.unwrap_or(0.6 * top), top));
    let pw = max(tq, min(pt.power_rpm.unwrap_or(0.9 * top), top));
    let tp = min(t, p / w(pw));
    let tr = min(tp, (0.95 * p) / w(top));
    let r = max(rpm, idle);
    if r <= tq { let u = (r - idle) / (tq - idle); return t * (0.7 + 0.3 * sin((u * PI) / 2.0)); }
    if r <= pw { return t + ((tp - t) * (r - tq)) / max(pw - tq, 1e-9); }
    tp + ((tr - tp) * (r - pw)) / max(top - pw, 1e-9)
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WheelDrive { pub force: f64, pub rpm: f64, pub torque: f64, pub power: f64, pub clutch_slip: bool, pub limited: bool }
pub fn wheel_drive(pt: &Powertrain, v: f64, radius: f64) -> WheelDrive {
    let r = max(radius, 0.05);
    let wheel_rpm = (max(0.0, v) / r) * (60.0 / (2.0 * PI));
    let mut rpm = wheel_rpm * max(pt.ratio, 1e-6);
    let mut clutch_slip = false;
    if pt.kind == PowertrainKind::Gas {
        let clutch = max(pt.clutch_rpm.unwrap_or(0.0), pt.idle_rpm.unwrap_or(0.0));
        if rpm < clutch { rpm = clutch; clutch_slip = true; }
    }
    let torque = motor_torque(pt, rpm);
    let eff = min(1.0, max(0.0, pt.efficiency));
    WheelDrive { force: (torque * pt.ratio * eff) / r, rpm, torque, power: (torque * w(rpm)) / 1000.0, clutch_slip, limited: rpm > pt.max_rpm }
}
pub fn rpm_top_speed(pt: &Powertrain, radius: f64) -> f64 { (max(1.0, pt.max_rpm) / max(pt.ratio, 1e-6)) * ((2.0 * PI) / 60.0) * max(radius, 0.05) }
/// The top speed (m/s), and whether the engine's speed limits it (else the drag).
pub fn top_speed(pt: &Powertrain, radius: f64, drag_area: f64, rolling: f64) -> (f64, bool) {
    let vr = rpm_top_speed(pt, radius);
    let net = |v: f64| wheel_drive(pt, v, radius).force - drag_area * v * v - rolling;
    if net(vr * 0.999) > 0.0 { return (vr, true); }
    let (mut lo, mut hi) = (0.0, vr * 0.999);
    for _ in 0..60 { let m = (lo + hi) / 2.0; if net(m) > 0.0 { lo = m; } else { hi = m; } }
    (lo, false)
}
