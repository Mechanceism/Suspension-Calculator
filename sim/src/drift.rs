//! A drift held steady: the speed, countersteer and push a car needs for a sideslip in a turn, or why it can't.
use crate::assemble::Assembled;
use crate::jsm::*;
use crate::plan::{PlanCar, SpeedFn};
use crate::problem::VehicleProblem;
use crate::segments::G;
use crate::tire::magic::*;
use crate::v3::*;
use crate::vehicle::aero::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

type AirFn = Arc<dyn Fn(f64) -> (f64, f64, f64) + Send + Sync>;
#[derive(Clone)]
pub struct DriftCar {
    pub mass: f64, pub wheelbase: f64, pub to_front: f64, pub cg_height: f64, pub front: (TireGrip, Option<f64>), pub rear: (TireGrip, Option<f64>),
    pub drive: Option<SpeedFn>, pub driven_rear: bool, pub lock: Option<f64>, /** Drag, front and rear push down. */ pub aero: Option<AirFn>, pub rolling_resistance: f64,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriftState { pub beta: f64, pub v: f64, pub countersteer: f64, pub push: f64, pub rear_side: f64, pub front_use: f64, pub resist: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub catch: Option<f64> }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum DriftPlan { Cant { why: String, beta: f64, #[serde(default, skip_serializing_if = "Option::is_none")] most: Option<DriftState> }, Held(DriftState) }
pub const DRIFT_AIM_MIN: f64 = (5.0 * PI) / 180.0;
pub const LOCK_SHARE: f64 = 0.75;
const DEG: f64 = 180.0 / PI;
impl DriftPlan {
    pub fn held(&self) -> Option<&DriftState> { match self { DriftPlan::Held(d) => Some(d), _ => None } }
    /// The drift the driver aims for: the asked one, or the most this car holds.
    pub fn aim(&self) -> Option<&DriftState> { match self { DriftPlan::Held(d) => Some(d), DriftPlan::Cant { most, .. } => most.as_ref().filter(|m| m.beta >= DRIFT_AIM_MIN) } }
    pub fn text(&self) -> String {
        let f = |x: f64, d| fixed(x, d);
        match self {
            DriftPlan::Cant { why, beta, most } => format!("this car can't hold a {}° drift here: {why}{}", f(beta * DEG, 0), match (self.aim(), most) {
                (Some(a), _) => format!("; the driver aims for {}", DriftPlan::Held(*a).text()),
                (None, Some(m)) => format!(" (it holds {}° at {} km/h: too little to aim for)", f(m.beta * DEG, 0), f(m.v * 3.6, 0)),
                _ => String::new(),
            }),
            DriftPlan::Held(d) => {
                let steer = if d.countersteer >= 0.0 { format!("{}° of countersteer", f(d.countersteer * DEG, 0)) } else { format!("the wheels still {}° into the turn", f(-d.countersteer * DEG, 0)) };
                format!("a {}° drift held at {} km/h: {steer}, the rears pushing {} kN", f(d.beta * DEG, 0), f(d.v * 3.6, 0), f(d.push / 1000.0, 1))
            }
        }
    }
}
pub fn drift_car(p: &VehicleProblem, asm: &Assembled, car: &PlanCar) -> DriftCar {
    let axle = |k: usize| { let t = &asm.corners[k].tire; (t.grip.clone().or_else(|| p.tire_grip.clone()).unwrap_or_default(), t.model.pressure()) };
    let l = car.wheelbase / 1000.0;
    let tb = crate::steer::steer_table(p, asm);
    let lock = if tb.ideal || tb.none || tb.eff.is_empty() { None } else { Some(min(tb.eff[0].abs(), tb.eff[tb.eff.len() - 1].abs())) };
    let aero = p.aero.as_ref().map(|a| -> AirFn {
        let (a, rh, wb) = (a.clone(), (-asm.ground_y, -asm.ground_y), p.wheelbase);
        Arc::new(move |v| { let f = aero_forces(&AeroInput { model: a.model.clone(), rho: a.rho, speed: v }, rh, rh, 0.0, 0.0, wb); (f.drag, -f.lift_f, -f.lift_r) })
    });
    DriftCar { mass: car.mass, wheelbase: l, to_front: l * (1.0 - car.front_share), cg_height: car.cg_height / 1000.0, front: axle(FL), rear: axle(RL), drive: car.drive.clone(), driven_rear: car.driven_rear, lock, aero, rolling_resistance: car.rolling_resistance }
}
#[allow(non_snake_case)]
pub fn drift_steady(c: &DriftCar, R: f64, beta: f64) -> DriftPlan {
    let b0 = beta.abs();
    let cant = |why: String| DriftPlan::Cant { why, beta: b0, most: None };
    if !c.driven_rear { return cant("it has no driven rear wheels to hold it with".into()); }
    if !(R > 0.0) || !(b0 > 0.0) { return cant("not a turn".into()); }
    let (m, L, a, h) = (c.mass, c.wheelbase, c.to_front, c.cg_height);
    let b = L - a;
    let (sb, cb) = (sin(b0), cos(b0));
    let (alpha_r, theta_f) = (atan(tan(b0) + b / (R * cb)), atan(tan(b0) - a / (R * cb)));
    let f_in = |fz: f64| MFInputs { fz, gamma: 0.0, pressure: c.front.1 };
    let r_in = |fz: f64| MFInputs { fz, gamma: 0.0, pressure: c.rear.1 };
    let (mut v2, mut dc, mut fxr, mut fyr, mut usage, mut resist) = (G * R, 0.0, 0.0, 0.0, 0.0, 0.0);
    for _ in 0..60 {
        let ac = v2 / R; let (ax, ay) = (ac * sb, ac * cb);
        let ae = c.aero.as_ref().map_or((0.0, 0.0, 0.0), |f| f(sqrt(v2)));
        let w = m * G + ae.1 + ae.2;
        let nr = min(w, max(0.0, (m * (G * a + ax * h)) / L + ae.2)); let nf = w - nr;
        resist = ae.0 + c.rolling_resistance * w;
        fyr = (m * ay * a) / L;
        let fyf = (m * ay * b) / (L * cos(dc));
        fxr = m * ax - fyf * sin(dc) + resist;
        let (px, py) = (2.0 * peaks(&c.rear.0, &r_in(nr / 2.0)).x, 2.0 * lateral(&c.rear.0, alpha_r, &r_in(nr / 2.0)).abs());
        if !(px > 0.0) || !(py > 0.0) { return cant("the rears have no grip at that load".into()); }
        let e = hypot2(max(0.0, fxr) / px, fyr / py);
        let (pk, a_pk) = (peaks(&c.front.0, &f_in(nf / 2.0)).y, peak_slips(&c.front.0, &f_in(nf / 2.0)).0.abs());
        let per = fyf / 2.0;
        usage = if pk > 0.0 { per / pk } else { INF };
        let mut alpha_f = a_pk;
        if usage < 1.0 {
            let (mut lo, mut hi) = (0.0, a_pk);
            for _ in 0..50 { let mid = (lo + hi) / 2.0; if lateral(&c.front.0, mid, &f_in(nf / 2.0)).abs() < per { lo = mid; } else { hi = mid; } }
            alpha_f = (lo + hi) / 2.0;
        }
        let dc_new = theta_f - alpha_f;
        let done = (e - 1.0).abs() < 1e-9 && (dc_new - dc).abs() < 1e-9;
        dc = dc_new;
        v2 /= max(e, 1e-6);
        if done { break; }
    }
    let v = sqrt(v2);
    if !(usage <= 1.0) { return cant(format!("the front tires can't hold the nose in (they'd need {}× their grip)", fixed(usage, 2))); }
    if !(fxr - resist > 0.0) { return cant("the rears wouldn't need pushing past their grip at that angle (a grip turn, not a drift)".into()); }
    let avail = c.drive.as_ref().map_or(INF, |d| d(v));
    if avail < fxr { return cant(format!("the engine can't push the rears past their grip at {} km/h (it needs {} kN, it gives {} kN)", fixed(v * 3.6, 0), fixed(fxr / 1000.0, 1), fixed(avail / 1000.0, 1))); }
    if let Some(lock) = c.lock.filter(|l| dc > LOCK_SHARE * l) { return cant(format!("it needs {}° of countersteer and the steering stops at {}° (a quarter kept to catch it with)", fixed(dc * DEG, 0), fixed(lock * DEG, 0))); }
    DriftPlan::Held(DriftState { beta: b0, v, countersteer: dc, push: fxr, rear_side: fyr, front_use: usage, resist, catch: None })
}
pub fn drift_plan(c: &DriftCar, r: f64, beta: f64) -> DriftPlan {
    let d = drift_steady(c, r, beta);
    if let DriftPlan::Held(h) = d { return DriftPlan::Held(with_catch(c, r, h)); }
    if !c.driven_rear { return d; }
    let mut deg = (beta.abs() * DEG).ceil() - 1.0;
    while deg >= 2.0 {
        if let DriftPlan::Held(m) = drift_steady(c, r, deg / DEG) { if let DriftPlan::Cant { why, beta, .. } = d { return DriftPlan::Cant { why, beta, most: Some(with_catch(c, r, m)) }; } }
        deg -= 1.0;
    }
    d
}
/// The widest angle full lock still catches.
fn with_catch(c: &DriftCar, r: f64, d: DriftState) -> DriftState {
    let Some(lock) = c.lock else { return d };
    const STEP: f64 = 0.25 / DEG; const MOST: f64 = 20.0 / DEG;
    let full = DriftCar { lock: Some(lock / LOCK_SHARE), ..c.clone() };
    let mut most = d.beta;
    let mut b = d.beta + STEP;
    while b <= d.beta + MOST { if drift_steady(&full, r, b).held().is_none() { break; } most = b; b += STEP; }
    DriftState { catch: Some(most), ..d }
}
