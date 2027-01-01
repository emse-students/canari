//! The peer-to-peer signalling relay, driven end to end: the real binary, real WebSockets, real
//! room tokens - the exact frames a browser sends in `CallService.ts`.
//!
//! WHAT IT PROVES. Two users joining a `mode: "p2p"` room are paired with complementary roles, every
//! handshake frame one sends arrives VERBATIM at the other, a third user is refused with a reason,
//! and a party leaving is announced to the one left behind. That is the whole server half of a
//! 1:1 call since 2026-10-17: the media never touches this service. Since WP-GC2 (2026-11-13) it
//! also drives the MESH - a room of up to four seats with addressed frames - and every 1:1 test
//! reads through the pre-mesh view (`recv`), which is the proof the 1:1 wire did not change.
//!
//! WHAT IT DOES NOT. No browser and no ICE: whether two browsers then connect is the clients' half,
//! taken by hand (docs/wiki/frontend/modules/calls.md). The default 10 s keepalive is not waited
//! for here; the keepalive tests shorten it with `CALL_KEEPALIVE_MS` and keep every socket that must
//! stay alive POLLED (a socket answers a Ping only while it is read - see `drained`).
//!
//! THE TIMEOUTS ARE LIVENESS GUARDS ONLY: each wait is for a frame, and the bound exists so a hang
//! fails instead of stalling CI. Nothing is asserted on elapsed time.

use std::io::{BufRead, BufReader};
use std::process::{Child, Command, Stdio};
use std::time::Duration;

use futures_util::{SinkExt, StreamExt};
use jsonwebtoken::{encode, EncodingKey, Header};
use serde_json::{json, Value};
use tokio::net::TcpStream;
use tokio::time::timeout;
use tokio_tungstenite::tungstenite::Message;
use tokio_tungstenite::{connect_async, MaybeTlsStream, WebSocketStream};

const JWT_SECRET: &str = "test-jwt-secret";
const ROOM_SECRET: &str = "test-room-secret";
const LIVENESS: Duration = Duration::from_secs(20);
/// The keepalive of the half-open tests: short enough that detection (<= 3 periods) is quick, long
/// enough that a loaded CI runner never leaves a POLLED socket a full period without its Pong.
const TEST_KEEPALIVE_MS: u64 = 1000;

type Ws = WebSocketStream<MaybeTlsStream<TcpStream>>;

/// The service, killed when the test ends whatever its outcome.
struct Service {
    child: Child,
    port: u16,
    /// Every line the service logged so far - what a DROPPED frame leaves, since by definition it
    /// reaches no socket a test could read.
    log: std::sync::Arc<std::sync::Mutex<Vec<String>>>,
}

impl Service {
    /// Waits for a log line containing every one of `parts`, as an EVENT: the bound is LIVENESS,
    /// and nothing is asserted on how long it took.
    async fn logged(&self, parts: &[&str]) -> String {
        let log = self.log.clone();
        let wanted: Vec<String> = parts.iter().map(|p| p.to_string()).collect();
        timeout(LIVENESS, async move {
            loop {
                if let Some(line) = log
                    .lock()
                    .unwrap()
                    .iter()
                    .find(|l| wanted.iter().all(|p| l.contains(p.as_str())))
                {
                    return line.clone();
                }
                tokio::time::sleep(Duration::from_millis(20)).await;
            }
        })
        .await
        .unwrap_or_else(|_| panic!("the service never logged a line with {parts:?}"))
    }

    /// How many lines logged so far contain every one of `parts`, and the index of the first line
    /// containing `last` - to assert that the first were all logged BEFORE it.
    #[cfg(unix)]
    fn count_before(&self, parts: &[&str], last: &str) -> (usize, usize) {
        let log = self.log.lock().unwrap();
        let end = log
            .iter()
            .position(|l| l.contains(last))
            .unwrap_or_else(|| panic!("the service never logged {last:?}"));
        let n = log[..end]
            .iter()
            .filter(|l| parts.iter().all(|p| l.contains(p)))
            .count();
        (n, end)
    }
}

