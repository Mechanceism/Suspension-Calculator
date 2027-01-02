//! Distances and angles between points, held as set.
use super::corner::*;
use super::least_squares::*;
use crate::fault::attempt;
use crate::jsm::*;
use crate::suspension::wishbone::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DimMeasure { Distance, Dx, Dy, Dz, Front, Side, Top, Slope }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct DimensionSpec { pub a: String, pub b: String, pub measure: DimMeasure, pub value: f64, #[serde(default)] pub travel: Option<f64> }
pub fn measure_value(a: Vec3, b: Vec3, m: DimMeasure) -> f64 {
    let (x, y, z) = (b.x - a.x, b.y - a.y, b.z - a.z);
    let deg = PI / 180.0;
    match m {
        DimMeasure::Distance => hypot3(x, y, z), DimMeasure::Dx => x, DimMeasure::Dy => y, DimMeasure::Dz => z,
        DimMeasure::Front => atan2(y, x.abs()) / deg, DimMeasure::Side => atan2(y, z.abs()) / deg, DimMeasure::Top => atan2(z, x.abs()) / deg, DimMeasure::Slope => atan2(y, hypot2(x, z)) / deg,
    }
}
/// None when a point isn't there or the corner can't get to that travel.
pub fn dimension_value(g: &CornerGeometry, d: &DimensionSpec) -> Option<f64> {
    let (a, b) = match d.travel.filter(|t| *t != 0.0 && !t.is_nan()) {
        None => (point(g, &d.a)?, point(g, &d.b)?),
        Some(travel) => {
            let s = attempt(|| Corner::new(g.clone()).ok().map(|c| c.solve(&at(travel, 0.0), None))).ok()??;
            if !s.solve.converged() { return None; }
            (s.points.by_name(&d.a)?, s.points.by_name(&d.b)?)
        }
    };
    Some(measure_value(a, b, d.measure))
}
const TOLERANCE: f64 = 0.01;
#[derive(Clone, Debug, Serialize)]
pub struct Moved { pub point: String, pub axis: usize, pub value: f64 }
#[derive(Clone, Debug, Serialize)]
pub struct Resolved { pub geometry: CornerGeometry, pub moved: Vec<Moved>, pub violated: Vec<usize> }
/// The least move from `x0` (within the bounds) that brings every `c(x)` to 0: Gauss–Newton's least-norm steps,
/// Δ = −Jᵀ (J Jᵀ)⁻¹ c (central differences, a step halved while it doesn't lower |c|). Round 47, B10: the least squares
/// with the move as a small extra residual drifted where one way is steep and the others flat (two pivots at different
/// heights: an edit of 1 mm sent both 1000 mm sideways and still missed); this is the textbook way for "move as little
/// as possible" and reaches the same place where the least squares did.
fn least_move(c: &dyn Fn(&[f64]) -> Option<Vec<f64>>, x0: &[f64], lo: &[f64], hi: &[f64]) -> Vec<f64> {
    const H: f64 = 1e-3;
    let clamp = |x: Vec<f64>| x.iter().enumerate().map(|(i, v)| v.clamp(lo[i], hi[i])).collect::<Vec<f64>>();
    let size = |r: &[f64]| r.iter().map(|e| e * e).sum::<f64>().sqrt();
    let mut x = x0.to_vec();
    let Some(mut r) = c(&x) else { return x };
    for _ in 0..40 {
        if r.iter().all(|e| e.abs() <= TOLERANCE * 0.01) { break; }
        let (m, n) = (r.len(), x.len());
        let mut jac = vec![vec![0.0; n]; m];
        for j in 0..n {
            let (mut up, mut down) = (x.clone(), x.clone());
            up[j] += H; down[j] -= H;
            let (Some(a), Some(b)) = (c(&up), c(&down)) else { return x };
            for i in 0..m { jac[i][j] = (a[i] - b[i]) / (2.0 * H); }
        }
        let jjt: Vec<Vec<f64>> = (0..m).map(|i| (0..m).map(|k| (0..n).map(|j| jac[i][j] * jac[k][j]).sum::<f64>()).collect()).collect();
        let scale = (0..m).map(|i| jjt[i][i]).fold(0.0, f64::max).max(1e-300);
        let a: Vec<Vec<f64>> = jjt.iter().enumerate().map(|(i, row)| row.iter().enumerate().map(|(k, v)| v + if i == k { 1e-12 * scale } else { 0.0 }).collect()).collect();
        let Some(lambda) = crate::math::solve_linear(&a, &r) else { break };
        let step: Vec<f64> = (0..n).map(|j| -(0..m).map(|i| jac[i][j] * lambda[i]).sum::<f64>()).collect();
        let mut t = 1.0;
        let mut taken = false;
        for _ in 0..12 {
            let next = clamp(x.iter().zip(&step).map(|(v, d)| v + t * d).collect());
            if let Some(rn) = c(&next) { if size(&rn) < size(&r) { x = next; r = rn; taken = true; break; } }
            t *= 0.5;
        }
        if !taken { break; }
    }
    x
}
/// The design moved as little as possible to give every dimension its value. `fixed`: "point.axis" that stay.
pub fn resolve_dimensions(g: &CornerGeometry, dims: &[DimensionSpec], fixed: &[String]) -> Resolved {
    let check = |g: &CornerGeometry| dims.iter().enumerate().filter(|(_, d)| dimension_value(g, d).is_none_or(|v| (v - d.value).abs() > TOLERANCE)).map(|x| x.0).collect::<Vec<_>>();
    let before = check(g);
    if before.is_empty() { return Resolved { geometry: g.clone(), moved: vec![], violated: vec![] }; }
    let mut vars: Vec<Variable> = vec![];
    for d in dims { for p in [&d.a, &d.b] { for axis in 0..3 {
        if vars.iter().any(|v| v.point == *p && v.axis == axis) || fixed.iter().any(|f| f.strip_prefix(p.as_str()).and_then(|r| r.strip_prefix('.')) == Some(["0", "1", "2"][axis])) { continue; }
        let Some(v) = point(g, p) else { continue };
        let x = [v.x, v.y, v.z][axis];
        vars.push(Variable { point: p.clone(), axis, lo: x - 1000.0, hi: x + 1000.0, ..Default::default() });
    } } }
    if vars.is_empty() { return Resolved { geometry: g.clone(), moved: vec![], violated: before }; }
    let x0: Vec<f64> = vars.iter().map(|v| variable_value(g, v)).collect();
    let refs: Vec<&Variable> = vars.iter().collect();
    let residuals = |x: &[f64]| {
        let geom = with_variables(g, &refs, x);
        let mut r = vec![];
        for d in dims { r.push((dimension_value(&geom, d)? - d.value) / (TOLERANCE * 0.01)); }
        r.extend(x.iter().zip(&x0).map(|(v, x0)| (v - x0) * 1e-3));
        Some(r)
    };
    let (lo, hi): (Vec<f64>, Vec<f64>) = vars.iter().map(|v| (v.lo, v.hi)).unzip();
    let run = |central: bool, damp_floor: f64| {
        let l = least_squares(&mut one_by_one(residuals), &x0, &lo, &hi, &LsqOptions { max_iterations: 80, step: 1e-4, rel_tol: 1e-12, x_tol: 1e-9, central, damp_floor, parallel: 1, flat: None, broyden: 0 }, &mut |_| true);
        let geometry = with_variables(g, &refs, &l.x);
        let moved = vars.iter().enumerate().filter(|(i, _)| (l.x[*i] - x0[*i]).abs() > 1e-7).map(|(i, v)| Moved { point: v.point.clone(), axis: v.axis, value: l.x[i] }).collect();
        Resolved { violated: check(&geometry), geometry, moved }
    };
    // Round 47, B10: first the least move that gives every dimension its value (below); the least squares only if that misses.
    let (lo, hi) = (lo.as_slice(), hi.as_slice());
    let done = |x: &[f64]| { let geometry = with_variables(g, &refs, x); let moved = vars.iter().enumerate().filter(|(i, _)| (x[*i] - x0[*i]).abs() > 1e-7).map(|(i, v)| Moved { point: v.point.clone(), axis: v.axis, value: x[i] }).collect(); Resolved { violated: check(&geometry), geometry, moved } };
    let least = done(&least_move(&|x: &[f64]| { let geom = with_variables(g, &refs, x); dims.iter().map(|d| dimension_value(&geom, d).map(|v| v - d.value)).collect() }, &x0, lo, hi));
    if least.violated.is_empty() { return least; }
    let first = run(false, 0.0);
    if first.violated.is_empty() { return first; }
    let second = run(true, 1e-6);
    if second.violated.len() < first.violated.len() { second } else { first }
}
