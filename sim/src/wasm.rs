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
static mut FAILED: bool = false;
/// What the page gives: a place for news of long work, a clock (ms), and where a crash's message goes.
#[link(wasm_import_module = "page")]
extern "C" { fn tell(p: *const u8, n: usize); fn now() -> f64; fn crashed(p: *const u8, n: usize); }
unsafe fn text(p: *mut u8, n: usize) -> String { String::from_utf8_unchecked(Vec::from_raw_parts(p, n, n)) }
#[allow(static_mut_refs)]
unsafe fn answer(r: Result<String, String>) -> *const u8 {
    FAILED = r.is_err();
    ANSWER = r.unwrap_or_else(|e| e).into_bytes();
    ANSWER.as_ptr()
}
/// Once, before anything else.
#[no_mangle] pub extern "C" fn start() { std::panic::set_hook(Box::new(|i| { let m = i.to_string(); unsafe { crashed(m.as_ptr(), m.len()) } })); }
/// Call a function of the api: its name and arguments as one text (the room is given back). The answer's place; its length from
/// `answer_length`, negative for an error.
/// # Safety
/// The pointer comes from `text_room(n)`, filled with UTF-8.
#[no_mangle] pub unsafe extern "C" fn call(p: *mut u8, name: usize, n: usize) -> *const u8 { let t = text(p, n); answer(crate::api::call(&t[..name], &t[name..])) }
/// Do a piece of long work (live.rs), like `call`.
/// # Safety
/// As `call`.
#[no_mangle] pub unsafe extern "C" fn work(p: *mut u8, name: usize, n: usize) -> *const u8 {
    let t = text(p, n);
    let w = crate::live::Watcher { tell: &|m: String| unsafe { tell(m.as_ptr(), m.len()) }, now: &|| unsafe { now() }, workers: crate::jobs::Workers(1) };
    answer(crate::live::run(&t[..name], &t[name..], Default::default(), &w).unwrap_or_else(|| Err("stopped".into())))
}
#[no_mangle] #[allow(static_mut_refs)] pub unsafe extern "C" fn answer_length() -> i32 { let n = ANSWER.len() as i32; if FAILED { -n - 1 } else { n } }
