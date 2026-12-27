import { Body, Controller, Get, Headers, Injectable, Logger, Put, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { NginxAuthGuard } from '../common/guards/nginx-auth.guard';
import { UserResourceThrottlerGuard } from '../common/guards/user-resource-throttler.guard';
import { SeenUpToDto } from './dto/post.dto';
import { seenUpToSql } from './for-you-feed';

/** Reads of the caller's own date per minute: the feed asks once when it opens. */
export const SEEN_UP_TO_READS_PER_MINUTE = 60;
/** Writes per minute: the feed advances the date as posts scroll in, the client batches and stops a loop. */
export const SEEN_UP_TO_WRITES_PER_MINUTE = 30;

/** The statement of one write, exported so a spec can pin the monotone and clamped shape. */
export const SEEN_UP_TO_WRITE_SQL = `
  INSERT INTO user_seen_up_to ("userId", "seenUpTo", "updatedAt")
  VALUES ($1, LEAST(to_timestamp(($2::float8 + 1) / 1000.0) - interval '1 microsecond', now()), now())
  ON CONFLICT ("userId") DO UPDATE
    SET "seenUpTo" = GREATEST(user_seen_up_to."seenUpTo", EXCLUDED."seenUpTo"),
        "updatedAt" = now()
  RETURNING FLOOR(EXTRACT(EPOCH FROM "seenUpTo") * 1000)::float8 AS "seenUpTo"`;

/**
 * "SEEN UP TO" (owner, 2026-11-10, decision B): ONE date per account, the publication instant of the
 * newest post the reader's feed showed them, in epoch milliseconds - never a per-post history.
 * It is MONOTONE (a value below the stored one is ignored, so two devices cannot move it back) and
 * CLAMPED to the database's clock (a client with a wrong clock cannot hide every future post). The
 * read goes through `seenUpToSql`, the same scalar Pour toi's first band asks.
 */
@Injectable()
export class SeenUpToService {
  private readonly logger = new Logger(SeenUpToService.name);

  constructor(@InjectDataSource() private readonly db: DataSource) {}

  /** The caller's date in epoch ms, or null when the feed never recorded one. */
  async read(userId: string): Promise<{ seenUpTo: number | null }> {
    const rows: { seenUpTo: number | null }[] = await this.db.query(
      `SELECT FLOOR(EXTRACT(EPOCH FROM ${seenUpToSql('$1::varchar')}) * 1000)::float8 AS "seenUpTo"`,
      [userId]
    );
    const seenUpTo = rows[0]?.seenUpTo ?? null;
    this.logger.debug(`[SEEN] ${userId.slice(0, 8)} read seenUpTo=${seenUpTo}`);
    return { seenUpTo };
  }

  /** Advances it (never backwards) and answers what is now stored. */
  async advance(userId: string, seenUpTo: number): Promise<{ seenUpTo: number }> {
    const rows: { seenUpTo: number }[] = await this.db.query(SEEN_UP_TO_WRITE_SQL, [
      userId,
      seenUpTo,
    ]);
    const stored = rows[0].seenUpTo;
    if (stored > seenUpTo) {
      // Decision: the stored date was already newer (another device) - the answer is that one.
      this.logger.debug(`[SEEN] ${userId.slice(0, 8)} kept ${stored} over the asked ${seenUpTo}`);
    } else if (stored < seenUpTo) {
      // Decision: the asked date was past the database clock and was moved back to it.
      this.logger.debug(`[SEEN] ${userId.slice(0, 8)} clamped ${seenUpTo} to ${stored}`);
    } else {
      this.logger.debug(`[SEEN] ${userId.slice(0, 8)} advanced to ${stored}`);
    }
    return { seenUpTo: stored };
  }
}

/** The caller's own date, under `/api/posts/me/...`: the header names the person, never the URL. */
@Controller('posts')
@UseGuards(NginxAuthGuard)
export class SeenUpToController {
  constructor(private readonly seen: SeenUpToService) {}

  @Get('me/seen-up-to')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: SEEN_UP_TO_READS_PER_MINUTE, ttl: 60_000 } })
  mine(@Headers('x-user-id') xUserId: string) {
    return this.seen.read(xUserId);
  }

  @Put('me/seen-up-to')
  @UseGuards(UserResourceThrottlerGuard)
  @Throttle({ default: { limit: SEEN_UP_TO_WRITES_PER_MINUTE, ttl: 60_000 } })
  advanceMine(@Headers('x-user-id') xUserId: string, @Body() body: SeenUpToDto) {
    return this.seen.advance(xUserId, body.seenUpTo);
  }
}
