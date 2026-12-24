//! Verification of the ACCESS token core-service signs - the one place this service decides whether
//! a bearer is an account.
//!
//! Since 2026-12-24 (owner: "Cle publique / privee") core-service signs access tokens with ES256
//! (P-256) and every other service verifies with the PUBLIC key alone, so a verifier that is broken
//! into can read tokens but never mint one. The shared HS256 secret signed them until then.
//!
//! THE ROLLING WINDOW. A token signed the old way lives at most one hour
//! (`ACCESS_TOKEN_TTL_SECONDS` in core-service), and nobody is signed out for the change: while
//! `ACCESS_TOKEN_LEGACY_HS256_UNTIL` (unix seconds) is in the future an HS256 token is still
//! verified with `JWT_SECRET`, afterwards it is refused. The shim and its removal date are in
//! `docs/wiki/legacy-compatibility.md`; this file is kept the same as `apps/chat-gateway/src/access_token.rs` (the two crates share no code), and both
//! read `libs/contracts/access-token-es256.json`.
//!
//! The refresh token is NOT an access token: it stays HS256 and core-service alone reads it, so a
//! verifier here refuses it by algorithm once the window is closed and by `type` before.

use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use jsonwebtoken::errors::ErrorKind;
use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode, decode_header};
use serde::{Deserialize, Serialize};

/// Seconds an expired token is still honoured, the leeway every verifier of this estate has always had.
const EXPIRY_LEEWAY_SECS: u64 = 60;

/// The fixed prefix of a P-256 SubjectPublicKeyInfo: everything before the 65-byte uncompressed point.
const P256_SPKI_PREFIX: [u8; 26] = [
    0x30, 0x59, 0x30, 0x13, 0x06, 0x07, 0x2a, 0x86, 0x48, 0xce, 0x3d, 0x02, 0x01, 0x06, 0x08, 0x2a,
    0x86, 0x48, 0xce, 0x3d, 0x03, 0x01, 0x07, 0x03, 0x42, 0x00,
];

/// JWT payload claims.  `sub` is the user ID; `exp` is the Unix expiry timestamp.
///
/// `kind` is the `type` claim. core-service signs its ACCESS token with `"access"` (older ones with
/// none) and its REFRESH token with `"refresh"`, so the signature alone does not say which of the
/// two a client presented. Only an access token opens a socket ([`AccessKeys::decode_access`]).
#[derive(Debug, Serialize, Deserialize)]
pub struct Claims {
    pub sub: String,
    pub exp: usize,
    #[serde(default, rename = "type", skip_serializing_if = "Option::is_none")]
    pub kind: Option<String>,
}

/// Why a WebSocket upgrade token was refused.
#[derive(Debug)]
pub enum TokenRejection {
    /// Bad signature, wrong algorithm, expired or malformed.
    Invalid(jsonwebtoken::errors::Error),
    /// A valid token of another kind (the refresh token), carrying the kind it declared.
    NotAnAccessToken(String),
    /// An HS256 token after the rolling window closed (or on an estate that never opened one): the
    /// shared secret no longer proves an issuer.
    LegacyWindowClosed,
}

/// The legacy half: the shared secret and the instant it stops being honoured.
struct Legacy {
    secret: Vec<u8>,
    until: u64,
}

/// What this process verifies an access token with: the issuer's public key and, for the rolling
/// window only, the old shared secret.
pub struct AccessKeys {
    public: Option<DecodingKey>,
    legacy: Option<Legacy>,
}

/// The current time in unix seconds, the `now` every decision here takes (a test passes its own).
pub fn now_secs() -> u64 {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| d.as_secs())
        .unwrap_or(0)
}

