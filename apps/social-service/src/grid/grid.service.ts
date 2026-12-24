import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { DataSource, EntityManager } from 'typeorm';
import { RedisService } from '../common/redis/redis.service';
import { invalidatePostListCache } from '../posts/post-list-cache';
import { cleanupCouple, type CoupleImpact, coupleImpact, returnedRows } from './grid-cleanup';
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
  COUPLE_HAS_POSTER_MAP: 'GRID_COUPLE_HAS_POSTER_MAP',
  STILL_ATTACHED: 'GRID_STILL_ATTACHED',
} as const;

const SLUG = /^[A-Za-z][A-Za-z0-9-]*$/;
const LABEL_MAX = 64;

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
export class GridService {
  private readonly logger = new Logger(GridService.name);

  constructor(
    private readonly dataSource: DataSource,
    private readonly redis: RedisService
  ) {}

  /** The grid as it stands. */
  async read(): Promise<Grid> {
    return loadGrid(this.dataSource);
  }

  /** The grid plus the outside-grid counters and the last journal lines (platform admin). */
  async overview(journalLimit = 100): Promise<GridOverview> {
    this.logger.debug('[grid] overview');
    const grid = await this.read();
    const [counts] = (await this.dataSource.query(
      `WITH entries AS (
         SELECT u.id,
                EXISTS (SELECT 1 FROM formation_campuses fc
                         WHERE fc.formation = e.value ->> 'formation'
                           AND fc.campus = e.value ->> 'campus') AS attached
           FROM users u, jsonb_array_elements(
                  CASE WHEN jsonb_typeof(u.cursus) = 'array' THEN u.cursus ELSE '[]'::jsonb END) AS e(value)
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
    return {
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
    await this.dataSource.transaction(async (m) => {
      const [before] = (await m.query(`SELECT label FROM campuses WHERE slug = $1`, [slug])) as {
        label: string;
      }[];
      if (before?.label === clean) return;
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
  }

  /** Creates or renames a formation. */
  async upsertFormation(slug: string, label: string, actor: string): Promise<void> {
    this.assertSlug(slug, 16);
    const clean = this.assertLabel(label);
    await this.dataSource.transaction(async (m) => {
      const [before] = (await m.query(`SELECT label FROM formations WHERE slug = $1`, [slug])) as {
        label: string;
      }[];
      if (before?.label === clean) return;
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
  }

  /** Attaches a formation to a campus: the couple exists and its space is created, ungoverned. */
  async attach(formation: string, campus: string, actor: string): Promise<void> {
    await this.dataSource.transaction(async (m) => {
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
      await m.query(
        `INSERT INTO spaces (formation, campus) VALUES ($1, $2) ON CONFLICT (formation, campus) DO NOTHING`,
        [formation, campus]
      );
      await this.journal(m, actor, 'couple_attached', formation, campus, {});
    });
    this.logger.log(`[grid] couple ${formation}:${campus} attached by an admin`);
    await this.dropFeedCache();
  }

  /**
   * Detaches a formation from a campus, cleaning what named exactly that couple (owner, 2026-12-24).
   * A poster map attached to the space is the one thing that refuses (typed 409): the admin detaches
   * the map first.
   */
  async detach(formation: string, campus: string, actor: string): Promise<CoupleImpact> {
    const impact = await this.dataSource.transaction(async (m) => {
      const grid = await loadGrid(m);
      if (!hasCouple(grid, formation, campus)) {
        throw refusal(
          GRID_ERROR.COUPLE_NOT_ATTACHED,
          `${formation} is not attached to ${campus}`,
          404
        );
      }
      const before = await coupleImpact(m, formation, campus);
      if (before.posterMaps > 0) {
        this.logger.log(
          `[grid] detach ${formation}:${campus} refused: ${before.posterMaps} poster map(s) are attached to its space`
        );
        throw refusal(
          GRID_ERROR.COUPLE_HAS_POSTER_MAP,
          'A poster map is attached to this space: detach or delete it first',
          409
        );
      }
      await cleanupCouple(m, formation, campus, actor, 'admin', this.logger);
      return before;
    });
    this.logger.log(
      `[grid] couple ${formation}:${campus} detached by an admin: ${impact.rules} rule(s), ${impact.grants} grant(s), governor ${impact.governor ? 'cleared' : 'none'}, ${impact.users} account(s) left without it`
    );
    await this.dropFeedCache();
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
      await this.dropWholeSideRows(m, 'formation', slug, actor);
      await m.query(`DELETE FROM formations WHERE slug = $1`, [slug]);
      await this.journal(m, actor, 'formation_deleted', slug, null, {});
    });
    this.logger.log(`[grid] formation ${slug} deleted by an admin`);
    await this.dropFeedCache();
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
    if (!clean || clean.length > LABEL_MAX) {
      throw refusal(GRID_ERROR.LABEL_INVALID, `A label is 1 to ${LABEL_MAX} characters`);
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
