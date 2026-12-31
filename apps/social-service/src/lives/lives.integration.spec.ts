/**
 * LIVES AGAINST A REAL POSTGRESQL - migrations 091 and 094, `LivesService`, the live sweep, the push
 * to the followers when a live goes on air, and the lives part of the account erasure (WP-L2, WP-L3,
 * WP-L7; docs/wiki/services/lives.md).
 *
 * What a mocked repository cannot judge is exactly what this module rests on: the row lock and the
 * committed reservation that order a segment and an end without holding a pooled connection across
 * the store, the partial unique index (one open live per broadcaster), the CHECK
 * tying an end to its reason, the cascade from a live to its segments and removed viewers, and the
 * sweep's predicates read against the DATABASE clock. So the service runs here on a real connection,
 * with the media store replaced by an in-memory one that keeps the media service's vocabulary.
 *
 * NO WALL CLOCK IS ASSERTED: a live "silent for two minutes" or "started 61 minutes ago" is a row
 * whose timestamps were moved back by SQL, relative to the database's own `now()`.
 *
 * GATED ON `SOCIAL_IT_DATABASE_URL`, like the other integration files. Run it against a throwaway
 * PostgreSQL:
 *
 *   docker run -d --rm --name live-it -e POSTGRES_PASSWORD=it -p 55447:5432 postgres:18-alpine
 *   SOCIAL_IT_DATABASE_URL=postgres://postgres:it@localhost:55447/postgres bun run test -- lives.integration
 *
 * Everything happens in a throwaway schema, dropped at the end.
 */
import type { UsageActivity } from '../usage/usage-activity';
import { createCipheriv, randomBytes } from 'crypto';
import { readFileSync } from 'fs';
import { join } from 'path';
import { Client } from 'pg';
import { DataSource } from 'typeorm';
import { HttpStatus, Logger, ServiceUnavailableException } from '@nestjs/common';
import { takeLogged } from '../common/testing/integration-log-guard.it-fixture';
import { LIVE_ENTITIES } from './lives.module';
import { LivesService } from './lives.service';
import { LiveChatService } from './live-chat.service';
import { LiveChatController } from './live-chat.controller';
import { LivesController } from './lives.controller';
import { liveChatAad } from './live-chat-seal';
import { LIVE_KEY_ENCRYPTION_SECRET_ENV } from './live-key-at-rest';
import { LiveRetentionScheduler } from './live-retention.scheduler';
import { LiveReportAgeScheduler } from './live-report-age.scheduler';
import { LiveAnnouncer, liveAudienceSql } from './live-announcer';
import { LiveListSignal } from './live-list-signal';
import { derivePosterKey } from './live-poster-key';
import { LiveSeatRefused, seatMember, type LiveSeats } from './live-seats';
import type { LivePurgeResult, LiveSegmentStore, LiveTrimResult } from './live-segment-store';
import {
  LIVE_CHAT_BACKLOG,
  LIVE_INGEST_MAX_CONCURRENT,
  LIVE_MANIFEST_WINDOW,
  LIVE_RETAINED_SEGMENTS,
  LIVE_SEGMENT_BURST,
  LIVE_RULES_VERSION,
  LIVE_SEAT_LEASE_MS,
  LIVE_STARTS_PER_HOUR,
  LIVE_TRIM_BATCH,
} from './live.constants';
import { AssociationsService } from '../associations/associations.service';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { ModerationService } from '../moderation/moderation.service';
import { FollowRequestsService } from '../follows/follow-requests.service';
import { ContentReport } from '../moderation/entities/content-report.entity';
import type { UserModeration } from '../moderation/entities/user-moderation.entity';
import type { Repository } from 'typeorm';
import type { PostNotificationsService } from '../posts/post-notifications.service';
import type { RedisService } from '../common/redis';
import { ReelRetentionScheduler } from '../posts/reel-retention.scheduler';
import type { PostMediaRetentionService } from '../posts/post-media-retention.service';
import type { Post } from '../posts/entities/post.entity';
import { ACTIVITY_DUMP_SQL, settledFlag, untilWaiting } from '../common/lock-wait.it-fixture';
import {
  DELETED_ACCOUNT,
  ERASURE_LIVES_LOCK_SQL,
  LIVES_ERASURE_STATEMENTS,
  runErasureStatements,
} from '../internal/account-erasure';
import { createModerationJournal } from '../common/testing/moderation-journal.it-fixture';
import { applyReportCarryMigration } from '../common/testing/report-carry.it-fixture';
import { applyRetentionExpiresAtSlice2 } from '../migrations/retention-expires-at-2.it-schema';

const URL = process.env.SOCIAL_IT_DATABASE_URL;
/** The usage dashboard's daily count (`usage/usage-activity.ts`): the metrics it was told of. */
const usage = { count: jest.fn(() => Promise.resolve()) };
const maybe = URL ? describe : describe.skip;

const MIGRATION = readFileSync(join(__dirname, '..', 'migrations', '091_lives.sql'), 'utf8');
/** Core's retention durations (its migration 025): the replay's lifetime is read from them. */
const CORE_RETENTION = readFileSync(
  join(
    __dirname,
    '..',
    '..',
    '..',
    'core-service',
    'src',
    'migrations',
    '025_platform_config_retention.sql'
  ),
  'utf8'
);
/** Core migration 059: the media tombstone column that `readRetentionDays` selects with the others. */
const CORE_RETENTION_MEDIA_TOMBSTONE = readFileSync(
  join(
    __dirname,
    '..',
    '..',
    '..',
    'core-service',
    'src',
    'migrations',
    '059_platform_config_retention_media_tombstone.sql'
  ),
  'utf8'
);
const ANNOUNCED_AT = readFileSync(
  join(__dirname, '..', 'migrations', '094_live_announced_at.sql'),
  'utf8'
);
const MODERATION = readFileSync(
  join(__dirname, '..', 'migrations', '097_live_moderation.sql'),
  'utf8'
);
const CHAT = readFileSync(join(__dirname, '..', 'migrations', '098_live_chat.sql'), 'utf8');
const LADDER = readFileSync(
  join(__dirname, '..', 'migrations', '099_live_strikes_and_reported_chat_lines.sql'),
  'utf8'
);
const KEY_AT_REST = readFileSync(
  join(__dirname, '..', 'migrations', '110_live_key_at_rest.sql'),
  'utf8'
);
const ASSOCIATION_LAST_LIVE = readFileSync(
  join(__dirname, '..', 'migrations', '139_association_last_live_announced_at.sql'),
  'utf8'
);
const TITLE_AND_POSTER = readFileSync(
  join(__dirname, '..', 'migrations', '140_live_title_and_poster.sql'),
  'utf8'
);
const POSTER_PREVIOUS = readFileSync(
  join(__dirname, '..', 'migrations', '141_live_poster_previous.sql'),
  'utf8'
);
const CHAT_MENTIONS = readFileSync(
  join(__dirname, '..', 'migrations', '154_live_chat_mentions.sql'),
  'utf8'
);
const REELS = readFileSync(join(__dirname, '..', 'migrations', '069_posts_reels.sql'), 'utf8');
/** Migration 194: the `association` end reason and the reported line's live owners (decisions 7, 18). */
const ENDED_BY_ASSOCIATION = readFileSync(
  join(__dirname, '..', 'migrations', '194_live_ended_by_its_association.sql'),
  'utf8'
);
const LIVE_REPLAYS = readFileSync(
  join(__dirname, '..', 'migrations', '156_live_replays.sql'),
  'utf8'
);
/** Migration 238: the chat kept with its replay (`replayPostId` cascades from the post, `atMs`). */
const CHAT_REPLAY = readFileSync(
  join(__dirname, '..', 'migrations', '238_live_chat_replay.sql'),
  'utf8'
);
/** The secret live keys are sealed under in this file (migration 110). */
const KEY_SECRET = 'live-key-it-throwaway-secret-0123456789abcdef';

const ALICE = 'a'.repeat(64);
const BOB = 'b'.repeat(64);
const CAROL = 'c'.repeat(64);
const DAVE = 'd'.repeat(64);
const EVE = 'e'.repeat(64);
/** A member who shares NO space with the others (another campus, another formation). */
const FRANK = 'f'.repeat(64);
const SE = `'saint-etienne'`;
const GA = `'gardanne'`;
const KEY = '0f'.repeat(32);
const ASSO = '11111111-1111-4111-8111-111111111111';

/**
 * The media store, in memory, answering as `POST media/internal/live-purge` does: the deletes, the
 * failures, and a RE-LISTING after them. `failStore` / `failPurge` make it refuse; `holdNextStore`
 * suspends the next store until released, `holdStores` every store - which is how a test stalls a
 * slow media-service while an ingest is between its reservation and its confirm.
 */
class MemoryStore implements LiveSegmentStore {
  readonly objects = new Map<string, Buffer>();
  failStore = false;
  /** The purge call fails in transport (it throws). */
  failPurge = false;
  /** The purge ANSWERS, but with a store that refused some deletes (the media service's `failed`). */
  refuseDeletes = false;
  /** The trim call fails in transport (it throws). */
  failTrim = false;
  /** The trim ANSWERS, but the store refused every delete. */
  refuseTrimDeletes = false;
  private hold: { entered: () => void; release: Promise<void> } | null = null;
  private trimHold: { entered: () => void; release: Promise<void> } | null = null;
  private gate: { entered: number; release: Promise<void> } | null = null;

  /** The next store waits for `release`; resolves `entered` once it is inside. */
  holdNextStore(): { entered: Promise<void>; release: () => void } {
    let entered!: () => void;
    let release!: () => void;
    const enteredP = new Promise<void>((r) => (entered = r));
    const releaseP = new Promise<void>((r) => (release = r));
    this.hold = { entered, release: releaseP };
    return { entered: enteredP, release };
  }

  /** The next trim delete waits for `release`; resolves `entered` once it is inside. */
  holdNextTrim(): { entered: Promise<void>; release: () => void } {
    let entered!: () => void;
    let release!: () => void;
    const enteredP = new Promise<void>((r) => (entered = r));
    const releaseP = new Promise<void>((r) => (release = r));
    this.trimHold = { entered, release: releaseP };
    return { entered: enteredP, release };
  }

  /** EVERY store waits until `release`; `entered()` counts the ones waiting. */
  holdStores(): { entered: () => number; release: () => void } {
    let release!: () => void;
    const gate = { entered: 0, release: new Promise<void>((r) => (release = r)) };
    this.gate = gate;
    return {
      entered: () => gate.entered,
      release: () => {
        this.gate = null;
        release();
      },
    };
  }

  async store(liveId: string, name: string, data: Buffer): Promise<void> {
    const hold = this.hold;
    if (hold) {
      this.hold = null;
      hold.entered();
      await hold.release;
    }
    const gate = this.gate;
    if (gate) {
      gate.entered += 1;
      await gate.release;
    }
    if (this.failStore) throw Object.assign(new Error('store down'), { code: 'ECONNREFUSED' });
    this.objects.set(`live/${liveId}/${name}`, data);
  }

  async purge(liveId: string): Promise<LivePurgeResult> {
    const prefix = `live/${liveId}/`;
    const keys = [...this.objects.keys()].filter((k) => k.startsWith(prefix));
    if (this.failPurge) throw Object.assign(new Error('store down'), { code: 'ECONNREFUSED' });
    if (this.refuseDeletes) return { deleted: 0, failed: keys.length, remaining: keys.length };
    for (const k of keys) this.objects.delete(k);
    return { deleted: keys.length, failed: 0, remaining: 0 };
  }

  async deleteSegments(liveId: string, names: string[]): Promise<LiveTrimResult> {
    const trimHold = this.trimHold;
    if (trimHold) {
      this.trimHold = null;
      trimHold.entered();
      await trimHold.release;
    }
    if (this.failTrim) throw Object.assign(new Error('store down'), { code: 'ECONNREFUSED' });
    if (this.refuseTrimDeletes) return { deleted: [], failed: names };
    for (const name of names) this.objects.delete(`live/${liveId}/${name}`);
    return { deleted: names, failed: [] };
  }

  async listLives(): Promise<string[]> {
    return [...new Set([...this.objects.keys()].map((k) => k.split('/')[1]))];
  }

  countFor(liveId: string): number {
    return [...this.objects.keys()].filter((k) => k.startsWith(`live/${liveId}/`)).length;
  }
}

/**
 * The viewer seats, in memory, answering as `LiveSeats` does: one seat per (live, viewer), a cap,
 * and the typed 503 `LIVE_FULL` past it. The cap's ATOMICITY is the Lua script's, proven against a
 * real Redis in `live-seats.spec.ts`; this proves where the service takes and gives seats.
 *
 * The three sets the take reads or an end writes (`open`, `closed`, `barred`) answer as the Lua
 * scripts do, proven against a real Redis in the same spec: a take on a live that is not open, or by
 * a barred viewer, is refused and seats nobody; an open on a closed live opens nothing.
 */
class MemorySeats {
  cap = Number.POSITIVE_INFINITY;
  readonly held = new Set<string>();
  /** The lives a seat may be taken on, the ended ones not purged yet, and the removed viewers. */
  readonly openLives = new Set<string>();
  readonly closedLives = new Set<string>();
  readonly barred = new Set<string>();

  /**
   * The viewers a FULL watch check let in (the real lease stamp, `STAMP_VERIFIED_LUA`), with whether
   * the chat was withheld from them. `lapseLeases()` is the 30 s passing: the gate then answers null
   * until the next full check.
   */
  readonly verified = new Map<string, boolean>();
  /** How many manifest polls the gate admitted without the watch rule (the proof it ran). */
  gated = 0;

  /** The seat lease running out on every viewer's last full check, as the real clock does it. */
  lapseLeases(): void {
    this.verified.clear();
  }

  /** What a Redis that lost its data holds: nothing. */
  wipe(): void {
    this.verified.clear();
    this.held.clear();
    this.openLives.clear();
    this.closedLives.clear();
    this.barred.clear();
  }

  async open(liveId: string, removedViewers: readonly string[]): Promise<boolean> {
    const id = liveId.toLowerCase();
    if (this.closedLives.has(id)) return false;
    this.openLives.add(id);
    for (const v of removedViewers) this.barred.add(seatMember(liveId, v));
    return true;
  }

  async bar(liveId: string, viewerId: string): Promise<void> {
    this.barred.add(seatMember(liveId, viewerId));
    this.held.delete(seatMember(liveId, viewerId));
  }

  async close(liveId: string, releaseSeats: boolean): Promise<number> {
    const id = liveId.toLowerCase();
    const prefix = seatMember(liveId, '');
    this.closedLives.add(id);
    this.openLives.delete(id);
    for (const m of this.barred) if (m.startsWith(prefix)) this.barred.delete(m);
    if (!releaseSeats) return 0;
    const gone = [...this.held].filter((m) => m.startsWith(prefix));
    for (const m of gone) this.held.delete(m);
    return gone.length;
  }

  async forget(liveId: string): Promise<void> {
    const prefix = seatMember(liveId, '');
    this.openLives.delete(liveId.toLowerCase());
    for (const m of this.barred) if (m.startsWith(prefix)) this.barred.delete(m);
    this.closedLives.delete(liveId.toLowerCase());
  }

  async take(liveId: string, viewerId: string): Promise<number> {
    const member = seatMember(liveId, viewerId);
    if (!this.openLives.has(liveId.toLowerCase())) throw new LiveSeatRefused('closed');
    if (this.barred.has(member)) throw new LiveSeatRefused('barred');
    if (!this.held.has(member) && this.held.size >= this.cap) {
      throw new ServiceUnavailableException({ code: 'LIVE_FULL', viewerCap: this.cap });
    }
    this.held.add(member);
    return this.count(liveId);
  }

  async gate(
    liveId: string,
    viewerId: string
  ): Promise<{ watching: number; chatWithheld: boolean } | null> {
    const member = seatMember(liveId, viewerId);
    if (
      !this.openLives.has(liveId.toLowerCase()) ||
      this.barred.has(member) ||
      !this.held.has(member) ||
      !this.verified.has(member)
    ) {
      return null;
    }
    this.gated++;
    return { watching: this.count(liveId), chatWithheld: this.verified.get(member) === true };
  }

  async stampVerified(liveId: string, viewerId: string, chatWithheld: boolean): Promise<void> {
    const member = seatMember(liveId, viewerId);
    if (this.held.has(member)) this.verified.set(member, chatWithheld);
  }

  /** How many times the broadcaster's read-only count was asked. */
  watchingCalls = 0;

  async watching(liveId: string): Promise<number | null> {
    this.watchingCalls++;
    return this.count(liveId);
  }

  /** Makes the list's counts fail, as a Redis outage does (`watchingMany` answers null). */
  countsDown = false;

  async watchingMany(liveIds: string[]): Promise<Map<string, number> | null> {
    if (this.countsDown) return null;
    return new Map(liveIds.map((id) => [id, this.count(id)]));
  }

  private count(liveId: string): number {
    const prefix = seatMember(liveId, '');
    return [...this.held].filter((m) => m.startsWith(prefix)).length;
  }

  async release(liveId: string, viewerId: string): Promise<void> {
    this.held.delete(seatMember(liveId, viewerId));
  }

  /** The arrivals log, as the Redis scripts keep it: once per viewer per live, ascending seq. */
  readonly arrivalLog = new Map<string, { userId: string; seq: number }[]>();
  /** Makes the arrivals read fail, as a Redis outage does. */
  arrivalsDown = false;
  /** Makes ONLY the arrivals read fail (a deterministic fault of the read, the note answering). */
  arrivalsReadDown = false;

  async noteArrival(liveId: string, viewerId: string): Promise<boolean> {
    if (this.arrivalsDown) throw new Error('ECONNREFUSED');
    const log = this.arrivalLog.get(liveId) ?? [];
    if (log.some((r) => r.userId === viewerId)) return false;
    log.push({ userId: viewerId, seq: (log[log.length - 1]?.seq ?? 0) + 1 });
    this.arrivalLog.set(liveId, log);
    return true;
  }

  async readArrivals(liveId: string, after: number | null) {
    if (this.arrivalsDown || this.arrivalsReadDown) throw new Error('ECONNREFUSED');
    const log = this.arrivalLog.get(liveId) ?? [];
    const top = log[log.length - 1]?.seq ?? 0;
    return { top, rows: after === null ? [] : log.filter((r) => r.seq > after).slice(0, 50) };
  }

  async forgetArrivals(liveId: string): Promise<void> {
    this.arrivalLog.delete(liveId);
  }
}

/** The HTTP status a Nest exception would answer, and its body's `code`. */
async function refusal(p: Promise<unknown>): Promise<{ status: number; code?: string }> {
  try {
    await p;
  } catch (e) {
    const err = e as { getStatus?: () => number; getResponse?: () => unknown };
    const body = err.getResponse?.() as { code?: string } | undefined;
    return { status: err.getStatus?.() ?? -1, code: body?.code };
  }
  throw new Error('expected a refusal, got an answer');
}

