//! The car built from its design: every corner's and axle's table, the static loads, the ride height and the springs' preload.
use crate::fault::attempt;
use crate::jsm::*;
use crate::m3::*;
use crate::problem::*;
use crate::segments::{PathKind, G};
use crate::spring::*;
use crate::suspension::characteristics::*;
use crate::suspension::solid_axle::*;
use crate::suspension::travel::fit_free_length;
use crate::suspension::twist_beam::TwistBeam;
use crate::suspension::wishbone::*;
use crate::v3::*;
use crate::vehicle::axle_table::*;
use crate::vehicle::corner_table::*;
use crate::vehicle::frame::*;
use crate::vehicle::vehicle::*;
use serde::{Deserialize, Serialize};
use crate::steer::{SteerNeed, SteerTable};
use crate::steer_torque::SteerLevers;
use std::collections::HashMap;
use std::sync::{Arc, Mutex, OnceLock};

pub type Geometries = CorOpt<CornerGeometry>;
/// The car as built. The corners' own solvers are by design (a corner's root).
#[derive(Clone, Debug)]
pub struct Assembled {
    pub corners: [VehicleCorner; 4], pub ground_y: f64, pub cg: Vec3, pub chars: [Characteristics; 4], pub built: CorOpt<Arc<Corner>>,
    pub frame: Option<FrameRail>, pub shared: Option<Ends<AxleShared>>, pub frame_axis_y: f64,
    /// What is worked out once from the built car and kept with it.
    pub made: Arc<Made>,
}
#[derive(Debug, Default)]
pub struct Made {
    pub steer: OnceLock<Arc<SteerTable>>, pub levers: OnceLock<Option<Arc<SteerLevers>>>, /** Each automatic Switch's inputs' steering. */ pub steer_sets: OnceLock<Arc<Vec<Option<crate::switches::SteerSet>>>>, pub turns: Mutex<HashMap<(PathKind, u64, u64), SteerNeed>>, pub ratings: Mutex<HashMap<(usize, u64), Option<f64>>>,
    /** The grip the car has standing (g). */ pub rest_grip: OnceLock<f64>, pub tires: OnceLock<Arc<[crate::ride::TireRating; 4]>>,
}
fn bump_spec(d: &DesignIn, rate: f64, free_length: f64) -> SpringSpec {
    let mut s = SpringSpec { rate, free_length, bump_stop_length: None, bump_stop_rate: None, bump_stop_kind: None, bump_stop_damping: None };
    if let Some(b) = &d.bump_stop {
        s.bump_stop_length = Some(b.length); s.bump_stop_rate = Some(b.rate);
        s.bump_stop_kind = b.kind.filter(|k| *k != BumpStopKind::Elastic);
        if b.kind == Some(BumpStopKind::Hydraulic) { s.bump_stop_damping = Some(b.damping.unwrap_or(0.0)); }
    }
    s
}
/// A solid axle's wheel's numbers, as its own corner's.
fn axle_wheel_chars(s: &AxleState, c: &AxleCharacteristics, left: bool) -> Characteristics {
    let m = |v: Vec3| if left { v } else { mirror(v) };
    let w = s.wheel(left);
    let (wc, cp) = (m(w.center), m(w.contact));
    let sv = c.side_view_ic;
    let angle = |r: Vec3| sv.filter(|sv| (r.z - sv.z).abs() > 1e-9).map_or(0.0, |sv| atan((sv.y - r.y) / (r.z - sv.z)));
    let nan = f64::NAN;
    Characteristics {
        camber: c.camber.at(left), toe: c.toe.at(left), caster: 0.0, kpi: 0.0, scrub_radius: nan, mechanical_trail: nan, kingpin_offset_at_wheel_center: nan, caster_offset_at_wheel_center: nan,
        wheel_center: wc, contact_point: cp, ground_y: cp.y, half_track: cp.x.abs(), steering_axis: line_through(cp, vec3(cp.x, cp.y + 1.0, cp.z)), steering_axis_at_ground: None,
        instant_axis: None, front_view_ic: None, fvsa: INF, side_view_ic: sv.map(|sv| vec3(wc.x, sv.y, sv.z)), svsa: sv.map_or(INF, |sv| cp.z - sv.z),
        roll_center_height: c.roll_center_height, anti_angle_contact: angle(cp), anti_angle_wheel_center: angle(wc), damper_length: None,
    }
}
/// The car, or none when its geometry can't be built or can't stand at ride height.
pub fn assemble_vehicle(p: &VehicleProblem, geoms: &Geometries) -> Option<Assembled> { attempt(|| assemble(p, geoms)).ok()? }
fn assemble(p: &VehicleProblem, geoms: &Geometries) -> Option<Assembled> {
    let range = [-p.droop.abs(), p.bump.abs()];
    let n = p.table_samples.unwrap_or(21);
    let mut built: CorOpt<Arc<Corner>> = CorOpt::default();
    for k in 0..4 { if let Some(g) = &geoms[k] { built[k] = Some(Arc::new(Corner::new(g.clone()).ok()?)); } }
    for c in (0..4).filter_map(|k| built[k].as_ref()) { if !c.design().solve.converged() { return None; } }
    let root = |id: usize| p.roots[id].k();
    let design = |id: usize| p.designs[root(id)].as_ref();
    let mut chars: [Characteristics; 4] = [characteristics(built[root(0)].as_ref()?.design()), characteristics(built[root(1)].as_ref()?.design()), characteristics(built[root(2)].as_ref()?.design()), characteristics(built[root(3)].as_ref()?.design())];
    let mut axles: [Option<(Arc<AxleTable>, AxleState)>; 2] = [None, None];
    // The same axle's movement again, following its second springs' lower mounts.
    let mut second_axles: [Option<Arc<AxleTable>>; 2] = [None, None];
    for (a, ids) in [[FL, FR], [RL, RR]].into_iter().enumerate() {
        let g = geoms[root(ids[0])].as_ref();
        let samples = 9.max(21.min(n.saturating_sub(4)));
        let extra = if a == 0 { p.drop_links.front } else { p.drop_links.rear };
        let given = p.axles.at(a == 0).clone();
        let second = g.and_then(|g| g.second.as_ref()).map(|u| u.arm_point);
        if given.is_none() && g.is_some_and(|g| g.kind() == SuspensionKind::TwistBeam) {
            let axle = TwistBeam::new(twist_beam_of(g?)).ok()?;
            let d = axle.design();
            if !d.solve.converged() { return None; }
            axles[a] = Some((Arc::new(AxleTable::new(&axle, range, samples, 0.0, extra).ok()?), d));
            if second.is_some() { second_axles[a] = Some(Arc::new(AxleTable::new(&axle, range, samples, 0.0, second).ok()?)); }
            continue;
        }
        let sg = match given { Some(g) => g, None => match g { Some(g) if g.kind().is_beam() => solid_axle_of(g).ok()?, _ => continue } };
        let axle = SolidAxle::new(sg).ok()?;
        let d = axle.design();
        if !d.solve.converged() { return None; }
        let table = AxleTable::new(&axle, range, samples, 0.0, extra).ok()?;
        if second.is_some() { second_axles[a] = Some(Arc::new(AxleTable::new(&axle, range, samples, 0.0, second).ok()?)); }
        let ac = axle_characteristics(&axle, &d);
        for id in ids { chars[id] = axle_wheel_chars(&d, &ac, is_left(id)); }
        axles[a] = Some((Arc::new(table), d));
    }
    let axle_of = |id: usize| axles[id / 2].as_ref();
    let loads = static_corner_loads(p.mass, vec3(p.cg.x, p.cg.height, p.cg.z), p.wheelbase, std::array::from_fn(|k| chars[k].contact_point.x));
    let mut ground = Vec::with_capacity(4);
    for id in 0..4 {
        let d = design(id)?;
        let (y, tilt) = match axle_of(id) { Some((_, s)) => { let w = s.wheel(is_left(id)); (w.contact.y, w.spin_axis.y) } None => { let s = built[root(id)].as_ref()?.design(); (s.points.contact.y, s.spin_axis.y) } };
        ground.push(GroundCorner { contact_y: y, profile: d.profile, model: d.model.clone(), static_load: loads[id], tilt });
    }
    let ground_y = design_ground_y(&ground);
    let frame = frame_rail(&p.roots, p.wheelbase, p.frame_offset, geoms);
    let rest = |id: usize| static_travel_for(ground_y, p.ride_height.corner(id), p.droop, p.bump, frame_bottom_y(&frame, is_front(id))).travel;
    let shared_at = |id: usize| if is_front(id) { &p.shared.front } else { &p.shared.rear };
    let mono = |id: usize| matches!(shared_at(id).heave_spring, HeaveSpring::Monoshock { .. });
    type Key = (usize, Option<(Vec3, crate::solver::Str)>);
    let mut tables: Vec<(Key, Arc<CornerTable>)> = Vec::new();
    // Each movement solved once: the corners that share a design share it.
    let table_of = |made: &mut Vec<(Key, Arc<CornerTable>)>, c: &Corner, root: usize, follow: Option<(Vec3, crate::solver::Str)>| {
        let key: Key = (root, follow);
        if let Some(t) = made.iter().find(|t| t.0 == key) { return t.1.clone(); }
        let t = Arc::new(CornerTable::new(c, 0.0, range, n, key.1.as_ref().map(|(l, on)| TrackedPoint { body: on.clone(), point: *l }).as_ref()));
        made.push((key, t.clone()));
        t
    };
    let mut corners: Vec<VehicleCorner> = Vec::with_capacity(4);
    for id in 0..4 {
        let d = design(id)?;
        let mo = mono(id);
        let (rate, free0) = if mo { (0.0, 0.0) } else { (d.spring_rate, d.free_length) };
        let sprung = max(0.0, loads[id] - d.unsprung_mass * G);
        let grip = p.tire_grip_corners[id].clone().or_else(|| if is_front(id) { None } else { p.tire_grip_rear.clone() });
        let set = &p.settings[id];
        let rigid = axle_of(id).is_none() && d.geometry.kind() == SuspensionKind::Rigid;
        let second = match geoms[root(id)].as_ref().and_then(|g| g.second.as_ref()).filter(|_| !rigid) {
            None => None,
            Some(u) => Some(SecondCorner {
                table: match &second_axles[id / 2] {
                    Some(t) => Table::Axle(t.clone(), is_left(id)),
                    None => Table::Corner(table_of(&mut tables, built[root(id)].as_ref()?, root(id), Some((u.arm_point, u.arm.clone())))),
                },
                chassis: u.chassis, damper: u.damping.clone(),
                spring: u.spring_rate.filter(|r| *r > 0.0).map(|rate| SpringSpec { rate, free_length: u.free_length.unwrap_or(0.0), bump_stop_length: None, bump_stop_rate: None, bump_stop_kind: None, bump_stop_damping: None }),
            }),
        };
        let (table, free_length, rigid) = if let Some((t, _)) = axle_of(id) {
            let tr = rest(id);
            let s0 = t.at(is_left(id), tr, tr);
            let mr = -(s0.own.dl + s0.dl_x);
            (Table::Axle(t.clone(), is_left(id)), if p.auto_preload && !mo && s0.own.l.is_finite() && mr > 1e-6 { s0.own.l + (sprung - second.as_ref().map_or(0.0, |u| { let a = u.at(tr, tr); -u.force(a.l) * (a.dl + a.dl_x) })) / mr / rate } else { free0 }, false)
        } else {
            let c = built[root(id)].as_ref()?;
            let link = if is_front(id) { p.drop_links.front } else { p.drop_links.rear };
            let on = p.drop_link_on.at(is_front(id)).clone().unwrap_or("lca".into());
            let table = table_of(&mut tables, c, root(id), link.map(|l| (l, on)));
            (Table::Corner(table), if p.auto_preload && !mo && !rigid { fit_free_length(c, rate, sprung, rest(id), 0.0) } else { free0 }, rigid)
        };
        corners.push(VehicleCorner {
            table, spring: bump_spec(d, rate, free_length), unsprung_mass: d.unsprung_mass, tire: CornerTire { profile: d.profile, model: d.model.clone(), grip },
            brake: set.brake, drive: set.drive, abs: set.abs != Some(false), abs_low: set.abs_low, damper: if mo { None } else { d.damping.clone() }, rigid, tire_table: None, second,
        });
    }
    let corners: [VehicleCorner; 4] = corners.try_into().ok()?;
    let shared = fit_monoshocks(&p.shared, &corners, |id| design(id).map_or(0.0, |d| max(0.0, loads[id] - d.unsprung_mass * G)), rest, p.auto_preload);
    let mounts: Vec<f64> = (0..4).flat_map(|id| geoms[root(id)].as_ref().map(frame_mounts).unwrap_or_default()).map(|m| m.p.y).collect();
    let frame_axis_y = if mounts.is_empty() { ground_y + p.cg.height / 2.0 } else { mounts.iter().fold(0.0, |a, b| a + b) / mounts.len() as f64 };
    Some(Assembled { corners, ground_y, cg: vec3(p.cg.x, ground_y + p.cg.height, p.cg.z), chars, built, frame, shared, frame_axis_y, made: Default::default() })
}
/// Single-spring axles preloaded to hold the car at its ride height; none when nothing changed.
pub fn fit_monoshocks(shared: &Ends<AxleShared>, corners: &[VehicleCorner; 4], sprung: impl Fn(usize) -> f64, rest: impl Fn(usize) -> f64, auto: bool) -> Option<Ends<AxleShared>> {
    let mut out: Option<Ends<AxleShared>> = None;
    for front in [true, false] {
        let HeaveSpring::Monoshock { rate, preload, damper } = (if front { &shared.front } else { &shared.rear }).heave_spring.clone() else { continue };
        if !auto && preload.is_some() { continue; }
        let need = |id: usize| { let tr = rest(id); let m = corners[id].table.at(tr).dcpm.y; sprung(id) * if m.is_finite() && m > 0.2 { m } else { 1.0 } - rate * tr + corners[id].second.as_ref().map_or(0.0, |u| { let a = u.at(tr, tr); u.force(a.l) * (a.dl + a.dl_x) }) };
        let (a, b) = if front { (need(FL), need(FR)) } else { (need(RL), need(RR)) };
        let o = out.get_or_insert_with(|| shared.clone());
        (if front { &mut o.front } else { &mut o.rear }).heave_spring = HeaveSpring::Monoshock { rate, preload: Some((a + b) / 2.0), damper };
    }
    out
}
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct StaticTravel { pub travel: f64, pub clamped: bool, pub design: f64 }
/// Where each wheel rests for a ride height, inside its travel.
pub fn static_travel_for(ground_y: f64, target: Option<f64>, droop: f64, bump: f64, frame_y: f64) -> StaticTravel {
    let design = -ground_y + frame_y;
    let Some(target) = target.filter(|t| t.is_finite()) else { return StaticTravel { travel: 0.0, clamped: false, design } };
    let want = design - target;
    let travel = min(bump.abs() - 2.0, max(-droop.abs() + 2.0, want));
    StaticTravel { travel, clamped: travel != want, design }
}
/// The ride height as drawn, front and rear.
pub fn design_ride_height(p: &VehicleProblem) -> Ends<f64> {
    let q = VehicleProblem { ride_height: RideHeight::default(), ..p.clone() };
    match assemble_vehicle(&q, &p.geometries()) { None => Ends { front: f64::NAN, rear: f64::NAN }, Some(a) => Ends { front: -a.ground_y + frame_bottom_y(&a.frame, true), rear: -a.ground_y + frame_bottom_y(&a.frame, false) } }
}