impl Drop for Service {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

/// The port in the service's "listening on <addr>" line, `None` for any other line.
fn bound_port(line: &str) -> Option<u16> {
    let addr = line.split("Call service listening on ").nth(1)?;
    let digits: String = addr
        .rsplit(':')
        .next()?
        .chars()
        .take_while(char::is_ascii_digit)
        .collect();
    digits.parse().ok()
}

/// Starts the binary on `PORT=0` and reads the port it BOUND from its own log line.
///
/// THE CHILD BINDS, AND NOTHING ELSE CAN HOLD THAT PORT. The previous shape picked a "free" port
/// here, released it, and let the child bind it later: between the two, a test running in parallel
/// could take it, so a test's readiness probe answered for ANOTHER test's service and its socket
/// was reset under it. The line is logged after `bind` returns, so it is also the readiness event -
/// no probe at all.
async fn start() -> Service {
    start_with_grace(None).await
}

/// [`start`], with `CALL_P2P_SEAT_GRACE_SEC` set when `grace_secs` is given. A grace of 0 makes the
/// expiry of an away seat an EVENT that follows its `PeerAway` at once - no wait in any test.
async fn start_with_grace(grace_secs: Option<u64>) -> Service {
    start_with(grace_secs, None).await
}

/// [`start_with_grace`], plus `CALL_KEEPALIVE_MS` when `keepalive_ms` is given: a short period
/// makes a silent peer's detection an event that follows within a few ticks.
async fn start_with(grace_secs: Option<u64>, keepalive_ms: Option<u64>) -> Service {
    start_listing(grace_secs, keepalive_ms, None).await
}

/// [`start_with`], plus `ALLOW_ORIGIN` when `origins` is given. Without it the service has no list:
/// the sockets of these tests name no origin, as a native client's do, and open all the same.
async fn start_listing(
    grace_secs: Option<u64>,
    keepalive_ms: Option<u64>,
    origins: Option<&str>,
) -> Service {
    start_full(grace_secs, keepalive_ms, origins, None).await
}

/// [`start_listing`], plus `CHAT_DELIVERY_URL` when `delivery` is given: where the service states
/// that a group room emptied. Without it nothing is stated, as on an estate that sets none.
async fn start_full(
    grace_secs: Option<u64>,
    keepalive_ms: Option<u64>,
    origins: Option<&str>,
    delivery: Option<&str>,
) -> Service {
    let mut command = Command::new(env!("CARGO_BIN_EXE_call-service"));
    match delivery {
        Some(url) => command.env("CHAT_DELIVERY_URL", url),
        None => command.env_remove("CHAT_DELIVERY_URL"),
    };
    match origins {
        Some(list) => command.env("ALLOW_ORIGIN", list),
        None => command.env_remove("ALLOW_ORIGIN"),
    };
    match grace_secs {
        Some(secs) => command.env("CALL_P2P_SEAT_GRACE_SEC", secs.to_string()),
        None => command.env_remove("CALL_P2P_SEAT_GRACE_SEC"),
    };
    match keepalive_ms {
        Some(ms) => command.env("CALL_KEEPALIVE_MS", ms.to_string()),
        None => command.env_remove("CALL_KEEPALIVE_MS"),
    };
    let mut child = command
        .env("PORT", "0")
        .env("RUST_LOG", "info")
        .env("NO_COLOR", "1")
        .env("JWT_SECRET", JWT_SECRET)
        // The test signs its members HS256 with the shared secret, which only the rolling window
        // still honours (`src/access_token.rs`); held open for ever, so no clock decides a test.
        .env("ACCESS_TOKEN_LEGACY_HS256_LOCAL_FOREVER", "1")
        .env("CALL_ROOM_SECRET", ROOM_SECRET)
        .env_remove("CLOUDFLARE_CALLS_API_TOKEN")
        .env_remove("CLOUDFLARE_TURN_KEY_ID")
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .expect("spawn call-service");
    let stdout = child.stdout.take().expect("piped stdout");
    // One thread reads the log for the whole run: it hands over the port, then keeps draining so
    // the child never blocks on a full pipe.
    let (tx, rx) = std::sync::mpsc::channel();
    let log = std::sync::Arc::new(std::sync::Mutex::new(Vec::new()));
    let sink = log.clone();
    std::thread::spawn(move || {
        let mut tx = Some(tx);
        for line in BufReader::new(stdout).lines().map_while(Result::ok) {
            sink.lock().unwrap().push(line.clone());
            if let Some(port) = bound_port(&line) {
                if let Some(tx) = tx.take() {
                    let _ = tx.send(port);
                }
            }
        }
    });
    let mut service = Service {
        child,
        port: 0,
        log,
    };
    // An event, bounded by LIVENESS: the channel closes without a port if the child exits first.
    service.port = tokio::task::spawn_blocking(move || rx.recv_timeout(LIVENESS))
        .await
        .unwrap()
        .expect("call-service never logged the port it bound");
    service
}

#[test]
fn the_bound_port_is_read_from_the_listening_line_only() {
    assert_eq!(
        bound_port(
            "2026-10-18T00:00:00Z  INFO call_service: Call service listening on 0.0.0.0:41234"
        ),
        Some(41234)
    );
    assert_eq!(
        bound_port("INFO call_service: something else on 0.0.0.0:1"),
        None
    );
}

fn exp() -> usize {
    (std::time::SystemTime::now()
        .duration_since(std::time::UNIX_EPOCH)
        .unwrap()
        .as_secs()
        + 300) as usize
}

fn session_token(user: &str) -> String {
    encode(
        &Header::default(),
        &json!({ "sub": user, "exp": exp() }),
        &EncodingKey::from_secret(JWT_SECRET.as_bytes()).unwrap(),
    )
    .unwrap()
}

fn room_token(user: &str, room: &str) -> String {
    room_token_for_group(user, room, "g")
}

/// A room token naming `seats` (the `max_seats` claim chat-delivery-service signs for a group call).
fn room_token_with_seats(user: &str, room: &str, seats: usize) -> String {
    encode(
        &Header::default(),
        &json!({ "sub": user, "room_id": room, "group_id": "g", "exp": exp(), "max_seats": seats }),
        &EncodingKey::from_secret(ROOM_SECRET.as_bytes()).unwrap(),
    )
    .unwrap()
}

fn room_token_for_group(user: &str, room: &str, group: &str) -> String {
    encode(
        &Header::default(),
        &json!({ "sub": user, "room_id": room, "group_id": group, "exp": exp() }),
        &EncodingKey::from_secret(ROOM_SECRET.as_bytes()).unwrap(),
    )
    .unwrap()
}

/// The upgrade request of `user`: the access token rides in the `canari_ws_token` cookie, because a
/// `?token=` query is refused since 2026-12-31.
fn request_for(
    port: u16,
    user: &str,
) -> tokio_tungstenite::tungstenite::handshake::client::Request {
    use tokio_tungstenite::tungstenite::client::IntoClientRequest;
    let mut request = format!("ws://127.0.0.1:{port}/ws")
        .into_client_request()
        .unwrap();
    request.headers_mut().insert(
        "cookie",
        format!("canari_ws_token={}", session_token(user))
            .parse()
            .unwrap(),
    );
    request
}

async fn connect(svc: &Service, user: &str) -> Ws {
    connect_async(request_for(svc.port, user))
        .await
        .expect("ws connect")
        .0
}

/// The status a handshake naming `origin` is answered with: `Ok` when the socket opened.
async fn handshake_from(svc: &Service, origin: Option<&str>) -> Result<u16, u16> {
    use tokio_tungstenite::tungstenite::Error as WsError;

    let mut request = request_for(svc.port, "origin-user");
    if let Some(origin) = origin {
        request
            .headers_mut()
            .insert("origin", origin.parse().unwrap());
    }
    match connect_async(request).await {
        Ok((_socket, answer)) => Ok(answer.status().as_u16()),
        Err(WsError::Http(answer)) => Err(answer.status().as_u16()),
        Err(other) => panic!("neither an open socket nor an HTTP answer: {other:?}"),
    }
}

#[tokio::test]
async fn a_socket_opens_from_a_listed_origin_and_from_no_origin() {
    let svc = start_listing(None, None, Some("https://app.example,tauri://localhost")).await;

    assert_eq!(
        handshake_from(&svc, Some("https://app.example")).await,
        Ok(101)
    );
    assert_eq!(
        handshake_from(&svc, Some("tauri://localhost")).await,
        Ok(101)
    );
    assert_eq!(handshake_from(&svc, None).await, Ok(101));
}

#[tokio::test]
async fn an_upgrade_from_an_origin_that_is_not_listed_is_a_403_with_a_valid_token() {
    let svc = start_listing(None, None, Some("https://app.example,tauri://localhost")).await;

    assert_eq!(
        handshake_from(&svc, Some("https://sibling.app.example")).await,
        Err(403)
    );
    assert_eq!(handshake_from(&svc, Some("null")).await, Err(403));
}

#[tokio::test]
async fn a_wildcard_or_no_list_admits_no_page() {
    for origins in [Some("*"), None] {
        let svc = start_listing(None, None, origins).await;

        assert_eq!(
            handshake_from(&svc, Some("https://app.example")).await,
            Err(403),
            "{origins:?}"
        );
        assert_eq!(handshake_from(&svc, None).await, Ok(101), "{origins:?}");
    }
}

async fn send(ws: &mut Ws, frame: Value) {
    ws.send(Message::Text(frame.to_string().into()))
        .await
        .unwrap();
}

/// The next JSON frame AS A CLIENT OLDER THAN THE MESH READS IT: the two mesh fields, `peer` (on
/// `PeerReady`, `PeerLeft`, `PeerAway`) and `from` (stamped on every relayed frame), are removed -
/// such a client ignores both. Every 1:1 test below asserts through this view, so it is also the
/// proof that the 1:1 wire is unchanged for a client of before 1.7.0 (WP-GC2).
async fn recv(ws: &mut Ws) -> Value {
    let mut frame = recv_raw(ws).await;
    if let Some(o) = frame.as_object_mut() {
        o.remove("peer");
        o.remove("from");
    }
    frame
}

/// The next JSON frame exactly as the service wrote it, skipping transport frames.
async fn recv_raw(ws: &mut Ws) -> Value {
    timeout(LIVENESS, async {
        loop {
            match ws
                .next()
                .await
                .expect("socket ended")
                .expect("socket error")
            {
                Message::Text(t) => return serde_json::from_str::<Value>(&t).unwrap(),
                _ => continue,
            }
        }
    })
    .await
    .expect("no frame arrived")
}

/// Reads the `Joined` frame of `room` and returns the resume token it carries for this seat.
async fn joined(ws: &mut Ws, room: &str) -> String {
    let frame = recv(ws).await;
    assert_eq!(frame["type"], "Joined", "{frame}");
    assert_eq!(frame["room_id"], room, "{frame}");
    frame["resume_token"]
        .as_str()
        .expect("a p2p Joined carries a resume token")
        .to_string()
}

/// Opens a new socket for `user` and joins `room` with a token as given (a resume token here).
async fn join_with(svc: &Service, user: &str, room: &str, token: &str) -> Ws {
    let mut ws = connect(svc, user).await;
    send(
        &mut ws,
        json!({ "type": "Join", "room_id": room, "room_token": token, "mode": "p2p" }),
    )
    .await;
    ws
}

/// Two users paired in `room`; returns both sockets and the resume token of each.
async fn paired(svc: &Service, room: &str) -> (Ws, String, Ws, String) {
    let mut alice = join(svc, "alice", room).await;
    let alice_resume = joined(&mut alice, room).await;
    let mut bob = join(svc, "bob", room).await;
    let bob_resume = joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );
    (alice, alice_resume, bob, bob_resume)
}

async fn join(svc: &Service, user: &str, room: &str) -> Ws {
    let mut ws = connect(svc, user).await;
    send(
        &mut ws,
        json!({ "type": "Join", "room_id": room, "room_token": room_token(user, room), "mode": "p2p" }),
    )
    .await;
    ws
}

#[tokio::test]
async fn two_users_are_paired_and_their_handshake_crosses_verbatim() {
    let svc = start().await;
    let room = "room-pair";

    let mut alice = join(&svc, "alice", room).await;
    joined(&mut alice, room).await;

    let mut bob = join(&svc, "bob", room).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );

    let offer = json!({ "type": "Offer", "sdp": "{\"type\":\"offer\",\"sdp\":\"v=0 alice\"}" });
    send(&mut alice, offer.clone()).await;
    assert_eq!(recv(&mut bob).await, offer);

    let answer = json!({ "type": "Answer", "sdp": "{\"type\":\"answer\",\"sdp\":\"v=0 bob\"}" });
    send(&mut bob, answer.clone()).await;
    assert_eq!(recv(&mut alice).await, answer);

    let ice = json!({ "type": "IceCandidate", "candidate": "{\"candidate\":\"candidate:1 1 udp 1 192.0.2.1 5000 typ host\"}" });
    send(&mut bob, ice.clone()).await;
    assert_eq!(recv(&mut alice).await, ice);
    send(&mut alice, ice.clone()).await;
    assert_eq!(recv(&mut bob).await, ice);

    // Alice hangs up: Bob is told, and his next frame has nobody to reach.
    alice.close(None).await.unwrap();
    assert_eq!(recv(&mut bob).await, json!({ "type": "PeerLeft" }));
}

/// THE 1:1 WIRE, RAW (review of #3491): the `recv` view strips the mesh fields, so it cannot see
/// them added. This test reads the frames EXACTLY as written: a 1:1 relay adds only the
/// server-stamped `from` and the `PeerReady`/`PeerLeft` `peer`, both of which a pre-mesh client
/// ignores, and never a `to` - and no other field. A new field on the 1:1 path fails here.
#[tokio::test]
async fn the_raw_one_to_one_wire_carries_exactly_the_known_fields() {
    let svc = start().await;
    let room = "room-raw";

    let mut alice = join(&svc, "alice", room).await;
    let alice_joined = recv_raw(&mut alice).await;
    let mut bob = join(&svc, "bob", room).await;
    let bob_joined = recv_raw(&mut bob).await;
    // `Joined` adds the seat count (`others`) beside the resume token, nothing else.
    for (frame, others) in [(&alice_joined, 0), (&bob_joined, 1)] {
        let mut keys: Vec<&str> = frame
            .as_object()
            .unwrap()
            .keys()
            .map(String::as_str)
            .collect();
        keys.sort_unstable();
        assert_eq!(
            keys,
            ["others", "resume_token", "room_id", "type"],
            "{frame}"
        );
        assert_eq!(frame["others"], others, "{frame}");
    }
    assert_eq!(
        recv_raw(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false, "peer": "alice" })
    );
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "peer": "bob" })
    );

    // An unaddressed 1:1 offer still reaches the other party, with `from` stamped and no `to`.
    let sdp = "{\"type\":\"offer\",\"sdp\":\"v=0 alice\"}";
    send(&mut alice, json!({ "type": "Offer", "sdp": sdp })).await;
    assert_eq!(
        recv_raw(&mut bob).await,
        json!({ "type": "Offer", "sdp": sdp, "from": "alice" })
    );

    alice.close(None).await.unwrap();
    assert_eq!(
        recv_raw(&mut bob).await,
        json!({ "type": "PeerLeft", "peer": "alice" })
    );
}

