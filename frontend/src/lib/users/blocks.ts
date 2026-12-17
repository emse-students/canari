import { apiFetch, type ApiFetchOptions } from '$lib/utils/apiFetch';
import { coreUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { currentUserId } from '$lib/stores/userState.svelte';

/** One person the signed-in user has blocked. */
export interface BlockedUser {
  userId: string;
  displayName: string | null;
  createdAt: string;
}

/**
 * The `code` a server sends when a mutation is refused because a block stands between two people.
 *
 * Both refusing services answer with it - `addGroupMember` in chat-delivery-service and the salon
 * invitation in social-service - so a caller tells this refusal from any other by the code and never
 * by the wording. The message itself is deliberately neutral: it says the person cannot be added, it
 * never says who blocked whom.
 */
export const USER_BLOCKED_CODE = 'USER_BLOCKED';

/** Reads the `code` out of an error body, whatever shape the failing service answered with. */
export function refusalCodeOf(body: string): string | null {
  try {
    return (JSON.parse(body) as { code?: string }).code ?? null;
  } catch (e) {
    // Plain-text bodies come back from nginx and from some framework paths. The status still
    // classifies the failure, but a refusal that carries no code is one no caller can tell apart,
    // so it is said at a level that accuses: the upstream that answered in prose is the defect.
    console.warn(`[blocks] refusal body is not JSON, no code to read: ${body.slice(0, 120)}`, e);
    return null;
  }
}

async function request<T>(path: string, init: ApiFetchOptions = {}): Promise<T> {
  const res = await apiFetch(`${coreUrl()}${path}`, init);
  if (!res.ok) {
    throw await refusalFromResponse(res, 'blocks request refused');
  }
  return (await res.json()) as T;
}

/**
 * The one cached read of the reader's blocks, keyed by WHO is signed in so an account switch never
 * reads the previous account's list. Dropped by {@link blockUser} and {@link unblockUser} (the only
 * writers on this device) and by a failed read, so it is never staler than the last local change.
 */
let blocksCache: { owner: string | null; rows: Promise<BlockedUser[]> } | null = null;

/** Listeners told that the reader's blocks changed here (see {@link onBlocksChanged}). */
const blockListeners = new Set<() => void>();

/**
 * Runs `listener` after every {@link blockUser} and {@link unblockUser} on this device - for state
 * derived from the blocks (the follow chips' ledger: a block severs both follows server-side).
 * Returns the unsubscribe.
 */
export function onBlocksChanged(listener: () => void): () => void {
  blockListeners.add(listener);
  return () => blockListeners.delete(listener);
}

function notifyBlocksChanged(): void {
  for (const l of blockListeners) {
    try {
      l();
    } catch (e) {
      Log.d('blocks.notifyBlocksChanged listener failed', e);
    }
  }
}

/**
 * The people the signed-in user has blocked, newest first. Cached (see above); `fresh` bypasses
 * the cache for a screen whose whole job is to show the truth, such as the blocked-accounts list.
 */
export async function listBlockedUsers({ fresh = false }: { fresh?: boolean } = {}): Promise<
  BlockedUser[]
> {
  const owner = currentUserId() ?? null;
  if (!fresh && blocksCache && blocksCache.owner === owner) return blocksCache.rows;
  Log.d('blocks.listBlockedUsers', { fresh });
  const rows = request<BlockedUser[]>('/api/users/me/blocks');
  // Every answer is kept sealed, so a saved copy of a screen of people can hide them offline.
  void rows
    // Loaded on demand: the copy module reaches the owed-writes base, which reaches this module back.
    .then(async (list) => {
      const { rememberBlockedIds } = await import('$lib/users/blockedIdsCopy');
      rememberBlockedIds(list.map((b) => b.userId));
    })
    .catch((e) => {
      // The read itself failing is the caller's to handle; only a failure to KEEP the copy is told here.
      Log.d('blocks.listBlockedUsers: copy not kept', e);
    });
  const entry = { owner, rows };
  blocksCache = entry;
  rows.catch(() => {
    if (blocksCache === entry) blocksCache = null;
  });
  return rows;
}

/**
 * Blocks a person. Idempotent - blocking twice is the same block.
 *
 * They are not notified, and no moderator is either. The two accounts stop finding each other in
 * target pickers, neither can open a 1-to-1 with the other and neither can pull the other into a
 * group or a private salon. Everything that already exists - conversations, groups, communities,
 * posts - is untouched.
 */
export async function blockUser(userId: string): Promise<{ ok: true }> {
  Log.d('blocks.blockUser', userId);
  blocksCache = null;
  try {
    return await request<{ ok: true }>('/api/users/me/blocks', {
      method: 'POST',
      body: JSON.stringify({ userId }),
    });
  } finally {
    notifyBlocksChanged();
  }
}

/** Lifts a block. Only the person who set it can. */
export async function unblockUser(userId: string): Promise<{ ok: true }> {
  Log.d('blocks.unblockUser', userId);
  blocksCache = null;
  try {
    return await request<{ ok: true }>(`/api/users/me/blocks/${encodeURIComponent(userId)}`, {
      method: 'DELETE',
    });
  } finally {
    notifyBlocksChanged();
  }
}

/**
 * Whether a block stands between the signed-in user and `userId`, in either direction.
 *
 * ASKED BEFORE A CONVERSATION IS BUILT, never after. The authoritative refusal lives at the
 * mutation - `addGroupMember` on chat-delivery-service answers 403 `USER_BLOCKED` - but reaching it
 * means a group has already been minted and Welcomes already delivered, which leaves a half-built
 * conversation nobody asked for. The server knows the answer up front, so the creation paths ask.
 *
 * A failure to ASK is not an answer: this throws rather than returning `false`, so a caller cannot
 * mistake an unreachable core-service for "there is no block".
 */
export async function isBlockedWith(userId: string): Promise<boolean> {
  const { blocked } = await request<{ blocked: boolean }>(
    `/api/users/${encodeURIComponent(userId)}/block-status`
  );
  Log.d('blocks.isBlockedWith', { userId, blocked });
  return blocked;
}
