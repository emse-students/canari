//! The single-use socket ticket of the call socket (`/api/call`): a credential for ONE WebSocket
//! upgrade that never puts the account's access token in a URL (docs/wiki/services/socket-ticket.md).
//!
//! core-service mints it (`POST /api/auth/socket-ticket {"sock":"call"}`, authenticated) as a short JWT
//! signed with the SAME issuer key as an access token, carrying `type: "ws_ticket"`, a `jti` and
//! `sock: "call"`. The call socket has no device id, so the ticket carries no `dev`: it is bound to the
//! account and to this socket. This file mirrors `apps/chat-gateway/src/socket_ticket.rs` (the two
//! crates share no code); a ticket minted for the chat socket or the mail relay is refused here by its
//! `sock`, BEFORE it is spent.
//!
//! SINGLE USE COMES FROM DURABLE STATE, NOT FROM A CLOCK: redeeming writes the `jti` into Redis with
//! `SET NX` and a second redemption finds it there. The expiry is only a CEILING on how long a minted
//! ticket may wait unused, checked strictly (no leeway). The ledger is this service's OWN key family,
//! `canari:call-ticket:<jti>`, so it never shares a namespace with the gateway's.

use crate::access_token::{AccessKeys, TokenRejection};
use serde::Deserialize;

/// The `type` claim of a socket ticket.
pub const TICKET_KIND: &str = "ws_ticket";
/// The `sock` of a ticket for `/api/call`.
pub const AUDIENCE_CALL: &str = "call";
/// Seconds a redeemed `jti` stays in the ledger BEYOND the ticket's own remaining life (`exp - now` on
/// THIS process's clock): the entry therefore outlives the ticket whatever the skew with the minter.
const LEDGER_MARGIN_SECS: u64 = 180;
/// Seconds a day's counter is kept: 40 days, long enough to read a month and the week around it.
const COUNTER_TTL_SECS: u64 = 40 * 24 * 3600;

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
#[derive(Debug, PartialEq, Eq)]
pub enum TicketRefusal {
    /// Bad signature, algorithm, shape or window: the verifier's refusal.
    Invalid,
    /// A valid token that is not a ticket (an access token in the ticket slot).
    NotATicket,
    /// Past its `exp`, with NO leeway.
    Expired,
    /// Minted for another socket, or carrying a device this socket never binds.
    WrongAudience,
    /// Already redeemed.
    Replayed,
    /// The ledger could not be reached: single use cannot be proven, so the upgrade is refused.
    LedgerDown,
}

/// The place single use is recorded. Redis in production, a set in a test.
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
            .arg(format!("canari:call-ticket:{jti}"))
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

/// Redeems `ticket` for an upgrade of `/api/call`: verifies it, checks what it is bound to, then spends
/// it. Returns the account id it names. A ticket is spent only when everything else already holds, so a
/// wrong-socket attempt does not burn the owner's ticket.
pub async fn redeem(
    ticket: &str,
    keys: &AccessKeys,
    now: u64,
    ledger: &impl TicketLedger,
) -> Result<String, TicketRefusal> {
    tracing::debug!("[call-ticket] redeem");
    let claims = match keys.decode_signed::<TicketClaims>(ticket, now, |c| c.exp) {
        Ok(c) => c,
        Err(TokenRejection::Invalid(e)) => {
            tracing::debug!("[call-ticket] refused: {e}");
            return Err(TicketRefusal::Invalid);
        }
        Err(other) => {
            tracing::debug!("[call-ticket] refused: {other:?}");
            return Err(TicketRefusal::Invalid);
        }
    };
    if claims.kind.as_deref() != Some(TICKET_KIND) {
        tracing::warn!("[call-ticket] refused: a token of another kind in the ticket slot");
        return Err(TicketRefusal::NotATicket);
    }
    if (claims.exp as u64) < now {
        tracing::debug!("[call-ticket] refused: expired");
        return Err(TicketRefusal::Expired);
    }
    if claims.sock.as_deref() != Some(AUDIENCE_CALL) || claims.dev.is_some() {
        tracing::warn!("[call-ticket] refused: minted for another socket");
        return Err(TicketRefusal::WrongAudience);
    }
    let Some(jti) = claims.jti.as_deref().filter(|j| !j.is_empty()) else {
        tracing::warn!("[call-ticket] refused: no jti, single use cannot be recorded");
        return Err(TicketRefusal::Invalid);
    };
    // The entry must outlive the ticket on THIS clock: a fixed ttl would let a clock running behind
    // the minter's by more than the margin see the key expire while the ticket still passes `exp`.
    let ttl = (claims.exp as u64)
        .saturating_sub(now)
        .saturating_add(LEDGER_MARGIN_SECS);
    match ledger.first_use(jti, ttl).await {
        Ok(true) => Ok(claims.sub),
        Ok(false) => {
            tracing::warn!("[call-ticket] refused: already redeemed");
            Err(TicketRefusal::Replayed)
        }
        Err(e) => {
            tracing::error!(
                "[call-ticket] ledger unreachable, upgrade refused (fails closed): {e}"
            );
            Err(TicketRefusal::LedgerDown)
        }
    }
}