#[tokio::test]
async fn a_third_user_is_refused_with_a_reason() {
    let svc = start().await;
    let room = "room-full";

    let mut alice = join(&svc, "alice", room).await;
    recv(&mut alice).await; // Joined
    let mut bob = join(&svc, "bob", room).await;
    recv(&mut bob).await; // Joined
    recv(&mut bob).await; // PeerReady

    let mut carol = join(&svc, "carol", room).await;
    assert_eq!(
        recv(&mut carol).await,
        json!({ "type": "Refused", "reason": "room-full" })
    );
}

#[tokio::test]
async fn a_second_device_replaces_the_first_and_both_ends_are_told() {
    let svc = start().await;
    let room = "room-sibling";

    let mut alice = join(&svc, "alice", room).await;
    recv(&mut alice).await; // Joined
    let mut bob_phone = join(&svc, "bob", room).await;
    recv(&mut bob_phone).await; // Joined
    recv(&mut bob_phone).await; // PeerReady
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );

    let mut bob_pc = join(&svc, "bob", room).await;
    assert_eq!(recv(&mut bob_phone).await, json!({ "type": "PeerLeft" }));
    joined(&mut bob_pc, room).await;
    assert_eq!(
        recv(&mut bob_pc).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
    // Alice renegotiates from scratch with the new device.
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );
}

/// Knowing the room id is not enough: a VALID token for that id, signed for another conversation,
/// is refused before it is seated - so it is never paired and never receives a candidate - and
/// the real callee still pairs afterwards, the room untouched by the attempt.
#[tokio::test]
async fn a_token_for_another_group_is_refused_and_the_callee_still_pairs() {
    let svc = start().await;
    let room = "room-group";

    let mut alice = join(&svc, "alice", room).await;
    recv(&mut alice).await; // Joined

    let mut mallory = connect(&svc, "mallory").await;
    send(
        &mut mallory,
        json!({ "type": "Join", "room_id": room, "room_token": room_token_for_group("mallory", room, "other"), "mode": "p2p" }),
    )
    .await;
    assert_eq!(
        recv(&mut mallory).await,
        json!({ "type": "Refused", "reason": "group-mismatch" })
    );

    let mut bob = join(&svc, "bob", room).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
    // Alice's FIRST frame after her Joined is Bob's pairing: Mallory never produced one.
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );
}

/// A frame above the 64 KiB cap ends that socket instead of being parsed and forwarded.
#[tokio::test]
async fn an_oversized_frame_closes_the_socket() {
    let svc = start().await;
    let mut alice = join(&svc, "alice", "room-big").await;
    recv(&mut alice).await; // Joined

    let sdp = "a".repeat(65 * 1024);
    // The write itself may already fail once the server closes; only the ending is asserted.
    let _ = alice
        .send(Message::Text(
            json!({ "type": "Offer", "sdp": sdp }).to_string().into(),
        ))
        .await;
    let ended = timeout(LIVENESS, async {
        loop {
            match alice.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => return,
                Some(Ok(_)) => continue,
            }
        }
    })
    .await;
    assert!(ended.is_ok(), "an oversized frame must end the socket");
}

/// The MESSAGE cap, apart from the frame cap: 65 KiB sent as five 13 KiB fragments, every frame
/// well under 64 KiB. Only `max_message_size` can refuse it - without it the reassembled message
/// would be parsed and relayed.
#[tokio::test]
async fn an_oversized_message_in_small_frames_closes_the_socket() {
    use tokio_tungstenite::tungstenite::protocol::frame::coding::{Data, OpCode};
    use tokio_tungstenite::tungstenite::protocol::frame::Frame;

    let svc = start().await;
    let mut alice = join(&svc, "alice", "room-fragments").await;
    recv(&mut alice).await; // Joined

    let fragment = vec![b'a'; 13 * 1024];
    for i in 0..5 {
        let opcode = if i == 0 {
            OpCode::Data(Data::Text)
        } else {
            OpCode::Data(Data::Continue)
        };
        // A write may already fail once the server has closed; only the ending is asserted.
        let _ = alice
            .send(Message::Frame(Frame::message(
                fragment.clone(),
                opcode,
                i == 4,
            )))
            .await;
    }
    let ended = timeout(LIVENESS, async {
        loop {
            match alice.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => return,
                Some(Ok(_)) => continue,
            }
        }
    })
    .await;
    assert!(
        ended.is_ok(),
        "a message over the cap must end the socket, whatever its frame sizes"
    );
}

#[tokio::test]
async fn a_room_id_belongs_to_one_mode() {
    let svc = start().await;
    let room = "room-mode";

    let mut alice = join(&svc, "alice", room).await;
    recv(&mut alice).await; // Joined (p2p)

    let mut bob = connect(&svc, "bob").await;
    send(
        &mut bob,
        json!({ "type": "Join", "room_id": room, "room_token": room_token("bob", room) }),
    )
    .await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "Refused", "reason": "mode-mismatch" })
    );
}

/// CALL-WIFI (2026-10-19): a socket that dies WITHOUT a Close frame - a phone losing Wi-Fi - does
/// not end the call. The partner is told `PeerAway`, the same device takes its seat back with its
/// resume token, both are told `PeerReady { resumed: true }` with UNCHANGED roles, and the
/// handshake crosses again.
#[tokio::test]
async fn a_lost_socket_is_resumed_in_place_and_the_call_goes_on() {
    let svc = start().await;
    let room = "room-blip";
    let (mut alice, _, bob, bob_resume) = paired(&svc, room).await;

    // No Close frame: the TCP connection just goes, as when the radio does.
    drop(bob);
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerAway", "disposition": "transport-error" })
    );

    let mut bob = join_with(&svc, "bob", room, &bob_resume).await;
    let fresh = joined(&mut bob, room).await;
    assert_ne!(
        fresh, bob_resume,
        "every Joined carries a fresh resume token"
    );
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false, "resumed": true })
    );
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "resumed": true })
    );

    // The ICE restart offer crosses as any offer does.
    let offer = json!({ "type": "Offer", "sdp": "{\"type\":\"offer\",\"sdp\":\"v=0 restart\"}" });
    send(&mut alice, offer.clone()).await;
    assert_eq!(recv(&mut bob).await, offer);
}

/// A Close frame is a hangup, not a blip: the partner is told `PeerLeft` at once, and the resume
/// token of the seat that hung up opens nothing afterwards.
#[tokio::test]
async fn a_close_frame_frees_the_seat_and_its_resume_is_refused() {
    let svc = start().await;
    let room = "room-hangup";
    let (alice, alice_resume, mut bob, _) = paired(&svc, room).await;

    let mut alice = alice;
    alice.close(None).await.unwrap();
    assert_eq!(recv(&mut bob).await, json!({ "type": "PeerLeft" }));

    let mut again = join_with(&svc, "alice", room, &alice_resume).await;
    assert_eq!(
        recv(&mut again).await,
        json!({ "type": "Refused", "reason": "call-over" })
    );
}

/// The grace ran out (0 s here, so the expiry follows at once): the partner is told the call is
/// over, and the late resume is refused.
#[tokio::test]
async fn an_away_seat_that_is_not_resumed_ends_the_call() {
    let svc = start_with_grace(Some(0)).await;
    let room = "room-expired";
    let (mut alice, _, bob, bob_resume) = paired(&svc, room).await;

    drop(bob);
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerAway", "disposition": "transport-error" })
    );
    assert_eq!(recv(&mut alice).await, json!({ "type": "PeerLeft" }));

    let mut late = join_with(&svc, "bob", room, &bob_resume).await;
    assert_eq!(
        recv(&mut late).await,
        json!({ "type": "Refused", "reason": "call-over" })
    );
}

/// A resume token is bound to its holder: presented by another user's session it is refused
/// before anything is seated, and the away seat is still there for its owner.
#[tokio::test]
async fn a_resume_token_is_refused_to_another_user() {
    let svc = start().await;
    let room = "room-stolen";
    let (mut alice, _, bob, bob_resume) = paired(&svc, room).await;
    drop(bob);
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerAway", "disposition": "transport-error" })
    );

    let mut mallory = join_with(&svc, "mallory", room, &bob_resume).await;
    assert_eq!(
        recv(&mut mallory).await,
        json!({ "type": "Refused", "reason": "token-refused" })
    );

    let mut bob = join_with(&svc, "bob", room, &bob_resume).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false, "resumed": true })
    );
}

/// The polite side cannot restart ICE itself, so it ASKS: the request crosses verbatim to the
/// initiator, which is the one that offers.
#[tokio::test]
async fn an_ice_restart_request_reaches_the_initiator() {
    let svc = start().await;
    let room = "room-restart-ask";
    let (mut alice, _, mut bob, _) = paired(&svc, room).await;

    send(&mut bob, json!({ "type": "IceRestartRequest" })).await;
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "IceRestartRequest" })
    );
}

