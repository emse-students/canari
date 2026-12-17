import { Log } from '$lib/utils/Log';
import type { PlaintextStream } from './tlsConnection';

/**
 * HTTP/1.1 OVER ONE PERSISTENT TLS CONNECTION, ON BYTES (docs/wiki/mail-client-transport.md).
 *
 * The mailbox answers Zimbra JSON SOAP at `POST /service/soap`; the browser's `fetch` cannot reach
 * it (no CORS, and the TLS is ours), so this is the HTTP the client speaks inside its tunnel. It is
 * deliberately small: requests one at a time on a keep-alive connection, responses framed by
 * `Content-Length`, by `Transfer-Encoding: chunked`, or by the end of the connection. Every length
 * counts BYTES - a body is never decoded before it is whole, since a multi-byte character can
 * straddle any chunk the network hands over.
 */

/**
 * A request: the client adds `Host` and `Content-Length`, and frames the body itself, so a caller
 * may not set `Host`, `Content-Length`, `Transfer-Encoding` or `Connection` (refused, `malformed`).
 */
export interface HttpRequest {
  method: 'GET' | 'POST';
  path: string;
  headers?: Record<string, string>;
  body?: Uint8Array;
  /**
   * A body too large to hold in one piece (an attachment's upload), sent SLICE BY SLICE: instead of
   * `body`, never both. See {@link HttpBodyStream}.
   */
  bodyStream?: HttpBodyStream;
}

/**
 * A request body sent in slices of at most {@link BODY_SLICE_BYTES}. The connection asks for the NEXT
 * slice only once the previous one has been handed to the stream and its write has settled, so one
 * slice is ever held in memory whatever the length (owner, 2026-12-16).
 */
export interface HttpBodyStream {
  /** The exact length in bytes: it is the request's `Content-Length`, so a source answering another amount is refused. */
  length: number;
  /** The bytes `[offset, offset + size)`. Called once per slice, in order, never ahead of the write before it. */
  read(offset: number, size: number): Promise<Uint8Array>;
  /**
   * Called after each slice's write settled, with the bytes that have really left (`sent`) out of
   * `total`: the only figure a progress display may show. A throw is logged and swallowed.
   */
  onSent?(sent: number, total: number): void;
}

/** The most bytes of a body held and written at once: 256 KiB, the size the relay itself reads at a time. */
export const BODY_SLICE_BYTES = 256 * 1024;

/** A whole response. Header names are lowercase; repeated headers are joined with `, `. */
export interface HttpResponse {
  status: number;
  headers: Map<string, string>;
  body: Uint8Array;
}

/** Why an exchange failed - typed at the throw. */
export type HttpErrorKind =
  /** The bytes are not an HTTP/1.1 response this client can frame, or the request is not one. */
  | 'malformed'
  /**
   * The connection ended before the response was whole. The request MAY have been carried out:
   * a call that is not idempotent (`SendMsg`) must not be sent again blindly.
   */
  | 'ended'
  /**
   * The request was NEVER SENT: the connection was already spent when its turn came. Safe to send
   * again on a new connection.
   */
  | 'not_sent'
  /**
   * THIS device closed the connection under the exchange (leaving the screen, a stopped watch): a
   * cancellation we ordered, not a failure. The request MAY have been carried out, as for `ended`.
   */
  | 'closed_by_us';

export class HttpProtocolError extends Error {
  constructor(
    readonly kind: HttpErrorKind,
    detail: string
  ) {
    super(`HTTP ${kind}: ${detail}`);
    this.name = 'HttpProtocolError';
  }
}

/** The longest status line, header line or chunk-size line accepted. */
const MAX_LINE_BYTES = 16 * 1024;
/** The most header bytes one response may carry. */
const MAX_HEADER_BYTES = 64 * 1024;
/**
 * The largest body one response may carry, 64 MiB: above any Zimbra answer and any attachment a
 * page could hold in memory. Past it the response is refused `malformed` rather than buffered, and
 * a chunk size beyond it (or beyond a safe integer) is refused before anything is read.
 */
