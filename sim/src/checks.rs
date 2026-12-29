//! The rules a test is judged by.
use crate::jsm::*;
use crate::steer::SteerNeed;
use crate::v3::*;
use crate::vehicle::frame::{rail_place, FrameClearance};
use crate::vehicle::vehicle::*;
use serde::{de, ser::SerializeMap, Deserialize, Deserializer, Serialize, Serializer};
use std::sync::{Arc, LazyLock};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity { Pass, Warn, Fail }

macro_rules! checks { ($($v:ident $n:literal)*) => {
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
    pub enum CheckId { $(#[serde(rename = $n)] $v),* }
    pub const CHECK_IDS: &[CheckId] = &[$(CheckId::$v),*];
    impl CheckId {
        pub fn name(self) -> &'static str { match self { $(CheckId::$v => $n),* } }
        pub fn from_name(s: &str) -> Option<CheckId> { match s { $($n => Some(CheckId::$v),)* _ => None } }
    }
} }
checks! { NearLimit "nearLimit" Understeer "understeer" Oversteer "oversteer" Wheelspin "wheelspin" AbsActive "absActive" Lockup "lockup" SpeedNotReached "speedNotReached" EndSpeed "endSpeed"
    BumpStop "bumpStop" Bottoming "bottoming" FrameGround "frameGround" WheelLift "wheelLift" Rollover "rollover" NoSolution "noSolution" BrakeLimit "brakeLimit" HitchLoad "hitchLoad"
    LightTongue "lightTongue" TrailerSway "trailerSway" LongPedal "longPedal" Kickback "kickback" Shimmy "shimmy" McStroke "mcStroke" BrakeFade "brakeFade" PathError "pathError" Spin "spin"
    SteerLimit "steerLimit" GripTarget "gripTarget" BeyondGrip "beyondGrip" Airborne "airborne" Blowout "blowout" Impact "impact" PartOverload "partOverload" PartMargin "partMargin"
    DriverInjury "driverInjury" FrameGive "frameGive" TireOverload "tireOverload" SteerHeavy "steerHeavy" OffCourse "offCourse" }
pub const N_CHECKS: usize = CHECK_IDS.len();

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckSetting {
    pub severity: Severity,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub threshold: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub threshold2: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub ignore: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub no_break: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub slows: Option<bool>,
}
/// A setting a rule; one that a saved project doesn't have yet is `None`.
#[derive(Clone, Debug, PartialEq)]
pub struct CheckProfile(pub [Option<CheckSetting>; N_CHECKS]);
impl CheckProfile {
    #[inline] pub fn get(&self, id: CheckId) -> Option<&CheckSetting> { self.0[id as usize].as_ref() }
    pub fn threshold(&self, id: CheckId) -> Option<f64> { self.get(id).and_then(|c| c.threshold) }
    pub fn threshold2(&self, id: CheckId) -> Option<f64> { self.get(id).and_then(|c| c.threshold2) }
}
impl Serialize for CheckProfile {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(None)?;
        for &id in CHECK_IDS { if let Some(c) = self.get(id) { m.serialize_entry(id.name(), c)?; } }
        m.end()
    }
}
impl<'de> Deserialize<'de> for CheckProfile {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> de::Visitor<'de> for V {
            type Value = CheckProfile;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("the rules' settings") }
            fn visit_map<A: de::MapAccess<'de>>(self, mut m: A) -> Result<CheckProfile, A::Error> {
                let mut p = CheckProfile([None; N_CHECKS]);
                while let Some(k) = m.next_key::<String>()? {
                    match CheckId::from_name(&k) { Some(id) => p.0[id as usize] = m.next_value()?, None => { m.next_value::<de::IgnoredAny>()?; } }
                }
                Ok(p)
            }
        }
        d.deserialize_map(V)
    }
}
/// The lane's width as a share of the car's.
pub fn lane_share(threshold: Option<f64>) -> f64 { let t = threshold.unwrap_or(200.0); (if t < 30.0 { 100.0 + 100.0 * t } else { t }) / 100.0 }
pub fn track_of(track_width: Option<f64>, lane: f64, car_width: f64, lane_car: Option<f64>) -> f64 {
    match track_width { Some(w) if w > 0.0 => w, _ => lane * match lane_car { Some(c) if c > 0.0 => c, _ => car_width } }
}

