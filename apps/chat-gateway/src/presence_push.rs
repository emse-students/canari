//! Presence PUSH: the gateway tells a socket when a watched user goes online or offline, so the
//! phone stops asking every ten seconds (docs/wiki/services/chat-gateway-presence.md).
//!
//! Four pieces, each small and each testable alone:
//!
//! - the capability: a client declares [`CAPABILITY`] in `caps=`, and a gateway that honours it
//!   answers with a [`HELLO_FRAME`] naming it - the "bit" a client waits for before it trusts push;
//! - the EDGE: a USER (not a device) went from no online device to one, or back
//!   ([`publish_online_edge`], [`publish_offline_edge_if_none`]), published on [`EDGE_CHANNEL`] so
//!   every gateway process hears it. Each edge carries `at`, a Redis-clock stamp taken so that the
//!   greater `at` is always the later fact (see [`edge_clock`]): a client ignores an edge older than
//!   the last it applied, so a late offline edge can never overwrite a newer online one;
//! - the WATCH SET: per connection, the users it asked about that its viewer may see - the SAME
//!   audience the poll answers ([`handle_watch`] asks `PresenceAudience::visible_to`);
//! - the AUDIENCE RE-CHECK: the gateway itself re-asks `visible_to` for every stored watch every
//!   [`WATCH_RECHECK_SECS`] ([`recheck_watches`]) and drops the ids that are no longer visible, so a
//!   removed or banned viewer stops receiving edges without any client frame;
//! - the fan-out: [`deliver_edge`] hands an edge to every local watcher of that user.
//!
//! A TTL expiry (a crashed process) is no edge here, so the client still re-sends its watch every
//! minute; that answer is a fresh snapshot, and it re-checks the audience too.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

use crate::audience::PresenceAudience;
use crate::presence::MAX_PRESENCE_USERS;
use crate::state::AppState;

/// The capability a socket declares (`caps=`) when its code understands the push frames. The same
/// literal is `PRESENCE_PUSH_CAPABILITY` in the client. NOT in `KNOWN_CAPABILITIES`: no other
/// service addresses frames by it, so nothing records it in Redis.
pub const CAPABILITY: &str = "presence-push-1";
/// Server frame: the gateway honours [`CAPABILITY`] on this socket. Sent once, right after admission.
pub const HELLO_FRAME: &str = "gateway.hello";
/// Client frame: replace this connection's watch set with `users`, and answer a snapshot.
pub const WATCH_FRAME: &str = "presence.watch";
/// Server frame: the answer to a watch - `{ ok, users: { id: bool } }`, only the visible ids.
pub const SNAPSHOT_FRAME: &str = "presence.snapshot";
/// Server frame: a watched user's edge - `{ userId, online }`.
pub const EDGE_FRAME: &str = "presence.edge";
/// The Redis channel every gateway process publishes its edges on and subscribes to.
pub const EDGE_CHANNEL: &str = "presence:edges";
/// Client frame: this socket wants to hear when another DEVICE OF ITS OWN ACCOUNT goes up or down
/// (lead decision 2027-01-01). Answered with an [`OWN_SNAPSHOT_FRAME`]; needs no audience, since a
/// socket is only ever told about its own account's devices.
pub const OWN_WATCH_FRAME: &str = "presence.own.watch";
/// Server frame: the answer to an own watch - `{ ok, devices: [deviceId] }`, the account's OTHER
/// devices online right now.
pub const OWN_SNAPSHOT_FRAME: &str = "presence.own.snapshot";
/// Server frame: one own device's edge - `{ deviceId, online, at }`.
pub const OWN_EDGE_FRAME: &str = "presence.own.edge";
/// The Redis channel of per-device edges, published by every gateway process.
pub const DEVICE_EDGE_CHANNEL: &str = "presence:device-edges";

/// How often the gateway re-asks the audience of every stored watch, whatever the client does. The
/// cadence of the client's own resync, so a watch outlives an audience change by one minute at most.
pub const WATCH_RECHECK_SECS: u64 = 60;

/// One connection's watch: where to send, whose watch it is, and whom it may be told about.
pub struct Watch {
    tx: mpsc::Sender<String>,
    /// The viewer the audience is asked for at every re-check.
    viewer: String,
    users: HashSet<String>,
    /// Set when the socket also asked to hear the edges of its own account's devices
    /// ([`begin_own_snapshot`]): the device id of THIS socket, so an edge is never echoed to the
    /// device it is about.
    own_device: Option<String>,
    /// A `presence.own.watch` of this socket is reading its snapshot now: a repeated frame is not
    /// served a second keyspace `SCAN` meanwhile (single-flight, [`begin_own_snapshot`]).
    own_snapshot_inflight: bool,
    /// Bumped whenever the audience re-check drops ids from this watch ([`restore_watch`] reads it).
    generation: u64,
}

/// Per connection (`conn_id`): its watch set. Dropped with the session (`AppState::remove_session`).
pub type WatchMap = Arc<Mutex<HashMap<u64, Watch>>>;

/// The hello frame: the gateway's declaration that it pushes presence on this socket.
pub fn hello_frame() -> String {
    serde_json::json!({ "type": HELLO_FRAME, "capabilities": [CAPABILITY] }).to_string()
}

/// The frame a watcher receives for one edge. `at` (absent only for an edge from a gateway older
/// than the stamp) lets the client ignore an edge older than the last it applied.
pub fn edge_frame(user_id: &str, online: bool, at: Option<i64>) -> String {
    let mut frame = serde_json::json!({ "type": EDGE_FRAME, "userId": user_id, "online": online });
    if let Some(at) = at {
        frame["at"] = at.into();
    }
    frame.to_string()
}

/// The snapshot frame: `asked` echoes the ids this answer is about, `users` holds only those the
/// viewer may see (an asked id absent from it is hidden, never "offline"); `ok: false` says the
/// gateway could not establish the audience or read Redis, so the client asks over HTTP this tick.
pub fn snapshot_frame(ok: bool, asked: &[String], users: &HashMap<String, bool>) -> String {
    serde_json::json!({ "type": SNAPSHOT_FRAME, "ok": ok, "asked": asked, "users": users })
        .to_string()
}

/// The pub/sub payload of an edge.
fn edge_payload(user_id: &str, online: bool, at: i64) -> String {
    serde_json::json!({ "userId": user_id, "online": online, "at": at }).to_string()
}

/// One edge as read off the channel.
#[derive(Debug, PartialEq)]
pub struct Edge {
    pub user: String,
    pub online: bool,
    /// The Redis-clock stamp ([`edge_clock`]); `None` from a gateway older than the stamp.
    pub at: Option<i64>,
}

/// Reads an edge payload; `None` (logged by the caller) for anything malformed.
pub fn parse_edge(payload: &str) -> Option<Edge> {
    let json: serde_json::Value = serde_json::from_str(payload).ok()?;
    let user = json.get("userId")?.as_str()?.to_lowercase();
    let online = json.get("online")?.as_bool()?;
    if user.is_empty() {
        return None;
    }
    let at = json.get("at").and_then(|v| v.as_i64());
    Some(Edge { user, online, at })
}

