//! How far the bushings let the wheel turn under a force at the tire.
use crate::jsm::*;
use crate::m3::*;
use crate::solver::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

/// A bushed pivot: a line (two points), a link end (along the link), or a ball.
#[derive(Clone, Debug)]
pub struct Bushing { pub name: Str, pub body: Str, pub p1: Vec3, pub p2: Option<Vec3>, pub along: Option<Vec3> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BushingStiffness { pub radial: f64, pub axial: f64 }
impl Default for BushingStiffness { fn default() -> Self { BushingStiffness { radial: 5000.0, axial: 1500.0 } } }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct ComplianceResult { pub toe: f64, pub camber: f64 }
pub fn toe_of(a: Vec3) -> f64 { let h = normalize(cross(a, Y_AXIS)); atan2(-h.x, h.z) }
pub fn camber_of(a: Vec3) -> f64 { asin(max(-1.0, min(1.0, -a.y))) }

/// The toe and camber change under 1 kN sideways and 1 kN of braking.
#[derive(Clone, Copy, Debug, PartialEq, serde::Serialize, serde::Deserialize)]
pub struct Compliance { pub lateral: ComplianceResult, pub braking: ComplianceResult }
pub fn compliance_of(sys: &System, bushings: &[Bushing], poses: &Poses, stiff: &BushingStiffness, contact: Vec3, spin: Vec3, forces: &[Vec3], target: &str) -> Option<Vec<ComplianceResult>> {
    let mut ps = sys.poses_from(Some(poses));
    let moving = sys.free();
    let at = |id: &str| moving.iter().position(|&b| sys.bodies[b].id == id);
    let Some(tg) = at(target).filter(|_| !bushings.is_empty()) else { return Some(vec![ComplianceResult::default(); forces.len()]) };
    let n = 6 * moving.len();
    let m = sys.equations();
    let mut j = vec![0.0; m * n];
    let p0 = ps.clone();
    sys.slopes(&mut ps, &moving, |k| if k < 3 { 1e-5 } else { 1e-7 }, |b, k, h| {
        let p = &p0[b];
        let mut d = [0.0; 6]; d[k] = h;
        Pose { position: add(p.position, vec3(d[0], d[1], d[2])), rotation: if k >= 3 { mul(&from_rotation_vector(vec3(d[3], d[4], d[5])), &p.rotation) } else { p.rotation } }
    }, &mut j, m);
    let g = |b: usize, p: Vec3| { let r = sub(p, p0[moving[b]].position); [[1.0, 0.0, 0.0, 0.0, r.z, -r.y], [0.0, 1.0, 0.0, -r.z, 0.0, r.x], [0.0, 0.0, 1.0, r.y, -r.x, 0.0]] };
    let mut kk = vec![0.0; n * n];
    for bu in bushings {
        let u = if let Some(p2) = bu.p2 { normalize(sub(p2, bu.p1)) } else if let Some(a) = bu.along { normalize(a) } else { X_AXIS };
        let (kr, ka) = if bu.p2.is_some() { (stiff.radial, stiff.axial) } else if bu.along.is_some() { (0.0, stiff.radial / 2.0) } else { (stiff.radial, stiff.radial) };
        let uv = [u.x, u.y, u.z];
        let s: [[f64; 3]; 3] = std::array::from_fn(|i| std::array::from_fn(|j| (if i == j { kr } else { 0.0 }) + (ka - kr) * uv[i] * uv[j]));
        let Some(b) = at(&bu.body) else { continue };
        for pt in std::iter::once(bu.p1).chain(bu.p2) {
            let gg = g(b, pt); let o = b * 6;
            for a in 0..6 { for c in 0..6 {
                let mut v = 0.0;
                for i in 0..3 { for j in 0..3 { v += gg[i][a] * s[i][j] * gg[j][c]; } }
                kk[(o + a) * n + o + c] += v;
            } }
        }
    }
    let scale_k = max3(stiff.radial, stiff.axial, 1.0);
    let nm = n + m;
    let mut out = Vec::new();
    for f3 in forces {
        let gg = g(tg, contact); let o = tg * 6;
        let mut x = vec![0.0; nm];
        for a in 0..6 { x[o + a] = gg[0][a] * f3.x + gg[1][a] * f3.y + gg[2][a] * f3.z; }
        let mut a = vec![0.0; nm * nm];
        for i in 0..n { for q in 0..n { a[i * nm + q] = kk[i * n + q] + if i == q { 1e-9 * scale_k } else { 0.0 }; } }
        for i in 0..m { for q in 0..n { a[(n + i) * nm + q] = j[i * n + q]; a[q * nm + n + i] = j[i * n + q]; } }
        for i in 0..m { a[(n + i) * nm + n + i] = -1e-12; }
        if !solve_flat(&mut a, &mut x, nm) { return None; }
        let w = vec3(x[o + 3], x[o + 4], x[o + 5]);
        if !(hypot3(w.x, w.y, w.z) < 0.05) || x[..n].iter().any(|v| !(v.abs() < 100.0)) { return None; }
        let a1 = normalize(add(spin, cross(w, spin)));
        out.push(ComplianceResult { toe: ((toe_of(a1) - toe_of(spin)) * 180.0) / PI, camber: ((camber_of(a1) - camber_of(spin)) * 180.0) / PI });
    }
    Some(out)
}
