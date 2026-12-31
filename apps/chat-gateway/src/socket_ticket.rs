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
//! reusable, because the ledger entry (180 s) outlives the ticket's whole 30 s life with a wide margin
//! and the expiry is checked strictly (no leeway) here.

use crate::access_token::{AccessKeys, TokenRejection};
use serde::Deserialize;

/// The `type` claim of a socket ticket.
pub const TICKET_KIND: &str = "ws_ticket";
/// The audience of a ticket for `/api/ws`.
pub const AUDIENCE_WS: &str = "ws";
/// The audience of a ticket for `/api/mail/relay`: bound to the account only (that socket has no device id).
pub const AUDIENCE_MAIL: &str = "mail";
/// Seconds a redeemed `jti` stays in the ledger BEYOND the ticket's own remaining life (`exp - now` on
/// THIS process's clock). The expiry is checked strictly in [`redeem`] (the verifier's 60 s leeway does
/// not apply to a ticket), so the entry outlives the ticket whatever the skew with the minter.
const LEDGER_MARGIN_SECS: u64 = 180;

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

/// Redeems `ticket` for an upgrade of the socket `audience` (and of `device_id` when that socket
/// names one; the mail relay passes `None` and its ticket must carry none): verifies it, checks what
/// it is bound to, then spends it. Returns the account id it names. The order is deliberate: a ticket
/// is spent only when everything else already holds, so a wrong-socket or wrong-device attempt does
/// not burn the owner's ticket.
pub async fn redeem(
    ticket: &str,
    keys: &AccessKeys,
    audience: &str,
    device_id: Option<&str>,
    now: u64,
    ledger: &impl TicketLedger,
) -> Result<String, TicketRefusal> {
    // `{:?}` escapes a newline or a control character the client put in `?device_id=`.
    tracing::debug!("[ws-ticket] redeem for socket {audience} device {device_id:?}");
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
    if claims.sock.as_deref() != Some(audience) {
        tracing::warn!("[ws-ticket] refused: minted for another socket");
        return Err(TicketRefusal::WrongAudience);
    }
    if claims.dev.as_deref() != device_id {
        tracing::warn!("[ws-ticket] refused: minted for another device");
        return Err(TicketRefusal::WrongDevice);
    }
    let Some(jti) = claims.jti.as_deref().filter(|j| !j.is_empty()) else {
        tracing::warn!("[ws-ticket] refused: no jti, single use cannot be recorded");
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
            tracing::warn!("[ws-ticket] refused: already redeemed");
            Err(TicketRefusal::Replayed)
        }
        Err(e) => {
            tracing::error!("[ws-ticket] ledger unreachable, upgrade refused (fails closed): {e}");
            Err(TicketRefusal::LedgerDown)
        }
    }
}

/// How the socket presented itself (counted per day; the query token is refused since 2026-12-31).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CredentialKind {
    Ticket,
    Cookie,
    /// A CanaQuiz guest pass in `?token=` on `/api/ws`: the one query credential still read.
    GuestQuery,
}

impl CredentialKind {
    /// The label of the counter key.
    pub fn label(self) -> &'static str {
        match self {
            CredentialKind::Ticket => "ticket",
            CredentialKind::Cookie => "cookie",
            CredentialKind::GuestQuery => "guest_query",
        }
    }
}

/// The credential an upgrade is decided on. A ticket is read FIRST and ALONE: a ticket that is
/// present and bad is a 401, never a reason to try the token beside it (a fall-through would make the
/// ticket a second door and hide a broken mint).
#[derive(Debug, PartialEq, Eq)]
pub enum SocketCredential {
    Ticket(String),
    Token(String, CredentialKind),
}

/// Chooses the credential of an upgrade: `ticket` wins, then the cookie. A `?token=` is no credential
/// at all (refused since 2026-12-31): the caller answers a 401 and logs it, see `legacy-compatibility`.
pub fn choose_credential(ticket: Option<&str>, cookie: Option<String>) -> Option<SocketCredential> {
    if let Some(t) = ticket {
        return Some(SocketCredential::Ticket(t.to_string()));
    }
    cookie.map(|c| SocketCredential::Token(c, CredentialKind::Cookie))
}

