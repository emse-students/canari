import { Logger } from '@nestjs/common';
import { request as httpsRequest } from 'node:https';
import type { IncomingHttpHeaders } from 'node:http';
import { PrivateAddressError, assertHostIsPublic, ssrfSafeLookup } from '../common/ssrf-guard';
import { type HostLimiter, hostLimiter } from './host-limiter';
import { IcsUrlError, maskIcsUrl, normalizeIcsUrl } from './ics-url';

const logger = new Logger('IcsFetch');

/**
 * The whole read, redirects included, may not take longer than this. One number, one place. It
 * covers the pre-flight DNS of every hop too (raced against the same deadline); a pending
 * `getaddrinfo` itself cannot be cancelled and ends in the libuv pool, which is why
 * `assertHostIsPublic` also carries its own 3 s ceiling.
 */
export const ICS_FETCH_BUDGET_MS = 8000;
/**
 * The body may not be larger than this (the portal's year of lessons is a few hundred KB). It is
 * relayed to the device whole, so it also bounds the answer: 8 links make at most 8 MiB.
 */
export const ICS_MAX_BYTES = 1024 * 1024;
/** Redirects followed, each one validated like the first request. */
export const ICS_MAX_REDIRECTS = 3;

/** Content types an ICS feed is served as. Anything else (HTML above all) is refused. */
const ICS_CONTENT_TYPES = [
  'text/calendar',
  'text/x-vcalendar',
  'application/ics',
  'application/calendar',
  'text/plain',
  'application/octet-stream',
];

/** Why a link could not be read. A type: the caller decides from `kind`, never from prose. */
export type IcsFetchFailure =
  | 'refused'
  | 'unreachable'
  | 'timeout'
  | 'bad_status'
  | 'not_ics'
  | 'too_large';

/** Thrown by {@link fetchIcs}; the message never carries the link. */
export class IcsFetchError extends Error {
  constructor(
    readonly kind: IcsFetchFailure,
    detail: string
  ) {
    super(`timetable link not read: ${kind} (${detail})`);
    this.name = 'IcsFetchError';
  }
}

/** One hop's answer, as the transport hands it back. */
export interface IcsHop {
  status: number;
  headers: IncomingHttpHeaders;
  body: AsyncIterable<Buffer | Uint8Array>;
  /** Stops the transfer; called as soon as the size cap is crossed. */
  destroy: () => void;
}

/** The transport seam: tests hand a fake, production hands {@link httpsTransport}. */
export type IcsTransport = (url: URL, signal: AbortSignal) => Promise<IcsHop>;

/** Seams of {@link fetchIcs}: the transport, the host check, and the deadline. */
export interface FetchIcsOptions {
  transport?: IcsTransport;
  assertHost?: (hostname: string) => Promise<void>;
  budgetMs?: number;
  maxBytes?: number;
  /** The global per-host cap; tests hand their own. */
  limiter?: HostLimiter;
}

/**
 * Production transport: `node:https` with the SSRF-safe `lookup`, so the socket is pinned to the
 * address that was validated. No automatic redirect and no keep-alive agent: each hop is the
 * caller's to judge.
 */
export const httpsTransport: IcsTransport = (url, signal) =>
  new Promise<IcsHop>((resolve, reject) => {
    const req = httpsRequest(
      url,
      {
        method: 'GET',
        lookup: ssrfSafeLookup as never,
        headers: { accept: 'text/calendar, text/plain;q=0.8, */*;q=0.1', 'user-agent': 'Canari' },
        signal,
        agent: false,
      },
      (res) => {
        resolve({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: res,
          destroy: () => res.destroy(),
        });
      }
    );
    req.on('error', reject);
    req.end();
  });

/** True when the `Content-Type` header names a type an ICS feed is served as. */
export function isIcsContentType(header: string | undefined): boolean {
  if (header === undefined) return true;
  const type = header.split(';')[0].trim().toLowerCase();
  return ICS_CONTENT_TYPES.includes(type);
}

/**
 * Reads one timetable link and returns the ICS text. The server keeps NOTHING of it: the caller
 * parses it and drops it.
 *
 * Every decision is here: https only (webcal rewritten), no credentials, port 443 only; the host
 * must resolve to public addresses (before the request AND at connect time); a redirect is followed
 * at most {@link ICS_MAX_REDIRECTS} times and each target is judged exactly like the first link; one
 * deadline bounds the whole read; the body is cut at {@link ICS_MAX_BYTES}; the content type must be
 * an ICS one and the text must open with a VCALENDAR. Failures are {@link IcsFetchError}, logged with the
 * link MASKED.
 */
