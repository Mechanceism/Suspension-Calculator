//! What a part holds (an estimate, the user's figures, a tube, a catalog rating) and how much of it a load uses.
use crate::jsm::*;
use crate::solver::Str;
use crate::v3::*;
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

/// Yield (MPa) and stiffness (GPa) by material.
fn material(id: &str) -> Option<(f64, f64)> {
    Some(match id { "mild" => (210.0, 200.0), "dom1020" => (350.0, 200.0), "4130" => (460.0, 205.0), "6061" => (276.0, 68.9), "7075" => (503.0, 71.7), "ti64" => (880.0, 113.8), _ => return None })
}
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum StrengthSource { Estimate, Entered, Tube, Catalog }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct PartStrengthSpec {
    pub source: StrengthSource,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub tension: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub compression: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub material: Option<String>,
    #[serde(default, rename = "yieldMPa", skip_serializing_if = "Option::is_none")] pub yield_mpa: Option<f64>, #[serde(default, rename = "modulusGPa", skip_serializing_if = "Option::is_none")] pub modulus_gpa: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub od: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub wall: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub radial: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub axial: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub factor: Option<f64>,
}
impl PartStrengthSpec { pub fn own(&self) -> bool { self.source != StrengthSource::Estimate || pos(self.factor).is_some() } }
fn pos(x: Option<f64>) -> Option<f64> { x.filter(|&v| v > 0.0) }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct StrengthSettings { pub factor: f64, pub links: Ends<bool>, pub parts: BTreeMap<CornerId, BTreeMap<String, PartStrengthSpec>> }
impl Default for StrengthSettings { fn default() -> Self { StrengthSettings { factor: 1.5, links: Ends { front: true, rear: true }, parts: BTreeMap::new() } } }
impl StrengthSettings {
    pub fn factor_of(&self, spec: Option<&PartStrengthSpec>) -> f64 { pos(spec.and_then(|s| s.factor)).unwrap_or(if self.factor > 0.0 { self.factor } else { 1.0 }) }
    /// The parts' settings for a corner (the right side follows the left while linked).
    pub fn specs(&self, k: usize) -> Option<&BTreeMap<String, PartStrengthSpec>> {
        let root = if k == FR && self.links.front { FL } else if k == RR && self.links.rear { RL } else { k };
        self.parts.get(&CornerId::of(root))
    }
}

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct LegMountAt { pub what: Str, pub along: f64, pub off: f64 }
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PartLoad {
    Link { part: Str, axial: f64, length: f64 },
    #[serde(rename_all = "camelCase")]
    Leg {
        part: Str, axial: f64, transverse: f64, length: f64,
        #[serde(default, skip_serializing_if = "Option::is_none")] bending: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] torsion: Option<f64>,
        #[serde(default, skip_serializing_if = "Option::is_none")] axial_out: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] mount: Option<LegMountAt>,
    },
    Joint { part: Str, radial: f64, axial: f64 },
    Other { part: Str, force: f64 },
}
impl PartLoad {
    pub fn part(&self) -> &Str { match self { PartLoad::Link { part, .. } | PartLoad::Leg { part, .. } | PartLoad::Joint { part, .. } | PartLoad::Other { part, .. } => part } }
    pub fn size(&self) -> f64 {
        match self { PartLoad::Link { axial, .. } => axial.abs(), PartLoad::Leg { axial, transverse, .. } => hypot2(*axial, *transverse), PartLoad::Joint { radial, axial, .. } => hypot2(*radial, *axial), PartLoad::Other { force, .. } => *force }
    }
}

