use jsonwebtoken::{Algorithm, DecodingKey, Validation, decode};
use serde::{Deserialize, Serialize};

// ── JWT / REST serde types ────────────────────────────────────────────────────

/// JWT payload claims.  `sub` is the user ID; `exp` is the Unix expiry timestamp.
///
/// `kind` is the `type` claim. core-service signs its ACCESS token without one and its REFRESH
/// token with `"refresh"`, both with the same secret, so the signature alone does not say which of
/// the two a client presented. Only an access token opens a socket ([`decode_access_claims`]).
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
}

/// The `type` claim of a CanaQuiz guest game token and the prefix of its subject. One contract with
/// social-service, which mints the token (`libs/contracts/canaquiz-guest-token.json`, asserted equal
/// by both sides' tests).
pub const GUEST_TOKEN_KIND: &str = "quiz_guest";
pub const GUEST_SUBJECT_PREFIX: &str = "qg:";

/// HKDF salt and label of the key guest tokens are signed with, from the same contract file. A
/// guest token is signed with a key DERIVED from `JWT_SECRET`, never with `JWT_SECRET`: it cannot
/// verify as any account token, and no account token verifies as it.
pub const GUEST_KEY_SALT: &[u8] = b"canari-quiz-guest";
pub const GUEST_KEY_INFO: &[u8] = b"quiz-guest/v1";

/// The key guest tokens are signed and verified with, derived from the gateway's `JWT_SECRET`.
pub fn guest_key(secret: &[u8]) -> [u8; 32] {
    crate::usage::hkdf_sha256_32(GUEST_KEY_SALT, secret, GUEST_KEY_INFO)
}

/// Who a socket upgrade token names.
#[derive(Debug)]
pub enum SocketIdentity {
    /// An account's access token: the full socket.
    Member(Claims),
    /// A CanaQuiz guest game token: the receive-only game socket, nothing else.
    Guest(Claims),
}

/// Verifies an HS256 token for `/api/ws`: an ACCESS token (signed with `JWT_SECRET`) opens the member
/// socket, a guest game token (signed with the DERIVED guest key) the receive-only one, anything else
/// is refused. The two keys never overlap, so which verifier accepts a token IS its kind; the `type`
/// claim and the subject shape are checked on top, never instead.
/// [`decode_access_claims`] stays the check of every route that is for accounts alone.
pub fn decode_socket_claims(token: &str, secret: &[u8]) -> Result<SocketIdentity, TokenRejection> {
    match decode_claims(token, secret) {
        Ok(claims) => match claims.kind.as_deref() {
            None | Some("access") => Ok(SocketIdentity::Member(claims)),
            // Includes a `quiz_guest` body signed with the root secret: a forgery of the kind, not
            // a guest token.
            Some(other) => Err(TokenRejection::NotAnAccessToken(other.to_string())),
        },
        Err(root_refusal) => {
            let claims = match decode_claims(token, &guest_key(secret)) {
                Ok(claims) => claims,
                // Neither key verifies it: the refusal is the account verifier's.
                Err(_) => return Err(root_refusal),
            };
            if claims.kind.as_deref() == Some(GUEST_TOKEN_KIND)
                && claims.sub.starts_with(GUEST_SUBJECT_PREFIX)
            {
                Ok(SocketIdentity::Guest(claims))
            } else {
                Err(TokenRejection::NotAnAccessToken(
                    claims.kind.unwrap_or_else(|| "none".to_string()),
                ))
            }
        }
    }
}

fn decode_claims(token: &str, secret: &[u8]) -> Result<Claims, TokenRejection> {
    let validation = Validation::new(Algorithm::HS256);
    // jsonwebtoken 12 refuses an empty HMAC key here; `main` refuses to start without JWT_SECRET.
    let key = DecodingKey::from_secret(secret).map_err(TokenRejection::Invalid)?;
    Ok(decode::<Claims>(token, &key, &validation)
        .map_err(TokenRejection::Invalid)?
        .claims)
}

