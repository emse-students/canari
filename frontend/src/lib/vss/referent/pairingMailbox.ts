/**
 * The client of the pairing mailbox (`/api/vss/pairing/`, signed in): the PC claims its address, polls
 * and acknowledges; the phone claims the same address (idempotent, same account) before it signs and
 * posts the sealed anchor. The server keeps opaque bytes for minutes (docs/wiki/protocols/vss-referent-pc.md,
 * "What happens under the QR"). Every answer is typed AT THE THROW from the status and code the server
 * chose, never from a sentence.
 */
import { apiFetch, type ApiFetchOptions } from '$lib/utils/apiFetch';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { socialUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';

/**
 * What a claim answered. ONLY THE PC CLAIMS: a claim inserts a row, and the server cannot tell the PC's row from
 * a phone's of the same account, so a phone that claimed would leave a live row a second scan then "joins".
 * - `claimed`: a fresh claim (or a reloaded PC's own live one).
 * - `replaced-expired`: it replaced this account's expired pairing: the PC's anchor may be lost.
 * - `taken`: another account's address (409 `pairing-taken`): the secret is dead.
 */
export type ClaimOutcome = 'claimed' | 'replaced-expired' | 'taken';

/**
 * Whether a refusal is the server's ANSWER (403, 404, 409 and 429 `Too Many Requests`): repeating the same
 * request at once cannot change it, unlike a failed fetch. A 429 asks for a back-off, not a retry.
 */
export function isMailboxAnswer(e: unknown): boolean {
  return e instanceof ApiRefusalError && [403, 404, 409, 429].includes(e.status);
}

/** What a read answered: the server's own word on expiry, never a client clock. */
export type MailboxRead =
  | { state: 'live'; messages: Uint8Array[] }
  | { state: 'expired' | 'none'; messages: [] };

function root(): string {
  const origin = socialUrl();
  return origin ? `${origin}/api/vss` : '/api/vss';
}

function fromBase64(text: string): Uint8Array {
  const raw = atob(text);
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
}

function toBase64(bytes: Uint8Array): string {
  let raw = '';
  for (const b of bytes) raw += String.fromCharCode(b);
  return btoa(raw);
}

async function send(url: string, init?: ApiFetchOptions): Promise<Response> {
  const res = await apiFetch(url, init);
  if (!res.ok) throw await refusalFromResponse(res, 'The pairing mailbox refused');
  return res;
}

/**
 * Claims `address` for this account, BEFORE the PC draws its QR and before the phone signs. A 409
 * `pairing-taken` is an ANSWER (`taken`): the caller discards `s` and never claims it again.
 */
export async function claimPairing(address: string): Promise<ClaimOutcome> {
  Log.d('VSS', 'pairing: claiming the mailbox');
  try {
    const res = await send(`${root()}/pairing/${encodeURIComponent(address)}/claim`, {
      method: 'POST',
    });
    const body: { state?: string } = await res.json();
    if (body.state === 'replaced-expired') {
      Log.d('VSS', 'pairing: the claim replaced an expired pairing');
      return 'replaced-expired';
    }
    return 'claimed';
  } catch (e) {
    if (e instanceof ApiRefusalError && e.status === 409 && e.code === 'pairing-taken') {
      Log.w('VSS', "pairing: the address is another account's - the secret is discarded");
      return 'taken';
    }
    throw e;
  }
}

/**
 * The phone's JOIN, which never creates a row: true only when a LIVE claim of this account already stands
 * (the PC opened it, since a phone never does). A read of an absent or expired address is `none` or `expired`,
 * and inserts nothing, so a stale QR scanned twice finds nobody both times.
 */
export async function joinPairing(address: string): Promise<boolean> {
  Log.d('VSS', "pairing: looking for the PC's live claim");
  const read = await readPairing(address);
  if (read.state !== 'live')
    Log.w('VSS', `pairing: no live claim (${read.state}) - the PC is not waiting`);
  return read.state === 'live';
}

/** Leaves one sealed message (the phone). The same bytes again are kept once, so a retry resends them. */
export async function postPairing(address: string, message: Uint8Array): Promise<void> {
  Log.d('VSS', 'pairing: posting the sealed anchor');
  await send(`${root()}/pairing/${encodeURIComponent(address)}`, {
    method: 'POST',
    body: JSON.stringify({ message: toBase64(message) }),
  });
}

/** Reads the messages so far (the PC). Idempotent until the acknowledgement or the expiry. */
export async function readPairing(address: string): Promise<MailboxRead> {
  const res = await send(`${root()}/pairing/${encodeURIComponent(address)}`);
  const body: { state: 'live' | 'expired' | 'none'; messages: string[] } = await res.json();
  if (body.state === 'live') return { state: 'live', messages: body.messages.map(fromBase64) };
  return { state: body.state, messages: [] };
}

/** Tells the server the PC took its messages: they are deleted. Idempotent. */
export async function ackPairing(address: string): Promise<void> {
  Log.d('VSS', 'pairing: acknowledging');
  await send(`${root()}/pairing/${encodeURIComponent(address)}/ack`, { method: 'POST' });
}
