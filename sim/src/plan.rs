//! The speed plan: how fast the car can be at every meter, from the tires' grip, the brakes and the engine.
use crate::jsm::*;
use crate::segments::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

pub type SpeedFn = Arc<dyn Fn(f64) -> f64 + Send + Sync>;
pub type AxlesFn = Arc<dyn Fn(f64) -> (f64, f64) + Send + Sync>;
/// What the plan knows about the car.
#[derive(Clone, Default)]
pub struct PlanCar {
    pub mu_front: f64, pub mu_rear: f64, pub mu_long_front: Option<f64>, pub mu_long_rear: Option<f64>,
    pub front_share: f64, pub cg_height: f64, pub wheelbase: f64, pub track: Option<f64>, pub brake_bias: f64, pub drive_split: f64, pub drive_band: Option<(f64, f64)>,
    pub brakes_front: bool, pub brakes_rear: bool, pub driven_front: bool, pub driven_rear: bool,
    /// The most the brakes can push, front and rear (N).
    pub brake_force: Option<(f64, f64)>, pub mass: f64, pub rolling_resistance: f64,
    pub drive: Option<SpeedFn>, pub gear_top: Option<f64>, pub drive_axles: Option<AxlesFn>, pub drag_area: f64,
    /// The side grip by turn: radius, front, rear.
    pub lateral_at: Vec<(f64, f64, f64)>,
}
pub fn lateral_mu(car: &PlanCar, kappa: f64) -> (f64, f64) {
    let k = kappa.abs();
    if car.lateral_at.is_empty() || k < 1e-9 { return (car.mu_front, car.mu_rear); }
    let mut pts: Vec<(f64, f64, f64)> = car.lateral_at.iter().map(|x| (1.0 / x.0, x.1, x.2)).collect();
    pts.sort_by(|a, b| a.0.partial_cmp(&b.0).unwrap_or(std::cmp::Ordering::Equal));
    if k <= pts[0].0 { return (pts[0].1, pts[0].2); }
    let last = pts[pts.len() - 1];
    if k >= last.0 { return (last.1, last.2); }
    let mut i = 0;
    while i + 1 < pts.len() && pts[i + 1].0 < k { i += 1; }
    let (a, b) = (pts[i], pts[i + 1]); let u = (k - a.0) / (b.0 - a.0);
    (a.1 + (b.1 - a.1) * u, a.2 + (b.2 - a.2) * u)
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum PlanShape { Plan, BrakeIn, CoastIn, Hold, AccelIn }
impl PlanShape {
    pub fn label(self) -> &'static str { match self {
        PlanShape::Plan => "brake before, accelerate out", PlanShape::BrakeIn => "brake in, accelerate out", PlanShape::CoastIn => "coast in, accelerate out",
        PlanShape::Hold => "hold the speed", PlanShape::AccelIn => "speed up in, slow down out",
    } }
}
/// The line's curvature and stretch at a place.
pub type LineFn<'a> = &'a dyn Fn(usize, f64) -> (f64, f64);
#[derive(Clone, Default)]
pub struct PlanOptions<'a> {
    /// The speeds as maximums: which segments keep their own speeds as a cap.
    pub grip_only: Option<Vec<bool>>,
    pub wheels_down: Vec<bool>, pub crest_keep: Vec<Option<f64>>, pub from: Vec<f64>, pub base: Option<f64>, pub line: Option<LineFn<'a>>,
    pub corner: Vec<f64>, pub drift: Vec<Option<f64>>, pub grip_feel: Vec<f64>, pub headwind: Option<&'a dyn Fn(usize, f64) -> f64>,
}
pub fn crest_speed(kappa: f64, grade: f64, keep: f64) -> f64 { if kappa < 0.0 { sqrt((max(0.0, 1.0 - keep) * G * cos(grade)) / -kappa) } else { INF } }

