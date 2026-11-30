import { Controller, Get, Logger, Query, Res, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response as ExpressResponse } from 'express';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { writeRelayedImageHeaders } from '../utils/gif-media';
import {
  GRAVATAR_CACHE_MAX_BYTES,
  GRAVATAR_CACHE_MAX_ENTRIES,
  GRAVATAR_LIMIT_PER_MINUTE,
  GRAVATAR_TTL_MS,
  type GravatarFace,
  GravatarUnavailableError,
  cutHash,
  fetchGravatarFace,
  isSha256Hex,
} from '../utils/gravatar';
import { RepeatCounter } from '../utils/log-repeat';
import { TtlCache } from '../utils/ttl-cache';

/** What the reader's browser is told, a face or a "none" alike: its own cache, for our TTL. */
export const GRAVATAR_CACHE_CONTROL = `private, max-age=${Math.floor(GRAVATAR_TTL_MS / 1000)}`;

/** What a cached "none" weighs against the byte budget: its bookkeeping, not zero. */
const NONE_WEIGHT = 64;

/**
 * A MAIL SENDER'S GRAVATAR, FETCHED BY THIS SERVER SO NO READER'S PHONE ASKS GRAVATAR
 * ([D14](../../../../docs/wiki/mail-client.md#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30)).
 *
 * `GET mls/mail/gravatar?h=<sha256 of the address>` -> the face (200, its sniffed image type) or
 * nothing (404). The CLIENT hashes the address (SHA-256, the key Gravatar takes), so no address
 * reaches this server; Gravatar sees this server's address, the hash and nothing of the reader.
 *
 * - CACHED, "NONE" INCLUDED: one entry per hash for {@link GRAVATAR_TTL_MS}, so Gravatar is asked
 *   about an address at most once a day whoever reads it; identical misses share one request
 *   (single-flight). A failure to answer is NOT cached.
 * - AUTHENTICATED AND COUNTED PER ACCOUNT (`HeaderAuthGuard`, then `UserThrottlerGuard`): the route
 *   is not a free Gravatar oracle. The client fetches it with its Bearer, never as an `<img src>`.
 * - NO HASH IN FULL IN ANY LOG: 8 characters here; nginx drops the query from its access line
 *   (`Dockerfile.frontend`, `access-log-redaction.test.mjs`).
 * - A FAILURE IS A SIGNAL, SAID ONCE: per reason, then at each power of ten (`RepeatCounter`); the
 *   reader gets the initials.
 */
@Controller()
export class MailGravatarController {
  private readonly logger = new Logger(MailGravatarController.name);

  /** hash -> Gravatar's answer. Per process, like the GIF caches (`ttl-cache.ts` says why). */
  static readonly cache = new TtlCache<GravatarFace>(GRAVATAR_CACHE_MAX_ENTRIES, {
    maxWeight: GRAVATAR_CACHE_MAX_BYTES,
    weigh: (face) => (face.kind === 'image' ? face.body.length : NONE_WEIGHT),
  });

  /** The request already on its way per hash: what an identical miss awaits. */
  static readonly inFlight = new Map<string, Promise<GravatarFace>>();

  /** Gravatar's failures, said once per reason and then at each power of ten. */
  static failures = new RepeatCounter(16);

  /** Gravatar asked by this process: what the tests and the debug line count. */
  static upstreamRequests = 0;

  /**
   * The face of `h`. 400 for anything but a lowercase SHA-256; 200 with the image; 404 when the
   * address has no Gravatar (or none this relay serves); 502/504 when Gravatar did not answer; 429
   * (the throttler) past the account's quota.
   */
  @UseGuards(HeaderAuthGuard, UserThrottlerGuard)
  @Throttle({ default: { limit: GRAVATAR_LIMIT_PER_MINUTE, ttl: 60_000 } })
  @Get('mls/mail/gravatar')
  async face(@Query('h') rawHash: unknown, @Res() res: ExpressResponse): Promise<void> {
    if (!isSha256Hex(rawHash)) {
      this.logger.warn('[GRAVATAR] refused (400): not a lowercase SHA-256');
      res.status(400).end();
      return;
    }
    const hash = rawHash;
    const cached = MailGravatarController.cache.get(hash);
    if (cached) {
      this.logger.debug(`[GRAVATAR] ${cutHash(hash)} cache hit (${cached.kind})`);
      return this.answer(res, cached);
    }
    let face: GravatarFace;
    try {
      face = await this.lookup(hash);
    } catch (error) {
      if (!(error instanceof GravatarUnavailableError)) throw error;
      const nth = MailGravatarController.failures.hit(error.reason);
      if (nth !== null) {
        this.logger.warn(
          `[GRAVATAR] FALLBACK to initials: Gravatar did not answer (${error.message}) - ` +
            `${nth === 1 ? 'first time in this process' : `${nth} times in this process`}`
        );
      }
      res.status(error.status).end();
      return;
    }
    this.answer(res, face);
  }

  /** The cache's miss path: one Gravatar request per hash at a time, its answer cached. */
  private lookup(hash: string): Promise<GravatarFace> {
    const leader = MailGravatarController.inFlight.get(hash);
    if (leader) {
      this.logger.debug(`[GRAVATAR] ${cutHash(hash)} waits on an identical request`);
      return leader;
    }
    MailGravatarController.upstreamRequests += 1;
    const request = fetchGravatarFace(hash)
      .then((face) => {
        MailGravatarController.cache.set(hash, face, GRAVATAR_TTL_MS);
        this.logger.debug(
          `[GRAVATAR] ${cutHash(hash)} asked: ${face.kind === 'image' ? `${face.contentType}, ${face.body.length} bytes` : face.reason} (cached)`
        );
        return face;
      })
      .finally(() => MailGravatarController.inFlight.delete(hash));
    MailGravatarController.inFlight.set(hash, request);
    return request;
  }

  /** A face is served with its sniffed type; a "none" is a bodyless 404 the browser may keep too. */
  private answer(res: ExpressResponse, face: GravatarFace): void {
    if (face.kind === 'none') {
      res.setHeader('Cache-Control', GRAVATAR_CACHE_CONTROL);
      res.status(404).end();
      return;
    }
    writeRelayedImageHeaders(res, {
      contentType: face.contentType,
      length: face.body.length,
      cacheControl: GRAVATAR_CACHE_CONTROL,
    });
    res.status(200).end(face.body);
  }
}
