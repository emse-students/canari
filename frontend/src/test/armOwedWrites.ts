import { setCurrentUserId } from '$lib/stores/userState.svelte';
import { resetOwedWritesForTest } from '$lib/utils/chat/owedWrites';
import { registerOwedWriteHandlers } from '$lib/utils/chat/owedWriteHandlers';

/**
 * Brings a component test to the state of a signed-in session: the durable owed-writes ledger empty,
 * every handler registered (what `OwedWritesService` does at session start) and `userId` the current
 * account. A surface that OWES its write (a post edit, a bio) is only testable with this. The caller
 * mocks `$lib/utils/chat/channelCrypto` and `$lib/utils/chat/messaging` as the owed-write tests do.
 */
export function armOwedWrites(userId: string): void {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(userId);
}

/** Undoes {@link armOwedWrites}. */
export function disarmOwedWrites(): void {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
}
