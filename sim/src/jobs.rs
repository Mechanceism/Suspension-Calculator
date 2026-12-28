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
