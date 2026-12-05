//! Bytes the page sends a command, decoded: ONE base64 string argument, bounded.
//!
//! Android's IPC carries every invoke as JSON (Tauri's `ipc-protocol.js` never uses the custom
//! protocol there), so a command never reads a raw body (`commands::android_ipc_guard`) and never
//! takes a number array (3-4 JSON characters a byte, built on the WebView's main thread). The page
//! encodes with `toBase64` (`frontend/src/lib/utils/hex.ts`); this is the one decoder.

use base64::Engine;
use serde::Serialize;

/// Why bytes the page sent were refused - their kind, never their content.
#[derive(Debug, Clone, Copy, Serialize, PartialEq, Eq)]
#[serde(rename_all = "snake_case")]
pub(crate) enum Base64Refusal {
    /// Not standard, padded base64.
    NotBase64,
    /// More than the caller's cap once decoded.
    Oversize,
}

/// Decodes `data` (standard padded base64) into at most `max_bytes` bytes. The string's length is
/// checked BEFORE it is decoded, which spares the decode buffer of an oversized string (the string
/// itself was already allocated by the IPC); the cap is then checked on the bytes, because padding
/// lets the last four characters carry up to two bytes past a bound derived from the length.
pub(crate) fn decode_bounded(data: &str, max_bytes: usize) -> Result<Vec<u8>, Base64Refusal> {
    if data.len() > base64::encoded_len(max_bytes, true).unwrap_or(usize::MAX) {
        return Err(Base64Refusal::Oversize);
    }
    let bytes = base64::engine::general_purpose::STANDARD
        .decode(data)
        .map_err(|_| Base64Refusal::NotBase64)?;
    if bytes.len() > max_bytes {
        return Err(Base64Refusal::Oversize);
    }
    Ok(bytes)
}

#[cfg(test)]
mod tests {
    use super::*;

    const ENGINE: base64::engine::GeneralPurpose = base64::engine::general_purpose::STANDARD;

    #[test]
    fn every_byte_value_round_trips() {
        let bytes: Vec<u8> = (0..=255u8).collect();
        assert_eq!(decode_bounded(&ENGINE.encode(&bytes), 256), Ok(bytes));
    }

    #[test]
    fn what_is_not_base64_is_refused_by_kind() {
        assert_eq!(decode_bounded("FgMB!", 16), Err(Base64Refusal::NotBase64));
    }

    #[test]
    fn the_cap_is_on_the_decoded_bytes() {
        let at_cap = ENGINE.encode(vec![0u8; 1000]);
        assert_eq!(decode_bounded(&at_cap, 1000).map(|b| b.len()), Ok(1000));
        // 1001 and 1002 bytes encode to the same length as 1000 + padding: refused on the bytes.
        let past = ENGINE.encode(vec![0u8; 1001]);
        assert_eq!(past.len(), ENGINE.encode(vec![0u8; 1002]).len());
        assert_eq!(decode_bounded(&past, 1000), Err(Base64Refusal::Oversize));
    }

    #[test]
    fn a_string_too_long_for_the_cap_is_refused_before_it_is_decoded() {
        // Not base64 at all, yet `oversize`: the length is read first, nothing is decoded.
        assert_eq!(
            decode_bounded(&"!".repeat(2000), 1000),
            Err(Base64Refusal::Oversize)
        );
    }
}
