import type { Logger } from '@nestjs/common';
import type { EntityManager } from 'typeorm';
import { holdsCoupleSql } from '../spaces/reader-spaces';

/**
 * The rows an `UPDATE`/`DELETE ... RETURNING` answered. node-postgres hands those through TypeORM as
 * `[rows, affectedCount]` and a `SELECT`/`INSERT` as the plain rows, so a caller that iterates the raw
 * answer of a `DELETE` would loop over `[rows, count]`.
 */
export function returnedRows<T>(raw: unknown): T[] {
  if (
    Array.isArray(raw) &&
    raw.length === 2 &&
    Array.isArray(raw[0]) &&
    typeof raw[1] === 'number'
  ) {
    return raw[0] as T[];
  }
  return raw as T[];
}

/** What removing one couple touches, counted before (the dialog) and applied by {@link cleanupCouple}. */
export interface CoupleImpact {
  /** Audience rules naming EXACTLY this formation and this campus: deleted. */
  rules: number;
  /** Rules with a NULL side that still reach this couple: KEPT (they reach other couples too). */
  rulesKept: number;
  /** Nominative read grants on exactly this cell: revoked. */
  grants: number;
  /** The space's governor (association id), cleared; null when it had none. */
  governor: string | null;
  /**
   * Accounts HOLDING this couple (`holdsCoupleSql`: an entry naming the formation on this campus, or a
   * legacy entry with no campus on the account's campus): left with no space for it.
   */
  users: number;
  /** Agenda subscriptions whose selection is EXACTLY this couple: deleted (a NULL side is kept). */
  subscriptions: number;
  /** Month projects linked to the space AND to another one: only the link goes. */
  monthLinks: number;
  /** Pins of posts in this space that the post keeps elsewhere: only the pin goes. */
  pins: number;
  /** Institution events and posts whose reach names this space AND another: the entry is removed. */
  reachCleaned: number;
  /** REFUSES the removal: poster maps attached to the space. */
  posterMaps: number;
  /** REFUSES: month projects whose ONLY space is this one (the hourly reconcile would delete them). */
  monthProjectsLost: number;
  /** REFUSES: posts whose ONLY pin is in this space. */
  pinsLost: number;
  /** REFUSES: institution events and posts whose reach is ONLY this space (a reach is never empty). */
  reachLost: number;
}

/** The kinds of content that refuse a removal, with how many of each (zero ones left out). */
export function removalBlockers(impact: CoupleImpact): Record<string, number> {
  const all: Record<string, number> = {
    posterMaps: impact.posterMaps,
    monthProjects: impact.monthProjectsLost,
    pins: impact.pinsLost,
    reach: impact.reachLost,
  };
  return Object.fromEntries(Object.entries(all).filter(([, n]) => n > 0));
}

const REACH_ELEMENT = `jsonb_build_array(jsonb_build_object('formation', $1::text, 'campus', $2::text))`;

