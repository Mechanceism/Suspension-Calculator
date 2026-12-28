//! What the page and the tests call in the WebAssembly build.
use crate::jsm;
/// One of the simulation's math functions, by number (for comparing with another implementation).
#[no_mangle]
pub extern "C" fn math1(f: u32, x: f64) -> f64 {
    match f { 0 => jsm::sin(x), 1 => jsm::cos(x), 2 => jsm::tan(x), 3 => jsm::asin(x), 4 => jsm::acos(x), 5 => jsm::atan(x), 6 => jsm::exp(x), 7 => jsm::log(x), 8 => jsm::tanh(x), 9 => libm::sinh(x), 10 => libm::cosh(x), 11 => libm::cbrt(x), 12 => libm::log2(x), 13 => libm::log10(x), 14 => libm::log1p(x), 15 => libm::expm1(x), _ => f64::NAN }
}
#[no_mangle]
pub extern "C" fn math2(f: u32, x: f64, y: f64) -> f64 { match f { 0 => jsm::atan2(x, y), 1 => jsm::pow(x, y), _ => f64::NAN } }

/// Room for a text of `n` bytes.
#[no_mangle] pub extern "C" fn text_room(n: usize) -> *mut u8 { let mut v = Vec::<u8>::with_capacity(n); let p = v.as_mut_ptr(); std::mem::forget(v); p }
static mut ANSWER: Vec<u8> = Vec::new();
/// Call a function of the api: its name and arguments as one text (the room is given back). The answer's place; its length from `answer_length`,
/// negative for an error.
/// # Safety
/// The pointer comes from `text_room(n)`, filled with UTF-8.
#[no_mangle] #[allow(static_mut_refs)]
pub unsafe extern "C" fn call(p: *mut u8, name: usize, n: usize) -> *const u8 {
    let text = String::from_utf8_unchecked(Vec::from_raw_parts(p, n, n));
    let (a, ok) = match crate::api::call(&text[..name], &text[name..]) { Ok(a) => (a, true), Err(e) => (e, false) };
    ANSWER = a.into_bytes(); FAILED = !ok;
    ANSWER.as_ptr()
}
static mut FAILED: bool = false;
#[no_mangle] #[allow(static_mut_refs)] pub unsafe extern "C" fn answer_length() -> i32 { let n = ANSWER.len() as i32; if FAILED { -n - 1 } else { n } }
