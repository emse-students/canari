use access_token::{AccessKeys, TokenRejection};
use axum::{
    extract::{
        ws::{Message, WebSocket, WebSocketUpgrade},
        Query, State,
    },
    http::{HeaderMap, StatusCode},
    response::IntoResponse,
    routing::get,
    Router,
};
use dashmap::DashMap;
use jsonwebtoken::{decode, encode, Algorithm, DecodingKey, EncodingKey, Header, Validation};
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicU32, Ordering};
use std::sync::Arc;
use tokio::sync::{mpsc, Mutex};
use tracing::{debug, error, info, warn};
use uuid::Uuid;
use webrtc::api::media_engine::MediaEngine;
use webrtc::api::setting_engine::SettingEngine;
use webrtc::api::APIBuilder;
use webrtc::ice::mdns::MulticastDnsMode;
use webrtc::ice_transport::ice_candidate::RTCIceCandidateInit;
use webrtc::ice_transport::ice_connection_state::RTCIceConnectionState;
use webrtc::ice_transport::ice_server::RTCIceServer;
use webrtc::interceptor::registry::Registry;
use webrtc::peer_connection::configuration::RTCConfiguration;
use webrtc::peer_connection::policy::ice_transport_policy::RTCIceTransportPolicy;
use webrtc::peer_connection::sdp::session_description::RTCSessionDescription;
use webrtc::peer_connection::signaling_state::RTCSignalingState;
use webrtc::peer_connection::RTCPeerConnection;
use webrtc::rtcp::payload_feedbacks::full_intra_request::FullIntraRequest;
use webrtc::rtcp::payload_feedbacks::picture_loss_indication::PictureLossIndication;
use webrtc::rtp_transceiver::rtp_codec::RTPCodecType;
use webrtc::rtp_transceiver::rtp_sender::RTCRtpSender;
use webrtc::track::track_local::track_local_static_rtp::TrackLocalStaticRTP;
use webrtc::track::track_local::{TrackLocal, TrackLocalWriter};
use webrtc::track::track_remote::TrackRemote;

// `log_repeat.rs` is chat-gateway's file, byte for byte (`declared-duplicates.mjs`), and this
// crate does not call every method of it.
mod access_token;
mod drain;
#[allow(dead_code)]
mod log_repeat;
mod origin;
mod p2p;
mod room_end;
mod sfu_seats;
mod socket_ticket;
mod suspension;

use p2p::{
    count_relayed, Departure, JoinOutcome, OtherSeat, P2pPeer, P2pRoom, Pairing, RelayedKind,
    ResumeOutcome, Route, DEFAULT_MAX_SEATS, MAX_MESH_SEATS,
};
use sfu_seats::{
    forwarded_stream_id, sfu_seats_allowed, Reservation, SfuSeats, DEFAULT_SFU_SEATS, MAX_SFU_SEATS,
};

type RoomId = String;
type PeerId = String;

/// How a room carries a call, chosen by the client in `Join` and fixed when the room is created.
///
/// `Sfu` is the original design: this service terminates every peer connection and forwards the
/// media. `P2p` (2026-10-17, the 1:1 revival) opens no peer connection here at all and only relays
/// the two browsers' handshake to each other - see [`p2p`]. An absent field reads as `Sfu`, so a
/// client that predates the field keeps the behaviour it was built against.
#[derive(Serialize, Deserialize, Debug, Clone, Copy, PartialEq, Eq, Default)]
#[serde(rename_all = "lowercase")]
enum RoomMode {
    #[default]
    Sfu,
    P2p,
}

impl RoomMode {
    fn as_str(self) -> &'static str {
        match self {
            RoomMode::Sfu => "sfu",
            RoomMode::P2p => "p2p",
        }
    }
}

/// How often the socket loop pings an idle client. The host nginx in front of production closes a
/// proxied socket after 60 s without a read from upstream (no `proxy_read_timeout` is set there,
/// realtime-media-feasibility section 9, 4a), and a peer-to-peer call sends NO signalling once ICE
/// has connected - so without this, every 1:1 call would lose its socket a minute in.
///
/// IT IS ALSO THE LIVENESS PROOF (CALL-WIFI, 2026-10-19). A phone whose Wi-Fi goes off leaves a
/// HALF-OPEN socket: the server's ping write lands in the kernel buffer and "succeeds" for minutes,
/// so a write error never came and the seat was never marked away. Measured on the bench: the
/// partner's ICE restart offer was relayed into that dead socket, and after a 90 s outage the
/// partner sat on "Reconnexion..." until its own hang-up. Now the peer must ANSWER: a socket that
/// let [`MISSED_PONGS_LIMIT`] pings go by without sending a single frame is ended as
/// `keepalive-lost`, which keeps a p2p seat for a resume like any network failure. Overridden by
/// `CALL_KEEPALIVE_MS` (the tests' only use).
///
/// A browser answers a Ping from its network stack while its process RUNS - a throttled background
/// tab included. A SUSPENDED process (a phone app the OS froze, screen locked or backgrounded)
/// answers nothing: such a call now becomes `keepalive-lost` 20-30 s in and `PeerLeft` for the
/// partner a grace later - a behaviour change owed a reading on both phones (CALL-L1).
const DEFAULT_KEEPALIVE: std::time::Duration = std::time::Duration::from_secs(10);

/// Pings in a row a socket may leave unanswered before it is held dead: one can cross a slow
/// moment, two in a row is a peer that is gone. A COUNT of ticks, so detection takes at most
/// `(MISSED_PONGS_LIMIT + 1) x keepalive` (30 s by default) after the peer's last frame.
const MISSED_PONGS_LIMIT: u32 = 2;

/// What one bounded write of the socket loop came to.
#[derive(Debug, PartialEq)]
enum WriteOutcome<E> {
    Sent,
    Failed(E),
    /// Not taken within the bound: the peer reads nothing and the TCP window is full.
    NotTaken,
}

/// Bounds one write of the socket loop by `bound` (one keepalive period). A peer that stops
/// READING fills the TCP window, and an unbounded write then parks the loop - and with it the
/// keepalive tick that would have held the peer dead - for as long as the kernel keeps the
/// connection. Every write the loop makes goes through here.
async fn bounded_write<E>(
    bound: std::time::Duration,
    write: impl std::future::Future<Output = Result<(), E>>,
) -> WriteOutcome<E> {
    match tokio::time::timeout(bound, write).await {
        Ok(Ok(())) => WriteOutcome::Sent,
        Ok(Err(e)) => WriteOutcome::Failed(e),
        Err(_) => WriteOutcome::NotTaken,
    }
}

/// Reads the keepalive period from `CALL_KEEPALIVE_MS`; absent or not a positive number of
/// milliseconds, the default stands (a bad value is logged).
fn keepalive_from(raw: Option<String>) -> std::time::Duration {
    match raw.as_deref().map(str::trim) {
        None | Some("") => DEFAULT_KEEPALIVE,
        Some(v) => match v.parse::<u64>() {
            Ok(ms) if ms > 0 => std::time::Duration::from_millis(ms),
            _ => {
                error!(
                    "CALL_KEEPALIVE_MS={:?} is not a positive number of milliseconds - using the default {} s",
                    v,
                    DEFAULT_KEEPALIVE.as_secs()
                );
                DEFAULT_KEEPALIVE
            }
        },
    }
}

/// The largest signalling frame accepted. The biggest legitimate one is an SDP offer, a few KiB
/// for audio and well under 16 KiB with video; the library default (64 MiB) would let one socket
/// make the server buffer, parse and - in peer-to-peer mode - forward a frame of that size.
const MAX_SIGNAL_MESSAGE_BYTES: usize = 64 * 1024;

/// Payload for short-lived room access tokens (issued by chat-delivery-service).
#[derive(Serialize, Deserialize)]
struct RoomClaims {
    /// ID of the room the token grants access to.
    room_id: String,
    /// User ID of the token holder.
    sub: String,
    /// The conversation the room was opened in. chat-delivery-service binds the room to it at
    /// `initiate` and signs only that value, so a peer-to-peer room seats two holders of the SAME
    /// group and nobody else (see [`p2p::P2pRoom::join`]).
    group_id: String,
    exp: usize,
    /// Present only on a RESUME token, minted here at `Joined`: the seat (peer id) its holder may
    /// take back. chat-delivery-service never sets it, so its tokens can only seat, never resume.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    seat: Option<String>,
    /// How many users the room may seat, signed by chat-delivery-service at `initiate` from what
    /// the call is: 2 for a 1:1 call (also when absent - every token older than group calls),
    /// the mesh cap for a group call (4 in audio, 3 in video, WP-GC2), the relay's own cap for a
    /// group call that goes through the SFU. Enforced here, so a user past it is refused by the
    /// server, never by a client's good manners ([`p2p::P2pRoom::join`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    max_seats: Option<usize>,
    /// The mode chat-delivery-service decided the room carries its call in (WP-GC4: a group call
    /// through the relay is `sfu`). A `Join` naming another mode is refused `mode-mismatch`, so a
    /// client cannot take a relayed group call into a mesh, or the reverse. Absent on every token
    /// older than the relay leg, and on a 1:1 call's: the client's `Join` decides, as before.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    mode: Option<RoomMode>,
    /// Present only on a HAND-OFF token, minted by a replica leaving with a room that never paired
    /// ([`p2p_hand_off`]): the Join it carries seats afresh, like chat-delivery-service's token,
    /// and the flag only names the arrival in the log of the replica that receives it.
    #[serde(default, skip_serializing_if = "is_false")]
    handoff: bool,
}

/// How long a resume token lives: the longest call chat-delivery-service counts (its room binding
/// is the 60 s ring window plus 4 h). Past it the call is over by that service's own horizon.
const RESUME_TOKEN_TTL_SECS: u64 = 4 * 60 * 60;

/// How long an AWAY seat is kept for its device to resume, unless `CALL_P2P_SEAT_GRACE_SEC` says
/// otherwise. It must outlast the client's reconnection ladder (`CALL_SIGNALLING_RESUME_ATTEMPTS`
/// in `CallService.ts`: five attempts, the last one 31 s after the loss) with room for a slow
/// handshake. This is a RESOURCE bound, not a verdict: a wrong value only ends a dead call earlier
/// or later, and a resume after it is refused `call-over`, which the client reads as the end.
const DEFAULT_P2P_SEAT_GRACE: std::time::Duration = std::time::Duration::from_secs(60);

/// `serde` helper: a `false` flag is left out of the frame, so older clients see no new field.
fn is_false(b: &bool) -> bool {
    !*b
}

/// Reads the away-seat grace from `CALL_P2P_SEAT_GRACE_SEC`. An unparseable value is refused with
/// a line and the default stands, so a typo cannot silently become "no grace at all".
fn seat_grace_from(raw: Option<String>) -> std::time::Duration {
    match raw.as_deref().map(str::trim) {
        None | Some("") => DEFAULT_P2P_SEAT_GRACE,
        Some(v) => match v.parse::<u64>() {
            Ok(secs) => std::time::Duration::from_secs(secs),
            Err(_) => {
                error!(
                    "CALL_P2P_SEAT_GRACE_SEC={:?} is not a number of seconds - using the default {} s",
                    v,
                    DEFAULT_P2P_SEAT_GRACE.as_secs()
                );
                DEFAULT_P2P_SEAT_GRACE
            }
        },
    }
}

/// Query parameters for the WebSocket upgrade endpoint.
///
/// `token`: JWT access token fallback for Tauri Android/mobile, where the WebView
/// cookie is not sent on cross-origin WebSocket upgrades. Used only when the
/// `canari_ws_token` cookie is absent (same pattern as chat-gateway).
#[derive(Deserialize)]
struct AuthParams {
    token: Option<String>,
    /// A single-use ticket (`socket_ticket`) INSTEAD of the token: read first and alone.
    ticket: Option<String>,
}

struct AppState {
    rooms: DashMap<RoomId, Arc<Room>>,
    /// Peer-to-peer rooms. Separate from `rooms` because they hold no peer connection, and so are
    /// never reaped on a clock: each one is removed by the socket loop of its last peer, the
    /// moment that socket ends, so its lifetime is exactly the lifetime of its sockets.
    p2p_rooms: DashMap<RoomId, Arc<P2pRoom>>,
    /// What an ACCESS token is verified with: core-service's public key, and the HS256 secret only
    /// while the rolling window is open ([`access_token`]).
    access_keys: AccessKeys,
    /// The Redis the socket ticket's single use and the credential counters are written to. `None`
    /// when `REDIS_URL` is unset: a ticket is then refused (single use cannot be proven).
    redis: Option<redis::Client>,
    /// Secret shared with chat-delivery-service to sign and verify room access tokens.
    call_room_secret: String,
    /// How long an away p2p seat waits for its device - see [`DEFAULT_P2P_SEAT_GRACE`].
    p2p_seat_grace: std::time::Duration,
    /// Ping period, and the unit of the liveness proof - see [`DEFAULT_KEEPALIVE`].
    keepalive: std::time::Duration,
    /// The origins a socket upgrade may come from ([`origin`]), read from `ALLOW_ORIGIN`.
    upgrade_origins: origin::UpgradeOrigins,
    /// Says an origin's refused upgrades once, then at each power of ten of their count.
    refused_origins: log_repeat::RepeatCounter,
    /// Set once, when this replica is told to stop: from then on a p2p room that has never paired
    /// is handed to the replica that replaces this one ([`hand_off_unpaired_rooms`]). A LOCK, not
    /// an atomic: a fresh p2p `Join` holds the read side across its seating and its own reading of
    /// the flag, and the sweep takes the write side to set it, so every room seated here is either
    /// seen by the sweep or hands itself off - never neither.
    draining: std::sync::RwLock<bool>,
    /// Handed-off seats whose socket task has not ended yet: their hand-off `Joined` and Close may
    /// still be on the way. Counted in the drain, so the process never leaves before them - a
    /// seat out of the room table is not a socket that has been told ([`p2p_hand_off`]).
    handing_off: Arc<std::sync::atomic::AtomicUsize>,
    /// Where the emptied-room statement of a GROUP call goes ([`room_end`]); `None` when
    /// `CHAT_DELIVERY_URL` is not set, which the boot says.
    room_end: Option<room_end::RoomEndSink>,
    /// The open signalling sockets, and the signal that closes those of a suspended account
    /// ([`suspension`]): the same event and catch-up as chat-gateway's chat sockets.
    suspension: Arc<suspension::Suspension<SignalMessage>>,
}

struct Room {
    /// Who holds the room's seats, under its cap ([`sfu_seats`]). A std mutex, never held across an
    /// await: a seat is reserved in one synchronous step, while the room map's entry is held.
    seats: std::sync::Mutex<SfuSeats>,
    tracks: Mutex<Vec<PublishedTrack>>,
    /// Each peer's context behind an `Arc`, so a handler clones it out and drops the map's shard
    /// guard BEFORE any await: a DashMap guard held across an await can deadlock a task on the
    /// same worker thread that takes the same shard (`insert`, `remove`).
    peers: DashMap<PeerId, Arc<PeerContext>>,
    /// Per-peer generation counter to debounce renegotiation (audio + video = one offer).
    renegotiate_gen: DashMap<PeerId, u64>,
    /// Peers owed a renegotiation that could not be offered because a negotiation was in flight
    /// (`have-remote-offer`): offered as soon as that negotiation returns to `stable`.
    renegotiate_pending: DashMap<PeerId, ()>,
    /// Last signal activity timestamp - used to evict stale rooms.
    last_activity: std::sync::Mutex<std::time::Instant>,
}

struct PeerContext {
    pc: Arc<RTCPeerConnection>,
    notify_tx: mpsc::Sender<SignalMessage>,
    /// Trickle ICE from the browser may arrive before the Offer is applied.
    pending_ice_candidates: Mutex<Vec<RTCIceCandidateInit>>,
    /// The server's record of this peer's call. Shared with the socket loop, which outlives
    /// the entry in `Room.peers` and is what finally emits it.
    ledger: Arc<CallLedger>,
}

/// The per-socket state `handle_signal` may set: which room this peer joined, and the ledger
/// recording it. Both live on the socket loop's stack rather than only in the room, because
/// the loop must still be able to close the record after the peer has been removed from the
/// room - which is exactly what happens when another device evicts it.
struct PeerSession {
    room_id: Option<RoomId>,
    ledger: Option<Arc<CallLedger>>,
    /// The mode of the room joined; meaningful only once `room_id` is set.
    mode: RoomMode,
}

/// One handed-off seat counted in [`AppState::handing_off`] for as long as this value lives.
///
/// RAII, so the count cannot leak: [`hand_seat_off`] creates it (the increment) and parks it on the
/// seat's [`CallLedger`], which the socket task's session owns - the seat itself has just left the
/// room - so it drops (the decrement) when that task ends, however it ends: a return, a panic, an
/// abort. If the socket ended first (its own cause won the record), the hand-off drops it at once.
/// The counter is its own `Arc`, not the whole state: a ledger holding the state would be a cycle
/// through any room still naming that ledger.
struct HandOffHold(Arc<std::sync::atomic::AtomicUsize>);

impl HandOffHold {
    fn new(count: &Arc<std::sync::atomic::AtomicUsize>) -> Self {
        count.fetch_add(1, Ordering::SeqCst);
        Self(count.clone())
    }
}

impl Drop for HandOffHold {
    fn drop(&mut self) {
        self.0.fetch_sub(1, Ordering::SeqCst);
    }
}

/// Why a peer's SFU session ended.
///
/// These tokens are read by the cross-client campaign, so they are a contract and must not
/// drift - see `docs/wiki/services/call-service.md`. The distinctions are the point: before
/// this existed, a user hanging up and a socket dying mid-call left the SAME empty log, and no
/// client's own log can tell them apart either.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Disposition {
    /// The client sent a WebSocket Close frame: a deliberate hangup.
    ClientClose,
    /// The socket failed without a Close frame - the network went away mid-call.
    TransportError,
    /// The stream ended with neither a Close frame nor an error (a hard-killed client).
    StreamEnded,
    /// The peer exceeded the signal rate limit and we disconnected it.
    RateLimited,
    /// We could not write to the socket: the client is no longer reading.
    SendFailed,
    /// Another device of the same user joined this room and replaced this peer.
    SiblingEvicted,
    /// The room was reclaimed after 30 min of signal silence with this peer still in it.
    RoomReaped,
    /// P2P: the same device took its seat back on a new socket before this one was seen to die.
    Resumed,
    /// The peer answered none of the last keepalive pings: a half-open socket, the network gone.
    KeepaliveLost,
    /// P2P: this replica was told to stop while the room had never paired, and handed the seat to
    /// the replica that replaces it - the socket was closed with a token that seats it there.
    HandedOff,
    /// The account was suspended while the socket was open: closed with 4403, the seat released.
    AccountSuspended,
}

impl Disposition {
    /// Stable grep token. Changing one invalidates every campaign row that read it.
    fn as_str(self) -> &'static str {
        match self {
            Disposition::ClientClose => "client-close",
            Disposition::TransportError => "transport-error",
            Disposition::StreamEnded => "stream-ended",
            Disposition::RateLimited => "rate-limited",
            Disposition::SendFailed => "send-failed",
            Disposition::SiblingEvicted => "sibling-evicted",
            Disposition::RoomReaped => "room-reaped",
            Disposition::Resumed => "resumed",
            Disposition::KeepaliveLost => "keepalive-lost",
            Disposition::HandedOff => "handed-off",
            Disposition::AccountSuspended => "account-suspended",
        }
    }

    /// True when the design intends this ending. Everything else is a defect until shown
    /// otherwise, so the summary is emitted at a level that accuses: a record nobody's eye is
    /// drawn to is a record read a day late.
    fn is_expected(self) -> bool {
        matches!(
            self,
            Disposition::ClientClose
                | Disposition::SiblingEvicted
                | Disposition::Resumed
                | Disposition::HandedOff
                | Disposition::AccountSuspended
        )
    }

    /// Whether a p2p seat SURVIVES this ending, away, for its device to resume. Only the network
    /// failing does: a Close frame is a hangup, and a rate limit is the server's own decision.
    fn keeps_p2p_seat(self) -> bool {
        matches!(
            self,
            Disposition::TransportError
                | Disposition::StreamEnded
                | Disposition::SendFailed
                | Disposition::KeepaliveLost
        )
    }
}

/// Increments a ledger counter. `Relaxed` is correct: nothing branches on these, and they are
/// read once at session end, after every callback that touched them is gone.
fn bump(counter: &AtomicU32) {
    counter.fetch_add(1, Ordering::Relaxed);
}

fn count(counter: &AtomicU32) -> u32 {
    counter.load(Ordering::Relaxed)
}

/// The server's record of one peer's time in a room, from `Join` to the socket closing.
///
/// A call failure is seen half by each client, and neither half is evidence: the caller says
/// "it never rang", the callee says "I answered and nothing happened", and no client log can
/// say which frame failed to arrive. This is the third witness, and the only one that sees
/// both sides. It counts what crossed the SFU in each direction so ONE line separates causes
/// indistinguishable from either end - a client that never offered, an offer whose answer
/// could not be sent back, ICE gathered on one side only, and a session that connected from
/// one that merely lasted.
///
/// The counters are atomics because the ICE, track and RTCP callbacks each run on their own
/// task; the three `Mutex` fields are written at most a handful of times per session.
struct CallLedger {
    /// The room, which is also the `callId` used by chat-delivery-service's ring fan-out - the
    /// two services' logs join on this value and on nothing else.
    room_id: RoomId,
    peer_id: PeerId,
    /// Which design carried this session. In `P2p` the server never sees ICE, so the record
    /// reports `paired_ms` (when the other party arrived) instead of `connected_ms` - printing an
    /// ICE figure this service cannot measure would be a column answering a question it was not
    /// written for.
    mode: RoomMode,
    /// When `Join` was accepted.
    joined: std::time::Instant,
    /// SFU: first moment ICE reported a usable pair. P2P: first moment the room held both
    /// parties. `None` means media never flowed (SFU) or nobody ever came (P2P).
    connected: std::sync::Mutex<Option<std::time::Instant>>,
    /// Last ICE connection state seen, so the record says how negotiation ended.
    ice_state: std::sync::Mutex<Option<String>>,
    /// Set once - see [`CallLedger::end`].
    disposition: std::sync::Mutex<Option<Disposition>>,
    /// While this seat's socket is being told of its hand-off: keeps it counted in the drain until
    /// the last owner of this ledger - the socket task's session - lets go ([`HandOffHold`]).
    hand_off_hold: std::sync::Mutex<Option<HandOffHold>>,
    /// Offers received from this client. The client always offers first, so `offer_in=0` on a
    /// session that lasted is a client that joined and then never negotiated.
    offers_in: AtomicU32,
    /// Answers handed back, counted when the frame reaches the socket writer.
    answers_out: AtomicU32,
    /// Renegotiation offers pushed to this client after someone else published a track.
    offers_out: AtomicU32,
    /// Answers to those renegotiation offers. `offer_out > answer_in` is a client that stopped
    /// answering - a failure neither client can see from its own side.
    answers_in: AtomicU32,
    /// Trickle candidates received from this client.
    ice_in: AtomicU32,
    /// Of those, the ones held back because the SDP had not been applied yet.
    ice_in_buffered: AtomicU32,
    /// Of those, the ones the ICE agent refused, plus any dropped to the buffer cap.
    ice_in_failed: AtomicU32,
    /// Candidates the SFU gathered and handed to this client.
    ice_out: AtomicU32,
    /// Of those, the ones that never reached the socket writer.
    ice_out_failed: AtomicU32,
    /// Tracks this peer published into the room.
    tracks_published: AtomicU32,
    /// Tracks of other peers this peer was subscribed to.
    tracks_subscribed: AtomicU32,
}