/** Counts what removing (`formation`, `campus`) would touch. Read-only. */
export async function coupleImpact(
  db: Pick<EntityManager, 'query'>,
  formation: string,
  campus: string
): Promise<CoupleImpact> {
  const [row] = (await db.query(
    `WITH sp AS (SELECT id FROM spaces WHERE formation = $1 AND campus = $2)
     SELECT
       (SELECT count(*) FROM association_audiences WHERE formation = $1 AND campus = $2) AS rules,
       (SELECT count(*) FROM association_audiences
         WHERE (formation = $1 AND campus IS NULL) OR (formation IS NULL AND campus = $2)
            OR (formation IS NULL AND campus IS NULL)) AS rules_kept,
       (SELECT count(*) FROM read_grants WHERE formation = $1 AND campus = $2) AS grants,
       (SELECT "bdeAssociationId" FROM spaces WHERE formation = $1 AND campus = $2) AS governor,
       (SELECT count(*) FROM users u WHERE ${holdsCoupleSql('u', '$1::text', '$2::text')}) AS users,
       (SELECT count(*) FROM agenda_subscriptions WHERE formation = $1 AND campus = $2) AS subscriptions,
       (SELECT count(*) FROM calendar_month_project_spaces l WHERE l."spaceId" IN (SELECT id FROM sp)
         AND EXISTS (SELECT 1 FROM calendar_month_project_spaces o
                      WHERE o."projectId" = l."projectId" AND o."spaceId" <> l."spaceId")) AS month_links,
       (SELECT count(*) FROM calendar_month_project_spaces l WHERE l."spaceId" IN (SELECT id FROM sp)
         AND NOT EXISTS (SELECT 1 FROM calendar_month_project_spaces o
                          WHERE o."projectId" = l."projectId" AND o."spaceId" <> l."spaceId")) AS month_lost,
       (SELECT count(*) FROM post_space_pins p WHERE p.space_id IN (SELECT id FROM sp)
         AND EXISTS (SELECT 1 FROM post_space_pins o
                      WHERE o.post_id = p.post_id AND o.space_id <> p.space_id)) AS pins,
       (SELECT count(*) FROM post_space_pins p WHERE p.space_id IN (SELECT id FROM sp)
         AND NOT EXISTS (SELECT 1 FROM post_space_pins o
                          WHERE o.post_id = p.post_id AND o.space_id <> p.space_id)) AS pins_lost,
       (SELECT count(*) FROM association_calendar_events
         WHERE "reachSpaces" @> ${REACH_ELEMENT} AND jsonb_array_length("reachSpaces") > 1)
       + (SELECT count(*) FROM posts
         WHERE "reachSpaces" @> ${REACH_ELEMENT} AND jsonb_array_length("reachSpaces") > 1) AS reach_cleaned,
       (SELECT count(*) FROM association_calendar_events
         WHERE "reachSpaces" @> ${REACH_ELEMENT} AND jsonb_array_length("reachSpaces") = 1)
       + (SELECT count(*) FROM posts
         WHERE "reachSpaces" @> ${REACH_ELEMENT} AND jsonb_array_length("reachSpaces") = 1) AS reach_lost,
       (SELECT count(*) FROM poster_projects p WHERE p."spaceId" IN (SELECT id FROM sp)) AS poster_maps`,
    [formation, campus]
  )) as Record<string, string | null>[];
  return {
    rules: Number(row.rules),
    rulesKept: Number(row.rules_kept),
    grants: Number(row.grants),
    governor: row.governor ?? null,
    users: Number(row.users),
    subscriptions: Number(row.subscriptions),
    monthLinks: Number(row.month_links),
    pins: Number(row.pins),
    reachCleaned: Number(row.reach_cleaned),
    posterMaps: Number(row.poster_maps),
    monthProjectsLost: Number(row.month_lost),
    pinsLost: Number(row.pins_lost),
    reachLost: Number(row.reach_lost),
  };
}

/**
 * "AUTORISER ET NETTOYER" (owner, 2026-12-24): removes the couple and what named exactly it, inside the
 * caller's transaction, one journal line and one log line per deletion.
 *
 * - the audience rules `(formation, campus)` of this exact couple are deleted; a rule with a NULL side
 *   is NOT touched (it still reaches other couples - the foreign key's `MATCH SIMPLE` agrees);
 * - the nominative read grants on this exact cell are revoked (journaled in `read_grant_journal` too);
 * - the agenda subscriptions whose selection is exactly this couple are deleted (a NULL side is kept);
 * - an institution event or post that reaches this space AND another loses the entry (the pair
 *   removed from its `reachSpaces`); one that reaches ONLY this space refuses the removal;
 * - the space's governor is cleared (a `dependency_journal` line, source `grid`);
 * - the space row, then the couple, are deleted; the accounts holding the couple keep their profile
 *   and simply have no space for it.
 *
 * NEVER DELETES CONTENT SILENTLY: the foreign keys of the space cascade into the month projects' links
 * and the post pins, and the hourly reconcile then deletes a month project left with no space, media
 * included. So the CALLER refuses ({@link removalBlockers}) while a poster map, a month project, a post
 * pin or a reach would lose its LAST space; what is left (a second space keeps it) is unlinked here,
 * counted in the journal line.
 *
 * The migration 248 (held) performs the same steps in SQL for the four couples the owner removed; the
 * integration test of that file runs both on the same fixtures.
 */
