//! Presence PUSH: the gateway tells a socket when a watched user goes online or offline, so the
//! phone stops asking every ten seconds (docs/wiki/services/chat-gateway-presence.md).
//!
//! Four pieces, each small and each testable alone:
//!
//! - the capability: a client declares [`CAPABILITY`] in `caps=`, and a gateway that honours it
//!   answers with a [`HELLO_FRAME`] naming it - the "bit" a client waits for before it trusts push;
//! - the EDGE: a USER (not a device) went from no online device to one, or back
//!   ([`publish_online_edge`], [`publish_offline_edge_if_none`]), published on [`EDGE_CHANNEL`] so
//!   every gateway process hears it;
//! - the WATCH SET: per connection, the users it asked about that its viewer may see - the SAME
//!   audience the poll answers ([`handle_watch`] asks `PresenceAudience::visible_to`);
//! - the fan-out: [`deliver_edge`] hands an edge to every local watcher of that user.
//!
//! A TTL expiry (a crashed process) is no edge here, so the client still re-sends its watch every
//! minute; that answer is a fresh snapshot, and it re-checks the audience too.

use std::collections::{HashMap, HashSet};
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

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

/// One connection's watch: where to send, and whom it may be told about.
pub struct Watch {
    tx: mpsc::Sender<String>,
    users: HashSet<String>,
}

/// Per connection (`conn_id`): its watch set. Dropped with the session (`AppState::remove_session`).
pub type WatchMap = Arc<Mutex<HashMap<u64, Watch>>>;

/// The hello frame: the gateway's declaration that it pushes presence on this socket.
pub fn hello_frame() -> String {
    serde_json::json!({ "type": HELLO_FRAME, "capabilities": [CAPABILITY] }).to_string()
}

/// The frame a watcher receives for one edge.
pub fn edge_frame(user_id: &str, online: bool) -> String {
    serde_json::json!({ "type": EDGE_FRAME, "userId": user_id, "online": online }).to_string()
}

/// The snapshot frame: `asked` echoes the ids this answer is about, `users` holds only those the
/// viewer may see (an asked id absent from it is hidden, never "offline"); `ok: false` says the
/// gateway could not establish the audience or read Redis, so the client asks over HTTP this tick.
pub fn snapshot_frame(ok: bool, asked: &[String], users: &HashMap<String, bool>) -> String {
    serde_json::json!({ "type": SNAPSHOT_FRAME, "ok": ok, "asked": asked, "users": users })
        .to_string()
}

/// The pub/sub payload of an edge.
fn edge_payload(user_id: &str, online: bool) -> String {
    serde_json::json!({ "userId": user_id, "online": online }).to_string()
}

/// Reads an edge payload; `None` (logged by the caller) for anything malformed.
pub fn parse_edge(payload: &str) -> Option<(String, bool)> {
    let json: serde_json::Value = serde_json::from_str(payload).ok()?;
    let user = json.get("userId")?.as_str()?.to_lowercase();
    let online = json.get("online")?.as_bool()?;
    if user.is_empty() {
        return None;
    }
    Some((user, online))
}

