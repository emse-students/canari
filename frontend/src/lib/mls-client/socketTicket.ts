import { coreUrl } from '$lib/utils/apiUrl';

/**
 * THE SINGLE-USE SOCKET TICKET, CLIENT SIDE (docs/wiki/services/socket-ticket.md).
 *
 * A native socket cannot send the WebView's cookie, so it used to put the account's ACCESS token in
 * its URL. This asks core-service for a ticket instead - tied to this account, the device id it names
 * and the chat socket, valid seconds, redeemed ONCE by the gateway - so the URL carries nothing that opens
 * anything else if it is read from a log or a proxy.
 *
 * THE TICKET IS SENT WHENEVER A MINT SUCCEEDS, AND THE QUERY TOKEN ONLY WHEN IT DID NOT. There is no
 * retry with the token after the gateway answers a ticket 401 or 503: that fail-closed behaviour is
 * deliberate (a fall-through would make the ticket a second door and hide a broken mint), and its two
 * consequences are written in docs/wiki/services/socket-ticket.md. A mint that FAILS (a status, a
 * transport failure, a body with no ticket) returns `undefined` after one WARN and the caller opens
 * with the token as before; the gateway counts upgrades by credential kind, which is the number the
 * dated refusal of the query token waits on (docs/wiki/legacy-compatibility.md). A ticket is a secret:
 * it is never logged.
 */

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
 * Mints a ticket for `deviceId` with `accessToken`. Resolves `undefined` after a WARN when it cannot
 * (a status, a transport failure, a body with no ticket): the socket then opens with the query token.
 */
export async function mintSocketTicket(
  accessToken: string,
  deviceId: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | undefined> {
  console.debug(`[WS] asking a socket ticket for device ${deviceId}`);
  return await requestTicket(accessToken, { deviceId }, 'WS', fetchImpl);
}

/**
 * Mints the ticket for the mail relay socket (`sock: "mail"`): bound to the account and to the relay,
 * with no device (that socket has none). Resolves `undefined` after a WARN when it cannot: the relay
 * then opens with the query token, exactly as the chat socket does.
 */
export async function mintMailRelayTicket(
  accessToken: string,
  fetchImpl: typeof fetch = fetch
): Promise<string | undefined> {
  console.debug('[MAIL-RELAY] asking a relay socket ticket');
  return await requestTicket(accessToken, { sock: 'mail' }, 'MAIL-RELAY', fetchImpl);
}

/**
 * Mints the ticket for the call signalling socket (`sock: "call"`, `/api/call`): bound to the account
 * and to that socket, with no device. Resolves `undefined` after a WARN when it cannot: the call
 * socket then opens with the query token, exactly as the chat socket does.
 */
export async function mintCallSocketTicket(
  accessToken: string,
  fetchImpl: typeof fetch = fetch,
  budgetMs?: number
): Promise<string | undefined> {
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
      console.warn('[CALL] socket ticket mint outlived its attempt deadline - using the token');
      return undefined;
    }),
  ]);
}

/** The mint round trip every socket shares; `tag` only prefixes the log lines. */
async function requestTicket(
  accessToken: string,
  payload: { deviceId: string } | { sock: 'mail' | 'call' },
  tag: string,
  fetchImpl: typeof fetch,
  budgetMs?: number
): Promise<string | undefined> {
  try {
    const res = await fetchImpl(`${coreUrl()}/api/auth/socket-ticket`, {
      method: 'POST',
      headers: { Authorization: `Bearer ${accessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(
        Math.max(1, Math.min(SOCKET_TICKET_REQUEST_CEILING_MS, budgetMs ?? Infinity))
      ),
    });
    if (!res.ok) {
      console.warn(
        `[${tag}] socket ticket refused (HTTP ${res.status}) - opening with the query token instead`
      );
      return undefined;
    }
    const body = (await res.json()) as SocketTicketAnswer;
    if (typeof body.ticket !== 'string' || body.ticket === '') {
      console.warn(
        `[${tag}] socket ticket answer carries no ticket - opening with the query token`
      );
      return undefined;
    }
    return body.ticket;
  } catch (e) {
    // A transport failure answers nothing about the account: never a sign-out, only the old path.
    console.warn(
      `[${tag}] socket ticket request failed - opening with the query token instead`,
      e instanceof Error ? e.name : typeof e
    );
    return undefined;
  }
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
): Promise<SocketTicket | undefined> {
  const deviceId = mls.getDeviceId();
  const ticket = await mintSocketTicket(accessToken, deviceId, fetchImpl);
  return ticket === undefined ? undefined : { ticket, deviceId };
}

/**
 * The query of the call socket's URL: the single-use `ticket` when the mint succeeded, the account's
 * access token only when it did not (a cross-origin WebView cannot send the cookie), nothing when
 * there is neither (a same-origin web tab relies on the `canari_ws_token` cookie). A ticket is never
 * sent beside the token: the server reads a ticket first and alone.
 */
export function callSocketQuery(ticket: string | undefined, token: string | undefined): string {
  if (ticket) return `?ticket=${encodeURIComponent(ticket)}`;
  if (token) return `?token=${encodeURIComponent(token)}`;
  return '';
}
