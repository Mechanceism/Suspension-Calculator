//! What the app calls, by name, with JSON in and out.
use crate::assemble::*;
use crate::drift::*;
use crate::drives::*;
use crate::fault::attempt;
use crate::json::to_js;
use crate::problem::*;
use crate::drop::*;
use crate::jobs::Workers;
use crate::optimize::{corner::*, dimensions::*, moves::*, rates::*, vehicle::*};
use crate::score::ScoreMode;
use crate::solver::Poses;
use crate::segments::*;
use crate::steer::*;
use crate::steer_torque::*;
use crate::suspension::characteristics::*;
use crate::suspension::effort::*;
use crate::suspension::compliance::*;
use crate::suspension::part_forces::*;
use crate::suspension::solid_axle::*;
use crate::suspension::steering::*;
use crate::suspension::travel::*;
use crate::suspension::wishbone::*;
use crate::v3::*;
use crate::vehicle::axle_table::*;
use crate::world::WorldEval;
use crate::world_driver::*;
use serde::Deserialize;
use std::sync::Arc;

fn get<'a, T: Deserialize<'a>>(a: &'a str) -> Result<T, String> { crate::read::read(a).map_err(|e| e.to_string()) }
#[derive(Deserialize)] struct DropAsk { p: VehicleProblem, #[serde(default)] height: f64, #[serde(default)] opts: DropOptions }
/// The answer as JSON, or what went wrong.
pub fn call(name: &str, args: &str) -> Result<String, String> { attempt(|| run(name, args))? }
fn run(name: &str, args: &str) -> Result<String, String> {
    if args.starts_with('[') { return crate::calls::call(name, args); } // (a list: one of the physics' functions)
    Ok(match name {
        // Everything about a corner at some positions (the comparison with the first version).
        "cornerReport" => {
            #[derive(Deserialize)] struct A { geometry: CornerGeometry, inputs: Vec<CornerInputs>, forces: Vec<Vec3>, spring: crate::spring::SpringSpec }
            let a: A = get(args)?;
            let c = Corner::new(a.geometry)?;
            let mut warm: Option<Poses> = None;
            let mut out = Vec::new();
            for i in &a.inputs {
                let s = c.solve(i, warm.as_ref());
                let ch = attempt(|| characteristics(&s)).ok();
                let loads = c.part_loads(&s, &a.forces);
                let basis = c.part_load_basis(&s).map(|b| a.forces.iter().map(|f| c.loads_from(&b, *f)).collect::<Vec<_>>());
                let mech = steering_mechanism(c.rack_axis, &c.geometry, i.rack);
                let sl = ch.and_then(|h| attempt(|| steering_loads(&s, h.contact_point, &TireForces { vertical: 2000.0, lateral: -900.0, longitudinal: 300.0, pneumatic_trail: 12.0 }, &mech, 45.0)).ok());
                let cp = c.compliance(&s, &BushingStiffness::default());
                out.push(format!("{{\"state\":{},\"chars\":{},\"compliance\":{},\"forces\":{},\"loads\":{},\"basis\":{},\"steer\":{},\"arm\":{}}}", to_js(&s), to_js(&ch), to_js(&cp), to_js(&c.part_forces(&s, &a.forces)), to_js(&loads), to_js(&basis), to_js(&sl), to_js(&lower_arm_angle(&c.geometry, &s))));
                warm = Some(s.poses);
            }
            let r = |r: Option<Ratings>| r.map(|r| r.0);
            let extra: Ratings = ByPart(vec![("tie rod".into(), 4.0)]);
            let load = attempt(|| wheel_load_at(&c, &a.spring, 5.0, 0.0, None)).ok();
            let eq = attempt(|| solve_equilibrium(&c, &a.spring, 1500.0, [-40.0, 40.0], 0.0, Some(3.0))).ok();
            let limits = c.design().spring_length().map(|l| damper_travel_limits(&c, l - 20.0, l + 20.0, 0.0, 60.0));
            let axle = c.solve_axle(AxleInputs { left: 12.0, right: -7.0, rack: 3.0 }, None).ok().map(|x| (x.0, x.1));
            format!("{{\"at\":[{}],\"ratings\":{},\"loadRatings\":{},\"strength\":{},\"load\":{},\"eq\":{},\"limits\":{},\"axle\":{}}}", out.join(","), to_js(&r(c.part_ratings(None))), to_js(&r(c.load_ratings(Some(&extra)))), to_js(&c.part_strength(4.5, 2.0, None)), to_js(&load), to_js(&eq), to_js(&limits), to_js(&axle))
        }
        // The built car (the comparison with the first version).
        "assemble" => {
            let p: VehicleProblem = get(args)?;
            let Some(a) = assemble_vehicle(&p, &p.geometries()) else { return Ok("null".into()) };
            let mut axles: Vec<*const AxleTable> = Vec::new();
            let corners: Vec<String> = a.corners.iter().map(|c| {
                let table = match &c.table { Table::Corner(t) => to_js(&**t), Table::Axle(t, left) => { let q = Arc::as_ptr(t); let i = axles.iter().position(|x| *x == q); let first = i.is_none(); let i = i.unwrap_or_else(|| { axles.push(q); axles.len() - 1 }); format!("{{\"axle\":{i},\"left\":{left},\"table\":{}}}", if first { to_js(&**t) } else { "null".into() }) } };
                format!("{{\"table\":{table},\"spring\":{},\"unsprungMass\":{},\"grip\":{},\"damper\":{},\"rigid\":{}}}", to_js(&c.spring), c.unsprung_mass, c.tire.grip.is_some(), to_js(&c.damper), c.rigid)
            }).collect();
            format!("{{\"corners\":[{}],\"groundY\":{},\"cg\":{},\"chars\":{},\"frame\":{},\"shared\":{},\"frameAxisY\":{}}}", corners.join(","), to_js(&a.ground_y), to_js(&a.cg), to_js(&a.chars), to_js(&a.frame), to_js(&a.shared), to_js(&a.frame_axis_y))
        }
        // The steering, drive and drift worked out from the built car (the comparison with the first version).
        "carReport" => {
            #[derive(Deserialize)] struct A { p: VehicleProblem, turns: Vec<(PathKind, f64, f64)>, drifts: Vec<(f64, f64)>, plan: DriftIn }
            #[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct DriftIn { mass: f64, wheelbase: f64, front_share: f64, cg_height: f64, driven_rear: bool, rolling_resistance: f64 }
            let a: A = get(args)?; let p = a.p;
            let Some(m) = assemble_vehicle(&p, &p.geometries()) else { return Ok("null".into()) };
            let t = steer_table(&p, &m);
            let turns: Vec<_> = a.turns.iter().map(|x| steer_for_turn(&p, &m, x.0, x.1, x.2)).collect();
            let force = powertrain_force(&p, &m); let axles = axle_push(&p, &m);
            let speeds = [0.0, 3.0, 11.0, 27.0, 60.0];
            let push: Vec<_> = speeds.iter().map(|&v| (force.as_ref().map(|f| f(v)), axles.as_ref().map(|f| f(v)))).collect();
            let car = crate::plan::PlanCar { mass: a.plan.mass, wheelbase: a.plan.wheelbase, front_share: a.plan.front_share, cg_height: a.plan.cg_height, driven_rear: a.plan.driven_rear, rolling_resistance: a.plan.rolling_resistance, drive: force.clone(), ..Default::default() };
            let dc = drift_car(&p, &m, &car);
            let drifts: Vec<_> = a.drifts.iter().map(|d| { let x = drift_plan(&dc, d.0, d.1); (x.clone(), x.text()) }).collect();
            let effort: Vec<_> = (0..4).map(|k| m.built[p.roots[k].k()].as_ref().and_then(|c| attempt(|| steering_effort(c, c.design(), &EffortSpec { c_factor: 45.0, mu: 1.1, load: 2500.0, lateral_g: 0.8, pneumatic_trail: 20.0, tire: Some(EffortTire { profile: m.corners[k].tire.profile, model: m.corners[k].tire.model.clone() }), assist: p.steer_system }, true)).ok().flatten())).collect();
            let rating: Vec<_> = (0..4).map(|k| crate::part_use::steer_rating(&p, &m, k, 2000.0)).collect();
            format!("{{\"table\":{},\"turns\":{},\"push\":{},\"drifts\":{},\"effort\":{},\"rating\":{},\"trail\":{},\"levers\":{}}}", to_js(&*t), to_js(&turns), to_js(&push), to_js(&drifts), to_js(&effort), to_js(&rating), to_js(&pneumatic_trail(&p)),
                to_js(&steer_levers(&p, &m, &t).map(|l| l.levers.iter().map(|x| x.iter().map(|v| v.map(|v| (v.a, v.u, v.d))).collect::<Vec<_>>()).collect::<Vec<_>>())))
        }
        // The driver at the wheel for some steps.
        "driveReport" => {
            #[derive(Deserialize)] struct A { p: Arc<VehicleProblem>, segs: Vec<SegmentSpec>, total: f64, v: f64, h: f64, steps: usize, exact: bool, line: bool, #[serde(default)] width: f64, room: Option<Vec<f64>>, drift: Vec<Option<crate::drift::DriftPlan>> }
            let a: A = get(args)?; let p = &a.p;
            let Some(m) = assemble_vehicle(p, &p.geometries()) else { return Ok("null".into()) };
            let map = Arc::new(crate::surface::surface_map(&a.segs));
            let mut car = world_car(p, &m, map.clone());
            let line = if a.line { Some(crate::line::planned_line(&a.segs, &crate::line::LineOptions { car_width: a.width, ..Default::default() })) } else { None };
            let ds = a.segs.iter().zip(a.drift).map(|(s, d)| DriverSegment::of(s, d)).collect();
            let mut d = WorldDriver::new(&car, p, &m, &map, ds, DriverOptions { exact: a.exact, line, room: a.room, ..Default::default() });
            let mut st = car.place(a.total);
            let f = crate::world::mul(&crate::world::mat_of(&st.o), [0.0, 0.0, 1.0], a.v); st.v = f;
            let mut last: Option<WorldEval> = None; let mut out = vec![];
            for i in 0..a.steps {
                let (dr, on, note) = d.command(&mut car, &st, last.as_ref(), a.h);
                if i % 25 == 0 || i < 3 { out.push(format!("[{},{},{},{},{}]", to_js(&[&st.p[..], &st.o, &st.q, &st.v, &st.w].concat()), to_js(&(dr.steer, dr.drive, dr.brake, dr.trailer_brake)), to_js(&(on.segment, on.s, on.e_y, on.e_psi, on.u, on.v)), to_js(&note), to_js(&d.st.steer_fx))); }
                last = Some(car.step(&mut st, a.h, Some(&dr)));
            }
            format!("[{}]", out.join(","))
        }
        // A whole drive; `from`: driven again from that segment on, as a resumed one.
        "rideReport" => {
            #[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct A { p: Arc<VehicleProblem>, segs: Vec<SegmentSpec>, handling: bool, driver_speed: bool, line: Option<f64>, lane_car_width: Option<f64>, from: Option<usize> }
            let a: A = get(args)?; let p = &a.p;
            let Some(m) = assemble_vehicle(p, &p.geometries()) else { return Ok("null".into()) };
            let line = a.line.map(|w| crate::line::planned_line(&a.segs, &crate::line::LineOptions { car_width: w, ..Default::default() }));
            let o = crate::ride::RideOptions { handling: a.handling, driver_speed: a.driver_speed, line, lane_car_width: a.lane_car_width, ..Default::default() };
            let run = crate::ride_world::ride_world(p, &m, &a.segs, &o, &mut Default::default());
            let again = a.from.filter(|&f| run.checkpoints.get(f).is_some_and(|c| c.is_some())).map(|f| { let r = crate::ride_world::ride_world(p, &m, &a.segs, &crate::ride::RideOptions { resume: run.checkpoints[f].clone(), ..o.clone() }, &mut Default::default()); crate::ride::join_ride(&run, r, f) });
            format!("{{\"run\":{},\"again\":{}}}", to_js(&run), to_js(&again))
        }
        // A test, run as the app runs it.
        "runTest" => {
            #[derive(Deserialize)] struct A { p: Arc<VehicleProblem>, geometries: Option<Geometries>, segments: Vec<SegmentSpec>, opts: crate::test_run::TestRunOptions }
            let a: A = get(args)?;
            to_js(&crate::test_run::run_test(&a.p, &a.geometries.unwrap_or_else(|| a.p.geometries()), &a.segments, &a.opts, &Default::default()))
        }
        // The shimmy and the steering's return (the comparison with the first version).
        "steerFeel" => { let p: VehicleProblem = get(args)?; to_js(&(crate::shimmy_of::shimmy_report(&p, None, 30), crate::shimmy_of::steer_return_of(&p, None), crate::shimmy_of::shimmy_kicks(&p, 25.0, None))) }
        // The optimizer.
        "vehicleBounds" => to_js(&vehicle_bounds(&get::<OptProblem>(args)?)),
        "reportVehicle" => { #[derive(Deserialize)] struct A { problem: OptProblem, x: Vec<f64> } let a: A = get(args)?; to_js(&report_vehicle(&a.problem, &a.x)) }
        "optimizeVehicle" => { #[derive(Deserialize)] struct A { problem: OptProblem, #[serde(default)] parallel: Option<usize> } let a: A = get(args)?; to_js(&optimize_vehicle(&a.problem, a.parallel.unwrap_or(TOGETHER), Workers::all(), &mut |_| true)) }
        "vehicleSensitivity" => { #[derive(Deserialize)] struct A { problem: OptProblem, samples: f64 } let a: A = get(args)?; to_js(&vehicle_sensitivity(&a.problem, a.samples, Workers::all(), &|_, _| true)) }
        "vehicleMissesAt" => { #[derive(Deserialize)] struct A { problem: OptProblem, xs: Vec<Vec<f64>> } let a: A = get(args)?; let o = Objective::new(&a.problem); to_js(&Workers::all().map(&a.xs, |x| o.misses(x))) }
        // How far each design is off its goals (the comparison with the first version).
        "vehicleResiduals" => { #[derive(Deserialize)] struct A { problem: OptProblem, xs: Vec<Vec<f64>> } let a: A = get(args)?; let o = Objective::new(&a.problem); to_js(&a.xs.iter().map(|x| (o.residuals(x), o.sample(x))).collect::<Vec<_>>()) }
        "withinBounds" => { #[derive(Deserialize)] struct A { problem: OptProblem, x0: Vec<f64>, xs: Vec<Vec<f64>> } let a: A = get(args)?; to_js(&within_bounds(&a.problem, &a.x0, &a.xs)) }
        "optimizeCorner" => to_js(&get::<CornerProblem>(args)?.optimize(&mut |_| true)),
        "reportCorner" => { #[derive(Deserialize)] struct A { problem: CornerProblem, x: Vec<f64> } let a: A = get(args)?; to_js(&a.problem.report(&a.x)) }
        "designCharacteristics" => { #[derive(Deserialize)] struct A { geometry: CornerGeometry, droop: f64, bump: f64, kinds: Vec<HeldKind> } let a: A = get(args)?; to_js(&design_characteristics(&a.geometry, a.droop, a.bump, &a.kinds)) }
        "designJacobian" => { #[derive(Deserialize)] struct A { geometry: CornerGeometry, variables: Vec<Variable>, cols: Vec<usize>, x: Vec<f64>, droop: f64, bump: f64, kinds: Vec<HeldKind>, h: f64 } let a: A = get(args)?; to_js(&design_jacobian(&a.geometry, &a.variables, &a.cols, &a.x, a.droop, a.bump, &a.kinds, a.h)) }
        "resolveDimensions" => { #[derive(Deserialize)] struct A { geometry: CornerGeometry, dims: Vec<DimensionSpec>, fixed: Vec<String> } let a: A = get(args)?; to_js(&resolve_dimensions(&a.geometry, &a.dims, &a.fixed)) }
        "tuneRates" => { #[derive(Deserialize)] struct A { p: VehicleProblem, tests: Vec<RateTest>, vars: Vec<RateVar>, budget: f64, batch: usize, mode: ScoreMode } let a: A = get(args)?; to_js(&tune_rates(&a.p, &a.tests, &a.vars, a.budget, a.batch, a.mode, Workers::all(), &mut |_| true)) }
        "fitTire" => { use crate::tire::fit::*; #[derive(Deserialize)] struct A { samples: Vec<TireSample>, #[serde(default)] opts: TireFitOptions } let a: A = get(args)?; to_js(&fit_tire(&a.samples, &a.opts, &mut |_, _| {})) }
        // The car dropped onto the road.
        "dropHeight" => { let a: DropAsk = get(args)?; to_js(&drop_height_of(&a.p, &a.p.geometries(), &a.opts)) }
        "dropCheck" => { let a: DropAsk = get(args)?; to_js(&drop_check(&a.p, &a.p.geometries(), a.height, &a.opts)) }
        "dropCalibration" => { let a: DropAsk = get(args)?; to_js(&drop_calibration_of(&a.p, &a.p.geometries(), &a.opts)) }
        "rollover" => { #[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct A { p: VehicleProblem, roll_inertia: f64 } let a: A = get(args)?; to_js(&assemble_vehicle(&a.p, &a.p.geometries()).and_then(|m| crate::vehicle::rollover::rollover_stats(&vehicle_input_of(&a.p, &m, &CaseLoad::default()), a.roll_inertia))) }
        _ => crate::calls::call(name, args)?,
    })
}
