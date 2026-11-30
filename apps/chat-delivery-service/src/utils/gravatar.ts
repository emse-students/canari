import { Logger } from '@nestjs/common';
import { errorCause, ssrfSafeFetch, UpstreamUnreachableError } from './url-guard';

const logger = new Logger('Gravatar');

/**
 * THE GRAVATAR RELAY'S POLICY: WHAT `GET mls/mail/gravatar` ASKS GRAVATAR, AND WHAT IT KEEPS.
 *
 * A mail sender who is no Canari member gets the Gravatar of their address in the Mail tab
 * (owner, 2026-11-30: *"J'aimerais que ce soit pratique comme GMail. On peut imaginer faire ton
 * compromis comme on fait Klipy non ?"*). Gravatar is asked by THIS server, never by the phone, so it
 * never sees a reader's address nor the moment a mail is read; it still sees the SHA-256 of each
 * sender's address it is asked about - the accepted residual
 * ([D14](../../../../docs/wiki/mail-client.md#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30)).
 */

/** Gravatar's avatar endpoint. One host, https, no redirect followed: the allowlist IS this string. */
export const GRAVATAR_AVATAR_BASE = 'https://gravatar.com/avatar/';

/**
 * The ONE size asked, in pixels. One size means one cache entry per address, so Gravatar is asked
 * about an address at most once per {@link GRAVATAR_TTL_MS} whatever the screen: the largest face the
 * Mail tab draws is 44 CSS px, 132 device px on a 3x phone, and 128 is Gravatar's own default step.
 */
export const GRAVATAR_SIZE_PX = 128;

/**
 * How long an answer - a face OR "no Gravatar" - is reused, and what the reader's browser is told.
 * A day: a sender who adds or changes their Gravatar shows within a day, and a busy inbox asks
 * Gravatar about each sender at most once a day, however many readers draw them.
 */
export const GRAVATAR_TTL_MS = 24 * 60 * 60 * 1000;

/**
 * The largest face relayed, in bytes. A 128 px avatar is a few kB (a generated one measured 5 kB on
 * 2026-11-30); 256 KiB is far above any honest one and bounds what one cache entry can cost.
 */
export const GRAVATAR_MAX_BYTES = 256 * 1024;

/** Entries the cache holds at most, faces and "none" together. */
export const GRAVATAR_CACHE_MAX_ENTRIES = 5000;

/** Bytes the cache holds at most, all faces together. */
export const GRAVATAR_CACHE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * The whole of one Gravatar request, headers and body. `ssrfSafeFetch` bounds each leg; this bounds
 * the request, so a stalled body never holds the readers waiting on it.
 */
export const GRAVATAR_FETCH_DEADLINE_MS = 5000;

/**
 * Gravatar lookups one ACCOUNT may make per minute (`UserThrottlerGuard`). An inbox screen holds up
 * to 50 rows, and the client holds every answer for the life of the page, so a reader asks about each
 * distinct sender once: 120 covers a screen and a long scroll, and bounds what one account can make
 * this server ask Gravatar.
 */
export const GRAVATAR_LIMIT_PER_MINUTE = 120;

/** A SHA-256 in lowercase hex: the only key Gravatar is asked with, and the only one accepted. */
const SHA256_HEX = /^[0-9a-f]{64}$/;

/** Whether `raw` is a lowercase SHA-256 hex digest. */
export function isSha256Hex(raw: unknown): raw is string {
  return typeof raw === 'string' && SHA256_HEX.test(raw);
}

/*
 * NO LOG LINE CARRIES A HASH, NOT EVEN A PREFIX (review of #4323). A hash of an address from a
 * public directory IS that address to whoever holds the directory, and an 8-hex prefix (32 bits) is
 * enough to pick one address out of the school's few thousand. The relay counts its outcomes
 * instead (`RepeatCounter`); which sender was asked is never a log's business.
 */

/** The image types relayed. SVG is not one: it can carry script, and Gravatar never serves it. */
export type GravatarImageType = 'image/png' | 'image/jpeg' | 'image/gif' | 'image/webp';

/** What the cache holds for one address hash: Gravatar's face, or its "none". */
export type GravatarFace =
  | { kind: 'image'; contentType: GravatarImageType; body: Buffer }
  | { kind: 'none'; reason: GravatarNone };

/**
 * Why an address has no face: Gravatar has none (404), or what it answered is not a face this relay
 * serves. All three are ANSWERS about the address and are cached; a failure to answer is not one.
 */
export type GravatarNone = 'not-found' | 'not-image' | 'too-large';

/**
 * Gravatar did not answer usefully - a status we do not read as an answer, a redirect, a timeout, an
 * unreachable host. NOT cached (a passing outage must not be replayed for a day), answered 502/504.
 * A TYPE, so the controller maps it to a status and a log subject without reading prose.
 */
export class GravatarUnavailableError extends Error {
  constructor(
    readonly reason: 'status' | 'redirected' | 'timed-out' | 'unreachable' | 'empty-body',
    readonly detail = ''
  ) {
    super(detail ? `${reason}: ${detail}` : reason);
    this.name = 'GravatarUnavailableError';
  }

  /** The HTTP status this failure answers: a gateway timeout for the deadline, else a bad gateway. */
  get status(): number {
    return this.reason === 'timed-out' ? 504 : 502;
  }
}

/**
 * The image type the BYTES are, read from their magic number - `null` when they are none of the
 * allowlisted types. The declared `content-type` is a claim; this is what the relay serves, so the
 * bytes and the type a browser is told can never disagree.
 */
