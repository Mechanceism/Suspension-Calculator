//! The physics' own functions, by name, for the page's quick answers and the tests: the arguments as a JSON list.
use crate::assemble::*;
use crate::checks::*;
use crate::drives::*;
use crate::drop::*;
use crate::jobs::Workers;
use crate::json::to_js;
use crate::keep::*;
use crate::obj;
use crate::optimize::{corner::*, dimensions::*, key_dims, moves::*, rates::*, vehicle::*};
use crate::plan::*;
use crate::plan_car::*;
use crate::problem::*;
use crate::ride::*;
use crate::ride_world::*;
use crate::segments::*;
use crate::suspension::wishbone::*;
use crate::test_run::*;
use crate::v3::*;
use crate::vehicle::axle_table::*;
use crate::vehicle::corner_table::*;
use crate::vehicle::vehicle::*;
use serde::Deserialize;
use serde_json::value::RawValue;
use std::sync::Arc;

/// A line of the table: the function's name, its arguments, and what it gives.
#[macro_export]
macro_rules! table { ($name:ident, $args:ident, $other:expr; $( $n:literal ($($a:ident : $t:ty),* $(,)?) => $e:expr;)*) => { match $name {
    $( $n => { let list: Vec<&serde_json::value::RawValue> = serde_json::from_str($args).map_err(|e| e.to_string())?; #[allow(unused_mut, unused_variables)] let mut it = $crate::calls::Args { list, i: 0, name: $name }; $( let $a: $t = it.next(stringify!($a))?; )* let out = $crate::json::to_js(&$e); Ok(out) } )*
    _ => $other,
} } }
/// The arguments, one after another; those left out read as null.
pub struct Args<'a> { pub list: Vec<&'a RawValue>, pub i: usize, pub name: &'a str }
impl<'a> Args<'a> {
    pub fn next<T: Deserialize<'a>>(&mut self, what: &str) -> Result<T, String> {
        let t = self.list.get(self.i).map_or("null", |r| r.get());
        self.i += 1;
        crate::read::read(t).map_err(|e| format!("{} ({what}): {e}", self.name))
    }
}
pub type Car = K<Arc<Assembled>>;
type P = Arc<VehicleProblem>;
/// What the page reads of a built car, its parts kept for later calls.
fn car_data(a: Assembled) -> Raw {
    let a = Arc::new(a);
    let mut shared_c: Vec<(*const CornerTable, u32)> = vec![];
    let mut shared_a: Vec<(*const AxleTable, u32)> = vec![];
    let mut table_data = |t: &Table| -> Raw {
        match t {
            Table::Corner(t) => { let q = Arc::as_ptr(t); let id = shared_c.iter().find(|x| x.0 == q).map(|x| x.1).unwrap_or_else(|| { let id = keep(t.clone()); shared_c.push((q, id)); id }); obj! { id: id, lo: t.lo, hi: t.hi } }
            Table::Axle(t, left) => { let q = Arc::as_ptr(t); let id = shared_a.iter().find(|x| x.0 == q).map(|x| x.1).unwrap_or_else(|| { let id = keep(t.clone()); shared_a.push((q, id)); id }); obj! { id: id, lo: t.lo, hi: t.hi, side: if *left { "L" } else { "R" }, hasExtra: t.has_extra } }
        }
    };
    let corners: Vec<Raw> = a.corners.iter().enumerate().map(|(k, c)| {
        let table = table_data(&c.table);
        let own = obj! { id: CornerId::of(k), table: table, spring: c.spring, unsprungMass: c.unsprung_mass, tire: { let t = obj! { profile: c.tire.profile, model: c.tire.model }; match &c.tire.grip { Some(g) => t.and(obj! { grip: g }), None => t } }, brake: c.brake, drive: c.drive, abs: c.abs, absLow: c.abs_low, damper: c.damper, rigid: c.rigid };
        match &c.second { None => own, Some(u) => { let t = table_data(&u.table); own.and(obj! { second: obj! { table: t, chassis: u.chassis, spring: u.spring, damper: u.damper } }) } }
    }).collect();
    let built: Vec<Raw> = (0..4).filter_map(|k| a.built[k].as_ref().map(|c| obj! { root: CornerId::of(k), id: keep(c.clone()), rackAxis: c.rack_axis, kind: c.kind, bodies: c.bodies, design: c.design() })).collect();
    let chars = Cor::from_fn(|k| a.chars[k]);
    let r = obj! { corners: corners, groundY: a.ground_y, cg: a.cg, chars: chars, built: built, frame: a.frame, shared: a.shared, frameAxisY: a.frame_axis_y };
    let id = keep(a);
    obj! { id: id, data: r }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase", default)]
struct RideAsk {
    dt: Option<f64>, hz: Option<f64>, max_frames: Option<f64>, check_every: Option<f64>, grip_time: Option<f64>, handling: bool, driver_speed: bool, driver: Option<crate::steer::DriverSpec>,
    resume: Option<K<Arc<RideCheckpoint>>>, stop_after: Option<usize>, frame_dt: Option<f64>, lane_car_width: Option<f64>, line: Option<crate::line::PlannedLine>,
    catch_slides: Option<bool>, edge_room: Option<bool>, feet: Option<bool>, slide_ease: Option<bool>, line_ease: Option<bool>, on_frame: Option<Fun>, stop_when: Option<Fun>,
}
impl Default for RideAsk { fn default() -> Self { RideAsk { dt: None, hz: None, max_frames: None, check_every: None, grip_time: None, handling: false, driver_speed: false, driver: None, resume: None, stop_after: None, frame_dt: None, lane_car_width: None, line: None, catch_slides: None, edge_room: None, feet: None, slide_ease: None, line_ease: None, on_frame: None, stop_when: None } } }
fn ride_of(p: &P, asm: &Assembled, segs: &[SegmentSpec], a: Option<RideAsk>) -> Raw {
    let a = a.unwrap_or_default(); let d = RideOptions::default();
    let o = RideOptions {
        dt: a.dt.unwrap_or(d.dt), hz: a.hz.unwrap_or(d.hz), max_frames: a.max_frames.unwrap_or(d.max_frames), check_every: a.check_every.unwrap_or(d.check_every), grip_time: a.grip_time.unwrap_or(d.grip_time),
        handling: a.handling, driver_speed: a.driver_speed, driver: a.driver.unwrap_or_default(), resume: a.resume.map(|r| (*r.0).clone()), stop_after: a.stop_after, frame_dt: a.frame_dt, lane_car_width: a.lane_car_width, line: a.line.map(Arc::new),
        catch_slides: a.catch_slides != Some(false), edge_room: a.edge_room != Some(false), feet: a.feet != Some(false), slide_ease: a.slide_ease != Some(false), line_ease: a.line_ease != Some(false),
    };
    let mut on_frame = |f: &Arc<PlaybackFrame>, i: usize| { a.on_frame.unwrap().with(&format!("[{},{i}]", to_js(&**f))); };
    let mut stop_when = |i: usize, fs: &[Finding], how: Option<&SegmentDrive>| a.stop_when.unwrap().with(&format!("[{i},{},{}]", to_js(fs), to_js(&how)));
    let mut hooks = RideHooks { on_frame: if a.on_frame.is_some() { Some(&mut on_frame) } else { None }, stop_when: if a.stop_when.is_some() { Some(&mut stop_when) } else { None } };
    ride_data(ride_world(p, asm, segs, &o, &mut hooks))
}
fn ride_data(run: RideRun) -> Raw {
    let cps: Vec<Option<Raw>> = run.checkpoints.iter().map(|c| c.as_ref().map(|c| obj! { id: keep(c.clone()), segment: c.segment, frameCount: c.frame_count, frameDt: c.frame_dt })).collect();
    obj! { run: run, checkpoints: cps, id: keep(run) }
}
/// The planner's car as the page writes it.
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
pub struct PlanCarIn {
    mu_front: f64, mu_rear: f64, mu_long_front: Option<f64>, mu_long_rear: Option<f64>, front_share: f64, cg_height: f64, wheelbase: f64, track: Option<f64>, brake_bias: f64, drive_split: f64, drive_band: Option<(f64, f64)>,
    brakes_front: bool, brakes_rear: bool, driven_front: bool, driven_rear: bool, brake_force: Option<Ends<f64>>, mass: f64, #[serde(default)] rolling_resistance: Option<f64>, drive: Option<Fun>,
    #[serde(default, with = "crate::json::opt_inf")] gear_top: Option<f64>, drive_axles: Option<Fun>, drag_area: Option<f64>, #[serde(default)] lateral_at: Vec<LateralAt>,
}
#[derive(Deserialize)] pub struct LateralAt { radius: f64, front: f64, rear: f64 }
impl PlanCarIn {
    pub fn car(self) -> PlanCar {
        PlanCar {
            mu_front: self.mu_front, mu_rear: self.mu_rear, mu_long_front: self.mu_long_front, mu_long_rear: self.mu_long_rear, front_share: self.front_share, cg_height: self.cg_height, wheelbase: self.wheelbase, track: self.track,
            brake_bias: self.brake_bias, drive_split: self.drive_split, drive_band: self.drive_band, brakes_front: self.brakes_front, brakes_rear: self.brakes_rear, driven_front: self.driven_front, driven_rear: self.driven_rear,
            brake_force: self.brake_force.map(|b| (b.front, b.rear)), mass: self.mass, rolling_resistance: self.rolling_resistance.unwrap_or(0.0), drive: self.drive.map(|f| -> SpeedFn { Arc::new(move |v| f.at(v)) }), gear_top: self.gear_top,
            drive_axles: self.drive_axles.map(|f| -> AxlesFn { Arc::new(move |v| f.two(v, 0.0)) }), drag_area: self.drag_area.unwrap_or(0.0), lateral_at: self.lateral_at.into_iter().map(|l| (l.radius, l.front, l.rear)).collect(),
        }
    }
}
fn plan_car_data(c: PlanCar) -> Raw {
    let at: Vec<Raw> = c.lateral_at.iter().map(|x| obj! { radius: x.0, front: x.1, rear: x.2 }).collect();
    let data = obj! {
        muFront: c.mu_front, muRear: c.mu_rear, muLongFront: c.mu_long_front, muLongRear: c.mu_long_rear, frontShare: c.front_share, cgHeight: c.cg_height, wheelbase: c.wheelbase, track: c.track, brakeBias: c.brake_bias, driveSplit: c.drive_split, driveBand: c.drive_band,
        brakesFront: c.brakes_front, brakesRear: c.brakes_rear, drivenFront: c.driven_front, drivenRear: c.driven_rear, brakeForce: c.brake_force.map(|b| Ends { front: b.0, rear: b.1 }), mass: c.mass, rollingResistance: c.rolling_resistance, gearTop: c.gear_top, dragArea: c.drag_area, lateralAt: at,
    };
    obj! { data: data, drive: c.drive.is_some(), driveAxles: c.drive_axles.is_some(), id: keep(c) }
}
#[derive(Deserialize, Default)]
#[serde(rename_all = "camelCase", default)]
struct PlanAskIn {
    grip_only: Option<Capped>, wheels_down: Option<Vec<Option<bool>>>, crest_keep: Option<Vec<Option<f64>>>, from: Option<Vec<Option<f64>>>, base: Option<f64>, line: Option<Fun>, corner: Option<Vec<Option<f64>>>, drift: Option<Vec<Option<f64>>>, grip_feel: Option<Vec<Option<f64>>>, headwind: Option<Fun>,
}
#[derive(Deserialize, Default)] #[serde(default)] struct Capped { capped: Option<Vec<Option<bool>>> }

pub fn call(name: &str, args: &str) -> Result<String, String> {
    table! { name, args, crate::calls_parts::call(name, args);
        // What is kept between calls.
        "forget"(id: u32) => forget(id);
        "assembleVehicle"(p: P, geoms: Geometries) => assemble_vehicle(&p, &geoms).map(car_data);
        "corner"(g: CornerGeometry) => { let c = Corner::new(g)?; obj! { rackAxis: c.rack_axis, kind: c.kind, bodies: c.bodies, id: keep(Arc::new(c)) } };
        "cornerTable"(c: K<Arc<Corner>>, rack: f64, range: [f64; 2], n: Option<usize>, extra: Option<TrackedPoint>) => { let t = CornerTable::new(&c, rack, range, n.unwrap_or(41), extra.as_ref()); obj! { lo: t.lo, hi: t.hi, id: keep(Arc::new(t)) } };

        // Whole tests.
        "runTest"(p: P, geoms: Geometries, segments: Vec<SegmentSpec>, opts: TestRunOptions) => run_test(&p, &geoms, &segments, &opts, &TestHooks::default());
        "runTestWatched"(p: P, geoms: Geometries, segments: Vec<SegmentSpec>, opts: TestRunOptions, on: Fun) => run_test(&p, &geoms, &segments, &opts, &TestHooks { on_frame: Some(&|f, i| { on.with(&format!("[{},{i}]", to_js(&**f))); }), ..Default::default() });
        "playbackFrames"(p: P, geoms: Geometries, segments: Vec<SegmentSpec>, hz: Option<f64>, most: Option<f64>) => assemble_vehicle(&p, &geoms).map(|a| playback_frames(&p, &a, &segments, hz.unwrap_or(10.0), most.unwrap_or(600.0))).unwrap_or_default();
        "planCarOf"(p: P, asm: Car, target: Option<f64>, radii: Option<Vec<f64>>) => plan_car_of(&p, &asm, target.unwrap_or(0.95), &radii.unwrap_or_default()).map(plan_car_data);
        "planCarDrive"(c: K<PlanCar>, v: f64) => c.drive.as_ref().map(|f| f(v));
        "planCarAxles"(c: K<PlanCar>, v: f64) => c.drive_axles.as_ref().map(|f| { let x = f(v); Ends { front: x.0, rear: x.1 } });
        "drivenRadius"(p: P, asm: Car) => driven_radius(&p, &asm);
        "powertrainForceAt"(p: P, asm: Car, v: f64) => powertrain_force(&p, &asm).map(|f| f(v));
        "driveUnitsOf"(p: P, asm: Car) => drive_units(&p, &asm).iter().map(|u| obj! { corners: (0..4).filter(|&k| u.on[k]).map(CornerId::of).collect::<Vec<_>>(), top: u.top, centerDiff: u.center_diff, limited: u.engine.is_some() }).collect::<Vec<_>>();
        "driveUnitForce"(p: P, asm: Car, i: usize, v: f64) => drive_units(&p, &asm)[i].force(v);
        "slipDifference"(r: Option<VehicleResult>) => slip_difference(r.as_ref());

        // Drives.
        "rideWorld"(p: P, asm: Car, segments: Vec<SegmentSpec>, o: Option<RideAsk>) => ride_of(&p, &asm, &segments, o);
        "joinRide"(prev: K<RideRun>, next: K<RideRun>, from: usize) => ride_data(join_ride(&prev, (*next.0).clone(), from));
        "carWidthOf"(p: P) => assemble_vehicle(&p, &p.geometries()).map(|a| car_width_of(&p, &a));
        "offCourseLimit"(car_width: f64, lane: f64, track: Option<f64>, lane_car: Option<f64>) => off_course_limit(car_width, lane, track, lane_car);
        "offCourseOf"(e_y: f64, e_psi: f64, limit: f64) => off_course_of(e_y, e_psi, limit).map(|(why, text)| obj! { why: why, text: text });
        "lostAcceleration"(r: LostIn, mass: f64) => r.grip.as_ref().map_or(0.0, |g| lost_by(|k| (r.corners[k].longitudinal_force, r.corners[k].lateral_force, g.corners[k].shortfall), mass));
        "energyText"(j: f64) => energy_text(j);

        // Drops.
        "dropHeight"(p: P, asm: Car, o: Option<DropOptions>) => drop_height(&p, &asm, &o.unwrap_or_default());
        "dropCheck"(p: P, geoms: Geometries, h: f64, o: Option<DropOptions>) => drop_check(&p, &geoms, h, &o.unwrap_or_default());
        "dropCalibrationOf"(p: P, geoms: Geometries, o: Option<DropOptions>) => drop_calibration_of(&p, &geoms, &o.unwrap_or_default());
        "dropHeightOf"(p: P, geoms: Geometries, o: Option<DropOptions>) => drop_height_of(&p, &geoms, &o.unwrap_or_default());

        // The planner.
        "lateralMu"(car: PlanCarIn, kappa: Option<f64>) => { let (front, rear) = lateral_mu(&car.car(), kappa.unwrap_or(0.0)); Ends { front, rear } };
        "crestSpeed"(kappa: f64, grade: Option<f64>, keep: Option<f64>) => crest_speed(kappa, grade.unwrap_or(0.0), keep.unwrap_or(0.3));
        "longLimits"(car: PlanCarIn, target: f64, kappa: Option<f64>) => { let l = long_limits(&car.car(), target, kappa.unwrap_or(0.0)); obj! { brake: l.brake, drive: l.drive, lateral: l.lateral } };
        "combinedLimit"(car: PlanCarIn, target: f64, ay: f64, kind: String, kappa: Option<f64>) => combined_limit(&car.car(), target, ay, kind == "brake", kappa.unwrap_or(0.0));
        "axlesDriveLimit"(car: PlanCarIn, target: f64, ay: f64, kappa: f64, push: EndsInf) => axles_drive_limit(&car.car(), target, ay, kappa, (push.front, push.rear));
        "planSpeeds"(segments: Vec<SegmentSpec>, car: PlanCarIn, target: Vec<f64>, shapes: Option<Vec<Option<PlanShape>>>, o: Option<PlanAskIn>) => {
            let o = o.unwrap_or_default(); let n = segments.len();
            let line = o.line.map(|f| move |i: usize, s: f64| f.two(i as f64, s)); let wind = o.headwind.map(|f| move |i: usize, s: f64| f.at3(i as f64, s, 0.0));
            let or = |v: Option<Vec<Option<f64>>>, d: f64| v.map(|v| v.into_iter().map(|x| x.unwrap_or(d)).collect::<Vec<_>>()).unwrap_or_default();
            let opts = PlanOptions {
                grip_only: o.grip_only.map(|g| { let c = g.capped.unwrap_or_default(); (0..n).map(|i| c.get(i).copied().flatten().unwrap_or(false)).collect() }),
                wheels_down: o.wheels_down.unwrap_or_default().into_iter().map(|b| b.unwrap_or(false)).collect(), crest_keep: o.crest_keep.unwrap_or_default(), from: or(o.from, 0.0), base: o.base, line: line.as_ref().map(|f| f as LineFn),
                corner: or(o.corner, 1.0), drift: o.drift.unwrap_or_default(), grip_feel: or(o.grip_feel, 1.0), headwind: wind.as_ref().map(|f| f as &dyn Fn(usize, f64) -> f64),
            };
            let (plans, time) = plan_speeds(&segments, &car.car(), &target, &shapes.unwrap_or_default().into_iter().map(|s| s.unwrap_or(PlanShape::Plan)).collect::<Vec<_>>(), &opts);
            obj! { plans: plans, time: time }
        };
        "planDuration"(pl: SegmentPlan) => plan_duration(&pl);
        "planCurvature"(pl: SegmentPlan, s: f64) => plan_curvature(&pl, s);
        "planAt"(pl: SegmentPlan, s: f64) => { let (v, a) = plan_at(&pl, s); obj! { v: v, a: a } };
        "planAtTime"(pl: SegmentPlan, t: f64) => { let (s, v, a) = plan_at_time(&pl, t); obj! { s: s, v: v, a: a } };

        // The optimizers.
        "problemAt"(p: OptProblem, x: Vec<f64>) => problem_at(&p, &x);
        "vehicleVariableValue"(p: P, v: Variable, ride: Option<Ends<f64>>) => vehicle_variable_value(&p, &v, ride);
        "designRideHeight"(p: P) => design_ride_height(&p);
        "geometriesAt"(p: OptProblem, x: Vec<f64>) => geometries_at(&p, &x);
        "staticTravelFor"(ground_y: f64, target: Option<f64>, droop: f64, bump: f64, frame_y: Option<f64>) => static_travel_for(ground_y, target, droop, bump, frame_y.unwrap_or(0.0));
        "lateralLimit"(p: P, asm: Car, warm: Option<Warm>, braking: Option<f64>) => lateral_limit(&p, &asm, warm.map_or((1.0, None), |w| (w.g, w.pose)), braking.unwrap_or(0.0));
        "liftOffG"(p: P, asm: Car, warm: Option<Warm>) => lift_off_g(&p, &asm, warm.map(|w| (w.g, w.pose)));
        "caseList"(p: OptProblem) => case_list(&p.ask).iter().map(case_data).collect::<Vec<_>>();
        "solveCase"(p: OptProblem, asm: Car, c: CaseIn, guess: Option<ChassisPose>) => {
            let v = if c.speed > 0.0 { c.speed } else { c.state.as_ref().map_or(0.0, |s| s.speed) };
            let load = CaseLoad { lateral_g: c.lateral_g, braking_g: c.braking_g, accel_g: c.accel_g, gravity_scale: c.gravity_scale, ground_offset: std::array::from_fn(|k| c.ground_offset[k].unwrap_or(0.0)), speed: v };
            crate::ride_world::solve_case(&p.car, &asm, &load, guess).map(|r| CaseEval { name: c.name, kind: c.kind, g: c.g, lateral_g: c.lateral_g, braking_g: c.braking_g, weight: c.state.as_ref().and_then(|s| s.weight).or(c.weight).unwrap_or(1.0), grip: Some(patch_grips(&p.car, &p.ask.grip.unwrap_or(crate::tire::grip::DEFAULT_GRIP), &r)), state: c.state, result: r })
        };
        "evaluateVehicle"(p: OptProblem, geoms: Geometries) => evaluate_vehicle(&p.ask, &p.car, geoms, None, None, true).map(|e| obj! { data: e, id: keep(e) });
        "vehicleGoalValue"(kind: VehicleGoalKind, p: OptProblem, e: K<VehicleEval>, corners: Option<Vec<CornerId>>) => vehicle_goal_value(kind, &p, &e, &corners.unwrap_or_default());
        "boundValues"(p: OptProblem, e: K<VehicleEval>) => bound_values(&p, &e).into_iter().map(|((root, i), value)| obj! { root: root, kind: p.ask.bounds[i].kind, id: p.ask.bounds[i].id, value: value }).collect::<Vec<_>>();
        "activeBounds"(p: OptProblem, e: K<VehicleEval>, start: Option<Vec<StartAt>>) => active_bounds(&p, &e, &start.unwrap_or_default().into_iter().map(|s| ((s.root, s.i), s.value)).collect());
        "fitMonoshocks"(shared: Ends<AxleShared>, corners: Vec<crate::calls_parts::CornerIn>, sprung: Cor<f64>, rest: Cor<f64>, auto: bool) => { let c: Vec<VehicleCorner> = corners.into_iter().map(|c| c.corner()).collect(); let c: [VehicleCorner; 4] = c.try_into().map_err(|_| "fitMonoshocks needs four corners")?; fit_monoshocks(&shared, &c, |k| sprung[k], |k| rest[k], auto) };
        "vehicleObjective"(p: OptProblem) => { let o = Objective::new(&p); obj! { goals: o.goals, x0: o.bounds.x0, lo: o.bounds.lo, hi: o.bounds.hi, id: keep(o) } };
        "objectiveResiduals"(o: K<Objective>, x: Vec<f64>) => o.residuals(&x);
        "vehicleMisses"(p: OptProblem, x: Vec<f64>) => Objective::new(&p).misses(&x);
        "cornerMisses"(p: CornerProblem, x: Vec<f64>) => p.misses(&x);
        "vehicleSensitivity"(p: OptProblem, samples: f64) => vehicle_sensitivity(&p, samples, Workers(1), &|_, _| true);
        "sampleCorner"(g: CornerGeometry, at: SampleAt, kinds: Option<Vec<GoalKind>>) => sample_corner(&g, &at, kinds.as_deref()).map(|s| obj! { data: s, id: keep(s) });
        "goalValue"(kind: GoalKind, s: K<CornerSamples>, target: Option<f64>) => goal_value(kind, &s, target.unwrap_or(0.0));
        "cornerGoalResiduals"(goal: Goal, s: K<CornerSamples>, start: Option<f64>) => corner_goal_residuals(&goal, &s, start);
        "reportCorner"(p: CornerProblem, x: Vec<f64>) => p.report(&x);
        "travelSamples"(droop: f64, bump: f64, n: Option<usize>) => travel_samples(droop, bump, n.unwrap_or(9));
        "vehicleBounds"(p: OptProblem) => vehicle_bounds(&p);
        "withinBounds"(p: OptProblem, x0: Vec<f64>, xs: Vec<Vec<f64>>) => within_bounds(&p, &x0, &xs);
        "reportVehicle"(p: OptProblem, x: Vec<f64>) => report_vehicle(&p, &x);
        "optimizeVehicle"(p: OptProblem, on: Option<Fun>) => optimize_vehicle(&p, TOGETHER, Workers(1), &mut |i| on.is_none_or(|f| f.with(&format!("[{}]", to_js(&i)))));
        "optimizeCorner"(p: CornerProblem, on: Option<Fun>) => p.optimize(&mut |i| on.is_none_or(|f| f.with(&format!("[{}]", to_js(&i)))));
        "withRates"(p: P, vars: Vec<RateVar>, x: Vec<f64>) => with_rates(&p, &vars, &x);
        "designCharacteristics"(g: CornerGeometry, travel: Travel, kinds: Option<Vec<HeldKind>>) => design_characteristics(&g, travel.droop, travel.bump, &kinds.unwrap_or_else(|| HELD_KINDS.to_vec()));
        "designJacobian"(g: CornerGeometry, vars: Vec<Variable>, cols: Vec<usize>, x: Vec<f64>, travel: Travel, kinds: Option<Vec<HeldKind>>, h: Option<f64>) => design_jacobian(&g, &vars, &cols, &x, travel.droop, travel.bump, &kinds.unwrap_or_else(|| HELD_KINDS.to_vec()), h.unwrap_or(0.5));
        "staticCamberToe"(g: CornerGeometry) => { let (camber, toe) = crate::optimize::corner::static_camber_toe(&g); obj! { camber: camber, toe: toe } };
        "goalMiss"(v: f64, target: f64, lo: Option<f64>, hi: Option<f64>) => goal_miss(v, target, lo, hi);
        "limitMiss"(v: f64, top: f64, lo: Option<f64>) => limit_miss(v, top, lo);
        "withVariables"(g: CornerGeometry, vars: Vec<Variable>, x: Vec<f64>) => with_variables(&g, &vars.iter().collect::<Vec<_>>(), &x);
        "variableValue"(g: CornerGeometry, v: Variable) => variable_value(&g, &v);
        "frameGroups"(g: CornerGeometry) => key_dims::frame_groups(&g);
        "geometryDimValue"(g: CornerGeometry, d: key_dims::KeyDim, mirror: Option<bool>) => key_dims::geometry_dim_value(&g, d, mirror == Some(true));
        "scoreTests"(p: P, tests: Vec<RateTest>, mode: Option<crate::score::ScoreMode>) => score_tests(&p, &tests, mode.unwrap_or(crate::score::ScoreMode::Pass), Workers(1));
        "tuneRates"(p: P, tests: Vec<RateTest>, vars: Vec<RateVar>, budget: f64, batch: Option<usize>, mode: Option<crate::score::ScoreMode>, on: Option<Fun>) => tune_rates(&p, &tests, &vars, budget, batch.unwrap_or(1), mode.unwrap_or(crate::score::ScoreMode::Pass), Workers(1), &mut |i| on.is_none_or(|f| f.with(&format!("[{}]", to_js(&i)))));
        "shimmyParams"(p: P, geoms: Option<Geometries>) => p.shimmy.as_ref().and_then(|s| crate::shimmy_of::shimmy_params(&p, geoms.as_ref(), s));
        "offeredDims"(g: CornerGeometry) => key_dims::offered_dims(&g);
        "dimensionMoves"(g: CornerGeometry, vars: Vec<Variable>, x: Vec<f64>) => key_dims::dimension_moves(&g, &vars.iter().collect::<Vec<_>>(), &x);
        "resolveDimensions"(g: CornerGeometry, dims: Vec<DimensionSpec>, fixed: Vec<String>) => resolve_dimensions(&g, &dims, &fixed);
        "dimensionValue"(g: CornerGeometry, d: DimensionSpec) => dimension_value(&g, &d);
        "shimmyReport"(p: P, geoms: Option<Geometries>, steps: Option<usize>) => crate::shimmy_of::shimmy_report(&p, geoms.as_ref(), steps.unwrap_or(30));
        "shimmyKicks"(p: P, u: f64, geoms: Option<Geometries>) => crate::shimmy_of::shimmy_kicks(&p, u, geoms.as_ref()).map(|(fresh, worn)| obj! { fresh: fresh, worn: worn });
        "steerReturnOf"(p: P, geoms: Option<Geometries>) => crate::shimmy_of::steer_return_of(&p, geoms.as_ref());
        "steerReturnTrace"(p: P, geoms: Option<Geometries>) => crate::shimmy_of::steer_return_trace_of(&p, geoms.as_ref());
    }
}
#[derive(Deserialize)] struct LostIn { corners: Cor<PushIn>, #[serde(default)] grip: Option<ShortIn> }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct PushIn { longitudinal_force: f64, lateral_force: f64 }
#[derive(Deserialize)] struct ShortIn { corners: Cor<ShortAt> }
#[derive(Deserialize)] struct ShortAt { shortfall: f64 }
#[derive(Deserialize)] struct Travel { droop: f64, bump: f64 }
/// A load case as the page writes it.
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct CaseIn {
    name: String, kind: CaseKind, g: f64, #[serde(rename = "lateralG")] lateral_g: f64, #[serde(rename = "brakingG")] braking_g: f64, #[serde(rename = "accelG")] accel_g: f64, #[serde(default)] gravity_scale: Option<f64>, #[serde(default)] ground_offset: CorOpt<f64>,
    #[serde(default)] state: Option<RoadState>, #[serde(default)] weight: Option<f64>, #[serde(default)] speed: f64,
}
fn case_data(c: &CaseSpec) -> Raw {
    match &c.state {
        Some(s) => obj! { name: c.name, kind: c.kind, g: c.g, lateralG: c.load.lateral_g, brakingG: c.load.braking_g, accelG: c.load.accel_g, gravityScale: c.load.gravity_scale, groundOffset: s.ground_offset, state: s },
        None => obj! { name: c.name, kind: c.kind, g: c.g, lateralG: c.load.lateral_g, brakingG: c.load.braking_g, accelG: c.load.accel_g, weight: c.weight },
    }
}
#[derive(Deserialize)] struct StartAt { root: Option<CornerId>, i: usize, value: f64 }
#[derive(Deserialize)] struct Warm { g: f64, #[serde(default)] pose: Option<ChassisPose> }
/// Infinity reaches here as null.
#[derive(Deserialize)] struct EndsInf { #[serde(with = "crate::json::inf")] front: f64, #[serde(with = "crate::json::inf")] rear: f64 }
