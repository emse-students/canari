import { coreUrl } from '$lib/utils/apiUrl';

/**
 * THE SINGLE-USE SOCKET TICKET, CLIENT SIDE (docs/wiki/services/socket-ticket.md).
 *
 * A native socket cannot send the WebView's cookie, so it used to put the account's ACCESS token in
 * its URL. This asks core-service for a ticket instead - tied to this account, the device id it names
 * and the chat socket, valid seconds, redeemed ONCE by the gateway - so the URL carries nothing that opens
 * anything else if it is read from a log or a proxy.
 *
 * A FAILED MINT IS A TYPED FAILURE, NEVER A FALLBACK TO THE TOKEN (2026-12-31: every server refuses a
 * `?token=` with a 401). A mint that fails (a status, a transport failure, a body with no ticket) logs
 * one ERROR and throws {@link SocketTicketMintError}; the caller's own reconnect path retries the
 * mint. There is likewise no retry with anything else after the gateway answers a ticket 401 or 503
 * (docs/wiki/services/socket-ticket.md). A ticket is a secret: it is never logged.
 */

/** Why a socket credential could not be prepared; read by logs and tests, never by a decision on prose. */
export type SocketTicketMintFailure = 'status' | 'no-ticket' | 'transport' | 'stale-device';

/** The typed failure of a socket ticket mint: the socket is NOT opened, the reconnect path retries. */
export class SocketTicketMintError extends Error {
  constructor(
    readonly reason: SocketTicketMintFailure,
    readonly tag: string,
    readonly status?: number
  ) {
    super(`[${tag}] socket ticket mint failed (${reason}${status ? ` ${status}` : ''})`);
    this.name = 'SocketTicketMintError';
  }
}

/** The longest a mint may hold a socket open back. A transport ceiling, never a proof of anything. */
const SOCKET_TICKET_REQUEST_CEILING_MS = 8000;

/** A minted ticket and the device it is bound to: the open drops it if the device changed since. */
export interface SocketTicket {
  ticket: string;
  deviceId: string;
}

/** What the mint answers. */
interface SocketTicketAnswer {
  ticket?: unknown;
}

/**
 * Mints a ticket for `deviceId` with `accessToken`. Throws {@link SocketTicketMintError} (after one
 * ERROR) when it cannot: a status, a transport failure, a body with no ticket.
 */
export async function mintSocketTicket(
  accessToken: string,
  deviceId: string,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  console.debug(`[WS] asking a socket ticket for device ${deviceId}`);
  return await requestTicket(accessToken, { deviceId }, 'WS', fetchImpl);
}

/**
 * Mints the ticket for the mail relay socket (`sock: "mail"`): bound to the account and to the relay,
 * with no device (that socket has none). Throws {@link SocketTicketMintError} when it cannot.
 */
export async function mintMailRelayTicket(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  console.debug('[MAIL-RELAY] asking a relay socket ticket');
  return await requestTicket(accessToken, { sock: 'mail' }, 'MAIL-RELAY', fetchImpl);
}

/**
 * Mints the ticket for the call signalling socket (`sock: "call"`, `/api/call`): bound to the account
 * and to that socket, with no device. Throws {@link SocketTicketMintError} when it cannot.
 */
export async function mintCallSocketTicket(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
  budgetMs?: number
): Promise<string> {
  console.debug('[CALL] asking a call socket ticket');
  return await requestTicket(accessToken, { sock: 'call' }, 'CALL', fetchImpl, budgetMs);
}

/**
 * Resolves with `pending`, or `undefined` (one WARN) once `expired` settles: a mint that sits inside
 * an attempt with its own deadline must never outlive it, whatever the transport does. With no
 * deadline it is `pending` itself.
 */
export async function withinDeadline<T>(
  pending: Promise<T>,
  expired: Promise<void> | undefined
): Promise<T | undefined> {
  if (expired === undefined) return await pending;
  return await Promise.race([
    pending,
    expired.then(() => {
      console.warn('[CALL] socket credential step outlived its attempt deadline');
      return undefined;
    }),
  ]);
}

/** Whole milliseconds since `startedAt`, for the mint's log lines only. */
function elapsedMs(startedAt: number): number {
  return Math.round(performance.now() - startedAt);
}

/** The mint round trip every socket shares; `tag` only prefixes the log lines. */
async function requestTicket(
  accessToken: string,
  payload: { deviceId: string } | { sock: 'mail' | 'call' },
  tag: string,
  fetchImpl: typeof fetch,
  budgetMs?: number
): Promise<string> {
  const startedAt = performance.now();
  let res: Response;
  try {
    res = await fetchImpl(`${coreUrl()}/api/auth/socket-ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(
        Math.max(1, Math.min(SOCKET_TICKET_REQUEST_CEILING_MS, budgetMs ?? Infinity))
      ),
    });
  } catch (e) {
    // A transport failure answers nothing about the account: never a sign-out, only a retry.
    console.error(
      `[${tag}] socket ticket request failed after ${elapsedMs(startedAt)} ms - no socket is opened, the reconnect retries the mint`,
      e instanceof Error ? e.name : typeof e
    );
    throw new SocketTicketMintError('transport', tag);
  }
  if (!res.ok) {
    console.error(
      `[${tag}] socket ticket refused (HTTP ${res.status}) - no socket is opened, the reconnect retries the mint`
    );
    throw new SocketTicketMintError('status', tag, res.status);
  }
  let body: SocketTicketAnswer;
  try {
    body = (await res.json()) as SocketTicketAnswer;
  } catch {
    body = {};
  }
  if (typeof body.ticket !== 'string' || body.ticket === '') {
    console.error(`[${tag}] socket ticket answer carries no ticket - no socket is opened`);
    throw new SocketTicketMintError('no-ticket', tag);
  }
  // THE ROUND TRIP, one line per socket open, in the stored app log (a `debug` line is not kept):
  // it is what says whether the extra request is too slow on a weak link.
  console.log(`[${tag}] socket ticket minted in ${elapsedMs(startedAt)} ms`);
  return body.ticket;
}

/**
 * Mints a ticket for the device `mls` holds right now, paired with that device so `connect` can tell
 * whether it still fits when the socket opens (a rotation between the mint and the open changes the
 * id the gateway will compare it with).
 */
export async function mintSocketTicketFor(
  mls: { getDeviceId(): string },
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<SocketTicket> {
  const deviceId = mls.getDeviceId();
  const ticket = await mintSocketTicket(accessToken, deviceId, fetchImpl);
  return { ticket, deviceId };
}

/**
 * The query of the call socket's URL: the single-use `ticket`, or nothing for a same-origin web tab
 * that relies on the `canari_ws_token` cookie. The access token is never put in the URL (every
 * server refuses a `?token=` since 2026-12-31).
 */
export function callSocketQuery(ticket: string | undefined): string {
  return ticket ? `?ticket=${encodeURIComponent(ticket)}` : '';
}
