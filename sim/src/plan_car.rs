//! A state of a test solved and judged, and what the speed plan knows about the car.
use crate::assemble::*;
use crate::checks::*;
use crate::drift::*;
use crate::drives::*;
use crate::jsm::*;
use crate::plan::*;
use crate::problem::*;
use crate::ride_world::*;
use crate::segments::*;
use crate::steer::*;
use crate::v3::*;
use crate::vehicle::aero::{aero_forces, AeroInput};
use crate::vehicle::brakes::bias_at;
use crate::vehicle::powertrain::rpm_top_speed;
use crate::vehicle::vehicle::*;
use serde::Serialize;
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StateCorner { pub tire_load: f64, pub lateral_force: f64, pub longitudinal_force: f64, pub brake_force: f64, pub travel: f64, pub status: CornerStatus, pub inclination: f64, pub on_bump_stop: bool }
/// One moment of a test, solved and judged.
#[derive(Clone, Debug, Serialize)]
pub struct StateResult {
    pub state: RoadState, pub converged: bool, pub pose: Option<ChassisPose>, pub corners: Option<Cor<StateCorner>>, pub grip: Option<GripSummary>, pub findings: Vec<Finding>, pub severity: Severity, pub passed: bool, pub steer: Option<SteerNeed>,
    #[serde(skip)] pub raw: Option<Arc<VehicleResult>>,
}
impl StateResult {
    /// More was found: judged again.
    pub fn add(&mut self, extra: Vec<Finding>) {
        if extra.is_empty() { return; }
        self.findings.extend(extra); self.severity = worst_severity(&self.findings); self.passed = self.severity != Severity::Fail;
    }
}
fn solve_state(p: &VehicleProblem, asm: &Assembled, st: &RoadState, guess: Option<ChassisPose>) -> Option<VehicleResult> {
    let c = CaseLoad { lateral_g: st.lateral_g, braking_g: st.braking_g, accel_g: st.accel_g, gravity_scale: Some(st.gravity_scale), ground_offset: std::array::from_fn(|k| st.ground_offset[k].unwrap_or(0.0)), speed: st.speed };
    let e = solve_case(p, asm, &c, guess);
    if e.is_none() && guess.is_some() { solve_case(p, asm, &c, None) } else { e }
}
/// `seg`: the turn it's in, for the steering; `texts`: with what was found in words.
pub fn eval_state(p: &VehicleProblem, asm: &Assembled, mut st: RoadState, checks: &CheckProfile, guess: Option<ChassisPose>, seg: Option<&SegmentSpec>, texts: bool) -> StateResult {
    let e = solve_state(p, asm, &st, guess);
    let steer = seg.and_then(|s| steer_for_turn(p, asm, s.path, s.radius, slip_difference(e.as_ref())));
    if let Some(s) = &steer { st.rack = Some(s.rack_used); }
    let eff = RoadEffective { lateral_g: st.lateral_g, accel_g: st.accel_g, braking_g: st.braking_g, gravity_scale: st.gravity_scale };
    let findings = classify_state(&state_facts(p, asm, &eff, st.speed, &st.ground_offset, e.as_ref(), steer, None), checks, &|_| texts);
    let severity = worst_severity(&findings);
    let Some(r) = e else { return StateResult { state: st, converged: false, pose: None, corners: None, grip: None, findings, severity, passed: false, steer, raw: None } };
    let corners = Cor::from_fn(|k| { let c = &r.corners[k]; StateCorner { tire_load: c.tire_load, lateral_force: c.lateral_force, longitudinal_force: c.longitudinal_force, brake_force: c.brake_force, travel: c.travel, status: c.status, inclination: c.inclination, on_bump_stop: c.on_bump_stop } });
    StateResult { state: st, converged: true, pose: Some(r.pose), corners: Some(corners), grip: r.grip.clone(), findings, severity, passed: severity != Severity::Fail, steer, raw: Some(Arc::new(r)) }
}
fn bare_state(name: &str, speed: f64, ay: f64, e: RoadEffective) -> RoadState {
    RoadState { name: name.into(), segment: 0, speed, ay, ax: 0.0, lateral_g: e.lateral_g, braking_g: e.braking_g, accel_g: e.accel_g, gravity_scale: e.gravity_scale, ground_offset: Default::default(), grade: 0.0, bank: 0.0, at: None, rack: None, weight: None, checks: None }
}
/// The car as the speed plan sees it, its side grip measured in the test's own turns.
pub fn plan_car_of(p: &VehicleProblem, asm: &Assembled, target: f64, radii: &[f64]) -> Option<PlanCar> {
    let r = solve_state(p, asm, &bare_state("rest", 10.0, 0.0, RoadEffective { lateral_g: 0.0, accel_g: 0.0, braking_g: 0.0, gravity_scale: 1.0 }), None)?;
    let grip = r.grip.as_ref()?;
    let axle = |a: usize, b: usize| {
        let load = max(1.0, r.corners[a].tire_load) + max(1.0, r.corners[b].tire_load);
        let c = &grip.corners;
        ((c[a].cap_y + c[b].cap_y) / load, (c[a].cap_x + c[b].cap_x) / load, load)
    };
    let (fr, rr) = (axle(FL, FR), axle(RL, RR));
    let t = min(0.99, max(0.3, target));
    let turn_at = |ay: f64, radius: f64| {
        let v = sqrt(ay * G * radius);
        let a = solve_state(p, asm, &bare_state("turn", v, ay, road_effective(ay, 0.0, 0.0, 0.0, 0.0)), None)?.grip?.axles;
        (a.front > 0.05 && a.rear > 0.05).then_some(a)
    };
    let at_target = |radius: f64, mut g0: f64| {
        let mut a0 = turn_at(g0, radius)?;
        let mut best = (g0, a0);
        let miss = |a: Ends<f64>| (max(a.front, a.rear) - t).abs();
        let mut g1 = max(0.05, (g0 * t) / max(a0.front, a0.rear));
        for _ in 0..6 {
            if !(miss(best.1) >= 0.002) { break; }
            let Some(a1) = turn_at(g1, radius) else { break };
            if miss(a1) <= miss(best.1) { best = (g1, a1); }
            let (u0, u1) = (max(a0.front, a0.rear), max(a1.front, a1.rear));
            let slope = (u1 - u0) / (g1 - g0);
            let g2 = if slope > 1e-6 { g1 + (t - u1) / slope } else { g1 * sqrt(t / u1) };
            g0 = g1; a0 = a1; g1 = min(3.0 * g1, max(0.5 * g1, g2));
        }
        if miss(best.1) > 0.02 { return None; }
        Some((min(fr.0, best.0 / best.1.front), min(rr.0, best.0 / best.1.rear)))
    };
    let mut all: Vec<f64> = vec![];
    for &r in radii { if r > 0.5 && r.is_finite() { let q = round(r * 2.0) / 2.0; if !all.contains(&q) { all.push(q); } } }
    all.sort_by(|a, b| a.partial_cmp(b).unwrap());
    let mut pick: Vec<f64> = if all.len() <= 5 { all.clone() } else { (0..5).map(|k| all[round((k * (all.len() - 1)) as f64 / 4.0) as usize]).collect() };
    pick.dedup();
    let mut lateral_at: Vec<(f64, f64, f64)> = vec![];
    let mut warm = t * min(fr.0, rr.0);
    let none = pick.is_empty();
    if none { pick.push(20.0); }
    for radius in pick {
        let Some(m) = at_target(radius, 0.8 * warm) else { continue };
        lateral_at.push((radius, m.0, m.1));
        warm = t * min(m.0, m.1);
    }
    if lateral_at.is_empty() && !none { if let Some(m) = at_target(20.0, 0.8 * warm) { lateral_at.push((20.0, m.0, m.1)); } }
    let (mu_front, mu_rear) = lateral_at.last().map_or((fr.0, rr.0), |w| (w.1, w.2));
    let drive = powertrain_force(p, asm);
    let brakes = |a: usize, b: usize| p.settings[a].brake != BrakeMount::None || p.settings[b].brake != BrakeMount::None;
    let driven = |a: usize, b: usize| p.settings[a].drive != DriveMount::None || p.settings[b].drive != DriveMount::None;
    let gear_top = if !p.motors.is_empty() { drive_units(p, asm).iter().filter_map(|u| u.top).reduce(min) } else if drive.is_some() { p.powertrain.map(|pt| rpm_top_speed(&pt, driven_radius(p, asm))) } else { None };
    let rh = (-asm.ground_y, -asm.ground_y);
    Some(PlanCar {
        mu_front, mu_rear, mu_long_front: Some(fr.1), mu_long_rear: Some(rr.1), lateral_at: if lateral_at.len() > 1 { lateral_at } else { vec![] },
        front_share: fr.2 / (fr.2 + rr.2), cg_height: p.cg.height, wheelbase: p.wheelbase, track: Some(2.0 * dims_of(p, asm).half_track),
        brake_bias: bias_at(p.brake_bias, p.brake_bias_curve.as_ref(), 0.9 * max(fr.1, rr.1) * p.mass * G), drive_split: p.drive_split,
        drive_band: (p.center_diff != DiffType::Open).then(|| drive_band(p.center_diff, p.drive_split)),
        brakes_front: brakes(FL, FR), brakes_rear: brakes(RL, RR), driven_front: driven(FL, FR), driven_rear: driven(RL, RR),
        brake_force: p.brake_limit.map(|b| (b.front, b.rear)), mass: p.mass, rolling_resistance: p.rolling_resistance.unwrap_or(0.0),
        drive, gear_top, drive_axles: axle_push(p, asm),
        drag_area: p.aero.as_ref().map_or(0.0, |a| aero_forces(&AeroInput { model: a.model.clone(), rho: a.rho, speed: 10.0 }, rh, rh, 0.0, 0.0, p.wheelbase).drag / 100.0),
    })
}
/// The drift each turn driven as one can hold, worked out.
pub fn with_drift_plans(p: &VehicleProblem, asm: &Assembled, segments: Vec<SegmentSpec>) -> Vec<SegmentSpec> {
    let drifts = |sg: &SegmentSpec| sg.style == Some(DrivingStyle::Drift) && !sg.path.straight() && sg.radius > 0.0 && sg.lat().is_none();
    if !segments.iter().any(drifts) { return segments; }
    let Some(car) = plan_car_of(p, asm, 0.95, &[]) else { return segments };
    let dc = drift_car(p, asm, &car);
    segments.into_iter().map(|mut sg| { if drifts(&sg) { sg.drift = Some(Arc::new(drift_plan(&dc, sg.radius, (sg.style_values.unwrap_or(DEFAULT_STYLE_VALUES).drift_angle * PI) / 180.0))); } sg }).collect()
}
