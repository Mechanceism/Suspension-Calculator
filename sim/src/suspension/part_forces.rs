//! What a force at the tire puts on each joint and part.
use super::custom::CustomJointKind;
use super::strength::*;
use crate::jsm::*;
use crate::m3::*;
use crate::solver::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

/// The second spring's joint, and what it is called as a part.
pub const SECOND: &str = "second spring / damper";
pub const SECOND_PART: &str = "second spring and its mounts";
/// Numbers by part, in the order they came.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct ByPart<T>(pub Vec<(Str, T)>);
impl<T> ByPart<T> {
    pub fn get(&self, k: &str) -> Option<&T> { self.0.iter().find(|x| x.0 == k).map(|x| &x.1) }
    pub fn set(&mut self, k: Str, v: T) { match self.0.iter_mut().find(|x| x.0 == k) { Some(x) => x.1 = v, None => self.0.push((k, v)) } }
}
impl<T: Serialize> Serialize for ByPart<T> { fn serialize<S: serde::Serializer>(&self, s: S) -> Result<S::Ok, S::Error> { s.collect_map(self.0.iter().map(|x| (&x.0, &x.1))) } }
impl<'de, T: Deserialize<'de>> Deserialize<'de> for ByPart<T> {
    fn deserialize<D: serde::Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V<T>(std::marker::PhantomData<T>);
        impl<'de, T: Deserialize<'de>> serde::de::Visitor<'de> for V<T> {
            type Value = ByPart<T>;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("values by part") }
            fn visit_map<A: serde::de::MapAccess<'de>>(self, mut m: A) -> Result<ByPart<T>, A::Error> { let mut o = ByPart(vec![]); while let Some((k, v)) = m.next_entry::<String, T>()? { o.set(k.into(), v); } Ok(o) }
        }
        d.deserialize_map(V(std::marker::PhantomData))
    }
}
impl ByPart<f64> {
    /// Keep the larger.
    pub fn raise(&mut self, k: &Str, v: f64) { match self.0.iter_mut().find(|x| x.0 == *k) { Some(x) => x.1 = max(x.1, v), None => self.0.push((k.clone(), max(0.0, v))) } }
    pub fn top(&self) -> f64 { self.0.iter().fold(-INF, |m, x| max(m, x.1)) }
}
/// A joint's force: the constraint's own components.
#[derive(Clone, Debug)]
pub struct JointForce { pub name: Str, pub l: [f64; 5], pub n: usize }
impl JointForce {
    pub fn v(&self) -> &[f64] { &self.l[..self.n] }
    pub fn link(&self) -> f64 { -(if self.n > 0 { self.l[0] } else { 0.0 }) }
    fn mag(&self, from: usize, to: usize) -> f64 { hypot(&self.l[from.min(self.n)..to.min(self.n)]) }
}
pub fn joint_forces(sys: &System, poses: &Poses, on: &str, point: Vec3, forces: &[Vec3]) -> Option<Vec<Vec<JointForce>>> {
    let moving = sys.free();
    let tg = moving.iter().position(|&b| sys.bodies[b].id == on)?;
    let n = 6 * moving.len();
    let m = sys.equations();
    if m < n { return None; }
    let size = |b: usize| max(sys.bodies[b].size, 1.0);
    let p0 = sys.poses_from(Some(poses)); let mut ps = p0.clone();
    let mut j = vec![0.0; m * n];
    sys.slopes(&mut ps, &moving, |_| 1e-5, |b, k, h| {
        let p = &p0[b]; let s = 1.0 / size(b);
        let mut d = [0.0; 6]; d[k] = h;
        Pose { position: add(p.position, vec3(d[0], d[1], d[2])), rotation: if k >= 3 { mul(&from_rotation_vector(vec3(d[3] * s, d[4] * s, d[5] * s)), &p.rotation) } else { p.rotation } }
    }, &mut j, m);
    let mut a = vec![0.0; n * n];
    for p in 0..n { for q in p..n { let mut s = 0.0; for i in 0..m { s += j[i * n + p] * j[i * n + q]; } a[p * n + q] = s; a[q * n + p] = s; } }
    let scale_a = (0..n).fold(1e-12, |v, i| max(v, a[i * n + i]));
    for i in 0..n { a[i * n + i] += 1e-12 * scale_a; }
    let r = sub(point, p0[moving[tg]].position);
    let (o, s) = (tg * 6, size(moving[tg]));
    let mut out = Vec::new();
    for f3 in forces {
        let t = cross(r, *f3);
        let mut f = vec![0.0; n];
        f[o] = -f3.x; f[o + 1] = -f3.y; f[o + 2] = -f3.z; f[o + 3] = -t.x / s; f[o + 4] = -t.y / s; f[o + 5] = -t.z / s;
        let mut y = f.clone();
        if !solve_flat(&mut a.clone(), &mut y, n) { return None; }
        let lam: Vec<f64> = (0..m).map(|i| { let mut acc = 0.0; for q in 0..n { acc += j[i * n + q] * y[q]; } acc }).collect();
        let (mut err, mut rf) = (0.0, 0.0);
        for q in 0..n { let mut v = 0.0; for i in 0..m { v += j[i * n + q] * lam[i]; } err = max(err, (v - f[q]).abs()); rf = max(rf, f[q].abs()); }
        if !(err <= 1e-4 * max(rf, 1.0)) { return None; }
        let mut at = 0;
        out.push(sys.constraints.iter().map(|c| { let k = c.joint.size(); let mut l = [0.0; 5]; l[..k].copy_from_slice(&lam[at..at + k]); at += k; JointForce { name: c.name.clone(), l, n: k } }).collect());
    }
    Some(out)
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PartForce { pub part: Str, pub force: f64 }
#[derive(Clone, Copy, Debug, Default)]
pub struct PartsOf { pub strut: bool, pub kind: Option<CustomJointKind>, pub axis: Option<Vec3>, pub ends: Option<[&'static str; 2]> }
pub fn parts_of(j: &JointForce, o: &PartsOf) -> Vec<PartForce> {
    let one = |part: Str, force: f64| vec![PartForce { part, force }];
    let legs = |arm: &str, ends: [&str; 2]| {
        let ax = o.axis.map_or(0.0, |a| { let u = normalize(a); j.l[0] * u.x + j.l[1] * u.y + j.l[2] * u.z });
        let p1 = sqrt(max(0.0, sq(j.mag(0, 3)) - ax * ax) + sq(ax / 2.0));
        let p2 = hypot2(j.mag(3, 5), ax / 2.0);
        vec![PartForce { part: format!("{arm}, {}", ends[0]).into(), force: p1 }, PartForce { part: format!("{arm}, {}", ends[1]).into(), force: p2 }]
    };
    if o.kind.is_none() {
        match &*j.name {
            "UCA pivot" => return legs("upper arm", ["front leg", "rear leg"]),
            "LCA pivot" => return legs("lower arm", ["front leg", "rear leg"]),
            "arm pivot" => return legs("arm", o.ends.unwrap_or(["front pivot", "rear pivot"])),
            "UCA ball joint" => return one("upper ball joint".into(), j.mag(0, 5)),
            "LCA ball joint" => return one("lower ball joint".into(), j.mag(0, 5)),
            "strut through the top mount" => return one("strut (side load)".into(), j.mag(0, 5)),
            SECOND => return one(SECOND_PART.into(), j.mag(0, 5)),
            "spring / damper" => return one(if o.strut { "strut" } else { "coilover and its mounts" }.into(), j.mag(0, 5)),
            _ => {}
        }
        if j.name.starts_with("travel") { return vec![]; }
    }
    use CustomJointKind::*;
    let k = o.kind.or(if j.n == 5 { Some(Hinge) } else { None });
    if k == Some(Hinge) && j.n == 5 { return one(j.name.clone(), max(j.mag(0, 3), j.mag(3, 5))); }
    if matches!(k, Some(Cylinder | Slider)) && j.n >= 4 { return one(j.name.clone(), max(j.mag(0, 2), j.mag(2, 4))); }
    one(j.name.clone(), j.mag(0, 5))
}
/// A hinge's force at each of its two points, and its axis.
pub fn hinge_forces(j: &JointForce, p1: Vec3, p2: Vec3) -> (Vec3, Vec3, Vec3) {
    let l = &j.l;
    let u = normalize(sub(p2, p1));
    let e1 = perpendicular(u); let e2 = cross(u, e1);
    let v1 = vec3(l[0], l[1], l[2]);
    let v2 = add(scale(e1, l[3]), scale(e2, l[4]));
    let ax = dot(v1, u);
    (add(sub(v1, scale(u, ax)), scale(u, ax / 2.0)), add(v2, scale(u, ax / 2.0)), u)
}
/// The force across a joint's axis and along it.
pub fn across_along(f: Vec3, axis: Vec3) -> (f64, f64) { let k = normalize(axis); let a = dot(f, k); (length(sub(f, scale(k, a))), a) }
pub fn joint_load(part: Str, f: Vec3, axis: Vec3) -> PartLoad { let (radial, axial) = across_along(f, axis); PartLoad::Joint { part, radial, axial } }
#[derive(Clone, Copy, Debug)]
pub struct LegMount { pub what: &'static str, pub at: Vec3, pub f: Vec3 }
pub fn leg_load(part: Str, f: Vec3, pivot: Vec3, apex: Vec3, mounts: &[LegMount]) -> PartLoad {
    let d = sub(apex, pivot); let len = length(d);
    let u = if len > 1e-9 { scale(d, 1.0 / len) } else { X_AXIS };
    let a = dot(f, u);
    let (axial, transverse) = (-a, length(sub(f, scale(u, a))));
    if mounts.is_empty() { return PartLoad::Leg { part, axial, transverse, length: len, bending: None, torsion: None, axial_out: None, mount: None }; }
    let mut ms: Vec<(LegMount, f64)> = mounts.iter().map(|m| (*m, min(len, max(0.0, dot(sub(m.at, pivot), u))))).collect();
    ms.sort_by(|x, y| x.1.partial_cmp(&y.1).unwrap_or(std::cmp::Ordering::Equal));
    let forces: Vec<(Vec3, Vec3)> = std::iter::once((pivot, f)).chain(ms.iter().map(|m| (m.0.at, m.0.f))).collect();
    let (mut bending, mut torsion, mut worst) = (0.0, 0.0, -1.0);
    let mut look = |x: f64, up_to: usize| {
        let c = add(pivot, scale(u, x));
        let mut m = ZERO;
        for q in &forces[..up_to] { m = add(m, cross(sub(q.0, c), q.1)); }
        let t = dot(m, u); let b = length(sub(m, scale(u, t)));
        let eq = hypot2(b, sqrt(0.75) * t);
        if eq > worst { worst = eq; bending = b; torsion = t.abs(); }
    };
    for (k, m) in ms.iter().enumerate() { look(m.1, k + 1); look(m.1, k + 2); }
    look(len, forces.len());
    let all = forces.iter().fold(ZERO, |s, q| add(s, q.1));
    let first = &ms[0];
    let rel = sub(first.0.at, pivot);
    let off = length(sub(rel, scale(u, dot(rel, u))));
    let what: Str = if ms.len() == 1 { first.0.what.into() } else { ms.iter().map(|m| m.0.what).collect::<Vec<_>>().join(" and ").into() };
    PartLoad::Leg { part, axial, transverse, length: len, bending: Some(bending), torsion: Some(torsion), axial_out: Some(-dot(all, u)), mount: Some(LegMountAt { what, along: if len > 0.0 { first.1 / len } else { 0.0 }, off }) }
}
pub fn nearer_leg(at: Vec3, pivots: [Vec3; 2], apex: Vec3) -> usize {
    let gap = |p: Vec3| { let d = sub(apex, p); let l2 = dot(d, d); let s = if l2 > 1e-12 { min(1.0, max(0.0, dot(sub(at, p), d) / l2)) } else { 0.0 }; length(sub(at, add(p, scale(d, s)))) };
    if gap(pivots[1]) < gap(pivots[0]) { 1 } else { 0 }
}
/// What every part must carry before it counts as rated (in static loads).
pub const RATED_CASES: [Vec3; 4] = [vec3(0.0, 3.0, 0.0), vec3(0.0, 1.0, -2.0), vec3(-1.0, 1.0, 0.0), vec3(1.0, 1.0, 0.0)];
pub fn tire_force_in_corner(spin: Vec3, left: bool, fx: f64, fy: f64, load: f64) -> Vec3 {
    let fwd = normalize(cross(spin, Y_AXIS));
    let out = normalize(cross(Y_AXIS, fwd));
    let side = if left { fy } else { -fy };
    add(add(vec3(fwd.x * fx, fwd.y * fx, fwd.z * fx), vec3(out.x * side, out.y * side, out.z * side)), vec3(0.0, load, 0.0))
}
/// The direction that loads each part most, for tires with this much grip.
pub fn worst_directions(basis: &[Vec<JointForce>], parts: impl Fn(&JointForce) -> Vec<PartForce>, grip: f64) -> Vec<(Str, f64, Vec3)> {
    if basis.len() != 3 { return vec![]; }
    let at = |a: f64, b: f64| normalize(vec3(a, 1.0, b));
    let gains = |d: Vec3| {
        let mut m = ByPart::<f64>::default();
        for k in 0..basis[0].len() {
            let j = &basis[0][k];
            let l = std::array::from_fn(|i| d.x * basis[0][k].l[i] + d.y * basis[1][k].l[i] + d.z * basis[2][k].l[i]);
            for p in parts(&JointForce { name: j.name.clone(), l, n: j.n }) { m.raise(&p.part, p.force); }
        }
        m
    };
    let clamp = |a: f64, b: f64| { let r = hypot2(a, b); if r > grip { ((a * grip) / r, (b * grip) / r) } else { (a, b) } };
    let mut best: ByPart<(f64, f64, f64)> = ByPart(vec![]);
    let mut note = |a: f64, b: f64, g: ByPart<f64>| for (part, v) in g.0 { if best.get(&part).map_or(true, |o| v > o.0) { best.set(part, (v, a, b)); } };
    note(0.0, 0.0, gains(at(0.0, 0.0)));
    let (rings, spokes) = (8, 32);
    for i in 1..=rings { for k in 0..spokes {
        let (r, t) = ((grip * i as f64) / rings as f64, (2.0 * PI * k as f64) / spokes as f64);
        let (a, b) = (r * cos(t), r * sin(t));
        note(a, b, gains(at(a, b)));
    } }
    best.0.into_iter().map(|(part, (mut gain, mut a, mut b))| {
        let mut h = grip / rings as f64 / 2.0;
        while h > 1e-4 {
            let mut moved = true;
            while moved {
                moved = false;
                for (da, db) in [(h, 0.0), (-h, 0.0), (0.0, h), (0.0, -h)] {
                    let (na, nb) = clamp(a + da, b + db);
                    let v = gains(at(na, nb)).get(&part).copied().unwrap_or(0.0);
                    if v > gain * (1.0 + 1e-9) { a = na; b = nb; gain = v; moved = true; }
                }
            }
            h /= 2.0;
        }
        (part, gain, at(a, b))
    }).collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    fn joint(name: &'static str, l: &[f64]) -> JointForce { let mut a = [0.0; 5]; a[..l.len()].copy_from_slice(l); JointForce { name: name.into(), l: a, n: l.len() } }
    fn near(a: f64, b: f64) { assert!((a - b).abs() < 1e-6, "{a} against {b}"); }
    #[test]
    fn a_hinges_pivots_share_the_force_along_it() {
        let of = |j: &JointForce, axis: Option<Vec3>| parts_of(j, &PartsOf { axis, ..Default::default() }).into_iter().map(|p| (p.part.to_string(), p.force)).collect::<Vec<_>>();
        assert_eq!(of(&joint("LCA pivot", &[0.0, 0.0, 100.0, 0.0, 0.0]), Some(vec3(0.0, 0.0, -1.0))).iter().map(|p| p.1).collect::<Vec<_>>(), [50.0, 50.0]);
        assert_eq!(of(&joint("UCA pivot", &[30.0, 40.0, 0.0, 6.0, 8.0]), Some(vec3(0.0, 0.0, 1.0))), [("upper arm, front leg".into(), 50.0), ("upper arm, rear leg".into(), 10.0)]);
        assert!(of(&joint("travel (wheel center)", &[5.0]), None).is_empty());
    }
    #[test]
    fn worst_along_a_fixed_direction_within_the_tires_grip() {
        let worst = |u: Vec3| { let b: Vec<_> = [u.x, u.y, u.z].iter().map(|&x| vec![joint("rod", &[x])]).collect(); worst_directions(&b, |j| vec![PartForce { part: j.name.clone(), force: j.l[0].abs() }], 2.0).remove(0) };
        let u = normalize(vec3(0.3, 1.0, -0.4));
        let w = worst(u); near(dot(w.2, u), 1.0); near(w.1, 1.0);
        // Outside the cone: the best is on its edge, toward it.
        let x = worst(normalize(vec3(4.0, 1.0, 0.0))); near(x.2.x / x.2.y, 2.0); near(x.2.z, 0.0); assert!(x.2.y > 0.0);
    }
    /// A 300 mm leg along x, 100 N up at its pivot, 400 N down at a mount 100 mm along it.
    #[test]
    fn a_leg_with_a_mount_on_it_by_hand() {
        let (p, a, f0, fm) = (vec3(0.0, 0.0, 0.0), vec3(300.0, 0.0, 0.0), vec3(0.0, 100.0, 0.0), vec3(0.0, -400.0, 0.0));
        let leg = |m: &[LegMount]| match leg_load("leg".into(), f0, p, a, m) { PartLoad::Leg { transverse, length, bending, torsion, axial_out, mount, .. } => (transverse * length, bending, torsion, axial_out, mount), _ => panic!("not a leg") };
        let none = leg(&[]); near(none.0, 30000.0); assert!(none.1.is_none() && none.2.is_none());
        // On its line: 100 x 100 at the mount, |100 x 300 - 400 x 200| = 50 000 at the ball joint: the worst.
        let on = leg(&[LegMount { what: "coilover", at: vec3(100.0, 0.0, 0.0), f: fm }]);
        near(on.1.unwrap(), 50000.0); near(on.2.unwrap(), 0.0); near(on.3.unwrap(), 0.0);
        let m = on.4.unwrap(); assert_eq!(m.what, "coilover"); near(m.along, 1.0 / 3.0); near(m.off, 0.0);
        // 50 mm off its line: the mount's force twists it, 400 x 50; the worst section still the ball joint's.
        let off = leg(&[LegMount { what: "coilover", at: vec3(100.0, 0.0, 50.0), f: fm }]);
        near(off.1.unwrap(), 50000.0); near(off.2.unwrap(), 20000.0); near(off.4.unwrap().off, 50.0);
        // The nearer leg: a point by the rear leg of a triangle goes on it.
        assert_eq!(nearer_leg(vec3(100.0, 0.0, -95.0), [vec3(0.0, 0.0, 100.0), vec3(0.0, 0.0, -100.0)], a), 1);
    }
}
