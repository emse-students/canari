import { Controller, Get, Headers, Logger, Query, Res, UseGuards } from '@nestjs/common';
import { DataSource } from 'typeorm';
import { Throttle } from '@nestjs/throttler';
import type { Response as ExpressResponse } from 'express';
import { HeaderAuthGuard } from '../guards/header-auth.guard';
import { UserThrottlerGuard } from '../guards/user-throttler.guard';
import { markApiAnswer } from '../utils/api-answer';
import { writeRelayedImageHeaders } from '../utils/gif-media';
import {
  GRAVATAR_CACHE_MAX_BYTES,
  GRAVATAR_CACHE_MAX_ENTRIES,
  GRAVATAR_LIMIT_PER_MINUTE,
  GRAVATAR_TTL_MS,
  type GravatarFace,
  GravatarUnavailableError,
  fetchGravatarFace,
  isSha256Hex,
} from '../utils/gravatar';
import { RepeatCounter } from '../utils/log-repeat';
import { readMailAccess } from '../utils/mail-access';
import { TtlCache } from '../utils/ttl-cache';

/**
 * What the reader's browser is told, a face, a "none" or a refusal alike: keep nothing (review of
 * #4323). The client holds every answer for the life of the page (`mailGravatarFaces.svelte.ts`), so
 * a browser cache would only be a second copy of which senders the reader saw, on disk.
 */
export const GRAVATAR_CACHE_CONTROL = 'no-store';

/** What a cached "none" weighs against the byte budget: its bookkeeping, not zero. */
const NONE_WEIGHT = 64;

/**
 * A MAIL SENDER'S GRAVATAR, FETCHED BY THIS SERVER SO NO READER'S PHONE ASKS GRAVATAR
 * ([D14](../../../../docs/wiki/mail-client.md#d14---a-non-members-gravatar-through-canaris-server-owner-2026-11-30)).
 *
 * `GET mls/mail/gravatar?h=<sha256 of the address>` -> the face (200, its sniffed image type) or
 * `{ found: false }` (200, JSON; a 404 is reserved for "no such route"). The CLIENT hashes the address (SHA-256, the key Gravatar takes), so no address
 * reaches this server; Gravatar sees this server's address, the hash and nothing of the reader.
 *
 * - CACHED, "NONE" INCLUDED: one entry per hash for {@link GRAVATAR_TTL_MS}, so Gravatar is asked
 *   about an address about once a day whoever reads it (a restart or an eviction asks again);
 *   identical misses share one request (single-flight). A failure to answer is NOT cached.
 * - AUTHENTICATED AND COUNTED PER ACCOUNT (`HeaderAuthGuard`, then `UserThrottlerGuard`): the route
 *   is not a free Gravatar oracle. The client fetches it with its Bearer, never as an `<img src>`.
 * - OPEN ONLY WHILE THE MAIL SWITCH IS ON, AND ONLY TO AN ACCOUNT WITH A MAIL CLASS (review of #4323,
 *   `mail-access.ts`): the population register C33 declares. Anyone else is a 403 (JSON, {@link refuse}), read
 *   BEFORE the hash, so a closed estate asks Gravatar nothing.
 * - NO HASH IN ANY LOG, NOT EVEN A PREFIX: the lines count outcomes (`RepeatCounter`); nginx drops
 *   the query from its access line and keeps this route out of its error log (`Dockerfile.frontend`).
 * - A FAILURE IS A SIGNAL, SAID ONCE: per reason, then at each power of ten; the reader gets the
 *   initials. So is an ANOMALOUS answer (not an image, over the cap): cached like a "none", but said.
 */
/**
 * Every non-image answer of the relay: its status with a small JSON body. The body is the PROOF OF
 * ORIGIN, not information: the client reads who answered from the `Content-Type` alone
 * (`responseOrigin`), and a bodyless answer looks like the edge's, so each "no Gravatar" 404 was
 * logged as "not proven to be the API" (production 1.9.1, 2026-12-08). `reason` is a fixed word,
 * never a hash.
 */
function refuse(res: ExpressResponse, status: number, reason: string): void {
  sendJson(res, status, { statusCode: status, message: reason });
}

