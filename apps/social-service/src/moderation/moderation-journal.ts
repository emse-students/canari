import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { noticeFromJournal, splitReason } from './moderation-notice';
import {
  asUuidOrNullSql,
  bdeModeratesContentSql,
  moderatesPublisherSql,
  institutionModeratesOwnSql,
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
  'live_ended',
  'live_viewer_removed',
  'live_chat_line_hidden',
  'broadcaster_withdrawn',
  'broadcaster_reinstated',
  'game_score_removed',
  'game_banned',
  'game_unbanned',
  'nickname_cleared',
  'moderation_read',
  'community_message_removed',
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
 * association, acting as its owner), `author` (a person on their own personal post or live),
 * `community` (a moderator of a community on its own members and messages: autonomous, no link with
 * any association, read ONLY through the community's own route, {@link readCommunityJournal}, never
 * by the global read).
 */
export type ActedAs = 'platform' | 'moderator' | 'bureau' | 'author' | 'community';

/**
 * What the CALLER knows of its authority: staff (`platform` / `moderator`, {@link staffCapacity}), or
 * the place's `owner` - which the journal itself resolves to `bureau` (an association's place) or
 * `author` (a person's), from the place it reads in the same transaction.
 */
export type JournalCapacity = 'platform' | 'moderator' | 'owner' | 'community';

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
  | { kind: 'game_score'; id: string; playerId: string }
  /** A community member's message removed by a moderator; `channelId` is its salon (the row's parent). */
  | { kind: 'community_message'; id: string; channelId: string };

