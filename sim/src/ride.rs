//! What a drive is told by: its frames, findings and measures, and the texts of what happened.
use crate::assemble::Assembled;
use crate::checks::*;
use crate::drives::{steer_brakes_tied, TieIn};
use crate::injury::*;
use crate::jsm::*;
use crate::line::PlannedLine;
use crate::m3::normalize;
use crate::part_use::*;
use crate::problem::VehicleProblem;
use crate::segments::*;
use crate::solver::Str;
use crate::steer::*;
use crate::suspension::characteristics::characteristics;
use crate::suspension::effort::*;
use crate::suspension::steering::*;
use crate::suspension::wishbone::*;
use crate::tire::geometry::local_patch;
use crate::tire::model::*;
use crate::v3::*;
use crate::vehicle::vehicle::*;
use crate::wheel_spin::DrivePoint;
use crate::world::TrailerSize;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

pub const DEG: f64 = 180.0 / PI;
#[derive(Clone)]
pub struct RideOptions {
    pub dt: f64, pub hz: f64, pub max_frames: f64, pub check_every: f64, pub grip_time: f64, pub handling: bool, pub driver_speed: bool, pub driver: DriverSpec,
    pub resume: Option<Arc<crate::ride_world::RideCheckpoint>>, pub stop_after: Option<usize>, pub frame_dt: Option<f64>, pub lane_car_width: Option<f64>, pub line: Option<Arc<PlannedLine>>,
    pub catch_slides: bool, pub edge_room: bool, pub feet: bool, pub slide_ease: bool, pub line_ease: bool,
}
impl Default for RideOptions {
    fn default() -> Self { RideOptions { dt: 0.002, hz: 25.0, max_frames: 1500.0, check_every: 0.01, grip_time: 0.1, handling: false, driver_speed: false, driver: Default::default(), resume: None, stop_after: None, frame_dt: None, lane_car_width: None, line: None, catch_slides: true, edge_room: true, feet: true, slide_ease: true, line_ease: true } }
}
/// Told as the drive goes: each frame (and its number), and after each segment whether to stop there.
#[derive(Default)]
pub struct RideHooks<'a> { pub on_frame: Option<&'a mut dyn FnMut(&Arc<PlaybackFrame>, usize)>, pub stop_when: Option<&'a mut dyn FnMut(usize, &[Finding], Option<&SegmentDrive>) -> bool> }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentEnd { pub u: f64, pub v: f64, pub yaw: f64, pub e_y: f64, pub e_psi: f64, pub roll: f64, pub heave: f64, pub steer: f64, pub tread: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SegmentDrive { pub lifted: f64, pub slowed: f64, pub held: f64, pub slide: f64, pub time: f64, pub end: SegmentEnd }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TireTemp { pub tread: f64, pub air: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub pressure: Option<f64> }
pub type TireTemps = Cor<TireTemp>;
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum EndWhy { OffCourse, Spun, RolledOver, Stuck }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct RideEnd { pub segment: usize, pub t: f64, pub why: EndWhy, pub text: String }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct RollMargin { pub margin: f64, pub t: f64, pub speed: f64, pub ay: f64 }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SteerEffortRun { pub torque: f64, pub share: f64, pub limited: f64 }
#[derive(Clone, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RideMeasures {
    pub lift_time: f64, pub bump_stop_time: f64, pub load_variation: f64, pub heave_acc_rms: f64, pub duration: f64,
    #[serde(skip_serializing_if = "Option::is_none")] pub max_sway: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub max_path_error: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub max_sideslip: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub pedal_swaps: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub bump_work: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub dissipated: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub max_kickback: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub steer_effort: Option<SteerEffortRun>, #[serde(skip_serializing_if = "Option::is_none")] pub drive_use: Option<Vec<DrivePoint>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub part_use: Option<PartUse>, #[serde(skip_serializing_if = "Option::is_none")] pub roll_margin: Option<RollMargin>,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Xyz { pub x: f64, pub y: f64, pub z: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct Xy { pub x: f64, pub y: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct FrameTrailerAngles { pub articulation: f64, pub sway: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameHandling { pub path_error: f64, pub sideslip: f64, pub yaw_rate: f64, pub steer: f64, pub at_lock: bool, pub path: Xy, #[serde(skip_serializing_if = "Option::is_none")] pub trailer: Option<FrameTrailerAngles> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameRide { pub pose: ChassisPose, pub travel: Cor<f64>, pub tire_load: Cor<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub lift: Option<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct FrameTrailer { pub hitch: V3, pub o: [f64; 4], pub size: TrailerSize }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct FrameWorld { pub p: V3, pub o: [f64; 4], #[serde(skip_serializing_if = "Option::is_none")] pub trailer: Option<FrameTrailer> }
