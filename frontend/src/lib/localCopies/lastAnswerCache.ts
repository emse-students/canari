import {
  localCopiesAccess,
  onLocalCopiesOpen,
  readLocalCopy,
  writeLocalCopy,
} from '$lib/localCopies/localCopyStore.svelte';
import type { FeedStoreAccess } from '$lib/posts/feedStore';
import { onPeerNamesEnded } from '$lib/utils/users/peerNameDirectory';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

/**
 * THE LAST GOOD ANSWER OF A SCREEN, KEPT ON THE DEVICE - the one shared primitive (offline audit,
 * rows 27, 30, 35, 38).
 *
 * A screen that asks the server on every open and keeps nothing opens on NOTHING with no network.
 * This is the key -> value list those screens share: ONE slot of the account's sealed store
 * (`localCopyStore`, device key, the peer-name epoch), newest first, at most `max` keys, the oldest
 * leaving. The lifetime is the store's: a sign-out or a change of account empties the memory list
 * synchronously and the sealed row is deleted unread (charter, principle 1: only what this reader
 * was already shown, and gone with the account).
 *
 * THE CALLER'S CONTRACT, which is what keeps a copy from becoming a path: `remember` after every
 * ANSWER, `recall` only after a TRANSPORT failure ({@link isTransportFailure}), and the screen says
 * it is showing a saved copy. A status is an answer and is never covered by a copy.
 *
 * One cache per slot, created once at module level by the screen's own model.
 */
export interface LastAnswerCache<T> {
  /** The stored answer for `key`, or `null` (none, or no key in hand). Never rejects. */
  recall(key: string): Promise<T | null>;
  /** Keeps `value` as the newest answer for `key` and seals the list. A no-op without a key. */
  remember(key: string, value: T): Promise<void>;
  /** Forgets one key. */
  forget(key: string): void;
}

/** The settings of one cache. */
export interface LastAnswerCacheOptions<T> {
  /** The sealed slot, `copy:<name>`. */
  slot: string;
  /** Answers kept, newest first. */
  max: number;
  /** Narrows a stored value to what this build draws; a value it refuses is deleted unread. */
  parse: (value: unknown) => T | null;
}

/**
 * Whether a failed request says NOTHING about the data: no answer came (a dead network, a captive
 * portal) or the edge answered in the app's place. A status the app itself chose below 500 is an
 * answer (401/403 included) and must reach the reader as such, never be covered by a copy.
 */
export function isTransportFailure(error: unknown): boolean {
  if (error instanceof ApiRefusalError) return error.origin === 'edge' || error.status >= 500;
  const status = (error as { status?: unknown } | null)?.status;
  if (typeof status === 'number') return status >= 500;
  return true;
}

/** Creates the cache of one slot. */
export function createLastAnswerCache<T>(opts: LastAnswerCacheOptions<T>): LastAnswerCache<T> {
  const label = `[LAST-ANSWER ${opts.slot}]`;
  /** Key -> value in insertion order: the oldest is the first key. */
  let entries = new Map<string, T>();
  let entriesOwner: string | null = null;
  let loaded: Promise<void> | null = null;
  let scheduled = false;

  function trim(): void {
    while (entries.size > opts.max) entries.delete(entries.keys().next().value as string);
  }

  function scheduleWrite(): void {
    if (scheduled) return;
    scheduled = true;
    // One write per task however many answers landed in it (a microtask, never a timer).
    queueMicrotask(() => {
      scheduled = false;
      const access = localCopiesAccess();
      if (!access || entriesOwner !== access.userId) return;
      void writeLocalCopy(opts.slot, {
        items: [...entries.entries()].reverse().map(([key, value]) => ({ key, value })),
      });
    });
  }

  function ensureLoaded(access: FeedStoreAccess): Promise<void> {
    if (loaded && entriesOwner === access.userId) return loaded;
    entries = new Map();
    entriesOwner = access.userId;
    loaded = readLocalCopy(access, opts.slot, (body) => {
      const list = (body as { items?: unknown } | null)?.items;
      if (!Array.isArray(list)) return null;
      const out: { key: string; value: T }[] = [];
      for (const item of list) {
        const key = (item as { key?: unknown } | null)?.key;
        const value = opts.parse((item as { value?: unknown } | null)?.value);
        if (typeof key !== 'string' || value === null) return null;
        out.push({ key, value });
      }
      return out;
    }).then((stored) => {
      if (entriesOwner !== access.userId) return;
      // Stored newest first; an answer remembered since the launch is fresher and stays.
      for (const item of (stored ?? []).slice(0, opts.max).reverse()) {
        if (!entries.has(item.key)) entries.set(item.key, item.value);
      }
      trim();
      console.log(`${label} ${stored?.length ?? 0} answer(s) read from the device`);
    });
    return loaded;
  }

  onPeerNamesEnded(() => {
    entries = new Map();
    entriesOwner = null;
    loaded = null;
  });

  onLocalCopiesOpen((access) => {
    if (entriesOwner !== access.userId) {
      entries = new Map();
      loaded = null;
      entriesOwner = access.userId;
    } else if (entries.size > 0) {
      scheduleWrite(); // the key changed: seal what is held under it
    }
    void ensureLoaded(access);
  });

  return {
    async recall(key) {
      const access = localCopiesAccess();
      if (!access) {
        console.log(`${label} recall ${key}: no key in hand`);
        return null;
      }
      await ensureLoaded(access);
      if (localCopiesAccess()?.userId !== access.userId) return null;
      const hit = entries.get(key) ?? null;
      console.log(`${label} recall ${key}: ${hit === null ? 'none stored' : 'served'}`);
      return hit;
    },
    async remember(key, value) {
      const access = localCopiesAccess();
      if (!access) return;
      await ensureLoaded(access);
      if (localCopiesAccess()?.userId !== access.userId) return;
      entries.delete(key);
      entries.set(key, value);
      trim();
      scheduleWrite();
    },
    forget(key) {
      if (entries.delete(key)) scheduleWrite();
    },
  };
}
