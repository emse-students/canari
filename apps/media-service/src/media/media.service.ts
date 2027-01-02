import { accessKeys } from './access-keys';
import {
  Inject,
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
  BadRequestException,
  UnprocessableEntityException,
  ForbiddenException,
  NotFoundException,
  ConflictException,
  HttpException,
  HttpStatus,
  InternalServerErrorException,
  PayloadTooLargeException,
} from '@nestjs/common';
import { StorageService, type StoredObject } from './storage.service';
import { mediaRetention, type MediaRetentionDays } from './retention-settings';
import { parseByteRange } from './byte-range';
import {
  OwnerErasedException,
  datesFromBeforeTheErasure,
  openedBeforeTheErasure,
  erasedOwnerKey,
  requireErasedOwnerSecret,
  erasedOwnerKeptMs,
} from './erased-owners';
import { MediaIndex } from './media-index';
import { ObservatoryAccumulator, kindOfClass, type MediaObservatory } from './media-observatory';
import { PostgresIndexBackend, mediaIndexPool } from './media-index-postgres';
import { UPLOAD_STAGING_PREFIX } from './upload-session-store';
import {
  orphanGraceMs,
  planOrphanReclaim,
  type IndexVerdict,
  type OrphanReclaimPlan,
} from './orphan-reclaim';
import { v4 as uuidv4 } from 'uuid';
import { createHash } from 'crypto';
import { typeormSynchronize } from '../typeorm-synchronize';
import { Readable } from 'stream';
import sharp from 'sharp';

/** UUID v4 pattern - used to validate user-supplied IDs before path joins and property accesses. */
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/**
 * The options of a section that reads the upload ledger (a budget's check, an upload counted as
 * running, the sweep's trim of the erased-owner records). Every other section - every download -
 * reads neither the ledger nor `pg_locks`.
 */
const LEDGER = { ledger: true } as const;
/** Most untracked ids the reconciler names in ONE log line; the whole list is in the response. */
const ORPHAN_ID_LOG_CAP = 300;

/** The Nest token of the booted {@link MediaIndex} the service reads and writes through. */
export const MEDIA_INDEX = Symbol('MEDIA_INDEX');

/**
 * Builds the index every estate runs: the pool from `DB_*`, the tables checked (or, locally,
 * applied), the JSON file imported when a build without Postgres wrote it, every row loaded. A failure
 * refuses the boot - a media-service with no index would answer every read as absent.
 */
export async function bootMediaIndex(): Promise<MediaIndex<MediaMetaEntry>> {
  // Every reservation keys its owner under a key derived from MEDIA_ERASED_OWNER_SECRET
  // (`erasedOwnerKey`): without it every upload would fail in its section, so the boot refuses
  // instead of answering 500s.
  requireErasedOwnerSecret();
  // An estate that could verify NO access token (no public key, no open HS256 window) would answer
  // every request 500: refuse the boot instead, naming the missing key (`access-keys.ts`).
  accessKeys();
  const pool = mediaIndexPool();
  pool.on('error', (err) => {
    // An idle connection the server closed: the pool replaces it; a section in flight fails on its own.
    new Logger('MediaIndexPool').error(`[INDEX] idle Postgres connection lost: ${err.message}`);
  });
  // The estate's lock namespace, and an EXIT when the liveness lock is lost (media-index-postgres.ts):
  // every other replica then reads this boot as dead (the backend's default).
  const backend = new PostgresIndexBackend<MediaMetaEntry>(pool);
  await backend.prepareSchema();
  const index = new MediaIndex<MediaMetaEntry>(backend);
  // The legacy JSON index is no longer read: a database with no `import` mark refuses the boot, but
  // for the local stack and the CI boot (the schema is built here, so the database is a new one).
  await index.boot(typeormSynchronize());
  return index;
}

/**
 * Encrypted chat media blobs are purged after this idle period.
 *
 * Was 30 days until 2026-09-23. The August decision was "keep 30 days and make the clock honest
 * instead of moving it", because the window then measured *"since the last device that did not
 * already hold it fetched it"* rather than use - `POST /media/touch` closed that gap, so the
 * premise of keeping it short is spent. Measured on production before moving it: the bucket held
 * 66 MB against 73 GB free, and the sweep was taking ~1.5 objects/day, so +60 days costs ~150 MB.
 *
 * Only the `ephemeral` class ever reaches this clock - see {@link isSweepable}.
 */
const RETENTION_MS = 90 * 24 * 60 * 60 * 1000;
// Since 2026-11-14 RETENTION_MS is the window of an `ephemeral` file uploaded BEFORE the duration
// became an admin setting (an entry with no `idleRetentionMs`); a file uploaded since carries the
// window in force at its upload (`retention_idle_file_days`, docs/wiki/retention-settings.md). Since
// 2026-12-13 an object MOVED into `ephemeral` (a released post's media) is stamped the same way, at
// the move, so only entries from before the setting keep the constant.
/**
 * A reel SENT IN A CONVERSATION (`chat-reel`) is deleted this long after it was UPLOADED - not after
 * it was last read. `lastAccessAt` is refreshed by every download, so an idle clock would let a reel
 * watched every 29 days live for ever, the opposite of the promise the member was shown ("supprime
 * des serveurs apres 30 jours"). Overridable by env so a bench can cross it in seconds.
 * [reels-in-chat](docs/wiki/frontend/modules/reels-in-chat.md)
 */
const CHAT_REEL_RETENTION_DAYS = 30;
const CHAT_REEL_RETENTION_MS = positiveIntEnv(
  'MEDIA_CHAT_REEL_RETENTION_MS',
  CHAT_REEL_RETENTION_DAYS * 24 * 60 * 60 * 1000
);
// Since 2026-11-14 CHAT_REEL_RETENTION_MS is the window of a `chat-reel` uploaded BEFORE the duration
// became an admin setting (no written hold); a file uploaded or held since carries the due time in
// force at that moment (`retention_chat_reel_days`). The env override, a bench's way to cross the
// window in seconds, still wins over the setting when it is set (`chatReelWindowMs`).
const CHAT_REEL_RETENTION_OVERRIDDEN = (process.env.MEDIA_CHAT_REEL_RETENTION_MS ?? '') !== '';
/**
 * The `code` of the ONE 429 that is a verdict, the daily `chat-reel` budget (RC-13): the client's
 * `CHAT_REEL_OVER_BUDGET` in `frontend/src/lib/utils/mediaErrors.ts` is the other copy of this string.
 */
export const CHAT_REEL_OVER_BUDGET = 'chat-reel-over-budget';

/**
 * What one member may upload as `chat-reel` per rolling 24 hours, so a single account cannot fill
 * the store (user, 2026-10-09: 500 MB). Counted from the metadata - `ownerId` is the only
 * attribution this service has - and refused with a 429, an ANSWER the client must not retry blindly.
 */
const CHAT_REEL_DAILY_BYTES = positiveIntEnv('MEDIA_CHAT_REEL_DAILY_BYTES', 500 * 1024 * 1024);
/**
 * The `code` of the 422 that says a member reached the daily bound on everything they upload: an
 * ANSWER, like {@link CHAT_REEL_OVER_BUDGET}. `MEMBER_UPLOAD_OVER_BUDGET` in
 * `frontend/src/lib/utils/mediaErrors.ts` is the other copy of this string.
 *
 * WHY 422 AND NOT 429. An app released before this code existed reads only the status. It holds an
 * attachment answered 429 on its retry ladder with no count, sending the file again each minute; a
 * 422 it fails for good, with its generic "refused" line. So the status is the one every released
 * app stops on, and the code is what a current app explains.
 */
export const MEMBER_UPLOAD_OVER_BUDGET = 'member-upload-over-budget';
/**
 * What one member may upload per rolling 24 hours, every class and every MEMBER upload route
 * together - the plain upload, the legacy chunked routes, the resumable sessions -
 * (lead, 2026-11-13: 2 GB). Measured on production over 60 days before it was chosen: the busiest
 * member-day held 22 files, under a per-file ceiling of 100 MB
 * (docs/wiki/services/media-service.md).
 */
const MEMBER_DAILY_UPLOAD_BYTES = positiveIntEnv(
  'MEDIA_MEMBER_DAILY_UPLOAD_BYTES',
  2 * 1024 * 1024 * 1024
);
/** The shortest life an unclaimed `reel-pending` upload may be given - see {@link resolvePendingReelTtlMs}. */
export const PENDING_REEL_TTL_FLOOR_MS = 60 * 60 * 1000;
const PENDING_REEL_TTL_DEFAULT_MS = 24 * 60 * 60 * 1000;

/**
 * How long a FEED reel's upload (`reel-pending`) that no post has claimed lives, from the env value.
 *
 * The client uploads and then publishes in the next second; a gap of a day is a publish that failed,
 * was killed or was cancelled after the bytes had landed (reels audit, 2026-10-11: 14-35 MB left for
 * ever). The window is DESTRUCTIVE, so a value under {@link PENDING_REEL_TTL_FLOOR_MS} REFUSES TO
 * BOOT rather than being honoured: `86400` meant as seconds would otherwise be 86 s, and every reel
 * published by a phone that slept for two minutes between its upload and its post would be deleted.
 * An unset or unparseable value is the default (24 h). [reels](docs/wiki/frontend/modules/reels.md)
 *
 * @throws {Error} on a value under the floor - at module load, so the service does not start.
 */
export function resolvePendingReelTtlMs(raw: string | undefined): number {
  const parsed = Number.parseInt(raw ?? '', 10);
  if (!Number.isFinite(parsed)) return PENDING_REEL_TTL_DEFAULT_MS;
  if (parsed < PENDING_REEL_TTL_FLOOR_MS) {
    throw new Error(
      `MEDIA_PENDING_REEL_TTL_MS=${raw} is under the ${PENDING_REEL_TTL_FLOOR_MS} ms floor (milliseconds, not seconds) - refusing to start`
    );
  }
  return parsed;
}
const PENDING_REEL_TTL_MS = resolvePendingReelTtlMs(process.env.MEDIA_PENDING_REEL_TTL_MS);
/**
 * At most this many objects are deleted per sweep run. A destructive loop with no ceiling is one bad
 * predicate away from emptying the store in one pass; past it the rest waits for the next run, and
 * the summary says so.
 */
const PURGE_MAX_PER_RUN = 500;
const DAY_MS = 24 * 60 * 60 * 1000;
/** How old an upload may be and still be claimed as a booking space's poster (`claimPosters`). */
export const POSTER_CLAIM_WINDOW_MS = DAY_MS;
/**
 * When an unclaimed `poster-pending` upload is swept: TWICE the claim window, so the sweep can never
 * take an upload a claim may still accept - the two predicates are disjoint by construction.
 */
export const POSTER_PENDING_TTL_MS = 2 * POSTER_CLAIM_WINDOW_MS;
/** The classes a CLAIMED poster carries; only {@link MediaService.releasePosters} moves them. */
export const POSTER_CLASSES: ReadonlySet<string> = new Set(['poster', 'poster-association']);
/**
 * The class a CLAIMED month calendar object carries (social-service, `calendar-months`): a space's
 * published PDF and PNG and the photo its months draw on. Only {@link MediaService.releaseCalendarSheets}
 * moves it out.
 */
export const CALENDAR_SHEET_CLASSES: ReadonlySet<string> = new Set(['calendar-sheet']);

/**
 * A FAMILY OF CLAIMED OBJECTS: uploaded `pending` by the one client field that names it, swept by
 * age unless a service claims it into one of `claimed`, bound to one key (`claimedFor`), then kept
 * until that service releases it. Booking posters were the first; the month calendar is the second,
 * and shares every rule - one implementation, two tables of names.
 */
export interface ClaimFamily {
  /** The class the client names at upload. */
  pending: RetentionClass;
  /** The classes a claim may set; only the family's release moves an object out of them. */
  claimed: ReadonlySet<string>;
  /** How the logs name it. */
  label: string;
}

/** The claim families, by name - see {@link ClaimFamily}. */
export const CLAIM_FAMILIES = {
  poster: { pending: 'poster-pending', claimed: POSTER_CLASSES, label: 'Poster' },
  'calendar-sheet': {
    pending: 'calendar-sheet-pending',
    claimed: CALENDAR_SHEET_CLASSES,
    label: 'Calendar sheet',
  },
} as const satisfies Record<string, ClaimFamily>;
export type ClaimFamilyName = keyof typeof CLAIM_FAMILIES;

/** Every class a family's claim sets: refused at upload and by `internal/retention-class`. */
export const CLAIMED_CLASSES: ReadonlySet<string> = new Set([
  ...POSTER_CLASSES,
  ...CALENDAR_SHEET_CLASSES,
]);

/** Every class a family's upload names: swept by age ({@link POSTER_PENDING_TTL_MS}) when unclaimed. */
export const PENDING_CLAIM_CLASSES: ReadonlySet<string> = new Set(
  Object.values(CLAIM_FAMILIES).map((f) => f.pending)
);
/**
 * How long a tombstone lives when it carries no stamp of its own ({@link MediaMetaEntry.tombstoneExpiresAt}):
 * every tombstone written before the window became an admin setting (core-service migration 059), and one
 * a purge wrote while no setting was held. The 90 days the index always kept them.
 */
const META_TOMBSTONE_MAX_AGE_MS = 90 * 24 * 60 * 60 * 1000;

/**
 * The instant a tombstone leaves the index: the stamp it was written with, else its purge plus the
 * legacy window. THE SWEEP READS THIS AND NO DURATION, so a changed setting moves no tombstone already
 * stored (owner, 2026-11-14: a lowered duration applies to new content only). Null for a live entry.
 */
export function tombstoneExpiry(
  entry: Pick<MediaMetaEntry, 'purgedAt' | 'tombstoneExpiresAt'>
): number | null {
  if (!entry.purgedAt) return null;
  return entry.tombstoneExpiresAt ?? entry.purgedAt + META_TOMBSTONE_MAX_AGE_MS;
}
/**
 * How long a REMOVAL row (a trimmed tombstone, a forgotten erased-owner record) stays in Postgres
 * before the sweep reaps it (media-index.ts). A week: far past the hour within which every replica
 * reads it (each runs the sweep, a section, hourly), and short enough that "this account was erased"
 * does not stay answerable from every dump.
 */
export const REMOVAL_ROW_KEPT_MS = 7 * 24 * 60 * 60 * 1000;
/** How long the record of an erased owner outlives the latest erasure call - see {@link erasedOwnerKeptMs}. */
const ERASED_OWNER_KEPT_MS = erasedOwnerKeptMs();
const DEFAULT_SWEEP_MS = 60 * 60 * 1000;
/** Width of one bucket in the admin panel's growth breakdown. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

/** A positive integer from the environment, or the default: an unset or garbled value is not a zero. */
function positiveIntEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Renders a window for a log line, so no message ever spells a duration next to its constant. */
function msToDays(ms: number): number {
  return Math.round(ms / (24 * 60 * 60 * 1000));
}

/**
 * What the media bucket holds, broken down so its size can be EXPLAINED rather than only reported.
 * See {@link MediaService.getStorageStats} for what each field distinguishes.
 */
export interface MediaStorageStats {
  totalBytes: number;
  objectCount: number;
  /**
   * Parts of upload sessions in progress (`upload-staging/`, slice 3): staged bytes, never an index
   * entry, so counted apart from `untracked*` - which would otherwise read every upload in flight as
   * an object the sweep cannot reach.
   */
  uploadStagingCount: number;
  uploadStagingBytes: number;
  /** Bytes last written in each of the last four 7-day windows, index 0 being the most recent. */
  recentBytesByWeek: number[];
  /** Bytes last written before those four windows. */
  olderBytes: number;
  /** Objects whose store reported no modification date, so they are in no window above. */
  undatedCount: number;
  /** Live objects the retention sweep should already have removed. */
  overdueCount: number;
  overdueBytes: number;
  /** Age of the oldest overdue object. Under one sweep interval it is a schedule, over it a fault. */
  overdueOldestMs: number | null;
  /** Present in the bucket, absent from the metadata index - unreachable by the sweep for ever. */
  untrackedCount: number;
  untrackedBytes: number;
  /** Metadata says purged, object still present: a delete that failed. */
  tombstonedCount: number;
  tombstonedBytes: number;
  /** Logos and other plaintext branding, exempt from retention by design - never counted as overdue. */
  publicAssetCount: number;
  publicAssetBytes: number;
  /**
   * Feed objects (posts, post comments, avatars) held for ever. Reported separately because an
   * exempt class with no line of its own is a class whose growth nothing can ever see - the same
   * defect the bucket breakdown was split to fix on 2026-08-18.
   */
  archiveCount: number;
  archiveBytes: number;
  /** Association vault documents: kept for ever AND outliving their uploader's account. */
  associationCount: number;
  associationBytes: number;
  /**
   * CanaReels' videos, kept until their own post expires (its `expiresAt`) and reaped by social-service
   * with the post. Reported on their own line for the reason `archive` is: an exempt class folded
   * into a total is one whose growth nothing can see, and here a count that does not fall back is
   * the signal that the reel worker has stopped.
   */
  reelCount: number;
  reelBytes: number;
  /**
   * Reels sent in conversations: swept by AGE (the chat-reel window from upload, 30 days by default). Its own line, and an `overdue`
   * pair beside it, for the reason `reel` and `archive` have theirs: a count that does not fall back
   * is the signal that the sweep has stopped, and folded into a total nothing could see it.
   */
  chatReelCount: number;
  chatReelBytes: number;
  chatReelOverdueCount: number;
  chatReelOverdueBytes: number;
  /** The window the sweep applies to them, echoed so the reader need not know the constant. */
  chatReelRetentionMs: number;
  /**
   * Reel files a post AND a conversation both hold (reels-in-chat 15.3/15.5) - counted in `reel*`
   * above too, and here on their own: they outlive their post by their chat hold, so a `reel*` line
   * that stays up after the reel worker ran is read against this one before it is called a fault.
   */
  sharedReelCount: number;
  sharedReelBytes: number;
  /**
   * Feed reel uploads no post has claimed yet (`reel-pending`): a publish in progress, or one that
   * failed after its upload. Swept {@link PENDING_REEL_TTL_MS} after upload; a count that does not
   * fall back, or an `overdue` pair that is not zero after a sweep, is the sweep or the claim broken.
   */
  pendingReelCount: number;
  pendingReelBytes: number;
  pendingReelOverdueCount: number;
  pendingReelOverdueBytes: number;
  /** The window the sweep applies to them, echoed so the reader need not know the constant. */
  pendingReelTtlMs: number;
  /**
   * Files of forms' FILE questions (`form-file`): kept by the idle sweep, deleted by social-service's
   * form-file purge days after the answer. A count that only grows is that purge stopped.
   */
  formFileCount: number;
  formFileBytes: number;
  /**
   * Sealed segments of lives (`live/<liveId>/<name>`), outside the metadata index by design and
   * deleted by social-service's live sweep when their live ends (or when its replay goes). Read from
   * THEIR OWN STORE, the `live_segments` volume that is never backed up (live replays WP-R3), so they
   * are NOT in `totalBytes`, `objectCount` or the weekly buckets, which describe the backed-up object
   * store. A count that does not fall back to zero between lives and replays is that sweep stopped.
   */
  liveSegmentCount: number;
  liveSegmentBytes: number;
  /**
   * Booking posters, pending and claimed (`poster-pending`, `poster`, `poster-association`). A
   * pending one is swept by age; a claimed one goes when social-service releases it.
   */
  posterCount: number;
  posterBytes: number;
  /**
   * Month calendar objects, pending and claimed (`calendar-sheet-pending`, `calendar-sheet`): a
   * space's published PDF and PNG and its months' photos. Pending ones are swept by age; claimed
   * ones go when social-service releases them.
   */
  calendarSheetCount: number;
  calendarSheetBytes: number;
  /**
   * Live objects carrying no class at all: everything stored before the sweep became an allowlist
   * (2026-10-01), and every upload from a client too old to name its surface. The sweep may not
   * touch them, so this line is where their growth shows.
   */
  unclassifiedCount: number;
  unclassifiedBytes: number;
  /** Echoed so the reader does not have to know the constants to interpret the numbers. */
  retentionMs: number;
  sweepIntervalMs: number;
  /** Aggregates for the admin observatory: kinds, per-owner distribution, months, expiry. */
  observatory: MediaObservatory;
}

/**
 * Why an object is gone. `reel_expired` (a `chat-reel` swept by age), `reel_deleted` (its sender
 * took it back) and `reel_moderated` (a moderator purged a file a conversation cites, every hold at
 * once - reels-in-chat 15.4) are answered `410` like `retention_expired`: the member is told the
 * video is gone, not that it never existed ({@link isGoneTombstone}). The reason is recorded for the
 * operator only; no client is told it (a DM is not told that a salon was moderated).
 */
type PurgeReason =
  | 'retention_expired'
  | 'manual_delete'
  | 'reel_expired'
  | 'reel_deleted'
  | 'reel_moderated';

/** The reasons that say TIME took the object (its window ran out), not a person or a moderator. */
const PURGED_BY_TIME: ReadonlySet<PurgeReason> = new Set<PurgeReason>([
  'retention_expired',
  'reel_expired',
]);

/**
 * THE ONE TOMBSTONE BUILDER: the entry every purge leaves behind (sweep, reel purge, form-file purge,
 * manual delete, account erasure).
 *
 * A tombstone a purge BY TIME leaves on a pending REEL upload (`reel-pending`, `chat-reel`) keeps its
 * `ownerId` and `retentionClass` - data minimisation: no other class does (review of #4055, register
 * C6): the reel claim reads
 * them to tell its uploader that their own pending upload EXPIRED - curable by uploading it again -
 * from an id that was never theirs (review of #4055: dropped, the "already swept" answer could never
 * be given, and a create delayed past the sweep got a refusal no Retry could cure). Every other
 * reason (a delete, a moderation, an erasure) keeps neither: nothing reads them, and an erased
 * account's id stays off its tombstones. The account erasure also strips the owner from the
 * time-purge tombstones it finds ({@link MediaService.removeAllOwnedBy}).
 */
function tombstoneOf(
  entry:
    | Pick<MediaMetaEntry, 'createdAt' | 'lastAccessAt' | 'ownerId' | 'retentionClass' | 'size'>
    | undefined,
  now: number,
  purgeReason: PurgeReason,
  tombstoneDays?: number
): MediaMetaEntry {
  // DATA MINIMISATION (review of #4055): only an expired pending REEL upload names its uploader -
  // the one tombstone a reader (the claim) needs it on. A swept chat attachment, form file or poster
  // keeps no personal data, as every tombstone kept none before.
  const ownerId = entry?.ownerId;
  const retentionClass = entry?.retentionClass;
  const keeps =
    PURGED_BY_TIME.has(purgeReason) &&
    !!ownerId &&
    EXPIRABLE_REEL_UPLOAD_CLASSES.has(retentionClass ?? '');
  // A purge BY TIME also keeps the ciphertext SIZE (a byte count, no personal data): the re-upload of
  // an expired media ({@link MediaService.restoreExpired}) is refused when its bytes are another length.
  const keepsSize = PURGED_BY_TIME.has(purgeReason) && typeof entry?.size === 'number';
  return {
    createdAt: entry?.createdAt ?? now,
    lastAccessAt: entry?.lastAccessAt ?? now,
    purgedAt: now,
    purgeReason,
    ...(tombstoneDays ? { tombstoneExpiresAt: now + tombstoneDays * DAY_MS } : {}),
    ...(keeps ? { ownerId, retentionClass } : {}),
    ...(keepsSize ? { size: entry?.size } : {}),
  };
}

/**
 * The classes whose time-purged tombstone is an EXPIRED pending reel upload of its owner (the reel
 * claim's `expired`): a `reel-pending` upload the sweep took at its window, or a `chat-reel` whose
 * chat hold ran out. Never a claimed `reel`, a post's image, or anything moderated or deleted.
 */
const EXPIRABLE_REEL_UPLOAD_CLASSES: ReadonlySet<string> = new Set(['reel-pending', 'chat-reel']);

/** The tombstones a download answers `410` to. `manual_delete` keeps its older `404`. */
function isGoneTombstone(entry: { purgedAt?: number; purgeReason?: PurgeReason } | undefined) {
  return (
    !!entry?.purgedAt &&
    (entry.purgeReason === 'retention_expired' ||
      entry.purgeReason === 'reel_expired' ||
      entry.purgeReason === 'reel_deleted' ||
      entry.purgeReason === 'reel_moderated')
  );
}

/**
 * A conversation's claim on a reel file (reels-in-chat 15.3): placed once per take, by its sender,
 * before the take's first send. `heldAt` is the daily budget's clock (the bytes are charged when the
 * hold is placed, or at the upload for a file uploaded as `chat-reel`); `dueAt` is when the age sweep
 * releases it - fixed when it is placed, so a later change of the window never moves a hold the
 * messages' hint was already computed against.
 */
export interface ChatHold {
  heldAt: number;
  dueAt: number;
}

