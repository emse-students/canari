import { lockEventSlices } from '../spaces/event-slices-lock';
import {
  eventsAffectedBy,
  recomputeEventSummaries,
  reopenAfterSpaceAdded,
} from '../associations/event-decisions';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { RedisService } from '../common/redis/redis.service';
import { invalidatePostListCache } from '../posts/post-list-cache';
import {
  cleanupCouple,
  type CoupleImpact,
  coupleImpact,
  formsNamingFormation,
  removalBlockers,
  returnedRows,
} from './grid-cleanup';
import { GridPublisher } from './grid-publisher';
import { type Grid, hasCampus, hasCouple, hasFormation, loadGrid } from './grid';

/** The typed codes a grid write answers with (a client reads `code`, never the message). */
export const GRID_ERROR = {
  SLUG_INVALID: 'GRID_SLUG_INVALID',
  LABEL_INVALID: 'GRID_LABEL_INVALID',
  UNKNOWN_CAMPUS: 'GRID_UNKNOWN_CAMPUS',
  UNKNOWN_FORMATION: 'GRID_UNKNOWN_FORMATION',
  UNKNOWN_COUPLE: 'GRID_UNKNOWN_COUPLE',
  COUPLE_EXISTS: 'GRID_COUPLE_EXISTS',
  COUPLE_NOT_ATTACHED: 'GRID_COUPLE_NOT_ATTACHED',
  /** A poster map, a month project, a post pin or an institution reach would lose its last space. */
  COUPLE_HAS_CONTENT: 'GRID_COUPLE_HAS_CONTENT',
  STILL_ATTACHED: 'GRID_STILL_ATTACHED',
  /** Forms still name the formation in a condition or a price grid: edit them first. */
  FORMATION_IN_FORMS: 'GRID_FORMATION_IN_FORMS',
  /** The grid is full: MiConnect's write policy and core's push DTO cap its campuses and formations. */
  LIMIT_REACHED: 'GRID_LIMIT_REACHED',
} as const;

const SLUG = /^[A-Za-z][A-Za-z0-9-]*$/;
const LABEL_MAX = 64;
/** The caps core-service's push DTO enforces (`internal-campus-grid.controller.ts`): a grid past them could never be published. */
export const GRID_MAX_CAMPUSES = 12;
export const GRID_MAX_FORMATIONS = 24;
/** What MiConnect's write policy refuses in a label: C0, DEL, C1 (a tab included) and U+2028/2029. */
const CONTROL_CHARACTER = /[\u0000-\u001F\u007F-\u009F\u2028\u2029]/;
/** The advisory lock serialising pushes (see {@link GridService.pushToMiconnect}). */
const GRID_PUSH_LOCK_SQL = `SELECT pg_advisory_xact_lock(hashtext('campus-grid-push'))`;

/** One journal line as the screen shows it. */
export interface GridJournalLine {
  id: string;
  at: string;
  actor: string | null;
  source: string;
  action: string;
  formation: string | null;
  campus: string | null;
  detail: Record<string, unknown>;
}

/** What the platform settings screen reads: the grid, the profiles outside it, the journal. */
export interface GridOverview {
  /** The last push of the grid into MiConnect (null: none journaled yet): the screen accuses a failure. */
  miconnect: { at: string; ok: boolean; reason: string | null } | null;
  grid: Grid;
  /** Accounts with at least one cursus entry whose couple is not attached (they open no space for it). */
  outsideGrid: number;
  /** Students (a cursus) none of whose entries is an attached couple: no space at all. */
  withoutSpace: number;
  journal: GridJournalLine[];
}

function refusal(code: string, message: string, status: 400 | 404 | 409 = 400) {
  const body = { statusCode: status, code, message };
  if (status === 404) return new NotFoundException(body);
  return status === 409 ? new ConflictException(body) : new BadRequestException(body);
}