/// Locks the watch map. A poisoned lock (a panic while it was held) is recovered, never unwrapped:
/// the map is plain data, and an `unwrap` here would panic every later socket and the re-check loop.
fn lock(watches: &WatchMap) -> std::sync::MutexGuard<'_, HashMap<u64, Watch>> {
    watches.lock().unwrap_or_else(|poisoned| {
        tracing::error!("[presence-push] the watch map lock was poisoned - recovered");
        poisoned.into_inner()
    })
}

/// A watch the cap refuses: the union would pass [`MAX_PRESENCE_USERS`], which no audience question
/// may carry. Nothing was stored.
#[derive(Debug, PartialEq)]
pub struct WatchTooLarge;

/// What [`set_watch`] changed, so a frame whose snapshot then fails can be undone by [`restore_watch`].
pub struct WatchUndo {
    previous: Option<HashSet<String>>,
    generation: u64,
}

/// Sets `conn_id`'s watch set: replaces it, or (`add`) unites it with `users` - a client cuts a long
/// watchlist into frames under the 4 KiB inbound limit and sends the first as a replace, the rest as
/// adds. The caller has already reduced `users` to the visible ones of `viewer`.
///
/// THE STORED SET IS CAPPED at [`MAX_PRESENCE_USERS`]: a union that would cross it is REFUSED and
/// nothing is stored (the caller answers `ok:false`), so a set can never grow past what the audience
/// services accept in one question.
///
/// Returns the undo of this change ([`restore_watch`]), so a failed frame stores nothing.
pub fn set_watch(
    watches: &WatchMap,
    conn_id: u64,
    viewer: &str,
    tx: mpsc::Sender<String>,
    users: HashSet<String>,
    add: bool,
) -> Result<WatchUndo, WatchTooLarge> {
    let mut map = lock(watches);
    let current = map.get(&conn_id);
    let merged = if add {
        current
            .map(|w| w.users.union(&users).count())
            .unwrap_or(users.len())
    } else {
        users.len()
    };
    if merged > MAX_PRESENCE_USERS {
        tracing::warn!(
            "[presence-push] conn {} watch of {} users would pass the cap {} - refused, nothing stored",
            conn_id,
            merged,
            MAX_PRESENCE_USERS
        );
        return Err(WatchTooLarge);
    }
    let previous = current.map(|w| w.users.clone());
    let entry = map.entry(conn_id).or_insert_with(|| Watch {
        tx: tx.clone(),
        viewer: viewer.to_string(),
        users: HashSet::new(),
        own_device: None,
        own_snapshot_inflight: false,
        generation: 0,
    });
    if !add {
        entry.users.clear();
    }
    entry.users.extend(users);
    tracing::debug!(
        "[presence-push] conn {} now watches {} user(s) (add={})",
        conn_id,
        entry.users.len(),
        add
    );
    Ok(WatchUndo {
        previous,
        generation: entry.generation,
    })
}

/// Puts back what [`set_watch`] changed: the watch a failed frame must not have changed.
///
/// If the audience re-check dropped ids from this watch since (its `generation` moved), the previous
/// set can no longer be trusted whole, so the watch is dropped instead: the client's next resync
/// rebuilds it through the audience check.
pub fn restore_watch(watches: &WatchMap, conn_id: u64, undo: WatchUndo) {
    let mut map = lock(watches);
    match (undo.previous, map.get_mut(&conn_id)) {
        (Some(users), Some(entry)) if entry.generation == undo.generation => entry.users = users,
        (Some(_), Some(entry)) => {
            // The users are untrusted now, but a socket that also watches its own devices keeps
            // that half: dropping the whole entry would silence it until its next own watch.
            entry.users.clear();
            if entry.own_device.is_none() {
                map.remove(&conn_id);
            }
            tracing::debug!(
                "[presence-push] conn {} watch dropped instead of restored: the audience re-check ran meanwhile",
                conn_id
            );
            return;
        }
        (None, Some(entry)) if entry.own_device.is_some() => {
            // The frame created this entry, but the socket also asked for its own devices since.
            entry.users.clear();
        }
        (None, _) => {
            map.remove(&conn_id);
        }
        (Some(_), None) => {}
    }
    tracing::debug!(
        "[presence-push] conn {} watch restored after a failed frame",
        conn_id
    );
}

/// One viewer's re-check outcome: who, the ids asked, and the visible ones or why not.
type ViewerAnswer = (
    String,
    HashSet<String>,
    Result<HashSet<String>, crate::audience::AudienceError>,
);

/// The most viewers asked about at once in one re-check round.
const RECHECK_CONCURRENCY: usize = 8;

/// Re-asks the audience of every stored watch and drops the ids its viewer may no longer see.
/// Returns how many (connection, user) pairs were dropped.
///
/// THE SERVER ENFORCES THE AUDIENCE ITSELF: [`handle_watch`] checks it only when a frame arrives, so
/// a viewer removed from a community or banned, whose client stops re-watching, would otherwise be
/// told every edge of the people they can no longer see for the life of the socket. Called every
/// [`WATCH_RECHECK_SECS`] by [`spawn_watch_recheck`]; one question per viewer (cut in chunks of
/// [`MAX_PRESENCE_USERS`], the most the audience services accept), covering all that viewer's
/// connections, up to [`RECHECK_CONCURRENCY`] viewers at a time.
///
/// ONLY THE IDS SNAPSHOTTED AT THE START ARE JUDGED: an id a watch frame added while the question
/// was in flight was audience-checked when it arrived and is kept.
///
/// FAILS CLOSED PER VIEWER (charter principle 1, lead decision 2026-12-29): a viewer whose audience
/// cannot be established this round has their snapshotted ids dropped, so their next resync answers
/// `ok:false` and the client falls back to HTTP, which answers 503 during an outage rather than
/// leaking. One warn per round carries the count.
pub async fn recheck_watches(watches: &WatchMap, audience: &PresenceAudience) -> usize {
    use futures::stream::{self, StreamExt};
    let mut by_viewer: HashMap<String, HashSet<String>> = HashMap::new();
    for w in lock(watches).values() {
        by_viewer
            .entry(w.viewer.clone())
            .or_default()
            .extend(w.users.iter().cloned());
    }
    tracing::debug!(
        "[presence-push] re-checking the audience of {} viewer(s)",
        by_viewer.len()
    );
    let answers: Vec<ViewerAnswer> = stream::iter(by_viewer)
        .map(|(viewer, snapshot)| async move {
            let ids: Vec<String> = snapshot.iter().cloned().collect();
            let mut visible = HashSet::new();
            for chunk in ids.chunks(MAX_PRESENCE_USERS) {
                match audience.visible_to(&viewer, chunk).await {
                    Ok(v) => visible.extend(v),
                    Err(e) => return (viewer, snapshot, Err(e)),
                }
            }
            (viewer, snapshot, Ok(visible))
        })
        .buffer_unordered(RECHECK_CONCURRENCY)
        .collect()
        .await;
    let mut dropped = 0;
    let mut failed = 0;
    let mut first_error = String::new();
    for (viewer, snapshot, result) in answers {
        let visible = match result {
            Ok(v) => v,
            Err(e) => {
                failed += 1;
                if first_error.is_empty() {
                    first_error = e.to_string();
                }
                HashSet::new()
            }
        };
        let mut map = lock(watches);
        for w in map.values_mut().filter(|w| w.viewer == viewer) {
            let before = w.users.len();
            w.users
                .retain(|id| !snapshot.contains(id) || visible.contains(id));
            let removed = before - w.users.len();
            if removed > 0 {
                w.generation += 1;
                dropped += removed;
            }
        }
    }
    if failed > 0 {
        tracing::warn!(
            "[presence-push] the audience of {} viewer(s) could not be re-checked (first: {}) - their watches were dropped, they resync over HTTP",
            failed,
            first_error
        );
    }
    if dropped > 0 {
        // INFO: a viewer lost the right to see someone (or the audience could not be shown) and the
        // gateway acted on it - the one trace of a watch shrinking under a live socket.
        tracing::info!(
            "[presence-push] audience re-check dropped {} watched user(s) the viewer may no longer see",
            dropped
        );
    }
    dropped
}