/// The planned speeds of a segment: at `s` (m along) the speed, and on a line its curvature and its own length.
#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct SegmentPlan {
    pub s: Vec<f64>, pub v: Vec<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub k: Option<Vec<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub l: Option<Vec<f64>>,
}
#[derive(Clone, Copy, Debug)]
pub struct LongLimits { pub brake: f64, pub drive: f64, pub lateral: f64 }
pub fn long_limits(car: &PlanCar, target: f64, kappa: f64) -> LongLimits {
    let f = car.front_share; let r = 1.0 - f; let hl = car.cg_height / max(car.wheelbase, 1.0);
    let mf = target * car.mu_long_front.unwrap_or(car.mu_front); let mr = target * car.mu_long_rear.unwrap_or(car.mu_rear);
    let top = max(mf, mr);
    let mut brake = top;
    let beta = if !car.brakes_rear { 1.0 } else if !car.brakes_front { 0.0 } else { min(1.0, max(0.0, car.brake_bias)) };
    if !car.brakes_front && !car.brakes_rear { brake = 0.0; }
    else {
        if beta > 0.0 { let den = beta - mf * hl; if den > 1e-9 { brake = min(brake, (mf * f) / den); } }
        if beta < 1.0 { brake = min(brake, (mr * r) / ((1.0 - beta) + mr * hl)); }
        let w = car.mass * G;
        if let Some((bf, br)) = car.brake_force {
            if beta > 0.0 && bf > 0.0 { brake = min(brake, bf / (beta * w)); }
            if beta < 1.0 && br > 0.0 { brake = min(brake, br / ((1.0 - beta) * w)); }
        }
    }
    let d = if !car.driven_rear { 1.0 } else if !car.driven_front { 0.0 } else { min(1.0, max(0.0, car.drive_split)) };
    let drive_at = |d: f64| {
        let mut x = top;
        if d > 0.0 { x = min(x, (mf * f) / (d + mf * hl)); }
        if d < 1.0 { let den = (1.0 - d) - mr * hl; if den > 1e-9 { x = min(x, (mr * r) / den); } }
        x
    };
    let drive = if !car.driven_front && !car.driven_rear { 0.0 }
        else if let (true, true, Some(b)) = (car.driven_front, car.driven_rear, car.drive_band) { best_in_band(drive_at, b) }
        else { drive_at(d) };
    let lat = lateral_mu(car, kappa);
    LongLimits { brake: max(0.0, brake), drive: max(0.0, drive), lateral: target * min(lat.0, lat.1) }
}
/// The most braking or driving (g) while also cornering at `ay` (g).
pub fn combined_limit(car: &PlanCar, target: f64, ay: f64, brake: bool, kappa: f64) -> f64 {
    let (on_f, on_r) = if brake { (car.brakes_front, car.brakes_rear) } else { (car.driven_front, car.driven_rear) };
    combined(car, target, ay, brake, kappa, on_f, on_r, if brake { car.brake_bias } else { car.drive_split }, car.drive_band)
}
#[allow(clippy::too_many_arguments)]
fn combined(car: &PlanCar, target: f64, ay: f64, brake: bool, kappa: f64, on_f: bool, on_r: bool, split: f64, band: Option<(f64, f64)>) -> f64 {
    let f = car.front_share; let r = 1.0 - f; let hl = car.cg_height / max(car.wheelbase, 1.0);
    let (mx_f, mx_r) = (car.mu_long_front.unwrap_or(car.mu_front), car.mu_long_rear.unwrap_or(car.mu_rear));
    if !on_f && !on_r { return 0.0; }
    if let (false, true, true, Some(b)) = (brake, on_f, on_r, band) { if b.1 - b.0 > 1e-9 {
        return best_in_band(|s| combined(car, target, ay, brake, kappa, on_f, on_r, s, None), b);
    } }
    let share = if !on_r { 1.0 } else if !on_f { 0.0 } else { min(1.0, max(0.0, split)) };
    let w = car.mass * G;
    let ht = match car.track { Some(t) if t > 0.0 => car.cg_height / t, _ => 0.0 };
    let lat = lateral_mu(car, kappa);
    let wheel_use = |fx: f64, axle_load: f64, axle_share: f64, mx: f64, my: f64| {
        let inside = max(1e-6, axle_load / 2.0 - axle_share * ay * ht);
        let lat = (axle_share * ay) / (my * max(axle_load, 1e-6));
        max(hypot2(fx / (mx * max(axle_load, 1e-6)), lat), hypot2(fx / 2.0 / (mx * inside), lat))
    };
    let used = |x: f64| {
        let wf = max(1e-6, if brake { f + x * hl } else { f - x * hl }); let wr = max(1e-6, if brake { r - x * hl } else { r + x * hl });
        let uf = wheel_use(share * x, wf, f, mx_f, lat.0);
        let ur = wheel_use((1.0 - share) * x, wr, r, mx_r, lat.1);
        let mut u = max(uf, ur) / target;
        if let (true, Some((bf, br))) = (brake, car.brake_force) {
            if share > 0.0 && bf > 0.0 { u = max(u, (share * x * w) / bf); }
            if share < 1.0 && br > 0.0 { u = max(u, ((1.0 - share) * x * w) / br); }
        }
        u
    };
    if used(0.0) >= 1.0 { return 0.0; }
    let (mut lo, mut hi) = (0.0, 2.5 * max(mx_f, mx_r));
    if used(hi) <= 1.0 { return hi; }
    for _ in 0..30 { let m = (lo + hi) / 2.0; if used(m) <= 1.0 { lo = m; } else { hi = m; } }
    lo
}
/// The most drive (g) when each axle's own push (N) is known.
pub fn axles_drive_limit(car: &PlanCar, target: f64, ay: f64, kappa: f64, push: (f64, f64)) -> f64 {
    let w = car.mass * G;
    let (f, r) = (car.driven_front && push.0 > 0.0, car.driven_rear && push.1 > 0.0);
    let at = |on_f, on_r, split| combined(car, target, ay, false, kappa, on_f, on_r, split, None);
    if !f && !r { return 0.0; }
    if !f { return min(at(false, car.driven_rear, car.drive_split), push.1 / w); }
    if !r { return min(at(car.driven_front, false, car.drive_split), push.0 / w); }
    best_in_band(|s| min3(at(true, true, s), push.0 / (max(s, 1e-9) * w), push.1 / (max(1.0 - s, 1e-9) * w)), (0.0, 1.0))
}
fn best_in_band(limit: impl Fn(f64) -> f64, (lo, hi): (f64, f64)) -> f64 {
    if hi - lo <= 1e-9 { return limit(lo); }
    let g = (sqrt(5.0) - 1.0) / 2.0;
    let (mut a, mut b) = (lo, hi); let mut c = b - g * (b - a); let mut d = a + g * (b - a); let mut fc = limit(c); let mut fd = limit(d);
    for _ in 0..24 {
        if fc < fd { a = c; c = d; fc = fd; d = a + g * (b - a); fd = limit(d); } else { b = d; d = c; fd = fc; c = b - g * (b - a); fc = limit(c); }
    }
    max(max3(fc, fd, limit(lo)), limit(hi))
}
pub const LAUNCH_SPEED: f64 = 1.0;
fn kappa_of(sg: &SegmentSpec) -> f64 { if sg.lat().is_some() { 0.0 } else { sg.curvature() } }

