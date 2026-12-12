import { Log } from '$lib/utils/Log';
import { HttpProtocolError } from './http1';
import { ZimbraFault, ZimbraHttpRefusal, ZimbraUnreadableAnswer } from './soapClient';
import { MailTlsError, MailTlsLoadError } from './tlsConnection';
import { MailTransportError, type RelayRefusal } from './transport';

/**
 * WHY A MAIL CALL FAILED, TYPED WHERE IT IS THROWN (docs/wiki/mail-client.md D7).
 *
 * Every layer below already throws a type: `ZimbraFault` by its `Detail.Error.Code`, the
 * transport, TLS and HTTP errors by `kind`. {@link classifyMailFailure} turns those into ONE
 * {@link MailError} at the single seam every call goes through (`MailSession`), by class and code -
 * never by a message - so the screens switch on `kind` and nothing else.
 */

export type MailErrorKind =
  /** The address or the password is wrong (`account.AUTH_FAILED`). Never retried. */
  | 'bad_credentials'
  /** The school requires a new password before the next sign-in (`account.CHANGE_PASSWORD`). */
  | 'password_change_required'
  /**
   * The account no longer exists (D8: the device erases what it kept). ONLY from the session's own
   * `AuthRequest` / `GetInfoRequest` answering `account.NO_SUCH_ACCOUNT` - never a guess from
   * another call.
   */
  | 'account_closed'
  /**
   * The account is not active (`account.ACCOUNT_INACTIVE`): closed, but also locked, locked out or
   * pending - so NOTHING is erased until a probe on Partage proves which code a closed account gets.
   */
  | 'account_unavailable'
  /** The mailbox is in maintenance: temporary, nothing is erased. */
  | 'maintenance'
  /** The session ended and could not be renewed: the password is asked again. */
  | 'session_expired'
  /** The message, conversation or folder no longer exists (moved or deleted elsewhere). */
  | 'not_found'
  /** The search query is not one Zimbra can parse. */
  | 'invalid_query'
  /** The message or the attachment is over the server's size limit. */
  | 'too_large'
  /** The mailbox is full. */
  | 'quota_exceeded'
  /** The address is not on an eligible domain (D1): refused before any byte is sent. */
  | 'not_eligible'
  /** A call was made with no session. */
  | 'not_signed_in'
  /** The relay refuses this account: it holds no school mail class (4005). Never reopened. */
  | 'relay_not_eligible'
  /** A cap of the account at the relay (4006: new connections per minute, held, bytes): later. */
  | 'relay_cap'
  /** The relay could not read the account's eligibility (4007): OUR fault, retried later. */
  | 'relay_unavailable'
  /**
   * The mailbox could not be reached, or the connection failed (relay, socket, TLS, HTTP framing,
   * the TLS engine not loaded). The request MAY have been carried out: a call that is not idempotent
   * is not sent again blindly.
   */
  | 'transport'
  /**
   * THIS DEVICE ended the call on purpose (the screen was left, the watch stopped: the stream's own
   * `closed_by_us`, typed at the throw). Not a failure: nothing is accused, retried or shown as one.
   */
  | 'cancelled'
  /**
   * The request was NEVER SENT: the connection was spent before its turn (lot 1's `not_sent`), or it
   * never opened at all (`MailTransportError` `unreachable`, typed where the relay socket or the
   * native socket failed to open). Safe to send again, whatever the call - `SendMsg` included.
   */
  | 'not_sent'
  /**
   * The server speaks a TLS this build cannot (`incompatible`): permanent until an update, so
   * retrying does nothing.
   */
  | 'incompatible'
  /**
   * The server no longer holds the new-mail watcher's wait set (`admin.NO_SUCH_WAITSET`, measured on
   * Partage 2026-11-27): it lapsed or was cancelled. The watcher creates another; nothing is lost,
   * because what is new is read from the device's own cursor, not from the wait set.
   */
  | 'wait_lost'
  /**
   * The upload an attachment named is gone (`mail.NO_SUCH_UPLOAD`): Zimbra keeps an upload 15 minutes
   * after its last use (`FileUploadServlet.UPLOAD_TIMEOUT_MSEC`, docs/wiki/mail-client.md D16), so a
   * message owed longer than that must have its attachments added again.
   */
  | 'upload_expired'
  /**
   * The server asks for the same request again (`mail.TRY_AGAIN`, the send of the same `suid` still
   * in flight there: `mail.SENDING_MESSAGE_IN_PENDING_STATE_TRY_AGAIN`, or an HTTP 429 in front of
   * Zimbra). Nothing was done.
   */
  | 'try_again'
  /**
   * An answer came back and could not be read (a proxy 502/504, a 200 with no message id or no JSON).
   * Unlike a fault, the request MAY have been carried out: a send is not marked refused, it is
   * UNCERTAIN. A 4xx in front of Zimbra is not this: it is a refusal (`ZimbraHttpRefusal`).
   */
  | 'answer_unreadable'
  /** The device refused to keep what Canari wrote (storage full or unavailable). */
  | 'device_storage'
  /** The server answered with a fault this client does not name. */
  | 'server'
  /** A throw no layer typed: a bug, logged as one. */
  | 'internal';

/** A mail failure, typed: callers read `kind` (and `code` for a log), never the message. */
export class MailError extends Error {
  constructor(
    readonly kind: MailErrorKind,
    /** The Zimbra fault code or the lower layer's kind, for logs only. */
    readonly code: string,
    readonly cause?: unknown
  ) {
    super(`mail ${kind} (${code})`);
    this.name = 'MailError';
  }
}

