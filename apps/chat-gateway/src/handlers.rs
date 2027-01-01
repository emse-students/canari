use axum::{
    extract::{
        Query, State,
        ws::{CloseFrame, Message, WebSocket, WebSocketUpgrade},
    },
    http::{HeaderMap, StatusCode},
    response::{IntoResponse, Response},
};
use futures::{sink::SinkExt, stream::StreamExt};
use std::sync::{
    Arc,
    atomic::{AtomicU32, Ordering},
};
use tokio::sync::mpsc;

use crate::models::{AuthParams, SocketIdentity, TokenRejection, decode_socket_claims};
use crate::state::{AdmissionRefusal, AppState};

/// Heartbeat cadence: one WebSocket ping every this many seconds.
const PING_INTERVAL_SECS: u64 = 15;
/// A client is declared dead once more than this many pings are outstanding.
const MAX_MISSED_PONGS: u32 = 4;
/// Worst-case time before a dead-but-open socket is closed by the heartbeat.
const DEAD_SOCKET_DETECTION_SECS: u64 = PING_INTERVAL_SECS * (MAX_MISSED_PONGS as u64 + 1);
/// TTL of the `user:online:{userId}:{deviceId}` key. It MUST outlive the detection window: a
/// shorter TTL made the key vanish while the socket still looked connected ("WS connected, Redis
/// empty" for ~55 s on the admin presence screen, prod 2026-10-05).
pub const PRESENCE_TTL_SECS: u64 = 90;
const _: () = assert!(PRESENCE_TTL_SECS > DEAD_SOCKET_DETECTION_SECS);
use crate::ws_dispatch::{
    WsConn, WsFrame, handle_disconnect, handle_retired_frame, handle_typing, is_ephemeral_frame,
    is_retired_frame,
};

// ── How a socket ENDED ───────────────────────────────────────────────

/// What an error ending the receive loop MEANS, which is the only thing that can decide the level
/// of the line recording it.
#[derive(Debug, PartialEq, Eq)]
pub(crate) enum SocketEnd {
    /// The ordinary end of a web session. A browser that reloads, navigates away or is killed
    /// sends no close frame, so the socket simply resets - the impolite twin of `Message::Close`,
    /// and recorded beside it at the same level so the two can be counted as one event.
    Goodbye,
    /// Anything else. Deliberately everything else: the predicate is exactly as wide as the
    /// measurement below and not one variant wider, so a family nobody has seen arrives as the
    /// only ERROR line on the box rather than hiding inside a name that was widened to fit it.
    Fault,
    /// The client sent a frame longer than this gateway accepts (`FrameLimits::max_frame_bytes`):
    /// the socket refused it before buffering it. A refusal the gateway chose, said as one.
    TooLarge,
    /// The error under axum's is not a `tungstenite::Error` at all, so nothing here could read it.
    /// **This is a SIGNAL, never a path** - it can only happen if a future axum bump stops
    /// unifying with this crate's direct `tokio-tungstenite` dependency, at which point every
    /// goodbye silently becomes a fault again. It is therefore logged at a level that ACCUSES and
    /// names its own cause.
    Unreadable,
}

/// Decide whether a receive-loop error is the ordinary end of a web session or a real fault.
///
/// **THE FIX IS A CLASSIFICATION, NOT A DEMOTION.** `axum` boxes the `tungstenite::Error` exactly
/// once, so `source()` hands back the real type and `ResetWithoutClosingHandshake` is a VARIANT
/// rather than prose - which is the only reason this is allowed to change a level at all.
///
/// MEASURED ON PRODUCTION 2026-09-15, over 7 days of `infrastructure-chat-gateway-1`: **32 of 32**
/// ERROR lines were this one family, across 10 distinct users, out of 2680 lines total. The polite
/// version of the same event - `Message::Close` - fired 3 times. So the gateway's ERROR channel
/// carried exactly one thing and that thing was people closing tabs: a genuine fault would have
/// been one line among 33, and nobody would have looked. That measurement is the argument; the
/// line count on a developer estate is not, and was explicitly not trusted for this.
pub(crate) fn classify_socket_error(err: &axum::Error) -> SocketEnd {
    use std::error::Error as _;
    use tokio_tungstenite::tungstenite::{Error as WsError, error::ProtocolError};

    let Some(ws) = err.source().and_then(|s| s.downcast_ref::<WsError>()) else {
        return SocketEnd::Unreadable;
    };
    match ws {
        WsError::Protocol(ProtocolError::ResetWithoutClosingHandshake) => SocketEnd::Goodbye,
        WsError::Capacity(_) => SocketEnd::TooLarge,
        _ => SocketEnd::Fault,
    }
}

/// Whether a connection whose minute now holds `in_minute` frames is past its rate, said ONCE as
/// a `[WS LIMIT]` line: the caller ends the socket, and the census line that follows carries the
/// connection's counts.
fn over_frame_rate(state: &AppState, in_minute: u64, user_id: &str, device_id: &str) -> bool {
    let limits = &state.frame_limits;
    if in_minute <= limits.max_frames_per_minute {
        return false;
    }
    state
        .limit_endings
        .over_rate
        .fetch_add(1, Ordering::Relaxed);
    tracing::warn!(
        "[WS LIMIT] {}:{} sent {} frames in one minute, over the {} a connection may send - ending the socket",
        user_id,
        device_id,
        in_minute,
        limits.max_frames_per_minute
    );
    true
}

// ── Cookie helper ─────────────────────────────────────────────────────────

/// Extract the value of a named cookie from the `Cookie` HTTP header.
/// Returns `None` if the header is absent or the named cookie is not present.
fn extract_cookie_value(headers: &HeaderMap, key: &str) -> Option<String> {
    let cookie_header = headers.get("cookie")?.to_str().ok()?;
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        if let Some((name, value)) = trimmed.split_once('=')
            && name.trim() == key
        {
            return Some(value.trim().to_string());
        }
    }
    None
}

/// The `canari_ws_token` cookie a browser's socket upgrade carries, read by both routes that open a
/// socket (`/api/ws` and `/api/mail/relay`) before they choose a credential
/// ([`crate::socket_ticket::choose_credential`]).
pub(crate) fn socket_cookie(headers: &HeaderMap) -> Option<String> {
    extract_cookie_value(headers, "canari_ws_token")
}

// ── ConnectionGuard - cleanup on drop ────────────────────────────────────

/// RAII guard that cleans up a WebSocket connection's in-memory entry and
/// Redis presence key when the connection task exits (for any reason).
///
/// Using `Drop` instead of explicit cleanup ensures presence is removed even
/// when the task is cancelled or panics.
struct ConnectionGuard {
    state: Arc<AppState>,
    /// The `"userId:deviceId"` key used in `connected_users`.
    conn_key: String,
    /// This session's field in the device's sessions hash ([`crate::addressing`]), removed on
    /// every exit - whether or not another session keeps the device online.
    field: String,
    /// Unique ID assigned to this connection, used for O(1) removal from the map.
    conn_id: u64,
    /// Whether the socket wrote presence. A guest's receive-only socket never does, so its exit has
    /// nothing to retire in Redis.
    presence: bool,
}

impl Drop for ConnectionGuard {
    fn drop(&mut self) {
        // Remove this specific connection by its unique ID, then check whether
        // any other live sessions remain for the same conn_key (e.g. other tabs
        // or a fast reconnect).  `AppState::remove_session` owns that decision so
        // the explicit-disconnect path asks exactly the same question.
        let still_connected = self.state.remove_session(&self.conn_key, self.conn_id);
        if !self.presence {
            tracing::debug!(
                "[quiz-ws] guest socket {} left (another local session: {})",
                self.conn_key,
                still_connected
            );
            return;
        }

        // The presence itself is decided by the shared hash inside the script (crate::addressing):
        // it goes when no session of the device is left on ANY process. `still_connected` is this
        // process's view only, logged for the reader.
        tracing::info!(
            "[presence] Retiring session {} of {} (another local session: {})",
            self.field,
            self.conn_key,
            still_connected
        );
        let state = self.state.clone();
        let field = self.field.clone();
        let conn_key = self.conn_key.clone();
        // Retry up to 3 times so a brief Redis blip doesn't leave a stale key. A field left behind
        // anyway expires with its own TTL; until then an undeclared one only keeps the device
        // unaddressable (crate::addressing), never the reverse.
        tokio::spawn(async move {
            for attempt in 0u8..3 {
                if attempt > 0 {
                    tokio::time::sleep(tokio::time::Duration::from_millis(300)).await;
                }
                match state.redis_client.get_multiplexed_async_connection().await {
                    Ok(mut con) => {
                        match crate::addressing::leave_session(
                            &mut con,
                            &conn_key,
                            Some(&field),
                            PRESENCE_TTL_SECS,
                        )
                        .await
                        {
                            Ok(()) => {
                                tracing::info!(
                                    "[presence] Session {} of {} retired (attempt {})",
                                    field,
                                    conn_key,
                                    attempt + 1
                                );
                                return;
                            }
                            Err(e) => tracing::warn!(
                                "[presence] Leaving session {} of {} failed (attempt {}): {}",
                                field,
                                conn_key,
                                attempt + 1,
                                e
                            ),
                        }
                    }
                    Err(e) => {
                        tracing::warn!(
                            "[presence] Redis unavailable to leave session {} of {} (attempt {}): {}",
                            field,
                            conn_key,
                            attempt + 1,
                            e
                        );
                    }
                }
            }
            tracing::warn!(
                "[presence] Leaving session {} of {} abandoned after 3 attempts",
                field,
                conn_key
            );
        });
    }
}

// ── The origin of an upgrade ──────────────────────────────────────────────

/// Longest origin written to a log line; a real one is a few dozen bytes.
const LOGGED_ORIGIN_MAX: usize = 120;

/// Refuse, with a 403, an upgrade whose `Origin` this estate does not serve its clients from
/// (`AppState::upgrade_origins`); a request with no `Origin` passes.
///
/// THE REFUSED ORIGIN IS LOGGED, once per distinct value and then at each power of ten: it is the
/// one fact that identifies a client turned away, and it appears nowhere else on either side. It is
/// text its sender chose, so it is written escaped and cut.
pub(crate) fn admit_origin(state: &AppState, headers: &HeaderMap) -> Result<(), Box<Response>> {
    let origin = match headers.get(axum::http::header::ORIGIN) {
        None => None,
        // A header that is not text names no origin this estate could have listed.
        Some(value) => Some(value.to_str().unwrap_or("")),
    };
    let Err(refusal) = state.upgrade_origins.admits(origin) else {
        return Ok(());
    };
    let shown: String = origin
        .unwrap_or("")
        .chars()
        .take(LOGGED_ORIGIN_MAX)
        .collect();
    if let Some(n) = state.refused_origins.hit(&shown) {
        match refusal {
            crate::origin::OriginRefusal::NotListed => tracing::warn!(
                "[ws] upgrade REFUSED: origin {:?} is not in ALLOW_ORIGIN - refusal #{} for this origin",
                shown,
                n
            ),
            crate::origin::OriginRefusal::NoList => tracing::error!(
                "[ws] upgrade REFUSED: origin {:?} cannot be matched, ALLOW_ORIGIN is '*' and that is not a list - refusal #{} for this origin",
                shown,
                n
            ),
        }
    }
    Err(Box::new(
        (StatusCode::FORBIDDEN, "Origin not allowed").into_response(),
    ))
}

