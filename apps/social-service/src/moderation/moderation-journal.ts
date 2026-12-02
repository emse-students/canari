import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import {
  asUuidOrNullSql,
  bdeModeratesContentSql,
  moderatesPublisherSql,
} from '../spaces/bde-moderation';

/**
 * THE MODERATION JOURNAL (owner, 2026-11-15, decision 13: "Oui, visible des pairs"; migration 195).
 *
 * Every moderation act leaves ONE row, written by {@link journalModerationAct} in the act's own
 * transaction, and the actor's peers read it (`GET /api/moderation/journal`, {@link journalVisibleSql}).
 * The point is visibility rather than walls: *"Canari repose aussi sur les bons usages, et des gens qui
 * n'abusent pas de leurs permissions"*. docs/wiki/moderation-authority.md#the-journal-and-the-notice.
 *
 * WHO WRITES IT is asserted, not remembered: `moderation-journal.spec.ts` reads every controller route
 * guarded by a moderation predicate and requires it in its route list - journaled, or exempt with its
 * reason - and requires this module to be the table's only writer of a new row.
 */

const logger = new Logger('ModerationJournal');

/** What an act did. The migration's CHECK is the same list (a new act widens both). */
export const MODERATION_ACTS = [
  'report_reviewed',
  'report_dismissed',
  'user_muted',
  'user_unmuted',
  'post_hidden',
  'post_unhidden',
  'post_unmasked',
  'post_deleted',
  'comment_removed',
  'comment_hidden',
  'comment_restored',
  'live_cut',
  'live_viewer_removed',
  'live_chat_line_hidden',
  'broadcaster_withdrawn',
  'broadcaster_reinstated',
  'game_score_removed',
  'game_banned',
  'game_unbanned',
  'nickname_cleared',
  'moderation_read',
] as const;
export type ModerationAct = (typeof MODERATION_ACTS)[number];

/**
 * The bio erasure is ADOPTED, never written here: core-service records it in `bio_erasures` (its
 * migration 035) in the erasure's own transaction, and the journal's read shows that row (2026-11-30).
 */
export type JournalAct = ModerationAct | 'bio_erased';

/**
 * The authority the actor used, stored per row: `platform` (a platform admin), `moderator` (a BDE's
 * or an institution's `MODERATE` member), `bureau` (a `POST_AS_ASSO` holder of the place's
 * association, acting as its owner), `author` (a person on their own personal post or live).
 */
export type ActedAs = 'platform' | 'moderator' | 'bureau' | 'author';

/**
 * What the CALLER knows of its authority: staff (`platform` / `moderator`, {@link staffCapacity}), or
 * the place's `owner` - which the journal itself resolves to `bureau` (an association's place) or
 * `author` (a person's), from the place it reads in the same transaction.
 */
export type JournalCapacity = 'platform' | 'moderator' | 'owner';

/** A staff act's capacity: the platform admin's claim, or a scoped `MODERATE` holder's. */
export function staffCapacity(isGlobalAdmin: boolean): JournalCapacity {
  return isGlobalAdmin ? 'platform' : 'moderator';
}

/** What an act touched. A comment names its post, a chat line its live, a game score its player. */
export type JournalTarget =
  | { kind: 'post'; id: string }
  | { kind: 'comment'; id: string; postId: string }
  | { kind: 'live'; id: string }
  | { kind: 'live_chat'; id: string; liveId: string }
  /** A person; `inLive` when the act was a live's owner's (a viewer removed): the live is the place. */
  | { kind: 'user'; id: string; inLive?: string }
  | { kind: 'report'; id: string }
  | { kind: 'game_score'; id: string; playerId: string };

/** One act, as its caller states it. */
export interface JournalEntry {
  act: ModerationAct;
  capacity: JournalCapacity;
  actorId: string;
  target: JournalTarget;
  reason?: string | null;
}

/** The place an act was taken for, read at the act so a target deleted since keeps its scope. */
interface Place {
  associationId: string | null;
  authorId: string | null;
  publisherAssociationId: string | null;
}

type Queryable = Pick<EntityManager, 'query'>;

const NO_PLACE: Place = { associationId: null, authorId: null, publisherAssociationId: null };

const POST_PLACE_SQL = `SELECT p."associationId"::text AS "associationId", p."authorId",
    NULL::text AS "publisherAssociationId"
  FROM posts p WHERE p.id = ${asUuidOrNullSql('$1::text')}`;