impl CallLedger {
    fn new(room_id: RoomId, peer_id: PeerId, mode: RoomMode) -> Self {
        Self {
            room_id,
            peer_id,
            mode,
            joined: std::time::Instant::now(),
            connected: std::sync::Mutex::new(None),
            ice_state: std::sync::Mutex::new(None),
            disposition: std::sync::Mutex::new(None),
            hand_off_hold: std::sync::Mutex::new(None),
            offers_in: AtomicU32::new(0),
            answers_out: AtomicU32::new(0),
            offers_out: AtomicU32::new(0),
            answers_in: AtomicU32::new(0),
            ice_in: AtomicU32::new(0),
            ice_in_buffered: AtomicU32::new(0),
            ice_in_failed: AtomicU32::new(0),
            ice_out: AtomicU32::new(0),
            ice_out_failed: AtomicU32::new(0),
            tracks_published: AtomicU32::new(0),
            tracks_subscribed: AtomicU32::new(0),
        }
    }

    /// Records the first ICE connection and returns how long it took - ONCE. Later calls
    /// return `None`, so a connection that flaps and recovers cannot re-log a first connect.
    fn mark_connected(&self) -> Option<std::time::Duration> {
        let mut guard = self.connected.lock().ok()?;
        if guard.is_some() {
            return None;
        }
        let now = std::time::Instant::now();
        *guard = Some(now);
        Some(now.duration_since(self.joined))
    }

    fn set_ice_state(&self, state: &str) {
        if let Ok(mut guard) = self.ice_state.lock() {
            *guard = Some(state.to_string());
        }
    }

    /// Records why the session ended, keeping the FIRST cause. An evicted peer still sends a
    /// Close frame a moment later, and a reaped room's socket still errors out afterwards;
    /// recording the last event would report the consequence and hide the cause. Returns
    /// whether this call is the one that set it.
    fn end(&self, disposition: Disposition) -> bool {
        match self.disposition.lock() {
            Ok(mut guard) if guard.is_none() => {
                *guard = Some(disposition);
                true
            }
            _ => false,
        }
    }

    fn disposition(&self) -> Option<Disposition> {
        self.disposition.lock().ok().and_then(|g| *g)
    }

    /// How long the peer held the room, in milliseconds.
    fn session_ms(&self) -> u128 {
        self.joined.elapsed().as_millis()
    }

    /// Milliseconds since ICE connected, or `None` when it never did. Read together with
    /// `session_ms`, this is the pair that separates "the call was short" from "the call never
    /// happened" - a session can last a minute with nothing here, and only these two figures
    /// side by side say which one the user actually saw.
    fn connected_ms(&self) -> Option<u128> {
        self.connected
            .lock()
            .ok()
            .and_then(|g| *g)
            .map(|at| at.elapsed().as_millis())
    }

    /// The ICE counts alone, for the line emitted when negotiation reaches a terminal state -
    /// which is where they answer a question. Candidates gathered on both sides with no pair
    /// formed is a TURN fault; `ice_in=0` is a client that never trickled; and those two are
    /// indistinguishable from either client's own log.
    fn ice_counters(&self) -> String {
        format!(
            "ice_in={} ice_buffered={} ice_in_failed={} ice_out={} ice_out_failed={}",
            count(&self.ice_in),
            count(&self.ice_in_buffered),
            count(&self.ice_in_failed),
            count(&self.ice_out),
            count(&self.ice_out_failed),
        )
    }

    /// Every counter, with no clock in it, so a test can pin it exactly.
    fn counters(&self) -> String {
        format!(
            "offer_in={} answer_out={} offer_out={} answer_in={} {} tracks_pub={} tracks_sub={}",
            count(&self.offers_in),
            count(&self.answers_out),
            count(&self.offers_out),
            count(&self.answers_in),
            self.ice_counters(),
            count(&self.tracks_published),
            count(&self.tracks_subscribed),
        )
    }

    /// The one line the campaign greps for. `connected_ms=-` is not a missing value: it is the
    /// statement that media never flowed, and it is the field to read first.
    fn summary(&self) -> String {
        if self.mode == RoomMode::P2p {
            // `paired_ms=-` is the statement that the other party never arrived. Whether media
            // then flowed is the clients' to say: ICE ran between them, not through here.
            return format!(
                "[call] session end room={} peer={} mode=p2p disposition={} duration_ms={} paired_ms={} {}",
                self.room_id,
                self.peer_id,
                self.disposition().map(Disposition::as_str).unwrap_or("unknown"),
                self.session_ms(),
                self.connected_ms()
                    .map(|ms| ms.to_string())
                    .unwrap_or_else(|| "-".to_string()),
                self.counters(),
            );
        }
        format!(
            "[call] session end room={} peer={} disposition={} duration_ms={} connected_ms={} ice_state={} {}",
            self.room_id,
            self.peer_id,
            self.disposition().map(Disposition::as_str).unwrap_or("unknown"),
            self.session_ms(),
            self.connected_ms()
                .map(|ms| ms.to_string())
                .unwrap_or_else(|| "-".to_string()),
            self.ice_state
                .lock()
                .ok()
                .and_then(|g| g.clone())
                .unwrap_or_else(|| "none".to_string()),
            self.counters(),
        )
    }

    /// Emits the record at a level matching what it says. An unexpected ending accuses, and an
    /// unclassified one (`disposition=unknown`) is a hole in this file, not in the call.
    fn emit(&self) {
        if self
            .disposition()
            .map(Disposition::is_expected)
            .unwrap_or(false)
        {
            info!("{}", self.summary());
        } else {
            warn!("{}", self.summary());
        }
    }
}

/// A track being forwarded by the SFU, kept with a handle to its publisher so we can
/// request keyframes on demand (the SFU forwards opaque E2E-encrypted RTP and cannot
/// detect when a keyframe is needed).
struct PublishedTrack {
    /// The peer that publishes it: its tracks leave the room with it ([`drop_publisher_tracks`]).
    publisher: PeerId,
    local: Arc<TrackLocalStaticRTP>,
    /// Publisher's PeerConnection (Weak to avoid a reference cycle with its callbacks).
    publisher_pc: std::sync::Weak<RTCPeerConnection>,
    /// SSRC of the publisher's remote track, used as the PLI media ssrc.
    media_ssrc: u32,
    is_video: bool,
    /// Last time a keyframe (PLI) was requested for this track. Shared by the on-demand
    /// forwarders and the periodic recovery net so they coalesce instead of both nudging.
    last_pli: Arc<std::sync::Mutex<std::time::Instant>>,
}

/// Records that a keyframe was just requested, so the periodic recovery net can stay
/// quiet while on-demand PLIs are already flowing.
fn mark_pli_sent(last_pli: &Arc<std::sync::Mutex<std::time::Instant>>) {
    if let Ok(mut ts) = last_pli.lock() {
        *ts = std::time::Instant::now();
    }
}

/// Asks a publisher for a video keyframe a few times over ~1.5 s. Needed when a new
/// subscriber attaches to an already-running video track (it joined after the last
/// keyframe and would otherwise only get undecodable delta frames). No-op once the
/// publisher's PeerConnection is gone.
fn request_keyframe_burst(
    publisher_pc: std::sync::Weak<RTCPeerConnection>,
    media_ssrc: u32,
    last_pli: Arc<std::sync::Mutex<std::time::Instant>>,
) {
    tokio::spawn(async move {
        for delay_ms in [0u64, 300, 800, 1500] {
            if delay_ms > 0 {
                tokio::time::sleep(std::time::Duration::from_millis(delay_ms)).await;
            }
            match publisher_pc.upgrade() {
                Some(pc) => {
                    let _ = pc
                        .write_rtcp(&[Box::new(PictureLossIndication {
                            sender_ssrc: 0,
                            media_ssrc,
                        })])
                        .await;
                    mark_pli_sent(&last_pli);
                }
                None => break,
            }
        }
    });
}

/// Forwards a subscriber's keyframe requests (PLI/FIR) to the track's publisher.
/// On-demand keyframe generation: when a subscriber's decoder needs an IDR (packet
/// loss, late join), its browser sends RTCP feedback on the SFU's sender; we relay a
/// PLI to the publisher so it emits a keyframe only when actually needed - far cheaper
/// than blindly forcing keyframes on a timer (which wastes relay bandwidth and degrades
/// quality). The SFU can't read the encrypted media, but RTCP feedback is unencrypted.
fn forward_pli_from_subscriber(
    sender: Arc<RTCRtpSender>,
    publisher_pc: std::sync::Weak<RTCPeerConnection>,
    media_ssrc: u32,
    last_pli: Arc<std::sync::Mutex<std::time::Instant>>,
) {
    tokio::spawn(async move {
        while let Ok((packets, _)) = sender.read_rtcp().await {
            let wants_keyframe = packets.iter().any(|p| {
                let any = p.as_any();
                any.downcast_ref::<PictureLossIndication>().is_some()
                    || any.downcast_ref::<FullIntraRequest>().is_some()
            });
            if !wants_keyframe {
                continue;
            }
            match publisher_pc.upgrade() {
                Some(pc) => {
                    info!(
                        "[keyframe] relaying subscriber PLI to publisher ssrc={}",
                        media_ssrc
                    );
                    let _ = pc
                        .write_rtcp(&[Box::new(PictureLossIndication {
                            sender_ssrc: 0,
                            media_ssrc,
                        })])
                        .await;
                    mark_pli_sent(&last_pli);
                }
                None => break,
            }
        }
        info!("[keyframe] PLI forward loop ended for ssrc={}", media_ssrc);
    });
}

/// Slow recovery net: nudges one video keyframe from the publisher every few seconds.
/// On-demand PLI forwarding (forward_pli_from_subscriber) is the primary mechanism, but a
/// relayed PLI can itself be dropped on the lossy TURN path - leaving a subscriber frozen
/// on its last decodable frame indefinitely (the classic "video freezes after ~2 s" on a
/// constrained mobile uplink). A low-frequency timer bounds any freeze to a few seconds
/// without the bandwidth cost or starvation of a fast periodic PLI. Spawned once per
/// published video track; stops when the publisher's PeerConnection is gone.
fn periodic_keyframe_recovery(
    publisher_pc: std::sync::Weak<RTCPeerConnection>,
    media_ssrc: u32,
    last_pli: Arc<std::sync::Mutex<std::time::Instant>>,
) {
    tokio::spawn(async move {
        let period = std::time::Duration::from_secs(3);
        let mut interval = tokio::time::interval(period);
        // First tick fires immediately; skip it (the initial keyframe burst already covers t=0).
        interval.tick().await;
        loop {
            interval.tick().await;
            // Skip when an on-demand PLI (subscriber request / new-subscriber burst) was
            // relayed within the last period: it already refreshed the keyframe, so nudging
            // again would just waste relay bandwidth. Only fire when the channel went quiet.
            let recent = last_pli
                .lock()
                .map(|ts| ts.elapsed() < period)
                .unwrap_or(false);
            if recent {
                continue;
            }
            match publisher_pc.upgrade() {
                Some(pc) => {
                    let _ = pc
                        .write_rtcp(&[Box::new(PictureLossIndication {
                            sender_ssrc: 0,
                            media_ssrc,
                        })])
                        .await;
                    mark_pli_sent(&last_pli);
                }
                None => break,
            }
        }
    });
}

