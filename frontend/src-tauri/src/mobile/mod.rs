//! Mobile logic shared between Android (JNI) and iOS (C FFI).
//!
//! Centralizes background MLS decryption and the minimal protobuf parsing used by the native push
//! services.
//!
//! Compiled on a host `cargo test` too (see the gate on `mod mobile` in `lib.rs`), so the shared
//! logic is covered without a device build. In that configuration the only callers are the tests,
//! and everything else here is reached from the JNI / C-FFI entry points, which stay platform-gated
//! - hence the dead-code allowance, which is scoped to exactly that build.
#![cfg_attr(
    all(test, not(any(target_os = "android", target_os = "ios"))),
    allow(dead_code)
)]

// One notification per message on an iPhone, whichever process draws it: the ledger the app and
// its notification extension share in the App Group. iOS only - Android has one builder.
#[cfg(any(target_os = "ios", test))]
pub mod announced;

// The decisions of the iOS away upload (Android keeps its own in Kotlin).
#[cfg(any(target_os = "ios", test))]
pub mod away_upload;

#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod background;

#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod device_notice;

#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod graine;

// A shut phone joining a salon's key group from the push (channel-encryption section 26). The
// ledger is read by the app on iOS too (it is empty there: only Android joins).
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod key_group_join;

// The typed answer of the push entry points that used to answer a bare boolean.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod native_answer;

// Which URLs the app's own WebView may start loading. Not a JNI / C-FFI entry point like its
// siblings, but mobile-only for the same reason they are: what it prevents is an abort inside
// wry's Android JNI frame. Wired on iOS too, because the rule is identical there and one code
// path for one window beats two cfg branches asking the same question.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod navigation;

#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod inline_format;
pub mod proto_fields;

#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod push_text;

// The title of a dead app's push for an UNNAMED group: its members' first names, the app's rule.
#[cfg(any(target_os = "android", target_os = "ios", test))]
pub mod unnamed_group_label;

// The cross-version gate for `aes-gcm`, and the only module here that is TEST-ONLY: it asserts
// against committed bytes rather than shipping anything. It lives inside the crate rather than
// under `tests/` because `mod mobile` exists only under `cfg(test)` on a host build, so an
// integration test would link an rlib that does not contain the function it is about.
#[cfg(test)]
mod cross_version_push;

#[cfg(test)]
mod ffi_arity;

#[cfg(target_os = "ios")]
pub mod ios_ffi;
