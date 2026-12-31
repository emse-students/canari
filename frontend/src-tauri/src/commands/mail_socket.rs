//! The mail client's native socket (docs/wiki/mail-client.md D4, docs/wiki/mail-client-transport.md).
//!
//! In the apps the page reaches the school mailbox over a TCP socket opened here, instead of the
//! web's relay: no load on our server, and the SAME bytes, because the TLS stays in the page (the
//! `mail-tls` WASM) on every platform. This module is a pipe and nothing more:
//!
//! - ONE destination, a compile-time constant ([`MAIL_HOST`]:[`MAIL_PORT`]). No command takes a host
//!   or a port, so nothing the page sends can point the socket anywhere else;
//! - the connect races IPv6 and IPv4 ([`crate::happy_eyeballs::connect`], the chat socket's rule);
//! - received bytes go to the page as RAW channel messages, never as a JSON array of numbers
//!   (an IPC bridge serialises: durable-rules, "Mobile and native"), and the end as one typed event
//!   on THE SAME channel: Tauri orders the messages of ONE channel by index, but a raw payload over
//!   1 KiB reaches the page through an asynchronous fetch while a small JSON is evaluated at once, so
//!   an end on a channel of its own could overtake the last bytes (a wrong password's answer, sent
//!   right before the server closes) and cut the response ([`end_message`]);
//! - bytes sent come as ONE JSON argument, base64, on every platform ([`mail_socket_write`]): Android's
//!   IPC never delivers a raw invoke body, and a JSON array of numbers is 3-4 characters a byte.
//!
//! Nothing of what crosses is logged: ids, counts and reasons only.

use std::collections::HashMap;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Duration;

use serde::Serialize;
use tauri::ipc::{Channel, InvokeResponseBody};

use crate::ipc_base64::{decode_bounded, Base64Refusal};
use tauri::State;
use tokio::io::{AsyncRead, AsyncReadExt, AsyncWrite, AsyncWriteExt};
use tokio::sync::mpsc;

/// The one host the socket may reach: the school mailbox (RENATER Partage).
pub(crate) const MAIL_HOST: &str = "partage.emse.fr";
/// HTTPS: the only port the design uses (D2), the one Partage's SOAP endpoint answers on.
pub(crate) const MAIL_PORT: u16 = 443;
/// How long the connect may take before the open is refused.
const CONNECT_DEADLINE: Duration = Duration::from_secs(15);
/// TCP keepalive: after [`KEEPALIVE_IDLE`] with nothing crossing, the kernel probes the path every
/// [`KEEPALIVE_INTERVAL`], and [`KEEPALIVE_PROBES`] unanswered probes end the socket (`ReadFailed`,
/// "Connection timed out").
///
/// WHY. Partage keeps an idle keep-alive connection open for more than 400 s (measured 2026-11-30),
/// so nothing from the server ever says an idle connection died; a NAT or a Wi-Fi firewall that
/// dropped its state answers nothing either. Without a probe the socket stays "open" over a dead
/// path, and the NEXT request written on it waits for the kernel's retransmission timeout (~115 s on
/// the bench Mi 9T, `tcp_retries2` = 8) before failing - which the page showed as "the mail server
/// does not answer" (1.8.4-alpha.7). The probe makes an IDLE path's death a FACT, an end the page
/// reads (the connection is then spent and the next call opens a new one), and its traffic keeps the
/// path's NAT state alive meanwhile. A page watcher's wait - a request already written AND
/// acknowledged, so the connection is idle while the server holds it - is covered the same way.
///
/// The probe does not run while sent bytes wait for their acknowledgement: a request written onto a
/// dead path is ended by [`USER_TIMEOUT`] instead, where the platform has it.
///
/// The numbers decide no outcome: shorter costs a few more 0-byte packets on an idle connection,
/// longer learns a death later. Neither delivers a request twice or loses one.
const KEEPALIVE_IDLE: Duration = Duration::from_secs(45);
/// See [`KEEPALIVE_IDLE`].
const KEEPALIVE_INTERVAL: Duration = Duration::from_secs(15);
/// See [`KEEPALIVE_IDLE`].
const KEEPALIVE_PROBES: u32 = 4;
/// `TCP_USER_TIMEOUT` (Linux, so Android): how long sent bytes may stay unacknowledged before the
/// kernel ends the connection - the case keepalive does not probe (a request written onto a path
/// that died). The same bound as the keepalive's, 45 + 15 x 4 = 105 s, so a dead path is learnt as
/// fast whether the connection was idle or carrying a request; below the phone's own retransmission
/// give-up (~115 s on the Mi 9T), well above any answer Partage takes (its longest, a held wait, is
/// ~63 s and is acknowledged on arrival). It decides no outcome: a request it ends failed `ended`
/// anyway, later.
#[cfg(any(target_os = "android", target_os = "linux"))]
const USER_TIMEOUT: Duration = Duration::from_secs(105);
/// Bytes read at a time, and so the largest message the page receives.
const READ_CHUNK: usize = 64 * 1024;
/// The most bytes one write may carry, DECODED. The page slices a larger send into writes of this
/// size (`MAX_NATIVE_WRITE_BYTES` in `tauriSocketTransport.ts`, held equal by a test): a TLS record is
/// 16 KiB, so this is never reached by the handshake, only by an attachment's upload.
pub(crate) const MAX_WRITE_BYTES: usize = 1024 * 1024;
/// The most sockets open (or opening) at once. The client keeps ONE persistent connection, and a
/// few more only while one is being replaced: anything above this is a page opening in a loop.
/// The relay's per-account cap is the same number (apps/chat-gateway/src/mail_relay.rs).
pub(crate) const MAX_OPEN_SOCKETS: usize = 4;

