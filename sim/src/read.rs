//! Reading what the page sends. JSON has no NaN or infinity: JavaScript writes both as null, so a number that must be
//! there reads null as NaN (as JavaScript's own functions would have gone on with it), and a yes/no reads it as no.
//! Fields that mean infinity by it say so themselves (json::inf), and optional ones stay none.
use serde::de::{DeserializeSeed, Deserialize, Deserializer, EnumAccess, Error, MapAccess, SeqAccess, VariantAccess, Visitor};

pub fn read<'a, T: Deserialize<'a>>(text: &'a str) -> Result<T, serde_json::Error> {
    let mut d = serde_json::Deserializer::from_str(text);
    let v = T::deserialize(Js(&mut d))?;
    d.end()?;
    Ok(v)
}

/// Everything goes through to serde_json; only what's inside is wrapped too.
struct Js<T>(T);
macro_rules! through { ($($f:ident)*) => { $(fn $f<V: Visitor<'de>>(self, v: V) -> Result<V::Value, D::Error> { self.0.$f(Js(v)) })* } }
impl<'de, D: Deserializer<'de>> Deserializer<'de> for Js<D> {
    type Error = D::Error;
    through!(deserialize_any deserialize_i8 deserialize_i16 deserialize_i32 deserialize_i64 deserialize_u8 deserialize_u16 deserialize_u32 deserialize_u64
        deserialize_char deserialize_str deserialize_string deserialize_bytes deserialize_byte_buf deserialize_option deserialize_unit deserialize_seq deserialize_map deserialize_identifier deserialize_ignored_any);
    fn deserialize_bool<V: Visitor<'de>>(self, v: V) -> Result<V::Value, D::Error> { self.0.deserialize_option(OrNull { v, yes_no: true }) }
    fn deserialize_f32<V: Visitor<'de>>(self, v: V) -> Result<V::Value, D::Error> { self.0.deserialize_option(OrNull { v, yes_no: false }) }
    fn deserialize_f64<V: Visitor<'de>>(self, v: V) -> Result<V::Value, D::Error> { self.0.deserialize_option(OrNull { v, yes_no: false }) }
    fn deserialize_unit_struct<V: Visitor<'de>>(self, n: &'static str, v: V) -> Result<V::Value, D::Error> { self.0.deserialize_unit_struct(n, Js(v)) }
    fn deserialize_newtype_struct<V: Visitor<'de>>(self, n: &'static str, v: V) -> Result<V::Value, D::Error> { self.0.deserialize_newtype_struct(n, Js(v)) }
    fn deserialize_tuple<V: Visitor<'de>>(self, n: usize, v: V) -> Result<V::Value, D::Error> { self.0.deserialize_tuple(n, Js(v)) }
    fn deserialize_tuple_struct<V: Visitor<'de>>(self, n: &'static str, k: usize, v: V) -> Result<V::Value, D::Error> { self.0.deserialize_tuple_struct(n, k, Js(v)) }
    fn deserialize_struct<V: Visitor<'de>>(self, n: &'static str, f: &'static [&'static str], v: V) -> Result<V::Value, D::Error> { self.0.deserialize_struct(n, f, Js(v)) }
    fn deserialize_enum<V: Visitor<'de>>(self, n: &'static str, f: &'static [&'static str], v: V) -> Result<V::Value, D::Error> { self.0.deserialize_enum(n, f, Js(v)) }
}
macro_rules! plain { ($($f:ident $t:ty),*) => { $(fn $f<E: Error>(self, x: $t) -> Result<V::Value, E> { self.0.$f(x) })* } }
impl<'de, V: Visitor<'de>> Visitor<'de> for Js<V> {
    type Value = V::Value;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { self.0.expecting(f) }
    plain!(visit_bool bool, visit_i64 i64, visit_u64 u64, visit_f64 f64, visit_str &str, visit_borrowed_str &'de str, visit_string String, visit_bytes &[u8], visit_borrowed_bytes &'de [u8]);
    fn visit_none<E: Error>(self) -> Result<V::Value, E> { self.0.visit_none() }
    fn visit_unit<E: Error>(self) -> Result<V::Value, E> { self.0.visit_unit() }
    fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<V::Value, D::Error> { self.0.visit_some(Js(d)) }
    fn visit_newtype_struct<D: Deserializer<'de>>(self, d: D) -> Result<V::Value, D::Error> { self.0.visit_newtype_struct(Js(d)) }
    fn visit_seq<A: SeqAccess<'de>>(self, a: A) -> Result<V::Value, A::Error> { self.0.visit_seq(Js(a)) }
    fn visit_map<A: MapAccess<'de>>(self, a: A) -> Result<V::Value, A::Error> { self.0.visit_map(Js(a)) }
    fn visit_enum<A: EnumAccess<'de>>(self, a: A) -> Result<V::Value, A::Error> { self.0.visit_enum(Js(a)) }
}
impl<'de, S: DeserializeSeed<'de>> DeserializeSeed<'de> for Js<S> { type Value = S::Value; fn deserialize<D: Deserializer<'de>>(self, d: D) -> Result<S::Value, D::Error> { self.0.deserialize(Js(d)) } }
impl<'de, A: SeqAccess<'de>> SeqAccess<'de> for Js<A> {
    type Error = A::Error;
    fn next_element_seed<S: DeserializeSeed<'de>>(&mut self, s: S) -> Result<Option<S::Value>, A::Error> { self.0.next_element_seed(Js(s)) }
    fn size_hint(&self) -> Option<usize> { self.0.size_hint() }
}
impl<'de, A: MapAccess<'de>> MapAccess<'de> for Js<A> {
    type Error = A::Error;
    fn next_key_seed<S: DeserializeSeed<'de>>(&mut self, s: S) -> Result<Option<S::Value>, A::Error> { self.0.next_key_seed(s) }
    fn next_value_seed<S: DeserializeSeed<'de>>(&mut self, s: S) -> Result<S::Value, A::Error> { self.0.next_value_seed(Js(s)) }
    fn size_hint(&self) -> Option<usize> { self.0.size_hint() }
}
impl<'de, A: EnumAccess<'de>> EnumAccess<'de> for Js<A> {
    type Error = A::Error; type Variant = Js<A::Variant>;
    fn variant_seed<S: DeserializeSeed<'de>>(self, s: S) -> Result<(S::Value, Self::Variant), A::Error> { let (v, a) = self.0.variant_seed(s)?; Ok((v, Js(a))) }
}
impl<'de, A: VariantAccess<'de>> VariantAccess<'de> for Js<A> {
    type Error = A::Error;
    fn unit_variant(self) -> Result<(), A::Error> { self.0.unit_variant() }
    fn newtype_variant_seed<S: DeserializeSeed<'de>>(self, s: S) -> Result<S::Value, A::Error> { self.0.newtype_variant_seed(Js(s)) }
    fn tuple_variant<V: Visitor<'de>>(self, n: usize, v: V) -> Result<V::Value, A::Error> { self.0.tuple_variant(n, Js(v)) }
    fn struct_variant<V: Visitor<'de>>(self, f: &'static [&'static str], v: V) -> Result<V::Value, A::Error> { self.0.struct_variant(f, Js(v)) }
}

