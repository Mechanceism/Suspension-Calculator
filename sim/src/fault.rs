//! Geometry that can't be worked out (two points on top of each other): noted here where it happens and
//! picked up by whoever can do something about it. Until then the numbers are NaN.
use std::cell::Cell;
thread_local! { static FAULT: Cell<Option<&'static str>> = const { Cell::new(None) }; }
#[cold] pub fn raise(msg: &'static str) { FAULT.with(|f| if f.get().is_none() { f.set(Some(msg)) }) }
pub fn seen() -> bool { FAULT.with(|f| f.get().is_some()) }
/// Run something that may fail; its faults stay its own.
pub fn attempt<T>(f: impl FnOnce() -> T) -> Result<T, String> {
    let before = FAULT.with(|c| c.take());
    let v = f();
    match FAULT.with(|c| c.replace(before)) { Some(m) => Err(m.into()), None => Ok(v) }
}
