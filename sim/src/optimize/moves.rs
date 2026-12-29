//! A design's characteristics (what a move can hold while it changes one of them) and how its variables move them.
use super::corner::*;
use crate::suspension::characteristics::*;
use crate::suspension::wishbone::CornerGeometry;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Clone, Copy, Debug, PartialEq, Eq, PartialOrd, Ord, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum HeldKind { CamberGain, ToeGain, RollCenter, RcMigration, Kpi, Caster, ScrubRadius, Trail, AntiAngle, TrackChange }
use HeldKind::*;
pub const HELD_KINDS: [HeldKind; 10] = [CamberGain, ToeGain, RollCenter, RcMigration, Kpi, Caster, ScrubRadius, Trail, AntiAngle, TrackChange];
pub type Held = BTreeMap<HeldKind, f64>;
pub fn design_characteristics(g: &CornerGeometry, droop: f64, bump: f64, kinds: &[HeldKind]) -> Option<Held> {
    let s = sample_corner(g, &SampleAt { droop: -droop.abs(), bump: bump.abs(), samples: Some(5), ..Default::default() }, Some(&[]))?;
    let c0 = &s.chars[s.i0];
    let slope = |f: fn(&Characteristics) -> f64| slope_through(&s.travels, |i| f(&s.chars[i]), s.i0);
    Some(kinds.iter().filter_map(|&k| {
        let v = match k {
            CamberGain => 100.0 * deg(slope(|c| c.camber)), ToeGain => 100.0 * deg(slope(|c| c.toe)), RollCenter => c0.roll_center_height?,
            RcMigration => { if s.chars.iter().any(|c| c.roll_center_height.is_none()) { return None; } 100.0 * slope(|c| c.roll_center_height.unwrap()) }
            Kpi => deg(c0.kpi), Caster => deg(c0.caster), ScrubRadius => c0.scrub_radius, Trail => c0.mechanical_trail, AntiAngle => deg(c0.anti_angle_contact), TrackChange => 100.0 * slope(|c| c.half_track),
        };
        v.is_finite().then_some((k, v))
    }).collect())
}
/// Rows: characteristics; columns: the variables `cols`.
#[derive(Clone, Debug, Serialize)]
#[allow(non_snake_case)]
pub struct DesignJacobian { pub kinds: Vec<HeldKind>, pub cols: Vec<usize>, pub J: Vec<Vec<f64>>, pub c0: Held }
#[allow(clippy::too_many_arguments)]
pub fn design_jacobian(g: &CornerGeometry, vars: &[Variable], cols: &[usize], x: &[f64], droop: f64, bump: f64, kinds: &[HeldKind], h: f64) -> Option<DesignJacobian> {
    let sub: Vec<&Variable> = cols.iter().map(|&j| &vars[j]).collect();
    let xs: Vec<f64> = cols.iter().map(|&j| x[j]).collect();
    let at = |x: &[f64]| design_characteristics(&with_variables(g, &sub, x), droop, bump, kinds);
    let c0 = at(&xs)?;
    let kinds: Vec<HeldKind> = kinds.iter().copied().filter(|k| c0.contains_key(k)).collect();
    let mut jac = vec![vec![0.0; cols.len()]; kinds.len()];
    for j in 0..cols.len() {
        let mut xp = xs.clone(); xp[j] += h;
        let Some(cp) = at(&xp) else { continue };
        for (i, k) in kinds.iter().enumerate() { if let Some(v) = cp.get(k) { jac[i][j] = (v - c0[k]) / h; } }
    }
    Some(DesignJacobian { kinds, cols: cols.to_vec(), J: jac, c0 })
}
