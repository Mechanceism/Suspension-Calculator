//! How much of each part's strength a run uses, and when.
use crate::assemble::Assembled;
use crate::fault::attempt;
use crate::jsm::*;
use crate::problem::VehicleProblem;
use crate::suspension::effort::*;
use crate::suspension::part_forces::{tire_force_in_corner, ByPart};
use crate::suspension::strength::*;
use crate::suspension::wishbone::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PartWorst { #[serde(rename = "use")] pub used: f64, pub t: f64, pub segment: usize, pub load: PartLoad }
pub type PartUse = CorOpt<ByPart<PartWorst>>;
#[derive(Clone, Copy, Debug, Default)]
pub struct PartMoment { pub fx: f64, pub fy: f64, pub load: f64, pub travel: f64, pub rack: f64, pub force: Option<Vec3> }
/// What a tie rod holds for the parked wheel's turning (its multiple of the static load).
pub fn steer_rating(p: &VehicleProblem, asm: &Assembled, k: usize, static_load: f64) -> Option<Ratings> {
    let s = p.steering.as_ref().filter(|s| s.steers(k) && static_load > 0.0)?;
    let key = (k, static_load.to_bits());
    if let Some(r) = asm.made.ratings.lock().unwrap().get(&key) { return r.map(|m| ByPart(vec![("tie rod".into(), m)])); }
    let out = attempt(|| {
        let c = asm.built[p.roots[k].k()].as_ref()?;
        let st = c.design();
        if !st.solve.converged() { return None; }
        let t = &asm.corners[k].tire;
        tie_rod_parking_force(c, st, s.per_rev(0.0), static_load, Some(EffortTire { profile: t.profile, model: t.model.clone() }), None)
    }).ok().flatten().filter(|&f| f > 0.0).map(|f| f / static_load);
    asm.made.ratings.lock().unwrap().insert(key, out);
    out.map(|m| ByPart(vec![("tie rod".into(), m)]))
}
const TRAVEL_STEP: f64 = 5.0; const RACK_STEP: f64 = 1.5; const LOOK_EVERY: f64 = 0.01; const LOOK_SELDOM: f64 = 0.05; const NEAR: f64 = 0.6; const GROWN: f64 = 1.1;
type Bases = Arc<Mutex<HashMap<(i64, i64), Option<Arc<(Vec3, PartLoadBasis)>>>>>;
/// Kept for the next run with the same corner.
static BASES: Mutex<Vec<(CornerGeometry, Bases)>> = Mutex::new(vec![]);
fn bases_for(c: &Corner) -> Bases {
    let mut all = BASES.lock().unwrap();
    if let Some(i) = all.iter().position(|x| x.0 == c.geometry) { let x = all.remove(i); let b = x.1.clone(); all.push(x); return b; }
    let b: Bases = Default::default();
    all.push((c.geometry.clone(), b.clone()));
    if all.len() > 48 { all.remove(0); }
    b
}
struct Watched { c: Arc<Corner>, left: bool, steered: bool, est: Vec<(Str, Option<f64>)>, ratings: Option<Ratings>, top: f64, load: f64, basis: Bases }
type Str = crate::solver::Str;
/// When a corner was last looked at: the time, its force then, its most.
pub type Gate = [Option<[f64; 3]>; 4];
pub struct PartUseTracker { p: Arc<VehicleProblem>, strength: StrengthSettings, limit: f64, corners: [Option<Watched>; 4], gate: Gate, pub run: PartUse, pub segment: PartUse }
#[derive(Clone, Debug, Default)]
pub struct PartUseState { pub run: PartUse, pub gate: Gate }
impl PartUseTracker {
    pub fn new(p: &Arc<VehicleProblem>, asm: &Assembled, static_load: [f64; 4], limit: f64, ratings: impl Fn(usize, &Corner) -> Option<Ratings>) -> PartUseTracker {
        let mut gate: Gate = [None; 4];
        let corners = std::array::from_fn(|k| {
            let c = asm.built[p.roots[k].k()].as_ref()?;
            let r = attempt(|| ratings(k, c)).ok().flatten();
            attempt(|| c.part_load_basis(c.design()).map(|_| ())).ok()??;
            gate[k] = Some([-1e9, 0.0, 0.0]);
            Some(Watched { c: c.clone(), left: is_left(k), steered: p.steering.as_ref().is_some_and(|s| s.steers(k)), est: vec![], top: r.as_ref().filter(|r| !r.0.is_empty()).map_or(0.0, |r| r.top()), ratings: r, load: static_load[k], basis: bases_for(c) })
        });
        PartUseTracker { p: p.clone(), strength: p.strength.clone().unwrap_or_default(), limit, corners, gate, run: Default::default(), segment: Default::default() }
    }
    pub fn estimate(&mut self, k: usize, part: &Str) -> Option<f64> {
        let limit = self.limit;
        let w = self.corners[k].as_mut()?;
        if let Some(e) = w.est.iter().find(|e| e.0 == *part) { return e.1; }
        let x = w.ratings.as_ref().and_then(|r| r.get(part)).copied().unwrap_or(0.0);
        let e = if x > 0.0 && x >= 0.02 * w.top { Some(((x * limit) / 3.0) * max(w.load, 1.0)) } else { None };
        w.est.push((part.clone(), e));
        e
    }
    pub fn spec(&self, k: usize, part: &str) -> Option<&PartStrengthSpec> { self.corners[k].as_ref()?; self.strength.specs(k)?.get(part) }
    pub fn factor(&self, k: usize, part: &str) -> f64 { self.strength.factor_of(self.spec(k, part)) }
    pub fn run_used(&self) -> bool { (0..4).any(|k| self.run[k].is_some()) }
    pub fn save(&self) -> PartUseState { PartUseState { run: self.run.clone(), gate: self.gate } }
    pub fn restore(&mut self, s: &PartUseState) {
        for k in 0..4 { if s.run[k].is_some() { self.run[k] = s.run[k].clone(); } if self.corners[k].is_some() && s.gate[k].is_some() { self.gate[k] = s.gate[k]; } }
    }
    pub fn start_segment(&mut self) { self.segment = Default::default(); }
    pub fn step(&mut self, k: usize, at_: &PartMoment, t: f64, segment: usize) {
        let (Some(c), Some(g)) = (&self.corners[k], &mut self.gate[k]) else { return };
        let f = hypot3(at_.fx, at_.fy, at_.load);
        let dt = t - g[0];
        if !(f > g[1] * GROWN) && !(dt >= LOOK_EVERY && f >= NEAR * g[2]) && !(dt >= LOOK_SELDOM) { return; }
        *g = [t, f, max(g[2], f)];
        let tv = round(at_.travel / TRAVEL_STEP);
        let own = self.p.steering.as_ref().map_or(at_.rack, |s| s.corner_rack(k, at_.rack));
        let rk = if c.steered { round((if c.left { own } else { -own }) / RACK_STEP) } else { 0.0 };
        let key = (tv as i64, rk as i64);
        let known = c.basis.lock().unwrap().get(&key).cloned();
        let b = known.unwrap_or_else(|| {
            let made = attempt(|| { let s = c.c.solve(&at(tv * TRAVEL_STEP, rk * RACK_STEP), None); if s.solve.converged() { c.c.part_load_basis(&s).map(|b| Arc::new((s.spin_axis, b))) } else { None } }).ok().flatten();
            let mut m = c.basis.lock().unwrap();
            if m.len() > 2000 { m.clear(); }
            m.insert(key, made.clone());
            made
        });
        let Some(b) = b else { return };
        let force = at_.force.unwrap_or_else(|| tire_force_in_corner(b.0, c.left, at_.fx, at_.fy, at_.load));
        for load in c.c.loads_from(&b.1, force) {
            let e = self.estimate(k, load.part());
            let Some(used) = strength_use(&load, self.spec(k, load.part()), e).filter(|&u| u > 0.0) else { continue };
            for into in [&mut self.run, &mut self.segment] {
                let m = into[k].get_or_insert_with(|| ByPart(vec![]));
                if m.get(load.part()).is_none_or(|w| used > w.used) { m.set(load.part().clone(), PartWorst { used, t, segment, load: load.clone() }); }
            }
        }
    }
}
pub fn load_text(l: &PartLoad) -> String {
    let kn = |n: f64| format!("{} kN", fixed(n.abs() / 1000.0, if n.abs() < 10000.0 { 2 } else { 1 }));
    let way = |x: f64| if x >= 0.0 { "pulled" } else { "pushed" };
    match l {
        PartLoad::Link { axial, .. } => format!("{} {}", way(*axial), kn(*axial)),
        PartLoad::Leg { axial, axial_out, transverse, bending, mount, .. } => {
            let ax = axial_out.filter(|o| o.abs() > axial.abs()).unwrap_or(*axial);
            let bend = bending.filter(|&b| b > 1000.0).map(|b| format!(", bent {} N·m by the {}", fixed(b / 1000.0, 0), mount.as_ref().map_or("mount", |m| &m.what))).unwrap_or_default();
            format!("{} {}{}{bend}", way(ax), kn(ax), if *transverse > 1.0 && bend.is_empty() { format!(", {} across", kn(*transverse)) } else { String::new() })
        }
        PartLoad::Joint { radial, axial, .. } => format!("{} across{}", kn(*radial), if axial.abs() > 1.0 { format!(", {} along", kn(*axial)) } else { String::new() }),
        PartLoad::Other { force, .. } => kn(*force),
    }
}
