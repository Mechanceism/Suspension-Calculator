//! Compares the time-stepped car with steps saved by the TypeScript version.
use sim::{problem::*, surface::*, world::*, segments::SegmentSpec};
use std::sync::Arc;
#[derive(serde::Deserialize)]
struct Case { name: String, problem: VehicleProblem, segs: Vec<SegmentSpec>, total: f64, h: f64, drives: Vec<Vec<f64>>, states: Vec<Vec<Option<f64>>>, com: Vec<f64>, #[serde(rename = "static")] static_load: Vec<f64>, pose: Vec<f64>, inertia: Vec<f64> }
fn flat(s: &WorldState, ftw: bool) -> Vec<f64> {
    let mut v: Vec<f64> = s.p.iter().chain(&s.o).chain(&s.q).chain(&s.v).chain(&s.w).chain(&s.qd).chain(&s.eta).chain(&s.xi).copied().collect();
    if let Some(t) = &s.trailer { v.extend(t.o); v.extend(t.w); v.extend(t.eta); }
    if ftw { v.extend(s.tw); }
    v
}
fn cmp(what: &str, a: &[f64], b: &[f64]) -> (f64, bool) {
    let mut w = 0.0f64; let mut same = a.len() == b.len();
    if !same { println!("   {what}: {} numbers, expected {}", a.len(), b.len()); }
    for (i, (x, y)) in a.iter().zip(b).enumerate() { if x != y && !(x.is_nan() && y.is_nan()) { if same { println!("   {what}[{i}]: {x} expected {y}"); } same = false; w = w.max((x - y).abs() / y.abs().max(1e-6)); } }
    (w, same)
}
fn main() {
    for f in std::env::args().skip(1) {
        let mut c: Case = match serde_json::from_str(&std::fs::read_to_string(&f).unwrap()) { Ok(c) => c, Err(e) => { println!("{f}: {e}"); continue } };
        let states: Vec<Vec<f64>> = std::mem::take(&mut c.states).into_iter().map(|s| s.into_iter().map(|x| x.unwrap_or(f64::NAN)).collect()).collect();
        let ftw = c.problem.frame_twist.is_some();
        let asm = sim::assemble::assemble_vehicle(&c.problem, &c.problem.geometries()).expect("builds"); let map = Arc::new(surface_map(&c.segs));
        let mut car = world_car(&c.problem, &asm, map);
        println!("{} — steady in {} iterations", c.name, car.c.steady.iterations);
        let p = car.c.steady.pose;
        cmp("pose", &[p.heave, p.roll, p.pitch], &c.pose); cmp("static load", &car.c.static_load, &c.static_load); cmp("inertia", &car.c.inertia, &c.inertia);
        let mut st = car.place(c.total);
        cmp("place", &flat(&st, ftw), &states[0]);
        let v = c.drives[0][9]; let r = mat_of(&st.o); st.v = [r[0][2] * v, r[1][2] * v, r[2][2] * v]; if let Some(t) = &mut st.trailer { t.w = [0.0; 3]; }
        let start = st; let mem = car.memory();
        let drives: Vec<WorldDrive> = c.drives.iter().map(|d| WorldDrive { steer: [d[0], d[1], d[2], d[3]], drive: [d[4], d[5], d[6], d[7]], brake: [d[8], d[8], d[8], d[8]], trailer_brake: d[8] }).collect();
        let mut ok = true; let mut worst = 0.0f64;
        for (i, d) in drives.iter().enumerate() {
            car.step(&mut st, c.h, Some(d));
            let (w, same) = if ok { cmp(&format!("step {i}"), &flat(&st, ftw), &states[i + 1]) } else { let a = flat(&st, ftw); (a.iter().zip(&states[i + 1]).fold(0.0, |w: f64, (x, y)| w.max((x - y).abs() / y.abs().max(1e-6))), false) };
            ok &= same; worst = worst.max(w);
        }
        let g = car.center_of_mass(&st); let gs: Vec<f64> = g.0.iter().chain(&g.1).copied().collect(); if ok { ok &= cmp("center of mass", &gs, &c.com).1; }
        let n = 20000; car.recall(&mem); st = start; let t = std::time::Instant::now();
        for i in 0..n { if i % drives.len() == 0 { st = start; car.recall(&mem); } car.step(&mut st, c.h, Some(&drives[i % drives.len()])); }
        println!("   {}; {:.2} µs a step", if ok { "every number the same".to_string() } else { format!("DIFFERENT, by up to {worst:.2e}") }, t.elapsed().as_secs_f64() / n as f64 * 1e6);
    }
}
