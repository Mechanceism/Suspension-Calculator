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