#[derive(Serialize, Deserialize, Debug, Clone)]
#[serde(tag = "type")]
enum SignalMessage {
    /// Client must supply a `room_token` issued by chat-delivery-service to prove group membership.
    Join {
        room_id: String,
        room_token: Option<String>,
        /// `"p2p"` for a peer-to-peer room; absent means `"sfu"` (see [`RoomMode`]).
        #[serde(default)]
        mode: RoomMode,
    },
    /// Sent when the peer is registered and ready to receive Offer/Answer signaling.
    Joined {
        room_id: String,
        /// P2P only: a room token naming THIS seat (claim `seat`), so this device can take the
        /// seat back after its socket dies without a Close frame - see [`p2p::P2pRoom::resume`].
        /// A fresh one comes with every `Joined`, a resume's included.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        resume_token: Option<String>,
        /// How many seats OTHER users hold in the room at this join, an away seat counted (it may
        /// resume): stated on every SFU join and every p2p join. A FACT, so a client that ANSWERED
        /// a group call can tell an empty room - every other participant already left - from a
        /// pairing still to come, without a timer. `0` on the caller's first join is the room empty
        /// by design. Ignored by a client older than the field.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        others: Option<usize>,
        /// `true` only on the `Joined` of a HAND-OFF ([`hand_seat_off`]): this replica is leaving,
        /// the socket is about to be closed, and the seat is carried by the token to the replica
        /// that replaces this one. The client then re-joins AT ONCE instead of climbing its ladder
        /// from the first rung, so the window in which a member answering on the new replica finds
        /// the room without its caller is the re-join's own round trip. Absent (false) everywhere
        /// else; a client older than the field ignores it.
        #[serde(default, skip_serializing_if = "is_false")]
        handoff: bool,
    },
    /// P2P only, server -> client: the room now holds both parties. `initiator` makes the offer
    /// and is the impolite side; the other answers and yields on a collision. Sent again to the
    /// remaining peer when the other party's device is replaced, so it renegotiates from scratch.
    PeerReady {
        initiator: bool,
        /// `true` when this pairing follows a RESUME of a pair that had already been formed: keep
        /// the peer connection, and the initiator restarts ICE if the media path is down. Absent
        /// (false) means build the peer connection from nothing.
        #[serde(default, skip_serializing_if = "is_false")]
        resumed: bool,
        /// Mesh: the user this pairing is WITH - one `PeerReady` per other participant. Sent in a
        /// two-seat room too; a client older than the mesh ignores the field. Always a USER id,
        /// never a device: a user's replaced device is re-announced under the SAME `peer`, with
        /// `resumed` false (one device per user, `p2p.rs`).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        peer: Option<String>,
    },
    /// P2P only, server -> client: the other party's socket is gone (or this device was replaced
    /// by another of the same user), or its away seat was never resumed. The call is over.
    PeerLeft {
        /// Mesh: the user who left; the call goes on with the others. Absent when it is THIS
        /// device that is out of the call (replaced by a sibling, or resumed into a call that is
        /// over) - which, in a two-seat room, is also what the other party leaving always meant.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        peer: Option<String>,
    },
    /// P2P only, server -> client: the other party's socket died WITHOUT a Close frame. Its seat
    /// is kept for the grace; the call goes on, and a `PeerReady { resumed }` or a `PeerLeft`
    /// follows.
    PeerAway {
        /// Mesh: the user whose socket died; its seat is kept for the grace.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        peer: Option<String>,
        /// How that socket ended, as the server recorded it ([`Disposition::as_str`]: a
        /// `transport-error` reset, a `keepalive-lost` half-open socket, a `send-failed` reader
        /// that stopped reading...). The one witness that saw the other party's socket die tells
        /// the party left behind WHY, so its own report can name it. Absent when unknown; a client
        /// older than the field ignores it.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        disposition: Option<String>,
    },
    /// P2P only, server -> client: the `Join` was refused, and why, so the client fails at once
    /// with a reason instead of waiting out its Join timeout.
    Refused { reason: String },
    /// P2P only, client -> server -> partner, relayed verbatim: the POLITE side's media path is
    /// down and it cannot restart ICE itself (only the initiator offers), so it asks the initiator
    /// to. Bounded by the asker's own restart budget.
    IceRestartRequest {
        /// Mesh: the user this frame is FOR, named by its sender. Absent on the 1:1 wire, where a
        /// two-seat room routes it to the one other party ([`p2p::P2pRoom::route`]).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        /// Mesh: the user this frame came FROM, stamped by the relay - whatever a client wrote here
        /// is replaced, so no participant can speak as another. Absent on server-originated frames.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
    /// P2P only, client -> server -> partner, relayed verbatim: the SENDER's operating system took
    /// its microphone (`suspended: true`: the capture track went `muted`, which is not the user's
    /// mute button) or gave it back (`false`). The partner hears nothing in between and has no
    /// other way to tell that from a silent speaker or a lost path; only the sender knows, so the
    /// sender says it (WP-C-BG-I, calls.md).
    MicSuspended {
        suspended: bool,
        /// Mesh: the user this frame is FOR, named by its sender. Absent on the 1:1 wire, where a
        /// two-seat room routes it to the one other party ([`p2p::P2pRoom::route`]).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        /// Mesh: the user this frame came FROM, stamped by the relay - whatever a client wrote here
        /// is replaced, so no participant can speak as another. Absent on server-originated frames.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
    /// Server-internal, never on the wire: tells a socket loop to send a Close frame and end -
    /// the seat it held was resumed by the same device on a new socket.
    #[serde(skip)]
    Shutdown,
    /// Server-internal, never on the wire: tells a socket loop to send a Close frame 4403
    /// `ACCOUNT_SUSPENDED` and end - the account was suspended while the socket was open.
    #[serde(skip)]
    AccountSuspended,
    Offer {
        sdp: String,
        /// Mesh: the user this frame is FOR, named by its sender. Absent on the 1:1 wire, where a
        /// two-seat room routes it to the one other party ([`p2p::P2pRoom::route`]).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        /// Mesh: the user this frame came FROM, stamped by the relay - whatever a client wrote here
        /// is replaced, so no participant can speak as another. Absent on server-originated frames.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
    Answer {
        sdp: String,
        /// Mesh: the user this frame is FOR, named by its sender. Absent on the 1:1 wire, where a
        /// two-seat room routes it to the one other party ([`p2p::P2pRoom::route`]).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        /// Mesh: the user this frame came FROM, stamped by the relay - whatever a client wrote here
        /// is replaced, so no participant can speak as another. Absent on server-originated frames.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
    IceCandidate {
        candidate: String,
        /// Mesh: the user this frame is FOR, named by its sender. Absent on the 1:1 wire, where a
        /// two-seat room routes it to the one other party ([`p2p::P2pRoom::route`]).
        #[serde(default, skip_serializing_if = "Option::is_none")]
        to: Option<String>,
        /// Mesh: the user this frame came FROM, stamped by the relay - whatever a client wrote here
        /// is replaced, so no participant can speak as another. Absent on server-originated frames.
        #[serde(default, skip_serializing_if = "Option::is_none")]
        from: Option<String>,
    },
}

impl SignalMessage {
    /// Frame name for logs. The payloads are whole SDP blobs and candidate strings, neither of
    /// which any log line should carry - what a reader needs is which frame it was.
    fn kind(&self) -> &'static str {
        match self {
            SignalMessage::Join { .. } => "join",
            SignalMessage::Joined { .. } => "joined",
            SignalMessage::Offer { .. } => "offer",
            SignalMessage::Answer { .. } => "answer",
            SignalMessage::IceCandidate { .. } => "ice",
            SignalMessage::PeerReady { .. } => "peer-ready",
            SignalMessage::PeerLeft { .. } => "peer-left",
            SignalMessage::PeerAway { .. } => "peer-away",
            SignalMessage::IceRestartRequest { .. } => "ice-restart-request",
            SignalMessage::MicSuspended { .. } => "mic-suspended",
            SignalMessage::Shutdown => "shutdown",
            SignalMessage::AccountSuspended => "account-suspended",
            SignalMessage::Refused { .. } => "refused",
        }
    }
}

/// Resolves the room a signal belongs to and refreshes that room's activity clock. Both misses
/// are named: a frame arriving before `Join` completed, or for a room that no longer exists, is
/// dropped - and a dropped frame with no line is exactly the half of a failure neither client
/// can see.
fn resolve_room(
    state: &Arc<AppState>,
    session: &PeerSession,
    peer_id: &str,
    frame: &str,
) -> Option<(RoomId, Arc<Room>)> {
    let Some(room_id) = session.room_id.clone() else {
        warn!(
            "[call] {} sent {} before Join completed - dropped",
            peer_id, frame
        );
        return None;
    };
    let Some(room) = state.rooms.get(&room_id).map(|r| r.value().clone()) else {
        warn!(
            "[call] {} sent {} for room {}, which no longer exists - dropped",
            peer_id, frame, room_id
        );
        return None;
    };
    if let Ok(mut ts) = room.last_activity.lock() {
        *ts = std::time::Instant::now();
    }
    Some((room_id, room))
}

/// Resolves this peer's own context inside its room. A signal for a peer the room no longer
/// holds is dropped; the drop is loud when nothing has yet said why the peer is gone, and quiet
/// when something has - an evicted device goes on trickling ICE for several seconds, and
/// repeating a cause the log already carries is noise rather than evidence.
fn resolve_peer(
    room: &Arc<Room>,
    session: &PeerSession,
    peer_id: &str,
    room_id: &str,
    frame: &str,
) -> Option<Arc<PeerContext>> {
    // Cloned out of the map: the shard guard is released here, never held across the caller's
    // awaits.
    if let Some(ctx) = room.peers.get(peer_id).map(|c| c.value().clone()) {
        return Some(ctx);
    }
    if !session_ended(session) {
        warn!(
            "[call] {} sent {} in room {} but is not registered in it - dropped",
            peer_id, frame, room_id
        );
    }
    None
}

/// The session's record already names why it ended (a resume, an eviction): later events of the
/// same socket are consequences, and must not be logged as fresh accusations.
fn session_ended(session: &PeerSession) -> bool {
    session
        .ledger
        .as_ref()
        .is_some_and(|l| l.disposition().is_some())
}

/// Records why a session ended on its ledger, when it has one. A socket that never completed a
/// `Join` has no ledger and no call to account for.
fn end_session(session: &PeerSession, disposition: Disposition) {
    if let Some(ledger) = &session.ledger {
        ledger.end(disposition);
    }
}

/// Validates the room-token secret read from `CALL_ROOM_SECRET`.
///
/// WHY AN ERROR AND NOT A WARNING: the join handler only checks the room token when this secret is
/// non-empty, so an empty one is not a weaker configuration but NO access control. Refusing to boot
/// makes the misconfiguration an outage that names the variable, instead of an open door.
fn require_room_secret(raw: Option<String>) -> anyhow::Result<String> {
    match raw.map(|v| v.trim().to_string()).filter(|v| !v.is_empty()) {
        Some(secret) => Ok(secret),
        None => {
            error!("CALL_ROOM_SECRET is not set or empty - refusing to start: room access control would be disabled");
            anyhow::bail!(
                "CALL_ROOM_SECRET must be set to a non-empty value (it signs the room tokens chat-delivery-service issues)"
            )
        }
    }
}

#[tokio::main]
async fn main() -> anyhow::Result<()> {
    tracing_subscriber::fmt::init();

    // The keys an access token is verified with (docs/wiki/sessions.md, "Access tokens are signed
    // with a private key"). `JWT_SECRET` is read only for the rolling window of HS256 tokens, so a
    // missing one is fine once the window is closed; an estate that could verify NOTHING does not start.
    let jwt_secret = std::env::var("JWT_SECRET").unwrap_or_default();
    let access_keys = AccessKeys::from_env(&jwt_secret, access_token::now_secs()).map_err(|e| {
        error!("{e}");
        anyhow::anyhow!(e)
    })?;

    // FAIL CLOSED: an empty secret used to switch room access control OFF, so any authenticated
    // user could join any room. Every estate sets it (env-manifest.tsv, the local compose), so the
    // service refuses to start rather than run open.
    let call_room_secret = require_room_secret(std::env::var("CALL_ROOM_SECRET").ok())?;

    // EVERY CLIENT OF THIS SOCKET IS A PAGE (the app's WebView opens it), so every upgrade names an
    // origin and an estate that lists none serves no call. Each compose file declares the variable;
    // reaching either branch below means the declaration was lost, and it is said as an accusation.
    let upgrade_origins = match std::env::var("ALLOW_ORIGIN") {
        Ok(raw) => origin::UpgradeOrigins::parse(&raw),
        Err(_) => origin::UpgradeOrigins::Wildcard,
    };
    if upgrade_origins == origin::UpgradeOrigins::Wildcard {
        error!(
            "ALLOW_ORIGIN is unset or '*': there is no list to match a page against, so every \
             socket upgrade that names an Origin will be REFUSED. Set ALLOW_ORIGIN to the origins \
             this estate serves its clients from."
        );
    }

    let room_end_sink = room_end::RoomEndSink::from_env(std::env::var("CHAT_DELIVERY_URL").ok());
    if room_end_sink.is_none() {
        info!(
            "CHAT_DELIVERY_URL is unset: an emptied group room is not stated to chat-delivery, so a \
             member's ring runs to its own window when the last two participants leave together"
        );
    }

    // Who is suspended: heard on Redis and asked of core-service, like chat-gateway. Missing wiring
    // is accused AT BOOT (the service keeps serving calls): the sockets of an account suspended
    // meanwhile would stay open.
    let core_suspensions = match (
        std::env::var("CORE_SERVICE_URL")
            .ok()
            .filter(|v| !v.is_empty()),
        std::env::var("INTERNAL_SECRET")
            .ok()
            .filter(|v| !v.is_empty()),
    ) {
        (Some(url), Some(secret)) => Some(suspension::CoreSuspensions::new(url, secret)),
        _ => {
            error!(
                "CORE_SERVICE_URL or INTERNAL_SECRET is not set - the open sockets of an account suspended while this replica is cut off from Redis stay open"
            );
            None
        }
    };
    let suspension = Arc::new(suspension::Suspension::new(
        core_suspensions,
        SignalMessage::AccountSuspended,
    ));
    let redis_client = match std::env::var("REDIS_URL").ok().filter(|v| !v.is_empty()) {
        Some(url) => {
            suspension::spawn_subscriber(url.clone(), suspension.clone());
            match redis::Client::open(url.as_str()) {
                Ok(client) => Some(client),
                Err(e) => {
                    error!("REDIS_URL is not usable for the socket tickets: {e} - every ticket is refused");
                    None
                }
            }
        }
        None => {
            error!(
                "REDIS_URL is not set - the signalling sockets of a suspended account are NOT closed by its suspension, and no socket ticket is redeemed"
            );
            None
        }
    };

    let state = Arc::new(AppState {
        rooms: DashMap::new(),
        p2p_rooms: DashMap::new(),
        access_keys,
        redis: redis_client,
        call_room_secret,
        p2p_seat_grace: seat_grace_from(std::env::var("CALL_P2P_SEAT_GRACE_SEC").ok()),
        keepalive: keepalive_from(std::env::var("CALL_KEEPALIVE_MS").ok()),
        upgrade_origins,
        refused_origins: log_repeat::RepeatCounter::new(256),
        draining: std::sync::RwLock::new(false),
        handing_off: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
        room_end: room_end_sink,
        suspension,
    });

    // Background task: evict rooms idle for more than 30 minutes.
    tokio::spawn(cleanup_stale_rooms(state.clone()));

    let app = Router::new()
        .route("/ws", get(ws_handler))
        .route("/api/health", get(health_handler))
        .with_state(state.clone());

    let port = std::env::var("PORT").unwrap_or_else(|_| "3004".to_string());
    let addr = format!("0.0.0.0:{}", port);
    let listener = tokio::net::TcpListener::bind(&addr).await?;
    // The BOUND address, not the requested one: with `PORT=0` the kernel picks the port, and this
    // line is how `tests/p2p_signalling.rs` learns it - a port no other test can have taken.
    info!("Call service listening on {}", listener.local_addr()?);
    // SIGTERM closes the listener (a new `Join` lands on the replica that replaced this one), then
    // the process waits for its open rooms - see `drain`.
    // The rooms that never paired leave with the signal, each seat told where to take it back.
    let shutdown_state = state.clone();
    axum::serve(listener, app)
        .with_graceful_shutdown(async move {
            drain::termination_requested().await;
            hand_off_unpaired_rooms(&shutdown_state);
        })
        .await?;
    info!("The listener is closed; waiting for the open rooms");
    drain::wait_until_drained(
        || state.rooms.len() + state.p2p_rooms.len() + state.handing_off.load(Ordering::SeqCst),
        std::time::Duration::from_millis(500),
    )
    .await;

    Ok(())
}

async fn health_handler() -> impl IntoResponse {
    (StatusCode::OK, "ok")
}

/// Longest origin written to a log line; a real one is a few dozen bytes.
const LOGGED_ORIGIN_MAX: usize = 120;

/// Refuse, with a 403, an upgrade whose `Origin` this estate does not serve its clients from
/// (`AppState::upgrade_origins`); a request with no `Origin` passes.
///
/// THE REFUSED ORIGIN IS LOGGED, once per distinct value and then at each power of ten: it is the
/// one fact that identifies a client turned away, and it appears nowhere else on either side. It is
/// text its sender chose, so it is written escaped and cut.
fn admit_origin(
    state: &AppState,
    headers: &HeaderMap,
) -> Result<(), Box<axum::response::Response>> {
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
            origin::OriginRefusal::NotListed => warn!(
                "[ws] upgrade REFUSED: origin {:?} is not in ALLOW_ORIGIN - refusal #{} for this origin",
                shown, n
            ),
            origin::OriginRefusal::NoList => error!(
                "[ws] upgrade REFUSED: origin {:?} cannot be matched, ALLOW_ORIGIN is unset or '*' and that is not a list - refusal #{} for this origin",
                shown, n
            ),
        }
    }
    Err(Box::new(
        (StatusCode::FORBIDDEN, "Origin not allowed").into_response(),
    ))
}

/// Extract a cookie value from the `Cookie` header.
fn extract_cookie_value(headers: &HeaderMap, key: &str) -> Option<String> {
    let cookie_header = headers.get("cookie")?.to_str().ok()?;
    for part in cookie_header.split(';') {
        let trimmed = part.trim();
        if let Some((name, value)) = trimmed.split_once('=') {
            if name.trim() == key {
                return Some(value.trim().to_string());
            }
        }
    }
    None
}

async fn ws_handler(
    ws: WebSocketUpgrade,
    Query(params): Query<AuthParams>,
    headers: HeaderMap,
    State(state): State<Arc<AppState>>,
) -> impl IntoResponse {
    // THE PAGE IS ASKED FIRST: an upgrade that names an origin this estate does not serve its
    // clients from is refused before its token is read (`origin`).
    if let Err(refusal) = admit_origin(&state, &headers) {
        return *refusal;
    }

    // A ticket is read FIRST and ALONE; then the cookie (same-origin web); then the query token
    // (the Tauri mobile fallback, which the ticket replaces).
    let credential = socket_ticket::choose_credential(
        params.ticket.as_deref(),
        extract_cookie_value(&headers, "canari_ws_token"),
        params.token.as_deref(),
    );
    let user_id = match authenticate_upgrade(
        credential,
        &state.access_keys,
        state.redis.as_ref(),
        access_token::now_secs(),
    )
    .await
    {
        Ok(user_id) => user_id,
        Err(refusal) => return refusal,
    };
    info!("Authenticated WebSocket upgrade for user {}", user_id);
    ws.max_message_size(MAX_SIGNAL_MESSAGE_BYTES)
        .max_frame_size(MAX_SIGNAL_MESSAGE_BYTES)
        .on_upgrade(move |socket| handle_socket(socket, state, user_id))
}

/// Decides who an upgrade is, from the credential it carries: a ticket is redeemed (once) against
/// `ledger`, a token is verified as an ACCESS token. Counts the kind used (best effort, anonymous)
/// when `ledger` is a Redis client. A refusal is the response to send: 401 for anything the client
/// presented wrong, 503 when single use cannot be proven (the ledger is down or absent) so the
/// client's ordinary backoff retries with a fresh ticket.
async fn authenticate_upgrade<L: socket_ticket::TicketLedger + Counts>(
    credential: Option<socket_ticket::SocketCredential>,
    keys: &AccessKeys,
    ledger: Option<&L>,
    now: u64,
) -> Result<String, axum::response::Response> {
    use socket_ticket::{CredentialKind, SocketCredential, TicketRefusal};
    let refuse = |status: StatusCode, text: &'static str| (status, text).into_response();
    match credential {
        None => Err(refuse(StatusCode::UNAUTHORIZED, "Missing auth token")),
        Some(SocketCredential::Ticket(ticket)) => {
            let Some(ledger) = ledger else {
                error!("[call-ticket] no Redis: a ticket cannot be redeemed, upgrade refused");
                return Err(refuse(StatusCode::SERVICE_UNAVAILABLE, "Try again"));
            };
            match socket_ticket::redeem(&ticket, keys, now, ledger).await {
                Ok(user_id) => {
                    ledger.count(CredentialKind::Ticket, now);
                    Ok(user_id)
                }
                Err(TicketRefusal::LedgerDown) => {
                    Err(refuse(StatusCode::SERVICE_UNAVAILABLE, "Try again"))
                }
                Err(_) => Err(refuse(StatusCode::UNAUTHORIZED, "Invalid token")),
            }
        }
        Some(SocketCredential::Token(token, kind)) => {
            if kind == CredentialKind::QueryToken {
                info!("[ws] Using ?token= fallback (Tauri mobile)");
            }
            match keys.decode_access(&token, now) {
                Ok(claims) => {
                    if let Some(ledger) = ledger {
                        ledger.count(kind, now);
                    }
                    Ok(claims.sub)
                }
                Err(TokenRejection::NotAnAccessToken(kind)) => {
                    warn!(
                        "WebSocket upgrade refused: a '{}' token is not an access token",
                        kind
                    );
                    Err(refuse(StatusCode::UNAUTHORIZED, "Invalid token"))
                }
                Err(TokenRejection::LegacyWindowClosed) => {
                    warn!(
                        "WebSocket upgrade refused: an HS256 access token after the rolling window"
                    );
                    Err(refuse(StatusCode::UNAUTHORIZED, "Invalid token"))
                }
                Err(TokenRejection::Invalid(e)) => {
                    warn!("WebSocket upgrade refused: token rejected ({:?})", e.kind());
                    Err(refuse(StatusCode::UNAUTHORIZED, "Invalid token"))
                }
            }
        }
    }
}

/// The best-effort, anonymous count of an upgrade by credential kind: a no-op in a test, a spawned
/// Redis write in production, so it never delays or blocks the socket.
trait Counts {
    fn count(&self, kind: socket_ticket::CredentialKind, now: u64);
}

impl Counts for redis::Client {
    fn count(&self, kind: socket_ticket::CredentialKind, now: u64) {
        let client = self.clone();
        tokio::spawn(async move { socket_ticket::count_credential(&client, kind, now).await });
    }
}

async fn handle_socket(socket: WebSocket, state: Arc<AppState>, user_id: String) {
    let peer_id = format!("{}:{}", user_id, Uuid::new_v4());
    let mut session = PeerSession {
        room_id: None,
        ledger: None,
        mode: RoomMode::Sfu,
    };
    // `interval` fires at once on its first tick; skip it so the first ping goes out one period in.
    let period = state.keepalive;
    let mut keepalive = tokio::time::interval_at(tokio::time::Instant::now() + period, period);
    // A loop held up (a slow write) must not fire the missed ticks back to back: each would count
    // as one more unanswered ping without the peer having had a period to answer it.
    keepalive.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
    // Pings sent since the peer's last frame of ANY kind (a Pong, a signal, its own Ping).
    let mut unanswered_pings: u32 = 0;

    let (tx, mut rx) = mpsc::channel::<SignalMessage>(100);

    info!("[call] socket open peer={}", peer_id);
    // Registered where the suspension signal reaches it, and a socket ADMISSION is an event: it
    // retries a catch-up whose question failed (no timer).
    let _socket_guard = state.suspension.register(&user_id, tx.clone());
    if state.suspension.is_pending() {
        let retrying = state.suspension.clone();
        tokio::spawn(async move {
            retrying.retry_if_pending().await;
        });
    }

    // Rate limiter: max 50 signal frames per second per peer.
    let mut rate_count: u32 = 0;
    let mut rate_window = std::time::Instant::now();

    let mut writer_socket = socket;

    loop {
        // `biased`: the arms are polled IN ORDER. A frame already readable (a Pong) is taken before
        // a keepalive tick that would count it missing, and an outbound frame - `Shutdown` above
        // all - before a tick that would accuse a socket whose seat already moved.
        tokio::select! {
            biased;
            msg = writer_socket.recv() => {
                if matches!(msg, Some(Ok(_))) {
                    unanswered_pings = 0;
                }
                match msg {
                    Some(Ok(Message::Text(text))) => {
                        // Rate limiting: reset window every second, reject if over 50 msg/s.
                        let now = std::time::Instant::now();
                        if now.duration_since(rate_window) > std::time::Duration::from_secs(1) {
                            rate_count = 0;
                            rate_window = now;
                        }
                        rate_count += 1;
                        if rate_count > 50 {
                            warn!("[rate-limit] Peer {} exceeded 50 msg/s - disconnecting", peer_id);
                            end_session(&session, Disposition::RateLimited);
                            break;
                        }

                        match serde_json::from_str::<SignalMessage>(&text) {
                            Ok(signal) => {
                                handle_signal(&state, &user_id, &peer_id, &mut session, signal, tx.clone()).await;
                            }
                            Err(e) => error!("[call] {} unparseable signal frame: {}", peer_id, e),
                        }
                    }
                    // The four ways a socket ends were one silent `break` each. They are not the
                    // same event: a Close frame is a user hanging up, an error is the network
                    // going away mid-call, and no client's own log can tell those two apart.
                    Some(Ok(Message::Close(frame))) => {
                        info!(
                            "[call] {} sent Close ({})",
                            peer_id,
                            frame
                                .as_ref()
                                .map(|f| format!("code={} reason={}", f.code, f.reason))
                                .unwrap_or_else(|| "no payload".to_string())
                        );
                        end_session(&session, Disposition::ClientClose);
                        break;
                    }
                    Some(Err(e)) => {
                        warn!("[call] {} socket error: {}", peer_id, e);
                        end_session(&session, Disposition::TransportError);
                        break;
                    }
                    None => {
                        warn!("[call] {} stream ended without a Close frame", peer_id);
                        end_session(&session, Disposition::StreamEnded);
                        break;
                    }
                    _ => {}
                }
            }
            Some(msg) = rx.recv() => {
                if matches!(msg, SignalMessage::AccountSuspended) {
                    // The account was suspended while this socket was open: end it with the code
                    // that says why. The compliant client already closed it.
                    info!("[call] {} closing - its account is suspended", peer_id);
                    match bounded_write(
                        period,
                        writer_socket.send(Message::Close(Some(axum::extract::ws::CloseFrame {
                            code: suspension::SUSPENDED_CLOSE_CODE,
                            reason: suspension::SUSPENDED_CLOSE_REASON.into(),
                        }))),
                    )
                    .await
                    {
                        WriteOutcome::Sent => {}
                        WriteOutcome::Failed(e) => {
                            info!("[call] {} Close 4403 failed: {}", peer_id, e)
                        }
                        WriteOutcome::NotTaken => info!(
                            "[call] {} Close 4403 not taken within {} ms - dropped unsent",
                            peer_id,
                            period.as_millis()
                        ),
                    }
                    end_session(&session, Disposition::AccountSuspended);
                    break;
                }
                if matches!(msg, SignalMessage::Shutdown) {
                    // Our seat moved: resumed on another socket (this one is the same device's
                    // stale connection) or handed to the next replica. Its record already says
                    // which, the first cause winning.
                    let why = session
                        .ledger
                        .as_ref()
                        .and_then(|l| l.disposition())
                        .map_or("no record", Disposition::as_str);
                    info!("[call] {} closing - its seat moved ({})", peer_id, why);
                    // Bounded like every write: a stale socket the peer no longer reads must not
                    // hold this loop.
                    match bounded_write(period, writer_socket.send(Message::Close(None))).await {
                        WriteOutcome::Sent => {}
                        WriteOutcome::Failed(e) => {
                            info!("[call] {} Close to the replaced socket failed: {}", peer_id, e)
                        }
                        WriteOutcome::NotTaken => info!(
                            "[call] {} Close to the replaced socket not taken within {} ms - dropped unsent",
                            peer_id,
                            period.as_millis()
                        ),
                    }
                    end_session(&session, Disposition::Resumed);
                    break;
                }
                // A frame we cannot serialise is dropped and named, never panicked on: this is
                // the writer for every outbound signal and it must not take the call down.
                let text = match serde_json::to_string(&msg) {
                    Ok(text) => text,
                    Err(e) => {
                        error!("[call] {} could not serialise outbound {}: {}", peer_id, msg.kind(), e);
                        continue;
                    }
                };
                // `.into()`: axum 0.8 carries text frames as `Utf8Bytes`, not `String`. Bounded
                // by one keepalive period: a peer that reads nothing fills the TCP window, and an
                // unbounded write would park this loop - and its liveness tick - for good.
                match bounded_write(period, writer_socket.send(Message::Text(text.into()))).await {
                    WriteOutcome::Sent => {}
                    WriteOutcome::Failed(e) => {
                        error!("[call] {} socket write failed on {}: {}", peer_id, msg.kind(), e);
                        end_session(&session, Disposition::SendFailed);
                        break;
                    }
                    WriteOutcome::NotTaken => {
                        warn!(
                            "[call] {} write of {} not taken within {} ms - the peer reads nothing (TCP backpressure), held dead",
                            peer_id,
                            msg.kind(),
                            period.as_millis()
                        );
                        end_session(&session, Disposition::SendFailed);
                        break;
                    }
                }
            }
            _ = keepalive.tick() => {
                if session_ended(&session) {
                    // The record already names the end (a resume moved the seat): no accusation.
                    info!("[call] {} keepalive stopped - session already ended", peer_id);
                    break;
                }
                if unanswered_pings >= MISSED_PONGS_LIMIT {
                    warn!(
                        "[call] {} answered none of {} keepalive pings - held dead (half-open socket)",
                        peer_id, unanswered_pings
                    );
                    end_session(&session, Disposition::KeepaliveLost);
                    break;
                }
                unanswered_pings += 1;
                // A Ping frame, answered by the browser's own Pong; nothing in the page sees it.
                // Bounded like every write (see the frame writer above).
                match bounded_write(period, writer_socket.send(Message::Ping(Default::default()))).await {
                    WriteOutcome::Sent => {}
                    WriteOutcome::Failed(e) => {
                        warn!("[call] {} keepalive ping failed: {}", peer_id, e);
                        end_session(&session, Disposition::SendFailed);
                        break;
                    }
                    WriteOutcome::NotTaken => {
                        warn!(
                            "[call] {} keepalive ping not taken within {} ms - the peer reads nothing (TCP backpressure), held dead",
                            peer_id,
                            period.as_millis()
                        );
                        end_session(&session, Disposition::KeepaliveLost);
                        break;
                    }
                }
            }
        }
    }

    if let (Some(room_id), RoomMode::P2p) = (session.room_id.clone(), session.mode) {
        // The FIRST cause on the record decides: a socket already replaced (sibling, resume) holds
        // no seat, and both calls below then find nothing to do.
        let seat_kept_by = session
            .ledger
            .as_ref()
            .and_then(|l| l.disposition())
            .filter(|d| d.keeps_p2p_seat());
        if let Some(disposition) = seat_kept_by {
            p2p_go_away(&state, &room_id, &peer_id, disposition);
        } else {
            p2p_leave(&state, &room_id, &peer_id);
        }
    } else if let Some(room_id) = session.room_id.clone() {
        // Cloned out of the map, so no shard guard is held across the awaits below.
        let room = state.rooms.get(&room_id).map(|r| r.value().clone());
        let remove_room = if let Some(room) = room {
            // Close the PeerConnection rather than only dropping it: webrtc-rs holds the ICE
            // agent and its TURN allocation until told to let go, and a relay allocation left
            // running is billed against the same monthly budget the ICE endpoint guards.
            // `evict_sibling_peers` already did this; the ordinary hangup path did not, so the
            // record below would have said "session end" while the allocation was still live.
            if let Some((_, ctx)) = room.peers.remove(&peer_id) {
                if let Err(e) = ctx.pc.close().await {
                    warn!("[call] {} failed to close peer connection: {}", peer_id, e);
                }
            }
            room.renegotiate_pending.remove(&peer_id);
            // Its tracks leave with it: a late joiner must not be offered dead m-lines, and a
            // rejoin must not leave two track sets under one sender's stream id.
            drop_publisher_tracks(&room, &peer_id).await;
            // Only the device holding the seat frees it: one a sibling replaced frees nothing.
            match room.seats.lock() {
                Ok(mut seats) => {
                    if seats.release(&user_id, &peer_id) {
                        info!(
                            "[call] seat freed room={} peer={} held={}/{}",
                            room_id,
                            peer_id,
                            seats.held(),
                            seats.max_seats()
                        );
                    }
                }
                Err(e) => error!(
                    "[call] {} could not free its seat in room {}: the lock is poisoned ({})",
                    peer_id, room_id, e
                ),
            }
            true
        } else {
            warn!(
                "[call] {} left room {} but the room was already gone",
                peer_id, room_id
            );
            false
        };
        // Removed only when no seat is held, decided under the room map's entry lock - the lock a
        // join reserves its seat under - so a seat taken a moment ago is never orphaned.
        if remove_room
            && state
                .rooms
                .remove_if(&room_id, |_, room| {
                    room.seats.lock().map(|s| s.held() == 0).unwrap_or(false)
                })
                .is_some()
        {
            info!("[call] room {} removed - no peers remaining", room_id);
        }
    }

    match &session.ledger {
        // The record: one line carrying which frames crossed the SFU in each direction, how
        // long the peer held the room, and whether media ever flowed at all.
        Some(ledger) => ledger.emit(),
        // No ledger means the socket authenticated and never joined a room. It still gets a
        // line, because "socket open" without a closing line is a pair a reader has to guess at.
        None => info!(
            "[call] socket closed peer={} without joining a room",
            peer_id
        ),
    }
    // `session` drops here, and with its ledger a handed-off seat's `HandOffHold`.
}

async fn handle_signal(
    state: &Arc<AppState>,
    user_id: &str,
    peer_id: &String,
    session: &mut PeerSession,
    signal: SignalMessage,
    notify_tx: mpsc::Sender<SignalMessage>,
) {
    match signal {
        SignalMessage::Join {
            room_id,
            room_token,
            mode,
        } => {
            let Some(claims) =
                authorize_join(state, user_id, peer_id, &room_id, room_token.as_deref())
            else {
                if mode == RoomMode::P2p {
                    // An answer, not a silence: a p2p client resuming with an expired token would
                    // otherwise wait out its Join timeout and retry a token that can never pass.
                    p2p_send(
                        &notify_tx,
                        SignalMessage::Refused {
                            reason: "token-refused".to_string(),
                        },
                        &room_id,
                        peer_id,
                    );
                }
                return;
            };
            let group_id = claims.group_id;

            // The mode chat-delivery-service signed is the mode the call goes in: a Join asking for
            // the other one is a client that would split one call across two designs.
            if let Some(signed) = claims.mode.filter(|signed| *signed != mode) {
                warn!(
                    "[auth] {} refused from room {}: its token signs mode {}, the Join asks for {}",
                    peer_id,
                    room_id,
                    signed.as_str(),
                    mode.as_str()
                );
                p2p_send(
                    &notify_tx,
                    SignalMessage::Refused {
                        reason: "mode-mismatch".to_string(),
                    },
                    &room_id,
                    peer_id,
                );
                return;
            }

            // Reject if peer is already in a room - prevents multi-room joins.
            if let Some(existing) = &session.room_id {
                warn!(
                    "[busy] Peer {} tried to join room {} but is already in room {}",
                    peer_id, room_id, existing
                );
                return;
            }

            // A room id belongs to ONE mode for its whole life. Both maps are keyed by the same
            // server-issued UUID, so a mismatch is a client bug, refused and named rather than
            // silently splitting one call across two designs.
            let other_mode_holds_it = match mode {
                RoomMode::P2p => state.rooms.contains_key(&room_id),
                RoomMode::Sfu => state.p2p_rooms.contains_key(&room_id),
            };
            if other_mode_holds_it {
                warn!(
                    "[call] {} asked for room {} as {} but it exists in the other mode - refused",
                    peer_id,
                    room_id,
                    mode.as_str()
                );
                p2p_send(
                    &notify_tx,
                    SignalMessage::Refused {
                        reason: "mode-mismatch".to_string(),
                    },
                    &room_id,
                    peer_id,
                );
                return;
            }

            let max_seats = claims.max_seats.unwrap_or(DEFAULT_MAX_SEATS);
            if mode == RoomMode::P2p {
                // A seat count outside what a mesh may be is a token no chat-delivery-service
                // mints: refused with its own reason, before anything is seated.
                if !(DEFAULT_MAX_SEATS..=MAX_MESH_SEATS).contains(&max_seats) {
                    warn!(
                        "[auth] {} refused from p2p room {}: its token names {} seat(s), a mesh holds {} to {}",
                        peer_id, room_id, max_seats, DEFAULT_MAX_SEATS, MAX_MESH_SEATS
                    );
                    p2p_send(
                        &notify_tx,
                        SignalMessage::Refused {
                            reason: "seats-refused".to_string(),
                        },
                        &room_id,
                        peer_id,
                    );
                    return;
                }
                match claims.seat {
                    Some(seat) => p2p_resume(
                        state, user_id, peer_id, &group_id, &seat, session, room_id, notify_tx,
                    ),
                    None => {
                        if claims.handoff {
                            info!(
                                "[call] p2p room={} peer={} carried over from a replica that left before the room paired",
                                room_id, peer_id
                            );
                        }
                        // Held across the seating AND the reading below (`AppState::draining`).
                        let draining = state
                            .draining
                            .read()
                            .unwrap_or_else(std::sync::PoisonError::into_inner);
                        p2p_join(
                            state,
                            user_id,
                            peer_id,
                            &group_id,
                            max_seats,
                            session,
                            room_id.clone(),
                            notify_tx,
                        );
                        if *draining {
                            // The sweep already ran: a room opened here now goes on at once.
                            p2p_hand_off(state, &room_id);
                        }
                    }
                }
                return;
            }
            if claims.seat.is_some() {
                // A resume token only ever names a p2p seat; the SFU has nothing to resume.
                warn!(
                    "[call] {} presented a p2p resume token for an SFU join of room {} - refused",
                    peer_id, room_id
                );
                p2p_send(
                    &notify_tx,
                    SignalMessage::Refused {
                        reason: "mode-mismatch".to_string(),
                    },
                    &room_id,
                    peer_id,
                );
                return;
            }

            if !sfu_seats_allowed(max_seats) {
                warn!(
                    "[auth] {} refused from SFU room {}: its token names {} seat(s), the relay holds {} to {}",
                    peer_id, room_id, max_seats, DEFAULT_SFU_SEATS, MAX_SFU_SEATS
                );
                p2p_send(
                    &notify_tx,
                    SignalMessage::Refused {
                        reason: "seats-refused".to_string(),
                    },
                    &room_id,
                    peer_id,
                );
                return;
            }

            // THE SEAT, RESERVED ATOMICALLY: the room is found or created and the seat taken while
            // the room map's entry is held, in one synchronous step - two joins can never both see
            // a free seat, and the last peer's departure (which removes the room under the same
            // entry lock, `remove_if` on its seats) can never orphan a seat just taken.
            let (room, reservation) = match state.rooms.entry(room_id.clone()) {
                dashmap::mapref::entry::Entry::Occupied(entry) => {
                    let room = entry.get().clone();
                    let reservation = room
                        .seats
                        .lock()
                        .map(|mut seats| seats.reserve(user_id, peer_id, max_seats))
                        .map_err(|e| e.to_string());
                    (room, reservation)
                }
                dashmap::mapref::entry::Entry::Vacant(entry) => {
                    let mut seats = SfuSeats::new(max_seats);
                    let reservation = seats.reserve(user_id, peer_id, max_seats);
                    let room = Arc::new(Room {
                        seats: std::sync::Mutex::new(seats),
                        tracks: Mutex::new(Vec::new()),
                        peers: DashMap::new(),
                        renegotiate_gen: DashMap::new(),
                        renegotiate_pending: DashMap::new(),
                        last_activity: std::sync::Mutex::new(std::time::Instant::now()),
                    });
                    entry.insert(room.clone());
                    (room, Ok(reservation))
                }
            };
            let mut others = 0;
            let refusal = match reservation {
                Ok(Reservation::Seated {
                    replaced,
                    others: held_by_others,
                }) => {
                    if let Some(sibling) = replaced {
                        info!(
                            "[multi-device] SFU room {}: {} takes the seat of {}",
                            room_id, peer_id, sibling
                        );
                    }
                    others = held_by_others;
                    None
                }
                Ok(Reservation::Full { max_seats }) => {
                    warn!(
                        "[call] {} refused from SFU room {}: all {} seat(s) are held by other users",
                        peer_id, room_id, max_seats
                    );
                    Some("room-full")
                }
                Ok(Reservation::OtherSeats { room: held, token }) => {
                    warn!(
                        "[auth] {} refused from SFU room {}: its token names {} seat(s), the room was opened with {}",
                        peer_id, room_id, token, held
                    );
                    Some("seats-mismatch")
                }
                Err(e) => {
                    error!(
                        "[call] {} refused from SFU room {}: its seat lock is poisoned ({})",
                        peer_id, room_id, e
                    );
                    Some("room-unavailable")
                }
            };
            if let Some(reason) = refusal {
                p2p_send(
                    &notify_tx,
                    SignalMessage::Refused {
                        reason: reason.to_string(),
                    },
                    &room_id,
                    peer_id,
                );
                return;
            }

            info!(
                "[call] session start room={} peer={} seats={}",
                room_id, peer_id, max_seats
            );
            session.room_id = Some(room_id.clone());
            // The room id is also chat-delivery-service's `callId`, so this ledger and the ring
            // fan-out's `[call] invite` lines join on it. Nothing else links the two services.
            let ledger = Arc::new(CallLedger::new(
                room_id.clone(),
                peer_id.clone(),
                RoomMode::Sfu,
            ));
            session.ledger = Some(ledger.clone());

            // Refresh activity timestamp.
            if let Ok(mut ts) = room.last_activity.lock() {
                *ts = std::time::Instant::now();
            }

            // One SFU participant per user - a new device replaces siblings in the same room.
            evict_sibling_peers(&room, user_id).await;

            let pc = match create_peer_connection().await {
                Ok(pc) => pc,
                Err(e) => {
                    error!("Failed to create peer connection: {}", e);
                    return;
                }
            };

            let pc = Arc::new(pc);
            // Register peer before slow callback wiring so Offer is never dropped.
            room.peers.insert(
                peer_id.clone(),
                Arc::new(PeerContext {
                    pc: pc.clone(),
                    notify_tx: notify_tx.clone(),
                    pending_ice_candidates: Mutex::new(Vec::new()),
                    ledger: ledger.clone(),
                }),
            );

            let tracks = room.tracks.lock().await;
            for track in tracks.iter() {
                match pc
                    .add_track(Arc::clone(&track.local) as Arc<dyn TrackLocal + Send + Sync>)
                    .await
                {
                    Err(e) => error!(
                        "[call] room={} peer={} failed to subscribe to an existing track: {}",
                        room_id, peer_id, e
                    ),
                    Ok(sender) if track.is_video => {
                        bump(&ledger.tracks_subscribed);
                        // This peer subscribes to a video track published before it joined,
                        // so it missed the last keyframe: ask the publisher for a fresh IDR now
                        // (otherwise it only gets undecodable delta frames = black video)…
                        request_keyframe_burst(
                            track.publisher_pc.clone(),
                            track.media_ssrc,
                            track.last_pli.clone(),
                        );
                        // …and relay its future keyframe requests to the publisher on demand.
                        forward_pli_from_subscriber(
                            sender,
                            track.publisher_pc.clone(),
                            track.media_ssrc,
                            track.last_pli.clone(),
                        );
                    }
                    Ok(_) => bump(&ledger.tracks_subscribed),
                }
            }
            drop(tracks);

            let notify_tx_clone = notify_tx.clone();
            let ledger_ice = ledger.clone();
            pc.on_ice_candidate(Box::new(move |c| {
                let notify_tx_clone = notify_tx_clone.clone();
                let ledger = ledger_ice.clone();
                Box::pin(async move {
                    // No line per candidate: a call gathers dozens, and the figure that answers
                    // a question is the count at the end of negotiation, not the trickle.
                    let json = match c {
                        Some(c) => match c.to_json() {
                            Ok(j) => j,
                            Err(e) => {
                                bump(&ledger.ice_out_failed);
                                warn!("[ICE] to_json failed for {}: {}", ledger.peer_id, e);
                                return;
                            }
                        },
                        None => RTCIceCandidateInit {
                            candidate: String::new(),
                            sdp_mid: None,
                            sdp_mline_index: None,
                            username_fragment: None,
                        },
                    };
                    let candidate = match serde_json::to_string(&json) {
                        Ok(c) => c,
                        Err(e) => {
                            bump(&ledger.ice_out_failed);
                            warn!(
                                "[ICE] could not serialise candidate for {}: {}",
                                ledger.peer_id, e
                            );
                            return;
                        }
                    };
                    match notify_tx_clone
                        .send(SignalMessage::IceCandidate {
                            candidate,
                            to: None,
                            from: None,
                        })
                        .await
                    {
                        Ok(()) => bump(&ledger.ice_out),
                        Err(e) => {
                            bump(&ledger.ice_out_failed);
                            warn!(
                                "[ICE] failed to send candidate for {}: {}",
                                ledger.peer_id, e
                            );
                        }
                    }
                })
            }));

            let ledger_ice_state = ledger.clone();
            pc.on_ice_connection_state_change(Box::new(move |state| {
                let ledger = ledger_ice_state.clone();
                Box::pin(async move {
                    let name = format!("{:?}", state);
                    ledger.set_ice_state(&name);
                    match state {
                        RTCIceConnectionState::Connected | RTCIceConnectionState::Completed => {
                            match ledger.mark_connected() {
                                Some(took) => info!(
                                    "[call] ice connected room={} peer={} after_ms={} {}",
                                    ledger.room_id,
                                    ledger.peer_id,
                                    took.as_millis(),
                                    ledger.ice_counters()
                                ),
                                None => info!(
                                    "[call] ice {} room={} peer={}",
                                    name, ledger.room_id, ledger.peer_id
                                ),
                            }
                        }
                        RTCIceConnectionState::Failed | RTCIceConnectionState::Disconnected => {
                            // The counts are the whole point of this line: candidates gathered
                            // on both sides with no pair formed is a TURN fault, ice_in=0 is a
                            // client that never trickled, and the two look identical without it.
                            warn!(
                                "[call] ice {} room={} peer={} connected_ms={} {}",
                                name,
                                ledger.room_id,
                                ledger.peer_id,
                                ledger
                                    .connected_ms()
                                    .map(|ms| ms.to_string())
                                    .unwrap_or_else(|| "-".to_string()),
                                ledger.ice_counters()
                            );
                        }
                        _ => info!(
                            "[call] ice {} room={} peer={}",
                            name, ledger.room_id, ledger.peer_id
                        ),
                    }
                })
            }));

            let room_clone = room.clone();
            let peer_id_clone = peer_id.clone();
            let ledger_track = ledger.clone();
            // Weak ref (not a clone) so the PLI task below doesn't keep the publisher's
            // PeerConnection alive in a reference cycle (pc owns the on_track callback).
            let pc_weak = Arc::downgrade(&pc);
            pc.on_track(Box::new(
                move |track: Arc<TrackRemote>, _receiver, _transceiver| {
                    let room_clone = room_clone.clone();
                    let peer_id_clone = peer_id_clone.clone();
                    let pc_weak = pc_weak.clone();
                    let ledger = ledger_track.clone();

                    Box::pin(async move {
                        let remote_track = track;
                        bump(&ledger.tracks_published);
                        info!(
                            "[call] track published room={} peer={} kind={}",
                            ledger.room_id,
                            peer_id_clone,
                            remote_track.kind()
                        );

                        let local_track = Arc::new(TrackLocalStaticRTP::new(
                            remote_track.codec().capability.clone(),
                            format!("track-{}-{}", peer_id_clone, Uuid::new_v4()),
                            // WHO SENT IT: every receiver keys a group call's frames by sender
                            // (WP-GC1), and reads the sender here, as `ontrack`'s `streams[0].id`.
                            forwarded_stream_id(&peer_id_clone),
                        ));

                        let is_video = remote_track.kind() == RTPCodecType::Video;
                        let media_ssrc = remote_track.ssrc();
                        let last_pli = Arc::new(std::sync::Mutex::new(std::time::Instant::now()));

                        // Registered and forwarded under ONE hold of the tracks lock, which
                        // `drop_publisher_tracks` takes too: a publisher that left is refused here,
                        // and one that leaves meanwhile has its track dropped after the forward,
                        // never before it - so no dead m-line outlives a departure.
                        let Some(room_tracks) = publish_if_present(
                            &room_clone,
                            PublishedTrack {
                                publisher: peer_id_clone.clone(),
                                local: local_track.clone(),
                                publisher_pc: pc_weak.clone(),
                                media_ssrc,
                                is_video,
                                last_pli: last_pli.clone(),
                            },
                        )
                        .await
                        else {
                            return;
                        };

                        let local_track_clone = local_track.clone();

                        // RTP forwarding loop - never interrupted, so no packet is dropped.
                        tokio::spawn(async move {
                            let mut buf = vec![0u8; 1500];
                            while let Ok((parsed, _)) = remote_track.read(&mut buf).await {
                                if local_track_clone.write_rtp(&parsed).await.is_err() {
                                    break;
                                }
                            }
                        });

                        // Keyframes are mostly requested on demand (forward_pli_from_subscriber,
                        // when a subscriber attaches below). A slow recovery timer additionally
                        // guards against a relayed PLI being lost on the TURN path, which would
                        // otherwise freeze the picture indefinitely on a lossy mobile uplink.
                        if is_video {
                            periodic_keyframe_recovery(
                                pc_weak.clone(),
                                media_ssrc,
                                last_pli.clone(),
                            );
                        }

                        // Snapshot first: the loop awaits, and no shard guard may live across it.
                        let others: Vec<(PeerId, Arc<PeerContext>)> = room_clone
                            .peers
                            .iter()
                            .filter(|e| e.key() != &peer_id_clone)
                            .map(|e| (e.key().clone(), e.value().clone()))
                            .collect();
                        for (other_pid, other_ctx) in others {
                            let other_pid = &other_pid;
                            match other_ctx
                                .pc
                                .add_track(
                                    Arc::clone(&local_track) as Arc<dyn TrackLocal + Send + Sync>
                                )
                                .await
                            {
                                Err(e) => {
                                    error!(
                                        "[call] room={} peer={} could not be subscribed to the new track: {}",
                                        ledger.room_id, other_pid, e
                                    );
                                    continue;
                                }
                                Ok(sender) if is_video => {
                                    bump(&other_ctx.ledger.tracks_subscribed);
                                    // Existing subscriber gets this freshly-published video track:
                                    // nudge a keyframe now and relay its later requests on demand.
                                    request_keyframe_burst(
                                        pc_weak.clone(),
                                        media_ssrc,
                                        last_pli.clone(),
                                    );
                                    forward_pli_from_subscriber(
                                        sender,
                                        pc_weak.clone(),
                                        media_ssrc,
                                        last_pli.clone(),
                                    );
                                }
                                Ok(_) => bump(&other_ctx.ledger.tracks_subscribed),
                            }

                            schedule_renegotiate(room_clone.clone(), other_pid.clone());
                        }
                        drop(room_tracks);
                    })
                },
            ));

            // The seats other users held at the reservation: an answer into a relay room everyone
            // already left is told so (`others: 0`); the p2p `Joined` states it too.
            info!(
                "[call] sfu joined room={} peer={} others={}",
                room_id, peer_id, others
            );
            if let Err(e) = notify_tx
                .send(SignalMessage::Joined {
                    room_id: room_id.clone(),
                    resume_token: None,
                    others: Some(others),
                    handoff: false,
                })
                .await
            {
                error!(
                    "[call] joined ack NOT sent room={} peer={}: {} - this peer will never offer",
                    room_id, peer_id, e
                );
            }
        }
        frame @ (SignalMessage::Offer { .. }
        | SignalMessage::Answer { .. }
        | SignalMessage::IceCandidate { .. }
        | SignalMessage::IceRestartRequest { .. }
        | SignalMessage::MicSuspended { .. })
            if session.mode == RoomMode::P2p =>
        {
            p2p_relay(state, session, peer_id, user_id, frame);
        }
        SignalMessage::Offer { sdp, .. } => {
            let Some((room_id, room)) = resolve_room(state, session, peer_id, "offer") else {
                return;
            };
            let Some(ctx) = resolve_peer(&room, session, peer_id, &room_id, "offer") else {
                return;
            };
            bump(&ctx.ledger.offers_in);

            let sdp_obj = match serde_json::from_str::<RTCSessionDescription>(&sdp) {
                Ok(obj) => obj,
                Err(e) => {
                    error!(
                        "[call] offer room={} peer={} is not valid SDP JSON: {}",
                        room_id, peer_id, e
                    );
                    return;
                }
            };
            if let Err(e) = ctx.pc.set_remote_description(sdp_obj).await {
                error!(
                    "[call] set_remote_description(offer) failed room={} peer={}: {}",
                    room_id, peer_id, e
                );
                return;
            }

            flush_pending_ice_candidates(&ctx).await;

            let answer = match ctx.pc.create_answer(None).await {
                Ok(answer) => answer,
                Err(e) => {
                    error!(
                        "[call] create_answer failed room={} peer={}: {}",
                        room_id, peer_id, e
                    );
                    return;
                }
            };
            if let Err(e) = ctx.pc.set_local_description(answer.clone()).await {
                error!(
                    "[call] set_local_description(answer) failed room={} peer={}: {}",
                    room_id, peer_id, e
                );
                return;
            }
            let sdp = match serde_json::to_string(&answer) {
                Ok(sdp) => sdp,
                Err(e) => {
                    error!(
                        "[call] could not serialise answer room={} peer={}: {}",
                        room_id, peer_id, e
                    );
                    return;
                }
            };
            // Counted when the frame reaches the socket writer, not the wire. A write that fails
            // ends the session as `send-failed`, which is the other half of the same question:
            // the peer offered, and either the answer left or the record says it did not.
            match ctx
                .notify_tx
                .send(SignalMessage::Answer {
                    sdp,
                    to: None,
                    from: None,
                })
                .await {
                Ok(()) => {
                    bump(&ctx.ledger.answers_out);
                    info!("[call] answer sent room={} peer={}", room_id, peer_id);
                }
                Err(e) => error!(
                    "[call] answer NOT sent room={} peer={}: {} - this peer offered and got nothing back",
                    room_id, peer_id, e
                ),
            }
            // A participant joining a GROUP call that already forwards tracks: its offer names its
            // own m-lines only, so every forwarded track the answer could not place waits on a
            // transceiver with no mid. Offered to it now - nothing else ever would.
            let unplaced = unnegotiated_tracks(&ctx.pc).await;
            if unplaced > 0 {
                info!(
                    "[call] room={} peer={} has {} forwarded track(s) its offer did not place - renegotiating",
                    room_id, peer_id, unplaced
                );
                room.renegotiate_pending.remove(peer_id.as_str());
                schedule_renegotiate(room.clone(), peer_id.clone());
            } else {
                renegotiate_if_owed(&room, peer_id);
            }
        }
        SignalMessage::Answer { sdp, .. } => {
            let Some((room_id, room)) = resolve_room(state, session, peer_id, "answer") else {
                return;
            };
            let Some(ctx) = resolve_peer(&room, session, peer_id, &room_id, "answer") else {
                return;
            };
            bump(&ctx.ledger.answers_in);

            let sdp_obj = match serde_json::from_str::<RTCSessionDescription>(&sdp) {
                Ok(obj) => obj,
                Err(e) => {
                    // Silent before this: a renegotiation answer that would not parse left the
                    // SFU offering into a void, with nothing anywhere saying the answer arrived.
                    error!(
                        "[call] answer room={} peer={} is not valid SDP JSON: {}",
                        room_id, peer_id, e
                    );
                    return;
                }
            };
            if let Err(e) = ctx.pc.set_remote_description(sdp_obj).await {
                error!(
                    "[call] set_remote_description(answer) failed room={} peer={}: {}",
                    room_id, peer_id, e
                );
                return;
            }
            flush_pending_ice_candidates(&ctx).await;
            info!(
                "[call] renegotiation answer applied room={} peer={}",
                room_id, peer_id
            );
            renegotiate_if_owed(&room, peer_id);
        }
        SignalMessage::IceCandidate { candidate, .. } => {
            let Some((room_id, room)) = resolve_room(state, session, peer_id, "ice") else {
                return;
            };
            let Some(ctx) = resolve_peer(&room, session, peer_id, &room_id, "ice") else {
                return;
            };
            bump(&ctx.ledger.ice_in);

            match serde_json::from_str::<RTCIceCandidateInit>(&candidate) {
                Ok(cand) => apply_remote_ice_candidate(peer_id, &ctx, cand).await,
                Err(e) => {
                    bump(&ctx.ledger.ice_in_failed);
                    warn!(
                        "[call] ice room={} peer={} is not valid candidate JSON: {}",
                        room_id, peer_id, e
                    );
                }
            }
        }
        SignalMessage::Joined { .. }
        | SignalMessage::PeerReady { .. }
        | SignalMessage::PeerLeft { .. }
        | SignalMessage::PeerAway { .. }
        | SignalMessage::Shutdown
        | SignalMessage::AccountSuspended
        | SignalMessage::Refused { .. } => {
            // Server -> client only. A client sending one is confused, and the line says which.
            warn!(
                "[call] {} sent server-only frame {} - dropped",
                peer_id,
                signal.kind()
            );
        }
        SignalMessage::IceRestartRequest { .. } | SignalMessage::MicSuspended { .. } => {
            // Peer-to-peer frames that reached this arm because the session is not in a p2p room:
            // either nothing is joined yet, or the room is an SFU one, where there is no partner
            // to relay them to. The two are told apart, since only the first is a timing matter.
            if session.room_id.is_none() {
                warn!(
                    "[call] {} sent {} before Join completed - dropped",
                    peer_id,
                    signal.kind()
                );
            } else {
                warn!(
                    "[call] {} sent p2p-only frame {} in an SFU room - dropped",
                    peer_id,
                    signal.kind()
                );
            }
        }
    }
}

/// Checks a `Join`'s room token: signed by chat-delivery-service with `CALL_ROOM_SECRET`, for THIS
/// room and THIS user. Every refusal is named, because a refused Join is otherwise a client waiting
/// out its timeout with nothing anywhere saying why.
///
/// Returns the token's claims when the token is good: the group is what a peer-to-peer room
/// compares between its two seats, and a `seat` makes the Join a RESUME of that seat.
fn authorize_join(
    state: &Arc<AppState>,
    user_id: &str,
    peer_id: &str,
    room_id: &str,
    room_token: Option<&str>,
) -> Option<RoomClaims> {
    let Some(token) = room_token else {
        warn!(
            "[auth] Peer {} attempted Join without room_token - rejected",
            peer_id
        );
        return None;
    };
    // `require_room_secret` refused an empty secret at startup, the only key jsonwebtoken rejects.
    let key = match DecodingKey::from_secret(state.call_room_secret.as_bytes()) {
        Ok(key) => key,
        Err(e) => {
            error!(
                "[auth] Peer {} room key unusable: {} - CALL_ROOM_SECRET was checked at startup",
                peer_id, e
            );
            return None;
        }
    };
    let validation = Validation::new(Algorithm::HS256);
    match decode::<RoomClaims>(token, &key, &validation) {
        Ok(data) if data.claims.room_id != room_id => {
            warn!(
                "[auth] Peer {} room_id mismatch: token={} requested={}",
                peer_id, data.claims.room_id, room_id
            );
            None
        }
        Ok(data) if data.claims.sub != user_id => {
            warn!(
                "[auth] Peer {} user_id mismatch: token={} ws={}",
                peer_id, data.claims.sub, user_id
            );
            None
        }
        Ok(data) => Some(data.claims),
        Err(e) => {
            warn!("[auth] Peer {} invalid room_token: {}", peer_id, e);
            None
        }
    }
}

/// Seats a peer in a peer-to-peer room of `max_seats` and tells each party what to do next.
///
/// The decision is taken inside the map's entry guard, so a concurrent last-peer-leaves cannot
/// remove the room between our lookup and our seat (see [`p2p_leave`], which removes under the
/// same shard lock).
#[allow(clippy::too_many_arguments)]
fn p2p_join(
    state: &Arc<AppState>,
    user_id: &str,
    peer_id: &str,
    group_id: &str,
    max_seats: usize,
    session: &mut PeerSession,
    room_id: RoomId,
    notify_tx: mpsc::Sender<SignalMessage>,
) {
    let ledger = Arc::new(CallLedger::new(
        room_id.clone(),
        peer_id.to_string(),
        RoomMode::P2p,
    ));
    let me = P2pPeer {
        peer_id: peer_id.to_string(),
        user_id: user_id.to_string(),
        group_id: group_id.to_string(),
        tx: notify_tx.clone(),
        ledger: ledger.clone(),
    };
    let outcome = {
        let room = state.p2p_rooms.entry(room_id.clone()).or_default();
        room.value().join(me, max_seats)
    };

    let refuse = |reason: &str| {
        p2p_send(
            &notify_tx,
            SignalMessage::Refused {
                reason: reason.to_string(),
            },
            &room_id,
            peer_id,
        );
    };
    let (evicted, pairings, away) = match outcome {
        JoinOutcome::Full { max_seats } => {
            // The cap is the owner's (D-A): past it a group call needs a relay, and until one
            // carries it the user is told the call is full - a refusal, never a larger mesh.
            warn!(
                "[call] {} refused from p2p room {}: {} other user(s) already hold its {} seat(s)",
                peer_id,
                room_id,
                max_seats.saturating_sub(1),
                max_seats
            );
            refuse("room-full");
            return;
        }
        JoinOutcome::OtherGroup => {
            // A valid token for THIS room id but another conversation: someone who learnt the id
            // and holds a token minted elsewhere. Seated, it would receive the call's candidates.
            warn!(
                "[auth] {} refused from p2p room {}: its token names group {}, the room holds another",
                peer_id, room_id, group_id
            );
            refuse("group-mismatch");
            return;
        }
        JoinOutcome::OtherSeats { room, token } => {
            warn!(
                "[auth] {} refused from p2p room {}: its token names {} seat(s), the room was opened with {}",
                peer_id, room_id, token, room
            );
            refuse("seats-mismatch");
            return;
        }
        JoinOutcome::Seated {
            evicted,
            pairings,
            away,
        } => (evicted, pairings, away),
    };

    info!(
        "[call] session start room={} peer={} mode=p2p seats={}",
        room_id, peer_id, max_seats
    );
    session.room_id = Some(room_id.clone());
    session.mode = RoomMode::P2p;
    session.ledger = Some(ledger);

    for gone in evicted {
        // The FIRST cause wins on its record; its socket's later Close must not overwrite it.
        gone.ledger.end(Disposition::SiblingEvicted);
        info!(
            "[multi-device] p2p room {}: {} replaced by {}",
            room_id, gone.peer_id, peer_id
        );
        p2p_send(
            &gone.tx,
            SignalMessage::PeerLeft { peer: None },
            &room_id,
            &gone.peer_id,
        );
    }

    // Every other user's seat, present (one pairing each) or away: the newcomer's `Joined` says
    // how many, so an answer into a room everyone already left is told so (`others: 0`).
    let others = pairings.len() + away.len();
    if !p2p_send_joined(
        state, &notify_tx, &room_id, user_id, group_id, peer_id, others,
    ) {
        return;
    }

    for other in away {
        info!(
            "[call] p2p room={} peer={} joined while {} is away - its pairing waits for its resume",
            room_id, peer_id, other.peer_id
        );
        p2p_send(
            &notify_tx,
            peer_away(Some(other.user_id), other.ledger.disposition()),
            &room_id,
            peer_id,
        );
    }
    for pairing in pairings {
        p2p_announce_pair(state, &room_id, &pairing);
    }
}

/// Tells a pair of PRESENT seats that they are paired: `PeerReady` to each, with its role and the
/// user it is paired WITH. Both records mark the pairing: `paired_ms` on each is measured from its
/// own Join, to its FIRST pairing.
fn p2p_announce_pair(state: &Arc<AppState>, room_id: &str, pairing: &Pairing) {
    let Some(room) = state.p2p_rooms.get(room_id).map(|r| r.value().clone()) else {
        info!(
            "[call] p2p pairing room={} initiator={} polite={} not announced: the room is gone",
            room_id, pairing.initiator.peer_id, pairing.polite.peer_id
        );
        return;
    };
    let announced = room.announce_if_present(pairing, || announce_pair_now(room_id, pairing));
    if !announced {
        info!(
            "[call] p2p pairing room={} initiator={} polite={} not announced: one side left first",
            room_id, pairing.initiator.peer_id, pairing.polite.peer_id
        );
    }
}

/// The body of [`p2p_announce_pair`], run under the room's lock: marks both records paired and
/// delivers one `PeerReady` to each side (never awaits: `p2p::deliver` is a `try_send`).
fn announce_pair_now(room_id: &str, pairing: &Pairing) {
    let Pairing {
        initiator,
        polite,
        resumed,
    } = pairing;
    initiator.ledger.mark_connected();
    polite.ledger.mark_connected();
    info!(
        "[call] p2p paired room={} initiator={} polite={} resumed={}",
        room_id, initiator.peer_id, polite.peer_id, resumed
    );
    for (peer, other, is_initiator) in [(initiator, polite, true), (polite, initiator, false)] {
        // Delivered directly rather than through `p2p_send`: a lost PeerReady is one event, and it
        // gets ONE line, at error, because this pair can then never negotiate.
        if let Err(reason) = p2p::deliver(
            &peer.tx,
            SignalMessage::PeerReady {
                initiator: is_initiator,
                resumed: *resumed,
                peer: Some(other.user_id.clone()),
            },
        ) {
            error!(
                "[call] p2p peer-ready DROPPED room={} to={}: {} - this pair cannot negotiate",
                room_id,
                peer.peer_id,
                reason.as_str()
            );
        }
    }
}

/// Mints the RESUME token for seat `seat`: a room token like chat-delivery-service's, signed with
/// the same secret, carrying the `seat` claim. Only a peer already seated is ever handed one, so it
/// grants nothing a Join had not already granted - and [`p2p::P2pRoom::resume`] accepts it for that
/// seat, that user and that group only.
fn mint_resume_token(
    state: &Arc<AppState>,
    room_id: &str,
    user_id: &str,
    group_id: &str,
    seat: &str,
) -> Option<String> {
    let exp = expiry_in(RESUME_TOKEN_TTL_SECS)?;
    let claims = RoomClaims {
        room_id: room_id.to_string(),
        sub: user_id.to_string(),
        group_id: group_id.to_string(),
        exp,
        seat: Some(seat.to_string()),
        // A resume never seats anyone new: the seat count was the room's own from its first Join.
        max_seats: None,
        // A resume token only ever names a p2p seat; its mode was the room's from its first Join.
        mode: None,
        handoff: false,
    };
    match sign_room_claims(state, &claims) {
        Ok(token) => Some(token),
        Err(e) => {
            error!(
                "[call] p2p resume token NOT minted room={} seat={}: {} - this seat cannot survive a network blip",
                room_id, seat, e
            );
            None
        }
    }
}

/// The `exp` claim `secs` from now, `None` only if the system clock reads before 1970.
fn expiry_in(secs: u64) -> Option<usize> {
    std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .map(|d| (d.as_secs() + secs) as usize)
        .ok()
}

/// Signs room claims with `CALL_ROOM_SECRET`, the key every room token is checked against.
fn sign_room_claims(
    state: &Arc<AppState>,
    claims: &RoomClaims,
) -> Result<String, jsonwebtoken::errors::Error> {
    EncodingKey::from_secret(state.call_room_secret.as_bytes())
        .and_then(|key| encode(&Header::new(Algorithm::HS256), claims, &key))
}

/// Mints the HAND-OFF token of a seat of a room that never paired: a room token like
/// chat-delivery-service's - same room, user, group, the room's cap, mode p2p - which the replica
/// that replaces this one seats afresh. It grants nothing the holder's own room token had not
/// granted. Its `exp` is the seat grace - as long as an away seat would have waited for its
/// device - and `authorize_join` checks it with jsonwebtoken's default 60 s leeway, the one every
/// room token gets, so it is accepted up to grace + 60 s (120 s by default). The client's resume
/// ladder (its last attempt at +55 s) runs well inside either bound.
fn mint_hand_off_token(
    state: &Arc<AppState>,
    room_id: &str,
    peer: &P2pPeer,
    max_seats: usize,
) -> Option<String> {
    let claims = RoomClaims {
        room_id: room_id.to_string(),
        sub: peer.user_id.clone(),
        group_id: peer.group_id.clone(),
        exp: expiry_in(state.p2p_seat_grace.as_secs())?,
        seat: None,
        max_seats: Some(max_seats),
        mode: Some(RoomMode::P2p),
        handoff: true,
    };
    match sign_room_claims(state, &claims) {
        Ok(token) => Some(token),
        Err(e) => {
            error!(
                "[call] p2p hand-off token NOT minted room={} peer={}: {} - its resume will be answered call-over",
                room_id, peer.peer_id, e
            );
            None
        }
    }
}

/// Hands a room that never paired to the replica that replaces this one: the room leaves this
/// replica's table, and each present seat gets a `Joined` carrying a hand-off token as its resume
/// token, then its socket is closed. The client resumes as after any lost socket - the deploy has
/// already moved the traffic, so it lands on the new replica - and that token seats it there,
/// where the other party's `Join` pairs with it. Returns whether the room was handed off.
///
/// WHY THROUGH THE CLIENT. The two replicas share nothing, by design (the room table is process
/// memory). The seat's whole state fits in a signed token, and the client already re-joins with
/// the last token a `Joined` gave it when its socket drops (`CallService.ts`), so the new replica
/// needs no channel to the old one and the client no new code.
fn p2p_hand_off(state: &Arc<AppState>, room_id: &str) -> bool {
    let mut taken = None;
    let removed = state.p2p_rooms.remove_if(room_id, |_, room| {
        taken = room.hand_off(|peer, max_seats| hand_seat_off(state, room_id, peer, max_seats));
        room.is_empty()
    });
    let Some(handed) = taken else {
        return false;
    };
    if removed.is_some() {
        info!("[call] p2p room {} removed - handed off", room_id);
    }
    for gone in &handed.away {
        warn!(
            "[call] p2p hand-off room={} peer={}: its socket was already gone, nothing can tell it where to go - its resume will be answered call-over",
            room_id, gone.peer_id
        );
    }
    if handed.kept > 0 {
        warn!(
            "[call] p2p hand-off room={}: {} seat(s) could not be told and drain in place - their resume will be answered call-over",
            room_id, handed.kept
        );
    }
    handed.handed > 0
}

/// Tells ONE present seat where to go, under its room's lock (only `try_send`): its hand-off
/// `Joined`, then `Shutdown`. Returns whether the seat leaves the room.
///
/// THE ORDER IS THE PROOF. (1) The `Joined` is queued first: if it cannot be (no token, a full or
/// closed queue), the seat stays and its room drains in place, the record untouched. (2) The seat
/// is counted - a [`HandOffHold`] - BEFORE its record is closed `handed-off`, and the hold is
/// parked on the seat's ledger, which the socket task's session owns: it is uncounted when that
/// task ends, on any path. `CallLedger::end` lets exactly one cause win, so a socket that ended
/// meanwhile (its own cause won) gets no hold - it is dropped here. The process cannot drain
/// before a counted socket has written what it queued, and no path leaves the count behind.
fn hand_seat_off(state: &Arc<AppState>, room_id: &str, peer: &P2pPeer, max_seats: usize) -> bool {
    let Some(token) = mint_hand_off_token(state, room_id, peer, max_seats) else {
        return false;
    };
    let joined = SignalMessage::Joined {
        room_id: room_id.to_string(),
        resume_token: Some(token),
        // No `others`: this replica no longer states the room, the next one will at the re-join.
        others: None,
        handoff: true,
    };
    if let Err(reason) = p2p::deliver(&peer.tx, joined) {
        warn!(
            "[call] p2p hand-off joined NOT queued room={} peer={}: {} - the seat drains in place",
            room_id,
            peer.peer_id,
            reason.as_str()
        );
        return false;
    }
    let hold = HandOffHold::new(&state.handing_off);
    if !peer.ledger.end(Disposition::HandedOff) {
        drop(hold);
        info!(
            "[call] p2p hand-off room={} peer={}: its socket ended first ({}) - nothing to tell",
            room_id,
            peer.peer_id,
            peer.ledger
                .disposition()
                .map_or("no record", Disposition::as_str)
        );
        return true;
    }
    match peer.ledger.hand_off_hold.lock() {
        Ok(mut slot) => *slot = Some(hold),
        // Poisoned: a panic while holding it. The hold drops here, uncounted at once; the drain
        // then no longer waits for this socket, which is the drain of before the hand-off.
        Err(_) => error!(
            "[call] p2p hand-off room={} peer={}: the ledger's hold is poisoned - not counted in the drain",
            room_id, peer.peer_id
        ),
    }
    info!(
        "[call] p2p hand-off room={} peer={} seats={} - its socket is closed with a token for the next replica",
        room_id, peer.peer_id, max_seats
    );
    if let Err(reason) = p2p::deliver(&peer.tx, SignalMessage::Shutdown) {
        // The token is queued: whenever this socket ends, its client re-joins the next replica.
        warn!(
            "[call] p2p hand-off shutdown NOT queued room={} peer={}: {} - the socket ends by itself, its token still seats it on the next replica",
            room_id,
            peer.peer_id,
            reason.as_str()
        );
    }
    true
}

/// Runs once, when this replica is told to stop: sets [`AppState::draining`] and hands off every
/// p2p room that never paired ([`p2p_hand_off`]). A room that paired stays and ends with its
/// sockets ([`drain`]). Says how many of each, the reading to take on a release.
fn hand_off_unpaired_rooms(state: &Arc<AppState>) {
    let mut draining = state
        .draining
        .write()
        .unwrap_or_else(std::sync::PoisonError::into_inner);
    *draining = true;
    // The ids first: `remove_if` takes the shard lock an iteration would still hold.
    let ids: Vec<RoomId> = state.p2p_rooms.iter().map(|r| r.key().clone()).collect();
    drop(draining);
    let handed = ids.iter().filter(|id| p2p_hand_off(state, id)).count();
    info!(
        "[call] stop requested: {} p2p room(s) that never paired handed to the next replica, {} room(s) stay until their call ends",
        handed,
        ids.len() - handed + state.rooms.len()
    );
}

/// Sends `Joined` with a fresh resume token for this socket's seat and the count of the seats
/// other users hold (`others`, away ones included). Returns whether it was queued.
fn p2p_send_joined(
    state: &Arc<AppState>,
    tx: &mpsc::Sender<SignalMessage>,
    room_id: &str,
    user_id: &str,
    group_id: &str,
    peer_id: &str,
    others: usize,
) -> bool {
    info!(
        "[call] p2p joined room={} peer={} others={}",
        room_id, peer_id, others
    );
    p2p_send(
        tx,
        SignalMessage::Joined {
            room_id: room_id.to_string(),
            resume_token: mint_resume_token(state, room_id, user_id, group_id, peer_id),
            others: Some(others),
            handoff: false,
        },
        room_id,
        peer_id,
    )
}

/// Gives seat `seat` back to the same device on a new socket (its resume token named the seat).
///
/// Never creates a room: a resume of a call the server no longer holds is the answer
/// `Refused { reason: "call-over" }`, which the client reads as the end of the call.
#[allow(clippy::too_many_arguments)]
fn p2p_resume(
    state: &Arc<AppState>,
    user_id: &str,
    peer_id: &str,
    group_id: &str,
    seat: &str,
    session: &mut PeerSession,
    room_id: RoomId,
    notify_tx: mpsc::Sender<SignalMessage>,
) {
    let call_over = |why: &str| {
        info!(
            "[call] p2p resume REFUSED room={} seat={} peer={}: {} - the call is over",
            room_id, seat, peer_id, why
        );
        p2p_send(
            &notify_tx,
            SignalMessage::Refused {
                reason: "call-over".to_string(),
            },
            &room_id,
            peer_id,
        );
    };
    let Some(room) = state.p2p_rooms.get(&room_id).map(|r| r.value().clone()) else {
        call_over("no such room");
        return;
    };
    let ledger = Arc::new(CallLedger::new(
        room_id.clone(),
        peer_id.to_string(),
        RoomMode::P2p,
    ));
    let me = P2pPeer {
        peer_id: peer_id.to_string(),
        user_id: user_id.to_string(),
        group_id: group_id.to_string(),
        tx: notify_tx.clone(),
        ledger: ledger.clone(),
    };
    let (replaced, others, over) = match room.resume(seat, me) {
        ResumeOutcome::Unknown => {
            call_over("the seat expired or was never this user's");
            return;
        }
        ResumeOutcome::Resumed {
            replaced,
            others,
            call_over,
        } => (replaced, others, call_over),
    };

    info!(
        "[call] session start room={} peer={} mode=p2p resumed_seat={}",
        room_id, peer_id, seat
    );
    session.room_id = Some(room_id.clone());
    session.mode = RoomMode::P2p;
    session.ledger = Some(ledger);
    if let Some(old) = replaced {
        // The server had not seen that socket die. Its record says why it ended, and it is CLOSED
        // rather than left for the keepalive to find: a half-open socket must not linger.
        old.ledger.end(Disposition::Resumed);
        p2p_send(&old.tx, SignalMessage::Shutdown, &room_id, &old.peer_id);
    }

    if !p2p_send_joined(
        state,
        &notify_tx,
        &room_id,
        user_id,
        group_id,
        peer_id,
        others.len(),
    ) {
        return;
    }
    if over {
        info!(
            "[call] p2p room={} peer={} resumed after every other party left - the call is over",
            room_id, peer_id
        );
        p2p_send(
            &notify_tx,
            SignalMessage::PeerLeft { peer: None },
            &room_id,
            peer_id,
        );
        return;
    }
    for other in others {
        match other {
            OtherSeat::Away(away) => {
                p2p_send(
                    &notify_tx,
                    peer_away(Some(away.user_id), away.ledger.disposition()),
                    &room_id,
                    peer_id,
                );
            }
            OtherSeat::Present(pairing) => p2p_announce_pair(state, &room_id, &pairing),
        }
    }
}

/// Tells every seat of `departure.tell` one frame naming the user who went.
fn p2p_tell_departure(
    room_id: &str,
    departure: &Departure,
    frame: impl Fn(Option<String>) -> SignalMessage,
) {
    for other in &departure.tell {
        p2p_send(
            &other.tx,
            frame(Some(departure.user_id.clone())),
            room_id,
            &other.peer_id,
        );
    }
}

/// The `PeerAway` frame naming `peer`, carrying how its socket ended when the record knows it.
fn peer_away(peer: Option<String>, disposition: Option<Disposition>) -> SignalMessage {
    SignalMessage::PeerAway {
        peer,
        disposition: disposition.map(|d| d.as_str().to_string()),
    }
}

/// A p2p socket died WITHOUT a Close frame: its seat stays, ABSENT, for the grace; the others are
/// told `PeerAway`, with the `disposition` that ended it; and the grace's end frees the seat
/// unless the device resumed it meanwhile.
fn p2p_go_away(state: &Arc<AppState>, room_id: &str, peer_id: &str, disposition: Disposition) {
    let Some(room) = state.p2p_rooms.get(room_id).map(|r| r.value().clone()) else {
        warn!(
            "[call] {} lost its socket but p2p room {} is already gone",
            peer_id, room_id
        );
        return;
    };
    let Some(departure) = room.mark_absent(peer_id) else {
        // Replaced by a sibling or by its own resume: its record already says so.
        return;
    };
    let grace = state.p2p_seat_grace;
    info!(
        "[call] p2p seat away room={} peer={} disposition={} grace_s={} told={} - kept for a resume",
        room_id,
        peer_id,
        disposition.as_str(),
        grace.as_secs(),
        departure.tell.len()
    );
    p2p_tell_departure(room_id, &departure, |peer| {
        peer_away(peer, Some(disposition))
    });
    let state = state.clone();
    let room_id = room_id.to_string();
    let peer_id = peer_id.to_string();
    tokio::spawn(async move {
        tokio::time::sleep(grace).await;
        p2p_expire(&state, &room_id, &peer_id);
    });
}

/// The grace of an away seat ran out: frees it if nobody resumed it, tells the present others
/// that user left, and drops the room once empty - under the map's shard lock, as [`p2p_leave`].
fn p2p_expire(state: &Arc<AppState>, room_id: &str, peer_id: &str) {
    let mut outcome: Option<Departure> = None;
    let mut group = false;
    let removed = state.p2p_rooms.remove_if(room_id, |_, room| {
        outcome = room.expire(peer_id);
        group = room.is_group();
        room.is_empty()
    });
    let Some(departure) = outcome else {
        // Resumed (or the room already went): the routine case, and the reason the grace exists.
        return;
    };
    warn!(
        "[call] p2p seat EXPIRED room={} peer={} after {} s away - it left the call",
        room_id,
        peer_id,
        state.p2p_seat_grace.as_secs()
    );
    if removed.is_some() {
        info!("[call] p2p room {} removed - no peers remaining", room_id);
        state_group_room_empty(state, room_id, group);
    }
    p2p_tell_departure(room_id, &departure, |peer| SignalMessage::PeerLeft { peer });
}

/// States to chat-delivery that a GROUP room just emptied - its last seat left or expired - so the
/// rings of every member that never joined stop on the relay's fact, not on a participant's view of
/// the room ([`room_end`]). Called only where the room was REMOVED, so a hand-off (which removes a
/// room without ending the call) never states it. A 1:1 room, and an estate with no
/// `CHAT_DELIVERY_URL`, state nothing.
fn state_group_room_empty(state: &Arc<AppState>, room_id: &str, group: bool) {
    if !group {
        debug!("[call] p2p room {room_id} emptied: not a group call, nothing to state");
        return;
    }
    if state.room_end.is_none() {
        warn!("[call] group room {room_id} emptied but CHAT_DELIVERY_URL is unset - not stated");
        return;
    }
    let state = state.clone();
    let room_id = room_id.to_string();
    tokio::spawn(async move {
        if let Some(sink) = state.room_end.as_ref() {
            sink.state_room_empty(&room_id, &state.call_room_secret)
                .await;
        }
    });
}

/// Sends one server-originated p2p frame through [`p2p::deliver`] - never awaiting a queue - and
/// names a drop. Returns whether the frame was queued.
fn p2p_send(
    tx: &mpsc::Sender<SignalMessage>,
    frame: SignalMessage,
    room_id: &str,
    to: &str,
) -> bool {
    let kind = frame.kind();
    match p2p::deliver(tx, frame) {
        Ok(()) => true,
        Err(reason) => {
            warn!(
                "[call] p2p {} DROPPED room={} to={}: {}",
                kind,
                room_id,
                to,
                reason.as_str()
            );
            false
        }
    }
}

/// A relayable frame's kind, its addressee, and the frame re-addressed for delivery: `to` cleared
/// and `from` stamped with the sender's user id, whatever the client wrote in either. `None` for a
/// frame this mode does not relay.
fn readdress(
    frame: SignalMessage,
    sender: &str,
) -> Option<(RelayedKind, Option<String>, SignalMessage)> {
    let from = Some(sender.to_string());
    Some(match frame {
        SignalMessage::Offer { sdp, to, .. } => (
            RelayedKind::Offer,
            to,
            SignalMessage::Offer {
                sdp,
                to: None,
                from,
            },
        ),
        SignalMessage::Answer { sdp, to, .. } => (
            RelayedKind::Answer,
            to,
            SignalMessage::Answer {
                sdp,
                to: None,
                from,
            },
        ),
        SignalMessage::IceCandidate { candidate, to, .. } => (
            RelayedKind::Ice,
            to,
            SignalMessage::IceCandidate {
                candidate,
                to: None,
                from,
            },
        ),
        SignalMessage::IceRestartRequest { to, .. } => (
            RelayedKind::IceRestartRequest,
            to,
            SignalMessage::IceRestartRequest { to: None, from },
        ),
        SignalMessage::MicSuspended { suspended, to, .. } => (
            RelayedKind::MicSuspended,
            to,
            SignalMessage::MicSuspended {
                suspended,
                to: None,
                from,
            },
        ),
        _ => return None,
    })
}

/// Forwards one handshake frame to the participant it names (`to`), or - on the 1:1 wire, which
/// names nobody - to the other party of a two-seat room; a microphone state with no addressee goes
/// to every other participant. The forwarded frame carries `from`, the sender's user id, stamped
/// here.
fn p2p_relay(
    state: &Arc<AppState>,
    session: &PeerSession,
    peer_id: &str,
    user_id: &str,
    frame: SignalMessage,
) {
    let name = frame.kind();
    let Some(room_id) = session.room_id.as_ref() else {
        warn!(
            "[call] {} sent {} before Join completed - dropped",
            peer_id, name
        );
        return;
    };
    let Some(room) = state.p2p_rooms.get(room_id).map(|r| r.value().clone()) else {
        warn!(
            "[call] {} sent {} for p2p room {}, which no longer exists - dropped",
            peer_id, name, room_id
        );
        return;
    };
    let Some((kind, to, frame)) = readdress(frame, user_id) else {
        warn!(
            "[call] {} sent {} - not a relayable frame, dropped",
            peer_id, name
        );
        return;
    };
    let broadcast = kind == RelayedKind::MicSuspended;
    let count_ice_lost = || {
        // The column counts ICE that went nowhere, the one kind it was written for: an offer, a
        // restart request or a microphone state dropped here is carried by its line.
        if kind == RelayedKind::Ice {
            if let Some(ledger) = &session.ledger {
                bump(&ledger.ice_in_failed);
            }
        }
    };
    // Delivered UNDER the room's lock: a replaced device's frame then precedes its successor's
    // `PeerReady` or goes nowhere (see `P2pRoom::relay`).
    room.relay(peer_id, to.as_deref(), broadcast, |route| {
        let targets = match route {
            Route::To(p) => vec![p],
            Route::Everyone(all) => all,
            // An evicted device still trickling: its record already explains it.
            Route::NotSeated => {
                debug!(
                    "[call] {} sent {} in p2p room {} but holds no seat (replaced or expired) - dropped",
                    peer_id, name, room_id
                );
                return;
            }
            Route::Away => {
                // Expected while it reconnects: the sender was told `PeerAway`, and the pair
                // renegotiates on its resume.
                count_ice_lost();
                info!(
                    "[call] {} sent {} in p2p room {} while the other party is away - dropped",
                    peer_id, name, room_id
                );
                return;
            }
            Route::Nobody => {
                count_ice_lost();
                warn!(
                    "[call] {} sent {} in p2p room {} with nobody to receive it (to={}) - dropped",
                    peer_id,
                    name,
                    room_id,
                    to.as_deref().unwrap_or("-")
                );
                return;
            }
            Route::Unaddressed => {
                count_ice_lost();
                warn!(
                    "[call] {} sent {} in mesh room {} naming no addressee - dropped (no mesh client sends one)",
                    peer_id, name, room_id
                );
                return;
            }
        };
        for target in targets {
            match p2p::deliver(&target.tx, frame.clone()) {
                Ok(()) => {
                    if let Some(ledger) = &session.ledger {
                        count_relayed(kind, ledger, &target.ledger);
                    }
                    if kind != RelayedKind::Ice {
                        info!(
                            "[call] p2p {} relayed room={} from={} to={}",
                            name, room_id, peer_id, target.peer_id
                        );
                    }
                }
                Err(e) => {
                    // Counted only for ICE, the one kind that column was written for; a dropped offer
                    // or answer is rarer and fatal to the negotiation, and this line carries it.
                    if kind == RelayedKind::Ice {
                        bump(&target.ledger.ice_out_failed);
                    }
                    warn!(
                        "[call] p2p {} DROPPED room={} from={} to={}: {}",
                        name,
                        room_id,
                        peer_id,
                        target.peer_id,
                        e.as_str()
                    );
                }
            }
        }
    });
}

/// Removes a peer from its peer-to-peer room when its socket ends, tells the present others who
/// left, and drops the room once it is empty - atomically, under the map's shard lock, so a join
/// racing the last leave either lands before the removal or creates a fresh room after it.
fn p2p_leave(state: &Arc<AppState>, room_id: &str, peer_id: &str) {
    let mut departure: Option<Departure> = None;
    let mut group = false;
    let removed = state.p2p_rooms.remove_if(room_id, |_, room| {
        departure = room.leave(peer_id);
        group = room.is_group();
        room.is_empty()
    });
    if removed.is_some() {
        info!("[call] p2p room {} removed - no peers remaining", room_id);
        // Only a leave that REMOVED a seat empties a room: a socket of an evicted sibling that
        // closes later finds no seat and a room that may already be gone, and states nothing.
        if departure.is_some() {
            state_group_room_empty(state, room_id, group);
        }
    }
    if let Some(departure) = departure {
        // Through `deliver`: this runs on the LEAVING peer's task, which must not hang on a
        // participant that stopped reading.
        p2p_tell_departure(room_id, &departure, |peer| SignalMessage::PeerLeft { peer });
    }
}

#[derive(Debug, Deserialize)]
struct CloudflareIceResponse {
    #[serde(rename = "iceServers")]
    ice_servers: Vec<CloudflareIceServer>,
}

#[derive(Debug, Deserialize)]
struct CloudflareIceServer {
    urls: serde_json::Value,
    username: Option<String>,
    credential: Option<String>,
}

fn urls_include_turn(urls: &[String]) -> bool {
    urls.iter()
        .any(|u| u.starts_with("turn:") || u.starts_with("turns:"))
}

/// Returns true when Cloudflare (or env) gave a URL that webrtc-rs must not use.
fn ice_url_blocked_for_sfu(url: &str) -> bool {
    if url.starts_with("stun:") {
        return false;
    }
    if !url.starts_with("turn:") || url.starts_with("turns:") {
        return true;
    }
    if url.contains("transport=tcp") {
        return true;
    }
    // Port 53 (DNS) - blocked in browsers; webrtc-rs TURN client fails allocation.
    if url.contains(":53?") || url.ends_with(":53") {
        return true;
    }
    if url.contains(":80?")
        || url.ends_with(":80")
        || url.contains(":443?")
        || url.ends_with(":443")
    {
        return true;
    }
    false
}

/// webrtc-rs only supports TURN/UDP on standard ports; Cloudflare returns tcp/tls/53 too.
fn filter_urls_for_sfu(urls: Vec<String>) -> Vec<String> {
    let before = urls.len();
    let filtered: Vec<String> = urls
        .into_iter()
        .filter(|u| !ice_url_blocked_for_sfu(u))
        .collect();
    if filtered.len() < before {
        warn!(
            "[ICE] dropped {} URL(s) unusable by SFU (port 53, tcp, or tls)",
            before - filtered.len()
        );
    }
    filtered
}

/// Makes the renegotiation [`schedule_renegotiate`] deferred for `peer_id` while a negotiation was
/// in flight, now that it is back to `stable`.
fn renegotiate_if_owed(room: &Arc<Room>, peer_id: &str) {
    if room.renegotiate_pending.remove(peer_id).is_some() {
        info!("[call] deferred renegotiation of {} now offered", peer_id);
        schedule_renegotiate(room.clone(), peer_id.to_string());
    }
}

/// Debounces SFU→client offers when several tracks arrive at once (e.g. audio + video).
fn schedule_renegotiate(room: Arc<Room>, target_peer_id: PeerId) {
    let generation = {
        let mut entry = room
            .renegotiate_gen
            .entry(target_peer_id.clone())
            .or_insert(0);
        *entry += 1;
        *entry
    };

    tokio::spawn(async move {
        tokio::time::sleep(std::time::Duration::from_millis(300)).await;

        let still_current = room
            .renegotiate_gen
            .get(&target_peer_id)
            .map(|g| *g == generation)
            .unwrap_or(false);
        if !still_current {
            return;
        }

        let Some(ctx) = room.peers.get(&target_peer_id).map(|c| c.value().clone()) else {
            info!(
                "[call] renegotiation dropped: peer {} left before the debounce fired",
                target_peer_id
            );
            return;
        };
        if ctx.pc.signaling_state() != RTCSignalingState::Stable {
            // A negotiation is in flight (the peer's own offer, or ours unanswered): an offer now
            // would fail. Owed, and made by `renegotiate_if_owed` once it returns to stable.
            room.renegotiate_pending.insert(target_peer_id.clone(), ());
            info!(
                "[call] renegotiation deferred peer={} (signaling={:?}) - offered once stable",
                target_peer_id,
                ctx.pc.signaling_state()
            );
            return;
        }

        let offer = match ctx.pc.create_offer(None).await {
            Ok(offer) => offer,
            Err(e) => {
                error!(
                    "[call] renegotiation create_offer failed peer={}: {}",
                    target_peer_id, e
                );
                return;
            }
        };
        if let Err(e) = ctx.pc.set_local_description(offer.clone()).await {
            error!(
                "[call] renegotiation set_local_description failed peer={}: {}",
                target_peer_id, e
            );
            return;
        }
        let sdp = match serde_json::to_string(&offer) {
            Ok(sdp) => sdp,
            Err(e) => {
                error!(
                    "[call] could not serialise renegotiation offer peer={}: {}",
                    target_peer_id, e
                );
                return;
            }
        };
        match ctx
            .notify_tx
            .send(SignalMessage::Offer {
                sdp,
                to: None,
                from: None,
            })
            .await
        {
            Ok(()) => {
                bump(&ctx.ledger.offers_out);
                info!(
                    "[call] renegotiation offer sent room={} peer={} (signaling={:?})",
                    ctx.ledger.room_id,
                    target_peer_id,
                    ctx.pc.signaling_state()
                );
            }
            // The subscriber never learns the room gained a track: its video simply never
            // appears, and nothing on either client says why.
            Err(e) => error!(
                "[call] renegotiation offer NOT sent peer={}: {}",
                target_peer_id, e
            ),
        }
    });
}

/// Builds an `RTCIceServer` for webrtc-rs.
///
/// webrtc-rs 0.17 dropped `RTCIceServer::credential_type`, following the W3C spec, which removed
/// `RTCIceCredentialType` once `password` became the only value. The rule it encoded is now enforced
/// inside the crate: `RTCIceServer::urls()` returns `ErrNoTurnCredentials` for a `turn:`/`turns:` URL
/// whose username or credential is empty. Before 0.17 that same input produced an `Unspecified`
/// credential type the crate accepted, so a misconfigured TURN entry used to degrade quietly and now
/// fails the whole peer connection - hence the warning: this is the only place that can still name
/// WHICH server was wrong.
fn build_rtc_ice_server(
    urls: Vec<String>,
    username: Option<String>,
    credential: Option<String>,
) -> RTCIceServer {
    let username = username.unwrap_or_default();
    let credential = credential.unwrap_or_default();
    if urls_include_turn(&urls) && (username.is_empty() || credential.is_empty()) {
        warn!(
            "[call] TURN server {:?} has no credentials (username empty: {}, credential empty: {}) - webrtc-rs rejects the whole ICE configuration for this",
            urls,
            username.is_empty(),
            credential.is_empty()
        );
    }
    RTCIceServer {
        urls,
        username,
        credential,
    }
}

/// Mint short-lived TURN credentials from Cloudflare (same API as chat-delivery clients).
async fn fetch_cloudflare_ice_servers() -> Option<Vec<RTCIceServer>> {
    let api_token = std::env::var("CLOUDFLARE_CALLS_API_TOKEN")
        .ok()
        .filter(|s| !s.trim().is_empty())?;
    let turn_key_id = std::env::var("CLOUDFLARE_TURN_KEY_ID")
        .ok()
        .filter(|s| !s.trim().is_empty())?;

    // A MALFORMED TTL IS NOT AN ABSENT ONE. `and_then(parse().ok())` turned `CLOUDFLARE_TURN_TTL=
    // 7200s` into the default and said nothing, so a deployment that thought it had asked for two
    // hours got one, and the only way to find out was to time a credential expiring.
    let ttl: u64 = match std::env::var("CLOUDFLARE_TURN_TTL_SECONDS") {
        Ok(raw) => raw.parse().unwrap_or_else(|e| {
            warn!("[ICE] CLOUDFLARE_TURN_TTL_SECONDS={raw:?} is not a number ({e}) - using 3600");
            3600
        }),
        Err(_) => 3600,
    };

    let url = format!(
        "https://rtc.live.cloudflare.com/v1/turn/keys/{}/credentials/generate-ice-servers",
        turn_key_id
    );

    let client = reqwest::Client::new();
    // ACCUSES RATHER THAN RETURNING `None`. Both of the `.ok()?` in this function used to make an
    // outage, an expired token and a changed response shape indistinguishable from "TURN is not
    // configured here" - the same `None`, no line, and a silent slide into `ice_servers_from_env`.
    // A relay path that quietly is not there is the one failure this service cannot afford to
    // discover from a user saying a call did not connect.
    let response = match client
        .post(&url)
        .header("Authorization", format!("Bearer {}", api_token))
        .header("Content-Type", "application/json")
        .json(&serde_json::json!({ "ttl": ttl }))
        .send()
        .await
    {
        Ok(r) => r,
        Err(e) => {
            error!("[ICE] Cloudflare TURN API unreachable ({e}) - falling back to the env servers");
            return None;
        }
    };

    if !response.status().is_success() {
        let status = response.status();
        let body = response.text().await.unwrap_or_default();
        error!(
            "[ICE] Cloudflare TURN API failed status={} body={}",
            status,
            body.chars().take(200).collect::<String>()
        );
        return None;
    }

    let data: CloudflareIceResponse = match response.json().await {
        Ok(d) => d,
        Err(e) => {
            error!(
                "[ICE] Cloudflare TURN API answered 2xx with a body this service cannot read ({e})                  - falling back to the env servers"
            );
            return None;
        }
    };
    let servers: Vec<RTCIceServer> = data
        .ice_servers
        .into_iter()
        .filter_map(|entry| {
            let urls: Vec<String> = match &entry.urls {
                serde_json::Value::String(u) => vec![u.clone()],
                serde_json::Value::Array(arr) => arr
                    .iter()
                    .filter_map(|v| v.as_str().map(|s| s.to_string()))
                    .collect(),
                _ => return None,
            };
            let urls = filter_urls_for_sfu(urls);
            if urls.is_empty() {
                return None;
            }
            Some(build_rtc_ice_server(urls, entry.username, entry.credential))
        })
        .collect();

    if servers.is_empty() {
        error!("[ICE] Cloudflare returned no usable ICE servers for SFU");
        return None;
    }

    info!(
        "[ICE] SFU using {} Cloudflare TURN server(s)",
        servers.len()
    );
    Some(servers)
}

/// Static TURN from env when Cloudflare is not configured (dev only).
fn ice_servers_from_env() -> Vec<RTCIceServer> {
    let turn_url = std::env::var("TURN_URL").ok();
    let turn_user = std::env::var("TURN_USERNAME").unwrap_or_default();
    let turn_cred = std::env::var("TURN_CREDENTIAL").unwrap_or_default();

    if let Some(urls_raw) = turn_url.filter(|s| !s.trim().is_empty()) {
        // NO DEFAULT CREDENTIAL: a guessable `user`/`password` pair is a TURN relay anyone can use.
        // A TURN_URL without both credentials is a misconfiguration, accused here and not papered over.
        if turn_user.is_empty() || turn_cred.is_empty() {
            error!("[ICE] TURN_URL is set but TURN_USERNAME / TURN_CREDENTIAL are not - the static TURN server is IGNORED");
        } else {
            let urls: Vec<String> = urls_raw
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if !urls.is_empty() {
                info!("SFU using TURN_URL env ({} URL(s))", urls.len());
                return vec![build_rtc_ice_server(urls, Some(turn_user), Some(turn_cred))];
            }
        }
    }

    warn!("SFU has no Cloudflare/TURN config - STUN only; relay-only clients may not connect");
    vec![RTCIceServer {
        urls: vec!["stun:stun.l.google.com:19302".to_owned()],
        ..Default::default()
    }]
}

/// Applies or buffers a remote ICE candidate until the Offer/Answer SDP is set.
async fn apply_remote_ice_candidate(peer_id: &str, ctx: &PeerContext, cand: RTCIceCandidateInit) {
    let is_end = cand.candidate.is_empty();
    if ctx.pc.remote_description().await.is_none() {
        if is_end {
            return;
        }
        let n = {
            let mut pending = ctx.pending_ice_candidates.lock().await;
            // Hard cap: drop candidates if the buffer overflows (prevents memory leak when
            // Offer never arrives - e.g. abandoned connections).
            if pending.len() >= 200 {
                let dropped = pending.len() as u32;
                warn!(
                    "[ICE] {} candidate buffer overflow (>=200) - clearing buffer",
                    peer_id
                );
                pending.clear();
                ctx.ledger
                    .ice_in_failed
                    .fetch_add(dropped, Ordering::Relaxed);
                return;
            }
            pending.push(cand);
            pending.len()
        };
        bump(&ctx.ledger.ice_in_buffered);
        if n <= 3 || n % 50 == 0 {
            info!("[ICE] {} buffered remote candidate (#{})", peer_id, n);
        }
        return;
    }

    if let Err(e) = ctx.pc.add_ice_candidate(cand).await {
        bump(&ctx.ledger.ice_in_failed);
        warn!("[ICE] {} add_ice_candidate failed: {}", peer_id, e);
    } else if is_end {
        info!("[ICE] {} remote end-of-candidates", peer_id);
    }
}

/// Drains candidates received before `set_remote_description`.
async fn flush_pending_ice_candidates(ctx: &PeerContext) {
    let pending: Vec<RTCIceCandidateInit> = {
        let mut guard = ctx.pending_ice_candidates.lock().await;
        std::mem::take(&mut *guard)
    };
    if pending.is_empty() {
        return;
    }
    info!(
        "[ICE] {} flushing {} buffered candidate(s)",
        ctx.ledger.peer_id,
        pending.len()
    );
    for cand in pending {
        if let Err(e) = ctx.pc.add_ice_candidate(cand).await {
            bump(&ctx.ledger.ice_in_failed);
            warn!(
                "[ICE] {} flush add_ice_candidate failed: {}",
                ctx.ledger.peer_id, e
            );
        }
    }
}

async fn resolve_ice_servers() -> Vec<RTCIceServer> {
    if let Some(servers) = fetch_cloudflare_ice_servers().await {
        return servers;
    }
    ice_servers_from_env()
}

/// Periodically removes rooms that have had no signal activity for more than 30 minutes.
async fn cleanup_stale_rooms(state: Arc<AppState>) {
    let mut interval = tokio::time::interval(std::time::Duration::from_secs(300));
    loop {
        interval.tick().await;
        // Two phases, because closing a PeerConnection is async and `retain` is not - and a room
        // reaped without closing its peers leaves their TURN allocations running against the
        // very budget the ICE endpoint refuses credentials to protect.
        let stale: Vec<RoomId> = state
            .rooms
            .iter()
            .filter(|entry| {
                entry
                    .value()
                    .last_activity
                    .lock()
                    .map(|ts| ts.elapsed() > std::time::Duration::from_secs(1800))
                    .unwrap_or(false)
            })
            .map(|entry| entry.key().clone())
            .collect();

        for room_id in stale {
            let Some((_, room)) = state.rooms.remove(&room_id) else {
                continue;
            };
            let idle = room
                .last_activity
                .lock()
                .map(|ts| ts.elapsed())
                .unwrap_or(std::time::Duration::ZERO);
            let peers: Vec<PeerId> = room.peers.iter().map(|e| e.key().clone()).collect();
            for peer_id in &peers {
                if let Some((_, ctx)) = room.peers.remove(peer_id) {
                    ctx.ledger.end(Disposition::RoomReaped);
                    if let Err(e) = ctx.pc.close().await {
                        warn!(
                            "[cleanup] failed to close {} in reaped room {}: {}",
                            peer_id, room_id, e
                        );
                    }
                }
            }
            if peers.is_empty() {
                info!(
                    "[cleanup] evicted stale empty room {} (idle {:.0}s)",
                    room_id,
                    idle.as_secs_f32()
                );
            } else {
                // Not an empty room being tidied away: these sockets still believe they are in a
                // call, and each one's record will now say so rather than blaming its client.
                warn!(
                    "[cleanup] evicted stale room {} (idle {:.0}s) with {} peer(s) still in it",
                    room_id,
                    idle.as_secs_f32(),
                    peers.len()
                );
            }
        }
    }
}

/// Returns the user id prefix from a peer id (`{user_id}:{uuid}`).
fn user_id_from_peer(peer_id: &str) -> &str {
    peer_id.split(':').next().unwrap_or(peer_id)
}

/// How many tracks `pc` carries on a transceiver no negotiation has placed yet (no mid): tracks the
/// SFU added for this peer that its own offer could not answer for - a group call's late joiner
/// meets every track already forwarded in the room this way.
async fn unnegotiated_tracks(pc: &RTCPeerConnection) -> usize {
    let mut count = 0;
    for t in pc.get_transceivers().await {
        if t.mid().is_none() && t.sender().await.track().await.is_some() {
            count += 1;
        }
    }
    count
}

/// Removes other peers belonging to the same user so only one device is in the room.
async fn evict_sibling_peers(room: &Arc<Room>, user_id: &str) {
    let siblings: Vec<String> = room
        .peers
        .iter()
        .filter(|entry| user_id_from_peer(entry.key()) == user_id)
        .map(|entry| entry.key().clone())
        .collect();

    for sibling in siblings {
        if let Some((_, ctx)) = room.peers.remove(&sibling) {
            // The FIRST cause wins: this peer's socket will send a Close frame moments from now
            // and recording that would report the consequence and hide the eviction.
            ctx.ledger.end(Disposition::SiblingEvicted);
            if let Err(e) = ctx.pc.close().await {
                warn!(
                    "[multi-device] failed to close sibling peer {}: {}",
                    sibling, e
                );
            } else {
                info!(
                    "[multi-device] evicted sibling peer {} for user {}",
                    sibling, user_id
                );
            }
            room.renegotiate_pending.remove(&sibling);
            drop_publisher_tracks(room, &sibling).await;
        }
    }
}

/// Registers a track `on_track` received, ONLY while its publisher still holds its seat, and
/// answers the held tracks lock so the caller forwards it to the other peers before releasing it.
///
/// Every departure removes the peer from `room.peers` BEFORE [`drop_publisher_tracks`] takes this
/// same lock, so the two cannot overlap: a publisher already gone is refused here (`None`, logged),
/// and one leaving while this hold lasts has its track dropped once the forward is done.
async fn publish_if_present(
    room: &Room,
    track: PublishedTrack,
) -> Option<tokio::sync::MutexGuard<'_, Vec<PublishedTrack>>> {
    let mut tracks = room.tracks.lock().await;
    if !room.peers.contains_key(&track.publisher) {
        info!(
            "[call] track {} of {} dropped: its publisher left before it was registered",
            track.local.id(),
            track.publisher
        );
        return None;
    }
    tracks.push(track);
    Some(tracks)
}