// ── Public WS upgrade handler ─────────────────────────────────────────────

/// Axum handler for `GET /api/ws`.
///
/// Validates the JWT from the `canari_ws_token` cookie, or redeems a single-use socket credential.
/// A `?token=` query is refused since 2026-12-31.
/// Returns `401 Unauthorized` if no valid credential is found, and `403 Forbidden` before that when the
/// request names an `Origin` that is not an allowed one.
pub async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(params): Query<AuthParams>,
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> Response {
    // THE PAGE IS ASKED FIRST: an upgrade that names an origin this estate does not serve its
    // clients from is refused before its token is read (`crate::origin`).
    if let Err(refusal) = admit_origin(&state, &headers) {
        return *refusal;
    }

    // THE CREDENTIAL IS CHOSEN ONCE (`choose_credential`): a ticket is read FIRST and ALONE, so a bad
    // ticket is a 401 and never a reason to try the token beside it. A client that minted one sends it
    // INSTEAD of the access token, so the account's token is in no URL (`crate::socket_ticket`). A
    // refused ticket is a 401 the client answers by minting a new one; an unreachable ledger is a 503.
    let credential =
        crate::socket_ticket::choose_credential(params.ticket.as_deref(), socket_cookie(&headers));
    let (token, kind, from_query) = match credential {
        Some(crate::socket_ticket::SocketCredential::Ticket(ticket)) => {
            let device = params.device_id.clone().unwrap_or_default();
            return match crate::socket_ticket::redeem(
                &ticket,
                &state.access_keys,
                crate::socket_ticket::AUDIENCE_WS,
                Some(&device),
                crate::access_token::now_secs(),
                &state.redis_client,
            )
            .await
            {
                Ok(sub) => {
                    count_credential_of(
                        &state,
                        crate::socket_ticket::AUDIENCE_WS,
                        crate::socket_ticket::CredentialKind::Ticket,
                    );
                    member_upgrade(ws, state, headers, params, sub)
                }
                Err(crate::socket_ticket::TicketRefusal::LedgerDown) => {
                    (StatusCode::SERVICE_UNAVAILABLE, "Try again").into_response()
                }
                Err(_) => (StatusCode::UNAUTHORIZED, "Invalid parameters").into_response(),
            };
        }
        Some(crate::socket_ticket::SocketCredential::Token(token, kind)) => (token, kind, false),
        // A `?token=` opens ONLY a CanaQuiz guest pass (receive-only, a derived key, no account: a guest
        // has no cookie and no ticket mint). An ACCOUNT's access token in the query is refused since
        // 2026-12-31 (legacy-compatibility), below.
        None => match params.token.clone() {
            Some(token) => (
                token,
                crate::socket_ticket::CredentialKind::GuestQuery,
                true,
            ),
            None => return (StatusCode::UNAUTHORIZED, "Missing auth token").into_response(),
        },
    };
    tracing::debug!(
        "[ws] upgrade credential: {}{}",
        kind.label(),
        if from_query { " (query)" } else { "" }
    );

    match decode_socket_claims(
        &token,
        &state.access_keys,
        state.guest_secret.as_bytes(),
        crate::access_token::now_secs(),
    ) {
        Ok(SocketIdentity::Guest(claims)) => {
            if from_query {
                count_credential_of(
                    &state,
                    crate::socket_ticket::AUDIENCE_WS,
                    crate::socket_ticket::CredentialKind::GuestQuery,
                );
            }
            guest_upgrade(ws, state, claims.sub, &params)
        }
        Ok(SocketIdentity::Member(_)) if from_query => {
            tracing::warn!(
                "[ws] upgrade refused: an account access token in the ?token= query is no longer accepted"
            );
            (StatusCode::UNAUTHORIZED, "Invalid parameters").into_response()
        }
        Ok(SocketIdentity::Member(claims)) => {
            member_upgrade(ws, state, headers, params, claims.sub)
        }
        Err(TokenRejection::NotAnAccessToken(kind)) => {
            tracing::warn!("[ws] upgrade refused: a '{}' token opens no socket", kind);
            (StatusCode::UNAUTHORIZED, "Invalid parameters").into_response()
        }
        Err(TokenRejection::LegacyWindowClosed) => {
            tracing::warn!("[ws] upgrade refused: an HS256 access token after the rolling window");
            (StatusCode::UNAUTHORIZED, "Invalid parameters").into_response()
        }
        Err(TokenRejection::Invalid(e)) => {
            tracing::debug!("[ws] upgrade refused: {}", e);
            (StatusCode::UNAUTHORIZED, "Invalid parameters").into_response()
        }
    }
}

/// Counts one member upgrade by credential kind, off the upgrade's path (`socket_ticket::count_credential`):
/// the number the dated query-token refusal is decided on.
pub(crate) fn count_credential_of(
    state: &Arc<AppState>,
    audience: &'static str,
    kind: crate::socket_ticket::CredentialKind,
) {
    let client = state.redis_client.clone();
    tokio::spawn(async move {
        crate::socket_ticket::count_credential(
            &client,
            audience,
            kind,
            crate::access_token::now_secs(),
        )
        .await;
    });
}

/// Opens the member socket of the account `sub`, once its credential (an access token or a redeemed
/// ticket) has named it. The one admission both credentials share.
fn member_upgrade(
    ws: WebSocketUpgrade,
    state: Arc<AppState>,
    headers: HeaderMap,
    params: AuthParams,
    sub: String,
) -> Response {
    let device_id = device_id_of(&params);

    // What the code behind this socket declared (history-answer-addressing, rule 6).
    let declared = crate::addressing::SessionCaps::from_query(params.caps.as_deref());
    // What the build behind it says it is: counted, never attached to an identity
    // (crate::census).
    let client = crate::census::ClientKind::from_query(
        params.platform.as_deref(),
        params.app_version.as_deref(),
    );
    // Who uses Canari, by category (crate::usage): the user agent is read HERE and dropped -
    // only the category it decides travels on with the socket.
    let usage = std::sync::Arc::new(crate::usage::SocketUsage::new(
        &state.usage_key,
        &sub,
        crate::usage::category(
            &client.platform,
            headers
                .get(axum::http::header::USER_AGENT)
                .and_then(|v| v.to_str().ok()),
        ),
        &client.version,
    ));
    // THE PLACE IS TAKEN BEFORE THE UPGRADE (`AppState::admit`): counted and registered
    // under the map lock, per account and for the process. A request past either limit is
    // answered 503 and never upgraded, so the client's socket FAILS before it opens and
    // its reconnection delay climbs; a socket opened and then closed would reset that
    // delay on every attempt.
    let conn_key = format!("{}:{}", sub, device_id);
    // A unique monotonic id, so the guard removes exactly this connection from the map.
    let conn_id = state.next_conn_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<String>(256);
    match state.admit(&sub, &conn_key, conn_id, tx.clone(), declared) {
        Ok(active) => tracing::info!(
            "Registered connection key: {} (conn_id={}, {} active)",
            conn_key,
            conn_id,
            active
        ),
        Err(refusal) => return refuse_admission(&state, &sub, &refusal),
    }
    // AN ADMISSION IS AN EVENT: it retries a suspension catch-up whose question failed.
    if let Some(catchup) = &state.catchup {
        catchup.spawn_retry(state.suspendable_sockets());
    }
    // The guard travels INSIDE the upgrade callback: an upgrade that never completes drops
    // the callback unrun, and the place with it.
    let admitted = Admitted {
        guard: ConnectionGuard {
            state: state.clone(),
            field: crate::addressing::session_field(&state.instance_id, conn_id),
            conn_key,
            conn_id,
            presence: true,
        },
        tx,
        rx,
    };
    // The socket itself refuses a longer frame, before buffering it (`SocketEnd::TooLarge`).
    let max_frame_bytes = state.frame_limits.max_frame_bytes;
    ws.max_frame_size(max_frame_bytes)
        .max_message_size(max_frame_bytes)
        .on_upgrade(move |socket| {
            handle_socket(
                socket, state, sub, device_id, declared, client, usage, admitted,
            )
        })
}

/// The device id a client names, or a fresh one.
///
/// Use the device_id provided by the client to keep the same routing key across reconnections
/// (otherwise group:members becomes stale). Security relies on the JWT: only the subject of the
/// token can access its messages.
fn device_id_of(params: &AuthParams) -> String {
    fn is_valid_device_id(id: &str) -> bool {
        !id.is_empty()
            && id.len() <= 256
            && id
                .chars()
                .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    }
    params
        .device_id
        .as_deref()
        .filter(|id| {
            let valid = is_valid_device_id(id);
            if !valid && !id.is_empty() {
                tracing::warn!(
                    "[ws] device_id contains invalid characters, generating UUID instead"
                );
            }
            valid
        })
        .map(|id| id.to_string())
        .unwrap_or_else(|| uuid::Uuid::new_v4().to_string())
}

/// The longest frame a guest game socket accepts: it only ever listens, so anything it sends is
/// refused at the socket before it is buffered.
const GUEST_MAX_FRAME_BYTES: usize = 1024;

/// Opens the RECEIVE-ONLY game socket of a CanaQuiz guest (`type: quiz_guest` token, subject
/// `qg:<playerId>`). Same admission as a member's socket (per-subject and per-process limits, answered
/// 503 before any upgrade), but none of what an account's socket carries: no presence, no census, no
/// usage, no MLS dispatch. The subject is the routing key, so `canaquiz.game` frames addressed to
/// `qg:<playerId>` reach it through the ordinary subscriber.
fn guest_upgrade(
    ws: WebSocketUpgrade,
    state: Arc<AppState>,
    subject: String,
    params: &AuthParams,
) -> Response {
    let device_id = device_id_of(params);
    let conn_key = format!("{}:{}", subject, device_id);
    let conn_id = state.next_conn_id.fetch_add(1, Ordering::Relaxed);
    let (tx, rx) = mpsc::channel::<String>(64);
    match state.admit(
        &subject,
        &conn_key,
        conn_id,
        tx,
        crate::addressing::SessionCaps::default(),
    ) {
        Ok(active) => tracing::info!(
            "[quiz-ws] guest socket registered: {} (conn_id={}, {} active)",
            conn_key,
            conn_id,
            active
        ),
        Err(refusal) => return refuse_admission(&state, &subject, &refusal),
    }
    let guard = ConnectionGuard {
        state: state.clone(),
        field: String::new(),
        conn_key,
        conn_id,
        presence: false,
    };
    ws.max_frame_size(GUEST_MAX_FRAME_BYTES)
        .max_message_size(GUEST_MAX_FRAME_BYTES)
        .on_upgrade(move |socket| handle_guest_socket(socket, guard, rx))
}

