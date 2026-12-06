import { Injectable, HttpException, HttpStatus, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { AvatarCache, isCacheableAbsence } from './avatar.cache';
import { loadDevAvatars, type DevAvatar } from './dev-avatar-override';
import { AvatarChoiceStore, chosenCacheKey, type AvatarCrop } from './avatar-choice.store';
import { UpstreamHealth, classifyUpstreamFailure, type UpstreamAdmission } from './upstream-health';

/**
 * What the proxy managed to establish about one avatar. THREE OUTCOMES, NOT AN EXCEPTION PER CAUSE:
 * the caller's response differs between them, and it cannot recompute the answer from a thrown
 * error without reading its message - which is the shape this repository forbids.
 *
 * `absent` is an ANSWER about the avatar: the upstream says this user has none. It may be cached,
 * and it is what the great majority of accounts return.
 * `unavailable` is NOT an answer about the avatar - a rejected key, an upstream 5xx or a timeout.
 * It is never cached, at any layer, so recovery is immediate.
 * `disabled` is an answer about the ESTATE: no avatar provider is configured here at all.
 *
 * ## Why `disabled` is not `unavailable`, measured 2026-09-09
 *
 * It used to be. `unavailable` is marked `no-store` precisely so a PASSING outage is retried at
 * once - correct for a timeout, and wrong for a condition that cannot change without a human
 * editing an environment and restarting the process. On `dev.canari-emse.fr`, where MiGallery is
 * deliberately absent (`docker-compose.dev.yml` cuts the URL rather than inheriting production's
 * gallery, which lives in another repository's estate), that produced **560 uncached 502s in two
 * hours and still climbing**, one per avatar per render, for ever.
 *
 * This is the amplification the cache beside this file was written for, arriving through the one
 * door it left open: that docblock records the same shape turning one outbound failure into 479
 * recorded 502s on the portal. A predicate that named the last incident is not the predicate that
 * names the next one.
 *
 * From the browser's side `disabled` behaves like `absent` - a clean, cacheable miss, and the
 * client draws initials either way - because on an estate with no provider "there is no avatar to
 * be had here" is TRUE and stable, not a lie that gets cached. The condition is announced ONCE at
 * startup by the constructor's warning, which is where a configuration fact belongs.
 */
export type AvatarOutcome =
  | {
      readonly kind: 'image';
      readonly body: Buffer;
      readonly contentType: string;
      /** MiGallery's version of the photo, forwarded verbatim so a downstream cache can use it. */
      readonly etag?: string;
    }
  | { readonly kind: 'absent' }
  | {
      readonly kind: 'unavailable';
      /**
       * Answered from the known-down state, with no request made: the controller writes no line for
       * it, the two transitions being logged by this service (`UpstreamHealth`).
       */
      readonly shortCircuited?: true;
    }
  | { readonly kind: 'disabled' };

/**
 * How long to wait before deciding MiGallery is not answering. An avatar is not worth more, and the
 * number is the one Le Cercle already justified for the same endpoint - the four proxies of this
 * endpoint state the same budget rather than each inventing one.
 *
 * It replaces axios's 5 000 ms, which measured the same thing under a different number for no
 * reason anybody could state.
 */
const UPSTREAM_TIMEOUT_MS = 4000;

/**
 * A fetched image is stable; the gallery is not asked again for an hour.
 *
 * WHAT LAPSING NOW COSTS IS A CONDITIONAL REQUEST, NOT A DOWNLOAD. Until 2026-09-16 this number was
 * the whole of the invalidation story on this side, and it was not one: it decided how often the
 * photo was fetched AGAIN, never whether it had changed. It still decides the former, and the
 * upstream ETag decides the latter.
 */
const IMAGE_TTL_MS = 60 * 60 * 1000;

/** An absence is shorter-lived: a user may upload a photo, and should see it appear. */
const ABSENT_TTL_MS = 10 * 60 * 1000;

/**
 * Ceiling on cached entries. A school-sized directory fits well inside it, and the point is that a
 * long-lived process cannot grow without bound on a key space that is not ours to bound.
 */
const MAX_CACHED_AVATARS = 500;

/**
 * The shape a user id must have before it is forwarded to the gallery - in a path or a query.
 * Prevents SSRF and path traversal: only a safe alphanumeric identifier leaves this service.
 */
export const AVATAR_SUBJECT_ID = /^[a-zA-Z0-9_-]{1,128}$/;

/** One photo of the member the gallery offers: its id and the member's face in it, as fractions 0..1. */
export interface AvatarCandidate {
  readonly asset_id: string;
  readonly face: { readonly x: number; readonly y: number; readonly w: number; readonly h: number };
}

/** A candidate as the gallery sends it; anything else in the list is dropped, never forwarded. */
function isAvatarCandidate(value: unknown): value is AvatarCandidate {
  if (!value || typeof value !== 'object') return false;
  const v = value as { asset_id?: unknown; face?: Record<string, unknown> };
  return (
    typeof v.asset_id === 'string' &&
    AVATAR_SUBJECT_ID.test(v.asset_id) &&
    !!v.face &&
    ['x', 'y', 'w', 'h'].every((k) => typeof v.face![k] === 'number' && Number.isFinite(v.face![k]))
  );
}

@Injectable()
export class AvatarService {
  /** The dev estate's explicit per-account avatars; EMPTY everywhere else (see `loadDevAvatars`). */
  private readonly devAvatars: Map<string, DevAvatar>;
  private readonly logger = new Logger(AvatarService.name);
  private readonly avatarApiUrl: string;
  private readonly avatarApiKey: string;
  private readonly cache = new AvatarCache({
    imageTtlMs: IMAGE_TTL_MS,
    absentTtlMs: ABSENT_TTL_MS,
    maxEntries: MAX_CACHED_AVATARS,
  });

  /**
   * Whether the gallery is known to be down: a probe, spaced by a count of skipped requests, asks it
   * and every other request is answered from this. The axios `timeout` bounds a probe, and every path
   * out of `admit()` below reaches `noteAnswered`, `noteUnanswered` or `health.release`.
   */
  private readonly health = new UpstreamHealth();

  /**
   * `choices` is optional only so the proxy's older specs, which never touch a choice, still build
   * it bare; in the running app the module always provides it.
   */
  constructor(
    private readonly configService: ConfigService,
    @Optional() private readonly choices?: AvatarChoiceStore
  ) {
    this.avatarApiUrl = this.configService.get<string>(
      'MIGALLERY_API_URL',
      'https://gallery.mitv.fr'
    );
    this.avatarApiKey = this.configService.get<string>('MIGALLERY_API_KEY', '');
    // Throws (the process refuses to boot) when a directory is named on a non-dev estate.
    this.devAvatars = loadDevAvatars(
      this.configService.get<string>('DEV_AVATAR_OVERRIDE_DIR'),
      this.configService.get<string>('DEV_AVATAR_OVERRIDE_EXTRA'),
      this.configService.get<string>('FRONTEND_URL')
    );
    if (this.devAvatars.size > 0) {
      this.logger.warn(
        `[AVATAR_DEV_OVERRIDE] ${this.devAvatars.size} account(s) are served an explicit dev avatar instead of the gallery's - dev estate only`
      );
    }

    if (!this.avatarApiKey) {
      this.logger.warn(
        'MIGALLERY_API_KEY is not set - this estate has no avatar provider, so every avatar ' +
          'answers as absent and clients draw initials. Announced ONCE here rather than per ' +
          'request: it cannot change while this process lives.'
      );
    }
  }

  /** The gallery ANSWERED (any status): clears a known outage and logs the one transition back. */
  private noteAnswered(admission: UpstreamAdmission): void {
    const back = this.health.recordSuccess(admission);
    if (back) {
      this.logger.warn(
        `Avatar gallery ${this.avatarApiUrl} is back after ${Math.round(back.downForMs / 1000)}s - ` +
          `${back.skipped} request(s) were answered without asking it`
      );
    }
  }

  /** The gallery did NOT answer: logs the one transition to down, then stays quiet until it is back. */
  private noteUnanswered(admission: UpstreamAdmission, detail: string): void {
    if (this.health.recordFailure(admission)) {
      this.logger.warn(
        `Avatar gallery ${this.avatarApiUrl} is DOWN (${detail}) - probes are spaced by skipped requests, ` +
          'the others answer unavailable without asking; the next line is its return'
      );
    }
  }

  /**
   * Which of `userIds` have a photo, asked of MiGallery in ONE request
   * (`GET /api/users/avatar-presence`), or `null` when nobody could say.
   *
   * WHY IT EXISTS (Mi 9T, 2026-10-13): a salon open asked the avatar of every member and learned
   * that a member has no photo by being refused - 37 `404`s in one walk, each a console error line,
   * 25 of them in one open. The gallery's own table already holds the fact; asking it for the list
   * is one request where the refusals were one per face.
   *
   * - an estate with no provider (`disabled`) answers an EMPTY set: nobody has a photo here, which is
   *   exactly what every avatar request would have answered;
   * - a gallery that cannot answer - unreachable, our key refused, or an older build without the
   *   route (its `404`) - is `null`: not an answer about anybody's photo, so the caller asks each
   *   avatar as before. Logged once per call at warn, since the client then pays the refusals again.
   */
  async fetchAvatarPresence(userIds: readonly string[]): Promise<Set<string> | null> {
    const own = userIds.filter((id) => this.devAvatars.has(id));
    const upstream = await this.fetchGalleryPresence(userIds);
    if (upstream === null) return null;
    const present = own.length === 0 ? upstream : new Set([...upstream, ...own]);
    return this.applyChoicesToPresence(userIds, present);
  }

  /**
   * THE MEMBER'S OWN CHOICE OVERRIDES THE GALLERY'S AUTOMATIC ANSWER: "no photo" removes the id (the
   * automatic pick never comes back), a chosen photo adds it (the avatar route then cuts the square;
   * a lapsed one answers its own 404 once and is remembered absent). Without the store, or when it
   * cannot be read, the gallery's answer stands - and the failure is logged, not hidden.
   */
  private async applyChoicesToPresence(
    userIds: readonly string[],
    present: Set<string>
  ): Promise<Set<string>> {
    if (!this.choices) return present;
    let chosen;
    try {
      chosen = await this.choices.choicesOf(userIds);
    } catch (error) {
      this.logger.warn(
        `Avatar choices unreadable for ${userIds.length} id(s) - the gallery's presence answer stands: ${String(error)}`
      );
      return present;
    }
    if (chosen.size === 0) return present;
    const out = new Set(present);
    for (const [id, choice] of chosen) {
      if (choice.mode === 'none' || choice.lapsed) out.delete(id);
      else out.add(id);
    }
    return out;
  }

  /** The gallery's half of {@link fetchAvatarPresence}. */
  private async fetchGalleryPresence(userIds: readonly string[]): Promise<Set<string> | null> {
    if (!this.avatarApiKey) return new Set();
    if (userIds.length === 0) return new Set();
    const admission = this.health.admit();
    if (admission === 'skip') return null;
    try {
      const response = await axios.get<{ withPhoto?: unknown }>(
        `${this.avatarApiUrl}/api/users/avatar-presence`,
        {
          headers: { 'x-api-key': this.avatarApiKey },
          params: { ids: userIds.join(',') },
          timeout: UPSTREAM_TIMEOUT_MS,
          maxRedirects: 0,
        }
      );
      this.noteAnswered(admission);
      const withPhoto = response.data?.withPhoto;
      if (!Array.isArray(withPhoto)) {
        this.logger.warn(
          `Avatar presence from ${this.avatarApiUrl} carried no withPhoto list - clients will ask each avatar`
        );
        return null;
      }
      return new Set(withPhoto.filter((id): id is string => typeof id === 'string'));
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const detail = axios.isAxiosError(error)
        ? `${error.code ?? `HTTP ${status ?? 'no status'}`} ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
      // ONE classifier for both paths: only no-response or a gateway/edge status is an outage, and its
      // line is the `DOWN` transition, never one per call. Any other status (a 404 from an older build
      // without the route, a refused key) is an answer - the gallery is up - and the call keeps its warn.
      const kind = classifyUpstreamFailure(axios.isAxiosError(error), status);
      if (kind === 'outage') {
        this.noteUnanswered(admission, detail);
        return null;
      }
      if (kind === 'answer') this.noteAnswered(admission);
      else this.health.release(admission);
      this.logger.warn(
        `Avatar presence unavailable from ${this.avatarApiUrl} for ${userIds.length} id(s): ${detail} - clients will ask each avatar`
      );
      return null;
    }
  }

  /**
   * Fetch one user's avatar from MiGallery.
   *
   * NEVER THROWS FOR AN UPSTREAM CONDITION. An avatar is an optional decoration: whatever happens
   * upstream, the client draws initials, so the only question this method answers is which of the
   * three outcomes it was - and the log line is what tells the causes of `unavailable` apart.
   * The one exception is a malformed identifier, which is a fault in the REQUEST and stays a 400.
   *
   * The benign absence is deliberately NOT logged: a 404 forwarded as a 404 hides nothing, and it is
   * the common case rather than the edge one. What is logged is every cause that is ours.
   */
  async fetchUserAvatar(userId: string): Promise<AvatarOutcome> {
    if (!AVATAR_SUBJECT_ID.test(userId)) {
      throw new HttpException('Invalid user ID', HttpStatus.BAD_REQUEST);
    }

    const dev = this.devAvatars.get(userId);
    if (dev) return { kind: 'image', body: dev.body, contentType: dev.contentType, etag: dev.etag };

    // NOT `unavailable`: see the type's docblock. This cannot change while the process lives, so
    // answering "try again" to every render is a storm with no exit.
    if (!this.avatarApiKey) return { kind: 'disabled' };

    // THE MEMBER'S CHOICE COMES BEFORE ANY CACHE. It is one primary-key read, and the cache key of a
    // chosen square carries the square itself, so a changed choice can never be answered from the old
    // photo - by this process or by a sibling replica.
    let choice: Awaited<ReturnType<AvatarChoiceStore['choiceOf']>> = null;
    if (this.choices) {
      try {
        choice = await this.choices.choiceOf(userId);
      } catch (error) {
        // Not an answer about the avatar: a 502 now is retried at once, where the automatic pick would
        // silently override a member's "no photo".
        this.logger.warn(`Avatar choice unreadable for ${userId.slice(0, 8)}: ${String(error)}`);
        return { kind: 'unavailable' };
      }
    }
    if (choice?.mode === 'none') return { kind: 'absent' };
    if (choice?.mode === 'photo') {
      return this.fetchGalleryImage({
        userId,
        cacheKey: chosenCacheKey(userId, choice.assetId, choice.crop),
        url: this.cropUrl(userId, choice.assetId, choice.crop),
        chosen: { lapsed: choice.lapsed },
      });
    }
    return this.fetchGalleryImage({
      userId,
      cacheKey: userId,
      url: `${this.avatarApiUrl}/api/users/${userId}/avatar`,
    });
  }

  /** MiGallery's cut of a chosen photo; every part is forwarded encoded. */
  private cropUrl(userId: string, assetId: string, crop: AvatarCrop): string {
    const q = new URLSearchParams({
      asset: assetId,
      x: String(crop.x),
      y: String(crop.y),
      s: String(crop.s),
    });
    return `${this.avatarApiUrl}/api/users/${encodeURIComponent(userId)}/avatar-crop?${q}`;
  }

  /**
   * The gallery half of {@link fetchUserAvatar}: the cache, the health state and the one upstream
   * request, for the automatic photo and for a chosen square alike.
   */
  private async fetchGalleryImage(target: {
    userId: string;
    cacheKey: string;
    url: string;
    /** Set for a member's CHOSEN square: its 404 means the photo is gone, not "no photo yet". */
    chosen?: { lapsed: boolean };
  }): Promise<AvatarOutcome> {
    const { userId, cacheKey, url, chosen } = target;
    const cached = this.cache.lookup(cacheKey);
    if (cached.state === 'fresh') return cached.answer;

    // THE ONE THING THAT CAN SAY WHETHER THE PHOTO CHANGED. MiGallery keys its ETag on the asset id,
    // so asking it to confirm this version is the only question in the whole chain whose answer is
    // about the PHOTO rather than about a clock. Null on a miss: there is nothing to confirm.
    const revalidating = cached.state === 'stale' ? cached.answer : null;

    // A GALLERY KNOWN TO BE DOWN IS NOT ASKED BY EVERY FACE (2026-11-05, five hours of it): one probe
    // goes out, the rest are answered from the state. A stale copy is not served either - the client
    // draws initials exactly as it does for any 502.
    const admission = this.health.admit();
    if (admission === 'skip') return { kind: 'unavailable', shortCircuited: true };

    try {
      const response = await axios.get<ArrayBuffer>(url, {
        headers: {
          'x-api-key': this.avatarApiKey,
          ...(revalidating ? { 'If-None-Match': revalidating.etag } : {}),
        },
        responseType: 'arraybuffer',
        timeout: UPSTREAM_TIMEOUT_MS,
        // Disable redirects: following them to unknown destinations is a SSRF vector.
        maxRedirects: 0,
        // A 304 IS AN ANSWER, AND ONLY WHEN WE ASKED THE QUESTION. axios's default rejects it as an
        // error, which would classify "unchanged" as an outage. It is accepted only while a
        // conditional request is in flight, so an unsolicited 304 - which would leave us with an
        // empty body and nothing to revive - still lands in the catch and is reported, not stored.
        validateStatus: (status) =>
          (status >= 200 && status < 300) || (revalidating !== null && status === 304),
      });

      this.noteAnswered(admission);
      if (revalidating && response.status === 304) {
        const outcome = { kind: 'image', ...revalidating } as const;
        this.cache.set(cacheKey, outcome);
        return outcome;
      }

      const outcome = {
        kind: 'image',
        body: Buffer.from(response.data),
        // Pass the upstream's type through rather than asserting JPEG. The proxy does not know what
        // the gallery stores, and hardcoding it mislabels every PNG or WebP it serves.
        contentType: String(response.headers['content-type'] ?? 'image/jpeg'),
        // KEPT WHOLE, WEAK MARKER AND QUOTES INCLUDED. It is an opaque token: re-deriving, trimming
        // or re-quoting it is how a validator stops matching the thing that issued it.
        etag: typeof response.headers['etag'] === 'string' ? response.headers['etag'] : undefined,
      } as const;
      this.cache.set(cacheKey, outcome);
      if (chosen?.lapsed) await this.clearLapse(userId);
      return outcome;
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      const failure = classifyUpstreamFailure(axios.isAxiosError(error), status);
      // A refusal of ANY other status is the gallery answering; a local fault (a cache or Buffer
      // exception after an answer) is neither, and must not flip the outage state.
      if (failure === 'answer') this.noteAnswered(admission);
      else if (failure === 'local') this.health.release(admission);

      if (status !== undefined && isCacheableAbsence(status)) {
        const outcome = { kind: 'absent' } as const;
        this.cache.set(cacheKey, outcome);
        if (chosen && !chosen.lapsed) await this.markLapsed(userId);
        return outcome;
      }

      if (chosen && status === 422) {
        // A square MiGallery refuses was validated when it was saved: reaching this is OUR defect
        // (a changed contract), so it accuses at error and draws initials rather than guessing.
        this.logger.error(
          `MiGallery refused the stored square of ${userId.slice(0, 8)} (HTTP 422) - the avatar contract changed`
        );
        return { kind: 'unavailable' };
      }

      // OUR KEY IS BEING REFUSED - the one cause here that a human must act on, and the one that
      // would otherwise blank every face on the site silently. It must never share a level with a
      // transient blip. It also never reaches the browser as a 401: this service's credentials are
      // not the user's, and a 401 crossing that boundary is exactly how an unrelated upstream fault
      // becomes a logout.
      if (status === 401 || status === 403) {
        this.logger.error(
          `MiGallery refused our API key (HTTP ${status}) at ${this.avatarApiUrl} - avatars are disabled until it is fixed`
        );
        return { kind: 'unavailable' };
      }

      // LOG WHAT IDENTIFIES THE FAILURE, NOT THE WHOLE OBJECT. Handing an axios error to the Nest
      // logger prints `util.inspect` of the underlying TLS socket - roughly 500 lines per
      // occurrence, `Symbol(kCapture)` and all. Eleven timeouts in one five-minute window produced
      // 5 581 log lines on 2026-08-15 and made the service's entire window unreadable, which costs
      // far more than the incident itself: a real line anywhere in that span would not have been
      // found. The cause is `code` and the destination, and both fit on one line.
      //
      // WARN, NOT ERROR: nothing failed for the user, who sees initials either way. It stays loud
      // enough to accuse - a fallback is a signal - and the rate is what says whether it matters,
      // which is why the line is partitionable by subject and destination.
      const detail = axios.isAxiosError(error)
        ? `${error.code ?? `HTTP ${status ?? 'no status'}`} ${error.message}`
        : error instanceof Error
          ? error.message
          : String(error);
      //
      // An OUTAGE is one `DOWN` line (`noteUnanswered`) and then silence: the requests it spares are
      // counted in the return line and logged by the controller as `known-down`. Any other failure is
      // about this id (or ours) and keeps its own line.
      if (failure === 'outage') this.noteUnanswered(admission, detail);
      else {
        this.logger.warn(`Avatar unavailable for ${userId} from ${this.avatarApiUrl}: ${detail}`);
      }
      return { kind: 'unavailable' };
    }
  }

  // -- The member's picker: candidates, their pictures, and the dry run of a square -----------------
  //
  // These asks are made ON BEHALF OF the signed-in member and carry that member's own id only: the
  // controller never forwards an id from the request. They share the gallery's health state with the
  // avatar fetches, so one known outage is one line, not one per tile.

  /**
   * The member's own face-matched MiGallery photos, as the gallery lists them (visible matches only:
   * rejected, waiting, given-away and consent-withdrawn photos are never in it).
   * `unavailable` is not an answer (never "you have no photos"); `disabled` is an estate with no gallery.
   */
  async listCandidates(
    userId: string
  ): Promise<
    | { readonly kind: 'list'; readonly photos: readonly AvatarCandidate[] }
    | { readonly kind: 'unavailable' }
    | { readonly kind: 'disabled' }
  > {
    this.logger.debug(`[AVATAR_CHOICE] candidates asked for ${userId.slice(0, 8)}`);
    if (!AVATAR_SUBJECT_ID.test(userId)) return { kind: 'list', photos: [] };
    if (!this.avatarApiKey) return { kind: 'disabled' };
    const admission = this.health.admit();
    if (admission === 'skip') return { kind: 'unavailable' };
    try {
      const response = await axios.get<{ photos?: unknown }>(
        `${this.avatarApiUrl}/api/users/${encodeURIComponent(userId)}/avatar-candidates`,
        {
          headers: { 'x-api-key': this.avatarApiKey },
          timeout: UPSTREAM_TIMEOUT_MS,
          maxRedirects: 0,
        }
      );
      this.noteAnswered(admission);
      const photos = response.data?.photos;
      if (!Array.isArray(photos)) {
        this.logger.warn(`Avatar candidates from ${this.avatarApiUrl} carried no photos list`);
        return { kind: 'unavailable' };
      }
      return {
        kind: 'list',
        // Only the two fields are kept: nothing else the gallery sends is forwarded to a member.
        photos: photos.filter(isAvatarCandidate).map(({ asset_id, face }) => ({
          asset_id,
          face: { x: face.x, y: face.y, w: face.w, h: face.h },
        })),
      };
    } catch (error) {
      return this.unavailableFrom(error, admission, 'candidates');
    }
  }

  /**
   * One candidate's picture (`thumbnail` for the grid, `preview` for the crop), only while the
   * gallery still counts the photo as the member's: `absent` otherwise, which is its 404.
   */
  async fetchCandidateImage(
    userId: string,
    assetId: string,
    size: 'thumbnail' | 'preview'
  ): Promise<AvatarOutcome> {
    this.logger.debug(`[AVATAR_CHOICE] ${size} of one candidate asked for ${userId.slice(0, 8)}`);
    if (!AVATAR_SUBJECT_ID.test(userId) || !AVATAR_SUBJECT_ID.test(assetId)) {
      throw new HttpException('Invalid identifier', HttpStatus.BAD_REQUEST);
    }
    if (!this.avatarApiKey) return { kind: 'disabled' };
    const admission = this.health.admit();
    if (admission === 'skip') return { kind: 'unavailable', shortCircuited: true };
    try {
      const response = await axios.get<ArrayBuffer>(
        `${this.avatarApiUrl}/api/users/${encodeURIComponent(userId)}/avatar-candidates/${encodeURIComponent(assetId)}/image`,
        {
          headers: { 'x-api-key': this.avatarApiKey },
          params: { size },
          responseType: 'arraybuffer',
          timeout: UPSTREAM_TIMEOUT_MS,
          maxRedirects: 0,
        }
      );
      this.noteAnswered(admission);
      return {
        kind: 'image',
        body: Buffer.from(response.data),
        contentType: String(response.headers['content-type'] ?? 'image/jpeg'),
      };
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        this.noteAnswered(admission);
        return { kind: 'absent' };
      }
      return this.unavailableFrom(error, admission, 'candidate image');
    }
  }

  /**
   * Whether the gallery would serve this square of this photo for the member RIGHT NOW - the check a
   * choice passes before it is stored. `gone`: not one of their photos (404); `invalid`: the square
   * leaves the photo or misses their face (422); `unavailable`: nobody could say, nothing is stored.
   */
  async probeSquare(
    userId: string,
    assetId: string,
    crop: AvatarCrop
  ): Promise<'ok' | 'gone' | 'invalid' | 'unavailable' | 'disabled'> {
    this.logger.debug(`[AVATAR_CHOICE] square probed for ${userId.slice(0, 8)}`);
    if (!this.avatarApiKey) return 'disabled';
    const admission = this.health.admit();
    if (admission === 'skip') return 'unavailable';
    try {
      await axios.get(this.cropUrl(userId, assetId, crop), {
        headers: { 'x-api-key': this.avatarApiKey },
        responseType: 'arraybuffer',
        timeout: UPSTREAM_TIMEOUT_MS,
        maxRedirects: 0,
      });
      this.noteAnswered(admission);
      return 'ok';
    } catch (error) {
      const status = axios.isAxiosError(error) ? error.response?.status : undefined;
      if (status === 404 || status === 422) {
        this.noteAnswered(admission);
        return status === 404 ? 'gone' : 'invalid';
      }
      this.unavailableFrom(error, admission, 'square probe');
      return 'unavailable';
    }
  }

  /** The shared tail of the picker's asks: classify, record the health transition, log, answer unavailable. */
  private unavailableFrom(
    error: unknown,
    admission: UpstreamAdmission,
    what: string
  ): { readonly kind: 'unavailable' } {
    const status = axios.isAxiosError(error) ? error.response?.status : undefined;
    const detail = axios.isAxiosError(error)
      ? `${error.code ?? `HTTP ${status ?? 'no status'}`} ${error.message}`
      : error instanceof Error
        ? error.message
        : String(error);
    const failure = classifyUpstreamFailure(axios.isAxiosError(error), status);
    if (failure === 'outage') this.noteUnanswered(admission, detail);
    else {
      if (failure === 'answer') this.noteAnswered(admission);
      else this.health.release(admission);
      this.logger.warn(`Avatar ${what} unavailable from ${this.avatarApiUrl}: ${detail}`);
    }
    return { kind: 'unavailable' };
  }

  /** The lapse is recorded ONCE; a store failure is logged and never fails the avatar. */
  private async markLapsed(userId: string): Promise<void> {
    try {
      await this.choices?.markLapsed(userId);
    } catch (error) {
      this.logger.warn(
        `Could not record the lapsed avatar of ${userId.slice(0, 8)}: ${String(error)}`
      );
    }
  }

  private async clearLapse(userId: string): Promise<void> {
    try {
      await this.choices?.clearLapse(userId);
    } catch (error) {
      this.logger.warn(
        `Could not clear the lapsed avatar of ${userId.slice(0, 8)}: ${String(error)}`
      );
    }
  }
}
