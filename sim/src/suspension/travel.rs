//! The spring's work through the wheel's travel: loads, the resting position, the travel's limits.
use super::wishbone::*;
use crate::jsm::*;
use crate::math::illinois;
use crate::solver::Poses;
use crate::spring::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TravelLimits { pub droop: Option<f64>, pub bump: Option<f64> }
pub fn damper_travel_limits(c: &Corner, min_length: f64, max_length: f64, rack: f64, range: f64) -> TravelLimits {
    let length_at = |t: f64, warm: Option<&Poses>| { let s = c.solve(&at(t, rack), warm); let l = if s.solve.status == crate::solver::SolveStatus::NotConverged { None } else { s.spring_length() }; (s, l) };
    let search = |dir: f64, target: f64| -> Option<f64> {
        let step = 2.0;
        let mut prev = length_at(0.0, None);
        let sign0 = sign(prev.1? - target);
        let mut t = step;
        while t <= range {
            let cur = length_at(dir * t, Some(&prev.0.poses));
            if sign(cur.1? - target) != sign0 {
                let (mut lo, mut hi) = (dir * (t - step), dir * t);
                let mut warm = prev.0.poses;
                for _ in 0..40 {
                    let mid = (lo + hi) / 2.0;
                    let m = length_at(mid, Some(&warm));
                    let Some(l) = m.1 else { break };
                    warm = m.0.poses;
                    if sign(l - target) == sign0 { lo = mid; } else { hi = mid; }
                }
                return Some((lo + hi) / 2.0);
            }
            prev = cur;
            t += step;
        }
        None
    };
    TravelLimits { droop: search(-1.0, max_length), bump: search(1.0, min_length) }
}
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WheelLoad { pub travel: f64, pub state: CornerState, pub length: f64, pub spring_force: f64, pub motion_ratio: f64, pub wheel_force: f64,
    /// The second spring's push (N), when the corner has one; it is in the wheel's force.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub second_force: Option<f64> }
pub fn wheel_load_at(c: &Corner, spec: &SpringSpec, travel: f64, rack: f64, warm: Option<&Poses>) -> WheelLoad {
    let h = 0.25;
    let s = c.solve(&at(travel, rack), warm);
    let m = c.solve(&at(travel - h, rack), Some(&s.poses));
    let p = c.solve(&at(travel + h, rack), Some(&s.poses));
    let len = |x: &CornerState| x.spring_length().unwrap_or_else(|| { crate::fault::raise("Corner has no spring mounts"); f64::NAN });
    let l = len(&s);
    let rise = p.points.contact.y - m.points.contact.y;
    let motion_ratio = -(len(&p) - len(&m)) / rise;
    let f = spring_force(spec, l);
    let mut wheel_force = f * motion_ratio;
    let second_force = c.second().and_then(|u| {
        let f2 = max(0.0, u.spring_rate? * (u.free_length? - s.second_length()?));
        wheel_force += f2 * -(p.second_length()? - m.second_length()?) / rise;
        Some(f2)
    });
    WheelLoad { travel, state: s, length: l, spring_force: f, motion_ratio, wheel_force, second_force }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum EquilibriumStatus { Ok, DroopLimit, BumpLimit }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Equilibrium { pub status: EquilibriumStatus, pub travel: f64, pub load: WheelLoad, pub wheel_rate: f64 }
pub fn solve_equilibrium(c: &Corner, spec: &SpringSpec, sprung_load: f64, range: [f64; 2], rack: f64, guess: Option<f64>) -> Equilibrium {
    use EquilibriumStatus::*;
    if let Some(g) = guess.filter(|&g| g > range[0] && g < range[1]) {
        let narrow = [max(range[0], g - 8.0), min(range[1], g + 8.0)];
        let r = solve_equilibrium(c, spec, sprung_load, narrow, rack, None);
        if r.status == Ok || (r.status == DroopLimit && narrow[0] == range[0]) || (r.status == BumpLimit && narrow[1] == range[1]) { return r; }
    }
    let [lo, hi] = range;
    let warm = std::cell::RefCell::new(None::<Poses>);
    let load_at = |t: f64| { let w = wheel_load_at(c, spec, t, rack, warm.borrow().as_ref()); *warm.borrow_mut() = Some(w.state.poses.clone()); w };
    let rate_at = |t: f64| { let (a, b) = (load_at(t - 0.5), load_at(t + 0.5)); (b.wheel_force - a.wheel_force) / (b.state.points.contact.y - a.state.points.contact.y) };
    let at_lo = load_at(lo);
    if at_lo.wheel_force >= sprung_load { return Equilibrium { status: DroopLimit, travel: lo, load: at_lo, wheel_rate: rate_at(lo) }; }
    let at_hi = load_at(hi);
    if at_hi.wheel_force < sprung_load { return Equilibrium { status: BumpLimit, travel: hi, load: at_hi, wheel_rate: rate_at(hi) }; }
    let t = illinois(|x| load_at(x).wheel_force - sprung_load, lo, hi, at_lo.wheel_force - sprung_load, at_hi.wheel_force - sprung_load, 1e-4);
    let load = load_at(t);
    Equilibrium { status: Ok, travel: t, load, wheel_rate: rate_at(t) }
}
/// The spring's free length that holds a load at a travel (what the second spring already holds taken off).
pub fn fit_free_length(c: &Corner, rate: f64, sprung_load: f64, travel: f64, rack: f64) -> f64 {
    let w = wheel_load_at(c, &SpringSpec { rate, free_length: 0.0, bump_stop_length: None, bump_stop_rate: None, bump_stop_kind: None, bump_stop_damping: None }, travel, rack, None);
    w.length + (if w.second_force.is_some() { sprung_load - w.wheel_force } else { sprung_load }) / w.motion_ratio / rate
}
