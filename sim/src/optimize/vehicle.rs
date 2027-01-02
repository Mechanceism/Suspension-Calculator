//! The whole car's goals: how it does in its load cases, how far off that is, and moving the designs toward what's asked.
use super::corner::*;
use super::key_dims::*;
use super::least_squares::*;
use super::levels::*;
use super::search::*;
use crate::assemble::*;
use crate::checks::*;
use crate::fault::attempt;
use crate::jsm::*;
use crate::m3::Y_AXIS;
use crate::part_use::*;
use crate::problem::*;
use crate::ride_world::solve_case;
use crate::segments::{RoadState, G};
use crate::shimmy_of::*;
use crate::suspension::characteristics::*;
use crate::suspension::effort::*;
use crate::suspension::wishbone::CornerGeometry;
use crate::tire::grip::*;
use crate::tire::model::TireForceModel;
use crate::v3::*;
use crate::vehicle::drop_energy::*;
use crate::vehicle::rollover::inside_margin;
use crate::vehicle::steer_return::return_time_value;
use crate::vehicle::vehicle::*;
use serde::{Deserialize, Deserializer, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};
use crate::vehicle::steer_return::SteerReturn;

/// What has to be solved for a goal besides the load cases.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Uses { Cases, Limit, BrakeLimit, LiftOff, Drop }
macro_rules! vehicle_goals { ($($v:ident $tol:literal $how:ident $uses:ident),* $(,)?) => {
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub enum VehicleGoalKind { $($v),* }
    impl VehicleGoalKind {
        pub fn tolerance(self) -> f64 { match self { $(VehicleGoalKind::$v => $tol),* } }
        pub fn how(self) -> How { match self { $(VehicleGoalKind::$v => How::$how),* } }
        pub fn uses(self) -> Uses { match self { $(VehicleGoalKind::$v => Uses::$uses),* } }
    }
} }
vehicle_goals! { Grip 0.01 Maximize Cases, LateralLimit 0.01 Maximize Limit, BrakingLimit 0.01 Maximize BrakeLimit, ContactArea 0.01 Maximize Cases, Inclination 0.05 Meet Cases, Roll 0.02 Meet Cases, Lltd 0.5 Meet Cases, RollStiffness 0.5 Meet Cases, Pitch 0.02 Meet Cases,
    AntiDive 1.0 Meet Cases, AntiSquat 1.0 Meet Cases, TestReserve 1.0 Maximize Cases, TestTime 1.0 Minimize Cases, TestPass 1.0 Meet Cases, SteeringEffort 0.2 Limit Cases, ParkingEffort 0.5 Limit Cases, ScrubLimit 1.0 Limit Cases, Shimmy 0.005 AtLeast Cases, Recentering 0.05 AtLeast Cases,
    Rollover 0.01 AtLeast LiftOff, Drop 0.01 AtLeast Drop, ReturnTime 0.02 Limit Cases, ReturnOvershoot 0.5 Limit Cases, PartStrength 1.0 Limit Cases, BumpSteer 0.01 Meet Cases }
