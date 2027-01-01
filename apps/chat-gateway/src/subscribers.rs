use base64::{Engine as _, engine::general_purpose::STANDARD as BASE64};
use futures::stream::StreamExt;
use std::collections::HashMap;
use std::sync::{Arc, Mutex};
use tokio::sync::mpsc;

/// Decode a standard base64 string to a UTF-8 string, returning `None` on any error.
fn base64_decode_to_string(input: &str) -> Option<String> {
    let bytes = BASE64.decode(input).ok()?;
    String::from_utf8(bytes).ok()
}

/// The flat JSON a live MLS frame reaches the WebSocket client as, built from the `chat:messages`
/// payload chat-delivery published - no proto decode needed.
///
/// `createdAt` IS THE SERVER'S ACCEPTANCE OF THE FRAME (`queued_message.createdAt`), and the client
/// reads it as `queuedCreatedAt` - the bound a received `read_watermark` is checked against, the
/// `serverTimestamp` a live message is ordered by, the server clock a mark may not pass. It was not
/// forwarded, so only a PULLED frame carried it: every live read mark on the server's clock was
/// refused ("the frame carries no server time to bound it") and a DM read between two online
/// devices never showed (docs/wiki/frontend/modules/chat-conversation-list.md, "One clock per
/// message"). Forwarded as published when it is a string (chat-delivery's ISO instant) or a
/// number (epoch ms) - the two shapes the client's `parseServerTimestampMs` reads. Absent upstream,
/// it is absent here - never invented; present with any other type, it is dropped and said, since a
/// producer writing it that way breaks every live read mark again.
fn live_mls_frame(json: &serde_json::Value, proto_b64: &str) -> serde_json::Value {
    let mut frame = serde_json::json!({
        "senderId": json.get("senderId").and_then(|v| v.as_str()).unwrap_or(""),
        "senderDeviceId": json.get("senderDeviceId").and_then(|v| v.as_str()).unwrap_or(""),
        "groupId": json.get("groupId").and_then(|v| v.as_str()).unwrap_or(""),
        "isWelcome": json.get("isWelcome").and_then(|v| v.as_bool()).unwrap_or(false),
        "isCommit": json.get("isCommit").and_then(|v| v.as_bool()).unwrap_or(false),
        "ratchetTree": json.get("ratchetTree").cloned().unwrap_or(serde_json::Value::Null),
        "proto": proto_b64,
        "queuedMessageId": json.get("queuedMessageId").and_then(|v| v.as_str()).unwrap_or(""),
        // The routing fact the receiver needs to refuse an addressed conversation frame that is not
        // a solicited history answer (history-answer-addressing, rules 4-5). Dropping it here would
        // make every live addressed frame look like a broadcast.
        "addressed": json.get("addressed").and_then(|v| v.as_bool()).unwrap_or(false)
    });
    match json.get("createdAt") {
        None => {}
        Some(created_at) if created_at.is_string() || created_at.is_number() => {
            frame["createdAt"] = created_at.clone();
        }
        Some(_) => {
            tracing::warn!(
                "[PubSub] createdAt of an unexpected type DROPPED from a live frame (group={} queuedId={}) - the receiver gets no server time and refuses its read marks",
                json.get("groupId").and_then(|v| v.as_str()).unwrap_or(""),
                json.get("queuedMessageId")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
            );
        }
    }
    frame
}

/// The Redis channel chat-delivery-service publishes `{ "userId": "..." }` on when core-service says
/// an account was suspended: every socket of that account on this process is closed
/// (docs/wiki/services/account-suspension.md, "What it does to the sessions and the devices").
pub const ACCOUNT_SUSPENDED_CHANNEL: &str = "chat:account_suspended";

/// The account a suspension event names, or `None` for a payload without a non-empty `userId`
/// string (logged and dropped by the caller: an event naming nobody closes nothing).
fn suspended_user_of(json: &serde_json::Value) -> Option<&str> {
    json.get("userId")
        .and_then(|v| v.as_str())
        .filter(|id| !id.is_empty())
}

/// Alias for the per-connection outbound channel sender.
/// Each live WebSocket connection owns one of these; the pub/sub loop clones
/// and stores senders here so it can push frames without holding the lock.
type ConnectedUser = mpsc::Sender<String>;

/// Shared type alias for the connected users map.
type ConnectedUsers = crate::state::ConnectedUsers;