/**
 * The holds that keep ONE stored reel file alive when a take is published on CanaReels AND sent to
 * conversations (D-onefile, reels-in-chat 15.3): the object goes only when the last hold goes, and
 * a moderation purge or the account deletion ends every hold at once.
 *
 * - `post` - placed by social-service's claim at post creation; released by `reel-purge` with
 *   reason `author` or `retention`.
 * - `chat` - placed by the sender (`POST /media/chat-reel/:id/hold`); released by the age sweep at
 *   its `dueAt` or by the sender's `DELETE /media/chat-reel/:id`.
 *
 * An entry with NO `holds` field reads them from its class ({@link holdsOf}): a `reel` is one post
 * hold, a `chat-reel` one chat hold due 30 days after its upload - exactly the objects every build
 * since RC-2 wrote, so nothing is migrated. Once written, `holds` is never left empty: the last
 * release deletes the object.
 */
export interface MediaHolds {
  post: boolean;
  chat: ChatHold | null;
}

/** The classes a chat hold may be placed on: a reel file, and nothing else (15.3). */
const CHAT_HOLDABLE_CLASSES: ReadonlySet<string> = new Set(['reel-pending', 'chat-reel', 'reel']);

/**
 * Why social-service ends a feed reel's life (`POST /media/internal/reel-purge`, reels-in-chat
 * 15.4): `moderation` purges the file with every hold on it; `author` (the post's own delete) and
 * `retention` (its 30 days) release the `post` hold alone, so a file the take also sent to
 * conversations stays until its chat hold lapses (D-postdelete).
 */
export type ReelPurgeReason = 'moderation' | 'author' | 'retention';

/** The three reasons, for the request body's runtime check. */
export const REEL_PURGE_REASONS: ReadonlySet<string> = new Set<ReelPurgeReason>([
  'moderation',
  'author',
  'retention',
]);

/**
 * Which retention an object gets. The service holds ciphertext and cannot tell one surface's blob
 * from another's, so the class is set by whoever knows: the CLIENT at upload, social-service for a
 * row it owns.
 *
 * THE IDLE SWEEP IS AN ALLOWLIST: it deletes `ephemeral` and nothing else ({@link isSweepable}).
 * It used to be the opposite - every object was swept unless it was exempt - and that denylist is
 * what deleted an association's vault document on production (2026-09): the document upload named
 * no class, so it fell to the default, and the default was "delete". A class nobody thought of was
 * a class the sweep destroyed. Now a class nobody thought of, an upload from a client too old to
 * name one, and an entry re-created after an index loss are all KEPT, which costs storage; the
 * other way round cost a member's file.
 *
 * - `ephemeral` - chat and channel media. A conversation scrolls away, so an idle window is the
 *   right question to ask of it. The only class the sweep may take.
 * - `archive` - the feed: post media, post-comment media and avatars. A post is a permanent row
 *   whose body would rot under an idle window (on 2026-09-23, 22 of the feed's 44 media had already
 *   been swept while their posts remained). Still reached by account deletion: a post photo is its
 *   uploader's.
 * - `association` - an association's vault documents. Kept for ever AND skipped by account
 *   deletion, because the document belongs to the association, not to the officer who happened to
 *   upload it; only deleting the document row deletes it.
 * - `reel` - a CanaReel's video. Kept by the idle sweep (the post, not idleness, decides its end)
 *   and reaped by social-service's `ReelRetentionScheduler` through {@link MediaService.purgeReels}
 *   when the post expires (its `expiresAt`, stamped at publication). Still reached by account deletion: a reel is
 *   its uploader's.
 *
 * - `reel-pending` - a FEED reel's upload before its post exists. SET BY THE CLIENT AT UPLOAD and
 *   PROMOTED to `reel` by the claim (`createPost` through `internal/reel-claim`), so a claimed reel
 *   is never this class. Swept by AGE ({@link PENDING_REEL_TTL_MS} from upload) and tombstoned
 *   `retention_expired`: an upload whose publish failed, was killed or was cancelled is reclaimed
 *   rather than kept for ever (reels audit, 2026-10-11). Safe for the reason `chat-reel` is: a
 *   client naming it gains only a shorter life. It cannot be applied to an existing id
 *   (`internal/retention-class` refuses it) - that would make a claimed reel sweepable. A client
 *   older than this class uploads `reel`, which stays kept until its post's purge, as before.
 *
 * - `chat-reel` - a CanaReel sent in a conversation. The only class swept by AGE
 *   ({@link CHAT_REEL_RETENTION_MS} from upload, never from the last read), tombstoned `reel_expired`
 *   and answered `410`. SET BY THE CLIENT AT UPLOAD, which is safe where `association` is not: a
 *   client that labels something `chat-reel` gains only a SHORTER life, and pays the daily cap
 *   ({@link CHAT_REEL_DAILY_BYTES}). It cannot be applied to an existing id (`internal/retention-class`
 *   refuses it) - the class is attached at the moment its owner and size are known. Its sender may
 *   delete it ({@link MediaService.removeChatReel}), on the ownership allowlist.
 *
 * - `form-file` - the file of a form's FILE question (a CV): the ONE class that is PLAINTEXT and
 *   served to nobody but social-service. Its reader is the form's manager, who must open it, so it
 *   cannot be end-to-end encrypted; and because `GET /media/:id` has no per-object ACL (any JWT
 *   holding an id reads it), that route REFUSES this class ({@link isServerReadOnly}), and so does
 *   `GET /media/internal/:id`, which the push media proxy reaches for any member's device. The only
 *   read is `GET /media/internal/form-file/:id`, behind the internal secret, from social-service's
 *   manager-gated download - and that route serves nothing else. SET ONLY BY `POST /media/internal/form-file`: every client upload route
 *   refuses the name, and `internal/retention-class` neither sets it nor moves an object out of it.
 *   No `contentType` is recorded, because an `image/*` type is what {@link isPublicAssetEntry} reads
 *   as "public" - social-service keeps the type on its own row. Kept by the idle sweep; deleted by
 *   social-service's form-file purge through {@link MediaService.purgeFormFiles}, N days after the
 *   answer. Still reached by account deletion: a CV is its uploader's.
 *
 * - `poster-pending` - a booking space's POSTER, uploaded and not yet cited. SET BY THE CLIENT AT
 *   UPLOAD, by the poster field alone, so a poster is never an object some other surface uses (a
 *   post's image, a document): reusing one of those as a poster, then removing the poster, would
 *   have released the post's image to the sweep (review of #2045). Swept by AGE
 *   ({@link POSTER_PENDING_TTL_MS} from upload), as `reel-pending` is, and safe for the same reason:
 *   a client naming it gains only a shorter life.
 * - `poster` / `poster-association` - a CLAIMED poster, of a personal space / of an entity's space.
 *   Set only by `internal/poster-claim`, on its uploader's `poster-pending` object, bound to ONE
 *   space (`claimedFor`); kept by the idle sweep; moved out only by `internal/poster-release`,
 *   which touches nothing else. `poster-association` survives its uploader's erasure, as an
 *   association document does; `poster` goes with it.
 *
 * - `calendar-sheet-pending` / `calendar-sheet` - a space's MONTH CALENDAR objects (its published PDF
 *   and PNG, and the photo its months draw on), the same rules as the posters' through one claim
 *   family ({@link CLAIM_FAMILIES}): uploaded pending by the month editor alone, swept by age
 *   unless `internal/calendar-sheet-claim` binds it to ONE space, kept while claimed, moved out only
 *   by `internal/calendar-sheet-release`. It survives its uploader's erasure: it is the space's.
 *
 * None of them is `publicAsset`: that flag also opens `GET /media/public/:id` (no JWT), so reusing
 * it would put ciphertext on an unauthenticated route.
 */
export type RetentionClass =
  | 'ephemeral'
  | 'archive'
  | 'association'
  | 'reel'
  | 'reel-pending'
  | 'chat-reel'
  | 'form-file'
  | 'poster-pending'
  | 'poster'
  | 'poster-association'
  | 'calendar-sheet-pending'
  | 'calendar-sheet';

export const RETENTION_CLASSES: ReadonlySet<string> = new Set<RetentionClass>([
  'ephemeral',
  'archive',
  'association',
  'reel',
  'reel-pending',
  'chat-reel',
  'form-file',
  'poster-pending',
  'poster',
  'poster-association',
  'calendar-sheet-pending',
  'calendar-sheet',
]);

/** The class whose objects are plaintext readable by social-service alone - see {@link RetentionClass}. */
export const SERVER_READ_ONLY_CLASS: RetentionClass = 'form-file';

/** What `purgeFormFiles` answers for one object - the same four outcomes as a reel's purge. */
export type FormFilePurgeOutcome = ReelPurgeOutcome;

/** True for an object only social-service may read (`form-file`) - see {@link RetentionClass}. */
export function isServerReadOnly(entry: { retentionClass?: RetentionClass } | undefined): boolean {
  return entry?.retentionClass === SERVER_READ_ONLY_CLASS;
}

/**
 * The image format a form file's bytes ANNOUNCE by their signature, or null (a PDF). Read from the
 * signature and not from a decoder, so an image a decoder chokes on is refused rather than taken for
 * "not an image" and stored with its metadata.
 */
function announcedImageFormat(data: Buffer): 'jpeg' | 'png' | 'webp' | null {
  if (data.length >= 3 && data[0] === 0xff && data[1] === 0xd8 && data[2] === 0xff) return 'jpeg';
  if (data.length >= 8 && data.subarray(0, 8).equals(Buffer.from('89504e470d0a1a0a', 'hex'))) {
    return 'png';
  }
  if (
    data.length >= 12 &&
    data.subarray(0, 4).toString('latin1') === 'RIFF' &&
    data.subarray(8, 12).toString('latin1') === 'WEBP'
  ) {
    return 'webp';
  }
  return null;
}

/**
 * The most pixels this service lets sharp DECODE from a member's upload: 40 Mpx, above any phone
 * camera (a 200 Mpx sensor saves 12.5 Mpx binned) and far under sharp's default of ~268 Mpx. The
 * limit is read from the HEADER before any pixel is allocated, which is the point: a 1.5 MB JPEG
 * declaring 16000x16000 took this process from 53 MB to 2.4 GB RSS in 1.3 s without it - and this
 * process carries every chat medium, so the OOM killer would have taken all of them down.
 */
export const IMAGE_DECODE_MAX_PIXELS = 40_000_000;

/** A sharp pipeline over a member's bytes, bounded by {@link IMAGE_DECODE_MAX_PIXELS}. */
export function boundedSharp(data: Buffer): sharp.Sharp {
  return sharp(data, { limitInputPixels: IMAGE_DECODE_MAX_PIXELS });
}

/**
 * The most bytes a form file may be STORED as - social-service's `FORM_FILE_MAX_BYTES` (8 MiB, the
 * per-request budget under the host WAF), which social-service also uses to bound the DOWNLOAD. The
 * cap is held on what is stored, not only on what was received: a re-encoded image can be larger
 * than its upload, and a stored object over the download bound could never be read back.
 */
export const FORM_FILE_MAX_BYTES = 8 * 1024 * 1024;

/**
 * The lossy qualities tried, in order, until the re-encoded image fits the stored cap. 90 first; a
 * photo already saved at a low quality GROWS at 90 (a q70 6.3 MB JPEG becomes 8.3 MB), so an image
 * near the cap steps down.
 */
const STRIP_LOSSY_QUALITIES = [90, 80, 70, 60, 50, 40] as const;

/**
 * A form file's bytes WITHOUT the image's metadata: a JPEG, PNG or WebP is decoded and re-encoded
 * in its own format, which drops EXIF (GPS position, device, date), XMP and ICC - a phone photo of a
 * certificate carries where it was taken, and the form's managers have no use for that. The EXIF
 * orientation is APPLIED first (`rotate()`), so the picture stands the way it was seen. Anything else
 * (a PDF) is returned untouched.
 *
 * **The result is never larger than `maxBytes`** ({@link FORM_FILE_MAX_BYTES} by default): the
 * download is bounded by that cap, so a stored file over it could never be read back. A lossy image
 * steps down {@link STRIP_LOSSY_QUALITIES}; a PNG tries the default encoder, then the maximum
 * compression. Still over: refused.
 *
 * @throws UnprocessableEntityException for bytes that announce an image and do not decode as one, an
 *   image over {@link IMAGE_DECODE_MAX_PIXELS}, or one no encoding brings under `maxBytes` - refused,
 *   never stored with their metadata.
 */
export async function stripImageMetadata(
  data: Buffer,
  maxBytes: number = FORM_FILE_MAX_BYTES
): Promise<Buffer> {
  const format = announcedImageFormat(data);
  if (!format) return data;
  const attempts: Array<(image: sharp.Sharp) => sharp.Sharp> =
    format === 'png'
      ? [(i) => i.png(), (i) => i.png({ compressionLevel: 9, adaptiveFiltering: true, effort: 10 })]
      : STRIP_LOSSY_QUALITIES.map(
          (quality) => (i: sharp.Sharp) =>
            format === 'jpeg' ? i.jpeg({ quality }) : i.webp({ quality })
        );
  let smallest = Number.POSITIVE_INFINITY;
  for (const encode of attempts) {
    let out: Buffer;
    try {
      out = await encode(boundedSharp(data).rotate()).toBuffer();
    } catch (err) {
      throw new UnprocessableEntityException(
        `The image could not be read: ${err instanceof Error ? err.message : String(err)}`
      );
    }
    if (out.length <= maxBytes) return out;
    smallest = Math.min(smallest, out.length);
  }
  throw new UnprocessableEntityException(
    `The image could not be re-encoded under ${maxBytes} B (${data.length} B received, ${smallest} B at best)`
  );
}

/**
 * What `purgeReels` answers for one object - see {@link MediaService.purgeReels}. `released` is a
 * success: the post's hold is gone and the file is kept by a conversation's live chat hold.
 */
export type ReelPurgeOutcome = 'deleted' | 'released' | 'absent' | 'refused' | 'failed';

/** What the chat-hold route answers - see {@link MediaService.holdForChat}. */
export type ChatHoldOutcome =
  | { status: 'held'; dueAt: number }
  | { status: 'absent' }
  | { status: 'gone' }
  | { status: 'refused' };

/** What the sender's delete answers - see {@link MediaService.removeChatReel}. */
export type ChatReelRemoveOutcome = 'deleted' | 'released' | 'absent' | 'refused' | 'failed';

/** Runtime guard for the class name arriving from a request body. */
export function isRetentionClass(value: unknown): value is RetentionClass {
  return typeof value === 'string' && RETENTION_CLASSES.has(value);
}

export interface MediaMetaEntry {
  createdAt: number;
  lastAccessAt: number;
  purgedAt?: number;
  purgeReason?: PurgeReason;
  /**
   * Tombstones only: when the index forgets this one (ms), `purgedAt` plus the tombstone window in
   * force AT THE PURGE (`platform_config.retention_media_tombstone_days`, held by
   * {@link MediaRetentionHolder}). Absent on a tombstone written before the setting or with none held:
   * {@link tombstoneExpiry} then counts the legacy 90 days from `purgedAt`.
   */
  tombstoneExpiresAt?: number;
  /** Plaintext object served at GET /api/media/public/:id without JWT; exempt from retention purge. */
  publicAsset?: boolean;
  /** What the object is kept for; absent means unclassified, which the sweep never takes. See {@link RetentionClass}. */
  retentionClass?: RetentionClass;
  contentType?: string;
  /**
   * User who uploaded the blob, from the JWT `sub` of the upload request.
   *
   * The service never sees the plaintext, so this is the ONLY thing that can attribute an object
   * to a person - and without it an account deletion cannot reach the account's own uploads.
   * Absent on everything stored before 2026-08-11: those objects stay unattributable and are
   * reachable only by the retention sweep.
   */
  ownerId?: string;
  /**
   * Who uploaded a PUBLIC asset, from the JWT `sub` of its upload, when the uploader was a member.
   * A separate field from {@link ownerId} on purpose: the daily upload budget counts entries by
   * `ownerId`, and a public image must not draw on it. It is read by one question only - "did this
   * member upload this public image" ({@link MediaService.ownedPublicBy}) - and it goes with the
   * account on erasure.
   */
  publicUploadedBy?: string;
  /** The booking space a CLAIMED poster (`poster`, `poster-association`) belongs to. */
  claimedFor?: string;
  /**
   * Ciphertext size in bytes, recorded by every upload and when a chat hold is placed: the daily
   * bounds sum it per owner (the member's on every class, the `chat-reel` budget on chat holds).
   * Absent on what was stored before every class recorded it.
   */
  size?: number;
  /**
   * SHA-256 (hex) of the ciphertext, written ONLY on a tombstone a purge BY TIME left ({@link MediaService.stampPurgedHash}):
   * what a re-upload of that media is checked against. Absent means not restorable.
   */
  sha256?: string;
  /** The holds on a shared reel file; absent means "read them from the class" ({@link holdsOf}). */
  holds?: MediaHolds;
  /**
   * An `ephemeral` file's idle window, in ms, as the admin setting held it at the UPLOAD
   * (`retention_idle_file_days`, 2026-11-14): a later change never moves it. Absent on a file
   * uploaded before the setting, which keeps {@link RETENTION_MS}.
   */
  idleRetentionMs?: number;
  /**
   * The object's DELETE IS OWED: a refused upload of an erased owner whose bytes the store did not
   * confirm deleting ({@link MediaService.discardRefusedObject}). The entry is a tombstone naming
   * nobody; the sweep retries the delete every run until the store confirms it, and the tombstone
   * is not trimmed while this is set - a fact ends it, never a clock.
   */
  deletePending?: true;
  /**
   * THE RESERVATION of a deletion owed by social-service's delete outbox: the drain's token, written
   * in the index section BEFORE the delete is asked ({@link MediaService.reserveAssetDeletes}).
   * The index section is the ONE ordering point between a delete and a writer about to cite the
   * object: a citation ({@link MediaService.ownedBy}, {@link MediaService.ownedPublicBy}) CLEARS
   * the reservation in its own section, and the delete refuses an entry whose reservation is gone
   * or carries another token. So whichever of the two sections runs first decides, with no clock:
   * a delete that ran first left a tombstone (the citation is refused), a citation that ran first
   * cleared the token (the delete is refused). A tombstone never carries it.
   */
  deleteReservation?: string;
  /**
   * CITATION PINS (owner entry `media-retention-reclaim-and-legacy`, item c): a writer that is
   * about to store this id in a row of its own reserves it BEFORE the write
   * ({@link MediaService.pinPublicAssets}), so a delete can never be reserved or applied in the gap
   * between "uploaded" and "referenced". It is the mirror of {@link deleteReservation}: that one
   * says "a delete is owed", this one says "a write is in flight", and while any pin stands
   * {@link MediaService.reserveAssetDeletes} refuses to reserve and {@link MediaService.removePublicAssets}
   * refuses to delete. A pin is released by its writer once the row is committed (the reference then
   * protects the object: every drain rescans references), or by the writer's own reaper, which
   * decides from the writer's rows and not from `at` alone ({@link MediaService.listCitationPins}).
   * A tombstone never carries it.
   */
  citationPins?: Array<{ holder: string; token: string; at: number }>;
}

/**
 * What an upload stamps on its new index entry from the retention in force - fixed at creation, so a
 * later change of a duration applies to new files only (owner, 2026-11-14). Empty for a class whose
 * life no admin duration decides.
 */
export interface RetentionStamp {
  idleRetentionMs?: number;
  chatHold?: ChatHold;
}

/**
 * A chat reel's window in ms from the durations in force - unless a bench set
 * `MEDIA_CHAT_REEL_RETENTION_MS`, which wins so the window can be crossed in seconds.
 */
function chatReelWindowMs(retention: MediaRetentionDays): number {
  return CHAT_REEL_RETENTION_OVERRIDDEN ? CHAT_REEL_RETENTION_MS : retention.chatReelDays * DAY_MS;
}

/**
 * The holds an entry carries: its own `holds` once one was written, else the one its class implies
 * (a `reel` is a post hold, a `chat-reel` a chat hold due {@link CHAT_REEL_RETENTION_MS} after its
 * upload), else none. ONE reader, used by the sweep, the stats, the budget, the claim, the purges and
 * the sender's delete, so no two of them can disagree on what keeps a file.
 */
function holdsOf(entry: MediaMetaEntry): MediaHolds | null {
  if (entry.holds) return entry.holds;
  if (entry.retentionClass === 'reel') return { post: true, chat: null };
  if (entry.retentionClass === 'chat-reel') {
    return {
      post: false,
      chat: { heldAt: entry.createdAt, dueAt: entry.createdAt + CHAT_REEL_RETENTION_MS },
    };
  }
  return null;
}

/**
 * The entry with its holds AND the class derived from them (`reel` while a post hold exists,
 * `chat-reel` otherwise) - the class a build older than RC-14 reads from the same index: it keeps a
 * `reel` by omission, and sweeps a `chat-reel` 30 days after its upload, never a held file at 24 h
 * as it would a `reel-pending` (the rollback hazard of reels-in-chat 15.3). A NEW object: a stored
 * entry is frozen, and the index sees a change only as an assignment (media-index.ts).
 */
function withHolds(entry: MediaMetaEntry, holds: MediaHolds): MediaMetaEntry {
  return { ...entry, holds, retentionClass: holds.post ? 'reel' : 'chat-reel' };
}

/**
 * The chat hold that still KEEPS the file at `now`, or null. A chat hold past its `dueAt` keeps
 * nothing: alone it is the sweep's to take, and under a live post it is only a record that the
 * chats' life ended - so the stats do not count it as shared, a new take may hold the published
 * reel again, and a salon moderator may not purge a published reel through it.
 */
function liveChatHold(entry: MediaMetaEntry, now: number): ChatHold | null {
  const chat = holdsOf(entry)?.chat ?? null;
  return chat && chat.dueAt >= now ? chat : null;
}

type DownloadResult =
  | { status: 'ok'; data: Buffer }
  | { status: 'not_found' }
  | { status: 'purged' };

/**
 * A download that may have been asked for a part, OPENED and not read: see
 * {@link MediaService.openDownload}. The caller owns `stream` and must consume or destroy it.
 */
export type OpenedDownload =
  | {
      status: 'ok';
      /** The bytes of the object, or of the part, still in the store: nothing is buffered here. */
      stream: Readable;
      /** The whole object's length - what `Content-Range` names after the slash. */
      size: number;
      /** How many bytes `stream` carries: the `Content-Length` of this answer. */
      length: number;
      /** The part served, inclusive; null when the whole object was. */
      range: { start: number; end: number } | null;
    }
  | { status: 'unsatisfiable'; size: number }
  | { status: 'not_found' }
  | { status: 'purged' };

type PublicDownloadResult =
  | { status: 'ok'; data: Buffer; contentType: string }
  | { status: 'not_found' };

/** The bytes the given ledger rows hold reserved. */
function reservedBytes(rows: ReadonlyArray<{ bytes: number }>): number {
  let total = 0;
  for (const row of rows) total += row.bytes;
  return total;
}

/** The owner written on an object that outlives the account that uploaded it. */
const DELETED_OWNER = '[deleted]';

/** Cap of the once-per-id "served with no index entry" memo (see `MediaService.unindexedLogged`). */
const UNINDEXED_LOGGED_MAX = 1000;