export function sniffImageType(body: Buffer): GravatarImageType | null {
  if (
    body.length >= 8 &&
    body[0] === 0x89 &&
    body.subarray(1, 4).toString('latin1') === 'PNG' &&
    body[4] === 0x0d &&
    body[5] === 0x0a &&
    body[6] === 0x1a &&
    body[7] === 0x0a
  ) {
    return 'image/png';
  }
  if (body.length >= 3 && body[0] === 0xff && body[1] === 0xd8 && body[2] === 0xff) {
    return 'image/jpeg';
  }
  const head6 = body.subarray(0, 6).toString('latin1');
  if (head6 === 'GIF87a' || head6 === 'GIF89a') return 'image/gif';
  if (
    body.length >= 12 &&
    body.subarray(0, 4).toString('latin1') === 'RIFF' &&
    body.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

/** The declared `content-type`, lowercase and without parameters, when it is an allowlisted type. */
export function allowedImageType(header: string | null): GravatarImageType | null {
  const type = (header ?? '').split(';')[0].trim().toLowerCase();
  return type === 'image/png' ||
    type === 'image/jpeg' ||
    type === 'image/gif' ||
    type === 'image/webp'
    ? type
    : null;
}

/**
 * Asks Gravatar for the face of `hash` - the ONE outbound request of the relay. Only the hash, the
 * size and `d=404` leave; no header of the reader's (a constant User-Agent). Resolves to the face, or
 * to a cacheable "none"; throws {@link GravatarUnavailableError} when Gravatar did not answer.
 *
 * @param fetchImpl - the SSRF-pinned fetch; a parameter only so a test can stand in for the network.
 */
export async function fetchGravatarFace(
  hash: string,
  fetchImpl: typeof ssrfSafeFetch = ssrfSafeFetch
): Promise<GravatarFace> {
  const url = `${GRAVATAR_AVATAR_BASE}${hash}?d=404&s=${GRAVATAR_SIZE_PX}`;
  const abort = new AbortController();
  const deadline = { passed: false };
  const timer = setTimeout(() => {
    deadline.passed = true;
    abort.abort();
  }, GRAVATAR_FETCH_DEADLINE_MS);
  try {
    let response: Awaited<ReturnType<typeof ssrfSafeFetch>>;
    try {
      response = await fetchImpl(url, {
        method: 'GET',
        // Refused rather than followed: the allowlist names ONE host, and a redirect is another.
        redirect: 'manual',
        signal: abort.signal,
        headers: {
          'user-agent': 'CanariMailFaces/1.0',
          accept: 'image/png, image/jpeg, image/gif, image/webp',
          'accept-encoding': 'identity',
        },
      });
    } catch (error) {
      if (deadline.passed) {
        throw new GravatarUnavailableError('timed-out', `${GRAVATAR_FETCH_DEADLINE_MS} ms`);
      }
      throw new GravatarUnavailableError(
        'unreachable',
        new UpstreamUnreachableError('gravatar.com', error).message
      );
    }
    if (response.status === 404) {
      await discard(response);
      return { kind: 'none', reason: 'not-found' };
    }
    if (response.status >= 300 && response.status <= 399) {
      await discard(response);
      throw new GravatarUnavailableError('redirected', `HTTP ${response.status}`);
    }
    if (!response.ok) {
      await discard(response);
      throw new GravatarUnavailableError('status', `HTTP ${response.status}`);
    }
    const declaredType = allowedImageType(response.headers.get('content-type'));
    if (!declaredType) {
      await discard(response);
      return { kind: 'none', reason: 'not-image' };
    }
    const declared = Number.parseInt(response.headers.get('content-length') ?? '', 10);
    if (Number.isFinite(declared) && declared > GRAVATAR_MAX_BYTES) {
      await discard(response);
      return { kind: 'none', reason: 'too-large' };
    }
    if (!response.body) throw new GravatarUnavailableError('empty-body');
    const body = await readCapped(response, deadline);
    if (body === null) return { kind: 'none', reason: 'too-large' };
    // The bytes decide, never the header alone: a declared PNG that is not one is no face.
    const sniffed = sniffImageType(body);
    if (!sniffed || sniffed !== declaredType) return { kind: 'none', reason: 'not-image' };
    return { kind: 'image', contentType: sniffed, body };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Reads the body, refusing it (`null`) the moment it crosses {@link GRAVATAR_MAX_BYTES}: the declared
 * length was already checked, this is for a missing or lying one.
 */
async function readCapped(
  response: Awaited<ReturnType<typeof ssrfSafeFetch>>,
  deadline: { passed: boolean }
): Promise<Buffer | null> {
  const chunks: Buffer[] = [];
  let received = 0;
  try {
    for await (const chunk of response.body as AsyncIterable<Uint8Array>) {
      received += chunk.length;
      // Leaving the loop returns the iterator, which cancels the stream and frees the socket.
      if (received > GRAVATAR_MAX_BYTES) return null;
      chunks.push(Buffer.from(chunk));
    }
  } catch (error) {
    if (deadline.passed) {
      throw new GravatarUnavailableError('timed-out', `${GRAVATAR_FETCH_DEADLINE_MS} ms`);
    }
    throw new GravatarUnavailableError(
      'unreachable',
      `body failed after ${received} bytes: ${String(errorCause(error) ?? error)}`
    );
  }
  return Buffer.concat(chunks);
}

/** Frees the socket of a body nobody will read. A failure to cancel changes no answer. */
async function discard(response: Awaited<ReturnType<typeof ssrfSafeFetch>>): Promise<void> {
  await response.body?.cancel().catch((error: unknown) => {
    logger.debug(`[GRAVATAR] cancelling an unread body failed: ${String(error)}`);
  });
}