/// Verifies an HS256 token and accepts it only as an ACCESS token: no `type` claim, or `"access"`.
///
/// The same check core-service makes on its own routes (`auth.controller.ts`), so a refresh token,
/// which lives for days and is bound to a server-side session, never stands in for the short-lived
/// access token at the socket.
pub fn decode_access_claims(token: &str, secret: &[u8]) -> Result<Claims, TokenRejection> {
    let claims = decode_claims(token, secret)?;
    match claims.kind.as_deref() {
        None | Some("access") => Ok(claims),
        Some(other) => Err(TokenRejection::NotAnAccessToken(other.to_string())),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{EncodingKey, Header, encode};

    const SECRET: &[u8] = b"test-secret";

    fn token(kind: Option<&str>, secret: &[u8], alg: Algorithm) -> String {
        let claims = Claims {
            sub: "user-1".into(),
            exp: 4_000_000_000,
            kind: kind.map(str::to_string),
        };
        encode(
            &Header::new(alg),
            &claims,
            &EncodingKey::from_secret(secret).unwrap(),
        )
        .unwrap()
    }

    fn guest_token(sub: &str) -> String {
        signed_with(&guest_key(SECRET), sub, Some(GUEST_TOKEN_KIND))
    }

    fn signed_with(key: &[u8], sub: &str, kind: Option<&str>) -> String {
        let claims = Claims {
            sub: sub.into(),
            exp: 4_000_000_000,
            kind: kind.map(str::to_string),
        };
        encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(key).unwrap(),
        )
        .unwrap()
    }

    fn token_for(sub: &str, kind: Option<&str>) -> String {
        let claims = Claims {
            sub: sub.into(),
            exp: 4_000_000_000,
            kind: kind.map(str::to_string),
        };
        encode(
            &Header::new(Algorithm::HS256),
            &claims,
            &EncodingKey::from_secret(SECRET).unwrap(),
        )
        .unwrap()
    }

    #[test]
    fn the_guest_contract_is_the_one_social_service_mints() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../libs/contracts/canaquiz-guest-token.json"
        );
        let contract: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        assert_eq!(contract["type"], GUEST_TOKEN_KIND);
        assert_eq!(contract["subjectPrefix"], GUEST_SUBJECT_PREFIX);
        assert_eq!(
            contract["keySalt"].as_str().unwrap().as_bytes(),
            GUEST_KEY_SALT
        );
        assert_eq!(
            contract["keyInfo"].as_str().unwrap().as_bytes(),
            GUEST_KEY_INFO
        );
        // The derivation itself is pinned by a vector the TypeScript side reads too.
        let vector = &contract["vector"];
        let key = guest_key(vector["secret"].as_str().unwrap().as_bytes());
        let hex: String = key.iter().map(|b| format!("{b:02x}")).collect();
        assert_eq!(hex, vector["keyHex"].as_str().unwrap());
    }

    #[test]
    fn a_guest_token_never_verifies_as_an_account_token_and_the_reverse() {
        let guest = guest_token("qg:player-1");
        // Not under the root secret: every account verifier (here the account-only decode) refuses it.
        assert!(matches!(
            decode_access_claims(&guest, SECRET),
            Err(TokenRejection::Invalid(_))
        ));
        // The reverse: an account's access token and refresh token are no guest pass, and a
        // `quiz_guest` body signed with the ROOT secret is a forgery, not a guest token.
        let forged = signed_with(SECRET, "qg:player-1", Some(GUEST_TOKEN_KIND));
        for token in [
            token_for("user-1", None),
            token_for("user-1", Some("refresh")),
            forged,
        ] {
            assert!(!matches!(
                decode_socket_claims(&token, SECRET),
                Ok(SocketIdentity::Guest(_))
            ));
        }
        // And a guest-key token of another kind or with an account subject is no guest either.
        for token in [
            signed_with(&guest_key(SECRET), "qg:p", None),
            signed_with(&guest_key(SECRET), "user-1", Some(GUEST_TOKEN_KIND)),
        ] {
            assert!(decode_socket_claims(&token, SECRET).is_err());
        }
    }

    #[test]
    fn a_guest_token_opens_the_guest_socket_and_only_there() {
        let signed = guest_token("qg:player-1");
        assert!(matches!(
            decode_socket_claims(&signed, SECRET),
            Ok(SocketIdentity::Guest(_))
        ));
        // Every route that is for accounts alone refuses it: its signature is not the account key's.
        assert!(matches!(
            decode_access_claims(&signed, SECRET),
            Err(TokenRejection::Invalid(_))
        ));
    }

    #[test]
    fn a_guest_kind_with_an_account_subject_is_refused() {
        // The kind alone is not the pass: the subject must be a guest's, so no account id can be
        // spoofed into the routing key space of another account.
        assert!(matches!(
            decode_socket_claims(&guest_token("user-1"), SECRET),
            Err(TokenRejection::NotAnAccessToken(_))
        ));
    }

    #[test]
    fn the_socket_still_takes_access_tokens_and_refuses_the_refresh_token() {
        assert!(matches!(
            decode_socket_claims(&token_for("user-1", None), SECRET),
            Ok(SocketIdentity::Member(_))
        ));
        assert!(matches!(
            decode_socket_claims(&token_for("user-1", Some("refresh")), SECRET),
            Err(TokenRejection::NotAnAccessToken(_))
        ));
        assert!(matches!(
            decode_socket_claims(&guest_token("qg:p"), b"another"),
            Err(TokenRejection::Invalid(_))
        ));
    }

    #[test]
    fn an_empty_secret_accepts_nothing() {
        let signed = token(None, SECRET, Algorithm::HS256);
        assert!(matches!(
            decode_access_claims(&signed, b""),
            Err(TokenRejection::Invalid(_))
        ));
    }

    #[test]
    fn an_access_token_is_accepted() {
        let claims = decode_access_claims(&token(None, SECRET, Algorithm::HS256), SECRET).unwrap();
        assert_eq!(claims.sub, "user-1");
        assert!(
            decode_access_claims(&token(Some("access"), SECRET, Algorithm::HS256), SECRET).is_ok()
        );
    }

    #[test]
    fn a_refresh_token_is_refused() {
        match decode_access_claims(&token(Some("refresh"), SECRET, Algorithm::HS256), SECRET) {
            Err(TokenRejection::NotAnAccessToken(kind)) => assert_eq!(kind, "refresh"),
            other => panic!("expected NotAnAccessToken, got {:?}", other.map(|c| c.sub)),
        }
    }

    #[test]
    fn another_secret_or_algorithm_is_refused() {
        assert!(matches!(
            decode_access_claims(&token(None, b"other", Algorithm::HS256), SECRET),
            Err(TokenRejection::Invalid(_))
        ));
        assert!(matches!(
            decode_access_claims(&token(None, SECRET, Algorithm::HS512), SECRET),
            Err(TokenRejection::Invalid(_))
        ));
    }
}

/// Query parameters accepted by the WebSocket upgrade endpoint.
///
/// `device_id`: stable MLS device identifier provided by the client.
/// Using this ID (rather than a server-generated UUID) guarantees that the
/// routing key `group:members:{groupId}` stays valid across reconnections.
/// Security is ensured by the JWT: a client can only access messages for the
/// userId extracted from the token, regardless of the device_id value.
///
/// `token`: JWT access token fallback for Tauri Android/mobile, where the
/// native WebSocket plugin (outside the WebView) cannot send WebView cookies.
/// Used ONLY when the `canari_ws_token` cookie is absent.
///
/// `caps`: comma-separated capabilities the code behind this socket declares, among
/// [`crate::addressing::KNOWN_CAPABILITIES`]; absent on every build that predates them.
#[derive(Deserialize)]
pub struct AuthParams {
    pub device_id: Option<String>,
    pub token: Option<String>,
    pub caps: Option<String>,
    /// The platform the client declares (`web`, `android`, ...), for the anonymous census only.
    pub platform: Option<String>,
    /// The app version the client declares, for the anonymous census only.
    pub app_version: Option<String>,
}