use VehicleGoalKind as V;
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct VehicleGoal {
    pub kind: VehicleGoalKind, pub target: f64, pub weight: f64, #[serde(default)] pub lo: Option<f64>, #[serde(default)] pub hi: Option<f64>,
    /** Only for these corners. */ #[serde(default)] pub corners: Vec<CornerId>, #[serde(default)] pub level: Level,
    /** G1 (round 42): what it asks of its value; none: the kind's usual way. */ #[serde(default, skip_serializing_if = "Option::is_none")] pub want: Option<Want>,
    /** G2: how far inside a bound to aim (the goal's unit). */ #[serde(default)] pub inside: f64,
}
impl VehicleGoal {
    /// The goal as its kind's own residuals take it, or None: its want takes the general way (the tests' own: always theirs).
    pub fn usual(&self) -> Option<VehicleGoal> {
        if matches!(self.kind, V::TestPass | V::TestReserve | V::TestTime) { return Some(self.clone()); }
        usual_of(self.kind.how(), self.want, self.target, self.lo, self.hi, self.inside).map(|(target, lo, hi)| VehicleGoal { target, lo, hi, ..self.clone() })
    }
    pub fn needs_start(&self) -> bool { self.kind.how() == How::Maximize || (!matches!(self.kind, V::TestPass | V::TestReserve | V::TestTime) && matches!(self.want, Some(Want::Lowest | Want::Highest))) }
}
/// What a limit is on: each design's number, or the car's.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(untagged)]
pub enum LimitKind { Design(GoalKind), Car(VehicleGoalKind) }
impl<'de> Deserialize<'de> for LimitKind {
    /// The car's meaning where both have the name, but for bump steer: each design's.
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let v = serde_json::Value::deserialize(d)?;
        match VehicleGoalKind::deserialize(&v) { Ok(k) if k != V::BumpSteer => Ok(LimitKind::Car(k)), _ => GoalKind::deserialize(&v).map(LimitKind::Design).map_err(serde::de::Error::custom) }
    }
}
impl LimitKind {
    fn steered(self) -> bool { matches!(self, LimitKind::Design(GoalKind::Kpi | GoalKind::Caster | GoalKind::ScrubRadius | GoalKind::Trail | GoalKind::CasterGain | GoalKind::Ackermann)) }
    fn tolerance(self) -> f64 { match self { LimitKind::Design(k) => k.tolerance(), LimitKind::Car(k) => k.tolerance() } }
    fn car(self) -> Option<VehicleGoalKind> { match self { LimitKind::Car(k) => Some(k), _ => None } }
    /// Read from the geometry alone, no load case solved.
    fn geometry_only(self) -> bool { self.car().is_none_or(|k| matches!(k, V::AntiDive | V::AntiSquat | V::Shimmy | V::ReturnTime | V::ReturnOvershoot | V::SteeringEffort | V::ParkingEffort | V::ScrubLimit | V::Recentering)) }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Bound { /** The app's row. */ #[serde(default)] pub id: String, pub kind: LimitKind, #[serde(flatten)] pub ends: Between, /** Only for these corners. */ #[serde(default)] pub corners: Vec<CornerId> }
#[derive(Clone, Debug, Serialize)]
pub struct ActiveBound { #[serde(skip_serializing_if = "String::is_empty")] pub id: String, pub root: Option<CornerId>, pub kind: LimitKind, pub side: Side, pub value: f64, pub bound: f64, #[serde(skip_serializing_if = "std::ops::Not::not")] pub held: bool, #[serde(skip_serializing_if = "Option::is_none")] pub set: Option<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CaseKind { Lateral, Braking, Accel, Combined, Exit, State }
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct Pair { #[serde(default, rename = "lateralG")] pub lateral_g: f64, #[serde(default, rename = "brakingG")] pub braking_g: f64, #[serde(default, rename = "accelG")] pub accel_g: f64 }
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(default)]
pub struct CaseWeights { pub lateral: Option<f64>, pub braking: Option<f64>, pub accel: Option<f64>, pub combined: Option<f64>, pub exit: Option<f64> }
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(default)]
pub struct Cases { #[serde(rename = "lateralG")] pub lateral_g: f64, #[serde(rename = "brakingG")] pub braking_g: f64, #[serde(rename = "accelG")] pub accel_g: f64, pub combined: Option<Pair>, pub exit: Option<Pair>, pub weights: CaseWeights }
#[derive(Clone, Debug, Deserialize)]
pub struct DesignGoal { pub root: CornerId, pub goal: Goal }
#[derive(Clone, Debug, Deserialize)]
pub struct VehicleHold { pub root: CornerId, #[serde(flatten)] pub hold: Hold }
/// What is asked of the car.
#[derive(Clone, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Ask {
    pub effort: CorOpt<EffortSpec>, pub design_goals: Vec<DesignGoal>, pub states: Vec<RoadState>, #[serde(rename = "limitBrakingG")] pub limit_braking_g: Option<f64>, pub drop_calibration: Option<f64>, pub cases: Cases, pub goals: Vec<VehicleGoal>, pub bounds: Vec<Bound>,
    pub variables: Vec<Variable>, pub holds: Vec<VehicleHold>, pub ranges: Vec<HoldRange>, pub grip: Option<GripModel>, pub keep_close: Option<f64>, pub max_iterations: Option<usize>, pub starts: Option<f64>,
    /** Round 41, T3: stop when three passes together gained less than this share of the cost. */ pub flat_stop: Option<f64>,
    /** Round 41, T3: passes between two full slope passes (the slopes updated from each step in between); none: every pass. */ pub broyden: Option<usize>,
    /** Where the search starts, when not at the car as it is. */ pub from: Option<Vec<f64>>,
}
/// The car and what's asked of it (one object in the app).
#[derive(Clone, Debug)]
pub struct OptProblem { pub car: Arc<VehicleProblem>, pub ask: Arc<Ask> }
impl<'de> Deserialize<'de> for OptProblem {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        use serde::de::Error;
        let v = serde_json::Value::deserialize(d)?;
        Ok(OptProblem { car: Arc::new(VehicleProblem::deserialize(&v).map_err(Error::custom)?), ask: Arc::new(Ask::deserialize(&v).map_err(Error::custom)?) })
    }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaseEval {
    pub name: String, pub kind: CaseKind, pub g: f64, #[serde(rename = "lateralG")] pub lateral_g: f64, #[serde(rename = "brakingG")] pub braking_g: f64, pub weight: f64, #[serde(skip_serializing_if = "Option::is_none")] pub state: Option<RoadState>,
    pub result: VehicleResult, /** From the patches; only when asked for. */ #[serde(skip_serializing_if = "Option::is_none")] pub grip: Option<Cor<PatchGrip>>,
}
impl CaseEval {
    fn most_used(&self) -> Option<f64> { self.result.grip.as_ref().map(|g| g.max_utilization) }
    fn outside(&self) -> [usize; 2] { if self.result.corners[FR].tire_load >= self.result.corners[FL].tire_load { [FR, RR] } else { [FL, RL] } }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum AxleName { Front, Rear }
#[derive(Clone, Copy, Debug, Serialize)]
pub struct LateralLimit { pub g: f64, pub axle: AxleName, pub other: f64, pub pose: ChassisPose, pub solves: usize }
#[derive(Clone, Copy, Debug, Serialize)]
pub struct LiftOff { pub g: f64, #[serde(skip_serializing_if = "Option::is_none")] pub pose: Option<ChassisPose>, pub solves: usize }
#[derive(Clone, Debug, Serialize)]
pub struct PartShare { pub id: CornerId, pub part: String, pub share: f64, pub case: String, pub own: bool }
/// The car in all its load cases. The outer option: looked at; the inner one: it could be found.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleEval {
    pub geometries: Geometries, pub cases: Vec<CaseEval>, pub chars: Cor<Characteristics>,
    #[serde(skip_serializing_if = "Option::is_none")] pub limit: Option<Option<LateralLimit>>, #[serde(skip_serializing_if = "Option::is_none")] pub brake_limit: Option<Option<LateralLimit>>, #[serde(skip_serializing_if = "Option::is_none")] pub lift_off: Option<Option<LiftOff>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub drop: Option<Option<DropEnergy>>, #[serde(skip_serializing_if = "Option::is_none")] pub parts: Option<Option<Vec<PartShare>>>,
    #[serde(skip)] pub shared: Shared,
}
/// The checks several goals (or one goal read twice) use, worked out once for each design: the steering let go,
/// the steered corners, each corner's bump travel, the shimmy damping. Kept with the design they belong to; a copy
/// starts empty.
#[derive(Default)]
pub struct Shared {
    steer_return: OnceLock<Option<SteerReturn>>,
    steered: Mutex<Vec<((Scope, Vec<GoalKind>), Vec<Option<CornerSamples>>)>>,
    bump: [OnceLock<Option<CornerSamples>>; 4],
    shimmy: OnceLock<Option<f64>>,
}
impl Clone for Shared { fn clone(&self) -> Self { Shared::default() } }
impl std::fmt::Debug for Shared { fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result { f.write_str("Shared") } }
impl VehicleEval {
    fn steer_return(&self, car: &VehicleProblem) -> Option<SteerReturn> { *self.shared.steer_return.get_or_init(|| steer_return_of(car, Some(&self.geometries))) }
    fn shimmy_zeta(&self, car: &VehicleProblem) -> Option<f64> { *self.shared.shimmy.get_or_init(|| shimmy_report(car, Some(&self.geometries), 15).map(|s| s.worn.min_zeta)) }
    fn bump(&self, car: &VehicleProblem, k: usize) -> Option<&CornerSamples> { self.shared.bump[k].get_or_init(|| self.geometries[k].as_ref().and_then(|g| bump_samples(car, g))).as_ref() }
}
/// Where the solves start from: the car as it began, so every design is judged from the same place.
#[derive(Clone, Debug, Default)]
pub struct Guesses { cases: HashMap<String, ChassisPose>, limit: Option<(f64, ChassisPose)>, brake_limit: Option<(f64, ChassisPose)>, lift_off: Option<(f64, Option<ChassisPose>)>, drop_rest: Option<ChassisPose>, part_rest: Option<ChassisPose> }

const BAR_UNIT: f64 = 1000.0 * (180.0 / PI);
/// The car with its settings among the variables at `x` (the points are in `geometries_at`).
pub fn problem_at(p: &OptProblem, x: &[f64]) -> Arc<VehicleProblem> {
    let mut q = p.car.clone();
    for (v, &val) in p.ask.variables.iter().zip(x) {
        let Some(root) = v.root else { continue };
        let k = root.k();
        match v.point.as_str() {
            "tirePressure" => if let Some(TireForceModel::Gas { conditions, .. }) = Arc::make_mut(&mut q).designs[k].as_mut().map(|d| &mut d.model) { conditions.set_pressure = val; },
            "rideHeight" => { let r = &mut Arc::make_mut(&mut q).ride_height; if is_front(k) { r.front = Some(val); } else { r.rear = Some(val); } }
            "springRate" if val > 0.0 => if let Some(d) = Arc::make_mut(&mut q).designs[k].as_mut() { d.spring_rate = val; },
            "barRate" => { let s = &mut Arc::make_mut(&mut q).shared; match &mut (if is_front(k) { &mut s.front } else { &mut s.rear }).anti_roll_bar { AntiRollBar::WheelRate { rate } => *rate = max(0.0, val), AntiRollBar::TorsionBar { bar_rate, .. } => *bar_rate = max(0.0, val) * BAR_UNIT, AntiRollBar::None => {} } }
            "dim:wheelbase" if val > 0.0 => { let w = p.car.wheelbase; let c = Arc::make_mut(&mut q); c.wheelbase = val; if w > 0.0 { c.cg.z = (c.cg.z * val) / w; } }
            "dim:groundClearance" => if let Some(r) = v.ref_ { let m = min(r.front, r.rear); let h = &mut Arc::make_mut(&mut q).ride_height; h.front = Some(val + r.front - m); h.rear = Some(val + r.rear - m); },
            _ => {}
        }
    }
    q
}
pub fn vehicle_variable_value(p: &VehicleProblem, v: &Variable, ride: Option<Ends<f64>>) -> f64 {
    let Some(k) = v.root.map(|r| r.k()) else { return f64::NAN };
    let d = p.designs[k].as_ref();
    match v.point.as_str() {
        "tirePressure" => d.and_then(|d| d.model.pressure()).unwrap_or(f64::NAN),
        "rideHeight" => if is_front(k) { p.ride_height.front.or(ride.map(|r| r.front)) } else { p.ride_height.rear.or(ride.map(|r| r.rear)) }.unwrap_or(f64::NAN),
        "springRate" => d.map_or(f64::NAN, |d| d.spring_rate),
        "barRate" => match (if is_front(k) { &p.shared.front } else { &p.shared.rear }).anti_roll_bar { AntiRollBar::WheelRate { rate } => rate, AntiRollBar::TorsionBar { bar_rate, .. } => bar_rate / BAR_UNIT, AntiRollBar::None => f64::NAN },
        "dim:wheelbase" => p.wheelbase,
        "dim:groundClearance" => v.ref_.map_or(f64::NAN, |r| min(r.front, r.rear)),
        _ => d.map_or(f64::NAN, |d| variable_value(&d.geometry, v)),
    }
}
/// Every design with its points at `x`.
pub fn geometries_at(p: &OptProblem, x: &[f64]) -> Geometries {
    let mut out = Geometries::default();
    for k in 0..4 {
        let Some(d) = &p.car.designs[k] else { continue };
        let (vars, xs): (Vec<&Variable>, Vec<f64>) = p.ask.variables.iter().zip(x).filter(|(v, _)| v.root.is_some_and(|r| r.k() == k)).map(|(v, &x)| (v, x)).unzip();
        out[k] = Some(with_variables(&d.geometry, &vars, &xs));
    }
    out
}
pub struct CaseSpec { pub name: String, pub kind: CaseKind, pub g: f64, pub load: CaseLoad, pub state: Option<RoadState>, pub weight: f64 }
pub fn case_list(a: &Ask) -> Vec<CaseSpec> {
    if !a.states.is_empty() {
        return a.states.iter().map(|s| CaseSpec {
            name: s.name.clone(), kind: CaseKind::State, g: hypot2(s.ay, s.ax), weight: s.weight.unwrap_or(1.0), state: Some(s.clone()),
            load: CaseLoad { lateral_g: s.lateral_g, braking_g: s.braking_g, accel_g: s.accel_g, gravity_scale: Some(s.gravity_scale), ground_offset: std::array::from_fn(|k| s.ground_offset[k].unwrap_or(0.0)), speed: s.speed },
        }).collect();
    }
    let (c, w) = (&a.cases, &a.cases.weights);
    let mut out = vec![];
    let mut add = |name: &str, kind: CaseKind, g: f64, (lateral_g, braking_g, accel_g): (f64, f64, f64), w: Option<f64>| out.push(CaseSpec { name: name.into(), kind, g, load: CaseLoad { lateral_g, braking_g, accel_g, ..Default::default() }, state: None, weight: max(0.0, w.unwrap_or(1.0)) });
    if c.lateral_g != 0.0 { add("lateral", CaseKind::Lateral, c.lateral_g, (c.lateral_g, 0.0, 0.0), w.lateral); }
    if c.braking_g != 0.0 { add("braking", CaseKind::Braking, c.braking_g, (0.0, c.braking_g, 0.0), w.braking); }
    if c.accel_g != 0.0 { add("accel", CaseKind::Accel, c.accel_g, (0.0, 0.0, c.accel_g), w.accel); }
    if let Some(b) = c.combined.filter(|b| b.lateral_g != 0.0 && b.braking_g != 0.0) { add("combined", CaseKind::Combined, hypot2(b.lateral_g, b.braking_g), (b.lateral_g, b.braking_g, 0.0), w.combined); }
    if let Some(b) = c.exit.filter(|b| b.lateral_g != 0.0 && b.accel_g != 0.0) { add("exit", CaseKind::Exit, hypot2(b.lateral_g, b.accel_g), (b.lateral_g, 0.0, b.accel_g), w.exit); }
    out
}
pub fn patch_grips(p: &VehicleProblem, m: &GripModel, r: &VehicleResult) -> Cor<PatchGrip> {
    Cor::from_fn(|k| { let c = &r.corners[k]; p.designs[p.roots[k].k()].as_ref().map_or_else(PatchGrip::default, |d| patch_grip(c.wheel_center, c.axis_world, vec3(0.0, c.ground_y, 0.0), Y_AXIS, &d.profile, c.tire_load, m)) })
}
const LIMIT_BRAKING_G: f64 = 0.5;
/// The steady lateral g at which the first axle runs out of grip.
pub fn lateral_limit(p: &VehicleProblem, asm: &Assembled, warm: (f64, Option<ChassisPose>), braking_g: f64) -> Option<LateralLimit> {
    let (mut guess, mut solves) = (warm.1, 0);
    let mut used = |g: f64| -> Option<(f64, Ends<f64>, ChassisPose, usize)> {
        solves += 1;
        let r = solve_case(p, asm, &CaseLoad { lateral_g: g, braking_g, ..Default::default() }, guess)?;
        let a = r.grip.as_ref()?.axles;
        guess = Some(r.pose);
        Some((max(a.front, a.rear), a, r.pose, solves))
    };
    let found = |g: f64, r: &(f64, Ends<f64>, ChassisPose, usize)| Some(LateralLimit { g, axle: if r.1.front >= r.1.rear { AxleName::Front } else { AxleName::Rear }, other: min(r.1.front, r.1.rear), pose: r.2, solves: r.3 });
    if braking_g > 0.0 { if let Some(r) = used(0.01).filter(|r| r.0 >= 1.0) { return found(0.0, &r); } }
    let (mut lo, mut hi) = (0.0, 5.0);
    let mut g0 = if warm.0 > 0.05 && warm.0 < hi { warm.0 } else { 1.0 };
    let mut u0 = used(g0)?.0;
    let mut g1 = min(hi, max(0.05, g0 / max(u0, 1e-3)));
    for _ in 0..10 {
        if u0 < 1.0 { lo = max(lo, g0); } else { hi = min(hi, g0); }
        let r1 = used(g1)?;
        let u1 = r1.0;
        if (u1 - 1.0).abs() < 1e-7 || hi - lo < 1e-7 { return found(g1, &r1); }
        if u1 < 1.0 { lo = max(lo, g1); } else { hi = min(hi, g1); }
        let slope = (u1 - u0) / (g1 - g0);
        let mut g2 = if slope > 1e-6 { g1 + (1.0 - u1) / slope } else { (lo + hi) / 2.0 };
        if !(g2 > lo && g2 < hi) { g2 = (lo + hi) / 2.0; }
        g0 = g1; u0 = u1; g1 = g2;
    }
    None
}
const LIFT_OFF_MAX: f64 = 4.0;
/// The steady lateral g at which the inside wheels lift.
pub fn lift_off_g(p: &VehicleProblem, asm: &Assembled, warm: Option<(f64, Option<ChassisPose>)>) -> Option<LiftOff> {
    let mut solves = 0;
    let mut at = |g: f64, from: Option<ChassisPose>| {
        solves += 1;
        let input = vehicle_input_of(p, asm, &CaseLoad { lateral_g: g, ..Default::default() });
        let r = solve_vehicle(&input, &VehicleSolveOptions { guess: from, ..Default::default() });
        r.converged.then(|| (inside_margin(&input, &r), r.pose))
    };
    let (f, p0) = at(0.0, warm.and_then(|w| w.1))?;
    let (mut lo, mut flo, mut pose) = (0.0, f, Some(p0));
    let (mut hi, mut fhi) = (f64::NAN, None);
    if flo <= 0.0 { return Some(LiftOff { g: 0.0, pose, solves }); }
    let mut g = warm.map(|w| w.0).filter(|&g| g > 0.05 && g < LIFT_OFF_MAX).unwrap_or(1.0);
    for _ in 0..24 {
        let r = at(g, pose);
        if let Some((f, q)) = r.filter(|r| r.0 > 0.0) {
            lo = g; flo = f; pose = Some(q);
            if !hi.is_nan() { break; }
            if g >= LIFT_OFF_MAX { return Some(LiftOff { g: LIFT_OFF_MAX, pose, solves }); }
            g = min(LIFT_OFF_MAX, g * 1.25);
        } else {
            hi = g; fhi = r.map(|r| r.0);
            if lo > 0.0 || g <= 0.05 { break; }
            g = max(0.05, g * 0.8);
        }
    }
    if hi.is_nan() { return Some(LiftOff { g: lo, pose, solves }); }
    let between = |lo: f64, hi: f64, flo: f64, fhi: Option<f64>| match fhi { Some(fhi) if flo - fhi > 0.0 => lo + ((hi - lo) * flo) / (flo - fhi), _ => (lo + hi) / 2.0 };
    let mut side = 0;
    for _ in 0..40 {
        if !(hi - lo > 1e-6) { break; }
        let mut t = between(lo, hi, flo, fhi);
        if !(t > lo + 1e-9 && t < hi - 1e-9) { t = (lo + hi) / 2.0; }
        let r = at(t, pose);
        if let Some((_, q)) = r.filter(|r| r.0.abs() < 1e-9) { return Some(LiftOff { g: t, pose: Some(q), solves }); }
        if let Some((f, q)) = r.filter(|r| r.0 > 0.0) {
            lo = t; flo = f; pose = Some(q);
            if side == 1 { fhi = fhi.map(|f| f / 2.0); }
            side = 1;
        } else {
            hi = t; fhi = r.map(|r| r.0);
            if side == -1 { flo /= 2.0; }
            side = -1;
        }
    }
    Some(LiftOff { g: between(lo, hi, flo, fhi), pose, solves })
}
/// `guesses`: where to start; `keep`: note where this one ended, for the ones after. `patches`: with the grip of the contact patches.
pub fn evaluate_vehicle(ask: &Ask, p: &Arc<VehicleProblem>, geometries: Geometries, from: Option<&Guesses>, mut keep: Option<&mut Guesses>, patches: bool) -> Option<VehicleEval> {
    crate::live::check();
    let asm = assemble_vehicle(p, &geometries)?;
    let asked = |f: &dyn Fn(VehicleGoalKind) -> bool| ask.goals.iter().any(|g| f(g.kind)) || ask.bounds.iter().any(|b| b.kind.car().is_some_and(f));
    let uses = |u: Uses| asked(&|k| k.uses() == u);
    let patches = patches || asked(&|k| k == V::ContactArea);
    let model = ask.grip.unwrap_or(DEFAULT_GRIP);
    let mut cases = vec![];
    let mut poses = from.cloned().unwrap_or_default();
    for c in case_list(ask) {
        let r = solve_case(p, &asm, &c.load, poses.cases.get(&c.name).copied())?;
        if keep.is_some() { poses.cases.insert(c.name.clone(), r.pose); }
        cases.push(CaseEval { name: c.name, kind: c.kind, g: c.g, lateral_g: c.load.lateral_g, braking_g: c.load.braking_g, weight: c.weight, state: c.state, grip: patches.then(|| patch_grips(p, &model, &r)), result: r });
    }
    let named = |n: &str| poses.cases.get(n).copied();
    let warm = |w: Option<(f64, ChassisPose)>| w.map(|w| (w.0, Some(w.1)));
    let limit = uses(Uses::Limit).then(|| lateral_limit(p, &asm, warm(poses.limit).unwrap_or((1.0, named("lateral"))), 0.0));
    let brake_limit = uses(Uses::BrakeLimit).then(|| lateral_limit(p, &asm, warm(poses.brake_limit).unwrap_or((0.8, named("combined").or(named("lateral")))), ask.limit_braking_g.unwrap_or(LIMIT_BRAKING_G)));
    let lift_off = uses(Uses::LiftOff).then(|| lift_off_g(p, &asm, poses.lift_off));
    let rest = |guess: Option<ChassisPose>| { let i = vehicle_input_of(p, &asm, &CaseLoad::default()); let r = solve_vehicle(&i, &VehicleSolveOptions { guess, ..Default::default() }); (i, r) };
    let drop = uses(Uses::Drop).then(|| { let (i, r) = rest(poses.drop_rest); if r.converged { poses.drop_rest = Some(r.pose); } drop_energy(&i, &r, ask.drop_calibration.unwrap_or(1.0)) });
    let parts = asked(&|k| k == V::PartStrength).then(|| { let (_, r) = rest(poses.part_rest); if !r.converged { return None; } poses.part_rest = Some(r.pose); Some(part_shares(p, &asm, &cases, std::array::from_fn(|k| r.corners[k].tire_load))) });
    if let Some(k) = keep.as_mut() {
        if let Some(Some(l)) = &limit { poses.limit = Some((l.g, l.pose)); }
        if let Some(Some(l)) = &brake_limit { poses.brake_limit = Some((l.g, l.pose)); }
        if let Some(Some(l)) = &lift_off { poses.lift_off = Some((l.g, l.pose)); }
        **k = poses;
    }
    Some(VehicleEval { geometries, cases, chars: Cor::from_fn(|k| asm.chars[k]), limit, brake_limit, lift_off, drop, parts, shared: Shared::default() })
}
const PART_LIMIT: f64 = 4.5;
/// How much of its strength each part needs in the load cases, its safety factor included.
fn part_shares(p: &Arc<VehicleProblem>, asm: &Assembled, cases: &[CaseEval], load: [f64; 4]) -> Vec<PartShare> {
    let mut uses = PartUseTracker::new(p, asm, load, PART_LIMIT, |k, c| c.load_ratings(steer_rating(p, asm, k, load[k]).as_ref()));
    for (i, c) in cases.iter().enumerate() {
        let pose = &c.result.pose;
        let (cr, sr, cp, sp) = (cos(pose.roll), sin(pose.roll), cos(pose.pitch), sin(pose.pitch));
        for k in 0..4 {
            let r = &c.result.corners[k];
            let (x, y, z) = (r.lateral_force, r.tire_load, r.longitudinal_force);
            let (x1, y1) = (x * cr + y * sr, -x * sr + y * cr);
            let force = vec3(if is_left(k) { x1 } else { -x1 }, y1 * cp + z * sp, -y1 * sp + z * cp);
            uses.step(k, &PartMoment { fx: 0.0, fy: 0.0, load: r.tire_load, travel: r.travel, rack: c.state.as_ref().and_then(|s| s.rack).unwrap_or(0.0), force: Some(force) }, i as f64, i);
        }
    }
    (0..4).flat_map(|k| uses.run[k].iter().flat_map(|m| &m.0).map(|(part, w)| PartShare { id: CornerId::of(k), part: part.to_string(), share: w.used * uses.factor(k, part), case: cases[w.segment].name.clone(), own: uses.spec(k, part).is_some_and(|s| s.own()) }).collect::<Vec<_>>()).collect()
}
fn mean(v: &[f64]) -> f64 { if v.is_empty() { f64::NAN } else { v.iter().fold(0.0, |a, b| a + b) / v.len() as f64 } }
fn largest(v: impl Iterator<Item = f64>) -> f64 { v.fold(-INF, |a, b| max(a, b)) }
impl VehicleEval {
    fn weighted(&self, f: impl Fn(&CaseEval) -> f64) -> f64 {
        let tw = self.cases.iter().fold(0.0, |a, c| a + c.weight);
        if tw > 0.0 { self.cases.iter().fold(0.0, |a, c| a + c.weight * f(c)) / tw } else { mean(&self.cases.iter().map(f).collect::<Vec<_>>()) }
    }
    /// The hardest cornering case and the hardest braking one (the first among equals).
    fn hardest(&self, of: impl Fn(&CaseEval) -> f64) -> Option<&CaseEval> { self.cases.iter().filter(|c| of(c) > 0.05).fold(None, |b: Option<&CaseEval>, c| match b { Some(b) if !(of(c) > of(b)) => Some(b), _ => Some(c) }) }
    fn cornering(&self) -> Option<&CaseEval> { self.hardest(|c| c.lateral_g.abs()) }
    fn braking(&self) -> Option<&CaseEval> { self.hardest(|c| c.braking_g) }
}
fn lltd(c: &CaseEval) -> Option<f64> {
    let r = &c.result.corners;
    let (tf, tr) = ((r[FR].tire_load - r[FL].tire_load) / 2.0, (r[RR].tire_load - r[RL].tire_load) / 2.0);
    (tf + tr != 0.0).then(|| (100.0 * tf) / (tf + tr))
}
fn roll_stiffness_share(c: &CaseEval, chars: &Cor<Characteristics>) -> Option<f64> {
    let r = &c.result.corners;
    let part = |l: usize, rr: usize| {
        let total = (r[rr].tire_load - r[l].tire_load).abs() / 2.0;
        let track = (r[l].contact.x - r[rr].contact.x).abs();
        total - if track > 0.0 { ((r[l].lateral_force + r[rr].lateral_force).abs() * chars[l].roll_center_height.unwrap_or(0.0)) / track } else { 0.0 }
    };
    let (f, b) = (part(FL, FR), part(RL, RR));
    (f + b > 0.0).then(|| (100.0 * f) / (f + b))
}
fn anti(p: &VehicleProblem, e: &VehicleEval, dive: bool) -> Option<f64> {
    let h = p.cg.height;
    let ch = &e.chars;
    if dive {
        let ids: Vec<usize> = [FL, FR].into_iter().filter(|&k| p.settings[k].brake != BrakeMount::None).collect();
        if ids.is_empty() { return None; }
        return Some(mean(&ids.iter().map(|&k| tan(if p.settings[k].brake.on_chassis() { ch[k].anti_angle_wheel_center } else { ch[k].anti_angle_contact }) * (p.wheelbase / h) * p.brake_bias * 100.0).collect::<Vec<_>>()));
    }
    let driven = |ids: [usize; 2]| ids.into_iter().filter(|&k| p.settings[k].drive != DriveMount::None).collect::<Vec<_>>();
    let (rear, front) = (driven([RL, RR]), driven([FL, FR]));
    if rear.is_empty() { return None; }
    let (lo, hi) = drive_band(p.center_diff, p.drive_split);
    let static_front = if p.wheelbase > 0.0 { min(1.0, max(0.0, (p.wheelbase + p.cg.z) / p.wheelbase)) } else { 0.5 };
    let share = if front.is_empty() { 1.0 } else { 1.0 - if hi - lo > 1e-9 { min(hi, max(lo, static_front)) } else { lo } };
    Some(mean(&rear.iter().map(|&k| -tan(if p.settings[k].drive == DriveMount::Hub { ch[k].anti_angle_contact } else { ch[k].anti_angle_wheel_center }) * (p.wheelbase / h) * share * 100.0).collect::<Vec<_>>()))
}
fn over_travel(p: &VehicleProblem, samples: usize) -> SampleAt { SampleAt { droop: -p.droop.abs(), bump: p.bump.abs(), samples: Some(samples), ..Default::default() } }
fn bump_samples(p: &VehicleProblem, g: &CornerGeometry) -> Option<CornerSamples> { sample_corner(g, &over_travel(p, 9), Some(&[GoalKind::BumpSteer])) }
pub fn design_samples(p: &VehicleProblem, g: &CornerGeometry, goals: &[Goal]) -> Option<CornerSamples> { sample_corner(g, &SampleAt { wheelbase: Some(p.wheelbase), ..over_travel(p, 9) }, Some(&goals.iter().map(|g| g.kind).collect::<Vec<_>>())) }
fn steer_goal(k: VehicleGoalKind) -> Option<GoalKind> { Some(match k { V::SteeringEffort => GoalKind::SteeringEffort, V::ParkingEffort => GoalKind::ParkingEffort, V::ScrubLimit => GoalKind::ScrubLimit, V::Recentering => GoalKind::Recentering, _ => return None }) }
/// The designs a goal looks at, through its corners.
type Scope = [bool; 4];
fn roots_of(p: &VehicleProblem, corners: &[CornerId]) -> Scope { if corners.is_empty() { [true; 4] } else { std::array::from_fn(|r| corners.iter().any(|c| p.roots[c.k()].k() == r)) } }
/// Every steered design's steering numbers; none where it can't be built.
/// One sample serves every steering goal and limit the problem has (Parking, Steering and Scrub read the same
/// sweep; Recentering adds a weight-lift check), and it's kept with the design.
fn steered_samples(kind: GoalKind, p: &OptProblem, e: &VehicleEval, roots: Scope) -> Vec<Option<CornerSamples>> {
    let mut kinds: Vec<GoalKind> = vec![];
    for k in p.ask.goals.iter().map(|g| g.kind).chain(p.ask.bounds.iter().filter_map(|b| b.kind.car())).filter_map(steer_goal).chain([kind]) { if !kinds.contains(&k) { kinds.push(k); } }
    let key = (roots, kinds);
    if let Some(v) = e.shared.steered.lock().unwrap().iter().find(|x| x.0 == key).map(|x| x.1.clone()) { return v; }
    let v = steered_samples_of(&key.1, p, e, roots);
    e.shared.steered.lock().unwrap().push((key, v.clone()));
    v
}
fn steered_samples_of(kinds: &[GoalKind], p: &OptProblem, e: &VehicleEval, roots: Scope) -> Vec<Option<CornerSamples>> {
    (0..4).filter(|&r| roots[r]).filter_map(|r| {
        let (spec, g, d) = (p.ask.effort[r].as_ref()?, e.geometries[r].as_ref()?, p.car.designs[r].as_ref()?);
        let steering = EffortSpec { tire: spec.tire.clone().or_else(|| Some(EffortTire { profile: d.profile, model: d.model.clone() })), ..spec.clone() };
        Some(sample_corner(g, &SampleAt { samples: Some(3), steering: Some(steering), ..Default::default() }, Some(kinds)))
    }).collect()
}
/// A goal's number for the car; none when it has none (no such case, nothing steered).
pub fn vehicle_goal_value(kind: VehicleGoalKind, p: &OptProblem, e: &VehicleEval, corners: &[CornerId]) -> Option<f64> {
    let car = &*p.car;
    let ids: Vec<usize> = if corners.is_empty() { (0..4).collect() } else { corners.iter().map(|c| c.k()).collect() };
    let any = !e.cases.is_empty();
    match kind {
        V::Grip => any.then(|| e.weighted(|c| ids.iter().fold(0.0, |a, &k| a + c.result.grip.as_ref().map_or(0.0, |g| g.corners[k].capacity))) / (car.mass * G)),
        V::LateralLimit => e.limit.flatten().map(|l| l.g), V::BrakingLimit => e.brake_limit.flatten().map(|l| l.g),
        V::ContactArea => any.then(|| e.weighted(|c| ids.iter().fold(0.0, |a, &k| a + c.grip.as_ref().map_or(0.0, |g| g[k].area))) / 100.0),
        V::Inclination => { let c = e.cornering()?; let out: Vec<f64> = c.outside().into_iter().filter(|&k| ids.iter().any(|&x| is_front(x) == is_front(k))).map(|k| deg(c.result.corners[k].inclination)).collect(); (!out.is_empty()).then(|| mean(&out)) }
        V::Roll => e.cornering().map(|c| deg(c.result.pose.roll).abs() / c.lateral_g.abs()),
        V::TestPass => any.then(|| 100.0 * largest(e.cases.iter().map(|c| c.most_used().unwrap_or(0.0)))),
        V::TestReserve => any.then(|| 100.0 * e.weighted(|c| 1.0 - c.most_used().unwrap_or(1.0))),
        V::TestTime => None,
        V::Lltd => e.cornering().and_then(lltd), V::RollStiffness => e.cornering().and_then(|c| roll_stiffness_share(c, &e.chars)),
        V::Pitch => e.braking().map(|c| deg(c.result.pose.pitch)),
        V::AntiDive => anti(car, e, true), V::AntiSquat => anti(car, e, false),
        V::Shimmy => e.shimmy_zeta(car),
        V::ReturnTime => e.steer_return(car).map(|r| return_time_value(&r)), V::ReturnOvershoot => e.steer_return(car).map(|r| r.overshoot),
        V::SteeringEffort | V::ParkingEffort | V::ScrubLimit | V::Recentering => {
            let k = steer_goal(kind)?;
            let v: Vec<Option<f64>> = steered_samples(k, p, e, roots_of(car, corners)).iter().map(|s| s.as_ref().and_then(|s| goal_value(k, s, 0.0))).collect();
            if v.is_empty() { return None; }
            if v.iter().any(|x| x.is_none()) { return Some(f64::NAN); }
            Some(if kind == V::Recentering { v.iter().flatten().fold(INF, |a, &b| min(a, b)) } else { largest(v.into_iter().flatten()) })
        }
        V::PartStrength => {
            let Some(parts) = e.parts.as_ref().map_or(Some(&[][..]), |p| p.as_deref()) else { return Some(f64::NAN) };
            let own: Vec<f64> = parts.iter().filter(|x| x.own && ids.contains(&x.id.k())).map(|x| x.share).collect();
            (!own.is_empty()).then(|| 100.0 * largest(own.into_iter()))
        }
        V::Rollover => e.lift_off.map(|l| l.map_or(f64::NAN, |l| l.g)), V::Drop => e.drop.map(|d| d.map_or(f64::NAN, |d| d.height)),
        V::BumpSteer => {
            let (scope, mut worst) = (roots_of(car, corners), 0.0);
            for r in (0..4).filter(|&r| scope[r]) { if e.geometries[r].is_some() { worst = max(worst, goal_value(GoalKind::BumpSteer, e.bump(car, r)?, 0.0).unwrap_or(0.0)); } }
            Some(worst)
        }
    }
}
/// A limit (its place in the list) at a design, or at the car.
pub type BoundAt = (Option<CornerId>, usize);
pub fn bound_values(p: &OptProblem, e: &VehicleEval) -> Vec<(BoundAt, Option<f64>)> {
    let (car, bounds) = (&*p.car, &p.ask.bounds);
    let mut out = vec![];
    for r in 0..4 {
        let Some(g) = &e.geometries[r] else { continue };
        let steered = (0..4).any(|k| car.roots[k].k() == r && car.steering.as_ref().is_some_and(|s| s.steers(k)));
        let kinds: Vec<(usize, GoalKind)> = bounds.iter().enumerate().filter(|(_, b)| (!b.kind.steered() || steered) && roots_of(car, &b.corners)[r]).filter_map(|(i, b)| match b.kind { LimitKind::Design(k) => Some((i, k)), _ => None }).collect();
        if kinds.is_empty() { continue; }
        let s = sample_corner(g, &SampleAt { wheelbase: Some(car.wheelbase), ..over_travel(car, 5) }, Some(&kinds.iter().map(|k| k.1).collect::<Vec<_>>()));
        for (i, k) in kinds { out.push(((Some(CornerId::of(r)), i), s.as_ref().and_then(|s| goal_value(k, s, 0.0)))); }
    }
    for (i, b) in bounds.iter().enumerate() { if let Some(k) = b.kind.car() { out.push(((None, i), vehicle_goal_value(k, p, e, &b.corners))); } }
    out
}
/// Each limited number at the start.
pub type BoundStart = HashMap<BoundAt, f64>;
fn bound_start(p: &OptProblem, x0: &[f64], e: Option<&VehicleEval>) -> BoundStart {
    let Some(e) = e.filter(|_| !p.ask.bounds.is_empty()) else { return HashMap::new() };
    bound_values(&at_x(p, x0), e).into_iter().filter_map(|(k, v)| v.filter(|v| v.is_finite()).map(|v| (k, v))).collect()
}
fn bound_residuals(p: &OptProblem, e: &VehicleEval, start: &BoundStart) -> Vec<f64> {
    bound_values(p, e).into_iter().map(|(at, v)| { let b = &p.ask.bounds[at.1]; b.ends.residual(v, start.get(&at).copied(), b.kind.tolerance()) }).collect()
}
pub fn active_bounds(p: &OptProblem, e: &VehicleEval, start: &BoundStart) -> Vec<ActiveBound> {
    bound_values(p, e).into_iter().filter_map(|(at, v)| {
        let (value, b) = (v.filter(|v| v.is_finite())?, &p.ask.bounds[at.1]);
        let a = b.ends.at(value, start.get(&at).copied(), b.kind.tolerance())?;
        Some(ActiveBound { id: b.id.clone(), root: at.0, kind: b.kind, side: a.side, value, bound: a.bound, held: a.set.is_some(), set: a.set })
    }).collect()
}
/// The problem with the car at `x`.
fn at_x(p: &OptProblem, x: &[f64]) -> OptProblem { OptProblem { car: problem_at(p, x), ask: p.ask.clone() } }
/// Whether each of some designs stays within the limits (as let out to the start).
pub fn within_bounds(p: &OptProblem, x0: &[f64], xs: &[Vec<f64>]) -> Vec<bool> {
    if p.ask.bounds.is_empty() { return vec![true; xs.len()]; }
    // The load cases only where a limit needs them, and none of what only the goals do.
    let ask = Arc::new(Ask { goals: vec![], ..(*p.ask).clone() });
    let quick = ask.bounds.iter().all(|b| b.kind.geometry_only());
    let p = &OptProblem { car: p.car.clone(), ask };
    let at = |x: &[f64]| {
        let (q, geometries) = (at_x(p, x), geometries_at(p, x));
        let e = if quick { let a = assemble_vehicle(&q.car, &geometries)?; VehicleEval { geometries, cases: vec![], chars: Cor::from_fn(|k| a.chars[k]), limit: None, brake_limit: None, lift_off: None, drop: None, parts: None, shared: Shared::default() } } else { evaluate_vehicle(&p.ask, &q.car, geometries, None, None, false)? };
        Some((q, e))
    };
    let start = at(x0).map_or_else(HashMap::new, |s| bound_start(p, x0, Some(&s.1)));
    xs.iter().map(|x| at(x).is_some_and(|(q, e)| bound_residuals(&q, &e, &start).iter().all(|r| !(*r > 1e-9)))).collect()
}
fn goal_residuals(goal: &VehicleGoal, p: &OptProblem, e: &VehicleEval, start: Option<f64>) -> Vec<f64> {
    let (kind, c, tol) = (goal.kind, &goal.corners[..], goal.kind.tolerance());
    let Some(shaped) = goal.usual() else {
        let w = goal.want.unwrap_or(Want::Exactly);
        return vec![vehicle_goal_value(kind, p, e, c).map_or(BAD, |v| want_miss(w, v, goal.target, goal.lo, goal.hi, goal.inside, tol, start))];
    };
    let goal = &shaped;
    let limit = |v: f64| if v.is_finite() { limit_miss(v, goal.target, goal.lo) / tol } else { BAD };
    let value = || vehicle_goal_value(kind, p, e, &[]);
    match (kind, kind.how()) {
        (V::TestReserve | V::TestTime, _) => e.cases.iter().map(|c| (sqrt(c.weight) * c.most_used().unwrap_or(1.0)) / 0.05).collect(),
        (_, How::Maximize) => { let r = start.map_or(0.0, |r| or(r, 0.0)); vec![match vehicle_goal_value(kind, p, e, c) { Some(v) if v > 0.0 && r != 0.0 => (r / v) / sqrt(tol), _ => BAD }] }
        (V::Inclination, _) => e.cornering().map_or(vec![], |l| l.outside().iter().map(|&k| goal_miss(deg(l.result.corners[k].inclination), goal.target, goal.lo, goal.hi) / tol).collect()),
        (V::TestPass, _) => e.cases.iter().flat_map(|c| {
            if let Some((s, checks)) = c.state.as_ref().and_then(|s| s.checks.as_ref().map(|k| (s, k))) { return check_residuals(Some(&c.result), checks).into_iter().map(|v| v * sqrt(s.weight.unwrap_or(1.0)) * 3.0).collect::<Vec<_>>(); }
            let top = goal.target / 100.0;
            (0..4).map(|k| (sqrt(c.weight) * max(0.0, c.result.grip.as_ref().map_or(0.0, |g| g.corners[k].utilization) - top)) / (tol / 100.0)).collect()
        }).collect(),
        (V::SteeringEffort | V::ParkingEffort | V::ScrubLimit, _) => { let k = steer_goal(kind).unwrap(); steered_samples(k, p, e, roots_of(&p.car, c)).iter().map(|s| s.as_ref().and_then(|s| goal_value(k, s, 0.0)).map_or(BAD, limit)).collect() }
        (V::Recentering, _) => { let g = Goal { target: goal.target, ..Goal::of(GoalKind::Recentering) }; steered_samples(GoalKind::Recentering, p, e, roots_of(&p.car, c)).iter().flat_map(|s| s.as_ref().map_or(vec![BAD], |s| corner_goal_residuals(&g, s, None))).collect() }
        (V::PartStrength, _) => {
            let Some(parts) = e.parts.as_ref().map_or(Some(&[][..]), |p| p.as_deref()) else { return vec![BAD] };
            parts.iter().filter(|x| x.own && (c.is_empty() || c.contains(&x.id))).map(|x| limit_miss(100.0 * x.share, goal.target, goal.lo) / tol).collect()
        }
        (V::ReturnTime | V::ReturnOvershoot, _) => value().map_or(vec![], |v| vec![limit(v)]),
        (_, How::AtLeast) => value().map_or(vec![], |v| vec![if v.is_finite() { max(0.0, goal.target - v) / tol } else { BAD }]),
        (V::BumpSteer, _) => {
            let g = Goal { target: goal.target, ..Goal::of(GoalKind::BumpSteer) };
            let mut r = vec![];
            for k in 0..4 { if e.geometries[k].is_some() { match e.bump(&p.car, k) { Some(s) => r.extend(corner_goal_residuals(&g, s, None)), None => return vec![BAD] } } }
            r
        }
        _ => vehicle_goal_value(kind, p, e, c).map_or(vec![], |v| vec![if v.is_finite() { goal_miss(v, goal.target, goal.lo, goal.hi) / tol } else { BAD }]),
    }
}
/// The designs' own goals, by design.
fn design_goals(a: &Ask, weighted: bool) -> Vec<(usize, Vec<Goal>)> {
    let mut out: Vec<(usize, Vec<Goal>)> = vec![];
    for d in &a.design_goals { let k = d.root.k(); match out.iter_mut().find(|x| x.0 == k) { Some(x) => x.1.push(d.goal), None => out.push((k, vec![d.goal])) } }
    if weighted { for x in &mut out { x.1.retain(|g| g.weight > 0.0); } out.retain(|x| !x.1.is_empty()); }
    out
}
/// Points inside the tire or too near the ground (mm in).
fn packaging_residuals(p: &OptProblem, geoms: &Geometries, e: &VehicleEval) -> Vec<f64> {
    let mut out = vec![];
    let mut seen: Vec<(usize, &str)> = vec![];
    for v in &p.ask.variables {
        let Some(k) = v.root.map(|r| r.k()) else { continue };
        let (Some(d), Some(g)) = (&p.car.designs[k], &geoms[k]) else { continue };
        let ids = match key_dim_of(&v.point) { Some(dim) => frame_points_of(&d.geometry, dim), None => vec![v.point.as_str()] };
        for id in ids {
            if id == "wheelCenter" || seen.contains(&(k, id)) { continue; }
            seen.push((k, id));
            let Some(pt) = point(g, id) else { continue };
            let (c, a) = (g.wheel.center, g.wheel.spin_axis);
            let al = or(hypot3(a.x, a.y, a.z), 1.0);
            let r = vec3(pt.x - c.x, pt.y - c.y, pt.z - c.z);
            let axial = (r.x * a.x + r.y * a.y + r.z * a.z) / al;
            let radial = sqrt(max(0.0, sq(r.x) + sq(r.y) + sq(r.z) - sq(axial)));
            let (in_axial, in_radial) = (d.profile.span() / 2.0 + 10.0 - axial.abs(), d.profile.radius + 10.0 - radial);
            if in_axial > 0.0 && in_radial > 0.0 && radial > d.profile.rim_radius { out.push(min(in_axial, in_radial)); }
            out.push(max(0.0, e.chars[k].contact_point.y + 20.0 - pt.y));
        }
    }
    out
}
/// The search's start and limits.
#[derive(Clone, Debug, Serialize)]
pub struct VehicleBounds { pub x0: Vec<f64>, pub lo: Vec<f64>, pub hi: Vec<f64> }
pub fn vehicle_bounds(p: &OptProblem) -> VehicleBounds {
    let v = &p.ask.variables;
    let ride = v.iter().any(|v| v.point == "rideHeight").then(|| design_ride_height(&p.car));
    VehicleBounds { x0: v.iter().map(|v| vehicle_variable_value(&p.car, v, ride)).collect(), lo: v.iter().map(|v| v.low()).collect(), hi: v.iter().map(|v| v.high()).collect() }
}
/// How far off the car is at any `x`. Judging a design doesn't change it, so many can be judged at the same time.
pub struct Objective { p: OptProblem, pub goals: Vec<VehicleGoal>, pub bounds: VehicleBounds, refs: Vec<Option<f64>>, design_refs: Vec<Vec<Option<f64>>>, designs: Vec<(usize, Vec<Goal>)>, holds: Vec<f64>, start: BoundStart, guesses: Guesses }
impl Objective {
    pub fn new(p: &OptProblem) -> Objective {
        let bounds = vehicle_bounds(p);
        let goals: Vec<VehicleGoal> = p.ask.goals.iter().filter(|g| g.weight > 0.0).cloned().collect();
        let mut guesses = Guesses::default();
        let q = at_x(p, &bounds.x0);
        let first = evaluate_vehicle(&p.ask, &q.car, geometries_at(p, &bounds.x0), None, Some(&mut guesses), false);
        Objective {
            refs: goals.iter().map(|g| first.as_ref().filter(|_| g.needs_start()).and_then(|e| vehicle_goal_value(g.kind, &q, e, &g.corners))).collect(),
            design_refs: design_goals(&p.ask, true).iter().map(|(k, list)| {
                let s = first.as_ref().and_then(|e| e.geometries[*k].as_ref()).filter(|_| list.iter().any(|g| g.needs_start())).and_then(|g| design_samples(&q.car, g, list));
                list.iter().map(|g| s.as_ref().filter(|_| g.needs_start()).and_then(|s| goal_value(g.kind, s, if g.kind.how() == How::Maximize { 0.0 } else { g.target }))).collect()
            }).collect(),
            designs: design_goals(&p.ask, true), holds: p.ask.holds.iter().map(|h| p.car.designs[h.root.k()].as_ref().map_or(f64::NAN, |d| hold_target(&d.geometry, &h.hold))).collect(),
            start: bound_start(p, &bounds.x0, first.as_ref()), goals, bounds, guesses, p: p.clone(),
        }
    }
    fn evaluate(&self, q: &OptProblem, x: &[f64]) -> Option<VehicleEval> { evaluate_vehicle(&q.ask, &q.car, geometries_at(&self.p, x), Some(&self.guesses), None, false) }
    pub fn residuals(&self, x: &[f64]) -> Option<Vec<f64>> { attempt(|| { let q = at_x(&self.p, x); Some(self.judged_of(x, &q, &self.evaluate(&q, x)?).flat(&self.worth())) }).ok()? }
    pub fn judge(&self, x: &[f64]) -> Option<Judged> { attempt(|| { let q = at_x(&self.p, x); Some(self.judged_of(x, &q, &self.evaluate(&q, x)?)) }).ok()? }
    /// The goals' worth, in the order they're judged: the car's, then each design's own.
    pub fn worth(&self) -> Vec<Worth> { self.goals.iter().map(|g| (g.level, g.weight)).chain(self.designs.iter().flat_map(|d| d.1.iter().map(|g| (g.level, g.weight)))).map(|(level, w)| Worth { level, root: sqrt(w) }).collect() }
    /// How far off each goal is at `x`.
    pub fn misses(&self, x: &[f64]) -> Option<Misses> { self.judge(x).map(|j| misses(&j, &self.worth())) }
    /// `q`: the car as `x` makes it. Its goals are read with its own setup, not the one it started from.
    fn judged_of(&self, x: &[f64], q: &OptProblem, e: &VehicleEval) -> Judged {
        let (p, geoms) = (&self.p, &e.geometries);
        let hold = |k: CornerId, h: &Hold| geoms[k.k()].as_ref().map_or(f64::NAN, |g| hold_value(g, h));
        let mut judged: Vec<Vec<f64>> = self.goals.iter().zip(&self.refs).map(|(g, start)| goal_residuals(g, q, e, *start)).collect();
        for ((k, list), refs) in self.designs.iter().zip(&self.design_refs) {
            let s = geoms[*k].as_ref().and_then(|g| design_samples(&q.car, g, list));
            judged.extend(list.iter().zip(refs).map(|(g, r)| s.as_ref().map_or(vec![BAD], |s| corner_goal_residuals(g, s, *r))));
        }
        let mut r = vec![];
        for (h, v0) in p.ask.holds.iter().zip(&self.holds) { r.push((hold(h.root, &h.hold) - v0) / 1e-3); }
        for q in &p.ask.ranges { if let Some(k) = q.root { r.push(q.miss(hold(k, &q.hold))); } }
        let keep = sqrt(p.ask.keep_close.unwrap_or(0.01));
        r.extend(x.iter().zip(&self.bounds.x0).map(|(v, x0)| (keep * (v - x0)) / 10.0));
        r.extend(packaging_residuals(p, geoms, e));
        if !p.ask.bounds.is_empty() { r.extend(bound_residuals(q, e, &self.start)); }
        Judged { goals: judged, rest: r }
    }
    /// The cost and every goal's number.
    pub fn sample(&self, x: &[f64]) -> SensitivitySample {
        let q = at_x(&self.p, x);
        let e = self.evaluate(&q, x);
        let r = e.as_ref().map(|e| self.judged_of(x, &q, e).flat(&self.worth()));
        SensitivitySample { cost: r.as_ref().map_or(f64::NAN, |r| half2(r)), values: self.goals.iter().map(|g| e.as_ref().filter(|_| r.is_some()).and_then(|e| vehicle_goal_value(g.kind, &q, e, &[])).unwrap_or(f64::NAN)).collect() }
    }
}
fn is_zero_f(v: &f64) -> bool { *v == 0.0 }
#[derive(Clone, Debug, Serialize)]
pub struct VehicleGoalReport { pub kind: VehicleGoalKind, pub target: f64, pub before: Option<f64>, pub after: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub lo: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub hi: Option<f64>, #[serde(skip_serializing_if = "Vec::is_empty")] pub corners: Vec<CornerId>, #[serde(skip_serializing_if = "Option::is_none")] pub want: Option<Want>, #[serde(skip_serializing_if = "is_zero_f")] pub inside: f64 }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleReport {
    pub geometries: Geometries, pub variables: Vec<VariableReport>, pub goals: Vec<VehicleGoalReport>, #[serde(skip_serializing_if = "Option::is_none")] pub design_goals: Option<Vec<GoalReport>>, #[serde(skip_serializing_if = "Option::is_none")] pub at_bounds: Option<Vec<ActiveBound>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub lsq: Option<Started>,
}
pub fn report_vehicle(p: &OptProblem, x: &[f64]) -> VehicleReport {
    let x0 = vehicle_bounds(p).x0;
    let (g0, geometries) = (geometries_at(p, &x0), geometries_at(p, x));
    let (q0, q) = (at_x(p, &x0), at_x(p, x));
    let before = evaluate_vehicle(&p.ask, &q0.car, g0.clone(), None, None, false);
    let after = evaluate_vehicle(&p.ask, &q.car, geometries.clone(), None, None, false);
    let v = |q: &OptProblem, e: &Option<VehicleEval>, g: &VehicleGoal| e.as_ref().and_then(|e| vehicle_goal_value(g.kind, q, e, &g.corners));
    VehicleReport {
        variables: p.ask.variables.iter().zip(&x0).zip(x).map(|((v, &b), &a)| variable_report(v, b, a)).collect(),
        goals: p.ask.goals.iter().map(|g| VehicleGoalReport { kind: g.kind, target: g.target, before: v(&q0, &before, g), after: v(&q, &after, g), lo: g.lo, hi: g.hi, corners: g.corners.clone(), want: g.want, inside: g.inside }).collect(),
        design_goals: (!p.ask.design_goals.is_empty()).then(|| design_goals(&p.ask, false).iter().flat_map(|(k, list)| {
            let s = |q: &OptProblem, g: &Geometries| g[*k].as_ref().and_then(|g| design_samples(&q.car, g, list));
            let (b, a) = (s(&q0, &g0), s(&q, &geometries));
            list.iter().map(|g| goal_report(g, Some(CornerId::of(*k)), b.as_ref(), a.as_ref())).collect::<Vec<_>>()
        }).collect()),
        at_bounds: after.as_ref().filter(|_| !p.ask.bounds.is_empty()).map(|a| active_bounds(&q, a, &bound_start(p, &x0, before.as_ref()))),
        geometries, lsq: None,
    }
}
/// Step sizes tried at the same time, whatever the computer has.
pub const TOGETHER: usize = 4;
pub fn optimize_vehicle(p: &OptProblem, parallel: usize, all: crate::jobs::Workers, on: &mut OnIteration) -> VehicleReport {
    let o = Objective::new(p);
    let opts = LsqOptions { max_iterations: p.ask.max_iterations.unwrap_or(40), step: 0.02, rel_tol: 1e-6, parallel, flat: p.ask.flat_stop.filter(|s| *s > 0.0).map(|s| (3, s)), broyden: p.ask.broyden.unwrap_or(0), ..Default::default() };
    let lsq = by_levels(&mut |xs| all.map(xs, |x| o.judge(x)), &o.worth(), &o.bounds.x0, p.ask.from.as_deref(), &o.bounds.lo, &o.bounds.hi, &opts, p.ask.starts.unwrap_or(1.0), on);
    VehicleReport { lsq: Some(lsq.clone()), ..report_vehicle(p, &lsq.lsq.x) }
}
#[derive(Clone, Debug, Serialize)]
pub struct SensitivitySample { pub cost: f64, pub values: Vec<f64> }
#[derive(Clone, Debug, Serialize)]
pub struct GoalSensitivity { pub kind: VehicleGoalKind, pub s: Sensitivity }
#[derive(Clone, Debug, Serialize)]
pub struct VehicleSensitivity { pub cost: Sensitivity, pub goals: Vec<GoalSensitivity>, pub samples: usize }
/// What matters most: some spread designs judged, and a fit through them. `on`: how many are done; false stops it.
pub fn vehicle_sensitivity(p: &OptProblem, samples: f64, all: crate::jobs::Workers, on: &(dyn Fn(usize, usize) -> bool + Sync)) -> Option<VehicleSensitivity> {
    let o = Objective::new(p);
    let b = &o.bounds;
    let us = latin_hypercube(max(8.0, round(samples)) as usize, b.lo.len(), &mut Rng::new(23));
    let done = std::sync::atomic::AtomicUsize::new(0);
    let stop = std::sync::atomic::AtomicBool::new(false);
    use std::sync::atomic::Ordering::Relaxed;
    let out = all.map(&us, |u| {
        if stop.load(Relaxed) { return SensitivitySample { cost: f64::NAN, values: vec![] }; }
        let s = o.sample(&u.iter().enumerate().map(|(i, v)| b.lo[i] + v * (b.hi[i] - b.lo[i])).collect::<Vec<_>>());
        if !on(done.fetch_add(1, Relaxed) + 1, us.len()) { stop.store(true, Relaxed); }
        s
    });
    if stop.into_inner() { return None; }
    // G3 (round 42): fitted on the miss's size (the root of twice the cost), which grows as the misses do: the squares
    // themselves had a few far-off samples read as millions.
    let cost = sensitivity(&us, &out.iter().map(|o| sqrt(2.0 * max(0.0, o.cost))).collect::<Vec<_>>(), 4)?;
    let goals = o.goals.iter().enumerate().filter_map(|(j, g)| sensitivity(&us, &out.iter().map(|o| o.values[j]).collect::<Vec<_>>(), 4).map(|s| GoalSensitivity { kind: g.kind, s })).collect();
    Some(VehicleSensitivity { samples: cost.samples, cost, goals })
}