/// The sender's OS took its microphone: the partner is told, verbatim, and told again when the
/// microphone comes back - the only way it can tell a suspended microphone from a silent speaker.
#[tokio::test]
async fn a_suspended_microphone_is_told_to_the_partner_both_ways() {
    let svc = start().await;
    let room = "room-mic-suspended";
    let (mut alice, _, mut bob, _) = paired(&svc, room).await;

    send(
        &mut bob,
        json!({ "type": "MicSuspended", "suspended": true }),
    )
    .await;
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "MicSuspended", "suspended": true })
    );
    send(
        &mut bob,
        json!({ "type": "MicSuspended", "suspended": false }),
    )
    .await;
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "MicSuspended", "suspended": false })
    );
}

/// A microphone state sent before the `Join` completed has nobody to go to: it is dropped with a
/// line, and the socket goes on to join and pair as if it had never been sent.
#[tokio::test]
async fn a_microphone_state_before_join_is_dropped_and_the_socket_lives_on() {
    let svc = start().await;
    let room = "room-mic-early";
    let mut alice = connect(&svc, "alice").await;
    send(
        &mut alice,
        json!({ "type": "MicSuspended", "suspended": true }),
    )
    .await;
    svc.logged(&["sent mic-suspended before Join completed - dropped"])
        .await;

    send(
        &mut alice,
        json!({ "type": "Join", "room_id": room, "room_token": room_token("alice", room), "mode": "p2p" }),
    )
    .await;
    joined(&mut alice, room).await;
    let mut bob = join(&svc, "bob", room).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
    // Bob's next frame is Alice's marker: the early state was never queued for him.
    let marker = json!({ "type": "IceCandidate", "candidate": "{}" });
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );
    send(&mut alice, marker.clone()).await;
    assert_eq!(recv(&mut bob).await, marker);
}

/// An SFU-mode session has no partner to tell: the frame is refused by name, never relayed.
#[tokio::test]
async fn a_microphone_state_outside_p2p_mode_is_dropped_by_name() {
    let svc = start().await;
    let room = "room-mic-sfu";
    let mut alice = connect(&svc, "alice").await;
    send(
        &mut alice,
        json!({ "type": "Join", "room_id": room, "room_token": room_token("alice", room) }),
    )
    .await;
    assert_eq!(recv(&mut alice).await["type"], "Joined");
    send(
        &mut alice,
        json!({ "type": "MicSuspended", "suspended": true }),
    )
    .await;
    svc.logged(&["sent p2p-only frame mic-suspended in an SFU room - dropped"])
        .await;
}

/// Sent while the partner is AWAY, the state is dropped (with a line, and no ICE failure counted);
/// after the resume the sender says it again - what `CallService.announceMicOnPairing` does - and
/// THAT one arrives, first, alone.
#[tokio::test]
async fn a_microphone_state_while_the_partner_is_away_is_dropped_then_re_announced() {
    let svc = start().await;
    let room = "room-mic-away";
    let (mut alice, _, bob, bob_resume) = paired(&svc, room).await;

    drop(bob);
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerAway", "disposition": "transport-error" })
    );
    send(
        &mut alice,
        json!({ "type": "MicSuspended", "suspended": true }),
    )
    .await;
    svc.logged(&[
        "sent mic-suspended in p2p room",
        "while the other party is away - dropped",
    ])
    .await;

    let mut bob = join_with(&svc, "bob", room, &bob_resume).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false, "resumed": true })
    );
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "resumed": true })
    );
    send(
        &mut alice,
        json!({ "type": "MicSuspended", "suspended": true }),
    )
    .await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "MicSuspended", "suspended": true })
    );

    // The dropped state is not an ICE failure: Alice's record says so when her session ends.
    alice.close(None).await.unwrap();
    assert_eq!(recv(&mut bob).await, json!({ "type": "PeerLeft" }));
    let end = svc
        .logged(&["session end room=room-mic-away", "peer=alice"])
        .await;
    assert!(end.contains("ice_in_failed=0"), "{end}");
}

/// The state goes to the paired seat and to no one else: a second pair in another room (the same
/// two users, other sockets) never sees it - its next frame is its own partner's.
#[tokio::test]
async fn a_microphone_state_reaches_the_paired_seat_only() {
    let svc = start().await;
    let (mut alice, _, mut bob, _) = paired(&svc, "room-mic-one").await;
    let (mut other_alice, _, mut other_bob, _) = paired(&svc, "room-mic-two").await;

    send(
        &mut alice,
        json!({ "type": "MicSuspended", "suspended": true }),
    )
    .await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "MicSuspended", "suspended": true })
    );

    let marker = json!({ "type": "IceCandidate", "candidate": "{\"c\":1}" });
    send(&mut other_alice, marker.clone()).await;
    assert_eq!(recv(&mut other_bob).await, marker);
    send(&mut other_bob, marker.clone()).await;
    assert_eq!(recv(&mut other_alice).await, marker);
    // And Alice, the sender, is not echoed her own frame.
    send(&mut bob, marker.clone()).await;
    assert_eq!(recv(&mut alice).await, marker);
}

/// A resume can arrive before the server saw the old socket die. The old socket is then CLOSED,
/// not left half-open for the keepalive to find, and its closing tells the partner nothing.
#[tokio::test]
async fn a_resume_over_a_live_socket_closes_the_old_one() {
    let svc = start().await;
    let room = "room-live-resume";
    let (mut alice, _, mut bob_old, bob_resume) = paired(&svc, room).await;

    let mut bob = join_with(&svc, "bob", room, &bob_resume).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false, "resumed": true })
    );
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "resumed": true })
    );

    let closed = timeout(LIVENESS, async {
        loop {
            match bob_old.next().await {
                None | Some(Err(_)) | Some(Ok(Message::Close(_))) => return,
                Some(Ok(Message::Text(t))) => panic!("the replaced socket got a frame: {t}"),
                Some(Ok(_)) => continue,
            }
        }
    })
    .await;
    assert!(closed.is_ok(), "the replaced socket must be closed");

    // Alice's next frame is Bob's, from his NEW socket: the old one's end was not announced.
    let offer = json!({ "type": "Offer", "sdp": "{\"type\":\"offer\",\"sdp\":\"v=0 again\"}" });
    send(&mut bob, offer.clone()).await;
    assert_eq!(recv(&mut alice).await, offer);
}

/// Reads `ws` on a task of its own for as long as it lives, forwarding each JSON frame. A socket is
/// answered (Pong) only while it is READ, so a party that must stay alive under a short keepalive
/// is never left unpolled while the test drives the other one - no window of time decides a test.
fn drained(mut ws: Ws) -> tokio::sync::mpsc::UnboundedReceiver<Value> {
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        while let Some(Ok(msg)) = ws.next().await {
            if let Message::Text(t) = msg {
                if tx.send(serde_json::from_str::<Value>(&t).unwrap()).is_err() {
                    return;
                }
            }
        }
    });
    rx
}

/// The next frame a drained socket forwarded, in the pre-mesh view [`recv`] reads.
async fn next(rx: &mut tokio::sync::mpsc::UnboundedReceiver<Value>) -> Value {
    let mut frame = timeout(LIVENESS, rx.recv())
        .await
        .expect("no frame arrived")
        .expect("socket ended");
    if let Some(o) = frame.as_object_mut() {
        o.remove("peer");
        o.remove("from");
    }
    frame
}

/// Alice joins and is drained AT ONCE, then Bob joins and reads his pairing; Bob's socket is then
/// left unread - a half-open socket's shape - while Alice keeps answering every Ping.
async fn paired_with_a_silent_bob(
    svc: &Service,
    room: &str,
) -> (tokio::sync::mpsc::UnboundedReceiver<Value>, Ws, String) {
    let mut alice = join(svc, "alice", room).await;
    joined(&mut alice, room).await;
    let mut alice = drained(alice);
    let mut bob = join(svc, "bob", room).await;
    let bob_resume = joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
    assert_eq!(
        next(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );
    (alice, bob, bob_resume)
}

/// The bench's 14 s and 90 s failures (2026-10-19): a phone losing Wi-Fi leaves a HALF-OPEN socket
/// that never errors, so the seat was never marked away and the partner never learnt anything. Now
/// a peer that answers no keepalive ping is held dead: the partner gets `PeerAway`, and - grace 0
/// here - `PeerLeft` right after, so a ghost call ends on the partner too.
#[tokio::test]
async fn a_silent_half_open_peer_is_held_dead_and_the_partner_is_told() {
    let svc = start_with(Some(0), Some(TEST_KEEPALIVE_MS)).await;
    let room = "room-half-open";
    let (mut alice, _bob_silent, _) = paired_with_a_silent_bob(&svc, room).await;

    assert_eq!(
        next(&mut alice).await,
        json!({ "type": "PeerAway", "disposition": "keepalive-lost" })
    );
    assert_eq!(next(&mut alice).await, json!({ "type": "PeerLeft" }));
}

/// The same silent peer, with a grace: it comes back on a new socket and resumes its seat. Alice is
/// polled throughout, so she is never the one held dead while Bob rejoins.
#[tokio::test]
async fn a_peer_held_dead_by_the_keepalive_can_still_resume() {
    let svc = start_with(None, Some(TEST_KEEPALIVE_MS)).await;
    let room = "room-half-open-resume";
    let (mut alice, _bob_silent, bob_resume) = paired_with_a_silent_bob(&svc, room).await;
    assert_eq!(
        next(&mut alice).await,
        json!({ "type": "PeerAway", "disposition": "keepalive-lost" })
    );

    let mut bob = join_with(&svc, "bob", room, &bob_resume).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false, "resumed": true })
    );
    assert_eq!(
        next(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "resumed": true })
    );
}

