//! The tire's vertical force on a grid of height and lean, read by the drive at every step.
use super::geometry::*;
use super::model::*;
use crate::jsm::*;
use crate::segments::G;

pub const DH: f64 = 0.5; pub const DT: f64 = 0.025; pub const T0: f64 = -0.2; pub const COLS: usize = 17;
#[derive(Clone, Debug)]
pub struct TireTable {
    pub data: Vec<f64>, pub h_lo: f64, pub h_hi: f64, pub rows: usize,
    /// A dually: half the distance between its two tires; the table is one of them, read at each one's height. 0: one tire.
    pub half: f64,
}
impl TireTable {
    pub fn new(profile: &TireProfile, model: &TireForceModel) -> TireTable {
        let half = profile.dual().map_or(0.0, |w| w / 2.0);
        let profile = &profile.single();
        let r = profile.radius;
        let (h_lo, h_hi) = (r - 90.0, r + 2.0);
        let rows = round((h_hi - h_lo) / DH) as usize + 1;
        let mut data = vec![0.0; rows * COLS];
        for i in 0..rows { for j in 0..COLS {
            let patch = local_patch(profile, h_lo + i as f64 * DH, T0 + j as f64 * DT, true);
            data[i * COLS + j] = if patch.in_contact { tire_force(model, profile, &patch).force } else { 0.0 };
        } }
        TireTable { data, h_lo, h_hi, rows, half }
    }
    #[inline]
    pub fn at(&self, h0: f64, tilt: f64) -> f64 {
        if self.half > 0.0 { return self.one(h0 - self.half * tilt, tilt) + self.one(h0 + self.half * tilt, tilt); }
        self.one(h0, tilt)
    }
    /// Above this height nothing touches, at this lean.
    pub fn top(&self, tilt: f64) -> f64 { self.h_hi + self.half * tilt.abs() }
    #[inline]
    fn one(&self, h0: f64, tilt: f64) -> f64 {
        if h0 >= self.h_hi { return 0.0; }
        let nt = COLS; let d = &self.data;
        let fi = max(0.0, (h0 - self.h_lo) / DH); let fj = min(nt as f64 - 1.0, max(0.0, (tilt - T0) / DT));
        let i = min(self.rows as f64 - 2.0, fi.floor()); let j = min(nt as f64 - 2.0, fj.floor());
        let a = min(1.0, fi - i); let b = fj - j;
        let (iu, ju) = (i as usize, j as usize);
        let o = iu * nt + ju;
        let f = (1.0 - a) * ((1.0 - b) * d[o] + b * d[o + 1]) + a * ((1.0 - b) * d[o + nt] + b * d[o + nt + 1]);
        if h0 >= self.h_lo { f } else { f + ((self.h_lo - h0) / DH) * (d[ju] - d[nt + ju]) }
    }
}
/// The damping of the rim against the ground once the tire is nearly flat (N·s/m).
pub fn rim_damping(profile: &TireProfile, table: &TireTable, h0: f64, tilt: f64, static_load: f64) -> f64 {
    let (r, rim) = (profile.radius, profile.rim_radius);
    if !(r > rim) || !(static_load > 0.0) { return 0.0; }
    let over = r - h0 - 0.85 * (r - rim);
    if over <= 0.0 { return 0.0; }
    let k = (table.at(h0 - 1.0, tilt) - table.at(h0, tilt)) * 1000.0;
    if k > 0.0 { min(1.0, over / 5.0) * 2.0 * sqrt((k * static_load) / G) } else { 0.0 }
}
