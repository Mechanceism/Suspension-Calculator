//! What a test is made of: its segments, their slopes, and the states of the car worth checking in them.
use crate::drift::DriftPlan;
use crate::checks::CheckProfile;
use crate::jsm::*;
use crate::plan::*;
use crate::road::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

/// Gravity (m/s²).
pub const G: f64 = 9.80665;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PathKind { Straight, Left, Right }
impl PathKind {
    pub fn straight(self) -> bool { self == PathKind::Straight }
    /// +1 to the left, −1 to the right (a straight too: ask `straight` first).
    pub fn sign(self) -> f64 { if self == PathKind::Left { 1.0 } else { -1.0 } }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DrivingStyle { Drift, Rally, Drag }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DriftEntry { Handbrake, Clutch, Power }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct StyleValues {
    pub handbrake: f64, pub left_foot: f64, pub line_lock: f64, pub drift_angle: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub drift_entry: Option<DriftEntry>,
}
pub const DEFAULT_STYLE_VALUES: StyleValues = StyleValues { handbrake: 0.5, left_foot: 0.3, line_lock: 1.5, drift_angle: 25.0, drift_entry: None };
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum BrokenKind { Damper, Spring, Pushrod, AntiRollBar, Brake, DriveShaft, Second }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
pub struct BrokenPart { pub corner: CornerId, pub part: BrokenKind }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SegWeather {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub air: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub track: Option<f64>,
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct GradeIn { pub length: f64, pub from: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct GradeOut { pub length: f64, pub to: f64 }

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SegmentSpec {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub name: Option<String>,
    pub distance: f64, #[serde(default)] pub v0: f64, #[serde(default)] pub v1: f64, pub path: PathKind, #[serde(default)] pub radius: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub lat_g: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub long_g: Option<f64>,
    #[serde(default)] pub coast: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub style: Option<DrivingStyle>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub style_values: Option<StyleValues>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub broken: Option<BrokenPart>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub weather: Option<SegWeather>,
    #[serde(default)] pub grade: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub grade_end: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub grade_in: Option<GradeIn>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub grade_out: Option<GradeOut>,
    #[serde(default)] pub bank: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bumps: Option<CorOpt<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub samples: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub road: Option<RoadSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub track_width: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub plan: Option<Arc<SegmentPlan>>,
    /// The rules of this segment, when it has its own.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub checks: Option<Arc<CheckProfile>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub weight: Option<f64>,
    /// The drift worked out for this turn.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub drift: Option<Arc<DriftPlan>>,
}
impl SegmentSpec {
    pub fn lat(&self) -> Option<f64> { self.lat_g.filter(|x| x.is_finite()) }
    pub fn long(&self) -> Option<f64> { self.long_g.filter(|x| x.is_finite()) }
    /// The turn's curvature (1/m, + to the left; 0 on a straight).
    pub fn curvature(&self) -> f64 { if self.path.straight() { 0.0 } else { self.path.sign() / max(self.radius, 0.1) } }
    fn rounded(&self) -> bool { self.grade_end.is_none() && self.distance > 0.0 && (self.grade_in.is_some_and(|g| g.length > 0.0) || self.grade_out.is_some_and(|g| g.length > 0.0)) }
}

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GradePart { pub x0: f64, pub len: f64, pub g0: f64, pub k: f64 }
/// The slope's parts: rounded in, steady, rounded out.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct GradeParts { n: usize, p: [GradePart; 3] }
impl std::ops::Deref for GradeParts { type Target = [GradePart]; #[inline(always)] fn deref(&self) -> &[GradePart] { &self.p[..self.n] } }
pub fn grade_parts(s: &SegmentSpec) -> GradeParts {
    let d = max(0.0, s.distance);
    let mut o = GradeParts::default();
    let mut push = |x0, len, g0, k| { o.p[o.n] = GradePart { x0, len, g0, k }; o.n += 1; };
    if !s.rounded() { push(0.0, d, s.grade, match s.grade_end { Some(e) if d > 0.0 => (e - s.grade) / d, _ => 0.0 }); }
    else {
        let a = min(max(0.0, s.grade_in.map_or(0.0, |g| g.length)), d);
        let b = min(max(0.0, s.grade_out.map_or(0.0, |g| g.length)), d - a);
        if a > 0.0 { let from = s.grade_in.unwrap().from; push(0.0, a, from, (s.grade - from) / a); }
        if d - a - b > 0.0 { push(a, d - a - b, s.grade, 0.0); }
        if b > 0.0 { push(d - b, b, s.grade, (s.grade_out.unwrap().to - s.grade) / b); }
    }
    o
}
pub fn start_grade(s: &SegmentSpec) -> f64 { if s.rounded() { grade_parts(s)[0].g0 } else { s.grade } }
pub fn end_grade(s: &SegmentSpec) -> f64 {
    if !s.rounded() { return s.grade_end.unwrap_or(s.grade); }
    let p = grade_parts(s); let q = p[p.len() - 1];
    q.g0 + q.k * q.len
}
fn part_at(p: &[GradePart], x: f64) -> GradePart { for q in p { if x <= q.x0 + q.len { return *q; } } p[p.len() - 1] }
fn int_sin(g0: f64, k: f64, l: f64) -> f64 { if k.abs() < 1e-12 { l * sin(g0) } else { (cos(g0) - cos(g0 + k * l)) / k } }
fn int_cos(g0: f64, k: f64, l: f64) -> f64 { if k.abs() < 1e-12 { l * cos(g0) } else { (sin(g0 + k * l) - sin(g0)) / k } }
fn along_parts(s: &SegmentSpec, x: f64, f: fn(f64, f64, f64) -> f64) -> f64 {
    if x <= 0.0 { return f(start_grade(s), 0.0, x); }
    let mut sum = 0.0;
    for q in grade_parts(s).iter() {
        if x <= q.x0 { break; }
        sum += f(q.g0, q.k, min(q.len, x - q.x0));
    }
    if x > s.distance { sum + f(end_grade(s), 0.0, x - s.distance) } else { sum }
}
/// The slope (rad) `x` m into the segment.
pub fn grade_along(s: &SegmentSpec, x: f64) -> f64 {
    if s.rounded() { let xx = min(max(0.0, x), s.distance); let q = part_at(&grade_parts(s), xx); return q.g0 + q.k * (xx - q.x0); }
    match s.grade_end { Some(e) if s.distance > 0.0 => s.grade + (e - s.grade) * min(1.0, max(0.0, x / s.distance)), _ => s.grade }
}
pub fn height_along(s: &SegmentSpec, x: f64) -> f64 {
    if s.rounded() { return along_parts(s, x, int_sin); }
    let k = vert_curvature(s, None);
    if k.abs() < 1e-12 { return x * sin(s.grade); }
    let xx = min(max(0.0, x), s.distance);
    (cos(s.grade) - cos(s.grade + k * xx)) / k + max(0.0, x - s.distance) * sin(s.grade_end.unwrap_or(s.grade))
}
pub fn horiz_along(s: &SegmentSpec, x: f64) -> f64 {
    if s.rounded() { return along_parts(s, x, int_cos); }
    let k = vert_curvature(s, None);
    if k.abs() < 1e-12 { return x * cos(s.grade); }
    let xx = min(max(0.0, x), s.distance);
    (sin(s.grade + k * xx) - sin(s.grade)) / k + max(0.0, x - s.distance) * cos(s.grade_end.unwrap_or(s.grade))
}
/// How the slope bends (1/m; below 0 over a crest). `None`: in the middle of the segment.
pub fn vert_curvature(s: &SegmentSpec, x: Option<f64>) -> f64 {
    if s.rounded() { let x = x.unwrap_or(s.distance / 2.0); return if x < 0.0 || x > s.distance { 0.0 } else { part_at(&grade_parts(s), x).k }; }
    match s.grade_end { Some(e) if s.distance > 0.0 => (e - s.grade) / s.distance, _ => 0.0 }
}
pub const LIGHT_G: f64 = 0.15;
fn too_light(s: &SegmentSpec, ay: f64, ax: f64, grade: f64, v: f64, at: Option<f64>) -> bool {
    let vert_g = (v * v * vert_curvature(s, at)) / G;
    vert_g < 0.0 && cos(s.bank) * cos(grade) + ay * sin(s.bank) - ax * sin(grade) + vert_g < LIGHT_G
}
pub fn speed_along(s: &SegmentSpec, at: f64) -> f64 {
    if let Some(p) = &s.plan { return plan_at(p, at).0; }
    let frac = if s.distance > 0.0 { min(1.0, max(0.0, at / s.distance)) } else { 0.0 };
    sqrt(max(0.0, s.v0 * s.v0 + (s.v1 * s.v1 - s.v0 * s.v0) * frac))
}
pub fn top_speed(s: &SegmentSpec) -> f64 { match &s.plan { Some(p) => p.v.iter().fold(-INF, |a, &b| max(a, b)), None => max(s.v0, s.v1) } }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CarDims { pub wheelbase: f64, pub half_track: f64 }
/// One moment of a test: what the car is asked to do there.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadState {
    pub name: String, pub segment: usize, pub speed: f64, pub ay: f64, pub ax: f64,
    #[serde(rename = "lateralG")] pub lateral_g: f64, #[serde(rename = "brakingG")] pub braking_g: f64, #[serde(rename = "accelG")] pub accel_g: f64,
    pub gravity_scale: f64, pub ground_offset: CorOpt<f64>, pub grade: f64, pub bank: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub at: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rack: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub weight: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub checks: Option<Arc<CheckProfile>>,
}
pub fn segment_long_g(s: &SegmentSpec) -> f64 {
    if let Some(g) = s.long() { return g; }
    if !(s.distance > 0.0) { return 0.0; }
    (s.v1 * s.v1 - s.v0 * s.v0) / (2.0 * s.distance) / G
}
pub fn segment_lat_g(s: &SegmentSpec, v: f64) -> f64 {
    if s.path.straight() { return 0.0; }
    let sg = s.path.sign();
    if let Some(g) = s.lat() { return sg * g.abs(); }
    if s.radius > 0.0 { (sg * v * v) / (G * s.radius) } else { 0.0 }
}
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct RoadEffective { pub lateral_g: f64, pub accel_g: f64, pub braking_g: f64, pub gravity_scale: f64 }
pub fn road_effective(ay: f64, ax: f64, grade: f64, bank: f64, vert_g: f64) -> RoadEffective {
    let (ct, st, cp, sp) = (cos(bank), sin(bank), cos(grade), sin(grade));
    let along = ax * cp + sp;
    RoadEffective { lateral_g: ay * ct - st * cp, accel_g: max(0.0, along), braking_g: max(0.0, -along), gravity_scale: max(0.05, ct * cp + ay * st - ax * sp + vert_g) }
}
struct StateAt { name: String, v: f64, ay: f64, ax: f64, x: f64, at: Option<f64>, ground: CorOpt<f64> }
fn state(s: &SegmentSpec, index: usize, q: StateAt) -> RoadState {
    let gr = grade_along(s, q.x);
    let e = road_effective(q.ay, q.ax, gr, s.bank, (q.v * q.v * vert_curvature(s, Some(q.x))) / G);
    RoadState { name: q.name, segment: index, speed: q.v, ay: q.ay, ax: q.ax, lateral_g: e.lateral_g, braking_g: e.braking_g, accel_g: e.accel_g, gravity_scale: e.gravity_scale,
        ground_offset: q.ground, grade: gr, bank: s.bank, at: q.at, rack: None, weight: None, checks: None }
}
fn ground_at(s: &SegmentSpec, x: f64, wb: f64, ht: f64) -> CorOpt<f64> {
    let h = wheel_heights(s.road.as_ref().unwrap(), x, wb, ht);
    let mut g = CorOpt::default();
    for k in 0..4 {
        let v = s.bumps.as_ref().and_then(|b| b[k]).unwrap_or(0.0) + h[k];
        if v.abs() > 1e-6 { g[k] = Some(v); }
    }
    g
}
pub fn segment_states(s: &SegmentSpec, index: usize, speed_scale: f64, dims: Option<CarDims>) -> Vec<RoadState> {
    if s.plan.as_ref().is_some_and(|p| p.s.len() > 1) { return plan_states(s, index, dims); }
    let (v0, v1) = (s.v0 * speed_scale, s.v1 * speed_scale);
    let n = if (v1 - v0).abs() < 1e-9 { 1 } else { max(2.0, round(s.samples.unwrap_or(3.0))) as usize };
    let mut scaled = SegmentSpec { v0, v1, ..s.clone() };
    if let Some(g) = scaled.long() { scaled.long_g = Some(g * (speed_scale * speed_scale)); }
    let ax = segment_long_g(&scaled);
    let lat = |v: f64| { let ay = segment_lat_g(&scaled, v); if s.lat().is_some() { ay * (speed_scale * speed_scale) } else { ay } };
    let bumps = s.bumps.unwrap_or_default();
    let mut out = vec![];
    for i in 0..n {
        let (fi, fn1) = (i as f64, n as f64 - 1.0);
        let v = if n == 1 { v0 } else { v0 + ((v1 - v0) * fi) / fn1 };
        let ay = lat(v);
        let x = if n == 1 { s.distance / 2.0 } else { (s.distance * fi) / fn1 };
        // Here the check looks at the slope's bend in the middle of the segment.
        if too_light(s, ay, ax, grade_along(s, x), v, None) { continue; }
        let name = if n > 1 { format!("{}.{}", index + 1, i + 1) } else { format!("{}", index + 1) };
        out.push(state(s, index, StateAt { name, v, ay, ax, x, at: None, ground: bumps }));
    }
    if let (Some(dims), Some(road)) = (dims, &s.road) {
        let (wb, ht) = (dims.wheelbase / 1000.0, dims.half_track / 1000.0);
        for (k, at) in worst_road_spots(road, s.distance, wb, ht).into_iter().enumerate() {
            let frac = if s.distance > 0.0 { min(1.0, at / s.distance) } else { 0.0 };
            let v = sqrt(max(0.0, v0 * v0 + (v1 * v1 - v0 * v0) * frac));
            let ay = lat(v);
            if too_light(s, ay, ax, grade_along(s, at), v, Some(at)) { continue; }
            out.push(state(s, index, StateAt { name: format!("{}.r{}", index + 1, k + 1), v, ay, ax, x: at, at: Some(at), ground: ground_at(s, at, wb, ht) }));
        }
    }
    out
}
fn plan_states(s: &SegmentSpec, index: usize, dims: Option<CarDims>) -> Vec<RoadState> {
    let pl = s.plan.as_ref().unwrap();
    let lat_of = |x: f64, v: f64| match if s.lat().is_some() { None } else { plan_curvature(pl, x) } { None => segment_lat_g(s, v), Some(k) => (v * v * k) / G };
    let at: Vec<(f64, f64, f64)> = pl.s.iter().map(|&x| { let (v, a) = plan_at(pl, min(x + 1e-6, s.distance)); (x, v, a) }).collect();
    let by = |f: &dyn Fn(&(f64, f64, f64)) -> f64| at.iter().fold(at[0], |a, p| if f(p) > f(&a) { *p } else { a });
    // The fastest, the slowest, the hardest braking and driving, the hardest cornering: one state a 0.1 m.
    let mut pick: Vec<(f64, (f64, f64, f64))> = vec![];
    let mut set = |p: (f64, f64, f64)| { let key = round(p.0 * 10.0); match pick.iter_mut().find(|q| q.0 == key) { Some(q) => q.1 = p, None => pick.push((key, p)) } };
    set(by(&|p| p.1)); set(by(&|p| -p.1)); set(by(&|p| -p.2)); set(by(&|p| p.2));
    if pl.k.is_some() { set(by(&|q| lat_of(q.0, q.1).abs())); }
    let mut pts: Vec<_> = pick.into_iter().map(|q| q.1).collect();
    pts.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    let bumps = s.bumps.unwrap_or_default();
    let (mut out, mut k) = (vec![], 0);
    for (x, v, a) in pts {
        let (ay, ax) = (lat_of(x, v), if a.abs() > 1e-6 { a / G } else { 0.0 });
        if too_light(s, ay, ax, grade_along(s, x), v, Some(x)) { continue; }
        k += 1;
        out.push(state(s, index, StateAt { name: format!("{}.{}", index + 1, k), v, ay, ax, x, at: Some(x), ground: bumps }));
    }
    if let (Some(dims), Some(road)) = (dims, &s.road) {
        let (wb, ht) = (dims.wheelbase / 1000.0, dims.half_track / 1000.0);
        for (j, x) in worst_road_spots(road, s.distance, wb, ht).into_iter().enumerate() {
            let (v, a) = plan_at(pl, x);
            let (ay, ax) = (lat_of(x, v), a / G);
            if too_light(s, ay, ax, grade_along(s, x), v, Some(x)) { continue; }
            out.push(state(s, index, StateAt { name: format!("{}.r{}", index + 1, j + 1), v, ay, ax, x, at: Some(x), ground: ground_at(s, x, wb, ht) }));
        }
    }
    out
}
pub fn test_states(segs: &[SegmentSpec], dims: Option<CarDims>) -> Vec<RoadState> { segs.iter().enumerate().flat_map(|(i, s)| segment_states(s, i, 1.0, dims)).collect() }
pub fn segment_duration(s: &SegmentSpec) -> f64 { let v = (s.v0 + s.v1) / 2.0; if v > 0.0 { s.distance / v } else { INF } }

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TrackPoint { pub x: f64, pub y: f64, pub heading: f64 }
/// The track's middle seen from above, a list of points a segment.
pub fn track_path(segs: &[SegmentSpec], max_step: f64) -> Vec<Vec<TrackPoint>> {
    let (mut x, mut y, mut heading) = (0.0, 0.0, 0.0);
    segs.iter().map(|s| {
        let mut pts = vec![TrackPoint { x, y, heading }];
        let d = max(0.0, s.distance);
        let curv = s.curvature();
        let step = if curv != 0.0 { min(max_step, (10.0 * PI) / 180.0 / curv.abs()) } else { d };
        let n = max(1.0, (d / max(step, 1e-6)).ceil());
        let (x0, y0, h0) = (x, y, heading);
        for i in 1..=n as usize {
            let sa = (d * i as f64) / n;
            let hd = horiz_along(s, sa);
            let c = if sa > 1e-9 { hd / sa } else { cos(s.grade) };
            if curv != 0.0 {
                heading = h0 + curv * sa;
                x = x0 + (c * (sin(heading) - sin(h0))) / curv;
                y = y0 - (c * (cos(heading) - cos(h0))) / curv;
            } else { x = x0 + hd * cos(h0); y = y0 + hd * sin(h0); }
            pts.push(TrackPoint { x, y, heading });
        }
        pts
    }).collect()
}
