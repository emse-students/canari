// Copyright 2019-2023 Tauri Programme within The Commons Conservancy
// SPDX-License-Identifier: Apache-2.0
// SPDX-License-Identifier: MIT

//! Open a WebSocket connection using a Rust client in JS.
//!
//! ## Cargo features
//!
//! - **rustls-tls** *(enabled by default)*: Enables TLS functionality provided by `rustls` with WebPKI roots.
//! - **rustls-tls-native-roots**: Enables TLS functionality provided by `rustls` with the platform's native certificate roots.
//! - **native-tls**: Enables TLS functionality provided by `native-tls`.
//! - **native-tls-vendored**: Enables the `vendored` feature of `native-tls`.
//!
//! At least one TLS feature is required for `wss://`; plain `ws://` works without one.

#![doc(
    html_logo_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png",
    html_favicon_url = "https://github.com/tauri-apps/tauri/raw/dev/app-icon.png"
)]

use futures_util::{SinkExt, StreamExt, stream::SplitSink};
use http::header::{HeaderName, HeaderValue};
use serde::{Deserialize, Serialize, ser::Serializer};
use tauri::{
    Manager, Runtime, State, Window, WindowEvent,
    ipc::Channel,
    plugin::{Builder as PluginBuilder, TauriPlugin},
};
use tokio::{net::TcpStream, sync::Mutex};
// CANARI PATCH: upstream imported `connect_async_tls_with_config` / `connect_async_with_config`
// here; both run tokio-tungstenite's sequential `TcpStream::connect` and are no longer called.
use tokio_tungstenite::{
    Connector, MaybeTlsStream, WebSocketStream,
    tungstenite::{
        Message,
        client::IntoClientRequest,
        protocol::{CloseFrame as ProtocolCloseFrame, WebSocketConfig},
    },
};

use std::collections::{HashMap, HashSet};
use std::future::Future;
use std::pin::Pin;
use std::str::FromStr;
use std::sync::Arc;

/// CANARI PATCH: the TCP connect the plugin hands every `ws://` / `wss://` URL to.
///
/// Upstream calls `connect_async_tls_with_config`, whose `TcpStream::connect("host:port")` tries
/// the resolved addresses ONE AFTER ANOTHER and waits for each to fail: on a network that hands out
/// IPv6 addresses but carries no IPv6 traffic, the first (IPv6) attempt hangs for the OS connect
/// timeout (20 s measured on Android) before IPv4 is even tried (CALL-WS-V6). The app supplies a
/// Happy Eyeballs connect (RFC 8305) here, and it is MANDATORY: [`Builder::new`] takes it and
/// upstream's `init()` / `Default` are removed, so an app cannot build the plugin without it. The
/// plugin keeps the TLS (when a TLS feature is on) and WebSocket handshakes, for `ws://` and
/// `wss://` alike. Arguments: host as the URL names it (an IPv6 literal without brackets), port.
pub type TcpConnectFn = Arc<
    dyn Fn(String, u16) -> Pin<Box<dyn Future<Output = std::io::Result<TcpStream>> + Send>>
        + Send
        + Sync,
>;

/// CANARI PATCH: the connector [`Builder::new`] was given.
struct TcpConnector(TcpConnectFn);

type Id = u32;
type WebSocket = WebSocketStream<MaybeTlsStream<TcpStream>>;
type WebSocketWriter = SplitSink<WebSocket, Message>;
type Result<T> = std::result::Result<T, Error>;