/// Removes every track `publisher` published from the room, and from every other peer's
/// connection, then renegotiates each peer that lost one. Called when a publisher leaves or is
/// evicted: without it a late joiner is offered m-lines of dead tracks, and a rejoining user ends
/// up with two track sets under one stream id - which breaks the per-sender demux of WP-GC1.
async fn drop_publisher_tracks(room: &Arc<Room>, publisher: &str) {
    let removed: std::collections::HashSet<String> = {
        let mut tracks = room.tracks.lock().await;
        let mut gone = std::collections::HashSet::new();
        tracks.retain(|t| {
            if t.publisher == publisher {
                gone.insert(t.local.id().to_string());
                false
            } else {
                true
            }
        });
        gone
    };
    if removed.is_empty() {
        return;
    }
    info!(
        "[call] {} track(s) of departed publisher {} removed from the room",
        removed.len(),
        publisher
    );
    let others: Vec<(PeerId, Arc<PeerContext>)> = room
        .peers
        .iter()
        .filter(|e| e.key() != publisher)
        .map(|e| (e.key().clone(), e.value().clone()))
        .collect();
    for (peer_id, ctx) in others {
        let mut lost = 0;
        for sender in ctx.pc.get_senders().await {
            let Some(track) = sender.track().await else {
                continue;
            };
            if !removed.contains(track.id()) {
                continue;
            }
            match ctx.pc.remove_track(&sender).await {
                Ok(()) => lost += 1,
                Err(e) => warn!(
                    "[call] could not remove a departed track from peer {}: {}",
                    peer_id, e
                ),
            }
        }
        if lost > 0 {
            schedule_renegotiate(room.clone(), peer_id);
        }
    }
}

