import { Log } from '$lib/utils/Log';
import { Http1Connection, HttpProtocolError, type HttpRequest, type HttpResponse } from './http1';
import { RelayRefusalGate } from './relayRefusalGate';
import type { PlaintextStream } from './tlsConnection';
import { MailTransportError } from './transport';

/**
 * ZIMBRA JSON SOAP OVER THE MAIL CLIENT'S OWN TLS (docs/wiki/mail-client.md D2).
 *
 * One persistent connection serves every call; when the server ends it (keep-alive expiry, the
 * relay's idle bound) the NEXT call opens a new one. A call is re-sent ONLY when it never left
 * (`HttpProtocolError` `not_sent`: it was queued behind an answer that spent the connection), and
 * then exactly once, on a fresh connection. A call that left and whose connection then died
 * (`ended`) is never re-sent: `SendMsg` is not idempotent, and it may have been carried out.
 *
 * A connection is reused only while its liveness can be followed. Off screen the process may be
 * frozen and the path cut under it without a word - Partage keeps an idle connection open for more
 * than 400 s (measured 2026-11-30), so no FIN tells the client - and a request written on such a
 * connection fails `ended` only once the kernel gives up, which is shown. So EVERY screen edge, the
 * leave and the return, retires the connection ({@link ZimbraSoapClient.retire}): a connection is
 * handed a new call only if it was opened since the last edge. An open begun before an edge serves
 * only the calls that waited on it, and is closed after them.
 */

/** The mailbox host: the `Host` header, and the one name the TLS certificate must carry. */
export const MAIL_HOST = 'partage.emse.fr';
/** Zimbra's SOAP endpoint, JSON flavour. */
const SOAP_PATH = '/service/soap';

/**
 * A Zimbra fault, typed by its `Code` (`service.AUTH_REQUIRED`, `account.AUTH_FAILED`, ...).
 *
 * Its message carries the code and the status ONLY. The fault's `Reason.Text` is server prose that
 * can quote what the call carried (an address, a folder name, a search), and an error message is
 * what ends up in a log line, so the text is never kept.
 */
export class ZimbraFault extends Error {
  constructor(
    readonly code: string,
    readonly status: number
  ) {
    super(`Zimbra fault ${code} (HTTP ${status})`);
    this.name = 'ZimbraFault';
  }
}

/** An answer that is neither a SOAP body nor a SOAP fault: the server, or what stands in for it. */
export class ZimbraUnreadableAnswer extends Error {
  constructor(
    readonly status: number,
    detail: string
  ) {
    super(`Zimbra answered HTTP ${status} with no readable SOAP envelope: ${detail}`);
    this.name = 'ZimbraUnreadableAnswer';
  }
}

/**
 * An HTTP 4xx with no Zimbra fault: what stands in front of Zimbra (the school's proxy) REFUSED the
 * request before Zimbra ran it - 413 too large, 429 too many, another 4xx refused. Unlike an
 * unreadable answer it proves the request was not carried out (review of #4463, SF3).
 */
export class ZimbraHttpRefusal extends Error {
  constructor(
    readonly status: number,
    detail: string
  ) {
    super(`HTTP ${status} before Zimbra, no SOAP fault: ${detail}`);
    this.name = 'ZimbraHttpRefusal';
  }
}

/** A 4xx is a refusal in front of Zimbra; anything else without an envelope is unreadable. */
function noEnvelope(status: number, detail: string): Error {
  return status >= 400 && status < 500
    ? new ZimbraHttpRefusal(status, detail)
    : new ZimbraUnreadableAnswer(status, detail);
}

/** The envelope of one call, with the session token when there is one. */
export function soapEnvelope(body: Record<string, unknown>, authToken?: string): unknown {
  return authToken
    ? {
        Header: { context: { _jsns: 'urn:zimbra', authToken: { _content: authToken } } },
        Body: body,
      }
    : { Body: body };
}

interface FaultShape {
  Code?: { Value?: string };
  Detail?: { Error?: { Code?: string } };
}

/**
 * Reads a Zimbra answer: the `Body` of a success, or a {@link ZimbraFault} carrying the fault's
 * `Detail.Error.Code` (Zimbra answers a fault with HTTP 500 and a JSON body, so the status alone
 * says nothing). The JSON is decoded from the WHOLE body's bytes.
 */