#[derive(Debug, thiserror::Error)]
enum Error {
    #[error(transparent)]
    Websocket(#[from] tokio_tungstenite::tungstenite::Error),
    #[error("connection not found for the given id: {0}")]
    ConnectionNotFound(Id),
    #[error(transparent)]
    InvalidHeaderValue(#[from] tokio_tungstenite::tungstenite::http::header::InvalidHeaderValue),
    #[error(transparent)]
    InvalidHeaderName(#[from] tokio_tungstenite::tungstenite::http::header::InvalidHeaderName),
    /// CANARI PATCH: the TCP connect failed (no address for the host, no route, refused, timed out)
    /// BEFORE any server could answer the handshake. Serialised as `{ kind: "connect", message }`
    /// so the page tells "nobody answered" from "a server answered and refused" by a field, never
    /// by reading a sentence. A handshake refused with an HTTP status stays `Websocket`.
    #[error("{0}")]
    Connect(std::io::Error),
}

impl Serialize for Error {
    fn serialize<S>(&self, serializer: S) -> std::result::Result<S::Ok, S::Error>
    where
        S: Serializer,
    {
        match self {
            Error::Connect(e) => {
                use serde::ser::SerializeMap;
                let mut map = serializer.serialize_map(Some(2))?;
                map.serialize_entry("kind", "connect")?;
                map.serialize_entry("message", &e.to_string())?;
                map.end()
            }
            _ => serializer.serialize_str(self.to_string().as_str()),
        }
    }
}

/// CANARI PATCH: one registered connection. The writer sits behind its OWN lock so a `send` can
/// release the registry before it awaits (see [`Connections::writer`]); `window` is the label of
/// the window that opened it, which is what lets a destroyed window release its connections.
struct Registered<W> {
    writer: Arc<Mutex<W>>,
    window: String,
}

/// CANARI PATCH: the live connections, generic over the writer so the locking rules are tested
/// without a socket. Upstream kept `Mutex<HashMap<Id, Writer>>` and held that ONE lock across
/// `write.send(...).await`: a stalled send (a dead peer, a full buffer) froze every other send and
/// every registration. Here the registry lock is only ever held for a map operation, never across
/// an await on a writer.
struct Connections<W>(Mutex<HashMap<Id, Registered<W>>>);

impl<W> Default for Connections<W> {
    fn default() -> Self {
        Self(Mutex::new(HashMap::new()))
    }
}

impl<W> Connections<W> {
    /// Registers `writer` for `id`, opened by the window labelled `window`.
    async fn insert(&self, id: Id, window: String, writer: W) {
        log::debug!("[WS-PLUGIN] connection {id} registered for window {window}");
        self.0.lock().await.insert(
            id,
            Registered {
                writer: Arc::new(Mutex::new(writer)),
                window,
            },
        );
    }

    /// The writer of `id`, cloned out so the registry lock is released before the caller awaits on it.
    async fn writer(&self, id: Id) -> Option<Arc<Mutex<W>>> {
        self.0.lock().await.get(&id).map(|r| r.writer.clone())
    }

    /// Forgets `id`; true when it was registered.
    async fn remove(&self, id: Id) -> bool {
        self.0.lock().await.remove(&id).is_some()
    }

    /// Forgets every connection the window labelled `window` opened and returns their writers, so
    /// the caller can close them.
    async fn remove_window(&self, window: &str) -> Vec<(Id, Arc<Mutex<W>>)> {
        let mut map = self.0.lock().await;
        let ids: Vec<Id> = map
            .iter()
            .filter(|(_, r)| r.window == window)
            .map(|(id, _)| *id)
            .collect();
        ids.into_iter()
            .filter_map(|id| map.remove(&id).map(|r| (id, r.writer)))
            .collect()
    }
}

type ConnectionManager = Connections<WebSocketWriter>;

/// CANARI PATCH: what stands between the read task and the page's `Channel`.
///
/// `connect` returns the id, the page THEN calls `addListener`, and the read task is already
/// running: a frame read in that gap reached a Channel whose JS handler had no listener and was
/// dropped. The gateway's connect-time `pending_welcome_notify` drain deletes its key once the send
/// succeeded, so even an on-time socket could lose it. The gate holds frames until the page says it
/// listens (the `listening` command), then delivers them in order, then forwards live.
#[derive(Default)]
struct FrameGate {
    released: bool,
    held: Vec<serde_json::Value>,
}

impl FrameGate {
    /// Delivers `frame` through `send` when the page listens; holds it otherwise.
    fn offer(&mut self, frame: serde_json::Value, mut send: impl FnMut(serde_json::Value)) {
        if self.released {
            send(frame);
        } else {
            self.held.push(frame);
        }
    }

    /// The page listens: delivers what was held, in order, and every later frame goes straight
    /// through. Returns how many frames were held.
    fn release(&mut self, mut send: impl FnMut(serde_json::Value)) -> usize {
        self.released = true;
        let held = std::mem::take(&mut self.held);
        let count = held.len();
        for frame in held {
            send(frame);
        }
        count
    }
}

/// CANARI PATCH: one connection's channel and its gate.
struct Outlet {
    channel: Channel<serde_json::Value>,
    gate: FrameGate,
    /// The read task ended while frames were still held: the entry stays until the page's
    /// `listening` delivers them (a server that closes at once must still be heard to close).
    ended: bool,
    /// The page CLOSED the connection (a `send` of a Close) before it listened: nothing is owed
    /// to it, whatever is held. An abandoned open (a pause during the connect, a late socket, a
    /// refused `listening`) ends here instead of keeping its Channel for the life of the window.
    page_closed: bool,
    window: String,
}

#[derive(Default)]
struct Outlets(Mutex<HashMap<Id, Outlet>>);

impl Outlets {
    /// Passes `frame` to the page, or holds it until the page listens. A connection with no outlet
    /// (retired) forwards nothing.
    async fn offer(&self, id: Id, frame: serde_json::Value) {
        let mut map = self.0.lock().await;
        if let Some(Outlet {
            channel,
            gate,
            page_closed,
            ..
        }) = map.get_mut(&id)
        {
            if *page_closed {
                log::debug!("[WS-PLUGIN] connection {id}: frame after the page's close dropped");
                return;
            }
            gate.offer(frame, |f| {
                if let Err(e) = channel.send(f) {
                    log::debug!("[WS-PLUGIN] connection {id}: frame not delivered: {e}");
                }
            });
        } else {
            log::debug!("[WS-PLUGIN] connection {id}: frame for a retired connection dropped");
        }
    }

    /// The page listens: delivers the held frames and returns how many; `None` for an unknown id.
    async fn release(&self, id: Id) -> Option<usize> {
        let mut map = self.0.lock().await;
        let Outlet {
            channel,
            gate,
            ended,
            ..
        } = map.get_mut(&id)?;
        let count = gate.release(|f| {
            if let Err(e) = channel.send(f) {
                log::debug!("[WS-PLUGIN] connection {id}: held frame not delivered: {e}");
            }
        });
        let finished = *ended;
        if finished {
            map.remove(&id);
        }
        Some(count)
    }

    /// The read task ended: forgets the outlet, unless the page never listened and frames are held.
    async fn finish(&self, id: Id) {
        let mut map = self.0.lock().await;
        let keep = map
            .get(&id)
            .is_some_and(|o| !o.gate.released && !o.gate.held.is_empty());
        if keep {
            if let Some(o) = map.get_mut(&id) {
                o.ended = true;
            }
        } else {
            map.remove(&id);
        }
    }

    /// The page closed connection `id`: if it never listened, nothing is owed to it any more. The
    /// outlet is dropped at once when the reader already ended, and flagged otherwise so
    /// [`Outlets::finish`] drops it. A listening page's outlet is left to `finish` as before.
    async fn page_closed(&self, id: Id) {
        let mut map = self.0.lock().await;
        let Some(o) = map.get_mut(&id) else {
            return;
        };
        if o.gate.released {
            return;
        }
        if o.ended {
            log::debug!(
                "[WS-PLUGIN] connection {id}: page closed an ended connection, outlet dropped"
            );
            map.remove(&id);
        } else {
            log::debug!(
                "[WS-PLUGIN] connection {id}: page closed before listening, outlet flagged"
            );
            o.page_closed = true;
            o.gate.held.clear();
        }
    }

    /// Forgets every outlet of the window labelled `window`.
    async fn remove_window(&self, window: &str) {
        self.0.lock().await.retain(|_, o| o.window != window);
    }
}

/// CANARI PATCH: the connections whose page asked to LEAVE (a close with [`GOING_AWAY`]). Their
/// reader keeps running until the server answers the close, and every frame it forwards goes into
/// the channel of a document that no longer exists: `[TAURI] Couldn't find callback id N` after a
/// reload. A connection in this set forwards nothing more.
#[derive(Default)]
struct LeavingConnections(Mutex<HashSet<Id>>);

/// CANARI PATCH: RFC 6455 close code 1001, "going away" - what a page sends when it is the one
/// going, as opposed to 1000 (an ordinary close the page still listens to).
const GOING_AWAY: u16 = 1001;

/// CANARI PATCH: records `id` as leaving when `message` is the leaving page's close.
async fn mark_leaving(leaving: &LeavingConnections, id: Id, message: &WebSocketMessage) {
    if is_going_away(message) {
        leaving.0.lock().await.insert(id);
    }
}

/// CANARI PATCH: [`mark_leaving`] for a connection the registry still holds. The reader's
/// `retire` removes the writer THEN the mark; this inserts the mark THEN re-checks the writer, so
/// whichever order the two interleave in, the retired id's mark is removed by one of them and the
/// set never keeps an id nothing will remove.
async fn mark_leaving_held<W>(
    manager: &Connections<W>,
    leaving: &LeavingConnections,
    id: Id,
    message: &WebSocketMessage,
) {
    mark_leaving(leaving, id, message).await;
    if manager.writer(id).await.is_none() {
        log::debug!("[WS-PLUGIN] connection {id}: retired while marking, mark removed");
        leaving.0.lock().await.remove(&id);
    }
}

/// CANARI PATCH: true when `message` is the close a LEAVING page sends, after which nothing it
/// registered can receive a frame.
fn is_going_away(message: &WebSocketMessage) -> bool {
    matches!(message, WebSocketMessage::Close(Some(frame)) if frame.code == GOING_AWAY)
}

#[cfg(any(
    feature = "rustls-tls",
    feature = "rustls-tls-native-roots",
    feature = "native-tls"
))]
struct TlsConnector(Mutex<Option<Connector>>);

