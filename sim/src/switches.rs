//! Round 38, step 5: the Switches that work by themselves. Each holds what the car has with each of its inputs (the
//! brakes' split, the steering, the aero); during a run the input follows a signal, changing over a set time.
use crate::assemble::Assembled;
use crate::jsm::*;
use crate::problem::VehicleProblem;
use crate::signals::{SignalOp, SignalSource};
use crate::steer::*;
use crate::steer_torque::*;
use crate::v3::*;
use crate::vehicle::brakes::{bias_at, BiasCurve};
use crate::world::AirSpec;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SwitchKind { Steer, Brake, Air }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BrakeSet { pub bias: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub curve: Option<BiasCurve>, pub abs: Cor<bool>, pub abs_low: Cor<bool> }
/// What the car has with one input passed on (the kind's own; no aero: none).
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct SwitchSet {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub brake: Option<BrakeSet>, #[serde(default, skip_serializing_if = "Option::is_none")] pub steering: Option<SteeringSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub aero: Option<AirSpec>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct AutoSwitch {
    pub kind: SwitchKind, /** The signal it goes by (none: 0, the first input). */ #[serde(default)] pub signal: Option<String>,
    /** Where each input after the first takes over, lowest first. */ pub at: Vec<f64>, /** How long a change takes, s. */ pub blend: f64,
    /** The input the car itself is described with. */ pub pick: usize, pub sets: Vec<SwitchSet>,
}
impl AutoSwitch { pub fn input_at(&self, x: f64) -> usize { min(self.at.iter().filter(|&&a| x >= a).count() as f64, self.sets.len().saturating_sub(1) as f64) as usize } }

/// How much of each input of each switch there is now.
pub type Mix = Vec<Vec<f64>>;
/// The mix a step on: toward each switch's input now (`fresh`: there at once).
pub fn mix_step(sw: &[AutoSwitch], mix: &mut Mix, value: impl Fn(&str) -> f64, h: f64, fresh: bool) {
    if mix.len() != sw.len() { *mix = sw.iter().map(|s| (0..s.sets.len()).map(|i| if i == s.pick { 1.0 } else { 0.0 }).collect()).collect(); }
    for (s, w) in sw.iter().zip(mix.iter_mut()) {
        if w.is_empty() { continue; }
        let to = s.input_at(s.signal.as_deref().map_or(0.0, &value));
        if w[to] == 1.0 { continue; }
        let step = if fresh || !(s.blend > 0.0) { 1.0 } else { min(1.0, h / s.blend) };
        // (What the new input gains the others lose, in proportion: always 1 together.)
        let was = 1.0 - w[to]; let left = if step >= was - 1e-9 { 0.0 } else { was - step };
        for (i, x) in w.iter_mut().enumerate() { *x = if i == to { 1.0 - left } else { *x * left / was }; }
    }
}
/// What a kind is made of now: how much of the car as described (`None`) and of each input's set.
pub fn parts_of(sw: &[AutoSwitch], mix: &Mix, kind: SwitchKind) -> Vec<(f64, Option<(usize, usize)>)> {
    let mut own = 1.0; let mut out = vec![];
    for (j, (s, w)) in sw.iter().zip(mix).enumerate() { if s.kind == kind { for (i, &x) in w.iter().enumerate() { if i != s.pick && x != 0.0 { own -= x; out.push((x, Some((j, i)))); } } } }
    if own.abs() > 1e-9 { out.insert(0, (own, None)); }
    out
}
/// The most of them.
pub fn most_of(parts: &[(f64, Option<(usize, usize)>)]) -> Option<(usize, usize)> { parts.iter().fold((0.0, None), |a, p| if p.0 > a.0 { *p } else { a }).1 }
/// A set's place in the list of all the switches' sets.
pub fn flat(sw: &[AutoSwitch], at: (usize, usize)) -> usize { sw[..at.0].iter().fold(0, |a, s| a + s.sets.len()) + at.1 }