/// The uncompressed point of a base64 SPKI DER P-256 public key, or the reason it is not one.
fn point_of_spki(spki_b64: &str) -> Result<Vec<u8>, String> {
    let der = BASE64
        .decode(spki_b64.trim())
        .map_err(|e| format!("ACCESS_TOKEN_PUBLIC_KEY is not base64: {e}"))?;
    if der.len() != P256_SPKI_PREFIX.len() + 65 || !der.starts_with(&P256_SPKI_PREFIX) {
        return Err("ACCESS_TOKEN_PUBLIC_KEY is not a P-256 SubjectPublicKeyInfo".to_string());
    }
    Ok(der[P256_SPKI_PREFIX.len()..].to_vec())
}

impl AccessKeys {
    /// Reads `ACCESS_TOKEN_PUBLIC_KEY` and `ACCESS_TOKEN_LEGACY_HS256_UNTIL` beside `jwt_secret`.
    ///
    /// # Errors
    /// A malformed value, or an estate that could verify NOTHING (no public key and no open window):
    /// the caller refuses to start, because a verifier that accepts nothing looks healthy and signs
    /// every member out.
    pub fn from_env(jwt_secret: &str, now: u64) -> Result<Self, String> {
        Self::parse(
            std::env::var("ACCESS_TOKEN_PUBLIC_KEY").ok().as_deref(),
            jwt_secret,
            std::env::var("ACCESS_TOKEN_LEGACY_HS256_UNTIL")
                .ok()
                .as_deref(),
            now,
        )
    }

    /// [`AccessKeys::from_env`] with its inputs given, for a test.
    pub fn parse(
        public_b64: Option<&str>,
        jwt_secret: &str,
        legacy_until: Option<&str>,
        now: u64,
    ) -> Result<Self, String> {
        tracing::debug!("[access-token] reading the verification keys");
        let public = match public_b64.map(str::trim).filter(|v| !v.is_empty()) {
            Some(b64) => Some(DecodingKey::from_ec_der(&point_of_spki(b64)?)),
            None => None,
        };
        let legacy = match legacy_until.map(str::trim).filter(|v| !v.is_empty()) {
            Some(raw) if !jwt_secret.is_empty() => {
                let until = raw.parse::<u64>().map_err(|_| {
                    format!("ACCESS_TOKEN_LEGACY_HS256_UNTIL={raw:?} is not unix seconds")
                })?;
                Some(Legacy {
                    secret: jwt_secret.as_bytes().to_vec(),
                    until,
                })
            }
            _ => None,
        };
        let window_open = legacy.as_ref().is_some_and(|l| now < l.until);
        if public.is_none() && !window_open {
            return Err(
                "no way to verify an access token: ACCESS_TOKEN_PUBLIC_KEY is unset and the HS256 window \
                 (ACCESS_TOKEN_LEGACY_HS256_UNTIL) is not open"
                    .to_string(),
            );
        }
        match &legacy {
            Some(l) if now < l.until => tracing::warn!(
                "[access-token] HS256 access tokens are still accepted until unix {} (rolling window)",
                l.until
            ),
            Some(l) => tracing::info!(
                "[access-token] the HS256 window closed at unix {}: only ES256 tokens verify",
                l.until
            ),
            None => tracing::info!("[access-token] no HS256 window: only ES256 tokens verify"),
        }
        Ok(AccessKeys { public, legacy })
    }

