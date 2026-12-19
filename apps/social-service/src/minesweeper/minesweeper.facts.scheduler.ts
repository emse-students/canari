import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { MinesweeperMedalsService } from './minesweeper.medals.service';
import { MinesweeperPlayerService } from './minesweeper.player.service';

/** Replays read per tick: about four seconds of CPU at the measured 380 ms, yielding to the loop between two. */
export const FACTS_DRAIN_BATCH = 10;

/**
 * THE QUEUE OF THE REPLAY FACTS (owner, 2026-12-17; docs/wiki/decisions/2026-12-17/minesweeper-player-profile.md): the
 * wins written before migration 231 carry no `flagsPlaced`, and reading their replays is CPU. A request never does it:
 * this tick does, every 10 seconds, {@link FACTS_DRAIN_BATCH} replays at a time across ALL players, under one advisory
 * lock (so two replicas never replay the same rows). It ends by itself: each tick fills a row or marks it unreadable, so
 * the pending set only shrinks, and an empty tick is one indexed query.
 */
@Injectable()
export class MinesweeperFactsScheduler {
  private readonly logger = new Logger(MinesweeperFactsScheduler.name);
  private running = false;

  constructor(private readonly players: MinesweeperPlayerService) {}

  /** One tick; never overlaps itself, never throws. */
  @Cron('*/10 * * * * *')
  async tick(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      await this.players.drainBatch(FACTS_DRAIN_BATCH);
    } catch (err) {
      this.logger.error(`minesweeper facts drain tick failed: ${String(err)}`);
    } finally {
      this.running = false;
    }
  }
}

/**
 * THE RARITY OF THE MEDALS (owner, 2026-12-19): one aggregate over the achievements table every ten minutes, held in
 * memory by `MinesweeperMedalsService`. THIS IS THE ONLY CALLER OF THE AGGREGATE: a request never runs it (before the
 * first success a read answers no figure), and it runs once at boot. A tick that fails keeps the previous figures and logs.
 */
@Injectable()
export class MinesweeperRarityScheduler implements OnApplicationBootstrap {
  constructor(private readonly medals: MinesweeperMedalsService) {}

  /** The first computation, so the figures exist before the first tick; it never blocks the boot. */
  onApplicationBootstrap(): void {
    void this.medals.refreshRarity();
  }

  /** One tick; the service logs its own failure and never throws. */
  @Cron('0 */10 * * * *')
  async tick(): Promise<void> {
    await this.medals.refreshRarity();
  }
}