/// A moment of the drive, for the views.
#[derive(Clone, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct PlaybackFrame {
    pub t: f64, pub segment: usize, pub s: f64, pub speed: f64, pub ay: f64, pub ax: f64, pub grade: f64, pub bank: f64, pub ground_offset: CorOpt<f64>, pub pos: Xyz, pub heading: f64, pub rack: f64, pub severity: Severity,
    pub utilization: Cor<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub tire_load: Option<Cor<f64>>, pub findings: Vec<String>, #[serde(skip_serializing_if = "Option::is_none")] pub brake_temp: Option<Ends<f64>>,
    /** The input each automatic Switch is on, and with one between steerings each corner's rack (as the first rack's travel). */ #[serde(skip_serializing_if = "Vec::is_empty")] pub switches: Vec<usize>, #[serde(skip_serializing_if = "Option::is_none")] pub racks: Option<Cor<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub tire_temp: Option<TireTemps>, #[serde(skip_serializing_if = "Option::is_none")] pub wheel_rotation: Option<Cor<f64>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub ride: Option<FrameRide>, #[serde(skip_serializing_if = "Option::is_none")] pub world: Option<FrameWorld>, #[serde(skip_serializing_if = "Option::is_none")] pub handling: Option<FrameHandling>,
}
#[derive(Clone, Default, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RideRun {
    pub frames: Vec<Arc<PlaybackFrame>>, pub findings: Vec<Vec<Finding>>, pub metrics: RideMeasures, #[serde(skip_serializing_if = "Option::is_none")] pub error: Option<String>,
    #[serde(skip)] pub checkpoints: Vec<Option<Arc<crate::ride_world::RideCheckpoint>>>, #[serde(skip_serializing_if = "Option::is_none")] pub frame_dt: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub last: Option<usize>,
    pub how: Vec<Option<SegmentDrive>>, pub times: Vec<Option<f64>>, pub technique: Vec<Option<String>>, pub tire_temps: Vec<Option<TireTemps>>, pub tire_start: Vec<Option<TireTemps>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub ended: Option<RideEnd>, #[serde(skip_serializing_if = "Vec::is_empty")] pub aero_outside: Vec<String>,
}
/// The first part of one drive and the rest of the next.
pub fn join_ride(prev: &RideRun, next: RideRun, from: usize) -> RideRun {
    if from == 0 { return next; }
    let n = prev.findings.len().max(next.findings.len());
    let count = |r: &RideRun| r.checkpoints.get(from).and_then(|c| c.as_ref()).map(|c| c.frame_count);
    let cut = count(&next).or(count(prev)).unwrap_or(prev.frames.len()).min(prev.frames.len());
    fn part<T: Clone>(a: &[Option<T>], b: &[Option<T>], from: usize, n: usize) -> Vec<Option<T>> { (0..n).map(|i| (if i < from { a } else { b }).get(i).cloned().flatten()).collect() }
    RideRun {
        frames: prev.frames[..cut].iter().chain(&next.frames).cloned().collect(),
        findings: (0..n).map(|i| (if i < from { &prev.findings } else { &next.findings }).get(i).cloned().unwrap_or_default()).collect(),
        error: next.error.or(prev.error.clone()),
        checkpoints: part(&prev.checkpoints, &next.checkpoints, from, n + 1),
        times: part(&prev.times, &next.times, from, n), how: part(&prev.how, &next.how, from, n), technique: part(&prev.technique, &next.technique, from, n),
        tire_temps: part(&prev.tire_temps, &next.tire_temps, from, n), tire_start: part(&prev.tire_start, &next.tire_start, from, n),
        frame_dt: next.frame_dt.or(prev.frame_dt), last: next.last,
        ended: prev.ended.clone().filter(|e| e.segment < from).or(next.ended),
        metrics: next.metrics, aero_outside: vec![],
    }
}

