//! The racing line: the smoothest way through the track the car's width leaves.
use crate::checks::*;
use crate::jsm::*;
use crate::segments::SegmentSpec;
use crate::surface::*;
use serde::{Deserialize, Serialize};
use std::sync::{Arc, Mutex};

#[derive(Clone, Debug, Default)]
pub struct LineOptions {
    pub car_width: f64, pub lane_car: Option<f64>, pub margin: Option<f64>, pub margin_share: Option<f64>, pub shares: Vec<Option<f64>>,
    pub apex: f64, pub rate_length: Option<f64>, pub dist_weight: f64, pub step: Option<f64>,
}
#[derive(Clone, Debug, Default, Serialize, Deserialize)]
pub struct PlannedLine {
    pub total: Vec<f64>, pub segment: Vec<usize>, pub s: Vec<f64>, pub n: Vec<f64>, pub half: Vec<f64>, pub x: Vec<f64>, pub y: Vec<f64>, pub heading: Vec<f64>, pub k: Vec<f64>, pub k0: Vec<f64>,
    pub stretch: Vec<f64>, pub rounds: usize,
}
pub const LINE_MARGIN: f64 = 0.45;
pub const LINE_MARGIN_SHARE: f64 = 0.35;
pub const LINE_RATE_LENGTH: f64 = 4.0;
const CENTER_WEIGHT: f64 = 1e-6;
const BAND: usize = 3;
type Row = [f64; BAND + 1];

static CACHE: Mutex<Vec<(Vec<u64>, Arc<PlannedLine>)>> = Mutex::new(vec![]);
/// The line; the last 64 are remembered.
pub fn planned_line(segs: &[SegmentSpec], o: &LineOptions) -> Arc<PlannedLine> {
    let mut key: Vec<u64> = vec![];
    let opt = |x: Option<f64>| x.map_or(u64::MAX, f64::to_bits);
    for s in segs {
        key.extend([s.distance.to_bits(), s.path as u64, s.radius.to_bits(), s.grade.to_bits(), opt(s.grade_end), opt(s.grade_in.map(|g| g.length)), opt(s.grade_in.map(|g| g.from)),
            opt(s.grade_out.map(|g| g.length)), opt(s.grade_out.map(|g| g.to)), opt(s.track_width), opt(s.checks.as_ref().and_then(|c| c.threshold(CheckId::PathError)))]);
    }
    key.extend([o.car_width.to_bits(), opt(o.lane_car), opt(o.margin), opt(o.margin_share), o.apex.to_bits(), opt(o.rate_length), o.dist_weight.to_bits(), opt(o.step), o.shares.len() as u64]);
    key.extend(o.shares.iter().map(|&x| opt(x)));
    {
        let mut c = CACHE.lock().unwrap();
        if let Some(i) = c.iter().position(|e| e.0 == key) { let e = c.remove(i); let l = e.1.clone(); c.push(e); return l; }
    }
    let out = Arc::new(solve_line(segs, o));
    let mut c = CACHE.lock().unwrap();
    c.push((key, out.clone()));
    if c.len() > 64 { c.remove(0); }
    out
}

