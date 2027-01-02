//! THE DECISIONS OF AN UPLOAD THE PHONE FINISHES ON iOS
//! (docs/wiki/services/media-streaming-upload.md), the Rust twin of Android's `upload/AwayParts.kt`:
//! which ids and addresses are accepted, what the server's answer to one part means, and how long a
//! retry waits. `CanariAwayUpload.mm` does the I/O with a background `URLSession`. They live here so
//! that a host `cargo test` covers them: nothing on the workstation compiles Objective-C.

use std::ffi::{c_char, CStr};

/// What the server's answer to one part means for it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[repr(i32)]
pub enum PartVerdict {
    /// Held: the file goes.
    Sent = 0,
    /// This upload is over for the phone (gone, completed, refused): every file goes.
    Drop = 1,
    /// Not answered by the API, or answered "later": the file stays.
    Retry = 2,
}

/// The first retry's delay, doubled by each one after it.
const RETRY_BASE_SECS: u32 = 30;
/// The longest wait between two tries; the upload ends on the server's refusal, never on a count.
const RETRY_MAX_SECS: u32 = 3600;

/// Whether `id` is a session id: it names a directory, so nothing else is accepted.
pub fn is_upload_id(id: &str) -> bool {
    id.len() == 36
        && id.bytes().enumerate().all(|(i, b)| match i {
            8 | 13 | 18 | 23 => b == b'-',
            _ => b.is_ascii_hexdigit(),
        })
}

/// Whether the page's address may be sent a ticket: https, or plain http in a debug build.
pub fn url_accepted(url: &str, debug: bool) -> bool {
    url.starts_with("https://") || (debug && url.starts_with("http://"))
}

/// The verdict of one PUT. The BODY says who answered: a captive portal's 200 holds nothing and its
/// 403 refuses nothing, so a success needs the API's `receivedCount` and a refusal its `statusCode`.
pub fn part_verdict(status: i32, body: &str) -> PartVerdict {
    let from_api = |field: &str| body.contains(field);
    match status {
        200..=299 if from_api("\"receivedCount\"") => PartVerdict::Sent,
        408 | 429 => PartVerdict::Retry,
        400..=499 if from_api("\"statusCode\"") => PartVerdict::Drop,
        _ => PartVerdict::Retry,
    }
}

/// How long the try after `attempt` failed ones waits.
pub fn retry_delay_secs(attempt: u32) -> u32 {
    RETRY_BASE_SECS
        .saturating_mul(1u32.checked_shl(attempt).unwrap_or(u32::MAX))
        .min(RETRY_MAX_SECS)
}

/// Reads a C string, empty when null.
unsafe fn text(ptr: *const c_char) -> String {
    if ptr.is_null() {
        return String::new();
    }
    CStr::from_ptr(ptr).to_string_lossy().into_owned()
}

/// [`is_upload_id`] for the iOS shell.
///
/// # Safety
/// `id` is null or a null-terminated string.
#[no_mangle]
pub unsafe extern "C" fn canari_away_is_upload_id(id: *const c_char) -> bool {
    is_upload_id(&text(id))
}

/// [`url_accepted`] for the iOS shell.
///
/// # Safety
/// `url` is null or a null-terminated string.
#[no_mangle]
pub unsafe extern "C" fn canari_away_url_accepted(url: *const c_char, debug: bool) -> bool {
    url_accepted(&text(url), debug)
}

/// [`part_verdict`] for the iOS shell, as its discriminant.
///
/// # Safety
/// `body` is null or a null-terminated string.
#[no_mangle]
pub unsafe extern "C" fn canari_away_part_verdict(status: i32, body: *const c_char) -> i32 {
    let verdict = part_verdict(status, &text(body));
    log::debug!("[UPLOAD-AWAY] part answered HTTP {status}: {verdict:?}");
    verdict as i32
}

/// [`retry_delay_secs`] for the iOS shell.
#[no_mangle]
pub extern "C" fn canari_away_retry_delay_secs(attempt: u32) -> u32 {
    retry_delay_secs(attempt)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ID: &str = "0f8b6c1e-3b2a-4c9d-8e7f-1a2b3c4d5e6f";

    #[test]
    fn only_a_session_id_may_name_a_directory() {
        assert!(is_upload_id(ID));
        for bad in [
            "",
            "..",
            "../../0f8b6c1e-3b2a-4c9d-8e7f-1a2b3c",
            "0f8b6c1e3b2a4c9d8e7f1a2b3c4d5e6f0000",
            "0f8b6c1e-3b2a-4c9d-8e7f-1a2b3c4d5e6g",
        ] {
            assert!(!is_upload_id(bad), "{bad}");
        }
    }

    #[test]
    fn a_ticket_goes_over_https_only_outside_a_debug_build() {
        assert!(url_accepted("https://host.invalid/api", false));
        assert!(!url_accepted("http://host.invalid/api", false));
        assert!(url_accepted("http://host.invalid/api", true));
        assert!(!url_accepted("file:///etc", true));
    }

    #[test]
    fn only_the_api_can_say_a_part_is_held_or_refused() {
        assert_eq!(
            part_verdict(200, r#"{"receivedCount":1}"#),
            PartVerdict::Sent
        );
        assert_eq!(
            part_verdict(200, "<html>sign in</html>"),
            PartVerdict::Retry
        );
        assert_eq!(
            part_verdict(403, r#"{"statusCode":403}"#),
            PartVerdict::Drop
        );
        assert_eq!(
            part_verdict(410, r#"{"statusCode":410}"#),
            PartVerdict::Drop
        );
        assert_eq!(
            part_verdict(403, "<html>blocked</html>"),
            PartVerdict::Retry
        );
        assert_eq!(
            part_verdict(408, r#"{"statusCode":408}"#),
            PartVerdict::Retry
        );
        assert_eq!(
            part_verdict(429, r#"{"statusCode":429}"#),
            PartVerdict::Retry
        );
        assert_eq!(part_verdict(502, ""), PartVerdict::Retry);
        assert_eq!(part_verdict(0, ""), PartVerdict::Retry);
    }

    #[test]
    fn a_retry_waits_twice_as_long_up_to_an_hour() {
        assert_eq!(retry_delay_secs(0), 30);
        assert_eq!(retry_delay_secs(1), 60);
        assert_eq!(retry_delay_secs(7), 3600);
        assert_eq!(retry_delay_secs(40), 3600);
    }
}
