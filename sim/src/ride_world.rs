//! A whole drive over the course: the driver, the car and everything noted on the way.
use crate::switches::SwitchKind;
use crate::assemble::Assembled;
use crate::checks::*;
use crate::drives::powertrain_force;
use crate::fault::attempt;
use crate::injury::*;
use crate::jsm::*;
use crate::line::line_at;
use crate::part_use::*;
use crate::plan::{plan_at, plan_duration, SpeedFn};
use crate::problem::*;
use crate::ride::*;
use crate::segments::*;
use crate::solver::Str;
use crate::steer::*;
use crate::suspension::part_forces::tire_force_in_corner;
use crate::suspension::strength::StrengthSource;
use crate::suspension::wishbone::at;
use crate::surface::*;
use crate::tire::model::TireForceModel;
use crate::tire::thermal::*;
use crate::v3::*;
use crate::vehicle::aero::{aero_forces, AeroInput};
use crate::vehicle::frame::*;
use crate::vehicle::vehicle::*;
use crate::wheel_spin::*;
use crate::world::*;
use crate::world_driver::*;
use std::sync::Arc;

pub fn dims_of(p: &VehicleProblem, asm: &Assembled) -> CarDims { CarDims { wheelbase: p.wheelbase, half_track: (asm.chars[FL].contact_point.x.abs() + asm.chars[RL].contact_point.x.abs()) / 2.0 } }
/// The car's width over its tires (m).
pub fn car_width_of(p: &VehicleProblem, asm: &Assembled) -> f64 { (2.0 * dims_of(p, asm).half_track + asm.corners.iter().fold(0.0, |a, c| max(a, c.tire.profile.span()))) / 1000.0 }
/// A state solved, or none when it doesn't settle.
pub fn solve_case(p: &VehicleProblem, asm: &Assembled, c: &CaseLoad, guess: Option<ChassisPose>) -> Option<VehicleResult> {
    let r = solve_vehicle(&vehicle_input_of(p, asm, c), &VehicleSolveOptions { guess, ..Default::default() });
    if r.converged { Some(r) } else { None }
}
/// About the most the tires give, standing (g).
pub fn available_g(p: &VehicleProblem, asm: &Assembled) -> f64 {
    *asm.made.rest_grip.get_or_init(|| solve_case(p, asm, &CaseLoad::default(), None).and_then(|r| r.grip).map_or(INF, |g| (0..4).fold(0.0, |a, k| a + g.corners[k].capacity) / (p.mass * G)))
}
/// `available_g` at `speed` (m/s): the aero downforce there adds to the tires' load. Scaled with the load as if the grip per newton stayed,
/// which overstates it a little (tires lose grip per newton as the load grows): this is the bound past which no suspension can pass.
pub fn available_g_at(p: &VehicleProblem, asm: &Assembled, speed: f64) -> f64 {
    let rest = available_g(p, asm);
    let Some(a) = p.aero_at(speed).filter(|_| speed > 0.0) else { return rest };
    let rh0 = (-asm.ground_y, -asm.ground_y);
    let f = aero_forces(&AeroInput { model: a.model.clone(), rho: a.rho, speed }, rh0, rh0, 0.0, 0.0, p.wheelbase);
    let down = max(0.0, -(f.lift_f + f.lift_r));
    rest * (1.0 + down / max(p.mass * G, 1e-6))
}
pub fn slip_difference(r: Option<&VehicleResult>) -> f64 {
    let Some(g) = r.and_then(|r| r.grip.as_ref()) else { return 0.0 };
    let mean = |a: usize, b: usize| (g.corners[a].slip_angle.abs() + g.corners[b].slip_angle.abs()) / 2.0;
    let d = (mean(FL, FR) - mean(RL, RR)) * (PI / 180.0);
    if d.is_finite() { d } else { 0.0 }
}
/// What a state is judged by; `ground`: the road under the frame, when the wheels' own don't tell it.
pub fn state_facts<'a>(p: &VehicleProblem, asm: &Assembled, e: &RoadEffective, speed: f64, offset: &CorOpt<f64>, result: Option<&'a VehicleResult>, steer: Option<SteerNeed>, ground: Option<&dyn Fn(f64, f64) -> f64>) -> StateFacts<'a> {
    let track = asm.chars[FL].contact_point.x.abs() + asm.chars[RL].contact_point.x.abs();
    let frame = asm.frame.as_ref().and_then(|f| match (ground, result.filter(|r| r.converged)) {
        (Some(g), _) => result.map(|r| frame_clearance(f, &r.pose, g)),
        (None, Some(r)) => Some(frame_clearance(f, &r.pose, ground_plane(asm.ground_y, std::array::from_fn(|k| offset[k].unwrap_or(0.0)), p.wheelbase, asm.chars[FL].contact_point.x.abs()))),
        _ => None,
    });
    StateFacts {
        result, lateral_g: e.lateral_g, rollover_g: track / 2.0 / max(p.cg.height, 1.0), brake_force: p.mass * G * e.braking_g,
        required_g: hypot2(e.lateral_g, e.accel_g - e.braking_g) / max(e.gravity_scale, 1e-6), available_g: available_g_at(p, asm, speed), steer, handling: None, frame,
        hitch: p.trailer.as_ref().map(|t| HitchFacts { load: result.and_then(|r| r.hitch.as_ref()).map_or(f64::NAN, |h| -h.force.y), limit: t.tongue_limit.unwrap_or(0.0), share: t.tongue_share }),
    }
}
pub fn tire_ratings(asm: &Assembled) -> Arc<[TireRating; 4]> { asm.made.tires.get_or_init(|| Arc::new(std::array::from_fn(|k| TireRating::new(&asm.corners[k].tire)))).clone() }
type WorstOf = (Str, f64, Vec<(Str, f64)>);
/// The corner's part nearest its own rating at a moment, and those past it.
pub fn worst_part(p: &VehicleProblem, asm: &Assembled, k: usize, m: &PartMoment, static_load: f64, limit: f64) -> Option<WorstOf> {
    let c = asm.built[p.roots[k].k()].as_ref()?;
    let rated = c.part_ratings(steer_rating(p, asm, k, static_load).as_ref()).filter(|r| !r.0.is_empty())?;
    let own = p.steering.as_ref().map_or(m.rack, |s| s.corner_rack(k, m.rack));
    let rack = if p.steering.as_ref().is_some_and(|s| s.steers(k)) { if is_left(k) { own } else { -own } } else { 0.0 };
    let s = attempt(|| c.solve(&at(m.travel, rack), None)).ok().filter(|s| s.solve.converged())?;
    let f = c.part_forces(&s, &[tire_force_in_corner(s.spin_axis, is_left(k), m.fx, m.fy, m.load)])?.into_iter().next()?;
    let (n, top) = ((max(static_load, 1.0) * limit) / 3.0, rated.top());
    let mut best: Option<(Str, f64)> = None; let mut past = vec![];
    let specs = p.strength.as_ref().and_then(|s| s.specs(k));
    for q in &f {
        if specs.and_then(|s| s.get(&*q.part)).is_some_and(|s| s.source != StrengthSource::Estimate) { continue; }
        let Some(&r0) = rated.get(&q.part).filter(|&&r| r != 0.0 && !(r < 0.02 * top)) else { continue };
        let ratio = q.force / (r0 * n);
        if best.as_ref().is_none_or(|b| ratio > b.1) { best = Some((q.part.clone(), ratio)); }
        if ratio > 1.0 { past.push((q.part.clone(), ratio)); }
    }
    best.map(|b| (b.0, b.1, past))
}