/// Spawns the loop that runs [`recheck_watches`] every [`WATCH_RECHECK_SECS`], for the life of the
/// process. SUPERVISED: a round that panics is logged at error and the loop restarts, so the audience
/// enforcement never ends silently.
pub fn spawn_watch_recheck(state: Arc<AppState>) {
    tokio::spawn(async move {
        loop {
            let round_state = state.clone();
            let task = tokio::spawn(async move {
                let mut tick =
                    tokio::time::interval(tokio::time::Duration::from_secs(WATCH_RECHECK_SECS));
                // A slow round delays the next one instead of firing a burst to catch up.
                tick.set_missed_tick_behavior(tokio::time::MissedTickBehavior::Delay);
                // The first tick fires at once; nothing is stored yet, so skip it.
                tick.tick().await;
                loop {
                    tick.tick().await;
                    recheck_watches(
                        &round_state.presence_watches,
                        &round_state.presence_audience,
                    )
                    .await;
                }
            });
            match task.await {
                Err(e) => tracing::error!(
                    "[presence-push] the audience re-check loop died: {} - restarting",
                    e
                ),
                Ok(()) => return,
            }
        }
    });
}

/// Forgets a connection's watch (its session ended).
pub fn forget_watch(watches: &WatchMap, conn_id: u64) {
    if lock(watches).remove(&conn_id).is_some() {
        tracing::debug!("[presence-push] conn {} watch dropped", conn_id);
    }
}

/// Hands one edge to every local connection watching `user_id`; returns how many frames were queued.
///
/// A full or closed channel loses the frame for THAT socket and says so: the next watch it sends
/// (a minute at most) answers a snapshot, so a lost edge costs staleness, never a wrong state.
pub fn deliver_edge(watches: &WatchMap, user_id: &str, online: bool, at: Option<i64>) -> usize {
    let frame = edge_frame(user_id, online, at);
    let targets: Vec<(u64, mpsc::Sender<String>)> = lock(watches)
        .iter()
        .filter(|(_, w)| w.users.contains(user_id))
        .map(|(id, w)| (*id, w.tx.clone()))
        .collect();
    let mut queued = 0;
    for (conn_id, tx) in targets {
        if tx.try_send(frame.clone()).is_ok() {
            queued += 1;
        } else {
            tracing::warn!(
                "[presence-push] edge of a watched user not queued for conn {} (full or closed) - its next watch resyncs",
                conn_id
            );
        }
    }
    tracing::debug!(
        "[presence-push] edge online={} delivered to {} watcher(s)",
        online,
        queued
    );
    queued
}

/// The user half of a `"{userId}:{deviceId}"` connection key.
pub fn user_of_conn_key(conn_key: &str) -> Option<&str> {
    conn_key
        .split_once(':')
        .map(|(user, _)| user)
        .filter(|u| !u.is_empty())
}

/// The device half of a `"{userId}:{deviceId}"` connection key.
pub fn device_of_conn_key(conn_key: &str) -> Option<&str> {
    conn_key
        .split_once(':')
        .map(|(_, device)| device)
        .filter(|d| !d.is_empty())
}

/// The own-device edge frame a socket receives.
pub fn own_edge_frame(device_id: &str, online: bool, at: i64) -> String {
    serde_json::json!({ "type": OWN_EDGE_FRAME, "deviceId": device_id, "online": online, "at": at })
        .to_string()
}

/// The own-device snapshot frame; `ok: false` says the gateway could not read Redis, so the client
/// keeps the waiting it had and asks again at its next watch.
pub fn own_snapshot_frame(ok: bool, devices: &[String]) -> String {
    serde_json::json!({ "type": OWN_SNAPSHOT_FRAME, "ok": ok, "devices": devices }).to_string()
}

/// One per-device edge as read off [`DEVICE_EDGE_CHANNEL`].
#[derive(Debug, PartialEq)]
pub struct DeviceEdge {
    pub user: String,
    pub device: String,
    pub online: bool,
    pub at: i64,
}

/// Reads a device edge payload; `None` (logged by the caller) for anything malformed.
pub fn parse_device_edge(payload: &str) -> Option<DeviceEdge> {
    let json: serde_json::Value = serde_json::from_str(payload).ok()?;
    let user = json.get("userId")?.as_str()?.to_lowercase();
    let device = json.get("deviceId")?.as_str()?.to_string();
    let online = json.get("online")?.as_bool()?;
    let at = json.get("at")?.as_i64()?;
    if user.is_empty() || device.is_empty() {
        return None;
    }
    Some(DeviceEdge {
        user,
        device,
        online,
        at,
    })
}

/// Marks `conn_id` (the socket of `device_id`) as wanting its own account's device edges, creating an
/// empty watch when the socket watches nobody else. `viewer` is the authenticated account of the
/// socket. Returns `true` when the caller should read and send the snapshot, `false` when one is
/// already being read for this socket (SINGLE-FLIGHT: a client repeating the frame cannot stack
/// keyspace scans; the running one answers and edges keep flowing). The caller ends it with
/// [`end_own_snapshot`].
pub fn begin_own_snapshot(
    watches: &WatchMap,
    conn_id: u64,
    viewer: &str,
    device_id: &str,
    tx: mpsc::Sender<String>,
) -> bool {
    let mut map = lock(watches);
    let entry = map.entry(conn_id).or_insert_with(|| Watch {
        tx,
        viewer: viewer.to_string(),
        users: HashSet::new(),
        own_device: None,
        own_snapshot_inflight: false,
        generation: 0,
    });
    entry.own_device = Some(device_id.to_string());
    if entry.own_snapshot_inflight {
        tracing::debug!(
            "[presence-push] conn {} own watch repeated while its snapshot is being read - coalesced",
            conn_id
        );
        return false;
    }
    entry.own_snapshot_inflight = true;
    tracing::debug!(
        "[presence-push] conn {} of {} now hears its own devices' edges",
        conn_id,
        viewer
    );
    true
}

/// Ends the snapshot read [`begin_own_snapshot`] started, so the next own watch is served again.
pub fn end_own_snapshot(watches: &WatchMap, conn_id: u64) {
    if let Some(entry) = lock(watches).get_mut(&conn_id) {
        entry.own_snapshot_inflight = false;
    }
}

