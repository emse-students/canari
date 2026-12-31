import { Logger } from '@nestjs/common';
import { associationArchivedSql } from '../associations/association-archived';
import { associationVisibleToUserSql, eventVisibleToUserSql } from '../spaces/reader-spaces';

/**
 * AN EVENT'S OPENING IS TOLD ONLY TO WHO SEES THE EVENT (owner, 2026-11-13): row `targetId` of kind
 * `kind` (SQL expressions) is not an event, or it is one user row `user` sees by the event's own
 * predicate - an institution's reach (its ticked spaces, its public) included, which the
 * association's visibility alone does not know. The PLAIN predicate: read grants never notify.
 * Asked when the followers are written AND again at the opening, so a reach narrowed in between
 * withdraws the push, and a widening tells nobody new (an edit announces nothing).
 */
function eventOpeningSeenBySql(kind: string, targetId: string, user: string): string {
  return `(${kind} <> 'event' OR ${eventSeenBySql(targetId, user)})`;
}

/** Event row `targetId` exists and user row `user` sees it (`eventVisibleToUserSql`). */
function eventSeenBySql(targetId: string, user: string): string {
  return `EXISTS (SELECT 1 FROM association_calendar_events op_ev
      WHERE op_ev.id = ${targetId} AND ${eventVisibleToUserSql('op_ev', user)})`;
}

/**
 * THE OPENING REMINDERS (engagement WP-4, decision 5d, L9; docs/wiki/engagement.md, "(d) openings
 * for followers - one notice, never two"): who is told that a form, a booking space or an event
 * opens, written as ONE table, `opening_reminders` (migration 151).
 *
 * Two causes write a row, and the unique key `(kind, targetId, userId)` makes them one:
 * - **asked**: the person pressed "Me prévenir" (`askOpening`) - the heads-up five minutes before,
 *   then the opening;
 * - **followed**: the person follows the target's association, written when the target is
 *   PUBLISHED or its opening MOVED (`announceOpeningToFollowers`) - the opening only, so the row is
 *   written with its heads-up already stamped. **A FORM WRITES NONE (owner, 2026-11-17: a form
 *   notifies only the people who pressed its bell; charter principle 3)**: only booking spaces and
 *   events announce to followers, and a follower row an older build wrote for a form is claimed at
 *   the opening and told nothing (`followersTold` is false for a form in `DUE_OPENINGS_SQL`).
 * An ask on a follower's row turns it into an ask and re-arms the heads-up; a follower's row never
 * overwrites an ask (`ON CONFLICT DO NOTHING`). So a follower who also asked has ONE row, ONE claim
 * and ONE push.
 *
 * Plain statements over a manager, not a service: the form, booking and agenda writes call them
 * inside their own transactions, and none of their modules has to import another.
 */

/** What opens. */
export type OpeningKind = 'form' | 'booking' | 'event';

/** Why a person is told: they asked ("Me prévenir"), or they follow the target's association. */
export type OpeningOrigin = 'asked' | 'followed';

/** How long before the opening the asked heads-up goes out. */
export const OPENING_HEADS_UP_MINUTES = 5;

/** Anything that runs a statement - an `EntityManager`, a repository, a transaction's manager. */
export interface Queryable {
  query(sql: string, params?: unknown[]): Promise<unknown>;
}

const logger = new Logger('OpeningReminders');

const short = (id: string) => id.slice(0, 8);

/**
 * The rows a `RETURNING` statement answered. TypeORM answers an `UPDATE` or a `DELETE` as
 * `[rows, affectedCount]` and an `INSERT` or a `SELECT` as the rows alone - read by the shape, so
 * neither is counted as the other.
 */
async function returned(db: Queryable, sql: string, params: unknown[]): Promise<unknown[]> {
  const result = await db.query(sql, params);
  if (!Array.isArray(result)) return [];
  if (result.length === 2 && Array.isArray(result[0]) && typeof result[1] === 'number') {
    return result[0] as unknown[];
  }
  return result;
}

