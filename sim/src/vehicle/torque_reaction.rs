//! The driveshaft's twist on the axle or the frame.
use crate::jsm::*;
use serde::{Deserialize, Serialize};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShaftSpin { Cw, Ccw }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShaftFrom { Front, Rear }
#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum ShaftOn { Axle, Frame }
#[derive(Clone, Copy, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct AxleShaft { pub final_drive: f64, pub spin: ShaftSpin, pub from: ShaftFrom, pub on: ShaftOn }
pub type TorqueReaction = crate::v3::EndsOpt<AxleShaft>;
pub fn spin_sign(s: ShaftSpin) -> f64 { if s == ShaftSpin::Ccw { 1.0 } else { -1.0 } }
pub fn shaft_torque(shaft: &AxleShaft, wheel_torque: f64) -> f64 { wheel_torque / max(shaft.final_drive, 1e-3) }
pub fn shaft_moment(shaft: &AxleShaft, wheel_torque: f64) -> f64 { spin_sign(shaft.spin) * shaft_torque(shaft, wheel_torque) }
pub fn couple_force(moment: f64, track: f64) -> f64 { if track > 1e-6 { moment / track } else { 0.0 } }
