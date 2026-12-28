//! One number for how a test went: lower is better.
use crate::checks::*;
use crate::ride::RideMeasures;
use crate::test_run::*;
use crate::jsm::*;
use serde::{Deserialize, Serialize};

/// Found by a rule that no spring or damper can answer.
pub fn unfixable(f: &Finding) -> bool {
    use CheckId::*;
    matches!(f.check, BeyondGrip | Rollover | SteerLimit | BrakeLimit) || (f.check == SpeedNotReached && (f.text.contains("No powered wheels") || f.text.contains("No braked wheels")))
}
fn ride_score(m: &RideMeasures) -> f64 { 5.0 * m.bump_stop_time + 20.0 * m.load_variation + 0.2 * m.heave_acc_rms + 2.0 * m.max_path_error.unwrap_or(0.0) + 0.1 * m.max_sideslip.unwrap_or(0.0) }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ScoreMode { Pass, Improve, Explore }
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
pub struct TimeAsk { pub weight: f64, #[serde(rename = "ref", default)] pub ref_: Option<f64> }
pub fn test_score(r: &TestRun, mode: ScoreMode, time: Option<&TimeAsk>) -> f64 {
    let fails = r.segments.iter().flat_map(|s| &s.findings).filter(|f| f.severity == Severity::Fail && !unfixable(f)).count() as f64;
    let used = |s: &crate::plan_car::StateResult| s.grip.as_ref().map_or(1.0, |g| g.max_utilization);
    let over = r.states.iter().fold(0.0, |a, s| a + max(0.0, used(s) - 1.0));
    let avg = r.states.iter().fold(0.0, |a, s| a + used(s)) / r.states.len().max(1) as f64;
    let timed = match (time.filter(|t| t.weight > 0.0), r.time) { (Some(t), Some(s)) if s > 0.0 => (t.weight * 100.0 * s) / t.ref_.filter(|&r| r > 0.0).unwrap_or(s), _ => 0.0 };
    let ride = r.ride.as_ref().map_or(0.0, |q| if r.time.is_some() { 0.5 * q.metrics.bump_stop_time } else { ride_score(&q.metrics) });
    100.0 * fails + 10.0 * over + if mode == ScoreMode::Improve { avg } else { 0.01 * avg } + ride + timed
}