#[derive(Deserialize)]
#[serde(untagged, rename_all = "camelCase")]
enum Max {
    None,
    Number(usize),
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ConnectionConfig {
    pub read_buffer_size: Option<usize>,
    pub write_buffer_size: Option<usize>,
    pub max_write_buffer_size: Option<usize>,
    pub max_message_size: Option<Max>,
    pub max_frame_size: Option<Max>,
    #[serde(default)]
    pub accept_unmasked_frames: bool,
    pub headers: Option<Vec<(String, String)>>,
}

impl From<ConnectionConfig> for WebSocketConfig {
    fn from(config: ConnectionConfig) -> Self {
        let mut builder =
            WebSocketConfig::default().accept_unmasked_frames(config.accept_unmasked_frames);

        if let Some(read_buffer_size) = config.read_buffer_size {
            builder = builder.read_buffer_size(read_buffer_size)
        }

        if let Some(write_buffer_size) = config.write_buffer_size {
            builder = builder.write_buffer_size(write_buffer_size)
        }

        if let Some(max_write_buffer_size) = config.max_write_buffer_size {
            builder = builder.max_write_buffer_size(max_write_buffer_size)
        }

        if let Some(max_message_size) = config.max_message_size {
            let max_size = match max_message_size {
                Max::None => Option::None,
                Max::Number(n) => Some(n),
            };
            builder = builder.max_message_size(max_size);
        }

        if let Some(max_frame_size) = config.max_frame_size {
            let max_size = match max_frame_size {
                Max::None => Option::None,
                Max::Number(n) => Some(n),
            };
            builder = builder.max_frame_size(max_size);
        }

        builder
    }
}

#[derive(Deserialize, Serialize)]
struct CloseFrame {
    pub code: u16,
    pub reason: String,
}

#[derive(Deserialize, Serialize)]
#[serde(tag = "type", content = "data")]
enum WebSocketMessage {
    Text(String),
    Binary(Vec<u8>),
    Ping(Vec<u8>),
    Pong(Vec<u8>),
    Close(Option<CloseFrame>),
}

#[tauri::command]
async fn connect<R: Runtime>(
    window: Window<R>,
    url: String,
    on_message: Channel<serde_json::Value>,
    config: Option<ConnectionConfig>,
) -> Result<Id> {
    let id = rand::random();
    let mut request = url.into_client_request()?;

    if let Some(headers) = config.as_ref().and_then(|c| c.headers.as_ref()) {
        for (k, v) in headers {
            let header_name = HeaderName::from_str(k.as_str())?;
            let header_value = HeaderValue::from_str(v.as_str())?;
            request.headers_mut().insert(header_name, header_value);
        }
    }

    #[cfg(any(
        feature = "rustls-tls",
        feature = "rustls-tls-native-roots",
        feature = "native-tls"
    ))]
    let tls_connector = match window.try_state::<TlsConnector>() {
        Some(tls_connector) => tls_connector.0.lock().await.clone(),
        None => None,
    };

    // CANARI PATCH: the app's TCP connect, ALWAYS, then the same handshakes upstream runs after
    // its sequential `TcpStream::connect` (`client_async_tls_with_config` for a TLS build,
    // `client_async_with_config` on a plain stream otherwise).
    let tcp_connect = window.state::<TcpConnector>().0.clone();
    let (host, port) = request_host_port(&request)?;
    let stream = tcp_connect(host, port).await.map_err(Error::Connect)?;
    #[cfg(any(
        feature = "rustls-tls",
        feature = "rustls-tls-native-roots",
        feature = "native-tls"
    ))]
    let (ws_stream, _) = tokio_tungstenite::client_async_tls_with_config(
        request,
        stream,
        config.map(Into::into),
        tls_connector,
    )
    .await?;
    #[cfg(not(any(
        feature = "rustls-tls",
        feature = "rustls-tls-native-roots",
        feature = "native-tls"
    )))]
    let (ws_stream, _) = tokio_tungstenite::client_async_with_config(
        request,
        MaybeTlsStream::Plain(stream),
        config.map(Into::into),
    )
    .await?;

    // CANARI PATCH: the writer is registered BEFORE `Ok(id)` reaches the page. Upstream inserted
    // it inside the spawned task, so a `send` (a `disconnect()`) issued as soon as the id arrived
    // could find no connection - the close of a socket the page had abandoned did exactly that.
    // The outlet is registered in the same breath: the read task holds frames in it until the page
    // calls `listening` (see [`FrameGate`]).
    let (write, read) = ws_stream.split();
    let label = window.label().to_string();
    window.state::<Outlets>().0.lock().await.insert(
        id,
        Outlet {
            channel: on_message,
            gate: FrameGate::default(),
            ended: false,
            page_closed: false,
            window: label.clone(),
        },
    );
    window
        .state::<ConnectionManager>()
        .insert(id, label.clone(), write)
        .await;
    // CANARI PATCH: the window may have been destroyed while this connect was in flight - its
    // `Destroyed` event already ran and found nothing of ours. Registered after the fact, the
    // connection would outlive every page: release it here.
    if window.app_handle().get_webview_window(&label).is_none() {
        log::warn!(
            "[WS-PLUGIN] connection {id}: window {label} destroyed during the connect, releasing"
        );
        release_window(window.app_handle(), &label).await;
        return Err(Error::ConnectionNotFound(id));
    }
    log::debug!("[WS-PLUGIN] connection {id} open, frames held until the page listens");

    tauri::async_runtime::spawn(async move {
        read.for_each(|message| {
            let window_ = window.clone();
            async move {
                // CANARI PATCH: a close, or a read error, ends the connection for writing at once:
                // a `send` after it answers "not found" instead of writing into a dead socket.
                // Upstream retired the writer on `Close` only, so a read error left it registered
                // for the life of the process.
                if matches!(message, Ok(Message::Close(_)) | Err(_)) {
                    log::debug!(
                        "[WS-PLUGIN] connection {id}: read ended the socket, writer retired"
                    );
                    window_.state::<ConnectionManager>().remove(id).await;
                }

                let response = match message {
                    Ok(Message::Text(t)) => {
                        serde_json::to_value(WebSocketMessage::Text(t.to_string())).unwrap()
                    }
                    Ok(Message::Binary(t)) => {
                        serde_json::to_value(WebSocketMessage::Binary(t.to_vec())).unwrap()
                    }
                    Ok(Message::Ping(t)) => {
                        serde_json::to_value(WebSocketMessage::Ping(t.to_vec())).unwrap()
                    }
                    Ok(Message::Pong(t)) => {
                        serde_json::to_value(WebSocketMessage::Pong(t.to_vec())).unwrap()
                    }
                    Ok(Message::Close(t)) => {
                        serde_json::to_value(WebSocketMessage::Close(t.map(|v| CloseFrame {
                            code: v.code.into(),
                            reason: v.reason.to_string(),
                        })))
                        .unwrap()
                    }
                    Ok(Message::Frame(_)) => serde_json::Value::Null, // This value can't be recieved.
                    Err(e) => serde_json::to_value(Error::from(e)).unwrap(),
                };

                // CANARI PATCH: a page that said it is going receives nothing more (see
                // `LeavingConnections`); the writer's removal above already ran for a Close.
                if window_
                    .state::<LeavingConnections>()
                    .0
                    .lock()
                    .await
                    .contains(&id)
                {
                    return;
                }
                window_.state::<Outlets>().offer(id, response).await;
            }
        })
        .await;
        // CANARI PATCH: the reader ended, for ANY reason: nothing is left to mute, no writer may
        // stay registered, and the outlet goes once nothing is owed to the page.
        log::debug!("[WS-PLUGIN] connection {id}: reader ended, retiring it");
        retire(&window, id).await;
    });

    Ok(id)
}