fn solve_line(segs: &[SegmentSpec], o: &LineOptions) -> PlannedLine {
    let map = surface_map(segs);
    let l_ = map.length;
    let ds = max3(o.step.unwrap_or(1.0), l_ / 1999.0, 0.05);
    let nn = max(2.0, round(l_ / ds) + 1.0) as usize;
    let h = l_ / (nn as f64 - 1.0);
    let z = || vec![0.0f64; nn];
    let (mut total, mut segment, mut s) = (z(), vec![0usize; nn], z());
    let (mut cx, mut cy, mut nx, mut ny, mut half, mut k0, mut wk) = (z(), z(), z(), z(), z(), z(), z());
    let margin = o.margin.unwrap_or(LINE_MARGIN); let share = o.margin_share.unwrap_or(LINE_MARGIN_SHARE);
    for i in 0..nn {
        let t = min(l_, i as f64 * h);
        let c = center_at(&map, t);
        total[i] = t; segment[i] = c.segment; s[i] = c.s;
        cx[i] = c.x; cy[i] = c.y; nx[i] = -sin(c.heading); ny[i] = cos(c.heading);
        let sg = &segs[c.segment];
        let lane = lane_share(sg.checks.as_ref().and_then(|c| c.threshold(CheckId::PathError)));
        let track = track_of(sg.track_width, lane, o.car_width, o.lane_car);
        let room = (track - o.car_width) / 2.0;
        let sh = o.shares.get(c.segment).copied().flatten().unwrap_or(share);
        half[i] = max(0.0, room - max(margin, sh * room));
        wk[i] = if !sg.path.straight() && o.apex != 0.0 { max(0.2, 1.0 + o.apex * (2.0 * min(1.0, c.s / max(sg.distance, 1e-6)) - 1.0)) } else { 1.0 };
        k0[i] = sg.curvature();
    }
    for i in 1..nn { if segment[i] != segment[i - 1] { let m = min(half[i], half[i - 1]); half[i] = m; half[i - 1] = m; } }
    let mut lo: Vec<f64> = half.iter().map(|v| -v).collect(); let mut hi = half.clone();
    lo[0] = 0.0; hi[0] = 0.0;
    let menger = |i: usize, a: f64, b: f64, c: f64| -> (f64, f64) {
        let (x0, y0) = (cx[i - 1] + a * nx[i - 1], cy[i - 1] + a * ny[i - 1]);
        let (x1, y1) = (cx[i] + b * nx[i], cy[i] + b * ny[i]);
        let (x2, y2) = (cx[i + 1] + c * nx[i + 1], cy[i + 1] + c * ny[i + 1]);
        let (ux, uy, vx, vy) = (x1 - x0, y1 - y0, x2 - x1, y2 - y1);
        let (lu, lv, lw) = (hypot2(ux, uy), hypot2(vx, vy), hypot2(x2 - x0, y2 - y0));
        (if lu > 0.0 && lv > 0.0 && lw > 0.0 { (2.0 * (ux * vy - uy * vx)) / (lu * lv * lw) } else { 0.0 }, (lu + lv) / 2.0)
    };
    let lr = o.rate_length.unwrap_or(LINE_RATE_LENGTH);
    let wd = o.dist_weight;
    let mut n = z();
    let mut rounds = 0;
    let mut kk = z();
    let mut cost = |v: &[f64]| {
        kk.fill(0.0);
        let mut j = 0.0;
        for i in 1..nn - 1 { let (k, len) = menger(i, v[i - 1], v[i], v[i + 1]); kk[i] = k; j += len * wk[i] * k * k; }
        if lr > 0.0 { let mut i = 1; while i + 2 < nn { j += lr * lr * h * sq((kk[i + 1] - kk[i]) / h); i += 1; } }
        if wd > 0.0 { for i in 0..nn { j += wd * (-k0[i] * v[i] * h + if i + 1 < nn { 0.5 * sq(v[i + 1] - v[i]) / h } else { 0.0 }); } }
        for i in 0..nn { j += CENTER_WEIGHT * h * sq(v[i]); }
        j
    };
    let mut j = cost(&n);
    fn add_sq(hb: &mut [Row], g: &mut [f64], i0: usize, a: &[f64], b: f64, w: f64) {
        for q in 0..a.len() {
            let iq = i0 + q;
            g[iq] += 2.0 * w * b * a[q];
            for r in q..a.len() { hb[iq][r - q] += 2.0 * w * a[q] * a[r]; }
        }
    }
    for _ in 0..10 {
        let mut hb = vec![[0.0; BAND + 1]; nn];
        let mut g = z();
        let (mut kb, mut len) = (z(), z());
        let mut dk = vec![[0.0f64; 3]; nn];
        let d = 1e-4;
        for i in 1..nn - 1 {
            let (a0, b0, c0) = (n[i - 1], n[i], n[i + 1]);
            let m = menger(i, a0, b0, c0);
            kb[i] = m.0; len[i] = m.1;
            dk[i] = [
                (menger(i, a0 + d, b0, c0).0 - menger(i, a0 - d, b0, c0).0) / (2.0 * d),
                (menger(i, a0, b0 + d, c0).0 - menger(i, a0, b0 - d, c0).0) / (2.0 * d),
                (menger(i, a0, b0, c0 + d).0 - menger(i, a0, b0, c0 - d).0) / (2.0 * d),
            ];
        }
        let const_of = |i: usize| kb[i] - dk[i][0] * n[i - 1] - dk[i][1] * n[i] - dk[i][2] * n[i + 1];
        for i in 1..nn - 1 { add_sq(&mut hb, &mut g, i - 1, &dk[i], const_of(i), len[i] * wk[i]); }
        if lr > 0.0 { let mut i = 1; while i + 2 < nn {
            let (a, b) = (dk[i], dk[i + 1]);
            add_sq(&mut hb, &mut g, i - 1, &[-a[0] / h, (b[0] - a[1]) / h, (b[1] - a[2]) / h, b[2] / h], (const_of(i + 1) - const_of(i)) / h, lr * lr * h);
            i += 1;
        } }
        if wd > 0.0 { for i in 0..nn {
            g[i] -= wd * k0[i] * h;
            if i + 1 < nn { add_sq(&mut hb, &mut g, i, &[-1.0 / h, 1.0 / h], 0.0, (wd / 2.0) * h); }
        } }
        for r in hb.iter_mut() { r[0] += 2.0 * CENTER_WEIGHT * h; }
        let (x, rr) = solve_box_qp(&hb, &g, &lo, &hi);
        rounds += rr;
        let mut full = 0.0;
        for i in 0..nn { full = max(full, (x[i] - n[i]).abs()); }
        let (mut a, mut took) = (1.0, false);
        while a > 1.0 / 64.0 {
            let cand: Vec<f64> = n.iter().zip(&x).map(|(&v, &x)| v + a * (x - v)).collect();
            let jc = cost(&cand);
            if jc < j - 1e-12 * max(1.0, j.abs()) { n = cand; j = jc; took = true; break; }
            a /= 2.0;
        }
        if !took || a * full < 2e-3 { break; }
    }
    let (mut x, mut y, mut heading, mut k) = (z(), z(), z(), z());
    for i in 0..nn { x[i] = cx[i] + n[i] * nx[i]; y[i] = cy[i] + n[i] * ny[i]; }
    for i in 0..nn {
        let (a, b) = (i.saturating_sub(1), (nn - 1).min(i + 1));
        let (dx, dy) = (x[b] - x[a], y[b] - y[a]);
        heading[i] = atan2(dy, dx);
        if i > 0 && i < nn - 1 {
            let (ux, uy, vx, vy) = (x[i] - x[i - 1], y[i] - y[i - 1], x[i + 1] - x[i], y[i + 1] - y[i]);
            let (lu, lv, lw) = (hypot2(ux, uy), hypot2(vx, vy), hypot2(dx, dy));
            k[i] = if lu > 0.0 && lv > 0.0 && lw > 0.0 { (2.0 * (ux * vy - uy * vx)) / (lu * lv * lw) } else { 0.0 };
        }
    }
    if nn > 2 { k[0] = k[1]; k[nn - 1] = k[nn - 2]; }
    let mut stretch = z();
    for i in 0..nn - 1 { stretch[i] = if h > 0.0 { hypot2(x[i + 1] - x[i], y[i + 1] - y[i]) / h } else { 1.0 }; }
    stretch[nn - 1] = if nn > 1 { stretch[nn - 2] } else { 1.0 };
    PlannedLine { total, segment, s, n, half, x, y, heading, k, k0, stretch, rounds }
}
#[derive(Clone, Copy, Debug, Default)]
pub struct LineAt { pub n: f64, pub k: f64, pub heading: f64, pub stretch: f64 }
pub fn line_at(line: &PlannedLine, total: f64) -> LineAt {
    let n = line.total.len(); let l = line.total[n - 1];
    let u = if n > 1 && l > 0.0 { (min(max(total, 0.0), l) / l) * (n as f64 - 1.0) } else { 0.0 };
    let fi = min(n as f64 - 2.0, max(0.0, u.floor())); let f = u - fi;
    let i = max(0.0, fi) as usize;
    let lerp = |a: &[f64]| if n > 1 { a[i] + (a[i + 1] - a[i]) * f } else { a[0] };
    LineAt { n: lerp(&line.n), k: lerp(&line.k), heading: line.heading[if f < 0.5 { i } else { (n - 1).min(i + 1) }], stretch: line.stretch[i] }
}

