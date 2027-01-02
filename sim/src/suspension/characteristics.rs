//! The numbers about a corner at one position: camber, toe, the steering axis, roll and pitch centers.
use super::wishbone::*;
use crate::jsm::*;
use crate::m3::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Characteristics {
    pub camber: f64, pub toe: f64, pub caster: f64, pub kpi: f64, pub scrub_radius: f64, pub mechanical_trail: f64, pub kingpin_offset_at_wheel_center: f64, pub caster_offset_at_wheel_center: f64,
    pub wheel_center: Vec3, pub contact_point: Vec3, pub ground_y: f64, pub half_track: f64, pub steering_axis: Line, pub steering_axis_at_ground: Option<Vec3>,
    pub instant_axis: Option<Line>, #[serde(rename = "frontViewIC")] pub front_view_ic: Option<Vec3>, pub fvsa: f64, #[serde(rename = "sideViewIC")] pub side_view_ic: Option<Vec3>, pub svsa: f64,
    pub roll_center_height: Option<f64>, pub anti_angle_contact: f64, pub anti_angle_wheel_center: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub damper_length: Option<f64>,
}
pub fn deg(r: f64) -> f64 { (r * 180.0) / PI }
pub fn rad(d: f64) -> f64 { (d * PI) / 180.0 }
struct Steer { caster: f64, kpi: f64, axis: Line, g: Option<Vec3>, k: Option<Vec3> }
pub fn characteristics(state: &CornerState) -> Characteristics {
    let p = &state.points; let a = state.spin_axis; let (wc, cp) = (p.wheel_center, p.contact);
    let ground_y = cp.y;
    let (camber, toe) = (super::compliance::camber_of(a), super::compliance::toe_of(a));
    let u = normalize(sub(p.steer_upper, p.steer_lower));
    let (caster, kpi) = (atan2(-u.z, u.y), atan2(-u.x, u.y));
    let steering_axis = line_through(p.steer_lower, p.steer_upper);
    let g = point_on_line_at(&steering_axis, Y_AXIS, ground_y);
    let k = point_on_line_at(&steering_axis, Y_AXIS, wc.y);
    if let Some(ax) = &state.axle { return beam(state, camber, toe, ax.state.steer.map(|_| Steer { caster, kpi, axis: steering_axis, g, k })); }
    let (mut uca_plane, mut instant, mut axis_trace): (Option<Plane>, Option<Line>, Option<Vec3>) = (None, None, None);
    use SuspensionKind::*;
    match state.kind {
        Rigid => {}
        Custom => {
            let vel = |q: Vec3| p.travel_twist.map(|t| add(t.v, cross(t.w, q)));
            if let (Some(vu), Some(vl)) = (vel(p.steer_upper), vel(p.steer_lower)) {
                if length(vu) > 1e-12 && length(vl) > 1e-12 {
                    let up = Plane { point: p.steer_upper, normal: normalize(vu) };
                    let nl = normalize(vl);
                    if length(cross(up.normal, nl)) > 1e-5 { instant = intersect_planes(&up, &Plane { point: p.steer_lower, normal: nl }); }
                    uca_plane = Some(up);
                }
            }
            if let (None, Some(a), Some(b)) = (uca_plane, p.axis_a, p.axis_b) { instant = Some(line_through(a, b)); }
            if let Some(l) = instant { let snap = |x: f64| if x.abs() < 1e-6 { 0.0 } else { x }; instant = Some(Line { point: l.point, dir: normalize(vec3(snap(l.dir.x), snap(l.dir.y), snap(l.dir.z))) }); }
        }
        SingleArm | TwistBeam => { let l = line_through(p.lca_fwd, p.lca_aft); instant = Some(l); axis_trace = Some(l.dir); }
        Multilink => {
            if let Some((w, v)) = link_twist(p) {
                let vel = |q: Vec3| add(v, cross(w, q));
                let (vu, vl) = (vel(p.steer_upper), vel(p.steer_lower));
                if length(vu) > 0.0 && length(vl) > 0.0 {
                    let up = Plane { point: p.steer_upper, normal: normalize(vu) };
                    instant = intersect_planes(&up, &Plane { point: p.steer_lower, normal: normalize(vl) });
                    uca_plane = Some(up);
                }
            }
        }
        _ => {
            let lca = plane_from_points(p.lca_fwd, p.lca_aft, p.lca_out);
            uca_plane = match (state.kind, p.strut_top, p.strut_lower) { (Macpherson, Some(t), Some(l)) => Some(Plane { point: t, normal: normalize(sub(t, l)) }), _ => plane_from_points(p.uca_fwd, p.uca_aft, p.uca_out) };
            instant = uca_plane.zip(lca).and_then(|(u, l)| intersect_planes(&u, &l));
        }
    }
    let front_view_ic = instant.and_then(|l| intersect_line_plane(&l, &Plane { point: vec3(0.0, 0.0, cp.z), normal: Z_AXIS }));
    let side_view_ic = if state.kind == TwistBeam { Some(vec3(wc.x, p.lca_fwd.y, p.lca_fwd.z)) } else { instant.and_then(|l| intersect_line_plane(&l, &Plane { point: vec3(wc.x, 0.0, 0.0), normal: X_AXIS })) };
    let dir = if let Some(ic) = front_view_ic { Some((ic.x - cp.x, ic.y - cp.y)) } else if let Some(t) = axis_trace { Some((t.x, t.y)) }
        else if let (Some(up), None) = (uca_plane, instant) { let t = cross(Z_AXIS, up.normal); Some((t.x, t.y)) } else { None };
    let roll_center_height = dir.filter(|d| d.0.abs() > 1e-9).map(|(x, y)| cp.y + (y / x) * (0.0 - cp.x) - ground_y);
    // (Round 47: arms whose pivot axes are parallel in side view meet at infinity — the instant axis runs along the car, not
    // across it — and the anti angle is then the axes' own slope, the same from any point; it read 0 before.)
    let far = instant.filter(|l| l.dir.x.abs() < 1e-9 * (l.dir.y.abs() + l.dir.z.abs()) && l.dir.z.abs() > 1e-12).map(|l| atan(-l.dir.y / l.dir.z));
    let side = |r: Vec3| side_view_ic.map_or(far.unwrap_or(0.0), |s| atan((s.y - r.y) / (r.z - s.z)));
    let steers = state.kind != TwistBeam;
    let (gs, ks) = if steers { (g, k) } else { (None, None) };
    let nan = f64::NAN;
    Characteristics {
        camber, toe, caster: if steers { caster } else { 0.0 }, kpi: if steers { kpi } else { 0.0 },
        scrub_radius: gs.map_or(nan, |g| cp.x - g.x), mechanical_trail: gs.map_or(nan, |g| g.z - cp.z),
        kingpin_offset_at_wheel_center: ks.map_or(nan, |k| wc.x - k.x), caster_offset_at_wheel_center: ks.map_or(nan, |k| k.z - wc.z),
        wheel_center: wc, contact_point: cp, ground_y, half_track: cp.x, steering_axis, steering_axis_at_ground: gs, instant_axis: instant, front_view_ic,
        fvsa: front_view_ic.map_or(INF, |i| cp.x - i.x), side_view_ic, svsa: side_view_ic.map_or(INF, |i| cp.z - i.z),
        roll_center_height, anti_angle_contact: side(cp), anti_angle_wheel_center: side(wc),
        damper_length: p.damper_chassis.zip(p.damper_arm).map(|(c, a)| { let d = sub(a, c); hypot3(d.x, d.y, d.z) }),
    }
}
fn beam(state: &CornerState, camber: f64, toe: f64, steer: Option<Steer>) -> Characteristics {
    let p = &state.points; let a = &state.axle.as_ref().unwrap().chars; let (wc, cp) = (p.wheel_center, p.contact);
    let ground_y = cp.y; let nan = f64::NAN;
    let side_view_ic = a.side_view_ic.map(|s| vec3(wc.x, s.y, s.z));
    let angle = |r: Vec3| side_view_ic.filter(|s| (r.z - s.z).abs() > 1e-9).map_or(0.0, |s| atan((s.y - r.y) / (r.z - s.z)));
    let rc = a.roll_center_height.zip(a.roll_center_x).map(|(h, x)| vec3(x, ground_y + h, cp.z));
    let (g, k) = steer.as_ref().map_or((None, None), |s| (s.g, s.k));
    Characteristics {
        camber, toe, caster: steer.as_ref().map_or(0.0, |s| s.caster), kpi: steer.as_ref().map_or(0.0, |s| s.kpi),
        scrub_radius: g.map_or(nan, |g| cp.x - g.x), mechanical_trail: g.map_or(nan, |g| g.z - cp.z), kingpin_offset_at_wheel_center: k.map_or(nan, |k| wc.x - k.x), caster_offset_at_wheel_center: k.map_or(nan, |k| k.z - wc.z),
        wheel_center: wc, contact_point: cp, ground_y, half_track: cp.x, steering_axis: steer.as_ref().map_or_else(|| line_through(cp, vec3(cp.x, cp.y + 1.0, cp.z)), |s| s.axis), steering_axis_at_ground: g,
        instant_axis: None, front_view_ic: rc, fvsa: rc.map_or(INF, |r| cp.x - r.x), side_view_ic, svsa: side_view_ic.map_or(INF, |s| cp.z - s.z),
        roll_center_height: a.roll_center_height, anti_angle_contact: angle(cp), anti_angle_wheel_center: angle(wc),
        damper_length: p.damper_chassis.zip(p.damper_arm).map(|(c, a)| length(sub(a, c))),
    }
}
/// The knuckle's motion on five links: turn and move.
pub fn link_twist(p: &CornerPoints) -> Option<(Vec3, Vec3)> {
    let links = [(p.uca_fwd, p.uca_out), (p.uca_aft, p.uca_out2.unwrap_or(p.uca_out)), (p.lca_fwd, p.lca_out), (p.lca_aft, p.lca_out2.unwrap_or(p.lca_out)), (p.tr_inner, p.tr_outer)];
    let rows = links.map(|(c, q)| { let d = normalize(sub(q, c)); let m = cross(q, d); [m.x, m.y, m.z, d.x, d.y, d.z] });
    let n: [f64; 6] = std::array::from_fn(|j| (if j % 2 == 1 { -1.0 } else { 1.0 }) * det5(rows.map(|r| { let mut o = [0.0; 5]; let mut i = 0; for k in 0..6 { if k != j { o[i] = r[k]; i += 1; } } o })));
    let (w, v) = (vec3(n[0], n[1], n[2]), vec3(n[3], n[4], n[5]));
    if length(w) > 0.0 || length(v) > 0.0 { Some((w, v)) } else { None }
}
fn det5(mut m: [[f64; 5]; 5]) -> f64 {
    let mut det = 1.0;
    for c in 0..5 {
        let mut piv = c;
        for r in c + 1..5 { if m[r][c].abs() > m[piv][c].abs() { piv = r; } }
        if m[piv][c].abs() < 1e-300 { return 0.0; }
        if piv != c { m.swap(piv, c); det = -det; }
        det *= m[c][c];
        for r in c + 1..5 { let f = m[r][c] / m[c][c]; for k in c..5 { m[r][k] -= f * m[c][k]; } }
    }
    det
}
