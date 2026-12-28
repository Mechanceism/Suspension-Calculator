//! What drives the car: each engine or motor with its wheels, their push together, and which wheels brake as one.
use crate::assemble::Assembled;
use crate::fault::attempt;
use crate::jsm::*;
use crate::plan::{AxlesFn, SpeedFn};
use crate::problem::VehicleProblem;
use crate::segments::G;
use crate::suspension::wishbone::{at, Corner};
use crate::tire::model::tire_rate;
use crate::v3::*;
use crate::vehicle::powertrain::*;
use crate::vehicle::vehicle::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Motor { #[serde(default)] pub powertrain: Option<Powertrain>, pub corners: Vec<CornerId>, #[serde(default)] pub center_diff: Option<DiffType> }
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct SteerBrake { pub corners: Vec<CornerId>, pub from: f64, #[serde(default)] pub pull: Option<String> }
/// One engine or motor and the wheels it drives.
#[derive(Clone, Copy, Debug)]
pub struct DriveUnit { pub on: [bool; 4], pub engine: Option<(Powertrain, f64)>, pub top: Option<f64>, pub center_diff: DiffType }
impl DriveUnit {
    pub fn count(&self) -> f64 { self.on.iter().filter(|&&b| b).count() as f64 }
    /// Its push at a speed; none = as much as asked.
    pub fn force(&self, v: f64) -> Option<f64> { self.engine.map(|(pt, r)| wheel_drive(&pt, v, r).force) }
}
fn driven(p: &VehicleProblem, k: usize) -> bool { p.settings[k].drive != DriveMount::None }
fn radius_of(asm: &Assembled, ids: &[usize]) -> f64 { ids.iter().fold(0.0, |a, &k| a + (asm.chars[k].wheel_center.y - asm.chars[k].contact_point.y)) / ids.len() as f64 / 1000.0 }
pub fn drive_units(p: &VehicleProblem, asm: &Assembled) -> Vec<DriveUnit> {
    let unit = |ids: &[usize], pt: Option<Powertrain>, cd: DiffType| {
        let r = radius_of(asm, ids);
        DriveUnit { on: std::array::from_fn(|k| ids.contains(&k)), engine: pt.map(|p| (p, r)), top: pt.map(|p| rpm_top_speed(&p, r)), center_diff: cd }
    };
    let extra: Vec<(&Motor, Vec<usize>)> = p.motors.iter().map(|m| (m, m.corners.iter().map(|c| c.k()).filter(|&k| driven(p, k)).collect::<Vec<_>>())).filter(|x| !x.1.is_empty()).collect();
    let first: Vec<usize> = (0..4).filter(|&k| driven(p, k) && !extra.iter().any(|x| x.1.contains(&k))).collect();
    let mut out = vec![];
    if !first.is_empty() { out.push(unit(&first, p.powertrain, p.center_diff)); }
    out.extend(extra.iter().map(|(m, ids)| unit(ids, m.powertrain, m.center_diff.unwrap_or_default())));
    out
}
pub fn driven_radius(p: &VehicleProblem, asm: &Assembled) -> f64 { let ids: Vec<usize> = (0..4).filter(|&k| driven(p, k)).collect(); radius_of(asm, if ids.is_empty() { &[0, 1, 2, 3] } else { &ids }) }
/// Every engine's push together at a speed (N); none = not limited.
pub fn powertrain_force(p: &VehicleProblem, asm: &Assembled) -> Option<SpeedFn> {
    if !p.motors.is_empty() {
        let units = drive_units(p, asm);
        if units.is_empty() || units.iter().any(|u| u.engine.is_none()) { return None; }
        return Some(Arc::new(move |v| units.iter().fold(0.0, |a, u| a + u.force(v).unwrap())));
    }
    let pt = p.powertrain.filter(|_| (0..4).any(|k| driven(p, k)))?;
    let r = driven_radius(p, asm);
    Some(Arc::new(move |v| wheel_drive(&pt, v, r).force))
}
/// Each axle's most push, with more than one motor.
pub fn axle_push(p: &VehicleProblem, asm: &Assembled) -> Option<AxlesFn> {
    if p.motors.is_empty() { return None; }
    let units = drive_units(p, asm);
    if units.len() < 2 { return None; }
    let split = p.drive_split;
    Some(Arc::new(move |v| {
        let (mut front, mut rear) = (0.0, 0.0);
        for u in &units {
            let f = u.force(v).map_or(INF, |x| max(0.0, x));
            let (on_f, on_r) = (u.on[FL] || u.on[FR], u.on[RL] || u.on[RR]);
            if on_f && on_r { let (lo, hi) = drive_band(u.center_diff, split); front += f * hi; rear += f * (1.0 - lo); } else if on_f { front += f; } else { rear += f; }
        }
        (front, rear)
    }))
}
/// Whether braking a wheel brakes the one across from it too.
pub fn tied_to_partner(settings: &Cor<Mounts>, diff: &EndsOpt<DiffType>, k: usize) -> bool {
    if settings[k].brake == BrakeMount::Driveline { return true; }
    *diff.at(is_front(k)) == Some(DiffType::Locked) && settings[k].drive == DriveMount::Chassis && settings[PARTNER[k]].drive == DriveMount::Chassis
}
/// Where a wheel's brake and drive sit.
#[derive(Clone, Copy, serde::Deserialize)]
pub struct Mounts { #[serde(default)] pub brake: BrakeMount, #[serde(default)] pub drive: DriveMount }
/// What the ties are read from.
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TieIn { pub settings: Cor<Mounts>, #[serde(default)] pub diff: EndsOpt<DiffType>, #[serde(default)] pub steer_brakes: Vec<SteerBrakeOn> }
impl TieIn { pub fn of(p: &VehicleProblem) -> TieIn { TieIn { settings: Cor::from_fn(|k| Mounts { brake: p.settings[k].brake, drive: p.settings[k].drive }), diff: p.diff, steer_brakes: p.steer_brakes.iter().map(|b| SteerBrakeOn { corners: b.corners.to_vec() }).collect() } } }
#[derive(serde::Deserialize)] pub struct SteerBrakeOn { pub corners: Vec<CornerId> }
pub fn steer_brakes_tied(p: &TieIn) -> Vec<CornerId> { (0..4).map(CornerId::of).filter(|c| p.steer_brakes.iter().any(|b| b.corners.contains(c)) && tied_to_partner(&p.settings, &p.diff, c.k())).collect() }
/// How far behind the patch the side force acts (m).
pub fn pneumatic_trail(p: &VehicleProblem) -> f64 {
    if let Some(t) = p.pneumatic_trail.filter(|&t| t > 0.0) { return t / 1000.0; }
    let Some(d) = &p.designs[p.roots[FL].k()] else { return 0.0 };
    attempt(|| {
        let st = Corner::new(d.geometry.clone()).ok()?.solve(&at(0.0, 0.0), None);
        if !st.solve.converged() { return None; }
        let r = d.profile.radius / 1000.0;
        let front = min(1.0, max(0.0, 1.0 + p.cg.z / max(p.wheelbase, 1.0)));
        let fz = (p.mass * G * front) / 2.0;
        let kt = tire_rate(&d.model, &d.profile, st.spin_axis.y, fz) * 1000.0;
        let a = sqrt(max(0.0, 2.0 * r * (fz / max(kt, 1.0))));
        Some(if a.is_finite() { a / 3.0 } else { 0.0 })
    }).ok().flatten().unwrap_or(0.0)
}