/// Hands one device edge to every local socket of the SAME account that asked for them
/// ([`begin_own_snapshot`]) - never to anyone else - and returns how many frames were queued. The
/// socket of the device the edge is about is not told about itself.
pub fn deliver_own_device_edge(watches: &WatchMap, edge: &DeviceEdge) -> usize {
    let frame = own_edge_frame(&edge.device, edge.online, edge.at);
    let targets: Vec<(u64, mpsc::Sender<String>)> = lock(watches)
        .iter()
        .filter(|(_, w)| {
            w.own_device.as_deref().is_some_and(|d| d != edge.device)
                && w.viewer.eq_ignore_ascii_case(&edge.user)
        })
        .map(|(id, w)| (*id, w.tx.clone()))
        .collect();
    let mut queued = 0;
    for (conn_id, tx) in targets {
        if tx.try_send(frame.clone()).is_ok() {
            queued += 1;
        } else {
            tracing::warn!(
                "[presence-push] own-device edge not queued for conn {} (full or closed) - its next own watch resyncs",
                conn_id
            );
        }
    }
    tracing::debug!(
        "[presence-push] own-device edge online={} delivered to {} socket(s)",
        edge.online,
        queued
    );
    queued
}

/// The devices of `user_id` holding a presence key, read with `SCAN` (never `KEYS`).
pub async fn online_devices_of(
    con: &mut redis::aio::MultiplexedConnection,
    user_id: &str,
) -> redis::RedisResult<Vec<String>> {
    let prefix = format!("user:online:{}:", user_id);
    let pattern = format!("{}*", prefix);
    let mut cursor: u64 = 0;
    let mut devices = HashSet::new();
    loop {
        let (next, keys): (u64, Vec<String>) = redis::cmd("SCAN")
            .arg(cursor)
            .arg("MATCH")
            .arg(&pattern)
            .arg("COUNT")
            .arg(100u64)
            .query_async(con)
            .await?;
        for key in keys {
            if let Some(device) = key.strip_prefix(&prefix).filter(|d| !d.is_empty()) {
                devices.insert(device.to_string());
            }
        }
        cursor = next;
        if cursor == 0 {
            let mut list: Vec<String> = devices.into_iter().collect();
            list.sort();
            return Ok(list);
        }
    }
}

/// Publishes one device edge stamped `at`. A failure is logged and costs staleness only: the
/// waiting client resyncs at its next own watch.
pub async fn publish_device_edge(
    con: &mut redis::aio::MultiplexedConnection,
    user_id: &str,
    device_id: &str,
    online: bool,
    at: i64,
) {
    let payload = serde_json::json!({
        "userId": user_id, "deviceId": device_id, "online": online, "at": at
    })
    .to_string();
    match redis::cmd("PUBLISH")
        .arg(DEVICE_EDGE_CHANNEL)
        .arg(payload)
        .query_async::<i64>(con)
        .await
    {
        Ok(_) => tracing::debug!(
            "[presence-push] device edge published: {}:{} online={}",
            user_id,
            device_id,
            online
        ),
        Err(e) => tracing::warn!(
            "[presence-push] device edge of {}:{} (online={}) not published: {} - the account's sockets resync on their next own watch",
            user_id,
            device_id,
            online,
            e
        ),
    }
}

/// After a device's presence write: its ONLINE device edge (repeats are harmless - a client treats
/// an edge as "this device is up" and is idempotent).
pub async fn publish_device_online(con: &mut redis::aio::MultiplexedConnection, conn_key: &str) {
    let (Some(user), Some(device)) = (user_of_conn_key(conn_key), device_of_conn_key(conn_key))
    else {
        tracing::warn!(
            "[presence-push] conn key without both halves - no device edge: {}",
            conn_key
        );
        return;
    };
    if let Some(at) = edge_clock(con).await {
        publish_device_edge(con, user, device, true, at).await;
    }
}

/// After a session left: the OFFLINE device edge when the device holds no presence key any more (a
/// sibling tab keeps it). The stamp is taken BEFORE the read, as for the user edge.
pub async fn publish_device_offline_if_gone(
    con: &mut redis::aio::MultiplexedConnection,
    conn_key: &str,
) {
    let (Some(user), Some(device)) = (user_of_conn_key(conn_key), device_of_conn_key(conn_key))
    else {
        tracing::warn!(
            "[presence-push] conn key without both halves - no device edge: {}",
            conn_key
        );
        return;
    };
    let Some(at) = edge_clock(con).await else {
        return;
    };
    match redis::cmd("EXISTS")
        .arg(format!("user:online:{}", conn_key))
        .query_async::<i64>(con)
        .await
    {
        Ok(0) => publish_device_edge(con, user, device, false, at).await,
        Ok(_) => tracing::debug!(
            "[presence-push] {}:{} still holds a session - no device edge",
            user,
            device
        ),
        Err(e) => tracing::warn!(
            "[presence-push] could not tell whether {}:{} is still online: {} - no device edge",
            user,
            device,
            e
        ),
    }
}

/// Answers one `presence.own.watch` frame of `viewer`'s device `device_id` on `conn_id`: registers
/// the socket for the account's device edges, then answers the OTHER devices online now.
///
/// THE WATCH IS SET BEFORE THE SNAPSHOT IS READ, as for [`handle_watch`]: an edge landing between
/// the two reaches the socket instead of falling in the gap. No audience is asked: only the
/// authenticated account's own devices are ever named.
pub async fn handle_own_watch(
    state: &AppState,
    tx: &mpsc::Sender<String>,
    conn_id: u64,
    viewer: &str,
    device_id: &str,
) {
    tracing::debug!(
        "[presence-push] {}:{} watches its own devices",
        viewer,
        device_id
    );
    if !begin_own_snapshot(
        &state.presence_watches,
        conn_id,
        viewer,
        device_id,
        tx.clone(),
    ) {
        return;
    }
    send_own_snapshot(state, tx, conn_id, viewer, device_id).await;
    end_own_snapshot(&state.presence_watches, conn_id);
}

/// Reads the devices of `viewer` online now and answers the OTHER ones on `tx`.
async fn send_own_snapshot(
    state: &AppState,
    tx: &mpsc::Sender<String>,
    conn_id: u64,
    viewer: &str,
    device_id: &str,
) {
    let mut con = match state.redis_client.get_multiplexed_async_connection().await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!(
                "[presence-push] Redis unavailable for {} own watch: {}",
                viewer,
                e
            );
            let _ = tx.try_send(own_snapshot_frame(false, &[]));
            return;
        }
    };
    match online_devices_of(&mut con, viewer).await {
        Ok(devices) => {
            let others: Vec<String> = devices.into_iter().filter(|d| d != device_id).collect();
            if tx.try_send(own_snapshot_frame(true, &others)).is_err() {
                tracing::warn!(
                    "[presence-push] own snapshot not queued for conn {} (full or closed)",
                    conn_id
                );
            }
        }
        Err(e) => {
            tracing::warn!(
                "[presence-push] SCAN failed for {} own devices: {} - answering ok:false",
                viewer,
                e
            );
            let _ = tx.try_send(own_snapshot_frame(false, &[]));
        }
    }
}

/// Whether any device of `user_id` holds a presence key (`SCAN`, never `KEYS`).
pub async fn user_is_online(
    con: &mut redis::aio::MultiplexedConnection,
    user_id: &str,
) -> redis::RedisResult<bool> {
    let pattern = format!("user:online:{}:*", user_id);
    let mut cursor: u64 = 0;
    loop {
        let (next, keys): (u64, Vec<String>) = redis::cmd("SCAN")
            .arg(cursor)
            .arg("MATCH")
            .arg(&pattern)
            .arg("COUNT")
            .arg(100u64)
            .query_async(con)
            .await?;
        if !keys.is_empty() {
            return Ok(true);
        }
        cursor = next;
        if cursor == 0 {
            return Ok(false);
        }
    }
}