#[derive(Clone, Copy)]
struct Pt { seg: usize, s: f64, cap: f64, cap_t: f64, t: f64, zone: bool, kappa: f64, grade: f64, coast: bool, st: f64, hw: f64 }
/// The quickest speeds through the test for a share of the tires' grip a segment: the plans, and the time they take (s).
pub fn plan_speeds(segments: &[SegmentSpec], car: &PlanCar, target: &[f64], shape_in: &[PlanShape], opts: &PlanOptions) -> (Vec<SegmentPlan>, f64) {
    let shape: Vec<PlanShape> = segments.iter().enumerate().map(|(i, sg)| if sg.v0 < LAUNCH_SPEED { PlanShape::Plan } else { shape_in.get(i).copied().unwrap_or(PlanShape::Plan) }).collect();
    let free = opts.grip_only.is_some();
    let drag_a = max(0.0, car.drag_area); let mass = max(car.mass, 1e-6);
    let last = segments.len().wrapping_sub(1);
    let mut pts: Vec<Pt> = vec![];
    let crr = car.rolling_resistance;
    let from = |i: usize| opts.from.get(i).copied().unwrap_or(0.0);
    let down = |i: usize| opts.wheels_down.get(i).copied().unwrap_or(false);
    let keep = |i: usize| opts.crest_keep.get(i).copied().flatten().unwrap_or(0.3);
    for (i, sg) in segments.iter().enumerate() {
        let n = max(2.0, (sg.distance / 1.0).ceil()) as usize;
        let k0 = kappa_of(sg).abs();
        let lat_at_k = |t: f64, kap: f64| {
            let ka = kap.abs();
            if !(ka > 1e-9) { return INF; }
            let lim = long_limits(car, t, ka);
            sqrt(max(0.01, (G * (lim.lateral + sign(kap) * sin(sg.bank))) / (ka * max(cos(sg.bank), 0.2))))
        };
        let lat_at = |t: f64| if k0 > 1e-9 { lat_at_k(t, kappa_of(sg)) } else { INF };
        let line = if sg.lat().is_none() { opts.line } else { None };
        let feel = min(1.0, max(0.05, opts.grip_feel.get(i).copied().unwrap_or(1.0)));
        let t_in = target.get(i).copied().unwrap_or(0.95) * feel; let from_ = max(0.0, from(i)); let t_out = match opts.base { Some(b) => b * feel, None => t_in };
        let v_lat_in = lat_at(t_in); let v_lat_out = if from_ > 0.0 && (t_out - t_in).abs() > 1e-12 { lat_at(t_out) } else { v_lat_in };
        for k in 0..=n {
            let (kf, nf) = (k as f64, n as f64);
            let s = (sg.distance * kf) / nf;
            let zone = !(from_ > 0.0 && s < from_ - 1e-9); let t_here = if zone { t_in } else { t_out };
            let ln = line.map(|l| l(i, s));
            let k_here = match ln { Some(l) => l.0, None => kappa_of(sg) };
            let v_lat = if ln.is_some() { lat_at_k(t_here, k_here) } else if zone { v_lat_in } else { v_lat_out };
            let capped = !free || opts.grip_only.as_ref().unwrap().get(i).copied().unwrap_or(false);
            let v_set = if !capped { if i == last && k == n { sg.v1 } else { INF } } else { sqrt(max(0.0, sg.v0 * sg.v0 + ((sg.v1 * sg.v1 - sg.v0 * sg.v0) * kf) / nf)) };
            let v_crest = if down(i) { crest_speed(vert_curvature(sg, Some(s)), grade_along(sg, s), keep(i)) } else { INF };
            let cf = if zone { min(1.0, max(0.1, opts.corner.get(i).copied().unwrap_or(1.0))) } else { 1.0 };
            let v_drift = match opts.drift.get(i).copied().flatten() { Some(ad) if ad > 0.0 && k_here.abs() > 1e-6 => sqrt(ad / k_here.abs()), _ => INF };
            let mut p = Pt {
                seg: i, s, cap: min(min(min(min(v_set, v_lat * cf), v_drift), car.gear_top.unwrap_or(INF)), v_crest), cap_t: t_here, t: t_here, zone, kappa: k_here, grade: grade_along(sg, s),
                coast: sg.coast, st: match ln { Some(l) => max(0.2, l.1), None => 1.0 }, hw: opts.headwind.map_or(0.0, |h| h(i, s)),
            };
            if k == 0 && !pts.is_empty() {
                let prev = pts.last_mut().unwrap();
                if down(i) || down(i - 1) {
                    let before = &segments[i - 1]; let drop = grade_along(sg, 0.0) - grade_along(before, before.distance);
                    let kp = max(if down(i) { keep(i) } else { 0.0 }, if down(i - 1) { keep(i - 1) } else { 0.0 });
                    if drop < -1e-6 { p.cap = min(p.cap, crest_speed(drop / max(car.wheelbase / 1000.0, 0.5), grade_along(sg, 0.0), kp)); }
                }
                if p.cap < prev.cap { prev.cap = p.cap; prev.cap_t = p.cap_t; }
                if p.kappa.abs() > prev.kappa.abs() { prev.kappa = p.kappa; }
                continue;
            }
            pts.push(p);
        }
    }
    let n = pts.len();
    if n == 0 { return (segments.iter().map(|_| SegmentPlan { s: vec![0.0], v: vec![0.0], k: None, l: None }).collect(), 0.0); }
    let mut s_abs = Vec::with_capacity(n);
    { let mut base = 0.0; let mut last: Option<usize> = None; for p in &pts { if Some(p.seg) != last { if let Some(l) = last { base += segments[l].distance; } last = Some(p.seg); } s_abs.push(base + p.s); } }
    let from_of = |i: usize| min(max(0.0, from(i)), segments[i].distance);
    let first_half = |p: &Pt| { let a = from_of(p.seg); p.s < a + (segments[p.seg].distance - a) / 2.0 };
    let shape_at = |p: &Pt| if p.zone { shape[p.seg] } else { PlanShape::Plan };
    let accel = |p: &Pt, v: f64| {
        let sh = shape_at(p);
        let resist = sin(p.grade) + crr;
        let va = v + p.hw; let drag = (drag_a * va * va.abs()) / mass;
        if p.coast || ((sh == PlanShape::BrakeIn || sh == PlanShape::CoastIn) && first_half(p)) { return -G * resist - drag; }
        let ay = (v * v * p.kappa.abs()) / G;
        let mut push = G * match &car.drive_axles { Some(d) => axles_drive_limit(car, p.t, ay, p.kappa, d(v)), None => combined_limit(car, p.t, ay, false, p.kappa) };
        if let Some(d) = &car.drive { push = min(push, max(0.0, d(v)) / mass); }
        push - G * resist - drag
    };
    let decel = |p: &Pt, v: f64, t: f64| {
        let sh = shape_at(p);
        let resist = sin(p.grade) + crr;
        let va = v + p.hw; let drag = (drag_a * va * va.abs()) / mass;
        if p.coast || (sh == PlanShape::CoastIn && first_half(p)) { return max(0.0, G * resist + drag); }
        let ay = (v * v * p.kappa.abs()) / G;
        max(0.0, G * (combined_limit(car, t, ay, true, p.kappa) + resist) + drag)
    };
    let pass = |caps0: &[f64]| {
        let mut v = caps0.to_vec();
        v[0] = min(v[0], segments[0].v0);
        for i in 0..n - 1 {
            let ds = (s_abs[i + 1] - s_abs[i]) * pts[i].st;
            v[i + 1] = min(v[i + 1], sqrt(max(0.0, v[i] * v[i] + 2.0 * accel(&pts[i], v[i]) * ds)));
        }
        let (mut carry, mut carry_seg) = (pts[n - 1].t, pts[n - 1].seg);
        for i in (1..n).rev() {
            let ds = (s_abs[i] - s_abs[i - 1]) * pts[i - 1].st;
            let p = &pts[i - 1]; let own = p.t;
            if !p.zone && p.seg == carry_seg && carry < own { carry = own; }
            let braked = sqrt(v[i] * v[i] + 2.0 * decel(p, v[i], min(own, carry)) * ds);
            if braked < v[i - 1] { v[i - 1] = braked; }
            else { carry = if v[i - 1] >= caps0[i - 1] - 1e-9 { min(own, p.cap_t) } else { own }; carry_seg = p.seg; }
        }
        v
    };
    let mut caps: Vec<f64> = pts.iter().map(|p| p.cap).collect();
    let mut v = pass(&caps);
    if shape.iter().any(|&x| x == PlanShape::Hold || x == PlanShape::AccelIn) {
        for (i, sg) in segments.iter().enumerate() {
            let sh = shape[i];
            if sh != PlanShape::Hold && sh != PlanShape::AccelIn { continue; }
            let idx: Vec<usize> = (0..n).filter(|&k| pts[k].seg == i && pts[k].zone).collect();
            if idx.is_empty() { continue; }
            let lo = idx.iter().fold(INF, |a, &k| min(a, v[k]));
            let a = from_of(i); let len = sg.distance - a;
            for k in idx {
                let u = if len > 0.0 { (pts[k].s - a) / len } else { 0.0 };
                caps[k] = min(caps[k], if sh == PlanShape::Hold { lo } else { lo * (0.9 + 0.1 * (1.0 - (2.0 * u - 1.0).abs())) });
            }
        }
        v = pass(&caps);
    }
    let lined = opts.line.is_some();
    let empty = || if lined { Some(vec![]) } else { None };
    let mut plans: Vec<SegmentPlan> = segments.iter().map(|_| SegmentPlan { s: vec![], v: vec![], k: empty(), l: empty() }).collect();
    let mut l_at = vec![0.0; n];
    for k in 1..n { l_at[k] = l_at[k - 1] + (s_abs[k] - s_abs[k - 1]) * pts[k - 1].st; }
    let mut l_start = vec![0.0; segments.len()];
    for (k, p) in pts.iter().enumerate() {
        let pl = &mut plans[p.seg];
        if lined && pl.s.is_empty() { l_start[p.seg] = l_at[k]; }
        pl.s.push(p.s);
        pl.v.push(v[k]);
        if lined { pl.k.as_mut().unwrap().push(p.kappa); pl.l.as_mut().unwrap().push(l_at[k] - l_start[p.seg]); }
        if p.seg + 1 < segments.len() && (p.s - segments[p.seg].distance).abs() < 1e-9 {
            let nx = &mut plans[p.seg + 1];
            nx.s.push(0.0); nx.v.push(v[k]);
            if lined { l_start[p.seg + 1] = l_at[k]; nx.k.as_mut().unwrap().push(p.kappa); nx.l.as_mut().unwrap().push(0.0); }
        }
    }
    let mut time = 0.0;
    for pl in &plans { time += plan_duration(pl); }
    (plans, time)
}
const MIN_V: f64 = 0.3;
fn own_length(pl: &SegmentPlan) -> Option<&Vec<f64>> { pl.l.as_ref().filter(|l| l.len() == pl.s.len()) }
pub fn plan_duration(pl: &SegmentPlan) -> f64 {
    let d = own_length(pl).unwrap_or(&pl.s);
    let mut t = 0.0;
    for k in 1..d.len() { t += (2.0 * (d[k] - d[k - 1])) / max(MIN_V, pl.v[k] + pl.v[k - 1]); }
    t
}
pub fn plan_curvature(pl: &SegmentPlan, s: f64) -> Option<f64> {
    let kk = pl.k.as_ref().filter(|k| k.len() == pl.s.len())?;
    if pl.s.len() < 2 { return Some(kk.first().copied().unwrap_or(0.0)); }
    let k = piece_at(pl, min(max(s, 0.0), pl.s[pl.s.len() - 1]));
    let (s0, s1) = (pl.s[k], pl.s[k + 1]); let u = if s1 > s0 { min(1.0, max(0.0, (s - s0) / (s1 - s0))) } else { 0.0 };
    Some(kk[k] + (kk[k + 1] - kk[k]) * u)
}
fn piece_at(pl: &SegmentPlan, s: f64) -> usize {
    let (mut lo, mut hi) = (0, pl.s.len() - 1);
    while hi - lo > 1 { let m = (lo + hi) >> 1; if pl.s[m] <= s { lo = m; } else { hi = m; } }
    lo
}
/// The planned speed (m/s) and acceleration (m/s²) at a place.
pub fn plan_at(pl: &SegmentPlan, s: f64) -> (f64, f64) {
    if pl.s.len() < 2 { return (pl.v.first().copied().unwrap_or(0.0), 0.0); }
    let k = piece_at(pl, min(max(s, 0.0), pl.s[pl.s.len() - 1]));
    let (s0, s1, v0, v1) = (pl.s[k], pl.s[k + 1], pl.v[k], pl.v[k + 1]);
    let dl = match own_length(pl) { Some(l) => l[k + 1] - l[k], None => s1 - s0 };
    let a = if dl > 0.0 { (v1 * v1 - v0 * v0) / (2.0 * dl) } else { 0.0 };
    let u = if s1 > s0 { (min(max(s, s0), s1) - s0) / (s1 - s0) } else { 0.0 };
    (sqrt(max(0.0, v0 * v0 + (v1 * v1 - v0 * v0) * u)), a)
}
/// Where the plan is after `t` s: s, v, a.
pub fn plan_at_time(pl: &SegmentPlan, t: f64) -> (f64, f64, f64) {
    let mut left = max(0.0, t);
    let lined = own_length(pl);
    let n = pl.s.len();
    for k in 1..n {
        let ds = pl.s[k] - pl.s[k - 1]; let dl = match lined { Some(l) => l[k] - l[k - 1], None => ds }; let (v0, v1) = (pl.v[k - 1], pl.v[k]);
        let dt = (2.0 * dl) / max(MIN_V, v0 + v1);
        let a = if dl > 0.0 { (v1 * v1 - v0 * v0) / (2.0 * dl) } else { 0.0 };
        if left <= dt || k == n - 1 {
            let tt = min(left, dt);
            let along = min(dl, v0 * tt + 0.5 * a * tt * tt);
            return (pl.s[k - 1] + if dl > 0.0 { (along / dl) * ds } else { 0.0 }, max(0.0, v0 + a * tt), a);
        }
        left -= dt;
    }
    (pl.s.last().copied().unwrap_or(0.0), pl.v.last().copied().unwrap_or(0.0), 0.0)
}
