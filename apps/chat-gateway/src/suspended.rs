// The DURABLE half of closing the sockets of a suspended account.
//
// The event (`chat:account_suspended`, subscribers.rs) is the fast path, and a Redis pub/sub event is
// at-most-once: a gateway alive but cut off from Redis while it was published misses it, while the
// publisher still counts the OTHER gateways and reports success. So every time this gateway
// (re)subscribes it asks core-service, which owns the suspension column, which of the accounts it
// holds sockets for are suspended, and closes those. EVENT-DRIVEN, never clock-driven: the trigger
// is the subscription itself, and the subscription happens BEFORE the question, so a suspension is
// covered either by the event (made after the subscribe) or by the answer (made before it).
//
//   core-service  POST /api/internal/users/suspended-among   { userIds } -> { suspendedIds }
//
// What this does NOT cover: a failed question (logged at ERROR; the next re-subscription asks again)
// and the sockets of services that are not this map (docs/wiki/services/account-suspension.md).

use std::collections::{BTreeSet, HashMap};
use std::sync::Mutex;
use std::time::Duration;

use crate::state::{ConnectedUser, close_sockets_of_suspended};

/// How long one question to core-service may take.
const CORE_TIMEOUT: Duration = Duration::from_secs(5);

/// Accounts asked per call: core refuses more than 1000, and a quarter of that keeps one answer small.
const ASK_CHUNK: usize = 250;

/// The client that asks core-service which accounts are suspended.
pub struct CoreSuspensions {
    http: reqwest::Client,
    core_url: String,
    internal_secret: String,
}

#[derive(serde::Deserialize)]
struct SuspendedAnswer {
    #[serde(rename = "suspendedIds")]
    suspended_ids: Vec<String>,
}

impl CoreSuspensions {
    /// `core_url` is the internal base WITHOUT the `/api` prefix (`http://mesh:3012`), as the compose
    /// files name it; the prefix is added here.
    pub fn new(core_url: String, internal_secret: String) -> Self {
        let http = reqwest::Client::builder()
            .timeout(CORE_TIMEOUT)
            .build()
            .expect("reqwest client with a timeout always builds");
        CoreSuspensions {
            http,
            core_url: core_url.trim_end_matches('/').to_string(),
            internal_secret,
        }
    }

    /// The subset of `ids` core-service says are suspended right now.
    pub async fn suspended_among(&self, ids: &[String]) -> Result<Vec<String>, String> {
        if self.core_url.is_empty() || self.internal_secret.is_empty() {
            return Err("CORE_SERVICE_URL or INTERNAL_SECRET is not set".to_string());
        }
        let res = self
            .http
            .post(format!(
                "{}/api/internal/users/suspended-among",
                self.core_url
            ))
            .header("x-internal-secret", &self.internal_secret)
            .json(&serde_json::json!({ "userIds": ids }))
            .send()
            .await
            .map_err(|e| format!("core-service unreachable: {e}"))?;
        let status = res.status();
        if !status.is_success() {
            return Err(format!("core-service answered {status}"));
        }
        let answer: SuspendedAnswer = res
            .json()
            .await
            .map_err(|e| format!("unreadable answer: {e}"))?;
        Ok(answer.suspended_ids)
    }
}

/// The distinct account ids this process holds a socket for (`userId:deviceId` keys). A guest
/// subject is never an account's and is never asked about.
pub fn accounts_held(
    connected_users: &Mutex<HashMap<String, HashMap<u64, ConnectedUser>>>,
) -> Vec<String> {
    let map = connected_users.lock().unwrap();
    let mut ids = BTreeSet::new();
    for key in map.keys() {
        if key.starts_with(crate::models::GUEST_SUBJECT_PREFIX) {
            continue;
        }
        if let Some((user_id, _device)) = key.split_once(':') {
            ids.insert(user_id.to_string());
        }
    }
    ids.into_iter().collect()
}

/// Close the sockets of every held account core-service says is suspended: what a (re)subscription to
/// the suspension channel runs once the subscription stands. Returns how many sockets were ordered
/// closed; a failed question is logged at ERROR and answers 0 (nothing is guessed).
pub async fn close_suspended_held(
    connected_users: &Mutex<HashMap<String, HashMap<u64, ConnectedUser>>>,
    core: &CoreSuspensions,
) -> usize {
    let held = accounts_held(connected_users);
    tracing::info!(
        "[suspension] re-subscribed: asking core-service about {} account(s) held here",
        held.len()
    );
    let mut closed = 0;
    for chunk in held.chunks(ASK_CHUNK) {
        match core.suspended_among(chunk).await {
            Ok(suspended) => {
                for user_id in suspended {
                    tracing::warn!(
                        "[suspension] account {} was suspended while this gateway missed events - closing its sockets",
                        user_id.get(..8).unwrap_or(&user_id)
                    );
                    closed += close_sockets_of_suspended(connected_users, &user_id);
                }
            }
            Err(why) => tracing::error!(
                "[suspension] could not ask which of {} held account(s) are suspended: {} - a suspension missed while cut off stays open until the next re-subscription",
                chunk.len(),
                why
            ),
        }
    }
    closed
}

#[cfg(test)]
mod tests {
    use super::*;
    use tokio::sync::mpsc;

    fn register(
        map: &Mutex<HashMap<String, HashMap<u64, ConnectedUser>>>,
        key: &str,
        id: u64,
    ) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel(4);
        map.lock()
            .unwrap()
            .entry(key.to_string())
            .or_default()
            .insert(id, tx);
        rx
    }

    #[test]
    fn the_accounts_held_are_distinct_and_never_a_guest() {
        let map = Mutex::new(HashMap::new());
        let _a = register(&map, "u-1:d-1", 1);
        let _b = register(&map, "u-1:d-2", 2);
        let _c = register(&map, "u-2:d-1", 3);
        let guest = format!("{}x:d", crate::models::GUEST_SUBJECT_PREFIX);
        let _g = register(&map, &guest, 4);
        assert_eq!(
            accounts_held(&map),
            vec!["u-1".to_string(), "u-2".to_string()]
        );
    }

    #[tokio::test]
    async fn an_unconfigured_client_asks_nothing_and_says_why() {
        let core = CoreSuspensions::new(String::new(), String::new());
        let err = core
            .suspended_among(&["u-1".to_string()])
            .await
            .unwrap_err();
        assert!(err.contains("not set"), "{err}");
    }

    #[tokio::test]
    async fn a_failed_question_closes_nothing() {
        let map = Mutex::new(HashMap::new());
        let mut rx = register(&map, "u-1:d-1", 1);
        // Nothing listens on port 1.
        let core = CoreSuspensions::new("http://127.0.0.1:1".to_string(), "s".to_string());
        assert_eq!(close_suspended_held(&map, &core).await, 0);
        assert!(
            rx.try_recv().is_err(),
            "a socket was ordered closed on a failed question"
        );
    }
}
