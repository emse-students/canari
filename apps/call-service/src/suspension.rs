// The signalling sockets of a suspended account are closed by the SAME signal as the chat sockets.
//
// chat-gateway ends the sockets of a suspended account on the Redis event `chat:account_suspended`
// and, on every (re)subscription, asks core-service which accounts it holds are suspended
// (`apps/chat-gateway/src/suspended.rs`, docs/wiki/services/account-suspension.md). This file is the
// call service's half of the same mechanism, with the same shape and no clock deciding anything:
//
//   - the EVENT (fast path): every open socket of the account is ordered closed;
//   - the CATCH-UP (durable path): core-service owns the suspension column, so each time this process
//     (re)subscribes it asks which of the accounts it holds are suspended and closes those. The
//     subscription is made BEFORE the question, so a suspension falls on one side or the other;
//   - a question that FAILED is retried by the next event (a socket admission or a message), never by
//     a timer: `pending` is claimed (swapped to false) by whoever retries first.
//
// A socket is ended with 4403 `ACCOUNT_SUSPENDED`, the code the client reads on every socket.

use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::Arc;
use std::time::Duration;

use dashmap::DashMap;
use futures_util::StreamExt;
use tokio::sync::mpsc;
use tracing::{error, info, warn};

/// The Redis channel the suspension is published on (the gateway's `ACCOUNT_SUSPENDED_CHANNEL`).
pub const ACCOUNT_SUSPENDED_CHANNEL: &str = "chat:account_suspended";

/// The WebSocket close code of a socket ended because its account was suspended, and its reason:
/// the gateway's `SUSPENDED_CLOSE_CODE` and `SUSPENDED_CLOSE_REASON`.
pub const SUSPENDED_CLOSE_CODE: u16 = 4403;
pub const SUSPENDED_CLOSE_REASON: &str = "ACCOUNT_SUSPENDED";

/// How long one question to core-service may take.
const CORE_TIMEOUT: Duration = Duration::from_secs(5);
/// Accounts asked per call: core refuses more than 1000.
const ASK_CHUNK: usize = 250;
/// Back-off before the pub/sub connection is dialled again after it failed or dropped.
const REDIS_RETRY: Duration = Duration::from_secs(5);

/// The open signalling sockets of this process, by account, each as the sender its socket loop
/// reads its orders from. Generic over the order so the registry is tested without a socket.
pub struct Sockets<M> {
    by_user: DashMap<String, Vec<(u64, mpsc::Sender<M>)>>,
    next: AtomicU64,
}

impl<M: Clone + Send + 'static> Sockets<M> {
    pub fn new() -> Self {
        Sockets {
            by_user: DashMap::new(),
            next: AtomicU64::new(0),
        }
    }

    /// Registers one socket of `user_id`; the returned id is given back to [`Sockets::remove`].
    pub fn add(&self, user_id: &str, tx: mpsc::Sender<M>) -> u64 {
        let id = self.next.fetch_add(1, Ordering::Relaxed);
        self.by_user
            .entry(user_id.to_string())
            .or_default()
            .push((id, tx));
        id
    }

    /// Forgets the socket `id` of `user_id`, and the account with its last socket.
    pub fn remove(&self, user_id: &str, id: u64) {
        if let Some(mut held) = self.by_user.get_mut(user_id) {
            held.retain(|(held_id, _)| *held_id != id);
        }
        self.by_user.remove_if(user_id, |_, held| held.is_empty());
    }

    /// How many sockets `user_id` holds here (tests wait on it).
    #[cfg(test)]
    pub fn count(&self, user_id: &str) -> usize {
        self.by_user.get(user_id).map_or(0, |held| held.len())
    }

    /// The distinct accounts holding a socket here.
    pub fn accounts(&self) -> Vec<String> {
        let mut ids: Vec<String> = self.by_user.iter().map(|e| e.key().clone()).collect();
        ids.sort();
        ids
    }

    /// Orders every socket of `user_id` to close with `order`; returns how many were ordered. The
    /// order is delivered by `send().await` in its own task, never `try_send`: a socket whose queue
    /// is momentarily full must still be closed, and the order ends with the socket if it dies first.
    pub fn close_user(&self, user_id: &str, order: M) -> usize {
        let who = user_id.get(..8).unwrap_or(user_id);
        let senders: Vec<mpsc::Sender<M>> = self
            .by_user
            .get(user_id)
            .map(|held| held.iter().map(|(_, tx)| tx.clone()).collect())
            .unwrap_or_default();
        info!(
            "[suspension] user={} - {} signalling socket(s) ordered closed on this process",
            who,
            senders.len()
        );
        let ordered = senders.len();
        for tx in senders {
            let order = order.clone();
            tokio::spawn(async move {
                if tx.send(order).await.is_err() {
                    info!("[suspension] a socket ended before its close order was delivered");
                }
            });
        }
        ordered
    }
}