impl CheckId {
    /// A Fail of it makes the driver slow down, unless its own setting says otherwise.
    fn slows(self) -> bool { use CheckId::*; matches!(self, NearLimit | Understeer | Oversteer | Wheelspin | Lockup | SpeedNotReached | EndSpeed | Bottoming | WheelLift | Rollover | TrailerSway | PathError | Spin | SteerLimit | Airborne | OffCourse) }
    /// A Fail of it keeps the driver's speed.
    pub fn holds(self) -> bool { use CheckId::*; matches!(self, PartOverload | PartMargin | DriverInjury | FrameGive) }
    /// Its name as the app shows it.
    pub fn label(self) -> &'static str { use CheckId::*; match self { NearLimit => "Near the grip limit", Understeer => "Understeer", Oversteer => "Oversteer / drift", Wheelspin => "Wheelspin", AbsActive => "ABS active", Lockup => "Lock-up", SpeedNotReached => "Speed not reached", EndSpeed => "Over the end speed", BumpStop => "Bump-stop contact", Bottoming => "Bottoming / topping out", FrameGround => "Frame hits the ground", WheelLift => "Wheel lift", Rollover => "Rollover", NoSolution => "No solution", BrakeLimit => "Brakes too weak", HitchLoad => "Hitch overloaded", LightTongue => "Light tongue", TrailerSway => "Trailer sway", LongPedal => "Long pedal", Kickback => "Kickback", Shimmy => "Shimmy / death wobble", McStroke => "Master cylinder runs out", BrakeFade => "Brake fade", PathError => "Off the line", Spin => "Spin / slide", SteerLimit => "Steering lock", GripTarget => "Driver push lowered", BeyondGrip => "Beyond the tires", Airborne => "Wheels on the ground", Blowout => "Tire pressure spike", Impact => "Landing / impact (body)", PartOverload => "Part overloaded", PartMargin => "Part under its safety factor", DriverInjury => "Driver injury", FrameGive => "Frame gave way", TireOverload => "Tire overload", SteerHeavy => "Steering too heavy", OffCourse => "Off course / spun" } }
    fn no_slow(self) -> bool { use CheckId::*; matches!(self, NoSolution | GripTarget | BeyondGrip) }
}
pub fn slows_for(c: &CheckProfile, id: CheckId) -> bool { !id.no_slow() && c.get(id).and_then(|x| x.slows).unwrap_or(id.slows()) }

