//! The tire's vertical force: a plain stiffness, or the air inside it.
use super::geometry::*;
use crate::jsm::*;
use crate::quadrature::bisect;
use serde::{Deserialize, Serialize};

/// The air's pressure (kPa) at an altitude (m).
pub fn ambient_pressure(altitude: f64) -> f64 { 101.325 * pow(1.0 - 2.25577e-5 * altitude, 5.25588) }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TireConditions { pub set_pressure: f64, pub set_altitude: f64, pub set_temperature: f64, pub operating_altitude: f64, pub operating_temperature: f64 }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum TireForceModel {
    #[serde(rename_all = "camelCase")]
    Stiffness { rate: f64, #[serde(default, skip_serializing_if = "Option::is_none")] rated_load: Option<f64> },
    #[serde(rename_all = "camelCase")]
    Gas {
        #[serde(default, skip_serializing_if = "Option::is_none")] max_pressure: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")] rated_load: Option<f64>,
        conditions: TireConditions, volume_change: bool, volume_factor: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")] carcass_rate: Option<f64>,
    },
}
impl TireForceModel {
    pub fn rated_load(&self) -> Option<f64> { match self { Self::Stiffness { rated_load, .. } | Self::Gas { rated_load, .. } => *rated_load } }
    /// The pressure the tire is set to (kPa), for a tire with air in its model.
    pub fn pressure(&self) -> Option<f64> { match self { Self::Gas { conditions, .. } => Some(conditions.set_pressure), _ => None } }
    pub fn uses_penetration(&self) -> bool { match self { Self::Stiffness { .. } => true, Self::Gas { carcass_rate, .. } => carcass_rate.unwrap_or(0.0) != 0.0 } }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, serde::Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TireForce { pub force: f64, pub pressure_gauge: Option<f64>, pub air_volume: Option<f64>, pub volume_change_ratio: Option<f64> }

pub fn tire_force(model: &TireForceModel, profile: &TireProfile, patch: &LocalPatch) -> TireForce {
    if !patch.in_contact { return TireForce::default(); }
    if let (Some(pair), Some(_)) = (&patch.pair, profile.dual()) {
        // A dually: two tires, each by its own patch (the higher pressure of the two; their air together).
        let one = profile.single(); let [a, b] = [tire_force(model, &one, &pair[0].patch()), tire_force(model, &one, &pair[1].patch())];
        let v1 = air_volume(&one); let air = |t: &TireForce| t.air_volume.unwrap_or(v1);
        return TireForce {
            force: a.force + b.force, pressure_gauge: match (a.pressure_gauge, b.pressure_gauge) { (Some(x), Some(y)) => Some(max(x, y)), (x, y) => x.or(y) },
            air_volume: a.air_volume.or(b.air_volume).map(|_| air(&a) + air(&b)),
            volume_change_ratio: a.volume_change_ratio.or(b.volume_change_ratio).map(|_| (air(&a) + air(&b) - 2.0 * v1) / (2.0 * v1)),
        };
    }
    match model {
        TireForceModel::Stiffness { rate, .. } => TireForce { force: rate * max(0.0, patch.penetration), ..Default::default() },
        TireForceModel::Gas { conditions: c, volume_change, volume_factor, carcass_rate, .. } => {
            let v1 = air_volume(profile);
            let v2 = if *volume_change { max(v1 * 1e-3, v1 - volume_factor * patch.volume) } else { v1 };
            let p1 = c.set_pressure + ambient_pressure(c.set_altitude);
            let (t1, t2) = (c.set_temperature + 273.15, c.operating_temperature + 273.15);
            let p2 = p1 * (v1 / v2) * (t2 / t1);
            let gauge = p2 - ambient_pressure(c.operating_altitude);
            let force = gauge * 1e-3 * patch.area + carcass_rate.unwrap_or(0.0) * max(0.0, patch.penetration);
            TireForce { force, pressure_gauge: Some(gauge), air_volume: Some(v2), volume_change_ratio: Some((v2 - v1) / v1) }
        }
    }
}
pub fn tire_rate(model: &TireForceModel, profile: &TireProfile, tilt: f64, load: f64) -> f64 {
    let d = max(load * 0.02, 1.0);
    let lo = max(load - d, 1e-6);
    let hi = load + d;
    let hl = solve_loaded_height(model, profile, tilt, lo).center_height;
    let hh = solve_loaded_height(model, profile, tilt, hi).center_height;
    (hi - lo) / (hl - hh)
}
pub struct LoadedTire { pub center_height: f64, pub patch: LocalPatch, pub result: TireForce, pub bottomed_out: bool }
pub fn solve_loaded_height(model: &TireForceModel, profile: &TireProfile, tilt: f64, load: f64) -> LoadedTire {
    let at = |h: f64| { let patch = local_patch(profile, h, tilt, true); (patch, tire_force(model, profile, &patch)) };
    let cos_g = sqrt(max(1e-12, 1.0 - tilt * tilt));
    let hi = profile.radius * cos_g + tilt.abs() * profile.span() / 2.0 + 1e-6;
    let lo = profile.rim_radius * cos_g - tilt.abs() * profile.span() / 2.0;
    if load <= 0.0 { let (patch, result) = at(hi); return LoadedTire { center_height: hi, patch, result, bottomed_out: false }; }
    let (patch, result) = at(lo);
    if result.force < load { return LoadedTire { center_height: lo, patch, result, bottomed_out: true }; }
    let h = bisect(|x| at(x).1.force - load, lo, hi, 1e-5);
    let (patch, result) = at(h);
    LoadedTire { center_height: h, patch, result, bottomed_out: patch.bottomed_out }
}
