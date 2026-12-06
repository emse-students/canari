import { Injectable, Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { Post } from './entities/post.entity';
import { claimUnclaimedComments } from './comment-client-id';

/**
 * CLAIMS EVERY COMMENT, AT EVERY BOOT. Migration 199 backfills the comments that exist when it runs;
 * a comment an OLDER server version writes after that (the window between the migration and the
 * container swap, or the days of a rollback) has no claim, so its public id could be claimed by
 * another writer on another post. The same idempotent statement runs here once per start
 * (`claimUnclaimedComments`): durable state decides, no clock. A non-zero count names comments an
 * older server wrote, so it is a warning; zero is the normal boot and a debug line.
 */
@Injectable()
export class CommentClaimsBackfill implements OnApplicationBootstrap {
  private readonly logger = new Logger(CommentClaimsBackfill.name);

  constructor(@InjectRepository(Post) private readonly postRepo: Repository<Post>) {}

  async onApplicationBootstrap(): Promise<void> {
    try {
      const claimed = await claimUnclaimedComments(this.postRepo.manager);
      if (claimed > 0) {
        this.logger.warn(
          `[COMMENT-CLAIM] boot backfill: ${claimed} comment(s) had no claim - written by an older server version`
        );
      } else {
        this.logger.debug('[COMMENT-CLAIM] boot backfill: every comment is claimed');
      }
    } catch (error) {
      // The boot goes on (the claims are an integrity net, not a dependency of serving), but the
      // hole stays open until the next start: accused, never swallowed.
      this.logger.error(`[COMMENT-CLAIM] boot backfill failed: ${String(error)}`);
    }
  }
}
