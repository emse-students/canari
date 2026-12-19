import { Injectable, HttpException, HttpStatus, Logger, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import axios from 'axios';
import { createHash } from 'node:crypto';
import { AvatarCache, isCacheableAbsence } from './avatar.cache';
import { loadDevAvatars, type DevAvatar } from './dev-avatar-override';
import { AvatarChoiceStore } from './avatar-choice.store';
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

/** The shape of a photo version as MiGallery states it: 16 lowercase hex (`avatarVersionOfAsset`). */
export const AVATAR_VERSION = /^[0-9a-f]{16}$/;

/**
 * The version of the photo an upstream `ETag` names: the first 16 hex of a SHA-256 over the validator
 * (the CROP key MiGallery names its ETag by: asset, face and box) with its weak marker and quotes removed. MiGallery derives the SAME string from the asset id the
 * ETag is keyed on (`avatarVersionOfEtag` there), so a body served here can be checked against the
 * version a client asked for. Pinned by the shared vector in `avatar-version.spec.ts`.
 */
export function avatarVersionOfEtag(etag: string): string {
  return createHash('sha256')
    .update(etag.replace(/^W\//, '').replace(/^"|"$/g, ''))
    .digest('hex')
    .slice(0, 16);
}

/** Who has a photo, and the version each photo is on when the gallery states it. */
export interface AvatarPresence {
  readonly present: Set<string>;
  /** Only ids in `present`; EMPTY from a gallery that predates versions, which is "not stated". */
  readonly versions: Map<string, string>;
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
    const ownKey = this.configService.get<string>('MIGALLERY_AVATAR_API_KEY', '');
    const legacyKey = this.configService.get<string>('MIGALLERY_API_KEY', '');
    this.avatarApiKey = ownKey || legacyKey;
    if (!ownKey && legacyKey) {
      // A SIGNAL, never a path: the shared key reaches every MiGallery purpose, so narrowing it for
      // one breaks the other (2026-12-06). Removal condition: docs/wiki/legacy-compatibility.md.
      this.logger.warn(
        'MIGALLERY_AVATAR_API_KEY is not set: using the shared legacy MIGALLERY_API_KEY; ' +
          'set MIGALLERY_AVATAR_API_KEY'
      );
    }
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
        'MIGALLERY_AVATAR_API_KEY is not set - this estate has no avatar provider, so every avatar ' +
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
    return (await this.fetchAvatarPresenceWithVersions(userIds))?.present ?? null;
  }

  /**
   * {@link fetchAvatarPresence} plus the version each photo is on, when the gallery states it (an
   * older one does not: `versions` is then empty and a client revalidates as before). A dev
   * account's explicit avatar has no version either. The versions of members who chose "no photo"
   * leave with them, so a withdrawn photo can never keep a version.
   */
  async fetchAvatarPresenceWithVersions(
    userIds: readonly string[]
  ): Promise<AvatarPresence | null> {
    const own = userIds.filter((id) => this.devAvatars.has(id));
    const upstream = await this.fetchGalleryPresence(userIds);
    if (upstream === null) return null;
    const present = own.length === 0 ? upstream.present : new Set([...upstream.present, ...own]);
    const kept = await this.withoutChosenNone(userIds, present);
    if (kept === null) return null;
    const versions = new Map<string, string>();
    for (const [id, version] of upstream.versions) if (kept.has(id)) versions.set(id, version);
    return { present: kept, versions };
  }

  /**
   * "Aucune photo" is the member's own word: their id leaves the presence list, whatever the gallery
   * holds. FAILS CLOSED: if the choices cannot be read nobody can say who has a photo, so the answer is
   * `null` (clients ask each avatar, and the avatar route answers 502 for the same reason) - never a
   * list that says "has a photo" for a member who chose none. Logged.
   */
  private async withoutChosenNone(
    userIds: readonly string[],
    present: Set<string>
  ): Promise<Set<string> | null> {
    if (!this.choices) return present;
    try {
      const none = await this.choices.noneAmong(userIds);
      if (none.size === 0) return present;
      return new Set([...present].filter((id) => !none.has(id)));
    } catch (error) {
      this.logger.warn(
        `Avatar choices unreadable for ${userIds.length} id(s) - presence unanswered rather than wrong: ${String(error)}`
      );
      return null;
    }
  }

  /**
   * Drops the cached answer for one member, so the next request asks the gallery again. Called when
   * the member returns from MiGallery's own picker: the 1 h image and the 10 min absence would
   * otherwise hide the change from them. This process only; other viewers wait for the lifetimes in
   * docs/wiki/services/core-service-avatars.md ("The avatar choice").
   */
  forgetCached(userId: string): void {
    this.logger.log(`[AVATAR_CHOICE] ${userId.slice(0, 8)}: cached avatar dropped`);
    this.cache.forget(userId);
  }

  /**
   * The versions the gallery stated, held to what a URL part may be: only ids it also listed as having
   * a photo, only 16 lowercase hex. Anything else is DROPPED and logged once per call, because an
   * unreadable version must read as "not stated" (the client revalidates) and never reach a URL.
   */
  private versionsOf(raw: unknown, present: ReadonlySet<string>): Map<string, string> {
    const out = new Map<string, string>();
    if (raw === undefined) return out; // an older gallery: nothing stated, nothing to say
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
      this.logger.warn('Avatar presence versions are not an object - clients will revalidate');
      return out;
    }
    let dropped = 0;
    for (const [id, version] of Object.entries(raw)) {
      if (present.has(id) && typeof version === 'string' && AVATAR_VERSION.test(version)) {
        out.set(id, version);
      } else dropped++;
    }
    if (dropped > 0) {
      this.logger.warn(
        `Avatar presence: ${dropped} unusable version(s) dropped - those faces revalidate`
      );
    }
    return out;
  }

  /**
   * Drops the held copy of one member because a client asked for a version it does not match: the
   * copy is older than the photo the presence answer named. This process only; logged, since a held
   * copy found stale is the evidence the hour-long image lifetime is doing work.
   */
  forgetStale(userId: string): void {
    this.logger.log(
      `[AVATAR_VERSION] ${userId.slice(0, 8)}: held copy does not match the asked version, dropped`
    );
    this.cache.forget(userId);
  }

  /** The gallery's half of {@link fetchAvatarPresence}. */
  private async fetchGalleryPresence(userIds: readonly string[]): Promise<AvatarPresence | null> {
    const nobody = { present: new Set<string>(), versions: new Map<string, string>() };
    if (!this.avatarApiKey) return nobody;
    if (userIds.length === 0) return nobody;
    const admission = this.health.admit();
    if (admission === 'skip') return null;
    try {
      const response = await axios.get<{ withPhoto?: unknown; versions?: unknown }>(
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
      const present = new Set(withPhoto.filter((id): id is string => typeof id === 'string'));
      return { present, versions: this.versionsOf(response.data?.versions, present) };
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
   * The answer owed to a member who chose "Aucune photo", or `null` when they did not (and when no
   * choice store is wired). FAILS CLOSED: an unreadable choice is `unavailable`, not an answer about the
   * avatar, because a 502 is retried at once where a photo would silently override a member's "no photo".
   */
  private async chosenNoneOutcome(userId: string): Promise<AvatarOutcome | null> {
    if (!this.choices) return null;
    try {
      return (await this.choices.noneAmong([userId])).has(userId) ? { kind: 'absent' } : null;
    } catch (error) {
      this.logger.warn(`Avatar choice unreadable for ${userId.slice(0, 8)}: ${String(error)}`);
      return { kind: 'unavailable' };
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

    // A DEV ACCOUNT'S EXPLICIT FACE YIELDS TO THE MEMBER'S "AUCUNE PHOTO" (bench fixture, 2026-12-19):
    // choosing none in the app clears it and choosing the gallery's own photo back restores it, so the
    // "no photo" paths can be read on dev without MiGallery. Presence already worked this way.
    const dev = this.devAvatars.get(userId);
    if (dev) {
      const refused = this.choices ? await this.chosenNoneOutcome(userId) : null;
      if (refused) return refused;
      return { kind: 'image', body: dev.body, contentType: dev.contentType, etag: dev.etag };
    }

    // NOT `unavailable`: see the type's docblock. This cannot change while the process lives, so
    // answering "try again" to every render is a storm with no exit.
    if (!this.avatarApiKey) return { kind: 'disabled' };

    // "AUCUNE PHOTO" COMES BEFORE ANY CACHE AND ANY ASK: the member's word, one primary-key read. A
    // member who chose nothing has no row and is served as ever (the gallery's own choice or pick).
    // Guarded here so a build with no choice store adds no await to this path (the outage specs
    // count microtasks).
    if (this.choices) {
      const refused = await this.chosenNoneOutcome(userId);
      if (refused) return refused;
    }

    const cached = this.cache.lookup(userId);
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
      const url = `${this.avatarApiUrl}/api/users/${userId}/avatar`;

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
        this.cache.set(userId, outcome);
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
      this.cache.set(userId, outcome);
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
        this.cache.set(userId, outcome);
        return outcome;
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
}
