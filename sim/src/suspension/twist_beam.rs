//! A twist beam: two trailing arms on a beam that twists between them.
use super::solid_axle::*;
use crate::jsm::*;
use crate::m3::*;
use crate::solver::*;
use crate::v3::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct ArmSpring { pub chassis: Vec3, pub arm: Vec3 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TwistBeamGeometry { pub wheel: WheelGeometry, pub bushing: Vec3, pub shear_center: Vec3, #[serde(default, skip_serializing_if = "Option::is_none")] pub spring: Option<ArmSpring> }
const M: Mat3 = [-1.0, 0.0, 0.0, 0.0, 1.0, 0.0, 0.0, 0.0, 1.0];
#[derive(Clone, Debug)]
pub struct TwistBeam { pub geometry: TwistBeamGeometry, b: Vec3, s: Vec3 }
struct Placed { rl: Mat3, rr: Mat3, b: Vec3, br: Vec3 }
impl Placed {
    fn left(&self, x: Vec3) -> Vec3 { add(self.b, mul_vec(&self.rl, sub(x, self.b))) }
    fn right(&self, x: Vec3) -> Vec3 { add(self.br, mul_vec(&self.rr, sub(x, self.br))) }
}
impl TwistBeam {
    pub fn new(g: TwistBeamGeometry) -> Result<TwistBeam, String> {
        let (b, s) = (g.bushing, vec3(0.0, g.shear_center.y, g.shear_center.z));
        if g.wheel.center.x.abs() < 1e-6 { return Err("Degenerate geometry: the wheel center is on the centerline".into()); }
        if b.x.abs() < 1e-6 { return Err("Degenerate geometry: the arm bushing is on the centerline".into()); }
        if dist(b, s) < 1e-6 { return Err("Degenerate geometry: the arm bushing and the beam shear center coincide".into()); }
        Ok(TwistBeam { geometry: g, b, s })
    }
    fn left_rotation(&self, theta: f64, psi: f64) -> Mat3 {
        let h = from_axis_angle(X_AXIS, theta);
        let p = add(self.b, mul_vec(&h, sub(self.s, self.b)));
        mul(&from_axis_angle(normalize(sub(p, self.b)), psi), &h)
    }
    fn place(&self, theta: f64, psi: f64) -> Placed {
        Placed { rl: self.left_rotation(theta, psi), rr: mul(&M, &mul(&self.left_rotation(theta, -psi), &M)), b: self.b, br: mirror(self.b) }
    }
    pub fn design(&self) -> AxleState { self.solve(AxleInputs::default(), None) }
}
impl TwoTravelAxle for TwistBeam {
    fn solve(&self, i: AxleInputs, _: Option<&Poses>) -> AxleState {
        let g = &self.geometry; let wc = g.wheel.center; let wc_r = mirror(wc);
        let (ql, qr) = (i.left, i.right);
        let res = |t: f64, p: f64| { let pl = self.place(t, p); [pl.left(wc).y - (wc.y + ql), pl.right(wc_r).y - (wc_r.y + qr)] };
        let arm = max(hypot2(wc.y - self.b.y, wc.z - self.b.z), 1.0);
        let mut t = asin(max(-1.0, min(1.0, (ql + qr) / 2.0 / arm))) * sign(or(self.b.z - wc.z, 1.0));
        let mut p = 0.0;
        let mut r = res(t, p); let mut it = 0; let mut ok = false;
        while it < 40 {
            if hypot2(r[0], r[1]) < 1e-9 { ok = true; break; }
            let h = 1e-7;
            let (rt, rp) = (res(t + h, p), res(t, p + h));
            let (a, b, c, d) = ((rt[0] - r[0]) / h, (rp[0] - r[0]) / h, (rt[1] - r[1]) / h, (rp[1] - r[1]) / h);
            let det = a * d - b * c;
            if det.abs() < 1e-14 { break; }
            t -= (d * r[0] - b * r[1]) / det;
            p -= (-c * r[0] + a * r[1]) / det;
            r = res(t, p);
            it += 1;
        }
        if !ok && hypot2(r[0], r[1]) < 1e-6 { ok = true; }
        let pl = self.place(t, p);
        let spin_l = normalize(g.wheel.spin_axis);
        let wheel = |center: Vec3, rot: &Mat3, spin: Vec3| { let spin_axis = normalize(mul_vec(rot, spin)); AxleWheel { center, spin_axis, contact: contact_point(center, spin_axis, g.wheel.radius) } };
        let (lc, rc) = (pl.left(wc), pl.right(wc_r));
        let pose = |b: Vec3, r: Mat3| Pose { position: sub(b, mul_vec(&r, b)), rotation: r };
        AxleState {
            inputs: AxleInputs { left: ql, right: qr, rack: 0.0 },
            solve: SolveInfo { status: if ok { SolveStatus::Converged } else { SolveStatus::NotConverged }, iterations: it, residual_rms: hypot2(r[0], r[1]) / std::f64::consts::SQRT_2, equations: 2, unknowns: 2, rank: 2, conditioning: 1.0 },
            poses: Poses(vec![("chassis".into(), Pose { position: ZERO, rotation: IDENTITY }), ("armL".into(), pose(pl.b, pl.rl)), ("armR".into(), pose(pl.br, pl.rr))]),
            bodies: Some(Sides { left: "armL".into(), right: "armR".into() }),
            left: wheel(lc, &pl.rl, spin_l), right: wheel(rc, &pl.rr, mirror(spin_l)),
            links: vec![AxleLink { name: "arm (left)".into(), chassis: self.b, axle: lc }, AxleLink { name: "arm (right)".into(), chassis: mirror(self.b), axle: rc }],
            twist: Some(BeamTwist { heave: t, twist: p, shear_center: pl.left(self.s) }), steer: None,
            spring_length: g.spring.map(|s| Sides { left: length(sub(pl.left(s.arm), s.chassis)), right: length(sub(pl.right(mirror(s.arm)), mirror(s.chassis))) }),
        }
    }
}
