//! What the page's calls pass besides plain JSON: things kept here between calls (a built car, a corner's solver, a
//! table), sent as their number, and the page's own functions.
use serde::{Deserialize, Deserializer, Serialize, Serializer};
use std::any::Any;
use std::cell::{Cell, RefCell};
use std::collections::HashMap;
use std::rc::Rc;

thread_local! { static KEPT: RefCell<HashMap<u32, Rc<dyn Any>>> = RefCell::new(HashMap::new()); static NEXT: Cell<u32> = const { Cell::new(1) }; }
/// Keep something for later calls; its number.
pub fn keep<T: 'static>(v: T) -> u32 { let id = NEXT.with(|n| n.replace(n.get() + 1)); KEPT.with(|k| k.borrow_mut().insert(id, Rc::new(v))); id }
/// The page doesn't need it any more.
pub fn forget(id: u32) { let gone = KEPT.with(|k| k.borrow_mut().remove(&id)); drop(gone); }
#[derive(Deserialize)] struct Num { #[serde(rename = "$")] id: u32 }
/// Something kept, as an argument.
pub struct K<T>(pub Rc<T>);
impl<T> std::ops::Deref for K<T> { type Target = T; fn deref(&self) -> &T { &self.0 } }
impl<'de, T: 'static> Deserialize<'de> for K<T> {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        let n = Num::deserialize(d)?;
        KEPT.with(|k| k.borrow().get(&n.id).cloned()).and_then(|r| r.downcast::<T>().ok()).map(K).ok_or_else(|| serde::de::Error::custom(format!("nothing of this kind is kept as {}", n.id)))
    }
}

#[cfg(target_arch = "wasm32")]
#[link(wasm_import_module = "page")]
extern "C" { fn ask(f: u32, a: f64, b: f64, c: f64) -> f64; fn more(i: u32) -> f64; fn ask_with(f: u32, p: *const u8, n: usize) -> f64; }
#[cfg(not(target_arch = "wasm32"))] unsafe fn ask(_: u32, _: f64, _: f64, _: f64) -> f64 { f64::NAN }
#[cfg(not(target_arch = "wasm32"))] unsafe fn ask_with(_: u32, _: *const u8, _: usize) -> f64 { f64::NAN }
#[cfg(not(target_arch = "wasm32"))] unsafe fn more(_: u32) -> f64 { f64::NAN }
/// One of the page's functions of numbers, as an argument: it gives a number, or several (`more`).
#[derive(Clone, Copy, Deserialize)]
pub struct Fun { #[serde(rename = "$fn")] id: u32 }
impl Fun {
    pub fn at(self, a: f64) -> f64 { self.at3(a, 0.0, 0.0) }
    pub fn at3(self, a: f64, b: f64, c: f64) -> f64 { unsafe { ask(self.id, a, b, c) } }
    /// Asked with JSON (a list of its arguments); whether it says yes.
    pub fn with(self, args: &str) -> bool { let r = unsafe { ask_with(self.id, args.as_ptr(), args.len()) }; r != 0.0 && !r.is_nan() }
    /// Asked with a list of numbers for a list of them; none when it has no answer.
    pub fn list(self, x: &[f64]) -> Option<Vec<f64>> { let t = format!("[{}]", crate::json::to_js(x)); unsafe { ask_with(self.id, t.as_ptr(), t.len()) }; let n = unsafe { more(0) }; if n < 0.0 { return None; } Some((1..=n as u32).map(|i| unsafe { more(i) }).collect()) }
    pub fn two(self, a: f64, b: f64) -> (f64, f64) { let x = self.at3(a, b, 0.0); (x, unsafe { more(1) }) }
}

/// JSON already written.
pub struct Raw(pub String);
impl Raw { /** The fields of both objects. */ pub fn and(self, o: Raw) -> Raw { Raw(format!("{},{}", &self.0[..self.0.len() - 1], &o.0[1..])) } }
impl Serialize for Raw { fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> { s.serialize_newtype_struct(RAW, &self.0) } }
pub const RAW: &str = "$raw";
/// An object as the page expects it: `obj!{ fy: a, u: b }`.
#[macro_export]
macro_rules! obj { ($($k:tt : $v:expr),* $(,)?) => {{ let mut s = String::from("{"); $( if s.len() > 1 { s.push(','); } s.push_str(concat!("\"", stringify!($k), "\":")); s.push_str(&$crate::json::to_js(&$v)); )* s.push('}'); $crate::keep::Raw(s) }} }