// ---- The mesh (WP-GC2, 2026-11-13) ----

/// Joins `room` as `user` with a token naming `seats`, and reads its `Joined`.
async fn join_mesh(svc: &Service, user: &str, room: &str, seats: usize) -> Ws {
    let mut ws = connect(svc, user).await;
    send(
        &mut ws,
        json!({ "type": "Join", "room_id": room, "room_token": room_token_with_seats(user, room, seats), "mode": "p2p" }),
    )
    .await;
    ws
}

/// Three users in a four-seat room: each newcomer is paired with every one already there, the
/// earlier one initiating; a frame reaches ONLY the user it names, stamped with its sender (a
/// forged `from` is overwritten); one participant leaving is told to the others by name, and the
/// two left go on talking.
#[tokio::test]
async fn a_mesh_pairs_everyone_routes_by_addressee_and_survives_a_departure() {
    let svc = start().await;
    let room = "room-mesh";

    let mut alice = join_mesh(&svc, "alice", room, 4).await;
    joined(&mut alice, room).await;
    let mut bob = join_mesh(&svc, "bob", room, 4).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv_raw(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false, "peer": "alice" })
    );
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "peer": "bob" })
    );
    let mut carol = join_mesh(&svc, "carol", room, 4).await;
    joined(&mut carol, room).await;
    // Carol is the polite side of both of her pairs; alice and bob each initiate toward her.
    let mut carols = vec![recv_raw(&mut carol).await, recv_raw(&mut carol).await];
    carols.sort_by_key(|f| f["peer"].as_str().unwrap_or("").to_string());
    assert_eq!(
        carols,
        vec![
            json!({ "type": "PeerReady", "initiator": false, "peer": "alice" }),
            json!({ "type": "PeerReady", "initiator": false, "peer": "bob" }),
        ]
    );
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "peer": "carol" })
    );
    assert_eq!(
        recv_raw(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": true, "peer": "carol" })
    );

    // Alice offers to carol, claiming to be bob: carol receives it FROM alice, and bob nothing.
    send(
        &mut alice,
        json!({ "type": "Offer", "sdp": "v=0 a-to-c", "to": "carol", "from": "bob" }),
    )
    .await;
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "Offer", "sdp": "v=0 a-to-c", "from": "alice" })
    );
    // An unaddressed frame in a mesh goes nowhere, and says so.
    send(&mut alice, json!({ "type": "Offer", "sdp": "v=0 nobody" })).await;
    svc.logged(&["naming no addressee", "room-mesh"]).await;
    // A microphone state names nobody and reaches everyone.
    send(
        &mut carol,
        json!({ "type": "MicSuspended", "suspended": true }),
    )
    .await;
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "MicSuspended", "suspended": true, "from": "carol" })
    );
    assert_eq!(
        recv_raw(&mut bob).await,
        json!({ "type": "MicSuspended", "suspended": true, "from": "carol" })
    );
    // Bob's first frame was the broadcast: the misaddressed offer never reached him.

    // Bob hangs up: both others are told it was BOB, and alice and carol go on.
    bob.close(None).await.unwrap();
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "PeerLeft", "peer": "bob" })
    );
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "PeerLeft", "peer": "bob" })
    );
    send(
        &mut carol,
        json!({ "type": "Answer", "sdp": "v=0 c-to-a", "to": "alice" }),
    )
    .await;
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "Answer", "sdp": "v=0 c-to-a", "from": "carol" })
    );
}

/// Alice, bob and carol in a four-seat room, every pairing read: returns the three sockets.
async fn mesh_of_three(svc: &Service, room: &str) -> (Ws, Ws, Ws) {
    let mut alice = join_mesh(svc, "alice", room, 4).await;
    joined(&mut alice, room).await;
    let mut bob = join_mesh(svc, "bob", room, 4).await;
    joined(&mut bob, room).await;
    recv_raw(&mut bob).await; // PeerReady alice
    recv_raw(&mut alice).await; // PeerReady bob
    let mut carol = join_mesh(svc, "carol", room, 4).await;
    joined(&mut carol, room).await;
    recv_raw(&mut carol).await; // PeerReady alice | bob
    recv_raw(&mut carol).await; // PeerReady alice | bob
    recv_raw(&mut alice).await; // PeerReady carol
    recv_raw(&mut bob).await; // PeerReady carol
    (alice, bob, carol)
}

/// ONE DEVICE PER USER, IN A MESH (WP-GC8): bob's second device joins a three-party call. The
/// replaced device gets `PeerLeft` naming nobody; alice and carol each get exactly ONE
/// `PeerReady` for "bob" - his USER id, the same `peer` as before, `resumed` absent (build anew) -
/// and no `PeerLeft` or `PeerAway` for him; the new device is paired from nothing with both, the
/// polite side of each. Then no third leg: the old device's frames reach nobody, and every frame
/// `from: "bob"` alice reads after that `PeerReady` is the new device's.
#[tokio::test]
async fn a_second_device_in_a_mesh_replaces_the_first_with_one_peer_ready_per_participant() {
    let svc = start().await;
    let room = "room-mesh-sibling";
    let (mut alice, mut bob_phone, mut carol) = mesh_of_three(&svc, room).await;

    let mut bob_pc = join_mesh(&svc, "bob", room, 4).await;
    assert_eq!(
        recv_raw(&mut bob_phone).await,
        json!({ "type": "PeerLeft" })
    );
    joined(&mut bob_pc, room).await;
    let mut bobs = vec![recv_raw(&mut bob_pc).await, recv_raw(&mut bob_pc).await];
    bobs.sort_by_key(|f| f["peer"].as_str().unwrap_or("").to_string());
    assert_eq!(
        bobs,
        vec![
            json!({ "type": "PeerReady", "initiator": false, "peer": "alice" }),
            json!({ "type": "PeerReady", "initiator": false, "peer": "carol" }),
        ]
    );
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true, "peer": "bob" })
    );
    // Carol was the polite side toward bob's phone; toward the new device she initiates.
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "PeerReady", "initiator": true, "peer": "bob" })
    );
    svc.logged(&["[multi-device] p2p room", "replaced by"])
        .await;

    // The replaced device still trickling: dropped, its record already says why.
    send(
        &mut bob_phone,
        json!({ "type": "Answer", "sdp": "v=0 stale", "to": "alice" }),
    )
    .await;
    // The new leg negotiates: alice's next frame is the NEW device's answer - nothing between.
    send(
        &mut alice,
        json!({ "type": "Offer", "sdp": "v=0 a-to-b2", "to": "bob" }),
    )
    .await;
    assert_eq!(
        recv_raw(&mut bob_pc).await,
        json!({ "type": "Offer", "sdp": "v=0 a-to-b2", "from": "alice" })
    );
    send(
        &mut bob_pc,
        json!({ "type": "Answer", "sdp": "v=0 b2-to-a", "to": "alice" }),
    )
    .await;
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "Answer", "sdp": "v=0 b2-to-a", "from": "bob" })
    );
    // Carol's pair with alice was never touched: her next frame is alice's, nothing about bob.
    send(
        &mut alice,
        json!({ "type": "IceCandidate", "candidate": "c-a", "to": "carol" }),
    )
    .await;
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "IceCandidate", "candidate": "c-a", "from": "alice" })
    );
    // The replaced device's Close frees nothing and is told to nobody: bob's new device leaving
    // is the one PeerLeft alice sees.
    bob_phone.close(None).await.unwrap();
    bob_pc.close(None).await.unwrap();
    assert_eq!(
        recv_raw(&mut alice).await,
        json!({ "type": "PeerLeft", "peer": "bob" })
    );
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "PeerLeft", "peer": "bob" })
    );
}