/**
 * Zimbra fault codes, as Zimbra 9 throws them, to the kind each one means. A code not listed is
 * `server`. The list is the measured ones (docs/wiki/mail-client-transport.md) plus the documented
 * codes of the calls this client makes. Held equal to `libs/contracts/mail-fault-kinds.json`, which the
 * Android native watcher's copy is held to as well (lot 4b).
 */
export const FAULT_KINDS: Readonly<Record<string, MailErrorKind>> = {
  'account.AUTH_FAILED': 'bad_credentials',
  'account.CHANGE_PASSWORD': 'password_change_required',
  'account.ACCOUNT_INACTIVE': 'account_unavailable',
  // On an ordinary call it names ANOTHER account (a mountpoint of a deleted owner), not this one.
  'account.NO_SUCH_ACCOUNT': 'not_found',
  'account.MAINTENANCE_MODE': 'maintenance',
  'service.AUTH_REQUIRED': 'session_expired',
  'service.AUTH_EXPIRED': 'session_expired',
  'mail.NO_SUCH_MSG': 'not_found',
  'mail.NO_SUCH_CONV': 'not_found',
  'mail.NO_SUCH_FOLDER': 'not_found',
  'mail.NO_SUCH_ITEM': 'not_found',
  'mail.NO_SUCH_PART': 'not_found',
  'mail.NO_SUCH_UPLOAD': 'upload_expired',
  'mail.TRY_AGAIN': 'try_again',
  'mail.SENDING_MESSAGE_IN_PENDING_STATE_TRY_AGAIN': 'try_again',
  'mail.QUERY_PARSE_ERROR': 'invalid_query',
  'mail.MESSAGE_TOO_BIG': 'too_large',
  'mail.UPLOAD_REJECTED': 'too_large',
  'mail.QUOTA_EXCEEDED': 'quota_exceeded',
  'admin.NO_SUCH_WAITSET': 'wait_lost',
};

/**
 * Where a fault was answered: the session's OWN `AuthRequest` / `GetInfoRequest` (`auth`), about the
 * signed-in account itself, or any other call (`call`), whose account faults may name another one.
 */
export type FaultOrigin = 'auth' | 'call';

/** What a fault means only when the session's own sign-in answered it. */
export const AUTH_FAULT_KINDS: Readonly<Record<string, MailErrorKind>> = {
  'account.NO_SUCH_ACCOUNT': 'account_closed',
};

/** The kind of a Zimbra fault code, answered by `origin`. */
export function faultKind(code: string, origin: FaultOrigin = 'call'): MailErrorKind {
  if (origin === 'auth' && AUTH_FAULT_KINDS[code]) return AUTH_FAULT_KINDS[code];
  return FAULT_KINDS[code] ?? 'server';
}

/** The error kind of each relay refusal (`MailTransportError.refusal`). */
const RELAY_REFUSAL_KINDS: Readonly<Record<RelayRefusal, MailErrorKind>> = {
  not_eligible: 'relay_not_eligible',
  cap: 'relay_cap',
  unavailable: 'relay_unavailable',
};

/**
 * Turns whatever a lower layer threw into a {@link MailError}, by CLASS and CODE. Anything none of
 * them typed is `internal` and logged as a defect: a failure this deliberate path did not classify
 * is the visible end of something upstream.
 */
export function classifyMailFailure(err: unknown, origin: FaultOrigin = 'call'): MailError {
  if (err instanceof MailError) return err;
  if (err instanceof ZimbraFault) return new MailError(faultKind(err.code, origin), err.code, err);
  if (err instanceof ZimbraHttpRefusal) {
    // Refused in front of Zimbra, typed at the throw: nothing ran. Too many is a wait, too large is
    // the message's size, any other 4xx is a refusal of this request.
    const kind: MailErrorKind =
      err.status === 429 ? 'try_again' : err.status === 413 ? 'too_large' : 'server';
    return new MailError(kind, `http-${err.status}`, err);
  }
  if (err instanceof ZimbraUnreadableAnswer) {
    return new MailError('answer_unreadable', `unreadable-${err.status}`, err);
  }
  if (err instanceof MailTransportError) {
    if (err.kind === 'refused' && err.refusal) {
      return new MailError(RELAY_REFUSAL_KINDS[err.refusal], `relay-${err.refusal}`, err);
    }
    // `unreachable` is typed at the throw (`relayTransport.ts`, `tauriSocketTransport.ts`): the
    // connection NEVER OPENED, so no byte of any request left - which is what `not_sent` says.
    if (err.kind === 'unreachable') return new MailError('not_sent', err.kind, err);
    return new MailError('transport', err.kind, err);
  }
  if (err instanceof MailTlsError) {
    return new MailError(
      err.kind === 'incompatible' ? 'incompatible' : 'transport',
      `tls-${err.kind}`,
      err
    );
  }
  if (err instanceof MailTlsLoadError)
    return new MailError('transport', `tls-load-${err.kind}`, err);
  if (err instanceof HttpProtocolError) {
    if (err.kind === 'closed_by_us') return new MailError('cancelled', `http-${err.kind}`, err);
    return new MailError(
      err.kind === 'not_sent' ? 'not_sent' : 'transport',
      `http-${err.kind}`,
      err
    );
  }
  Log.w('MAIL', 'ERROR: a mail call failed with a throw no layer typed', err);
  return new MailError('internal', 'untyped', err);
}