/** One act, as its caller states it. */
export interface JournalEntry {
  act: ModerationAct;
  capacity: JournalCapacity;
  actorId: string;
  target: JournalTarget;
  reason?: string | null;
  /**
   * The community the act was taken in: REQUIRED with the `community` capacity, refused with any
   * other. An id only - the server holds no community name in clear and a row never copies one.
   */
  communityId?: string;
  /**
   * The accounts to TELL, for an act that notifies and whose person the journal cannot name: a removed
   * comment's writers (the row's place is the post). A post's author, a live's broadcaster and a muted
   * account are read from the row's own place, so this stays empty for them
   * (`moderation-notice.ts`, decision 14).
   */
  told?: readonly (string | null | undefined)[];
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

/**
 * A STANDING comment's place: the post it sits under and its own publisher. A moderation TOMBSTONE
 * (`removedByModeration`, `posts/comment-removal.ts`) keeps the id and drops the publisher, so it
 * counts as gone - its place is then the one the removal journaled, never the bare post's.
 */
const STANDING_COMMENT_SQL = `c->>'id' = $2::text
        AND NOT COALESCE((c->>'removedByModeration')::boolean, false)`;

const COMMENT_PLACE_SQL = `SELECT p."associationId"::text AS "associationId", p."authorId",
    (SELECT ${asUuidOrNullSql(`c->>'associationId'`)}::text
       FROM jsonb_array_elements(COALESCE(p.comments, '[]'::jsonb)) c
      WHERE ${STANDING_COMMENT_SQL} LIMIT 1) AS "publisherAssociationId"
  FROM posts p WHERE p.id = ${asUuidOrNullSql('$1::text')}
   AND EXISTS (SELECT 1 FROM jsonb_array_elements(COALESCE(p.comments, '[]'::jsonb)) c
                WHERE ${STANDING_COMMENT_SQL})`;

/**
 * A live's owners, from its row; once purged, from its cut (`live_cuts` repeats both); else from a
 * kept reported line of it (migration 194 copies the owners onto `live_chat_reported_lines`).
 */
const LIVE_PLACE_SQL = `SELECT "associationId", "broadcasterId" AS "authorId",
    NULL::text AS "publisherAssociationId" FROM (
    SELECT l."associationId"::text AS "associationId", l."broadcasterId", 0 AS rank
      FROM lives l WHERE l.id = ${asUuidOrNullSql('$1::text')}
    UNION ALL
    SELECT c."associationId"::text, c."broadcasterId", 1
      FROM live_cuts c WHERE c."liveId" = ${asUuidOrNullSql('$1::text')}
    UNION ALL
    SELECT k."liveAssociationId"::text, k."liveBroadcasterId", 2
      FROM live_chat_reported_lines k
     WHERE k."liveId" = ${asUuidOrNullSql('$1::text')} AND k."liveBroadcasterId" IS NOT NULL
  ) owners ORDER BY rank LIMIT 1`;

const REPORT_SQL = `SELECT r."contentType", r."contentId", r."reportedUserId"
  FROM content_reports r WHERE r.id = ${asUuidOrNullSql('$1::text')}`;

/** The post holding a reported comment: a comment is an element of its post's `comments` array. */
const COMMENT_POST_SQL = `SELECT p.id::text AS id FROM posts p
    CROSS JOIN LATERAL jsonb_array_elements(COALESCE(p.comments, '[]'::jsonb)) c
   WHERE c->>'id' = $1 AND NOT COALESCE((c->>'removedByModeration')::boolean, false) LIMIT 1`;

/** The live of a reported chat line, from the line the report keeps (migration 099). */
const CHAT_LINE_LIVE_SQL = `SELECT k."liveId"::text AS id FROM live_chat_reported_lines k
   WHERE k."reportId" = ${asUuidOrNullSql('$1::text')}`;

async function firstPlace(db: Queryable, sql: string, params: unknown[]): Promise<Place | null> {
  const rows: Place[] = await db.query(sql, params);
  return rows[0] ?? null;
}

/**
 * The place the LATEST journal row on the same content recorded - what a report reviewed after its
 * content is gone falls back to: the queue deletes a post or a comment and then reviews its report,
 * and the deletion was journaled moments before, with the place read while the content stood.
 */
const LAST_JOURNALED_PLACE_SQL = `SELECT "placeAssociationId"::text AS "associationId",
    "placeAuthorId" AS "authorId", "publisherAssociationId"::text AS "publisherAssociationId"
  FROM moderation_journal
 WHERE "targetKind" = $1 AND "targetId" = $2
   AND ("placeAssociationId" IS NOT NULL OR "placeAuthorId" IS NOT NULL)
 ORDER BY "createdAt" DESC, id DESC LIMIT 1`;

/** The kinds of content a report can be about, as the journal names them. */
type ReportedKind = 'post' | 'comment' | 'live' | 'live_chat' | 'user';

/** The journal's kind for a reported content type; null for one the journal has no kind for. */
function contentKind(contentType: string): ReportedKind | null {
  switch (contentType) {
    case 'post':
    case 'comment':
    case 'live':
    case 'live_chat':
    case 'user':
      return contentType;
    default:
      return null;
  }
}

/**
 * The place of a report: the place of the content it is about while that content can be read, else
 * the place the journal recorded for it (a deletion journaled before the review). A `nickname` report
 * is about a member's name in a community, which is no association's place: its place is the person
 * who SET the name (`reportedUserId`), so the BDE moderators of that person are its peers.
 */
async function reportPlace(db: Queryable, reportId: string): Promise<Place | null> {
  const rows: { contentType: string; contentId: string; reportedUserId: string | null }[] =
    await db.query(REPORT_SQL, [reportId]);
  const r = rows[0];
  if (!r) return null;
  if (r.contentType === 'nickname') {
    return r.reportedUserId ? { ...NO_PLACE, authorId: r.reportedUserId } : null;
  }
  const kind = contentKind(r.contentType);
  if (!kind) {
    logger.warn(`[JOURNAL] report ${reportId.slice(0, 8)}: unknown content type ${r.contentType}`);
    return null;
  }
  // Only the table the content type names is read: a parent is looked up for a comment and a chat
  // line alone, never for every report.
  const parent = async (sql: string, param: string): Promise<string | null> =>
    ((await db.query(sql, [param])) as { id: string }[])[0]?.id ?? null;
  let about: JournalTarget | null = null;
  if (kind === 'comment') {
    const postId = await parent(COMMENT_POST_SQL, r.contentId);
    about = postId ? { kind, id: r.contentId, postId } : null;
  } else if (kind === 'live_chat') {
    const liveId = await parent(CHAT_LINE_LIVE_SQL, reportId);
    about = liveId ? { kind, id: r.contentId, liveId } : null;
  } else {
    about = { kind: kind, id: r.contentId } satisfies {
      kind: 'post' | 'live' | 'user';
      id: string;
    };
  }
  return (about && (await placeOf(db, about))) ?? (await lastJournaledPlace(db, kind, r.contentId));
}

async function lastJournaledPlace(
  db: Queryable,
  kind: JournalTarget['kind'],
  id: string
): Promise<Place | null> {
  return firstPlace(db, LAST_JOURNALED_PLACE_SQL, [kind, id]);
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
    case 'report':
      return reportPlace(db, target.id);
    case 'community_message':
      // A community's act has no association or author place: its scope is the community id.
      return NO_PLACE;
  }
}

