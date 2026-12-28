//! Lengths, directions, rotations, lines and planes.
use crate::fault;
use crate::jsm::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

pub const ZERO: Vec3 = vec3(0.0, 0.0, 0.0);
pub const X_AXIS: Vec3 = vec3(1.0, 0.0, 0.0);
pub const Y_AXIS: Vec3 = vec3(0.0, 1.0, 0.0);
pub const Z_AXIS: Vec3 = vec3(0.0, 0.0, 1.0);
#[inline(always)] pub fn length(a: Vec3) -> f64 { sqrt(dot(a, a)) }
#[inline(always)] pub fn dist(a: Vec3, b: Vec3) -> f64 { length(sub(a, b)) }
#[inline(always)] pub fn add_scaled(a: Vec3, b: Vec3, s: f64) -> Vec3 { vec3(a.x + b.x * s, a.y + b.y * s, a.z + b.z * s) }
#[inline(always)] pub fn normalize(a: Vec3) -> Vec3 {
    let len = length(a);
    if len < 1e-15 { fault::raise("Cannot normalize a zero-length vector"); return vec3(f64::NAN, f64::NAN, f64::NAN); }
    scale(a, 1.0 / len)
}
#[inline(always)] pub fn reject_from(a: Vec3, u: Vec3) -> Vec3 { add_scaled(a, u, -dot(a, u)) }
#[inline] pub fn perpendicular(u: Vec3) -> Vec3 {
    let (ax, ay, az) = (u.x.abs(), u.y.abs(), u.z.abs());
    normalize(cross(u, if ax <= ay && ax <= az { X_AXIS } else if ay <= az { Y_AXIS } else { Z_AXIS }))
}
pub fn mirror(p: Vec3) -> Vec3 { vec3(-p.x, p.y, p.z) }
pub fn mid(a: Vec3, b: Vec3) -> Vec3 { scale(add(a, b), 0.5) }

pub type Mat3 = [f64; 9];
pub const IDENTITY: Mat3 = [1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
#[inline(always)] pub fn mul_vec(m: &Mat3, v: Vec3) -> Vec3 {
    vec3(m[0] * v.x + m[1] * v.y + m[2] * v.z, m[3] * v.x + m[4] * v.y + m[5] * v.z, m[6] * v.x + m[7] * v.y + m[8] * v.z)
}
#[inline] pub fn mul(a: &Mat3, b: &Mat3) -> Mat3 {
    let mut r = [0.0; 9];
    for i in 0..3 { for j in 0..3 { r[i * 3 + j] = a[i * 3] * b[j] + a[i * 3 + 1] * b[3 + j] + a[i * 3 + 2] * b[6 + j]; } }
    r
}
pub fn transpose(m: &Mat3) -> Mat3 { [m[0], m[3], m[6], m[1], m[4], m[7], m[2], m[5], m[8]] }
#[inline] pub fn from_rotation_vector(w: Vec3) -> Mat3 {
    let theta = length(w);
    if theta < 1e-12 { return [1.0, -w.z, w.y, w.z, 1.0, -w.x, -w.y, w.x, 1.0]; }
    let Vec3 { x, y, z } = scale(w, 1.0 / theta);
    let s = sin(theta); let c = 1.0 - cos(theta);
    [1.0 + c * (x * x - 1.0), -s * z + c * x * y, s * y + c * x * z,
     s * z + c * x * y, 1.0 + c * (y * y - 1.0), -s * x + c * y * z,
     -s * y + c * x * z, s * x + c * y * z, 1.0 + c * (z * z - 1.0)]
}
pub fn from_axis_angle(axis: Vec3, angle: f64) -> Mat3 { from_rotation_vector(scale(axis, angle)) }
#[inline] pub fn orthonormalize(m: &Mat3) -> Mat3 {
    let r0 = vec3(m[0], m[1], m[2]); let r1 = vec3(m[3], m[4], m[5]);
    let r0 = scale(r0, 1.0 / length(r0));
    let d = r0.x * r1.x + r0.y * r1.y + r0.z * r1.z;
    let r1 = vec3(r1.x - d * r0.x, r1.y - d * r0.y, r1.z - d * r0.z);
    let r1 = scale(r1, 1.0 / length(r1));
    [r0.x, r0.y, r0.z, r1.x, r1.y, r1.z, r0.y * r1.z - r0.z * r1.y, r0.z * r1.x - r0.x * r1.z, r0.x * r1.y - r0.y * r1.x]
}

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Line { pub point: Vec3, pub dir: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Plane { pub point: Vec3, pub normal: Vec3 }
pub fn line_through(a: Vec3, b: Vec3) -> Line { Line { point: a, dir: normalize(sub(b, a)) } }
pub fn plane_from_points(a: Vec3, b: Vec3, c: Vec3) -> Option<Plane> {
    let (ab, ac) = (sub(b, a), sub(c, a));
    let n = cross(ab, ac);
    if length(n) < 1e-9 * max(dot(ab, ab), dot(ac, ac)) { return None; }
    Some(Plane { point: a, normal: normalize(n) })
}
pub fn intersect_planes(p1: &Plane, p2: &Plane) -> Option<Line> {
    let dir = cross(p1.normal, p2.normal);
    let s = dot(dir, dir);
    if s < 1e-14 { return None; }
    let c = dot(p1.normal, p2.normal);
    let (d1, d2) = (dot(p1.normal, p1.point), dot(p2.normal, p2.point));
    Some(Line { point: add(scale(p1.normal, (d1 - d2 * c) / s), scale(p2.normal, (d2 - d1 * c) / s)), dir: normalize(dir) })
}
pub fn intersect_line_plane(line: &Line, pl: &Plane) -> Option<Vec3> {
    let denom = dot(pl.normal, line.dir);
    if denom.abs() < 1e-12 { return None; }
    Some(add_scaled(line.point, line.dir, dot(pl.normal, sub(pl.point, line.point)) / denom))
}
pub fn point_on_line_at(line: &Line, axis: Vec3, value: f64) -> Option<Vec3> { intersect_line_plane(line, &Plane { point: scale(axis, value), normal: axis }) }
pub fn closest_point_on_line(line: &Line, p: Vec3) -> Vec3 { add_scaled(line.point, line.dir, dot(sub(p, line.point), line.dir)) }
pub fn rotate_about(p: Vec3, axis_point: Vec3, axis_dir: Vec3, angle: f64) -> Vec3 { add(axis_point, mul_vec(&from_axis_angle(axis_dir, angle), sub(p, axis_point))) }
