//! The rules a test is judged by.
use serde::{de, ser::SerializeMap, Deserialize, Deserializer, Serialize, Serializer};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum Severity { Pass, Warn, Fail }

macro_rules! checks { ($($v:ident $n:literal)*) => {
    #[derive(Clone, Copy, Debug, PartialEq, Eq, Hash, Serialize, Deserialize)]
    pub enum CheckId { $(#[serde(rename = $n)] $v),* }
    pub const CHECK_IDS: &[CheckId] = &[$(CheckId::$v),*];
    impl CheckId {
        pub fn name(self) -> &'static str { match self { $(CheckId::$v => $n),* } }
        pub fn from_name(s: &str) -> Option<CheckId> { match s { $($n => Some(CheckId::$v),)* _ => None } }
    }
} }
checks! { NearLimit "nearLimit" Understeer "understeer" Oversteer "oversteer" Wheelspin "wheelspin" AbsActive "absActive" Lockup "lockup" SpeedNotReached "speedNotReached" EndSpeed "endSpeed"
    BumpStop "bumpStop" Bottoming "bottoming" FrameGround "frameGround" WheelLift "wheelLift" Rollover "rollover" NoSolution "noSolution" BrakeLimit "brakeLimit" HitchLoad "hitchLoad"
    LightTongue "lightTongue" TrailerSway "trailerSway" LongPedal "longPedal" Kickback "kickback" Shimmy "shimmy" McStroke "mcStroke" BrakeFade "brakeFade" PathError "pathError" Spin "spin"
    SteerLimit "steerLimit" GripTarget "gripTarget" BeyondGrip "beyondGrip" Airborne "airborne" Blowout "blowout" Impact "impact" PartOverload "partOverload" PartMargin "partMargin"
    DriverInjury "driverInjury" FrameGive "frameGive" TireOverload "tireOverload" SteerHeavy "steerHeavy" OffCourse "offCourse" }
pub const N_CHECKS: usize = CHECK_IDS.len();

#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CheckSetting {
    pub severity: Severity,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub threshold: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub threshold2: Option<f64>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub ignore: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub no_break: Option<bool>,
    #[serde(default, skip_serializing_if = "Option::is_none")] pub slows: Option<bool>,
}
/// A setting a rule; one that a saved project doesn't have yet is `None`.
#[derive(Clone, Debug, PartialEq)]
pub struct CheckProfile(pub [Option<CheckSetting>; N_CHECKS]);
impl CheckProfile {
    #[inline] pub fn get(&self, id: CheckId) -> Option<&CheckSetting> { self.0[id as usize].as_ref() }
    pub fn threshold(&self, id: CheckId) -> Option<f64> { self.get(id).and_then(|c| c.threshold) }
    pub fn threshold2(&self, id: CheckId) -> Option<f64> { self.get(id).and_then(|c| c.threshold2) }
}
impl Serialize for CheckProfile {
    fn serialize<S: Serializer>(&self, s: S) -> Result<S::Ok, S::Error> {
        let mut m = s.serialize_map(None)?;
        for &id in CHECK_IDS { if let Some(c) = self.get(id) { m.serialize_entry(id.name(), c)?; } }
        m.end()
    }
}
impl<'de> Deserialize<'de> for CheckProfile {
    fn deserialize<D: Deserializer<'de>>(d: D) -> Result<Self, D::Error> {
        struct V;
        impl<'de> de::Visitor<'de> for V {
            type Value = CheckProfile;
            fn expecting(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result { f.write_str("the rules' settings") }
            fn visit_map<A: de::MapAccess<'de>>(self, mut m: A) -> Result<CheckProfile, A::Error> {
                let mut p = CheckProfile([None; N_CHECKS]);
                while let Some(k) = m.next_key::<String>()? {
                    match CheckId::from_name(&k) { Some(id) => p.0[id as usize] = m.next_value()?, None => { m.next_value::<de::IgnoredAny>()?; } }
                }
                Ok(p)
            }
        }
        d.deserialize_map(V)
    }
}
/// The lane's width as a share of the car's.
pub fn lane_share(threshold: Option<f64>) -> f64 { let t = threshold.unwrap_or(200.0); (if t < 30.0 { 100.0 + 100.0 * t } else { t }) / 100.0 }
pub fn track_of(track_width: Option<f64>, lane: f64, car_width: f64, lane_car: Option<f64>) -> f64 {
    match track_width { Some(w) if w > 0.0 => w, _ => lane * match lane_car { Some(c) if c > 0.0 => c, _ => car_width } }
}
