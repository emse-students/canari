import { randomUUID } from 'node:crypto';
import { type AccessTokenKeys, signAccessJwt } from './access-token-keys';

/**
 * THE SINGLE-USE SOCKET TICKET (docs/wiki/services/socket-ticket.md).
 *
 * A native socket cannot send the WebView's cookie, so until now it carried the account's ACCESS
 * token in the URL. A ticket replaces it: a JWT of the SAME issuer key, valid seconds, bound to the
 * account, to ONE device and to ONE socket, redeemed once by the chat gateway (its `jti` goes into
 * Redis with `SET NX`: single use is durable state, never a clock; the expiry is only a ceiling on
 * how long an unused ticket may wait).
 *
 * Its `type` is `ws_ticket`, not `access`: `isAccessTokenType` (an allowlist) refuses it everywhere
 * an access token is read, so a ticket lifted from a URL opens that one upgrade and nothing else.
 */

/** The `type` claim of a socket ticket. */
export const SOCKET_TICKET_TYPE = 'ws_ticket';

/** The sockets a ticket may be for. Named `sock`, never `aud`: a JWT library given an `aud` demands an expected one. */
export const SOCKET_TICKET_SOCKETS = ['ws', 'mail', 'call'] as const;

/** One of {@link SOCKET_TICKET_SOCKETS}: `ws` is `/api/ws`, `mail` is `/api/mail/relay`, `call` is `/api/call`. */
export type SocketTicketSocket = (typeof SOCKET_TICKET_SOCKETS)[number];

/** Whether `value` names a socket a ticket can be minted for. */
export function isSocketTicketSocket(value: unknown): value is SocketTicketSocket {
  return (SOCKET_TICKET_SOCKETS as readonly unknown[]).includes(value);
}

/** Seconds an UNUSED ticket may wait. A ceiling: if it is wrong the ticket lives longer or dies earlier, never twice. */
export const SOCKET_TICKET_TTL_SECONDS = 30;

/** What the gateway accepts as a device id (`device_id_of` in chat-gateway): the binding must read the same. */
const DEVICE_ID = /^[A-Za-z0-9_-]{1,256}$/;

/** Whether `value` is a device id the gateway would accept, so a ticket is never bound to one it refuses. */
export function isSocketDeviceId(value: unknown): value is string {
  return typeof value === 'string' && DEVICE_ID.test(value);
}

/**
 * Signs a ticket for `userId` on `sock`. The `ws` socket binds a device (`dev`); the mail relay has
 * no device id (nor does the call socket), so its ticket carries none (`deviceId` undefined) and is bound to the account and
 * to that socket only. The ticket is a secret: callers return it, never log it.
 */
export function signSocketTicket(
  keys: AccessTokenKeys,
  secret: string,
  userId: string,
  deviceId: string | undefined,
  nowSec: number,
  jti: string = randomUUID(),
  sock: SocketTicketSocket = 'ws'
): string {
  return signAccessJwt(
    keys,
    {
      sub: userId,
      type: SOCKET_TICKET_TYPE,
      jti,
      ...(deviceId === undefined ? {} : { dev: deviceId }),
      sock,
    },
    secret,
    SOCKET_TICKET_TTL_SECONDS,
    nowSec
  );
}