maybe('lives against PostgreSQL (migrations 091, 094, 097, 098, 099, 110, 139)', () => {
  const schema = `lives_it_${Math.random().toString(36).slice(2, 10)}`;
  let admin: Client;
  let ds: DataSource;
  let store: MemoryStore;
  /** The feed cache's generation moves: each replay published, cut, evicted or erased counts one. */
  let feedGenerations = 0;
  /** Every socket frame the service published: `[type, data, userIds]`. */
  const frames: [string, Record<string, unknown>, string[]][] = [];
  const feedCache = {
    incr: async () => (feedGenerations += 1),
    deleteByPattern: async () => 0,
    publishChannelEvent: async (type: string, data: Record<string, unknown>, userIds: string[]) => {
      frames.push([type, data, userIds]);
    },
  } as unknown as RedisService;
  /** The REAL retention worker on this database: what deletes a replay post by its own per-row path. */
  const replayRetentionFor = (source: DataSource) =>
    new ReelRetentionScheduler(
      { manager: source.manager } as unknown as Repository<Post>,
      { purgeReelBlobs: async () => ({}) } as unknown as PostMediaRetentionService,
      feedCache
    );
  let lives: LivesService;
  let sweeper: LiveRetentionScheduler;
  let announcer: LiveAnnouncer;
  /** Every `pushNotice` the announcer made - the one pipeline, faked at its seam. */
  const notices: Parameters<PostNotificationsService['pushNotice']>[0][] = [];
  /** Every in-app notification written (the cut's notice to its broadcaster, WP-L8). */
  const bell: Parameters<PostNotificationsService['createNotification']>[0][] = [];
  const notifications = {
    // Only ALICE has a name: BOB is the broadcaster with no `users` name to give.
    resolveDisplayName: async (id: string) => (id === ALICE ? 'Alice' : null),
    pushNotice: async (data: Parameters<PostNotificationsService['pushNotice']>[0]) => {
      notices.push(data);
      return data.recipientIds.length;
    },
    createNotification: async (
      data: Parameters<PostNotificationsService['createNotification']>[0]
    ) => {
      bell.push(data);
    },
  } as unknown as PostNotificationsService;
  const liveEnabledBefore = process.env.LIVE_ENABLED;
  const keySecretBefore = process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV];
  let seats: MemorySeats;
  const muted = new Set<string>();
  const mayActAs = new Set<string>();
  /** `AssociationsService`'s own moderation-scope methods, over this database and nothing else. */
  const realModerationScope = Object.assign(Object.create(AssociationsService.prototype), {
    memberRepo: { query: (sql: string, params: unknown[]) => ds.query(sql, params) },
    logger: new Logger('lives-it-moderation-scope'),
  }) as AssociationsService;
  const q = (sql: string, params: unknown[] = []) => ds.query(sql, params);

  beforeAll(async () => {
    admin = new Client({ connectionString: URL });
    await admin.connect();
    await admin.query(`CREATE SCHEMA ${schema}`);
    ds = new DataSource({
      type: 'postgres',
      url: URL,
      // `content_reports`: a live is reported through the posts' one report store (WP-L8, D6).
      entities: [...LIVE_ENTITIES, ContentReport],
      synchronize: false,
      // Named after the suite's schema: a lock wait is looked for among THIS suite's sessions.
      extra: { options: `-c search_path=${schema}`, application_name: schema },
    });
    await ds.initialize();
    // The one other table the service reads, in the shape it reads it (core-service owns it).
    await q(`CREATE TABLE user_blocks ("blockerId" varchar(255), "blockedId" varchar(255))`);
    // And the three the announcement reads (WP-L7), in the columns it reads.
    await q(
      `CREATE TABLE user_follows ("followerUserId" varchar(255), "followedUserId" varchar(255),
         status varchar(16) NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid())`
    );
    await q(
      `CREATE TABLE association_follows ("followerUserId" varchar(255), "associationId" uuid)`
    );
    await q(`CREATE TABLE associations (id uuid, name varchar, "logoMediaId" varchar,
      type varchar NOT NULL DEFAULT 'association', "parentAssociationId" uuid, archived boolean NOT NULL DEFAULT false)`);
    // Migration 139 (WP-1b) adds the association's last announced live, applied TWICE as the deploy
    // may re-run it.
    await q(ASSOCIATION_LAST_LIVE);
    await q(ASSOCIATION_LAST_LIVE);
    // And the ones a live's VISIBILITY reads (`liveVisibleToUserSql`, the rule of a post), in the
    // columns `reader-spaces.ts` reads. ALICE..EVE share Saint-Etienne ICM; FRANK is in Gardanne
    // ISMIN and shares no space with any of them.
    await q(
      `CREATE TABLE users (id varchar(255) PRIMARY KEY, admin boolean NOT NULL DEFAULT false,
         campus varchar(32), cursus jsonb NOT NULL DEFAULT '[]', "displayName" varchar, posts text[] NOT NULL DEFAULT '{}')`
    );
    // The report store, in the columns `ModerationService` writes and the cut marks reviewed.
    await q(
      `CREATE TABLE content_reports (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         "reporterId" varchar NOT NULL, "contentType" varchar(30) NOT NULL, "contentId" varchar NOT NULL,
         reason varchar(50) NOT NULL, details text, status varchar(20) NOT NULL DEFAULT 'pending',
         "reviewedBy" varchar, "reviewedAt" timestamptz, "reportedUserId" varchar,
         "createdAt" timestamp NOT NULL DEFAULT now())`
    );
    // `bdeAssociationId` and `permissions`: what a BDE moderator's SCOPE reads (`viewerModerates`,
    // owner 2026-11-02) - no BDE governs here, so every live answers false.
    await q(`CREATE TABLE spaces (formation varchar, campus varchar, "bdeAssociationId" uuid)`);
    await q(`INSERT INTO spaces (formation, campus) VALUES ('ICM', ${SE}), ('ISMIN', ${GA})`);
    await q(
      `CREATE TABLE association_members ("associationId" uuid, "userId" varchar(255),
         permissions integer NOT NULL DEFAULT 0)`
    );
    await q(
      `CREATE TABLE association_audiences ("associationId" uuid, formation varchar, campus varchar)`
    );
    await q(`CREATE TABLE read_grants (user_id varchar(255), campus varchar, formation varchar)`);
    for (const id of [ALICE, BOB, CAROL, DAVE, EVE]) {
      await q(
        `INSERT INTO users (id, campus, cursus) VALUES ($1, ${SE}, '[{"formation":"ICM"}]')`,
        [id]
      );
    }
    await q(
      `INSERT INTO users (id, campus, cursus) VALUES ($1, ${GA}, '[{"formation":"ISMIN"}]')`,
      [FRANK]
    );
    // Applied TWICE: the deploy re-runs a file whose successor failed, so it must be a no-op then.
    await q(MIGRATION);
    await q(MIGRATION);
    await q(ANNOUNCED_AT);
    await q(ANNOUNCED_AT);
    await q(MODERATION);
    await q(MODERATION);
    await q(CHAT);
    await q(CHAT);
    // 099 references content_reports (the kept line's report), created above as core-service's.
    await q(LADDER);
    await q(LADDER);
    await q(KEY_AT_REST);
    await q(KEY_AT_REST);
    await q(TITLE_AND_POSTER);
    await q(TITLE_AND_POSTER);
    await q(POSTER_PREVIOUS);
    await q(POSTER_PREVIOUS);
    await q(CHAT_MENTIONS);
    await q(CHAT_MENTIONS);
    // A cut, a withdrawal, a removal and a replay's moderation read journal themselves (migration 195).
    await createModerationJournal(ds);
    await createModerationJournal(ds);
    // Core's `platform_config` (its retention columns are added below), and the `posts` table
    // migration 156 extends with the replay shape - applied TWICE, as every file here.
    await q(`CREATE TABLE platform_config (id int PRIMARY KEY)`);
    await q(CORE_RETENTION);
    await q(CORE_RETENTION);
    await q(CORE_RETENTION_MEDIA_TOMBSTONE);
    await q(`INSERT INTO platform_config (id) VALUES (1)`);
    // The cuts are stamped with their expiry by migration 268, as in production.
    await applyRetentionExpiresAtSlice2(q);
    // `ContentReport` maps no "expiresAt" (its sweep is raw SQL), so the schema builder would drop this index.
    await q(`DROP INDEX IF EXISTS "IDX_content_reports_expires_at"`);
    // The posts columns a replay is written with and read through (`publishReplay`, the post rule
    // `readPostOpenVerdict` asks), and the three tables that rule reads beside the live's.
    await q(`CREATE TABLE posts (id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      "authorId" varchar(255) NOT NULL, "associationId" uuid, markdown text NOT NULL DEFAULT '',
      "publishedAt" timestamptz, "feedNotifiedAt" timestamptz,
      anonymous boolean NOT NULL DEFAULT false, "studentsOnly" boolean NOT NULL DEFAULT false, "reachPublic" varchar(16), "reachSpaces" jsonb,
      "allowReposts" boolean NOT NULL DEFAULT true, "hiddenByModeration" boolean NOT NULL DEFAULT false,
      "scheduledAt" timestamptz,
      images jsonb NOT NULL DEFAULT '[]', comments jsonb NOT NULL DEFAULT '[]')`);
    // What the retention worker deletes beside the post (`purgeReel`).
    await q(`CREATE TABLE post_notifications (id serial PRIMARY KEY, "postId" varchar NOT NULL,
      "recipientId" varchar(255), "commentId" varchar(255), type varchar NOT NULL DEFAULT '')`);
    await q(`CREATE TABLE member_reposts ("postId" uuid, "reposterId" varchar(255))`);
    await q(`CREATE TABLE post_republications ("postId" uuid, "associationId" uuid)`);
    await q(`CREATE TABLE user_moderation ("userId" varchar(255), "isMuted" boolean)`);
    await q(REELS);
    await q(LIVE_REPLAYS);
    await q(LIVE_REPLAYS);
    await q(CHAT_REPLAY);
    await q(CHAT_REPLAY);
    await q(ENDED_BY_ASSOCIATION);
    await q(ENDED_BY_ASSOCIATION);
    await q(`CREATE TABLE IF NOT EXISTS channel_members ("nicknameSetAt" timestamptz)`);
    await applyReportCarryMigration({ query: (sql) => q(sql) });
    process.env.LIVE_ENABLED = 'true';
    process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV] = KEY_SECRET;
  });

  beforeEach(async () => {
    // A replay post names its live with no cascade (migration 156): it goes first.
    await q(`DELETE FROM posts`);
    await q(`DELETE FROM live_replay_cap_evictions`);
    await q(`DELETE FROM lives`);
    await q(`DELETE FROM live_starts`);
    await q(`DELETE FROM user_blocks`);
    await q(`DELETE FROM user_follows`);
    await q(`DELETE FROM association_follows`);
    await q(`DELETE FROM associations`);
    await q(`DELETE FROM association_members`);
    await q(`DELETE FROM association_audiences`);
    await q(`DELETE FROM read_grants`);
    await q(`DELETE FROM live_cuts`);
    await q(`DELETE FROM live_broadcast_withdrawals`);
    await q(`DELETE FROM live_chat_reported_lines`);
    await q(`DELETE FROM content_reports`);
    await q(`DELETE FROM moderation_journal`);
    await q(`DELETE FROM live_rules_acceptances`);
    // Every member accepted the first-live rules, as a member who broadcast once has (L11); the
    // rules' own tests take an acceptance away.
    await q(
      `INSERT INTO live_rules_acceptances ("userId", "rulesVersion") SELECT id, $1 FROM users`,
      [LIVE_RULES_VERSION]
    );
    bell.length = 0;
    // The previous test's announcements settle first, so none lands in this one's `notices`.
    await lives?.announcementsSettled();
    notices.length = 0;
    frames.length = 0;
    process.env.LIVE_ENABLED = 'true';
    muted.clear();
    mayActAs.clear();
    store = new MemoryStore();
    announcer = new LiveAnnouncer(ds, notifications);
    seats = new MemorySeats();
    lives = new LivesService(
      ds,
      store,
      {
        mayAct: async (userId: string, associationId: string) =>
          mayActAs.has(`${userId}:${associationId}`),
        mayActOnAny: async (userId: string, associationIds: string[]) =>
          new Set(associationIds.filter((id) => mayActAs.has(`${userId}:${id}`))),
        // The REAL post moderation scope (`moderatedPostIds`, `BDE_MODERATED_POST_IDS_SQL`) on this
        // database: what the replay's moderation read asks.
        mayModeratePost: (userId: string, postId: string, opts?: { isGlobalAdmin?: boolean }) =>
          realModerationScope.mayModeratePost(userId, postId, opts),
        mayReadToModeratePost: (
          userId: string,
          postId: string,
          opts?: { isGlobalAdmin?: boolean }
        ) => realModerationScope.mayReadToModeratePost(userId, postId, opts),
      } as unknown as AssociationsService,
      { isUserMuted: async (userId: string) => muted.has(userId) } as unknown as ModerationService,
      seats as unknown as LiveSeats,
      announcer,
      notifications,
      feedCache,
      replayRetentionFor(ds),
      usage as unknown as UsageActivity
    );
    sweeper = new LiveRetentionScheduler(lives);
  });

  afterAll(async () => {
    if (liveEnabledBefore === undefined) delete process.env.LIVE_ENABLED;
    else process.env.LIVE_ENABLED = liveEnabledBefore;
    if (keySecretBefore === undefined) delete process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV];
    else process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV] = keySecretBefore;
    await lives?.announcementsSettled();
    await ds?.destroy();
    await admin?.query(`DROP SCHEMA IF EXISTS ${schema} CASCADE`);
    await admin?.end();
  });

  /**
   * The pushes made so far, read once every announcement started has SETTLED: `ingest` answers
   * without waiting for its announcement (WP-L7), so the proof of completion is awaited, never a delay.
   */
  const pushed = async () => {
    await lives.announcementsSettled();
    return notices;
  };
  const start = (who = ALICE) => lives.start(who, { key: KEY });
  /** A live that keeps NO replay: the organiser asked for none, so the trim keeps the window alone and the end deletes it. */
  const startPlain = (who = ALICE) => lives.start(who, { key: KEY, replay: false });
  const segment = (n: number) => Buffer.from(`sealed segment ${n}`);

  it('builds the schema the entities declare: synchronize would change nothing on a live table', async () => {
    const pending = (await ds.driver.createSchemaBuilder().log()).upQueries.map((u) => u.query);
    // The one exemption: `live_chat_messages_replay_fk` (migration 238) points at `posts`, an entity of
    // another module that this file does not load, so the schema builder would drop it (the cascade it
    // carries is asserted by the replay chat tests below, against the real constraint).
    expect(
      pending.filter((sql) => /live/.test(sql) && !sql.includes('live_chat_messages_replay_fk'))
    ).toEqual([]);
  });

  describe('the live row and its key (WP-L2)', () => {
    it('counts one live started for the usage dashboard, and none for a refused start (docs/wiki/usage-dashboard.md)', async () => {
      usage.count.mockClear();
      await start();
      expect(usage.count.mock.calls).toEqual([['lives']]);
      usage.count.mockClear();
      // A refused start (the title is checked before anything is written) counts nothing.
      expect((await refusal(lives.start(ALICE, { key: 'short' }))).code).toBe('LIVE_KEY_INVALID');
      expect(usage.count).not.toHaveBeenCalled();
    });

    it('serves the key to any member, as a post CEK is', async () => {
      const live = await start();
      expect(live.key).toBe(KEY);
      await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ id: live.id, key: KEY });
      await expect(lives.listOpen(BOB)).resolves.toEqual([
        expect.objectContaining({ id: live.id, broadcasterId: ALICE }),
      ]);
    });

    it('refuses a malformed key, a muted member, and an association the member may not speak for', async () => {
      expect(await refusal(lives.start(ALICE, { key: 'short' }))).toEqual({
        status: HttpStatus.BAD_REQUEST,
        code: 'LIVE_KEY_INVALID',
      });
      muted.add(BOB);
      expect((await refusal(lives.start(BOB, { key: KEY }))).code).toBe('LIVE_MUTED');
      expect((await refusal(lives.start(ALICE, { key: KEY, associationId: ASSO }))).code).toBe(
        'LIVE_ASSOCIATION_FORBIDDEN'
      );
      mayActAs.add(`${ALICE}:${ASSO}`);
      await expect(lives.start(ALICE, { key: KEY, associationId: ASSO })).resolves.toMatchObject({
        associationId: ASSO,
      });
    });

    it('holds ONE open live per broadcaster in the database, and a new start ends the previous one at once', async () => {
      const first = await start();
      await lives.ingest(ALICE, first.id, 0, segment(0));
      // A page reloaded or a phone crashed mid-live: the same account starts again with no wait.
      const second = await start();
      expect(second.id).not.toBe(first.id);
      const open = (await ds.query(
        `SELECT id FROM lives WHERE "broadcasterId" = $1 AND "endedAt" IS NULL`,
        [ALICE]
      )) as { id: string }[];
      expect(open).toEqual([{ id: second.id }]);
      // The old live is ended by its broadcaster and purged like any end: its uploader is told so.
      expect(
        (await refusal(lives.ingest(ALICE, first.id, 1, segment(1)))).status
      ).toBeGreaterThanOrEqual(400);
      await lives.end(ALICE, second.id);
      await expect(start()).resolves.toBeDefined();
    });

    it('two starts of one account at the same moment leave ONE open live and a typed 409 for the loser', async () => {
      await start();
      const settle = (p: Promise<unknown>) =>
        p.then(
          () => 'started',
          (e: { getResponse?: () => { code?: string } }) => e.getResponse?.().code
        );
      const outcomes = await Promise.all([start(), start()].map(settle));
      const open = (await ds.query(
        `SELECT id FROM lives WHERE "broadcasterId" = $1 AND "endedAt" IS NULL`,
        [ALICE]
      )) as unknown[];
      expect(open).toHaveLength(1);
      expect(outcomes.filter((o) => o === 'started').length).toBeGreaterThanOrEqual(1);
      for (const o of outcomes) expect(['started', 'LIVE_ALREADY_OPEN']).toContain(o);
    });

    it('REFUSES A REMOVED VIEWER the key, the manifest and the listing - and only that viewer', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.removeViewer(ALICE, live.id, BOB);
      // Idempotent: a second removal changes nothing.
      await lives.removeViewer(ALICE, live.id, BOB);

      expect(await refusal(lives.get(BOB, live.id))).toEqual({
        status: HttpStatus.FORBIDDEN,
        code: 'LIVE_VIEWER_REMOVED',
      });
      expect((await refusal(lives.manifest(BOB, live.id))).code).toBe('LIVE_VIEWER_REMOVED');
      await expect(lives.listOpen(BOB)).resolves.toEqual([]);

      await expect(lives.get(CAROL, live.id)).resolves.toMatchObject({ key: KEY });
      await expect(lives.manifest(CAROL, live.id)).resolves.toMatchObject({
        nextIndex: 1,
        pollAfterMs: 1_000,
      });
    });

    it("opens a review account's live to an admin for the key and the manifest only - never its chat - and to no member", async () => {
      // review-cohort.ts: no admin shares the cohort's space, so `adminSeesCohort` is what lets a
      // report be judged; a write to the live stays refused (live-chat.controller via mayWatch).
      const saved = process.env.SERVICE_ACCOUNT_USER_ID;
      process.env.SERVICE_ACCOUNT_USER_ID = ALICE;
      await q(`UPDATE users SET admin = true WHERE id = $1`, [FRANK]);
      try {
        const live = await start();
        await expect(lives.get(FRANK, live.id)).resolves.toMatchObject({ key: KEY });
        await expect(lives.manifest(FRANK, live.id)).resolves.toMatchObject({ nextIndex: 0 });
        expect((await refusal(lives.mayWatch(FRANK, live.id))).code).toBe('LIVE_NOT_FOUND');
        expect((await refusal(lives.get(BOB, live.id))).code).toBe('LIVE_NOT_FOUND');
        await expect(lives.listOpen(FRANK)).resolves.toEqual([]);
      } finally {
        await q(`UPDATE users SET admin = false WHERE id = $1`, [FRANK]);
        if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
        else process.env.SERVICE_ACCOUNT_USER_ID = saved;
      }
    });

    it('lets only the broadcaster remove, and never themselves', async () => {
      const live = await start();
      // 404, the answer to a live that does not exist: a write route is no existence oracle.
      expect(await refusal(lives.removeViewer(BOB, live.id, CAROL))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      expect((await refusal(lives.removeViewer(ALICE, live.id, ALICE))).code).toBe(
        'LIVE_VIEWER_IS_SELF'
      );
    });

    it('hides a live across a block, in either direction, as the feed does', async () => {
      const live = await start();
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, BOB]);
      expect((await refusal(lives.get(BOB, live.id))).status).toBe(HttpStatus.NOT_FOUND);
      await expect(lives.listOpen(BOB)).resolves.toEqual([]);
    });

    it('SERVES NOTHING AFTER endedAt: key, manifest, segment and removal all answer 410', async () => {
      const live = await start();
      // The store refuses the purge, so the ended row is still there to be asked about.
      store.failPurge = true;
      await lives.ingest(ALICE, live.id, 0, segment(0));
      const ended = await lives.end(ALICE, live.id);
      expect(ended.endReason).toBe('broadcaster');

      for (const p of [
        lives.get(BOB, live.id),
        lives.get(ALICE, live.id),
        lives.manifest(BOB, live.id),
        lives.ingest(ALICE, live.id, 1, segment(1)),
        lives.removeViewer(ALICE, live.id, CAROL),
      ]) {
        expect(await refusal(p)).toEqual({ status: HttpStatus.GONE, code: 'LIVE_ENDED' });
      }
      await expect(lives.listOpen(BOB)).resolves.toEqual([]);
      // Idempotent: the end answered again, never a second end.
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({
        endedAt: ended.endedAt,
        endReason: 'broadcaster',
      });
      expect(await refusal(lives.end(BOB, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/,
        2
      );
    });
  });

  describe('live replays: a finished live kept three days as a post (WP-R2, docs/wiki/live-replays.md)', () => {
    const MOD = '9'.repeat(64);
    const replayOn = () => q(`UPDATE platform_config SET retention_live_replay_days = 3`);
    const replays = async (liveId: string) =>
      (await q(
        `SELECT p.id, p."authorId", p."durationMs", p."allowReposts", p."studentsOnly",
                p."feedNotifiedAt" IS NOT NULL AS announced,
                p."expiresAt" = l."endedAt" + interval '3 days' AS "threeDays",
                p."publishedAt" = l."endedAt" AS "publishedAtEnd",
                p."expiresAt" > now() AS showing
           FROM posts p JOIN lives l ON l.id = p."liveId"
          WHERE p."liveId" = $1 AND p.kind = 'replay'`,
        [liveId]
      )) as {
        id: string;
        authorId: string;
        durationMs: number;
        allowReposts: boolean;
        studentsOnly: boolean;
        announced: boolean;
        threeDays: boolean;
        publishedAtEnd: boolean;
        showing: boolean;
      }[];
    /**
     * A live of `who` that ran past the 30-second floor and sent two segments 50 s apart, then ended
     * by its broadcaster - every duration moved back by SQL, never waited for.
     */
    const finishedLive = async (who = ALICE) => {
      const live = await start(who);
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      await lives.ingest(who, live.id, 0, segment(0));
      await lives.ingest(who, live.id, 1, segment(1));
      // Segment 0's announcement is started, not awaited: it reads the live only if it is still open.
      // Settling it HERE fixes the order (read, then whatever ends the live) instead of leaving the
      // end and the read to race - a live ended first is, by design, not announced at all.
      await lives.announcementsSettled();
      await q(
        `UPDATE live_segments SET "createdAt" = "createdAt" - interval '50 seconds'
          WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      return live;
    };
    /** The hourly worker's own predicate (ReelRetentionScheduler), run by SQL: no media to delete here. */
    const reelWorker = () =>
      q(`DELETE FROM posts WHERE kind IN ('reel', 'replay') AND "expiresAt" <= now()`);

    beforeEach(() => replayOn());

    it('PUBLISHES ONE REPLAY at the end, the end plus three days, unannounced, never repostable; sweeps and retries add none', async () => {
      const live = await finishedLive();
      // The end answers the verdict the publication then honours, and a repeat answers it again.
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: true });
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: true });
      const [replay, ...more] = await replays(live.id);
      expect(more).toEqual([]);
      expect(replay).toMatchObject({
        authorId: ALICE,
        allowReposts: false,
        studentsOnly: false,
        announced: true,
        threeDays: true,
        publishedAtEnd: true,
        showing: true,
      });
      expect(replay.durationMs).toBeGreaterThanOrEqual(49_000);
      // The segments and the row stay: the post holds them.
      expect(store.countFor(live.id)).toBe(2);
      expect(
        await q(`SELECT "replayPostedAt" IS NOT NULL AS posted FROM lives WHERE id = $1`, [live.id])
      ).toEqual([{ posted: true }]);

      // Two sweeps and a direct retry: the live is excluded, then answered `kept`, never re-published.
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ deleted: 0, replays: 0 });
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ deleted: 0, replays: 0 });
      await expect(lives.purgeEnded(live.id)).resolves.toBe('kept');
      expect(await replays(live.id)).toHaveLength(1);
    });

    it("sets the card's length from the MEDIA kept, not the arrival span: a burst start is counted (P3)", async () => {
      const live = await start(ALICE);
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      // 40 segments (2 s of media each = 80 s) that reached the server together: the arrival span
      // alone says a few seconds, 35 s once the first one is moved back.
      for (let i = 0; i < 40; i++) await lives.ingest(ALICE, live.id, i, segment(i));
      await lives.announcementsSettled();
      await q(
        `UPDATE live_segments SET "createdAt" = "createdAt" - interval '35 seconds'
          WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      await lives.end(ALICE, live.id);
      const [replay] = await replays(live.id);
      expect(replay.durationMs).toBe(80_000);
    });

    it('stamps the lifetime IN FORCE at the end, and a later change moves no replay (owner, 2026-11-14)', async () => {
      await q(`UPDATE platform_config SET retention_live_replay_days = 5`);
      const live = await finishedLive();
      await lives.end(ALICE, live.id);
      await q(`UPDATE platform_config SET retention_live_replay_days = 1`);
      expect(
        await q(
          `SELECT p."expiresAt" = l."endedAt" + interval '5 days' AS "fiveDays"
             FROM posts p JOIN lives l ON l.id = p."liveId" WHERE p."liveId" = $1`,
          [live.id]
        )
      ).toEqual([{ fiveDays: true }]);
    });

    it('a replay deleted is never published again: replayPostedAt answers for ever, and the live is purged', async () => {
      const live = await finishedLive();
      await lives.end(ALICE, live.id);
      await q(`DELETE FROM posts WHERE "liveId" = $1`, [live.id]);
      expect((await sweeper.sweepOnce()).deleted).toBe(1);
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT count(*)::int AS n FROM posts`)).toEqual([{ n: 0 }]);
    });

    it('a live under 30 s keeps no replay and is purged as before (D4)', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.announcementsSettled(); // read before the end, see finishedLive
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: false });
      expect(await q(`SELECT count(*)::int AS n FROM posts`)).toEqual([{ n: 0 }]);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(store.countFor(live.id)).toBe(0);
    });

    it('THE END WRITES THE VERDICT: a short live judged at its end never publishes, whatever its row says later', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.announcementsSettled(); // read before the end, see finishedLive
      await lives.get(BOB, live.id); // a seat: the end drains instead of purging at once
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: false });
      expect(await q(`SELECT "keepsReplay" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { keepsReplay: false },
      ]);
      // Stretch the span past 30 s AFTER the end: without the written verdict the publication's
      // own predicate would now pass (one segment stored, span >= 30 s) and publish a replay.
      await q(`UPDATE lives SET "startedAt" = "startedAt" - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: false });
      // Past the seat lease the purge reaches the publication step: it must find nothing to publish.
      await q(
        `UPDATE lives SET "endedAt" = now() - $2 * interval '1 millisecond' - interval '1 second'
          WHERE id = $1`,
        [live.id, LIVE_SEAT_LEASE_MS]
      );
      await expect(lives.purgeEnded(live.id)).resolves.toBe('deleted');
      expect(await replays(live.id)).toEqual([]);
    });

    it("A CUT WRITES THE VERDICT FALSE: the broadcaster's retried end then answers no replay", async () => {
      const live = await finishedLive();
      store.failPurge = true; // the row outlives the cut, so the retried end reads it
      await lives.get(BOB, live.id);
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: true });
      await lives.cut(MOD, live.id, { reason: 'spam' });
      expect(await q(`SELECT "keepsReplay" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { keepsReplay: false },
      ]);
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: false });
      expect(await replays(live.id)).toEqual([]);

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge after a cut failed, the sweep retries: ECONNREFUSED store down$/
      );
      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/
      );
    });

    it('AN ERASURE WRITES THE VERDICT FALSE on every live of the account', async () => {
      const live = await finishedLive();
      await lives.get(BOB, live.id);
      await lives.end(ALICE, live.id); // drained by BOB's seat: ended, not yet published
      await ds.transaction((m) =>
        runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          ALICE
        )
      );
      expect(await q(`SELECT "keepsReplay" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { keepsReplay: false },
      ]);
    });

    it('THE SWEEP WRITES THE VERDICT when it ends a silent live, by the same 30 s rule', async () => {
      const long = await finishedLive(); // ten minutes of span
      const short = await start(BOB);
      await lives.ingest(BOB, short.id, 0, segment(0));
      // The announcement's read must come before the sweep ends this live (see finishedLive): a live
      // ended first is not announced, and the warning below would then never be written.
      await lives.announcementsSettled();
      await q(
        `UPDATE lives SET "startedAt" = now() - interval '3 minutes',
                          "lastSegmentAt" = now() - interval '2 minutes' - interval '50 seconds'
          WHERE id = $1`,
        [short.id]
      );
      await q(`UPDATE lives SET "lastSegmentAt" = now() - interval '2 minutes' WHERE id = $1`, [
        long.id,
      ]);
      const ended = await lives.endDue();
      expect(new Set(ended.map((r) => r.id))).toEqual(new Set([long.id, short.id]));
      const verdict = async (id: string) =>
        (await q(`SELECT "keepsReplay" FROM lives WHERE id = $1`, [id])) as {
          keepsReplay: boolean;
        }[];
      expect(await verdict(long.id)).toEqual([{ keepsReplay: true }]);
      expect(await verdict(short.id)).toEqual([{ keepsReplay: false }]);

      // The announcement runs in the background (WP-L7): its warning exists only once it has settled.
      await lives.announcementsSettled();
      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/
      );
    });

    it("a member's live ended before its announcement was read is not announced, and writes no warning - the order the 2026-12-16 flake took by chance", async () => {
      // BOB has no display name: ANNOUNCED, his live would warn. Ended first, it is not announced and
      // says so at log level, so the warning of the sweep test above exists only when the read came first.
      const live = await start(BOB);
      await lives.ingest(BOB, live.id, 0, segment(0));
      await lives.announcementsSettled();
      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/
      );
      await q(`UPDATE lives SET "endedAt" = now(), "endReason" = 'broadcaster' WHERE id = $1`, [
        live.id,
      ]);
      await expect(
        announcer.announce(live.id, { broadcasterId: BOB, associationId: null })
      ).resolves.toBeNull();
    });

    it('a live that drained through the sweep publishes there, counted as a replay', async () => {
      const live = await finishedLive();
      await lives.get(BOB, live.id); // a seat: the end drains instead of publishing at once
      await lives.end(ALICE, live.id);
      expect(await replays(live.id)).toEqual([]);
      await q(
        `UPDATE lives SET "endedAt" = now() - $2 * interval '1 millisecond' - interval '1 second' WHERE id = $1`,
        [live.id, LIVE_SEAT_LEASE_MS]
      );
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ replays: 1, deleted: 0 });
      expect(await replays(live.id)).toHaveLength(1);
    });

    it('A CUT ends the replay NOW; the worker deletes the post and the next sweep purges the live', async () => {
      const live = await finishedLive();
      await lives.end(ALICE, live.id);
      await lives.cut(MOD, live.id, { reason: 'spam' });
      expect((await replays(live.id))[0].showing).toBe(false);
      expect((await refusal(lives.replay(CAROL, live.id))).code).toBe('LIVE_NOT_FOUND');
      // Still held by the post until the worker's tick: the purge never runs under it.
      expect(store.countFor(live.id)).toBe(2);
      await reelWorker();
      expect((await sweeper.sweepOnce()).deleted).toBe(1);
      expect(store.countFor(live.id)).toBe(0);
    });

    it('a CUT committed before the publication leaves no replay at all', async () => {
      const live = await finishedLive();
      await lives.get(BOB, live.id);
      await lives.end(ALICE, live.id); // drained by BOB's seat
      await lives.cut(MOD, live.id, { reason: 'spam' });
      expect(await q(`SELECT count(*)::int AS n FROM posts`)).toEqual([{ n: 0 }]);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
    });

    it("an ERASED broadcaster's replay is ended by the next sweep", async () => {
      const live = await finishedLive();
      await lives.end(ALICE, live.id);
      await ds.transaction((m) =>
        runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          ALICE
        )
      );
      await sweeper.sweepOnce();
      expect((await replays(live.id))[0].showing).toBe(false);
      await reelWorker();
      expect((await sweeper.sweepOnce()).deleted).toBe(1);
    });

    /** An association's finished live of ALICE (BDE reaching Saint-Etienne ICM), past the 30 s floor. */
    const finishedAssociationLive = async () => {
      await q(`INSERT INTO associations (id, name) VALUES ($1, 'BDE')`, [ASSO]);
      await q(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', ${SE})`,
        [ASSO]
      );
      mayActAs.add(`${ALICE}:${ASSO}`);
      const live = await lives.start(ALICE, { key: KEY, associationId: ASSO, title: 'Gala live' });
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await q(
        `UPDATE live_segments SET "createdAt" = "createdAt" - interval '50 seconds'
          WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      await lives.end(ALICE, live.id);
      return live;
    };

    it("an ASSOCIATION's replay keeps its live's block rule, either way (review of #3248)", async () => {
      const live = await finishedAssociationLive();
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [DAVE, ALICE]);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, EVE]);
      await expect(lives.replay(CAROL, live.id)).resolves.toMatchObject({ liveId: live.id });
      for (const who of [DAVE, EVE]) {
        expect((await refusal(lives.replay(who, live.id))).code).toBe('LIVE_NOT_FOUND');
      }
    });

    it("an ERASED broadcaster's association replay ends IN the erasure and loses the title it copied (review of #3248)", async () => {
      const live = await finishedAssociationLive();
      expect(
        await q(`SELECT markdown FROM posts WHERE "liveId" = $1 AND kind = 'replay'`, [live.id])
      ).toEqual([{ markdown: 'Gala live' }]);
      await ds.transaction(async (m) => {
        await m.query(ERASURE_LIVES_LOCK_SQL, [ALICE]);
        await runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          ALICE
        );
      });
      // Before any sweep: refused to everyone, and the member's words are gone.
      expect((await replays(live.id))[0].showing).toBe(false);
      expect(
        await q(`SELECT markdown FROM posts WHERE "liveId" = $1 AND kind = 'replay'`, [live.id])
      ).toEqual([{ markdown: '' }]);
      expect((await refusal(lives.replay(CAROL, live.id))).code).toBe('LIVE_NOT_FOUND');
    });

    it('a publication, a cut and a cap eviction each move the feed cache generation (review of #3248)', async () => {
      const live = await finishedLive();
      let before = feedGenerations;
      await lives.end(ALICE, live.id);
      expect(feedGenerations).toBe(before + 1);
      before = feedGenerations;
      await lives.cut(MOD, live.id, { reason: 'spam' });
      expect(feedGenerations).toBe(before + 1);

      const other = await finishedLive(BOB);
      await lives.end(BOB, other.id);
      before = feedGenerations;
      await expect(lives.enforceReplayCap(1)).resolves.toHaveLength(1);
      expect(feedGenerations).toBe(before + 1);

      // The announcement runs in the background (WP-L7): its warning exists only once it has settled.
      await lives.announcementsSettled();
      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/
      );
      takeLogged(
        'warn',
        /^\[LIVE_REPLAY_CAP\] [0-9a-f-]{36}: replay ended early, 32B of 32B over the 1B cap$/
      );
    });

    it('serves the replay with its key and its time line - and the same 404 to an outsider, a removed viewer, a blocked one, and past its time', async () => {
      const live = await start();
      await lives.removeViewer(ALICE, live.id, BOB);
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await q(
        `UPDATE live_segments SET "createdAt" = "createdAt" - interval '50 seconds'
          WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      await lives.end(ALICE, live.id);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, DAVE]);

      const page = await lives.replay(CAROL, live.id);
      expect(page).toMatchObject({ liveId: live.id, key: KEY, nextFrom: null });
      expect(page.segments.map((s) => s.index)).toEqual([0, 1]);
      expect(page.segments[0].atMs).toBe(0);
      expect(page.segments[1].atMs).toBeGreaterThanOrEqual(49_000);
      expect(new Date(page.expiresAt).getTime()).toBeGreaterThan(
        new Date(page.serverNow).getTime()
      );
      // From an index on: the page starts there.
      expect((await lives.replay(CAROL, live.id, 1)).segments.map((s) => s.index)).toEqual([1]);

      for (const who of [FRANK, BOB, DAVE]) {
        expect(await refusal(lives.replay(who, live.id))).toEqual({
          status: HttpStatus.NOT_FOUND,
          code: 'LIVE_NOT_FOUND',
        });
      }
      await q(`UPDATE posts SET "expiresAt" = now() WHERE "liveId" = $1`, [live.id]);
      expect((await refusal(lives.replay(CAROL, live.id))).code).toBe('LIVE_NOT_FOUND');
    });

    it("a platform admin watches a replay only where its live would have let them: never outside its audience, a review account's to judge a report (2026-11-14)", async () => {
      const live = await finishedLive();
      await lives.end(ALICE, live.id);
      const saved = process.env.SERVICE_ACCOUNT_USER_ID;
      await q(`UPDATE users SET admin = true WHERE id = $1`, [FRANK]);
      try {
        // FRANK shares no space with ALICE: the live refused them, and so does its replay.
        expect((await refusal(lives.replay(FRANK, live.id))).code).toBe('LIVE_NOT_FOUND');
        await expect(lives.replay(CAROL, live.id)).resolves.toMatchObject({ liveId: live.id });
        // ALICE a review account: the live's own exception (`adminSeesCohort`), and no member's.
        process.env.SERVICE_ACCOUNT_USER_ID = ALICE;
        await expect(lives.replay(FRANK, live.id)).resolves.toMatchObject({ liveId: live.id });
        expect((await refusal(lives.replay(CAROL, live.id))).code).toBe('LIVE_NOT_FOUND');
      } finally {
        await q(`UPDATE users SET admin = false WHERE id = $1`, [FRANK]);
        if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
        else process.env.SERVICE_ACCOUNT_USER_ID = saved;
      }
    });

    it("THE MODERATION READ OF A REPLAY has the post's own regulator (owner, 2026-11-15): whoever moderates its post reads it, past the viewer's gate", async () => {
      const BDE_SE = '00000000-0000-4000-8000-0000000bde01';
      const BDE_GA = '00000000-0000-4000-8000-0000000bde02';
      const MODERATE = AssociationPermissionFlag.MODERATE;
      const live = await start();
      await lives.removeViewer(ALICE, live.id, BOB);
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await lives.end(ALICE, live.id);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, DAVE]);
      // The BDE governing ALICE's space (ICM x Saint-Etienne), and another governing Gardanne ISMIN.
      await q(`INSERT INTO associations (id, name) VALUES ($1, 'BDE SE'), ($2, 'BDE GA')`, [
        BDE_SE,
        BDE_GA,
      ]);
      await q(
        `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM' AND campus = ${SE}`,
        [BDE_SE]
      );
      await q(
        `UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ISMIN' AND campus = ${GA}`,
        [BDE_GA]
      );
      try {
        const viewerPage = await lives.replay(CAROL, live.id);
        const asked = { moderate: true };
        const refused = async (
          who: string,
          read?: { moderate?: boolean; isGlobalAdmin?: boolean }
        ) => (await refusal(lives.replay(who, live.id, 0, read))).code;

        // Nobody gets anything from the flag alone: removed (BOB), blocked (DAVE), outside (FRANK).
        for (const who of [BOB, DAVE, FRANK]) {
          expect(await refused(who)).toBe('LIVE_NOT_FOUND');
          expect(await refused(who, asked)).toBe('LIVE_NOT_FOUND');
        }

        // A BDE moderator IN SCOPE reads it with the flag - the one the broadcaster removed and the
        // one they blocked included - and is the ordinary reader without it.
        await q(
          `INSERT INTO association_members ("associationId", "userId", permissions)
             VALUES ($1, $2, $4), ($1, $3, $4)`,
          [BDE_SE, BOB, DAVE, MODERATE]
        );
        for (const who of [BOB, DAVE]) {
          const page = await lives.replay(who, live.id, 0, asked);
          expect(page).toEqual({ ...viewerPage, serverNow: page.serverNow });
          expect(await refused(who)).toBe('LIVE_NOT_FOUND');
        }

        // A BDE moderator OUT of scope (Gardanne's BDE): the flag is the ordinary gate.
        await q(
          `INSERT INTO association_members ("associationId", "userId", permissions)
             VALUES ($1, $2, $3)`,
          [BDE_GA, FRANK, MODERATE]
        );
        expect(await refused(FRANK, asked)).toBe('LIVE_NOT_FOUND');

        // A platform admin: reads with the flag, and gets the ordinary answer without it.
        await q(`UPDATE users SET admin = true WHERE id = $1`, [FRANK]);
        try {
          const moderated = await lives.replay(FRANK, live.id, 0, {
            ...asked,
            isGlobalAdmin: true,
          });
          expect(moderated).toEqual({ ...viewerPage, serverNow: moderated.serverNow });
          expect(await refused(FRANK, { isGlobalAdmin: true })).toBe('LIVE_NOT_FOUND');
        } finally {
          await q(`UPDATE users SET admin = false WHERE id = $1`, [FRANK]);
        }
        // A viewer with the flag reads as before.
        await expect(lives.replay(CAROL, live.id, 0, asked)).resolves.toMatchObject({
          liveId: live.id,
        });
      } finally {
        await q(`UPDATE spaces SET "bdeAssociationId" = NULL`);
      }
    });

    it('THE TRIM KEEPS THREE HOURS on a live that keeps a replay, and the window alone on one that does not (D1)', async () => {
      const kept = await start(ALICE);
      const plain = await lives.start(BOB, { key: KEY, replay: false });
      const total = LIVE_RETAINED_SEGMENTS + 4;
      for (const [who, id] of [
        [ALICE, kept.id],
        [BOB, plain.id],
      ]) {
        await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [id]);
        for (let i = 0; i < total; i++) {
          await lives.ingest(who, id, i, segment(i));
          await lives.trimsSettled();
        }
      }
      const rows = async (id: string) =>
        Number((await q(`SELECT count(*) AS n FROM live_segments WHERE "liveId" = $1`, [id]))[0].n);
      expect(await rows(plain.id)).toBe(LIVE_RETAINED_SEGMENTS);
      expect(await rows(kept.id)).toBe(total);

      // Segments 0 and 1 are now over three hours older than the newest: the next trim takes them.
      await q(
        `UPDATE live_segments SET "createdAt" = "createdAt" - interval '3 hours 1 minute'
          WHERE "liveId" = $1 AND "index" < 2`,
        [kept.id]
      );
      await lives.ingest(ALICE, kept.id, total, segment(total));
      await lives.trimsSettled();
      expect(await rows(kept.id)).toBe(total + 1 - 2);

      // The announcement runs in the background (WP-L7): its warning exists only once it has settled
      // (BOB has no display name; ALICE's is not logged here).
      await lives.announcementsSettled();
      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/
      );
    });

    it('THE TOTAL CAP ends the OLDEST replay first, records it, and stops under the cap (D5)', async () => {
      const older = await finishedLive(ALICE);
      await lives.end(ALICE, older.id);
      const newer = await finishedLive(BOB);
      await lives.end(BOB, newer.id);
      await q(`UPDATE lives SET "storedBytes" = 600 WHERE id = $1`, [older.id]);
      await q(`UPDATE lives SET "storedBytes" = 500 WHERE id = $1`, [newer.id]);
      await q(
        `UPDATE posts SET "expiresAt" = "expiresAt" - interval '1 hour' WHERE "liveId" = $1`,
        [older.id]
      );
      await q(`DELETE FROM live_replay_cap_evictions`);

      await expect(lives.enforceReplayCap(2000)).resolves.toEqual([]);
      await expect(lives.enforceReplayCap(1000)).resolves.toEqual([
        { liveId: older.id, bytes: 600, totalBytes: 1100 },
      ]);
      expect((await replays(older.id))[0].showing).toBe(false);
      expect((await replays(newer.id))[0].showing).toBe(true);
      expect(
        await q(`SELECT "liveId", bytes, "totalBytes", "capBytes" FROM live_replay_cap_evictions`)
      ).toEqual([{ liveId: older.id, bytes: '600', totalBytes: '1100', capBytes: '1000' }]);
      // Under the cap now: a second pass ends nothing.
      await expect(lives.enforceReplayCap(1000)).resolves.toEqual([]);

      // The record lives 30 days.
      expect(await lives.pruneReplayEvictions()).toBe(0);
      await q(`UPDATE live_replay_cap_evictions SET "evictedAt" = now() - interval '31 days'`);
      expect(await lives.pruneReplayEvictions()).toBe(1);

      // The announcement runs in the background (WP-L7): its warning exists only once it has settled.
      await lives.announcementsSettled();
      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/
      );
      takeLogged(
        'warn',
        /^\[LIVE_REPLAY_CAP\] [0-9a-f-]{36}: replay ended early, 600B of 1100B over the 1000B cap$/
      );
    });
  });

  describe("the organiser's Rediffusion switch (owner, 2026-11-20, docs/wiki/live-replays.md)", () => {
    const keeps = async (id: string) =>
      (await q(`SELECT "keepsReplay" FROM lives WHERE id = $1`, [id]))[0]?.keepsReplay;
    const replayPosts = async (liveId: string) =>
      (await q(
        `SELECT "expiresAt" <= now() AS ended FROM posts WHERE "liveId" = $1 AND kind = 'replay'`,
        [liveId]
      )) as { ended: boolean }[];
    const longLive = async (who = ALICE, replay?: boolean) => {
      const live = await lives.start(who, { key: KEY, replay });
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      return live;
    };

    it('is ON by default, and a start that says off keeps nothing; a non-boolean is refused before anything is written', async () => {
      await expect(lives.start(ALICE, { key: KEY })).resolves.toMatchObject({ keepsReplay: true });
      await lives.end(ALICE, (await q(`SELECT id FROM lives`))[0].id);
      const off = await lives.start(BOB, { key: KEY, replay: false });
      expect(off.keepsReplay).toBe(false);
      expect(await keeps(off.id)).toBe(false);
      expect(await refusal(lives.start(CAROL, { key: KEY, replay: 'yes' }))).toEqual({
        status: HttpStatus.BAD_REQUEST,
        code: 'LIVE_REPLAY_INVALID',
      });
      await expect(q(`SELECT id FROM lives WHERE "broadcasterId" = $1`, [CAROL])).resolves.toEqual(
        []
      );
    });

    it('switched off ON AIR: the answer does not wait for the trim, which then removes the whole backlog in the background; nothing ever turns it back on', async () => {
      const live = await longLive();
      // More than two trim batches behind the window, so one pass could never clear it.
      const total = LIVE_RETAINED_SEGMENTS + 2 * LIVE_TRIM_BATCH + 1;
      for (let i = 0; i < total; i++) {
        await lives.ingest(ALICE, live.id, i, segment(i));
        await lives.trimsSettled();
      }
      // While it keeps a replay, nothing within three hours is trimmed.
      expect(store.countFor(live.id)).toBe(total);

      await expect(lives.switchReplayOff(ALICE, live.id)).resolves.toEqual({
        liveId: live.id,
        keepsReplay: false,
      });
      expect(await keeps(live.id)).toBe(false);
      // The drain is registered with every other trim of the live: settled means finished.
      await lives.trimsSettled();
      expect(store.countFor(live.id)).toBe(LIVE_RETAINED_SEGMENTS);
      expect(
        await q(`SELECT count(*)::int AS n FROM live_segments WHERE "liveId" = $1`, [live.id])
      ).toEqual([{ n: LIVE_RETAINED_SEGMENTS }]);
      expect(await q(`SELECT "endedAt" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { endedAt: null },
      ]);
      // Idempotent: a second call changes nothing, and the end then answers no replay.
      await expect(lives.switchReplayOff(ALICE, live.id)).resolves.toMatchObject({
        keepsReplay: false,
      });
      await lives.trimsSettled();
      expect(store.countFor(live.id)).toBe(LIVE_RETAINED_SEGMENTS);
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: false });
      expect(await replayPosts(live.id)).toEqual([]);
    });

    it('a failing trim whose own count also fails is logged, never unhandled: trimsSettled still resolves', async () => {
      const live = await longLive();
      const total = LIVE_RETAINED_SEGMENTS + 3;
      for (let i = 0; i < total; i++) {
        await lives.ingest(ALICE, live.id, i, segment(i));
        await lives.trimsSettled();
      }
      store.failTrim = true;
      const db = (lives as unknown as { db: DataSource }).db;
      const original = db.query.bind(db);
      const spy = jest
        .spyOn(db, 'query')
        .mockImplementation(((sql: string, ...rest: unknown[]) =>
          sql.includes('count(*) AS left')
            ? Promise.reject(new Error('database down'))
            : original(sql, ...(rest as []))) as typeof db.query);
      const unhandled: unknown[] = [];
      const onUnhandled = (reason: unknown) => unhandled.push(reason);
      process.on('unhandledRejection', onUnhandled);
      try {
        await lives.switchReplayOff(ALICE, live.id);
        await expect(lives.trimsSettled()).resolves.toBeUndefined();
        await new Promise((resolve) => setImmediate(resolve));
      } finally {
        process.off('unhandledRejection', onUnhandled);
        spy.mockRestore();
        store.failTrim = false;
      }
      expect(unhandled).toEqual([]);
      expect(await keeps(live.id)).toBe(false);

      takeLogged(
        'warn',
        /^\[LIVE_TRIM\] [0-9a-f-]{36}: the trim failed, asked again by the next segment: ECONNREFUSED store down$/
      );
      takeLogged(
        'error',
        /^\[LIVE_REPLAY\] [0-9a-f-]{36}: counting what the failed trim left behind failed too: database down$/
      );
      takeLogged(
        'error',
        /^\[LIVE_REPLAY\] [0-9a-f-]{36}: the switched-off replay's trim is INCOMPLETE \(0 segment\(s\) deleted, an unknown number of still behind the window\) - the next segment or the end's purge takes them$/
      );
    });

    it('a repeated switch-off while a drain is RUNNING queues no second drain', async () => {
      const live = await longLive();
      const total = LIVE_RETAINED_SEGMENTS + 3;
      for (let i = 0; i < total; i++) {
        await lives.ingest(ALICE, live.id, i, segment(i));
        await lives.trimsSettled();
      }
      const drains = jest.spyOn(
        lives as unknown as { trimUntilDone: (id: string) => Promise<void> },
        'trimUntilDone'
      );
      // The first drain blocks inside the store's delete: it is running while the others arrive.
      const held = store.holdNextTrim();
      try {
        await lives.switchReplayOff(ALICE, live.id);
        await held.entered;
        await lives.switchReplayOff(ALICE, live.id);
        await lives.switchReplayOff(ALICE, live.id);
        expect(drains).toHaveBeenCalledTimes(1);
      } finally {
        held.release();
      }
      await lives.trimsSettled();
      expect(drains).toHaveBeenCalledTimes(1);
      expect(store.countFor(live.id)).toBe(LIVE_RETAINED_SEGMENTS);
      // Once the drain has ended, a later switch-off may start one again: the guard is not a latch.
      await lives.switchReplayOff(ALICE, live.id);
      await lives.trimsSettled();
      expect(drains).toHaveBeenCalledTimes(2);
      drains.mockRestore();
    });

    it('switched off AFTER the live but inside its drain window: publishReplay refuses, the live is purged, and no post row is ever written', async () => {
      const live = await longLive();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await q(
        `UPDATE live_segments SET "createdAt" = "createdAt" - interval '50 seconds'
          WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      // A viewer holds a seat: the end drains instead of purging, so no replay is published yet.
      await lives.get(BOB, live.id);
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ keepsReplay: true });
      expect(await replayPosts(live.id)).toEqual([]);
      expect(
        await q(`SELECT "replayPostedAt" IS NULL AS unpublished FROM lives WHERE id = $1`, [
          live.id,
        ])
      ).toEqual([{ unpublished: true }]);

      await lives.switchReplayOff(ALICE, live.id);
      expect(await keeps(live.id)).toBe(false);
      // Still in the drain window: the purge waits for the seat, and nothing was published.
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toHaveLength(1);
      expect(await replayPosts(live.id)).toEqual([]);
      // The publication itself refuses a live that no longer keeps a replay.
      await expect(
        (lives as unknown as { publishReplay: (id: string) => Promise<boolean> }).publishReplay(
          live.id
        )
      ).resolves.toBe(false);
      expect(await replayPosts(live.id)).toEqual([]);

      // Past the seat lease the purge runs: it deletes, it does not publish.
      await q(
        `UPDATE lives SET "endedAt" = now() - $2 * interval '1 millisecond' - interval '1 second'
          WHERE id = $1`,
        [live.id, LIVE_SEAT_LEASE_MS]
      );
      await expect(lives.purgeEnded(live.id)).resolves.toBe('deleted');
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT count(*)::int AS n FROM posts`)).toEqual([{ n: 0 }]);
    });

    it('switched off once the replay is PUBLISHED: the real retention path deletes the post and the purge the segments in the same call; a stranger and a purged live are 404', async () => {
      const live = await longLive();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await q(
        `UPDATE live_segments SET "createdAt" = "createdAt" - interval '50 seconds'
          WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      await lives.end(ALICE, live.id);
      expect(await replayPosts(live.id)).toEqual([{ ended: false }]);
      const replayPostId = (
        (await q(`SELECT id FROM posts WHERE "liveId" = $1 AND kind = 'replay'`, [live.id])) as {
          id: string;
        }[]
      )[0].id;
      // A bell row naming the replay: the retention purge deletes it beside the post.
      await q(`INSERT INTO post_notifications ("postId", "recipientId") VALUES ($1, $2)`, [
        replayPostId,
        BOB,
      ]);
      const generation = feedGenerations;

      // Another member cannot switch it off: the same 404 as a live that is not theirs.
      expect(await refusal(lives.switchReplayOff(BOB, live.id))).toMatchObject({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      expect(await replayPosts(live.id)).toEqual([{ ended: false }]);

      await lives.switchReplayOff(ALICE, live.id);
      // No wait for an hourly worker or a sweep: the post, the segments and the live are gone.
      expect(await replayPosts(live.id)).toEqual([]);
      expect(await q(`SELECT count(*)::int AS n FROM posts`)).toEqual([{ n: 0 }]);
      expect(
        await q(`SELECT 1 FROM post_notifications WHERE "postId" = $1`, [replayPostId])
      ).toEqual([]);
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(feedGenerations).toBeGreaterThan(generation);
      // The live is gone: nothing is kept, and the answer is the one for an unknown live.
      expect(await refusal(lives.switchReplayOff(ALICE, live.id))).toMatchObject({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
    });
  });

  describe('the chat kept with a replay (owner, 2026-12-17, migration 238, docs/wiki/live-replays.md)', () => {
    const longLive = async () => {
      const live = await lives.start(ALICE, { key: KEY });
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      return live;
    };
    let seq = 0;
    /** A line written straight into the table, `ageMs` before the database clock now. */
    const line = async (liveId: string, who: string, ageMs: number, hidden = false) => {
      const id = (
        await q(
          `INSERT INTO live_chat_messages ("liveId", seq, "authorId", "clientId", sealed, "hiddenAt", "mentionedUserIds", "createdAt", "replayConsent")
           VALUES ($1, $2, $3, gen_random_uuid(), $4, $5, ARRAY[$6]::text[], now() - $7 * interval '1 millisecond', true)
           RETURNING id`,
          [
            liveId,
            ++seq,
            who,
            hidden ? null : Buffer.from(`sealed line ${seq}`),
            hidden ? new Date() : null,
            CAROL,
            ageMs,
          ]
        )
      )[0].id as string;
      return id;
    };
    const replayPostOf = async (liveId: string) =>
      (await q(`SELECT id FROM posts WHERE "liveId" = $1 AND kind = 'replay'`, [liveId]))[0]?.id as
        | string
        | undefined;
    /** A live with two segments (the first 50 s old) and five lines, then ended into its replay. */
    const publishedWithChat = async () => {
      const live = await longLive();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await q(
        `UPDATE live_segments SET "createdAt" = now() - interval '50 seconds' WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      const ids = {
        before: await line(live.id, BOB, 60_000),
        kept: await line(live.id, BOB, 40_000),
        keptEve: await line(live.id, EVE, 20_000),
        hidden: await line(live.id, BOB, 30_000, true),
        removed: await line(live.id, DAVE, 10_000),
      };
      await q(`INSERT INTO live_removed_viewers ("liveId", "viewerId") VALUES ($1, $2)`, [
        live.id,
        DAVE,
      ]);
      await q(
        `INSERT INTO live_reaction_bursts ("liveId", seq, "userId", "burstId", "window", counts, taps) VALUES ($1, 1, $2, gen_random_uuid(), 0, '{"heart":1}', 1)`,
        [live.id, BOB]
      );
      await lives.end(ALICE, live.id);
      return { live, ids };
    };
    const rows = async (liveId: string) =>
      (await q(
        `SELECT id, "replayPostId", "atMs", "mentionedUserIds" FROM live_chat_messages WHERE "liveId" = $1 ORDER BY seq`,
        [liveId]
      )) as {
        id: string;
        replayPostId: string | null;
        atMs: number | null;
        mentionedUserIds: string[];
      }[];

    beforeEach(async () => {
      seq = 0;
      await q(`DELETE FROM live_removed_viewers`);
      delete process.env.LIVE_REPLAY_CHAT_ENABLED;
    });
    afterEach(() => {
      delete process.env.LIVE_REPLAY_CHAT_ENABLED;
    });

    it('SWITCH OFF (the default): the publication deletes the chat as it always did, and the chat route is the neutral 404', async () => {
      const { live } = await publishedWithChat();
      expect(await replayPostOf(live.id)).toBeDefined();
      expect(await rows(live.id)).toEqual([]);
      expect(await refusal(lives.replayChat(BOB, live.id))).toMatchObject({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
    });

    it("SWITCH ON: keeps the standing lines on the replay with their place on the time line and no addressee; drops the hidden, the pre-picture and a removed viewer's; reactions are not kept", async () => {
      process.env.LIVE_REPLAY_CHAT_ENABLED = 'true';
      const { live, ids } = await publishedWithChat();
      const postId = (await replayPostOf(live.id)) as string;
      const kept = await rows(live.id);
      expect(kept.map((r) => r.id)).toEqual([ids.kept, ids.keptEve]);
      expect(kept.every((r) => r.replayPostId === postId)).toBe(true);
      expect(kept.every((r) => r.mentionedUserIds.length === 0)).toBe(true);
      // 50 s of segment 0 minus a line 40 s old: 10 s in, then 30 s (to the second, never the clock).
      expect(kept.map((r) => Math.round((r.atMs as number) / 1000))).toEqual([10, 30]);
      expect(await q(`SELECT 1 FROM live_reaction_bursts WHERE "liveId" = $1`, [live.id])).toEqual(
        []
      );
    });

    it('serves the kept lines sealed and paged to a viewer of the replay, minus the authors they blocked; a stranger to the replay gets the 404', async () => {
      process.env.LIVE_REPLAY_CHAT_ENABLED = 'true';
      const { live, ids } = await publishedWithChat();
      const page = await lives.replayChat(BOB, live.id);
      expect(page.lines.map((l) => l.id)).toEqual([ids.kept, ids.keptEve]);
      expect(page).toMatchObject({ liveId: live.id, nextFrom: null });
      expect(Buffer.from(page.lines[0].sealed, 'base64').toString()).toMatch(/^sealed line/);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [CAROL, EVE]);
      expect((await lives.replayChat(CAROL, live.id)).lines.map((l) => l.id)).toEqual([ids.kept]);
      // The cursor: from the first line's seq, only the second remains.
      const seqOfFirst = (
        await q(`SELECT seq FROM live_chat_messages WHERE id = $1`, [ids.kept])
      )[0].seq as number;
      expect((await lives.replayChat(BOB, live.id, seqOfFirst)).lines.map((l) => l.id)).toEqual([
        ids.keptEve,
      ]);
      // A replay the viewer cannot read is the same neutral 404 as an unknown live.
      await q(`UPDATE posts SET "hiddenByModeration" = true WHERE id = $1`, [
        await replayPostOf(live.id),
      ]);
      expect((await refusal(lives.replayChat(DAVE, live.id))).code).toBe('LIVE_NOT_FOUND');
    });

    it('an author deletes only their own kept line, idempotently, and learns nothing about the others', async () => {
      process.env.LIVE_REPLAY_CHAT_ENABLED = 'true';
      const { live, ids } = await publishedWithChat();
      await expect(lives.deleteOwnReplayChatLine(EVE, live.id, ids.kept)).resolves.toBe(false);
      expect((await rows(live.id)).map((r) => r.id)).toEqual([ids.kept, ids.keptEve]);
      await expect(lives.deleteOwnReplayChatLine(BOB, live.id, ids.kept)).resolves.toBe(true);
      await expect(lives.deleteOwnReplayChatLine(BOB, live.id, ids.kept)).resolves.toBe(false);
      expect((await rows(live.id)).map((r) => r.id)).toEqual([ids.keptEve]);
    });

    it("THE REPLAY IS THE CHAT'S LIFETIME: deleting the post (switch off, expiry, moderation) deletes every kept line in the same statement", async () => {
      process.env.LIVE_REPLAY_CHAT_ENABLED = 'true';
      const { live } = await publishedWithChat();
      expect(await rows(live.id)).toHaveLength(2);
      await q(`DELETE FROM posts WHERE id = $1`, [await replayPostOf(live.id)]);
      expect(await rows(live.id)).toEqual([]);
    });

    it('tells the client the switch: every reader of every live (the composer notice) and the replay page (the player asks for the lines only then)', async () => {
      const live = await longLive();
      await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ replayChatKept: false });
      process.env.LIVE_REPLAY_CHAT_ENABLED = 'true';
      await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ replayChatKept: true });
      await expect(lives.get(ALICE, live.id)).resolves.toMatchObject({ replayChatKept: true });
      const { live: ended } = await publishedWithChat();
      await expect(lives.replay(BOB, ended.id)).resolves.toMatchObject({ chatKept: true });
      delete process.env.LIVE_REPLAY_CHAT_ENABLED;
      await expect(lives.replay(BOB, ended.id)).resolves.toMatchObject({ chatKept: false });
    });

    it('CONSENT IS PER LINE, RECORDED AT THE SEND: a line typed with the switch off, without the notice flag, or by a client that loaded before the flip is deleted at publication even when the switch is on by then; only a flagged line sent with the switch on is kept', async () => {
      const chat = new LiveChatService(
        ds,
        { isUserMuted: async () => false } as unknown as ModerationService,
        lives,
        notifications
      );
      const live = await longLive();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await q(
        `UPDATE live_segments SET "createdAt" = now() - interval '50 seconds' WHERE "liveId" = $1 AND "index" = 0`,
        [live.id]
      );
      let n = 9000;
      const send = async (who: string, replayNotice?: boolean) => {
        await lives.mayWatch(who, live.id);
        const clientId = `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
        const sealedText = Buffer.from('iv+ciphertext+tag of consent'.padEnd(40)).toString(
          'base64'
        );
        const view = (await chat.post(who, live.id, {
          clientId,
          sealed: sealedText,
          ...(replayNotice === undefined ? {} : { replayNotice }),
        })) as { id: string };
        return view.id;
      };
      // Switch OFF: even a client that says it drew the notice (a stale cache) records no consent.
      const typedBeforeFlip = await send(BOB, true);
      process.env.LIVE_REPLAY_CHAT_ENABLED = 'true';
      const oldClient = await send(CAROL); // no flag: a client that never draws the notice
      const flagged = await send(EVE, true);
      const consent = async (id: string) =>
        (await q(`SELECT "replayConsent" FROM live_chat_messages WHERE id = $1`, [id]))[0]
          .replayConsent;
      expect([
        await consent(typedBeforeFlip),
        await consent(oldClient),
        await consent(flagged),
      ]).toEqual([false, false, true]);
      // Age the lines so they sit after the first segment, then publish with the switch ON.
      await q(
        `UPDATE live_chat_messages SET "createdAt" = now() - interval '20 seconds' WHERE "liveId" = $1`,
        [live.id]
      );
      await lives.end(ALICE, live.id);
      expect((await rows(live.id)).map((r) => r.id)).toEqual([flagged]);
    });

    it('the database refuses a half-placed line (a replay post with no place, or a place with no replay)', async () => {
      const live = await longLive();
      const id = await line(live.id, BOB, 1000);
      await expect(
        q(`UPDATE live_chat_messages SET "atMs" = 5 WHERE id = $1`, [id])
      ).rejects.toThrow(/live_chat_messages_replay_shape/);
      await expect(
        q(
          `UPDATE live_chat_messages SET "replayPostId" = gen_random_uuid(), "atMs" = 5 WHERE id = $1`,
          [id]
        )
      ).rejects.toThrow(/live_chat_messages_replay_fk/);
    });
  });

  describe('the live key at rest (migration 110)', () => {
    type KeyColumns = {
      liveKey: string | null;
      liveKeyCiphertext: string | null;
      liveKeyVersion: number | null;
    };
    const stored = async (id: string): Promise<KeyColumns> =>
      (
        (await q(
          `SELECT "liveKey", "liveKeyCiphertext", "liveKeyVersion" FROM lives WHERE id = $1`,
          [id]
        )) as KeyColumns[]
      )[0];
    /** A row as the previous release wrote it: the key in the clear, nothing sealed. */
    const legacyLive = async (who: string): Promise<string> => {
      const { id } = (
        (await q(`INSERT INTO lives ("broadcasterId", "liveKey") VALUES ($1, $2) RETURNING id`, [
          who,
          KEY,
        ])) as { id: string }[]
      )[0];
      // A row written by SQL was opened to seats by no start: said here as its segments would.
      await seats.open(id, []);
      return id;
    };

    it('A STARTED LIVE STORES ITS KEY SEALED ONLY - and still serves it to a viewer', async () => {
      const live = await start();
      const row = await stored(live.id);
      expect(row.liveKey).toBeNull();
      expect(row.liveKeyVersion).toBe(1);
      expect(row.liveKeyCiphertext).not.toContain(KEY);
      expect(row.liveKeyCiphertext).not.toContain(Buffer.from(KEY, 'hex').toString('base64url'));
      await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ key: KEY });
    });

    it('a ciphertext copied to another live does not open: 503 LIVE_KEY_UNAVAILABLE, no seat', async () => {
      const a = await start(ALICE);
      const b = await start(BOB);
      await q(
        `UPDATE lives SET "liveKeyCiphertext" = (SELECT "liveKeyCiphertext" FROM lives WHERE id = $1)
          WHERE id = $2`,
        [a.id, b.id]
      );
      expect(await refusal(lives.get(CAROL, b.id))).toEqual({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: 'LIVE_KEY_UNAVAILABLE',
      });
      expect(seats.held.has(seatMember(b.id, CAROL))).toBe(false);

      takeLogged(
        'error',
        /^\[LIVE_KEY\] the key of live [0-9a-f-]{36} cannot be read: does-not-open$/
      );
    });

    it('the database holds exactly one form of a key, and a ciphertext always names its version', async () => {
      const live = await start();
      await expect(
        q(`UPDATE lives SET "liveKey" = $2 WHERE id = $1`, [live.id, KEY])
      ).rejects.toThrow(/lives_key_one_form/);
      await expect(
        q(`UPDATE lives SET "liveKeyVersion" = NULL WHERE id = $1`, [live.id])
      ).rejects.toThrow(/lives_key_version/);
    });

    it('THE BACKFILL: a plaintext row is read at once, sealed by the sweep, and a re-run touches nothing', async () => {
      const ids = [await legacyLive(BOB), await legacyLive(CAROL), await legacyLive(DAVE)];
      // The previous form is still served while it waits for the sweep.
      await expect(lives.get(EVE, ids[0])).resolves.toMatchObject({ key: KEY });
      // An INTERRUPTED run: one row was sealed before it stopped. The rest is the next run's.
      expect(await lives.sealPlaintextKeys()).toEqual({ sealed: 3, failed: 0 });
      const first = await stored(ids[0]);
      await q(
        `UPDATE lives SET "liveKey" = $2, "liveKeyCiphertext" = NULL, "liveKeyVersion" = NULL
          WHERE id = ANY($1::uuid[])`,
        [ids.slice(1), KEY]
      );
      expect(await sweeper.sweepOnce()).toMatchObject({ keysSealed: 2, keysUnsealed: 0 });
      // The row the interrupted run had sealed was not touched again.
      expect(await stored(ids[0])).toEqual(first);
      for (const id of ids) {
        expect(await stored(id)).toMatchObject({ liveKey: null, liveKeyVersion: 1 });
        await expect(lives.get(EVE, id)).resolves.toMatchObject({ key: KEY });
      }
      expect(await sweeper.sweepOnce()).toMatchObject({ keysSealed: 0, keysUnsealed: 0 });

      takeLogged(
        'warn',
        /^\[LIVE_KEY\] live [0-9a-f-]{36} still holds its key in the previous, plaintext form - the live sweep seals it$/
      );
    });

    it('WITHOUT THE SECRET: no live starts (503, nothing written), and a plaintext row stays as it is', async () => {
      const id = await legacyLive(BOB);
      delete process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV];
      try {
        expect(await refusal(start(ALICE))).toEqual({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          code: 'LIVE_KEY_SEALING_UNAVAILABLE',
        });
        expect(await q(`SELECT 1 FROM lives WHERE "broadcasterId" = $1`, [ALICE])).toEqual([]);
        expect(await sweeper.sweepOnce()).toMatchObject({ keysSealed: 0, keysUnsealed: 1 });
        expect(await stored(id)).toMatchObject({ liveKey: KEY, liveKeyCiphertext: null });
      } finally {
        process.env[LIVE_KEY_ENCRYPTION_SECRET_ENV] = KEY_SECRET;
      }

      takeLogged(
        'error',
        /^\[LIVE\] start refused for [0-9a-f]{6,8}: LIVE_KEY_ENCRYPTION_SECRET is unset or shorter than 32 characters$/
      );
      takeLogged(
        'error',
        '[LIVE_KEY] 1+ live(s) hold a plaintext key and none can be sealed: LIVE_KEY_ENCRYPTION_SECRET is unset or shorter than 32 characters'
      );
    });
  });

  describe('the viewer cap (WP-L4)', () => {
    it('seats a viewer at the key read, keeps it on every poll, and refuses viewer N+1 with LIVE_FULL', async () => {
      seats.cap = 1;
      const live = await start();
      await lives.get(BOB, live.id);
      await lives.manifest(BOB, live.id);
      expect([...seats.held]).toEqual([`${live.id}:${BOB}`]);
      expect(await refusal(lives.get(CAROL, live.id))).toEqual({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: 'LIVE_FULL',
      });
      expect((await refusal(lives.manifest(CAROL, live.id))).code).toBe('LIVE_FULL');
      // The broadcaster takes no seat, however full the host is.
      await expect(lives.manifest(ALICE, live.id)).resolves.toMatchObject({ liveId: live.id });
      // A viewer leaving gives its seat to the next one in - whatever case its URL spelled the id in.
      await lives.leave(BOB, live.id.toUpperCase());
      await expect(lives.get(CAROL, live.id)).resolves.toMatchObject({ id: live.id });
    });

    it('tells every poll HOW MANY watch - a number, never who - the broadcaster uncounted', async () => {
      const live = await start();
      await lives.get(BOB, live.id);
      const bobs = await lives.manifest(BOB, live.id);
      expect(bobs.viewers).toBe(1);
      await lives.get(CAROL, live.id);
      expect((await lives.manifest(CAROL, live.id)).viewers).toBe(2);
      // The broadcaster's KEY read (a return from the background) shows no count, so runs none.
      seats.watchingCalls = 0;
      await lives.get(ALICE, live.id);
      expect(seats.watchingCalls).toBe(0);
      // Its manifest reads the same number as the viewers', without taking a seat.
      const alices = await lives.manifest(ALICE, live.id);
      expect(alices.viewers).toBe(2);
      expect(seats.watchingCalls).toBe(1);
      expect(seats.held.size).toBe(2);
      // NO IDENTITY IN THE ANSWER: no viewer's id anywhere in what the broadcaster or a viewer reads.
      expect(JSON.stringify(bobs)).not.toContain(CAROL);
      expect(JSON.stringify(alices)).not.toContain(BOB);
      expect(JSON.stringify(alices)).not.toContain(CAROL);
      // A viewer who leaves, and one the broadcaster removes, leave the count at once.
      await lives.leave(BOB, live.id);
      expect((await lives.manifest(ALICE, live.id)).viewers).toBe(1);
      await lives.removeViewer(ALICE, live.id, CAROL);
      expect((await lives.manifest(ALICE, live.id)).viewers).toBe(0);
    });

    describe('the lease gate and the shared tail (live-scaling F2 and F3)', () => {
      /** The statements the service sent whose text contains `needle`, over `run`. */
      const sent = async (needle: string, run: () => Promise<unknown>): Promise<number> => {
        // `EntityManager.query` delegates to `DataSource.query`: one spy there sees every statement once.
        const dsQuery = ds.query.bind(ds);
        let n = 0;
        const dsSpy = jest.spyOn(ds, 'query').mockImplementation(((sql: string, p?: unknown[]) => {
          if (sql.includes(needle)) n++;
          return dsQuery(sql, p);
        }) as typeof ds.query);
        try {
          await run();
        } finally {
          dsSpy.mockRestore();
        }
        return n;
      };
      /** The watch rule's own statement carries the visibility SQL; the light read does not. */
      const WATCH_RULE = 'AS "chatWithheld"';

      it('runs the watch rule once per lease: the key read stamps, the polls inside it skip it', async () => {
        const live = await start();
        const first = await sent(WATCH_RULE, () => lives.get(BOB, live.id));
        expect(first).toBe(1);
        const polls = await sent(WATCH_RULE, async () => {
          for (let i = 0; i < 5; i++) {
            await expect(lives.manifest(BOB, live.id)).resolves.toMatchObject({ viewers: 1 });
          }
        });
        expect(polls).toBe(0);
        expect(seats.gated).toBe(5);
        // The lease runs out: the next poll is a full check again, and stamps the next lease.
        seats.lapseLeases();
        expect(await sent(WATCH_RULE, () => lives.manifest(BOB, live.id))).toBe(1);
        expect(await sent(WATCH_RULE, () => lives.manifest(BOB, live.id))).toBe(0);
      });

      it('a block or a space change is seen within one lease, not at once (decision O-6)', async () => {
        const live = await start();
        await lives.get(BOB, live.id);
        await q(`INSERT INTO user_blocks VALUES ($1, $2)`, [ALICE, BOB]);
        // Inside the lease the viewer is still let in ...
        await expect(lives.manifest(BOB, live.id)).resolves.toMatchObject({ liveId: live.id });
        // ... and refused as soon as the lease has run out.
        seats.lapseLeases();
        expect((await refusal(lives.manifest(BOB, live.id))).code).toBe('LIVE_NOT_FOUND');
      });

      it('a REMOVAL stays immediate inside the lease, even when Redis was never told', async () => {
        const live = await start();
        await lives.get(BOB, live.id);
        await lives.manifest(BOB, live.id);
        expect(seats.gated).toBe(1);
        // The row is written; the bar and the seat's release are Redis's and may have failed.
        await q(`INSERT INTO live_removed_viewers ("liveId", "viewerId") VALUES ($1, $2)`, [
          live.id,
          BOB,
        ]);
        expect(await refusal(lives.manifest(BOB, live.id))).toEqual({
          status: HttpStatus.FORBIDDEN,
          code: 'LIVE_VIEWER_REMOVED',
        });
      });

      it('an END is a 410 inside the lease: the gate never serves a manifest past endedAt', async () => {
        const live = await start();
        await lives.get(BOB, live.id);
        store.failPurge = true;
        await lives.end(ALICE, live.id);
        const answer = await refusal(lives.manifest(BOB, live.id));
        expect(answer).toMatchObject({ status: HttpStatus.GONE, code: 'LIVE_ENDED' });
        // And the same when Redis still believed the live open (the close not yet written).
        seats.openLives.add(live.id.toLowerCase());
        expect((await refusal(lives.manifest(BOB, live.id))).code).toBe('LIVE_ENDED');
      });

      it('carries the chat-withheld decision of the full check through the lease', async () => {
        const live = await start();
        await lives.get(BOB, live.id);
        seats.verified.set(`${live.id}:${BOB}`, true);
        await expect(lives.manifest(BOB, live.id)).resolves.toMatchObject({ chatWithheld: true });
        seats.lapseLeases();
        await expect(lives.manifest(BOB, live.id)).resolves.toMatchObject({ chatWithheld: false });
      });

      it('costs a steady poll ONE statement, the live row, against the full check several', async () => {
        const live = await start();
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.get(BOB, live.id);
        const chat = new LiveChatService(
          ds,
          { isUserMuted: async () => false } as unknown as ModerationService,
          lives,
          notifications
        );
        const controller = new LivesController(lives, {} as AssociationsService, chat);
        // Every cursor is at the live's top: BOB's own arrival is the log's seq 1.
        const idle = { messagesAfter: '0', reactionsAfter: '0', arrivalsAfter: '1' };
        const poll = () =>
          controller.manifest(
            live.id,
            BOB,
            undefined,
            '1',
            idle.messagesAfter,
            idle.reactionsAfter,
            idle.arrivalsAfter
          );
        await poll(); // fills the shared window
        const steady = await sent('', async () => {
          for (let i = 0; i < 10; i++) await poll();
        });
        expect(steady).toBe(10);
        const full = await sent('', async () => {
          for (let i = 0; i < 10; i++) {
            seats.lapseLeases();
            await poll();
          }
        });
        // The full check is several statements a poll (the watch rule's two reads, the removal, the
        // block); the figure is printed so the entry quotes it as measured.
        console.info(
          `statements per poll, 10 idle polls: steady ${steady / 10}, full check ${full / 10}`
        );
        expect(full / 10).toBeGreaterThanOrEqual(3);
      });

      it('reads the newest window ONCE per segment written, for every viewer, and slices a `from`', async () => {
        const live = await start();
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.ingest(ALICE, live.id, 1, segment(1));
        await lives.get(BOB, live.id);
        await lives.get(CAROL, live.id);
        const reads = await sent('FROM live_segments s', async () => {
          for (const who of [BOB, CAROL, BOB, CAROL, BOB]) await lives.manifest(who, live.id);
        });
        expect(reads).toBe(1);
        const both = await lives.manifest(BOB, live.id);
        expect(both.segments.map((x) => x.index)).toEqual([0, 1]);
        expect((await lives.manifest(BOB, live.id, 1)).segments.map((x) => x.index)).toEqual([1]);
        // A new segment moves nextIndex: the window is read again, and is the new one.
        await lives.ingest(ALICE, live.id, 2, segment(2));
        const after = await sent('FROM live_segments s', async () => {
          expect((await lives.manifest(CAROL, live.id)).segments.map((x) => x.index)).toEqual([
            0, 1, 2,
          ]);
          await lives.manifest(BOB, live.id);
        });
        expect(after).toBe(1);
      });
    });

    it('answers removed, blocked and ended BEFORE full, and frees the seat of a removed viewer', async () => {
      seats.cap = 1;
      const live = await start();
      await lives.get(BOB, live.id);
      await lives.removeViewer(ALICE, live.id, BOB);
      expect(seats.held.size).toBe(0);
      expect((await refusal(lives.get(BOB, live.id))).code).toBe('LIVE_VIEWER_REMOVED');
      await lives.get(CAROL, live.id);
      await q(`INSERT INTO user_blocks VALUES ($1, $2)`, [ALICE, BOB]);
      expect((await refusal(lives.get(BOB, live.id))).code).toBe('LIVE_NOT_FOUND');
      // The store refuses the purge, so the ended row is still there to be asked about; and no seat
      // is left, so a "full" would win if it were asked first.
      store.failPurge = true;
      await lives.end(ALICE, live.id);
      // The end KEEPS a seated viewer's seat (CAROL's): its purge waits for it (LIVE-WEB-2).
      expect(seats.held.size).toBe(1);
      seats.cap = 0;
      expect((await refusal(lives.manifest(CAROL, live.id))).code).toBe('LIVE_ENDED');
    });

    /**
     * NO SEAT IS TAKEN ON A CLOSED LIVE, NOR BY A REMOVED VIEWER (lives.md, "No seat is taken on a
     * closed live"). The watch rule is a read, and an end can commit after it: each test below
     * stalls a request BETWEEN its watch rule and its take, lets the writer finish, then lets the
     * take run - the exact order that used to seat a viewer for a lease on a live that was over.
     */
    describe('a take that lands after an end, a removal, or a loss of Redis', () => {
      /**
       * Runs `during` while every take is stalled inside the seat store, from the moment the first
       * one entered it, then lets them go. The store's own `take` is put back whatever happens.
       */
      const whileTakesStall = async (
        requests: () => Promise<unknown>[],
        during: () => Promise<unknown>
      ): Promise<unknown[]> => {
        const take = seats.take.bind(seats);
        let enter!: () => void;
        const entered = new Promise<void>((resolve) => (enter = resolve));
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        seats.take = async (liveId: string, viewerId: string) => {
          enter();
          await gate;
          return take(liveId, viewerId);
        };
        try {
          const pending = requests();
          await entered;
          await during();
          release();
          return await Promise.all(pending);
        } finally {
          release();
          seats.take = take;
        }
      };
      const code = (r: unknown) => (r as { code: string }).code;

      it('a CUT that finishes while a key read is between its check and its take: 410, no seat', async () => {
        const live = await start();
        const [joined] = await whileTakesStall(
          () => [refusal(lives.get(BOB, live.id))],
          () => lives.cut('9'.repeat(64), live.id, { reason: 'spam' })
        );
        expect(code(joined)).toBe('LIVE_ENDED');
        expect(seats.held.size).toBe(0);
      });

      it('an ORDINARY end: the late take is refused 410, and the seats held before it are kept for the drain', async () => {
        const live = await start();
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.get(BOB, live.id);
        // The renewal under test is a FULL check (a poll inside the lease is the gate's, which takes
        // no seat and is served before the end, as any poll a moment earlier is).
        seats.lapseLeases();
        const [joined, renewed] = await whileTakesStall(
          () => [refusal(lives.get(CAROL, live.id)), refusal(lives.manifest(BOB, live.id))],
          () => lives.end(ALICE, live.id)
        );
        expect(code(joined)).toBe('LIVE_ENDED');
        expect(code(renewed)).toBe('LIVE_ENDED');
        expect([...seats.held]).toEqual([`${live.id}:${BOB}`]);
      });

      it('a REMOVAL that finishes while the removed viewer is between its check and its take: 403, no seat', async () => {
        const live = await start();
        const [joined] = await whileTakesStall(
          () => [refusal(lives.get(BOB, live.id))],
          () => lives.removeViewer(ALICE, live.id, BOB)
        );
        expect(code(joined)).toBe('LIVE_VIEWER_REMOVED');
        expect(seats.held.size).toBe(0);
        // Another viewer of the same live is seated as before.
        await expect(lives.get(CAROL, live.id)).resolves.toMatchObject({ id: live.id });
      });

      /**
       * Runs one ingest whose open to Redis STALLS, and reads the reservation once the store has
       * answered and the ingest has had every chance to go on: it must still stand, and the ingest
       * must not have answered. That is what keeps the open ahead of a purge - the purge waits
       * for a reservation, so an open awaited before the reservation is given up cannot land
       * after it. Removing either await in `ingestOnce` fails the matching test.
       */
      const ingestWhileOpenStalls = async (
        liveId: string
      ): Promise<{
        pendingAtOpen: unknown;
        pendingAfterStore: unknown;
        settled: boolean;
        outcome: Promise<unknown>;
      }> => {
        const open = seats.open.bind(seats);
        const put = store.store.bind(store);
        const pending = async (): Promise<unknown> =>
          (
            await q(`SELECT "pendingName" IS NOT NULL AS pending FROM lives WHERE id = $1`, [
              liveId,
            ])
          )[0];
        let entered!: (pendingAtOpen: unknown) => void;
        let proceed!: () => void;
        let stored!: () => void;
        const enteredP = new Promise<unknown>((r) => (entered = r));
        const proceedP = new Promise<void>((r) => (proceed = r));
        const storedP = new Promise<void>((r) => (stored = r));
        seats.open = async (id: string, removed: readonly string[]) => {
          entered(await pending());
          await proceedP;
          return open(id, removed);
        };
        store.store = async (id: string, name: string, data: Buffer) => {
          try {
            await put(id, name, data);
          } finally {
            stored();
          }
        };
        let settled = false;
        const outcome = lives.ingest(ALICE, liveId, 0, segment(0)).then(
          (v) => ((settled = true), v),
          (e: unknown) => ((settled = true), e)
        );
        try {
          const pendingAtOpen = await enteredP;
          await storedP;
          // The store has answered. A confirm or a release that did not wait for the open would
          // commit within these round trips; nothing here is a delay the verdict depends on - a
          // correct ingest is blocked on the gate however long this takes.
          for (let i = 0; i < 25; i++) await q('SELECT 1');
          const pendingAfterStore = await pending();
          return { pendingAtOpen, pendingAfterStore, settled, outcome };
        } finally {
          proceed();
          await outcome;
          seats.open = open;
          store.store = put;
        }
      };

      it('THE INGEST says the live open WHILE ITS RESERVATION STANDS: the confirm waits for it', async () => {
        const live = await start();
        seats.wipe();
        const run = await ingestWhileOpenStalls(live.id);
        expect(run.pendingAtOpen).toEqual({ pending: true });
        expect(run.pendingAfterStore).toEqual({ pending: true });
        expect(run.settled).toBe(false);
        expect(await run.outcome).not.toBeInstanceOf(Error);
        expect(seats.openLives.has(live.id)).toBe(true);
        expect(store.countFor(live.id)).toBe(1);
      });

      it('A STORE THAT FAILS keeps the reservation until the open has answered: the release waits for it', async () => {
        const live = await start();
        seats.wipe();
        store.failStore = true;
        try {
          const run = await ingestWhileOpenStalls(live.id);
          expect(run.pendingAtOpen).toEqual({ pending: true });
          expect(run.pendingAfterStore).toEqual({ pending: true });
          expect(run.settled).toBe(false);
          expect((await refusal(Promise.reject(await run.outcome))).code).toBe(
            'LIVE_STORE_UNAVAILABLE'
          );
        } finally {
          store.failStore = false;
        }
        expect(
          await q(`SELECT "pendingName" IS NOT NULL AS pending FROM lives WHERE id = $1`, [live.id])
        ).toEqual([{ pending: false }]);

        takeLogged(
          'warn',
          /^\[LIVE\] segment 0 of [0-9a-f-]{36} not stored, reservation released: ECONNREFUSED store down$/
        );
      });

      it('a segment whose commit read the live open, then lost to the end, reopens nothing', async () => {
        const live = await start();
        await lives.ingest(ALICE, live.id, 0, segment(0));
        // The end is over - row ended, Redis closed - and the broadcaster's write arrives last, as
        // a segment confirmed just before the end would send it. The store refuses the purge, so
        // the ended row and its tombstone are both still there.
        store.failPurge = true;
        await lives.end(ALICE, live.id);
        expect(await seats.open(live.id, [])).toBe(false);
        expect(seats.openLives.has(live.id)).toBe(false);
        expect((await refusal(lives.get(BOB, live.id))).code).toBe('LIVE_ENDED');
        expect(seats.held.size).toBe(0);

        takeLogged(
          'warn',
          /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/
        );
      });

      it('a PURGED live and a late reopen: the row is gone, so the watch rule refuses before any take', async () => {
        const live = await start();
        await lives.end(ALICE, live.id);
        expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
        // The purge forgot the tombstone, so this late write does open the live in Redis...
        expect(seats.closedLives.has(live.id)).toBe(false);
        expect(await seats.open(live.id, [])).toBe(true);
        // ...and nobody is seated on it: the take is never asked.
        let asked = 0;
        const take = seats.take.bind(seats);
        seats.take = async (liveId: string, viewerId: string) => {
          asked++;
          return take(liveId, viewerId);
        };
        try {
          expect((await refusal(lives.get(BOB, live.id))).code).toBe('LIVE_NOT_FOUND');
          expect((await refusal(lives.manifest(BOB, live.id))).code).toBe('LIVE_NOT_FOUND');
        } finally {
          seats.take = take;
        }
        expect(asked).toBe(0);
        expect(seats.held.size).toBe(0);
      });

      it('REDIS LOST ITS DATA while a live runs: nobody is seated (503, never "full"), until the next segment says it again', async () => {
        const live = await start();
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.get(BOB, live.id);
        await lives.removeViewer(ALICE, live.id, CAROL);
        seats.wipe();
        expect(await refusal(lives.get(BOB, live.id))).toEqual({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          code: 'LIVE_SEATS_UNAVAILABLE',
        });
        expect((await refusal(lives.manifest(BOB, live.id))).code).toBe('LIVE_SEATS_UNAVAILABLE');
        // ONE accusing line for the outage, the second refusal is counted (see the service).
        takeLogged(
          'error',
          `[LIVE_SEAT] ${live.id}: Redis does not hold the live open while its row is open - no seat until its next segment says it again (further refusals are counted, not logged)`
        );
        expect(seats.held.size).toBe(0);
        // The broadcaster's next segment reopens the live, the removals re-read from the database.
        await lives.ingest(ALICE, live.id, 1, segment(1));
        expect([...seats.barred]).toEqual([`${live.id}:${CAROL}`]);
        await expect(lives.manifest(BOB, live.id)).resolves.toMatchObject({ viewers: 1 });
        expect((await refusal(lives.get(CAROL, live.id))).code).toBe('LIVE_VIEWER_REMOVED');
        expect([...seats.held]).toEqual([`${live.id}:${BOB}`]);
      });

      it('A REMOVAL HOLDS FOR ITS LIVE when the removed viewer erased their account and came back: no seat, and nobody else is refused', async () => {
        const live = await start();
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.removeViewer(ALICE, live.id, CAROL);
        // The erasure's own statement for this table: the row goes, Redis is not told.
        await q(`DELETE FROM live_removed_viewers WHERE "viewerId" = $1`, [CAROL]);
        expect(await refusal(lives.get(CAROL, live.id))).toEqual({
          status: HttpStatus.SERVICE_UNAVAILABLE,
          code: 'LIVE_SEATS_UNAVAILABLE',
        });
        // A segment re-reads the removals and finds none: the bar is added to, never replaced.
        await lives.ingest(ALICE, live.id, 1, segment(1));
        expect((await refusal(lives.manifest(CAROL, live.id))).code).toBe('LIVE_SEATS_UNAVAILABLE');
        takeLogged(
          'error',
          `[LIVE_SEAT] ${live.id}: Redis bars a viewer the row allows - expected only for a removed viewer whose account was erased and who came back; no seat for that viewer until the live closes (further refusals are counted, not logged)`
        );
        await expect(lives.manifest(BOB, live.id)).resolves.toMatchObject({ viewers: 1 });
        expect([...seats.held]).toEqual([`${live.id}:${BOB}`]);
      });

      it('a bar the row no longer backs is ONE error line, counted apart from an unknown live, and its count is said at the purge', async () => {
        const live = await start();
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.removeViewer(ALICE, live.id, CAROL);
        await q(`DELETE FROM live_removed_viewers WHERE "viewerId" = $1`, [CAROL]);
        const internals = lives as unknown as {
          logger: { error(m: string): void; log(m: string): void; warn(m: string): void };
          unknownToRedis: Map<string, number>;
          barredWithoutRow: Map<string, number>;
        };
        const error = jest.spyOn(internals.logger, 'error').mockImplementation(() => {});
        const log = jest.spyOn(internals.logger, 'log').mockImplementation(() => {});
        const warn = jest.spyOn(internals.logger, 'warn').mockImplementation(() => {});
        try {
          await refusal(lives.get(CAROL, live.id));
          await refusal(lives.manifest(CAROL, live.id));
          expect(error).toHaveBeenCalledTimes(1);
          expect(error).toHaveBeenCalledWith(
            expect.stringContaining('Redis bars a viewer the row allows')
          );
          expect(internals.barredWithoutRow.get(live.id)).toBe(2);
          expect(internals.unknownToRedis.has(live.id)).toBe(false);
          // A seat granted to somebody else says nothing about the bar: no recovery line, and
          // the count stands.
          await lives.get(BOB, live.id);
          expect(log).not.toHaveBeenCalledWith(expect.stringContaining('seats are granted again'));
          expect(internals.barredWithoutRow.get(live.id)).toBe(2);
          await lives.leave(BOB, live.id);
          await lives.end(ALICE, live.id);
          await lives.purgeEnded(live.id);
          expect(log).toHaveBeenCalledWith(
            expect.stringContaining('2 take(s) were refused to a viewer Redis barred')
          );
          expect(warn).not.toHaveBeenCalledWith(
            expect.stringContaining('purged while Redis still refused its seats')
          );
          expect(internals.barredWithoutRow.has(live.id)).toBe(false);
          expect(error).toHaveBeenCalledTimes(1);
        } finally {
          error.mockRestore();
          log.mockRestore();
          warn.mockRestore();
        }
      });
    });

    /**
     * THE ARRIVAL LINES (owner, 2026-11-07; the reversal of "a count, never an identity"): "X a
     * rejoint" for every viewer, rate-limited by a COUNT per poll. The seat store is the in-memory
     * stand-in; the Redis scripts have their own spec (`live-seats.spec.ts`).
     */
    describe('the arrival lines', () => {
      /** As the controller does: the block list read once, handed to the arrivals' reader. */
      const arrivalsFor = async (who: string, liveId: string, after: number | undefined) =>
        lives.readArrivals(who, liveId, after, await lives.blockedFor(who));

      it('notes an arrival ONCE per viewer, and a first poll is told no history', async () => {
        const live = await start();
        await lives.get(CAROL, live.id);
        await lives.get(CAROL, live.id);
        await lives.leave(CAROL, live.id);
        await lives.manifest(CAROL, live.id);
        expect(seats.arrivalLog.get(live.id)).toEqual([{ userId: CAROL, seq: 1 }]);
        await expect(arrivalsFor(ALICE, live.id, undefined)).resolves.toEqual({
          arrivals: [],
          arrivalsMore: 0,
          arrivalsCursor: 1,
        });
        await lives.get(BOB, live.id);
        await expect(arrivalsFor(ALICE, live.id, 1)).resolves.toEqual({
          arrivals: [{ userId: BOB, seq: 2 }],
          arrivalsMore: 0,
          arrivalsCursor: 2,
        });
        // Read once: the cursor has passed it.
        await expect(arrivalsFor(ALICE, live.id, 2)).resolves.toEqual({
          arrivals: [],
          arrivalsMore: 0,
          arrivalsCursor: 2,
        });
      });

      it('never announces the broadcaster, and never names the reader to themselves', async () => {
        const live = await start();
        await lives.get(ALICE, live.id);
        await lives.get(BOB, live.id);
        expect(seats.arrivalLog.get(live.id)?.map((r) => r.userId)).toEqual([BOB]);
        const own = await arrivalsFor(BOB, live.id, 0);
        expect(own).toEqual({ arrivals: [], arrivalsMore: 0, arrivalsCursor: 1 });
      });

      it('names at most 3 per poll and folds the rest into a count, the cursor passing all', async () => {
        const live = await start();
        const crowd = ['1', '2', '3', '4', '5'].map((c) => c.repeat(64));
        seats.arrivalLog.set(
          live.id,
          crowd.map((userId, i) => ({ userId, seq: i + 1 }))
        );
        const block = await arrivalsFor(ALICE, live.id, 0);
        expect(block?.arrivals.map((a) => a.userId)).toEqual(crowd.slice(0, 3));
        expect(block?.arrivalsMore).toBe(2);
        expect(block?.arrivalsCursor).toBe(5);
        await expect(arrivalsFor(ALICE, live.id, 5)).resolves.toMatchObject({
          arrivals: [],
          arrivalsMore: 0,
        });
      });

      it('hides a joiner across a block in EITHER direction, and a viewer the broadcaster removed', async () => {
        const live = await start();
        await lives.get(BOB, live.id);
        await lives.get(CAROL, live.id);
        await lives.get(DAVE, live.id);
        // ALICE blocked BOB; DAVE blocked ALICE; CAROL stays; then CAROL is removed.
        await q(`INSERT INTO user_blocks VALUES ($1, $2)`, [ALICE, BOB]);
        await q(`INSERT INTO user_blocks VALUES ($1, $2)`, [DAVE, ALICE]);
        await lives.removeViewer(ALICE, live.id, CAROL);
        const block = await arrivalsFor(ALICE, live.id, 0);
        expect(block).toEqual({ arrivals: [], arrivalsMore: 0, arrivalsCursor: 3 });
        // FRANK sees DAVE, CAROL (removed: no) - the rule is per reader.
        const frank = await arrivalsFor(FRANK, live.id, 0);
        expect(frank?.arrivals.map((a) => a.userId)).toEqual([BOB, DAVE]);
      });

      it('answers null, never throws, when the log does not; the poll then omits the fields', async () => {
        const live = await start();
        seats.arrivalsDown = true;
        try {
          await expect(arrivalsFor(ALICE, live.id, 0)).resolves.toBeNull();
          // A take whose arrival cannot be noted still seats the viewer.
          await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ id: live.id });
        } finally {
          seats.arrivalsDown = false;
        }
        // The read and the note each accuse, once (the outage is per operation).
        takeLogged(
          'error',
          `[LIVE_ARRIVAL] ${live.id}: the arrivals did not answer: Error: ECONNREFUSED (the arrival lines stop until it answers; further failures are counted, not logged)`
        );
        takeLogged(
          'error',
          `[LIVE_ARRIVAL] ${live.id}: an arrival was not noted: Error: ECONNREFUSED (the arrival lines stop until it answers; further failures are counted, not logged)`
        );
      });

      it('announces NO platform admin who opens a reported review-cohort live across the cohort wall', async () => {
        const saved = process.env.SERVICE_ACCOUNT_USER_ID;
        process.env.SERVICE_ACCOUNT_USER_ID = ALICE;
        await q(`UPDATE users SET admin = true WHERE id = $1`, [FRANK]);
        try {
          const live = await start();
          // The admin passes the watch rule through the cohort exception, and holds a seat...
          await lives.get(FRANK, live.id);
          await lives.manifest(FRANK, live.id);
          expect(seats.held.size).toBe(1);
          // ...and is in the live's audience for nobody: no arrival is noted.
          expect(seats.arrivalLog.get(live.id)).toBeUndefined();
        } finally {
          await q(`UPDATE users SET admin = false WHERE id = $1`, [FRANK]);
          if (saved === undefined) delete process.env.SERVICE_ACCOUNT_USER_ID;
          else process.env.SERVICE_ACCOUNT_USER_ID = saved;
        }
      });

      it('logs the first failure of an outage ONCE and one recovery line with the count', async () => {
        const live = await start();
        const logger = (
          lives as unknown as { logger: { error(m: string): void; log(m: string): void } }
        ).logger;
        const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
        const log = jest.spyOn(logger, 'log').mockImplementation(() => {});
        try {
          // The arrival is noted by the FULL watch check, so each call below is one: the lease runs out.
          seats.arrivalsDown = true;
          await lives.get(BOB, live.id);
          seats.lapseLeases();
          await lives.manifest(BOB, live.id);
          await lives.get(CAROL, live.id);
          expect(error).toHaveBeenCalledTimes(1);
          seats.arrivalsDown = false;
          seats.lapseLeases();
          await lives.manifest(BOB, live.id);
          expect(log).toHaveBeenCalledWith(expect.stringContaining('after 3 failed call(s)'));
          // A second outage opens a new first line.
          seats.arrivalsDown = true;
          seats.lapseLeases();
          await lives.manifest(BOB, live.id);
          expect(error).toHaveBeenCalledTimes(2);
        } finally {
          seats.arrivalsDown = false;
          error.mockRestore();
          log.mockRestore();
        }
      });

      it('keeps one outage per operation: a note that answers never closes a failing read, nor logs a false recovery', async () => {
        const live = await start();
        const logger = (
          lives as unknown as {
            logger: { error(m: string): void; log(m: string): void; warn(m: string): void };
          }
        ).logger;
        const error = jest.spyOn(logger, 'error').mockImplementation(() => {});
        const log = jest.spyOn(logger, 'log').mockImplementation(() => {});
        const warn = jest.spyOn(logger, 'warn').mockImplementation(() => {});
        try {
          seats.arrivalsReadDown = true;
          for (let poll = 0; poll < 4; poll++) {
            seats.lapseLeases(); // each poll is a full check, which is what notes an arrival
            await lives.manifest(BOB, live.id); // the note answers
            await arrivalsFor(CAROL, live.id, 0); // the read fails
          }
          expect(error).toHaveBeenCalledTimes(1);
          expect(log).not.toHaveBeenCalledWith(expect.stringContaining('answers again'));
          // Only the read's own success closes it, with ITS count.
          seats.arrivalsReadDown = false;
          await arrivalsFor(CAROL, live.id, 0);
          expect(log).toHaveBeenCalledWith(expect.stringContaining('read answers again after 4'));
          // A live purged with an outage still open reports it; the next live's first failure accuses.
          await lives.end(ALICE, live.id); // one open live per broadcaster
          const doomed = await start();
          seats.arrivalsReadDown = true;
          await arrivalsFor(CAROL, doomed.id, 0);
          await lives.end(ALICE, doomed.id);
          await sweeper.sweepOnce();
          expect(warn).toHaveBeenCalledWith(expect.stringContaining('still failing (1 failed'));
          const next = await start();
          error.mockClear();
          await arrivalsFor(CAROL, next.id, 0);
          expect(error).toHaveBeenCalledTimes(1);
        } finally {
          seats.arrivalsReadDown = false;
          error.mockRestore();
          log.mockRestore();
          warn.mockRestore();
        }
      });

      it("deletes the live's arrival log at its purge", async () => {
        const live = await start();
        await lives.end(ALICE, live.id);
        await sweeper.sweepOnce();
        expect(seats.arrivalLog.has(live.id)).toBe(false);
      });
    });

    it('THE END DRAINS ITS VIEWERS: a seated viewer still fetches what its last manifest named, and its leave lets the purge go (LIVE-WEB-2)', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await lives.get(BOB, live.id);
      const named = (await lives.manifest(BOB, live.id)).segments.map((s) => s.name);
      expect(named).toHaveLength(2);
      // The broadcaster ends between BOB's manifest and BOB's downloads.
      await lives.end(ALICE, live.id);
      // The segments BOB was told of are still in the store, and the row (410, invisible) with them.
      for (const name of named) expect(store.objects.has(`live/${live.id}/${name}`)).toBe(true);
      expect((await refusal(lives.manifest(BOB, live.id))).code).toBe('LIVE_ENDED');
      expect((await sweeper.sweepOnce()).kept).toBe(1);
      // BOB's player gives its seat back on the 410: the next sweep deletes everything.
      await lives.leave(BOB, live.id);
      expect((await sweeper.sweepOnce()).deleted).toBe(1);
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
    });

    it('THE DRAIN IS BOUNDED BY THE LEASE, ON THE DATABASE CLOCK: an end older than it reads no seat at all', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.get(BOB, live.id);
      await lives.end(ALICE, live.id);
      // Inside the lease, a seat count that cannot be read keeps the live: nothing deleted under a
      // viewer that may be owed a segment.
      const watching = seats.watching.bind(seats);
      seats.watching = async () => {
        seats.watchingCalls++;
        return null;
      };
      seats.watchingCalls = 0;
      await expect(lives.purgeEnded(live.id)).resolves.toBe('kept');
      expect(seats.watchingCalls).toBe(1);
      // Past the lease nothing can have renewed a seat (every read is a 410 from endedAt on): the
      // purge goes on without asking Redis, so its outage never holds media past the lease.
      await q(
        `UPDATE lives SET "endedAt" = now() - $2 * interval '1 millisecond' - interval '1 second'
          WHERE id = $1`,
        [live.id, LIVE_SEAT_LEASE_MS]
      );
      await expect(lives.purgeEnded(live.id)).resolves.toBe('deleted');
      expect(seats.watchingCalls).toBe(1);
      expect(store.countFor(live.id)).toBe(0);
      seats.watching = watching;
    });
  });

  describe('segment ingest and the manifest (WP-L3)', () => {
    it('stores a gapless sequence and REFUSES A SEGMENT OUT OF ORDER', async () => {
      const live = await start();
      await expect(lives.ingest(ALICE, live.id, 0, segment(0))).resolves.toMatchObject({
        index: 0,
        nextIndex: 1,
      });
      expect(await refusal(lives.ingest(ALICE, live.id, 2, segment(2)))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'LIVE_SEGMENT_OUT_OF_ORDER',
      });
      await expect(lives.ingest(ALICE, live.id, 1, segment(1))).resolves.toMatchObject({
        nextIndex: 2,
      });
      expect(store.countFor(live.id)).toBe(2);
    });

    it('answers a repeated segment with the same bytes as the first time, and refuses different bytes', async () => {
      const live = await start();
      const first = await lives.ingest(ALICE, live.id, 0, segment(0));
      await expect(lives.ingest(ALICE, live.id, 0, segment(0))).resolves.toEqual(first);
      expect((await refusal(lives.ingest(ALICE, live.id, 0, segment(9)))).code).toBe(
        'LIVE_SEGMENT_CONFLICT'
      );
      expect(store.countFor(live.id)).toBe(1);

      takeLogged('warn', /^\[LIVE\] segment 0 of [0-9a-f-]{36} repeated with DIFFERENT bytes$/);
    });

    it('takes segments from the broadcaster only, and tells nobody else the live exists', async () => {
      const live = await start();
      const absent = '22222222-2222-4222-8222-222222222222';
      // A live that exists and one that does not answer a non-broadcaster THE SAME on all three
      // write routes: an existence oracle is what a 403 here would be.
      for (const id of [live.id, absent]) {
        for (const call of [
          () => lives.ingest(BOB, id, 0, segment(0)),
          () => lives.end(BOB, id),
          () => lives.removeViewer(BOB, id, CAROL),
        ]) {
          expect(await refusal(call())).toEqual({
            status: HttpStatus.NOT_FOUND,
            code: 'LIVE_NOT_FOUND',
          });
        }
      }
      expect(store.countFor(live.id)).toBe(0);
    });

    it('records nothing when the store refuses: 503, and the same index is accepted afterwards', async () => {
      const live = await start();
      store.failStore = true;
      expect(await refusal(lives.ingest(ALICE, live.id, 0, segment(0)))).toEqual({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: 'LIVE_STORE_UNAVAILABLE',
      });
      store.failStore = false;
      await expect(lives.ingest(ALICE, live.id, 0, segment(0))).resolves.toMatchObject({
        nextIndex: 1,
      });

      takeLogged(
        'warn',
        /^\[LIVE\] segment 0 of [0-9a-f-]{36} not stored, reservation released: ECONNREFUSED store down$/
      );
    });

    it('lists the newest window by default, from an index on request, with server-chosen names', async () => {
      const live = await start();
      const names: string[] = [];
      for (let i = 0; i < 12; i++)
        names.push((await lives.ingest(ALICE, live.id, i, segment(i))).name);
      const latest = await lives.manifest(BOB, live.id);
      expect(latest.nextIndex).toBe(12);
      expect(latest.segments.map((s) => s.index)).toEqual([2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
      expect(latest.segments[0]).toEqual({ index: 2, name: names[2], bytes: segment(2).length });
      expect(latest.lastSegmentAt).not.toBeNull();
      const from = await lives.manifest(BOB, live.id, 11);
      expect(from.segments.map((s) => s.index)).toEqual([11]);
      // A name is a random uuid, not the index: the next one cannot be guessed.
      expect(new Set(names).size).toBe(12);
    });

    it('THE MANIFEST STOPS AT endedAt, and the end deletes the segments and the row at once', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await lives.end(ALICE, live.id);
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(await q(`SELECT 1 FROM live_segments WHERE "liveId" = $1`, [live.id])).toEqual([]);
      expect((await refusal(lives.manifest(BOB, live.id))).status).toBe(HttpStatus.NOT_FOUND);
    });

    it('orders an end against an ingest still storing: nothing recorded after it, nothing outlives the purge', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      const hold = store.holdNextStore();
      const ingest = lives.ingest(ALICE, live.id, 1, segment(1));
      await hold.entered;
      // The end does not wait on the store: no lock is held across it. Its purge is KEPT, because a
      // segment is still storing - the store it would otherwise race.
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ endReason: 'broadcaster' });
      expect(
        await q(`SELECT "pendingName" IS NOT NULL AS p FROM lives WHERE id = $1`, [live.id])
      ).toEqual([{ p: true }]);
      expect(store.countFor(live.id)).toBe(1);

      hold.release();
      expect(await refusal(ingest)).toEqual({ status: HttpStatus.GONE, code: 'LIVE_ENDED' });
      // The confirm recorded nothing after the end, and purged the live itself.
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(await q(`SELECT 1 FROM live_segments WHERE "liveId" = $1`, [live.id])).toEqual([]);
    });
  });

  describe('the push to the followers when a live goes on air (WP-L7)', () => {
    const follow = (follower: string, followed = ALICE, status = 'accepted') =>
      q(
        `INSERT INTO user_follows ("followerUserId", "followedUserId", status) VALUES ($1, $2, $3)`,
        [follower, followed, status]
      );

    it("tells the broadcaster's followers ONCE, at the first stored segment - minus a block, a removal and a request", async () => {
      await follow(BOB);
      await follow(CAROL);
      await follow(EVE);
      await follow(DAVE, BOB); // follows somebody else: not told
      await follow(DAVE, ALICE, 'pending'); // only ASKED to follow Alice (WP-F1): not told
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [CAROL, ALICE]);
      const live = await start();
      await lives.removeViewer(ALICE, live.id, EVE);

      // The start alone has nothing to watch: nobody is told yet.
      expect(await pushed()).toEqual([]);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      expect(await pushed()).toEqual([
        {
          recipientIds: [BOB],
          type: 'live_started',
          actorId: ALICE,
          actorName: 'Alice',
          text: '',
          associationLogoMediaId: null,
          pushData: { liveId: live.id },
        },
      ]);

      // The rest of the live, a repeat of segment 0 (a lost answer retried) and a reconnect after a
      // silence are the same row, already stamped: never a second push.
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingest(ALICE, live.id, 1, segment(1));
      await q(`UPDATE lives SET "lastSegmentAt" = now() - interval '40 seconds' WHERE id = $1`, [
        live.id,
      ]);
      await lives.ingest(ALICE, live.id, 2, segment(2));
      expect(await pushed()).toHaveLength(1);
      const [row] = await q(`SELECT "announcedAt" FROM lives WHERE id = $1`, [live.id]);
      expect(row.announcedAt).not.toBeNull();
    });

    it('the feed card is told ONCE, content-free, at the first stored segment - the accounts the list may carry the live for', async () => {
      await follow(BOB);
      await follow(CAROL);
      await follow(EVE);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [CAROL, ALICE]);
      const live = await start();
      await lives.removeViewer(ALICE, live.id, EVE);

      await lives.announcementsSettled();
      expect(frames).toEqual([]);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.announcementsSettled();
      // EXACTLY the accounts whose own `GET /api/lives` carries the live (a space-sharing member is
      // listed without following), never the push audience.
      const listed: string[] = [];
      for (const who of [BOB, CAROL, DAVE, EVE, FRANK]) {
        if ((await lives.listOpen(who)).some((l) => l.id === live.id)) listed.push(who);
      }
      expect(listed).toContain(BOB);
      expect(listed).not.toContain(CAROL);
      expect(listed).not.toContain(EVE);
      expect(frames).toHaveLength(1);
      expect(frames[0].slice(0, 2)).toEqual(['live.list.changed', {}]);
      expect([...frames[0][2]].sort()).toEqual(listed.sort());

      await lives.ingest(ALICE, live.id, 1, segment(1));
      await lives.announcementsSettled();
      expect(frames).toHaveLength(1);
    });

    it('the one-account signal tells the accepted follower only while the broadcaster is on air', async () => {
      const signal = new LiveListSignal(ds, feedCache);
      await follow(BOB, ALICE);
      expect(await signal.toAccount(BOB, ALICE)).toBe(false); // not on air yet
      expect(frames).toEqual([]);

      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.announcementsSettled();
      frames.length = 0;
      expect(await signal.toAccount(BOB, ALICE)).toBe(true);
      expect(frames).toEqual([['live.list.changed', {}, [BOB]]]);

      await lives.end(ALICE, live.id);
      frames.length = 0;
      expect(await signal.toAccount(CAROL, ALICE)).toBe(false); // ended
      expect(frames).toEqual([]);
    });

    it('a live whose push slot is taken is still told to the card (listed, never pushed)', async () => {
      await follow(BOB);
      const live = await start();
      await q(`UPDATE lives SET "announcedAt" = now() WHERE id = $1`, [live.id]);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.announcementsSettled();
      expect(await pushed()).toEqual([]);
      expect(frames).toHaveLength(1);
      expect(frames[0][2]).toContain(BOB);
    });

    it('a follower the broadcaster REMOVED is not told (WP-F3): the removal is the row the push reads', async () => {
      await follow(BOB);
      await follow(CAROL);
      const requests = new FollowRequestsService({} as never, {} as never, ds, {
        incr: () => Promise.resolve(1),
        deleteByPattern: () => Promise.resolve(0),
      } as never);
      expect(await requests.removeFollower(ALICE, CAROL)).toEqual({ ok: true });
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      expect((await pushed()).map((p) => p.recipientIds)).toEqual([[BOB]]);
    });

    it('tells nobody about a live ended before its first segment, nor about a refused start', async () => {
      await follow(BOB);
      const live = await start();
      await lives.end(ALICE, live.id);
      expect((await refusal(lives.ingest(ALICE, live.id, 0, segment(0)))).status).toBeGreaterThan(
        399
      );
      muted.add(ALICE);
      expect((await refusal(start())).code).toBe('LIVE_MUTED');
      expect(await pushed()).toEqual([]);
    });

    it('a NEW live is a new announcement: one push per live row, not per broadcaster', async () => {
      await follow(BOB);
      const first = await start();
      await lives.ingest(ALICE, first.id, 0, segment(0));
      // The announcement is read before the end: a live ended before its announcement was read is
      // not announced (the cases pinned below).
      await lives.announcementsSettled();
      await lives.end(ALICE, first.id);
      const second = await start();
      await lives.ingest(ALICE, second.id, 0, segment(0));
      expect((await pushed()).map((n) => n.pushData?.liveId)).toEqual([first.id, second.id]);
    });

    it("an association's live goes to EVERYONE WHO SEES IT, as its posts do - named and pictured as it (engagement decision 1)", async () => {
      await q(`INSERT INTO associations (id, name, "logoMediaId") VALUES ($1, 'BDE', 'logo1')`, [
        ASSO,
      ]);
      // CAROL follows the association, BOB does not: following is no longer the door.
      await q(
        `INSERT INTO association_follows ("followerUserId", "associationId") VALUES ($1, $2)`,
        [CAROL, ASSO]
      );
      await q(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', ${SE})`,
        [ASSO]
      );
      // FRANK is outside the audience (Gardanne ISMIN) and a named reader of Saint-Etienne: a read
      // grant never notifies, for a live as for a post.
      await q(`INSERT INTO read_grants (user_id, campus, formation) VALUES ($1, ${SE}, NULL)`, [
        FRANK,
      ]);
      // DAVE blocked the broadcaster: not told, though the association's rules reach him.
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [DAVE, ALICE]);
      mayActAs.add(`${ALICE}:${ASSO}`);
      const live = await lives.start(ALICE, { key: KEY, associationId: ASSO });
      // EVE was removed from this live by its broadcaster: not told.
      await lives.removeViewer(ALICE, live.id, EVE);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      const sent = await pushed();
      expect(sent).toHaveLength(1);
      expect({ ...sent[0], recipientIds: [...sent[0].recipientIds].sort() }).toEqual({
        recipientIds: [BOB, CAROL],
        type: 'live_started',
        actorId: ALICE,
        actorName: 'BDE',
        text: '',
        associationId: ASSO,
        associationLogoMediaId: 'logo1',
        pushData: { liveId: live.id, associationId: ASSO },
      });

      // A MEMBER outside the rules' spaces sees the association, so is in its audience - the post
      // rule's membership door (`associationVisibleToUserSql`), read by the same predicate.
      await q(`INSERT INTO association_members ("associationId", "userId") VALUES ($1, $2)`, [
        ASSO,
        FRANK,
      ]);
      const audience = (await q(liveAudienceSql(true), [ALICE, live.id])) as { id: string }[];
      expect(audience.map((r) => r.id).sort()).toEqual([BOB, CAROL, FRANK]);
    });

    describe('an association announces at most one live per 6 hours (WP-1b)', () => {
      /** BDE reaching Saint-Etienne ICM, ALICE speaking for it, BOB following ALICE. */
      const setUp = async () => {
        await q(`INSERT INTO associations (id, name, "logoMediaId") VALUES ($1, 'BDE', NULL)`, [
          ASSO,
        ]);
        await q(
          `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', ${SE})`,
          [ASSO]
        );
        mayActAs.add(`${ALICE}:${ASSO}`);
        await follow(BOB);
      };
      /**
       * Starts a live as the association, stores its segment 0, lets its announcement be read, and
       * ends it. The announcement FIRST: a live ended before its announcement was read is not
       * announced - these cases are about the slot, not that race.
       */
      const assoLive = async () => {
        const live = await lives.start(ALICE, { key: KEY, associationId: ASSO });
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.announcementsSettled();
        await lives.end(ALICE, live.id);
        return live;
      };

      it('a second live within 6 hours is claimed but pushes nothing; the slot is on the association', async () => {
        await setUp();
        const first = await assoLive();
        const second = await assoLive();
        expect((await pushed()).map((n) => n.pushData?.liveId)).toEqual([first.id]);
        const [asso] = await q(
          `SELECT "lastLiveAnnouncedAt" IS NOT NULL AS stamped FROM associations WHERE id = $1`,
          [ASSO]
        );
        expect(asso.stamped).toBe(true);
        // The second live is STAMPED (never announced later), though nothing was pushed: a repeat of
        // its segment 0 cannot claim it again. Its row may already be gone with its end - either way
        // nothing can announce it.
        const rows = await q(`SELECT "announcedAt" FROM lives WHERE id = $1`, [second.id]);
        for (const r of rows) expect(r.announcedAt).not.toBeNull();
      });

      it('a live once the 6 hours have passed is announced again', async () => {
        await setUp();
        const first = await assoLive();
        // Moved back by SQL, relative to the database's own clock - no wall clock asserted.
        await q(
          `UPDATE associations SET "lastLiveAnnouncedAt" = now() - interval '6 hours 1 minute' WHERE id = $1`,
          [ASSO]
        );
        const second = await assoLive();
        expect((await pushed()).map((n) => n.pushData?.liveId)).toEqual([first.id, second.id]);
      });

      it("a member's live is never limited by it, even right after the association's", async () => {
        await setUp();
        const asAsso = await assoLive();
        const own = await start();
        await lives.ingest(ALICE, own.id, 0, segment(0));
        expect((await pushed()).map((n) => [n.pushData?.liveId, n.recipientIds])).toEqual([
          [asAsso.id, expect.arrayContaining([BOB])],
          [own.id, [BOB]],
        ]);
      });

      it("an association's live ended before its announcement was read is not announced to nobody - the race that once pushed `[]` (2026-11-13)", async () => {
        await setUp();
        // Segment 0 claims the live; its announcement is started but its read is HELD BACK by this
        // test, so the end is the first to commit: the order the 2026-11-13 CI failure took by
        // chance, taken here by construction. Before #3598 the audience joined the live's ROW, which
        // the end's purge had deleted, so the association's push went out with `recipientIds: []`.
        const live = await lives.start(ALICE, { key: KEY, associationId: ASSO });
        await lives.ingest(ALICE, live.id, 0, segment(0));
        await lives.announcementsSettled();
        notices.length = 0;
        await lives.end(ALICE, live.id);
        expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
        await expect(
          announcer.announce(live.id, { broadcasterId: ALICE, associationId: ASSO })
        ).resolves.toBeNull();
        expect(notices).toEqual([]);
      });

      it('an ARCHIVED association cannot go live, and one archived after its start is not announced', async () => {
        await setUp();
        await q(`UPDATE associations SET archived = true WHERE id = $1`, [ASSO]);
        expect(await refusal(lives.start(ALICE, { key: KEY, associationId: ASSO }))).toEqual({
          status: HttpStatus.FORBIDDEN,
          code: 'LIVE_ASSOCIATION_ARCHIVED',
        });
        // Archived between the start and the first frame: the slot refuses it, and the slot stays
        // free for the day it is restored.
        await q(`UPDATE associations SET archived = false WHERE id = $1`, [ASSO]);
        const live = await lives.start(ALICE, { key: KEY, associationId: ASSO });
        await q(`UPDATE associations SET archived = true WHERE id = $1`, [ASSO]);
        await lives.ingest(ALICE, live.id, 0, segment(0));
        expect(await pushed()).toEqual([]);
        const [asso] = await q(`SELECT "lastLiveAnnouncedAt" FROM associations WHERE id = $1`, [
          ASSO,
        ]);
        expect(asso.lastLiveAnnouncedAt).toBeNull();

        takeLogged(
          'warn',
          /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} not announced: association [0-9a-f]{6,8} was archived during the live$/
        );
      });

      it('segment 0 locks the association BEFORE the live: an erasure holding the association, then updating the live, does not deadlock', async () => {
        await setUp();
        const live = await lives.start(ALICE, { key: KEY, associationId: ASSO });
        // A second session in the account erasure's order: the association first
        // (`ERASURE_ASSOCIATION_LOCK_SQL`'s mode), then the broadcaster's lives.
        const erasure = ds.createQueryRunner();
        await erasure.connect();
        try {
          await erasure.startTransaction();
          await erasure.query(`SELECT 1 FROM associations WHERE id = $1 FOR NO KEY UPDATE`, [ASSO]);
          const [{ pid }] = (await erasure.query(`SELECT pg_backend_pid() AS pid`)) as {
            pid: number;
          }[];
          const ingesting = lives.ingest(ALICE, live.id, 0, segment(0));
          // Proved by the server's own state, not a delay: the confirm is WAITING on this session.
          await untilWaiting({
            what: 'the confirm',
            settled: settledFlag(ingesting),
            waiting: async () => {
              const [{ n }] = await q(
                `SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))`,
                [pid]
              );
              return n;
            },
            dump: () => q(ACTIVITY_DUMP_SQL),
          });
          // With the inverted order the confirm would hold the live here, and this would be 40P01.
          await erasure.query(`UPDATE lives SET "lastSegmentAt" = now() WHERE id = $1`, [live.id]);
          await erasure.commitTransaction();
          await expect(ingesting).resolves.toMatchObject({ index: 0 });
        } finally {
          if (erasure.isTransactionActive) await erasure.rollbackTransaction();
          await erasure.release();
        }
        expect((await pushed()).map((n) => n.pushData?.liveId)).toEqual([live.id]);
      });
    });

    it('carries the title as it stands at the first stored segment (owner, 2026-11-07)', async () => {
      await follow(BOB);
      const live = await lives.start(ALICE, { key: KEY, title: 'Soirée' });
      await lives.setTitle(ALICE, live.id, { title: "Soirée d'intégration" });
      await lives.ingest(ALICE, live.id, 0, segment(0));
      expect((await pushed()).map((n) => [n.recipientIds, n.text])).toEqual([
        [[BOB], "Soirée d'intégration"],
      ]);
    });

    it("A MEMBER'S LIVE RESPECTS SPACES AS A POST DOES: who shares none and does not follow is not told and cannot watch", async () => {
      await follow(BOB);
      // FRANK shares no space with ALICE and only ASKED to follow her: a request opens nothing.
      await follow(FRANK, ALICE, 'pending');
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      expect((await pushed()).map((n) => n.recipientIds)).toEqual([[BOB]]);

      // The same 404 as an absent live, on every watch path: nothing says it exists.
      for (const p of [lives.get(FRANK, live.id), lives.manifest(FRANK, live.id)]) {
        expect(await refusal(p)).toEqual({ status: HttpStatus.NOT_FOUND, code: 'LIVE_NOT_FOUND' });
      }
      await expect(lives.listOpen(FRANK)).resolves.toEqual([]);
      await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ key: KEY });

      // A READ GRANT opens what an ENTITY broadcasts, never what a member does - as for a post
      // (WP7): FRANK named a reader of Saint-Etienne still cannot watch ALICE.
      await q(`INSERT INTO read_grants (user_id, campus, formation) VALUES ($1, ${SE}, NULL)`, [
        FRANK,
      ]);
      expect(await refusal(lives.get(FRANK, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      await expect(lives.listOpen(FRANK)).resolves.toEqual([]);

      // Ended but still held (the purge refused): the outsider gets the 404, never the 410.
      store.failPurge = true;
      await lives.end(ALICE, live.id);
      expect(await refusal(lives.get(FRANK, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      expect((await refusal(lives.get(BOB, live.id))).code).toBe('LIVE_ENDED');
    });

    it('AN ACCEPTED FOLLOWER WATCHES ACROSS SPACES (WP-F5): told, listed and let in - until a block or a removal', async () => {
      // FRANK shares no space with ALICE, and ALICE accepted him.
      await follow(FRANK);
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      expect((await pushed()).map((n) => n.recipientIds)).toEqual([[FRANK]]);
      await expect(lives.get(FRANK, live.id)).resolves.toMatchObject({ key: KEY });
      expect((await lives.listOpen(FRANK)).map((l) => l.id)).toEqual([live.id]);

      // A block, whichever side asks, closes it at once - the follow row left behind or not.
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, FRANK]);
      expect(await refusal(lives.get(FRANK, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      await expect(lives.listOpen(FRANK)).resolves.toEqual([]);
      await q(`DELETE FROM user_blocks`);
      await expect(lives.get(FRANK, live.id)).resolves.toMatchObject({ key: KEY });

      // ALICE removes him from her followers: the row goes, and so does the live.
      await q(`DELETE FROM user_follows WHERE "followerUserId" = $1`, [FRANK]);
      expect(await refusal(lives.get(FRANK, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      await expect(lives.listOpen(FRANK)).resolves.toEqual([]);
    });

    it("AN ASSOCIATION'S LIVE REACHES WHOM ITS RULES OR ITS MEMBERSHIP REACH, and a read grant watches without a push", async () => {
      await q(`INSERT INTO associations (id, name) VALUES ($1, 'BDE Gardanne')`, [ASSO]);
      await q(
        `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ISMIN', ${GA})`,
        [ASSO]
      );
      await q(`INSERT INTO association_members ("associationId", "userId") VALUES ($1, $2)`, [
        ASSO,
        DAVE,
      ]);
      await q(
        `INSERT INTO association_follows ("followerUserId", "associationId")
         VALUES ($1, $4), ($2, $4), ($3, $4)`,
        [BOB, DAVE, FRANK, ASSO]
      );
      // BOB is a NAMED reader of Gardanne: he may watch, and is never notified for it.
      await q(`INSERT INTO read_grants (user_id, campus, formation) VALUES ($1, ${GA}, NULL)`, [
        BOB,
      ]);
      mayActAs.add(`${ALICE}:${ASSO}`);
      const live = await lives.start(ALICE, { key: KEY, associationId: ASSO });
      await lives.ingest(ALICE, live.id, 0, segment(0));

      expect(await pushed()).toHaveLength(1);
      expect([...notices[0].recipientIds].sort()).toEqual([DAVE, FRANK]);
      for (const viewer of [DAVE, FRANK, BOB]) {
        await expect(lives.get(viewer, live.id)).resolves.toMatchObject({ key: KEY });
      }
      expect(await refusal(lives.get(CAROL, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      await expect(lives.listOpen(CAROL)).resolves.toEqual([]);
      await expect(lives.listOpen(FRANK)).resolves.toEqual([
        expect.objectContaining({ id: live.id }),
      ]);
    });

    it('REFUSES TO PUSH for a broadcaster with no name rather than title it with a user id', async () => {
      await follow(CAROL, BOB);
      const live = await start(BOB);
      await expect(lives.ingest(BOB, live.id, 0, segment(0))).resolves.toMatchObject({ index: 0 });
      expect(await pushed()).toEqual([]);
      // Claimed all the same: refused once, never retried.
      const [row] = await q(`SELECT "announcedAt" FROM lives WHERE id = $1`, [live.id]);
      expect(row.announcedAt).not.toBeNull();

      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/
      );
    });

    it('sends nothing while LIVE_ENABLED is off, and the segment is still taken', async () => {
      await follow(BOB);
      const live = await start();
      process.env.LIVE_ENABLED = 'false';
      await expect(lives.ingest(ALICE, live.id, 0, segment(0))).resolves.toMatchObject({
        index: 0,
      });
      expect(await pushed()).toEqual([]);
    });

    it('a live ended before its announcement is read is not announced, its row kept or not', async () => {
      await follow(BOB);
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.announcementsSettled();
      notices.length = 0;
      // Ended with its row KEPT - what a seated viewer or a replay due leaves behind the end.
      await q(`UPDATE lives SET "endedAt" = now(), "endReason" = 'broadcaster' WHERE id = $1`, [
        live.id,
      ]);
      await expect(
        announcer.announce(live.id, { broadcasterId: ALICE, associationId: null })
      ).resolves.toBeNull();
      expect(notices).toEqual([]);
    });

    it('a live ended and purged before its announcement is read is not announced, to nobody', async () => {
      await follow(BOB);
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.announcementsSettled();
      notices.length = 0;
      await lives.end(ALICE, live.id);
      // Too short for a replay: its end purged it, row included.
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      // The announcement as the background send runs it when the end wins: the claim it was handed
      // at segment 0, read against a row that is gone.
      await expect(
        announcer.announce(live.id, { broadcasterId: ALICE, associationId: null })
      ).resolves.toBeNull();
      expect(notices).toEqual([]);
    });

    it('a failing announcement never fails the segment, and is not retried', async () => {
      await follow(BOB);
      let attempts = 0;
      const broken = new LivesService(
        ds,
        store,
        { mayAct: async () => false } as unknown as AssociationsService,
        { isUserMuted: async () => false } as unknown as ModerationService,
        seats as unknown as LiveSeats,
        new LiveAnnouncer(ds, {
          resolveDisplayName: async () => 'Alice',
          pushNotice: async () => {
            attempts += 1;
            throw new Error('mute lookup down');
          },
        } as unknown as PostNotificationsService),
        notifications,
        feedCache,
        replayRetentionFor(ds)
      );
      const live = await broken.start(ALICE, { key: KEY });
      await expect(broken.ingest(ALICE, live.id, 0, segment(0))).resolves.toMatchObject({
        index: 0,
      });
      await expect(broken.ingest(ALICE, live.id, 1, segment(1))).resolves.toMatchObject({
        index: 1,
      });
      await broken.announcementsSettled();
      expect(attempts).toBe(1);

      takeLogged('warn', /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: mute lookup down$/);
    });

    it('SEGMENT 0 DOES NOT WAIT FOR ITS ANNOUNCEMENT: the answer comes while the push is still held', async () => {
      await follow(BOB);
      let release!: () => void;
      const gate = new Promise<void>((r) => (release = r));
      let entered!: () => void;
      const inside = new Promise<void>((r) => (entered = r));
      const held = new LivesService(
        ds,
        store,
        { mayAct: async () => false } as unknown as AssociationsService,
        { isUserMuted: async () => false } as unknown as ModerationService,
        seats as unknown as LiveSeats,
        new LiveAnnouncer(ds, {
          resolveDisplayName: async () => 'Alice',
          pushNotice: async (data: { recipientIds: string[] }) => {
            entered();
            await gate;
            return data.recipientIds.length;
          },
        } as unknown as PostNotificationsService),
        notifications,
        feedCache,
        replayRetentionFor(ds)
      );
      const live = await held.start(ALICE, { key: KEY });
      // Answered with the push still held inside `pushNotice`: nothing here waits for it.
      await expect(held.ingest(ALICE, live.id, 0, segment(0))).resolves.toMatchObject({
        index: 0,
      });
      await inside;
      release();
      await held.announcementsSettled();
    });

    it('reads the audience on its own: followers only, deduplicated, never the broadcaster', async () => {
      await follow(BOB);
      await follow(BOB);
      await follow(ALICE);
      const live = await start();
      expect(await q(liveAudienceSql(false), [ALICE, live.id])).toEqual([{ id: BOB }]);
    });

    it('stamps the lives that exist when the column is ADDED, so the deploy announces none of them', async () => {
      const fresh = `lives_it_mig_${Math.random().toString(36).slice(2, 10)}`;
      await admin.query(`CREATE SCHEMA ${fresh}`);
      try {
        await admin.query(`SET search_path TO ${fresh}`);
        await admin.query(MIGRATION);
        await admin.query(`INSERT INTO lives ("broadcasterId", "liveKey") VALUES ($1, $2)`, [
          ALICE,
          KEY,
        ]);
        await admin.query(ANNOUNCED_AT);
        await admin.query(ANNOUNCED_AT);
        const { rows } = await admin.query(
          `SELECT "announcedAt" = "startedAt" AS stamped FROM lives`
        );
        expect(rows).toEqual([{ stamped: true }]);
      } finally {
        await admin.query(`SET search_path TO public`);
        await admin.query(`DROP SCHEMA IF EXISTS ${fresh} CASCADE`);
      }
    });
  });

  describe('the reservation: no pooled connection held across the store (P2-1)', () => {
    it('A STALLED STORE DOES NOT BLOCK AN UNRELATED QUERY on the same pool, even a pool of ONE', async () => {
      const one = new DataSource({
        type: 'postgres',
        url: URL,
        entities: [...LIVE_ENTITIES, ContentReport],
        synchronize: false,
        extra: { options: `-c search_path=${schema}`, max: 1 },
      });
      await one.initialize();
      try {
        const onOne = new LivesService(
          one,
          store,
          { mayAct: async () => false } as unknown as AssociationsService,
          { isUserMuted: async () => false } as unknown as ModerationService,
          seats as unknown as LiveSeats,
          new LiveAnnouncer(one, notifications),
          notifications,
          feedCache,
          replayRetentionFor(one)
        );
        const live = await onOne.start(ALICE, { key: KEY });
        const hold = store.holdNextStore();
        const ingest = onOne.ingest(ALICE, live.id, 0, segment(0));
        await hold.entered;
        // The ONE connection is free while media-service is stalled: another route's query runs.
        await expect(one.query(`SELECT 1 AS ok`)).resolves.toEqual([{ ok: 1 }]);
        await expect(onOne.manifest(BOB, live.id)).resolves.toMatchObject({ nextIndex: 0 });
        hold.release();
        await expect(ingest).resolves.toMatchObject({ index: 0, nextIndex: 1 });
        // Segment 0 started an announcement on this pool: it settles before the pool goes.
        await onOne.announcementsSettled();
      } finally {
        await one.destroy();
      }
    });

    it('releases the index when the store fails: nothing pending, the same index accepted at once', async () => {
      const live = await start();
      store.failStore = true;
      expect((await refusal(lives.ingest(ALICE, live.id, 0, segment(0)))).code).toBe(
        'LIVE_STORE_UNAVAILABLE'
      );
      expect(
        await q(`SELECT "pendingName", "pendingAt", "nextIndex" FROM lives WHERE id = $1`, [
          live.id,
        ])
      ).toEqual([{ pendingName: null, pendingAt: null, nextIndex: 0 }]);
      store.failStore = false;
      await expect(lives.ingest(ALICE, live.id, 0, segment(0))).resolves.toMatchObject({
        nextIndex: 1,
      });

      takeLogged(
        'warn',
        /^\[LIVE\] segment 0 of [0-9a-f-]{36} not stored, reservation released: ECONNREFUSED store down$/
      );
    });

    it('refuses a second ingest of an index still storing, and takes over an ABANDONED reservation', async () => {
      const live = await start();
      const hold = store.holdNextStore();
      const first = lives.ingest(ALICE, live.id, 0, segment(0));
      await hold.entered;
      expect(await refusal(lives.ingest(ALICE, live.id, 0, segment(0)))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'LIVE_SEGMENT_IN_PROGRESS',
      });
      hold.release();
      await expect(first).resolves.toMatchObject({ nextIndex: 1 });

      // A reservation whose ingest died: older than the store's timeout, moved back by SQL.
      await q(
        `UPDATE lives SET "pendingName" = gen_random_uuid(), "pendingSha256" = repeat('0', 64),
                          "pendingAt" = now() - interval '10 minutes' WHERE id = $1`,
        [live.id]
      );
      await expect(lives.ingest(ALICE, live.id, 1, segment(1))).resolves.toMatchObject({
        nextIndex: 2,
      });

      takeLogged(
        'warn',
        /^\[LIVE\] segment 1 of [0-9a-f-]{36}: an abandoned reservation \([0-9a-f-]{36}\) is taken over$/
      );
    });

    it('a purge waits for a live reservation, and ignores an abandoned one', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await q(
        `UPDATE lives SET "endedAt" = now(), "endReason" = 'dropped', "pendingName" = gen_random_uuid(),
                          "pendingSha256" = repeat('0', 64), "pendingAt" = now() WHERE id = $1`,
        [live.id]
      );
      await expect(lives.purgeEnded(live.id)).resolves.toBe('kept');
      expect(store.countFor(live.id)).toBe(1);
      await q(`UPDATE lives SET "pendingAt" = now() - interval '10 minutes' WHERE id = $1`, [
        live.id,
      ]);
      await expect(lives.purgeEnded(live.id)).resolves.toBe('deleted');
      expect(store.countFor(live.id)).toBe(0);
    });

    it('never touches an OPEN live through the purge path: its segments stay', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await expect(lives.purgeEnded(live.id)).resolves.toBe('kept');
      expect(store.countFor(live.id)).toBe(1);

      takeLogged('warn', /^\[LIVE_GC\] [0-9a-f-]{36} is OPEN: the purge path refuses it$/);
    });

    it(`refuses an ingest beyond ${LIVE_INGEST_MAX_CONCURRENT} storing at once: 503 LIVE_INGEST_BUSY`, async () => {
      const broadcasters = Array.from({ length: LIVE_INGEST_MAX_CONCURRENT + 1 }, (_, i) =>
        String(i + 1)
          .repeat(64)
          .slice(0, 64)
      );
      const ids: string[] = [];
      for (const b of broadcasters) {
        ids.push((await lives.start(b, { key: KEY, acceptedRulesVersion: LIVE_RULES_VERSION })).id);
      }
      const gate = store.holdStores();
      const running = broadcasters
        .slice(0, LIVE_INGEST_MAX_CONCURRENT)
        .map((b, i) => lives.ingest(b, ids[i], 0, segment(0)));
      for (let i = 0; gate.entered() < LIVE_INGEST_MAX_CONCURRENT; i++) {
        if (i > 500) throw new Error('the ingests never reached the store');
        await new Promise((r) => setTimeout(r, 5));
      }
      expect(
        await refusal(
          lives.ingest(
            broadcasters[LIVE_INGEST_MAX_CONCURRENT],
            ids[LIVE_INGEST_MAX_CONCURRENT],
            0,
            segment(0)
          )
        )
      ).toEqual({ status: HttpStatus.SERVICE_UNAVAILABLE, code: 'LIVE_INGEST_BUSY' });
      gate.release();
      await Promise.all(running);
      await expect(
        lives.ingest(
          broadcasters[LIVE_INGEST_MAX_CONCURRENT],
          ids[LIVE_INGEST_MAX_CONCURRENT],
          0,
          segment(0)
        )
      ).resolves.toMatchObject({ nextIndex: 1 });

      takeLogged(
        'warn',
        /^\[LIVE\] segment 0 of [0-9a-f-]{36} refused: 4 ingests already storing$/
      );
      // The announcement runs in the background (WP-L7): its warning exists only once it has settled.
      await lives.announcementsSettled();
      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/,
        // FIVE lives, one first segment each: the refused fifth is retried and announced like the rest.
        LIVE_INGEST_MAX_CONCURRENT + 1
      );
    });
  });

  describe('the trim: a running live keeps only its newest window (owner, 2026-10-31)', () => {
    /** Ingests segments 0..count-1 of a live whose start is moved back so the rate guard allows them. */
    async function ingestMany(id: string, count: number, from = 0) {
      await q(`UPDATE lives SET "startedAt" = now() - interval '10 minutes' WHERE id = $1`, [id]);
      for (let i = from; i < count; i++) {
        await lives.ingest(ALICE, id, i, segment(i));
        // The trim runs after the answer: settled here so the next pass sees this one's work.
        await lives.trimsSettled();
      }
    }
    const rowCount = async (id: string) =>
      Number((await q(`SELECT count(*) AS n FROM live_segments WHERE "liveId" = $1`, [id]))[0].n);

    it('deletes the segments behind the window while the live is ON, in the store, the rows and storedBytes', async () => {
      const live = await startPlain();
      const total = LIVE_RETAINED_SEGMENTS + 7;
      await ingestMany(live.id, total);
      expect(store.countFor(live.id)).toBe(LIVE_RETAINED_SEGMENTS);
      expect(await rowCount(live.id)).toBe(LIVE_RETAINED_SEGMENTS);
      let kept = 0;
      for (let i = total - LIVE_RETAINED_SEGMENTS; i < total; i++) kept += segment(i).length;
      expect(await q(`SELECT "storedBytes" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { storedBytes: String(kept) },
      ]);
      expect(await q(`SELECT "endedAt" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { endedAt: null },
      ]);

      // No announcement of its own is logged here; settled so that none lands in the next test.
      await lives.announcementsSettled();
    });

    it('a viewer at the window edge still gets every segment its manifest names, and one fetched just before a trim', async () => {
      const live = await startPlain();
      await ingestMany(live.id, LIVE_RETAINED_SEGMENTS + 3);
      const manifest = await lives.manifest(CAROL, live.id);
      expect(manifest.segments).toHaveLength(LIVE_MANIFEST_WINDOW);
      for (const seg of manifest.segments) {
        expect(store.objects.has(`live/${live.id}/${seg.name}`)).toBe(true);
      }
      // The viewer holds this manifest while the broadcaster sends LIVE_MANIFEST_WINDOW more
      // segments (each one trims): the oldest segment it was told of is still in the store.
      const oldest = manifest.segments[0];
      await ingestMany(
        live.id,
        LIVE_RETAINED_SEGMENTS + 3 + LIVE_MANIFEST_WINDOW,
        LIVE_RETAINED_SEGMENTS + 3
      );
      expect(store.objects.has(`live/${live.id}/${oldest.name}`)).toBe(true);
    });

    it('converges after a failed or crashed pass: the rows stay until the store proved the delete', async () => {
      const live = await startPlain();
      store.failTrim = true;
      await ingestMany(live.id, LIVE_RETAINED_SEGMENTS + 5);
      // The ingests succeeded, nothing was trimmed, every row is still there.
      expect(await rowCount(live.id)).toBe(LIVE_RETAINED_SEGMENTS + 5);
      store.failTrim = false;
      store.refuseTrimDeletes = true;
      await lives.ingest(
        ALICE,
        live.id,
        LIVE_RETAINED_SEGMENTS + 5,
        segment(LIVE_RETAINED_SEGMENTS + 5)
      );
      await lives.trimsSettled();
      expect(await rowCount(live.id)).toBe(LIVE_RETAINED_SEGMENTS + 6);
      store.refuseTrimDeletes = false;
      // A crash AFTER the store deleted and BEFORE the rows did: objects gone, rows kept.
      for (const key of [...store.objects.keys()].slice(0, 3)) store.objects.delete(key);
      await lives.ingest(
        ALICE,
        live.id,
        LIVE_RETAINED_SEGMENTS + 6,
        segment(LIVE_RETAINED_SEGMENTS + 6)
      );
      await lives.trimsSettled();
      expect(await rowCount(live.id)).toBe(LIVE_RETAINED_SEGMENTS);
      expect(store.countFor(live.id)).toBe(LIVE_RETAINED_SEGMENTS);

      takeLogged(
        'warn',
        /^\[LIVE_TRIM\] [0-9a-f-]{36}: the trim failed, asked again by the next segment: ECONNREFUSED store down$/,
        5
      );
      takeLogged(
        'warn',
        /^\[LIVE_TRIM\] [0-9a-f-]{36}: the store refused 6 of 6 segment\(s\) - asked again by the next segment$/
      );
    });

    it('the end still purges everything, trimmed or not, and the row goes', async () => {
      const live = await startPlain();
      await ingestMany(live.id, LIVE_RETAINED_SEGMENTS + 4);
      await lives.end(ALICE, live.id);
      await sweeper.sweepOnce();
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT id FROM lives WHERE id = $1`, [live.id])).toEqual([]);
    });
  });

  describe('what one broadcaster may store (P2-2)', () => {
    it('has NO total byte budget (owner, 2026-10-31): storedBytes counts what is held and refuses nothing', async () => {
      const live = await start();
      await q(`UPDATE lives SET "storedBytes" = $2 WHERE id = $1`, [live.id, 5_000_000_000]);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      expect(await q(`SELECT "storedBytes" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { storedBytes: String(5_000_000_000 + segment(0).length) },
      ]);
    });

    it("counts the segments against the live's age: past the burst, 429 until the live is older", async () => {
      const live = await start();
      const allowed = LIVE_SEGMENT_BURST - 10;
      for (let i = 0; i < allowed; i++) await lives.ingest(ALICE, live.id, i, segment(i));
      // The live's age is read from the database clock; a start moved AHEAD of now() by SQL takes
      // ten segments off the allowance. It is moved AFTER the ingests, right before the call it
      // decides: moved first, the ingests themselves spent those ten seconds on a loaded runner
      // (a full local suite, 2026-10-27) and the refusal never came.
      await q(`UPDATE lives SET "startedAt" = now() + interval '10 seconds' WHERE id = $1`, [
        live.id,
      ]);
      expect(await refusal(lives.ingest(ALICE, live.id, allowed, segment(allowed)))).toEqual({
        status: HttpStatus.TOO_MANY_REQUESTS,
        code: 'LIVE_SEGMENT_TOO_FAST',
      });
      // A live 30 s old may hold burst + 30 segments.
      await q(`UPDATE lives SET "startedAt" = now() - interval '30 seconds' WHERE id = $1`, [
        live.id,
      ]);
      await expect(lives.ingest(ALICE, live.id, allowed, segment(allowed))).resolves.toMatchObject({
        nextIndex: allowed + 1,
      });

      takeLogged(
        'warn',
        /^\[LIVE\] segment 5 of [0-9a-f-]{36} refused: faster than the live's age allows \(5\)$/
      );
    });

    it(`refuses a ${LIVE_STARTS_PER_HOUR + 1}th start in the hour, and forgets a start after it`, async () => {
      for (let i = 0; i < LIVE_STARTS_PER_HOUR; i++) {
        const live = await start(CAROL);
        await lives.end(CAROL, live.id);
      }
      expect(await refusal(start(CAROL))).toEqual({
        status: HttpStatus.TOO_MANY_REQUESTS,
        code: 'LIVE_START_RATE',
      });
      // Another account is not counted with it.
      await expect(start(BOB)).resolves.toBeDefined();
      await q(`UPDATE live_starts SET "startedAt" = now() - interval '61 minutes'`);
      await sweeper.sweepOnce();
      expect(await q(`SELECT 1 FROM live_starts WHERE "broadcasterId" = $1`, [CAROL])).toEqual([]);
      await expect(start(CAROL)).resolves.toBeDefined();

      takeLogged('warn', /^\[LIVE\] start refused: [0-9a-f]{6,8} started 6 lives in the hour$/);
    });
  });

  describe('the orphan reaper', () => {
    it('empties a segment folder with NO live row behind it, and leaves every live with a row alone', async () => {
      const kept = await start(ALICE);
      await lives.ingest(ALICE, kept.id, 0, segment(0));
      const orphan = '99999999-9999-4999-8999-999999999999';
      // A store that outlived its timeout and landed after its live's purge: a folder, no row.
      store.objects.set(
        `live/${orphan}/${'0'.repeat(8)}-0000-4000-8000-${'0'.repeat(12)}`,
        segment(9)
      );
      const report = await sweeper.sweepOnce();
      expect(report.orphans).toBe(1);
      expect(store.countFor(orphan)).toBe(0);
      expect(store.countFor(kept.id)).toBe(1);
      // Nothing left to reap.
      expect((await sweeper.sweepOnce()).orphans).toBe(0);

      takeLogged(
        'warn',
        /^\[LIVE_GC\] [0-9a-f-]{36}: a segment folder with no live row - reaping it$/
      );
    });

    it('answers a repeated end after the purge with 404, as the contract says', async () => {
      const live = await start();
      await lives.end(ALICE, live.id);
      expect(await refusal(lives.end(ALICE, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
    });
  });

  describe('the sweep (Q5, Q10)', () => {
    it('ends a live whose broadcaster went silent past the window, and deletes it', async () => {
      const silent = await startPlain(ALICE);
      const talking = await startPlain(BOB);
      await lives.ingest(ALICE, silent.id, 0, segment(0));
      await lives.ingest(BOB, talking.id, 0, segment(0));
      await q(
        `UPDATE lives SET "lastSegmentAt" = now() - interval '2 minutes',
                          "startedAt" = now() - interval '3 minutes' WHERE id = $1`,
        [silent.id]
      );
      const report = await sweeper.sweepOnce();
      expect(report).toEqual({
        ended: 1,
        deleted: 1,
        kept: 0,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });
      expect(store.countFor(silent.id)).toBe(0);
      await expect(lives.get(CAROL, talking.id)).resolves.toBeDefined();
      expect(store.countFor(talking.id)).toBe(1);

      // The announcement runs in the background (WP-L7): its warning exists only once it has settled.
      await lives.announcementsSettled();
      takeLogged(
        'warn',
        /^\[LIVE_ANNOUNCE\] [0-9a-f-]{36} NOT announced: broadcaster [0-9a-f]{6,8} has no display name$/
      );
    });

    it('ends a live that never sent a segment within the window of its start', async () => {
      const live = await start();
      await q(`UPDATE lives SET "startedAt" = now() - interval '2 minutes' WHERE id = $1`, [
        live.id,
      ]);
      expect(await sweeper.sweepOnce()).toEqual({
        ended: 1,
        deleted: 1,
        kept: 0,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });
    });

    it('has NO longest duration (owner, 2026-10-31): a live many hours old, still sending, is neither ended by the sweep nor refused', async () => {
      const live = await start(ALICE);
      await q(
        `UPDATE lives SET "startedAt" = now() - interval '14 hours', "lastSegmentAt" = now() WHERE id = $1`,
        [live.id]
      );
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ ended: 0 });
      await expect(lives.ingest(ALICE, live.id, 0, segment(0))).resolves.toMatchObject({
        nextIndex: 1,
      });
      expect(await q(`SELECT "endedAt" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { endedAt: null },
      ]);
    });

    it('EVERYTHING IS GONE AFTER THE SWEEP: a purge refused at the end is finished by the next run', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.removeViewer(ALICE, live.id, BOB);
      store.failPurge = true;
      await lives.end(ALICE, live.id);
      expect(await sweeper.sweepOnce()).toEqual({
        ended: 0,
        deleted: 0,
        kept: 1,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });
      expect(store.countFor(live.id)).toBe(1);

      store.failPurge = false;
      expect(await sweeper.sweepOnce()).toEqual({
        ended: 0,
        deleted: 1,
        kept: 0,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });
      expect(store.objects.size).toBe(0);
      for (const table of ['lives', 'live_segments', 'live_removed_viewers']) {
        expect(await q(`SELECT 1 FROM ${table}`)).toEqual([]);
      }
      // And a second run finds nothing to do.
      expect(await sweeper.sweepOnce()).toEqual({
        ended: 0,
        deleted: 0,
        kept: 0,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/
      );
      takeLogged(
        'warn',
        /^\[LIVE_GC\] [0-9a-f-]{36} kept for the next run: ECONNREFUSED store down$/
      );
    });

    it('keeps the row while the store still lists a segment, even when the call itself answered', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      store.refuseDeletes = true;
      await lives.end(ALICE, live.id);
      expect(await sweeper.sweepOnce()).toEqual({
        ended: 0,
        deleted: 0,
        kept: 1,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });
      expect(await q(`SELECT "endReason" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { endReason: 'broadcaster' },
      ]);
      store.refuseDeletes = false;
      expect(await sweeper.sweepOnce()).toEqual({
        ended: 0,
        deleted: 1,
        kept: 0,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });

      takeLogged('warn', /^\[LIVE_GC\] [0-9a-f-]{36} kept: deleted=0 failed=1 remaining=1$/, 2);
    });

    it('never ends an open live through the purge path, whatever id reaches it', async () => {
      const live = await start();
      await lives.purgeEnded(live.id);
      await expect(lives.get(BOB, live.id)).resolves.toBeDefined();

      takeLogged('warn', /^\[LIVE_GC\] [0-9a-f-]{36} is OPEN: the purge path refuses it$/);
    });
  });

  describe('moderation (WP-L8): a report, a staff cut, the first-live rules', () => {
    const MOD = '9'.repeat(64);

    it('a CUT of a live ALREADY ENDED purges at once: its seated viewers are not waited for, though it keeps the reason "broadcaster"', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.get(BOB, live.id);
      await lives.end(ALICE, live.id);
      expect(store.countFor(live.id)).toBe(1); // drained: BOB is seated
      await expect(lives.cut(MOD, live.id, { reason: 'spam' })).resolves.toMatchObject({
        endReason: 'broadcaster',
      });
      expect(store.countFor(live.id)).toBe(0);
      expect(seats.held.size).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
    });
    const reports = () =>
      new ModerationService(
        ds.getRepository(ContentReport),
        {} as Repository<UserModeration>,
        {} as never
      );
    const report = (reporterId: string, liveId: string) =>
      reports().createReport({
        reporterId,
        contentType: 'live',
        contentId: liveId,
        reason: 'spam',
      });
    /** The whole body of a refusal - `endReason` is what a screen branches on. */
    const body = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        const err = e as { getStatus: () => number; getResponse: () => Record<string, unknown> };
        return { status: err.getStatus(), ...err.getResponse() };
      }
      throw new Error('expected a refusal, got an answer');
    };
    const CUT = { status: HttpStatus.GONE, code: 'LIVE_ENDED', endReason: 'cut' };

    it('a viewer REPORTS a live through content_reports; once each; staff read its state', async () => {
      await q(`UPDATE users SET "displayName" = 'Alice' WHERE id = $1`, [ALICE]);
      const live = await start();
      // The broadcaster comes from the live row: no client names who a report is about.
      await expect(
        reports().createReport({
          reporterId: BOB,
          contentType: 'live',
          contentId: live.id.toUpperCase(),
          reason: 'harassment',
        })
      ).resolves.toMatchObject({ contentId: live.id, reportedUserId: ALICE, status: 'pending' });
      expect(await refusal(report(BOB, live.id))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'ALREADY_REPORTED',
      });
      // Not in its audience (no shared space), or a block: the live API's own 404.
      expect(await refusal(report(FRANK, live.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, DAVE]);
      expect((await refusal(report(DAVE, live.id))).code).toBe('LIVE_NOT_FOUND');

      const [row] = await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true });
      expect(row).toMatchObject({
        contentType: 'live',
        contentPreview: 'Alice',
        live: { state: 'open', broadcasterId: ALICE, broadcasterName: 'Alice', broadcasterCuts: 0 },
      });
    });

    it('A CUT ends the live for everyone: 410 with endReason cut, no segment, no seat, no listing', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.get(BOB, live.id);
      expect(seats.held.size).toBe(1);
      await report(BOB, live.id);
      await report(CAROL, live.id);

      const cut = await lives.cut(MOD, live.id, { reason: 'harassment', details: 'note' });
      expect(cut).toMatchObject({
        liveId: live.id,
        broadcasterId: ALICE,
        reason: 'harassment',
        endReason: 'cut',
        newlyCut: true,
        priorCuts: 0,
      });
      // ONE journal row, in the cut's transaction, naming the moderator and the place (decision 13);
      // a repeat cut is no new act and writes none.
      const journaled = () =>
        q(
          `SELECT act, "actedAs", "actorId", "placeAuthorId" FROM moderation_journal
            WHERE "targetKind" = 'live' AND "targetId" = $1`,
          [live.id]
        );
      expect(await journaled()).toEqual([
        { act: 'live_cut', actedAs: 'moderator', actorId: MOD, placeAuthorId: ALICE },
      ]);
      await lives.cut(MOD, live.id, { reason: 'harassment' });
      expect(await journaled()).toHaveLength(1);
      // ...and one review per report the cut closed (BOB's and CAROL's), as staff closing by hand.
      expect(
        await q(
          `SELECT count(*)::int AS n FROM moderation_journal
            WHERE act = 'report_reviewed' AND "actorId" = $1 AND "placeAuthorId" = $2`,
          [MOD, ALICE]
        )
      ).toEqual([{ n: 2 }]);

      // Purged at once: the segments, the row and every seat.
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(seats.held.size).toBe(0);
      // ...and still told apart from an ordinary end, by the cut row, to whom the live was visible.
      expect(await body(lives.get(BOB, live.id))).toMatchObject(CUT);
      expect(await body(lives.manifest(CAROL, live.id))).toMatchObject(CUT);
      expect(await body(lives.ingest(ALICE, live.id, 1, segment(1)))).toMatchObject(CUT);
      await expect(lives.end(ALICE, live.id)).resolves.toMatchObject({ endReason: 'cut' });
      await expect(lives.listOpen(BOB)).resolves.toEqual([]);
      // Nobody else learns the live existed: outside its audience, a block, another member's write.
      expect((await refusal(lives.get(FRANK, live.id))).code).toBe('LIVE_NOT_FOUND');
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [DAVE, ALICE]);
      expect((await refusal(lives.get(DAVE, live.id))).code).toBe('LIVE_NOT_FOUND');
      expect((await refusal(lives.ingest(BOB, live.id, 0, segment(0)))).code).toBe(
        'LIVE_NOT_FOUND'
      );
      expect((await refusal(lives.end(BOB, live.id))).code).toBe('LIVE_NOT_FOUND');

      // The reports it answered carry the moderator; the broadcaster has a bell row, no push.
      const handled = await q(
        `SELECT status, "reviewedBy" FROM content_reports WHERE "contentId" = $1`,
        [live.id]
      );
      expect(handled).toEqual([
        { status: 'reviewed', reviewedBy: MOD },
        { status: 'reviewed', reviewedBy: MOD },
      ]);
      expect(bell).toEqual([
        {
          recipientId: ALICE,
          type: 'live_cut',
          postId: live.id,
          actorId: '',
          actorName: '',
          text: 'harassment',
          // Pushed (WP-L8b), and its tap opens the notifications list: the live has no page left.
          pushData: { target: 'notifications' },
        },
      ]);
      const [listed] = await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true });
      expect(listed.live).toMatchObject({
        state: 'cut',
        cutReason: 'harassment',
        broadcasterCuts: 1,
      });

      // Idempotent: the first cut is answered again, nothing is written twice.
      await expect(lives.cut(MOD, live.id, { reason: 'spam' })).resolves.toMatchObject({
        reason: 'harassment',
        newlyCut: false,
      });
      expect(bell).toHaveLength(1);
    });

    it('answers 410 cut FROM THE ROW while a refused purge keeps it, and counts the strikes', async () => {
      store.failPurge = true;
      const first = await start();
      await lives.cut(MOD, first.id, { reason: 'spam' });
      expect(await body(lives.get(BOB, first.id))).toMatchObject(CUT);
      await expect(lives.listOpen(BOB)).resolves.toEqual([]);
      store.failPurge = false;
      // A NEW live of the same broadcaster is not blocked by the cut - only counted.
      const second = await start();
      await expect(lives.cut(MOD, second.id, { reason: 'other' })).resolves.toMatchObject({
        priorCuts: 1,
      });

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge after a cut failed, the sweep retries: ECONNREFUSED store down$/
      );
    });

    it('a cut of a live ENDED BY ITS BROADCASTER records the decision and rewrites nothing - ONE answer before and after the purge, no notice', async () => {
      store.failPurge = true;
      const live = await start();
      const ended = await lives.end(ALICE, live.id);
      const ENDED = {
        status: HttpStatus.GONE,
        code: 'LIVE_ENDED',
        endReason: 'broadcaster',
        endedAt: ended.endedAt,
      };
      await expect(lives.cut(MOD, live.id, { reason: 'spam' })).resolves.toMatchObject({
        endReason: 'broadcaster',
        newlyCut: true,
      });
      expect(
        await q(`SELECT "liveEndReason", "liveEndedAt" FROM live_cuts WHERE "liveId" = $1`, [
          live.id,
        ])
      ).toEqual([{ liveEndReason: 'broadcaster', liveEndedAt: ended.endedAt }]);
      // The broadcaster ended it themselves: they are not told moderators stopped it.
      expect(bell).toEqual([]);

      // The broadcaster's retried end: ONE answer, the replay verdict included - false, written by
      // the cut on the kept row and answered from the cut row once the row is gone.
      const ANSWER = {
        id: live.id,
        endedAt: ended.endedAt,
        endReason: 'broadcaster',
        keepsReplay: false,
      };
      // BEFORE the purge (the row is kept by the refused purge)...
      expect(await body(lives.get(BOB, live.id))).toEqual(ENDED);
      expect(await body(lives.ingest(ALICE, live.id, 1, segment(1)))).toEqual(ENDED);
      await expect(lives.end(ALICE, live.id)).resolves.toEqual(ANSWER);
      // ...and AFTER it, from the cut row: the same answer.
      store.failPurge = false;
      await sweeper.sweepOnce();
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(await body(lives.get(BOB, live.id))).toEqual(ENDED);
      expect(await body(lives.manifest(CAROL, live.id))).toEqual(ENDED);
      expect(await body(lives.ingest(ALICE, live.id, 1, segment(1)))).toEqual(ENDED);
      await expect(lives.end(ALICE, live.id)).resolves.toEqual(ANSWER);
      await expect(lives.cut(MOD, live.id, { reason: 'other' })).resolves.toMatchObject({
        endReason: 'broadcaster',
        newlyCut: false,
      });

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/,
        2
      );
      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge after a cut failed, the sweep retries: ECONNREFUSED store down$/
      );
    });

    it("a cut that ENDS the live answers cut before and after the purge, with the cut's own time", async () => {
      store.failPurge = true;
      const live = await start();
      const cut = await lives.cut(MOD, live.id, { reason: 'spam' });
      const before = await body(lives.get(BOB, live.id));
      store.failPurge = false;
      await sweeper.sweepOnce();
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      const after = await body(lives.get(BOB, live.id));
      expect(after).toEqual(before);
      expect(after).toEqual({ ...CUT, endedAt: cut.cutAt });

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge after a cut failed, the sweep retries: ECONNREFUSED store down$/
      );
    });

    it('refuses a cut with no reason code, an oversized note, or no live: every refusal typed', async () => {
      const live = await start();
      expect(await refusal(lives.cut(MOD, live.id, {}))).toEqual({
        status: HttpStatus.BAD_REQUEST,
        code: 'LIVE_CUT_REASON_INVALID',
      });
      expect((await refusal(lives.cut(MOD, live.id, { reason: 'Spam' }))).code).toBe(
        'LIVE_CUT_REASON_INVALID'
      );
      expect(
        (await refusal(lives.cut(MOD, live.id, { reason: 'spam', details: 'x'.repeat(501) }))).code
      ).toBe('LIVE_CUT_DETAILS_INVALID');
      expect(
        await refusal(lives.cut(MOD, '33333333-3333-4333-8333-333333333333', { reason: 'spam' }))
      ).toEqual({ status: HttpStatus.NOT_FOUND, code: 'LIVE_NOT_FOUND' });
      // Nothing of a refused cut is left behind: the live is still on air.
      await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ id: live.id });
    });

    it('RACE: a cut during a stalled segment store answers at once; the segment gets 410 cut; nothing outlives the purge', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      const hold = store.holdNextStore();
      const ingest = body(lives.ingest(ALICE, live.id, 1, segment(1)));
      await hold.entered;

      await expect(lives.cut(MOD, live.id, { reason: 'spam' })).resolves.toMatchObject({
        endReason: 'cut',
      });
      // The purge waited for the reservation: the row is kept, ended by the cut.
      expect(await q(`SELECT "endReason" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { endReason: 'cut' },
      ]);
      hold.release();
      expect(await ingest).toMatchObject(CUT);
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
    });

    it('RACE: a cut, a segment and a viewer join at once - whatever wins, nothing is served after the cut', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      const [cut, put, join] = await Promise.allSettled([
        lives.cut(MOD, live.id, { reason: 'inappropriate' }),
        lives.ingest(ALICE, live.id, 1, segment(1)),
        lives.get(BOB, live.id),
      ]);
      expect(cut.status).toBe('fulfilled');
      // Each of the two either ran BEFORE the cut (an answer) or after it (the cut's 410) - never
      // another refusal, and never a segment taken after the cut.
      const refused = [put, join].filter((o) => o.status === 'rejected');
      const bodies = await Promise.all(
        refused.map((o) => body(Promise.reject((o as PromiseRejectedResult).reason)))
      );
      expect(bodies).toEqual(bodies.map(() => expect.objectContaining(CUT)));
      await sweeper.sweepOnce();
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(await body(lives.get(BOB, live.id))).toMatchObject(CUT);
      expect(await body(lives.ingest(ALICE, live.id, 2, segment(2)))).toMatchObject(CUT);
    });

    it('keeps a cut until its expiresAt (90 days from the cut by default, owner 2026-10-20), then the sweep deletes it', async () => {
      const live = await start();
      await lives.cut(MOD, live.id, { reason: 'spam' });
      await q(`UPDATE live_cuts SET "expiresAt" = now() + interval '1 hour'`);
      await sweeper.sweepOnce();
      expect(await q(`SELECT 1 FROM live_cuts`)).toHaveLength(1);
      await q(`UPDATE live_cuts SET "expiresAt" = now()`);
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ cutsPruned: 1 });
      expect(await q(`SELECT 1 FROM live_cuts`)).toEqual([]);
    });

    it('a throw in the start prune does not skip the cut prune', async () => {
      const live = await start();
      await lives.cut(MOD, live.id, { reason: 'spam' });
      await q(`UPDATE live_cuts SET "expiresAt" = now()`);
      const spy = jest.spyOn(lives, 'pruneStarts').mockRejectedValueOnce(new Error('boom'));
      try {
        await expect(sweeper.sweepOnce()).resolves.toMatchObject({ cutsPruned: 1 });
      } finally {
        spy.mockRestore();
      }
      // The skipped prune is SAID, with its cause, and the cut prune ran regardless.
      takeLogged('warn', '[LIVE_GC] start prune skipped this run: Error: boom');
      expect(await q(`SELECT 1 FROM live_cuts`)).toEqual([]);
    });

    it('REFUSES A START until the first-live rules are accepted, and records the acceptance', async () => {
      await q(`DELETE FROM live_rules_acceptances WHERE "userId" = $1`, [ALICE]);
      await expect(lives.rulesStatus(ALICE)).resolves.toEqual({
        version: LIVE_RULES_VERSION,
        acceptedVersion: null,
        acceptedAt: null,
      });
      for (const accepted of [
        undefined,
        null,
        0,
        LIVE_RULES_VERSION + 1,
        String(LIVE_RULES_VERSION),
      ]) {
        expect(
          await body(lives.start(ALICE, { key: KEY, acceptedRulesVersion: accepted }))
        ).toEqual({
          status: HttpStatus.FORBIDDEN,
          code: 'LIVE_RULES_NOT_ACCEPTED',
          rulesVersion: LIVE_RULES_VERSION,
        });
      }
      expect(await q(`SELECT 1 FROM lives`)).toEqual([]);

      const live = await lives.start(ALICE, { key: KEY, acceptedRulesVersion: LIVE_RULES_VERSION });
      expect(live.broadcasterId).toBe(ALICE);
      expect(await lives.rulesStatus(ALICE)).toMatchObject({ acceptedVersion: LIVE_RULES_VERSION });
      // Recorded once: the next start needs no field.
      await lives.end(ALICE, live.id);
      await expect(lives.start(ALICE, { key: KEY })).resolves.toBeDefined();
    });

    it('a muted member is refused a start before anything is recorded (the posting rule)', async () => {
      await q(`DELETE FROM live_rules_acceptances WHERE "userId" = $1`, [BOB]);
      muted.add(BOB);
      expect(
        (await refusal(lives.start(BOB, { key: KEY, acceptedRulesVersion: LIVE_RULES_VERSION })))
          .code
      ).toBe('LIVE_MUTED');
      expect(await q(`SELECT 1 FROM live_rules_acceptances WHERE "userId" = $1`, [BOB])).toEqual(
        []
      );
    });

    it('the CHECK takes cut and still refuses an unknown end reason', async () => {
      const live = await start();
      await expect(
        q(`UPDATE lives SET "endedAt" = now(), "endReason" = 'bogus' WHERE id = $1`, [live.id])
      ).rejects.toThrow(/lives_end_reason/);
    });
  });

  describe('a deleted account (LIVES_ERASURE_STATEMENTS)', () => {
    const erase = (userId: string) =>
      ds.transaction((m) =>
        runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          userId
        )
      );

    it('an ERASURE during the drain of an ordinary end purges at once: the seated viewers are not waited for', async () => {
      const live = await start(ALICE);
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.get(BOB, live.id);
      await lives.end(ALICE, live.id);
      expect(store.countFor(live.id)).toBe(1); // drained: BOB is seated
      await erase(ALICE);
      // The erasure keeps the reason it found ('broadcaster'); the tombstone is what the purge reads.
      expect(await q(`SELECT "endReason" FROM lives WHERE id = $1`, [live.id])).toEqual([
        { endReason: 'broadcaster' },
      ]);
      expect((await sweeper.sweepOnce()).deleted).toBe(1);
      expect(store.countFor(live.id)).toBe(0);
      expect(seats.held.size).toBe(0);
    });

    it("ends and anonymises the broadcaster's live, which the sweep then deletes", async () => {
      const own = await start(ALICE);
      const other = await start(CAROL);
      await lives.ingest(ALICE, own.id, 0, segment(0));
      await lives.removeViewer(CAROL, other.id, ALICE);

      await erase(ALICE);
      const [row] = await q(
        `SELECT "broadcasterId", "endReason", "endedAt" FROM lives WHERE id = $1`,
        [own.id]
      );
      expect(row).toMatchObject({ broadcasterId: DELETED_ACCOUNT, endReason: 'erased' });
      expect(row.endedAt).not.toBeNull();
      expect(await q(`SELECT 1 FROM live_removed_viewers WHERE "viewerId" = $1`, [ALICE])).toEqual(
        []
      );
      // Idempotent: a second run changes nothing.
      await erase(ALICE);
      expect(await sweeper.sweepOnce()).toEqual({
        ended: 0,
        deleted: 1,
        kept: 0,
        replays: 0,
        capEvicted: 0,
        orphans: 0,
        cutsPruned: 0,
        chatLinesErased: 0,
        keysSealed: 0,
        keysUnsealed: 0,
      });
      expect(store.countFor(own.id)).toBe(0);
      await expect(lives.get(BOB, other.id)).resolves.toBeDefined();
    });

    it('deletes the cuts OF the account and its rules acceptance; a cut it MADE keeps the decision', async () => {
      const MOD = '9'.repeat(64);
      const own = await start(ALICE);
      await lives.cut(MOD, own.id, { reason: 'spam' });
      const other = await start(CAROL);
      await lives.cut(ALICE, other.id, { reason: 'other' });

      await erase(ALICE);
      expect(await q(`SELECT "liveId", "reviewerId" FROM live_cuts ORDER BY "cutAt"`)).toEqual([
        { liveId: other.id, reviewerId: DELETED_ACCOUNT },
      ]);
      expect(await q(`SELECT 1 FROM live_rules_acceptances WHERE "userId" = $1`, [ALICE])).toEqual(
        []
      );
      // Idempotent.
      await expect(erase(ALICE)).resolves.toEqual({});
    });

    it("REFUSES TO CUT an erased broadcaster's live: typed, and no cut pools the erased as one offender", async () => {
      const MOD = '9'.repeat(64);
      store.failPurge = true;
      const first = await start(ALICE);
      const second = await start(CAROL);
      await erase(ALICE);
      await erase(CAROL);
      for (const live of [first, second]) {
        const refused = await lives.cut(MOD, live.id, { reason: 'spam' }).then(
          () => null,
          (e: { getStatus: () => number; getResponse: () => object }) => ({
            status: e.getStatus(),
            ...e.getResponse(),
          })
        );
        expect(refused).toMatchObject({
          status: HttpStatus.GONE,
          code: 'LIVE_ENDED',
          endReason: 'erased',
        });
      }
      expect(await q(`SELECT 1 FROM live_cuts`)).toEqual([]);
      expect(bell).toEqual([]);
      // Once purged, nothing is left to cut.
      store.failPurge = false;
      await sweeper.sweepOnce();
      expect((await refusal(lives.cut(MOD, first.id, { reason: 'spam' }))).code).toBe(
        'LIVE_NOT_FOUND'
      );
    });
  });

  describe('the live chat and floating reactions (WP-L6, migration 098)', () => {
    let chat: LiveChatService;
    beforeEach(() => {
      chat = new LiveChatService(
        ds,
        {
          isUserMuted: async (userId: string) => muted.has(userId),
        } as unknown as ModerationService,
        lives,
        notifications
      );
    });

    /** A sealed message as the server sees it: opaque bytes, base64 - the text never reaches it. */
    const sealed = (text: string) =>
      Buffer.from(`iv+ciphertext+tag of ${text}`.padEnd(40)).toString('base64');
    let n = 0;
    const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    /** As the controller does it: the watch rule, then the chat. */
    const say = async (who: string, liveId: string, text: string, clientId = uuid()) => {
      await lives.mayWatch(who, liveId);
      return chat.post(who, liveId, { clientId, sealed: sealed(text) });
    };
    const tap = async (
      who: string,
      liveId: string,
      counts: Record<string, number>,
      burstId = uuid()
    ) => {
      await lives.mayWatch(who, liveId);
      return chat.react(who, liveId, { burstId, counts });
    };
    /** Moves an author's rows back by SQL, relative to the database clock: no wall clock asserted. */
    const age = (table: string, column: string, who: string, ms: number) =>
      q(
        `UPDATE ${table} SET "createdAt" = "createdAt" - $2 * interval '1 millisecond' WHERE "${column}" = $1`,
        [who, ms]
      );

    describe('mentions in the chat (owner, 2026-11-09, migration 154)', () => {
      // A name for every author: the outer stub names ALICE only (an announcement test needs it so).
      beforeEach(() => {
        chat = new LiveChatService(
          ds,
          { isUserMuted: async () => false } as unknown as ModerationService,
          lives,
          {
            resolveDisplayName: async (id: string) => 'Name of ' + id.slice(0, 1),
            pushNotice: (data: Parameters<PostNotificationsService['pushNotice']>[0]) =>
              notifications.pushNotice(data),
          } as unknown as PostNotificationsService
        );
      });
      /** As the controller does it, with the candidates a client declares. */
      const sayTo = async (who: string, liveId: string, mentions: string[], clientId = uuid()) => {
        await lives.mayChat(who, liveId);
        const posted = await chat.post(who, liveId, { clientId, sealed: sealed('hi'), mentions });
        // The fan-out is detached from the answer: wait for it to SETTLE before reading the notices.
        await chat.mentionFanoutsSettled();
        return posted;
      };

      it("answers a line before telling anyone: the send's answer never depends on who was reached", async () => {
        const live = await start();
        // The push is held open: a line that addresses somebody must answer all the same.
        let release!: () => void;
        const held = new Promise<void>((resolve) => (release = resolve));
        const pushes: string[][] = [];
        chat = new LiveChatService(
          ds,
          { isUserMuted: async () => false } as unknown as ModerationService,
          lives,
          {
            resolveDisplayName: async () => 'Bob',
            pushNotice: async (data: { recipientIds: string[] }) => {
              await held;
              pushes.push(data.recipientIds);
              return data.recipientIds.length;
            },
          } as unknown as PostNotificationsService
        );
        try {
          await lives.mayChat(BOB, live.id);
          const told = await chat.post(BOB, live.id, {
            clientId: uuid(),
            sealed: sealed('hi'),
            mentions: [CAROL],
          });
          const toldNobody = await chat.post(BOB, live.id, {
            clientId: uuid(),
            sealed: sealed('hi'),
            mentions: [FRANK],
          });
          // Both answered while the push of the first is still held: same shape, nothing waited.
          expect(pushes).toEqual([]);
          expect(Object.keys(told).sort()).toEqual(Object.keys(toldNobody).sort());
        } finally {
          release();
          await chat.mentionFanoutsSettled();
        }
        expect(pushes).toEqual([[CAROL]]);
      });
      const mentionNotices = () => notices.filter((n) => n.type === 'live_mention');

      it('tells ONE person per mention, once - a retried send tells nobody twice', async () => {
        const live = await start();
        const clientId = uuid();
        await sayTo(BOB, live.id, [CAROL, DAVE], clientId);
        await sayTo(BOB, live.id, [CAROL, DAVE], clientId);
        expect(mentionNotices()).toHaveLength(1);
        expect([...mentionNotices()[0].recipientIds].sort((a, b) => a.localeCompare(b))).toEqual([
          CAROL,
          DAVE,
        ]);
        expect(mentionNotices()[0]).toMatchObject({
          actorId: BOB,
          pushData: expect.objectContaining({ liveId: live.id }),
        });
        const [row] = await q(
          'SELECT "mentionedUserIds" FROM live_chat_messages WHERE "liveId" = $1',
          [live.id]
        );
        expect(
          [...row.mentionedUserIds].sort((a: string, b: string) => a.localeCompare(b))
        ).toEqual([CAROL, DAVE]);
      });

      it('tells nobody who cannot see the live, or the author, and a line with none tells nobody', async () => {
        const live = await start();
        // FRANK shares no space with ALICE and follows nobody: outside the audience.
        await sayTo(BOB, live.id, [FRANK, BOB, '9'.repeat(64)]);
        expect(mentionNotices()).toEqual([]);
        const [row] = await q('SELECT "mentionedUserIds" FROM live_chat_messages');
        expect(row.mentionedUserIds).toEqual([]);
        await say(BOB, live.id, 'no mention');
        expect(mentionNotices()).toEqual([]);
      });

      it('never tells someone removed from the live, or blocked either way with the author or the broadcaster', async () => {
        const live = await start();
        await lives.removeViewer(ALICE, live.id, CAROL);
        await q('INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)', [DAVE, BOB]);
        await q('INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)', [ALICE, EVE]);
        await sayTo(BOB, live.id, [CAROL, DAVE, EVE]);
        expect(mentionNotices()).toEqual([]);
      });

      it('the broadcaster can be mentioned', async () => {
        const live = await start();
        await sayTo(BOB, live.id, [ALICE]);
        expect(mentionNotices()).toHaveLength(1);
        expect(mentionNotices()[0].recipientIds).toEqual([ALICE]);
      });

      it('tells the same person once a minute per author, by the rows - then again', async () => {
        const live = await start();
        await sayTo(BOB, live.id, [CAROL]);
        await sayTo(BOB, live.id, [CAROL, DAVE]);
        expect(mentionNotices().map((n) => n.recipientIds)).toEqual([[CAROL], [DAVE]]);
        // The window is the rows': moving them back by the database clock opens it again.
        await age('live_chat_messages', 'authorId', BOB, 61_000);
        await sayTo(BOB, live.id, [CAROL]);
        expect(mentionNotices().map((n) => n.recipientIds)).toEqual([[CAROL], [DAVE], [CAROL]]);
      });

      it('another author is a window of its own', async () => {
        const live = await start();
        await sayTo(BOB, live.id, [CAROL]);
        await sayTo(DAVE, live.id, [CAROL]);
        expect(mentionNotices()).toHaveLength(2);
      });

      it('answers which of the candidates a picker may suggest: the audience, no block with the author', async () => {
        const live = await start();
        await q('INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)', [EVE, BOB]);
        const ids = await chat.mentionAudience(BOB, live.id, [CAROL, EVE, FRANK, BOB]);
        expect(ids).toEqual([CAROL]);
        // It is the same rule with no window: a person just mentioned is still suggested.
        await sayTo(BOB, live.id, [CAROL]);
        expect(await chat.mentionAudience(BOB, live.id, [CAROL])).toEqual([CAROL]);
      });

      it("offers what a chatter can already see on a member's live: who shares its spaces, who has written - never who follows", async () => {
        // Two accounts of another campus, sharing no space with the broadcaster: one follows her
        // (accepted) and so watches and may be told; the other does not. Nobody else may tell them
        // apart.
        const STRANGER = '9'.repeat(64);
        await q(
          `INSERT INTO users (id, campus, cursus) VALUES ($1, ${GA}, '[{"formation":"ISMIN"}]')`,
          [STRANGER]
        );
        await q(
          `INSERT INTO user_follows ("followerUserId", "followedUserId", status) VALUES ($1, $2, 'accepted')`,
          [FRANK, ALICE]
        );
        try {
          const live = await start();
          await lives.mayWatch(FRANK, live.id);
          // A probe of twenty chosen ids: the follower among nineteen that are not, by an account
          // of the broadcaster's space, then by the follower's own neighbour in the audience.
          const filler = Array.from({ length: 17 }, (_, i) => i.toString(16).padStart(64, '7'));
          const probe = [FRANK, STRANGER, CAROL, ...filler];
          expect(probe).toHaveLength(20);
          for (const asker of [BOB, DAVE]) {
            expect(await chat.mentionAudience(asker, live.id, probe)).toEqual([CAROL]);
          }
          // The follower alone and the stranger alone answer the same: nothing.
          expect(await chat.mentionAudience(BOB, live.id, [FRANK])).toEqual(
            await chat.mentionAudience(BOB, live.id, [STRANGER])
          );
          expect(await chat.mentionAudience(BOB, live.id, [FRANK])).toEqual([]);
          // A line still TELLS the follower: that answer never returns to its author.
          await sayTo(BOB, live.id, [FRANK, STRANGER]);
          expect(mentionNotices().map((n) => n.recipientIds)).toEqual([[FRANK]]);
          expect(await chat.mentionAudience(BOB, live.id, [FRANK, STRANGER])).toEqual([]);
          // Once the follower has written, every chatter reads the author of that line: offered.
          await say(FRANK, live.id, 'hello from Gardanne');
          expect(await chat.mentionAudience(BOB, live.id, probe)).toEqual(
            expect.arrayContaining([FRANK, CAROL])
          );
          expect(await chat.mentionAudience(BOB, live.id, probe)).toHaveLength(2);
          // ... and no longer once that line is hidden: nothing of theirs stands in the chat.
          await q(
            `UPDATE live_chat_messages SET sealed = NULL, "hiddenAt" = now() WHERE "liveId" = $1 AND "authorId" = $2`,
            [live.id, FRANK]
          );
          expect(await chat.mentionAudience(BOB, live.id, probe)).toEqual([CAROL]);
          // A line that scrolled out of what a viewer joining now is served is not "seen" either:
          // the follower writes again, then a whole backlog of other lines lands after it.
          await say(FRANK, live.id, 'still here');
          expect(await chat.mentionAudience(BOB, live.id, [FRANK])).toEqual([FRANK]);
          await q(
            `INSERT INTO live_chat_messages ("liveId", seq, "authorId", "clientId", sealed)
             SELECT $1, (SELECT max(seq) FROM live_chat_messages WHERE "liveId" = $1) + n, $2,
                    gen_random_uuid(), $3
               FROM generate_series(1, $4::int) AS n`,
            [live.id, BOB, sealed('filler'), LIVE_CHAT_BACKLOG]
          );
          expect(await chat.mentionAudience(BOB, live.id, probe)).toEqual([CAROL]);
        } finally {
          await q(`DELETE FROM user_follows WHERE "followerUserId" = $1`, [FRANK]);
          await q(`DELETE FROM users WHERE id = $1`, [STRANGER]);
        }
      });

      it('the suggestion says nothing about a third party: a removal, a block with the broadcaster', async () => {
        const live = await start();
        // DAVE removed by the broadcaster, CAROL and the broadcaster blocked: facts between OTHER
        // people, which an answer for ids the caller chose would hand any viewer (review of #3233).
        await lives.removeViewer(ALICE, live.id, DAVE);
        await q('INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)', [
          CAROL,
          ALICE,
        ]);
        const ids = await chat.mentionAudience(BOB, live.id, [CAROL, DAVE]);
        expect([...ids].sort((a, b) => a.localeCompare(b))).toEqual([CAROL, DAVE]);
        // And a line still tells neither of them.
        await sayTo(BOB, live.id, [CAROL, DAVE]);
        expect(mentionNotices()).toEqual([]);
      });

      it('refuses a malformed list of mentions, and stores nothing for it', async () => {
        const live = await start();
        for (const mentions of ['x', [1], ['not-an-id'], Array(21).fill(CAROL)]) {
          await lives.mayChat(BOB, live.id);
          expect(
            await refusal(
              chat.post(BOB, live.id, { clientId: uuid(), sealed: sealed('hi'), mentions })
            )
          ).toMatchObject({ status: HttpStatus.BAD_REQUEST });
        }
        expect(await q('SELECT 1 FROM live_chat_messages')).toEqual([]);
      });

      it('a failed push is logged and the line stands', async () => {
        const live = await start();
        const failing = new LiveChatService(
          ds,
          { isUserMuted: async () => false } as unknown as ModerationService,
          lives,
          {
            resolveDisplayName: async () => {
              throw new Error('names are down');
            },
            pushNotice: async () => 0,
          } as unknown as PostNotificationsService
        );
        await lives.mayChat(BOB, live.id);
        await expect(
          failing.post(BOB, live.id, { clientId: uuid(), sealed: sealed('hi'), mentions: [CAROL] })
        ).resolves.toMatchObject({ authorId: BOB });
      });
    });

    it('orders messages by a server sequence, and a cursor continues exactly where it stopped', async () => {
      const live = await start();
      const first = await say(BOB, live.id, 'hello');
      expect(first).toMatchObject({ seq: 1, authorId: BOB, sealed: sealed('hello') });

      const joiner = await chat.read(CAROL, live.id, {});
      expect(joiner.messages.map((m) => m.seq)).toEqual([1]);
      expect(joiner.messagesCursor).toBe(1);

      await say(CAROL, live.id, 'hi');
      await say(ALICE, live.id, 'welcome');
      const next = await chat.read(BOB, live.id, { messagesAfter: 1, reactionsAfter: 0 });
      expect(next.messages.map((m) => m.seq)).toEqual([2, 3]);
      expect(next.messagesCursor).toBe(3);
      const idle = await chat.read(BOB, live.id, { messagesAfter: 3, reactionsAfter: 0 });
      expect(idle).toEqual({ messages: [], messagesCursor: 3, reactions: [], reactionsCursor: 0 });

      takeLogged(
        'warn',
        /^\[LIVE_MENTION\] [0-9a-f-]{36}: 1 mention\(s\) NOT pushed: names are down$/
      );
    });

    it('NEVER SKIPS A MESSAGE under concurrent writers: seqs are gapless, and a poller reading meanwhile sees each once', async () => {
      const live = await start();
      const authors = [ALICE, BOB, CAROL, DAVE, EVE];
      const seen = new Map<string, number>();
      let cursor = 0;
      let writing = true;
      const poller = (async () => {
        // Polls as fast as the database answers while the writers race; then once more after.
        for (;;) {
          const done = !writing;
          const block = await chat.read(CAROL, live.id, {
            messagesAfter: cursor,
            reactionsAfter: 0,
          });
          for (const m of block.messages) seen.set(m.id, (seen.get(m.id) ?? 0) + 1);
          cursor = block.messagesCursor;
          if (done) return;
        }
      })();
      const posted = await Promise.all(
        authors.flatMap((who) => [0, 1, 2].map((i) => say(who, live.id, `${who.slice(0, 1)}${i}`)))
      );
      writing = false;
      await poller;
      expect(posted.map((m) => m.seq).sort((a, b) => a - b)).toEqual(
        Array.from({ length: 15 }, (_, i) => i + 1)
      );
      // CAROL's own three are in her stream too (the client dedupes by clientId); each exactly once.
      expect(seen.size).toBe(15);
      expect([...seen.values()].every((count) => count === 1)).toBe(true);
    });

    it('answers a repeat with the stored message, and refuses other bytes under the same clientId', async () => {
      const live = await start();
      const id = uuid();
      const once = await say(BOB, live.id, 'same', id);
      await expect(say(BOB, live.id, 'same', id)).resolves.toEqual(once);
      expect(await refusal(say(BOB, live.id, 'different', id))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'LIVE_MESSAGE_CONFLICT',
      });
      // The same clientId from ANOTHER author is another message.
      await expect(say(CAROL, live.id, 'same', id)).resolves.toMatchObject({ seq: 2 });

      takeLogged(
        'warn',
        /^\[LIVE_CHAT\] message [0-9a-f-]{36} on [0-9a-f-]{36} repeated with OTHER bytes$/
      );
    });

    it('holds 3 messages per 5 s per account, counted from its rows', async () => {
      const live = await start();
      for (const i of [1, 2, 3]) await say(BOB, live.id, `m${i}`);
      const refused = await refusal(say(BOB, live.id, 'm4'));
      expect(refused).toEqual({
        status: HttpStatus.TOO_MANY_REQUESTS,
        code: 'LIVE_MESSAGE_TOO_FAST',
      });
      // Another account is not slowed by BOB, and a repeat of one of BOB's is not a new message.
      await expect(say(CAROL, live.id, 'c1')).resolves.toBeDefined();
      await age('live_chat_messages', 'authorId', BOB, 5_001);
      await expect(say(BOB, live.id, 'm4')).resolves.toMatchObject({ seq: 5 });
    });

    it('refuses a muted account, and a REMOVED viewer even past the watch check (the lock re-asks)', async () => {
      const live = await start();
      muted.add(BOB);
      expect((await refusal(say(BOB, live.id, 'x'))).code).toBe('LIVE_MUTED');
      expect((await refusal(tap(BOB, live.id, { like: 1 }))).code).toBe('LIVE_MUTED');
      muted.clear();

      await lives.mayWatch(CAROL, live.id);
      await lives.removeViewer(ALICE, live.id, CAROL);
      // The removal committed between the watch check and the write: the row lock sees it.
      expect(
        await refusal(chat.post(CAROL, live.id, { clientId: uuid(), sealed: sealed('late') }))
      ).toEqual({
        status: HttpStatus.FORBIDDEN,
        code: 'LIVE_VIEWER_REMOVED',
      });
      expect(
        (await refusal(chat.react(CAROL, live.id, { burstId: uuid(), counts: { like: 1 } }))).code
      ).toBe('LIVE_VIEWER_REMOVED');
      expect((await refusal(say(CAROL, live.id, 'x'))).code).toBe('LIVE_VIEWER_REMOVED');
      // An outsider (no shared space) and a blocked viewer are the 404 of a live that does not exist.
      expect((await refusal(say(FRANK, live.id, 'x'))).code).toBe('LIVE_NOT_FOUND');
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, DAVE]);
      expect((await refusal(say(DAVE, live.id, 'x'))).code).toBe('LIVE_NOT_FOUND');
    });

    it('ENDS WITH THE LIVE: 410 to a message after the end, and every row gone with the purge', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await say(BOB, live.id, 'bye');
      await tap(BOB, live.id, { like: 2 });
      await q(`UPDATE lives SET "endedAt" = now(), "endReason" = 'dropped' WHERE id = $1`, [
        live.id,
      ]);
      // Past the watch check: the lock refuses an end that committed first.
      expect(
        await refusal(chat.post(BOB, live.id, { clientId: uuid(), sealed: sealed('x') }))
      ).toEqual({
        status: HttpStatus.GONE,
        code: 'LIVE_ENDED',
      });
      expect((await refusal(say(BOB, live.id, 'x'))).code).toBe('LIVE_ENDED');
      expect(await sweeper.sweepOnce()).toMatchObject({ deleted: 1 });
      expect(await q(`SELECT 1 FROM live_chat_messages WHERE "liveId" = $1`, [live.id])).toEqual(
        []
      );
      expect(await q(`SELECT 1 FROM live_reaction_bursts WHERE "liveId" = $1`, [live.id])).toEqual(
        []
      );
    });

    it('HIDES a message: the ciphertext erased, a tombstone in the next poll, nothing for a late joiner', async () => {
      const live = await start();
      const bad = await say(BOB, live.id, 'insult');
      await say(CAROL, live.id, 'fine');
      const before = await chat.read(DAVE, live.id, {});
      expect(before.messagesCursor).toBe(2);

      // Neither the broadcaster nor staff: the 404 of a live that does not exist.
      expect(await refusal(chat.hide(CAROL, false, live.id, bad.id))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      await expect(chat.hide(ALICE, false, live.id, bad.id)).resolves.toEqual({
        liveId: live.id,
        messageId: bad.id,
        hidden: true,
        closedReports: 0,
      });
      // Idempotent, and staff may too.
      await chat.hide(EVE, true, live.id, bad.id);
      expect((await refusal(chat.hide(ALICE, false, live.id, uuid()))).code).toBe(
        'LIVE_MESSAGE_NOT_FOUND'
      );

      const [row] = await q(
        `SELECT sealed, "hiddenAt", seq FROM live_chat_messages WHERE id = $1`,
        [bad.id]
      );
      expect(row.sealed).toBeNull();
      expect(row.hiddenAt).not.toBeNull();
      expect(row.seq).toBe(3);

      const after = await chat.read(DAVE, live.id, {
        messagesAfter: before.messagesCursor,
        reactionsAfter: 0,
      });
      expect(after.messages).toEqual([{ id: bad.id, seq: 3, hidden: true }]);
      const joiner = await chat.read(EVE, live.id, {});
      expect(joiner.messages.map((m) => m.id)).not.toContain(bad.id);
      expect(joiner.messagesCursor).toBe(3);
      // The author's retry of a hidden message answers its tombstone, never a resurrection.
      await expect(
        chat.post(BOB, live.id, {
          clientId: (bad as { clientId: string }).clientId,
          sealed: sealed('insult'),
        })
      ).resolves.toEqual({ id: bad.id, seq: 3, hidden: true });
    });

    it('hides a message ON ITS LIVE only, and never after the end', async () => {
      const live = await start();
      const other = await start(CAROL);
      const onOther = await say(BOB, other.id, 'x');
      expect((await refusal(chat.hide(ALICE, false, live.id, onOther.id))).code).toBe(
        'LIVE_MESSAGE_NOT_FOUND'
      );
      await q(`UPDATE lives SET "endedAt" = now(), "endReason" = 'dropped' WHERE id = $1`, [
        other.id,
      ]);
      expect((await refusal(chat.hide(CAROL, false, other.id, onOther.id))).code).toBe(
        'LIVE_ENDED'
      );
    });

    describe("the poll's tail from the live's own counters (live-scaling F3)", () => {
      /** The two counters the manifest's row carries, as `LivesService.manifest` hands them over. */
      const tailOf = async (liveId: string) => {
        const [row] = (await q(`SELECT "chatSeq", "reactionSeq" FROM lives WHERE id = $1`, [
          liveId,
        ])) as { chatSeq: number; reactionSeq: number }[];
        return { chatSeq: row.chatSeq, reactionSeq: row.reactionSeq };
      };
      /** The statements that read chat or reaction rows while `run` goes. */
      const rowReads = async (run: () => Promise<unknown>): Promise<number> => {
        const original = ds.query.bind(ds);
        let n = 0;
        const spy = jest.spyOn(ds, 'query').mockImplementation(((sql: string, p?: unknown[]) => {
          if (/live_chat_messages|live_reaction_bursts/.test(sql)) n++;
          return original(sql, p);
        }) as typeof ds.query);
        try {
          await run();
        } finally {
          spy.mockRestore();
        }
        return n;
      };

      it('answers an idle poll with no row read and no block list, the very answer the read gives', async () => {
        const live = await start();
        await say(BOB, live.id, 'hello');
        await tap(BOB, live.id, { like: 1 });
        const tail = await tailOf(live.id);
        expect(tail).toEqual({ chatSeq: 1, reactionSeq: 1 });
        const cursors = { messagesAfter: 1, reactionsAfter: 1 };
        let loads = 0;
        const blocked = async () => {
          loads++;
          return new Set<string>();
        };
        const full = await chat.read(CAROL, live.id, cursors);
        let idle = full;
        const reads = await rowReads(async () => {
          idle = await chat.read(CAROL, live.id, cursors, { blocked, tail });
        });
        expect(idle).toEqual(full);
        expect(reads).toBe(0);
        expect(loads).toBe(0);
      });

      it('reads rows - and the block list - the moment the counters are past a cursor', async () => {
        const live = await start();
        await say(BOB, live.id, 'one');
        const cursors = { messagesAfter: 1, reactionsAfter: 0 };
        await say(DAVE, live.id, 'two');
        await tap(DAVE, live.id, { like: 2 });
        await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [CAROL, BOB]);
        await say(BOB, live.id, 'three');
        let loads = 0;
        const block = await chat.read(CAROL, live.id, cursors, {
          blocked: async () => {
            loads++;
            return new Set([BOB]);
          },
          tail: await tailOf(live.id),
        });
        expect(block.messages.map((m) => (m as { authorId: string }).authorId)).toEqual([DAVE]);
        expect(block.messagesCursor).toBe(3);
        expect(block.reactions).toEqual([{ window: expect.any(Number), counts: { like: 2 } }]);
        // Once, however many readers of the poll asked for it.
        expect(loads).toBe(1);
      });

      it("takes a joiner's cursors from the counters, as the max(seq) reads gave them", async () => {
        const live = await start();
        await say(BOB, live.id, 'a');
        await say(DAVE, live.id, 'b');
        await tap(BOB, live.id, { like: 1 });
        const without = await chat.read(CAROL, live.id, {});
        let withTail = without;
        const reads = await rowReads(async () => {
          withTail = await chat.read(CAROL, live.id, {}, { tail: await tailOf(live.id) });
        });
        expect(withTail).toEqual(without);
        // Only the backlog's own row read is left: no `max(seq)` before it, none for reactions.
        expect(reads).toBe(1);
      });

      it('takes a withheld reader its cursor from the counters, no message row read', async () => {
        const live = await start();
        await say(BOB, live.id, 'a');
        const without = await chat.read(CAROL, live.id, {}, { withheld: true });
        let withTail = without;
        const reads = await rowReads(async () => {
          withTail = await chat.read(
            CAROL,
            live.id,
            {},
            { withheld: true, tail: await tailOf(live.id) }
          );
        });
        expect(withTail).toEqual(without);
        expect(reads).toBe(0);
      });
    });

    it('filters a BLOCKED account, either way, out of my messages and my reaction sums', async () => {
      const live = await start();
      await say(BOB, live.id, 'from bob');
      await say(DAVE, live.id, 'from dave');
      const before = await chat.read(CAROL, live.id, { reactionsAfter: 0 });
      await tap(BOB, live.id, { like: 3 });
      await tap(DAVE, live.id, { like: 1 });
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [BOB, CAROL]);
      const block = await chat.read(CAROL, live.id, { reactionsAfter: before.reactionsCursor });
      expect(block.messages.map((m) => (m as { authorId: string }).authorId)).toEqual([DAVE]);
      expect(block.messagesCursor).toBe(2);
      expect(block.reactions).toEqual([{ window: expect.any(Number), counts: { like: 1 } }]);
      expect(block.reactionsCursor).toBe(2);
    });

    it('serves a late joiner the newest 50 messages and the cursor, and no reaction backlog', async () => {
      const live = await start();
      await q(
        `INSERT INTO live_chat_messages ("liveId", seq, "authorId", "clientId", sealed)
         SELECT $1, s, $2, gen_random_uuid(), decode(repeat('00', 40), 'hex')
           FROM generate_series(1, 60) s`,
        [live.id, BOB]
      );
      await q(`UPDATE lives SET "chatSeq" = 60 WHERE id = $1`, [live.id]);
      await tap(BOB, live.id, { canari: 4 });
      const joiner = await chat.read(CAROL, live.id, {});
      expect(joiner.messages.map((m) => m.seq)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 11)
      );
      expect(joiner.messagesCursor).toBe(60);
      expect(joiner.reactions).toEqual([]);
      expect(joiner.reactionsCursor).toBe(1);
    });

    /** The whole body of a refusal: `endReason` and `retryAfterMs` ride next to the code. */
    const body = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        const err = e as { getStatus: () => number; getResponse: () => Record<string, unknown> };
        return { status: err.getStatus(), ...err.getResponse() };
      }
      throw new Error('expected a refusal, got an answer');
    };

    it('every chat 410 carries the end reason; a hide on a CUT then purged live answers 410 cut', async () => {
      const MOD = '9'.repeat(64);
      const dropped = await start(CAROL);
      const onDropped = await say(BOB, dropped.id, 'x');
      await q(`UPDATE lives SET "endedAt" = now(), "endReason" = 'dropped' WHERE id = $1`, [
        dropped.id,
      ]);
      const DROPPED = { status: HttpStatus.GONE, code: 'LIVE_ENDED', endReason: 'dropped' };
      expect(
        await body(chat.post(BOB, dropped.id, { clientId: uuid(), sealed: sealed('y') }))
      ).toMatchObject(DROPPED);
      expect(
        await body(chat.react(BOB, dropped.id, { burstId: uuid(), counts: { like: 1 } }))
      ).toMatchObject(DROPPED);
      expect(await body(chat.hide(CAROL, false, dropped.id, onDropped.id))).toMatchObject(DROPPED);

      store.failPurge = false;
      const live = await start();
      const said = await say(BOB, live.id, 'insult');
      await lives.cut(MOD, live.id, { reason: 'harassment' });
      const CUT = { status: HttpStatus.GONE, code: 'LIVE_ENDED', endReason: 'cut' };
      // From the row, before the purge.
      expect(await body(chat.hide(ALICE, false, live.id, said.id))).toMatchObject(CUT);
      await sweeper.sweepOnce();
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      // From WP-L8's cut record, once the row is gone: to the broadcaster and to staff...
      expect(await body(chat.hide(ALICE, false, live.id, said.id))).toMatchObject(CUT);
      expect(await body(chat.hide(EVE, true, live.id, said.id))).toMatchObject(CUT);
      // ...a viewer's late write too (the watch rule passed before the purge)...
      expect(
        await body(chat.post(BOB, live.id, { clientId: uuid(), sealed: sealed('late') }))
      ).toMatchObject(CUT);
      // ...and to anyone else the 404 of a live that does not exist.
      expect(await body(chat.hide(CAROL, false, live.id, said.id))).toMatchObject({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
    });

    it('a too fast reaction says WHEN, from the rows, as a too fast message does', async () => {
      const live = await start();
      await tap(BOB, live.id, { like: 1 });
      await tap(BOB, live.id, { like: 1 });
      await age('live_reaction_bursts', 'userId', BOB, 1_500);
      const refused = (await body(tap(BOB, live.id, { like: 1 }))) as {
        status: number;
        retryAfterMs?: number;
      };
      expect(refused).toMatchObject({ status: 429, code: 'LIVE_REACTION_TOO_FAST' });
      // The oldest burst leaves the 2 s window in ~500 ms - never the constant 2000.
      expect(refused.retryAfterMs).toBeGreaterThan(0);
      expect(refused.retryAfterMs).toBeLessThanOrEqual(500);
    });

    it('a late joiner gets the newest 50 VISIBLE messages: hides and blocked authors never empty it', async () => {
      const live = await start();
      await q(
        `INSERT INTO live_chat_messages ("liveId", seq, "authorId", "clientId", sealed)
         SELECT $1, s, CASE WHEN s > 70 THEN $3 ELSE $2 END, gen_random_uuid(),
                decode(repeat('00', 40), 'hex')
           FROM generate_series(1, 75) s`,
        [live.id, BOB, DAVE]
      );
      await q(`UPDATE lives SET "chatSeq" = 75 WHERE id = $1`, [live.id]);
      // The ten newest of BOB's hidden, and DAVE (the five newest of all) blocked by the joiner.
      await q(
        `UPDATE live_chat_messages SET sealed = NULL, "hiddenAt" = now()
          WHERE "liveId" = $1 AND seq BETWEEN 61 AND 70`,
        [live.id]
      );
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [CAROL, DAVE]);
      const joiner = await chat.read(CAROL, live.id, {});
      expect(joiner.messages.map((m) => m.seq)).toEqual(
        Array.from({ length: 50 }, (_, i) => i + 11)
      );
      // The cursor is the live's top, so nothing hidden or filtered comes back as new.
      expect(joiner.messagesCursor).toBe(75);
    });

    it('AGGREGATES taps per 2 s window, leaves out my own, and holds 2 bursts / 10 taps per window', async () => {
      const live = await start();
      await tap(BOB, live.id, { like: 2, fire: 1 });
      await tap(CAROL, live.id, { like: 5 });
      await tap(DAVE, live.id, { canari: 1 });
      const sums = await chat.read(DAVE, live.id, { messagesAfter: 0, reactionsAfter: 0 });
      // One window (the live is seconds old), DAVE's own canari left out.
      expect(sums.reactions).toEqual([{ window: 0, counts: { like: 7, fire: 1 } }]);
      expect(sums.reactionsCursor).toBe(3);

      // BOB: a second burst fits, a third in the same 2 s does not; nor do taps past ten.
      await tap(BOB, live.id, { laugh: 1 });
      expect(await refusal(tap(BOB, live.id, { laugh: 1 }))).toEqual({
        status: HttpStatus.TOO_MANY_REQUESTS,
        code: 'LIVE_REACTION_TOO_FAST',
      });
      expect((await refusal(tap(CAROL, live.id, { like: 6 }))).code).toBe('LIVE_REACTION_TOO_FAST');
      await age('live_reaction_bursts', 'userId', BOB, 2_001);
      await expect(tap(BOB, live.id, { laugh: 1 })).resolves.toMatchObject({ seq: 5 });
    });

    it('answers a repeated burst with its seq, and refuses other counts under the same burstId', async () => {
      const live = await start();
      const id = uuid();
      const first = await tap(BOB, live.id, { like: 2, clap: 1 }, id);
      await expect(tap(BOB, live.id, { clap: 1, like: 2 }, id)).resolves.toEqual(first);
      expect((await refusal(tap(BOB, live.id, { like: 3 }, id))).code).toBe(
        'LIVE_REACTION_CONFLICT'
      );

      takeLogged(
        'warn',
        /^\[LIVE_REACT\] burst [0-9a-f-]{36} on [0-9a-f-]{36} repeated with OTHER counts$/
      );
    });

    it("an account erasure deletes the account's messages and bursts on every live", async () => {
      const live = await start();
      await say(BOB, live.id, 'mine');
      await tap(BOB, live.id, { like: 1 });
      await say(CAROL, live.id, 'hers');
      await ds.transaction((m) =>
        runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          BOB
        )
      );
      expect(await q(`SELECT 1 FROM live_chat_messages WHERE "authorId" = $1`, [BOB])).toEqual([]);
      expect(await q(`SELECT 1 FROM live_reaction_bursts WHERE "userId" = $1`, [BOB])).toEqual([]);
      expect(
        await q(`SELECT 1 FROM live_chat_messages WHERE "authorId" = $1`, [CAROL])
      ).toHaveLength(1);
    });
  });
  describe('the strike ladder (WP-L8b, migration 099): warning, suspension, withdrawal by staff', () => {
    const MOD = '9'.repeat(64);
    const reports = () =>
      new ModerationService(
        ds.getRepository(ContentReport),
        {} as Repository<UserModeration>,
        {} as never
      );
    /** Starts a live of `who`, cuts it, and lets the purge take it - one abuse on record. */
    const abuse = async (who = ALICE, reason = 'spam') => {
      const live = await start(who);
      return lives.cut(MOD, live.id, { reason });
    };
    /** Moves every cut of `who` back by SQL, relative to the database clock. */
    const ageCuts = (who: string, interval: string) =>
      q(
        `UPDATE live_cuts SET "cutAt" = "cutAt" - $2::interval, "expiresAt" = "expiresAt" - $2::interval
          WHERE "broadcasterId" = $1`,
        [who, interval]
      );
    /** Three cuts on record: two, then the 30-day suspension run (rows moved back), then a third. */
    const threeAbuses = async (who: string) => {
      await abuse(who);
      await abuse(who);
      await ageCuts(who, '30 days');
      return abuse(who);
    };
    const body = async (p: Promise<unknown>) => {
      try {
        await p;
      } catch (e) {
        const err = e as { getStatus: () => number; getResponse: () => Record<string, unknown> };
        return { status: err.getStatus(), ...err.getResponse() };
      }
      throw new Error('expected a refusal, got an answer');
    };

    it('the 1st cut is a WARNING: strike 1, the live_cut notice, and the next start allowed', async () => {
      const cut = await abuse();
      expect(cut).toMatchObject({
        strike: 1,
        consequence: 'warning',
        priorCuts: 0,
        standing: {
          cutsOnRecord: 1,
          suspendedUntil: null,
          withdrawnAt: null,
          withdrawalDue: false,
        },
      });
      expect(bell.map((b) => b.type)).toEqual(['live_cut']);
      await expect(start()).resolves.toBeDefined();
    });

    it('the 2nd cut SUSPENDS the right for 30 days from it: typed refusal, its own notice, then free again', async () => {
      await abuse();
      const second = await abuse(ALICE, 'harassment');
      expect(second).toMatchObject({ strike: 2, consequence: 'suspended', priorCuts: 1 });
      const until = new Date(second.cutAt.getTime() + 30 * 24 * 60 * 60_000);
      expect(second.standing.suspendedUntil).toEqual(until);
      expect(bell.map((b) => [b.type, b.text])).toEqual([
        ['live_cut', 'spam'],
        ['live_suspended', 'harassment'],
      ]);
      expect(await body(start())).toEqual({
        status: HttpStatus.FORBIDDEN,
        code: 'LIVE_BROADCAST_SUSPENDED',
        suspendedUntil: until,
      });
      await expect(lives.standing(ALICE)).resolves.toEqual({
        cutsOnRecord: 2,
        suspendedUntil: until,
        withdrawnAt: null,
      });
      // Another member is not touched by it.
      await expect(start(BOB)).resolves.toBeDefined();
      // 30 days on (the rows moved back, never a clock), the suspension has run: the start is free.
      await ageCuts(ALICE, '30 days');
      await expect(start()).resolves.toBeDefined();
    });

    it('a cut older than 90 days is FORGOTTEN by the ladder, even before the sweep prunes it', async () => {
      await abuse();
      await ageCuts(ALICE, '90 days');
      const next = await abuse();
      expect(next).toMatchObject({ strike: 1, consequence: 'warning', priorCuts: 0 });
      await expect(start()).resolves.toBeDefined();
    });

    it('the prune of an OLDER cut never lifts a suspension it helped cause: the strike is fixed on the row', async () => {
      await abuse();
      await ageCuts(ALICE, '89 days');
      await abuse();
      // The first cut passes its 90 days and the sweep deletes it; the second keeps strike 2.
      await ageCuts(ALICE, '1 day 1 hour');
      await sweeper.sweepOnce();
      expect(await q(`SELECT strike FROM live_cuts WHERE "broadcasterId" = $1`, [ALICE])).toEqual([
        { strike: 2 },
      ]);
      expect((await refusal(start())).code).toBe('LIVE_BROADCAST_SUSPENDED');
    });

    it('a cut of a live ALREADY ENDED by its broadcaster counts: strike 1 unnotified, strike 2 notified as a suspension', async () => {
      store.failPurge = true;
      const first = await start();
      await lives.end(ALICE, first.id);
      await expect(lives.cut(MOD, first.id, { reason: 'spam' })).resolves.toMatchObject({
        endReason: 'broadcaster',
        strike: 1,
      });
      expect(bell).toEqual([]);
      const second = await start();
      await lives.end(ALICE, second.id);
      await expect(lives.cut(MOD, second.id, { reason: 'other' })).resolves.toMatchObject({
        strike: 2,
        consequence: 'suspended',
      });
      expect(bell.map((b) => b.type)).toEqual(['live_suspended']);

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/,
        2
      );
      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge after a cut failed, the sweep retries: ECONNREFUSED store down$/,
        2
      );
    });

    it('a repeated cut answers its first strike and changes nothing', async () => {
      const live = await start();
      await lives.cut(MOD, live.id, { reason: 'spam' });
      await expect(lives.cut(MOD, live.id, { reason: 'other' })).resolves.toMatchObject({
        newlyCut: false,
        strike: 1,
        consequence: 'warning',
      });
      expect(bell).toHaveLength(1);
    });

    it('RACE: two cuts of two lives of one broadcaster at once take strikes 1 and 2, never 1 and 1', async () => {
      store.failPurge = true;
      const ended = await start();
      await lives.end(ALICE, ended.id);
      const open = await start();
      const both = await Promise.all([
        lives.cut(MOD, ended.id, { reason: 'spam' }),
        lives.cut(MOD, open.id, { reason: 'spam' }),
      ]);
      expect(both.map((c) => c.strike).sort((a, b) => a - b)).toEqual([1, 2]);

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/
      );
      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge after a cut failed, the sweep retries: ECONNREFUSED store down$/,
        2
      );
    });

    it('RACE: a start and a suspending cut at once - the start either ran first or is refused', async () => {
      store.failPurge = true;
      const first = await start();
      await lives.cut(MOD, first.id, { reason: 'spam' });
      const ended = await start();
      await lives.end(ALICE, ended.id);
      const [cut, started] = await Promise.allSettled([
        lives.cut(MOD, ended.id, { reason: 'spam' }),
        lives.start(ALICE, { key: KEY }),
      ]);
      expect(cut.status).toBe('fulfilled');
      // Either the start ran first (an answer) or after the cut (the suspension) - never another
      // refusal, and never a deadlock: both take the standing lock before any row lock.
      const outcome =
        started.status === 'fulfilled'
          ? 'started'
          : ((await refusal(Promise.reject(started.reason))).code ?? '');
      expect(['started', 'LIVE_BROADCAST_SUSPENDED']).toContain(outcome);
      // Whatever the order, the NEXT start is refused: the suspension is on record.
      await q(
        `UPDATE lives SET "endedAt" = now(), "endReason" = 'broadcaster' WHERE "endedAt" IS NULL`
      );
      expect((await refusal(start())).code).toBe('LIVE_BROADCAST_SUSPENDED');

      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge after a cut failed, the sweep retries: ECONNREFUSED store down$/,
        2
      );
      takeLogged(
        'warn',
        /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/
      );
    });

    it('3 cuts on record make a withdrawal DUE; staff withdraw it, and only staff lift it', async () => {
      // Below three, the withdrawal is refused with the count.
      await abuse();
      await abuse();
      expect(await body(lives.withdraw(MOD, ALICE, { reason: 'harassment' }))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'LIVE_WITHDRAWAL_NOT_DUE',
        cutsOnRecord: 2,
        required: 3,
      });
      await ageCuts(ALICE, '30 days');
      const third = await abuse();
      expect(third).toMatchObject({
        strike: 3,
        consequence: 'suspended',
        standing: { cutsOnRecord: 3, withdrawalDue: true },
      });
      // Nothing withdraws by itself: the account is suspended, not withdrawn.
      expect(await q(`SELECT 1 FROM live_broadcast_withdrawals`)).toEqual([]);

      const withdrawn = await lives.withdraw(MOD, ALICE.toUpperCase(), {
        reason: 'harassment',
        details: 'three lives in a month',
      });
      expect(withdrawn).toMatchObject({ userId: ALICE, newlyWithdrawn: true, cutsOnRecord: 3 });
      expect(bell[bell.length - 1]).toEqual({
        recipientId: ALICE,
        type: 'live_withdrawn',
        postId: ALICE,
        actorId: '',
        actorName: '',
        text: 'harassment',
        pushData: { target: 'notifications' },
      });
      await expect(lives.withdraw(MOD, ALICE, { reason: 'spam' })).resolves.toMatchObject({
        newlyWithdrawn: false,
        reason: 'harassment',
      });
      // Past the suspension, the withdrawal alone still refuses - no clock ends it.
      await ageCuts(ALICE, '31 days');
      expect(await body(start())).toEqual({
        status: HttpStatus.FORBIDDEN,
        code: 'LIVE_BROADCAST_WITHDRAWN',
      });
      // The staff read needs no report: the withdrawal is listed and read by its account.
      await expect(lives.listWithdrawn(async (ids) => new Set(ids))).resolves.toMatchObject([
        { userId: ALICE, cutsOnRecord: 3, withdrawalReason: 'harassment' },
      ]);
      await expect(lives.broadcasterStanding(ALICE)).resolves.toMatchObject({
        userId: ALICE,
        withdrawalReason: 'harassment',
      });
      expect(
        await body(lives.broadcasterStanding('99999999-9999-4999-8999-999999999999'))
      ).toMatchObject({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_BROADCASTER_NOT_FOUND',
      });
      const beforeLift = bell.length;
      await expect(lives.liftWithdrawal(MOD, ALICE)).resolves.toEqual({
        userId: ALICE,
        lifted: true,
      });
      // Told once, like the sanction: no actor, no text.
      expect(bell.slice(beforeLift)).toEqual([
        {
          recipientId: ALICE,
          type: 'live_reinstated',
          postId: ALICE,
          actorId: '',
          actorName: '',
          text: '',
          pushData: { target: 'notifications' },
        },
      ]);
      await expect(lives.liftWithdrawal(MOD, ALICE)).resolves.toEqual({
        userId: ALICE,
        lifted: false,
      });
      expect(bell).toHaveLength(beforeLift + 1);
      await expect(lives.listWithdrawn(async (ids) => new Set(ids))).resolves.toEqual([]);
      await expect(start()).resolves.toBeDefined();

      takeLogged('warn', /^\[LIVE_STRIKE\] standing asked of [0-9a-f]{6,8}: no such account$/);
    });

    it('the withdrawn list is newest first (whatever the row order) and scoped before it is cut', async () => {
      for (const who of [BOB, CAROL, DAVE]) {
        await threeAbuses(who);
        await lives.withdraw(MOD, who, { reason: 'spam' });
      }
      // Explicit instants, so the order asserted is the withdrawal's time, never insertion luck.
      await q(
        `UPDATE live_broadcast_withdrawals SET "withdrawnAt" = CASE "userId"
           WHEN $1 THEN now() - interval '3 days'
           WHEN $2 THEN now() - interval '1 day'
           ELSE now() - interval '2 days' END`,
        [BOB, DAVE]
      );
      const all = await lives.listWithdrawn(async (ids) => new Set(ids));
      expect(all.map((r) => r.userId)).toEqual([DAVE, CAROL, BOB]);
      const scoped = await lives.listWithdrawn(
        async (ids) => new Set(ids.filter((i) => i !== DAVE))
      );
      expect(scoped.map((r) => r.userId)).toEqual([CAROL, BOB]);
    });

    it('RACE: a withdrawal against an erasure in flight never leaves a row behind it', async () => {
      await threeAbuses(CAROL);
      const erasure = ds.createQueryRunner();
      await erasure.connect();
      await erasure.startTransaction();
      try {
        await runErasureStatements(
          {
            write: async (sql, params) =>
              ((await erasure.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) =>
              (await erasure.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          CAROL
        );
        // The erasure has deleted CAROL's cuts and her (absent) withdrawal, uncommitted. The
        // withdrawal must WAIT on those cuts rather than count them and write a row the erasure's
        // DELETE has already passed.
        const withdrawal = lives.withdraw(MOD, CAROL, { reason: 'spam' }).then(
          () => 'withdrawn',
          (e: unknown) => (e as { getResponse: () => { code: string } }).getResponse().code
        );
        // A proof, not a delay: wait until PostgreSQL reports a session of THIS suite's pool (its
        // `application_name`; the suites share one database) waiting on a lock.
        await untilWaiting({
          what: 'the withdrawal',
          settled: settledFlag(withdrawal),
          waiting: async () => {
            const [{ n }] = await q(
              `SELECT count(*)::int AS n FROM pg_stat_activity
                WHERE application_name = $1 AND wait_event_type = 'Lock'`,
              [schema]
            );
            return n;
          },
          dump: () => q(ACTIVITY_DUMP_SQL),
        });
        await erasure.commitTransaction();
        expect(await withdrawal).toBe('LIVE_WITHDRAWAL_NOT_DUE');
      } finally {
        if (erasure.isTransactionActive) await erasure.rollbackTransaction();
        await erasure.release();
      }
      expect(await q(`SELECT 1 FROM live_broadcast_withdrawals`)).toEqual([]);
    });

    it('refuses a withdrawal naming the erased tombstone or with no reason code', async () => {
      expect((await refusal(lives.withdraw(MOD, DELETED_ACCOUNT, { reason: 'spam' }))).code).toBe(
        'LIVE_ACCOUNT_INVALID'
      );
      expect((await refusal(lives.withdraw(MOD, ALICE, { reason: 'nope' }))).code).toBe(
        'LIVE_CUT_REASON_INVALID'
      );
    });

    it("the queue shows a reported live's broadcaster on the ladder", async () => {
      await abuse();
      const live = await start();
      await reports().createReport({
        reporterId: BOB,
        contentType: 'live',
        contentId: live.id,
        reason: 'spam',
      });
      const [row] = await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true });
      expect(row.live).toMatchObject({
        broadcasterCuts: 1,
        broadcasterStanding: { cutsOnRecord: 1, suspendedUntil: null, withdrawalDue: false },
      });
    });

    it('an erasure deletes the withdrawal of the account and anonymises the one it decided', async () => {
      await threeAbuses(CAROL);
      await lives.withdraw(ALICE, CAROL, { reason: 'spam' });
      await threeAbuses(DAVE);
      await lives.withdraw(MOD, DAVE, { reason: 'spam' });
      await ds.transaction((m) =>
        runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          ALICE
        )
      );
      await ds.transaction((m) =>
        runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          DAVE
        )
      );
      expect(await q(`SELECT "userId", "reviewerId" FROM live_broadcast_withdrawals`)).toEqual([
        { userId: CAROL, reviewerId: DELETED_ACCOUNT },
      ]);
    });
  });

  describe('a reported live chat line (WP-L8b, migration 099): checked, signed, kept until handled', () => {
    const MOD = '9'.repeat(64);
    const SIGNING_KEY = 's'.repeat(40);
    const keyBefore = process.env.LIVE_REPORT_SIGNING_KEY;
    let chat: LiveChatService;
    const reports = () =>
      new ModerationService(
        ds.getRepository(ContentReport),
        {} as Repository<UserModeration>,
        {} as never
      );
    let n = 0;
    const uuid = () => `00000000-0000-4000-8000-${String(++n).padStart(12, '0')}`;
    /** Seals `text` exactly as the client's v1 format does (`liveChatCrypto.ts`). */
    const seal = (liveId: string, clientId: string, authorId: string, text: string): string => {
      const iv = randomBytes(12);
      const c = createCipheriv('aes-256-gcm', Buffer.from(KEY, 'hex'), iv);
      c.setAAD(liveChatAad(liveId, clientId, authorId));
      const body = Buffer.concat([c.update(text, 'utf8'), c.final()]);
      return Buffer.concat([iv, body, c.getAuthTag()]).toString('base64');
    };
    const say = async (who: string, liveId: string, text: string) => {
      await lives.mayWatch(who, liveId);
      const clientId = uuid();
      return (await chat.post(who, liveId, {
        clientId,
        sealed: seal(liveId, clientId, who, text),
      })) as { id: string; seq: number };
    };
    const reportLine = (reporterId: string, messageId: string, message: string, liveId?: string) =>
      reports().createReport({
        reporterId,
        contentType: 'live_chat',
        contentId: messageId,
        reason: 'harassment',
        liveId,
        message,
      });
    /** The kept lines, their UTF-8 bytes decoded (the column is bytea: a NUL fits). */
    const kept = async () =>
      (
        (await q(
          `SELECT "reportId"::text, "authorId", text, seq FROM live_chat_reported_lines`
        )) as { reportId: string; authorId: string; text: Buffer; seq: number }[]
      ).map((k) => ({ ...k, text: k.text.toString('utf8') }));

    beforeEach(() => {
      process.env.LIVE_REPORT_SIGNING_KEY = SIGNING_KEY;
      chat = new LiveChatService(
        ds,
        {
          isUserMuted: async (userId: string) => muted.has(userId),
        } as unknown as ModerationService,
        lives,
        notifications
      );
    });
    afterAll(() => {
      if (keyBefore === undefined) delete process.env.LIVE_REPORT_SIGNING_KEY;
      else process.env.LIVE_REPORT_SIGNING_KEY = keyBefore;
    });

    it('a viewer reports a line: the text is CHECKED against the sealed line, kept with its place, and verified in the queue', async () => {
      await q(`UPDATE users SET "displayName" = 'Bob' WHERE id = $1`, [BOB]);
      const live = await start();
      const line = await say(BOB, live.id, 'une insulte 🐤');
      const report = await reportLine(CAROL, line.id.toUpperCase(), 'une insulte 🐤', live.id);
      expect(report).toMatchObject({
        contentType: 'live_chat',
        contentId: line.id,
        reportedUserId: BOB,
        status: 'pending',
      });
      expect(await kept()).toEqual([
        { reportId: report.id, authorId: BOB, text: 'une insulte 🐤', seq: line.seq },
      ]);
      const [row] = await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true });
      expect(row).toMatchObject({
        contentPreview: 'une insulte 🐤',
        liveChat: {
          liveId: live.id,
          messageId: line.id,
          authorId: BOB,
          authorName: 'Bob',
          text: 'une insulte 🐤',
          integrity: { content: 'verified', author: 'verified', reporter: 'verified' },
        },
      });
      // Once per reporter per line, whatever the first became.
      expect(await refusal(reportLine(CAROL, line.id, 'une insulte 🐤'))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'ALREADY_REPORTED',
      });
    });

    describe("an association's live is moderated by its co-holders (owner, 2026-11-15, decisions 7 and 18)", () => {
      const OTHER_ASSO = '22222222-2222-4222-8222-222222222222';
      const BDE_SE = '00000000-0000-4000-8000-0000000bde01';
      /** ALICE broadcasts for ASSO; CAROL holds it too; DAVE holds another association. */
      const associationLive = async () => {
        await q(
          `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ICM', ${SE})`,
          [ASSO]
        );
        mayActAs.add(`${ALICE}:${ASSO}`);
        mayActAs.add(`${CAROL}:${ASSO}`);
        mayActAs.add(`${DAVE}:${OTHER_ASSO}`);
        return lives.start(ALICE, { key: KEY, associationId: ASSO });
      };
      const status = async (reportId: string) =>
        (
          (await q(`SELECT status, "reviewedBy" FROM content_reports WHERE id = $1`, [
            reportId,
          ])) as { status: string; reviewedBy: string | null }[]
        )[0];
      /** The journal, oldest first: `act:actor:capacity:place association`. */
      const journal = async () =>
        (
          (await q(
            `SELECT act, "actorId", "actedAs", "placeAssociationId"::text AS assoc
               FROM moderation_journal ORDER BY "createdAt", id`
          )) as { act: string; actorId: string; actedAs: string; assoc: string | null }[]
        ).map((r) => `${r.act}:${r.actorId}:${r.actedAs}:${r.assoc}`);

      it('a co-holder ends it, removes a viewer and hides a line; another holder and a personal live answer 404; no cut is recorded', async () => {
        const live = await associationLive();
        const line = await say(BOB, live.id, 'une ligne');
        // The screen is served the capability: the co-holder draws the controls, a viewer does not.
        await expect(lives.get(CAROL, live.id)).resolves.toMatchObject({ viewerSpeaksFor: true });
        await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ viewerSpeaksFor: false });
        expect((await lives.listOpen(CAROL)).map((l) => l.viewerSpeaksFor)).toEqual([true]);
        expect((await lives.listOpen(BOB)).map((l) => l.viewerSpeaksFor)).toEqual([false]);

        // A holder of ANOTHER association: the 404 of a live that does not exist, everywhere.
        const NOT_FOUND = { status: HttpStatus.NOT_FOUND, code: 'LIVE_NOT_FOUND' };
        expect(await refusal(lives.removeViewer(DAVE, live.id, BOB))).toEqual(NOT_FOUND);
        expect(await refusal(chat.hide(DAVE, false, live.id, line.id))).toEqual(NOT_FOUND);
        expect(await refusal(lives.end(DAVE, live.id))).toEqual(NOT_FOUND);

        // The co-holder: never themselves, never the broadcaster, anyone else.
        expect((await refusal(lives.removeViewer(CAROL, live.id, CAROL))).code).toBe(
          'LIVE_VIEWER_IS_SELF'
        );
        expect((await refusal(lives.removeViewer(CAROL, live.id, ALICE))).code).toBe(
          'LIVE_VIEWER_IS_BROADCASTER'
        );
        await expect(lives.removeViewer(CAROL, live.id, BOB)).resolves.toEqual({
          liveId: live.id,
          viewerId: BOB,
        });
        await expect(chat.hide(CAROL, false, live.id, line.id)).resolves.toEqual({
          liveId: live.id,
          messageId: line.id,
          hidden: true,
          closedReports: 0,
        });

        // A member's own live: the association's holders are nobody there.
        const own = await start(EVE);
        expect(await refusal(lives.removeViewer(CAROL, own.id, BOB))).toEqual(NOT_FOUND);
        expect(await refusal(lives.end(CAROL, own.id))).toEqual(NOT_FOUND);

        // The end: the place's own act - its reason says the association, no strike is recorded.
        await expect(lives.end(CAROL, live.id)).resolves.toMatchObject({
          endReason: 'association',
        });
        expect(await q(`SELECT 1 FROM live_cuts`)).toEqual([]);
        // Each act is the co-holder's, as its bureau (decision 13); a repeated end is no new act.
        await lives.end(CAROL, live.id).catch(() => undefined);
        expect(await journal()).toEqual([
          `live_viewer_removed:${CAROL}:bureau:${ASSO}`,
          `live_chat_line_hidden:${CAROL}:bureau:${ASSO}`,
          `live_ended:${CAROL}:bureau:${ASSO}`,
        ]);
      });

      it("the bureau's queue: one row per reported LINE, and a hidden line leaves it on reload", async () => {
        const live = await associationLive();
        const first = await say(BOB, live.id, 'premiere');
        const second = await say(BOB, live.id, 'deuxieme');
        // Two reporters of ONE line: one row, so a bureau cannot count its reporters.
        await reportLine(EVE, first.id, 'premiere', live.id);
        await lives.mayWatch(DAVE, live.id);
        await reportLine(DAVE, first.id, 'premiere', live.id);
        await reportLine(EVE, second.id, 'deuxieme', live.id);
        store.failPurge = true;
        await lives.end(ALICE, live.id);
        // The store refuses the purge on purpose (the rows stay for the queue): the warning is provoked.
        takeLogged(
          'warn',
          /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: ECONNREFUSED store down$/
        );
        const queued = async () =>
          (await reports().listLiveChatReportsOfAssociations([ASSO]))
            .map((r) => r.liveChat?.messageId)
            .sort();
        expect(await queued()).toEqual([first.id, second.id].sort());
        // The bureau's hide closes no report, yet the line is no longer waiting: reloaded, it is gone.
        await chat.hide(CAROL, false, live.id, first.id);
        expect(await queued()).toEqual([second.id]);
        // Another association's list never holds it.
        expect(await reports().listLiveChatReportsOfAssociations([OTHER_ASSO])).toEqual([]);
        store.failPurge = false;
      });

      it('after the end, the bureau hides a line that still stands and closes NO report; staff close reports, never on their own line; a personal broadcaster keeps the 410', async () => {
        const MOD = '9'.repeat(64);
        const live = await associationLive();
        const first = await say(BOB, live.id, 'premiere');
        const second = await say(BOB, live.id, 'deuxieme');
        const quiet = await say(BOB, live.id, 'calme');
        const spare = await say(EVE, live.id, 'encore');
        // The broadcaster's own line, reported: a holder must not close the reports on their own words.
        const hers = await say(ALICE, live.id, 'la mienne');
        const r1 = await reportLine(EVE, first.id, 'premiere', live.id);
        const r2 = await reportLine(EVE, second.id, 'deuxieme', live.id);
        const rHers = await reportLine(EVE, hers.id, 'la mienne', live.id);
        // The kept line names the live's owners, so it keeps a regulator past the purge (194).
        expect(
          await q(
            `SELECT DISTINCT "liveAssociationId"::text AS a, "liveBroadcasterId" AS b FROM live_chat_reported_lines`
          )
        ).toEqual([{ a: ASSO, b: ALICE }]);

        store.failPurge = true;
        await lives.end(ALICE, live.id);
        // Staff with no open report on the line: the 410 of the end.
        expect(await refusal(chat.hide(MOD, true, live.id, quiet.id))).toEqual({
          status: HttpStatus.GONE,
          code: 'LIVE_ENDED',
        });
        // The bureau hides a line that still stands, reported or not, and closes nothing: the same
        // answer either way, so the hide tells it nothing of a report.
        for (const line of [quiet, first]) {
          await expect(chat.hide(CAROL, false, live.id, line.id)).resolves.toEqual({
            liveId: live.id,
            messageId: line.id,
            hidden: true,
            closedReports: 0,
          });
        }
        expect(await q(`SELECT sealed FROM live_chat_messages WHERE id = $1`, [first.id])).toEqual([
          { sealed: null },
        ]);
        await expect(status(r1.id)).resolves.toEqual({ status: 'pending', reviewedBy: null });
        // A holder who is ALSO staff, on a line with no open report: hidden as the bureau, not the
        // 410 staff alone would get.
        await expect(chat.hide(CAROL, true, live.id, spare.id)).resolves.toEqual({
          liveId: live.id,
          messageId: spare.id,
          hidden: true,
          closedReports: 0,
        });
        // The broadcaster, a holder, on their own reported line and their own live: hidden, the
        // report still pending - the evidence stays with staff.
        await expect(chat.hide(ALICE, false, live.id, hers.id)).resolves.toMatchObject({
          closedReports: 0,
        });
        await expect(status(rHers.id)).resolves.toEqual({ status: 'pending', reviewedBy: null });
        // Staff close the report of the line the bureau hid.
        await expect(chat.hide(FRANK, true, live.id, first.id)).resolves.toMatchObject({
          closedReports: 1,
        });
        await expect(status(r1.id)).resolves.toEqual({ status: 'reviewed', reviewedBy: FRANK });
        // The bureau's hides are journaled as the bureau's; staff's review as staff's, with the place.
        expect(await journal()).toEqual([
          `live_chat_line_hidden:${CAROL}:bureau:${ASSO}`,
          `live_chat_line_hidden:${CAROL}:bureau:${ASSO}`,
          `live_chat_line_hidden:${CAROL}:bureau:${ASSO}`,
          `live_chat_line_hidden:${ALICE}:bureau:${ASSO}`,
          `report_reviewed:${FRANK}:moderator:${ASSO}`,
        ]);

        // Purged: the bureau has nothing left that stands (the 404 of a live that does not exist,
        // the report untouched); the BDE governing the broadcaster's space still finds the live
        // through the kept line, and closes the second line's report.
        store.failPurge = false;
        await sweeper.sweepOnce();
        expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
        expect((await refusal(chat.hide(CAROL, false, live.id, second.id))).code).toBe(
          'LIVE_NOT_FOUND'
        );
        await expect(status(r2.id)).resolves.toEqual({ status: 'pending', reviewedBy: null });
        // The association's parent BDE, governing the broadcaster's space (WP-D2's publisher scope).
        await q(`DELETE FROM associations WHERE id = $1`, [ASSO]);
        await q(
          `INSERT INTO associations (id, name, "parentAssociationId") VALUES ($1, 'BDE SE', NULL), ($2, 'Asso', $1)`,
          [BDE_SE, ASSO]
        );
        await q(`UPDATE spaces SET "bdeAssociationId" = $1 WHERE formation = 'ICM'`, [BDE_SE]);
        await q(
          `INSERT INTO association_members ("associationId", "userId", permissions) VALUES ($1, $2, $3)`,
          [BDE_SE, MOD, AssociationPermissionFlag.MODERATE]
        );
        try {
          const scoped = await realModerationScope.mayModerateLive(MOD, live.id);
          expect(scoped).toBe(true);
          await expect(chat.hide(MOD, scoped, live.id, second.id)).resolves.toMatchObject({
            hidden: true,
          });
          await expect(status(r2.id)).resolves.toEqual({ status: 'reviewed', reviewedBy: MOD });
          // Reviewed after the purge: the place still comes from the kept line (migration 194).
          expect((await journal()).slice(-1)[0]).toBe(`report_reviewed:${MOD}:moderator:${ASSO}`);
          // Nothing left open on the live: the 404 of a live that does not exist, even to staff.
          expect((await refusal(chat.hide(MOD, true, live.id, quiet.id))).code).toBe(
            'LIVE_NOT_FOUND'
          );
        } finally {
          await q(`UPDATE spaces SET "bdeAssociationId" = NULL`);
        }

        // The platform admin, on another association live ended with an open report.
        const again = await associationLive();
        const third = await say(BOB, again.id, 'troisieme');
        const r3 = await reportLine(EVE, third.id, 'troisieme', again.id);
        store.failPurge = true;
        await lives.end(CAROL, again.id);
        await expect(chat.hide(FRANK, true, again.id, third.id)).resolves.toMatchObject({
          hidden: true,
        });
        await expect(status(r3.id)).resolves.toEqual({ status: 'reviewed', reviewedBy: FRANK });

        // A member's OWN live: its broadcaster is not named by decision 18 and keeps the 410.
        const own = await start(EVE);
        const said = await say(BOB, own.id, 'perso');
        await reportLine(CAROL, said.id, 'perso', own.id);
        await lives.end(EVE, own.id);
        expect((await refusal(chat.hide(EVE, false, own.id, said.id))).code).toBe('LIVE_ENDED');
        takeLogged('warn', /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: /, 3);
      });

      it("migration 194's backfill names the owners from the live, else its cut, leaves a purged uncut live NULL, and is idempotent", async () => {
        const MOD = '9'.repeat(64);
        const open = await associationLive();
        const cut = await start(EVE);
        const gone = await start(DAVE);
        const onOpen = await reportLine(EVE, (await say(BOB, open.id, 'a')).id, 'a', open.id);
        const onCut = await reportLine(CAROL, (await say(BOB, cut.id, 'b')).id, 'b', cut.id);
        const onGone = await reportLine(CAROL, (await say(BOB, gone.id, 'c')).id, 'c', gone.id);
        await lives.cut(MOD, cut.id, { reason: 'spam' });
        // Rows kept before the migration: no owners. Then the cut live and the uncut one are purged.
        await q(
          `UPDATE live_chat_reported_lines SET "liveAssociationId" = NULL, "liveBroadcasterId" = NULL`
        );
        await q(`DELETE FROM lives WHERE id = ANY($1::uuid[])`, [[cut.id, gone.id]]);
        const owners = async () =>
          Object.fromEntries(
            (
              (await q(
                `SELECT "reportId"::text AS r, "liveAssociationId"::text AS a, "liveBroadcasterId" AS b
                   FROM live_chat_reported_lines`
              )) as { r: string; a: string | null; b: string | null }[]
            ).map((row) => [row.r, [row.a, row.b]])
          );
        await q(ENDED_BY_ASSOCIATION);
        const once = await owners();
        expect(once).toEqual({
          [onOpen.id]: [ASSO, ALICE],
          [onCut.id]: [null, EVE],
          [onGone.id]: [null, null],
        });
        // A replay (the deploy re-runs a file whose successor failed) changes nothing.
        await q(ENDED_BY_ASSOCIATION);
        expect(await owners()).toEqual(once);
      });

      it('staff never close the reports on their OWN line: 403, the report still pending', async () => {
        const live = await associationLive();
        // BOB, a moderator of this live here (staff), wrote the line and is reported for it.
        const own = await say(BOB, live.id, 'ma ligne');
        const r = await reportLine(EVE, own.id, 'ma ligne', live.id);
        store.failPurge = true;
        await lives.end(ALICE, live.id);
        expect(await refusal(chat.hide(BOB, true, live.id, own.id))).toEqual({
          status: HttpStatus.FORBIDDEN,
          code: 'LIVE_CHAT_OWN_LINE',
        });
        await expect(status(r.id)).resolves.toEqual({ status: 'pending', reviewedBy: null });
        takeLogged('warn', /refused the reports on their own line/);
        takeLogged('warn', /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: /);
      });

      it("an INSTITUTION's holder hides a student's line after the end and decides no report (decision 3)", async () => {
        await q(`INSERT INTO associations (id, name, type) VALUES ($1, 'Ecole', 'institution')`, [
          ASSO,
        ]);
        const live = await associationLive();
        const student = await say(BOB, live.id, 'une ligne');
        const r = await reportLine(EVE, student.id, 'une ligne', live.id);
        store.failPurge = true;
        await lives.end(ALICE, live.id);
        await expect(chat.hide(CAROL, false, live.id, student.id)).resolves.toMatchObject({
          hidden: true,
          closedReports: 0,
        });
        await expect(status(r.id)).resolves.toEqual({ status: 'pending', reviewedBy: null });
        takeLogged('warn', /^\[LIVE\] [0-9a-f-]{36}: purge at end failed, the sweep retries: /);
      });
    });

    it('a line carrying U+0000 is reportable: kept as bytes, shown and verified as the same string', async () => {
      const live = await start();
      const withNul = 'avant\u0000apres';
      const line = await say(BOB, live.id, withNul);
      await expect(reportLine(CAROL, line.id, withNul)).resolves.toMatchObject({
        contentType: 'live_chat',
      });
      expect((await kept())[0].text).toBe(withNul);
      const [row] = await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true });
      expect(row.liveChat).toMatchObject({
        text: withNul,
        integrity: { content: 'verified', author: 'verified', reporter: 'verified' },
      });
    });

    it('a REMOVED viewer reports what they saw before the removal, and the live itself - never a line after it', async () => {
      const live = await start();
      const before = await say(BOB, live.id, 'avant');
      await lives.mayWatch(CAROL, live.id);
      await lives.removeViewer(ALICE, live.id, CAROL);
      const after = await say(BOB, live.id, 'apres');
      // The removal is pinned to the first line's instant: "no later than" is the boundary, and the
      // second line, written in a later transaction, is strictly after it.
      await q(
        `UPDATE live_removed_viewers SET "removedAt" =
           (SELECT "createdAt" FROM live_chat_messages WHERE id = $1)
          WHERE "liveId" = $2 AND "viewerId" = $3`,
        [before.id, live.id, CAROL]
      );

      expect(await refusal(reportLine(CAROL, after.id, 'apres'))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      await expect(reportLine(CAROL, before.id, 'avant')).resolves.toMatchObject({
        contentType: 'live_chat',
        reportedUserId: BOB,
      });
      await expect(
        reports().createReport({
          reporterId: CAROL,
          contentType: 'live',
          contentId: live.id,
          reason: 'inappropriate',
        })
      ).resolves.toMatchObject({ contentType: 'live', reportedUserId: ALICE });
      // Only the removed viewer is bounded: another viewer reports the later line.
      await expect(reportLine(DAVE, after.id, 'apres')).resolves.toMatchObject({
        contentType: 'live_chat',
      });
    });

    it('THE INDEX ITSELF refuses a repeat the dedup read did not see, as ALREADY_REPORTED', async () => {
      // The dedup read is made blind, so only `content_reports_reporter_content_uniq` stands
      // between the two saves - what two requests racing past the read meet.
      const repo = ds.getRepository(ContentReport);
      const blind = Object.create(repo) as Repository<ContentReport>;
      blind.findOne = async () => null;
      const service = new ModerationService(blind, {} as Repository<UserModeration>, {} as never);
      const logged = jest.spyOn(Logger.prototype, 'log');
      try {
        const live = await start();
        const report = () =>
          service.createReport({
            reporterId: CAROL,
            contentType: 'live',
            contentId: live.id,
            reason: 'spam',
          });
        await report();
        expect(await refusal(report())).toEqual({
          status: HttpStatus.CONFLICT,
          code: 'ALREADY_REPORTED',
        });
        expect(logged.mock.calls.some(([m]) => String(m).includes('refused by the index'))).toBe(
          true
        );
        expect(await q(`SELECT 1 FROM content_reports`)).toHaveLength(1);
      } finally {
        logged.mockRestore();
      }
    });

    it('RACE: the same line reported twice at once is ONE report, the other ALREADY_REPORTED', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      const both = await Promise.allSettled([
        reportLine(CAROL, line.id, 'texte'),
        reportLine(CAROL, line.id, 'texte'),
      ]);
      expect(both.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const [lost] = both.filter((r): r is PromiseRejectedResult => r.status === 'rejected');
      expect(await refusal(Promise.reject(lost.reason))).toEqual({
        status: HttpStatus.CONFLICT,
        code: 'ALREADY_REPORTED',
      });
      expect(await kept()).toHaveLength(1);
    });

    it('two ERASED reporters of one thing do not collide on the unique index', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      await reportLine(CAROL, line.id, 'texte');
      await reportLine(DAVE, line.id, 'texte');
      await q(`UPDATE content_reports SET "reporterId" = $1`, [DELETED_ACCOUNT]);
      expect(await q(`SELECT 1 FROM content_reports`)).toHaveLength(2);
    });

    it("a LONG line - past the composer's 300 characters, within what the server stores - is reportable", async () => {
      const live = await start();
      const long = 'é'.repeat(400) + 'x'.repeat(100);
      const line = await say(BOB, live.id, long);
      await expect(reportLine(CAROL, line.id, long)).resolves.toMatchObject({
        contentType: 'live_chat',
      });
      expect((await kept())[0].text).toBe(long);
      // Past what any stored line can hold, the hand-over itself is refused, before anything is read.
      expect(await refusal(reportLine(DAVE, line.id, 'x'.repeat(901)))).toEqual({
        status: HttpStatus.BAD_REQUEST,
        code: 'LIVE_CHAT_REPORT_MESSAGE_INVALID',
      });
    });

    it('REFUSES A TEXT THE AUTHOR DID NOT WRITE, and writes nothing', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'bonjour');
      expect(await refusal(reportLine(CAROL, line.id, 'une insulte inventée'))).toEqual({
        status: HttpStatus.BAD_REQUEST,
        code: 'LIVE_CHAT_REPORT_MISMATCH',
      });
      // A line whose ciphertext does not open under the live key is refused the same way.
      const forged = await chat.post(BOB, live.id, {
        clientId: uuid(),
        sealed: Buffer.from('not a real seal'.padEnd(40)).toString('base64'),
      });
      expect((await refusal(reportLine(CAROL, (forged as { id: string }).id, 'x'))).code).toBe(
        'LIVE_CHAT_REPORT_MISMATCH'
      );
      expect(await q(`SELECT 1 FROM content_reports`)).toEqual([]);
      expect(await kept()).toEqual([]);

      takeLogged(
        'warn',
        /^\[REPORT\] chat line [0-9a-f-]{36} on [0-9a-f-]{36}: the reporter's text does not match the sealed line \(another text\) - refused$/
      );
      takeLogged(
        'warn',
        /^\[REPORT\] chat line [0-9a-f-]{36} on [0-9a-f-]{36}: the reporter's text does not match the sealed line \(the line does not open\) - refused$/
      );
    });

    it('is no oracle: another live, no shared space, a block with the author, a hidden line - all 404 LIVE_NOT_FOUND', async () => {
      const live = await start();
      const other = await start(CAROL);
      const line = await say(BOB, live.id, 'texte');
      const notFound = { status: HttpStatus.NOT_FOUND, code: 'LIVE_NOT_FOUND' };
      expect(await refusal(reportLine(DAVE, line.id, 'texte', other.id))).toEqual(notFound);
      expect(await refusal(reportLine(FRANK, line.id, 'texte'))).toEqual(notFound);
      expect(await refusal(reportLine(DAVE, uuid(), 'texte'))).toEqual(notFound);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [BOB, EVE]);
      expect(await refusal(reportLine(EVE, line.id, 'texte'))).toEqual(notFound);
      await chat.hide(ALICE, false, live.id, line.id);
      expect(await refusal(reportLine(DAVE, line.id, 'texte'))).toEqual(notFound);
      expect(await kept()).toEqual([]);
    });

    it('refuses 503 with no signing key, before anything is written - never a line kept unsigned', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      delete process.env.LIVE_REPORT_SIGNING_KEY;
      expect(await refusal(reportLine(CAROL, line.id, 'texte'))).toEqual({
        status: HttpStatus.SERVICE_UNAVAILABLE,
        code: 'LIVE_REPORT_SIGNING_UNAVAILABLE',
      });
      expect(await q(`SELECT 1 FROM content_reports`)).toEqual([]);

      takeLogged(
        'error',
        '[REPORT] a live chat line cannot be kept: LIVE_REPORT_SIGNING_KEY is unset or too short'
      );
    });

    it('OUTLIVES THE LIVE (the cascade stops at it) and a cut leaves its report pending', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      const report = await reportLine(CAROL, line.id, 'texte');
      await lives.cut(MOD, live.id, { reason: 'spam' });
      expect(await q(`SELECT 1 FROM lives WHERE id = $1`, [live.id])).toEqual([]);
      expect(await q(`SELECT 1 FROM live_chat_messages`)).toEqual([]);
      expect(await kept()).toHaveLength(1);
      expect(await q(`SELECT status FROM content_reports WHERE id = $1`, [report.id])).toEqual([
        { status: 'pending' },
      ]);
    });

    it('is ERASED by the sweep once its report is handled - and only then', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      const report = await reportLine(CAROL, line.id, 'texte');
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ chatLinesErased: 0 });
      expect(await kept()).toHaveLength(1);
      await reports().reviewReport(report.id, MOD, 'dismissed');
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ chatLinesErased: 1 });
      expect(await kept()).toEqual([]);
      const [row] = await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true });
      expect(row).toMatchObject({ status: 'dismissed', contentPreview: null, liveChat: null });
    });

    it('is ERASED at the 90-day bound even UNHANDLED; the report itself stays pending', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      const report = await reportLine(CAROL, line.id, 'texte');
      await q(`UPDATE live_chat_reported_lines SET "keptAt" = now() - interval '89 days 23 hours'`);
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ chatLinesErased: 0 });
      await q(`UPDATE live_chat_reported_lines SET "keptAt" = now() - interval '90 days'`);
      await expect(sweeper.sweepOnce()).resolves.toMatchObject({ chatLinesErased: 1 });
      expect(await kept()).toEqual([]);
      expect(await q(`SELECT status FROM content_reports WHERE id = $1`, [report.id])).toEqual([
        { status: 'pending' },
      ]);

      takeLogged(
        'warn',
        '[LIVE_GC] 1 reported chat line(s) erased UNHANDLED: their report waited the 90-day bound'
      );
    });

    it('a deleted report takes its line (the foreign key cascades)', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      const report = await reportLine(CAROL, line.id, 'texte');
      await q(`DELETE FROM content_reports WHERE id = $1`, [report.id]);
      expect(await kept()).toEqual([]);
    });

    it('a row ALTERED in the database reads altered; a rotated key reads key-rotated', async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      await reportLine(CAROL, line.id, 'texte');
      const integrity = async () =>
        (await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true }))[0].liveChat
          ?.integrity;
      expect(await integrity()).toEqual({
        content: 'verified',
        author: 'verified',
        reporter: 'verified',
      });
      // keptAt is signed: moving it (and so the 90-day bound) reads altered.
      await q(`UPDATE live_chat_reported_lines SET "keptAt" = "keptAt" + interval '30 days'`);
      expect((await integrity())?.content).toBe('altered');
      await q(`UPDATE live_chat_reported_lines SET "keptAt" = "keptAt" - interval '30 days'`);
      expect((await integrity())?.content).toBe('verified');
      await q(`UPDATE live_chat_reported_lines SET text = convert_to('autre chose', 'UTF8')`);
      expect(await integrity()).toEqual({
        content: 'altered',
        author: 'verified',
        reporter: 'verified',
      });
      // The reporter erased and the author re-attributed: the erasure does not hide the rewrite.
      await q(`UPDATE content_reports SET "reporterId" = $1`, [DELETED_ACCOUNT]);
      await q(`UPDATE live_chat_reported_lines SET "authorId" = $1`, [DAVE]);
      expect(await integrity()).toEqual({
        content: 'altered',
        author: 'altered',
        reporter: 'erased',
      });
      process.env.LIVE_REPORT_SIGNING_KEY = 'r'.repeat(40);
      expect(await integrity()).toEqual({
        content: 'key-rotated',
        author: 'key-rotated',
        reporter: 'key-rotated',
      });
    });

    it("the AUTHOR's erasure keeps the line, anonymised, its content still verified (owner, 2026-10-20)", async () => {
      const live = await start();
      const line = await say(BOB, live.id, 'texte');
      await reportLine(CAROL, line.id, 'texte');
      const erase = () =>
        ds.transaction((m) =>
          runErasureStatements(
            {
              write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
              read: async <T>(sql: string, params: unknown[]) =>
                (await m.query(sql, params)) as T[],
            },
            LIVES_ERASURE_STATEMENTS,
            BOB
          )
        );
      await erase();
      await erase();
      expect(await q(`SELECT 1 FROM live_chat_messages WHERE "authorId" = $1`, [BOB])).toEqual([]);
      expect(await kept()).toEqual([
        expect.objectContaining({ authorId: DELETED_ACCOUNT, text: 'texte' }),
      ]);
      expect(
        (await reports().listAllReports({ userId: 'admin', isGlobalAdmin: true }))[0].liveChat
          ?.integrity
      ).toEqual({
        content: 'verified',
        author: 'erased',
        reporter: 'verified',
      });
    });

    /**
     * THE LIVE CHAT OF A NAMED READER (owner, 2026-11-04): a reader who watches an association's live
     * ONLY through a read grant, with "voit les commentaires" off, sees the video and not its chat.
     * Every consumer, through the shipped code: the open, the poll (`LivesController.manifest`), a
     * message (`LiveChatController.post`), a burst, a line's report, and what a line notifies.
     *
     * The cast, on BDE Gardanne's live (audience ISMIN x Gardanne), broadcast by ALICE:
     * BOB - a grant on Gardanne: withheld (fixed, the per-person switch is retired, 2026-12-23);
     * CAROL - an ISMIN student of Gardanne too (made one in the setup): reaches it natively;
     * EVE - the same grant, and a platform admin: never withheld;
     * FRANK - an ISMIN student of Gardanne: reaches it natively, never withheld.
     */
    describe('a named reader and the chat of an association live (owner, 2026-11-04)', () => {
      /** Moves an account into the live's audience (ISMIN, Gardanne) or back to Saint-Etienne ICM. */
      const native = (who: string, on: boolean) =>
        q(`UPDATE users SET campus = ${on ? GA : SE}, cursus = $2 WHERE id = $1`, [
          who,
          on ? '[{"formation":"ISMIN"}]' : '[{"formation":"ICM"}]',
        ]);
      const polls = () => new LivesController(lives, {} as AssociationsService, chat);
      const writes = () => new LiveChatController(lives, chat, {} as AssociationsService);
      const poll = (who: string, messagesAfter?: string) =>
        polls().manifest(LIVE_ID(), who, undefined, '1', messagesAfter, messagesAfter);
      let liveId = '';
      const LIVE_ID = () => liveId;
      /** A message body as the client sends it, sealed for its author. */
      const body = (who: string, text = 'bonjour') => {
        const clientId = uuid();
        return { clientId, sealed: seal(liveId, clientId, who, text) };
      };
      const react = (who: string, counts: Record<string, number>) =>
        writes().react(liveId, who, { burstId: uuid(), counts });

      beforeEach(async () => {
        await q(`INSERT INTO associations (id, name) VALUES ($1, 'BDE Gardanne')`, [ASSO]);
        await q(
          `INSERT INTO association_audiences ("associationId", formation, campus) VALUES ($1, 'ISMIN', ${GA})`,
          [ASSO]
        );
        for (const who of [BOB, EVE]) {
          await q(`INSERT INTO read_grants (user_id, campus, formation) VALUES ($1, ${GA}, NULL)`, [
            who,
          ]);
        }
        await native(CAROL, true);
        await q(`UPDATE users SET admin = true WHERE id = $1`, [EVE]);
        mayActAs.add(`${ALICE}:${ASSO}`);
        liveId = (await lives.start(ALICE, { key: KEY, associationId: ASSO })).id;
        await lives.ingest(ALICE, liveId, 0, segment(0));
      });
      afterEach(async () => {
        await q(`UPDATE users SET admin = false WHERE id = $1`, [EVE]);
        await native(CAROL, false);
        await native(BOB, false);
      });

      it('every one of them watches; the open says the chat is withheld from BOB alone', async () => {
        for (const [who, withheld] of [
          [BOB, true],
          [CAROL, false],
          [EVE, false],
          [FRANK, false],
          [ALICE, false],
        ] as const) {
          await expect(lives.get(who, liveId)).resolves.toMatchObject({
            key: KEY,
            chatWithheld: withheld,
          });
        }
      });

      it('the poll serves BOB no line, ever - only the reactions - and the others every line', async () => {
        const line = await say(FRANK, liveId, 'salut');
        await react(FRANK, { fire: 2 });
        const first = (await poll(BOB)).chat;
        expect(first).toEqual({
          messages: [],
          messagesCursor: line.seq,
          reactions: [],
          reactionsCursor: expect.any(Number),
          withheld: true,
        });
        // With a cursor (an older client passing one back): still no line, and the reactions flow.
        await react(FRANK, { clap: 1 });
        const next = (await poll(BOB, '0')).chat;
        expect(next?.messages).toEqual([]);
        expect(next?.withheld).toBe(true);
        expect(next?.reactions.flatMap((w) => Object.keys(w.counts)).sort()).toEqual([
          'clap',
          'fire',
        ]);
        for (const who of [CAROL, EVE, FRANK, ALICE]) {
          const block = (await poll(who)).chat;
          expect({ who, ids: block?.messages.map((m) => m.id), withheld: block?.withheld }).toEqual(
            { who, ids: [line.id], withheld: undefined }
          );
        }
        // The flag rides the chat block only: the manifest itself carries no `chatWithheld`.
        expect(await poll(BOB)).not.toHaveProperty('chatWithheld');
      });

      it('BOB is announced to nobody and is shown no arrival; CAROL is announced and shown them', async () => {
        const arrivalsPoll = (who: string, after?: string) =>
          polls().manifest(liveId, who, undefined, '1', '0', '0', after);
        // CAROL opens first: her cursor is the log's top, no history.
        await lives.get(CAROL, liveId);
        const first = (await arrivalsPoll(CAROL)).chat;
        expect(first).toMatchObject({ arrivals: [], arrivalsMore: 0, arrivalsCursor: 1 });
        await lives.get(BOB, liveId);
        await lives.get(FRANK, liveId);
        // BOB's open noted nothing: only FRANK arrived.
        const carol = (await arrivalsPoll(CAROL, '1')).chat;
        expect(carol?.arrivals?.map((a) => a.userId)).toEqual([FRANK]);
        // BOB's own poll: withheld, and no arrival field at all.
        const bob = (await arrivalsPoll(BOB, '1')).chat;
        expect(bob).toMatchObject({ withheld: true });
        expect(bob).not.toHaveProperty('arrivals');
        expect(bob).not.toHaveProperty('arrivalsCursor');
      });

      it('BOB may not send (403 LIVE_CHAT_WITHHELD, nothing written) but may react; the others send', async () => {
        expect(await refusal(writes().post(liveId, BOB, body(BOB)))).toEqual({
          status: HttpStatus.FORBIDDEN,
          code: 'LIVE_CHAT_WITHHELD',
        });
        expect(await q(`SELECT 1 FROM live_chat_messages WHERE "authorId" = $1`, [BOB])).toEqual(
          []
        );
        await expect(react(BOB, { like: 1 })).resolves.toMatchObject({ seq: expect.any(Number) });
        for (const who of [CAROL, EVE, FRANK]) {
          await expect(writes().post(liveId, who, body(who))).resolves.toMatchObject({
            authorId: who,
          });
        }
        // A chat line notifies nobody - no bell row and no push, to a named reader or anyone.
        expect(bell).toEqual([]);
        expect((await pushed()).filter((n) => n.recipientIds.includes(BOB))).toEqual([]);
      });

      it('BOB cannot report a line (404, as a hidden one); CAROL can', async () => {
        const line = await say(FRANK, liveId, 'une ligne');
        expect(await refusal(reportLine(BOB, line.id, 'une ligne', liveId))).toEqual({
          status: HttpStatus.NOT_FOUND,
          code: 'LIVE_NOT_FOUND',
        });
        await expect(reportLine(CAROL, line.id, 'une ligne', liveId)).resolves.toMatchObject({
          contentType: 'live_chat',
          reporterId: CAROL,
        });
        expect((await kept()).map((k) => k.text)).toEqual(['une ligne']);
      });

      it('a reader who comes INTO the audience mid-live is served the chat from the next poll, and out again loses it', async () => {
        const before = await say(FRANK, liveId, 'avant');
        const withheld = (await poll(BOB)).chat;
        expect(withheld?.withheld).toBe(true);

        // IN: the client, having held no cursor while withheld, polls as a joiner and gets the
        // backlog - the line written while BOB was withheld included.
        await native(BOB, true);
        // A space change is seen within one seat lease (owner decision O-6): the lease runs out.
        seats.lapseLeases();
        const opened = (await poll(BOB)).chat;
        expect(opened?.withheld).toBeUndefined();
        expect(opened?.messages.map((m) => m.id)).toEqual([before.id]);
        await expect(writes().post(liveId, BOB, body(BOB))).resolves.toMatchObject({
          authorId: BOB,
        });

        // OUT again: the very next poll serves no line, even from the cursor BOB holds, and a send
        // is refused again.
        await native(BOB, false);
        seats.lapseLeases();
        const after = await say(FRANK, liveId, 'apres');
        const closed = (await poll(BOB, String(opened?.messagesCursor ?? 0))).chat;
        expect(closed).toMatchObject({ messages: [], withheld: true });
        expect(closed?.messagesCursor).toBeGreaterThanOrEqual(after.seq);
        expect(await refusal(writes().post(liveId, BOB, body(BOB)))).toEqual({
          status: HttpStatus.FORBIDDEN,
          code: 'LIVE_CHAT_WITHHELD',
        });
      });
    });
  });

  describe('the 24 h alarm on the live report queue (WP-L8b item e)', () => {
    /** A report row, its `createdAt` moved back by SQL from the database's own `now()`. */
    const report = (contentType: string, status: string, age: string) =>
      q(
        `INSERT INTO content_reports ("reporterId", "contentType", "contentId", reason, status, "createdAt")
         VALUES ($1, $2, gen_random_uuid()::text, 'spam', $3, now() - $4::interval)`,
        [CAROL, contentType, status, age]
      );

    it('reads only the PENDING live and live_chat reports, and their age on the database clock', async () => {
      await report('live', 'pending', '10 days'); // ten days always hold more than 24 working hours
      await report('live_chat', 'pending', '0 seconds');
      await report('post', 'pending', '20 days');
      await report('live', 'reviewed', '30 days');
      await report('live_chat', 'dismissed', '30 days');

      const reading = await new LiveReportAgeScheduler(ds).reportOnce();
      expect(reading.pending).toBe(2);
      expect(reading.overdue).toBe(1);
      // The `timestamp` column read back as the instant it was written: ten days, to the minute.
      const tenDays = 10 * 24 * 3_600_000;
      expect(reading.oldestWallMs).toBeGreaterThanOrEqual(tenDays);
      expect(reading.oldestWallMs).toBeLessThan(tenDays + 60_000);

      takeLogged(
        'error',
        /^\[LIVE_REPORT_AGE\] pending=2 overdue=1 oldest=[0-9.]+h working \(240\.0h wall\): 1 live report\(s\) past the 24\.0h working-day commitment to the stores - answer them in \/admin\/moderation$/
      );
    });

    it('reads an empty queue on one row, with the clock', async () => {
      await report('post', 'pending', '20 days');
      expect(await new LiveReportAgeScheduler(ds).reportOnce()).toEqual({
        pending: 0,
        overdue: 0,
        oldestWallMs: null,
        oldestWorkingMs: null,
      });
    });
  });

  describe('the title and the preview image (owner, 2026-11-07, migration 140)', () => {
    const poster = (n: number) => Buffer.from(`sealed poster ${n}`);
    /** Moves the stored poster's stamp back by SQL, past the poster interval, on the db's clock. */
    const agePoster = (liveId: string) =>
      q(`UPDATE lives SET "posterAt" = "posterAt" - interval '9 seconds' WHERE id = $1`, [liveId]);

    it('takes a title of 1 to 80 characters at the start, blank as none, and refuses the rest', async () => {
      const eighty = 'é'.repeat(80); // 80 code points, 160 UTF-8 bytes: the bound counts characters
      const live = await lives.start(ALICE, { key: KEY, title: `  ${eighty}  ` });
      expect(live.title).toBe(eighty);
      await lives.end(ALICE, live.id);
      for (const title of ['é'.repeat(81), 'a\nb', 42, { x: 1 }]) {
        expect(await refusal(lives.start(ALICE, { key: KEY, title }))).toEqual({
          status: HttpStatus.BAD_REQUEST,
          code: 'LIVE_TITLE_INVALID',
        });
      }
      const blank = await lives.start(ALICE, { key: KEY, title: '   ' });
      expect(blank.title).toBeNull();
      // The database holds the bound a second time.
      expect(
        (await refusal(q(`UPDATE lives SET title = '' WHERE id = $1`, [blank.id]))).status
      ).toBe(-1);
    });

    it('lets the BROADCASTER edit or clear the title while on air, and nobody else', async () => {
      const live = await lives.start(ALICE, { key: KEY, title: 'Avant' });
      await expect(lives.setTitle(ALICE, live.id, { title: 'Après' })).resolves.toEqual({
        id: live.id,
        title: 'Après',
      });
      expect((await lives.listOpen(BOB))[0].title).toBe('Après');
      await expect(lives.get(BOB, live.id)).resolves.toMatchObject({ title: 'Après' });
      await expect(lives.setTitle(ALICE, live.id, { title: null })).resolves.toMatchObject({
        title: null,
      });
      expect(await refusal(lives.setTitle(BOB, live.id, { title: 'x' }))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      expect((await refusal(lives.setTitle(ALICE, live.id, {}))).code).toBe('LIVE_TITLE_INVALID');
      expect((await refusal(lives.setTitle(ALICE, live.id, { title: 'é'.repeat(81) }))).code).toBe(
        'LIVE_TITLE_INVALID'
      );
      muted.add(ALICE);
      expect((await refusal(lives.setTitle(ALICE, live.id, { title: 'x' }))).code).toBe(
        'LIVE_MUTED'
      );
      muted.clear();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.get(BOB, live.id); // a seat, so the end drains instead of deleting at once
      await lives.end(ALICE, live.id);
      expect((await refusal(lives.setTitle(ALICE, live.id, { title: 'x' }))).status).toBe(
        HttpStatus.GONE
      );
    });

    it('stores a poster under the live, replaces the previous one, and bounds the rate on the db clock', async () => {
      const live = await start();
      const first = await lives.ingestPoster(ALICE, live.id, poster(1));
      expect(store.objects.get(`live/${live.id}/${first.name}`)).toEqual(poster(1));
      expect(await refusal(lives.ingestPoster(ALICE, live.id, poster(2)))).toEqual({
        status: HttpStatus.TOO_MANY_REQUESTS,
        code: 'LIVE_POSTER_TOO_FAST',
      });
      await agePoster(live.id);
      const second = await lives.ingestPoster(ALICE, live.id, poster(2));
      expect(second.name).not.toBe(first.name);
      // The replaced one SURVIVES one round (a list read before this PUT may still name it): TWO remain.
      expect(store.objects.has(`live/${live.id}/${first.name}`)).toBe(true);
      expect(store.countFor(live.id)).toBe(2);
      // The NEXT replacement deletes it, and keeps the second as the previous: still two.
      await agePoster(live.id);
      const third = await lives.ingestPoster(ALICE, live.id, poster(3));
      expect(store.objects.has(`live/${live.id}/${first.name}`)).toBe(false);
      expect(store.objects.has(`live/${live.id}/${second.name}`)).toBe(true);
      expect(store.objects.has(`live/${live.id}/${third.name}`)).toBe(true);
      expect(store.countFor(live.id)).toBe(2);
      expect(
        await q(`SELECT "posterName", "posterPreviousName" FROM lives WHERE id = $1`, [live.id])
      ).toEqual([{ posterName: third.name, posterPreviousName: second.name }]);
      await agePoster(live.id);
      // Another member's live is a 404, as every write.
      expect(await refusal(lives.ingestPoster(BOB, live.id, poster(3)))).toEqual({
        status: HttpStatus.NOT_FOUND,
        code: 'LIVE_NOT_FOUND',
      });
      // A store that fails records nothing and releases the reservation.
      await agePoster(live.id);
      store.failStore = true;
      expect((await refusal(lives.ingestPoster(ALICE, live.id, poster(4)))).code).toBe(
        'LIVE_STORE_UNAVAILABLE'
      );
      store.failStore = false;
      await expect(lives.ingestPoster(ALICE, live.id, poster(5))).resolves.toBeDefined();

      takeLogged(
        'warn',
        /^\[LIVE_POSTER\] [0-9a-f-]{36} refused: sooner than the poster interval$/
      );
      takeLogged(
        'warn',
        /^\[LIVE_POSTER\] [0-9a-f-]{36}: poster not stored, reservation released: ECONNREFUSED store down$/
      );
    });

    it('deletes nothing and does not throw when a poster exists with no previous name (a row written by the previous release)', async () => {
      const live = await start();
      const first = await lives.ingestPoster(ALICE, live.id, poster(1));
      await q(`UPDATE lives SET "posterPreviousName" = NULL WHERE id = $1`, [live.id]);
      await agePoster(live.id);
      await expect(lives.ingestPoster(ALICE, live.id, poster(2))).resolves.toBeDefined();
      expect(store.objects.has(`live/${live.id}/${first.name}`)).toBe(true);
      expect(store.countFor(live.id)).toBe(2);
    });

    it('WARNS naming the object when the displaced poster is refused by the store, and the PUT still succeeds', async () => {
      const live = await start();
      const first = await lives.ingestPoster(ALICE, live.id, poster(1));
      await agePoster(live.id);
      await lives.ingestPoster(ALICE, live.id, poster(2));
      await agePoster(live.id);
      const warn = jest
        .spyOn((lives as unknown as { logger: { warn(m: string): void } }).logger, 'warn')
        .mockImplementation(() => {});
      store.refuseTrimDeletes = true;
      try {
        await expect(lives.ingestPoster(ALICE, live.id, poster(3))).resolves.toBeDefined();
        expect(warn).toHaveBeenCalledWith(expect.stringContaining(first.name));
      } finally {
        store.refuseTrimDeletes = false;
        warn.mockRestore();
      }
    });

    it('serves the title, the count, the poster and the PREVIEW KEY in the list WITHOUT TAKING A SEAT', async () => {
      const live = await lives.start(ALICE, { key: KEY, title: 'Soirée' });
      await lives.get(CAROL, live.id); // one viewer seated
      // Before any poster: no picture, so no key either.
      expect((await lives.listOpen(BOB))[0]).toMatchObject({
        title: 'Soirée',
        viewers: 1,
        poster: null,
        posterKey: null,
      });
      const stored = await lives.ingestPoster(ALICE, live.id, poster(1));
      const [item] = await lives.listOpen(BOB);
      expect(item).toMatchObject({
        viewers: 1,
        posterKey: derivePosterKey(KEY, live.id),
        poster: { name: stored.name },
      });
      // The PREVIEW key, never the live key: the seated route stays the only one serving that.
      expect(item).not.toHaveProperty('key');
      expect(item.posterKey).not.toBe(KEY);
      expect(item.poster!.ageMs).toBeGreaterThanOrEqual(0);
      expect(item.poster!.ageMs).toBeLessThan(60_000);
      await agePoster(live.id);
      expect((await lives.listOpen(BOB))[0].poster!.ageMs).toBeGreaterThanOrEqual(9_000);
      // BOB's reads took no seat: CAROL's is the only one.
      expect([...seats.held]).toEqual([seatMember(live.id, CAROL)]);
      // A count that does not answer is no count - never a wrong one, never a failed list.
      seats.countsDown = true;
      expect((await lives.listOpen(BOB))[0]).toMatchObject({
        viewers: null,
        posterKey: derivePosterKey(KEY, live.id),
      });
      seats.countsDown = false;
    });

    it('a key that does not open costs THAT card its picture, logged ONCE per outage, not per read', async () => {
      const a = await start(ALICE);
      const b = await start(BOB);
      await lives.ingestPoster(BOB, b.id, poster(1));
      const sealed: { liveKeyCiphertext: string }[] = await q(
        `SELECT "liveKeyCiphertext" FROM lives WHERE id = $1`,
        [b.id]
      );
      await q(
        `UPDATE lives SET "liveKeyCiphertext" = (SELECT "liveKeyCiphertext" FROM lives WHERE id = $1)
          WHERE id = $2`,
        [a.id, b.id]
      );
      const errors = jest.spyOn(Logger.prototype, 'error');
      try {
        for (let i = 0; i < 3; i++) {
          const items = await lives.listOpen(CAROL);
          expect(items.find((x) => x.id === b.id)).toMatchObject({ poster: null, posterKey: null });
        }
        const keyErrors = () =>
          errors.mock.calls.filter((c) => String(c[0]).includes(`[LIVE_KEY] ${b.id}`));
        expect(keyErrors()).toHaveLength(1);
        // The key opens again: the outage ends, and the card has its picture back.
        await q(`UPDATE lives SET "liveKeyCiphertext" = $2 WHERE id = $1`, [
          b.id,
          sealed[0].liveKeyCiphertext,
        ]);
        const back = (await lives.listOpen(CAROL)).find((x) => x.id === b.id);
        expect(back?.posterKey).toBe(derivePosterKey(KEY, b.id));
        expect(keyErrors()).toHaveLength(1);
      } finally {
        errors.mockRestore();
      }

      takeLogged(
        'error',
        /^\[LIVE_KEY\] [0-9a-f-]{36}: the key does not open \(does-not-open\) - its card shows no picture until it does$/
      );
    });

    it('REFUSES the list, so the key and the poster, to a blocked account either way and to a removed viewer', async () => {
      const live = await start();
      await lives.ingestPoster(ALICE, live.id, poster(1));
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [ALICE, BOB]);
      await q(`INSERT INTO user_blocks ("blockerId", "blockedId") VALUES ($1, $2)`, [CAROL, ALICE]);
      await lives.removeViewer(ALICE, live.id, DAVE);
      for (const who of [BOB, CAROL, DAVE]) await expect(lives.listOpen(who)).resolves.toEqual([]);
      // An account the live is not visible to (no shared space, no follow) is not served it either.
      await expect(lives.listOpen(FRANK)).resolves.toEqual([]);
      await expect(lives.listOpen(EVE)).resolves.toEqual([
        expect.objectContaining({ id: live.id, posterKey: derivePosterKey(KEY, live.id) }),
      ]);
    });

    it('deletes the poster with the live at its end, and at once after a cut', async () => {
      const live = await start();
      await lives.ingest(ALICE, live.id, 0, segment(0));
      await lives.ingestPoster(ALICE, live.id, poster(1));
      await agePoster(live.id);
      await lives.ingestPoster(ALICE, live.id, poster(3));
      // One segment, the current poster and the previous one: the purge takes all three.
      expect(store.countFor(live.id)).toBe(3);
      await lives.end(ALICE, live.id);
      await sweeper.sweepOnce();
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT id FROM lives WHERE id = $1`, [live.id])).toEqual([]);

      const cutOne = await start();
      await lives.ingestPoster(ALICE, cutOne.id, poster(2));
      await lives.cut('9'.repeat(64), cutOne.id, { reason: 'spam' });
      expect(store.countFor(cutOne.id)).toBe(0);
      await expect(lives.listOpen(BOB)).resolves.toEqual([]);
    });

    it('keeps the live from its purge while a poster is storing, and records nothing once it ended', async () => {
      const live = await start();
      const hold = store.holdNextStore();
      const storing = lives.ingestPoster(ALICE, live.id, poster(1));
      await hold.entered;
      await lives.end(ALICE, live.id);
      // The end's purge left it: a poster is in flight.
      expect(await q(`SELECT id FROM lives WHERE id = $1`, [live.id])).toHaveLength(1);
      hold.release();
      expect((await refusal(storing)).status).toBe(HttpStatus.GONE);
      // The poster's own confirm purged the live: nothing outlives it.
      expect(store.countFor(live.id)).toBe(0);
      expect(await q(`SELECT id FROM lives WHERE id = $1`, [live.id])).toEqual([]);
    });

    it('clears the title of an erased broadcaster in the erasure statement itself', async () => {
      const live = await lives.start(ALICE, { key: KEY, title: 'Mon direct' });
      await ds.transaction((m) =>
        runErasureStatements(
          {
            write: async (sql, params) => ((await m.query(sql, params)) as [unknown, number])[1],
            read: async <T>(sql: string, params: unknown[]) => (await m.query(sql, params)) as T[],
          },
          LIVES_ERASURE_STATEMENTS,
          ALICE
        )
      );
      expect(await q(`SELECT title FROM lives WHERE id = $1`, [live.id])).toEqual([
        { title: null },
      ]);
    });
  });
});