/// A participant AWAY while bob's device is replaced: the new device is told `PeerAway` for her,
/// she is told nothing then, and her resume pairs her with bob from nothing (`resumed` absent - she
/// drops her leg to the old device) and with carol as a resume (`resumed: true`).
#[tokio::test]
async fn a_participant_away_during_a_replacement_resumes_into_a_fresh_pair_with_the_new_device() {
    let svc = start().await;
    let room = "room-mesh-sibling-away";
    let mut alice = join_mesh(&svc, "alice", room, 4).await;
    let alice_resume = joined(&mut alice, room).await;
    let mut bob_phone = join_mesh(&svc, "bob", room, 4).await;
    joined(&mut bob_phone, room).await;
    recv_raw(&mut bob_phone).await; // PeerReady alice
    recv_raw(&mut alice).await; // PeerReady bob
    let mut carol = join_mesh(&svc, "carol", room, 4).await;
    joined(&mut carol, room).await;
    recv_raw(&mut carol).await;
    recv_raw(&mut carol).await;
    recv_raw(&mut alice).await; // PeerReady carol
    recv_raw(&mut bob_phone).await; // PeerReady carol

    // Alice's radio goes: no Close frame.
    drop(alice);
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "PeerAway", "peer": "alice", "disposition": "transport-error" })
    );
    assert_eq!(
        recv_raw(&mut bob_phone).await,
        json!({ "type": "PeerAway", "peer": "alice", "disposition": "transport-error" })
    );

    let mut bob_pc = join_mesh(&svc, "bob", room, 4).await;
    assert_eq!(
        recv_raw(&mut bob_phone).await,
        json!({ "type": "PeerLeft" })
    );
    joined(&mut bob_pc, room).await;
    assert_eq!(
        recv_raw(&mut bob_pc).await,
        json!({ "type": "PeerAway", "peer": "alice", "disposition": "transport-error" })
    );
    assert_eq!(
        recv_raw(&mut bob_pc).await,
        json!({ "type": "PeerReady", "initiator": false, "peer": "carol" })
    );
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "PeerReady", "initiator": true, "peer": "bob" })
    );

    let mut alice = join_with(&svc, "alice", room, &alice_resume).await;
    joined(&mut alice, room).await;
    let mut alices = vec![recv_raw(&mut alice).await, recv_raw(&mut alice).await];
    alices.sort_by_key(|f| f["peer"].as_str().unwrap_or("").to_string());
    assert_eq!(
        alices,
        vec![
            json!({ "type": "PeerReady", "initiator": true, "peer": "bob" }),
            json!({ "type": "PeerReady", "initiator": true, "resumed": true, "peer": "carol" }),
        ]
    );
    assert_eq!(
        recv_raw(&mut bob_pc).await,
        json!({ "type": "PeerReady", "initiator": false, "peer": "alice" })
    );
    assert_eq!(
        recv_raw(&mut carol).await,
        json!({ "type": "PeerReady", "initiator": false, "resumed": true, "peer": "alice" })
    );
}

/// The cap is the server's: the fifth user of an audio group call (4 seats) and the fourth of a
/// video one (3 seats) are refused `room-full`, and the seated are untouched.
#[tokio::test]
async fn a_mesh_refuses_the_user_past_its_cap() {
    let svc = start().await;
    for (room, seats) in [("room-audio-cap", 4usize), ("room-video-cap", 3)] {
        let mut seated = Vec::new();
        for i in 0..seats {
            let mut ws = join_mesh(&svc, &format!("u{i}"), room, seats).await;
            joined(&mut ws, room).await;
            seated.push(ws);
        }
        let mut late = join_mesh(&svc, "late", room, seats).await;
        assert_eq!(
            recv(&mut late).await,
            json!({ "type": "Refused", "reason": "room-full" })
        );
        svc.logged(&["refused from p2p room", room, "already hold its"])
            .await;
    }
}

/// Reads frames until one of type `kind` arrives, and returns it raw (the frames before it are the
/// pairings this test does not look at).
async fn until(ws: &mut Ws, kind: &str) -> Value {
    loop {
        let frame = recv_raw(ws).await;
        if frame["type"] == kind {
            return frame;
        }
    }
}

/// THE EMPTY-ROOM ANSWER (gate of the `group_calls_mode` flip, 2026-11-16): every p2p `Joined`
/// states how many seats OTHER users hold - present or away, since an away seat may resume - so a
/// member who answers a group call after everyone else left learns it from a fact, not a timer.
#[tokio::test]
async fn a_mesh_joined_counts_the_other_seats_away_included_and_an_emptied_room_says_zero() {
    let svc = start().await;
    let room = "room-others";
    let mut alice = join_mesh(&svc, "alice", room, 4).await;
    assert_eq!(until(&mut alice, "Joined").await["others"], 0);
    let mut bob = join_mesh(&svc, "bob", room, 4).await;
    assert_eq!(until(&mut bob, "Joined").await["others"], 1);
    let mut carol = join_mesh(&svc, "carol", room, 4).await;
    assert_eq!(until(&mut carol, "Joined").await["others"], 2);

    // Bob's radio goes (no Close frame): his seat is held, away, and still counted.
    drop(bob);
    assert_eq!(until(&mut alice, "PeerAway").await["peer"], "bob");
    let mut dave = join_mesh(&svc, "dave", room, 4).await;
    assert_eq!(until(&mut dave, "Joined").await["others"], 3);
    svc.logged(&["p2p joined", room, "others=3"]).await;

    // Everyone hangs up: the room is gone, and a late answer is told it holds nobody.
    let emptied = "room-emptied";
    let mut caller = join_mesh(&svc, "alice", emptied, 4).await;
    joined(&mut caller, emptied).await;
    let mut member = join_mesh(&svc, "bob", emptied, 4).await;
    joined(&mut member, emptied).await;
    until(&mut caller, "PeerReady").await;
    caller.close(None).await.unwrap();
    assert_eq!(until(&mut member, "PeerLeft").await["peer"], "alice");
    member.close(None).await.unwrap();
    // The room ends with its last seat; the late answer may race that removal, and either way it
    // finds no other seat.
    let mut late = join_mesh(&svc, "carol", emptied, 4).await;
    let frame = until(&mut late, "Joined").await;
    assert_eq!(frame["others"], 0, "{frame}");
}

/// A token whose seat count no mesh may have, or another count than the room was opened with, is
/// refused with its reason and seats nobody.
#[tokio::test]
async fn a_seat_count_out_of_range_or_disagreeing_is_refused() {
    let svc = start().await;
    let mut big = join_mesh(&svc, "alice", "room-seats", 5).await;
    assert_eq!(
        recv(&mut big).await,
        json!({ "type": "Refused", "reason": "seats-refused" })
    );
    let mut alice = join_mesh(&svc, "alice", "room-seats", 4).await;
    joined(&mut alice, "room-seats").await;
    let mut bob = join_mesh(&svc, "bob", "room-seats", 3).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "Refused", "reason": "seats-mismatch" })
    );
}

// ---- The SFU's seats, for a group call through the relay (WP-GC4, 2026-11-13) ----

/// A room token for an SFU room: `seats` as `max_seats`, and the `mode` claim when given.
fn sfu_room_token(user: &str, room: &str, seats: usize, mode: Option<&str>) -> String {
    let mut claims =
        json!({ "sub": user, "room_id": room, "group_id": "g", "exp": exp(), "max_seats": seats });
    if let Some(m) = mode {
        claims["mode"] = json!(m);
    }
    encode(
        &Header::default(),
        &claims,
        &EncodingKey::from_secret(ROOM_SECRET.as_bytes()).unwrap(),
    )
    .unwrap()
}

/// Opens a socket for `user` and sends an SFU `Join` of `room` with a token naming `seats`.
async fn join_sfu(svc: &Service, user: &str, room: &str, seats: usize) -> Ws {
    let mut ws = connect(svc, user).await;
    send(
        &mut ws,
        json!({ "type": "Join", "room_id": room, "room_token": sfu_room_token(user, room, seats, None), "mode": "sfu" }),
    )
    .await;
    ws
}

/// The SFU's `Joined`, which carries no resume token (the SFU has no seat to resume) and, like a p2p
/// one, how many seats OTHER users hold (`others`, WP-GC4 client).
async fn sfu_joined(ws: &mut Ws, room: &str, others: usize) {
    assert_eq!(
        recv(ws).await,
        json!({ "type": "Joined", "room_id": room, "others": others })
    );
}

/// The cap is the server's in the relay too: a room of 3 seats seats three users and refuses the
/// fourth `room-full`; a second device of a seated user still takes ITS seat.
#[tokio::test]
async fn an_sfu_room_seats_up_to_its_cap_and_refuses_the_next_user() {
    let svc = start().await;
    let room = "room-sfu-cap";
    let mut seated = Vec::new();
    for (others, user) in ["u0", "u1", "u2"].into_iter().enumerate() {
        let mut ws = join_sfu(&svc, user, room, 3).await;
        sfu_joined(&mut ws, room, others).await;
        seated.push(ws);
    }
    let mut late = join_sfu(&svc, "late", room, 3).await;
    assert_eq!(
        recv(&mut late).await,
        json!({ "type": "Refused", "reason": "room-full" })
    );
    svc.logged(&[
        "refused from SFU room",
        room,
        "all 3 seat(s) are held by other users",
    ])
    .await;
    // The sibling takes u1's seat: the two OTHER users are u0 and u2.
    let mut sibling = join_sfu(&svc, "u1", room, 3).await;
    sfu_joined(&mut sibling, room, 2).await;
    svc.logged(&["[multi-device] SFU room", room, "takes the seat of u1:"])
        .await;
}

/// The reservation is ATOMIC: eight users racing for three seats - every Join sent before any
/// answer is read - seat exactly three and refuse exactly five.
#[tokio::test]
async fn racing_joins_never_seat_more_than_the_cap() {
    let svc = start().await;
    let room = "room-sfu-race";
    let mut sockets = Vec::new();
    for i in 0..8 {
        sockets.push(connect(&svc, &format!("racer{i}")).await);
    }
    let sends = sockets.iter_mut().enumerate().map(|(i, ws)| {
        let user = format!("racer{i}");
        let frame = json!({ "type": "Join", "room_id": room, "room_token": sfu_room_token(&user, room, 3, None), "mode": "sfu" });
        async move { send(ws, frame).await }
    });
    futures_util::future::join_all(sends).await;
    let (mut seated, mut refused) = (0, 0);
    for ws in sockets.iter_mut() {
        let frame = recv(ws).await;
        match frame["type"].as_str() {
            Some("Joined") => seated += 1,
            Some("Refused") => {
                assert_eq!(frame["reason"], "room-full", "{frame}");
                refused += 1;
            }
            _ => panic!("unexpected answer {frame}"),
        }
    }
    assert_eq!((seated, refused), (3, 5));
}