/// How the socket presented itself, for the count that decides when the query path may be refused.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CredentialKind {
    Ticket,
    QueryToken,
    Cookie,
}

impl CredentialKind {
    /// The label of the counter key.
    pub fn label(self) -> &'static str {
        match self {
            CredentialKind::Ticket => "ticket",
            CredentialKind::QueryToken => "query_token",
            CredentialKind::Cookie => "cookie",
        }
    }
}

/// The credential an upgrade is decided on. A ticket is read FIRST and ALONE: a ticket that is present
/// and bad is a 401, never a reason to try the token beside it (a fall-through would make the ticket
/// a second door and hide a broken mint).
#[derive(Debug, PartialEq, Eq)]
pub enum SocketCredential {
    Ticket(String),
    Token(String, CredentialKind),
}

/// Chooses the credential of an upgrade: `ticket` wins, then the cookie, then the query token.
pub fn choose_credential(
    ticket: Option<&str>,
    cookie: Option<String>,
    query_token: Option<&str>,
) -> Option<SocketCredential> {
    if let Some(t) = ticket {
        return Some(SocketCredential::Ticket(t.to_string()));
    }
    if let Some(c) = cookie {
        return Some(SocketCredential::Token(c, CredentialKind::Cookie));
    }
    query_token.map(|t| SocketCredential::Token(t.to_string(), CredentialKind::QueryToken))
}

/// The UTC date `YYYY-MM-DD` of a unix time (the civil-from-days algorithm, so no date crate is needed).
fn utc_day(now: u64) -> String {
    let z = (now / 86_400) as i64 + 719_468;
    let era = z.div_euclid(146_097);
    let doe = z.rem_euclid(146_097);
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    let year = yoe + era * 400 + i64::from(month <= 2);
    format!("{year:04}-{month:02}-{day:02}")
}

/// The counter key of `kind` on the UTC day of `now`. The call socket counts under its OWN key family,
/// so it never inflates the adoption number of `/api/ws` or of the mail relay.
pub fn counter_key(kind: CredentialKind, now: u64) -> String {
    format!("canari:call-credential:{}:{}", kind.label(), utc_day(now))
}

