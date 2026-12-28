import { SvelteSet } from 'svelte/reactivity';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * THE CONVERSATIONS THIS DEVICE WILL NOT HEAL ANY MORE, BECAUSE THE BASE IT WOULD HEAL FROM CARRIES
 * ANOTHER CONVERSATION KIND THAN THE ONE IT HOLDS (mls-core `check_held_kind`, review of #5499).
 *
 * A TERMINAL STATE, and the reason it is a state: the server cannot read the kind, so it keeps
 * serving the rewritten base, and an honest member re-adding this device only sends another Welcome
 * the device refuses. Without an end the recovery asks again every cadence for ever (one honest
 * commit a minute, burned KeyPackages, one ERROR line per pass). The end is DURABLE (localStorage,
 * per account), so a reload does not restart the loop, and it is NOT a clock: it lasts until the
 * conversation is healthy ({@link clearKindRewriteRefused}, from `cancelReAdd`) or deleted.
 *
 * The user sees a calm, neutral notice (`chat_kind_rewrite_refused`); the detail is in the logs only.
 * Reactive.
 */
const refused = new SvelteSet<string>();
let boundAccount: string | null = null;

function persist(userId: string): void {
  try {
    localStorage.setItem(ACCOUNT_KEY.kindRewriteRefused(userId), JSON.stringify([...refused]));
  } catch (e) {
    console.error(`[KIND_REWRITE] refusal not persisted, a reload would heal again: ${String(e)}`);
  }
}

/** Binds the set to `userId` (read once per account). */
export function loadKindRewriteRefused(userId: string): void {
  if (boundAccount === userId) return;
  boundAccount = userId;
  refused.clear();
  try {
    const raw = localStorage.getItem(ACCOUNT_KEY.kindRewriteRefused(userId));
    const ids: unknown = raw ? JSON.parse(raw) : [];
    if (Array.isArray(ids)) for (const id of ids) if (typeof id === 'string') refused.add(id);
  } catch (e) {
    console.error(
      `[KIND_REWRITE] refusal list unreadable, the heal is attempted again: ${String(e)}`
    );
  }
}

/**
 * Notes that the heal of `groupId` was refused. Logged ONCE, at ERROR, group id only: returns
 * whether it was new.
 */
export function noteKindRewriteRefused(userId: string, groupId: string): boolean {
  loadKindRewriteRefused(userId);
  if (refused.has(groupId)) return false;
  refused.add(groupId);
  persist(userId);
  console.error(
    `[KIND_REWRITE] ${groupId.slice(0, 8)}... the base this device would heal from carries another conversation kind than the one it holds - not healed, not asked again`
  );
  return true;
}

/** Whether the heal of `groupId` ended on a refused kind. Reactive. */
export function isKindRewriteRefused(groupId: string): boolean {
  return refused.has(groupId);
}

/** Takes the refusal down: the conversation is healthy again, or gone. */
export function clearKindRewriteRefused(groupId: string): void {
  if (!refused.delete(groupId) || boundAccount === null) return;
  persist(boundAccount);
}

/** Forgets every refusal in memory (sign-out, tests). The durable list is untouched. */
export function resetKindRewriteRefused(): void {
  refused.clear();
  boundAccount = null;
}