/// The client that asks core-service which accounts are suspended
/// (`POST /api/internal/users/suspended-among`).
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
    /// `core_url` is the internal base WITHOUT the `/api` prefix, as the compose files name it.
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

/// What one catch-up pass did: sockets ordered closed, and whether EVERY question was answered.
#[derive(Debug, PartialEq, Eq)]
pub struct CatchUpOutcome {
    pub closed: usize,
    pub complete: bool,
}

/// The suspension signal of this process: the sockets it closes, the question it asks, and the
/// retry flag of a failed question.
pub struct Suspension<M> {
    pub sockets: Sockets<M>,
    core: Option<CoreSuspensions>,
    order: M,
    pending: AtomicBool,
}

impl<M: Clone + Send + 'static> Suspension<M> {
    /// `core` is `None` when core-service is not configured (accused at boot by the caller);
    /// `order` is the message every socket loop answers by closing with 4403.
    pub fn new(core: Option<CoreSuspensions>, order: M) -> Self {
        Suspension {
            sockets: Sockets::new(),
            core,
            order,
            pending: AtomicBool::new(false),
        }
    }

    /// Registers one socket of `user_id` for as long as the returned guard lives: the entry leaves
    /// the registry when the guard drops, on every path out of the socket's task (a `break`, a
    /// `return`, a panic), so no pairing of add and remove can be forgotten.
    pub fn register(self: &Arc<Self>, user_id: &str, tx: mpsc::Sender<M>) -> SocketGuard<M> {
        let id = self.sockets.add(user_id, tx);
        SocketGuard {
            suspension: self.clone(),
            user_id: user_id.to_string(),
            id,
        }
    }

    /// The event: close every socket of `user_id`.
    pub fn on_event(&self, user_id: &str) -> usize {
        warn!(
            "[suspension] account {} was suspended - closing its signalling sockets",
            user_id.get(..8).unwrap_or(user_id)
        );
        self.sockets.close_user(user_id, self.order.clone())
    }

    /// Whether a failed question still waits for its retry.
    pub fn is_pending(&self) -> bool {
        self.pending.load(Ordering::SeqCst)
    }

    /// The pass a (re)subscription runs: asks core-service about every held account and closes the
    /// suspended ones. An incomplete pass arms the retry; a failed question is logged at ERROR.
    pub async fn catch_up(&self) -> CatchUpOutcome {
        let held = self.sockets.accounts();
        info!(
            "[suspension] catch-up: asking core-service about {} account(s) held here",
            held.len()
        );
        let mut outcome = CatchUpOutcome {
            closed: 0,
            complete: true,
        };
        let Some(core) = &self.core else {
            outcome.complete = false;
            error!(
                "[suspension] catch-up impossible: CORE_SERVICE_URL or INTERNAL_SECRET is not set"
            );
            self.pending.store(true, Ordering::SeqCst);
            return outcome;
        };
        for chunk in held.chunks(ASK_CHUNK) {
            match core.suspended_among(chunk).await {
                Ok(suspended) => {
                    for user_id in suspended {
                        outcome.closed += self.on_event(&user_id);
                    }
                }
                Err(why) => {
                    outcome.complete = false;
                    error!(
                        "[suspension] could not ask which of {} held account(s) are suspended: {} - retried at the next socket admission or pub/sub message",
                        chunk.len(),
                        why
                    );
                }
            }
        }
        self.pending.store(!outcome.complete, Ordering::SeqCst);
        outcome
    }

    /// Retries once if a question failed: the flag is CLAIMED before the question, so two events
    /// arriving together ask once; a failed retry sets it again. Returns whether it asked.
    pub async fn retry_if_pending(&self) -> bool {
        if !self.pending.swap(false, Ordering::SeqCst) {
            return false;
        }
        info!("[suspension] retrying the catch-up a failed question left pending");
        self.catch_up().await;
        true
    }
}

/// One registered socket; removes its registry entry when dropped ([`Suspension::register`]).
pub struct SocketGuard<M: Clone + Send + 'static> {
    suspension: Arc<Suspension<M>>,
    user_id: String,
    id: u64,
}

impl<M: Clone + Send + 'static> Drop for SocketGuard<M> {
    fn drop(&mut self) {
        self.suspension.sockets.remove(&self.user_id, self.id);
    }
}