/// A trailer's swing about the line it would follow without slip.
#[derive(Clone, Copy, Debug, Default)]
struct SwayState { phi: f64, phi_k: f64, dev_lp: f64 }
impl SwayState { fn sway(&self) -> (f64, bool) { let dev = self.phi - self.phi_k; ((dev - self.dev_lp).abs(), dev.abs() > 0.52 || self.phi.abs() >= 1.2) } }
/// What the drive has noted so far, carried from one segment to the next.
#[derive(Clone)]
struct Notes {
    load_mean: [f64; 4], lift_time: f64, bump_stop_time: f64, load_var: f64, acc_sum: f64, count: f64, last_t: f64, bump_work: f64, dissipated: f64, kick_mean: f64, max_kick: f64, max_path_error: f64, max_sideslip: f64,
    roll_margin: Option<RollMargin>, t0: f64, next_frame: f64, sway: Option<SwayState>, max_sway: f64, pedal_swaps: f64, pedal_side: f64, wheels: WheelSpin, spine: SpineState, heat: [TireHeat; 4], steer: SteerEffortRun, drive: DriveBins,
}
/// The drive at the start of a segment: it can be taken up from here.
pub struct RideCheckpoint { pub segment: usize, pub frame_count: usize, pub frame_dt: f64, st: WorldState, last: Option<WorldEval>, driver: WorldDriverState, memory: Memory, notes: Notes, part_use: PartUseState }

fn mid(a: V3, b: V3) -> V3 { [(a[0] + b[0]) / 2.0, (a[1] + b[1]) / 2.0, (a[2] + b[2]) / 2.0] }
/// Turns a vector by a rotation (or back).
pub fn turn(o: &Quat, v: V3, inv: bool) -> V3 {
    let q = if inv { [-o[1], -o[2], -o[3]] } else { [o[1], o[2], o[3]] };
    let t = scl3(crs3(q, v), 2.0);
    add3(add3(v, scl3(t, o[0])), crs3(q, t))
}
fn body_up_z(o: &Quat) -> f64 { let [w, x, y, z] = *o; 2.0 * (y * z + w * x) }
#[derive(Clone, Copy)]
struct Hold { most: f64, last: f64, n: usize }