/** The post a comment sits under, the live a chat line belongs to: what the client links to. */
function parentOf(target: JournalTarget): string | null {
  if (target.kind === 'comment') return target.postId;
  if (target.kind === 'live_chat') return target.liveId;
  if (target.kind === 'user') return target.inLive ?? null;
  if (target.kind === 'community_message') return target.channelId;
  return null;
}

/**
 * RECORDS ONE MODERATION ACT - the journal's one writer. Called INSIDE the act's transaction (`db` is
 * its manager) and BEFORE any statement that deletes the target, so the place it reads is the one the
 * act was taken for, and an act that rolls back leaves no row. A moderation read (no transaction to
 * join) is written before what it serves, once per actor and target (`UQ_moderation_journal_read`).
 *
 * The place is read from the target; for content gone since (a report reviewed after the queue
 * deleted its post, a purged live), from the journal's own latest row on it, then - for a live - from
 * its cut and its kept reported lines. Only when every source fails is the row written with no place
 * (the platform admin and the actor read it, no peer can be named), logged at warn: nothing on the
 * ordinary paths produces it.
 *
 * @throws whatever the insert throws - the caller's transaction rolls back with it: an act is never
 *   committed unjournaled.
 */
export async function journalModerationAct(db: Queryable, entry: JournalEntry): Promise<void> {
  // The journal's own latest row stands in for CONTENT gone since; a person or a game score always
  // has its place (the person), and a report resolves its own content above.
  const inCommunity = entry.capacity === 'community';
  if (inCommunity !== (entry.communityId !== undefined)) {
    // A community row with no community could be read by nobody; a community id on another capacity
    // would leak a peer-visible row into a community's private journal.
    logger.error(
      `[JOURNAL] ${entry.act} by ${entry.actorId.slice(0, 8)}: capacity ${entry.capacity} and communityId ${entry.communityId ?? 'none'} disagree - refused`
    );
    throw new Error('journal entry: a community capacity and a community id go together');
  }
  const k = entry.target.kind;
  const content = k === 'post' || k === 'comment' || k === 'live' || k === 'live_chat';
  // A community act is scoped by its community alone: no association, no author place.
  const place = inCommunity
    ? NO_PLACE
    : ((await placeOf(db, entry.target)) ??
      (content ? await lastJournaledPlace(db, k, entry.target.id) : null));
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
       "placeAssociationId", "placeAuthorId", "publisherAssociationId", "actorId", reason,
       "placeCommunityId")
     VALUES ($1, $2, $3, $4, $5, $6::uuid, $7, $8::uuid, $9, $10, $11::uuid)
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
      entry.communityId ?? null,
    ]
  );
  logger.log(
    `[JOURNAL] ${entry.act} by ${entry.actorId.slice(0, 8)} as ${actedAs} on ${entry.target.kind} ${entry.target.id.slice(0, 12)}`
  );
  // No bell notice follows a community act: `noticeFromJournal` tells only the acts of NOTICE_ACTIONS, which
  // name a PLACE (a BDE, an institution, the platform) and a community is none of them.
  // THE NOTICE, from the row just written and in the same transaction (decision 14): the person acted
  // on is told which place acted, never who. A target's own person is named by its place.
  await noticeFromJournal(
    db,
    {
      act: entry.act,
      actedAs,
      actorId: entry.actorId,
      targetKind: entry.target.kind,
      targetId: entry.target.id,
      parentId: parentOf(entry.target),
      placeAssociationId: where.associationId,
      placeAuthorId: where.authorId,
      publisherAssociationId: where.publisherAssociationId,
      reason,
    },
    // A comment's place is its POST: the post's author is not the comment's writer, so a comment
    // is told only to whom the caller names.
    entry.told ?? (entry.target.kind === 'comment' ? [] : [where.authorId])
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
 * WHO READS A JOURNAL ROW (the lead's reading of decision 13, reversible), never the person acted on:
 * - its ACTOR, always;
 * - a `moderator` row: whoever holds the same authority over the same content, by the act's own
 *   predicate (`bdeModeratesCommentSql`'s shape): the place in scope (`bdeModeratesContentSql`: the
 *   BDE's `MODERATE` members over a student's content or person, the institution's over its own) AND
 *   the publisher of a comment in an association's name in scope too - or that publisher is an
 *   institution the viewer moderates (its own comment, wherever it sits);
 * - a `bureau` row: the place association's `POST_AS_ASSO` holders - except an act on a PERSON in an
 *   institution's place (a viewer removed from its live), which its actor and the platform admin
 *   alone read: an institution never moderates students (owner, 2026-12-01);
 * - a `platform` or `author` row: no peer but the platform admin, who reads every row and is never
 *   asked this.
 * The person acted on never reads a row about them: neither one whose target is their account, nor
 * one whose place is their own content, unless they took the act. The author of a COMMENT is not
 * stored (the place is the post), so a comment's writer is kept out only through the place.
 *
 * @param row the alias of a row with the journal's columns; `viewer` a SQL expression.
 */
export function journalVisibleSql(row: string, viewer: string): string {
  const publisher = `${row}."publisherAssociationId"`;
  return `(${row}."actorId" = ${viewer}
    OR (${row}."targetId" IS DISTINCT FROM ${viewer}
      AND ${row}."placeAuthorId" IS DISTINCT FROM ${viewer}
      AND ((${row}."actedAs" = 'moderator' AND (
          (${bdeModeratesContentSql(viewer, `${row}."placeAssociationId"`, `${row}."placeAuthorId"`)}
            AND (${publisher} IS NULL OR ${moderatesPublisherSql(viewer, publisher)}))
          OR (${publisher} IS NOT NULL AND ${institutionModeratesOwnSql(viewer, publisher)})))
        OR (${row}."actedAs" = 'bureau'
          AND NOT (${row}."targetKind" = 'user' AND EXISTS (SELECT 1 FROM associations ji
            WHERE ji.id = ${row}."placeAssociationId" AND ji.type = 'institution'))
          AND EXISTS (SELECT 1 FROM association_members jb
            WHERE jb."associationId" = ${row}."placeAssociationId" AND jb."userId" = ${viewer}
              AND (jb.permissions & ${POST_AS_ASSO}) <> 0)))))`;
}

/**
 * Every journal row within the window (a row the weekly purge has not reached yet is not served past
 * it) with the adopted bio erasures (core's `bio_erasures`, same window), in the journal's columns.
 * `$1` is the window in days.
 */
const JOURNAL_ROWS_SQL = `SELECT id::text, act, "actedAs", "targetKind", "targetId", "parentId",
      "placeAssociationId", "placeAuthorId", "publisherAssociationId", "actorId", reason, "createdAt"
    FROM moderation_journal WHERE "createdAt" > now() - make_interval(days => $1)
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
  /** The reason as stored. LEGACY shape, kept for builds that draw it as text: [legacy-compatibility](docs/wiki/legacy-compatibility.md). */
  reason: string | null;
  /** The same reason split ONCE by {@link splitReason}: a code of the reason list and the moderator's words. */
  reasonParts: { code: string | null; note: string | null } | null;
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
  const rows: (Omit<JournalRow, 'createdAt' | 'reasonParts'> & {
    createdAt: Date;
  })[] = await db.query(
    `SELECT j.id, j.act, j."actedAs", j."targetKind", j."targetId", j."parentId",
            j."placeAssociationId"::text AS "placeAssociationId", a.name AS "placeName",
            j."actorId", actor."displayName" AS "actorName",
            ${TARGET_PERSON_SQL} AS "targetUserId", target."displayName" AS "targetUserName",
            j.reason, j."createdAt"
       FROM (${JOURNAL_ROWS_SQL}) j
       LEFT JOIN associations a ON a.id = j."placeAssociationId"
       LEFT JOIN users actor ON actor.id = j."actorId"
       LEFT JOIN users target ON target.id = ${TARGET_PERSON_SQL}
      WHERE j."actedAs" <> 'community' AND ${scope}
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
  return rows.map((r) => ({
    ...r,
    reasonParts: r.reason ? splitReason(r.reason) : null,
    createdAt: new Date(r.createdAt).toISOString(),
  }));
}

/** One row of a community's own journal, as its current moderators read it: ids and kinds only. */
export interface CommunityJournalRow {
  id: string;
  act: ModerationAct;
  /** The moderator who acted - an account id, named by the client in the community's own scope. */
  actorId: string;
  targetKind: JournalTarget['kind'];
  /** The member a nickname was cleared for, or the removed message's id. */
  targetId: string;
  /** The salon of a removed message; null for a nickname. */
  parentId: string | null;
  createdAt: string;
}

/**
 * A COMMUNITY'S OWN JOURNAL (owner, 2026-12-26): the `community` rows of one community, newest first,
 * within the retention window. The CALLER has proven the viewer is a CURRENT moderator of
 * `communityId` (`CommunityJournalService`): the scope is read from the moderator set at the read and
 * is never copied onto a row, so a former moderator reads nothing, not even his own lines - there is
 * no `actorId = viewer` clause here, by design. No name is read or served: not the community's (the
 * server holds none in clear), not a person's, never a message's text.
 */
export async function readCommunityJournal(
  db: Queryable,
  communityId: string,
  page: { limit: number; offset: number }
): Promise<CommunityJournalRow[]> {
  const limit = Math.max(1, Math.min(page.limit, 200));
  const offset = Math.max(0, page.offset);
  const rows: (Omit<CommunityJournalRow, 'createdAt'> & { createdAt: Date })[] = await db.query(
    `SELECT j.id::text, j.act, j."actorId", j."targetKind", j."targetId", j."parentId", j."createdAt"
       FROM moderation_journal j
      WHERE j."actedAs" = 'community' AND j."placeCommunityId" = $1::uuid
        AND j."createdAt" > now() - make_interval(days => $2)
      ORDER BY j."createdAt" DESC, j.id DESC
      LIMIT $3 OFFSET $4`,
    [communityId, HANDLED_MODERATION_RECORD_DAYS, limit, offset]
  );
  logger.debug(`[JOURNAL] community ${communityId.slice(0, 8)} read: ${rows.length} row(s)`);
  return rows.map((r) => ({ ...r, createdAt: new Date(r.createdAt).toISOString() }));
}
