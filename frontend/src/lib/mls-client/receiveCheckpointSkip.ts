import { isMobileTauriRuntime } from '$lib/utils/appVersion';

/**
 * How many application FRAMES (ratchet generations) a run of live receive-only drains may leave
 * unsaved before a drain checkpoints anyway.
 *
 * ALWAYS ON NATIVE MOBILE SINCE 2026-12-26: the server switch (`checkpoint_skip_mode`) was on in
 * production from 2026-12-14 and was removed, so the deferral no longer waits for an answer.
 *
 * THE MEASURED VALUE, AND A COUNT, NEVER A CLOCK. The Mi 9T crash measurement of 2026-10-22 ran
 * K = 20 and K = 100 (6 valid trials, up to 60 skipped frames: 0 lost, 0 `live-ahead`, 0 duplicates,
 * 0 unreadable). The bound it must stay under is the sender ratchet window
 * (`maximum_forward_distance` = 2000, mls-core `group.rs`): the worst case is K - 1 skipped frames
 * plus the drain that reaches K, which checkpoints but loses its own frames to a kill DURING it - so
 * a drain of up to ~1900 frames is still recovered by moving the ratchet forward
 * (docs/wiki/open-questions.md, the checkpoint-skip section).
 */
export const RECEIVE_CHECKPOINT_SKIP_BUDGET = 100;

/**
 * The persister's `receiveSkipBudget` for a platform: {@link RECEIVE_CHECKPOINT_SKIP_BUDGET} on a native
 * mobile build (Android or iOS Tauri), and 0 - every drain checkpoints, the behaviour every build had
 * before WP-CHECKPOINT-SKIP - otherwise.
 *
 * NATIVE MOBILE ONLY: only the phones were measured. Web and desktop open after their own row (a
 * leader tab killed with deferred generations, a follower promotion, a hard reload -
 * docs/wiki/open-questions.md). The budget is a constant, so no number the ratchet window does not
 * allow can be set.
 */
export function receiveCheckpointSkipBudget(nativeMobile: boolean): number {
  return nativeMobile ? RECEIVE_CHECKPOINT_SKIP_BUDGET : 0;
}

/** THE GETTER `setupMessageHandler` HANDS THE STATE PERSISTER, read at every drain end, on this build's platform. */
export function receiveSkipBudgetForPlatform(): number {
  return receiveCheckpointSkipBudget(isMobileTauriRuntime());
}