const COMMENT_PLACE_SQL = `SELECT p."associationId"::text AS "associationId", p."authorId",
    (SELECT ${asUuidOrNullSql(`c->>'associationId'`)}::text
       FROM jsonb_array_elements(COALESCE(p.comments, '[]'::jsonb)) c
      WHERE c->>'id' = $2::text LIMIT 1) AS "publisherAssociationId"
  FROM posts p WHERE p.id = ${asUuidOrNullSql('$1::text')}`;

/** A live's owners, from its row or, once purged, from its cut (`live_cuts` repeats both). */
const LIVE_PLACE_SQL = `SELECT "associationId", "broadcasterId" AS "authorId",
    NULL::text AS "publisherAssociationId" FROM (
    SELECT l."associationId"::text AS "associationId", l."broadcasterId", 0 AS rank
      FROM lives l WHERE l.id = ${asUuidOrNullSql('$1::text')}
    UNION ALL
    SELECT c."associationId"::text, c."broadcasterId", 1
      FROM live_cuts c WHERE c."liveId" = ${asUuidOrNullSql('$1::text')}
  ) owners ORDER BY rank LIMIT 1`;

const REPORT_SQL = `SELECT r."contentType", r."contentId"
  FROM content_reports r WHERE r.id = ${asUuidOrNullSql('$1::text')}`;

/** The post holding a reported comment: a comment is an element of its post's `comments` array. */
const COMMENT_POST_SQL = `SELECT p.id::text AS id FROM posts p
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.comments, '[]'::jsonb)) c
   WHERE c->>'id' = $1 LIMIT 1`;

/** The live of a reported chat line, from the line the report keeps (migration 099). */
const CHAT_LINE_LIVE_SQL = `SELECT k."liveId"::text AS id FROM live_chat_reported_lines k
   WHERE k."reportId" = ${asUuidOrNullSql('$1::text')}`;

async function firstPlace(db: Queryable, sql: string, params: unknown[]): Promise<Place | null> {
  const rows: Place[] = await db.query(sql, params);
  return rows[0] ?? null;
}

/** A report's target, resolved to the content it is about (the report itself is never a place). */
async function reportTarget(db: Queryable, reportId: string): Promise<JournalTarget | null> {
  const rows: { contentType: string; contentId: string }[] = await db.query(REPORT_SQL, [reportId]);
  const r = rows[0];
  if (!r) return null;
  // Only the table the content type names is read: a parent is looked up for a comment and a chat
  // line alone, never for every report.
  const parent = async (sql: string, param: string): Promise<string | null> =>
    ((await db.query(sql, [param])) as { id: string }[])[0]?.id ?? null;
  switch (r.contentType) {
    case 'post':
      return { kind: 'post', id: r.contentId };
    case 'live':
      return { kind: 'live', id: r.contentId };
    case 'user':
      return { kind: 'user', id: r.contentId };
    case 'comment': {
      const postId = await parent(COMMENT_POST_SQL, r.contentId);
      return postId ? { kind: 'comment', id: r.contentId, postId } : null;
    }
    case 'live_chat': {
      const liveId = await parent(CHAT_LINE_LIVE_SQL, reportId);
      return liveId ? { kind: 'live_chat', id: r.contentId, liveId } : null;
    }
    default:
      logger.warn(
        `[JOURNAL] report ${reportId.slice(0, 8)}: unknown content type ${r.contentType}`
      );
      return null;
  }
}

/** The place of a target, in the caller's transaction; null when nothing names it any more. */
async function placeOf(db: Queryable, target: JournalTarget): Promise<Place | null> {
  switch (target.kind) {
    case 'post':
      return firstPlace(db, POST_PLACE_SQL, [target.id]);
    case 'comment':
      return firstPlace(db, COMMENT_PLACE_SQL, [target.postId, target.id]);
    case 'live':
      return firstPlace(db, LIVE_PLACE_SQL, [target.id]);
    case 'live_chat':
      return firstPlace(db, LIVE_PLACE_SQL, [target.liveId]);
    case 'user':
      return target.inLive
        ? firstPlace(db, LIVE_PLACE_SQL, [target.inLive])
        : { ...NO_PLACE, authorId: target.id };
    case 'game_score':
      return { ...NO_PLACE, authorId: target.playerId };
    case 'report': {
      const about = await reportTarget(db, target.id);
      return about ? placeOf(db, about) : null;
    }
  }
}