/// The `type` of the frame social-service publishes for a CanaQuiz game step.
const CANAQUIZ_GAME_FRAME: &str = "canaquiz.game";

/// Whether a channel event is a game's END, after which its guests have nothing left to hear.
/// A guest socket is receive-only and lives for one game: the gateway closes it on this frame
/// instead of waiting for the heartbeat, so a finished game frees its places in the guest pool.
pub fn ends_guest_game(frame_type: Option<&str>, data: &serde_json::Value) -> bool {
    frame_type == Some(CANAQUIZ_GAME_FRAME)
        && data.get("event").and_then(|v| v.as_str()) == Some("game.finished")
}

/// Drops the senders of every GUEST subject (`qg:<playerId>`) among `user_ids`, so each guest
/// socket's send loop ends once its queued frames are written (the end frame among them when the
/// queue had room for it) and closes with a normal Close frame. Members are never touched. Returns how many connection keys were released.
pub fn release_guest_sockets(
    connected_users: &Mutex<HashMap<String, HashMap<u64, ConnectedUser>>>,
    user_ids: &[&str],
) -> usize {
    tracing::debug!(
        "[quiz-ws] releasing guest sockets of {} recipients",
        user_ids.len()
    );
    let mut map = connected_users.lock().unwrap();
    let mut released = 0;
    for id in user_ids
        .iter()
        .filter(|id| id.starts_with(crate::models::GUEST_SUBJECT_PREFIX))
    {
        let prefix = format!("{}:", id);
        let before = map.len();
        map.retain(|key, _| !key.starts_with(&prefix));
        released += before - map.len();
    }
    released
}

/// What one `chat:channel_events` payload did on this process.
#[derive(Debug, PartialEq, Eq, Default)]
pub struct ChannelDelivery {
    /// Connections the frame was addressed to here.
    pub targets: usize,
    /// Guest connection keys released because the frame ended a game; `None` for any other frame.
    pub released_guests: Option<usize>,
    /// Guest connections whose queue was full, so the end frame was NOT queued for them (they
    /// still close, without it: the client reads its own state again on a close).
    pub guests_missed: usize,
}

/// Delivers one `chat:channel_events` payload (`{ userIds, type, data }`) to the connections of
/// its recipients, and, when it ends a CanaQuiz game, releases the guests' sockets. Extracted from
/// the subscriber loop so the whole dispatch is unit-testable. `None`: the payload names no
/// recipients.
pub fn distribute_channel_event(
    connected_users: &Mutex<HashMap<String, HashMap<u64, ConnectedUser>>>,
    json: &serde_json::Value,
) -> Option<ChannelDelivery> {
    let Some(arr) = json.get("userIds").and_then(|v| v.as_array()) else {
        tracing::warn!("[Gateway] channel event without userIds, dropping");
        return None;
    };
    let user_ids: Vec<&str> = arr.iter().filter_map(|v| v.as_str()).collect();
    let null = serde_json::Value::Null;
    let frame_type = json.get("type").and_then(|v| v.as_str());
    let data = json.get("data").unwrap_or(&null);
    let frame = serde_json::json!({
        "type": json.get("type").unwrap_or(&null),
        "data": data
    })
    .to_string();

    // Find all map keys that start with the user ID.
    let senders_to_notify: Vec<(String, ConnectedUser)> = {
        let map = connected_users.lock().unwrap();
        let mut temp = Vec::new();
        for u_id in &user_ids {
            let prefix = format!("{}:", u_id);
            for (key, senders) in map.iter() {
                if key.starts_with(&prefix) {
                    for tx in senders.values() {
                        temp.push((key.clone(), tx.clone()));
                    }
                }
            }
        }
        temp
    };

    let mut delivery = ChannelDelivery {
        targets: senders_to_notify.len(),
        ..Default::default()
    };
    let mut to_remove = Vec::new();
    for (key, tx) in senders_to_notify {
        if let Err(e) = tx.try_send(frame.clone()) {
            tracing::warn!(
                "Backpressure: dropping channel event for slow client {}: {}",
                key,
                e
            );
            if key.starts_with(crate::models::GUEST_SUBJECT_PREFIX) {
                delivery.guests_missed += 1;
            }
            to_remove.push(key);
        }
    }

    // ONLY A CLOSED SENDER LEAVES THE MAP. A full channel is a live socket that is
    // slow to read: it still holds its place (`AppState::admit` counts the
    // map), so removing its key would let its account pass the limit.
    for key in to_remove {
        crate::state::prune_closed_senders(connected_users, &key);
    }

    tracing::info!(
        "[Gateway] Channel event distributed to connected users (targets={}).",
        delivery.targets
    );

    if ends_guest_game(frame_type, data) {
        let released = release_guest_sockets(connected_users, &user_ids);
        if delivery.guests_missed > 0 {
            tracing::warn!(
                "[quiz-ws] game finished - {} guest connection(s) had a full queue and close without the end frame",
                delivery.guests_missed
            );
        }
        tracing::info!(
            "[quiz-ws] game finished - released {} guest connection keys",
            released
        );
        delivery.released_guests = Some(released);
    }
    Some(delivery)
}

