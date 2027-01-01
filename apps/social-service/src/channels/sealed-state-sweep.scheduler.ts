import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { SealedNicknameWriterService } from './sealed-nickname-writer.service';
import { SealedStateWriterService } from './sealed-state-writer.service';

/**
 * The daily bound of the sealed community state (sealed-names, slice E1b): an erased minter's
 * records are deleted 30 days after the erasure unless a present holder re-sealed them, and a
 * `pending` write nobody confirmed within a week is dropped. NOT behind the writer switch: a
 * promise of deletion does not depend on it. The clock is the database's (`now()`), so a run
 * repeated, skipped or late deletes exactly the rows past the window at that instant.
 */
@Injectable()
export class SealedStateSweepScheduler {
  private readonly logger = new Logger(SealedStateSweepScheduler.name);

  constructor(
    private readonly writer: SealedStateWriterService,
    private readonly nicknameWriter: SealedNicknameWriterService
  ) {}

  /** Daily at 03:55, after the other retention jobs. */
  @Cron('55 3 * * *')
  async sweep(): Promise<void> {
    this.logger.debug('[GC] sealed_state_records sweep starts');
    try {
      const { erasedMinter, abandonedPending } = await this.writer.sweepOnce();
      this.logger.log(
        `[GC] sealed_state_records: ${erasedMinter} erased-minter, ${abandonedPending} abandoned pending`
      );
    } catch (e) {
      // ERROR: an erased id kept past its bound breaks what the privacy policy says.
      this.logger.error('[GC] sealed_state_records sweep failed', e);
    }
    // A separate try: the nickname table's sweep must run whatever the names' one did.
    try {
      const { abandonedPending } = await this.nicknameWriter.sweepOnce();
      this.logger.log(`[GC] sealed_nickname_records: ${abandonedPending} abandoned pending`);
    } catch (e) {
      this.logger.error('[GC] sealed_nickname_records sweep failed', e);
    }
  }
}
