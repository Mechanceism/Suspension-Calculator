//! The rest of the table of calls.rs: the steady solver, the corner and its parts, the tire, the air, the brakes and the engine.
use crate::keep::*;
use crate::spring::*;
use crate::steer::*;
use crate::suspension::{arm::*, characteristics::*, compliance::*, effort::*, part_forces::*, solid_axle::*, steering::*, strength::*, travel::*, twist_beam::*, wishbone::*};
use crate::tire::{fit::*, geometry::*, grip::*, magic, magic::{MFInputs, TireGrip}, model::*, thermal::*, tir, tir::{TirInputs, TirModel}};
use crate::v3::*;
use crate::vehicle::{aero::*, axle_table::*, brake_thermal::*, brakes::*, corner_table::*, drop_energy::*, frame::*, powertrain::*, rollover::*, shimmy::*, steer_return::*, torque_reaction::*, towing::*, vehicle::*};
use crate::solver::Poses;
use crate::{obj, table};
use serde::Deserialize;
use std::sync::Arc;

type C = K<Arc<Corner>>;
type E = Ends<f64>;
#[derive(Deserialize)] struct AxleOf { #[serde(alias = "table")] axle: K<Arc<AxleTable>>, side: String }
#[derive(Deserialize)] #[serde(untagged)] enum TableIn { Corner(K<Arc<CornerTable>>), Axle(AxleOf) }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
pub struct CornerIn {
    id: CornerId, table: TableIn, #[serde(default)] axle: Option<AxleOf>, spring: SpringSpec, unsprung_mass: f64, tire: TireIn, #[serde(default)] brake: BrakeMount, #[serde(default)] drive: DriveMount,
    #[serde(default)] abs: Option<bool>, #[serde(default)] abs_low: bool, #[serde(default)] damper: Option<DamperSpec>, #[serde(default)] rigid: bool, #[serde(default)] second: Option<SecondIn>,
}
#[derive(Deserialize)] struct SecondIn { table: TableIn, chassis: Vec3, #[serde(default)] spring: Option<SpringSpec>, #[serde(default)] damper: Option<DamperSpec> }
#[derive(Deserialize)] struct TireIn { profile: TireProfile, model: TireForceModel, #[serde(default)] grip: Option<TireGrip> }
impl CornerIn {
    pub fn corner(self) -> VehicleCorner {
        let axle = |a: AxleOf| Table::Axle((*a.axle.0).clone(), a.side == "L");
        let table = match (self.axle, self.table) { (Some(a), _) => axle(a), (None, TableIn::Axle(a)) => axle(a), (None, TableIn::Corner(t)) => Table::Corner((*t.0).clone()) };
        VehicleCorner { table, spring: self.spring, unsprung_mass: self.unsprung_mass, tire: CornerTire { profile: self.tire.profile, model: self.tire.model, grip: self.tire.grip }, brake: self.brake, drive: self.drive, abs: self.abs != Some(false), abs_low: self.abs_low, damper: self.damper, rigid: self.rigid, tire_table: None,
            second: self.second.map(|u| SecondCorner { table: match u.table { TableIn::Axle(a) => Table::Axle((*a.axle.0).clone(), a.side == "L"), TableIn::Corner(t) => Table::Corner((*t.0).clone()) }, chassis: u.chassis, spring: u.spring, damper: u.damper }) }
    }
}
#[derive(Deserialize)] struct OverlapIn { #[serde(default)] drive: f64, #[serde(default, rename = "pedalBrake")] pedal_brake: f64, #[serde(default)] brake: CorOpt<f64>, #[serde(default)] cut: Vec<CornerId> }
/// The steady solver's car as the page writes it.
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
pub struct InputIn {
    #[serde(default)] links: Vec<CornerLink>, corners: Vec<CornerIn>, total_mass: f64, cg: Vec3, wheelbase: f64, ground_y: f64, #[serde(rename = "lateralG")] lateral_g: f64, #[serde(default, rename = "brakingG")] braking_g: f64,
    #[serde(default)] brake_bias: Option<f64>, #[serde(default)] brake_bias_curve: Option<BiasCurve>, #[serde(default, rename = "accelG")] accel_g: f64, #[serde(default)] drive_split: Option<f64>, #[serde(default)] shared: Option<Ends<AxleShared>>,
    #[serde(default)] gravity_scale: Option<f64>, #[serde(default)] ground_offset: CorOpt<f64>, #[serde(default)] tire_grip: Option<TireGrip>, #[serde(default)] brake_limit: Option<BrakeLimit>, #[serde(default)] trailer: Option<TrailerSpec>,
    #[serde(default)] rolling_resistance: Option<f64>, #[serde(default)] speed: Option<f64>, #[serde(default)] yaw_rate: Option<f64>, #[serde(default)] aero: Option<AeroInput>, #[serde(default)] diff: EndsOpt<DiffType>, #[serde(default)] center_diff: DiffType,
    #[serde(default)] lsd_bias: Option<f64>, #[serde(default)] overlap: Option<OverlapIn>, #[serde(default, rename = "brakeTC")] brake_tc: bool, #[serde(default)] torque_reaction: Option<TorqueReaction>, #[serde(default)] frame_twist: Option<FrameTwist>,
}
impl InputIn {
    pub fn input(self) -> Result<VehicleInput, String> {
        let mut at: [Option<VehicleCorner>; 4] = Default::default();
        for c in self.corners { let k = c.id.k(); at[k] = Some(c.corner()); }
        let [Some(a), Some(b), Some(c), Some(d)] = at else { return Err("A car has four corners.".into()) };
        Ok(VehicleInput {
            links: self.links, corners: [a, b, c, d], total_mass: self.total_mass, cg: self.cg, wheelbase: self.wheelbase, ground_y: self.ground_y, lateral_g: self.lateral_g, braking_g: self.braking_g, brake_bias: self.brake_bias, brake_bias_curve: self.brake_bias_curve,
            accel_g: self.accel_g, drive_split: self.drive_split, shared: self.shared.unwrap_or_default(), gravity_scale: self.gravity_scale.unwrap_or(1.0), ground_offset: std::array::from_fn(|k| self.ground_offset[k].unwrap_or(0.0)), tire_grip: self.tire_grip,
            brake_limit: self.brake_limit, trailer: self.trailer, rolling_resistance: self.rolling_resistance.unwrap_or(0.0), speed: self.speed, yaw_rate: self.yaw_rate, aero: self.aero, diff: Ends { front: self.diff.front.unwrap_or_default(), rear: self.diff.rear.unwrap_or_default() },
            center_diff: self.center_diff, lsd_bias: self.lsd_bias, overlap: self.overlap.map(|o| Overlap { drive: o.drive, pedal_brake: o.pedal_brake, brake: std::array::from_fn(|k| o.brake[k].unwrap_or(0.0)), cut: std::array::from_fn(|k| o.cut.contains(&CornerId::of(k))) }),
            brake_tc: self.brake_tc, torque_reaction: self.torque_reaction, frame_twist: self.frame_twist,
        })
    }
}
#[derive(Deserialize, Default)] #[serde(rename_all = "camelCase", default)] struct SolveAsk { guess: Option<ChassisPose>, corner_guess: CorOpt<f64>, max_iterations: Option<usize>, heave_only: bool }
#[derive(Deserialize)] struct SideIn { contact: Vec3, #[serde(default)] ic: Option<Vec3>, #[serde(default)] dir: Option<Vec3> }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct GroundIn { contact_y: f64, profile: TireProfile, model: TireForceModel, static_load: f64, tilt: f64 }
#[derive(Deserialize)] #[serde(default, rename_all = "camelCase")] struct InputsIn { travel: f64, arm_angle: f64, rack: f64, driver: TravelDriver }
impl Default for InputsIn { fn default() -> Self { InputsIn { travel: 0.0, arm_angle: 0.0, rack: 0.0, driver: Default::default() } } }
impl InputsIn { fn inputs(self) -> CornerInputs { CornerInputs { travel: self.travel, arm_angle: self.arm_angle, rack: self.rack, driver: self.driver } } }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct CapsIn { x: f64, y: f64, #[serde(default)] slide_x: f64, #[serde(default)] slide_y: f64 }
#[derive(Deserialize)] struct TubeIn { od: f64, wall: f64, #[serde(rename = "yieldMPa")] yield_mpa: f64, #[serde(rename = "modulusGPa")] modulus_gpa: f64 }
#[derive(Deserialize)] struct Ground { point: Vec3, normal: Vec3 }
#[derive(Deserialize)] struct Samples { points: Vec<Vec3>, weights: Vec<f64> }
#[derive(Deserialize)] #[serde(untagged)] enum RackAxis { Mechanism(SteeringMechanism), Axis(Vec3) }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct ParkAsk { c_factor: f64, load: f64, #[serde(default)] tire: Option<EffortTire>, #[serde(default)] mu: Option<f64> }
#[derive(Deserialize)] #[serde(untagged)] enum MechOf { Built(C), Parts(MechParts) }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct MechParts { rack_axis: Vec3, geometry: CornerGeometry }
/// What sharing an axle's braking reads of a car.
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct BrakesIn { corners: Vec<BrakeEndIn>, #[serde(default)] diff: EndsOpt<DiffType>, #[serde(default)] lsd_bias: Option<f64> }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct BrakeEndIn { id: CornerId, #[serde(default)] brake: BrakeMount, #[serde(default)] drive: DriveMount, #[serde(default)] abs: Option<bool>, #[serde(default)] abs_low: bool }
#[derive(Deserialize)] struct AirState { rh: E, #[serde(default)] rh0: Option<E>, #[serde(default)] yaw: f64, #[serde(default)] roll: f64, wheelbase: f64, #[serde(default, rename = "dragZ")] drag_z: Option<f64> }
#[derive(Deserialize, Default)] #[serde(default)] struct Lean { roll: f64, sideslip: f64 }
#[derive(Deserialize, Default)] #[serde(default)] struct KickAsk { imbalance: Option<f64> }
#[derive(Deserialize)] struct FrameOf { roots: Cor<CornerId>, wheelbase: f64, #[serde(default, rename = "frameOffset")] frame_offset: Option<f64> }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct AirPose { #[serde(default)] aero: Option<AeroInput>, ground_y: f64, wheelbase: f64, cg: Vec3 }
fn pair(e: E) -> (f64, f64) { (e.front, e.rear) }
fn at_table(s: CornerSampleAt) -> Raw { obj! { wc: s.wc, cp: s.cp, axis: s.axis, L: s.l, ex: s.ex, dwc: s.dwc, dcp: s.dcp, dcpm: s.dcpm, dL: s.dl, dex: s.dex } }
fn axle_state(axle: &dyn TwoTravelAxle, i: AxleInputs, from: Option<Poses>) -> AxleState { axle.solve(i, from.as_ref()) }
fn axle_table(t: Result<AxleTable, String>) -> Result<Raw, String> { let t = t?; Ok(obj! { lo: t.lo, hi: t.hi, hasExtra: t.has_extra, id: keep(Arc::new(t)) }) }

pub fn call(name: &str, args: &str) -> Result<String, String> {
    table! { name, args, crate::calls_run::call(name, args);
        // The steady solver.
        "solveVehicle"(i: InputIn, o: Option<SolveAsk>) => { let o = o.unwrap_or_default(); solve_vehicle(&i.input()?, &VehicleSolveOptions { guess: o.guess, corner_guess: std::array::from_fn(|k| o.corner_guess[k]), max_iterations: o.max_iterations, heave_only: o.heave_only }) };
        "vehicleAt"(i: InputIn, pose: ChassisPose, travel: Cor<f64>, status: Option<CorOpt<CornerStatus>>) => vehicle_at(&i.input()?, pose, std::array::from_fn(|k| travel[k]), status.map(|s| std::array::from_fn(|k| s[k].unwrap_or(CornerStatus::Ok))));
        "liftedUnexpectedly"(i: InputIn, r: VehicleResult) => lifted_unexpectedly(&i.input()?, &r);
        "forceSetup"(i: InputIn) => { let f = force_setup(&i.input()?); obj! { gs: f.gs, W: f.w, latTotal: f.lat_total, brakeTotal: f.brake_total, driveTotal: f.drive_total, aZ: f.a_z, driveShares: Cor::from_fn(|k| f.drive_shares[k]), frontLatShare: f.front_lat_share, notes: f.notes, unmet: f.unmet, brakePedal: f.brake_pedal, hitch: f.hitch } };
        "tireForcesFor"(i: InputIn, loads: Cor<f64>, caps: Option<Cor<CapsIn>>) => { let i = i.input()?; let caps: Option<[TireCaps; 4]> = caps.map(|c| std::array::from_fn(|k| TireCaps { y: c[k].y, x: c[k].x, slide_y: c[k].slide_y, slide_x: c[k].slide_x, fz: 0.0, gamma: 0.0, pressure: None })); let f = tire_forces_for(&i, &force_setup(&i), &std::array::from_fn(|k| loads[k]), caps.as_ref()); Cor::from_fn(|k| obj! { lateral: f[k].lateral, brake: f[k].brake, drive: f[k].drive, aZ: f[k].a_z, couple: f[k].couple }) };
        "brakeSplit"(i: BrakesIn, l: CornerId, r: CornerId, loads: Cor<f64>) => {
            let end = |id: CornerId| i.corners.iter().find(|c| c.id == id).map(|c| BrakeEnd { brake: c.brake, drive: c.drive, abs: c.abs != Some(false), abs_low: c.abs_low }).ok_or("A car has four corners.");
            split_between(end(l)?, end(r)?, i.diff.at(is_front(l.k())).unwrap_or_default(), i.lsd_bias, loads[l.k()], loads[r.k()])
        };
        "shareLateral"(f: f64, fx: [f64; 2], cap: [f64; 2], cap_x: Option<[f64; 2]>) => { let (fy, u) = share_lateral(f, fx, cap, cap_x.unwrap_or(cap)); obj! { fy: fy, u: u } };
        "lockedAxleForces"(drive: f64, u: f64, yaw: f64, half: [f64; 2], loads: [f64; 2], peaks: Option<[f64; 2]>) => locked_axle_forces(drive, u, yaw, half, loads, peaks);
        "driveBand"(center: Option<DiffType>, split: f64) => drive_band(center.unwrap_or_default(), split);
        "curveForce"(pts: Vec<(f64, f64)>, s: f64) => curve_force(&pts, s);
        "blendCurves"(soft: Vec<(f64, f64)>, firm: Vec<(f64, f64)>, t: f64) => blend_curves(&soft, &firm, t);
        "damperForce"(d: DamperSpec, v: f64) => damper_force(&d, v);
        "damperForces"(d: DamperSpec, vs: Vec<f64>) => vs.iter().map(|&v| damper_force(&d, v)).collect::<Vec<_>>();
        "barArmAngle"(e: BarEnds, m0: Vec3, m: Vec3) => bar_arm_angle(&e, m0, m).map(|(angle, d_m)| obj! { angle: angle, dM: d_m });
        "linkForceAt"(links: Option<Vec<CornerLink>>, id: CornerId, q: f64, travel: Cor<f64>) => link_force(&links.unwrap_or_default(), id.k(), q, |k| travel[k]);
        "sharedForce"(c: CornerIn, partner: Option<CornerIn>, axle: AxleShared, q: f64, other: f64) => shared_force(&c.corner(), partner.map(|p| p.corner()).as_ref(), &axle, q, other);
        "staticCornerLoads"(m: f64, cg: Vec3, wheelbase: f64, x: Cor<f64>) => { let l = static_corner_loads(m, cg, wheelbase, std::array::from_fn(|k| x[k])); Cor::from_fn(|k| l[k]) };
        "axleRollCenter"(l: SideIn, r: SideIn) => { let s = |s: SideIn| RollSide { contact: s.contact, ic: s.ic, dir: s.dir }; axle_roll_center(&s(l), &s(r)).map(|(x, y)| obj! { x: x, y: y }) };
        "designGroundY"(corners: Vec<GroundIn>) => design_ground_y(&corners.into_iter().map(|c| GroundCorner { contact_y: c.contact_y, profile: c.profile, model: c.model, static_load: c.static_load, tilt: c.tilt }).collect::<Vec<_>>());
        "aeroLoadsAt"(i: AirPose, pose: ChassisPose, yaw: Option<f64>) => i.aero.map(|a| aero_loads_at(&a, i.ground_y, i.wheelbase, i.cg, &pose, yaw.unwrap_or(0.0))).unwrap_or_default();
        "rolloverStats"(i: InputIn, inertia: f64) => rollover_stats(&i.input()?, inertia);
        "springEnergy"(s: SpringSpec, l: f64) => spring_energy(&s, l);
        "dropEnergy"(i: InputIn, rest: VehicleResult, k: Option<f64>) => drop_energy(&i.input()?, &rest, k.unwrap_or(1.0));
        "calibrationFor"(d: DropEnergy, real: f64, mass: f64) => calibration_for(&d, real, mass);

        // Tables of a wheel's movement.
        "cornerTableAt"(t: K<Arc<CornerTable>>, q: f64) => at_table(t.at(q));
        "axleTable"(a: K<SolidAxle>, range: [f64; 2], n: Option<usize>, rack: Option<f64>, extra: Option<Vec3>) => axle_table(AxleTable::new(&*a, range, n.unwrap_or(17), rack.unwrap_or(0.0), extra))?;
        "beamTable"(a: K<TwistBeam>, range: [f64; 2], n: Option<usize>, rack: Option<f64>, extra: Option<Vec3>) => axle_table(AxleTable::new(&*a, range, n.unwrap_or(17), rack.unwrap_or(0.0), extra))?;
        "axleTableAt"(t: K<Arc<AxleTable>>, side: String, own: f64, other: f64) => { let s = t.at(side == "L", own, other); let o = s.own; obj! { wc: o.wc, cp: o.cp, axis: o.axis, L: o.l, ex: o.ex, dwc: o.dwc, dcp: o.dcp, dcpm: o.dcpm, dL: o.dl, dex: o.dex, dwcX: s.dwc_x, dcpmX: s.dcpm_x, dLX: s.dl_x, dexX: s.dex_x } };

        // The corner.
        "cornerData"(c: C) => obj! { rackAxis: c.rack_axis, kind: c.kind, bodies: c.bodies };
        "cornerDesign"(c: C) => c.design();
        "cornerSolve"(c: C, i: InputsIn, from: Option<Poses>) => c.solve(&i.inputs(), from.as_ref());
        "cornerSweep"(c: C, values: Vec<f64>, all: Vec<InputsIn>) => { let all: Vec<CornerInputs> = all.into_iter().map(|i| i.inputs()).collect(); c.sweep(&values, |v| all[values.iter().position(|x| *x == v).unwrap_or(0)]) };
        "cornerSolveAxle"(c: C, i: AxleInputs, from: Option<Poses>) => { let (left, right, axle) = c.solve_axle(i, from.as_ref())?; obj! { left: left, right: right, axle: axle } };
        "cornerMountBody"(c: C, body: String) => c.mount_body(&body).to_string();
        "cornerPointOn"(c: C, s: CornerState, body: String, p: Vec3) => c.point_on(&s, &body, p);
        "cornerDesignPointOf"(c: C, s: CornerState, body: String, p: Vec3) => c.design_point_of(&s, &body, p);
        "cornerCompliance"(c: C, s: CornerState, stiff: Option<BushingStiffness>) => c.compliance(&s, &stiff.unwrap_or_default());
        "cornerPartForces"(c: C, s: CornerState, f: Vec<Vec3>) => c.part_forces(&s, &f);
        "cornerPartLoads"(c: C, s: CornerState, f: Vec<Vec3>) => c.part_loads(&s, &f);
        "cornerPartLoadsBasis"(c: C, s: CornerState, f: Vec3) => c.part_load_basis(&s).map(|b| c.loads_from(&b, f));
        "cornerLoadRatings"(c: C, extra: Option<ByPart<f64>>) => c.load_ratings(extra.as_ref()).map(|r| r.0);
        "cornerPartRatings"(c: C, extra: Option<ByPart<f64>>) => c.part_ratings(extra.as_ref()).map(|r| r.0);
        "cornerPartStrength"(c: C, limit: Option<f64>, grip: Option<f64>, extra: Option<ByPart<f64>>) => c.part_strength(limit.unwrap_or(4.5), grip.unwrap_or(2.0), extra.as_ref());
        "cornerPartPoint"(c: C, part: String, p: CornerPoints) => c.part_point(&part, &p);
        "multiLinks"(g: CornerGeometry) => multi_links(&g).iter().map(|l| obj! { name: l.0, chassis: l.1, upright: l.2 }).collect::<Vec<_>>();
        "virtualPivot"(a1: Vec3, b1: Vec3, a2: Vec3, b2: Vec3) => virtual_pivot(a1, b1, a2, b2);
        "solidAxleOf"(g: CornerGeometry) => solid_axle_of(&g)?;
        "twistBeamOf"(g: CornerGeometry) => twist_beam_of(&g);
        "wattsOf"(pivot: Vec3, top: Vec3) => watts_of(pivot, top);
        "characteristics"(s: CornerState) => characteristics(&s);
        "screwAxis"(p: CornerPoints) => link_twist(&p).map(|(w, v)| obj! { w: w, v: v });

        // Two wheels on one axle.
        "solidAxle"(g: SolidAxleGeometry) => keep(SolidAxle::new(g)?);
        "solidAxleSolve"(a: K<SolidAxle>, i: Option<AxleInputs>, from: Option<Poses>) => axle_state(&*a, i.unwrap_or_default(), from);
        "solidAxleCompliance"(a: K<SolidAxle>, i: AxleInputs, stiff: Option<BushingStiffness>) => a.compliance(i, &stiff.unwrap_or_default());
        "axleCharacteristics"(a: K<SolidAxle>, s: AxleState) => axle_characteristics(&a, &s);
        "twistBeam"(g: TwistBeamGeometry) => keep(TwistBeam::new(g)?);
        "twistBeamSolve"(a: K<TwistBeam>, i: Option<AxleInputs>, from: Option<Poses>) => axle_state(&*a, i.unwrap_or_default(), from);

        // Its spring, steering and strength.
        "springForce"(s: SpringSpec, l: f64) => spring_force(&s, l);
        "damperTravelLimits"(c: C, min: f64, max: f64, rack: Option<f64>, range: Option<f64>) => damper_travel_limits(&c, min, max, rack.unwrap_or(0.0), range.unwrap_or(250.0));
        "wheelLoadAt"(c: C, s: SpringSpec, travel: f64, rack: Option<f64>, warm: Option<Poses>) => wheel_load_at(&c, &s, travel, rack.unwrap_or(0.0), warm.as_ref());
        "solveEquilibrium"(c: C, s: SpringSpec, load: f64, range: [f64; 2], rack: Option<f64>, guess: Option<f64>) => solve_equilibrium(&c, &s, load, range, rack.unwrap_or(0.0), guess);
        "fitFreeLength"(c: C, rate: f64, load: f64, travel: Option<f64>, rack: Option<f64>) => fit_free_length(&c, rate, load, travel.unwrap_or(0.0), rack.unwrap_or(0.0));
        "rideMetrics"(wheel: f64, tire: f64, mass: f64) => ride_metrics(wheel, tire, mass);
        "dampingRatio"(c: f64, mr: f64, rate: f64, mass: f64) => damping_ratio(c, mr, rate, mass);
        "dampingForRatio"(z: f64, mr: f64, rate: f64, mass: f64) => damping_for_ratio(z, mr, rate, mass);
        "headingAngle"(a: Vec3) => heading_angle(a);
        "lowerArmAngle"(g: CornerGeometry, s: CornerState) => lower_arm_angle(&g, &s);
        "steeringArmLever"(s: CornerState) => steering_arm_lever(&s);
        "steeringLoads"(s: CornerState, contact: Vec3, f: TireForces, axis: RackAxis, c: f64) => steering_loads(&s, contact, &f, &match axis { RackAxis::Mechanism(m) => m, RackAxis::Axis(axis) => SteeringMechanism::Rack { axis } }, c);
        "parkingTorque"(s: Samples, axis: Vec3, vertical: f64, mu: f64) => parking_torque(&s.points, &s.weights, axis, vertical, mu);
        "centerLinkPose"(c: CenterLinkGeometry, angle: f64) => center_link_pose(&c, angle).map(|(r, a, a0)| obj! { R: r, A: a, A0: a0 });
        "steeringMechanism"(c: MechOf, input: Option<f64>) => { let at = input.unwrap_or(0.0); match &c { MechOf::Built(c) => steering_mechanism(c.rack_axis, &c.geometry, at), MechOf::Parts(c) => steering_mechanism(c.rack_axis, &c.geometry, at) } };
        "steeringEffort"(c: C, s: CornerState, e: EffortSpec, recenter: Option<bool>) => steering_effort(&c, &s, &e, recenter.unwrap_or(false));
        "tieRodParkingForce"(c: C, s: CornerState, a: ParkAsk) => tie_rod_parking_force(&c, &s, a.c_factor, a.load, a.tire, a.mu);
        "wheelSteerAngle"(c: C, rack: f64) => wheel_steer_angle(&c, rack);
        "rackForWheelAngle"(c: C, angle: f64, mode: String) => rack_for_wheel_angle(&c, angle, mode == "span");
        "tubeSection"(od: f64, wall: f64) => section(od, wall).map(|s| obj! { area: s.0, inertia: s.1, gyration: s.2, c: s.3 });
        "tubeAxialStrength"(t: TubeIn, len: f64) => tube_strength(t.od, t.wall, t.yield_mpa, t.modulus_gpa, len).map(|s| obj! { tension: s.0, compression: s.1, mode: s.2 });
        "strengthForces"(spec: Option<PartStrengthSpec>, kind: String, len: f64, estimate: Option<f64>) => spec.map_or(holds_estimate(kind == "joint", estimate), |s| holds(&s, kind == "joint", kind == "link" || kind == "leg", len, estimate)).map(|h| match h { Holds::Axial(t, c) => obj! { tension: t, compression: c }, Holds::Radial(r, a) => obj! { radial: r, axial: a } });
        "tireForceInCorner"(axis: Vec3, left: bool, fx: f64, fy: f64, load: f64) => tire_force_in_corner(axis, left, fx, fy, load);
        "strengthUse"(l: PartLoad, spec: Option<PartStrengthSpec>, estimate: Option<f64>) => strength_use(&l, spec.as_ref(), estimate);
        "loadSize"(l: PartLoad) => l.size();
        "armMetrics"(a: ArmPoints) => arm_metrics(&a);

        // The tire.
        "sliceRadius"(p: TireProfile, s: f64) => slice_radius(&p, s);
        "localPatch"(p: TireProfile, h0: f64, tilt: f64, sampled: Option<bool>) => local_patch(&p, h0, tilt, sampled != Some(false));
        "roadPatch"(p: TireProfile, h0: f64, tilt: f64, rise: Fun, up: f64, step: Option<f64>) => { let r = road_patch(&p, h0, tilt, |s, x, d| rise.at3(s, x, d), up, step.unwrap_or(50.0)); obj! { patch: r.patch, flat: r.flat, lean: r.lean, x: r.x, y: r.y } };
        "airVolume"(p: TireProfile) => air_volume(&p);
        "contactPatch"(center: Vec3, axis: Vec3, g: Ground, p: TireProfile, n: Option<usize>) => contact_patch(center, axis, g.point, g.normal, &p, n.unwrap_or(40));
        "patchSamples"(center: Vec3, axis: Vec3, g: Ground, p: TireProfile, ns: Option<usize>, nt: Option<usize>) => { let (points, weights) = patch_samples(center, axis, g.point, g.normal, &p, ns.unwrap_or(40), nt.unwrap_or(16)); obj! { points: points, weights: weights } };
        "patchGrip"(center: Vec3, axis: Vec3, g: Ground, p: TireProfile, load: f64, m: GripModel) => patch_grip(center, axis, g.point, g.normal, &p, load, &m);
        "mfLateral"(m: TireGrip, alpha: f64, i: MFInputs) => magic::lateral(&m, alpha, &i);
        "mfLongitudinal"(m: TireGrip, kappa: f64, i: MFInputs) => magic::longitudinal(&m, kappa, &i);
        "mfPeaks"(m: TireGrip, i: MFInputs) => magic::peaks(&m, &i);
        "mfSlipAngle"(m: TireGrip, fy: f64, i: MFInputs) => magic::slip_angle(&m, fy, &i);
        "mfSlipRatio"(m: TireGrip, fx: f64, i: MFInputs) => magic::slip_ratio(&m, fx, &i);
        "mfPeakSlips"(m: TireGrip, i: MFInputs) => { let (alpha, kappa) = magic::peak_slips(&m, &i); obj! { alpha: alpha, kappa: kappa } };
        "ambientPressure"(altitude: f64) => ambient_pressure(altitude);
        "tireForce"(m: TireForceModel, p: TireProfile, patch: LocalPatch) => tire_force(&m, &p, &patch);
        "tireRate"(m: TireForceModel, p: TireProfile, tilt: f64, load: f64) => tire_rate(&m, &p, tilt, load);
        "solveLoadedHeight"(m: TireForceModel, p: TireProfile, tilt: f64, load: f64) => { let l = solve_loaded_height(&m, &p, tilt, load); obj! { centerHeight: l.center_height, patch: l.patch, result: l.result, bottomedOut: l.bottomed_out } };
        "gripAtTemperature"(c: Option<TireCompound>, t: f64) => grip_at_temperature(c, t);
        "gripsAtTemperatures"(c: Option<TireCompound>, ts: Vec<f64>) => ts.iter().map(|&t| grip_at_temperature(c, t)).collect::<Vec<_>>();
        "convection"(v: f64) => convection(v);
        "thermalSpec"(p: TireProfile) => thermal_spec(&p);
        "heatStep"(s: TireHeat, spec: ThermalSpec, i: HeatIn, air: f64, track: f64, dt: f64) => { let mut s = s; heat_step(&mut s, &spec, &HeatInput { friction: i.friction, rolling: i.rolling, speed: i.speed, load: i.load, pressure: i.pressure }, air, track, dt); s };
        "hotPressure"(m: TireForceModel, t: f64) => hot_pressure(&m, t);
        "stiffnessAt"(m: TireForceModel, t: f64) => stiffness_at(&m, t);
        "tirFx0"(m: TirModel, i: TirInputs) => { let (fx, mux) = tir::fx0(&m, &i); obj! { fx: fx, mux: mux } };
        "tirFy0"(m: TirModel, i: TirInputs) => { let f = tir::fy0(&m, &i); obj! { fy: f.fy, muy: f.muy, ky: f.ky, By: f.by, Cy: f.cy, SHy: f.shy, SVy: f.svy } };
        "tirMz0"(m: TirModel, i: TirInputs) => { let (mz, trail) = tir::mz0(&m, &i); obj! { mz: mz, trail: trail } };
        "tirForces"(m: TirModel, i: TirInputs) => { let (fx, fy) = tir::forces(&m, &i); obj! { fx: fx, fy: fy } };
        "fitTire"(samples: Vec<TireSample>, o: Option<TireFitOptions>) => fit_tire(&samples, &o.unwrap_or_default(), &mut |_, _| {});

        // The air, the brakes, the engine, the trailer.
        "airDensity"(altitude: f64, t: f64) => air_density(altitude, t);
        "aeroCoefficients"(m: AeroModel, f: f64, r: f64) => aero_coefficients(&m, f, r);
        "aeroLoads"(a: AeroInput, s: AirState) => aero_loads(&a, &AeroState { rh: pair(s.rh), rh0: pair(s.rh0.unwrap_or(s.rh)), yaw: s.yaw, roll: s.roll, wheelbase: s.wheelbase, drag_z: s.drag_z });
        "aeroForces"(a: AeroInput, rh: E, rh0: E, att: Option<Lean>, wheelbase: Option<f64>) => { let l = att.unwrap_or_default(); let f = aero_forces(&a, pair(rh), pair(rh0), l.roll, l.sideslip, wheelbase.unwrap_or(2600.0)); obj! { drag: f.drag, liftF: f.lift_f, liftR: f.lift_r, side: f.side } };
        "loadsSummary"(l: Vec<AeroLoad>, wheelbase: f64) => { let f = loads_summary(&l, wheelbase); obj! { drag: f.drag, liftF: f.lift_f, liftR: f.lift_r, side: f.side } };
        "coolingAt"(t: BrakeThermal, v: f64) => cooling_at(&t, v);
        "padFactor"(t: BrakeThermal, at: f64) => pad_factor(&t, at);
        "rotorStep"(t: BrakeThermal, mass: f64, t0: f64, p: f64, v: f64, dt: f64) => rotor_step(&t, mass, t0, p, v, dt);
        "padFactors"(t: BrakeThermal, at: E) => pad_factors(&t, at);
        "wheelTorque"(a: BrakeAxle, p: f64) => wheel_torque(&a, p);
        "biasAt"(fixed: f64, c: Option<BiasCurve>, f: f64) => bias_at(fixed, c.as_ref(), f);
        "mostBraking"(f: f64, r: f64, fixed: f64, c: Option<BiasCurve>) => most_braking(f, r, fixed, c.as_ref());
        "brakeCapacity"(b: BrakeSystem, r: E) => brake_capacity(&b, r);
        "pedalForceNeeded"(d: E, cap: E, max: f64) => pedal_force_needed(d, cap, max);
        "circuitVolume"(a: BrakeAxle, d: BrakeDetail, c: f64, p: f64) => circuit_volume(&a, &d, c, p);
        "pedalTravel"(b: BrakeSystem, d: BrakeDetail, share: f64) => pedal_travel(&b, &d, share);
        "motorTorque"(p: Powertrain, rpm: f64) => motor_torque(&p, rpm);
        "wheelDrive"(p: Powertrain, v: f64, r: f64) => wheel_drive(&p, v, r);
        "rpmTopSpeed"(p: Powertrain, r: f64) => rpm_top_speed(&p, r);
        "topSpeed"(p: Powertrain, r: f64, drag: f64, roll: f64) => { let (v, rpm) = top_speed(&p, r, drag, roll); obj! { v: v, by: if rpm { "rpm" } else { "drag" } } };
        "shaftMoment"(s: AxleShaft, t: f64) => shaft_moment(&s, t);
        "hitchForce"(t: TrailerSpec, lat: f64, long: f64, gs: Option<f64>) => hitch_force(&t, lat, long, gs.unwrap_or(1.0));
        "frameRail"(p: FrameOf, geoms: CorOpt<CornerGeometry>) => frame_rail(&p.roots, p.wheelbase, p.frame_offset, &geoms);
        "frameMounts"(g: CornerGeometry) => frame_mounts(&g);
        "movingParts"(g: CornerGeometry) => moving_parts(&g);
        "lowestPart"(p: FrameOf, geoms: CorOpt<CornerGeometry>) => lowest_part(&p.roots, p.wheelbase, &geoms).map(|(b, k)| obj! { x: b.x, y: b.y, z: b.z, name: b.name, corner: CornerId::of(k) });
        "frameClearance"(rail: FrameRail, pose: ChassisPose, ground: Fun) => { let c = frame_clearance(&rail, &pose, |x, z| ground.at3(x, z, 0.0)); obj! { clearance: c.clearance, side: if c.left { "left" } else { "right" }, share: c.share, x: c.x, z: c.z } };
        "railPlace"(share: f64) => rail_place(share);
        "deadZoneGain"(b: f64, a: f64) => dead_zone_gain(b, a);
        "wornParams"(p: ShimmyParams, w: Wear) => worn_params(&p, &w);
        "shimmyScan"(p: ShimmyParams, to: f64, from: Option<f64>, steps: Option<usize>) => shimmy_scan(&p, to, from.unwrap_or(3.0), steps.unwrap_or(40));
        "shimmyKick"(p: ShimmyParams, u: f64, o: Option<KickAsk>) => shimmy_kick(&p, u, o.unwrap_or_default().imbalance.unwrap_or(0.0));
        "returnTimeValue"(r: SteerReturn) => return_time_value(&r);
        "steerReturn"(q: SteerReturnParams) => steer_return(&q);
    }
}
#[derive(Deserialize)] struct HeatIn { friction: f64, rolling: f64, speed: f64, load: f64, #[serde(default)] pressure: Option<f64> }
