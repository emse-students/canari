import { UsageActivity } from '../usage/usage-activity';
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  GoneException,
  Inject,
  Injectable,
  HttpException,
  HttpStatus,
  Logger,
  NotFoundException,
  type OnModuleDestroy,
  ServiceUnavailableException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  AdminQueueSignal,
  type AdminQueueChange,
} from '../admin-queues/admin-queue-signal.service';
import { readRetentionDays } from '../common/retention-settings';
import { createHash, randomUUID } from 'crypto';
import type { DataSource, EntityManager } from 'typeorm';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { blockedUserIdsFor } from '../common/blocked-user-ids';
import { isUniqueViolation } from '../common/pg-errors';
import { isBlockedBetween } from '../common/user-blocks';
import { ModerationService } from '../moderation/moderation.service';
import { PostNotificationsService } from '../posts/post-notifications.service';
import { ReelRetentionScheduler } from '../posts/reel-retention.scheduler';
import { NOTIFICATIONS_TARGET } from '../push/push-target';
import { DELETED_ACCOUNT } from '../internal/account-erasure';
import {
  LIVE_ASSOCIATION_ANNOUNCE_INTERVAL_HOURS,
  LIVE_CHAT_REPORT_MAX_KEEP_MS,
  LIVE_CUT_DETAILS_MAX,
  LIVE_CUT_REASONS,
  LIVE_INGEST_MAX_CONCURRENT,
  LIVE_KEY_HEX_RE,
  LIVE_ARRIVALS_PER_POLL,
  LIVE_MANIFEST_WINDOW,
  LIVE_POSTER_MIN_INTERVAL_MS,
  LIVE_TITLE_MAX_CHARS,
  LIVE_RECONNECT_WINDOW_MS,
  LIVE_RESERVATION_TTL_MS,
  LIVE_RETAINED_SEGMENTS,
  LIVE_REPLAY_MAX_MS,
  LIVE_REPLAY_MIN_MS,
  LIVE_REPLAY_PAGE,
  LIVE_REPLAY_EVICTION_KEEP_DAYS,
  liveReplayTotalMaxBytes,
  LIVE_TRIM_BATCH,
  LIVE_RULES_VERSION,
  LIVE_SEAT_LEASE_MS,
  LIVE_SEGMENT_BURST,
  LIVE_SEGMENT_MIN_DURATION_MS,
  LIVE_START_WINDOW_MS,
  LIVE_STARTS_PER_HOUR,
  LIVE_WITHDRAWAL_FROM_CUTS,
  type LiveCutReason,
  type LiveEndReason,
} from './live.constants';
import { type BlockedSource, resolveBlocked } from './live-blocked-source';
import { LiveSeatRefused, LiveSeats } from './live-seats';
import { LiveTailCache } from './live-tail-cache';
import { LIVE_SEGMENT_STORE, type LiveSegmentStore } from './live-segment-store';
import { LiveAnnouncer, type ClaimedLive } from './live-announcer';
import { signalLiveListChanged } from './live-list-signal';
import {
  consequenceOf,
  lockStanding,
  otherCutsOnRecord,
  standingOf,
  standingsOf,
  type LiveStanding,
  type LiveStrikeConsequence,
} from './live-strikes';
import { liveChatWithheldFromViewerSql, liveVisibleToViewerSql } from '../spaces/reader-spaces';
import { BDE_MODERATES_LIVE_SQL, bdeModeratesContentSql } from '../spaces/bde-moderation';
import { short } from './live-log';
import {
  isLiveKeySealingConfigured,
  LIVE_KEY_ENCRYPTION_SECRET_ENV,
  LiveKeyUnavailableError,
  openLiveKeyOr503,
  sealLiveKey,
  storedLiveKeyColumns,
  type StoredLiveKey,
} from './live-key-at-rest';
import { closePosterKeyOutage, posterAgeMsSql, servedPoster } from './live-poster-key';
import { isReplayChatKept } from './live-enabled.guard';
import { replayDurationMs } from './live-replay-duration';
import { livePollAfterMs } from './live-poll-interval';
import { readPostOpenVerdict } from '../posts/post-openable';
import { journalModerationAct, staffCapacity } from '../moderation/moderation-journal';
import { invalidatePostListCache } from '../posts/post-list-cache';
import { RedisService } from '../common/redis';

/** A live as its viewers read it: the key included (L2, Q4). */
export interface LiveView {
  id: string;
  broadcasterId: string;
  associationId: string | null;
  startedAt: Date;
  lastSegmentAt: Date | null;
  nextIndex: number;
  key: string;
  /** The live's optional title (owner, 2026-11-07), plain text, or null. */
  title: string | null;
  /**
   * Whether this live is kept three days as a replay at its end (docs/wiki/live-replays.md), fixed
   * at its start from the organiser's "Rediffusion" switch: the broadcaster's
   * own screens say so. A VIEWER is never told (owner, 2026-11-20), so the viewer's read omits it.
   */
  keepsReplay?: boolean;
  /**
   * Whether the chat of a live is kept with its replay (`LIVE_REPLAY_CHAT_ENABLED`): told to EVERY
   * reader of EVERY live, because the fixed line under the composer ("Tes messages sont
   * conservés avec la rediffusion", owner 2026-11-20) is drawn on every live whether or not it keeps a
   * replay. The switch is the server's one fact; the client never probes for it.
   */
  replayChatKept: boolean;
}

/**
 * One live as a VIEWER opens it: the view, and whether that viewer moderates it as a BDE (the same
 * `viewerModerates` the list carries), so a viewer opened from a link draws the staff hide button
 * exactly as one opened from the list - never from a client-side fallback. `chatWithheld`: the
 * viewer is a named reader who watches this live only through a read grant (owner, 2026-11-04; the
 * per-person switch was retired 2026-12-23 and the chat stays withheld, `liveChatWithheldFromViewerSql`)
 * - the screen draws no chat and no chat toggle from the first frame; every poll then says it again.
 */
export type LiveViewerView = LiveView & {
  viewerModerates: boolean;
  /**
   * The viewer speaks for this live ({@link LivesService.speaksFor}): a holder of its association
   * watching it (decision 7) - the screen draws the end, the chat hide and the viewer removal.
   */
  viewerSpeaksFor: boolean;
  chatWithheld: boolean;
};

/**
 * The manifest as the service hands it to the controller: the served manifest, and whether the chat
 * is withheld from this viewer - decided in the watch rule's own statement, so on the same snapshot
 * as the visibility. The controller puts it on the chat block; it is not a manifest field.
 */
export type LiveManifestForViewer = LiveManifest & {
  chatWithheld: boolean;
  /**
   * The live's chat and reaction counters as this poll's row read them (`lives.chatSeq`,
   * `reactionSeq`): a cursor already at them has nothing after it, so the chat read of an idle poll
   * costs no query ({@link LiveChatService.read}). Not a manifest field.
   */
  tail: { chatSeq: number; reactionSeq: number };
};

/**
 * The arrival fields of the chat block (owner, 2026-11-07): at most `LIVE_ARRIVALS_PER_POLL` named
 * accounts - the client resolves each name as it does a chat author's - the count folded behind
 * them, and the cursor to pass back as `arrivalsAfter`.
 */
export interface LiveArrivalsBlock {
  arrivals: { userId: string; seq: number }[];
  arrivalsMore: number;
  arrivalsCursor: number;
}

/**
 * A live in the list of open lives (the feed card, owner 2026-11-07). The list TAKES NO SEAT: it
 * serves what the card draws - the title, how many watch, and the newest PREVIEW IMAGE with the key
 * that opens it - to exactly the accounts the key read would serve (the watch rule, blocks both
 * ways, removed viewers excluded), so a card shows a picture without costing a seat on the cap.
 */
export interface LiveListItem {
  id: string;
  broadcasterId: string;
  associationId: string | null;
  startedAt: Date;
  /**
   * The reader moderates this live as a BDE `MODERATE` holder whose governed spaces hold it (owner,
   * 2026-11-02) - what draws the staff hide button on its chat. A platform admin's own header
   * decides theirs on the client; this answers the scoped half only.
   */
  viewerModerates: boolean;
  /** The reader speaks for this live (a holder of its association, decision 7), as on `GET /lives/:id`. */
  viewerSpeaksFor: boolean;
  /** The live's optional title, plain text, or null. */
  title: string | null;
  /**
   * How many accounts watch it (its seats), read without taking one - `null` when the count did not
   * answer, so the card shows no number rather than a wrong one. A count, never a name.
   */
  viewers: number | null;
  /**
   * The newest preview image: its `name` under `/api/media/public/live-poster/<id>/<name>` (its own
   * nginx location and zones, over the segments' cache) and its AGE, `now() - posterAt` on the database's clock - one clock, so the card
   * never compares the server's stamp with the device's. `null` before the first one is stored.
   */
  poster: { name: string; ageMs: number } | null;
  /**
   * The PREVIEW key (`derivePosterKey`: HKDF of the live key), served WITH a poster and only then. It
   * opens that image and nothing else - never a segment, never the chat - so the seated
   * `GET /api/lives/:id` stays the only route the live key leaves by. `null` with no poster, or when
   * the stored key does not open (reported once per outage by `posterKeyOf`, the card then draws no
   * picture).
   */
  posterKey: string | null;
}

/** What a stored preview image answers (`PUT /api/lives/:id/poster`). */
export interface LivePosterResult {
  name: string;
  posterAt: Date;
}

/**
 * One segment of a manifest: `name` is its address, `GET /api/media/public/live/<liveId>/<name>` -
 * no token, answered by Canari's nginx cache (WP-L4, lives.md "Serving a segment").
 */
export interface LiveManifestSegment {
  index: number;
  name: string;
  bytes: number;
}

/** What a viewer polls. `serverNow` and `lastSegmentAt` are both the database's clock. */
export interface LiveManifest {
  liveId: string;
  nextIndex: number;
  lastSegmentAt: Date | null;
  serverNow: Date;
  segments: LiveManifestSegment[];
  /**
   * How long the client waits before its next poll, in ms ({@link livePollAfterMs}): told by the
   * server so the interval follows the audience. A client that does not know the field polls at its
   * own default (1 s).
   */
  pollAfterMs: number;
  /**
   * HOW MANY ACCOUNTS WATCH THIS LIVE - the seats it holds on the host's cap, the caller's own
   * included, the broadcaster never (it takes none). A COUNT ONLY: no response of this API names a
   * viewer, to anybody (lives.md, "The viewer count"). The owner decided viewers see the count
   * (2026-10-21), EXACT and not rounded - confirmed by the owner 2026-10-21. `null` only on the broadcaster's poll when the count did not answer ({@link LiveSeats.watching}).
   */
  viewers: number | null;
}

/** The answer to an ingest, and to its idempotent repeat. */
export interface LiveIngestResult {
  index: number;
  name: string;
  nextIndex: number;
}

/** What the end of a live answers. */
export interface LiveEndResult {
  id: string;
  endedAt: Date;
  endReason: LiveEndReason;
  /**
   * THE SERVER'S VERDICT ON THE REPLAY, decided once, on the database clock, from what it had
   * received when the live ended: the live keeps a replay (`keepsReplay`, fixed at its start) AND its
   * stored segments span at least {@link LIVE_REPLAY_MIN_MS} ({@link replayLongEnoughSql}, the
   * predicate {@link LivesService.publishReplay} reads). Every end writes it into `keepsReplay` (the
   * column's meaning on an ENDED row: the final verdict), so the answer is self-contained - the ingest
   * already refuses a segment after the end. The broadcaster's end screen says what this says. A later
   * cut or erasure writes it false and removes the replay.
   */
  keepsReplay: boolean;
}

/**
 * THE 30-SECOND RULE OF A REPLAY (D4), ONE SQL predicate on the live row's own columns: its segments
 * span at least `LIVE_REPLAY_MIN_MS` (passed as `param`), and it stored one. Read by the end (which
 * freezes it) and by the publication, so the two can never disagree. `alias` qualifies the columns.
 */
function replayLongEnoughSql(param: string, alias = ''): string {
  const c = alias ? `${alias}.` : '';
  return `COALESCE(${c}"lastSegmentAt" - ${c}"startedAt" >= ${param} * interval '1 millisecond', false)`;
}

/** What a staff cut answers (WP-L8), and its idempotent repeat. */
/** A `live_cuts` row as the live's own answers read it once the live row may be gone. */
export interface CutRecord {
  broadcasterId: string;
  /** The association the live spoke for, or null - so its holders are answered the cut too. */
  associationId: string | null;
  reason: LiveCutReason;
  cutAt: Date;
  /** How the live ended - `cut` when the cut ended it, else its earlier end (never `erased`). */
  liveEndedAt: Date;
  liveEndReason: Exclude<LiveEndReason, 'erased'>;
  /** The cut's place on its broadcaster's ladder, fixed when it was recorded (migration 099). */
  strike: number;
}

/** The {@link CutRecord} columns, ONE list for every read of a cut. */
const CUT_COLUMNS = `"broadcasterId", "associationId"::text, reason, "cutAt", "liveEndedAt", "liveEndReason", strike`;

/** Whose a live is: what {@link LivesService.speaksFor} asks of a live row, a cut or a kept line. */
export interface LiveOwners {
  broadcasterId: string;
  associationId: string | null;
}

/** The side that speaks for a live (decision 7): its broadcaster, or a holder of its association. */
export type LiveSide = 'broadcaster' | 'association';

export interface LiveCutResult {
  liveId: string;
  broadcasterId: string;
  reason: LiveCutReason;
  cutAt: Date;
  /** The live's end: `cut` when the cut ended it, the earlier reason when it had already ended. */
  endReason: LiveEndReason;
  /** False on a repeat: the live was cut before, and nothing changed. */
  newlyCut: boolean;
  /** The broadcaster's OTHER cuts on record (the rolling `LIVE_STRIKE_WINDOW_MS`). */
  priorCuts: number;
  /** This cut's place on the broadcaster's ladder: 1 + `priorCuts` when it was recorded. */
  strike: number;
  /** What it did to the broadcaster: `warning` (strike 1) or `suspended` (strike 2 and later). */
  consequence: LiveStrikeConsequence;
  /** The broadcaster's standing after it - the suspension's end, a withdrawal due. */
  standing: LiveStanding;
}

/** A member's standing with the first-live rules (L11): what the pre-live screen asks. */
export interface LiveRulesStatus {
  /** The version a start requires today ({@link LIVE_RULES_VERSION}). */
  version: number;
  /** The version the member accepted, or null if never. */
  acceptedVersion: number | null;
  acceptedAt: Date | null;
}

/**
 * The outcome of deleting an ended live's segments and row: `replayed` is a live whose replay this
 * call published instead (docs/wiki/live-replays.md) - kept, and counted apart in the sweep's report.
 */
export type LivePurgeOutcome = 'deleted' | 'kept' | 'replayed';

/** One replay the total cap ended early ({@link LivesService.enforceReplayCap}). */
export interface LiveReplayEviction {
  liveId: string;
  bytes: number;
  totalBytes: number;
}

/** What one pass of the orphan reaper did ({@link LivesService.reapOrphans}). */
export interface LiveOrphanReport {
  /** `live/<id>/` folders with no live row behind them, emptied and proven empty. */
  reaped: number;
  /** Orphan folders the store refused to empty, left for the next run. */
  kept: number;
}

/** What the reservation step decided: answer a repeat, report an end, or go on to the store. */
type IngestStep =
  | { kind: 'repeat'; result: LiveIngestResult }
  | { kind: 'ended'; endedAt: Date | null; endReason: LiveEndReason }
  | { kind: 'reserved'; name: string };

/** One page of the lines kept with a replay: sealed under the live key, placed on the time line. */
export interface LiveReplayChatPage {
  liveId: string;
  lines: { id: string; clientId: string; authorId: string; sealed: string; atMs: number }[];
  /** The `seq` to ask the next page from, or null at the end. */
  nextFrom: number | null;
}

/** One segment of a replay: the manifest's fields, and its place on the replay's time line. */
export interface LiveReplaySegment {
  index: number;
  name: string;
  bytes: number;
  /** `createdAt` minus the first kept segment's, on the database clock: the seek map. */
  atMs: number;
}

/**
 * One page of a replay (`GET /api/lives/:id/replay`, docs/wiki/live-replays.md section 2 step 4).
 * `key` is the live key, opened by `openLiveKey` and never copied into the post; `serverNow` is the
 * database clock the time left is computed against, never the phone's; `nextFrom` is null on the last
 * page.
 */
export interface LiveReplayPage {
  liveId: string;
  postId: string;
  key: string;
  durationMs: number;
  expiresAt: Date;
  serverNow: Date;
  segments: LiveReplaySegment[];
  nextFrom: number | null;
  /** The chat is kept with replays (`LIVE_REPLAY_CHAT_ENABLED`): the player asks for the kept lines only then. */
  chatKept: boolean;
  /**
   * True when moderation hid this replay and the viewer is the broadcaster (or holds the replay for an
   * association): it opens READ-ONLY (decision 14). Absent otherwise.
   */
  hiddenReadOnly?: true;
}

/** What the confirm step decided: the segment was recorded, or the live had ended meanwhile. */
type ConfirmOutcome =
  | { kind: 'stored'; result: LiveIngestResult; claimed: ClaimedLive | null }
  | { kind: 'ended'; endedAt: Date | null; endReason: LiveEndReason | null };

/** The columns every access decision reads, and the stored key, opened only by `openLiveKey`. */
/** What one trim pass did: `failed` tells a store that refused (or a thrown pass) from a pass that simply had nothing left. */
interface TrimPass {
  deleted: number;
  failed: boolean;
}

interface LiveRow extends StoredLiveKey {
  id: string;
  broadcasterId: string;
  associationId: string | null;
  startedAt: Date;
  lastSegmentAt: Date | null;
  nextIndex: number;
  endedAt: Date | null;
  endReason: LiveEndReason | null;
  title: string | null;
  keepsReplay: boolean;
}

const LIVE_COLUMNS = `id, "broadcasterId", "associationId", ${storedLiveKeyColumns()}, "startedAt",
  "lastSegmentAt", "nextIndex", "endedAt", "endReason", "title", "keepsReplay"`;

/**
 * What an end line says of the live it ends - how long it lasted (start to its last segment, the
 * database's clock), how many segments it sent and how many bytes it holds - so lives per day and
 * their length are measurable from the log BEFORE any replay is kept (WP-R1; nothing else keeps a
 * record of a past live). An `UPDATE ... RETURNING` list, read by {@link endFacts}.
 */
const END_FACTS_SQL = `(EXTRACT(EPOCH FROM (COALESCE("lastSegmentAt", "startedAt") - "startedAt")) * 1000)::bigint AS "durationMs",
  "nextIndex" AS segments, "storedBytes" AS "storedBytes", "keepsReplay" AS "keepsReplay"`;

/** The end line's tail, from the columns {@link END_FACTS_SQL} returns. */
function endFacts(r: {
  durationMs: string | number;
  segments: number;
  storedBytes: string | number;
  keepsReplay: boolean;
}): string {
  return `duration=${Math.round(Number(r.durationMs) / 1000)}s segments=${r.segments} stored=${Number(r.storedBytes)}B replay=${r.keepsReplay ? 'kept' : 'none'}`;
}

/** How many plaintext keys one query of the backfill takes; it loops until none is left. */
const PLAINTEXT_KEY_BATCH = 100;

/** The most withdrawn accounts one staff read lists (a withdrawal is rare; the list is the lift's door). */
const WITHDRAWN_LIST_MAX = 500;

/** One account's standing as STAFF read it (`GET /api/lives/broadcasters/...`). */
export interface BroadcasterStanding extends LiveStanding {
  userId: string;
  displayName: string;
  /** The reason code of the withdrawal, null while the right is not withdrawn. */
  withdrawalReason: LiveCutReason | null;
}

/** An association id: a uuid, checked before it reaches a `uuid` column (a 500 otherwise). */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Short form of an account id for a log line. */

/**
 * The live row, its key, its removed viewers and its segments (WP-L2, WP-L3;
 * docs/wiki/services/lives.md).
 *
 * EVERY WRITE TO A LIVE TAKES ITS ROW LOCK, so the three things that change a live - a segment, an
 * end, a removal - are serialised by PostgreSQL rather than reconciled afterwards. NO LOCK, AND NO
 * POOLED CONNECTION, IS HELD ACROSS THE CALL TO MEDIA-SERVICE: an ingest RESERVES its index in one
 * short committed transaction (`pendingName`), stores with no transaction open, and CONFIRMS in a
 * second short one. The reservation is what orders the rest:
 *
 * - only one ingest of an index stores at a time (another is a 409 `LIVE_SEGMENT_IN_PROGRESS`);
 * - an end commits at once, and the CONFIRM that follows it records nothing and answers 410;
 * - the PURGE leaves a live alone while its reservation is set, and no reservation can be taken
 *   once the end has committed, so the store it waits for is the last one that can ever land.
 *
 * So no segment is recorded after its live's end, and none is stored after its purge - except a
 * write that outlives the store's own timeout, which the orphan reaper takes.
 */
/**
 * The key and the manifest of a live: the one read a platform admin may make of a review account's
 * live, by its id, to judge a report (`liveVisibleToUserSql`'s `adminSeesCohort`). Never a write.
 */
const WATCH_ONLY = { adminSeesCohort: true } as const;

@Injectable()
export class LivesService implements OnModuleDestroy {
  private readonly logger = new Logger(LivesService.name);
  /** Segment ingests running in this instance, bounded by {@link LIVE_INGEST_MAX_CONCURRENT}. */
  private ingestsInFlight = 0;
  /** Announcements started after a segment 0's commit and not yet settled (WP-L7). */
  private readonly announcements = new Set<Promise<void>>();
  /** The trim running for each live right now: at most ONE per live in this process. */
  private readonly trimming = new Map<string, Promise<void>>();
  /** Lives with a switch-off drain queued or running: a repeated switch-off adds nothing to the chain. */
  private readonly draining = new Set<string>();

  /**
   * The replays' total cap (decision D5), read ONCE at construction: an invalid
   * `LIVE_REPLAY_TOTAL_MAX_GB` stops the service at boot instead of meaning "no cap".
   */
  private readonly replayCapBytes = liveReplayTotalMaxBytes();

  /**
   * The admin badges' signal (`AdminQueueSignal`), injected by PROPERTY so the specs that build this
   * service by hand need no new argument. NOT optional: Nest refuses to boot without it (a global
   * module provides it; `admin-queue-signal.wiring.spec` asserts the dependency is declared), so it
   * is absent only in a spec built by hand.
   */
  @Inject(AdminQueueSignal) private readonly adminQueueSignal?: AdminQueueSignal;

