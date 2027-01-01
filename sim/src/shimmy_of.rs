//! The car's own numbers for the shimmy and the steering's return.
use crate::assemble::Geometries;
use crate::fault::attempt;
use crate::jsm::*;
use crate::problem::VehicleProblem;
use crate::segments::G;
use crate::suspension::characteristics::characteristics;
use crate::suspension::effort::{steering_effort, EffortSpec};
use crate::suspension::wishbone::*;
use crate::tire::magic::*;
use crate::tire::model::tire_rate;
use crate::v3::*;
use crate::vehicle::shimmy::*;
use crate::vehicle::steer_return::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ShimmySpec { pub stiffness: f64, pub damper: f64, pub steering_wheel_inertia: f64, pub hands_on: bool, pub wear: Wear, pub max_speed: f64, pub imbalance: f64, pub check: bool }
const HANDS: Hands = Hands { stiffness: 20.0, damping: 2.0 };
fn front_share(p: &VehicleProblem) -> f64 { 1.0 + p.cg.z / max(p.wheelbase, 1.0) }
fn cornering(m: &TireGrip, fz: f64) -> f64 { lateral(m, 0.005, &MFInputs { fz, gamma: 0.0, pressure: None }).abs() }
pub fn shimmy_params(p: &VehicleProblem, geoms: Option<&Geometries>, sp: &ShimmySpec) -> Option<ShimmyParams> {
    let steering = p.steering.as_ref().filter(|s| s.steers(FL))?;
    let root = p.roots[FL].k();
    let d = p.designs[root].as_ref()?;
    let g = geoms.and_then(|g| g[root].as_ref()).unwrap_or(&d.geometry);
    let corner = attempt(|| Corner::new(g.clone()).ok()).ok().flatten()?;
    let st = corner.solve(&CornerInputs::default(), None);
    if !st.solve.converged() { return None; }
    let ch = characteristics(&st);
    let eff = steering_effort(&corner, &st, &EffortSpec { c_factor: steering.per_rev(0.0), mu: 1.0, load: 1.0, lateral_g: 0.0, pneumatic_trail: 0.0, tire: None, assist: None }, false);
    let ratio = eff.map(|e| e.ratio).filter(|&r| r > 0.0).unwrap_or(1.0 / 15.0);
    let (r, w) = (d.profile.radius / 1000.0, d.profile.width / 1000.0);
    let apart = d.profile.dual().map_or(0.0, |s| sq(s / 2000.0));
    let fz = (p.mass * G * min(1.0, max(0.0, front_share(p)))) / 2.0;
    let mf = p.tire_grip.clone().unwrap_or_default();
    let ca = cornering(&mf, fz) / 0.005;
    let kt = tire_rate(&d.model, &d.profile, st.spin_axis.y, fz) * 1000.0;
    let a = sqrt(max(0.0, 2.0 * r * (fz / max(kt, 1.0))));
    let tp = match p.pneumatic_trail { Some(t) if t > 0.0 => t / 1000.0, _ => a / 3.0 };
    let relax = p.ride.and_then(|r| r.relaxation).unwrap_or(0.0);
    let sigma = if relax > 0.0 { relax / 1000.0 } else { 1.3 * r };
    let mu = max(1.0, d.unsprung_mass); let mwt = 0.6 * mu;
    let d_off = if ch.kingpin_offset_at_wheel_center.is_finite() { ch.kingpin_offset_at_wheel_center / 1000.0 } else { 0.0 };
    let knuckle = 2.0 * (mwt * (r * r / 4.0 + w * w / 12.0 + apart) + 0.8 * mu * d_off * d_off);
    let r2 = 1.0 / (ratio * ratio);
    let axle = (g.kind.unwrap_or_default().is_beam() && g.steered_axle == Some(true)).then(|| {
        let half = ch.contact_point.x.abs() / 1000.0;
        let two = g.second.as_ref();
        let mean = |x: &crate::vehicle::vehicle::DamperSpec| (x.bump + x.rebound) / 2.0;
        let cd = d.damping.as_ref().map_or(0.0, mean) + two.and_then(|u| u.damping.as_ref()).map_or(0.0, mean);
        let ks = d.spring_rate + two.and_then(|u| u.spring_rate).unwrap_or(0.0);
        ShimmyAxle {
            inertia: 2.0 * mu * half * half, stiffness: 2.0 * (kt + ks * 1000.0) * half * half, damping: 2.0 * cd * half * half,
            height: match ch.roll_center_height { Some(h) if h.is_finite() && h > 0.0 => h / 1000.0, _ => r },
        }
    });
    Some(ShimmyParams {
        trail: if ch.mechanical_trail.is_finite() { ch.mechanical_trail / 1000.0 } else { 0.0 }, pneumatic_trail: tp, relaxation: sigma, cornering: 2.0 * ca,
        knuckle_inertia: knuckle, wheel_inertia: max(1e-4, sp.steering_wheel_inertia) * r2, stiffness: sp.stiffness, free_play: 0.0, damper: sp.damper,
        hands: sp.hands_on.then_some(Hands { stiffness: HANDS.stiffness * r2, damping: HANDS.damping * r2 }),
        kingpin_offset: Some(d_off.abs()), spin_inertia: 0.6 * mwt * r * r, radius: r, axle,
    })
}
#[derive(Clone, Debug, Serialize)]
pub struct ShimmyReport { pub params: ShimmyParams, pub fresh: ShimmyScan, pub worn: ShimmyScan }
pub fn shimmy_report(p: &VehicleProblem, geoms: Option<&Geometries>, steps: usize) -> Option<ShimmyReport> {
    let sp = p.shimmy.as_ref()?;
    let params = shimmy_params(p, geoms, sp)?;
    let top = max(5.0, sp.max_speed);
    Some(ShimmyReport { params, fresh: shimmy_scan(&params, top, 3.0, steps), worn: shimmy_scan(&worn_params(&params, &sp.wear), top, 3.0, steps) })
}
/// The front wheels knocked at a speed: with new parts, and with worn ones.
pub fn shimmy_kicks(p: &VehicleProblem, u: f64, geoms: Option<&Geometries>) -> Option<(ShimmyKick, ShimmyKick)> {
    let sp = p.shimmy.as_ref()?;
    let params = shimmy_params(p, geoms, sp)?;
    let omega = u / max(params.radius, 1e-3);
    let imbalance = sp.imbalance * omega * omega * max(params.kingpin_offset.unwrap_or(0.0), 0.01);
    let worn = ShimmyParams { stiffness: params.stiffness * sp.wear.stiffness, damper: params.damper * sp.wear.damper, free_play: sp.wear.free_play, ..params };
    Some((shimmy_kick(&params, u, 0.0), shimmy_kick(&worn, u, imbalance)))
}
pub fn steer_return_of(p: &VehicleProblem, geoms: Option<&Geometries>) -> Option<SteerReturn> { steer_return(&steer_return_params(p, geoms)?) }
/// The steering's angle over that check, % of where it was let go, every 0.01 s.
pub fn steer_return_trace_of(p: &VehicleProblem, geoms: Option<&Geometries>) -> Option<Vec<(f64, f64)>> { steer_return_trace(&steer_return_params(p, geoms)?, 0.01) }
fn steer_return_params(p: &VehicleProblem, geoms: Option<&Geometries>) -> Option<SteerReturnParams> {
    let (sys, sp) = (p.steer_system.as_ref()?, p.shimmy.as_ref()?);
    if !(sys.return_speed > 0.0) { return None; }
    let sh = shimmy_params(p, geoms, &ShimmySpec { hands_on: false, ..*sp })?;
    let l = max(p.wheelbase, 1.0) / 1000.0;
    let share = min(0.95, max(0.05, front_share(p)));
    let fz_r = (p.mass * G * (1.0 - share)) / 2.0;
    let cr = (2.0 * cornering(&p.tire_grip_rear.clone().or_else(|| p.tire_grip.clone()).unwrap_or_default(), fz_r)) / 0.005;
    let ratio = if sh.wheel_inertia > 0.0 { sqrt(max(1e-6, sp.steering_wheel_inertia) / sh.wheel_inertia) } else { 1.0 / 15.0 };
    Some(SteerReturnParams {
        u: sys.return_speed, ay: sys.return_g * G, m: p.mass, Iz: max(1.0, p.ride.and_then(|r| r.yaw_inertia).unwrap_or(p.mass * l * l / 4.0)),
        a: l * (1.0 - share), b: l * share, Cf: sh.cornering, Cr: cr, trail: sh.trail + sh.pneumatic_trail, inertia: sh.knuckle_inertia + sh.wheel_inertia, damping: sh.damper,
        friction: sys.friction / max(ratio, 1e-3), lock: 0.0,
    })
}