/**
 * THE ASK ("Me prévenir"): the person's row becomes `asked`, at the target's opening, and its
 * heads-up is re-armed while the opening is still to come - exactly what a fresh ask gets, so an
 * ask on a follower's row inside the last five minutes is told at the next tick like any other
 * (found by the integration spec: a first draft re-armed it only beyond five minutes, so the same
 * ask got a heads-up or none depending on whether the reader followed). The OPENING's stamp is
 * re-armed the same way: an ask for an opening still to come is owed that opening, even when the
 * row was told of an earlier one (the target moved ahead after it opened) - the behaviour of the
 * `form_reminders` upsert it replaces (review of #3188, L28). Spelt the same way by migration 152's
 * mirror trigger, which turns an older image's subscribe into this statement during a rolling
 * deploy.
 */
export const ASK_OPENING_SQL = `INSERT INTO opening_reminders AS o
    (kind, "targetId", "userId", "opensAt", origin)
  VALUES ($1, $2::uuid, $3, $4::timestamptz, 'asked')
  ON CONFLICT (kind, "targetId", "userId") DO UPDATE
    SET origin = 'asked',
        "opensAt" = EXCLUDED."opensAt",
        "notified5min" = CASE WHEN EXCLUDED."opensAt" > now() THEN false ELSE o."notified5min" END,
        "notifiedOnOpen" = CASE WHEN EXCLUDED."opensAt" > now() THEN false ELSE o."notifiedOnOpen" END
  RETURNING id`;

/** Records the ask of `userId` for one target opening at `opensAt`. Idempotent. */
export async function askOpening(
  db: Queryable,
  kind: OpeningKind,
  targetId: string,
  userId: string,
  opensAt: Date
): Promise<void> {
  await returned(db, ASK_OPENING_SQL, [kind, targetId, userId, opensAt]);
  logger.log(`[OPENING] ask: ${kind}=${short(targetId)} user=${short(userId)}`);
}

/**
 * Removes the person's row, whatever wrote it: "Ne plus me prévenir" is an answer about THIS target,
 * and a follower who says it is not told of this opening either (lead decision, engagement.md L24).
 * A later move of the opening writes the followers again, them included.
 */
export async function cancelOpening(
  db: Queryable,
  kind: OpeningKind,
  targetId: string,
  userId: string
): Promise<void> {
  const rows = await returned(
    db,
    `DELETE FROM opening_reminders WHERE kind = $1 AND "targetId" = $2::uuid AND "userId" = $3
     RETURNING origin`,
    [kind, targetId, userId]
  );
  logger.log(
    `[OPENING] cancel: ${kind}=${short(targetId)} user=${short(userId)} removed=${rows.length}`
  );
}

/**
 * Whether the person will be told of this target's opening - asked, or as a follower. A FORM tells
 * only who asked (owner, 2026-11-17): a follower row an older build wrote for one is never told, so it
 * does not read as "will be told" - the bell would say "on" for a notice that never comes.
 */
export async function isTold(
  db: Queryable,
  kind: OpeningKind,
  targetId: string,
  userId: string
): Promise<boolean> {
  const rows = await returned(
    db,
    `SELECT 1 FROM opening_reminders WHERE kind = $1 AND "targetId" = $2::uuid AND "userId" = $3
        AND (kind <> 'form' OR origin = 'asked')`,
    [kind, targetId, userId]
  );
  return rows.length > 0;
}

/**
 * THE FOLLOWERS OF `$3` WHO SEE IT, as rows of target `$2` of kind `$1`, opening at `$4` (`now()`
 * when NULL: open at once, claimed at the next tick). The actor `$5` is left out: the member who
 * publishes is not told of their own opening.
 *
 * "Who sees it" is the association's own visibility (`associationVisibleToUserSql`, the PLAIN
 * predicate an entity post's announcement uses: a member anywhere, or anyone its rules reach - read
 * grants never notify), and for an EVENT also the event's own predicate (`eventSeenBySql`, written
 * for that kind only: an institution's reach, owner 2026-11-13); an ARCHIVED association announces
 * nothing. The target's own audience condition (a form's `submitCondition`) is NOT asked: it is a
 * profile predicate evaluated in code against core-service facts, one call per person, and the
 * form's page tells a follower it does not admit (lead decision, engagement.md L25). A booking space WITH an audience is never announced
 * (its caller, `announceSpaceOpening`, writes nothing; L25 as amended). Both are read again at the
 * opening (`DUE_OPENINGS_SQL`, `stillOwed`).
 *
 * `ON CONFLICT DO NOTHING`: a row already there - an ask, or a follower already written - keeps its
 * origin and its stamps, so nobody is told twice.
 */