/** The post a comment sits under, the live a chat line belongs to: what the client links to. */
function parentOf(target: JournalTarget): string | null {
  if (target.kind === 'comment') return target.postId;
  if (target.kind === 'live_chat') return target.liveId;
  if (target.kind === 'user') return target.inLive ?? null;
  return null;
}

/**
 * RECORDS ONE MODERATION ACT - the journal's one writer. Called INSIDE the act's transaction (`db` is
 * its manager) and BEFORE any statement that deletes the target, so the place it reads is the one the
 * act was taken for, and an act that rolls back leaves no row. A moderation read (no transaction to
 * join) is written before what it serves, once per actor and target (`UQ_moderation_journal_read`).
 *
 * A target whose place cannot be read any more (a report about content already gone) is still
 * journaled, with no place: the platform admin and the actor read it, no peer can be named. Logged at
 * warn, because a caller that journals after its own delete is what produces it.
 *
 * @throws whatever the insert throws - the caller's transaction rolls back with it: an act is never
 *   committed unjournaled.
 */
export async function journalModerationAct(db: Queryable, entry: JournalEntry): Promise<void> {
  const place = await placeOf(db, entry.target);
  if (!place) {
    logger.warn(
      `[JOURNAL] ${entry.act} on ${entry.target.kind} ${entry.target.id.slice(0, 12)}: no place left to scope it, only the platform admin and the actor will read it`
    );
  }
  const where = place ?? NO_PLACE;
  const actedAs: ActedAs =
    entry.capacity === 'owner' ? (where.associationId ? 'bureau' : 'author') : entry.capacity;
  const reason = entry.reason?.trim() ? entry.reason.trim() : null;
  await db.query(
    `INSERT INTO moderation_journal (act, "actedAs", "targetKind", "targetId", "parentId",
       "placeAssociationId", "placeAuthorId", "publisherAssociationId", "actorId", reason)
     VALUES ($1, $2, $3, $4, $5, $6::uuid, $7, $8::uuid, $9, $10)
     ON CONFLICT ("actorId", "targetKind", "targetId") WHERE act = 'moderation_read' DO NOTHING`,
    [
      entry.act,
      actedAs,
      entry.target.kind,
      entry.target.id,
      parentOf(entry.target),
      where.associationId,
      where.authorId,
      where.publisherAssociationId,
      entry.actorId,
      reason,
    ]
  );
  logger.log(
    `[JOURNAL] ${entry.act} by ${entry.actorId.slice(0, 8)} as ${actedAs} on ${entry.target.kind} ${entry.target.id.slice(0, 12)}`
  );
}

/**
 * How long a journal row is kept: 90 days after the act - the handled reports' window, ONE number
 * for both (moderation-and-blocking.md#retention-one-policy-one-place), deleted by the weekly cron
 * (`FormsReminderScheduler.purgeModerationJournal`). The adopted bio erasures are shown for the same
 * window (their accountability row is core's, kept as long as the account).
 */
export const HANDLED_MODERATION_RECORD_DAYS = 90;

const POST_AS_ASSO = String(AssociationPermissionFlag.POST_AS_ASSO);

/**
 * WHO READS A JOURNAL ROW (the lead's reading of decision 13, reversible): its actor; for a
 * `moderator` act, whoever holds the same authority over the same place - the BDE's `MODERATE`
 * members for content of its spaces or a person of them, the institution's `MODERATE` members for its
 * own content (`bdeModeratesContentSql`, the queue's predicate), and for a comment in an association's
 * name, that publisher's moderators too; for a `bureau` act, the place association's `POST_AS_ASSO`
 * holders. A `platform` or `author` act has no peer but the platform admin, who reads every row and is
 * never asked this. An institution's member never reads an act on a person: `bdeModeratesUserSql`
 * requires a BDE (owner, 2026-12-01: an institution never moderates students).
 *
 * @param row the alias of a row with the journal's columns; `viewer` a SQL expression.
 */
