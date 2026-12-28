//! The signals a design wires up: values from the drive through small operations, for the steering brakes.
use crate::jsm::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SignalSource { #[default] Speed, SteerWheel, SteerLock, RoadSteer, Throttle, Brake, LatG, LonG, Yaw, Sideslip, Slip, Load }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SignalOp { Input, Value, InRange, Scale, Abs, Add, Sub, Mul, Div, Min, Max, Gt, Lt, And, Or, Not, Nand, Nor, Xor, Xnor }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SignalNode {
    pub id: String, pub op: SignalOp, #[serde(default)] pub source: Option<SignalSource>, #[serde(default)] pub corner: Option<CornerId>, #[serde(default)] pub value: Option<f64>,
    #[serde(default)] pub lo: Option<f64>, #[serde(default)] pub hi: Option<f64>, #[serde(default)] pub a: Option<String>, #[serde(default)] pub b: Option<String>,
}
#[derive(Clone, Copy, Debug, Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct SignalFrame { pub speed: f64, pub steer_wheel: f64, pub steer_lock: f64, pub road_steer: f64, pub throttle: f64, pub brake: f64, pub lat_g: f64, pub lon_g: f64, pub yaw: f64, pub sideslip: f64, pub slip: Cor<f64>, pub load: Cor<f64> }
struct Eval<'a> { nodes: &'a [SignalNode], f: &'a SignalFrame, out: HashMap<&'a str, f64>, busy: Vec<&'a str> }
impl<'a> Eval<'a> {
    fn val(&mut self, id: &'a Option<String>) -> f64 {
        let Some(id) = id.as_deref().filter(|i| !i.is_empty()) else { return 0.0 };
        if let Some(v) = self.out.get(id) { return *v; }
        // The last of a name counts, as in the app.
        let Some(n) = self.nodes.iter().rev().find(|n| n.id == id) else { return 0.0 };
        if self.busy.contains(&id) { return 0.0; }
        self.busy.push(id);
        let x = self.one(n);
        self.busy.retain(|b| *b != id);
        let v = if x.is_finite() { x } else { 0.0 };
        self.out.insert(id, v);
        v
    }
    fn one(&mut self, n: &'a SignalNode) -> f64 {
        use SignalOp::*;
        let bit = |b: bool| if b { 1.0 } else { 0.0 };
        let truth = |x: f64| x > 0.5;
        let (lo, hi) = (n.lo.unwrap_or(0.0), n.hi.unwrap_or(1.0));
        let f = self.f;
        match n.op {
            Input => { let c = n.corner.map_or(0, |c| c.k()); match n.source.unwrap_or_default() {
                SignalSource::Speed => f.speed, SignalSource::SteerWheel => f.steer_wheel, SignalSource::SteerLock => f.steer_lock, SignalSource::RoadSteer => f.road_steer, SignalSource::Throttle => f.throttle, SignalSource::Brake => f.brake,
                SignalSource::LatG => f.lat_g, SignalSource::LonG => f.lon_g, SignalSource::Yaw => f.yaw, SignalSource::Sideslip => f.sideslip, SignalSource::Slip => f.slip[c], SignalSource::Load => f.load[c],
            } }
            Value => n.value.unwrap_or(0.0),
            InRange => { let x = self.val(&n.a); bit(x >= min(lo, hi) && x <= max(lo, hi)) }
            Scale => { let x = self.val(&n.a); if hi == lo { bit(x >= lo) } else { min(1.0, max(0.0, (x - lo) / (hi - lo))) } }
            Abs => self.val(&n.a).abs(),
            Not => bit(!truth(self.val(&n.a))),
            Div => { let d = self.val(&n.b); if d.abs() < 1e-12 { 0.0 } else { self.val(&n.a) / d } }
            _ => {
                let a = self.val(&n.a); let b = self.val(&n.b);
                match n.op {
                    Add => a + b, Sub => a - b, Mul => a * b, Min => min(a, b), Max => max(a, b), Gt => bit(a > b), Lt => bit(a < b),
                    And => bit(truth(a) && truth(b)), Or => bit(truth(a) || truth(b)), Nand => bit(!(truth(a) && truth(b))), Nor => bit(!(truth(a) || truth(b))), Xor => bit(truth(a) != truth(b)), _ => bit(truth(a) == truth(b)),
                }
            }
        }
    }
}
/// Every signal's value now.
pub fn eval_signals<'a>(nodes: &'a [SignalNode], f: &'a SignalFrame) -> HashMap<&'a str, f64> {
    let mut e = Eval { nodes, f, out: HashMap::new(), busy: vec![] };
    for n in nodes { let id = &n.id; if !e.out.contains_key(id.as_str()) && !id.is_empty() { let last = nodes.iter().rev().find(|m| m.id == *id).unwrap(); e.busy.push(id); let x = e.one(last); e.busy.retain(|b| *b != id.as_str()); e.out.insert(id, if x.is_finite() { x } else { 0.0 }); } }
    e.out
}