export async function cleanupCouple(
  m: EntityManager,
  formation: string,
  campus: string,
  actor: string | null,
  source: 'admin' | 'migration-248',
  logger: Logger
): Promise<void> {
  const journal = (action: string, detail: Record<string, unknown>) =>
    m.query(
      `INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
       VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
      [actor, source, action, formation, campus, JSON.stringify(detail)]
    );

  const rules = returnedRows<{ associationId: string }>(
    await m.query(
      `DELETE FROM association_audiences WHERE formation = $1 AND campus = $2 RETURNING "associationId"`,
      [formation, campus]
    )
  );
  for (const r of rules) {
    logger.log(`[grid] rule ${formation}:${campus} of ${r.associationId} deleted with its couple`);
    await journal('rule_deleted', { associationId: r.associationId });
  }

  const grants = returnedRows<{ user_id: string }>(
    await m.query(
      `DELETE FROM read_grants WHERE formation = $1 AND campus = $2 RETURNING user_id`,
      [formation, campus]
    )
  );
  for (const g of grants) {
    logger.log(`[grid] read grant ${formation}:${campus} revoked with its couple`);
    await m.query(
      `INSERT INTO read_grant_journal (user_id, campus, formation, action, actor)
       VALUES ($1, $2, $3, 'revoke', $4)`,
      [g.user_id, campus, formation, actor ?? source]
    );
    await journal('grant_revoked', {});
  }

  const subscriptions = returnedRows<{ id: string }>(
    await m.query(
      `DELETE FROM agenda_subscriptions WHERE formation = $1 AND campus = $2 RETURNING id`,
      [formation, campus]
    )
  );
  if (subscriptions.length > 0) {
    logger.log(
      `[grid] ${subscriptions.length} agenda subscription(s) ${formation}:${campus} deleted with their couple`
    );
    await journal('subscriptions_deleted', { count: subscriptions.length });
  }

  const reachCleaned: Record<string, number> = {};
  for (const table of ['association_calendar_events', 'posts']) {
    const cleaned = returnedRows<{ id: string }>(
      await m.query(
        `UPDATE ${table} SET "reachSpaces" = (
           SELECT jsonb_agg(el) FROM jsonb_array_elements("reachSpaces") el
            WHERE NOT (el ->> 'formation' = $1 AND el ->> 'campus' = $2))
          WHERE "reachSpaces" @> ${REACH_ELEMENT} AND jsonb_array_length("reachSpaces") > 1
          RETURNING id`,
        [formation, campus]
      )
    );
    reachCleaned[table] = cleaned.length;
    if (cleaned.length > 0) {
      logger.log(
        `[grid] ${cleaned.length} row(s) of ${table} lose ${formation}:${campus} from their reach`
      );
      await journal('reach_cleaned', { table, count: cleaned.length });
    }
  }

  const [space] = (await m.query(
    `SELECT id, "bdeAssociationId" AS governor FROM spaces WHERE formation = $1 AND campus = $2 FOR UPDATE`,
    [formation, campus]
  )) as { id: string; governor: string | null }[];
  let monthLinks = 0;
  let pins = 0;
  if (space) {
    monthLinks = returnedRows<unknown>(
      await m.query(`DELETE FROM calendar_month_project_spaces WHERE "spaceId" = $1 RETURNING 1`, [
        space.id,
      ])
    ).length;
    pins = returnedRows<unknown>(
      await m.query(`DELETE FROM post_space_pins WHERE space_id = $1 RETURNING 1`, [space.id])
    ).length;
    if (monthLinks + pins > 0) {
      logger.log(
        `[grid] ${formation}:${campus}: ${monthLinks} month link(s) and ${pins} pin(s) unlinked (each kept by another space)`
      );
      await journal('links_unlinked', { monthLinks, pins });
    }
  }
  if (space?.governor) {
    logger.log(`[grid] governor of ${formation}:${campus} cleared with its couple`);
    await m.query(`UPDATE spaces SET "bdeAssociationId" = NULL WHERE id = $1`, [space.id]);
    await m.query(
      `INSERT INTO dependency_journal (subject_kind, subject_id, from_id, to_id, actor, source)
       VALUES ('space', $1, $2, NULL, $3, 'grid')`,
      [space.id, space.governor, actor]
    );
    await journal('governor_cleared', { associationId: space.governor });
  }
  if (space) await m.query(`DELETE FROM spaces WHERE id = $1`, [space.id]);

  await m.query(`DELETE FROM formation_campuses WHERE formation = $1 AND campus = $2`, [
    formation,
    campus,
  ]);
  logger.log(`[grid] couple ${formation}:${campus} removed`);
  await journal('couple_detached', {
    rules: rules.length,
    grants: grants.length,
    governor: space?.governor ?? null,
    subscriptions: subscriptions.length,
    monthLinks,
    pins,
    reachCleaned,
  });
}

/**
 * How many forms still NAME `formation` as a value of a criterion: a question's or a submit condition's
 * `{ formation: { values } }`, or a price grid's dimension `{ kind: 'formation', buckets: [{ values }] }`
 * (`pricing/validate.ts`). Deleting the formation under them would leave a condition no profile can meet
 * (a question nobody sees, a price tier nobody falls in), so `deleteFormation` REFUSES while this is
 * non-zero and the admin edits the forms first: a silent edit of a form is worse than a refusal.
 */
export async function formsNamingFormation(
  db: Pick<EntityManager, 'query'>,
  formation: string
): Promise<number> {
  const named = (column: string) =>
    `(jsonb_path_exists(${column}, 'lax $.** ? (@.formation.values[*] == $f)', jsonb_build_object('f', $1::text))
      OR jsonb_path_exists(${column}, 'lax $.** ? (@.kind == "formation" && @.buckets[*].values[*] == $f)', jsonb_build_object('f', $1::text)))`;
  const [row] = (await db.query(
    `SELECT count(*) AS n FROM forms
      WHERE ${named('items')} OR ${named('"priceMatrix"')} OR ${named('"submitCondition"')}`,
    [formation]
  )) as { n: string }[];
  return Number(row?.n ?? 0);
}