/// A seat freed by a hangup seats the next user; the seat count must agree with the room's, and
/// stay within what the relay holds.
#[tokio::test]
async fn an_sfu_seat_is_freed_by_its_holder_and_counts_are_checked() {
    let svc = start().await;
    let room = "room-sfu-free";
    let mut a = join_sfu(&svc, "a", room, 2).await;
    sfu_joined(&mut a, room, 0).await;
    let mut b = join_sfu(&svc, "b", room, 2).await;
    sfu_joined(&mut b, room, 1).await;
    b.close(None).await.unwrap();
    svc.logged(&["seat freed", room, "held=1/2"]).await;
    // B's freed seat is not counted: the one other user is A.
    let mut c = join_sfu(&svc, "c", room, 2).await;
    sfu_joined(&mut c, room, 1).await;

    let mut other = join_sfu(&svc, "d", room, 3).await;
    assert_eq!(
        recv(&mut other).await,
        json!({ "type": "Refused", "reason": "seats-mismatch" })
    );
    for seats in [1usize, 9] {
        let mut out = join_sfu(&svc, "e", "room-sfu-range", seats).await;
        assert_eq!(
            recv(&mut out).await,
            json!({ "type": "Refused", "reason": "seats-refused" }),
            "{seats} seat(s)"
        );
    }
}

/// The mode chat-delivery-service signed is the mode the call goes in: a token signing `sfu` is
/// refused for a p2p Join, and one signing `p2p` for an SFU Join.
#[tokio::test]
async fn a_token_signing_a_mode_refuses_a_join_in_the_other() {
    let svc = start().await;
    for (signed, asked) in [("sfu", "p2p"), ("p2p", "sfu")] {
        let room = format!("room-signed-{signed}");
        let mut ws = connect(&svc, "alice").await;
        send(
            &mut ws,
            json!({ "type": "Join", "room_id": room, "room_token": sfu_room_token("alice", &room, 3, Some(signed)), "mode": asked }),
        )
        .await;
        assert_eq!(
            recv(&mut ws).await,
            json!({ "type": "Refused", "reason": "mode-mismatch" }),
            "token {signed}, join {asked}"
        );
    }
}

/// Sends SIGTERM to the service, as the deploy does to the replica it retires.
#[cfg(unix)]
fn sigterm(svc: &Service) {
    let status = Command::new("kill")
        .args(["-TERM", &svc.child.id().to_string()])
        .status()
        .expect("send SIGTERM");
    assert!(status.success());
}

/// Waits for the service's process to exit by itself and asserts it exited cleanly.
#[cfg(unix)]
async fn exits_cleanly(svc: &mut Service) {
    let mut child = std::mem::replace(
        &mut svc.child,
        Command::new("true").spawn().expect("a placeholder child"),
    );
    let exit = tokio::task::spawn_blocking(move || child.wait())
        .await
        .unwrap()
        .expect("wait for the drained replica");
    assert!(exit.success(), "a drained replica exits cleanly: {exit:?}");
}

/// A replica told to stop by the deploy (SIGTERM) refuses what is new, keeps the call it carries, and
/// exits once that call is over - `src/drain.rs`. The call is PAIRED: a room that never paired is
/// handed off instead (below). UNIX ONLY: the signal does not exist elsewhere, and CI is Linux.
#[cfg(unix)]
#[tokio::test]
async fn a_sigterm_closes_the_listener_and_the_process_leaves_with_its_last_room() {
    let mut svc = start().await;
    let (alice, _, bob, _) = paired(&svc, "drain-room").await;

    sigterm(&svc);
    svc.logged(&["stop requested", "0 p2p room(s)", "1 room(s) stay"])
        .await;
    svc.logged(&["Draining", "1 room(s) still open"]).await;

    // Nothing new reaches it: the listener is closed.
    assert!(
        connect_async(request_for(svc.port, "carol")).await.is_err(),
        "a new socket opened on a draining replica"
    );
    // The call it carries is still there, and so is the process.
    assert!(
        svc.child.try_wait().expect("poll").is_none(),
        "the process left with a room still open"
    );

    // The last room ends with its last socket: the process exits.
    let (mut alice, mut bob) = (alice, bob);
    alice.close(None).await.expect("close alice's socket");
    bob.close(None).await.expect("close bob's socket");
    svc.logged(&["Drained"]).await;
    exits_cleanly(&mut svc).await;
}

/// Reads a socket the server is closing: every text frame until the Close, which must come.
#[cfg(unix)]
async fn frames_until_closed(ws: &mut Ws) -> Vec<Value> {
    timeout(LIVENESS, async {
        let mut frames = Vec::new();
        loop {
            match ws.next().await {
                Some(Ok(Message::Text(t))) => {
                    frames.push(serde_json::from_str::<Value>(&t).unwrap())
                }
                Some(Ok(Message::Close(_))) | None | Some(Err(_)) => return frames,
                Some(Ok(_)) => continue,
            }
        }
    })
    .await
    .expect("the server never closed the socket")
}

/// The caller rings on the replica a release retires: SIGTERM hands its room over. Its socket gets a
/// `Joined` whose resume token is a hand-off token (and no `others`: that replica no longer states
/// the room), then is closed; the retiring replica exits at once, since nothing is left open.
/// Returns the caller's hand-off token.
#[cfg(unix)]
async fn ringing_caller_handed_off(room: &str) -> String {
    let mut old = start().await;
    let mut alice = join(&old, "alice", room).await;
    joined(&mut alice, room).await;

    sigterm(&old);
    let frames = frames_until_closed(&mut alice).await;
    let [handed] = frames.as_slice() else {
        panic!("one frame before the Close, the hand-off: {frames:?}")
    };
    assert_eq!(handed["type"], "Joined", "{handed}");
    assert_eq!(handed["room_id"], room, "{handed}");
    assert!(handed.get("others").is_none(), "{handed}");
    assert_eq!(
        handed["handoff"], true,
        "the hand-off says it is one, so the client re-joins at once: {handed}"
    );
    old.logged(&["stop requested", "1 p2p room(s) that never paired"])
        .await;
    old.logged(&["Drained"]).await;
    assert_eq!(
        old.count_before(&["session end", "disposition=handed-off"], "Drained")
            .0,
        1,
        "the handed-off socket ends before the process does"
    );
    exits_cleanly(&mut old).await;
    handed["resume_token"]
        .as_str()
        .expect("the hand-off carries a token")
        .to_string()
}

/// THE STRADDLE (backlog p2-a-ringing-call-straddling-a-release-fails): the caller joined the
/// replica a release retires, the callee answers on the one that replaced it. The caller re-joins
/// the new replica with its hand-off token - as `CallService.ts` re-joins with the last token a
/// `Joined` gave it when its socket drops - and the callee's `Join` pairs with it there, the caller
/// still the initiator. The token is the caller's alone.
#[cfg(unix)]
#[tokio::test]
async fn a_caller_ringing_across_a_release_is_paired_on_the_next_replica() {
    let room = "straddle-room";
    let token = ringing_caller_handed_off(room).await;
    let new = start().await;

    let mut mallory = join_with(&new, "bob", room, &token).await;
    assert_eq!(
        recv(&mut mallory).await,
        json!({ "type": "Refused", "reason": "token-refused" }),
        "a hand-off token seats its holder only"
    );

    let mut alice = join_with(&new, "alice", room, &token).await;
    joined(&mut alice, room).await;
    new.logged(&["carried over from a replica that left before the room paired"])
        .await;
    let mut bob = join(&new, "bob", room).await;
    joined(&mut bob, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": true })
    );
    let offer = json!({ "type": "Offer", "sdp": "{\"type\":\"offer\",\"sdp\":\"v=0 straddle\"}" });
    send(&mut alice, offer.clone()).await;
    assert_eq!(recv(&mut bob).await, offer);
}

/// The callee's `Join` may reach the new replica BEFORE the caller's re-join: the two still pair in
/// one room, the first one in initiating, as on any replica.
#[cfg(unix)]
#[tokio::test]
async fn a_callee_answering_before_the_handed_off_caller_returns_is_paired_with_it() {
    let room = "straddle-room-callee-first";
    let token = ringing_caller_handed_off(room).await;
    let new = start().await;

    let mut bob = join(&new, "bob", room).await;
    joined(&mut bob, room).await;
    let mut alice = join_with(&new, "alice", room, &token).await;
    joined(&mut alice, room).await;
    assert_eq!(
        recv(&mut bob).await,
        json!({ "type": "PeerReady", "initiator": true })
    );
    assert_eq!(
        recv(&mut alice).await,
        json!({ "type": "PeerReady", "initiator": false })
    );
}

