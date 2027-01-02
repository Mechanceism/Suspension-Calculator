//! The driver: where the car is on the course, the steering toward the line, and the pedals toward the planned speed.
use crate::switches::*;
use crate::assemble::Assembled;
use crate::drift::*;
use crate::drives::*;
use crate::jsm::*;
use crate::line::{line_at, PlannedLine};
use crate::plan::{plan_at, SegmentPlan, SpeedFn};
use crate::problem::VehicleProblem;
use crate::segments::*;
use crate::signals::*;
use crate::steer::*;
use crate::steer_torque::*;
use crate::surface::*;
use crate::v3::*;
use crate::vehicle::brakes::{bias_at, most_braking};
use crate::vehicle::vehicle::*;
use crate::world::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// What the driver needs of a segment.
#[derive(Clone, Debug)]
pub struct DriverSegment { pub distance: f64, pub v0: f64, pub v1: f64, pub plan: Option<Arc<SegmentPlan>>, pub coast: bool, pub style: Option<DrivingStyle>, pub style_values: StyleValues, pub drift: Option<DriftPlan> }
impl DriverSegment {
    pub fn of(s: &SegmentSpec, drift: Option<DriftPlan>) -> DriverSegment { DriverSegment { distance: s.distance, v0: s.v0, v1: s.v1, plan: s.plan.clone(), coast: s.coast, style: s.style, style_values: s.style_values.unwrap_or(DEFAULT_STYLE_VALUES), drift } }
    fn planned(&self) -> Option<&SegmentPlan> { self.plan.as_deref().filter(|p| p.s.len() > 1) }
    fn set_at(&self, end: bool) -> f64 { match self.planned() { Some(p) => plan_at(p, if end { self.distance } else { 0.0 }).0, None => if end { self.v1 } else { self.v0 } } }
    /// The set speed and its rate at a distance into the segment.
    fn set(&self, x: f64) -> (f64, f64) {
        if let Some(p) = self.planned() { let q = plan_at(p, x); return (max(0.1, q.0), q.1); }
        let a = if self.distance > 0.0 { (self.v1 * self.v1 - self.v0 * self.v0) / (2.0 * self.distance) } else { 0.0 };
        (sqrt(max(0.01, self.v0 * self.v0 + 2.0 * a * x)), a)
    }
}
#[derive(Clone)]
pub struct DriverOptions {
    pub hands: DriverSpec, pub exact: bool, pub k0: f64, pub resist: Option<SpeedFn>, /** Some: in place of the car's own engines (`None` inside: not limited). */ pub power: Option<Option<SpeedFn>>,
    pub resist_sets: Vec<SpeedFn>, pub line: Option<Arc<PlannedLine>>, pub catch_slides: bool, pub room: Option<Vec<f64>>, pub feet: bool, pub slide_ease: bool, pub line_ease: bool,
}
impl Default for DriverOptions { fn default() -> Self { DriverOptions { hands: Default::default(), exact: false, k0: 0.0, resist: None, resist_sets: vec![], power: None, line: None, catch_slides: true, room: None, feet: true, slide_ease: true, line_ease: true } } }
#[derive(Clone, Copy, Debug, Default)]
pub struct CarOnCourse { pub segment: usize, pub s: f64, pub total: f64, pub e_y: f64, pub e_psi: f64, pub u: f64, pub v: f64, pub at: CourseWhere, /** The center of gravity and the body's heading. */ pub cg: V3, pub heading: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Tech { Hb, Lfb, Ll, Clutch, Power }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriverNote {
    pub target: f64, pub set: f64, pub force: f64, pub held: bool, pub lifted: bool, pub slowed: bool, pub tech: Option<Tech>, #[serde(default)] pub slide: bool,
    #[serde(default)] pub steer_brake: Option<f64>, #[serde(default)] pub drift: Option<f64>, #[serde(default)] pub entry: bool, #[serde(default)] pub kick_swap: bool, #[serde(default)] pub kick_sized: bool,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleState { pub hb: f64, pub turn: f64, pub ll: f64, pub ll_done: bool, #[serde(with = "crate::json::inf")] pub en: f64, pub side: f64, #[serde(with = "crate::json::inf")] pub onset: f64, #[serde(default)] pub kicked: bool, #[serde(default)] pub swap: bool }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SteerFx { pub tires: f64, pub driver: f64, pub share: f64, pub limited: bool, pub pushed: bool }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SlideState { pub b: f64, #[serde(with = "crate::json::inf")] pub since: f64, #[serde(default)] pub m: f64, #[serde(default)] pub pb: Option<f64>, #[serde(default)] pub r: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[allow(non_snake_case)]
pub struct PedalState { #[serde(with = "crate::json::nan")] pub F: f64, pub side: f64, #[serde(with = "crate::json::inf")] pub off: f64, pub line: bool, pub edge: bool }
#[derive(Clone, Debug, PartialEq)]
#[allow(non_snake_case)]
pub struct WorldDriverState {
    pub hands: SteerState, pub K: f64, pub hint: usize, pub hint_cg: usize, pub sty: StyleState, pub fresh: bool, pub steer_fx: Option<SteerFx>,
    pub slide: SlideState, pub drift: (f64, bool), pub pedal: PedalState, pub ease: f64,
    /** The automatic Switches: how much of each input there is, and the last push with the most the car could drive (N). */ pub mix: Mix, pub push: (f64, f64),
}
pub const LINE_RESERVE: f64 = 0.45;
pub const SLIDE_BETA: f64 = 0.06; pub const SLIDE_FEEL: f64 = 0.15; pub const SLIDE_PEDALS: f64 = 0.02; pub const SLIDE_BACK: f64 = 1.0; pub const SLIDE_LEAD: f64 = 0.075; pub const SLIDE_RATE_FEEL: f64 = 0.05; pub const SLIDE_YAW: f64 = 0.1;
pub const DRIFT_GAIN: f64 = 0.5; pub const DRIFT_MIN_SPEED: f64 = 5.0; pub const DRIFT_SPIN: f64 = 2.0; pub const DRIFT_OVER: f64 = 1.1;
pub const ENTRY_RAMP: f64 = 0.4; pub const ENTRY_MAX: f64 = 1.5; pub const CLUTCH_TIME: f64 = 0.3; pub const CLUTCH_KICK: f64 = 1.5; pub const POWER_TIME: f64 = 1.0; pub const ENTRY_LEAD: f64 = 0.5; pub const HB_LEAD: f64 = 0.3; pub const KICK_MIN: f64 = 0.8;
pub const HOLD_LEAD: f64 = 0.3; pub const DRIFT_PUSH_GAIN: f64 = 1.5; pub const DRIFT_BETA_RATE: f64 = 1.5; pub const DRIFT_PUSH_MAX: f64 = 1.2; pub const DRIFT_YAW_RATE: f64 = 4.0; pub const DRIFT_FRONT_SLIP: f64 = 0.15; pub const DRIFT_SCRUB: f64 = 0.3;
pub const WIDE_LOOK: f64 = 0.3; pub const WIDE_MARGIN: f64 = 0.1; const WIDE_STRAIGHT: f64 = 1.0 / 200.0; pub const WIDE_AT_LIMIT: f64 = 0.9;
pub const LINE_CRAWL: f64 = 2.0; pub const PEDAL_APPLY: f64 = 5.0; pub const PEDAL_RELEASE: f64 = 10.0; pub const PEDAL_SWITCH: f64 = 0.15; pub const PEDAL_DEAD: f64 = 0.03; pub const PEDAL_LEAD: f64 = PEDAL_SWITCH + 0.1;
pub const LIFT_BAND: f64 = 0.05; pub const LINE_EASE_FROM: f64 = 0.1; pub const LINE_WIDE: f64 = 0.25; pub const LINE_GRIP_FROM: f64 = 0.8; pub const EDGE_EASE: f64 = 0.2; pub const LINE_BRAKE: f64 = 1.6; pub const LINE_EASE_BACK: f64 = 0.5;
/// How much of a clutch kick the room to catch the car allows.
pub fn kick_share(ay: f64, l: f64, room: Option<f64>) -> f64 {
    let per = (ay.abs() / max(l, 0.1)) * (0.5 * sq(CLUTCH_TIME) + CLUTCH_TIME * ENTRY_LEAD);
    let Some(room) = room.filter(|_| per > 0.0) else { return INF };
    let f = room / per;
    if f >= 1.0 { INF } else { sqrt(max(0.0, 1.0 - sq(1.0 - f))) }
}
fn ramp(x: f64, from: f64, to: f64) -> f64 { max(0.0, min(1.0, (x - from) / (to - from))) }
fn wrap(a: f64) -> f64 { a - 2.0 * PI * round(a / (2.0 * PI)) }
type Tires = [WorldTire; 4];
type On = [bool; 4];
const NONE: On = [false; 4];
const FRONT: On = [true, true, false, false];
struct SBrake { from: f64, corners: On, pull: Option<String> }
#[derive(Clone, Copy)]
struct Now { u: f64, beta: f64, yaw: f64, ft: f64, drive_max: f64 }
fn sum4(f: impl Fn(usize) -> f64) -> f64 { (0..4).fold(0.0, |a, k| a + f(k)) }

/// The car and course as the driver knows them, fixed for the run.
#[allow(non_snake_case)]
struct Knows {
    p: Arc<VehicleProblem>, /** The car with the steering in use. */ steer_p: Arc<VehicleProblem>, table: Arc<SteerTable>, sys: Option<SteerSystem>, levers: Option<Arc<SteerLevers>>, tp: f64, eff_sign: f64, L: f64, a_cg: f64, b_cg: f64, mass: f64, pulled: f64, t_share: f64,
    static_load: [f64; 4], drive: [DriveMount; 4], brake: [BrakeMount; 4], abs: On, abs_low: On, diff: [DiffType; 2], drives: On, brakes: On, hb: On, s_brakes: Vec<SBrake>,
    power: Option<SpeedFn>, units: Vec<DriveUnit>, multi: bool, cd0: DiffType, rear_power: Option<SpeedFn>, mu: f64, a_brake: f64, a_drive: f64,
    segs: Vec<DriverSegment>, starts: Vec<f64>, map: Arc<SurfaceMap>, o: DriverOptions,
    // Changing each step:
    u_now: f64, need: [f64; 4], reserve: bool,
    // The automatic Switches (none: all as the car is described): the inputs' steering, and the mix it's made for.
    base: Option<Box<Own>>, sets: Arc<Vec<Option<SteerSet>>>, made: Mix, split: Option<Split>, resist_now: Vec<(f64, Option<usize>)>, brake_in: Option<(usize, usize)>, air_in: Option<(usize, usize)>,
}
/// The car's own, as described.
struct Own { p: Arc<VehicleProblem>, table: Arc<SteerTable>, levers: Option<Arc<SteerLevers>>, abs: On, abs_low: On }
pub struct WorldDriver { pub st: WorldDriverState, k: Knows }
impl Knows {
    fn has_drives(&self, k: usize) -> bool { self.drives[k] }
    fn step_cap(&self, i: usize, total: f64, s_in: f64) -> (f64, f64) {
        let (mut v, mut a) = (INF, 0.0);
        for k in i + 1..self.segs.len() {
            let d = self.starts[k] - total;
            if d > 200.0 { break; }
            let lo = self.segs[k].set_at(false);
            if !(lo < self.segs[k - 1].set_at(true) - 0.01) { continue; }
            let c = sqrt(lo * lo + 2.0 * self.a_brake * max(0.0, d));
            if c < v { v = c; a = -self.a_brake; }
        }
        if i > 0 {
            let from = self.segs[i - 1].set_at(true);
            if self.segs[i].set_at(false) > from + 0.01 { let c = sqrt(from * from + 2.0 * self.a_drive * max(0.0, s_in)); if c < v { v = c; a = self.a_drive; } }
        }
        (v, a)
    }
    fn piece(&self, s: f64) -> Option<usize> {
        let ps = &self.map.pieces;
        if ps.is_empty() { return None; }
        let (mut lo, mut hi) = (0, ps.len() - 1);
        while hi > lo { let m = (lo + hi + 1) >> 1; if ps[m].total0 <= s { lo = m; } else { hi = m - 1; } }
        Some(lo)
    }
    fn kappa(&self, s: f64) -> f64 { self.piece(s).map_or(0.0, |k| self.map.pieces[k].c) }
    fn slope(&self, s: f64) -> f64 { self.piece(s).map_or(0.0, |k| { let p = &self.map.pieces[k]; grade_along(&p.sg, s - p.total0) }) }
    fn line_n(&self, s: f64) -> f64 { self.o.line.as_ref().map_or(0.0, |l| line_at(l, s).n) }
    fn line_k(&self, s: f64) -> f64 { match &self.o.line { Some(l) => line_at(l, s).k, None => self.kappa(s) } }
    /// What the tire has left along itself beside its side force.
    fn left_of(&self, t: &WorldTire, k: usize, push: bool) -> f64 {
        let fy = max(max(t.fy.abs(), self.need[k]), if self.reserve && push { LINE_RESERVE * t.cap_y } else { 0.0 });
        if t.cap_y > 1e-6 { t.cap_x * sqrt(max(0.0, 1.0 - sq(min(1.0, fy / t.cap_y)))) } else { 0.0 }
    }
    fn axle_along(&self, front: bool, drive: bool, t: &Tires, cut: &On) -> Option<f64> {
        let has = if drive { &self.drives } else { &self.brakes };
        let mut ids = [0; 2]; let mut n = 0;
        for k in if front { [FL, FR] } else { [RL, RR] } { if has[k] && !cut[k] { ids[n] = k; n += 1; } }
        let ids = &ids[..n];
        if n == 0 { return None; }
        let mut each = [0.0; 2];
        for (i, &k) in ids.iter().enumerate() { each[i] = self.left_of(&t[k], k, drive); }
        let each = &each[..n];
        let sum = each.iter().fold(0.0, |a, b| a + b); let least = each.iter().fold(INF, |a, &b| min(a, b));
        if n < 2 { return Some(sum); }
        let diff = self.diff[if front { 0 } else { 1 }];
        if !drive {
            if ids.iter().all(|&k| self.abs[k]) { return Some(if ids.iter().all(|&k| self.abs_low[k]) { 2.0 * least } else { sum }); }
            let through = ids.iter().any(|&k| self.brake[k] == BrakeMount::Driveline);
            let driven = ids.iter().any(|&k| self.drive[k] == DriveMount::Chassis);
            let tied = if driven || through { diff } else { DiffType::Open };
            if tied == DiffType::Locked { return Some(sum); }
            if tied == DiffType::Lsd { return Some(min(sum, 3.5 * least)); }
            if through { return Some(2.0 * least); }
            let (mut f, mut any) = (INF, false);
            for (i, &k) in ids.iter().enumerate() { if t[k].load > 0.2 * max(self.static_load[k], 1.0) { any = true; f = min(f, each[i]); } }
            if !any { return Some(sum); }
            return Some(each.iter().fold(0.0, |a, &c| a + min(f, c)));
        }
        if ids.iter().all(|&k| self.drive[k] == DriveMount::Hub) { return Some(sum); }
        Some(match diff { DiffType::Open => if self.p.brake_tc { sum } else { 2.0 * least }, DiffType::Lsd => min(sum, 3.5 * least), DiffType::Locked => sum })
    }
    fn along_with(&self, drive: bool, t: &Tires, cut: &On, cd: DiffType) -> f64 {
        let (f, r) = match (self.axle_along(true, drive, t, cut), self.axle_along(false, drive, t, cut)) { (None, None) => return 0.0, (None, Some(r)) => return r, (Some(f), None) => return f, (Some(f), Some(r)) => (f, r) };
        if drive {
            let (lo, hi) = drive_band(cd, self.p.drive_split);
            if hi - lo > 1e-9 { return min3(f + r, if lo > 1e-6 { f / lo } else { INF }, if hi < 1.0 - 1e-6 { r / (1.0 - hi) } else { INF }); }
        } else { return match &self.split { Some(s) => s.most(f, r), None => most_braking(f, r, self.p.brake_bias, self.p.brake_bias_curve.as_ref()) }; }
        let share = min(0.999, max(0.001, self.p.drive_split));
        min(f / share, r / (1.0 - share))
    }
    fn unit_cut(un: &DriveUnit, cut: &On) -> On { std::array::from_fn(|k| cut[k] || !un.on[k]) }
    fn unit_cap(&self, un: &DriveUnit, t: &Tires, cut: &On) -> f64 { min(self.along_with(true, t, &Self::unit_cut(un, cut), un.center_diff), un.force(self.u_now).map_or(INF, |f| max(0.0, f))) }
    fn along(&self, drive: bool, t: &Tires, cut: &On) -> f64 { if drive && self.multi { self.units.iter().fold(0.0, |a, un| a + self.unit_cap(un, t, cut)) } else { self.along_with(drive, t, cut, self.cd0) } }
    fn share_out(&self, f: f64, drive: bool, t: &Tires, cut: &On, out: &mut [f64; 4]) {
        if !drive || !self.multi { return self.share_with(f, drive, t, cut, out, self.cd0); }
        if !(f > 0.0) { return; }
        let fin: Vec<f64> = self.units.iter().map(|un| { let c = self.unit_cap(un, t, cut); if c.is_finite() { c } else { 0.0 } }).collect();
        let sum = fin.iter().fold(0.0, |a, b| a + b);
        let n = self.units.iter().fold(0.0, |a, x| a + x.count());
        for (i, un) in self.units.iter().enumerate() { let share = if sum > 1e-6 { fin[i] / sum } else { un.count() / n }; self.share_with(f * share, true, t, &Self::unit_cut(un, cut), out, un.center_diff); }
    }
    fn share_with(&self, f: f64, drive: bool, t: &Tires, cut: &On, out: &mut [f64; 4], cd: DiffType) {
        if !(f > 0.0) { return; }
        let has = |k: usize| (if drive { self.drives[k] } else { self.brakes[k] }) && !cut[k];
        let (fr, re) = (has(FL) || has(FR), has(RL) || has(RR));
        if !fr && !re { return; }
        let mut sf = min(1.0, max(0.0, if drive { self.p.drive_split } else { match &self.split { Some(s) => s.at(f), None => bias_at(self.p.brake_bias, self.p.brake_bias_curve.as_ref(), f) } }));
        if drive && fr && re {
            let (lo, hi) = drive_band(cd, self.p.drive_split);
            if hi - lo > 1e-9 {
                let cap = |ids: [usize; 2]| ids.into_iter().filter(|&k| has(k)).fold(0.0, |a, k| a + self.left_of(&t[k], k, true));
                let (cf, cr) = (cap([FL, FR]), cap([RL, RR]));
                sf = min(hi, max(lo, if cf + cr > 1e-6 { cf / (cf + cr) } else { self.p.drive_split }));
            }
        }
        if !fr { sf = 0.0; }
        if !re { sf = 1.0; }
        for (front, part) in [(true, f * sf), (false, f * (1.0 - sf))] {
            let pair = if front { [FL, FR] } else { [RL, RR] };
            let ids = || pair.into_iter().filter(|&k| has(k));
            let n = ids().count();
            if n == 0 || !(part > 0.0) { continue; }
            let diff = self.diff[if front { 0 } else { 1 }];
            let own = if drive { ids().all(|k| self.drive[k] == DriveMount::Hub) || diff != DiffType::Open || self.p.brake_tc } else { (ids().all(|k| self.abs[k]) && !ids().all(|k| self.abs_low[k])) || diff == DiffType::Locked };
            let sum = ids().fold(0.0, |a, k| a + self.left_of(&t[k], k, drive));
            for k in ids() { out[k] += if own && sum > 1e-6 { (part * self.left_of(&t[k], k, drive)) / sum } else { part / n as f64 }; }
        }
    }
    fn trailer_braking(&self, ft: f64) -> f64 { if self.t_share > 0.0 && ft < 0.0 { -ft * self.t_share } else { 0.0 } }
    fn steer_braking(&self, st: &WorldDriverState, brake: &mut [f64; 4], t: &Tires, total: f64, note: &mut DriverNote, now: Now) {
        if self.s_brakes.is_empty() || self.table.ideal || self.table.none || !(self.table.limit > 0.0) { return; }
        let frac = min(1.0, st.hands.rack.abs() / self.table.limit);
        let side = sign(st.hands.delta);
        if side == 0.0 { return; }
        let bend = self.kappa(total); let into = bend.abs() > 1e-4 && sign(bend) == side;
        let frame;
        let sig = if self.s_brakes.iter().any(|b| b.pull.is_some()) && !self.p.signals.is_empty() { frame = self.signal_frame(st, t, frac, now); Some(eval_signals(&self.p.signals, &frame)) } else { None };
        // Round 47, B11: eased as the car bogs down (below 60 % of the speed wanted, none left at 30 %): a driver holding a
        // cutting brake on lets it off before it stops the car at the lock, rather than sit there pivoting on it.
        let want = note.target;
        let keep = if want > 0.5 && now.u < 0.6 * want { min(1.0, max(0.0, (now.u / want - 0.3) / 0.3)) } else { 1.0 };
        let mut most = 0.0;
        for b in &self.s_brakes {
            let amt = match &b.pull {
                Some(pull) => min(1.0, max(0.0, sig.as_ref().and_then(|s| s.get(pull.as_str())).copied().unwrap_or(0.0))),
                None => { if !into || frac <= b.from { continue; } min(1.0, (frac - b.from) / (1.0 - b.from)) }
            };
            let amt = amt * keep;
            if !(amt > 0.0) { continue; }
            for k in 0..4 { if b.corners[k] && is_left(k) == (side > 0.0) { brake[k] = max(brake[k], amt * max(0.0, t[k].cap_x)); most = max(most, amt); } }
        }
        if most > 0.0 { note.steer_brake = Some(most); }
    }
    /// The automatic Switches a step on, and the car made for where they are.
    fn switches(&mut self, st: &mut WorldDriverState, car: &mut WorldCar, t: &Tires, u: f64, beta: f64, yaw: f64, h: f64) {
        {
            let frac = if self.table.limit > 0.0 && self.table.limit.is_finite() { min(1.0, st.hands.rack.abs() / self.table.limit) } else { 0.0 };
            let frame = self.signal_frame(st, t, frac, Now { u, beta, yaw, ft: st.push.0, drive_max: st.push.1 });
            let sig = eval_signals(&self.p.signals, &frame);
            let fresh = st.fresh;
            mix_step(&self.p.switches, &mut st.mix, |id| sig.get(id).copied().unwrap_or(0.0), h, fresh);
        }
        if self.made == st.mix { return; }
        self.made = st.mix.clone();
        let Some(own) = &self.base else { return };
        let (own_p, own_table, own_levers, own_abs, own_low) = (own.p.clone(), own.table.clone(), own.levers.clone(), own.abs, own.abs_low);
        let sw = &own_p.switches;
        let steer = parts_of(sw, &st.mix, SwitchKind::Steer);
        let set = |at: Option<(usize, usize)>| at.and_then(|a| self.sets[flat(sw, a)].as_ref());
        if !self.table.ideal && sw.iter().any(|s| s.kind == SwitchKind::Steer) {
            let (table, levers) = match steer[..] {
                [(_, at)] => set(at).map_or((own_table.clone(), own_levers.clone()), |s| (s.table.clone(), s.levers.clone())),
                _ => {
                    let table = mix_tables(&steer.iter().map(|&(w, at)| (w, set(at).map_or(&*own_table, |s| &*s.table))).collect::<Vec<_>>());
                    let levers = mix_levers(&steer.iter().map(|&(w, at)| (w, set(at).map_or(own_levers.as_deref(), |s| s.levers.as_deref()))).collect::<Vec<_>>(), &table.rack);
                    (Arc::new(table), levers.map(Arc::new))
                }
            };
            let p = set(most_of(&steer)).map_or(own_p.clone(), |s| s.p.clone());
            // (The hands stay where they are: the wheels turn with the ratio.)
            if !st.fresh && !table.none { let l = table.limit; st.hands.rack = max(-l, min(l, st.hands.rack)); st.hands.delta = table.eff_at(st.hands.rack, st.hands.delta); }
            self.table = table; self.levers = levers; self.steer_p = p;
        }
        if sw.iter().any(|s| s.kind == SwitchKind::Brake) {
            let parts = parts_of(sw, &st.mix, SwitchKind::Brake);
            let of = |a: (usize, usize)| sw[a.0].sets[a.1].brake.as_ref();
            self.split = Some(Split { of: parts.iter().map(|&(w, at)| at.and_then(of).map_or_else(|| (w, own_p.brake_bias, own_p.brake_bias_curve.clone()), |b| (w, b.bias, b.curve.clone()))).collect() });
            self.brake_in = most_of(&parts);
            let b = self.brake_in.and_then(of);
            self.abs = b.map_or(own_abs, |b| std::array::from_fn(|k| b.abs[k])); self.abs_low = b.map_or(own_low, |b| std::array::from_fn(|k| b.abs_low[k]));
            car.c.set_abs(self.abs);
        }
        if sw.iter().any(|s| s.kind == SwitchKind::Air) {
            let parts = parts_of(sw, &st.mix, SwitchKind::Air);
            self.air_in = most_of(&parts);
            self.resist_now = parts.iter().map(|&(w, at)| (w, at.map(|a| flat(sw, a)))).collect();
            car.c.set_air(Some(self.resist_now.clone()));
        }
    }
    fn resist(&self, u: f64) -> f64 {
        let own = || self.o.resist.as_ref().map_or(0.0, |f| f(u));
        if self.resist_now.is_empty() { return own(); }
        self.resist_now.iter().fold(0.0, |a, &(w, i)| a + w * i.and_then(|i| self.o.resist_sets.get(i)).map_or_else(own, |f| f(u)))
    }
    fn signal_frame(&self, st: &WorldDriverState, t: &Tires, frac: f64, now: Now) -> SignalFrame {
        let sgn = or(sign(st.hands.delta), 1.0);
        const D: f64 = 180.0 / PI;
        let road_steer = st.hands.delta * D;
        SignalFrame {
            speed: max(0.0, now.u) * 3.6, steer_lock: sgn * frac * 100.0, road_steer, steer_wheel: self.p.steering.as_ref().map_or(road_steer, |s| sgn * s.wheel_angle(st.hands.rack).abs()),
            throttle: if now.ft > 0.0 && now.drive_max > 0.0 { min(1.0, now.ft / now.drive_max) } else { 0.0 }, brake: if now.ft < 0.0 { min(1.0, -now.ft / max(1.0, self.mu * self.mass * G)) } else { 0.0 },
            lat_g: sum4(|k| t[k].fy) / (self.mass * G), lon_g: sum4(|k| t[k].fx) / (self.mass * G), yaw: now.yaw * D, sideslip: now.beta * D, slip: Cor::from_fn(|k| t[k].slip * D), load: Cor::from_fn(|k| t[k].load),
        }
    }
}
/// The driver's foot moving toward a push (N).
fn feet(p: &mut PedalState, on: bool, unit: f64, want: f64, h: f64, left_foot: bool) -> f64 {
    if !on { p.F = want; return want; }
    if !p.F.is_finite() { p.F = want; p.side = sign(want); p.off = if want == 0.0 { 0.0 } else { INF }; return want; }
    let mut w = want;
    if p.side != 0.0 && sign(w) == -p.side && w.abs() < PEDAL_DEAD * unit { w = 0.0; }
    let ws = sign(w);
    if ws != 0.0 && p.side != 0.0 && ws != p.side && !left_foot {
        if p.F != 0.0 {
            p.F = if p.side > 0.0 { max(0.0, p.F - PEDAL_RELEASE * unit * h) } else { min(0.0, p.F + PEDAL_RELEASE * unit * h) };
            if p.F == 0.0 { p.off = 0.0; }
            return p.F;
        }
        if p.off < PEDAL_SWITCH { p.off += h; return 0.0; }
    }
    if ws != 0.0 { p.side = ws; }
    let was = p.F;
    let from = if ws != 0.0 && sign(was) == -ws { 0.0 } else { was };
    let step = (if w.abs() > from.abs() { PEDAL_APPLY } else { PEDAL_RELEASE }) * unit * h;
    p.F = if w > from { min(w, from + step) } else { max(w, from - step) };
    p.off = if p.F == 0.0 && was == 0.0 { p.off + h } else { 0.0 };
    p.F
}
impl WorldDriver {
    pub fn new(car: &WorldCar, p: &Arc<VehicleProblem>, asm: &Assembled, map: &Arc<SurfaceMap>, segs: Vec<DriverSegment>, o: DriverOptions) -> WorldDriver {
        let c = &car.c;
        let table = steer_table(p, asm);
        let sys = p.steer_system;
        let levers = if sys.is_some() { steer_levers(p, asm, &table) } else { None };
        let n = table.eff.len();
        let eff_sign = if n > 1 && table.eff[n - 1] < table.eff[0] { -1.0 } else { 1.0 };
        let l = max(p.wheelbase, 1.0) / 1000.0;
        let sl = c.static_load;
        let all = max(sum4(|k| sl[k]), 1e-6);
        let b_cg = max(0.05 * l, (l * (sl[FL] + sl[FR])) / all);
        let mass = c.input.total_mass;
        let (tm, tb) = car.trailer_info().map_or((0.0, 0.0), |t| (t.0, t.1));
        let pulled = mass + tm;
        let t_share = if car.trailer_info().is_some() { (tb * tm) / pulled } else { 0.0 };
        let cs = &c.input.corners;
        let drives: On = std::array::from_fn(|k| cs[k].drive != DriveMount::None && !c.lost_drive[k]);
        let brakes: On = std::array::from_fn(|k| cs[k].brake != BrakeMount::None && !c.lost_brake[k]);
        let hb: On = std::array::from_fn(|k| (match &p.handbrake { Some(h) => h.contains(&CornerId::of(k)), None => k >= RL && cs[k].brake != BrakeMount::None }) && !c.lost_brake[k]);
        let s_brakes: Vec<SBrake> = p.steer_brakes.iter().map(|b| SBrake { from: min(0.99, max(0.0, b.from)), corners: std::array::from_fn(|k| b.corners.contains(&CornerId::of(k)) && brakes[k]), pull: b.pull.clone().filter(|s| !s.is_empty()) }).filter(|b| b.corners.contains(&true)).collect();
        let power = match &o.power { None => powertrain_force(p, asm), Some(x) => x.clone() };
        let units = if p.motors.is_empty() { vec![] } else { drive_units(p, asm) };
        let multi = units.len() > 1 && o.power.is_none();
        let cd0 = if !p.motors.is_empty() && units.len() == 1 { units[0].center_diff } else { p.center_diff };
        let rear_power: Option<SpeedFn> = if !multi { power.clone() } else {
            let ru: Vec<DriveUnit> = units.iter().copied().filter(|u| u.on[RL] || u.on[RR]).collect();
            if ru.iter().any(|u| u.engine.is_none()) { None } else { Some(Arc::new(move |v| ru.iter().fold(0.0, |a, u| a + u.force(v).unwrap()))) }
        };
        let mu = c.steady.grip.as_ref().map_or(1.0, |g| sum4(|k| g.corners[k].capacity) / (mass * G));
        let wf = (sl[FL] + sl[FR]) / all;
        let hl = max(0.0, p.cg.height) / max(p.wheelbase, 1.0);
        let a_brake = {
            let b = min(0.999, max(0.001, bias_at(p.brake_bias, p.brake_bias_curve.as_ref(), 0.8 * mu * mass * G)));
            let (f, r) = (brakes[FL] || brakes[FR], brakes[RL] || brakes[RR]);
            let lim = (if f && b - mu * hl > 1e-6 { (mu * wf) / (b - mu * hl) } else { INF }, if r { (mu * (1.0 - wf)) / (1.0 - b + mu * hl) } else { INF });
            let a = if f && r { min(min(mu, lim.0), lim.1) } else if f { (mu * wf) / (1.0 - mu * hl) } else if r { (mu * (1.0 - wf)) / (1.0 + mu * hl) } else { 0.0 };
            (0.8 * max(0.05, min(mu, a)) * G * mass) / (pulled - t_share * pulled)
        };
        let a_drive = {
            let (f, r) = (drives[FL] || drives[FR], drives[RL] || drives[RR]);
            let a = if f && r { mu } else if r { (mu * (1.0 - wf)) / max(1.0 - mu * hl, 0.2) } else if f { (mu * wf) / (1.0 + mu * hl) } else { 0.0 };
            (0.8 * max(0.05, min(mu, a)) * G * mass) / pulled
        };
        let mut starts = Vec::with_capacity(segs.len());
        segs.iter().fold(0.0, |a, s| { starts.push(a); a + s.distance });
        let st = WorldDriverState {
            hands: SteerState::default(), K: o.k0, hint: 0, hint_cg: 0, sty: StyleState { hb: 0.0, turn: 0.0, ll: 0.0, ll_done: false, en: INF, side: 0.0, onset: INF, kicked: false, swap: false }, fresh: true, steer_fx: None,
            slide: SlideState { b: 0.0, since: INF, m: 0.0, pb: None, r: 0.0 }, drift: (0.0, false), pedal: PedalState { F: f64::NAN, side: 0.0, off: INF, line: false, edge: false }, ease: 0.0, mix: vec![], push: (0.0, 0.0),
        };
        let autos = !p.switches.is_empty();
        let base = autos.then(|| Box::new(Own { p: p.clone(), table: table.clone(), levers: levers.clone(), abs: std::array::from_fn(|k| cs[k].abs), abs_low: std::array::from_fn(|k| cs[k].abs_low) }));
        let k = Knows {
            base, sets: if p.switches.iter().any(|s| s.kind == SwitchKind::Steer) { steer_sets(p, asm) } else { Default::default() }, made: vec![], split: None, resist_now: vec![], brake_in: None, air_in: None, steer_p: p.clone(),
            tp: if sys.is_some() { pneumatic_trail(p) } else { 0.0 }, table, sys, levers, eff_sign, L: l, a_cg: max(0.05 * l, l - b_cg), b_cg, mass, pulled, t_share, static_load: sl,
            drive: std::array::from_fn(|k| cs[k].drive), brake: std::array::from_fn(|k| cs[k].brake), abs: std::array::from_fn(|k| cs[k].abs), abs_low: std::array::from_fn(|k| cs[k].abs_low),
            diff: [p.diff.front.unwrap_or_default(), p.diff.rear.unwrap_or_default()], drives, brakes, hb, s_brakes, power, units, multi, cd0, rear_power, mu, a_brake, a_drive, segs, starts, map: map.clone(), o, p: p.clone(),
            u_now: 0.0, need: [0.0; 4], reserve: false,
        };
        WorldDriver { st, k }
    }
    pub fn table(&self) -> &Arc<SteerTable> { &self.k.table }
    /// What a corner's own rack is at, as the first rack's travel that would put it there.
    pub fn rack_of(&self, k: usize) -> f64 {
        let rack = self.st.hands.rack;
        let Some(own) = self.k.base.as_ref().filter(|b| !Arc::ptr_eq(&b.p, &self.k.steer_p) || self.k.p.switches.iter().any(|s| s.kind == SwitchKind::Steer)) else { return rack };
        let sw = &own.p.switches; let mut at = 0.0;
        for (w, i) in parts_of(sw, &self.st.mix, SwitchKind::Steer) {
            let p = i.and_then(|a| self.k.sets[flat(sw, a)].as_ref()).map_or(&own.p, |s| &s.p);
            at += w * p.steering.as_ref().map_or(rack, |s| s.corner_rack(k, rack));
        }
        match own.p.steering.as_ref().and_then(|s| s.own_rack(k)) { Some(r) if r.scale.abs() > 1e-9 => at / r.scale, _ => at }
    }
    /// The input each automatic Switch has the most of.
    pub fn inputs(&self) -> Vec<usize> { self.st.mix.iter().map(|w| w.iter().enumerate().fold((0, -1.0), |a, (i, &x)| if x > a.1 { (i, x) } else { a }).0).collect() }
    /// The aero and the brakes' split in use, where a Switch has them other than the car's own.
    pub fn air_in(&self) -> Option<&SwitchSet> { self.k.air_in.map(|a| &self.k.p.switches[a.0].sets[a.1]) }
    pub fn brake_in(&self) -> Option<&SwitchSet> { self.k.brake_in.map(|a| &self.k.p.switches[a.0].sets[a.1]) }
    pub fn locate(&mut self, car: &WorldCar, s: &WorldState) -> CarOnCourse {
        let front = locate(&self.k.map, s.p[0], s.p[1], self.st.hint);
        self.st.hint = front.segment;
        let (cp, cv) = car.center_of_mass(s);
        let w = locate(&self.k.map, cp[0], cp[1], self.st.hint_cg);
        self.st.hint_cg = w.segment;
        let hd = car.attitude(s).0;
        let (fx, fy) = (cos(hd), sin(hd));
        CarOnCourse { segment: front.segment, s: front.s, total: front.total, e_y: w.lateral, e_psi: wrap(hd - w.heading), u: cv[0] * fx + cv[1] * fy, v: -cv[0] * fy + cv[1] * fx, at: w, cg: cp, heading: hd }
    }
    #[allow(non_snake_case)]
    pub fn command(&mut self, car: &mut WorldCar, s: &WorldState, last: Option<&WorldEval>, h: f64) -> (WorldDrive, CarOnCourse, DriverNote) {
        let on = self.locate(car, s);
        let T = match last { Some(e) => e.tires, None => car.evaluate(s, Some(&WorldDrive::default())).tires };
        let (st, k) = (&mut self.st, &mut self.k);
        for i in 0..4 { let c = &car.c; k.drives[i] = k.drive[i] != DriveMount::None && !c.lost_drive[i]; k.brakes[i] = k.brake[i] != BrakeMount::None && !c.lost_brake[i]; }
        let (can_drive, can_brake) = (k.drives.contains(&true), k.brakes.contains(&true));
        let rear_drives = k.drives[RL] || k.drives[RR];
        let (L, mass, pulled) = (k.L, k.mass, k.pulled);
        let (u, w) = (on.u, on.at);
        k.u_now = max(u, 0.0);
        if k.base.is_some() { k.switches(st, car, &T, u, atan2(on.v, max(u.abs(), 0.5)), s.w[2], h); }
        let grav = G * sin(w.bank) * cos(w.grade);
        if last.is_some() && !st.fresh && u >= KINEMATIC_SPEED {
            let ay = sum4(|i| T[i].fy) / (mass * G);
            if ay.abs() > 0.15 {
                let sd = (T[FL].slip + T[FR].slip) / 2.0 - (T[RL].slip + T[RR].slip) / 2.0;
                st.K += (sd / ay - st.K) * min(1.0, h / 1.0);
                st.K = max(-0.05, min(0.15, st.K));
            }
        }
        let D = max(5.0, max(u, 0.0) * k.o.hands.preview.unwrap_or(0.7));
        if k.o.line.is_some() {
            let n0 = k.line_n(w.total);
            k.reserve = false;
            for j in 0..=4 { let S = w.total + (D * j as f64) / 4.0; k.reserve = k.line_k(S).abs() > 0.002 || (k.line_n(S) - n0).abs() > 0.05; if k.reserve { break; } }
        }
        let chi = on.e_psi + atan2(on.v, max(u, 0.5));
        let (ry, rpsi) = path_offset(|S| k.kappa(S), w.total, D);
        let e = (if k.o.line.is_some() { ry + k.line_n(w.total + D) * cos(rpsi) } else { ry }) - (on.e_y + D * sin(chi));
        let kap = (2.0 * e) / (D * D);
        let i0 = on.segment.min(k.segs.len().saturating_sub(1));
        let seg0 = k.segs.get(i0);
        let k_hold = k.line_k(w.total + 0.3 * max(u, 0.0));
        let hold_turn = if k_hold.abs() > 1.0 / 120.0 { sign(k_hold) } else { 0.0 };
        let beta = atan2(on.v, max(u.abs(), 0.5));
        let sv = seg0.map_or(DEFAULT_STYLE_VALUES, |s| s.style_values);
        let d_plan = seg0.and_then(|s| s.drift.as_ref());
        let held: Option<DriftState> = d_plan.and_then(|d| d.aim()).copied();
        let asked = held.map_or((sv.drift_angle * PI) / 180.0, |d| d.beta);
        let drift_turn = seg0.is_some_and(|s| s.style == Some(DrivingStyle::Drift));
        let catch_slides = k.o.catch_slides;
        let in_drift = drift_turn && catch_slides && hold_turn != 0.0 && u > DRIFT_MIN_SPEED && can_drive && rear_drives && (!(st.sty.hb > 0.0) || -hold_turn * beta > asked) && -hold_turn * beta < 2.0 * asked;
        let catches = catch_slides && !drift_turn;
        st.drift.1 = in_drift && (st.drift.1 || -hold_turn * beta > SLIDE_BETA);
        let holding = st.drift.1;
        let entry0 = if d_plan.is_some() && held.is_none() { DriftEntry::Handbrake } else { sv.drift_entry.unwrap_or(DriftEntry::Handbrake) };
        let entry_kind = if entry0 == DriftEntry::Clutch && st.sty.swap { DriftEntry::Handbrake } else { entry0 };
        let d_side = st.sty.side; let out = -d_side * beta;
        let entering = drift_turn && st.sty.en <= ENTRY_MAX && d_side != 0.0 && can_drive && rear_drives && out < 2.0 * asked;
        if entering && st.sty.onset == INF && (entry_kind == DriftEntry::Handbrake || out > SLIDE_BETA) { st.sty.onset = st.sty.en; }
        let committed = if entering { held.map_or(0.0, |d| d.beta) * max(0.0, min(1.0, (st.sty.en - st.sty.onset) / ENTRY_RAMP)) } else { 0.0 };
        let b_aim = if entering && committed > out { -d_side * committed } else if holding { beta } else { 0.0 };
        st.drift.0 += (b_aim - st.drift.0) * min(1.0, h / SLIDE_FEEL);
        let moving = catches && u >= KINEMATIC_SPEED;
        let bx = if moving { beta - max(-SLIDE_BETA, min(SLIDE_BETA, beta)) } else { 0.0 };
        st.slide.b += (bx - st.slide.b) * min(1.0, h / SLIDE_FEEL);
        let sliding = st.slide.b.abs() > SLIDE_PEDALS;
        st.slide.since = if sliding { 0.0 } else { st.slide.since + h };
        let db = match st.slide.pb { Some(pb) if h > 0.0 => (beta - pb) / h, _ => 0.0 };
        st.slide.pb = Some(beta);
        st.slide.r += (db - st.slide.r) * min(1.0, h / SLIDE_RATE_FEEL);
        let slide_ahead = if moving { max(0.0, (beta + st.slide.r * SLIDE_LEAD).abs() - SLIDE_BETA) } else { 0.0 };
        st.slide.m = min(SLIDE_PEDALS, max3(st.slide.b.abs(), slide_ahead, st.slide.m - (h * SLIDE_PEDALS) / SLIDE_BACK));
        let yaw_x = if holding || (moving && (sliding || st.slide.since < SLIDE_BACK)) { SLIDE_YAW * (s.w[2] - u * k.line_k(w.total)) } else { 0.0 };
        let mut cmd = atan(L * kap) + (st.K * (u * u * kap - grav)) / G + st.slide.b + st.drift.0 - yaw_x;
        if let Some(hd) = held.filter(|_| holding && u > KINEMATIC_SPEED) {
            // Holding a drift: the fronts turn the nose toward the angle.
            let (fy_r, fy_all) = (0.0 + T[RL].fy + T[RR].fy, sum4(|i| T[i].fy));
            let r_beta = fy_all / (mass * max(u, 0.5)) + DRIFT_BETA_RATE * (beta - -hold_turn * hd.beta);
            let r_now = s.w[2]; let r_des = hold_turn * min(hold_turn * max(u, 0.0) * kap, hold_turn * r_beta);
            let fy_f = (mass * k.a_cg * k.b_cg * -DRIFT_YAW_RATE * (r_now - r_des) + k.b_cg * fy_r) / k.a_cg;
            let fy_now = 0.0 + T[FL].fy + T[FR].fy; let slip = (T[FL].slip + T[FR].slip) / 2.0;
            let cap_y = 0.0 + max(1e-6, T[FL].cap_y) + max(1e-6, T[FR].cap_y);
            let per = if slip.abs() > 0.005 && fy_now * slip > 0.0 { max(fy_now / slip, cap_y / DRIFT_FRONT_SLIP) } else { cap_y / DRIFT_FRONT_SLIP };
            let alpha = max(-DRIFT_FRONT_SLIP, min(DRIFT_FRONT_SLIP, max(-0.95 * cap_y, min(0.95 * cap_y, fy_f)) / per));
            cmd = atan2(on.v + k.a_cg * r_now, max(u, 0.5)) + alpha;
        }
        if st.fresh {
            let rk = k.table.rack_for(cmd);
            st.hands = SteerState { delta: k.table.eff_at(rk.rack, cmd), rack: rk.rack, cmd: rk.needed, at_lock: rk.at_lock, want: cmd };
            st.fresh = false;
        } else if let (Some(lv), Some(sys)) = (&k.levers, &k.sys) {
            let mut per = [None; 4];
            let assisted = k.steer_p.steering.as_ref().is_some_and(|s| s.assist.is_some());
            let tq = tire_steer_torque(lv, &k.steer_p, st.hands.rack, &T, &k.table.wheel_angles(st.hands.rack, st.hands.delta), &s.o, k.tp, if assisted { Some(&mut per) } else { None });
            let groups = if assisted { Some(steer_groups(lv, &k.steer_p, &per, sys)) } else { None };
            let lim = match &groups { Some(g) => sys.limit_by(g, u), None => sys.limit(tq, u) };
            let kr = or(road_per_wheel(&k.table, &k.steer_p, st.hands.rack), 1e-6);
            let sgn = k.eff_sign;
            let to_eff = SteerRates { up: (if sgn > 0.0 { lim.up } else { lim.down }) * kr, down: (if sgn > 0.0 { lim.down } else { lim.up }) * kr, pushed: lim.pushed * sgn, back: lim.back * kr };
            let d = &k.o.hands;
            let rate = d.rate.unwrap_or(0.9);
            let before = st.hands.delta; let want_rate = max(-rate, min(rate, (cmd - st.hands.delta) / d.lag.unwrap_or(0.05)));
            steer_step(&k.table, &mut st.hands, cmd, h, d, Some(to_eff));
            let got = (st.hands.delta - before) / h;
            let w_sw = got.abs() / kr; let dir = sign(got) * sgn;
            let pushed = lim.pushed != 0.0;
            let drv = if pushed { sys.driver_torque } else if dir == 0.0 { lim.hold } else { match &groups { Some(g) => sys.driver_for(g, dir, w_sw, u), None => sys.driver_share(sys.friction - dir * tq, w_sw, u) } };
            st.steer_fx = Some(SteerFx { tires: tq, driver: drv, share: drv / max(sys.driver_torque, 1e-6), limited: pushed || (got - want_rate).abs() > 0.02 + 0.05 * want_rate.abs(), pushed });
        } else { steer_step(&k.table, &mut st.hands, cmd, h, &k.o.hands, None); }
        let steer = k.table.wheel_angles(st.hands.rack, st.hands.delta);
        let mut note = DriverNote::default();
        let mut dr = WorldDrive { steer, ..Default::default() };
        let i = i0;
        let Some(sg) = k.segs.get(i) else { return (dr, on, note) };
        let s_in = min(max(on.s, 0.0), sg.distance);
        let (v_set, a_set) = sg.set(s_in);
        let grade_f = pulled * G * sin(k.slope(on.total)); let res = k.resist(max(u, 0.0));
        note.set = v_set;
        let yaw = s.w[2];
        if k.o.exact {
            let cap = k.step_cap(i, on.total, s_in);
            let v_x = min(v_set, cap.0); let a_x = if cap.0 < v_set { cap.1 } else { a_set };
            note.target = v_x;
            let ft = pulled * (a_x + 8.0 * (v_x - u)) + grade_f + res;
            note.force = ft;
            if ft > 0.0 && can_drive { k.share_out(ft, true, &T, &NONE, &mut dr.drive); } else if ft < 0.0 && can_brake { k.share_out(-ft * (1.0 - k.t_share), false, &T, &NONE, &mut dr.brake); }
            let drive_max = if can_drive { k.along(true, &T, &NONE) } else { 0.0 };
            st.push = (ft, drive_max);
            k.steer_braking(st, &mut dr.brake, &T, on.total, &mut note, Now { u, beta, yaw, ft, drive_max });
            dr.trailer_brake = k.trailer_braking(ft);
            return (dr, on, note);
        }
        let lead = if k.o.feet { PEDAL_LEAD * max(u, 0.0) } else { 0.0 };
        let v_s = v_set;
        let a_s = if lead > 0.0 {
            let (mut n, mut x) = (i, s_in + lead);
            while n + 1 < k.segs.len() && x > k.segs[n].distance { x -= k.segs[n].distance; n += 1; }
            let soon = k.segs[n].set(min(max(x, 0.0), k.segs[n].distance)).1;
            if soon < a_set { soon } else { a_set }
        } else { a_set };
        // The speed the turns ahead allow.
        let (mut cap, mut ahead) = (INF, false);
        let mut look = |kd: f64, d: f64| { if kd > 1e-6 { let v = sqrt((0.95 * k.mu * G) / kd + 2.0 * k.a_brake * d); if v < cap { cap = v; ahead = d > 0.0; } } };
        if k.o.line.is_some() { for d in 0..=40 { look(k.line_k(on.total + d as f64).abs(), d as f64); } }
        else { for q in &k.map.pieces[k.piece(on.total).unwrap_or(0)..] { let d = max(0.0, q.total0 - on.total); if d > 40.0 { break; } look(q.c.abs(), d); } }
        let v_t = min(v_s, cap);
        note.target = v_t;
        note.slowed = v_t < v_s - 0.05;
        let a_t = if note.slowed && ahead { min(a_s, -k.a_brake) } else if note.slowed { min(a_s, 0.0) } else { a_s };
        let mut a_cmd = a_t + 1.5 * (v_t - u);
        let k_now = k.line_k(on.total);
        let room = k.o.room.as_ref().and_then(|r| r.get(i)).copied();
        let mut off_throttle = false;
        let band = if k.o.feet { LIFT_BAND } else { 0.0 };
        let gradual = k.o.line_ease;
        let (mut edge_ease, mut over) = (0.0, 0.0);
        if let Some(room) = room {
            let e_p = on.e_y + hypot2(u, on.v) * sin(chi) * WIDE_LOOK;
            let side = sign(e_p); let spare = room - e_p.abs();
            let outside = k_now.abs() < WIDE_STRAIGHT || -sign(k_now) == side;
            if gradual {
                let counts = if -sign(k_now) == side { 1.0 } else { 1.0 - ramp(k_now.abs(), WIDE_STRAIGHT / 2.0, WIDE_STRAIGHT) };
                edge_ease = counts * ramp(WIDE_MARGIN + EDGE_EASE - spare, 0.0, EDGE_EASE);
                over = counts * max(0.0, WIDE_MARGIN - spare);
            }
            st.pedal.edge = !gradual && outside && !sliding && spare < WIDE_MARGIN + if st.pedal.edge { band } else { 0.0 };
            if st.pedal.edge { if spare < WIDE_MARGIN { a_cmd = min(a_cmd, -G * min(0.5, 0.15 + (WIDE_MARGIN - spare))); } off_throttle = true; note.lifted = true; }
        } else { st.pedal.edge = false; }
        let use_max = (0..4).fold(-INF, |a, n| max(a, if T[n].load > 0.0 { hypot2(if T[n].cap_x > 1e-6 { T[n].fx / T[n].cap_x } else { 0.0 }, if T[n].cap_y > 1e-6 { T[n].fy / T[n].cap_y } else { 0.0 }) } else { 0.0 }));
        let wide = if k_now.abs() > 1e-6 { -sign(k_now) * (on.e_y - k.line_n(w.total)) } else { 0.0 };
        let at_limit = room.is_none() || use_max > WIDE_AT_LIMIT;
        st.pedal.line = !gradual && !sliding && u > LINE_CRAWL && if st.pedal.line && band > 0.0 { wide > 0.25 - band } else { wide > 0.25 && at_limit };
        if st.pedal.line { if wide > 0.25 && at_limit { a_cmd = min(a_cmd, -G * min(0.5, 0.15 + (wide - 0.25))); } off_throttle = true; note.lifted = true; }
        let mut ft = if sg.coast { 0.0 } else { pulled * a_cmd + grade_f + res };
        if off_throttle && k.o.feet { ft = min(ft, 0.0); }
        let mut ease_brake = 0.0;
        if gradual {
            let g = if room.is_none() { 1.0 } else { ramp(use_max, LINE_GRIP_FROM, WIDE_AT_LIMIT) }; let crawl = ramp(u, LINE_CRAWL, 2.0 * LINE_CRAWL);
            let calm = if catches { 1.0 - st.slide.m / SLIDE_PEDALS } else { 1.0 };
            let now = max(edge_ease, g * ramp(wide, LINE_EASE_FROM, LINE_WIDE)) * crawl;
            st.ease = max(now, st.ease - h / LINE_EASE_BACK);
            ease_brake = pulled * G * min(0.5, LINE_BRAKE * max(over, g * max(0.0, wide - LINE_WIDE))) * crawl * calm;
            note.lifted = st.ease > 0.5;
        }
        let k_ahead = k.line_k(on.total + 0.3 * max(u, 0.0));
        let sum_load = sum4(|n| max(0.0, T[n].load));
        let fy_need = mass * sq(max(u, 0.0)) * k_now.abs();
        let need = std::array::from_fn(|n| if sum_load > 0.0 { (fy_need * max(0.0, T[n].load)) / sum_load } else { 0.0 });
        let turn_now = if k_ahead.abs() > 1.0 / 120.0 { sign(k_ahead) } else { 0.0 };
        let aim_angle = asked;
        let v_aim = held.map_or(v_s, |d| min(v_s, d.v));
        let turn_start = drift_turn && u > 5.0 && turn_now != 0.0 && turn_now != st.sty.turn;
        let catch_at = held.and_then(|d| d.catch);
        if turn_start { st.sty.swap = entry0 == DriftEntry::Clutch && kick_share(u * u * k_ahead.abs(), L, catch_at) < KICK_MIN; }
        let kind = if entry0 == DriftEntry::Clutch && st.sty.swap { DriftEntry::Handbrake } else { entry0 };
        if turn_start {
            if kind == DriftEntry::Handbrake { st.sty.hb = max(0.0, sv.handbrake); }
            if st.sty.swap { note.kick_swap = true; }
            st.sty.en = 0.0; st.sty.side = turn_now; st.sty.onset = INF; st.sty.kicked = false;
        } else if st.sty.en < INF { st.sty.en += h; }
        if turn_now == 0.0 && st.sty.en > ENTRY_MAX { st.sty.en = INF; st.sty.side = 0.0; }
        st.sty.turn = turn_now;
        let side = st.sty.side;
        let (yaw_out, yaw_ahead) = if side != 0.0 { (-side * beta, side * (yaw - u * k_now)) } else { (0.0, 0.0) };
        let swing = yaw_out + yaw_ahead * ENTRY_LEAD;
        if drift_turn && held.is_some() && st.sty.hb > 0.0 && side != 0.0 && yaw_out + yaw_ahead * HB_LEAD >= aim_angle { st.sty.hb = 0.0; }
        let hb_on = drift_turn && st.sty.hb > 0.0 && k.hb.contains(&true);
        let cut: On = std::array::from_fn(|n| hb_on && k.hb[n] && k.has_drives(n));
        let ll_on = sg.style == Some(DrivingStyle::Drag) && !st.sty.ll_done && can_drive && rear_drives && (k.brakes[FL] || k.brakes[FR]) && (st.sty.ll > 0.0 || (on.segment == 0 && on.s <= 0.5 && u <= 0.5));
        if ll_on && st.sty.ll <= 0.0 { st.sty.ll = max(0.0, sv.line_lock); }
        k.need = need;
        let k = &*k;
        let sg = &k.segs[i];
        let pw_now = k.power.as_ref().map_or(INF, |f| f(max(u, 0.0)));
        let drive_max = if can_drive { min(k.along(true, &T, &cut), pw_now) } else { 0.0 };
        let brake_max = if can_brake { k.along(false, &T, &NONE) / (1.0 - k.t_share) } else { 0.0 };
        let want = ft;
        ft = max(-brake_max, min(drive_max, ft));
        if gradual && !sg.coast { ft = if ft > 0.0 { max(-brake_max, ft * (1.0 - st.ease) - ease_brake) } else { min(ft, max(-brake_max, -ease_brake)) }; }
        let neutral = if can_drive && !sg.coast { max(0.0, min(grade_f + res, pw_now)) } else { 0.0 };
        let rear_cap = [RL, RR].into_iter().filter(|&n| k.drives[n]).fold(0.0, |a, n| a + max(0.0, T[n].cap_x));
        let pw = k.rear_power.as_ref().map_or(INF, |f| f(max(u, 0.0)));
        let in_entry = drift_turn && side != 0.0 && can_drive && rear_drives;
        let mut entry_tech = None;
        if in_entry && kind == DriftEntry::Clutch && st.sty.en < CLUTCH_TIME && swing < aim_angle {
            let full = min(DRIFT_SPIN * rear_cap, CLUTCH_KICK * pw); let fit = kick_share(u * u * k_now.abs(), L, catch_at) * rear_cap;
            ft = min(full, fit);
            if fit < full { note.kick_sized = true; }
            entry_tech = Some(Tech::Clutch);
        } else if in_entry && kind == DriftEntry::Power && st.sty.en < POWER_TIME && st.sty.onset == INF && swing < aim_angle / 2.0 { ft = min(DRIFT_SPIN * rear_cap, pw); entry_tech = Some(Tech::Power); }
        let ang = -hold_turn * beta;
        if entry_tech.is_some() { note.tech = entry_tech; if !st.sty.kicked { note.entry = true; st.sty.kicked = true; } }
        else if holding && !(held.is_some() && u > v_s && (ang < SLIDE_BETA / 2.0 || (u > DRIFT_OVER * v_s && ang < aim_angle / 2.0))) {
            let short = aim_angle - (ang + if held.is_some() { hold_turn * (yaw - u * k_now) * HOLD_LEAD } else { 0.0 });
            let spin_max = min(pw, DRIFT_SPIN * rear_cap);
            let top = if u > DRIFT_OVER * v_s { neutral } else { spin_max };
            if let Some(d) = held {
                ft = max(0.0, min(spin_max, neutral + (d.push - d.resist) * max(0.0, min(DRIFT_PUSH_MAX, 1.0 + (DRIFT_PUSH_GAIN * short) / d.beta))));
                if short < 0.0 && st.hands.at_lock { ft = 0.0; }
                if u > v_aim && ang > SLIDE_BETA {
                    let fb: Vec<usize> = [FL, FR].into_iter().filter(|&n| k.brakes[n]).collect();
                    let left = fb.iter().fold(0.0, |a, &n| a + max(0.0, T[n].cap_x)) * sqrt(max(0.0, 1.0 - sq(min(1.0, d.front_use))));
                    let f = min(DRIFT_SCRUB * pulled * G * (u - v_aim), left);
                    if f > 0.0 { for &n in &fb { dr.brake[n] = f / fb.len() as f64; } note.tech = Some(Tech::Lfb); }
                }
            } else { ft = max(0.0, min(top, neutral + pulled * G * DRIFT_GAIN * short)); }
            if ang > SLIDE_BETA { note.drift = Some(beta); }
        } else if sliding { ft = neutral; note.slide = true; }
        else if ft > neutral && k.o.slide_ease { ft = neutral + (ft - neutral) * (1.0 - st.slide.m / SLIDE_PEDALS); }
        else if ft > neutral && st.slide.since < SLIDE_BACK { ft = neutral + (ft - neutral) * (st.slide.since / SLIDE_BACK); }
        note.force = ft;
        if ll_on {
            let hold = [FL, FR].into_iter().filter(|&n| k.brakes[n]).fold(0.0, |a, n| a + max(0.0, T[n].cap_x));
            let dl = min3(k.along(true, &T, &FRONT), k.rear_power.as_ref().map_or(INF, |f| f(0.0)), hold);
            for n in [FL, FR] { if k.brakes[n] { dr.brake[n] = max(0.0, T[n].cap_x); } }
            k.share_out(dl, true, &T, &FRONT, &mut dr.drive);
            st.sty.ll -= h; note.tech = Some(Tech::Ll); note.force = 0.0; st.pedal.F = f64::NAN;
            if st.sty.ll <= 0.0 { st.sty.ll_done = true; }
            return (dr, on, note);
        }
        if hb_on {
            for n in 0..4 { if k.hb[n] { dr.brake[n] = 2.0 * max(0.0, T[n].cap_x); } }
            if ft > 0.0 { k.share_out(ft, true, &T, &cut, &mut dr.drive); }
            st.sty.hb -= h; note.tech = Some(Tech::Hb); st.pedal.F = f64::NAN;
            return (dr, on, note);
        }
        note.held = !sg.coast && (ft - want).abs() > 0.02 * mass * G;
        let rally = sg.style == Some(DrivingStyle::Rally);
        ft = feet(&mut st.pedal, k.o.feet, pulled * G, ft, h, rally);
        note.force = ft;
        if ft >= 0.0 { k.share_out(ft, true, &T, &NONE, &mut dr.drive); }
        else {
            let mut extra = 0.0;
            if rally && ft < -0.05 * mass * G && can_drive {
                let turn_soon = (0..=6).any(|d| k.kappa(on.total + 5.0 * d as f64).abs() > 1.0 / 150.0);
                let crest_soon = k.slope(on.total + 20.0) - k.slope(on.total) < -0.05;
                if turn_soon || crest_soon { extra = min(max(0.0, sv.left_foot) * -ft, drive_max); }
                if extra > 0.0 { note.tech = Some(Tech::Lfb); k.share_out(extra, true, &T, &NONE, &mut dr.drive); }
            }
            k.share_out(-ft * (1.0 - k.t_share) + extra, false, &T, &NONE, &mut dr.brake);
        }
        st.push = (ft, drive_max);
        k.steer_braking(st, &mut dr.brake, &T, on.total, &mut note, Now { u, beta, yaw, ft, drive_max });
        dr.trailer_brake = k.trailer_braking(ft);
        (dr, on, note)
    }
}