/// Minimizes ½xᵀHx + gᵀx between the limits (H banded): ADMM to get close, then an active set for the exact answer.
pub fn solve_box_qp(hb: &[Row], g: &[f64], lo: &[f64], hi: &[f64]) -> (Vec<f64>, usize) {
    let n = g.len(); let p = BAND;
    let hij = |i: usize, j: usize| { let d = i.abs_diff(j); if d <= p { hb[i.min(j)][d] } else { 0.0 } };
    let mut rho = 0.0;
    for r in hb { rho += r[0]; }
    rho = max(1e-12, rho / max(1.0, n as f64));
    let f: Vec<Row> = hb.iter().map(|r| { let mut c = *r; c[0] += rho; c }).collect();
    let fac = banded_factor(&f);
    let (mut z, mut u, mut rhs) = (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    for it in 0..400 {
        for i in 0..n { rhs[i] = rho * (z[i] - u[i]) - g[i]; }
        let xs = banded_solve(&fac, &rhs);
        let mut moved = 0.0;
        for i in 0..n {
            let zi = min(hi[i], max(lo[i], xs[i] + u[i]));
            moved = max(moved, (zi - z[i]).abs());
            u[i] = u[i] + xs[i] - zi;
            z[i] = zi;
        }
        if moved < 1e-7 && it > 10 { break; }
    }
    let mut x = z;
    let mut held = vec![0i8; n];
    for i in 0..n {
        if hi[i] - lo[i] < 1e-12 { held[i] = -1; x[i] = lo[i]; }
        else if x[i] <= lo[i] + 1e-9 { held[i] = -1; x[i] = lo[i]; }
        else if x[i] >= hi[i] - 1e-9 { held[i] = 1; x[i] = hi[i]; }
    }
    let mut rounds = 0;
    while rounds < 4 * n + 50 {
        let free: Vec<usize> = (0..n).filter(|&i| held[i] == 0).collect();
        let m = free.len();
        let (mut alpha, mut block, mut side) = (1.0, None, 0i8);
        if m > 0 {
            let mut rhs = vec![0.0; m];
            for q in 0..m {
                let i = free[q];
                let mut r = -g[i];
                for j in i.saturating_sub(p)..=(n - 1).min(i + p) { if held[j] != 0 { r -= hij(i, j) * x[j]; } }
                rhs[q] = r;
            }
            let mut a = vec![[0.0; BAND + 1]; m];
            for q in 0..m { for w in q..m.min(q + p + 1) { a[q][w - q] = hij(free[q], free[w]); } }
            let target = banded_solve(&banded_factor(&a), &rhs);
            for q in 0..m {
                let i = free[q]; let (t, xi) = (target[q], x[i]);
                if t < lo[i] - 1e-12 && t < xi { let a = (lo[i] - xi) / (t - xi); if a < alpha { alpha = a; block = Some(i); side = -1; } }
                else if t > hi[i] + 1e-12 && t > xi { let a = (hi[i] - xi) / (t - xi); if a < alpha { alpha = a; block = Some(i); side = 1; } }
            }
            for q in 0..m { let i = free[q]; x[i] = min(hi[i], max(lo[i], x[i] + max(0.0, alpha) * (target[q] - x[i]))); }
        }
        if let Some(b) = block { held[b] = side; x[b] = if side < 0 { lo[b] } else { hi[b] }; rounds += 1; continue; }
        let (mut worst, mut worst_g) = (None, 1e-10);
        for i in 0..n {
            if held[i] == 0 || hi[i] - lo[i] < 1e-12 { continue; }
            let mut gr = g[i];
            for j in i.saturating_sub(p)..=(n - 1).min(i + p) { gr += hij(i, j) * x[j]; }
            let into = if held[i] == -1 { -gr } else { gr };
            if into > worst_g { worst_g = into; worst = Some(i); }
        }
        let Some(w) = worst else { break };
        held[w] = 0;
        rounds += 1;
    }
    (x, rounds)
}
struct BandedLdl { l: Vec<Row>, d: Vec<f64> }
fn banded_factor(a: &[Row]) -> BandedLdl {
    let m = a.len(); let p = BAND;
    let mut l = vec![[0.0; BAND + 1]; m];
    let mut d = vec![0.0; m];
    for j in 0..m {
        let mut dj = a[j][0];
        for k in j.saturating_sub(p)..j { let v = l[k][j - k]; dj -= v * v * d[k]; }
        d[j] = if dj > 1e-300 { dj } else { 1e-300 };
        for i in j + 1..=(m - 1).min(j + p) {
            let mut v = a[j][i - j];
            for k in i.saturating_sub(p)..j { v -= l[k][i - k] * l[k][j - k] * d[k]; }
            l[j][i - j] = v / d[j];
        }
    }
    BandedLdl { l, d }
}
fn banded_solve(f: &BandedLdl, b: &[f64]) -> Vec<f64> {
    let m = b.len(); let p = BAND; let (l, d) = (&f.l, &f.d);
    let mut y = b.to_vec();
    for i in 0..m { for k in i.saturating_sub(p)..i { y[i] -= l[k][i - k] * y[k]; } }
    for i in 0..m { y[i] /= d[i]; }
    for i in (0..m).rev() { for k in i + 1..=(m - 1).min(i + p) { y[i] -= l[i][k - i] * y[k]; } }
    y
}
