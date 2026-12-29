//! How high the car can drop before its suspension runs out of travel, from the energy its springs and tires can take.
use super::vehicle::*;
use crate::jsm::*;
use crate::segments::G;
use crate::spring::*;
use crate::tire::model::solve_loaded_height;
use crate::v3::*;
use serde::Serialize;

pub fn spring_energy(s: &SpringSpec, l: f64) -> f64 {
    let a = max(0.0, s.free_length - l);
    let stop = s.bump_stop_length.zip(s.bump_stop_rate.filter(|r| *r != 0.0));
    let b = stop.map_or(0.0, |x| max(0.0, x.0 - l));
    0.5 * s.rate * a * a + if b > 0.0 { 0.5 * stop.unwrap().1 * b * b } else { 0.0 }
}
#[derive(Clone, Copy, Debug, Default, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DropCorner { pub energy: f64, pub sink: f64 }
#[derive(Clone, Copy, Debug, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DropEnergy { pub height: f64, pub energy: f64, pub sink: f64, pub corners: Cor<DropCorner> }
/// `k`: how much more a real drop takes than the energy says.
pub fn drop_energy(input: &VehicleInput, rest: &VehicleResult, k: f64) -> Option<DropEnergy> {
    if !rest.converged { return None; }
    let (mut e_all, mut sw, mut w) = (0.0, 0.0, 0.0);
    let corners = Cor::from_fn(|id| {
        let (c, rc) = (&input.corners[id], &rest.corners[id]);
        let qs = rc.travel; let qb = if c.rigid { qs } else { c.table.hi() };
        let (a, b) = (c.table.at(qs), c.table.at(qb));
        let travel = max(0.0, qb - qs);
        let es = if c.rigid || !a.l.is_finite() || !b.l.is_finite() { 0.0 } else { max(0.0, spring_energy(&c.spring, b.l) - spring_energy(&c.spring, a.l)) };
        let second = c.second.as_ref().filter(|_| !c.rigid).and_then(|u| u.spring.map(|s| (s, u.at(qs, qs), u.at(qb, qb))));
        let es = second.map_or(es, |(s, x, y)| es + max(0.0, spring_energy(&s, y.l) - spring_energy(&s, x.l)));
        let fs = max(0.0, rc.tire_load);
        let fb = if c.rigid || !b.l.is_finite() { fs } else { max(fs, spring_force(&c.spring, b.l) * max(0.0, -b.dl) + second.map_or(0.0, |(s, _, y)| spring_force(&s, y.l) * max(0.0, -y.dl)) + c.unsprung_mass * G) };
        let h = |f: f64| solve_loaded_height(&c.tire.model, &c.tire.profile, b.axis.y, f).center_height;
        let (mut et, h0, n) = (0.0, h(fs), 8.0);
        let mut before = h0;
        for i in 1..=8 {
            let i = i as f64;
            let (f0, f1) = (fs + ((fb - fs) * (i - 1.0)) / n, fs + ((fb - fs) * i) / n);
            let hi = h(f1);
            et += ((f0 + f1) / 2.0) * max(0.0, before - hi);
            before = hi;
        }
        let sink = travel + max(0.0, h0 - before);
        let energy = (es + et) / 1000.0;
        e_all += energy; sw += sink * fs; w += fs;
        DropCorner { energy, sink }
    });
    let sink = if w > 0.0 { sw / w } else { 0.0 };
    Some(DropEnergy { height: (k * e_all) / (input.total_mass * G) - sink / 1000.0, energy: e_all, sink, corners })
}
/// How the energy's answer is scaled to a drop that was driven.
pub fn calibration_for(d: &DropEnergy, real: f64, mass: f64) -> Option<f64> {
    if !(d.energy > 0.0) || !real.is_finite() { return None; }
    Some(min(10.0, max(1.0, ((real + d.sink / 1000.0) * mass * G) / d.energy)))
}
