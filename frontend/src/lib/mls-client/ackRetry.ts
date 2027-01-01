import { assertAnsweredByApi } from '$lib/utils/apiJson';
import {
  guardedStorage,
  guardedStorageRead,
  sessionStorageOrNull,
} from '$lib/utils/browserStorage';
import { errorName } from '$lib/utils/errorName';
import { Log } from '$lib/utils/Log';

const PENDING_ACK_STORAGE_KEY = 'canari_pending_message_acks';
const ACK_BACKOFF_MS = [500, 2000, 5000] as const;

/**
 * The longest one ACK attempt may stay on the wire before it is abandoned and retried.
 *
 * A HANG-GUARD, IN THE SHAPE `PENDING_PAGE_STALL_MS` ALREADY USES, and it became load-bearing the
 * day the pull started waiting for this request. Until then a wedged ack was harmless: every call
 * site `void`s it, so a promise that never settled cost nothing. `fetchPendingMessages` now awaits
 * `ackInFlight` to stop a pull overtaking this device's own acknowledgement - which means a request
 * with no deadline is no longer a hung request, it is a stalled MAILBOX, and every later ack behind
 * it in the chain is stalled too.
 *
 * A RETRY LOOP IS NOT A DEADLINE. The four attempts here bound how many times this gives up, never
 * how long one of them may take, and the difference is the whole failure: `fetch` waits on an open
 * socket indefinitely. What this number has to exceed is a round trip to the history service under
 * load, and ten seconds of total silence is already pathological - the same argument, and the same
 * value, as the pull's own guard.
 */
const ACK_ATTEMPT_TIMEOUT_MS = 10_000;

interface PendingAckPayload {
  userId: string;
  deviceId: string;
  messageIds: string[];
}

/** Reads persisted ACK ids from sessionStorage (survives reload). */
export function readPersistedPendingAcks(): PendingAckPayload | null {
  const storage = sessionStorageOrNull('ackRetry');
  if (!storage) return null;
  const raw = guardedStorageRead(
    'ackRetry',
    'reading the pending acks',
    'none are re-sent after this reload; the server re-delivers them',
    () => storage.getItem(PENDING_ACK_STORAGE_KEY),
    null
  );
  if (!raw) return null;
  try {
    return JSON.parse(raw) as PendingAckPayload;
  } catch (e) {
    Log.w('ackRetry', 'the persisted pending acks are not JSON - dropped', errorName(e));
    return null;
  }
}

function persistPendingAcks(payload: PendingAckPayload | null): void {
  const storage = sessionStorageOrNull('ackRetry');
  if (!storage) return;
  guardedStorage(
    'ackRetry',
    'persisting the pending acks',
    'none are re-sent after a reload; the server re-delivers them',
    () => {
      if (!payload || payload.messageIds.length === 0) storage.removeItem(PENDING_ACK_STORAGE_KEY);
      else storage.setItem(PENDING_ACK_STORAGE_KEY, JSON.stringify(payload));
    }
  );
}

/**
 * Drops any persisted pending ACKs. Call on logout / user switch so a different
 * user can't have the previous user's message ids ACKed under their identity.
 */
export function clearPersistedPendingAcks(): void {
  persistPendingAcks(null);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Most ids one ACK request carries. THE EDGE WAF REFUSES A JSON BODY OF MORE THAN 1000 LEAVES with
 * an HTML 403 (`jsonLeafBudget.ts`, 2026-12-09), and a device catching up on a backlog (5 526 rows
 * measured) acknowledges thousands of ids at once: unchunked, every attempt was refused, the ids
 * were persisted and merged with the next session's, and the mailbox never shrank. Each id is one
 * leaf; the two identity fields add two.
 */
export const ACK_CHUNK_IDS = 500;

/** One chunk with exponential backoff: true once the server acknowledged it. */
async function ackChunk(
  historyUrl: string,
  headers: Record<string, string>,
  payload: PendingAckPayload,
  log?: (msg: string) => void
): Promise<boolean> {
  for (let attempt = 0; attempt <= ACK_BACKOFF_MS.length; attempt++) {
    try {
      // `AbortController` AND NOT `AbortSignal.timeout`, which the oldest WKWebView this ships to
      // does not have - and a missing static here would throw before the request was even made.
      const giveUp = new AbortController();
      const abandon = setTimeout(() => giveUp.abort(), ACK_ATTEMPT_TIMEOUT_MS);
      let res: Response;
      try {
        res = await fetch(`${historyUrl}/api/mls/messages/ack`, {
          method: 'POST',
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          keepalive: true,
          signal: giveUp.signal,
        });
      } finally {
        clearTimeout(abandon);
      }
      if (res.ok) {
        // A portal's `200` acknowledged nothing: `NotFromApiError` lands in the catch below as a
        // failed attempt, so the ids are retried and then persisted, never forgotten.
        assertAnsweredByApi(res, 'POST /api/mls/messages/ack');
        return true;
      }
      log?.(`[ACK] HTTP ${res.status} attempt ${attempt + 1}`);
    } catch (e) {
      log?.(`[ACK] failed attempt ${attempt + 1}: ${String(e)}`);
    }
    if (attempt < ACK_BACKOFF_MS.length) {
      await sleep(ACK_BACKOFF_MS[attempt]);
    }
  }

  return false;
}

/**
 * POSTs message ACKs in chunks of {@link ACK_CHUNK_IDS}, each with exponential backoff; the ids a
 * failed chunk and every chunk after it still owe are persisted for the next session.
 *
 * @returns the ids STILL OWED to the server (persisted for retry, which a tab close forgets): empty
 *   when every one was acknowledged. The caller that keeps its own record of what is owed
 *   (`BaseMlsService`'s ack-owed ledger) drops an id only once it is not in this list.
 */
export async function ackMessagesWithRetry(
  historyUrl: string,
  headers: Record<string, string>,
  body: PendingAckPayload,
  log?: (msg: string) => void
): Promise<string[]> {
  const persisted = readPersistedPendingAcks();
  const messageIds = [...new Set([...(persisted?.messageIds ?? []), ...body.messageIds])];
  if (messageIds.length === 0) return [];

  for (let i = 0; i < messageIds.length; i += ACK_CHUNK_IDS) {
    const chunk = { ...body, messageIds: messageIds.slice(i, i + ACK_CHUNK_IDS) };
    if (await ackChunk(historyUrl, headers, chunk, log)) continue;
    const owed = messageIds.slice(i);
    persistPendingAcks({ ...body, messageIds: owed });
    log?.(`[ACK] ${owed.length} id(s) persisted for retry on next connect`);
    return owed;
  }
  persistPendingAcks(null);
  log?.(`[ACK] ${messageIds.length} message(s) acknowledged`);
  return [];
}
