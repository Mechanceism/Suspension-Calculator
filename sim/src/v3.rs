//! Three-component vectors, and values kept per corner.
use crate::jsm::*;
use serde::{Deserialize, Serialize};
use std::ops::{Index, IndexMut};

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Vec3 { pub x: f64, pub y: f64, pub z: f64 }
#[inline(always)] pub const fn vec3(x: f64, y: f64, z: f64) -> Vec3 { Vec3 { x, y, z } }
#[inline(always)] pub fn add(a: Vec3, b: Vec3) -> Vec3 { vec3(a.x + b.x, a.y + b.y, a.z + b.z) }
#[inline(always)] pub fn sub(a: Vec3, b: Vec3) -> Vec3 { vec3(a.x - b.x, a.y - b.y, a.z - b.z) }
#[inline(always)] pub fn dot(a: Vec3, b: Vec3) -> f64 { a.x * b.x + a.y * b.y + a.z * b.z }
#[inline(always)] pub fn cross(a: Vec3, b: Vec3) -> Vec3 { vec3(a.y * b.z - a.z * b.y, a.z * b.x - a.x * b.z, a.x * b.y - a.y * b.x) }
#[inline(always)] pub fn scale(a: Vec3, s: f64) -> Vec3 { vec3(a.x * s, a.y * s, a.z * s) }

pub type V3 = [f64; 3];
#[inline(always)] pub fn sub3(a: V3, b: V3) -> V3 { [a[0] - b[0], a[1] - b[1], a[2] - b[2]] }
#[inline(always)] pub fn add3(a: V3, b: V3) -> V3 { [a[0] + b[0], a[1] + b[1], a[2] + b[2]] }
#[inline(always)] pub fn scl3(a: V3, s: f64) -> V3 { [a[0] * s, a[1] * s, a[2] * s] }
#[inline(always)] pub fn dot3(a: V3, b: V3) -> f64 { a[0] * b[0] + a[1] * b[1] + a[2] * b[2] }
#[inline(always)] pub fn crs3(a: V3, b: V3) -> V3 { [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]] }
#[inline] pub fn norm3(a: V3) -> V3 { let l = or(hypot3(a[0], a[1], a[2]), 1.0); [a[0] / l, a[1] / l, a[2] / l] }

/// The corners, in the order everything loops over them.
pub const FL: usize = 0; pub const FR: usize = 1; pub const RL: usize = 2; pub const RR: usize = 3;
pub const NAMES: [&str; 4] = ["FL", "FR", "RL", "RR"];
pub const PARTNER: [usize; 4] = [FR, FL, RR, RL];
#[inline(always)] pub fn is_front(k: usize) -> bool { k < 2 }
#[inline(always)] pub fn is_left(k: usize) -> bool { k % 2 == 0 }

#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, PartialOrd, Ord, Serialize, Deserialize)]
pub enum CornerId { FL, FR, RL, RR }
impl CornerId { #[inline(always)] pub fn k(self) -> usize { self as usize } pub fn of(k: usize) -> CornerId { [CornerId::FL, CornerId::FR, CornerId::RL, CornerId::RR][k] } }

/// One value a corner: `{ FL, FR, RL, RR }` in JSON, by number here.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[allow(non_snake_case)]
pub struct Cor<T> { pub FL: T, pub FR: T, pub RL: T, pub RR: T }
impl<T> Cor<T> {
    pub fn from_fn(mut f: impl FnMut(usize) -> T) -> Cor<T> { Cor { FL: f(0), FR: f(1), RL: f(2), RR: f(3) } }
}
impl<T> Index<usize> for Cor<T> { type Output = T; #[inline(always)] fn index(&self, k: usize) -> &T { match k { 0 => &self.FL, 1 => &self.FR, 2 => &self.RL, _ => &self.RR } } }
impl<T> IndexMut<usize> for Cor<T> { #[inline(always)] fn index_mut(&mut self, k: usize) -> &mut T { match k { 0 => &mut self.FL, 1 => &mut self.FR, 2 => &mut self.RL, _ => &mut self.RR } } }

/// One value a corner, any of them left out.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[allow(non_snake_case)]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
pub struct CorOpt<T> {
    #[serde(default = "none", skip_serializing_if = "Option::is_none")] pub FL: Option<T>,
    #[serde(default = "none", skip_serializing_if = "Option::is_none")] pub FR: Option<T>,
    #[serde(default = "none", skip_serializing_if = "Option::is_none")] pub RL: Option<T>,
    #[serde(default = "none", skip_serializing_if = "Option::is_none")] pub RR: Option<T>,
}
fn none<T>() -> Option<T> { None }
impl<T> Default for CorOpt<T> { fn default() -> Self { CorOpt { FL: None, FR: None, RL: None, RR: None } } }
impl<T> Index<usize> for CorOpt<T> { type Output = Option<T>; fn index(&self, k: usize) -> &Option<T> { match k { 0 => &self.FL, 1 => &self.FR, 2 => &self.RL, _ => &self.RR } } }
impl<T> IndexMut<usize> for CorOpt<T> { fn index_mut(&mut self, k: usize) -> &mut Option<T> { match k { 0 => &mut self.FL, 1 => &mut self.FR, 2 => &mut self.RL, _ => &mut self.RR } } }

#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Ends<T> { pub front: T, pub rear: T }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(bound(deserialize = "T: Deserialize<'de>"))]
pub struct EndsOpt<T> {
    #[serde(default = "none", skip_serializing_if = "Option::is_none")] pub front: Option<T>,
    #[serde(default = "none", skip_serializing_if = "Option::is_none")] pub rear: Option<T>,
}
impl<T> Default for EndsOpt<T> { fn default() -> Self { EndsOpt { front: None, rear: None } } }
impl<T> EndsOpt<T> { pub fn at(&self, front: bool) -> &Option<T> { if front { &self.front } else { &self.rear } } }
