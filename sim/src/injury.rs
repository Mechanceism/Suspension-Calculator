//! The driver's body on the seat as three spring-dampers (Brinkley's model), held against its injury limits.
use crate::jsm::*;
use serde::{Deserialize, Serialize};

/// Along x, y, z: pushed to the negative and the positive side: natural frequency, damping.
const MODEL: [[(f64, f64); 2]; 3] = [[(56.0, 0.04), (62.8, 0.2)], [(58.0, 0.07), (58.0, 0.07)], [(47.1, 0.24), (52.9, 0.224)]];
/// The limits for a low (0.5 %) and a medium (5 %) risk.
pub const LOW: [[f64; 2]; 3] = [[28.0, 35.0], [15.0, 15.0], [13.4, 15.2]];
pub const MEDIUM: [[f64; 2]; 3] = [[35.0, 40.0], [20.0, 20.0], [16.5, 18.0]];
const G: f64 = 9.81;
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SpineState { pub d: [f64; 3], pub dd: [f64; 3], pub started: bool }
fn side(k: usize, x: f64) -> (f64, f64) { MODEL[k][if x >= 0.0 { 1 } else { 0 }] }
impl SpineState {
    pub fn step(&mut self, a_: [f64; 3], h: f64) {
        for k in 0..3 {
            if !self.started { let (wn, _) = side(k, a_[k]); self.d[k] = a_[k] / (wn * wn); self.dd[k] = 0.0; continue; }
            let (wn, zeta) = side(k, self.d[k]);
            let (u0, v0) = (self.d[k] - a_[k] / (wn * wn), self.dd[k]);
            let a = zeta * wn; let wd = wn * sqrt(1.0 - zeta * zeta);
            let (ex, c, sn) = (exp(-a * h), cos(wd * h), sin(wd * h));
            let b = (v0 + a * u0) / wd;
            self.d[k] = a_[k] / (wn * wn) + ex * (u0 * c + b * sn);
            self.dd[k] = ex * (v0 * c - (a * b + u0 * wd) * sn);
        }
        self.started = true;
    }
    pub fn response(&self) -> [f64; 3] { std::array::from_fn(|k| { let (wn, _) = side(k, self.d[k]); (wn * wn * self.d[k]) / G }) }
}
#[derive(Clone, Copy, Debug)]
pub struct InjuryPeak { pub beta: f64, pub axis: usize, pub dr: f64, pub limit: f64, pub t: f64 }
pub fn risk_criterion(dr: [f64; 3], limits: &[[f64; 2]; 3], t: f64) -> InjuryPeak {
    let (mut sum, mut top, mut axis, mut lim) = (0.0, -1.0, 2, 1.0);
    for k in 0..3 {
        let l = if dr[k] >= 0.0 { limits[k][1] } else { -limits[k][0] };
        let r = dr[k] / l;
        sum += r * r;
        if r * r > top { top = r * r; axis = k; lim = l; }
    }
    InjuryPeak { beta: sqrt(sum), axis, dr: dr[axis], limit: lim, t }
}
pub fn injury_direction(axis: usize, dr: f64) -> &'static str {
    match (axis, dr >= 0.0) {
        (2, true) => "down into the seat (the spine compressed)", (2, false) => "up out of the seat (against the belts)",
        (0, true) => "back into the seat", (0, false) => "forward into the belts",
        (_, true) => "sideways, to the right", _ => "sideways, to the left",
    }
}
