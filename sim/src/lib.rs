//! The simulation: the car, the tires, the road and the driver. The app uses it natively on all cores;
//! the page and the tests use the same code as WebAssembly.
pub mod api;
pub mod assemble;
pub mod checks;
pub mod fault;
pub mod jsm;
pub mod json;
pub mod line;
pub mod m3;
pub mod math;
pub mod plan;
pub mod problem;
pub mod quadrature;
pub mod road;
pub mod segments;
pub mod solver;
pub mod spring;
pub mod surface;
pub mod suspension;
pub mod tire;
pub mod v3;
pub mod vehicle;
pub mod world;
#[cfg(target_arch = "wasm32")]
pub mod wasm;
