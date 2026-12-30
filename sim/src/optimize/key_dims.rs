//! Whole dimensions of the car as variables (frame width, track, wheelbase, ground clearance) and which points they move.
use super::corner::{point, Variable};
use crate::suspension::wishbone::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use SuspensionKind as K;

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum KeyDim { FrameLower, FrameUpper, FrameOffset, Track, Wheelbase, GroundClearance }
use KeyDim::*;
pub fn key_dim_of(point: &str) -> Option<KeyDim> {
    Some(match point.strip_prefix("dim:")? { "frameLower" => FrameLower, "frameUpper" => FrameUpper, "frameOffset" => FrameOffset, "track" => Track, "wheelbase" => Wheelbase, "groundClearance" => GroundClearance, _ => return None })
}
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FrameGroup { pub points: Vec<&'static str>, pub arm: Option<&'static str> }
#[derive(Clone, Debug, PartialEq, Serialize)]
pub struct FrameGroups { pub lower: Option<FrameGroup>, pub upper: Option<FrameGroup> }
fn has(g: &CornerGeometry, id: &str) -> bool { point(g, id).is_some_and(|p| p.x.is_finite()) }
/// The points bolted to the lower and the upper frame rails.
pub fn frame_groups(g: &CornerGeometry) -> FrameGroups {
    let grp = |ids: &[&'static str], arm: Option<&'static str>| { let p: Vec<_> = ids.iter().copied().filter(|id| has(g, id)).collect(); (!p.is_empty()).then_some(FrameGroup { points: p, arm }) };
    let (lower, upper) = match g.kind() {
        K::DoubleWishbone | K::Multilink => (grp(&["lcaFwd", "lcaAft"], Some("lca")), grp(&["ucaFwd", "ucaAft"], Some("uca"))),
        K::Macpherson | K::SingleArm | K::BeamLeaf => (grp(&["lcaFwd", "lcaAft"], Some("lca")), grp(&["damperChassis"], None)),
        K::TwistBeam => (grp(&["lcaFwd"], Some("lca")), grp(&["damperChassis"], None)),
        K::Beam4 | K::Beam3 | K::BeamWatts => (grp(&["lcaFwd"], Some("lca")), grp(&["ucaFwd"], Some("uca"))),
        K::Rigid | K::Custom => (None, None),
    };
    FrameGroups { lower, upper }
}
pub fn has_track(g: &CornerGeometry) -> bool { let k = g.kind(); !k.is_beam() && k != K::Rigid && k != K::Custom }
/// The dimensions this design has.
pub fn offered_dims(g: &CornerGeometry) -> Vec<KeyDim> {
    let f = frame_groups(g);
    [(FrameLower, f.lower.is_some()), (FrameUpper, f.upper.is_some()), (FrameOffset, f.lower.is_some() && f.upper.is_some()), (Track, has_track(g))].into_iter().filter(|x| x.1).map(|x| x.0).collect()
}
fn mean_x(g: &CornerGeometry, ids: &[&str]) -> f64 { ids.iter().fold(0.0, |a, id| a + point(g, id).unwrap().x) / ids.len() as f64 }
/// `mirror`: both sides together (the whole width).
pub fn geometry_dim_value(g: &CornerGeometry, d: KeyDim, mirror: bool) -> f64 {
    let m = if mirror { 2.0 } else { 1.0 };
    let f = frame_groups(g);
    let at = |x: &Option<FrameGroup>| x.as_ref().map(|x| mean_x(g, &x.points));
    match d {
        FrameLower => at(&f.lower).map(|x| m * x), FrameUpper => at(&f.upper).map(|x| m * x),
        FrameOffset => at(&f.lower).zip(at(&f.upper)).map(|(l, u)| m * (u - l)),
        Track => has_track(g).then(|| m * g.wheel.center.x),
        _ => None,
    }.unwrap_or(f64::NAN)
}
/// What is mounted on an arm, and how far out along it (0 at the frame, 1 at the wheel).
fn arm_mounted(g: &CornerGeometry, arm: &str) -> Vec<(&'static str, f64)> {
    let a = if arm == "uca" { &g.uca } else { &g.lca };
    let xp = if a.aft.x.is_finite() { (a.fwd.x + a.aft.x) / 2.0 } else { a.fwd.x };
    let span = a.out.x - xp;
    let share = |p: Vec3| if span.abs() > 1.0 { (p.x - xp) / span } else { 0.5 };
    let mut out = vec![];
    if let Some(d) = g.damper.as_ref().filter(|d| d.arm == arm) { out.push(("damperArm", share(d.arm_point))); }
    if let Some(u) = g.second.as_ref().filter(|u| u.arm == arm) { out.push(("secondArm", share(u.arm_point))); }
    if let Some(r) = g.rocker.as_ref().filter(|r| r.pushrod_body == arm) { out.push(("pushrodLower", share(r.pushrod_lower))); }
    out
}
fn upright_points(g: &CornerGeometry) -> Vec<&'static str> {
    let mut ids = vec!["wheelCenter", "ucaOut", "lcaOut", "trOuter"];
    if g.uca.out2.is_some() { ids.push("ucaOut2"); }
    if g.lca.out2.is_some() { ids.push("lcaOut2"); }
    if g.damper.as_ref().is_some_and(|d| d.arm == "upright") { ids.push("damperArm"); }
    if g.second.as_ref().is_some_and(|u| u.arm == "upright") { ids.push("secondArm"); }
    if g.rocker.as_ref().is_some_and(|r| r.pushrod_body == "upright") { ids.push("pushrodLower"); }
    ids
}
fn none(x: f64) -> bool { x == 0.0 || x.is_nan() }
/// How far each point moves sideways for the dimensions among the variables.
pub fn dimension_moves(g: &CornerGeometry, vars: &[&Variable], x: &[f64]) -> Vec<(&'static str, f64)> {
    let mut moves: Vec<(&'static str, f64)> = vec![];
    let find = |d: &str| vars.iter().position(|v| v.point == d);
    let (il, iu, io, it) = (find("dim:frameLower"), find("dim:frameUpper"), find("dim:frameOffset"), find("dim:track"));
    if il.is_none() && iu.is_none() && io.is_none() && it.is_none() { return moves; }
    let mut add = |id: &'static str, dx: f64| { if none(dx) { return; } match moves.iter_mut().find(|m| m.0 == id) { Some(m) => m.1 += dx, None => moves.push((id, 0.0 + dx)) } };
    let f = frame_groups(g);
    let per = |i: usize| if vars[i].mirror { 2.0 } else { 1.0 };
    let of = |d: KeyDim, i: usize| geometry_dim_value(g, d, vars[i].mirror);
    let mut frame = |grp: &Option<FrameGroup>, d: f64| {
        let Some(grp) = grp.as_ref().filter(|_| !none(d)) else { return };
        for &id in &grp.points { add(id, d); }
        if let Some(arm) = grp.arm { for (id, share) in arm_mounted(g, arm) { add(id, d * (1.0 - share)); } }
    };
    if let Some(i) = il { frame(&f.lower, (x[i] - of(FrameLower, i)) / per(i)); }
    let link = il.and_then(|i| vars[i].link);
    if (io.is_some() || link.is_some()) && f.upper.is_some() {
        let r = io.or(il).unwrap();
        let l = il.map_or_else(|| of(FrameLower, r), |i| x[i]);
        let o = io.map_or_else(|| link.unwrap(), |i| x[i]);
        frame(&f.upper, (l + o - of(FrameUpper, r)) / per(r));
    } else if let Some(i) = iu { frame(&f.upper, (x[i] - of(FrameUpper, i)) / per(i)); }
    if let Some(i) = it.filter(|_| has_track(g)) {
        let d = (x[i] - of(Track, i)) / per(i);
        if !none(d) {
            let up = upright_points(g);
            for &id in &up { add(id, d); }
            for arm in ["uca", "lca"] { for (id, share) in arm_mounted(g, arm) { if !up.contains(&id) { add(id, d * share); } } }
        }
    }
    moves
}
pub fn frame_points_of(g: &CornerGeometry, d: KeyDim) -> Vec<&'static str> {
    let f = frame_groups(g);
    match d { FrameLower => f.lower, FrameUpper | FrameOffset => f.upper, _ => None }.map_or(vec![], |g| g.points)
}
