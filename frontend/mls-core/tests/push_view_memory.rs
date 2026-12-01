//! THE PUSH LOAD'S HEAP PEAK, MEASURED - the gate the iOS notification extension's 65 MB jetsam limit
//! needs, since nothing else in CI runs that process.
//!
//! On 2026-12-01 the bench iPhone 12's extension was killed in the `decrypt` stage of every push:
//! `[NSE_OUTCOME] {"outcome":"killed","stage":"decrypt","stateKB":31593,"peakMB":33}` - the Swift
//! read alone had put 33 MB in the footprint, and the Rust load then copied the 31 MB blob, decrypted
//! it and built the keystore from it. `MlsManager::load_for_push` borrows the blob and drops the key
//! packages - most of such a state - as they are read.
//!
//! This binary counts every allocation (its own global allocator: an integration test is its own
//! process, so nothing else is measured) and asserts the property, not a byte count: on a state that
//! is mostly key packages, the push load's peak stays within ONE plaintext of the sealed blob's size,
//! where the writable load needs several.
use std::alloc::{GlobalAlloc, Layout, System};
use std::sync::atomic::{AtomicUsize, Ordering};

use mls_core::MlsManager;

struct Counting;

static LIVE: AtomicUsize = AtomicUsize::new(0);
static PEAK: AtomicUsize = AtomicUsize::new(0);

unsafe impl GlobalAlloc for Counting {
    unsafe fn alloc(&self, layout: Layout) -> *mut u8 {
        // SAFETY: forwarded unchanged to the system allocator.
        let p = unsafe { System.alloc(layout) };
        if !p.is_null() {
            let now = LIVE.fetch_add(layout.size(), Ordering::SeqCst) + layout.size();
            PEAK.fetch_max(now, Ordering::SeqCst);
        }
        p
    }
    unsafe fn dealloc(&self, ptr: *mut u8, layout: Layout) {
        // SAFETY: `ptr` came from `alloc` above with this `layout`.
        unsafe { System.dealloc(ptr, layout) };
        LIVE.fetch_sub(layout.size(), Ordering::SeqCst);
    }
}

#[global_allocator]
static GLOBAL: Counting = Counting;

/// The heap peak `run` reaches ABOVE what was live when it started, in bytes.
fn peak_above_baseline<T>(run: impl FnOnce() -> T) -> (T, usize) {
    let base = LIVE.load(Ordering::SeqCst);
    PEAK.store(base, Ordering::SeqCst);
    let out = run();
    (out, PEAK.load(Ordering::SeqCst) - base)
}

const KEY: [u8; 32] = [7u8; 32];

#[test]
fn the_push_load_holds_one_copy_of_a_state_made_of_key_packages() {
    let mut bob = MlsManager::load_or_create("pushmem-bob", "dev-b", None).unwrap();
    bob.create_group("pushmem-group".to_string()).unwrap();
    // The shape measured on the phone: key packages are nearly all of it.
    bob.generate_key_packages(1500).unwrap();
    let sealed = bob.save_encrypted_with_key(&KEY).unwrap();
    drop(bob);

    let (view, push_peak) = peak_above_baseline(|| {
        MlsManager::load_for_push("pushmem-bob", "dev-b", &sealed, &KEY).unwrap()
    });
    drop(view);
    let (whole, whole_peak) = peak_above_baseline(|| {
        MlsManager::load_with_key("pushmem-bob", "dev-b", Some(sealed.clone()), &KEY).unwrap()
    });
    drop(whole);

    let sealed_len = sealed.len();
    eprintln!(
        "[push_view_memory] sealed={sealed_len} B, push-view peak={push_peak} B ({:.2}x), whole-load peak={whole_peak} B ({:.2}x)",
        push_peak as f64 / sealed_len as f64,
        whole_peak as f64 / sealed_len as f64
    );
    assert!(
        push_peak * 4 <= sealed_len * 5,
        "the push view must hold at most ONE plaintext of the state (<= 1.25x the sealed blob), \
         measured {push_peak} B for a {sealed_len} B blob - a copy or a keystore of key packages is back"
    );
    assert!(
        push_peak * 2 <= whole_peak,
        "the push view must cost under half the writable load on such a state: {push_peak} B vs {whole_peak} B"
    );
}
