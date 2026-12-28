//! Bodies joined by constraints, moved until every joint closes (Levenberg-Marquardt).
use crate::jsm::*;
use crate::m3::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::borrow::Cow;

/// A name: fixed ones cost nothing to copy.
pub type Str = Cow<'static, str>;
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Pose { pub position: Vec3, pub rotation: Mat3 }
impl Pose {
    #[inline(always)] pub fn point(&self, local: Vec3) -> Vec3 { add(self.position, mul_vec(&self.rotation, local)) }
}
/// Every body's pose by name.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Poses(pub Vec<(Str, Pose)>);
impl Poses {
    pub fn get(&self, id: &str) -> Option<&Pose> { self.0.iter().find(|b| b.0 == id).map(|b| &b.1) }
    pub fn set(&mut self, id: impl Into<Str>, p: Pose) { let id = id.into(); match self.0.iter_mut().find(|b| b.0 == id) { Some(b) => b.1 = p, None => self.0.push((id, p)) } }
}
impl Serialize for Poses { fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> { s.collect_map(self.0.iter().map(|(k, v)| (k, v))) } }
impl<'de> Deserialize<'de> for Poses {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> serde::de::Visitor<'de> for V {
            type Value = Poses;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("poses by body") }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut m: A) -> Result<Poses, A::Error> { let mut o = Vec::new(); while let Some((k, v)) = m.next_entry::<String, Pose>()? { o.push((Cow::Owned(k), v)); } Ok(Poses(o)) }
        }
        d.deserialize_map(V)
    }
}
#[derive(Clone, Debug)]
pub struct Body { pub id: Str, pub origin: Vec3, pub fixed: bool, pub size: f64 }
/// A point fixed to a body (by its number in the system).
#[derive(Clone, Copy, Debug)]
pub struct PointRef { pub body: usize, pub local: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum SolveStatus { Converged, UnderConstrained, Singular, NotConverged }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SolveInfo { pub status: SolveStatus, pub iterations: usize, pub residual_rms: f64, pub equations: usize, pub unknowns: usize, pub rank: usize, pub conditioning: f64 }
impl SolveInfo {
    pub fn converged(&self) -> bool { self.status == SolveStatus::Converged }
    pub fn usable(&self) -> bool { matches!(self.status, SolveStatus::Converged | SolveStatus::Singular) }
}

#[derive(Clone, Copy, Debug)]
pub enum Joint {
    /// Two points together.
    Coincident(PointRef, PointRef),
    /// Two points a fixed distance apart.
    Distance(PointRef, PointRef, f64),
    /// A hinge through two points: on a, then on b.
    Revolute([PointRef; 4]),
    /// A point at a height.
    Height(PointRef, f64),
    /// The tire's lowest point at a height: wheel center, the wheel's body, its spin axis there, radius.
    ContactHeight(PointRef, usize, Vec3, f64, f64),
    /// A body turned an angle about an axis fixed in the world: a point on the axis, its direction, where the reference was (from the axis), the reference on the body.
    HingeAngle(Vec3, Vec3, Vec3, PointRef, f64),
    /// A line on a body through a fixed point.
    PointOnLine(PointRef, PointRef, Vec3),
    /// Two lines in line.
    Cylindrical([PointRef; 4]),
    /// Cylindrical, without turning: the two bodies and a direction across the line.
    Prismatic([PointRef; 4], usize, usize, Vec3),
}
impl Joint {
    pub fn size(&self) -> usize {
        match self { Joint::Coincident(..) => 3, Joint::Distance(..) | Joint::Height(..) | Joint::ContactHeight(..) | Joint::HingeAngle(..) => 1, Joint::Revolute(_) | Joint::Prismatic(..) => 5, Joint::PointOnLine(..) => 2, Joint::Cylindrical(_) => 4 }
    }
    fn touches(&self) -> u64 {
        let r = |p: &PointRef| 1u64 << p.body;
        match self {
            Joint::Coincident(a, b) | Joint::Distance(a, b, _) | Joint::PointOnLine(a, b, _) => r(a) | r(b),
            Joint::Revolute(p) | Joint::Cylindrical(p) => r(&p[0]) | r(&p[2]),
            Joint::Prismatic(p, a, b, _) => r(&p[0]) | r(&p[2]) | 1 << a | 1 << b,
            Joint::Height(p, _) => r(p), Joint::ContactHeight(p, b, ..) => r(p) | 1 << b, Joint::HingeAngle(_, _, _, p, _) => r(p),
        }
    }
    #[inline]
    fn residual(&self, ps: &[Pose], out: &mut [f64]) {
        let w = |r: &PointRef| ps[r.body].point(r.local);
        match self {
            Joint::Coincident(a, b) => { let d = sub(w(a), w(b)); out[0] = d.x; out[1] = d.y; out[2] = d.z; }
            Joint::Distance(a, b, len) => out[0] = length(sub(w(a), w(b))) - len,
            Joint::Revolute([a1, a2, b1, b2]) => {
                let (wa1, wa2) = (w(a1), w(a2));
                let d1 = sub(w(b1), wa1);
                out[0] = d1.x; out[1] = d1.y; out[2] = d1.z;
                let u = normalize(sub(wa2, wa1));
                let e1 = perpendicular(u); let e2 = cross(u, e1);
                let d2 = sub(w(b2), wa2);
                out[3] = dot(d2, e1); out[4] = dot(d2, e2);
            }
            Joint::Height(p, v) => out[0] = dot(w(p), Y_AXIS) - v,
            Joint::ContactHeight(p, body, spin, radius, v) => out[0] = dot(contact_point(w(p), normalize(mul_vec(&ps[*body].rotation, *spin)), *radius), Y_AXIS) - v,
            Joint::HingeAngle(p1, u, r0, rf, angle) => { let r = reject_from(sub(w(rf), *p1), *u); out[0] = atan2(dot(*u, cross(*r0, r)), dot(*r0, r)) - angle; }
            Joint::PointOnLine(r1, r2, fixed) => {
                let w1 = w(r1);
                let u = normalize(sub(w(r2), w1));
                let e1 = perpendicular(u); let e2 = cross(u, e1);
                let d = sub(*fixed, w1);
                out[0] = dot(d, e1); out[1] = dot(d, e2);
            }
            Joint::Cylindrical(p) => cylinder(ps, p, out),
            Joint::Prismatic(p, a, b, n0) => {
                cylinder(ps, p, out);
                let u = normalize(sub(w(&p[1]), w(&p[0])));
                out[4] = dot(cross(mul_vec(&ps[*a].rotation, *n0), mul_vec(&ps[*b].rotation, *n0)), u);
            }
        }
    }
}
fn cylinder(ps: &[Pose], [a1, a2, b1, b2]: &[PointRef; 4], out: &mut [f64]) {
    let w = |r: &PointRef| ps[r.body].point(r.local);
    let wa1 = w(a1);
    let u = normalize(sub(w(a2), wa1));
    let e1 = perpendicular(u); let e2 = cross(u, e1);
    let (d1, d2) = (sub(w(b1), wa1), sub(w(b2), wa1));
    out[0] = dot(d1, e1); out[1] = dot(d1, e2); out[2] = dot(d2, e1); out[3] = dot(d2, e2);
}
/// The tire's lowest point (a disc of the given radius).
#[inline] pub fn contact_point(center: Vec3, spin: Vec3, radius: f64) -> Vec3 { sub(center, scale(normalize(reject_from(Y_AXIS, spin)), radius)) }

#[derive(Clone, Debug)]
pub struct Constraint { pub name: Str, pub joint: Joint }
#[derive(Clone, Debug, Default)]
pub struct System { pub bodies: Vec<Body>, pub constraints: Vec<Constraint> }
impl System {
    pub fn body(&mut self, id: impl Into<Str>, origin: Vec3, fixed: bool, size: f64) -> usize { self.bodies.push(Body { id: id.into(), origin, fixed, size }); self.bodies.len() - 1 }
    pub fn find(&self, id: &str) -> usize { self.bodies.iter().position(|b| b.id == id).unwrap_or_else(|| { crate::fault::raise("Unknown body"); 0 }) }
    pub fn on(&self, body: usize, p: Vec3) -> PointRef { PointRef { body, local: sub(p, self.bodies[body].origin) } }
    pub fn attach(&self, body: &str, p: Vec3) -> PointRef { self.on(self.find(body), p) }
    pub fn add(&mut self, name: impl Into<Str>, joint: Joint) { self.constraints.push(Constraint { name: name.into(), joint }); }
    pub fn revolute(&mut self, name: impl Into<Str>, a: &str, b: &str, p1: Vec3, p2: Vec3) { let (a, b) = (self.find(a), self.find(b)); let j = Joint::Revolute([self.on(a, p1), self.on(a, p2), self.on(b, p1), self.on(b, p2)]); self.add(name, j); }
    pub fn cylindrical(&mut self, name: impl Into<Str>, a: &str, b: &str, p1: Vec3, p2: Vec3) { let (a, b) = (self.find(a), self.find(b)); let j = Joint::Cylindrical([self.on(a, p1), self.on(a, p2), self.on(b, p1), self.on(b, p2)]); self.add(name, j); }
    pub fn prismatic(&mut self, name: impl Into<Str>, a: &str, b: &str, p1: Vec3, p2: Vec3) {
        let (a, b) = (self.find(a), self.find(b));
        let j = Joint::Prismatic([self.on(a, p1), self.on(a, p2), self.on(b, p1), self.on(b, p2)], a, b, perpendicular(normalize(sub(p2, p1))));
        self.add(name, j);
    }
    pub fn hinge_angle(&mut self, name: impl Into<Str>, b: &str, p1: Vec3, p2: Vec3, r: Vec3, angle: f64) {
        let u = normalize(sub(p2, p1));
        let j = Joint::HingeAngle(p1, u, reject_from(sub(r, p1), u), self.attach(b, r), angle);
        self.add(name, j);
    }
    pub fn design_poses(&self) -> Vec<Pose> { self.bodies.iter().map(|b| Pose { position: b.origin, rotation: IDENTITY }).collect() }
    /// The design poses with those of an earlier solution in their place.
    pub fn poses_from(&self, initial: Option<&Poses>) -> Vec<Pose> { self.bodies.iter().map(|b| initial.and_then(|p| p.get(&b.id)).copied().unwrap_or(Pose { position: b.origin, rotation: IDENTITY })).collect() }
    pub fn named(&self, ps: &[Pose]) -> Poses { Poses(self.bodies.iter().zip(ps).map(|(b, p)| (b.id.clone(), *p)).collect()) }
    pub fn equations(&self) -> usize { self.constraints.iter().map(|c| c.joint.size()).sum() }
    pub fn free(&self) -> Vec<usize> { (0..self.bodies.len()).filter(|&i| !self.bodies[i].fixed).collect() }
    pub fn residuals(&self, ps: &[Pose], out: &mut [f64]) { let mut o = 0; for c in &self.constraints { c.joint.residual(ps, &mut out[o..]); o += c.joint.size(); } }
    /// The residuals' slopes against small moves of bodies: `moved(body, k, h)` gives the pose, the others stay as in `ps`.
    /// Only the constraints on the moved body are worked out (the rest don't change).
    pub fn slopes(&self, ps: &mut [Pose], bodies: &[usize], step: impl Fn(usize) -> f64, moved: impl Fn(usize, usize, f64) -> Pose, j: &mut [f64], m: usize) {
        let n = bodies.len() * 6;
        j[..m * n].fill(0.0);
        let (mut plus, mut minus) = ([0.0; 5], [0.0; 5]);
        for (bi, &b) in bodies.iter().enumerate() {
            let keep = ps[b];
            for k in 0..6 {
                let h = step(k);
                let (pp, pm) = (moved(b, k, h), moved(b, k, -h));
                let mut o = 0;
                for c in &self.constraints {
                    let s = c.joint.size();
                    if c.joint.touches() >> b & 1 == 1 {
                        ps[b] = pp; c.joint.residual(ps, &mut plus);
                        ps[b] = pm; c.joint.residual(ps, &mut minus);
                        for i in 0..s { j[(o + i) * n + bi * 6 + k] = (plus[i] - minus[i]) / (2.0 * h); }
                    }
                    o += s;
                }
            }
            ps[b] = keep;
        }
    }
    /// A pose moved by a step (3 along, 3 turning, the turns in mm at the body's size).
    #[inline] fn stepped(&self, b: usize, p: &Pose, d: &[f64]) -> Pose {
        let s = 1.0 / self.bodies[b].size;
        Pose { position: add(p.position, vec3(d[0], d[1], d[2])), rotation: orthonormalize(&mul(&from_rotation_vector(vec3(d[3] * s, d[4] * s, d[5] * s)), &p.rotation)) }
    }
    fn jacobian(&self, ps: &[Pose], free: &[usize], j: &mut [f64], m: usize) {
        let mut at: Vec<Pose> = ps.to_vec();
        for &b in free { at[b] = self.stepped(b, &ps[b], &[0.0; 6]); }
        self.slopes(&mut at, free, |_| 1e-6, |b, k, h| { let mut d = [0.0; 6]; d[k] = h; self.stepped(b, &ps[b], &d) }, j, m);
    }
    pub fn solve(&self, initial: Vec<Pose>) -> (Vec<Pose>, SolveInfo) {
        let (max_it, tol) = (100, 1e-10);
        let free = self.free();
        let n = free.len() * 6; let m = self.equations();
        let root = sqrt(max(m as f64, 1.0));
        let norm = |v: &[f64]| { let mut s = 0.0; for x in v { s += x * x; } sqrt(s) };
        let mut ps = initial;
        let mut r = vec![0.0; m]; self.residuals(&ps, &mut r);
        let mut cost = norm(&r);
        let mut lambda = 1e-3;
        let mut it = 0;
        let mut j = vec![0.0; m * n];
        let (mut jtj, mut jtr) = (vec![0.0; n * n], vec![0.0; n]);
        let (mut a, mut x, mut rt, mut trial) = (vec![0.0; n * n], vec![0.0; n], vec![0.0; m], ps.clone());
        while it < max_it && cost / root > tol {
            self.jacobian(&ps, &free, &mut j, m);
            jtj.fill(0.0); jtr.fill(0.0);
            for i in 0..m {
                let row = &j[i * n..(i + 1) * n];
                for p in 0..n {
                    let ja = row[p];
                    if ja == 0.0 { continue; }
                    jtr[p] += ja * r[i];
                    let t = &mut jtj[p * n..(p + 1) * n];
                    for q in p..n { t[q] += ja * row[q]; }
                }
            }
            for p in 0..n { for q in 0..p { jtj[p * n + q] = jtj[q * n + p]; } }
            let mut improved = false;
            for _ in 0..20 {
                a.copy_from_slice(&jtj);
                for p in 0..n { let v = jtj[p * n + p]; a[p * n + p] = v + lambda * max(v, 1e-12); }
                for p in 0..n { x[p] = -jtr[p]; }
                if !solve_flat(&mut a, &mut x, n) { lambda *= 10.0; continue; }
                for (bi, &b) in free.iter().enumerate() { trial[b] = self.stepped(b, &ps[b], &x[bi * 6..bi * 6 + 6]); }
                self.residuals(&trial, &mut rt);
                let ct = norm(&rt);
                if ct < cost {
                    ps.copy_from_slice(&trial); std::mem::swap(&mut r, &mut rt); cost = ct;
                    lambda = max(lambda / 3.0, 1e-12);
                    improved = true;
                    break;
                }
                lambda *= 4.0;
            }
            if !improved { break; }
            it += 1;
        }
        let residual_rms = cost / root;
        self.jacobian(&ps, &free, &mut j, m);
        let (rank, pivot_ratio) = rank(&mut j, m, n);
        let status = if !(residual_rms <= max(tol * 10.0, 1e-9)) { SolveStatus::NotConverged }
            else if rank < n { if m < n { SolveStatus::UnderConstrained } else { SolveStatus::Singular } }
            else if pivot_ratio < 1e-7 { SolveStatus::Singular } else { SolveStatus::Converged };
        (ps, SolveInfo { status, iterations: it, residual_rms, equations: m, unknowns: n, rank, conditioning: pivot_ratio })
    }
}
/// Gauss elimination with row pivots, in place: `x` holds the right side and gets the answer. False when singular.
pub fn solve_flat(a: &mut [f64], x: &mut [f64], n: usize) -> bool {
    for col in 0..n {
        let mut piv = col;
        for r in col + 1..n { if a[r * n + col].abs() > a[piv * n + col].abs() { piv = r; } }
        if a[piv * n + col].abs() < 1e-300 { return false; }
        if piv != col { for c in 0..n { a.swap(piv * n + c, col * n + c); } x.swap(piv, col); }
        let (top, rest) = a.split_at_mut((col + 1) * n);
        let pr = &top[col * n..];
        for r in col + 1..n {
            let row = &mut rest[(r - col - 1) * n..(r - col) * n];
            let f = row[col] / pr[col];
            if f == 0.0 { continue; }
            for c in col..n { row[c] -= f * pr[c]; }
            x[r] -= f * x[col];
        }
    }
    for r in (0..n).rev() {
        let mut s = x[r];
        for c in r + 1..n { s -= a[r * n + c] * x[c]; }
        x[r] = s / a[r * n + r];
    }
    true
}
/// The rank and the smallest pivot against the largest (full pivoting).
fn rank(a: &mut [f64], m: usize, n: usize) -> (usize, f64) {
    let (mut max_p, mut min_p, mut r) = (0.0, INF, 0);
    for step in 0..m.min(n) {
        let (mut pr, mut pc, mut best) = (step, step, 0.0);
        for i in step..m { for j in step..n { let v = a[i * n + j].abs(); if v > best { best = v; pr = i; pc = j; } } }
        if step == 0 { max_p = best; }
        if best <= 1e-9 * max_p || best == 0.0 { min_p = 0.0; break; }
        min_p = min(min_p, best);
        if pr != step { for j in 0..n { a.swap(step * n + j, pr * n + j); } }
        if pc != step { for i in 0..m { a.swap(i * n + step, i * n + pc); } }
        for i in step + 1..m {
            let f = a[i * n + step] / a[step * n + step];
            if f == 0.0 { continue; }
            for j in step..n { a[i * n + j] -= f * a[step * n + j]; }
        }
        r += 1;
    }
    (r, if max_p > 0.0 && min_p.is_finite() { min_p / max_p } else { 0.0 })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn pendulum() -> System {
        let mut s = System::default();
        s.body("ground", vec3(0.0, 0.0, 0.0), true, 1.0);
        s.body("arm", vec3(50.0, 0.0, 0.0), false, 50.0);
        s.revolute("hinge", "ground", "arm", vec3(0.0, 0.0, -10.0), vec3(0.0, 0.0, 10.0));
        s
    }
    #[test]
    fn a_hinged_pendulum_driven_by_its_angle() {
        let mut s = pendulum(); let angle = std::f64::consts::PI / 6.0;
        s.hinge_angle("drive", "arm", vec3(0.0, 0.0, -10.0), vec3(0.0, 0.0, 10.0), vec3(100.0, 0.0, 0.0), angle);
        let (ps, r) = s.solve(s.design_poses());
        assert_eq!((r.status, r.equations, r.unknowns), (SolveStatus::Converged, 6, 6));
        let tip = s.attach("arm", vec3(100.0, 0.0, 0.0)); let at = ps[tip.body].point(tip.local);
        assert!((at.x - 100.0 * angle.cos()).abs() < 1e-8 && (at.y - 100.0 * angle.sin()).abs() < 1e-8 && at.z.abs() < 1e-8);
    }
    #[test]
    fn says_when_something_is_left_free() {
        let s = pendulum(); let (_, r) = s.solve(s.design_poses());
        assert!(r.status == SolveStatus::UnderConstrained && r.rank < r.unknowns);
    }
}