  /** An item entered or left an admin queue: whoever may act on it recounts. Never throws. */
  private async tellAdminQueues(change: AdminQueueChange): Promise<void> {
    // Absent only outside Nest (a spec that builds this service by hand): Nest refuses to boot
    // without it, which `admin-queue-signal.wiring.spec` holds. No production path skips it.
    await this.adminQueueSignal?.changed(change);
  }

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @Inject(LIVE_SEGMENT_STORE) private readonly store: LiveSegmentStore,
    private readonly associations: AssociationsService,
    private readonly moderation: ModerationService,
    private readonly seats: LiveSeats,
    private readonly announcer: LiveAnnouncer,
    private readonly notifications: PostNotificationsService,
    private readonly redis: RedisService,
    private readonly replayRetention: ReelRetentionScheduler,
    private readonly usage?: UsageActivity
  ) {}

  /**
   * Starts a live. Any member may (L1), unless muted; broadcasting AS an association needs
   * `POST_AS_ASSO` there, as a post does. The key is generated by the broadcaster's client - the
   * client generates every content key - and only its shape is checked here.
   *
   * THE FIRST-LIVE RULES (L11): the member must have accepted {@link LIVE_RULES_VERSION}. The client
   * sends `acceptedRulesVersion` when the member tapped Start on the screen showing them, and this
   * call records it ({@link assertRulesAccepted}); without it, an earlier acceptance of the current
   * version must be on record, or the start is 403 `LIVE_RULES_NOT_ACCEPTED`.
   */
  async start(
    broadcasterId: string,
    input: {
      key?: unknown;
      associationId?: unknown;
      acceptedRulesVersion?: unknown;
      title?: unknown;
      replay?: unknown;
    }
  ): Promise<LiveView> {
    this.logger.debug(`[LIVE] start asked by ${short(broadcasterId)}`);
    if (typeof input.key !== 'string' || !LIVE_KEY_HEX_RE.test(input.key)) {
      throw new BadRequestException({ code: 'LIVE_KEY_INVALID' });
    }
    const key = input.key;
    // Checked BEFORE anything is written, as the key: a refused title starts nothing.
    const title = parseLiveTitle(input.title);
    const wantsReplay = parseReplayChoice(input.replay);
    // Refused BEFORE anything is written: a live whose key cannot be sealed is never stored.
    if (!isLiveKeySealingConfigured()) {
      this.logger.error(
        `[LIVE] start refused for ${short(broadcasterId)}: ${LIVE_KEY_ENCRYPTION_SECRET_ENV} is unset or shorter than 32 characters`
      );
      throw new ServiceUnavailableException({ code: 'LIVE_KEY_SEALING_UNAVAILABLE' });
    }
    const raw = input.associationId ?? null;
    const associationId = typeof raw === 'string' && UUID_RE.test(raw) ? raw : null;
    if (raw !== null && associationId === null) {
      throw new BadRequestException({ code: 'LIVE_ASSOCIATION_INVALID' });
    }
    if (await this.moderation.isUserMuted(broadcasterId)) {
      this.logger.debug(`[LIVE] start refused: ${short(broadcasterId)} is muted`);
      throw new ForbiddenException({ code: 'LIVE_MUTED' });
    }
    if (
      associationId !== null &&
      !(await this.associations.mayAct(
        broadcasterId,
        associationId,
        AssociationPermissionFlag.POST_AS_ASSO
      ))
    ) {
      this.logger.debug(
        `[LIVE] start refused: ${short(broadcasterId)} may not speak for ${short(associationId)}`
      );
      throw new ForbiddenException({ code: 'LIVE_ASSOCIATION_FORBIDDEN' });
    }
    if (associationId !== null) {
      await this.assertAssociationNotArchived(broadcasterId, associationId);
    }
    await this.assertRulesAccepted(broadcasterId, input.acceptedRulesVersion);
    // FIXED HERE, ON THE ROW. The ORGANISER's "Rediffusion" switch (owner, 2026-11-20) is the only lock
    // since the platform switch was removed: on by default, and from here on it can only go OFF
    // (`switchReplayOff`), never back on.
    const keepsReplay = wantsReplay;
    let row: LiveRow;
    // Its own earlier open live, ended by this start (see below), purged after the commit.
    let superseded: string | null = null;
    try {
      row = await this.db.transaction(async (tx) => {
        // THE STRIKE LADDER (WP-L8b): a withdrawn or suspended right refuses the start. Read under
        // the account's standing lock, the one a cut takes before it counts, so a start never slips
        // between a cut's count and its commit.
        await lockStanding(tx, broadcasterId);
        const standing = await standingOf(tx, broadcasterId);
        if (standing.withdrawnAt) {
          this.logger.log(`[LIVE] start refused: ${short(broadcasterId)}'s right was withdrawn`);
          throw new ForbiddenException({ code: 'LIVE_BROADCAST_WITHDRAWN' });
        }
        if (standing.suspendedUntil) {
          this.logger.log(
            `[LIVE] start refused: ${short(broadcasterId)} is suspended until ${standing.suspendedUntil.toISOString()}`
          );
          throw new ForbiddenException({
            code: 'LIVE_BROADCAST_SUSPENDED',
            suspendedUntil: standing.suspendedUntil,
          });
        }
        // The rolling hour of starts, from rows that outlive their live (`live_starts`). Two starts
        // racing both read the same count, and the one-open-live index lets one of them through.
        const [{ recent }]: { recent: number }[] = await tx.query(
          `SELECT count(*)::int AS recent FROM live_starts
            WHERE "broadcasterId" = $1 AND "startedAt" + $2 * interval '1 millisecond' > now()`,
          [broadcasterId, LIVE_START_WINDOW_MS]
        );
        if (recent >= LIVE_STARTS_PER_HOUR) {
          this.logger.warn(
            `[LIVE] start refused: ${short(broadcasterId)} started ${recent} lives in the hour`
          );
          throw new HttpException(
            { code: 'LIVE_START_RATE', limit: LIVE_STARTS_PER_HOUR },
            HttpStatus.TOO_MANY_REQUESTS
          );
        }
        // A START ENDS THE BROADCASTER'S OWN OPEN LIVE, from the database and not from a clock: a page
        // reloaded or a phone crashed mid-live left a row the 60 s absence sweep ended, and the member
        // could not go live again until it did (measured 2026-11-15, `409 LIVE_ALREADY_OPEN`). One open
        // live per broadcaster is the invariant, so a new start from the same account is by definition
        // the end of the old one - the same UPDATE as `end()`, reason `broadcaster`, the replay verdict
        // frozen the same way. Its uploader's next segment is answered `410` like any ended live. A
        // concurrent second start finds the row already ended and meets the unique index below.
        const closed = (await tx.query(
          `UPDATE lives SET "endedAt" = now(), "endReason" = 'broadcaster',
                  "keepsReplay" = "keepsReplay" AND ${replayLongEnoughSql('$2')}
            WHERE "broadcasterId" = $1 AND "endedAt" IS NULL
            RETURNING id, ${END_FACTS_SQL}`,
          [broadcasterId, LIVE_REPLAY_MIN_MS]
        )) as [({ id: string } & Parameters<typeof endFacts>[0])[], number];
        if (closed[0][0]) {
          superseded = closed[0][0].id;
          this.logger.log(
            `[LIVE] ${superseded} ended by its broadcaster's new start, ${endFacts(closed[0][0])}`
          );
        }
        // The id is chosen here, not by the column default: the seal is bound to it.
        const id = randomUUID();
        const sealed = sealLiveKey(id, key);
        const rows: LiveRow[] = await tx.query(
          `INSERT INTO lives (id, "broadcasterId", "associationId", "liveKeyCiphertext", "liveKeyVersion", "title", "keepsReplay")
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING ${LIVE_COLUMNS}`,
          [
            id,
            broadcasterId,
            associationId,
            sealed.liveKeyCiphertext,
            sealed.liveKeyVersion,
            title,
            keepsReplay,
          ]
        );
        await tx.query(`INSERT INTO live_starts ("broadcasterId") VALUES ($1)`, [broadcasterId]);
        return rows[0];
      });
    } catch (e) {
      if (isUniqueViolation(e)) {
        this.logger.debug(`[LIVE] start refused: ${short(broadcasterId)} already has an open live`);
        throw new ConflictException({ code: 'LIVE_ALREADY_OPEN' });
      }
      throw e;
    }
    if (superseded) await this.purgeBestEffort(superseded, 'after its broadcaster started another');
    // A live nobody was removed from yet.
    await this.openToSeats(row.id, []);
    // The title's length, never its text: a log line is no place for what a member wrote.
    this.logger.log(
      `[LIVE] ${row.id} started by ${short(broadcasterId)}, title ${title === null ? 'none' : `${[...title].length} chars`}, replay ${keepsReplay ? 'kept' : 'none'}`
    );
    // One live started, for the usage dashboard's daily total (docs/wiki/usage-dashboard.md).
    void this.usage?.count('lives');
    // The broadcaster's own key, just sealed: answered as received, nothing to open.
    return toView(row, key);
  }

  /**
   * Refuses (403 `LIVE_ASSOCIATION_ARCHIVED`) a live AS an archived association: it no longer acts,
   * and since WP-1 its live would be announced to its whole former audience (review of #3119). Asked
   * after `mayAct`, so only someone who may speak for it learns that it is archived. An association
   * archived between this read and the first frame is caught by the announcement slot instead
   * (`takeAssociationAnnounceSlot`).
   */
  private async assertAssociationNotArchived(
    broadcasterId: string,
    associationId: string
  ): Promise<void> {
    const [row] = (await this.db.query(
      `SELECT COALESCE(archived, false) AS archived FROM associations WHERE id = $1`,
      [associationId]
    )) as { archived: boolean }[];
    if (!row?.archived) return;
    this.logger.log(
      `[LIVE] start refused: ${short(broadcasterId)} asked to go live as ${short(associationId)}, which is archived`
    );
    throw new ForbiddenException({ code: 'LIVE_ASSOCIATION_ARCHIVED' });
  }

  /**
   * The first-live rules (L11), checked or recorded before a start:
   *
   * - `accepted` absent: the member's recorded acceptance must be at least {@link LIVE_RULES_VERSION};
   * - `accepted` equal to it: the acceptance is RECORDED (raised, never lowered) - the member tapped
   *   Start on the screen showing these rules. Recorded even if the start is refused afterwards
   *   (rate, an open live): the acceptance happened, whatever became of the start;
   * - any other value: refused - a client showing older rules has not shown these.
   *
   * Refused with 403 `LIVE_RULES_NOT_ACCEPTED` and the `rulesVersion` the client must show.
   */
  private async assertRulesAccepted(userId: string, accepted: unknown): Promise<void> {
    if (accepted === LIVE_RULES_VERSION) {
      await this.db.query(
        `INSERT INTO live_rules_acceptances ("userId", "rulesVersion", "acceptedAt")
         VALUES ($1, $2, now())
         ON CONFLICT ("userId") DO UPDATE
           SET "rulesVersion" = EXCLUDED."rulesVersion", "acceptedAt" = EXCLUDED."acceptedAt"
           WHERE live_rules_acceptances."rulesVersion" < EXCLUDED."rulesVersion"`,
        [userId, LIVE_RULES_VERSION]
      );
      this.logger.debug(`[LIVE] ${short(userId)} accepted the live rules v${LIVE_RULES_VERSION}`);
      return;
    }
    if (accepted === undefined || accepted === null) {
      const { acceptedVersion } = await this.rulesStatus(userId);
      if (acceptedVersion !== null && acceptedVersion >= LIVE_RULES_VERSION) return;
    }
    this.logger.debug(
      `[LIVE] start refused: ${short(userId)} has not accepted the live rules v${LIVE_RULES_VERSION}`
    );
    throw new ForbiddenException({
      code: 'LIVE_RULES_NOT_ACCEPTED',
      rulesVersion: LIVE_RULES_VERSION,
    });
  }

  /** The member's standing with the first-live rules: the version required, the one accepted. */
  async rulesStatus(userId: string): Promise<LiveRulesStatus> {
    const rows: { rulesVersion: number; acceptedAt: Date }[] = await this.db.query(
      `SELECT "rulesVersion", "acceptedAt" FROM live_rules_acceptances WHERE "userId" = $1`,
      [userId]
    );
    return {
      version: LIVE_RULES_VERSION,
      acceptedVersion: rows[0]?.rulesVersion ?? null,
      acceptedAt: rows[0]?.acceptedAt ?? null,
    };
  }

  /**
   * The open lives the viewer may watch: not ended, visible to them as a post of the same broadcaster
   * would be (`liveVisibleToViewerSql`), not blocked either way, not removed from.
   */
  async listOpen(viewerId: string): Promise<LiveListItem[]> {
    const blocked = await blockedUserIdsFor(this.db.manager, viewerId);
    const rows: (Omit<LiveListItem, 'viewers' | 'poster' | 'posterKey'> &
      StoredLiveKey & { posterName: string | null; posterAgeMs: number | null })[] =
      await this.db.query(
        `SELECT l.id, l."broadcasterId", l."associationId", l."startedAt", l."title",
              ${bdeModeratesContentSql('$1', 'l."associationId"', 'l."broadcasterId"')} AS "viewerModerates",
              l."posterName", ${posterAgeMsSql('l')} AS "posterAgeMs",
              ${storedLiveKeyColumns('l')}
         FROM lives l
        WHERE l."endedAt" IS NULL
          AND ${liveVisibleToViewerSql('l', '$1')}
          AND l."broadcasterId" <> ALL($2::varchar[])
          AND NOT EXISTS (SELECT 1 FROM live_removed_viewers r
                           WHERE r."liveId" = l.id AND r."viewerId" = $1)
        ORDER BY l."startedAt" DESC
        LIMIT 50`,
        [viewerId, blocked]
      );
    // ONE Redis read for every count of the list - never one per live; ONE membership read for
    // every association the list carries (`mayActOnAny`, the tiers of `speaksFor`).
    const counts = await this.seats.watchingMany(rows.map((r) => r.id));
    const spokenFor = await this.associations.mayActOnAny(
      viewerId,
      rows.flatMap((r) => (r.associationId ? [r.associationId] : [])),
      AssociationPermissionFlag.POST_AS_ASSO
    );
    const items = rows.map((r): LiveListItem => {
      const { posterName, posterAgeMs, liveKey, liveKeyCiphertext, liveKeyVersion, ...rest } = r;
      // The DERIVED preview key, never the live key: it opens the picture and nothing else. A key
      // that does not open leaves THIS live without a picture (reported once per outage).
      const { poster, posterKey } = servedPoster(r.id, {
        posterName,
        posterAgeMs,
        liveKey,
        liveKeyCiphertext,
        liveKeyVersion,
      });
      return {
        ...rest,
        viewerModerates: rest.viewerModerates === true,
        viewerSpeaksFor:
          r.broadcasterId === viewerId ||
          (r.associationId !== null && spokenFor.has(r.associationId)),
        viewers: counts?.get(r.id) ?? null,
        poster,
        posterKey,
      };
    });
    this.logger.debug(
      `[LIVE] list for ${short(viewerId)}: ${items.length} live(s), ${items.filter((i) => i.poster).length} with a picture`
    );
    return items;
  }

  /**
   * The broadcaster sets or clears the live's TITLE while it is open (owner, 2026-11-07): `title`
   * parsed by {@link parseLiveTitle} (null or blank clears it). Another member's live, or none, is
   * 404 `LIVE_NOT_FOUND` - a write route is no oracle for which lives exist; an ended one 410; a
   * muted account 403 `LIVE_MUTED`, as at the start. The card and a viewer read it at their next
   * list read or open; the push already sent is not re-sent.
   */
  async setTitle(
    broadcasterId: string,
    liveId: string,
    input: { title?: unknown }
  ): Promise<{ id: string; title: string | null }> {
    if (!('title' in input)) {
      throw new BadRequestException({
        code: 'LIVE_TITLE_INVALID',
        maxChars: LIVE_TITLE_MAX_CHARS,
      });
    }
    const title = parseLiveTitle(input.title);
    if (await this.moderation.isUserMuted(broadcasterId)) {
      this.logger.debug(`[LIVE] title of ${liveId} refused: ${short(broadcasterId)} is muted`);
      throw new ForbiddenException({ code: 'LIVE_MUTED' });
    }
    return this.db.transaction(async (tx) => {
      const rows: {
        broadcasterId: string;
        endedAt: Date | null;
        endReason: LiveEndReason | null;
      }[] = await tx.query(
        `SELECT "broadcasterId", "endedAt", "endReason" FROM lives WHERE id = $1 FOR UPDATE`,
        [liveId]
      );
      const row = rows[0];
      if (!row) {
        await this.refuseIfCut(tx, liveId, broadcasterId, 'broadcaster');
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (row.broadcasterId !== broadcasterId) {
        this.logger.debug(`[LIVE] title refused: ${short(broadcasterId)} is not ${liveId}'s`);
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (row.endedAt) {
        this.logger.debug(`[LIVE] title of ${liveId} refused: ended (${row.endReason})`);
        throw liveEnded(row.endedAt, row.endReason);
      }
      await tx.query(`UPDATE lives SET "title" = $2 WHERE id = $1`, [liveId, title]);
      this.logger.log(
        `[LIVE] ${liveId}: title ${title === null ? 'cleared' : `set (${[...title].length} chars)`}`
      );
      return { id: liveId, title };
    });
  }

  /** One live and its key, to a viewer allowed to watch it ({@link assertMayWatch}). */
  async get(viewerId: string, liveId: string): Promise<LiveViewerView> {
    const row = await this.assertMayWatch(this.db.manager, viewerId, liveId, WATCH_ONLY);
    // Opened before the seat is taken: a key that cannot be read (503) seats nobody.
    const key = openLiveKeyOr503(row.id, row);
    await this.takeSeat(row, viewerId);
    const scoped: { moderates: boolean }[] = await this.db.query(BDE_MODERATES_LIVE_SQL, [
      viewerId,
      row.id,
    ]);
    const view = toView(row, key);
    // Viewers are NOT told whether the live will be replayed (owner, 2026-11-20): the fact is the
    // organiser's own, so only the broadcaster re-opening their live reads it.
    if (row.broadcasterId !== viewerId) delete view.keepsReplay;
    return {
      ...view,
      viewerModerates: scoped[0]?.moderates === true,
      viewerSpeaksFor: (await this.speaksFor(viewerId, row)) !== null,
      chatWithheld: row.chatWithheld,
    };
  }

  /**
   * The manifest a viewer polls: the newest {@link LIVE_MANIFEST_WINDOW} segments, or the ones from
   * `from` on. Refused exactly as the key is - a removed viewer learns no new segment name - and
   * 410 from the moment the live has ended: the manifest stops at `endedAt`.
   */
  async manifest(viewerId: string, liveId: string, from?: number): Promise<LiveManifestForViewer> {
    // THE LEASE GATE (live-scaling F2): a viewer whose last FULL watch check is inside the seat lease
    // (30 s, Redis's clock) and who still holds its seat on an open live, not barred, skips the
    // watch rule's queries - one light read of the live's own row replaces them. The rule runs in
    // full again at least once per lease, so a block or a space change is seen within one lease
    // (owner decision O-6); a removal is read in the light row itself, so it stays immediate.
    const lease = await this.seats.gate(liveId, viewerId);
    if (lease) {
      const light = await this.lightManifestRow(liveId, viewerId);
      if (light && !light.endedAt && !light.removed) {
        return this.manifestFrom(light, liveId, from, lease.watching, lease.chatWithheld);
      }
      this.logger.debug(
        `[LIVE] ${liveId}: lease held by ${short(viewerId)} but the row is ${light ? (light.endedAt ? 'ended' : 'removed') : 'gone'}, the full watch check decides`
      );
    }
    const row = await this.assertMayWatch(this.db.manager, viewerId, liveId, WATCH_ONLY);
    const viewers = await this.viewerCount(row, viewerId, await this.takeSeat(row, viewerId));
    return this.manifestFrom(row, liveId, from, viewers, row.chatWithheld);
  }

  /**
   * What the lease gate reads instead of the watch rule: the live's own row (the manifest's facts,
   * the end, the two chat counters) and whether THIS viewer was removed, in ONE statement. `null`
   * when the row is gone; the caller then runs the full check, which answers the typed refusal.
   */
  private async lightManifestRow(
    liveId: string,
    viewerId: string
  ): Promise<{
    nextIndex: number;
    lastSegmentAt: Date | null;
    serverNow: Date;
    endedAt: Date | null;
    chatSeq: number;
    reactionSeq: number;
    removed: boolean;
  } | null> {
    const rows: {
      nextIndex: number;
      lastSegmentAt: Date | null;
      serverNow: Date;
      endedAt: Date | null;
      chatSeq: number;
      reactionSeq: number;
      removed: boolean;
    }[] = await this.db.query(
      `SELECT "nextIndex", "lastSegmentAt", now() AS "serverNow", "endedAt", "chatSeq", "reactionSeq",
              EXISTS (SELECT 1 FROM live_removed_viewers WHERE "liveId" = $1 AND "viewerId" = $2) AS removed
         FROM lives WHERE id = $1`,
      [liveId, viewerId]
    );
    return rows[0] ? { ...rows[0], removed: rows[0].removed === true } : null;
  }

  /**
   * The manifest from a row the caller has already let through (the full watch rule or the lease
   * gate): the newest {@link LIVE_MANIFEST_WINDOW} segments, shared by every viewer of the live
   * ({@link LiveTailCache}, keyed by `nextIndex`), or the ones from `from` on.
   */
  private async manifestFrom(
    row: {
      nextIndex: number;
      lastSegmentAt: Date | null;
      serverNow: Date;
      chatSeq: number;
      reactionSeq: number;
    },
    liveId: string,
    from: number | undefined,
    viewers: number | null,
    chatWithheld: boolean
  ): Promise<LiveManifestForViewer> {
    const windowStart = Math.max(0, row.nextIndex - LIVE_MANIFEST_WINDOW);
    const start = from ?? windowStart;
    const read = (at: number): Promise<LiveManifestSegment[]> =>
      this.db.query(
        `SELECT s."index", s.name, s.bytes
           FROM live_segments s
          WHERE s."liveId" = $1 AND s."index" >= $2
          ORDER BY s."index" ASC
          LIMIT $3`,
        [liveId, at, LIVE_MANIFEST_WINDOW]
      );
    // A `from` inside the newest window is a slice of the shared window; one before it is read.
    const segments =
      start >= windowStart
        ? (await this.tail.window(liveId, row.nextIndex, () => read(windowStart))).filter(
            (seg) => seg.index >= start
          )
        : await read(start);
    return {
      liveId,
      nextIndex: row.nextIndex,
      lastSegmentAt: row.lastSegmentAt,
      serverNow: row.serverNow,
      segments,
      pollAfterMs: livePollAfterMs(viewers),
      viewers,
      chatWithheld,
      tail: { chatSeq: row.chatSeq, reactionSeq: row.reactionSeq },
    };
  }

  /**
   * THE REPLAY'S GATE, asked by every read of a replay (its pages, its chat): the replay post alive,
   * then its own visibility verdict, then the moderation read for whoever moderates the post. Throws
   * the one neutral 404 `LIVE_NOT_FOUND` for everything else. Returns the live's stored key columns
   * with the post facts, and the verdict (a hidden replay served read-only to its own author).
   */
  private async openReplay(
    viewerId: string,
    liveId: string,
    read: { moderate?: boolean; isGlobalAdmin?: boolean }
  ) {
    const rows: (StoredLiveKey & {
      postId: string;
      authorId: string;
      associationId: string | null;
      anonymous: boolean;
      hiddenByModeration: boolean;
      scheduledAt: Date | null;
      expiresAt: Date;
      durationMs: number;
      serverNow: Date;
    })[] = await this.db.query(
      `SELECT p.id AS "postId", p."authorId", p."associationId", p.anonymous, p."hiddenByModeration",
              p."scheduledAt", p."expiresAt", p."durationMs", now() AS "serverNow",
              ${storedLiveKeyColumns('l')}
         FROM posts p JOIN lives l ON l.id = p."liveId"
        WHERE p."liveId" = $1 AND p.kind = 'replay' AND p."expiresAt" > now()`,
      [liveId]
    );
    const found = rows[0];
    if (!found) {
      this.logger.debug(`[LIVE_REPLAY] ${liveId}: no replay alive for ${short(viewerId)}`);
      throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
    }
    // THE MODERATION READ has the post's own regulator (owner, 2026-11-15): whoever MODERATES the
    // replay's post (`mayReadToModeratePost`: a platform admin, a BDE `MODERATE` holder within its scope)
    // reads it to judge it, past the viewer's gate - a removal or a block by the broadcaster, the
    // "Entre etudiants" switch. It hands out the replay's key, so it is logged.
    // THE ORDINARY GATE first (the live's own, `WATCH_ONLY`): a platform admin is an ordinary viewer,
    // but for a review account's replay - never wider than the live was.
    const verdict = await readPostOpenVerdict(
      this.db.manager,
      {
        id: found.postId,
        authorId: found.authorId,
        associationId: found.associationId,
        anonymous: found.anonymous,
        hiddenByModeration: found.hiddenByModeration,
        scheduledAt: found.scheduledAt,
        kind: 'replay',
        expiresAt: found.expiresAt,
      },
      // `readOwnHidden`: a replay moderation hid still opens, read-only, to its broadcaster or holder.
      { viewerId, adminSeesCohort: true, readOwnHidden: true },
      'READ_OR_REACT'
    );
    if (verdict.refusal !== null) {
      // THE MODERATION READ has the post's own regulator (owner, 2026-11-15): whoever MODERATES the
      // replay's post (`mayReadToModeratePost`: a platform admin, a BDE `MODERATE` holder within its
      // scope) reads it to judge it, past the viewer's gate - a removal or a block by the
      // broadcaster, the "Entre etudiants" switch. Only a read the gate would have refused is one:
      // it hands out the replay's key, so it is logged and journaled (decision 13), once per
      // moderator and replay post, before the key is served - as a post's moderation read is.
      const moderates =
        read.moderate === true &&
        (await this.associations.mayReadToModeratePost(viewerId, found.postId, {
          isGlobalAdmin: read.isGlobalAdmin === true,
        }));
      if (!moderates) {
        this.logger.debug(
          `[LIVE_REPLAY] ${liveId} withheld from ${short(viewerId)}: ${verdict.why}${read.moderate === true ? ' (asked a moderation read, does not moderate its post)' : ''}`
        );
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      this.logger.log(
        `[LIVE_REPLAY] ${liveId} (post ${short(found.postId)}) MODERATION READ by ${short(viewerId)} past ${verdict.why}${read.isGlobalAdmin === true ? ' (platform admin)' : ' (BDE moderator in scope)'}`
      );
      await journalModerationAct(this.db.manager, {
        act: 'moderation_read',
        capacity: staffCapacity(read.isGlobalAdmin === true),
        actorId: viewerId,
        target: { kind: 'post', id: found.postId },
      });
    }
    return { found, verdict };
  }

  /**
   * One page of a live's REPLAY for one viewer (docs/wiki/live-replays.md). NO SEAT: a replay is
   * uncapped like a reel. The gate is the replay POST's own (`readPostOpenVerdict`, the one predicate
   * every path that acts on a post asks): its audience - the live's, with the viewers the broadcaster
   * removed taken out (`postVisibleToUserSql`), a platform admin widened only as the live widens them
   * (a review account's, `adminSeesCohort`) - moderation, a block with a personal author. A replay
   * past its `expiresAt` (database clock), absent, or refused for any reason is the same 404
   * `LIVE_NOT_FOUND`, asked before anything else, so an id lifted from a link learns nothing.
   *
   * THE MODERATION READ (owner, 2026-11-15: "La moderation des lives doit avoir le meme regulateur
   * que les posts"): `read.moderate` is the explicit intent a moderation screen sends. It opens the
   * replay to whoever may read its post to moderate it - `AssociationsService.mayReadToModeratePost`, the post moderation
   * scope: a platform admin, a BDE `MODERATE` holder within its governed spaces - past the viewer's
   * gate, and serves the page a viewer gets. Anyone else sending it gets the ordinary gate. The read
   * hands out the replay's key (docs/wiki/moderation-and-blocking.md).
   *
   * @param read.moderate the caller asks to judge this replay (the moderation preview).
   * @param read.isGlobalAdmin the gateway's `x-global-admin`, as every moderation route reads it.
   */
  async replay(
    viewerId: string,
    liveId: string,
    from = 0,
    read: { moderate?: boolean; isGlobalAdmin?: boolean } = {}
  ): Promise<LiveReplayPage> {
    const { found, verdict } = await this.openReplay(viewerId, liveId, read);
    const key = openLiveKeyOr503(liveId, found);
    const listed: { index: number; name: string; bytes: number; atMs: string }[] =
      await this.db.query(
        `SELECT s."index", s.name, s.bytes,
                (EXTRACT(EPOCH FROM (s."createdAt" - first."createdAt")) * 1000)::bigint AS "atMs"
           FROM live_segments s
           CROSS JOIN LATERAL (SELECT min(f."createdAt") AS "createdAt"
                                 FROM live_segments f WHERE f."liveId" = $1) first
          WHERE s."liveId" = $1 AND s."index" >= $2
          ORDER BY s."index" ASC
          LIMIT $3`,
        [liveId, from, LIVE_REPLAY_PAGE + 1]
      );
    const page = listed.slice(0, LIVE_REPLAY_PAGE);
    this.logger.debug(
      `[LIVE_REPLAY] ${liveId} page from ${from} for ${short(viewerId)}: ${page.length} segment(s)`
    );
    return {
      liveId,
      postId: found.postId,
      key,
      durationMs: found.durationMs,
      expiresAt: found.expiresAt,
      serverNow: found.serverNow,
      segments: page.map((r) => ({
        index: r.index,
        name: r.name,
        bytes: r.bytes,
        atMs: Number(r.atMs),
      })),
      nextFrom: listed.length > LIVE_REPLAY_PAGE ? listed[LIVE_REPLAY_PAGE].index : null,
      chatKept: isReplayChatKept(),
      ...(verdict.refusal === null && verdict.readOnly ? { hiddenReadOnly: true as const } : {}),
    };
  }

  /**
   * Takes segment `index` of a live from its broadcaster.
   *
   * - `index === nextIndex`: stored under a fresh random name, counted, `lastSegmentAt` written.
   * - `index < nextIndex`: a repeat. The same bytes answer as the first time did (a lost answer
   *   retried); different bytes are a 409, never a replacement.
   * - `index > nextIndex`: out of order, 409 - the manifest is a gapless sequence.
   * - `nextIndex` reserved by an ingest still storing: 409 `LIVE_SEGMENT_IN_PROGRESS`.
   * - past the live's rate (`LIVE_SEGMENT_BURST`): 429 `LIVE_SEGMENT_TOO_FAST`;
   *   {@link LIVE_INGEST_MAX_CONCURRENT} ingests already running here: 503 `LIVE_INGEST_BUSY`.
   *
   * A live has no duration cap and no total byte budget (owner, 2026-10-31); the 4 MiB segment cap
   * and the rate above bound what it can take. After `endedAt`, 410. The
   * three steps - reserve, store, confirm - are in the class comment.
   */
  async ingest(
    broadcasterId: string,
    liveId: string,
    index: number,
    data: Buffer
  ): Promise<LiveIngestResult> {
    if (this.ingestsInFlight >= LIVE_INGEST_MAX_CONCURRENT) {
      // A signal, not a path: it means media-service is slow enough for ingests to pile up.
      this.logger.warn(
        `[LIVE] segment ${index} of ${liveId} refused: ${this.ingestsInFlight} ingests already storing`
      );
      throw new ServiceUnavailableException({ code: 'LIVE_INGEST_BUSY' });
    }
    this.ingestsInFlight += 1;
    try {
      return await this.ingestOnce(broadcasterId, liveId, index, data);
    } finally {
      this.ingestsInFlight -= 1;
    }
  }

  private async ingestOnce(
    broadcasterId: string,
    liveId: string,
    index: number,
    data: Buffer
  ): Promise<LiveIngestResult> {
    const sha256 = createHash('sha256').update(data).digest('hex');
    const step = await this.reserve(broadcasterId, liveId, index, sha256);
    if (step.kind === 'repeat') return step.result;
    if (step.kind === 'ended') throw liveEnded(step.endedAt, step.endReason);

    // NO TRANSACTION IS OPEN HERE: the reservation committed, and the store may take its time.
    // THE LIVE IS SAID OPEN TO REDIS NOW, beside the store and awaited before the reservation is
    // given up (the confirm, or the release): the reservation just read the live open, and while it
    // stands the purge keeps the row and its tombstone, so this write can never follow a purge -
    // an end that crossed it finds the tombstone and is not undone ({@link openToSeats}). It never
    // rejects. It runs beside the store, so the ingest slot is held longer only when Redis answers
    // slower than the store - a Redis that does not answer costs each segment up to the command
    // timeout and its retries. BOTH awaits below are load-bearing: an open still in flight after
    // the confirm or the release could land after the purge.
    const opening = this.openToSeats(liveId);
    try {
      await this.store.store(liveId, step.name, data);
    } catch (e) {
      this.logger.warn(
        `[LIVE] segment ${index} of ${liveId} not stored, reservation released: ${causeOf(e)}`
      );
      await opening;
      await this.release(liveId, step.name);
      throw new ServiceUnavailableException({ code: 'LIVE_STORE_UNAVAILABLE' });
    }
    await opening;

    const outcome = await this.confirm(liveId, index, step.name, data.length, sha256);
    if (outcome.kind === 'ended') {
      // The live ended while this segment was storing: nothing was recorded, and this was the store
      // its purge was waiting for - so the purge runs now rather than at the next sweep.
      await this.purgeBestEffort(liveId, 'after an ingest that met the end');
      throw liveEnded(outcome.endedAt, outcome.endReason);
    }
    // Segment 0 claimed the live's announcement in its own commit (WP-L7): the push goes after that
    // commit, NOT AWAITED - segment 0's answer and this ingest's slot do not wait for the audience
    // query and the fan-out. Once per live still holds: the claim is the commit, not this call.
    if (outcome.claimed) this.announceInBackground(liveId, outcome.claimed);
    // THE FEED CARD IS TOLD, NOT POLLING: the first stored segment puts the live on every list that may
    // carry it, whether or not its push was claimed (an association's slot may be taken).
    if (index === 0) this.signalListInBackground(liveId);
    this.trimInBackground(liveId);
    return outcome.result;
  }

  /**
   * Takes the live's PREVIEW IMAGE from its broadcaster (owner, 2026-11-07): a still frame sealed
   * under the POSTER key (`derivePosterKey`, HKDF of the live key - never the live key itself), stored
   * under the live's own prefix (`live/<id>/<random name>`) beside its segments - so the live's purge
   * deletes it with them and the orphan reaper sees it - and read through its OWN nginx location,
   * `/api/media/public/live-poster/`, over the segments' cache but in its own zones. It REPLACES the previous one, which is deleted once the
   * new one is recorded (a failed delete leaves it to the purge at the end).
   *
   * The same three steps as a segment, for the same reason (no lock and no pooled connection held
   * across the store): RESERVE (`posterPendingName`, committed), STORE, CONFIRM. The purge leaves a
   * live alone while either reservation is live, so no poster lands after its live's purge.
   *
   * Refusals: another member's live or none 404 `LIVE_NOT_FOUND`; ended 410; a poster still storing
   * 409 `LIVE_POSTER_IN_PROGRESS`; sooner than {@link LIVE_POSTER_MIN_INTERVAL_MS} after the last
   * stored one (the database's clock) 429 `LIVE_POSTER_TOO_FAST`; empty 400 `LIVE_POSTER_EMPTY`;
   * the store down 503 `LIVE_STORE_UNAVAILABLE`; and the ingests' shared bound 503 `LIVE_INGEST_BUSY`
   * - a poster is a store like a segment, so it counts against the same {@link LIVE_INGEST_MAX_CONCURRENT}.
   */
  async ingestPoster(
    broadcasterId: string,
    liveId: string,
    data: Buffer
  ): Promise<LivePosterResult> {
    if (data.length === 0) throw new BadRequestException({ code: 'LIVE_POSTER_EMPTY' });
    if (this.ingestsInFlight >= LIVE_INGEST_MAX_CONCURRENT) {
      this.logger.warn(
        `[LIVE_POSTER] ${liveId} refused: ${this.ingestsInFlight} ingests already storing`
      );
      throw new ServiceUnavailableException({ code: 'LIVE_INGEST_BUSY' });
    }
    this.ingestsInFlight += 1;
    try {
      return await this.ingestPosterOnce(broadcasterId, liveId, data);
    } finally {
      this.ingestsInFlight -= 1;
    }
  }

  private async ingestPosterOnce(
    broadcasterId: string,
    liveId: string,
    data: Buffer
  ): Promise<LivePosterResult> {
    const name = await this.reservePoster(broadcasterId, liveId);
    try {
      await this.store.store(liveId, name, data);
    } catch (e) {
      this.logger.warn(
        `[LIVE_POSTER] ${liveId}: poster not stored, reservation released: ${causeOf(e)}`
      );
      await this.releasePoster(liveId, name);
      throw new ServiceUnavailableException({ code: 'LIVE_STORE_UNAVAILABLE' });
    }
    const outcome = await this.confirmPoster(liveId, name);
    if (outcome.kind === 'ended') {
      // The live ended while the poster was storing: this was the store its purge waited for.
      await this.purgeBestEffort(liveId, 'after a poster that met the end');
      throw liveEnded(outcome.endedAt, outcome.endReason);
    }
    if (outcome.kind === 'lost') {
      // Stored under a name no row will ever name: deleted now, or by the purge at the end.
      await this.deletePosterObject(liveId, name, 'its reservation was taken over');
      throw new ConflictException({ code: 'LIVE_POSTER_RESERVATION_LOST' });
    }
    if (outcome.displaced !== null) {
      // The poster two rounds back. The latest PUT is covered (the previous one stays readable); a list
      // read before the PUT BEFORE it, fetched after this one, can still meet a 404 - a window bounded
      // below by LIVE_POSTER_MIN_INTERVAL_MS, and the expected gateway not-found on the client.
      await this.deletePosterObject(liveId, outcome.displaced, 'displaced');
    }
    this.logger.debug(`[LIVE_POSTER] ${liveId}: poster ${name} stored (${data.length} B)`);
    return { name, posterAt: outcome.posterAt };
  }

  /** Step one of a poster: the checks and the reservation, one short committed transaction. */
  private async reservePoster(broadcasterId: string, liveId: string): Promise<string> {
    return this.db.transaction(async (tx): Promise<string> => {
      const rows: {
        broadcasterId: string;
        endedAt: Date | null;
        endReason: LiveEndReason | null;
        reservationLive: boolean | null;
        tooSoon: boolean | null;
      }[] = await tx.query(
        `SELECT "broadcasterId", "endedAt", "endReason",
                "posterPendingAt" + $2 * interval '1 millisecond' > now() AS "reservationLive",
                "posterAt" + $3 * interval '1 millisecond' > now() AS "tooSoon"
           FROM lives WHERE id = $1 FOR UPDATE`,
        [liveId, LIVE_RESERVATION_TTL_MS, LIVE_POSTER_MIN_INTERVAL_MS]
      );
      const row = rows[0];
      if (!row) {
        await this.refuseIfCut(tx, liveId, broadcasterId, 'broadcaster');
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (row.broadcasterId !== broadcasterId) {
        this.logger.debug(`[LIVE_POSTER] refused: ${short(broadcasterId)} is not ${liveId}'s`);
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (row.endedAt) {
        this.logger.debug(`[LIVE_POSTER] ${liveId} refused: ended (${row.endReason})`);
        throw liveEnded(row.endedAt, row.endReason);
      }
      if (row.reservationLive === true) {
        this.logger.debug(`[LIVE_POSTER] ${liveId} refused: a poster is already being stored`);
        throw new ConflictException({ code: 'LIVE_POSTER_IN_PROGRESS' });
      }
      if (row.tooSoon === true) {
        this.logger.warn(`[LIVE_POSTER] ${liveId} refused: sooner than the poster interval`);
        throw new HttpException({ code: 'LIVE_POSTER_TOO_FAST' }, HttpStatus.TOO_MANY_REQUESTS);
      }
      const name = randomUUID();
      await tx.query(
        `UPDATE lives SET "posterPendingName" = $2, "posterPendingAt" = now() WHERE id = $1`,
        [liveId, name]
      );
      return name;
    });
  }

  /**
   * Step three of a poster, one short transaction: record it and clear the reservation, answering
   * the poster it replaced - unless the live ended meanwhile (`ended`: nothing recorded) or the
   * reservation is no longer this one's (`lost`: taken over as abandoned).
   */
  private async confirmPoster(
    liveId: string,
    name: string
  ): Promise<
    | { kind: 'stored'; displaced: string | null; posterAt: Date }
    | { kind: 'ended'; endedAt: Date | null; endReason: LiveEndReason | null }
    | { kind: 'lost' }
  > {
    return this.db.transaction(async (tx) => {
      const rows: {
        endedAt: Date | null;
        endReason: LiveEndReason | null;
        posterPendingName: string | null;
        posterName: string | null;
        posterPreviousName: string | null;
      }[] = await tx.query(
        `SELECT "endedAt", "endReason", "posterPendingName", "posterName", "posterPreviousName"
           FROM lives WHERE id = $1 FOR UPDATE`,
        [liveId]
      );
      const row = rows[0];
      if (!row) {
        this.logger.warn(`[LIVE_POSTER] ${liveId}: poster stored after its live was deleted`);
        const cut = await this.cutOf(tx, liveId);
        return {
          kind: 'ended' as const,
          endedAt: cut?.cutAt ?? null,
          endReason: cut ? 'cut' : null,
        };
      }
      if (row.endedAt) {
        await tx.query(
          `UPDATE lives SET "posterPendingName" = NULL, "posterPendingAt" = NULL
            WHERE id = $1 AND "posterPendingName" = $2`,
          [liveId, name]
        );
        this.logger.debug(`[LIVE_POSTER] ${liveId}: poster stored, but the live has ended`);
        return { kind: 'ended' as const, endedAt: row.endedAt, endReason: row.endReason };
      }
      if (row.posterPendingName !== name) {
        this.logger.warn(`[LIVE_POSTER] ${liveId}: its reservation was taken over`);
        return { kind: 'lost' as const };
      }
      const [stamped] = (await tx.query(
        `UPDATE lives SET "posterName" = $2, "posterAt" = now(),
                "posterPreviousName" = "posterName",
                "posterPendingName" = NULL, "posterPendingAt" = NULL
          WHERE id = $1 RETURNING "posterAt"`,
        [liveId, name]
      )) as [{ posterAt: Date }[], number];
      return {
        kind: 'stored' as const,
        displaced: row.posterPreviousName,
        posterAt: stamped[0].posterAt,
      };
    });
  }

  /** Clears a poster reservation whose store failed (only THIS one's). A failure waits out its age. */
  private async releasePoster(liveId: string, name: string): Promise<void> {
    try {
      await this.db.query(
        `UPDATE lives SET "posterPendingName" = NULL, "posterPendingAt" = NULL
          WHERE id = $1 AND "posterPendingName" = $2`,
        [liveId, name]
      );
    } catch (e) {
      this.logger.warn(
        `[LIVE_POSTER] ${liveId}: reservation ${name} not released, it expires with its age: ${causeOf(e)}`
      );
    }
  }

  /**
   * Deletes one poster object no row names any more. Best effort: a refusal leaves it under the
   * live's prefix, which the purge at the live's end deletes whole - so at most one stale image per
   * failure, for the live's lifetime, never past it. The WARN names the object: it is a real leak.
   */
  private async deletePosterObject(liveId: string, name: string, why: string): Promise<void> {
    try {
      const result = await this.store.deleteSegments(liveId, [name]);
      if (result.failed.length > 0) {
        this.logger.warn(
          `[LIVE_POSTER] ${liveId}: ${why} poster ${name} refused by the store, the purge takes it`
        );
      }
    } catch (e) {
      this.logger.warn(
        `[LIVE_POSTER] ${liveId}: ${why} poster ${name} not deleted, the purge takes it: ${causeOf(e)}`
      );
    }
  }

  /**
   * Starts the trim of a live AFTER the segment that asked for it has been answered: the ingest's
   * slot (`LIVE_INGEST_MAX_CONCURRENT`) and its latency never wait for a store delete of up to
   * {@link LIVE_TRIM_BATCH} objects. AT MOST ONE PER LIVE AT A TIME, in this process: a second ask
   * while one runs is dropped, which loses nothing - the rows to trim are re-selected from durable
   * state, so the very next segment (or the running pass's own next batch) finds whatever is left.
   * Two passes over the same rows would only race to delete the same objects.
   */
  private trimInBackground(liveId: string, untilDone = false): void {
    if (untilDone) {
      // A drain is already queued or running for this live: repeated switch-offs must not grow the chain.
      if (this.draining.has(liveId)) return;
      this.draining.add(liveId);
      // The switch-off's drain must not be dropped as a duplicate: it runs AFTER the pass in flight.
      const previous = this.trimming.get(liveId);
      const pending: Promise<void> = (async () => {
        try {
          await previous;
          await this.trimUntilDone(liveId);
        } catch (e) {
          // Nothing awaits this chain but `trimsSettled`: a rejection here would be unhandled.
          this.logger.error(
            `[LIVE_REPLAY] ${liveId}: the switched-off replay's drain failed - the next segment or the end's purge takes what is left: ${causeOf(e)}`
          );
        }
      })().finally(() => {
        this.draining.delete(liveId);
        this.forgetTrim(liveId, pending);
      });
      this.trimming.set(liveId, pending);
      return;
    }
    if (this.trimming.has(liveId)) {
      this.logger.debug(
        `[LIVE_TRIM] ${liveId}: a trim is already running, the next segment asks again`
      );
      return;
    }
    const pending: Promise<void> = this.trim(liveId)
      .then(() => undefined)
      .finally(() => this.forgetTrim(liveId, pending));
    this.trimming.set(liveId, pending);
  }

  /** Forgets a finished trim, only if it is still the one registered (a chained one may have replaced it). */
  private forgetTrim(liveId: string, finished: Promise<void>): void {
    if (this.trimming.get(liveId) === finished) this.trimming.delete(liveId);
  }

  /**
   * Trims a live whose replay was switched off until nothing is left behind its window, or until the
   * store refuses. Each pass deletes at least one row or ends the loop; segments still arriving are
   * one per `LIVE_SEGMENT_MIN_DURATION_MS`, far slower than a pass of `LIVE_TRIM_BATCH`. A refusal is
   * logged at ERROR with what is left: the next segment's trim and the end's purge take it, but until
   * then the organiser's withdrawn video is still stored.
   */
  private async trimUntilDone(liveId: string): Promise<void> {
    let deleted = 0;
    for (;;) {
      const pass = await this.trim(liveId);
      deleted += pass.deleted;
      if (pass.failed) {
        let left = 'an unknown number of';
        try {
          const rows: { left: string }[] = await this.db.query(
            `SELECT count(*) AS left FROM live_segments s JOIN lives l ON l.id = s."liveId"
              WHERE s."liveId" = $1 AND s."index" < l."nextIndex" - $2`,
            [liveId, LIVE_RETAINED_SEGMENTS]
          );
          left = rows[0].left;
        } catch (e) {
          this.logger.error(
            `[LIVE_REPLAY] ${liveId}: counting what the failed trim left behind failed too: ${causeOf(e)}`
          );
        }
        this.logger.error(
          `[LIVE_REPLAY] ${liveId}: the switched-off replay's trim is INCOMPLETE (${deleted} segment(s) deleted, ${left} still behind the window) - the next segment or the end's purge takes them`
        );
        return;
      }
      if (pass.deleted === 0) break;
    }
    this.logger.log(
      `[LIVE_REPLAY] ${liveId}: the switched-off replay's trim is done (${deleted} segment(s) deleted)`
    );
  }

  /** Resolves once every trim started so far has settled - a PROOF of completion for tests and shutdown. */
  async trimsSettled(): Promise<void> {
    while (this.trimming.size > 0) await Promise.all(this.trimming.values());
  }

  /**
   * THE TRIM: a running live keeps only its newest {@link LIVE_RETAINED_SEGMENTS} segments, so what
   * it stores never depends on how long it lasts (owner, 2026-10-31). Run after each confirmed
   * segment, AFTER its answer (see {@link trimInBackground}).
   *
   * IDEMPOTENT FROM DURABLE STATE, NOT FROM A CLOCK: the segments to trim are the `live_segments`
   * rows with `index < nextIndex - retained`, and a row is deleted only AFTER the store proved its
   * object gone. A crash between the store's delete and the row's, a refused delete or a media
   * outage leave the row, so the next pass finds it again (an absent object deletes without error).
   * `storedBytes` falls by exactly the bytes of the rows deleted, inside the same transaction.
   *
   * BEST EFFORT FOR THE INGEST: a failure is logged at `warn` and never fails the segment that was
   * just stored - the end's purge deletes the whole prefix whatever this left, so correctness never
   * rests on this pass; only the bound does, and it is re-asked by every segment.
   *
   * A LIVE THAT KEEPS A REPLAY (`keepsReplay`, written at its start; on an ended row the final
   * verdict, which the trim of an open live never meets) keeps its last
   * {@link LIVE_REPLAY_MAX_MS} instead (owner, 2026-11-09, D1): a segment goes only when it is behind
   * the window AND older than three hours before the newest segment, both by the segments' own
   * `createdAt` (the database clock), so what such a live stores is bounded by three hours, never by
   * how long it lasts.
   */
  private async trim(liveId: string): Promise<TrimPass> {
    try {
      // A live that keeps a replay keeps its last LIVE_REPLAY_MAX_MS too (D1): a segment goes only
      // when it is BOTH behind the window and older than three hours before the newest segment, by
      // the segments' own database times.
      const rows: { index: number; name: string }[] = await this.db.query(
        `SELECT s."index", s.name
           FROM live_segments s JOIN lives l ON l.id = s."liveId"
          WHERE s."liveId" = $1 AND s."index" < l."nextIndex" - $2
            AND (NOT l."keepsReplay" OR s."createdAt" < (
              SELECT max(newest."createdAt") FROM live_segments newest WHERE newest."liveId" = $1
            ) - $4 * interval '1 millisecond')
          ORDER BY s."index" ASC LIMIT $3`,
        [liveId, LIVE_RETAINED_SEGMENTS, LIVE_TRIM_BATCH, LIVE_REPLAY_MAX_MS]
      );
      if (rows.length === 0) return { deleted: 0, failed: false };
      const answer = await this.store.deleteSegments(
        liveId,
        rows.map((r) => r.name)
      );
      const gone = new Set(answer.deleted);
      const indexes = rows.filter((r) => gone.has(r.name)).map((r) => r.index);
      if (answer.failed.length > 0) {
        this.logger.warn(
          `[LIVE_TRIM] ${liveId}: the store refused ${answer.failed.length} of ${rows.length} segment(s) - asked again by the next segment`
        );
      }
      if (indexes.length === 0) return { deleted: 0, failed: true };
      const freed = await this.db.transaction(async (tx): Promise<number> => {
        const [deleted] = (await tx.query(
          `DELETE FROM live_segments WHERE "liveId" = $1 AND "index" = ANY($2::int[]) RETURNING bytes`,
          [liveId, indexes]
        )) as [{ bytes: number }[], number];
        const bytes = deleted.reduce((sum, r) => sum + Number(r.bytes), 0);
        if (bytes > 0) {
          await tx.query(
            `UPDATE lives SET "storedBytes" = GREATEST(0, "storedBytes" - $2::bigint) WHERE id = $1`,
            [liveId, bytes]
          );
        }
        return bytes;
      });
      this.logger.log(
        `[LIVE_TRIM] ${liveId}: trimmed ${indexes.length} segment(s) behind the window (${indexes[0]}..${indexes[indexes.length - 1]}), ${freed} B`
      );
      return { deleted: indexes.length, failed: answer.failed.length > 0 };
    } catch (e) {
      this.logger.warn(
        `[LIVE_TRIM] ${liveId}: the trim failed, asked again by the next segment: ${causeOf(e)}`
      );
      return { deleted: 0, failed: true };
    }
  }

  /**
   * Starts a claimed live's announcement and tracks it until it settles. `announce` logs its own
   * failures and never throws; a rejection reaching here would be a defect in it, so it is logged at
   * error rather than swallowed - and it never reaches the segment.
   */
  private announceInBackground(liveId: string, claimed: ClaimedLive): void {
    const pending = this.announcer
      .announce(liveId, claimed)
      .then(() => undefined)
      .catch((e: unknown) => {
        this.logger.error(`[LIVE_ANNOUNCE] ${liveId} announce threw: ${causeOf(e)}`);
      })
      .finally(() => this.announcements.delete(pending));
    this.announcements.add(pending);
  }

  /** Tells the accounts whose list now carries the live, tracked like an announcement; never throws. */
  private signalListInBackground(liveId: string): void {
    const pending = signalLiveListChanged(this.db, this.redis, liveId)
      .then(() => undefined)
      .finally(() => this.announcements.delete(pending));
    this.announcements.add(pending);
  }

  /**
   * Resolves once every announcement started so far has settled - a PROOF of completion, for a
   * shutdown and for the tests that read the push, never a delay.
   */
  async announcementsSettled(): Promise<void> {
    while (this.announcements.size > 0) await Promise.all(this.announcements);
  }

  /** Waits for the announcements and trims in flight before the module goes away. */
  async onModuleDestroy(): Promise<void> {
    await this.announcementsSettled();
    await this.trimsSettled();
  }

  /**
   * Step one of an ingest, ONE SHORT TRANSACTION: every check under the row lock, then the
   * reservation of `nextIndex` (`pendingName`, `pendingSha256`, `pendingAt`), committed before the
   * store is called. A reservation older than {@link LIVE_RESERVATION_TTL_MS} is one whose ingest
   * cannot still be waiting on its store (a crash, a lost release): it is taken over, with a warn.
   */
  private async reserve(
    broadcasterId: string,
    liveId: string,
    index: number,
    sha256: string
  ): Promise<IngestStep> {
    return this.db.transaction(async (tx): Promise<IngestStep> => {
      const rows: (LiveRow & {
        pendingName: string | null;
        reservationLive: boolean | null;
        allowance: number;
      })[] = await tx.query(
        `SELECT ${LIVE_COLUMNS}, "pendingName",
                "pendingAt" + $2 * interval '1 millisecond' > now() AS "reservationLive",
                ($3::int + floor(extract(epoch FROM now() - "startedAt") * 1000 / $4::int))::int
                  AS "allowance"
           FROM lives WHERE id = $1 FOR UPDATE`,
        [liveId, LIVE_RESERVATION_TTL_MS, LIVE_SEGMENT_BURST, LIVE_SEGMENT_MIN_DURATION_MS]
      );
      const row = rows[0];
      if (!row) {
        // A live STAFF CUT and already purged: its broadcaster is told why, as before the purge.
        await this.refuseIfCut(tx, liveId, broadcasterId, 'broadcaster');
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (row.broadcasterId !== broadcasterId) {
        this.logger.debug(`[LIVE] segment refused: ${short(broadcasterId)} is not ${liveId}'s`);
        // The same 404 as a live that does not exist: a write route is no oracle for one that does.
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (row.endedAt) {
        this.logger.debug(`[LIVE] segment ${index} refused: ${liveId} ended (${row.endReason})`);
        throw liveEnded(row.endedAt, row.endReason);
      }
      if (index < row.nextIndex) {
        const prior: { name: string; sha256: string }[] = await tx.query(
          `SELECT name, sha256 FROM live_segments WHERE "liveId" = $1 AND "index" = $2`,
          [liveId, index]
        );
        if (prior[0]?.sha256 === sha256) {
          this.logger.debug(`[LIVE] segment ${index} of ${liveId} repeated, same bytes`);
          return {
            kind: 'repeat',
            result: { index, name: prior[0].name, nextIndex: row.nextIndex },
          };
        }
        if (!prior[0]) {
          // The row was trimmed behind the window: a retry of an index that is gone, never a conflict
          // about bytes. The answer stays the conflict (the segment cannot be stored again).
          this.logger.debug(
            `[LIVE] segment ${index} of ${liveId} already trimmed (index below the window)`
          );
        } else {
          this.logger.warn(`[LIVE] segment ${index} of ${liveId} repeated with DIFFERENT bytes`);
        }
        throw new ConflictException({ code: 'LIVE_SEGMENT_CONFLICT', nextIndex: row.nextIndex });
      }
      if (index > row.nextIndex) {
        this.logger.debug(
          `[LIVE] segment ${index} of ${liveId} out of order (expected ${row.nextIndex})`
        );
        throw new ConflictException({
          code: 'LIVE_SEGMENT_OUT_OF_ORDER',
          nextIndex: row.nextIndex,
        });
      }
      if (row.pendingName !== null) {
        if (row.reservationLive) {
          this.logger.debug(`[LIVE] segment ${index} of ${liveId} is already being stored`);
          throw new ConflictException({
            code: 'LIVE_SEGMENT_IN_PROGRESS',
            nextIndex: row.nextIndex,
          });
        }
        this.logger.warn(
          `[LIVE] segment ${index} of ${liveId}: an abandoned reservation (${row.pendingName}) is taken over`
        );
      }
      if (index >= row.allowance) {
        this.logger.warn(
          `[LIVE] segment ${index} of ${liveId} refused: faster than the live's age allows (${row.allowance})`
        );
        throw new HttpException(
          { code: 'LIVE_SEGMENT_TOO_FAST', nextIndex: row.nextIndex },
          HttpStatus.TOO_MANY_REQUESTS
        );
      }
      const name = randomUUID();
      await tx.query(
        `UPDATE lives SET "pendingName" = $2, "pendingSha256" = $3, "pendingAt" = now()
          WHERE id = $1`,
        [liveId, name, sha256]
      );
      this.logger.debug(`[LIVE] segment ${index} of ${liveId} reserved as ${name}`);
      return { kind: 'reserved', name };
    });
  }

  /**
   * Step three of an ingest, ONE SHORT TRANSACTION: under the row lock, record the segment and clear
   * the reservation - unless the live ended meanwhile (the reservation is cleared, nothing recorded,
   * `'ended'`) or the reservation is no longer this ingest's (taken over as abandoned: 409).
   *
   * Segment 0 also CLAIMS the live's announcement (`announcedAt`, WP-L7) in this same transaction:
   * the first frame and the claim are one commit, so the announcement is decided by durable state and
   * by no second path. `claimed` is set only for the call that wrote the stamp - and, for an
   * association's live, only when the association's 6-hour slot is free too (WP-1b,
   * {@link LIVE_ASSOCIATION_ANNOUNCE_INTERVAL_HOURS}): the slot is taken in the same transaction, so
   * a live inside the window is stamped (never announced later) but not pushed.
   */
  private async confirm(
    liveId: string,
    index: number,
    name: string,
    bytes: number,
    sha256: string
  ): Promise<ConfirmOutcome> {
    return this.db.transaction(async (tx): Promise<ConfirmOutcome> => {
      // THE LOCK ORDER IS ASSOCIATION, THEN LIVE (durable-rules: the association is locked first).
      // Segment 0 may take the association's announcement slot below, and the account erasure locks
      // the user's associations before it updates their lives; taking the live first here would
      // invert that order and deadlock (40P01). `associationId` never changes, so it is read
      // before any lock.
      if (index === 0) await this.lockLiveAssociation(tx, liveId);
      const rows: {
        endedAt: Date | null;
        endReason: LiveEndReason | null;
        pendingName: string | null;
        nextIndex: number;
      }[] = await tx.query(
        `SELECT "endedAt", "endReason", "pendingName", "nextIndex" FROM lives WHERE id = $1 FOR UPDATE`,
        [liveId]
      );
      const row = rows[0];
      if (!row) {
        this.logger.warn(`[LIVE] segment ${index} of ${liveId} stored after its live was deleted`);
        const cut = await this.cutOf(tx, liveId);
        return {
          kind: 'ended',
          endedAt: cut?.cutAt ?? null,
          endReason: cut ? 'cut' : null,
        };
      }
      if (row.endedAt) {
        await tx.query(
          `UPDATE lives SET "pendingName" = NULL, "pendingSha256" = NULL, "pendingAt" = NULL
            WHERE id = $1 AND "pendingName" = $2`,
          [liveId, name]
        );
        this.logger.debug(`[LIVE] segment ${index} of ${liveId} stored, but the live has ended`);
        return { kind: 'ended', endedAt: row.endedAt, endReason: row.endReason };
      }
      if (row.pendingName !== name || row.nextIndex !== index) {
        this.logger.warn(
          `[LIVE] segment ${index} of ${liveId}: its reservation was taken over, nothing recorded`
        );
        throw new ConflictException({
          code: 'LIVE_SEGMENT_RESERVATION_LOST',
          nextIndex: row.nextIndex,
        });
      }
      await tx.query(
        `INSERT INTO live_segments ("liveId", "index", name, bytes, sha256)
         VALUES ($1, $2, $3, $4, $5)`,
        [liveId, index, name, bytes, sha256]
      );
      await tx.query(
        `UPDATE lives SET "nextIndex" = "nextIndex" + 1, "lastSegmentAt" = now(),
                "storedBytes" = "storedBytes" + $2,
                "pendingName" = NULL, "pendingSha256" = NULL, "pendingAt" = NULL
          WHERE id = $1`,
        [liveId, bytes]
      );
      this.logger.debug(`[LIVE] segment ${index} of ${liveId} stored (${bytes} B)`);
      let claimed: ClaimedLive | null = null;
      if (index === 0) {
        const [stamped] = (await tx.query(
          `UPDATE lives SET "announcedAt" = now()
            WHERE id = $1 AND "announcedAt" IS NULL
            RETURNING "broadcasterId", "associationId"`,
          [liveId]
        )) as [ClaimedLive[], number];
        claimed = stamped[0] ?? null;
        this.logger.debug(
          `[LIVE] ${liveId} ${claimed ? 'claimed for its announcement' : 'already announced'}`
        );
        if (claimed?.associationId) {
          claimed = await this.takeAssociationAnnounceSlot(tx, liveId, claimed);
        }
      }
      return { kind: 'stored', result: { index, name, nextIndex: index + 1 }, claimed };
    });
  }

  /**
   * Locks a live's association (`FOR NO KEY UPDATE`, the mode the slot's UPDATE needs) before
   * segment 0's confirm locks the live, so every path takes association -> live, as the account
   * erasure does. `associationId` is set at the start and never changes, so the unlocked read is
   * exact. A member's live, or a live already gone, locks nothing.
   */
  private async lockLiveAssociation(tx: EntityManager, liveId: string): Promise<void> {
    const [live] = (await tx.query(`SELECT "associationId" FROM lives WHERE id = $1`, [
      liveId,
    ])) as { associationId: string | null }[];
    if (!live?.associationId) return;
    this.logger.debug(
      `[LIVE] ${liveId} segment 0: locking association ${short(live.associationId)} before the live`
    );
    await tx.query(`SELECT 1 FROM associations WHERE id = $1 FOR NO KEY UPDATE`, [
      live.associationId,
    ]);
  }

  /**
   * WP-1b: takes the association's announcement slot inside segment 0's claim transaction, and
   * answers the claim to announce - or `null` when the association announced a live less than
   * {@link LIVE_ASSOCIATION_ANNOUNCE_INTERVAL_HOURS} hours ago, or is ARCHIVED (refused at `start`;
   * read again here because it may be archived between the start and the first frame). The
   * conditional UPDATE is the whole decision: its row lock orders two lives of one association, and
   * the instant is durable state on the association (a live row is deleted at its end, so it could
   * not hold it). The live itself is already stamped, so a refused slot is never announced later.
   * Times are the DATABASE's. LOCK ORDER: the association row is already held, taken by
   * {@link lockLiveAssociation} BEFORE the live's `FOR UPDATE`, so this UPDATE never inverts it.
   */
  private async takeAssociationAnnounceSlot(
    tx: EntityManager,
    liveId: string,
    claimed: ClaimedLive
  ): Promise<ClaimedLive | null> {
    const [taken] = (await tx.query(
      `UPDATE associations SET "lastLiveAnnouncedAt" = now()
        WHERE id = $1 AND NOT COALESCE(archived, false)
          AND ("lastLiveAnnouncedAt" IS NULL
               OR "lastLiveAnnouncedAt" <= now() - make_interval(hours => $2))
        RETURNING id`,
      [claimed.associationId, LIVE_ASSOCIATION_ANNOUNCE_INTERVAL_HOURS]
    )) as [{ id: string }[], number];
    if (taken.length > 0) return claimed;
    const association = short(String(claimed.associationId));
    const [previous] = (await tx.query(
      `SELECT "lastLiveAnnouncedAt" AS at, COALESCE(archived, false) AS archived
         FROM associations WHERE id = $1`,
      [claimed.associationId]
    )) as { at: Date | null; archived: boolean }[];
    if (!previous || previous.archived) {
      // Not the limit: the association is gone or was archived after the start refused neither.
      this.logger.warn(
        `[LIVE_ANNOUNCE] ${liveId} not announced: association ${association} ` +
          `${previous ? 'was archived during the live' : 'no longer exists'}`
      );
      return null;
    }
    // Expected and counted, not a fault: the limit doing its job.
    this.logger.log(
      `[LIVE_ANNOUNCE] ${liveId} not announced: association ${association} announced a live at ` +
        `${previous.at?.toISOString() ?? '?'}, less than ${LIVE_ASSOCIATION_ANNOUNCE_INTERVAL_HOURS} h ago`
    );
    return null;
  }

  /**
   * Clears a reservation whose store failed, so the same index is accepted at once. Only THIS
   * ingest's (`pendingName`). A failure here is logged and left to the reservation's age.
   */
  private async release(liveId: string, name: string): Promise<void> {
    try {
      await this.db.query(
        `UPDATE lives SET "pendingName" = NULL, "pendingSha256" = NULL, "pendingAt" = NULL
          WHERE id = $1 AND "pendingName" = $2`,
        [liveId, name]
      );
    } catch (e) {
      this.logger.warn(
        `[LIVE] ${liveId}: reservation ${name} not released, it expires with its age: ${causeOf(e)}`
      );
    }
  }

  /** {@link purgeEnded}, logged rather than thrown - the sweep finishes what this does not. */
  private async purgeBestEffort(liveId: string, when: string): Promise<void> {
    try {
      await this.purgeEnded(liveId);
    } catch (e) {
      this.logger.warn(`[LIVE] ${liveId}: purge ${when} failed, the sweep retries: ${causeOf(e)}`);
    }
  }

  /**
   * "SPEAKS FOR THIS LIVE" - THE ONE PREDICATE of a live's own side (owner, 2026-11-15, decision 7;
   * docs/wiki/moderation-authority.md): its broadcaster, or - for a live in an association's,
   * list's or institution's name - a holder of `POST_AS_ASSO` there, the very rule a post's
   * publisher is judged by (`PostsService.isPublisherOf`, through `mayAct`: no super-admin tier, no
   * platform admin). The end, a viewer's removal and the chat hide ask it, and the viewer screen is
   * served it (`viewerSpeaksFor`). It is the place's own act, NOT moderation: it records no cut and
   * no strike - the ladder stays the staff's.
   *
   * @returns the side the caller speaks as - `broadcaster`, or `association` for a holder who is not
   *   the broadcaster - or null.
   */
  async speaksFor(callerId: string, live: LiveOwners): Promise<LiveSide | null> {
    if (callerId && live.broadcasterId === callerId) return 'broadcaster';
    return (await this.holdsAssociationOf(callerId, live)) ? 'association' : null;
  }

  /**
   * Whether `callerId` holds `POST_AS_ASSO` in the association live `live` spoke for - "the bureau"
   * of the moderation grid, its broadcaster included when they still hold it. False for a member's
   * own live. The after-the-end hide asks it alone (decision 18 names the bureau, not the
   * broadcaster of a personal live); everything else asks {@link speaksFor}.
   */
  async holdsAssociationOf(callerId: string, live: LiveOwners): Promise<boolean> {
    if (!callerId || !live.associationId) return false;
    const holds = await this.associations.mayAct(
      callerId,
      live.associationId,
      AssociationPermissionFlag.POST_AS_ASSO
    );
    this.logger.debug(
      `[LIVE] ${short(callerId)} ${holds ? 'holds' : 'does not hold'} POST_AS_ASSO in ${short(live.associationId)}`
    );
    return holds;
  }

  /** Reports a hide after the end closed (decision 18): whoever may act on them recounts. */
  reportsClosed(reportIds: string[]): void {
    if (reportIds.length > 0) void this.tellAdminQueues({ queue: 'moderation', reportIds });
  }

  /**
   * Ends a live, by whoever speaks for it ({@link speaksFor}): its broadcaster (`endReason`
   * `broadcaster`), or a holder of its association (`association`: the broadcaster's screen says the
   * association ended it, never who). Both are the same ordinary end - the replay verdict included -
   * and neither records a cut. Idempotent WHILE THE ROW EXISTS: an ended live answers its end again.
   * The segments and the row are deleted at once (L3) - a viewer still seated (owed the segments its
   * last manifest named), a store that refuses, or a segment still storing, leaves them to the sweep
   * ({@link purgeEnded}) - and once the row is gone a repeated end is a 404 `LIVE_NOT_FOUND`, which
   * the client reads as "ended and deleted": nothing keeps a deleted live's end (no replay, L3).
   * Anyone who does not speak for the live gets the same 404: the route is no oracle.
   */
  async end(callerId: string, liveId: string): Promise<LiveEndResult> {
    // The owners are read unlocked to decide WHO may end: `associationId` never changes, and
    // `broadcasterId` changes only to the erased tombstone, whose live the UPDATE below finds ended.
    const owners: LiveOwners[] = await this.db.query(
      `SELECT "broadcasterId", "associationId"::text FROM lives WHERE id = $1`,
      [liveId]
    );
    const side = owners[0] ? await this.speaksFor(callerId, owners[0]) : null;
    type EndedRow = { id: string; endedAt: Date; endReason: LiveEndReason } & Parameters<
      typeof endFacts
    >[0];
    // An UPDATE ... RETURNING answers `[rows, affected]` through TypeORM's postgres driver.
    // A holder ending the live for its association is a place owner's act its bureau reads
    // (decision 13), journaled in the end's transaction; the broadcaster ending their own is not.
    const [rows] = side
      ? await this.db.transaction(async (tx) => {
          const answer = (await tx.query(
            `UPDATE lives SET "endedAt" = now(), "endReason" = $2,
                    "keepsReplay" = "keepsReplay" AND ${replayLongEnoughSql('$3')}
              WHERE id = $1 AND "endedAt" IS NULL
              RETURNING id, "endedAt", "endReason", ${END_FACTS_SQL}`,
            [liveId, side, LIVE_REPLAY_MIN_MS]
          )) as [EndedRow[], number];
          if (side === 'association' && answer[0].length > 0) {
            await journalModerationAct(tx, {
              act: 'live_ended',
              capacity: 'owner',
              actorId: callerId,
              target: { kind: 'live', id: liveId },
            });
          }
          return answer;
        })
      : [[] as EndedRow[]];
    const first = rows[0];
    let ended: LiveEndResult | undefined = first && {
      id: first.id,
      endedAt: first.endedAt,
      endReason: first.endReason,
      keepsReplay: first.keepsReplay,
    };
    if (!ended) {
      const current: LiveRow[] = await this.db.query(
        `SELECT ${LIVE_COLUMNS} FROM lives WHERE id = $1`,
        [liveId]
      );
      const row = current[0];
      if (!row) {
        // A live STAFF CUT and purged keeps its cut (`live_cuts`): an end by its own side is
        // answered with it, so the screen says why rather than "ended and deleted".
        const cut = await this.cutOf(this.db.manager, liveId);
        if (cut && (await this.speaksFor(callerId, cut))) {
          this.logger.debug(`[LIVE] end of ${liveId} answered from its cut (${cut.liveEndReason})`);
          return {
            id: liveId,
            endedAt: cut.liveEndedAt,
            endReason: cut.liveEndReason,
            keepsReplay: false,
          };
        }
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (!side) {
        this.logger.debug(`[LIVE] end refused: ${short(callerId)} does not speak for ${liveId}`);
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      // Ended already (by an earlier call, the sweep, a cut, an erasure): the same fact, answered
      // again. On an ENDED row `keepsReplay` IS the final verdict - every end writes it (this one, the
      // sweep's `endDue`, a cut, an erasure) - so the column is read, never recomputed.
      ended = {
        id: row.id,
        endedAt: row.endedAt!,
        endReason: row.endReason!,
        keepsReplay: row.keepsReplay,
      };
      this.logger.debug(`[LIVE] end of ${liveId} repeated (${row.endReason})`);
    } else if (side === 'broadcaster') {
      this.logger.log(`[LIVE] ${liveId} ended by its broadcaster, ${endFacts(first)}`);
    } else {
      this.logger.log(
        `[LIVE] ${liveId} ended by ${short(callerId)} for its association, ${endFacts(first)}`
      );
    }
    await this.purgeBestEffort(liveId, 'at end');
    return ended;
  }

  /**
   * Removes a viewer from a live, by whoever speaks for it ({@link speaksFor}: its broadcaster, or a
   * holder of its association - decision 7). Idempotent. Nobody removes themselves, nobody removes
   * the broadcaster from their own live (400 `LIVE_VIEWER_IS_BROADCASTER`, asked once the caller is
   * known to speak for it), and an ended live has nobody left to remove.
   */
  async removeViewer(
    callerId: string,
    liveId: string,
    viewerId: unknown
  ): Promise<{ liveId: string; viewerId: string }> {
    if (typeof viewerId !== 'string' || viewerId.trim() === '' || viewerId.length > 255) {
      throw new BadRequestException({ code: 'LIVE_VIEWER_INVALID' });
    }
    const viewer = viewerId.trim().toLowerCase();
    if (viewer === callerId) throw new BadRequestException({ code: 'LIVE_VIEWER_IS_SELF' });
    // Who speaks for the live is asked BEFORE its row lock: `mayAct` reads memberships through its
    // own connection, which must not run while this request holds the lock.
    const owners: LiveOwners[] = await this.db.query(
      `SELECT "broadcasterId", "associationId"::text FROM lives WHERE id = $1`,
      [liveId]
    );
    const side = owners[0] ? await this.speaksFor(callerId, owners[0]) : null;
    await this.db.transaction(async (tx) => {
      const rows: LiveRow[] = await tx.query(
        `SELECT ${LIVE_COLUMNS} FROM lives WHERE id = $1 FOR UPDATE`,
        [liveId]
      );
      const row = rows[0];
      if (!row) throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      if (!side || (side === 'broadcaster' && row.broadcasterId !== callerId)) {
        this.logger.debug(
          `[LIVE] removal refused: ${short(callerId)} does not speak for ${liveId}`
        );
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (viewer === row.broadcasterId) {
        this.logger.debug(`[LIVE] removal refused on ${liveId}: the broadcaster is not a viewer`);
        throw new BadRequestException({ code: 'LIVE_VIEWER_IS_BROADCASTER' });
      }
      if (row.endedAt) throw liveEnded(row.endedAt, row.endReason);
      const inserted: unknown[] = await tx.query(
        `INSERT INTO live_removed_viewers ("liveId", "viewerId") VALUES ($1, $2)
         ON CONFLICT DO NOTHING RETURNING "viewerId"`,
        [liveId, viewer]
      );
      // The place owner's act its bureau reads (decision 13); a repeat removal is no new act.
      if (inserted.length > 0) {
        await journalModerationAct(tx, {
          act: 'live_viewer_removed',
          capacity: 'owner',
          actorId: callerId,
          target: { kind: 'user', id: viewer, inLive: liveId },
        });
      }
    });
    this.logger.log(
      `[LIVE] ${liveId}: viewer ${short(viewer)} removed by ${short(callerId)} (${side})`
    );
    // The removal is the row above. Redis is told now, the bar and the seat's release in ONE script,
    // so a key read that passed the watch rule before the commit takes no seat after it. A failure
    // leaves the seat to its lease and the bar to the next segment's {@link openToSeats}; the removed
    // viewer's next poll is refused 403 by the row either way.
    await this.seats.bar(liveId, viewer).catch((e: unknown) => {
      this.logger.warn(
        `[LIVE_SEAT] ${liveId}: removed viewer not barred in Redis, its seat left to its lease: ${String(e)}`
      );
    });
    return { liveId, viewerId: viewer };
  }

  /**
   * THE STAFF CUT (WP-L8, D6): the live equivalent of a moderator deleting a post. The caller's
   * moderator standing is checked by the controller (`isContentModerator`, the posts predicate).
   *
   * ONE TRANSACTION, under the live's row lock - the lock every segment, end and removal takes, so a
   * cut is ordered against them by PostgreSQL rather than reconciled afterwards:
   *
   * 1. the cut is RECORDED in `live_cuts` (once per live: a repeat answers the first cut);
   * 2. an OPEN live is ENDED with `endReason = 'cut'` - from then on its key and manifest answer
   *    `410 LIVE_ENDED` with `endReason: 'cut'`, its broadcaster's next segment too, and it leaves
   *    `GET /api/lives`; a live already ended KEEPS its reason, before the purge and after it (the
   *    cut row copies it) - the cut is still recorded, so a broadcaster ending their live as the
   *    moderator presses does not escape the record, nor the ladder;
   * 3. its STRIKE is fixed on the row (WP-L8b): 1 + the broadcaster's other cuts on record, counted
   *    under the account's standing lock (`live-strikes.ts`), taken BEFORE the row lock as a start
   *    takes it. Strike 1 is the warning, strike 2 and later suspend the right to broadcast for
   *    `LIVE_SUSPENSION_MS`; from `LIVE_WITHDRAWAL_FROM_CUTS` cuts on record the answer says a
   *    withdrawal is due - staff decide it ({@link withdraw}), the code never does;
   * 4. every PENDING report on the LIVE is marked `reviewed` by this moderator - the report's own
   *    trail. A reported chat LINE of it is not: it is a report about its author, answered apart.
   *
   * After the commit: the purge (seats released, segments and row deleted - or left to the sweep
   * while a segment is storing, whose confirm then purges), and the broadcaster's in-app notice
   * ({@link notifyCut}: the warning or the suspension).
   *
   * 400 `LIVE_CUT_REASON_INVALID` / `LIVE_CUT_DETAILS_INVALID`; 404 `LIVE_NOT_FOUND` for a live with
   * no row and no cut (absent, or ended and already purged - nothing is left to cut); 410
   * `LIVE_ENDED` with `endReason: 'erased'` for a live whose broadcaster's account was erased (no
   * cut is recorded: the erased all share one id, which would pool them as one offender).
   */
  async cut(
    reviewerId: string,
    liveId: string,
    input: { reason?: unknown; details?: unknown },
    isGlobalAdmin = false
  ): Promise<LiveCutResult> {
    this.logger.debug(`[LIVE_CUT] ${liveId} asked by ${short(reviewerId)}`);
    const { reason, details } = parseModerationNote(input);

    let replayEnded = false;
    /** The live's pending reports this cut closed, so their moderators recount. */
    let closedReportIds: string[] = [];
    const result = await this.db.transaction(async (tx): Promise<LiveCutResult> => {
      replayEnded = false;
      // THE STANDING LOCK FIRST, the row lock second - the order a start takes them too, so the two
      // never wait on each other in a cycle. The broadcaster is read unlocked to name the lock: it
      // only ever changes to the erased tombstone, which the locked read below refuses anyway.
      const owner: { broadcasterId: string }[] = await tx.query(
        `SELECT "broadcasterId" FROM lives WHERE id = $1`,
        [liveId]
      );
      if (owner[0]) await lockStanding(tx, owner[0].broadcasterId);
      const rows: LiveRow[] = await tx.query(
        `SELECT ${LIVE_COLUMNS} FROM lives WHERE id = $1 FOR UPDATE`,
        [liveId]
      );
      const row = rows[0];
      if (!row) {
        const earlier = await this.cutOf(tx, liveId);
        if (!earlier) throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
        this.logger.debug(`[LIVE_CUT] ${liveId} was cut already (row purged)`);
        return {
          liveId,
          broadcasterId: earlier.broadcasterId,
          reason: earlier.reason,
          cutAt: earlier.cutAt,
          endReason: earlier.liveEndReason,
          newlyCut: false,
          priorCuts: await otherCutsOnRecord(tx, earlier.broadcasterId, liveId),
          strike: earlier.strike,
          consequence: consequenceOf(earlier.strike),
          standing: await standingOf(tx, earlier.broadcasterId),
        };
      }
      // AN ERASED BROADCASTER'S LIVE IS NOT CUT: every erased account shares DELETED_ACCOUNT, so a
      // cut recorded under it would pool every deleted member into ONE repeat offender. The erasure
      // already ended the live; the answer is the one a viewer gets.
      if (row.broadcasterId === DELETED_ACCOUNT || row.endReason === 'erased') {
        this.logger.log(`[LIVE_CUT] ${liveId} refused: its broadcaster's account was erased`);
        throw liveEnded(row.endedAt, row.endReason ?? 'erased');
      }
      // An OPEN live is ended by the cut; an ENDED one keeps its end - the cut records the decision
      // and rewrites nothing, so the answer before the purge and after it (from `live_cuts`) agree.
      let liveEndedAt = row.endedAt;
      let endReason = row.endReason as Exclude<LiveEndReason, 'erased'> | null;
      if (!liveEndedAt) {
        const [ended] = (await tx.query(
          `UPDATE lives SET "endedAt" = now(), "endReason" = 'cut'
            WHERE id = $1 AND "endedAt" IS NULL
            RETURNING "endedAt"`,
          [liveId]
        )) as [{ endedAt: Date }[], number];
        liveEndedAt = ended[0].endedAt;
        endReason = 'cut';
      }
      // A cut live never leaves a replay: its verdict is written FALSE here, in the cut's own
      // transaction, open or already ended (the column's meaning on an ended row: the final verdict).
      await tx.query(`UPDATE lives SET "keepsReplay" = false WHERE id = $1`, [liveId]);
      // THE STRIKE (WP-L8b): 1 + the broadcaster's other cuts on record, counted under the standing
      // lock and FIXED on the row - the ladder's durable state.
      const priorCuts = await otherCutsOnRecord(tx, row.broadcasterId, liveId);
      // An INSERT ... RETURNING answers its rows alone (an UPDATE answers `[rows, affected]`).
      const inserted: { cutAt: Date; strike: number }[] = await tx.query(
        `INSERT INTO live_cuts ("liveId", "broadcasterId", "associationId", "reviewerId", reason,
                                details, "liveStartedAt", "liveEndedAt", "liveEndReason", strike)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT ("liveId") DO NOTHING
         RETURNING "cutAt", strike`,
        [
          liveId,
          row.broadcasterId,
          row.associationId,
          reviewerId,
          reason,
          details,
          row.startedAt,
          liveEndedAt,
          endReason,
          priorCuts + 1,
        ]
      );
      const newlyCut = inserted.length > 0;
      // A cut of a live already published as a replay ends the replay in the same transaction
      // (docs/wiki/live-replays.md: a CUT of the live stays a cut, with its strike; a deletion of the
      // replay POST by staff is not one - D7). The worker deletes the post, then the sweep the live.
      replayEnded = await this.expireReplay(liveId, 'removed', tx);
      const cut = newlyCut
        ? { reason: reason as LiveCutReason, cutAt: inserted[0].cutAt, strike: inserted[0].strike }
        : (await this.cutOf(tx, liveId))!;
      if (newlyCut) {
        // The act its peers read (decision 13), in the cut's transaction; a repeat is no new act.
        await journalModerationAct(tx, {
          act: 'live_cut',
          capacity: staffCapacity(isGlobalAdmin),
          actorId: reviewerId,
          target: { kind: 'live', id: liveId },
          reason: noteText(reason, details),
        });
        // The report's own trail, as a moderator closing it by hand would leave it.
        const [closed] = (await tx.query(
          `UPDATE content_reports SET status = 'reviewed', "reviewedBy" = $2, "reviewedAt" = now()
            WHERE "contentType" = 'live' AND "contentId" = $1 AND status = 'pending' RETURNING id`,
          [liveId, reviewerId]
        )) as [{ id: string }[], number];
        // Each report the cut closes is a review its peers read, as `closeReportsAsStaff` journals.
        for (const r of closed) {
          await journalModerationAct(tx, {
            act: 'report_reviewed',
            capacity: staffCapacity(isGlobalAdmin),
            actorId: reviewerId,
            target: { kind: 'report', id: r.id },
          });
        }
        closedReportIds = closed.map((r) => r.id);
      }
      return {
        liveId,
        broadcasterId: row.broadcasterId,
        reason: cut.reason,
        cutAt: cut.cutAt,
        endReason: endReason!,
        newlyCut,
        priorCuts,
        strike: cut.strike,
        consequence: consequenceOf(cut.strike),
        standing: await standingOf(tx, row.broadcasterId),
      };
    });

    if (result.newlyCut) {
      this.logger.log(
        `[LIVE_CUT] ${liveId} cut by ${short(reviewerId)} reason=${result.reason} ` +
          `broadcaster=${short(result.broadcasterId)} end=${result.endReason} priorCuts=${result.priorCuts} ` +
          `strike=${result.strike} consequence=${result.consequence}` +
          (result.standing.withdrawalDue ? ' withdrawalDue' : '')
      );
      await this.notifyCut(result);
    }
    if (closedReportIds.length > 0) {
      void this.tellAdminQueues({ queue: 'moderation', reportIds: closedReportIds });
    }
    if (replayEnded) await this.replayFeedsChanged(liveId, 'a cut ended its replay');
    await this.purgeBestEffort(liveId, 'after a cut');
    return result;
  }

  /**
   * The broadcaster's in-app notice of a NEW cut, by its consequence on the ladder (WP-L8b):
   *
   * - `live_suspended` from strike 2 on - always, whether the cut ended the live or recorded the
   *   decision on a live already ended: a suspension the member is not told of is one they meet as
   *   a bare refusal. Its end is `GET /api/lives/standing`'s.
   * - `live_cut` at strike 1 (the WARNING) when the cut ended the live. A cut of a live its
   *   broadcaster had already ended is still strike 1 on record and is not notified: the notice says
   *   moderators stopped the live, which they did not.
   *
   * `text` the reason CODE (the client words it), no actor (`''`, as an anonymous post's notice:
   * which moderator cut is not the broadcaster's to read). AND A PUSH, through the same call
   * (`social_live_cut` / `social_live_suspended`, fixed sentences the device words), whose tap opens
   * the notifications list (`NOTIFICATIONS_TARGET`): the live is deleted, so there is no page of it
   * to open. The broadcaster's own screen is told at once anyway, by the 410 its next segment gets;
   * the push is for the broadcaster who already left it. Best-effort: the cut is already durable.
   */
  private async notifyCut(cut: LiveCutResult): Promise<void> {
    if (cut.broadcasterId === DELETED_ACCOUNT) return;
    const type =
      cut.consequence === 'suspended'
        ? 'live_suspended'
        : cut.endReason === 'cut'
          ? 'live_cut'
          : null;
    if (type === null) {
      this.logger.debug(`[LIVE_CUT] ${cut.liveId}: strike 1 on a live already ended - no notice`);
      return;
    }
    this.logger.debug(`[LIVE_CUT] ${cut.liveId}: ${type} notice and push to the broadcaster`);
    try {
      await this.notifications.createNotification({
        recipientId: cut.broadcasterId,
        type,
        postId: cut.liveId,
        actorId: '',
        actorName: '',
        text: cut.reason,
        pushData: { target: NOTIFICATIONS_TARGET },
      });
    } catch (e) {
      this.logger.warn(
        `[LIVE_CUT] ${cut.liveId}: the broadcaster's notice was not written: ${causeOf(e)}`
      );
    }
  }

  /**
   * The cut of a live, if staff cut it - read once the live's own row may be gone. Public for the
   * chat's hide (`LiveChatService`), which answers a cut-then-purged live as every route does.
   */
  async cutOf(manager: EntityManager, liveId: string): Promise<CutRecord | null> {
    const rows: CutRecord[] = await manager.query(
      `SELECT ${CUT_COLUMNS} FROM live_cuts WHERE "liveId" = $1`,
      [liveId]
    );
    return rows[0] ?? null;
  }

  /**
   * A live with NO ROW that staff cut: throws its `410 LIVE_ENDED` (`endReason: 'cut'`) to the
   * broadcaster, and to a viewer the live would have been VISIBLE to (the rule of a post, asked of
   * the cut's own copy of the broadcaster and association) with no block between them - so the cut
   * tells nobody else that the live existed, as the 404 before the end does. Returns otherwise. Public
   * for the chat's writes (`LiveChatService`), so a message on a cut-then-purged live answers the same.
   */
  async refuseIfCut(
    manager: EntityManager,
    liveId: string,
    callerId: string,
    as: 'broadcaster' | 'viewer'
  ): Promise<void> {
    const rows: (CutRecord & { visible: boolean })[] = await manager.query(
      `SELECT ${CUT_COLUMNS}, ${liveVisibleToViewerSql('live_cuts', '$2')} AS visible
         FROM live_cuts WHERE "liveId" = $1`,
      [liveId, callerId]
    );
    const cut = rows[0];
    if (!cut) return;
    const own = cut.broadcasterId === callerId;
    if (as === 'broadcaster' ? !own : !own && cut.visible !== true) return;
    if (!own && (await isBlockedBetween(manager, callerId, cut.broadcasterId))) return;
    this.logger.debug(`[LIVE] ${liveId} answered as cut to ${short(callerId)}`);
    throw liveEnded(cut.liveEndedAt, cut.liveEndReason);
  }

  /**
   * THE REPLAYS' TOTAL CAP (owner, 2026-11-09, decision D5; docs/wiki/live-replays.md): while the
   * bytes of every replay still showing pass `capBytes` (`LIVE_REPLAY_TOTAL_MAX_GB`, default 20 GB),
   * the OLDEST - the smallest `expiresAt`, then the post id - is ended now ({@link expireReplay},
   * `cap`), recorded in `live_replay_cap_evictions` for the admin storage panel, and reported at WARN
   * under the stable tag `[LIVE_REPLAY_CAP]`: a cap reached is the admins' signal, never a silent loss.
   *
   * TERMINATION FROM A PROOF: each round ends one replay still showing, so the set strictly shrinks
   * and the loop stops at or under the cap. ONE ROUND AT A TIME across replicas: each round runs under
   * one transaction-scoped advisory lock, so two sweeps never evict two replays for one excess. The
   * bytes are the live's `storedBytes`, the counter every store and trim moves in its own transaction.
   */
  async enforceReplayCap(capBytes = this.replayCapBytes): Promise<LiveReplayEviction[]> {
    const evicted: LiveReplayEviction[] = [];
    for (;;) {
      const round = await this.db.transaction(async (tx) => {
        await tx.query(`SELECT pg_advisory_xact_lock(hashtextextended('live_replay_cap', 0))`);
        // The window sum is taken over every replay showing BEFORE the LIMIT keeps the oldest one.
        const rows: { liveId: string; bytes: string; totalBytes: string }[] = await tx.query(
          `SELECT l.id AS "liveId", l."storedBytes" AS bytes,
                  sum(l."storedBytes") OVER () AS "totalBytes"
             FROM posts p JOIN lives l ON l.id = p."liveId"
            WHERE p.kind = 'replay' AND p."expiresAt" > now()
            ORDER BY p."expiresAt" ASC, p.id ASC
            LIMIT 1`
        );
        const oldest = rows[0];
        if (!oldest || Number(oldest.totalBytes) <= capBytes) return null;
        const eviction: LiveReplayEviction = {
          liveId: oldest.liveId,
          bytes: Number(oldest.bytes),
          totalBytes: Number(oldest.totalBytes),
        };
        await this.expireReplay(eviction.liveId, 'cap', tx);
        await tx.query(
          `INSERT INTO live_replay_cap_evictions ("liveId", bytes, "totalBytes", "capBytes")
           VALUES ($1, $2, $3, $4)`,
          [eviction.liveId, eviction.bytes, eviction.totalBytes, capBytes]
        );
        return eviction;
      });
      if (!round) break;
      await this.replayFeedsChanged(round.liveId, 'the cap ended its replay');
      this.logger.warn(
        `[LIVE_REPLAY_CAP] ${round.liveId}: replay ended early, ${round.bytes}B of ${round.totalBytes}B over the ${capBytes}B cap`
      );
      evicted.push(round);
    }
    return evicted;
  }

  /** Deletes the cap evictions older than {@link LIVE_REPLAY_EVICTION_KEEP_DAYS}: the record's lifetime. */
  async pruneReplayEvictions(): Promise<number> {
    const [, affected] = (await this.db.query(
      `DELETE FROM live_replay_cap_evictions WHERE "evictedAt" <= now() - $1 * interval '1 day'`,
      [LIVE_REPLAY_EVICTION_KEEP_DAYS]
    )) as [unknown, number];
    if (affected > 0) this.logger.log(`[LIVE_GC] ${affected} replay cap eviction record(s) pruned`);
    return affected;
  }

  /** Deletes the cuts past their "expiresAt" - the record's whole lifetime, stamped at the cut (migration 268; 90 days by default). */
  async pruneCuts(): Promise<number> {
    const [, affected] = (await this.db.query(
      // The column alone on its side, so `IDX_live_cuts_expires_at` serves the predicate.
      `DELETE FROM live_cuts WHERE "expiresAt" <= now()`
    )) as [unknown, number];
    if (affected > 0) this.logger.log(`[LIVE_GC] ${affected} cut(s) past their retention deleted`);
    return affected;
  }

  /**
   * ERASES THE REPORTED CHAT LINES WHOSE TIME IS UP (WP-L8b; owner, 2026-10-20) - one rule on
   * durable state, two halves: a line whose report is no longer `pending` (handled: reviewed or
   * dismissed), and a line kept {@link LIVE_CHAT_REPORT_MAX_KEEP_MS}, handled or NOT. The second is
   * a commitment broken - nobody answered the report in 90 days - so it logs at `warn` with its count.
   * A deleted report takes its line by the foreign key's cascade.
   */
  async pruneReportedChatLines(): Promise<number> {
    const [, handled] = (await this.db.query(
      `DELETE FROM live_chat_reported_lines k
        WHERE NOT EXISTS (SELECT 1 FROM content_reports r
                           WHERE r.id = k."reportId" AND r.status = 'pending')`
    )) as [unknown, number];
    const [, bounded] = (await this.db.query(
      // The column alone on its side, so `live_chat_reported_lines_kept_at_idx` serves it.
      `DELETE FROM live_chat_reported_lines
        WHERE "keptAt" <= now() - $1::float8 * interval '1 millisecond'`,
      [LIVE_CHAT_REPORT_MAX_KEEP_MS]
    )) as [unknown, number];
    if (handled > 0) {
      this.logger.log(
        `[LIVE_GC] ${handled} reported chat line(s) erased: their report was handled`
      );
    }
    if (bounded > 0) {
      this.logger.warn(
        `[LIVE_GC] ${bounded} reported chat line(s) erased UNHANDLED: their report waited the ` +
          `${LIVE_CHAT_REPORT_MAX_KEEP_MS / 86_400_000}-day bound`
      );
    }
    return handled + bounded;
  }

  /** The caller's own standing with the right to broadcast (`GET /api/lives/standing`). */
  async standing(userId: string): Promise<Omit<LiveStanding, 'withdrawalDue'>> {
    const { cutsOnRecord, suspendedUntil, withdrawnAt } = await standingOf(this.db.manager, userId);
    return { cutsOnRecord, suspendedUntil, withdrawnAt };
  }

  /**
   * STAFF WITHDRAW AN ACCOUNT'S RIGHT TO BROADCAST (the ladder's 3rd step, owner 2026-10-20: a
   * person's decision). Allowed once {@link LIVE_WITHDRAWAL_FROM_CUTS} cuts are on record, else 409
   * `LIVE_WITHDRAWAL_NOT_DUE` with the count - the ladder is the owner's, and a moderator who wants
   * an account silenced sooner has the mute. Idempotent: a repeat answers the first withdrawal with
   * `newlyWithdrawn: false`. An open live of the account is NOT ended by it: that is a cut.
   * The member is told by a `live_withdrawn` notice (reason code, no actor) and its push
   * (`social_live_withdrawn`, opening the notifications list).
   */
  async withdraw(
    reviewerId: string,
    userId: string,
    input: { reason?: unknown; details?: unknown },
    isGlobalAdmin = false
  ): Promise<{
    userId: string;
    reason: LiveCutReason;
    withdrawnAt: Date;
    newlyWithdrawn: boolean;
    cutsOnRecord: number;
  }> {
    const { reason, details } = parseModerationNote(input);
    const target = parseAccountId(userId);
    const result = await this.db.transaction(async (tx) => {
      await lockStanding(tx, target);
      // The cuts the withdrawal rests on, held FOR SHARE: an account erasure deletes them BEFORE it
      // deletes the withdrawal rows, so it either waits for this commit (and its later DELETE then
      // sees the row written here) or has deleted them first (and the count below, a new
      // statement, reads them gone and refuses). Never a withdrawal row left behind an erasure.
      await tx.query(`SELECT 1 FROM live_cuts WHERE "broadcasterId" = $1 FOR SHARE`, [target]);
      const standing = await standingOf(tx, target);
      const existing: { reason: LiveCutReason; withdrawnAt: Date }[] = await tx.query(
        `SELECT reason, "withdrawnAt" FROM live_broadcast_withdrawals WHERE "userId" = $1`,
        [target]
      );
      if (existing[0]) {
        return { ...existing[0], newlyWithdrawn: false, cutsOnRecord: standing.cutsOnRecord };
      }
      if (standing.cutsOnRecord < LIVE_WITHDRAWAL_FROM_CUTS) {
        this.logger.log(
          `[LIVE_STRIKE] withdrawal of ${short(target)} refused: ${standing.cutsOnRecord} cut(s) on record`
        );
        throw new ConflictException({
          code: 'LIVE_WITHDRAWAL_NOT_DUE',
          cutsOnRecord: standing.cutsOnRecord,
          required: LIVE_WITHDRAWAL_FROM_CUTS,
        });
      }
      const rows: { withdrawnAt: Date }[] = await tx.query(
        `INSERT INTO live_broadcast_withdrawals ("userId", "reviewerId", reason, details)
         VALUES ($1, $2, $3, $4) RETURNING "withdrawnAt"`,
        [target, reviewerId, reason, details]
      );
      await journalModerationAct(tx, {
        act: 'broadcaster_withdrawn',
        capacity: staffCapacity(isGlobalAdmin),
        actorId: reviewerId,
        target: { kind: 'user', id: target },
        reason: noteText(reason, details),
      });
      return {
        reason,
        withdrawnAt: rows[0].withdrawnAt,
        newlyWithdrawn: true,
        cutsOnRecord: standing.cutsOnRecord,
      };
    });
    if (result.newlyWithdrawn) {
      this.logger.log(
        `[LIVE_STRIKE] ${short(target)}'s right to broadcast withdrawn by ${short(reviewerId)} ` +
          `reason=${result.reason} cutsOnRecord=${result.cutsOnRecord}`
      );
      try {
        await this.notifications.createNotification({
          recipientId: target,
          type: 'live_withdrawn',
          postId: target,
          actorId: '',
          actorName: '',
          text: result.reason,
          pushData: { target: NOTIFICATIONS_TARGET },
        });
      } catch (e) {
        this.logger.warn(
          `[LIVE_STRIKE] ${short(target)}: the withdrawal notice was not written: ${causeOf(e)}`
        );
      }
    } else {
      this.logger.debug(`[LIVE_STRIKE] ${short(target)} was withdrawn already`);
    }
    return { userId: target, ...result };
  }

  /** Staff LIFT a withdrawal: the row goes, starts are allowed again. Idempotent (`lifted: false`). */
  async liftWithdrawal(
    reviewerId: string,
    userId: string,
    isGlobalAdmin = false
  ): Promise<{ userId: string; lifted: boolean }> {
    const target = parseAccountId(userId);
    const lifted = await this.db.transaction(async (tx) => {
      await lockStanding(tx, target);
      const [, affected] = (await tx.query(
        `DELETE FROM live_broadcast_withdrawals WHERE "userId" = $1`,
        [target]
      )) as [unknown, number];
      if (affected === 0) return false;
      await journalModerationAct(tx, {
        act: 'broadcaster_reinstated',
        capacity: staffCapacity(isGlobalAdmin),
        actorId: reviewerId,
        target: { kind: 'user', id: target },
      });
      return true;
    });
    if (lifted) {
      this.logger.log(`[LIVE_STRIKE] ${short(target)}'s withdrawal lifted by ${short(reviewerId)}`);
      // Told like the sanction was (principle 6: a sanction lifted has the voice of the sanction):
      // no actor, one fixed sentence. Best effort - the lift is made, a lost notice is logged.
      try {
        await this.notifications.createNotification({
          recipientId: target,
          type: 'live_reinstated',
          postId: target,
          actorId: '',
          actorName: '',
          text: '',
          pushData: { target: NOTIFICATIONS_TARGET },
        });
      } catch (e) {
        this.logger.warn(
          `[LIVE_STRIKE] ${short(target)}: the reinstatement notice was not written: ${causeOf(e)}`
        );
      }
    } else {
      this.logger.debug(`[LIVE_STRIKE] lift of ${short(target)}: nothing withdrawn`);
    }
    return { userId: target, lifted };
  }

  /**
   * STAFF READ of one account's standing, with no report in between (`GET
   * /api/lives/broadcasters/:userId/standing`): the cuts on record, the suspension, the withdrawal
   * with its reason, and the name to draw. The caller's scope is the controller's.
   */
  async broadcasterStanding(userId: string): Promise<BroadcasterStanding> {
    const target = parseAccountId(userId);
    this.logger.debug(`[LIVE_STRIKE] staff read of ${short(target)}'s standing`);
    const rows = await this.broadcasterStandingRows([target]);
    return rows[0] ?? (await this.unknownBroadcasterStanding(target));
  }

  /**
   * Every account whose right to broadcast is withdrawn, newest withdrawal first, narrowed by `scope`
   * (the people the caller may act on) BEFORE the cap of {@link WITHDRAWN_LIST_MAX}, so a scoped
   * moderator never misses a row because other people's withdrawals filled the page. Only ids are
   * read unbounded (a withdrawal is rare). The list reads `live_broadcast_withdrawals`, never a
   * report: a withdrawal is a standing of the member and must stay reachable once every report
   * naming them is handled.
   */
  async listWithdrawn(
    scope: (userIds: string[]) => Promise<Set<string>>
  ): Promise<BroadcasterStanding[]> {
    const all: { userId: string }[] = await this.db.query(
      `SELECT "userId" FROM live_broadcast_withdrawals ORDER BY "withdrawnAt" DESC, "userId"`
    );
    const allowed = await scope(all.map((r) => r.userId));
    const kept = all
      .map((r) => r.userId)
      .filter((id) => allowed.has(id))
      .slice(0, WITHDRAWN_LIST_MAX);
    this.logger.debug(
      `[LIVE_STRIKE] withdrawn list read: ${kept.length} of ${all.length} row(s) in scope`
    );
    return this.broadcasterStandingRows(kept);
  }

  private async broadcasterStandingRows(ids: string[]): Promise<BroadcasterStanding[]> {
    if (ids.length === 0) return [];
    const standings = await standingsOf(this.db.manager, ids);
    const rows: {
      id: string;
      displayName: string | null;
      reason: LiveCutReason | null;
    }[] = await this.db.query(
      `SELECT u.id, u."displayName", w.reason
         FROM unnest($1::varchar[]) WITH ORDINALITY AS i(id, ord)
         JOIN users u ON u.id = i.id
         LEFT JOIN live_broadcast_withdrawals w ON w."userId" = u.id
        ORDER BY i.ord`,
      [ids]
    );
    return rows.flatMap((r) => {
      const s = standings.get(r.id);
      if (!s) return [];
      return [
        {
          userId: r.id,
          displayName: r.displayName ?? r.id,
          cutsOnRecord: s.cutsOnRecord,
          suspendedUntil: s.suspendedUntil,
          withdrawnAt: s.withdrawnAt,
          withdrawalDue: s.withdrawalDue,
          withdrawalReason: s.withdrawnAt ? r.reason : null,
        },
      ];
    });
  }

  /** An id that names no account: 404, never a clean standing (a typo must not read as "fine"). */
  private async unknownBroadcasterStanding(target: string): Promise<never> {
    this.logger.warn(`[LIVE_STRIKE] standing asked of ${short(target)}: no such account`);
    throw new NotFoundException({ code: 'LIVE_BROADCASTER_NOT_FOUND' });
  }

  /**
   * Ends every open live whose broadcaster stopped sending for {@link LIVE_RECONNECT_WINDOW_MS}
   * (`dropped`, Q5) - the ONLY way a live ends by itself: it has no longest duration. The predicate reads `lastSegmentAt`, which
   * only the broadcaster's ingest writes - the broadcaster's own liveness. An `UPDATE` waits for an
   * ingest holding the row and re-reads the predicate after it, so a live that just took a segment
   * is never ended by a sweep that started before it.
   */
  async endDue(): Promise<{ id: string; endReason: LiveEndReason }[]> {
    const [rows] = (await this.db.query(
      `UPDATE lives
          SET "endedAt" = now(),
              "endReason" = 'dropped',
              "keepsReplay" = "keepsReplay" AND ${replayLongEnoughSql('$2')}
        WHERE "endedAt" IS NULL
          AND COALESCE("lastSegmentAt", "startedAt") + $1 * interval '1 millisecond' <= now()
        RETURNING id, "endReason", ${END_FACTS_SQL}`,
      [LIVE_RECONNECT_WINDOW_MS, LIVE_REPLAY_MIN_MS]
    )) as [({ id: string; endReason: LiveEndReason } & Parameters<typeof endFacts>[0])[], number];
    for (const r of rows) {
      this.logger.log(`[LIVE] ${r.id} ended by the sweep: ${r.endReason}, ${endFacts(r)}`);
    }
    return rows.map((r) => ({ id: r.id, endReason: r.endReason }));
  }

  /**
   * THE BACKFILL OF MIGRATION 110: seals every live whose row still holds its key in the previous,
   * plaintext form - written before the migration, or by the previous release's replica during the
   * rolling deploy. Run by every sweep, so it needs no "done" marker: the state is the row.
   *
   * ONE STATEMENT PER ROW writes the ciphertext and NULLs the plaintext together, and only if the
   * plaintext is still the one read (`"liveKey" = $4`): an interruption leaves each row wholly in one
   * form or the other, and a re-run, or two replicas racing, seal a row once. A row that fails is
   * logged at ERROR and excluded from the rest of this run, so it neither stops the batch nor spins
   * the loop. With no secret configured nothing is sealed and that is said at ERROR, once per run.
   * In the steady state it is one empty query on a partial index.
   */
  async sealPlaintextKeys(): Promise<{ sealed: number; failed: number }> {
    const outcome = { sealed: 0, failed: 0 };
    const skipped: string[] = [];
    for (;;) {
      const rows: { id: string; liveKey: string }[] = await this.db.query(
        `SELECT id, "liveKey" FROM lives
          WHERE "liveKey" IS NOT NULL AND id <> ALL($1::uuid[])
          ORDER BY id LIMIT $2`,
        [skipped, PLAINTEXT_KEY_BATCH]
      );
      if (rows.length === 0) return outcome;
      if (!isLiveKeySealingConfigured()) {
        this.logger.error(
          `[LIVE_KEY] ${rows.length}+ live(s) hold a plaintext key and none can be sealed: ` +
            `${LIVE_KEY_ENCRYPTION_SECRET_ENV} is unset or shorter than 32 characters`
        );
        outcome.failed += rows.length;
        return outcome;
      }
      for (const row of rows) {
        try {
          const sealed = sealLiveKey(row.id, row.liveKey);
          const [, changed] = (await this.db.query(
            `UPDATE lives
                SET "liveKeyCiphertext" = $2, "liveKeyVersion" = $3, "liveKey" = NULL
              WHERE id = $1 AND "liveKey" = $4`,
            [row.id, sealed.liveKeyCiphertext, sealed.liveKeyVersion, row.liveKey]
          )) as [unknown, number];
          if (changed === 1) {
            outcome.sealed += 1;
          } else {
            // Excluded like a failure, so the loop ends by construction whatever the row became.
            this.logger.debug(`[LIVE_KEY] ${row.id} was sealed or deleted meanwhile`);
            skipped.push(row.id);
          }
        } catch (e) {
          // `sealLiveKey` logs its own typed refusal; anything else is the database's.
          if (!(e instanceof LiveKeyUnavailableError)) {
            this.logger.error(`[LIVE_KEY] ${row.id} could not be sealed: ${String(e)}`);
          }
          outcome.failed += 1;
          skipped.push(row.id);
        }
      }
    }
  }

  /**
   * The ended lives still holding a row, oldest end first, minus the ones a run already kept - and
   * minus the lives WAITING FOR THEIR REPLAY POST (docs/wiki/live-replays.md): such a live has nothing
   * to do until the post is gone, so it is not re-read every 30 s for three days. The one exception
   * is a replay whose broadcaster was erased since and whose post still runs: the purge ends it.
   */
  async endedLiveIds(exclude: string[], limit: number): Promise<string[]> {
    const rows: { id: string }[] = await this.db.query(
      `SELECT id FROM lives
        WHERE "endedAt" IS NOT NULL AND id <> ALL($1::uuid[])
          AND NOT EXISTS (SELECT 1 FROM posts rp WHERE rp."liveId" = lives.id
            AND NOT (lives."broadcasterId" = $3 AND rp."expiresAt" > now()))
        ORDER BY "endedAt" ASC LIMIT $2`,
      [exclude, limit, DELETED_ACCOUNT]
    );
    return rows.map((r) => r.id);
  }

  /**
   * Deletes an ENDED live's segments from the store, then its row (the segment rows and the
   * removed-viewer list go with it by cascade).
   *
   * THE ROW GOES ONLY ON A PROOF: the store re-lists the live's prefix after deleting, and the row
   * is deleted only when that listing is EMPTY and nothing failed. A refusal keeps the row - the only
   * record that the prefix exists - for the next sweep.
   *
   * NOT WHILE A SEGMENT OR A POSTER IS STORING: a live whose reservation (`pendingAt`, or the
   * preview's `posterPendingAt`) is younger than {@link LIVE_RESERVATION_TTL_MS} is `'kept'` before
   * the store is touched (its confirm purges it).
   * No reservation can be taken after the end, so once this read finds none, no store of this live
   * is in flight but one past its own timeout. An OPEN live is never touched (`'kept'`, with a warn),
   * and an id with NO ROW is purged in the store alone - the orphan reaper's case.
   *
   * NOT WHILE A VIEWER STILL HOLDS A SEAT ON A LIVE THAT ENDED BY ITSELF: a seat is renewed by every
   * manifest read and nothing else, so a held seat is a viewer that was told of segments within the
   * lease and has not said it left - the segments its last manifest named are still its to fetch
   * (LIVE-WEB-2, `1.5.1-alpha.7`: the end's purge deleted segments 5 and 6 between the manifest that
   * named them and their download, a `404` on both viewers). A viewer gives its seat back on the
   * end's `410`; one that never does lets it lapse within {@link LIVE_SEAT_LEASE_MS}.
   *
   * The drain is decided from FACTS this read takes, never from `endReason` (a cut of a live already
   * ended keeps its earlier reason, an erasure keeps one already written):
   * - a `live_cuts` row, or a broadcaster that is {@link DELETED_ACCOUNT}: moderation or the account's
   *   deletion removed it, so it is removed NOW, every seat with it;
   * - `endedAt` older than the lease: `assertMayWatch` answers `410` from `endedAt` on, so no seat
   *   can have been renewed since, and every one has lapsed - the database's clock says so and Redis
   *   is not asked (an outage of it never holds media past the lease);
   * - otherwise the seats are read; one held, or a count that cannot be read, keeps the live.
   *
   * A LIVE WITH A REPLAY (docs/wiki/live-replays.md) is never purged while its replay post exists: the
   * post's deletion - the hourly worker at its `expiresAt`, its author, staff - is what releases the
   * segments. A live that keeps a replay and has not published one publishes it here, after the drain
   * and once nothing is storing ({@link publishReplay}, `'replayed'`); one too short, cut or erased is
   * purged as before. A cut or an erasure met here ends a replay still showing ({@link expireReplay}).
   * THROWS on a transport failure, which the callers log and leave to the next sweep.
   */
  async purgeEnded(liveId: string): Promise<LivePurgeOutcome> {
    const rows: {
      ended: boolean;
      removed: boolean;
      withinLease: boolean | null;
      storeInFlight: boolean | null;
      replayDue: boolean;
      replayPostId: string | null;
      replayLive: boolean | null;
    }[] = await this.db.query(
      `SELECT l."endedAt" IS NOT NULL AS ended,
              (l."broadcasterId" = $4
                 OR EXISTS (SELECT 1 FROM live_cuts c WHERE c."liveId" = l.id)) AS removed,
              l."endedAt" + $3 * interval '1 millisecond' > now() AS "withinLease",
              (l."pendingAt" + $2 * interval '1 millisecond' > now()
                 OR l."posterPendingAt" + $2 * interval '1 millisecond' > now()) AS "storeInFlight",
              (l."keepsReplay" AND l."replayPostedAt" IS NULL) AS "replayDue",
              rp.id AS "replayPostId", rp."expiresAt" > now() AS "replayLive"
         FROM lives l LEFT JOIN posts rp ON rp."liveId" = l.id
        WHERE l.id = $1`,
      [liveId, LIVE_RESERVATION_TTL_MS, LIVE_SEAT_LEASE_MS, DELETED_ACCOUNT]
    );
    const row = rows[0];
    if (row && !row.ended) {
      this.logger.warn(`[LIVE_GC] ${liveId} is OPEN: the purge path refuses it`);
      return 'kept';
    }
    // THE LIVE IS CLOSED TO SEATS FIRST, whatever else this pass decides (lives.md, "No seat is
    // taken on a closed live"): every end comes through here once its commit is done, and after
    // this script no take is granted - a request that passed the watch rule before the commit
    // included. A cut, an erasure or a row-less folder owes nothing to anybody, so its seats go in
    // the same script and the next live's viewers do not wait a lease for them; an ordinary end
    // keeps them, they are what the drain below waits for. Idempotent, so every sweep says it again.
    await this.seats.close(liveId, !row || row.removed).catch((e: unknown) => {
      this.logger.warn(
        `[LIVE_SEAT] ${liveId}: ended live NOT closed to seats, a late take would last its lease: ${String(e)}`
      );
    });
    if (row?.replayPostId) {
      // THE PURGE WAITS FOR THE REPLAY POST, AND FOR NOTHING ELSE (docs/wiki/live-replays.md): its
      // deletion - by the hourly worker at its expiry, by its author or staff - releases the segments.
      // A cut or an erasure ends the replay NOW, by its own column: every read refuses a post past its
      // `expiresAt` at once, and the worker deletes it (comments' media included) at its next tick.
      if (row.removed && row.replayLive && (await this.expireReplay(liveId, 'removed'))) {
        await this.replayFeedsChanged(liveId, 'its broadcaster was removed');
      }
      this.logger.debug(`[LIVE_GC] ${liveId} kept: its replay post ${row.replayPostId} exists`);
      return 'kept';
    }
    if (row && !row.removed && row.withinLease) {
      // `null` was logged by `watching` as the error it is: whether a viewer is owed a segment is
      // unknown, so nothing is deleted under it - for at most the lease, after which this read is
      // not taken at all.
      const seated = await this.seats.watching(liveId, 'purge');
      if (seated === null) return 'kept';
      if (seated > 0) {
        this.logger.debug(
          `[LIVE_GC] ${liveId} kept: ${seated} viewer(s) still seated, owed the segments their last manifest named`
        );
        return 'kept';
      }
    }
    if (row?.storeInFlight) {
      this.logger.debug(`[LIVE_GC] ${liveId} kept: a segment or its poster is still storing`);
      return 'kept';
    }
    // The drain is over and nothing is storing: a live that keeps a replay publishes it here, once,
    // instead of being purged. A live too short for one, or removed, is purged as before.
    if (row?.replayDue && !row.removed && (await this.publishReplay(liveId))) return 'replayed';
    const result = await this.store.purge(liveId);
    if (result.failed > 0 || result.remaining > 0) {
      this.logger.warn(
        `[LIVE_GC] ${liveId} kept: deleted=${result.deleted} failed=${result.failed} remaining=${result.remaining}`
      );
      return 'kept';
    }
    if (row) {
      await this.db.query(`DELETE FROM lives WHERE id = $1 AND "endedAt" IS NOT NULL`, [liveId]);
    }
    this.closeArrivalOutages(liveId);
    closePosterKeyOutage(liveId);
    // The arrival keys name accounts: they go with the live (best effort - their TTL is the bound).
    await this.seats.forgetArrivals(liveId).catch((e: unknown) => {
      this.logger.warn(`[LIVE_ARRIVAL] ${liveId}: arrivals left to their TTL: ${String(e)}`);
    });
    // The row is gone: the watch rule now refuses this live before any take is asked, so the
    // tombstone that refused its reopening has nothing left to order.
    await this.seats.forget(liveId).catch((e: unknown) => {
      this.logger.warn(`[LIVE_SEAT] ${liveId}: purged live's entries left in Redis: ${String(e)}`);
    });
    this.tail.forget(liveId);
    this.logger.debug(`[LIVE_GC] ${liveId} deleted (${result.deleted} segment object(s))`);
    return 'deleted';
  }

  /**
   * PUBLISHES A FINISHED LIVE'S REPLAY (docs/wiki/live-replays.md, section 2 step 2): ONE transaction
   * under the live's row lock - the lock a cut takes - that re-reads every fact deciding it, inserts
   * the `kind = 'replay'` post, stamps `replayPostedAt`, and deletes the live's chat (the chat is not
   * replayed; a REPORTED line is in its own table, under its own rule). Returns true when the live is
   * now a replay (published here or before), false when it must be purged as before.
   *
   * IDEMPOTENT FROM DURABLE STATE: `replayPostedAt` answers "already published" for ever, so a replay
   * that expired or was deleted is never published twice; the unique index on `posts."liveId"` makes
   * two replicas racing here insert one post. The facts:
   * - ended, `keepsReplay`, not yet posted;
   * - not removed: no `live_cuts` row, a broadcaster that is not {@link DELETED_ACCOUNT} - a cut that
   *   commits first wins, one that commits after finds the replay and ends it ({@link purgeEnded});
   * - long enough: `lastSegmentAt - startedAt >= LIVE_REPLAY_MIN_MS` (D4) and a segment stored.
   *
   * The post: the broadcaster as author, the live's association, its title as the text, `publishedAt`
   * = the end, `expiresAt` = the end + `retention_live_replay_days` days (the admin setting in force
   * now, the database clock, written once), `durationMs` from the kept segments ({@link replayDurationMs}), never "Entre étudiants" (D8),
   * no member repost, and `feedNotifiedAt` set so the announcement sweep never pushes it (no push,
   * lead decision). The arrival keys are forgotten after the commit, as at a purge.
   */
  private async publishReplay(liveId: string): Promise<boolean> {
    const outcome = await this.db.transaction(
      async (tx): Promise<'published' | 'already' | 'ineligible'> => {
        const rows: {
          broadcasterId: string;
          associationId: string | null;
          title: string | null;
          endedAt: Date | null;
          keepsReplay: boolean;
          posted: boolean;
          cut: boolean;
          longEnough: boolean;
          spanMs: string | null;
          segments: string;
        }[] = await tx.query(
          `SELECT l."broadcasterId", l."associationId", l.title, l."endedAt", l."keepsReplay",
                  l."replayPostedAt" IS NOT NULL AS posted,
                  EXISTS (SELECT 1 FROM live_cuts c WHERE c."liveId" = l.id) AS cut,
                  ${replayLongEnoughSql('$2', 'l')} AS "longEnough",
                  (SELECT (EXTRACT(EPOCH FROM (max(s."createdAt") - min(s."createdAt"))) * 1000)::bigint
                     FROM live_segments s WHERE s."liveId" = l.id) AS "spanMs",
                  (SELECT count(*) FROM live_segments s WHERE s."liveId" = l.id) AS segments
             FROM lives l WHERE l.id = $1 FOR UPDATE OF l`,
          [liveId, LIVE_REPLAY_MIN_MS]
        );
        const live = rows[0];
        if (!live || !live.endedAt || !live.keepsReplay) return 'ineligible';
        if (live.posted) return 'already';
        if (live.cut || live.broadcasterId === DELETED_ACCOUNT) return 'ineligible';
        if (!live.longEnough || live.spanMs === null) {
          this.logger.log(
            `[LIVE_REPLAY] ${liveId}: no replay - the live lasted under ${LIVE_REPLAY_MIN_MS / 1000}s or stored nothing`
          );
          return 'ineligible';
        }
        const spanMs = Math.min(
          replayDurationMs(Number(live.spanMs), Number(live.segments)),
          2_147_483_647
        );
        // The replay's lifetime IN FORCE NOW, read in this transaction and stamped once (owner,
        // 2026-11-14): a duration an admin changes later never moves a replay already published.
        const { liveReplayDays } = await readRetentionDays(tx, this.logger);
        const inserted: { id: string; expiresAt: Date }[] = await tx.query(
          `INSERT INTO posts ("authorId", "associationId", markdown, kind, "durationMs", "expiresAt",
                              "liveId", "publishedAt", "feedNotifiedAt", anonymous, "studentsOnly",
                              "allowReposts")
           SELECT $2, $3, $4, 'replay', GREATEST($5::int, 1),
                  l."endedAt" + $6 * interval '1 day', l.id, l."endedAt", now(), false, false, false
             FROM lives l WHERE l.id = $1
           ON CONFLICT ("liveId") WHERE "liveId" IS NOT NULL DO NOTHING
           RETURNING id, "expiresAt"`,
          [liveId, live.broadcasterId, live.associationId, live.title ?? '', spanMs, liveReplayDays]
        );
        await tx.query(`UPDATE lives SET "replayPostedAt" = now() WHERE id = $1`, [liveId]);
        const post = inserted[0];
        // THE CHAT IS KEPT WITH THE REPLAY (owner, 2026-12-17, "Garder comme la video"), behind
        // `LIVE_REPLAY_CHAT_ENABLED`: every line still standing hangs on the replay post, `ON DELETE
        // CASCADE` (migration 238), so the database deletes it in the statement that deletes the post -
        // never longer than the replay. Switch off: the chat is deleted here, as it always was.
        const keepChat = isReplayChatKept();
        if (!keepChat)
          await tx.query(`DELETE FROM live_chat_messages WHERE "liveId" = $1`, [liveId]);
        // A post inserted by another run (the conflict below) means THAT run's transaction handled the chat
        // too, by this same code: there is no second path to take here.
        if (keepChat && post) await this.keepChatWithReplay(tx, liveId, post.id);
        await tx.query(`DELETE FROM live_reaction_bursts WHERE "liveId" = $1`, [liveId]);
        if (post) {
          this.logger.log(
            `[LIVE_REPLAY] ${liveId} published as post ${post.id}, ${Math.round(spanMs / 1000)}s, expires ${new Date(post.expiresAt).toISOString()}`
          );
        } else {
          this.logger.debug(`[LIVE_REPLAY] ${liveId}: its replay post was inserted by another run`);
        }
        return 'published';
      }
    );
    if (outcome === 'ineligible') return false;
    if (outcome === 'published') {
      await this.replayFeedsChanged(liveId, 'its replay was published');
      this.closeArrivalOutages(liveId);
      await this.seats.forgetArrivals(liveId).catch((e: unknown) => {
        this.logger.warn(`[LIVE_ARRIVAL] ${liveId}: arrivals left to their TTL: ${String(e)}`);
      });
    }
    return true;
  }

  /**
   * Hangs a live's chat on its replay post, in the publication's transaction (docs/wiki/live-replays.md,
   * "The chat is kept with the replay"). CONSENT IS PER LINE, RECORDED AT WRITE TIME: only a line whose
   * author's client drew the notice (`replayConsent`, set by `LiveChatService.post` when the switch was on
   * AND the client said so) is kept; a line typed before the switch was flipped, by an older client, or by a
   * viewer who loaded the live before the flip is deleted here as it always was. Kept: those lines still
   * standing (not hidden), written at or
   * after the first stored segment, of an author the broadcaster did not remove; each gets its place
   * on the replay's time line (`atMs`, the same base as a segment's) and loses its mention addressees
   * (they served a one-minute notice window, and a kept line must hold no account but its author). Deleted now, not kept: the
   * hidden lines (nothing to show), the lines before the first segment (before any picture), and a
   * removed viewer's lines, and every line with no consent. Reactions are not kept.
   */
  private async keepChatWithReplay(
    tx: EntityManager,
    liveId: string,
    replayPostId: string
  ): Promise<void> {
    const [, erased] = (await tx.query(
      `DELETE FROM live_chat_messages m
        WHERE m."liveId" = $1 AND m."replayPostId" IS NULL
          AND (m.sealed IS NULL OR NOT m."replayConsent"
               OR m."createdAt" < (SELECT min(s."createdAt") FROM live_segments s WHERE s."liveId" = $1)
               OR EXISTS (SELECT 1 FROM live_removed_viewers r
                           WHERE r."liveId" = $1 AND r."viewerId" = m."authorId"))`,
      [liveId]
    )) as [unknown, number];
    const [, kept] = (await tx.query(
      `UPDATE live_chat_messages m
          SET "replayPostId" = $2,
              "mentionedUserIds" = '{}',
              "atMs" = (EXTRACT(EPOCH FROM (m."createdAt" - f."createdAt")) * 1000)::int
         FROM (SELECT min(s."createdAt") AS "createdAt" FROM live_segments s WHERE s."liveId" = $1) f
        WHERE m."liveId" = $1 AND m."replayPostId" IS NULL`,
      [liveId, replayPostId]
    )) as [unknown, number];
    this.logger.log(
      `[LIVE_REPLAY] ${liveId}: chat kept with replay ${replayPostId} - ${kept} line(s) kept, ${erased} dropped (no consent, hidden, before the picture, or a removed viewer's)`
    );
  }

  /**
   * One page of the lines kept with a live's replay, for one viewer (`GET /api/lives/:id/replay/chat`).
   * The replay's OWN gate ({@link openReplay}) - a viewer who cannot read the replay learns nothing,
   * the same neutral 404 - then the chat's rules: withheld from a reader the live's read grid
   * withholds it from (the page is empty), a reader's blocked authors are left out in SQL, a removed
   * viewer's lines too, a hidden line is gone (the hide of a kept line deletes its row). The lines stay SEALED
   * under the live key the replay route already returned: this server reads none of them. Ordered by
   * the live's `seq`; `from` is the last `seq` read, `nextFrom` the cursor of the next page or null.
   */
  async replayChat(
    viewerId: string,
    liveId: string,
    from = 0,
    read: { moderate?: boolean; isGlobalAdmin?: boolean } = {}
  ): Promise<LiveReplayChatPage> {
    if (!isReplayChatKept()) {
      this.logger.debug(`[LIVE_REPLAY] ${liveId} chat route asked with the switch off: 404`);
      throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
    }
    const { found } = await this.openReplay(viewerId, liveId, read);
    const withheld = (
      (await this.db.query(
        `SELECT ${liveChatWithheldFromViewerSql('lives', '$2')} AS withheld FROM lives WHERE id = $1`,
        [liveId, viewerId]
      )) as { withheld: boolean }[]
    )[0]?.withheld;
    if (withheld === true) {
      this.logger.debug(`[LIVE_REPLAY] ${liveId} chat withheld from ${short(viewerId)}`);
      return { liveId, lines: [], nextFrom: null };
    }
    const blocked = await blockedUserIdsFor(this.db.manager, viewerId);
    const rows: {
      id: string;
      seq: number;
      clientId: string;
      authorId: string;
      sealed: Buffer;
      atMs: number;
    }[] = await this.db.query(
      `SELECT m.id, m.seq, m."clientId", m."authorId", m.sealed, m."atMs"
         FROM live_chat_messages m
        WHERE m."replayPostId" = $1 AND m.seq > $2 AND m.sealed IS NOT NULL
          AND NOT (m."authorId" = ANY($3::varchar[]))
          AND NOT EXISTS (SELECT 1 FROM live_removed_viewers r
                           WHERE r."liveId" = m."liveId" AND r."viewerId" = m."authorId")
        ORDER BY m.seq ASC
        LIMIT $4`,
      [found.postId, from, [...blocked], LIVE_REPLAY_PAGE + 1]
    );
    const page = rows.slice(0, LIVE_REPLAY_PAGE);
    this.logger.debug(
      `[LIVE_REPLAY] ${liveId} chat from ${from} for ${short(viewerId)}: ${page.length} line(s)`
    );
    return {
      liveId,
      lines: page.map((r) => ({
        id: r.id,
        clientId: r.clientId,
        authorId: r.authorId,
        sealed: Buffer.from(r.sealed).toString('base64'),
        atMs: r.atMs,
      })),
      nextFrom: rows.length > LIVE_REPLAY_PAGE ? page[page.length - 1].seq : null,
    };
  }

  /**
   * THE AUTHOR DELETES THEIR OWN LINE FROM THE REPLAY (owner, 2026-11-20 and 2026-12-17). Only the
   * author, only a line kept with a replay, idempotent: a second call, or a line that is not theirs
   * or does not exist, deletes nothing and answers the same. Never a 404: it must not tell who wrote
   * what. Returns whether a line was deleted by this call.
   */
  async deleteOwnReplayChatLine(
    authorId: string,
    liveId: string,
    messageId: string
  ): Promise<boolean> {
    const [, deleted] = (await this.db.query(
      `DELETE FROM live_chat_messages
        WHERE id = $1 AND "liveId" = $2 AND "authorId" = $3 AND "replayPostId" IS NOT NULL`,
      [messageId, liveId, authorId]
    )) as [unknown, number];
    this.logger.log(
      `[LIVE_REPLAY] ${liveId}: ${short(authorId)} deleted their replay chat line ${messageId}: ${deleted > 0 ? 'deleted' : 'nothing to delete'}`
    );
    return deleted > 0;
  }

  /**
   * A replay post appeared or ended outside `PostsService`: the cached feed pages (up to 30 s old)
   * are invalidated as every post write does (`invalidatePostListCache`), so a cut, an eviction or a
   * publication is on the next read, not a TTL later. After the commit; a failure is logged and
   * leaves the pages to their TTL - the reads themselves refuse an expired replay meanwhile.
   */
  private async replayFeedsChanged(liveId: string, why: string): Promise<void> {
    try {
      await invalidatePostListCache(this.redis);
      this.logger.debug(`[LIVE_REPLAY] ${liveId}: feed pages invalidated (${why})`);
    } catch (e) {
      this.logger.warn(
        `[LIVE_REPLAY] ${liveId}: feed pages NOT invalidated (${why}), stale up to their TTL: ${String(e)}`
      );
    }
  }

  /**
   * THE ORGANISER'S "REDIFFUSION" SWITCH, OFF (owner, 2026-11-20; docs/wiki/live-replays.md,
   * "The organiser's switch"; charter principle 1, your messages are yours). The switch is shown at
   * the start and is ON by default ({@link LivesService.start}); once the live has started it can only
   * go OFF, during or after the live, and that DELETES what was kept - it can never come back on,
   * because nothing is kept. The server is the authority: the column is written here, nothing turns
   * it back on, and every reader (the trim, the end's verdict, `publishReplay`, the sweep) reads it.
   *
   * IDEMPOTENT FROM DURABLE STATE, NO CLOCK: one transaction under the live's row lock (the lock a
   * cut and a publication take) writes `keepsReplay = false` and, for a replay already published,
   * ends it by its own column ({@link expireReplay}); a second call finds the column false and the
   * post already gone and changes nothing. THE ANSWER COMES AS SOON AS THAT COMMIT IS DONE (for an
   * ended live, after the post's deletion) - never after a trim of thousands of segments, which
   * could outlast the proxy's read timeout and tell the organiser "failed" about a switch that had
   * already held:
   * - an OPEN live: the trim, now on the 20-segment rule, runs in the BACKGROUND until nothing is
   *   left behind the window ({@link trimUntilDone}, registered in `trimming` like every trim: one
   *   pass per live, and shutdown waits for it) - the live goes on, only what it kept is gone;
   * - an ENDED live not yet published: `replayDue` is false, so nothing is ever published and the
   *   purge is asked at once;
   * - a PUBLISHED replay: the post is deleted NOW by the retention worker's own per-row path
   *   (comments, their media, notifications: `ReelRetentionScheduler.purgeReplayOf`), then the purge
   *   is asked at once, so the segments leave the store in this call. What can still be reachable: a
   *   purge that waits (a viewer still seated in the live's drain window, a store that refuses) is
   *   retried by the 30 s sweep, and nginx's segment cache serves a copy for up to two minutes.
   *
   * 404 `LIVE_NOT_FOUND` for another member's live and for a live already purged (nothing is kept).
   * Returns the server's verdict, which is always `false`.
   */
  async switchReplayOff(
    broadcasterId: string,
    liveId: string
  ): Promise<{ liveId: string; keepsReplay: false }> {
    this.logger.debug(`[LIVE_REPLAY] ${liveId}: switch off asked by ${short(broadcasterId)}`);
    const done = await this.db.transaction(async (tx) => {
      const rows: { broadcasterId: string; endedAt: Date | null; keepsReplay: boolean }[] =
        await tx.query(
          `SELECT "broadcasterId", "endedAt", "keepsReplay" FROM lives WHERE id = $1 FOR UPDATE`,
          [liveId]
        );
      const row = rows[0];
      if (!row || row.broadcasterId !== broadcasterId) {
        this.logger.debug(
          `[LIVE_REPLAY] ${liveId}: switch off refused, not ${short(broadcasterId)}'s`
        );
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (row.keepsReplay) {
        await tx.query(`UPDATE lives SET "keepsReplay" = false WHERE id = $1`, [liveId]);
      }
      const replayEnded = row.endedAt ? await this.expireReplay(liveId, 'switched-off', tx) : false;
      return { wasOn: row.keepsReplay, isEnded: row.endedAt !== null, replayEnded };
    });
    if (done.wasOn) {
      this.logger.log(
        `[LIVE_REPLAY] ${liveId}: switched OFF by its organiser (${done.isEnded ? 'after the live' : 'on air'}, replay post ${done.replayEnded ? 'ended' : 'not published'})`
      );
    } else {
      this.logger.debug(`[LIVE_REPLAY] ${liveId}: already off`);
    }
    if (!done.isEnded) {
      // The answer does not wait for the trim: the drain runs in the background, registered with
      // every other trim of the live.
      this.trimInBackground(liveId, true);
      return { liveId, keepsReplay: false };
    }
    // Every call on an ended live retries the deletion: it is idempotent (`expiresAt <= now()`), so a
    // repeated switch-off finishes what a failed purge left.
    try {
      if (!(await this.replayRetention.purgeReplayOf(liveId))) {
        this.logger.error(
          `[LIVE_REPLAY] ${liveId}: switched off but the replay post was NOT deleted (a blob of its media or comments FAILED to delete) - unreachable, and the hourly worker retries`
        );
      }
    } catch (e) {
      this.logger.error(
        `[LIVE_REPLAY] ${liveId}: switched off but deleting the replay post failed - unreachable, and the hourly worker retries: ${causeOf(e)}`
      );
    }
    if (done.replayEnded) await this.replayFeedsChanged(liveId, 'its organiser switched it off');
    await this.purgeBestEffort(liveId, 'after the replay was switched off');
    return { liveId, keepsReplay: false };
  }

  /**
   * Ends a live's replay NOW by its own column - `posts."expiresAt" = now()` - so every read refuses
   * it from this statement on and the hourly worker deletes it (comments, their media, notifications)
   * by its one per-row path; the live sweep then purges the segments. The ONE early end of a replay,
   * for a cut or an erasure (`removed`) and for the total cap (`cap`). Never lengthens: a replay
   * already past its time is left as it is. Returns whether a replay was ended by this call.
   */
  private async expireReplay(
    liveId: string,
    why: 'removed' | 'cap' | 'switched-off',
    tx: EntityManager = this.db.manager
  ): Promise<boolean> {
    const [rows] = (await tx.query(
      `UPDATE posts SET "expiresAt" = now()
        WHERE "liveId" = $1 AND kind = 'replay' AND "expiresAt" > now()
        RETURNING id`,
      [liveId]
    )) as [{ id: string }[], number];
    if (rows.length > 0) {
      this.logger.log(`[LIVE_REPLAY] ${liveId}: replay ${rows[0].id} ended early (${why})`);
    }
    return rows.length > 0;
  }

  /**
   * THE ORPHAN REAPER: every `live/<id>/` folder the store holds with NO live row behind it is
   * purged and proven empty. A ROW-STATE RULE, NOT A CLOCK: a folder is written only under a
   * reservation, which needs the row, and a row is deleted only once its prefix proved empty with no
   * reservation in flight - so a folder whose row is gone was written after its purge, by a store
   * that outlived its own timeout. The listing is read BEFORE the rows, so a live started in between
   * is never mistaken for one (its folder was not listed).
   */
  async reapOrphans(): Promise<LiveOrphanReport> {
    const report: LiveOrphanReport = { reaped: 0, kept: 0 };
    const listed = (await this.store.listLives()).filter((id) => UUID_RE.test(id));
    if (listed.length === 0) return report;
    const known: { id: string }[] = await this.db.query(
      `SELECT id FROM lives WHERE id = ANY($1::uuid[])`,
      [listed]
    );
    const rowed = new Set(known.map((r) => r.id.toLowerCase()));
    for (const id of listed) {
      if (rowed.has(id.toLowerCase())) continue;
      this.logger.warn(`[LIVE_GC] ${id}: a segment folder with no live row - reaping it`);
      try {
        if ((await this.purgeEnded(id)) === 'deleted') {
          report.reaped += 1;
          continue;
        }
      } catch (e) {
        this.logger.warn(`[LIVE_GC] orphan ${id} kept for the next run: ${causeOf(e)}`);
      }
      report.kept += 1;
    }
    return report;
  }

  /** Deletes the `live_starts` rows older than the window they are counted in. */
  async pruneStarts(): Promise<number> {
    const [, affected] = (await this.db.query(
      `DELETE FROM live_starts WHERE "startedAt" + $1 * interval '1 millisecond' <= now()`,
      [LIVE_START_WINDOW_MS]
    )) as [unknown, number];
    if (affected > 0)
      this.logger.debug(`[LIVE_GC] ${affected} start(s) older than the hour deleted`);
    return affected;
  }

  /**
   * Gives the viewer leaving a live its seat back (`DELETE /api/lives/:id/seat`). No watch check: a
   * viewer may always give back what it holds, even once the live has ended or it was removed.
   * The seat is the ACCOUNT's (lives.md, "The viewer cap"): one device leaving frees it for an
   * account watching on two, whose other device takes it again at its next poll.
   */
  async leave(viewerId: string, liveId: string): Promise<void> {
    await this.seats.release(liveId, viewerId);
  }

  /**
   * Says to Redis that the live is open to seats, with the viewers removed from it
   * (`LiveSeats.open`): at the start, and with every segment while its reservation stands - so a
   * Redis that lost its data knows the live again within a segment, its removals re-read from the
   * database.
   *
   * NO LOCK AND NO TRANSACTION AROUND THE REDIS CALL: the order against an end is Redis's own. An
   * end closes the live there after its commit, and the open script refuses a closed live, so a
   * write that read the live open and then lost to an end reopens nothing. The removals are added,
   * never replaced: a removal committed after this read has written its own bar.
   *
   * Best effort - it never rejects, a failure must not fail a start or a segment - and it accuses:
   * until the next segment's succeeds, no viewer is seated.
   *
   * @param removedViewers the removals when the caller knows them (none at a start); read otherwise.
   */
  private async openToSeats(liveId: string, removedViewers?: readonly string[]): Promise<void> {
    try {
      const removed =
        removedViewers ??
        (
          (await this.db.query(`SELECT "viewerId" FROM live_removed_viewers WHERE "liveId" = $1`, [
            liveId,
          ])) as { viewerId: string }[]
        ).map((r) => r.viewerId);
      await this.seats.open(liveId, removed);
    } catch (e) {
      this.logger.error(
        `[LIVE_SEAT] ${liveId}: NOT opened to seats, viewers are refused until a segment's write succeeds: ${String(e)}`
      );
    }
  }

  /**
   * THE VIEWER CAP (lives.md, "The viewer cap"): a viewer reading the key or polling the manifest
   * takes or renews a seat, 503 `LIVE_FULL` past the host's cap. Taken AFTER the watch check, so a
   * removed, blocked or ended answer is never masked as "full". The broadcaster takes none: its
   * reads cost the uplink nothing a viewer's would.
   *
   * THE WATCH CHECK IS A READ, AND AN END CAN COMMIT AFTER IT. So the take itself refuses a live
   * that has closed and a viewer that was removed, inside Redis, in the evaluation that grants
   * (`LiveSeats.take`, {@link LiveSeatRefused}) - no seat exists even for an instant. Redis says
   * only THAT it refused; the row says why, so the watch rule is asked again and throws the typed
   * refusal (410, 403, 404). If the row still allows the viewer, Redis does not know a live that
   * is open - it lost its data, or the start's write failed: 503 `LIVE_SEATS_UNAVAILABLE` and a
   * line that accuses ({@link seatsUnknown}), until the broadcaster's next segment says it again
   * ({@link openToSeats}).
   * Refusing is the only safe reading of an unknown live: admitting would be the uncounted seat.
   *
   * The arrival line is noted by the full check only (once per viewer per live, and again when a
   * failed note is retried at the next full check, at most one lease later).
   *
   * Answers the live's viewer count as the take counted it, or `null` for the broadcaster (no seat,
   * no take) - who asks {@link viewerCount} instead, and only where a count is shown.
   */
  private async takeSeat(
    row: LiveRow & { chatWithheld: boolean; inAudience: boolean },
    viewerId: string
  ): Promise<number | null> {
    if (row.broadcasterId === viewerId) return null;
    let watching: number;
    try {
      watching = await this.seats.take(row.id, viewerId);
    } catch (e) {
      if (!(e instanceof LiveSeatRefused)) throw e;
      await this.assertMayWatch(this.db.manager, viewerId, row.id, WATCH_ONLY);
      this.seatsUnknown(row.id, e.why);
      throw new ServiceUnavailableException({ code: 'LIVE_SEATS_UNAVAILABLE' });
    }
    this.seatsKnown(row.id);
    // THE LEASE (live-scaling F2): the watch rule this very call has just passed is what the gate
    // stands on for the next lease, key read or manifest alike. A stamp that cannot be written only
    // costs the next poll its full check ({@link LiveSeats.stampVerified}).
    await this.seats.stampVerified(row.id, viewerId, row.chatWithheld);
    // THE ARRIVAL (owner, 2026-11-07): noted once per viewer per live, and NEVER for a reader the
    // chat is withheld from - they take no part in it, so nobody is told they are here - nor for
    // one who watches only through the review cohort's exception (a platform admin judging a report:
    // not in the live's audience, so announced to nobody across the cohort wall). Best effort: a
    // courtesy line must not fail the poll that carries the video.
    if (!row.chatWithheld && row.inAudience) {
      await this.noteArrival(row.id, viewerId);
    }
    return watching;
  }

  /**
   * The lives Redis refuses seats on while their row is open, each with the takes refused since the
   * first: durable state, no timer, as {@link arrivalOutages}. The FIRST refusal is logged at ERROR
   * (it accuses); the ones after it - every poll of every viewer until a segment lands - only
   * count, and the first seat granted again says how many. PER INSTANCE: the purge forgets what is
   * left on the instance that runs it, with a warning; another instance's entry for a purged live
   * stays, one number, until that process ends.
   */
  private readonly unknownToRedis = new Map<string, number>();

  /** The newest segment window of each live, shared by its viewers ({@link LiveTailCache}). */
  private readonly tail = new LiveTailCache<LiveManifestSegment>();

  /**
   * The lives on which Redis bars a viewer the row allows, each with the takes refused so: counted
   * apart from {@link unknownToRedis}, because a seat granted to somebody else says nothing about
   * a bar. PER INSTANCE, as that map: each instance logs its own first refusal, and the purge
   * reports and forgets the count on the instance that runs it.
   */
  private readonly barredWithoutRow = new Map<string, number>();

  private seatsUnknown(liveId: string, why: LiveSeatRefused['why']): void {
    if (why === 'barred') {
      const refused = this.barredWithoutRow.get(liveId);
      this.barredWithoutRow.set(liveId, (refused ?? 0) + 1);
      if (refused !== undefined) return;
      // THE ONE KNOWN WAY HERE IS WANTED BEHAVIOUR: no route lifts a removal, and the only delete
      // of a removal while its live is open is the removed viewer's account erasure - back under
      // the same id, that person stays out of the live they were removed from (lives.md, "What is
      // not closed", 7). IT STAYS AN ERROR ALL THE SAME, because nothing here can tell that case
      // from a bar written by a defect: the row that would say "removed, then erased" is the one
      // the erasure deleted, and social-service keeps no record of an erasure. A level lowered on
      // an inference would hide the defect; one line per live PER INSTANCE is what the certainty costs.
      this.logger.error(
        `[LIVE_SEAT] ${liveId}: Redis bars a viewer the row allows - expected only for a removed viewer whose account was erased and who came back; no seat for that viewer until the live closes (further refusals are counted, not logged)`
      );
      return;
    }
    const refused = this.unknownToRedis.get(liveId);
    this.unknownToRedis.set(liveId, (refused ?? 0) + 1);
    if (refused !== undefined) return;
    this.logger.error(
      `[LIVE_SEAT] ${liveId}: Redis does not hold the live open while its row is open - no seat until its next segment says it again (further refusals are counted, not logged)`
    );
  }

  private seatsKnown(liveId: string): void {
    const refused = this.unknownToRedis.get(liveId);
    if (refused === undefined) return;
    this.unknownToRedis.delete(liveId);
    this.logger.log(
      `[LIVE_SEAT] ${liveId}: seats are granted again after ${refused} refused take(s)`
    );
  }

  /**
   * The open outages of the arrival log: ONE per operation (the note and the read fail for different
   * reasons, so each has its own) and PER LIVE (a later live's first failure always accuses), each
   * holding the failed calls since it opened. Durable state, no timer: only the SAME operation's
   * success on the SAME live closes it, and {@link closeArrivalOutages} at the live's purge.
   */
  private readonly arrivalOutages: Record<'note' | 'read', Map<string, number>> = {
    note: new Map(),
    read: new Map(),
  };

  /**
   * Notes the viewer's arrival, best effort. The FIRST failure of an outage is logged at ERROR (it
   * accuses); the ones after it, on every poll of every viewer, only count - the recovery line says
   * how many.
   */
  private async noteArrival(liveId: string, viewerId: string): Promise<void> {
    try {
      await this.seats.noteArrival(liveId, viewerId);
      this.arrivalsAnswered('note', liveId);
    } catch (e) {
      this.arrivalsFailed('note', 'an arrival was not noted', liveId, e);
    }
  }

  private arrivalsFailed(op: 'note' | 'read', what: string, liveId: string, e: unknown): void {
    const open = this.arrivalOutages[op];
    const failed = open.get(liveId);
    open.set(liveId, (failed ?? 0) + 1);
    if (failed !== undefined) return;
    this.logger.error(
      `[LIVE_ARRIVAL] ${liveId}: ${what}: ${String(e)} (the arrival lines stop until it answers; further failures are counted, not logged)`
    );
  }

  private arrivalsAnswered(op: 'note' | 'read', liveId: string): void {
    const failed = this.arrivalOutages[op].get(liveId);
    if (failed === undefined) return;
    this.arrivalOutages[op].delete(liveId);
    this.logger.log(
      `[LIVE_ARRIVAL] ${liveId}: the arrival ${op} answers again after ${failed} failed call(s)`
    );
  }

  /** The live is purged: an outage still open on it is reported with its count, then forgotten. */
  private closeArrivalOutages(liveId: string): void {
    const refused = this.unknownToRedis.get(liveId);
    if (refused !== undefined) {
      this.unknownToRedis.delete(liveId);
      this.logger.warn(
        `[LIVE_SEAT] ${liveId}: purged while Redis still refused its seats (${refused} refused take(s))`
      );
    }
    const barred = this.barredWithoutRow.get(liveId);
    if (barred !== undefined) {
      this.barredWithoutRow.delete(liveId);
      this.logger.log(
        `[LIVE_SEAT] ${liveId}: purged, ${barred} take(s) were refused to a viewer Redis barred and the row allowed`
      );
    }
    for (const op of ['note', 'read'] as const) {
      const failed = this.arrivalOutages[op].get(liveId);
      if (failed === undefined) continue;
      this.arrivalOutages[op].delete(liveId);
      this.logger.warn(
        `[LIVE_ARRIVAL] ${liveId}: purged with the arrival ${op} still failing (${failed} failed call(s))`
      );
    }
  }

  /** The accounts blocked either way with the reader - read once per poll, handed to every reader of it. */
  async blockedFor(viewerId: string): Promise<Set<string>> {
    return new Set(await blockedUserIdsFor(this.db.manager, viewerId));
  }

  /**
   * THE ARRIVAL LINES of a poll ("X a rejoint", owner 2026-11-07 - the reversal of "a count, never an
   * identity", lives.md "Arrival lines"), for a viewer the chat is served to. Read AFTER the
   * manifest let them watch. What this reader may see: not themselves, not an account blocked either
   * way, not a viewer the broadcaster removed. THE RATE RULE IS A COUNT, never a clock: at most
   * {@link LIVE_ARRIVALS_PER_POLL} are named, the rest of what the poll read is folded into
   * `arrivalsMore`; the cursor passes everything read, filtered or folded, so nothing is served twice.
   * A first poll (`after` undefined) reads the top only: a joiner is told no history.
   *
   * `null` when Redis does not answer: the caller then omits the fields and the client keeps its
   * cursor - an outage costs lines, never the poll.
   */
  async readArrivals(
    viewerId: string,
    liveId: string,
    after: number | undefined,
    blockedIds: BlockedSource
  ): Promise<LiveArrivalsBlock | null> {
    let read: { top: number; rows: { userId: string; seq: number }[] };
    try {
      read = await this.seats.readArrivals(liveId, after ?? null);
      this.arrivalsAnswered('read', liveId);
    } catch (e) {
      this.arrivalsFailed('read', `the arrivals did not answer`, liveId, e);
      return null;
    }
    if (after === undefined) return { arrivals: [], arrivalsMore: 0, arrivalsCursor: read.top };
    if (read.rows.length === 0) {
      return { arrivals: [], arrivalsMore: 0, arrivalsCursor: after };
    }
    const blocked = await resolveBlocked(blockedIds);
    const removed: { viewerId: string }[] = await this.db.query(
      `SELECT "viewerId" FROM live_removed_viewers WHERE "liveId" = $1 AND "viewerId" = ANY($2::varchar[])`,
      [liveId, read.rows.map((r) => r.userId)]
    );
    const gone = new Set(removed.map((r) => r.viewerId));
    const visible = read.rows.filter(
      (r) => r.userId !== viewerId && !blocked.has(r.userId) && !gone.has(r.userId)
    );
    const named = visible.slice(0, LIVE_ARRIVALS_PER_POLL);
    return {
      arrivals: named,
      arrivalsMore: visible.length - named.length,
      arrivalsCursor: read.rows[read.rows.length - 1].seq,
    };
  }

  /**
   * THE VIEWER COUNT a manifest carries (lives.md, "The viewer count") - from the seats, no second
   * tracker: a viewer's from its own take (`taken`), the broadcaster's from a read-only count of the
   * same set. Asked by the manifest only: the key read shows no count, so it runs no count.
   */
  private async viewerCount(
    row: LiveRow,
    viewerId: string,
    taken: number | null
  ): Promise<number | null> {
    return row.broadcasterId === viewerId ? this.seats.watching(row.id) : taken;
  }

  /**
   * The watch rule ({@link assertMayWatch}) for a caller outside this service - the live chat's
   * writes (WP-L6), which are refused exactly as the key is. Throws the same typed refusals.
   */
  async mayWatch(viewerId: string, liveId: string): Promise<void> {
    // A WRITE to the live (a chat line, a burst): never by an admin across the review cohort's
    // boundary - `adminSeesCohort` opens the key and the manifest to judge a report, nothing more.
    await this.assertMayWatch(this.db.manager, viewerId, liveId, { adminSeesCohort: false });
  }

  /**
   * The watch rule, then the chat's own: a named reader the chat is withheld from
   * (`liveChatWithheldFromViewerSql`, owner 2026-11-04, fixed since 2026-12-23) is refused 403 `LIVE_CHAT_WITHHELD`. A 403
   * and not the 404 a withheld comment gets: the live is visible to them and they watch it, so a 404
   * would tell the client the live is gone (`isLiveOverRefusal`). The floating reactions stay open,
   * as a post's reactions do - they ask {@link mayWatch} only.
   */
  async mayChat(viewerId: string, liveId: string): Promise<void> {
    const row = await this.assertMayWatch(this.db.manager, viewerId, liveId, {
      adminSeesCohort: false,
    });
    if (row.chatWithheld) {
      this.logger.debug(`[LIVE_CHAT] ${liveId} refused to ${short(viewerId)}: chat withheld`);
      throw new ForbiddenException({ code: 'LIVE_CHAT_WITHHELD' });
    }
  }

  /**
   * Who may read a live's key and manifest:
   *
   * - absent, NOT VISIBLE to the viewer (the rule of a post by the same broadcaster or association,
   *   `liveVisibleToViewerSql` - spaces respected), or a broadcaster blocked either way: 404
   *   `LIVE_NOT_FOUND` - invisible, as the feed hides them, and asked BEFORE the end so a 410 never
   *   tells an outsider that a live existed;
   * - ended: 410 to everybody, the broadcaster included - nothing is served after `endedAt`;
   * - a viewer the broadcaster removed: 403 `LIVE_VIEWER_REMOVED`.
   */
  private async assertMayWatch(
    manager: EntityManager,
    viewerId: string,
    liveId: string,
    opts: { adminSeesCohort: boolean }
  ): Promise<
    LiveRow & {
      serverNow: Date;
      chatWithheld: boolean;
      inAudience: boolean;
      chatSeq: number;
      reactionSeq: number;
    }
  > {
    // `serverNow` from the same clock that wrote `lastSegmentAt`, so a viewer compares like with like.
    // `chatWithheld` in the SAME statement as the visibility: one snapshot decides both, on every
    // open and every poll - so a grant revoked or granted holds from the next poll on.
    // `inAudience`: the same visibility WITHOUT the review cohort's exception, in the same snapshot.
    // A platform admin who opens a reported cohort live passes `visible` and is NOT in its audience;
    // the arrival note reads this one, so the admin is announced to nobody across the cohort wall.
    const rows: (LiveRow & {
      serverNow: Date;
      visible: boolean;
      inAudience?: boolean;
      chatWithheld: boolean;
      chatSeq: number;
      reactionSeq: number;
    })[] = await manager.query(
      `SELECT ${LIVE_COLUMNS}, "chatSeq", "reactionSeq", now() AS "serverNow",
                ${liveVisibleToViewerSql('lives', '$2', opts)} AS visible,
                ${
                  opts.adminSeesCohort
                    ? `${liveVisibleToViewerSql('lives', '$2', { ...opts, adminSeesCohort: false })} AS "inAudience",`
                    : ''
                }
                ${liveChatWithheldFromViewerSql('lives', '$2')} AS "chatWithheld"
           FROM lives WHERE id = $1`,
      [liveId, viewerId]
    );
    const found = rows[0];
    if (!found) {
      // A live staff CUT and already purged is still a 410 that says so, to whom it was visible.
      await this.refuseIfCut(manager, liveId, viewerId, 'viewer');
      throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
    }
    const { visible, chatWithheld, inAudience, ...rest } = found;
    // `=== true`, as `visible`: only an explicit true withholds. Without the cohort exception asked,
    // `visible` IS the audience.
    const row = {
      ...rest,
      chatWithheld: chatWithheld === true,
      inAudience: opts.adminSeesCohort ? inAudience === true : visible === true,
    };
    // `=== true` and nothing looser: a driver answering `'t'` must not widen the gate.
    if (visible !== true) {
      this.logger.debug(`[LIVE] ${liveId} hidden from ${short(viewerId)}: not in its audience`);
      throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
    }
    const own = row.broadcasterId === viewerId;
    if (!own && (await isBlockedBetween(manager, viewerId, row.broadcasterId))) {
      this.logger.debug(`[LIVE] ${liveId} hidden from ${short(viewerId)}: a block`);
      throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
    }
    if (row.endedAt) throw liveEnded(row.endedAt, row.endReason);
    if (!own) {
      const removed: unknown[] = await manager.query(
        `SELECT 1 FROM live_removed_viewers WHERE "liveId" = $1 AND "viewerId" = $2`,
        [liveId, viewerId]
      );
      if (removed.length > 0) {
        this.logger.debug(`[LIVE] ${liveId} refused to removed viewer ${short(viewerId)}`);
        throw new ForbiddenException({ code: 'LIVE_VIEWER_REMOVED' });
      }
    }
    return row;
  }
}

/**
 * THE ONE 410 OF THE LIVE API: `{ code: 'LIVE_ENDED', endedAt, endReason }`. `endReason` is what a
 * screen branches on - `cut` (staff ended it, WP-L8) is told apart from every other end, never by a
 * message. Either field is null only when the server no longer knows (a live deleted mid-store).
 */
export function liveEnded(endedAt: Date | null, endReason: LiveEndReason | null): GoneException {
  return new GoneException({ code: 'LIVE_ENDED', endedAt, endReason });
}

/** The viewer's answer: the row and its key, already opened by the caller (`openLiveKey`). */
function toView(row: LiveRow, key: string): LiveView {
  return {
    id: row.id,
    broadcasterId: row.broadcasterId,
    associationId: row.associationId,
    startedAt: row.startedAt,
    lastSegmentAt: row.lastSegmentAt,
    nextIndex: row.nextIndex,
    key,
    title: row.title,
    keepsReplay: row.keepsReplay,
    replayChatKept: isReplayChatKept(),
  };
}

/**
 * The organiser's "Rediffusion" choice as a start request carries it (owner, 2026-11-20): absent is
 * ON (the switch's default), a boolean is that choice, anything else is refused 400
 * `LIVE_REPLAY_INVALID` before anything is written.
 */
export function parseReplayChoice(raw: unknown): boolean {
  if (raw === undefined || raw === null) return true;
  if (typeof raw !== 'boolean') throw new BadRequestException({ code: 'LIVE_REPLAY_INVALID' });
  return raw;
}

/**
 * A live's TITLE as a request carries it (owner, 2026-11-07): absent or null is "no title"; a string
 * is trimmed, and blank is "no title" too (stored NULL, never ''). Refused 400 `LIVE_TITLE_INVALID`
 * (with `maxChars`) when it is not a string, holds a control character (a line break included: a
 * title is one line, on a card and in a push), or is longer than {@link LIVE_TITLE_MAX_CHARS}
 * characters - counted in code points, as PostgreSQL's `char_length` counts them.
 */
export function parseLiveTitle(raw: unknown): string | null {
  if (raw === undefined || raw === null) return null;
  const refuse = () =>
    new BadRequestException({ code: 'LIVE_TITLE_INVALID', maxChars: LIVE_TITLE_MAX_CHARS });
  if (typeof raw !== 'string') throw refuse();
  const title = raw.trim();
  if (title === '') return null;
  if (/\p{Cc}/u.test(title) || [...title].length > LIVE_TITLE_MAX_CHARS) throw refuse();
  return title;
}

/**
 * A staff decision's `{ reason, details? }` - a cut or a withdrawal: a reason CODE from
 * {@link LIVE_CUT_REASONS} (400 `LIVE_CUT_REASON_INVALID`), and an optional note of at most
 * {@link LIVE_CUT_DETAILS_MAX} characters (400 `LIVE_CUT_DETAILS_INVALID`), blank read as none.
 */
function parseModerationNote(input: { reason?: unknown; details?: unknown }): {
  reason: LiveCutReason;
  details: string | null;
} {
  const reason = input.reason;
  if (typeof reason !== 'string' || !(LIVE_CUT_REASONS as readonly string[]).includes(reason)) {
    throw new BadRequestException({ code: 'LIVE_CUT_REASON_INVALID' });
  }
  const rawDetails = input.details ?? null;
  if (
    rawDetails !== null &&
    (typeof rawDetails !== 'string' || rawDetails.length > LIVE_CUT_DETAILS_MAX)
  ) {
    throw new BadRequestException({ code: 'LIVE_CUT_DETAILS_INVALID' });
  }
  const details = typeof rawDetails === 'string' && rawDetails.trim() !== '' ? rawDetails : null;
  return { reason: reason as LiveCutReason, details };
}

/** A staff decision's note as the journal keeps it: the reason code, and the moderator's words after it. */
function noteText(reason: LiveCutReason, details: string | null): string {
  return details ? `${reason}: ${details}` : reason;
}

/**
 * An account id from a URL, as every account id is compared: trimmed, lower case, at most 255
 * characters. The erased tombstone is refused: it pools every erased account, so no decision may
 * name it. 400 `LIVE_ACCOUNT_INVALID`.
 */
function parseAccountId(raw: string): string {
  const id = raw.trim().toLowerCase();
  if (id === '' || id.length > 255 || id === DELETED_ACCOUNT.toLowerCase()) {
    throw new BadRequestException({ code: 'LIVE_ACCOUNT_INVALID' });
  }
  return id;
}

/** The cause of a failure on one line - an axios error carries a whole socket graph otherwise. */
function causeOf(e: unknown): string {
  const code = (e as { code?: string } | null)?.code;
  const status = (e as { response?: { status?: number } } | null)?.response?.status;
  const message = e instanceof Error ? e.message : String(e);
  return `${code ?? ''} ${status ?? ''} ${message}`.replace(/\s+/g, ' ').trim();
}