/// A number or a yes/no that may be null.
struct OrNull<V> { v: V, yes_no: bool }
impl<'de, V: Visitor<'de>> OrNull<V> { fn null<E: Error>(self) -> Result<V::Value, E> { if self.yes_no { self.v.visit_bool(false) } else { self.v.visit_f64(f64::NAN) } } }
macro_rules! given { ($($f:ident $t:ty),*) => { $(fn $f<E: Error>(self, x: $t) -> Result<V::Value, E> { self.v.$f(x) })* } }
impl<'de, V: Visitor<'de>> Visitor<'de> for OrNull<V> {
    type Value = V::Value;
    fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { self.v.expecting(f) }
    given!(visit_bool bool, visit_i64 i64, visit_u64 u64, visit_f64 f64, visit_str &str);
    fn visit_none<E: Error>(self) -> Result<V::Value, E> { self.null() }
    fn visit_unit<E: Error>(self) -> Result<V::Value, E> { self.null() }
    fn visit_some<D: Deserializer<'de>>(self, d: D) -> Result<V::Value, D::Error> { if self.yes_no { d.deserialize_bool(self.v) } else { d.deserialize_f64(self.v) } }
}

#[cfg(test)]
mod tests {
    use super::read;
    #[derive(serde::Deserialize)] struct A { x: f64, y: Option<f64>, on: bool, #[serde(with = "crate::json::inf")] far: f64, list: Vec<(f64, f64)> }
    #[test]
    fn null_is_nan_only_where_a_number_must_be() {
        let a: A = read(r#"{"x":null,"y":null,"on":null,"far":null,"list":[[1,null],[2.5,3]]}"#).unwrap();
        assert!(a.x.is_nan() && a.y.is_none() && !a.on && a.far == f64::INFINITY);
        assert!(a.list[0].0 == 1.0 && a.list[0].1.is_nan() && a.list[1] == (2.5, 3.0));
        assert!(read::<f64>("\"a\"").is_err() && read::<f64>("1 2").is_err());
        assert_eq!(read::<f64>("0.1").unwrap().to_bits(), 0.1f64.to_bits());
    }
}
