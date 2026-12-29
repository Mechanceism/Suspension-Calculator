//! The torque on the steering wheel: from the tires through the steering's levers, the assist, and what the driver can hold.
use crate::assemble::Assembled;
use crate::fault::attempt;
use crate::jsm::*;
use crate::m3::normalize;
use crate::problem::VehicleProblem;
use crate::steer::SteerTable;
use crate::suspension::wishbone::at;
use crate::v3::*;
use crate::world::{Quat, WorldTire};
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteerSystem { pub assist_power: f64, pub assist_feel: f64, pub assist_taper: f64, pub assist_speed: f64, pub friction: f64, pub driver_torque: f64, pub hand_speed: f64, pub return_speed: f64, pub return_g: f64 }
const DEG: f64 = PI / 180.0;
impl Default for SteerSystem { fn default() -> Self { SteerSystem { assist_power: 0.0, assist_feel: 0.25, assist_taper: 0.5, assist_speed: 360.0 * DEG, friction: 1.0, driver_torque: 40.0, hand_speed: 900.0 * DEG, return_speed: 80.0 / 3.6, return_g: 0.4 } } }
#[derive(Clone, Copy, Debug, Default, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteerLimit { pub up: f64, pub down: f64, pub pushed: f64, pub back: f64, pub hold: f64, pub share: f64 }
#[derive(Clone, Copy, Debug, serde::Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteerGroup { pub tires: f64, pub power: f64 }
impl SteerSystem {
    fn powered(&self, w: f64) -> SteerSystem { SteerSystem { assist_power: w, ..*self } }
    fn taper(&self, u: f64) -> f64 { 1.0 - max(0.0, min(1.0, self.assist_taper)) * min(1.0, u.abs() / (100.0 / 3.6)) }
    pub fn assist_max(&self, omega: f64, u: f64) -> f64 { if !(self.assist_power > 0.0) { 0.0 } else { (self.assist_power * self.taper(u)) / max(max(omega.abs(), self.assist_speed), 1e-3) } }
    /// What the driver must hold of a torque at the steering wheel.
    pub fn driver_share(&self, e: f64, omega: f64, u: f64) -> f64 {
        if !(e > 0.0) { return 0.0; }
        if !(self.assist_power > 0.0) { return e; }
        max(max(0.0, min(1.0, self.assist_feel)) * e, e - self.assist_max(omega, u))
    }
    pub fn hand_torque(&self, omega: f64) -> f64 { max(0.0, self.driver_torque * (1.0 - omega.abs() / max(self.hand_speed, 1e-3))) }
    /// The fastest the hands can turn while the torque they need stays within them.
    fn fastest(&self, need: impl Fn(f64) -> f64) -> f64 {
        let ok = |w: f64| need(w) <= self.hand_torque(w);
        if ok(self.hand_speed * 0.999) { return self.hand_speed; }
        if !ok(0.0) { return 0.0; }
        let (mut lo, mut hi) = (0.0, self.hand_speed);
        for _ in 0..30 { let m = (lo + hi) / 2.0; if ok(m) { lo = m; } else { hi = m; } }
        lo
    }
    fn pushed_back(&self, hold: f64, side: f64, share: f64) -> SteerLimit { SteerLimit { up: 0.0, down: 0.0, pushed: side, back: self.hand_speed * min(1.0, (hold - self.driver_torque) / max(self.driver_torque, 1e-6)), hold, share } }
    pub fn limit(&self, tires: f64, u: f64) -> SteerLimit {
        let hold = self.driver_share(max(0.0, tires.abs() - self.friction), 0.0, u);
        let share = hold / max(self.driver_torque, 1e-6);
        if hold > self.driver_torque { return self.pushed_back(hold, if tires > 0.0 { 1.0 } else { -1.0 }, share); }
        let f = |dir: f64| self.fastest(|w| self.driver_share(self.friction - dir * tires, w, u));
        SteerLimit { up: f(1.0), down: f(-1.0), pushed: 0.0, back: 0.0, hold, share }
    }
    /// The same with steered wheels on different power steering.
    pub fn driver_for(&self, groups: &[SteerGroup], dir: f64, omega: f64, u: f64) -> f64 {
        if groups.len() <= 1 { let g = groups.first(); return self.powered(g.map_or(self.assist_power, |g| g.power)).driver_share(self.friction - dir * g.map_or(0.0, |g| g.tires), omega, u); }
        let mut d = 0.0;
        for (k, g) in groups.iter().enumerate() { let e = (if k == 0 { self.friction } else { 0.0 }) - dir * g.tires; d += if e <= 0.0 { e } else { self.powered(g.power).driver_share(e, omega, u) }; }
        max(0.0, d)
    }
    pub fn limit_by(&self, groups: &[SteerGroup], u: f64) -> SteerLimit {
        if groups.len() <= 1 { let g = groups.first(); return self.powered(g.map_or(self.assist_power, |g| g.power)).limit(g.map_or(0.0, |g| g.tires), u); }
        let tires = groups.iter().fold(0.0, |a, g| a + g.tires);
        let push = if tires >= 0.0 { 1.0 } else { -1.0 };
        let each = groups.iter().fold(0.0, |a, g| { let n = push * g.tires; a + if n > 0.0 { self.powered(g.power).driver_share(n, 0.0, u) } else { n } });
        let hold = max(0.0, each - self.friction);
        let share = hold / max(self.driver_torque, 1e-6);
        if hold > self.driver_torque { return self.pushed_back(hold, push, share); }
        let f = |dir: f64| self.fastest(|w| self.driver_for(groups, dir, w, u));
        SteerLimit { up: f(1.0), down: f(-1.0), pushed: 0.0, back: 0.0, hold, share }
    }
}
/// A wheel's steering axis from its center (m), and its turn about it per mm of rack.
#[derive(Clone, Copy, Debug)]
pub struct Lever { pub a: Vec3, pub u: Vec3, pub d: f64 }
#[derive(Clone, Debug)]
pub struct SteerLevers { pub ids: Vec<usize>, pub rack: Vec<f64>, pub levers: [Vec<Option<Lever>>; 4] }
impl SteerLevers {
    /// A wheel's lever at a rack's travel.
    pub fn at(&self, id: usize, rack: f64) -> Option<Lever> {
        let (k, w) = place(&self.rack, rack);
        match (self.levers[id][k], self.levers[id][k + 1]) { (Some(a), Some(b)) => Some(Lever { a: mix(a.a, b.a, w), u: normalize(mix(a.u, b.u, w)), d: a.d + (b.d - a.d) * w }), (Some(a), None) | (None, Some(a)) => Some(a), _ => None }
    }
}
pub fn steer_levers(p: &VehicleProblem, asm: &Assembled, t: &SteerTable) -> Option<Arc<SteerLevers>> { asm.made.levers.get_or_init(|| make_levers(p, asm, t).map(Arc::new)).clone() }
pub fn make_levers(p: &VehicleProblem, asm: &Assembled, t: &SteerTable) -> Option<SteerLevers> {
    let s = p.steering.as_ref().filter(|_| !t.ideal && !t.none && t.rack.len() > 1)?;
    let ids: Vec<usize> = (0..4).filter(|&id| s.steers(id) && if is_front(id) { p.axles.front.is_none() } else { s.own_rack(id).is_some() && p.axles.rear.is_none() }).collect();
    let mut levers: [Vec<Option<Lever>>; 4] = Default::default();
    for &id in &ids {
        let c = &asm.built[p.roots[id].k()];
        let sg = if is_left(id) { 1.0 } else { -1.0 };
        let own = s.own_rack(id);
        levers[id] = t.rack.iter().map(|&r0| {
            let c = c.as_ref()?;
            let loc = sg * s.corner_rack(id, r0);
            let scale = own.map_or(1.0, |o| if (r0 * o.scale).abs() >= o.limit.abs() { 0.0 } else { o.scale });
            attempt(|| {
                let h = 0.25;
                let st = c.solve(&at(0.0, loc), None);
                let (a1, a0) = (c.solve(&at(0.0, loc + h), Some(&st.poses)), c.solve(&at(0.0, loc - h), Some(&st.poses)));
                if !st.solve.converged() || !a1.solve.converged() || !a0.solve.converged() { return None; }
                let pt = &st.points;
                let u = normalize(sub(pt.steer_upper, pt.steer_lower));
                let flat = |v: Vec3| normalize(sub(v, vec3(u.x * dot(v, u), u.y * dot(v, u), u.z * dot(v, u))));
                let (f0, f1) = (flat(a0.spin_axis), flat(a1.spin_axis));
                let dth = atan2(dot(u, cross(f0, f1)), dot(f0, f1)) / (2.0 * h);
                let ax = sub(pt.steer_lower, pt.wheel_center);
                Some(Lever { a: vec3(ax.x / 1000.0, ax.y / 1000.0, ax.z / 1000.0), u, d: dth * sg * scale })
            }).ok()?
        }).collect();
    }
    if ids.iter().any(|&id| levers[id].iter().any(|l| l.is_some())) { Some(SteerLevers { ids, rack: t.rack.clone(), levers }) } else { None }
}
fn to_body(o: &Quat, v: V3) -> Vec3 {
    let [w, x, y, z] = *o;
    let cx = [1.0 - 2.0 * (y * y + z * z), 2.0 * (x * y + w * z), 2.0 * (x * z - w * y)];
    let cy = [2.0 * (x * y - w * z), 1.0 - 2.0 * (x * x + z * z), 2.0 * (y * z + w * x)];
    let cz = [2.0 * (x * z + w * y), 2.0 * (y * z - w * x), 1.0 - 2.0 * (x * x + y * y)];
    vec3(cx[0] * v[0] + cx[1] * v[1] + cx[2] * v[2], cy[0] * v[0] + cy[1] * v[1] + cy[2] * v[2], cz[0] * v[0] + cz[1] * v[1] + cz[2] * v[2])
}
fn mix(a: Vec3, b: Vec3, w: f64) -> Vec3 { vec3(a.x + (b.x - a.x) * w, a.y + (b.y - a.y) * w, a.z + (b.z - a.z) * w) }
/// The place in a rising table: the row before and the share to the next.
fn place(xs: &[f64], v: f64) -> (usize, f64) {
    let n = xs.len();
    let x = max(xs[0], min(xs[n - 1], v));
    let k = min(n as f64 - 2.0, max(0.0, (((x - xs[0]) / (xs[n - 1] - xs[0])) * (n as f64 - 1.0)).floor())) as usize;
    (k, (x - xs[k]) / or(xs[k + 1] - xs[k], 1.0))
}
/// The tires' torque at the steering wheel (N·m, + turns it left); `per` takes each wheel's share.
pub fn tire_steer_torque(l: &SteerLevers, p: &VehicleProblem, rack: f64, tires: &[WorldTire; 4], steer: &[f64; 4], o: &Quat, tp: f64, mut per: Option<&mut [Option<f64>; 4]>) -> f64 {
    let (k, w) = place(&l.rack, rack);
    let mut q = 0.0;
    for &id in &l.ids {
        let lv = match (l.levers[id][k], l.levers[id][k + 1]) { (Some(a), Some(b)) => Lever { a: mix(a.a, b.a, w), u: normalize(mix(a.u, b.u, w)), d: a.d + (b.d - a.d) * w }, (Some(a), None) | (None, Some(a)) => a, _ => continue };
        let t = &tires[id];
        if !(t.load > 0.0) { continue; }
        let sg = if is_left(id) { 1.0 } else { -1.0 };
        let loc = |v: Vec3| vec3(sg * v.x, v.y, v.z);
        let nb = to_body(o, t.normal);
        let n_b = loc(nb);
        let axl = to_body(o, t.axis);
        let al = if is_left(id) { axl } else { vec3(-axl.x, -axl.y, -axl.z) };
        let an = dot(al, nb);
        let l0 = normalize(sub(al, vec3(nb.x * an, nb.y * an, nb.z * an)));
        let f0 = cross(l0, nb);
        let (cd, sd) = (cos(steer[id]), sin(steer[id]));
        let fwb = vec3(f0.x * cd + l0.x * sd, f0.y * cd + l0.y * sd, f0.z * cd + l0.z * sd);
        let (fw, lw) = (loc(fwb), loc(cross(nb, fwb)));
        let rc = loc(to_body(o, sub3(t.contact, t.wheel_center)));
        let arm = sub(rc, lv.a);
        let f = vec3(n_b.x * t.load + fw.x * t.fx + lw.x * t.fy, n_b.y * t.load + fw.y * t.fx + lw.y * t.fy, n_b.z * t.load + fw.z * t.fx + lw.z * t.fy);
        // The side force acts behind the patch, less so near its peak.
        let tr = tp * max(0.0, 1.0 - t.fy.abs() / max(t.cap_y, 1e-6));
        let back = vec3(-fw.x * tr, -fw.y * tr, -fw.z * tr);
        let tau = dot(cross(arm, f), lv.u) + dot(cross(back, vec3(lw.x * t.fy, lw.y * t.fy, lw.z * t.fy)), lv.u);
        q += tau * lv.d;
        if let Some(per) = per.as_deref_mut() { per[id] = Some(tau * lv.d); }
    }
    let c = p.steering.as_ref().map_or(0.0, |s| s.per_rev(rack));
    if let Some(per) = per { for &id in &l.ids { per[id] = Some((per[id].unwrap_or(0.0) * c) / (2.0 * PI)); } }
    (q * c) / (2.0 * PI)
}
/// The steered wheels' torques, by the power steering they are on.
pub fn steer_groups(l: &SteerLevers, p: &VehicleProblem, per: &[Option<f64>; 4], s: &SteerSystem) -> Vec<SteerGroup> {
    let mut out: Vec<SteerGroup> = Vec::new();
    for &id in &l.ids {
        let w = p.steering.as_ref().and_then(|s| s.assist.as_ref()).and_then(|a| a[id]).unwrap_or(s.assist_power);
        let t = per[id].unwrap_or(0.0);
        match out.iter_mut().find(|g| g.power == w) { Some(g) => g.tires += t, None => out.push(SteerGroup { power: w, tires: 0.0 + t }) }
    }
    out
}
/// The road wheels' turn per turn of the steering wheel.
pub fn road_per_wheel(t: &SteerTable, p: &VehicleProblem, rack: f64) -> f64 {
    let Some(s) = p.steering.as_ref().filter(|_| t.rack.len() >= 2) else { return 0.0 };
    let (k, _) = place(&t.rack, rack);
    let slope = ((t.eff[k + 1] - t.eff[k]) / or(t.rack[k + 1] - t.rack[k], 1.0)).abs();
    (slope * s.per_rev(rack)) / (2.0 * PI)
}
