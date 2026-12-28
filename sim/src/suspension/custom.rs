//! A linkage of the user's own bodies and joints.
use super::compliance::Bushing;
use crate::m3::*;
use crate::solver::*;
use crate::v3::*;
use crate::jsm::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum CustomJointKind { Ball, Hinge, Rod, Cylinder, Slider }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CustomJoint {
    pub id: Str, pub kind: CustomJointKind, pub name: Str, pub a: Str, pub b: Str, pub p: Vec3,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub q: Option<Vec3>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CustomBody { pub id: Str, pub name: Str }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CustomLinkage { pub bodies: Vec<CustomBody>, pub joints: Vec<CustomJoint>, #[serde(default, skip_serializing_if = "Option::is_none")] pub damper_body: Option<Str> }

fn equations(k: CustomJointKind) -> i64 { match k { CustomJointKind::Ball => 3, CustomJointKind::Hinge | CustomJointKind::Slider => 5, CustomJointKind::Rod => 1, CustomJointKind::Cylinder => 4 } }
fn points_on(j: &CustomJoint, body: &str) -> Vec<Vec3> {
    if j.kind == CustomJointKind::Rod {
        let mut o = Vec::new();
        if j.a == body { o.push(j.p); }
        if j.b == body { o.extend(j.q); }
        return o;
    }
    if j.a != body && j.b != body { return vec![]; }
    match j.q { Some(q) if j.kind != CustomJointKind::Ball => vec![j.p, q], _ => vec![j.p] }
}
impl CustomLinkage {
    pub fn moving_bodies(&self) -> Vec<Str> { let mut o: Vec<Str> = vec!["upright".into()]; o.extend(self.bodies.iter().map(|b| b.id.clone()).filter(|b| b != "upright")); o }
    pub fn freedom(&self) -> i64 { 6 * self.moving_bodies().len() as i64 - self.joints.iter().map(|j| equations(j.kind)).sum::<i64>() }
    pub fn problems(&self) -> Vec<String> {
        let mut out = Vec::new();
        let moving = self.moving_bodies();
        let known = |b: &str| b == "chassis" || b == "rack" || moving.iter().any(|m| m == b);
        for j in &self.joints {
            if !known(&j.a) || !known(&j.b) { out.push(format!("{}: joins a body that doesn't exist", j.name)); }
            else if j.a == j.b { out.push(format!("{}: joins a body to itself", j.name)); }
            if j.kind != CustomJointKind::Ball && j.q.map_or(true, |q| dist(j.p, q) < 1e-6) { out.push(format!("{}: its two points coincide", j.name)); }
        }
        for b in &moving {
            if !self.joints.iter().any(|j| j.a == *b || j.b == *b) {
                let who = if b == "upright" { "The knuckle".to_string() } else { self.bodies.iter().find(|x| x.id == *b).map_or(b.to_string(), |x| x.name.to_string()) };
                out.push(format!("{who} isn't joined to anything"));
            }
        }
        let f = self.freedom();
        if f > 1 { out.push(format!("The linkage has {f} free motions with the steering held; a corner needs exactly 1 (the travel): add {} more constraint{} (a rod = 1, a ball joint = 3, a hinge = 5)", f - 1, if f - 1 > 1 { "s" } else { "" })); }
        if f < 1 { out.push(format!("The linkage is over-constrained by {} (a corner needs exactly 1 free motion): remove a rod (1), turn a hinge into a ball joint (−2), …", 1 - f)); }
        out
    }
    pub fn origin(&self, body: &str, wheel_center: Vec3) -> Vec3 {
        let mut pts: Vec<Vec3> = self.joints.iter().flat_map(|j| points_on(j, body)).collect();
        if body == "upright" { pts.push(wheel_center); }
        if pts.is_empty() { return wheel_center; }
        scale(pts.iter().fold(ZERO, |a, &p| add(a, p)), 1.0 / pts.len() as f64)
    }
    pub fn build(&self, sys: &mut System, wheel_center: Vec3, mut bushings: Option<&mut Vec<Bushing>>) {
        for b in &self.bodies {
            if b.id == "upright" { continue; }
            let o = self.origin(&b.id, wheel_center);
            let size = self.joints.iter().flat_map(|j| points_on(j, &b.id)).fold(1.0, |m, p| max(m, dist(p, o)));
            sys.body(b.id.clone(), o, false, size);
        }
        for j in &self.joints {
            use CustomJointKind::*;
            let to_frame = if j.a == "chassis" { Some(&j.b) } else if j.b == "chassis" { Some(&j.a) } else { None };
            let q = j.q.unwrap_or(j.p);
            if let (Some(bu), Some(body)) = (bushings.as_deref_mut(), to_frame.filter(|b| *b != "rack")) {
                let (name, body) = (j.name.clone(), body.clone());
                match j.kind {
                    Hinge => { bu.push(Bushing { name, body, p1: j.p, p2: Some(q), along: None }); continue; }
                    Ball => { bu.push(Bushing { name, body, p1: j.p, p2: None, along: None }); continue; }
                    Rod => { let (frame, end) = if j.a == "chassis" { (j.p, q) } else { (q, j.p) }; bu.push(Bushing { name, body, p1: end, p2: None, along: Some(sub(end, frame)) }); continue; }
                    _ => {}
                }
            }
            match j.kind {
                Ball => { let c = Joint::Coincident(sys.attach(&j.a, j.p), sys.attach(&j.b, j.p)); sys.add(j.name.clone(), c); }
                Hinge => sys.revolute(j.name.clone(), &j.a, &j.b, j.p, q),
                Cylinder => sys.cylindrical(j.name.clone(), &j.a, &j.b, j.p, q),
                Slider => sys.prismatic(j.name.clone(), &j.a, &j.b, j.p, q),
                Rod => { let c = Joint::Distance(sys.attach(&j.a, j.p), sys.attach(&j.b, q), dist(j.p, q)); sys.add(j.name.clone(), c); }
            }
        }
    }
}
/// The screw that carries a body from one pose to another: a point on its axis, its direction, the turn and the move.
pub fn screw_between(a: &Pose, b: &Pose) -> Option<(Vec3, Vec3, Vec3, Vec3)> {
    let r = mul(&b.rotation, &transpose(&a.rotation));
    let w = vec3((r[7] - r[5]) / 2.0, (r[2] - r[6]) / 2.0, (r[3] - r[1]) / 2.0);
    let t = sub(b.position, mul_vec(&r, a.position));
    if length(w) < 1e-12 { return None; }
    Some((scale(cross(w, t), 1.0 / dot(w, w)), normalize(w), w, t))
}