/// The steering with one input: the car with it, its table and its levers.
#[derive(Debug)]
pub struct SteerSet { pub p: Arc<VehicleProblem>, pub table: Arc<SteerTable>, pub levers: Option<Arc<SteerLevers>> }
pub fn steer_sets(p: &VehicleProblem, asm: &Assembled) -> Arc<Vec<Option<SteerSet>>> {
    asm.made.steer_sets.get_or_init(|| Arc::new(p.switches.iter().flat_map(|s| s.sets.iter().enumerate().map(move |(i, x)| (s, i, x))).map(|(s, i, x)| {
        let spec = x.steering.clone().filter(|_| s.kind == SwitchKind::Steer && i != s.pick)?;
        let q = VehicleProblem { steering: Some(spec), switches: vec![], ..p.clone() };
        let table = Arc::new(make_table(&q, asm));
        let levers = if q.steer_system.is_some() { make_levers(&q, asm, &table).map(Arc::new) } else { None };
        Some(SteerSet { p: Arc::new(q), table, levers })
    }).collect())).clone()
}
/// Tables mixed: each wheel's angle at the same turn of the steering wheel.
pub fn mix_tables(of: &[(f64, &SteerTable)]) -> SteerTable {
    let limit = of.iter().fold(0.0, |a, x| a + x.0 * x.1.limit);
    let n = of.iter().fold(2, |a, x| std::cmp::max(a, x.1.rack.len()));
    let rack: Vec<f64> = (0..n).map(|k| -limit + (2.0 * limit * k as f64) / (n as f64 - 1.0)).collect();
    let sum = |f: &dyn Fn(&SteerTable, f64) -> f64| -> Vec<f64> { rack.iter().map(|&r| of.iter().filter(|x| !x.1.rack.is_empty()).fold(0.0, |a, x| a + x.0 * f(x.1, r))).collect() };
    let wheel: [Vec<f64>; 4] = std::array::from_fn(|id| sum(&|t, r| t.wheel_at(id, r)));
    let eff = sum(&|t, r| t.eff_in(r));
    let none = !(limit > 0.0) || !((eff[n - 1] - eff[0]).abs() > 1e-4) || !eff.iter().all(|x| x.is_finite());
    SteerTable { rack, wheel, eff, limit, none, ideal: false }
}
pub fn mix_levers(of: &[(f64, Option<&SteerLevers>)], rack: &[f64]) -> Option<SteerLevers> {
    let ids: Vec<usize> = (0..4).filter(|id| of.iter().any(|x| x.1.is_some_and(|l| l.ids.contains(id)))).collect();
    if ids.is_empty() { return None; }
    let mut levers: [Vec<Option<Lever>>; 4] = Default::default();
    for &id in &ids {
        levers[id] = rack.iter().map(|&r| {
            let mut out: Option<Lever> = None; let mut d = 0.0; let mut most = 0.0;
            for (w, l) in of { if let Some(x) = l.filter(|l| l.ids.contains(&id)).and_then(|l| l.at(id, r)) { d += w * x.d; if out.is_none() || *w > most { most = *w; out = Some(x); } } }
            out.map(|x| Lever { d, ..x })
        }).collect();
    }
    Some(SteerLevers { ids, rack: rack.to_vec(), levers })
}
/// The brakes' split now: the inputs' own, by how much of each there is.
#[derive(Clone, Default)]
pub struct Split { pub of: Vec<(f64, f64, Option<BiasCurve>)> }
impl Split {
    pub fn at(&self, force: f64) -> f64 { self.of.iter().fold(0.0, |a, x| a + x.0 * bias_at(x.1, x.2.as_ref(), force)) }
    /// The most braking with neither axle past its grip.
    pub fn most(&self, front: f64, rear: f64) -> f64 {
        let ok = |f: f64| { let b = min(0.999, max(0.001, self.at(f))); f * b <= front + 1e-9 && f * (1.0 - b) <= rear + 1e-9 };
        let (mut lo, mut hi) = (0.0, max(0.0, front) + max(0.0, rear));
        if ok(hi) { return hi; }
        for _ in 0..40 { let mid = (lo + hi) / 2.0; if ok(mid) { lo = mid; } else { hi = mid; } }
        lo
    }
}
impl VehicleProblem {
    /// The aero at a steady speed: a Switch that goes by the speed itself has the input of that speed.
    pub fn aero_at(&self, v: f64) -> Option<&AirSpec> {
        for s in &self.switches {
            if s.kind != SwitchKind::Air { continue; }
            let by_speed = s.signal.as_ref().and_then(|id| self.signals.iter().rev().find(|n| n.id == *id)).is_some_and(|n| n.op == SignalOp::Input && n.source.unwrap_or_default() == SignalSource::Speed);
            if !by_speed { continue; }
            let i = s.input_at(max(0.0, v) * 3.6);
            if i != s.pick { return s.sets[i].aero.as_ref(); }
        }
        self.aero.as_ref()
    }
}