export function readSoapAnswer(status: number, body: Uint8Array): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(body));
  } catch (err) {
    // The parser's text quotes the input around the fault: only its class and the length are kept.
    const kind = err instanceof Error ? err.name : typeof err;
    throw noEnvelope(status, `not JSON (${body.length} bytes, ${kind})`);
  }
  const envelopeBody = (parsed as { Body?: Record<string, unknown> } | null)?.Body;
  if (!envelopeBody || typeof envelopeBody !== 'object') {
    throw noEnvelope(status, 'no Body');
  }
  const fault = envelopeBody.Fault as FaultShape | undefined;
  if (fault) {
    const code = fault.Detail?.Error?.Code ?? fault.Code?.Value ?? 'unknown';
    throw new ZimbraFault(code, status);
  }
  if (status !== 200) {
    throw noEnvelope(status, 'a non-200 answer without a Fault');
  }
  return envelopeBody;
}

/**
 * An open a RETRY aborted ({@link ZimbraSoapClient.restart}): none of its waiters' bytes left, so
 * each is sent once on a fresh connection, exactly like `not_sent` - a retry never fails an
 * unrelated call (a compose's send) that was only waiting for a connection.
 */
class OpenAbandonedByRetry extends MailTransportError {
  constructor() {
    super('closed', 'the open was abandoned by a retry');
    this.name = 'OpenAbandonedByRetry';
  }
}

/** Why a stream drains: a screen edge (its path was not followed) or a retry (it still works). */
type DrainCause = 'edge' | 'retry';

/**
 * Opens a new plaintext stream to the mailbox (a TLS connection over a transport). `signal` aborts
 * an open in flight: its transport is closed (a socket it holds is given back) and it rejects.
 */
export type StreamOpener = (signal?: AbortSignal) => Promise<PlaintextStream>;

/** Zimbra SOAP calls over one persistent connection, reopened when the server ended it. */
export class ZimbraSoapClient {
  private connection: Http1Connection | null = null;
  private stream: PlaintextStream | null = null;
  /** The open in flight, shared by every call that needs a connection meanwhile: one, never two. */
  private opening: Promise<Http1Connection> | null = null;
  /**
   * Aborts every open in flight (the joined one and any an edge left to its own waiters): a
   * {@link close} or a {@link restart} gives their sockets back even if a handshake never ends.
   */
  private readonly openAborts = new Set<AbortController>();
  /** Moved by {@link close}: an open that resolves after it belongs to a closed client. */
  private generation = 0;
  /** Moved by {@link retire}: an open begun under an older value is handed no new call. */
  private retirements = 0;
  /** The {@link retirements} value {@link opening} began under. */
  private openingRetirements = 0;
  /** Moved by a screen-edge retirement only: what a connection that lands across one drains for. */
  private edges = 0;
  /**
   * Streams taken out of service that still carry a call: closed when it settles, or at once by
   * {@link close} - a call left in flight across a screen edge must not outlive a sign-out, nor keep
   * its socket counted against the native cap.
   */
  private readonly draining = new Map<PlaintextStream, DrainCause>();

  constructor(
    private readonly openStream: StreamOpener,
    /** Holds the opens after a relay refusal: never at once, never again on `not_eligible`. */
    private readonly refusals: RelayRefusalGate = new RelayRefusalGate()
  ) {}

  /** Calls Zimbra with `body` (`{ GetInfoRequest: {...} }`), resolving with the answer's `Body`. */
  async call(body: Record<string, unknown>, authToken?: string): Promise<Record<string, unknown>> {
    const request = Object.keys(body).join(',');
    const payload = new TextEncoder().encode(JSON.stringify(soapEnvelope(body, authToken)));
    Log.d('MAIL-SOAP', `${request} (${payload.length} bytes)`);
    const response = await this.exchange({
      method: 'POST',
      path: SOAP_PATH,
      headers: { 'Content-Type': 'application/json; charset=utf-8', Accept: 'application/json' },
      body: payload,
    });
    try {
      const answer = readSoapAnswer(response.status, response.body);
      Log.d('MAIL-SOAP', `${request} answered`);
      return answer;
    } catch (err) {
      if (err instanceof ZimbraFault) Log.d('MAIL-SOAP', `${request} fault ${err.code}`);
      else Log.w('MAIL-SOAP', `${request} unreadable`, err);
      throw err;
    }
  }