/// A mesh room that never paired carries its cap to the next replica: the hand-off token signs it,
/// so the callees' group-call tokens agree with the room it opens there.
#[cfg(unix)]
#[tokio::test]
async fn a_handed_off_mesh_room_keeps_its_cap() {
    let room = "straddle-mesh";
    let mut old = start().await;
    let mut alice = join_mesh(&old, "alice", room, 3).await;
    joined(&mut alice, room).await;
    sigterm(&old);
    let frames = frames_until_closed(&mut alice).await;
    let token = frames[0]["resume_token"]
        .as_str()
        .expect("the hand-off carries a token")
        .to_string();
    old.logged(&["Drained"]).await;
    exits_cleanly(&mut old).await;

    let new = start().await;
    let mut alice = join_with(&new, "alice", room, &token).await;
    joined(&mut alice, room).await;
    let mut bob = join_mesh(&new, "bob", room, 3).await;
    joined(&mut bob, room).await;
    assert_eq!(until(&mut alice, "PeerReady").await["initiator"], true);
    assert_eq!(until(&mut bob, "PeerReady").await["initiator"], false);
}

/// THE DRAIN WAITS FOR THE TELLING (review M1 of #4487): a seat out of the room table is not a
/// socket that has been told. Many ringing callers are handed off at once; EVERY one receives its
/// hand-off `Joined` before its Close, and the process logs `Drained` only after every handed-off
/// socket wrote its record. Counting only the room table, the process left as soon as the tables
/// were empty and dropped sockets whose `Joined` was still queued - a bare close, a resume with the
/// old seat token, `call-over`.
#[cfg(unix)]
#[tokio::test]
async fn every_handed_off_socket_is_told_before_the_process_leaves() {
    const CALLERS: usize = 20;
    let mut old = start().await;
    let mut sockets = Vec::new();
    for i in 0..CALLERS {
        let room = format!("told-{i}");
        let user = format!("caller{i}");
        let mut ws = join(&old, &user, &room).await;
        joined(&mut ws, &room).await;
        sockets.push(ws);
    }

    sigterm(&old);
    for (i, ws) in sockets.iter_mut().enumerate() {
        let frames = frames_until_closed(ws).await;
        assert!(
            matches!(frames.as_slice(), [f] if f["type"] == "Joined" && f["resume_token"].is_string()),
            "caller {i} was closed without its hand-off: {frames:?}"
        );
    }
    old.logged(&["Drained"]).await;
    let (records, _) = old.count_before(&["session end", "disposition=handed-off"], "Drained");
    assert_eq!(
        records, CALLERS,
        "every handed-off socket ends before the process does"
    );
    exits_cleanly(&mut old).await;
}

/// A socket opened BEFORE the listener closed may still `Join` after the sweep: the `draining`
/// lock makes that room hand itself off at once - its ordinary `Joined`, then the hand-off
/// `Joined`, then the Close. A paired call keeps the replica up meanwhile, as it would on a release.
#[cfg(unix)]
#[tokio::test]
async fn a_join_after_the_sweep_hands_its_room_off_at_once() {
    let mut svc = start().await;
    let (mut alice, _, mut bob, _) = paired(&svc, "kept-room").await;
    let mut carol = connect(&svc, "carol").await;

    sigterm(&svc);
    svc.logged(&["stop requested"]).await;
    send(
        &mut carol,
        json!({ "type": "Join", "room_id": "late-room", "room_token": room_token("carol", "late-room"), "mode": "p2p" }),
    )
    .await;
    let frames = frames_until_closed(&mut carol).await;
    let [first, handed] = frames.as_slice() else {
        panic!("the Joined, then the hand-off, then the Close: {frames:?}")
    };
    assert_eq!(first["type"], "Joined", "{first}");
    assert_eq!(first["others"], 0, "{first}");
    assert_eq!(handed["type"], "Joined", "{handed}");
    assert!(handed.get("others").is_none(), "{handed}");
    assert!(handed["resume_token"].is_string(), "{handed}");

    alice.close(None).await.expect("close alice's socket");
    bob.close(None).await.expect("close bob's socket");
    svc.logged(&["Drained"]).await;
    exits_cleanly(&mut svc).await;
}

// ---- The relay states an emptied group room (2026-12-17) ----

/// A one-shot HTTP receiver: every request it gets is parsed as (request line, authorization
/// header) and sent down the channel, and answered `200`. Stands for chat-delivery-service.
async fn delivery_stub() -> (
    String,
    tokio::sync::mpsc::UnboundedReceiver<(String, String)>,
) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let url = format!("http://{}", listener.local_addr().unwrap());
    let (tx, rx) = tokio::sync::mpsc::unbounded_channel();
    tokio::spawn(async move {
        loop {
            let Ok((mut sock, _)) = listener.accept().await else {
                return;
            };
            let tx = tx.clone();
            tokio::spawn(async move {
                let mut buf = vec![0u8; 8192];
                let n = sock.read(&mut buf).await.unwrap_or(0);
                let text = String::from_utf8_lossy(&buf[..n]).to_string();
                let line = text.lines().next().unwrap_or("").to_string();
                let auth = text
                    .lines()
                    .find_map(|l| {
                        l.to_ascii_lowercase()
                            .starts_with("authorization:")
                            .then(|| l.split_once(':').unwrap().1.trim().to_string())
                    })
                    .unwrap_or_default();
                let _ = tx.send((line, auth));
                let _ = sock
                    .write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 0\r\nconnection: close\r\n\r\n")
                    .await;
            });
        }
    });
    (url, rx)
}

/// THE TWO LAST PARTICIPANTS HANG UP AT THE SAME INSTANT: neither client could say the room was
/// empty (each read the other as seated), so the relay says it - once, at the last `Leave`, signed
/// with the room secret for that room. While a participant still holds a seat it says nothing.
#[tokio::test]
async fn the_last_leave_of_a_group_room_is_stated_and_an_occupied_room_states_nothing() {
    let (url, mut stated) = delivery_stub().await;
    let svc = start_full(None, None, None, Some(&url)).await;
    let room = "room-stated";
    let (mut alice, mut bob, mut carol) = mesh_of_three(&svc, room).await;

    // Carol leaves, then bob: two seats remain after the first, one after the second - the room is
    // occupied each time, so nothing is stated.
    carol.close(None).await.unwrap();
    assert_eq!(recv_raw(&mut alice).await["type"], "PeerLeft");
    bob.close(None).await.unwrap();
    assert_eq!(recv_raw(&mut alice).await["type"], "PeerLeft");
    assert!(
        timeout(Duration::from_millis(300), stated.recv())
            .await
            .is_err(),
        "an occupied room must state nothing"
    );

    // The last seat leaves: the room is empty, the relay states it.
    alice.close(None).await.unwrap();
    let (line, auth) = timeout(LIVENESS, stated.recv())
        .await
        .expect("the emptied room was never stated")
        .unwrap();
    assert_eq!(
        line,
        format!("POST /api/internal/calls/{room}/room-empty HTTP/1.1")
    );
    let token = auth.strip_prefix("Bearer ").expect("a bearer token");
    let mut v = jsonwebtoken::Validation::new(jsonwebtoken::Algorithm::HS256);
    v.set_required_spec_claims(&["exp"]);
    let claims = jsonwebtoken::decode::<Value>(
        token,
        &jsonwebtoken::DecodingKey::from_secret(ROOM_SECRET.as_bytes()).unwrap(),
        &v,
    )
    .expect("signed with the room secret")
    .claims;
    assert_eq!(claims["room_id"], room);
    assert_eq!(claims["purpose"], "room-empty");
    svc.logged(&["room-empty stated", room]).await;
}

/// A 1:1 room, and a group room whose last seat expired from away, are told apart: the 1:1 states
/// nothing (its ring-end is the caller's own), the expiry of the last away seat states the room.
#[tokio::test]
async fn a_one_to_one_room_states_nothing_and_an_expired_last_seat_states_its_group_room() {
    let (url, mut stated) = delivery_stub().await;
    let svc = start_full(Some(0), None, None, Some(&url)).await;

    // 1:1: two users, both hang up.
    let mut a = connect(&svc, "alice").await;
    send(&mut a, json!({ "type": "Join", "room_id": "room-11", "room_token": room_token("alice", "room-11"), "mode": "p2p" })).await;
    joined(&mut a, "room-11").await;
    let mut b = connect(&svc, "bob").await;
    send(&mut b, json!({ "type": "Join", "room_id": "room-11", "room_token": room_token("bob", "room-11"), "mode": "p2p" })).await;
    joined(&mut b, "room-11").await;
    a.close(None).await.unwrap();
    b.close(None).await.unwrap();
    svc.logged(&["room-11", "no peers remaining"]).await;
    assert!(
        timeout(Duration::from_millis(300), stated.recv())
            .await
            .is_err(),
        "a 1:1 room states nothing"
    );

    // Group, alone in it: the socket dies with no Close (an away seat, grace 0): the expiry
    // empties the room, which is stated.
    let room = "room-group-expiry";
    let mut g = join_mesh(&svc, "alice", room, 3).await;
    joined(&mut g, room).await;
    drop(g);
    let (line, _) = timeout(LIVENESS, stated.recv())
        .await
        .expect("the expired last seat was never stated")
        .unwrap();
    assert!(line.contains(room), "{line}");
}

#[tokio::test]
async fn a_query_token_alone_opens_nothing() {
    let svc = start().await;
    let url = format!(
        "ws://127.0.0.1:{}/ws?token={}",
        svc.port,
        session_token("query-user")
    );
    match connect_async(url).await {
        Err(tokio_tungstenite::tungstenite::Error::Http(answer)) => {
            assert_eq!(answer.status().as_u16(), 401)
        }
        other => panic!(
            "a ?token= must be refused with a 401, got {:?}",
            other.map(|_| ())
        ),
    }
}