    /// Verifies `token` as an account's token (signature, algorithm, expiry) at `now` - any `type`.
    pub fn decode_account(&self, token: &str, now: u64) -> Result<Claims, TokenRejection> {
        let header = decode_header(token).map_err(TokenRejection::Invalid)?;
        let claims = match header.alg {
            Algorithm::ES256 => {
                let Some(key) = &self.public else {
                    tracing::debug!(
                        "[access-token] an ES256 token met a verifier with no public key"
                    );
                    return Err(TokenRejection::Invalid(ErrorKind::InvalidEcdsaKey.into()));
                };
                Self::verify(token, key, Algorithm::ES256)?
            }
            Algorithm::HS256 => {
                let Some(legacy) = self.legacy.as_ref().filter(|l| now < l.until) else {
                    tracing::debug!(
                        "[access-token] an HS256 token after the rolling window: refused"
                    );
                    return Err(TokenRejection::LegacyWindowClosed);
                };
                // jsonwebtoken 12 refuses an empty HMAC key; `parse` never builds one.
                let key =
                    DecodingKey::from_secret(&legacy.secret).map_err(TokenRejection::Invalid)?;
                Self::verify(token, &key, Algorithm::HS256)?
            }
            other => {
                tracing::debug!("[access-token] refused algorithm {other:?}");
                return Err(TokenRejection::Invalid(ErrorKind::InvalidAlgorithm.into()));
            }
        };
        if (claims.exp as u64).saturating_add(EXPIRY_LEEWAY_SECS) < now {
            tracing::debug!("[access-token] expired token refused");
            return Err(TokenRejection::Invalid(ErrorKind::ExpiredSignature.into()));
        }
        Ok(claims)
    }

    /// Verifies `token` and accepts it only as an ACCESS token: no `type` claim, or `"access"`.
    ///
    /// The same check core-service makes on its own routes, so a refresh token, which lives for days
    /// and is bound to a server-side session, never stands in for the short-lived access token.
    pub fn decode_access(&self, token: &str, now: u64) -> Result<Claims, TokenRejection> {
        let claims = self.decode_account(token, now)?;
        match claims.kind.as_deref() {
            None | Some("access") => Ok(claims),
            Some(other) => Err(TokenRejection::NotAnAccessToken(other.to_string())),
        }
    }

    /// The signature and shape check; the expiry is judged by the caller against ITS clock.
    fn verify(token: &str, key: &DecodingKey, alg: Algorithm) -> Result<Claims, TokenRejection> {
        let mut validation = Validation::new(alg);
        validation.validate_exp = false;
        decode::<Claims>(token, key, &validation)
            .map(|data| data.claims)
            .map_err(TokenRejection::Invalid)
    }

