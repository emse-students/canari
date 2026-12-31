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
 * What a claim answered:
 * - `joined`: this account's LIVE claim already stood, so the PC that opened it is waiting. The ONLY answer
 *   on which a phone signs.
 * - `claimed`: this call opened a fresh claim (a PC claims before it draws its QR; a phone scanning a stale
 *   QR finds the PC gone). No PC is waiting.
 * - `replaced-expired`: it replaced this account's expired pairing: the PC's anchor may be lost.
 * - `taken`: another account's address (409 `pairing-taken`): the secret is dead.
 */
export type ClaimOutcome = 'claimed' | 'joined' | 'replaced-expired' | 'taken';

/**
 * Whether a refusal is the server's ANSWER (404 `not-claimed`, 403 `not-your-mailbox`, 409 `mailbox-full`,
 * `pairing-taken`): repeating the same request cannot change it, unlike a failed fetch.
 */
export function isMailboxAnswer(e: unknown): boolean {
  return e instanceof ApiRefusalError && [403, 404, 409].includes(e.status);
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
    if (body.state === 'replaced-expired' || body.state === 'joined') {
      Log.d('VSS', `pairing: the claim answered ${body.state}`);
      return body.state;
    }
    if (body.state !== 'claimed') {
      Log.w('VSS', 'pairing: an unknown claim state is read as a fresh claim (nobody waiting)');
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