/// Why a command was refused - a TYPE, which the page reads as `error.kind`.
#[derive(Debug, Serialize, PartialEq, Eq)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub(crate) enum MailSocketError {
    /// The connect failed or took longer than its deadline.
    ConnectFailed { detail: String },
    /// No open socket has this id (closed, or never opened).
    UnknownSocket,
    /// [`MAX_OPEN_SOCKETS`] are already open or opening.
    TooManySockets,
    /// The page that asked was replaced while the connect ran; the socket was closed at once.
    Superseded,
    /// A write whose `data` is not one: what was wrong (`not_base64`, or `oversize` past
    /// [`MAX_WRITE_BYTES`]), and its length in base64 characters.
    MalformedWrite {
        problem: Base64Refusal,
        length: usize,
    },
}

/// How a socket ended - the one event the page receives about it, once.
#[derive(Debug, Clone, Serialize, PartialEq, Eq)]
#[serde(tag = "reason", rename_all = "snake_case")]
pub(crate) enum MailSocketEnd {
    /// The server closed its side (end of stream).
    PeerClosed,
    /// The page asked for the close.
    ClosedByPage,
    /// Reading failed. `kind` is the OS error's class (`io::ErrorKind`, e.g. `ConnectionReset`,
    /// `TimedOut`): a closed vocabulary the page logs in clear, where `detail` is prose its log redacts.
    ReadFailed { detail: String, kind: String },
    /// Writing failed (`kind` as above).
    WriteFailed { detail: String, kind: String },
}

/// What the page asks of an open socket.
enum Order {
    Write(Vec<u8>),
    Close,
}

/// The open sockets, by id, and the opens in flight. Managed by the app (`lib.rs`).
#[derive(Default)]
pub(crate) struct MailSockets {
    next_id: AtomicU64,
    slots: Mutex<Slots>,
}

#[derive(Default)]
struct Slots {
    open: HashMap<u64, mpsc::UnboundedSender<Order>>,
    /// Opens whose connect is running: they hold a place, so the cap cannot be raced.
    connecting: usize,
    /// Moved on by [`MailSockets::close_all`]: an open that began under an older generation
    /// belongs to a page that is gone, and its socket is closed the moment it exists.
    generation: u64,
}