export async function fetchIcs(rawUrl: string, options: FetchIcsOptions = {}): Promise<string> {
  const transport = options.transport ?? httpsTransport;
  const assertHost = options.assertHost ?? ((host: string) => assertHostIsPublic(host));
  const maxBytes = options.maxBytes ?? ICS_MAX_BYTES;
  const limiter = options.limiter ?? hostLimiter;
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), options.budgetMs ?? ICS_FETCH_BUDGET_MS);
  let current: URL;
  try {
    current = normalizeIcsUrl(rawUrl);
  } catch (err) {
    clearTimeout(timer);
    const problem = err instanceof IcsUrlError ? err.problem : 'invalid';
    logger.warn(`[ICS] refused before any request: ${problem} (${maskIcsUrl(rawUrl)})`);
    throw new IcsFetchError('refused', problem);
  }
  logger.debug(`[ICS] read start ${maskIcsUrl(current)}`);
  try {
    for (let hop = 0; hop <= ICS_MAX_REDIRECTS; hop += 1) {
      try {
        await Promise.race([assertHost(current.hostname), deadline(abort.signal)]);
      } catch (err) {
        if (err instanceof PrivateAddressError) {
          logger.warn(`[ICS] refused: private address (${maskIcsUrl(current)}) at hop ${hop}`);
          throw new IcsFetchError('refused', 'private address');
        }
        if (abort.signal.aborted) throw new IcsFetchError('timeout', 'deadline in dns');
        logger.warn(`[ICS] host did not resolve (${maskIcsUrl(current)}): ${errorCode(err)}`);
        throw new IcsFetchError('unreachable', `dns ${errorCode(err)}`);
      }
      const release = limiter.acquire(current.hostname);
      if (release === null) {
        logger.warn(`[ICS] host at its global cap, not read (${maskIcsUrl(current)})`);
        throw new IcsFetchError('unreachable', 'host busy');
      }
      try {
        const answer = await transport(current, abort.signal).catch((err: unknown) => {
          throw transportFailure(err, current, abort.signal.aborted);
        });
        if ([301, 302, 303, 307, 308].includes(answer.status)) {
          answer.destroy();
          const location = headerValue(answer.headers.location);
          if (!location || hop === ICS_MAX_REDIRECTS) {
            logger.warn(`[ICS] redirect not followed (${maskIcsUrl(current)}), hop ${hop}`);
            throw new IcsFetchError('bad_status', `redirect ${answer.status}`);
          }
          try {
            current = normalizeIcsUrl(new URL(location, current).toString());
          } catch (err) {
            const problem = err instanceof IcsUrlError ? err.problem : 'invalid';
            logger.warn(`[ICS] redirect target refused: ${problem} (${maskIcsUrl(current)})`);
            throw new IcsFetchError('refused', `redirect ${problem}`);
          }
          continue;
        }
        if (answer.status !== 200) {
          answer.destroy();
          logger.warn(`[ICS] upstream answered ${answer.status} (${maskIcsUrl(current)})`);
          throw new IcsFetchError('bad_status', String(answer.status));
        }
        if (!isIcsContentType(headerValue(answer.headers['content-type']))) {
          answer.destroy();
          logger.warn(`[ICS] not a calendar content type (${maskIcsUrl(current)})`);
          throw new IcsFetchError('not_ics', 'content type');
        }
        const text = await readCapped(answer, maxBytes, current, abort.signal);
        if (!/^\s*BEGIN:VCALENDAR/i.test(text.replace(/^﻿/, ''))) {
          logger.warn(`[ICS] body is not a VCALENDAR (${maskIcsUrl(current)})`);
          throw new IcsFetchError('not_ics', 'no VCALENDAR');
        }
        logger.debug(`[ICS] read done ${maskIcsUrl(current)} (${text.length} chars)`);
        return text;
      } finally {
        release();
      }
    }
    throw new IcsFetchError('bad_status', 'redirects');
  } finally {
    clearTimeout(timer);
  }
}

/** A promise that rejects when the read's deadline fires, so a pending pre-flight cannot outlive it. */
function deadline(signal: AbortSignal): Promise<never> {
  return new Promise<never>((_, reject) => {
    const fail = (): void => reject(Object.assign(new Error('deadline'), { code: 'ETIMEOUT' }));
    if (signal.aborted) fail();
    else signal.addEventListener('abort', fail, { once: true });
  });
}

/** The text of a hop's body, cut at `maxBytes` (the transfer is destroyed past it). */
async function readCapped(
  answer: IcsHop,
  maxBytes: number,
  url: URL,
  signal: AbortSignal
): Promise<string> {
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    for await (const chunk of answer.body) {
      size += chunk.length;
      if (size > maxBytes) {
        answer.destroy();
        logger.warn(`[ICS] body over ${maxBytes} bytes, cut (${maskIcsUrl(url)})`);
        throw new IcsFetchError('too_large', `over ${maxBytes}`);
      }
      chunks.push(Buffer.from(chunk));
    }
  } catch (err) {
    if (err instanceof IcsFetchError) throw err;
    throw transportFailure(err, url, signal.aborted);
  }
  return Buffer.concat(chunks).toString('utf8');
}

/** A transport error as the typed failure it is: the deadline, a blocked address, or silence. */
function transportFailure(err: unknown, url: URL, timedOut: boolean): IcsFetchError {
  if (err instanceof IcsFetchError) return err;
  if (timedOut) {
    logger.warn(`[ICS] deadline passed (${maskIcsUrl(url)})`);
    return new IcsFetchError('timeout', 'deadline');
  }
  const code = errorCode(err);
  if (code === 'ESSRFBLOCKED') {
    logger.warn(`[ICS] refused at connect: private address (${maskIcsUrl(url)})`);
    return new IcsFetchError('refused', 'private address at connect');
  }
  logger.warn(`[ICS] transport failed (${maskIcsUrl(url)}): ${code}`);
  return new IcsFetchError('unreachable', code);
}

/** An error's `code`, or its class name: never its message, which may carry the URL. */
function errorCode(err: unknown): string {
  if (typeof err === 'object' && err !== null) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === 'string') return code;
    return err.constructor?.name ?? 'Error';
  }
  return 'unknown';
}

function headerValue(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}
