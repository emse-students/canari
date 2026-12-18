//! The relay's statement that a GROUP call's room is empty, made to chat-delivery-service.
//!
//! WHY THE RELAY. chat-delivery owns the ring (the push rings, CallKit, the Android full-screen
//! ring, the in-app overlay); this service alone holds the seats. A client can only say what ITS
//! view of the room is: two last participants hanging up at the same instant each read the other
//! as seated, so neither hangup says `roomEmpty` and every member still ringing runs out its
//! window. The last `Leave` (or the expiry of the last away seat) is the one place the room is
//! KNOWN to be empty, so the statement is made here, once, as that fact (charter principle 2: the
//! essential is never lost - a call is never left ringing for a room nobody holds).
//!
//! THE AUTHENTICATION IS THE ROOM SECRET, not a new one. `CALL_ROOM_SECRET` is already shared by
//! the two services; the request carries a short HS256 token over `{room_id, purpose, exp}`, which
//! proves the sender holds the secret and names the room it speaks for. It grants nothing else:
//! chat-delivery ends the rings of THAT room, and only when the room is bound to a group call.
//! It rides the mesh (`CHAT_DELIVERY_URL`, `http://mesh:3010`) like every service-to-service call.
//!
//! BEST EFFORT, AND SAID SO. One attempt, no retry, no timer: a lost statement leaves the rings to
//! their own window, exactly as before this existed, and logs an error naming the room.

use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
use serde::Serialize;
use tracing::{debug, error, info, warn};

/// What the token says: which room, and for what. `purpose` keeps a room token (same secret, same
/// `room_id` claim) from ever being accepted as this statement.
#[derive(Serialize)]
pub(crate) struct RoomEmptyClaims {
    pub(crate) room_id: String,
    pub(crate) purpose: &'static str,
    pub(crate) exp: usize,
}

/// The `purpose` claim of the room-empty statement. chat-delivery checks the same string.
pub(crate) const ROOM_EMPTY_PURPOSE: &str = "room-empty";

/// How long the token lives: the statement is made at once, this only bounds a captured one.
const TOKEN_TTL_SECS: u64 = 60;

/// How long one statement may take before it is given up and logged.
const REQUEST_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(5);

/// Where the statement goes, built once at boot.
pub(crate) struct RoomEndSink {
    base_url: String,
    client: reqwest::Client,
}

impl RoomEndSink {
    /// `None` when `raw` (the `CHAT_DELIVERY_URL` variable) is unset or blank: the statement is then
    /// not made, and the boot says so once.
    pub(crate) fn from_env(raw: Option<String>) -> Option<Self> {
        let base = raw.map(|v| v.trim().trim_end_matches('/').to_string())?;
        if base.is_empty() {
            return None;
        }
        match reqwest::Client::builder().timeout(REQUEST_TIMEOUT).build() {
            Ok(client) => Some(Self {
                base_url: base,
                client,
            }),
            Err(e) => {
                error!("[call] room-empty sink NOT built ({e}) - an emptied group room will not be stated");
                None
            }
        }
    }

    /// The URL of the statement for `room_id` (a UUID, but encoded anyway: it is a path segment).
    pub(crate) fn url_for(&self, room_id: &str) -> String {
        let seg: String = room_id
            .chars()
            .map(|c| {
                if c.is_ascii_alphanumeric() || c == '-' || c == '_' {
                    c.to_string()
                } else {
                    format!("%{:02X}", c as u32 & 0xFF)
                }
            })
            .collect();
        format!("{}/api/internal/calls/{}/room-empty", self.base_url, seg)
    }

    /// Makes the statement. Never panics, never retries; every outcome is a log line.
    pub(crate) async fn state_room_empty(&self, room_id: &str, secret: &str) {
        debug!("[call] room-empty statement for room={room_id}");
        let Some(token) = sign_room_empty(room_id, secret) else {
            error!("[call] room-empty NOT stated room={room_id}: the token could not be signed");
            return;
        };
        match self
            .client
            .post(self.url_for(room_id))
            .bearer_auth(token)
            .send()
            .await
        {
            Ok(resp) if resp.status().is_success() => {
                info!(
                    "[call] room-empty stated room={room_id} status={}",
                    resp.status().as_u16()
                );
            }
            Ok(resp) => {
                warn!(
                    "[call] room-empty REFUSED room={room_id} status={} - the rings run to their window",
                    resp.status().as_u16()
                );
            }
            Err(e) => {
                error!(
                    "[call] room-empty NOT delivered room={room_id}: {e} - the rings run to their window"
                );
            }
        }
    }
}

/// The signed statement for `room_id`, or `None` when the clock or the key refuses.
pub(crate) fn sign_room_empty(room_id: &str, secret: &str) -> Option<String> {
    let exp = std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .ok()
        .map(|d| (d.as_secs() + TOKEN_TTL_SECS) as usize)?;
    let claims = RoomEmptyClaims {
        room_id: room_id.to_string(),
        purpose: ROOM_EMPTY_PURPOSE,
        exp,
    };
    EncodingKey::from_secret(secret.as_bytes())
        .and_then(|key| encode(&Header::new(Algorithm::HS256), &claims, &key))
        .ok()
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{decode, DecodingKey, Validation};

    #[test]
    fn an_unset_or_blank_url_states_nothing() {
        assert!(RoomEndSink::from_env(None).is_none());
        assert!(RoomEndSink::from_env(Some("  ".to_string())).is_none());
    }

    #[test]
    fn the_url_names_the_room_once_whatever_the_base_ends_with() {
        let sink = RoomEndSink::from_env(Some(" http://mesh:3010/ ".to_string())).unwrap();
        assert_eq!(
            sink.url_for("0a1b-2c"),
            "http://mesh:3010/api/internal/calls/0a1b-2c/room-empty"
        );
        assert!(sink.url_for("a/b").contains("a%2Fb"));
    }

    #[test]
    fn the_statement_is_signed_with_the_room_secret_for_one_room_and_one_purpose() {
        let token = sign_room_empty("room-1", "s3cret").unwrap();
        let mut v = Validation::new(Algorithm::HS256);
        v.set_required_spec_claims(&["exp"]);
        let data =
            decode::<serde_json::Value>(&token, &DecodingKey::from_secret(b"s3cret").unwrap(), &v)
                .expect("verifies under the room secret");
        assert_eq!(data.claims["room_id"], "room-1");
        assert_eq!(data.claims["purpose"], ROOM_EMPTY_PURPOSE);
        assert!(decode::<serde_json::Value>(
            &token,
            &DecodingKey::from_secret(b"other").unwrap(),
            &v
        )
        .is_err());
    }
}