/// Sets `conn_id`'s watch set: replaces it, or (`add`) unites it with `users` - a client cuts a long
/// watchlist into frames under the 4 KiB inbound limit and sends the first as a replace, the rest as
/// adds. The caller has already reduced `users` to the visible ones.
pub fn set_watch(
    watches: &WatchMap,
    conn_id: u64,
    tx: mpsc::Sender<String>,
    users: HashSet<String>,
    add: bool,
) {
    let mut map = watches.lock().unwrap();
    let entry = map.entry(conn_id).or_insert_with(|| Watch {
        tx: tx.clone(),
        users: HashSet::new(),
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
}

/// Forgets a connection's watch (its session ended).
pub fn forget_watch(watches: &WatchMap, conn_id: u64) {
    if watches.lock().unwrap().remove(&conn_id).is_some() {
        tracing::debug!("[presence-push] conn {} watch dropped", conn_id);
    }
}

/// Hands one edge to every local connection watching `user_id`; returns how many frames were queued.
///
/// A full or closed channel loses the frame for THAT socket and says so: the next watch it sends
/// (a minute at most) answers a snapshot, so a lost edge costs staleness, never a wrong state.
pub fn deliver_edge(watches: &WatchMap, user_id: &str, online: bool) -> usize {
    let frame = edge_frame(user_id, online);
    let targets: Vec<(u64, mpsc::Sender<String>)> = watches
        .lock()
        .unwrap()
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

/// Publishes one edge. A failure is logged and costs staleness only (the client's minute watch).
pub async fn publish_edge(
    con: &mut redis::aio::MultiplexedConnection,
    user_id: &str,
    online: bool,
) {
    match redis::cmd("PUBLISH")
        .arg(EDGE_CHANNEL)
        .arg(edge_payload(user_id, online))
        .query_async::<i64>(con)
        .await
    {
        Ok(_) => tracing::info!(
            "[presence-push] edge published: {} online={}",
            user_id,
            online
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
    match user_is_online(con, user).await {
        Ok(still) if is_offline_edge(still) => publish_edge(con, user, false).await,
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
    let asked_for_reply: Vec<String> = Vec::new();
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
        let _ = tx.try_send(snapshot_frame(false, &asked_for_reply, &HashMap::new()));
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
            let _ = tx.try_send(snapshot_frame(false, &asked_for_reply, &HashMap::new()));
            return;
        }
    };
    let asked_ids = asked.clone();
    let readable: Vec<String> = asked
        .into_iter()
        .filter(|id| visible.contains(id))
        .collect();
    let readable_ids = asked_ids;
    let mut con = match state.redis_client.get_multiplexed_async_connection().await {
        Ok(c) => c,
        Err(e) => {
            tracing::warn!("[presence-push] Redis unavailable for {}: {}", viewer, e);
            let _ = tx.try_send(snapshot_frame(false, &asked_for_reply, &HashMap::new()));
            return;
        }
    };
    // THE WATCH IS STORED BEFORE THE SNAPSHOT IS READ: an edge landing between the two reaches the
    // watcher (and may repeat what the snapshot says), instead of falling in the gap.
    set_watch(
        &state.presence_watches,
        conn_id,
        tx.clone(),
        readable.iter().cloned().collect(),
        add,
    );
    let mut users = HashMap::new();
    for id in readable {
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
                let _ = tx.try_send(snapshot_frame(false, &asked_for_reply, &HashMap::new()));
                return;
            }
        }
    }
    if tx
        .try_send(snapshot_frame(true, &readable_ids, &users))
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
        set_watch(
            &map,
            1,
            tx1,
            ["bob".to_string()].into_iter().collect(),
            false,
        );
        set_watch(
            &map,
            2,
            tx2,
            ["carol".to_string()].into_iter().collect(),
            false,
        );
        (map, rx1, rx2)
    }

    #[test]
    fn an_edge_reaches_only_the_connections_watching_that_user() {
        let (map, mut rx1, mut rx2) = watchers();
        assert_eq!(deliver_edge(&map, "bob", true), 1);
        let frame: serde_json::Value = serde_json::from_str(&rx1.try_recv().unwrap()).unwrap();
        assert_eq!(frame["type"], EDGE_FRAME);
        assert_eq!(frame["userId"], "bob");
        assert_eq!(frame["online"], true);
        assert!(
            rx2.try_recv().is_err(),
            "carol's watcher must hear nothing about bob"
        );
    }

    #[test]
    fn a_forgotten_connection_hears_no_edge() {
        let (map, mut rx1, _rx2) = watchers();
        forget_watch(&map, 1);
        assert_eq!(deliver_edge(&map, "bob", false), 0);
        assert!(rx1.try_recv().is_err());
    }

    #[test]
    fn a_full_channel_loses_the_frame_without_blocking() {
        let map: WatchMap = Arc::new(Mutex::new(HashMap::new()));
        let (tx, _rx) = mpsc::channel(1);
        tx.try_send("queued".into()).unwrap();
        set_watch(
            &map,
            1,
            tx,
            ["bob".to_string()].into_iter().collect(),
            false,
        );
        assert_eq!(deliver_edge(&map, "bob", true), 0);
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
            parse_edge(&edge_payload("Bob", true)),
            Some(("bob".into(), true))
        );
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
        set_watch(&map, 1, tx.clone(), set(&["a", "b"]), false);
        set_watch(&map, 1, tx.clone(), set(&["c"]), true);
        assert_eq!(map.lock().unwrap()[&1].users, set(&["a", "b", "c"]));
        set_watch(&map, 1, tx, set(&["d"]), false);
        assert_eq!(map.lock().unwrap()[&1].users, set(&["d"]));
    }

    #[test]
    fn only_a_socket_that_names_the_capability_holds_it() {
        use crate::addressing::SessionCaps;
        assert!(SessionCaps::from_query(Some("join-ask-1, presence-push-1")).presence_push);
        assert!(!SessionCaps::from_query(Some("join-ask-1")).presence_push);
        assert!(!SessionCaps::from_query(None).presence_push);
    }
}
