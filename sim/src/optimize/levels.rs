//! Goals in an order (round 40): those that must be met first, then the usual ones, then those only if possible. What an
//! earlier level reached is held while the next one moves the design. With every goal on one level it's one search, as
//! without levels.
use super::least_squares::*;
use super::search::{multi_start, Started};
use crate::jsm::*;
use serde::{Deserialize, Serialize};
use std::cell::RefCell;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Level { /** Above all others (the check of what is in a goal's way). */ First, Must, #[default] Normal, IfPossible }
/// What a goal is worth in the search: its level, and the square root of its weight.
#[derive(Clone, Copy, Debug)]
pub struct Worth { pub level: Level, pub root: f64 }
/// A design judged: each goal's misses in tolerances (not weighted), and everything else (holds, limits, room, staying near).
#[derive(Clone, Debug)]
pub struct Judged { pub goals: Vec<Vec<f64>>, pub rest: Vec<f64> }
/// A goal's misses as one number, in tolerances.
pub fn rms(r: &[f64]) -> f64 { if r.is_empty() { 0.0 } else { sqrt(r.iter().fold(0.0, |a, v| a + v * v) / r.len() as f64) } }
impl Judged {
    /// Every goal by its weight, whatever its level.
    pub fn flat(self, worth: &[Worth]) -> Vec<f64> {
        let mut r = vec![];
        for (g, w) in self.goals.iter().zip(worth) { r.extend(g.iter().map(|v| w.root * v)); }
        r.extend(self.rest);
        r
    }
    fn at(self, worth: &[Worth], level: Level, caps: &[Option<f64>]) -> Vec<f64> {
        let held = HELD * worth.iter().filter(|w| w.level == level).fold(1.0, |m, w| max(m, w.root));
        let mut r = vec![];
        for ((g, w), cap) in self.goals.iter().zip(worth).zip(caps) {
            if let Some(cap) = cap { r.push(held * max(0.0, rms(g) - cap)); } else if w.level == level { r.extend(g.iter().map(|v| w.root * v)); }
        }
        r.extend(self.rest);
        r
    }
}
/// How hard an earlier level's goal pushes back once it's worse than it was, over the heaviest goal of the level being met.
const HELD: f64 = 30.0;
/// The slack a held goal has past what it reached, in tolerances (within its tolerance it's met anyway).
const SLACK: f64 = 0.05;

/// The search, level by level. `from`: where it starts, when not at the design (`x0`). `cost0` is the design's.
#[allow(clippy::too_many_arguments)]
pub fn by_levels(judge: &mut dyn FnMut(&[Vec<f64>]) -> Vec<Option<Judged>>, worth: &[Worth], x0: &[f64], from: Option<&[f64]>, lo: &[f64], hi: &[f64], o: &LsqOptions, starts: f64, on: &mut OnIteration) -> Started {
    let from = from.filter(|x| x.len() == x0.len());
    let mut levels: Vec<Level> = worth.iter().map(|w| w.level).collect();
    levels.sort();
    levels.dedup();
    if levels.len() < 2 && from.is_none() {
        return multi_start(&mut |xs| judge(xs).into_iter().map(|j| j.map(|j| j.flat(worth))).collect(), x0, lo, hi, o, starts, on);
    }
    if levels.is_empty() { levels.push(Level::Normal); }
    let clip = |x: &[f64]| x.iter().enumerate().map(|(i, &v)| min(hi[i], max(lo[i], v))).collect::<Vec<f64>>();
    let whole = |j: Option<Judged>| j.map_or(INF, |j| half2(&j.flat(worth)));
    let cost0 = whole(judge(&[clip(x0)]).pop().flatten());
    let mut caps: Vec<Option<f64>> = vec![None; worth.len()];
    let (mut x, mut iterations, mut evaluations, mut history) = (from.unwrap_or(x0).to_vec(), 0, 1, vec![]);
    let mut last: Option<Started> = None;
    for (n, &level) in levels.iter().enumerate() {
        // (What the whole list costs at the points last tried: the search itself only sees this level's.)
        let tried: RefCell<Vec<(Vec<f64>, f64)>> = RefCell::new(vec![]);
        let shown = RefCell::new(cost0);
        let s = {
            let mut f = |xs: &[Vec<f64>]| {
                let js = judge(xs);
                *tried.borrow_mut() = xs.iter().zip(&js).map(|(x, j)| (x.clone(), whole(j.clone()))).collect();
                js.into_iter().map(|j| j.map(|j| j.at(worth, level, &caps))).collect::<Vec<_>>()
            };
            let mut tell = |i: LsqInfo| {
                if let Some(t) = tried.borrow().iter().find(|t| t.0 == i.x) { *shown.borrow_mut() = t.1; }
                on(LsqInfo { iteration: iterations + i.iteration, evaluations: evaluations + i.evaluations, cost: *shown.borrow(), cost0, x: i.x })
            };
            multi_start(&mut f, &x, lo, hi, o, if n == 0 { starts } else { 1.0 }, &mut tell)
        };
        x = s.lsq.x.clone();
        iterations += s.lsq.iterations;
        evaluations += s.lsq.evaluations;
        history.extend(s.lsq.history.iter().copied());
        let stop = matches!(s.lsq.status, LsqStatus::Cancelled | LsqStatus::InfeasibleStart);
        last = Some(s);
        if stop { break; }
        if let Some(j) = judge(std::slice::from_ref(&x)).pop().flatten() {
            for ((cap, w), g) in caps.iter_mut().zip(worth).zip(&j.goals) { if w.level == level { *cap = Some(max(rms(g), 1.0) + SLACK); } }
        }
    }
    let cost = whole(judge(std::slice::from_ref(&x)).pop().flatten());
    let mut s = last.expect("a level");
    s.lsq = LsqResult { x, cost0, cost, iterations, evaluations: evaluations + 1, history, ..s.lsq };
    s
}
/// How far off each goal is (tolerances), what it costs by its weight, and what the rest costs.
#[derive(Clone, Debug, Serialize)]
pub struct Misses { pub goals: Vec<Miss>, pub rest: f64 }
#[derive(Clone, Copy, Debug, Serialize)]
pub struct Miss { pub miss: f64, pub cost: f64 }
pub fn misses(j: &Judged, worth: &[Worth]) -> Misses {
    Misses { goals: j.goals.iter().zip(worth).map(|(g, w)| Miss { miss: rms(g), cost: w.root * w.root * half2(g) }).collect(), rest: half2(&j.rest) }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// Two goals about one number, and one about another it's tied to.
    fn judge(xs: &[Vec<f64>]) -> Vec<Option<Judged>> { xs.iter().map(|x| Some(Judged { goals: vec![vec![x[0] - 10.0], vec![x[0]], vec![x[1] - x[0]]], rest: vec![] })).collect() }
    fn run(levels: [Level; 3], weights: [f64; 3]) -> Vec<f64> {
        let w: Vec<Worth> = levels.iter().zip(weights).map(|(&level, w)| Worth { level, root: w.sqrt() }).collect();
        by_levels(&mut judge, &w, &[3.0, 0.0], None, &[-50.0, -50.0], &[50.0, 50.0], &LsqOptions::default(), 1.0, &mut |_| true).lsq.x
    }
    #[test]
    fn one_level_settles_by_weight() {
        use Level::*;
        assert!((run([Normal; 3], [1.0, 1.0, 1.0])[0] - 5.0).abs() < 1e-4);
        assert!((run([Must; 3], [4.0, 1.0, 1.0])[0] - 8.0).abs() < 1e-4);
    }
    #[test]
    fn an_earlier_level_is_met_whatever_the_weights() {
        use Level::*;
        for w in [1.0, 100.0, 1e4] {
            let x = run([Must, Normal, Normal], [1.0, w, 1.0]);
            // (Within its tolerance: what is left of it goes to the others.)
            assert!((x[0] - 10.0).abs() < 1.3, "{x:?}");
            // (Beside a weight of 10 000 the search ends a little short on a goal of 1: a fiftieth of a tolerance.)
            assert!((x[1] - x[0]).abs() < 0.02, "{x:?}");
            let y = run([IfPossible, Normal, IfPossible], [w, 1.0, 1.0]);
            assert!(y[0].abs() < 1.3 && (y[1] - y[0]).abs() < 0.02, "{y:?}");
        }
    }
    #[test]
    fn it_can_start_elsewhere_and_says_what_the_design_cost() {
        let w = [Worth { level: Level::Normal, root: 1.0 }; 3];
        let s = by_levels(&mut judge, &w, &[3.0, 0.0], Some(&[40.0, 40.0]), &[-50.0; 2], &[50.0; 2], &LsqOptions::default(), 1.0, &mut |i| { assert!(i.cost0 == 33.5); true });
        assert!((s.lsq.x[0] - 5.0).abs() < 1e-4 && s.lsq.cost0 == 33.5 && (s.lsq.cost - 25.0).abs() < 1e-6);
    }
}