/// Counts one upgrade by credential kind, best effort: a failure logs and never blocks the socket.
/// The count is anonymous (no account) and is what the dated refusal of the call socket's query token
/// reads (docs/wiki/legacy-compatibility.md).
pub async fn count_credential(client: &redis::Client, kind: CredentialKind, now: u64) {
    let key = counter_key(kind, now);
    let mut con = match client.get_multiplexed_async_connection().await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("[call-ticket] credential count lost, no Redis connection: {e}");
            return;
        }
    };
    let counted: Result<(), redis::RedisError> = redis::pipe()
        .cmd("INCR")
        .arg(&key)
        .ignore()
        .cmd("EXPIRE")
        .arg(&key)
        .arg(COUNTER_TTL_SECS)
        .ignore()
        .query_async(&mut con)
        .await;
    if let Err(e) = counted {
        tracing::warn!("[call-ticket] credential count lost: {e}");
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use jsonwebtoken::{encode, Algorithm, EncodingKey, Header};
    use std::collections::HashSet;
    use std::sync::Mutex;

    const SECRET: &str = "test-secret";
    const NOW: u64 = 1_800_000_000;

    fn sign(body: serde_json::Value) -> String {
        encode(
            &Header::new(Algorithm::HS256),
            &body,
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    fn ticket_for(kind: &str, sock: &str, jti: &str, exp: u64) -> String {
        sign(serde_json::json!({
            "sub": "user-1", "exp": exp, "type": kind, "jti": jti, "sock": sock
        }))
    }

    fn call_ticket(jti: &str) -> String {
        ticket_for(TICKET_KIND, AUDIENCE_CALL, jti, NOW + 30)
    }

    #[derive(Default)]
    struct MemLedger {
        seen: Mutex<HashSet<String>>,
        ttls: Mutex<Vec<u64>>,
        down: bool,
    }

    impl TicketLedger for MemLedger {
        async fn first_use(&self, jti: &str, ttl: u64) -> Result<bool, String> {
            if self.down {
                return Err("down".into());
            }
            self.ttls.lock().unwrap().push(ttl);
            Ok(self.seen.lock().unwrap().insert(jti.to_string()))
        }
    }

    fn keys() -> AccessKeys {
        AccessKeys::legacy_for_tests(SECRET)
    }

    #[tokio::test]
    async fn a_call_ticket_is_redeemed_once_and_names_its_account() {
        let ledger = MemLedger::default();
        let t = call_ticket("c1");
        assert_eq!(redeem(&t, &keys(), NOW, &ledger).await.unwrap(), "user-1");
        assert_eq!(
            redeem(&t, &keys(), NOW, &ledger).await,
            Err(TicketRefusal::Replayed)
        );
    }

    /// The single-use guarantee: the ledger entry outlives the ticket on this process's clock, so a
    /// clock behind the minter's (a ticket that still looks valid for longer) cannot see the key
    /// expire before the ticket does.
    #[tokio::test]
    async fn the_ledger_entry_outlives_the_ticket_whatever_the_clock_skew() {
        let ledger = MemLedger::default();
        let on_time = ticket_for(TICKET_KIND, AUDIENCE_CALL, "t1", NOW + 30);
        let behind = ticket_for(TICKET_KIND, AUDIENCE_CALL, "t2", NOW + 900);
        redeem(&on_time, &keys(), NOW, &ledger).await.unwrap();
        redeem(&behind, &keys(), NOW, &ledger).await.unwrap();
        assert_eq!(
            *ledger.ttls.lock().unwrap(),
            vec![30 + LEDGER_MARGIN_SECS, 900 + LEDGER_MARGIN_SECS]
        );
    }

    /// The production path: a ticket signed ES256 as core-service's `signSocketTicket` writes it
    /// (`libs/contracts/call-socket-ticket-es256.json`), redeemed once and only for the call socket.
    #[tokio::test]
    async fn an_es256_call_ticket_of_the_contract_redeems_once() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../libs/contracts/call-socket-ticket-es256.json"
        );
        let v: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).unwrap()).unwrap();
        let keys = AccessKeys::parse(
            Some(v["publicKeySpkiDerBase64"].as_str().unwrap()),
            SECRET,
            None,
            false,
            NOW,
        )
        .unwrap();
        let token = v["ticket"].as_str().unwrap();
        let at = v["expiresAt"].as_u64().unwrap() - 10;
        let ledger = MemLedger::default();
        assert_eq!(
            redeem(token, &keys, at, &ledger).await.unwrap(),
            v["subject"].as_str().unwrap()
        );
        assert_eq!(
            redeem(token, &keys, at, &ledger).await,
            Err(TicketRefusal::Replayed)
        );
        // Signed under the same key, a tampered body is refused: the signature is really checked.
        let mut parts: Vec<&str> = token.split('.').collect();
        parts[2] = "AAAA";
        assert_eq!(
            redeem(&parts.join("."), &keys, at, &MemLedger::default()).await,
            Err(TicketRefusal::Invalid)
        );
    }

    #[tokio::test]
    async fn an_expired_ticket_is_refused_with_no_leeway_and_not_spent() {
        let ledger = MemLedger::default();
        // 10 s past exp: inside an access token's 60 s leeway, outside a ticket's.
        let t = ticket_for(TICKET_KIND, AUDIENCE_CALL, "c2", NOW - 10);
        assert_eq!(
            redeem(&t, &keys(), NOW, &ledger).await,
            Err(TicketRefusal::Expired)
        );
        assert!(ledger.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_chat_or_mail_ticket_opens_no_call_socket_and_is_not_burnt() {
        let ledger = MemLedger::default();
        for sock in ["ws", "mail"] {
            let t = ticket_for(TICKET_KIND, sock, "c3", NOW + 30);
            assert_eq!(
                redeem(&t, &keys(), NOW, &ledger).await,
                Err(TicketRefusal::WrongAudience),
                "a {sock} ticket must not open /api/call"
            );
        }
        assert!(ledger.seen.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_ticket_that_names_a_device_is_no_call_ticket() {
        let t = sign(serde_json::json!({
            "sub": "user-1", "exp": NOW + 30, "type": TICKET_KIND, "jti": "c4",
            "sock": AUDIENCE_CALL, "dev": "dev-a"
        }));
        assert_eq!(
            redeem(&t, &keys(), NOW, &MemLedger::default()).await,
            Err(TicketRefusal::WrongAudience)
        );
    }

    #[tokio::test]
    async fn an_access_token_is_no_ticket() {
        let t = ticket_for("access", AUDIENCE_CALL, "c5", NOW + 30);
        assert_eq!(
            redeem(&t, &keys(), NOW, &MemLedger::default()).await,
            Err(TicketRefusal::NotATicket)
        );
    }

    #[tokio::test]
    async fn a_ledger_that_cannot_answer_refuses_the_upgrade() {
        let ledger = MemLedger {
            down: true,
            ..Default::default()
        };
        assert_eq!(
            redeem(&call_ticket("c6"), &keys(), NOW, &ledger).await,
            Err(TicketRefusal::LedgerDown)
        );
    }

    #[tokio::test]
    async fn garbage_and_a_missing_jti_are_invalid() {
        let ledger = MemLedger::default();
        assert_eq!(
            redeem("not.a.jwt", &keys(), NOW, &ledger).await,
            Err(TicketRefusal::Invalid)
        );
        let t = sign(serde_json::json!({
            "sub": "user-1", "exp": NOW + 30, "type": TICKET_KIND, "sock": AUDIENCE_CALL
        }));
        assert_eq!(
            redeem(&t, &keys(), NOW, &ledger).await,
            Err(TicketRefusal::Invalid)
        );
    }

    #[test]
    fn a_ticket_wins_alone_and_never_falls_through_to_the_token_beside_it() {
        let chosen = choose_credential(Some("bad"), Some("cookie".into()), Some("query"));
        assert_eq!(chosen, Some(SocketCredential::Ticket("bad".into())));
        assert_eq!(
            choose_credential(None, Some("c".into()), Some("q")),
            Some(SocketCredential::Token("c".into(), CredentialKind::Cookie))
        );
        assert_eq!(
            choose_credential(None, None, Some("q")),
            Some(SocketCredential::Token(
                "q".into(),
                CredentialKind::QueryToken
            ))
        );
        assert_eq!(choose_credential(None, None, None), None);
    }

    #[test]
    fn the_counter_key_names_the_kind_and_the_utc_day() {
        // 2026-12-26T23:59:59Z and the next second.
        assert_eq!(
            counter_key(CredentialKind::Ticket, 1_798_329_599),
            "canari:call-credential:ticket:2026-12-26"
        );
        assert_eq!(
            counter_key(CredentialKind::QueryToken, 1_798_329_600),
            "canari:call-credential:query_token:2026-12-27"
        );
        // A leap day, to pin the calendar arithmetic.
        assert_eq!(utc_day(1_709_164_800), "2024-02-29");
    }

    /// No log line of the ticket's path interpolates or passes the ticket or its claims.
    #[test]
    fn no_log_line_can_carry_a_ticket() {
        let src = include_str!("socket_ticket.rs");
        let production = src.split("#[cfg(test)]").next().unwrap();
        for stmt in production.split(';') {
            let Some(at) = stmt.find("tracing::") else {
                continue;
            };
            let stmt = &stmt[at..];
            for cap in stmt.split('{').skip(1) {
                let name = cap.split(['}', ':']).next().unwrap();
                assert!(
                    !name.contains("ticket") && !name.contains("claims"),
                    "a log line interpolates {name}: {stmt}"
                );
            }
        }
    }
}