const fn set(severity: Severity, threshold: Option<f64>, threshold2: Option<f64>) -> CheckSetting { CheckSetting { severity, threshold, threshold2, ignore: None, no_break: None, slows: None } }
/// The default rules; also what a rule missing from a saved profile falls back to.
pub static BASE: LazyLock<Arc<CheckProfile>> = LazyLock::new(|| {
    use CheckId::*; use Severity::*;
    let mut p = CheckProfile([None; N_CHECKS]);
    let mut put = |id: CheckId, s: Severity, a: Option<f64>, b: Option<f64>| p.0[id as usize] = Some(set(s, a, b));
    for id in [Lockup, SpeedNotReached, Bottoming, FrameGround, Rollover, NoSolution, BeyondGrip, SteerLimit, BrakeLimit, McStroke, Shimmy, HitchLoad, OffCourse, PartMargin] { put(id, Fail, None, None); }
    for id in [BumpStop, WheelLift, LongPedal, GripTarget] { put(id, Warn, None, None); }
    for (id, t) in [(Understeer, 0.0), (Wheelspin, 0.0), (EndSpeed, 5.0), (PathError, 200.0), (TrailerSway, 5.0), (Airborne, 3.0), (FrameGive, 6.0)] { put(id, Fail, Some(t), None); }
    for (id, t) in [(NearLimit, 10.0), (AbsActive, 5.0), (BrakeFade, 10.0), (Kickback, 5.0), (LightTongue, 10.0), (Spin, 12.0), (PartOverload, 4.5)] { put(id, Warn, Some(t), None); }
    for (id, t, w) in [(Oversteer, 0.0, 10.0), (Blowout, 100.0, 50.0), (Impact, 6.0, 3.0), (TireOverload, 4.0, 2.5), (DriverInjury, 1.0, 1.0), (SteerHeavy, 100.0, 80.0)] { put(id, Fail, Some(t), Some(w)); }
    Arc::new(p)
});
impl CheckProfile {
    /// A rule's setting, or the default one.
    pub fn or_base(&self, id: CheckId) -> CheckSetting { self.get(id).copied().unwrap_or_else(|| BASE.0[id as usize].unwrap()) }
}
/// The rules with the ignored ones passing.
pub fn effective_checks(p: &CheckProfile) -> CheckProfile { CheckProfile(p.0.map(|c| c.map(|c| if c.ignore == Some(true) { CheckSetting { severity: Severity::Pass, ..c } } else { c }))) }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Finding {
    pub check: CheckId, pub severity: Severity, pub text: String,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub corners: Option<Vec<CornerId>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub t: Option<f64>,
}
#[derive(Clone, Copy, Debug, Default)]
pub struct HandlingFacts { pub path_error: f64, pub sideslip: f64, pub at_lock: bool, pub sway: Option<f64>, pub jackknife: bool, pub articulation: f64, pub car_width: f64, pub track_width: Option<f64>, pub lane_car_width: Option<f64> }
#[derive(Clone, Copy, Debug)]
pub struct HitchFacts { pub load: f64, pub limit: f64, pub share: f64 }
/// What a state is judged by.
#[derive(Clone, Debug)]
pub struct StateFacts<'a> {
    pub result: Option<&'a VehicleResult>, pub lateral_g: f64, pub rollover_g: f64, pub brake_force: f64, pub required_g: f64, pub available_g: f64,
    pub steer: Option<SteerNeed>, pub handling: Option<HandlingFacts>, pub frame: Option<FrameClearance>, pub hitch: Option<HitchFacts>,
}
fn pct(x: f64) -> String { format!("{}%", fixed(x * 100.0, 0)) }
fn names(ids: &[usize]) -> String { ids.iter().map(|&k| NAMES[k]).collect::<Vec<_>>().join(", ") }
fn which(f: impl Fn(usize) -> bool) -> Vec<usize> { (0..4).filter(|&k| f(k)).collect() }
/// Only the texts someone will read are written (`text_for`).
struct Findings<'a> { out: Vec<Finding>, profile: &'a CheckProfile, text_for: &'a dyn Fn(CheckId) -> bool }
impl Findings<'_> {
    fn add(&mut self, check: CheckId, corners: &[usize], text: impl FnOnce() -> String) {
        let severity = self.profile.or_base(check).severity;
        if severity == Severity::Pass { return; }
        self.out.push(Finding { check, severity, text: if (self.text_for)(check) { text() } else { String::new() }, corners: if corners.is_empty() { None } else { Some(corners.iter().map(|&k| CornerId::of(k)).collect()) }, t: None });
    }
}
pub fn classify_state(f: &StateFacts, profile: &CheckProfile, text_for: &dyn Fn(CheckId) -> bool) -> Vec<Finding> {
    use CheckId::*;
    let mut o = Findings { out: vec![], profile, text_for };
    if f.required_g > f.available_g * 1.001 { o.add(BeyondGrip, &[], || format!("Needs {} g, the tires give at most about {} g: no suspension can pass this", fixed(f.required_g, 2), fixed(f.available_g, 2))); }
    if let Some(st) = &f.steer {
        if st.none { o.add(SteerLimit, &[], || "No steered wheels (or the rack doesn't turn them): the car can't follow the turn".into()); }
        else if let (true, Some(off)) = (st.over, st.off_line) {
            o.add(SteerLimit, &[], || format!("Steering at full lock to get back to the line ({} m {} of it): it asks {}° at the road wheels{}; full lock gives {}°", fixed(off.abs(), 2), if off > 0.0 { "left" } else { "right" }, fixed(st.wheel_angle.abs(), 1),
                match st.turn_angle { Some(a) if a != 0.0 => format!(", the turn itself {}°", fixed(a.abs(), 1)), _ => " on a straight".into() }, fixed(st.max_angle, 1)));
        } else if st.over {
            o.add(SteerLimit, &[], || format!("Too tight for the steering: needs {}° at the road wheels{}{}; full lock gives {}°", fixed(st.wheel_angle.abs(), 1),
                if st.slip.abs() > 0.05 { format!(" ({}{}° of it for the tires' slip)", if st.slip > 0.0 { "+" } else { "−" }, fixed(st.slip.abs(), 1)) } else { String::new() },
                if st.rack.is_finite() { format!(" (rack {} mm, limit ±{} mm)", fixed(st.rack.abs(), 1), fixed(st.limit, 0)) } else { String::new() }, fixed(st.max_angle, 1)));
        }
    }
    if let Some(hd) = &f.handling {
        let lane = lane_share(profile.threshold(PathError));
        let width = if hd.car_width > 0.0 { hd.car_width } else { 1.4 };
        let track = track_of(hd.track_width, lane, width, hd.lane_car_width);
        let allowed = (track - width) / 2.0;
        if allowed < 0.0 { o.add(PathError, &[], || format!("The car ({} m wide over its tires) is wider than the track ({} m)", fixed(width, 2), fixed(track, 2))); }
        else if hd.path_error.abs() > allowed {
            o.add(PathError, &[], || {
                let what = if hd.track_width.is_some_and(|w| w > 0.0) { format!("the car's edges within the track, {} m wide", fixed(track, 2)) }
                    else { format!("a lane {} % of the car's width{}", num(round(lane * 100.0)), if hd.lane_car_width.is_some_and(|c| c > 0.0 && (c - width).abs() > 0.0005) { format!(" as the optimizing began ({} m)", fixed(track, 2)) } else { String::new() }) };
                format!("{} m off the line ({} of the path; allowed {} m: {what}){}", fixed(hd.path_error.abs(), 2), if hd.path_error > 0.0 { "left" } else { "right" }, fixed(allowed, 2), if hd.at_lock { ", steering at full lock" } else { "" })
            });
        }
        if hd.sideslip.abs() > profile.threshold(Spin).unwrap_or(12.0) { o.add(Spin, &[], || format!("Sideslip {}°: the car slides sideways / spins", fixed(hd.sideslip.abs(), 1))); }
        if hd.jackknife { o.add(TrailerSway, &[], || format!("The trailer jackknifes (articulation {}°)", fixed(hd.articulation.abs(), 0))); }
        else if let Some(s) = hd.sway.filter(|&s| s > profile.threshold(TrailerSway).unwrap_or(5.0)) { o.add(TrailerSway, &[], || format!("Trailer sway ±{}°", fixed(s, 1))); }
    }
    if let Some(hi) = &f.hitch {
        let least = profile.threshold(LightTongue).unwrap_or(10.0);
        if hi.share * 100.0 < least { o.add(LightTongue, &[], || format!("Tongue weight is {} % of the trailer: below {} % a trailer tends to sway", fixed(hi.share * 100.0, 0), fixed(least, 0))); }
        if hi.limit > 0.0 && hi.load > hi.limit * (1.0 + 1e-6) { o.add(HitchLoad, &[], || format!("Hitch load {} N is above its rating ({} N)", fixed(hi.load, 0), fixed(hi.limit, 0))); }
    }
    let Some(r) = f.result.filter(|r| r.converged) else { o.add(NoSolution, &[], || "The car can't settle in this state".into()); return o.out };
    if r.unmet.accel { o.add(SpeedNotReached, &[], || "No powered wheels: the car cannot accelerate (or hold speed uphill)".into()); }
    if r.unmet.brake { o.add(SpeedNotReached, &[], || "No braked wheels: the car cannot slow down".into()); }
    if let (true, Some(b)) = (r.unmet.brake_capacity, &r.brake_pedal) { o.add(BrakeLimit, &[], || format!("The brakes can't make this braking: it needs {} N of pedal force, the most is {} N", if b.needed.is_finite() { fixed(b.needed, 0) } else { "∞".into() }, fixed(b.max, 0))); }
    if f.lateral_g.abs() > f.rollover_g { o.add(Rollover, &[], || format!("Cornering {} g is beyond the rollover threshold ({} g)", fixed(f.lateral_g.abs(), 2), fixed(f.rollover_g, 2))); }
    if let Some(g) = &r.grip {
        let reserve = profile.threshold(NearLimit).unwrap_or(10.0) / 100.0;
        let near = which(|k| g.corners[k].utilization > 1.0 - reserve && g.corners[k].utilization <= 1.0);
        if !near.is_empty() { o.add(NearLimit, &near, || format!("{} above {} grip use (max {})", names(&near), pct(1.0 - reserve), pct(near.iter().fold(-INF, |a, &k| max(a, g.corners[k].utilization))))); }
        let fin = |x: f64| if x.is_finite() { x } else { 0.0 };
        let ax = Ends { front: fin(g.axles.front), rear: fin(g.axles.rear) };
        let u_allow = 1.0 + profile.threshold(Understeer).unwrap_or(0.0) / 100.0;
        if ax.front > u_allow { o.add(Understeer, &[FL, FR], || format!("Front axle at {} of its grip: understeer, the car runs wide", pct(ax.front))); }
        let o_allow = 1.0 + profile.threshold(Oversteer).unwrap_or(0.0) / 100.0;
        let front_reserve = profile.threshold2(Oversteer).unwrap_or(10.0) / 100.0;
        if ax.rear > o_allow { o.add(Oversteer, &[RL, RR], || format!("Rear axle at {} of its grip: oversteer, the rear slides", pct(ax.rear))); }
        else if ax.rear > 1.0 && ax.front > 1.0 - front_reserve { o.add(Oversteer, &[RL, RR], || format!("Rear sliding ({}) with too little front grip left to catch it (front at {})", pct(ax.rear), pct(ax.front))); }
        let w_allow = 1.0 + profile.threshold(Wheelspin).unwrap_or(0.0) / 100.0;
        let spin = which(|k| r.corners[k].drive_force > 0.0 && r.corners[k].drive_force / max(g.corners[k].capacity, 1e-9) > w_allow);
        if !spin.is_empty() { o.add(Wheelspin, &spin, || format!("{} wheelspin: not enough traction", names(&spin))); }
        let abs = which(|k| g.corners[k].state == SlipState::AbsLimit);
        if !abs.is_empty() {
            o.add(AbsActive, &abs, || format!("{} at the ABS limit", names(&abs)));
            let short = abs.iter().fold(0.0, |a, &k| { let b = r.corners[k].brake_force; a + max(0.0, min(-b, -b - g.corners[k].cap_x)) });
            if f.brake_force > 0.0 && short / f.brake_force > profile.threshold(AbsActive).unwrap_or(5.0) / 100.0 {
                o.add(SpeedNotReached, &abs, || format!("ABS can only give {} of the braking asked: the car can't slow down in the distance", pct(max(0.0, 1.0 - short / f.brake_force))));
            }
        }
        let locked = which(|k| g.corners[k].state == SlipState::Locked);
        if !locked.is_empty() { o.add(Lockup, &locked, || format!("{} lock up (no ABS): sliding, no steering grip", names(&locked))); }
        for k in which(|k| g.corners[k].state == SlipState::Sliding && !(if is_front(k) { g.axles.front > u_allow } else { g.axles.rear > o_allow })) {
            o.add(if is_front(k) { Understeer } else { Oversteer }, &[k], || format!("{} sliding ({})", NAMES[k], pct(g.corners[k].utilization)));
        }
    }
    let on_stop = which(|k| r.corners[k].on_bump_stop);
    if !on_stop.is_empty() { o.add(BumpStop, &on_stop, || format!("{} on the bump stop", names(&on_stop))); }
    if let Some(c) = f.frame.filter(|c| c.clearance < 0.0) { o.add(FrameGround, &[], || format!("The frame hits the ground {} ({}) ({} mm into it)", rail_place(c.share), if c.left { "left" } else { "right" }, fixed(-c.clearance, 0))); }
    let at_limit = which(|k| r.corners[k].status != CornerStatus::Ok);
    if !at_limit.is_empty() { o.add(Bottoming, &at_limit, || at_limit.iter().map(|&k| format!("{} {}", NAMES[k], if r.corners[k].status == CornerStatus::BumpLimit { "bottoms out" } else { "tops out" })).collect::<Vec<_>>().join(", ")); }
    let lifted = which(|k| r.corners[k].tire_load < 25.0);
    if !lifted.is_empty() { o.add(WheelLift, &lifted, || format!("{} lifts off the ground", names(&lifted))); }
    let least = profile.threshold(Airborne).unwrap_or(3.0); let on = 4 - lifted.len();
    if (on as f64) < least { o.add(Airborne, &lifted, || format!("Only {on} wheel{} on the ground (at least {}): {} in the air", if on == 1 { "" } else { "s" }, num(least), names(&lifted))); }
    o.out
}
/// The rotors' heat against what the brakes can still do.
pub fn fade_findings(r: Option<&VehicleResult>, temp: Ends<f64>, factor: Ends<f64>, limit: &BrakeLimit, profile: &CheckProfile) -> Vec<Finding> {
    let mut o = Findings { out: vec![], profile, text_for: &|_| true };
    let loss = 1.0 - min(factor.front, factor.rear);
    let temps = || format!("rotors {} °C front, {} °C rear", fixed(temp.front, 0), fixed(temp.rear, 0));
    if loss * 100.0 > profile.threshold(CheckId::BrakeFade).unwrap_or(10.0) { o.add(CheckId::BrakeFade, &[], || format!("Brakes fading: {}; the pads have lost {} / {} of their grip", temps(), pct(1.0 - factor.front), pct(1.0 - factor.rear))); }
    if let Some(r) = r.filter(|r| r.converged && !r.unmet.brake_capacity) {
        let demand = |a: usize, b: usize| -(r.corners[a].brake_force + r.corners[b].brake_force);
        let need = |d: f64, c: f64| if d > 1e-9 { if c > 0.0 { (d / c) * limit.max_pedal } else { INF } } else { 0.0 };
        let needed = max(need(demand(FL, FR), limit.front * factor.front), need(demand(RL, RR), limit.rear * factor.rear));
        if needed > limit.max_pedal * (1.0 + 1e-6) { o.add(CheckId::BrakeLimit, &[], || format!("Brake fade: hot ({}) the brakes can't make this braking; it needs {} N of pedal force, the most is {} N", temps(), if needed.is_finite() { fixed(needed, 0) } else { "∞".into() }, fixed(limit.max_pedal, 0))); }
    }
    o.out
}
/// How far a state is over each rule, for the optimizer.
pub fn check_residuals(r: Option<&VehicleResult>, profile: &CheckProfile) -> Vec<f64> {
    use CheckId::*;
    let Some((r, g)) = r.filter(|r| r.converged).and_then(|r| r.grip.as_ref().map(|g| (r, g))) else { return vec![] };
    let sev = |id: CheckId| profile.get(id).map_or(Severity::Pass, |c| c.severity);
    let w = |id: CheckId| match sev(id) { Severity::Fail => 1.0, Severity::Warn => 0.3, Severity::Pass => 0.0 };
    let over = |x: f64| max(0.0, x) / 0.01;
    let mut out = vec![];
    let reserve = profile.threshold(NearLimit).unwrap_or(10.0) / 100.0;
    if w(NearLimit) != 0.0 { for k in 0..4 { out.push(w(NearLimit) * over(g.corners[k].utilization - (1.0 - reserve))); } }
    if w(Understeer) != 0.0 { out.push(w(Understeer) * over(g.axles.front - (1.0 + profile.threshold(Understeer).unwrap_or(0.0) / 100.0))); }
    if w(Oversteer) != 0.0 {
        out.push(w(Oversteer) * over(g.axles.rear - (1.0 + profile.threshold(Oversteer).unwrap_or(0.0) / 100.0)));
        if g.axles.rear > 1.0 { out.push(w(Oversteer) * over(g.axles.front - (1.0 - profile.threshold2(Oversteer).unwrap_or(10.0) / 100.0))); }
    }
    for k in 0..4 {
        let c = &r.corners[k]; let cap = max(g.corners[k].capacity, 1e-9);
        if w(Wheelspin) != 0.0 && c.drive_force > 0.0 { out.push(w(Wheelspin) * over(c.drive_force / cap - (1.0 + profile.threshold(Wheelspin).unwrap_or(0.0) / 100.0))); }
        if c.brake_force < 0.0 { let id = if g.corners[k].state == SlipState::Locked { Lockup } else { AbsActive }; if w(id) != 0.0 { out.push(w(id) * over(-c.brake_force / cap - 1.0)); } }
        if w(BumpStop) != 0.0 && c.on_bump_stop { out.push(w(BumpStop) * 5.0); }
        if w(Bottoming) != 0.0 && c.status != CornerStatus::Ok { out.push(w(Bottoming) * 20.0); }
        if sev(WheelLift) == Severity::Fail { out.push((w(WheelLift) * max(0.0, 25.0 - c.tire_load)) / 2.5); }
    }
    out
}
pub fn worst_severity(fs: &[Finding]) -> Severity { if fs.iter().any(|f| f.severity == Severity::Fail) { Severity::Fail } else if fs.iter().any(|f| f.severity == Severity::Warn) { Severity::Warn } else { Severity::Pass } }
pub fn pedal_findings(pedal: f64, stroke_use: f64, max_pedal_travel: f64, profile: &CheckProfile) -> Vec<Finding> {
    let mut o = Findings { out: vec![], profile, text_for: &|_| true };
    if stroke_use > 1.0 + 1e-9 { o.add(CheckId::McStroke, &[], || format!("The master cylinder runs out: this stop needs {} % of its stroke", fixed(100.0 * stroke_use, 0))); }
    else if max_pedal_travel > 0.0 && pedal > max_pedal_travel * (1.0 + 1e-9) { o.add(CheckId::LongPedal, &[], || format!("Long pedal: {} mm of pedal travel (most {} mm)", fixed(pedal, 0), fixed(max_pedal_travel, 0))); }
    o.out
}
