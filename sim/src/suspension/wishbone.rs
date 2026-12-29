//! A corner's suspension of any kind: its points, and where they go with travel and steering.
use super::characteristics::rad;
use super::compliance::*;
use super::custom::*;
use super::part_forces::*;
use super::solid_axle::*;
use super::steering::*;
use super::strength::PartLoad;
use super::twist_beam::*;
use crate::fault::attempt;
use crate::jsm::*;
use crate::m3::*;
use crate::solver::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;

#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum SuspensionKind { #[default] DoubleWishbone, Macpherson, Multilink, SingleArm, TwistBeam, Beam4, Beam3, BeamWatts, BeamLeaf, Rigid, Custom }
use SuspensionKind as K;
impl SuspensionKind {
    pub fn is_beam(self) -> bool { matches!(self, K::Beam4 | K::Beam3 | K::BeamWatts | K::BeamLeaf) }
    pub fn one_axle(self) -> bool { self.is_beam() || self == K::TwistBeam }
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ArmPoints { pub fwd: Vec3, pub aft: Vec3, pub out: Vec3, #[serde(default, skip_serializing_if = "Option::is_none")] pub out2: Option<Vec3> }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct TieRod { pub inner: Vec3, pub outer: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Steering { Rack, Arm { pivot1: Vec3, pivot2: Vec3 }, CenterLink(CenterLinkGeometry) }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rocker { pub pivot1: Vec3, pub pivot2: Vec3, pub pushrod_body: Str, pub pushrod_lower: Vec3, pub pushrod_upper: Vec3 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DamperMount { pub chassis: Vec3, pub arm: Str, pub arm_point: Vec3 }
/// A second spring, damper or both at the corner, on its own mounts.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SecondUnit {
    pub chassis: Vec3, pub arm: Str, pub arm_point: Vec3,
    /// Its spring: N/mm and mm; none: a damper alone.
    #[serde(default, skip_serializing_if = "Option::is_none")] pub spring_rate: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub free_length: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub damping: Option<crate::vehicle::vehicle::DamperSpec>,
    /// The corner's own spring's rate: how a load is shared between the two (for the parts' strength).
    #[serde(default, skip_serializing_if = "Option::is_none")] pub main_rate: Option<f64>,
}
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerGeometry {
    #[serde(default, skip_serializing_if = "Option::is_none")] pub kind: Option<SuspensionKind>,
    pub uca: ArmPoints, pub lca: ArmPoints, pub tie_rod: TieRod, pub wheel: WheelGeometry,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rack_axis: Option<Vec3>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub steering: Option<Steering>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub panhard: Option<SpringMount>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub steered_axle: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub custom: Option<CustomLinkage>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub rocker: Option<Rocker>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub damper: Option<DamperMount>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub second: Option<SecondUnit>,
}
impl CornerGeometry { pub fn kind(&self) -> SuspensionKind { self.kind.unwrap_or_default() } }
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TravelDriver { #[default] WheelCenter, ContactPatch, LowerArmAngle }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", default)]
pub struct CornerInputs { pub travel: f64, pub arm_angle: f64, pub rack: f64, pub driver: TravelDriver }
/// The wheel's travel and the rack.
pub fn at(travel: f64, rack: f64) -> CornerInputs { CornerInputs { travel, rack, ..Default::default() } }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct Twist { pub w: Vec3, pub v: Vec3 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct CustomJointAt { pub id: Str, pub kind: CustomJointKind, pub name: Str, pub a: Str, pub b: Str, pub pts: Vec<Vec3> }
macro_rules! corner_points { ($($need:ident)*; $($opt:ident)*) => {
    #[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
    #[serde(rename_all = "camelCase")]
    pub struct CornerPoints {
        $(pub $need: Vec3,)*
        $(#[serde(default, skip_serializing_if = "Option::is_none")] pub $opt: Option<Vec3>,)*
        #[serde(default, skip_serializing_if = "Option::is_none")] pub travel_twist: Option<Twist>,
        #[serde(default, skip_serializing_if = "Option::is_none")] pub custom_joints: Option<Vec<CustomJointAt>>,
        #[serde(default, skip_serializing_if = "Option::is_none")] pub watts_links: Option<Vec<[Vec3; 2]>>,
        #[serde(default, skip_serializing_if = "Option::is_none")] pub cross_tie_rod: Option<[Vec3; 2]>,
        #[serde(default, skip_serializing_if = "Option::is_none")] pub axle_ends: Option<[Vec3; 2]>,
    }
    impl CornerPoints {
        /// A point by its name in the app ("ucaOut").
        pub fn by_name(&self, name: &str) -> Option<Vec3> {
            let snake: String = name.chars().flat_map(|c| c.is_ascii_uppercase().then_some('_').into_iter().chain([c.to_ascii_lowercase()])).collect();
            $(if snake == stringify!($need) { return Some(self.$need); })*
            $(if snake == stringify!($opt) { return self.$opt; })*
            None
        }
        fn mirrored(mut self) -> Self {
            $(self.$need = mirror(self.$need);)*
            $(self.$opt = self.$opt.map(mirror);)*
            self.watts_links = self.watts_links.map(|l| l.into_iter().map(|p| p.map(mirror)).collect());
            self.cross_tie_rod = self.cross_tie_rod.map(|p| p.map(mirror)); self.axle_ends = self.axle_ends.map(|p| p.map(mirror));
            self
        }
    }
} }
corner_points! { uca_fwd uca_aft uca_out lca_fwd lca_aft lca_out tr_inner tr_outer wheel_center contact steer_lower steer_upper;
    damper_chassis damper_arm second_chassis second_arm uca_out2 lca_out2 strut_top pitman_end idler_pivot1 idler_pivot2 idler_end axis_a axis_b strut_lower steer_pivot1 steer_pivot2 panhard_chassis panhard_axle axle_right leaf_eye leaf_shackle rocker_pivot1 rocker_pivot2 pushrod_lower pushrod_upper }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerState {
    pub kind: SuspensionKind,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub axle: Option<Box<OnAxle>>,
    pub inputs: CornerInputs, pub solve: SolveInfo, pub poses: Poses, pub points: CornerPoints, pub spin_axis: Vec3,
}
/// The whole axle a corner is one side of.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct OnAxle { pub state: AxleState, pub chars: AxleCharacteristics }
impl CornerState { pub fn spring_length(&self) -> Option<f64> { self.points.damper_chassis.zip(self.points.damper_arm).map(|(c, a)| dist(c, a)) }
    pub fn second_length(&self) -> Option<f64> { self.points.second_chassis.zip(self.points.second_arm).map(|(c, a)| dist(c, a)) } }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PartStrength { pub part: Str, pub multiple: f64, pub dir: Vec3, pub at: Option<Vec3> }
/// The wheel's spin axis from its camber and toe (rad).
pub fn spin_axis_from(camber: f64, toe: f64) -> Vec3 { vec3(cos(camber) * cos(toe), -sin(camber), cos(camber) * sin(toe)) }
fn centroid(pts: &[Vec3]) -> Vec3 { scale(pts[1..].iter().fold(pts[0], |a, &b| add(a, b)), 1.0 / pts.len() as f64) }
fn mirror_state(mut s: CornerState) -> CornerState {
    s.points = s.points.mirrored();
    for (_, p) in &mut s.poses.0 { let r = p.rotation; *p = Pose { position: mirror(p.position), rotation: [r[0], -r[1], -r[2], -r[3], r[4], r[5], -r[6], r[7], r[8]] }; }
    s.spin_axis = mirror(s.spin_axis);
    s
}
fn mirror_axle(mut c: AxleCharacteristics) -> AxleCharacteristics { c.camber = c.camber.swap(); c.toe = c.toe.swap(); c.half_track = c.half_track.swap(); c.roll_center_x = c.roll_center_x.map(|x| -x); c }

#[derive(Clone, Copy, Debug)]
struct Refs { uca_out: PointRef, lca_out: PointRef, tr_inner: PointRef, tr_outer: PointRef, wheel_center: PointRef, damper_arm: Option<PointRef>, strut_lower: Option<PointRef>, uca_out2: Option<PointRef>, lca_out2: Option<PointRef>, pushrod: Option<(PointRef, PointRef)> }
pub type Ratings = ByPart<f64>;
/// The loads on every part for a force at the tire, from the joints' forces under three unit forces.
#[derive(Clone, Debug)]
pub struct PartLoadBasis { all: Vec<Vec<JointForce>>, state: CornerState }

#[derive(Debug)]
pub struct Corner {
    pub geometry: CornerGeometry, pub rack_axis: Vec3, pub kind: SuspensionKind, pub bodies: Vec<Str>, spin: Vec3,
    pub solid_axle: Option<SolidAxle>, pub twist_beam: Option<TwistBeam>,
    design: OnceLock<CornerState>, ratings: OnceLock<Option<Ratings>>, load_ratings: OnceLock<Option<Ratings>>,
}
#[derive(Default)]
struct BuildFor<'a> { bushings: Option<&'a mut Vec<Bushing>>, spring_held: Option<f64> }

impl Corner {
    pub fn new(geometry: CornerGeometry) -> Result<Corner, String> {
        let g = &geometry;
        let (rack_axis, spin) = attempt(|| (normalize(g.rack_axis.unwrap_or(X_AXIS)), normalize(g.wheel.spin_axis)))?;
        let kind = g.kind();
        let same = |a: Vec3, b: Vec3| dist(a, b) < 1e-6;
        let bad = |what: &str| Err::<Corner, String>(format!("Degenerate geometry: {what} coincide"));
        let mut c = Corner { rack_axis, spin, kind, bodies: vec!["upright".into()], solid_axle: None, twist_beam: None, design: OnceLock::new(), ratings: OnceLock::new(), load_ratings: OnceLock::new(), geometry: geometry.clone() };
        if kind.is_beam() { c.solid_axle = Some(SolidAxle::new(solid_axle_of(g)?)?); return Ok(c); }
        if kind == K::Custom {
            let Some(l) = &g.custom else { return Err("Custom linkage: no bodies or joints given".into()) };
            if let Some(p) = l.problems().first() { return Err(format!("Custom linkage: {p}")); }
            if g.rocker.is_some() { return Err("Custom linkage: build the rocker into the linkage instead (no separate pushrod and rocker layout here)".into()); }
            c.bodies = l.moving_bodies();
            return Ok(c);
        }
        match &g.steering {
            Some(Steering::Arm { pivot1, pivot2 }) if same(*pivot1, *pivot2) => return bad("steering arm pivot axis points"),
            Some(Steering::CenterLink(s)) => {
                if same(s.pivot1, s.pivot2) { return bad("the pitman arm pivot axis points"); }
                if same(s.idler_pivot1, s.idler_pivot2) { return bad("the idler arm pivot axis points"); }
                if same(s.pitman_end, s.idler_end) { return bad("the center link ends"); }
            }
            _ => {}
        }
        if let Some(rk) = &g.rocker {
            if matches!(kind, K::Macpherson | K::Rigid) { return Err("A pushrod and rocker needs an arm or knuckle to push from (not a MacPherson strut or a rigid corner)".into()); }
            if same(rk.pivot1, rk.pivot2) { return bad("rocker pivot axis points"); }
            if same(rk.pushrod_lower, rk.pushrod_upper) { return bad("pushrod ends"); }
        }
        c.bodies = match kind { K::DoubleWishbone => vec!["uca".into(), "lca".into(), "upright".into()], K::Macpherson | K::SingleArm => vec!["lca".into(), "upright".into()], _ => c.bodies };
        if kind == K::TwistBeam {
            c.twist_beam = Some(TwistBeam::new(twist_beam_of(g))?);
            return if same(g.lca.fwd, g.lca.aft) { bad("the arm bushing and the beam shear center") } else { Ok(c) };
        }
        let tie = ("tie rod", g.tie_rod.inner, g.tie_rod.outer);
        let kingpin = ("kingpin top and bottom", g.uca.out, g.lca.out);
        let mut pairs: Vec<(String, Vec3, Vec3)> = Vec::new();
        let mut put = |l: (&str, Vec3, Vec3)| pairs.push((l.0.into(), l.1, l.2));
        match kind {
            K::SingleArm => { put(("arm pivots", g.lca.fwd, g.lca.aft)); put(kingpin); put(tie); }
            K::Rigid => { put(kingpin); put(tie); }
            _ => {
                put(tie); put(("LCA pivots", g.lca.fwd, g.lca.aft));
                if kind == K::DoubleWishbone { put(("UCA pivots", g.uca.fwd, g.uca.aft)); put(("ball joints", g.uca.out, g.lca.out)); }
                if kind == K::Macpherson {
                    let Some(d) = &g.damper else { return Err("MacPherson strut: the strut (damper) top mount and lower point are missing".into()) };
                    put(("strut points", d.chassis, d.arm_point)); put(("lower ball joint and strut top", g.lca.out, d.chassis));
                }
                if kind == K::Multilink { for l in multi_links(g) { put((&format!("{} link ends", l.0), l.1, l.2)); } put(("upper links", g.uca.fwd, g.uca.aft)); }
            }
        }
        if let Some(u) = g.second.as_ref().filter(|_| kind != K::Rigid) { pairs.push(("second spring / damper mounts".into(), u.chassis, u.arm_point)); }
        for (label, a, b) in &pairs { if same(*a, *b) { return bad(label); } }
        Ok(c)
    }
    fn origin(&self, body: &str) -> Vec3 {
        let g = &self.geometry;
        if let (K::Custom, Some(c)) = (self.kind, &g.custom) { return c.origin(body, g.wheel.center); }
        if let ("rocker", Some(r)) = (body, &g.rocker) { let mut p = vec![r.pivot1, r.pivot2, r.pushrod_upper]; p.extend(g.damper.as_ref().map(|d| d.arm_point)); return centroid(&p); }
        match (body, self.kind) {
            ("uca", _) => centroid(&[g.uca.fwd, g.uca.aft, g.uca.out]),
            ("lca", _) => centroid(&[g.lca.fwd, g.lca.aft, g.lca.out]),
            (_, K::Macpherson) => centroid(&[g.lca.out, g.damper.as_ref().unwrap().arm_point, g.tie_rod.outer, g.wheel.center]),
            (_, K::Multilink) => centroid(&[g.uca.out, g.uca.out2.unwrap_or(g.uca.out), g.lca.out, g.lca.out2.unwrap_or(g.lca.out), g.tie_rod.outer, g.wheel.center]),
            (_, K::TwistBeam) => centroid(&[g.lca.fwd, g.lca.out, g.wheel.center]),
            _ => centroid(&[g.uca.out, g.lca.out, g.tie_rod.outer, g.wheel.center]),
        }
    }
    pub fn mount_body<'a>(&self, body: &'a str) -> &'a str {
        if body == "rocker" { return if self.geometry.rocker.is_some() { "rocker" } else { "upright" }; }
        if self.bodies.iter().any(|b| b == body) { body } else { "upright" }
    }
    /// The corner's second spring or damper (a corner without suspension has none).
    pub fn second(&self) -> Option<&SecondUnit> { self.geometry.second.as_ref().filter(|_| self.kind != K::Rigid) }
    /// Where a point of a body (given at design) is in a state.
    pub fn point_on(&self, s: &CornerState, body: &str, p: Vec3) -> Vec3 { let b = self.mount_body(body); s.poses.get(b).unwrap().point(sub(p, self.origin(b))) }
    pub fn design_point_of(&self, s: &CornerState, body: &str, world: Vec3) -> Vec3 {
        let b = self.mount_body(body); let p = s.poses.get(b).unwrap();
        add(self.origin(b), mul_vec(&transpose(&p.rotation), sub(world, p.position)))
    }
    pub fn design(&self) -> &CornerState { self.design.get_or_init(|| self.solve(&CornerInputs::default(), None)) }
    pub fn solve(&self, inputs: &CornerInputs, initial: Option<&Poses>) -> CornerState { self.solve_as(inputs, initial, false) }
    fn solve_as(&self, inputs: &CornerInputs, initial: Option<&Poses>, internal: bool) -> CornerState {
        let mut full = *inputs;
        if self.kind == K::Custom && full.driver == TravelDriver::LowerArmAngle { full.driver = TravelDriver::WheelCenter; }
        if let Some(ax) = &self.solid_axle { let st = ax.solve(AxleInputs { left: full.travel, right: full.travel, rack: full.rack }, initial); return self.beam_corner(ax, &st, true, full); }
        let g = &self.geometry;
        let (sys, refs) = self.build(&full, BuildFor::default());
        let mut start = sys.poses_from(initial);
        start[0] = Pose { position: sys.bodies[0].origin, rotation: IDENTITY };
        let o = sys.bodies[1].origin;
        start[1] = match &g.steering {
            Some(Steering::Arm { pivot1, pivot2 }) => { let r = from_axis_angle(normalize(sub(*pivot2, *pivot1)), (full.rack * PI) / 180.0); Pose { position: add(*pivot1, mul_vec(&r, sub(o, *pivot1))), rotation: r } }
            Some(Steering::CenterLink(s)) => match center_link_pose(s, full.rack) { Some((r, a, a0)) => Pose { position: add(a, mul_vec(&r, sub(o, a0))), rotation: r }, None => Pose { position: o, rotation: IDENTITY } },
            _ => Pose { position: add(o, scale(self.rack_axis, full.rack)), rotation: IDENTITY },
        };
        if self.kind == K::Rigid {
            let up = vec3(0.0, full.travel, 0.0);
            let k = sys.find("carrier");
            start[k] = Pose { position: add(sys.bodies[k].origin, up), rotation: IDENTITY };
            start[1].position = add(start[1].position, up);
        }
        let (ps, solve) = sys.solve(start);
        let w = |r: &PointRef| ps[r.body].point(r.local);
        let up = sys.find("upright");
        let spin_axis = normalize(mul_vec(&ps[up].rotation, self.spin));
        let wheel_center = w(&refs.wheel_center);
        let (uca_out, lca_out) = (w(&refs.uca_out), w(&refs.lca_out));
        let mut p = CornerPoints {
            uca_fwd: g.uca.fwd, uca_aft: g.uca.aft, uca_out, lca_fwd: g.lca.fwd, lca_aft: g.lca.aft, lca_out, tr_inner: w(&refs.tr_inner), tr_outer: w(&refs.tr_outer),
            wheel_center, contact: contact_point(wheel_center, spin_axis, g.wheel.radius), steer_lower: lca_out, steer_upper: uca_out, ..Default::default()
        };
        match self.kind {
            K::Macpherson => { let top = g.damper.as_ref().unwrap().chassis; p.strut_top = Some(top); p.strut_lower = refs.strut_lower.map(|r| w(&r)); p.steer_upper = top; }
            K::TwistBeam => { p.steer_lower = p.contact; p.steer_upper = add(wheel_center, scale(Y_AXIS, 100.0)); p.lca_aft = ps[up].point(sub(g.lca.aft, self.origin("upright"))); }
            K::Multilink => {
                let (u2, l2) = (w(&refs.uca_out2.unwrap()), w(&refs.lca_out2.unwrap()));
                p.uca_out2 = Some(u2); p.lca_out2 = Some(l2);
                p.steer_upper = virtual_pivot(g.uca.fwd, uca_out, g.uca.aft, u2); p.steer_lower = virtual_pivot(g.lca.fwd, lca_out, g.lca.aft, l2);
            }
            _ => {}
        }
        if let (Some(r), Some(d)) = (&refs.damper_arm, &g.damper) { p.damper_chassis = Some(d.chassis); p.damper_arm = Some(w(r)); }
        match &g.steering {
            Some(Steering::Arm { pivot1, pivot2 }) => { p.steer_pivot1 = Some(*pivot1); p.steer_pivot2 = Some(*pivot2); }
            Some(Steering::CenterLink(s)) => {
                let on = |x: Vec3| Some(ps[1].point(sub(x, o)));
                p.steer_pivot1 = Some(s.pivot1); p.steer_pivot2 = Some(s.pivot2); p.pitman_end = on(s.pitman_end); p.idler_end = on(s.idler_end); p.idler_pivot1 = Some(s.idler_pivot1); p.idler_pivot2 = Some(s.idler_pivot2);
            }
            _ => {}
        }
        if let (Some(r), Some((lo, hi))) = (&g.rocker, &refs.pushrod) { p.rocker_pivot1 = Some(r.pivot1); p.rocker_pivot2 = Some(r.pivot2); p.pushrod_lower = Some(w(lo)); p.pushrod_upper = Some(w(hi)); }
        let poses = sys.named(&ps);
        if let Some(u) = self.second() { let b = self.mount_body(&u.arm); p.second_chassis = Some(u.chassis); p.second_arm = poses.get(b).map(|q| q.point(sub(u.arm_point, self.origin(b)))); }
        if self.kind == K::Custom && !internal { self.custom_axes(&full, &poses, &mut p, &sys, &ps); }
        CornerState { kind: self.kind, axle: None, inputs: full, solve, poses, points: p, spin_axis }
    }
    /// The axes a custom linkage moves and steers about, from small moves.
    fn custom_axes(&self, full: &CornerInputs, poses: &Poses, p: &mut CornerPoints, sys: &System, ps: &[Pose]) {
        let c = self.geometry.custom.as_ref().unwrap();
        let moved = |f: &dyn Fn(f64) -> CornerInputs| {
            let (a, b) = (self.solve_as(&f(-1.0), Some(poses), true), self.solve_as(&f(1.0), Some(poses), true));
            if a.solve.converged() && b.solve.converged() { screw_between(a.poses.get("upright").unwrap(), b.poses.get("upright").unwrap()) } else { None }
        };
        if let Some((point, dir, w, v)) = moved(&|s| CornerInputs { travel: full.travel + 0.25 * s, ..*full }) { p.axis_a = Some(point); p.axis_b = Some(add(point, scale(dir, 1000.0))); p.travel_twist = Some(Twist { w, v }); }
        let wc = p.wheel_center;
        match moved(&|s| CornerInputs { rack: full.rack + 0.1 * s, ..*full }) {
            Some((point, dir, ..)) if dir.y.abs() > 0.2 => { let at = |y: f64| add(point, scale(dir, (y - point.y) / dir.y)); p.steer_lower = at(p.contact.y); p.steer_upper = at(wc.y + 150.0); }
            _ => { p.steer_lower = p.contact; p.steer_upper = add(wc, scale(Y_AXIS, 150.0)); }
        }
        p.custom_joints = Some(c.joints.iter().map(|j| {
            let on = |b: &str, q: Vec3| { let r = sys.attach(b, q); ps[r.body].point(r.local) };
            let mover: &str = if j.b == "chassis" || j.b == "rack" { &j.a } else { &j.b };
            let q = j.q.unwrap_or(j.p);
            let pts = match j.kind { CustomJointKind::Rod => vec![on(&j.a, j.p), on(&j.b, q)], CustomJointKind::Ball => vec![on(mover, j.p)], _ => vec![on(mover, j.p), on(mover, q)] };
            CustomJointAt { id: j.id.clone(), kind: j.kind, name: j.name.clone(), a: j.a.clone(), b: j.b.clone(), pts }
        }).collect());
    }
    /// Both wheels of a solid axle or a twist beam.
    pub fn solve_axle(&self, i: AxleInputs, initial: Option<&Poses>) -> Result<(CornerState, CornerState, AxleState), String> {
        let side = |left: bool| at(if left { i.left } else { i.right }, i.rack);
        if let Some(ax) = &self.solid_axle { let st = ax.solve(i, initial); return Ok((self.beam_corner(ax, &st, true, side(true)), self.beam_corner(ax, &st, false, side(false)), st)); }
        if let Some(t) = &self.twist_beam { let st = t.solve(i, None); return Ok((self.twist_corner(&st, true, side(true)), self.twist_corner(&st, false, side(false)), st)); }
        Err("Only a solid axle or a twist beam has one axle for both wheels".into())
    }
    fn beam_corner(&self, ax: &SolidAxle, st: &AxleState, left: bool, full: CornerInputs) -> CornerState {
        let g = &self.geometry;
        let own = if left { "left" } else { "right" };
        let find = |n: &str| st.links.iter().find(|l| l.name == n);
        let lower = find(&format!("lower ({own})")); let upper = find(&format!("upper ({own})")).or_else(|| find("upper (center)")); let pan = find("Panhard rod");
        let (w, other) = (st.wheel(left), st.wheel(!left));
        let c0 = vec3(0.0, g.wheel.center.y, g.wheel.center.z);
        let axle = *st.poses.get("axle").unwrap();
        let on = |q: Vec3| add(axle.position, mul_vec(&axle.rotation, sub(q, c0)));
        let mq = |q: Vec3| if left { q } else { mirror(q) };
        let mut p = CornerPoints {
            uca_fwd: upper.map_or(mq(g.uca.fwd), |l| l.chassis), uca_aft: upper.map_or(mq(g.uca.fwd), |l| l.chassis), uca_out: upper.map_or_else(|| on(mq(g.uca.out)), |l| l.axle),
            lca_fwd: lower.map_or(mq(g.lca.fwd), |l| l.chassis), lca_aft: lower.map_or(mq(g.lca.fwd), |l| l.chassis), lca_out: lower.map_or_else(|| on(mq(g.lca.out)), |l| l.axle),
            tr_inner: mq(g.tie_rod.inner), tr_outer: mq(g.tie_rod.outer), wheel_center: w.center, contact: w.contact, steer_lower: w.contact, steer_upper: add(w.center, scale(Y_AXIS, 100.0)),
            panhard_chassis: pan.map(|l| l.chassis), panhard_axle: pan.map(|l| l.axle), axle_right: Some(other.center), axle_ends: Some([on(mq(g.wheel.center)), on(mq(mirror(g.wheel.center)))]), ..Default::default()
        };
        if self.kind == K::BeamLeaf { let eye = mq(g.lca.fwd); p.lca_fwd = eye; p.lca_aft = eye; p.leaf_eye = Some(eye); p.leaf_shackle = Some(mq(g.lca.aft)); }
        let watts: Vec<[Vec3; 2]> = st.links.iter().filter(|l| l.name.starts_with("Watt's")).map(|l| [l.chassis, l.axle]).collect();
        if !watts.is_empty() { p.watts_links = Some(watts); }
        if let Some(s) = &st.steer {
            [p.steer_lower, p.steer_upper] = s.kingpin.at(left);
            p.tr_inner = if left { s.drag } else { s.arm.left }; p.tr_outer = if left { s.arm.left } else { s.arm.right };
            p.cross_tie_rod = Some(if left { [s.arm.left, s.arm.right] } else { [s.arm.right, s.arm.left] });
        }
        if let (Some(s), Some(_)) = (&ax.geometry.springs, &st.spring_length) { p.damper_chassis = Some(mq(s.left.chassis)); p.damper_arm = Some(on(mq(s.left.axle))); }
        if let Some(u) = self.second() { p.second_chassis = Some(mq(u.chassis)); p.second_arm = Some(on(mq(u.arm_point))); }
        let mut poses = st.poses.clone();
        poses.set("upright", Pose { position: on(mq(self.origin("upright"))), rotation: axle.rotation });
        let chars = attempt(|| axle_characteristics(ax, st)).ok();
        let s = CornerState { kind: self.kind, inputs: full, solve: st.solve, poses, points: p, spin_axis: w.spin_axis, axle: chars.map(|c| Box::new(OnAxle { state: st.clone(), chars: if left { c } else { mirror_axle(c) } })) };
        if left { s } else { mirror_state(s) }
    }
    fn twist_corner(&self, st: &AxleState, left: bool, full: CornerInputs) -> CornerState {
        let g = &self.geometry;
        let (arm, other_arm) = (*st.wheel_pose(left), *st.wheel_pose(!left));
        let mq = |q: Vec3| if left { q } else { mirror(q) };
        let (w, other) = (st.wheel(left), st.wheel(!left));
        let sc = st.twist.map_or(vec3(0.0, g.lca.aft.y, g.lca.aft.z), |t| t.shear_center);
        let beam_at = vec3(g.lca.out.x, g.lca.aft.y, g.lca.aft.z);
        let p = CornerPoints {
            uca_fwd: mq(g.uca.fwd), uca_aft: mq(g.uca.aft), uca_out: arm.point(mq(g.uca.out)), lca_fwd: mq(g.lca.fwd), lca_aft: sc, lca_out: arm.point(mq(g.lca.out)),
            tr_inner: mq(g.tie_rod.inner), tr_outer: arm.point(mq(g.tie_rod.outer)), wheel_center: w.center, contact: w.contact, steer_lower: w.contact, steer_upper: add(w.center, scale(Y_AXIS, 100.0)),
            axle_right: Some(other.center), axle_ends: Some([arm.point(mq(beam_at)), other_arm.point(mq(mirror(beam_at)))]),
            damper_chassis: g.damper.as_ref().map(|d| mq(d.chassis)), damper_arm: g.damper.as_ref().map(|d| arm.point(mq(d.arm_point))),
            second_chassis: g.second.as_ref().map(|u| mq(u.chassis)), second_arm: g.second.as_ref().map(|u| arm.point(mq(u.arm_point))), ..Default::default()
        };
        let mut poses = st.poses.clone();
        poses.set("upright", Pose { position: arm.point(mq(self.origin("upright"))), rotation: arm.rotation });
        let s = CornerState { kind: self.kind, axle: None, inputs: full, solve: st.solve, poses, points: p, spin_axis: w.spin_axis };
        if left { s } else { mirror_state(s) }
    }
    /// Several positions, each starting from its neighbour nearer the middle.
    pub fn sweep(&self, values: &[f64], make: impl Fn(f64) -> CornerInputs) -> Vec<CornerState> {
        let mut order: Vec<usize> = (0..values.len()).collect();
        order.sort_by(|&a, &b| values[a].partial_cmp(&values[b]).unwrap_or(std::cmp::Ordering::Equal));
        let mut start = 0;
        for (k, &i) in order.iter().enumerate() { if values[i].abs() < values[order[start]].abs() { start = k; } }
        let mut out: Vec<Option<CornerState>> = vec![None; values.len()];
        out[order[start]] = Some(self.solve(&make(values[order[start]]), None));
        for k in start + 1..order.len() { let s = self.solve(&make(values[order[k]]), out[order[k - 1]].as_ref().map(|s| &s.poses)); out[order[k]] = Some(s); }
        for k in (0..start).rev() { let s = self.solve(&make(values[order[k]]), out[order[k + 1]].as_ref().map(|s| &s.poses)); out[order[k]] = Some(s); }
        out.into_iter().map(|s| s.unwrap()).collect()
    }
    /// The wheel's turn on the bushings under 1000 N sideways and 1000 N of braking.
    pub fn compliance(&self, s: &CornerState, stiff: &BushingStiffness) -> Option<Compliance> {
        if let Some(ax) = &self.solid_axle { return ax.compliance(AxleInputs { left: s.inputs.travel, right: s.inputs.travel, rack: s.inputs.rack }, stiff); }
        if self.kind == K::Rigid { return None; }
        let mut bu = Vec::new();
        let (sys, _) = self.build(&s.inputs, BuildFor { bushings: Some(&mut bu), spring_held: None });
        let r = compliance_of(&sys, &bu, &s.poses, stiff, s.points.contact, s.spin_axis, &[vec3(-1000.0, 0.0, 0.0), vec3(0.0, 0.0, -1000.0)], "upright")?;
        Some(Compliance { lateral: r[0], braking: r[1] })
    }
    fn part_joints(&self, s: &CornerState, forces: &[Vec3]) -> Option<Vec<Vec<JointForce>>> {
        if self.solid_axle.is_some() || self.kind == K::TwistBeam { return None; }
        attempt(|| {
            let (sys, _) = self.build(&s.inputs, BuildFor { bushings: None, spring_held: s.spring_length() });
            let mut out = joint_forces(&sys, &s.poses, "upright", s.points.contact, forces)?;
            self.share_with_second(&sys, s, &mut out);
            Some(out)
        }).ok().flatten()
    }
    /// A load on two springs: each takes its share by its rate and its leverage on the wheel, and pushes on its own mounts.
    fn share_with_second(&self, sys: &System, s: &CornerState, all: &mut [Vec<JointForce>]) {
        let Some(u) = self.second() else { return };
        let (Some(k2), Some(k1), Some(ch), Some(at)) = (u.spring_rate, u.main_rate, s.points.second_chassis, s.points.second_arm) else { return };
        if !(k1 > 0.0 && k2 > 0.0) { return; }
        // What the second spring pushing with 1 N does to every joint: the main one then carries less.
        let Some(push) = joint_forces(sys, &s.poses, self.mount_body(&u.arm), at, &[normalize(sub(at, ch))]).and_then(|v| v.into_iter().next()) else { return };
        let Some(m) = push.iter().position(|j| j.name == "spring / damper") else { return };
        let (r, x) = (k2 / k1, -push[m].l[0]);
        for js in all.iter_mut() {
            let n2 = r * x * js[m].l[0] / (1.0 + r * x * x);
            for (j, p) in js.iter_mut().zip(&push) { for i in 0..5 { j.l[i] += n2 * p.l[i]; } }
            js.push(JointForce { name: SECOND.into(), l: [n2, 0.0, 0.0, 0.0, 0.0], n: 1 });
        }
    }
    fn parts(&self, j: &JointForce) -> Vec<PartForce> {
        let g = &self.geometry;
        let kind = g.custom.as_ref().and_then(|c| c.joints.iter().rev().find(|q| q.name == j.name)).map(|q| q.kind);
        let axis = if kind.is_some() { None } else { match &*j.name { "UCA pivot" => Some(sub(g.uca.aft, g.uca.fwd)), "LCA pivot" | "arm pivot" => Some(sub(g.lca.aft, g.lca.fwd)), _ => None } };
        parts_of(j, &PartsOf { strut: self.kind == K::Macpherson, kind, axis, ends: Some(self.arm_ends()) })
    }
    pub fn part_forces(&self, s: &CornerState, forces: &[Vec3]) -> Option<Vec<Vec<PartForce>>> { attempt(|| self.part_joints(s, forces).map(|all| all.iter().map(|js| js.iter().flat_map(|j| self.parts(j)).collect()).collect())).ok().flatten() }
    pub fn part_loads(&self, s: &CornerState, forces: &[Vec3]) -> Option<Vec<Vec<PartLoad>>> { Some(self.part_joints(s, forces)?.iter().map(|js| self.loads(s, js)).collect()) }
    pub fn part_load_basis(&self, s: &CornerState) -> Option<PartLoadBasis> { Some(PartLoadBasis { all: self.part_joints(s, &[X_AXIS, Y_AXIS, Z_AXIS])?, state: s.clone() }) }
    pub fn loads_from(&self, b: &PartLoadBasis, f: Vec3) -> Vec<PartLoad> {
        let js: Vec<JointForce> = b.all[0].iter().zip(&b.all[1]).zip(&b.all[2]).map(|((a, q), c)| JointForce { name: a.name.clone(), n: a.n, l: std::array::from_fn(|k| f.x * a.l[k] + f.y * q.l[k] + f.z * c.l[k]) }).collect();
        self.loads(&b.state, &js)
    }
    fn loads(&self, s: &CornerState, js: &[JointForce]) -> Vec<PartLoad> {
        let (p, g) = (&s.points, &self.geometry);
        let strut = self.kind == K::Macpherson;
        // What pushes on the arms between their ends: the coilover and the pushrod.
        let damper_body = g.damper.as_ref().map(|d| self.mount_body(&d.arm)); let second_body = self.second().map(|u| self.mount_body(&u.arm));
        let pushrod_body = g.rocker.as_ref().map(|r| self.mount_body(if r.pushrod_body == "rocker" { "lca" } else { &r.pushrod_body }));
        let mut mounts: [Vec<LegMount>; 2] = [vec![], vec![]];
        let mut put = |body: Option<&str>, what: &'static str, at: Option<Vec3>, to: Option<Vec3>, j: &JointForce| {
            let k = match body { Some("uca") => 0, Some("lca") => 1, _ => return };
            if let (Some(at), Some(to)) = (at, to) { mounts[k].push(LegMount { what, at, f: scale(normalize(sub(to, at)), j.link()) }); }
        };
        for j in js {
            if j.name == "spring / damper" { put(damper_body, if strut { "strut" } else { "coilover" }, p.damper_arm, p.damper_chassis, j); }
            else if j.name == SECOND { put(second_body, "second spring", p.second_arm, p.second_chassis, j); }
            else if j.name == "pushrod" { put(pushrod_body, "pushrod", p.pushrod_lower, p.pushrod_upper, j); }
        }
        let steer_axis = match p.strut_top { Some(t) if strut => sub(t, p.lca_out), _ => sub(p.uca_out, p.lca_out) };
        let ends = |a: Str, b: Str, n: f64, out: &mut Vec<PartLoad>| for part in [a, b] { out.push(PartLoad::Joint { part, radial: n.abs(), axial: 0.0 }); };
        let arm = |j: &JointForce, body: usize, names: [Str; 4], fwd: Vec3, aft: Vec3, apex: Vec3, out: &mut Vec<PartLoad>| {
            let (h1, h2, axis) = hinge_forces(j, fwd, aft);
            let mut on: [Vec<LegMount>; 2] = [vec![], vec![]];
            for m in &mounts[body] { on[nearer_leg(m.at, [fwd, aft], apex)].push(*m); }
            let [l1, l2, p1, p2] = names;
            out.push(leg_load(l1, h1, fwd, apex, &on[0])); out.push(leg_load(l2, h2, aft, apex, &on[1]));
            out.push(joint_load(p1, scale(h1, -1.0), axis)); out.push(joint_load(p2, scale(h2, -1.0), axis));
        };
        let mut out = Vec::with_capacity(16);
        for j in js {
            if g.custom.as_ref().is_some_and(|c| c.joints.iter().any(|q| q.name == j.name)) { out.extend(self.parts(j).into_iter().map(|q| PartLoad::Other { part: q.part, force: q.force })); continue; }
            let l = vec3(j.l[0], j.l[1], j.l[2]);
            match &*j.name {
                "UCA pivot" => arm(j, 0, ["upper arm, front leg".into(), "upper arm, rear leg".into(), "upper arm, front pivot".into(), "upper arm, rear pivot".into()], p.uca_fwd, p.uca_aft, p.uca_out, &mut out),
                "LCA pivot" => arm(j, 1, ["lower arm, front leg".into(), "lower arm, rear leg".into(), "lower arm, front pivot".into(), "lower arm, rear pivot".into()], p.lca_fwd, p.lca_aft, p.lca_out, &mut out),
                "arm pivot" => { let e = self.arm_ends(); let n = |x: &str| -> Str { format!("arm, {x}").into() }; arm(j, 1, [n(&e[0].replace("pivot", "leg")), n(&e[1].replace("pivot", "leg")), n(e[0]), n(e[1])], p.lca_fwd, p.lca_aft, p.lca_out, &mut out) }
                "UCA ball joint" => out.push(joint_load("upper ball joint".into(), l, steer_axis)),
                "LCA ball joint" => out.push(joint_load("lower ball joint".into(), l, steer_axis)),
                "tie rod" => { let n = j.link(); out.push(PartLoad::Link { part: "tie rod".into(), axial: n, length: dist(p.tr_inner, p.tr_outer) }); ends("tie rod, inner end".into(), "tie rod, outer end".into(), n, &mut out); }
                "pushrod" => { let n = j.link(); out.push(PartLoad::Link { part: "pushrod".into(), axial: n, length: p.pushrod_lower.zip(p.pushrod_upper).map_or(0.0, |(a, b)| dist(a, b)) }); ends("pushrod, lower end".into(), "pushrod, upper end".into(), n, &mut out); }
                "spring / damper" => out.push(PartLoad::Link { part: if strut { "strut" } else { "coilover and its mounts" }.into(), axial: j.link(), length: s.spring_length().unwrap_or(0.0) }),
                SECOND => out.push(PartLoad::Link { part: SECOND_PART.into(), axial: j.link(), length: p.second_arm.zip(p.second_chassis).map_or(0.0, |(a, b)| dist(a, b)) }),
                "strut through the top mount" => out.push(PartLoad::Joint { part: "strut (side load)".into(), radial: hypot(j.v()), axial: 0.0 }),
                "rocker pivot" | "kingpin" => {
                    let e = if j.name == "kingpin" { Some((p.lca_out, p.uca_out)) } else { p.rocker_pivot1.zip(p.rocker_pivot2) };
                    out.push(match e {
                        None => PartLoad::Other { part: j.name.clone(), force: hypot(j.v()) },
                        Some((a, b)) => { let (h1, h2, axis) = hinge_forces(j, a, b); let (r1, r2) = (across_along(h1, axis), across_along(h2, axis)); PartLoad::Joint { part: j.name.clone(), radial: max(r1.0, r2.0), axial: r1.1 + r2.1 } }
                    });
                }
                n if n.starts_with("travel") => {}
                n => {
                    if let Some(k) = multi_links(g).iter().find(|k| n.strip_suffix(" link") == Some(k.0)) {
                        let f = j.link();
                        out.push(PartLoad::Link { part: j.name.clone(), axial: f, length: dist(k.1, k.2) });
                        ends(format!("{n}, chassis end").into(), format!("{n}, upright end").into(), f, &mut out);
                    } else { out.extend(self.parts(j).into_iter().map(|q| PartLoad::Other { part: q.part, force: q.force })); }
                }
            }
        }
        out
    }
    /// What each part's own geometry puts on it in the rated cases (in static loads).
    pub fn load_ratings(&self, extra: Option<&Ratings>) -> Option<Ratings> {
        let base = self.load_ratings.get_or_init(|| {
            let st = self.design();
            let f = if st.solve.converged() { self.part_loads(st, &RATED_CASES) } else { None }?;
            let mut out = Ratings::default();
            for l in f.iter().flatten() { out.raise(l.part(), l.size()); }
            Some(out)
        }).as_ref()?;
        let mut out = base.clone();
        for (part, f) in extra.iter().flat_map(|e| &e.0) { for (k, v) in &mut out.0 { if (k == part || k.strip_prefix(&**part).is_some_and(|r| r.starts_with(", "))) && *f > *v { *v = *f; } } }
        Some(out)
    }
    pub fn part_ratings(&self, extra: Option<&Ratings>) -> Option<Ratings> {
        let base = self.ratings.get_or_init(|| {
            let st = self.design();
            let f = if st.solve.converged() { self.part_forces(st, &RATED_CASES) } else { None }?;
            let mut out = Ratings::default();
            for q in f.iter().flatten() { out.raise(&q.part, q.force); }
            Some(out)
        }).as_ref()?;
        let mut out = base.clone();
        for (part, f) in extra.iter().flat_map(|e| &e.0) { if let Some(x) = out.0.iter_mut().find(|x| x.0 == *part) { if *f > x.1 { x.1 = *f; } } }
        Some(out)
    }
    /// How many static loads each part takes in its worst direction, the weakest first.
    pub fn part_strength(&self, limit: f64, grip: f64, extra: Option<&Ratings>) -> Option<Vec<PartStrength>> {
        let st = self.design();
        let rated = if st.solve.converged() { self.part_ratings(extra) } else { None }.filter(|r| !r.0.is_empty())?;
        let basis = self.part_joints(st, &[X_AXIS, Y_AXIS, Z_AXIS])?;
        let top = rated.top();
        let mut out: Vec<PartStrength> = worst_directions(&basis, |j| self.parts(j), grip).into_iter().filter_map(|(part, gain, dir)| {
            let r0 = *rated.get(&part)?;
            if r0 == 0.0 || r0 < 0.02 * top || !(gain > 0.0) { return None; }
            Some(PartStrength { multiple: (r0 * limit) / 3.0 / gain, dir, at: self.part_point(&part, &st.points), part })
        }).collect();
        out.sort_by(|a, b| a.multiple.partial_cmp(&b.multiple).unwrap_or(std::cmp::Ordering::Equal));
        Some(out)
    }
    fn arm_ends(&self) -> [&'static str; 2] {
        let l = &self.geometry.lca; let a = sub(l.aft, l.fwd);
        if a.z.abs() >= a.x.abs() { ["front pivot", "rear pivot"] } else if l.fwd.x.abs() <= l.aft.x.abs() { ["inner pivot", "outer pivot"] } else { ["outer pivot", "inner pivot"] }
    }
    pub fn part_point(&self, part: &str, p: &CornerPoints) -> Option<Vec3> {
        let mid = |a: Option<Vec3>, b: Option<Vec3>| match (a, b) { (Some(a), Some(b)) => Some(mid(a, b)), (a, b) => a.or(b) };
        match part {
            "upper front link" => mid(Some(p.uca_fwd), Some(p.uca_out)), "upper rear link" => mid(Some(p.uca_aft), p.uca_out2.or(Some(p.uca_out))),
            "lower front link" => mid(Some(p.lca_fwd), Some(p.lca_out)), "lower rear link" => mid(Some(p.lca_aft), p.lca_out2.or(Some(p.lca_out))),
            "upper arm, front leg" => Some(p.uca_fwd), "upper arm, rear leg" => Some(p.uca_aft), "lower arm, front leg" => Some(p.lca_fwd), "lower arm, rear leg" => Some(p.lca_aft),
            "upper ball joint" => Some(p.uca_out), "lower ball joint" => Some(p.lca_out), "strut (side load)" => p.strut_top, "strut" | "coilover and its mounts" => mid(p.damper_chassis, p.damper_arm), SECOND_PART => mid(p.second_chassis, p.second_arm),
            "tie rod" => mid(Some(p.tr_inner), Some(p.tr_outer)), "pushrod" => mid(p.pushrod_lower, p.pushrod_upper), "rocker pivot" => mid(p.rocker_pivot1, p.rocker_pivot2), "kingpin" => mid(Some(p.steer_lower), Some(p.steer_upper)),
            _ => {
                if let Some(e) = part.strip_prefix("arm, ") { return Some(if e == self.arm_ends()[0] { p.lca_fwd } else { p.lca_aft }); }
                let j = p.custom_joints.as_ref()?.iter().find(|c| c.name == part)?;
                if j.pts.is_empty() { None } else { Some(scale(j.pts.iter().fold(ZERO, |s, &q| add(s, q)), 1.0 / j.pts.len() as f64)) }
            }
        }
    }
    fn build(&self, i: &CornerInputs, mut opt: BuildFor) -> (System, Refs) {
        let g = &self.geometry;
        let mut sys = System::default();
        sys.body("chassis", ZERO, true, 100.0);
        sys.body("rack", g.tie_rod.inner, true, 100.0);
        let upr = self.origin("upright");
        let half = |a: Vec3, b: Vec3| max(dist(a, b) / 2.0, 1.0);
        fn pivot(sys: &mut System, opt: &mut BuildFor, name: &'static str, body: &'static str, p1: Vec3, p2: Vec3) {
            if let Some(b) = opt.bushings.as_deref_mut() { b.push(Bushing { name: name.into(), body: body.into(), p1, p2: Some(p2), along: None }); } else { sys.revolute(name, "chassis", body, p1, p2); }
        }
        let arm_body = |sys: &mut System, id: &'static str, out: Vec3| { let o = self.origin(id); sys.body(id, o, false, max(dist(o, out), 1.0)); };
        let ball = |sys: &mut System, name: &'static str, body: &str, p: Vec3| { let c = Joint::Coincident(sys.attach(body, p), sys.attach("upright", p)); sys.add(name, c); };
        match self.kind {
            K::DoubleWishbone => {
                arm_body(&mut sys, "uca", g.uca.out); arm_body(&mut sys, "lca", g.lca.out);
                sys.body("upright", upr, false, half(g.uca.out, g.lca.out));
                pivot(&mut sys, &mut opt, "UCA pivot", "uca", g.uca.fwd, g.uca.aft); pivot(&mut sys, &mut opt, "LCA pivot", "lca", g.lca.fwd, g.lca.aft);
                ball(&mut sys, "UCA ball joint", "uca", g.uca.out); ball(&mut sys, "LCA ball joint", "lca", g.lca.out);
            }
            K::Macpherson => {
                let d = g.damper.as_ref().unwrap();
                arm_body(&mut sys, "lca", g.lca.out);
                sys.body("upright", upr, false, half(d.chassis, g.lca.out));
                pivot(&mut sys, &mut opt, "LCA pivot", "lca", g.lca.fwd, g.lca.aft);
                ball(&mut sys, "LCA ball joint", "lca", g.lca.out);
                let c = Joint::PointOnLine(sys.attach("upright", d.arm_point), sys.attach("upright", d.chassis), d.chassis); sys.add("strut through the top mount", c);
            }
            K::Custom => { sys.body("upright", upr, false, max(dist(upr, g.wheel.center), 1.0)); g.custom.as_ref().unwrap().build(&mut sys, g.wheel.center, opt.bushings.as_deref_mut()); }
            K::TwistBeam => { sys.body("upright", upr, false, half(g.lca.fwd, g.wheel.center)); pivot(&mut sys, &mut opt, "arm pivot (bushing line)", "upright", g.lca.fwd, add(g.lca.fwd, scale(X_AXIS, 100.0))); }
            K::SingleArm => {
                arm_body(&mut sys, "lca", g.lca.out);
                sys.body("upright", upr, false, half(g.uca.out, g.lca.out));
                pivot(&mut sys, &mut opt, "arm pivot", "lca", g.lca.fwd, g.lca.aft);
                sys.revolute("kingpin", "lca", "upright", g.lca.out, g.uca.out);
            }
            K::Rigid => { sys.body("carrier", ZERO, true, 100.0); sys.body("upright", upr, false, half(g.uca.out, g.lca.out)); sys.revolute("kingpin", "carrier", "upright", g.lca.out, g.uca.out); }
            _ => {
                sys.body("upright", upr, false, half(g.uca.out, g.lca.out));
                for (name, c, u) in multi_links(g) {
                    let name: Str = match name { "upper front" => "upper front link", "upper rear" => "upper rear link", "lower front" => "lower front link", _ => "lower rear link" }.into();
                    if let Some(b) = opt.bushings.as_deref_mut() { b.push(Bushing { name, body: "upright".into(), p1: u, p2: None, along: Some(sub(u, c)) }); }
                    else { let j = Joint::Distance(sys.attach("chassis", c), sys.attach("upright", u), dist(c, u)); sys.add(name, j); }
                }
            }
        }
        let mut pushrod = None;
        if let Some(r) = &g.rocker {
            let o = self.origin("rocker");
            sys.body("rocker", o, false, max(dist(o, r.pushrod_upper), 1.0));
            sys.revolute("rocker pivot", "chassis", "rocker", r.pivot1, r.pivot2);
            let (lo, hi) = (sys.attach(self.mount_body(if r.pushrod_body == "rocker" { "lca" } else { &r.pushrod_body }), r.pushrod_lower), sys.attach("rocker", r.pushrod_upper));
            sys.add("pushrod", Joint::Distance(lo, hi, dist(r.pushrod_lower, r.pushrod_upper)));
            pushrod = Some((lo, hi));
        }
        let (tr_inner, tr_outer) = (sys.attach("rack", g.tie_rod.inner), sys.attach("upright", g.tie_rod.outer));
        if !matches!(self.kind, K::TwistBeam | K::Custom) { sys.add("tie rod", Joint::Distance(tr_inner, tr_outer, dist(g.tie_rod.inner, g.tie_rod.outer))); }
        let wheel_center = sys.attach("upright", g.wheel.center);
        let damper_arm = g.damper.as_ref().map(|d| {
            let body = if self.kind == K::Custom { g.custom.as_ref().and_then(|c| c.damper_body.as_deref()).filter(|b| self.bodies.iter().any(|x| x == b)).unwrap_or("upright") } else { self.mount_body(&d.arm) };
            sys.attach(body, d.arm_point)
        });
        if self.kind != K::Rigid {
            if let (Some(held), Some(d), Some(a)) = (opt.spring_held, &g.damper, damper_arm) { let c = Joint::Distance(sys.attach("chassis", d.chassis), a, held); sys.add("spring / damper", c); }
            else {
                match i.driver {
                    TravelDriver::WheelCenter => sys.add("travel (wheel center)", Joint::Height(wheel_center, g.wheel.center.y + i.travel)),
                    TravelDriver::ContactPatch => { let up = sys.find("upright"); sys.add("travel (contact patch)", Joint::ContactHeight(wheel_center, up, self.spin, g.wheel.radius, contact_point(g.wheel.center, self.spin, g.wheel.radius).y + i.travel)); }
                    TravelDriver::LowerArmAngle => sys.hinge_angle("travel (LCA angle)", if self.kind == K::Multilink { "upright" } else { "lca" }, g.lca.aft, g.lca.fwd, g.lca.out, i.arm_angle),
                }
            }
        }
        let on = |p: Vec3| sys.attach("upright", p);
        let refs = Refs {
            uca_out: if self.kind == K::Macpherson { sys.attach("chassis", g.damper.as_ref().unwrap().chassis) } else { on(g.uca.out) }, lca_out: on(g.lca.out), tr_inner, tr_outer, wheel_center, damper_arm,
            strut_lower: if self.kind == K::Macpherson { g.damper.as_ref().map(|d| on(d.arm_point)) } else { None }, pushrod,
            uca_out2: (self.kind == K::Multilink).then(|| on(g.uca.out2.unwrap_or(g.uca.out))), lca_out2: (self.kind == K::Multilink).then(|| on(g.lca.out2.unwrap_or(g.lca.out))),
        };
        (sys, refs)
    }
}
/// The four links of a multilink corner: name, frame end, knuckle end.
pub fn multi_links(g: &CornerGeometry) -> [(&'static str, Vec3, Vec3); 4] {
    [("upper front", g.uca.fwd, g.uca.out), ("upper rear", g.uca.aft, g.uca.out2.unwrap_or(g.uca.out)), ("lower front", g.lca.fwd, g.lca.out), ("lower rear", g.lca.aft, g.lca.out2.unwrap_or(g.lca.out))]
}
/// Where two links would meet: the middle of the shortest line between them.
pub fn virtual_pivot(a1: Vec3, b1: Vec3, a2: Vec3, b2: Vec3) -> Vec3 {
    let (d1, d2, r) = (sub(b1, a1), sub(b2, a2), sub(a1, a2));
    let (a, e, b, c, f) = (dot(d1, d1), dot(d2, d2), dot(d1, d2), dot(d1, r), dot(d2, r));
    let den = a * e - b * b;
    if !(den.abs() > 1e-9 * a * e) { return mid(b1, b2); }
    let (s, t) = ((b * f - c * e) / den, (a * f - b * c) / den);
    scale(add(add(a1, scale(d1, s)), add(a2, scale(d2, t))), 0.5)
}
pub fn solid_axle_of(g: &CornerGeometry) -> Result<SolidAxleGeometry, String> {
    let kind = g.kind();
    let steering = g.steered_axle.unwrap_or(false).then(|| AxleSteering { kingpin_lower: g.lca.out2.unwrap_or(g.lca.out), kingpin_upper: g.uca.out2.unwrap_or(g.uca.out), arm: g.tie_rod.outer, drag_link: g.tie_rod.inner });
    if kind == K::BeamLeaf {
        let (eye, seat) = (g.lca.fwd, g.lca.out);
        let len = g.damper.as_ref().map_or(400.0, |d| max(dist(d.chassis, d.arm_point), 1.0));
        let piv = add(eye, scale(sub(seat, eye), 0.25));
        let mut links = mirrored_links("lower", piv, seat).to_vec();
        links.push(AxleLink { name: "upper (center)".into(), chassis: vec3(0.0, piv.y + 150.0, piv.z), axle: vec3(0.0, seat.y + 150.0, seat.z) });
        links.push(AxleLink { name: "leaf lateral (virtual)".into(), chassis: vec3(-seat.x - 1500.0, seat.y, seat.z), axle: seat });
        return Ok(SolidAxleGeometry { wheel: g.wheel, links, springs: Some(AxleSprings { left: SpringMount { chassis: add(seat, vec3(0.0, len, 0.0)), axle: seat }, right: None }), watts: None, steering });
    }
    let mut links = mirrored_links("lower", g.lca.fwd, g.lca.out).to_vec();
    if matches!(kind, K::Beam3 | K::BeamWatts) { links.push(AxleLink { name: "upper (center)".into(), chassis: g.uca.fwd, axle: g.uca.out }); } else { links.extend(mirrored_links("upper", g.uca.fwd, g.uca.out)); }
    if let (K::Beam3, Some(p)) = (kind, &g.panhard) { links.push(AxleLink { name: "Panhard rod".into(), chassis: p.chassis, axle: p.axle }); }
    Ok(SolidAxleGeometry {
        wheel: g.wheel, links, springs: g.damper.as_ref().map(|d| AxleSprings { left: SpringMount { chassis: d.chassis, axle: d.arm_point }, right: None }),
        watts: g.panhard.filter(|_| kind == K::BeamWatts).map(|p| watts_of(p.axle, p.chassis)), steering,
    })
}
pub fn watts_of(pivot: Vec3, top: Vec3) -> Watts {
    let h = top.y - pivot.y;
    Watts { pivot, top: WattsLink { chassis: top, bar: vec3(pivot.x, pivot.y + h, pivot.z) }, bottom: WattsLink { chassis: vec3(2.0 * pivot.x - top.x, pivot.y - h, top.z), bar: vec3(pivot.x, pivot.y - h, pivot.z) } }
}
pub fn twist_beam_of(g: &CornerGeometry) -> TwistBeamGeometry { TwistBeamGeometry { wheel: g.wheel, bushing: g.lca.fwd, shear_center: g.lca.aft, spring: g.damper.as_ref().map(|d| ArmSpring { chassis: d.chassis, arm: d.arm_point }) } }
/// The wheel's camber and toe at design (°).
pub fn static_camber_toe(g: &CornerGeometry) -> (f64, f64) { let a = g.wheel.spin_axis; ((camber_of(a) * 180.0) / PI, (atan2(a.z, a.x) * 180.0) / PI) }
pub fn spin_axis_deg(camber: f64, toe: f64) -> Vec3 { spin_axis_from(rad(camber), rad(toe)) }
