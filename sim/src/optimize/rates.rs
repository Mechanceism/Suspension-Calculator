//! Tuning springs, dampers and anti-roll bars on whole tests, with as few drives as possible.
use super::search::*;
use crate::jobs::Workers;
use crate::jsm::*;
use crate::problem::*;
use crate::score::*;
use crate::segments::SegmentSpec;
use crate::test_run::*;
use crate::v3::*;
use crate::vehicle::vehicle::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RateKind { Spring, Bump, Rebound, BumpHigh, ReboundHigh, BumpKnee, ReboundKnee, Arb }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum AxleEnd { Front, Rear }
#[derive(Clone, Copy, Debug, Deserialize)]
pub struct RateVar { pub kind: RateKind, #[serde(default)] pub root: Option<CornerId>, #[serde(default)] pub axle: Option<AxleEnd>, pub lo: f64, pub hi: f64, pub value: f64 }
#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RateTest { pub segments: Vec<SegmentSpec>, pub weight: f64, pub on_fail: OnFail, #[serde(default)] pub handling: bool, #[serde(default)] pub driver_speed: bool, #[serde(default)] pub plan: Option<PlanAsk>, #[serde(default)] pub time: Option<TimeAsk> }
pub fn with_rates(p: &VehicleProblem, vars: &[RateVar], x: &[f64]) -> VehicleProblem {
    let mut q = p.clone();
    for (v, &val) in vars.iter().zip(x) {
        if let (RateKind::Arb, Some(a)) = (v.kind, v.axle) {
            match &mut (if a == AxleEnd::Front { &mut q.shared.front } else { &mut q.shared.rear }).anti_roll_bar { AntiRollBar::WheelRate { rate } => *rate = val, AntiRollBar::TorsionBar { bar_rate, .. } => *bar_rate = val, AntiRollBar::None => {} }
            continue;
        }
        let Some(d) = v.root.and_then(|r| q.designs[r.k()].as_mut()) else { continue };
        if v.kind == RateKind::Spring { d.spring_rate = val; continue; }
        let m = d.damping.get_or_insert_with(Default::default);
        match v.kind { RateKind::Bump => m.bump = val, RateKind::Rebound => m.rebound = val, RateKind::BumpHigh => m.bump_high = Some(val), RateKind::ReboundHigh => m.rebound_high = Some(val), RateKind::BumpKnee => m.bump_knee = Some(val), RateKind::ReboundKnee => m.rebound_knee = Some(val), _ => {} }
    }
    q
}
fn one_test(p: &Arc<VehicleProblem>, t: &RateTest, mode: ScoreMode) -> f64 {
    let opts = TestRunOptions { on_fail: t.on_fail, speed_limits: false, ride: true, handling: t.handling, driver_speed: t.driver_speed, plan: t.plan.clone().map(|q| PlanAsk { ladder: false, ..q }), ..Default::default() };
    let r = run_test(p, &p.geometries(), &t.segments, &opts, &Default::default());
    if r.error.is_some() { 1e4 } else { test_score(&r, mode, t.time.as_ref()) }
}
/// The tests' score, by weight.
pub fn score_tests(p: &Arc<VehicleProblem>, tests: &[RateTest], mode: ScoreMode, all: Workers) -> f64 { score_many(std::slice::from_ref(p), tests, mode, all)[0] }
fn score_many(cars: &[Arc<VehicleProblem>], tests: &[RateTest], mode: ScoreMode, all: Workers) -> Vec<f64> {
    let runs: Vec<(usize, usize)> = (0..cars.len()).flat_map(|c| (0..tests.len()).map(move |t| (c, t))).collect();
    let scores = all.map(&runs, |&(c, t)| one_test(&cars[c], &tests[t], mode));
    let tw = or(tests.iter().fold(0.0, |a, t| a + t.weight), 1.0);
    (0..cars.len()).map(|c| tests.iter().enumerate().fold(0.0, |a, (i, t)| a + t.weight * scores[c * tests.len() + i]) / tw).collect()
}
#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RateProgress { pub evaluation: usize, pub budget: usize, pub current: f64, pub best: f64, pub best_x: Vec<f64> }
#[derive(Clone, Debug, Serialize)]
pub struct RateResult { pub x: Vec<f64>, pub before: f64, pub after: f64, pub evaluations: usize, pub history: Vec<f64>, pub stopped: bool }
impl RateVar {
    fn at(&self, u: f64) -> f64 { if self.lo > 0.0 && self.hi > self.lo { self.lo * pow(self.hi / self.lo, u) } else { self.lo + (self.hi - self.lo) * u } }
    fn unit(&self, x: f64) -> f64 {
        let c = min(max(x, min(self.lo, self.hi)), max(self.lo, self.hi));
        if self.lo > 0.0 && self.hi > self.lo { log(c / self.lo) / log(self.hi / self.lo) } else { (c - self.lo) / or(self.hi - self.lo, 1.0) }
    }
}
/// `batch`: how many designs are tried before the model learns from them (part of the method, not of the computer).
#[allow(clippy::too_many_arguments)]
pub fn tune_rates(p: &VehicleProblem, tests: &[RateTest], vars: &[RateVar], budget: f64, batch: usize, mode: ScoreMode, all: Workers, on: &mut dyn FnMut(RateProgress) -> bool) -> RateResult {
    let (budget, q) = (max(2.0, round(budget)) as usize, batch.max(1));
    let score = |xs: &[Vec<f64>]| score_many(&xs.iter().map(|x| Arc::new(with_rates(p, vars, x))).collect::<Vec<_>>(), tests, mode, all);
    let mut bo = BayesOpt::new(vars.len(), 17);
    let x0: Vec<f64> = vars.iter().map(|v| v.value).collect();
    let before = score(std::slice::from_ref(&x0))[0];
    bo.observe(&vars.iter().zip(&x0).map(|(v, &x)| v.unit(x)).collect::<Vec<_>>(), before);
    let mut history = vec![before];
    let (mut best, mut best_y, mut stopped, mut k) = (x0, before, false, 1);
    while k < budget && !stopped {
        let us = if q == 1 { vec![bo.suggest()] } else { bo.suggest_batch(q.min(budget - k)) };
        let xs: Vec<Vec<f64>> = us.iter().map(|u| vars.iter().zip(u).map(|(v, &u)| v.at(u)).collect()).collect();
        for ((u, x), y) in us.iter().zip(&xs).zip(score(&xs)) {
            bo.observe(u, y);
            history.push(y);
            if y < best_y { best = x.clone(); best_y = y; }
            k += 1;
            if !on(RateProgress { evaluation: k, budget, current: y, best: best_y, best_x: best.clone() }) { stopped = true; break; }
        }
    }
    RateResult { x: best, before, after: best_y, evaluations: history.len(), history, stopped }
}