/// Seconds a day's counter is kept: 40 days, long enough to read a month and the week around it.
const COUNTER_TTL_SECS: u64 = 40 * 24 * 3600;

/// The counter key of `kind` on the UTC day of `now`, for the socket `audience` (`ws` or `mail`). The
/// relay counts under its OWN key: its upgrades must never inflate the adoption of tickets on `/api/ws`,
/// the number the dated refusal of that route's query token is decided on.
pub fn counter_key(audience: &str, kind: CredentialKind, now: u64) -> String {
    let family = if audience == AUDIENCE_MAIL {
        "mail-credential"
    } else {
        "ws-credential"
    };
    let day = chrono::DateTime::from_timestamp(now as i64, 0)
        .map(|d| d.format("%Y-%m-%d").to_string())
        .unwrap_or_else(|| "unknown".to_string());
    format!("canari:{family}:{}:{day}", kind.label())
}

/// Counts one upgrade by credential kind, best effort: a failure logs and never blocks the socket.
/// The count is anonymous (no account, no device) and is what the dated query-token refusal reads
/// ([legacy-compatibility](docs/wiki/legacy-compatibility.md)).
pub async fn count_credential(
    client: &redis::Client,
    audience: &str,
    kind: CredentialKind,
    now: u64,
) {
    let key = counter_key(audience, kind, now);
    let mut con = match client.get_multiplexed_async_connection().await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("[ws-ticket] credential count lost, no Redis connection: {e}");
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
        tracing::warn!("[ws-ticket] credential count lost: {e}");
    }
}

/// Test support: a writer that keeps what a scoped `tracing` subscriber prints, so a test can assert a
/// log line. The guard restores the previous subscriber when dropped (current-thread runtimes only).
#[cfg(test)]
pub(crate) fn capture_logs() -> (
    tracing::subscriber::DefaultGuard,
    std::sync::Arc<std::sync::Mutex<Vec<u8>>>,
) {
    struct Sink(std::sync::Arc<std::sync::Mutex<Vec<u8>>>);
    impl std::io::Write for Sink {
        fn write(&mut self, bytes: &[u8]) -> std::io::Result<usize> {
            self.0.lock().unwrap().extend_from_slice(bytes);
            Ok(bytes.len())
        }
        fn flush(&mut self) -> std::io::Result<()> {
            Ok(())
        }
    }
    let buffer = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let writer = buffer.clone();
    let subscriber = tracing_subscriber::fmt()
        .with_ansi(false)
        .with_max_level(tracing::Level::WARN)
        .with_writer(move || Sink(writer.clone()))
        .finish();
    (tracing::subscriber::set_default(subscriber), buffer)
}

/// Test support: the sockets refuse a `?token=` since 2026-12-31 and read the access token from the
/// `canari_ws_token` cookie, so a test URL carries it as `?ct=<token>` and this moves it into the
/// header of the handshake. Nothing in the server reads `ct`.
#[cfg(test)]
pub(crate) fn cookie_request(
    url: &str,
) -> tokio_tungstenite::tungstenite::handshake::client::Request {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let (base, query) = url.split_once('?').unwrap_or((url, ""));
    let mut cookie = None;
    let mut rest = Vec::new();
    for pair in query.split('&').filter(|p| !p.is_empty()) {
        match pair.strip_prefix("ct=") {
            Some(value) => cookie = Some(value.to_string()),
            None => rest.push(pair),
        }
    }
    let target = if rest.is_empty() {
        base.to_string()
    } else {
        format!("{base}?{}", rest.join("&"))
    };
    let mut request = target.into_client_request().unwrap();
    if let Some(token) = cookie {
        request.headers_mut().insert(
            "cookie",
            format!("canari_ws_token={token}").parse().unwrap(),
        );
    }
    request
}

/// Test support: `connect_async` over [`cookie_request`].
#[cfg(test)]
pub(crate) async fn connect_with_cookie(
    url: &str,
) -> Result<
    (
        tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
        tokio_tungstenite::tungstenite::handshake::client::Response,
    ),
    tokio_tungstenite::tungstenite::Error,