  /**
   * One plain HTTP exchange on the SAME connection as the SOAP calls - the upload servlet and the
   * attachment download are HTTP/1.1 on the same host, so they need no second client. EVERY request
   * goes through here, so the one resend lives here: a request that failed `not_sent` (it never
   * left: queued behind an answer that spent the connection) is sent exactly once more, on a fresh
   * connection; one that failed `ended` (it left) never is.
   */
  async exchange(request: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
    if (!signal) return this.exchangeOnce(request);
    if (signal.aborted) {
      Log.d('MAIL-SOAP', `${request.method} ${request.path} cancelled before it was sent`);
      throw new HttpProtocolError('closed_by_us', 'cancelled before it was sent');
    }
    // The caller is released AT ONCE; what happens to the connection is `cancelOn`'s, in `exchangeOnce`.
    let release: () => void = () => {};
    const cancelled = new Promise<never>((_, reject) => {
      release = () => {
        Log.d('MAIL-SOAP', `${request.method} ${request.path} cancelled by the caller`);
        reject(new HttpProtocolError('closed_by_us', 'cancelled by the caller'));
      };
      signal.addEventListener('abort', release, { once: true });
    });
    try {
      return await Promise.race([this.exchangeOnce(request, signal), cancelled]);
    } finally {
      signal.removeEventListener('abort', release);
    }
  }

  /**
   * Ends the connection `request` rides when the caller cancelled it, so the rest of a large upload
   * is never sent: the stream is closed and forgotten (the next call opens a new one, as for a spent
   * connection). ONLY when the request is alone on it - one queued behind, or ahead of it, belongs to
   * a call that did not cancel (a `SendMsg` is never cut). A SLICED upload then stops itself at the
   * next slice boundary (`Http1Connection.writeSliced` reads the same signal), so what still goes is
   * the slice being written, never the rest of the file (mail-client-transport.md).
   */
  private cancelOn(connection: Http1Connection, request: HttpRequest): void {
    if (connection !== this.connection || !this.stream) {
      Log.d(
        'MAIL-SOAP',
        `${request.method} ${request.path} cancelled: its connection is no longer current - left`
      );
      return;
    }
    if (connection.inFlight !== 1) {
      Log.w(
        'MAIL-SOAP',
        `${request.method} ${request.path} cancelled but the connection is shared (${connection.inFlight} in flight) - not cut here, a sliced body stops at its next slice`
      );
      return;
    }
    Log.d(
      'MAIL-SOAP',
      `${request.method} ${request.path} cancelled - its connection is closed, the next call opens a new one`
    );
    const stream = this.stream;
    this.connection = null;
    this.stream = null;
    stream.close();
  }

