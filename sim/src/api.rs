//! What the app calls, by name, with JSON in and out.
use crate::assemble::*;
use crate::fault::attempt;
use crate::json::to_js;
use crate::problem::*;
use crate::solver::Poses;
use crate::suspension::characteristics::*;
use crate::suspension::compliance::*;
use crate::suspension::part_forces::*;
use crate::suspension::solid_axle::*;
use crate::suspension::steering::*;
use crate::suspension::travel::*;
use crate::suspension::wishbone::*;
use crate::v3::*;
use crate::vehicle::axle_table::*;
use serde::Deserialize;
use serde_json::json;
use std::sync::Arc;

fn get<'a, T: Deserialize<'a>>(a: &'a str) -> Result<T, String> { serde_json::from_str(a).map_err(|e| e.to_string()) }
/// The answer as JSON, or what went wrong.
pub fn call(name: &str, args: &str) -> Result<String, String> { attempt(|| run(name, args))? }
fn run(name: &str, args: &str) -> Result<String, String> {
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
        _ => return Err(json!({ "unknown": name }).to_string()),
    })
}
