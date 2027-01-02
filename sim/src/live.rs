//! Long work the app can watch and stop: tests, the optimizers, drops, tire fits.
use crate::jobs::Workers;
use crate::json::to_js;
use crate::jsm::*;
use crate::optimize::{corner::*, least_squares::LsqInfo, rates::*, vehicle::*};
use crate::ride::PlaybackFrame;
use crate::problem::*;
use crate::score::ScoreMode;
use crate::segments::SegmentSpec;
use crate::test_run::*;
use crate::tire::fit::*;
use serde::Deserialize;
use serde_json::json;
use std::cell::{Cell, RefCell};
use std::panic::{catch_unwind, resume_unwind, AssertUnwindSafe};
use std::sync::atomic::{AtomicBool, AtomicUsize, Ordering::Relaxed};
use std::sync::{Arc, Mutex};

/// Set to stop the work that watches it.
pub type Flag = Arc<AtomicBool>;
thread_local! { static FLAGS: RefCell<Vec<Flag>> = const { RefCell::new(vec![]) }; }
/// What the work ends with when it's stopped.
struct Stopped;
/// The flags this thread's work watches (given on to the threads that help it).
pub fn flags() -> Vec<Flag> { FLAGS.with(|f| f.borrow().clone()) }
/// Run something that ends early (None) once one of the flags is set.
pub fn watching<T>(flags: Vec<Flag>, f: impl FnOnce() -> T) -> Option<T> {
    let before = FLAGS.with(|c| c.replace(flags));
    let r = catch_unwind(AssertUnwindSafe(f));
    FLAGS.with(|c| c.replace(before));
    match r { Ok(v) => Some(v), Err(e) if e.is::<Stopped>() => None, Err(e) => resume_unwind(e) }
}
/// Called all through long work: goes no further once it's stopped.
#[inline] pub fn check() { if FLAGS.with(|f| f.borrow().iter().any(|f| f.load(Relaxed))) { resume_unwind(Box::new(Stopped)); } }

/// Who asked for the work.
pub struct Watcher<'a> {
    /// Told how it goes, as JSON.
    pub tell: &'a (dyn Fn(String) + Sync),
    /// A clock, ms.
    pub now: &'a (dyn Fn() -> f64 + Sync),
    pub workers: Workers,
}
/// Lines being driven now by every test, to see whether there's a core to spare.
static DRIVING: AtomicUsize = AtomicUsize::new(0);
struct Driving;
impl Driving { fn new() -> Driving { DRIVING.fetch_add(1, Relaxed); Driving } }
impl Drop for Driving { fn drop(&mut self) { DRIVING.fetch_sub(1, Relaxed); } }