/// The ids of the tracks the room forwards, publisher by publisher - what a test reads to prove
/// a departed publisher's tracks are gone and a rejoin holds one set.
#[cfg(test)]
async fn forwarded_track_publishers(room: &Room) -> Vec<String> {
    room.tracks
        .lock()
        .await
        .iter()
        .map(|t| t.publisher.clone())
        .collect()
}

async fn create_peer_connection() -> anyhow::Result<RTCPeerConnection> {
    let mut m = MediaEngine::default();
    m.register_default_codecs()?;

    let mut setting_engine = SettingEngine::default();
    // Relay-only SFU: mDNS/host candidates are useless and delay ICE pairing.
    setting_engine.set_ice_multicast_dns_mode(MulticastDnsMode::Disabled);

    let registry = Registry::new();
    let api = APIBuilder::new()
        .with_media_engine(m)
        .with_interceptor_registry(registry)
        .with_setting_engine(setting_engine)
        .build();

    let ice_servers = resolve_ice_servers().await;
    // Match browser clients (iceTransportPolicy: 'relay') so connectivity checks use TURN.
    let ice_transport_policy = if ice_servers.iter().any(|s| {
        s.urls
            .iter()
            .any(|u| u.contains("turn:") || u.contains("turns:"))
    }) {
        RTCIceTransportPolicy::Relay
    } else {
        RTCIceTransportPolicy::All
    };

    let config = RTCConfiguration {
        ice_servers,
        ice_transport_policy,
        ..Default::default()
    };

    Ok(api.new_peer_connection(config).await?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use futures_util::StreamExt as _;

    /// The upgrade decision with no Redis: a set for the ticket ledger, counts recorded in a vec.
    #[derive(Default)]
    struct MemLedger {
        seen: std::sync::Mutex<std::collections::HashSet<String>>,
        counted: std::sync::Mutex<Vec<socket_ticket::CredentialKind>>,
        down: bool,
    }

    impl socket_ticket::TicketLedger for MemLedger {
        async fn first_use(&self, jti: &str, _ttl: u64) -> Result<bool, String> {
            if self.down {
                return Err("down".into());
            }
            Ok(self.seen.lock().unwrap().insert(jti.to_string()))
        }
    }

    impl Counts for MemLedger {
        fn count(&self, kind: socket_ticket::CredentialKind, _now: u64) {
            self.counted.lock().unwrap().push(kind);
        }
    }

    const UPGRADE_NOW: u64 = 1_800_000_000;

    fn hs256(body: serde_json::Value) -> String {
        encode(
            &Header::default(),
            &body,
            &EncodingKey::from_secret(b"test-secret").unwrap(),
        )
        .unwrap()
    }

    fn ticket_credential(jti: &str, sock: &str) -> Option<socket_ticket::SocketCredential> {
        Some(socket_ticket::SocketCredential::Ticket(hs256(
            serde_json::json!({
                "sub": "alice", "exp": UPGRADE_NOW + 30, "type": "ws_ticket", "jti": jti, "sock": sock
            }),
        )))
    }

    async fn decide(
        credential: Option<socket_ticket::SocketCredential>,
        ledger: Option<&MemLedger>,
    ) -> Result<String, StatusCode> {
        authenticate_upgrade(
            credential,
            &AccessKeys::legacy_for_tests("test-secret"),
            ledger,
            UPGRADE_NOW,
        )
        .await
        .map_err(|r| r.status())
    }

    #[tokio::test]
    async fn a_call_ticket_opens_the_upgrade_once_and_is_counted() {
        let ledger = MemLedger::default();
        let c = || ticket_credential("j1", "call");
        assert_eq!(decide(c(), Some(&ledger)).await.unwrap(), "alice");
        assert_eq!(
            decide(c(), Some(&ledger)).await.unwrap_err(),
            StatusCode::UNAUTHORIZED,
            "a replay is a 401"
        );
        assert_eq!(
            *ledger.counted.lock().unwrap(),
            vec![socket_ticket::CredentialKind::Ticket]
        );
    }

    #[tokio::test]
    async fn a_chat_ticket_never_opens_the_call_socket() {
        let ledger = MemLedger::default();
        assert_eq!(
            decide(ticket_credential("j2", "ws"), Some(&ledger))
                .await
                .unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        assert!(
            ledger.counted.lock().unwrap().is_empty(),
            "a refused ticket is not counted"
        );
    }

    #[tokio::test]
    async fn a_ticket_with_no_working_ledger_is_a_503_never_a_401() {
        let down = MemLedger {
            down: true,
            ..Default::default()
        };
        assert_eq!(
            decide(ticket_credential("j3", "call"), Some(&down))
                .await
                .unwrap_err(),
            StatusCode::SERVICE_UNAVAILABLE
        );
        assert_eq!(
            decide(ticket_credential("j3", "call"), None)
                .await
                .unwrap_err(),
            StatusCode::SERVICE_UNAVAILABLE
        );
    }

    #[tokio::test]
    async fn a_bad_ticket_never_falls_through_to_the_token_beside_it() {
        let ledger = MemLedger::default();
        let access = hs256(serde_json::json!({ "sub": "alice", "exp": UPGRADE_NOW + 600 }));
        let credential =
            socket_ticket::choose_credential(Some("garbage"), None, Some(access.as_str()));
        assert_eq!(
            decide(credential, Some(&ledger)).await.unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        assert!(ledger.counted.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_token_still_opens_the_upgrade_and_an_access_ticket_in_the_token_slot_does_not() {
        let ledger = MemLedger::default();
        let access = hs256(serde_json::json!({ "sub": "alice", "exp": UPGRADE_NOW + 600 }));
        let ok = Some(socket_ticket::SocketCredential::Token(
            access,
            socket_ticket::CredentialKind::QueryToken,
        ));
        assert_eq!(decide(ok, Some(&ledger)).await.unwrap(), "alice");
        assert_eq!(
            *ledger.counted.lock().unwrap(),
            vec![socket_ticket::CredentialKind::QueryToken]
        );
        // A ticket lifted from a URL and replayed as `?token=` is no access token.
        let ticket_as_token = match ticket_credential("j4", "call") {
            Some(socket_ticket::SocketCredential::Ticket(t)) => {
                Some(socket_ticket::SocketCredential::Token(
                    t,
                    socket_ticket::CredentialKind::QueryToken,
                ))
            }
            _ => unreachable!(),
        };
        assert_eq!(
            decide(ticket_as_token, Some(&ledger)).await.unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        assert_eq!(
            decide(None, Some(&ledger)).await.unwrap_err(),
            StatusCode::UNAUTHORIZED
        );
        // Neither refusal above (a ticket in the token slot, no credential) was counted.
        assert_eq!(ledger.counted.lock().unwrap().len(), 1);
    }

    /// An empty room, as a first SFU Join creates it.
    fn sfu_room() -> Arc<Room> {
        Arc::new(Room {
            seats: std::sync::Mutex::new(SfuSeats::new(8)),
            tracks: Mutex::new(Vec::new()),
            peers: DashMap::new(),
            renegotiate_gen: DashMap::new(),
            renegotiate_pending: DashMap::new(),
            last_activity: std::sync::Mutex::new(std::time::Instant::now()),
        })
    }

    /// A peer connection with no ICE server - nothing here connects, only tracks are attached.
    async fn bare_pc() -> Arc<RTCPeerConnection> {
        let mut m = MediaEngine::default();
        m.register_default_codecs().unwrap();
        let api = APIBuilder::new().with_media_engine(m).build();
        Arc::new(
            api.new_peer_connection(RTCConfiguration::default())
                .await
                .unwrap(),
        )
    }

    /// Seats `peer_id` in the room with its own connection.
    async fn seat(room: &Arc<Room>, peer_id: &str) -> Arc<RTCPeerConnection> {
        let pc = bare_pc().await;
        let (tx, _rx) = mpsc::channel(8);
        room.peers.insert(
            peer_id.to_string(),
            Arc::new(PeerContext {
                pc: pc.clone(),
                notify_tx: tx,
                pending_ice_candidates: Mutex::new(Vec::new()),
                ledger: Arc::new(CallLedger::new(
                    "room-t".into(),
                    peer_id.into(),
                    RoomMode::Sfu,
                )),
            }),
        );
        pc
    }

    /// `publisher` publishes one audio track, forwarded to every other seated peer, as `on_track`
    /// does. Answers the forwarded track's id.
    async fn publish(room: &Arc<Room>, publisher: &str) -> String {
        let local = local_audio(publisher);
        let held = publish_if_present(room, audio_track(publisher, &local))
            .await
            .expect("the publisher is seated");
        let others: Vec<Arc<PeerContext>> = room
            .peers
            .iter()
            .filter(|e| e.key() != publisher)
            .map(|e| e.value().clone())
            .collect();
        for ctx in others {
            ctx.pc
                .add_track(Arc::clone(&local) as Arc<dyn TrackLocal + Send + Sync>)
                .await
                .unwrap();
        }
        drop(held);
        local.id().to_string()
    }

    /// An audio track named for `publisher`, built as `on_track` builds it.
    fn local_audio(publisher: &str) -> Arc<TrackLocalStaticRTP> {
        Arc::new(TrackLocalStaticRTP::new(
            webrtc::rtp_transceiver::rtp_codec::RTCRtpCodecCapability {
                mime_type: "audio/opus".into(),
                clock_rate: 48000,
                channels: 2,
                ..Default::default()
            },
            format!("track-{}-{}", publisher, Uuid::new_v4()),
            forwarded_stream_id(publisher),
        ))
    }

    /// The room's record of `local`, published by `publisher`.
    fn audio_track(publisher: &str, local: &Arc<TrackLocalStaticRTP>) -> PublishedTrack {
        PublishedTrack {
            publisher: publisher.to_string(),
            local: local.clone(),
            publisher_pc: std::sync::Weak::new(),
            media_ssrc: 1,
            is_video: false,
            last_pli: Arc::new(std::sync::Mutex::new(std::time::Instant::now())),
        }
    }

    /// The forwarded track ids a peer's connection still SENDS.
    async fn sent_track_ids(pc: &RTCPeerConnection) -> Vec<String> {
        let mut ids = Vec::new();
        for sender in pc.get_senders().await {
            if let Some(t) = sender.track().await {
                ids.push(t.id().to_string());
            }
        }
        ids
    }

    #[tokio::test]
    async fn a_departed_publishers_tracks_leave_the_room_and_every_subscriber() {
        let room = sfu_room();
        let _alice = seat(&room, "alice:a1").await;
        let bob = seat(&room, "bob:b1").await;
        let carol = seat(&room, "carol:c1").await;
        let alice_track = publish(&room, "alice:a1").await;
        let bob_track = publish(&room, "bob:b1").await;
        assert!(sent_track_ids(&carol).await.contains(&alice_track));

        // Alice leaves: her track is gone from the room and from every connection forwarding it.
        room.peers.remove("alice:a1");
        drop_publisher_tracks(&room, "alice:a1").await;

        assert_eq!(forwarded_track_publishers(&room).await, vec!["bob:b1"]);
        assert_eq!(sent_track_ids(&carol).await, vec![bob_track.clone()]);
        assert!(!sent_track_ids(&bob).await.contains(&alice_track));

        // A late joiner is offered only the live tracks: what `Join` subscribes it to.
        let live: Vec<String> = room
            .tracks
            .lock()
            .await
            .iter()
            .map(|t| t.local.id().to_string())
            .collect();
        assert_eq!(live, vec![bob_track]);
    }

    #[tokio::test]
    async fn a_track_arriving_after_its_publisher_left_is_never_registered() {
        let room = sfu_room();
        let _alice = seat(&room, "alice:a1").await;
        let _bob = seat(&room, "bob:b1").await;

        // Alice leaves, and her departure's drop runs, before her in-flight `on_track` registers.
        room.peers.remove("alice:a1");
        drop_publisher_tracks(&room, "alice:a1").await;
        let late = local_audio("alice:a1");
        assert!(publish_if_present(&room, audio_track("alice:a1", &late))
            .await
            .is_none());

        assert!(forwarded_track_publishers(&room).await.is_empty());
    }

    #[tokio::test]
    async fn a_departure_during_a_forward_drops_the_track_once_the_forward_is_done() {
        let room = sfu_room();
        let _alice = seat(&room, "alice:a1").await;
        let bob = seat(&room, "bob:b1").await;

        // Alice's `on_track` holds the lock: registered, forwarding to bob.
        let local = local_audio("alice:a1");
        let held = publish_if_present(&room, audio_track("alice:a1", &local))
            .await
            .expect("alice is seated");
        bob.add_track(Arc::clone(&local) as Arc<dyn TrackLocal + Send + Sync>)
            .await
            .unwrap();

        // She leaves meanwhile: her drop WAITS for the forward rather than racing it.
        room.peers.remove("alice:a1");
        let dropping = {
            let room = room.clone();
            tokio::spawn(async move { drop_publisher_tracks(&room, "alice:a1").await })
        };
        tokio::task::yield_now().await;
        assert!(!dropping.is_finished());

        drop(held);
        dropping.await.unwrap();
        assert!(forwarded_track_publishers(&room).await.is_empty());
        assert!(sent_track_ids(&bob).await.is_empty());
    }

    #[tokio::test]
    async fn a_rejoin_leaves_one_set_of_tracks_per_user() {
        let room = sfu_room();
        let _alice = seat(&room, "alice:a1").await;
        let bob = seat(&room, "bob:b1").await;
        let old = publish(&room, "alice:a1").await;

        // Alice's new device evicts the old one (before it is seated, as `Join` does), then
        // publishes again under the same stream id.
        evict_sibling_peers(&room, "alice").await;
        let _alice2 = seat(&room, "alice:a2").await;
        let new = publish(&room, "alice:a2").await;

        assert_eq!(forwarded_track_publishers(&room).await, vec!["alice:a2"]);
        assert_eq!(sent_track_ids(&bob).await, vec![new]);
        assert!(!sent_track_ids(&bob).await.contains(&old));
    }

    #[test]
    fn room_secret_is_required() {
        assert!(require_room_secret(None).is_err());
        assert!(require_room_secret(Some(String::new())).is_err());
        assert!(require_room_secret(Some("   ".to_string())).is_err());
        let err = require_room_secret(None).unwrap_err().to_string();
        assert!(err.contains("CALL_ROOM_SECRET"));
        assert_eq!(
            require_room_secret(Some(" s3cret ".to_string())).unwrap(),
            "s3cret"
        );
    }

    fn ledger() -> CallLedger {
        CallLedger::new(
            "room-1".to_string(),
            "user-1:dev-a".to_string(),
            RoomMode::Sfu,
        )
    }

    /// An idle replica's state, already draining.
    fn draining_state() -> Arc<AppState> {
        Arc::new(AppState {
            rooms: DashMap::new(),
            p2p_rooms: DashMap::new(),
            access_keys: AccessKeys::legacy_for_tests("test-secret"),
            redis: None,
            call_room_secret: "secret".to_string(),
            p2p_seat_grace: DEFAULT_P2P_SEAT_GRACE,
            keepalive: std::time::Duration::from_secs(10),
            upgrade_origins: origin::UpgradeOrigins::Wildcard,
            refused_origins: log_repeat::RepeatCounter::new(4),
            draining: std::sync::RwLock::new(true),
            handing_off: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            room_end: None,
            suspension: Arc::new(suspension::Suspension::new(
                None,
                SignalMessage::AccountSuspended,
            )),
        })
    }

    /// A seated p2p peer whose ledger is shared with its socket task's session, as `p2p_join`
    /// builds it.
    fn seated_peer() -> (P2pPeer, mpsc::Receiver<SignalMessage>) {
        let (tx, rx) = mpsc::channel(8);
        let peer = P2pPeer {
            peer_id: "alice:pc".to_string(),
            user_id: "alice".to_string(),
            group_id: "g".to_string(),
            tx,
            ledger: Arc::new(CallLedger::new(
                "room-1".to_string(),
                "alice:pc".to_string(),
                RoomMode::P2p,
            )),
        };
        (peer, rx)
    }

    fn handing_off(state: &AppState) -> usize {
        state.handing_off.load(Ordering::SeqCst)
    }

    /// The hand-off flag is on the wire only when it is true: every other `Joined` (a 1:1's included)
    /// is byte for byte what it was, so a client older than the field sees nothing new.
    #[test]
    fn only_a_hand_off_joined_carries_the_handoff_flag() {
        let plain = serde_json::to_value(SignalMessage::Joined {
            room_id: "r".to_string(),
            resume_token: None,
            others: Some(1),
            handoff: false,
        })
        .unwrap();
        assert!(plain.get("handoff").is_none(), "{plain}");
        let handed = serde_json::to_value(SignalMessage::Joined {
            room_id: "r".to_string(),
            resume_token: None,
            others: None,
            handoff: true,
        })
        .unwrap();
        assert_eq!(handed["handoff"], true);
    }

    /// The normal path: the seat is told (its hand-off `Joined`, then `Shutdown`) and counted, and
    /// the count returns to 0 when the socket task's session - the ledger's last owner - ends.
    #[test]
    fn a_told_seat_is_counted_until_its_session_ends() {
        let state = draining_state();
        let (peer, mut rx) = seated_peer();
        assert!(hand_seat_off(&state, "room-1", &peer, 2));
        assert!(matches!(
            rx.try_recv(),
            Ok(SignalMessage::Joined {
                resume_token: Some(_),
                others: None,
                handoff: true,
                ..
            })
        ));
        assert!(matches!(rx.try_recv(), Ok(SignalMessage::Shutdown)));
        assert_eq!(peer.ledger.disposition(), Some(Disposition::HandedOff));
        let session_ledger = peer.ledger.clone();
        drop(peer);
        assert_eq!(handing_off(&state), 1, "counted while the session lives");
        drop(session_ledger);
        assert_eq!(handing_off(&state), 0);
    }

    /// The lost-end path: the socket ended first and its own cause won the record. The seat leaves
    /// the room, nothing is counted.
    #[test]
    fn a_seat_whose_socket_ended_first_is_not_counted() {
        let state = draining_state();
        let (peer, _rx) = seated_peer();
        assert!(peer.ledger.end(Disposition::TransportError));
        assert!(hand_seat_off(&state, "room-1", &peer, 2));
        assert_eq!(handing_off(&state), 0);
        assert_eq!(peer.ledger.disposition(), Some(Disposition::TransportError));
    }

    /// A seat whose `Joined` cannot be queued stays (its room drains in place), uncounted and with
    /// its record untouched.
    #[test]
    fn a_seat_that_cannot_be_told_is_not_counted() {
        let state = draining_state();
        let (peer, rx) = seated_peer();
        drop(rx);
        assert!(!hand_seat_off(&state, "room-1", &peer, 2));
        assert_eq!(handing_off(&state), 0);
        assert_eq!(peer.ledger.disposition(), None);
    }

    /// A socket task that PANICS after its seat was handed off still uncounts it: its session's
    /// ledger, and the hold on it, drop with the task.
    #[tokio::test]
    async fn a_handed_off_socket_task_that_panics_is_uncounted() {
        let state = draining_state();
        let (peer, _rx) = seated_peer();
        assert!(hand_seat_off(&state, "room-1", &peer, 2));
        let session_ledger = peer.ledger.clone();
        drop(peer);
        let task = tokio::spawn(async move {
            let _session_ledger = session_ledger;
            panic!("a socket task dies mid-hand-off");
        });
        assert!(task.await.unwrap_err().is_panic());
        assert_eq!(handing_off(&state), 0);
    }

    /// The campaign greps these tokens out of the service log; they are a contract, not a
    /// wording choice, and changing one silently invalidates every row that read it.
    #[test]
    fn disposition_tokens_are_stable() {
        assert_eq!(Disposition::ClientClose.as_str(), "client-close");
        assert_eq!(Disposition::TransportError.as_str(), "transport-error");
        assert_eq!(Disposition::StreamEnded.as_str(), "stream-ended");
        assert_eq!(Disposition::RateLimited.as_str(), "rate-limited");
        assert_eq!(Disposition::SendFailed.as_str(), "send-failed");
        assert_eq!(Disposition::SiblingEvicted.as_str(), "sibling-evicted");
        assert_eq!(Disposition::RoomReaped.as_str(), "room-reaped");
        assert_eq!(Disposition::Resumed.as_str(), "resumed");
        assert_eq!(Disposition::KeepaliveLost.as_str(), "keepalive-lost");
        assert_eq!(Disposition::HandedOff.as_str(), "handed-off");
    }

    /// Only the network failing keeps a p2p seat for a resume: a Close frame is a hangup and a
    /// rate limit is the server's decision, so both free the seat at once (CALL-WIFI).
    #[test]
    fn only_a_network_failure_keeps_a_p2p_seat() {
        for d in [
            Disposition::TransportError,
            Disposition::StreamEnded,
            Disposition::SendFailed,
            Disposition::KeepaliveLost,
        ] {
            assert!(d.keeps_p2p_seat(), "{} must keep the seat", d.as_str());
        }
        for d in [
            Disposition::ClientClose,
            Disposition::RateLimited,
            Disposition::SiblingEvicted,
            Disposition::RoomReaped,
            Disposition::Resumed,
            Disposition::HandedOff,
        ] {
            assert!(!d.keeps_p2p_seat(), "{} must free the seat", d.as_str());
        }
    }

    /// A write the peer never takes (a pending future: a full TCP window) ends at its bound instead
    /// of parking the loop; a write taken at once, or refused, is reported as such. Deterministic:
    /// a pending future never completes, so the bound is the only way out whatever the clock does.
    #[tokio::test]
    async fn a_write_the_peer_never_takes_ends_at_its_bound() {
        let bound = std::time::Duration::from_millis(10);
        assert_eq!(
            bounded_write(bound, std::future::pending::<Result<(), ()>>()).await,
            WriteOutcome::NotTaken
        );
        assert_eq!(
            bounded_write(bound, async { Ok::<(), ()>(()) }).await,
            WriteOutcome::Sent
        );
        assert_eq!(
            bounded_write(bound, async { Err::<(), &str>("reset") }).await,
            WriteOutcome::Failed("reset")
        );
    }

    /// The keepalive period is read from the environment; zero or not a number keeps the default.
    #[test]
    fn the_keepalive_defaults_and_refuses_a_bad_value() {
        assert_eq!(keepalive_from(None), DEFAULT_KEEPALIVE);
        assert_eq!(
            keepalive_from(Some("150".into())),
            std::time::Duration::from_millis(150)
        );
        assert_eq!(keepalive_from(Some("0".into())), DEFAULT_KEEPALIVE);
        assert_eq!(keepalive_from(Some("10s".into())), DEFAULT_KEEPALIVE);
    }

    /// The grace is read from the environment; a value that is not a number is refused and the
    /// default stands, so a typo can never become "no grace at all".
    #[test]
    fn the_seat_grace_defaults_and_refuses_a_bad_value() {
        assert_eq!(seat_grace_from(None), DEFAULT_P2P_SEAT_GRACE);
        assert_eq!(seat_grace_from(Some(" ".into())), DEFAULT_P2P_SEAT_GRACE);
        assert_eq!(
            seat_grace_from(Some("90".into())),
            std::time::Duration::from_secs(90)
        );
        assert_eq!(seat_grace_from(Some("1m".into())), DEFAULT_P2P_SEAT_GRACE);
    }

    /// Only a hangup, a deliberate multi-device replacement and a device resuming its own seat are
    /// endings the design intends. Everything else is a defect until shown otherwise, and is
    /// emitted at a level that says so.
    #[test]
    fn every_ending_the_design_did_not_intend_accuses() {
        assert!(Disposition::ClientClose.is_expected());
        assert!(Disposition::SiblingEvicted.is_expected());
        assert!(Disposition::Resumed.is_expected());
        assert!(Disposition::HandedOff.is_expected());
        for d in [
            Disposition::TransportError,
            Disposition::StreamEnded,
            Disposition::RateLimited,
            Disposition::SendFailed,
            Disposition::RoomReaped,
            Disposition::KeepaliveLost,
        ] {
            assert!(!d.is_expected(), "{} must accuse", d.as_str());
        }
    }

    /// An evicted peer sends a Close frame moments later, and a reaped room's socket errors out
    /// afterwards. Keeping the last event would report the consequence and hide the cause.
    #[test]
    fn the_disposition_keeps_the_first_cause() {
        let l = ledger();
        assert!(l.end(Disposition::SiblingEvicted));
        assert!(!l.end(Disposition::ClientClose));
        assert_eq!(l.disposition(), Some(Disposition::SiblingEvicted));
    }

    #[test]
    fn a_connection_is_marked_once_so_a_flap_is_not_a_second_call() {
        let l = ledger();
        assert!(l.connected_ms().is_none());
        assert!(l.mark_connected().is_some());
        assert!(l.mark_connected().is_none());
        assert!(l.connected_ms().is_some());
    }

    /// `connected_ms=-` is not a missing value: it is the statement that media never flowed,
    /// and it is the field read first. Rendering it as a zero would make it unreadable.
    #[test]
    fn a_session_that_never_connected_says_so() {
        let l = ledger();
        l.end(Disposition::TransportError);
        let s = l.summary();
        assert!(s.contains("connected_ms=-"), "{}", s);
        assert!(s.contains("disposition=transport-error"), "{}", s);
        assert!(s.contains("ice_state=none"), "{}", s);
    }

    /// An unclassified ending is a hole in this file, not in the call, and must read as one
    /// rather than being silently defaulted to something plausible.
    #[test]
    fn an_unclassified_ending_reads_as_unknown() {
        assert!(ledger().summary().contains("disposition=unknown"));
    }

    /// The room id is also chat-delivery-service's `callId`: it is what joins the ring fan-out's
    /// half of the record to the SFU's half, and nothing else does.
    #[test]
    fn the_record_names_its_room_and_peer() {
        let s = ledger().summary();
        assert!(s.contains("room=room-1"), "{}", s);
        assert!(s.contains("peer=user-1:dev-a"), "{}", s);
    }

    #[test]
    fn the_counters_render_every_direction() {
        let l = ledger();
        bump(&l.offers_in);
        bump(&l.answers_out);
        bump(&l.offers_out);
        bump(&l.offers_out);
        bump(&l.answers_in);
        for _ in 0..4 {
            bump(&l.ice_in);
        }
        for _ in 0..3 {
            bump(&l.ice_in_buffered);
        }
        bump(&l.ice_in_failed);
        bump(&l.ice_in_failed);
        for _ in 0..5 {
            bump(&l.ice_out);
        }
        bump(&l.ice_out_failed);
        bump(&l.tracks_published);
        bump(&l.tracks_published);
        for _ in 0..3 {
            bump(&l.tracks_subscribed);
        }
        assert_eq!(
            l.counters(),
            concat!(
                "offer_in=1 answer_out=1 offer_out=2 answer_in=1 ",
                "ice_in=4 ice_buffered=3 ice_in_failed=2 ice_out=5 ice_out_failed=1 ",
                "tracks_pub=2 tracks_sub=3"
            )
        );
    }

    /// The line emitted when negotiation ends and the session record must never disagree about
    /// the ICE counts - one is built out of the other precisely so they cannot drift.
    #[test]
    fn the_terminal_ice_line_carries_the_same_figures_as_the_record() {
        let l = ledger();
        bump(&l.ice_in);
        bump(&l.ice_out);
        assert!(l.counters().contains(&l.ice_counters()));
    }

    #[test]
    fn the_record_reports_the_last_ice_state_seen() {
        let l = ledger();
        l.set_ice_state("Checking");
        l.set_ice_state("Failed");
        assert!(l.summary().contains("ice_state=Failed"));
    }

    /// In P2P the server never sees ICE, so the record must not print an ICE figure it cannot
    /// measure: it says `mode=p2p` and `paired_ms`, and `paired_ms=-` means nobody ever came.
    #[test]
    fn a_p2p_record_reports_pairing_and_no_ice_state() {
        let l = CallLedger::new("room-1".into(), "user-1:dev-a".into(), RoomMode::P2p);
        l.end(Disposition::ClientClose);
        let s = l.summary();
        assert!(s.contains("mode=p2p"), "{}", s);
        assert!(s.contains("paired_ms=-"), "{}", s);
        assert!(!s.contains("connected_ms"), "{}", s);
        assert!(!s.contains("ice_state"), "{}", s);
        l.mark_connected();
        assert!(!l.summary().contains("paired_ms=-"));
    }

    /// The wire spelling the client sends; an absent field is the original SFU design.
    #[test]
    fn join_reads_its_mode_and_defaults_to_sfu() {
        let p2p: SignalMessage =
            serde_json::from_str(r#"{"type":"Join","room_id":"r","room_token":"t","mode":"p2p"}"#)
                .unwrap();
        assert!(matches!(
            p2p,
            SignalMessage::Join {
                mode: RoomMode::P2p,
                ..
            }
        ));
        let legacy: SignalMessage =
            serde_json::from_str(r#"{"type":"Join","room_id":"r","room_token":"t"}"#).unwrap();
        assert!(matches!(
            legacy,
            SignalMessage::Join {
                mode: RoomMode::Sfu,
                ..
            }
        ));
        assert_eq!(
            serde_json::to_string(&SignalMessage::PeerLeft { peer: None }).unwrap(),
            r#"{"type":"PeerLeft"}"#
        );
    }

    /// `PeerAway` names how the other party's socket ended, and the field stays OFF the wire when
    /// unknown: an old client reads the frame it always read, a new one reads the cause.
    #[test]
    fn peer_away_carries_the_disposition_only_when_known() {
        assert_eq!(
            serde_json::to_string(&peer_away(
                Some("bob".into()),
                Some(Disposition::TransportError)
            ))
            .unwrap(),
            r#"{"type":"PeerAway","peer":"bob","disposition":"transport-error"}"#
        );
        assert_eq!(
            serde_json::to_string(&peer_away(None, None)).unwrap(),
            r#"{"type":"PeerAway"}"#
        );
    }

    /// A state with a legacy-window key set (secret `jwt-secret`) and the given suspension, serving `/ws` on a free port.
    async fn serve_calls(
        suspension: Arc<suspension::Suspension<SignalMessage>>,
    ) -> (Arc<AppState>, impl Fn(&str) -> String) {
        let state = Arc::new(AppState {
            rooms: DashMap::new(),
            p2p_rooms: DashMap::new(),
            access_keys: AccessKeys::legacy_for_tests("jwt-secret"),
            redis: None,
            call_room_secret: "secret".to_string(),
            p2p_seat_grace: DEFAULT_P2P_SEAT_GRACE,
            keepalive: std::time::Duration::from_secs(30),
            upgrade_origins: origin::UpgradeOrigins::Wildcard,
            refused_origins: log_repeat::RepeatCounter::new(4),
            draining: std::sync::RwLock::new(false),
            handing_off: Arc::new(std::sync::atomic::AtomicUsize::new(0)),
            room_end: None,
            suspension,
        });
        let app = Router::new()
            .route("/ws", get(ws_handler))
            .with_state(state.clone());
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, app).await.unwrap() });
        (state, move |user: &str| {
            let token = encode(
                &Header::default(),
                &serde_json::json!({ "sub": user, "exp": 4_000_000_000u64 }),
                &EncodingKey::from_secret(b"jwt-secret").unwrap(),
            )
            .unwrap();
            format!("ws://{addr}/ws?token={token}")
        })
    }

    /// The close frame a socket ends on, `None` when it ended any other way.
    async fn close_of(
        socket: &mut tokio_tungstenite::WebSocketStream<
            tokio_tungstenite::MaybeTlsStream<tokio::net::TcpStream>,
        >,
    ) -> Option<(u16, String)> {
        use tokio_tungstenite::tungstenite::Message as M;
        loop {
            match socket.next().await {
                Some(Ok(M::Close(Some(frame)))) => {
                    return Some((u16::from(frame.code), frame.reason.to_string()))
                }
                Some(Ok(_)) => continue,
                _ => return None,
            }
        }
    }

    /// Waits until `n` sockets of `user` are registered (the upgrade callback runs after the
    /// handshake completes on the client side).
    async fn registered(state: &AppState, user: &str, n: usize) {
        for _ in 0..200 {
            if state.suspension.sockets.count(user) >= n {
                return;
            }
            tokio::task::yield_now().await;
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        panic!("{user} never registered a socket");
    }

    /// THE EVENT: a suspended account's open signalling socket ends with 4403 and its reason, is
    /// forgotten by the registry (nothing left to reconnect through), and a neighbour's stays open.
    #[tokio::test]
    async fn a_suspended_accounts_signalling_socket_is_closed_with_4403_and_a_neighbours_is_not() {
        let suspension = Arc::new(suspension::Suspension::new(
            None,
            SignalMessage::AccountSuspended,
        ));
        let (state, url) = serve_calls(suspension).await;
        let (mut suspended, _) = tokio_tungstenite::connect_async(url("user-1"))
            .await
            .unwrap();
        let (mut neighbour, _) = tokio_tungstenite::connect_async(url("user-2"))
            .await
            .unwrap();
        registered(&state, "user-1", 1).await;
        registered(&state, "user-2", 1).await;

        assert_eq!(state.suspension.on_event("user-1"), 1);

        assert_eq!(
            close_of(&mut suspended).await,
            Some((4403, "ACCOUNT_SUSPENDED".to_string()))
        );
        for _ in 0..200 {
            if !state
                .suspension
                .sockets
                .accounts()
                .contains(&"user-1".to_string())
            {
                break;
            }
            tokio::time::sleep(std::time::Duration::from_millis(5)).await;
        }
        assert_eq!(
            state.suspension.sockets.accounts(),
            vec!["user-2".to_string()]
        );
        assert!(
            tokio::time::timeout(std::time::Duration::from_millis(300), neighbour.next())
                .await
                .is_err(),
            "a live account's socket was sent something"
        );
    }

    /// THE CATCH-UP: a replica cut off from Redis missed the event; asking core-service on its
    /// re-subscription closes the socket of the account suspended meanwhile, with the same 4403.
    #[tokio::test]
    async fn the_catch_up_closes_the_signalling_socket_of_an_account_suspended_while_cut_off() {
        use axum::routing::post;
        let core_app = Router::new().route(
            "/api/internal/users/suspended-among",
            post(
                |headers: HeaderMap, axum::Json(body): axum::Json<serde_json::Value>| async move {
                    assert_eq!(headers["x-internal-secret"], "core-secret");
                    assert_eq!(body["userIds"], serde_json::json!(["user-1"]));
                    axum::Json(serde_json::json!({ "suspendedIds": ["user-1"] }))
                },
            ),
        );
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let core_addr = listener.local_addr().unwrap();
        tokio::spawn(async move { axum::serve(listener, core_app).await.unwrap() });

        let suspension = Arc::new(suspension::Suspension::new(
            Some(suspension::CoreSuspensions::new(
                format!("http://{core_addr}"),
                "core-secret".to_string(),
            )),
            SignalMessage::AccountSuspended,
        ));
        let (state, url) = serve_calls(suspension).await;
        let (mut socket, _) = tokio_tungstenite::connect_async(url("user-1"))
            .await
            .unwrap();
        registered(&state, "user-1", 1).await;

        let outcome = state.suspension.catch_up().await;
        assert!(outcome.complete);
        assert_eq!(outcome.closed, 1);
        assert!(!state.suspension.is_pending());
        assert_eq!(
            close_of(&mut socket).await,
            Some((4403, "ACCOUNT_SUSPENDED".to_string()))
        );
    }
}
