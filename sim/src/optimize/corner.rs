//! One corner's goals: what its curves should be, how far off a design is, and moving its points toward them.
use super::dimensions::*;
use super::key_dims::*;
use super::least_squares::*;
use super::levels::*;
use super::search::*;
use crate::fault::attempt;
use crate::jsm::*;
use crate::m3::{add_scaled, Y_AXIS};
use crate::suspension::arm::*;
use crate::suspension::characteristics::*;
use crate::suspension::effort::*;
use crate::suspension::steering::heading_angle;
use crate::suspension::wishbone::*;
use crate::tire::geometry::TireProfile;
use crate::tire::grip::*;
use crate::tire::magic::*;
use crate::tire::model::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

macro_rules! points { ($name:ident, $some:ident, [$($r:tt)*]) => {
    /// A point of the design by its name in the app.
    fn $name<'a>(g: &'a $($r)* CornerGeometry, id: &str) -> Option<&'a $($r)* Vec3> {
        Some(match id {
            "ucaFwd" => & $($r)* g.uca.fwd, "ucaAft" => & $($r)* g.uca.aft, "ucaOut" => & $($r)* g.uca.out, "ucaOut2" => g.uca.out2.$some()?,
            "lcaFwd" => & $($r)* g.lca.fwd, "lcaAft" => & $($r)* g.lca.aft, "lcaOut" => & $($r)* g.lca.out, "lcaOut2" => g.lca.out2.$some()?,
            "trInner" => & $($r)* g.tie_rod.inner, "trOuter" => & $($r)* g.tie_rod.outer, "wheelCenter" => & $($r)* g.wheel.center,
            "damperChassis" => & $($r)* g.damper.$some()?.chassis, "damperArm" => & $($r)* g.damper.$some()?.arm_point,
            "secondChassis" => & $($r)* g.second.$some()?.chassis, "secondArm" => & $($r)* g.second.$some()?.arm_point,
            "rockerPivot1" => & $($r)* g.rocker.$some()?.pivot1, "rockerPivot2" => & $($r)* g.rocker.$some()?.pivot2,
            "pushrodLower" => & $($r)* g.rocker.$some()?.pushrod_lower, "pushrodUpper" => & $($r)* g.rocker.$some()?.pushrod_upper,
            "steerPivot1" => match g.steering.$some()? { Steering::Arm { pivot1, .. } => pivot1, Steering::CenterLink(c) => & $($r)* c.pivot1, _ => return None },
            "steerPivot2" => match g.steering.$some()? { Steering::Arm { pivot2, .. } => pivot2, Steering::CenterLink(c) => & $($r)* c.pivot2, _ => return None },
            "pitmanEnd" | "idlerPivot1" | "idlerPivot2" | "idlerEnd" => {
                let Steering::CenterLink(c) = g.steering.$some()? else { return None };
                match id { "pitmanEnd" => & $($r)* c.pitman_end, "idlerPivot1" => & $($r)* c.idler_pivot1, "idlerPivot2" => & $($r)* c.idler_pivot2, _ => & $($r)* c.idler_end }
            }
            _ => {
                let mut parts = id.strip_prefix("custom:")?.split(':');
                let (jid, which) = (parts.next()?, parts.next());
                let k = g.custom.as_ref()?.joints.iter().position(|j| j.id == jid)?;
                let j = & $($r)* g.custom.$some()?.joints[k];
                if which == Some("q") { j.q.$some()? } else { & $($r)* j.p }
            }
        })
    }
} }
points!(point_ref, as_ref, []);
points!(point_mut, as_mut, [mut]);
pub fn point(g: &CornerGeometry, id: &str) -> Option<Vec3> { point_ref(g, id).copied() }

/// Camber and toe as drawn (degrees).
pub fn static_camber_toe(g: &CornerGeometry) -> (f64, f64) { let a = g.wheel.spin_axis; (deg(asin(max(-1.0, min(1.0, -a.y)))), deg(atan2(a.z, a.x))) }

macro_rules! goal_kinds { ($($v:ident $tol:literal $how:ident),* $(,)?) => {
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub enum GoalKind { $($v),* }
    impl GoalKind {
        /// How close counts as there (the names, units and explanations are the app's).
        pub fn tolerance(self) -> f64 { match self { $(GoalKind::$v => $tol),* } }
        pub fn how(self) -> How { match self { $(GoalKind::$v => How::$how),* } }
    }
} }
/// What a goal's number means: meet it, stay under it, stay over it, or as large (small) as possible.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How { Meet, Limit, AtLeast, Maximize, Minimize }
goal_kinds! { BumpSteer 0.01 Meet, CamberGain 0.02 Meet, RollCamber 0.05 Meet, RollCenter 2.0 Meet, RcMigration 2.0 Meet, Kpi 0.1 Meet, Caster 0.1 Meet, ScrubRadius 1.0 Meet, Trail 1.0 Meet, AntiAngle 0.1 Meet, ContactArea 0.01 Maximize, Grip 0.01 Maximize,
    CasterGain 0.05 Meet, TrackChange 0.5 Meet, Ackermann 2.0 Meet, ParkingEffort 0.5 Limit, SteeringEffort 0.2 Limit, ScrubLimit 1.0 Limit, Recentering 0.05 AtLeast, MotionRatio 0.005 Meet }
