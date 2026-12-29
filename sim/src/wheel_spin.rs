//! How fast each wheel turns, for the views, the tires' heat and the engine's use.
use crate::jsm::*;
use crate::v3::*;
use crate::vehicle::vehicle::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

pub const ABS_SLIP: f64 = -0.1;
pub const AIR_LOAD: f64 = 25.0;
#[derive(Clone, Copy, Debug)]
pub struct WheelMoment { pub ground: f64, pub radius: f64, pub grip: Option<CornerGrip>, pub load: f64, pub brake: f64 }
pub type Push<'a> = Option<&'a (dyn Fn(f64) -> f64 + Send + Sync)>;
/// The tread's speed where the engine's push balances the tire's.
pub fn spin_speed(ground: f64, delivered: f64, asked: f64, push: Push) -> f64 {
    let v0 = max(0.0, ground);
    let over = if asked > 1e-9 && delivered >= 0.0 { max(0.0, asked - delivered) / max(asked, 1e-9) } else { 0.0 };
    let Some(push) = push else { return v0 * 1.1 + 15.0 * min(1.0, over) };
    let target = push(v0) * (1.0 - over);
    if !(push(v0) > 0.0) || over <= 0.0 { return v0 * 1.1; }
    let (mut lo, mut hi) = (v0, max(v0 * 2.0, v0 + 10.0));
    let mut i = 0;
    while i < 40 && push(hi) > target { hi *= 2.0; i += 1; }
    if push(hi) > target { return hi; }
    for _ in 0..40 { let m = (lo + hi) / 2.0; if push(m) > target { lo = m; } else { hi = m; } }
    max(v0 * 1.1, (lo + hi) / 2.0)
}
pub fn tread_speed(w: &WheelMoment, prev: f64, push: Push) -> f64 {
    if w.load < AIR_LOAD { return if w.brake < -1.0 { 0.0 } else { prev }; }
    let k = |x: f64| if x.is_finite() { max(-1.0, min(1.0, x)) } else { 0.0 };
    let Some(g) = &w.grip else { return w.ground };
    match g.state {
        SlipState::Locked => 0.0,
        SlipState::AbsLimit => w.ground * (1.0 + if g.slip_ratio.is_finite() && g.slip_ratio < 0.0 { k(g.slip_ratio) } else { ABS_SLIP }),
        SlipState::Wheelspin => spin_speed(w.ground, g.deliverable, g.deliverable + g.shortfall, push),
        _ => w.ground * (1.0 + k(g.slip_ratio)),
    }
}
pub fn wheel_ground_speeds(speed: f64, yaw_rate: f64, half_track: f64) -> [f64; 4] { let d = yaw_rate * half_track; [speed - d, speed + d, speed - d, speed + d] }
#[derive(Clone, Copy, Debug, Default)]
pub struct WheelSpin { pub angle: [f64; 4], pub tread: [f64; 4] }
impl WheelSpin {
    pub fn new(start: f64) -> WheelSpin { WheelSpin { angle: [0.0; 4], tread: [start; 4] } }
    pub fn step(&mut self, dt: f64, wheels: &[WheelMoment; 4], push: Push) {
        for k in 0..4 {
            let v = tread_speed(&wheels[k], self.tread[k], push);
            self.tread[k] = v;
            if dt > 0.0 { self.angle[k] += (v / max(wheels[k].radius, 0.05)) * dt; }
        }
    }
    pub fn snapshot(&self) -> Cor<f64> { Cor::from_fn(|k| self.angle[k]) }
}

/// The most torque and power the wheels took at each engine-side speed.
pub const DRIVE_BIN: f64 = 5.0;
pub type DriveBins = BTreeMap<i64, (f64, f64)>;
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct DrivePoint { pub rpm: f64, pub torque: f64, pub power: f64 }
#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DriveTire { pub drive_ask: f64, pub brake_ask: f64, pub fx: f64, pub radius: f64, pub tread: f64 }
pub fn drive_now(tires: &[Option<DriveTire>; 4]) -> Option<DrivePoint> {
    let (mut torque, mut power, mut w, mut n) = (0.0, 0.0, 0.0, 0.0);
    for t in tires.iter().flatten() {
        let r = max(t.radius, 0.05);
        w += t.tread / r; n += 1.0;
        if !(t.drive_ask > 0.0) { continue; }
        let want = t.drive_ask + t.brake_ask;
        let f = if want.abs() > 1e-9 { max(0.0, (t.fx * t.drive_ask) / want) } else { 0.0 };
        torque += f * r;
        power += f * max(0.0, t.tread);
    }
    if n == 0.0 || !(torque > 0.0) { return None; }
    let rpm = ((w / n) * 60.0) / (2.0 * PI);
    if rpm >= 0.0 { Some(DrivePoint { rpm, torque, power }) } else { None }
}
pub fn add_drive(bins: &mut DriveBins, d: Option<DrivePoint>) {
    let Some(d) = d else { return };
    match bins.entry(round(d.rpm / DRIVE_BIN) as i64) {
        std::collections::btree_map::Entry::Vacant(e) => { e.insert((d.torque, d.power)); }
        std::collections::btree_map::Entry::Occupied(mut e) => { let b = e.get_mut(); if d.torque > b.0 { b.0 = d.torque; } if d.power > b.1 { b.1 = d.power; } }
    }
}
pub fn drive_curve(bins: &DriveBins) -> Vec<DrivePoint> { bins.iter().map(|(&k, b)| DrivePoint { rpm: k as f64 * DRIVE_BIN, torque: b.0, power: b.1 }).collect() }