/// The frames of a drive as they come: at most every 100 ms, from the first one that changed.
struct Stream { all: Vec<Option<Arc<PlaybackFrame>>>, n: usize, dirty: usize, last: f64 }
impl Stream {
    fn add(&mut self, w: &Watcher, f: &Arc<PlaybackFrame>, i: usize) {
        self.dirty = self.dirty.min(i).min(self.n);
        if self.all.len() <= i { self.all.resize(i + 1, None); }
        self.all[i] = Some(f.clone());
        self.n = i + 1;
        let now = (w.now)();
        if now - self.last < 100.0 { return; }
        self.last = now;
        let from = self.dirty.min(self.n);
        // (Never with a hole: wait for the run to fill it.)
        let Some(frames) = self.all[from..self.n].iter().cloned().collect::<Option<Vec<_>>>() else { return };
        (w.tell)(format!("{{\"type\":\"frames\",\"from\":{from},\"frames\":{}}}", to_js(&frames)));
        self.dirty = usize::MAX;
    }
}
fn slow_text(c: LineDue) -> String { format!("the chosen line drove {} % slower than planned", num(round((c.1 / c.0 - 1.0) * 100.0))) }
/// A test. With cores to spare the smoothest line is driven alongside, in case the chosen one drives slower than
/// planned: at once with two free, or with one when it falls behind. The answer is the same as one after the other.
fn test(p: &Arc<VehicleProblem>, segments: &[SegmentSpec], opts: &TestRunOptions, stream: bool, w: &Watcher) -> TestRun {
    let geoms = p.geometries();
    let frames = Mutex::new(Stream { all: vec![], n: 0, dirty: usize::MAX, last: -INF });
    let on_frame = |f: &Arc<PlaybackFrame>, i: usize| frames.lock().unwrap_or_else(|e| e.into_inner()).add(w, f, i);
    let stage = |t: Option<String>| (w.tell)(json!({ "type": "stage", "text": t }).to_string());
    let smoothest = || { let _d = Driving::new(); run_smoothest_line(p, &geoms, segments, opts, &TestHooks::default()) };
    std::thread::scope(|s| {
        let drop_it: Flag = Default::default();
        let other = Cell::new(None);
        let alongside = |need: usize, text: &str| {
            if w.workers.0.saturating_sub(DRIVING.load(Relaxed)) < need { return; }
            if let Some(o) = other.take() { other.set(Some(o)); return; }
            let mut fl = flags(); fl.push(drop_it.clone());
            let go = &smoothest;
            other.set(Some(s.spawn(move || watching(fl, go))));
            stage(Some(text.into()));
        };
        let on_line = |v: usize| if v > 0 { alongside(2, "also driving the smoothest line alongside, in case the chosen one drives slower than planned") };
        let on_late = || alongside(1, "the chosen line is driving slower than planned: also driving the smoothest line alongside");
        let mut hooks = TestHooks { on_frame: if stream { Some(&on_frame) } else { None }, ..Default::default() };
        if w.workers.0 > 1 { hooks.on_line = Some(&on_line); hooks.on_late = Some(&on_late); }
        // Round 47, B9: every way driven, the best kept (the plan's own streamed; the others at once on the free workers).
        if compares(opts) {
            let first = { let _d = Driving::new(); run_chosen_line(p, &geoms, segments, opts, &TestHooks { on_frame: hooks.on_frame, ..Default::default() }).0 };
            stage(Some("driving the other ways too, to keep the best…".into()));
            let drive = |os: Vec<TestRunOptions>| -> Vec<TestRun> {
                let one = |o: &TestRunOptions| { let _d = Driving::new(); run_once_of(p, &geoms, segments, o) };
                if w.workers.0 <= 1 { return os.iter().map(one).collect(); }
                let got: Vec<Option<TestRun>> = std::thread::scope(|s2| {
                    let hs: Vec<_> = os.iter().map(|o| { let fl = flags(); s2.spawn(move || watching(fl, || one(o))) }).collect();
                    hs.into_iter().map(|h| match h.join() { Ok(r) => r, Err(e) => resume_unwind(e) }).collect()
                });
                check();
                got.into_iter().map(|r| r.expect("a way stopped")).collect()
            };
            let run = every_way(first, opts, segments.len(), &drive);
            drop_it.store(true, Relaxed); stage(None);
            return run;
        }
        // (Stopped halfway, the other line stops with it: it watches the same flags.)
        let (run, due) = { let _d = Driving::new(); run_chosen_line(p, &geoms, segments, opts, &hooks) };
        let Some(due) = due else { drop_it.store(true, Relaxed); stage(None); return run };
        let running = other.take();
        stage(Some(if running.is_some() { format!("{}: finishing the drive on the smoothest line…", slow_text(due)) } else { format!("driving it again on the smoothest line ({})…", slow_text(due)) }));
        let alt = running.and_then(|h| match h.join() { Ok(r) => r, Err(e) => resume_unwind(e) });
        check();
        let run = keep_better_line(run, alt.unwrap_or_else(smoothest), due);
        stage(None);
        run
    })
}
fn get<'a, T: Deserialize<'a>>(a: &'a str) -> Result<T, String> { crate::read::read(a).map_err(|e| e.to_string()) }
/// The names `run` knows.
pub const WORK: [&str; 12] = ["test", "optimizeVehicle", "optimizeCorner", "vehicleSensitivity", "tuneRates", "fitTire", "rollover", "dropHeight", "dropCheck", "dropCalibration", "reportVehicle", "vehicleMissesAt"];
/// Do a piece of work: its answer as JSON, what went wrong, or None when it was stopped.
pub fn run(name: &str, args: &str, stop: Flag, w: &Watcher) -> Option<Result<String, String>> {
    watching(vec![stop], || crate::fault::attempt(|| work(name, args, w)).and_then(|r| r))
}
fn work(name: &str, args: &str, w: &Watcher) -> Result<String, String> {
    let progress = |i: String| (w.tell)(format!("{{\"type\":\"progress\",\"info\":{i}}}"));
    let mut each = |i: LsqInfo| { progress(to_js(&i)); true };
    Ok(match name {
        "test" => {
            #[derive(Deserialize)] struct A { problem: Arc<VehicleProblem>, segments: Vec<SegmentSpec>, opts: TestRunOptions, #[serde(default)] stream: bool }
            let a: A = get(args)?;
            to_js(&test(&a.problem, &a.segments, &a.opts, a.stream, w))
        }
        "optimizeVehicle" => { #[derive(Deserialize)] struct A { problem: OptProblem } let a: A = get(args)?; to_js(&optimize_vehicle(&a.problem, TOGETHER, w.workers, &mut each)) }
        "optimizeCorner" => { #[derive(Deserialize)] struct A { problem: CornerProblem } let a: A = get(args)?; to_js(&a.problem.optimize(&mut each)) }
        "vehicleSensitivity" => { #[derive(Deserialize)] struct A { problem: OptProblem, samples: f64 } let a: A = get(args)?; to_js(&vehicle_sensitivity(&a.problem, a.samples, w.workers, &|k, n| { progress(json!({ "sample": k, "of": n }).to_string()); true })) }
        // Round 40, X11: how far off the goals are at each of several places (the Tests optimizer's tries), over the workers.
        "vehicleMissesAt" => { #[derive(Deserialize)] struct A { problem: OptProblem, xs: Vec<Vec<f64>> } let a: A = get(args)?; let o = Objective::new(&a.problem); to_js(&w.workers.map(&a.xs, |x| o.misses(x))) }
        "tuneRates" => {
            #[derive(Deserialize)] struct A { problem: VehicleProblem, tests: Vec<RateTest>, vars: Vec<RateVar>, budget: f64, batch: usize, mode: ScoreMode }
            let a: A = get(args)?;
            to_js(&tune_rates(&a.problem, &a.tests, &a.vars, a.budget, a.batch, a.mode, w.workers, &mut |i| { progress(to_js(&i)); true }))
        }
        "fitTire" => { #[derive(Deserialize)] struct A { samples: Vec<TireSample>, #[serde(default)] opts: TireFitOptions } let a: A = get(args)?; to_js(&fit_tire(&a.samples, &a.opts, &mut |stage, iteration| { check(); progress(json!({ "stage": stage, "iteration": iteration }).to_string()) })) }
        // The rest answers without news.
        _ if WORK.contains(&name) => crate::api::call(name, args)?,
        _ => return Err(format!("no such work: {name}")),
    })
}
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn stops_with_its_helpers() {
        let stop: Flag = Default::default();
        let done = AtomicUsize::new(0);
        let r = watching(vec![stop.clone()], || Workers(3).map(&(0..100).collect::<Vec<_>>(), |&i| { check(); if i == 5 { stop.store(true, Relaxed); } done.fetch_add(1, Relaxed); i }));
        assert!(r.is_none() && done.load(Relaxed) < 100);
        assert_eq!(watching(vec![], || { check(); 4 }), Some(4));
    }
}