/// Whether the edge reads as an "online" edge: the user had no device online before this one wrote.
/// Pure so the decision is asserted without Redis.
pub fn is_online_edge(was_online: bool) -> bool {
    !was_online
}

/// Whether the edge reads as an "offline" edge: after a device left, no device of the user is left.
pub fn is_offline_edge(still_online: bool) -> bool {
    !still_online
}

/// The stamp of an edge: the Redis server's clock in microseconds, so every gateway process reads
/// the same clock and a greater stamp is a later reading.
///
/// THE ORDER OF THE TWO EDGES OF ONE USER IS DECIDED AT THE CAUSE, not healed afterwards. An online
/// edge takes its stamp AFTER its presence write, an offline edge BEFORE its `SCAN`: so an offline
/// edge decided on an empty `SCAN` and published late, after the user came back, carries a stamp
/// lower than the online edge that overtook it, and the client drops it. `None` (Redis refused the
/// clock) means the edge is not published, said at warn: the watchers' next watch resyncs.
pub async fn edge_clock(con: &mut redis::aio::MultiplexedConnection) -> Option<i64> {
    match redis::cmd("TIME").query_async::<(i64, i64)>(con).await {
        Ok((secs, micros)) => Some(secs * 1_000_000 + micros),
        Err(e) => {
            tracing::warn!(
                "[presence-push] could not read the Redis clock: {} - no edge, watchers resync on their next watch",
                e
            );
            None
        }
    }
}

/// After a device's presence write: publishes the ONLINE edge when it was the user's first device
/// (`was_online` is what the caller read BEFORE the write). The stamp is taken here, after the write.
pub async fn publish_online_edge(
    con: &mut redis::aio::MultiplexedConnection,
    user_id: &str,
    was_online: bool,
) {
    if !is_online_edge(was_online) {
        return;
    }
    if let Some(at) = edge_clock(con).await {
        publish_edge(con, user_id, true, at).await;
    }
}

/// Publishes one edge stamped `at`. A failure is logged and costs staleness only (the client's
/// minute watch).
pub async fn publish_edge(
    con: &mut redis::aio::MultiplexedConnection,
    user_id: &str,
    online: bool,
    at: i64,
) {
    match redis::cmd("PUBLISH")
        .arg(EDGE_CHANNEL)
        .arg(edge_payload(user_id, online, at))
        .query_async::<i64>(con)
        .await
    {
        // DEBUG: one line per presence change of every user is the gateway's busiest INFO line, and
        // a delivery that went wrong is already a warn on the receiving side.
        Ok(_) => tracing::debug!(
            "[presence-push] edge published: {} online={} at={}",
            user_id,
            online,
            at
        ),
        Err(e) => tracing::warn!(
            "[presence-push] edge of {} (online={}) not published: {} - watchers resync on their next watch",
            user_id,
            online,
            e
        ),
    }
}

/// After a device's session left: publishes the OFFLINE edge when the user has no device left.
/// A device leaving while another stays is no edge. Called from `addressing::leave_session`, so
/// every path that retires a session is covered.
pub async fn publish_offline_edge_if_none(
    con: &mut redis::aio::MultiplexedConnection,
    conn_key: &str,
) {
    let Some(user) = user_of_conn_key(conn_key) else {
        tracing::warn!(
            "[presence-push] conn key without a user half - no edge: {}",
            conn_key
        );
        return;
    };
    // The stamp BEFORE the SCAN (see `edge_clock`).
    let Some(at) = edge_clock(con).await else {
        return;
    };
    match user_is_online(con, user).await {
        Ok(still) if is_offline_edge(still) => publish_edge(con, user, false, at).await,
        Ok(_) => tracing::debug!(
            "[presence-push] {} still has a device online - no edge",
            user
        ),
        Err(e) => tracing::warn!(
            "[presence-push] could not tell whether {} is still online: {} - no edge",
            user,
            e
        ),
    }
}

