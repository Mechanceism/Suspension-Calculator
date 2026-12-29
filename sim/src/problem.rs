//! The car as the app describes it, and as it's built for the solver.
use crate::segments::*;
use crate::assemble::*;
use crate::drives::{Motor, SteerBrake};
use crate::signals::SignalNode;
use crate::solver::Str;
use crate::steer::SteeringSpec;
use crate::steer_torque::SteerSystem;
use crate::suspension::strength::StrengthSettings;
use crate::vehicle::powertrain::Powertrain;
use crate::spring::BumpStopKind;
use crate::suspension::solid_axle::SolidAxleGeometry;
use crate::suspension::wishbone::CornerGeometry;
use crate::tire::geometry::TireProfile;
use crate::tire::magic::*;
use crate::tire::model::TireForceModel;
use crate::tire::thermal::TireCompound;
use crate::v3::*;
use crate::vehicle::aero::AeroInput;
use crate::shimmy_of::ShimmySpec;
use crate::vehicle::brake_thermal::BrakeThermal;
use crate::vehicle::brakes::{BiasCurve, BrakeDetail, BrakeSystem};
use crate::vehicle::torque_reaction::TorqueReaction;
use crate::vehicle::towing::TrailerSpec;
use crate::vehicle::vehicle::*;
use crate::world::*;
use serde::{Deserialize, Serialize};
use std::sync::Arc;

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct FrameTwistSpec { pub stiffness: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub damping: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub axis_height: Option<f64> }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct VehicleProblem {
    #[serde(default)] pub designs: CorOpt<DesignIn>, pub roots: Cor<CornerId>, pub settings: Cor<CornerSetting>, pub cg: CgIn, pub droop: f64, pub bump: f64, pub auto_preload: bool,
    #[serde(default)] pub ride_height: RideHeight, #[serde(default)] pub frame_offset: Option<f64>, #[serde(default)] pub drop_links: Ends<Option<Vec3>>, #[serde(default)] pub drop_link_on: EndsOpt<Str>,
    #[serde(default)] pub axles: EndsOpt<SolidAxleGeometry>, #[serde(default)] pub table_samples: Option<usize>, #[serde(default)] pub tire_grip_rear: Option<TireGrip>, #[serde(default)] pub tire_grip_corners: CorOpt<TireGrip>,
    #[serde(default)] pub ride: Option<RideSpec>,
    #[serde(default)] pub aero: Option<AirSpec>,
    pub mass: f64, pub wheelbase: f64, pub brake_bias: f64, #[serde(default)] pub brake_bias_curve: Option<BiasCurve>, pub drive_split: f64,
    pub shared: Ends<AxleShared>, #[serde(default)] pub links: Vec<CornerLink>,
    #[serde(default)] pub diff: EndsOpt<DiffType>, #[serde(default)] pub center_diff: DiffType, #[serde(default, rename = "brakeTC")] pub brake_tc: bool,
    #[serde(default)] pub tire_grip: Option<TireGrip>, #[serde(default)] pub brake_limit: Option<BrakeLimit>, #[serde(default)] pub trailer: Option<TrailerSpec>, #[serde(default)] pub rolling_resistance: Option<f64>,
    #[serde(default)] pub torque_reaction: Option<TorqueReaction>, #[serde(default)] pub frame_twist: Option<FrameTwistSpec>,
    #[serde(default)] pub steering: Option<SteeringSpec>, #[serde(default)] pub steer_system: Option<SteerSystem>, #[serde(default)] pub pneumatic_trail: Option<f64>, #[serde(default)] pub powertrain: Option<Powertrain>, #[serde(default)] pub motors: Vec<Motor>,
    #[serde(default)] pub handbrake: Option<Vec<CornerId>>, #[serde(default)] pub steer_brakes: Vec<SteerBrake>, #[serde(default)] pub signals: Vec<SignalNode>, /** The Switches that work by themselves. */ #[serde(default)] pub switches: Vec<crate::switches::AutoSwitch>, #[serde(default)] pub strength: Option<StrengthSettings>,
    #[serde(default)] pub seat: Option<Seat>, #[serde(default)] pub tire_compound: EndsOpt<TireCompound>, #[serde(default)] pub tire_compound_corners: CorOpt<TireCompound>,
    #[serde(default)] pub brake_thermal: Option<BrakeThermal>, #[serde(default)] pub brake_detail: Option<BrakeParts>, #[serde(default)] pub shimmy: Option<ShimmySpec>,
}
/// The brake system's parts, for the pedal's travel.
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BrakeParts { pub system: BrakeSystem, pub detail: BrakeDetail }
/// Where the driver sits, from the center of gravity (mm).
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(default)]
pub struct Seat { pub above: f64, pub ahead: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct CgIn { pub x: f64, pub height: f64, pub z: f64 }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
pub struct BumpStop { pub length: f64, pub rate: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub kind: Option<BumpStopKind>, #[serde(default, skip_serializing_if = "Option::is_none")] pub damping: Option<f64> }
/// One corner's design; other corners can copy it.
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct DesignIn {
    pub geometry: CornerGeometry, pub profile: TireProfile, pub model: TireForceModel, #[serde(with = "crate::json::nan")] pub spring_rate: f64, #[serde(with = "crate::json::nan")] pub free_length: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub bump_stop: Option<BumpStop>, pub unsprung_mass: f64, #[serde(default, skip_serializing_if = "Option::is_none")] pub damping: Option<DamperSpec>,
}
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerSetting { pub brake: BrakeMount, pub drive: DriveMount, #[serde(default, skip_serializing_if = "Option::is_none")] pub abs: Option<bool>, #[serde(default)] pub abs_low: bool }
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct RideHeight { #[serde(default, skip_serializing_if = "Option::is_none")] pub front: Option<f64>, #[serde(default, skip_serializing_if = "Option::is_none")] pub rear: Option<f64>, #[serde(default, skip_serializing_if = "none_set")] pub corners: CorOpt<f64> }
fn none_set(c: &CorOpt<f64>) -> bool { (0..4).all(|k| c[k].is_none()) }
impl RideHeight { /** A corner's own ride height. */ pub fn corner(&self, id: usize) -> Option<f64> { (if is_front(id) { self.front } else { self.rear }).map(|a| a + self.corners[id].unwrap_or(0.0)) } }
impl VehicleProblem {
    pub fn geometries(&self) -> CorOpt<CornerGeometry> { let mut o = CorOpt::default(); for k in 0..4 { o[k] = self.designs[k].as_ref().map(|d| { let mut g = d.geometry.clone(); if let Some(u) = &mut g.second { u.main_rate = Some(d.spring_rate); } g }); } o }
}
/// What a load case asks of the car.
#[derive(Clone, Copy, Debug, Default)]
pub struct CaseLoad { pub lateral_g: f64, pub braking_g: f64, pub accel_g: f64, pub gravity_scale: Option<f64>, pub ground_offset: [f64; 4], pub speed: f64 }
pub fn vehicle_input_of(p: &VehicleProblem, asm: &Assembled, c: &CaseLoad) -> VehicleInput {
    let v = c.speed;
    VehicleInput {
        aero: p.aero_at(v).filter(|_| v > 0.0).map(|a| AeroInput { model: a.model.clone(), rho: a.rho, speed: v }),
        corners: asm.corners.clone(), total_mass: p.mass, cg: asm.cg, wheelbase: p.wheelbase, ground_y: asm.ground_y,
        lateral_g: c.lateral_g, braking_g: c.braking_g, brake_bias: Some(p.brake_bias), brake_bias_curve: p.brake_bias_curve.clone(), accel_g: c.accel_g, drive_split: Some(p.drive_split),
        shared: asm.shared.clone().unwrap_or_else(|| p.shared.clone()), links: p.links.clone(), gravity_scale: c.gravity_scale.unwrap_or(1.0), ground_offset: c.ground_offset,
        tire_grip: Some(p.tire_grip.clone().unwrap_or_default()), diff: Ends { front: p.diff.front.unwrap_or_default(), rear: p.diff.rear.unwrap_or_default() }, center_diff: p.center_diff,
        brake_limit: p.brake_limit, trailer: p.trailer, rolling_resistance: if v > 0.0 { p.rolling_resistance.unwrap_or(0.0) } else { 0.0 }, speed: Some(v).filter(|&v| v > 0.0), yaw_rate: None,
        lsd_bias: None, overlap: None, brake_tc: p.brake_tc, torque_reaction: p.torque_reaction,
        frame_twist: p.frame_twist.filter(|f| f.stiffness > 0.0).map(|f| FrameTwist { stiffness: f.stiffness, damping: f.damping, axis_y: f.axis_height.map_or(asm.frame_axis_y, |h| asm.ground_y + h) }),
    }
}
/// The aero of every automatic Switch's inputs, one after another.
pub fn air_sets(p: &VehicleProblem) -> Vec<Option<AirSpec>> { p.switches.iter().flat_map(|s| s.sets.iter().map(|x| x.aero.clone())).collect() }
/// The time-stepped car on a course.
pub fn world_car(p: &VehicleProblem, asm: &Assembled, map: Arc<crate::surface::SurfaceMap>) -> WorldCar {
    WorldCar::new(&vehicle_input_of(p, asm, &CaseLoad::default()), &WorldSpec { ride: p.ride, air: p.aero.clone(), air_sets: air_sets(p), rolling_resistance: p.rolling_resistance.unwrap_or(0.0) }, map)
}
pub type Segments = Vec<SegmentSpec>;
