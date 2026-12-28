//! When the car tips: the lateral g at which the inside wheels lift, and the speed at which hitting a curb rolls it.
use super::vehicle::*;
use crate::jsm::*;
use crate::segments::G;
use crate::v3::*;
use serde::Serialize;

/// How much load the lighter inside wheel still has, as a share of the car's weight (a hundredth counts as lifted).
pub fn inside_margin(input: &VehicleInput, r: &VehicleResult) -> f64 {
    let w = input.total_mass * G;
    [FL, RL].iter().fold(INF, |a, &k| min(a, (r.corners[k].tire_load - input.corners[k].unsprung_mass * G) / w)) - 0.01
}
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RolloverBasis { pub mass: f64, pub cg_height: f64, pub half_track: f64, pub roll_inertia: f64 }
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RolloverStats { pub ssf: f64, pub lift_off_g: Option<f64>, pub tipping_angle: f64, pub trip_speed: f64, pub basis: RolloverBasis }
pub fn rollover_stats(input: &VehicleInput, roll_inertia: f64) -> Option<RolloverStats> {
    let rest = solve_vehicle(input, &Default::default());
    if !rest.converged { return None; }
    let m = input.total_mass;
    let h = (input.cg.y - input.ground_y) / 1000.0;
    let half_track = (0..4).fold(0.0, |a, k| a + rest.corners[k].contact.x.abs()) / 4.0 / 1000.0;
    if !(h > 0.0) || !(half_track > 0.0) { return None; }
    let mut i = max(0.0, roll_inertia);
    for k in 0..4 { let w = rest.corners[k].wheel_center; let (dx, dy) = (w.x / 1000.0, (w.y - input.cg.y) / 1000.0); i += input.corners[k].unsprung_mass * (dx * dx + dy * dy); }
    let ssf = half_track / h;
    let reach = hypot2(h, half_track);
    let ic = i + m * reach * reach;
    let trip_speed = sqrt(2.0 * m * G * (reach - h) * ic) / (m * h);
    let mut guess = rest.pose;
    let light = |g: f64, guess: &mut ChassisPose| -> Option<f64> {
        let q = VehicleInput { lateral_g: g, ..input.clone() };
        let r = solve_vehicle(&q, &VehicleSolveOptions { guess: Some(*guess), ..Default::default() });
        if !r.converged { return None; }
        *guess = r.pose;
        Some(inside_margin(&q, &r))
    };
    let mut lift_off_g = None;
    let (step, top) = (0.1, 1.2 * ssf);
    let (mut lo, mut g) = (0.0, step);
    while g <= top + 1e-9 {
        let Some(l) = light(g, &mut guess) else { break };
        if l <= 0.0 {
            let mut hi = g;
            let back = guess;
            for _ in 0..6 { let mid = (lo + hi) / 2.0; guess = back; if light(mid, &mut guess).is_none_or(|l| l <= 0.0) { hi = mid; } else { lo = mid; } }
            lift_off_g = Some((lo + hi) / 2.0);
            break;
        }
        lo = g;
        g += step;
    }
    Some(RolloverStats { ssf, lift_off_g, tipping_angle: (atan(half_track / h) * 180.0) / PI, trip_speed, basis: RolloverBasis { mass: m, cg_height: h * 1000.0, half_track: half_track * 1000.0, roll_inertia: i } })
}
