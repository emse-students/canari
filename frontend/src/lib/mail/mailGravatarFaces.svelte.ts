import { SvelteMap } from 'svelte/reactivity';
import { apiFetch } from '$lib/utils/apiFetch';
import { deliveryUrl } from '$lib/utils/apiUrl';
import { Log } from '$lib/utils/Log';
import { registerPerReaderCache } from '$lib/utils/sharedCache';
import { normalizeMailAddress } from './eligibility';

/**
 * THE GRAVATAR OF A MAIL SENDER WHO IS NO CANARI MEMBER, ASKED OF CANARI AND NEVER OF GRAVATAR
 * (docs/wiki/mail-client.md#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30).
 *
 * The device hashes the sender's address (SHA-256 of the trimmed, lowercased address - the key
 * Gravatar takes) and asks chat-delivery's `GET /api/mls/mail/gravatar?h=<hash>`, which asks
 * Gravatar and caches its answer. So no address leaves the device, and Gravatar never sees the
 * reader's address nor when a mail is read: it sees Canari's server and the hash.
 *
 * - ONLY A FACE ON SCREEN ASKS (`MailSenderAvatar`, near the viewport), and only once the Canari
 *   answer said "no member" - the Canari face comes first (D13).
 * - FETCHED WITH THE BEARER, NEVER AS AN `<img src>`: the route counts per account. The bytes become an
 *   object URL, revoked when forgotten.
 * - NO CLOCK. An answer - a face, or none - is held for the life of the page, keyed by the normalised
 *   address, and forgotten when the signed-in reader changes (`registerPerReaderCache`). A failure is
 *   held as "none" too, said once per status: Gravatar or the relay failing gives the initials until
 *   the next load, never a retry loop.
 * - AT MOST {@link MAX_IN_FLIGHT} REQUESTS AT ONCE: a screen of fifty rows is a queue, not a burst
 *   against the account's quota.
 */

/** Requests out at once, at most; the rest wait in order. */
export const MAX_IN_FLIGHT = 4;

/** normalised address -> an object URL of the face, or `null` when there is none. */
const faces = new SvelteMap<string, string | null>();
/** Addresses asked or waiting. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const pending = new Set<string>();
/** Addresses waiting for a free slot, in the order they were wanted. */
const queue: string[] = [];
let inFlight = 0;
/** Bumped by every forget: an answer to a request sent before it is dropped. */
let generation = 0;
/** The failure statuses already said in this page (a failure is a signal, said once). */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const failuresSaid = new Set<string>();

registerPerReaderCache(forgetMailGravatarFaces);

/** The lowercase hex SHA-256 of the normalised `address`: Gravatar's key, and the relay's. */
export async function gravatarHashOf(address: string): Promise<string> {
  const bytes = new TextEncoder().encode(normalizeMailAddress(address));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * The Gravatar face of `address`: an object URL, `null` when it has none, `undefined` while nobody
 * has answered. Reactive.
 */
export function gravatarFaceOf(address: string | null | undefined): string | null | undefined {
  if (!address) return null;
  return faces.get(normalizeMailAddress(address));
}

/** Asks for the face of `address` - a no-op when already answered, asked or waiting. */
export function wantGravatar(address: string | null | undefined): void {
  if (!address) return;
  const key = normalizeMailAddress(address);
  if (faces.has(key) || pending.has(key)) return;
  pending.add(key);
  queue.push(key);
  pump();
}

/** Starts queued requests while a slot is free. */
function pump(): void {
  while (inFlight < MAX_IN_FLIGHT && queue.length > 0) {
    const key = queue.shift()!;
    inFlight++;
    void askOnce(key).finally(() => {
      inFlight--;
      pump();
    });
  }
}

async function askOnce(key: string): Promise<void> {
  const sentIn = generation;
  let face: string | null = null;
  try {
    const hash = await gravatarHashOf(key);
    const res = await apiFetch(`${deliveryUrl()}/api/mls/mail/gravatar?h=${hash}`);
    if (res.ok) {
      face = URL.createObjectURL(await res.blob());
    } else if (res.status !== 404) {
      // 404 is an ANSWER (no Gravatar). Anything else is the relay or Gravatar failing: the initials,
      // said once per status in this page.
      sayFailure(`status ${res.status}`);
    }
  } catch (err) {
    sayFailure(err instanceof Error ? err.name : 'error');
  }
  if (sentIn !== generation) {
    if (face) URL.revokeObjectURL(face);
    return;
  }
  pending.delete(key);
  faces.set(key, face);
}

function sayFailure(what: string): void {
  if (failuresSaid.has(what)) return;
  failuresSaid.add(what);
  Log.w(
    'MAIL-FACE',
    `ERROR: FALLBACK to initials - a sender's Gravatar was not answered (${what}); said once`
  );
}

/** Forgets every face and revokes its object URL: a new reader, or a test. */
export function forgetMailGravatarFaces(): void {
  generation++;
  for (const url of faces.values()) if (url) URL.revokeObjectURL(url);
  faces.clear();
  pending.clear();
  queue.length = 0;
  failuresSaid.clear();
}
