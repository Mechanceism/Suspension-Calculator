//! How the driver finds a pace the car can hold: it drives, and where a rule fails it slows down for that place
//! (or takes another way through it), then drives on from there.
use crate::assemble::Assembled;
use crate::checks::*;
use crate::jsm::*;
use crate::line::*;
use crate::plan::*;
use crate::plan_car::*;
use crate::problem::*;
use crate::ride::*;
use crate::ride_world::*;
use crate::segments::*;
use crate::surface::*;
use crate::test_run::{TestHooks, TestRunOptions};
use crate::tire::model::TireForceModel;
use crate::tire::thermal::grip_at_temperature;
use crate::v3::*;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::sync::Arc;

pub const CREST_KEEPS: [f64; 3] = [0.45, 0.6, 0.75];
pub const PLAN_SHAPES: [PlanShape; 4] = [PlanShape::BrakeIn, PlanShape::CoastIn, PlanShape::Hold, PlanShape::AccelIn];
/// The lines tried: least curvature, later apex, earlier apex, shorter (apex, weight on the distance).
pub const LINE_VARIANTS: [(f64, f64); 4] = [(0.0, 0.0), (0.5, 0.0), (-0.5, 0.0), (0.0, 0.02)];
pub const LINE_SHARES: [f64; 4] = [LINE_MARGIN_SHARE, 0.65, 0.8, 0.95];
pub const O11_WIDE_SHARE: f64 = 0.0;
pub const O11_STEP: f64 = 0.97;
pub const O11_STEPS: u32 = 5;
pub const VARIANT_SLACK: f64 = 1.04;
const LEARN_DRIVES: u32 = 2;
const O7_DRIVES: i32 = 12; const O7_LOST: f64 = 0.1; const O7_GAIN: f64 = 0.02; const O7_BEHIND: f64 = 0.15;
fn as_it_was(a: &SegmentDrive, b: &SegmentDrive) -> bool {
    let (a, b) = (&a.end, &b.end);
    [(a.u - b.u, 0.05), (a.v - b.v, 0.03), (a.yaw - b.yaw, 0.02), (a.e_y - b.e_y, 0.02), (a.e_psi - b.e_psi, 0.004), (a.roll - b.roll, 0.003), (a.steer - b.steer, 0.004)].iter().all(|x| x.0.abs() < x.1)
}

/// The fails that make the driver slow down.
pub fn slowing_for<'a>(rules: &'a CheckProfile, fs: &'a [Finding]) -> impl Iterator<Item = CheckId> + 'a { fs.iter().filter(|f| f.severity == Severity::Fail && slows_for(rules, f.check)).map(|f| f.check) }
/// The fails that keep the driver's speed.
pub fn holding_for<'a>(rules: &'a CheckProfile, fs: &'a [Finding]) -> impl Iterator<Item = CheckId> + 'a { fs.iter().filter(|f| f.severity == Severity::Fail && f.check.holds() && !slows_for(rules, f.check)).map(|f| f.check) }
pub fn distinct(it: impl Iterator<Item = CheckId>) -> Vec<CheckId> { let mut o = vec![]; for c in it { if !o.contains(&c) { o.push(c); } } o }
pub fn lift_helps(c: CheckId) -> bool { use CheckId::*; matches!(c, Understeer | Oversteer | PathError | Spin | OffCourse | WheelLift | Rollover | TrailerSway | NearLimit) }
fn line_helps(c: CheckId) -> bool { use CheckId::*; matches!(c, PathError | OffCourse | Spin | Oversteer | Understeer | SteerLimit) }

/// `toFixed` as a number: the same for two values exactly when their texts are.
fn rounded(x: f64, scale: f64, d: usize) -> i64 {
    let a = x.abs(); let p = a * scale; let f = p.floor(); let frac = p - f;
    let n = if (frac - 0.5).abs() > 1e-6 && p < 1e15 { (if frac > 0.5 { f + 1.0 } else { f }) as i64 } else { fixed(a, d).replace('.', "").parse().unwrap_or(i64::MAX) };
    if x < 0.0 { -n - 1 } else { n }
}
/// The plan as the ladder tells plans apart.
fn key_of(pl: &SegmentPlan) -> Vec<i64> {
    let k = pl.k.as_deref().unwrap_or(&[]);
    let mut o = Vec::with_capacity(pl.v.len() + k.len() + 1);
    o.extend(pl.v.iter().map(|&x| rounded(x, 100.0, 2)));
    if pl.k.is_some() { o.push(i64::MIN); o.extend(k.iter().map(|&x| rounded(x, 1e4, 4))); }
    o
}
pub fn plan_key(sg: &SegmentSpec) -> Vec<i64> { match &sg.plan { Some(pl) => key_of(pl), None => vec![i64::MIN, sg.v0.to_bits() as i64, sg.v1.to_bits() as i64] } }

