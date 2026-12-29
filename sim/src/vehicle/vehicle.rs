//! The whole car standing still or in a steady state: the pose where all its forces balance, and how much of its grip each tire uses.
use super::aero::*;
use super::axle_table::*;
use super::brakes::*;
use super::corner_table::*;
use super::torque_reaction::*;
use super::towing::*;
use crate::jsm::*;
use crate::math::*;
use crate::segments::G;
use crate::spring::*;
use crate::tire::geometry::*;
use crate::tire::magic::*;
use crate::tire::model::*;
use crate::tire::table::TireTable;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrakeMount { None, #[default] Outboard, Inboard, Driveline }
impl BrakeMount { pub fn on_chassis(self) -> bool { matches!(self, BrakeMount::Inboard | BrakeMount::Driveline) } }
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriveMount { #[default] None, Chassis, Hub }
#[derive(Clone, Debug)]
pub struct CornerTire { pub profile: TireProfile, pub model: TireForceModel, pub grip: Option<TireGrip> }
#[derive(Clone, Debug)]
pub struct VehicleCorner {
    pub table: Table, pub spring: SpringSpec, pub unsprung_mass: f64, pub tire: CornerTire, pub brake: BrakeMount, pub drive: DriveMount,
    pub abs: bool, pub abs_low: bool, pub damper: Option<DamperSpec>, pub rigid: bool,
    /// The tire's force from a table (a drive), instead of from the patch itself.
    pub tire_table: Option<Arc<TireTable>>,
    pub second: Option<SecondCorner>,
}
/// A second spring, damper or both at a corner: where its lower mount goes, from a table that follows it.
#[derive(Clone, Debug)]
pub struct SecondCorner { pub table: Table, pub chassis: Vec3, pub spring: Option<SpringSpec>, pub damper: Option<DamperSpec> }
/// Its length (mm), and that per mm of the wheel's own travel and of the other wheel's.
#[derive(Clone, Copy, Debug, Default)]
pub struct SecondAt { pub l: f64, pub dl: f64, pub dl_x: f64 }
impl SecondCorner {
    pub fn at(&self, q: f64, other: f64) -> SecondAt {
        let (p, d, dx) = match &self.table { Table::Corner(t) => { let (p, d) = t.ex_at(q); (p, d, vec3(0.0, 0.0, 0.0)) } Table::Axle(t, left) => { let s = t.at(*left, q, other); (s.own.ex, s.own.dex, s.dex_x) } };
        let r = sub(p, self.chassis); let l = max(sqrt(dot(r, r)), 1e-9);
        SecondAt { l, dl: dot(r, d) / l, dl_x: dot(r, dx) / l }
    }
    /// The spring's push (N).
    pub fn force(&self, l: f64) -> f64 { match &self.spring { Some(s) if l.is_finite() => spring_force(s, l), _ => 0.0 } }
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct CornerSample { pub own: CornerSampleAt, /** Per mm of the other wheel: center, contact, damper length. */ pub other: Option<(Vec3, Vec3, f64)> }
impl VehicleCorner {
    pub fn on_axle(&self) -> bool { matches!(self.table, Table::Axle(..)) }
    pub fn axle(&self) -> Option<(&Arc<AxleTable>, bool)> { match &self.table { Table::Axle(t, left) => Some((t, *left)), _ => None } }
    pub fn sample(&self, q: f64, other: f64) -> CornerSample {
        match &self.table { Table::Corner(t) => CornerSample { own: t.at(q), other: None }, Table::Axle(t, left) => { let s = t.at(*left, q, other); CornerSample { own: s.own, other: Some((s.dwc_x, s.dcpm_x, s.dl_x)) } } }
    }
}

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffType { #[default] Open, Locked, Lsd }
/// The front shares of the drive a center differential allows.
pub fn drive_band(center: DiffType, split: f64) -> (f64, f64) {
    let s = min(1.0, max(0.0, split));
    match center { DiffType::Locked => (0.0, 1.0), DiffType::Lsd => (min(s, 1.0 / 4.5), max(s, 3.5 / 4.5)), DiffType::Open => (s, s) }
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DamperCurves { #[serde(default)] pub bump: Vec<(f64, f64)>, #[serde(default)] pub rebound: Vec<(f64, f64)> }
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamperSpec {
    pub bump: f64, pub rebound: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bump_high: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rebound_high: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bump_knee: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rebound_knee: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub curve: Option<DamperCurves>,
}
/// A damper's force from its measured points (speed m/s, force N), a straight line between them and past the last.
pub fn curve_force(pts: &[(f64, f64)], s: f64) -> f64 {
    let mut p = (0.0, 0.0);
    let mut it = pts.iter().filter(|x| x.0 > 0.0).peekable();
    let Some(mut q) = it.next().copied() else { return 0.0 };
    while s > q.0 { match it.next() { Some(&n) => { p = q; q = n; } None => break } }
    p.1 + ((q.1 - p.1) * (s - p.0)) / or(q.0 - p.0, 1.0)
}
pub fn blend_curves(soft: &[(f64, f64)], firm: &[(f64, f64)], t: f64) -> Vec<(f64, f64)> {
    if firm.is_empty() || !(t > 0.0) { return soft.to_vec(); }
    if soft.is_empty() || t >= 1.0 { return firm.to_vec(); }
    let mut speeds: Vec<f64> = vec![];
    for &(v, _) in soft.iter().chain(firm) { if !speeds.contains(&v) { speeds.push(v); } }
    speeds.sort_by(|a, b| a.partial_cmp(b).unwrap());
    speeds.into_iter().map(|v| (v, (1.0 - t) * curve_force(soft, v) + t * curve_force(firm, v))).collect()
}
/// The damper's force (N) at a speed (m/s, + = lengthening).
#[inline]
pub fn damper_force(d: &DamperSpec, v: f64) -> f64 {
    let ext = v > 0.0;
    if let Some(cv) = &d.curve { let c = if ext { &cv.rebound } else { &cv.bump }; if !c.is_empty() { return sign(v) * curve_force(c, v.abs()); } }
    let (c, ch, knee) = if ext { (d.rebound, d.rebound_high, d.rebound_knee) } else { (d.bump, d.bump_high, d.bump_knee) };
    let s = v.abs();
    let f = match (ch, knee) { (Some(ch), Some(knee)) if knee > 0.0 && !(s <= knee) => c * knee + ch * (s - knee), _ => c * s };
    sign(v) * f
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BarEnds { pub pivot: Vec3, pub tip: Vec3 }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum AntiRollBar {
    #[default] None,
    WheelRate { rate: f64 },
    #[serde(rename_all = "camelCase")]
    TorsionBar { bar_rate: f64, lever: f64, #[serde(default, skip_serializing_if = "Option::is_none")] ends: Option<BarEnds> },
}
/// A bar arm's angle when its link's far end is at `m` (it was at `m0`), and how the angle moves with `m`.
pub fn bar_arm_angle(e: &BarEnds, m0: Vec3, m: Vec3) -> Option<(f64, Vec3)> {
    let (rx, ry, rz) = (e.tip.x - e.pivot.x, e.tip.y - e.pivot.y, e.tip.z - e.pivot.z);
    let l2 = sq(e.tip.x - m0.x) + sq(e.tip.y - m0.y) + sq(e.tip.z - m0.z);
    let mut th = 0.0;
    for _ in 0..30 {
        let (c, s) = (cos(th), sin(th));
        let d = vec3(e.pivot.x + rx - m.x, e.pivot.y + ry * c - rz * s - m.y, e.pivot.z + ry * s + rz * c - m.z);
        let g = d.x * d.x + d.y * d.y + d.z * d.z - l2;
        let gth = 2.0 * (d.y * (-ry * s - rz * c) + d.z * (ry * c - rz * s));
        if !(gth.abs() > 1e-9) { return None; }
        let step = g / gth;
        th -= max(-0.3, min(0.3, step));
        if step.abs() < 1e-12 { return Some((th, vec3((2.0 * d.x) / gth, (2.0 * d.y) / gth, (2.0 * d.z) / gth))); }
    }
    None
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum HeaveSpring {
    #[default] None,
    WheelRate { rate: f64 },
    Monoshock { rate: f64, #[serde(default, skip_serializing_if = "Option::is_none")] preload: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] damper: Option<DamperSpec> },
}
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxleShared { pub anti_roll_bar: AntiRollBar, pub heave_spring: HeaveSpring }
impl AxleShared { pub fn coupled(&self) -> bool { self.anti_roll_bar != AntiRollBar::None || self.heave_spring != HeaveSpring::None } }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum LinkMode { Sum, Difference }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CornerLink { pub a: CornerId, pub b: CornerId, pub mode: LinkMode, pub rate: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub damper: Option<DamperSpec> }
/// The pull of the hydraulic or mechanical links between corners on one of them, per mm of its travel.
pub fn link_force(links: &[CornerLink], k: usize, q: f64, travel: impl Fn(usize) -> f64) -> f64 {
    let mut f = 0.0;
    for l in links {
        let (a, b) = (l.a.k(), l.b.k());
        if a != k && b != k { continue; }
        let qo = travel(if a == k { b } else { a });
        f -= if l.mode == LinkMode::Sum { (l.rate * (q + qo)) / 2.0 } else { l.rate * (q - qo) };
    }
    f
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameTwist { pub stiffness: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub damping: Option<f64>, #[serde(rename = "axisY")] pub axis_y: f64 }
/// Brake and throttle at once: the drive (N), the pedal's braking (N), a brake at single corners (N), driven corners cut off.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Overlap { pub drive: f64, pub pedal_brake: f64, pub brake: [f64; 4], pub cut: [bool; 4] }
impl Overlap { pub fn net(&self) -> f64 { self.drive - self.pedal_brake - self.brake.iter().fold(0.0, |a, b| a + b) } }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeLimit { pub front: f64, pub rear: f64, pub max_pedal: f64 }

/// The car and the state it's asked to hold.
#[derive(Clone, Debug)]
pub struct VehicleInput {
    pub links: Vec<CornerLink>, pub corners: [VehicleCorner; 4], pub total_mass: f64, pub cg: Vec3, pub wheelbase: f64, pub ground_y: f64,
    pub lateral_g: f64, pub braking_g: f64, pub brake_bias: Option<f64>, pub brake_bias_curve: Option<BiasCurve>, pub accel_g: f64, pub drive_split: Option<f64>,
    pub shared: Ends<AxleShared>, pub gravity_scale: f64, pub ground_offset: [f64; 4], pub tire_grip: Option<TireGrip>, pub brake_limit: Option<BrakeLimit>, pub trailer: Option<TrailerSpec>,
    pub rolling_resistance: f64, pub speed: Option<f64>, pub yaw_rate: Option<f64>, pub aero: Option<AeroInput>, pub diff: Ends<DiffType>, pub center_diff: DiffType, pub lsd_bias: Option<f64>,
    pub overlap: Option<Overlap>, pub brake_tc: bool, pub torque_reaction: Option<TorqueReaction>, pub frame_twist: Option<FrameTwist>,
}
impl VehicleInput {
    fn shared_at(&self, k: usize) -> &AxleShared { if is_front(k) { &self.shared.front } else { &self.shared.rear } }
    fn diff_at(&self, front: bool) -> DiffType { if front { self.diff.front } else { self.diff.rear } }
    fn rh0(&self) -> (f64, f64) { (-self.ground_y, -self.ground_y) }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SlipState { Grip, Sliding, AbsLimit, Locked, Wheelspin }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerGrip {
    pub capacity: f64, pub cap_y: f64, pub cap_x: f64, pub utilization: f64, pub slip_angle: f64, pub slip_ratio: f64, pub camber_to_turn: f64, pub state: SlipState, pub deliverable: f64, pub shortfall: f64,
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum LimitKind { Understeer, Oversteer, Braking, LockUp, Traction }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct GripLimit { pub kind: LimitKind, pub corners: Vec<CornerId>, pub text: String }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct GripSummary { pub corners: Cor<CornerGrip>, pub axles: Ends<f64>, pub passed: bool, pub limits: Vec<GripLimit>, pub max_utilization: f64 }

/// From a corner's own coordinates (as if it were front left) to the car's.
#[derive(Clone, Copy, Debug)]
pub struct Placement { pub side: f64, pub dz: f64 }
pub fn placement(k: usize, wheelbase: f64) -> Placement { Placement { side: if is_left(k) { 1.0 } else { -1.0 }, dz: if is_front(k) { 0.0 } else { -wheelbase } } }
impl Placement {
    #[inline(always)] pub fn point(&self, p: Vec3) -> Vec3 { vec3(self.side * p.x, p.y, p.z + self.dz) }
    #[inline(always)] pub fn dir(&self, d: Vec3) -> Vec3 { vec3(self.side * d.x, d.y, d.z) }
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ChassisPose { pub heave: f64, pub roll: f64, pub pitch: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub twist: Option<f64> }
#[derive(Clone, Copy, Debug)]
pub struct PoseFns { cr: f64, sr: f64, cp: f64, sp: f64, heave: f64, /** The frame's twist: cos, sin, the axis' height. */ tw: Option<(f64, f64, f64)> }
pub fn pose_fns(p: &ChassisPose) -> PoseFns { PoseFns { cr: cos(p.roll), sr: sin(p.roll), cp: cos(p.pitch), sp: sin(p.pitch), heave: p.heave, tw: None } }
pub fn corner_pose_fns(p: &ChassisPose, rear: bool, axis_y: f64) -> PoseFns {
    let mut f = pose_fns(p); let t = p.twist.unwrap_or(0.0);
    if rear && t != 0.0 { f.tw = Some((cos(t), sin(t), axis_y)); }
    f
}
impl PoseFns {
    #[inline] pub fn rot(&self, p: Vec3) -> Vec3 {
        let p = match self.tw { Some((c, s, _)) => vec3(p.x * c - p.y * s, p.x * s + p.y * c, p.z), None => p };
        self.rot0(p)
    }
    #[inline(always)] fn rot0(&self, p: Vec3) -> Vec3 {
        let y1 = p.y * self.cp - p.z * self.sp; let z1 = p.y * self.sp + p.z * self.cp;
        vec3(p.x * self.cr - y1 * self.sr, p.x * self.sr + y1 * self.cr, z1)
    }
    #[inline] pub fn point(&self, p: Vec3) -> Vec3 {
        let p = match self.tw { Some((c, s, ay)) => vec3(p.x * c - (p.y - ay) * s, ay + p.x * s + (p.y - ay) * c, p.z), None => p };
        add(self.rot0(p), vec3(0.0, self.heave, 0.0))
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Sprung { pub mass: f64, pub cg: Vec3 }
/// How the body's mass splits when the frame twists: the rear's share, each half's center.
pub struct FrameHalves { pub rear: f64, pub cg_f: Vec3, pub cg_r: Vec3 }
pub fn frame_halves(sp: &Sprung, wheelbase: f64) -> FrameHalves {
    let s = min(0.95, max(0.05, if wheelbase > 0.0 { -sp.cg.z / wheelbase } else { 0.5 }));
    FrameHalves { rear: s, cg_f: vec3(sp.cg.x, sp.cg.y, sp.cg.z + s * wheelbase), cg_r: vec3(sp.cg.x, sp.cg.y, sp.cg.z - (1.0 - s) * wheelbase) }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum CornerStatus { Ok, DroopLimit, BumpLimit }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerResult {
    pub id: CornerId, pub travel: f64, pub status: CornerStatus, pub tire_load: f64, pub lateral_force: f64, pub longitudinal_force: f64, pub brake_force: f64, pub drive_force: f64, pub spring_force: f64, pub shared_force: f64,
    pub contact: Vec3, pub wheel_center: Vec3, pub inclination: f64, pub axis_world: Vec3, #[serde(with = "crate::json::nan")] pub spring_length: f64, pub on_bump_stop: bool, pub ground_y: f64,
    /// The second spring's push (N), when the corner has one.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub second_force: Option<f64>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Unmet { pub accel: bool, pub brake: bool, #[serde(default, skip_serializing_if = "std::ops::Not::not")] pub brake_capacity: bool }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AeroResult { pub drag: f64, pub lift_f: f64, pub lift_r: f64, #[serde(default, skip_serializing_if = "Vec::is_empty")] pub outside: Vec<String> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BrakePedal { #[serde(with = "crate::json::inf")] pub needed: f64, pub max: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct HitchLoad { pub point: Vec3, pub force: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct AxleReaction { pub torque: f64, pub moment: f64, pub on: ShaftOn }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleResult {
    pub pose: ChassisPose, pub corners: Cor<CornerResult>, pub converged: bool, pub iterations: usize, pub residual: [f64; 3], pub sprung_mass: f64, pub sprung_cg: Vec3, pub notes: Vec<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub grip: Option<GripSummary>,
    pub unmet: Unmet,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub aero: Option<AeroResult>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub brake_pedal: Option<BrakePedal>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub hitch: Option<HitchLoad>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub torque_reaction: Option<EndsOpt<AxleReaction>>,
}
/// The body without its wheels.
pub fn sprung_properties(input: &VehicleInput) -> Sprung {
    let mut m = input.total_mass;
    let mut sum = vec3(input.cg.x * m, input.cg.y * m, input.cg.z * m);
    for (k, c) in input.corners.iter().enumerate() {
        let wc = placement(k, input.wheelbase).point(c.table.at(0.0).wc);
        m -= c.unsprung_mass;
        sum = sub(sum, vec3(wc.x * c.unsprung_mass, wc.y * c.unsprung_mass, wc.z * c.unsprung_mass));
    }
    Sprung { mass: m, cg: vec3(sum.x / m, sum.y / m, sum.z / m) }
}
/// What the anti-roll bar and the shared spring push on one wheel, per mm of its travel.
pub fn shared_force(c: &VehicleCorner, partner: Option<&VehicleCorner>, axle: &AxleShared, q: f64, q_other: f64) -> f64 {
    let mut f = 0.0;
    match (axle.anti_roll_bar, partner) {
        (AntiRollBar::WheelRate { rate }, _) => f -= rate * (q - q_other),
        (AntiRollBar::TorsionBar { bar_rate, lever, ends }, Some(p)) => {
            let same = match (c.axle(), p.axle()) { (Some((t, me)), Some((u, it))) if Arc::ptr_eq(t, u) => Some((t, me, it)), _ => None };
            if let Some((t, me, it)) = same {
                if let Some(e) = &ends {
                    let (a, b) = (t.at(me, q, q_other), t.at(it, q_other, q));
                    if let (Some(aa), Some(bb)) = (bar_arm_angle(e, t.at(me, 0.0, 0.0).own.ex, a.own.ex), bar_arm_angle(e, t.at(it, 0.0, 0.0).own.ex, b.own.ex)) {
                        f -= bar_rate * (aa.0 - bb.0) * (dot(aa.1, a.own.dex) - dot(bb.1, b.dex_x));
                    }
                } else if lever > 0.0 {
                    let (a, b, a0, b0) = (t.at(me, q, q_other), t.at(it, q_other, q), t.at(me, 0.0, 0.0), t.at(it, 0.0, 0.0));
                    let twist = ((a.own.ex.y - a0.own.ex.y) - (b.own.ex.y - b0.own.ex.y)) / lever;
                    f -= ((bar_rate * twist) / lever) * (a.own.dex.y - b.dex_x.y);
                }
            } else if let Some(e) = &ends {
                let (a, b) = (c.table.at(q), p.table.at(q_other));
                if let (Some(aa), Some(bb)) = (bar_arm_angle(e, c.table.at(0.0).ex, a.ex), bar_arm_angle(e, p.table.at(0.0).ex, b.ex)) { f -= bar_rate * (aa.0 - bb.0) * dot(aa.1, a.dex); }
            } else if lever > 0.0 {
                let (a, b) = (c.table.at(q), p.table.at(q_other));
                let twist = ((a.ex.y - c.table.at(0.0).ex.y) - (b.ex.y - p.table.at(0.0).ex.y)) / lever;
                f -= ((bar_rate * twist) / lever) * a.dex.y;
            }
        }
        _ => {}
    }
    match &axle.heave_spring {
        HeaveSpring::WheelRate { rate } => f -= rate * (q + q_other) / 2.0,
        HeaveSpring::Monoshock { rate, preload, .. } => f -= preload.unwrap_or(0.0) + rate * (q + q_other) / 2.0,
        HeaveSpring::None => {}
    }
    f
}
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct CornerLoads { pub lateral: f64, pub brake: f64, pub drive: f64, pub a_z: f64, pub couple: f64 }
/// What a corner shares with the rest of the car.
struct Sharing<'a> { partner: Option<&'a VehicleCorner>, axle: &'a AxleShared, links: &'a [CornerLink], held: [f64; 4] }
struct Work { work: f64, cross: f64, ft: f64, fs: f64, second: Option<f64>, f_shared: f64, s: CornerSampleAt, wc: Vec3, axis: Vec3, p: PoseFns, pl: Placement, g_y: f64 }
#[allow(clippy::too_many_arguments)]
fn corner_work(k: usize, input: &VehicleInput, pose: &ChassisPose, f: &CornerLoads, sh: &Sharing, q: f64, q_other: f64) -> Work {
    let c = &input.corners[k];
    let pl = placement(k, input.wheelbase);
    let p = corner_pose_fns(pose, input.frame_twist.is_some() && !is_front(k), input.frame_twist.map_or(0.0, |t| t.axis_y));
    let inboard = c.brake.on_chassis(); let hub = c.drive == DriveMount::Hub;
    let smp = c.sample(q, q_other); let s = smp.own;
    let wc = p.point(pl.point(s.wc));
    let axis = p.rot(pl.dir(s.axis));
    let dcp = p.rot(pl.dir(s.dcpm));
    let dwc = p.rot(pl.dir(s.dwc));
    let g_y = input.ground_y + input.ground_offset[k];
    let h0 = wc.y - g_y;
    let ft = match &c.tire_table {
        Some(t) => { let f0 = t.at(h0, axis.y); if f0 > 0.0 { max(0.0, f0 + 0.0) } else { 0.0 } }
        None => { let patch = local_patch(&c.tire.profile, h0, axis.y, c.tire.model.uses_penetration()); if patch.in_contact { max(0.0, tire_force(&c.tire.model, &c.tire.profile, &patch).force + 0.0) } else { 0.0 } }
    };
    let fs = if s.l.is_finite() { spring_force(&c.spring, s.l) } else { 0.0 };
    let f_shared = shared_force(c, sh.partner, sh.axle, q, q_other) + if sh.links.is_empty() { 0.0 } else { link_force(sh.links, k, q, |o| sh.held[o]) };
    let (um, gs, lg) = (c.unsprung_mass, input.gravity_scale, input.lateral_g);
    let work = ft * dcp.y + f.lateral * dcp.x + f.brake * (if inboard { dwc.z } else { dcp.z }) + f.drive * (if hub { dcp.z } else { dwc.z })
        - um * G * gs * dwc.y - um * lg * G * dwc.x - um * f.a_z * dwc.z + (if s.dl.is_finite() { fs * s.dl } else { 0.0 }) + f_shared + (if f.couple != 0.0 { f.couple * pl.dir(s.dwc).y } else { 0.0 });
    let second = c.second.as_ref().filter(|_| !c.rigid).map(|u| { let a = u.at(q, q_other); (u.force(a.l), a) });
    let work = match second { Some((f2, a)) => work + f2 * a.dl, None => work };
    let mut cross = 0.0;
    if let Some((dwc_o, dcp_o, dl_o)) = smp.other {
        let (dcp_x, dwc_x) = (p.rot(pl.dir(dcp_o)), p.rot(pl.dir(dwc_o)));
        cross = ft * dcp_x.y + f.lateral * dcp_x.x + f.brake * (if inboard { dwc_x.z } else { dcp_x.z }) + f.drive * (if hub { dcp_x.z } else { dwc_x.z })
            - um * G * gs * dwc_x.y - um * lg * G * dwc_x.x - um * f.a_z * dwc_x.z + (if dl_o.is_finite() { fs * dl_o } else { 0.0 }) + (if f.couple != 0.0 { f.couple * pl.dir(dwc_o).y } else { 0.0 });
    }
    if let Some((f2, a)) = second { cross += f2 * a.dl_x; }
    Work { work, cross, ft, fs, second: second.map(|x| x.0), f_shared, s, wc, axis, p, pl, g_y }
}
fn corner_result(k: usize, c: &VehicleCorner, f: &CornerLoads, q: f64, status: CornerStatus, r: &Work) -> CornerResult {
    let cp = r.p.point(r.pl.point(r.s.cp));
    CornerResult {
        id: CornerId::of(k), travel: q, status, tire_load: r.ft, lateral_force: f.lateral, longitudinal_force: f.brake + f.drive, brake_force: f.brake, drive_force: f.drive, spring_force: r.fs, shared_force: r.f_shared,
        contact: vec3(cp.x, r.g_y, cp.z), wheel_center: r.wc, inclination: -asin(max(-1.0, min(1.0, r.axis.y))), axis_world: r.axis, ground_y: r.g_y, spring_length: r.s.l,
        on_bump_stop: c.spring.bump_stop_length.is_some_and(|b| r.s.l.is_finite() && r.s.l < b), second_force: r.second,
    }
}
fn settle1(work: impl Fn(f64) -> f64, lo: f64, hi: f64, guess: Option<f64>) -> (f64, CornerStatus) {
    let (w_lo, w_hi) = (work(lo), work(hi));
    if w_lo <= 0.0 { return (lo, CornerStatus::DroopLimit); }
    if w_hi >= 0.0 { return (hi, CornerStatus::BumpLimit); }
    let (mut a, mut b, mut fa, mut fb) = (lo, hi, w_lo, w_hi);
    if let Some(g) = guess {
        let (ga, gb) = (max(lo, g - 3.0), min(hi, g + 3.0));
        let (wa, wb) = (work(ga), work(gb));
        if wa > 0.0 && wb < 0.0 { a = ga; b = gb; fa = wa; fb = wb; }
    }
    (illinois(work, a, b, fa, fb, 1e-5), CornerStatus::Ok)
}
/// Both wheels of an axle whose movements depend on each other.
#[allow(clippy::too_many_arguments)]
fn settle_axle(l: usize, r: usize, input: &VehicleInput, pose: &ChassisPose, f: &[CornerLoads; 4], axle: &AxleShared, guess: (Option<f64>, Option<f64>), links: &[CornerLink], held: [f64; 4]) -> (CornerResult, CornerResult) {
    let (a, b) = (&input.corners[l], &input.corners[r]);
    let (sa, sb) = (Sharing { partner: Some(b), axle, links, held }, Sharing { partner: Some(a), axle, links, held });
    let both = |qa: f64, qb: f64| {
        let ra = corner_work(l, input, pose, &f[l], &sa, qa, qb);
        let rb = corner_work(r, input, pose, &f[r], &sb, qb, qa);
        (ra.work + if b.on_axle() { rb.cross } else { 0.0 }, rb.work + if a.on_axle() { ra.cross } else { 0.0 })
    };
    let mut qa = guess.0.unwrap_or(0.0); let mut qb = guess.1.unwrap_or(0.0);
    let (alo, ahi, blo, bhi) = (a.table.lo(), a.table.hi(), b.table.lo(), b.table.hi());
    let clamp_a = |q: f64| min(ahi, max(alo, q)); let clamp_b = |q: f64| min(bhi, max(blo, q));
    let miss = |qa: f64, qb: f64, g: (f64, f64)| hypot2(
        if (qa <= alo + 1e-6 && g.0 < 0.0) || (qa >= ahi - 1e-6 && g.0 > 0.0) { 0.0 } else { g.0 },
        if (qb <= blo + 1e-6 && g.1 < 0.0) || (qb >= bhi - 1e-6 && g.1 > 0.0) { 0.0 } else { g.1 });
    let tol = 1e-6;
    let mut g = both(qa, qb);
    let mut it = 0;
    while it < 30 && miss(qa, qb, g) > tol {
        it += 1;
        let (ga, gb) = g;
        let h = 1e-3;
        let (p1, p2) = (both(qa + h, qb), both(qa, qb + h));
        let (j11, j12, j21, j22) = ((p1.0 - ga) / h, (p2.0 - ga) / h, (p1.1 - gb) / h, (p2.1 - gb) / h);
        let det = j11 * j22 - j12 * j21;
        if !det.is_finite() || det.abs() < 1e-12 { break; }
        let mut da = (-ga * j22 + gb * j12) / det; let mut db = (-gb * j11 + ga * j21) / det;
        let m = max(da.abs(), db.abs());
        if m > 10.0 { da *= 10.0 / m; db *= 10.0 / m; }
        let m0 = miss(qa, qb, g);
        let mut moved = false;
        for _ in 0..12 {
            let (na, nb) = (clamp_a(qa + da), clamp_b(qb + db));
            let gn = both(na, nb);
            if miss(na, nb, gn) < m0 { moved = (na - qa).abs() > 1e-9 || (nb - qb).abs() > 1e-9; qa = na; qb = nb; g = gn; break; }
            da /= 2.0; db /= 2.0;
        }
        if !moved { break; }
    }
    let mut sweep = 0;
    while sweep < 60 && miss(qa, qb, g) > tol {
        sweep += 1;
        qa = settle1(|q| both(q, qb).0, alo, ahi, Some(qa)).0;
        qb = settle1(|q| both(qa, q).1, blo, bhi, Some(qb)).0;
        g = both(qa, qb);
    }
    let pinned = |q: f64, lo: f64, hi: f64, w: f64| if q <= lo + 1e-6 && w < 0.0 { CornerStatus::DroopLimit } else if q >= hi - 1e-6 && w > 0.0 { CornerStatus::BumpLimit } else { CornerStatus::Ok };
    let w = both(qa, qb);
    let mut sta = pinned(qa, alo, ahi, w.0); let mut stb = pinned(qb, blo, bhi, w.1);
    if sta != CornerStatus::Ok && stb == CornerStatus::Ok { let r = settle1(|q| both(qa, q).1, blo, bhi, Some(qb)); qb = r.0; stb = r.1; }
    else if stb != CornerStatus::Ok && sta == CornerStatus::Ok { let r = settle1(|q| both(q, qb).0, alo, ahi, Some(qa)); qa = r.0; sta = r.1; }
    let ra = corner_work(l, input, pose, &f[l], &sa, qa, qb);
    let rb = corner_work(r, input, pose, &f[r], &sb, qb, qa);
    (corner_result(l, a, &f[l], qa, sta, &ra), corner_result(r, b, &f[r], qb, stb, &rb))
}
fn moment_of(r: Vec3, f: Vec3) -> (f64, f64) { let m = cross(r, f); (m.z, m.x) }

/// How an axle's braking splits between its wheels.
pub fn brake_split(input: &VehicleInput, l: usize, r: usize, loads: &[f64; 4]) -> (f64, f64) {
    let end = |k: usize| { let c = &input.corners[k]; BrakeEnd { brake: c.brake, drive: c.drive, abs: c.abs, abs_low: c.abs_low } };
    split_between(end(l), end(r), input.diff_at(is_front(l)), input.lsd_bias, loads[l], loads[r])
}
/// What a wheel's share of its axle's braking hangs on.
#[derive(Clone, Copy)]
pub struct BrakeEnd { pub brake: BrakeMount, pub drive: DriveMount, pub abs: bool, pub abs_low: bool }
pub fn split_between(cl: BrakeEnd, cr: BrakeEnd, diff: DiffType, lsd_bias: Option<f64>, load_l: f64, load_r: f64) -> (f64, f64) {
    let braked = (cl.brake != BrakeMount::None, cr.brake != BrakeMount::None);
    if !braked.0 || !braked.1 { return if braked.0 { (1.0, 0.0) } else if braked.1 { (0.0, 1.0) } else { (0.5, 0.5) }; }
    if cl.abs && cr.abs && !(cl.abs_low && cr.abs_low) {
        let (a, b) = (max(0.0, load_l), max(0.0, load_r));
        return if a + b > 0.0 { (a / (a + b), b / (a + b)) } else { (0.5, 0.5) };
    }
    let driven = cl.drive == DriveMount::Chassis || cr.drive == DriveMount::Chassis;
    let through = cl.brake == BrakeMount::Driveline || cr.brake == BrakeMount::Driveline;
    diff_split(if driven || through { diff } else { DiffType::Open }, load_l, load_r, lsd_bias.unwrap_or(2.5))
}
fn brake_shares(input: &VehicleInput, loads: &[f64; 4]) -> [f64; 4] {
    let axle = |a: usize| (a..a + 2).filter(|&k| input.corners[k].brake != BrakeMount::None).fold(0.0, |s, k| s + max(0.0, loads[k]));
    let mut bias = min(1.0, max(0.0, bias_at(input.brake_bias.unwrap_or(0.6), input.brake_bias_curve.as_ref(), input.braking_g.abs() * input.total_mass * 9.81)));
    if axle(0) <= 0.0 { bias = 0.0; }
    if axle(2) <= 0.0 { bias = if axle(0) > 0.0 { 1.0 } else { bias }; }
    let (f, r) = (brake_split(input, FL, FR, loads), brake_split(input, RL, RR, loads));
    [bias * f.0, bias * f.1, (1.0 - bias) * r.0, (1.0 - bias) * r.1]
}
/// Shares a side force between an axle's tires so both use the same part of their grip: the forces, and that part.
pub fn share_lateral(f: f64, fx: [f64; 2], cap: [f64; 2], cap_x: [f64; 2]) -> ([f64; 2], f64) {
    let need = f.abs();
    let x2 = [sq(fx[0] / max(cap_x[0], 1e-9)), sq(fx[1] / max(cap_x[1], 1e-9))];
    let lat = |u: f64| [cap[0] * sqrt(max(0.0, u * u - x2[0])), cap[1] * sqrt(max(0.0, u * u - x2[1]))];
    let total = |u: f64| { let l = lat(u); 0.0 + l[0] + l[1] };
    if !(cap[0] > 0.0) && !(cap[1] > 0.0) { return ([f / 2.0; 2], INF); }
    let (mut lo, mut hi) = (0.0, 1.0);
    while total(hi) < need && hi < 1e3 { hi *= 2.0; }
    for _ in 0..60 { let m = (lo + hi) / 2.0; if total(m) < need { lo = m; } else { hi = m; } }
    let l = lat(hi);
    let sum = or(0.0 + l[0] + l[1], 1.0);
    ([(sign(f) * l[0] * need) / sum, (sign(f) * l[1] * need) / sum], hi)
}
pub const SLIP_STIFFNESS: f64 = 18.0;
/// The drive at each wheel of a locked axle in a turn (both turn at one speed, the outer has further to go).
pub fn locked_axle_forces(drive: f64, u: f64, yaw: f64, half_track: [f64; 2], loads: [f64; 2], peaks: Option<[f64; 2]>) -> [f64; 2] {
    let v = [max(u - yaw * half_track[0], 0.3), max(u + yaw * half_track[1], 0.3)];
    let c = loads.map(|fz| SLIP_STIFFNESS * max(fz, 0.0));
    if !(c[0] + c[1] > 0.0) { return [drive / 2.0; 2]; }
    let a = c[0] / v[0] + c[1] / v[1];
    let w_r = (drive + c[0] + c[1]) / a;
    let cap = |x: f64, i: usize| { let p = peaks.map_or(INF, |p| p[i]); max(-p, min(p, x)) };
    [cap(c[0] * (w_r - v[0]) / v[0], 0), cap(c[1] * (w_r - v[1]) / v[1], 1)]
}
fn diff_split(diff: DiffType, load_l: f64, load_r: f64, bias: f64) -> (f64, f64) {
    if diff == DiffType::Open { return (0.5, 0.5); }
    let (l, r) = (max(load_l, 0.0), max(load_r, 0.0));
    if l + r <= 0.0 { return (0.5, 0.5); }
    let mut a = l / (l + r);
    if diff == DiffType::Lsd { let lim = bias / (1.0 + bias); a = min(lim, max(1.0 - lim, a)); }
    (a, 1.0 - a)
}
/// The state's forces before they're shared between the tires.
#[derive(Clone, Debug)]
pub struct ForceSetup {
    pub gs: f64, pub w: f64, pub lat_total: f64, pub brake_total: f64, pub drive_total: f64, pub a_z: f64, pub drive_shares: [f64; 4], pub front_lat_share: f64, pub notes: Vec<String>, pub unmet: Unmet,
    pub brake_pedal: Option<BrakePedal>, pub hitch: Option<HitchLoad>,
}
pub fn force_setup(input: &VehicleInput) -> ForceSetup {
    let gs = input.gravity_scale; let m = input.total_mass;
    let w = m * G * gs;
    let lat_total_car = m * input.lateral_g * G;
    let mut notes = vec![];
    let kinematic_z = (max(0.0, input.accel_g) - max(0.0, input.braking_g)) * G;
    let rh0 = input.rh0();
    let drag = input.aero.as_ref().map_or(0.0, |a| aero_forces(a, rh0, rh0, 0.0, 0.0, 2600.0).drag);
    let hitch = input.trailer.as_ref().map(|t| HitchLoad { point: hitch_point(t, input.ground_y, input.wheelbase), force: hitch_force(t, input.lateral_g, kinematic_z / G, gs) });
    let rolling = max(0.0, input.rolling_resistance) * gs;
    let tire_net = input.accel_g - input.braking_g + drag / (m * G) + rolling - hitch.map_or(0.0, |h| h.force.z / (m * G)) - input.overlap.as_ref().map_or(0.0, |o| o.net()) / (m * G);
    let mut braking_g = max(0.0, -tire_net);
    let powered: Vec<usize> = (0..4).filter(|&k| input.corners[k].drive != DriveMount::None).collect();
    let braked = input.corners.iter().any(|c| c.brake != BrakeMount::None);
    let mut accel_g = max(0.0, tire_net);
    let mut unmet = Unmet::default();
    if accel_g > 1e-9 && powered.is_empty() { notes.push("No powered corners: the car cannot accelerate (mark corners as Powered).".to_string()); accel_g = 0.0; unmet.accel = true; }
    if braking_g > 1e-9 && !braked { notes.push("No brakes: the car cannot slow down.".to_string()); braking_g = 0.0; unmet.brake = true; }
    let ov = input.overlap.as_ref();
    let brake_total = m * braking_g * G + if braked { max(0.0, ov.map_or(0.0, |o| o.pedal_brake)) } else { 0.0 };
    let drive_total = m * accel_g * G + if !powered.is_empty() { max(0.0, ov.map_or(0.0, |o| o.drive)) } else { 0.0 };
    let a_z = if unmet.accel || unmet.brake { (accel_g - braking_g - rolling) * G - drag / m } else { kinematic_z };
    let mut drive_shares = [0.0; 4];
    {
        let live = |front: bool| powered.iter().copied().filter(|&k| is_front(k) == front && !ov.is_some_and(|o| o.cut[k])).collect::<Vec<_>>();
        let (fp, rp) = (live(true), live(false));
        let (blo, bhi) = drive_band(input.center_diff, input.drive_split.unwrap_or(0.5));
        let static_front = if input.wheelbase > 0.0 { min(1.0, max(0.0, (input.wheelbase + input.cg.z) / input.wheelbase)) } else { 0.5 };
        let split = if !fp.is_empty() && !rp.is_empty() { if bhi - blo > 1e-9 { min(bhi, max(blo, static_front)) } else { blo } } else if !fp.is_empty() { 1.0 } else { 0.0 };
        for &k in &fp { drive_shares[k] = split / fp.len() as f64; }
        for &k in &rp { drive_shares[k] = (1.0 - split) / rp.len() as f64; }
    }
    let l = input.wheelbase;
    let lat_total = lat_total_car - hitch.map_or(0.0, |h| h.force.x);
    let mut front_lat_share = if l > 0.0 { min(1.0, max(0.0, (l + input.cg.z) / l)) } else { 0.5 };
    if let Some(h) = &hitch { if l > 0.0 && lat_total.abs() > 1e-9 {
        let rear = (h.force.x * h.point.z - lat_total_car * input.cg.z) / l;
        front_lat_share = min(1.0, max(0.0, 1.0 - rear / lat_total));
    } }
    let mut brake_pedal = None;
    if let Some(lim) = &input.brake_limit { if brake_total > 0.0 {
        let bias = min(1.0, max(0.0, bias_at(input.brake_bias.unwrap_or(0.6), input.brake_bias_curve.as_ref(), brake_total)));
        let needed = pedal_force_needed(Ends { front: brake_total * bias, rear: brake_total * (1.0 - bias) }, Ends { front: lim.front, rear: lim.rear }, lim.max_pedal);
        brake_pedal = Some(BrakePedal { needed, max: lim.max_pedal });
        if needed > lim.max_pedal * (1.0 + 1e-6) {
            unmet.brake_capacity = true;
            notes.push(format!("The brakes can't make this braking: it needs {} N of pedal force (most {} N).", if needed.is_finite() { fixed(needed, 0) } else { "∞".into() }, fixed(lim.max_pedal, 0)));
        }
    } }
    ForceSetup { gs, w, lat_total, brake_total, drive_total, a_z, drive_shares, front_lat_share, notes, unmet, brake_pedal, hitch }
}
/// The forces at each tire, for the loads and the grip they have now.
pub fn tire_forces_for(input: &VehicleInput, fs: &ForceSetup, loads: &[f64; 4], caps: Option<&[TireCaps; 4]>) -> [CornerLoads; 4] {
    let b_shares = brake_shares(input, loads);
    let mut d_shares = fs.drive_shares;
    let mut own: [Option<f64>; 4] = [None; 4];
    for (l, r) in [(FL, FR), (RL, RR)] {
        let c = &input.corners;
        if c[l].drive != DriveMount::Chassis || c[r].drive != DriveMount::Chassis { continue; }
        let diff = input.diff_at(is_front(l));
        let axle_share = d_shares[l] + d_shares[r];
        let u = input.speed.unwrap_or(0.0);
        let yaw = input.yaw_rate.unwrap_or(if u > 0.5 { (input.lateral_g * G) / u } else { 0.0 });
        if diff == DiffType::Locked && u > 0.5 && yaw.abs() > 1e-4 {
            let ht = |k: usize| c[k].table.at(0.0).cp.x.abs() / 1000.0;
            let f = locked_axle_forces(fs.drive_total * axle_share, u, yaw, [ht(l), ht(r)], [loads[l], loads[r]], caps.map(|c| [c[l].x, c[r].x]));
            own[l] = Some(f[0]); own[r] = Some(f[1]);
            continue;
        }
        if let (DiffType::Open, true, Some(caps)) = (diff, input.brake_tc, caps) {
            let d = fs.drive_total * axle_share; let half = d / 2.0;
            let (cl, cr) = (max(0.0, caps[l].x), max(0.0, caps[r].x));
            if half > min(cl, cr) {
                if cl <= cr { own[l] = Some(cl); own[r] = Some(min(d - cl, cr)); } else { own[r] = Some(cr); own[l] = Some(min(d - cr, cl)); }
                continue;
            }
        }
        let (a, b) = diff_split(diff, loads[l], loads[r], input.lsd_bias.unwrap_or(2.5));
        d_shares[l] = axle_share * a; d_shares[r] = axle_share * b;
    }
    let brake_f = |k: usize| -fs.brake_total * b_shares[k] - max(0.0, input.overlap.as_ref().map_or(0.0, |o| o.brake[k]));
    let drive_f = |k: usize| own[k].unwrap_or(fs.drive_total * d_shares[k]);
    let couples = axle_couples(input, drive_f);
    let mut lat = [0.0; 4];
    for (l, r, share) in [(FL, FR, fs.front_lat_share), (RL, RR, 1.0 - fs.front_lat_share)] {
        let f = fs.lat_total * share;
        if let Some(caps) = caps {
            let sh = share_lateral(f, [brake_f(l) + drive_f(l), brake_f(r) + drive_f(r)], [caps[l].y, caps[r].y], [caps[l].x, caps[r].x]).0;
            lat[l] = sh[0]; lat[r] = sh[1];
        } else {
            let t = max(0.0, loads[l]) + max(0.0, loads[r]);
            lat[l] = if t > 0.0 { (f * max(0.0, loads[l])) / t } else { f / 2.0 };
            lat[r] = f - lat[l];
        }
    }
    std::array::from_fn(|k| CornerLoads { lateral: lat[k], brake: brake_f(k), drive: drive_f(k), a_z: fs.a_z, couple: couples[k] })
}
/// An axle's wheel radius and track (m).
fn axle_sizes(input: &VehicleInput, l: usize, r: usize) -> (f64, f64) {
    let (a, b) = (input.corners[l].table.at(0.0).wc, input.corners[r].table.at(0.0).wc);
    (max(0.05, ((a.y + b.y) / 2.0 - input.ground_y) / 1000.0), (a.x.abs() + b.x.abs()) / 1000.0)
}
pub fn axle_reactions(input: &VehicleInput, drive_f: impl Fn(usize) -> f64) -> EndsOpt<AxleReaction> {
    let mut out = EndsOpt::default();
    let Some(tr) = &input.torque_reaction else { return out };
    for (front, l, r) in [(true, FL, FR), (false, RL, RR)] {
        let Some(shaft) = tr.at(front) else { continue };
        let t = (drive_f(l) + drive_f(r)) * axle_sizes(input, l, r).0;
        *(if front { &mut out.front } else { &mut out.rear }) = Some(AxleReaction { torque: shaft_torque(shaft, t), moment: shaft_moment(shaft, t), on: shaft.on });
    }
    out
}
fn axle_couples(input: &VehicleInput, drive_f: impl Fn(usize) -> f64) -> [f64; 4] {
    let mut out = [0.0; 4];
    if input.torque_reaction.is_none() { return out; }
    let rx = axle_reactions(input, drive_f);
    for (front, l, r) in [(true, FL, FR), (false, RL, RR)] {
        let Some(x) = rx.at(front) else { continue };
        if x.on != ShaftOn::Axle || !input.corners[l].on_axle() || !input.corners[r].on_axle() { continue; }
        let f = couple_force(x.moment, axle_sizes(input, l, r).1);
        out[l] = f; out[r] = -f;
    }
    out
}
pub struct AeroAtPose { pub drag: f64, pub lift_f: f64, pub lift_r: f64, pub outside: Vec<String>, pub loads: Option<Vec<AeroLoad>> }
fn ride_heights(ground_y: f64, wheelbase: f64, pose: &ChassisPose) -> (f64, f64) {
    let p = pose_fns(pose);
    (p.point(vec3(0.0, 0.0, 0.0)).y - ground_y, p.point(vec3(0.0, 0.0, -wheelbase)).y - ground_y)
}
pub fn aero_at(input: &VehicleInput, pose: &ChassisPose) -> Option<AeroAtPose> {
    let a = input.aero.as_ref()?;
    let rh = ride_heights(input.ground_y, input.wheelbase, pose); let rh0 = input.rh0();
    if a.model.six.is_some() {
        let loads = aero_loads(a, &AeroState { rh, rh0, yaw: 0.0, roll: pose.roll, wheelbase: input.wheelbase, drag_z: None });
        let s = loads_summary(&loads, input.wheelbase);
        let mut outside: Vec<String> = vec![];
        for l in &loads { for o in &l.outside { if !outside.contains(o) { outside.push(o.clone()); } } }
        return Some(AeroAtPose { drag: s.drag, lift_f: s.lift_f, lift_r: s.lift_r, outside, loads: Some(loads) });
    }
    let f = aero_forces(a, rh, rh0, pose.roll, 0.0, 2600.0);
    Some(AeroAtPose { drag: f.drag, lift_f: f.lift_f, lift_r: f.lift_r, outside: vec![], loads: None })
}
/// The air's loads one by one, for drawing.
pub fn aero_loads_at(a: &AeroInput, ground_y: f64, wheelbase: f64, cg: Vec3, pose: &ChassisPose, yaw: f64) -> Vec<AeroLoad> {
    let rh = ride_heights(ground_y, wheelbase, pose); let rh0 = (-ground_y, -ground_y);
    if a.model.six.is_some() { return aero_loads(a, &AeroState { rh, rh0, yaw, roll: pose.roll, wheelbase, drag_z: None }); }
    let f = aero_forces(a, rh, rh0, pose.roll, yaw, wheelbase);
    let mut out = vec![];
    let mut one = |on: f64, name: &str, force, at| if on != 0.0 { out.push(AeroLoad { name: name.into(), force, moment: [0.0; 3], at, outside: vec![] }); };
    one(f.drag, "Drag", [0.0, 0.0, -f.drag], [0.0, ground_y + a.model.drag_height, cg.z]);
    one(f.lift_f, "Lift, front", [0.0, f.lift_f, 0.0], [0.0, 0.0, 0.0]);
    one(f.lift_r, "Lift, rear", [0.0, f.lift_r, 0.0], [0.0, 0.0, -wheelbase]);
    one(f.side, "Side force", [f.side, 0.0, 0.0], [0.0, cg.y, -a.model.side_cp.unwrap_or(0.6 * wheelbase)]);
    out
}
fn body_residual(input: &VehicleInput, sp: &Sprung, fs: &ForceSetup, pose: &ChassisPose, corners: &[CornerResult; 4]) -> [f64; 3] {
    let p = pose_fns(pose);
    let (mut fy, mut m_roll, mut m_pitch) = (0.0, 0.0, 0.0);
    let mut add2 = |m: (f64, f64)| { m_roll += m.0; m_pitch += m.1; };
    if let Some(aero) = aero_at(input, pose) {
        if let Some(loads) = &aero.loads {
            for l in loads {
                let f = vec3(l.force[0], l.force[1], l.force[2]);
                fy += f.y;
                add2(moment_of(p.point(vec3(l.at[0], l.at[1], l.at[2])), f));
                add2((l.moment[2] * 1000.0, l.moment[0] * 1000.0));
            }
        } else {
            let (f, r) = (p.point(vec3(0.0, 0.0, 0.0)), p.point(vec3(0.0, 0.0, -input.wheelbase)));
            fy += aero.lift_f + aero.lift_r;
            add2(moment_of(f, vec3(0.0, aero.lift_f, 0.0)));
            add2(moment_of(r, vec3(0.0, aero.lift_r, 0.0)));
            add2(moment_of(vec3(0.0, input.ground_y + input.aero.as_ref().unwrap().model.drag_height, p.point(sp.cg).z), vec3(0.0, 0.0, -aero.drag)));
        }
    }
    if let Some(h) = &fs.hitch { fy += h.force.y; add2(moment_of(p.point(h.point), h.force)); }
    for (k, c) in input.corners.iter().enumerate() {
        let r = &corners[k]; let um = c.unsprung_mass;
        fy += r.tire_load;
        add2(moment_of(r.contact, vec3(r.lateral_force, r.tire_load, r.longitudinal_force)));
        add2(moment_of(r.wheel_center, vec3(-um * input.lateral_g * G, -um * G * fs.gs, -um * fs.a_z)));
    }
    let mut sprung_at = |m: f64, at: Vec3| add2(moment_of(at, vec3(-m * input.lateral_g * G, -m * G * fs.gs, -m * fs.a_z)));
    match input.frame_twist {
        Some(t) if pose.twist.unwrap_or(0.0) != 0.0 => {
            let h = frame_halves(sp, input.wheelbase);
            sprung_at(sp.mass * (1.0 - h.rear), p.point(h.cg_f));
            sprung_at(sp.mass * h.rear, corner_pose_fns(pose, true, t.axis_y).point(h.cg_r));
        }
        _ => sprung_at(sp.mass, p.point(sp.cg)),
    }
    [fy - fs.w, m_roll / 1000.0, m_pitch / 1000.0]
}
fn twist_residual(input: &VehicleInput, ft: &FrameTwist, sp: &Sprung, fs: &ForceSetup, pose: &ChassisPose, corners: &[CornerResult; 4]) -> f64 {
    let (p, pr) = (pose_fns(pose), corner_pose_fns(pose, true, ft.axis_y));
    let (a, u) = (p.point(vec3(0.0, ft.axis_y, 0.0)), p.rot(vec3(0.0, 0.0, 1.0)));
    let mut m = 0.0;
    let mut about = |r: Vec3, f: Vec3| m += dot(cross(sub(r, a), f), u);
    for k in [RL, RR] {
        let r = &corners[k]; let um = input.corners[k].unsprung_mass;
        about(r.contact, vec3(r.lateral_force, r.tire_load, r.longitudinal_force));
        about(r.wheel_center, vec3(-um * input.lateral_g * G, -um * G * fs.gs, -um * fs.a_z));
    }
    let h = frame_halves(sp, input.wheelbase); let mr = sp.mass * h.rear;
    about(pr.point(h.cg_r), vec3(-mr * input.lateral_g * G, -mr * G * fs.gs, -mr * fs.a_z));
    if let Some(h) = &fs.hitch { about(pr.point(h.point), h.force); }
    let rx = axle_reactions(input, |k| corners[k].drive_force);
    let mut shafts = 0.0;
    for front in [true, false] {
        if let (Some(x), Some(sh)) = (rx.at(front), input.torque_reaction.as_ref().and_then(|t| t.at(front).as_ref())) { shafts += x.moment * ((if front { 0.0 } else { 1.0 }) - if sh.from == ShaftFrom::Rear { 1.0 } else { 0.0 }); }
    }
    m / 1000.0 + shafts - ft.stiffness * pose.twist.unwrap_or(0.0)
}
fn loads_of(c: &[CornerResult; 4]) -> [f64; 4] { std::array::from_fn(|k| c[k].tire_load) }
/// The car in a given pose with given travels (nothing solved but the tires' shares).
pub fn vehicle_at(input: &VehicleInput, pose: ChassisPose, travel: [f64; 4], status: Option<[CornerStatus; 4]>) -> VehicleResult {
    let sp = sprung_properties(input);
    let fs = force_setup(input);
    let mut loads = [fs.w / 4.0; 4];
    let mut caps: Option<[TireCaps; 4]> = None;
    let mut corners = None;
    for _ in 0..3 {
        let f = tire_forces_for(input, &fs, &loads, caps.as_ref());
        let c: [CornerResult; 4] = std::array::from_fn(|k| {
            let c = &input.corners[k]; let o = PARTNER[k];
            let sh = Sharing { partner: Some(&input.corners[o]), axle: input.shared_at(k), links: &input.links, held: travel };
            corner_result(k, c, &f[k], travel[k], status.map_or(CornerStatus::Ok, |s| s[k]), &corner_work(k, input, &pose, &f[k], &sh, travel[k], travel[o]))
        });
        loads = loads_of(&c);
        if input.tire_grip.is_some() { caps = Some(capacities(input, &c, sign(fs.lat_total))); }
        corners = Some(c);
    }
    let corners = corners.unwrap();
    let residual = body_residual(input, &sp, &fs, &pose, &corners);
    let mut out = VehicleResult { pose, corners: Cor::from_fn(|k| corners[k]), converged: true, iterations: 0, residual, sprung_mass: sp.mass, sprung_cg: sp.cg, notes: fs.notes.clone(), grip: None, unmet: fs.unmet, aero: None, brake_pedal: fs.brake_pedal, hitch: fs.hitch, torque_reaction: None };
    if let Some(caps) = &caps { out.grip = Some(grip_summary(input, &out.corners, caps, fs.front_lat_share, fs.lat_total)); }
    out
}
#[derive(Clone, Copy, Debug, Default)]
pub struct VehicleSolveOptions { pub guess: Option<ChassisPose>, pub corner_guess: [Option<f64>; 4], pub max_iterations: Option<usize>, pub heave_only: bool }
/// The pose where the car's forces balance.
pub fn solve_vehicle(input: &VehicleInput, options: &VehicleSolveOptions) -> VehicleResult {
    let r = solve_once(input, options);
    let settled = |x: &VehicleResult| x.converged && !lifted_unexpectedly(input, x);
    if settled(&r) { return r; }
    let rest = rest_pose(input, options);
    if rest.is_some() {
        let from = solve_once(input, &VehicleSolveOptions { guess: rest, ..*options });
        if settled(&from) { return from; }
    }
    let acc = input.lateral_g.abs() + input.braking_g.abs() + input.accel_g.abs();
    if !(acc < 1e-9) { if let Some(v) = ramp_accelerations(input, options, &r, rest) { return v; } }
    if let Some(v) = ramp_ground(input, options, rest) { return v; }
    r
}
fn uneven(input: &VehicleInput) -> bool { input.ground_offset.iter().any(|g| g.abs() > 1e-9) }
fn rest_pose(input: &VehicleInput, options: &VehicleSolveOptions) -> Option<ChassisPose> {
    let acc = input.lateral_g.abs() + input.braking_g.abs() + input.accel_g.abs();
    let rest = VehicleSolveOptions { guess: None, corner_guess: [None; 4], ..*options };
    let rest_in = VehicleInput { lateral_g: 0.0, braking_g: 0.0, accel_g: 0.0, ground_offset: [0.0; 4], ..input.clone() };
    let settled = |x: &VehicleResult| x.converged && !lifted_unexpectedly(&rest_in, x);
    if acc >= 1e-9 || uneven(input) || options.guess.is_some() {
        let at = solve_once(&rest_in, &rest);
        if settled(&at) { return Some(at.pose); }
    }
    let level = solve_once(&rest_in, &VehicleSolveOptions { guess: Some(ChassisPose::default()), heave_only: true, ..rest });
    if !level.converged { return None; }
    let from = solve_once(&rest_in, &VehicleSolveOptions { guess: Some(ChassisPose { heave: level.pose.heave, ..Default::default() }), ..rest });
    if settled(&from) { Some(from.pose) } else { None }
}
fn ramp_ground(input: &VehicleInput, options: &VehicleSolveOptions, start: Option<ChassisPose>) -> Option<VehicleResult> {
    if !uneven(input) { return None; }
    let (mut pose, mut guess, mut last) = (start, options.corner_guess, None);
    for k in 1..=8 {
        let f = k as f64 / 8.0;
        let step = VehicleInput { ground_offset: input.ground_offset.map(|g| g * f), lateral_g: input.lateral_g * f, braking_g: input.braking_g * f, accel_g: input.accel_g * f, ..input.clone() };
        let r = solve_once(&step, &VehicleSolveOptions { guess: Some(pose.unwrap_or_default()), corner_guess: guess, ..*options });
        if !r.converged { return None; }
        pose = Some(r.pose);
        guess = std::array::from_fn(|k| Some(r.corners[k].travel));
        last = Some(r);
    }
    last.filter(|l| l.converged && !lifted_unexpectedly(input, l))
}
fn ramp_accelerations(input: &VehicleInput, options: &VehicleSolveOptions, r: &VehicleResult, start: Option<ChassisPose>) -> Option<VehicleResult> {
    let (mut pose, mut guess, mut last) = (start, options.corner_guess, None);
    for k in 1..=6 {
        let f = k as f64 / 6.0;
        let step = VehicleInput { lateral_g: input.lateral_g * f, braking_g: input.braking_g * f, accel_g: input.accel_g * f, ..input.clone() };
        let x = solve_once(&step, &VehicleSolveOptions { guess: Some(pose.unwrap_or_default()), corner_guess: guess, ..*options });
        let ok = x.converged;
        pose = Some(x.pose);
        guess = std::array::from_fn(|k| Some(x.corners[k].travel));
        last = Some(x);
        if !ok { break; }
    }
    last.filter(|l| l.converged && (!r.converged || !lifted_unexpectedly(input, l)))
}
/// Whether an axle or a side is off the ground that shouldn't be (the solver found a wrong balance).
pub fn lifted_unexpectedly(input: &VehicleInput, r: &VehicleResult) -> bool {
    let w = input.total_mass * G * input.gravity_scale;
    let h = input.cg.y - input.ground_y; let l = input.wheelbase;
    let lon = input.braking_g - input.accel_g;
    let front = w * (l + input.cg.z) / l + lon * input.total_mass * G * h / l;
    let rear = w - front;
    let off = |a: usize, b: usize| r.corners[a].tire_load <= 1e-6 && r.corners[b].tire_load <= 1e-6;
    let xs: Vec<f64> = (0..4).map(|k| r.corners[k].contact.x.abs()).filter(|&x| x > 0.0).collect();
    let track = if xs.is_empty() { 0.0 } else { (2.0 * xs.iter().fold(0.0, |a, b| a + b)) / xs.len() as f64 };
    let side = if track > 0.0 { w / 2.0 - input.lateral_g.abs() * input.total_mass * G * h / track } else { 0.0 };
    let spare = 0.02 * w;
    (off(FL, FR) && front > spare) || (off(RL, RR) && rear > spare) || ((off(FL, RL) || off(FR, RR)) && side > spare)
}
struct Eval { corners: [CornerResult; 4], res: Vec<f64> }
fn evaluate(input: &VehicleInput, sp: &Sprung, fs: &ForceSetup, pose: &ChassisPose, loads: &[f64; 4], caps: Option<&[TireCaps; 4]>, guess: &[Option<f64>; 4]) -> Eval {
    let f = tire_forces_for(input, fs, loads, caps);
    let links = &input.links[..]; let linked = !links.is_empty();
    let mut held: [f64; 4] = guess.map(|g| g.unwrap_or(0.0));
    let mut corners: [Option<CornerResult>; 4] = [None; 4];
    let none = AxleShared::default();
    for _ in 0..if linked { 40 } else { 1 } {
        let before = held;
        for (l, r) in [(FL, FR), (RL, RR)] {
            let (cl, cr) = (&input.corners[l], &input.corners[r]);
            let axle = input.shared_at(l);
            let g = |k: usize| if linked { Some(held[k]) } else { guess[k] };
            if (axle.coupled() || cl.on_axle() || cr.on_axle()) && !cl.rigid && !cr.rigid {
                let (a, b) = settle_axle(l, r, input, pose, &f, axle, (g(l), g(r)), links, held);
                corners[l] = Some(a); corners[r] = Some(b);
            } else {
                for k in [l, r] {
                    let c = &input.corners[k];
                    let sh = Sharing { partner: None, axle: &none, links, held };
                    let work = |q: f64| corner_work(k, input, pose, &f[k], &sh, q, 0.0);
                    let (q, status) = if c.rigid { (0.0, CornerStatus::Ok) } else { settle1(|q| work(q).work, c.table.lo(), c.table.hi(), g(k)) };
                    corners[k] = Some(corner_result(k, c, &f[k], q, status, &work(q)));
                }
            }
            held[l] = corners[l].unwrap().travel; held[r] = corners[r].unwrap().travel;
        }
        if linked && (0..4).all(|k| (held[k] - before[k]).abs() < 1e-5) { break; }
    }
    let corners = corners.map(|c| c.unwrap());
    let mut res = body_residual(input, sp, fs, pose, &corners).to_vec();
    if let Some(t) = &input.frame_twist { res.push(twist_residual(input, t, sp, fs, pose, &corners)); }
    Eval { corners, res }
}
fn solve_once(input: &VehicleInput, options: &VehicleSolveOptions) -> VehicleResult {
    let sp = sprung_properties(input);
    let fs = force_setup(input);
    let w = fs.w;
    let mut caps: Option<[TireCaps; 4]> = None;
    let lat_sign = sign(fs.lat_total);
    let mut loads = [w / 4.0; 4];
    let mut guess = options.corner_guess;
    let mut pose = options.guess.unwrap_or_default();
    if input.frame_twist.is_some() && pose.twist.is_none() { pose.twist = Some(0.0); }
    if input.frame_twist.is_none() { pose.twist = None; }
    let ev = |pose: &ChassisPose, loads: &[f64; 4], caps: &Option<[TireCaps; 4]>, guess: &[Option<f64>; 4]| evaluate(input, &sp, &fs, pose, loads, caps.as_ref(), guess);
    let mut cur = ev(&pose, &loads, &caps, &guess);
    let norm = |r: &[f64]| hypot(&r.iter().map(|v| v / max(w, 1.0)).collect::<Vec<_>>());
    let result = |pose: ChassisPose, cur: &Eval, converged: bool, iterations: usize| VehicleResult {
        pose, corners: Cor::from_fn(|k| cur.corners[k]), converged, iterations, residual: [cur.res[0], cur.res[1], cur.res[2]], sprung_mass: sp.mass, sprung_cg: sp.cg, notes: fs.notes.clone(),
        grip: None, unmet: fs.unmet, aero: None, brake_pedal: None, hitch: None, torque_reaction: None,
    };
    if options.heave_only {
        let mut at = |h: f64| { pose.heave = h; cur = ev(&pose, &loads, &caps, &guess); cur.res[0] };
        let mut found = None;
        let mut h = -300.0;
        while h < 400.0 { if at(h) > 0.0 && at(h + 25.0) <= 0.0 { found = Some((h, h + 25.0)); break; } h += 25.0; }
        let Some((mut a, mut b)) = found else { return result(pose, &cur, false, 0) };
        let mut k = 0;
        while k < 40 && b - a > 1e-6 { let m = (a + b) / 2.0; if at(m) > 0.0 { a = m; } else { b = m; } k += 1; }
        at((a + b) / 2.0);
        return result(pose, &cur, true, 40);
    }
    let tol = 1e-7;
    let mut it = 0;
    let max_it = options.max_iterations.unwrap_or(40);
    while it < max_it {
        let next = loads_of(&cur.corners);
        let mut moved = (0..4).any(|k| (next[k] - loads[k]).abs() > 1e-4 * w);
        loads = next;
        if input.tire_grip.is_some() {
            let next = capacities(input, &cur.corners, lat_sign);
            if caps.as_ref().map_or(true, |c| (0..4).any(|k| (next[k].y - c[k].y).abs() > 1e-4 * w || (next[k].x - c[k].x).abs() > 1e-4 * w)) { moved = true; }
            caps = Some(next);
        }
        if moved { cur = ev(&pose, &loads, &caps, &guess); }
        guess = std::array::from_fn(|k| Some(cur.corners[k].travel));
        if norm(&cur.res) < tol && !moved { break; }
        let n = if input.frame_twist.is_some() { 4 } else { 3 };
        let h = [0.01, 1e-5, 1e-5, 1e-5];
        let by = |p: &ChassisPose, s: &[f64]| ChassisPose { heave: p.heave + s[0], roll: p.roll + s[1], pitch: p.pitch + s[2], twist: if n > 3 { Some(p.twist.unwrap_or(0.0) + s[3]) } else { p.twist } };
        let mut jac = vec![vec![0.0; n]; n];
        for j in 0..n {
            let mut d = [0.0; 4]; d[j] = h[j];
            let r2 = ev(&by(&pose, &d), &loads, &caps, &guess).res;
            for i in 0..n { jac[i][j] = (r2[i] - cur.res[i]) / h[j]; }
        }
        let Some(step) = solve_linear(&jac, &cur.res.iter().map(|v| -v).collect::<Vec<_>>()) else { break };
        let lim = [20.0, 0.05, 0.05, 0.05];
        let fit = step.iter().enumerate().fold(1.0, |a, (i, v)| min(a, if v.abs() > lim[i] { lim[i] / v.abs() } else { 1.0 }));
        let mut s: Vec<f64> = step.iter().map(|v| v * fit).collect();
        for k in 0..8 {
            let trial = by(&pose, &s);
            let rt = ev(&trial, &loads, &caps, &guess);
            if norm(&rt.res) < norm(&cur.res) || k == 7 { pose = trial; cur = rt; break; }
            for v in s.iter_mut() { *v /= 2.0; }
        }
        it += 1;
    }
    let mut out = result(pose, &cur, norm(&cur.res) < 1e-5, it);
    out.brake_pedal = fs.brake_pedal; out.hitch = fs.hitch;
    if input.tire_grip.is_some() { out.grip = Some(grip_summary(input, &out.corners, &capacities(input, &cur.corners, lat_sign), fs.front_lat_share, fs.lat_total)); }
    if let Some(a) = aero_at(input, &pose) { out.aero = Some(AeroResult { drag: a.drag, lift_f: a.lift_f, lift_r: a.lift_r, outside: a.outside }); }
    if input.torque_reaction.is_some() {
        let rx = axle_reactions(input, |k| cur.corners[k].drive_force);
        if rx.front.is_some() || rx.rear.is_some() { out.torque_reaction = Some(rx); }
    }
    out
}
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct TireCaps { pub y: f64, pub x: f64, pub slide_y: f64, pub slide_x: f64, pub fz: f64, pub gamma: f64, pub pressure: Option<f64> }
/// The most each tire can give in this state (`lat_sign`: which way the car turns).
pub fn capacities(input: &VehicleInput, corners: &[CornerResult; 4], lat_sign: f64) -> [TireCaps; 4] {
    std::array::from_fn(|k| {
        let (c, r) = (&input.corners[k], &corners[k]);
        let m = c.tire.grip.as_ref().or(input.tire_grip.as_ref()).unwrap();
        let fz = max(r.tire_load, 0.0);
        let pressure = c.tire.model.pressure();
        let toward = r.inclination * (if is_left(k) { 1.0 } else { -1.0 }) * lat_sign;
        if lat_sign != 0.0 {
            let pk = peaks(m, &MFInputs { fz, gamma: toward, pressure });
            TireCaps { y: pk.y, x: pk.x, slide_y: pk.slide_y, slide_x: pk.slide_x, fz, gamma: toward, pressure }
        } else {
            let (a, b) = (peaks(m, &MFInputs { fz, gamma: r.inclination, pressure }), peaks(m, &MFInputs { fz, gamma: -r.inclination, pressure }));
            TireCaps { y: (a.y + b.y) / 2.0, x: a.x, slide_y: (a.slide_y + b.slide_y) / 2.0, slide_x: a.slide_x, fz, gamma: 0.0, pressure }
        }
    })
}
pub const U_MAX: f64 = 10.0;
fn names(ks: &[usize]) -> String { ks.iter().map(|&k| NAMES[k]).collect::<Vec<_>>().join(", ") }
pub fn grip_summary(input: &VehicleInput, rc: &Cor<CornerResult>, cap: &[TireCaps; 4], front_share: f64, lat_total: f64) -> GripSummary {
    let lat_sign = sign(lat_total);
    let corners = Cor::from_fn(|id| {
        let m = input.corners[id].tire.grip.as_ref().or(input.tire_grip.as_ref()).unwrap();
        let (c, k) = (&rc[id], &cap[id]);
        let (cy, cx) = (max(k.y, 1e-9), max(k.x, 1e-9));
        let (fx, fy) = (c.longitudinal_force, c.lateral_force);
        let need = hypot2(fx, fy);
        let u_full = hypot2(fx / cx, fy / cy); let u = min(U_MAX, u_full);
        let c_dir = if need > 1e-9 && u_full > 0.0 { need / u_full } else { cy };
        let slide = if need > 1e-9 { (fx.abs() * k.slide_x + fy.abs() * k.slide_y) / (fx.abs() + fy.abs()) } else { k.slide_y };
        let state = if c.brake_force < 0.0 && fx.abs() > cx { if input.corners[id].abs { SlipState::AbsLimit } else { SlipState::Locked } }
            else if c.drive_force > 0.0 && fx.abs() > cx { SlipState::Wheelspin } else if u > 1.0 { SlipState::Sliding } else { SlipState::Grip };
        let deliverable = match state { SlipState::Grip => need, SlipState::AbsLimit => c_dir, _ => slide * c_dir };
        let inp = MFInputs { fz: k.fz, gamma: k.gamma, pressure: k.pressure };
        let (ex, ey) = (min(0.9999, sq(fx / cx)), min(0.9999, sq(fy / cy)));
        let dir_y = or(or(lat_sign, sign(fy)), 1.0);
        let alpha = if fy.abs() < 1e-6 { 0.0 } else { dir_y * slip_angle(m, (dir_y * fy) / sqrt(1.0 - ex), &inp) };
        let kappa = if fx.abs() < 1e-6 { 0.0 } else { slip_ratio(m, fx / sqrt(1.0 - ey), &inp) };
        CornerGrip { capacity: c_dir, cap_y: k.y, cap_x: k.x, utilization: u, state, deliverable, shortfall: max(0.0, need - deliverable), slip_angle: (alpha * 180.0) / PI, slip_ratio: kappa, camber_to_turn: (k.gamma * 180.0) / PI }
    });
    let axle_u = |l: usize, r: usize, share: f64| if lat_total.abs() > 1e-6 { share_lateral(lat_total * share, [rc[l].longitudinal_force, rc[r].longitudinal_force], [cap[l].y, cap[r].y], [cap[l].x, cap[r].x]).1 } else { 0.0 };
    let axles = Ends { front: axle_u(FL, FR, front_share), rear: axle_u(RL, RR, 1.0 - front_share) };
    let mut limits: Vec<GripLimit> = vec![];
    let over = |s: SlipState| (0..4).filter(|&k| corners[k].state == s).collect::<Vec<usize>>();
    let ids = |ks: &[usize]| ks.iter().map(|&k| CornerId::of(k)).collect::<Vec<_>>();
    let mut add = |kind, ks: &[usize], text: String| limits.push(GripLimit { kind, corners: ids(ks), text });
    let locked = over(SlipState::Locked);
    if !locked.is_empty() { add(LimitKind::LockUp, &locked, format!("{} lock up (no ABS): sliding, no steering grip", names(&locked))); }
    let abs = over(SlipState::AbsLimit);
    if !abs.is_empty() { add(LimitKind::Braking, &abs, format!("{} at the ABS limit: can't brake this hard", names(&abs))); }
    let spin = over(SlipState::Wheelspin);
    if !spin.is_empty() { add(LimitKind::Traction, &spin, format!("{} wheelspin: not enough traction", names(&spin))); }
    if axles.front > 1.0 && axles.front >= axles.rear { add(LimitKind::Understeer, &[FL, FR], format!("Front axle out of grip ({}%): understeer, the car runs wide", fixed(axles.front * 100.0, 0))); }
    if axles.rear > 1.0 && axles.rear > axles.front { add(LimitKind::Oversteer, &[RL, RR], format!("Rear axle out of grip ({}%): oversteer, the rear slides", fixed(axles.rear * 100.0, 0))); }
    let sliding: Vec<usize> = over(SlipState::Sliding).into_iter().filter(|&k| !limits.iter().any(|l| l.corners.contains(&CornerId::of(k)))).collect();
    if !sliding.is_empty() { limits.push(GripLimit { kind: if is_front(sliding[0]) { LimitKind::Understeer } else { LimitKind::Oversteer }, corners: ids(&sliding), text: format!("{} sliding", names(&sliding)) }); }
    let max_utilization = (0..4).fold(-INF, |a, k| max(a, corners[k].utilization));
    GripSummary { corners, axles, passed: limits.is_empty() && max_utilization <= 1.0, limits, max_utilization }
}
pub fn static_corner_loads(total_mass: f64, cg: Vec3, wheelbase: f64, contact_x: [f64; 4]) -> [f64; 4] {
    let w = total_mass * G;
    let front = w * ((cg.z + wheelbase) / wheelbase);
    let rear = w - front;
    let split = |load: f64, xl: f64, xr: f64| { let left = load * ((cg.x - xr) / (xl - xr)); (left, load - left) };
    let (f, r) = (split(front, contact_x[FL], -contact_x[FR]), split(rear, contact_x[RL], -contact_x[RR]));
    [f.0, f.1, r.0, r.1]
}
/// One side of an axle for its roll center: the contact point, and the instant center or a direction to it.
#[derive(Clone, Copy, Debug)]
pub struct RollSide { pub contact: Vec3, pub ic: Option<Vec3>, pub dir: Option<Vec3> }
pub fn axle_roll_center(left: &RollSide, right: &RollSide) -> Option<(f64, f64)> {
    let line = |c: &RollSide| c.ic.map(|ic| sub(ic, c.contact)).or(c.dir);
    let (a, b) = (line(left)?, line(right)?);
    let den = a.x * b.y - a.y * b.x;
    if den.abs() < 1e-12 { return None; }
    let (p, q) = (left.contact, right.contact);
    let t = ((q.x - p.x) * b.y - (q.y - p.y) * b.x) / den;
    Some((p.x + a.x * t, p.y + a.y * t))
}
pub struct GroundCorner { pub contact_y: f64, pub profile: TireProfile, pub model: TireForceModel, pub static_load: f64, pub tilt: f64 }
/// The ground's height under the car at its design height, from the tires' squash.
pub fn design_ground_y(corners: &[GroundCorner]) -> f64 {
    let mut sum = 0.0;
    for c in corners { let h = solve_loaded_height(&c.model, &c.profile, c.tilt, max(c.static_load, 1.0)).center_height; sum += c.contact_y + (c.profile.radius - h); }
    sum / corners.len() as f64
}
/// Past the slip of the most grip, a tire counts as sliding.
pub fn handling_grip(g: &mut GripSummary, fx: [f64; 4], fy: [f64; 4], caps: &[TireCaps; 4], used: [f64; 4]) {
    for k in 0..4 { if used[k] > 1.0 {
        let c = &mut g.corners[k];
        c.utilization = min(U_MAX, max(c.utilization, used[k]));
        if c.state == SlipState::Grip { c.state = SlipState::Sliding; }
    } }
    let axle = |l: usize, r: usize| {
        let u = share_lateral(fy[l] + fy[r], [fx[l], fx[r]], [caps[l].y, caps[r].y], [caps[l].x, caps[r].x]).1;
        let slide = (used[l] + used[r]) / 2.0;
        if slide > 1.0 { max(u, slide) } else { u }
    };
    g.axles = Ends { front: axle(FL, FR), rear: axle(RL, RR) };
    g.max_utilization = (0..4).fold(-INF, |a, k| max(a, g.corners[k].utilization));
    g.passed = g.passed && g.max_utilization <= 1.0;
}