function announceOpeningToFollowersSql(kind: OpeningKind): string {
  // The event gate is written for an event only: a form's or a booking's statement names no
  // calendar table, so it reads nothing an event-free schema lacks.
  const eventGate = kind === 'event' ? `AND ${eventSeenBySql('$2::uuid', 'op_user')}` : '';
  return `INSERT INTO opening_reminders
    (kind, "targetId", "userId", "opensAt", origin, "notified5min")
  SELECT $1, $2::uuid, op_user.id, COALESCE($4::timestamptz, now()), 'followed', true
    FROM association_follows op_follow
    JOIN associations op_asso ON op_asso.id = op_follow."associationId"
     AND NOT ${associationArchivedSql('op_asso.id')}
    JOIN users op_user ON op_user.id = op_follow."followerUserId"
   WHERE op_follow."associationId" = $3::uuid AND op_user.id <> $5
     AND ${associationVisibleToUserSql('op_asso.id', 'op_user')}
     ${eventGate}
  ON CONFLICT (kind, "targetId", "userId") DO NOTHING
  RETURNING "userId"`;
}

/** What `announceOpeningToFollowers` is told about the target. */
export interface OpeningAnnouncement {
  kind: OpeningKind;
  targetId: string;
  /** The association whose followers are told; a personal target (null) tells nobody. */
  associationId: string | null;
  /** When it opens; null = open at once. */
  opensAt: Date | null;
  /** Who published or moved it - never told of it. */
  actorId: string;
}

/**
 * Writes the followers' rows of one published (or moved) target. Never capped (decision 11: a
 * shotgun opening is outside the daily cap). Returns how many rows it wrote.
 */
export async function announceOpeningToFollowers(
  db: Queryable,
  a: OpeningAnnouncement
): Promise<number> {
  if (!a.associationId) {
    logger.debug(`[OPENING] ${a.kind}=${short(a.targetId)} is personal: no follower to tell`);
    return 0;
  }
  const rows = await returned(db, announceOpeningToFollowersSql(a.kind), [
    a.kind,
    a.targetId,
    a.associationId,
    a.opensAt,
    a.actorId,
  ]);
  logger.log(
    `[OPENING] followers of ${short(a.associationId)} written for ${a.kind}=${short(a.targetId)}: ` +
      `${rows.length} (opens ${a.opensAt ? a.opensAt.toISOString() : 'now'})`
  );
  return rows.length;
}

/**
 * The target's opening MOVED (or was cleared: open at once): every row follows it.
 *
 * - A row not yet told follows the new instant; an asked row's heads-up is re-armed while the new
 *   opening is still to come.
 * - **A row already told is RE-ARMED when the opening moved to an instant still to come** (found on
 *   production, 2026-11-17: a form opened, was moved later, and the real opening told nobody because
 *   the stamp of the first one was spent). The new opening is a different opening, so it is owed.
 *   Moved to now or to the past, a told row stays told: one opening, one push.
 *
 * Every kind goes through here: the asked rows of a form, and the follower rows of an event or a
 * booking space (a form writes no follower row since 2026-11-17, see `announceOpeningToFollowers`).
 */
export async function followOpeningMove(
  db: Queryable,
  kind: OpeningKind,
  targetId: string,
  opensAt: Date | null
): Promise<number> {
  const rows = await returned(
    db,
    `UPDATE opening_reminders
        SET "opensAt" = COALESCE($3::timestamptz, now()),
            "notified5min" = CASE
              WHEN origin = 'asked' AND COALESCE($3::timestamptz, now()) > now()
              THEN false ELSE "notified5min" END,
            "notifiedOnOpen" = CASE
              WHEN COALESCE($3::timestamptz, now()) > now() THEN false ELSE "notifiedOnOpen" END
      WHERE kind = $1 AND "targetId" = $2::uuid
        AND (NOT "notifiedOnOpen" OR COALESCE($3::timestamptz, now()) > now())
      RETURNING id`,
    [kind, targetId, opensAt]
  );
  logger.log(
    `[OPENING] ${kind}=${short(targetId)} moved to ${opensAt ? opensAt.toISOString() : 'now'}: ${rows.length} row(s) follow`
  );
  return rows.length;
}

