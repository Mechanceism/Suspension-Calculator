//! The frame's underside, from where the suspension mounts on it, and its clearance over the road.
use super::vehicle::*;
use crate::jsm::*;
use crate::solver::Str;
use crate::suspension::custom::CustomJointKind;
use crate::suspension::wishbone::{CornerGeometry, SuspensionKind as K};
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct NamedPoint { pub name: Str, pub p: Vec3 }
fn put(out: &mut Vec<NamedPoint>, name: impl Into<Str>, p: Option<Vec3>) { if let Some(p) = p.filter(|p| p.y.is_finite()) { out.push(NamedPoint { name: name.into(), p }); } }
/// Where a corner's suspension is bolted to the frame.
pub fn frame_mounts(g: &CornerGeometry) -> Vec<NamedPoint> {
    let k = g.kind();
    let mut o = Vec::new();
    let damper = |o: &mut Vec<NamedPoint>| put(o, if k == K::Macpherson { "strut top mount" } else { "spring / damper top mount" }, g.damper.as_ref().map(|d| d.chassis));
    let rocker = |o: &mut Vec<NamedPoint>| if let Some(r) = &g.rocker { put(o, "rocker pivot", Some(r.pivot1)); put(o, "rocker pivot", Some(r.pivot2)); };
    match k {
        K::DoubleWishbone | K::Multilink => {
            put(&mut o, "upper arm pivot", Some(g.uca.fwd)); put(&mut o, "upper arm pivot", Some(g.uca.aft));
            put(&mut o, "lower arm pivot", Some(g.lca.fwd)); put(&mut o, "lower arm pivot", Some(g.lca.aft));
            damper(&mut o); rocker(&mut o);
        }
        K::Macpherson | K::SingleArm => {
            let name = if k == K::SingleArm { "arm pivot" } else { "lower arm pivot" };
            put(&mut o, name, Some(g.lca.fwd)); put(&mut o, name, Some(g.lca.aft));
            damper(&mut o); rocker(&mut o);
        }
        K::TwistBeam => { put(&mut o, "trailing arm pivot", Some(g.lca.fwd)); damper(&mut o); }
        K::BeamLeaf => { put(&mut o, "leaf spring hanger", Some(g.lca.fwd)); put(&mut o, "leaf spring hanger", Some(g.lca.aft)); }
        K::Beam4 | K::Beam3 | K::BeamWatts => {
            put(&mut o, "lower link frame mount", Some(g.lca.fwd)); put(&mut o, "upper link frame mount", Some(g.uca.fwd));
            damper(&mut o); put(&mut o, "Panhard rod frame mount", g.panhard.map(|p| p.chassis));
        }
        K::Rigid => { put(&mut o, "kingpin mount", Some(g.uca.out)); put(&mut o, "kingpin mount", Some(g.lca.out)); }
        K::Custom => {
            damper(&mut o);
            for j in g.custom.iter().flat_map(|c| &c.joints) {
                if j.kind == CustomJointKind::Rod {
                    if j.a == "chassis" { put(&mut o, format!("{} (frame end)", j.name), Some(j.p)); }
                    if j.b == "chassis" { put(&mut o, format!("{} (frame end)", j.name), j.q); }
                } else if j.a == "chassis" || j.b == "chassis" { put(&mut o, j.name.clone(), Some(j.p)); put(&mut o, j.name.clone(), j.q); }
            }
        }
    }
    if k != K::Rigid { put(&mut o, "second spring / damper top mount", g.second.as_ref().map(|u| u.chassis)); }
    o
}
/// The points of a corner that move with the wheel.
pub fn moving_parts(g: &CornerGeometry) -> Vec<NamedPoint> {
    let k = g.kind();
    let beam = k.is_beam();
    let mut o = Vec::new();
    if matches!(k, K::DoubleWishbone | K::Multilink) { put(&mut o, "upper ball joint", Some(g.uca.out)); }
    if !matches!(k, K::Rigid | K::Custom) { put(&mut o, if beam { "lower link (axle end)" } else if k == K::TwistBeam { "trailing arm (hub end)" } else if k == K::SingleArm { "arm (knuckle end)" } else { "lower ball joint" }, Some(g.lca.out)); }
    if k == K::Multilink { put(&mut o, "upper link (upright end)", g.uca.out2); put(&mut o, "lower link (upright end)", g.lca.out2); }
    if beam && k != K::BeamLeaf { put(&mut o, "upper link (axle end)", Some(g.uca.out)); }
    if !beam && k != K::TwistBeam { put(&mut o, "tie rod end", Some(g.tie_rod.outer)); }
    if k != K::Macpherson { put(&mut o, "spring / damper lower mount", g.damper.as_ref().map(|d| d.arm_point)); }
    if k != K::Rigid { put(&mut o, "second spring / damper lower mount", g.second.as_ref().map(|u| u.arm_point)); }
    put(&mut o, "Panhard rod (axle end)", g.panhard.map(|p| p.axle));
    put(&mut o, "pushrod lower end", g.rocker.as_ref().map(|r| r.pushrod_lower));
    o
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameBottomPoint { pub x: f64, pub y: f64, pub z: f64, pub name: Str }
/// The frame's underside as a line from the lowest front mount to the lowest rear one, each side.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameRail { pub front: FrameBottomPoint, pub rear: FrameBottomPoint, pub offset: f64 }
fn lowest_of(ids: &[usize], roots: &Cor<CornerId>, geoms: &CorOpt<CornerGeometry>, wheelbase: f64, pick: fn(&CornerGeometry) -> Vec<NamedPoint>) -> Option<FrameBottomPoint> {
    let mut best: Option<FrameBottomPoint> = None;
    for &id in ids {
        let Some(g) = &geoms[roots[id].k()] else { continue };
        let pl = placement(id, wheelbase);
        for m in pick(g) { let v = pl.point(m.p); if best.as_ref().is_none_or(|b| v.y < b.y - 1e-9) { best = Some(FrameBottomPoint { x: v.x.abs(), y: v.y, z: v.z, name: m.name }); } }
    }
    best
}
pub fn frame_rail(roots: &Cor<CornerId>, wheelbase: f64, frame_offset: Option<f64>, geoms: &CorOpt<CornerGeometry>) -> Option<FrameRail> {
    let off = frame_offset.filter(|o| o.is_finite()).unwrap_or(0.0);
    let f = lowest_of(&[FL, FR], roots, geoms, wheelbase, frame_mounts);
    let r = lowest_of(&[RL, RR], roots, geoms, wheelbase, frame_mounts);
    let front = f.clone().or_else(|| r.clone().map(|r| FrameBottomPoint { z: 0.0, ..r }))?;
    let rear = r.or_else(|| f.map(|f| FrameBottomPoint { z: -wheelbase, ..f }))?;
    Some(FrameRail { front: FrameBottomPoint { y: front.y - off, ..front }, rear: FrameBottomPoint { y: rear.y - off, ..rear }, offset: off })
}
pub fn frame_bottom_y(rail: &Option<FrameRail>, front: bool) -> f64 { rail.as_ref().map_or(0.0, |r| if front { r.front.y } else { r.rear.y }) }
/// The lowest moving part of the suspension, and its corner.
pub fn lowest_part(roots: &Cor<CornerId>, wheelbase: f64, geoms: &CorOpt<CornerGeometry>) -> Option<(FrameBottomPoint, usize)> {
    let mut best: Option<(FrameBottomPoint, usize)> = None;
    for id in 0..4 { if let Some(b) = lowest_of(&[id], roots, geoms, wheelbase, moving_parts) { if best.as_ref().is_none_or(|x| b.y < x.0.y) { best = Some((b, id)); } } }
    best
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct FrameClearance { pub clearance: f64, pub left: bool, pub share: f64, pub x: f64, pub z: f64 }
/// The frame's least clearance over a road.
pub fn frame_clearance(rail: &FrameRail, pose: &ChassisPose, ground_at: impl Fn(f64, f64) -> f64) -> FrameClearance {
    let p = pose_fns(pose);
    let mut best = FrameClearance { clearance: INF, left: true, share: 0.0, x: 0.0, z: 0.0 };
    for i in 0..=8 {
        let u = i as f64 / 8.0;
        let y = rail.front.y + (rail.rear.y - rail.front.y) * u;
        let z = rail.front.z + (rail.rear.z - rail.front.z) * u;
        let hx = rail.front.x + (rail.rear.x - rail.front.x) * u;
        for left in [true, false] {
            let w = p.point(vec3(if left { hx } else { -hx }, y, z));
            let c = w.y - ground_at(w.x, w.z);
            if c < best.clearance { best = FrameClearance { clearance: c, left, share: u, x: w.x, z: w.z }; }
        }
    }
    best
}
pub fn rail_place(share: f64) -> &'static str {
    if share < 0.07 { "at the front axle" } else if share > 0.93 { "at the rear axle" } else if share < 0.35 { "behind the front axle" } else if share > 0.65 { "ahead of the rear axle" } else { "between the axles" }
}
/// The road's height under the car from each wheel's.
pub fn ground_plane(ground_y: f64, o: [f64; 4], wheelbase: f64, half_track: f64) -> impl Fn(f64, f64) -> f64 {
    move |x, z| {
        let u = if wheelbase > 0.0 { min(1.0, max(0.0, -z / wheelbase)) } else { 0.0 };
        let v = if half_track > 0.0 { min(1.0, max(0.0, (x + half_track) / (2.0 * half_track))) } else { 0.5 };
        let (front, rear) = (o[FR] + (o[FL] - o[FR]) * v, o[RR] + (o[RL] - o[RR]) * v);
        ground_y + front + (rear - front) * u
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn the_ground_under_the_car_between_its_four_wheels() {
        let g = ground_plane(-100.0, [10.0, 0.0, 30.0, 20.0], 1600.0, 600.0);
        for (x, z, y) in [(600.0, 0.0, -90.0), (-600.0, -1600.0, -80.0), (0.0, -800.0, -85.0)] { assert!((g(x, z) - y).abs() < 1e-9); }
    }
}