struct Tube { od: f64, wall: f64, sy: f64, e: f64 }
/// Area, inertia, radius of gyration, outer radius.
pub fn section(od: f64, wall: f64) -> Option<(f64, f64, f64, f64)> {
    if !(od > 0.0) || !(wall > 0.0) { return None; }
    let id = max(0.0, od - 2.0 * wall);
    let area = (PI / 4.0) * (sq(od) - sq(id));
    let inertia = (PI / 64.0) * (pow(od, 4.0) - pow(id, 4.0));
    Some((area, inertia, sqrt(inertia / area), od / 2.0))
}
/// How a tube gives way pushed.
#[derive(Clone, Copy, Debug, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum GivesWay { Yield, Johnson, Euler }
fn tube_axial(t: &Tube, len: f64) -> Option<(f64, f64, GivesWay)> {
    let (area, _, gyration, _) = section(t.od, t.wall)?;
    if !(t.sy > 0.0) || !(t.e > 0.0) { return None; }
    let (sy, e) = (t.sy, t.e * 1000.0);
    let tension = sy * area;
    if !(len > 0.0) { return Some((tension, tension, GivesWay::Yield)); }
    let lam = len / gyration;
    let lam_c = sqrt((2.0 * sq(PI) * e) / sy);
    if lam >= lam_c { return Some((tension, (sq(PI) * e * area) / sq(lam), GivesWay::Euler)); }
    Some((tension, area * (sy - sq(sy * lam / (2.0 * PI)) / e), GivesWay::Johnson))
}
/// A tube's strength along it (N): pulled, pushed, and which way it gives.
pub fn tube_strength(od: f64, wall: f64, sy: f64, e: f64, len: f64) -> Option<(f64, f64, GivesWay)> { tube_axial(&Tube { od, wall, sy, e }, len) }
fn tube_of(s: &PartStrengthSpec) -> Option<Tube> {
    if s.source != StrengthSource::Tube { return None; }
    let (od, wall) = (pos(s.od)?, pos(s.wall)?);
    let (sy, e) = s.material.as_deref().and_then(material).unwrap_or((s.yield_mpa.unwrap_or(0.0), s.modulus_gpa.unwrap_or(0.0)));
    if !(sy > 0.0) || !(e > 0.0) { return None; }
    Some(Tube { od, wall: min(wall, od / 2.0), sy, e })
}
pub enum Holds { Axial(f64, f64), Radial(f64, f64) }
/// What a part holds: `joint`, a joint; `rod`, a link or a leg (it can be a tube).
pub fn holds(s: &PartStrengthSpec, joint: bool, rod: bool, len: f64, estimate: Option<f64>) -> Option<Holds> {
    let two = |a: f64, b: f64| if joint { Holds::Radial(a, b) } else { Holds::Axial(a, b) };
    match s.source {
        StrengthSource::Entered => { let t = pos(s.tension)?; return Some(two(t, pos(s.compression).unwrap_or(t))); }
        StrengthSource::Tube if rod => return tube_of(s).and_then(|t| tube_axial(&t, len)).map(|(t, c, _)| Holds::Axial(t, c)),
        StrengthSource::Catalog if joint => { let r = pos(s.radial)?; return Some(Holds::Radial(r, pos(s.axial).unwrap_or(r))); }
        _ => {}
    }
    holds_estimate(joint, estimate)
}
/// The generic estimate, the same every way.
pub fn holds_estimate(joint: bool, estimate: Option<f64>) -> Option<Holds> { pos(estimate).map(|e| if joint { Holds::Radial(e, e) } else { Holds::Axial(e, e) }) }
/// The share of the part's strength a load uses (1 = it breaks).
pub fn strength_use(load: &PartLoad, spec: Option<&PartStrengthSpec>, estimate: Option<f64>) -> Option<f64> {
    let Some(s) = spec.filter(|s| s.source != StrengthSource::Estimate) else { return pos(estimate).map(|e| load.size() / e) };
    let len = match load { PartLoad::Link { length, .. } | PartLoad::Leg { length, .. } => *length, _ => 0.0 };
    let (tension, compression) = match holds(s, matches!(load, PartLoad::Joint { .. }), matches!(load, PartLoad::Link { .. } | PartLoad::Leg { .. }), len, estimate)? {
        Holds::Radial(r, a) => return Some(match load { PartLoad::Joint { radial, axial, .. } => radial / r + axial.abs() / a, _ => load.size() / r }),
        Holds::Axial(t, c) => (t, c),
    };
    let along_of = |x: f64| if x >= 0.0 { x / tension } else { -x / compression };
    match load {
        PartLoad::Joint { .. } | PartLoad::Other { .. } => Some(load.size() / tension),
        PartLoad::Link { axial, .. } => Some(max(along_of(*axial), 0.0)),
        PartLoad::Leg { axial, transverse, length, bending, torsion, axial_out, .. } => {
            let along = max(along_of(*axial), axial_out.map_or(0.0, along_of));
            let (b, t) = (bending.unwrap_or(transverse * length), torsion.unwrap_or(0.0));
            if !(b > 0.0) && !(t > 0.0) { return Some(along); }
            let Some((tube, sec)) = tube_of(s).and_then(|t| section(t.od, t.wall).map(|s| (t, s))) else { return Some(along) };
            Some(along + (hypot2(b, sqrt(0.75) * t) * sec.3) / sec.1 / tube.sy)
        }
    }
}