export const MAX_BODY_BYTES = 64 * 1024 * 1024;
/** Hex digits a chunk size may have: 8 already exceeds {@link MAX_BODY_BYTES}. */
const MAX_CHUNK_SIZE_DIGITS = 8;
/** The framing headers this client writes itself, and so refuses from a caller (lowercase). */
const RESERVED_HEADERS = new Set(['host', 'content-length', 'transfer-encoding', 'connection']);
/** An HTTP token (RFC 9110 5.6.2): a header name. */
const TOKEN = /^[!#$%&'*+\-.^_`|~0-9A-Za-z]+$/;
/** A request target or a host: printable ASCII with no space (no CR, LF or control byte). */
const NO_SPACE_PRINTABLE = /^[\x21-\x7e]+$/;

const CR = 13;
const LF = 10;
const encoder = new TextEncoder();
/** Header lines are ASCII by the standard; latin1 keeps any stray byte one character. */
const headerDecoder = new TextDecoder('latin1');

/** Serialises `request` for `host` whole: its head, then its `body` (a sliced `bodyStream` is refused). */
export function serializeRequest(host: string, request: HttpRequest): Uint8Array {
  if (request.bodyStream) {
    throw new HttpProtocolError('malformed', 'a sliced body is written by the connection');
  }
  const body = request.body ?? new Uint8Array(0);
  const head = serializeHead(host, request, body.length);
  const out = new Uint8Array(head.length + body.length);
  out.set(head, 0);
  out.set(body, head.length);
  return out;
}

/**
 * The request line, the headers and the blank line for `host`; `bodyLength` is the length of the body
 * that follows (whole or sliced), and `Content-Length` is written whenever there is one.
 */
function serializeHead(host: string, request: HttpRequest, bodyLength: number): Uint8Array {
  if (!NO_SPACE_PRINTABLE.test(host)) {
    throw new HttpProtocolError('malformed', 'a host with a space, a line break or a control byte');
  }
  if (!request.path.startsWith('/') || !NO_SPACE_PRINTABLE.test(request.path)) {
    throw new HttpProtocolError('malformed', 'a path with a space, a line break or a control byte');
  }
  const lines = [`${request.method} ${request.path} HTTP/1.1`, `Host: ${host}`];
  for (const [name, value] of Object.entries(request.headers ?? {})) {
    if (!TOKEN.test(name) || /[\r\n\0]/.test(value)) {
      throw new HttpProtocolError('malformed', 'a header name or value that would break the head');
    }
    if (RESERVED_HEADERS.has(name.toLowerCase())) {
      throw new HttpProtocolError('malformed', `${name} is written by the client itself`);
    }
    lines.push(`${name}: ${value}`);
  }
  if (request.method === 'POST' || bodyLength > 0) lines.push(`Content-Length: ${bodyLength}`);
  return encoder.encode(`${lines.join('\r\n')}\r\n\r\n`);
}

/** The bytes received and not yet consumed, kept as the chunks they arrived in. */
class ByteQueue {
  private chunks: Uint8Array[] = [];
  size = 0;

  push(chunk: Uint8Array): void {
    if (chunk.length === 0) return;
    this.chunks.push(chunk);
    this.size += chunk.length;
  }

  /** The first `n` bytes (at most `size`), without consuming them. */
  peek(n: number): Uint8Array {
    return this.copy(Math.min(n, this.size), false);
  }

  /** Consumes and returns the first `n` bytes; `n` must be at most `size`. */
  take(n: number): Uint8Array {
    return this.copy(n, true);
  }

  private copy(n: number, consume: boolean): Uint8Array {
    const out = new Uint8Array(n);
    let filled = 0;
    let i = 0;
    while (filled < n) {
      const chunk = this.chunks[i];
      const part = Math.min(chunk.length, n - filled);
      out.set(chunk.subarray(0, part), filled);
      filled += part;
      if (consume && part < chunk.length) this.chunks[i] = chunk.subarray(part);
      else i++;
    }
    if (consume) {
      this.chunks.splice(0, i);
      this.size -= n;
    }
    return out;
  }
}

/** Index of CRLF in `bytes`, -1 when absent. */
function crlfAt(bytes: Uint8Array): number {
  for (let i = 0; i + 1 < bytes.length; i++) {
    if (bytes[i] === CR && bytes[i + 1] === LF) return i;
  }
  return -1;
}

/** Reads framed responses from a plaintext stream. */
class ResponseReader {
  private readonly queue = new ByteQueue();
  private streamEnded = false;

  constructor(private readonly stream: PlaintextStream) {}

  /**
   * The error for a stream that ended before the response was whole, typed HERE where the end is
   * known: our own close is `closed_by_us` (a cancellation), anything else is `ended`. A close
   * ordered AFTER another end already landed (the stream was dead while this exchange's write was
   * still stuck) is ours too: the stop is what the exchange is abandoned for, so nothing is accused.
   */
  private endedError(detail: string): HttpProtocolError {
    const ours = this.stream.end?.kind === 'closed_by_us' || this.stream.closeOrdered;
    Log.d('MAIL-HTTP', `the stream ended ${detail} (${ours ? 'closed by us' : 'not by us'})`);
    return new HttpProtocolError(ours ? 'closed_by_us' : 'ended', detail);
  }

  /** Waits for more bytes; false when the stream ended. */
  private async more(): Promise<boolean> {
    if (this.streamEnded) return false;
    const chunk = await this.stream.read();
    if (chunk === null) {
      this.streamEnded = true;
      return false;
    }
    this.queue.push(chunk);
    return true;
  }

  /** One CRLF-terminated line, without its CRLF. */
  private async line(): Promise<string> {
    for (;;) {
      const at = crlfAt(this.queue.peek(MAX_LINE_BYTES + 2));
      if (at >= 0) {
        const line = this.queue.take(at);
        this.queue.take(2);
        return headerDecoder.decode(line);
      }
      if (this.queue.size > MAX_LINE_BYTES) {
        throw new HttpProtocolError('malformed', `a line longer than ${MAX_LINE_BYTES} bytes`);
      }
      if (!(await this.more())) throw this.endedError('inside a line');
    }
  }

  /** Bytes received past the last whole response: none, on a connection that is followed. */
  get leftover(): number {
    return this.queue.size;
  }

  private async exactly(n: number): Promise<Uint8Array> {
    while (this.queue.size < n) {
      if (!(await this.more())) throw this.endedError(`inside a ${n}-byte body`);
    }
    return this.queue.take(n);
  }

  /**
   * A body framed by the end of the connection. It is WHOLE only if the stream ended with the
   * server's TLS close_notify: a socket that merely ended may have cut it anywhere (truncation).
   */
  private async untilEnd(): Promise<Uint8Array> {
    while (await this.more()) {
      if (this.queue.size > MAX_BODY_BYTES) {
        throw new HttpProtocolError('malformed', `a body over ${MAX_BODY_BYTES} bytes`);
      }
    }
    const end = this.stream.end?.kind;
    if (end !== 'tls_closed') {
      throw this.endedError(`in a body framed by the end, which was ${end ?? 'unknown'}`);
    }
    return this.queue.take(this.queue.size);
  }

  /** Reads header lines up to the empty one. */
  private async headers(): Promise<Map<string, string>> {
    const headers = new Map<string, string>();
    let total = 0;
    for (;;) {
      const line = await this.line();
      if (line === '') return headers;
      total += line.length + 2;
      if (total > MAX_HEADER_BYTES) {
        throw new HttpProtocolError('malformed', `headers over ${MAX_HEADER_BYTES} bytes`);
      }
      const colon = line.indexOf(':');
      if (colon <= 0) throw new HttpProtocolError('malformed', 'a header line without a name');
      const name = line.slice(0, colon).trim().toLowerCase();
      const value = line.slice(colon + 1).trim();
      const prior = headers.get(name);
      headers.set(name, prior === undefined ? value : `${prior}, ${value}`);
    }
  }

  private async chunked(): Promise<Uint8Array> {
    const parts: Uint8Array[] = [];
    let total = 0;
    for (;;) {
      const sizeLine = (await this.line()).split(';')[0].trim();
      if (!/^[0-9a-fA-F]+$/.test(sizeLine) || sizeLine.length > MAX_CHUNK_SIZE_DIGITS) {
        throw new HttpProtocolError('malformed', 'a chunk size that is not a bounded hex number');
      }
      const size = parseInt(sizeLine, 16);
      if (total + size > MAX_BODY_BYTES) {
        throw new HttpProtocolError('malformed', `a chunked body over ${MAX_BODY_BYTES} bytes`);
      }
      if (size === 0) {
        // Trailers, up to the empty line, are read and dropped.
        while ((await this.line()) !== '') {
          // A trailer this client does not use.
        }
        break;
      }
      parts.push(await this.exactly(size));
      total += size;
      if ((await this.line()) !== '') {
        throw new HttpProtocolError('malformed', 'a chunk not followed by CRLF');
      }
    }
    const body = new Uint8Array(total);
    let at = 0;
    for (const part of parts) {
      body.set(part, at);
      at += part.length;
    }
    return body;
  }

  /** One whole response to a `method` request, and whether the connection stays open after it. */
  async response(method: string): Promise<{ response: HttpResponse; keepAlive: boolean }> {
    for (;;) {
      const statusLine = await this.line();
      const match = /^HTTP\/1\.([01]) (\d{3})(?: .*)?$/.exec(statusLine);
      if (!match) throw new HttpProtocolError('malformed', 'not an HTTP/1.x status line');
      const minor = match[1];
      const status = Number(match[2]);
      const headers = await this.headers();
      // An interim answer (100 Continue) is followed by the real one.
      if (status >= 100 && status < 200) continue;
      const connection = (headers.get('connection') ?? '').toLowerCase();
      let keepAlive =
        minor === '1' ? !connection.includes('close') : connection.includes('keep-alive');
      let body: Uint8Array;
      const encoding = (headers.get('transfer-encoding') ?? '').toLowerCase();
      const length = headers.get('content-length');
      if (method === 'HEAD' || status === 204 || status === 304) {
        body = new Uint8Array(0);
      } else if (encoding.includes('chunked')) {
        body = await this.chunked();
      } else if (length !== undefined) {
        if (!/^\d+$/.test(length)) {
          throw new HttpProtocolError('malformed', 'a Content-Length that is not a number');
        }
        const n = Number(length);
        if (n > MAX_BODY_BYTES) {
          throw new HttpProtocolError('malformed', `a Content-Length over ${MAX_BODY_BYTES} bytes`);
        }
        body = await this.exactly(n);
      } else {
        body = await this.untilEnd();
        keepAlive = false;
      }
      return { response: { status, headers, body }, keepAlive };
    }
  }
}

/**
 * HTTP/1.1 requests on one persistent stream, ONE AT A TIME: a request waits for the previous
 * response, so responses can never be paired with the wrong request. When the server says it
 * closes (or a response is framed by the end of the stream), the connection is spent and
 * {@link Http1Connection.usable} turns false; the caller opens a new one.
 */
export class Http1Connection {
  private readonly reader: ResponseReader;
  private queue: Promise<unknown> = Promise.resolve();
  private spent = false;
  /** Requests handed to {@link request} and not settled yet, queued ones included. */
  private pending = 0;
  /** Set by {@link retire}: no request is handed to this connection any more. */
  private retiring = false;
  /** Woken when the last pending request settles after a {@link retire}. */
  private drained: (() => void) | null = null;
  /** What {@link retire} answers: ONE promise, whatever the number of retirements. */
  private drainedPromise: Promise<void> | null = null;

  constructor(
    private readonly stream: PlaintextStream,
    private readonly host: string
  ) {
    this.reader = new ResponseReader(stream);
  }

  /** Whether another request may be sent on this connection. */
  get usable(): boolean {
    return !this.spent && !this.retiring && !this.stream.ended;
  }

  /** How many requests are in flight or queued: 1 means the one asking is alone on the stream. */
  get inFlight(): number {
    return this.pending;
  }

  /** Whether no request is in flight or queued: closing the stream now cuts nobody's answer. */
  get idle(): boolean {
    return this.pending === 0;
  }

  /**
   * Takes the connection out of service WITHOUT cutting what it carries: the requests already
   * handed to it finish, and the promise resolves once the last of them settled - the moment its
   * stream can be closed without cutting anybody's answer. With nothing pending it resolves at once,
   * unless `afterUse`: then it waits for the requests about to be handed to it (the calls that
   * waited on its open) to settle. Used when the connection's liveness can no longer be followed (a
   * screen edge: `ZimbraSoapClient.retire`).
   */
  retire(afterUse = false): Promise<void> {
    this.retiring = true;
    // A second retirement (a retry after a screen edge) waits on the same drain, never replaces it.
    if (this.drainedPromise) return this.drainedPromise;
    this.drainedPromise =
      this.pending === 0 && !afterUse
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            this.drained = resolve;
          });
    return this.drainedPromise;
  }

  /**
   * Sends `request` once its turn comes and resolves with the whole response. `signal` stops a sliced
   * body BETWEEN two slices (the slice being written is never recalled).
   */
  request(request: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
    this.pending++;
    const run = this.queue.then(() => this.exchange(request, signal));
    // The next request waits for this one to settle, whatever its outcome.
    this.queue = run.catch(() => undefined);
    const settle = () => {
      this.pending--;
      if (this.pending === 0 && this.drained) {
        const wake = this.drained;
        this.drained = null;
        wake();
      }
    };
    void run.then(settle, settle);
    return run;
  }

  /**
   * Writes the head, then the sliced body: ONE slice is read, written and settled before the next is
   * read, so memory holds one slice. A stop (`signal`) is honoured between two slices; the request is
   * then half on the wire, so the connection is closed - nothing else could be framed on it.
   */
  private async writeSliced(
    request: HttpRequest,
    body: HttpBodyStream,
    signal?: AbortSignal
  ): Promise<void> {
    await this.stream.write(serializeHead(this.host, request, body.length));
    let sent = 0;
    try {
      while (sent < body.length) {
        if (signal?.aborted) {
          Log.d('MAIL-HTTP', `body stopped between two slices at ${sent} of ${body.length} bytes`);
          throw new HttpProtocolError('closed_by_us', 'cancelled between two slices');
        }
        const size = Math.min(BODY_SLICE_BYTES, body.length - sent);
        const slice = await body.read(sent, size);
        if (slice.length !== size) {
          throw new HttpProtocolError(
            'malformed',
            `a body source answered ${slice.length} bytes for a slice of ${size}`
          );
        }
        // A stop that came while the slice was being read: the slice is dropped, never written.
        if (signal?.aborted) {
          Log.d(
            'MAIL-HTTP',
            `body stopped before a slice left, at ${sent} of ${body.length} bytes`
          );
          throw new HttpProtocolError('closed_by_us', 'cancelled between two slices');
        }
        await this.stream.write(slice);
        sent += size;
        try {
          body.onSent?.(sent, body.length);
        } catch (err) {
          Log.w('MAIL-HTTP', 'a body progress callback threw', err);
        }
      }
    } catch (err) {
      // The head is on the wire and the body is not whole: the server would wait for the rest and
      // read the next request as body, so this stream ends here.
      if (!this.stream.ended) {
        Log.d('MAIL-HTTP', `a half-written request: the connection is closed (${sent} bytes sent)`);
        this.stream.close();
      }
      throw err;
    }
  }

  private async exchange(request: HttpRequest, signal?: AbortSignal): Promise<HttpResponse> {
    if (this.spent || this.stream.ended) {
      // Queued behind an answer that closed the connection: nothing of it left this device.
      Log.d('MAIL-HTTP', `${request.method} ${request.path} not sent: the connection is spent`);
      throw new HttpProtocolError('not_sent', 'the connection was spent before its turn');
    }
    if (request.bodyStream && signal?.aborted) {
      // Cancelled while queued behind another call: nothing of it was written, the connection is intact.
      Log.d(
        'MAIL-HTTP',
        `${request.method} ${request.path} cancelled before its turn - nothing written`
      );
      throw new HttpProtocolError('closed_by_us', 'cancelled before it was written');
    }
    const bodyLength = request.bodyStream?.length ?? request.body?.length ?? 0;
    Log.d('MAIL-HTTP', `${request.method} ${request.path} (${bodyLength} bytes)`);
    try {
      if (request.bodyStream) {
        if (request.body) {
          throw new HttpProtocolError('malformed', 'a request with both a body and a sliced body');
        }
        await this.writeSliced(request, request.bodyStream, signal);
      } else await this.stream.write(serializeRequest(this.host, request));
      const { response, keepAlive } = await this.reader.response(request.method);
      if (!keepAlive) {
        this.spent = true;
        Log.d('MAIL-HTTP', 'the server closes this connection after the response');
      } else if (this.reader.leftover > 0) {
        // Bytes nobody asked for: the next response could not be told from them, so the
        // connection is not trusted with another request.
        this.spent = true;
        Log.w('MAIL-HTTP', `${this.reader.leftover} bytes past the response - connection spent`);
      }
      Log.d('MAIL-HTTP', `answered ${response.status} (${response.body.length} bytes)`);
      return response;
    } catch (err) {
      // A connection that failed mid-exchange cannot be trusted to frame the next response.
      this.spent = true;
      if (err instanceof HttpProtocolError && err.kind === 'closed_by_us') {
        // We ordered this end (the screen was left, the watch stopped): not a failure to accuse.
        Log.d('MAIL-HTTP', `${request.method} ${request.path} cancelled: closed by this device`);
      } else {
        Log.w('MAIL-HTTP', `${request.method} ${request.path} failed`, err);
      }
      throw err;
    }
  }
}
