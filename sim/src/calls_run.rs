//! The last of the table: the car in motion, its driver, the road, and what a drive is judged by.
use crate::calls::Car;
use crate::checks::*;
use crate::drift::*;
use crate::drives::*;
use crate::injury::*;
use crate::keep::*;
use crate::ladder::*;
use crate::line::*;
use crate::optimize::{least_squares::*, search::*};
use crate::part_use::*;
use crate::plan::*;
use crate::problem::*;
use crate::ride::*;
use crate::ride_world::*;
use crate::road::*;
use crate::segments::*;
use crate::signals::*;
use crate::steer::*;
use crate::steer_torque::*;
use crate::surface::*;
use crate::suspension::strength::PartLoad;
use crate::v3::*;
use crate::vehicle::powertrain::Powertrain;
use crate::vehicle::vehicle::*;
use crate::wheel_spin::*;
use crate::world::*;
use crate::world_driver::*;
use crate::{obj, table};
use serde::Deserialize;
use std::cell::RefCell;
use std::collections::VecDeque;
use std::sync::Arc;

type P = Arc<VehicleProblem>;
type Map = K<Arc<SurfaceMap>>;
/// A car in motion, with its last evaluations (the page names them by number).
pub struct Moving { car: WorldCar, evals: VecDeque<(u32, WorldEval)>, n: u32 }
type M = K<RefCell<Moving>>;
#[derive(Deserialize)] struct EvalOf { #[serde(rename = "$e")] n: u32 }
impl Moving {
    fn given(&mut self, e: WorldEval) -> Raw {
        self.n += 1;
        let r = obj! {
            n: self.n, acc: e.acc, tires: Cor::from_fn(|k| e.tires[k]), spring: Cor::from_fn(|k| obj! { force: e.spring_force[k], length: e.spring_length[k] }), rates: obj! { eta: e.eta_rate, xi: e.xi_rate },
            aero: e.aero.as_ref().map(|a| { let o = obj! { drag: a.f.drag, liftF: a.f.lift_f, liftR: a.f.lift_r, side: a.f.side }; if a.outside.is_empty() { o } else { o.and(obj! { outside: a.outside }) } }), diss: e.diss, trailer: e.trailer,
        };
        self.evals.push_back((self.n, e));
        if self.evals.len() > 64 { self.evals.pop_front(); }
        r
    }
    fn eval(&self, e: &EvalOf) -> Result<&WorldEval, String> { self.evals.iter().find(|x| x.0 == e.n).map(|x| &x.1).ok_or_else(|| "That evaluation is no longer kept.".into()) }
}
#[derive(Deserialize, Default)] #[serde(rename_all = "camelCase", default)] struct DriveIn { steer: CorOpt<f64>, drive: CorOpt<f64>, brake: CorOpt<f64>, trailer_brake: f64 }
fn four(c: &CorOpt<f64>) -> [f64; 4] { std::array::from_fn(|k| c[k].unwrap_or(0.0)) }
fn each<T>(c: [T; 4]) -> Cor<T> { let [a, b, c, d] = c; Cor { FL: a, FR: b, RL: c, RR: d } }
impl DriveIn { fn drive(&self) -> WorldDrive { WorldDrive { steer: four(&self.steer), drive: four(&self.drive), brake: four(&self.brake), trailer_brake: self.trailer_brake } } }
#[derive(Deserialize, Default)] #[serde(rename_all = "camelCase", default)] struct ResultAsk { notes: Vec<String>, unmet: Option<Unmet> }
#[derive(Deserialize, Default)] #[serde(rename_all = "camelCase", default)]
struct DriverAsk { preview: Option<f64>, lag: Option<f64>, rate: Option<f64>, exact: bool, k0: Option<f64>, resist: Option<Fun>, power: Option<Fun>, no_power: bool, line: Option<PlannedLine>, catch_slides: Option<bool>, room: Option<Vec<f64>>, feet: Option<bool>, slide_ease: Option<bool>, line_ease: Option<bool> }
#[derive(Deserialize)] struct Driven { #[serde(flatten)] seg: SegmentSpec, #[serde(default)] drift: Option<DriftPlan> }
fn speed_fn(f: Fun) -> SpeedFn { Arc::new(move |v| f.at(v)) }
fn at_road(s: SurfacePoint) -> Raw { let v = |n: [f64; 3]| vec3(n[0], n[1], n[2]); obj! { z: s.z, normal: v(s.normal), where: s.at, base: obj! { z: s.base_z, normal: v(s.base_normal) }, rough: s.rough, kink: s.kink } }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
struct LineAsk { car_width: f64, #[serde(default)] lane_car: Option<f64>, #[serde(default)] margin: Option<f64>, #[serde(default)] margin_share: Option<f64>, #[serde(default)] shares: Option<Vec<Option<f64>>>, #[serde(default)] apex: Option<f64>, #[serde(default)] rate_length: Option<f64>, #[serde(default)] dist_weight: Option<f64>, #[serde(default)] step: Option<f64> }
#[derive(Deserialize)] struct TableIn { rack: Vec<f64>, wheel: Cor<Vec<f64>>, eff: Vec<f64>, limit: f64, #[serde(default)] none: bool, #[serde(default)] ideal: bool }
impl TableIn { fn table(self) -> SteerTable { let w = self.wheel; SteerTable { rack: self.rack, wheel: [w.FL, w.FR, w.RL, w.RR], eff: self.eff, limit: self.limit, none: self.none, ideal: self.ideal } } }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct SpinIn { ground: f64, radius: f64, #[serde(default)] grip: Option<GripIn>, load: f64, brake: f64 }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct GripIn { state: SlipState, #[serde(default)] slip_ratio: f64, #[serde(default)] deliverable: f64, #[serde(default)] shortfall: f64 }
impl SpinIn {
    fn wheel(self) -> WheelMoment {
        WheelMoment { ground: self.ground, radius: self.radius, load: self.load, brake: self.brake, grip: self.grip.map(|g| CornerGrip { capacity: 0.0, cap_y: 0.0, cap_x: 0.0, utilization: 0.0, slip_angle: 0.0, slip_ratio: g.slip_ratio, camber_to_turn: 0.0, state: g.state, deliverable: g.deliverable, shortfall: g.shortfall }) }
    }
}
#[derive(Deserialize)] #[serde(rename_all = "camelCase", default)]
struct LsqAsk { max_iterations: Option<usize>, step: Option<f64>, rel_tol: Option<f64>, x_tol: Option<f64>, parallel: Option<usize>, central: Option<bool>, damp_floor: Option<f64> }
impl Default for LsqAsk { fn default() -> Self { LsqAsk { max_iterations: None, step: None, rel_tol: None, x_tol: None, parallel: None, central: None, damp_floor: None } } }
impl LsqAsk { fn options(self) -> LsqOptions { let d = LsqOptions::default(); LsqOptions { max_iterations: self.max_iterations.unwrap_or(d.max_iterations), step: self.step.unwrap_or(d.step), rel_tol: self.rel_tol.unwrap_or(d.rel_tol), x_tol: self.x_tol.unwrap_or(d.x_tol), parallel: self.parallel.unwrap_or(1), central: self.central.unwrap_or(d.central), damp_floor: self.damp_floor.unwrap_or(d.damp_floor), flat: None, broyden: 0 } } }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct PartAt { fx: f64, fy: f64, load: f64, travel: f64, rack: f64, #[serde(default)] force: Option<Vec3> }
impl PartAt { fn moment(self) -> PartMoment { PartMoment { fx: self.fx, fy: self.fy, load: self.load, travel: self.travel, rack: self.rack, force: self.force } } }
#[derive(Deserialize)] struct PeakIn { r: f64, id: CornerId, t: f64 }
#[derive(Deserialize)] struct WorstIn { part: String, #[serde(alias = "ratio", rename = "use")] used: f64 }
#[derive(Deserialize)] struct OverIn { r: f64, id: CornerId, t: f64, ratio: f64, #[serde(default)] worst: Option<WorstIn> }
#[derive(Deserialize)] struct BrokeIn { id: CornerId, #[serde(default)] part: Option<String>, t: f64, r: f64, ratio: f64, #[serde(default)] again: Vec<f64> }
#[derive(Deserialize, Default)] #[serde(rename_all = "camelCase", default)] struct DriftChange { lock: Option<f64>, push: Option<f64>, no_drag: bool }
/// A tire on the road, as far as its torque about the steering axis needs it.
#[derive(Deserialize)] #[serde(rename_all = "camelCase")] struct TireAt { load: f64, normal: V3, contact: V3, wheel_center: V3, axis: V3, fx: f64, fy: f64, cap_y: f64 }
impl TireAt { fn tire(&self) -> WorldTire { WorldTire { load: self.load, normal: self.normal, contact: self.contact, wheel_center: self.wheel_center, axis: self.axis, fx: self.fx, fy: self.fy, cap_y: self.cap_y, ..Default::default() } } }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
struct HandlingIn { path_error: f64, sideslip: f64, at_lock: bool, sway: Option<f64>, #[serde(default)] jackknife: bool, #[serde(default)] articulation: f64, #[serde(default)] car_width: f64, track_width: Option<f64>, lane_car_width: Option<f64> }
#[derive(Deserialize)] struct FrameIn { clearance: f64, left: bool, share: f64 }
#[derive(Deserialize)] struct HitchIn { load: f64, limit: f64, share: f64 }
#[derive(Deserialize)] #[serde(rename_all = "camelCase")]
struct FactsIn { result: Option<VehicleResult>, lateral_g: f64, rollover_g: f64, brake_force: f64, required_g: f64, available_g: f64, steer: Option<SteerNeed>, handling: Option<HandlingIn>, frame: Option<FrameIn>, hitch: Option<HitchIn> }
impl FactsIn {
    fn facts(&self) -> StateFacts<'_> {
        StateFacts {
            result: self.result.as_ref(), lateral_g: self.lateral_g, rollover_g: self.rollover_g, brake_force: self.brake_force, required_g: self.required_g, available_g: self.available_g, steer: self.steer,
            handling: self.handling.as_ref().map(|h| HandlingFacts { path_error: h.path_error, sideslip: h.sideslip, at_lock: h.at_lock, sway: h.sway, jackknife: h.jackknife, articulation: h.articulation, car_width: h.car_width, track_width: h.track_width, lane_car_width: h.lane_car_width }),
            frame: self.frame.as_ref().map(|f| crate::vehicle::frame::FrameClearance { clearance: f.clearance, left: f.left, share: f.share, x: 0.0, z: 0.0 }), hitch: self.hitch.as_ref().map(|h| HitchFacts { load: h.load, limit: h.limit, share: h.share }),
        }
    }
}
#[derive(Deserialize)] struct Gave { mm: f64, #[serde(rename = "J")] j: f64 }
fn gave(c: &Cor<Gave>) -> [(f64, f64); 4] { std::array::from_fn(|k| (c[k].mm, c[k].j)) }
#[derive(Deserialize)] struct HurtIn { beta: f64, axis: String, dr: f64, limit: f64, t: f64 }
const AXES: [&str; 3] = ["x", "y", "z"];
fn hurt(h: Option<HurtIn>) -> Option<InjuryPeak> { h.map(|h| InjuryPeak { beta: h.beta, axis: AXES.iter().position(|a| *a == h.axis).unwrap_or(2), dr: h.dr, limit: h.limit, t: h.t }) }
fn found(f: impl FnOnce(&mut Vec<Finding>)) -> Vec<Finding> { let mut o = vec![]; f(&mut o); o }

pub fn call(name: &str, args: &str) -> Result<String, String> {
    table! { name, args, Err(format!("The simulation has no {name}."));
        // The road.
        "surfaceMap"(segs: Vec<SegmentSpec>) => { let m = surface_map(&segs); obj! { length: m.length, pieces: m.pieces.iter().map(|p| obj! { x0: p.x0, y0: p.y0, z0: p.z0, h0: p.h0, total0: p.total0, C: p.c, D: p.d }).collect::<Vec<_>>(), id: keep(Arc::new(m)) } };
        "locate"(m: Map, x: f64, y: f64, hint: Option<usize>) => locate(&m, x, y, hint.unwrap_or(0));
        "roadZ"(m: Map, x: f64, y: f64, hint: Option<usize>) => { let (z, at, bumps) = road_z(&m, x, y, hint.unwrap_or(0)); obj! { z: z, where: at, bumps: bumps } };
        "surfaceAt"(m: Map, x: f64, y: f64, hint: Option<usize>, foot: Option<Footprint>) => at_road(surface_at(&m, x, y, hint.unwrap_or(0), foot));
        "surfaceInto"(m: Map, x: f64, y: f64, hint: usize, foot: Footprint) => { let mut o = SurfaceSlot::default(); surface_into(&m, x, y, hint, foot, &mut o); obj! { z: o.z, nx: o.nx, ny: o.ny, nz: o.nz, where: o.at, rough: o.rough, kink: o.kink, crest: o.crest } };
        "course"(segs: Vec<SegmentSpec>, step: Option<f64>) => course(&segs, step.unwrap_or(1.0));
        "centerAt"(m: Map, total: f64) => center_at(&m, total);
        "roughHeight"(r: RoughSurface, s: f64, y: f64) => rough_height(&r, s, y);
        "featureHeight"(f: Vec<RoadFeature>, s: f64, y: f64) => feature_height(&f, s, y);
        "roadHeight"(r: RoadSpec, s: f64, y: f64) => road_height(&r, s, y);
        "roadHeights"(r: RoadSpec, at: Vec<(f64, f64)>) => at.iter().map(|a| road_height(&r, a.0, a.1)).collect::<Vec<_>>();
        "wheelHeights"(r: RoadSpec, s: f64, wheelbase: f64, half: f64) => each(wheel_heights(&r, s, wheelbase, half));
        "worstRoadSpots"(r: RoadSpec, length: f64, wheelbase: f64, half: f64) => worst_road_spots(&r, length, wheelbase, half);
        "startGrade"(s: SegmentSpec) => start_grade(&s);
        "endGrade"(s: SegmentSpec) => end_grade(&s);
        "gradeAlong"(s: SegmentSpec, x: f64) => grade_along(&s, x);
        "heightAlong"(s: SegmentSpec, x: f64) => height_along(&s, x);
        "horizAlong"(s: SegmentSpec, x: f64) => horiz_along(&s, x);
        "vertCurvature"(s: SegmentSpec, x: Option<f64>) => vert_curvature(&s, x);
        "segmentLongG"(s: SegmentSpec) => segment_long_g(&s);
        "segmentLatG"(s: SegmentSpec, v: f64) => segment_lat_g(&s, v);
        "roadEffective"(ay: f64, ax: f64, grade: f64, bank: f64, vert: Option<f64>) => road_effective(ay, ax, grade, bank, vert.unwrap_or(0.0));
        "segmentStates"(s: SegmentSpec, i: usize, scale: Option<f64>, dims: Option<CarDims>) => segment_states(&s, i, scale.unwrap_or(1.0), dims);
        "testStates"(s: Vec<SegmentSpec>, dims: Option<CarDims>) => test_states(&s, dims);
        "trackPath"(s: Vec<SegmentSpec>, step: Option<f64>) => track_path(&s, step.unwrap_or(2.0));
        "segmentDuration"(s: SegmentSpec) => segment_duration(&s);
        "plannedLine"(s: Vec<SegmentSpec>, o: LineAsk) => &*planned_line(&s, &LineOptions { car_width: o.car_width, lane_car: o.lane_car, margin: o.margin, margin_share: o.margin_share, shares: o.shares.unwrap_or_default(), apex: o.apex.unwrap_or(0.0), rate_length: o.rate_length, dist_weight: o.dist_weight.unwrap_or(0.0), step: o.step });
        "lineAt"(l: PlannedLine, total: f64) => { let a = line_at(&l, total); obj! { n: a.n, k: a.k, heading: a.heading, stretch: a.stretch } };

        // The car in motion.
        "worldCar"(p: P, asm: Car, m: Map) => {
            let car = world_car(&p, &asm, (*m.0).clone()); let c = &car.c;
            let (sprung, inertia, load, steady, tr) = (c.sprung, c.inertia, c.static_load, c.steady.clone(), car.trailer_info());
            let foot = Cor::from_fn(|k| obj! { length: c.foot[k].half * 2.0, radius: c.foot[k].reach });
            obj! { sprung: obj! { mass: sprung.mass, cg: sprung.cg, inertia: inertia }, totalMass: c.input.total_mass, staticLoad: each(load), steady: steady, footprint: foot, trailer: tr.map(|t| obj! { mass: t.0, brakeShare: t.1, hitchToAxle: t.2, size: t.3 }), id: keep(RefCell::new(Moving { car, evals: VecDeque::new(), n: 0 })) }
        };
        "worldPlace"(c: M, total: f64) => c.borrow_mut().car.place(total);
        "worldEvaluate"(c: M, st: WorldState, d: Option<DriveIn>) => { let mut c = c.borrow_mut(); let e = c.car.evaluate(&st, d.map(|d| d.drive()).as_ref()); c.given(e) };
        "worldStep"(c: M, st: WorldState, h: f64, d: Option<DriveIn>) => { let mut c = c.borrow_mut(); let mut st = st; let e = c.car.step(&mut st, h, d.map(|d| d.drive()).as_ref()); obj! { st: st, e: c.given(e) } };
        "worldCenterOfMass"(c: M, st: WorldState) => { let (p, v) = c.borrow().car.center_of_mass(&st); obj! { p: p, v: v } };
        "worldEnergy"(c: M, st: WorldState) => c.borrow_mut().car.energy(&st);
        "worldAngularMomentum"(c: M, st: WorldState) => c.borrow().car.angular_momentum(&st);
        "worldAttitude"(c: M, st: WorldState) => { let (heading, pitch, roll) = c.borrow().car.attitude(&st); obj! { heading: heading, pitch: pitch, roll: roll } };
        "worldResult"(c: M, st: WorldState, e: EvalOf, o: Option<ResultAsk>) => { let c = c.borrow(); let o = o.unwrap_or_default(); c.car.result(&st, c.eval(&e)?, o.notes, o.unmet.unwrap_or_default()) };
        "worldRoadFrame"(c: M, st: WorldState, e: EvalOf) => { let c = c.borrow(); c.car.road_frame(&st, c.eval(&e)?) };
        "worldTrailerAt"(c: M, st: WorldState) => c.borrow().car.trailer_at(&st).map(|(hitch, o)| obj! { hitch: hitch, o: o });
        "worldMemory"(c: M) => keep(c.borrow().car.memory());
        "worldRecall"(c: M, m: K<Memory>) => c.borrow_mut().car.recall(&m);
        "worldHold"(c: M, mm: CorOpt<f64>) => c.borrow_mut().car.hold(four(&mm));
        "worldSetFrameGive"(c: M, at: Option<CorOpt<f64>>) => c.borrow_mut().car.set_frame_give(at.map(|a| std::array::from_fn(|k| a[k].unwrap_or(f64::INFINITY))));
        "worldFrameGave"(c: M) => { let g = c.borrow().car.frame_gave(); Cor::from_fn(|k| obj! { mm: g[k].0, J: g[k].1 }) };
        "worldSetTireHeat"(c: M, grip: Option<CorOpt<f64>>, stiff: Option<CorOpt<f64>>) => { let f = |c: Option<CorOpt<f64>>| c.map(|c| std::array::from_fn(|k| c[k].unwrap_or(1.0))); c.borrow_mut().car.set_tire_heat(f(grip), f(stiff)) };
        "peaksTable"(g: crate::tire::magic::TireGrip, pressure: Option<f64>, top: f64) => { let t = crate::tire::magic::PeaksTable::new(&g, pressure, top); obj! { df: t.df, fzMax: t.fz_max, id: keep(t) } };
        "peaksRead"(t: K<crate::tire::magic::PeaksTable>, load: f64, gamma: f64) => { let [x, slide_x, ky, y] = t.read(load, gamma); obj! { x: x, slideX: slide_x, ky: ky, y: y } };

        // Its driver.
        "worldDriver"(c: M, p: P, asm: Car, m: Map, segs: Vec<Driven>, o: Option<DriverAsk>) => {
            let o = o.unwrap_or_default(); let d = DriverOptions::default();
            let opts = DriverOptions { resist_sets: vec![],
                hands: DriverSpec { preview: o.preview, lag: o.lag, rate: o.rate }, exact: o.exact, k0: o.k0.unwrap_or(0.0), resist: o.resist.map(speed_fn), power: if o.no_power { Some(None) } else { o.power.map(|f| Some(speed_fn(f))) }, line: o.line.map(Arc::new),
                catch_slides: o.catch_slides.unwrap_or(d.catch_slides), room: o.room, feet: o.feet.unwrap_or(d.feet), slide_ease: o.slide_ease.unwrap_or(d.slide_ease), line_ease: o.line_ease.unwrap_or(d.line_ease),
            };
            let segs = segs.into_iter().map(|s| DriverSegment::of(&s.seg, s.drift)).collect();
            keep(RefCell::new(WorldDriver::new(&c.borrow().car, &p, &asm, &m, segs, opts)))
        };
        "driverLocate"(d: K<RefCell<WorldDriver>>, c: M, st: WorldState) => on_course(d.borrow_mut().locate(&c.borrow().car, &st));
        "driverCommand"(d: K<RefCell<WorldDriver>>, c: M, st: WorldState, last: Option<EvalOf>, h: f64) => {
            let mut c = c.borrow_mut(); let last = last.map(|e| c.eval(&e).cloned()).transpose()?;
            let (x, on, note) = d.borrow_mut().command(&mut c.car, &st, last.as_ref(), h);
            obj! { drive: obj! { steer: each(x.steer), drive: each(x.drive), brake: each(x.brake), trailerBrake: x.trailer_brake }, on: on_course(on), note: note }
        };
        "driverState"(d: K<RefCell<WorldDriver>>) => { let s = &d.borrow().st; obj! { delta: s.hands.delta, rack: s.hands.rack, cmd: s.hands.cmd, atLock: s.hands.at_lock, want: s.hands.want, K: s.K, hint: s.hint, hintCg: s.hint_cg, sty: s.sty, fresh: s.fresh, steerFx: s.steer_fx, slide: s.slide, drift: obj! { b: s.drift.0, on: s.drift.1 }, pedal: s.pedal, ease: s.ease } };
        // The driver's and the ladder's numbers, for the tests that build on them.
        "driverNumbers"() => obj! {
            SLIDE_BETA: SLIDE_BETA, SLIDE_YAW: SLIDE_YAW, DRIFT_GAIN: DRIFT_GAIN, CLUTCH_TIME: CLUTCH_TIME, ENTRY_LEAD: ENTRY_LEAD, KICK_MIN: KICK_MIN, PEDAL_APPLY: PEDAL_APPLY, PEDAL_RELEASE: PEDAL_RELEASE, PEDAL_SWITCH: PEDAL_SWITCH, LIFT_BAND: LIFT_BAND,
            LINE_MARGIN: LINE_MARGIN, LINE_MARGIN_SHARE: LINE_MARGIN_SHARE, LINE_SHARES: LINE_SHARES, CREST_KEEPS: CREST_KEEPS, PLAN_SHAPES: PLAN_SHAPES, O11_WIDE_SHARE: O11_WIDE_SHARE, O11_STEP: O11_STEP, O11_STEPS: O11_STEPS,
            LOCK_SHARE: LOCK_SHARE, OFF_COURSE_WIDTHS: OFF_COURSE_WIDTHS, LOST_SPEED_FAIL: LOST_SPEED_FAIL, ABS_SLIP: ABS_SLIP,
        };
        "kickShare"(ay: f64, l: f64, room: Option<f64>) => kick_share(ay, l, room);

        // The steering.
        "steerTable"(p: P, asm: Car) => { let t = steer_table(&p, &asm); obj! { rack: t.rack, wheel: Cor::from_fn(|k| t.wheel[k].clone()), eff: t.eff, limit: t.limit, none: t.none, ideal: t.ideal } };
        "rackFor"(t: TableIn, eff: f64) => t.table().rack_for(eff);
        "effAt"(t: TableIn, rack: f64, ideal: f64) => t.table().eff_at(rack, ideal);
        "pathOffset"(kappa: Fun, s: f64, d: f64) => path_offset(|x| kappa.at(x), s, d).0;
        "steerForTurnOf"(p: P, asm: Car, path: PathKind, radius: f64, extra: Option<f64>) => steer_for_turn(&p, &asm, path, radius, extra.unwrap_or(0.0));
        "cornerRack"(s: SteeringSpec, id: CornerId, rack: f64) => s.corner_rack(id.k(), rack);
        "steeringWheelAngle"(input: f64, s: SteeringSpec) => s.wheel_angle(input);
        "inputForWheelAngle"(w: f64, s: SteeringSpec) => s.input_for(w);
        "inputPerRev"(input: f64, s: SteeringSpec) => s.per_rev(input);
        "tiedToPartner"(p: TieIn, id: CornerId) => tied_to_partner(&p.settings, &p.diff, id.k());
        "steerBrakeTied"(p: TieIn) => steer_brakes_tied(&p);
        "assistMax"(s: SteerSystem, w: f64, u: f64) => s.assist_max(w, u);
        "driverShare"(s: SteerSystem, e: f64, w: f64, u: f64) => s.driver_share(e, w, u);
        "steerLimit"(s: SteerSystem, tires: f64, u: f64) => s.limit(tires, u);
        "steerLimitBy"(s: SteerSystem, g: Vec<SteerGroup>, u: f64) => s.limit_by(&g, u);
        "driverFor"(s: SteerSystem, g: Vec<SteerGroup>, dir: f64, w: f64, u: f64) => s.driver_for(&g, dir, w, u);
        "steerLevers"(p: P, asm: Car) => steer_levers(&p, &asm, &steer_table(&p, &asm)).map(keep);
        "tireSteerTorque"(l: K<Arc<SteerLevers>>, p: P, rack: f64, tires: CorOpt<TireAt>, o: Quat, trail: f64) => tire_steer_torque(&l, &p, rack, &std::array::from_fn(|k| tires[k].as_ref().map_or(WorldTire::default(), TireAt::tire)), &[0.0; 4], &o, trail, None);
        "classifyState"(f: FactsIn, c: CheckProfile) => classify_state(&f.facts(), &c, &|_| true);
        "checkResiduals"(r: Option<VehicleResult>, c: CheckProfile) => check_residuals(r.as_ref(), &c);
        "evalSignals"(n: Vec<SignalNode>, f: SignalFrame) => eval_signals(&n, &f);

        // What a drive is judged by.
        "riskCriterion"(dr: [f64; 3], level: String) => { let q = risk_criterion(dr, if level == "low" { &LOW } else { &MEDIUM }, 0.0); obj! { beta: q.beta, axis: AXES[q.axis], dr: q.dr, limit: q.limit } };
        "newSpine"() => SpineState::default();
        "spineStep"(s: SpineState, a: [f64; 3], h: f64) => { let mut s = s; s.step(a, h); s };
        "dynamicResponse"(s: SpineState) => s.response();
        "injuryFinding"(set: CheckSetting, med: Option<HurtIn>, low: Option<HurtIn>) => found(|o| injury_finding(&set, hurt(med), hurt(low), o));
        "partFinding"(set: CheckSetting, part: PeakIn, over: Option<OverIn>) => found(|o| part_finding(&set, &PartPeak { r: part.r, k: part.id.k(), t: part.t }, o, over.map(|v| PartOver { r: v.r, k: v.id.k(), t: v.t, ratio: v.ratio, worst: v.worst.map(|w| (w.part.into(), w.used)) }).as_ref()));
        "brokeFindings"(set: CheckSetting, all: Vec<BrokeIn>) => found(|o| broke_findings(&set, &all.into_iter().map(|b| Broken { k: b.id.k(), part: b.part.map(|p| p.into()), t: b.t, r: b.r, ratio: b.ratio, again: b.again, spell: 0 }).collect::<Vec<_>>(), o));
        "frameFindings"(sev: Severity, x: f64, before: Cor<Gave>, after: Cor<Gave>, when: CorOpt<f64>) => found(|o| frame_findings(sev, x, &gave(&before), &gave(&after), &std::array::from_fn(|k| when[k]), o));
        "speedNote"(s: SegmentSpec, c: CheckProfile, d: SpeedFacts) => speed_note(&s, &c, &d);
        "endSpeedNote"(s: SegmentSpec, c: CheckProfile, u: f64, t: f64) => end_speed_note(&s, &c, u, t);
        "techniqueText"(q: Techniques, p: P) => technique_text(&q, &p);
        "spellBook"(handling: bool, grip: f64) => keep(RefCell::new(SpellBook::new(handling, grip)));
        "spellSee"(b: K<RefCell<SpellBook>>, f: Vec<Finding>, t: f64, lost: f64, dt: f64) => b.borrow_mut().see(&f, t, lost, dt);
        "spellReport"(b: K<RefCell<SpellBook>>) => found(|o| b.borrow().report(o));
        "steerRatingOf"(p: P, asm: Car, id: CornerId, load: f64) => steer_rating(&p, &asm, id.k(), load);
        "worstPart"(p: P, asm: Car, id: CornerId, at: PartAt, load: f64, limit: f64) => worst_part(&p, &asm, id.k(), &at.moment(), load, limit).map(|w| obj! { part: w.0, ratio: w.1, past: w.2.iter().map(|q| obj! { part: q.0, ratio: q.1 }).collect::<Vec<_>>() });
        "partUse"(p: P, asm: Car, load: Cor<f64>, limit: f64, own: bool) => keep(RefCell::new(PartUseTracker::new(&p, &asm, std::array::from_fn(|k| load[k]), limit, |_, c| if own { c.load_ratings(None) } else { None })));
        "partUseStep"(t: K<RefCell<PartUseTracker>>, id: CornerId, at: PartAt, time: f64, seg: usize) => t.borrow_mut().step(id.k(), &at.moment(), time, seg);
        "partUseStart"(t: K<RefCell<PartUseTracker>>) => t.borrow_mut().start_segment();
        "partUseRead"(t: K<RefCell<PartUseTracker>>) => { let t = t.borrow(); obj! { run: t.run, segment: t.segment } };
        "partUseSave"(t: K<RefCell<PartUseTracker>>) => keep(t.borrow().save());
        "partUseRestore"(t: K<RefCell<PartUseTracker>>, s: K<PartUseState>) => t.borrow_mut().restore(&s);
        "loadText"(l: PartLoad) => load_text(&l);
        "spinSpeed"(ground: f64, given: f64, asked: f64, push: Option<Fun>) => { let f = push.map(|p| move |v: f64| p.at(v)); spin_speed(ground, given, asked, f.as_ref().map(|f| f as &(dyn Fn(f64) -> f64 + Send + Sync))) };
        "treadSpeed"(w: SpinIn, prev: f64, push: Option<Fun>) => { let f = push.map(|p| move |v: f64| p.at(v)); tread_speed(&w.wheel(), prev, f.as_ref().map(|f| f as &(dyn Fn(f64) -> f64 + Send + Sync))) };
        "wheelGroundSpeeds"(v: f64, yaw: f64, half: f64) => each(wheel_ground_speeds(v, yaw, half));
        "driveNow"(t: CorOpt<DriveTire>) => drive_now(&std::array::from_fn(|k| t[k]));

        // Drifting.
        "driftCarOf"(p: P, asm: Car, car: K<PlanCar>) => { let c = drift_car(&p, &asm, &car); obj! { data: obj! { mass: c.mass, wheelbase: c.wheelbase, toFront: c.to_front, cgHeight: c.cg_height, drivenRear: c.driven_rear, rear: obj! { grip: c.rear.0, pressure: c.rear.1 }, lock: c.lock, rollingResistance: c.rolling_resistance }, id: keep(c) } };
        "driftCarWith"(c: K<DriftCar>, o: DriftChange) => { let mut c = (*c.0).clone(); if o.lock.is_some() { c.lock = o.lock; } if let Some(f) = o.push { c.drive = Some(Arc::new(move |_| f)); } if o.no_drag { c.aero = None; c.rolling_resistance = 0.0; } keep(c) };
        "driftSteady"(c: K<DriftCar>, r: f64, beta: f64) => drift_steady(&c, r, beta);
        "driftPlan"(c: K<DriftCar>, r: f64, beta: f64) => drift_plan(&c, r, beta);
        "driftAim"(d: DriftPlan) => d.aim().cloned();
        "driftText"(d: DriftPlan) => d.text();
        "powerUse"(segs: Vec<SegmentSpec>, car: crate::calls::PlanCarIn, targets: Vec<f64>, radius: f64, pt: Option<Powertrain>) => { let (segments, total) = crate::power_use::power_use(&segs, &car.car(), &targets, radius, pt.as_ref()); obj! { segments: segments, total: total } };

        // The searches' own parts.
        "boundedLeastSquares"(f: Fun, x0: Vec<f64>, lo: Vec<f64>, hi: Vec<f64>, o: Option<LsqAsk>) => least_squares(&mut one_by_one(|x| f.list(x)), &x0, &lo, &hi, &o.unwrap_or_default().options(), &mut |_| true);
        "multiStartLeastSquares"(f: Fun, x0: Vec<f64>, lo: Vec<f64>, hi: Vec<f64>, o: Option<LsqAsk>, starts: f64) => multi_start(&mut one_by_one(|x| f.list(x)), &x0, &lo, &hi, &o.unwrap_or_default().options(), starts, &mut |_| true);
        "latinHypercube"(n: usize, d: usize, seed: u32) => latin_hypercube(n, d, &mut Rng::new(seed));
        "sensitivity"(us: Vec<Vec<f64>>, ys: Vec<f64>, top: Option<usize>) => sensitivity(&us, &ys, top.unwrap_or(4));
        "bayesOpt"(dim: usize, seed: u32) => keep(RefCell::new(BayesOpt::new(dim, seed)));
        "bayesObserve"(b: K<RefCell<BayesOpt>>, x: Vec<f64>, y: f64) => b.borrow_mut().observe(&x, y);
        "bayesSuggest"(b: K<RefCell<BayesOpt>>, q: Option<usize>) => { let mut b = b.borrow_mut(); match q { Some(q) => b.suggest_batch(q), None => vec![b.suggest()] } };
    }
}
fn on_course(o: CarOnCourse) -> Raw { obj! { segment: o.segment, s: o.s, total: o.total, eY: o.e_y, ePsi: o.e_psi, u: o.u, v: o.v, where: o.at } }