use GoalKind as K;
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Goal {
    pub kind: GoalKind, pub target: f64, pub weight: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub lo: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub hi: Option<f64>,
    #[serde(default)] pub level: Level,
    /** G1 (round 42): what it asks of its value; none: the kind's usual way. */ #[serde(default, skip_serializing_if = "Option::is_none")] pub want: Option<Want>,
    /** G2: how far inside a bound to aim (the goal's unit); *met* is still judged at the bound. */ #[serde(default)] pub inside: f64,
}
impl Goal {
    pub fn of(kind: GoalKind) -> Goal { Goal { kind, target: 0.0, weight: 1.0, lo: None, hi: None, level: Level::Normal, want: None, inside: 0.0 } }
    /// The goal as its kind's own residuals take it (a bound moved `inside`), or None: its want takes the general way.
    pub fn usual(&self) -> Option<Goal> { usual_of(self.kind.how(), self.want, self.target, self.lo, self.hi, self.inside).map(|(target, lo, hi)| Goal { target, lo, hi, ..*self }) }
    /// Whether the run needs its value where it starts (as large / small as possible).
    pub fn needs_start(&self) -> bool { self.kind.how() == How::Maximize || matches!(self.want, Some(Want::Lowest | Want::Highest)) }
}
/// G1 (round 42): what a goal asks of its value: one value (*Exactly*, *Below*, *Above*), two (*Between*, *Outside*) or none
/// (*Lowest*, *Highest*).
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Want { Exactly, Below, Above, Between, Outside, Lowest, Highest }
/// Two values in order, each moved `inside` toward the other (met in the middle when they'd cross).
fn narrowed(target: f64, lo: Option<f64>, hi: Option<f64>, inside: f64) -> (f64, f64) {
    let (l, h) = (lo.unwrap_or(target), hi.unwrap_or(target));
    let (a, b) = (min(l, h), max(l, h));
    if a + inside <= b - inside { (a + inside, b - inside) } else { let c = (a + b) / 2.0; (c, c) }
}
/// A want the kind's own residuals already take, as (target, lo, hi) with the bounds moved `inside`; None: the general way.
pub fn usual_of(how: How, want: Option<Want>, target: f64, lo: Option<f64>, hi: Option<f64>, inside: f64) -> Option<(f64, Option<f64>, Option<f64>)> {
    let Some(w) = want else { return Some((target, lo, hi)) };
    let m = max(0.0, inside);
    match (how, w) {
        (How::Meet, Want::Exactly) => Some((target, None, None)),
        (How::Meet, Want::Between) => { let (a, b) = narrowed(target, lo, hi, m); Some((target, Some(a), Some(b))) }
        (How::Limit, Want::Below) => Some((target - m, None, None)),
        (How::Limit, Want::Between) => { let (a, b) = narrowed(target, lo, hi, m); Some((b, Some(a), None)) }
        (How::AtLeast, Want::Above) => Some((target + m, None, None)),
        (How::Maximize, Want::Highest) | (How::Minimize, Want::Lowest) => Some((target, lo, hi)),
        _ => None,
    }
}
/// The miss of `v` in tolerances for a want (the general way): `target` for one value, `lo` / `hi` for two; `inside`: how far
/// inside a bound to aim; `start`: the value where the run started (*Lowest*, *Highest*: as the usual largest-possible goals).
pub fn want_miss(w: Want, v: f64, target: f64, lo: Option<f64>, hi: Option<f64>, inside: f64, tol: f64, start: Option<f64>) -> f64 {
    if !v.is_finite() { return BAD; }
    let m = max(0.0, inside);
    match w {
        Want::Exactly => (v - target) / tol,
        Want::Below => max(0.0, v - (target - m)) / tol,
        Want::Above => max(0.0, (target + m) - v) / tol,
        Want::Between => { let (a, b) = narrowed(target, lo, hi, m); (if v < a { v - a } else if v > b { v - b } else { 0.0 }) / tol }
        Want::Outside => {
            let (l, h) = (lo.unwrap_or(target), hi.unwrap_or(target));
            let (a, b) = (min(l, h) - m, max(l, h) + m);
            if v > a && v < b { min(v - a, b - v) / tol } else { 0.0 }
        }
        Want::Lowest | Want::Highest => {
            let up = w == Want::Highest;
            match start.filter(|s| s.is_finite()) {
                Some(s) if s > 0.0 && v > 0.0 => (if up { s / v } else { v / s }) / sqrt(tol),
                // Values that can be 0 or less: a pull the same way, a hundred tolerances past the start.
                Some(s) => (if up { max(0.0, s + 100.0 * tol - v) } else { max(0.0, v - (s - 100.0 * tol)) }) / tol,
                None => 0.0,
            }
        }
    }
}
/// How far a value is from its target, or outside its range.
pub fn goal_miss(v: f64, target: f64, lo: Option<f64>, hi: Option<f64>) -> f64 {
    if let (Some(lo), Some(hi)) = (lo, hi) { return if v < lo { v - lo } else if v > hi { v - hi } else { 0.0 }; }
    v - target
}
pub fn limit_miss(v: f64, top: f64, lo: Option<f64>) -> f64 { max3(0.0, v - top, lo.map_or(0.0, |lo| lo - v)) }
/// What may change: a point along an axis, or a setting. `root`: the design it belongs to, on a whole car.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Variable {
    pub point: String, pub axis: usize, pub lo: f64, pub hi: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub root: Option<CornerId>,
    /** Both sides together. */ #[serde(default, skip_serializing_if = "std::ops::Not::not")] pub mirror: bool,
    /** The upper frame kept this far from the lower. */ #[serde(default, skip_serializing_if = "Option::is_none")] pub link: Option<f64>,
    /** The ground clearance as drawn. */ #[serde(default, rename = "ref", skip_serializing_if = "Option::is_none")] pub ref_: Option<Ends<f64>>,
}
impl Variable {
    pub fn low(&self) -> f64 { min(self.lo, self.hi) }
    pub fn high(&self) -> f64 { max(self.lo, self.hi) }
    fn scalar(&self) -> bool { matches!(self.point.as_str(), "staticCamber" | "staticToe" | "tirePressure" | "rideHeight" | "springRate" | "barRate") || self.point.starts_with("dim:") }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ArmWhich { Length, Inclination, PlanAngle, FrontViewAngle }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ArmId { Uca, Lca }
/// Something that stays as it is.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(untagged)]
pub enum Hold { Dimension { dimension: DimensionSpec }, Arm { arm: ArmId, which: ArmWhich } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct HoldRange { #[serde(default, skip_serializing_if = "Option::is_none")] pub root: Option<CornerId>, pub hold: Hold, pub lo: f64, pub hi: f64 }
impl HoldRange { pub fn miss(&self, v: f64) -> f64 { if v.is_finite() { max3(0.0, min(self.lo, self.hi) - v, v - max(self.lo, self.hi)) / 1e-2 } else { 0.0 } } }
pub fn hold_value(g: &CornerGeometry, h: &Hold) -> f64 {
    match h {
        Hold::Dimension { dimension } => dimension_value(g, dimension).unwrap_or(f64::NAN),
        Hold::Arm { arm, which } => { let m = arm_metrics(match arm { ArmId::Uca => &g.uca, ArmId::Lca => &g.lca }); match which { ArmWhich::Length => m.length, ArmWhich::Inclination => deg(m.inclination), ArmWhich::PlanAngle => deg(m.plan_angle), ArmWhich::FrontViewAngle => deg(m.front_view_angle) } }
    }
}
pub fn hold_target(g: &CornerGeometry, h: &Hold) -> f64 { match h { Hold::Dimension { dimension } => dimension.value, _ => hold_value(g, h) } }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TireOn { pub profile: TireProfile, pub model: TireForceModel, pub static_load: f64, pub roll_load_factor: f64, #[serde(default)] pub grip: Option<GripModel>, #[serde(default)] pub tire_grip: Option<TireGrip>, #[serde(default)] pub pressure: Option<f64> }
/// A limit's ends; one missing leaves that side open.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Between { #[serde(default)] pub min: Option<f64>, #[serde(default)] pub max: Option<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Side { Min, Max }
/// An end a number is at: where it's held, and the end set when it started past that.
#[derive(Clone, Copy, Debug)]
pub struct AtEnd { pub side: Side, pub bound: f64, pub set: Option<f64> }
impl Between {
    /// The ends, let out to where the design started when that was outside them already.
    pub fn held(&self, start: Option<f64>) -> (f64, f64) { (min(self.min.unwrap_or(-INF), start.unwrap_or(INF)), max(self.max.unwrap_or(INF), start.unwrap_or(-INF))) }
    /// Past an end is a wall: ten times what a goal of weight 1 feels for the same miss, so a goal gives way to it.
    pub fn residual(&self, v: Option<f64>, start: Option<f64>, tol: f64) -> f64 {
        let Some(v) = v.filter(|v| v.is_finite()) else { return 0.0 };
        let (lo, hi) = self.held(start);
        (10.0 * (max(0.0, v - hi) + max(0.0, lo - v))) / tol
    }
    /// The end a number is at (within 2 % of the span, or its tolerance with one end) or past.
    pub fn at(&self, v: f64, start: Option<f64>, tol: f64) -> Option<AtEnd> {
        let (set_lo, set_hi) = (self.min.unwrap_or(-INF), self.max.unwrap_or(INF));
        let (lo, hi) = self.held(start);
        let near = if (set_hi - set_lo).is_finite() { 0.02 * (set_hi - set_lo) } else { tol };
        if v >= hi - near { Some(AtEnd { side: Side::Max, bound: hi, set: (hi > set_hi).then_some(set_hi) }) } else if v <= lo + near { Some(AtEnd { side: Side::Min, bound: lo, set: (lo < set_lo).then_some(set_lo) }) } else { None }
    }
}
/// A limit on one of the corner's numbers.
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct CornerLimit { #[serde(default)] pub id: String, pub kind: GoalKind, #[serde(flatten)] pub ends: Between }
impl CornerLimit {
    fn value(&self, s: Option<&CornerSamples>) -> Option<f64> { s.and_then(|s| goal_value(self.kind, s, 0.0)).filter(|v| v.is_finite()) }
}
/// How a corner is looked at: its travel, the steering and roll it's checked at, its tire.
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SampleAt {
    pub droop: f64, pub bump: f64, pub samples: Option<usize>, pub rack_positions: Vec<f64>, pub roll_angle: Option<f64>, pub wheelbase: Option<f64>, pub steering: Option<EffortSpec>, pub tire: Option<TireOn>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerProblem {
    pub geometry: CornerGeometry, #[serde(flatten)] pub at: SampleAt, pub goals: Vec<Goal>, pub variables: Vec<Variable>, #[serde(default)] pub holds: Vec<Hold>, #[serde(default)] pub ranges: Vec<HoldRange>,
    #[serde(default)] pub bounds: Vec<CornerLimit>, #[serde(default)] pub keep_close: Option<f64>, #[serde(default)] pub max_iterations: Option<usize>, #[serde(default)] pub starts: Option<f64>,
    /** Where the search starts, when not at the design. */ #[serde(default)] pub from: Option<Vec<f64>>,
}
/// The design with its variables at `x` (settings that aren't the corner's own are left to the car).
pub fn with_variables(g: &CornerGeometry, vars: &[&Variable], x: &[f64]) -> CornerGeometry {
    let mut out = g.clone();
    let find = |p: &str| vars.iter().position(|v| v.point == p);
    let (ic, it) = (find("staticCamber"), find("staticToe"));
    if ic.is_some() || it.is_some() { let ct = static_camber_toe(g); out.wheel.spin_axis = spin_axis_from(rad(ic.map_or(ct.0, |i| x[i])), rad(it.map_or(ct.1, |i| x[i]))); }
    for (v, &x) in vars.iter().zip(x) {
        if v.scalar() { continue; }
        if let Some(p) = point_mut(&mut out, &v.point) { *match v.axis { 0 => &mut p.x, 1 => &mut p.y, _ => &mut p.z } = x; }
    }
    for (id, dx) in dimension_moves(g, vars, x) { if let Some(p) = point_mut(&mut out, id) { p.x += dx; } }
    out
}
pub fn variable_value(g: &CornerGeometry, v: &Variable) -> f64 {
    if let Some(d) = key_dim_of(&v.point) { return geometry_dim_value(g, d, v.mirror); }
    match v.point.as_str() { "staticCamber" => static_camber_toe(g).0, "staticToe" => static_camber_toe(g).1, id => point(g, id).map_or(f64::NAN, |p| [p.x, p.y, p.z][v.axis.min(2)]) }
}
/// Everything read off a corner for its goals.
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerSamples {
    pub travels: Vec<f64>, pub chars: Vec<Characteristics>, pub i0: usize, pub rack_toe: Vec<RackToe>, pub ackermann: Option<f64>, pub roll: Option<RollSample>, pub motion_ratio: Option<f64>, pub grip: Option<GripSample>, pub effort: Option<SteeringEffort>,
}
#[derive(Clone, Debug, Serialize)]
pub struct RackToe { pub rack: f64, pub toe: Vec<f64> }
#[derive(Clone, Debug, Serialize)]
pub struct RollSample { pub travel: f64, pub chars: Characteristics, pub angle: f64 }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct GripSample { #[serde(rename = "static")] pub still: PatchGrip, pub roll: Option<PatchGrip>, pub static_peak: f64, pub roll_peak: Option<f64> }
fn corner_grip(st: &CornerState, n: Vec3, t: &TireOn, load: f64, m: &GripModel) -> PatchGrip {
    let wc = st.points.wheel_center;
    let h = solve_loaded_height(&t.model, &t.profile, dot(n, st.spin_axis), max(load, 1.0)).center_height;
    patch_grip(wc, st.spin_axis, add_scaled(wc, n, -h), n, &t.profile, load, m)
}
/// Evenly over the travel, with the design position among them.
pub fn travel_samples(droop: f64, bump: f64, n: usize) -> Vec<f64> {
    let (lo, hi) = (min(0.0, droop), max(0.0, bump));
    let k = (n | 1).max(3);
    let mut out = vec![0.0];
    for i in 0..k { let t: f64 = fixed(lo + ((hi - lo) * i as f64) / (k - 1) as f64, 6).parse().unwrap(); if !out.contains(&t) { out.push(t); } }
    out.sort_by(|a, b| by(*a, *b));
    out
}
/// How a turn's inside wheel is steered more than the outside one (% of what the turn's center needs).
pub fn ackermann_percent(left: f64, right: f64, wheelbase: f64, track: f64) -> f64 {
    let turn_left = left + right > 0.0;
    let (inside, outside) = if turn_left { (left.abs(), right.abs()) } else { (right.abs(), left.abs()) };
    let den = wheelbase / tan(outside) - track;
    let ideal = if outside > 1e-6 && den > 0.0 { atan(wheelbase / den) } else { f64::NAN };
    if ideal.is_finite() && (ideal - outside).abs() > 1e-9 { (100.0 * (inside - outside)) / (ideal - outside) } else { f64::NAN }
}
/// `goals`: only what these need; none: everything. None back when the corner can't get there.
pub fn sample_corner(g: &CornerGeometry, p: &SampleAt, goals: Option<&[GoalKind]>) -> Option<CornerSamples> {
    crate::live::check();
    let c = attempt(|| Corner::new(g.clone()).ok()).ok()??;
    let travels = travel_samples(p.droop, p.bump, p.samples.unwrap_or(9));
    let states = c.sweep(&travels, |t| at(t, 0.0));
    if !states.iter().all(|s| s.solve.converged()) { return None; }
    let chars: Vec<Characteristics> = states.iter().map(characteristics).collect();
    let i0 = travels.iter().position(|&t| t == 0.0)?;
    let need = |k: GoalKind| goals.is_none_or(|g| g.contains(&k));
    let design = &states[i0];
    let mut rack_toe = vec![];
    if need(K::BumpSteer) {
        for &rack in p.rack_positions.iter().filter(|&&r| r != 0.0) {
            let rs = c.sweep(&travels, |t| at(t, rack));
            if !rs.iter().all(|s| s.solve.converged()) { return None; }
            rack_toe.push(RackToe { rack, toe: rs.iter().map(|s| characteristics(s).toe).collect() });
        }
    }
    let grips = (need(K::ContactArea) || need(K::Grip)).then_some(p.tire.as_ref()).flatten();
    let mut roll = None;
    if let Some(a) = p.roll_angle.filter(|a| *a != 0.0 && (need(K::RollCamber) || grips.is_some())) {
        let angle = rad(a.abs());
        let travel = chars[i0].half_track * tan(angle);
        let s = c.solve(&at(travel, 0.0), Some(&design.poses));
        if !s.solve.converged() { return None; }
        roll = Some((RollSample { travel, chars: characteristics(&s), angle }, s));
    }
    let grip = grips.map(|t| {
        let m = t.grip.unwrap_or(DEFAULT_GRIP);
        let phi = roll.as_ref().map_or(0.0, |r| r.0.angle);
        let rn = vec3(-sin(phi), cos(phi), 0.0);
        let incl = |s: &CornerState, n: Vec3| -asin(max(-1.0, min(1.0, dot(s.spin_axis, n))));
        let mf = t.tire_grip.clone().unwrap_or_default();
        let peak = |fz: f64, gamma: f64| peaks(&mf, &MFInputs { fz, gamma, pressure: t.pressure }).y;
        let g0 = incl(design, Y_AXIS);
        let turned = t.static_load * t.roll_load_factor;
        GripSample {
            still: corner_grip(design, Y_AXIS, t, t.static_load, &m), roll: roll.as_ref().map(|r| corner_grip(&r.1, rn, t, turned, &m)),
            static_peak: (peak(t.static_load, g0) + peak(t.static_load, -g0)) / 2.0, roll_peak: roll.as_ref().map(|r| peak(turned, -incl(&r.1, rn))),
        }
    });
    let mut motion_ratio = None;
    if need(K::MotionRatio) && g.damper.is_some() {
        let (a, b) = (c.solve(&at(-1.0, 0.0), Some(&design.poses)), c.solve(&at(1.0, 0.0), Some(&design.poses)));
        let (ca, cb) = (characteristics(&a), characteristics(&b));
        if let (true, Some(la), Some(lb)) = (a.solve.converged() && b.solve.converged(), ca.damper_length, cb.damper_length) { motion_ratio = Some(-(lb - la) / (cb.contact_point.y - ca.contact_point.y)); }
    }
    let mut ackermann = None;
    if need(K::Ackermann) {
        let r = or(p.rack_positions.iter().fold(0.0, |m, r| max(m, r.abs())), 20.0);
        let h0 = heading_angle(design.spin_axis);
        let (a, b) = (c.solve(&at(0.0, r), Some(&design.poses)), c.solve(&at(0.0, -r), Some(&design.poses)));
        if a.solve.converged() && b.solve.converged() {
            let x = chars[i0].steering_axis_at_ground.map_or(chars[i0].contact_point.x, |g| g.x);
            ackermann = Some(ackermann_percent(heading_angle(a.spin_axis) - h0, -(heading_angle(b.spin_axis) - h0), p.wheelbase.unwrap_or(1550.0), 2.0 * x.abs())).filter(|v| v.is_finite());
        }
    }
    let effort = p.steering.as_ref().filter(|_| need(K::ParkingEffort) || need(K::SteeringEffort) || need(K::Recentering)).and_then(|s| {
        let mut s = s.clone();
        if s.tire.is_none() { s.tire = p.tire.as_ref().map(|t| EffortTire { profile: t.profile, model: t.model.clone() }); }
        steering_effort(&c, design, &s, need(K::Recentering))
    });
    Some(CornerSamples { travels, chars, i0, rack_toe, ackermann, roll: roll.map(|r| r.0), motion_ratio, grip, effort })
}
/// The slope of a curve through its design point.
pub fn slope_through(xs: &[f64], y: impl Fn(usize) -> f64, i0: usize) -> f64 {
    let (mut sxy, mut sxx) = (0.0, 0.0);
    for (i, &x) in xs.iter().enumerate() { sxy += x * (y(i) - y(i0)); sxx += x * x; }
    if sxx > 0.0 { sxy / sxx } else { 0.0 }
}
impl CornerSamples {
    fn slope(&self, f: impl Fn(&Characteristics) -> f64) -> f64 { slope_through(&self.travels, |i| f(&self.chars[i]), self.i0) }
    /// The toe over the travel: straight ahead and at each steering position checked.
    fn toe_curves(&self) -> Vec<Vec<f64>> { let mut o = vec![self.chars.iter().map(|c| c.toe).collect::<Vec<_>>()]; o.extend(self.rack_toe.iter().map(|r| r.toe.clone())); o }
}
/// A goal's number for this corner. `target`: bump steer is measured against its slope.
pub fn goal_value(kind: GoalKind, s: &CornerSamples, target: f64) -> Option<f64> {
    let c0 = &s.chars[s.i0];
    let mean = |a: f64, b: Option<f64>| match b { Some(b) => (0.0 + a + b) / 2.0, None => a };
    match kind {
        K::BumpSteer => {
            let mut worst = 0.0;
            for toe in s.toe_curves() { for (i, t) in s.travels.iter().enumerate() { worst = max(worst, (deg(toe[i] - toe[s.i0]) - (target / 100.0) * t).abs()); } }
            Some(worst)
        }
        K::CamberGain => Some(100.0 * deg(s.slope(|c| c.camber))),
        K::RollCamber => s.roll.as_ref().map(|r| deg(r.chars.camber + r.angle)),
        K::RollCenter => c0.roll_center_height,
        K::RcMigration => s.chars.iter().all(|c| c.roll_center_height.is_some()).then(|| 100.0 * s.slope(|c| c.roll_center_height.unwrap())),
        K::Kpi => Some(deg(c0.kpi)), K::Caster => Some(deg(c0.caster)), K::ScrubRadius => Some(c0.scrub_radius), K::Trail => Some(c0.mechanical_trail), K::AntiAngle => Some(deg(c0.anti_angle_contact)),
        K::MotionRatio => s.motion_ratio,
        K::CasterGain => Some(100.0 * deg(s.slope(|c| c.caster))),
        K::TrackChange => Some(100.0 * s.slope(|c| c.half_track)),
        K::Ackermann => s.ackermann,
        K::ParkingEffort => s.effort.map(|e| e.parking), K::SteeringEffort => s.effort.map(|e| e.at_speed),
        K::ScrubLimit => Some(c0.scrub_radius.abs()),
        K::Recentering => s.effort.and_then(|e| e.recenter).map(|r| r.speed.unwrap_or(r.slow)),
        K::ContactArea => s.grip.as_ref().map(|g| mean(g.still.area, g.roll.map(|r| r.area)) / 100.0),
        K::Grip => s.grip.as_ref().map(|g| mean(g.static_peak, g.roll_peak)),
    }
}
pub const BAD: f64 = 1e3;
/// How far off a goal is, in tolerances. `start`: a largest-possible goal's number at the start.
pub fn corner_goal_residuals(goal: &Goal, s: &CornerSamples, start: Option<f64>) -> Vec<f64> {
    let tol = goal.kind.tolerance();
    let Some(shaped) = goal.usual() else {
        let w = goal.want.unwrap_or(Want::Exactly);
        return vec![goal_value(goal.kind, s, goal.target).map_or(BAD, |v| want_miss(w, v, goal.target, goal.lo, goal.hi, goal.inside, tol, start))];
    };
    let goal = &shaped;
    let along = |f: &dyn Fn(usize) -> f64| s.travels.iter().enumerate().map(|(i, t)| (f(i) - (goal.target / 100.0) * t) / tol).collect::<Vec<_>>();
    match (goal.kind, goal.kind.how()) {
        (_, How::Maximize) => { let v = goal_value(goal.kind, s, 0.0); let r = start.map_or(0.0, |r| or(r, 0.0)); vec![match v { Some(v) if v > 0.0 && r != 0.0 => (r / v) / sqrt(tol), _ => BAD }] }
        (K::Recentering, _) => {
            let Some(e) = &s.effort else { return vec![] };
            let Some(r) = &e.recenter else { return vec![BAD] };
            match r.speed { None => vec![max(0.0, goal.target - r.slow) / tol], Some(v) => vec![max(0.0, goal.target - v) / tol, max(0.0, -r.slow) / tol] }
        }
        (_, How::Limit) => goal_value(goal.kind, s, goal.target).map_or(vec![], |v| vec![if v.is_finite() { limit_miss(v, goal.target, goal.lo) / tol } else { BAD }]),
        (K::BumpSteer, _) => s.toe_curves().iter().flat_map(|toe| along(&|i| deg(toe[i] - toe[s.i0]))).collect(),
        (K::CamberGain, _) => along(&|i| deg(s.chars[i].camber - s.chars[s.i0].camber)),
        (K::CasterGain, _) => along(&|i| deg(s.chars[i].caster - s.chars[s.i0].caster)),
        (K::TrackChange, _) => along(&|i| s.chars[i].half_track - s.chars[s.i0].half_track),
        (K::RcMigration, _) => {
            let rc0 = s.chars[s.i0].roll_center_height;
            s.travels.iter().zip(&s.chars).map(|(t, c)| match (c.roll_center_height, rc0) { (Some(rc), Some(rc0)) => (rc - rc0 - (goal.target / 100.0) * t) / tol, _ => BAD }).collect()
        }
        _ => vec![match goal_value(goal.kind, s, goal.target) { Some(v) if v.is_finite() => goal_miss(v, goal.target, goal.lo, goal.hi) / tol, _ => BAD }],
    }
}
#[derive(Clone, Debug, Serialize)]
pub struct GoalReport {
    #[serde(skip_serializing_if = "Option::is_none")] pub root: Option<CornerId>, pub kind: GoalKind, pub target: f64, pub before: Option<f64>, pub after: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub lo: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub hi: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub want: Option<Want>, #[serde(skip_serializing_if = "is_zero")] pub inside: f64,
}
fn is_zero(v: &f64) -> bool { *v == 0.0 }
pub fn goal_report(g: &Goal, root: Option<CornerId>, before: Option<&CornerSamples>, after: Option<&CornerSamples>) -> GoalReport {
    let v = |s: Option<&CornerSamples>| s.and_then(|s| goal_value(g.kind, s, g.target));
    GoalReport { root, kind: g.kind, target: g.target, before: v(before), after: v(after), lo: g.lo, hi: g.hi, want: g.want, inside: g.inside }
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct VariableReport { #[serde(flatten)] pub variable: Variable, pub before: f64, pub after: f64, pub at_limit: bool }
pub fn variable_report(v: &Variable, before: f64, after: f64) -> VariableReport {
    VariableReport { variable: v.clone(), before, after, at_limit: (after <= v.low() + 1e-9 || after >= v.high() - 1e-9) && (after - before).abs() > 1e-6 }
}
/// A limit the design is at, as the car's (`ActiveBound`).
#[derive(Clone, Debug, Serialize)]
pub struct AtLimit { pub id: String, pub root: Option<CornerId>, pub kind: GoalKind, pub side: Side, pub value: f64, pub bound: f64, #[serde(skip_serializing_if = "std::ops::Not::not")] pub held: bool, #[serde(skip_serializing_if = "Option::is_none")] pub set: Option<f64> }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerReport { pub geometry: CornerGeometry, pub variables: Vec<VariableReport>, pub goals: Vec<GoalReport>, #[serde(skip_serializing_if = "Vec::is_empty")] pub at_bounds: Vec<AtLimit>, #[serde(skip_serializing_if = "Option::is_none")] pub lsq: Option<Started> }
impl CornerProblem {
    fn vars(&self) -> Vec<&Variable> { self.variables.iter().collect() }
    fn start(&self) -> Vec<f64> { self.variables.iter().map(|v| if v.point == "tirePressure" { self.at.tire.as_ref().and_then(|t| t.pressure).unwrap_or(f64::NAN) } else { variable_value(&self.geometry, v) }).collect() }
    fn design_at(&self, x: &[f64]) -> CornerGeometry { with_variables(&self.geometry, &self.vars(), x) }
    /// The pressure may be a variable.
    fn sampled_at(&self, x: &[f64]) -> SampleAt {
        let mut a = self.at.clone();
        if let (Some(i), Some(t)) = (self.variables.iter().position(|v| v.point == "tirePressure"), a.tire.as_mut()) { t.pressure = Some(x[i]); if let TireForceModel::Gas { conditions, .. } = &mut t.model { conditions.set_pressure = x[i]; } }
        a
    }
    pub fn report(&self, x: &[f64]) -> CornerReport {
        let geometry = self.design_at(x);
        let (before, after) = (sample_corner(&self.geometry, &self.at, None), sample_corner(&geometry, &self.sampled_at(x), None));
        CornerReport {
            variables: self.variables.iter().zip(self.start()).zip(x).map(|((v, b), &a)| variable_report(v, b, a)).collect(),
            goals: self.goals.iter().map(|g| goal_report(g, None, before.as_ref(), after.as_ref())).collect(), geometry, lsq: None,
            at_bounds: self.bounds.iter().filter_map(|b| { let value = b.value(after.as_ref())?; let a = b.ends.at(value, b.value(before.as_ref()), b.kind.tolerance())?; Some(AtLimit { id: b.id.clone(), root: None, kind: b.kind, side: a.side, value, bound: a.bound, held: a.set.is_some(), set: a.set }) }).collect(),
        }
    }
    /// What a design of this corner is judged by.
    fn judge(&self) -> (impl Fn(&[f64]) -> Option<Judged> + '_, Vec<Worth>) {
        let goals: Vec<&Goal> = self.goals.iter().filter(|g| g.weight > 0.0).collect();
        let kinds: Vec<GoalKind> = goals.iter().map(|g| g.kind).chain(self.bounds.iter().map(|b| b.kind)).collect();
        let x0 = self.start();
        let worth = goals.iter().map(|g| Worth { level: g.level, root: sqrt(g.weight) }).collect();
        let holds: Vec<(&Hold, f64)> = self.holds.iter().map(|h| (h, hold_target(&self.geometry, h))).collect();
        let keep = sqrt(self.keep_close.unwrap_or(0.01));
        let first = sample_corner(&self.geometry, &self.at, Some(&kinds));
        let refs: Vec<Option<f64>> = goals.iter().map(|g| first.as_ref().filter(|_| g.needs_start()).and_then(|s| goal_value(g.kind, s, if g.kind.how() == How::Maximize { 0.0 } else { g.target }))).collect();
        let started: Vec<Option<f64>> = self.bounds.iter().map(|b| b.value(first.as_ref())).collect();
        (move |x: &[f64]| attempt(|| {
            let g = self.design_at(x);
            let s = sample_corner(&g, &self.sampled_at(x), Some(&kinds))?;
            let judged = goals.iter().zip(&refs).map(|(goal, start)| corner_goal_residuals(goal, &s, *start)).collect();
            let mut r = vec![];
            for (h, v0) in &holds { r.push((hold_value(&g, h) - v0) / 1e-3); }
            for q in &self.ranges { r.push(q.miss(hold_value(&g, &q.hold))); }
            r.extend(x.iter().zip(&x0).map(|(v, x0)| (keep * (v - x0)) / 10.0));
            r.extend(self.bounds.iter().zip(&started).map(|(b, s0)| b.ends.residual(b.value(Some(&s)), *s0, b.kind.tolerance())));
            Some(Judged { goals: judged, rest: r })
        }).ok()?, worth)
    }
    /// How far off each goal (of a weight) is at `x`.
    pub fn misses(&self, x: &[f64]) -> Option<Misses> { let (judge, worth) = self.judge(); judge(x).map(|j| misses(&j, &worth)) }
    pub fn optimize(&self, on: &mut OnIteration) -> CornerReport {
        let (judge, worth) = self.judge();
        let (lo, hi): (Vec<f64>, Vec<f64>) = self.variables.iter().map(|v| (v.low(), v.high())).unzip();
        let o = LsqOptions { max_iterations: self.max_iterations.unwrap_or(60), step: 0.01, rel_tol: 1e-7, ..Default::default() };
        let lsq = by_levels(&mut |xs| xs.iter().map(|x| judge(x)).collect(), &worth, &self.start(), self.from.as_deref(), &lo, &hi, &o, self.starts.unwrap_or(1.0), on);
        CornerReport { lsq: Some(lsq.clone()), ..self.report(&lsq.lsq.x) }
    }
}
#[cfg(test)]
mod round42_tests {
    use super::*;
    /// G1, G2: each want's miss, with a margin inside its bound; *met* at the bound is the app's, the aim is inside it.
    #[test]
    fn each_want_misses_as_it_says() {
        let t = 1.0;
        assert_eq!(want_miss(Want::Exactly, 9.0, 8.0, None, None, 0.5, t, None), 1.0);
        assert_eq!(want_miss(Want::Below, 1.4, 1.5, None, None, 0.0, t, None), 0.0);
        assert!((want_miss(Want::Below, 1.5, 1.5, None, None, 0.075, 0.02, None) - 3.75).abs() < 1e-9);
        assert_eq!(want_miss(Want::Above, 2.0, 1.48, None, None, 0.0, t, None), 0.0);
        assert!((want_miss(Want::Above, 1.0, 1.48, None, None, 0.0, 0.2, None) - 2.4).abs() < 1e-9);
        assert_eq!(want_miss(Want::Between, 20.0, 0.0, Some(15.0), Some(25.0), 0.5, t, None), 0.0);
        assert_eq!(want_miss(Want::Between, 15.0, 0.0, Some(15.0), Some(25.0), 0.5, t, None), -0.5);
        assert_eq!(want_miss(Want::Between, 30.0, 0.0, Some(25.0), Some(15.0), 0.0, t, None), 5.0, "the two values in either order");
        assert_eq!(want_miss(Want::Outside, 10.0, 0.0, Some(8.0), Some(12.0), 0.0, t, None), 2.0);
        assert_eq!(want_miss(Want::Outside, 13.0, 0.0, Some(8.0), Some(12.0), 0.0, t, None), 0.0);
        assert!(want_miss(Want::Highest, 2.0, 0.0, None, None, 0.0, t, Some(1.0)) < want_miss(Want::Highest, 1.0, 0.0, None, None, 0.0, t, Some(1.0)));
        assert!(want_miss(Want::Lowest, 0.5, 0.0, None, None, 0.0, t, Some(1.0)) < want_miss(Want::Lowest, 1.0, 0.0, None, None, 0.0, t, Some(1.0)));
        assert!(want_miss(Want::Lowest, -3.0, 0.0, None, None, 0.0, t, Some(-2.0)) < want_miss(Want::Lowest, -2.0, 0.0, None, None, 0.0, t, Some(-2.0)), "values below 0 too");
        assert_eq!(want_miss(Want::Below, f64::NAN, 1.0, None, None, 0.0, t, None), BAD);
    }
    /// The kind's own way is kept where it already asks that (a run as before when nothing is set), the bound moved inside.
    #[test]
    fn the_usual_way_is_kept_where_it_fits() {
        assert_eq!(usual_of(How::Meet, None, 8.0, None, None, 1.0), Some((8.0, None, None)));
        assert_eq!(usual_of(How::Limit, Some(Want::Below), 1.5, None, None, 0.075), Some((1.425, None, None)));
        assert_eq!(usual_of(How::Limit, Some(Want::Between), 5.9, Some(1.48), Some(5.9), 0.0), Some((5.9, Some(1.48), None)));
        assert_eq!(usual_of(How::Meet, Some(Want::Between), 0.0, Some(15.0), Some(25.0), 0.5), Some((0.0, Some(15.5), Some(24.5))));
        assert_eq!(usual_of(How::Meet, Some(Want::Between), 0.0, Some(15.0), Some(16.0), 2.0), Some((0.0, Some(15.5), Some(15.5))), "met in the middle");
        assert_eq!(usual_of(How::AtLeast, Some(Want::Above), 1.2, None, None, 0.06), Some((1.26, None, None)));
        assert_eq!(usual_of(How::Meet, Some(Want::Below), 8.0, None, None, 0.0), None);
        assert_eq!(usual_of(How::Limit, Some(Want::Exactly), 8.0, None, None, 0.0), None);
        assert_eq!(usual_of(How::Maximize, Some(Want::Highest), 0.0, None, None, 0.0), Some((0.0, None, None)));
    }
}