/**
 * How many people a move of this target's opening would push: the rows not yet told of an opening
 * (a form's legacy follower rows are never told, so they are not counted).
 * Read BEFORE an organiser moves an opening earlier, so the move can name the count and ask first
 * (owner, 2026-11-17, (B); charter principle 3: nobody is told a form is open by a test).
 */
export async function countUntoldOpenings(
  db: Queryable,
  kind: OpeningKind,
  targetId: string
): Promise<number> {
  const rows = await returned(
    db,
    `SELECT 1 FROM opening_reminders
      WHERE kind = $1 AND "targetId" = $2::uuid AND NOT "notifiedOnOpen"
        AND (kind <> 'form' OR origin = 'asked')`,
    [kind, targetId]
  );
  return rows.length;
}

/**
 * The rows owed the HEADS-UP at `$1`: asked forms opening within the next five minutes. Only an ask
 * leaves `notified5min` unset, and only a form can be asked today (`POST /api/forms/:id/remind`).
 *
 * The form and its association are read in the same statement, under the OPENING's rule
 * (`DUE_OPENINGS_SQL`): a form gone (deleted) or of an archived association is selected and
 * claimed, `targetLive` false, told nothing; one merely not live yet (back in draft) is not
 * selected - its heads-up is told if it is live again within the five minutes (second review of
 * #3188).
 */
export const DUE_HEADS_UP_SQL = `SELECT o.id, o.kind, o."targetId", o."userId",
         (f."deletedAt" IS NULL AND f.status = 'published'
           AND NOT ${associationArchivedSql('f."associationId"')}) AS "targetLive",
         f."associationId", f.title AS "targetName", a.name AS "associationName",
         a."logoUrl" AS "associationLogoUrl", a."logoMediaId" AS "associationLogoMediaId"
    FROM opening_reminders o
    LEFT JOIN forms f ON f.id = o."targetId"
    LEFT JOIN associations a ON a.id = f."associationId"
   WHERE o.kind = 'form' AND NOT o."notified5min" AND NOT o."notifiedOnOpen"
     AND o."opensAt" >= $1::timestamptz
     AND o."opensAt" <= $1::timestamptz + make_interval(mins => ${OPENING_HEADS_UP_MINUTES})
     AND (f.id IS NULL OR (f."deletedAt" IS NULL AND f.status = 'published')
          OR f."deletedAt" IS NOT NULL OR ${associationArchivedSql('f."associationId"')})`;

/** One row owed its opening, with what the push needs to know about its target. */
export interface DueOpening {
  id: string;
  kind: OpeningKind;
  targetId: string;
  userId: string;
  origin: OpeningOrigin;
  /**
   * The target is open to readers and its association is not archived. A row is selected while its
   * target is not live only when that is FINAL - the target is gone (deleted) or its association
   * archived - and is then claimed and told nothing; a target that is merely not live YET (a form
   * back in draft, an event sent back to validation) is not selected at all, and its rows are told
   * the tick after it becomes live again (review of #3188).
   */
  targetLive: boolean;
  /**
   * The row is still owed, read at the opening: an ask always; a follower's row only while they
   * still follow the association AND see it (`associationVisibleToUserSql`: a member, or reached by
   * its rules) AND the target may be named to followers (a booking space with no `audience`, L25).
   * Decided once, in the claim's own statement: no write elsewhere has to remember to delete it.
   */
  stillOwed: boolean;
  /** The target's association, if any; its name and logo for the row. */
  associationId: string | null;
  associationName: string | null;
  associationLogoUrl: string | null;
  /** The logo's media id: the only form of it a push picture may carry (`publicMediaIconId`). */
  associationLogoMediaId: string | null;
  /** The form's or event's title, the booking space's name. */
  targetName: string | null;
  /** A booking space reached by its link only: its name never reaches a lock screen (Q-R5). */
  linkOnly: boolean;
  /**
   * A follower's row whose bell on the association is reduced (`lives` or `none`): an opening is
   * neither a post nor a live of its own, so ANY stored reduction withholds the push - the in-app
   * row is still written, as for a post (L26). An ask is never withheld: the person asked.
   */
  bellWithholds: boolean;
}

