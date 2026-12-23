import {
  ConflictException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { DataSource } from 'typeorm';
import { isUniqueViolation } from '../common/pg-errors';
import {
  PAIRING_LIVE_PER_ACCOUNT,
  PAIRING_MESSAGES_PER_ADDRESS,
  PAIRING_MESSAGE_MAX_BYTES,
  PAIRING_TTL_MINUTES,
} from './vss-pairing';

/**
 * THE PAIRING MAILBOX (docs/wiki/protocols/vss-referent-pc.md): where a referent's phone leaves the anchor of
 * the chain for the referent's own PC, sealed under a secret the server never sees.
 *
 * WHAT IT KNOWS: an address derived from that secret, an account, a few opaque messages and their expiry.
 * WHAT IT NEVER HAS: a dispositif, a dossier, a device, a chain, a key. Nothing here joins to the scheme.
 *
 * WHO: the account that left the first message of an address is its only poster and reader (the PC and the phone
 * are both signed in as the referent). Any other account sees an address as empty on a read and as absent on a
 * post: a 256-bit address is a capability, and this is the second wall.
 *
 * WHEN IT ENDS: a row ends at its own `expiresAt`, read from the database clock inside the query that reads it.
 * A read never returns an expired row, whether or not the sweep has run; the sweep only reclaims room.
 *
 * NO LINE NAMES AN ADDRESS OR AN ACCOUNT: a log line has a time, and the row is a fact about a pairing.
 */
@Injectable()
export class VssPairingService {
  private readonly logger = new Logger(VssPairingService.name);

  constructor(private readonly db: DataSource) {}

  /**
   * Leaves one message. Idempotent: the same bytes again change nothing, so a phone whose answer was lost can
   * retry. Refused: another account's address (404), a full address (409), too many open pairings (429).
   */
  async post(account: string, address: Buffer, message: Buffer): Promise<void> {
    if (message.length < 1 || message.length > PAIRING_MESSAGE_MAX_BYTES) {
      this.logger.warn('[VSS] pairing post refused: message-size');
      throw new HttpException({ code: 'message-size' }, HttpStatus.BAD_REQUEST);
    }
    await this.guarded('post', () =>
      this.db.transaction(async (m) => {
        // One post of an account at a time: the count of its open pairings cannot be raced past its bound.
        await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `vss-pairing:${account}`,
        ]);
        await m.query(
          `DELETE FROM vss_pairing_messages WHERE "address" = $1 AND "expiresAt" <= now()`,
          [address]
        );
        const rows: { seq: number; userId: string; body: Buffer }[] = await m.query(
          `SELECT "seq", "userId", "body" FROM vss_pairing_messages WHERE "address" = $1 ORDER BY "seq"`,
          [address]
        );
        if (rows.some((r) => r.userId !== account)) {
          this.logger.warn('[VSS] pairing post refused: not-your-mailbox');
          throw new NotFoundException();
        }
        if (rows.some((r) => r.body.equals(message))) {
          this.logger.debug('[VSS] pairing post: the same message again, kept once');
          return;
        }
        if (rows.length >= PAIRING_MESSAGES_PER_ADDRESS) {
          this.logger.warn('[VSS] pairing post refused: mailbox-full');
          throw new ConflictException({ code: 'mailbox-full' });
        }
        if (rows.length === 0) {
          const [{ open }]: { open: number }[] = await m.query(
            `SELECT count(DISTINCT "address")::int AS open FROM vss_pairing_messages
              WHERE "userId" = $1 AND "expiresAt" > now()`,
            [account]
          );
          if (open >= PAIRING_LIVE_PER_ACCOUNT) {
            this.logger.warn('[VSS] pairing post refused: too-many-pairings');
            throw new HttpException({ code: 'too-many-pairings' }, HttpStatus.TOO_MANY_REQUESTS);
          }
        }
        const seq = rows.length === 0 ? 0 : rows[rows.length - 1].seq + 1;
        if (seq >= PAIRING_MESSAGES_PER_ADDRESS) {
          // A gap-free rank would reuse a number: the ranks are only ever appended, so this is the full case.
          this.logger.warn('[VSS] pairing post refused: mailbox-full');
          throw new ConflictException({ code: 'mailbox-full' });
        }
        await m.query(
          `INSERT INTO vss_pairing_messages ("address", "seq", "userId", "body", "expiresAt")
           VALUES ($1, $2, $3, $4, now() + make_interval(mins => $5))`,
          [address, seq, account, message, PAIRING_TTL_MINUTES]
        );
        this.logger.debug(`[VSS] pairing post kept: rank ${seq}`);
      })
    );
  }

  /** The live messages of an address, oldest first; none when absent, expired or another account's. Idempotent. */
  async read(account: string, address: Buffer): Promise<Buffer[]> {
    return this.guarded('read', async () => {
      const rows: { body: Buffer }[] = await this.db.query(
        `SELECT "body" FROM vss_pairing_messages
          WHERE "address" = $1 AND "userId" = $2 AND "expiresAt" > now() ORDER BY "seq"`,
        [address, account]
      );
      this.logger.debug(`[VSS] pairing read: ${rows.length} message(s)`);
      return rows.map((r) => r.body);
    });
  }

  /** The PC took its messages: the rows, and the account with them, are deleted. Idempotent. */
  async acknowledge(account: string, address: Buffer): Promise<void> {
    await this.guarded('acknowledge', async () => {
      const [{ n }]: { n: number }[] = await this.db.query(
        `WITH d AS (DELETE FROM vss_pairing_messages WHERE "address" = $1 AND "userId" = $2 RETURNING 1)
         SELECT count(*)::int AS n FROM d`,
        [address, account]
      );
      this.logger.debug(`[VSS] pairing acknowledged: ${n} message(s) deleted`);
    });
  }

  /** Reclaims the room of expired rows. Nothing depends on it: a read refuses an expired row by itself. */
  async sweep(): Promise<number> {
    const [{ n }]: { n: number }[] = await this.db.query(
      `WITH d AS (DELETE FROM vss_pairing_messages WHERE "expiresAt" <= now() RETURNING 1)
       SELECT count(*)::int AS n FROM d`
    );
    if (n > 0) this.logger.log(`[VSS] pairing sweep reclaimed ${n} message(s)`);
    return n;
  }

  /** Daily at 04:25, off the minutes the other VSS jobs use, whatever `VSS_ENABLED` says (it deletes only). */
  @Cron('25 4 * * *')
  async runSweep(): Promise<void> {
    try {
      await this.sweep();
    } catch (e) {
      this.logger.error(`[VSS] the pairing sweep failed: ${(e as Error).name}`);
    }
  }

  /** Lets a refusal through and keeps every other failure out of the log but for its name. */
  private async guarded<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (isUniqueViolation(e)) {
        // Two posts of different accounts raced for one rank of a fresh address.
        this.logger.warn(`[VSS] pairing ${what} lost a race`);
        throw new ConflictException({ code: 'mailbox-busy' });
      }
      const { name, code } = e as Error & { code?: string };
      this.logger.error(`[VSS] pairing ${what} failed: ${name} ${code ?? ''}`);
      throw new InternalServerErrorException();
    }
  }
}