/// Answers one `presence.watch` frame of `viewer` on `conn_id`.
///
/// The ids are capped like the poll ([`MAX_PRESENCE_USERS`], more is refused and logged), reduced to
/// the viewer's audience through the SAME `visible_to` the poll asks, stored as the watch set, and
/// answered with a snapshot read from Redis. Any failure answers `ok:false` and stores nothing new:
/// the client then asks over HTTP this tick, so push never makes presence less available.
pub async fn handle_watch(
    state: &AppState,
    tx: &mpsc::Sender<String>,
    conn_id: u64,
    viewer: &str,
    json: &serde_json::Value,
) {
    let asked: Vec<String> = json
        .get("users")
        .and_then(|v| v.as_array())
        .map(|a| {
            let mut seen = HashSet::new();
            a.iter()
                .filter_map(|v| v.as_str())
                .map(|s| s.trim().to_lowercase())
                .filter(|s| !s.is_empty() && seen.insert(s.clone()))
                .collect()
        })
        .unwrap_or_default();
    let add = json.get("add").and_then(|v| v.as_bool()).unwrap_or(false);
    // A refused or failed watch answers a snapshot that is about nobody.
    let no_ids: Vec<String> = Vec::new();
    tracing::debug!(
        "[presence-push] {} watches {} user(s) (add={})",
        viewer,
        asked.len(),
        add
    );
    if asked.len() > MAX_PRESENCE_USERS {
        tracing::warn!(
            "[presence-push] {} watched {} users (max {}) - refused, the client polls",
            viewer,
            asked.len(),
            MAX_PRESENCE_USERS
        );
        let _ = tx.try_send(snapshot_frame(false, &no_ids, &HashMap::new()));
        return;
    }
    let visible = match state.presence_audience.visible_to(viewer, &asked).await {
        Ok(v) => v,
        Err(e) => {
            tracing::warn!(
                "[presence-push] audience unavailable for {} - answering ok:false: {}",
                viewer,
                e
            );
            let _ = tx.try_send(snapshot_frame(false, &no_ids, &HashMap::new()));
            return;
        }
    };
    // The snapshot echoes what was ASKED (an asked id absent from `users` is hidden); only the
    // visible ids are watched and read.
    let asked_ids = asked.clone();
    let visible_ids: Vec<String> = asked
        .into_iter()
        .filter(|id| visible.contains(id))
        .collect();
    let mut con = match state.redis_client.get_multiplexed_async_connection().await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("[presence-push] Redis unavailable for {}: {}", viewer, e);
            let _ = tx.try_send(snapshot_frame(false, &no_ids, &HashMap::new()));
            return;
        }
    };
    // THE WATCH IS SET BEFORE THE SNAPSHOT IS READ: an edge landing between the two reaches the
    // watcher (and may repeat what the snapshot says), instead of falling in the gap. If the read
    // then fails, the previous watch is PUT BACK: a frame answered ok:false stores nothing.
    let undo = match set_watch(
        &state.presence_watches,
        conn_id,
        viewer,
        tx.clone(),
        visible_ids.iter().cloned().collect(),
        add,
    ) {
        Ok(undo) => undo,
        Err(WatchTooLarge) => {
            let _ = tx.try_send(snapshot_frame(false, &no_ids, &HashMap::new()));
            return;
        }
    };
    let mut users = HashMap::new();
    for id in visible_ids {
        match user_is_online(&mut con, &id).await {
            Ok(online) => {
                users.insert(id, online);
            }
            Err(e) => {
                tracing::warn!(
                    "[presence-push] SCAN failed for {}: {} - answering ok:false",
                    id,
                    e
                );
                restore_watch(&state.presence_watches, conn_id, undo);
                let _ = tx.try_send(snapshot_frame(false, &no_ids, &HashMap::new()));
                return;
            }
        }
    }
    if tx
        .try_send(snapshot_frame(true, &asked_ids, &users))
        .is_err()
    {
        tracing::warn!(
            "[presence-push] snapshot for {} not queued (full or closed)",
            viewer
        );
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn watchers() -> (WatchMap, mpsc::Receiver<String>, mpsc::Receiver<String>) {
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx1, rx1) = mpsc::channel(4);
        let (tx2, rx2) = mpsc::channel(4);
        let _ = set_watch(
            &map,
            1,
            "alice",
            tx1,
            ["bob".to_string()].into_iter().collect(),
            false,
        );
        let _ = set_watch(
            &map,
            2,
            "dave",
            tx2,
            ["carol".to_string()].into_iter().collect(),
            false,
        );
        (map, rx1, rx2)
    }

    #[test]
    fn an_edge_reaches_only_the_connections_watching_that_user() {
        let (map, mut rx1, mut rx2) = watchers();
        assert_eq!(deliver_edge(&map, "bob", true, Some(5)), 1);
        let frame: serde_json::Value = serde_json::from_str(&rx1.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], EDGE_FRAME);
        assert_eq!(frame["userId"], "bob");
        assert_eq!(frame["online"], true);
        assert_eq!(frame["at"], 5);
        assert!(
            rx2.try_recv().is_err(),
            "carol's watcher must hear nothing about bob"
        );
    }

    #[test]
    fn a_forgotten_connection_hears_no_edge() {
        let (map, mut rx1, _rx2) = watchers();
        forget_watch(&map, 1);
        assert_eq!(deliver_edge(&map, "bob", false, Some(5)), 0);
        assert!(rx1.try_recv().is_err());
    }

    #[test]
    fn a_full_channel_loses_the_frame_without_blocking() {
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(1);
        tx.try_send("queued".into()).unwrap();
        let _ = set_watch(
            &map,
            1,
            "alice",
            tx,
            ["bob".to_string()].into_iter().collect(),
            false,
        );
        assert_eq!(deliver_edge(&map, "bob", true, Some(5)), 0);
    }

    #[test]
    fn an_edge_exists_only_when_the_user_changes_state_not_the_device() {
        assert!(is_online_edge(false), "first device online is an edge");
        assert!(!is_online_edge(true), "a second device is no edge");
        assert!(is_offline_edge(false), "last device gone is an edge");
        assert!(
            !is_offline_edge(true),
            "a device leaving while another stays is no edge"
        );
    }

    #[test]
    fn the_payload_round_trips_and_malformed_ones_are_refused() {
        assert_eq!(
            parse_edge(&edge_payload("Bob", true, 42)),
            Some(Edge {
                user: "bob".into(),
                online: true,
                at: Some(42)
            })
        );
        // An edge from a gateway older than the stamp still parses, with no stamp.
        assert_eq!(
            parse_edge(r#"{"userId":"bob","online":false}"#),
            Some(Edge {
                user: "bob".into(),
                online: false,
                at: None
            })
        );
        assert!(!edge_frame("bob", true, None).contains("\"at\""));
        assert_eq!(parse_edge("not json"), None);
        assert_eq!(parse_edge(r#"{"userId":"","online":true}"#), None);
        assert_eq!(parse_edge(r#"{"userId":"bob"}"#), None);
    }

    #[test]
    fn the_user_half_of_a_connection_key() {
        assert_eq!(user_of_conn_key("alice:phone"), Some("alice"));
        assert_eq!(user_of_conn_key(":phone"), None);
        assert_eq!(user_of_conn_key("alice"), None);
    }

    #[test]
    fn a_device_edge_round_trips_and_a_malformed_one_is_refused() {
        let payload = r#"{"userId":"Alice","deviceId":"phone","online":true,"at":7}"#;
        assert_eq!(
            parse_device_edge(payload),
            Some(DeviceEdge {
                user: "alice".into(),
                device: "phone".into(),
                online: true,
                at: 7
            })
        );
        assert_eq!(
            parse_device_edge(r#"{"userId":"a","online":true,"at":1}"#),
            None
        );
        assert_eq!(
            parse_device_edge(r#"{"userId":"a","deviceId":"","online":true,"at":1}"#),
            None
        );
        assert_eq!(parse_device_edge("nope"), None);
        assert_eq!(device_of_conn_key("alice:phone"), Some("phone"));
        assert_eq!(device_of_conn_key("alice:"), None);
    }

    #[test]
    fn an_own_device_edge_reaches_only_the_sockets_of_that_account_that_asked() {
        let watches: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx_a, mut rx_a) = mpsc::channel(4);
        let (tx_b, mut rx_b) = mpsc::channel(4);
        let (tx_c, mut rx_c) = mpsc::channel(4);
        begin_own_snapshot(&watches, 1, "alice", "phone", tx_a);
        // Another account asking for the same frames must not hear alice's devices.
        begin_own_snapshot(&watches, 2, "bob", "phone", tx_b);
        // A socket of alice that never asked (an older client) hears nothing.
        set_watch(&watches, 3, "alice", tx_c, HashSet::new(), false).unwrap();
        let edge = DeviceEdge {
            user: "alice".into(),
            device: "tablet".into(),
            online: true,
            at: 9,
        };

        assert_eq!(deliver_own_device_edge(&watches, &edge), 1);

        let frame: serde_json::Value = serde_json::from_str(&rx_a.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], OWN_EDGE_FRAME);
        assert_eq!(frame["deviceId"], "tablet");
        assert_eq!(frame["online"], true);
        assert!(rx_b.try_recv().is_err());
        assert!(rx_c.try_recv().is_err());
    }

    #[tokio::test]
    async fn an_own_watch_the_gateway_cannot_serve_answers_ok_false_and_still_listens() {
        let state = state_seeing(&[]).await;
        let (tx, mut rx) = mpsc::channel(4);

        handle_own_watch(&state, &tx, 5, "alice", "phone").await;

        let snap: serde_json::Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(snap["type"], OWN_SNAPSHOT_FRAME);
        assert_eq!(snap["ok"], false);
        // Registered before the read, so an edge arriving meanwhile is not lost.
        assert_eq!(
            state
                .presence_watches
                .lock()
                .unwrap()
                .get(&5)
                .unwrap()
                .own_device
                .as_deref(),
            Some("phone")
        );
        // The failed read ended its flight: the next own watch is served again.
        assert!(begin_own_snapshot(
            &state.presence_watches,
            5,
            "alice",
            "phone",
            tx
        ));
    }

    #[test]
    fn a_repeated_own_watch_is_single_flight_until_its_snapshot_ends() {
        let watches: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        assert!(begin_own_snapshot(
            &watches,
            1,
            "alice",
            "phone",
            tx.clone()
        ));
        // The same socket repeating the frame while the scan runs is coalesced, never stacked.
        assert!(!begin_own_snapshot(
            &watches,
            1,
            "alice",
            "phone",
            tx.clone()
        ));
        assert!(!begin_own_snapshot(
            &watches,
            1,
            "alice",
            "phone",
            tx.clone()
        ));
        end_own_snapshot(&watches, 1);
        assert!(begin_own_snapshot(&watches, 1, "alice", "phone", tx));
    }

    #[test]
    fn an_own_device_edge_is_not_echoed_to_the_device_it_is_about() {
        let watches: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx_phone, mut rx_phone) = mpsc::channel(4);
        let (tx_tablet, mut rx_tablet) = mpsc::channel(4);
        begin_own_snapshot(&watches, 1, "alice", "phone", tx_phone);
        begin_own_snapshot(&watches, 2, "alice", "tablet", tx_tablet);
        let edge = DeviceEdge {
            user: "alice".into(),
            device: "tablet".into(),
            online: true,
            at: 3,
        };
        assert_eq!(deliver_own_device_edge(&watches, &edge), 1);
        assert!(rx_phone.try_recv().is_ok());
        assert!(rx_tablet.try_recv().is_err());
    }

    #[test]
    fn a_restored_watch_keeps_the_own_device_half() {
        let watches: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        let undo = set_watch(
            &watches,
            1,
            "alice",
            tx.clone(),
            HashSet::from(["bob".to_string()]),
            false,
        )
        .unwrap();
        begin_own_snapshot(&watches, 1, "alice", "phone", tx);
        // The frame failed: its watch is undone, the own-device half must survive.
        restore_watch(&watches, 1, undo);
        let map = watches.lock().unwrap();
        let entry = map.get(&1).expect("the own watch must survive the restore");
        assert_eq!(entry.own_device.as_deref(), Some("phone"));
        assert!(entry.users.is_empty());
    }

    #[test]
    fn the_hello_names_the_capability() {
        let hello: serde_json::Value = serde_json::from_str(&hello_frame()).unwrap();
        assert_eq!(hello["type"], HELLO_FRAME);
        assert_eq!(hello["capabilities"][0], CAPABILITY);
    }

    const SECRET: &str = "internal-secret-for-tests";

    /// A state whose Redis is unreachable on purpose (`Client::open` does not connect) and whose
    /// audience is a fake that shares a conversation with `friends`.
    async fn state_seeing(friends: &[&str]) -> AppState {
        use crate::audience::PresenceAudience;
        use crate::audience::tests_support::{FakeServices, spawn_fake_services};
        let base = spawn_fake_services(FakeServices::new(SECRET, friends, &[])).await;
        AppState::new(
            redis::Client::open("redis://127.0.0.1:1/").unwrap(),
            crate::state::DerivedSecrets::for_tests("test-secret"),
            crate::access_token::AccessKeys::legacy_for_tests("test-secret"),
            PresenceAudience::new(base.clone(), base, SECRET.to_string()),
        )
    }

    async fn watch_answer(state: &AppState, body: serde_json::Value) -> serde_json::Value {
        let (tx, mut rx) = mpsc::channel(4);
        handle_watch(state, &tx, 9, "alice", &body).await;
        serde_json::from_str(&rx.try_recv().expect("a snapshot is always answered")).unwrap()
    }

    #[tokio::test]
    async fn a_watch_the_gateway_cannot_serve_answers_ok_false_and_stores_nothing() {
        let state = state_seeing(&["bob"]).await;
        // The audience says bob is visible, Redis is down: the client must ask over HTTP.
        let snap = watch_answer(
            &state,
            serde_json::json!({ "type": WATCH_FRAME, "users": ["bob"] }),
        )
        .await;
        assert_eq!(snap["type"], SNAPSHOT_FRAME);
        assert_eq!(snap["ok"], false);
        assert!(state.presence_watches.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn a_watch_past_the_poll_cap_is_refused_like_the_poll() {
        let state = state_seeing(&[]).await;
        let users: Vec<String> = (0..=MAX_PRESENCE_USERS).map(|i| format!("u{i}")).collect();
        let snap = watch_answer(&state, serde_json::json!({ "users": users })).await;
        assert_eq!(snap["ok"], false);
        assert!(state.presence_watches.lock().unwrap().is_empty());
    }

    #[tokio::test]
    async fn an_audience_that_cannot_be_established_answers_ok_false() {
        // An empty internal secret fails closed for any id that is not the viewer.
        use crate::audience::PresenceAudience;
        let state = AppState::new(
            redis::Client::open("redis://127.0.0.1:1/").unwrap(),
            crate::state::DerivedSecrets::for_tests("test-secret"),
            crate::access_token::AccessKeys::legacy_for_tests("test-secret"),
            PresenceAudience::new(String::new(), String::new(), String::new()),
        );
        let snap = watch_answer(&state, serde_json::json!({ "users": ["bob"] })).await;
        assert_eq!(snap["ok"], false);
    }

    #[test]
    fn an_add_unites_and_a_replace_replaces_the_watch_set() {
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        let set = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        let _ = set_watch(&map, 1, "v", tx.clone(), set(&["a", "b"]), false);
        let _ = set_watch(&map, 1, "v", tx.clone(), set(&["c"]), true);
        assert_eq!(map.lock().unwrap()[&1].users, set(&["a", "b", "c"]));
        let _ = set_watch(&map, 1, "v", tx, set(&["d"]), false);
        assert_eq!(map.lock().unwrap()[&1].users, set(&["d"]));
    }

    #[test]
    fn a_restored_watch_is_exactly_what_it_was_before_the_failed_frame() {
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        let set = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        let first = set_watch(&map, 1, "v", tx.clone(), set(&["a"]), false).unwrap();
        let before = set_watch(&map, 1, "v", tx, set(&["b"]), false).unwrap();
        restore_watch(&map, 1, before);
        assert_eq!(map.lock().unwrap()[&1].users, set(&["a"]));
        restore_watch(&map, 1, first);
        assert!(
            map.lock().unwrap().is_empty(),
            "no previous watch: none left"
        );
    }

    #[tokio::test]
    async fn a_watch_whose_audience_shrank_is_dropped_by_the_server_with_no_client_frame() {
        use crate::audience::PresenceAudience;
        use crate::audience::tests_support::{FakeServices, spawn_fake_services};
        let audience_with = |friends: &'static [&'static str]| async move {
            let base = spawn_fake_services(FakeServices::new(SECRET, friends, &[])).await;
            PresenceAudience::new(base.clone(), base, SECRET.to_string())
        };
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, mut rx) = mpsc::channel(4);
        let set = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        let _ = set_watch(&map, 1, "alice", tx, set(&["bob", "carol"]), false);

        // Still shared with both: nothing is dropped, and the edge flows.
        let both = audience_with(&["bob", "carol"]).await;
        assert_eq!(recheck_watches(&map, &both).await, 0);
        assert_eq!(deliver_edge(&map, "bob", true, Some(1)), 1);
        rx.try_recv().unwrap();

        // alice and bob no longer share anything: no frame arrived from alice's client.
        let only_carol = audience_with(&["carol"]).await;
        assert_eq!(recheck_watches(&map, &only_carol).await, 1);
        assert_eq!(map.lock().unwrap()[&1].users, set(&["carol"]));
        assert_eq!(deliver_edge(&map, "bob", false, Some(2)), 0);
        assert!(
            rx.try_recv().is_err(),
            "a hidden user's edge must not reach alice"
        );
        assert_eq!(deliver_edge(&map, "carol", true, Some(3)), 1);
    }

    #[tokio::test]
    async fn a_recheck_that_cannot_establish_the_audience_fails_closed_for_that_viewer() {
        use crate::audience::PresenceAudience;
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        let _ = set_watch(
            &map,
            1,
            "alice",
            tx.clone(),
            ["bob".to_string()].into_iter().collect(),
            false,
        );
        // dave only watches himself: no question is asked for him, so he is unaffected.
        let _ = set_watch(
            &map,
            2,
            "dave",
            tx,
            ["dave".to_string()].into_iter().collect(),
            false,
        );
        let unconfigured = PresenceAudience::new(String::new(), String::new(), String::new());
        assert_eq!(recheck_watches(&map, &unconfigured).await, 1);
        assert!(map.lock().unwrap()[&1].users.is_empty());
        assert!(map.lock().unwrap()[&2].users.contains("dave"));
    }

    #[tokio::test]
    async fn a_viewer_with_more_than_the_audience_cap_is_asked_in_chunks_not_refused() {
        use crate::audience::PresenceAudience;
        use crate::audience::tests_support::{FakeServices, spawn_fake_services};
        let base = spawn_fake_services(FakeServices::new(SECRET, &["u1400"], &[])).await;
        let audience = PresenceAudience::new(base.clone(), base, SECRET.to_string());
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        // Inserted past the cap on purpose (several connections of one viewer add up).
        {
            let mut m = map.lock().unwrap();
            for conn in 0..2u64 {
                m.insert(
                    conn,
                    Watch {
                        tx: tx.clone(),
                        viewer: "alice".into(),
                        users: (conn * 750..conn * 750 + 750)
                            .map(|i| format!("u{i}"))
                            .collect(),
                        own_device: None,
                        own_snapshot_inflight: false,
                        generation: 0,
                    },
                );
            }
        }
        let dropped = recheck_watches(&map, &audience).await;
        assert_eq!(dropped, 1500 - 1, "every id but the visible one is dropped");
        assert!(map.lock().unwrap()[&1].users.contains("u1400"));
    }

    #[test]
    fn a_watch_that_would_pass_the_cap_is_refused_and_stores_nothing() {
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        let ids = |r: std::ops::Range<usize>| r.map(|i| format!("u{i}")).collect::<HashSet<_>>();
        let _ = set_watch(&map, 1, "v", tx.clone(), ids(0..MAX_PRESENCE_USERS), false).unwrap();
        let refused = set_watch(
            &map,
            1,
            "v",
            tx.clone(),
            ids(MAX_PRESENCE_USERS..MAX_PRESENCE_USERS + 1),
            true,
        );
        assert!(refused.is_err());
        assert_eq!(map.lock().unwrap()[&1].users.len(), MAX_PRESENCE_USERS);
        // A replace of the same size is fine, a union with ids already held is too.
        assert!(set_watch(&map, 1, "v", tx, ids(0..5), true).is_ok());
    }

    #[tokio::test]
    async fn an_id_added_while_the_recheck_was_in_flight_is_kept_and_a_restore_after_a_drop_forgets_the_watch()
     {
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(4);
        let set = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        let _ = set_watch(&map, 1, "alice", tx.clone(), set(&["bob"]), false).unwrap();
        // A frame replaces the set; the re-check (snapshot {bob}) then judges bob hidden.
        let undo = set_watch(&map, 1, "alice", tx.clone(), set(&["carol"]), true).unwrap();
        {
            let mut m = map.lock().unwrap();
            let w = m.get_mut(&1).unwrap();
            let snapshot = set(&["bob"]);
            let visible: HashSet<String> = HashSet::new();
            w.users
                .retain(|id| !snapshot.contains(id) || visible.contains(id));
            w.generation += 1;
            assert_eq!(w.users, set(&["carol"]), "the id added meanwhile survives");
        }
        restore_watch(&map, 1, undo);
        assert!(!map.lock().unwrap().contains_key(&1));
    }

    /// A Redis that accepts connections, answers the setup, and refuses the `SCAN`, so the watch gets
    /// past the connection and fails at the `SCAN`.
    async fn redis_failing_every_command() -> String {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let addr = listener.local_addr().unwrap();
        tokio::spawn(async move {
            loop {
                let Ok((mut sock, _)) = listener.accept().await else {
                    return;
                };
                tokio::spawn(async move {
                    let mut buf = [0u8; 1024];
                    while let Ok(n) = sock.read(&mut buf).await {
                        if n == 0 {
                            return;
                        }
                        // One reply per command (the connection setup pipelines a few): only
                        // the SCAN is refused.
                        let text = String::from_utf8_lossy(&buf[..n]).to_string();
                        let mut reply = String::new();
                        for part in text.split("\r\n*").filter(|p| !p.trim().is_empty()) {
                            reply.push_str(if part.contains("SCAN") {
                                "-ERR scan refused\r\n"
                            } else {
                                "+OK\r\n"
                            });
                        }
                        if sock.write_all(reply.as_bytes()).await.is_err() {
                            return;
                        }
                    }
                });
            }
        });
        format!("redis://{addr}/")
    }

    #[tokio::test]
    async fn a_scan_failure_answers_ok_false_and_leaves_the_previous_watch_in_place() {
        use crate::audience::PresenceAudience;
        use crate::audience::tests_support::{FakeServices, spawn_fake_services};
        let base = spawn_fake_services(FakeServices::new(SECRET, &["bob", "carol"], &[])).await;
        let state = AppState::new(
            redis::Client::open(redis_failing_every_command().await).unwrap(),
            crate::state::DerivedSecrets::for_tests("test-secret"),
            crate::access_token::AccessKeys::legacy_for_tests("test-secret"),
            PresenceAudience::new(base.clone(), base, SECRET.to_string()),
        );
        let (tx, mut rx) = mpsc::channel(4);
        let set = |ids: &[&str]| ids.iter().map(|s| s.to_string()).collect::<HashSet<_>>();
        let _ = set_watch(
            &state.presence_watches,
            9,
            "alice",
            tx.clone(),
            set(&["carol"]),
            false,
        );

        handle_watch(
            &state,
            &tx,
            9,
            "alice",
            &serde_json::json!({ "type": WATCH_FRAME, "users": ["bob"] }),
        )
        .await;

        let snap: serde_json::Value = serde_json::from_str(&rx.try_recv().unwrap()).unwrap();
        assert_eq!(snap["ok"], false);
        assert_eq!(
            state.presence_watches.lock().unwrap()[&9].users,
            set(&["carol"]),
            "the failed frame must not have replaced the watch"
        );

        // And with no previous watch the failed frame stores nothing at all.
        handle_watch(
            &state,
            &tx,
            10,
            "alice",
            &serde_json::json!({ "type": WATCH_FRAME, "users": ["bob"] }),
        )
        .await;
        assert!(!state.presence_watches.lock().unwrap().contains_key(&10));
    }

    #[test]
    fn only_a_socket_that_names_the_capability_holds_it() {
        use crate::addressing::SessionCaps;
        assert!(SessionCaps::from_query(Some("join-ask-1, presence-push-1")).presence_push);
        assert!(!SessionCaps::from_query(Some("join-ask-1")).presence_push);
        assert!(!SessionCaps::from_query(None).presence_push);
    }
}
