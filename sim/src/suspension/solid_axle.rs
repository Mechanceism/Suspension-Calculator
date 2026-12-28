//! A solid axle: both wheels on one beam, located by links, leaf springs, a Panhard rod or a Watt's linkage.
use super::compliance::*;
use crate::jsm::*;
use crate::m3::*;
use crate::solver::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct AxleLink { pub name: Str, pub chassis: Vec3, pub axle: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SpringMount { pub chassis: Vec3, pub axle: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct AxleSprings { pub left: SpringMount, #[serde(default, skip_serializing_if = "Option::is_none")] pub right: Option<SpringMount> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct WattsLink { pub chassis: Vec3, pub bar: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Watts { pub pivot: Vec3, pub top: WattsLink, pub bottom: WattsLink }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxleSteering { pub kingpin_lower: Vec3, pub kingpin_upper: Vec3, pub arm: Vec3, pub drag_link: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct WheelGeometry { pub center: Vec3, pub spin_axis: Vec3, pub radius: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub width: Option<f64> }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct SolidAxleGeometry {
    pub wheel: WheelGeometry, pub links: Vec<AxleLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub springs: Option<AxleSprings>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub watts: Option<Watts>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub steering: Option<AxleSteering>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct AxleInputs { #[serde(default)] pub left: f64, #[serde(default)] pub right: f64, #[serde(default)] pub rack: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxleWheel { pub center: Vec3, pub spin_axis: Vec3, pub contact: Vec3 }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Sides<T> { pub left: T, pub right: T }
impl<T: Copy> Sides<T> { pub fn swap(self) -> Self { Sides { left: self.right, right: self.left } } pub fn at(self, left: bool) -> T { if left { self.left } else { self.right } } }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct AxleSteer { pub kingpin: Sides<[Vec3; 2]>, pub arm: Sides<Vec3>, pub drag: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BeamTwist { pub heave: f64, pub twist: f64, pub shear_center: Vec3 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxleState {
    pub inputs: AxleInputs, pub solve: SolveInfo, pub poses: Poses, pub left: AxleWheel, pub right: AxleWheel, pub links: Vec<AxleLink>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub spring_length: Option<Sides<f64>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bodies: Option<Sides<Str>>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub steer: Option<AxleSteer>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub twist: Option<BeamTwist>,
}
impl AxleState {
    pub fn wheel(&self, left: bool) -> &AxleWheel { if left { &self.left } else { &self.right } }
    /// The body a wheel turns with.
    pub fn wheel_pose(&self, left: bool) -> &Pose { self.poses.get(self.bodies.as_ref().map_or("axle", |b| if left { &b.left } else { &b.right })).unwrap() }
}
/// Anything whose two wheels move together: a solid axle or a twist beam.
pub trait TwoTravelAxle { fn solve(&self, i: AxleInputs, initial: Option<&Poses>) -> AxleState; }

#[derive(Clone, Debug)]
pub struct SolidAxle { pub geometry: SolidAxleGeometry, right_center: Vec3, spin_l: Vec3, spin_r: Vec3 }
struct Built { sys: System, refs: Vec<PointRef>, drag_at: Option<Vec3>, wl: PointRef, wr: PointRef }
impl SolidAxle {
    pub fn new(g: SolidAxleGeometry) -> Result<SolidAxle, String> {
        let spin_l = crate::fault::attempt(|| normalize(g.wheel.spin_axis))?;
        if g.links.is_empty() { return Err("A solid axle needs links to locate it".into()); }
        if let Some(w) = &g.watts {
            if dist(w.top.bar, w.bottom.bar) < 1e-6 { return Err("Degenerate geometry: the Watt's bar ends coincide".into()); }
            if dist(w.top.chassis, w.top.bar) < 1e-6 || dist(w.bottom.chassis, w.bottom.bar) < 1e-6 { return Err("Degenerate geometry: a Watt's link's ends coincide".into()); }
        }
        if let Some(st) = &g.steering {
            if dist(st.kingpin_lower, st.kingpin_upper) < 1e-6 { return Err("Degenerate geometry: the kingpin points coincide".into()); }
            if st.arm.x.abs() < 1e-6 { return Err("Degenerate geometry: the steering arm point is on the centerline (the cross tie rod has no length)".into()); }
            if dist(st.drag_link, st.arm) < 1e-6 { return Err("Degenerate geometry: the drag link ends coincide".into()); }
        }
        for l in &g.links { if dist(l.chassis, l.axle) < 1e-6 { return Err(format!("Degenerate geometry: {} link ends coincide", l.name)); } }
        if g.wheel.center.x.abs() < 1e-6 { return Err("Degenerate geometry: the wheel center is on the centerline".into()); }
        Ok(SolidAxle { right_center: mirror(g.wheel.center), spin_l, spin_r: mirror(spin_l), geometry: g })
    }
    pub fn design(&self) -> AxleState { self.solve(AxleInputs::default(), None) }
    pub fn compliance(&self, i: AxleInputs, stiff: &BushingStiffness) -> Option<Compliance> {
        let st = self.solve(i, None);
        if !st.solve.converged() { return None; }
        let mut bu = Vec::new();
        let b = self.build(i, Some(&mut bu));
        let r = compliance_of(&b.sys, &bu, &st.poses, stiff, st.left.contact, st.left.spin_axis, &[vec3(-1000.0, 0.0, 0.0), vec3(0.0, 0.0, -1000.0)], if self.geometry.steering.is_some() { "knL" } else { "axle" })?;
        Some(Compliance { lateral: r[0], braking: r[1] })
    }
    fn build(&self, i: AxleInputs, mut bushings: Option<&mut Vec<Bushing>>) -> Built {
        let g = &self.geometry;
        let mut sys = System::default();
        sys.body("chassis", ZERO, true, 100.0);
        sys.body("axle", mid(g.wheel.center, self.right_center), false, max(g.wheel.center.x.abs(), 1.0));
        let mut link = |sys: &mut System, name: Str, chassis: Vec3, body: &'static str, at: Vec3| {
            if let Some(b) = bushings.as_deref_mut() { b.push(Bushing { name, body: body.into(), p1: at, p2: None, along: Some(sub(at, chassis)) }); }
            else { let c = Joint::Distance(sys.attach("chassis", chassis), sys.attach(body, at), dist(chassis, at)); sys.add(name, c); }
        };
        let refs: Vec<PointRef> = g.links.iter().map(|l| sys.attach("axle", l.axle)).collect();
        for l in &g.links { link(&mut sys, format!("{} link", l.name).into(), l.chassis, "axle", l.axle); }
        if let Some(w) = &g.watts {
            sys.body("watts", w.pivot, false, max(dist(w.top.bar, w.bottom.bar) / 2.0, 1.0));
            sys.revolute("Watt's pivot", "axle", "watts", w.pivot, add(w.pivot, vec3(0.0, 0.0, 100.0)));
            link(&mut sys, "Watt's top link".into(), w.top.chassis, "watts", w.top.bar);
            link(&mut sys, "Watt's bottom link".into(), w.bottom.chassis, "watts", w.bottom.bar);
        }
        let mut drag_at = None;
        let (mut wl, mut wr) = ("axle", "axle");
        if let Some(st) = &g.steering {
            (wl, wr) = ("knL", "knR");
            let drag = add(st.drag_link, vec3(i.rack, 0.0, 0.0));
            drag_at = Some(drag);
            let (l0, l1) = (st.kingpin_lower, st.kingpin_upper); let (r0, r1) = (mirror(l0), mirror(l1));
            let size = max(dist(mid(l0, l1), g.wheel.center), 1.0);
            sys.body("knL", mid(l0, l1), false, size);
            sys.body("knR", mid(r0, r1), false, size);
            sys.revolute("left kingpin", "axle", "knL", l0, l1);
            sys.revolute("right kingpin", "axle", "knR", r0, r1);
            let c = Joint::Distance(sys.attach("knL", st.arm), sys.attach("knR", mirror(st.arm)), 2.0 * st.arm.x.abs()); sys.add("cross tie rod", c);
            let c = Joint::Distance(sys.attach("chassis", drag), sys.attach("knL", st.arm), dist(st.drag_link, st.arm)); sys.add("drag link", c);
        }
        let (wl, wr) = (sys.attach(wl, g.wheel.center), sys.attach(wr, self.right_center));
        sys.add("left travel", Joint::Height(wl, g.wheel.center.y + i.left));
        sys.add("right travel", Joint::Height(wr, self.right_center.y + i.right));
        Built { sys, refs, drag_at, wl, wr }
    }
}
impl TwoTravelAxle for SolidAxle {
    fn solve(&self, i: AxleInputs, initial: Option<&Poses>) -> AxleState {
        let g = &self.geometry;
        let b = self.build(i, None); let sys = &b.sys;
        let mut start = sys.poses_from(initial);
        start[0] = Pose { position: ZERO, rotation: IDENTITY };
        let (ps, solve) = sys.solve(start);
        let w = |r: &PointRef| ps[r.body].point(r.local);
        let wheel = |c: &PointRef, spin: Vec3| { let center = w(c); let spin_axis = normalize(mul_vec(&ps[c.body].rotation, spin)); AxleWheel { center, spin_axis, contact: contact_point(center, spin_axis, g.wheel.radius) } };
        let mut links: Vec<AxleLink> = g.links.iter().zip(&b.refs).map(|(l, a)| AxleLink { name: l.name.clone(), chassis: l.chassis, axle: w(a) }).collect();
        if let Some(wt) = &g.watts {
            let (top, bottom) = (w(&sys.attach("watts", wt.top.bar)), w(&sys.attach("watts", wt.bottom.bar)));
            links.push(AxleLink { name: "Watt's top link".into(), chassis: wt.top.chassis, axle: top });
            links.push(AxleLink { name: "Watt's bottom link".into(), chassis: wt.bottom.chassis, axle: bottom });
            links.push(AxleLink { name: "Watt's bar".into(), chassis: top, axle: bottom });
        }
        let steer = g.steering.as_ref().map(|st| {
            let on = |b: &str, p: Vec3| w(&sys.attach(b, p));
            AxleSteer {
                kingpin: Sides { left: [on("axle", st.kingpin_lower), on("axle", st.kingpin_upper)], right: [on("axle", mirror(st.kingpin_lower)), on("axle", mirror(st.kingpin_upper))] },
                arm: Sides { left: on("knL", st.arm), right: on("knR", mirror(st.arm)) }, drag: b.drag_at.unwrap(),
            }
        });
        let spring_length = g.springs.as_ref().map(|s| {
            let r = s.right.unwrap_or(SpringMount { chassis: mirror(s.left.chassis), axle: mirror(s.left.axle) });
            Sides { left: length(sub(w(&sys.attach("axle", s.left.axle)), s.left.chassis)), right: length(sub(w(&sys.attach("axle", r.axle)), r.chassis)) }
        });
        AxleState { inputs: i, solve, poses: sys.named(&ps), left: wheel(&b.wl, self.spin_l), right: wheel(&b.wr, self.spin_r), links, spring_length, bodies: g.steering.map(|_| Sides { left: "knL".into(), right: "knR".into() }), steer, twist: None }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct SideViewIC { pub y: f64, pub z: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxleCharacteristics {
    pub camber: Sides<f64>, pub toe: Sides<f64>, pub half_track: Sides<f64>, pub roll_center_height: Option<f64>, pub roll_center_x: Option<f64>, pub roll_steer: f64,
    #[serde(rename = "sideViewIC")] pub side_view_ic: Option<SideViewIC>, pub anti_angle_contact: f64, pub wind_up: f64, pub lateral_shift: f64,
}
/// How the axle beam turned between two states: roll, yaw, pitch.
fn rot_between(a: &AxleState, b: &AxleState) -> (f64, f64, f64) {
    let (r0, r1) = (a.poses.get("axle").unwrap().rotation, b.poses.get("axle").unwrap().rotation);
    let col = |r: &Mat3, j: usize| vec3(r[j], r[3 + j], r[6 + j]);
    let (x0, x1, z0, z1) = (col(&r0, 0), col(&r1, 0), col(&r0, 2), col(&r1, 2));
    (atan2(x1.y, x1.x) - atan2(x0.y, x0.x), atan2(-x1.z, x1.x) - atan2(-x0.z, x0.x), atan2(-z1.y, z1.z) - atan2(-z0.y, z0.z))
}
pub fn axle_characteristics(axle: &SolidAxle, s: &AxleState) -> AxleCharacteristics {
    let h = 1.0;
    let toe = |w: &AxleWheel, side: f64| toe_of(vec3(side * w.spin_axis.x, w.spin_axis.y, w.spin_axis.z));
    let ground_y = (s.left.contact.y + s.right.contact.y) / 2.0;
    let at = |l: f64, r: f64| axle.solve(AxleInputs { left: s.inputs.left + l, right: s.inputs.right + r, rack: s.inputs.rack }, Some(&s.poses));
    let (rp, rm) = (at(h, -h), at(-h, h));
    let (roll, yaw, _) = rot_between(&rm, &rp);
    let (c0, c1) = (mid(rm.left.center, rm.right.center), mid(rp.left.center, rp.right.center));
    let dc = sub(c1, c0);
    let rc = (roll.abs() > 1e-12).then(|| { let c = mid(c0, c1); (c.x - dc.y / roll, c.y + dc.x / roll) });
    let (hp, hm) = (at(h, h), at(-h, -h));
    let (_, _, pitch) = rot_between(&hm, &hp);
    let (hc0, hc1) = (mid(hm.left.center, hm.right.center), mid(hp.left.center, hp.right.center));
    let hdc = sub(hc1, hc0);
    let sv = (pitch.abs() > 1e-12).then(|| { let c = mid(hc0, hc1); SideViewIC { y: c.y - hdc.z / pitch, z: c.z + hdc.y / pitch } });
    let cp = s.left.contact;
    AxleCharacteristics {
        camber: Sides { left: camber_of(s.left.spin_axis), right: camber_of(s.right.spin_axis) }, toe: Sides { left: toe(&s.left, 1.0), right: toe(&s.right, -1.0) },
        half_track: Sides { left: s.left.contact.x.abs(), right: s.right.contact.x.abs() },
        roll_center_height: rc.map(|r| r.1 - ground_y), roll_center_x: rc.map(|r| r.0),
        roll_steer: if roll.abs() > 1e-12 { yaw / roll } else { 0.0 }, side_view_ic: sv,
        anti_angle_contact: sv.filter(|v| (cp.z - v.z).abs() > 1e-9).map_or(0.0, |v| atan((v.y - cp.y) / (cp.z - v.z))),
        wind_up: pitch / (PI / 180.0) / (2.0 * h), lateral_shift: hdc.x / (2.0 * h),
    }
}
pub fn mirrored_links(name: &str, chassis: Vec3, axle: Vec3) -> [AxleLink; 2] {
    [AxleLink { name: format!("{name} (left)").into(), chassis, axle }, AxleLink { name: format!("{name} (right)").into(), chassis: mirror(chassis), axle: mirror(axle) }]
}
