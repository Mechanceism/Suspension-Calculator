//! What the page and the tests call in the WebAssembly build.
use crate::jsm;
/// One of the simulation's math functions, by number (for comparing with another implementation).
#[no_mangle]
pub extern "C" fn math1(f: u32, x: f64) -> f64 {
    match f { 0 => jsm::sin(x), 1 => jsm::cos(x), 2 => jsm::tan(x), 3 => jsm::asin(x), 4 => jsm::acos(x), 5 => jsm::atan(x), 6 => jsm::exp(x), 7 => jsm::log(x), 8 => jsm::tanh(x), 9 => libm::sinh(x), 10 => libm::cosh(x), 11 => libm::cbrt(x), 12 => libm::log2(x), 13 => libm::log10(x), 14 => libm::log1p(x), 15 => libm::expm1(x), _ => f64::NAN }
}
#[no_mangle]
pub extern "C" fn math2(f: u32, x: f64, y: f64) -> f64 { match f { 0 => jsm::atan2(x, y), 1 => jsm::pow(x, y), _ => f64::NAN } }
