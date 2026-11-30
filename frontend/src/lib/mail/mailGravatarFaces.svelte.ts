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
 * - THE SWITCH IS READ AT EVERY STEP (review of #4323): each ask carries the reader's switch, read
 *   again before the request leaves; switching OFF (`stopMailGravatarAsks`) drops the queue and
 *   aborts what is in flight, so no hash leaves the device after the gesture.
 * - A 429 (our own limiter) IS NOT AN ANSWER about the sender: nothing is held, and the face asks
 *   again the next time it is drawn.
 */

/** Requests out at once, at most; the rest wait in order. */
export const MAX_IN_FLIGHT = 4;

/** normalised address -> an object URL of the face, or `null` when there is none. */
const faces = new SvelteMap<string, string | null>();
/** Addresses asked or waiting. */
// eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a screen
const pending = new Set<string>();
/** One ask: the address, and the reader's switch as it stands NOW (read again before sending). */
interface Ask {
  key: string;
  stillWanted: () => boolean;
}
/** Asks waiting for a free slot, in the order they were wanted. */
const queue: Ask[] = [];
let inFlight = 0;
/** Aborts the requests in flight: a forget or the switch turned off. */
let aborter = new AbortController();
/** Bumped by every forget or stop: an answer to a request sent before it is dropped. */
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

/**
 * Asks for the face of `address` - a no-op when already answered, asked or waiting, or when
 * `stillWanted` (the reader's switch) says no. `stillWanted` is read again before the request leaves.
 */
export function wantGravatar(address: string | null | undefined, stillWanted: () => boolean): void {
  if (!address) return;
  const key = normalizeMailAddress(address);
  if (faces.has(key) || pending.has(key)) return;
  if (!stillWanted()) {
    Log.d('MAIL-FACE', 'a Gravatar was not asked: the switch is off');
    return;
  }
  pending.add(key);
  queue.push({ key, stillWanted });
  Log.d('MAIL-FACE', `a Gravatar is wanted (${queue.length} waiting, ${inFlight} out)`);
  pump();
}

/** Starts queued asks while a slot is free, dropping those whose switch has turned off. */
function pump(): void {
  while (inFlight < MAX_IN_FLIGHT && queue.length > 0) {
    const ask = queue.shift()!;
    if (!ask.stillWanted()) {
      Log.d('MAIL-FACE', 'a queued Gravatar was dropped: the switch is off');
      pending.delete(ask.key);
      continue;
    }
    inFlight++;
    void askOnce(ask).finally(() => {
      inFlight--;
      pump();
    });
  }
}

async function askOnce({ key, stillWanted }: Ask): Promise<void> {
  const sentIn = generation;
  const signal = aborter.signal;
  let face: string | null = null;
  try {
    const hash = await gravatarHashOf(key);
    // The switch, read again: the hash is computed, but nothing has left the device yet.
    if (sentIn !== generation || !stillWanted()) {
      Log.d('MAIL-FACE', 'a Gravatar was not sent: switched off or forgotten meanwhile');
      if (sentIn === generation) pending.delete(key);
      return;
    }
    const res = await apiFetch(`${deliveryUrl()}/api/mls/mail/gravatar?h=${hash}`, { signal });
    if (res.status === 429) {
      // Our own limiter, not an answer about this sender: nothing held, asked again when drawn.
      sayFailure('status 429');
      if (sentIn === generation) pending.delete(key);
      return;
    }
    if (res.ok) {
      face = URL.createObjectURL(await res.blob());
    } else if (res.status !== 404) {
      // 404 is an ANSWER (no Gravatar). Anything else is the relay or Gravatar failing: the initials,
      // said once per status in this page.
      sayFailure(`status ${res.status}`);
    }
  } catch (err) {
    if (sentIn !== generation) {
      Log.d('MAIL-FACE', 'a Gravatar request was aborted: switched off or forgotten');
      return;
    }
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

/** Drops every waiting ask and aborts those in flight; answers already held stay. */
function abandonAsks(): void {
  generation++;
  aborter.abort();
  aborter = new AbortController();
  pending.clear();
  queue.length = 0;
}

/**
 * The switch turned OFF: nothing waiting is sent and nothing in flight is kept
 * (`mailGravatarSwitch.svelte.ts`). The faces already held stay, unshown while the switch is off.
 */
export function stopMailGravatarAsks(): void {
  Log.i('MAIL-FACE', `Gravatar asks stopped: ${queue.length} waiting dropped, ${inFlight} aborted`);
  abandonAsks();
}

/** Forgets every face and revokes its object URL: a new reader, or a test. */
export function forgetMailGravatarFaces(): void {
  abandonAsks();
  for (const url of faces.values()) if (url) URL.revokeObjectURL(url);
  faces.clear();
  failuresSaid.clear();
}
