use mls_core::MlsManager;
/// What MLS adds to an application message, measured rather than estimated.
///
/// A Graine history answer is paged so that THREE pages fit one pending-queue page
/// (`PENDING_PAGE_MAX_BYTES`, 1 048 576 base64 characters) - `GRAINE_BUNDLE_PAGE_MAX_BYTES`,
/// channel-encryption section 4.4. Three base64 frames fit when each is at most 349 525 characters,
/// so when each MLS frame is at most 262 143 bytes (4 x ceil(262 143 / 3) = 349 524). The page is
/// 255 KiB = 261 120 bytes of plaintext, which leaves 1 023 bytes for MLS framing. This pins that the
/// framing - group id, epoch, sender data, signature, AEAD tags - stays inside it: measured at 165-170
/// bytes on 2026-10-22, plus up to one padding bucket since 2026-12-30 (`MESSAGE_PADDING_BYTES`, the
/// server sees rounded sizes). The page is a multiple of the bucket, so padding adds exactly one more.
use mls_core::group::MESSAGE_PADDING_BYTES;

fn make_device(user_id: &str, device_id: &str) -> MlsManager {
    MlsManager::load_or_create(user_id, device_id, None)
        .unwrap_or_else(|e| panic!("could not create device '{user_id}:{device_id}': {e}"))
}

/// `GRAINE_BUNDLE_PAGE_MAX_BYTES` (frontend/src/lib/crypto/graineConstants.ts).
const GRAINE_PAGE_BYTES: usize = 255 * 1024;
/// The largest MLS frame of which three, as base64, fit one 1 MiB pending page.
const THREE_PER_PENDING_PAGE_FRAME_BYTES: usize = 262_143;

#[test]
fn a_full_graine_page_still_fits_three_to_a_pending_page_once_mls_frames_it() {
    // A real group id is a UUID, the longest the delivery service issues.
    let gid = "0b1f6a3e-7c2d-4e59-9a8b-1c2d3e4f5a6b";
    let mut alice = make_device("alice", "dev1");
    let bob = make_device("bob", "dev1");
    alice.create_group(gid.to_string()).expect("create_group");
    let kp_bob = bob.generate_key_package().expect("kp bob");
    alice.add_members_bulk(gid, &[&kp_bob]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge add bob");

    for plaintext_len in [0usize, 1_000, GRAINE_PAGE_BYTES] {
        let frame = alice
            .send_message(gid, &vec![7u8; plaintext_len])
            .expect("encrypt");
        println!(
            "plaintext {plaintext_len} B -> frame {} B, framing {} B",
            frame.len(),
            frame.len() - plaintext_len
        );
        assert!(
            frame.len() - plaintext_len <= THREE_PER_PENDING_PAGE_FRAME_BYTES - GRAINE_PAGE_BYTES,
            "MLS framing of {} B exceeds the {} B a Graine page leaves for it",
            frame.len() - plaintext_len,
            THREE_PER_PENDING_PAGE_FRAME_BYTES - GRAINE_PAGE_BYTES
        );
    }
    let base64_chars = |n: usize| 4 * n.div_ceil(3);
    assert!(3 * base64_chars(THREE_PER_PENDING_PAGE_FRAME_BYTES) <= 1_048_576);
}

/// The server sees the SIZE of every frame, so two plaintexts in one bucket must give one frame size
/// (owner, 2026-12-30), (openmls strips the padding itself; the existing round-trip tests cover the plaintext).
#[test]
fn frames_of_different_plaintexts_share_one_size() {
    let gid = "0b1f6a3e-7c2d-4e59-9a8b-1c2d3e4f5a6b";
    let mut alice = make_device("alice", "dev1");
    let bob = make_device("bob", "dev1");
    alice.create_group(gid.to_string()).expect("create_group");
    let kp_bob = bob.generate_key_package().expect("kp bob");
    alice.add_members_bulk(gid, &[&kp_bob]).expect("add bob");
    alice.merge_pending_commit_for(gid).expect("merge add bob");

    // A reaction-sized and a short-text-sized plaintext, well inside one bucket.
    let small = alice.send_message(gid, &[1u8; 10]).expect("encrypt small");
    let text = alice.send_message(gid, &[2u8; 120]).expect("encrypt text");
    assert_eq!(
        small.len(),
        text.len(),
        "two plaintexts inside one {MESSAGE_PADDING_BYTES} B bucket must seal to one size"
    );

    // And a plaintext past the bucket steps to the next size, so sizes are rounded, not constant.
    let long = alice.send_message(gid, &[3u8; 600]).expect("encrypt long");
    assert!(long.len() > text.len());
}
