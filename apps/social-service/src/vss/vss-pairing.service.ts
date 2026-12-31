import {
  ConflictException,
  ForbiddenException,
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
 * WHAT IT KNOWS: an address derived from that secret, the account that claimed it, a few opaque messages and the
 * expiry. It adds nothing the chain does not already tell: no dispositif, dossier, device, chain or key.
 *
 * WHO: THE PC CLAIMS THE ADDRESS FIRST, signed in, before it draws the QR that carries the secret the address comes
 * from. Only the claiming account then posts, reads or acknowledges (the phone and the PC are both the referent's
 * account). Ownership is never "whoever posted first": an onlooker of the QR would take it. Another account's post
 * is refused with its own code; its read sees an empty address and its acknowledgement removes nothing, so a guess
 * of an address learns nothing.
 *
 * WHEN IT ENDS: a pairing ends at its owner row's `expiresAt`, compared with the database clock inside the query
 * that reads it. A read never returns an expired pairing, whether or not the sweep has run; the sweep only
 * reclaims room, and the messages go with their owner row (ON DELETE CASCADE).
 *
 * NO LINE NAMES AN ADDRESS OR AN ACCOUNT: a log line has a time, and the row is a fact about a pairing.
 */
@Injectable()
export class VssPairingService {
  private readonly logger = new Logger(VssPairingService.name);

  constructor(private readonly db: DataSource) {}

  /**
   * The PC takes an address for its account. The answer says WHICH it was, because a phone signs a device only
   * on `joined` (the account's own LIVE claim already stood: the PC is there) and never on `claimed` (this call opened
   * a fresh claim, so no PC is waiting) or `replaced-expired`. Idempotent for that account while its claim lives
   * (a reloaded page claims again): `joined`. Another account's claim, LIVE OR EXPIRED, is 409 `pairing-taken`: an expired row
   * stays its owner's, dead, until the sweep removes it, never a stranger's. The owner's own expired row is
   * replaced and the answer is `replaced-expired`, so the PC knows its anchor may be lost and starts over with a
   * new `s`. Too many open pairings of the account is 409 `too-many-pairings`.
   */
  async claim(
    account: string,
    address: Buffer
  ): Promise<{ state: 'claimed' | 'joined' | 'replaced-expired' }> {
    return this.guarded('claim', () =>
      this.db.transaction(async (m) => {
        await this.lockAccount(m, account);
        const owners: { userId: string; live: boolean }[] = await m.query(
          `SELECT "userId", "expiresAt" > now() AS live FROM vss_pairing_owners WHERE "address" = $1`,
          [address]
        );
        let replaced = false;
        if (owners.length > 0) {
          if (owners[0].userId !== account) {
            this.logger.warn('[VSS] pairing claim refused: pairing-taken');
            throw new ConflictException({ code: 'pairing-taken' });
          }
          if (owners[0].live) {
            this.logger.debug('[VSS] pairing claim: the same account again, kept once');
            return { state: 'joined' as const };
          }
          // The owner's own pairing ran out: its messages go with it, and the PC is told.
          await m.query(`DELETE FROM vss_pairing_owners WHERE "address" = $1`, [address]);
          replaced = true;
          this.logger.warn('[VSS] pairing claim replaces an expired pairing of the same account');
        }
        const [{ open }]: { open: number }[] = await m.query(
          `SELECT count(*)::int AS open FROM vss_pairing_owners WHERE "userId" = $1 AND "expiresAt" > now()`,
          [account]
        );
        if (open >= PAIRING_LIVE_PER_ACCOUNT) {
          this.logger.warn('[VSS] pairing claim refused: too-many-pairings');
          throw new ConflictException({ code: 'too-many-pairings' });
        }
        await m.query(
          `INSERT INTO vss_pairing_owners ("address", "userId", "expiresAt")
           VALUES ($1, $2, date_trunc('minute', now() + make_interval(mins => $3)))`,
          [address, account, PAIRING_TTL_MINUTES]
        );
        this.logger.debug('[VSS] pairing claimed');
        return { state: replaced ? ('replaced-expired' as const) : ('claimed' as const) };
      })
    );
  }

  /**
   * Leaves one message at an address the account claimed. Idempotent: the same bytes again change nothing, so a
   * phone whose answer was lost can retry. Refused: an address not claimed (404 `not-claimed`), another account's
   * (403 `not-your-mailbox`), a full address (409 `mailbox-full`), a wrong size (400 `message-size`).
   */
  async post(account: string, address: Buffer, message: Buffer): Promise<void> {
    if (message.length < 1 || message.length > PAIRING_MESSAGE_MAX_BYTES) {
      this.logger.warn('[VSS] pairing post refused: message-size');
      throw new HttpException({ code: 'message-size' }, HttpStatus.BAD_REQUEST);
    }
    await this.guarded('post', () =>
      this.db.transaction(async (m) => {
        const owners: { userId: string }[] = await m.query(
          `SELECT "userId" FROM vss_pairing_owners WHERE "address" = $1 AND "expiresAt" > now() FOR SHARE`,
          [address]
        );
        if (owners.length === 0) {
          this.logger.warn('[VSS] pairing post refused: not-claimed');
          throw new NotFoundException({ code: 'not-claimed' });
        }
        if (owners[0].userId !== account) {
          this.logger.warn('[VSS] pairing post refused: not-your-mailbox');
          throw new ForbiddenException({ code: 'not-your-mailbox' });
        }
        // The owner row is share-locked: it cannot be acknowledged away under this insert. Posts of one address
        // are serialised on it so the rank below cannot be raced.
        await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
          `vss-pairing-address:${address.toString('hex')}`,
        ]);
        const rows: { seq: number; body: Buffer }[] = await m.query(
          `SELECT "seq", "body" FROM vss_pairing_messages WHERE "address" = $1 ORDER BY "seq"`,
          [address]
        );
        if (rows.some((r) => r.body.equals(message))) {
          this.logger.debug('[VSS] pairing post: the same message again, kept once');
          return;
        }
        if (rows.length >= PAIRING_MESSAGES_PER_ADDRESS) {
          this.logger.warn('[VSS] pairing post refused: mailbox-full');
          throw new ConflictException({ code: 'mailbox-full' });
        }
        await m.query(
          `INSERT INTO vss_pairing_messages ("address", "seq", "body") VALUES ($1, $2, $3)`,
          [address, rows.length, message]
        );
        this.logger.debug(`[VSS] pairing post kept: rank ${rows.length}`);
      })
    );
  }

  /**
   * What the account's pairing holds, as a STATE the database clock decides (never the client's): `live` with the
   * messages so far (none yet is `live` and empty), `expired` for the account's own pairing past its date and
   * not yet swept (its messages are never served), `none` for an address not claimed, swept, or another
   * account's. Idempotent.
   */
  async read(
    account: string,
    address: Buffer
  ): Promise<{ state: 'live' | 'expired' | 'none'; messages: Buffer[] }> {
    return this.guarded('read', async () => {
      const owners: { live: boolean }[] = await this.db.query(
        `SELECT "expiresAt" > now() AS live FROM vss_pairing_owners WHERE "address" = $1 AND "userId" = $2`,
        [address, account]
      );
      if (owners.length === 0) return { state: 'none' as const, messages: [] };
      if (!owners[0].live) {
        this.logger.debug('[VSS] pairing read: expired');
        return { state: 'expired' as const, messages: [] };
      }
      const rows: { body: Buffer }[] = await this.db.query(
        `SELECT "body" FROM vss_pairing_messages WHERE "address" = $1 ORDER BY "seq"`,
        [address]
      );
      this.logger.debug(`[VSS] pairing read: ${rows.length} message(s)`);
      return { state: 'live' as const, messages: rows.map((r) => r.body) };
    });
  }

  /** The PC took its messages: the pairing, its account and its messages are deleted. Idempotent. */
  async acknowledge(account: string, address: Buffer): Promise<void> {
    await this.guarded('acknowledge', async () => {
      const [{ n }]: { n: number }[] = await this.db.query(
        `WITH d AS (DELETE FROM vss_pairing_owners WHERE "address" = $1 AND "userId" = $2 RETURNING 1)
         SELECT count(*)::int AS n FROM d`,
        [address, account]
      );
      this.logger.debug(`[VSS] pairing acknowledged: ${n} pairing(s) deleted`);
    });
  }

  /** Reclaims the room of expired pairings. Nothing depends on it: a read refuses an expired one by itself. */
  async sweep(): Promise<number> {
    const [{ n }]: { n: number }[] = await this.db.query(
      `WITH d AS (DELETE FROM vss_pairing_owners WHERE "expiresAt" <= now() RETURNING 1)
       SELECT count(*)::int AS n FROM d`
    );
    if (n > 0) this.logger.log(`[VSS] pairing sweep reclaimed ${n} pairing(s)`);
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

  /** One claim of an account at a time: the count of its open pairings cannot be raced past its bound. */
  private async lockAccount(m: { query: DataSource['query'] }, account: string): Promise<void> {
    await m.query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [
      `vss-pairing:${account}`,
    ]);
  }

  /** Lets a refusal through and keeps every other failure out of the log but for its name. */
  private async guarded<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (isUniqueViolation(e)) {
        if (what === 'claim') {
          // Two accounts claimed one fresh address at the same instant: the loser lost the race for it.
          this.logger.warn('[VSS] pairing claim refused: pairing-taken');
          throw new ConflictException({ code: 'pairing-taken' });
        }
        // Nothing but a claim writes a unique key a stranger can hold: elsewhere it is a defect, not a refusal.
        this.logger.error(`[VSS] pairing ${what} hit a unique violation it never expects`);
        throw new InternalServerErrorException();
      }
      const { name, code } = e as Error & { code?: string };
      this.logger.error(`[VSS] pairing ${what} failed: ${name} ${code ?? ''}`);
      throw new InternalServerErrorException();
    }
  }
}
