import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';
import { resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';

/**
 * What the app's session start does for the durable owed-writes base, for a component test whose
 * taps now go through it: a clean ledger, the handlers bound, and the account signed in.
 */
export function signInForOwedWrites(userId: string): void {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(userId);
}

/** Undoes {@link signInForOwedWrites}. */
export function signOutOfOwedWrites(): void {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
}
