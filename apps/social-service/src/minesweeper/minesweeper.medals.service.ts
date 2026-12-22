import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { MinesweeperMedalPrefs } from './entities/minesweeper-medal-prefs.entity';
import { CATALOGUE, SECRET_ACHIEVEMENT_IDS } from './minesweeper.achievements';
import type { AchievementsView } from './minesweeper.achievements.service';
import {
  STRIP_SIZE,
  resolveStrip,
  sharePercent,
  type MedalChoice,
  type RarityShares,
} from './minesweeper.medals';
import { minesweeperAreaRefusal } from '../common/minesweeper-refusal-codes';

/** An achievements view with what the medals add: the strip, the hidden list (own view only) and the rarity. */
export interface MedalsView extends AchievementsView {
  /** The ids of the profile strip, at most five, held by the player and (for another member) not hidden. */
  strip: string[];
  /** True when the player chose their strip (false: the five rarest they hold). Own view only. */
  chosen: boolean;
  /** The medals the player hides from the other members: their own view only, `[]` for anyone else. */
  masked: string[];
  /** The share of players holding each public medal and each secret one this view shows, in percent. */
  rarity: Record<string, number>;
}

/**
 * THE MEDALS (owner, 2026-12-19, docs/wiki/decisions/2026-12-17/minesweeper-medals-mockup.md): the choice of the five
 * medals of the profile strip, the ones hidden from the other members, and the rarity of every medal. The rarity is
 * COMPUTED OFF THE REQUEST PATH (`refreshRarity`, one aggregate over the achievements table, run by the scheduler and
 * once at the first read): a request only reads the figures held in memory. It never ranks anyone: it is a share of
 * players, shown on a medal's sheet.
 */
@Injectable()
export class MinesweeperMedalsService {
  private readonly logger = new Logger(MinesweeperMedalsService.name);
  private shares: RarityShares | null = null;
  private inFlight: Promise<void> | null = null;

  constructor(
    @InjectRepository(MinesweeperMedalPrefs)
    private readonly prefs: Repository<MinesweeperMedalPrefs>
  ) {}

  /** The share of players holding each achievement, in percent: computed once, then every scheduler tick. */
  async refreshRarity(): Promise<void> {
    if (this.inFlight) return this.inFlight;
    this.inFlight = (async () => {
      this.logger.debug('minesweeper medal rarity refresh');
      try {
        const holders = (await this.prefs.manager.query(
          `SELECT a."achievement" AS id, COUNT(DISTINCT a."userId")::int AS holders
             FROM minesweeper_achievements a
            WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = a."userId")
            GROUP BY a."achievement"`
        )) as { id: string; holders: number }[];
        const players = (await this.prefs.manager.query(
          `SELECT COUNT(*)::int AS n FROM (
             SELECT "userId" FROM minesweeper_scores UNION SELECT "userId" FROM minesweeper_achievements
           ) p WHERE NOT EXISTS (SELECT 1 FROM minesweeper_bans b WHERE b."userId" = p."userId")`
        )) as { n: number }[];
        const n = players[0]?.n ?? 0;
        this.shares = Object.fromEntries(holders.map((h) => [h.id, sharePercent(h.holders, n)]));
      } catch (err) {
        // The figures are display only: keep the last ones (none at first) and say why.
        this.logger.error(`minesweeper medal rarity refresh failed: ${String(err)}`);
      } finally {
        this.inFlight = null;
      }
    })();
    return this.inFlight;
  }

  /**
   * The figures held in memory. A read NEVER computes them (the scheduler is the only caller of the aggregate): before
   * the first success it answers no figure, and says nothing, so a database that is down is not hammered by readers.
   */
  private rarity(): RarityShares {
    return this.shares ?? {};
  }

  private async choiceOf(userId: string): Promise<MedalChoice> {
    const row = await this.prefs.findOne({ where: { userId } });
    return { strip: row?.strip ?? null, masked: row?.masked ?? [] };
  }

  /**
   * Adds the medals to a view. `own` is the player's own read: they see everything and their hidden list; another member
   * never sees a hidden medal, neither among the earned nor in the strip. An empty view (a banned player, the other
   * side of the review cohort) stays empty.
   */
  async decorate(view: AchievementsView, userId: string, own: boolean): Promise<MedalsView> {
    if (view.earned.length === 0) {
      return { ...view, strip: [], chosen: false, masked: [], rarity: {} };
    }
    const choice = await this.choiceOf(userId);
    const shares = this.rarity();
    const hidden = new Set(choice.masked);
    const earned = own ? view.earned : view.earned.filter((e) => !hidden.has(e.id));
    // The locked-secret count follows what THIS viewer is shown: a hidden secret must not be inferable from it.
    const shownSecrets = new Set(earned.filter((e) => e.secret).map((e) => e.id));
    const lockedSecrets = own
      ? view.lockedSecrets
      : SECRET_ACHIEVEMENT_IDS.length - shownSecrets.size;
    const strip = resolveStrip(
      earned.map((e) => e.id),
      choice,
      shares,
      CATALOGUE.map((d) => d.id),
      !own
    );
    const shown = new Set(earned.map((e) => e.id));
    const rarity = Object.fromEntries(
      CATALOGUE.filter((d) => !d.secret || shown.has(d.id)).map((d) => [d.id, shares[d.id] ?? 0])
    );
    this.logger.debug(`minesweeper medals view user=${userId} own=${own} strip=${strip.length}`);
    return {
      ...view,
      earned,
      lockedSecrets,
      strip,
      chosen: own && choice.strip !== null,
      masked: own ? [...hidden] : [],
      rarity,
    };
  }

  /**
   * Stores the player's choice. The strip (null = back to the default) and the hidden list name achievements the player
   * HOLDS: anything else is refused, so the call tells nothing about a medal they have not earned.
   */
  async save(
    userId: string,
    heldIds: readonly string[],
    strip: readonly string[] | null,
    masked: readonly string[]
  ): Promise<void> {
    const held = new Set(heldIds);
    const stripIds = strip === null ? null : [...strip];
    const maskedIds = [...masked];
    // The strip is the player's explicit choice: a medal named twice is a refusal, never a quiet merge.
    if (
      new Set(stripIds ?? []).size !== (stripIds?.length ?? 0) ||
      new Set(maskedIds).size !== maskedIds.length
    ) {
      this.logger.warn(`minesweeper medal choice refused user=${userId}: duplicate`);
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_MEDAL_DUPLICATE'));
    }
    if (stripIds && stripIds.length > STRIP_SIZE) {
      this.logger.warn(`minesweeper medal strip refused user=${userId}: too long`);
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_MEDAL_STRIP_FULL'));
    }
    if ([...(stripIds ?? []), ...maskedIds].some((id) => !held.has(id))) {
      this.logger.warn(`minesweeper medal choice refused user=${userId}: not held`);
      throw new BadRequestException(minesweeperAreaRefusal('MINESWEEPER_MEDAL_NOT_EARNED'));
    }
    await this.prefs.upsert({ userId, strip: stripIds, masked: maskedIds, updatedAt: new Date() }, [
      'userId',
    ]);
    this.logger.debug(
      `minesweeper medal choice saved user=${userId} strip=${stripIds?.length ?? 'default'} masked=${maskedIds.length}`
    );
  }
}
