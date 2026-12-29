//! The air's forces: a simple model with or without a map of ride heights, or tables of all six components.
use crate::jsm::*;
use serde::{Deserialize, Serialize};

#[allow(non_snake_case)]
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AeroMap { #[serde(rename = "rhFront")] pub rh_front: Vec<f64>, #[serde(rename = "rhRear")] pub rh_rear: Vec<f64>, pub CdA: Vec<Vec<f64>>, pub ClAf: Vec<Vec<f64>>, pub ClAr: Vec<Vec<f64>> }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum RideHeightRef { Absolute, Change }
#[allow(non_snake_case)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Coefficients { pub CdA: f64, pub ClAf: f64, pub ClAr: f64 }
#[allow(non_snake_case)]
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AeroModel {
    #[serde(default)] pub name: String,
    #[serde(rename = "CdA")] pub CdA: f64, #[serde(rename = "ClAf")] pub ClAf: f64, #[serde(rename = "ClAr")] pub ClAr: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub map: Option<AeroMap>,
    pub ride_height_ref: RideHeightRef, pub drag_height: f64,
    #[serde(rename = "CsA", default, skip_serializing_if = "Option::is_none")] pub CsA: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub side_cp: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub roll_sens: Option<crate::v3::Ends<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub yaw_balance: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub parts: Option<Coefficients>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub six: Option<Aero6>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AeroInput { pub model: std::sync::Arc<AeroModel>, pub speed: f64, pub rho: f64 }
pub fn air_density(altitude: f64, temperature: f64) -> f64 { 101325.0 * pow(1.0 - 2.25577e-5 * altitude, 5.25588) / (287.05 * (temperature + 273.15)) }

fn lerp_table(xs: &[f64], ys: &[f64], t: &[Vec<f64>], x: f64, y: f64) -> f64 {
    let idx = |a: &[f64], v: f64| {
        if a.len() < 2 { return (0, 0.0); }
        let c = min(max(v, a[0]), a[a.len() - 1]);
        let mut i = 0;
        while i + 2 < a.len() && c > a[i + 1] { i += 1; }
        (i, (c - a[i]) / or(a[i + 1] - a[i], 1.0))
    };
    let (a, b) = (idx(xs, x), idx(ys, y));
    let v = |i: usize, j: usize| t.get(i.min(xs.len().wrapping_sub(1))).and_then(|r| r.get(j.min(ys.len().wrapping_sub(1)))).copied().unwrap_or(0.0);
    (1.0 - a.1) * ((1.0 - b.1) * v(a.0, b.0) + b.1 * v(a.0, b.0 + 1)) + a.1 * ((1.0 - b.1) * v(a.0 + 1, b.0) + b.1 * v(a.0 + 1, b.0 + 1))
}
pub fn aero_coefficients(m: &AeroModel, rh_f: f64, rh_r: f64) -> Coefficients {
    let p = m.parts.unwrap_or_default();
    match &m.map {
        None => if m.parts.is_some() { Coefficients { CdA: m.CdA + p.CdA, ClAf: m.ClAf + p.ClAf, ClAr: m.ClAr + p.ClAr } } else { Coefficients { CdA: m.CdA, ClAf: m.ClAf, ClAr: m.ClAr } },
        Some(k) => Coefficients {
            CdA: lerp_table(&k.rh_front, &k.rh_rear, &k.CdA, rh_f, rh_r) + p.CdA, ClAf: lerp_table(&k.rh_front, &k.rh_rear, &k.ClAf, rh_f, rh_r) + p.ClAf, ClAr: lerp_table(&k.rh_front, &k.rh_rear, &k.ClAr, rh_f, rh_r) + p.ClAr,
        },
    }
}

/// CdA, CsA, ClA, CmRollA, CmPitchA, CmYawA
pub type Six = [f64; 6];
/// The conditions: front and rear ride height (mm), yaw and roll (°), speed (m/s).
pub const CONDITIONS: [&str; 5] = ["rhF", "rhR", "yaw", "roll", "speed"];
#[allow(non_snake_case)]
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AeroAt {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rhF: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub rhR: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub yaw: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub roll: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub speed: Option<f64>,
}
#[allow(non_snake_case)]
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct AeroSample { pub at: AeroAt, pub CdA: f64, pub CsA: f64, pub ClA: f64, pub CmRollA: f64, pub CmPitchA: f64, pub CmYawA: f64 }
impl AeroSample {
    fn six(&self) -> Six { [self.CdA, self.CsA, self.ClA, self.CmRollA, self.CmPitchA, self.CmYawA] }
    fn value(&self, key: usize, rd: (f64, f64)) -> f64 { let a = &self.at; [a.rhF, a.rhR, a.yaw, a.roll, a.speed][key].unwrap_or([rd.0, rd.1, 0.0, 0.0, 0.0][key]) }
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AeroTable { #[serde(rename = "ref")] pub ref_: crate::v3::Vec3, pub samples: Vec<AeroSample> }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AeroPart6 { pub name: String, pub table: AeroTable }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Aero6 { pub body: Option<AeroTable>, pub parts: Vec<AeroPart6>, pub symmetric: bool }

struct Axis { key: usize, lo: f64, hi: f64, values: Vec<f64> }
/// A table with its axes found, ready to be asked.
struct Ready { samples: Vec<AeroSample>, axes: Vec<Axis>, grid: Option<Vec<usize>>, rd: (f64, f64) }
impl Ready {
    fn new(t: &AeroTable, rd: (f64, f64)) -> Ready {
        let mut axes = vec![];
        for key in 0..5 {
            let mut values: Vec<f64> = vec![];
            for s in &t.samples { let v = s.value(key, rd); if !values.contains(&v) { values.push(v); } }
            values.sort_by(|a, b| a.partial_cmp(b).unwrap());
            if values.len() > 1 { axes.push(Axis { key, lo: values[0], hi: values[values.len() - 1], values }); }
        }
        let n = axes.iter().fold(1.0, |p, a| p * a.values.len() as f64);
        let mut grid = None;
        if !axes.is_empty() && n == t.samples.len() as f64 && n <= 100000.0 {
            let mut g = vec![usize::MAX; n as usize];
            for (i, s) in t.samples.iter().enumerate() { g[Self::cell(&axes, |a| a.values.iter().position(|&v| v == s.value(a.key, rd)).unwrap())] = i; }
            if !g.contains(&usize::MAX) { grid = Some(g); }
        }
        Ready { samples: t.samples.clone(), axes, grid, rd }
    }
    fn cell(axes: &[Axis], mut f: impl FnMut(&Axis) -> usize) -> usize { axes.iter().fold(0, |c, a| c * a.values.len() + f(a)) }
    /// The coefficients, and the conditions that were outside the table.
    fn look(&self, q: [f64; 5], symmetric: bool) -> (Six, Vec<usize>) {
        if self.samples.is_empty() { return ([0.0; 6], vec![]); }
        let mut c = q; let mut mirrored = false;
        let ax = |k: usize| self.axes.iter().find(|a| a.key == k);
        if symmetric {
            let (yaw, roll) = (ax(2), ax(3));
            let (yaw1, roll1) = (yaw.is_some_and(|a| a.lo >= 0.0), roll.is_some_and(|a| a.lo >= 0.0));
            if (yaw1 && c[2] < 0.0) || (yaw.is_none() && roll1 && c[3] < 0.0) || (yaw.is_some() && !yaw1 && roll1 && c[3] < 0.0 && c[2].abs() < 1e-9) { c[2] = -c[2]; c[3] = -c[3]; mirrored = true; }
        }
        let mut outside = vec![];
        let x: Vec<f64> = self.axes.iter().map(|a| { let v = c[a.key]; if v < a.lo - 1e-9 || v > a.hi + 1e-9 { outside.push(a.key); } min(a.hi, max(a.lo, v)) }).collect();
        let mut six = if self.axes.is_empty() { self.samples[0].six() } else if let Some(g) = &self.grid { self.multilinear(g, &x) } else { self.local_linear(&x) };
        if mirrored { for k in [1, 3, 5] { six[k] = -six[k]; } }
        (six, outside)
    }
    fn multilinear(&self, g: &[usize], x: &[f64]) -> Six {
        let br: Vec<(usize, f64)> = self.axes.iter().zip(x).map(|(a, &x)| {
            let v = &a.values;
            let mut j = 0;
            while j + 2 < v.len() && x > v[j + 1] { j += 1; }
            (j, min(1.0, max(0.0, (x - v[j]) / or(v[j + 1] - v[j], 1.0))))
        }).collect();
        let mut out = [0.0; 6];
        for m in 0..1usize << self.axes.len() {
            let mut w = 1.0; let mut i = 0;
            for b in &br { w *= if (m >> i) & 1 == 1 { b.1 } else { 1.0 - b.1 }; i += 1; }
            if w == 0.0 { continue; }
            i = 0;
            let cell = Self::cell(&self.axes, |_| { let j = br[i].0 + ((m >> i) & 1); i += 1; j });
            let s = self.samples[g[cell]].six();
            for k in 0..6 { out[k] += w * s[k]; }
        }
        out
    }
    fn local_linear(&self, x: &[f64]) -> Six {
        let d = self.axes.len();
        let dist2 = |u: &[f64]| u.iter().fold(0.0, |s, v| s + v * v);
        let mut pts: Vec<(usize, Vec<f64>)> = self.samples.iter().enumerate().map(|(i, s)| (i, self.axes.iter().zip(x).map(|(a, &x)| (s.value(a.key, self.rd) - x) / or(a.hi - a.lo, 1.0)).collect())).collect();
        for p in &pts { if p.1.iter().all(|v| v.abs() < 1e-12) { return self.samples[p.0].six(); } }
        pts.sort_by(|a, b| dist2(&a.1).partial_cmp(&dist2(&b.1)).unwrap_or(std::cmp::Ordering::Equal));
        pts.truncate(2 * d + 2);
        let n = d + 1;
        let mut a = vec![vec![0.0; n]; n]; let mut b = vec![vec![0.0; n]; 6];
        for p in &pts {
            let w = 1.0 / (dist2(&p.1) + 1e-9); let s = self.samples[p.0].six();
            let mut row = vec![1.0]; row.extend(&p.1);
            for i in 0..n {
                for j in 0..n { a[i][j] += w * row[i] * row[j]; }
                for k in 0..6 { b[k][i] += w * row[i] * s[k]; }
            }
        }
        for i in 1..n { a[i][i] += 1e-9 * or(a[0][0], 1.0); }
        let mut out = [0.0; 6];
        for k in 0..6 { out[k] = solve(a.clone(), std::mem::take(&mut b[k])); }
        out
    }
}
/// The first unknown of a small system.
fn solve(mut a: Vec<Vec<f64>>, mut b: Vec<f64>) -> f64 {
    let n = b.len();
    for c in 0..n {
        let mut p = c;
        for r in c + 1..n { if a[r][c].abs() > a[p][c].abs() { p = r; } }
        a.swap(c, p); b.swap(c, p);
        let piv = or(a[c][c], 1e-30);
        for r in c + 1..n {
            let f = a[r][c] / piv;
            if f == 0.0 || f.is_nan() { continue; }
            for k in c..n { a[r][k] -= f * a[c][k]; }
            b[r] -= f * b[c];
        }
    }
    let mut x = vec![0.0; n];
    for r in (0..n).rev() {
        let mut s = b[r];
        for k in r + 1..n { s -= a[r][k] * x[k]; }
        x[r] = s / or(a[r][r], 1e-30);
    }
    x[0]
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AeroLoad { pub name: String, pub force: [f64; 3], pub moment: [f64; 3], pub at: [f64; 3], pub outside: Vec<String> }
#[derive(Clone, Copy, Debug)]
pub struct AeroState { pub rh: (f64, f64), pub rh0: (f64, f64), pub yaw: f64, pub roll: f64, pub wheelbase: f64, pub drag_z: Option<f64> }
/// The tables of a six-component model at a design ride height, ready to be asked many times.
pub struct SixReady { tables: Vec<(String, crate::v3::Vec3, Ready)>, rh0: (f64, f64) }
impl SixReady {
    pub fn new(m: &AeroModel, rh0: (f64, f64)) -> Option<SixReady> {
        let six = m.six.as_ref()?;
        let rd = if m.ride_height_ref == RideHeightRef::Change { (0.0, 0.0) } else { rh0 };
        let mut tables = vec![];
        if let Some(b) = &six.body { tables.push(("The car".to_string(), b.ref_, Ready::new(b, rd))); }
        for p in &six.parts { tables.push((p.name.clone(), p.table.ref_, Ready::new(&p.table, rd))); }
        Some(SixReady { tables, rh0 })
    }
}
pub fn aero_loads(a: &AeroInput, s: &AeroState) -> Vec<AeroLoad> { match SixReady::new(&a.model, s.rh0) { Some(r) => aero_loads_ready(a, s, &r), None => vec![] } }
pub fn aero_loads_ready(a: &AeroInput, s: &AeroState, ready: &SixReady) -> Vec<AeroLoad> {
    debug_assert!(ready.rh0 == s.rh0);
    let m = &a.model; let Some(six) = &m.six else { return vec![] };
    let q = 0.5 * a.rho * a.speed * a.speed;
    if !(q > 0.0) { return vec![]; }
    let change = m.ride_height_ref == RideHeightRef::Change;
    let cond = [if change { s.rh.0 - s.rh0.0 } else { s.rh.0 }, if change { s.rh.1 - s.rh0.1 } else { s.rh.1 }, s.yaw * 180.0 / PI, s.roll * 180.0 / PI, a.speed];
    let ground = |z: f64| -(s.rh0.0 + (s.rh0.1 - s.rh0.0) * (-z / or(s.wheelbase, 1.0)));
    let mut out = vec![];
    for (name, r, t) in &ready.tables {
        let (c, outside) = t.look(cond, six.symmetric);
        out.push(AeroLoad { name: name.clone(), force: [q * c[1], q * c[2], -q * c[0]], moment: [q * c[4], q * c[5], q * c[3]], at: [r.x, ground(r.z) + r.y, r.z], outside: outside.iter().map(|&k| CONDITIONS[k].to_string()).collect() });
    }
    if let Some(p) = &m.parts { if p.CdA != 0.0 || p.ClAf != 0.0 || p.ClAr != 0.0 {
        let z = s.drag_z.unwrap_or(-s.wheelbase / 2.0);
        let mut add = |name: &str, force, at| out.push(AeroLoad { name: name.into(), force, moment: [0.0; 3], at, outside: vec![] });
        add("Aero parts, drag", [0.0, 0.0, -q * p.CdA], [0.0, ground(z) + m.drag_height, z]);
        add("Aero parts, front", [0.0, q * p.ClAf, 0.0], [0.0, 0.0, 0.0]);
        add("Aero parts, rear", [0.0, q * p.ClAr, 0.0], [0.0, 0.0, -s.wheelbase]);
    } }
    out
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AeroForces { pub drag: f64, pub lift_f: f64, pub lift_r: f64, pub side: f64 }
pub fn loads_summary(loads: &[AeroLoad], wheelbase: f64) -> AeroForces {
    let (mut drag, mut side, mut up, mut pitch) = (0.0, 0.0, 0.0, 0.0);
    for l in loads { drag -= l.force[2]; side += l.force[0]; up += l.force[1]; pitch += -(l.at[2] / 1000.0) * l.force[1] + l.moment[0]; }
    let lift_r = if wheelbase > 0.0 { pitch / (wheelbase / 1000.0) } else { 0.0 };
    AeroForces { drag, lift_f: up - lift_r, lift_r, side }
}
/// The drag, the lift at each axle and the side force (N) at a ride height, a roll and a sideslip (rad).
pub fn aero_forces(a: &AeroInput, rh: (f64, f64), rh0: (f64, f64), roll: f64, sideslip: f64, wheelbase: f64) -> AeroForces {
    let q = 0.5 * a.rho * a.speed * a.speed;
    if !(q > 0.0) { return AeroForces::default(); }
    let m = &a.model;
    if m.six.is_some() { return loads_summary(&aero_loads(a, &AeroState { rh, rh0, yaw: sideslip, roll, wheelbase, drag_z: None }), wheelbase); }
    let c = if m.ride_height_ref == RideHeightRef::Change { aero_coefficients(m, rh.0 - rh0.0, rh.1 - rh0.1) } else { aero_coefficients(m, rh.0, rh.1) };
    let (roll_deg, beta_deg) = (roll.abs() * 180.0 / PI, sideslip * 180.0 / PI);
    let sens = m.roll_sens.unwrap_or_default();
    let (mut f, mut r) = (c.ClAf + sens.front * roll_deg, c.ClAr + sens.rear * roll_deg);
    if let Some(yb) = m.yaw_balance { if yb != 0.0 && (f + r).abs() > 1e-12 {
        let tot = f + r; let share = min(1.0, max(0.0, f / tot + yb * beta_deg.abs()));
        f = tot * share; r = tot - f;
    } }
    AeroForces { drag: q * c.CdA, lift_f: q * f, lift_r: q * r, side: -q * m.CsA.unwrap_or(0.0) * beta_deg }
}