> {
    tokio_tungstenite::connect_async(cookie_request(url)).await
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
    async fn a_ticket_is_redeemed_once_and_names_its_account() {
        let ledger = MemLedger::default();
        let t = ticket(NOW + 30, "dev-a", "j1");
        let first = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger).await;
        assert_eq!(first.unwrap(), "user-1");
        let second = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger).await;
        assert!(matches!(second, Err(TicketRefusal::Replayed)));
    }

    /// The single-use guarantee: the ledger entry outlives the ticket on this process's clock, so a
    /// clock behind the minter's cannot see the key expire before the ticket does.
    #[tokio::test]
    async fn the_ledger_entry_outlives_the_ticket_whatever_the_clock_skew() {
        let ledger = MemLedger::default();
        redeem(
            &ticket(NOW + 30, "dev-a", "t1"),
            &keys(),
            AUDIENCE_WS,
            Some("dev-a"),
            NOW,
            &ledger,
        )
        .await
        .unwrap();
        redeem(
            &ticket(NOW + 900, "dev-a", "t2"),
            &keys(),
            AUDIENCE_WS,
            Some("dev-a"),
            NOW,
            &ledger,
        )
        .await
        .unwrap();
        assert_eq!(
            *ledger.ttls.lock().unwrap(),
            vec![30 + LEDGER_MARGIN_SECS, 900 + LEDGER_MARGIN_SECS]
        );
    }

    #[tokio::test]
    async fn an_expired_ticket_is_refused_with_no_leeway() {
        let ledger = MemLedger::default();
        // 10 s past exp: inside the 60 s leeway of an access token, outside a ticket's.
        let t = ticket(NOW - 10, "dev-a", "j2");
        let r = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger).await;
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
        let wrong = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-b"), NOW, &ledger).await;
        assert!(matches!(wrong, Err(TicketRefusal::WrongDevice)));
        // The owner's own upgrade still works: the thief's attempt burned nothing.
        assert!(
            redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger)
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn a_ticket_names_its_own_account_never_another() {
        let ledger = MemLedger::default();
        let t = ticket_with(TICKET_KIND, NOW + 30, "dev-a", AUDIENCE_WS, "j4", "user-2");
        assert_eq!(
            redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger)
                .await
                .unwrap(),
            "user-2"
        );
    }

    #[tokio::test]
    async fn another_socket_audience_is_refused() {
        let ledger = MemLedger::default();
        let t = ticket_with(TICKET_KIND, NOW + 30, "dev-a", "call", "j5", "user-1");
        let r = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::WrongAudience)));
    }

    #[tokio::test]
    async fn a_mail_ticket_has_no_device_and_opens_only_the_relay() {
        let ledger = MemLedger::default();
        // A mail ticket carries no `dev`: it is minted without one.
        let t = encode(
            &Header::new(Algorithm::HS256),
            &serde_json::json!({
                "sub": "user-1", "exp": NOW + 30, "type": TICKET_KIND, "jti": "m1", "sock": AUDIENCE_MAIL
            }),
            &EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap();
        // The chat socket refuses it (wrong audience) and does not spend it...
        let ws = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger).await;
        assert!(matches!(ws, Err(TicketRefusal::WrongAudience)));
        // ...the relay admits it once, and a replay is refused.
        assert_eq!(
            redeem(&t, &keys(), AUDIENCE_MAIL, None, NOW, &ledger)
                .await
                .unwrap(),
            "user-1"
        );
        assert!(matches!(
            redeem(&t, &keys(), AUDIENCE_MAIL, None, NOW, &ledger).await,
            Err(TicketRefusal::Replayed)
        ));
    }

    #[tokio::test]
    async fn a_chat_ticket_opens_no_relay() {
        let ledger = MemLedger::default();
        let t = ticket(NOW + 30, "dev-a", "m2");
        let r = redeem(&t, &keys(), AUDIENCE_MAIL, None, NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::WrongAudience)));
    }

    #[tokio::test]
    async fn an_access_token_is_no_ticket() {
        let ledger = MemLedger::default();
        let t = ticket_with("access", NOW + 30, "dev-a", AUDIENCE_WS, "j6", "user-1");
        let r = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::NotATicket)));
    }

    #[tokio::test]
    async fn a_ledger_that_cannot_answer_refuses_the_upgrade() {
        let ledger = MemLedger {
            down: true,
            ..Default::default()
        };
        let t = ticket(NOW + 30, "dev-a", "j7");
        let r = redeem(&t, &keys(), AUDIENCE_WS, Some("dev-a"), NOW, &ledger).await;
        assert!(matches!(r, Err(TicketRefusal::LedgerDown)));
    }

    #[tokio::test]
    async fn garbage_is_invalid() {
        let r = redeem(
            "not.a.jwt",
            &keys(),
            AUDIENCE_WS,
            Some("dev-a"),
            NOW,
            &MemLedger::default(),
        )
        .await;
        assert!(matches!(r, Err(TicketRefusal::Invalid)));
    }

    #[test]
    fn a_ticket_wins_alone_and_never_falls_through_to_the_token_beside_it() {
        let chosen = choose_credential(Some("bad"), Some("cookie".into()));
        assert_eq!(chosen, Some(SocketCredential::Ticket("bad".into())));
        let chosen = choose_credential(Some("bad"), None);
        assert_eq!(chosen, Some(SocketCredential::Ticket("bad".into())));
    }

    #[test]
    fn without_a_ticket_only_the_cookie_is_a_credential() {
        assert_eq!(
            choose_credential(None, Some("c".into())),
            Some(SocketCredential::Token("c".into(), CredentialKind::Cookie))
        );
        // A `?token=` is not a parameter of the choice at all: with no ticket and no cookie there is
        // no credential, and the caller answers 401.
        assert_eq!(choose_credential(None, None), None);
    }

    #[test]
    fn the_counter_key_names_the_kind_and_the_utc_day() {
        // 2026-12-26T23:59:59Z and the next second.
        assert_eq!(
            counter_key(AUDIENCE_WS, CredentialKind::Ticket, 1_798_329_599),
            "canari:ws-credential:ticket:2026-12-26"
        );
        assert_eq!(
            counter_key(AUDIENCE_WS, CredentialKind::Cookie, 1_798_329_600),
            "canari:ws-credential:cookie:2026-12-27"
        );
        assert_eq!(
            counter_key(AUDIENCE_WS, CredentialKind::Cookie, 1_798_329_600),
            "canari:ws-credential:cookie:2026-12-27"
        );
    }

    #[test]
    fn the_relay_counts_under_its_own_key() {
        assert_eq!(
            counter_key(AUDIENCE_MAIL, CredentialKind::Ticket, 1_798_329_599),
            "canari:mail-credential:ticket:2026-12-26"
        );
        assert_ne!(
            counter_key(AUDIENCE_MAIL, CredentialKind::Cookie, 1_798_329_600),
            counter_key(AUDIENCE_WS, CredentialKind::Cookie, 1_798_329_600)
        );
    }

    /// The wire contract with core-service: a ticket signed by a real ES256 key, as
    /// `signSocketTicket` signs it (`libs/contracts/socket-ticket-es256.json`).
    #[tokio::test]
    async fn an_es256_ticket_of_the_contract_redeems_once() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../libs/contracts/socket-ticket-es256.json"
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
        let device = v["deviceId"].as_str().unwrap();
        let ledger = MemLedger::default();

        let sub = redeem(token, &keys, AUDIENCE_WS, Some(device), NOW, &ledger)
            .await
            .unwrap();
        assert_eq!(sub, v["subject"].as_str().unwrap());
        assert!(matches!(
            redeem(token, &keys, AUDIENCE_WS, Some(device), NOW, &ledger).await,
            Err(TicketRefusal::Replayed)
        ));
        assert!(matches!(
            redeem(
                token,
                &keys,
                AUDIENCE_WS,
                Some("another-device"),
                NOW,
                &MemLedger::default()
            )
            .await,
            Err(TicketRefusal::WrongDevice)
        ));
    }

    /// Every log statement of the ticket's path (this module and the handler that calls it) names
    /// neither the ticket nor a claim: only device ids, accounts' absence and reasons are printed.
    #[test]
    fn no_log_line_can_carry_a_ticket() {
        let sources = [
            include_str!("socket_ticket.rs"),
            include_str!("handlers.rs"),
            include_str!("mail_relay.rs"),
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