/// Spawns a Redis pub/sub subscriber that listens on `chat:messages` and
/// `chat:channel_events`, routing frames to connected WebSocket clients.
/// Reconnects automatically with a 5-second back-off if the connection drops.
///
/// `session_caps` is what each local session declared on its socket: a `chat:messages` frame needing
/// a capability - an ADDRESSED conversation frame, or a control frame naming one in
/// `requiresCapability` - reaches only the sessions that declared it (the edge filter,
/// [`crate::addressing::deliverable_sessions`]).
pub fn spawn_redis_subscriber(
    redis_client: redis::Client,
    connected_users: ConnectedUsers,
    session_caps: Arc<Mutex<HashMap<u64, crate::addressing::SessionCaps>>>,
    presence_watches: crate::presence_push::WatchMap,
    catchup: Option<Arc<crate::suspended::CatchUp>>,
    suspendable: Vec<ConnectedUsers>,
) {
    tokio::spawn(async move {
        loop {
            tracing::info!("Attempting Redis pub/sub connection...");
            let pubsub_result = redis_client.get_async_pubsub().await;
            let mut pubsub = match pubsub_result {
                Ok(p) => p,
                Err(e) => {
                    tracing::warn!("Redis pub/sub connection failed: {}. Retry in 5s...", e);
                    tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
                    continue;
                }
            };

            match pubsub.subscribe("chat:messages").await {
                Ok(_) => tracing::info!("Subscribed to Redis channel 'chat:messages'"),
                Err(e) => {
                    tracing::warn!("Redis subscribe failed: {}. Retry in 5s...", e);
                    tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
                    continue;
                }
            }

            match pubsub.subscribe("chat:channel_events").await {
                Ok(_) => tracing::info!("Subscribed to Redis channel 'chat:channel_events'"),
                Err(e) => {
                    tracing::warn!(
                        "Redis subscribe to channel_events failed: {}. Retry in 5s...",
                        e
                    );
                    tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
                    continue;
                }
            }

            match pubsub.subscribe(crate::presence_push::EDGE_CHANNEL).await {
                Ok(_) => tracing::info!(
                    "Subscribed to Redis channel '{}'",
                    crate::presence_push::EDGE_CHANNEL
                ),
                Err(e) => {
                    tracing::warn!(
                        "Redis subscribe to {} failed: {}. Retry in 5s...",
                        crate::presence_push::EDGE_CHANNEL,
                        e
                    );
                    tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
                    continue;
                }
            }

            match pubsub
                .subscribe(crate::presence_push::DEVICE_EDGE_CHANNEL)
                .await
            {
                Ok(_) => tracing::info!(
                    "Subscribed to Redis channel '{}'",
                    crate::presence_push::DEVICE_EDGE_CHANNEL
                ),
                Err(e) => {
                    tracing::warn!(
                        "Redis subscribe to {} failed: {}. Retry in 5s...",
                        crate::presence_push::DEVICE_EDGE_CHANNEL,
                        e
                    );
                    tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
                    continue;
                }
            }

            match pubsub.subscribe(ACCOUNT_SUSPENDED_CHANNEL).await {
                Ok(_) => tracing::info!(
                    "Subscribed to Redis channel '{}'",
                    ACCOUNT_SUSPENDED_CHANNEL
                ),
                Err(e) => {
                    tracing::warn!(
                        "Redis subscribe to {} failed: {}. Retry in 5s...",
                        ACCOUNT_SUSPENDED_CHANNEL,
                        e
                    );
                    tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
                    continue;
                }
            }

            // THE DURABLE HALF (crate::suspended): the subscription stands, so a suspension from
            // now on arrives as an event; one made while this gateway was cut off is asked of
            // core-service now, and its sockets closed. Subscribe FIRST, ask AFTER: no suspension
            // can fall between the two. A task, so the stream below is read meanwhile (Redis holds
            // what arrives).
            if let Some(catchup) = &catchup {
                let catchup = catchup.clone();
                let suspendable = suspendable.clone();
                tokio::spawn(async move {
                    catchup.run(&suspendable).await;
                });
            }

            // Listen for direct messages from backend services or other gateway instances.
            let mut stream = pubsub.on_message();
            while let Some(msg) = stream.next().await {
                // A message is an event: it retries a catch-up whose question failed.
                if let Some(catchup) = &catchup {
                    catchup.spawn_retry(suspendable.clone());
                }
                let channel_name = msg.get_channel_name();
                if let Ok(payload_str) = msg.get_payload::<String>() {
                    let payload_len = payload_str.len();
                    tracing::debug!(
                        "Received pub/sub message on {} ({} bytes)",
                        channel_name,
                        payload_len
                    );
                    if let Ok(json) = serde_json::from_str::<serde_json::Value>(&payload_str) {
                        if channel_name == "chat:messages" {
                            let recipient_id = match json
                                .get("recipientId")
                                .and_then(|v| v.as_str())
                            {
                                Some(v) => v.to_string(),
                                None => {
                                    tracing::warn!(
                                        "[PubSub] chat:messages payload missing recipientId, dropping"
                                    );
                                    continue;
                                }
                            };
                            let device_id = match json.get("deviceId").and_then(|v| v.as_str()) {
                                Some(v) => v.to_string(),
                                None => {
                                    tracing::warn!(
                                        "[PubSub] chat:messages payload missing deviceId for recipient {}, dropping",
                                        recipient_id
                                    );
                                    continue;
                                }
                            };

                            // welcome_request control frames: proto is base64(JSON notification).
                            // Decode and relay as plain WS text; do NOT wrap in the MLS envelope.
                            let is_control = json
                                .get("isWelcomeRequest")
                                .and_then(|v| v.as_bool())
                                .unwrap_or(false);
                            let json_frame = if is_control {
                                // Control frames carry a base64-encoded JSON notification
                                // in `proto`; decode it so the client receives plain JSON.
                                let proto_b64 = match json.get("proto").and_then(|v| v.as_str()) {
                                    Some(v) => v,
                                    None => {
                                        tracing::warn!(
                                            "[PubSub] control frame missing proto for {}:{}, dropping",
                                            recipient_id,
                                            device_id
                                        );
                                        continue;
                                    }
                                };
                                match base64_decode_to_string(proto_b64) {
                                    Some(s) => s,
                                    None => {
                                        tracing::warn!(
                                            "[PubSub] control frame invalid base64 proto for {}:{}, dropping",
                                            recipient_id,
                                            device_id
                                        );
                                        continue;
                                    }
                                }
                            } else {
                                let proto_b64 = match json.get("proto").and_then(|v| v.as_str()) {
                                    Some(v) if !v.is_empty() => v,
                                    _ => {
                                        tracing::warn!(
                                            "Redis message missing 'proto' field, dropping"
                                        );
                                        continue;
                                    }
                                };

                                live_mls_frame(&json, proto_b64).to_string()
                            };

                            let key = format!("{}:{}", recipient_id, device_id);
                            let queue_id = json
                                .get("queuedMessageId")
                                .and_then(|v| v.as_str())
                                .unwrap_or("");

                            tracing::info!(
                                "[PubSub] route kind={} target={} group={} queuedId={}",
                                if is_control { "control" } else { "mls" },
                                key,
                                json.get("groupId").and_then(|v| v.as_str()).unwrap_or(""),
                                queue_id
                            );

                            tracing::info!("Looking for connected user: {}", key);

                            // Send to ALL active connections for this key (multi-tab support) -
                            // except, for a frame needing a capability, a session that did not
                            // declare it (history-answer-addressing rule 6; the join-ask frames).
                            let required =
                                match crate::addressing::required_capability(&json, is_control) {
                                    Ok(required) => required,
                                    Err(why) => {
                                        // chat-delivery and this gateway name capabilities from one
                                        // list; a name outside it is a deploy that put them apart.
                                        tracing::error!(
                                            "[PubSub] control frame for {}:{} NOT delivered - {}",
                                            recipient_id,
                                            device_id,
                                            why
                                        );
                                        continue;
                                    }
                                };
                            let senders = {
                                let map = connected_users.lock().unwrap();
                                map.get(&key).cloned()
                            };

                            let mut found = false;
                            let mut any_failed = false;
                            if let Some(mut senders) = senders {
                                found = true;
                                let (_, refused) = {
                                    let caps = session_caps.lock().unwrap();
                                    crate::addressing::deliverable_sessions(
                                        required,
                                        senders.keys().copied(),
                                        &caps,
                                    )
                                };
                                for conn_id in refused {
                                    senders.remove(&conn_id);
                                    // chat-delivery checked every session of the device before
                                    // publishing, so a session here that did not declare is one
                                    // that connected since - or a check that failed. Either way the
                                    // frame does not reach it, and nothing queues it for later.
                                    tracing::error!(
                                        "[PubSub] frame NOT delivered to {} conn_id={} (queuedId={}) - this session did not declare {}",
                                        key,
                                        conn_id,
                                        queue_id,
                                        required.unwrap_or("")
                                    );
                                }
                                for tx in senders.values() {
                                    if tx.try_send(json_frame.clone()).is_ok() {
                                        tracing::info!(
                                            "[Gateway] Message directly routed to {}, json_frame length: {} bytes, queuedId={}",
                                            key,
                                            json_frame.len(),
                                            queue_id
                                        );
                                    } else {
                                        // The mpsc channel is full or the receiver was dropped
                                        // (device disconnected). The message is already in the
                                        // DB queue and will be fetched via fetchPendingMessages
                                        // on the next reconnect - it is NOT lost.
                                        tracing::warn!(
                                            "[PubSub] Real-time delivery failed for {} (queuedId={}) - message stays in DB queue, will be fetched on reconnect",
                                            key,
                                            queue_id
                                        );
                                        any_failed = true;
                                    }
                                }
                            }

                            if any_failed {
                                // Prune only dead senders instead of wiping all connections
                                // for this key. A multi-tab user would lose live connections
                                // if we blindly map.remove() on the first failure.
                                // If no live senders remain the device is confirmed offline:
                                // immediately DEL the presence key so the delivery service
                                // stops routing via pub/sub and goes straight to queue.
                                let all_gone =
                                    crate::state::prune_closed_senders(&connected_users, &key);
                                if all_gone {
                                    let rc = redis_client.clone();
                                    let k2 = key.clone();
                                    tokio::spawn(async move {
                                        match rc.get_multiplexed_async_connection().await {
                                            Ok(mut con) => {
                                                // Presence only: each dead session's field goes
                                                // with its own ConnectionGuard (crate::addressing).
                                                if let Err(e) = crate::addressing::leave_session(
                                                    &mut con,
                                                    &k2,
                                                    None,
                                                    crate::handlers::PRESENCE_TTL_SECS,
                                                )
                                                .await
                                                {
                                                    tracing::warn!(
                                                        "[presence] DEL failed after delivery failure for {}: {}",
                                                        k2,
                                                        e
                                                    );
                                                } else {
                                                    tracing::info!(
                                                        "[presence] Removed stale presence key for {} after delivery failure",
                                                        k2
                                                    );
                                                }
                                            }
                                            Err(e) => tracing::warn!(
                                                "[presence] Redis unavailable for DEL after delivery failure for {}: {}",
                                                k2,
                                                e
                                            ),
                                        }
                                    });
                                }
                            } else if !found && is_control {
                                // A CONTROL FRAME HAS NO QUEUE ROW, so the sentence below would be
                                // false for it: nothing waits in the DB for a reconnect. Seen on a
                                // device revocation signalled to a device already gone (NOTIF-20,
                                // 2026-09-27), which is the frame working, not a loss.
                                tracing::info!(
                                    "[PubSub] {} not connected to this gateway - control frame not delivered (it has no queue row; the device reads its state on reconnect).",
                                    key
                                );
                            } else if !found {
                                tracing::info!(
                                    "[PubSub] {} not connected to this gateway - message stays in DB queue, will be fetched on reconnect (queuedId={}).",
                                    key,
                                    queue_id
                                );
                            }
                        } else if channel_name == ACCOUNT_SUSPENDED_CHANNEL {
                            match suspended_user_of(&json) {
                                Some(user_id) => {
                                    crate::state::close_sockets_of_suspended(&suspendable, user_id);
                                }
                                None => tracing::warn!(
                                    "[PubSub] {} payload without a userId, dropping",
                                    ACCOUNT_SUSPENDED_CHANNEL
                                ),
                            }
                        } else if channel_name == crate::presence_push::EDGE_CHANNEL {
                            match crate::presence_push::parse_edge(&payload_str) {
                                Some(edge) => {
                                    crate::presence_push::deliver_edge(
                                        &presence_watches,
                                        &edge.user,
                                        edge.online,
                                        edge.at,
                                    );
                                }
                                None => tracing::warn!(
                                    "[PubSub] {} payload malformed, dropping",
                                    crate::presence_push::EDGE_CHANNEL
                                ),
                            }
                        } else if channel_name == crate::presence_push::DEVICE_EDGE_CHANNEL {
                            match crate::presence_push::parse_device_edge(&payload_str) {
                                Some(edge) => {
                                    crate::presence_push::deliver_own_device_edge(
                                        &presence_watches,
                                        &edge,
                                    );
                                }
                                None => tracing::warn!(
                                    "[PubSub] {} payload malformed, dropping",
                                    crate::presence_push::DEVICE_EDGE_CHANNEL
                                ),
                            }
                        } else if channel_name == "chat:channel_events" {
                            distribute_channel_event(&connected_users, &json);
                        }
                    } else {
                        tracing::warn!(
                            "[PubSub] Invalid JSON payload on {} ({} bytes), dropping",
                            channel_name,
                            payload_len
                        );
                    }
                } else {
                    tracing::warn!("[PubSub] Non-string payload on {}, dropping", channel_name);
                }
            }
            // Stream ended (Redis disconnected) - retry with back-off.
            tracing::warn!("Redis pub/sub stream ended, reconnecting in 5s...");
            tokio::time::sleep(tokio::time::Duration::from_secs(5)).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::{live_mls_frame, suspended_user_of};

    #[test]
    fn a_suspension_event_names_its_account_or_nothing() {
        assert_eq!(
            suspended_user_of(&serde_json::json!({ "userId": "u-1" })),
            Some("u-1")
        );
        for odd in [
            serde_json::json!({}),
            serde_json::json!({ "userId": "" }),
            serde_json::json!({ "userId": 7 }),
        ] {
            assert_eq!(suspended_user_of(&odd), None, "accepted {odd}");
        }
    }

    #[test]
    fn a_live_frame_carries_the_server_acceptance_time() {
        let published = serde_json::json!({
            "recipientId": "r",
            "deviceId": "d",
            "senderId": "s",
            "groupId": "g",
            "proto": "AAAA",
            "queuedMessageId": "q",
            "createdAt": "2026-11-03T21:28:44.123Z"
        });
        let frame = live_mls_frame(&published, "AAAA");
        assert_eq!(frame["createdAt"], "2026-11-03T21:28:44.123Z");
        assert_eq!(frame["queuedMessageId"], "q");
        assert_eq!(frame["addressed"], false);
    }

    #[test]
    fn an_epoch_ms_created_at_is_forwarded_as_a_number() {
        let published =
            serde_json::json!({ "groupId": "g", "proto": "AAAA", "createdAt": 1793741324123u64 });
        let frame = live_mls_frame(&published, "AAAA");
        assert_eq!(frame["createdAt"], 1793741324123u64);
    }

    #[test]
    fn a_created_at_of_another_type_is_dropped_and_none_invented() {
        for odd in [
            serde_json::json!(true),
            serde_json::json!({ "at": 1 }),
            serde_json::Value::Null,
        ] {
            let published =
                serde_json::json!({ "groupId": "g", "proto": "AAAA", "createdAt": odd });
            let frame = live_mls_frame(&published, "AAAA");
            assert!(frame.get("createdAt").is_none(), "forwarded {odd}");
        }
    }

    #[test]
    fn a_frame_published_without_one_gets_none_invented() {
        let published = serde_json::json!({ "senderId": "s", "groupId": "g", "proto": "AAAA" });
        let frame = live_mls_frame(&published, "AAAA");
        assert!(frame.get("createdAt").is_none());
    }

    #[test]
    fn only_a_finished_game_ends_guest_sockets() {
        let fin = serde_json::json!({ "gameId": "g", "event": "game.finished" });
        let mid = serde_json::json!({ "gameId": "g", "event": "question.opened" });
        assert!(super::ends_guest_game(Some("canaquiz.game"), &fin));
        assert!(!super::ends_guest_game(Some("canaquiz.game"), &mid));
        assert!(!super::ends_guest_game(Some("other"), &fin));
        assert!(!super::ends_guest_game(None, &fin));
    }

    /// The dispatch itself: a `game.finished` payload releases the guests' keys, spares members and
    /// counts the guest whose queue was full. Removing the release call from the dispatch fails it.
    #[tokio::test]
    async fn a_game_finished_payload_releases_guests_and_names_the_full_queue() {
        use std::collections::HashMap;
        use std::sync::Mutex;
        let (ok_tx, mut ok_rx) = tokio::sync::mpsc::channel::<String>(4);
        let (full_tx, _full_rx) = tokio::sync::mpsc::channel::<String>(1);
        full_tx.try_send("filler".into()).unwrap();
        let (member_tx, _member_rx) = tokio::sync::mpsc::channel::<String>(4);
        let mut map: HashMap<String, HashMap<u64, tokio::sync::mpsc::Sender<String>>> =
            HashMap::new();
        map.insert("qg:p1:d1".into(), HashMap::from([(1u64, ok_tx)]));
        map.insert("qg:p2:d1".into(), HashMap::from([(2u64, full_tx)]));
        map.insert("alice:d1".into(), HashMap::from([(3u64, member_tx)]));
        let map = Mutex::new(map);
        let payload = serde_json::json!({
            "userIds": ["alice", "qg:p1", "qg:p2"],
            "type": "canaquiz.game",
            "data": { "gameId": "g", "event": "game.finished" }
        });
        let delivery = super::distribute_channel_event(&map, &payload).unwrap();
        assert_eq!(delivery.targets, 3);
        assert_eq!(delivery.guests_missed, 1);
        assert_eq!(delivery.released_guests, Some(2));
        let keys: Vec<String> = map.lock().unwrap().keys().cloned().collect();
        assert_eq!(keys, vec!["alice:d1".to_string()]);
        let text = ok_rx.recv().await.unwrap();
        assert!(text.contains("game.finished"));
        assert_eq!(ok_rx.recv().await, None);
    }

    #[test]
    fn a_mid_game_payload_releases_nobody_and_one_without_recipients_is_dropped() {
        use std::collections::HashMap;
        use std::sync::Mutex;
        let (tx, _rx) = tokio::sync::mpsc::channel::<String>(4);
        let mut map: HashMap<String, HashMap<u64, tokio::sync::mpsc::Sender<String>>> =
            HashMap::new();
        map.insert("qg:p1:d1".into(), HashMap::from([(1u64, tx)]));
        let map = Mutex::new(map);
        let mid = serde_json::json!({
            "userIds": ["qg:p1"],
            "type": "canaquiz.game",
            "data": { "gameId": "g", "event": "question.opened" }
        });
        let delivery = super::distribute_channel_event(&map, &mid).unwrap();
        assert_eq!(delivery.released_guests, None);
        assert!(map.lock().unwrap().contains_key("qg:p1:d1"));
        assert!(super::distribute_channel_event(&map, &serde_json::json!({})).is_none());
    }

    #[tokio::test]
    async fn releasing_guests_drops_their_senders_after_the_queued_frame_and_spares_members() {
        use std::collections::HashMap;
        use std::sync::Mutex;
        let (guest_tx, mut guest_rx) = tokio::sync::mpsc::channel::<String>(4);
        let (member_tx, _member_rx) = tokio::sync::mpsc::channel::<String>(4);
        let mut map: HashMap<String, HashMap<u64, tokio::sync::mpsc::Sender<String>>> =
            HashMap::new();
        map.insert("qg:p1:d1".into(), HashMap::from([(1u64, guest_tx.clone())]));
        map.insert("alice:d1".into(), HashMap::from([(2u64, member_tx)]));
        let map = Mutex::new(map);
        guest_tx.try_send("end".into()).unwrap();
        drop(guest_tx);
        let released = super::release_guest_sockets(&map, &["alice", "qg:p1"]);
        assert_eq!(released, 1);
        assert!(map.lock().unwrap().contains_key("alice:d1"));
        assert!(!map.lock().unwrap().contains_key("qg:p1:d1"));
        assert_eq!(guest_rx.recv().await.as_deref(), Some("end"));
        assert_eq!(
            guest_rx.recv().await,
            None,
            "the socket loop must see the channel end"
        );
    }
}