/**
 * THE CAMPUS AND FORMATION GRID, as data (WP-D1b, owner 2026-12-24): reads for everyone, writes for
 * the platform admin ONLY (the controller guards it), every write journaled in `grid_journal` in the
 * same transaction as the change. Removing a couple is "Autoriser et nettoyer": see `grid-cleanup.ts`.
 */
@Injectable()
export class GridService implements OnApplicationBootstrap {
  private readonly logger = new Logger(GridService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly redis: RedisService,
    private readonly publisher: GridPublisher
  ) {}

  /**
   * RECONCILES MICONNECT AT START-UP: pushes the current grid once, so a deploy, a MiConnect rebuilt from
   * its blueprints or an earlier failed push never leaves the enrolment on a stale or empty grid. A failure
   * is accused (error log, a journal line) and never stops the boot; the screen's republish button and the
   * daily drift report are the other ways back. Skipped under test, where nothing answers.
   */
  onApplicationBootstrap(): void {
    if (process.env.NODE_ENV === 'test') return;
    this.logger.log('[grid] start-up: reconciling the grid into MiConnect');
    this.pushToMiconnect(null, 'startup').catch((e: unknown) => {
      this.logger.error(
        `[grid] start-up reconcile failed - MiConnect may hold a stale grid: ${e instanceof Error ? e.message : String(e)}`
      );
    });
  }

  /**
   * The admin's "publish again" (or the deploy's push after MiConnect's blueprints, `source` 'deploy'):
   * pushes the current grid, answers the typed 502 when it fails again.
   */
  async republish(actor: string, source: 'admin' | 'deploy' = 'admin'): Promise<void> {
    this.logger.log(`[grid] republish asked (${source})`);
    await this.pushToMiconnect(source === 'deploy' ? null : actor, source);
  }

  /**
   * Pushes the grid as it stands into MiConnect and journals the outcome (`miconnect_pushed` /
   * `miconnect_push_failed`, with the reason), so the settings screen can say whether MiConnect is
   * current. Called AFTER a write has committed: the change is Canari's truth and stays saved when the
   * push fails (the typed 502 says so, and the grid keeps its Canari value).
   */
  private async pushToMiconnect(
    actor: string | null,
    source: 'admin' | 'startup' | 'deploy'
  ): Promise<void> {
    try {
      // READ AND PUBLISH UNDER ONE LOCK: two pushes can never overlap, and each reads the grid only after
      // taking the lock, so the LAST push to run carries the newest committed grid. An older one cannot
      // land after a newer one (no version number needed: the order of the lock IS the order of the
      // writes, since every write commits before it pushes). The transaction-scoped lock is released
      // with the transaction, success or not, so no pooled connection can keep it.
      const result = await this.dataSource.transaction(async (m) => {
        await m.query(GRID_PUSH_LOCK_SQL);
        return this.publisher.publish(await loadGrid(m));
      });
      if (result.pushed) await this.journalPush(actor, source, 'miconnect_pushed', {});
    } catch (e: unknown) {
      const reason = (e as { getResponse?: () => { reason?: string } })?.getResponse?.().reason;
      await this.journalPush(actor, source, 'miconnect_push_failed', {
        reason: reason ?? 'unknown',
      });
      this.logger.error(
        `[grid] push to MiConnect failed (${reason ?? 'unknown'}), source ${source}`
      );
      throw e;
    }
  }