/// A test's run: the built car, what's asked, and the states already solved.
pub struct Setup<'a> { pub p: &'a Arc<VehicleProblem>, pub asm: &'a Assembled, pub opts: &'a TestRunOptions, pub hooks: &'a TestHooks<'a>, pub dims: CarDims, pub steady: RefCell<HashMap<(usize, Vec<i64>), Arc<Vec<StateResult>>>>, late_ends: RefCell<Option<Vec<f64>>>, late_said: Cell<bool> }
pub fn rules_of(sg: &SegmentSpec) -> Arc<CheckProfile> { sg.checks.clone().unwrap_or_else(|| BASE.clone()) }
impl<'a> Setup<'a> {
    pub fn new(p: &'a Arc<VehicleProblem>, asm: &'a Assembled, opts: &'a TestRunOptions, hooks: &'a TestHooks<'a>) -> Setup<'a> { Setup { p, asm, opts, hooks, dims: dims_of(p, asm), steady: Default::default(), late_ends: RefCell::new(None), late_said: Cell::new(false) } }
    /// A planned segment's moments, solved.
    pub fn steady_of(&self, i: usize, sg: &SegmentSpec) -> Arc<Vec<StateResult>> {
        let key = (i, plan_key(sg));
        if let Some(r) = self.steady.borrow().get(&key) { return r.clone(); }
        let checks = rules_of(sg);
        let rs = Arc::new(segment_states(sg, i, 1.0, Some(self.dims)).into_iter().map(|st| eval_state(self.p, self.asm, st, &checks, None, Some(sg), true)).collect::<Vec<_>>());
        self.steady.borrow_mut().insert(key, rs.clone());
        rs
    }
    pub fn ride(&self, segs: &[SegmentSpec], o: &RideOptions, stop_when: Option<&mut dyn FnMut(usize, &[Finding], Option<&SegmentDrive>) -> bool>) -> RideRun {
        let mut frame = |f: &Arc<PlaybackFrame>, i: usize| {
            if let Some(g) = self.hooks.on_frame { g(f, i); }
            if let Some(late) = self.hooks.on_late {
                if !self.late_said.get() && f.segment > 0 && self.late_ends.borrow().as_ref().is_some_and(|e| f.t > e[f.segment - 1]) { self.late_said.set(true); late(); }
            }
        };
        let told = self.hooks.on_frame.is_some() || self.hooks.on_late.is_some();
        ride_world(self.p, self.asm, segs, o, &mut RideHooks { on_frame: if told { Some(&mut frame) } else { None }, stop_when: match stop_when { Some(s) => Some(s), None => None } })
    }
}

/// How a segment is driven so far, and what was tried for it.
#[derive(Clone, Debug, Default)]
pub struct Try {
    /** -1: brake before; else one of the other shapes. */ pub shape: i32, pub target: f64, lowered: bool, fail_at: Option<f64>, pass_at: Option<f64>, ups: u32,
    pub capped: bool, cap_tried: bool,
    why: Option<String>, why_since: Option<f64>, same: u32, done: bool, lowerings: u32, pub lowest: Option<f64>,
    pub back_for: Option<usize>, pub back_from: Option<f64>, back_lowerings: u32, back_done: bool, pub back_tried: Option<usize>, pub back_failed: bool, back_reopened: bool, back_reset: bool,
    pub line_level: usize, prior: Option<Box<Try>>, line_done: bool, pub line_tried: Option<usize>,
    pub o7: bool, pub wider: bool, pub corner: Option<f64>, corner_steps: u32, o11_done: bool, wider_tried: bool, o11_keep: Option<(bool, Option<f64>)>,
    pub crest: usize, pub from: Option<f64>, at: Option<f64>, widened: u32, pub tried: Vec<usize>, from_back: Option<f64>, low_end: Option<(f64, f64)>,
}
impl Try { pub fn way(&self) -> (PlanShape, f64) { (if self.shape < 0 { PlanShape::Plan } else { PLAN_SHAPES[self.shape as usize] }, self.target) } }
#[derive(Clone, Copy, PartialEq)]
enum Way { Cap, Shape(usize), Lower }

pub struct Ladder<'a> {
    c: &'a Setup<'a>, base: Vec<SegmentSpec>, pub segments: Vec<SegmentSpec>, pub car: PlanCar, pub tries: Vec<Try>, initial: Vec<Try>, pub grip_target: f64, grip_only: bool,
    wheels_down: Vec<bool>, seg_start: Vec<f64>, pub line_base: Option<LineOptions>, line: Option<Arc<PlannedLine>>, pub ride_opts: RideOptions, pub variant: usize, pub first_planned: Option<f64>,
    feel: Vec<f64>, wind: Option<((f64, f64), SurfaceMap)>, wind_known: bool, soak: f64, back_limit: usize,
}
impl<'a> Ladder<'a> {
    pub fn new(c: &'a Setup<'a>, base: Vec<SegmentSpec>, car: PlanCar, grip_target: f64, line_base: Option<LineOptions>, line: Option<Arc<PlannedLine>>, ride_opts: RideOptions) -> Ladder<'a> {
        let plan = c.opts.plan.as_ref().unwrap();
        let wheels_down = base.iter().map(|sg| { let r = rules_of(sg); let a = r.or_base(CheckId::Airborne); a.severity != Severity::Pass && a.threshold.unwrap_or(3.0) >= 3.0 && slows_for(&r, CheckId::Airborne) }).collect();
        let tries: Vec<Try> = (0..base.len()).map(|i| {
            let Some(s0) = plan.start.as_ref().and_then(|s| s.get(i)).and_then(|s| s.as_ref()).filter(|s| s.target > 0.0) else { return Try { shape: -1, target: grip_target, ..Default::default() } };
            let target = min(grip_target, max(0.2, s0.target));
            Try { shape: PLAN_SHAPES.iter().position(|&s| s == s0.shape).map_or(-1, |k| k as i32), target, lowered: target < grip_target - 1e-9, capped: s0.capped, cap_tried: s0.capped, from: s0.from.filter(|&f| f > 0.0), line_level: s0.line_level.unwrap_or(0),
                wider: s0.wider, corner: s0.corner.filter(|&c| c < 1.0), crest: s0.crest.unwrap_or(0), ..Default::default() }
        }).collect();
        let mut at = 0.0;
        let seg_start = base.iter().map(|sg| { let s = at; at += sg.distance; s }).collect();
        let op_temp = match &c.asm.corners[0].tire.model { TireForceModel::Gas { conditions, .. } => conditions.operating_temperature, _ => 20.0 };
        let soak = base.first().and_then(|s| s.weather.as_ref()).and_then(|w| w.air).unwrap_or(op_temp);
        let wind = c.p.aero.as_ref().and_then(|a| a.wind).filter(|w| c.opts.ride && hypot2(w[0], w[1]) > 1e-6).map(|w| ((w[0], w[1]), surface_map(&base)));
        let mut l = Ladder { c, segments: base.clone(), car, initial: tries.clone(), tries, grip_target, grip_only: plan.grip_only, wheels_down, seg_start, line_base, line, ride_opts, variant: 0, first_planned: None, feel: vec![], wind, wind_known: false, soak, back_limit: max(0.0, round(plan.back.unwrap_or(2.0))) as usize, base };
        l.feel = vec![l.feel_at(None); l.base.len()];
        if l.line_base.is_some() {
            let given = plan.start.as_ref().and_then(|s| s.iter().flatten().find_map(|x| x.line_variant));
            if let Some(v) = given.filter(|&v| v < LINE_VARIANTS.len()) { l.variant = v; } else {
                let (mut best, mut pick) = (INF, 0);
                for k in 0..LINE_VARIANTS.len() { l.variant = k; let tm = l.planned().1; if tm < best - 1e-6 { best = tm; pick = k; } }
                l.variant = pick;
                l.first_planned = Some(best);
                if c.hooks.on_late.is_some() && pick > 0 { let mut acc = 0.0; *c.late_ends.borrow_mut() = Some(l.planned().0.iter().map(|pl| { acc += plan_duration(pl) * VARIANT_SLACK; acc }).collect()); }
                if let Some(f) = c.hooks.on_line { f(pick); }
            }
        }
        l
    }
    fn feel_at(&self, t: Option<&TireTemps>) -> f64 {
        if !self.c.opts.ride { return 1.0; }
        let p = self.c.p;
        let ax = |ids: [usize; 2]| ids.iter().fold(0.0, |a, &k| a + grip_at_temperature(p.tire_compound_corners[k].or(*p.tire_compound.at(is_front(k))), t.map_or(self.soak, |t| t[k].tread))) / 2.0;
        round(min(ax([FL, FR]), ax([RL, RR])) * 50.0) / 50.0
    }
    /// What the drive showed of the tires' warmth and the wind; whether that changes the plan.
    fn learn(&mut self, r: &RideRun) -> bool {
        let get = |v: &[Option<TireTemps>], i: usize| v.get(i).copied().flatten();
        let next: Vec<f64> = (0..self.base.len()).map(|i| self.feel_at(get(&r.tire_start, i).or_else(|| if i > 0 { get(&r.tire_temps, i - 1) } else { None }).as_ref())).collect();
        let changed = next.iter().zip(&self.feel).any(|(a, b)| a != b) || (self.wind.is_some() && !self.wind_known);
        self.feel = next; self.wind_known = true;
        changed
    }
    fn line_now(&mut self) {
        let Some(b) = &self.line_base else { return };
        let shares = self.tries.iter().map(|t| Some(if t.line_level == 0 && t.wider { O11_WIDE_SHARE } else { LINE_SHARES[t.line_level.min(LINE_SHARES.len() - 1)] })).collect();
        let (apex, dist_weight) = LINE_VARIANTS[self.variant];
        self.line = Some(planned_line(&self.base, &LineOptions { apex, dist_weight, shares, ..b.clone() }));
        self.ride_opts.line = self.line.clone();
    }
    fn planned(&mut self) -> (Vec<SegmentPlan>, f64) {
        self.line_now();
        let (targets, shapes): (Vec<f64>, Vec<PlanShape>) = self.tries.iter().map(|t| { let w = t.way(); (w.1, w.0) }).unzip();
        let line = self.line.clone();
        let at = |i: usize, s: f64| { let q = line_at(line.as_ref().unwrap(), self.seg_start[i] + s); (q.k, q.stretch) };
        let wind = self.wind.as_ref().filter(|_| self.wind_known);
        let head = |i: usize, s: f64| { let (w, m) = wind.unwrap(); let c = center_on(m, i, s); -(w.0 * cos(c.2) + w.1 * sin(c.2)) };
        let aims = self.base.iter().map(|sg| sg.drift.as_ref().and_then(|d| d.aim()).map(|a| sq(a.v) / sg.radius)).collect::<Vec<_>>();
        plan_speeds(&self.base, &self.car, &targets, &shapes, &PlanOptions {
            grip_only: self.grip_only.then(|| self.tries.iter().map(|t| t.capped).collect()), wheels_down: self.wheels_down.clone(),
            crest_keep: self.tries.iter().map(|t| Some(if t.crest > 0 { CREST_KEEPS[t.crest.min(CREST_KEEPS.len()) - 1] } else { 0.3 })).collect(),
            from: self.tries.iter().map(|t| t.from.unwrap_or(0.0)).collect(), base: Some(self.grip_target), line: if line.is_some() { Some(&at) } else { None },
            corner: if self.tries.iter().any(|t| t.corner.is_some_and(|c| c < 1.0)) { self.tries.iter().map(|t| t.corner.unwrap_or(1.0)).collect() } else { vec![] },
            drift: if aims.iter().any(|a| a.is_some()) { aims } else { vec![] }, grip_feel: if self.feel.iter().any(|&f| f < 1.0) { self.feel.clone() } else { vec![] }, headwind: if wind.is_some() { Some(&head) } else { None },
        })
    }
    fn build(&mut self) -> Vec<SegmentSpec> { let pl = self.planned().0; self.base.iter().zip(pl).map(|(sg, p)| SegmentSpec { plan: Some(Arc::new(p)), ..sg.clone() }).collect() }
    fn plan_for(&mut self, i: usize) -> SegmentPlan { self.planned().0.swap_remove(i) }
    fn key_now(&mut self, i: usize) -> Vec<i64> { key_of(&self.plan_for(i)) }
    fn steady(&self, i: usize) -> Arc<Vec<StateResult>> { self.c.steady_of(i, &self.segments[i]) }
    /// Whether the driver has to slow down for what was found here.
    fn slower(&self, i: usize, fs: &[Finding], ended: bool) -> bool {
        let rules = rules_of(&self.base[i]);
        (slowing_for(&rules, fs).next().is_some() || self.steady(i).iter().any(|r| slowing_for(&rules, &r.findings).next().is_some())) && (ended || holding_for(&rules, fs).next().is_none())
    }
    fn stretch_from(&self, i: usize, at: f64) -> f64 {
        let sg = &self.segments[i];
        let v = sg.plan.as_ref().map_or(max(sg.v0, sg.v1), |p| plan_at(p, at).0);
        let from = at - max(5.0, v * 1.0);
        if from < 5.0 { 0.0 } else { min(from, max(0.0, sg.distance - 5.0)) }
    }
    fn lower_target(&self, i: usize) -> f64 {
        let (sg, t) = (&self.segments[i], &self.tries[i]);
        let v_at = match (&sg.plan, t.at) { (Some(p), Some(at)) if t.lowerings == 0 && t.back_for.is_none() => plan_at(p, at).0, _ => f64::NAN };
        let two = [sg.v0, sg.v1];
        let v_low = if v_at > 0.5 { v_at } else { sg.plan.as_ref().map_or(&two[..], |p| &p.v).iter().filter(|&&x| x > 0.5).fold(INF, |a, &b| min(a, b)) };
        let k = if sg.path.straight() { 0.0 } else if let Some(k) = sg.plan.as_ref().and_then(|p| p.k.as_ref()) { k.iter().fold(0.0, |a, x| max(a, x.abs())) } else { 1.0 / max(sg.radius, 0.1) };
        let for_speed = if k > 0.0 && v_low.is_finite() { (sq(0.85 * v_low) * k) / (G * min(self.car.mu_front, self.car.mu_rear)) } else { t.target * 0.8 };
        max(0.2, min(t.target * 0.85, for_speed))
    }
    /// The quickest of the ways not tried here yet.
    fn pick_way(&mut self, i: usize) -> Option<Way> {
        let now = plan_key(&self.segments[i]);
        let keep = self.tries[i].clone();
        let mut ways: Vec<(Way, f64)> = vec![];
        let mut list: Vec<(Way, bool, i32, f64)> = vec![];
        if self.grip_only && !keep.cap_tried { list.push((Way::Cap, true, -1, keep.target)); }
        for k in 0..PLAN_SHAPES.len() { if !keep.tried.contains(&k) { list.push((Way::Shape(k), false, k as i32, keep.target)); } }
        let lower = if keep.low_end.is_none() && keep.target > 0.2 + 1e-9 { self.lower_target(i) } else { keep.target };
        if lower < keep.target - 1e-9 { list.push((Way::Lower, false, -1, lower)); }
        for (way, capped, shape, target) in list {
            let t = &mut self.tries[i]; t.capped = capped; t.shape = shape; t.target = target;
            let pl = self.planned();
            if key_of(&pl.0[i]) != now { ways.push((way, pl.1)); }
            let t = &mut self.tries[i]; t.capped = keep.capped; t.shape = keep.shape; t.target = keep.target;
        }
        let best = ways.into_iter().reduce(|b, w| if w.1 < b.1 - 1e-6 { w } else { b })?.0;
        let t = &mut self.tries[i];
        match best {
            Way::Cap => { t.cap_tried = true; t.capped = true; t.shape = -1; }
            Way::Shape(k) => { t.capped = false; t.shape = k as i32; t.tried.push(k); }
            Way::Lower => {}
        }
        Some(best)
    }
    fn turn_v(&mut self, i: usize) -> f64 { let from = self.tries[i].from.unwrap_or(0.0); let pl = self.plan_for(i); pl.s.iter().zip(&pl.v).filter(|x| *x.0 >= from - 1e-9).fold(INF, |m, x| min(m, *x.1)) }
    /// A segment that fails gets its next way through; false when there is none left.
    fn climb(&mut self, i: usize, fs: &[Finding], at: Option<f64>) -> bool {
        let gt = self.grip_target;
        let t = &mut self.tries[i];
        if t.done { return false; }
        if let Some(pass) = t.pass_at.take() { t.fail_at = Some(t.target); t.target = pass; return true; }
        if self.wheels_down[i] && fs.iter().any(|f| f.severity == Severity::Fail && matches!(f.check, CheckId::Bottoming | CheckId::Airborne)) {
            let now = plan_key(&self.segments[i]);
            while self.tries[i].crest < CREST_KEEPS.len() { self.tries[i].crest += 1; if self.key_now(i) != now { return true; } }
        }
        if at.is_some() { self.tries[i].at = at; }
        match (self.tries[i].from, at) {
            (None, _) => self.tries[i].from = Some(at.map_or(0.0, |a| self.stretch_from(i, a))),
            (Some(from), Some(a)) if from > 0.0 && a < from - 1.0 && { let t = &self.tries[i]; t.target < gt - 1e-9 || t.shape >= 0 || t.capped } => {
                let now = plan_key(&self.segments[i]);
                let wide = min(from, self.stretch_from(i, a));
                let t = &mut self.tries[i];
                t.widened += 1;
                t.from = Some(if t.widened >= 3 { 0.0 } else { wide });
                if self.key_now(i) != now { return true; }
            }
            _ => {}
        }
        let t = &self.tries[i];
        if self.grip_only && self.c.opts.plan.as_ref().unwrap().o11 && !t.o11_done && !t.lowered && t.shape < 0 && t.low_end.is_none() && self.wider_or_slower(i) { return true; }
        if !self.tries[i].lowered {
            let way = self.pick_way(i);
            if matches!(way, Some(Way::Cap | Way::Shape(_))) { return true; }
            let t = &mut self.tries[i];
            if let (None, Some(low)) = (way, t.low_end) { t.target = low.0; t.lowest = Some(low.1); t.shape = -1; t.capped = false; t.lowered = t.target < gt - 1e-9; t.done = true; return true; }
        }
        let rules = rules_of(&self.base[i]); let st = self.steady(i);
        let mut names: Vec<&str> = distinct(slowing_for(&rules, fs).chain(st.iter().flat_map(|r| slowing_for(&rules, &r.findings)))).into_iter().map(|c| c.name()).collect();
        names.sort();
        let why = names.join(",");
        let t = &mut self.tries[i];
        if t.why.as_ref() != Some(&why) { t.why = Some(why); t.why_since = Some(t.target); t.same = 0; } else { t.same += 1; }
        if t.same >= 2 || t.lowerings >= 4 || t.target <= 0.2 + 1e-9 {
            let (end, driven) = (t.why_since.unwrap_or(t.target), t.target);
            if t.low_end.is_none() {
                t.low_end = Some((end, driven));
                t.target = gt; t.lowered = false; t.shape = -1; t.capped = false; t.fail_at = None; t.pass_at = None; t.why = None; t.why_since = None; t.same = 0; t.lowerings = 0; t.ups = 0;
                if matches!(self.pick_way(i), Some(Way::Cap | Way::Shape(_))) { return true; }
            }
            let t = &mut self.tries[i];
            let low = t.low_end.unwrap();
            t.done = true; t.lowest = Some(low.1); t.target = low.0; t.shape = -1; t.capped = false; t.lowered = t.target < gt - 1e-9;
            return (t.target - driven).abs() > 1e-9;
        }
        let next = self.lower_target(i);
        let t = &mut self.tries[i];
        t.shape = -1; t.lowered = true; t.fail_at = Some(t.target); t.lowerings += 1; t.target = next;
        true
    }
    /// First the turn's own speed: a wider line at the same speed, then the turn a little slower.
    fn wider_or_slower(&mut self, i: usize) -> bool {
        let now = plan_key(&self.segments[i]);
        let t = &mut self.tries[i];
        if t.capped { t.capped = false; if let Some(k) = t.o11_keep.take() { t.wider = k.0; t.corner = k.1; } }
        if !t.wider_tried && self.line_base.is_some() && t.line_level == 0 {
            t.wider_tried = true;
            let keep = t.corner;
            let pre = self.key_now(i); let was = self.turn_v(i);
            self.tries[i].wider = true;
            let wide = self.turn_v(i);
            if wide > was + 1e-3 { self.tries[i].corner = Some(keep.unwrap_or(1.0) * (was / wide)); }
            let k = self.key_now(i);
            if k != pre && k != now { return true; }
            self.tries[i].wider = false; self.tries[i].corner = keep;
        }
        if self.tries[i].corner_steps < O11_STEPS {
            let keep = self.tries[i].corner; let pre = self.key_now(i);
            self.tries[i].corner = Some(keep.unwrap_or(1.0) * O11_STEP);
            if self.key_now(i) != pre {
                let mut cap_t = INF;
                let t = &mut self.tries[i];
                if !t.cap_tried {
                    let (w, c) = (t.wider, t.corner);
                    t.capped = true; t.wider = false; t.corner = None;
                    cap_t = plan_duration(&self.plan_for(i));
                    let t = &mut self.tries[i]; t.capped = false; t.wider = w; t.corner = c;
                }
                if plan_duration(&self.plan_for(i)) <= cap_t + 1e-9 { self.tries[i].corner_steps += 1; return true; }
                let t = &mut self.tries[i];
                t.o11_keep = Some((t.wider, keep)); t.wider = false; t.corner = None;
                return false;
            }
        }
        let t = &mut self.tries[i]; t.o11_done = true; t.wider = false; t.corner = None;
        false
    }
    fn can_raise(&self, i: usize, passes: Option<&dyn Fn(usize) -> bool>) -> bool {
        let t = &self.tries[i];
        if !(t.lowered && t.fail_at.is_some_and(|f| f - t.target > 0.02) && t.ups < 4) { return false; }
        t.back_for.is_none_or(|b| passes.is_some_and(|p| p(b)))
    }
    fn raise(&mut self, i: usize) { let t = &mut self.tries[i]; t.pass_at = Some(t.target); t.target = (t.target + t.fail_at.unwrap()) / 2.0; t.ups += 1; }
    /// `f` started again as it was at first, keeping what the segments around it were asked.
    fn afresh(&self, f: usize) -> Try {
        let tf = &self.tries[f];
        let mut n = Try { back_reset: true, ..self.initial[f].clone() };
        if tf.line_level > 0 { n.line_level = tf.line_level; n.prior = tf.prior.clone(); }
        if tf.back_for.is_some() { n.back_for = tf.back_for; n.back_from = tf.back_from; n.back_lowerings = tf.back_lowerings; n.back_done = tf.back_done; n.from_back = tf.from_back; }
        n
    }
    /// Slowing down in the segments before `f`, for it.
    fn climb_back(&mut self, f: usize) -> bool {
        for j in (f.saturating_sub(self.back_limit)..f).rev() {
            let t = &mut self.tries[j];
            if t.back_done && t.back_for == Some(f) { continue; }
            if t.back_for == Some(f) { if let Some(pass) = t.pass_at.take() { t.fail_at = Some(t.target); t.target = pass; t.ups = 4; return true; } }
            if t.back_for != Some(f) {
                t.back_for = Some(f); t.back_from = Some(t.target); t.back_lowerings = 0; t.back_done = false; t.ups = 0; t.pass_at = None; t.from_back = t.from;
                let end = self.stretch_from(j, self.segments[j].distance);
                let t = &mut self.tries[j];
                t.from = Some(if t.target < self.grip_target - 1e-9 { min(t.from.unwrap_or(0.0), end) } else { end });
            } else if t.back_lowerings >= 1 && t.from.unwrap_or(0.0) > 0.0 { let from = t.from.unwrap(); t.from = Some(if from > 10.0 { from / 2.0 } else { 0.0 }); }
            let t = &mut self.tries[j];
            if t.back_lowerings >= 4 || t.target <= 0.2 + 1e-9 { t.back_done = true; continue; }
            t.fail_at = Some(t.target);
            let next = self.lower_target(j);
            let t = &mut self.tries[j];
            t.target = next; t.shape = -1; t.lowered = true; t.back_lowerings += 1;
            let tf = &mut self.tries[f];
            tf.back_tried = Some(tf.back_tried.unwrap_or(0).max(f - j));
            if tf.back_reset {
                let (tried, reopened) = (tf.back_tried, tf.back_reopened);
                let mut n = self.afresh(f); n.back_tried = tried; if reopened { n.back_reopened = true; }
                self.tries[f] = n;
                return true;
            }
            tf.done = false; tf.ups = 0; tf.pass_at = None; tf.fail_at = Some(self.grip_target); tf.same = 0;
            return true;
        }
        false
    }
    /// The segments before it go back to how they were.
    fn give_up_back(&mut self, f: usize) -> bool {
        let reset = !self.tries[f].back_reset;
        let mut changed = false;
        for pass in [true, false] {
            if pass && !reset { continue; }
            for j in (f.saturating_sub(self.back_limit)..f).rev() {
                let gt = self.grip_target; let t = &mut self.tries[j];
                if t.back_for != Some(f) { continue; }
                let Some(from) = t.back_from else { continue };
                t.target = from; t.lowered = from < gt - 1e-9; t.shape = -1; t.from = t.from_back; t.fail_at = None; t.pass_at = None; t.back_for = None; t.back_from = None;
                if pass { t.ups = 0; t.back_lowerings = 0; t.back_done = false; } else { t.ups = 4; }
                changed = true;
            }
            if pass && changed { self.tries[f] = self.afresh(f); return true; }
        }
        if changed { let t = &mut self.tries[f]; t.back_failed = true; t.done = true; }
        changed
    }
    /// A line further from the edges here; when none helps, the best without it.
    fn gentler_line(&mut self, k: usize, fs: &[Finding]) -> bool {
        let t = &self.tries[k];
        if self.line_base.is_none() || t.line_done { return false; }
        if t.line_level < LINE_SHARES.len() - 1 && fs.iter().any(|f| f.severity == Severity::Fail && line_helps(f.check)) {
            let mut end = t.clone();
            let prior = end.prior.take().unwrap_or_else(|| Box::new(end.clone()));
            self.tries[k] = Try { done: true, back_failed: true, line_level: end.line_level + 1, prior: Some(prior), ..end };
            return true;
        }
        let level = t.line_level;
        self.tries[k].line_done = true;
        if let Some(p) = self.tries[k].prior.take() { self.tries[k] = Try { line_done: true, line_tried: Some(level), ..*p }; return true; }
        false
    }
    fn differs_from(&self, before: &[SegmentSpec]) -> Option<usize> { (0..self.segments.len()).find(|&k| plan_key(&self.segments[k]) != plan_key(&before[k])) }

    /// Without a drive: only the steady states judge.
    pub fn plan_only(&mut self) {
        self.segments = self.build();
        if !self.c.opts.plan.as_ref().unwrap().ladder { return; }
        for _ in 0..=PLAN_SHAPES.len() + 12 {
            let mut changed = false;
            for i in 0..self.segments.len() { if self.slower(i, &[], false) && self.climb(i, &[], None) { changed = true; } }
            if !changed { break; }
            self.segments = self.build();
        }
    }
    fn trouble_at(&self, k: usize, run: &RideRun) -> Option<f64> {
        let rules = rules_of(&self.base[k]);
        if self.steady(k).iter().any(|r| slowing_for(&rules, &r.findings).next().is_some()) { return None; }
        let fs = run.findings.get(k).map_or(&[][..], |f| f);
        let timed = |f: &&Finding| f.t.is_some_and(|t| t.is_finite());
        let end = run.ended.as_ref().filter(|e| e.segment == k).map_or(INF, |e| e.t);
        let t_fail = fs.iter().filter(timed).filter(|f| f.severity == Severity::Fail && slows_for(&rules, f.check)).fold(end, |a, f| min(a, f.t.unwrap()));
        if !t_fail.is_finite() { return None; }
        let t0 = fs.iter().filter(timed).filter(|f| f.severity != Severity::Pass && f.t.unwrap() <= t_fail && lift_helps(f.check)).fold(t_fail, |a, f| min(a, f.t.unwrap()));
        run.frames.iter().find(|x| x.segment == k && x.t >= t0 - 1e-9).map(|f| max(0.0, f.s))
    }
    /// The drives until every segment passes or nothing more helps.
    pub fn drive(&mut self) -> RideRun {
        self.segments = self.build();
        let c = self.c; let ladder = c.opts.plan.as_ref().unwrap().ladder; let gt = self.grip_target;
        let n = self.segments.len();
        // Where a failing segment still has something to try, the drive stops there and that is tried first.
        let go = |l: &Ladder, o: RideOptions, stop: bool| -> RideRun {
            let mut when = |k: usize, fs: &[Finding], _: Option<&SegmentDrive>| if l.slower(k, fs, false) { let t = &l.tries[k]; (!t.done && (t.pass_at.is_some() || t.target > 0.2 + 1e-9)) || (l.back_limit > 0 && k > 0 && !t.back_failed) } else { l.can_raise(k, None) };
            c.ride(&l.segments, &o, if stop { Some(&mut when) } else { None })
        };
        let mut run = go(self, self.ride_opts.clone(), ladder);
        let frame_dt = run.frame_dt;
        let mut valid = run.last.map_or(n, |l| l + 1);
        let ended_in = |r: &RideRun, k: usize| r.ended.as_ref().is_some_and(|e| e.segment == k);
        let found = |r: &RideRun, k: usize| r.findings.get(k).cloned().unwrap_or_default();
        // Driven on from a segment's start where the last drive was there.
        let on_from = |l: &Ladder, run: &RideRun, from: usize, stop: bool, stop_after: Option<usize>| -> RideRun {
            let cp = if from > 0 { run.checkpoints.get(from).cloned().flatten() } else { None };
            let resumed = cp.is_some();
            let part = go(l, RideOptions { resume: cp, frame_dt, stop_after, ..l.ride_opts.clone() }, stop);
            if resumed { join_ride(run, part, from) } else { part }
        };
        let mut learned = 0;
        let mut guard = 0;
        while ladder && guard < 40 * n {
            guard += 1;
            let mut hit = None;
            for k in 0..valid {
                let fs = found(&run, k);
                if self.slower(k, &fs, ended_in(&run, k)) {
                    let at = self.trouble_at(k, &run);
                    if self.climb(k, &fs, at) { hit = Some(k); break; }
                    if !self.tries[k].back_failed {
                        if self.climb_back(k) || self.give_up_back(k) { hit = Some(k); break; }
                        self.tries[k].back_failed = true;
                    }
                    if self.gentler_line(k, &fs) { hit = Some(k); break; }
                } else {
                    let t = &mut self.tries[k];
                    if t.back_tried.is_some() && !t.back_reopened && t.target < gt - 0.02 { t.back_reopened = true; t.done = false; t.fail_at = Some(gt); t.ups = 0; t.pass_at = None; }
                    let passes = |f: usize| valid > f && !self.slower(f, &found(&run, f), ended_in(&run, f));
                    if self.can_raise(k, Some(&passes)) { self.raise(k); hit = Some(k); break; }
                }
            }
            let Some(i) = hit else {
                if run.ended.is_some() { break; }
                let mut from = valid;
                if valid >= n {
                    if learned >= LEARN_DRIVES || !self.learn(&run) { break; }
                    learned += 1;
                    let next = self.build();
                    let before = std::mem::replace(&mut self.segments, next);
                    match self.differs_from(&before) { Some(k) => from = k, None => break }
                }
                run = on_from(self, &run, from, true, None);
                valid = run.last.map_or(n, |l| l + 1);
                continue;
            };
            let next = self.build();
            let before = std::mem::replace(&mut self.segments, next);
            let Some(from) = self.differs_from(&before) else { continue };
            run = on_from(self, &run, from.min(i), false, Some(i));
            valid = i + 1;
        }
        if valid < n && run.ended.is_none() { run = go(self, RideOptions { frame_dt, ..self.ride_opts.clone() }, false); }
        if ladder && c.opts.driver_speed && run.ended.is_none() && valid >= n { run = self.quicker(run, frame_dt); }
        run
    }
    /// Where a passing segment loses time against its plan, a little less push may drive quicker.
    fn quicker(&mut self, mut run: RideRun, frame_dt: Option<f64>) -> RideRun {
        let c = self.c; let n = self.segments.len();
        let driven = |r: &RideRun| r.times.iter().fold(0.0, |a, x| a + x.unwrap_or(INF));
        let failing = |l: &Ladder, r: &RideRun| -> Vec<bool> { (0..n).map(|k| { let fs = r.findings.get(k).map_or(&[][..], |f| f); l.slower(k, fs, false) || fs.iter().any(|f| f.severity == Severity::Fail) }).collect() };
        let mut budget = O7_DRIVES;
        let mut tried = vec![false; n];
        while budget > 0 {
            let (mut pick, mut most) = (None, O7_LOST);
            for k in 0..n {
                let (sg, t) = (&self.segments[k], &self.tries[k]);
                let fs = run.findings.get(k).map_or(&[][..], |f| f);
                let (Some(pl), Some(dt)) = (&sg.plan, run.times.get(k).copied().flatten()) else { continue };
                if tried[k] || self.slower(k, fs, false) || holding_for(&rules_of(&self.base[k]), fs).next().is_some() { continue; }
                if let Some(h) = run.how.get(k).copied().flatten() { if !t.capped && !(h.lifted > 0.0 || h.slide > 0.0) { continue; } }
                let lost = if t.capped { max(O7_LOST + 1e-6, dt - plan_duration(pl) + O7_LOST) } else { dt - plan_duration(pl) };
                if lost > most { most = lost; pick = Some(k); }
            }
            let Some(k) = pick else { break };
            tried[k] = true;
            let short = { let pl = self.segments[k].plan.as_ref().unwrap(); run.frames.iter().find(|f| f.segment == k && f.speed < plan_at(pl, f.s).0 - 0.5).map(|f| f.s) };
            for _ in 0..3 {
                if budget <= 0 { break; }
                let keep = self.tries[k].clone();
                let was = failing(self, &run);
                let gt = self.grip_target;
                if keep.capped { let t = &mut self.tries[k]; t.capped = false; t.shape = -1; t.target = max(0.2, gt * 0.85); t.from = Some(0.0); } else {
                    let from = min(keep.from.unwrap_or(INF), self.stretch_from(k, short.map_or(0.0, |s| max(0.0, s))));
                    let t = &mut self.tries[k];
                    t.from = Some(if from > 0.0 { from } else { 0.0 });
                    t.target = max(0.2, t.target * 0.95);
                }
                let t = &mut self.tries[k]; t.lowered = t.target < gt - 1e-9;
                let next = self.build();
                let before = std::mem::replace(&mut self.segments, next);
                let from = self.differs_from(&before).map_or(k, |j| j.min(k));
                budget -= 1;
                let cp = if from > 0 { run.checkpoints.get(from).cloned().flatten() } else { None };
                let resumed = cp.is_some();
                let (mut change, mut decided) = (0.0, false);
                let part = {
                    let l = &*self;
                    let mut stop = |j: usize, fs: &[Finding], how: Option<&SegmentDrive>| {
                        if l.slower(j, fs, false) && !was[j] { return true; }
                        let (Some(how), Some(old)) = (how, run.how.get(j).copied().flatten()) else { return false };
                        change += how.time - old.time;
                        decided = j >= k && (change > O7_BEHIND || (change > -O7_GAIN && as_it_was(how, &old)));
                        decided
                    };
                    c.ride(&l.segments, &RideOptions { resume: cp, frame_dt, ..l.ride_opts.clone() }, Some(&mut stop))
                };
                if decided { self.tries[k] = keep; self.segments = before; break; }
                let next = if resumed { join_ride(&run, part, from) } else { part };
                if next.ended.is_none() && failing(self, &next).iter().zip(&was).all(|(f, w)| !f || *w) && driven(&next) < driven(&run) - O7_GAIN { run = next; self.tries[k].o7 = true; continue; }
                self.tries[k] = keep; self.segments = before;
                break;
            }
        }
        run
    }
}