impl MailSockets {
    fn slots(&self) -> std::sync::MutexGuard<'_, Slots> {
        self.slots.lock().unwrap_or_else(|p| p.into_inner())
    }

    fn sender(&self, id: u64) -> Option<mpsc::UnboundedSender<Order>> {
        self.slots().open.get(&id).cloned()
    }

    fn forget(&self, id: u64) {
        self.slots().open.remove(&id);
    }

    /// Takes a place for an open, or refuses past [`MAX_OPEN_SOCKETS`]. Answers the generation the
    /// open began under.
    fn reserve(&self) -> Result<u64, MailSocketError> {
        let mut slots = self.slots();
        if slots.open.len() + slots.connecting >= MAX_OPEN_SOCKETS {
            return Err(MailSocketError::TooManySockets);
        }
        slots.connecting += 1;
        Ok(slots.generation)
    }

    /// Gives back the place of an open that did not produce a socket.
    fn release(&self) {
        let mut slots = self.slots();
        slots.connecting = slots.connecting.saturating_sub(1);
    }

    /// Turns a reserved place into socket `id`, unless the page that asked is gone (a
    /// [`MailSockets::close_all`] ran since `generation`): then nothing is registered.
    fn register(
        &self,
        id: u64,
        generation: u64,
        orders: mpsc::UnboundedSender<Order>,
    ) -> Result<(), MailSocketError> {
        let mut slots = self.slots();
        slots.connecting = slots.connecting.saturating_sub(1);
        if slots.generation != generation {
            return Err(MailSocketError::Superseded);
        }
        slots.open.insert(id, orders);
        Ok(())
    }

    /// Closes every socket and disowns every open in flight; answers how many sockets it closed.
    /// Dropping a socket's sender ends its task as a close (`closed_by_page`).
    fn close_all(&self) -> usize {
        let mut slots = self.slots();
        slots.generation += 1;
        let closed = slots.open.len();
        slots.open.clear();
        closed
    }
}

/// The end of a socket as the channel's last message: JSON, among the raw bytes, so that the
/// channel's own ordering puts it after every byte read before it.
fn end_message(end: &MailSocketEnd) -> InvokeResponseBody {
    InvokeResponseBody::Json(
        serde_json::to_string(end).expect("a MailSocketEnd always serialises to JSON"),
    )
}

/// Opens the socket to [`MAIL_HOST`]:[`MAIL_PORT`]. Received bytes arrive on `on_event` as raw
/// messages; the end arrives once, as the last message, a JSON object ([`end_message`]). Answers
/// the socket's id.
#[tauri::command]
pub(crate) async fn mail_socket_open(
    sockets: State<'_, std::sync::Arc<MailSockets>>,
    on_event: Channel<InvokeResponseBody>,
) -> Result<u64, MailSocketError> {
    log::debug!("[MAIL-SOCKET] open {MAIL_HOST}:{MAIL_PORT}");
    let generation = sockets.reserve().inspect_err(|_| {
        log::warn!(
            "[MAIL-SOCKET] open refused: {MAX_OPEN_SOCKETS} sockets already open or opening"
        );
    })?;
    let stream = match tokio::time::timeout(
        CONNECT_DEADLINE,
        crate::happy_eyeballs::connect(MAIL_HOST.to_string(), MAIL_PORT, false),
    )
    .await
    {
        Ok(Ok(stream)) => stream,
        Ok(Err(e)) => {
            sockets.release();
            log::warn!("[MAIL-SOCKET] connect failed: {e}");
            return Err(MailSocketError::ConnectFailed {
                detail: e.to_string(),
            });
        }
        Err(_) => {
            sockets.release();
            log::warn!(
                "[MAIL-SOCKET] connect took over {} s",
                CONNECT_DEADLINE.as_secs()
            );
            return Err(MailSocketError::ConnectFailed {
                detail: format!("no connection within {} s", CONNECT_DEADLINE.as_secs()),
            });
        }
    };
    let _ = stream.set_nodelay(true);
    arm_keepalive(&stream);
    let id = sockets.next_id.fetch_add(1, Ordering::Relaxed);
    let (orders, rx) = mpsc::unbounded_channel();
    if let Err(refusal) = sockets.register(id, generation, orders) {
        // The stream is dropped here: the connection is closed without a byte sent.
        log::debug!("[MAIL-SOCKET] {id}: the page that asked was replaced - closed at once");
        return Err(refusal);
    }
    let registry = sockets.inner().clone();
    tauri::async_runtime::spawn(async move {
        let outcome = run(stream, rx, |bytes| {
            // A page that is gone takes no more bytes: the socket ends as if it had closed it.
            on_event.send(InvokeResponseBody::Raw(bytes)).is_ok()
        })
        .await;
        registry.forget(id);
        log::debug!("[MAIL-SOCKET] {id} ended: {outcome:?}");
        if let Err(e) = on_event.send(end_message(&outcome)) {
            log::debug!("[MAIL-SOCKET] {id}: the page took no end event: {e}");
        }
    });
    log::debug!("[MAIL-SOCKET] {id} open");
    Ok(id)
}

