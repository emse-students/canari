//! How a retiring replica leaves: it stops taking new sockets at once and exits only when the
//! calls it already carries are over.
//!
//! WHY (backlog, 2026-10-09, shipped 2026-12-02). A release used to recreate this service in place:
//! every call being set up failed for the seconds the container was absent. The deploy now starts
//! the new replica BESIDE the old one and moves the frontend's list to it
//! (`docs/wiki/cicd.md#a-deploy-replaces-nothing-a-member-is-talking-to`), so a new `Join` lands on
//! the new replica from that moment. The old one is then sent SIGTERM and must (1) close its
//! listener, so nothing new reaches it, and (2) NOT drop the sockets of a call in progress by
//! exiting the instant the signal arrives - a call already paired keeps relaying its handshake
//! frames until its own sockets end.
//!
//! TERMINATION IS A PROOF, NOT A CLOCK: the process leaves when no room is open. The only bound is
//! Docker's stop timeout, which kills what is left - a call that outlives it resumes on the new
//! replica and is answered `call-over`, the contract of a release (the room table is in process
//! memory by design).

use std::time::Duration;
use tracing::info;

/// Resolves when the process is asked to stop: SIGTERM (what `docker stop` and the deploy send) or
/// Ctrl-C. On a platform with no SIGTERM only Ctrl-C ends it.
pub async fn termination_requested() {
    #[cfg(unix)]
    {
        use tokio::signal::unix::{signal, SignalKind};
        let mut term = signal(SignalKind::terminate()).expect("SIGTERM handler");
        tokio::select! {
            _ = term.recv() => info!("SIGTERM received"),
            _ = tokio::signal::ctrl_c() => info!("Ctrl-C received"),
        }
    }
    #[cfg(not(unix))]
    {
        let _ = tokio::signal::ctrl_c().await;
        info!("Ctrl-C received");
    }
}

/// Returns once `open_rooms` reports none, polling it every `poll`. Logs the count when it first
/// reads one and each time it changes, so a replica kept alive by a call says so and says how many.
pub async fn wait_until_drained(open_rooms: impl Fn() -> usize, poll: Duration) {
    let mut last = usize::MAX;
    loop {
        let open = open_rooms();
        if open == 0 {
            info!("Drained: no room is open, exiting");
            return;
        }
        if open != last {
            info!("Draining: {open} room(s) still open, the listener is closed");
            last = open;
        }
        tokio::time::sleep(poll).await;
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};
    use std::sync::Arc;

    /// With no room open the wait returns at once.
    #[tokio::test]
    async fn returns_immediately_when_nothing_is_open() {
        wait_until_drained(|| 0, Duration::from_millis(5)).await;
    }

    /// With rooms open it does NOT return, and it returns when the last one closes.
    #[tokio::test]
    async fn waits_for_the_last_room() {
        let open = Arc::new(AtomicUsize::new(2));
        let reader = open.clone();
        let waiter = tokio::spawn(wait_until_drained(
            move || reader.load(Ordering::SeqCst),
            Duration::from_millis(5),
        ));
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiter.is_finished(), "left with two rooms open");
        open.store(1, Ordering::SeqCst);
        tokio::time::sleep(Duration::from_millis(50)).await;
        assert!(!waiter.is_finished(), "left with one room open");
        open.store(0, Ordering::SeqCst);
        waiter.await.expect("the wait ends once drained");
    }
}
