//! A solid axle's movement against both its wheels' travel, in a table with smooth surfaces between its points.
use super::corner_table::*;
use crate::jsm::*;
use crate::m3::{mirror, mul_vec, transpose};
use crate::solver::Pose;
use crate::suspension::solid_axle::{AxleInputs, AxleState, TwoTravelAxle};
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, Default, PartialEq)]
pub struct AxleSampleAt {
    pub own: CornerSampleAt,
    /// Per mm of the other wheel's travel.
    pub dwc_x: Vec3, pub dcpm_x: Vec3, pub dl_x: f64, pub dex_x: Vec3,
}
pub const W: usize = 19;
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxleTable { pub lo: f64, pub hi: f64, pub step: f64, pub n: usize, pub data: Vec<f64>, pub has_extra: bool }
impl AxleTable {
    /// The axle solved at `n` × `n` travels of its two wheels; an error when it can't reach one.
    pub fn new(axle: &dyn TwoTravelAxle, range: [f64; 2], n: usize, rack: f64, extra: Option<Vec3>) -> Result<AxleTable, String> {
        let step = (range[1] - range[0]) / (n as f64 - 1.0);
        let qs: Vec<f64> = (0..n).map(|i| range[0] + step * i as f64).collect();
        let design = axle.solve(AxleInputs { rack, ..Default::default() }, None);
        let mut row_start = design.poses.clone();
        let mut states: Vec<Vec<AxleState>> = Vec::with_capacity(n);
        for i in 0..n {
            let mut row: Vec<AxleState> = Vec::with_capacity(n);
            for j in 0..n {
                let s = axle.solve(AxleInputs { left: qs[i], right: qs[j], rack }, Some(row.last().map_or(&row_start, |s| &s.poses)));
                if !s.solve.usable() { return Err(format!("The axle can't reach travel {:.0} / {:.0} mm", qs[i], qs[j])); }
                row.push(s);
            }
            row_start = row[0].poses.clone();
            states.push(row);
        }
        let local = |ps: &Pose, p: Vec3| mul_vec(&transpose(&ps.rotation), sub(p, ps.position));
        // The body the extra point is on: the axle, or the wheel's own arm.
        fn mount(s: &AxleState, left: bool) -> &Pose { s.poses.get("axle").unwrap_or_else(|| s.wheel_pose(left)) }
        let ex_local = extra.map(|e| [local(mount(&design, true), e), local(mount(&design, false), mirror(e))]);
        let mut data = vec![0.0; n * n * 2 * W];
        for i in 0..n { for j in 0..n { let s = &states[i][j]; for side in 0..2 {
            let left = side == 0;
            let w = s.wheel(left);
            let l = s.spring_length.map_or(f64::NAN, |l| l.at(left));
            let loc = local(s.wheel_pose(left), w.contact);
            let d = |a: &AxleState, b: &AxleState, dq: f64| { let (pa, pb) = (a.wheel_pose(left).point(loc), b.wheel_pose(left).point(loc)); vec3((pb.x - pa.x) / dq, (pb.y - pa.y) / dq, (pb.z - pa.z) / dq) };
            let (ia, ib, ja, jb) = (i.saturating_sub(1), (i + 1).min(n - 1), j.saturating_sub(1), (j + 1).min(n - 1));
            let m = |v: Vec3| if left { v } else { mirror(v) };
            let (dl, dr) = (m(d(&states[ia][j], &states[ib][j], qs[ib] - qs[ia])), m(d(&states[i][ja], &states[i][jb], qs[jb] - qs[ja])));
            let ex = m(ex_local.map_or(w.center, |e| mount(s, left).point(e[side])));
            let (wc, cp, ax) = (m(w.center), m(w.contact), m(w.spin_axis));
            let o = ((i * n + j) * 2 + side) * W;
            data[o..o + W].copy_from_slice(&[wc.x, wc.y, wc.z, cp.x, cp.y, cp.z, ax.x, ax.y, ax.z, l, dl.x, dl.y, dl.z, dr.x, dr.y, dr.z, ex.x, ex.y, ex.z]);
        } } }
        Ok(AxleTable { lo: range[0], hi: range[1], step, n, data, has_extra: extra.is_some() })
    }
    pub fn at(&self, left: bool, q_self: f64, q_other: f64) -> AxleSampleAt {
        let (ql, qr) = if left { (q_self, q_other) } else { (q_other, q_self) };
        let s = if left { 0 } else { 1 };
        let n = self.n;
        let loc = |q: f64| { let f = (min(self.hi, max(self.lo, q)) - self.lo) / self.step; let i = min(n as f64 - 2.0, max(0.0, f.floor())); (i as isize, f - i) };
        let (a, b) = (loc(ql), loc(qr));
        fn at(d: &[f64], n: usize, s: usize, ii: isize, jj: isize, k: usize) -> f64 {
            let l = n as isize - 1; let g = |i, j| at(d, n, s, i, j, k);
            if ii < 0 { return 2.0 * g(0, jj) - g(l.min(1), jj); }
            if ii > l { return 2.0 * g(l, jj) - g((l - 1).max(0), jj); }
            if jj < 0 { return 2.0 * g(ii, 0) - g(ii, l.min(1)); }
            if jj > l { return 2.0 * g(ii, l) - g(ii, (l - 1).max(0)); }
            d[((ii as usize * n + jj as usize) * 2 + s) * W + k]
        }
        let w = |t: f64| [(-t + 2.0 * t * t - t * t * t) / 2.0, (2.0 - 5.0 * t * t + 3.0 * t * t * t) / 2.0, (t + 4.0 * t * t - 3.0 * t * t * t) / 2.0, (-t * t + t * t * t) / 2.0];
        let wd = |t: f64| [(-1.0 + 4.0 * t - 3.0 * t * t) / 2.0, (-10.0 * t + 9.0 * t * t) / 2.0, (1.0 + 8.0 * t - 9.0 * t * t) / 2.0, (-2.0 * t + 3.0 * t * t) / 2.0];
        let (wa, wda, wb, wdb) = (w(a.1), wd(a.1), w(b.1), wd(b.1));
        let (mut val, mut da, mut db) = ([0.0; W], [0.0; W], [0.0; W]);
        for u in 0..4 { let ii = a.0 - 1 + u as isize; for v in 0..4 { let jj = b.0 - 1 + v as isize;
            let inside = ii >= 0 && jj >= 0 && (ii as usize) < n && (jj as usize) < n;
            let row = if inside { ((ii as usize * n + jj as usize) * 2 + s) * W } else { 0 };
            for k in 0..W {
                let p = if inside { self.data[row + k] } else { at(&self.data, n, s, ii, jj, k) };
                val[k] += wa[u] * wb[v] * p;
                da[k] += wda[u] * wb[v] * p;
                db[k] += wa[u] * wdb[v] * p;
            }
        } }
        for k in 0..W { da[k] /= self.step; db[k] /= self.step; }
        let (own, other) = if left { (&da, &db) } else { (&db, &da) };
        let g = |a: &[f64; W], o: usize| vec3(a[o], a[o + 1], a[o + 2]);
        let (cl, cr) = (g(&val, 10), g(&val, 13));
        AxleSampleAt {
            own: CornerSampleAt { wc: g(&val, 0), cp: g(&val, 3), axis: normalize(g(&val, 6)), l: val[9], ex: g(&val, 16), dwc: g(own, 0), dcp: g(own, 3), dcpm: if left { cl } else { cr }, dl: own[9], dex: g(own, 16) },
            dwc_x: g(other, 0), dcpm_x: if left { cr } else { cl }, dl_x: other[9], dex_x: g(other, 16),
        }
    }
}
/// A corner's table: its own, or its side of the axle's.
#[derive(Clone, Debug)]
pub enum Table { Corner(Arc<CornerTable>), Axle(Arc<AxleTable>, bool) }
impl Table {
    pub fn lo(&self) -> f64 { match self { Table::Corner(t) => t.lo, Table::Axle(t, _) => t.lo } }
    pub fn hi(&self) -> f64 { match self { Table::Corner(t) => t.hi, Table::Axle(t, _) => t.hi } }
    /// Both wheels of an axle at the same travel.
    pub fn at(&self, q: f64) -> CornerSampleAt { match self { Table::Corner(t) => t.at(q), Table::Axle(t, left) => t.at(*left, q, q).own } }
}