/// The keepalive every mail socket carries ([`KEEPALIVE_IDLE`]).
fn keepalive() -> socket2::TcpKeepalive {
    let keepalive = socket2::TcpKeepalive::new()
        .with_time(KEEPALIVE_IDLE)
        .with_interval(KEEPALIVE_INTERVAL);
    keepalive.with_retries(KEEPALIVE_PROBES)
}

/// Arms [`keepalive`] on `stream`, and [`USER_TIMEOUT`] where the platform has it - each on its
/// own, so one refused never leaves the other unset. A socket missing either still works; only its
/// death over a dead path is learnt late, so each refusal is logged, never swallowed.
fn arm_keepalive(stream: &tokio::net::TcpStream) {
    let sock = socket2::SockRef::from(stream);
    if let Err(e) = sock.set_tcp_keepalive(&keepalive()) {
        log::warn!("[MAIL-SOCKET] TCP keepalive not armed: {e}");
    }
    #[cfg(any(target_os = "android", target_os = "linux"))]
    if let Err(e) = sock.set_tcp_user_timeout(Some(USER_TIMEOUT)) {
        log::warn!("[MAIL-SOCKET] TCP user timeout not armed: {e}");
    }
}

/// Writes `data`, base64, to socket `id`. ONE wire format on every platform: Android's IPC carries
/// an invoke's body as JSON, always (Tauri's `ipc-protocol.js` never uses the custom protocol
/// there), so a raw body never arrives and the bytes travel as one string argument.
#[tauri::command]
pub(crate) fn mail_socket_write(
    sockets: State<'_, std::sync::Arc<MailSockets>>,
    id: u64,
    data: String,
) -> Result<(), MailSocketError> {
    let bytes = decode_bounded(&data, MAX_WRITE_BYTES).map_err(|problem| {
        log::warn!(
            // log-safe: `problem` is a unit enum (NotBase64, Oversize), never the data.
            "[MAIL-SOCKET] {id}: a write refused - {problem:?} ({} base64 characters)",
            data.len()
        );
        MailSocketError::MalformedWrite {
            problem,
            length: data.len(),
        }
    })?;
    let sender = sockets.sender(id).ok_or(MailSocketError::UnknownSocket)?;
    sender
        .send(Order::Write(bytes))
        .map_err(|_| MailSocketError::UnknownSocket)
}