export function journalVisibleSql(row: string, viewer: string): string {
  return `(${row}."actorId" = ${viewer}
    OR (${row}."actedAs" = 'moderator' AND (
      ${bdeModeratesContentSql(viewer, `${row}."placeAssociationId"`, `${row}."placeAuthorId"`)}
      OR (${row}."publisherAssociationId" IS NOT NULL
        AND ${moderatesPublisherSql(viewer, `${row}."publisherAssociationId"`)})))
    OR (${row}."actedAs" = 'bureau' AND EXISTS (SELECT 1 FROM association_members jb
      WHERE jb."associationId" = ${row}."placeAssociationId" AND jb."userId" = ${viewer}
        AND (jb.permissions & ${POST_AS_ASSO}) <> 0)))`;
}

/**
 * Every journal row with the adopted bio erasures (core's `bio_erasures`, within the window), in the
 * journal's columns. `$1` is the window in days.
 */
const JOURNAL_ROWS_SQL = `SELECT id::text, act, "actedAs", "targetKind", "targetId", "parentId",
      "placeAssociationId", "placeAuthorId", "publisherAssociationId", "actorId", reason, "createdAt"
    FROM moderation_journal
  UNION ALL
  SELECT b.id::text, 'bio_erased', CASE b."actorRole" WHEN 'platform-admin' THEN 'platform' ELSE 'moderator' END,
      'user', b."targetUserId", NULL, NULL::uuid, b."targetUserId", NULL::uuid, b."actorUserId", b.reason,
      b."erasedAt"
    FROM bio_erasures b WHERE b."erasedAt" > now() - make_interval(days => $1)`;

/**
 * The PERSON an act was aimed at, the only person a row names besides its actor: the account of an act
 * on a person, the player of a game score. NULL for content - the author of a post or a comment is
 * never named here (an anonymous post's author stays anonymous).
 */
const TARGET_PERSON_SQL = `(CASE j."targetKind" WHEN 'user' THEN j."targetId"
  WHEN 'game_score' THEN j."placeAuthorId" END)`;

/** One journal row as served. */
export interface JournalRow {
  id: string;
  act: JournalAct;
  actedAs: ActedAs;
  targetKind: JournalTarget['kind'];
  targetId: string;
  parentId: string | null;
  placeAssociationId: string | null;
  placeName: string | null;
  actorId: string;
  actorName: string | null;
  /** The PERSON acted on - only for an act on a person (as the queue names a reported account). */
  targetUserId: string | null;
  targetUserName: string | null;
  reason: string | null;
  createdAt: string;
}

/**
 * The page of the journal `viewer` may read, newest first: every row for a platform admin, the rows
 * {@link journalVisibleSql} lets through otherwise. The person behind a post or a comment is never
 * named (an anonymous post's author stays anonymous): only a person who was the TARGET is, as the
 * queue names a reported account.
 */
export async function readJournal(
  db: Queryable,
  viewer: { userId: string; isGlobalAdmin: boolean },
  page: { limit: number; offset: number }
): Promise<JournalRow[]> {
  const limit = Math.max(1, Math.min(page.limit, 200));
  const offset = Math.max(0, page.offset);
  // The viewer is bound only when the scope reads it: an unused parameter has no type to infer.
  const scope = viewer.isGlobalAdmin ? 'true' : journalVisibleSql('j', '$4::text');
  const rows: (Omit<JournalRow, 'createdAt'> & { createdAt: Date })[] = await db.query(
    `SELECT j.id, j.act, j."actedAs", j."targetKind", j."targetId", j."parentId",
            j."placeAssociationId"::text AS "placeAssociationId", a.name AS "placeName",
            j."actorId", actor."displayName" AS "actorName",
            ${TARGET_PERSON_SQL} AS "targetUserId", target."displayName" AS "targetUserName",
            j.reason, j."createdAt"
       FROM (${JOURNAL_ROWS_SQL}) j
       LEFT JOIN associations a ON a.id = j."placeAssociationId"
       LEFT JOIN users actor ON actor.id = j."actorId"
       LEFT JOIN users target ON target.id = ${TARGET_PERSON_SQL}
      WHERE ${scope}
      ORDER BY j."createdAt" DESC, j.id DESC
      LIMIT $2 OFFSET $3`,
    [
      HANDLED_MODERATION_RECORD_DAYS,
      limit,
      offset,
      ...(viewer.isGlobalAdmin ? [] : [viewer.userId]),
    ]
  );
  logger.debug(
    `[JOURNAL] read by ${viewer.userId.slice(0, 8)} admin=${viewer.isGlobalAdmin}: ${rows.length} row(s)`
  );
  return rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() }));
}
