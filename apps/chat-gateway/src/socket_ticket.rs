//! The single-use socket ticket: a credential for ONE WebSocket upgrade that never puts the account's
//! access token in a URL (docs/wiki/services/socket-ticket.md).
//!
//! core-service mints it (`POST /api/auth/socket-ticket`, authenticated) as a short JWT signed with the
//! SAME issuer key as an access token, carrying `type: "ws_ticket"`, a `jti`, the `dev` (device id) and
//! the `sock` (`ws`) it is bound to. The claim is NOT named `aud`: the JWT library would then demand an
//! expected audience of every verifier. Because its `type` is not `access`, every access-token verifier of
//! the estate refuses it by the allowlist: a stolen ticket opens this one upgrade and nothing else.
//!
//! SINGLE USE COMES FROM DURABLE STATE, NOT FROM A CLOCK: redeeming writes the `jti` into Redis with
//! `SET NX` and a second redemption finds it there. The expiry is only a CEILING on how long a minted
//! ticket may wait unused; a clock that is wrong makes a ticket live longer or die earlier, never
//! reusable, because the ledger entry outlives the ticket by more than the verifier's leeway.

use crate::access_token::{AccessKeys, TokenRejection};
use serde::Deserialize;

/// The `type` claim of a socket ticket.
pub const TICKET_KIND: &str = "ws_ticket";
/// The audience of a ticket for `/api/ws`.
pub const AUDIENCE_WS: &str = "ws";
/// Seconds a redeemed `jti` stays in the ledger: past the ticket's life plus the 60 s leeway of
/// [`AccessKeys::decode_signed`], so a replay is refused for as long as the signature still verifies.
const LEDGER_TTL_SECS: u64 = 180;

/// What a ticket says.
#[derive(Debug, Deserialize)]
pub struct TicketClaims {
    pub sub: String,
    pub exp: usize,
    #[serde(default, rename = "type")]
    pub kind: Option<String>,
    #[serde(default)]
    pub jti: Option<String>,
    #[serde(default)]
    pub dev: Option<String>,
    #[serde(default)]
    pub sock: Option<String>,
}

/// Why a ticket opened nothing. The text of a variant never carries the ticket.
#[derive(Debug)]
pub enum TicketRefusal {
    /// Bad signature, algorithm, shape or window: the verifier's refusal.
    Invalid,
    /// A valid token that is not a ticket (an access token in the ticket slot).
    NotATicket,
    /// Past its `exp`, with NO leeway: a ticket has no reason to outlive its ceiling.
    Expired,
    /// Minted for another socket.
    WrongAudience,
    /// Minted for another device than the upgrade names.
    WrongDevice,
    /// Already redeemed.
    Replayed,
    /// The ledger could not be reached: single use cannot be proven, so the upgrade is refused.
    LedgerDown,
}

/// The place single use is recorded. Redis in production, a map in a test.
pub trait TicketLedger {
    /// Records `jti` and answers whether it was NEW. `Err` when the ledger cannot answer.
    fn first_use(
        &self,
        jti: &str,
        ttl_secs: u64,
    ) -> impl std::future::Future<Output = Result<bool, String>> + Send;
}

impl TicketLedger for redis::Client {
    async fn first_use(&self, jti: &str, ttl_secs: u64) -> Result<bool, String> {
        let mut con = self
            .get_multiplexed_async_connection()
            .await
            .map_err(|e| e.to_string())?;
        // SET key 1 NX EX ttl: nil when the key exists, so "OK" is exactly "first redemption".
        let reply: Option<String> = redis::cmd("SET")
            .arg(format!("canari:ws-ticket:{jti}"))
            .arg(1)
            .arg("NX")
            .arg("EX")
            .arg(ttl_secs)
            .query_async(&mut con)
            .await
            .map_err(|e| e.to_string())?;
        Ok(reply.is_some())
    }
}

