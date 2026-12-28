//! The car dropped flat onto the road: how high before something breaks or the driver is hurt.
use crate::assemble::*;
use crate::checks::*;
use crate::injury::*;
use crate::jsm::*;
use crate::part_use::PartMoment;
use crate::problem::*;
use crate::ride::energy_text;
use crate::ride_world::{turn, worst_part};
use crate::segments::{SegmentSpec, G};
use crate::surface::*;
use crate::v3::*;
use crate::vehicle::drop_energy::*;
use crate::vehicle::vehicle::solve_vehicle;
use crate::world::*;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, LazyLock};

#[derive(Clone, Debug, Serialize)]
pub struct DropBroke { pub id: CornerId, pub part: Option<String>, pub ratio: f64, pub r: f64, pub t: f64 }
#[derive(Clone, Copy, Debug, Serialize)]
pub struct DropHurt { pub beta: f64, pub axis: &'static str, pub dr: f64, pub limit: f64, pub t: f64 }
#[derive(Clone, Copy, Debug, Serialize)]
#[allow(non_snake_case)]
pub struct DropBent { pub id: CornerId, pub mm: f64, pub J: f64, pub t: f64 }
#[derive(Clone, Copy, Debug, Serialize)]
pub struct DropPeak { pub r: f64, pub id: CornerId }
#[derive(Clone, Debug, Serialize)]
pub struct DropOutcome { pub height: f64, pub landing: f64, pub broke: Option<DropBroke>, pub hurt: Option<DropHurt>, #[serde(skip_serializing_if = "Option::is_none")] pub bent: Option<DropBent>, pub peak: DropPeak, pub beta: f64, #[serde(skip_serializing_if = "std::ops::Not::not")] pub unstable: bool }
impl DropOutcome { fn failed(&self) -> bool { self.broke.is_some() || self.hurt.is_some() || self.bent.is_some() || self.unstable } }
#[derive(Clone, Debug, Serialize)]
#[serde(untagged)]
pub enum DropResult { Height { height: f64, above: bool, at: DropOutcome, past: Option<DropOutcome> }, Why { why: String } }
/// The limits, and how closely it's found. `give_at`: null: the frame never gives.
#[derive(Clone, Copy, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct DropOptions { pub break_at: f64, pub give_at: Option<f64>, pub top: f64, pub res: f64, pub after: f64, pub dt: f64 }
impl Default for DropOptions { fn default() -> Self { DropOptions { break_at: BASE.threshold(CheckId::PartOverload).unwrap_or(4.5), give_at: Some(BASE.threshold(CheckId::FrameGive).unwrap_or(6.0)), top: 3.0, res: 0.01, after: 1.0, dt: 0.002 } } }
static FLAT: LazyLock<Arc<SurfaceMap>> = LazyLock::new(|| Arc::new(surface_map(&[serde_json::from_str::<SegmentSpec>(r#"{"id":"flat","name":"","distance":40,"path":"straight","radius":0,"grade":0,"bank":0,"v0":0,"v1":0}"#).expect("a flat road")])));

pub fn drop_once(p: &VehicleProblem, asm: &Assembled, car: &mut WorldCar, height: f64, o: &DropOptions, stop: bool) -> DropOutcome {
    let h = o.dt;
    let mut st = car.place(10.0);
    st.p[2] += height;
    st.v = [0.0; 3]; st.w = [0.0; 3]; st.qd = [0.0; 4];
    let load = car.c.static_load;
    car.set_frame_give(o.give_at.map(|g| load.map(|l| g * max(l, 1.0))));
    let seat = p.seat.unwrap_or_default();
    let seat_b = [p.cg.x / 1000.0, (asm.ground_y + p.cg.height + seat.above) / 1000.0, (p.cg.z + seat.ahead) / 1000.0];
    let seat_v = |s: &WorldState| { let (r, w) = (turn(&s.o, seat_b, false), s.w); [s.v[0] + w[1] * r[2] - w[2] * r[1], s.v[1] + w[2] * r[0] - w[0] * r[2], s.v[2] + w[0] * r[1] - w[1] * r[0]] };
    let mut spine = SpineState::default();
    spine.step([0.0, 0.0, G], h);
    let mut out = DropOutcome { height, landing: 0.0, broke: None, hurt: None, bent: None, peak: DropPeak { r: 0.0, id: CornerId::FL }, beta: 0.0, unstable: false };
    let mut spell = [(0.0, -INF); 4];
    let fall = sqrt((2.0 * max(height, 0.0)) / G);
    let mut touched = -1.0;
    let end = fall + 0.5 + o.after;
    let mut n = 1.0;
    while n * h <= end {
        crate::live::check();
        let t = n * h;
        n += 1.0;
        let (v0, vz) = (seat_v(&st), st.v[2]);
        let e = car.step(&mut st, h, None);
        if !st.p.iter().chain(&st.o).chain(&st.q).all(|v| v.is_finite()) { out.unstable = true; return out; }
        if touched < 0.0 && e.tires.iter().any(|t| t.load > 1.0) { touched = t; out.landing = max(0.0, -vz); }
        let v1 = seat_v(&st);
        let f = turn(&st.o, [(v1[0] - v0[0]) / h, (v1[1] - v0[1]) / h, (v1[2] - v0[2]) / h + G], true);
        spine.step([f[2], f[0], f[1]], h);
        let m = risk_criterion(spine.response(), &MEDIUM, t);
        if m.beta > out.beta { out.beta = m.beta; }
        if m.beta > 1.0 && out.hurt.is_none() { out.hurt = Some(DropHurt { beta: m.beta, axis: ["x", "y", "z"][m.axis], dr: m.dr, limit: m.limit, t }); }
        for k in 0..4 {
            let w = &e.tires[k];
            let id = CornerId::of(k);
            let r = sqrt(w.load * w.load + w.fx * w.fx + w.fy * w.fy) / max(load[k], 1.0);
            if r > out.peak.r { out.peak = DropPeak { r, id }; }
            let s = &mut spell[k];
            if !(r > o.break_at) { s.0 = 0.0; continue; }
            if !(r > s.0) && t - s.1 < 0.01 { continue; }
            *s = (max(s.0, r), t);
            if out.broke.is_some() { continue; }
            let worst = worst_part(p, asm, k, &PartMoment { fx: w.fx, fy: w.fy, load: w.load, travel: st.q[k] * 1000.0, rack: 0.0, force: None }, load[k], o.break_at);
            let past = match worst {
                Some(w) => w.2.into_iter().fold(None, |a: Option<(Option<String>, f64)>, b| if a.as_ref().is_none_or(|a| b.1 > a.1) { Some((Some(b.0.to_string()), b.1)) } else { a }),
                None => (r / o.break_at > 1.0).then_some((None, r / o.break_at)),
            };
            if let Some((part, ratio)) = past { out.broke = Some(DropBroke { id, part, ratio, r, t }); }
        }
        let gave = car.frame_gave();
        for k in 0..4 { if gave[k].0 > 0.0 {
            let id = CornerId::of(k);
            let b = out.bent.get_or_insert(DropBent { id, mm: gave[k].0, J: gave[k].1, t });
            if b.id == id { b.mm = gave[k].0; b.J = gave[k].1; }
        } }
        if stop && out.failed() { return out; }
        if touched >= 0.0 && t > touched + o.after { break; }
    }
    out
}
fn not_on_all_four(load: [f64; 4], mass: f64) -> Option<String> {
    let light: Vec<&str> = (0..4).filter(|&k| !(load[k] > 0.05 * ((mass * G) / 4.0))).map(|k| NAMES[k]).collect();
    (!light.is_empty()).then(|| format!("{} carr{} almost no load at rest: the car doesn't rest on all four tires", light.join(", "), if light.len() > 1 { "y" } else { "ies" }))
}
/// The car alone (without its trailer), ready to drop.
fn ready(p: &VehicleProblem, asm: &Assembled) -> Result<(VehicleProblem, WorldCar), String> {
    let q = VehicleProblem { trailer: None, ..p.clone() };
    let car = world_car(&q, asm, FLAT.clone());
    match not_on_all_four(car.c.static_load, car.c.input.total_mass) { Some(why) => Err(why), None => Ok((q, car)) }
}
/// The highest drop it takes.
pub fn drop_height(p: &VehicleProblem, asm: &Assembled, o: &DropOptions) -> DropResult {
    let (q, mut car) = match ready(p, asm) { Ok(x) => x, Err(why) => return DropResult::Why { why } };
    let fails = |h: f64, car: &mut WorldCar| drop_once(&q, asm, car, h, o, true).failed();
    let (mut lo, mut hi, mut h) = (0.0, f64::NAN, 0.1);
    loop {
        if fails(h, &mut car) { hi = h; break; }
        lo = h;
        if h >= o.top { break; }
        h = min(o.top, h * 2.0);
    }
    if hi.is_nan() { return DropResult::Height { height: o.top, above: true, at: drop_once(&q, asm, &mut car, o.top, o, false), past: None }; }
    while hi - lo > o.res + 1e-9 { let mid = (lo + hi) / 2.0; if fails(mid, &mut car) { hi = mid; } else { lo = mid; } }
    let at = drop_once(&q, asm, &mut car, lo, o, false);
    DropResult::Height { height: lo, above: false, at, past: Some(drop_once(&q, asm, &mut car, hi, o, false)) }
}
#[derive(Clone, Debug, Serialize)]
pub struct DropCheck { pub height: f64, pub passes: bool, pub used: f64, pub outcome: Option<DropOutcome>, #[serde(skip_serializing_if = "Option::is_none")] pub why: Option<String>, pub text: String }
/// One drop, driven.
pub fn drop_check(p: &VehicleProblem, geoms: &Geometries, height: f64, o: &DropOptions) -> DropCheck {
    let not = |why: String| DropCheck { height, passes: false, used: f64::NAN, outcome: None, text: format!("not driven: {why}"), why: Some(why) };
    let Some(asm) = assemble_vehicle(p, geoms) else { return not("the design can’t be assembled".into()) };
    let (q, mut car) = match ready(p, &asm) { Ok(x) => x, Err(why) => return not(why) };
    let d = drop_once(&q, &asm, &mut car, height, o, false);
    let (passes, used) = (!d.failed(), max(d.peak.r / o.break_at, d.beta));
    DropCheck { height, passes, used, text: outcome_text(&d, passes, used), outcome: Some(d), why: None }
}
fn outcome_text(d: &DropOutcome, passes: bool, used: f64) -> String {
    let name = |c: CornerId| NAMES[c.k()];
    if passes { return format!("passes ({} % of the limits: {} {}× its static load, driver {} of the injury limit)", num(round(100.0 * used)), name(d.peak.id), fixed(d.peak.r, 1), fixed(d.beta, 2)); }
    if d.unstable { return "fails (the simulation went unstable)".into(); }
    let hurt = if d.hurt.is_some() { ", and the driver is hurt" } else { "" };
    if let Some(b) = &d.broke { return format!("fails: {}{} broke ({}× its rating, {} s){hurt}", name(b.id), b.part.as_ref().map_or(String::new(), |p| format!(" {p}")), fixed(b.ratio, 2), fixed(b.t, 2)); }
    if let Some(b) = &d.bent { return format!("fails: the {} frame gave way at its bump travel stop ({}, about {} mm, {} s){hurt}", name(b.id), energy_text(b.J), fixed(b.mm, 0), fixed(b.t, 2)); }
    d.hurt.map_or(String::new(), |h| format!("fails: the driver is hurt (β {}, {} s)", fixed(h.beta, 2), fixed(h.t, 2)))
}
#[derive(Clone, Copy, Debug, Serialize)]
pub struct DropCalibration { pub k: f64, pub real: f64 }
/// How much more this car takes than its springs' energy says, from a real drop.
pub fn drop_calibration_of(p: &VehicleProblem, geoms: &Geometries, o: &DropOptions) -> Option<DropCalibration> {
    let asm = assemble_vehicle(p, geoms)?;
    let DropResult::Height { height: real, .. } = drop_height(p, &asm, o) else { return None };
    let input = vehicle_input_of(p, &asm, &CaseLoad::default());
    let e = drop_energy(&input, &solve_vehicle(&input, &Default::default()), 1.0)?;
    calibration_for(&e, real, input.total_mass).map(|k| DropCalibration { k, real })
}
pub fn drop_height_of(p: &VehicleProblem, geoms: &Geometries, o: &DropOptions) -> Option<DropResult> { Some(drop_height(p, &assemble_vehicle(p, geoms)?, o)) }