/** A JSON answer of the relay, marked as ours ({@link markApiAnswer}). */
function sendJson(res: ExpressResponse, status: number, body: object): void {
  markApiAnswer(res);
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.status(status).end(JSON.stringify(body));
}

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

  /** Every recurring line of the relay, said once per subject and then at each power of ten. */
  static said = new RepeatCounter(64);

  /** Gravatar asked by this process: what the tests count. */
  static upstreamRequests = 0;

  constructor(private readonly dataSource: DataSource) {}

  /**
   * The face of `h`. 403 while the Mail switch is off or for an account with no mail class; 400 for
   * anything but a lowercase SHA-256; 200 with the image; 200 `{ found: false }` when the address has no
   * Gravatar (or none this relay serves); 502/504 when Gravatar did not answer; 429 (the throttler) past the
   * account's quota. Every answer is `no-store`.
   */
  @UseGuards(HeaderAuthGuard, UserThrottlerGuard)
  @Throttle({ default: { limit: GRAVATAR_LIMIT_PER_MINUTE, ttl: 60_000 } })
  @Get('mls/mail/gravatar')
  async face(
    @Query('h') rawHash: unknown,
    @Headers('x-user-id') userId: string,
    @Res() res: ExpressResponse
  ): Promise<void> {
    res.setHeader('Cache-Control', GRAVATAR_CACHE_CONTROL);
    const access = await readMailAccess(this.dataSource.manager, userId);
    if (access !== 'open') {
      this.say('warn', `closed:${access}`, `refused (403): ${access}`);
      refuse(res, 403, `mail_${access}`);
      return;
    }
    if (!isSha256Hex(rawHash)) {
      this.say('warn', 'refused', 'refused (400): not a lowercase SHA-256');
      refuse(res, 400, 'bad_hash');
      return;
    }
    const hash = rawHash;
    const cached = MailGravatarController.cache.get(hash);
    if (cached) {
      this.say('debug', `hit:${cached.kind}`, `cache hit (${cached.kind})`);
      return this.answer(res, cached);
    }
    let face: GravatarFace;
    try {
      face = await this.lookup(hash);
    } catch (error) {
      if (!(error instanceof GravatarUnavailableError)) throw error;
      this.say(
        'warn',
        `failure:${error.reason}`,
        `FALLBACK to initials: Gravatar did not answer (${error.message})`
      );
      refuse(res, error.status, `gravatar_${error.reason}`);
      return;
    }
    this.answer(res, face);
  }

  /** The cache's miss path: one Gravatar request per hash at a time, its answer cached. */
  private lookup(hash: string): Promise<GravatarFace> {
    const leader = MailGravatarController.inFlight.get(hash);
    if (leader) {
      this.say('debug', 'shared', 'a miss waits on an identical request');
      return leader;
    }
    MailGravatarController.upstreamRequests += 1;
    const request = fetchGravatarFace(hash)
      .then((face) => {
        MailGravatarController.cache.set(hash, face, GRAVATAR_TTL_MS);
        if (face.kind === 'image') {
          this.say('debug', 'asked:image', `asked: a face (${face.contentType}), cached`);
        } else if (face.reason === 'not-found') {
          this.say('debug', 'asked:not-found', 'asked: no Gravatar, cached');
        } else {
          // Gravatar ANSWERED, but with something no face is made of: cached like a "none" (the
          // same hash would get the same answer), and said - a run of these is Gravatar changing.
          this.say(
            'warn',
            `anomaly:${face.reason}`,
            `FALLBACK to initials: Gravatar answered a ${face.reason} body, cached as no face`
          );
        }
        return face;
      })
      .finally(() => MailGravatarController.inFlight.delete(hash));
    MailGravatarController.inFlight.set(hash, request);
    return request;
  }

  /** Says `sentence` the first time `subject` occurs in this process, then at each power of ten. */
  private say(level: 'warn' | 'debug', subject: string, sentence: string): void {
    const nth = MailGravatarController.said.hit(subject);
    if (nth === null) return;
    this.logger[level](
      `[GRAVATAR] ${sentence} - ${nth === 1 ? 'first time in this process' : `${nth} times in this process`}`
    );
  }

  /** A face is served with its sniffed type; a "none" is a 200 `{ found: false }`, cached like a face. */
  private answer(res: ExpressResponse, face: GravatarFace): void {
    if (face.kind === 'none') {
      // AN ANSWER, NOT AN ABSENCE OF ROUTE: 200 `{ found: false }`. A 404 stays "no such route".
      sendJson(res, 200, { found: false });
      return;
    }
    markApiAnswer(res);
    writeRelayedImageHeaders(res, {
      contentType: face.contentType,
      length: face.body.length,
      cacheControl: GRAVATAR_CACHE_CONTROL,
    });
    res.status(200).end(face.body);
  }
}
