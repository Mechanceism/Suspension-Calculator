//! Root finding and small linear systems.

/// The Illinois method (false position that can't stall). The root must be bracketed.
pub fn illinois(mut f: impl FnMut(f64) -> f64, mut a: f64, mut b: f64, mut fa: f64, mut fb: f64, tol: f64) -> f64 {
    if fa == 0.0 { return a; }
    if fb == 0.0 { return b; }
    let mut side = 0;
    for _ in 0..60 {
        let c = (a * fb - b * fa) / (fb - fa);
        let fc = f(c);
        if fc.abs() == 0.0 || (b - a).abs() < tol { return c; }
        if (fc < 0.0) == (fb < 0.0) { b = c; fb = fc; if side == -1 { fa /= 2.0; } side = -1; }
        else { a = c; fa = fc; if side == 1 { fb /= 2.0; } side = 1; }
        if (b - a).abs() < tol { return (a + b) / 2.0; }
    }
    (a * fb - b * fa) / (fb - fa)
}

/// Gauss elimination with row pivots; None when singular.
pub fn solve_linear(a: &[Vec<f64>], b: &[f64]) -> Option<Vec<f64>> {
    let n = b.len();
    let mut m: Vec<Vec<f64>> = a.iter().zip(b).map(|(r, &v)| { let mut r = r.clone(); r.push(v); r }).collect();
    for col in 0..n {
        let mut piv = col;
        for r in col + 1..n { if m[r][col].abs() > m[piv][col].abs() { piv = r; } }
        if m[piv][col].abs() < 1e-300 { return None; }
        m.swap(col, piv);
        let (top, rest) = m.split_at_mut(col + 1);
        let pr = &top[col];
        for row in rest.iter_mut() {
            let f = row[col] / pr[col];
            if f == 0.0 { continue; }
            for c in col..=n { row[c] -= f * pr[c]; }
        }
    }
    let mut x = vec![0.0; n];
    for r in (0..n).rev() {
        let mut s = m[r][n];
        for c in r + 1..n { s -= m[r][c] * x[c]; }
        x[r] = s / m[r][r];
    }
    Some(x)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn a_bracketed_root() {
        let f = |x: f64| x * x * x - 2.0;
        assert!((illinois(f, 0.0, 2.0, f(0.0), f(2.0), 1e-12) - 2f64.cbrt()).abs() < 1e-6);
    }
    #[test]
    fn a_small_linear_system() {
        let x = solve_linear(&[vec![2.0, 1.0], vec![1.0, 3.0]], &[3.0, 5.0]).unwrap();
        assert!((x[0] - 0.8).abs() < 1e-12 && (x[1] - 1.4).abs() < 1e-12);
        assert!(solve_linear(&[vec![1.0, 2.0], vec![2.0, 4.0]], &[1.0, 2.0]).is_none());
    }
}