/// CANARI PATCH: the host and port `tokio-tungstenite`'s own `connect` derives from a request -
/// the URL's port, else 443 for `wss` and 80 for `ws` - with an IPv6 literal's brackets removed so
/// the result is a name a resolver accepts.
fn request_host_port(
    request: &tokio_tungstenite::tungstenite::handshake::client::Request,
) -> std::result::Result<(String, u16), tokio_tungstenite::tungstenite::Error> {
    use tokio_tungstenite::tungstenite::error::UrlError;
    let uri = request.uri();
    let host = uri
        .host()
        .ok_or(tokio_tungstenite::tungstenite::Error::Url(
            UrlError::NoHostName,
        ))?;
    let host = host
        .strip_prefix('[')
        .and_then(|h| h.strip_suffix(']'))
        .unwrap_or(host)
        .to_string();
    let port = uri
        .port_u16()
        .or(match uri.scheme_str() {
            Some("wss") => Some(443),
            Some("ws") => Some(80),
            _ => None,
        })
        .ok_or(tokio_tungstenite::tungstenite::Error::Url(
            UrlError::UnsupportedUrlScheme,
        ))?;
    Ok((host, port))
}

/// CANARI PATCH: the reader of `id` ended. Idempotent: the writer may already be gone (a close).
async fn retire<R: Runtime>(window: &Window<R>, id: Id) {
    window.state::<ConnectionManager>().remove(id).await;
    window
        .state::<LeavingConnections>()
        .0
        .lock()
        .await
        .remove(&id);
    window.state::<Outlets>().finish(id).await;
}