    /// Keys that accept an HS256 token signed with `secret` for ever: tests only.
    #[cfg(test)]
    pub fn legacy_for_tests(secret: &str) -> Self {
        AccessKeys {
            public: None,
            legacy: Some(Legacy {
                secret: secret.as_bytes().to_vec(),
                until: u64::MAX,
            }),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{EncodingKey, Header, encode};

    const SECRET: &str = "test-secret";
    /// A moment inside the vectors' lifetime and an HS256 token's (`exp` 4_000_000_000).
    const NOW: u64 = 1_800_000_000;

    fn vectors() -> serde_json::Value {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../libs/contracts/access-token-es256.json"
        );
        serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap()
    }

    fn vector_token(name: &str) -> String {
        vectors()["tokens"][name].as_str().unwrap().to_string()
    }

    fn hs_token(kind: Option<&str>, exp: usize) -> String {
        let claims = Claims {
            sub: "user-1".into(),
            exp,
            kind: kind.map(str::to_string),
        };
        encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    fn keys(public: &str, until: Option<&str>, now: u64) -> AccessKeys {
        AccessKeys::parse(Some(public), SECRET, until, now).unwrap()
    }

    fn issuer() -> String {
        vectors()["publicKeySpkiDerBase64"]
            .as_str()
            .unwrap()
            .to_string()
    }

    #[test]
    fn verification_accepts_a_token_of_the_issuers_key() {
        let k = keys(&issuer(), None, NOW);
        let claims = k.decode_access(&vector_token("valid"), NOW).unwrap();
        assert_eq!(claims.sub, vectors()["subject"].as_str().unwrap());
        // An older token names no type: still an access token.
        assert!(k.decode_access(&vector_token("noType"), NOW).is_ok());
    }

    #[test]
    fn verification_rejects_a_token_signed_by_a_non_issuer() {
        let k = keys(&issuer(), None, NOW);
        assert!(matches!(
            k.decode_access(&vector_token("nonIssuer"), NOW),
            Err(TokenRejection::Invalid(_))
        ));
    }

    #[test]
    fn a_refresh_kind_is_no_access_token_even_with_the_issuers_signature() {
        let k = keys(&issuer(), None, NOW);
        assert!(matches!(
            k.decode_access(&vector_token("refreshKind"), NOW),
            Err(TokenRejection::NotAnAccessToken(kind)) if kind == "refresh"
        ));
    }

    #[test]
    fn a_legacy_token_is_accepted_inside_the_window_and_refused_after_it() {
        let until = NOW + 3_600;
        let token = hs_token(Some("access"), 4_000_000_000);
        let k = keys(&issuer(), Some(&until.to_string()), NOW);
        assert!(k.decode_access(&token, NOW).is_ok());
        assert!(k.decode_access(&token, until - 1).is_ok());
        // The instant the window ends, and every instant after it, the secret proves nothing.
        assert!(matches!(
            k.decode_access(&token, until),
            Err(TokenRejection::LegacyWindowClosed)
        ));
        assert!(matches!(
            k.decode_access(&token, until + 86_400),
            Err(TokenRejection::LegacyWindowClosed)
        ));
        // And the issuer's tokens still verify after it.
        assert!(
            k.decode_access(&vector_token("valid"), until + 86_400)
                .is_ok()
        );
    }

    #[test]
    fn without_a_window_a_legacy_token_is_refused() {
        let k = keys(&issuer(), None, NOW);
        assert!(matches!(
            k.decode_access(&hs_token(Some("access"), 4_000_000_000), NOW),
            Err(TokenRejection::LegacyWindowClosed)
        ));
    }

    #[test]
    fn a_legacy_refresh_token_is_refused_inside_the_window_by_its_type() {
        let k = keys(&issuer(), Some(&(NOW + 60).to_string()), NOW);
        assert!(matches!(
            k.decode_access(&hs_token(Some("refresh"), 4_000_000_000), NOW),
            Err(TokenRejection::NotAnAccessToken(_))
        ));
    }

    #[test]
    fn an_expired_token_is_refused_by_the_injected_clock() {
        let k = keys(&issuer(), None, NOW);
        let exp = vectors()["expiresAt"].as_u64().unwrap();
        assert!(k.decode_access(&vector_token("valid"), exp).is_ok());
        // Past the 60 s leeway.
        assert!(matches!(
            k.decode_access(&vector_token("valid"), exp + 61),
            Err(TokenRejection::Invalid(_))
        ));
    }

    #[test]
    fn an_unsupported_algorithm_is_refused() {
        let k = keys(&issuer(), Some(&(NOW + 60).to_string()), NOW);
        let claims = Claims {
            sub: "user-1".into(),
            exp: 4_000_000_000,
            kind: None,
        };
        let token = encode(
            &Header::new(Algorithm::HS512),
            &claims,
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap();
        assert!(matches!(
            k.decode_access(&token, NOW),
            Err(TokenRejection::Invalid(_))
        ));
    }

    #[test]
    fn a_verifier_that_could_verify_nothing_refuses_to_exist() {
        assert!(AccessKeys::parse(None, SECRET, None, NOW).is_err());
        // A window already closed at boot is no way to verify either.
        assert!(AccessKeys::parse(None, SECRET, Some("1000"), NOW).is_err());
        assert!(AccessKeys::parse(None, SECRET, Some(&(NOW + 1).to_string()), NOW).is_ok());
        assert!(AccessKeys::parse(Some("not-base64!"), SECRET, None, NOW).is_err());
        assert!(AccessKeys::parse(Some("AAAA"), SECRET, None, NOW).is_err());
        assert!(AccessKeys::parse(Some(&issuer()), SECRET, Some("soon"), NOW).is_err());
    }
}
