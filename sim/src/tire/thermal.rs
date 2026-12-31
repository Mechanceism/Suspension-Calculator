//! The tread's and the air's temperature through a drive, and what they do to grip, pressure and stiffness.
use super::geometry::TireProfile;
use super::model::*;
use crate::jsm::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub enum TireCompound {
    #[serde(rename = "none")] None, #[serde(rename = "street")] Street, #[serde(rename = "performance")] Performance, #[serde(rename = "rCompound")] RCompound, #[serde(rename = "slick")] Slick,
}
/// best, cold, hot (°C), floor
fn curve(c: TireCompound) -> Option<(f64, f64, f64, f64)> {
    Some(match c {
        TireCompound::None => return None,
        TireCompound::Street => (50.0, 60.0, 70.0, 0.8), TireCompound::Performance => (65.0, 50.0, 50.0, 0.75),
        TireCompound::RCompound => (80.0, 45.0, 40.0, 0.7), TireCompound::Slick => (95.0, 40.0, 35.0, 0.6),
    })
}
pub fn grip_at_temperature(c: Option<TireCompound>, t: f64) -> f64 {
    let Some((best, cold, hot, floor)) = c.and_then(curve) else { return 1.0 };
    let x = (t - best) / if t < best { cold } else { hot };
    floor + (1.0 - floor) * exp(-x * x)
}
const RHO: f64 = 1150.0; const CP: f64 = 1800.0; const COND: f64 = 0.25;
const SURFACE: f64 = 0.003; const TO_AIR: f64 = 0.01; const CARCASS: f64 = 0.008; const SIDEWALL: f64 = 0.005;
pub const FRICTION_SHARE: f64 = 0.6;
const ROAD_H: f64 = 1500.0; const PATCH_PRESSURE: f64 = 200.0;
pub fn convection(v: f64) -> f64 { 6.0 + 3.7 * v.abs() }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TireHeat { pub tread: f64, pub air: f64 }
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ThermalSpec { pub tread_c: f64, pub air_c: f64, pub tread_area: f64, pub side_area: f64, pub to_air: f64 }
pub fn thermal_spec(p: &TireProfile) -> ThermalSpec {
    let (r_, w, r) = (p.radius / 1000.0, p.width / 1000.0, min(p.rim_radius, p.radius * 0.95) / 1000.0);
    let n = if p.dual().is_some() { 2.0 } else { 1.0 };
    let tread_area = n * 2.0 * PI * r_ * w; let side_area = n * 2.0 * PI * (r_ * r_ - r * r);
    ThermalSpec { tread_c: RHO * CP * tread_area * SURFACE, air_c: RHO * CP * (tread_area * CARCASS + side_area * SIDEWALL), tread_area, side_area, to_air: (COND * tread_area) / TO_AIR }
}
pub struct HeatInput { pub friction: f64, pub rolling: f64, pub speed: f64, pub load: f64, pub pressure: Option<f64> }
pub fn heat_step(s: &mut TireHeat, spec: &ThermalSpec, inp: &HeatInput, air: f64, track: f64, dt: f64) {
    let h = convection(inp.speed);
    let patch = if inp.load > 0.0 { inp.load / (1000.0 * max(20.0, inp.pressure.unwrap_or(PATCH_PRESSURE))) } else { 0.0 };
    let q_tread = FRICTION_SHARE * inp.friction + 0.5 * inp.rolling - h * spec.tread_area * (s.tread - air) - ROAD_H * patch * (s.tread - track) - spec.to_air * (s.tread - s.air);
    let q_air = 0.5 * inp.rolling + spec.to_air * (s.tread - s.air) - h * spec.side_area * (s.air - air);
    let n = max(1.0, (dt / 0.05).ceil());
    if n == 1.0 { s.tread += (q_tread * dt) / spec.tread_c; s.air += (q_air * dt) / spec.air_c; return; }
    for _ in 0..n as usize { heat_step(s, spec, inp, air, track, dt / n); }
}
pub fn hot_pressure(model: &TireForceModel, t: f64) -> Option<f64> {
    let TireForceModel::Gas { conditions: c, .. } = model else { return None };
    let p1 = c.set_pressure + ambient_pressure(c.set_altitude);
    Some((p1 * (t + 273.15)) / (c.set_temperature + 273.15) - ambient_pressure(c.operating_altitude))
}
pub fn stiffness_at(model: &TireForceModel, t: f64) -> f64 {
    let TireForceModel::Gas { conditions: c, .. } = model else { return 1.0 };
    let (at, op) = (hot_pressure(model, t).unwrap(), hot_pressure(model, c.operating_temperature).unwrap());
    if op > 1.0 { max(0.05, at / op) } else { 1.0 }
}