/// CANARI PATCH: a window was destroyed: its connections are closed and forgotten, so no socket
/// outlives the page that owned it. The close is best effort (the peer may be gone already).
async fn release_window<R: Runtime>(app: &tauri::AppHandle<R>, label: &str) {
    log::debug!("[WS-PLUGIN] window {label} destroyed, releasing its connections");
    let writers = app.state::<ConnectionManager>().remove_window(label).await;
    app.state::<Outlets>().remove_window(label).await;
    for (id, writer) in writers {
        // A writer busy in a stalled send is DROPPED, not waited for: this handle goes, and the
        // connection ends with its last holder. Waiting would park this task behind a dead peer.
        match writer.try_lock() {
            Ok(mut w) => {
                if let Err(e) = w.close().await {
                    log::debug!("[WS-PLUGIN] connection {id}: close on window destroy failed: {e}");
                }
            }
            Err(_) => {
                log::debug!("[WS-PLUGIN] connection {id}: writer busy on window destroy, dropped");
            }
        }
    }
}

/// CANARI PATCH: the page has registered its listener: delivers the frames read since `connect`
/// returned, in order, and lets later ones through. Called once per connection, right after
/// `addListener`. An unknown id means the connection was retired with nothing held.
#[tauri::command]
async fn listening(outlets: State<'_, Outlets>, id: Id) -> Result<()> {
    match outlets.release(id).await {
        Some(held) => {
            log::debug!(
                "[WS-PLUGIN] connection {id}: page listening, {held} held frame(s) delivered"
            );
            Ok(())
        }
        None => {
            log::debug!("[WS-PLUGIN] connection {id}: listening for a retired connection");
            Err(Error::ConnectionNotFound(id))
        }
    }
}