/// Redeems `ticket` for an upgrade of `device_id`: verifies it, checks what it is bound to, then
/// spends it. Returns the account id it names. The order is deliberate: a ticket is spent only when
/// everything else already holds, so a wrong-device attempt does not burn the owner's ticket.
pub async fn redeem(
    ticket: &str,
    keys: &AccessKeys,
    device_id: &str,
    now: u64,
    ledger: &impl TicketLedger,
) -> Result<String, TicketRefusal> {
    tracing::debug!("[ws-ticket] redeem for device {device_id}");
    let claims = match keys.decode_signed::<TicketClaims>(ticket, now, |c| c.exp) {
        Ok(c) => c,
        Err(TokenRejection::Invalid(e)) => {
            tracing::debug!("[ws-ticket] refused: {e}");
            return Err(TicketRefusal::Invalid);
        }
        Err(other) => {
            tracing::debug!("[ws-ticket] refused: {other:?}");
            return Err(TicketRefusal::Invalid);
        }
    };
    if claims.kind.as_deref() != Some(TICKET_KIND) {
        tracing::warn!("[ws-ticket] refused: a token of another kind in the ticket slot");
        return Err(TicketRefusal::NotATicket);
    }
    if (claims.exp as u64) < now {
        tracing::debug!("[ws-ticket] refused: expired");
        return Err(TicketRefusal::Expired);
    }
    if claims.sock.as_deref() != Some(AUDIENCE_WS) {
        tracing::warn!("[ws-ticket] refused: minted for another socket");
        return Err(TicketRefusal::WrongAudience);
    }
    if claims.dev.as_deref() != Some(device_id) {
        tracing::warn!("[ws-ticket] refused: minted for another device");
        return Err(TicketRefusal::WrongDevice);
    }
    let Some(jti) = claims.jti.as_deref().filter(|j| !j.is_empty()) else {
        tracing::warn!("[ws-ticket] refused: no jti, single use cannot be recorded");
        return Err(TicketRefusal::Invalid);
    };
    match ledger.first_use(jti, LEDGER_TTL_SECS).await {
        Ok(true) => Ok(claims.sub),
        Ok(false) => {
            tracing::warn!("[ws-ticket] refused: already redeemed");
            Err(TicketRefusal::Replayed)
        }
        Err(e) => {
            tracing::error!("[ws-ticket] ledger unreachable, upgrade refused (fails closed): {e}");
            Err(TicketRefusal::LedgerDown)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{Algorithm, EncodingKey, Header, encode};
    use serde::Serialize;
    use std::collections::HashSet;
    use std::sync::Mutex;

    const SECRET: &str = "test-secret";
    const NOW: u64 = 1_800_000_000;

    #[derive(Serialize)]
    struct Body<'a> {
        sub: &'a str,
        exp: usize,
        #[serde(rename = "type")]
        kind: &'a str,
        jti: &'a str,
        dev: &'a str,
        sock: &'a str,
    }

    fn ticket_with(kind: &str, exp: u64, dev: &str, sock: &str, jti: &str, sub: &str) -> String {
        encode(
            &Header::new(Algorithm::HS256),
            &Body {
                sub,
                exp: exp as usize,
                kind,
                jti,
                dev,
                sock,
            },
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    fn ticket(exp: u64, dev: &str, jti: &str) -> String {
        ticket_with(TICKET_KIND, exp, dev, AUDIENCE_WS, jti, "user-1")
    }

    #[derive(Default)]
    struct MemLedger {
        seen: Mutex<HashSet<String>>,
        down: bool,
    }

    impl TicketLedger for MemLedger {
        async fn first_use(&self, jti: &str, _ttl: u64) -> Result<bool, String> {
            if self.down {
                return Err("down".into());
            }
            Ok(self.seen.lock().unwrap().insert(jti.to_string()))
        }
    }

    fn keys() -> AccessKeys {
        AccessKeys::legacy_for_tests(SECRET)
    }

    #[tokio::test]
    async fn a_ticket_is_redeemed_once_and_names_its_account() {
        let ledger = MemLedger::default();
        let t = ticket(NOW + 30, "dev-a", "j1");
        let first = redeem(&t, &keys(), "dev-a", NOW, &ledger).await;
        assert_eq!(first.unwrap(), "user-1");
        let second = redeem(&t, &keys(), "dev-a", NOW, &ledger).await;
        assert!(matches!(second, Err(TicketRefusal::Replayed)));
    }

    #[tokio::test]
    async fn an_expired_ticket_is_refused_with_no_leeway() {
        let ledger = MemLedger::default();
        // 10 s past exp: inside the 60 s leeway of an access token, outside a ticket's.
        let t = ticket(NOW - 10, "dev-a", "j2");
        let r = redeem(&t, &keys(), "dev-a", NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::Expired)));
        assert!(
            ledger.seen.lock().unwrap().is_empty(),
            "an expired ticket is not spent"
        );
    }

    #[tokio::test]
    async fn a_ticket_is_bound_to_its_device_and_a_wrong_try_does_not_spend_it() {
        let ledger = MemLedger::default();
        let t = ticket(NOW + 30, "dev-a", "j3");
        let wrong = redeem(&t, &keys(), "dev-b", NOW, &ledger).await;
        assert!(matches!(wrong, Err(TicketRefusal::WrongDevice)));
        // The owner's own upgrade still works: the thief's attempt burned nothing.
        assert!(redeem(&t, &keys(), "dev-a", NOW, &ledger).await.is_ok());
    }

    #[tokio::test]
    async fn a_ticket_names_its_own_account_never_another() {
        let ledger = MemLedger::default();
        let t = ticket_with(TICKET_KIND, NOW + 30, "dev-a", AUDIENCE_WS, "j4", "user-2");
        assert_eq!(
            redeem(&t, &keys(), "dev-a", NOW, &ledger).await.unwrap(),
            "user-2"
        );
    }

    #[tokio::test]
    async fn another_socket_audience_is_refused() {
        let ledger = MemLedger::default();
        let t = ticket_with(TICKET_KIND, NOW + 30, "dev-a", "call", "j5", "user-1");
        let r = redeem(&t, &keys(), "dev-a", NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::WrongAudience)));
    }

    #[tokio::test]
    async fn an_access_token_is_no_ticket() {
        let ledger = MemLedger::default();
        let t = ticket_with("access", NOW + 30, "dev-a", AUDIENCE_WS, "j6", "user-1");
        let r = redeem(&t, &keys(), "dev-a", NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::NotATicket)));
    }

    #[tokio::test]
    async fn a_ledger_that_cannot_answer_refuses_the_upgrade() {
        let ledger = MemLedger {
            down: true,
            ..Default::default()
        };
        let t = ticket(NOW + 30, "dev-a", "j7");
        let r = redeem(&t, &keys(), "dev-a", NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::LedgerDown)));
    }

    #[tokio::test]
    async fn garbage_is_invalid() {
        let r = redeem("not.a.jwt", &keys(), "dev-a", NOW, &MemLedger::default()).await;
        assert!(matches!(r, Err(TicketRefusal::Invalid)));
    }

    /// Every log statement of the ticket's path (this module and the handler that calls it) names
    /// neither the ticket nor a claim: only device ids, accounts' absence and reasons are printed.
    #[test]
    fn no_log_line_can_carry_a_ticket() {
        let sources = [
            include_str!("socket_ticket.rs"),
            include_str!("handlers.rs"),
        ];
        for src in sources {
            let production = src.split("#[cfg(test)]").next().unwrap();
            for stmt in production.split(';') {
                let Some(at) = stmt.find("tracing::") else {
                    continue;
                };
                let stmt = &stmt[at..];
                if !stmt.contains("ticket") {
                    continue;
                }
                // Drop the literal text, keep what is interpolated or passed as an argument.
                let mut code = String::new();
                let mut in_str = false;
                let mut prev = ' ';
                for c in stmt.chars() {
                    if c == '"' && prev != '\\' {
                        in_str = !in_str;
                    } else if !in_str {
                        code.push(c);
                    }
                    prev = c;
                }
                let inline: Vec<&str> = stmt.split('{').skip(1).collect();
                for cap in inline {
                    let name = cap.split(['}', ':']).next().unwrap();
                    assert!(
                        !name.contains("ticket") && !name.contains("claims"),
                        "a log line interpolates {name}: {stmt}"
                    );
                }
                let words: Vec<&str> = code
                    .split(|c: char| !c.is_alphanumeric() && c != '_')
                    .collect();
                assert!(
                    !words.contains(&"ticket") && !words.contains(&"claims"),
                    "a log line passes the ticket: {stmt}"
                );
            }
        }
    }
}
