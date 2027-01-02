/**
 * UploadSessionService - the streamed, resumable upload (docs/wiki/services/media-streaming-upload.md,
 * WP-S1). Additive: the single-block POST and the `upload/chunk/*` routes are untouched.
 *
 * THE SHAPE, and what each choice replaces in the chunk routes:
 *  - a session is declared at `init` with its exact size, part size and the 20 public header bytes of
 *    the `segmented-v1` blob - or, for a `single-block` blob (a post photo, which the link preview and
 *    every legacy reader read as ONE AES-GCM block), with no header at all - and reserves the daily
 *    budget ONCE;
 *  - each part is the raw request body, held to its exact length, and stored as an object of its own
 *    under a key minted for that ATTEMPT; a re-sent part writes a new object and switches its row to
 *    it, so a retry after a lost answer never corrupts the blob (the chunk route APPENDS);
 *  - the server's own list of received parts is the resume fact;
 *  - `complete` demands every part and the exact size, and is idempotent through a memo, so a lost
 *    answer is answered again with the same `mediaId`.
 *
 * NOTHING OF A SESSION LIVES IN THIS PROCESS (slice 3 of moving media-service's state to Postgres,
 * docs/wiki/services/media-state-postgres.md, "Moving the state to Postgres (owner, 2026-12-05)"). The session and its parts are
 * rows ({@link UploadSessionStore}, reached through the index's store), the staged bytes are objects
 * under `upload-staging/`, and the reservation is a ledger row owned by the SESSION - so any replica
 * takes the next part, answers the status or runs the `complete`, and a restart forgets nothing.
 * Who may change a session is decided on its row: a `complete` claims it with this replica's boot,
 * and that claim blocks parts and disposals exactly while the boot's liveness lock is held.
 */
import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Inject,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  UnprocessableEntityException,
  UnauthorizedException,
} from '@nestjs/common';
import { UPLOAD_TICKET_MAX_MS, mintUploadTicket, uploadTicketMatches } from './upload-ticket';
import { Readable, Transform, Writable, type TransformCallback } from 'stream';
import { pipeline } from 'stream/promises';
import { v4 as uuidv4 } from 'uuid';
import {
  MEDIA_INDEX,
  MediaService,
  type MediaMetaEntry,
  type RetentionClass,
} from './media.service';
import { StorageService } from './storage.service';
import type { MediaIndex } from './media-index';
import {
  MAX_PARTS,
  PART_MAX_BYTES,
  PART_MIN_BYTES,
  SEGMENTED_HEADER_BYTES,
  SINGLE_BLOCK_ENCODING,
  UPLOAD_COMPLETING,
  declaredBlobShape,
  effectiveSessionExpiry,
  expectedPartLength,
  partCount,
  uploadSessionTtlMs,
} from './upload-session';
import {
  UPLOAD_STAGING_PREFIX,
  isChunkSession,
  sessionIdOfStagingKey,
  stagingChunkKey,
  stagingPartKey,
  stagingPrefixOf,
  type CapRefusal,
  type PartOutcome,
  type RemoveGuard,
  type StoredPart,
  type StoredSession,
  type UploadSessionStore,
} from './upload-session-store';
import { OwnerErasedException } from './erased-owners';
import { ByteBudget } from './byte-budget';

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const HOUR_MS = 60 * 60 * 1000;
/** The refusal the chunk routes have always answered when a session outgrows the policy. */
const CHUNK_OVER_POLICY = 'Chunked upload exceeds 100 MB policy';