#[tauri::command]
async fn send(
    manager: State<'_, ConnectionManager>,
    leaving: State<'_, LeavingConnections>,
    outlets: State<'_, Outlets>,
    id: Id,
    message: WebSocketMessage,
) -> Result<()> {
    // CANARI PATCH: a page that closes a connection it never listened to has abandoned it; nothing
    // is owed to it, and the echoed Close must not be held (see [`Outlets::page_closed`]). Decided
    // BEFORE the writer lookup, so a connection already retired is dropped at once too.
    if matches!(message, WebSocketMessage::Close(_)) {
        outlets.page_closed(id).await;
    }
    // CANARI PATCH: the registry lock is released BEFORE the await (see [`Connections`]): only this
    // connection's own writer lock is held while the frame is written.
    let Some(writer) = manager.writer(id).await else {
        log::debug!("[WS-PLUGIN] send on connection {id}: not found");
        return Err(Error::ConnectionNotFound(id));
    };
    // CANARI PATCH: marked BEFORE the close is written, so the server's answer cannot beat it,
    // and only for a connection that still HAS a writer: a close on one the server already
    // ended would leave an id nothing ever removes.
    mark_leaving_held(&manager, &leaving, id, &message).await;
    writer
        .lock()
        .await
        .send(match message {
            WebSocketMessage::Text(t) => Message::Text(t.into()),
            WebSocketMessage::Binary(t) => Message::Binary(t.into()),
            WebSocketMessage::Ping(t) => Message::Ping(t.into()),
            WebSocketMessage::Pong(t) => Message::Pong(t.into()),
            WebSocketMessage::Close(t) => Message::Close(t.map(|v| ProtocolCloseFrame {
                code: v.code.into(),
                reason: v.reason.into(),
            })),
        })
        .await?;
    Ok(())
}

// CANARI PATCH: upstream's `init()` is removed - it built the plugin with no TCP connector.

/// Builder for the WebSocket plugin, used to configure a custom TLS [`Connector`] before calling [`Builder::build`].
// CANARI PATCH: no `Default` - a builder without a TCP connector cannot be made.
pub struct Builder {
    tls_connector: Option<Connector>,
    // CANARI PATCH
    tcp_connector: TcpConnectFn,
}

impl Builder {
    /// CANARI PATCH: creates a [`Builder`] whose every connection, `ws://` and `wss://`, goes
    /// through `tcp_connector` in place of `tokio-tungstenite`'s sequential `TcpStream::connect`
    /// (see [`TcpConnectFn`]); no custom TLS [`Connector`] configured.
    pub fn new(tcp_connector: TcpConnectFn) -> Self {
        Self {
            tls_connector: None,
            tcp_connector,
        }
    }

    /// Sets the TLS [`Connector`] used to establish `wss://` connections.
    ///
    /// When this is not called (or is called with [`Connector::Plain`]) and a `rustls-tls` or
    /// `rustls-tls-native-roots` feature is enabled, [`Builder::build`] installs `rustls`'s `ring`
    /// crypto provider as the process default if none is installed yet.
    pub fn tls_connector(mut self, connector: Connector) -> Self {
        self.tls_connector.replace(connector);
        self
    }