  private async journalPush(
    actor: string | null,
    source: string,
    action: string,
    detail: Record<string, unknown>
  ): Promise<void> {
    try {
      await this.dataSource.query(
        `INSERT INTO grid_journal (actor, source, action, detail) VALUES ($1, $2, $3, $4::jsonb)`,
        [actor, source, action, JSON.stringify(detail)]
      );
    } catch (e: unknown) {
      this.logger.error(
        `[grid] the push outcome (${action}) could not be journaled: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /** The grid as it stands. */
  async read(): Promise<Grid> {
    return loadGrid(this.dataSource);
  }

  /** The grid plus the outside-grid counters and the last journal lines (platform admin). */
  async overview(journalLimit = 100): Promise<GridOverview> {
    this.logger.debug('[grid] overview');
    const grid = await this.read();
    // An entry's campus is its own key, or - for a LEGACY entry with no key - the account's (the same
    // reading as `holdsCoupleSql` and the reader spaces): before core-053 every entry is legacy.
    const [counts] = (await this.dataSource.query(
      `WITH entries AS (
         SELECT u.id,
                EXISTS (SELECT 1 FROM formation_campuses fc
                         WHERE fc.formation = e.value ->> 'formation'
                           AND fc.campus = CASE WHEN e.value ? 'campus' THEN e.value ->> 'campus' ELSE u.campus END) AS attached
           FROM users u, jsonb_array_elements(
                  CASE WHEN jsonb_typeof(u.cursus) = 'array' THEN u.cursus ELSE '[]'::jsonb END) AS e(value)
          WHERE jsonb_typeof(e.value) = 'object'
       )
       SELECT count(DISTINCT id) FILTER (WHERE NOT attached) AS outside,
              count(DISTINCT id) - count(DISTINCT id) FILTER (WHERE attached) AS without_space
         FROM entries`
    )) as { outside: string; without_space: string }[];
    const rows = (await this.dataSource.query(
      `SELECT id, at, actor, source, action, formation, campus, detail
         FROM grid_journal ORDER BY at DESC, id DESC LIMIT $1`,
      [journalLimit]
    )) as (Omit<GridJournalLine, 'id' | 'at'> & { id: string; at: Date })[];
    const [push] = (await this.dataSource.query(
      `SELECT at, action, detail FROM grid_journal
        WHERE action IN ('miconnect_pushed', 'miconnect_push_failed') ORDER BY at DESC, id DESC LIMIT 1`
    )) as { at: Date; action: string; detail: { reason?: string } }[];
    return {
      miconnect: push
        ? {
            at: new Date(push.at).toISOString(),
            ok: push.action === 'miconnect_pushed',
            reason: push.detail?.reason ?? null,
          }
        : null,
      grid,
      outsideGrid: Number(counts?.outside ?? 0),
      withoutSpace: Number(counts?.without_space ?? 0),
      journal: rows.map((r) => ({ ...r, id: String(r.id), at: new Date(r.at).toISOString() })),
    };
  }

  /** What detaching the couple would delete, for the confirmation dialog. */
  async impact(formation: string, campus: string): Promise<CoupleImpact> {
    const grid = await this.read();
    if (!hasCouple(grid, formation, campus)) {
      throw refusal(
        GRID_ERROR.COUPLE_NOT_ATTACHED,
        `${formation} is not attached to ${campus}`,
        404
      );
    }
    this.logger.debug(`[grid] impact ${formation}:${campus}`);
    return coupleImpact(this.dataSource, formation, campus);
  }

  /** Creates or renames a campus (the slug never changes: profiles and rules store it). */
  async upsertCampus(slug: string, label: string, actor: string): Promise<void> {
    this.assertSlug(slug, 32);
    const clean = this.assertLabel(label);
    let changed = true;
    await this.dataSource.transaction(async (m) => {
      const [before] = (await m.query(`SELECT label FROM campuses WHERE slug = $1`, [slug])) as {
        label: string;
      }[];
      if (before?.label === clean) {
        changed = false;
        return;
      }
      if (!before) await this.assertRoom(m, 'campuses', GRID_MAX_CAMPUSES);
      await m.query(
        `INSERT INTO campuses (slug, label, position)
         VALUES ($1, $2, COALESCE((SELECT max(position) + 1 FROM campuses), 0))
         ON CONFLICT (slug) DO UPDATE SET label = EXCLUDED.label`,
        [slug, clean]
      );
      await this.journal(m, actor, before ? 'campus_renamed' : 'campus_created', null, slug, {
        label: clean,
        was: before?.label ?? null,
      });
    });
    this.logger.log(`[grid] campus ${slug} saved by an admin`);
    if (changed) await this.pushToMiconnect(actor, 'admin');
  }

  /** Creates or renames a formation. */
  async upsertFormation(slug: string, label: string, actor: string): Promise<void> {
    this.assertSlug(slug, 16);
    const clean = this.assertLabel(label);
    let changed = true;
    await this.dataSource.transaction(async (m) => {
      const [before] = (await m.query(`SELECT label FROM formations WHERE slug = $1`, [slug])) as {
        label: string;
      }[];
      if (before?.label === clean) {
        changed = false;
        return;
      }
      if (!before) await this.assertRoom(m, 'formations', GRID_MAX_FORMATIONS);
      await m.query(
        `INSERT INTO formations (slug, label, position)
         VALUES ($1, $2, COALESCE((SELECT max(position) + 1 FROM formations), 0))
         ON CONFLICT (slug) DO UPDATE SET label = EXCLUDED.label`,
        [slug, clean]
      );
      await this.journal(m, actor, before ? 'formation_renamed' : 'formation_created', slug, null, {
        label: clean,
        was: before?.label ?? null,
      });
    });
    this.logger.log(`[grid] formation ${slug} saved by an admin`);
    if (changed) await this.pushToMiconnect(actor, 'admin');
  }

  /** Attaches a formation to a campus: the couple exists and its space is created, ungoverned. */
  async attach(formation: string, campus: string, actor: string): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      await lockEventSlices(m);
      const grid = await loadGrid(m);
      if (!hasFormation(grid, formation)) {
        throw refusal(GRID_ERROR.UNKNOWN_FORMATION, `Unknown formation: ${formation}`, 404);
      }
      if (!hasCampus(grid, campus)) {
        throw refusal(GRID_ERROR.UNKNOWN_CAMPUS, `Unknown campus: ${campus}`, 404);
      }
      if (hasCouple(grid, formation, campus)) {
        throw refusal(
          GRID_ERROR.COUPLE_EXISTS,
          `${formation} is already attached to ${campus}`,
          409
        );
      }
      await m.query(`INSERT INTO formation_campuses (formation, campus) VALUES ($1, $2)`, [
        formation,
        campus,
      ]);
      const inserted = (await m.query(
        `INSERT INTO spaces (formation, campus) VALUES ($1, $2) ON CONFLICT (formation, campus) DO NOTHING RETURNING id`,
        [formation, campus]
      )) as unknown;
      // node-postgres answers an INSERT ... RETURNING through TypeORM as the rows themselves.
      const [created] = (
        Array.isArray(inserted) && Array.isArray(inserted[0]) ? inserted[0] : inserted
      ) as {
        id: string;
      }[];
      // WP-E: a NEW space is ungoverned, so it joins the platform admin's slice of every live event whose
      // ceiling reaches it - that slice GAINED a space, its validation is spent and it is asked again.
      if (created) {
        const reopened = await reopenAfterSpaceAdded(
          m,
          created.id,
          formation,
          campus,
          'space_added'
        );
        if (reopened.size > 0) {
          this.logger.warn(
            `[EVENT_SLICE] couple ${formation}:${campus} attached: ${reopened.size} live event(s) re-asked of the platform admin's slice`
          );
        }
      }
      await this.journal(m, actor, 'couple_attached', formation, campus, {});
    });
    this.logger.log(`[grid] couple ${formation}:${campus} attached by an admin`);
    await this.dropFeedCache();
    await this.pushToMiconnect(actor, 'admin');
  }

  /**
   * Detaches a formation from a campus, cleaning what named exactly that couple (owner, 2026-12-24).
   * CONTENT IS NEVER DELETED SILENTLY: while a poster map, a month project (the hourly reconcile deletes
   * one left with no space, media included), a post pin or an institution's reach would lose its LAST
   * space, the removal refuses with a typed 409 ({@link GRID_ERROR.COUPLE_HAS_CONTENT}) naming what
   * blocks it. What a second space keeps is unlinked and counted in the journal.
   */
  async detach(formation: string, campus: string, actor: string): Promise<CoupleImpact> {
    const impact = await this.dataSource.transaction(async (m) => {
      await lockEventSlices(m);
      const grid = await loadGrid(m);
      if (!hasCouple(grid, formation, campus)) {
        throw refusal(
          GRID_ERROR.COUPLE_NOT_ATTACHED,
          `${formation} is not attached to ${campus}`,
          404
        );
      }
      const before = await coupleImpact(m, formation, campus);
      const blockers = removalBlockers(before);
      if (Object.keys(blockers).length > 0) {
        this.logger.log(
          `[grid] detach ${formation}:${campus} refused: ${JSON.stringify(blockers)} would lose their last space`
        );
        throw new ConflictException({
          statusCode: 409,
          code: GRID_ERROR.COUPLE_HAS_CONTENT,
          blockers,
          message: 'Content would lose its last space: move or delete it first',
        });
      }
      // The summaries of the events that reach the couple follow their slices: re-derived after the space goes.
      const spaceRows = (await m.query(
        `SELECT id FROM spaces WHERE formation = $1 AND campus = $2`,
        [formation, campus]
      )) as { id: string }[];
      const affected = await eventsAffectedBy(
        m,
        spaceRows.map((r) => r.id)
      );
      await cleanupCouple(m, formation, campus, actor, 'admin', this.logger);
      await recomputeEventSummaries(m, affected);
      return before;
    });
    this.logger.log(
      `[grid] couple ${formation}:${campus} detached by an admin: ${impact.rules} rule(s), ${impact.grants} grant(s), governor ${impact.governor ? 'cleared' : 'none'}, ${impact.users} account(s) left without it`
    );
    await this.dropFeedCache();
    await this.pushToMiconnect(actor, 'admin');
    return impact;
  }

  /** Deletes a campus once nothing is attached to it. */
  async deleteCampus(slug: string, actor: string): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      const grid = await loadGrid(m);
      if (!hasCampus(grid, slug)) {
        throw refusal(GRID_ERROR.UNKNOWN_CAMPUS, `Unknown campus: ${slug}`, 404);
      }
      if (grid.formations.some((f) => f.campuses.includes(slug))) {
        throw refusal(
          GRID_ERROR.STILL_ATTACHED,
          'Detach every formation from this campus first',
          409
        );
      }
      // A rule or a grant that names the campus alone (formation NULL) would block the foreign key.
      await this.dropWholeSideRows(m, 'campus', slug, actor);
      await m.query(`DELETE FROM campuses WHERE slug = $1`, [slug]);
      await this.journal(m, actor, 'campus_deleted', null, slug, {});
    });
    this.logger.log(`[grid] campus ${slug} deleted by an admin`);
    await this.dropFeedCache();
    await this.pushToMiconnect(actor, 'admin');
  }

  /** Deletes a formation once nothing is attached to it. */
  async deleteFormation(slug: string, actor: string): Promise<void> {
    await this.dataSource.transaction(async (m) => {
      const grid = await loadGrid(m);
      if (!hasFormation(grid, slug)) {
        throw refusal(GRID_ERROR.UNKNOWN_FORMATION, `Unknown formation: ${slug}`, 404);
      }
      if ((grid.formations.find((f) => f.slug === slug)?.campuses.length ?? 0) > 0) {
        throw refusal(
          GRID_ERROR.STILL_ATTACHED,
          'Detach this formation from every campus first',
          409
        );
      }
      const inForms = await formsNamingFormation(m, slug);
      if (inForms > 0) {
        this.logger.log(
          `[grid] delete of formation ${slug} refused: ${inForms} form(s) name it in a condition or a price grid`
        );
        throw new ConflictException({
          statusCode: 409,
          code: GRID_ERROR.FORMATION_IN_FORMS,
          forms: inForms,
          message: 'Forms still name this formation: edit them first',
        });
      }
      await this.dropWholeSideRows(m, 'formation', slug, actor);
      await m.query(`DELETE FROM formations WHERE slug = $1`, [slug]);
      await this.journal(m, actor, 'formation_deleted', slug, null, {});
    });
    this.logger.log(`[grid] formation ${slug} deleted by an admin`);
    await this.dropFeedCache();
    await this.pushToMiconnect(actor, 'admin');
  }

  /**
   * The rules and grants that name ONLY the retired side (`formation` set, campus NULL or the
   * reverse) are exact on that side and would block the foreign key; they name something that no
   * longer exists, so they go, journaled.
   */
  private async dropWholeSideRows(
    m: EntityManager,
    side: 'campus' | 'formation',
    slug: string,
    actor: string
  ): Promise<void> {
    const rules = returnedRows<{
      associationId: string;
      formation: string | null;
      campus: string | null;
    }>(
      await m.query(
        `DELETE FROM association_audiences WHERE ${side} = $1 RETURNING "associationId", formation, campus`,
        [slug]
      )
    );
    for (const r of rules) {
      this.logger.log(
        `[grid] rule of ${r.associationId} (${r.formation ?? '*'}:${r.campus ?? '*'}) deleted with its ${side}`
      );
      await this.journal(m, actor, 'rule_deleted', r.formation, r.campus, {
        associationId: r.associationId,
      });
    }
    const grants = returnedRows<{ user_id: string; formation: string | null; campus: string }>(
      await m.query(
        `DELETE FROM read_grants WHERE ${side} = $1 RETURNING user_id, formation, campus`,
        [slug]
      )
    );
    for (const g of grants) {
      await m.query(
        `INSERT INTO read_grant_journal (user_id, campus, formation, action, actor) VALUES ($1, $2, $3, 'revoke', $4)`,
        [g.user_id, g.campus, g.formation, actor]
      );
      await this.journal(m, actor, 'grant_revoked', g.formation, g.campus, {});
    }
  }

  /** Refuses a NEW campus or formation once the grid holds the most core-service will accept in a push. */
  private async assertRoom(
    m: EntityManager,
    table: 'campuses' | 'formations',
    max: number
  ): Promise<void> {
    const [row] = (await m.query(`SELECT count(*)::int AS n FROM ${table}`)) as { n: number }[];
    if ((row?.n ?? 0) >= max) {
      this.logger.log(`[grid] ${table} limit (${max}) reached: creation refused`);
      throw refusal(GRID_ERROR.LIMIT_REACHED, `The grid holds at most ${max} ${table}`, 409);
    }
  }

  private assertSlug(slug: string, max: number): void {
    if (typeof slug !== 'string' || slug.length > max || !SLUG.test(slug)) {
      throw refusal(
        GRID_ERROR.SLUG_INVALID,
        `A slug is letters, digits and dashes, at most ${max}`
      );
    }
  }

  private assertLabel(label: unknown): string {
    const clean = typeof label === 'string' ? label.trim() : '';
    if (!clean || clean.length > LABEL_MAX || CONTROL_CHARACTER.test(clean)) {
      this.logger.log('[grid] label refused: empty, too long or holding a control character');
      throw refusal(
        GRID_ERROR.LABEL_INVALID,
        `A label is 1 to ${LABEL_MAX} characters, with no control character or tab`
      );
    }
    return clean;
  }

  private async journal(
    m: EntityManager,
    actor: string,
    action: string,
    formation: string | null,
    campus: string | null,
    detail: Record<string, unknown>
  ): Promise<void> {
    await m.query(
      `INSERT INTO grid_journal (actor, source, action, formation, campus, detail)
       VALUES ($1, 'admin', $2, $3, $4, $5::jsonb)`,
      [actor, action, formation, campus, JSON.stringify(detail)]
    );
  }

  /** Who an association addresses decides each reader's feed page: a grid change drops them all. */
  private async dropFeedCache(): Promise<void> {
    try {
      await invalidatePostListCache(this.redis);
    } catch (e: unknown) {
      this.logger.warn(
        `[grid] feed cache sweep failed - pages stay stale until their TTL: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }
}
