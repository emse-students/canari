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
 * A connection is reused only while its liveness can be followed. When the app leaves the screen
 * ({@link ZimbraSoapClient.retire}) the process may be frozen and the path cut under it without a
 * word - Partage keeps an idle connection open for more than 400 s (measured 2026-11-30), so no FIN
 * tells the client - and a request written on such a connection waits for the kernel's
 * retransmission timeout before failing `ended`, which is shown. So a connection opened before the
 * app last left the screen is never handed a new call: the next call opens a fresh one.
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
    throw new ZimbraUnreadableAnswer(status, `not JSON (${body.length} bytes, ${kind})`);
  }
  const envelopeBody = (parsed as { Body?: Record<string, unknown> } | null)?.Body;
  if (!envelopeBody || typeof envelopeBody !== 'object') {
    throw new ZimbraUnreadableAnswer(status, 'no Body');
  }
  const fault = envelopeBody.Fault as FaultShape | undefined;
  if (fault) {
    const code = fault.Detail?.Error?.Code ?? fault.Code?.Value ?? 'unknown';
    throw new ZimbraFault(code, status);
  }
  if (status !== 200) {
    throw new ZimbraUnreadableAnswer(status, 'a non-200 answer without a Fault');
  }
  return envelopeBody;
}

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
  /** Aborts {@link opening}: a {@link close} gives its socket back even if its handshake never ends. */
  private openingAbort: AbortController | null = null;
  /** Moved by {@link close}: an open that resolves after it belongs to a closed client. */
  private generation = 0;
  /** Moved by {@link retire}: a connection opened under an older value is handed no new call. */
  private retirements = 0;
  /** The {@link retirements} value the current connection's open began under. */
  private connectionRetirements = 0;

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
  async exchange(request: HttpRequest): Promise<HttpResponse> {
    // An open held or refused is thrown from here as it is: recorded once, where it happened.
    const connection = await this.usableConnection();
    try {
      return await connection.request(request);
    } catch (err) {
      // A budget can refuse the account mid-connection too: the next open is held all the same.
      if (this.refusals.record(err)) throw err;
      // Typed at the throw (http1.ts): `not_sent` is the one failure that PROVES no byte of the
      // request left this device, so sending it once more cannot carry it out twice.
      if (!(err instanceof HttpProtocolError && err.kind === 'not_sent')) throw err;
      Log.d(
        'MAIL-SOAP',
        `${request.method} ${request.path} was never sent (connection spent) - sending it once on a new one`
      );
      return (await this.usableConnection()).request(request);
    }
  }

  /**
   * Takes the current connection out of service for every LATER call, without cutting the calls it
   * carries: it is closed once they settled. An open in flight serves the calls waiting on it, and
   * is retired when the next call finds it ({@link usableConnection}). Driven by an event - the app
   * left the screen - never by a clock.
   */
  retire(reason: string): void {
    this.retirements++;
    if (!this.connection) return;
    Log.d('MAIL-SOAP', `the connection is retired (${reason}) - the next call opens a new one`);
    this.drainAndClose();
  }

  /** Detaches the current connection and closes its stream once the calls it carries settled. */
  private drainAndClose(): void {
    const connection = this.connection;
    const stream = this.stream;
    this.connection = null;
    this.stream = null;
    if (!connection || !stream) return;
    const drained = connection.retire();
    // Idle: closed now, so the socket is given back before the process may be frozen.
    if (connection.idle) stream.close();
    else void drained.then(() => stream.close());
  }

  /** Ends the connection, if one is open. */
  close(): void {
    this.generation++;
    this.openingAbort?.abort();
    this.openingAbort = null;
    this.stream?.close();
    this.stream = null;
    this.connection = null;
    this.opening = null;
  }

  private settleOpening(opening: Promise<Http1Connection>): void {
    if (this.opening !== opening) return;
    this.opening = null;
    this.openingAbort = null;
  }

  /** The open connection, or a new one when there is none or it is spent. */
  private usableConnection(): Promise<Http1Connection> {
    if (this.connection && this.connectionRetirements !== this.retirements) {
      // Opened before the app last left the screen: its liveness was not followed since.
      Log.d('MAIL-SOAP', 'the connection predates a retirement - opening a new one');
      this.drainAndClose();
    }
    if (this.connection?.usable) return Promise.resolve(this.connection);
    if (this.opening) return this.opening;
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
    const abort = new AbortController();
    this.openingAbort = abort;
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
        this.stream = stream;
        this.connection = new Http1Connection(stream, MAIL_HOST);
        this.connectionRetirements = retirements;
        return this.connection;
      },
      (err: unknown) => {
        this.refusals.record(err);
        throw err;
      }
    );
    this.opening = opening;
    void opening.then(
      () => this.settleOpening(opening),
      () => this.settleOpening(opening)
    );
    return opening;
  }
}