    /// Builds the plugin, registering the `connect` and `send` commands and the shared connection state.
    pub fn build<R: Runtime>(self) -> TauriPlugin<R> {
        PluginBuilder::new("websocket")
            .invoke_handler(tauri::generate_handler![connect, send, listening])
            // CANARI PATCH: every window releases its connections when it is destroyed.
            .on_window_ready(|window| {
                let app = window.app_handle().clone();
                let label = window.label().to_string();
                window.on_window_event(move |event| {
                    if matches!(event, WindowEvent::Destroyed) {
                        let app = app.clone();
                        let label = label.clone();
                        tauri::async_runtime::spawn(async move {
                            release_window(&app, &label).await;
                        });
                    }
                });
            })
            .setup(|app, _api| {
                #[cfg(any(feature = "rustls-tls", feature = "rustls-tls-native-roots"))]
                if (self.tls_connector.is_none()
                    || matches!(self.tls_connector, Some(Connector::Plain)))
                    && rustls::crypto::CryptoProvider::get_default().is_none()
                {
                    // This can only fail if there is already a default provider which we checked for already.
                    let _ = rustls::crypto::ring::default_provider().install_default();
                }

                app.manage(ConnectionManager::default());
                // CANARI PATCH
                app.manage(LeavingConnections::default());
                // CANARI PATCH
                app.manage(Outlets::default());
                // CANARI PATCH
                app.manage(TcpConnector(self.tcp_connector));
                #[cfg(any(
                    feature = "rustls-tls",
                    feature = "rustls-tls-native-roots",
                    feature = "native-tls"
                ))]
                app.manage(TlsConnector(Mutex::new(self.tls_connector)));
                Ok(())
            })
            .build()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// CANARI PATCH: a failed TCP connect reaches the page as a typed object, every other error
    /// stays the plain sentence it always was.
    #[test]
    fn connect_failure_serialises_as_a_typed_object() {
        let err = Error::Connect(std::io::Error::new(
            std::io::ErrorKind::NotFound,
            "no address to connect to",
        ));
        let value = serde_json::to_value(&err).unwrap();
        assert_eq!(value["kind"], "connect");
        assert_eq!(value["message"], "no address to connect to");
    }

    /// CANARI PATCH: only a close carrying 1001 mutes a connection; the ordinary `disconnect()` close
    /// (1000), a frame and a bare close do not.
    #[test]
    fn only_a_going_away_close_is_a_leaving_page() {
        let close = |code| {
            WebSocketMessage::Close(Some(CloseFrame {
                code,
                reason: String::new(),
            }))
        };
        assert!(is_going_away(&close(1001)));
        assert!(!is_going_away(&close(1000)));
        assert!(!is_going_away(&WebSocketMessage::Close(None)));
        assert!(!is_going_away(&WebSocketMessage::Text("x".into())));
    }

    /// CANARI PATCH: marking is what `send` does for a connection it holds, and never for another kind
    /// of frame; `send` itself calls it only under a found writer, so an unknown id is never recorded.
    #[test]
    fn marking_records_only_a_going_away_close() {
        let leaving = LeavingConnections::default();
        let close = |code| {
            WebSocketMessage::Close(Some(CloseFrame {
                code,
                reason: String::new(),
            }))
        };
        tauri::async_runtime::block_on(async {
            mark_leaving(&leaving, 1, &close(1000)).await;
            mark_leaving(&leaving, 2, &WebSocketMessage::Text("x".into())).await;
            assert!(leaving.0.lock().await.is_empty());
            mark_leaving(&leaving, 3, &close(1001)).await;
            assert!(leaving.0.lock().await.contains(&3));
        });
    }

    /// CANARI PATCH: `send` finds its writer through the registry and marks nothing for an unknown id.
    #[test]
    fn a_close_on_an_unknown_connection_leaks_no_id() {
        let manager = Connections::<u8>::default();
        let leaving = LeavingConnections::default();
        let message = WebSocketMessage::Close(Some(CloseFrame {
            code: 1001,
            reason: String::new(),
        }));
        tauri::async_runtime::block_on(async {
            // The same shape `send` has: nothing is marked unless a writer is found.
            if manager.writer(9).await.is_some() {
                mark_leaving(&leaving, 9, &message).await;
            }
            assert!(leaving.0.lock().await.is_empty());
        });
    }

    /// CANARI PATCH (upstream behaviour 1): a writer busy in a stalled send holds ONLY its own lock.
    /// Looking up, registering and removing other connections never wait on it.
    #[test]
    fn a_stalled_writer_does_not_hold_the_registry() {
        let manager = Connections::<u8>::default();
        tauri::async_runtime::block_on(async {
            manager.insert(1, "main".into(), 10).await;
            let stalled = manager.writer(1).await.unwrap();
            let _held_across_a_stalled_send = stalled.lock().await;

            // The registry lock is free while connection 1's writer is busy.
            assert!(manager.0.try_lock().is_ok());
            manager.insert(2, "main".into(), 20).await;
            let other = manager.writer(2).await.unwrap();
            assert_eq!(*other.lock().await, 20);
            assert!(manager.remove(2).await);
            // And connection 1 is still found (its writer is merely busy).
            assert!(manager.writer(1).await.is_some());
        });
    }

    /// CANARI PATCH (upstream behaviour 3): removal is idempotent and a window releases exactly the
    /// connections it opened.
    #[test]
    fn a_destroyed_window_releases_only_its_own_connections() {
        let manager = Connections::<u8>::default();
        tauri::async_runtime::block_on(async {
            manager.insert(1, "main".into(), 1).await;
            manager.insert(2, "main".into(), 2).await;
            manager.insert(3, "other".into(), 3).await;
            let mut released: Vec<Id> = manager
                .remove_window("main")
                .await
                .into_iter()
                .map(|(id, _)| id)
                .collect();
            released.sort_unstable();
            assert_eq!(released, vec![1, 2]);
            assert!(manager.writer(1).await.is_none());
            assert!(manager.writer(3).await.is_some());
            // A reader that ends after the window went finds nothing to remove, and says so.
            assert!(!manager.remove(1).await);
            assert!(manager.remove(3).await);
            assert!(!manager.remove(3).await);
        });
    }

    fn collect(into: &mut Vec<serde_json::Value>) -> impl FnMut(serde_json::Value) + '_ {
        move |v| into.push(v)
    }

    /// CANARI PATCH (upstream behaviour 2): frames read before the page listens are held, then
    /// delivered in order on release, and later frames pass straight through.
    #[test]
    fn frames_before_the_listener_are_held_then_delivered_in_order() {
        let mut gate = FrameGate::default();
        let mut delivered = Vec::new();
        gate.offer(serde_json::json!(1), collect(&mut delivered));
        gate.offer(serde_json::json!(2), collect(&mut delivered));
        assert!(
            delivered.is_empty(),
            "nothing reaches a page that does not listen"
        );

        assert_eq!(gate.release(collect(&mut delivered)), 2);
        assert_eq!(delivered, vec![serde_json::json!(1), serde_json::json!(2)]);

        gate.offer(serde_json::json!(3), collect(&mut delivered));
        assert_eq!(
            delivered.len(),
            3,
            "after the release a frame goes straight through"
        );
        assert_eq!(
            gate.release(collect(&mut delivered)),
            0,
            "a second release holds nothing"
        );
        assert_eq!(delivered.len(), 3);
    }

    fn outlet(window: &str) -> (Outlet, Arc<std::sync::Mutex<Vec<String>>>) {
        let seen = Arc::new(std::sync::Mutex::new(Vec::new()));
        let sink = seen.clone();
        let channel = Channel::new(move |body| {
            if let tauri::ipc::InvokeResponseBody::Json(json) = body {
                sink.lock().unwrap().push(json);
            }
            Ok(())
        });
        (
            Outlet {
                channel,
                gate: FrameGate::default(),
                ended: false,
                page_closed: false,
                window: window.into(),
            },
            seen,
        )
    }

    /// CANARI PATCH (upstream behaviour 2): through the real outlet, frames wait for `release`, a
    /// connection that ended before the page listened keeps its frames (the server's close among
    /// them) until the page asks, and an unknown id is refused.
    #[test]
    fn an_outlet_that_ended_with_frames_held_waits_for_the_page() {
        let outlets = Outlets::default();
        tauri::async_runtime::block_on(async {
            let (o, seen) = outlet("main");
            outlets.0.lock().await.insert(5, o);
            outlets.offer(5, serde_json::json!("welcome")).await;
            outlets.offer(5, serde_json::json!("close")).await;
            assert!(seen.lock().unwrap().is_empty());

            outlets.finish(5).await;
            assert!(
                outlets.0.lock().await.contains_key(&5),
                "held frames keep the outlet"
            );

            assert_eq!(outlets.release(5).await, Some(2));
            assert_eq!(*seen.lock().unwrap(), vec!["\"welcome\"", "\"close\""]);
            assert!(
                !outlets.0.lock().await.contains_key(&5),
                "delivered, so retired"
            );
            assert_eq!(outlets.release(5).await, None);
        });
    }

    /// CANARI PATCH: a listening page's connection is retired outright at read end, and a window's
    /// outlets go with it.
    #[test]
    fn an_outlet_nothing_is_owed_on_is_retired() {
        let outlets = Outlets::default();
        tauri::async_runtime::block_on(async {
            let (o, _) = outlet("main");
            outlets.0.lock().await.insert(1, o);
            assert_eq!(outlets.release(1).await, Some(0));
            outlets.finish(1).await;
            assert!(outlets.0.lock().await.is_empty());

            let (a, _) = outlet("main");
            let (b, _) = outlet("other");
            outlets.0.lock().await.insert(2, a);
            outlets.0.lock().await.insert(3, b);
            outlets.remove_window("main").await;
            let map = outlets.0.lock().await;
            assert!(!map.contains_key(&2) && map.contains_key(&3));
        });
    }

    /// CANARI PATCH (abandoned open): a page that closes a connection it never listened to leaves no
    /// outlet behind, whether the reader is still running or already ended, and frames after its
    /// close are not held.
    #[test]
    fn a_page_that_closes_before_listening_leaves_no_outlet() {
        let outlets = Outlets::default();
        tauri::async_runtime::block_on(async {
            // Reader still running: flagged, held frames cleared, later frames dropped, finish drops.
            let (o, seen) = outlet("main");
            outlets.0.lock().await.insert(1, o);
            outlets.offer(1, serde_json::json!("welcome")).await;
            outlets.page_closed(1).await;
            outlets.offer(1, serde_json::json!("echoed close")).await;
            outlets.finish(1).await;
            assert!(
                outlets.0.lock().await.is_empty(),
                "nothing kept for an abandoned open"
            );
            assert!(seen.lock().unwrap().is_empty());

            // Reader already ended with frames held: the page's close drops it at once.
            let (o, _) = outlet("main");
            outlets.0.lock().await.insert(2, o);
            outlets.offer(2, serde_json::json!("close")).await;
            outlets.finish(2).await;
            assert!(outlets.0.lock().await.contains_key(&2));
            outlets.page_closed(2).await;
            assert!(outlets.0.lock().await.is_empty());

            // A listening page is untouched by its own close (finish retires it).
            let (o, _) = outlet("main");
            outlets.0.lock().await.insert(3, o);
            outlets.release(3).await;
            outlets.page_closed(3).await;
            assert!(outlets.0.lock().await.contains_key(&3));
            // An unknown id is a no-op.
            outlets.page_closed(99).await;
        });
    }

    /// CANARI PATCH: marking a connection that was retired meanwhile leaves no mark behind.
    #[test]
    fn marking_a_retired_connection_leaves_no_mark() {
        let manager = Connections::<u8>::default();
        let leaving = LeavingConnections::default();
        let close = WebSocketMessage::Close(Some(CloseFrame {
            code: 1001,
            reason: String::new(),
        }));
        tauri::async_runtime::block_on(async {
            manager.insert(1, "main".into(), 0).await;
            mark_leaving_held(&manager, &leaving, 1, &close).await;
            assert!(leaving.0.lock().await.contains(&1), "held: marked");
            manager.remove(1).await;
            leaving.0.lock().await.clear();
            mark_leaving_held(&manager, &leaving, 1, &close).await;
            assert!(leaving.0.lock().await.is_empty(), "retired: retire wins");
        });
    }

    #[test]
    fn other_errors_stay_a_string() {
        let value = serde_json::to_value(Error::ConnectionNotFound(7)).unwrap();
        assert!(value.is_string());
    }
}
