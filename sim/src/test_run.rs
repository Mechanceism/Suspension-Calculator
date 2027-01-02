//! A test run: the plan, the drive, the rules over both, and everything the results show.
use crate::assemble::*;
use crate::checks::*;
use crate::drives::*;
use crate::jsm::*;
use crate::ladder::*;
use crate::line::{planned_line, LineOptions};
use crate::plan::*;
use crate::plan_car::*;
use crate::power_use::*;
use crate::problem::*;
use crate::ride::*;
use crate::ride_world::*;
use crate::road::wheel_heights;
use crate::segments::*;
use crate::shimmy_of::shimmy_kicks;
use crate::steer::SteerNeed;
use crate::v3::*;
use crate::vehicle::brake_thermal::*;
use crate::vehicle::brakes::*;
use crate::wheel_spin::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum OnFail { #[default] Report, Lift }
fn yes() -> bool { true }
/// How a segment was driven, to start from there the next time.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanStart {
    pub shape: PlanShape, pub target: f64, #[serde(default, skip_serializing_if = "std::ops::Not::not")] pub capped: bool, #[serde(default, skip_serializing_if = "Option::is_none")] pub from: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub line_level: Option<usize>, #[serde(default, skip_serializing_if = "Option::is_none")] pub line_variant: Option<usize>,
    #[serde(default, skip_serializing_if = "std::ops::Not::not")] pub wider: bool, #[serde(default, skip_serializing_if = "Option::is_none")] pub corner: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub crest: Option<usize>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PlanAsk {
    pub grip_target: f64, #[serde(default = "yes")] pub ladder: bool, #[serde(default)] pub grip_only: bool, #[serde(default)] pub start: Option<Vec<Option<PlanStart>>>,
    #[serde(default = "yes")] pub o11: bool, #[serde(default)] pub back: Option<f64>, #[serde(default)] pub line: bool,
    /// Round 47, B9: every way driven (each line variant; O11 off too when the best went wider), the best kept.
    #[serde(default)] pub compare: bool,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TestRunOptions {
    #[serde(default)] pub lane_car_width: Option<f64>, #[serde(default = "yes")] pub catch_slides: bool, #[serde(default = "yes")] pub edge_room: bool, #[serde(default = "yes")] pub feet: bool,
    #[serde(default = "yes")] pub slide_ease: bool, #[serde(default = "yes")] pub line_ease: bool,
    #[serde(default)] pub on_fail: OnFail, #[serde(default)] pub speed_limits: bool, #[serde(default)] pub ride: bool, #[serde(default)] pub handling: bool, #[serde(default)] pub driver_speed: bool,
    #[serde(default)] pub plan: Option<PlanAsk>, #[serde(default)] pub frames: bool,
}
impl Default for TestRunOptions {
    fn default() -> Self {
        TestRunOptions { lane_car_width: None, catch_slides: true, edge_room: true, feet: true, slide_ease: true, line_ease: true, on_fail: OnFail::Report, speed_limits: false, ride: false, handling: false, driver_speed: false, plan: None, frames: false }
    }
}
/// Told while a test runs: each frame of the drive; the line it takes; that it's well behind its plan.
#[derive(Clone, Copy, Default)]
pub struct TestHooks<'a> { pub on_frame: Option<&'a dyn Fn(&Arc<PlaybackFrame>, usize)>, pub on_late: Option<&'a dyn Fn()>, pub on_line: Option<&'a dyn Fn(usize)> }

