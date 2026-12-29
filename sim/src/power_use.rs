//! What the plan asks of the engine: torque, power and speed, and where it or the tires are the limit.
use crate::jsm::*;
use crate::plan::*;
use crate::segments::*;
use crate::vehicle::powertrain::*;
use serde::Serialize;

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PowerUse {
    pub time: f64, pub distance: f64, pub wheel_torque: f64, pub wheel_power: f64,
    #[serde(skip_serializing_if = "Option::is_none")] pub rpm: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub motor_torque: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub motor_power: Option<f64>,
    pub power_limited: f64, pub grip_limited: f64, pub power_needed: f64,
}
/// Each segment's, and the whole test's.
pub fn power_use(segments: &[SegmentSpec], car: &PlanCar, targets: &[f64], radius: f64, pt: Option<&Powertrain>) -> (Vec<PowerUse>, PowerUse) {
    let (m, crr, drag_a) = (max(car.mass, 1e-6), car.rolling_resistance, max(0.0, car.drag_area));
    let eff = pt.map_or(1.0, |pt| min(1.0, max(1e-3, pt.efficiency)));
    let most = |a: Option<f64>, b: f64| Some(max(a.unwrap_or(0.0), b));
    let out: Vec<PowerUse> = segments.iter().enumerate().map(|(i, sg)| {
        let mut u = PowerUse::default();
        let Some(pl) = sg.plan.as_ref().filter(|p| p.s.len() >= 2) else { return u };
        let kappa = if sg.lat().is_some() { 0.0 } else { sg.curvature() };
        let t = targets.get(i).copied().unwrap_or(0.95);
        for k in 1..pl.s.len() {
            let (ds, v0, v1) = (pl.s[k] - pl.s[k - 1], pl.v[k - 1], pl.v[k]);
            if !(ds > 0.0) { continue; }
            let dt = (2.0 * ds) / max(v0 + v1, 0.1);
            u.time += dt; u.distance += ds;
            let a = (v1 * v1 - v0 * v0) / (2.0 * ds); let v = v0;
            let f = m * a + drag_a * v * v + m * G * (sin(grade_along(sg, pl.s[k - 1])) + crr);
            if f <= 1e-6 { continue; }
            u.wheel_torque = max(u.wheel_torque, f * radius);
            u.wheel_power = max(u.wheel_power, (f * v) / 1000.0);
            let ay = (v * v * kappa.abs()) / G;
            let tires = m * G * combined_limit(car, t, ay, false, kappa);
            let d = pt.map(|pt| wheel_drive(pt, v, radius));
            if let (Some(d), Some(pt)) = (&d, pt) {
                u.rpm = most(u.rpm, d.rpm);
                let used = (f * radius) / (pt.ratio * eff);
                u.motor_torque = most(u.motor_torque, used);
                u.motor_power = most(u.motor_power, (used * d.rpm * 2.0 * PI) / 60.0 / 1000.0);
            }
            let pf = d.map(|d| d.force).or_else(|| car.drive.as_ref().map(|f| f(v)));
            let limit = pf.map_or(tires, |p| min(tires, p));
            if f >= 0.98 * limit {
                if pf.is_some_and(|p| p < tires) { u.power_limited += dt; } else { u.grip_limited += dt; }
                u.power_needed = max(u.power_needed, (tires * v) / eff / 1000.0);
            }
        }
        u
    }).collect();
    let total = out.iter().fold(PowerUse::default(), |t, u| PowerUse {
        time: t.time + u.time, distance: t.distance + u.distance, wheel_torque: max(t.wheel_torque, u.wheel_torque), wheel_power: max(t.wheel_power, u.wheel_power),
        rpm: pt.and_then(|_| most(t.rpm, u.rpm.unwrap_or(0.0))), motor_torque: pt.and_then(|_| most(t.motor_torque, u.motor_torque.unwrap_or(0.0))), motor_power: pt.and_then(|_| most(t.motor_power, u.motor_power.unwrap_or(0.0))),
        power_limited: t.power_limited + u.power_limited, grip_limited: t.grip_limited + u.grip_limited, power_needed: max(t.power_needed, u.power_needed),
    });
    (out, total)
}
