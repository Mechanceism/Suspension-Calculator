//! The car as the app describes it, and as it's built for the solver.
use crate::segments::*;
use crate::spring::SpringSpec;
use crate::tire::geometry::TireProfile;
use crate::tire::magic::*;
use crate::tire::model::TireForceModel;
use crate::v3::*;
use crate::vehicle::aero::AeroInput;
use crate::vehicle::axle_table::*;
use crate::vehicle::brakes::BiasCurve;
use crate::vehicle::corner_table::CornerTable;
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
    #[serde(default)] pub ride: Option<RideSpec>,
    #[serde(default)] pub aero: Option<AirSpec>,
    pub mass: f64, pub wheelbase: f64, pub brake_bias: f64, #[serde(default)] pub brake_bias_curve: Option<BiasCurve>, pub drive_split: f64,
    pub shared: Ends<AxleShared>, #[serde(default)] pub links: Vec<CornerLink>,
    #[serde(default)] pub diff: EndsOpt<DiffType>, #[serde(default)] pub center_diff: DiffType, #[serde(default, rename = "brakeTC")] pub brake_tc: bool,
    #[serde(default)] pub tire_grip: Option<TireGrip>, #[serde(default)] pub brake_limit: Option<BrakeLimit>, #[serde(default)] pub trailer: Option<TrailerSpec>, #[serde(default)] pub rolling_resistance: Option<f64>,
    #[serde(default)] pub torque_reaction: Option<TorqueReaction>, #[serde(default)] pub frame_twist: Option<FrameTwistSpec>,
}
#[derive(Clone, Debug, Serialize, Deserialize)]
pub struct TireIn { pub profile: TireProfile, pub model: TireForceModel, #[serde(default)] pub grip: Option<TireGrip> }
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CornerIn {
    /// The corner's own table, or its axle's (by number) and side.
    #[serde(default)] pub table: Option<CornerTable>, #[serde(default)] pub axle: Option<(usize, bool)>,
    pub spring: SpringSpec, pub unsprung_mass: f64, pub tire: TireIn, #[serde(default)] pub brake: BrakeMount, #[serde(default)] pub drive: DriveMount, #[serde(default)] pub abs: Option<bool>, #[serde(default)] pub abs_low: bool,
    #[serde(default)] pub damper: Option<DamperSpec>, #[serde(default)] pub rigid: bool,
}
/// A built car as JSON (the checks against the first version of the simulation).
#[derive(Clone, Debug, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AssembledIn { pub corners: Vec<CornerIn>, #[serde(default)] pub axles: Vec<AxleTable>, pub ground_y: f64, pub cg: Vec3, #[serde(default)] pub shared: Option<Ends<AxleShared>>, #[serde(default)] pub frame_axis_y: f64 }
#[derive(Clone, Debug)]
pub struct Assembled { pub corners: [VehicleCorner; 4], pub ground_y: f64, pub cg: Vec3, pub shared: Option<Ends<AxleShared>>, pub frame_axis_y: f64 }
impl AssembledIn {
    pub fn build(self) -> Assembled {
        let axles: Vec<Arc<AxleTable>> = self.axles.into_iter().map(Arc::new).collect();
        let corners: Vec<VehicleCorner> = self.corners.into_iter().map(|c| VehicleCorner {
            table: match (c.table, c.axle) { (_, Some((i, left))) => Table::Axle(axles[i].clone(), left), (Some(t), _) => Table::Corner(Arc::new(t)), _ => panic!("a corner without a table") },
            spring: c.spring, unsprung_mass: c.unsprung_mass, tire: CornerTire { profile: c.tire.profile, model: c.tire.model, grip: c.tire.grip }, brake: c.brake, drive: c.drive, abs: c.abs != Some(false), abs_low: c.abs_low, damper: c.damper, rigid: c.rigid, tire_table: None,
        }).collect();
        Assembled { corners: corners.try_into().unwrap(), ground_y: self.ground_y, cg: self.cg, shared: self.shared, frame_axis_y: self.frame_axis_y }
    }
}
/// What a load case asks of the car.
#[derive(Clone, Copy, Debug, Default)]
pub struct CaseLoad { pub lateral_g: f64, pub braking_g: f64, pub accel_g: f64, pub gravity_scale: Option<f64>, pub ground_offset: [f64; 4], pub speed: f64 }
pub fn vehicle_input_of(p: &VehicleProblem, asm: &Assembled, c: &CaseLoad) -> VehicleInput {
    let v = c.speed;
    VehicleInput {
        aero: p.aero.as_ref().filter(|_| v > 0.0).map(|a| AeroInput { model: a.model.clone(), rho: a.rho, speed: v }),
        corners: asm.corners.clone(), total_mass: p.mass, cg: asm.cg, wheelbase: p.wheelbase, ground_y: asm.ground_y,
        lateral_g: c.lateral_g, braking_g: c.braking_g, brake_bias: Some(p.brake_bias), brake_bias_curve: p.brake_bias_curve.clone(), accel_g: c.accel_g, drive_split: Some(p.drive_split),
        shared: asm.shared.clone().unwrap_or_else(|| p.shared.clone()), links: p.links.clone(), gravity_scale: c.gravity_scale.unwrap_or(1.0), ground_offset: c.ground_offset,
        tire_grip: Some(p.tire_grip.clone().unwrap_or_default()), diff: Ends { front: p.diff.front.unwrap_or_default(), rear: p.diff.rear.unwrap_or_default() }, center_diff: p.center_diff,
        brake_limit: p.brake_limit, trailer: p.trailer, rolling_resistance: if v > 0.0 { p.rolling_resistance.unwrap_or(0.0) } else { 0.0 }, speed: Some(v).filter(|&v| v > 0.0), yaw_rate: None,
        lsd_bias: None, overlap: None, brake_tc: p.brake_tc, torque_reaction: p.torque_reaction,
        frame_twist: p.frame_twist.filter(|f| f.stiffness > 0.0).map(|f| FrameTwist { stiffness: f.stiffness, damping: f.damping, axis_y: f.axis_height.map_or(asm.frame_axis_y, |h| asm.ground_y + h) }),
    }
}
/// The time-stepped car on a course.
pub fn world_car(p: &VehicleProblem, asm: &Assembled, map: Arc<crate::surface::SurfaceMap>) -> WorldCar {
    WorldCar::new(&vehicle_input_of(p, asm, &CaseLoad::default()), &WorldSpec { ride: p.ride, air: p.aero.clone(), rolling_resistance: p.rolling_resistance.unwrap_or(0.0) }, map)
}
pub type Segments = Vec<SegmentSpec>;