#[allow(non_snake_case)]
pub fn ride_world(p: &Arc<VehicleProblem>, asm: &Assembled, segments: &[SegmentSpec], o: &RideOptions, hooks: &mut RideHooks) -> RideRun {
    let n_seg = segments.len();
    let dims = dims_of(p, asm); let car_width = car_width_of(p, asm); let ht = dims.half_track / 1000.0;
    let planned = |sg: &SegmentSpec| sg.plan.as_ref().is_some_and(|p| p.s.len() > 1);
    let durations: Vec<f64> = segments.iter().map(|sg| if planned(sg) { plan_duration(sg.plan.as_ref().unwrap()) } else { let v = (sg.v0 + sg.v1) / 2.0; if v > 0.0 { sg.distance / v } else { 0.0 } }).collect();
    let total = durations.iter().fold(0.0, |a, b| a + b);
    let resume = o.resume.as_ref().filter(|r| r.segment > 0 && r.segment < n_seg);
    let frame_dt = resume.map(|r| r.frame_dt).or(o.frame_dt).unwrap_or(max(1.0 / o.hz, total / o.max_frames));
    let from = resume.map_or(0, |r| r.segment); let before = resume.map_or(0, |r| r.frame_count);
    let mut stop = n_seg.saturating_sub(1).min(o.stop_after.unwrap_or(usize::MAX));
    let mut run = RideRun { findings: vec![vec![]; n_seg], frame_dt: Some(frame_dt), ..Default::default() };
    if !(total > 0.0) { return run; }
    run.checkpoints = vec![None; n_seg + 1]; run.how = vec![None; n_seg]; run.times = vec![None; n_seg]; run.technique = vec![None; n_seg]; run.tire_temps = vec![None; n_seg]; run.tire_start = vec![None; n_seg];
    let handling = o.handling; let drv = handling && o.driver_speed;
    let mut starts = Vec::with_capacity(n_seg); segments.iter().fold(0.0, |a, sg| { starts.push(a); a + sg.distance });
    let map = Arc::new(surface_map(segments));
    let mut car = world_car(p, asm, map.clone());
    let mass = p.mass; let corners = &asm.corners;
    let can_drive = corners.iter().any(|c| c.drive != DriveMount::None);
    let crr = max(0.0, p.rolling_resistance.unwrap_or(0.0));
    let rh0 = (-asm.ground_y, -asm.ground_y);
    let trailer = car.trailer_info();
    let pulled = mass + trailer.map_or(0.0, |t| t.0);
    let width_checks = |sg: &SegmentSpec| lane_share(sg.checks.as_ref().unwrap_or(&BASE).threshold(CheckId::PathError));
    let room = segments.iter().map(|sg| (track_of(sg.track_width, width_checks(sg), car_width, o.lane_car_width) - car_width) / 2.0).collect();
    let resist_of = |air: Option<AirSpec>| -> SpeedFn { Arc::new(move |u| air.as_ref().filter(|_| u > 0.0).map_or(0.0, |a| aero_forces(&AeroInput { model: a.model.clone(), rho: a.rho, speed: u }, rh0, rh0, 0.0, 0.0, 2600.0).drag) + crr * pulled * G) };
    let mut driver = WorldDriver::new(&car, p, asm, &map, segments.iter().map(|s| DriverSegment::of(s, s.drift.as_deref().cloned())).collect(), DriverOptions {
        hands: o.driver, exact: !drv, resist: Some(resist_of(p.aero.clone())), resist_sets: air_sets(p).into_iter().map(resist_of).collect(), line: o.line.clone(), catch_slides: o.catch_slides, room: if o.edge_room { Some(room) } else { None }, feet: o.feet, slide_ease: o.slide_ease, line_ease: o.line_ease, ..Default::default() });
    let pt = powertrain_force(p, asm); let push_of: Push = pt.as_deref();
    let L = max(p.wheelbase, 1.0) / 1000.0;
    let kickback = Kickback::new(p, asm);
    let seat = p.seat.unwrap_or_default();
    let seat_b = [p.cg.x / 1000.0, (asm.ground_y + p.cg.height + seat.above) / 1000.0, (p.cg.z + seat.ahead) / 1000.0];
    let seat_vel = |s: &WorldState| add3(s.v, crs3(s.w, turn(&s.o, seat_b, false)));
    let mut st = car.place(0.0);
    {
        let c = center_at(&map, 0.0); let (g, u0) = (segments[0].grade, segments[0].v0);
        st.v = [u0 * cos(c.heading) * cos(g), u0 * sin(c.heading) * cos(g), u0 * sin(g)];
    }
    let mut last: Option<WorldEval> = None;
    let static_load = car.c.static_load;
    let mut uses = PartUseTracker::new(p, asm, static_load, BASE.threshold(CheckId::PartOverload).unwrap_or(4.5), |k, c| c.load_ratings(steer_rating(p, asm, k, static_load[k]).as_ref()));
    let op_temp = match &corners[FL].tire.model { TireForceModel::Gas { conditions, .. } => conditions.operating_temperature, _ => 20.0 };
    let air_of = |sg: &SegmentSpec| sg.weather.and_then(|w| w.air).unwrap_or(op_temp);
    let heat_spec: [ThermalSpec; 4] = std::array::from_fn(|k| thermal_spec(&corners[k].tire.profile));
    let compound: [Option<TireCompound>; 4] = std::array::from_fn(|k| p.tire_compound_corners[k].or(*p.tire_compound.at(is_front(k))));
    let air0 = air_of(&segments[0]);
    let mut q = Notes {
        load_mean: static_load, lift_time: 0.0, bump_stop_time: 0.0, load_var: 0.0, acc_sum: 0.0, count: 0.0, last_t: 0.0, bump_work: 0.0, dissipated: 0.0, kick_mean: f64::NAN, max_kick: 0.0, max_path_error: 0.0, max_sideslip: 0.0,
        roll_margin: None, t0: 0.0, next_frame: 0.0, sway: trailer.map(|_| SwayState::default()), max_sway: 0.0, pedal_swaps: 0.0, pedal_side: 0.0, wheels: WheelSpin::new(segments[from].v0), spine: Default::default(),
        heat: [TireHeat { tread: air0, air: air0 }; 4], steer: Default::default(), drive: Default::default(),
    };
    if let Some(r) = resume { st = r.st; last = r.last.clone(); driver.st = r.driver.clone(); car.recall(&r.memory); q = r.notes.clone(); uses.restore(&r.part_use); }
    let apply_heat = |car: &mut WorldCar, heat: &[TireHeat; 4]| car.set_tire_heat(Some(std::array::from_fn(|k| grip_at_temperature(compound[k], heat[k].tread))), Some(std::array::from_fn(|k| stiffness_at(&corners[k].tire.model, heat[k].air))));
    let temps_of = |heat: &[TireHeat; 4]| TireTemps::from_fn(|k| TireTemp { tread: heat[k].tread, air: heat[k].air, pressure: hot_pressure(&corners[k].tire.model, heat[k].air) });
    apply_heat(&mut car, &q.heat);
    let ratings = tire_ratings(asm);
    let mut fs_in = vehicle_input_of(p, asm, &CaseLoad { speed: 1.0, ..Default::default() });
    let autos = !p.switches.is_empty();
    let (fs_aero, fs_rolling) = (fs_in.aero.clone(), fs_in.rolling_resistance);
    let mut aero_outside: Vec<String> = vec![];
    macro_rules! save { ($i:expr) => { Some(Arc::new(RideCheckpoint { segment: $i, frame_count: before + run.frames.len(), frame_dt, st, last: last.clone(), driver: driver.st.clone(), memory: car.memory(), notes: q.clone(), part_use: uses.save() })) } }

    for (i, sg) in segments.iter().enumerate() {
        if i < from { continue; }
        if i > stop || run.ended.is_some() { break; }
        run.checkpoints[i] = save!(i);
        let T = durations[i];
        if !(T > 0.0) { continue; }
        car.set_broken(sg.broken);
        let hold = |b: Option<&SegmentSpec>, k: usize| b.and_then(|s| s.bumps.as_ref()).and_then(|b| b[k]).unwrap_or(0.0);
        let prev_sg = if i > 0 { Some(&segments[i - 1]) } else { None };
        let (h_from, h_to): ([f64; 4], [f64; 4]) = (std::array::from_fn(|k| hold(prev_sg, k)), std::array::from_fn(|k| hold(Some(sg), k)));
        let easing = h_from != h_to;
        let ease_hold = |car: &mut WorldCar, s: f64| {
            let mut all = 1.0;
            let v = std::array::from_fn(|k| {
                let (a, b, fp) = (h_from[k], h_to[k], car.c.foot[k]);
                let kc = min(1.0, max(0.0, s) / (2.0 * fp.half + sqrt((2.0 * fp.reach * (b - a).abs()) / 1000.0)));
                all = min(all, kc);
                a + (b - a) * kc
            });
            car.hold(v);
            all
        };
        let mut s_ease = 0.0; let mut k_ease = ease_hold(&mut car, if easing { 0.0 } else { INF });
        let checks: &CheckProfile = sg.checks.as_ref().unwrap_or(&BASE);
        let air_t = air_of(sg); let track_t = sg.weather.and_then(|w| w.track).unwrap_or(air_t);
        let fg = checks.or_base(CheckId::FrameGive);
        let give_x = fg.threshold.unwrap_or(6.0); let giving = fg.severity != Severity::Pass;
        car.set_frame_give(if giving { Some(static_load.map(|l| give_x * max(l, 1.0))) } else { None });
        let gave0 = car.frame_gave(); let mut gave_t = [None; 4];
        let off_limit = off_course_limit(car_width, lane_share(checks.threshold(CheckId::PathError)), sg.track_width, o.lane_car_width);
        let mut spells = SpellBook::new(handling, o.grip_time);
        let mut peak = LandingPeaks::new(ratings.clone());
        let mut po = checks.or_base(CheckId::PartOverload);
        po.threshold2 = Some(po.threshold.unwrap_or(4.5) / p.strength.as_ref().map(|s| s.factor).filter(|&f| f > 0.0).unwrap_or(1.5));
        let rated = po.severity != Severity::Pass; let break_at = po.threshold.unwrap_or(4.5);
        let mut part = PartPeak::default(); let mut over: Option<PartOver> = None;
        uses.start_segment();
        let pm = checks.or_base(CheckId::PartMargin);
        let mut spell = [Hold { most: 0.0, last: -INF, n: 0 }; 4]; let mut broken: Vec<Broken> = vec![];
        let inj = checks.or_base(CheckId::DriverInjury); let judge_injury = inj.severity != Severity::Pass;
        let (mut inj_med, mut inj_low): (Option<InjuryPeak>, Option<InjuryPeak>) = (None, None);
        let n_steps = max(1.0, (T / o.dt).ceil()); let h = T / n_steps;
        let to_stop = (if planned(sg) { plan_at(sg.plan.as_ref().unwrap(), sg.distance).0 } else { sg.v1 }) < 0.1;
        let max_steps = (max(n_steps * 4.0, (sg.distance / 0.5 / h).ceil()) + (5.0 / h).ceil()) as usize;
        let mut gone: Option<(EndWhy, String)> = None;
        let (mut crawl, mut next_check, mut t_end, mut seg_end) = (0.0, q.t0, T, false);
        let (mut lifted, mut slowed, mut held, mut v_min, mut kick_seg, mut kick_t, mut u_now) = (0.0, 0.0, 0.0, INF, 0.0, 0.0, 0.0);
        let (mut steer_peak, mut steer_held, mut steer_pushed) = (SteerPeak::default(), 0.0, false);
        let mut tech = Techniques::default(); let (mut slide_prev, mut tech_prev, mut kick_sized) = (false, None, false);
        let mut on = CarOnCourse::default();
        let mut stable = true;
        for n in 1..=max_steps {
            if seg_end { break; }
            if n % 16 == 0 { crate::live::check(); }
            let tt = n as f64 * h; let t = q.t0 + tt;
            if easing && k_ease < 1.0 { k_ease = ease_hold(&mut car, s_ease); }
            let (drive, _, note) = driver.command(&mut car, &st, last.as_ref(), h);
            let v_seat = seat_vel(&st);
            let e = &*last.insert(car.step(&mut st, h, Some(&drive)));
            if !(st.p.iter().chain(&st.o).chain(&st.q).all(|x| x.is_finite())) {
                run.findings[i].push(Finding { check: CheckId::NoSolution, severity: Severity::Fail, text: format!("The ride simulation became unstable at {} s", fixed(t, 2)), corners: None, t: None });
                stable = false; break;
            }
            if giving { let g = car.frame_gave(); for k in 0..4 { if gave_t[k].is_none() && g[k].0 > gave0[k].0 { gave_t[k] = Some(t); } } }
            {
                let f = turn(&st.o, add3(scl3(sub3(seat_vel(&st), v_seat), 1.0 / h), [0.0, 0.0, G]), true);
                q.spine.step([f[2], f[0], f[1]], h);
                if judge_injury {
                    let dr = q.spine.response(); let (m, l) = (risk_criterion(dr, &MEDIUM, t), risk_criterion(dr, &LOW, t));
                    if inj_med.is_none_or(|x| m.beta > x.beta) { inj_med = Some(m); }
                    if inj_low.is_none_or(|x| l.beta > x.beta) { inj_low = Some(l); }
                }
            }
            let racks: [f64; 4] = if autos { std::array::from_fn(|k| driver.rack_of(k)) } else { [driver.st.hands.rack; 4] };
            for k in 0..4 {
                let w = &e.tires[k]; let m = PartMoment { fx: w.fx, fy: w.fy, load: w.load, travel: st.q[k] * 1000.0, rack: racks[k], force: None };
                uses.step(k, &m, t, i);
            }
            if rated { for k in 0..4 {
                let w = &e.tires[k];
                let r = sqrt(w.load * w.load + w.fx * w.fx + w.fy * w.fy) / max(static_load[k], 1.0);
                if r > part.r { part = PartPeak { r, k, t }; }
                let sp = &mut spell[k];
                if !(r > break_at) { sp.most = 0.0; continue; }
                if sp.most == 0.0 { sp.n += 1; }
                if !(r > sp.most) && t - sp.last < 0.01 { continue; }
                sp.most = max(sp.most, r); sp.last = t;
                let worst = worst_part(p, asm, k, &PartMoment { fx: w.fx, fy: w.fy, load: w.load, travel: st.q[k] * 1000.0, rack: racks[k], force: None }, static_load[k], break_at);
                let ratio = worst.as_ref().map_or(r / break_at, |w| w.1);
                if over.as_ref().is_none_or(|o| ratio > o.ratio) { over = Some(PartOver { r, k, t, ratio, worst: worst.as_ref().map(|w| (w.0.clone(), w.1)) }); }
                let past: Vec<(Option<Str>, f64)> = match worst { Some(w) => w.2.into_iter().map(|x| (Some(x.0), x.1)).collect(), None if ratio > 1.0 => vec![(None, ratio)], None => vec![] };
                for (part, ratio) in past { match broken.iter_mut().find(|b| b.k == k && b.part == part) {
                    None => broken.push(Broken { k, part, t, r, ratio, again: vec![], spell: sp.n }),
                    Some(b) => { if b.spell != sp.n { b.again.push(t); b.spell = sp.n; } b.r = max(b.r, r); b.ratio = max(b.ratio, ratio); }
                } }
            } }
            {
                let ps = if note.force > 0.02 * pulled * G { 1.0 } else if note.force < -0.02 * pulled * G { -1.0 } else { 0.0 };
                if ps != 0.0 && q.pedal_side != 0.0 && ps != q.pedal_side { q.pedal_swaps += 1.0; }
                if ps != 0.0 { q.pedal_side = ps; }
            }
            on = driver.locate(&car, &st);
            let s_now = on.total - starts[i];
            s_ease = s_now; u_now = on.u;
            if note.lifted { lifted += h; } if note.slowed { slowed += h; } if note.held { held += h; }
            if note.tech == Some(Tech::Hb) { if tech_prev != Some(Tech::Hb) { tech.hb_pulls += 1; } tech.hb_time += h; }
            if note.tech == Some(Tech::Lfb) { tech.lfb += h; }
            if let Some(b) = note.steer_brake.filter(|&b| b != 0.0) { tech.sb_time += h; tech.sb_most = max(tech.sb_most, b); }
            if note.entry { match note.tech { Some(Tech::Clutch) => tech.clutch += 1, Some(Tech::Power) => tech.power += 1, _ => {} } }
            if note.kick_swap { tech.swapped += 1; }
            if note.entry { kick_sized = false; }
            if note.kick_sized && !kick_sized { tech.sized += 1; kick_sized = true; }
            let burnout = note.tech == Some(Tech::Ll);
            if burnout { tech.ll += h; let rt = (q.heat[RL].tread + q.heat[RR].tread) / 2.0; tech.ll_tread = Some((tech.ll_tread.map_or(rt, |x| x.0), rt)); }
            if run.tire_start[i].is_none() && !burnout { run.tire_start[i] = Some(temps_of(&q.heat)); }
            if note.slide { if !slide_prev { tech.slides += 1; } tech.slide_time += h; }
            slide_prev = note.slide;
            if let Some(d) = note.drift { tech.drift_time += h; tech.drift_sum += d.abs() * h; }
            tech_prev = note.tech;
            v_min = min(v_min, u_now);
            let wants = max(note.target, speed_along(sg, s_now + 2.0)) > 1.0 && !sg.coast && !burnout;
            crawl = if u_now < 0.5 && wants { crawl + h } else { 0.0 };
            seg_end = s_now >= sg.distance || (to_stop && s_now >= sg.distance - 1.0 && u_now.abs() < 0.05);
            if seg_end { t_end = tt; }
            else if crawl > 5.0 || n == max_steps || (wants && u_now < -0.5) { gone = Some((EndWhy::Stuck, stuck_text(crawl, s_now, sg.distance, u_now < -0.5))); }
            let fr = car.road_frame(&st, e);
            let mut push = [0.0; 4];
            for k in 0..4 { push[k] = e.tires[k].load * dot3(e.tires[k].normal, fr.fwd); q.bump_work -= push[k] * max(u_now, 0.0) * h; }
            q.dissipated += e.diss * h;
            if kickback.any() {
                let tk = kickback.torque(|k| { let w = &e.tires[k]; (w.load, w.fy, w.drive_ask + w.brake_ask) }, &push);
                q.kick_mean = if q.kick_mean.is_finite() { q.kick_mean + (tk - q.kick_mean) * min(1.0, h / 0.3) } else { tk };
                let kick = (tk - q.kick_mean).abs();
                if kick > kick_seg { kick_seg = kick; kick_t = t; }
            }
            if let Some(x) = &driver.st.steer_fx {
                if x.share > steer_peak.share { steer_peak = SteerPeak { share: x.share, torque: x.driver, t }; }
                if x.limited { steer_held += h; }
                if x.pushed { steer_pushed = true; }
            }
            let w = on.at;
            let grav = G * sin(w.bank) * cos(w.grade);
            let hf = e.trailer.as_ref().map(|t| t.force);
            let sum_fy = e.tires.iter().fold(0.0, |a, x| a + x.fy) + hf.map_or(0.0, |f| dot3(f, fr.left));
            let sum_fx = e.tires.iter().fold(0.0, |a, x| a + x.fx + x.roll) + hf.map_or(0.0, |f| dot3(f, fr.fwd));
            let ay = (sum_fy / mass + grav) / (G * max(cos(w.bank), 0.1));
            let ax = (sum_fx - e.aero.as_ref().map_or(0.0, |a| a.f.drag)) / (mass * G) - sin(w.grade);
            let beta = atan2(on.v, max(u_now, 0.5)) * DEG;
            if handling { q.max_path_error = max(q.max_path_error, on.e_y.abs()); if u_now >= KINEMATIC_SPEED { q.max_sideslip = max(q.max_sideslip, beta.abs()); } }
            if handling && gone.is_none() { gone = off_course_of(on.e_y, on.e_psi, off_limit); }
            if let (Some(ts), Some(et), Some(tr)) = (&mut q.sway, &e.trailer, &trailer) {
                ts.phi = atan2(dot3(et.fwd, fr.left), dot3(et.fwd, fr.fwd));
                let r = dot3(st.w, fr.up);
                if u_now >= KINEMATIC_SPEED {
                    let nk = add3(scl3(fr.fwd, -sin(ts.phi_k)), scl3(fr.left, cos(ts.phi_k)));
                    ts.phi_k += h * (dot3(et.hitch_v, nk) / tr.2 - r);
                    ts.dev_lp += (ts.phi - ts.phi_k - ts.dev_lp) * min(1.0, h / 1.0);
                } else { ts.phi_k = ts.phi; ts.dev_lp += (0.0 - ts.dev_lp) * min(1.0, h / 1.0); }
            }
            {
                let cg = on.cg; let hd = on.heading; let (ch, sh) = (cos(hd), sin(hd));
                let (fwd_h, left_h) = ([ch, sh, 0.0], [-sh, ch, 0.0]); let w4 = &e.tires;
                let across = |a: usize, b: usize| mid(w4[a].contact, w4[b].contact);
                let (xl, xr, cx) = (dot3(across(FL, RL), left_h), dot3(across(FR, RR), left_h), dot3(cg, left_h));
                let half = (xl - xr).abs() / 2.0;
                if half > 1e-3 {
                    let (lo, hi) = (min(xl, xr), max(xl, xr));
                    let margin = min(hi - cx, cx - lo) / half;
                    if q.roll_margin.is_none_or(|m| margin < m.margin) { q.roll_margin = Some(RollMargin { margin, t, speed: u_now, ay }); }
                    if margin < 0.0 && gone.is_none() { gone = Some((EndWhy::RolledOver, format!("Rolled over: the car's CG passed over its {} wheels' contact patches at {} km/h, {} g lateral", if (cx > hi) == (xl > xr) { "left" } else { "right" }, fixed(u_now * 3.6, 0), fixed(ay.abs(), 2)))); }
                }
                if gone.is_none() {
                    let bears = |a: usize, b: usize| w4[a].load > 1.0 || w4[b].load > 1.0;
                    let over = if bears(FL, FR) && dot3(sub3(cg, across(FL, FR)), fwd_h) > 0.0 { Some("front") } else if bears(RL, RR) && dot3(sub3(cg, across(RL, RR)), fwd_h) < 0.0 { Some("rear") } else { None };
                    if let Some(over) = over { gone = Some((EndWhy::RolledOver, format!("Flipped end over end: the car's CG passed over its {over} wheels' contact patches at {} km/h", fixed(u_now * 3.6, 0)))); }
                }
                if gone.is_none() && body_up_z(&st.o) < 0.0 { gone = Some((EndWhy::RolledOver, format!("Rolled over: the car is upside down at {} km/h", fixed(u_now * 3.6, 0)))); }
            }
            if gone.is_some() { t_end = tt; seg_end = true; }
            let is_frame = !(t + 1e-9 < q.next_frame && !seg_end);
            if !(is_frame || t + 1e-9 >= next_check) { continue; }

            // The state as the solver would see it, judged by the rules.
            let eff = road_effective(ay, ax, w.grade, w.bank, 0.0);
            fs_in.lateral_g = eff.lateral_g; fs_in.braking_g = eff.braking_g; fs_in.accel_g = eff.accel_g; fs_in.gravity_scale = eff.gravity_scale;
            let moving = u_now > 0.0;
            fs_in.speed = if moving { Some(u_now) } else { None }; fs_in.rolling_resistance = if moving { fs_rolling } else { 0.0 };
            fs_in.aero = if moving { fs_aero.clone().map(|a| AeroInput { speed: u_now, ..a }) } else { None };
            if autos {
                if let Some(x) = driver.air_in() { fs_in.aero = x.aero.as_ref().filter(|_| moving).map(|a| AeroInput { model: a.model.clone(), rho: a.rho, speed: u_now }); }
                let b = driver.brake_in().and_then(|x| x.brake.as_ref());
                fs_in.brake_bias = Some(b.map_or(p.brake_bias, |b| b.bias)); fs_in.brake_bias_curve = b.map_or_else(|| p.brake_bias_curve.clone(), |b| b.curve.clone());
            }
            let fs = force_setup(&fs_in);
            let mut result = car.result(&st, e, fs.notes, fs.unmet);
            if let Some(a) = &e.aero { for k in &a.outside { if !aero_outside.contains(k) { aero_outside.push(k.clone()); } } }
            if fs.brake_pedal.is_some() { result.brake_pedal = fs.brake_pedal; }
            let a_v = dot3([e.acc[0], e.acc[1], e.acc[2]], fr.up);
            let dtm = t - q.last_t; q.last_t = t;
            let loads: [f64; 4] = std::array::from_fn(|k| e.tires[k].load);
            for k in 0..4 {
                let fz = loads[k];
                if fz < 25.0 { q.lift_time += dtm; }
                if result.corners[k].on_bump_stop { q.bump_stop_time += dtm; }
                q.load_mean[k] += (fz - q.load_mean[k]) * min(1.0, dtm / 0.5);
                q.load_var += sq((fz - q.load_mean[k]) / max(static_load[k], 1.0));
            }
            q.acc_sum += a_v * a_v; q.count += 1.0;
            peak.note(t, a_v.abs() / G, &loads);
            next_check = t + o.check_every;
            if is_frame { q.next_frame = t + frame_dt; }
            let yaw_rate = st.w[2];
            {
                let ground = wheel_ground_speeds(u_now, yaw_rate, ht); let grip = result.grip.as_ref().unwrap();
                let radius: [f64; 4] = std::array::from_fn(|k| { let c = &result.corners[k]; (c.wheel_center.y - c.contact.y) / 1000.0 });
                q.wheels.step(dtm, &std::array::from_fn(|k| { let c = &result.corners[k]; WheelMoment { ground: ground[k], radius: radius[k], grip: Some(grip.corners[k]), load: c.tire_load, brake: c.brake_force } }), push_of);
                if burnout {
                    let rears = [RL, RR].into_iter().filter(|&k| e.tires[k].fx.abs() > 1.0);
                    let f = rears.clone().fold(0.0, |a, k| a + e.tires[k].fx.abs());
                    if f > 0.0 {
                        let v = push_of.map_or(15.0, |pf| spin_speed(ground[RL], f, max(f, pf(0.0)), push_of));
                        for k in rears { q.wheels.angle[k] += ((v - q.wheels.tread[k]) / max(radius[k], 0.05)) * dtm; q.wheels.tread[k] = v; }
                    }
                }
                if can_drive { add_drive(&mut q.drive, drive_now(&std::array::from_fn(|k| if corners[k].drive == DriveMount::None { None } else { let w = &e.tires[k]; Some(DriveTire { drive_ask: w.drive_ask, brake_ask: w.brake_ask, fx: w.fx, radius: radius[k], tread: q.wheels.tread[k] }) }))); }
                if dtm > 0.0 {
                    for k in 0..4 {
                        let w = &e.tires[k]; let along = w.vx.abs();
                        let friction = if w.load > AIR_LOAD { w.fx.abs() * (q.wheels.tread[k] - ground[k]).abs() + w.fy.abs() * along * tan(w.slip).abs() } else { 0.0 };
                        let pressure = hot_pressure(&corners[k].tire.model, q.heat[k].air);
                        heat_step(&mut q.heat[k], &heat_spec[k], &HeatInput { friction, rolling: (w.roll * w.vx).abs(), speed: along, load: w.load, pressure }, air_t, track_t, dtm);
                    }
                    apply_heat(&mut car, &q.heat);
                }
            }
            let mut offsets = CorOpt::default();
            for k in 0..4 { let d = result.corners[k].contact.y - asm.ground_y; if d.abs() > 1e-6 { offsets[k] = Some(d); } }
            let ds = driver.st.hands; let lq = o.line.as_ref().map(|l| line_at(l, w.total));
            let steer = if handling { driver_steer_need(p, driver.table(), L, &ds, on.e_y - lq.as_ref().map_or(0.0, |l| l.n), sg.path.straight(), lq.as_ref().map_or(w.curvature, |l| l.k)) }
                else if p.steering.is_some() && !sg.path.straight() { steer_for_turn(p, asm, sg.path, sg.radius, round(slip_difference(Some(&result)) / 8.7e-4) * 8.7e-4) } else { None };
            let sw = q.sway.map(|s| (s, s.sway()));
            if let (Some((_, s)), true) = (sw, handling) { q.max_sway = max(q.max_sway, s.0 * DEG); }
            let ground_at = |x: f64, z: f64| {
                let at: V3 = std::array::from_fn(|j| fr.O[j] + (fr.left[j] * x + fr.fwd[j] * z) / 1000.0);
                asm.ground_y + (road_z(&map, at[0], at[1], on.segment).0 - at[2]) * fr.up[2] * 1000.0
            };
            let mut facts = state_facts(p, asm, &eff, u_now, &offsets, Some(&result), steer, Some(&ground_at));
            if handling { facts.handling = Some(HandlingFacts {
                path_error: on.e_y, sideslip: if u_now >= KINEMATIC_SPEED { beta } else { 0.0 }, at_lock: ds.at_lock, car_width, track_width: sg.track_width, lane_car_width: o.lane_car_width.filter(|&c| c != 0.0),
                sway: sw.map(|s| s.1.0 * DEG), jackknife: sw.is_some_and(|s| s.1.1), articulation: sw.map_or(0.0, |s| s.0.phi * DEG),
            }); }
            use CheckId::*;
            let meant: &[CheckId] = match note.tech { Some(Tech::Ll) => &[Wheelspin, Lockup, AbsActive, Oversteer], Some(Tech::Hb) => &[Lockup, AbsActive], _ => &[] };
            let mut found = classify_state(&facts, checks, &|c| is_frame || spells.wants(c));
            found.retain(|x| x.check != BeyondGrip && !meant.contains(&x.check));
            spells.see(&found, t, lost_acceleration(&result, p.mass), o.check_every);
            if !is_frame { continue; }
            let path = center_at(&map, on.total);
            let heading = on.heading + 2.0 * PI * round((path.heading - on.heading) / (2.0 * PI));
            let frame = Arc::new(PlaybackFrame {
                t, segment: i, s: s_now, speed: u_now, ay, ax, grade: w.grade, bank: w.bank, ground_offset: offsets, pos: Xyz { x: fr.O[0], y: fr.O[1], z: fr.O[2] }, heading,
                rack: steer.map_or(ds.rack, |s| s.rack_used), severity: worst_severity(&found), tire_load: None, brake_temp: None,
                switches: if autos { driver.inputs() } else { vec![] }, racks: if autos && p.switches.iter().any(|s| s.kind == SwitchKind::Steer) { Some(Cor::from_fn(|k| racks[k])) } else { None },
                handling: if handling { Some(FrameHandling { path_error: on.e_y, sideslip: beta, yaw_rate, steer: ds.delta * DEG, at_lock: ds.at_lock, path: Xy { x: path.x, y: path.y }, trailer: sw.map(|s| FrameTrailerAngles { articulation: s.0.phi * DEG, sway: s.1.0 * DEG }) }) } else { None },
                utilization: Cor::from_fn(|k| { let u = result.grip.as_ref().unwrap().corners[k].utilization; if loads[k] > 25.0 && u < 100.0 { u } else { f64::NAN } }),
                findings: found.into_iter().filter(|x| x.severity != Severity::Pass).map(|x| x.text).collect(),
                wheel_rotation: Some(q.wheels.snapshot()), tire_temp: Some(temps_of(&q.heat)),
                ride: Some(FrameRide { pose: result.pose, travel: Cor::from_fn(|k| result.corners[k].travel), tire_load: Cor::from_fn(|k| loads[k]), lift: if loads.iter().all(|&l| !(l > 0.0)) { Some(max(0.0, result.pose.heave - car.c.steady.pose.heave)) } else { None } }),
                world: Some(FrameWorld { p: st.p, o: st.o, trailer: car.trailer_at(&st).map(|t| FrameTrailer { hitch: t.0, o: t.1, size: trailer.unwrap().3 }) }),
            });
            run.frames.push(frame);
            if let Some(f) = &mut hooks.on_frame { f(run.frames.last().unwrap(), before + run.frames.len() - 1); }
            if gone.is_some() { break; }
        }
        if !stable { continue; }
        let out = &mut run.findings[i];
        spells.report(out);
        peak.judge(checks, out);
        if rated { if !broken.is_empty() { broke_findings(&po, &broken, out); } else { part_finding(&po, &part, out, over.as_ref()); } }
        if pm.severity != Severity::Pass { part_margin_findings(pm.severity, &uses, out); }
        injury_finding(&inj, inj_med, inj_low, out);
        if giving { frame_findings(fg.severity, give_x, &gave0, &car.frame_gave(), &gave_t, out); }
        q.max_kick = max(q.max_kick, kick_seg);
        kickback_finding(checks, kick_seg, kick_t, out);
        if p.steer_system.is_some() && steer_peak.share > 0.0 {
            steer_heavy_finding(checks, &steer_peak, steer_held, steer_pushed, out);
            if steer_peak.share > q.steer.share { q.steer.share = steer_peak.share; q.steer.torque = steer_peak.torque; }
            q.steer.limited += steer_held;
        }
        run.tire_temps[i] = Some(temps_of(&q.heat));
        run.technique[i] = technique_text(&tech, p);
        if let Some((why, text)) = gone {
            let end = RideEnd { segment: i, t: q.t0 + t_end, why, text };
            out.push(end_finding(&end));
            run.ended = Some(end); run.times[i] = Some(t_end);
            q.t0 += t_end; stop = i;
            break;
        }
        if drv {
            out.extend(speed_note(sg, checks, &SpeedFacts { lifted, slowed, held, u_end: u_now, v_min, can_drive, t: q.t0 + t_end }));
            out.extend(end_speed_note(sg, checks, u_now, q.t0 + t_end));
        }
        let time = t_end - tech.ll;
        run.times[i] = Some(time);
        q.t0 += t_end;
        run.how[i] = Some(SegmentDrive {
            lifted, slowed, held, slide: tech.slide_time, time,
            end: SegmentEnd { u: u_now, v: on.v, yaw: st.w[2], e_y: on.e_y, e_psi: on.e_psi, roll: car.attitude(&st).2, heave: (0..4).fold(0.0, |a, k| a + st.q[k] * 0.25), steer: driver.st.hands.delta, tread: (0..4).fold(0.0, |a, k| a + q.heat[k].tread * 0.25) },
        });
        if i < stop { if let Some(f) = &mut hooks.stop_when { if f(i, &run.findings[i], run.how[i].as_ref()) { stop = i; } } }
    }
    if run.ended.is_none() { run.checkpoints[stop + 1] = save!(stop + 1); }
    let some = |on: bool, x: f64| if on { Some(x) } else { None };
    run.metrics = RideMeasures {
        lift_time: q.lift_time, bump_stop_time: q.bump_stop_time, duration: total, load_variation: sqrt(q.load_var / max(1.0, q.count * 4.0)), heave_acc_rms: sqrt(q.acc_sum / max(1.0, q.count)),
        max_path_error: some(handling, q.max_path_error), max_sideslip: some(handling, q.max_sideslip), pedal_swaps: some(drv, q.pedal_swaps), max_sway: some(trailer.is_some() && handling, q.max_sway), roll_margin: q.roll_margin,
        bump_work: Some(q.bump_work), dissipated: Some(q.dissipated), max_kickback: some(kickback.any(), q.max_kick), steer_effort: if p.steer_system.is_some() && q.steer.share > 0.0 { Some(q.steer) } else { None },
        drive_use: if q.drive.is_empty() { None } else { Some(drive_curve(&q.drive)) }, part_use: if uses.run_used() { Some(uses.run.clone()) } else { None },
    };
    run.last = Some(stop); run.aero_outside = aero_outside;
    run
}
