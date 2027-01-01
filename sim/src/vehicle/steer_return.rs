//! The steering let go in a turn: how quickly it comes back to straight.
use crate::jsm::*;
use serde::Serialize;

#[allow(non_snake_case)]
#[derive(Clone, Copy, Debug, serde::Deserialize)]
pub struct SteerReturnParams { pub u: f64, pub ay: f64, pub m: f64, pub Iz: f64, pub a: f64, pub b: f64, pub Cf: f64, pub Cr: f64, pub trail: f64, pub inertia: f64, pub damping: f64, pub friction: f64, #[serde(default)] pub lock: f64 }
/// `time` (s), `overshoot` and `rest` (% of the angle it was let go at), `pull`: the self-centering against the friction.
/// `to_lock` (round 40, X10): it ran away to the lock (negative trail: it pulls outwards) and stayed there.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, serde::Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SteerReturn { pub time: f64, pub overshoot: f64, pub rest: f64, pub delta0: f64, pub pull: f64, #[serde(default)] pub to_lock: bool }
/// The goal's number: the time, or (not back in the 5 s) past 5: more the further it stays off, and the less it pulls
/// back; at most 40 (X10: a design that ran away had grown without bound, 10⁴⁰, swamping *What matters most*).
pub fn return_time_value(r: &SteerReturn) -> f64 {
    if r.time.is_finite() { r.time } else { T_END + min(r.rest, 200.0) / 10.0 + 10.0 * max(0.0, 1.0 - max(r.pull, 0.0)) + if r.to_lock { 5.0 } else { 0.0 } }
}
/// The road wheels' lock when none is given (rad): a steered wheel stops there.
const LOCK: f64 = 0.7;
pub const T_END: f64 = 5.0;
const DT: f64 = 0.0005;
pub fn steer_return(q: &SteerReturnParams) -> Option<SteerReturn> { steer_return_along(q, |_, _| {}) }
/// The steering's angle after it is let go, % of where it was, every `every` seconds of the check.
pub fn steer_return_trace(q: &SteerReturnParams, every: f64) -> Option<Vec<(f64, f64)>> {
    let (mut out, mut next) = (vec![(0.0, 100.0)], every);
    steer_return_along(q, |t, share| if t >= next - DT / 2.0 { out.push((t, 100.0 * share)); next += every; })?;
    Some(out)
}
#[allow(non_snake_case)]
fn steer_return_along(q: &SteerReturnParams, mut seen: impl FnMut(f64, f64)) -> Option<SteerReturn> {
    let SteerReturnParams { u, ay, m, Iz, a, b, Cf, Cr, trail, inertia, damping, friction, .. } = *q;
    if !(u > 0.5) || !(Cf > 0.0) || !(Cr > 0.0) || !(m > 0.0) || !(Iz > 0.0) || !(inertia > 0.0) { return None; }
    let L = a + b;
    let (r0, Ff0, Fr0) = (ay / u, (m * ay * b) / L, (m * ay * a) / L);
    let (ar0, af0) = (-Fr0 / Cr, -Ff0 / Cf);
    let v0 = u * ar0 + b * r0;
    let d0 = (v0 + a * r0) / u - af0;
    if !(d0.abs() > 1e-6) { return None; }
    let pull = max(-100.0, min(100.0, (trail * Ff0 * sign(d0)) / max(friction, 1e-9)));
    let f = |s: &[f64; 4], stuck: bool| -> [f64; 4] {
        let [v, r, d, w] = *s;
        let (Ff, Fr) = (-Cf * ((v + a * r) / u - d), -Cr * ((v - b * r) / u));
        let Tt = -trail * Ff - damping * w;
        let Tf = if stuck { -Tt } else if w.abs() > 1e-6 { -sign(w) * friction } else { -sign(Tt) * min(friction, Tt.abs()) };
        [(Ff + Fr) / m - u * r, (a * Ff - b * Fr) / Iz, w, if stuck { 0.0 } else { (Tt + Tf) / inertia }]
    };
    let mut s = [v0, r0, d0, 0.0];
    let sg = sign(d0);
    let (mut time, mut overshoot) = (INF, 0.0);
    let at = |s: &[f64; 4], h: f64, k: &[f64; 4]| -> [f64; 4] { std::array::from_fn(|i| s[i] + h * k[i]) };
    let lock = if q.lock > 0.0 { max(q.lock, 1.5 * d0.abs()) } else { max(LOCK, 1.5 * d0.abs()) };
    let mut to_lock = false;
    let mut t = 0.0;
    while t < T_END {
        let [v, r, d, _] = s;
        let Tt = -trail * -Cf * ((v + a * r) / u - d);
        let stuck = s[3].abs() < 1e-4 && Tt.abs() <= friction;
        if stuck { s[3] = 0.0; }
        let k1 = f(&s, stuck); let k2 = f(&at(&s, DT / 2.0, &k1), stuck); let k3 = f(&at(&s, DT / 2.0, &k2), stuck); let k4 = f(&at(&s, DT, &k3), stuck);
        let w0 = s[3];
        s = std::array::from_fn(|i| s[i] + (DT / 6.0) * (k1[i] + 2.0 * k2[i] + 2.0 * k3[i] + k4[i]));
        if !stuck && w0 != 0.0 && sign(s[3]) != sign(w0) { s[3] = 0.0; }
        // (At the lock it stops: it can't turn further.)
        if s[2].abs() > lock { s[2] = sign(s[2]) * lock; s[3] = 0.0; to_lock = true; }
        let d1 = s[2] * sg;
        if time == INF && d1 <= 0.1 * d0.abs() { time = t + DT; }
        if time != INF { overshoot = max(overshoot, -d1 / d0.abs()); }
        if !s.iter().all(|x| x.is_finite()) { return None; }
        t += DT;
        seen(t, d1 / d0.abs());
    }
    Some(SteerReturn { time, overshoot: 100.0 * overshoot, rest: (100.0 * s[2].abs()) / d0.abs(), delta0: d0, pull, to_lock })
}

#[cfg(test)]
mod tests {
    use super::*;
    fn params(trail: f64) -> SteerReturnParams {
        SteerReturnParams { u: 15.0, ay: 4.9, m: 300.0, Iz: 150.0, a: 0.8, b: 0.75, Cf: 30000.0, Cr: 30000.0, trail, inertia: 0.05, damping: 1.0, friction: 0.5, lock: 0.0 }
    }
    /// X10: with negative trail the steering runs away; it stops at the lock, and the goal's number stays bounded.
    #[test]
    fn a_runaway_stops_at_the_lock() {
        let r = steer_return(&params(-0.02)).unwrap();
        assert!(r.to_lock && !r.time.is_finite());
        let v = return_time_value(&r);
        assert!(v > T_END && v <= 40.0, "{v}");
        let back = steer_return(&params(0.03)).unwrap();
        assert!(back.time.is_finite() && !back.to_lock && return_time_value(&back) < T_END);
    }
}
