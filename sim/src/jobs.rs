//! Work shared over the processor's cores (one after another in the WebAssembly build).
/// How many at a time.
#[derive(Clone, Copy, Debug)]
pub struct Workers(pub usize);
impl Workers {
    pub fn all() -> Workers { Workers(if cfg!(target_arch = "wasm32") { 1 } else { std::thread::available_parallelism().map_or(1, |n| n.get()) }) }
    /// `f` of every item, in their order whatever finishes first.
    pub fn map<T: Sync, R: Send>(self, items: &[T], f: impl Fn(&T) -> R + Sync) -> Vec<R> {
        let n = self.0.min(items.len());
        if n <= 1 { return items.iter().map(f).collect(); }
        let flags = crate::live::flags();
        let next = std::sync::atomic::AtomicUsize::new(0);
        let mut done: Vec<(usize, R)> = std::thread::scope(|s| {
            let hands: Vec<_> = (0..n).map(|_| s.spawn(|| crate::live::watching(flags.clone(), || {
                let mut out = vec![];
                loop { let i = next.fetch_add(1, std::sync::atomic::Ordering::Relaxed); if i >= items.len() { return out; } out.push((i, f(&items[i]))); }
            }))).collect();
            hands.into_iter().flat_map(|h| match h.join() { Ok(v) => v.unwrap_or_default(), Err(e) => std::panic::resume_unwind(e) }).collect()
        });
        crate::live::check();
        done.sort_by_key(|d| d.0);
        done.into_iter().map(|d| d.1).collect()
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    /// The answers come in the items' order whatever finishes first, never more at once than asked: a search is the same on any computer.
    #[test]
    fn in_order_and_never_more_than_asked() {
        let (now, most) = (std::sync::atomic::AtomicUsize::new(0), std::sync::atomic::AtomicUsize::new(0));
        let one = |ms: &u64| {
            use std::sync::atomic::Ordering::SeqCst;
            most.fetch_max(now.fetch_add(1, SeqCst) + 1, SeqCst);
            std::thread::sleep(std::time::Duration::from_millis(*ms));
            now.fetch_sub(1, SeqCst);
            ms * 10
        };
        let items = [25u64, 5, 20, 10, 15, 30];
        assert_eq!(Workers(3).map(&items, one), Workers(1).map(&items, |ms| ms * 10));
        assert!(most.load(std::sync::atomic::Ordering::SeqCst) <= 3);
    }
}