@Injectable()
export class MediaService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(MediaService.name);
  /**
   * Ids already reported as served without an index entry (the ERROR is logged once per id).
   * BOUNDED: past UNINDEXED_LOGGED_MAX ids it is cleared, so a long-lived process cannot grow it
   * without limit; the cost of a clear is one repeated line per id, never a lost one.
   */
  private readonly unindexedLogged = new Set<string>();
  // The bytes reserved and not yet registered, and the uploads running now, are rows of the upload
  // LEDGER in Postgres since slice 2 (media-index.ts, `reserve` / `ledgerRows`): every replica's,
  // read and written in the section that checks them. See {@link reserveChatReelBudget}.
  /**
   * The sweep in flight, if any: every caller of {@link purgeExpiredMedia} while it runs gets THIS
   * promise, so boot and the interval share one run and {@link PURGE_MAX_PER_RUN} is a real ceiling
   * on what deletes at once - not a per-caller allowance that N overlapping callers multiply.
   */
  private sweeping?: Promise<void>;
  private readonly sweepIntervalMs = Number.parseInt(
    process.env.MEDIA_RETENTION_SWEEP_MS ?? `${DEFAULT_SWEEP_MS}`,
    10
  );

  /**
   * THE INDEX (media-index.ts): every object's entry and the erased-owner record, held in Postgres
   * and touchable only inside `this.meta.section(() => ...)` - a synchronous run that no other
   * section, of this process or of another replica, interleaves with. Every "same synchronous run"
   * argument in this file is an argument about ONE section.
   */
  constructor(
    private readonly storage: StorageService,
    @Inject(MEDIA_INDEX) private readonly meta: MediaIndex<MediaMetaEntry>
  ) {}

  /** The index is booted (the provider awaited it): the legacy backfill, then the sweep's schedule. */
  async onModuleInit(): Promise<void> {
    await this.reapplyErasures();
    const backfilled = await this.meta.section(() => this.backfillPublicAssetFlags());
    if (backfilled > 0) this.logger.log(`Backfilled the publicAsset flag on ${backfilled} entries`);
    this.logger.log(
      `Pending reel uploads expire ${PENDING_REEL_TTL_MS} ms (${(PENDING_REEL_TTL_MS / 3_600_000).toFixed(1)} h) after upload unless claimed`
    );
    void this.purgeExpiredMedia();

    const sweepMs =
      Number.isFinite(this.sweepIntervalMs) && this.sweepIntervalMs > 0
        ? this.sweepIntervalMs
        : DEFAULT_SWEEP_MS;
    const timer = setInterval(() => {
      void this.purgeExpiredMedia();
    }, sweepMs);
    timer.unref();
    this.sweepTimer = timer;
  }

  /** The sweep's interval, cleared by {@link stopSweep}. */
  private sweepTimer?: NodeJS.Timeout;

  /**
   * Stops the hourly sweep and waits for a run in flight: what the drain does before it closes the
   * index, so no sweep section starts on a closing pool.
   */
  async stopSweep(): Promise<void> {
    if (this.sweepTimer) clearInterval(this.sweepTimer);
    this.sweepTimer = undefined;
    await this.sweeping?.catch(() => undefined);
    this.logger.log('[SWEEP] stopped for the shutdown');
  }

  /** The sweep stopped, then the index closed (its ledger rows released, the pool ended). */
  async onModuleDestroy(): Promise<void> {
    await this.stopSweep();
    await this.meta.close();
  }

  // --- The erased-owner record (erased-owners.ts) ---

  /**
   * The refusal owed to `ownerId` when its erasure is recorded, logged here - or `null`. Returned
   * rather than thrown so a path that already stored bytes can delete them before it throws. Reads the
   * record, so it runs INSIDE a section.
   */
  private erasedOwnerRefusal(
    ownerId: string | undefined,
    issuedAt: number | undefined,
    where: string,
    openedAt?: number
  ): OwnerErasedException | null {
    if (!ownerId) return null;
    const records = this.meta.erasedOwners;
    // No record at all (the usual case): nothing to key, nothing to refuse.
    if (Object.keys(records).length === 0) return null;
    const erasedAt = records[erasedOwnerKey(ownerId)];
    if (erasedAt === undefined) return null;
    // A credential minted after the latest erasure call, in a session opened after it, is the
    // person who came back under the same id: theirs to use.
    const old =
      datesFromBeforeTheErasure(issuedAt, erasedAt) ||
      (openedAt !== undefined && openedBeforeTheErasure(openedAt, erasedAt));
    if (!old) return null;
    this.logger.warn(
      `[ERASED_OWNER] ${where} refused for ${ownerId.slice(0, 8)}...: the account's erasure was recorded ${Math.round((Date.now() - erasedAt) / 60_000)} min ago, nothing more is stored for it`
    );
    return new OwnerErasedException();
  }

  /**
   * Refuses, with {@link OwnerErasedException}, an owner whose erasure is recorded, when what asks
   * dates from before it. For the paths that open something and register nothing yet (an upload
   * session's `init`, a chunked `init`).
   *
   * @param issuedAt when the asking credential was minted, in ms (the token's `iat`); `undefined`
   *   cannot be dated and is judged old ({@link datesFromBeforeTheErasure})
   * @param openedAt when the upload session it completes was opened ({@link openedBeforeTheErasure})
   */
  async assertOwnerNotErased(
    ownerId: string | undefined,
    issuedAt: number | undefined,
    where: string,
    openedAt?: number
  ): Promise<void> {
    const refusal = await this.meta.section(() =>
      this.erasedOwnerRefusal(ownerId, issuedAt, where, openedAt)
    );
    if (refusal) throw refusal;
  }

  /**
   * Runs one upload of `ownerId` that may register an object: refused at once for an erased owner,
   * and COUNTED while it runs, so the owner's record is not dropped under it (see
   * {@link erasedOwnerKeptMs}). The check and the count happen in ONE section, before anything is
   * awaited. Every registering path runs inside one; the registration itself re-reads the record
   * ({@link registerUnlessErased}), because an erasure may arrive while it runs.
   *
   * The count is a row of the upload LEDGER (`upload-in-flight`, keyed by the owner's pseudonym, with
   * the credential's mint time), every replica's: the sweep of any replica keeps a record while an
   * upload admitted by ANY replica runs. A process that dies takes its rows with it - every section
   * deletes the rows of a boot whose liveness lock is free (media-index-postgres.ts).
   */
  async admitUploader<T>(
    ownerId: string | undefined,
    issuedAt: number | undefined,
    where: string,
    run: () => Promise<T>
  ): Promise<T> {
    const running = await this.meta.section(() => {
      const refusal = this.erasedOwnerRefusal(ownerId, issuedAt, where);
      if (refusal) throw refusal;
      if (!ownerId) return null;
      return this.meta.reserve('upload-in-flight', erasedOwnerKey(ownerId), 0, issuedAt ?? null);
    }, LEDGER);
    if (!running) return run();
    try {
      return await run();
    } finally {
      running.release();
    }
  }

  /**
   * THE REGISTRATION, ORDERED AGAINST THE ERASURE. `register` (the index entry) runs in the SAME
   * section as the read of the record, and {@link removeAllOwnedBy} writes the record in its own
   * first section, before it reads the index. Sections never interleave, in one replica or across
   * two, so an upload racing an erasure either registered first - and the erasure, which reads the
   * index after, deletes it - or reads the record and is refused. Never kept.
   *
   * A refusal deletes the bytes already stored under `mediaId` and throws
   * {@link OwnerErasedException}.
   */
  private async registerUnlessErased(
    mediaId: string,
    ownerId: string | undefined,
    issuedAt: number | undefined,
    where: string,
    register: () => void,
    openedAt?: number,
    options: { ledger?: boolean } = {}
  ): Promise<void> {
    let refusal: OwnerErasedException | null;
    try {
      refusal = await this.meta.section(
        () => {
          const refused = this.erasedOwnerRefusal(ownerId, issuedAt, where, openedAt);
          if (!refused) register();
          return refused;
        },
        options.ledger ? LEDGER : undefined
      );
    } catch (err) {
      // The bytes are stored and no entry names them: an untracked object no sweep can ever reach.
      // Deleted, and the upload fails with the store's error (a retry stores it again).
      this.logger.error(
        `[INDEX] ${where}: ${mediaId} could not be registered - deleting the stored object, the upload fails: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
      try {
        await this.storage.delete(mediaId);
      } catch (deleteErr) {
        this.logger.error(
          `[INDEX] ${where}: ${mediaId} could not be deleted either - the object is untracked: ${
            deleteErr instanceof Error ? deleteErr.message : String(deleteErr)
          }`
        );
      }
      throw err;
    }
    if (!refusal) return;
    await this.discardRefusedObject(mediaId, where);
    throw refusal;
  }

  /**
   * Whether the index has ANY entry for `mediaId`, live or tombstone: such an object is the index's
   * to end (the erasure, a sweep). An upload session asks it of the object it may have stored and
   * never registered.
   */
  async hasIndexEntry(mediaId: string): Promise<boolean> {
    if (!UUID_REGEX.test(mediaId)) return false;
    return this.meta.section(() => this.meta.items[mediaId] !== undefined);
  }

  /**
   * Deletes the stored bytes of an upload refused for an erased owner, or of an object an ended
   * upload session wrote and never registered. Public for the latter.
   *
   * A FAILED DELETE IS OWED, NOT FORGOTTEN: the object would otherwise stay in the bucket with no
   * entry, and a later `download()` would re-create one for it. A tombstone naming nobody is written
   * with `deletePending` - every read answers it as gone - and the sweep retries the delete until the
   * store confirms it ({@link retryPendingDeletes}). The refusal is still the answer, so nothing is
   * thrown over it.
   */
  async discardRefusedObject(mediaId: string, where: string): Promise<void> {
    try {
      await this.storage.delete(mediaId);
      this.logger.warn(`[ERASED_OWNER] ${where}: the refused object ${mediaId} was deleted`);
      return;
    } catch (err) {
      this.logger.error(
        `[ERASED_OWNER] ${where}: the refused object ${mediaId} could not be deleted - its delete is owed, the sweep retries it: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
    try {
      await this.meta.section(() => {
        this.meta.putItem(mediaId, {
          ...tombstoneOf(undefined, Date.now(), 'manual_delete', this.tombstoneDays()),
          deletePending: true,
        });
      });
    } catch (err) {
      // The refusal stays the caller's answer, never a 500 over it - but nothing records the owed
      // delete now, so the object is UNTRACKED (the storage panel's `untracked` line counts it).
      this.logger.error(
        `[ERASED_OWNER] ${where}: the owed delete of ${mediaId} could not be written to the index - the object is untracked: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /**
   * Retries every owed delete ({@link MediaMetaEntry.deletePending}); a confirmed one clears its flag.
   *
   * @returns how many deletes the store confirmed (the caller writes the index)
   */
  private async retryPendingDeletes(): Promise<number> {
    let confirmed = 0;
    const owed = await this.meta.section(() =>
      Object.entries(this.meta.items)
        .filter(([, entry]) => entry.deletePending)
        .map(([mediaId]) => mediaId)
    );
    for (const mediaId of owed) {
      try {
        await this.storage.delete(mediaId);
      } catch (err) {
        this.logger.error(
          `[ERASED_OWNER] the owed delete of ${mediaId} failed again, retried at the next sweep: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        continue;
      }
      await this.meta.section(() => {
        const entry = this.meta.items[mediaId];
        // Re-read: only a record still owing the delete is settled.
        if (!entry?.deletePending) return;
        const settled: MediaMetaEntry = { ...entry };
        delete settled.deletePending;
        this.meta.putItem(mediaId, settled);
      });
      confirmed += 1;
      this.logger.log(`[ERASED_OWNER] the owed delete of ${mediaId} is confirmed`);
    }
    return confirmed;
  }

  /**
   * @param issuedAt when the uploading credential was minted, in ms (the token's `iat`) - what tells
   *   an erased owner's old token from the person who came back ({@link datesFromBeforeTheErasure})
   */
  async upload(
    encryptedBytes: Buffer,
    ownerId?: string,
    retentionClass?: RetentionClass,
    issuedAt?: number
  ): Promise<string> {
    return this.admitUploader(ownerId, issuedAt, 'upload', async () => {
      // Read BEFORE the bytes are stored: an unreadable duration refuses the upload, never a file
      // kept under a window nobody chose.
      const stamp = this.retentionStampFor(retentionClass);
      const release = await this.meta.section(
        () => this.reserveUploadBudgets(retentionClass, ownerId, encryptedBytes.length),
        LEDGER
      );
      const mediaId = uuidv4();
      try {
        await this.storage.put(mediaId, encryptedBytes, encryptedBytes.length);
        // Registered in the same section that releases the reservation, so the bytes are never
        // invisible to a concurrent check of this process: counted as reserved, then as an entry.
        await this.registerUnlessErased(mediaId, ownerId, issuedAt, 'upload', () => {
          this.setAccess(
            mediaId,
            Date.now(),
            ownerId,
            retentionClass,
            encryptedBytes.length,
            stamp
          );
          release();
        });
      } finally {
        release();
      }
      return mediaId;
    });
  }

  /**
   * RE-UPLOAD UNDER THE SAME ID of a media the RETENTION took (owner, 2026-12-10, charter principle 2:
   * a copy a device still holds must not be lost to the server's window). The allowlist of what may be
   * restored is {@link restoreRefusal}, judged TWICE: before the bytes are stored and again in the
   * registering section, because a moderation or a delete may land between the two:
   *  - a tombstone exists for the id (it lives 90 days after the purge): else `404`;
   *  - its reason is BY TIME (`retention_expired`, `reel_expired`): a manual delete, a reel the sender
   *    took back and a moderated one are DELIBERATE and never restored (`403`);
   *  - no delete of the object is still owed (`deletePending`): `403`;
   *  - the tombstone carries the SHA-256 of the ciphertext (recorded at the purge, {@link stampPurgedHash})
   *    and the bytes hash to it (`422`). A tombstone WITHOUT a hash - every one written before this
   *    existed, and a purge whose read failed - is simply not restorable: the safe direction.
   * A live entry answers `already` with NO second write (idempotent).
   *
   * ONE RESTORER AT A TIME, ACROSS REPLICAS, FROM DURABLE STATE: the first section reserves the id in
   * the upload LEDGER (`restore`, keyed by a digest of the id); a second restorer meets the row and is
   * refused `409` before it writes a byte, so two writers never race on the store. A process that dies
   * takes its row with it (every section deletes the rows of a dead boot), so no clock is involved.
   *
   * The entry is re-created `ephemeral` with NO owner: the tombstone minimised the original owner
   * away, and attributing the object to whoever re-uploads would let THEIR account erasure delete a
   * file other conversation members use. It is charged to NO per-owner quota and bypasses none (it has
   * no owner; the daily bounds sum entries by `ownerId`, and the restore only returns what the
   * member already uploaded once). Membership of the conversation is not checked, exactly as a
   * download is not (`media.controller.download-access.spec.ts`).
   *
   * @param issuedAt the credential's mint time, to refuse an erased account like every upload
   */
  async restoreExpired(
    mediaId: string,
    encryptedBytes: Buffer,
    uploaderId: string,
    issuedAt?: number
  ): Promise<'restored' | 'already'> {
    this.logger.log(`[RESTORE] ${mediaId}: a re-upload of ${encryptedBytes.length} bytes asked`);
    if (!UUID_REGEX.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId');
    }
    const digest = createHash('sha256').update(encryptedBytes).digest('hex');
    const reservationKey = createHash('sha256').update(`restore:${mediaId}`).digest('hex');
    return this.admitUploader(uploaderId, issuedAt, 'restore', async () => {
      // THE RESERVATION AND THE FIRST JUDGEMENT ARE ONE SECTION.
      const reserved = await this.meta.section(() => {
        const refusal = this.restoreRefusal(mediaId, digest, encryptedBytes.length);
        if (refusal === 'already') return null;
        if (refusal) throw refusal;
        if (this.meta.ledgerRows('restore', reservationKey).length > 0) {
          this.logger.warn(`[RESTORE] ${mediaId}: refused, another re-upload of it is running`);
          throw new ConflictException('Another re-upload of this media is running');
        }
        return this.meta.reserve('restore', reservationKey, 0, issuedAt ?? null);
      }, LEDGER);
      if (!reserved) return 'already';
      let outcome: 'restored' | 'already' = 'restored';
      try {
        // Belt and braces beside the reservation: a blob already in the store is never overwritten.
        if ((await this.storage.size(mediaId)) !== null) {
          this.logger.warn(`[RESTORE] ${mediaId}: refused, the store already holds an object`);
          throw new ConflictException('The store already holds this media');
        }
        const stamp = this.retentionStampFor('ephemeral');
        await this.storage.put(mediaId, encryptedBytes, encryptedBytes.length);
        let denied: HttpException | null = null;
        await this.registerUnlessErased(
          mediaId,
          uploaderId,
          issuedAt,
          'restore',
          () => {
            // Re-judged in the registering section: a moderation, a delete or a trim may have
            // landed since the first judgement. A refusal here writes nothing and the stored
            // object is deleted below - moderated content never comes back.
            const refusal = this.restoreRefusal(mediaId, digest, encryptedBytes.length);
            if (refusal === 'already') {
              outcome = 'already';
              return;
            }
            if (refusal) {
              denied = refusal;
              return;
            }
            const now = Date.now();
            this.meta.putItem(mediaId, {
              createdAt: now,
              lastAccessAt: now,
              retentionClass: 'ephemeral',
              size: encryptedBytes.length,
              ...(stamp.idleRetentionMs !== undefined
                ? { idleRetentionMs: stamp.idleRetentionMs }
                : {}),
            });
            reserved.release();
          },
          undefined,
          LEDGER
        );
        if (denied) {
          this.logger.warn(
            `[RESTORE] ${mediaId}: the tombstone changed while the bytes were stored - they are deleted, nothing restored`
          );
          try {
            await this.storage.delete(mediaId);
          } catch (err) {
            this.logger.error(
              `[RESTORE] ${mediaId}: the refused object could not be deleted, the orphan reconciler finds it: ${
                err instanceof Error ? err.message : String(err)
              }`
            );
          }
          throw denied;
        }
        this.logger.log(
          `[RESTORE] ${mediaId}: ${outcome}, ${encryptedBytes.length} bytes, ephemeral`
        );
        return outcome;
      } finally {
        reserved.release();
      }
    });
  }

  /**
   * The allowlist of {@link restoreExpired}, inside a section: `null` when the bytes may be put back,
   * `'already'` for a live entry, else the refusal to throw. Logs each refusal.
   */
  private restoreRefusal(
    mediaId: string,
    digest: string,
    length: number
  ): HttpException | 'already' | null {
    const entry = this.meta.items[mediaId];
    if (!entry) {
      this.logger.warn(`[RESTORE] ${mediaId}: refused, no entry (never stored, or trimmed)`);
      return new NotFoundException('Nothing to restore');
    }
    if (!entry.purgedAt) {
      this.logger.log(`[RESTORE] ${mediaId}: already live - nothing written`);
      return 'already';
    }
    if (!entry.purgeReason || !PURGED_BY_TIME.has(entry.purgeReason)) {
      this.logger.warn(
        `[RESTORE] ${mediaId}: refused, the purge was deliberate (${entry.purgeReason ?? 'no reason'})`
      );
      return new ForbiddenException('This media was deleted on purpose');
    }
    if (entry.deletePending) {
      this.logger.warn(`[RESTORE] ${mediaId}: refused, its delete is still owed`);
      return new ForbiddenException('This media is still being deleted');
    }
    if (!entry.sha256) {
      this.logger.warn(
        `[RESTORE] ${mediaId}: refused, the tombstone holds no hash (cache-only copy)`
      );
      return new ForbiddenException('This media cannot be verified, it is not restorable');
    }
    if (entry.sha256 !== digest || (typeof entry.size === 'number' && entry.size !== length)) {
      this.logger.warn(`[RESTORE] ${mediaId}: refused, the bytes are not the purged media`);
      return new UnprocessableEntityException('The bytes are not the purged media');
    }
    return null;
  }

  /**
   * Records, on the tombstone a purge BY TIME just wrote, the SHA-256 of the ciphertext about to be
   * deleted - the only fact that lets a later re-upload be checked ({@link restoreExpired}). Read from
   * the store BEFORE its delete. A failure is logged and the tombstone stays hash-less (not
   * restorable); it never blocks the delete.
   */
  private async stampPurgedHash(mediaId: string): Promise<void> {
    try {
      const stream = await this.storage.get(mediaId);
      if (!stream) return;
      const hash = createHash('sha256');
      for await (const chunk of stream) hash.update(chunk as Buffer);
      const sha256 = hash.digest('hex');
      await this.meta.section(() => {
        const current = this.meta.items[mediaId];
        if (
          !current?.purgedAt ||
          !current.purgeReason ||
          !PURGED_BY_TIME.has(current.purgeReason) ||
          current.deletePending
        ) {
          return;
        }
        this.meta.putItem(mediaId, { ...current, sha256 });
      });
    } catch (err) {
      this.logger.warn(
        `[RESTORE] ${mediaId}: the ciphertext hash could not be recorded, the purge is not restorable: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /**
   * Store a small public image (association logos, etc.); not encrypted; no retention purge.
   * `uploaderId` (the token's subject) is NOT recorded - a public asset outlives its uploader - but an
   * erased account is refused here like everywhere else: such an image would be cited by nothing.
   */
  async uploadPublicAsset(
    data: Buffer,
    contentType: string,
    uploaderId?: string,
    issuedAt?: number
  ): Promise<string> {
    return this.admitUploader(uploaderId, issuedAt, 'public upload', async () => {
      const mediaId = uuidv4();
      await this.storage.put(mediaId, data, data.length);
      await this.registerUnlessErased(mediaId, uploaderId, issuedAt, 'public upload', () => {
        const now = Date.now();
        this.meta.putItem(mediaId, {
          createdAt: now,
          lastAccessAt: now,
          publicAsset: true,
          contentType,
          ...(uploaderId ? { publicUploadedBy: uploaderId } : {}),
        });
      });
      return mediaId;
    });
  }

  /**
   * Stores the file of a form's FILE question, class `form-file`, for `ownerId` - the member
   * social-service authenticated. Plaintext, and readable only through
   * `GET /media/internal/form-file/:id` ({@link isServerReadOnly}, {@link download}). No content type is recorded: see `form-file` on {@link RetentionClass}.
   */
  async uploadFormFile(
    data: Buffer,
    ownerId: string,
    issuedAt?: number
  ): Promise<{ mediaId: string; sizeBytes: number }> {
    if (!ownerId) {
      throw new BadRequestException('A form file needs the member who uploads it');
    }
    // `issuedAt`: the mint time of the member's own token, which social-service forwards and the
    // controller verified here - never a number another service states. Absent: judged old.
    return this.admitUploader(ownerId, issuedAt, 'form file', async () => {
      if (data.length > FORM_FILE_MAX_BYTES) {
        this.logger.warn(`Form file refused: ${data.length} bytes received for ${ownerId}`);
        throw new PayloadTooLargeException(`A form file is at most ${FORM_FILE_MAX_BYTES} bytes`);
      }
      const stored = await stripImageMetadata(data, FORM_FILE_MAX_BYTES);
      const mediaId = uuidv4();
      await this.storage.put(mediaId, stored, stored.length);
      await this.registerUnlessErased(mediaId, ownerId, issuedAt, 'form file', () =>
        this.setAccess(mediaId, Date.now(), ownerId, SERVER_READ_ONLY_CLASS)
      );
      this.logger.log(
        `Stored form file ${mediaId} (${stored.length} bytes, ${data.length} received) for ${ownerId}`
      );
      return { mediaId, sizeBytes: stored.length };
    });
  }

  /**
   * The whole object.
   *
   * @param formFile Whether the caller asks for a FORM FILE. A form file is plaintext for its form's
   *   managers, so it is served ONLY to a caller that asks for one (`GET /media/internal/form-file/:id`,
   *   social-service's manager-gated download), and that caller is served nothing else. Every other
   *   reader - the member route, the push media proxy, a post preview - meets a form file as absent.
   */
  async download(mediaId: string, formFile = false): Promise<DownloadResult> {
    // Validate mediaId is a UUID to prevent path traversal and prototype pollution.
    if (!UUID_REGEX.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId');
    }
    return this.serveWhole(mediaId, await this.judgeOwnEntry(mediaId), formFile);
  }

  /** The whole object, for an entry {@link judgeOwnEntry} already read. */
  private async serveWhole(
    mediaId: string,
    entry: MediaMetaEntry | undefined,
    formFile: boolean
  ): Promise<DownloadResult> {
    if (!formFile && isServerReadOnly(entry)) {
      this.logger.warn(`media ${mediaId}: a form file asked for as ordinary media - refused`);
      return { status: 'not_found' };
    }
    if (isGoneTombstone(entry)) {
      return { status: 'purged' };
    }
    if (formFile && !isServerReadOnly(entry)) {
      this.logger.warn(`media ${mediaId}: asked for as a form file and is not one - refused`);
      return { status: 'not_found' };
    }

    const stream = await this.storage.get(mediaId);
    if (!stream) {
      return { status: 'not_found' };
    }

    const data = await this.readStreamToBuffer(stream);
    await this.recordAccess(mediaId, entry);
    return { status: 'ok', data };
  }

  /**
   * The member route's download: the whole object, or the part a `Range` header asks for (CanaReels
   * R2: a segmented blob is read one segment at a time, so a video plays while the rest is still
   * here), OPENED as a stream and never buffered here.
   *
   * It used to read the whole object into memory before a byte of the answer left, so a client waited
   * for the server's read of the ENTIRE file before it saw a response head, and a 40 MB video was
   * resident per concurrent reader (the owner's slow scroll-back, 2026-12-06). Nothing in this path
   * needed the whole buffer: the service holds no checksum of the ciphertext to compare (the
   * integrity of a blob is AES-GCM's, checked by the reader, and the byte length is the store's own
   * stat, which is what `Content-Length` and `Content-Range` now carry).
   *
   * Authorisation and the retention tombstone are exactly the whole download's - a part of a purged
   * object is as gone as the object. THE ACCESS CLOCK MOVES ONLY ON A PART THAT STARTS AT BYTE 0, and
   * now at OPENING rather than at the end of a full read: every reader opens a blob there (its header
   * is there), so one opening is one access, rather than one metadata write per megabyte of a video.
   * A client that hangs up mid-body still opened the object, which is what an access is.
   *
   * @param mediaId     The object.
   * @param rangeHeader The request's `Range` header, if any.
   */
  async openDownload(mediaId: string, rangeHeader: string | undefined): Promise<OpenedDownload> {
    if (!UUID_REGEX.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId');
    }
    // ONE section judges and reads the entry for the whole request: every read is serialised through
    // the index lock, so a read pays for one, not three.
    const entry = await this.judgeOwnEntry(mediaId);
    // A form file is plaintext for its form's managers only, and this is the route ANY member's JWT
    // reaches with nothing but the id - so it answers as if the object did not exist.
    if (isServerReadOnly(entry)) {
      this.logger.warn(`media ${mediaId}: a form file asked for on the member route - refused`);
      return { status: 'not_found' };
    }
    const whole = async (): Promise<OpenedDownload> => {
      if (isGoneTombstone(entry)) return { status: 'purged' };
      const total = await this.storage.size(mediaId);
      if (total === null) return { status: 'not_found' };
      // The access is recorded BEFORE the store is opened: a stream with no reader must not wait on
      // anything (the stat above already says the object is there).
      await this.recordAccess(mediaId, entry);
      const stream = await this.storage.get(mediaId);
      if (!stream) return { status: 'not_found' };
      return {
        status: 'ok',
        stream: this.guardOpenedStream(mediaId, stream),
        size: total,
        length: total,
        range: null,
      };
    };
    if (!rangeHeader) return whole();
    if (isGoneTombstone(entry)) {
      return { status: 'purged' };
    }

    const size = await this.storage.size(mediaId);
    if (size === null) return { status: 'not_found' };

    const requested = parseByteRange(rangeHeader, size);
    if (requested.kind === 'whole') {
      this.logger.debug(`media ${mediaId}: Range "${rangeHeader}" not served as a part - whole`);
      return whole();
    }
    if (requested.kind === 'unsatisfiable') {
      this.logger.debug(`media ${mediaId}: Range "${rangeHeader}" unsatisfiable on ${size} bytes`);
      return { status: 'unsatisfiable', size };
    }

    // Recorded before the store is opened, as for the whole object (see `whole`).
    if (requested.start === 0) await this.recordAccess(mediaId, entry);
    const stream = await this.storage.getRange(
      mediaId,
      requested.start,
      requested.end - requested.start + 1
    );
    if (!stream) return { status: 'not_found' };
    // The one outcome of a ranged read that said nothing: its two siblings above log, and this line
    // is what shows a reader walking a blob segment by segment, in order, from the server's side.
    this.logger.debug(
      `media ${mediaId}: bytes ${requested.start}-${requested.end}/${size} served as a part`
    );
    return {
      status: 'ok',
      stream: this.guardOpenedStream(mediaId, stream),
      size,
      length: requested.end - requested.start + 1,
      range: { start: requested.start, end: requested.end },
    };
  }

  /**
   * Gives an opened store stream a listener for its `error`, so a store reset in the gap before
   * the controller pipes it is a LOGGED event and not an uncaught one that ends the process. The
   * pipeline the controller builds adds its own listener and supersedes this one; the line is the
   * same evidence either way.
   */
  private guardOpenedStream(mediaId: string, stream: Readable): Readable {
    stream.on('error', (err) => {
      this.logger.warn(`media ${mediaId}: the store stream failed: ${String(err)}`);
    });
    return stream;
  }

  async downloadPublic(mediaId: string): Promise<PublicDownloadResult> {
    if (!UUID_REGEX.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId');
    }
    // No retention judgement: a public asset is never sweepable ({@link isSweepable}), and anything
    // else is refused below whatever its clock says.
    const entry = await this.meta.section(() => this.meta.items[mediaId]);

    // Normal path: metadata present and valid.
    if (this.isPublicAssetEntry(entry) && entry.contentType) {
      if (entry.purgedAt) return { status: 'not_found' };
      const stream = await this.storage.get(mediaId);
      if (!stream) return { status: 'not_found' };
      return {
        status: 'ok',
        data: await this.readStreamToBuffer(stream),
        contentType: entry.contentType,
      };
    }

    // NO FALLBACK, AND THE ONE THAT WAS HERE PUBLISHED WHATEVER IT WAS ASKED FOR.
    //
    // It served any blob whose metadata was missing and then WROTE `publicAsset: true` for it -
    // so one request on a chat object's id turned a private object into a public one, permanently,
    // for everybody. The route it sits behind is unauthenticated by design (an `<img>` on a page a
    // signed-out visitor sees), so "whoever asked" is anybody who can name a UUID. What came out
    // was E2EE ciphertext whose key never left the client, which is why this was not a disclosure -
    // but the metadata write was real, and nothing would ever have undone it.
    //
    // Its premise was "metadata lost after a container restart". That is no longer true and has not
    // been since the index moved to Postgres (2026-12-05). So this is the
    // fallback rule exactly: reaching it means the primary path failed, and the fix belongs THERE -
    // in whatever lost the index - not in a branch that guesses `image/webp` and publishes on trust.
    // An asset that has genuinely lost its metadata now 404s, visibly, instead of taking every
    // ciphertext with it.
    if (!entry) {
      this.logger.warn(
        `media ${mediaId}: asked for as a public asset with NO metadata entry - refusing. ` +
          `If a real logo is missing, the metadata index is what broke: the rows are in Postgres (media_index_entries), see docs/wiki/services/media-state-postgres.md.`
      );
    }

    return { status: 'not_found' };
  }

  /**
   * Refreshes the retention clock for media the client served from its OWN cache.
   *
   * THE CLOCK WAS MEASURING SOMETHING IT COULD NOT SEE. `lastAccessAt` is refreshed by
   * {@link download}, so the sweep's predicate reads as "the window since anyone last looked
   * at this". It is not: the client caches the ciphertext locally and forever
   * (`canari-media-ciphertext-v1`), so once a device has an object it never asks for it again.
   * A photograph opened every day by everyone in a conversation therefore produced exactly the
   * same server-side trace as one nobody ever opened again - the first download - and both were
   * deleted on the same day. The clock was, in practice, "one window since the last device that did
   * not already have it fetched it", while claiming to be about use.
   *
   * This endpoint closes that gap: the client reports a cache hit, and the object is treated as
   * used. The two rules that keep it cheap live on the CLIENT (`utils/mediaTouch.ts`): at most one
   * report per object per calendar day, and reports batched into one request. The server does not
   * need to enforce them - the write is idempotent within a day at this granularity - but it does
   * bound the batch, because a body is attacker-controlled.
   *
   * Unknown and already-purged ids are skipped rather than rejected: a client legitimately holds
   * cached ciphertext for an object the sweep has since deleted, and reviving a tombstone here
   * would resurrect an entry the retention decision already closed.
   *
   * @returns how many entries were actually refreshed, so the caller can log a no-op distinctly.
   */
  async touch(mediaIds: string[]): Promise<number> {
    const now = Date.now();
    return this.meta.section(() => {
      let refreshed = 0;
      for (const mediaId of mediaIds) {
        if (!UUID_REGEX.test(mediaId)) continue;
        const entry = this.meta.items[mediaId];
        if (!entry || entry.purgedAt) continue;
        this.setAccess(mediaId, now);
        refreshed += 1;
      }
      return refreshed;
    });
  }

  /**
   * How long the server keeps each LIVE object from now, for the touch answer: the window a client
   * may count on before the sweep could take it (the media cache cap's sole-copy rule,
   * docs/wiki/services/media-service.md). `null` = no sweep ever takes it (an `archive`, a public
   * asset, an unclassified entry); a number = ms from now until its own clock could run out - the
   * idle window an `ephemeral` object was stamped with (the clock was just restarted by the touch),
   * or the time left to a chat hold or a pending TTL, which reading does not move. Unknown, purged
   * and malformed ids are absent: the server holds nothing for them. Keys are UUIDs (checked), so
   * a plain object cannot be polluted.
   */
  holdWindows(mediaIds: string[], now = Date.now()): Promise<Record<string, number | null>> {
    return this.meta.section(() => this.holdWindowsOf(mediaIds, now));
  }

  /**
   * Which of `mediaIds` the retention took and a device holding the copy may put back
   * ({@link restoreExpired}): a tombstone left BY TIME, its delete not owed. The touch answer carries
   * them, because a device serving a media from its own cache never reaches the media route (a `410`
   * there is only seen by a device WITHOUT the copy), and the touch is the one request such a device
   * makes. The reason is read from the tombstone, never from a message.
   */
  restorableIds(mediaIds: string[]): Promise<string[]> {
    return this.meta.section(() => {
      const restorable = mediaIds.filter((mediaId) => {
        if (!UUID_REGEX.test(mediaId)) return false;
        const entry = this.meta.items[mediaId];
        return (
          !!entry?.purgedAt &&
          !entry.deletePending &&
          !!entry.sha256 &&
          !!entry.purgeReason &&
          PURGED_BY_TIME.has(entry.purgeReason)
        );
      });
      if (restorable.length > 0) {
        this.logger.debug(`[RESTORE] touch: ${restorable.length} purged by time, restorable`);
      }
      return restorable;
    });
  }

  /** The body of {@link holdWindows}: reads the index, so it runs inside a section. */
  private holdWindowsOf(mediaIds: string[], now: number): Record<string, number | null> {
    const windows: Record<string, number | null> = {};
    for (const mediaId of mediaIds) {
      if (!UUID_REGEX.test(mediaId)) continue;
      const entry = this.meta.items[mediaId];
      if (!entry || entry.purgedAt) continue;
      if (!this.isSweepable(entry)) {
        windows[mediaId] = null;
      } else if (entry.holds?.chat) {
        windows[mediaId] = Math.max(0, entry.holds.chat.dueAt - now);
      } else if (entry.retentionClass === 'chat-reel') {
        windows[mediaId] = Math.max(0, entry.createdAt + CHAT_REEL_RETENTION_MS - now);
      } else if (entry.retentionClass === 'reel-pending') {
        windows[mediaId] = Math.max(0, entry.createdAt + PENDING_REEL_TTL_MS - now);
      } else if (PENDING_CLAIM_CLASSES.has(entry.retentionClass ?? '')) {
        windows[mediaId] = Math.max(0, entry.createdAt + POSTER_PENDING_TTL_MS - now);
      } else {
        windows[mediaId] = entry.idleRetentionMs ?? RETENTION_MS;
      }
    }
    return windows;
  }

  /**
   * Sets the retention class of existing objects.
   *
   * Callers are all social-service, which owns the rows that cite an object. `'archive'` and
   * `'association'` classify media a post, comment or vault document references - on upload the
   * client says so itself, so this exists for the objects stored BEFORE the class did, for uploads
   * from clients too old to name one, and as the repair after a metadata index loss (the index is a
   * JSON file, and `download()` re-creates a lost entry with no class at all).
   *
   * `'ephemeral'` is the release when a post or comment is deleted: the object joins the idle
   * window (stamped with the idle window in force at the move, like an upload) and the sweep takes it
   * that long after its last read. That is deliberately not an immediate
   * delete - an edit that merely removes an image reaches here too, and a destructive answer to an
   * ambiguous event is the wrong one. There is no "clear": an unclassified object is one the sweep
   * may never take, so clearing would strand it rather than release it.
   *
   * Unknown and purged ids are skipped rather than rejected - the caller's list comes from rows
   * that may well cite an object swept before any of this existed, and reviving a tombstone would
   * resurrect an entry the retention decision already closed. Public assets are skipped too: they
   * are plaintext branding with their own lifetime, and a class must never make one sweepable.
   *
   * @returns how many entries actually changed, so a no-op backfill logs distinctly from a repair.
   */
  setRetentionClass(
    mediaIds: string[],
    retentionClass: RetentionClass,
    onlyIfUnclassified = false
  ): Promise<number> {
    return this.meta.section(() =>
      this.setRetentionClassOf(mediaIds, retentionClass, onlyIfUnclassified)
    );
  }

  /**
   * One page of the live PUBLIC IMAGES (the allowlist class a delete may reclaim), ordered by id, for
   * social-service's reconciler that keeps the ones some row still cites. Read-only.
   */
  listPublicImages(
    after: string | undefined,
    limit: number
  ): Promise<Array<{ mediaId: string; createdAt: number }>> {
    this.logger.log(`listPublicImages after ${after ?? 'start'}, limit ${limit}`);
    return this.meta.section(() =>
      Object.entries(this.meta.items)
        .filter(
          ([mediaId, entry]) =>
            (after === undefined || mediaId > after) &&
            !entry.purgedAt &&
            // The delete's own allowlist, so nothing is listed that the delete would refuse.
            entry.publicAsset === true
        )
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, limit)
        .map(([mediaId, entry]) => ({ mediaId, createdAt: entry.createdAt }))
    );
  }

  /**
   * One page of the UNCLASSIFIED entries, for the one-off classification pass (register C6): live,
   * not a public asset, no class, no hold, no pending delete. Ordered by id so the caller pages with
   * `after` and a re-run starts from the same place. Read-only - it classifies nothing itself.
   *
   * `includeSized` (owner, 2026-12-09) widens the page to the OLD uploads with no class too (entries
   * that recorded a size): their classification is the same explicit, dry-run-first step.
   */
  listUnclassified(
    after: string | undefined,
    limit: number,
    includeSized = false
  ): Promise<Array<{ mediaId: string; createdAt: number; lastAccessAt: number; size?: number }>> {
    this.logger.log(
      `listUnclassified after ${after ?? 'start'}, limit ${limit}${includeSized ? ', sized entries included' : ''}`
    );
    return this.meta.section(() =>
      Object.entries(this.meta.items)
        .filter(
          ([mediaId, entry]) =>
            (after === undefined || mediaId > after) &&
            !entry.purgedAt &&
            // By default only the entries a read re-created (no size: every upload records one):
            // an old client's upload with no class is left unclassified ON PURPOSE (a feed photo
            // a backfill has not claimed yet) unless the caller asks for the sized ones too.
            (includeSized || entry.size === undefined) &&
            !entry.retentionClass &&
            !entry.holds &&
            !entry.deletePending &&
            !this.isPublicAssetEntry(entry)
        )
        .sort(([a], [b]) => (a < b ? -1 : 1))
        .slice(0, limit)
        .map(([mediaId, entry]) => ({
          mediaId,
          createdAt: entry.createdAt,
          lastAccessAt: entry.lastAccessAt,
          ...(entry.size === undefined ? {} : { size: entry.size }),
        }))
    );
  }

  /** The body of {@link setRetentionClass}, one section. */
  private setRetentionClassOf(
    mediaIds: string[],
    retentionClass: RetentionClass,
    onlyIfUnclassified: boolean
  ): number {
    let changed = 0;
    let skippedClassified = 0;
    // An object moved INTO `ephemeral` joins the idle window in force now, stamped like an upload
    // (owner, 2026-12-13: a released post's media follows the idle-file setting). The duration is
    // read lazily, at the first object that really needs a stamp, so a batch of skipped objects
    // still answers 0; and every write is APPLIED AFTER the loop, so an unreadable duration refuses
    // the batch with nothing half-applied.
    let idleStamp: RetentionStamp | undefined;
    const writes: Array<[string, MediaMetaEntry]> = [];
    const seen = new Set<string>();

    for (const mediaId of mediaIds) {
      if (!UUID_REGEX.test(mediaId) || seen.has(mediaId)) continue;
      seen.add(mediaId);
      const entry = this.meta.items[mediaId];
      if (!entry || entry.purgedAt) continue;
      if (this.isPublicAssetEntry(entry)) continue;
      if (entry.retentionClass === retentionClass) continue;
      // The classification pass decided on a LISTING that may be minutes old: an entry classified
      // since (an upload's claim, a post's backfill) keeps the class it was given meanwhile.
      if (onlyIfUnclassified && entry.retentionClass) {
        skippedClassified += 1;
        continue;
      }
      // A form file keeps its class: moving it out would put a plaintext CV on the member route.
      if (isServerReadOnly(entry)) {
        this.logger.warn(
          `media ${mediaId}: a form file keeps its class - ${retentionClass} refused`
        );
        continue;
      }
      // A claimed object (a poster, a calendar sheet) keeps its class: only its family's release
      // moves it, once nothing cites it.
      if (CLAIMED_CLASSES.has(entry.retentionClass ?? '')) {
        this.logger.warn(
          `media ${mediaId}: a claimed object keeps its class - ${retentionClass} refused`
        );
        continue;
      }
      // A file under written HOLDS is ruled by them (reels-in-chat 15.3). `ephemeral` is a post's
      // RELEASE (`PostMediaRetentionService.release`, the fallback when a reel purge could not be
      // reached): it ends the post hold and nothing else, so a chat hold keeps the file. Any other
      // class keeps the file longer than the holds would, the safe direction: they are dropped.
      if (entry.holds) {
        const chat = entry.holds.chat;
        if (retentionClass === 'ephemeral' && chat) {
          if (entry.holds.post) {
            writes.push([mediaId, withHolds(entry, { post: false, chat })]);
            changed += 1;
          }
          this.logger.warn(
            `media ${mediaId}: ${retentionClass} asked of a file a chat holds - post hold released, the chat hold rules it`
          );
          continue;
        }
        this.logger.warn(
          `media ${mediaId}: ${retentionClass} asked of a held file - its holds are dropped, the class rules it`
        );
      }

      if (retentionClass === 'ephemeral') idleStamp ??= this.retentionStampFor('ephemeral');
      const next: MediaMetaEntry = {
        ...entry,
        retentionClass,
        ...(idleStamp?.idleRetentionMs !== undefined
          ? { idleRetentionMs: idleStamp.idleRetentionMs }
          : {}),
      };
      delete next.holds;
      writes.push([mediaId, next]);
      changed += 1;
    }
    for (const [mediaId, next] of writes) this.meta.putItem(mediaId, next);

    if (onlyIfUnclassified && skippedClassified > 0) {
      this.logger.log(
        `retention class ${retentionClass}: ${skippedClassified} entr(ies) classified since the listing were left alone`
      );
    }
    return changed;
  }

  /**
   * Deletes PUBLIC assets a service has stopped citing - a form question's image (`form_item_images`
   * in social-service is the caller's allowlist; this is the second one).
   *
   * Only an entry stored as a public asset (`publicAsset: true`, written by
   * {@link uploadPublicAsset}) is deleted: a chat medium, a form
   * file, a reel, a poster or an object whose class is unknown is REFUSED, whatever id the caller
   * names. An id already tombstoned answers `deleted` (the work is done, and its tombstone keeps its
   * own date and reason); an id with no entry is refused, since nothing proves it public.
   * `includeVault` widens the allowlist to the associations' vault documents (class `association`),
   * the one other class whose deletion a service owes durably (social-service's media delete outbox).
   */
  async removePublicAssets(
    mediaIds: string[],
    options: { includeVault?: boolean; token?: string } = {}
  ): Promise<{ deleted: string[]; refused: string[]; reservationLost: string[] }> {
    this.logger.log(
      `public-asset delete asked for ${mediaIds.length} id(s)${options.includeVault ? ' (vault documents allowed)' : ''}${options.token ? ' (with a reservation token)' : ''}`
    );
    const deleted: string[] = [];
    const refused: string[] = [];
    const reservationLost: string[] = [];
    for (const mediaId of mediaIds) {
      // Checked first and on its own: the id is a key of the metadata map below, so nothing that is
      // not a UUID (`__proto__`, `constructor`) ever reaches the read or the write.
      if (!UUID_REGEX.test(mediaId)) {
        this.logger.warn(`media ${mediaId}: public-asset delete refused - not a media id`);
        refused.push(mediaId);
        continue;
      }
      // THE DECISION AND THE TOMBSTONE ARE ONE SECTION, and the tombstone is written BEFORE the
      // bytes go: from this section on every read and every citation answers "gone", so a writer
      // arriving while the delete is in flight is refused, never served a half-deleted object.
      // The tombstone carries `deletePending`: if the store's delete fails (or this process dies
      // after the section) the sweep retries it - the delete is owed, never resurrected.
      const verdict = await this.meta.section(() => {
        const entry = this.meta.items[mediaId];
        if (entry?.purgedAt) return 'gone' as const;
        // THE ALLOWLIST: a public asset, and only when the caller says so a vault document (class
        // `association`, the associations' own files: nothing else a caller names is ever deleted).
        const allowed =
          entry?.publicAsset === true ||
          (options.includeVault === true && entry?.retentionClass === 'association');
        if (!entry || !allowed) return 'refused' as const;
        // A caller that reserved the id deletes only under its own reservation: a citation cleared
        // it (the object is cited again), another token is not this caller's.
        if (options.token !== undefined && entry.deleteReservation !== options.token) {
          return 'reservation-lost' as const;
        }
        // A writer is about to store the id in a row: no delete, with or without a token.
        if (entry.citationPins && entry.citationPins.length > 0) {
          return 'reservation-lost' as const;
        }
        this.meta.putItem(mediaId, {
          ...tombstoneOf(entry, Date.now(), 'manual_delete', this.tombstoneDays()),
          deletePending: true,
        });
        return 'tombstoned' as const;
      });
      if (verdict === 'gone') {
        deleted.push(mediaId);
        continue;
      }
      if (verdict === 'refused') {
        this.logger.warn(`media ${mediaId}: public-asset delete refused - not on the allowlist`);
        refused.push(mediaId);
        continue;
      }
      if (verdict === 'reservation-lost') {
        this.logger.warn(
          `media ${mediaId}: public-asset delete refused - its reservation was cleared (cited again) or is not this caller's`
        );
        reservationLost.push(mediaId);
        continue;
      }
      try {
        await this.storage.delete(mediaId);
        await this.meta.section(() => {
          const current = this.meta.items[mediaId];
          if (!current?.deletePending) return;
          const settled: MediaMetaEntry = { ...current };
          delete settled.deletePending;
          this.meta.putItem(mediaId, settled);
        });
      } catch (err) {
        // The tombstone is written and says the delete is owed: the sweep retries it. The caller's
        // answer is still "deleted" - the decision is durable, only the bytes are late.
        this.logger.error(
          `media ${mediaId}: the store did not confirm the delete - it is owed, the sweep retries it: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
      }
      deleted.push(mediaId);
    }
    return { deleted, refused, reservationLost };
  }

  /**
   * What a delete reservation answers for one id, read from the index without writing: the ONE
   * allowlist, shared by {@link reserveAssetDeletes} and its dry-run twin. Inside a section.
   */
  private assetDeleteVerdictInSection(
    mediaId: string,
    includeVault: boolean
  ): 'reserved' | 'gone' | 'refused' | 'pinned' {
    const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
    if (entry?.purgedAt) return 'gone';
    const allowed =
      entry?.publicAsset === true || (includeVault && entry?.retentionClass === 'association');
    if (!entry || !allowed) return 'refused';
    // A writer holds a pin: the object is about to be cited, so no delete is reserved.
    return entry.citationPins && entry.citationPins.length > 0 ? 'pinned' : 'reserved';
  }

  /**
   * THE DRY RUN of {@link reserveAssetDeletes}: what it would answer, writing nothing (`reserved`
   * reads "would be reserved"). The outbox drain's forecast reads it.
   */
  async previewAssetDeletes(
    mediaIds: string[],
    options: { includeVault?: boolean } = {}
  ): Promise<{ reserved: string[]; gone: string[]; refused: string[]; pinned: string[] }> {
    this.logger.log(`delete preview asked for ${mediaIds.length} id(s)`);
    return this.meta.section(() => {
      const out = {
        reserved: [] as string[],
        gone: [] as string[],
        refused: [] as string[],
        pinned: [] as string[],
      };
      for (const mediaId of new Set(mediaIds)) {
        out[this.assetDeleteVerdictInSection(mediaId, options.includeVault === true)].push(mediaId);
      }
      return out;
    });
  }

  /**
   * RESERVES the deletion of public assets (and, with `includeVault`, vault documents) for the
   * caller's `token`, in the index section ({@link MediaMetaEntry.deleteReservation}): the first half
   * of the delete protocol. The allowlist is {@link removePublicAssets}'s. An id already tombstoned
   * is `gone` (the work is done); an id off the allowlist is `refused`.
   */
  async reserveAssetDeletes(
    mediaIds: string[],
    token: string,
    options: { includeVault?: boolean } = {}
  ): Promise<{ reserved: string[]; gone: string[]; refused: string[]; pinned: string[] }> {
    this.logger.log(`delete reservation asked for ${mediaIds.length} id(s)`);
    return this.meta.section(() => {
      const out = {
        reserved: [] as string[],
        gone: [] as string[],
        refused: [] as string[],
        pinned: [] as string[],
      };
      for (const mediaId of new Set(mediaIds)) {
        const verdict = this.assetDeleteVerdictInSection(mediaId, options.includeVault === true);
        if (verdict === 'pinned') {
          this.logger.warn(`media ${mediaId}: delete reservation refused - a writer pinned it`);
        } else if (verdict === 'reserved') {
          this.meta.putItem(mediaId, { ...this.meta.items[mediaId], deleteReservation: token });
        }
        out[verdict].push(mediaId);
      }
      return out;
    });
  }

  /**
   * Drops the reservations `token` holds on `mediaIds` (the caller found them cited after all). A
   * reservation another token or a citation replaced is left alone. Tidiness only: a stale
   * reservation can never delete anything, since the delete needs the matching token.
   */
  async releaseAssetReservations(mediaIds: string[], token: string): Promise<number> {
    return this.meta.section(() => {
      let released = 0;
      for (const mediaId of new Set(mediaIds)) {
        const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
        if (!entry || entry.purgedAt || entry.deleteReservation !== token) continue;
        const next: MediaMetaEntry = { ...entry };
        delete next.deleteReservation;
        this.meta.putItem(mediaId, next);
        released += 1;
      }
      return released;
    });
  }

  /**
   * THE ORPHAN RECLAIM (owner, 2026-12-09): finds the stored objects the index does not describe.
   * The plan is {@link planOrphanReclaim} (its allowlist and grace window); this method asks the
   * index, acts, and says so.
   *
   * ONLY A RECORDED DECISION DELETES. A settled tombstone (the index says the object was ended and
   * the delete failed) is deleted; an object with NO entry is never deleted here - it is
   * RE-REGISTERED as an unclassified entry (which no sweep takes), and the reference-based
   * classification pass decides its class later from the rows that name it. An index that lost
   * entries reads exactly like an orphan, so the absence of an entry decides nothing.
   *
   * DRY-RUN BY DEFAULT: `apply` is true only when the caller passes it, and the hourly sweep passes
   * it only while `MEDIA_ORPHAN_RECLAIM_APPLY=1` - the report line is emitted either way, so the
   * counts are read on dev before anything is changed.
   *
   * Each action is judged AGAIN in its own section just before it happens (an upload may have
   * registered the id meanwhile), logged with its id and size, and a failed delete is logged and
   * left for the next run.
   */
  async reclaimOrphans(
    apply: boolean,
    now = Date.now()
  ): Promise<
    OrphanReclaimPlan & { deleted: number; registered: number; failed: number; applied: boolean }
  > {
    this.logger.log(`[ORPHAN_RECLAIM] run started (${apply ? 'apply' : 'dry-run'})`);
    const objects = await this.storage.listObjects();
    const verdictOf = (id: string): IndexVerdict => this.verdictOfInSection(id);
    // The verdicts are read in one section so the plan sees one consistent index.
    const plan = await this.meta.section(() =>
      planOrphanReclaim(objects, verdictOf, now, orphanGraceMs())
    );
    let deleted = 0;
    let registered = 0;
    let failed = 0;
    if (apply) {
      for (const item of plan.toRegister) {
        // ALWAYS plain unclassified, never public: a file signature proves an object is an image,
        // not that it was meant to be public (a form file is a plaintext image that is private).
        // Only the promotion path (which refuses form files) or a classification from a row that
        // cites the object may make it public. The uploader is unknown: no `publicUploadedBy`.
        // Registered in a section that re-checks the absence: an upload that registered the id
        // meanwhile keeps its own entry. `lastAccessAt` is NOW: the retention clock starts at the
        // re-registration, so an old object is not expired by the next sweep before its class is known.
        const done = await this.meta.section(() => {
          if (this.verdictOfInSection(item.id) !== 'absent') return false;
          this.meta.putItem(item.id, {
            createdAt: item.lastModifiedMs,
            lastAccessAt: now,
            size: item.size,
          });
          return true;
        });
        if (done) {
          registered += 1;
          this.logger.warn(
            `[ORPHAN_RECLAIM] ${item.id} had no index entry: registered as unclassified (${item.size} bytes), its class is decided from the rows that cite it`
          );
        } else {
          this.logger.warn(`[ORPHAN_RECLAIM] ${item.id} gained an index entry meanwhile - kept`);
        }
      }
      for (const item of plan.toDelete) {
        const stillSettled = await this.meta.section(
          () => this.verdictOfInSection(item.id) === 'tombstone'
        );
        if (!stillSettled) {
          this.logger.warn(`[ORPHAN_RECLAIM] ${item.id} changed state meanwhile - kept`);
          continue;
        }
        try {
          await this.storage.delete(item.id);
          deleted += 1;
          this.logger.warn(
            `[ORPHAN_RECLAIM] deleted tombstoned object ${item.id} (${item.size} bytes, ${Math.round(item.ageMs / 86_400_000)} days old)`
          );
        } catch (err) {
          failed += 1;
          this.logger.error(
            `[ORPHAN_RECLAIM] delete of ${item.id} failed, the next run finds it again: ${
              err instanceof Error ? err.message : String(err)
            }`
          );
        }
      }
    }
    if (plan.toRegister.length > 0) {
      const shown = plan.toRegister.slice(0, ORPHAN_ID_LOG_CAP).map((item) => item.id);
      const more = plan.toRegister.length - shown.length;
      this.logger.log(
        `[ORPHAN_RECLAIM] ${apply ? 'registering' : 'would register'} ${plan.toRegister.length} untracked object(s): ${shown.join(', ')}${more > 0 ? ` ... ${more} more in the response` : ''}`
      );
    }
    if (plan.toDelete.length > 0) {
      const shown = plan.toDelete.slice(0, ORPHAN_ID_LOG_CAP).map((item) => item.id);
      const more = plan.toDelete.length - shown.length;
      this.logger.log(
        `[ORPHAN_RECLAIM] ${apply ? 'deleting' : 'would delete'} ${plan.toDelete.length} tombstoned object(s): ${shown.join(', ')}${more > 0 ? ` ... ${more} more in the response` : ''}`
      );
    }
    const { notMediaId, undated, young, live, deleteOwed } = plan.ignored;
    this.logger.log(
      `[ORPHAN_RECLAIM] ${apply ? 'applied' : 'dry-run'}: listed ${objects.length}, ignored (live ${live}, young ${young}, delete owed ${deleteOwed}, undated ${undated}, not a media id ${notMediaId}), untracked ${plan.untracked.count} (${plan.untracked.bytes} bytes), tombstoned ${plan.tombstoned.count} (${plan.tombstoned.bytes} bytes), deferred ${plan.deferred}, registered ${registered}, deleted ${deleted}, failed ${failed}`
    );
    return { ...plan, deleted, registered, failed, applied: apply };
  }

  /** What the index says about an id; inside a section. A tombstone that owes a delete is not an orphan. */
  private verdictOfInSection(id: string): IndexVerdict {
    const entry = this.meta.items[id];
    if (!entry) return 'absent';
    if (!entry.purgedAt) return 'live';
    return entry.deletePending ? 'tombstone-owed' : 'tombstone';
  }

  /**
   * Which of `mediaIds` were uploaded by `ownerId` (no claim, no class change). An owned id's delete
   * reservation is cleared in the same section: this is a CITATION CALL of the delete protocol.
   *
   * A post or a comment names its pictures by id, ids are not secrets, and what a citing row's
   * delete does to the blob (`release`) is destructive: a member who cites SOMEBODY ELSE'S blob
   * must be refused at the write. Same refusals as {@link claimReels}: a public asset, a form file,
   * a purged entry, an unknown id and an object stored before ownership was recorded.
   *
   * @returns the ids `ownerId` uploaded and the ids refused.
   */
  ownedBy(mediaIds: string[], ownerId: string): Promise<{ owned: string[]; refused: string[] }> {
    return this.meta.section(() => this.ownedByOf(mediaIds, ownerId));
  }

  /** The body of {@link ownedBy}, one section. */
  private ownedByOf(mediaIds: string[], ownerId: string): { owned: string[]; refused: string[] } {
    const owned: string[] = [];
    const refused: string[] = [];
    for (const mediaId of new Set(mediaIds)) {
      const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
      if (
        !entry ||
        entry.purgedAt ||
        this.isPublicAssetEntry(entry) ||
        isServerReadOnly(entry) ||
        !entry.ownerId ||
        entry.ownerId !== ownerId
      ) {
        refused.push(mediaId);
      } else {
        owned.push(mediaId);
        this.clearReservationInSection(mediaId, entry);
      }
    }
    return { owned, refused };
  }

  /**
   * A CITATION CLEARS THE DELETE RESERVATION ({@link MediaMetaEntry.deleteReservation}); inside a
   * section. The id is about to be stored in a row, so a delete a drain reserved for it must not run:
   * with the token gone the delete is refused ({@link removePublicAssets}).
   */
  private clearReservationInSection(mediaId: string, entry: MediaMetaEntry): void {
    if (entry.deleteReservation === undefined) return;
    const cleared: MediaMetaEntry = { ...entry };
    delete cleared.deleteReservation;
    this.meta.putItem(mediaId, cleared);
    this.logger.warn(
      `media ${mediaId}: cited again - its reserved delete is cancelled (the reservation is cleared)`
    );
  }

  /**
   * Which of `mediaIds` are PUBLIC images that `uploaderId` uploaded; an owned id's delete
   * reservation is cleared in the same section (the citation call). The companion of
   * {@link ownedBy} for the plaintext images ({@link uploadPublicAsset}): a service that is about to
   * cite one (a group's picture) asks here first, so it only ever cites what the member put there.
   * A purged entry, an unknown id, a non-public object and an image stored before the uploader was
   * recorded are refused.
   *
   * @returns the ids `uploaderId` uploaded and the ids refused.
   */
  ownedPublicBy(
    mediaIds: string[],
    uploaderId: string
  ): Promise<{ owned: string[]; refused: string[] }> {
    this.logger.log(`ownedPublicBy: ${mediaIds.length} id(s)`);
    return this.meta.section(() => {
      const owned: string[] = [];
      const refused: string[] = [];
      for (const mediaId of new Set(mediaIds)) {
        const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
        if (
          !entry ||
          entry.purgedAt ||
          !this.isPublicAssetEntry(entry) ||
          !entry.publicUploadedBy ||
          entry.publicUploadedBy !== uploaderId
        ) {
          refused.push(mediaId);
        } else {
          owned.push(mediaId);
          this.clearReservationInSection(mediaId, entry);
        }
      }
      return { owned, refused };
    });
  }

  /**
   * PINS public images for a writer about to store them (the FIRST half of the avatar protocol:
   * pin, write the row, release). Same ownership rule as {@link ownedPublicBy} (a public image its
   * uploader names), plus the pin; a standing delete reservation is cleared in the same section, so
   * whichever of a reservation and a pin ran first decides: a reservation that ran first and a
   * delete that already tombstoned the id make the pin refuse (`refused`), a pin that ran first
   * makes the later reservation refuse. No clock is involved.
   *
   * @returns the ids pinned for `token` and the ids refused.
   */
  pinPublicAssets(
    mediaIds: string[],
    uploaderId: string,
    holder: string,
    token: string
  ): Promise<{ pinned: string[]; refused: string[] }> {
    this.logger.log(`pinPublicAssets: ${mediaIds.length} id(s) for ${holder}`);
    return this.meta.section(() => {
      const pinned: string[] = [];
      const refused: string[] = [];
      for (const mediaId of new Set(mediaIds)) {
        const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
        if (
          !entry ||
          entry.purgedAt ||
          !this.isPublicAssetEntry(entry) ||
          !entry.publicUploadedBy ||
          entry.publicUploadedBy !== uploaderId
        ) {
          refused.push(mediaId);
          continue;
        }
        const next: MediaMetaEntry = { ...entry };
        delete next.deleteReservation;
        const others = (entry.citationPins ?? []).filter((p) => p.token !== token);
        next.citationPins = [...others, { holder, token, at: Date.now() }];
        this.meta.putItem(mediaId, next);
        if (entry.deleteReservation !== undefined) {
          this.logger.warn(`media ${mediaId}: pinned - its reserved delete is cancelled`);
        }
        pinned.push(mediaId);
      }
      return { pinned, refused };
    });
  }

  /**
   * Drops the pins `token` holds. The caller learns which pins it really held: a writer whose pin
   * is gone (its reaper took it as abandoned) must take its write back, because from then on the
   * object may have been deleted.
   *
   * @returns the ids whose pin of `token` was removed (`released`), and the requested ids whose
   * entry is a tombstone (`tombstoned`: a delete or an account erasure took the object, which is
   * the designed reason a pin is gone; any other missing pin is a bound that broke).
   */
  releaseCitationPins(
    mediaIds: string[],
    token: string
  ): Promise<{ released: string[]; tombstoned: string[] }> {
    this.logger.log(`releaseCitationPins: ${mediaIds.length} id(s)`);
    return this.meta.section(() => {
      const released: string[] = [];
      const tombstoned: string[] = [];
      for (const mediaId of new Set(mediaIds)) {
        const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
        if (entry?.purgedAt) tombstoned.push(mediaId);
        const mine = entry?.citationPins?.filter((p) => p.token === token) ?? [];
        if (!entry || mine.length === 0) continue;
        const next: MediaMetaEntry = { ...entry };
        const rest = (entry.citationPins ?? []).filter((p) => p.token !== token);
        if (rest.length > 0) next.citationPins = rest;
        else delete next.citationPins;
        this.meta.putItem(mediaId, next);
        released.push(mediaId);
      }
      return { released, tombstoned };
    });
  }

  /**
   * The pins of `holder` set before `olderThanMs` ago, for the holder's reaper (read-only). The age
   * only NOMINATES a pin; the holder decides from its own rows whether the write committed.
   */
  listCitationPins(
    holder: string,
    olderThanMs: number,
    limit: number
  ): Promise<Array<{ mediaId: string; token: string; at: number }>> {
    this.logger.log(`listCitationPins ${holder} older than ${olderThanMs} ms, limit ${limit}`);
    const cutoff = Date.now() - olderThanMs;
    return this.meta.section(() => {
      const out: Array<{ mediaId: string; token: string; at: number }> = [];
      // Walks the keys and reads each entry in place: no copy of the index is made under the lock
      // (a per-process side set would miss the pins another replica wrote), and the walk stops at
      // `limit`.
      const items = this.meta.items;
      for (const mediaId in items) {
        const entry = items[mediaId];
        if (!entry.citationPins || entry.purgedAt) continue;
        for (const pin of entry.citationPins) {
          if (pin.holder === holder && pin.at <= cutoff) {
            out.push({ mediaId, token: pin.token, at: pin.at });
          }
        }
        if (out.length >= limit) break;
      }
      return out.slice(0, limit);
    });
  }

  /**
   * Claims objects for CanaReels: sets class `reel` on every one that is the named owner's.
   *
   * The claim is what makes the later purge safe. A reel's row names its blob by id, ids are not
   * secrets, and the purge is destructive - so a member who cites SOMEBODY ELSE'S blob in a reel
   * must get nothing: the entry records who uploaded it (the JWT `sub`), and only the uploader can
   * claim it. A public asset, a purged entry, an unknown id and an object stored before ownership
   * was recorded (no `ownerId`) are all refused, never claimed on trust.
   *
   * THE CLAIM IS THE PROMOTION: a `reel-pending` upload becomes `reel` here, which is what takes it
   * off the age sweep ({@link isDue}). Nothing else ever turns a pending reel into a kept one. A
   * pending upload ALREADY DUE is refused, never promoted: the sweep may be deleting it at this very
   * moment, and a post saved on it would answer `410` to everyone. The publish is refused instead,
   * and the member publishes again with a fresh upload.
   *
   * Idempotent: an entry already `reel` is claimed again as a no-op.
   *
   * A FILE A CONVERSATION HOLDS (a `chat-reel`, or a `reel-pending` the take put its chat hold on -
   * reels-in-chat 15.3/15.5) is accepted: the claim adds the `post` hold beside the chat hold, so the
   * file lives as long as the longer of the two. One whose chat hold has already lapsed is refused,
   * as an overdue `reel-pending` is.
   *
   * THE REFUSALS ARE TOLD APART, because the publisher's remedy differs: an `expired` id is the
   * member's OWN pending upload whose window ran out (refused here, or already taken by the sweep) -
   * the file was theirs and only time took it, so uploading it again is the answer; every other
   * refusal (unknown, public, not theirs) is not curable by an upload.
   *
   * @returns the ids claimed (including ones already classified `reel`), the ids refused, and the
   *   subset of `refused` that is the owner's own expired pending upload.
   */
  async claimReels(
    mediaIds: string[],
    ownerId: string
  ): Promise<{ claimed: string[]; refused: string[]; expired: string[] }> {
    const answer = await this.meta.section(() => this.claimReelsOf(mediaIds, ownerId));
    const { refused, expired } = answer;
    if (refused.length > 0) {
      this.logger.warn(
        `Reel claim by ${ownerId}: ${refused.length} object(s) refused (${expired.length} past their pending window, ${refused.length - expired.length} unknown, purged, public or not theirs)`
      );
    }
    return answer;
  }

  /** The body of {@link claimReels}, one section: the judgement and the promotion together. */
  private claimReelsOf(
    mediaIds: string[],
    ownerId: string
  ): { claimed: string[]; refused: string[]; expired: string[] } {
    const claimed: string[] = [];
    const refused: string[] = [];
    const expired: string[] = [];

    for (const mediaId of new Set(mediaIds)) {
      const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
      if (
        entry?.purgedAt &&
        entry.ownerId === ownerId &&
        PURGED_BY_TIME.has(entry.purgeReason ?? 'manual_delete') &&
        EXPIRABLE_REEL_UPLOAD_CLASSES.has(entry.retentionClass ?? '')
      ) {
        // The member's own pending upload, already taken BY TIME at its window's end (a moderated
        // or deleted one keeps no owner, so it is never here: never uploaded again).
        this.logger.warn(
          `Reel claim by ${ownerId}: ${mediaId} is a pending upload the sweep already took - refused as expired`
        );
        refused.push(mediaId);
        expired.push(mediaId);
        continue;
      }
      if (
        !entry ||
        entry.purgedAt ||
        this.isPublicAssetEntry(entry) ||
        isServerReadOnly(entry) ||
        !entry.ownerId ||
        entry.ownerId !== ownerId
      ) {
        refused.push(mediaId);
        continue;
      }
      const holds = holdsOf(entry);
      if (
        (entry.retentionClass === 'reel-pending' || holds?.chat) &&
        this.isDue(entry, Date.now())
      ) {
        this.logger.warn(
          `Reel claim by ${ownerId}: ${mediaId} is a ${entry.retentionClass ?? 'unclassified'} object past its window - refused, not promoted`
        );
        refused.push(mediaId);
        expired.push(mediaId);
        continue;
      }
      if (holds?.chat) {
        // A take's file a conversation already holds (15.5): the post ADDS its hold, the chat hold
        // and its due time stay - `chat-reel` -> `reel`, and the chats keep the file past the post.
        if (!entry.holds || !entry.holds.post) {
          this.meta.putItem(mediaId, withHolds(entry, { post: true, chat: holds.chat }));
          this.logger.log(
            `Reel claim by ${ownerId}: ${mediaId} also held by a chat until ${new Date(holds.chat.dueAt).toISOString()} - post hold added`
          );
        }
      } else if (entry.retentionClass !== 'reel') {
        this.meta.putItem(mediaId, { ...entry, retentionClass: 'reel' });
      }
      claimed.push(mediaId);
    }

    return { claimed, refused, expired };
  }

  /**
   * Claims a booking space's POSTER for the member setting it (social-service, WP-B6): moves the
   * object to `poster` (a personal space) or `poster-association` (an entity's) and binds it to
   * `spaceId`, ONLY when it is that member's own fresh `poster-pending` upload - the rule is
   * {@link claimInFamily}.
   *
   * @returns the ids claimed and the ids refused.
   */
  claimPosters(
    mediaIds: string[],
    ownerId: string,
    spaceId: string,
    retentionClass: 'poster' | 'poster-association',
    nowMs = Date.now()
  ): Promise<{ claimed: string[]; refused: string[] }> {
    return this.claimInFamily('poster', mediaIds, ownerId, spaceId, retentionClass, nowMs);
  }

  /**
   * Claims a space's MONTH CALENDAR objects (social-service, `calendar-months`: a published PDF or
   * PNG, or a month's photo) as `calendar-sheet`, bound to `binding` (the space), ONLY when each is
   * the member's own fresh `calendar-sheet-pending` upload - the rule is {@link claimInFamily}.
   */
  claimCalendarSheets(
    mediaIds: string[],
    ownerId: string,
    binding: string,
    nowMs = Date.now()
  ): Promise<{ claimed: string[]; refused: string[] }> {
    return this.claimInFamily(
      'calendar-sheet',
      mediaIds,
      ownerId,
      binding,
      'calendar-sheet',
      nowMs
    );
  }

  /**
   * THE CLAIM OF A FAMILY ({@link CLAIM_FAMILIES}): moves each object to `retentionClass` and binds it
   * to `binding`, ONLY when it is `ownerId`'s own fresh upload of the family's pending class.
   *
   * Ids are not secrets, and what the citing row does with the object later is destructive (the
   * release hands it to the idle sweep) or protective (a claimed class outlives its uploader's
   * erasure). So the claim is the reels' rule (`claimReels`), narrowed to "an upload MADE FOR THIS":
   * - the entry's recorded uploader is `ownerId` (none recorded: refused, never on trust);
   * - its class is the family's pending one, which only that upload field names - a post's image, an
   *   association document, a reel, a form file or a chat photo is refused, even the member's own,
   *   so a release can never hand the sweep an object another surface still shows (review of #2045);
   * - it was uploaded less than {@link POSTER_CLAIM_WINDOW_MS} ago (the sweep takes it after
   *   {@link POSTER_PENDING_TTL_MS}, so a claim never meets an object the sweep is about to take);
   * - not purged, not a public asset.
   *
   * IDEMPOTENT FOR ITS OWN BINDING: an object already claimed in `retentionClass` FOR `binding` by
   * the same owner is answered claimed again with nothing changed - a double submit, or a save
   * retried after its answer was lost. Claimed for any other binding, it is refused.
   */
  private async claimInFamily(
    family: ClaimFamilyName,
    mediaIds: string[],
    ownerId: string,
    binding: string,
    retentionClass: RetentionClass,
    nowMs: number
  ): Promise<{ claimed: string[]; refused: string[] }> {
    const { pending, claimed: claimedClasses, label } = CLAIM_FAMILIES[family];
    if (!claimedClasses.has(retentionClass)) {
      throw new Error(`${label} claim: '${retentionClass}' is not a class of this family`);
    }
    const claimed: string[] = [];
    const refused: string[] = [];
    await this.meta.section(() => {
      for (const mediaId of new Set(mediaIds)) {
        const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
        if (
          !entry ||
          entry.purgedAt ||
          this.isPublicAssetEntry(entry) ||
          !entry.ownerId ||
          entry.ownerId !== ownerId
        ) {
          refused.push(mediaId);
          continue;
        }
        if (entry.retentionClass === retentionClass && entry.claimedFor === binding) {
          claimed.push(mediaId);
          continue;
        }
        if (entry.retentionClass !== pending || nowMs - entry.createdAt > POSTER_CLAIM_WINDOW_MS) {
          refused.push(mediaId);
          continue;
        }
        this.meta.putItem(mediaId, { ...entry, retentionClass, claimedFor: binding });
        claimed.push(mediaId);
      }
    });
    if (refused.length > 0) {
      this.logger.warn(
        `${label} claim by ${ownerId}: ${refused.length} object(s) refused (unknown, purged, public, not theirs, not a ${pending} upload, older than ${POSTER_CLAIM_WINDOW_MS} ms, or bound elsewhere)`
      );
    }
    return { claimed, refused };
  }

  /**
   * Releases CLAIMED posters to the idle sweep (`ephemeral`) - social-service's
   * `releaseUncitedPosters`, once no space cites them. See {@link releaseInFamily}.
   */
  releasePosters(mediaIds: string[]): Promise<{ released: string[]; refused: string[] }> {
    return this.releaseInFamily('poster', mediaIds);
  }

  /**
   * Releases CLAIMED month calendar objects to the idle sweep - social-service's `calendar-months`,
   * once no month of their space cites them. See {@link releaseInFamily}.
   */
  releaseCalendarSheets(mediaIds: string[]): Promise<{ released: string[]; refused: string[] }> {
    return this.releaseInFamily('calendar-sheet', mediaIds);
  }

  /**
   * THE RELEASE OF A FAMILY: THE ALLOWLIST IS THE CLASS. Only an object in the family's claimed
   * classes moves (to `ephemeral`, which the idle sweep takes in its own time), so an id naming
   * anything else - a post's image, a document, another family's object - is refused and left
   * alone, whatever the caller believed.
   */
  private async releaseInFamily(
    family: ClaimFamilyName,
    mediaIds: string[]
  ): Promise<{ released: string[]; refused: string[] }> {
    const { claimed, label } = CLAIM_FAMILIES[family];
    const released: string[] = [];
    const refused: string[] = [];
    await this.meta.section(() => {
      for (const mediaId of new Set(mediaIds)) {
        const entry = UUID_REGEX.test(mediaId) ? this.meta.items[mediaId] : undefined;
        if (!entry || entry.purgedAt || !claimed.has(entry.retentionClass ?? '')) {
          refused.push(mediaId);
          continue;
        }
        const next: MediaMetaEntry = { ...entry, retentionClass: 'ephemeral' };
        delete next.claimedFor;
        this.meta.putItem(mediaId, next);
        released.push(mediaId);
      }
    });
    if (refused.length > 0) {
      this.logger.warn(
        `${label} release: ${refused.length} object(s) refused (unknown, purged or not a claimed ${label.toLowerCase()})`
      );
    }
    return { released, refused };
  }

  /**
   * Every CLAIMED poster and the space it was claimed for - what social-service's reconciliation
   * reads to release a poster no space cites (a save that crashed between its claim and its commit).
   */
  listPosters(): Promise<Array<{ mediaId: string; spaceId: string | null }>> {
    return this.meta.section(() => this.listFamily('poster'));
  }

  /**
   * Every CLAIMED month calendar object and the binding it was claimed for - what social-service's
   * `calendar-months` reconciliation reads to release one no month cites: a publish that died
   * between its claim and its commit, or every object of a DELETED space (its rows cascade away).
   */
  listCalendarSheets(): Promise<Array<{ mediaId: string; spaceId: string | null }>> {
    return this.meta.section(() => this.listFamily('calendar-sheet'));
  }

  /** The claimed objects of a family; reads the index, so it runs inside a section. */
  private listFamily(family: ClaimFamilyName): Array<{ mediaId: string; spaceId: string | null }> {
    const { claimed } = CLAIM_FAMILIES[family];
    const out: Array<{ mediaId: string; spaceId: string | null }> = [];
    for (const [mediaId, entry] of Object.entries(this.meta.items)) {
      if (!entry.purgedAt && claimed.has(entry.retentionClass ?? '')) {
        out.push({ mediaId, spaceId: entry.claimedFor ?? null });
      }
    }
    return out;
  }

  /**
   * Ends the lives of expired, deleted or moderated CanaReels' blobs, each on its OWNER's say-so.
   *
   * THE ALLOWLIST IS OWNERSHIP: an object is touched only when its entry's `ownerId` equals the
   * `ownerId` the caller names, and it is neither a public asset nor an `association` document. A
   * comment's media on a reel is deleted too - under the commenter's id, which is how the worker
   * names it - so a blob a member merely cited cannot be taken by citing it. Not "class is
   * `reel`": a comment's media carries another class and must be reachable.
   *
   * THE REASON DECIDES WHAT ENDS (reels-in-chat 15.3/15.4). `moderation` purges the file and every
   * hold on it: a moderator's delete of the post erases the copies the take sent to conversations
   * too, which the owner accepted. `author` and `retention` release the `post` hold ALONE: a file a
   * conversation's chat hold still keeps is `released` (class `chat-reel`, swept at that hold's due
   * time) rather than deleted (D-postdelete); one with no live chat hold is deleted as before.
   *
   * One outcome per id, because the caller decides what a reel's row does next:
   * - `deleted` - removed now. Tombstoned `manual_delete` as before, or - for a file conversations
   *   held - `reel_moderated` / `reel_expired`, which every later reader is answered `410` to;
   * - `released` - the post's hold is gone, the file stays for the chats. SUCCESS for the caller;
   * - `absent` - no entry, or already purged. SUCCESS: the object is gone as far as this service can
   *   tell, and a retry after a crash lands here - the idempotence the worker relies on;
   * - `refused` - an entry exists and is not the named owner's (or is protected). Terminal and
   *   logged: it is a forged reference, and leaving the object is the point;
   * - `failed` - the store refused or threw. The ONLY outcome that should keep a reel's row.
   *
   * Per id, a `try`: one object the store will not delete never blocks the rest.
   *
   * NO REASON is an OLDER social-service (legacy-compatibility, removed once both estates run
   * RC-14): every deploy runs this build beside the previous social-service for a while, and it
   * names none. It gets exactly the old behaviour - delete - for a file no LIVE chat hold keeps; a
   * file a live chat hold keeps has its post hold released and is answered `refused`, so the chats
   * keep it and the sweep still takes it at that hold's due time - that caller cannot say whether
   * it is a moderator (purge) or the post's end, and the safe reading is the release. Each such
   * call is logged as the old caller.
   */
  async purgeReels(
    items: Array<{ mediaId: string; ownerId: string }>,
    reason: ReelPurgeReason | undefined,
    now = Date.now()
  ): Promise<Record<string, ReelPurgeOutcome>> {
    const label = reason ?? 'no reason: an older social-service';
    if (!reason) {
      this.logger.warn(
        `Reel purge of ${items.length} id(s) with NO reason - an older social-service; files a chat holds are refused`
      );
    }
    // A Map, not an object: `mediaId` is caller-supplied and may be refused precisely because it is
    // not a UUID, so it must never be a property name.
    const results = new Map<string, ReelPurgeOutcome>();

    for (const { mediaId, ownerId } of items) {
      if (!UUID_REGEX.test(mediaId)) {
        results.set(mediaId, 'refused');
        continue;
      }
      // The judgement and its write (a released hold, or the tombstone) are ONE section: anything
      // arriving while the store's delete is awaited meets the tombstone and refuses.
      const step = await this.meta.section(() =>
        this.judgeReelPurge(mediaId, ownerId, reason, label, now)
      );
      if ('outcome' in step) {
        results.set(mediaId, step.outcome);
        continue;
      }
      if (
        !(await this.deleteOrRestore(mediaId, step.entry, step.tombstone, `Reel purge (${label})`))
      ) {
        results.set(mediaId, 'failed');
        continue;
      }
      results.set(mediaId, 'deleted');
      if (step.chatHeld) {
        this.logger.log(
          `Reel purge (${label}) deleted ${mediaId}, a file chats held (${step.tombstone.purgeReason})`
        );
      }
    }

    return Object.fromEntries(results);
  }

  /**
   * The synchronous half of {@link purgeReels} for one id, run in a section: an outcome already
   * known (the hold released, a refusal), or the tombstone placed - and the entry it replaced, for
   * the restore a failed delete owes.
   */
  private judgeReelPurge(
    mediaId: string,
    ownerId: string,
    reason: ReelPurgeReason | undefined,
    label: string,
    now: number
  ):
    | { outcome: ReelPurgeOutcome }
    | { entry: MediaMetaEntry; tombstone: MediaMetaEntry; chatHeld: boolean } {
    const entry = this.meta.items[mediaId];
    if (!entry || entry.purgedAt) return { outcome: 'absent' };
    if (
      !ownerId ||
      entry.ownerId !== ownerId ||
      this.isPublicAssetEntry(entry) ||
      entry.retentionClass === 'association' ||
      isServerReadOnly(entry)
    ) {
      this.logger.warn(
        `Reel purge (${label}) refused for ${mediaId}: not owned by ${ownerId || '(none)'}, or protected`
      );
      return { outcome: 'refused' };
    }
    const chat = holdsOf(entry)?.chat ?? null;
    const liveChat = liveChatHold(entry, now);
    if (!reason && liveChat) {
      // The old caller drops its post row on ANY answer it does not retry, so whatever is not
      // written here is never written: the post hold is RELEASED (the file is left to its chat
      // hold, which the sweep honours - a `post` hold left behind would be kept for ever). The
      // answer stays `refused`: an older reel worker counts outcomes by name, and `released` is
      // a name it does not know.
      if (holdsOf(entry)?.post) {
        this.meta.putItem(mediaId, withHolds(entry, { post: false, chat: liveChat }));
      }
      this.logger.warn(
        `Reel purge (${label}) of ${mediaId}: a live chat holds it until ${new Date(liveChat.dueAt).toISOString()} - ` +
          `post hold released, file kept; answered refused, the one outcome an older caller reads as "not deleted"`
      );
      return { outcome: 'refused' };
    }
    if (reason !== 'moderation' && chat && chat.dueAt >= now) {
      // The post's end is a statement about the FEED (D-postdelete): the chats keep their file.
      this.meta.putItem(mediaId, withHolds(entry, { post: false, chat }));
      this.logger.log(
        `Reel purge (${label}) of ${mediaId}: post hold released, kept by a chat hold until ${new Date(chat.dueAt).toISOString()}`
      );
      return { outcome: 'released' };
    }
    // A file conversations held reads `410` everywhere, so their tiles draw the tombstone (15.4);
    // one no conversation ever held keeps the reel purge's old `manual_delete`. Each end is named
    // for what ended it: a moderator, its AUTHOR (a post the member deleted, never "expired" -
    // review of #4055), or time.
    const purgeReason: PurgeReason = !chat
      ? 'manual_delete'
      : reason === 'moderation'
        ? 'reel_moderated'
        : reason === 'author'
          ? 'reel_deleted'
          : 'reel_expired';
    return {
      entry,
      tombstone: this.placeTombstone(mediaId, entry, now, purgeReason),
      chatHeld: !!chat,
    };
  }

  /**
   * A salon MODERATOR's purge of a reel file a message of their salon names (reels-in-chat 15.4,
   * `POST /media/internal/chat-reel-purge`). social-service has already checked the two facts it
   * owns - the caller moderates the salon of that row, and the row declares this `mediaId` - and
   * names the row's PROVEN author as `ownerId`. This service checks the two it owns:
   *
   * - the entry's recorded uploader IS that author (a row declaring another member's id is refused:
   *   a lying author can only offer up a file of their own);
   * - the file carries a `chat` hold - it was sent in a conversation. A feed reel nobody sent, a
   *   photo, a document, an unclassified blob is refused, whatever the row declared.
   *
   * Allowed, it ends EVERY hold at once: the file is deleted, tombstoned `reel_moderated`, and every
   * later reader - the salon, the DMs and groups it was also sent to, the feed - is answered `410`.
   *
   * Outcomes per id as {@link purgeReels}: `deleted`, `absent` (success: a retry, or already gone),
   * `refused` (terminal, logged), `failed` (the store refused; the entry is kept for a retry).
   */
  async purgeChatReels(
    items: Array<{ mediaId: string; ownerId: string }>,
    now = Date.now()
  ): Promise<Record<string, ReelPurgeOutcome>> {
    const results = new Map<string, ReelPurgeOutcome>();
    for (const { mediaId, ownerId } of items) {
      if (!UUID_REGEX.test(mediaId)) {
        results.set(mediaId, 'refused');
        this.logger.warn(`Chat-reel purge refused: ${JSON.stringify(mediaId)} is not a media id`);
        continue;
      }
      const step = await this.meta.section(
        ():
          | { outcome: ReelPurgeOutcome }
          | { entry: MediaMetaEntry; tombstone: MediaMetaEntry } => {
          const entry = this.meta.items[mediaId];
          if (!entry || entry.purgedAt) return { outcome: 'absent' };
          const ownedByAuthor = !!ownerId && entry.ownerId === ownerId;
          if (!ownedByAuthor || !liveChatHold(entry, now)) {
            this.logger.warn(
              `Chat-reel purge refused for ${mediaId}: class ${entry.retentionClass ?? 'none'}, ` +
                `${ownedByAuthor ? 'no live chat hold' : 'not uploaded by the row author'} - left in place`
            );
            return { outcome: 'refused' };
          }
          return { entry, tombstone: this.placeTombstone(mediaId, entry, now, 'reel_moderated') };
        }
      );
      if ('outcome' in step) {
        results.set(mediaId, step.outcome);
        continue;
      }
      if (!(await this.deleteOrRestore(mediaId, step.entry, step.tombstone, 'Chat-reel purge'))) {
        results.set(mediaId, 'failed');
        continue;
      }
      results.set(mediaId, 'deleted');
      this.logger.log(`Chat-reel purge deleted ${mediaId} (moderation, every hold ended)`);
    }
    return Object.fromEntries(results);
  }

  /**
   * Deletes the files of forms' FILE questions whose retention has run out, for social-service's
   * form-file purge.
   *
   * THE ALLOWLIST IS TWO FACTS, both required: the entry's class is `form-file` AND its `ownerId` is
   * the uploader the caller names. Anything else - a chat photo, a reel, a vault document, a public
   * logo, somebody else's file - is `refused` and left in place, whatever id the caller sends: an id
   * found in an answer is not a licence to delete what it names.
   *
   * Outcomes, one per id, read by the caller exactly as a reel's are:
   * - `deleted` - removed now, tombstoned `retention_expired` (a later read answers `410`);
   * - `absent` - no entry, or already purged: SUCCESS, which is what makes a rerun after a crash safe;
   * - `refused` - not a form file of that uploader: terminal, logged;
   * - `failed` - the store refused or threw: the caller keeps its row and retries.
   *
   * A `try` per id, and one log line per file deleted and per failure.
   */
  async purgeFormFiles(
    items: Array<{ mediaId: string; ownerId: string }>
  ): Promise<Record<string, FormFilePurgeOutcome>> {
    const results = new Map<string, FormFilePurgeOutcome>();

    for (const { mediaId, ownerId } of items) {
      if (!UUID_REGEX.test(mediaId)) {
        results.set(mediaId, 'refused');
        this.logger.warn(`Form-file purge refused: ${JSON.stringify(mediaId)} is not a media id`);
        continue;
      }
      const entry = await this.meta.section(() => this.meta.items[mediaId]);
      if (!entry || entry.purgedAt) {
        results.set(mediaId, 'absent');
        continue;
      }
      if (!isServerReadOnly(entry) || !ownerId || entry.ownerId !== ownerId) {
        results.set(mediaId, 'refused');
        this.logger.warn(
          `Form-file purge refused for ${mediaId}: class ${entry.retentionClass ?? 'none'}, not a form file of ${ownerId || '(none)'} - left in place`
        );
        continue;
      }
      try {
        await this.storage.delete(mediaId);
      } catch (err) {
        results.set(mediaId, 'failed');
        this.logger.warn(
          `Form-file purge could not delete ${mediaId}: ${err instanceof Error ? err.message : String(err)}`
        );
        continue;
      }
      await this.meta.section(() => {
        // A tombstone written meanwhile keeps its own date and reason.
        const current = this.meta.items[mediaId];
        if (current?.purgedAt) return;
        this.meta.putItem(
          mediaId,
          tombstoneOf(current ?? entry, Date.now(), 'retention_expired', this.tombstoneDays())
        );
      });
      results.set(mediaId, 'deleted');
      this.logger.log(`Form-file purge deleted ${mediaId} (uploaded by ${ownerId})`);
    }

    return Object.fromEntries(results);
  }

  /**
   * The SENDER takes back a reel they sent in conversations: RELEASES their `chat` hold.
   *
   * Allowed here and refused for ordinary media ({@link remove} is service-to-service) because no
   * other PERSON's message cites the file: a reel message cannot be forwarded, and when one take
   * reaches several conversations (D-oneblob) every citation is the sender's own fan-out
   * (reels-in-chat 15.7). THE ALLOWLIST IS TWO FACTS, both required: the object carries a `chat`
   * hold AND its `ownerId` is the caller. Anything else is `refused`, so this route cannot be aimed
   * at a feed photo, a feed reel nobody sent, a vault document or somebody else's reel.
   *
   * - `deleted` - the chat hold was the last: removed now, tombstoned `reel_deleted` (`410` next);
   * - `released` - the take was also published: the post keeps the file (D-postdelete's mirror),
   *   which loses its chat hold and is `reel` alone again;
   * - `absent` - no entry, already purged, or a file whose chat hold this sender already released:
   *   SUCCESS, so a retry after a lost answer lands here;
   * - `refused` - an entry exists and is not the caller's held reel;
   * - `failed` - the store refused or threw; the entry is kept so the delete can be retried.
   */
  async removeChatReel(mediaId: string, ownerId: string): Promise<ChatReelRemoveOutcome> {
    if (!UUID_REGEX.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId');
    }
    const step = await this.meta.section(
      ():
        | { outcome: ChatReelRemoveOutcome }
        | { entry: MediaMetaEntry; tombstone: MediaMetaEntry } => {
        const entry = this.meta.items[mediaId];
        if (!entry || entry.purgedAt) return { outcome: 'absent' };
        const owned = !!ownerId && entry.ownerId === ownerId;
        const holds = holdsOf(entry);
        // A WRITTEN hold set with no chat hold left is a release already done - a repeat, answered as
        // one. Only a written set can say so: a plain `reel` was never sent and stays refused.
        if (owned && entry.holds && !entry.holds.chat) {
          this.logger.log(`Chat-reel ${mediaId}: chat hold already released - nothing to do`);
          return { outcome: 'absent' };
        }
        if (!owned || !holds?.chat) {
          this.logger.warn(
            `Chat-reel delete refused for ${mediaId}: not a held reel owned by ${ownerId || '(none)'}`
          );
          return { outcome: 'refused' };
        }
        if (holds.post) {
          this.meta.putItem(mediaId, withHolds(entry, { post: true, chat: null }));
          this.logger.log(
            `Chat-reel ${mediaId}: chat hold released by its sender, the post keeps it`
          );
          return { outcome: 'released' };
        }
        return {
          entry,
          tombstone: this.placeTombstone(mediaId, entry, Date.now(), 'reel_deleted'),
        };
      }
    );
    if ('outcome' in step) return step.outcome;
    if (!(await this.deleteOrRestore(mediaId, step.entry, step.tombstone, 'Chat-reel delete'))) {
      return 'failed';
    }
    this.logger.log(`Chat-reel ${mediaId} deleted by its sender`);
    return 'deleted';
  }

  /**
   * The first half of deleting a JUDGED reel file: the tombstone, written in the SAME section as the
   * judgement, before the store's delete is awaited - the sweep's rule ({@link expireInSection}).
   * Judging, awaiting, then writing the tombstone from the stale entry let a hold or a claim placed
   * during the await be overwritten: a take told `held` whose recipients then read `410`, or a post
   * saved on a file deleted under it. Now anything arriving during the await - on this replica or
   * another - meets the tombstone and refuses.
   *
   * @returns the tombstone AS STORED: {@link deleteOrRestore} compares its `purgedAt` and reason
   */
  private placeTombstone(
    mediaId: string,
    entry: MediaMetaEntry,
    now: number,
    purgeReason: PurgeReason
  ): MediaMetaEntry {
    this.meta.putItem(mediaId, tombstoneOf(entry, now, purgeReason, this.tombstoneDays()));
    return this.meta.items[mediaId];
  }

  /**
   * The second half: the store's delete. A FAILED DELETE PUTS THE ENTRY BACK if the slot still holds
   * THIS tombstone - compared by VALUE (its `purgedAt` and `purgeReason`), never by object identity:
   * a section whose COMMIT answer was lost reads its own row back as a new object, and must still
   * recognise it, while a tombstone any other writer placed carries its own time or reason - unlike
   * the sweep: these purges answer `failed` so their caller RETRIES, and a retry that met the
   * tombstone would read `absent` and drop the only record of the file - stranding it.
   *
   * The restore is a section of its own, so a process that dies between the failed delete and that
   * section leaves the committed tombstone - which strands the object exactly as the sweep's failed
   * delete does ({@link expireInSection}).
   *
   * @returns true when the object is gone; false (logged) when the store refused.
   */
  private async deleteOrRestore(
    mediaId: string,
    entry: MediaMetaEntry,
    tombstone: MediaMetaEntry,
    label: string
  ): Promise<boolean> {
    try {
      await this.storage.delete(mediaId);
      return true;
    } catch (err) {
      const restored = await this.meta.section(() => {
        const current = this.meta.items[mediaId];
        if (
          !current ||
          current.purgedAt !== tombstone.purgedAt ||
          current.purgeReason !== tombstone.purgeReason
        ) {
          return false;
        }
        this.meta.putItem(mediaId, entry);
        return true;
      });
      this.logger.warn(
        `${label} could not delete ${mediaId} - ${restored ? 'entry restored for a retry' : 'the entry changed meanwhile, left as it is'}: ${err instanceof Error ? err.message : String(err)}`
      );
      return false;
    }
  }

  /**
   * The take puts its CHAT HOLD on its file before its first send (reels-in-chat 15.2/15.3) -
   * `POST /media/chat-reel/:id/hold`. OWNER-ONLY and IDEMPOTENT.
   *
   * Placed on the caller's own reel file only: a `chat-reel` upload (already held by its class: the
   * hold is written down with its upload's due time, nothing charged twice), a `reel-pending` (the
   * publish step's upload the take adopted, 15.5) or a `reel` (that upload already claimed by the
   * post). The hold lasts {@link CHAT_REEL_RETENTION_MS} from NOW, and is charged against the daily
   * `chat-reel` budget ONCE, here, with the file's size (429 past it) - whatever the number of sends.
   *
   * THE ROLLBACK HAZARD IS WHY THE CLASS MOVES (15.3): a `reel-pending` the take holds becomes
   * `chat-reel`, so even a build older than the holds sweeps it 30 days after its upload rather than
   * at 24 h. A `reel-pending` already past its window is `gone`: the sweep may be deleting it now,
   * and the take uploads its own file.
   *
   * - `held` - the hold exists, with its due time (an existing one is answered unchanged);
   * - `absent` - no such object; `gone` - purged, or past its window;
   * - `refused` - not the caller's, or not a reel file.
   */
  async holdForChat(mediaId: string, ownerId: string, now = Date.now()): Promise<ChatHoldOutcome> {
    if (!UUID_REGEX.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId');
    }
    const judged = await this.meta.section(() => this.judgeChatHold(mediaId, ownerId, now));
    if (judged.status === 'answered') return judged.outcome;

    // The window IN FORCE now (the admin setting), fixed on the hold: read before the size, so an
    // unreadable duration refuses the hold before anything is charged.
    const chatWindowMs = chatReelWindowMs(this.readRetention());
    // The budget needs the file's size, which the index holds for a `chat-reel` upload only.
    let size: number | null;
    try {
      size = await this.storage.size(mediaId);
    } catch (err) {
      this.logger.warn(
        `Chat hold on ${mediaId}: the store could not size it - ${err instanceof Error ? err.message : String(err)}`
      );
      throw new InternalServerErrorException('The reel could not be held. Try again.');
    }
    if (size === null) {
      this.logger.error(`Chat hold on ${mediaId}: the index has a live entry, the store no object`);
      return { status: 'absent' };
    }

    // Judged AGAIN after the await, from the index as it is now: a concurrent hold, a claim, a sweep
    // or a purge may have changed the entry meanwhile. The check, the charge and the write share one
    // section, as the upload budget's do.
    const dueAt = now + chatWindowMs;
    const placed = await this.meta.section((): ChatHoldOutcome | MediaMetaEntry => {
      const again = this.judgeChatHold(mediaId, ownerId, now);
      if (again.status === 'answered') return again.outcome;
      const entry = again.entry;
      const release = this.reserveChatReelBudget('chat-reel', ownerId, size);
      try {
        this.meta.putItem(
          mediaId,
          withHolds(
            { ...entry, size },
            { post: holdsOf(entry)?.post ?? false, chat: { heldAt: now, dueAt } }
          )
        );
      } finally {
        release();
      }
      return this.meta.items[mediaId];
    }, LEDGER);
    if ('status' in placed) return placed;
    this.logger.log(
      `Chat hold on ${mediaId} by its owner: ${size} bytes charged, due ${new Date(dueAt).toISOString()}, class ${placed.retentionClass}`
    );
    return { status: 'held', dueAt };
  }

  /**
   * The synchronous half of {@link holdForChat}, run in a section: an outcome when the answer is
   * already known (an existing hold included, written down if it was only implied by the class), or
   * the entry a new hold is to be placed on.
   */
  private judgeChatHold(
    mediaId: string,
    ownerId: string,
    now: number
  ):
    | { status: 'answered'; outcome: ChatHoldOutcome }
    | { status: 'to-place'; entry: MediaMetaEntry } {
    const entry = this.meta.items[mediaId];
    if (!entry) return { status: 'answered', outcome: { status: 'absent' } };
    if (entry.purgedAt) return { status: 'answered', outcome: { status: 'gone' } };
    if (
      !ownerId ||
      entry.ownerId !== ownerId ||
      this.isPublicAssetEntry(entry) ||
      !CHAT_HOLDABLE_CLASSES.has(entry.retentionClass ?? '')
    ) {
      this.logger.warn(
        `Chat hold refused on ${mediaId}: class ${entry.retentionClass ?? 'none'}, ${entry.ownerId === ownerId ? 'not a reel file' : `not owned by ${ownerId || '(none)'}`}`
      );
      return { status: 'answered', outcome: { status: 'refused' } };
    }
    const holds = holdsOf(entry);
    if (holds?.chat && holds.chat.dueAt < now && !holds.post) {
      this.logger.warn(`Chat hold refused on ${mediaId}: its chat hold lapsed, the sweep takes it`);
      return { status: 'answered', outcome: { status: 'gone' } };
    }
    // A lapsed chat hold under a LIVE post keeps nothing: the published reel is held again, below.
    if (holds?.chat && holds.chat.dueAt >= now) {
      // A `chat-reel` upload: its class already held it, from its upload. Written down unchanged.
      if (!entry.holds) this.meta.putItem(mediaId, withHolds(entry, holds));
      this.logger.debug(
        `Chat hold on ${mediaId}: already held until ${holds.chat.dueAt} - unchanged`
      );
      return { status: 'answered', outcome: { status: 'held', dueAt: holds.chat.dueAt } };
    }
    if (entry.retentionClass === 'reel-pending' && this.isDue(entry, now)) {
      this.logger.warn(`Chat hold refused on ${mediaId}: a pending upload past its window`);
      return { status: 'answered', outcome: { status: 'gone' } };
    }
    return { status: 'to-place', entry };
  }

  /**
   * Refuses (429) an upload that would take a member past the daily `chat-reel` budget, and RESERVES
   * the bytes in the same synchronous run, returning the function that gives them back. Reads the
   * index and the upload ledger, so it runs inside a section; the reservation is a ledger row written
   * by that section, so a replica beside it reads it in its next section and both judge one budget
   * (slice 2 of the move to Postgres).
   *
   * WHY A RESERVATION. The check used to be followed by an `await` (the store write) before the
   * entry was registered, so N concurrent uploads all read the same `used` and all passed: the cap
   * was per-request, not per-member. Here the check and the reservation share one tick, and the sum
   * counts live entries of the last 24 hours PLUS what is reserved and not yet registered. The
   * caller releases in a `finally`, in the same run that registers the entry, so a failed store write
   * rolls the reservation back and a successful one is never counted twice or not at all.
   *
   * Only a `chat-reel` is metered; any other class returns a no-op. A `chat-reel` with NO owner is an
   * error, not a free pass: the controller always has one (the JWT), so its absence is a caller bug
   * that would otherwise bypass the cap silently.
   */
  private reserveChatReelBudget(
    retentionClass: RetentionClass | undefined,
    ownerId: string | undefined,
    incomingBytes: number,
    sessionId: string | null = null
  ): () => void {
    if (retentionClass !== 'chat-reel') return () => {};
    if (!ownerId) {
      this.logger.error(
        'Chat-reel upload without an owner: the daily budget cannot be applied, refusing'
      );
      throw new InternalServerErrorException('A chat-reel upload needs an authenticated owner');
    }
    const ownerKey = erasedOwnerKey(ownerId);
    const since = Date.now() - DAY_MS;
    let used = reservedBytes(this.meta.ledgerRows('chat-reel', ownerKey));
    for (const entry of Object.values(this.meta.items)) {
      if (entry.purgedAt || entry.ownerId !== ownerId) continue;
      // Charged where the chat hold was placed: at the upload of a `chat-reel`, or when a take put
      // its hold on the publish step's file (15.2: ONCE per take, whatever its number of targets).
      const chat = holdsOf(entry)?.chat;
      if (chat && chat.heldAt >= since) used += entry.size ?? 0;
    }
    if (used + incomingBytes > CHAT_REEL_DAILY_BYTES) {
      this.logger.warn(
        `Chat-reel upload refused for ${ownerId}: ${used} bytes already today or in flight, ${incomingBytes} more over the ${CHAT_REEL_DAILY_BYTES} cap`
      );
      // THE CODE IS THE DISCRIMINATOR (RC-13): this 429 is an ANSWER - the member is over today's
      // budget, and the client fails the take for good instead of retrying it all day. Every other
      // 429 of this service (open-session limits, a full staging area) carries no code and stays
      // transient. Never the message: the client reads `code` only.
      throw new HttpException(
        {
          statusCode: HttpStatus.TOO_MANY_REQUESTS,
          message: 'Daily chat-reel upload budget reached. Try again tomorrow.',
          code: CHAT_REEL_OVER_BUDGET,
        },
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    const reservation = this.meta.reserve('chat-reel', ownerKey, incomingBytes, null, sessionId);
    return () => reservation.release();
  }

  /**
   * The member's daily bound, for every upload of any class: refuses (422,
   * {@link MEMBER_UPLOAD_OVER_BUDGET}) the bytes that would take `ownerId` past
   * {@link MEMBER_DAILY_UPLOAD_BYTES} in a rolling 24 hours, and RESERVES them in the same
   * synchronous run, exactly as {@link reserveChatReelBudget} does and for the same reason.
   *
   * The sum is read from the index: every entry of the member created in the window carries the
   * size its upload registered ({@link setAccess}). An entry stored before sizes were recorded for
   * every class counts for nothing, so the bound is complete one day after it ships.
   *
   * OUTSIDE THE BOUND, ON PURPOSE: what a member does not upload through these routes. A public
   * asset has no owner; a form's file (`internal/form-file`) and a live's segments
   * (`internal/live`) arrive server-to-server, each under its own cap ({@link FORM_FILE_MAX_BYTES},
   * `LIVE_SEGMENT_MAX_BYTES`), and reserve nothing here.
   */
  private reserveMemberUploadBudget(
    ownerId: string | undefined,
    incomingBytes: number,
    sessionId: string | null
  ): () => void {
    if (!ownerId) return () => {};
    const ownerKey = erasedOwnerKey(ownerId);
    const since = Date.now() - DAY_MS;
    let used = reservedBytes(this.meta.ledgerRows('member-upload', ownerKey));
    let uploads = 0;
    for (const entry of Object.values(this.meta.items)) {
      // A tombstone is no upload of the day (a time-purge one keeps its owner: `tombstoneOf`).
      if (entry.purgedAt || entry.ownerId !== ownerId || entry.createdAt < since) continue;
      uploads += 1;
      used += entry.size ?? 0;
    }
    if (used + incomingBytes > MEMBER_DAILY_UPLOAD_BYTES) {
      // One line per refusal, with the member's day in it: the rate of this line over a week is
      // what says whether the bound is right.
      this.logger.warn(
        `[MEMBER_UPLOAD_BUDGET] upload refused for ${ownerId}: ${uploads} uploads and ${used} bytes in the last 24 hours or in flight, ${incomingBytes} more over the ${MEMBER_DAILY_UPLOAD_BYTES} cap`
      );
      // The code is the discriminator, never the message (see the chat-reel refusal below).
      throw new HttpException(
        {
          statusCode: HttpStatus.UNPROCESSABLE_ENTITY,
          message: 'Daily upload limit reached. Try again tomorrow.',
          code: MEMBER_UPLOAD_OVER_BUDGET,
        },
        HttpStatus.UNPROCESSABLE_ENTITY
      );
    }
    const reservation = this.meta.reserve(
      'member-upload',
      ownerKey,
      incomingBytes,
      null,
      sessionId
    );
    return () => reservation.release();
  }

  /**
   * Both budgets of NEW bytes, in one synchronous run: the member's daily bound, then the
   * `chat-reel` budget. A refusal by the second gives the first one's reservation back before it
   * is thrown, so a refused upload reserves nothing. (A chat hold placed on a file already stored
   * brings no new bytes and charges {@link reserveChatReelBudget} alone.)
   *
   * @returns the function that releases both reservations
   */
  private reserveUploadBudgets(
    retentionClass: RetentionClass | undefined,
    ownerId: string | undefined,
    incomingBytes: number,
    sessionId: string | null = null
  ): () => void {
    const releaseMember = this.reserveMemberUploadBudget(ownerId, incomingBytes, sessionId);
    let releaseChatReel: () => void;
    try {
      releaseChatReel = this.reserveChatReelBudget(
        retentionClass,
        ownerId,
        incomingBytes,
        sessionId
      );
    } catch (err) {
      releaseMember();
      throw err;
    }
    return () => {
      releaseChatReel();
      releaseMember();
    };
  }

  /**
   * The daily budgets for the session routes, which reserve ONCE at init. Same machinery as
   * {@link upload}; see {@link reserveUploadBudgets}. The rows are the SESSION's (`sessionId`, slice
   * 3): they live while the session is open, whichever replica serves it, and the ledger section
   * that next reads them deletes them once the session is gone or completed - so nothing here
   * returns a release, and no restart has to put a reservation back.
   *
   * `replace` makes the reservation REPLACE whatever the session already holds, in the same ledger
   * section: a legacy chunk session budgeted at its `complete` is reserved again by every retry,
   * and by the takeover of a `complete` whose boot died after reserving - so a member near the cap
   * is never refused by their own earlier row.
   */
  async reserveUploadBudget(
    retentionClass: RetentionClass | undefined,
    ownerId: string,
    bytes: number,
    sessionId: string,
    replace = false
  ): Promise<void> {
    await this.meta.section(() => {
      if (replace) {
        const dropped = this.meta.releaseSessionReservations(sessionId);
        this.logger.debug(
          `upload session ${sessionId}: ${dropped} earlier reservation row(s) replaced`
        );
      }
      this.reserveUploadBudgets(retentionClass, ownerId, bytes, sessionId);
    }, LEDGER);
  }

  /**
   * Gives back every reservation a session holds, in one ledger section: a legacy chunk session's
   * `complete` that reserved its budget at assembly and then failed (the store refused, the member
   * was over a budget) leaves the session open for a retry, which reserves again.
   */
  async releaseSessionBudget(sessionId: string): Promise<void> {
    this.logger.debug(`upload session ${sessionId}: releasing its reservation row(s)`);
    await this.meta.section(() => {
      this.meta.releaseSessionReservations(sessionId);
    }, LEDGER);
  }

  /**
   * Registers an object a session upload has already stored. `onRegistered` runs in the SAME
   * section as the index entry, so the reservation hands over to it with no moment in which the
   * bytes count for neither (the invariant {@link reserveChatReelBudget} documents). A session
   * upload (`sessionId`) hands its own reservation rows over in that same section.
   */
  async registerUpload(
    mediaId: string,
    ownerId: string,
    retentionClass: RetentionClass | undefined,
    size: number,
    onRegistered: () => void,
    stamp: RetentionStamp | undefined,
    issuedAt: number | undefined,
    openedAt?: number,
    sessionId?: string
  ): Promise<void> {
    // An erased owner whose upload dates from before the erasure (the token's mint `issuedAt`, or
    // the session's opening `openedAt`): the stored object is deleted and OwnerErasedException
    // thrown, `onRegistered` not run - the session gives its reservation back when it is disposed.
    await this.registerUnlessErased(
      mediaId,
      ownerId,
      issuedAt,
      'upload session complete',
      () => {
        this.setAccess(mediaId, Date.now(), ownerId, retentionClass, size, stamp);
        // THE HANDOVER IS ONE TRANSACTION: the session's reservation rows go in the section that
        // writes the entry, so the bytes count once at every instant, even if the session's own
        // completion write then fails (review of #4509).
        if (sessionId) {
          const handed = this.meta.releaseSessionReservations(sessionId);
          this.logger.debug(
            `upload session ${sessionId}: ${handed} reservation row(s) handed over to ${mediaId}`
          );
        }
        onRegistered();
      },
      openedAt,
      { ledger: sessionId !== undefined }
    );
  }

  /**
   * THE UPLOADER TAKES BACK A POST MEDIA THAT NO POST WILL CITE: the app's publish queue, when the
   * member deletes a queued post whose files were already uploaded (frontend
   * `posts/publishQueue/`). An `archive` object is exempt from the idle sweep, so without this it
   * would stay for ever, cited by nothing.
   *
   * Narrow on purpose: the entry's recorded uploader is `ownerId` (none recorded: refused, never on
   * trust) and its class is `archive` (a post's media - never a reel, a chat file, a form file, a
   * poster or a public asset). Owner and class do NOT prove the object is uncited - an uploader's
   * `archive` objects include the media of posts already published, an association's among them,
   * which a former admin would otherwise strip. So it is reached only through
   * `internal/own-archive-delete`, from social-service's withdrawal, which checked that no live
   * post or comment cites the id (review of #3061).
   *
   * @returns `deleted`, `absent` (unknown or already purged: the same end state, so idempotent), or
   *          `refused` (not theirs, or not a post's media).
   */
  async removeOwnArchive(
    mediaId: string,
    ownerId: string
  ): Promise<'deleted' | 'absent' | 'refused'> {
    if (!UUID_REGEX.test(mediaId)) throw new BadRequestException('Invalid mediaId');
    const entry = await this.meta.section(() => this.meta.items[mediaId]);
    if (!entry || entry.purgedAt) {
      this.logger.log(`media ${mediaId}: withdrawal by its uploader - already gone`);
      return 'absent';
    }
    if (
      !entry.ownerId ||
      entry.ownerId !== ownerId ||
      entry.retentionClass !== 'archive' ||
      this.isPublicAssetEntry(entry)
    ) {
      // Name only the conditions that failed: a line that lists both sends its reader after the
      // wrong one.
      const why = [
        !entry.ownerId
          ? 'no uploader recorded'
          : entry.ownerId !== ownerId
            ? 'another uploader'
            : null,
        entry.retentionClass !== 'archive'
          ? `class ${entry.retentionClass ?? 'unclassified'}, not archive`
          : null,
        this.isPublicAssetEntry(entry) ? 'a public asset' : null,
      ].filter((reason): reason is string => reason !== null);
      this.logger.warn(`media ${mediaId}: withdrawal by ${ownerId} refused (${why.join('; ')})`);
      return 'refused';
    }
    await this.remove(mediaId);
    this.logger.log(`media ${mediaId}: withdrawn by its uploader, its post was never published`);
    return 'deleted';
  }

  async remove(mediaId: string): Promise<void> {
    // Validate mediaId is a UUID to prevent prototype pollution via property key injection.
    if (!UUID_REGEX.test(mediaId)) {
      throw new BadRequestException('Invalid mediaId');
    }
    // A form file is deleted by ONE path, its retention purge (`purgeFormFiles`, class AND owner),
    // or with its uploader's account. This generic delete takes any id a caller names, so it is
    // not one of those paths: an id copied from an answer must not reach the blob through it.
    if (isServerReadOnly(await this.meta.section(() => this.meta.items[mediaId]))) {
      this.logger.warn(`media ${mediaId}: generic delete of a form file refused`);
      throw new ForbiddenException('A form file is deleted by its retention purge only.');
    }
    await this.storage.delete(mediaId);
    const now = Date.now();
    const kept = await this.meta.section(() => {
      const current = this.meta.items[mediaId];
      // AN EXISTING TOMBSTONE KEEPS ITS OWN DATE AND REASON. Deleting the row that cites an object
      // the sweep already took is exactly what a member does after meeting the loss, and rewriting
      // the tombstone to `manual_delete` erased the only record that the sweep had been the cause -
      // which is how the vault document lost on production in 2026-09 first read as a deletion.
      if (current?.purgedAt) return current.purgeReason ?? 'unknown';
      this.meta.putItem(mediaId, tombstoneOf(current, now, 'manual_delete', this.tombstoneDays()));
      return null;
    });
    if (kept) {
      this.logger.log(
        `media ${mediaId}: delete asked of an object already purged (${kept}) - tombstone kept`
      );
    }
  }

  /**
   * Deletes every blob uploaded by a user. Called when the account itself is deleted.
   *
   * Only the UPLOADER's own objects: a message the user merely received belongs to whoever sent
   * it. Public assets and `association` documents are excluded - an association's logo and its
   * vault outlive the officer who uploaded them, and removing them would take them from everyone
   * else ({@link survivesAccountDeletion}).
   *
   * Deliberately NOT wired to message deletion: forwarding copies the reference, so one blob can
   * be cited by messages in conversations the deleter cannot see, and the server - holding only
   * ciphertext - can count no references. A deleted message's blob is left to the retention sweep.
   *
   * IDEMPOTENT, AND A FAILURE IS NOT A COMPLETION. core-service's erasure queue calls this until
   * it succeeds, so an object whose delete failed keeps its live entry (the retry finds it) and the
   * controller answers 503 while `failed > 0`. An object already purged is skipped.
   *
   * AND NOTHING IS REGISTERED FOR THE OWNER AFTERWARDS. The call records the erasure (a digest of the
   * id, `erasedOwners` in the index) before it reads the index; every path that registers an object
   * reads that record ({@link admitUploader}, {@link registerUnlessErased}) and refuses with
   * {@link OwnerErasedException}. Without it, an upload completed after the answer - with a token
   * still valid - wrote a live entry carrying the erased id, and one landing after core's final pass
   * was never erased.
   *
   * @param ownerId  User whose uploads are removed.
   * @returns What was deleted, and what could not be (and will be retried).
   */
  async removeAllOwnedBy(ownerId: string): Promise<{ deleted: number; failed: number }> {
    let deleted = 0;
    let failed = 0;

    // THE RECORD AND THE READ OF THE INDEX ARE ONE SECTION. From its commit on, every registration
    // for this owner is refused ({@link registerUnlessErased}), on this replica or another; one that
    // committed before is in the index this section reads. Each call writes the record again with
    // its own time - the final pass of core's queue, after every token expired, is the one the
    // window runs from - and the commit makes it durable before the route answers. The tombstones
    // lose the erased id and the objects that outlive the account lose their owner in that same
    // section; what is left to delete is listed, and each delete is awaited after it.
    const toDelete = await this.meta.section(() => {
      this.meta.putErasedOwner(erasedOwnerKey(ownerId), Date.now());
      return this.eraseEntriesInSection(
        (entry) => entry.ownerId === ownerId || entry.publicUploadedBy === ownerId
      );
    });

    const done = await this.deleteErasedObjects(toDelete);
    deleted += done.deleted;
    failed += done.failed;

    this.logger.log(
      `Account deletion for ${ownerId.slice(0, 8)}...: ${deleted} media deleted, ${failed} failed`
    );
    return { deleted, failed };
  }

  /**
   * AT BOOT, every erasure holds again: an entry naming an owner whose erased-owner record is at or
   * after the entry's creation is erased exactly as {@link removeAllOwnedBy} erases it (without
   * writing the record again, so its window is not moved). Nothing matches in the ordinary case. What
   * it catches: an attribution a roll-forward merge brought back (a rollback that never saw the
   * erasure rewrote an entry the erasure had re-attributed), and an erasure whose deletes failed and
   * left entries live. What it does NOT catch: an upload a rollback ACCEPTED on a token minted before
   * the erasure - that entry's `createdAt` is after `erasedAt`, and the build that wrote it kept no
   * token time (the window and what closes it: docs/wiki/services/media-service.md). Idempotent; a
   * failed delete is logged and left live, so the next boot - or the erasure queue's retry - finds it.
   */
  private async reapplyErasures(): Promise<void> {
    const toDelete = await this.meta.section(() => {
      const records = this.meta.erasedOwners;
      if (Object.keys(records).length === 0) return [];
      // One HMAC per distinct owner, not per entry.
      const erasedAtOf = new Map<string, number | undefined>();
      return this.eraseEntriesInSection((entry) => {
        const owner = entry.ownerId ?? entry.publicUploadedBy;
        if (!owner || owner === DELETED_OWNER) return false;
        if (!erasedAtOf.has(owner)) erasedAtOf.set(owner, records[erasedOwnerKey(owner)]);
        const erasedAt = erasedAtOf.get(owner);
        return erasedAt !== undefined && entry.createdAt <= erasedAt;
      });
    });
    if (toDelete.length === 0) return;
    this.logger.warn(
      `[ERASURE] boot re-erasure (reapplyErasures): ${toDelete.length} object(s) of erased owners found live at boot (an attribution a roll-forward merge brought back, or an erasure whose deletes failed) - erased again`
    );
    const { deleted, failed } = await this.deleteErasedObjects(toDelete);
    this.logger.log(
      `[ERASURE] boot re-erasure (reapplyErasures): ${deleted} deleted, ${failed} failed`
    );
  }

  /**
   * The erasure's index half, INSIDE a section: for each entry `matches` names, a tombstone loses its
   * owner, an object that outlives the account loses its attribution, and every other one is listed
   * for deletion (its tombstone written after the delete, {@link deleteErasedObjects}).
   */
  private eraseEntriesInSection(matches: (entry: MediaMetaEntry) => boolean): string[] {
    const owned: string[] = [];
    for (const [mediaId, entry] of Object.entries(this.meta.items)) {
      if (!matches(entry)) continue;
      if (entry.purgedAt) {
        // A time-purge tombstone keeps its uploader for the reel claim (`tombstoneOf`): the erased
        // account's id goes from it too.
        const anonymous: MediaMetaEntry = { ...entry };
        delete anonymous.ownerId;
        delete anonymous.publicUploadedBy;
        delete anonymous.retentionClass;
        this.meta.putItem(mediaId, anonymous);
        continue;
      }
      // `survivesAccountDeletion`, NOT "is not sweepable": a logo or a vault document outlives
      // the member who uploaded it, but an archived post photo is still that member's and must go
      // with the account. Exemption from the idle sweep is not exemption from erasure, and
      // conflating the two here would have made account deletion silently stop reaching the feed.
      if (this.survivesAccountDeletion(entry)) {
        // The object stays, the person does not: it is no longer attributable to the erased account.
        // A public image carries no `ownerId` (it would draw on a budget): only its uploader mark goes.
        const next: MediaMetaEntry = { ...entry };
        delete next.publicUploadedBy;
        if (entry.ownerId) next.ownerId = DELETED_OWNER;
        this.meta.putItem(mediaId, next);
        continue;
      }
      owned.push(mediaId);
    }
    return owned;
  }

  /** The erasure's store half: each object deleted, then tombstoned in a section of its own. */
  private async deleteErasedObjects(
    toDelete: string[]
  ): Promise<{ deleted: number; failed: number }> {
    let deleted = 0;
    let failed = 0;
    for (const mediaId of toDelete) {
      try {
        await this.storage.delete(mediaId);
        deleted += 1;
      } catch (err) {
        // Same stranding risk as the retention sweep: say so rather than losing the object.
        // NOT marked purged: the entry is what lets the erasure queue's retry find this object
        // again. Marking a failed delete as done is how an object used to be stranded for ever.
        failed += 1;
        this.logger.error(
          `Account deletion could not remove ${mediaId} - left for the erasure retry: ${
            err instanceof Error ? err.message : String(err)
          }`
        );
        continue;
      }
      await this.meta.section(() => {
        const current = this.meta.items[mediaId];
        // Already a tombstone (a sweep or a purge got there during the await): it keeps its own.
        if (!current || current.purgedAt) return;
        this.meta.putItem(
          mediaId,
          tombstoneOf(current, Date.now(), 'manual_delete', this.tombstoneDays())
        );
      });
    }
    return { deleted, failed };
  }

  /**
   * What the bucket holds, and why it is that size.
   *
   * A total answers "how much" and nothing else, so a bucket that grows looks identical whether
   * people are uploading more or the retention has stopped removing anything - two causes with
   * opposite fixes. Every field below exists to separate them, and each is derived from the object
   * listing crossed with the metadata index, so the panel adds no stored state and no timer of its
   * own: ask it twice a month apart and the weekly buckets ARE the slope.
   *
   * The four causes it can tell apart:
   *  - `recentBytesByWeek` climbing, everything else flat: people are uploading more.
   *  - `overdue*` above zero with `overdueOldestMs` past a sweep interval: the retention sweep is
   *    not doing its job. Below one interval it is simply the window between expiry and the sweep.
   *  - `untracked*`: objects with no metadata entry at all. The sweep only ever iterates the
   *    metadata, so these can never be seen again by it - measured at 7 objects on 2026-08-11.
   *  - `tombstoned*`: the metadata says purged and the object is still there, so a delete failed.
   *    They become `untracked` once the tombstone is trimmed at 90 days.
   *
   * `liveSegments` is the listing of the OTHER store, the live segments' (never backed up), handed in
   * by the caller that owns it; it feeds the `liveSegment*` line only.
   */
  async getStorageStats(liveSegments: StoredObject[]): Promise<MediaStorageStats> {
    const objects = await this.storage.listObjects();
    const now = Date.now();
    const retentionCutoff = now - RETENTION_MS;

    const stats: Omit<MediaStorageStats, 'observatory'> = {
      totalBytes: 0,
      objectCount: objects.length,
      uploadStagingCount: 0,
      uploadStagingBytes: 0,
      recentBytesByWeek: [0, 0, 0, 0],
      olderBytes: 0,
      undatedCount: 0,
      overdueCount: 0,
      overdueBytes: 0,
      overdueOldestMs: null,
      untrackedCount: 0,
      untrackedBytes: 0,
      tombstonedCount: 0,
      tombstonedBytes: 0,
      publicAssetCount: 0,
      publicAssetBytes: 0,
      archiveCount: 0,
      archiveBytes: 0,
      associationCount: 0,
      associationBytes: 0,
      reelCount: 0,
      reelBytes: 0,
      chatReelCount: 0,
      chatReelBytes: 0,
      chatReelOverdueCount: 0,
      chatReelOverdueBytes: 0,
      chatReelRetentionMs: CHAT_REEL_RETENTION_MS,
      sharedReelCount: 0,
      sharedReelBytes: 0,
      pendingReelCount: 0,
      pendingReelBytes: 0,
      pendingReelOverdueCount: 0,
      pendingReelOverdueBytes: 0,
      pendingReelTtlMs: PENDING_REEL_TTL_MS,
      formFileCount: 0,
      formFileBytes: 0,
      liveSegmentCount: liveSegments.length,
      liveSegmentBytes: liveSegments.reduce((sum, segment) => sum + segment.size, 0),
      posterCount: 0,
      posterBytes: 0,
      calendarSheetCount: 0,
      calendarSheetBytes: 0,
      unclassifiedCount: 0,
      unclassifiedBytes: 0,
      retentionMs: RETENTION_MS,
      sweepIntervalMs: this.sweepIntervalMs,
    };

    // One section for the whole listing: every object is judged against one state of the index.
    const observatory = new ObservatoryAccumulator();
    await this.meta.section(() =>
      this.tallyObjects(objects, stats, now, retentionCutoff, observatory)
    );
    return { ...stats, observatory: observatory.finish() };
  }

  /** The body of {@link getStorageStats}: reads the index, so it runs inside a section. */
  private tallyObjects(
    objects: StoredObject[],
    stats: Omit<MediaStorageStats, 'observatory'>,
    now: number,
    retentionCutoff: number,
    observatory: ObservatoryAccumulator
  ): void {
    for (const object of objects) {
      stats.totalBytes += object.size;

      if (object.lastModifiedMs === null) {
        stats.undatedCount += 1;
      } else {
        const week = Math.floor((now - object.lastModifiedMs) / WEEK_MS);
        if (week >= 0 && week < stats.recentBytesByWeek.length) {
          stats.recentBytesByWeek[week] += object.size;
        } else {
          stats.olderBytes += object.size;
        }
      }

      if (object.id.startsWith(UPLOAD_STAGING_PREFIX)) {
        stats.uploadStagingCount += 1;
        stats.uploadStagingBytes += object.size;
        continue;
      }
      const entry = this.meta.items[object.id];
      if (!entry) {
        stats.untrackedCount += 1;
        stats.untrackedBytes += object.size;
        continue;
      }
      if (entry.purgedAt) {
        stats.tombstonedCount += 1;
        stats.tombstonedBytes += object.size;
        continue;
      }
      // Every live, indexed object enters the observatory once, whichever class line it lands on.
      observatory.add({
        kind: kindOfClass(entry.retentionClass, this.isPublicAssetEntry(entry)),
        bytes: object.size,
        ownerId: entry.ownerId,
        createdAt: entry.createdAt,
        dueAt: this.dueAtOf(entry),
        now,
      });
      if (this.isPublicAssetEntry(entry)) {
        stats.publicAssetCount += 1;
        stats.publicAssetBytes += object.size;
        continue;
      }
      if (entry.retentionClass === 'archive') {
        stats.archiveCount += 1;
        stats.archiveBytes += object.size;
        continue;
      }
      if (entry.retentionClass === 'association') {
        stats.associationCount += 1;
        stats.associationBytes += object.size;
        continue;
      }
      if (entry.retentionClass === 'reel') {
        stats.reelCount += 1;
        stats.reelBytes += object.size;
        if (entry.holds?.chat && entry.holds.chat.dueAt >= now) {
          stats.sharedReelCount += 1;
          stats.sharedReelBytes += object.size;
        }
        continue;
      }
      if (entry.retentionClass === 'chat-reel') {
        stats.chatReelCount += 1;
        stats.chatReelBytes += object.size;
        // The SAME due-ness the sweep applies (`isDue`), so this is a verdict on the sweep.
        if (this.isDue(entry, now)) {
          stats.chatReelOverdueCount += 1;
          stats.chatReelOverdueBytes += object.size;
        }
        continue;
      }
      if (entry.retentionClass === 'form-file') {
        stats.formFileCount += 1;
        stats.formFileBytes += object.size;
        continue;
      }
      if (
        entry.retentionClass === 'poster-pending' ||
        POSTER_CLASSES.has(entry.retentionClass ?? '')
      ) {
        stats.posterCount += 1;
        stats.posterBytes += object.size;
        continue;
      }
      if (
        entry.retentionClass === CLAIM_FAMILIES['calendar-sheet'].pending ||
        CALENDAR_SHEET_CLASSES.has(entry.retentionClass ?? '')
      ) {
        stats.calendarSheetCount += 1;
        stats.calendarSheetBytes += object.size;
        continue;
      }
      if (entry.retentionClass === 'reel-pending') {
        stats.pendingReelCount += 1;
        stats.pendingReelBytes += object.size;
        if (this.isDue(entry, now)) {
          stats.pendingReelOverdueCount += 1;
          stats.pendingReelOverdueBytes += object.size;
        }
        continue;
      }
      // Deliberately the SAME predicate purgeExpiredMedia uses. Anything counted as overdue is
      // something the sweep was supposed to have taken, so the number is a verdict on the sweep,
      // not an estimate of it - which is only true while the two predicates stay identical.
      if (!this.isSweepable(entry)) {
        stats.unclassifiedCount += 1;
        stats.unclassifiedBytes += object.size;
        continue;
      }
      if (entry.lastAccessAt < retentionCutoff) {
        stats.overdueCount += 1;
        stats.overdueBytes += object.size;
        const age = now - entry.lastAccessAt;
        if (stats.overdueOldestMs === null || age > stats.overdueOldestMs) {
          stats.overdueOldestMs = age;
        }
      }
    }
  }

  /** Reads an object storage stream into a single buffer. */
  private async readStreamToBuffer(stream: Readable): Promise<Buffer> {
    const chunks: Buffer[] = [];
    for await (const chunk of stream as AsyncIterable<Buffer | string>) {
      chunks.push(typeof chunk === 'string' ? Buffer.from(chunk) : chunk);
    }
    return Buffer.concat(chunks);
  }

  /**
   * THE ALLOWLIST: true only for what the sweep may delete - `ephemeral` by idleness, `chat-reel`
   * and an unclaimed `reel-pending` by age ({@link isDue}). A claimed reel is `reel`, never here.
   * A file under written HOLDS ({@link MediaHolds}) is read from them: sweepable only when no post
   * holds it and a chat hold remains to lapse - so a `reel-pending` a take holds is not swept at 24 h.
   *
   * Everything else is kept - every other class, an unclassified entry, a public asset - so a new
   * surface that forgets to name its class costs storage rather than a member's file. That
   * direction is the whole point: until 2026-10-01 this was a list of EXEMPTIONS, and an
   * association's vault document, which no exemption named, was swept on production.
   *
   * The sweep and `getStorageStats` both call THIS and nothing else, so the overdue count stays a
   * verdict on the sweep rather than an estimate of it.
   */
  private isSweepable(entry: MediaMetaEntry | undefined): boolean {
    if (!entry) return false;
    // A file under WRITTEN holds is swept only when its post hold is gone and a chat hold remains
    // to lapse (reels-in-chat 15.3): never while a post keeps it, whatever its class says.
    if (entry.holds) {
      return !entry.holds.post && entry.holds.chat !== null && !this.isPublicAssetEntry(entry);
    }
    return (
      (entry.retentionClass === 'ephemeral' ||
        entry.retentionClass === 'chat-reel' ||
        entry.retentionClass === 'reel-pending' ||
        PENDING_CLAIM_CLASSES.has(entry.retentionClass ?? '')) &&
      !this.isPublicAssetEntry(entry)
    );
  }

  /**
   * Whether a sweepable entry's OWN clock has run out: an `ephemeral` object when nobody has read it
   * for {@link RETENTION_MS}, a `chat-reel` when {@link CHAT_REEL_RETENTION_MS} has passed since it
   * was UPLOADED (reading it moves nothing), a `reel-pending` when {@link PENDING_REEL_TTL_MS} has
   * passed since its upload with no post claiming it. One function, used by the sweep and by the stats'
   * `overdue` figures, so the number stays a verdict on the sweep and not an estimate of it.
   */
  private isDue(entry: MediaMetaEntry, now: number): boolean {
    const dueAt = this.dueAtOf(entry);
    return dueAt !== null && dueAt < now;
  }

  /**
   * WHEN the sweep takes a sweepable entry (ms), or `null` for one it never takes, `NaN` for one it would take but whose timestamps are missing. The ONE place a
   * class's clock is read: {@link isDue} compares it to now and the observatory's "what expires when"
   * buckets it, so the chart and the sweep cannot disagree.
   */
  private dueAtOf(entry: MediaMetaEntry): number | null {
    const dueAt = this.rawDueAtOf(entry);
    if (dueAt !== null && !Number.isFinite(dueAt)) {
      // An entry with no usable timestamp has no due time: NaN, which `isDue` reads as not due (as
      // it always did) and the observatory counts as "unknown" rather than as a far-off expiry.
      return Number.NaN;
    }
    return dueAt;
  }

  /** {@link dueAtOf} before the finiteness guard: the arithmetic of each class's clock. */
  private rawDueAtOf(entry: MediaMetaEntry): number | null {
    if (!this.isSweepable(entry)) return null;
    // A written chat hold carries its own due time, fixed when it was placed.
    if (entry.holds?.chat) return entry.holds.chat.dueAt;
    if (entry.retentionClass === 'chat-reel') return entry.createdAt + CHAT_REEL_RETENTION_MS;
    if (entry.retentionClass === 'reel-pending') return entry.createdAt + PENDING_REEL_TTL_MS;
    if (PENDING_CLAIM_CLASSES.has(entry.retentionClass ?? '')) {
      return entry.createdAt + POSTER_PENDING_TTL_MS;
    }
    return entry.lastAccessAt + (entry.idleRetentionMs ?? RETENTION_MS);
  }

  /**
   * True for objects that belong to something other than their uploader, so an account deletion
   * must not take them: public assets (a logo) and `association` vault documents.
   *
   * Deliberately NOT the inverse of {@link isSweepable}: an archived post photo is kept by the
   * sweep and still goes with its uploader's account.
   */
  private survivesAccountDeletion(entry: MediaMetaEntry): boolean {
    return (
      this.isPublicAssetEntry(entry) ||
      entry.retentionClass === 'association' ||
      entry.retentionClass === 'poster-association' ||
      CALENDAR_SHEET_CLASSES.has(entry.retentionClass ?? '')
    );
  }

  /** True for association logos and other plaintext images exempt from the retention sweep. */
  private isPublicAssetEntry(entry: MediaMetaEntry | undefined): boolean {
    if (!entry) return false;
    if (entry.publicAsset) return true;
    const ct = entry.contentType?.toLowerCase() ?? '';
    return ct.startsWith('image/');
  }

  /**
   * Marks legacy image rows as public (e.g. uploaded before `publicAsset` was persisted).
   * Prevents association logos from being deleted by the retention job. Run in a section at boot.
   *
   * @returns how many entries it marked
   */
  private backfillPublicAssetFlags(): number {
    let changed = 0;
    for (const [mediaId, entry] of Object.entries(this.meta.items)) {
      if (entry.purgedAt || entry.publicAsset) continue;
      if (!this.isLikelyPublicImageEntry(entry)) continue;
      this.meta.putItem(mediaId, { ...entry, publicAsset: true });
      changed += 1;
      this.logger.log(`Backfilled publicAsset flag for ${mediaId}`);
    }
    return changed;
  }

  private isLikelyPublicImageEntry(entry: MediaMetaEntry): boolean {
    const ct = entry.contentType?.toLowerCase() ?? '';
    return ct.startsWith('image/');
  }

  /**
   * Records an access, and the owner on the FIRST write only - `setAccess` also runs on every
   * download, where no uploader is in scope, so an ownerless call must never erase one. Writes the
   * index, so it runs inside a section.
   */
  private setAccess(
    mediaId: string,
    now: number,
    ownerId?: string,
    retentionClass?: RetentionClass,
    size?: number,
    stamp?: RetentionStamp
  ) {
    const current = this.meta.items[mediaId];
    this.meta.putItem(mediaId, {
      ...current,
      createdAt: current?.createdAt ?? now,
      lastAccessAt: now,
      ...(ownerId ? { ownerId } : {}),
      // Written by every upload (the daily bounds sum it); `download()` passes none.
      ...(size !== undefined ? { size } : {}),
      // Conditional for the same reason as ownerId: `download()` and `touch()` call this with
      // neither argument, and an unconditional spread would strip the class on every read.
      ...(retentionClass ? { retentionClass } : {}),
      // The window in force at the upload, written once: only an upload passes a stamp.
      ...(stamp?.idleRetentionMs !== undefined ? { idleRetentionMs: stamp.idleRetentionMs } : {}),
      ...(stamp?.chatHold ? { holds: { post: false, chat: stamp.chatHold } } : {}),
    });
  }

  /**
   * The retention durations in force, as HELD in memory (`mediaRetention`, read at boot and on each
   * notice - never a network call on the upload path); nothing held refuses with a 503. A method so
   * the specs can answer it without the holder.
   */
  readRetention(): MediaRetentionDays {
    return mediaRetention.require();
  }

  /**
   * The tombstone window in force, for the purge about to write one - or undefined when nothing is
   * held. NEVER {@link readRetention}: a purge runs in the sweep and in an erasure, which must not
   * fail for want of a setting; the tombstone is then written without a stamp and keeps the legacy
   * 90 days ({@link tombstoneExpiry}). That is a signal, logged at WARN, never a silent path.
   */
  tombstoneDays(): number | undefined {
    const held = mediaRetention.snapshot();
    if (held) {
      this.unheldTombstoneWarned = false;
      return held.values.mediaTombstoneDays;
    }
    // ONCE while nothing is held, never per tombstone: a sweep or an erasure writes many in a row, and the
    // outage itself is already accused by the holder.
    if (!this.unheldTombstoneWarned) {
      this.unheldTombstoneWarned = true;
      this.logger.warn(
        '[RETENTION] tombstones are written with no tombstone window held (the retention read has not succeeded): they keep the legacy 90 days; said once until a window is held'
      );
    }
    return undefined;
  }

  /** Whether the "no window held" WARN of {@link tombstoneDays} was already said since a window was last held. */
  private unheldTombstoneWarned = false;

  /**
   * What a NEW file of `retentionClass` is stamped with, from the durations in force now: an
   * `ephemeral` file its idle window, a `chat-reel` its chat hold (due one window after the upload).
   * Any other class is kept or deleted by something else, so nothing is read for it. Called before
   * the bytes are stored, so an unreadable duration refuses the upload with nothing kept.
   */
  retentionStampFor(retentionClass: RetentionClass | undefined): RetentionStamp {
    if (retentionClass !== 'ephemeral' && retentionClass !== 'chat-reel') return {};
    const retention = this.readRetention();
    if (retentionClass === 'ephemeral') {
      this.logger.debug(`[RETENTION] ephemeral stamp: idle window ${retention.idleFileDays} days`);
      return { idleRetentionMs: retention.idleFileDays * DAY_MS };
    }
    const now = Date.now();
    const windowMs = chatReelWindowMs(retention);
    this.logger.debug(`[RETENTION] chat-reel upload: due in ${msToDays(windowMs)} days`);
    return { chatHold: { heldAt: now, dueAt: now + windowMs } };
  }

  /**
   * The retention sweep: deletes every object whose own clock has run out ({@link isDue}).
   *
   * THE DECISION AND THE TOMBSTONE ARE ONE SYNCHRONOUS STEP, AND THE DELETE COMES AFTER. The entry
   * is re-read from the index on every iteration (a download or a claim may have replaced or
   * promoted it since the run began), judged, and tombstoned before the first `await`. It used to
   * be judged, then deleted (an await), then tombstoned FROM THE STALE ENTRY - so a claim landing
   * during that await promoted an overdue `reel-pending` to `reel`, the post was saved, and the
   * object was deleted under it anyway (review of #1744). Now a claim during the delete meets a
   * tombstone and refuses; a claim before the sweep reaches the entry takes it off the sweep.
   *
   * Every deletion is logged with its id, class and age, and the summary counts per class.
   *
   * SINGLE-FLIGHT: a caller arriving while a run is in flight shares it ({@link sweeping}), so boot
   * and the interval overlapping still delete at most {@link PURGE_MAX_PER_RUN} objects together.
   * Downloads do not call this at all - they judge their own entry ({@link judgeOwnEntry}).
   */
  private purgeExpiredMedia(): Promise<void> {
    if (this.sweeping) {
      this.logger.debug('Retention sweep already in flight - joining it');
      return this.sweeping;
    }
    this.sweeping = this.runSweep()
      .catch((err: unknown) => {
        // Every caller fires and forgets (boot, the interval): the failure is reported HERE, once,
        // and the next run starts from the index as it is - each section committed or rolled back.
        this.logger.error(
          `[SWEEP] the retention sweep failed and stopped: ${err instanceof Error ? err.message : String(err)}`
        );
      })
      .finally(() => {
        this.sweeping = undefined;
      });
    return this.sweeping;
  }

  /**
   * A read's ONE section: its own retention verdict (when THIS entry is due it is tombstoned exactly
   * as the sweep would, {@link expireInSection}, and its blob deleted after, so the caller answers
   * `410` without the whole index being swept first) and the entry as the read must judge it. A no-op
   * verdict for anything not due - every entry the sweep would keep, by the same {@link isDue}.
   */
  private async judgeOwnEntry(mediaId: string): Promise<MediaMetaEntry | undefined> {
    const now = Date.now();
    const { expired, entry } = await this.meta.section(() => ({
      expired: this.expireInSection(mediaId, now),
      entry: this.meta.items[mediaId],
    }));
    if (expired) {
      this.logger.debug(`media ${mediaId}: due at read time - expired before the sweep reached it`);
      await this.deleteExpired(mediaId);
    }
    return entry;
  }

  /**
   * Moves the access clock after a SERVED read. The bytes are already the member's, so a failure to
   * write the clock is an ERROR line, never a 500 over a good read. An entry the read found and that
   * is gone or tombstoned now (removed during the read, here or on another replica) is not re-created
   * or revived by it.
   */
  private async recordAccess(mediaId: string, judged: MediaMetaEntry | undefined): Promise<void> {
    try {
      await this.meta.section(() => {
        const current = this.meta.items[mediaId];
        if (judged && (!current || current.purgedAt)) return;
        if (!judged && !current) {
          // Once per id per process: a hot unindexed object is read many times.
          if (this.unindexedLogged.has(mediaId)) return;
          if (this.unindexedLogged.size >= UNINDEXED_LOGGED_MAX) this.unindexedLogged.clear();
          this.unindexedLogged.add(mediaId);
          // Never mint an index entry from a read: it would carry no class, no owner and no size,
          // so it could never be swept and never be told apart from a claimed object (register C6).
          this.logger.error(
            `[INDEX] media ${mediaId}: served from storage with NO index entry - not re-created (it would be unclassified); the index lost it or an upload never recorded it`
          );
          return;
        }
        this.setAccess(mediaId, Date.now());
      });
    } catch (err) {
      this.logger.error(
        `[INDEX] media ${mediaId}: served, but its access clock could not be written - its idle window runs from the previous read: ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /**
   * The judgement and the tombstone of the sweep, for ONE entry, in the caller's section: re-read,
   * judged due, tombstoned - so a claim on this replica or another either landed before (and took the
   * entry off the sweep) or meets the tombstone and refuses (see {@link purgeExpiredMedia}).
   *
   * @returns the class it had, when it was tombstoned; null when it is not due (or gone)
   */
  private expireInSection(mediaId: string, now: number): string | null {
    const entry = this.meta.items[mediaId];
    if (!entry || entry.purgedAt) return null;
    if (!this.isDue(entry, now)) return null;
    const retentionClass = entry.retentionClass ?? 'none';
    this.meta.putItem(
      mediaId,
      tombstoneOf(
        entry,
        now,
        entry.retentionClass === 'chat-reel' ? 'reel_expired' : 'retention_expired',
        this.tombstoneDays()
      )
    );
    this.logger.log(
      `Retention delete ${mediaId}: class ${retentionClass}, uploaded ${Math.round((now - entry.createdAt) / 3_600_000)} h ago, last read ${Math.round((now - entry.lastAccessAt) / 3_600_000)} h ago`
    );
    return retentionClass;
  }

  /**
   * Deletes the blob of an entry {@link expireInSection} tombstoned (committed). A failed delete is
   * logged and the tombstone kept.
   */
  private async deleteExpired(mediaId: string): Promise<void> {
    await this.stampPurgedHash(mediaId);
    try {
      await this.storage.delete(mediaId);
    } catch (err) {
      // Still marked purged above - the object may simply be absent already. But this branch is
      // how a blob is STRANDED: the entry becomes a tombstone, the tombstone is trimmed after
      // META_TOMBSTONE_MAX_AGE_MS, and the sweep only ever iterates the metadata - so an object
      // whose delete failed here can never be seen again. Measured 2026-08-11: 7 of the 26 live
      // objects on production have no metadata entry at all. Never swallow it silently. The reel
      // purges' `deleteOrRestore` restores the entry instead, in a section of its own: a death
      // before that section strands the object the same way.
      this.logger.warn(
        `Retention delete failed for ${mediaId} (object may be stranded): ${
          err instanceof Error ? err.message : String(err)
        }`
      );
    }
  }

  /** One sweep run - only ever started by {@link purgeExpiredMedia}, which makes it single-flight. */
  private async runSweep(): Promise<void> {
    const now = Date.now();
    let purgedCount = 0;
    const purgedByClass: Record<string, number> = {};
    let capped = false;

    // The candidates are read in one section; each is judged AGAIN in its own section, where it is
    // tombstoned, because a download, a claim or another replica's sweep may have changed it since.
    // A replica beside this one during a deploy sweeps too: an entry either replica tombstoned is a
    // tombstone to the other, so nothing is deleted twice (the per-run cap is per replica).
    const candidates = await this.meta.section(() =>
      Object.keys(this.meta.items).filter((mediaId) => {
        const entry = this.meta.items[mediaId];
        return !!entry && !entry.purgedAt && this.isDue(entry, now);
      })
    );
    for (const mediaId of candidates) {
      if (purgedCount >= PURGE_MAX_PER_RUN) {
        capped = true;
        break;
      }
      const retentionClass = await this.meta.section(() => this.expireInSection(mediaId, now));
      if (retentionClass === null) continue;
      purgedCount += 1;
      purgedByClass[retentionClass] = (purgedByClass[retentionClass] ?? 0) + 1;
      // Tombstoned (committed) BEFORE the delete is awaited - see above.
      await this.deleteExpired(mediaId);
    }

    // Remove tombstone entries (purgedAt != null) past their expiry ({@link tombstoneExpiry}: the stamp
    // they were written with, never a duration read now) - as a removal ROW (media-index.ts), so
    // every replica forgets them too.
    const { trimmedCount, forgottenOwners } = await this.meta.section(() => {
      let trimmed = 0;
      for (const [mediaId, entry] of Object.entries(this.meta.items)) {
        // A tombstone whose delete is still owed stays: it is the only pointer to the object.
        const expiry = tombstoneExpiry(entry);
        if (expiry !== null && !entry.deletePending && now > expiry) {
          this.meta.removeItem(mediaId);
          trimmed += 1;
        }
      }
      return { trimmedCount: trimmed, forgottenOwners: this.forgetLapsedErasedOwners(now) };
    }, LEDGER);
    const deletesConfirmed = await this.retryPendingDeletes();
    await this.meta.reapRemovals(REMOVAL_ROW_KEPT_MS);

    if (purgedCount > 0 || trimmedCount > 0 || forgottenOwners > 0 || deletesConfirmed > 0) {
      // Both windows are interpolated, never spelled: these two lines said "30 days" and
      // "> 90 days" in prose next to the constants they were meant to report, which is one edit
      // away from a log that lies about the policy it is enforcing.
      if (purgedCount > 0) {
        const byClass = Object.entries(purgedByClass)
          .map(([cls, count]) => `${cls} ${count}`)
          .join(', ');
        this.logger.log(
          `Purged ${purgedCount} expired media object(s) [${byClass}] (ephemeral idle ${msToDays(RETENTION_MS)} days, chat-reel ${msToDays(CHAT_REEL_RETENTION_MS)} days, reel-pending ${PENDING_REEL_TTL_MS} ms from upload)${capped ? ` - per-run cap of ${PURGE_MAX_PER_RUN} reached, the rest waits for the next run` : ''}`
        );
      }
      if (trimmedCount > 0)
        this.logger.log(
          `Trimmed ${trimmedCount} metadata tombstone(s) past their expiry (stamped at the purge, else ${msToDays(META_TOMBSTONE_MAX_AGE_MS)} days from it)`
        );
      if (forgottenOwners > 0)
        this.logger.log(
          `Forgot ${forgottenOwners} erased owner record(s): ${Math.round(ERASED_OWNER_KEPT_MS / 3_600_000)} h past their latest erasure call, no upload of theirs running`
        );
    }

    // After the sweep's own work: dry-run until the lead flips the switch on the dev reading.
    try {
      await this.reclaimOrphans(process.env.MEDIA_ORPHAN_RECLAIM_APPLY === '1');
    } catch (err) {
      this.logger.error(
        `[ORPHAN_RECLAIM] the run failed and stopped: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  }

  /**
   * Drops the record of every erased owner whose window ({@link ERASED_OWNER_KEPT_MS}) has passed
   * since the latest erasure call AND who has no upload running ({@link admitUploader}, on ANY
   * replica: the ledger's `upload-in-flight` rows) - from then on no request can still act as that
   * owner, so the record has nothing left to refuse. One still running keeps its record, and says so.
   * Runs inside the sweep's section.
   *
   * @returns how many records were dropped
   */
  private forgetLapsedErasedOwners(now: number): number {
    const records = this.meta.erasedOwners;
    if (Object.keys(records).length === 0) return 0;
    // Keyed by the same pseudonym as the record: the rows carry no account id to key.
    const running = new Map<string, Array<number | undefined>>();
    for (const row of this.meta.ledgerRows('upload-in-flight')) {
      const dates = running.get(row.ownerKey) ?? [];
      dates.push(row.issuedAt ?? undefined);
      running.set(row.ownerKey, dates);
    }
    let forgotten = 0;
    for (const [key, erasedAt] of Object.entries(records)) {
      if (now - erasedAt < ERASED_OWNER_KEPT_MS) continue;
      // Only an upload this record would still refuse holds it: one dated after the call (a person
      // who came back) is not "admitted before the erasure", and the WARN below says that it is.
      const runningNow = (running.get(key) ?? []).filter((at) =>
        datesFromBeforeTheErasure(at, erasedAt)
      ).length;
      if (runningNow > 0) {
        this.logger.warn(
          `[ERASED_OWNER] a record past its window is kept: ${runningNow} upload(s) admitted before the erasure still running`
        );
        continue;
      }
      delete records[key];
      forgotten += 1;
    }
    return forgotten;
  }
}