/// Subscribes to the suspension channel, runs the catch-up once the subscription stands, then reads
/// events. Reconnects with a back-off when the connection fails or drops (a transport retry, not a
/// decision about any account).
pub fn spawn_subscriber<M: Clone + Send + Sync + 'static>(
    redis_url: String,
    suspension: Arc<Suspension<M>>,
) {
    tokio::spawn(async move {
        let client = match redis::Client::open(redis_url.as_str()) {
            Ok(client) => client,
            Err(e) => {
                error!(
                    "[suspension] REDIS_URL is not usable: {e} - the suspension event is NOT heard"
                );
                return;
            }
        };
        loop {
            info!("[suspension] connecting to Redis pub/sub");
            let mut pubsub = match client.get_async_pubsub().await {
                Ok(p) => p,
                Err(e) => {
                    warn!("[suspension] Redis pub/sub connection failed: {e}. Retry in 5s...");
                    // The transport back-off is also a moment to answer a question that failed.
                    suspension.retry_if_pending().await;
                    tokio::time::sleep(REDIS_RETRY).await;
                    continue;
                }
            };
            if let Err(e) = pubsub.subscribe(ACCOUNT_SUSPENDED_CHANNEL).await {
                warn!("[suspension] subscribe to {ACCOUNT_SUSPENDED_CHANNEL} failed: {e}. Retry in 5s...");
                suspension.retry_if_pending().await;
                tokio::time::sleep(REDIS_RETRY).await;
                continue;
            }
            info!("[suspension] subscribed to {ACCOUNT_SUSPENDED_CHANNEL}");
            // Subscribe FIRST, ask AFTER: no suspension can fall between the two.
            let catching_up = suspension.clone();
            tokio::spawn(async move {
                catching_up.catch_up().await;
            });
            let mut stream = pubsub.on_message();
            while let Some(msg) = stream.next().await {
                // A message is an event: it retries a catch-up whose question failed.
                if suspension.is_pending() {
                    let retrying = suspension.clone();
                    tokio::spawn(async move {
                        retrying.retry_if_pending().await;
                    });
                }
                let payload: String = match msg.get_payload() {
                    Ok(p) => p,
                    Err(e) => {
                        warn!(
                            "[suspension] unreadable payload on {ACCOUNT_SUSPENDED_CHANNEL}: {e}"
                        );
                        continue;
                    }
                };
                match serde_json::from_str::<serde_json::Value>(&payload)
                    .ok()
                    .and_then(|v| v.get("userId").and_then(|u| u.as_str()).map(str::to_string))
                {
                    Some(user_id) if !user_id.is_empty() => {
                        suspension.on_event(&user_id);
                    }
                    _ => warn!(
                        "[suspension] {ACCOUNT_SUSPENDED_CHANNEL} payload without a userId, dropping"
                    ),
                }
            }
            warn!("[suspension] Redis pub/sub stream ended. Reconnect in 5s...");
            // Every (re)subscription then runs a full catch-up, which supersedes any pending one.
            tokio::time::sleep(REDIS_RETRY).await;
        }
    });
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn the_event_orders_only_the_suspended_accounts_sockets() {
        let s = Suspension::new(None, "close".to_string());
        let (tx1, mut rx1) = mpsc::channel(4);
        let (tx2, mut rx2) = mpsc::channel(4);
        s.sockets.add("u-1", tx1);
        s.sockets.add("u-2", tx2);
        assert_eq!(s.on_event("u-1"), 1);
        assert_eq!(rx1.recv().await.as_deref(), Some("close"));
        assert!(rx2.try_recv().is_err(), "a neighbour was ordered closed");
    }

    #[tokio::test]
    async fn a_removed_socket_leaves_the_registry_and_the_account_with_its_last() {
        let s = Suspension::new(None, 0u8);
        let (tx, _rx) = mpsc::channel(1);
        let id = s.sockets.add("u-1", tx.clone());
        let id2 = s.sockets.add("u-1", tx);
        s.sockets.remove("u-1", id);
        assert_eq!(s.sockets.accounts(), vec!["u-1".to_string()]);
        s.sockets.remove("u-1", id2);
        assert!(s.sockets.accounts().is_empty());
    }

    /// The registry entry leaves with its guard on EVERY way out of the socket's task, a panic
    /// included: a hand-paired add and remove would leak the entry past the panic.
    #[tokio::test]
    async fn a_socket_guard_removes_its_entry_even_when_the_task_panics() {
        let s = Arc::new(Suspension::new(None, 0u8));
        let (tx, _rx) = mpsc::channel(1);
        let held = s.clone();
        let task = tokio::spawn(async move {
            let _guard = held.register("u-1", tx);
            assert_eq!(held.sockets.count("u-1"), 1);
            panic!("the socket task dies");
        });
        assert!(task.await.unwrap_err().is_panic());
        assert_eq!(s.sockets.count("u-1"), 0);
        assert!(s.sockets.accounts().is_empty());
    }

    #[tokio::test]
    async fn an_unconfigured_catch_up_closes_nothing_says_so_and_stays_pending() {
        let s = Suspension::new(None, 0u8);
        let (tx, mut rx) = mpsc::channel(1);
        s.sockets.add("u-1", tx);
        let outcome = s.catch_up().await;
        assert_eq!(
            outcome,
            CatchUpOutcome {
                closed: 0,
                complete: false
            }
        );
        assert!(s.is_pending());
        assert!(rx.try_recv().is_err());
    }
}
