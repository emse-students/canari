import {
  BadRequestException,
  ConflictException,
  GoneException,
  HttpException,
  HttpStatus,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import { timingSafeEqual } from 'node:crypto';
import { DataSource, type EntityManager } from 'typeorm';
import { isUniqueViolation } from '../common/pg-errors';
import { RedisService } from '../common/redis';
import { VssActivityService, activityRecipients } from './vss-activity';
import { VssChain, webDeviceNotice, RETIRED_PREFIX, isRetiredChain } from './vss-chain';
import { type Hex, VssRefusal, sha256 } from './vss-codec';
import { type DossierAction, type LifeKind, VssDossier, dossierIdOf, isLife } from './vss-dossier';
import { FORGET_PAGE, type ForgottenRef } from './vss-forget';
import { destroyWeek, eraseDueWeek, SchemeNumbersError, schemeNumbers } from './vss-life';
import { chainTakes, dossierTakes, notesTakes, takesPc, takesPhone } from './vss-room';
import { BLOB_BYTES_CAP, BLOB_CHUNK_STORED_BYTES, chunkProblem, chunkVerdict } from './vss-blobs';
import { bitsFor, isPaid, isPriceOf, mintChallenge } from './vss-work';
import type {
  BlobChunkDto,
  BlobChunkRefDto,
  ChainEntryDto,
  CreateDispositifDto,
  DepositDto,
  DepositorDto,
  DepositorEntryDto,
  DepositorReadDto,
} from './dto/vss.dto';

/** Reports one scheme takes in an hour, for the disk's sake. Their price rises long before it. */
const DEPOSITS_PER_HOUR = 500;
/** What one read answers; the caller asks again from where it stopped. */
const PAGE_BYTES = 1024 * 1024;

/** The tables a dossier's two logs are kept in: a closed set, the only names a query interpolates. */
type LogTable = 'vss_dossier_entries' | 'vss_dossier_notes';
/** The longest name a chain can sign. */
const NAME_MAX_BYTES = 200;

interface DispositifRow {
  id: string;
  name: string;
  rootUserId: string;
  createdBy: string;
  demonstration: boolean;
}

interface DossierRow {
  id: Buffer;
  dispositifId: string;
  locator: Buffer;
  tokenHash: Buffer;
  filedRetentionYears: number;
  filedEraseDelayDays: number;
}

/** The anonymous writes, by the name {@link VssService} gives its calls. */
const ANONYMOUS = new Set(['deposit', 'depositorAppend', 'putBlobChunk']);

const hexOf = (uuid: string): Hex => uuid.replaceAll('-', '').toLowerCase();
const bytes = (hex: Hex) => Buffer.from(hex, 'hex');
const base64 = (entries: Buffer[]) => entries.map((e) => e.toString('base64'));

/** The Monday of the current week (UTC), the only date a dossier ever carries. */
export function weekOf(now: Date): string {
  const day = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
  return day.toISOString().slice(0, 10);
}

/**
 * The store of the reporting scheme (docs/wiki/protocols/vss-dossiers.md). It keeps bytes it cannot
 * open, and judges every entry by the apps' own rules before keeping it, so a log holds none an app
 * would ignore. The apps judge again: nothing they decide rests on this service.
 *
 * NOTHING IS LOGGED OF AN ANONYMOUS REQUEST THAT WORKS, nor of one that lost a race and is about to
 * work: a log line has a time, and a dossier has only a week. A refusal is logged by its code alone.
 *
 * LOCK ORDER: the dispositif, then the dossier. A chain append takes the dispositif alone for itself,
 * so no dossier entry is judged against a list of referents that is changing.
 */
@Injectable()
export class VssService {
  private readonly logger = new Logger(VssService.name);

  constructor(
    private readonly db: DataSource,
    private readonly redis: RedisService,
    private readonly activity: VssActivityService
  ) {}

  // --- Dispositifs and their chain --------------------------------------------------------------

  /** The schemes open to deposits. */
  async listOpen() {
    return this.guarded('listOpen', () =>
      this.db.query(
        `SELECT d."id", d."name", d."demonstration" FROM vss_dispositifs d
          WHERE EXISTS (SELECT 1 FROM vss_chain_entries e
                         WHERE e."dispositifId" = d."id" AND e."seq" = 0
                           AND substring(e."entry" from 1 for $2) <> $1)
          ORDER BY d."name", d."id"`,
        [RETIRED_PREFIX, RETIRED_PREFIX.length]
      )
    );
  }

  /** What a depositor needs: the signed chain, and the form it publishes. */
  async open(id: string) {
    return this.guarded('open', async () => {
      const m = this.db.manager;
      const dispositif = await this.dispositif(m, id);
      const entries = await this.chainEntries(m, id);
      if (entries.length === 0) throw new NotFoundException();
      const { form } = this.replay(hexOf(id), entries);
      return {
        id,
        name: dispositif.name,
        chain: base64(entries),
        document: form ? await this.documentText(m, id, form) : null,
      };
    });
  }

  /** A published text by its hash: a dossier keeps the form it was filed under. */
  async document(id: string, hash: Hex) {
    return this.guarded('document', async () => {
      const content = await this.documentText(this.db.manager, id, hash);
      if (content === null) throw new NotFoundException();
      return { content };
    });
  }

  /** The schemes an account serves, and those waiting for it to sign their first entry. */
  async listMine(account: string) {
    return this.guarded('listMine', async () => {
      const m = this.db.manager;
      const rows: DispositifRow[] = await m.query('SELECT * FROM vss_dispositifs ORDER BY "name"');
      const mine = [];
      for (const { id, name, rootUserId, createdBy, demonstration } of rows) {
        const entries = await this.chainEntries(m, id);
        if (isRetiredChain(entries)) {
          // A scheme of the classical format serves nobody: listed, it would fail the whole list.
          this.logger.warn(`[VSS] dispositif ${id} is of the classical format - not listed`);
          continue;
        }
        const opened = entries.length > 0;
        const serves = opened
          ? this.replay(hexOf(id), entries).devicesOf(account).length > 0
          : rootUserId === account;
        if (serves) mine.push({ id, name, creator: createdBy, demonstration, opened });
      }
      return mine;
    });
  }

  /** An administrator creates a scheme. It takes no deposit until its root referent signs. */
  async create(admin: string, dto: CreateDispositifDto) {
    return this.guarded('create', async () => {
      if (Buffer.byteLength(dto.name, 'utf8') > NAME_MAX_BYTES) throw this.refused('name');
      const [row] = await this.db.query(
        `INSERT INTO vss_dispositifs ("name", "rootUserId", "createdBy", "demonstration")
         VALUES ($1, $2, $3, $4) RETURNING "id"`,
        [dto.name, dto.root, admin, dto.demonstration]
      );
      this.logger.log(`[VSS] dispositif ${row.id} created by ${admin.slice(0, 8)}`);
      return { id: row.id as string };
    });
  }

  /** Appends to the referent chain. */
  async appendChain(account: string, id: string, dto: ChainEntryDto) {
    /** Whom the news of a PC's admission goes to, read after the commit (`webDeviceNotice`). */
    let told: string[] = [];
    const result = await this.guarded('appendChain', () =>
      this.db.transaction(async (m) => {
        const dispositif = await this.dispositif(m, id, 'FOR UPDATE');
        const entries = await this.chainEntries(m, id);
        const entry = Buffer.from(dto.entry, 'base64');
        if (entries.some((e) => e.equals(entry))) return { length: entries.length };
        const chain = this.replay(hexOf(id), entries);
        const { action, writer } = this.admitChain(dispositif, chain, entry);
        if (writer !== account) {
          // A genesis is the named root's to sign: from anybody else it is not the scheme as created.
          throw this.refused(action.kind === 'genesis' ? 'not-as-created' : 'not-your-device');
        }
        const content = dto.document ?? null;
        if ((action.kind === 'publish-form') !== (content !== null)) {
          throw this.refused('document');
        }
        if (action.kind === 'publish-form' && content !== null) {
          if (sha256(Buffer.from(content, 'utf8')) !== action.hash) throw this.refused('document');
          // A form whose numbers cannot be read would make every later erase or withdrawal of the
          // dossiers filed under it refuse: referent-controlled input must never veto the depositor's
          // safeguards, so such a form is refused where it is published.
          try {
            schemeNumbers(content);
          } catch (e) {
            if (!(e instanceof SchemeNumbersError)) throw e;
            this.logger.error(`[VSS] a form was refused at publication: ${e.fault}`);
            throw this.refused('form-numbers');
          }
          await m.query(
            'INSERT INTO vss_documents ("dispositifId", "hash", "content") VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [id, bytes(action.hash), content]
          );
        }
        await m.query(
          'INSERT INTO vss_chain_entries ("dispositifId", "seq", "entry") VALUES ($1, $2, $3)',
          [id, entries.length, entry]
        );
        await this.releaseDeparted(m, id, chain);
        this.logger.log(`[VSS] chain of ${id}: ${action.kind} by ${account.slice(0, 8)}`);
        told = webDeviceNotice(action, chain);
        return { length: chain.length };
      })
    );
    // After the commit and without waiting, as a dossier's news is: nobody learns of a PC the log lacks.
    this.tellReferents(told);
    return result;
  }

  /**
   * ONE CHAIN ENTRY JUDGED as the server keeps it, whoever sends it: the chain's own verdict (`push`),
   * then the server's policy - a genesis only as the administrator created the scheme, the room
   * (`chainTakes`, counted against the entry's AUTHOR) and the phones an account may have. Shared by
   * {@link appendChain} and {@link restoreChain}, so a hand-back is never a way round the room.
   * `writer` is the account that signed: the root a genesis names (its device has no account before
   * it), otherwise the author's account at that length.
   */
  private admitChain(dispositif: DispositifRow, chain: VssChain, entry: Buffer) {
    const { action, account, byRoot, need } = chain.push(entry);
    const writer = action.kind === 'genesis' ? action.root : account;
    if (action.kind === 'genesis') {
      const asCreated =
        action.root === dispositif.rootUserId &&
        action.creator === dispositif.createdBy &&
        action.name === dispositif.name &&
        action.demonstration === dispositif.demonstration;
      if (!asCreated) throw this.refused('not-as-created');
    }
    if (writer === null || !chainTakes(need, byRoot, chain.length, chain.writtenBy(writer))) {
      throw this.refused('full');
    }
    const { joined } = chain;
    if (joined !== null && !byRoot && !takesPhone(chain.phonesOf(joined))) {
      throw this.refused('phones');
    }
    if (joined !== null && !takesPc(chain.pcsOf(joined))) {
      throw this.refused('pcs');
    }
    return { action, writer };
  }

  /**
   * HANDS BACK what a server restored from a backup lost: entries a referent's phone holds, in order,
   * each judged as when it was first kept ({@link admitChain}: the chain's verdict and the room, so an
   * honest entry, kept once under the same state, passes again and a forged flood does not). None needs to be the sender's own - they are signed by whoever wrote them - but the sender
   * must be in post once they are back, so only a referent hands back. The documents of a lost
   * `publish-form` are not handed back: the phones keep entries, and the referents publish again.
   */
  async restoreChain(account: string, id: string, entries64: string[]) {
    return this.guarded('restoreChain', () =>
      this.db.transaction(async (m) => {
        const dispositif = await this.dispositif(m, id, 'FOR UPDATE');
        const held = await this.chainEntries(m, id);
        const chain = this.replay(hexOf(id), held);
        const seen = new Set(held.map((e) => e.toString('base64')));
        let added = 0;
        for (const entry64 of entries64) {
          const entry = Buffer.from(entry64, 'base64');
          if (seen.has(entry.toString('base64'))) continue;
          this.admitChain(dispositif, chain, entry);
          await m.query(
            'INSERT INTO vss_chain_entries ("dispositifId", "seq", "entry") VALUES ($1, $2, $3)',
            [id, chain.length - 1, entry]
          );
          seen.add(entry.toString('base64'));
          added += 1;
        }
        if (chain.devicesOf(account).length === 0) throw new NotFoundException();
        await this.releaseDeparted(m, id, chain);
        if (added > 0) this.logger.warn(`[VSS] chain of ${id}: ${added} lost entries handed back`);
        return { length: chain.length };
      })
    );
  }

  // --- The depositor's side ---------------------------------------------------------------------

  /** What a deposit costs. */
  async challenge(id: string, openHash: Hex) {
    return this.guarded('challenge', async () => {
      await this.dispositif(this.db.manager, id);
      const bits = bitsFor(await this.filedThisHour(id));
      return { challenge: mintChallenge(hexOf(id), openHash, bits).toString('base64'), bits };
    });
  }

  /** Files a report. Sending the same one again answers the same, so a lost answer costs nothing. */
  async deposit(id: string, dto: DepositDto): Promise<void> {
    await this.guarded('deposit', async () => {
      const entry = Buffer.from(dto.entry, 'base64');
      const challenge = Buffer.from(dto.challenge, 'base64');
      if (!isPaid(hexOf(id), sha256(entry), challenge, BigInt(`0x${dto.nonce}`))) {
        throw this.refused('work');
      }
      const dossierId = dossierIdOf(entry);
      if (await this.isFiled(dossierId, entry)) return;
      const hour = this.hourKey(id);
      this.checkFlood(id, challenge, await this.filedThisHour(id));
      let counted = false;
      let told: string[] = [];
      try {
        await this.db.transaction(async (m) => {
          await this.dispositif(m, id, 'FOR SHARE');
          const chain = this.replay(hexOf(id), await this.chainEntries(m, id));
          const dossier = new VssDossier(hexOf(id), dossierId);
          dossier.push(chain, entry);
          this.checkHead(chain, dossier);
          // Counted only now that it is valid, so a forgery costs nobody else; and judged again on the
          // count itself, so reports sent all at once do not each see an empty hour.
          const nth = await this.countFiled(hour);
          counted = true;
          this.checkFlood(id, challenge, Math.max(0, nth - 1));
          const access = dossier.access!;
          const week = weekOf(new Date());
          // The form the report is filed under must be one the scheme published, and its numbers are
          // kept on the row NOW: every later gesture of the depositor reads the row, never a document
          // the referents publish and a backup may lose.
          const filed = await this.filedAtDeposit(m, id, dossier);
          await m.query(
            `INSERT INTO vss_dossiers ("id", "dispositifId", "locator", "tokenHash", "week",
                                       "filedRetentionYears", "filedEraseDelayDays")
             VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [
              bytes(dossierId),
              id,
              bytes(access.locator),
              bytes(access.tokenHash),
              week,
              filed.retentionYears,
              filed.eraseDelayDays,
            ]
          );
          await this.keep(m, dossier, entry, week, chain);
          told = this.toldOf(chain, dossier, null);
        });
      } catch (e) {
        if (counted) await this.uncount(hour);
        // The same report sent twice at once: the other one may have filed it since we looked, before the
        // chain moved or not. A refusal must prove that nothing was kept: its author is told so.
        if (await this.isFiled(dossierId, entry)) return;
        throw isUniqueViolation(e) ? this.refused('taken') : e;
      }
      this.tellReferents(told);
    });
  }

  /** A depositor reads their log, and only with the code. */
  async depositorRead(dto: DepositorReadDto) {
    return this.guarded('depositorRead', async () => {
      const m = this.db.manager;
      const row = await this.byCode(m, dto);
      return {
        dispositif: row.dispositifId,
        id: row.id.toString('hex'),
        ...(await this.page(m, row.id, dto.from)),
        life: await this.lifeWeeks(m, row.id),
      };
    });
  }

  /**
   * A depositor writes: a message, an exclusion, a new code. After a new code the old one opens nothing,
   * so an app whose answer was lost tries the new one before it believes the 404.
   */
  async depositorAppend(dto: DepositorEntryDto) {
    return this.guarded('depositorAppend', async () => {
      const told: string[] = [];
      const kept = await this.db.transaction(async (m) => {
        const { dispositifId } = await this.byCode(m, dto);
        await this.dispositif(m, dispositifId, 'FOR SHARE');
        const row = await this.byCode(m, dto, 'FOR UPDATE');
        return this.append(
          m,
          row,
          dto.entry,
          (author, _chain, depositor) => author === depositor,
          null,
          told
        );
      });
      this.tellReferents(told);
      return kept;
    });
  }

  // --- The referents' side ----------------------------------------------------------------------

  /** The dossiers an account's devices hold the key of. An excluded referent sees no trace of one. */
  async listDossiers(account: string, id: string) {
    return this.guarded('listDossiers', async () => {
      const m = this.db.manager;
      await this.dispositif(m, id);
      const chain = this.replay(hexOf(id), await this.chainEntries(m, id));
      const rows: { id: Buffer; length: string; week: string; state: string }[] = await m.query(
        `SELECT d."id", d."state", count(*) AS "length", max(e."week")::text AS "week"
           FROM vss_dossiers d JOIN vss_dossier_entries e ON e."dossierId" = d."id"
          WHERE d."dispositifId" = $1
            AND EXISTS (SELECT 1 FROM vss_dossier_readers r
                         WHERE r."dossierId" = d."id" AND r."device" = ANY($2))
          GROUP BY d."id", d."state" ORDER BY "week" DESC, d."id"`,
        [id, chain.devicesOf(account).map(bytes)]
      );
      return rows.map((r) => ({
        id: r.id.toString('hex'),
        length: Number(r.length),
        week: r.week,
        state: r.state,
      }));
    });
  }

  /** A referent reads a dossier's log. */
  async referentRead(account: string, dossierId: Hex, from = 0) {
    return this.guarded('referentRead', async () => {
      const m = this.db.manager;
      const row = await this.forReferent(m, account, dossierId);
      return {
        dispositif: row.dispositifId,
        ...(await this.page(m, row.id, from)),
        life: await this.lifeWeeks(m, row.id),
        // The retention the dossier was filed under: what a closure keeps at least, known without the document.
        filedRetentionYears: row.filedRetentionYears,
      };
    });
  }

  /**
   * The name of the account a report of this dossier says signed it, for a referent who reads the
   * dossier (null when no such account is left). HERE and not under `/api/users`, whose access line
   * would name the signer at the second: `/api/vss/` keeps none, and every opening asks it once (a
   * report naming nobody asks this phone's own account), so the requests do not sort the dossiers
   * (docs/wiki/vss-referents-space.md, "The screens"). No line names the account.
   */
  async signerName(account: string, dossierId: Hex, signer: string) {
    return this.guarded('signerName', async () => {
      const m = this.db.manager;
      await this.forReferent(m, account, dossierId);
      const [row]: {
        displayName: string | null;
        firstName: string | null;
        lastName: string | null;
      }[] = await m.query(
        `SELECT "displayName", "firstName", "lastName" FROM users WHERE id = $1`,
        [signer]
      );
      const full = [row?.firstName, row?.lastName].filter(Boolean).join(' ');
      const name = row?.displayName?.trim() || full.trim() || null;
      this.logger.debug(`[VSS] signer name served: ${name === null ? 'none' : 'one'}`);
      return { name };
    });
  }

  /** A referent writes: a message, an admission, a new key. */
  async referentAppend(account: string, dossierId: Hex, entry: string) {
    return this.guarded('referentAppend', async () => {
      const told: string[] = [];
      const kept = await this.db.transaction(async (m) => {
        const row = await this.forReferent(m, account, dossierId, true);
        return this.append(
          m,
          row,
          entry,
          (author, chain) => chain.accountAt(author, chain.length) === account,
          account,
          told
        );
      });
      this.tellReferents(told);
      return kept;
    });
  }

  /**
   * Hands back the entries of a dossier a restored server lost, from a referent who reads it. Judged as
   * when first kept - the log's verdict, `idle` and the room, counted against each entry's AUTHOR, so a
   * hand-back is never a way to fill the log and stop an exclusion - save the head they quote, which is
   * the chain's head of their own time. A restored row takes this week: the week it was first kept is
   * in no backup.
   */
  async restoreDossier(account: string, dossierId: Hex, entries64: string[]) {
    return this.guarded('restoreDossier', () =>
      this.db.transaction(async (m) => {
        const row = await this.forReferent(m, account, dossierId, true);
        const dispositif = hexOf(row.dispositifId);
        const held = await this.dossierEntries(m, row.id);
        const chain = this.replay(dispositif, await this.chainEntries(m, row.dispositifId));
        const dossier = VssDossier.stored(dispositif, row.id.toString('hex'), chain, held);
        const week = weekOf(new Date());
        const seen = new Set(held.map((e) => e.toString('base64')));
        let added = 0;
        let eraseChanged = false;
        for (const entry64 of entries64) {
          const entry = Buffer.from(entry64, 'base64');
          if (seen.has(entry.toString('base64'))) continue;
          const { action, room } = dossier.push(chain, entry);
          if (room.need === 'idle') throw this.refused('idle');
          if (!dossierTakes(room)) throw this.refused('full');
          await this.keep(m, dossier, entry, week, chain);
          if (action.kind === 'rotate-depositor') await this.moveAccess(m, row, action.access);
          if (isLife(action)) await this.keepLife(m, row, action, dossier, week);
          // The depositor alone signs these two (the core rules): a referent cannot raise the hold.
          if (action.kind === 'erase-request' || action.kind === 'erase-cancel')
            eraseChanged = true;
          seen.add(entry.toString('base64'));
          added += 1;
        }
        if (added > 0) {
          // A restore that handed back the erase state of a dossier (a cancel may have been lost and
          // another entry since taken for it): its ERASE waits for the depositor's next entry.
          // Durable state, no clock, and never the retention.
          if (eraseChanged) {
            await m.query('UPDATE vss_dossiers SET "held" = true WHERE "id" = $1', [row.id]);
          }
          this.logger.warn(
            `[VSS] a dossier of ${row.dispositifId}: ${added} lost entries handed back`
          );
        }
        return { length: dossier.length };
      })
    );
  }

  // --- Attachments (`vss-blobs.ts`) ---------------------------------------------------------------

  /**
   * A depositor sends one chunk of a file of their report. The same chunk sent again is kept once; a
   * file's size class is fixed by its first chunk. The dispositif's disk cap counts the chunks STORED
   * (a reserved class would let first chunks alone fill it for good); past it a chunk is refused and
   * an error logged, so a flood fills no disk, and a file refused midway is finished from the
   * follow-up page once there is room. The count is serialised per dispositif (an advisory lock taken
   * last, after the dossier's row), so two uploads cannot both take the last room.
   */
  async putBlobChunk(dto: BlobChunkDto): Promise<void> {
    await this.guarded('putBlobChunk', () =>
      this.db.transaction(async (m) => {
        const chunk = { count: dto.count, index: dto.index, data: Buffer.from(dto.data, 'base64') };
        const problem = chunkProblem(chunk);
        if (problem) throw this.refused(problem);
        const row = await this.byCode(m, dto, 'FOR UPDATE');
        const blob = bytes(dto.blob);
        const files: { blobId: Buffer; count: number }[] = await m.query(
          'SELECT DISTINCT "blobId", "count" FROM vss_dossier_blobs WHERE "dossierId" = $1',
          [row.id]
        );
        const file = files.find((f) => f.blobId.equals(blob));
        const [at]: { data: Buffer }[] = file
          ? await m.query(
              'SELECT "data" FROM vss_dossier_blobs WHERE "dossierId" = $1 AND "blobId" = $2 AND "index" = $3',
              [row.id, blob, dto.index]
            )
          : [];
        const verdict = chunkVerdict(
          chunk,
          file ? { count: file.count, data: at?.data ?? null } : null,
          files.length
        );
        if (verdict === 'same') return;
        if (verdict !== 'keep') throw this.refused(verdict);
        await m.query("SELECT pg_advisory_xact_lock(hashtext('vss-blobs:' || $1))", [
          row.dispositifId,
        ]);
        const [{ chunks }]: { chunks: string }[] = await m.query(
          `SELECT count(*) AS "chunks" FROM vss_dossier_blobs b
             JOIN vss_dossiers d ON d."id" = b."dossierId" WHERE d."dispositifId" = $1`,
          [row.dispositifId]
        );
        if ((Number(chunks) + 1) * BLOB_CHUNK_STORED_BYTES > BLOB_BYTES_CAP) {
          this.logger.error(`[VSS] ${row.dispositifId}: attachments are at their disk cap`);
          throw this.refused('storage-full');
        }
        await m.query(
          'INSERT INTO vss_dossier_blobs ("dossierId", "blobId", "count", "index", "data", "week") VALUES ($1, $2, $3, $4, $5, $6)',
          [row.id, blob, dto.count, dto.index, chunk.data, weekOf(new Date())]
        );
      })
    );
  }

  /** The chunks a depositor's dossier holds, per file: what is still to send after an interruption. */
  async heldBlobs(dto: DepositorDto) {
    return this.guarded('heldBlobs', async () => {
      const m = this.db.manager;
      const row = await this.byCode(m, dto);
      return this.blobsOf(m, row.id);
    });
  }

  /** A chunk of a file of one's own report. */
  async depositorBlobChunk(dto: BlobChunkRefDto) {
    return this.guarded('depositorBlobChunk', async () => {
      const m = this.db.manager;
      const row = await this.byCode(m, dto);
      return this.blobChunk(m, row.id, dto.blob, dto.index);
    });
  }

  /** The files a referent's dossier holds, per file, and the chunks of each. */
  async referentBlobs(account: string, dossierId: Hex) {
    return this.guarded('referentBlobs', async () => {
      const m = this.db.manager;
      const row = await this.forReferent(m, account, dossierId);
      return this.blobsOf(m, row.id);
    });
  }

  /** A chunk of a file of a dossier this account reads. */
  async referentBlobChunk(account: string, dossierId: Hex, blob: string, index: number) {
    return this.guarded('referentBlobChunk', async () => {
      const m = this.db.manager;
      const row = await this.forReferent(m, account, dossierId);
      return this.blobChunk(m, row.id, blob, index);
    });
  }

  private async blobsOf(m: EntityManager, dossier: Buffer) {
    const rows: { blobId: Buffer; count: number; held: number[] }[] = await m.query(
      `SELECT "blobId", "count", array_agg("index" ORDER BY "index") AS "held"
         FROM vss_dossier_blobs WHERE "dossierId" = $1 GROUP BY "blobId", "count" ORDER BY "blobId"`,
      [dossier]
    );
    return rows.map((r) => ({ blob: r.blobId.toString('hex'), count: r.count, held: r.held }));
  }

  private async blobChunk(m: EntityManager, dossier: Buffer, blob: string, index: number) {
    const [row]: { data: Buffer }[] = await m.query(
      'SELECT "data" FROM vss_dossier_blobs WHERE "dossierId" = $1 AND "blobId" = $2 AND "index" = $3',
      [dossier, bytes(blob), index]
    );
    if (!row) throw new NotFoundException();
    return { data: row.data.toString('base64') };
  }

  // --- The referents' notes --------------------------------------------------------------------
  // A second log per dossier (docs/wiki/protocols/vss-notes.md), read and written by the referents who
  // read the dossier, never on the depositor's routes.

  /** A referent reads a dossier's notes. */
  async notesRead(account: string, dossierId: Hex, from = 0) {
    return this.guarded('notesRead', async () => {
      const m = this.db.manager;
      const row = await this.forReferent(m, account, dossierId);
      return this.page(m, row.id, from, 'vss_dossier_notes');
    });
  }

  /** A referent writes in a dossier's notes: a note, a new key, a newcomer's keys. */
  async notesAppend(account: string, dossierId: Hex, entry64: string) {
    return this.guarded('notesAppend', () =>
      this.db.transaction(async (m) => {
        const row = await this.forReferent(m, account, dossierId, true);
        const entry = Buffer.from(entry64, 'base64');
        const { chain, main, held, notes } = await this.notesOf(m, row);
        if (held.some((e) => e.equals(entry))) return { length: held.length };
        const { author, room } = notes.push(chain, entry);
        if (chain.accountAt(author, chain.length) !== account)
          throw this.refused('not-your-device');
        // Written under the referents and the exclusions of NOW, so nothing is sealed to somebody gone.
        if (notes.quotedLength !== chain.length || notes.quotedMainLength !== main.length) {
          throw new VssRefusal('broken-chain');
        }
        if (room.need === 'idle') throw this.refused('idle');
        if (!notesTakes(room)) throw this.refused('full');
        await this.keepNote(m, row.id, notes.length - 1, entry);
        return { length: notes.length };
      })
    );
  }

  /**
   * Hands back the notes a restored server lost, from a referent who reads the dossier. Judged as when
   * first kept - the log's verdict, `idle` and the room, counted against each entry's AUTHOR, so a
   * hand-back cannot fill the notes and stop the rekey an exclusion owes - save the heads they quote,
   * which are those of their own time.
   */
  async restoreNotes(account: string, dossierId: Hex, entries64: string[]) {
    return this.guarded('restoreNotes', () =>
      this.db.transaction(async (m) => {
        const row = await this.forReferent(m, account, dossierId, true);
        const { chain, held, notes } = await this.notesOf(m, row);
        const seen = new Set(held.map((e) => e.toString('base64')));
        let added = 0;
        for (const entry64 of entries64) {
          const entry = Buffer.from(entry64, 'base64');
          if (seen.has(entry.toString('base64'))) continue;
          const { room } = notes.push(chain, entry);
          if (room.need === 'idle') throw this.refused('idle');
          if (!notesTakes(room)) throw this.refused('full');
          await this.keepNote(m, row.id, notes.length - 1, entry);
          seen.add(entry.toString('base64'));
          added += 1;
        }
        if (added > 0) {
          this.logger.warn(`[VSS] notes of ${row.dispositifId}: ${added} lost entries handed back`);
        }
        return { length: notes.length };
      })
    );
  }

  /** A dossier's chain, main log and notes, replayed. The caller holds the locks it needs. */
  private async notesOf(m: EntityManager, row: DossierRow) {
    const dispositif = hexOf(row.dispositifId);
    const id = row.id.toString('hex');
    const chain = this.replay(dispositif, await this.chainEntries(m, row.dispositifId));
    const mainEntries = await this.dossierEntries(m, row.id);
    const main = VssDossier.stored(dispositif, id, chain, mainEntries);
    const held = await this.dossierEntries(m, row.id, 'vss_dossier_notes');
    const notes = VssDossier.storedNotes(main, chain, held);
    return { chain, main, held, notes };
  }

  private async keepNote(m: EntityManager, id: Buffer, seq: number, entry: Buffer): Promise<void> {
    await m.query(
      'INSERT INTO vss_dossier_notes ("dossierId", "seq", "entry") VALUES ($1, $2, $3)',
      [id, seq, entry]
    );
  }

  // --- Shared -----------------------------------------------------------------------------------

  /** Judges one entry against its log and keeps it. The caller holds both locks. */
  private async append(
    m: EntityManager,
    row: DossierRow,
    entry64: string,
    isTheirs: (author: Hex, chain: VssChain, depositor: Hex | null) => boolean,
    writer: string | null,
    told: string[]
  ) {
    const dispositif = hexOf(row.dispositifId);
    const entry = Buffer.from(entry64, 'base64');
    const entries = await this.dossierEntries(m, row.id);
    if (entries.some((e) => e.equals(entry))) return { length: entries.length };
    const chain = this.replay(dispositif, await this.chainEntries(m, row.dispositifId));
    const dossier = VssDossier.stored(dispositif, row.id.toString('hex'), chain, entries);
    const { depositor } = dossier;
    const { author, action, room } = dossier.push(chain, entry);
    if (!isTheirs(author, chain, depositor)) throw this.refused('not-your-device');
    this.checkHead(chain, dossier);
    if (room.need === 'idle') throw this.refused('idle');
    if (!dossierTakes(room)) throw this.refused('full');
    const week = weekOf(new Date());
    await this.keep(m, dossier, entry, week, chain);
    if (action.kind === 'rotate-depositor') await this.moveAccess(m, row, action.access);
    if (isLife(action)) await this.keepLife(m, row, action, dossier, week);
    // The depositor writing again settles what a restore may have lost: the hold ends.
    if (writer === null)
      await m.query('UPDATE vss_dossiers SET "held" = false WHERE "id" = $1', [row.id]);
    // Only a message is news to the other referents: an admission, a key, an exclusion or a new
    // code is the scheme's own housekeeping (owner, 2026-12-19). `told` is read after the commit.
    if (action.kind === 'message') told.push(...this.toldOf(chain, dossier, writer));
    return { length: dossier.length };
  }

  /** The accounts to tell of a kept entry (`activityRecipients`), at the chain as this write saw it. */
  private toldOf(chain: VssChain, dossier: VssDossier, writer: string | null): string[] {
    return activityRecipients({
      readers: dossier.readers,
      depositor: dossier.depositor,
      accountOf: (device) => chain.accountAt(device, chain.length),
      writer,
    });
  }

  /**
   * Tells the referents, AFTER the write committed and WITHOUT waiting: the depositor's request must
   * not take longer for having referents. `VssActivityService.tell` never throws, so a push can
   * neither fail the write nor go unobserved.
   */
  private tellReferents(accounts: string[]): void {
    if (accounts.length > 0) void this.activity.tell(accounts);
  }

  /**
   * The numbers of the form a report is being FILED under, read at deposit. A form the scheme never
   * published, or whose numbers cannot be read, refuses the deposit: nothing is kept, and the depositor
   * is told before anything is written. The error log carries a code alone.
   */
  private async filedAtDeposit(m: EntityManager, id: string, dossier: VssDossier) {
    if (dossier.form === null) throw this.refused('form');
    const content = await this.documentText(m, id, dossier.form);
    if (content === null) throw this.refused('form');
    try {
      return schemeNumbers(content);
    } catch (e) {
      if (!(e instanceof SchemeNumbersError)) throw e;
      this.logger.error(`[VSS] a form could not be read at deposit: ${e.fault}`);
      throw this.refused('form');
    }
  }

  /**
   * What the server acts on, kept in the SAME transaction as the entry that decided it, from the state the
   * log leaves: the week a closure was kept in, the week the retention runs out, the week an erase falls
   * due. The retention runs from the closure OR from the withdrawal (a withdrawn dossier is never closed:
   * every closing act is void after it), by the numbers of the form the dossier was filed under, kept on
   * its row at deposit (never read from a document here). The apps
   * judge the log themselves; these columns exist only for `vss-life.service.ts`, which deletes a dossier
   * from them. A cancel and a reopen clear what they take back.
   */
  private async keepLife(
    m: EntityManager,
    row: DossierRow,
    action: Extract<DossierAction, { kind: LifeKind }>,
    dossier: VssDossier,
    week: string
  ): Promise<void> {
    this.logger.debug('[VSS] a life entry kept');
    const [was]: {
      closedWeek: string | null;
      destroyWeek: string | null;
      retentionYears: number | null;
      eraseDueWeek: string | null;
      filedRetentionYears: number;
      filedEraseDelayDays: number;
    }[] = await m.query(
      `SELECT "closedWeek"::text AS "closedWeek", "destroyWeek"::text AS "destroyWeek",
              "retentionYears", "eraseDueWeek"::text AS "eraseDueWeek",
              "filedRetentionYears", "filedEraseDelayDays"
         FROM vss_dossiers WHERE "id" = $1`,
      [row.id]
    );
    if (!was) throw new NotFoundException();
    // The numbers of the form it was filed under, from the row: one path, never a document.
    const filed = {
      retentionYears: was.filedRetentionYears,
      eraseDelayDays: was.filedEraseDelayDays,
    };
    // A closure may keep a dossier LONGER than the form it was filed under promised, never shorter.
    // Judged here, which both the append and the restore route run, so no route skips it.
    if (action.kind === 'close' && action.years < filed.retentionYears) {
      throw this.refused('retention');
    }
    let closedWeek: string | null = null;
    let years: number | null = null;
    let destroy: string | null = null;
    if (dossier.caseState === 'closed' && dossier.retentionYears !== null) {
      closedWeek = action.kind === 'close' ? week : (was?.closedWeek ?? week);
      years = dossier.retentionYears;
      destroy = destroyWeek(closedWeek, years);
    } else if (dossier.caseState === 'withdrawn') {
      if (action.kind === 'withdraw') {
        years = filed.retentionYears;
        destroy = destroyWeek(week, years);
      } else {
        years = was?.retentionYears ?? null;
        destroy = was?.destroyWeek ?? null;
      }
    }
    let erase: string | null = null;
    if (dossier.erasePending) {
      erase =
        action.kind === 'erase-request' || !was?.eraseDueWeek
          ? eraseDueWeek(week, filed.eraseDelayDays)
          : was.eraseDueWeek;
    }
    await m.query(
      `UPDATE vss_dossiers SET "state" = $2, "closedWeek" = $3, "retentionYears" = $4,
              "destroyWeek" = $5, "eraseDueWeek" = $6 WHERE "id" = $1`,
      [row.id, dossier.caseState, closedWeek, years, destroy, erase]
    );
  }

  /** The weeks the server holds for a dossier, as the screens show them (never a time of day). */
  private async lifeWeeks(m: EntityManager, id: Buffer) {
    const [row]: {
      closedWeek: string | null;
      destroyWeek: string | null;
      eraseDueWeek: string | null;
    }[] = await m.query(
      `SELECT "closedWeek"::text AS "closedWeek", "destroyWeek"::text AS "destroyWeek",
                "eraseDueWeek"::text AS "eraseDueWeek" FROM vss_dossiers WHERE "id" = $1`,
      [id]
    );
    return {
      closedWeek: row?.closedWeek ?? null,
      destroyWeek: row?.destroyWeek ?? null,
      eraseDueWeek: row?.eraseDueWeek ?? null,
    };
  }

  /** A rotated code: the locator and token the depositor comes back with from now on. */
  private async moveAccess(
    m: EntityManager,
    row: DossierRow,
    access: { locator: Hex; tokenHash: Hex }
  ): Promise<void> {
    await m.query('UPDATE vss_dossiers SET "locator" = $2, "tokenHash" = $3 WHERE "id" = $1', [
      row.id,
      bytes(access.locator),
      bytes(access.tokenHash),
    ]);
  }

  private async keep(
    m: EntityManager,
    dossier: VssDossier,
    entry: Buffer,
    week: string,
    chain: VssChain
  ) {
    const id = bytes(dossier.id);
    await m.query(
      'INSERT INTO vss_dossier_entries ("dossierId", "seq", "entry", "week") VALUES ($1, $2, $3, $4)',
      [id, dossier.length - 1, entry, week]
    );
    const readers = dossier.readers.filter((r) => r !== dossier.depositor).map(bytes);
    // A device removed from the readers is TOLD, by a notice written in this same transaction (a read of
    // the dossier answers it a plain 404, which says nothing); one re-added loses its notice. Only a
    // device STILL IN POST is told: one gone from the chain will never ask, and its removal already
    // released everything it owed. The generation comes from a sequence (a logical counter, never a
    // clock): a notice written after another was deleted always carries a larger one, which is what
    // binds a confirmation to the notice the device was told. Restoring an OLDER dump rewinds the
    // sequence; the residual window (a notice written after the dump, then met by a stale confirmation
    // under a reused value) ends in a drop the newer notice asked for too, so it is accepted.
    await m.query(
      `WITH gone AS (
         DELETE FROM vss_dossier_readers WHERE "dossierId" = $1 AND NOT ("device" = ANY($2)) RETURNING "device")
       INSERT INTO vss_dossier_revocations ("dossierId", "dispositifId", "device", "generation")
       SELECT $1, (SELECT "dispositifId" FROM vss_dossiers WHERE "id" = $1), "device", nextval('vss_forget_generation')
         FROM gone WHERE "device" = ANY($3)
       ON CONFLICT DO NOTHING`,
      [id, readers, chain.inPost().map(bytes)]
    );
    await m.query(
      `INSERT INTO vss_dossier_readers ("dossierId", "device") SELECT $1, unnest($2::bytea[])
       ON CONFLICT DO NOTHING`,
      [id, readers]
    );
    await m.query(
      'DELETE FROM vss_dossier_revocations WHERE "dossierId" = $1 AND "device" = ANY($2)',
      [id, readers]
    );
  }

  /**
   * THE ONE REPLAY of a stored chain on a route. A scheme of the classical format is GONE, not merely
   * unreadable: the answer is what tells a phone to forget what it holds of it, which a refusal never
   * does and an absence must never do.
   */
  private replay(dispositif: Hex, entries: Buffer[]): VssChain {
    if (isRetiredChain(entries)) {
      this.logger.warn(`[VSS] a retired scheme was asked for: ${dispositif.slice(0, 8)}`);
      throw new GoneException({ code: 'retired-scheme' });
    }
    return VssChain.stored(dispositif, entries);
  }

  private async dispositif(
    m: EntityManager,
    id: string,
    lock: '' | 'FOR SHARE' | 'FOR UPDATE' = ''
  ): Promise<DispositifRow> {
    const [row] = await m.query(`SELECT * FROM vss_dispositifs WHERE "id" = $1 ${lock}`, [id]);
    if (!row) throw new NotFoundException();
    return row as DispositifRow;
  }

  private async chainEntries(m: EntityManager, id: string): Promise<Buffer[]> {
    const rows: { entry: Buffer }[] = await m.query(
      'SELECT "entry" FROM vss_chain_entries WHERE "dispositifId" = $1 ORDER BY "seq"',
      [id]
    );
    return rows.map((r) => r.entry);
  }

  private async documentText(m: EntityManager, id: string, hash: Hex): Promise<string | null> {
    const [row] = await m.query(
      'SELECT "content" FROM vss_documents WHERE "dispositifId" = $1 AND "hash" = $2',
      [id, bytes(hash)]
    );
    return row?.content ?? null;
  }

  private async dossierEntries(
    m: EntityManager,
    id: Buffer,
    log: LogTable = 'vss_dossier_entries'
  ): Promise<Buffer[]> {
    const rows: { entry: Buffer }[] = await m.query(
      `SELECT "entry" FROM ${log} WHERE "dossierId" = $1 ORDER BY "seq"`,
      [id]
    );
    return rows.map((r) => r.entry);
  }

  /** Entries from `from` on, up to {@link PAGE_BYTES}, at least one; and how long the log is. */
  private async page(
    m: EntityManager,
    id: Buffer,
    from = 0,
    log: LogTable = 'vss_dossier_entries'
  ) {
    const rows: { entry: Buffer }[] = await m.query(
      `SELECT "entry" FROM (
         SELECT "seq", "entry", sum(octet_length("entry")) OVER (ORDER BY "seq") - octet_length("entry") AS "before"
           FROM ${log} WHERE "dossierId" = $1 AND "seq" >= $2
       ) e WHERE "before" < $3 ORDER BY "seq"`,
      [id, from, PAGE_BYTES]
    );
    const [{ length }] = await m.query(
      `SELECT count(*)::int AS "length" FROM ${log} WHERE "dossierId" = $1`,
      [id]
    );
    return { entries: base64(rows.map((r) => r.entry)), length: length as number };
  }

  /** The dossier a follow-up code opens. A wrong token and an unknown locator are one answer. */
  private async byCode(
    m: EntityManager,
    dto: DepositorDto,
    lock: '' | 'FOR UPDATE' = ''
  ): Promise<DossierRow> {
    const [row]: DossierRow[] = await m.query(
      `SELECT * FROM vss_dossiers WHERE "locator" = $1 ${lock}`,
      [bytes(dto.locator)]
    );
    if (!row || !timingSafeEqual(bytes(sha256(bytes(dto.token))), row.tokenHash)) {
      throw new NotFoundException();
    }
    // After the token, so a guess learns nothing. The genesis alone names the format.
    const [genesis]: { entry: Buffer }[] = await m.query(
      'SELECT "entry" FROM vss_chain_entries WHERE "dispositifId" = $1 AND "seq" = 0',
      [row.dispositifId]
    );
    if (genesis && isRetiredChain([genesis.entry])) {
      this.logger.debug('[VSS] a dossier of a retired scheme was asked for');
      throw new GoneException({ code: 'retired-scheme' });
    }
    return row;
  }

  /** A dossier this account reads, or a 404 that says nothing more. */
  private async forReferent(m: EntityManager, account: string, dossierId: Hex, locked = false) {
    const select = 'SELECT * FROM vss_dossiers WHERE "id" = $1';
    let [found]: DossierRow[] = await m.query(select, [bytes(dossierId)]);
    if (!found) throw await this.absent(m, account, dossierId);
    if (locked) {
      await this.dispositif(m, found.dispositifId, 'FOR SHARE');
      // The row as locked: a sweep may have deleted it between the two reads, and that is a 404.
      [found] = await m.query(`${select} FOR UPDATE`, [found.id]);
      if (!found) throw await this.absent(m, account, dossierId);
    }
    const chain = this.replay(
      hexOf(found.dispositifId),
      await this.chainEntries(m, found.dispositifId)
    );
    const [reads] = await m.query(
      'SELECT 1 FROM vss_dossier_readers WHERE "dossierId" = $1 AND "device" = ANY($2) LIMIT 1',
      [found.id, chain.devicesOf(account).map(bytes)]
    );
    if (!reads) throw new NotFoundException();
    return found;
  }

  /**
   * What a read of a dossier that is not there answers: 410 `destroyed` when the sweep destroyed it AND this
   * account has a device that has not yet confirmed it, a 404 that says nothing otherwise. Only an
   * ANSWER tells a phone to forget; an absence (a restored server) never does.
   */
  private async absent(m: EntityManager, account: string, dossierId: Hex): Promise<HttpException> {
    const [tomb]: { dispositifId: string }[] = await m.query(
      'SELECT "dispositifId" FROM vss_dossier_tombstones WHERE "dossierId" = $1',
      [bytes(dossierId)]
    );
    if (!tomb) return new NotFoundException();
    const chain = this.replay(
      hexOf(tomb.dispositifId),
      await this.chainEntries(m, tomb.dispositifId)
    );
    const [owed] = await m.query(
      'SELECT 1 FROM vss_dossier_tombstone_devices WHERE "dossierId" = $1 AND "device" = ANY($2) LIMIT 1',
      [bytes(dossierId), chain.devicesOf(account).map(bytes)]
    );
    if (!owed) return new NotFoundException();
    this.logger.debug('[VSS] a destroyed dossier was asked for');
    return new GoneException({ code: 'destroyed' });
  }

  /** A device must be one the account has in post: the ack and the list name one. */
  private async ownDevice(
    m: EntityManager,
    account: string,
    id: string,
    device: Hex,
    lock: '' | 'FOR SHARE' = ''
  ): Promise<Buffer> {
    await this.dispositif(m, id, lock);
    const chain = this.replay(hexOf(id), await this.chainEntries(m, id));
    if (!chain.devicesOf(account).includes(device)) throw this.refused('not-your-device');
    return bytes(device);
  }

  /**
   * The dossiers `device` must forget: those the sweep destroyed that it has not confirmed, and those the
   * depositor removed it from. Ids only, no content, at most {@link FORGET_PAGE} per answer in id order
   * from `after` (exclusive): the phone drops and confirms one page, then asks for the next.
   */
  async listDestroyed(account: string, id: string, device: Hex, after: string = '') {
    return this.guarded('listDestroyed', async () => {
      const m = this.db.manager;
      const mine = await this.ownDevice(m, account, id, device);
      // One entry per dossier, with the newest generation among the device's rows for it (a dossier can
      // be both destroyed and revoked): the confirmation names it and deletes nothing newer.
      const rows: { dossierId: Buffer; generation: string }[] = await m.query(
        `SELECT "dossierId", max("generation")::text AS "generation" FROM (
           SELECT d."dossierId", d."generation" FROM vss_dossier_tombstone_devices d
             JOIN vss_dossier_tombstones t ON t."dossierId" = d."dossierId"
            WHERE t."dispositifId" = $1 AND d."device" = $2
           UNION ALL
           SELECT "dossierId", "generation" FROM vss_dossier_revocations
            WHERE "dispositifId" = $1 AND "device" = $2
         ) forgotten WHERE "dossierId" > $3
         GROUP BY "dossierId" ORDER BY "dossierId" LIMIT $4`,
        [id, mine, bytes(after), FORGET_PAGE]
      );
      return {
        destroyed: rows.map((r) => ({ id: r.dossierId.toString('hex'), generation: r.generation })),
      };
    });
  }

  /**
   * Whether ONE device of the account still reads a dossier, for the phone that must settle a forget
   * ledger after a lost answer: a read answers for ANY device of the account, which says nothing about
   * this one. 200 when the device is among the dossier's readers; 410 destroyed when it still owes the
   * confirmation of a destroyed one; 404 otherwise (revoked, never a reader, or gone). The device must be
   * the account's own in-post device (the refusal of the ack), so nothing is learned about another's.
   * Under the scheme lock like every other reader of these rows.
   */
  async readerProbe(account: string, id: string, dossierId: Hex, device: Hex) {
    return this.guarded('readerProbe', () =>
      this.db.transaction(async (m) => {
        const mine = await this.ownDevice(m, account, id, device, 'FOR SHARE');
        const target = bytes(dossierId);
        const [reads] = await m.query(
          `SELECT 1 FROM vss_dossier_readers r JOIN vss_dossiers d ON d."id" = r."dossierId"
            WHERE r."dossierId" = $1 AND r."device" = $2 AND d."dispositifId" = $3`,
          [target, mine, id]
        );
        if (reads) return {};
        const [owed] = await m.query(
          `SELECT 1 FROM vss_dossier_tombstone_devices d JOIN vss_dossier_tombstones t ON t."dossierId" = d."dossierId"
            WHERE d."dossierId" = $1 AND d."device" = $2 AND t."dispositifId" = $3`,
          [target, mine, id]
        );
        if (owed) throw new GoneException({ code: 'destroyed' });
        throw new NotFoundException();
      })
    );
  }

  /**
   * (A CTE for each delete: TypeORM answers a bare DELETE with a pair, not the rows.)
   * A device confirms it forgot dossiers, each BOUND to the generation it was listed under: only rows of
   * that generation or older go, so a notice written after the list (the device was re-added, then
   * excluded again) is never deleted by a stale confirmation. The answer names the dossiers a row was
   * really deleted for: only those may the phone drop. A tombstone with no device left goes with them, so
   * the opaque id lives only until every referent device has confirmed. Idempotent.
   *
   * Same locks and same order as every writer of these rows: the scheme FOR SHARE first (a chain write
   * that releases rows takes it FOR UPDATE, so the two never interleave), then the revocations, then the
   * tombstone devices, each by dossier id (the order a deadlock needs to be impossible).
   */
  async ackDestroyed(account: string, id: string, device: Hex, forgotten: ForgottenRef[]) {
    return this.guarded('ackDestroyed', () =>
      this.db.transaction(async (m) => {
        const mine = await this.ownDevice(m, account, id, device, 'FOR SHARE');
        const ids = forgotten.map((f) => bytes(f.id as Hex));
        const generations = forgotten.map((f) => f.generation);
        const revoked: { dossierId: Buffer }[] = await m.query(
          `WITH d AS (DELETE FROM vss_dossier_revocations WHERE ctid = ANY(ARRAY(
             SELECT r.ctid FROM vss_dossier_revocations r
               JOIN unnest($1::bytea[], $2::bigint[]) a("id", "generation")
                 ON a."id" = r."dossierId" AND r."generation" <= a."generation"
              WHERE r."device" = $3 AND r."dispositifId" = $4
              ORDER BY r."dossierId" FOR UPDATE OF r))
            RETURNING "dossierId") SELECT "dossierId" FROM d`,
          [ids, generations, mine, id]
        );
        const pending: { dossierId: Buffer }[] = await m.query(
          `WITH d AS (DELETE FROM vss_dossier_tombstone_devices WHERE ctid = ANY(ARRAY(
             SELECT d.ctid FROM vss_dossier_tombstone_devices d
               JOIN vss_dossier_tombstones t ON t."dossierId" = d."dossierId"
               JOIN unnest($1::bytea[], $2::bigint[]) a("id", "generation")
                 ON a."id" = d."dossierId" AND d."generation" <= a."generation"
              WHERE d."device" = $3 AND t."dispositifId" = $4
              ORDER BY d."dossierId" FOR UPDATE OF d))
            RETURNING "dossierId") SELECT "dossierId" FROM d`,
          [ids, generations, mine, id]
        );
        await this.dropSettled(m, ids);
        const confirmed = new Set([...revoked, ...pending].map((r) => r.dossierId.toString('hex')));
        this.logger.debug(
          `[VSS] a device confirmed ${pending.length} destroyed and ${revoked.length} revoked dossiers`
        );
        return { confirmed: [...confirmed].sort() };
      })
    );
  }

  /** Deletes the tombstones among `ids` that no device still owes a confirmation for. */
  private async dropSettled(m: EntityManager, ids: Buffer[]): Promise<void> {
    await m.query(
      `DELETE FROM vss_dossier_tombstones t WHERE t."dossierId" = ANY($1)
          AND NOT EXISTS (SELECT 1 FROM vss_dossier_tombstone_devices d WHERE d."dossierId" = t."dossierId")`,
      [ids]
    );
  }

  /**
   * A device that left the chain will never confirm: its removal IS the proof, so its pending rows go
   * (and the tombstones it alone held). Run after every chain write, so the chain as kept decides.
   */
  private async releaseDeparted(m: EntityManager, id: string, chain: VssChain): Promise<void> {
    // Revocations first, then tombstone devices, each by dossier id: the order the confirmation takes too.
    const revoked: { dossierId: Buffer }[] = await m.query(
      `WITH d AS (DELETE FROM vss_dossier_revocations WHERE ctid = ANY(ARRAY(
         SELECT ctid FROM vss_dossier_revocations
          WHERE "dispositifId" = $1 AND NOT ("device" = ANY($2)) ORDER BY "dossierId" FOR UPDATE))
        RETURNING "dossierId") SELECT "dossierId" FROM d`,
      [id, chain.inPost().map(bytes)]
    );
    const pending: { dossierId: Buffer }[] = await m.query(
      `WITH d AS (DELETE FROM vss_dossier_tombstone_devices WHERE ctid = ANY(ARRAY(
         SELECT d.ctid FROM vss_dossier_tombstone_devices d
           JOIN vss_dossier_tombstones t ON t."dossierId" = d."dossierId"
          WHERE t."dispositifId" = $1 AND NOT (d."device" = ANY($2))
          ORDER BY d."dossierId" FOR UPDATE OF d))
        RETURNING "dossierId") SELECT "dossierId" FROM d`,
      [id, chain.inPost().map(bytes)]
    );
    const done = { pending: pending.length, revoked: revoked.length };
    // The tombstones nobody owes a confirmation for any more (in the same transaction, so after the
    // statement above: a statement does not see its own deletions).
    const [{ settled }]: { settled: number }[] = await m.query(
      `WITH s AS (
         DELETE FROM vss_dossier_tombstones t WHERE t."dispositifId" = $1
            AND NOT EXISTS (SELECT 1 FROM vss_dossier_tombstone_devices d WHERE d."dossierId" = t."dossierId")
          RETURNING 1)
       SELECT count(*)::int AS settled FROM s`,
      [id]
    );
    if (done.pending + done.revoked + settled > 0) {
      this.logger.debug(
        `[VSS] devices left the chain: ${done.pending} pending and ${done.revoked} revoked rows released, ${settled} tombstones settled`
      );
    }
  }

  private async isFiled(dossierId: Hex, entry: Buffer): Promise<boolean> {
    const [first] = await this.db.query(
      'SELECT 1 FROM vss_dossier_entries WHERE "dossierId" = $1 AND "seq" = 0 AND "entry" = $2',
      [bytes(dossierId), entry]
    );
    return first !== undefined;
  }

  /** An entry must be written under the referents of NOW, so nothing is sealed to somebody gone. */
  private checkHead(chain: VssChain, dossier: VssDossier): void {
    if (dossier.quotedLength !== chain.length) throw new VssRefusal('broken-chain');
  }

  /** Reports filed this hour, counted in Redis so no row says when one was. */
  private async filedThisHour(id: string): Promise<number> {
    return this.counted(async () => Number((await this.redis.get(this.hourKey(id))) ?? 0));
  }

  /** Takes a place in the hour, and says which one. */
  private async countFiled(hour: string): Promise<number> {
    return this.onHour(
      hour,
      "local n = redis.call('INCR', KEYS[1]) redis.call('EXPIRE', KEYS[1], 3600) return n"
    );
  }

  /** Gives the place back: the report was not filed. Never below an hour that has since been forgotten. */
  private async uncount(hour: string): Promise<void> {
    await this.onHour(
      hour,
      "if redis.call('EXISTS', KEYS[1]) == 1 then return redis.call('DECR', KEYS[1]) end return 0"
    );
  }

  private onHour(hour: string, script: string): Promise<number> {
    return this.counted(async () => Number(await this.redis.evalScript(script, [hour], [])));
  }

  /** The wall, then the price, once `filed` reports were filed this hour. */
  private checkFlood(id: string, challenge: Buffer, filed: number): void {
    if (filed >= DEPOSITS_PER_HOUR) {
      this.logger.error(`[VSS] ${DEPOSITS_PER_HOUR} reports filed this hour in ${id} - refused`);
      throw new HttpException({ code: 'too-many' }, HttpStatus.TOO_MANY_REQUESTS);
    }
    // The app pays again and files: no line, as for a lost race.
    if (!isPriceOf(challenge, filed)) throw new ConflictException({ code: 'price-rose' });
  }

  private hourKey(id: string): string {
    return `vss:deposits:${id}:${Math.floor(Date.now() / 3_600_000)}`;
  }

  /** A report refused because a counter is down would be the worse failure: it counts as none. */
  private async counted(read: () => Promise<number>): Promise<number> {
    try {
      return await read();
    } catch (e) {
      this.logger.error(`[VSS] deposits are not counted: ${(e as Error).name}`);
      return 0;
    }
  }

  private refused(code: string): BadRequestException {
    this.logger.warn(`[VSS] refused: ${code}`);
    return new BadRequestException({ code });
  }

  /**
   * Turns a refusal into its answer, and keeps every other failure OUT of the log but for its name:
   * a database error carries its parameters, and here those are a dossier.
   */
  private async guarded<T>(what: string, run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (e) {
      if (e instanceof HttpException) throw e;
      if (e instanceof VssRefusal) {
        const body = { code: e.code };
        if (e.code === 'broken-chain' || e.code === 'chain-behind') {
          // A depositor who lost a race is about to file: no line, see above.
          if (!ANONYMOUS.has(what)) this.logger.warn(`[VSS] ${what} starts again: ${e.code}`);
          throw new ConflictException(body);
        }
        this.logger.warn(`[VSS] ${what} refused: ${e.code}`);
        throw e.code.startsWith('void:')
          ? new UnprocessableEntityException(body)
          : new BadRequestException(body);
      }
      const { name, code } = e as Error & { code?: string };
      this.logger.error(`[VSS] ${what} failed: ${name} ${code ?? ''}`);
      throw new InternalServerErrorException();
    }
  }
}
