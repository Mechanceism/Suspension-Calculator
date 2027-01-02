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
        // G4 (round 42): up to where the tire's edge can touch at the table's largest lean (it had stopped 2 mm above the
        // radius: a 275 mm tire at 5.7° then went from 2.2 kN to nothing there), and 2 mm more.
        let h_hi = max(r, highest_touch(profile, -T0)) + 2.0;
        let h_lo = r - 90.0;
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
/// The highest wheel-center height at which the tire, leant by `tilt` (its sine), still touches a plane: its slices'
/// radii leant over, the furthest reaching one.
pub fn highest_touch(p: &TireProfile, tilt: f64) -> f64 {
    let (sin_g, half) = (min(0.999999, tilt.abs()), p.width / 2.0);
    let cos_g = sqrt(1.0 - sin_g * sin_g);
    (0..=200).map(|i| { let s = half * i as f64 / 200.0; slice_radius(p, s) * cos_g + s * sin_g }).fold(0.0, max)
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

#[cfg(test)]
mod round42_tests {
    use super::*;
    fn gas() -> TireForceModel { TireForceModel::Gas { max_pressure: None, rated_load: None, conditions: TireConditions { set_pressure: 220.0, set_altitude: 0.0, set_temperature: 20.0, operating_altitude: 0.0, operating_temperature: 20.0 }, volume_change: true, volume_factor: 1.0, carcass_rate: None } }
    /// G4: a wide leaning tire carries from where it first touches, not from 2 mm above its radius (no jump to nothing).
    #[test]
    fn a_wide_leaning_tire_carries_from_its_first_touch() {
        let model = gas();
        for w in [205.0, 275.0, 335.0, 400.0] { for tilt in [0.05, 0.1, 0.2] {
            let p = TireProfile { radius: 330.0, width: w, shoulder_radius: 20.0, rim_radius: 216.0, dual_spacing: None };
            let t = TireTable::new(&p, &model);
            let top = highest_touch(&p, tilt);
            assert!(t.h_hi > top, "{w} {tilt}: the table reaches the first touch");
            // Just below the first touch the table carries (about) what the tire does, and the force rises smoothly from 0.
            for h in [top - 0.2, (332.0 + top) / 2.0, 332.5] {
                if h >= top { continue; }
                let real = tire_force(&model, &p, &local_patch(&p, h, tilt, true)).force;
                let read = t.at(h, tilt);
                assert!((read - real).abs() < 0.05 * real.max(200.0), "{w} {tilt} at {h:.1}: {read:.0} N read, {real:.0} N real");
            }
            assert!(t.at(top + 0.6, tilt) < 1.0, "nothing above the first touch");
        } }
    }
}
