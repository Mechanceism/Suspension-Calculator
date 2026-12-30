//! The car driven through time: the body, the four wheels, the tires and a trailer as one system of moving masses,
//! stepped by Runge–Kutta. Coordinates: world x, y the course's top view, z up; the car's own x left, y up, z forward.
use crate::jsm::*;
use crate::math::solve_linear;
use crate::segments::{BrokenKind, BrokenPart, G};
use crate::spring::*;
use crate::surface::*;
use crate::tire::geometry::road_patch;
use crate::tire::magic::*;
use crate::tire::model::*;
use crate::tire::table::{rim_damping, TireTable, COLS, DH, DT, T0};
use crate::v3::*;
use crate::vehicle::aero::*;
use crate::vehicle::axle_table::Table;
use crate::vehicle::corner_table::K;
use crate::vehicle::torque_reaction::*;
use crate::vehicle::towing::*;
use crate::vehicle::vehicle::*;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

pub type Quat = [f64; 4];
pub type Mat = [[f64; 3]; 3];

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct RideSpec {
    /// Of the body about its own center, kg·m²; the tire's damping, N·s/m; the whole car's yaw inertia; mm to build up the side force.
    pub roll_inertia: f64, pub pitch_inertia: f64, pub tire_damping: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub yaw_inertia: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub relaxation: Option<f64>,
}
impl Default for RideSpec { fn default() -> Self { RideSpec { roll_inertia: 35.0, pitch_inertia: 100.0, tire_damping: 100.0, yaw_inertia: None, relaxation: None } } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AirSpec { pub model: Arc<AeroModel>, pub rho: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub wind: Option<V3> }

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailerState { pub o: Quat, pub w: V3, pub eta: [f64; 2] }
fn still(x: &[f64; 2]) -> bool { *x == [0.0; 2] }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldState {
    /// The body: its origin (the middle between the front wheels' design centers), its turn, each wheel's travel (m).
    pub p: V3, pub o: Quat, pub q: [f64; 4],
    pub v: V3, pub w: V3, pub qd: [f64; 4],
    /// The tires' side and rolling stretch (m), the frame's twist, the trailer.
    pub eta: [f64; 4], pub xi: [f64; 4], #[serde(default, skip_serializing_if = "still")] pub tw: [f64; 2], #[serde(default, skip_serializing_if = "Option::is_none")] pub trailer: Option<TrailerState>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct WorldTire {
    pub load: f64, pub normal: V3, pub contact: V3, pub wheel_center: V3, pub axis: V3, pub h0: f64, pub tilt: f64, pub segment: usize, pub follows: bool,
    pub fx: f64, pub fy: f64, pub slip: f64, pub vx: f64, pub vy: f64, pub gamma: f64, pub cap_x: f64, pub cap_y: f64, pub at_limit: bool, pub drive_ask: f64, pub brake_ask: f64, pub roll: f64,
    pub plane: V3, pub edge: bool,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailerTire { pub load: f64, pub contact: V3, pub normal: V3, pub fy: f64, pub fx: f64, pub vx: f64 }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailerEval { pub hitch: V3, pub hitch_v: V3, pub force: V3, pub fwd: V3, pub up: V3, pub tires: [TrailerTire; 2], pub eta_rate: [f64; 2] }
#[derive(Clone, Debug, Default, PartialEq)]
pub struct WorldAero { pub f: AeroForces, pub outside: Vec<String> }
#[derive(Clone, Debug, Default)]
pub struct WorldEval {
    pub acc: [f64; NM], pub tires: [WorldTire; 4], pub spring_force: [f64; 4], pub spring_length: [f64; 4], pub eta_rate: [f64; 4], pub xi_rate: [f64; 4],
    pub aero: Option<WorldAero>, pub diss: f64, pub trailer: Option<TrailerEval>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TrailerSize { pub length: f64, pub hitch_height: f64, pub track: f64, pub cg_up: f64 }
#[derive(Clone, Copy, Debug, Default, Serialize)]
#[allow(non_snake_case)]
pub struct RoadFrame { pub O: V3, pub left: V3, pub up: V3, pub fwd: V3, pub h: f64 }
/// What the driver asks: the wheels' steer (rad), drive and brake force (N) at each, the trailer's brakes (N).
#[derive(Clone, Copy, Debug, Default)]
pub struct WorldDrive { pub steer: [f64; 4], pub drive: [f64; 4], pub brake: [f64; 4], pub trailer_brake: f64 }

pub const LOW_SPEED: f64 = 3.0;
const RELAX_MIN: f64 = 0.02; const RELAX_PER_SPEED: f64 = 0.004;
const HYST_SPEED: f64 = 0.01;
const HOLD: f64 = 0.005;
const ZETA: f64 = 0.5;
const T_SAG: f64 = 0.04; const T_ZETA: f64 = 0.3; const T_MU: f64 = 0.9; const T_CS: f64 = 7.0;
const AIR_RATE: f64 = 50.0;
const SLIP_LIMIT: f64 = 0.7;
const ROLL_FADE: f64 = 0.3;

const NM: usize = 14; const NA: usize = NM + 1;
const NY: usize = 40;
type Y = [f64; NY];
const ZERO3: V3 = [0.0; 3];

pub fn mat_of(o: &Quat) -> Mat {
    let [w, x, y, z] = *o;
    [
        [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y - w * z), 2.0 * (x * z + w * y)],
        [2.0 * (x * y + w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z - w * x)],
        [2.0 * (x * z - w * y), 2.0 * (y * z + w * x), 1.0 - 2.0 * (x * x + y * y)],
    ]
}
#[inline(always)]
pub fn mul(r: &Mat, a: V3, s: f64) -> V3 {
    [(r[0][0] * a[0] + r[0][1] * a[1] + r[0][2] * a[2]) * s, (r[1][0] * a[0] + r[1][1] * a[1] + r[1][2] * a[2]) * s, (r[2][0] * a[0] + r[2][1] * a[1] + r[2][2] * a[2]) * s]
}
fn arr(v: Vec3) -> V3 { [v.x, v.y, v.z] }
pub fn quat_of(m: &Mat) -> Quat {
    let t = m[0][0] + m[1][1] + m[2][2];
    let (w, x, y, z);
    if t > 0.0 {
        let s = sqrt(t + 1.0) * 2.0;
        w = s / 4.0; x = (m[2][1] - m[1][2]) / s; y = (m[0][2] - m[2][0]) / s; z = (m[1][0] - m[0][1]) / s;
    } else if m[0][0] > m[1][1] && m[0][0] > m[2][2] {
        let s = sqrt(1.0 + m[0][0] - m[1][1] - m[2][2]) * 2.0;
        w = (m[2][1] - m[1][2]) / s; x = s / 4.0; y = (m[0][1] + m[1][0]) / s; z = (m[0][2] + m[2][0]) / s;
    } else if m[1][1] > m[2][2] {
        let s = sqrt(1.0 + m[1][1] - m[0][0] - m[2][2]) * 2.0;
        w = (m[0][2] - m[2][0]) / s; x = (m[0][1] + m[1][0]) / s; y = s / 4.0; z = (m[1][2] + m[2][1]) / s;
    } else {
        let s = sqrt(1.0 + m[2][2] - m[0][0] - m[1][1]) * 2.0;
        w = (m[1][0] - m[0][1]) / s; x = (m[0][2] + m[2][0]) / s; y = (m[1][2] + m[2][1]) / s; z = s / 4.0;
    }
    let l = hypot(&[w, x, y, z]);
    [w / l, x / l, y / l, z / l]
}
fn mat_mul(a: &Mat, b: &Mat) -> Mat { std::array::from_fn(|i| std::array::from_fn(|j| a[i][0] * b[0][j] + a[i][1] * b[1][j] + a[i][2] * b[2][j])) }
const AXES: Mat = [[0.0, 0.0, 1.0], [1.0, 0.0, 0.0], [0.0, 1.0, 0.0]];
fn unit(q: Quat) -> Quat { let l = hypot(&q); [q[0] / l, q[1] / l, q[2] / l, q[3] / l] }

/// The tables that take time to make, kept for the next car with the same tires.
static TIRES: Mutex<Vec<(crate::tire::geometry::TireProfile, TireForceModel, Arc<TireTable>)>> = Mutex::new(vec![]);
static PEAKS: Mutex<Vec<Arc<PeaksTable>>> = Mutex::new(vec![]);
pub fn tire_table_of(t: &CornerTire) -> Arc<TireTable> {
    if let Some(x) = TIRES.lock().unwrap().iter().find(|x| x.0 == t.profile && x.1 == t.model) { return x.2.clone(); }
    let made = Arc::new(TireTable::new(&t.profile, &t.model));
    let mut all = TIRES.lock().unwrap();
    if all.len() > 32 { all.remove(0); }
    all.push((t.profile, t.model, made.clone()));
    made
}
fn same_grip(a: &TireGrip, b: &TireGrip) -> bool { match (a, b) { (TireGrip::Mf(a), TireGrip::Mf(b)) => a == b, (TireGrip::Tir(a), TireGrip::Tir(b)) => Arc::ptr_eq(a, b), _ => false } }
pub fn peaks_table_of(grip: &TireGrip, pressure: Option<f64>, top: f64) -> Arc<PeaksTable> {
    let fz = max(1.0, round(top));
    if let Some(x) = PEAKS.lock().unwrap().iter().find(|x| x.fz_max == fz && x.pressure == pressure && same_grip(&x.grip, grip)) { return x.clone(); }
    let made = Arc::new(PeaksTable::new(grip, pressure, top));
    let mut all = PEAKS.lock().unwrap();
    if all.len() > 32 { all.remove(0); }
    all.push(made.clone());
    made
}

#[derive(Clone, Copy, Debug)]
struct Towed { m: f64, lt: f64, hh: f64, fz0: f64, kz: f64, cz: f64, beta: f64, hitch: V3, cg: V3, wheels: [V3; 2], inertia: V3 }
#[derive(Clone, Copy, Debug)]
struct Shaft { l: usize, r: usize, shaft: AxleShaft, couple: bool, rear: bool }
#[derive(Clone, Copy, Debug)]
struct Twist { stiffness: f64, ay: f64, mr: f64, cg_r: V3, rear: f64, c: f64, wi: usize, k: usize, y: usize }
/// The car as built, and the settings a run changes (a broken part, hot tires, a frame that gives).
pub struct Car {
    pub input: VehicleInput, pub sprung: Sprung, pub inertia: V3, pub static_load: [f64; 4], pub steady: VehicleResult, pub foot: [Footprint; 4],
    pub map: Arc<SurfaceMap>, pub lost_drive: [bool; 4], pub lost_brake: [bool; 4],
    ride: RideSpec, air: Option<(AirSpec, Option<SixReady>)>, /** The automatic Switches' inputs' aero, and how much of each now (`None` inside: the car's own). */ air_sets: Vec<Option<(AirSpec, Option<SixReady>)>>, air_now: Option<Vec<(f64, Option<usize>)>>, crr: f64, relax: f64, open: Ends<bool>,
    spring_now: [Option<SpringSpec>; 4], axle_now: [AxleShared; 4], no_damper: [bool; 4], no_second: [bool; 4],
    cg_b: V3, rad: [f64; 4], rim: [(f64, f64); 4], ex0: [f64; 4], side: [f64; 4], dz: [f64; 4], mass_now: [f64; 5], locks: [bool; 4],
    grip: [TireGrip; 4], pressure: [Option<f64>; 4], tables: [Arc<TireTable>; 4], peaks: [Arc<PeaksTable>; 4], lat: [Option<LateralSetup>; 4],
    shafts: Vec<Shaft>, tr: Option<Towed>, ftw: Option<Twist>, nu: usize, ny: usize, any_rigid: bool,
    held: [f64; 4], heat_grip: [f64; 4], heat_stiff: [f64; 4], give_at: Option<[f64; 4]>, crush_on: bool,
}
/// What the wheels remember from one step to the next.
#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct Memory { hints: [usize; 4], last_n: [V3; 4], last_t: [f64; 4], t_hints: [usize; 2], crush: [f64; 4], crush_j: [f64; 4] }
/// Workspace of one evaluation.
struct Buf {
    m: [[f64; NM]; NM], qv: [f64; NM], acc: [f64; NM],
    val: [[f64; K]; 4], der: [[f64; K]; 4], ax_s: [V3; 4], dwc_x: [V3; 4], dcp_x: [V3; 4], dl_x: [f64; 4],
    col_n: [usize; 8], col_i: [[usize; 3]; 8], col_t: [[V3; 3]; 8],
    r_p: [V3; 9], w: V3, qd: [f64; 8], r: Mat, tw_r: Mat, iw: Mat, f_spring: [f64; 4], second: [SecondAt; 4],
    cos_s: [f64; 4], sin_s: [f64; 4], drive_f: [f64; 4], brake_f: [f64; 4], trailer_brake: f64,
    eta_r: [f64; 4], xi_r: [f64; 4], t: [WorldTire; 4], diss: f64, aero: Option<WorldAero>, trailer: Option<TrailerEval>,
    t_sum: V3, rho_cg: V3, r_h: V3, shaft_drive: [f64; 4], shaft_radius: [f64; 4], shaft_on: [bool; 4], tan_slip: f64,
    mem: Memory,
}
const NONE: usize = usize::MAX;
impl Buf {
    /// A force at a place of the body's (r from its origin), and at the wheel's movement (a set of columns).
    #[inline(always)]
    fn push(&mut self, f: V3, ri: usize, set: usize) {
        let r = self.r_p[ri]; let q = &mut self.qv;
        q[0] += f[0]; q[1] += f[1]; q[2] += f[2];
        q[3] += r[1] * f[2] - r[2] * f[1]; q[4] += r[2] * f[0] - r[0] * f[2]; q[5] += r[0] * f[1] - r[1] * f[0];
        if set != NONE { for j in 0..self.col_n[set] { let t = &self.col_t[set][j]; q[6 + self.col_i[set][j]] += f[0] * t[0] + f[1] * t[1] + f[2] * t[2]; } }
    }
    fn add_aero(&mut self, f: AeroForces, outside: Vec<String>, share: f64) {
        let Some(a) = &mut self.aero else { self.aero = Some(WorldAero { f: if share == 1.0 { f } else { AeroForces { drag: f.drag * share, lift_f: f.lift_f * share, lift_r: f.lift_r * share, side: f.side * share } }, outside }); return };
        a.f.drag += f.drag * share; a.f.lift_f += f.lift_f * share; a.f.lift_r += f.lift_r * share; a.f.side += f.side * share;
        for o in outside { if !a.outside.contains(&o) { a.outside.push(o); } }
    }
    #[inline(always)]
    fn add_col(&mut self, set: usize, i: usize, t: V3) { let j = self.col_n[set]; self.col_n[set] += 1; self.col_i[set][j] = i; self.col_t[set][j] = t; }
    /// A mass at a place: its inertia, and the forces its movement asks.
    #[inline(always)]
    fn add_point(&mut self, m: f64, a: V3, ri: usize, set: usize) {
        let mm = &mut self.m; let r = self.r_p[ri]; let [r0, r1, r2] = r; let rr = r0 * r0 + r1 * r1 + r2 * r2;
        let [w0, w1, w2] = self.w;
        mm[0][0] += m; mm[1][1] += m; mm[2][2] += m;
        let (m01, m02, m12) = (m * (0.0 - r0 * r1), m * (0.0 - r0 * r2), m * (0.0 - r1 * r2));
        mm[3][3] += m * (rr - r0 * r0); mm[3][4] += m01; mm[3][5] += m02;
        mm[4][3] += m01; mm[4][4] += m * (rr - r1 * r1); mm[4][5] += m12;
        mm[5][3] += m02; mm[5][4] += m12; mm[5][5] += m * (rr - r2 * r2);
        mm[0][4] += m * r2; mm[0][5] -= m * r1; mm[1][3] -= m * r2; mm[1][5] += m * r0; mm[2][3] += m * r1; mm[2][4] -= m * r0;
        let (mut v0, mut v1, mut v2) = (0.0, 0.0, 0.0);
        if set != NONE {
            let n = self.col_n[set];
            for j in 0..n {
                let k = 6 + self.col_i[set][j]; let [t0, t1, t2] = self.col_t[set][j];
                mm[0][k] += m * t0; mm[1][k] += m * t1; mm[2][k] += m * t2;
                mm[3][k] += m * (r1 * t2 - r2 * t1); mm[4][k] += m * (r2 * t0 - r0 * t2); mm[5][k] += m * (r0 * t1 - r1 * t0);
                for i in 0..n {
                    let l = 6 + self.col_i[set][i];
                    if l >= k { let t = &self.col_t[set][i]; mm[k][l] += m * (t0 * t[0] + t1 * t[1] + t2 * t[2]); }
                }
                let qd = self.qd[self.col_i[set][j]];
                v0 += t0 * qd; v1 += t1 * qd; v2 += t2 * qd;
            }
        }
        let (c0, c1, c2) = (w1 * r2 - w2 * r1, w2 * r0 - w0 * r2, w0 * r1 - w1 * r0);
        let (u0, u1, u2) = (w1 * v2 - w2 * v1, w2 * v0 - w0 * v2, w0 * v1 - w1 * v0);
        let f = [((w1 * c2 - w2 * c1 + u0 * 2.0) + a[0]) * -m, ((w2 * c0 - w0 * c2 + u1 * 2.0) + a[1]) * -m, ((w0 * c1 - w1 * c0 + u2 * 2.0) + a[2]) * -m];
        self.push(f, ri, set);
    }
    /// The accelerations: M·a = Q, by elimination with the largest pivot.
    fn solve(&mut self, n: usize, trailer: bool) {
        let mm = &self.m; let mut a = [[0.0f64; NA]; NM]; let mut piv: [usize; NM] = std::array::from_fn(|i| i);
        for i in 0..n {
            for j in i..n { a[i][j] = mm[i][j]; }
            for j in 0..i { a[i][j] = mm[j][i]; }
            a[i][n] = self.qv[i];
        }
        for b in if trailer { &[3usize, 10][..] } else { &[3][..] } { let b = *b; a[b + 1][b] = mm[b + 1][b]; a[b + 2][b] = mm[b + 2][b]; a[b + 2][b + 1] = mm[b + 2][b + 1]; }
        for col in 0..n {
            let (mut p, mut best) = (col, a[piv[col]][col].abs());
            for r in col + 1..n { let v = a[piv[r]][col].abs(); if v > best { best = v; p = r; } }
            if best < 1e-300 { self.acc = [0.0; NM]; return; }
            piv.swap(p, col);
            let pr = a[piv[col]]; let pv = pr[col];
            for r in col + 1..n {
                let row = &mut a[piv[r]]; let f = row[col] / pv;
                if f == 0.0 { continue; }
                for c in col..=n { row[c] -= f * pr[c]; }
            }
        }
        for r in (0..n).rev() {
            let row = &a[piv[r]];
            let mut s = row[n];
            for c in r + 1..n { s -= row[c] * self.acc[c]; }
            self.acc[r] = s / row[r];
        }
    }
}
#[inline(always)] fn summed(i: usize, j: usize, trailer: bool) -> bool { i <= j || ((3..6).contains(&i) && (3..6).contains(&j)) || (trailer && (10..13).contains(&i) && (10..13).contains(&j)) }

/// The contact on a plane through `at` (its height z): the height over it, the contact point, the lean, the way down to it.
fn contact_on_at(wc: V3, axis: V3, n: V3, z: f64, at: V3) -> (f64, V3, f64, f64) {
    let h = (wc[0] - at[0]) * n[0] + (wc[1] - at[1]) * n[1] + (wc[2] - z) * n[2];
    let na = n[0] * axis[0] + n[1] * axis[1] + n[2] * axis[2];
    let (d0, d1, d2) = (-n[0] + axis[0] * na, -n[1] + axis[1] * na, -n[2] + axis[2] * na);
    let l = or(hypot3(d0, d1, d2), 1.0);
    let t = h / max(sqrt(max(0.0, 1.0 - na * na)), 0.05);
    (h, [wc[0] + (d0 / l) * t, wc[1] + (d1 / l) * t, wc[2] + (d2 / l) * t], na, t)
}
/// One wheel on the ground while a crest or bumps change its contact.
struct Contact { wc: V3, axis: V3, n: V3, g: (f64, f64), h: f64, tilt: f64, t: f64, cp: V3, on_road: V3, f0: f64, dir: V3 }

impl Car {
    #[inline(always)]
    fn read_corner(&self, b: &mut Buf, k: usize, q: f64, qp: f64) {
        match &self.input.corners[k].table {
            Table::Corner(t) => {
                t.read(q, false, &mut b.val[k], &mut b.der[k]);
                let v = &b.val[k]; let il = 1.0 / sqrt(v[6] * v[6] + v[7] * v[7] + v[8] * v[8]);
                b.ax_s[k] = [v[6] * il, v[7] * il, v[8] * il];
            }
            Table::Axle(t, left) => {
                let s = t.at(*left, q, qp); let o = &s.own; let (v, d) = (&mut b.val[k], &mut b.der[k]);
                v[0] = o.wc.x; v[1] = o.wc.y; v[2] = o.wc.z; v[9] = o.l; v[11] = o.ex.y; v[13] = o.dcpm.x; v[14] = o.dcpm.y; v[15] = o.dcpm.z;
                d[0] = o.dwc.x; d[1] = o.dwc.y; d[2] = o.dwc.z; d[9] = o.dl; d[11] = o.dex.y;
                b.ax_s[k] = arr(o.axis); b.dwc_x[k] = arr(s.dwc_x); b.dcp_x[k] = arr(s.dcpm_x); b.dl_x[k] = s.dl_x;
            }
        }
        if self.crush_on { b.val[k][1] += b.mem.crush[k]; }
    }
    #[inline(always)]
    fn read_wc(&self, k: usize, q: f64, qp: f64, crush: f64) -> V3 {
        let mut w = match &self.input.corners[k].table { Table::Corner(t) => { let (mut v, mut d) = ([0.0; K], [0.0; K]); t.read(q, true, &mut v, &mut d); [v[0], v[1], v[2]] } Table::Axle(t, left) => arr(t.at(*left, q, qp).own.wc) };
        if self.crush_on && crush != 0.0 { w[1] += crush; }
        w
    }
    /// The anti-roll bar's and shared springs' push per m of travel.
    #[inline]
    fn shared_at(&self, b: &Buf, k: usize, q: f64, qp: f64) -> f64 {
        let ax = &self.axle_now[k]; let kp = PARTNER[k];
        if ax.anti_roll_bar == AntiRollBar::None && ax.heave_spring == HeaveSpring::None { return 0.0; }
        let c = &self.input.corners;
        if let AntiRollBar::TorsionBar { bar_rate, lever, ends: None } = ax.anti_roll_bar { if lever > 0.0 && !c[k].on_axle() && !c[kp].on_axle() {
            let twist = ((b.val[k][11] - self.ex0[k]) - (b.val[kp][11] - self.ex0[kp])) / lever;
            let mut f = 0.0 - ((bar_rate * twist) / lever) * b.der[k][11];
            match &ax.heave_spring { HeaveSpring::WheelRate { rate } => f -= rate * (q + qp) / 2.0, HeaveSpring::Monoshock { rate, preload, .. } => f -= preload.unwrap_or(0.0) + rate * (q + qp) / 2.0, _ => {} }
            return f;
        } }
        shared_force(&c[k], Some(&c[kp]), ax, q, qp)
    }
    fn ask(&self, b: &mut Buf, d: Option<&WorldDrive>) {
        let Some(d) = d else { return };
        for k in 0..4 {
            b.cos_s[k] = cos(d.steer[k]); b.sin_s[k] = sin(d.steer[k]);
            b.drive_f[k] = if self.lost_drive[k] { 0.0 } else { d.drive[k] };
            b.brake_f[k] = if self.lost_brake[k] { 0.0 } else { max(0.0, d.brake[k]) };
        }
        b.trailer_brake = d.trailer_brake;
    }
    /// A held wheel, or a wheel straddling a crest's edge. Returns whether it's on the edge.
    fn crest_or_held(&self, k: usize, sl: &SurfaceSlot, hk: f64, c: &mut Contact) -> bool {
        let guess = [c.g.0, c.g.1, 0.0];
        let mut edge = false;
        c.on_road = if hk != 0.0 { contact_on_at(c.wc, c.axis, c.n, sl.z, guess).1 } else { c.cp };
        let Some(cr) = (if sl.crest { crest_near(&self.map, &sl.at, 2.0 * self.rad[k], self.foot[k].half) } else { None }) else { return false };
        let across = |q: V3| (dot3(sub3(q, cr.at), cr.fwd) > 0.0) != (cr.side == 1.0);
        if across(c.cp) {
            let so = surface_at(&self.map, c.cp[0], c.cp[1], cr.other, None);
            let mut nn = so.base_normal;
            let at = [c.cp[0], c.cp[1], 0.0];
            let mut ct = contact_on_at(c.wc, c.axis, nn, so.base_z + hk, at);
            if across(ct.1) { c.on_road = if hk != 0.0 { contact_on_at(c.wc, c.axis, nn, so.base_z, at).1 } else { ct.1 }; }
            else {
                let da = dot3(cr.dir, c.axis);
                let e = add3(cr.at, scl3(cr.dir, if da.abs() > 0.1 { dot3(sub3(c.wc, cr.at), c.axis) / da } else { 0.0 }));
                nn = norm3(sub3(c.wc, e)); ct = contact_on_at(c.wc, c.axis, nn, e[2] + hk, e); edge = true;
                c.on_road = if hk != 0.0 { contact_on_at(c.wc, c.axis, nn, e[2], e).1 } else { ct.1 };
            }
            c.n = nn; c.h = ct.0; c.tilt = ct.2; c.t = ct.3; c.cp = ct.1;
        }
        edge
    }
    /// The tire on bumps: the road under its whole footprint.
    fn on_rough(&self, k: usize, at: &CourseWhere, rough: &Rough, stiff: f64, c: &mut Contact) {
        let t = &self.input.corners[k].tire; let (nn, axis, h0, tilt) = (c.n, c.axis, c.h, c.tilt);
        let dn = norm3(add3(scl3(nn, -1.0), scl3(axis, tilt)));
        let e = crs3(dn, axis);
        let (ch, sh) = (cos(at.heading), sin(at.heading));
        let (c0, c1, gx, gy) = (c.wc[0], c.wc[1], c.g.0, c.g.1);
        let bumps = Bumps::new(&self.map, at);
        let rise = |s: f64, x: f64, u: f64| {
            let ox = c0 + (s * axis[0] + x * e[0] + u * dn[0]) / 1000.0 - gx; let oy = c1 + (s * axis[1] + x * e[1] + u * dn[1]) / 1000.0 - gy;
            bumps.at(ox * ch + oy * sh, -ox * sh + oy * ch) * 1000.0 * nn[2]
        };
        let rp = road_patch(&t.profile, h0, tilt, rise, rough.up * 1000.0 * nn[2] + 2.0, (rough.fine * 1000.0) / 6.0);
        let fr = |pt: &crate::tire::geometry::LocalPatch| if pt.in_contact { tire_force(&t.model, &t.profile, pt).force } else { 0.0 };
        c.f0 = if rp.patch.in_contact { max(0.0, c.f0 + (fr(&rp.patch) - fr(&rp.flat)) * stiff) } else { 0.0 };
        if rp.patch.in_contact {
            let cos_g = sqrt(max(1e-12, 1.0 - tilt * tilt));
            let in_plane = norm3(add3(scl3(e, -rp.lean), scl3(dn, -1.0)));
            c.dir = norm3(add3(scl3(in_plane, cos_g), scl3(axis, tilt)));
            c.cp = add3(c.wc, add3(scl3(e, rp.x / 1000.0), scl3(dn, rp.y / 1000.0)));
            c.h = h0 - (rp.patch.penetration - rp.flat.penetration);
        }
    }
    fn turn_shafts(&self, b: &mut Buf) {
        let up = mul(&b.r, [0.0, 1.0, 0.0], 1.0);
        for s in &self.shafts {
            let (l, r) = (s.l, s.r);
            let moment = shaft_moment(&s.shaft, b.shaft_drive[l] * b.shaft_radius[l] + b.shaft_drive[r] * b.shaft_radius[r]);
            if let Some(t) = &self.ftw { b.qv[t.wi] += moment * ((if !s.couple && s.rear { 1.0 } else { 0.0 }) - if s.shaft.from == ShaftFrom::Rear { 1.0 } else { 0.0 }); }
            if !s.couple { continue; }
            let d = sub3(b.t[l].wheel_center, b.t[r].wheel_center);
            let f = couple_force(moment, hypot3(d[0], d[1], d[2]));
            if f == 0.0 || f != f { continue; }
            for (k, f) in [(l, f), (r, -f)] {
                if b.shaft_on[k] { for j in 0..b.col_n[k] { let t = &b.col_t[k][j]; b.qv[6 + b.col_i[k][j]] += f * (up[0] * t[0] + up[1] * t[1] + up[2] * t[2]); } }
            }
        }
        b.shaft_drive = [0.0; 4]; b.shaft_on = [false; 4];
    }
    fn air_forces(&self, b: &mut Buf, y: &Y, (air, six): &(AirSpec, Option<SixReady>), share: f64) {
        let (w, bv, bp, r_cg) = ([y[14], y[15], y[16]], [y[11], y[12], y[13]], [y[0], y[1], y[2]], b.r_p[8]);
        let mut v_cg = add3(bv, crs3(w, r_cg));
        if let Some(wind) = air.wind { v_cg = sub3(v_cg, wind); }
        let speed = hypot3(v_cg[0], v_cg[1], v_cg[2]);
        if !(speed > 1e-3) { return; }
        let wb = self.input.wheelbase; let rm = b.r;
        fn force(b: &mut Buf, f: V3, r: V3) { b.r_p[8] = r; b.push(f, 8, NONE); }
        let (left, up, fwd) = (mul(&rm, [1.0, 0.0, 0.0], 1.0), mul(&rm, [0.0, 1.0, 0.0], 1.0), mul(&rm, [0.0, 0.0, 1.0], 1.0));
        let ground = |x: usize, z: usize| (scl3(add3(b.t[x].plane, b.t[z].plane), 0.5), norm3(add3(b.t[x].normal, b.t[z].normal)));
        let (gf, gr) = (ground(0, 1), ground(2, 3));
        let (r_f, r_r) = (ZERO3, mul(&rm, [0.0, 0.0, -wb], 1.0 / 1000.0));
        let rh = (1000.0 * dot3(sub3(bp, gf.0), gf.1), 1000.0 * dot3(sub3(add3(bp, r_r), gr.0), gr.1));
        let rh0 = (-self.input.ground_y, -self.input.ground_y);
        let n_g = norm3(add3(gf.1, gr.1));
        let roll = asin(max(-1.0, min(1.0, dot3(left, n_g))));
        let sideslip = atan2(dot3(v_cg, left), dot3(v_cg, fwd).abs());
        let a = AeroInput { model: air.model.clone(), rho: air.rho, speed };
        if let Some(six) = six {
            let loads = aero_loads_ready(&a, &AeroState { rh, rh0, yaw: sideslip, roll, wheelbase: wb, drag_z: None }, six);
            let f_h = norm3(sub3(fwd, scl3(n_g, dot3(fwd, n_g)))); let l_h = crs3(n_g, f_h);
            let in_level = |v: V3| add3(add3(scl3(l_h, v[0]), scl3(n_g, v[1])), scl3(f_h, v[2]));
            let mut outside: Vec<String> = vec![];
            for l in &loads {
                force(b, scl3(in_level(l.force), share), mul(&rm, l.at, 1.0 / 1000.0));
                let mw = scl3(in_level(l.moment), share);
                b.qv[3] += mw[0]; b.qv[4] += mw[1]; b.qv[5] += mw[2];
                for o in &l.outside { if !outside.contains(o) { outside.push(o.clone()); } }
            }
            b.add_aero(loads_summary(&loads, wb), outside, share);
        } else {
            let f = aero_forces(&a, rh, rh0, roll, sideslip, 2600.0); let cg = self.cg_b;
            force(b, scl3(v_cg, (-f.drag / speed) * share), mul(&rm, [cg[0] * 1000.0, self.input.ground_y + air.model.drag_height, cg[2] * 1000.0], 1.0 / 1000.0));
            force(b, scl3(up, f.lift_f * share), r_f);
            force(b, scl3(up, f.lift_r * share), r_r);
            if f.side != 0.0 { force(b, scl3(left, f.side * share), mul(&rm, [cg[0] * 1000.0, cg[1] * 1000.0, -air.model.side_cp.unwrap_or(0.6 * wb)], 1.0 / 1000.0)); }
            b.add_aero(f, vec![], share);
        }
    }
    fn towed(&self, b: &mut Buf, y: &Y, drive: bool) {
        let Some(tr) = &self.tr else { return };
        let (w, rt, wt) = ([y[14], y[15], y[16]], mat_of(&[y[29], y[30], y[31], y[32]]), [y[33], y[34], y[35]]);
        b.t_sum = ZERO3;
        let r_h = mul(&b.r, tr.hitch, 1.0); b.r_h = r_h;
        let h = add3([y[0], y[1], y[2]], r_h); let v_h = add3([y[11], y[12], y[13]], crs3(w, r_h));
        const IX: [usize; 9] = [0, 1, 2, 3, 4, 5, 10, 11, 12];
        let neg_x = |r: V3| [[0.0, r[2], -r[1]], [-r[2], 0.0, r[0]], [r[1], -r[0], 0.0]];
        let force_t = |b: &mut Buf, f: V3, rho: V3| { let (a, c) = (crs3(r_h, f), crs3(rho, f)); for j in 0..3 { b.qv[j] += f[j]; b.qv[3 + j] += a[j]; b.qv[10 + j] += c[j]; } };
        let rho_cg = mul(&rt, tr.cg, 1.0); b.rho_cg = rho_cg;
        {
            let (xh, xr) = (neg_x(r_h), neg_x(rho_cg));
            let mut j_ = [[0.0; 13]; 3];
            for a in 0..3 { j_[a][a] = 1.0; for c in 0..3 { j_[a][3 + c] = xh[a][c]; j_[a][10 + c] = xr[a][c]; } }
            for i in IX { for j in IX { if summed(i, j, true) { b.m[i][j] += tr.m * (j_[0][i] * j_[0][j] + j_[1][i] * j_[1][j] + j_[2][i] * j_[2][j]); } } }
            force_t(b, scl3(add3(crs3(w, crs3(w, r_h)), crs3(wt, crs3(wt, rho_cg))), -tr.m), rho_cg);
        }
        force_t(b, [0.0, 0.0, -tr.m * G], rho_cg);
        let it: Mat = std::array::from_fn(|a| std::array::from_fn(|c| rt[a][0] * tr.inertia[0] * rt[c][0] + rt[a][1] * tr.inertia[1] * rt[c][1] + rt[a][2] * tr.inertia[2] * rt[c][2]));
        for a in 0..3 { for c in 0..3 { b.m[10 + a][10 + c] += it[a][c]; } }
        let gt = crs3(wt, [dot3(it[0], wt), dot3(it[1], wt), dot3(it[2], wt)]);
        for j in 0..3 { b.qv[10 + j] -= gt[j]; }
        let fwd_t = mul(&rt, [0.0, 0.0, 1.0], 1.0);
        let mut tires = [TrailerTire::default(); 2]; let mut eta_rate = [0.0; 2];
        for j in 0..2 {
            let rho = mul(&rt, tr.wheels[j], 1.0);
            let p = add3(h, rho);
            let sf = surface_at(&self.map, p[0], p[1], b.mem.t_hints[j], None);
            b.mem.t_hints[j] = sf.at.segment;
            let nn = sf.normal;
            let sq_ = T_SAG + (sf.z - p[2]) * nn[2];
            let v_p = add3(v_h, crs3(wt, rho));
            let close = dot3(v_p, nn);
            let load = if sq_ > 0.0 { max(0.0, tr.kz * sq_ - tr.cz * close) } else { 0.0 };
            if load > 0.0 { b.diss += tr.cz * close * close; }
            let mut tire = TrailerTire { load, contact: [p[0], p[1], sf.z], normal: nn, fy: 0.0, fx: 0.0, vx: 0.0 };
            let mut f = scl3(nn, load);
            let eta = y[36 + j];
            if drive {
                let fw = norm3(sub3(fwd_t, scl3(nn, dot3(fwd_t, nn)))); let lw = crs3(nn, fw);
                let (vx, vy) = (dot3(v_p, fw), dot3(v_p, lw)); let ax = vx.abs();
                tire.vx = vx;
                if load > 0.0 {
                    let sigma = max3(self.relax, RELAX_MIN, ax * RELAX_PER_SPEED);
                    let mut de = -vy - (ax * eta) / sigma;
                    if eta.abs() >= sigma * b.tan_slip && de * eta > 0.0 { de = 0.0; }
                    eta_rate[j] = de;
                    let slip = atan(eta / sigma); let lim = T_MU * load;
                    let low = max(0.0, 1.0 - ax / LOW_SPEED);
                    let mut fx = -(b.trailer_brake / 2.0 + self.crr * load) * tanh(vx / ROLL_FADE);
                    if fx.abs() > lim { fx = sign(fx) * lim; }
                    let fy = lim * tanh((T_CS * slip) / T_MU) * sqrt(max(0.0, 1.0 - sq(fx / lim))) + low * 2.0 * ZETA * sqrt(((T_CS * load) / sigma) * (tr.fz0 / G)) * de;
                    tire.fx = fx; tire.fy = fy;
                    f = add3(f, add3(scl3(lw, fy), scl3(fw, fx)));
                } else { eta_rate[j] = -AIR_RATE * eta; }
            }
            b.t_sum = add3(b.t_sum, f);
            force_t(b, f, rho);
            tires[j] = tire;
        }
        b.trailer = Some(TrailerEval { hitch: h, hitch_v: v_h, force: ZERO3, fwd: fwd_t, up: mul(&rt, [0.0, 1.0, 0.0], 1.0), tires, eta_rate });
    }
    fn hitch_force(&self, b: &mut Buf, y: &Y) {
        let (Some(tr), Some(t)) = (&self.tr, &mut b.trailer) else { return };
        let (w, wt) = ([y[14], y[15], y[16]], [y[33], y[34], y[35]]); let a = &b.acc;
        let (wd, wtd) = ([a[3], a[4], a[5]], [a[10], a[11], a[12]]);
        let a_h = add3(add3([a[0], a[1], a[2]], crs3(wd, b.r_h)), crs3(w, crs3(w, b.r_h)));
        let a_cg = add3(add3(a_h, crs3(wtd, b.rho_cg)), crs3(wt, crs3(wt, b.rho_cg)));
        t.force = scl3(sub3(scl3(a_cg, tr.m), add3(b.t_sum, [0.0, 0.0, -tr.m * G])), -1.0);
    }
    /// The accelerations and the forces in a state.
    fn evaluate_at(&self, b: &mut Buf, y: &Y, drive: bool) {
        let c_ = &self.input.corners;
        let (p0, p1, p2) = (y[0], y[1], y[2]); let (v0, v1, v2) = (y[11], y[12], y[13]); let (w0, w1, w2) = (y[14], y[15], y[16]);
        let r = mat_of(&[y[3], y[4], y[5], y[6]]);
        b.r = r;
        b.m = [[0.0; NM]; NM]; b.qv = [0.0; NM];
        b.w = [w0, w1, w2];
        b.r_p[8] = mul(&r, self.cg_b, 1.0);
        b.add_point(self.mass_now[4], ZERO3, 8, NONE);
        b.push([0.0, 0.0, -self.sprung.mass * G], 8, NONE);
        let i_ = self.inertia;
        for a in 0..3 {
            let (a0, a1, a2) = (r[a][0] * i_[0], r[a][1] * i_[1], r[a][2] * i_[2]);
            for c in 0..3 { let v = a0 * r[c][0] + a1 * r[c][1] + a2 * r[c][2]; b.iw[a][c] = v; b.m[3 + a][3 + c] += v; }
        }
        let iw = b.iw;
        {
            let h = |a: &V3| a[0] * w0 + a[1] * w1 + a[2] * w2;
            let (h0, h1, h2) = (h(&iw[0]), h(&iw[1]), h(&iw[2]));
            b.qv[3] -= w1 * h2 - w2 * h1; b.qv[4] -= w2 * h0 - w0 * h2; b.qv[5] -= w0 * h1 - w1 * h0;
        }
        for k in 0..4 { b.qd[k] = y[17 + k]; }
        let (mut tw_off, mut tw_u, mut tw_a, mut tw_rate) = (ZERO3, ZERO3, ZERO3, 0.0);
        if let Some(f) = &self.ftw {
            let w = b.w; let phi = y[f.y];
            tw_rate = y[f.y + 1];
            b.qd[f.k] = tw_rate;
            let (c, s) = (cos(phi), sin(phi));
            for i in 0..3 { b.tw_r[i] = [r[i][0] * c + r[i][1] * s, -r[i][0] * s + r[i][1] * c, r[i][2]]; }
            for i in 0..3 { tw_off[i] = r[i][0] * s * f.ay + r[i][1] * (1.0 - c) * f.ay; }
            tw_u = [r[0][2], r[1][2], r[2][2]];
            tw_a = [r[0][1] * f.ay, r[1][1] * f.ay, r[2][1] * f.ay];
            let r_r = add3(mul(&b.tw_r, f.cg_r, 1.0), tw_off); let x = crs3(tw_u, sub3(r_r, tw_a)); let rx = crs3(r_r, x);
            let iu = [dot3(iw[0], tw_u), dot3(iw[1], tw_u), dot3(iw[2], tw_u)];
            for a in 0..3 { b.m[a][f.wi] += f.mr * x[a]; b.m[3 + a][f.wi] += f.mr * rx[a] + f.rear * iu[a]; }
            b.m[f.wi][f.wi] += f.mr * dot3(x, x) + f.rear * dot3(tw_u, iu);
            b.qv[f.wi] += -f.mr * G * x[2] - f.mr * dot3(x, crs3(w, crs3(w, r_r))) - f.stiffness * phi - f.c * tw_rate;
        }
        for k in 0..4 { self.read_corner(b, k, y[7 + k] * 1000.0, y[7 + PARTNER[k]] * 1000.0); }
        let mut qi = [0.0; 4];
        let links = &self.input.links[..];
        for k in 0..4 {
            let (l, dl) = (b.val[k][9], b.der[k][9]);
            let fs = match &self.spring_now[k] { Some(s) if l.is_finite() => spring_force(s, l), _ => 0.0 };
            b.f_spring[k] = fs;
            if c_[k].rigid { continue; }
            let kp = PARTNER[k]; let q = y[7 + k] * 1000.0;
            qi[k] += (if dl.is_finite() { fs * dl } else { 0.0 }) + self.shared_at(b, k, q, y[7 + kp] * 1000.0) + if links.is_empty() { 0.0 } else { link_force(links, k, q, |o| y[7 + o] * 1000.0) };
            if c_[k].on_axle() && b.dl_x[k].is_finite() { qi[kp] += fs * b.dl_x[k]; }
            if let Some(u) = c_[k].second.as_ref().filter(|_| !self.no_second[k]) { let a = u.at(q, y[7 + kp] * 1000.0); let f2 = u.force(a.l); b.second[k] = a; qi[k] += f2 * a.dl; qi[kp] += f2 * a.dl_x; }
        }
        for k in 0..4 { b.qv[6 + k] += qi[k]; }
        b.eta_r = [0.0; 4]; b.xi_r = [0.0; 4];
        let mut diss = 0.0;
        for k in 0..4 {
            let c = &c_[k]; let kp = PARTNER[k]; let sd = self.side[k];
            let on_tw = self.ftw.is_some() && k >= 2;
            let a = if on_tw { b.tw_r } else { r };
            let v = b.val[k]; let d = b.der[k]; let mm = 1.0 / 1000.0;
            let mut rw = mul(&a, [sd * v[0], v[1], v[2] + self.dz[k]], mm);
            if on_tw { rw[0] += tw_off[0]; rw[1] += tw_off[1]; rw[2] += tw_off[2]; }
            b.r_p[k] = rw;
            let (c0, c1, c2) = (p0 + rw[0], p1 + rw[1], p2 + rw[2]);
            let ax = mul(&a, [sd * b.ax_s[k][0], b.ax_s[k][1], b.ax_s[k][2]], 1.0);
            let on_axle = c.on_axle();
            b.col_n[k] = 0; b.col_n[4 + k] = 0;
            #[inline(always)] fn m3(a: &Mat, x: f64, y: f64, z: f64) -> V3 { [a[0][0] * x + a[0][1] * y + a[0][2] * z, a[1][0] * x + a[1][1] * y + a[1][2] * z, a[2][0] * x + a[2][1] * y + a[2][2] * z] }
            if !c.rigid {
                b.add_col(k, k, m3(&a, sd * d[0], d[1], d[2]));
                b.add_col(4 + k, k, m3(&a, sd * v[13], v[14], v[15]));
                if on_axle {
                    let (f, g) = (b.dwc_x[k], b.dcp_x[k]);
                    b.add_col(k, kp, m3(&a, sd * f[0], f[1], f[2]));
                    b.add_col(4 + k, kp, m3(&a, sd * g[0], g[1], g[2]));
                }
            }
            let mut tw_wc = ZERO3;
            if on_tw { let twk = self.ftw.as_ref().unwrap().k; tw_wc = crs3(tw_u, sub3(rw, tw_a)); b.add_col(k, twk, tw_wc); b.add_col(4 + k, twk, ZERO3); }
            let (qd, qdp) = (y[17 + k], y[17 + kp]);
            let mut ap = ZERO3;
            if !c.rigid {
                let vp = if on_axle { qdp } else { 0.0 }; let spd = max(qd.abs(), vp.abs());
                if spd > 1e-6 {
                    let dt = 5e-4 / spd; let (dk, dp) = (dt * qd * 1000.0, dt * vp * 1000.0); let (lo, hi) = (c.table.lo(), c.table.hi());
                    let qk = min(hi - dk.abs(), max(lo + dk.abs(), y[7 + k] * 1000.0));
                    let mut qp = 0.0;
                    if on_axle { let t = &c_[kp].table; qp = min(t.hi() - dp.abs(), max(t.lo() + dp.abs(), y[7 + kp] * 1000.0)); }
                    let cr = b.mem.crush[k];
                    let (wa, wo, wv) = (self.read_wc(k, qk + dk, qp + dp, cr), self.read_wc(k, qk, qp, cr), self.read_wc(k, qk - dk, qp - dp, cr));
                    let s = 1.0 / (1000.0 * dt * dt);
                    ap = mul(&a, [sd * (wa[0] - 2.0 * wo[0] + wv[0]), wa[1] - 2.0 * wo[1] + wv[1], wa[2] - 2.0 * wo[2] + wv[2]], s);
                }
            }
            if on_tw && tw_rate != 0.0 { ap = add3(ap, scl3(crs3(tw_u, tw_wc), tw_rate * tw_rate)); }
            b.add_point(self.mass_now[k], ap, k, k);
            b.push([0.0, 0.0, -c.unsprung_mass * G], k, k);
            let l = v[9];
            if !c.rigid {
                let dl = if d[9].is_finite() { d[9] } else { 0.0 }; let dx = if on_axle && b.dl_x[k].is_finite() { b.dl_x[k] } else { 0.0 };
                let ld = dl * qd + dx * qdp;
                let fd = match &c.damper { Some(dm) if !self.no_damper[k] => damper_force(dm, ld), _ => 0.0 };
                diss += fd * ld;
                b.qv[6 + k] -= dl * fd;
                if dx != 0.0 { b.qv[6 + kp] -= dx * fd; }
                if let Some(sn) = &self.spring_now[k] { if let (Some(kind), Some(bl)) = (sn.bump_stop_kind, sn.bump_stop_length) { if kind != BumpStopKind::Elastic && l.is_finite() && l < bl {
                    let x = bl - l;
                    let fb = if kind == BumpStopKind::Rubber { ((sn.bump_stop_rate.unwrap_or(0.0) * x / 3.0)) * tanh(-ld / HYST_SPEED) } else { sn.bump_stop_damping.unwrap_or(0.0) * max(0.0, -ld) * min(1.0, x / 5.0) };
                    diss -= fb * ld;
                    b.qv[6 + k] += dl * fb;
                    if dx != 0.0 { b.qv[6 + kp] += dx * fb; }
                } } }
                if let Some(dm) = c.second.as_ref().filter(|_| !self.no_second[k]).and_then(|u| u.damper.as_ref()) {
                    let a = b.second[k]; let v2 = a.dl * qd + a.dl_x * qdp; let f2 = damper_force(dm, v2);
                    diss += f2 * v2;
                    b.qv[6 + k] -= a.dl * f2;
                    if a.dl_x != 0.0 { b.qv[6 + kp] -= a.dl_x * f2; }
                }
                for l in links {
                    let (la, lb) = (l.a.k(), l.b.k());
                    let Some(dm) = &l.damper else { continue };
                    if la != k && lb != k { continue; }
                    let ko = if la == k { lb } else { la };
                    let sum = l.mode == LinkMode::Sum;
                    let ls = -(qd + if sum { 1.0 } else { -1.0 } * y[17 + ko]) / if sum { 2.0 } else { 1.0 }; let fm = damper_force(dm, ls);
                    diss -= fm * qd;
                    b.qv[6 + k] += fm;
                }
                if let HeaveSpring::Monoshock { damper: Some(dm), .. } = &self.axle_now[k].heave_spring { if !self.no_damper[k] && !self.no_damper[kp] {
                    let ls = -(qd + qdp) / 2.0; let fm = damper_force(dm, ls);
                    diss -= fm * qd;
                    b.qv[6 + k] += fm;
                } }
            }
            // The road under where the wheel touched last.
            let (gx, gy);
            {
                let ln = b.mem.last_n[k]; let dn = ln[0] * ax[0] + ln[1] * ax[1] + ln[2] * ax[2]; let t = b.mem.last_t[k];
                let (g0, g1, g2) = (-ln[0] + ax[0] * dn, -ln[1] + ax[1] * dn, -ln[2] + ax[2] * dn); let gl = or(hypot3(g0, g1, g2), 1.0);
                gx = c0 + (g0 / gl) * t; gy = c1 + (g1 / gl) * t;
            }
            let hk = self.held[k];
            let mut sl = SurfaceSlot::default();
            surface_into(&self.map, gx, gy, b.mem.hints[k], self.foot[k], &mut sl);
            let seg = sl.at.segment; b.mem.hints[k] = seg;
            let mut n = [sl.nx, sl.ny, sl.nz];
            let mut h = (c0 - gx) * n[0] + (c1 - gy) * n[1] + (c2 - (sl.z + hk)) * n[2];
            let mut tilt = n[0] * ax[0] + n[1] * ax[1] + n[2] * ax[2];
            let (mut tc, mut q);
            {
                let (e0, e1, e2) = (-n[0] + ax[0] * tilt, -n[1] + ax[1] * tilt, -n[2] + ax[2] * tilt); let l = or(hypot3(e0, e1, e2), 1.0);
                tc = h / max(sqrt(max(0.0, 1.0 - tilt * tilt)), 0.05);
                q = [c0 + (e0 / l) * tc, c1 + (e1 / l) * tc, c2 + (e2 / l) * tc];
            }
            let mut edge = sl.kink;
            let mut plane = q;
            let wc = [c0, c1, c2];
            if hk != 0.0 || sl.crest {
                let mut c = Contact { wc, axis: ax, n, g: (gx, gy), h, tilt, t: tc, cp: q, on_road: q, f0: 0.0, dir: n };
                if self.crest_or_held(k, &sl, hk, &mut c) { edge = true; }
                n = c.n; h = c.h; tilt = c.tilt; tc = c.t; q = c.cp; plane = c.on_road;
            }
            b.mem.last_n[k] = n; b.mem.last_t[k] = min(max(tc, 0.0), 2.0 * self.rad[k]);
            let mut h0 = h * 1000.0; let mut f0 = 0.0;
            let tg = &self.tables[k]; let stiff = self.heat_stiff[k];
            if tg.half > 0.0 { f0 = tg.at(h0, tilt); }
            else if !(h0 >= tg.h_hi) {
                let nt = COLS; let dd = &tg.data[..];
                let fi = max(0.0, (h0 - tg.h_lo) / DH); let fj = min(nt as f64 - 1.0, max(0.0, (tilt - T0) / DT));
                let i = min(tg.rows as f64 - 2.0, fi.floor()); let j = min(nt as f64 - 2.0, fj.floor()); let (a, bb) = (min(1.0, fi - i), fj - j);
                let (i, j) = (i as usize, j as usize); let s = &dd[i * nt + j..][..nt + 2];
                let f = (1.0 - a) * ((1.0 - bb) * s[0] + bb * s[1]) + a * ((1.0 - bb) * s[nt] + bb * s[nt + 1]);
                f0 = if h0 >= tg.h_lo { f } else { f + ((tg.h_lo - h0) / DH) * (dd[j] - dd[nt + j]) };
            }
            f0 *= stiff;
            let mut dir = n;
            if let Some(rough) = &sl.rough {
                let mut c = Contact { wc, axis: ax, n, g: (gx, gy), h: h0, tilt, t: tc, cp: q, on_road: q, f0, dir };
                self.on_rough(k, &sl.at, rough, stiff, &mut c);
                h0 = c.h; q = c.cp; f0 = c.f0; dir = c.dir;
            }
            #[inline(always)]
            fn moving(b: &Buf, set: usize, v: V3, r: V3) -> V3 {
                let w = b.w;
                let mut x = [v[0] + (w[1] * r[2] - w[2] * r[1]), v[1] + (w[2] * r[0] - w[0] * r[2]), v[2] + (w[0] * r[1] - w[1] * r[0])];
                for j in 0..b.col_n[set] { let u = b.qd[b.col_i[set][j]]; let t = &b.col_t[set][j]; x[0] += t[0] * u; x[1] += t[1] * u; x[2] += t[2] * u; }
                x
            }
            let mut load = 0.0;
            if f0 > 0.0 {
                let x = moving(b, k, [v0, v1, v2], rw);
                let (rr, over) = self.rim[k];
                let ct = self.ride.tire_damping + if rr - h0 - over > 0.0 { rim_damping(&c.tire.profile, tg, h0, tilt, self.static_load[k]) } else { 0.0 };
                let close = x[0] * dir[0] + x[1] * dir[1] + x[2] * dir[2];
                load = max(0.0, f0 - ct * close);
                diss += ct * close * close;
            }
            let s = [q[0] - p0, q[1] - p1, q[2] - p2];
            b.r_p[4 + k] = s;
            if on_tw { let t = crs3(tw_u, sub3(s, tw_a)); let j = b.col_n[4 + k] - 1; b.col_t[4 + k][j] = t; }
            if load > 0.0 { b.push([dir[0] * load, dir[1] * load, dir[2] * load], 4 + k, 4 + k); }
            let gamma = -asin(max(-1.0, min(1.0, tilt * sd)));
            let mut t = WorldTire { load, normal: dir, contact: q, wheel_center: wc, axis: ax, h0, tilt, segment: seg, follows: sl.rough.is_some(), gamma, edge, plane, ..Default::default() };
            if drive {
                let al = [ax[0] * sd, ax[1] * sd, ax[2] * sd]; let an = al[0] * n[0] + al[1] * n[1] + al[2] * n[2];
                let (t0, t1, t2) = (al[0] - n[0] * an, al[1] - n[1] * an, al[2] - n[2] * an); let tl = or(hypot3(t0, t1, t2), 1.0);
                let (l0, l1, l2) = (t0 / tl, t1 / tl, t2 / tl);
                let (u0, u1, u2, cd, sn) = (l1 * n[2] - l2 * n[1], l2 * n[0] - l0 * n[2], l0 * n[1] - l1 * n[0], b.cos_s[k], b.sin_s[k]);
                let fw = [u0 * cd + l0 * sn, u1 * cd + l1 * sn, u2 * cd + l2 * sn];
                let lw = [n[1] * fw[2] - n[2] * fw[1], n[2] * fw[0] - n[0] * fw[2], n[0] * fw[1] - n[1] * fw[0]];
                let yv = moving(b, 4 + k, [v0, v1, v2], s);
                let vx = yv[0] * fw[0] + yv[1] * fw[1] + yv[2] * fw[2]; let vy = yv[0] * lw[0] + yv[1] * lw[1] + yv[2] * lw[2]; let axs = vx.abs();
                let sigma = max3(self.relax, RELAX_MIN, axs * RELAX_PER_SPEED); let hold = max(HOLD, axs * RELAX_PER_SPEED);
                let (eta, xi) = (y[21 + k], y[25 + k]);
                t.vx = vx; t.vy = vy;
                if load > 0.0 {
                    let mut de = -vy - (axs * eta) / sigma;
                    if eta.abs() >= sigma * b.tan_slip && de * eta > 0.0 { de = 0.0; }
                    let dx = vx - (axs * xi) / hold;
                    b.eta_r[k] = de;
                    b.xi_r[k] = dx;
                    let pk = self.peaks[k].read(load, gamma);
                    let gt = self.heat_grip[k];
                    let low = max(0.0, 1.0 - axs / LOW_SPEED); let mc = self.static_load[k] / G;
                    let slip = atan(eta / sigma);
                    let lat = (match &self.lat[k] { Some(lc) => lateral_by(lc, slip, load, gamma), None => lateral(&self.grip[k], slip, &MFInputs { fz: load, gamma, pressure: self.pressure[k] }) }) * gt
                        + if low > 0.0 { low * 2.0 * ZETA * sqrt((max(pk[2], 0.0) / sigma) * mc) * de } else { 0.0 };
                    let (bk, dr) = (b.brake_f[k], b.drive_f[k]);
                    let brake_f = if bk > 0.0 { (-bk * xi) / hold - if low > 0.0 { low * 2.0 * ZETA * sqrt((bk / hold) * mc) * dx } else { 0.0 } } else { 0.0 };
                    let want = dr + brake_f;
                    let cap_x = max(pk[0], 0.0) * gt;
                    let (mut scale, mut at_limit) = (1.0, false); let side;
                    if !(cap_x > 1e-6) { scale = 0.0; side = 0.0; at_limit = want != 0.0; }
                    else if want.abs() > cap_x {
                        let braking = brake_f != 0.0 && sign(want) == sign(brake_f);
                        let locked = self.locks[k] && braking && axs > 0.5;
                        scale = ((if locked { pk[1] } else { 1.0 }) * cap_x) / want.abs();
                        side = if locked { 0.0 } else { 0.2 };
                        at_limit = true;
                    } else { let u = want / cap_x; side = sqrt(1.0 - u * u); }
                    let fy = lat * side;
                    b.push(scl3(lw, fy), 4 + k, 4 + k);
                    if brake_f != 0.0 { b.push(scl3(fw, brake_f * scale), 4 + k, if c.brake.on_chassis() { k } else { 4 + k }); }
                    if dr != 0.0 { b.push(scl3(fw, dr * scale), 4 + k, if c.drive == DriveMount::Hub { 4 + k } else { k }); }
                    if !self.shafts.is_empty() { b.shaft_drive[k] = dr * scale; b.shaft_radius[k] = max(0.05, h0 / 1000.0); b.shaft_on[k] = true; }
                    t.fx = want * scale; t.fy = fy; t.slip = slip; t.cap_x = cap_x; t.cap_y = max(pk[3], 0.0) * gt; t.at_limit = at_limit; t.drive_ask = dr; t.brake_ask = brake_f;
                    if self.crr > 0.0 {
                        let u = vx / ROLL_FADE; let roll = -self.crr * load * (if u >= 22.0 { 1.0 } else if u <= -22.0 { -1.0 } else { tanh(u) });
                        t.roll = roll;
                        b.push(scl3(fw, roll), 4 + k, k);
                    }
                } else {
                    b.eta_r[k] = -AIR_RATE * eta;
                    b.xi_r[k] = -AIR_RATE * xi;
                }
            }
            b.t[k] = t;
        }
        if drive && !self.shafts.is_empty() { self.turn_shafts(b); }
        b.aero = None;
        if drive { match &self.air_now {
            None => if let Some(air) = &self.air { self.air_forces(b, y, air, 1.0); },
            Some(now) => for &(w, i) in now { if let Some(air) = match i { None => &self.air, Some(i) => &self.air_sets[i] } { self.air_forces(b, y, air, w); } },
        } }
        b.trailer = None;
        b.diss = diss;
        if self.tr.is_some() { self.towed(b, y, drive); }
        if self.any_rigid { for k in 0..4 { if c_[k].rigid {
            for j in 0..self.nu { b.m[6 + k][j] = 0.0; b.m[j][6 + k] = 0.0; }
            b.m[6 + k][6 + k] = 1.0; b.qv[6 + k] = 0.0;
        } } }
        b.solve(self.nu, self.tr.is_some());
        if self.tr.is_some() { self.hitch_force(b, y); }
    }
    fn deriv(&self, b: &mut Buf, y: &Y, drive: bool, d: &mut Y) {
        self.evaluate_at(b, y, drive);
        fn turn(y: &Y, o: usize, w: usize, d: &mut Y) {
            let (qw, qx, qy, qz, wx, wy, wz) = (y[o], y[o + 1], y[o + 2], y[o + 3], y[w], y[w + 1], y[w + 2]);
            d[o] = (-wx * qx - wy * qy - wz * qz) / 2.0; d[o + 1] = (wx * qw + wy * qz - wz * qy) / 2.0; d[o + 2] = (wy * qw + wz * qx - wx * qz) / 2.0; d[o + 3] = (wz * qw + wx * qy - wy * qx) / 2.0;
        }
        d[0] = y[11]; d[1] = y[12]; d[2] = y[13];
        turn(y, 3, 14, d);
        for j in 0..4 { d[7 + j] = y[17 + j]; d[21 + j] = b.eta_r[j]; d[25 + j] = b.xi_r[j]; }
        for j in 0..10 { d[11 + j] = b.acc[j]; }
        if let Some(t) = &b.trailer { turn(y, 29, 33, d); for j in 0..3 { d[33 + j] = b.acc[10 + j]; } d[36] = t.eta_rate[0]; d[37] = t.eta_rate[1]; }
        if let Some(f) = &self.ftw { d[f.y] = y[f.y + 1]; d[f.y + 1] = b.acc[f.wi]; }
    }
    fn pack(&self, st: &WorldState) -> Y {
        let mut y = [0.0; NY];
        y[0..3].copy_from_slice(&st.p); y[3..7].copy_from_slice(&st.o); y[7..11].copy_from_slice(&st.q); y[11..14].copy_from_slice(&st.v); y[14..17].copy_from_slice(&st.w);
        y[17..21].copy_from_slice(&st.qd); y[21..25].copy_from_slice(&st.eta); y[25..29].copy_from_slice(&st.xi);
        if let Some(t) = &st.trailer { y[29..33].copy_from_slice(&t.o); y[33..36].copy_from_slice(&t.w); y[36..38].copy_from_slice(&t.eta); }
        if let Some(f) = &self.ftw { y[f.y] = st.tw[0]; y[f.y + 1] = st.tw[1]; }
        y
    }
    fn unpack(&self, y: &Y) -> WorldState {
        fn g<const N: usize>(y: &Y, o: usize) -> [f64; N] { y[o..o + N].try_into().unwrap() }
        WorldState {
            p: g(y, 0), o: g(y, 3), q: g(y, 7), v: g(y, 11), w: g(y, 14), qd: g(y, 17), eta: g(y, 21), xi: g(y, 25),
            trailer: self.tr.as_ref().map(|_| TrailerState { o: g(y, 29), w: g(y, 33), eta: g(y, 36) }), tw: self.ftw.as_ref().map_or([0.0; 2], |f| g(y, f.y)),
        }
    }
}
fn record(c: &Car, b: &Buf) -> WorldEval {
    let mut acc = [0.0; NM]; acc[..c.nu].copy_from_slice(&b.acc[..c.nu]);
    WorldEval { acc, tires: b.t, spring_force: b.f_spring, spring_length: std::array::from_fn(|k| b.val[k][9]), eta_rate: b.eta_r, xi_rate: b.xi_r, aero: b.aero.clone(), diss: b.diss, trailer: b.trailer }
}
/// What a car needs besides the solver's input.
#[derive(Clone, Debug, Default)]
pub struct WorldSpec { pub ride: Option<RideSpec>, pub air: Option<AirSpec>, pub air_sets: Vec<Option<AirSpec>>, pub rolling_resistance: f64 }
pub struct WorldCar { pub c: Car, b: Box<Buf> }

impl Car {
    /// How much of each input's aero there is (`None`: the car's own alone).
    pub fn set_air(&mut self, now: Option<Vec<(f64, Option<usize>)>>) { self.air_now = now; }
    pub fn set_abs(&mut self, abs: [bool; 4]) { self.locks = abs.map(|a| !a); }
}
impl WorldCar {
    /// `input`: the car standing still (no accelerations).
    pub fn new(input: &VehicleInput, spec: &WorldSpec, map: Arc<SurfaceMap>) -> WorldCar {
        let ride = spec.ride.unwrap_or_default();
        let mut in0 = input.clone();
        let tables: [Arc<TireTable>; 4] = std::array::from_fn(|k| tire_table_of(&in0.corners[k].tire));
        for k in 0..4 { in0.corners[k].tire_table = Some(tables[k].clone()); }
        let steady = solve_vehicle(&in0, &VehicleSolveOptions::default());
        let sp = sprung_properties(&in0);
        let static_load: [f64; 4] = std::array::from_fn(|k| steady.corners[k].tire_load);
        let wc_design = |k: usize| placement(k, in0.wheelbase).point(in0.corners[k].table.at(0.0).wc);
        let cg_t = in0.cg; let total = in0.total_mass;
        let horiz2 = |a: Vec3| (sq(a.x - cg_t.x) + sq(a.z - cg_t.z)) / 1e6;
        let yaw_total = ride.yaw_inertia.unwrap_or(total * sq(0.45 * in0.wheelbase / 1000.0));
        let yaw_s = max(0.1 * yaw_total, yaw_total - sp.mass * horiz2(sp.cg) - (0..4).fold(0.0, |a, k| a + in0.corners[k].unsprung_mass * horiz2(wc_design(k))));
        let inertia = [max(ride.pitch_inertia, 1e-3), max(yaw_s, 1e-3), max(ride.roll_inertia, 1e-3)];
        let grip: [TireGrip; 4] = std::array::from_fn(|k| in0.corners[k].tire.grip.clone().or(in0.tire_grip.clone()).unwrap_or_default());
        let pressure: [Option<f64>; 4] = std::array::from_fn(|k| in0.corners[k].tire.model.pressure());
        let mut shafts = vec![];
        if let Some(t) = &in0.torque_reaction { for (front, l, r) in [(true, 0, 1), (false, 2, 3)] {
            let Some(shaft) = *t.at(front) else { continue };
            let couple = shaft.on == ShaftOn::Axle && in0.corners[l].on_axle() && in0.corners[r].on_axle();
            if couple || in0.frame_twist.is_some() { shafts.push(Shaft { l, r, shaft, couple, rear: !front }); }
        } }
        let fz_top = 5.0 * max(static_load.iter().fold(-INF, |a, &b| max(a, b)), 100.0);
        let foot = std::array::from_fn(|k| { let t = &in0.corners[k].tire; let half = solve_loaded_height(&t.model, &t.profile, 0.0, static_load[k]).patch.length / 2000.0; Footprint { half: max(half, 0.02), reach: t.profile.radius / 1000.0 } });
        let tr = in0.trailer.filter(|t| t.mass > 0.0).map(|t| {
            let m = t.mass; let tau = min(0.9, max(-0.5, t.tongue_share));
            let (lt, hh) = (max(t.hitch_to_axle, 100.0) / 1000.0, max(0.0, t.hitch_height) / 1000.0);
            let k = t.yaw_radius.filter(|&r| r > 0.0).unwrap_or(0.45 * t.hitch_to_axle) / 1000.0;
            let track = or((wc_design(RL).x - wc_design(RR).x).abs() / 1000.0, 1.5);
            let fz0 = max(1.0, (m * G * (1.0 - tau)) / 2.0);
            let kz = fz0 / T_SAG;
            let hp = hitch_point(&t, in0.ground_y, in0.wheelbase);
            Towed {
                m, lt, hh, fz0, kz, cz: 2.0 * T_ZETA * sqrt((kz * fz0) / G), beta: min(1.0, max(0.0, t.brake_share)),
                hitch: [hp.x / 1000.0, hp.y / 1000.0, hp.z / 1000.0], cg: [0.0, (t.cg_height - t.hitch_height) / 1000.0, -lt * (1.0 - tau)],
                wheels: [[track / 2.0, -hh, -lt], [-track / 2.0, -hh, -lt]], inertia: [m * k * k, m * k * k, m * sq(0.35 * track)],
            }
        });
        let ny = if tr.is_some() { 38 } else { 29 };
        let nu = (if tr.is_some() { 13 } else { 10 }) + if in0.frame_twist.is_some() { 1 } else { 0 };
        let ftw = in0.frame_twist.map(|f| {
            let h = frame_halves(&sp, in0.wheelbase); let ay = f.axis_y / 1000.0; let mr = sp.mass * h.rear;
            let cg_r = [h.cg_r.x / 1000.0, h.cg_r.y / 1000.0, h.cg_r.z / 1000.0];
            let j = h.rear * max(ride.roll_inertia, 1e-3) + mr * sq(cg_r[1] - ay) + [RL, RR].iter().fold(0.0, |a, &k| { let wc = wc_design(k); a + in0.corners[k].unsprung_mass * (sq(wc.x / 1000.0) + sq(wc.y / 1000.0 - ay)) });
            Twist { stiffness: f.stiffness, ay, mr, cg_r, rear: h.rear, c: 2.0 * f.damping.unwrap_or(0.05) * sqrt(f.stiffness * j), wi: nu - 1, k: nu - 7, y: ny }
        });
        let rh0 = (-in0.ground_y, -in0.ground_y);
        let ready = |a: &Option<AirSpec>| a.clone().filter(|a| a.rho > 0.0).map(|a| { let six = SixReady::new(&a.model, rh0); (a, six) });
        let rad: [f64; 4] = std::array::from_fn(|k| in0.corners[k].tire.profile.radius / 1000.0);
        let c = Car {
            air: ready(&spec.air), air_sets: spec.air_sets.iter().map(ready).collect(), air_now: None, crr: max(0.0, spec.rolling_resistance), relax: max(0.0, ride.relaxation.unwrap_or(0.0) / 1000.0),
            open: Ends { front: in0.diff.front == DiffType::Open, rear: in0.diff.rear == DiffType::Open },
            spring_now: std::array::from_fn(|k| Some(in0.corners[k].spring)), axle_now: std::array::from_fn(|k| if is_front(k) { in0.shared.front.clone() } else { in0.shared.rear.clone() }), no_damper: [false; 4], no_second: [false; 4],
            lost_drive: [false; 4], lost_brake: [false; 4], cg_b: [sp.cg.x / 1000.0, sp.cg.y / 1000.0, sp.cg.z / 1000.0],
            rim: std::array::from_fn(|k| { let t = &in0.corners[k].tire.profile; (t.radius, 0.85 * (t.radius - t.rim_radius)) }),
            ex0: std::array::from_fn(|k| if in0.corners[k].on_axle() { f64::NAN } else { in0.corners[k].table.at(0.0).ex.y }),
            side: [1.0, -1.0, 1.0, -1.0], dz: std::array::from_fn(|k| if is_front(k) { 0.0 } else { -in0.wheelbase }),
            mass_now: std::array::from_fn(|k| if k < 4 { in0.corners[k].unsprung_mass } else { sp.mass }), locks: std::array::from_fn(|k| !in0.corners[k].abs),
            peaks: std::array::from_fn(|k| peaks_table_of(&grip[k], pressure[k], fz_top)), lat: std::array::from_fn(|k| lateral_setup(&grip[k], pressure[k])), grip, pressure, tables,
            shafts, tr, ftw, nu, ny: ny + if in0.frame_twist.is_some() { 2 } else { 0 }, any_rigid: in0.corners.iter().any(|c| c.rigid),
            held: [0.0; 4], heat_grip: [1.0; 4], heat_stiff: [1.0; 4], give_at: None, crush_on: false,
            foot, rad, ride, static_load, steady, inertia, sprung: sp, map, input: in0,
        };
        let b = Box::new(Buf {
            m: [[0.0; NM]; NM], qv: [0.0; NM], acc: [0.0; NM], val: [[0.0; K]; 4], der: [[0.0; K]; 4], ax_s: [ZERO3; 4], dwc_x: [ZERO3; 4], dcp_x: [ZERO3; 4], dl_x: [0.0; 4],
            col_n: [0; 8], col_i: [[0; 3]; 8], col_t: [[ZERO3; 3]; 8], r_p: [ZERO3; 9], w: ZERO3, qd: [0.0; 8], r: [ZERO3; 3], tw_r: [ZERO3; 3], iw: [ZERO3; 3], f_spring: [0.0; 4], second: [SecondAt::default(); 4],
            cos_s: [0.0; 4], sin_s: [0.0; 4], drive_f: [0.0; 4], brake_f: [0.0; 4], trailer_brake: 0.0, eta_r: [0.0; 4], xi_r: [0.0; 4], t: Default::default(), diss: 0.0, aero: None, trailer: None,
            t_sum: ZERO3, rho_cg: ZERO3, r_h: ZERO3, shaft_drive: [0.0; 4], shaft_radius: [0.0; 4], shaft_on: [false; 4], tan_slip: tan(SLIP_LIMIT),
            mem: Memory { last_n: [[0.0, 0.0, 1.0]; 4], last_t: rad, ..Default::default() },
        });
        WorldCar { c, b }
    }
    pub fn evaluate(&mut self, st: &WorldState, drive: Option<&WorldDrive>) -> WorldEval {
        self.c.ask(&mut self.b, drive);
        let y = self.c.pack(st);
        self.c.evaluate_at(&mut self.b, &y, drive.is_some());
        record(&self.c, &self.b)
    }
    /// One Runge–Kutta step, then the travel stops, the tires' stretch limits and a frame that gives.
    pub fn step(&mut self, st: &mut WorldState, h: f64, drive: Option<&WorldDrive>) -> WorldEval {
        let on = drive.is_some(); let (c, b) = (&self.c, &mut *self.b); let ny = c.ny;
        c.ask(b, drive);
        let y = c.pack(st); let mut o = y;
        let (mut k1, mut k2, mut k3, mut k4) = ([0.0; NY], [0.0; NY], [0.0; NY], [0.0; NY]);
        c.deriv(b, &y, on, &mut k1);
        for j in 0..ny { o[j] = y[j] + k1[j] * (h / 2.0); }
        c.deriv(b, &o, on, &mut k2);
        for j in 0..ny { o[j] = y[j] + k2[j] * (h / 2.0); }
        c.deriv(b, &o, on, &mut k3);
        for j in 0..ny { o[j] = y[j] + k3[j] * h; }
        c.deriv(b, &o, on, &mut k4);
        for j in 0..ny { o[j] = y[j] + (h / 6.0) * (k1[j] + 2.0 * k2[j] + 2.0 * k3[j] + k4[j]); }
        let mut n = c.unpack(&o);
        n.o = unit(n.o);
        if let Some(t) = &mut n.trailer { t.o = unit(t.o); }
        // Stops at the ends of the travel: +1 in droop, −1 in bump.
        let mut stops: [(usize, f64); 4] = [(0, 0.0); 4]; let mut ns = 0;
        for k in 0..4 {
            let cc = &c.input.corners[k];
            if cc.rigid { n.q[k] = 0.0; n.qd[k] = 0.0; continue; }
            let q = n.q[k] * 1000.0; let (lo, hi) = (cc.table.lo(), cc.table.hi());
            if q < lo { n.q[k] = lo / 1000.0; if n.qd[k] < 0.0 { stops[ns] = (k, 1.0); ns += 1; } }
            else if q > hi { n.q[k] = hi / 1000.0; if n.qd[k] > 0.0 { stops[ns] = (k, -1.0); ns += 1; } }
        }
        let mut e = self.evaluate(&n, drive);
        let c = &self.c;
        if on {
            let tan_l = self.b.tan_slip;
            for k in 0..4 {
                let ax = e.tires[k].vx.abs();
                let (e_max, x_max) = (max3(c.relax, RELAX_MIN, ax * RELAX_PER_SPEED) * tan_l, max(HOLD, ax * RELAX_PER_SPEED));
                n.eta[k] = max(-e_max, min(e_max, n.eta[k]));
                n.xi[k] = max(-x_max, min(x_max, n.xi[k]));
            }
            if let (Some(t), Some(et)) = (&mut n.trailer, &e.trailer) { for j in 0..2 {
                let e_max = max3(c.relax, RELAX_MIN, et.tires[j].vx.abs() * RELAX_PER_SPEED) * tan_l;
                t.eta[j] = max(-e_max, min(e_max, t.eta[j]));
            } }
        }
        if ns > 0 {
            let nu = c.nu; let trailer = c.tr.is_some(); let m = &self.b.m;
            for _ in 0..3 {
                let mut u: Vec<f64> = n.v.iter().chain(&n.w).chain(&n.qd).copied().collect();
                if let Some(t) = &n.trailer { u.extend_from_slice(&t.w); }
                if c.ftw.is_some() { u.push(n.tw[1]); }
                for &(k, s) in &stops[..ns] {
                    let qd = u[6 + k];
                    if if s > 0.0 { qd >= 0.0 } else { qd <= 0.0 } { continue; }
                    let mut ek = vec![0.0; nu]; ek[6 + k] = 1.0;
                    let a: Vec<Vec<f64>> = (0..nu).map(|i| (0..nu).map(|j| if summed(i, j, trailer) { m[i][j] } else { m[j][i] }).collect()).collect();
                    match solve_linear(&a, &ek) {
                        Some(wv) if wv[6 + k].abs() > 1e-12 => { let lam = -qd / wv[6 + k]; for j in 0..nu { u[j] += wv[j] * lam; } }
                        _ => u[6 + k] = 0.0,
                    }
                }
                n.v = [u[0], u[1], u[2]]; n.w = [u[3], u[4], u[5]]; n.qd = [u[6], u[7], u[8], u[9]];
                if let Some(t) = &mut n.trailer { t.w = [u[10], u[11], u[12]]; }
                if c.ftw.is_some() { n.tw[1] = u[nu - 1]; }
            }
            e = self.evaluate(&n, drive);
        }
        if let Some(give) = self.c.give_at {
            let c = &self.c; let mut own = [0.0; 4];
            for k in 0..4 {
                let cc = &c.input.corners[k]; let f = give[k];
                if cc.rigid || !(f > 0.0) || !(n.q[k] * 1000.0 >= cc.table.hi() - 1e-6) { continue; }
                let t = &e.tires[k];
                if !(t.load > f) { continue; }
                let kt = max(1.0, (c.tables[k].at(t.h0 - 1.0, t.tilt) - c.tables[k].at(t.h0, t.tilt)) * c.heat_stiff[k]);
                own[k] = (t.load - f) / kt;
            }
            let mut gave = false;
            for k in 0..4 {
                let dc = if c.input.corners[k].on_axle() { max(own[k], own[PARTNER[k]]) } else { own[k] };
                if !(dc > 0.0) { continue; }
                let f = if own[k] > 0.0 { give[k] } else { max(0.0, min(give[k], e.tires[k].load)) };
                self.b.mem.crush[k] += dc; self.b.mem.crush_j[k] += (f * dc) / 1000.0; gave = true;
            }
            if gave { e = self.evaluate(&n, drive); }
        }
        *st = n;
        e
    }
    /// Each mass with its place from the body's origin, and its velocity: the body, then the wheels.
    fn masses(&self, st: &WorldState) -> ([(f64, V3, V3); 5], Mat) {
        let c = &self.c; let r = mat_of(&st.o);
        let r_cg = mul(&r, c.cg_b, 1.0);
        let mut out = [(c.sprung.mass, r_cg, add3(st.v, crs3(st.w, r_cg))); 5];
        for k in 0..4 {
            let (r_k, v) = self.wheel(st, &r, k);
            out[k + 1] = (c.input.corners[k].unsprung_mass, r_k, v);
        }
        (out, r)
    }
    #[inline]
    fn wheel(&self, st: &WorldState, r: &Mat, k: usize) -> (V3, V3) {
        let c = &self.c; let cc = &c.input.corners[k]; let sd = c.side[k]; let q = st.q[k] * 1000.0;
        let (mut wc, dwc, dwc_x) = match &cc.table { Table::Corner(t) => { let s = t.at(q); (s.wc, s.dwc, None) } Table::Axle(t, left) => { let s = t.at(*left, q, st.q[PARTNER[k]] * 1000.0); (s.own.wc, s.own.dwc, Some(s.dwc_x)) } };
        if c.crush_on && self.b.mem.crush[k] != 0.0 { wc.y += self.b.mem.crush[k]; }
        let r_k = mul(r, [sd * wc.x, wc.y, wc.z + c.dz[k]], 1.0 / 1000.0);
        let mut v = add3(st.v, crs3(st.w, r_k));
        if !cc.rigid {
            v = add3(v, scl3(mul(r, [sd * dwc.x, dwc.y, dwc.z], 1.0), st.qd[k]));
            if let Some(x) = dwc_x { v = add3(v, scl3(mul(r, [sd * x.x, x.y, x.z], 1.0), st.qd[PARTNER[k]])); }
        }
        (r_k, v)
    }
    /// The whole car's center of mass (without a trailer): its place and velocity.
    pub fn center_of_mass(&self, st: &WorldState) -> (V3, V3) {
        let (out, _) = self.masses(st);
        let (mut m, mut p, mut v) = (0.0, ZERO3, ZERO3);
        for (mi, r, e) in out { m += mi; for j in 0..3 { p[j] += r[j] * mi; v[j] += e[j] * mi; } }
        let im = 1.0 / m;
        ([st.p[0] + p[0] * im, st.p[1] + p[1] * im, st.p[2] + p[2] * im], [v[0] * im, v[1] * im, v[2] * im])
    }
    pub fn angular_momentum(&self, st: &WorldState) -> V3 {
        let (out, r) = self.masses(st); let g = self.center_of_mass(st); let i = self.c.inertia;
        let mut h = ZERO3;
        for (m, rk, v) in out { h = add3(h, scl3(crs3(sub3(add3(st.p, rk), g.0), sub3(v, g.1)), m)); }
        let iw: Mat = std::array::from_fn(|a| std::array::from_fn(|b| r[a][0] * i[0] * r[b][0] + r[a][1] * i[1] * r[b][1] + r[a][2] * i[2] * r[b][2]));
        add3(h, [dot3(iw[0], st.w), dot3(iw[1], st.w), dot3(iw[2], st.w)])
    }
    /// All the energy in the car: movement, height, springs, tires (J).
    pub fn energy(&mut self, st: &WorldState) -> f64 {
        let (out, r) = self.masses(st); let i = self.c.inertia;
        let mut e = 0.0;
        for (m, rk, v) in out { e += 0.5 * m * dot3(v, v) + m * G * (st.p[2] + rk[2]); }
        let turned = |r: &Mat, w: V3| -> V3 { std::array::from_fn(|a| r[0][a] * w[0] + r[1][a] * w[1] + r[2][a] * w[2]) };
        let wb = turned(&r, st.w);
        e += 0.5 * (i[0] * sq(wb[0]) + i[1] * sq(wb[1]) + i[2] * sq(wb[2]));
        let n = 60;
        for j in 0..n { let s = (j as f64 + 0.5) / n as f64; let qi = self.internal(st.q.map(|q| q * s)); for k in 0..4 { e -= (qi[k] * st.q[k]) / n as f64; } }
        let ev = self.evaluate(&WorldState { v: ZERO3, w: ZERO3, qd: [0.0; 4], ..*st }, None);
        for k in 0..4 { let t = &ev.tires[k]; let mut h = t.h0; let top = self.c.tables[k].top(t.tilt); while h < top { e += self.c.tables[k].at(h + 0.025, t.tilt) * 0.05 / 1000.0; h += 0.05; } }
        if let (Some(tr), Some(t)) = (&self.c.tr, &st.trailer) {
            let rt = mat_of(&t.o); let (r_h, rho) = (mul(&r, tr.hitch, 1.0), mul(&rt, tr.cg, 1.0));
            let vc = add3(add3(st.v, crs3(st.w, r_h)), crs3(t.w, rho)); let wb = turned(&rt, t.w);
            e += 0.5 * tr.m * dot3(vc, vc) + tr.m * G * (st.p[2] + r_h[2] + rho[2]) + 0.5 * (tr.inertia[0] * sq(wb[0]) + tr.inertia[1] * sq(wb[1]) + tr.inertia[2] * sq(wb[2]));
            for w in tr.wheels {
                let p = add3(add3(st.p, r_h), mul(&rt, w, 1.0));
                let sf = surface_at(&self.c.map, p[0], p[1], self.b.mem.t_hints[0], None);
                let s = T_SAG + (sf.z - p[2]) * sf.normal[2];
                if s > 0.0 { e += 0.5 * tr.kz * s * s; }
            }
        }
        e
    }
    fn internal(&self, q: [f64; 4]) -> [f64; 4] {
        let c = &self.c; let mut out = [0.0; 4];
        for k in 0..4 {
            let cc = &c.input.corners[k]; let kp = PARTNER[k];
            if cc.rigid { continue; }
            let s = cc.sample(q[k] * 1000.0, q[kp] * 1000.0);
            let fs = match &c.spring_now[k] { Some(sn) if s.own.l.is_finite() => spring_force(sn, s.own.l), _ => 0.0 };
            out[k] += (if s.own.dl.is_finite() { fs * s.own.dl } else { 0.0 }) + shared_force(cc, Some(&c.input.corners[kp]), &c.axle_now[k], q[k] * 1000.0, q[kp] * 1000.0) + if c.input.links.is_empty() { 0.0 } else { link_force(&c.input.links, k, q[k] * 1000.0, |o| q[o] * 1000.0) };
            if let Some((_, _, dl)) = s.other { if dl.is_finite() { out[kp] += fs * dl; } }
            if let Some(u) = cc.second.as_ref().filter(|_| !c.no_second[k]) { let a = u.at(q[k] * 1000.0, q[kp] * 1000.0); let f2 = u.force(a.l); out[k] += f2 * a.dl; out[kp] += f2 * a.dl_x; }
        }
        out
    }
    /// The body's heading, pitch (+ nose up) and roll (+ left side up), rad.
    pub fn attitude(&self, st: &WorldState) -> (f64, f64, f64) {
        let r = mat_of(&st.o); let (fwd, left) = (mul(&r, [0.0, 0.0, 1.0], 1.0), mul(&r, [1.0, 0.0, 0.0], 1.0));
        let pitch = asin(max(-1.0, min(1.0, fwd[2])));
        (atan2(fwd[1], fwd[0]), pitch, asin(max(-1.0, min(1.0, left[2] / max(cos(pitch), 1e-9)))))
    }
    /// The car standing at a distance along the course, at rest.
    pub fn place(&mut self, total: f64) -> WorldState {
        let c = &mut self.c; let m = &mut self.b.mem;
        m.crush = [0.0; 4]; m.crush_j = [0.0; 4]; c.crush_on = c.give_at.is_some();
        let ctr = center_at(&c.map, total);
        let a = surface_at(&c.map, ctr.x, ctr.y, 0, None);
        let (grade, heading, bank) = (a.at.grade, ctr.heading, a.at.bank);
        let (ch, sh, cg, sg, cb, sb) = (cos(heading), sin(heading), cos(grade), sin(grade), cos(bank), sin(bank));
        let rz = [[ch, -sh, 0.0], [sh, ch, 0.0], [0.0, 0.0, 1.0]];
        let ry = [[cg, 0.0, -sg], [0.0, 1.0, 0.0], [sg, 0.0, cg]];
        let rx = [[1.0, 0.0, 0.0], [0.0, cb, sb], [0.0, -sb, cb]];
        let pose = &c.steady.pose;
        let (cr, sr, cp, sp) = (cos(pose.roll), sin(pose.roll), cos(pose.pitch), sin(pose.pitch));
        let r_pose = mat_mul(&[[cr, -sr, 0.0], [sr, cr, 0.0], [0.0, 0.0, 1.0]], &[[1.0, 0.0, 0.0], [0.0, cp, -sp], [0.0, sp, cp]]);
        let r_road = mat_mul(&rz, &mat_mul(&ry, &rx));
        let r = mat_mul(&r_road, &mat_mul(&AXES, &r_pose));
        let base = mat_mul(&r_road, &AXES);
        let up = mul(&base, [0.0, (pose.heave - c.input.ground_y) / 1000.0, 0.0], 1.0);
        for k in 0..4 { m.hints[k] = ctr.segment; m.last_n[k] = a.base_normal; m.last_t[k] = c.rad[k]; }
        let p0 = add3([ctr.x, ctr.y, a.z], up);
        let trailer = c.tr.as_ref().map(|tr| {
            m.t_hints = [ctr.segment; 2];
            let h = add3(p0, mul(&r, tr.hitch, 1.0));
            let turned = |th: f64| mat_mul(&base, &[[1.0, 0.0, 0.0], [0.0, cos(th), -sin(th)], [0.0, sin(th), cos(th)]]);
            let gap = |th: f64| { let p = add3(h, mul(&turned(th), [0.0, -tr.hh, -tr.lt], 1.0)); let sf = surface_at(&c.map, p[0], p[1], ctr.segment, None); (p[2] - sf.z) * sf.normal[2] };
            let (mut t0, mut t1) = (0.0, 0.01); let (mut g0, mut g1) = (gap(t0), gap(t1));
            let mut it = 0;
            while it < 12 && g1.abs() > 1e-7 && (g1 - g0).abs() > 1e-12 { let t2 = t1 - (g1 * (t1 - t0)) / (g1 - g0); t0 = t1; g0 = g1; t1 = t2; g1 = gap(t1); it += 1; }
            TrailerState { o: quat_of(&turned(t1)), w: ZERO3, eta: [0.0; 2] }
        });
        WorldState { p: p0, o: quat_of(&r), q: std::array::from_fn(|k| c.steady.corners[k].travel / 1000.0), trailer, tw: [pose.twist.unwrap_or(0.0), 0.0], ..Default::default() }
    }
    /// The road's plane under the car: the nearest point to the body's origin, its directions, the origin's height over it.
    pub fn road_frame(&self, st: &WorldState, e: &WorldEval) -> RoadFrame {
        let (mut c, mut nn) = (ZERO3, ZERO3);
        let n_on = e.tires.iter().filter(|t| t.load > 0.0).count();
        if n_on > 0 {
            let any_flat = e.tires.iter().any(|t| t.load > 0.0 && !t.edge);
            for t in e.tires.iter().filter(|t| t.load > 0.0) { c = add3(c, scl3(t.plane, 1.0 / n_on as f64)); if !any_flat || !t.edge { nn = add3(nn, t.normal); } }
        } else {
            let mut m = ZERO3;
            for t in &e.tires { m = add3(m, scl3(t.wheel_center, 0.25)); }
            let sf = surface_at(&self.c.map, m[0], m[1], e.tires[0].segment, None);
            c = [m[0], m[1], sf.base_z]; nn = sf.base_normal;
        }
        let up = norm3(nn);
        let bl = mul(&mat_of(&st.o), [1.0, 0.0, 0.0], 1.0);
        let left = norm3(sub3(bl, scl3(up, dot3(bl, up))));
        let h = dot3(sub3(st.p, c), up);
        RoadFrame { O: sub3(st.p, scl3(up, h)), left, up, fwd: crs3(left, up), h }
    }
    pub fn memory(&self) -> Memory { self.b.mem }
    pub fn recall(&mut self, m: &Memory) { self.b.mem = *m; self.c.crush_on = self.c.give_at.is_some() || m.crush.iter().any(|&d| d != 0.0); }
    /// Holds wheels up on a platform (mm over the road).
    pub fn hold(&mut self, mm: [f64; 4]) { self.c.held = mm.map(|x| x / 1000.0); }
    pub fn set_frame_give(&mut self, at: Option<[f64; 4]>) { self.c.give_at = at; self.c.crush_on = at.is_some() || self.b.mem.crush.iter().any(|&d| d != 0.0); }
    /// How far each corner's mounts have given way: mm, J.
    pub fn frame_gave(&self) -> [(f64, f64); 4] { std::array::from_fn(|k| (self.b.mem.crush[k], self.b.mem.crush_j[k])) }
    pub fn set_tire_heat(&mut self, grip: Option<[f64; 4]>, stiff: Option<[f64; 4]>) { self.c.heat_grip = grip.unwrap_or([1.0; 4]); self.c.heat_stiff = stiff.unwrap_or([1.0; 4]); }
    pub fn set_broken(&mut self, b: Option<BrokenPart>) {
        let c = &mut self.c;
        for k in 0..4 {
            let front = is_front(k); let own = if front { &c.input.shared.front } else { &c.input.shared.rear };
            let spring = c.input.corners[k].spring;
            let on = b.filter(|b| b.corner.k() == k).map(|b| b.part); let pair = b.filter(|b| b.corner.k() == PARTNER[k]).map(|b| b.part);
            c.spring_now[k] = match on { Some(BrokenKind::Pushrod) => None, Some(BrokenKind::Spring) => Some(SpringSpec { rate: 0.0, ..spring }), _ => Some(spring) };
            c.no_damper[k] = matches!(on, Some(BrokenKind::Damper | BrokenKind::Pushrod));
            c.no_second[k] = on == Some(BrokenKind::Second);
            c.axle_now[k] = if on == Some(BrokenKind::AntiRollBar) || pair == Some(BrokenKind::AntiRollBar) { AxleShared { anti_roll_bar: AntiRollBar::None, ..own.clone() } } else { own.clone() };
            c.lost_brake[k] = on == Some(BrokenKind::Brake);
            c.lost_drive[k] = on == Some(BrokenKind::DriveShaft) || (pair == Some(BrokenKind::DriveShaft) && c.input.corners[k].drive != DriveMount::Hub && if front { c.open.front } else { c.open.rear });
        }
    }
    /// A trailer's mass, brake share, hitch to axle (m) and size.
    pub fn trailer_info(&self) -> Option<(f64, f64, f64, TrailerSize)> { self.c.tr.as_ref().map(|t| (t.m, t.beta, t.lt, TrailerSize { length: t.lt, hitch_height: t.hh, track: -2.0 * t.wheels[1][0], cg_up: t.cg[1] })) }
    pub fn trailer_at(&self, st: &WorldState) -> Option<(V3, Quat)> { let (tr, t) = (self.c.tr.as_ref()?, st.trailer.as_ref()?); Some((add3(st.p, mul(&mat_of(&st.o), tr.hitch, 1.0)), t.o)) }
    /// The state as the solver's result: what the checks and the views read.
    pub fn result(&self, st: &WorldState, e: &WorldEval, notes: Vec<String>, unmet: Unmet) -> VehicleResult {
        let c = &self.c; let r = mat_of(&st.o); let gy = c.input.ground_y;
        let f = self.road_frame(st, e);
        let vec = |a: V3| vec3(dot3(a, f.left), dot3(a, f.up), dot3(a, f.fwd));
        let pt = |a: V3| { let d = vec(sub3(a, f.O)); vec3(d.x * 1000.0, d.y * 1000.0 + gy, d.z * 1000.0) };
        let (c0, c2) = (vec(mul(&r, [1.0, 0.0, 0.0], 1.0)), vec(mul(&r, [0.0, 0.0, 1.0], 1.0)));
        let roll = atan2(c0.y, c0.x);
        let pitch = atan2(sin(roll) * c2.x - cos(roll) * c2.y, c2.z);
        let pose = ChassisPose { heave: f.h * 1000.0 + gy, roll, pitch, twist: c.ftw.as_ref().map(|_| st.tw[0]) };
        let corners: [CornerResult; 4] = std::array::from_fn(|k| {
            let cc = &c.input.corners[k]; let t = &e.tires[k]; let kp = PARTNER[k];
            let (q, qp) = (st.q[k] * 1000.0, st.q[kp] * 1000.0);
            let (axis, contact, l) = (vec(t.axis), pt(t.contact), e.spring_length[k]);
            CornerResult {
                id: CornerId::of(k), travel: q, status: if cc.rigid { CornerStatus::Ok } else if q <= cc.table.lo() + 1e-6 { CornerStatus::DroopLimit } else if q >= cc.table.hi() - 1e-6 { CornerStatus::BumpLimit } else { CornerStatus::Ok },
                tire_load: t.load, lateral_force: t.fy, longitudinal_force: t.drive_ask + t.brake_ask, brake_force: t.brake_ask, drive_force: t.drive_ask,
                spring_force: e.spring_force[k], shared_force: if cc.rigid { 0.0 } else { shared_force(cc, Some(&c.input.corners[kp]), &c.axle_now[k], q, qp) },
                contact, wheel_center: pt(t.wheel_center), inclination: -asin(max(-1.0, min(1.0, axis.y))), axis_world: axis, spring_length: l,
                on_bump_stop: c.spring_now[k].is_some() && cc.spring.bump_stop_length.is_some_and(|b| l.is_finite() && l < b), ground_y: contact.y,
                second_force: cc.second.as_ref().filter(|_| !cc.rigid).map(|u| if c.no_second[k] { 0.0 } else { u.force(u.at(q, qp).l) }),
            }
        });
        let lat_total = corners.iter().fold(0.0, |a, x| a + x.lateral_force);
        let caps = capacities(&c.input, &corners, sign(lat_total));
        let front = if lat_total.abs() > 1e-6 { (corners[FL].lateral_force + corners[FR].lateral_force) / lat_total } else { 0.5 };
        let cs = Cor::from_fn(|k| corners[k]);
        let mut grip = grip_summary(&c.input, &cs, &caps, front, lat_total);
        let used = std::array::from_fn(|k| {
            let t = &e.tires[k];
            if !(t.load > 25.0) || t.slip == 0.0 || t.slip != t.slip { return 0.0; }
            let pk = peak_slip_angle(&c.grip[k], &MFInputs { fz: t.load, gamma: sign(t.slip) * t.gamma, pressure: c.pressure[k] });
            if pk > 1e-6 { t.slip.abs() / pk } else { 0.0 }
        });
        handling_grip(&mut grip, std::array::from_fn(|k| corners[k].longitudinal_force), std::array::from_fn(|k| corners[k].lateral_force), &caps, used);
        VehicleResult {
            pose, corners: cs, converged: true, iterations: 0, residual: [0.0; 3], sprung_mass: c.sprung.mass, sprung_cg: c.sprung.cg, notes, grip: Some(grip), unmet,
            aero: e.aero.as_ref().map(|a| AeroResult { drag: a.f.drag, lift_f: a.f.lift_f, lift_r: a.f.lift_r, outside: a.outside.clone() }),
            brake_pedal: None, hitch: e.trailer.as_ref().map(|t| HitchLoad { point: pt(t.hitch), force: vec(t.force) }), torque_reaction: None,
        }
    }
}