/// What the guest socket does with a frame its client sent.
#[derive(Debug, PartialEq, Eq)]
enum GuestInbound {
    /// Heartbeat traffic: nothing to do.
    Continue,
    /// A frame a receive-only socket has no use for, or the client's own Close: end the socket.
    Close,
}

/// THE WHOLE INBOUND RULE OF A GUEST SOCKET, as a pure function so a mutation of it fails a unit
/// test: only the heartbeat (ping, pong) is tolerated; text and binary are a client this socket was
/// not made for (logged), a Close is the client leaving.
fn guest_inbound(message: &Message) -> GuestInbound {
    match message {
        Message::Ping(_) | Message::Pong(_) => GuestInbound::Continue,
        Message::Close(_) => GuestInbound::Close,
        Message::Text(_) | Message::Binary(_) => {
            tracing::warn!("[quiz-ws] a data frame on a receive-only socket - closing");
            GuestInbound::Close
        }
    }
}

/// Drives a guest's socket: relays the frames routed to it and keeps the heartbeat. THERE IS NO
/// INBOUND PROTOCOL: a text or binary frame from a guest is a client this socket was not made for, and
/// ends it (logged), so a guest pass can never be used to speak to the gateway.
async fn handle_guest_socket(
    socket: WebSocket,
    guard: ConnectionGuard,
    mut rx: mpsc::Receiver<String>,
) {
    tracing::debug!("[quiz-ws] guest socket open: {}", guard.conn_key);
    let (mut sender, mut receiver) = socket.split();
    let missed = Arc::new(AtomicU32::new(0));
    let missed_send = missed.clone();
    let mut send_task = tokio::spawn(async move {
        let mut ping = tokio::time::interval(std::time::Duration::from_secs(PING_INTERVAL_SECS));
        ping.tick().await;
        loop {
            tokio::select! {
                frame = rx.recv() => match frame {
                    Some(text) => {
                        if sender.send(Message::Text(text.into())).await.is_err() {
                            break;
                        }
                    }
                    None => {
                        // The gateway released this guest (its game ended): a NORMAL closure
                        // after the queued frames, so the client reads 1000 and not a bare 1006.
                        tracing::debug!("[quiz-ws] guest sender released - closing with 1000");
                        let _ = sender
                            .send(Message::Close(Some(axum::extract::ws::CloseFrame {
                                code: 1000,
                                reason: "game ended".into(),
                            })))
                            .await;
                        break;
                    }
                },
                _ = ping.tick() => {
                    if missed_send.fetch_add(1, Ordering::Relaxed) + 1 > MAX_MISSED_PONGS {
                        tracing::info!("[quiz-ws] no pong after {} pings - closing", MAX_MISSED_PONGS);
                        break;
                    }
                    if sender.send(Message::Ping(vec![].into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });
    let key = guard.conn_key.clone();
    let mut recv_task = tokio::spawn(async move {
        while let Some(msg) = receiver.next().await {
            let msg = match msg {
                Ok(msg) => msg,
                Err(_) => break,
            };
            if matches!(msg, Message::Pong(_)) {
                missed.store(0, Ordering::Relaxed);
            }
            if guest_inbound(&msg) == GuestInbound::Close {
                tracing::debug!(
                    "[quiz-ws] {} ended its socket or spoke on it - closing",
                    key
                );
                break;
            }
        }
    });
    tokio::select! {
        _ = &mut send_task => recv_task.abort(),
        _ = &mut recv_task => send_task.abort(),
    }
    tracing::debug!("[quiz-ws] guest socket closed: {}", guard.conn_key);
}

/// A socket's place on this process, held from before its upgrade until its task ends.
struct Admitted {
    /// Frees the place when dropped, whether the socket ran or was never upgraded.
    guard: ConnectionGuard,
    /// The sender registered in `AppState::connected_users`.
    tx: mpsc::Sender<String>,
    /// Its receiver; a frame published between admission and upgrade waits here.
    rx: mpsc::Receiver<String>,
}

/// Answer a request `AppState::admit` refused: 503, before any upgrade.
///
/// Logged once per subject and episode, then at each power of ten (`AppState::note_refusal`): a
/// client that keeps asking is a RATE, and the count is what says so.
fn refuse_admission(state: &AppState, user_id: &str, refusal: &AdmissionRefusal) -> Response {
    if let Some(n) = state.note_refusal(user_id, refusal) {
        tracing::warn!(
            "[ws] socket REFUSED for {} ({:?}; limits {} per account, {} members and {} guests in all) - refusal #{} of this episode",
            user_id,
            refusal,
            state.max_connections_per_account,
            state.max_connections,
            state.max_guest_connections,
            n
        );
    }
    (StatusCode::SERVICE_UNAVAILABLE, "Too many connections").into_response()
}

// ── Socket lifecycle ──────────────────────────────────────────────────────

/// Drive a single authenticated WebSocket connection.
///
/// Responsibilities:
/// - Receives its place already taken (`Admitted`, registered by `ws_handler` before the upgrade).
/// - Sets (and periodically refreshes) the `user:online:{userId}:{deviceId}` Redis key.
/// - Drains `pending_welcome_notify:{userId}` - welcome_request signals stored while
///   all group members were offline - and forwards them so this device can handle them.
/// - Spawns two concurrent tasks: a **send task** (outbound frames + ping heartbeat) and
///   a **recv task** (inbound frame dispatch).
/// - Uses `ConnectionGuard` to ensure cleanup happens even on task cancellation.
// One argument per fact the upgrade decided; bundling them would only rename the list.
#[allow(clippy::collapsible_if, clippy::too_many_arguments)]
async fn handle_socket(
    socket: WebSocket,
    state: Arc<AppState>,
    user_id: String,
    device_id: String,
    declared: crate::addressing::SessionCaps,
    client: crate::census::ClientKind,
    usage: std::sync::Arc<crate::usage::SocketUsage>,
    admitted: Admitted,
) {
    tracing::info!(
        "New WebSocket connection: User={}, Device={}, addressed_history={}, join_ask={}, platform={}, version={}",
        user_id,
        device_id,
        declared.addressed_history,
        declared.join_ask,
        client.platform,
        client.version
    );

    // The guard lives as long as this task: cleanup happens on every exit.
    let Admitted {
        guard: _guard,
        tx,
        mut rx,
    } = admitted;
    let conn_key = _guard.conn_key.clone();
    let conn_id = _guard.conn_id;
    let field = _guard.field.clone();

    // THE DUPLICATE-CONNECTION RULE: A NEW SOCKET FOR A DEVICE IS ADDED BESIDE ITS SIBLINGS, NEVER
    // REPLACES OR REFUSES THEM. Several sessions of one device id are legitimate - two tabs of one
    // browser share it (a leadership hand-over overlaps them), a reconnect overlaps its
    // predecessor's close, a deploy overlap spreads them over two processes - and each is a field of the shared sessions hash (crate::addressing), so
    // this process could not see, let alone close, a sibling held by another. Replacing would also
    // turn two live tabs into a reconnect duel. What this rule costs: a socket its client forgot
    // keeps answering pings and keeps the device online, so the CLIENT owns releasing every socket
    // it opened (`BaseMlsService.destroy`, docs/wiki/frontend/modules/auth.md). The count is
    // the reading that shows one, taken at admission (`ws_handler`).
    let (mut ws_sender, mut receiver) = socket.split();

    // Consecutive-pings-without-Pong counter. Incremented on each ping tick,
    // reset to zero as soon as a frame (Pong or Text) proves the client is responsive.
    // The client is only declared dead after MAX_MISSED_PONGS consecutive unanswered
    // pings - a tolerance, not a guillotine on a single late pong (1s+ network jitter
    // is common on wifi/mobile and must not tear down the connection).
    let awaiting_pong = Arc::new(AtomicU32::new(0));

    // Establish ONE shared Redis connection for this socket's lifetime.
    // MultiplexedConnection is Clone - all clones share the same underlying
    // TCP connection, so we avoid opening a new connection for every frame.
    // If Redis is unavailable at connect time, we proceed in degraded mode
    // (no presence) and attempt to reconnect on the first Pong / frame.
    let redis_conn: Option<redis::aio::MultiplexedConnection> = match state
        .redis_client
        .get_multiplexed_async_connection()
        .await
    {
        Ok(mut con) => {
            // ── Set initial presence key ───────────────────────────────
            // With this session's declaration in the device's sessions hash (crate::addressing);
            // presence itself is the key's existence.
            //
            // THE ONLINE EDGE IS READ BEFORE THE WRITE: it is the USER's first device (a second
            // device is no edge). A failed read assumes "already online" - no edge is better than
            // a false one, and the watchers' next watch resyncs (crate::presence_push).
            let was_online = match crate::presence_push::user_is_online(&mut con, &user_id).await {
                Ok(v) => v,
                Err(e) => {
                    tracing::warn!(
                        "[presence-push] could not read whether {} was online: {} - no online edge",
                        user_id,
                        e
                    );
                    true
                }
            };
            if let Err(e) = crate::addressing::write_session(
                &mut con,
                &conn_key,
                &field,
                declared,
                PRESENCE_TTL_SECS,
            )
            .await
            {
                tracing::warn!(
                    "[presence] presence write on connect failed for {}: {}",
                    conn_key,
                    e
                );
            } else {
                tracing::info!(
                    "[presence] Online: {} (TTL={}s)",
                    conn_key,
                    PRESENCE_TTL_SECS
                );
                // The edge is stamped AFTER the write above (`presence_push::edge_clock`).
                crate::presence_push::publish_online_edge(&mut con, &user_id, was_online).await;
                // The device's own edge, for the account's other sockets (`presence.own.watch`).
                crate::presence_push::publish_device_online(&mut con, &conn_key).await;
            }
            note_client(&mut con, &conn_key, &client, &usage).await;

            // ── Drain pending welcome_request signals ─────────────────
            // When no peer was online for a welcome_request, the delivery service
            // stores the signal in pending_welcome_notify:{userId} for each group member.
            // The first member to reconnect receives these signals and can trigger the
            // missing Welcomes.
            let notify_key = format!("pending_welcome_notify:{}", user_id);
            match redis::cmd("LRANGE")
                .arg(&notify_key)
                .arg(0)
                .arg(-1)
                .query_async::<Vec<String>>(&mut con)
                .await
            {
                Ok(msgs) if !msgs.is_empty() => {
                    tracing::info!(
                        "[pending_welcome] Draining {} welcome_request(s) for {}",
                        msgs.len(),
                        user_id
                    );
                    let mut send_ok = true;
                    for msg in &msgs {
                        if ws_sender
                            .send(Message::Text(msg.clone().into()))
                            .await
                            .is_err()
                        {
                            send_ok = false;
                            break;
                        }
                    }
                    // Delete the key even on partial failure: the delivery service
                    // will resend via FCM if the welcome_request is still pending.
                    if send_ok {
                        if let Err(e) = redis::cmd("DEL")
                            .arg(&notify_key)
                            .query_async::<()>(&mut con)
                            .await
                        {
                            tracing::warn!("[pending_welcome] DEL {} failed: {}", notify_key, e);
                        }
                    }
                }
                Err(e) => {
                    tracing::warn!("[pending_welcome] LRANGE {} failed: {}", notify_key, e)
                }
                _ => {}
            }

            Some(con)
        }
        Err(e) => {
            tracing::warn!(
                "[presence] Redis unavailable at connect for {} - proceeding in degraded mode: {}",
                conn_key,
                e
            );
            None
        }
    };

    // THE CAPABILITY BIT: a socket that declared presence push is told this gateway honours it. The
    // hello is queued ahead of every other frame the send task relays; an older gateway sends none,
    // which is how the client knows to keep polling (docs/wiki/services/chat-gateway-presence.md).
    if declared.presence_push {
        // DEBUG: one line per socket connect, and the capability bit is visible to the client as
        // the hello frame itself; a hello that could not be queued is the warn below.
        tracing::debug!("[presence-push] hello sent to {}:{}", user_id, device_id);
        if tx.try_send(crate::presence_push::hello_frame()).is_err() {
            tracing::warn!(
                "[presence-push] hello not queued for {} - the client polls",
                conn_key
            );
        }
    }

    // ── Send task: relay outbound frames + heartbeat ping ────────────────
    // Ping every PING_INTERVAL_SECS. The client is declared dead after
    // MAX_MISSED_PONGS consecutive unanswered pings (detection window
    // ~PING_INTERVAL_SECS * MAX_MISSED_PONGS), deliberately under the nginx
    // proxy_read_timeout (120s) so that pings keep the tunnel alive.
    // Essential tolerance: a single late pong (network jitter) must not
    // close the connection (cause of repeated 1006 disconnections).
    let conn_key_ping = conn_key.clone();
    let pong_flag_send = awaiting_pong.clone();
    let mut send_task = tokio::spawn(async move {
        let mut ping_interval =
            tokio::time::interval(std::time::Duration::from_secs(PING_INTERVAL_SECS));
        ping_interval.tick().await; // skip the immediate first tick
        loop {
            tokio::select! {
                msg_opt = rx.recv() => {
                    match msg_opt {
                        Some(msg) if msg == crate::state::CLOSE_ACCOUNT_SUSPENDED => {
                            // The account was suspended while this socket was open: end it with
                            // the code that says why. The compliant client already closed it; a
                            // modified one that kept it hears nothing more.
                            tracing::info!(
                                "[suspension] closing {} - its account is suspended",
                                conn_key_ping
                            );
                            let _ = ws_sender
                                .send(Message::Close(Some(CloseFrame {
                                    code: crate::state::SUSPENDED_CLOSE_CODE,
                                    reason: crate::state::SUSPENDED_CLOSE_REASON.into(),
                                })))
                                .await;
                            break;
                        }
                        Some(msg) => {
                            if ws_sender.send(Message::Text(msg.into())).await.is_err() {
                                break;
                            }
                        }
                        None => break,
                    }
                }
                _ = ping_interval.tick() => {
                    // fetch_add returns the value BEFORE increment: +1 = number of
                    // consecutive unacknowledged pings counting the one about to be sent.
                    let outstanding = pong_flag_send.fetch_add(1, Ordering::Relaxed) + 1;
                    if outstanding > MAX_MISSED_PONGS {
                        // INFO, like `Client went away without a closing handshake`: a phone that lost
                        // its network or a laptop that slept never answers, which is the ordinary
                        // end of most sessions and not a fault of the gateway.
                        tracing::info!(
                            "[heartbeat] No pong from {} after {} pings - closing dead connection",
                            conn_key_ping,
                            MAX_MISSED_PONGS
                        );
                        break;
                    }
                    tracing::debug!("[heartbeat] Sending ping to {}", conn_key_ping);
                    if ws_sender.send(Message::Ping(vec![].into())).await.is_err() {
                        break;
                    }
                }
            }
        }
    });

    // ── Recv task: parse frames + dispatch ────────────────────────────────
    let mut recv_task = {
        let state = state.clone();
        let user_id = user_id.clone();
        let device_id = device_id.clone();
        let conn_key_recv = conn_key.clone();
        let field_recv = field.clone();
        let pong_flag_recv = awaiting_pong.clone();
        let tx_for_dispatch = tx.clone();
        let client_recv = client.clone();
        let usage_recv = usage.clone();

        tokio::spawn(async move {
            // Take ownership of the shared connection (or None in degraded mode).
            // On any Redis error we attempt a single reconnect via the client.
            let mut con_opt = redis_conn;
            // What this connection sent, written once when this task ends or is aborted.
            let mut frames = crate::frame_census::FrameCensus::open(&user_id, &device_id);
            // Set by a `disconnect` frame: the session is retired and the socket out of routing,
            // and the loop only waits for the client's Close (see the `"disconnect"` arm).
            let mut departed = false;

            while let Some(msg) = receiver.next().await {
                // EVERY inbound frame counts toward the minute, not the text ones alone: a pong
                // refreshes the presence, so an unasked one costs what a heartbeat costs. Text is
                // counted in its own arm, with its size; a Close ends the socket by itself.
                if matches!(
                    msg,
                    Ok(Message::Binary(_) | Message::Ping(_) | Message::Pong(_))
                ) && over_frame_rate(&state, frames.note_other(), &user_id, &device_id)
                {
                    break;
                }
                match msg {
                    Ok(Message::Pong(_)) if departed => {
                        // A retired session is not refreshed, and the missed-ping counter is NOT
                        // reset: the pong only says the client has not yet sent its Close. So a
                        // client that never sends it is ended by the heartbeat (send task) within
                        // PING_INTERVAL_SECS * (MAX_MISSED_PONGS + 1) of its `disconnect`.
                        continue;
                    }
                    Ok(Message::Text(text)) if departed => {
                        // A FRAME AFTER `disconnect` MEANS THE CLIENT DID NOT LEAVE: the socket is
                        // out of routing, so kept open it would be DEAF - nothing delivered, no
                        // pong - until the client's own watchdog gave up (4 heartbeats, ~32 s on
                        // the web). The known way in is a `beforeunload` the page cancelled (a
                        // "leave this page?" prompt answered "stay"): `disconnect` went out, the
                        // document stayed. Ending the socket here is the answer the client can act
                        // on at once - its next heartbeat sees it closed and reconnects.
                        tracing::warn!(
                            "[presence] {}:{} sent a {}-byte frame after its disconnect - its client stayed (a cancelled unload?); ending the socket so it reconnects",
                            user_id,
                            device_id,
                            text.len()
                        );
                        break;
                    }
                    Ok(Message::Pong(_)) => {
                        // Client is alive: reset the missed-ping counter and refresh TTL.
                        pong_flag_recv.store(0, Ordering::Relaxed);
                        refresh_presence(
                            &mut con_opt,
                            &state,
                            &conn_key_recv,
                            &field_recv,
                            declared,
                            &client_recv,
                            &usage_recv,
                        )
                        .await;
                        continue;
                    }
                    Ok(Message::Text(text)) => {
                        if over_frame_rate(&state, frames.note(text.len()), &user_id, &device_id) {
                            break;
                        }
                        // Any inbound data frame proves the client is reachable
                        // end-to-end (not just the nginx TCP layer).
                        pong_flag_recv.store(0, Ordering::Relaxed);
                        refresh_presence(
                            &mut con_opt,
                            &state,
                            &conn_key_recv,
                            &field_recv,
                            declared,
                            &client_recv,
                            &usage_recv,
                        )
                        .await;

                        let json = match serde_json::from_str::<serde_json::Value>(&text) {
                            Ok(v) => v,
                            Err(e) => {
                                tracing::error!("JSON parse error from {}: {}", user_id, e);
                                continue;
                            }
                        };

                        // Application-level heartbeat: reply so the browser can detect
                        // liveness (WS protocol Pong frames do not fire `onmessage`).
                        if json.get("type").and_then(|v| v.as_str()) == Some("ping") {
                            frames.heartbeat();
                            if tx_for_dispatch
                                .send(r#"{"type":"pong"}"#.to_string())
                                .await
                                .is_err()
                            {
                                break;
                            }
                            continue;
                        }

                        let raw_len = text.len();
                        // A typing frame is ephemeral: its receive and routing lines are DEBUG,
                        // every other frame keeps INFO (see `EPHEMERAL_FRAMES`).
                        let ephemeral = json
                            .get("type")
                            .and_then(|v| v.as_str())
                            .is_some_and(is_ephemeral_frame);
                        if ephemeral {
                            tracing::debug!(
                                "Received WS JSON frame from {} ({} bytes)",
                                user_id,
                                raw_len
                            );
                        } else {
                            tracing::info!(
                                "Received WS JSON frame from {} ({} bytes)",
                                user_id,
                                raw_len
                            );
                        }

                        let frame = match WsFrame::parse(&json) {
                            Some(f) => f,
                            None => {
                                tracing::error!("Base64 decode error in frame from {}", user_id);
                                continue;
                            }
                        };

                        let rx_group = if frame.group_id.is_empty() {
                            "<none>"
                        } else {
                            &frame.group_id
                        };
                        if ephemeral {
                            tracing::debug!(
                                "[WS RX] from={}:{} type={} group={} rawBytes={}",
                                user_id,
                                device_id,
                                frame.msg_type,
                                rx_group,
                                raw_len
                            );
                        } else {
                            tracing::info!(
                                "[WS RX] from={}:{} type={} group={} rawBytes={}",
                                user_id,
                                device_id,
                                frame.msg_type,
                                rx_group,
                                raw_len
                            );
                        }

                        match frame.msg_type.as_str() {
                            "disconnect" => {
                                // THE SESSION ENDS NOW; THE SOCKET ENDS ON THE CLIENT'S CLOSE.
                                // Out of local routing first, so no frame published from here on
                                // is handed to a socket its client is closing; then the session
                                // is retired in Redis (`conn_id` keeps a sibling tab's presence).
                                // The loop then reads on: every client follows `disconnect` with
                                // its Close, and dropping the TCP connection before reading it
                                // made the frontend's nginx close with that frame unread - a
                                // reset at the edge (docs/wiki/services/chat-gateway.md).
                                state.remove_session(&conn_key_recv, conn_id);
                                handle_disconnect(&state, &user_id, &device_id, conn_id).await;
                                departed = true;
                                continue;
                            }
                            retired if is_retired_frame(retired) => {
                                handle_retired_frame(&user_id, &device_id, &frame);
                            }
                            crate::presence_push::WATCH_FRAME => {
                                if declared.presence_push {
                                    crate::presence_push::handle_watch(
                                        &state,
                                        &tx_for_dispatch,
                                        conn_id,
                                        &user_id,
                                        &json,
                                    )
                                    .await;
                                } else {
                                    tracing::warn!(
                                        "[presence-push] watch from {}:{} which did not declare {} - IGNORED",
                                        user_id,
                                        device_id,
                                        crate::presence_push::CAPABILITY
                                    );
                                }
                            }
                            crate::presence_push::OWN_WATCH_FRAME => {
                                if declared.presence_push {
                                    crate::presence_push::handle_own_watch(
                                        &state,
                                        &tx_for_dispatch,
                                        conn_id,
                                        &user_id,
                                        &device_id,
                                    )
                                    .await;
                                } else {
                                    tracing::warn!(
                                        "[presence-push] own watch from {}:{} which did not declare {} - IGNORED",
                                        user_id,
                                        device_id,
                                        crate::presence_push::CAPABILITY
                                    );
                                }
                            }
                            "typing" => {
                                let conn = WsConn {
                                    state: &state,
                                    user_id: &user_id,
                                    device_id: &device_id,
                                };
                                handle_typing(&conn, &frame).await;
                            }
                            _ => {}
                        }

                        log_routing(&user_id, &device_id, &frame);
                    }
                    Ok(Message::Close(c)) => {
                        // NOT a break: the next read sends the Close reply tungstenite queued and
                        // then ends the stream, so the handshake completes before the TCP close.
                        tracing::info!("Client closed connection: {:?}", c);
                        continue;
                    }
                    Err(e) => {
                        match classify_socket_error(&e) {
                            // Beside `Client closed connection` above, at the SAME level: the two
                            // lines are one event - a session ended - differing only in whether the
                            // client was polite enough to say so. Splitting them across levels
                            // would re-create, one rung down, exactly the defect this fixes.
                            SocketEnd::Goodbye => {
                                tracing::info!("Client went away without a closing handshake")
                            }
                            SocketEnd::Fault => {
                                tracing::error!("WebSocket Error from {}: {}", user_id, e);
                            }
                            SocketEnd::TooLarge => {
                                state
                                    .limit_endings
                                    .too_large
                                    .fetch_add(1, Ordering::Relaxed);
                                tracing::warn!(
                                    "[WS LIMIT] {}:{} sent a frame over the {} bytes a connection may send - ending the socket: {}",
                                    user_id,
                                    device_id,
                                    state.frame_limits.max_frame_bytes,
                                    e
                                );
                            }
                            SocketEnd::Unreadable => tracing::error!(
                                "WebSocket Error from {} COULD NOT BE CLASSIFIED - the error under \
                                 axum's is not a tungstenite::Error, so this crate's direct \
                                 tokio-tungstenite dependency no longer unifies with axum's and \
                                 every ordinary goodbye is being reported here as a fault: {}",
                                user_id,
                                e
                            ),
                        }
                        break;
                    }
                    _ => {}
                }
            }
        })
    };

    tokio::select! {
        _ = (&mut send_task) => recv_task.abort(),
        _ = (&mut recv_task) => send_task.abort(),
    };
    // Cleanup handled by ConnectionGuard's Drop.
}

// ── Presence refresh helper ───────────────────────────────────────────────

/// Record what this device declared, beside its presence and with the same TTL, for the anonymous
/// census ([`crate::census`]), and count its person for the usage dashboard ([`crate::usage`], at
/// most once per Paris hour per socket). A failure costs the census one device's label (it counts
/// as `unknown`) or the dashboard one count, and nothing else, so each is logged and never
/// propagated.
async fn note_client(
    con: &mut redis::aio::MultiplexedConnection,
    conn_key: &str,
    client: &crate::census::ClientKind,
    usage: &crate::usage::SocketUsage,
) {
    if let Err(e) = crate::census::note_client(con, conn_key, client, PRESENCE_TTL_SECS).await {
        // No conn_key: it holds a user id, and the census names nobody.
        tracing::warn!("[census] could not record a device's declaration: {}", e);
    }
    crate::usage::note_person(con, usage, chrono::Utc::now().timestamp()).await;
}

/// Refresh the `user:online:{userId}:{deviceId}` Redis TTL to [`PRESENCE_TTL_SECS`], with this
/// session's field in the device's sessions hash ([`crate::addressing::write_session`]).
///
/// Uses the socket-local multiplexed connection to avoid opening a new TCP
/// connection per frame.  If the connection is missing or has gone stale, it
/// attempts a single reconnect and stores the new connection back into
/// `con_opt` for future calls.
async fn refresh_presence(
    con_opt: &mut Option<redis::aio::MultiplexedConnection>,
    state: &Arc<AppState>,
    conn_key: &str,
    field: &str,
    declared: crate::addressing::SessionCaps,
    client: &crate::census::ClientKind,
    usage: &crate::usage::SocketUsage,
) {
    // Try the existing connection first.
    if let Some(con) = con_opt.as_mut() {
        match crate::addressing::write_session(con, conn_key, field, declared, PRESENCE_TTL_SECS)
            .await
        {
            Ok(true) => {
                note_client(con, conn_key, client, usage).await;
                return;
            }
            Ok(false) => {
                // The session was retired while this refresh was in flight: nothing was written,
                // which is the point (crate::addressing, the left hash).
                tracing::info!(
                    "[presence] Refresh of retired session {} of {} wrote nothing",
                    field,
                    conn_key
                );
                return;
            }
            Err(e) => {
                tracing::warn!(
                    "[presence] presence refresh failed for {} (will reconnect): {}",
                    conn_key,
                    e
                );
                *con_opt = None; // mark as dead
            }
        }
    }

    // Connection is dead or was never established - attempt a single reconnect.
    match state.redis_client.get_multiplexed_async_connection().await {
        Ok(mut new_con) => {
            if let Err(e) = crate::addressing::write_session(
                &mut new_con,
                conn_key,
                field,
                declared,
                PRESENCE_TTL_SECS,
            )
            .await
            {
                tracing::warn!(
                    "[presence] presence refresh after reconnect failed for {}: {}",
                    conn_key,
                    e
                );
            } else {
                tracing::info!(
                    "[presence] Reconnected to Redis and refreshed TTL for {}",
                    conn_key
                );
                note_client(&mut new_con, conn_key, client, usage).await;
                *con_opt = Some(new_con);
            }
        }
        Err(e) => {
            tracing::warn!(
                "[presence] Redis unreachable during presence refresh for {}: {}",
                conn_key,
                e
            );
        }
    }
}

// ── Routing diagnostics ───────────────────────────────────────────────────

/// One line per received frame saying where it is routed: type, group, sender. The group's member
/// list is NOT in it - it was the whole line's weight on a busy group and Redis answered it on
/// every frame; who is online is what `connected_users` and presence already say. A typing frame
/// is ephemeral (`EPHEMERAL_FRAMES`) and is logged at DEBUG.
fn log_routing(user_id: &str, device_id: &str, frame: &WsFrame) {
    let ephemeral = is_ephemeral_frame(&frame.msg_type);
    let group = if frame.group_id.is_empty() {
        "<none>"
    } else {
        frame.group_id.as_str()
    };
    if ephemeral {
        tracing::debug!(
            "[ROUTE] type={} group={} from={}:{}",
            frame.msg_type,
            group,
            user_id,
            device_id
        );
    } else {
        tracing::info!(
            "[ROUTE] type={} group={} from={}:{}",
            frame.msg_type,
            group,
            user_id,
            device_id
        );
    }
}

#[cfg(test)]
mod tests {

    use super::{SocketEnd, classify_socket_error};
    use tokio_tungstenite::tungstenite::{Error as WsError, error::ProtocolError};

    /// Everything below reached `tracing::error!` before 2026-09-15, which is what made the
    /// gateway's ERROR channel say nothing: the ONE case that is not a defect outnumbered the rest
    /// 32 to 0 on production over a week. Three of these four assertions are therefore the fix and
    /// the fourth is the control.
    fn end_of(err: WsError) -> SocketEnd {
        classify_socket_error(&axum::Error::new(err))
    }

    #[test]
    fn a_reset_with_no_handshake_is_somebody_closing_a_tab() {
        assert_eq!(
            end_of(WsError::Protocol(
                ProtocolError::ResetWithoutClosingHandshake
            )),
            SocketEnd::Goodbye
        );
    }

    #[test]
    fn the_control_a_real_protocol_fault_is_still_a_fault() {
        // Same `Protocol` wrapper as the case above, so this pins that the discriminator is the
        // VARIANT and not merely "it was a protocol error".
        assert_eq!(
            end_of(WsError::Protocol(ProtocolError::UnmaskedFrameFromClient)),
            SocketEnd::Fault
        );
    }

    #[test]
    fn the_tempting_widening_is_refused_connection_closed_stays_a_fault() {
        // `ConnectionClosed` reads like a goodbye and is the obvious second variant to fold in.
        // It is NOT folded in, because it was not among the 32 lines measured: a predicate widened
        // to cover a case nobody has observed cannot later report that case. If it does start
        // appearing it will be the only ERROR line on the box, which is the whole point.
        assert_eq!(end_of(WsError::ConnectionClosed), SocketEnd::Fault);
        assert_eq!(end_of(WsError::AlreadyClosed), SocketEnd::Fault);
    }

    #[test]
    fn a_frame_over_the_size_limit_is_a_refusal_not_a_fault() {
        use tokio_tungstenite::tungstenite::error::CapacityError;
        assert_eq!(
            end_of(WsError::Capacity(CapacityError::MessageTooLong {
                size: 5_000,
                max_size: 4_096
            })),
            SocketEnd::TooLarge
        );
    }

    /// `end_of` boxes THIS crate's `tungstenite` type, so it passes whatever axum resolves - it
    /// was green while production read every goodbye as unreadable (2026-10-07: #944 split the
    /// direct dependency from axum's). The only thing that sees the split is the lockfile.
    #[test]
    fn one_tokio_tungstenite_in_the_lock() {
        let lock = include_str!("../Cargo.lock");
        let n = lock.matches("name = \"tokio-tungstenite\"").count();
        assert_eq!(
            n, 1,
            "Cargo.lock holds {n} tokio-tungstenite versions: the direct dependency no longer              unifies with axum's and classify_socket_error cannot read a socket error"
        );
    }

    #[test]
    fn an_error_that_is_not_a_tungstenite_error_accuses_rather_than_guesses() {
        // The shape a future axum bump would produce if it stopped unifying with this crate's
        // direct `tokio-tungstenite`. It must NOT read as a goodbye: silently reclassifying every
        // session end as normal is strictly worse than the noise this change removes.
        let foreign = axum::Error::new(std::io::Error::other("not a websocket error"));
        assert_eq!(classify_socket_error(&foreign), SocketEnd::Unreadable);
    }

    // ── Admission, as a client sees it ────────────────────────────────────

    use super::{
        Admitted, ConnectionGuard, GuestInbound, guest_inbound, refuse_admission, ws_handler,
    };
    use crate::audience::PresenceAudience;
    use crate::state::{AdmissionRefusal, AppState};
    use axum::extract::ws::Message;
    use axum::{Router, http::StatusCode, routing::get};
    use std::sync::Arc;
    use tokio::sync::mpsc;

    const SECRET: &str = "test-secret";

    /// An `AppState` with no I/O: `Client::open` only parses the URL.
    fn state() -> AppState {
        AppState::new(
            redis::Client::open("redis://127.0.0.1:1/").unwrap(),
            crate::state::DerivedSecrets::for_tests(SECRET),
            crate::access_token::AccessKeys::legacy_for_tests(SECRET),
            PresenceAudience::new(String::new(), String::new(), String::new()),
        )
    }

    /// An access token for `user`, signed with [`SECRET`].
    fn token_of(user: &str) -> String {
        jsonwebtoken::encode(
            &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS256),
            &crate::models::Claims {
                sub: user.to_string(),
                exp: 4_000_000_000,
                kind: Some("access".to_string()),
            },
            &jsonwebtoken::EncodingKey::from_secret(SECRET.as_bytes()).unwrap(),
        )
        .unwrap()
    }

    /// Serve `/api/ws` over `state` on a free local port; returns the socket URL of `user`'s
    /// `device`.
    async fn serve(state: Arc<AppState>) -> impl Fn(&str, &str) -> String {
        let app = Router::new()
            .route("/api/ws", get(ws_handler))
            .with_state(state);
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        move |user: &str, device: &str| {
            format!(
                "ws://{addr}/api/ws?ct={}&device_id={device}",
                token_of(user)
            )
        }
    }

    /// A handshake naming `origin`, against a gateway that lists `https://app.example`.
    async fn handshake_from(
        origin: Option<&str>,
        listed: crate::origin::UpgradeOrigins,
    ) -> Result<StatusCode, StatusCode> {
        let mut state = state();
        state.upgrade_origins = listed;
        let url = serve(Arc::new(state)).await;
        let mut request = crate::socket_ticket::cookie_request(&url("user-1", "device-1"));
        if let Some(origin) = origin {
            request
                .headers_mut()
                .insert("origin", origin.parse().unwrap());
        }
        match tokio_tungstenite::connect_async(request).await {
            Ok((_socket, answer)) => Ok(answer.status()),
            Err(WsError::Http(answer)) => Err(answer.status()),
            Err(other) => panic!("neither an open socket nor an HTTP answer: {other:?}"),
        }
    }

    fn app_only() -> crate::origin::UpgradeOrigins {
        crate::origin::UpgradeOrigins::parse("https://app.example,tauri://localhost")
    }

    /// THE `?token=` REFUSAL (2026-12-31): a valid access token in the query alone is a 401, while the
    /// same token in the cookie opens the socket. Fails if the query arm of the chooser comes back.
    #[tokio::test]
    async fn a_query_token_alone_opens_nothing_while_the_cookie_opens() {
        use tokio_tungstenite::tungstenite::Error as WsError;

        let (_logs, captured) = crate::socket_ticket::capture_logs();
        let url = serve(Arc::new(state())).await;
        let query_url = url("user-1", "device-1").replace("?ct=", "?token=");
        match tokio_tungstenite::connect_async(query_url.clone()).await {
            Err(WsError::Http(answer)) => assert_eq!(answer.status().as_u16(), 401),
            other => panic!("a ?token= must be a 401, got {:?}", other.map(|_| ())),
        }
        // The refusal is SAID: one WARN naming the account token in the query, never its value.
        let said = String::from_utf8(captured.lock().unwrap().clone()).unwrap();
        assert!(
            said.contains("an account access token in the ?token= query is no longer accepted"),
            "no refusal line: {said}"
        );
        assert!(
            !said.contains(
                query_url
                    .split("token=")
                    .nth(1)
                    .unwrap()
                    .split('&')
                    .next()
                    .unwrap()
            )
        );
        // A CanaQuiz guest pass in the same query still opens, beside the refused account token.
        let guest = url_with(&query_url, "qg:player-9", "quiz_guest", "d1");
        assert!(tokio_tungstenite::connect_async(guest).await.is_ok());
        assert!(
            crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
                .await
                .is_ok()
        );
    }

    #[tokio::test]
    async fn a_socket_opens_from_a_listed_origin_and_from_no_origin() {
        assert_eq!(
            handshake_from(Some("https://app.example"), app_only()).await,
            Ok(StatusCode::SWITCHING_PROTOCOLS)
        );
        assert_eq!(
            handshake_from(Some("tauri://localhost"), app_only()).await,
            Ok(StatusCode::SWITCHING_PROTOCOLS)
        );
        // A native client: no page, no Origin.
        assert_eq!(
            handshake_from(None, app_only()).await,
            Ok(StatusCode::SWITCHING_PROTOCOLS)
        );
    }

    #[tokio::test]
    async fn an_upgrade_from_an_origin_that_is_not_listed_is_a_403_with_a_valid_token() {
        assert_eq!(
            handshake_from(Some("https://sibling.app.example"), app_only()).await,
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            handshake_from(Some("null"), app_only()).await,
            Err(StatusCode::FORBIDDEN)
        );
    }

    #[tokio::test]
    async fn a_wildcard_admits_no_page_and_still_admits_a_native_client() {
        let wildcard = crate::origin::UpgradeOrigins::Wildcard;

        assert_eq!(
            handshake_from(Some("https://app.example"), wildcard.clone()).await,
            Err(StatusCode::FORBIDDEN)
        );
        assert_eq!(
            handshake_from(None, wildcard).await,
            Ok(StatusCode::SWITCHING_PROTOCOLS)
        );
    }

    #[test]
    fn a_refused_origin_is_counted_under_its_own_name_and_takes_no_place() {
        let mut state = state();
        state.upgrade_origins = app_only();
        let mut headers = axum::http::HeaderMap::new();
        headers.insert("origin", "https://other.example".parse().unwrap());

        assert!(super::admit_origin(&state, &headers).is_err());
        assert!(super::admit_origin(&state, &headers).is_err());

        // Two refusals counted under the origin: the third prints nothing, another origin is new.
        assert_eq!(state.refused_origins.hit("https://other.example"), None);
        assert_eq!(state.refused_origins.hit("https://third.example"), Some(1));
        assert!(state.connected_users.lock().unwrap().is_empty());
    }

    /// THE REFUSAL IS AN HTTP ANSWER, NOT A SOCKET THAT OPENS AND CLOSES. A client resets its
    /// reconnection delay when its socket OPENS, so a refusal delivered after the upgrade would be
    /// asked again at the shortest delay, forever. Here the handshake itself fails.
    #[tokio::test]
    async fn a_request_past_the_limit_fails_before_the_socket_opens() {
        let mut state = state();
        state.max_connections_per_account = 1;
        let state = Arc::new(state);
        let url = serve(state.clone()).await;

        let (_held, answer) = crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
            .await
            .expect("the first socket of the account opens");
        assert_eq!(answer.status(), StatusCode::SWITCHING_PROTOCOLS);

        let refused = crate::socket_ticket::connect_with_cookie(&url("user-1", "device-2")).await;

        match refused {
            Err(WsError::Http(answer)) => {
                assert_eq!(answer.status(), StatusCode::SERVICE_UNAVAILABLE)
            }
            other => panic!("the handshake must fail with a 503, got {other:?}"),
        }
        assert!(
            !state
                .connected_users
                .lock()
                .unwrap()
                .contains_key("user-1:device-2")
        );

        // Another account is not refused by the first one's limit.
        crate::socket_ticket::connect_with_cookie(&url("user-2", "device-1"))
            .await
            .expect("another account still opens a socket");
    }

    /// The place is held by the guard the upgrade callback owns: a callback dropped unrun (an
    /// upgrade that never completed) gives it back.
    #[tokio::test]
    async fn a_place_whose_upgrade_never_ran_is_given_back() {
        let state = Arc::new(state());
        let (tx, rx) = mpsc::channel::<String>(1);
        state
            .admit(
                "user-1",
                "user-1:device-1",
                7,
                tx.clone(),
                crate::addressing::SessionCaps::default(),
            )
            .unwrap();
        let admitted = Admitted {
            guard: ConnectionGuard {
                state: state.clone(),
                conn_key: "user-1:device-1".to_string(),
                field: crate::addressing::session_field(&state.instance_id, 7),
                conn_id: 7,
                presence: true,
            },
            tx,
            rx,
        };

        drop(admitted);

        assert!(state.connected_users.lock().unwrap().is_empty());
        assert!(!state.session_caps.lock().unwrap().contains_key(&7));
    }

    /// The upgrade URL of a token of any kind: the base of [`serve`]'s URL with its own token.
    fn url_with(base: &str, sub: &str, kind: &str, device: &str) -> String {
        // A guest pass is signed with the DERIVED guest key; everything else with the root secret.
        let key: Vec<u8> = if kind == "quiz_guest" && sub.starts_with("qg:") {
            crate::models::guest_key(SECRET.as_bytes()).to_vec()
        } else {
            SECRET.as_bytes().to_vec()
        };
        let token = jsonwebtoken::encode(
            &jsonwebtoken::Header::new(jsonwebtoken::Algorithm::HS256),
            &crate::models::Claims {
                sub: sub.to_string(),
                exp: 4_000_000_000,
                kind: Some(kind.to_string()),
            },
            &jsonwebtoken::EncodingKey::from_secret(&key).unwrap(),
        )
        .unwrap();
        let root = base.split('?').next().unwrap();
        // A guest pass is the one credential still read from the query (a guest has no cookie).
        let key = if kind == "quiz_guest" { "token" } else { "ct" };
        format!("{root}?{key}={token}&device_id={device}")
    }

    /// A guest game token opens the receive-only socket: frames routed to its `qg:` subject reach
    /// it, no presence is written, and its place is freed when it leaves.
    #[tokio::test]
    async fn a_guest_pass_opens_a_socket_that_receives_game_frames() {
        use futures::StreamExt;
        use tokio_tungstenite::tungstenite::Message as Wire;

        let state = Arc::new(state());
        let base = serve(state.clone()).await("x", "x");
        let (mut socket, answer) = crate::socket_ticket::connect_with_cookie(&url_with(
            &base,
            "qg:player-1",
            "quiz_guest",
            "d1",
        ))
        .await
        .expect("a guest pass opens the game socket");
        assert_eq!(answer.status(), StatusCode::SWITCHING_PROTOCOLS);

        let sender = {
            let map = state.connected_users.lock().unwrap();
            map.get("qg:player-1:d1")
                .and_then(|m| m.values().next().cloned())
                .expect("registered under the guest subject")
        };
        sender
            .send(r#"{"type":"canaquiz.game"}"#.to_string())
            .await
            .unwrap();
        // BOUNDED, so a frame that never arrives FAILS the test instead of hanging it.
        let next = tokio::time::timeout(std::time::Duration::from_secs(5), socket.next())
            .await
            .expect("the frame must arrive within 5 s");
        match next {
            Some(Ok(Wire::Text(text))) => assert_eq!(text.as_str(), r#"{"type":"canaquiz.game"}"#),
            other => panic!("the frame must arrive, got {other:?}"),
        }
    }

    /// A released guest (its game ended) reads the queued frame, then a NORMAL closure (1000).
    #[tokio::test]
    async fn a_released_guest_socket_ends_with_a_normal_close() {
        use futures::StreamExt;
        use tokio_tungstenite::tungstenite::Message as Wire;
        use tokio_tungstenite::tungstenite::protocol::frame::coding::CloseCode;

        let state = Arc::new(state());
        let base = serve(state.clone()).await("x", "x");
        let (mut socket, _) = crate::socket_ticket::connect_with_cookie(&url_with(
            &base,
            "qg:player-3",
            "quiz_guest",
            "d1",
        ))
        .await
        .expect("a guest pass opens the game socket");
        let payload = serde_json::json!({
            "userIds": ["qg:player-3"],
            "type": "canaquiz.game",
            "data": { "gameId": "g", "event": "game.finished" }
        });
        crate::subscribers::distribute_channel_event(&state.connected_users, &payload).unwrap();
        let first = tokio::time::timeout(std::time::Duration::from_secs(5), socket.next())
            .await
            .expect("the end frame must arrive within 5 s");
        assert!(matches!(first, Some(Ok(Wire::Text(_)))), "got {first:?}");
        let second = tokio::time::timeout(std::time::Duration::from_secs(5), socket.next())
            .await
            .expect("the close must arrive within 5 s");
        match second {
            Some(Ok(Wire::Close(Some(frame)))) => assert_eq!(frame.code, CloseCode::Normal),
            other => panic!("expected a 1000 close, got {other:?}"),
        }
    }

    /// THE GUEST SOCKET HAS NO INBOUND PROTOCOL: a data frame ends it and frees its place.
    #[tokio::test]
    async fn a_guest_socket_that_speaks_is_closed_and_its_place_freed() {
        use futures::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as Wire;

        let state = Arc::new(state());
        let base = serve(state.clone()).await("x", "x");
        let (mut socket, _) = crate::socket_ticket::connect_with_cookie(&url_with(
            &base,
            "qg:player-2",
            "quiz_guest",
            "d1",
        ))
        .await
        .unwrap();
        socket
            .send(Wire::Text(r#"{"type":"ping"}"#.into()))
            .await
            .unwrap();
        // The server ends the socket: the stream finishes (a Close frame, then None, or an error).
        // BOUNDED, so a socket that stays open FAILS the test instead of hanging it.
        let ended = tokio::time::timeout(std::time::Duration::from_secs(5), async {
            while let Some(Ok(frame)) = socket.next().await {
                assert!(
                    !matches!(frame, Wire::Text(_)),
                    "no reply to a guest's frame"
                );
            }
        })
        .await;
        assert!(
            ended.is_ok(),
            "the guest socket that spoke was never closed"
        );
        // The guard runs when the task ends; give the runtime its turn, without a clock.
        for _ in 0..50 {
            if state.connected_users.lock().unwrap().is_empty() {
                break;
            }
            tokio::task::yield_now().await;
        }
        assert!(state.connected_users.lock().unwrap().is_empty());
    }

    /// Only the two kinds open `/api/ws`: a refresh token and a guest kind carrying an account's
    /// subject are both a 401 before any upgrade.
    #[tokio::test]
    async fn the_socket_refuses_a_refresh_token_and_a_guest_pass_in_an_account_s_name() {
        let state = Arc::new(state());
        let base = serve(state.clone()).await("x", "x");
        for (sub, kind) in [("user-1", "refresh"), ("user-1", "quiz_guest")] {
            match crate::socket_ticket::connect_with_cookie(&url_with(&base, sub, kind, "d1")).await
            {
                Err(WsError::Http(answer)) => assert_eq!(answer.status(), StatusCode::UNAUTHORIZED),
                other => panic!("{kind} for {sub} must be a 401, got {other:?}"),
            }
        }
        assert!(state.connected_users.lock().unwrap().is_empty());
    }

    /// The inbound rule, frame by frame.
    #[test]
    fn a_guest_socket_tolerates_only_the_heartbeat() {
        assert_eq!(
            guest_inbound(&Message::Ping(vec![].into())),
            GuestInbound::Continue
        );
        assert_eq!(
            guest_inbound(&Message::Pong(vec![].into())),
            GuestInbound::Continue
        );
        assert_eq!(
            guest_inbound(&Message::Text("x".into())),
            GuestInbound::Close
        );
        assert_eq!(
            guest_inbound(&Message::Binary(vec![1].into())),
            GuestInbound::Close
        );
        assert_eq!(guest_inbound(&Message::Close(None)), GuestInbound::Close);
    }

    #[test]
    fn a_refusal_is_a_503() {
        let state = state();

        let answer = refuse_admission(&state, "user-a", &AdmissionRefusal::Process { held: 1_000 });

        assert_eq!(answer.status(), StatusCode::SERVICE_UNAVAILABLE);
    }

    /// A raw client that hangs up the moment the server starts answering, without ever speaking
    /// the protocol: the place taken before the answer comes back. (A client that hangs up BEFORE
    /// the server reads its request never reaches the handler, so it takes no place at all; the
    /// upgrade that fails after admission is covered by `a_place_whose_upgrade_never_ran_is_given_back`.)
    #[tokio::test]
    async fn a_client_that_hangs_up_as_the_answer_starts_leaves_no_place_taken() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};

        let state = Arc::new(state());
        let url = serve(state.clone()).await;
        let url = url("user-1", "device-1");
        let request = crate::socket_ticket::cookie_request(&url);
        let cookie = request
            .headers()
            .get("cookie")
            .unwrap()
            .to_str()
            .unwrap()
            .to_string();
        let rest = request.uri().to_string();
        let rest = rest.strip_prefix("ws://").unwrap().to_string();
        let (host, path) = rest.split_once('/').unwrap();

        let mut link = tokio::net::TcpStream::connect(host).await.unwrap();
        link.write_all(
            format!(
                "GET /{path} HTTP/1.1\r\nHost: {host}\r\nConnection: Upgrade\r\nUpgrade: websocket\r\nSec-WebSocket-Version: 13\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nCookie: {cookie}\r\n\r\n"
            )
            .as_bytes(),
        )
        .await
        .unwrap();
        let mut first = [0u8; 1];
        link.read_exact(&mut first).await.unwrap();
        drop(link);

        // Bounded by a count of turns, so a place that never comes back FAILS instead of hanging.
        let mut emptied = false;
        for _ in 0..500 {
            if state.connected_users.lock().unwrap().is_empty()
                && state
                    .next_conn_id
                    .load(std::sync::atomic::Ordering::Relaxed)
                    == 1
            {
                emptied = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(
            emptied,
            "the place taken for the upgrade was never given back (ids handed out: {}, keys held: {:?})",
            state
                .next_conn_id
                .load(std::sync::atomic::Ordering::Relaxed),
            state
                .connected_users
                .lock()
                .unwrap()
                .keys()
                .collect::<Vec<_>>()
        );
    }

    // ── A `disconnect`, as a client sees it ──────────────────────────────

    /// The reset of 2026-11-13 (docs/wiki/services/chat-gateway.md): the gateway answered
    /// `disconnect` by dropping the TCP connection, before the Close every client sends next was
    /// read. Now the socket leaves routing at once and ends on the client's Close: the client's
    /// first frame back is the Close REPLY, which only a server that read the Close can send.
    #[tokio::test]
    async fn a_disconnect_leaves_routing_at_once_and_the_socket_ends_on_the_clients_close() {
        use futures::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;

        let state = Arc::new(state());
        let url = serve(state.clone()).await;
        let (mut socket, _) = crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
            .await
            .unwrap();
        socket
            .send(Message::Text(r#"{"type":"disconnect"}"#.into()))
            .await
            .unwrap();

        // Bounded by a count of turns, so a socket that never leaves routing FAILS instead of
        // hanging.
        let mut left = false;
        for _ in 0..500 {
            if state.connected_users.lock().unwrap().is_empty() {
                left = true;
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(10)).await;
        }
        assert!(left, "the socket was still routable after its disconnect");
        assert!(
            state.session_caps.lock().unwrap().is_empty(),
            "the session's declaration outlived its disconnect"
        );

        socket.close(None).await.unwrap();

        match socket.next().await {
            Some(Ok(Message::Close(_))) => {}
            other => panic!(
                "the first frame after a disconnect must be the Close reply (the server read the \
                 client's Close before ending the connection), got {other:?}"
            ),
        }
        assert!(
            socket.next().await.is_none(),
            "the socket must end after the closing handshake"
        );
    }

    /// The suspension of an account closes the sockets it already holds (backlog entry of
    /// 2026-12-22): the client reads a Close carrying 4403 and `ACCOUNT_SUSPENDED`, never the order
    /// itself as a frame, and another account's socket is left alone.
    #[tokio::test]
    async fn a_suspended_account_socket_is_closed_with_its_code_and_a_neighbour_is_not() {
        use futures::StreamExt;
        use tokio_tungstenite::tungstenite::Message;

        let state = Arc::new(state());
        let url = serve(state.clone()).await;
        let (mut suspended, _) =
            crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
                .await
                .unwrap();
        let (mut neighbour, _) =
            crate::socket_ticket::connect_with_cookie(&url("user-2", "device-1"))
                .await
                .unwrap();

        let ordered =
            crate::state::close_sockets_of_suspended(&state.suspendable_sockets(), "user-1");
        assert_eq!(ordered, 1, "only the suspended account's socket is ordered");

        match suspended.next().await {
            Some(Ok(Message::Close(Some(frame)))) => {
                assert_eq!(u16::from(frame.code), crate::state::SUSPENDED_CLOSE_CODE);
                assert_eq!(frame.reason.as_str(), crate::state::SUSPENDED_CLOSE_REASON);
            }
            other => panic!("a suspended account's socket must end on its Close, got {other:?}"),
        }

        // The neighbour is still routed: its entry is held and nothing was sent to it.
        assert!(
            state
                .connected_users
                .lock()
                .unwrap()
                .contains_key("user-2:device-1"),
            "another account's socket left routing"
        );
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(300), neighbour.next())
                .await
                .is_err(),
            "another account's socket was sent something"
        );
    }

    /// THE DURABLE HALF: a gateway cut off from Redis while a suspension was published missed the
    /// event, and on its re-subscription (`suspended::close_suspended_held`) asks core-service which
    /// of the accounts it holds are suspended. A real socket of such an account is closed with 4403,
    /// the secret is on the wire, only held accounts are asked, and a socket of a live account stays.
    #[tokio::test]
    async fn a_resubscribing_gateway_closes_the_socket_of_an_account_suspended_while_it_was_cut_off()
     {
        use axum::{Json, http::HeaderMap, routing::post};
        use futures::StreamExt;
        use tokio_tungstenite::tungstenite::Message;

        let asked: Arc<std::sync::Mutex<Vec<serde_json::Value>>> = Arc::default();
        let seen = asked.clone();
        let core = Router::new().route(
            "/api/internal/users/suspended-among",
            post(
                move |headers: HeaderMap, Json(body): Json<serde_json::Value>| {
                    let seen = seen.clone();
                    async move {
                        assert_eq!(headers["x-internal-secret"], "core-secret");
                        seen.lock().unwrap().push(body);
                        // The account suspended while the gateway was cut off.
                        Json(serde_json::json!({ "suspendedIds": ["user-1"] }))
                    }
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let core_addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, core).await.unwrap() });

        let state = Arc::new(state());
        let url = serve(state.clone()).await;
        let (mut suspended, _) =
            crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
                .await
                .unwrap();
        let (mut neighbour, _) =
            crate::socket_ticket::connect_with_cookie(&url("user-2", "device-1"))
                .await
                .unwrap();

        let client = crate::suspended::CoreSuspensions::new(
            format!("http://{core_addr}"),
            "core-secret".to_string(),
        );
        let outcome =
            crate::suspended::close_suspended_held(&state.suspendable_sockets(), &client).await;
        assert_eq!(outcome.closed, 1);
        assert!(outcome.complete);

        let asked = asked.lock().unwrap().clone();
        assert_eq!(asked.len(), 1);
        assert_eq!(asked[0]["userIds"], serde_json::json!(["user-1", "user-2"]));

        match suspended.next().await {
            Some(Ok(Message::Close(Some(frame)))) => {
                assert_eq!(u16::from(frame.code), crate::state::SUSPENDED_CLOSE_CODE);
            }
            other => {
                panic!("a socket suspended while cut off must end on its Close, got {other:?}")
            }
        }
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(300), neighbour.next())
                .await
                .is_err(),
            "a live account's socket was sent something"
        );
    }

    /// A FAILED CATCH-UP IS RETRIED BY THE NEXT EVENT, not by a clock: core-service fails the first
    /// question, the flag is set, and the next socket ADMISSION asks once more and closes the
    /// suspended account's socket; a third admission asks nothing (the flag was cleared on success).
    #[tokio::test]
    async fn a_failed_catch_up_is_retried_at_the_next_admission_and_only_once() {
        use axum::{Json, http::StatusCode, response::IntoResponse, routing::post};
        use futures::StreamExt;
        use std::sync::atomic::{AtomicUsize, Ordering};
        use tokio_tungstenite::tungstenite::Message;

        let calls = Arc::new(AtomicUsize::new(0));
        let counted = calls.clone();
        let core = Router::new().route(
            "/api/internal/users/suspended-among",
            post(move |Json(_): Json<serde_json::Value>| {
                let counted = counted.clone();
                async move {
                    if counted.fetch_add(1, Ordering::SeqCst) == 0 {
                        StatusCode::INTERNAL_SERVER_ERROR.into_response()
                    } else {
                        Json(serde_json::json!({ "suspendedIds": ["user-1"] })).into_response()
                    }
                }
            }),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let core_addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, core).await.unwrap() });

        let mut app_state = state();
        app_state.catchup = Some(Arc::new(crate::suspended::CatchUp::new(
            crate::suspended::CoreSuspensions::new(
                format!("http://{core_addr}"),
                "core-secret".to_string(),
            ),
        )));
        let state = Arc::new(app_state);
        let catchup = state.catchup.clone().unwrap();
        let url = serve(state.clone()).await;
        let (mut suspended, _) =
            crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
                .await
                .unwrap();

        // The re-subscription's pass: the question fails, nothing closes, the retry is armed.
        let outcome = catchup.run(&state.suspendable_sockets()).await;
        assert!(!outcome.complete);
        assert!(catchup.is_pending());
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(300), suspended.next())
                .await
                .is_err(),
            "a failed question closed a socket"
        );
        assert_eq!(calls.load(Ordering::SeqCst), 1);

        // The next admission is the event that retries it.
        let (_other, _) = crate::socket_ticket::connect_with_cookie(&url("user-2", "device-1"))
            .await
            .unwrap();
        match suspended.next().await {
            Some(Ok(Message::Close(Some(frame)))) => {
                assert_eq!(u16::from(frame.code), crate::state::SUSPENDED_CLOSE_CODE);
            }
            other => panic!("the retry at the next admission must close it, got {other:?}"),
        }
        assert_eq!(calls.load(Ordering::SeqCst), 2);
        assert!(!catchup.is_pending());

        // Cleared on success: another admission asks nothing.
        let (_third, _) = crate::socket_ticket::connect_with_cookie(&url("user-3", "device-1"))
            .await
            .unwrap();
        tokio::time::sleep(std::time::Duration::from_millis(200)).await;
        assert_eq!(calls.load(Ordering::SeqCst), 2);
    }

    /// A client that sends a frame after its `disconnect` did not leave (a `beforeunload` the page
    /// cancelled). Its socket is out of routing, so kept open it would be deaf; the gateway ends it,
    /// and the client sees the end at once instead of a pong - never the pong of a live socket.
    #[tokio::test]
    async fn a_frame_after_a_disconnect_ends_the_deaf_socket() {
        use futures::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message;

        let state = Arc::new(state());
        let url = serve(state.clone()).await;
        let (mut socket, _) = crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
            .await
            .unwrap();
        socket
            .send(Message::Text(r#"{"type":"disconnect"}"#.into()))
            .await
            .unwrap();
        socket
            .send(Message::Text(r#"{"type":"ping"}"#.into()))
            .await
            .unwrap();

        // The next thing the client reads is the end of the connection. A socket kept open would
        // answer nothing until the heartbeat's first ping (PING_INTERVAL_SECS later), which is a
        // frame and fails here - the proof is what is read, not how long it took.
        match socket.next().await {
            None | Some(Err(_)) => {}
            Some(Ok(frame)) => {
                panic!("a departed socket that sent a frame was kept open, it read {frame:?}")
            }
        }
        assert!(state.connected_users.lock().unwrap().is_empty());
    }

    type ClientSocket = tokio_tungstenite::WebSocketStream<
        tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
    >;

    /// A gateway whose connections may send what `limits` says, and one open socket to it.
    async fn socket_under(
        limits: crate::frame_census::FrameLimits,
    ) -> (ClientSocket, Arc<AppState>) {
        let mut state = state();
        state.frame_limits = limits;
        let state = Arc::new(state);
        let url = serve(state.clone()).await;
        let (socket, _) = crate::socket_ticket::connect_with_cookie(&url("user-1", "device-1"))
            .await
            .expect("the socket opens");
        (socket, state)
    }

    /// Sends one application heartbeat and returns the gateway's answer to it.
    async fn heartbeat(socket: &mut ClientSocket) -> String {
        use futures::{SinkExt, StreamExt};
        use tokio_tungstenite::tungstenite::Message as ClientMessage;

        socket
            .send(ClientMessage::Text(r#"{"type":"ping"}"#.into()))
            .await
            .expect("the heartbeat is sent");
        loop {
            match socket.next().await.expect("the socket is open").unwrap() {
                ClientMessage::Text(text) => return text.to_string(),
                _ => continue,
            }
        }
    }

    /// Reads until the gateway has ended the socket: the stream is over, or errors, or closes.
    /// The bound only turns a socket that never ends into a failure instead of a hung run.
    async fn until_ended(socket: &mut ClientSocket) {
        use futures::StreamExt;
        use tokio_tungstenite::tungstenite::Message as ClientMessage;

        let ended = async {
            loop {
                match socket.next().await {
                    None | Some(Err(_)) | Some(Ok(ClientMessage::Close(_))) => return,
                    Some(Ok(_)) => continue,
                }
            }
        };
        tokio::time::timeout(std::time::Duration::from_secs(10), ended)
            .await
            .expect("the gateway ends the socket");
    }

    /// What the gateway counted as ended for each limit: `(too large, over the rate)`.
    fn endings(state: &AppState) -> (u64, u64) {
        use std::sync::atomic::Ordering;
        (
            state.limit_endings.too_large.load(Ordering::Relaxed),
            state.limit_endings.over_rate.load(Ordering::Relaxed),
        )
    }

    /// Asserts the gateway counted `expected` endings once its task has run: the client may read
    /// the end of the socket a turn before the server task that ended it is polled again, so the
    /// runtime is yielded to - a bounded number of turns, no clock.
    async fn assert_endings(state: &AppState, expected: (u64, u64)) {
        for _ in 0..10_000 {
            if endings(state) == expected {
                return;
            }
            tokio::task::yield_now().await;
        }
        assert_eq!(endings(state), expected);
    }

    #[tokio::test]
    async fn a_frame_over_the_size_limit_ends_the_socket_as_too_large() {
        use futures::SinkExt;
        use tokio_tungstenite::tungstenite::Message as ClientMessage;

        let (mut socket, state) = socket_under(crate::frame_census::FrameLimits {
            max_frame_bytes: 64,
            max_frames_per_minute: 240,
        })
        .await;
        // The control: a frame under the limit is answered, and nothing is counted.
        assert_eq!(heartbeat(&mut socket).await, r#"{"type":"pong"}"#);
        assert_eq!(endings(&state), (0, 0));

        let long = format!(r#"{{"type":"typing","groupId":"{}"}}"#, "g".repeat(200));
        // The send may itself fail if the gateway has already hung up; the end is what is asserted.
        let _ = socket.send(ClientMessage::Text(long.into())).await;
        until_ended(&mut socket).await;

        assert_endings(&state, (1, 0)).await;
    }

    #[tokio::test]
    async fn a_burst_over_the_rate_limit_ends_the_socket_as_over_the_rate() {
        use futures::SinkExt;
        use tokio_tungstenite::tungstenite::Message as ClientMessage;

        let (mut socket, state) = socket_under(crate::frame_census::FrameLimits {
            max_frame_bytes: 4_096,
            max_frames_per_minute: 5,
        })
        .await;
        // The control: every frame up to the limit is answered, and nothing is counted.
        for _ in 0..5 {
            assert_eq!(heartbeat(&mut socket).await, r#"{"type":"pong"}"#);
        }
        assert_eq!(endings(&state), (0, 0));

        let _ = socket
            .send(ClientMessage::Text(r#"{"type":"ping"}"#.into()))
            .await;
        until_ended(&mut socket).await;

        assert_endings(&state, (0, 1)).await;
    }

    #[tokio::test]
    async fn frames_that_are_not_text_are_held_to_the_same_rate() {
        use futures::SinkExt;
        use tokio_tungstenite::tungstenite::Message as ClientMessage;

        let (mut socket, state) = socket_under(crate::frame_census::FrameLimits {
            max_frame_bytes: 4_096,
            max_frames_per_minute: 5,
        })
        .await;
        // Unasked pongs and a binary frame: none is text, each is counted.
        for _ in 0..5 {
            let _ = socket.send(ClientMessage::Pong(vec![].into())).await;
        }
        let _ = socket.send(ClientMessage::Binary(vec![0].into())).await;
        until_ended(&mut socket).await;

        assert_endings(&state, (0, 1)).await;
    }
}
