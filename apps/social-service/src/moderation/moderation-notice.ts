import { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { AssociationPermissionFlag } from '../associations/entities/association-member.entity';
import { governingBdeJoinSql, governorIsAnAssociationSql } from '../spaces/bde';
import { asUuidOrNullSql } from '../spaces/bde-moderation';
import { isReaderSpaceSql } from '../spaces/reader-spaces';
import { MODERATION_CATEGORY, inAppCategoryOffSql } from '../push/notification-category';

/**
 * THE NOTICE OF A MODERATION ACT (owner, 2026-11-15, decision 14, "Savoir seulement"): the person whose
 * content was hidden or deleted - or who was muted - is told WHICH PLACE acted (the BDE, the
 * institution, the platform admin) and the reason when one was given. NEVER the person who acted: that
 * is the red line of moderation-authority.md, and nothing below ever reads the actor except to keep
 * the actor out of its own notice.
 *
 * WRITTEN FROM THE JOURNAL ROW OF THE ACT (`journalModerationAct`, which calls
 * {@link noticeFromJournal} in the act's own transaction, right after the row): the act, the place and
 * the reason are the row's, so a notice cannot exist for an act the journal did not record, and an act
 * that rolls back leaves neither. The stored row is a `post_notifications` row of type
 * {@link MODERATION_NOTICE_TYPE} with NO actor (`actorId` and `actorName` are `''`, as the strike
 * ladder's notices) whose `meta` is a {@link ModerationNoticeMeta}. It is in-app only: no push, so
 * nothing interrupts; the client words it in the reader's locale.
 *
 * WHO IS NOT TOLD (the entry's list): a place owner's silent hide of a comment (decision 15), an
 * auto-hide (no journal row, nobody acted), a moderation read, a live cut (told by the ladder - one
 * notice, not two). Only `platform` and `moderator` acts notify: the owner's own act is not moderation.
 * docs/wiki/moderation-and-blocking.md#the-notice-of-a-moderation-act.
 */

const logger = new Logger('ModerationNotice');

/** The bell type of this notice. */
export const MODERATION_NOTICE_TYPE = 'moderation_notice';

/**
 * What the person is told was done: their content hidden, deleted, their account muted, or their bio
 * `erased` (decision 16, told by {@link noticeBioErased}, not from a journal row).
 */
export type NoticeAction = 'hidden' | 'deleted' | 'muted' | 'erased';

/** What it was done to. A `reel` and a `replay` are posts of those kinds. */
export type NoticeSubject = 'post' | 'reel' | 'replay' | 'comment' | 'account';

/**
 * The kind of place that acted. No actor, whatever the kind. `moderation` is the NEUTRAL kind: no
 * place resolved for a moderator's row (a gap in the backwards reading, logged as an error). The
 * notice then says "moderation", never a BDE that did not act.
 */
export type NoticePlaceKind = 'platform' | 'bde' | 'institution' | 'moderation';

/**
 * The stored facts of the notice, read by the client. `placeName` is the BDE's or the institution's
 * name (null for the platform); `reason` is the moderator's reason CODE (the one reason list of
 * `frontend/src/lib/moderation/reasons.ts`) when the act carried one, `note` their words after it.
 * `openable` is true when the person may open their own hidden post read-only.
 */
export interface ModerationNoticeMeta {
  action: NoticeAction;
  subject: NoticeSubject;
  placeKind: NoticePlaceKind;
  placeName: string | null;
  reason: string | null;
  note: string | null;
  openable: boolean;
}

/** The acts that notify, and what each tells. */
export const NOTICE_ACTIONS: Readonly<Record<string, NoticeAction>> = {
  post_hidden: 'hidden',
  post_deleted: 'deleted',
  comment_removed: 'deleted',
  user_muted: 'muted',
};

/** The reason codes a report and a notice share. */
export const REASON_CODES = ['spam', 'harassment', 'inappropriate', 'other'] as const;

/**
 * Whether a note stored as it is would be misread by {@link splitReason}: it is a code, starts with
 * `<code>:`, or starts with the colon that marks a note with no code. ONE test, used by the writer
 * ({@link composeActReason}) and implied by the reader's rules.
 */
function readsAsCoded(text: string): boolean {
  return (
    text.startsWith(':') ||
    REASON_CODES.some((code) => text === code || text.startsWith(`${code}:`))
  );
}

/**
 * The journal reason of a hide, a delete or a comment delete: the code and the moderator's words in
 * the one shape {@link splitReason} reads back (`harassment: said more`, `spam`, or the words alone).
 * Both absent gives `undefined`, so a removal that was given no reason journals none. Words with no
 * code are stored AS THEY ARE (builds before 1.9.0 draw the raw string), except words
 * {@link readsAsCoded} would misread, which get a leading colon: the one form {@link splitReason}
 * never reads a code from.
 */
export function composeActReason(code?: string | null, note?: string | null): string | undefined {
  const words = note?.trim();
  if (code && words) return `${code}: ${words}`;
  if (code) return code;
  if (!words) return undefined;
  return readsAsCoded(words) ? `: ${words}` : words;
}

/**
 * Splits a journal reason into its code and the moderator's words: `harassment: said more`, `spam`,
 * or free text with no code (a mute's reason). Never throws; a text that starts with no code is a note.
 */
export function splitReason(reason: string | null): { code: string | null; note: string | null } {
  const text = reason?.trim();
  if (!text) return { code: null, note: null };
  // `composeActReason` marks a note that would read as coded ({@link readsAsCoded}) with a leading
  // colon, so "other: x" given as a note is never read back as a code.
  if (text.startsWith(':')) return { code: null, note: text.slice(1).trim() || null };
  for (const code of REASON_CODES) {
    if (text === code) return { code, note: null };
    if (text.startsWith(`${code}:`)) {
      const note = text.slice(code.length + 1).trim();
      return { code, note: note || null };
    }
  }
  return { code: null, note: text };
}

type Queryable = Pick<EntityManager, 'query'>;

const MODERATE = String(AssociationPermissionFlag.MODERATE);

/**
 * THE PLACE THAT ACTED, for a `moderator` row: the acting person's own `MODERATE` membership that
 * reaches the act's place - the institution whose place (or publisher) it is, else the BDE governing
 * the place's association (`governingBdeJoinSql`), else, for a person's content or a person, the BDE
 * of a space that person belongs to (`isReaderSpaceSql`). The same reading as the predicates that let
 * the act through, asked backwards: it names the place, and the row it reads is the actor's own
 * membership - which is why the result is the PLACE's name and the actor's id never leaves this query.
 * `$1` actor, `$2` place association, `$3` place person, `$4` publisher association.
 */
const ACTING_PLACE_SQL = `SELECT a.id::text AS id, a.name, a.type
  FROM association_members m JOIN associations a ON a.id = m."associationId"
 WHERE m."userId" = $1 AND (m.permissions & ${MODERATE}) <> 0
   AND ((a.type = 'institution' AND a.id IN ($2::uuid, $4::uuid))
     OR (a.type = 'association' AND (
          ($2::uuid IS NOT NULL AND EXISTS (SELECT 1 FROM associations pc
              ${governingBdeJoinSql('pc', 'pb')} WHERE pc.id = $2::uuid AND pb.id = a.id))
          OR ($2::uuid IS NULL AND $3::text IS NOT NULL AND EXISTS (SELECT 1 FROM spaces s
              JOIN users t ON t.id = $3::text
             WHERE s."bdeAssociationId" = a.id AND ${isReaderSpaceSql('s', 't')}
               AND ${governorIsAnAssociationSql('s."bdeAssociationId"')})))))
 ORDER BY (a.id IN ($2::uuid, $4::uuid)) DESC, a.name LIMIT 1`;

/** What the journal knows of the row it just wrote: the notice's whole input. */
export interface JournalRowFacts {
  act: string;
  actedAs: string;
  actorId: string;
  targetKind: string;
  targetId: string;
  /** The post a comment sits under. */
  parentId: string | null;
  placeAssociationId: string | null;
  placeAuthorId: string | null;
  publisherAssociationId: string | null;
  reason: string | null;
}

/** The place that acted, by the row's `actedAs`; null when nothing names one (never the case for staff). */
async function actingPlace(
  db: Queryable,
  row: JournalRowFacts
): Promise<{ kind: NoticePlaceKind; name: string | null }> {
  if (row.actedAs === 'platform') return { kind: 'platform', name: null };
  const rows: { id: string; name: string; type: string }[] = await db.query(ACTING_PLACE_SQL, [
    row.actorId,
    row.placeAssociationId,
    row.placeAuthorId,
    row.publisherAssociationId,
  ]);
  const found = rows[0];
  if (found) {
    return { kind: found.type === 'institution' ? 'institution' : 'bde', name: found.name };
  }
  // The actor's authority was read by the act's own predicate a moment ago, so this is a gap in the
  // backwards reading, not a path: it is reported as an ERROR and the notice still goes out under the
  // neutral kind - it never invents a BDE.
  logger.error(
    `[NOTICE] ${row.act} on ${row.targetKind} ${row.targetId.slice(0, 12)}: no acting place resolved for a moderator row - the notice names no place`
  );
  return { kind: 'moderation', name: null };
}

/** The subject of a post-kind target: its post kind, read while the row still stands. */
async function subjectOf(db: Queryable, row: JournalRowFacts): Promise<NoticeSubject> {
  if (row.targetKind === 'comment') return 'comment';
  if (row.targetKind === 'user') return 'account';
  const rows: { kind: string | null }[] = await db.query(
    `SELECT kind FROM posts WHERE id = ${asUuidOrNullSql('$1::text')}`,
    [row.targetId]
  );
  const kind = rows[0]?.kind;
  return kind === 'reel' || kind === 'replay' ? kind : 'post';
}

/**
 * THE SWITCH OF THE PERSON TOLD (charter, principle 3: each type of notification is switched off in
 * one gesture): the candidates whose "Modération" category is on. The act itself and its journal row
 * stand either way - only the telling is theirs to refuse.
 */
async function recipientsOfModerationCategory(
  db: Queryable,
  candidates: readonly string[]
): Promise<string[]> {
  if (candidates.length === 0) return [];
  const rows = (await db.query(
    `SELECT u.id FROM unnest($1::text[]) AS u(id)
      WHERE NOT ${inAppCategoryOffSql('u.id', `'${MODERATION_CATEGORY}'`)}`,
    [candidates]
  )) as { id: string }[];
  return rows.map((r) => r.id);
}

/** The place kinds a caller may name; anything else reads as the neutral kind. */
const PLACE_KINDS: readonly NoticePlaceKind[] = ['platform', 'bde', 'institution', 'moderation'];

/** A place as it travels between the two services: what acted, never who. */
export interface ActingPlace {
  kind: NoticePlaceKind;
  name: string | null;
}

/**
 * The place a BDE moderator acts from over a PERSON, read at ACT time and handed to core-service with
 * the scope verdict (`may-moderate`): the BDE of a space the person belongs to (`actingPlace`, the same
 * backwards reading as the journal's). An unresolvable place is an ERROR there - a gap, never a path - and
 * answers the neutral kind. Read once, when the authority is proven: the telling, possibly retried days
 * later, never re-resolves a membership that may have changed.
 */
export async function actingPlaceOfPersonAct(
  db: Queryable,
  moderatorId: string,
  targetUserId: string
): Promise<ActingPlace> {
  return actingPlace(db, {
    act: 'bio_erased',
    actedAs: 'moderator',
    actorId: moderatorId,
    targetKind: 'user',
    targetId: targetUserId,
    parentId: null,
    placeAssociationId: null,
    placeAuthorId: targetUserId,
    publisherAssociationId: null,
    reason: null,
  });
}

/**
 * Writes the notice of a bio a moderator ERASED (decision 16: "the person is told (decision 14)").
 * core-service commits the erasure (`bio_erasures`) and asks for this over the internal channel, so
 * the notice cannot join the erasure's transaction; it is made safe to ask twice instead.
 *
 * IDEMPOTENT FROM THE SCHEMA: the bell row carries `meta.erasureId`, the `bio_erasures` row id, under a
 * partial UNIQUE index (migration 200); the insert is `ON CONFLICT DO NOTHING`, so a retry after a lost
 * answer, or two at once in separate transactions, write one row (the loser waits for the winner's
 * commit, then answers `already`). The PLACE is the one captured when the erasure was made (`place`):
 * the platform for a platform admin, else the BDE of a space the person belonged to. The reason the
 * moderator gave is the `note`. NEVER the actor: no actor id reaches this function, and the row's
 * `actorId`/`actorName` are `''`. In the caller's transaction.
 *
 * @returns `told` when a row was written; `already` when this erasure was told before; `skipped` -
 *   a verdict that closes the question - when the person's "Modération" category is off or they have no
 *   account here (nobody to tell).
 */
export async function noticeBioErased(
  db: Queryable,
  input: {
    erasureId: string;
    targetUserId: string;
    place: { kind: string; name: string | null } | null;
    reason: string | null;
  }
): Promise<'told' | 'already' | 'skipped'> {
  const { erasureId, targetUserId } = input;
  // `users` is the one table core-service writes at every sign-in, which this service reads: a missing
  // row is an account that is gone (an erased account takes its `bio_erasures` rows with it), not a row
  // not yet mirrored - so there is nobody left to tell and the question is rightly closed.
  const known = (await db.query(`SELECT 1 FROM users WHERE id = $1`, [targetUserId])) as unknown[];
  if (known.length === 0) {
    logger.log(`[NOTICE] bio erasure ${erasureId.slice(0, 8)}: no account, nobody told`);
    return 'skipped';
  }
  if ((await recipientsOfModerationCategory(db, [targetUserId])).length === 0) {
    logger.debug(`[NOTICE] bio erasure ${erasureId.slice(0, 8)}: category off, nobody told`);
    return 'skipped';
  }
  const kind = PLACE_KINDS.find((k) => k === input.place?.kind) ?? 'moderation';
  if (kind === 'moderation' && input.place?.kind !== 'moderation') {
    logger.debug(
      `[NOTICE] bio erasure ${erasureId.slice(0, 8)}: no place was captured, the notice says "moderation"`
    );
  }
  const meta = {
    action: 'erased',
    subject: 'account',
    placeKind: kind,
    placeName: kind === 'bde' || kind === 'institution' ? (input.place?.name ?? null) : null,
    reason: null,
    note: input.reason?.trim() || null,
    openable: false,
    erasureId,
  };
  const written = (await db.query(
    `INSERT INTO post_notifications ("recipientId", type, "postId", "actorId", "actorName", text, meta)
     VALUES ($1, $2, $3, '', '', '', $4::jsonb)
     ON CONFLICT ((meta->>'erasureId')) WHERE type = 'moderation_notice' AND meta->>'erasureId' IS NOT NULL
     DO NOTHING RETURNING 1`,
    [targetUserId, MODERATION_NOTICE_TYPE, targetUserId, JSON.stringify(meta)]
  )) as unknown[];
  if (written.length === 0) {
    logger.debug(`[NOTICE] bio erasure ${erasureId.slice(0, 8)}: already told`);
    return 'already';
  }
  logger.log(`[NOTICE] bio erasure ${erasureId.slice(0, 8)}: told, place=${kind}`);
  return 'told';
}

/**
 * Writes the notice of one journal row to each of `told` (the person the act was aimed at). A no-op for
 * an act that does not notify, for an owner's or author's act, and for the actor themselves. In the
 * caller's transaction; throws what the insert throws, so the act rolls back with it - a moderation
 * act is never committed with a notice owed and lost.
 *
 * @param told the accounts to tell: for a post or a live, its author (the place's `placeAuthorId`);
 *   for a person, themselves; for a comment, its writer(s), which only the caller knows.
 */
export async function noticeFromJournal(
  db: Queryable,
  row: JournalRowFacts,
  told: readonly (string | null | undefined)[]
): Promise<number> {
  const action = NOTICE_ACTIONS[row.act];
  if (!action) return 0;
  if (row.actedAs !== 'platform' && row.actedAs !== 'moderator') return 0;
  const candidates = [...new Set(told.filter((id): id is string => !!id && id !== row.actorId))];
  const recipients = await recipientsOfModerationCategory(db, candidates);
  if (recipients.length === 0) {
    logger.debug(
      `[NOTICE] ${row.act} on ${row.targetKind} ${row.targetId.slice(0, 12)}: nobody to tell (${candidates.length} candidate(s), category off or none)`
    );
    return 0;
  }
  const place = await actingPlace(db, row);
  const subject = await subjectOf(db, row);
  const { code, note } = splitReason(row.reason);
  const meta: ModerationNoticeMeta = {
    action,
    subject,
    placeKind: place.kind,
    placeName: place.name,
    reason: code,
    note,
    // A reel is gone within a month, and its notice outlives it: no link that would go dead.
    openable: action === 'hidden' && subject === 'post',
  };
  // `postId` is the post the notice is about (a hidden post's own id; the post a comment sat under;
  // the muted account's id): the bell row opens it only while `meta.openable`.
  const postId = row.targetKind === 'comment' ? (row.parentId ?? row.targetId) : row.targetId;
  for (const recipientId of recipients) {
    await db.query(
      `INSERT INTO post_notifications ("recipientId", type, "postId", "actorId", "actorName", text, meta)
       VALUES ($1, $2, $3, '', '', $4, $5::jsonb)`,
      [recipientId, MODERATION_NOTICE_TYPE, postId, code ?? '', JSON.stringify(meta)]
    );
  }
  logger.log(
    `[NOTICE] ${row.act} on ${row.targetKind} ${row.targetId.slice(0, 12)}: ${recipients.length} told, place=${place.kind}`
  );
  return recipients.length;
}
