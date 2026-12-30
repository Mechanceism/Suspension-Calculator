//! Steering: from the steering wheel to each wheel's angle, what a turn needs, and the driver's hands on it.
use crate::assemble::Assembled;
use crate::fault::attempt;
use crate::jsm::*;
use crate::problem::VehicleProblem;
use crate::segments::PathKind;
use crate::suspension::steering::heading_angle;
use crate::suspension::wishbone::{at, Corner};
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CurvePoint { pub wheel: f64, pub input: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct OwnRack { pub scale: f64, pub limit: f64 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteeringSpec {
    #[serde(default)] pub steered: CorOpt<bool>, pub rack_limit: f64, pub c_factor: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub c_factor_lock: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub curve: Option<Vec<CurvePoint>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub racks: Option<CorOpt<OwnRack>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub assist: Option<CorOpt<f64>>,
}
impl SteeringSpec {
    pub fn steers(&self, id: usize) -> bool { self.steered[id] == Some(true) }
    pub fn own_rack(&self, id: usize) -> Option<OwnRack> { self.racks.as_ref().and_then(|r| r[id]) }
    /// A corner's own rack travel at the first rack's.
    pub fn corner_rack(&self, id: usize, rack: f64) -> f64 { match self.own_rack(id) { None => rack, Some(r) => { let l = r.limit.abs(); max(-l, min(l, rack * r.scale)) } } }
    /// The measured ratio, if it is one: wheel angles and inputs from center out.
    fn measured(&self) -> Option<(Vec<f64>, Vec<f64>)> {
        let c = self.curve.as_ref().filter(|c| !c.is_empty())?;
        let mut p = vec![CurvePoint { wheel: 0.0, input: 0.0 }];
        p.extend(c.iter().filter(|p| p.wheel > 0.0 && p.input > 0.0));
        p.sort_by(|a, b| a.wheel.partial_cmp(&b.wheel).unwrap_or(std::cmp::Ordering::Equal));
        if p.windows(2).any(|w| !(w[1].input > w[0].input) || !(w[1].wheel > w[0].wheel)) || p.len() < 2 { return None; }
        Some((p.iter().map(|p| p.wheel).collect(), p.iter().map(|p| p.input).collect()))
    }
    fn ends(&self) -> (f64, f64, f64) { let c0 = self.c_factor; (c0, self.c_factor_lock.filter(|&c| c > 0.0).unwrap_or(c0), or(self.rack_limit.abs(), 1.0)) }
    pub fn wheel_angle(&self, input: f64) -> f64 {
        if let Some((w, i)) = self.measured() { return sign(input) * interp(&i, &w, input.abs()); }
        let (c0, c1, l) = self.ends();
        if !(c0 > 0.0) { return f64::NAN; }
        if (c1 - c0).abs() < 1e-9 * c0 { return (input / c0) * 360.0; }
        let k = (c1 - c0) / l;
        sign(input) * (360.0 / k) * log((c0 + k * input.abs()) / c0)
    }
    pub fn input_for(&self, wheel: f64) -> f64 {
        if let Some((w, i)) = self.measured() { return sign(wheel) * interp(&w, &i, wheel.abs()); }
        let (c0, c1, l) = self.ends();
        if !(c0 > 0.0) { return f64::NAN; }
        if (c1 - c0).abs() < 1e-9 * c0 { return (wheel / 360.0) * c0; }
        let k = (c1 - c0) / l;
        sign(wheel) * (c0 / k) * (exp((k * wheel.abs()) / 360.0) - 1.0)
    }
    /// Input per steering-wheel revolution at an input.
    pub fn per_rev(&self, input: f64) -> f64 {
        if let Some((w, i)) = self.measured() {
            let (a, h) = (input.abs(), max(1e-3, or(i[i.len() - 1], 1.0) * 1e-3));
            let (w0, w1) = (interp(&i, &w, max(0.0, a - h)), interp(&i, &w, a + h));
            return if w1 > w0 { (360.0 * (a + h - max(0.0, a - h))) / (w1 - w0) } else { f64::NAN };
        }
        let (c0, c1, l) = self.ends();
        c0 + (c1 - c0) * min(1.0, input.abs() / l)
    }
}
/// A straight line between points, the end slopes beyond them.
fn interp(xs: &[f64], ys: &[f64], x: f64) -> f64 {
    let n = xs.len(); let mut i = 0;
    while i + 2 < n && x > xs[i + 1] { i += 1; }
    ys[i] + ((ys[i + 1] - ys[i]) * (x - xs[i])) / (xs[i + 1] - xs[i])
}
const DEG: f64 = 180.0 / PI;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteerNeed {
    pub rack: f64, pub rack_used: f64, pub wheel_angle: f64, pub slip: f64, pub max_angle: f64, pub steering_wheel: f64, pub limit: f64, pub over: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub off_line: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub turn_angle: Option<f64>, pub none: bool,
}
/// The steering a turn needs, with `extra` slip between the axles (rad).
pub fn steer_for_turn(p: &VehicleProblem, asm: &Assembled, path: PathKind, radius: f64, extra: f64) -> Option<SteerNeed> {
    let steering = p.steering.as_ref()?;
    if path.straight() { return None; }
    let ex = if extra.is_finite() { round(extra / 1e-5) * 1e-5 } else { 0.0 };
    let key = (path, radius.to_bits(), ex.to_bits());
    if let Some(n) = asm.made.turns.lock().unwrap().get(&key) { return Some(*n); }
    let n = turn_need(p, asm, steering, path, radius, ex);
    asm.made.turns.lock().unwrap().insert(key, n);
    Some(n)
}
fn turn_need(p: &VehicleProblem, asm: &Assembled, steering: &SteeringSpec, path: PathKind, radius: f64, extra: f64) -> SteerNeed {
    let limit = steering.rack_limit.abs();
    let sg = path.sign();
    let delta = max(0.0, atan(p.wheelbase / 1000.0 / max(radius, 0.01)) + extra);
    let none = SteerNeed { rack: f64::NAN, rack_used: 0.0, wheel_angle: sg * delta * DEG, slip: extra * DEG, max_angle: 0.0, steering_wheel: f64::NAN, limit, over: true, off_line: None, turn_angle: None, none: true };
    let front: Vec<usize> = [FL, FR].into_iter().filter(|&k| steering.steers(k)).collect();
    let rear: Vec<usize> = [RL, RR].into_iter().filter(|&k| steering.steers(k)).collect();
    let both = steering.racks.is_some() && !front.is_empty() && !rear.is_empty();
    let ids = if !front.is_empty() { &front } else { &rear };
    if ids.is_empty() { return none; }
    let target = if !front.is_empty() { 1.0 } else { -1.0 } * sg * delta;
    let mut straight = [None::<f64>; 4];
    let mut one = |id: usize, rack: f64| {
        let r = steering.corner_rack(id, rack);
        let root = p.roots[id].k();
        let Some(c) = &asm.built[root] else { return if is_left(id) { f64::NAN } else { -f64::NAN } };
        let s0 = *straight[root].get_or_insert_with(|| heading_angle(c.design().spin_axis));
        let h = |r: f64| attempt(|| { let st = c.solve(&at(0.0, r), None); if st.solve.converged() { heading_angle(st.spin_axis) - s0 } else { f64::NAN } }).unwrap_or(f64::NAN);
        if is_left(id) { h(r) } else { -h(-r) }
    };
    let mut mean = |g: &[usize], rack: f64| g.iter().fold(0.0, |a, &id| a + one(id, rack)) / g.len() as f64;
    let mut yaw = |rack: f64| if both { let a = mean(&front, rack); a - mean(&rear, rack) } else { mean(ids, rack) };
    let k = { let a = yaw(1.0); (a - yaw(-1.0)) / 2.0 };
    if !k.is_finite() || k.abs() < 1e-7 { return none; }
    let span = max(4.0 * limit, 200.0);
    let (mut r0, mut y0) = (0.0, 0.0);
    let mut r1 = max(-span, min(span, target / k));
    let mut y1 = yaw(r1);
    for _ in 0..12 {
        if !(y1.is_finite() && (y1 - target).abs() > 1e-5) { break; }
        let slope = if (y1 - y0).abs() > 1e-9 { (y1 - y0) / (r1 - r0) } else { k };
        let r2 = max(-span, min(span, r1 + (target - y1) / slope));
        r0 = r1; y0 = y1; r1 = r2; y1 = yaw(r1);
    }
    let reached = y1.is_finite() && (y1 - target).abs() < 1e-3;
    let rack = if reached { r1 } else { target / k };
    let at_limit = yaw(or(sign(rack), 1.0) * limit);
    SteerNeed {
        rack, rack_used: max(-limit, min(limit, rack)), wheel_angle: sg * delta * DEG, slip: extra * DEG, max_angle: if at_limit.is_finite() { at_limit.abs() * DEG } else { 0.0 },
        steering_wheel: if steering.c_factor > 0.0 { steering.wheel_angle(rack) } else { f64::NAN }, limit, over: !reached || rack.abs() > limit + 1e-6, off_line: None, turn_angle: None, none: false,
    }
}
/// How far a wheel turns (rad) for a rack travel.
pub fn wheel_steer_angle(c: &Corner, rack: f64) -> f64 {
    attempt(|| { let st = c.solve(&at(0.0, rack), None); if st.solve.converged() { heading_angle(st.spin_axis) - heading_angle(c.design().spin_axis) } else { f64::NAN } }).unwrap_or(f64::NAN)
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FullLock { pub rack: f64, pub inside: f64, pub outside: f64 }
/// The rack travel for a wheel angle: the inside wheel's, or both wheels' together (`span`).
pub fn rack_for_wheel_angle(c: &Corner, angle: f64, span: bool) -> Option<FullLock> {
    let s = or(sign(wheel_steer_angle(c, 1.0)), 1.0);
    let at = |l: f64| { let (i, o) = (wheel_steer_angle(c, s * l).abs(), wheel_steer_angle(c, -s * l).abs()); (i, o, if span { i + o } else { i }) };
    let mut hi = 5.0;
    while hi < 300.0 { let v = at(hi).2; if !(v.is_finite() && v < angle) { break; } hi *= 1.5; }
    let v = at(hi).2;
    if !v.is_finite() || v < angle { return None; }
    let mut lo = 0.0;
    for _ in 0..50 { let m = (lo + hi) / 2.0; let v = at(m).2; if v.is_finite() && v < angle { lo = m; } else { hi = m; } }
    let l = (lo + hi) / 2.0; let r = at(l);
    Some(FullLock { rack: l, inside: r.0, outside: r.1 })
}

/// Every wheel's angle against the rack's travel, and the angle between the axles.
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct SteerTable { pub rack: Vec<f64>, pub wheel: [Vec<f64>; 4], pub eff: Vec<f64>, pub limit: f64, pub none: bool, pub ideal: bool }
pub fn steer_table(p: &VehicleProblem, asm: &Assembled) -> Arc<SteerTable> { asm.made.steer.get_or_init(|| Arc::new(make_table(p, asm))).clone() }
pub fn make_table(p: &VehicleProblem, asm: &Assembled) -> SteerTable {
    let Some(s) = &p.steering else { return SteerTable { rack: vec![], wheel: Default::default(), eff: vec![], limit: INF, none: false, ideal: true } };
    let limit = s.rack_limit.abs();
    const N: usize = 41;
    let rack: Vec<f64> = (0..N).map(|k| -limit + (2.0 * limit * k as f64) / (N as f64 - 1.0)).collect();
    let mut wheel: [Vec<f64>; 4] = std::array::from_fn(|id| {
        let Some(c) = asm.built[p.roots[id].k()].as_ref().filter(|_| s.steers(id)) else { return vec![0.0; N] };
        rack.iter().map(|&r0| { let r = s.corner_rack(id, r0); if is_left(id) { wheel_steer_angle(c, r) } else { -wheel_steer_angle(c, -r) } }).collect()
    });
    wheel.iter_mut().for_each(|w| fill_gaps(w));
    let mean = |g: [usize; 2], k: usize| { let ids = g.into_iter().filter(|&id| s.steers(id)); let n = ids.clone().count(); if n > 0 { ids.fold(0.0, |a, id| a + wheel[id][k]) / n as f64 } else { 0.0 } };
    let eff: Vec<f64> = (0..N).map(|k| mean([FL, FR], k) - mean([RL, RR], k)).collect();
    let span = (eff[N - 1] - eff[0]).abs();
    let none = !(limit > 0.0) || !(0..4).any(|k| s.steers(k)) || !(span > 1e-4) || !eff.iter().all(|x| x.is_finite());
    SteerTable { rack, wheel, eff, limit, none, ideal: false }
}
/// Places that couldn't be solved take their nearest neighbour's.
fn fill_gaps(a: &mut [f64]) {
    let ok: Vec<bool> = a.iter().map(|x| x.is_finite()).collect();
    if !ok.iter().any(|&o| o) { a.fill(0.0); return; }
    let good = |i: isize| i >= 0 && (i as usize) < ok.len() && ok[i as usize];
    for i in 0..a.len() {
        if ok[i] { continue; }
        let (i, mut j) = (i as isize, 1);
        while !good(i - j) && !good(i + j) { j += 1; }
        a[i as usize] = a[(if good(i - j) { i - j } else { i + j }) as usize];
    }
}
/// A straight line between points, flat beyond them.
fn lerp(n: usize, xs: impl Fn(usize) -> f64, ys: impl Fn(usize) -> f64, x: f64) -> f64 {
    if x <= xs(0) { return ys(0); }
    if x >= xs(n - 1) { return ys(n - 1); }
    let (mut lo, mut hi) = (0, n - 1);
    while hi - lo > 1 { let m = (lo + hi) >> 1; if xs(m) <= x { lo = m; } else { hi = m; } }
    let w = xs(hi) - xs(lo);
    ys(lo) + if w > 0.0 { ((ys(hi) - ys(lo)) * (x - xs(lo))) / w } else { 0.0 }
}
#[derive(Clone, Copy, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RackFor { pub rack: f64, pub needed: f64, pub at_lock: bool }
impl SteerTable {
    /// The rack travel for an angle between the axles.
    pub fn rack_for(&self, eff: f64) -> RackFor {
        if self.ideal || self.none { return RackFor { rack: 0.0, needed: f64::NAN, at_lock: self.none && eff.abs() > 1e-3 }; }
        let n = self.eff.len();
        let inc = self.eff[n - 1] >= self.eff[0];
        let i = |k: usize| if inc { k } else { n - 1 - k };
        let (e, r) = (|k: usize| self.eff[i(k)], |k: usize| self.rack[i(k)]);
        let (lo, hi) = (e(0), e(n - 1));
        if eff >= lo && eff <= hi { let rack = lerp(n, e, r, eff); return RackFor { rack, needed: rack, at_lock: false }; }
        let end = if eff > hi { n - 1 } else { 0 };
        let k = (e(n - 1) - e(0)) / (r(n - 1) - r(0));
        RackFor { rack: r(end), needed: r(end) + (eff - e(end)) / or(k, 1e-9), at_lock: true }
    }
    pub fn wheel_angles(&self, rack: f64, eff_ideal: f64) -> [f64; 4] {
        if self.ideal { return [eff_ideal, eff_ideal, 0.0, 0.0]; }
        if self.none { return [0.0; 4]; }
        std::array::from_fn(|id| lerp(self.rack.len(), |k| self.rack[k], |k| self.wheel[id][k], rack))
    }
    /// A wheel's angle, and the angle between the axles, at a rack's travel (the ends' beyond them).
    pub fn wheel_at(&self, id: usize, rack: f64) -> f64 { lerp(self.rack.len(), |k| self.rack[k], |k| self.wheel[id][k], rack) }
    pub fn eff_in(&self, rack: f64) -> f64 { lerp(self.rack.len(), |k| self.rack[k], |k| self.eff[k], rack) }
    pub fn eff_at(&self, rack: f64, eff_ideal: f64) -> f64 { if self.ideal { eff_ideal } else if self.none { 0.0 } else { lerp(self.rack.len(), |k| self.rack[k], |k| self.eff[k], rack) } }
}
pub const KINEMATIC_SPEED: f64 = 3.0;
/// How far to the side the road goes over a distance ahead.
pub fn path_offset(kappa_at: impl Fn(f64) -> f64, s: f64, d: f64) -> (f64, f64) {
    let ds = d / 10.0; let (mut psi, mut y) = (0.0, 0.0);
    for j in 0..10 { let k = kappa_at(s + (j as f64 + 0.5) * ds); let mid = psi + (k * ds) / 2.0; y += sin(mid) * ds; psi += k * ds; }
    (y, psi)
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct DriverSpec { #[serde(default, skip_serializing_if = "Option::is_none")] pub preview: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub lag: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub rate: Option<f64> }
#[derive(Clone, Copy, Debug)]
pub struct SteerRates { pub up: f64, pub down: f64, pub pushed: f64, pub back: f64 }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteerState { pub delta: f64, pub rack: f64, #[serde(with = "crate::json::nan")] pub cmd: f64, pub at_lock: bool, pub want: f64 }
/// The hands turning toward a command for one step.
pub fn steer_step(t: &SteerTable, st: &mut SteerState, mut cmd: f64, h: f64, d: &DriverSpec, lim: Option<SteerRates>) {
    let (rate, lag) = (d.rate.unwrap_or(0.9), d.lag.unwrap_or(0.05));
    if !t.ideal && !t.none {
        let (l, r) = (t.eff_at(t.limit, 0.0), t.eff_at(-t.limit, 0.0));
        cmd = max(min(l, r) - 0.1, min(max(l, r) + 0.1, cmd));
    }
    let want = (cmd - st.delta) / lag;
    let (hi, lo) = match lim { Some(l) if l.pushed != 0.0 => (l.pushed * l.back, l.pushed * l.back), Some(l) => (min(rate, l.up), -min(rate, l.down)), None => (rate, -rate) };
    let next = st.delta + h * max(lo, min(hi, want));
    let rk = t.rack_for(next);
    st.want = cmd;
    st.cmd = if t.ideal { f64::NAN } else { t.rack_for(cmd).needed };
    st.rack = rk.rack; st.at_lock = rk.at_lock;
    st.delta = t.eff_at(rk.rack, next);
}