pub const OFF_COURSE_WIDTHS: f64 = 2.0;
pub fn off_course_limit(car_width: f64, lane: f64, track: Option<f64>, lane_car: Option<f64>) -> f64 {
    if let Some(t) = track.filter(|&t| t > 0.0) { return (t + car_width) / 2.0; }
    let t = lane * lane_car.filter(|&c| c > 0.0).unwrap_or(car_width);
    max(OFF_COURSE_WIDTHS * car_width, (t - car_width) / 2.0 + car_width)
}
pub fn off_course_of(e_y: f64, e_psi: f64, limit: f64) -> Option<(EndWhy, String)> {
    let turned = e_psi.abs();
    if turned > PI / 2.0 { return Some((EndWhy::Spun, format!("Spun: the car turned {}° from the path{}, {} m off the line", fixed(turned * DEG, 0), if turned > PI { " (around)" } else { " (across it / backwards)" }, fixed(e_y.abs(), 1)))); }
    if e_y.abs() > limit { return Some((EndWhy::OffCourse, format!("Off course: {} m {} of the line (more than {} m), turned {}° from the path", fixed(e_y.abs(), 1), if e_y > 0.0 { "left" } else { "right" }, fixed(limit, 1), fixed(turned * DEG, 0)))); }
    None
}
/// A tire's pressure by its load, and what the pressure and the load are held against.
#[derive(Debug)]
pub struct TireRating { loads: Vec<f64>, pressures: Vec<f64>, gas: bool, pub given: bool, pub ref_pressure: f64, pub rated_load: f64, pub load_given: bool }
impl TireRating {
    pub fn new(t: &CornerTire) -> TireRating {
        let (prof, model) = (&t.profile, &t.model); let r = prof.radius;
        let force = |h: f64| { let patch = local_patch(prof, h, 0.0, true); if patch.in_contact { let f = tire_force(model, prof, &patch); (f.force, f.pressure_gauge.unwrap_or(f64::NAN)) } else { (0.0, f64::NAN) } };
        let (mut loads, mut pressures) = (vec![], vec![]);
        let mut h = r + 2.0;
        while h >= r - 90.0 { let f = force(h); loads.push(f.0); pressures.push(f.1); h -= 0.5; }
        let load_given = model.rated_load().is_some_and(|l| l > 0.0);
        let rated_load = if load_given { model.rated_load().unwrap() * if prof.dual().is_some() { 2.0 } else { 1.0 } } else { force(r - 0.15 * max(1.0, r - prof.rim_radius)).0 };
        let (gas, most, set) = match model { TireForceModel::Gas { max_pressure, conditions, .. } => (true, max_pressure.filter(|&p| p > 0.0), conditions.set_pressure), _ => (false, None, f64::NAN) };
        TireRating { loads, pressures, gas, given: most.is_some(), ref_pressure: most.unwrap_or(set), rated_load, load_given }
    }
    pub fn pressure_at(&self, load: f64) -> Option<f64> {
        if !self.gas { return None; }
        let (l, p) = (&self.loads, &self.pressures);
        let mut k = 0;
        while k < l.len() - 1 && l[k + 1] < load { k += 1; }
        let k1 = (k + 1).min(l.len() - 1);
        let u = if l[k1] > l[k] { min(1.0, max(0.0, (load - l[k]) / (l[k1] - l[k]))) } else { 1.0 };
        Some(p[k] + (p[k1] - p[k]) * u)
    }
}
pub fn lost_acceleration(r: &VehicleResult, mass: f64) -> f64 {
    r.grip.as_ref().map_or(0.0, |g| lost_by(|k| (r.corners[k].longitudinal_force, r.corners[k].lateral_force, g.corners[k].shortfall), mass))
}
/// (Each corner's force along and across, and what of it can't be delivered.)
pub fn lost_by(at: impl Fn(usize) -> (f64, f64, f64), mass: f64) -> f64 {
    if !(mass > 0.0) { return 0.0; }
    let mut lost = 0.0;
    for k in 0..4 {
        let (fx, fy, s) = at(k); let fx = fx.abs(); let need = hypot2(fx, fy);
        if s > 0.0 && need > 1e-6 { lost += (s * fx) / need; }
    }
    lost / mass
}
pub const LOST_SPEED_FAIL: f64 = 1.0 / 3.6;
fn instant(handling: bool, c: CheckId) -> bool {
    use CheckId::*;
    matches!(c, WheelLift | BumpStop | Bottoming | FrameGround | Rollover | NoSolution) || if handling { matches!(c, PathError | Spin | TrailerSway) } else { c == SteerLimit }
}
struct Spell { check: CheckId, since: f64, first: Finding, reported: bool, count: usize, counted: bool, first_t: f64, lost: f64, worst: f64 }
/// How long and how often each rule was over its limit in a segment.
pub struct SpellBook { spells: Vec<Spell>, handling: bool, grip_time: f64 }
impl SpellBook {
    pub fn new(handling: bool, grip_time: f64) -> SpellBook { SpellBook { spells: vec![], handling, grip_time } }
    /// Whether the text of a rule's finding may still be needed.
    pub fn wants(&self, c: CheckId) -> bool { !self.spells.iter().any(|s| s.check == c && s.reported) }
    pub fn see(&mut self, found: &[Finding], t: f64, lost_acc: f64, check_dt: f64) {
        for x in found {
            let i = match self.spells.iter().position(|s| s.check == x.check) {
                None => { self.spells.push(Spell { check: x.check, since: t, first: x.clone(), reported: false, count: 0, counted: false, first_t: 0.0, lost: 0.0, worst: 0.0 }); self.spells.len() - 1 }
                Some(i) => { let s = &mut self.spells[i]; if s.since < 0.0 { s.since = t; s.counted = false; s.lost = 0.0; } i }
            };
            let sp = &mut self.spells[i];
            sp.lost += lost_acc * check_dt;
            sp.worst = max(sp.worst, sp.lost);
            let lasted = t - sp.since + check_dt;
            if lasted + 1e-9 >= if instant(self.handling, x.check) { 0.0 } else { self.grip_time } && sp.since >= 0.0 && !sp.counted {
                sp.count += 1; sp.counted = true;
                if !sp.reported { sp.reported = true; sp.first = x.clone(); sp.first_t = sp.since; }
            }
        }
        for s in &mut self.spells { if s.since >= 0.0 && !found.iter().any(|x| x.check == s.check) { s.since = -1.0; s.counted = false; } }
    }
    pub fn report(&self, out: &mut Vec<Finding>) {
        use CheckId::*;
        for sp in self.spells.iter().filter(|s| s.reported) {
            let x = &sp.first;
            let at = format!(" (at {} s{})", fixed(sp.first_t, 1), if sp.count > 1 { format!(", {} times", sp.count) } else { String::new() });
            let (severity, text) = if self.handling && matches!(x.check, Understeer | Oversteer | Wheelspin | Lockup | AbsActive) {
                let kmh = sp.worst * 3.6;
                let cost = if kmh >= 0.05 { format!("costs ≈ {} km/h of speed", fixed(kmh, 1)) } else { "costs no speed".into() };
                let brief = sp.worst < LOST_SPEED_FAIL;
                (if brief && x.severity == Severity::Fail { Severity::Warn } else { x.severity }, format!("{}{at}: {}", x.text, if brief { format!("brief, {cost} (like a tire squeal: noted)") } else { cost }))
            } else { (x.severity, format!("{}{at}", x.text)) };
            out.push(Finding { severity, t: Some(sp.first_t), text, ..x.clone() });
        }
    }
}
#[derive(Clone, Copy, Default)]
struct Most { r: f64, id: Option<usize>, t: f64, x: f64 }
/// The segment's hardest landing: the tires' pressure and load, the body's acceleration.
pub struct LandingPeaks { rt: Arc<[TireRating; 4]>, press: Most, load: Most, g: (f64, f64) }
impl LandingPeaks {
    pub fn new(rt: Arc<[TireRating; 4]>) -> LandingPeaks { LandingPeaks { rt, press: Default::default(), load: Default::default(), g: (0.0, 0.0) } }
    pub fn note(&mut self, t: f64, gv: f64, loads: &[f64; 4]) {
        if gv > self.g.0 { self.g = (gv, t); }
        for k in 0..4 {
            let rt = &self.rt[k]; let load = loads[k];
            if rt.rated_load > 0.0 && load / rt.rated_load > self.load.r { self.load = Most { r: load / rt.rated_load, id: Some(k), t, x: load }; }
            if rt.ref_pressure > 0.0 { if let Some(kpa) = rt.pressure_at(load) { if kpa / rt.ref_pressure > self.press.r { self.press = Most { r: kpa / rt.ref_pressure, id: Some(k), t, x: kpa }; } } }
        }
    }
    pub fn judge(&self, checks: &CheckProfile, out: &mut Vec<Finding>) {
        let mut judge = |id: CheckId, value: f64, text: &dyn Fn(&str) -> String, t: f64, limits: Option<(f64, f64)>| {
            let cs = checks.or_base(id);
            if cs.severity == Severity::Pass { return; }
            let (fail, warn) = limits.unwrap_or((cs.threshold.unwrap_or(INF), cs.threshold2.unwrap_or(INF)));
            let (severity, lvl) = if value > fail { (cs.severity, "over the limit") } else if value > warn { (Severity::Warn, "high") } else { return };
            out.push(Finding { check: id, severity, text: text(lvl), corners: None, t: Some(t) });
        };
        let pr = &self.press;
        if let Some(k) = pr.id {
            let rt = &self.rt[k]; let pct = (pr.r - 1.0) * 100.0;
            judge(CheckId::Blowout, pct, &|lvl| format!("Tire pressure {lvl}: {} reaches {} kPa, {} its {} ({} kPa) at {} s{}", NAMES[k], fixed(pr.x, 0), if pct >= 0.0 { format!("{} % over", fixed(pct, 0)) } else { format!("{} % under", fixed(-pct, 0)) },
                if rt.given { "sidewall maximum" } else { "cold pressure" }, fixed(rt.ref_pressure, 0), fixed(pr.t, 1), if lvl == "over the limit" { ": it blows out" } else { "" }), pr.t, if rt.given { Some((0.0, -10.0)) } else { None });
        }
        judge(CheckId::Impact, self.g.0, &|lvl| format!("Impact {lvl}: the body's vertical acceleration reaches {} g at {} s", fixed(self.g.0, 1), fixed(self.g.1, 1)), self.g.1, None);
        let ld = &self.load;
        if let Some(k) = ld.id { judge(CheckId::TireOverload, ld.r, &|lvl| format!("Tire load {lvl}: {} carries {} kN, {} × its {} load at {} s", NAMES[k], fixed(ld.x / 1000.0, 1), fixed(ld.r, 1), if self.rt[k].load_given { "rated" } else { "estimated rated" }, fixed(ld.t, 1)), ld.t, None); }
    }
}
struct Kicker { k: usize, st0: CornerState, ratio: f64, contact: Vec3 }
/// What the front tires' forces put into the steering wheel.
pub struct Kickback { of: Vec<Kicker>, trail: f64 }
impl Kickback {
    pub fn new(p: &VehicleProblem, asm: &Assembled) -> Kickback {
        let Some(s) = &p.steering else { return Kickback { of: vec![], trail: 0.0 } };
        let of = [FL, FR].into_iter().filter(|&k| s.steers(k)).filter_map(|k| {
            let c = asm.built[p.roots[k].k()].as_ref()?;
            let st0 = c.solve(&CornerInputs::default(), None);
            if !st0.solve.converged() { return None; }
            let eff = steering_effort(c, &st0, &EffortSpec { c_factor: s.per_rev(0.0), mu: 1.0, load: 1.0, lateral_g: 0.0, pneumatic_trail: 0.0, tire: None, assist: None }, false)?;
            let contact = characteristics(&st0).contact_point;
            Some(Kicker { k, st0, ratio: eff.ratio, contact })
        }).collect();
        Kickback { of, trail: p.pneumatic_trail.unwrap_or(0.0) }
    }
    pub fn any(&self) -> bool { !self.of.is_empty() }
    /// `tire`: a wheel's load, side force and drive / brake force; `push`: a bump's push at it (N).
    pub fn torque(&self, tire: impl Fn(usize) -> (f64, f64, f64), push: &[f64; 4]) -> f64 {
        let mut t = 0.0;
        for q in &self.of {
            let (load, fy, fx) = tire(q.k); let side = if is_left(q.k) { 1.0 } else { -1.0 };
            let pt = &q.st0.points;
            let u = normalize(sub(pt.steer_upper, pt.steer_lower));
            let contact_t = steering_loads(&q.st0, q.contact, &TireForces { vertical: load, lateral: side * fy, longitudinal: fx, pneumatic_trail: self.trail }, &SteeringMechanism::Rack { axis: vec3(1.0, 0.0, 0.0) }, 1.0).axis_torque;
            let push_t = dot(u, cross(sub(pt.wheel_center, pt.steer_lower), vec3(0.0, 0.0, push[q.k])));
            t += (side * (contact_t + push_t) * q.ratio) / 1000.0;
        }
        t
    }
}
fn finding(check: CheckId, severity: Severity, t: f64, text: String) -> Finding { Finding { check, severity, text, corners: None, t: Some(t) } }
pub fn kickback_finding(checks: &CheckProfile, kick: f64, t: f64, out: &mut Vec<Finding>) {
    let kc = checks.or_base(CheckId::Kickback);
    if kc.severity != Severity::Pass && kick > kc.threshold.unwrap_or(5.0) { out.push(finding(CheckId::Kickback, kc.severity, t, format!("Kickback: a {} N·m jolt at the steering wheel (bump / braking forces through the scrub radius and the kingpin offset) at {} s", fixed(kick, 1), fixed(t, 1)))); }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct SteerPeak { pub share: f64, pub torque: f64, pub t: f64 }
pub fn steer_heavy_finding(checks: &CheckProfile, peak: &SteerPeak, limited: f64, pushed: bool, out: &mut Vec<Finding>) {
    let c = checks.or_base(CheckId::SteerHeavy);
    if c.severity == Severity::Pass || !(peak.share > 0.0) { return; }
    let (fail_at, warn_at) = (c.threshold.unwrap_or(100.0) / 100.0, c.threshold2.unwrap_or(80.0) / 100.0);
    let pct = num(round(peak.share * 100.0)); let nm = fixed(peak.torque, if peak.torque < 10.0 { 1 } else { 0 });
    let held = if limited > 0.05 { format!("; the steering held the driver back for {} s{}", fixed(limited, 1), if pushed { " (the tires pushed the wheel back against them)" } else { "" }) } else if pushed { "; the tires pushed the wheel back against them".into() } else { String::new() };
    if peak.share >= fail_at - 0.005 || pushed { out.push(finding(CheckId::SteerHeavy, c.severity, peak.t, format!("Steering too heavy: the driver needed {nm} N·m at the steering wheel at {} s ({pct} % of their strength){held}", fixed(peak.t, 1)))); }
    else if peak.share > warn_at { out.push(finding(CheckId::SteerHeavy, Severity::Warn, peak.t, format!("Heavy steering: {nm} N·m at the steering wheel at {} s ({pct} % of the driver's strength; warn at {} %){held}", fixed(peak.t, 1), num(round(warn_at * 100.0))))); }
}
pub fn end_finding(e: &RideEnd) -> Finding { finding(match e.why { EndWhy::RolledOver => CheckId::Rollover, EndWhy::Stuck => CheckId::SpeedNotReached, _ => CheckId::OffCourse }, Severity::Fail, e.t, format!("{}: the run ended at {} s (did not finish)", e.text, fixed(e.t, 1))) }
fn to_num(s: &str) -> f64 { s.parse().unwrap_or(f64::NAN) }
pub fn fmt_x(x: f64) -> String { num(to_num(&fixed(x, 2))) }
pub fn reached_x(r: f64, limit: f64) -> String { if to_num(&fixed(r, 1)) == to_num(&fixed(limit, 2)) { fixed(r, 2) } else { fixed(r, 1) } }

#[derive(Clone, Copy, Debug, Default)]
pub struct PartPeak { pub r: f64, pub k: usize, pub t: f64 }
#[derive(Clone, Debug)]
pub struct PartOver { pub r: f64, pub k: usize, pub t: f64, pub ratio: f64, pub worst: Option<(Str, f64)> }
#[derive(Clone, Debug)]
pub struct Broken { pub k: usize, pub part: Option<Str>, pub t: f64, pub r: f64, pub ratio: f64, pub again: Vec<f64>, pub spell: usize }
pub fn part_finding(po: &CheckSetting, part: &PartPeak, out: &mut Vec<Finding>, over: Option<&PartOver>) {
    if po.severity == Severity::Pass || !(part.r > 0.0) { return; }
    let (limit, warn) = (po.threshold.unwrap_or(4.5), po.threshold2.unwrap_or(3.0));
    if let Some(o) = over.filter(|o| o.ratio > 1.0) { return broke_findings(po, &[Broken { k: o.k, part: o.worst.as_ref().map(|w| w.0.clone()), t: o.t, r: o.r, ratio: o.worst.as_ref().map_or(o.ratio, |w| w.1), again: vec![], spell: 0 }], out); }
    let x = format!("{}× its static load", reached_x(part.r, if part.r > limit { limit } else { warn })); let id = NAMES[part.k];
    let mut warned = |text: String| out.push(Finding { check: CheckId::PartOverload, severity: Severity::Warn, corners: Some(vec![CornerId::of(part.k)]), t: Some(part.t), text });
    if part.r > limit { warned(format!("{id} loaded hard: the force at its tire reached {x} at {} s, past its rating ({}×), but none of its parts past their own{}: it held", fixed(part.t, 1), fmt_x(limit), over.and_then(|o| o.worst.as_ref()).map_or(String::new(), |w| format!(" (the most, its {}: {}×)", w.0, fixed(w.1, 2))))); }
    else if part.r > warn { warned(format!("{id} loaded hard: the force at its tire reached {x} at {} s (warn at {}×, it breaks at {}×)", fixed(part.t, 1), fmt_x(warn), fmt_x(limit))); }
}
fn again_note(a: &[String]) -> String {
    if a.is_empty() { return String::new(); }
    format!(", again at {} s{}", a[..a.len().min(5)].join(", "), if a.len() > 5 { format!(" and {} more time{}", a.len() - 5, if a.len() > 6 { "s" } else { "" }) } else { String::new() })
}
pub fn broke_findings(po: &CheckSetting, broken: &[Broken], out: &mut Vec<Finding>) {
    if po.severity == Severity::Pass { return; }
    let limit = po.threshold.unwrap_or(4.5);
    let mut corners: Vec<(Vec<&Broken>, f64)> = vec![];
    for b in broken { match corners.iter_mut().find(|c| c.0[0].k == b.k) { Some(c) => { c.0.push(b); c.1 = min(c.1, b.t); } None => corners.push((vec![b], b.t)) } }
    corners.sort_by(|a, b| a.1.total_cmp(&b.1));
    for (bs, t) in corners {
        let id = NAMES[bs[0].k]; let at = fixed(t, 1);
        let mut again: Vec<String> = vec![];
        for x in bs.iter().flat_map(|b| std::iter::once(b.t).chain(b.again.iter().copied())) { let s = fixed(x, 1); if s != at && !again.contains(&s) { again.push(s); } }
        again.sort_by(|a, b| to_num(a).total_cmp(&to_num(b)));
        let r = bs.iter().fold(-INF, |a, b| max(a, b.r));
        let mut named: Vec<&&Broken> = bs.iter().filter(|b| b.part.is_some()).collect();
        named.sort_by(|a, b| b.ratio.total_cmp(&a.ratio));
        let parts: Vec<String> = named.iter().enumerate().map(|(i, b)| format!("{} {}×{}{}", b.part.as_ref().unwrap(), fixed(b.ratio, 2), if i > 0 { "" } else { " its own rating" }, if fixed(b.t, 1) != at { format!(" (from {} s)", fixed(b.t, 1)) } else { String::new() })).collect();
        let which = if parts.is_empty() { String::new() } else { format!("{}; ", parts.join(" · ")) };
        let force = format!("the force at its tire reached {}× its static load", reached_x(r, limit));
        let (severity, text) = if po.no_break == Some(true) { (po.severity, format!("{id} overloaded at {at} s{}: {which}{force}, past its rating ({}×) (parts set not to break)", again_note(&again), fmt_x(limit))) }
            else { (Severity::Fail, format!("{id} broke at {at} s{}: {which}{force} (it breaks at {}×); mended{}, the run went on", again_note(&again), fmt_x(limit), if again.is_empty() { "" } else { " each time" })) };
        out.push(Finding { check: CheckId::PartOverload, severity, corners: Some(vec![CornerId::of(bs[0].k)]), t: Some(t), text });
    }
}
/// Parts given a strength of their own that the segment loads past their safety factor.
pub fn part_margin_findings(severity: Severity, uses: &PartUseTracker, out: &mut Vec<Finding>) {
    for k in 0..4 {
        let Some(m) = &uses.segment[k] else { continue };
        let mut under: Vec<(&Str, &PartWorst, f64)> = m.0.iter().filter(|x| uses.spec(k, &x.0).is_some_and(|s| s.own())).map(|x| (&x.0, &x.1, uses.factor(k, &x.0))).filter(|x| x.1.used * x.2 > 1.0).collect();
        under.sort_by(|a, b| (b.1.used * b.2).total_cmp(&(a.1.used * a.2)));
        if under.is_empty() { continue; }
        let one = |x: &(&Str, &PartWorst, f64)| format!("{} {} at {} s, {}", x.0, if x.1.used > 1.0 { "would have broken".into() } else { format!("at {}× margin (needs {}×)", fixed(1.0 / x.1.used, 2), fmt_x(x.2)) }, fixed(x.1.t, 1), load_text(&x.1.load));
        let many = under.len() > 1;
        out.push(Finding { check: CheckId::PartMargin, severity, corners: Some(vec![CornerId::of(k)]), t: Some(under[0].1.t),
            text: format!("{} part{} under {} safety factor: {}{}", NAMES[k], if many { "s" } else { "" }, if many { "their" } else { "its" }, under.iter().take(3).map(one).collect::<Vec<_>>().join(" · "), if under.len() > 3 { format!(" and {} more", under.len() - 3) } else { String::new() }) });
    }
}
pub fn injury_finding(set: &CheckSetting, med: Option<InjuryPeak>, low: Option<InjuryPeak>, out: &mut Vec<Finding>) {
    if set.severity == Severity::Pass { return; }
    let (f_at, w_at) = (set.threshold.unwrap_or(1.0), set.threshold2.unwrap_or(1.0));
    let dr = |m: &InjuryPeak| format!("thrown {} at {} s, a dynamic response of {}", injury_direction(m.axis, m.dr), fixed(m.t, 1), fixed(m.dr.abs(), 1));
    if let Some(m) = med.filter(|m| m.beta > f_at) {
        out.push(finding(CheckId::DriverInjury, set.severity, m.t, format!("Driver injury: {} (the limit for about 5 % risk of injury: {}{}); all directions together {}× their limits", dr(&m), fixed(m.limit.abs(), 1), if f_at != 1.0 { format!(", failing at {}× it", fmt_x(f_at)) } else { String::new() }, fixed(m.beta, 2))));
    } else if let Some(l) = low.filter(|l| l.beta > w_at) {
        out.push(finding(CheckId::DriverInjury, Severity::Warn, l.t, format!("Driver shaken hard: {}, past {} (about 0.5 % risk of injury; all directions together {}× those limits{})", dr(&l), fixed(l.limit.abs(), 1), fixed(l.beta, 2), med.map_or(String::new(), |m| format!(", {}× the 5 % ones", fixed(m.beta, 2))))));
    }
}
pub fn energy_text(j: f64) -> String { if j < 1000.0 { format!("{} J", fixed(j, 0)) } else { format!("{} kJ", fixed(j / 1000.0, if j < 10000.0 { 2 } else { 1 })) } }
pub fn frame_findings(severity: Severity, x: f64, before: &[(f64, f64); 4], after: &[(f64, f64); 4], when: &[Option<f64>; 4], out: &mut Vec<Finding>) {
    for k in 0..4 {
        let (mm, j) = (after[k].0 - before[k].0, after[k].1 - before[k].1);
        if !(mm > 0.0) { continue; }
        let t = when[k].unwrap_or(0.0);
        out.push(Finding { check: CheckId::FrameGive, severity, corners: Some(vec![CornerId::of(k)]), t: Some(t), text: format!("{}: the frame gave way at its bump travel stop at {} s: {} taken, bent about {} mm (it gives at {}× its static load at the tire)", NAMES[k], fixed(t, 2), energy_text(j), fixed(mm, if mm < 10.0 { 1 } else { 0 }), fmt_x(x)) });
    }
}
pub fn stuck_text(crawl: f64, s_now: f64, distance: f64, back: bool) -> String { format!("Stuck: the car couldn't keep moving by itself ({}) {} m into this segment's {} m", if back { "it rolled back".into() } else { format!("held at a crawl for {} s", fixed(crawl, 0)) }, fixed(max(0.0, s_now), 1), fixed(distance, 1)) }
fn end_of(sg: &SegmentSpec) -> (f64, bool) { match sg.plan.as_ref().and_then(|p| p.v.last()) { Some(&v) => (v, true), None => (sg.v1, false) } }
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpeedFacts { pub lifted: f64, pub slowed: f64, pub held: f64, pub u_end: f64, #[serde(with = "crate::json::inf")] pub v_min: f64, pub can_drive: bool, pub t: f64 }
pub fn speed_note(sg: &SegmentSpec, checks: &CheckProfile, d: &SpeedFacts) -> Option<Finding> {
    let (v_end, _) = end_of(sg); let planned = sg.plan.is_some();
    if sg.coast || !(d.lifted > 0.0 || d.slowed > 0.0 || d.held > 0.2) || !(d.u_end < v_end - 0.5) { return None; }
    let sev = checks.or_base(CheckId::SpeedNotReached).severity;
    let now = if planned && sev == Severity::Fail { Severity::Warn } else { sev };
    if now == Severity::Pass { return None; }
    let why = if d.lifted > 0.0 { format!("slowed down to stay on the line (for {} s)", fixed(d.lifted, 1)) } else if d.slowed > 0.0 { "slowed for the turn (the tires cannot take it at the set speed)".into() } else { format!("couldn't hold the speed ({})", if !d.can_drive { "no powered wheels against drag, grade and rolling resistance" } else { "not enough grip or brakes" }) };
    let low = if d.v_min.is_finite() && d.v_min < d.u_end - 0.5 { format!("down to {} km/h, ", fixed(d.v_min * 3.6, 0)) } else { String::new() };
    Some(finding(CheckId::SpeedNotReached, now, d.t, format!("The driver {why}: {low}{} km/h at the end instead of {} km/h{}", fixed(d.u_end * 3.6, 0), fixed(v_end * 3.6, 0), if planned { " (planned)" } else { "" })))
}
pub fn end_speed_note(sg: &SegmentSpec, checks: &CheckProfile, u_end: f64, t: f64) -> Option<Finding> {
    if sg.coast || sg.style == Some(DrivingStyle::Drift) { return None; }
    let c = checks.or_base(CheckId::EndSpeed);
    if c.severity == Severity::Pass { return None; }
    let (v_end, _) = end_of(sg); let over = c.threshold.unwrap_or(0.0);
    if !(u_end > v_end + over / 3.6) { return None; }
    let kmh = |v: f64| fixed(v * 3.6, 0);
    Some(finding(CheckId::EndSpeed, c.severity, t, format!("Over the end speed: {} km/h at the end instead of {} km/h{} — the driver didn't slow down in time (more than {} km/h over)", kmh(u_end), kmh(v_end), if sg.plan.is_some() { " (planned)" } else { "" }, fixed(over, 0))))
}
/// What the driver did in a segment besides driving through it.
#[derive(Clone, Copy, Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct Techniques { pub hb_pulls: usize, pub hb_time: f64, pub lfb: f64, pub ll: f64, pub sb_time: f64, pub sb_most: f64, pub slides: usize, pub slide_time: f64, pub drift_time: f64, pub drift_sum: f64, pub ll_tread: Option<(f64, f64)>, pub clutch: usize, pub power: usize, pub swapped: usize, pub sized: usize }
pub fn technique_text(q: &Techniques, p: &VehicleProblem) -> Option<String> {
    let mut did: Vec<String> = vec![];
    let into = |n: usize| if n == 1 { "the turn".to_string() } else { format!("{n} turns") };
    if q.drift_time > 0.05 { did.push(format!("held a drift ({} s at {}° on average: countersteering, the throttle setting the angle)", fixed(q.drift_time, 1), fixed(((q.drift_sum / q.drift_time) * 180.0) / PI, 0))); }
    if q.slides > 0 && q.slide_time > 0.05 { did.push(format!("caught {} ({} s: countersteering, a steady throttle, no braking)", if q.slides == 1 { "a slide".into() } else { format!("{} slides", q.slides) }, fixed(q.slide_time, 1))); }
    if q.clutch > 0 { did.push(format!("clutch kick into {} (the rears spun up{}) to start the slide", into(q.clutch), if q.sized > 0 { format!(", {}held to the swing the steering's lock can catch", if q.sized == q.clutch { String::new() } else { format!("{} of them ", q.sized) }) } else { String::new() })); }
    if q.swapped > 0 { did.push(format!("the handbrake in place of the clutch kick asked for into {} (even a gentle kick would swing the rear past what the steering's lock can catch)", into(q.swapped))); }
    if q.power > 0 { did.push(format!("powered over into {} (the throttle past the rears' grip) to start the slide", into(q.power))); }
    if q.hb_pulls > 0 {
        let cut = p.handbrake.as_deref().unwrap_or(&[CornerId::RL, CornerId::RR]).iter().any(|c| p.settings[c.k()].drive != DriveMount::None);
        did.push(format!("handbrake into {} ({} s, {} to their grip{}) to start the slide", into(q.hb_pulls), fixed(q.hb_time, 1), match &p.handbrake { Some(h) => format!("{} braked", h.iter().map(|c| NAMES[c.k()]).collect::<Vec<_>>().join(", ")), None => "the rear wheels braked".into() }, if cut { ", clutch in" } else { "" }));
    }
    if q.sb_time > 0.05 {
        let tied = steer_brakes_tied(&TieIn::of(p));
        did.push(format!("the steering brake on the inside wheel ({} s, at most {} % of its grip) to pivot the car{}", fixed(q.sb_time, 1), fixed(q.sb_most * 100.0, 0), if tied.is_empty() { String::new() } else { format!(" — {} tied to the other wheel on the axle (a locked differential or a brake before it), so it braked both, as a handbrake", tied.iter().map(|c| NAMES[c.k()]).collect::<Vec<_>>().join(", ")) }));
    }
    if q.lfb > 0.05 { did.push(format!("left-foot braking into the turns / crests ({} s, the throttle kept on)", fixed(q.lfb, 1))); }
    if q.ll > 0.05 { did.push(format!("line-lock burnout before the launch ({} s, the front brakes holding the car while the rears spun{}; not timed)", fixed(q.ll, 1), q.ll_tread.map_or(String::new(), |w| format!(", the rears' tread warmed from {} to {} °C", fixed(w.0, 0), fixed(w.1, 0))))); }
    if did.is_empty() { None } else { Some(did.join("; ")) }
}
pub fn driver_steer_need(p: &VehicleProblem, tb: &SteerTable, l: f64, hs: &SteerState, e_y: f64, straight: bool, kappa: f64) -> Option<SteerNeed> {
    if tb.ideal || (tb.none && straight) { return None; }
    let lock_eff = tb.eff_at(sign(or(or(hs.cmd, hs.rack), 1.0)) * tb.limit, 0.0).abs();
    let wheel = hs.want; let turn = atan(l * kappa);
    let recovering = e_y.abs() > 0.5 && (wheel - turn).abs() > turn.abs();
    Some(SteerNeed {
        rack: hs.cmd, rack_used: hs.rack, wheel_angle: wheel * DEG, slip: (wheel - turn) * DEG, max_angle: lock_eff * DEG,
        steering_wheel: p.steering.as_ref().filter(|s| s.c_factor > 0.0).map_or(f64::NAN, |s| s.wheel_angle(hs.cmd)),
        limit: tb.limit, over: tb.none || hs.cmd.abs() > tb.limit + 1e-6, none: tb.none, off_line: if recovering { Some(e_y) } else { None }, turn_angle: if recovering { Some(turn * DEG) } else { None },
    })
}
