//! Numbers as the first (TypeScript) version of the simulation used them, so the two can be compared to the last bit:
//! the same rounding, the same NaN rules, the same order of operations. The functions come from the `libm` crate, not
//! from the operating system, so a run gives the same time on every computer (and in the WebAssembly build).

pub const PI: f64 = std::f64::consts::PI;
pub const INF: f64 = f64::INFINITY;

#[inline(always)] pub fn sin(x: f64) -> f64 { libm::sin(x) }
#[inline(always)] pub fn cos(x: f64) -> f64 { libm::cos(x) }
#[inline(always)] pub fn tan(x: f64) -> f64 { libm::tan(x) }
#[inline(always)] pub fn asin(x: f64) -> f64 { libm::asin(x) }
#[inline(always)] pub fn acos(x: f64) -> f64 { libm::acos(x) }
#[inline(always)] pub fn atan(x: f64) -> f64 { libm::atan(x) }
#[inline(always)] pub fn atan2(y: f64, x: f64) -> f64 { libm::atan2(y, x) }
#[inline(always)] pub fn exp(x: f64) -> f64 { libm::exp(x) }
#[inline(always)] pub fn log(x: f64) -> f64 { libm::log(x) }
#[inline(always)] pub fn tanh(x: f64) -> f64 { libm::tanh(x) }
#[inline(always)] pub fn sqrt(x: f64) -> f64 { x.sqrt() }

/// Whole powers of 2 and 3 as products, the rest from the library.
pub fn pow(x: f64, y: f64) -> f64 {
    if y == 2.0 { x * x } else if y == 3.0 { x * x * x } else { libm::pow(x, y) }
}
#[inline(always)] pub fn sq(x: f64) -> f64 { x * x }

/// `Math.max`: NaN wins.
#[inline(always)] pub fn max(a: f64, b: f64) -> f64 { if b > a || b != b { b } else { a } }
/// `Math.min`: NaN wins.
#[inline(always)] pub fn min(a: f64, b: f64) -> f64 { if b < a || b != b { b } else { a } }
#[inline(always)] pub fn clamp(x: f64, lo: f64, hi: f64) -> f64 { max(lo, min(hi, x)) }
#[inline(always)] pub fn max3(a: f64, b: f64, c: f64) -> f64 { max(max(a, b), c) }
#[inline(always)] pub fn min3(a: f64, b: f64, c: f64) -> f64 { min(min(a, b), c) }

/// `Math.sign`: 0 for 0.
#[inline(always)] pub fn sign(x: f64) -> f64 { if x > 0.0 { 1.0 } else if x < 0.0 { -1.0 } else { x } }
/// `Math.round`: halves go up.
#[inline(always)] pub fn round(x: f64) -> f64 { let f = x.floor(); if x - f >= 0.5 { f + 1.0 } else { f } }
/// `x || other`
#[inline(always)] pub fn or(x: f64, other: f64) -> f64 { if x == 0.0 || x != x { other } else { x } }

/// `Math.hypot`: scaled by the largest, the squares summed with Kahan's compensation.
pub fn hypot(v: &[f64]) -> f64 {
    let mut m = 0.0;
    for &x in v { let a = x.abs(); if a != a { return f64::NAN; } if a > m { m = a; } }
    if m == 0.0 { return 0.0; }
    if m == INF { return INF; }
    let (mut sum, mut comp) = (0.0, 0.0);
    for &x in v {
        let n = x.abs() / m;
        let s = n * n - comp;
        let p = sum + s;
        comp = (p - sum) - s;
        sum = p;
    }
    sum.sqrt() * m
}
#[inline] pub fn hypot2(a: f64, b: f64) -> f64 { hypot(&[a, b]) }
/// Three numbers, without the loop (the same steps).
#[inline(always)]
pub fn hypot3(a: f64, b: f64, c: f64) -> f64 {
    let (x, y, z) = (a.abs(), b.abs(), c.abs());
    let xy = if x > y { x } else { y };
    let m = if z > xy { z } else { xy };
    if m == 0.0 { return 0.0; }
    let u = x / m; let s1 = u * u; let v = y / m; let t2 = v * v; let s2 = s1 + t2; let e2 = (s2 - s1) - t2; let w = z / m;
    (s2 + (w * w - e2)).sqrt() * m
}

/// `Number.prototype.toFixed`: the nearest decimal, halves away from zero (on the number's exact value).
pub fn fixed(x: f64, d: usize) -> String {
    if x.is_nan() { return "NaN".into(); }
    if x.is_infinite() { return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() }; }
    if x == 0.0 { return format!("{:.*}", d, 0.0); }
    // Rust rounds exact halves to even, JavaScript away from zero: an exact half shows with more digits.
    let s = format!("{:.*}", d, x);
    let long = format!("{:.*}", d + 60, x.abs());
    let cut = long.len() - 60;
    let half = long.as_bytes()[cut] == b'5' && long.as_bytes()[cut + 1..].iter().all(|&c| c == b'0');
    if !half { return s; }
    let mut dig: Vec<u8> = long.as_bytes()[..cut].to_vec();
    if dig.last() == Some(&b'.') { dig.pop(); }
    let mut i = dig.len();
    loop {
        if i == 0 { dig.insert(0, b'1'); break; }
        i -= 1;
        if dig[i] == b'.' { continue; }
        if dig[i] == b'9' { dig[i] = b'0'; } else { dig[i] += 1; break; }
    }
    let t = String::from_utf8(dig).unwrap();
    if x < 0.0 { format!("-{t}") } else { t }
}

/// `String(number)`: the shortest digits that read back the same.
pub fn num(x: f64) -> String {
    if x.is_nan() { return "NaN".into(); }
    if x.is_infinite() { return if x > 0.0 { "Infinity".into() } else { "-Infinity".into() }; }
    if x == 0.0 { return "0".into(); }
    let a = x.abs();
    if (1e-6..1e21).contains(&a) { return format!("{x}"); }
    let s = format!("{x:e}");
    if s.contains("e-") { s } else { s.replace('e', "e+") }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn like_javascript() {
        assert_eq!(fixed(2.5, 0), "3"); assert_eq!(fixed(1.005, 2), "1.00"); assert_eq!(fixed(-2.5, 0), "-3"); assert_eq!(fixed(9.5, 0), "10"); assert_eq!(fixed(0.25, 1), "0.3"); assert_eq!(fixed(99.95, 1), "100.0");
        assert_eq!(num(1e21), "1e+21"); assert_eq!(num(1.5e-7), "1.5e-7"); assert_eq!(num(0.1), "0.1");
        assert_eq!(round(-2.5), -2.0); assert_eq!(round(2.5), 3.0); assert_eq!(round(0.49999999999999994), 0.0);
        assert!(max(f64::NAN, 1.0).is_nan() && max(1.0, f64::NAN).is_nan() && min(1.0, f64::NAN).is_nan());
    }
}