  private async exchangeOnce(request: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
    // An open held or refused is thrown from here as it is: recorded once, where it happened.
    let connection: Http1Connection;
    try {
      connection = await this.usableConnection();
    } catch (err) {
      if (!(err instanceof OpenAbandonedByRetry)) throw err;
      Log.d(
        'MAIL-SOAP',
        `${request.method} ${request.path} waited on an open a retry aborted - once on a new one`
      );
      connection = await this.usableConnection();
    }
    if (signal?.aborted)
      throw new HttpProtocolError('closed_by_us', 'cancelled before it was sent');
    const onAbort = () => this.cancelOn(connection, request);
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      return await connection.request(request, signal);
    } catch (err) {
      if (signal?.aborted) throw err;
      // A budget can refuse the account mid-connection too: the next open is held all the same.
      if (this.refusals.record(err)) throw err;
      // Typed at the throw (http1.ts): `not_sent` is the one failure that PROVES no byte of the
      // request left this device, so sending it once more cannot carry it out twice.
      if (!(err instanceof HttpProtocolError && err.kind === 'not_sent')) throw err;
      Log.d(
        'MAIL-SOAP',
        `${request.method} ${request.path} was never sent (connection spent) - sending it once on a new one`
      );
      return (await this.usableConnection()).request(request, signal);
    } finally {
      signal?.removeEventListener('abort', onAbort);
    }
  }

  /**
   * Takes the current connection out of service for every LATER call, without cutting the calls it
   * carries: it is closed once they settled. An open in flight serves the calls waiting on it, and
   * is retired when the next call finds it ({@link usableConnection}). Driven by an event - the app
   * left the screen - never by a clock.
   */
  retire(reason: string): void {
    this.retireAs(reason, 'edge');
  }

  private retireAs(reason: string, cause: DrainCause): void {
    this.retirements++;
    if (cause === 'edge') {
      this.edges++;
      // A call a retry left draining now crosses a screen edge too: its path is not followed.
      for (const stream of this.draining.keys()) this.draining.set(stream, 'edge');
    }
    const connection = this.connection;
    const stream = this.stream;
    if (!connection || !stream) return;
    Log.d('MAIL-SOAP', `the connection is retired (${reason}) - the next call opens a new one`);
    this.connection = null;
    this.stream = null;
    this.drain(connection, stream, false, cause);
  }

  /**
   * A RETRY after a failure ("Réessayer"): it must not queue behind what failed or never answered,
   * and must not cut what still works.
   *
   * - The current connection is RETIRED, never cut: a call in flight on it (a `SendMsg`) finishes;
   *   the retry goes out on a new connection.
   * - The connections DRAINING SINCE A SCREEN EDGE are closed: they carry calls whose answer may
   *   never come over a path nobody followed - those calls fail. One a previous retry left draining
   *   is not: a second press never cuts the `SendMsg` the first one spared.
   * - An open in flight is ABORTED: a retry is pressed because the last attempt failed, and an open
   *   that has not completed is the one that may never do so (a handshake whose answer never came).
   *   None of its waiters' bytes left, so each is sent once on a new connection
   *   ({@link OpenAbandonedByRetry}).
   */
  restart(reason: string): void {
    Log.d('MAIL-SOAP', `restart (${reason})`);
    this.closeDraining('edge');
    this.retireAs(reason, 'retry');
    this.abortOpens();
  }

  /** Aborts every open in flight: their waiters fail `closed`, none of their bytes having left. */
  private abortOpens(): void {
    for (const abort of this.openAborts) abort.abort();
    this.openAborts.clear();
    this.opening = null;
  }

  /**
   * Closes `stream` once `connection` carries nothing more: at once when it is idle, unless
   * `afterUse` (an open that landed across a retirement: its waiters have yet to send).
   */
  private drain(
    connection: Http1Connection,
    stream: PlaintextStream,
    afterUse: boolean,
    cause: DrainCause = 'edge'
  ): void {
    const drained = connection.retire(afterUse);
    if (!afterUse && connection.idle) {
      // Closed now, so the socket is given back before the process may be frozen.
      stream.close();
      return;
    }
    this.draining.set(stream, cause);
    void drained.then(() => {
      this.draining.delete(stream);
      stream.close();
    });
  }

  /** Closes the draining streams - only those drained for `only`, when given: what each carries fails. */
  private closeDraining(only?: DrainCause): void {
    let closed = 0;
    for (const [stream, cause] of this.draining) {
      if (only && cause !== only) continue;
      this.draining.delete(stream);
      stream.close();
      closed++;
    }
    if (closed > 0) Log.d('MAIL-SOAP', `${closed} draining connection(s) closed`);
  }

  /** Ends the connection, if one is open, and every connection still draining. */
  close(): void {
    this.generation++;
    this.abortOpens();
    this.stream?.close();
    this.stream = null;
    this.connection = null;
    this.closeDraining();
  }

  private settleOpening(opening: Promise<Http1Connection>, abort: AbortController): void {
    this.openAborts.delete(abort);
    if (this.opening === opening) this.opening = null;
  }

  /** The open connection, or a new one when there is none or it is spent. */
  private usableConnection(): Promise<Http1Connection> {
    if (this.connection?.usable) return Promise.resolve(this.connection);
    // An open begun before the last retirement is not joined: it serves its own waiters only.
    if (this.opening && this.openingRetirements === this.retirements) return this.opening;
    if (this.connection) {
      Log.d('MAIL-SOAP', 'the connection is spent - opening a new one');
      this.stream?.close();
    }
    this.connection = null;
    this.stream = null;
    const held = this.refusals.check();
    if (held) return Promise.reject(held);
    const generation = this.generation;
    const retirements = this.retirements;
    const edges = this.edges;
    const abort = new AbortController();
    this.openAborts.add(abort);
    this.openingRetirements = retirements;
    const opening = this.openStream(abort.signal).then(
      (stream) => {
        if (generation !== this.generation) {
          // CLOSED WHILE IT OPENED (the watcher stopped mid-connect): the new stream is closed at
          // once, and the call that waited for it fails as a transport closed by us.
          stream.close();
          Log.d('MAIL-SOAP', 'a connection opened after the client was closed - closed at once');
          throw new MailTransportError('closed', 'the client was closed while it opened');
        }
        this.refusals.opened();
        const connection = new Http1Connection(stream, MAIL_HOST);
        if (retirements !== this.retirements || this.connection) {
          // A SCREEN EDGE OR A RETRY CAME WHILE IT OPENED (or a newer open landed first): it
          // serves the calls that waited on it, never a later one, and is closed after them.
          Log.d('MAIL-SOAP', 'a connection opened across a retirement - its waiters only');
          this.drain(connection, stream, true, edges !== this.edges ? 'edge' : 'retry');
          return connection;
        }
        this.stream = stream;
        this.connection = connection;
        return connection;
      },
      (err: unknown) => {
        // Aborted by a retry (a close moves the generation): its waiters are sent on a new one.
        if (abort.signal.aborted && generation === this.generation)
          throw new OpenAbandonedByRetry();
        this.refusals.record(err);
        throw err;
      }
    );
    this.opening = opening;
    void opening.then(
      () => this.settleOpening(opening, abort),
      () => this.settleOpening(opening, abort)
    );
    return opening;
  }
}