/// Closes socket `id`. Its end event (`closed_by_page`) follows on its channel.
#[tauri::command]
pub(crate) fn mail_socket_close(
    sockets: State<'_, std::sync::Arc<MailSockets>>,
    id: u64,
) -> Result<(), MailSocketError> {
    log::debug!("[MAIL-SOCKET] {id}: close asked");
    let sender = sockets.sender(id).ok_or(MailSocketError::UnknownSocket)?;
    sender
        .send(Order::Close)
        .map_err(|_| MailSocketError::UnknownSocket)
}

/// Closes every socket, and disowns every open in flight. The mail client calls it once per
/// document, before its first open (`tauriSocketTransport.ts`): a reload or a navigation leaves
/// the previous document's sockets with nobody to read them, and the page-load event is not the
/// place for it (it can run after the new document's first native call - `page_ring`).
#[tauri::command]
pub(crate) fn mail_socket_close_all(sockets: State<'_, std::sync::Arc<MailSockets>>) -> usize {
    let count = sockets.close_all();
    log::debug!("[MAIL-SOCKET] a new document: {count} socket(s) of the previous one closed");
    count
}

/// Pipes one socket until it ends: bytes read go to `deliver` (which answers whether the page took
/// them), orders from the page are carried out. Returns how it ended.
async fn run<S, F>(
    stream: S,
    mut orders: mpsc::UnboundedReceiver<Order>,
    deliver: F,
) -> MailSocketEnd
where
    S: AsyncRead + AsyncWrite + Unpin,
    F: Fn(Vec<u8>) -> bool,
{
    let (mut rx, mut tx) = tokio::io::split(stream);
    let mut buf = vec![0u8; READ_CHUNK];
    let end = loop {
        tokio::select! {
            read = rx.read(&mut buf) => match read {
                Ok(0) => break MailSocketEnd::PeerClosed,
                Ok(n) => {
                    if !deliver(buf[..n].to_vec()) {
                        break MailSocketEnd::ClosedByPage;
                    }
                }
                Err(e) => {
                    log::debug!("[MAIL-SOCKET] read failed: {:?}", e.kind());
                    break MailSocketEnd::ReadFailed {
                        detail: e.to_string(),
                        kind: format!("{:?}", e.kind()),
                    };
                }
            },
            order = orders.recv() => match order {
                Some(Order::Write(bytes)) => {
                    if let Err(e) = tx.write_all(&bytes).await {
                        log::debug!("[MAIL-SOCKET] write failed: {:?}", e.kind());
                        break MailSocketEnd::WriteFailed {
                            detail: e.to_string(),
                            kind: format!("{:?}", e.kind()),
                        };
                    }
                }
                // Every sender gone is the registry forgetting the socket: a close.
                Some(Order::Close) | None => break MailSocketEnd::ClosedByPage,
            },
        }
    };
    let _ = tx.shutdown().await;
    end
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Arc;
    use tokio::io::duplex;

    /// What [`start`] hands a test: the far end, the order sender, what was delivered, the task's end.
    type Rig = (
        tokio::io::DuplexStream,
        mpsc::UnboundedSender<Order>,
        Arc<Mutex<Vec<u8>>>,
        tokio::task::JoinHandle<MailSocketEnd>,
    );

    /// Runs a socket over an in-memory pipe.
    fn start(page_takes: bool) -> Rig {
        let (near, far) = duplex(1024);
        let (orders, rx) = mpsc::unbounded_channel();
        let delivered = Arc::new(Mutex::new(Vec::new()));
        let sink = delivered.clone();
        let task = tokio::spawn(async move {
            run(near, rx, move |bytes| {
                sink.lock().unwrap().extend(bytes);
                page_takes
            })
            .await
        });
        (far, orders, delivered, task)
    }

    #[tokio::test]
    async fn bytes_cross_both_ways_and_the_peer_closing_ends_it() {
        let (mut far, orders, delivered, task) = start(true);
        orders.send(Order::Write(b"ClientHello".to_vec())).unwrap();
        let mut got = [0u8; 11];
        far.read_exact(&mut got).await.unwrap();
        assert_eq!(&got, b"ClientHello");
        far.write_all(b"ServerHello").await.unwrap();
        drop(far);
        assert_eq!(task.await.unwrap(), MailSocketEnd::PeerClosed);
        assert_eq!(delivered.lock().unwrap().as_slice(), b"ServerHello");
    }

    #[tokio::test]
    async fn a_close_from_the_page_ends_it_and_shuts_the_write_side() {
        let (mut far, orders, _delivered, task) = start(true);
        orders.send(Order::Close).unwrap();
        assert_eq!(task.await.unwrap(), MailSocketEnd::ClosedByPage);
        let mut rest = Vec::new();
        far.read_to_end(&mut rest).await.unwrap();
        assert!(rest.is_empty(), "the far end sees an end of stream");
    }

    #[tokio::test]
    async fn a_page_that_takes_nothing_more_ends_it() {
        let (mut far, _orders, _delivered, task) = start(false);
        far.write_all(b"late").await.unwrap();
        assert_eq!(task.await.unwrap(), MailSocketEnd::ClosedByPage);
    }

    #[tokio::test]
    async fn the_registry_forgetting_the_socket_is_a_close() {
        let (_far, orders, _delivered, task) = start(true);
        drop(orders);
        assert_eq!(task.await.unwrap(), MailSocketEnd::ClosedByPage);
    }

    #[test]
    fn opens_past_the_cap_are_refused_and_a_failed_connect_gives_its_place_back() {
        let sockets = MailSockets::default();
        for _ in 0..MAX_OPEN_SOCKETS {
            sockets.reserve().unwrap();
        }
        assert_eq!(sockets.reserve(), Err(MailSocketError::TooManySockets));
        sockets.release();
        let generation = sockets.reserve().unwrap();
        // Registered sockets hold their place as well as opening ones.
        let (tx, _rx) = mpsc::unbounded_channel();
        sockets.register(9, generation, tx).unwrap();
        assert_eq!(sockets.reserve(), Err(MailSocketError::TooManySockets));
        sockets.forget(9);
        assert!(sockets.reserve().is_ok());
    }

    #[tokio::test]
    async fn close_all_ends_every_socket_and_disowns_the_opens_in_flight() {
        let sockets = MailSockets::default();
        let (_far, orders, _delivered, task) = start(true);
        let generation = sockets.reserve().unwrap();
        sockets.register(1, generation, orders).unwrap();
        let in_flight = sockets.reserve().unwrap();

        assert_eq!(sockets.close_all(), 1);
        assert_eq!(task.await.unwrap(), MailSocketEnd::ClosedByPage);
        // The open that was connecting belongs to the gone page: refused, and its place freed.
        let (tx, _rx) = mpsc::unbounded_channel();
        assert_eq!(
            sockets.register(2, in_flight, tx),
            Err(MailSocketError::Superseded)
        );
        for _ in 0..MAX_OPEN_SOCKETS {
            sockets.reserve().unwrap();
        }
    }

    /// Sends `body` to `mail_socket_write` through Tauri's own IPC, as Android's `postMessage`
    /// delivers it: a JSON body, `InvokeBody::Json`, never a raw one.
    fn invoke_write(
        sockets: Arc<MailSockets>,
        body: serde_json::Value,
    ) -> Result<(), serde_json::Value> {
        let app = tauri::test::mock_builder()
            .manage(sockets)
            .invoke_handler(tauri::generate_handler![mail_socket_write])
            .build(tauri::test::mock_context(tauri::test::noop_assets()))
            .expect("the mock app builds");
        let webview = tauri::WebviewWindowBuilder::new(&app, "main", Default::default())
            .build()
            .expect("the mock webview builds");
        tauri::test::get_ipc_response(
            &webview,
            tauri::webview::InvokeRequest {
                cmd: "mail_socket_write".into(),
                callback: tauri::ipc::CallbackFn(0),
                error: tauri::ipc::CallbackFn(1),
                url: if cfg!(any(windows, target_os = "android")) {
                    "http://tauri.localhost"
                } else {
                    "tauri://localhost"
                }
                .parse()
                .unwrap(),
                body: tauri::ipc::InvokeBody::Json(body),
                headers: Default::default(),
                invoke_key: tauri::test::INVOKE_KEY.to_string(),
            },
        )
        .map(|_| ())
    }

    /// A socket registered as `id`, piped to an in-memory far end, on Tauri's own runtime.
    fn registered_socket(sockets: &MailSockets, id: u64) -> tokio::io::DuplexStream {
        let (near, far) = duplex(4 * 1024);
        let (orders, rx) = mpsc::unbounded_channel();
        let generation = sockets.reserve().unwrap();
        sockets.register(id, generation, orders).unwrap();
        tauri::async_runtime::spawn(async move { run(near, rx, |_| true).await });
        far
    }

    #[test]
    fn a_write_as_android_sends_it_reaches_the_socket() {
        // A TLS ClientHello's first bytes, and every byte value, so nothing is lost on the way.
        let mut sent = vec![22u8, 3, 1];
        sent.extend(0..=255u8);
        let sockets = Arc::new(MailSockets::default());
        let mut far = registered_socket(&sockets, 0);
        let data = base64::Engine::encode(&base64::engine::general_purpose::STANDARD, &sent);
        invoke_write(sockets, serde_json::json!({ "id": 0, "data": data }))
            .expect("the write is accepted");
        let mut got = vec![0u8; sent.len()];
        tauri::async_runtime::block_on(far.read_exact(&mut got)).unwrap();
        assert_eq!(got, sent);
    }

    #[test]
    fn a_write_that_is_not_base64_is_refused_typed() {
        let sockets = Arc::new(MailSockets::default());
        let _far = registered_socket(&sockets, 0);
        let refusal = invoke_write(sockets, serde_json::json!({ "id": 0, "data": "FgMB!" }))
            .expect_err("refused");
        assert_eq!(
            refusal,
            serde_json::json!({ "kind": "malformed_write", "problem": "not_base64", "length": 5 })
        );
    }

    #[test]
    fn a_write_past_the_cap_is_refused_before_it_is_decoded() {
        let sockets = Arc::new(MailSockets::default());
        let _far = registered_socket(&sockets, 0);
        let length = base64::encoded_len(MAX_WRITE_BYTES, true).unwrap() + 4;
        let refusal = invoke_write(
            sockets,
            serde_json::json!({ "id": 0, "data": "A".repeat(length) }),
        )
        .expect_err("refused");
        assert_eq!(
            refusal,
            serde_json::json!({ "kind": "malformed_write", "problem": "oversize", "length": length })
        );
    }

    #[test]
    fn a_number_array_is_not_a_write() {
        // What Android's IPC made of a `Uint8Array`: refused by Tauri when it deserialises the
        // `data` argument as a string - before the command runs, so not a `malformed_write`.
        let sockets = Arc::new(MailSockets::default());
        let _far = registered_socket(&sockets, 0);
        let refusal = invoke_write(sockets, serde_json::json!({ "id": 0, "data": [22, 3, 1] }))
            .expect_err("refused");
        let text = refusal.as_str().unwrap_or_default();
        assert!(
            text.contains("invalid args `data`") && text.contains("expected a string"),
            "a deserialisation error for `data`, got {refusal}"
        );
    }

    #[test]
    fn the_page_slices_its_sends_at_the_cap() {
        // The page's slice and this cap are one number written twice: held equal here.
        let ts = include_str!("../../../src/lib/mail/tauriSocketTransport.ts");
        let line = ts
            .lines()
            .find_map(|l| l.strip_prefix("export const MAX_NATIVE_WRITE_BYTES = "))
            .expect("tauriSocketTransport.ts declares MAX_NATIVE_WRITE_BYTES");
        let value: usize = line
            .trim_end_matches(';')
            .split('*')
            .map(|f| f.trim().parse::<usize>().expect("a product of integers"))
            .product();
        assert_eq!(value, MAX_WRITE_BYTES);
    }

    #[tokio::test]
    async fn every_socket_carries_the_keepalive_probe() {
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let stream = tokio::net::TcpStream::connect(listener.local_addr().unwrap())
            .await
            .unwrap();
        let sock = socket2::SockRef::from(&stream);
        assert!(!sock.keepalive().unwrap(), "off before it is armed");
        arm_keepalive(&stream);
        assert!(sock.keepalive().unwrap());
        #[cfg(not(windows))]
        {
            assert_eq!(sock.tcp_keepalive_time().unwrap(), KEEPALIVE_IDLE);
            assert_eq!(sock.tcp_keepalive_interval().unwrap(), KEEPALIVE_INTERVAL);
            assert_eq!(sock.tcp_keepalive_retries().unwrap(), KEEPALIVE_PROBES);
        }
        #[cfg(any(target_os = "android", target_os = "linux"))]
        assert_eq!(sock.tcp_user_timeout().unwrap(), Some(USER_TIMEOUT));
    }

    #[test]
    fn the_user_timeout_is_the_keepalive_bound() {
        // One bound for a dead path, idle or carrying a request.
        assert_eq!(
            KEEPALIVE_IDLE + KEEPALIVE_INTERVAL * KEEPALIVE_PROBES,
            Duration::from_secs(105)
        );
        #[cfg(any(target_os = "android", target_os = "linux"))]
        assert_eq!(USER_TIMEOUT, Duration::from_secs(105));
    }

    #[test]
    fn the_open_arms_the_keepalive() {
        let source = include_str!("mail_socket.rs");
        let open = &source[source.find("async fn mail_socket_open").unwrap()..];
        let body = &open[..open.find("\n}\n").unwrap()];
        assert!(body.contains("arm_keepalive(&stream)"));
    }

    #[test]
    fn the_destination_is_the_one_mailbox() {
        assert_eq!((MAIL_HOST, MAIL_PORT), ("partage.emse.fr", 443));
    }

    #[test]
    fn the_end_and_the_errors_reach_the_page_as_tagged_types() {
        assert_eq!(
            serde_json::to_value(MailSocketEnd::PeerClosed).unwrap(),
            serde_json::json!({ "reason": "peer_closed" })
        );
        assert_eq!(
            serde_json::to_value(MailSocketEnd::ReadFailed {
                detail: "x".into(),
                kind: "TimedOut".into()
            })
            .unwrap(),
            serde_json::json!({ "reason": "read_failed", "detail": "x", "kind": "TimedOut" })
        );
        assert_eq!(
            serde_json::to_value(MailSocketError::UnknownSocket).unwrap(),
            serde_json::json!({ "kind": "unknown_socket" })
        );
        assert_eq!(
            serde_json::to_value(MailSocketError::ConnectFailed { detail: "d".into() }).unwrap(),
            serde_json::json!({ "kind": "connect_failed", "detail": "d" })
        );
    }

    #[test]
    fn the_end_rides_the_data_channel_as_json_never_as_raw_bytes() {
        // One channel, so Tauri's per-channel index puts it after every byte read before it.
        match end_message(&MailSocketEnd::PeerClosed) {
            InvokeResponseBody::Json(json) => assert_eq!(json, r#"{"reason":"peer_closed"}"#),
            InvokeResponseBody::Raw(_) => panic!("the end must be JSON, a raw body is bytes"),
        }
    }

    #[test]
    fn the_end_has_no_channel_of_its_own() {
        // The race this guards (an end overtaking a fetched payload) has no unit test: it needs a
        // webview. So the SIGNATURE is pinned: `mail_socket_open` takes the one channel.
        let source = include_str!("mail_socket.rs");
        assert!(!source.contains(concat!("on_", "end: Channel")));
    }
}
