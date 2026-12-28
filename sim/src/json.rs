//! JSON has no NaN or infinity: they travel as null and come back as what the field means by it.
macro_rules! null_as { ($m:ident, $v:expr) => {
    pub mod $m {
        use serde::{Deserialize, Deserializer, Serializer};
        pub fn serialize<S: Serializer>(x: &f64, s: S) -> Result<S::Ok, S::Error> { if x.is_finite() { s.serialize_f64(*x) } else { s.serialize_none() } }
        pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<f64, D::Error> { Ok(Option::<f64>::deserialize(d)?.unwrap_or($v)) }
    }
} }
null_as!(nan, f64::NAN);
null_as!(inf, f64::INFINITY);
/// A number that may be left out: null is infinity, nothing is none.
pub mod opt_inf {
    use serde::{Deserialize, Deserializer};
    pub fn deserialize<'de, D: Deserializer<'de>>(d: D) -> Result<Option<f64>, D::Error> { Ok(Some(Option::<f64>::deserialize(d)?.unwrap_or(f64::INFINITY))) }
}

/// JSON for JavaScript: like serde_json, but infinity stays (1e999 reads as Infinity) and NaN is the string "NaN",
/// which the page turns back.
pub fn to_js<T: serde::Serialize + ?Sized>(v: &T) -> String { let mut w = Js { out: String::with_capacity(256) }; v.serialize(&mut w).expect("this can be written as JSON"); w.out }
pub struct Js { out: String }
pub struct Seq<'a> { w: &'a mut Js, first: bool, end: &'static str }
#[derive(Debug)] pub struct NoJson(String);
impl std::fmt::Display for NoJson { fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str(&self.0) } }
impl std::error::Error for NoJson {}
impl serde::ser::Error for NoJson { fn custom<T: std::fmt::Display>(m: T) -> Self { NoJson(m.to_string()) } }
type R = Result<(), NoJson>;
use serde::ser::{self, Serialize};
use std::fmt::Write;
impl Js {
    fn text(&mut self, s: &str) { self.out.push_str(&serde_json::to_string(s).unwrap()); }
    fn open(&mut self, a: &str, end: &'static str) -> Result<Seq<'_>, NoJson> { self.out.push_str(a); Ok(Seq { w: self, first: true, end }) }
}
macro_rules! whole { ($($f:ident $t:ty),*) => { $(fn $f(self, v: $t) -> R { let _ = write!(self.out, "{v}"); Ok(()) })* } }
impl<'a> ser::Serializer for &'a mut Js {
    type Ok = (); type Error = NoJson;
    type SerializeSeq = Seq<'a>; type SerializeTuple = Seq<'a>; type SerializeTupleStruct = Seq<'a>; type SerializeTupleVariant = Seq<'a>; type SerializeMap = Seq<'a>; type SerializeStruct = Seq<'a>; type SerializeStructVariant = Seq<'a>;
    whole!(serialize_bool bool, serialize_i8 i8, serialize_i16 i16, serialize_i32 i32, serialize_i64 i64, serialize_u8 u8, serialize_u16 u16, serialize_u32 u32, serialize_u64 u64);
    fn serialize_f32(self, v: f32) -> R { self.serialize_f64(v as f64) }
    fn serialize_f64(self, v: f64) -> R {
        if v.is_nan() { self.out.push_str("\"NaN\""); } else if v.is_infinite() { self.out.push_str(if v > 0.0 { "1e999" } else { "-1e999" }); }
        else if v == 0.0 && v.is_sign_negative() { self.out.push_str("-0"); } else { self.out.push_str(&crate::jsm::num(v)); }
        Ok(())
    }
    fn serialize_char(self, v: char) -> R { self.text(&v.to_string()); Ok(()) }
    fn serialize_str(self, v: &str) -> R { self.text(v); Ok(()) }
    fn serialize_bytes(self, v: &[u8]) -> R { v.serialize(self) }
    fn serialize_none(self) -> R { self.serialize_unit() }
    fn serialize_some<T: Serialize + ?Sized>(self, v: &T) -> R { v.serialize(self) }
    fn serialize_unit(self) -> R { self.out.push_str("null"); Ok(()) }
    fn serialize_unit_struct(self, _: &'static str) -> R { self.serialize_unit() }
    fn serialize_unit_variant(self, _: &'static str, _: u32, v: &'static str) -> R { self.serialize_str(v) }
    fn serialize_newtype_struct<T: Serialize + ?Sized>(self, name: &'static str, v: &T) -> R {
        if name == crate::keep::RAW { if let Ok(serde_json::Value::String(t)) = serde_json::to_value(v) { self.out.push_str(&t); return Ok(()); } }
        v.serialize(self)
    }
    fn serialize_newtype_variant<T: Serialize + ?Sized>(self, _: &'static str, _: u32, name: &'static str, v: &T) -> R { self.out.push('{'); self.text(name); self.out.push(':'); v.serialize(&mut *self)?; self.out.push('}'); Ok(()) }
    fn serialize_seq(self, _: Option<usize>) -> Result<Seq<'a>, NoJson> { self.open("[", "]") }
    fn serialize_tuple(self, _: usize) -> Result<Seq<'a>, NoJson> { self.open("[", "]") }
    fn serialize_tuple_struct(self, _: &'static str, _: usize) -> Result<Seq<'a>, NoJson> { self.open("[", "]") }
    fn serialize_tuple_variant(self, _: &'static str, _: u32, v: &'static str, _: usize) -> Result<Seq<'a>, NoJson> { self.out.push('{'); self.text(v); self.open(":[", "]}") }
    fn serialize_map(self, _: Option<usize>) -> Result<Seq<'a>, NoJson> { self.open("{", "}") }
    fn serialize_struct(self, _: &'static str, _: usize) -> Result<Seq<'a>, NoJson> { self.open("{", "}") }
    fn serialize_struct_variant(self, _: &'static str, _: u32, v: &'static str, _: usize) -> Result<Seq<'a>, NoJson> { self.out.push('{'); self.text(v); self.open(":{", "}}") }
}
impl Seq<'_> {
    fn item<T: Serialize + ?Sized>(&mut self, v: &T) -> R { if !self.first { self.w.out.push(','); } self.first = false; v.serialize(&mut *self.w) }
    fn field<T: Serialize + ?Sized>(&mut self, k: &str, v: &T) -> R { if !self.first { self.w.out.push(','); } self.first = false; self.w.text(k); self.w.out.push(':'); v.serialize(&mut *self.w) }
    fn done(self) -> R { self.w.out.push_str(self.end); Ok(()) }
}
impl ser::SerializeSeq for Seq<'_> { type Ok = (); type Error = NoJson; fn serialize_element<T: Serialize + ?Sized>(&mut self, v: &T) -> R { self.item(v) } fn end(self) -> R { self.done() } }
impl ser::SerializeTuple for Seq<'_> { type Ok = (); type Error = NoJson; fn serialize_element<T: Serialize + ?Sized>(&mut self, v: &T) -> R { self.item(v) } fn end(self) -> R { self.done() } }
impl ser::SerializeTupleStruct for Seq<'_> { type Ok = (); type Error = NoJson; fn serialize_field<T: Serialize + ?Sized>(&mut self, v: &T) -> R { self.item(v) } fn end(self) -> R { self.done() } }
impl ser::SerializeTupleVariant for Seq<'_> { type Ok = (); type Error = NoJson; fn serialize_field<T: Serialize + ?Sized>(&mut self, v: &T) -> R { self.item(v) } fn end(self) -> R { self.done() } }
impl ser::SerializeStruct for Seq<'_> { type Ok = (); type Error = NoJson; fn serialize_field<T: Serialize + ?Sized>(&mut self, k: &'static str, v: &T) -> R { self.field(k, v) } fn end(self) -> R { self.done() } }
impl ser::SerializeStructVariant for Seq<'_> { type Ok = (); type Error = NoJson; fn serialize_field<T: Serialize + ?Sized>(&mut self, k: &'static str, v: &T) -> R { self.field(k, v) } fn end(self) -> R { self.done() } }
impl ser::SerializeMap for Seq<'_> {
    type Ok = (); type Error = NoJson;
    fn serialize_key<T: Serialize + ?Sized>(&mut self, k: &T) -> R { if !self.first { self.w.out.push(','); } self.first = false; let s = serde_json::to_value(k).map_err(|e| NoJson(e.to_string()))?; let s = match s { serde_json::Value::String(s) => s, v => v.to_string() }; self.w.text(&s); Ok(()) }
    fn serialize_value<T: Serialize + ?Sized>(&mut self, v: &T) -> R { self.w.out.push(':'); v.serialize(&mut *self.w) }
    fn end(self) -> R { self.done() }
}