/**
 * The rows owed the OPENING at `$1`, with their target, its association and the reader read in the
 * same statement as the facts the push is decided on (`targetLive`, `stillOwed`, `bellWithholds`):
 * the state AT THE OPENING decides, once.
 *
 * Selected: a live target; a FINAL one (gone - a deleted form, a deleted space or event - or of an
 * archived association: claimed, told nothing - an archived association pushes nothing, an ask
 * included, as Reservations and the forms hide it). NOT selected: a target not live YET (a form
 * back in draft, an event back in validation) - left for the tick after it is live again, and
 * bounded by the purge of rows past their "expiresAt" (30 days after the opening by default) (`PURGE_STALE_OPENINGS_SQL`).
 */
export const DUE_OPENINGS_SQL = `SELECT o.id, o.kind, o."targetId", o."userId", o.origin,
         (COALESCE(t.live, false) AND NOT ${associationArchivedSql('t."associationId"')}) AS "targetLive",
         COALESCE((o.origin = 'asked' OR (
           t."associationId" IS NOT NULL AND t."followersTold" AND op_user.id IS NOT NULL
           AND EXISTS (SELECT 1 FROM association_follows op_follow
                        WHERE op_follow."followerUserId" = o."userId"
                          AND op_follow."associationId" = t."associationId")
           AND ${associationVisibleToUserSql('t."associationId"', 'op_user')}))
           AND (o.kind <> 'event' OR (op_user.id IS NOT NULL
             AND ${eventOpeningSeenBySql('o.kind', 'o."targetId"', 'op_user')})), false) AS "stillOwed",
         t."associationId", t."linkOnly",
         t.name AS "targetName", a.name AS "associationName", a."logoUrl" AS "associationLogoUrl",
         a."logoMediaId" AS "associationLogoMediaId",
         (o.origin = 'followed' AND t."associationId" IS NOT NULL AND EXISTS (
            SELECT 1 FROM account_bells b
             WHERE b."userId" = o."userId" AND b."targetKind" = 'association'
               AND b."targetId" = t."associationId"::text)) AS "bellWithholds"
    FROM opening_reminders o
    LEFT JOIN LATERAL (
      SELECT f."associationId", f.title AS name, false AS "linkOnly",
             (f."deletedAt" IS NULL AND f.status = 'published') AS live,
             f."deletedAt" IS NOT NULL AS gone, false AS "followersTold"
        FROM forms f WHERE o.kind = 'form' AND f.id = o."targetId"
      UNION ALL
      SELECT s."associationId", s.name, s.discoverability = 'link', true, false,
             (s.audience IS NULL OR s.audience = 'null'::jsonb)
        FROM booking_spaces s WHERE o.kind = 'booking' AND s.id = o."targetId"
      UNION ALL
      SELECT e."associationId", e.title, false, e.status = 'validated', false, true
        FROM association_calendar_events e WHERE o.kind = 'event' AND e.id = o."targetId"
    ) t ON true
    LEFT JOIN associations a ON a.id = t."associationId"
    LEFT JOIN users op_user ON op_user.id = o."userId"
   WHERE NOT o."notifiedOnOpen" AND o."opensAt" <= $1::timestamptz
     AND (t.live IS NULL OR t.live OR t.gone OR ${associationArchivedSql('t."associationId"')})
   ORDER BY o."opensAt"`;

/**
 * The purge (the scheduler's daily GC): every row past its "expiresAt" - stamped by a trigger from the
 * admin's retention setting, 30 days after the opening by default (migration 267) - told, or left
 * untold because its target never became live again (a form left in draft, an event never
 * re-validated). A target published again later writes its followers anew. Answers ONE row, the
 * told and the never-told counts apart: a never-told count that grows is a target that stayed
 * not-live, and the line has to say which.
 */
export const PURGE_STALE_OPENINGS_SQL = `WITH purged AS (
    DELETE FROM opening_reminders
     WHERE "expiresAt" < now()
    RETURNING "notifiedOnOpen")
  SELECT (count(*) FILTER (WHERE "notifiedOnOpen"))::int AS told,
         (count(*) FILTER (WHERE NOT "notifiedOnOpen"))::int AS untold
    FROM purged`;