function positiveIntEnv(name: string, fallback: number): number {
  const parsed = Number.parseInt(process.env[name] ?? '', 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

/** Why a session ended: written in its log line. */
type EndCause = 'cancelled' | 'expired' | 'refused' | 'erased';

/**
 * Counts bytes through the pipe, refuses the one past the declared length, and keeps the part -
 * at most {@link PART_MAX_BYTES}, the object store's client would hold it whole to sign it anyway.
 */
class PartGuard extends Transform {
  bytes = 0;
  readonly chunks: Buffer[] = [];
  constructor(private readonly expected: number) {
    super();
  }
  override _transform(chunk: Buffer, _enc: BufferEncoding, cb: TransformCallback) {
    this.bytes += chunk.length;
    if (this.bytes > this.expected) {
      cb(new PayloadTooLargeException(`part body exceeds its declared ${this.expected} bytes`));
      return;
    }
    this.chunks.push(chunk);
    cb();
  }
}

/** A sink that drops nothing it is not given: the guard keeps the bytes, this ends the pipeline. */
function endOfPipe(): Writable {
  return new Writable({
    write(_chunk, _enc, cb) {
      cb();
    },
  });
}

/** The errors of a chunk `complete` that end its session for good (see `endsSession`). */
const endsChunkSession = new WeakSet<object>();

/** Marks `err` as one that ends the chunk session it was thrown for, and returns it. */
function endsSession<T>(err: T): T {
  if (typeof err === 'object' && err !== null) endsChunkSession.add(err);
  return err;
}

/**
 * Whether `err` is a daily-budget REFUSAL (the 422 of the member's bound, the 429 of the chat-reel
 * budget): an answer about the member, as opposed to a ledger failure. Classified by the type the
 * throw carries (an `HttpException` and its status), never by its message.
 */
function isBudgetRefusal(err: unknown): boolean {
  return (
    err instanceof HttpException &&
    (err.getStatus() === HttpStatus.UNPROCESSABLE_ENTITY ||
      err.getStatus() === HttpStatus.TOO_MANY_REQUESTS)
  );
}

/** The 409 of a session another replica is completing: typed by `code`, never by its message. */
function completingConflict(): ConflictException {
  return new ConflictException({
    statusCode: HttpStatus.CONFLICT,
    message: 'Upload is being completed',
    code: UPLOAD_COMPLETING,
  });
}

@Injectable()
export class UploadSessionService {
  private readonly logger = new Logger(UploadSessionService.name);
  private readonly ttlMs = uploadSessionTtlMs();
  private readonly maxOpenPerOwner = positiveIntEnv('MEDIA_UPLOAD_SESSION_MAX_OPEN', 4);
  /**
   * Open legacy chunk sessions one member may hold (each up to the 100 MB policy, so 8 bound a
   * member's share of the shared object store at ~800 MB). More generous than the resumable cap:
   * the current client opens one per blob over 8 MiB and releases it on failure, best effort.
   */
  private readonly maxOpenChunkPerOwner = positiveIntEnv('MEDIA_CHUNK_SESSION_MAX_OPEN', 8);
  /** Bytes the open sessions may declare in total: what the staging prefix may hold at once. */
  private readonly maxStagedBytes = positiveIntEnv(
    'MEDIA_UPLOAD_SESSION_MAX_STAGED_BYTES',
    2 * 1024 * 1024 * 1024
  );
  /** What one member may hold staged at once, summed over their open sessions' declared sizes. */
  private readonly maxOwnerStagedBytes = positiveIntEnv(
    'MEDIA_UPLOAD_SESSION_MAX_OWNER_BYTES',
    256 * 1024 * 1024
  );
  /**
   * A session that NO part ever started to reach is held this long, not 24 h: it costs a
   * daily-budget reservation and staging room, and an opener who never sends anything must not hold
   * either for a day.
   */
  private readonly emptyTtlMs = positiveIntEnv('MEDIA_UPLOAD_SESSION_EMPTY_TTL_MS', 15 * 60 * 1000);
  /**
   * What the parts being received may hold in memory at once. The S3 client reads a body of this
   * size whole into one buffer to sign it (a stream would not change that), so a part is buffered
   * whole - at most 8 MiB, twice over for the instant its chunks are joined - and the bound that
   * keeps the heap flat is HOW MANY parts are buffered, here: a part over the budget waits (its body
   * unread, so the sender is held back by TCP) for another to be stored. 128 MiB = eight 8 MiB parts.
   */
  private readonly partBuffers = new ByteBudget(
    positiveIntEnv('MEDIA_UPLOAD_PART_BUFFER_BYTES', 128 * 1024 * 1024)
  );
  /**
   * The `complete`s running in THIS process, by session: a second one for the same session awaits the
   * first and answers what it answers (the memo's `mediaId`) instead of being refused. Set in the
   * same synchronous run that finds it empty, so two cannot both start.
   */
  private readonly completions = new Map<string, Promise<{ mediaId: string }>>();
  /** Serialises the claim step and the reclaim of a stale claim, per session, in this process. */
  private readonly claimLocks = new Map<string, Promise<void>>();
  constructor(
    private readonly media: MediaService,
    private readonly storage: StorageService,
    @Inject(MEDIA_INDEX) private readonly meta: MediaIndex<MediaMetaEntry>
  ) {
    const sweepMs = positiveIntEnv('MEDIA_RETENTION_SWEEP_MS', HOUR_MS);
    const timer = setInterval(() => {
      void this.sweep().catch((err) => this.logger.error(`session sweep failed: ${String(err)}`));
    }, sweepMs);
    timer.unref();
  }

  private get store(): UploadSessionStore {
    return this.meta.sessions;
  }

  // --- routes' operations ---------------------------------------------------------------------

  /**
   * Opens a session. Refusals are ANSWERS, typed: 400 malformed, 413 over the ceiling or over the
   * 8 MiB part invariant, 429 over the daily budget, the open-session cap or the staging budget.
   */
  async init(
    ownerId: string,
    input: {
      retentionClass?: RetentionClass;
      totalBytes: unknown;
      partBytes: unknown;
      header: unknown;
      encoding?: unknown;
      /** `true`: also mint an upload ticket (`upload-ticket.ts`) for a background uploader. */
      ticket?: unknown;
    },
    maxBytes: number,
    issuedAt?: number
  ): Promise<{
    uploadId: string;
    partBytes: number;
    totalParts: number;
    expiresAt: number;
    ticket?: string;
  }> {
    // Nothing staged, nothing reserved for an erased owner's old credential (`issuedAt`, the token's
    // mint): its `complete` would be refused anyway. A person who came back opens sessions as anyone.
    await this.media.assertOwnerNotErased(ownerId, issuedAt, 'upload session init');
    const { totalBytes, partBytes } = input;
    if (!Number.isSafeInteger(totalBytes) || (totalBytes as number) <= 0) {
      throw new BadRequestException('totalBytes must be a positive integer');
    }
    if (!Number.isSafeInteger(partBytes) || (partBytes as number) < PART_MIN_BYTES) {
      throw new BadRequestException(`partBytes must be an integer of at least ${PART_MIN_BYTES}`);
    }
    const total = totalBytes as number;
    const part = partBytes as number;
    if (part > PART_MAX_BYTES) {
      this.logger.warn(`Upload session refused for ${ownerId}: partBytes ${part} over the cap`);
      throw new PayloadTooLargeException(`partBytes exceeds ${PART_MAX_BYTES} bytes`);
    }
    if (total > maxBytes) {
      this.logger.warn(`Upload session refused for ${ownerId}: ${total} bytes over ${maxBytes}`);
      throw new PayloadTooLargeException(`totalBytes exceeds ${maxBytes} bytes`);
    }
    const totalParts = partCount(total, part);
    if (totalParts > MAX_PARTS) {
      throw new BadRequestException(
        `partBytes is too small: ${totalParts} parts, max ${MAX_PARTS}`
      );
    }
    // Keyless: a segmented blob's header must imply exactly `total`; a single-block one has no
    // header and is only held to its tag (`declaredBlobShape`).
    const shape = declaredBlobShape(input.encoding, input.header, total);

    // Sessions past their window are ended now, not at the next sweep; the caps below already count
    // them for nothing, so this is not awaited.
    void this.disposeExpired();

    const minted = input.ticket === true ? mintUploadTicket() : null;
    const now = Date.now();
    const session: StoredSession = {
      id: uuidv4(),
      ownerId,
      ...(input.retentionClass ? { retentionClass: input.retentionClass } : {}),
      totalBytes: total,
      partBytes: part,
      ...(shape.headerHex ? { headerHex: shape.headerHex } : { encoding: SINGLE_BLOCK_ENCODING }),
      createdAt: now,
      expiresAt: now + this.ttlMs,
      // A ticketed session is held for its whole window: its first part may leave long after this
      // answer (a phone with no network), and only this account could reopen a lapsed one.
      touched: minted !== null,
      ...(minted ? { ticketHash: minted.ticketHash } : {}),
      completingBoot: null,
      // Counted against its opener only until the budget below has been reserved.
      budgetPending: true,
    };
    // The caps are judged and the row inserted under ONE lock, every replica's sessions counted.
    let refused: CapRefusal;
    try {
      refused = await this.store.insertUnderCaps(session, {
        maxOpenPerOwner: this.maxOpenPerOwner,
        maxStagedBytes: this.maxStagedBytes,
        maxOwnerStagedBytes: this.maxOwnerStagedBytes,
        emptyTtlMs: this.emptyTtlMs,
        now,
      });
    } catch (err) {
      this.logger.error(`Upload session for ${ownerId} could not be opened: ${String(err)}`);
      throw new InternalServerErrorException('Could not open the upload session');
    }
    if (refused) this.refuseOverCap(ownerId, total, refused);
    // The budget AFTER the row: the reservation is the session's (`media_upload_ledger.session_id`),
    // and a ledger section deletes a reservation whose session has no open row. Refused (the 429 or
    // 422 of a daily budget), the row goes and the refusal is the answer.
    try {
      await this.media.reserveUploadBudget(input.retentionClass, ownerId, total, session.id);
    } catch (err) {
      await this.removeRow(session.id, 'its budget was refused');
      throw err;
    }
    try {
      await this.store.settleBudget(session.id);
    } catch (err) {
      // The budget is reserved and the session is real: only its weight on OTHER members' staging
      // cap is missing, until it ends. The opener is answered.
      this.logger.error(
        `Upload session ${session.id}: its budget was reserved but not marked, it stays off other members' staging cap until it ends: ${String(err)}`
      );
    }
    this.logger.log(
      `Upload session ${session.id} opened by ${ownerId}: ${total} bytes in ${totalParts} part(s) of ${part} (class=${input.retentionClass ?? 'unclassified'}, ${shape.headerHex ? 'segmented-v1' : SINGLE_BLOCK_ENCODING}${minted ? ', with an upload ticket' : ''})`
    );
    return {
      uploadId: session.id,
      partBytes: part,
      totalParts,
      expiresAt: effectiveSessionExpiry(session, this.emptyTtlMs),
      ...(minted ? { ticket: minted.ticket } : {}),
    };
  }

  /**
   * {@link putPart} for a caller holding the session's upload ticket instead of the account's token:
   * the ticket names the session, the session names the owner, and every check of a part applies.
   */
  async putPartByTicket(
    ticket: string | undefined,
    id: string,
    index: unknown,
    body: Readable,
    contentLength: number | undefined
  ): Promise<{ index: number; receivedCount: number }> {
    const ownerId = await this.ownerOfTicket(ticket, id);
    return this.putPart(ownerId, id, index, body, contentLength);
  }

  /** {@link status} for a caller holding the session's upload ticket. */
  async statusByTicket(ticket: string | undefined, id: string) {
    return this.status(await this.ownerOfTicket(ticket, id), id);
  }

  /**
   * The owner of the session `id`, if `ticket` is its own and still honoured: 401 for a missing,
   * wrong or lapsed ticket (the uploader stops and leaves the rest to the app), 404 for a session
   * that is gone.
   */
  private async ownerOfTicket(ticket: string | undefined, id: string): Promise<string> {
    if (!UUID_REGEX.test(id)) throw new BadRequestException('Invalid uploadId');
    if (!ticket) {
      this.logger.warn(`Ticketed request for session ${id} carried no ticket`);
      throw new UnauthorizedException('Missing upload ticket');
    }
    const found = await this.store.get(id);
    if (!found || isChunkSession(found.session)) {
      this.logger.warn(`Ticketed request for session ${id}: not found or expired`);
      throw new NotFoundException('Upload session not found or expired');
    }
    const { ticketHash, createdAt, ownerId } = found.session;
    if (!ticketHash || !uploadTicketMatches(ticket, ticketHash)) {
      this.logger.warn(`Ticketed request for session ${id} refused: not this session's ticket`);
      throw new UnauthorizedException('Invalid upload ticket');
    }
    if (createdAt + UPLOAD_TICKET_MAX_MS <= Date.now()) {
      this.logger.warn(`Ticketed request for session ${id} refused: the ticket has lapsed`);
      throw new UnauthorizedException('Upload ticket expired');
    }
    return ownerId;
  }

  /** The 429 of an open-session cap, with the counts it was judged on. */
  private refuseOverCap(
    ownerId: string,
    total: number,
    refused: NonNullable<Awaited<ReturnType<UploadSessionStore['insertUnderCaps']>>>
  ): never {
    if (refused.cap === 'owner-bytes') {
      this.logger.warn(
        `Upload session refused for ${ownerId}: ${refused.ownerStaged} bytes already declared, ${total} more over ${this.maxOwnerStagedBytes}`
      );
      throw new HttpException(
        'Too many bytes in open upload sessions, finish or cancel one first',
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    if (refused.cap === 'owner-open') {
      this.logger.warn(
        `Upload session refused for ${ownerId}: ${refused.open} sessions already open`
      );
      throw new HttpException(
        `Too many open upload sessions (max ${this.maxOpenPerOwner})`,
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    this.logger.warn(`Upload session refused for ${ownerId}: staging budget exhausted`);
    throw new HttpException(
      'Upload staging is full, try again later',
      HttpStatus.TOO_MANY_REQUESTS
    );
  }

  /**
   * Takes one part. `contentLength` is the REQUEST's declared length: it is required (411), may not
   * exceed 8 MiB (413, before a byte is read) and must equal the part's exact length (400, or 413 when
   * larger). The part is stored as a new object and recorded only once every byte has landed, so an
   * interrupted PUT leaves nothing the status route would report - and a re-sent part leaves the
   * received copy in place until the new one is whole.
   */
  async putPart(
    ownerId: string,
    id: string,
    index: unknown,
    body: Readable,
    contentLength: number | undefined
  ): Promise<{ index: number; receivedCount: number }> {
    const { session } = await this.require(ownerId, id);
    if (session.completed) throw new ConflictException('Upload already completed');
    const idx = Number(index);
    const parts = partCount(session.totalBytes, session.partBytes);
    if (!Number.isInteger(idx) || idx < 0 || idx >= parts) {
      throw new BadRequestException(`part index must be an integer in [0, ${parts - 1}]`);
    }
    if (contentLength === undefined) {
      throw new HttpException('Content-Length is required', HttpStatus.LENGTH_REQUIRED);
    }
    if (contentLength > PART_MAX_BYTES) {
      this.logger.warn(`Part ${idx} of session ${id} refused: ${contentLength} bytes over the cap`);
      throw new PayloadTooLargeException(`a part body may not exceed ${PART_MAX_BYTES} bytes`);
    }
    const expected = expectedPartLength(session.totalBytes, session.partBytes, idx);
    if (contentLength > expected) {
      throw new PayloadTooLargeException(`part ${idx} is ${expected} bytes, not ${contentLength}`);
    }
    if (contentLength !== expected) {
      throw new BadRequestException(`part ${idx} is ${expected} bytes, not ${contentLength}`);
    }

    // A part STARTED: the session is held for its whole window from now, even if this one fails.
    await this.store.touch(id);
    // Room for the part in memory BEFORE a byte is read, twice over: the chunks, then the joined copy.
    if (this.partBuffers.inUse + expected * 2 > this.partBuffers.capacity) {
      this.logger.debug(
        `Part ${idx} of session ${id} waits for buffer room (${this.partBuffers.inUse} of ${this.partBuffers.capacity} bytes held, ${this.partBuffers.waiting} waiting)`
      );
    }
    const releaseBuffer = await this.partBuffers.acquire(expected * 2);
    const key = stagingPartKey(id, idx);
    let headHex: string | null;
    try {
      headHex = await this.bufferAndStore(id, idx, key, body, expected);
    } finally {
      releaseBuffer();
    }
    let outcome = await this.record(id, idx, key, headHex);
    if ('why' in outcome && outcome.why === 'completing' && (await this.reclaimOwnStaleClaim(id))) {
      // The claim was this process's own and nobody here is completing: it is given back, once.
      outcome = await this.record(id, idx, key, headHex);
    }
    if ('why' in outcome) {
      // Closed while the bytes travelled: the object this PUT wrote is nobody's, deleted here.
      await this.deleteStagedQuietly([key], `part ${idx} of the ${outcome.why} session ${id}`);
      if (outcome.why === 'gone') {
        this.logger.warn(`Part ${idx} of session ${id} arrived after the session ended`);
        throw new ConflictException('Upload session was closed');
      }
      this.logger.warn(`Part ${idx} of session ${id} refused: the session is ${outcome.why}`);
      if (outcome.why === 'completing') throw completingConflict();
      throw new ConflictException('Upload already completed');
    }
    if (outcome.replaced) {
      this.logger.log(`Part ${idx} of session ${id} re-sent: the earlier copy is replaced`);
      await this.deleteStagedQuietly(
        [outcome.replaced],
        `the replaced part ${idx} of session ${id}`
      );
    }
    const now = await this.store.get(id);
    return { index: idx, receivedCount: now?.parts.length ?? 0 };
  }

  /** Records a stored part; a failure deletes its object and answers 500 (the part is sent again). */
  private async record(
    id: string,
    idx: number,
    key: string,
    headHex: string | null
  ): Promise<PartOutcome> {
    try {
      return await this.store.recordPart(id, { index: idx, key, headHex });
    } catch (err) {
      this.logger.error(`Part ${idx} of session ${id} could not be recorded: ${String(err)}`);
      await this.deleteStagedQuietly([key], `the unrecorded part ${idx} of session ${id}`);
      throw new InternalServerErrorException('Could not record the part');
    }
  }

  /**
   * Reads one part's body, held to its exact length, and stores it as the object `key`; the part's
   * memory is held (and the caller's budget kept) only for this call. Returns part 0's first 20
   * bytes as hex, null for any other part.
   */
  private async bufferAndStore(
    id: string,
    idx: number,
    key: string,
    body: Readable,
    expected: number
  ): Promise<string | null> {
    const guard = new PartGuard(expected);
    try {
      await pipeline(body, guard, endOfPipe());
    } catch (err) {
      if (err instanceof HttpException) {
        this.logger.warn(`Part ${idx} of session ${id} refused: ${err.message}`);
        throw err;
      }
      const code = (err as NodeJS.ErrnoException)?.code;
      if (code === 'ERR_STREAM_PREMATURE_CLOSE' || code === 'ECONNRESET') {
        this.logger.warn(`Part ${idx} of session ${id} interrupted after ${guard.bytes} bytes`);
        // A 408, NOT a 400: the client reads a 400 from us as a refusal FOR GOOD and drops the
        // file, while a broken connection is the most temporary failure there is. The client
        // retries a 408 (`uploadRefusalCause`), and the part is re-sent whole.
        throw new HttpException(
          'Part body was interrupted; send it again',
          HttpStatus.REQUEST_TIMEOUT
        );
      }
      this.logger.error(`Part ${idx} of session ${id} could not be read: ${String(err)}`);
      throw new InternalServerErrorException('Could not read the part');
    }
    if (guard.bytes !== expected) {
      this.logger.warn(`Part ${idx} of session ${id}: ${guard.bytes} of ${expected} bytes`);
      throw new BadRequestException(
        `part ${idx} is ${expected} bytes, the body had ${guard.bytes}`
      );
    }
    const data = Buffer.concat(guard.chunks, guard.bytes);
    try {
      await this.storage.putStagedPart(key, data);
    } catch (err) {
      this.logger.error(`Part ${idx} of session ${id} could not be stored: ${String(err)}`);
      await this.deleteStagedQuietly([key], `the failed part ${idx} of session ${id}`);
      throw new InternalServerErrorException('Could not store the part');
    }
    return idx === 0 ? data.subarray(0, SEGMENTED_HEADER_BYTES).toString('hex') : null;
  }

  /** The server's fact: which parts it holds. Also answers a completed session with its memo. */
  async status(
    ownerId: string,
    id: string
  ): Promise<{
    totalBytes: number;
    partBytes: number;
    totalParts: number;
    received: number[];
    expiresAt: number;
    mediaId?: string;
  }> {
    const { session, parts } = await this.require(ownerId, id);
    return {
      totalBytes: session.totalBytes,
      partBytes: session.partBytes,
      totalParts: partCount(session.totalBytes, session.partBytes),
      received: parts.map((p) => p.index),
      expiresAt: effectiveSessionExpiry(session, this.emptyTtlMs),
      ...(session.completed ? { mediaId: session.completed.mediaId } : {}),
    };
  }

  /**
   * Assembles and registers the blob. Every part present, size exact, header equal to the declared
   * one (409 / 422 otherwise); a repeat returns the same `mediaId`. The session's reservation is
   * released by the session's completion (a ledger row owned by the session).
   */
  async complete(ownerId: string, id: string, issuedAt?: number): Promise<{ mediaId: string }> {
    // Admitted in this synchronous run, before anything is awaited: refused at once for an erased
    // owner's old credential, and counted while it runs (`MediaService.admitUploader`).
    try {
      return await this.media.admitUploader(ownerId, issuedAt, 'upload session complete', () =>
        this.completeAdmitted(ownerId, id, issuedAt)
      );
    } catch (err) {
      // Refused: the session goes - its parts, its row and reservation, and an object it stored
      // under its `intendedMediaId` without registering it: nobody can complete it any more, and the
      // row is the last pointer to that object.
      if (err instanceof OwnerErasedException) await this.disposeRefused(ownerId, id);
      throw err;
    }
  }

  /**
   * Ends the caller's own session after its `complete` was refused for an erased owner. Absent or
   * another member's: nothing to do (the refusal is the answer).
   */
  private async disposeRefused(ownerId: string, id: string): Promise<void> {
    if (!UUID_REGEX.test(id)) return;
    const found = await this.store.get(id);
    if (!found || found.session.ownerId !== ownerId) return;
    await this.dispose(id, 'refused');
  }

  /**
   * The body of {@link complete}, run as an admitted upload. A `complete` already running in THIS
   * process for the session is AWAITED: a client whose answer was lost (or two taps) gets the same
   * `mediaId`, never a 409 it would have to retry. Only a completion on ANOTHER replica is refused,
   * with the typed 409 ({@link UPLOAD_COMPLETING}).
   */
  private async completeAdmitted(
    ownerId: string,
    id: string,
    issuedAt: number | undefined
  ): Promise<{ mediaId: string }> {
    const { session: seen } = await this.require(ownerId, id);
    // WHAT THIS UPLOAD DATES FROM: the token's mint AND the session's opening. A session opened
    // before an erasure stays the erased owner's, whoever's fresh token completes it.
    await this.media.assertOwnerNotErased(
      ownerId,
      issuedAt,
      'upload session complete',
      seen.createdAt
    );
    return this.runOnce(id, () =>
      this.runCompletion(id, (session, parts) => this.assemble(ownerId, session, parts, issuedAt))
    );
  }

  /**
   * Starts `start` unless a `complete` of the session already runs in THIS process, which is awaited
   * instead. From the `get` to the `set` there is no await: two calls cannot both find the map empty.
   */
  private async runOnce(
    id: string,
    start: () => Promise<{ mediaId: string }>
  ): Promise<{ mediaId: string }> {
    const running = this.completions.get(id);
    if (running) {
      this.logger.log(`Upload session ${id}: a complete is already running here, awaiting it`);
      return { ...(await running) };
    }
    const run = start();
    this.completions.set(id, run);
    const forget = () => {
      if (this.completions.get(id) === run) this.completions.delete(id);
    };
    run.then(forget, forget);
    return run;
  }

  /**
   * Claims the session with this boot and assembles it with `assemble` (the resumable parts' or the
   * legacy chunks'); the claim is given back when it ends.
   */
  private async runCompletion(
    id: string,
    assemble: (session: StoredSession, parts: StoredPart[]) => Promise<{ mediaId: string }>
  ): Promise<{ mediaId: string }> {
    const bootId = this.meta.liveBootId;
    const claim = await this.claim(id, bootId);
    if ('why' in claim) {
      if (claim.why === 'completed' && claim.session?.completed) {
        this.logger.log(
          `Upload session ${id} completed again: same media ${claim.session.completed.mediaId}`
        );
        return { mediaId: claim.session.completed.mediaId };
      }
      if (claim.why === 'gone') throw new NotFoundException('Upload session not found or expired');
      this.logger.warn(`Upload session ${id}: complete refused, another replica is completing it`);
      throw completingConflict();
    }
    try {
      return await assemble(claim.session, claim.parts);
    } finally {
      // A no-op once the completion is written (the claim is cleared with it).
      await this.store.releaseCompletion(id, bootId).catch((err) => {
        // Not a dead end: the claim names THIS boot, and the next call here that meets it (a part,
        // a cancel, the next `complete`) finds nothing running in this process and gives it back.
        this.logger.error(
          `Upload session ${id}: its completion claim was not given back - this replica's next call on the session gives it back: ${String(err)}`
        );
      });
    }
  }

  /**
   * Claims the session for `bootId`. A claim this very boot still holds, with no `complete` running
   * here (the call that made it ended and could not give it back), is a leftover: it is given back
   * and the claim retried once.
   */
  private async claim(id: string, bootId: number) {
    return this.withClaimLock(id, async () => {
      let claim = await this.store.claimCompletion(id, bootId);
      if ('why' in claim && claim.why === 'completing') {
        // Whoever else claimed it, `releaseCompletion` leaves it alone: it only frees this boot's.
        if (await this.store.releaseCompletion(id, bootId)) {
          this.logger.warn(
            `Upload session ${id}: freed a claim this boot left behind, claiming again`
          );
          claim = await this.store.claimCompletion(id, bootId);
        }
      }
      return claim;
    });
  }

  /**
   * Gives back a claim THIS boot may still hold on `id` when no `complete` runs in this process:
   * the leftover of a release that failed. Returns whether a claim was freed, so the caller tries again. A claim of
   * another live boot is untouched ({@link UploadSessionStore.releaseCompletion} frees only this one's).
   */
  private async reclaimOwnStaleClaim(id: string): Promise<boolean> {
    return this.withClaimLock(id, async () => {
      if (this.completions.has(id)) return false;
      try {
        const freed = await this.store.releaseCompletion(id, this.meta.liveBootId);
        if (freed) {
          this.logger.warn(
            `Upload session ${id}: freed a claim this boot left behind, no complete runs here`
          );
        }
        return freed;
      } catch (err) {
        this.logger.error(
          `Upload session ${id}: the leftover claim could not be freed: ${String(err)}`
        );
        return false;
      }
    });
  }

  /** Runs `fn` after every earlier claim step of the same session in this process. */
  private async withClaimLock<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const before = this.claimLocks.get(id) ?? Promise.resolve();
    const done = before.then(fn, fn);
    const tail = done.then(
      () => undefined,
      () => undefined
    );
    this.claimLocks.set(id, tail);
    void tail.then(() => {
      if (this.claimLocks.get(id) === tail) this.claimLocks.delete(id);
    });
    return done;
  }

  /** The body of `complete`, run with the session claimed by this boot. */
  private async assemble(
    ownerId: string,
    session: StoredSession,
    parts: ReadonlyArray<{ index: number; key: string; headHex: string | null }>,
    issuedAt: number | undefined
  ): Promise<{ mediaId: string }> {
    const id = session.id;
    const expectedParts = partCount(session.totalBytes, session.partBytes);
    if (parts.length !== expectedParts) {
      const missing = expectedParts - parts.length;
      this.logger.warn(
        `Upload session ${id} cannot complete: ${missing} of ${expectedParts} part(s) missing`
      );
      throw new ConflictException(`${missing} of ${expectedParts} part(s) are missing`);
    }
    // A single-block blob has no public prefix: nothing keyless is left to check but the size, which
    // every part was held to when it was received.
    if (session.headerHex !== undefined && parts[0].headHex !== session.headerHex) {
      this.logger.warn(`Upload session ${id}: staged header differs from the declared one`);
      throw new UnprocessableEntityException('Staged header differs from the declared header');
    }
    // Durable BEFORE the store is touched, so a retried `complete` writes into the same key.
    let mediaId = session.intendedMediaId;
    if (!mediaId) {
      mediaId = uuidv4();
      await this.store.setIntendedMediaId(id, mediaId);
    }
    // The retention in force, read before the store is touched: an unreadable duration leaves the
    // session open for a retried `complete`, never a file kept under a window nobody chose.
    const stamp = this.media.retentionStampFor(
      session.retentionClass as RetentionClass | undefined
    );
    try {
      await this.storage.putConcatenated(
        mediaId,
        parts.map((p) => p.key),
        session.totalBytes
      );
    } catch (err) {
      // The session stays open and keeps its reservation: `complete` may be retried.
      this.logger.error(`Upload session ${id}: the store refused ${mediaId}: ${String(err)}`);
      throw new InternalServerErrorException('Could not store the upload');
    }
    // Erased while the bytes were being stored: `registerUpload` deletes the object and throws
    // OwnerErasedException, and `complete` ends the session.
    await this.media.registerUpload(
      mediaId,
      ownerId,
      session.retentionClass as RetentionClass | undefined,
      session.totalBytes,
      () => {},
      stamp,
      issuedAt,
      session.createdAt,
      // The session's reservation is handed over in the registration's own transaction, so a
      // memo that then fails to write never leaves the member's bytes counted twice.
      id
    );
    const at = Date.now();
    try {
      // The memo lives a full window from now, so a client whose answer was lost can still ask.
      await this.store.finishCompletion(
        id,
        mediaId,
        at,
        Math.max(session.expiresAt, at + this.ttlMs)
      );
    } catch (err) {
      // The object is stored and registered: the member is told so. Only the memo is not durable,
      // and the parts are KEPT, so a retried `complete` stores again into the same media id.
      this.logger.error(
        `Upload session ${id}: media ${mediaId} registered but its memo was not written: ${String(err)}`
      );
      return { mediaId };
    }
    await this.deleteStagedQuietly(
      parts.map((p) => p.key),
      `the parts of the completed session ${id}`
    );
    this.logger.log(`Upload session ${id} completed -> ${mediaId} (${session.totalBytes} bytes)`);
    return { mediaId };
  }

  /** Cancels now: the row, the staged parts and the reservation go. */
  async cancel(ownerId: string, id: string): Promise<void> {
    const { session } = await this.require(ownerId, id);
    if (session.completed) throw new ConflictException('Upload already completed');
    const ended = await this.dispose(id, 'cancelled');
    if (ended === 'completing') throw completingConflict();
    if (ended === 'completed') throw new ConflictException('Upload already completed');
    if (ended === 'gone') throw new NotFoundException('Upload session not found or expired');
  }

  /**
   * THE ACCOUNT ERASURE ENDS THE OWNER'S SESSIONS (core-service's fan-out, `DELETE
   * /media/internal/users/:id`, after `MediaService.removeAllOwnedBy` recorded the erasure). A deleted
   * member's device keeps no token, so no client can ever release what it had open. A COMPLETED
   * session goes too: its memo serves nobody now, and its row names the owner. A session a live
   * replica is completing is left to that `complete`, which the erasure already recorded refuses at
   * its registration and ends as `refused`. Idempotent: a retry finds nothing left to end.
   *
   * @returns How many sessions were ended.
   */
  async cancelAllOwnedBy(ownerId: string): Promise<number> {
    let ended = 0;
    for (const id of await this.store.idsOwnedBy(ownerId)) {
      const outcome = await this.dispose(id, 'erased');
      if (outcome === 'ended') ended += 1;
      if (outcome === 'completing') {
        this.logger.log(
          `Account erasure: upload session ${id} is being completed - its complete is refused at registration and ends it`
        );
      }
    }
    if (ended > 0) this.logger.log(`Account erasure ended ${ended} upload session(s)`);
    return ended;
  }

  /**
   * Ends every expired session (and the memo of an expired completion), then deletes the staged
   * objects of sessions that no longer exist - a disposal whose delete failed, or a replica that
   * died between storing a part and recording it. An object is judged by its SESSION's row, a fact:
   * a session that exists is never swept, so a part in flight is never taken from under its PUT.
   */
  async sweep(): Promise<number> {
    let swept = 0;
    for (const id of await this.store.expiredIds(Date.now(), this.emptyTtlMs)) {
      if ((await this.dispose(id, 'expired')) === 'ended') swept += 1;
    }
    let objects;
    try {
      objects = await this.storage.listObjects(UPLOAD_STAGING_PREFIX);
    } catch (err) {
      this.logger.warn(`Upload session sweep could not list the staging prefix: ${String(err)}`);
      if (swept > 0) this.logger.log(`Upload session sweep removed ${swept} session(s)`);
      return swept;
    }
    const bySession = new Map<string, string[]>();
    for (const object of objects) {
      const sessionId = sessionIdOfStagingKey(object.id);
      if (!sessionId) {
        this.logger.warn(`Upload staging object ${object.id} names no session, left as it is`);
        continue;
      }
      bySession.set(sessionId, [...(bySession.get(sessionId) ?? []), object.id]);
    }
    const alive = await this.store.existing([...bySession.keys()]);
    for (const [sessionId, keys] of bySession) {
      if (alive.has(sessionId)) continue;
      await this.deleteStagedQuietly(keys, `the staging of unknown session ${sessionId}`);
      this.logger.warn(
        `Upload staging for unknown session ${sessionId} removed (${keys.length} object(s))`
      );
      swept += 1;
    }
    if (swept > 0) this.logger.log(`Upload session sweep removed ${swept} session(s)`);
    return swept;
  }

  // --- the legacy chunk routes (slice 3b) -----------------------------------------------------
  //
  // `upload/chunk/init`, `upload/chunk/:id`, `.../complete` and `DELETE upload/chunk/:id` - what the
  // current client calls for every blob over 8 MiB (`encryptAndUpload`) - kept BYTE-IDENTICAL on the
  // wire and moved off the replica's disk: the session is a row of `media_upload_sessions` with
  // `partBytes = 0`, each chunk an object under `upload-staging/<session>/c-<attempt>` named by a row
  // of `media_chunk_upload_parts`, so any replica takes the next chunk or runs the `complete`, and a
  // restart forgets nothing. The session ends exactly as a resumable one does: by its row's window
  // (24 h from the opening, as the file sweep gave), by `abort`, by an erasure, by its completion.

  /**
   * Opens a chunk session. A `chat-reel` MUST declare `totalBytes` here: the daily budget is reserved
   * NOW (the session's own ledger rows) and the chunks cannot total more than was reserved. A session
   * that declares nothing is budgeted at its `complete`, with the size it really staged.
   *
   * @returns the upload id
   */
  async chunkInit(
    ownerId: string,
    retentionClass: RetentionClass | undefined,
    totalBytes: number | undefined,
    maxBytes: number,
    issuedAt: number | undefined
  ): Promise<string> {
    this.logger.debug(
      `Chunk upload init by ${ownerId} (class=${retentionClass ?? 'unclassified'})`
    );
    // Nothing staged for an erased owner's old credential: its `complete` would be refused anyway.
    await this.media.assertOwnerNotErased(ownerId, issuedAt, 'chunked upload init');
    let declared = 0;
    if (retentionClass === 'chat-reel') {
      if (!Number.isInteger(totalBytes) || (totalBytes as number) <= 0) {
        this.logger.warn(`Chunk upload init refused for ${ownerId}: a chat-reel declared no total`);
        throw new BadRequestException("A 'chat-reel' chunked upload declares totalBytes at init");
      }
      if ((totalBytes as number) > maxBytes) {
        this.logger.warn(`Chunk upload init refused for ${ownerId}: ${totalBytes} bytes declared`);
        throw new PayloadTooLargeException(CHUNK_OVER_POLICY);
      }
      declared = totalBytes as number;
    }
    // Sessions past their window are ended now, not at the next sweep (not awaited).
    void this.disposeExpired();
    const now = Date.now();
    const session: StoredSession = {
      id: uuidv4(),
      ownerId,
      ...(retentionClass ? { retentionClass } : {}),
      totalBytes: declared,
      partBytes: 0,
      createdAt: now,
      expiresAt: now + this.ttlMs,
      // The window runs for the whole 24 h from the opening, as the staged file's did: a chunk
      // session is opened right before its first chunk, so the short window of an untouched
      // resumable session has no meaning here.
      touched: true,
      completingBoot: null,
      budgetPending: declared > 0,
    };
    let refused: { open: number } | null;
    try {
      refused = await this.store.insertChunkSession(session, this.maxOpenChunkPerOwner, now);
    } catch (err) {
      this.logger.error(`Chunk upload for ${ownerId} could not be opened: ${String(err)}`);
      throw new InternalServerErrorException('Could not open the upload session');
    }
    if (refused) {
      // The same typed refusal as the resumable path (a 429 that is no verdict for the client: the
      // upload is tried again later). Counted from the rows, whichever replica opened them.
      this.logger.warn(
        `Chunk upload refused for ${ownerId}: ${refused.open} chunk sessions already open (max ${this.maxOpenChunkPerOwner})`
      );
      throw new HttpException(
        `Too many open chunk uploads (max ${this.maxOpenChunkPerOwner})`,
        HttpStatus.TOO_MANY_REQUESTS
      );
    }
    if (declared > 0) {
      // The budget AFTER the row, as `init`: the reservation is the session's. Refused, the row goes
      // and the refusal (the 429 or 422 of a daily budget) is the answer.
      try {
        await this.media.reserveUploadBudget(retentionClass, ownerId, declared, session.id);
      } catch (err) {
        await this.removeRow(session.id, 'its budget was refused');
        throw err;
      }
      try {
        await this.store.settleBudget(session.id);
      } catch (err) {
        this.logger.error(
          `Chunk upload ${session.id}: its budget was reserved but not marked: ${String(err)}`
        );
      }
    }
    this.logger.log(
      `Chunk upload ${session.id} opened by ${ownerId} (class=${retentionClass ?? 'unclassified'}, declared=${declared})`
    );
    return session.id;
  }

  /**
   * Appends one chunk as the next one of the session. OWNER-CHECKED (403, nothing stored). The chunk
   * is stored as an object of its own and recorded only once it is whole, so a chunk cut on its way
   * leaves nothing: re-sending it leaves ONE copy. The order is the order the chunks were recorded
   * in, decided under the session's row lock. A session over `maxBytes` (or over what a `chat-reel`
   * declared) is ended and answered 413, as the file route did.
   */
  async chunkAppend(ownerId: string, id: string, chunk: Buffer, maxBytes: number): Promise<void> {
    const { session } = await this.require(ownerId, id, 'chunk');
    this.logger.debug(`Chunk upload ${id}: a chunk of ${chunk.length} bytes arrives`);
    if (session.completed) {
      // The staged file was removed by the completion: the session is as good as unknown.
      throw new NotFoundException('Upload session not found or expired');
    }
    const cap = Math.min(maxBytes, session.totalBytes > 0 ? session.totalBytes : maxBytes);
    const key = stagingChunkKey(id);
    try {
      await this.storage.putStagedPart(key, chunk);
    } catch (err) {
      this.logger.error(`Chunk upload ${id}: a chunk could not be stored: ${String(err)}`);
      await this.deleteStagedQuietly([key], `the failed chunk of session ${id}`);
      throw new InternalServerErrorException('Could not store the chunk');
    }
    let outcome = await this.recordChunk(id, key, chunk.length, cap);
    if ('why' in outcome && outcome.why === 'completing' && (await this.reclaimOwnStaleClaim(id))) {
      outcome = await this.recordChunk(id, key, chunk.length, cap);
    }
    if (!('why' in outcome)) {
      this.logger.debug(
        `Chunk upload ${id}: chunk ${outcome.index} recorded (${outcome.receivedBytes} bytes so far)`
      );
      return;
    }
    // Refused: the object this request wrote is nobody's, deleted here.
    await this.deleteStagedQuietly([key], `the refused chunk of ${outcome.why} session ${id}`);
    if (outcome.why === 'over-cap') {
      // A session that can never complete is not worth the staging: ended now.
      this.logger.warn(`Chunk upload ${id} over its ${cap} bytes: ended`);
      await this.dispose(id, 'refused');
      throw new PayloadTooLargeException(CHUNK_OVER_POLICY);
    }
    if (outcome.why === 'completing') {
      this.logger.warn(`Chunk upload ${id}: a chunk arrived while another replica completes it`);
      throw completingConflict();
    }
    this.logger.warn(`Chunk upload ${id}: a chunk arrived for a ${outcome.why} session`);
    throw new NotFoundException('Upload session not found or expired');
  }

  /**
   * Records a stored chunk; a failure answers 500 (the chunk is sent again). The object is deleted
   * only once the row is READ and found not to name it: a failure can be a lost acknowledgement of a
   * write that committed, and an object a committed row names is that row's, never this request's.
   * A re-read that fails too leaves the object (logged): the session's end deletes it with the rest.
   */
  private async recordChunk(id: string, key: string, size: number, cap: number) {
    try {
      return await this.store.appendChunkPart(id, { key, size }, cap);
    } catch (err) {
      this.logger.error(`Chunk upload ${id}: a chunk could not be recorded: ${String(err)}`);
      let named: boolean;
      try {
        const found = await this.store.get(id);
        named = found?.parts.some((p) => p.key === key) ?? false;
      } catch (readErr) {
        this.logger.error(
          `Chunk upload ${id}: the row could not be re-read, the chunk object is left for the session's end: ${String(readErr)}`
        );
        throw new InternalServerErrorException('Could not record the chunk');
      }
      if (named) {
        this.logger.warn(
          `Chunk upload ${id}: the record's answer was lost but the row names the chunk: its object is kept`
        );
      } else {
        await this.deleteStagedQuietly([key], `the unrecorded chunk of session ${id}`);
      }
      throw new InternalServerErrorException('Could not record the chunk');
    }
  }

  /**
   * Abandons the caller's chunk session: its row, its chunks and its reservation go. IDEMPOTENT: a
   * session already gone (completed, expired, never existed) is `absent`, never an error. OWNER-
   * CHECKED: another member's session is a 403. A session a replica is completing right now cannot be
   * abandoned any more: it is left to that `complete` and answered `absent`.
   */
  async chunkAbort(ownerId: string, id: string): Promise<'removed' | 'absent'> {
    if (!UUID_REGEX.test(id)) throw new BadRequestException('Invalid uploadId');
    this.logger.debug(`Chunk upload ${id}: abort asked by ${ownerId}`);
    const found = await this.store.get(id);
    if (!found || !isChunkSession(found.session)) {
      this.logger.log(`Chunk upload ${id} abandoned by its client (nothing staged)`);
      return 'absent';
    }
    if (found.session.ownerId !== ownerId) {
      this.logger.warn(`Chunked upload ${id} abort refused: not its opener`);
      throw new ForbiddenException('Not your upload session');
    }
    const ended = await this.dispose(id, 'cancelled');
    // `dispose` logged the end ("Upload session X cancelled"): one line, not two.
    if (ended === 'ended') return 'removed';
    this.logger.log(`Chunk upload ${id} abandoned by its client (nothing to remove: ${ended})`);
    return 'absent';
  }

  /**
   * Assembles the chunks, in the order they were recorded, into one object and registers it. A
   * repeated `complete` answers the same media id (the session's memo). A `complete` already running
   * in THIS process is awaited; one running on another replica is the typed 409
   * ({@link UPLOAD_COMPLETING}). A session whose `complete` is refused for good (an erased owner, a
   * size over the policy, a daily budget) is ended; a store failure leaves it open for a retry.
   */
  async chunkComplete(
    ownerId: string,
    id: string,
    maxBytes: number,
    retentionClass: RetentionClass | undefined,
    issuedAt: number | undefined
  ): Promise<string> {
    if (!UUID_REGEX.test(id)) throw new BadRequestException('Invalid uploadId');
    this.logger.debug(`Chunk upload ${id}: complete asked by ${ownerId}`);
    try {
      const { mediaId } = await this.media.admitUploader(
        ownerId,
        issuedAt,
        'chunked upload complete',
        async () => {
          await this.require(ownerId, id, 'chunk');
          return this.runOnce(id, () =>
            this.runCompletion(id, (session, parts) =>
              this.assembleChunks(ownerId, session, parts, maxBytes, retentionClass, issuedAt)
            )
          );
        }
      );
      return mediaId;
    } catch (err) {
      // Refused for good: nobody can complete this session any more, so it goes - its chunks, its
      // row and its reservation. The claim was given back when the completion ended.
      if (err instanceof OwnerErasedException || endsChunkSession.has(err as object)) {
        await this.disposeRefused(ownerId, id);
      }
      throw err;
    }
  }

  /** The body of {@link chunkComplete}, run with the session claimed by this boot. */
  private async assembleChunks(
    ownerId: string,
    session: StoredSession,
    parts: ReadonlyArray<StoredPart>,
    maxBytes: number,
    retentionClass: RetentionClass | undefined,
    issuedAt: number | undefined
  ): Promise<{ mediaId: string }> {
    const id = session.id;
    const total = parts.reduce((sum, p) => sum + (p.size ?? 0), 0);
    this.logger.debug(`Chunk upload ${id}: assembling ${parts.length} chunk(s), ${total} bytes`);
    if (total > maxBytes) {
      this.logger.warn(`Chunk upload ${id}: ${total} bytes over ${maxBytes}, ended`);
      throw endsSession(new PayloadTooLargeException(CHUNK_OVER_POLICY));
    }
    // A `chat-reel` that declared its total at init is already covered by its own reservation,
    // appends being capped to it; every other session is budgeted here, at assembly.
    let reservedHere = false;
    if (!(session.totalBytes > 0 && retentionClass === 'chat-reel')) {
      try {
        // `replace`: a row this session already holds (a `complete` whose boot died after reserving,
        // or whose release failed) is dropped in the same ledger section, so the bytes count ONCE
        // and a member near the cap is never refused by their own earlier reservation.
        await this.media.reserveUploadBudget(retentionClass, ownerId, total, id, true);
        reservedHere = true;
      } catch (err) {
        if (isBudgetRefusal(err)) {
          // The member is over a daily budget: the staged bytes are of no use to anyone.
          this.logger.warn(`Chunk upload ${id}: its budget was refused at assembly, ended`);
          throw endsSession(err);
        }
        // A failure of the ledger itself says nothing about the member: the session stays open and
        // the retried `complete` reserves again.
        this.logger.error(`Chunk upload ${id}: its budget could not be reserved: ${String(err)}`);
        throw err;
      }
    }
    try {
      // Durable BEFORE the store is touched, so a retried `complete` writes into the same key.
      let mediaId = session.intendedMediaId;
      if (!mediaId) {
        mediaId = uuidv4();
        await this.store.setIntendedMediaId(id, mediaId);
      }
      // Read before the store is touched: an unreadable duration leaves the session open for a
      // retry rather than a file kept under a window nobody chose.
      const stamp = this.media.retentionStampFor(retentionClass);
      try {
        await this.storage.putConcatenated(
          mediaId,
          parts.map((p) => p.key),
          total
        );
      } catch (err) {
        this.logger.error(`Chunk upload ${id}: the store refused ${mediaId}: ${String(err)}`);
        throw new InternalServerErrorException('Could not store the upload');
      }
      // The registration hands the session's reservation over in its own section. The session's
      // durable `createdAt` is its opening, so an erasure recorded after it refuses the object.
      await this.media.registerUpload(
        mediaId,
        ownerId,
        retentionClass,
        total,
        () => {},
        stamp,
        issuedAt,
        session.createdAt,
        id
      );
      reservedHere = false;
      return await this.finishChunks(id, session, parts, mediaId, total);
    } finally {
      if (reservedHere) {
        // Failed with the session still open: what was reserved here goes back. A failure of THIS
        // release is only logged - the retry (or a takeover after a death) replaces the row, never
        // adds to it ({@link MediaService.reserveUploadBudget} `replace`).
        await this.media
          .releaseSessionBudget(id)
          .catch((err) =>
            this.logger.error(
              `Chunk upload ${id}: its assembly reservation was not given back: ${String(err)}`
            )
          );
      }
    }
  }

  /** Writes the memo of a registered chunk upload and deletes its chunks. */
  private async finishChunks(
    id: string,
    session: StoredSession,
    parts: ReadonlyArray<StoredPart>,
    mediaId: string,
    total: number
  ): Promise<{ mediaId: string }> {
    const at = Date.now();
    try {
      await this.store.finishCompletion(
        id,
        mediaId,
        at,
        Math.max(session.expiresAt, at + this.ttlMs)
      );
    } catch (err) {
      // Registered and told to the member; only the memo is not durable, and the chunks are KEPT,
      // so a retried `complete` stores again into the same media id.
      this.logger.error(
        `Chunk upload ${id}: media ${mediaId} registered but its memo was not written: ${String(err)}`
      );
      return { mediaId };
    }
    await this.deleteStagedQuietly(
      parts.map((p) => p.key),
      `the chunks of the completed session ${id}`
    );
    this.logger.log(`Chunk upload ${id} completed -> ${mediaId} (${total} bytes)`);
    return { mediaId };
  }

  // --- internals ------------------------------------------------------------------------------

  /** The session if the caller owns it; 404 when unknown or past its window, 403 for another member. */
  private async require(
    ownerId: string,
    id: string,
    kind: 'resumable' | 'chunk' = 'resumable'
  ): Promise<{ session: StoredSession; parts: StoredPart[] }> {
    if (!UUID_REGEX.test(id)) throw new BadRequestException('Invalid uploadId');
    const found = await this.store.get(id);
    // A session of the other route family is not found here: the two share a table, not a protocol.
    if (!found || isChunkSession(found.session) !== (kind === 'chunk')) {
      throw new NotFoundException('Upload session not found or expired');
    }
    if (found.session.ownerId !== ownerId) {
      this.logger.warn(`Upload session ${id} addressed by another member than its opener`);
      throw new ForbiddenException('Not your upload session');
    }
    if (effectiveSessionExpiry(found.session, this.emptyTtlMs) <= Date.now()) {
      // Not awaited: the member's answer does not wait on the disposal.
      void this.dispose(id, 'expired').catch((err) =>
        this.logger.error(`Expiry of session ${id} failed: ${String(err)}`)
      );
      throw new NotFoundException('Upload session not found or expired');
    }
    return found;
  }

  /** Ends every session past its window, each logged on failure. */
  private async disposeExpired(): Promise<void> {
    let ids: string[];
    try {
      ids = await this.store.expiredIds(Date.now(), this.emptyTtlMs);
    } catch (err) {
      this.logger.error(`Expired upload sessions could not be listed: ${String(err)}`);
      return;
    }
    for (const id of ids) {
      await this.dispose(id, 'expired').catch((err) =>
        this.logger.error(`Expiry of session ${id} failed: ${String(err)}`)
      );
    }
  }

  /**
   * Ends a session: its row (and with it its reservation: the next ledger section deletes a
   * reservation whose session is gone), then its staged objects. `expired` re-judges the window on
   * the row it removes: a session a `complete` just gave a fresh window is not ended.
   *
   * For an ERASED owner's session (`erased`, `refused`), the object it may have stored under its
   * `intendedMediaId` and never registered goes too: the row removed here is the last thing that
   * names it, and with no index entry neither the erasure nor any sweep would ever find it. A
   * registered one (an entry exists, live or tombstone) is the index's to end.
   */
  private async dispose(
    id: string,
    why: EndCause
  ): Promise<'ended' | 'gone' | 'completing' | 'completed' | 'not-expired'> {
    const guard: RemoveGuard =
      why === 'cancelled'
        ? { open: true }
        : why === 'expired'
          ? { expiredAt: { now: Date.now(), emptyTtlMs: this.emptyTtlMs } }
          : {};
    let removed = await this.store.remove(id, guard);
    if ('why' in removed && removed.why === 'completing' && (await this.reclaimOwnStaleClaim(id))) {
      removed = await this.store.remove(id, guard);
    }
    if ('why' in removed) {
      if (removed.why === 'not-expired') {
        this.logger.log(`Upload session ${id} is no longer expired once its row was locked`);
      }
      return removed.why;
    }
    await this.deleteStagedPrefix(id);
    const stored = removed.session.intendedMediaId;
    if (
      (why === 'erased' || why === 'refused') &&
      stored &&
      !removed.session.completed &&
      !(await this.media.hasIndexEntry(stored))
    ) {
      await this.media.discardRefusedObject(stored, `upload session ${id} ${why}`);
    }
    this.logger.log(`Upload session ${id} ${why}`);
    return 'ended';
  }

  /** Removes a row the caller just inserted (a refused budget); a failure is logged. */
  private async removeRow(id: string, why: string): Promise<void> {
    try {
      await this.store.remove(id);
    } catch (err) {
      this.logger.error(
        `Upload session ${id} could not be removed after ${why} - its short window ends it: ${String(err)}`
      );
    }
  }

  /**
   * Deletes every staged object of a session that has ended, listed by its prefix - so a part a
   * re-send replaced and whose delete failed goes too. A failure is a WARN: what is left belongs to
   * a session that no longer exists, which the sweep removes ({@link sweep}).
   */
  private async deleteStagedPrefix(id: string): Promise<void> {
    try {
      const objects = await this.storage.listObjects(stagingPrefixOf(id));
      await this.storage.deleteStaged(objects.map((o) => o.id));
    } catch (err) {
      this.logger.warn(
        `Upload staging of session ${id} not removed - the sweep removes it: ${String(err)}`
      );
    }
  }

  /** Deletes staged objects; a failure is a WARN naming them (the sweep or the disposal finishes). */
  private async deleteStagedQuietly(keys: string[], what: string): Promise<void> {
    try {
      await this.storage.deleteStaged(keys);
    } catch (err) {
      this.logger.warn(`Upload staging: ${what} not removed: ${String(err)}`);
    }
  }
}