#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct StartEnd { pub start: Ends<f64>, pub end: Ends<f64> }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentResult {
    pub index: usize, pub severity: Severity, pub passed: bool, pub max_utilization: f64, pub findings: Vec<Finding>, pub impossible: bool, pub steer: Option<SteerNeed>,
    #[serde(skip_serializing_if = "Option::is_none")] pub speed_limit: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub lifted: Option<Vec<StateResult>>, #[serde(skip_serializing_if = "Option::is_none")] pub driven_scale: Option<f64>,
    #[serde(skip_serializing_if = "std::ops::Not::not")] pub ride_fail: bool, #[serde(skip_serializing_if = "Option::is_none")] pub technique: Option<String>, #[serde(skip_serializing_if = "Option::is_none")] pub drift: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub tire_temp: Option<TireTemps>, #[serde(skip_serializing_if = "Option::is_none")] pub planned_time: Option<f64>, #[serde(skip_serializing_if = "std::ops::Not::not")] pub driven: bool,
    #[serde(skip_serializing_if = "Option::is_none")] pub plan: Option<Arc<SegmentPlan>>, #[serde(skip_serializing_if = "Option::is_none")] pub approach: Option<PlanShape>, #[serde(skip_serializing_if = "Option::is_none")] pub grip_target: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub push_from: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub line_variant: Option<usize>, #[serde(skip_serializing_if = "Option::is_none")] pub line_level: Option<usize>,
    #[serde(skip_serializing_if = "std::ops::Not::not")] pub wider: bool, #[serde(skip_serializing_if = "Option::is_none")] pub corner_speed: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub crest_keep: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub line_tried: Option<usize>, #[serde(skip_serializing_if = "std::ops::Not::not")] pub driven_quicker: bool, #[serde(skip_serializing_if = "Option::is_none")] pub time: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub brake_temp: Option<StartEnd>, #[serde(skip_serializing_if = "Option::is_none")] pub power: Option<PowerUse>, #[serde(skip_serializing_if = "std::ops::Not::not")] pub capped: bool, #[serde(skip_serializing_if = "std::ops::Not::not")] pub not_reached: bool,
}
impl SegmentResult {
    fn judge(&mut self) { self.severity = worst_severity(&self.findings); self.passed = self.severity != Severity::Fail; }
}
#[derive(Clone, Debug, Serialize)]
pub struct TestRide { pub frames: Vec<Arc<PlaybackFrame>>, pub metrics: RideMeasures, #[serde(skip_serializing_if = "Option::is_none")] pub error: Option<String> }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeUse { pub front: f64, pub rear: f64, #[serde(skip_serializing_if = "Option::is_none")] pub pedal: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub stroke_use: Option<f64> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct ShimmyFound { pub speed: f64, pub worn: bool, pub fresh: bool }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum LineKept { Chosen, Smoothest }
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
pub struct LineCheck { pub planned: f64, pub driven: f64, #[serde(skip_serializing_if = "Option::is_none")] pub other: Option<f64>, pub kept: LineKept }
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TestRun {
    pub severity: Severity, pub passed: bool, pub states: Vec<StateResult>, pub segments: Vec<SegmentResult>, #[serde(skip_serializing_if = "Option::is_none")] pub error: Option<String>,
    #[serde(skip_serializing_if = "Option::is_none")] pub ride: Option<TestRide>, #[serde(skip_serializing_if = "Option::is_none")] pub frames: Option<Vec<Arc<PlaybackFrame>>>,
    #[serde(skip_serializing_if = "Option::is_none")] pub brake_use: Option<BrakeUse>, #[serde(skip_serializing_if = "Option::is_none")] pub shimmy: Option<ShimmyFound>,
    #[serde(skip_serializing_if = "Option::is_none")] pub time: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub planned_time: Option<f64>, #[serde(skip_serializing_if = "Option::is_none")] pub driven: Option<bool>, #[serde(skip_serializing_if = "Option::is_none")] pub distance: Option<f64>,
    #[serde(skip_serializing_if = "Option::is_none")] pub power: Option<PowerUse>, #[serde(skip_serializing_if = "Option::is_none")] pub ended: Option<RideEnd>, #[serde(skip_serializing_if = "Option::is_none")] pub line_check: Option<LineCheck>,
    #[serde(skip_serializing_if = "Option::is_none")] pub aero_outside: Option<Vec<String>>,
    /// The time the chosen line was planned for.
    #[serde(skip)] pub first_planned: Option<f64>,
}
const AERO_ORDER: [&str; 5] = ["rhF", "rhR", "yaw", "roll", "speed"];
fn dedupe(fs: Vec<Finding>) -> Vec<Finding> {
    let mut o: Vec<Finding> = vec![];
    for f in fs { if !o.iter().any(|x| x.check == f.check && x.text == f.text) { o.push(f); } }
    o.sort_by_key(|f| f.severity != Severity::Fail);
    o
}
/// The share of the segment's speeds that passes its steady states.
fn speed_limit_of(p: &VehicleProblem, asm: &Assembled, seg: &SegmentSpec, index: usize, checks: &CheckProfile) -> f64 {
    let dims = dims_of(p, asm);
    let passes = |k: f64| segment_states(seg, index, k, Some(dims)).into_iter().all(|st| eval_state(p, asm, st, checks, None, Some(seg), false).passed);
    if !passes(0.02) { return 0.0; }
    let (mut lo, mut hi) = (0.02, 1.0);
    for _ in 0..12 { let m = (lo + hi) / 2.0; if passes(m) { lo = m; } else { hi = m; } }
    lo
}
/// The run on the line that plans quickest; when it drives well over its plan, on the smoothest line too, and the better one kept.
pub fn run_test(p: &Arc<VehicleProblem>, geoms: &Geometries, segments: &[SegmentSpec], opts: &TestRunOptions, hooks: &TestHooks) -> TestRun {
    if compares(opts) {
        let first = run_once(p, geoms, segments, opts, hooks);
        return every_way(first, opts, segments.len(), &|os: Vec<TestRunOptions>| os.iter().map(|o| run_once(p, geoms, segments, o, &TestHooks::default())).collect());
    }
    let (r, check) = run_chosen_line(p, geoms, segments, opts, hooks);
    match check { Some(c) => keep_better_line(r, run_smoothest_line(p, geoms, segments, opts, hooks), c), None => r }
}
pub type LineDue = (f64, f64);
pub fn run_chosen_line(p: &Arc<VehicleProblem>, geoms: &Geometries, segments: &[SegmentSpec], opts: &TestRunOptions, hooks: &TestHooks) -> (TestRun, Option<LineDue>) {
    let r = run_once(p, geoms, segments, opts, hooks);
    let due = match (r.first_planned, r.time) { (Some(pl), Some(t)) if r.segments.first().and_then(|s| s.line_variant).unwrap_or(0) > 0 && t > pl * VARIANT_SLACK => Some((pl, t)), _ => None };
    (r, due)
}
pub fn run_smoothest_line(p: &Arc<VehicleProblem>, geoms: &Geometries, segments: &[SegmentSpec], opts: &TestRunOptions, hooks: &TestHooks) -> TestRun {
    let mut o = opts.clone();
    if let Some(pl) = &mut o.plan {
        let first = PlanStart { shape: PlanShape::Plan, target: grip_target(Some(pl.grip_target)), capped: false, from: None, line_level: None, line_variant: Some(0), wider: false, corner: None, crest: None };
        pl.start = Some((0..segments.len()).map(|i| (i == 0).then(|| first.clone())).collect());
    }
    run_once(p, geoms, segments, &o, hooks)
}
pub fn keep_better_line(r: TestRun, alt: TestRun, check: LineDue) -> TestRun {
    let rank = |x: &TestRun| [x.ended.is_some() as u8 as f64, match x.severity { Severity::Fail => 2.0, Severity::Warn => 1.0, Severity::Pass => 0.0 }, x.time.unwrap_or(INF)];
    let (a, b) = (rank(&alt), rank(&r));
    let smooth = a[0] < b[0] || (a[0] == b[0] && (a[1] < b[1] || (a[1] == b[1] && a[2] < b[2] - 1e-6)));
    let line_check = Some(LineCheck { planned: check.0, driven: check.1, other: if alt.ended.is_none() { alt.time } else { None }, kept: if smooth { LineKept::Smoothest } else { LineKept::Chosen } });
    TestRun { line_check, ..if smooth { alt } else { r } }
}
/**
 * Round 47, B9 (round 47's B3 measured it: quicker laps, nearer what a driver would find, at 2.3 times the driving; the
 * user: "it sounds like a good idea"): instead of the one line the plan thinks quickest (and the smoothest only when that
 * one drives well past its plan), every line variant is driven and the best drive kept — it finishes, then the fewest
 * Fails, then the quickest; ties keep the plan's own. When the best went on O11's wider line somewhere, the same line is
 * driven without O11 too (going wider at the push can cost more than slowing a little). Each drive is the same on any
 * computer, and so is the one kept.
 */
pub fn compares(opts: &TestRunOptions) -> bool { opts.plan.as_ref().is_some_and(|pl| pl.compare && pl.ladder && pl.line && pl.start.is_none()) }
/// A way: line variant `k` from the first segment on, O11 as asked and `o11`.
pub fn way_opts(opts: &TestRunOptions, n: usize, k: usize, o11: bool) -> TestRunOptions {
    let mut o = opts.clone();
    if let Some(pl) = &mut o.plan {
        pl.compare = false; pl.o11 = pl.o11 && o11;
        let first = PlanStart { shape: PlanShape::Plan, target: grip_target(Some(pl.grip_target)), capped: false, from: None, line_level: None, line_variant: Some(k), wider: false, corner: None, crest: None };
        pl.start = Some((0..n).map(|i| (i == 0).then(|| first.clone())).collect());
    }
    o
}
fn run_rank(x: &TestRun) -> [f64; 3] { [x.ended.is_some() as u8 as f64, match x.severity { Severity::Fail => 2.0, Severity::Warn => 1.0, Severity::Pass => 0.0 }, x.time.unwrap_or(INF)] }
/// `a` better than `b` (by more than a microsecond on time).
fn run_better(a: &TestRun, b: &TestRun) -> bool {
    let (a, b) = (run_rank(a), run_rank(b));
    a[0] < b[0] || (a[0] == b[0] && (a[1] < b[1] || (a[1] == b[1] && a[2] < b[2] - 1e-6)))
}
/// The best of `first` (the plan's own way) and the other ways, `drive` driving a list of them (in order: at once or not).
pub fn every_way(first: TestRun, opts: &TestRunOptions, n: usize, drive: &(dyn Fn(Vec<TestRunOptions>) -> Vec<TestRun> + Sync)) -> TestRun {
    let v = first.segments.first().and_then(|s| s.line_variant).unwrap_or(0);
    let others = drive((0..LINE_VARIANTS.len()).filter(|&k| k != v).map(|k| way_opts(opts, n, k, true)).collect());
    let o11 = opts.plan.as_ref().is_some_and(|pl| pl.o11);
    let own_wider = o11 && first.segments.iter().any(|s| s.wider);
    let mut best = first; let mut own = true;
    for r in others { if run_better(&r, &best) { best = r; own = false; } }
    // (The same ways without O11, where they went wider: the plan's own way as it starts, and the best variant.)
    let mut alts = vec![];
    if own_wider { let mut o = opts.clone(); if let Some(pl) = &mut o.plan { pl.compare = false; pl.o11 = false; } alts.push(o); }
    if o11 && !own && best.segments.iter().any(|s| s.wider) { alts.push(way_opts(opts, n, best.segments.first().and_then(|s| s.line_variant).unwrap_or(0), false)); }
    if !alts.is_empty() { for r in drive(alts) { if run_better(&r, &best) { best = r; } } }
    TestRun { line_check: None, ..best }
}
fn grip_target(asked: Option<f64>) -> f64 { min(1.0, max(0.3, asked.unwrap_or(0.95))) }

/// One drive with these options, nothing told while it drives.
pub fn run_once_of(p: &Arc<VehicleProblem>, geoms: &Geometries, segments: &[SegmentSpec], opts: &TestRunOptions) -> TestRun { run_once(p, geoms, segments, opts, &TestHooks::default()) }
fn run_once(p: &Arc<VehicleProblem>, geoms: &Geometries, segments: &[SegmentSpec], opts: &TestRunOptions, hooks: &TestHooks) -> TestRun {
    let failed = |e: &str| TestRun { severity: Severity::Fail, passed: false, states: vec![], segments: vec![], error: Some(e.into()), ride: None, frames: None, brake_use: None, shimmy: None, time: None, planned_time: None, driven: None, distance: None, power: None, ended: None, line_check: None, aero_outside: None, first_planned: None };
    let Some(asm) = assemble_vehicle(p, geoms) else { return failed("The suspension geometry cannot be assembled.") };
    let asm = &asm;
    let mut segments = with_drift_plans(p, asm, segments.to_vec());
    let gt = grip_target(opts.plan.as_ref().map(|p| p.grip_target));
    let mut line_base = None; let mut line = None;
    if opts.plan.as_ref().is_some_and(|p| p.line) && !segments.is_empty() {
        let b = LineOptions { car_width: car_width_of(p, asm), lane_car: opts.lane_car_width.filter(|&w| w != 0.0), ..Default::default() };
        line = Some(planned_line(&segments, &b)); line_base = Some(b);
    }
    let ride_opts = RideOptions { handling: opts.handling, driver_speed: opts.handling && opts.driver_speed, lane_car_width: opts.lane_car_width.filter(|&w| w != 0.0), line: line.clone(), catch_slides: opts.catch_slides, edge_room: opts.edge_room, feet: opts.feet, slide_ease: opts.slide_ease, line_ease: opts.line_ease, ..Default::default() };
    let c = Setup::new(p, asm, opts, hooks);
    let has_line = line_base.is_some();
    let mut plan_ride = None; let mut ladder = None;
    if opts.plan.is_some() {
        let radii: Vec<f64> = segments.iter().filter(|s| !s.path.straight() && s.lat().is_none()).map(|s| s.radius).collect();
        if let Some(car) = plan_car_of(p, asm, gt, &radii) {
            let mut l = Ladder::new(&c, segments, car, gt, line_base, line, ride_opts.clone());
            if opts.ride { plan_ride = Some(l.drive()); } else { l.plan_only(); }
            segments = std::mem::take(&mut l.segments);
            ladder = Some(l);
        }
    }
    let no_tries: Vec<Try> = vec![]; let tries = ladder.as_ref().map_or(&no_tries, |l| &l.tries);
    let try_of = |i: usize| tries.get(i).map_or((PlanShape::Plan, gt), |t| t.way());

    let mut heat = BrakeHeat::new(p);
    let mut states: Vec<StateResult> = vec![]; let mut segs: Vec<SegmentResult> = vec![];
    let mut guess = None;
    for (i, seg) in segments.iter().enumerate() {
        let checks = rules_of(seg);
        let mut rs: Vec<StateResult> = if opts.plan.is_some() && seg.plan.is_some() { (*c.steady_of(i, seg)).clone() } else {
            segment_states(seg, i, 1.0, Some(c.dims)).into_iter().map(|st| { let r = eval_state(p, asm, st, &checks, guess, Some(seg), true); if r.pose.is_some() { guess = r.pose; } r }).collect()
        };
        let brake_temp = heat.fade(&mut rs, seg, &checks);
        heat.brake_use(&mut rs, brake_temp, &checks);
        let findings = dedupe(rs.iter().flat_map(|r| r.findings.clone()).collect());
        let severity = worst_severity(&findings);
        let mut res = SegmentResult {
            index: i, severity, passed: severity != Severity::Fail, impossible: findings.iter().any(|f| f.check == CheckId::BeyondGrip), findings,
            max_utilization: rs.iter().fold(-INF, |a, r| max(a, r.grip.as_ref().map_or(INF, |g| g.max_utilization))),
            steer: rs.iter().fold(None, |a: Option<SteerNeed>, x| match (a, x.steer) { (Some(a), Some(s)) => Some(if s.wheel_angle.abs() > a.wheel_angle.abs() { s } else { a }), (a, s) => a.or(s) }),
            speed_limit: None, lifted: None, driven_scale: None, ride_fail: false, technique: None, drift: seg.drift.as_ref().map(|d| d.text()), tire_temp: None, planned_time: None, driven: false, plan: None, approach: None, grip_target: None, push_from: None,
            line_variant: None, line_level: None, wider: false, corner_speed: None, crest_keep: None, line_tried: None, driven_quicker: false, time: None, brake_temp, power: None, capped: false, not_reached: false,
        };
        states.extend(rs);
        if opts.plan.is_none() && !res.passed && (opts.on_fail == OnFail::Lift || opts.speed_limits) {
            let limit = speed_limit_of(p, asm, seg, i, &checks);
            res.speed_limit = Some(limit);
            if opts.on_fail == OnFail::Lift && limit > 0.0 {
                let lifted: Vec<StateResult> = segment_states(seg, i, limit, Some(c.dims)).into_iter().map(|st| eval_state(p, asm, st, &checks, None, Some(seg), true)).collect();
                res.findings = dedupe(lifted.iter().flat_map(|r| r.findings.clone()).collect());
                res.lifted = Some(lifted);
                res.judge();
            }
        }
        segs.push(res);
    }
    let mut ride = None; let mut outside: Vec<String> = vec![]; let mut driven_times: Option<Vec<Option<f64>>> = None; let mut ended: Option<RideEnd> = None;
    if opts.ride {
        let lift = opts.plan.is_none() && opts.on_fail == OnFail::Lift;
        let mut scale: Vec<f64> = segs.iter().map(|s| match s.speed_limit { Some(l) if lift && s.lifted.is_some() && l > 0.0 => l, _ => 1.0 }).collect();
        let slowed = |scale: &[f64]| -> Vec<SegmentSpec> { segments.iter().zip(scale).map(|(s, &k)| if k < 1.0 { SegmentSpec { v0: s.v0 * k, v1: s.v1 * k, ..s.clone() } } else { s.clone() }).collect() };
        let ro = ladder.as_ref().map_or(&ride_opts, |l| &l.ride_opts);
        let mut rr = plan_ride.unwrap_or_else(|| c.ride(&slowed(&scale), ro, None));
        if lift {
            for _ in 0..6 {
                let mut changed = false;
                for (i, fs) in rr.findings.iter().enumerate() {
                    let rules = rules_of(&segments[i]);
                    let bad = slowing_for(&rules, fs).any(lift_helps) && (rr.ended.as_ref().is_some_and(|e| e.segment == i) || holding_for(&rules, fs).next().is_none());
                    if bad && scale[i] > 0.3 { scale[i] *= 0.88; changed = true; }
                }
                if !changed { break; }
                rr = c.ride(&slowed(&scale), ro, None);
            }
            for (s, &k) in segs.iter_mut().zip(&scale) { if k < 1.0 { s.driven_scale = Some(k); s.speed_limit = Some(min(s.speed_limit.unwrap_or(1.0), k)); } }
        }
        if opts.handling && opts.driver_speed && rr.error.is_none() { driven_times = Some(rr.times.clone()); }
        for (i, s) in segs.iter_mut().enumerate() {
            if let Some(t) = rr.technique.get(i).cloned().flatten().filter(|t| !t.is_empty()) { s.technique = Some(t); }
            if let Some(t) = rr.tire_temps.get(i).copied().flatten() { s.tire_temp = Some(t); }
            if rr.ended.as_ref().is_some_and(|e| i > e.segment) { s.not_reached = true; }
            let known: Vec<(CheckId, Vec<CornerId>)> = s.findings.iter().map(|f| (f.check, f.corners.clone().unwrap_or_default())).collect();
            let extra: Vec<Finding> = rr.findings.get(i).map_or(&[][..], |f| f).iter().filter(|f| !known.iter().any(|k| k.0 == f.check && k.1[..] == *f.corners.as_deref().unwrap_or(&[]))).cloned().collect();
            if extra.is_empty() { continue; }
            s.findings = dedupe(std::mem::take(&mut s.findings).into_iter().chain(extra).collect());
            let was = s.passed;
            s.judge();
            if was && !s.passed { s.ride_fail = true; }
        }
        ended = rr.ended; outside = rr.aero_outside;
        ride = Some(TestRide { frames: with_brake_temps(p, rr.frames), metrics: rr.metrics, error: rr.error });
    }
    let shimmy = shimmy_found(p, geoms, &segments, &mut segs);
    let (mut time, mut planned_time) = (None, 0.0);
    if opts.plan.is_some() && segments.iter().all(|s| s.plan.is_some()) {
        let mut total = 0.0;
        for i in 0..segs.len() {
            let sg = &segments[i]; let t = tries.get(i); let way = try_of(i); let sr = &mut segs[i];
            let pl = sg.plan.as_ref().unwrap();
            sr.plan = Some(pl.clone()); sr.approach = Some(way.0); sr.grip_target = Some(way.1);
            if let Some(t) = t {
                sr.capped = t.capped; sr.driven_quicker = t.o7; sr.wider = t.wider;
                if t.crest > 0 { sr.crest_keep = Some(CREST_KEEPS[t.crest.min(CREST_KEEPS.len()) - 1]); }
                sr.corner_speed = t.corner.filter(|&c| c < 1.0 - 1e-9);
            }
            if has_line {
                sr.line_variant = Some(ladder.as_ref().map_or(0, |l| l.variant));
                if let Some(t) = t { if t.line_level > 0 && !sr.not_reached { sr.line_level = Some(t.line_level); } if sr.severity == Severity::Fail { sr.line_tried = t.line_tried.filter(|&l| l > 0); } }
            }
            let from = t.and_then(|t| t.from).unwrap_or(0.0);
            if (way.1 < gt - 1e-9 || way.0 != PlanShape::Plan) && from > 0.5 && from < sg.distance - 0.5 { sr.push_from = Some(from); }
            let planned = plan_duration(pl);
            sr.planned_time = Some(planned);
            let driven = driven_times.as_ref().and_then(|d| d.get(i).copied().flatten());
            let took = driven.filter(|d| d.is_finite() && *d > 0.0).unwrap_or(planned);
            sr.time = Some(took); sr.driven = driven.is_some();
            total += took; planned_time += planned;
            let text = pace_text(i, &segments, tries, gt, sr, opts, ended.as_ref());
            let severity = rules_of(sg).or_base(CheckId::GripTarget).severity;
            if !text.is_empty() && severity != Severity::Pass {
                sr.findings = dedupe(std::mem::take(&mut sr.findings).into_iter().chain([Finding { check: CheckId::GripTarget, severity, text, corners: None, t: None }]).collect());
                sr.judge();
            }
        }
        time = Some(total);
    }
    let mut power = None;
    if let (Some(_), Some(l)) = (time, &ladder) {
        let targets: Vec<f64> = segs.iter().map(|s| s.grip_target.unwrap_or(gt)).collect();
        let (each, total) = power_use(&segments, &l.car, &targets, driven_radius(p, asm), if p.motors.is_empty() { p.powertrain.as_ref() } else { None });
        for (s, u) in segs.iter_mut().zip(each) { s.power = Some(u); }
        power = Some(total);
    }
    let frames = (opts.frames && !opts.ride).then(|| {
        let driven: Vec<SegmentSpec> = segments.iter().zip(&segs).map(|(sg, sr)| {
            if sr.plan.is_some() { return SegmentSpec { plan: sr.plan.clone(), ..sg.clone() }; }
            let k = if opts.on_fail == OnFail::Lift { sr.driven_scale.unwrap_or(match sr.speed_limit { Some(l) if sr.lifted.is_some() && l > 0.0 => l, _ => 1.0 }) } else { 1.0 };
            if k < 1.0 { SegmentSpec { v0: sg.v0 * k, v1: sg.v1 * k, ..sg.clone() } } else { sg.clone() }
        }).collect();
        playback_frames(p, asm, &driven, 10.0, 600.0)
    });
    for s in &states { if let Some(a) = s.raw.as_ref().and_then(|r| r.aero.as_ref()) { for k in &a.outside { if !outside.contains(k) { outside.push(k.clone()); } } } }
    let severity = if segs.iter().any(|s| s.findings.iter().any(|f| f.severity == Severity::Fail)) { Severity::Fail } else if segs.iter().any(|s| s.findings.iter().any(|f| f.severity == Severity::Warn)) { Severity::Warn } else { Severity::Pass };
    TestRun {
        severity, passed: severity != Severity::Fail, error: None, ride, frames, brake_use: heat.used, shimmy, time, planned_time: time.map(|_| planned_time), driven: time.map(|_| segs.iter().any(|s| s.driven)), distance: time.map(|_| segments.iter().fold(0.0, |a, s| a + s.distance)),
        power, ended, line_check: None, aero_outside: (!outside.is_empty()).then(|| AERO_ORDER.iter().filter(|k| outside.iter().any(|o| o == *k)).map(|k| k.to_string()).collect()), first_planned: ladder.as_ref().and_then(|l| l.first_planned), states, segments: segs,
    }
}
/// What the driver changed about the pace here, and why, in words.
fn pace_text(i: usize, segments: &[SegmentSpec], tries: &[Try], gt: f64, sr: &SegmentResult, opts: &TestRunOptions, ended: Option<&RideEnd>) -> String {
    let sg = &segments[i];
    let (target, passed) = (sr.grip_target.unwrap(), sr.passed);
    let pct = |x: f64| format!("{} %", num(round(x * 100.0)));
    let name = |k: usize| match segments[k].name.as_deref() { Some(n) if !n.is_empty() => format!("“{n}”"), _ => format!("segment {}", k + 1) };
    let stretch = sr.push_from.map_or(String::new(), |f| format!(" over its last {} m (from {} m in)", num(round(sg.distance - f)), num(round(f))));
    let none = Try::default(); let t = tries.get(i).unwrap_or(&none);
    let helpers: Vec<String> = tries.iter().enumerate().filter(|(_, x)| x.back_for == Some(i) && x.back_from.is_some_and(|b| x.target < b - 1e-9)).map(|x| name(x.0)).collect();
    let tried = if !helpers.is_empty() && passed { format!("; with {} before it slowed down too (slowing down here alone didn't cure it)", helpers.join(" and ")) }
        else if let Some(l) = t.lowest.filter(|&l| l < target - 1e-9) { format!("; slowing down more didn't help (tried down to {})", pct(l)) } else { String::new() };
    let mut text = String::new();
    if let Some(b) = t.back_for.filter(|_| target < gt - 1e-9) {
        text = format!("Slowed down here for {}: the driver's push lowered to {} of the grip (from {}){stretch} so the car goes into it in shape — slowing down in {} alone didn't cure it", name(b), pct(target), pct(t.back_from.unwrap_or(gt)), name(b));
    } else if target < gt - 1e-9 {
        let still = if passed { String::new() } else { format!("; even at {} it still fails there", pct(target)) };
        let ways: Vec<&str> = t.tried.iter().map(|&k| PLAN_SHAPES[k].label()).collect();
        let also = if sg.v0 < LAUNCH_SPEED { " (from a standstill only its own plan applies)".into() } else if !ways.is_empty() { format!(" (also tried: {})", ways.join("; ")) } else { " (a lower push planned quicker than the other ways)".into() };
        text = format!("Had to lower the driver's push to {} of the grip (from {}){stretch}: at {} it failed over time{also}{still}{tried}", pct(target), pct(gt), pct(gt));
    } else if !tried.is_empty() && !passed { text = format!("Slowing down doesn't cure it: it fails with the driver pushing to {} of the grip{tried}", pct(target)); }
    if let Some(bt) = t.back_tried.filter(|&b| b > 0 && t.back_failed && !passed) {
        text = format!("{}slowing down in the {} before it didn't help either", if text.is_empty() { String::new() } else { format!("{text}; ") }, if bt == 1 { "segment".into() } else { format!("{bt} segments") });
    }
    let rules = rules_of(sg);
    if opts.plan.as_ref().is_some_and(|p| p.ladder) && ended.is_none_or(|e| e.segment != i) {
        let by = distinct(holding_for(&rules, &sr.findings)); let why = distinct(slowing_for(&rules, &sr.findings));
        if !by.is_empty() && !why.is_empty() {
            let names = |ids: &[CheckId]| ids.iter().map(|c| c.label()).collect::<Vec<_>>().join(", ");
            text = format!("{}The driver kept the speed here (pushing to {} of the grip): {} failed, and the driver doesn't slow down to avoid that (its Slows tick), so it fails {} too", if text.is_empty() { String::new() } else { format!("{text}. ") }, pct(target), names(&by), names(&why));
        }
    }
    text
}
/// The front wheels knocked at the test's top speed, and a little below it.
fn shimmy_found(p: &VehicleProblem, geoms: &Geometries, segments: &[SegmentSpec], segs: &mut [SegmentResult]) -> Option<ShimmyFound> {
    if !p.shimmy.is_some_and(|s| s.check) || segments.is_empty() { return None; }
    let mut fastest = 0;
    for i in 0..segments.len() { if top_speed(&segments[i]) > top_speed(&segments[fastest]) { fastest = i; } }
    let top = top_speed(&segments[fastest]);
    for k in [1.0, 0.8, 0.6] {
        let u = top * k;
        if u < 3.0 { continue; }
        let (fresh, worn) = shimmy_kicks(p, u, Some(geoms))?;
        if !fresh.shimmies && !worn.shimmies { continue; }
        let severity = rules_of(&segments[fastest]).or_base(CheckId::Shimmy).severity;
        if severity != Severity::Pass {
            let s = &mut segs[fastest];
            let text = format!("Shimmy: knocked at {} km/h the front wheels keep wobbling {}", fixed(u * 3.6, 0), if fresh.shimmies { "even with new parts" } else { "with worn parts (free play, softer steering, weaker damper)" });
            s.findings = dedupe(std::mem::take(&mut s.findings).into_iter().chain([Finding { check: CheckId::Shimmy, severity, text, corners: None, t: None }]).collect());
            s.judge();
        }
        return Some(ShimmyFound { speed: u, worn: worn.shimmies, fresh: fresh.shimmies });
    }
    None
}
fn axle_braking(c: &Cor<StateCorner>) -> Ends<f64> { Ends { front: -(c.FL.brake_force + c.FR.brake_force), rear: -(c.RL.brake_force + c.RR.brake_force) } }
/// The rotors' heat from segment to segment, and the most the brakes were used.
struct BrakeHeat<'a> { p: &'a VehicleProblem, temp: Option<Ends<f64>>, used: Option<BrakeUse> }
impl<'a> BrakeHeat<'a> {
    fn new(p: &'a VehicleProblem) -> Self { BrakeHeat { p, temp: thermal(p).map(|t| Ends { front: t.start, rear: t.start }), used: None } }
    fn fade(&mut self, rs: &mut [StateResult], seg: &SegmentSpec, checks: &CheckProfile) -> Option<StartEnd> {
        let (th, limit, start) = (thermal(self.p)?, self.p.brake_limit.as_ref()?, self.temp?);
        let ok: Vec<Ends<f64>> = rs.iter().filter_map(|r| r.corners.as_ref()).map(axle_braking).collect();
        let mean = |f: fn(&Ends<f64>) -> f64| if ok.is_empty() { 0.0 } else { ok.iter().fold(0.0, |a, e| a + f(e)) / ok.len() as f64 };
        let force = Ends { front: mean(|e| e.front), rear: mean(|e| e.rear) };
        let t = match &seg.plan { Some(pl) if pl.s.len() > 1 => plan_duration(pl), _ => seg.distance / max(0.1, (seg.v0 + seg.v1) / 2.0) };
        let v = max(0.1, seg.distance / max(t, 1e-6));
        let end = brake_step(th, start, force, v, t);
        self.temp = Some(end);
        let peak = Ends { front: max(start.front, end.front), rear: max(start.rear, end.rear) };
        let factor = pad_factors(th, peak);
        for r in rs { let extra = fade_findings(r.raw.as_deref(), peak, factor, limit, checks); r.add(extra); }
        Some(StartEnd { start, end })
    }
    fn brake_use(&mut self, rs: &mut [StateResult], temps: Option<StartEnd>, checks: &CheckProfile) {
        let Some(l) = &self.p.brake_limit else { return };
        let factor = match (thermal(self.p), temps) { (Some(th), Some(t)) => pad_factors(th, Ends { front: max(t.start.front, t.end.front), rear: max(t.start.rear, t.end.rear) }), _ => Ends { front: 1.0, rear: 1.0 } };
        let used = self.used.get_or_insert_default();
        for r in rs {
            let Some(c) = &r.corners else { continue };
            let share_of = |d: f64, cap: f64, f: f64| if d > 1e-9 { if cap * f > 0.0 { d / (cap * f) } else { INF } } else { 0.0 };
            let d = axle_braking(c);
            let (uf, ur) = (share_of(d.front, l.front, factor.front), share_of(d.rear, l.rear, factor.rear));
            used.front = max(used.front, uf); used.rear = max(used.rear, ur);
            let share = max(uf, ur);
            let Some(b) = self.p.brake_detail.as_ref().filter(|_| share > 0.0) else { continue };
            let t = pedal_travel(&b.system, &b.detail, min(1.0, share));
            used.pedal = Some(max(used.pedal.unwrap_or(0.0), t.pedal)); used.stroke_use = Some(max(used.stroke_use.unwrap_or(0.0), t.stroke_use));
            r.add(pedal_findings(t.pedal, t.stroke_use, b.detail.max_pedal_travel, checks));
        }
    }
}
/// The brakes' heat counts only with the hydraulics modeled.
fn thermal(p: &VehicleProblem) -> Option<&BrakeThermal> { p.brake_limit.as_ref().and(p.brake_thermal.as_ref()) }
/// The rotors' temperature on every frame of a drive.
pub fn with_brake_temps(p: &VehicleProblem, frames: Vec<Arc<PlaybackFrame>>) -> Vec<Arc<PlaybackFrame>> {
    let Some(th) = thermal(p) else { return frames };
    if frames.is_empty() || frames.iter().all(|f| f.brake_temp.is_some()) { return frames; }
    let mut temp = Ends { front: th.start, rear: th.start };
    (0..frames.len()).map(|i| {
        let f = &frames[i];
        let out = PlaybackFrame { brake_temp: Some(temp), ..(**f).clone() };
        let dt = frames.get(i + 1).map_or(0.0, |n| max(0.0, n.t - f.t));
        let push = max(0.0, p.mass * G * (-f.ax - sin(f.grade)));
        let bias = min(1.0, max(0.0, bias_at(p.brake_bias, p.brake_bias_curve.as_ref(), push)));
        temp = brake_step(th, temp, Ends { front: push * bias, rear: push * (1.0 - bias) }, f.speed, dt);
        Arc::new(out)
    }).collect()
}
/// The test shown without a drive: steady states along it.
pub fn playback_frames(p: &VehicleProblem, asm: &Assembled, segments: &[SegmentSpec], hz: f64, max_frames: f64) -> Vec<Arc<PlaybackFrame>> {
    let dims = dims_of(p, asm); let ht = dims.half_track / 1000.0;
    let durations: Vec<f64> = segments.iter().map(|sg| { let v = (sg.v0 + sg.v1) / 2.0; if v > 0.0 { sg.distance / v } else { 0.0 } }).collect();
    let total = durations.iter().fold(0.0, |a, b| a + b);
    let dt = max(1.0 / hz, total / max_frames);
    let mut frames = vec![];
    let (mut x, mut y, mut z, mut heading, mut t0) = (0.0, 0.0, 0.0, 0.0, 0.0);
    let mut guess = None;
    let th = thermal(p); let mut temp = th.map(|t| Ends { front: t.start, rear: t.start });
    let mut spin = WheelSpin::new(segments.first().map_or(0.0, |s| s.v0));
    let push = powertrain_force(p, asm);
    let radius: [f64; 4] = std::array::from_fn(|k| (asm.chars[k].wheel_center.y - asm.chars[k].contact_point.y) / 1000.0);
    let mut last_t = 0.0;
    for (i, sg) in segments.iter().enumerate() {
        let dur = durations[i];
        if !(dur > 0.0) { continue; }
        let a = (sg.v1 - sg.v0) / dur;
        let checks = rules_of(sg);
        let (mut last_s, mut tt) = (0.0, 0.0);
        while tt < dur - 1e-9 {
            let s = sg.v0 * tt + 0.5 * a * tt * tt; let v = sg.v0 + a * tt; let ds = s - last_s;
            last_s = s;
            let curv = sg.curvature();
            heading += curv * ds; x += ds * cos(heading); y += ds * sin(heading);
            let grade = grade_along(sg, s);
            z += ds * sin(grade);
            let ay = segment_lat_g(sg, v); let ax = sg.long().unwrap_or(a / G);
            let wh = sg.road.as_ref().map_or([0.0; 4], |r| wheel_heights(r, s, dims.wheelbase / 1000.0, ht));
            let mut ground: CorOpt<f64> = Default::default();
            for k in 0..4 { let h = sg.bumps.as_ref().and_then(|b| b[k]).unwrap_or(0.0) + wh[k]; if h.abs() > 1e-6 { ground[k] = Some(h); } }
            let e = road_effective(ay, ax, grade, sg.bank, (v * v * vert_curvature(sg, Some(s))) / G);
            let st = RoadState { name: format!("{}@{}m", i + 1, fixed(s, 1)), segment: i, speed: v, ay, ax, lateral_g: e.lateral_g, braking_g: e.braking_g, accel_g: e.accel_g, gravity_scale: e.gravity_scale, ground_offset: ground, grade, bank: sg.bank, at: Some(s), rack: None, weight: None, checks: None };
            let mut r = eval_state(p, asm, st, &checks, guess, Some(sg), true);
            if r.pose.is_some() { guess = r.pose; }
            let mut brake_temp = None;
            if let (Some(th), Some(now), Some(limit)) = (th, temp, &p.brake_limit) {
                let force = r.corners.as_ref().map_or(Ends { front: 0.0, rear: 0.0 }, axle_braking);
                let extra = fade_findings(r.raw.as_deref(), now, pad_factors(th, now), limit, &checks);
                r.add(extra);
                brake_temp = Some(now);
                temp = Some(brake_step(th, now, force, v, min(dt, dur - tt)));
            }
            let step = t0 + tt - last_t;
            match (&r.corners, &r.grip) {
                (Some(c), Some(g)) => { let gs = wheel_ground_speeds(v, v * curv, ht); spin.step(step, &std::array::from_fn(|k| WheelMoment { ground: gs[k], radius: radius[k], grip: Some(g.corners[k]), load: c[k].tire_load, brake: c[k].brake_force }), push.as_deref()); }
                _ => spin.step(step, &std::array::from_fn(|k| WheelMoment { ground: v, radius: radius[k], grip: None, load: 1e3, brake: 0.0 }), None),
            }
            last_t = t0 + tt;
            frames.push(Arc::new(PlaybackFrame { switches: vec![], racks: None,
                t: t0 + tt, segment: i, s, speed: v, ay, ax, grade, bank: sg.bank, ground_offset: ground, pos: Xyz { x, y, z }, heading, rack: r.steer.map_or(0.0, |s| s.rack_used), severity: r.severity,
                utilization: Cor::from_fn(|k| r.grip.as_ref().map_or(f64::NAN, |g| g.corners[k].utilization)), tire_load: r.corners.map(|c| Cor::from_fn(|k| c[k].tire_load)),
                findings: r.findings.into_iter().filter(|f| f.severity != Severity::Pass).map(|f| f.text).collect(), brake_temp, tire_temp: None, wheel_rotation: Some(spin.snapshot()), ride: None, world: None, handling: None,
            }));
            tt += dt;
        }
        t0 += dur;
    }
    frames
}
