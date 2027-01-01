import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import type { DataSource, EntityManager } from 'typeorm';
import { blockedUserIdsFor } from '../common/blocked-user-ids';
import { type BlockedSource, resolveBlocked } from './live-blocked-source';
import { ModerationService } from '../moderation/moderation.service';
import { PostNotificationsService } from '../posts/post-notifications.service';
import {
  LIVE_CHAT_BACKLOG,
  LIVE_CHAT_MENTION_WINDOW_MS,
  LIVE_CHAT_MENTIONS_DECLARED_MAX,
  LIVE_CHAT_MESSAGES_PER_WINDOW,
  LIVE_CHAT_PAGE,
  LIVE_CHAT_RATE_WINDOW_MS,
  LIVE_CHAT_SEALED_MAX_BYTES,
  LIVE_CHAT_SEALED_MIN_BYTES,
  LIVE_REACTION_BURSTS_PER_WINDOW,
  LIVE_REACTION_KINDS,
  LIVE_REACTION_PAGE,
  LIVE_REACTION_TAPS_PER_WINDOW,
  LIVE_REACTION_WINDOW_MS,
  type LiveEndReason,
  type LiveReactionKind,
} from './live.constants';
import { LivesService, liveEnded, type LiveOwners } from './lives.service';
import { short } from './live-log';
import { liveMentionRecipientsSql, parseChatMentions } from './live-mention';
import { isReplayChatKept } from './live-enabled.guard';
import { journalModerationAct, staffCapacity } from '../moderation/moderation-journal';

/** A message as the poll serves it: ciphertext under the live key, base64 (C12). */
export interface LiveChatMessageView {
  id: string;
  seq: number;
  authorId: string;
  clientId: string;
  sealed: string;
  createdAt: Date;
}

/** A hidden message: the line a viewer drew for `id` is removed (C14). Nothing else is kept. */
export interface LiveChatTombstone {
  id: string;
  seq: number;
  hidden: true;
}

/** The sums of the reaction bursts of one 2 s window of the live (C7). */
export interface LiveReactionWindow {
  window: number;
  counts: Partial<Record<LiveReactionKind, number>>;
}

/** The `chat` block of a manifest poll (C3). Each cursor is passed back as is at the next poll. */
export interface LiveChatBlock {
  messages: (LiveChatMessageView | LiveChatTombstone)[];
  messagesCursor: number;
  reactions: LiveReactionWindow[];
  reactionsCursor: number;
  /**
   * Present, and `true`, only when the chat is withheld from this viewer (a named reader watching
   * through a read grant alone, owner 2026-11-04, no switch since 2026-12-23): `messages` is
   * then always empty and `messagesCursor` the live's newest seq, so an older client that ignores
   * the flag advances quietly and draws nothing. The reactions are served as to anybody.
   */
  withheld?: true;
}

/** Where the viewer's previous poll stopped; absent on its first poll (C13). */
export interface LiveChatCursors {
  messagesAfter?: number;
  reactionsAfter?: number;
  /** The arrival lines' cursor (read by `LivesService.readArrivals`, not by this service). */
  arrivalsAfter?: number;
}

/** A message's input once checked: the idempotence key and the sealed bytes. */
export interface ChatMessageInput {
  clientId: string;
  sealed: Buffer;
}

/** A reaction burst's input once checked. */
export interface ReactionBurstInput {
  burstId: string;
  counts: Partial<Record<LiveReactionKind, number>>;
  taps: number;
}

/** A uuid, any case; stored lower case. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Strict base64: the alphabet, padding only at the end, a whole number of quads. */
const BASE64_RE = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

/** The longest base64 spelling of {@link LIVE_CHAT_SEALED_MAX_BYTES}, checked before decoding. */
const SEALED_MAX_BASE64 = Math.ceil(LIVE_CHAT_SEALED_MAX_BYTES / 3) * 4;

/**
 * Checks a message body, `{ clientId, sealed }`: a uuid and the base64 of 29..928 bytes.
 * The server cannot read the text (C11, C12), so the sealed SIZE is all it can bound.
 * Throws 400 `LIVE_MESSAGE_INVALID` with the field at fault.
 */
export function parseChatMessageInput(body: {
  clientId?: unknown;
  sealed?: unknown;
}): ChatMessageInput {
  const { clientId, sealed } = body;
  if (typeof clientId !== 'string' || !UUID_RE.test(clientId)) {
    throw new BadRequestException({ code: 'LIVE_MESSAGE_INVALID', field: 'clientId' });
  }
  if (
    typeof sealed !== 'string' ||
    sealed.length > SEALED_MAX_BASE64 ||
    sealed.length % 4 !== 0 ||
    !BASE64_RE.test(sealed)
  ) {
    throw new BadRequestException({ code: 'LIVE_MESSAGE_INVALID', field: 'sealed' });
  }
  const bytes = Buffer.from(sealed, 'base64');
  if (bytes.length < LIVE_CHAT_SEALED_MIN_BYTES || bytes.length > LIVE_CHAT_SEALED_MAX_BYTES) {
    throw new BadRequestException({ code: 'LIVE_MESSAGE_INVALID', field: 'sealed' });
  }
  return { clientId: clientId.toLowerCase(), sealed: bytes };
}

/**
 * Checks a reaction burst, `{ burstId, counts }`: a uuid, and counts keyed by
 * {@link LIVE_REACTION_KINDS} only, each a whole 1..10, at most {@link LIVE_REACTION_TAPS_PER_WINDOW}
 * in all, at least one. Throws 400 `LIVE_REACTION_INVALID`.
 */
export function parseReactionBurstInput(body: {
  burstId?: unknown;
  counts?: unknown;
}): ReactionBurstInput {
  const { burstId, counts } = body;
  if (typeof burstId !== 'string' || !UUID_RE.test(burstId)) {
    throw new BadRequestException({ code: 'LIVE_REACTION_INVALID', field: 'burstId' });
  }
  if (counts === null || typeof counts !== 'object' || Array.isArray(counts)) {
    throw new BadRequestException({ code: 'LIVE_REACTION_INVALID', field: 'counts' });
  }
  const kinds: readonly string[] = LIVE_REACTION_KINDS;
  const out: Partial<Record<LiveReactionKind, number>> = {};
  let taps = 0;
  for (const [kind, n] of Object.entries(counts as Record<string, unknown>)) {
    if (
      !kinds.includes(kind) ||
      typeof n !== 'number' ||
      !Number.isInteger(n) ||
      n < 1 ||
      n > LIVE_REACTION_TAPS_PER_WINDOW
    ) {
      throw new BadRequestException({ code: 'LIVE_REACTION_INVALID', field: 'counts' });
    }
    out[kind as LiveReactionKind] = n;
    taps += n;
  }
  if (taps === 0 || taps > LIVE_REACTION_TAPS_PER_WINDOW) {
    throw new BadRequestException({ code: 'LIVE_REACTION_INVALID', field: 'counts' });
  }
  return { burstId: burstId.toLowerCase(), counts: out, taps };
}

/**
 * Sums bursts per window (C7), leaving out the viewer's own (its client drew them already) and the
 * accounts blocked either way (C10). Pure: the poll's one aggregation, tested on its own.
 */
export function sumReactionBursts(
  bursts: { userId: string; window: number; counts: Record<string, number> }[],
  viewerId: string,
  blocked: ReadonlySet<string>
): LiveReactionWindow[] {
  const kinds: readonly string[] = LIVE_REACTION_KINDS;
  const byWindow = new Map<number, Partial<Record<LiveReactionKind, number>>>();
  for (const b of bursts) {
    if (b.userId === viewerId || blocked.has(b.userId)) continue;
    const sums = byWindow.get(b.window) ?? {};
    for (const [kind, n] of Object.entries(b.counts)) {
      // The column was validated at write time; a key that is not a kind would be a defect upstream.
      if (!kinds.includes(kind)) continue;
      const k = kind as LiveReactionKind;
      sums[k] = (sums[k] ?? 0) + n;
    }
    byWindow.set(b.window, sums);
  }
  return [...byWindow.entries()]
    .sort(([a], [b]) => a - b)
    .map(([window, counts]) => ({ window, counts }));
}

/** The live row as a chat write reads it, under its lock. */
interface LockedLive {
  broadcasterId: string;
  endedAt: Date | null;
  endReason: LiveEndReason | null;
}

/** A message row as read back. */
interface MessageRow {
  id: string;
  seq: number;
  authorId: string;
  clientId: string;
  sealed: Buffer | null;
  createdAt: Date;
}

/**
 * The chat and the floating reactions of a live (WP-L6; decisions C1-C16 in
 * docs/wiki/services/lives-chat.md "How it works today").
 *
 * WHO MAY WRITE is decided by the caller first - `LivesService.assertMayWatch`, the one rule of who
 * may watch - and the two parts of it a concurrent write can change (the END and a REMOVAL) are
 * asked AGAIN here, under the live's row lock, which the end and the removal take too. So a message
 * never overtakes an end or a removal that committed first.
 *
 * EVERY WRITE TAKES THE LIVE'S ROW LOCK FIRST and allocates its sequence number from the row
 * (`chatSeq`, `reactionSeq`) in the same transaction: numbers commit in their own order, and a
 * poller's cursor can never skip a row that was still uncommitted when it read (C4). No call to
 * another service is made inside the transaction.
 */
@Injectable()
export class LiveChatService {
  private readonly logger = new Logger(LiveChatService.name);

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    private readonly moderation: ModerationService,
    private readonly lives: LivesService,
    private readonly notifications: PostNotificationsService
  ) {}

  /**
   * Posts a message (C5, C6, C9). A repeat of the same `clientId` with the same bytes answers the
   * stored message; other bytes are 409 `LIVE_MESSAGE_CONFLICT`; a hidden one answers its tombstone.
   */
  async post(
    authorId: string,
    liveId: string,
    body: { clientId?: unknown; sealed?: unknown; mentions?: unknown; replayNotice?: unknown }
  ): Promise<LiveChatMessageView | LiveChatTombstone> {
    const input = parseChatMessageInput(body);
    const candidates = parseChatMentions(body.mentions, authorId);
    this.logger.debug(`[LIVE_CHAT] message ${input.clientId} on ${liveId} by ${short(authorId)}`);
    await this.assertNotMuted(authorId, liveId);
    // Who this line told of a mention: set ONLY by the insert below, so a repeat of a send that
    // already landed (or one refused) notifies nobody - the fan-out runs once per row.
    let addressed: string[] = [];
    const view = await this.db.transaction(async (tx) => {
      await this.lockOpen(tx, liveId, authorId);
      const prior: MessageRow[] = await tx.query(
        `SELECT id, seq, "authorId", "clientId", sealed, "createdAt" FROM live_chat_messages
          WHERE "liveId" = $1 AND "authorId" = $2 AND "clientId" = $3`,
        [liveId, authorId, input.clientId]
      );
      if (prior[0]) {
        const row = prior[0];
        if (row.sealed === null) {
          this.logger.debug(`[LIVE_CHAT] message ${input.clientId} repeated, already hidden`);
          return { id: row.id, seq: row.seq, hidden: true as const };
        }
        if (Buffer.compare(row.sealed, input.sealed) === 0) {
          this.logger.debug(`[LIVE_CHAT] message ${input.clientId} repeated, same bytes`);
          return toMessageView(row);
        }
        this.logger.warn(
          `[LIVE_CHAT] message ${input.clientId} on ${liveId} repeated with OTHER bytes`
        );
        throw new ConflictException({ code: 'LIVE_MESSAGE_CONFLICT' });
      }
      const [rate]: { recent: number; retryAfterMs: number | null }[] = await tx.query(
        `SELECT count(*)::int AS recent,
                ceil(extract(epoch FROM min("createdAt") + $3 * interval '1 millisecond' - now()) * 1000)::int
                  AS "retryAfterMs"
           FROM live_chat_messages
          WHERE "liveId" = $1 AND "authorId" = $2
            AND "createdAt" + $3 * interval '1 millisecond' > now()`,
        [liveId, authorId, LIVE_CHAT_RATE_WINDOW_MS]
      );
      if (rate.recent >= LIVE_CHAT_MESSAGES_PER_WINDOW) {
        this.logger.debug(
          `[LIVE_CHAT] message refused on ${liveId}: ${short(authorId)} posted ${rate.recent} in the window`
        );
        throw new HttpException(
          {
            code: 'LIVE_MESSAGE_TOO_FAST',
            limit: LIVE_CHAT_MESSAGES_PER_WINDOW,
            retryAfterMs: Math.max(0, rate.retryAfterMs ?? 0),
          },
          HttpStatus.TOO_MANY_REQUESTS
        );
      }
      // THE AUDIENCE IS THE DATABASE'S, NEVER THE CLIENT'S: the declared ids are narrowed here, under
      // the live's lock, to people who may see this live (not removed, no block either way, not told
      // by this author in the last minute). The line is stored with exactly who it addresses.
      if (candidates.length > 0) {
        const kept: { id: string }[] = await tx.query(liveMentionRecipientsSql('send'), [
          authorId,
          liveId,
          candidates,
          LIVE_CHAT_MENTION_WINDOW_MS,
        ]);
        addressed = kept.map((r) => r.id);
        this.logger.debug(
          `[LIVE_CHAT] mentions on ${liveId} by ${short(authorId)}: ${addressed.length} of ${candidates.length} addressed`
        );
      }
      // CONSENT IS RECORDED HERE, PER LINE (charter principle 1): the line may be kept with the replay only if
      // the switch is on NOW and the client proves it drew the notice (`replayNotice: true`, sent only by a
      // client that renders it). Never inferred later from the switch at publication.
      const replayConsent = isReplayChatKept() && body.replayNotice === true;
      this.logger.debug(
        `[LIVE_CHAT] message ${input.clientId} on ${liveId}: replay consent ${replayConsent}`
      );
      const seq = await this.nextSeq(tx, liveId, 'chatSeq');
      const rows: MessageRow[] = await tx.query(
        `INSERT INTO live_chat_messages ("liveId", seq, "authorId", "clientId", sealed, "mentionedUserIds", "replayConsent")
         VALUES ($1, $2, $3, $4, $5, $6, $7)
         RETURNING id, seq, "authorId", "clientId", sealed, "createdAt"`,
        [liveId, seq, authorId, input.clientId, input.sealed, addressed, replayConsent]
      );
      this.logger.debug(`[LIVE_CHAT] message ${rows[0].id} on ${liveId} is seq ${seq}`);
      return toMessageView(rows[0]);
    });
    // THE SEND'S ANSWER NEVER DEPENDS ON WHO WAS REACHED: the fan-out is started here and NOT
    // awaited, so a line that addressed somebody answers after exactly the work of one that
    // addressed nobody. The line is committed; the job logs its own outcome.
    this.startMentionFanout(authorId, liveId, addressed);
    return view;
  }

  /** The mention fan-outs started and not settled yet (`mentionFanoutsSettled`). */
  private readonly mentionFanouts = new Set<Promise<void>>();

  /** Starts the fan-out of one line's mentions, detached from the request that posted the line. */
  private startMentionFanout(authorId: string, liveId: string, addressed: string[]): void {
    if (addressed.length === 0) return;
    const job = this.notifyMentions(authorId, liveId, addressed).finally(() =>
      this.mentionFanouts.delete(job)
    );
    this.mentionFanouts.add(job);
  }

  /**
   * Resolves once every mention fan-out started so far has settled - an event, never a duration.
   * For the module's shutdown (a replica going down finishes the notices it owes) and for a test
   * that reads what a line told.
   */
  async mentionFanoutsSettled(): Promise<void> {
    await Promise.all(this.mentionFanouts);
  }

  /** A replica going down tells the people its last lines mentioned before it leaves. */
  async onModuleDestroy(): Promise<void> {
    await this.mentionFanoutsSettled();
  }

  /**
   * Which of the candidate accounts the composer may SUGGEST for an `@` in this live's chat: what a
   * chatter can already see (`liveMentionRecipientsSql('suggest')`) - the part of the audience read
   * from profile facts and the authors of the lines a joiner is served - with no block either way
   * with the author. Its answer goes back for ids the caller picks, so it asks nothing about third
   * parties (a removal, a block with the broadcaster) and nothing about who follows whom.
   * Read-only; the caller has already let the author chat.
   */
  async mentionAudience(authorId: string, liveId: string, raw: unknown): Promise<string[]> {
    const candidates = parseChatMentions(raw, authorId, LIVE_CHAT_MENTIONS_DECLARED_MAX);
    if (candidates.length === 0) return [];
    const rows: { id: string }[] = await this.db.query(liveMentionRecipientsSql('suggest'), [
      authorId,
      liveId,
      candidates,
    ]);
    this.logger.debug(
      `[LIVE_CHAT] mention audience on ${liveId}: ${rows.length} of ${candidates.length} may be suggested`
    );
    return rows.map((r) => r.id);
  }

  /**
   * Tells the people a chat line mentions - ONE push each, after the line committed (the trade the
   * announcer documents: a crash between the two loses a notice, where the other order could repeat
   * one). No bell row: a live is deleted when it ends (L3), so a row naming it would be a dead link
   * for ever. Never throws - the line is posted; a failure is logged and the line stands. Runs
   * DETACHED from the request (`startMentionFanout`): nothing the author is answered waits for it.
   */
  private async notifyMentions(authorId: string, liveId: string, recipientIds: string[]) {
    try {
      const [live]: { title: string | null }[] = await this.db.query(
        `SELECT title FROM lives WHERE id = $1`,
        [liveId]
      );
      const actorName = await this.notifications.resolveDisplayName(authorId);
      if (!actorName) {
        // Not the raw id: a lock screen reading "<64 hex> vous a mentionne" is a fault.
        this.logger.warn(
          `[LIVE_MENTION] ${liveId}: ${short(authorId)} has no display name, ${recipientIds.length} mention(s) NOT pushed`
        );
        return;
      }
      const addressed = await this.notifications.pushNotice({
        recipientIds,
        type: 'live_mention',
        actorId: authorId,
        actorName,
        text: live?.title ?? '',
        // The key's client floor travels with it (`PushService.notifyContent`).
        pushData: { liveId },
      });
      this.logger.log(`[LIVE_MENTION] ${liveId} by ${short(authorId)}: ${addressed} notified`);
    } catch (e) {
      this.logger.warn(
        `[LIVE_MENTION] ${liveId}: ${recipientIds.length} mention(s) NOT pushed: ${e instanceof Error ? e.message : String(e)}`
      );
    }
  }

  /**
   * Records a reaction burst (C6, C7). The taps are summed into the live's windows at read time; a
   * repeat of the same `burstId` with the same counts answers the first time's seq.
   */
  async react(
    userId: string,
    liveId: string,
    body: { burstId?: unknown; counts?: unknown }
  ): Promise<{ burstId: string; seq: number }> {
    const input = parseReactionBurstInput(body);
    await this.assertNotMuted(userId, liveId);
    return this.db.transaction(async (tx) => {
      await this.lockOpen(tx, liveId, userId);
      const prior: { seq: number; counts: Record<string, number> }[] = await tx.query(
        `SELECT seq, counts FROM live_reaction_bursts
          WHERE "liveId" = $1 AND "userId" = $2 AND "burstId" = $3`,
        [liveId, userId, input.burstId]
      );
      if (prior[0]) {
        if (sameCounts(prior[0].counts, input.counts)) {
          this.logger.debug(`[LIVE_REACT] burst ${input.burstId} repeated`);
          return { burstId: input.burstId, seq: prior[0].seq };
        }
        this.logger.warn(
          `[LIVE_REACT] burst ${input.burstId} on ${liveId} repeated with OTHER counts`
        );
        throw new ConflictException({ code: 'LIVE_REACTION_CONFLICT' });
      }
      const [rate]: { bursts: number; taps: number; retryAfterMs: number | null }[] =
        await tx.query(
          `SELECT count(*)::int AS bursts, COALESCE(sum(taps), 0)::int AS taps,
                ceil(extract(epoch FROM min("createdAt") + $3 * interval '1 millisecond' - now()) * 1000)::int
                  AS "retryAfterMs"
           FROM live_reaction_bursts
          WHERE "liveId" = $1 AND "userId" = $2
            AND "createdAt" + $3 * interval '1 millisecond' > now()`,
          [liveId, userId, LIVE_REACTION_WINDOW_MS]
        );
      if (
        rate.bursts >= LIVE_REACTION_BURSTS_PER_WINDOW ||
        rate.taps + input.taps > LIVE_REACTION_TAPS_PER_WINDOW
      ) {
        this.logger.debug(
          `[LIVE_REACT] burst refused on ${liveId}: ${short(userId)} at ${rate.bursts} bursts, ${rate.taps} taps`
        );
        throw new HttpException(
          {
            code: 'LIVE_REACTION_TOO_FAST',
            // When the OLDEST burst of the window leaves it - computed as the message 429 is, from
            // the rows by the database clock, never a constant.
            retryAfterMs: Math.max(0, rate.retryAfterMs ?? 0),
          },
          HttpStatus.TOO_MANY_REQUESTS
        );
      }
      const [next]: [{ seq: number; window: number }[], number] = await tx.query(
        `UPDATE lives SET "reactionSeq" = "reactionSeq" + 1 WHERE id = $1
         RETURNING "reactionSeq" AS seq,
                   floor(extract(epoch FROM now() - "startedAt") * 1000 / $2)::int AS "window"`,
        [liveId, LIVE_REACTION_WINDOW_MS]
      );
      const { seq, window } = next[0];
      await tx.query(
        `INSERT INTO live_reaction_bursts ("liveId", seq, "userId", "burstId", "window", counts, taps)
         VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7)`,
        [
          liveId,
          seq,
          userId,
          input.burstId,
          Math.max(0, window),
          JSON.stringify(input.counts),
          input.taps,
        ]
      );
      this.logger.debug(
        `[LIVE_REACT] burst ${input.burstId} on ${liveId}: ${input.taps} taps, seq ${seq}`
      );
      return { burstId: input.burstId, seq };
    });
  }

  /**
   * Hides a message (C14). The ciphertext is ERASED and the row takes a new sequence number, so
   * every viewer's next poll carries its tombstone. Idempotent.
   *
   * WHO, while the live is open: whoever speaks for it (`LivesService.speaksFor`: its broadcaster, or
   * a holder of its association - decision 7) or staff (`mayModerateLive`, asked by the controller).
   *
   * AFTER THE END (owner, 2026-11-15, decision 18; narrowed by the lead after the review of #4378,
   * reversible, docs/wiki/moderation-authority.md decision 18): two different acts, never one.
   * - STAFF close the line's open reports: every pending report naming the line is marked `reviewed`
   *   by this caller and the row is erased where it still stands. The open report is the fact that
   *   keeps the door open (durable state, never a clock). Nobody closes the reports on their OWN line
   *   (403 `LIVE_CHAT_OWN_LINE`).
   * - The BUREAU (a holder of the live's association) hides a line whose row still STANDS and touches
   *   no report: the reports, and the kept text they carry, stay with staff. HOLDERS ARE NOT STAFF
   *   (the lead's decision, reversible): a holder could otherwise close the reports on their own line
   *   or on their own live, and the sweep would erase the evidence. Who is staff is unchanged - an
   *   institution's moderator closes reports in its OWN live (`bdeModeratesLiveSql`), as the grid of
   *   moderation-authority says. A caller who is both staff and of the bureau gets both. Whether a
   *   report is open never changes the bureau's answer, so its hide is no oracle of a report either.
   * A personal live's broadcaster is not named by the decision and keeps the 410 (the lead's reading,
   * reversible). The live's owners come from its row, else its cut, else the kept line (migration 194).
   *
   * Refusals: a caller with no standing gets 404 `LIVE_NOT_FOUND`, the answer to a live that does
   * not exist (no oracle); an ended live where the caller's act has nothing to act on gets its 410.
   *
   * @returns the hide, and how many reports it closed (0 while the live is open, and for the bureau).
   */
  async hide(
    callerId: string,
    isStaff: boolean,
    liveId: string,
    messageId: string,
    isGlobalAdmin = false
  ): Promise<{ liveId: string; messageId: string; hidden: true; closedReports: number }> {
    const id = messageId.toLowerCase();
    // WHO the caller speaks as is asked BEFORE the lock, from the owners as stored - `mayAct` reads
    // memberships on its own connection. The owners never change but to the erased tombstone.
    const owners = await this.ownersOf(liveId, id);
    const side = owners ? await this.lives.speaksFor(callerId, owners) : null;
    // After the end, the BUREAU (decision 18): a holder of the live's association, its broadcaster
    // included while they hold it - never a personal live's broadcaster as such.
    const bureau =
      side === 'association' ||
      (side === 'broadcaster' && (await this.lives.holdsAssociationOf(callerId, owners!)));
    const outcome = await this.db.transaction(async (tx) => {
      const live = await this.lock(tx, liveId);
      if (!live) {
        const cut = await this.lives.cutOf(tx, liveId);
        // Purged: no row stands, so staff's report closing is all that is left to do.
        const closed = isStaff
          ? await this.closeReportsAsStaff(tx, liveId, id, callerId, isGlobalAdmin)
          : [];
        if (closed.length > 0) return { by: null, closed, ended: true };
        // A live STAFF CUT and then purged answers its 410 `cut` (WP-L8's record), to the
        // callers who may moderate it; anyone else gets the 404.
        if (cut && (side !== null || isStaff)) {
          this.logger.debug(`[LIVE_CHAT] hide on ${liveId}: the live was cut and purged`);
          throw liveEnded(cut.liveEndedAt, cut.liveEndReason);
        }
        this.logger.debug(`[LIVE_CHAT] hide refused: ${liveId} has no row and no open report`);
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      if (!(side !== null || isStaff)) {
        this.logger.debug(
          `[LIVE_CHAT] hide refused: ${short(callerId)} may not moderate ${liveId}`
        );
        throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
      }
      const rows: { hidden: boolean }[] = await tx.query(
        `SELECT "hiddenAt" IS NOT NULL AS hidden FROM live_chat_messages
          WHERE id = $1 AND "liveId" = $2`,
        [id, liveId]
      );
      let closed: string[] = [];
      if (live.endedAt) {
        // Decision 18, as narrowed: staff close the line's open reports; the bureau hides a line that
        // still stands and closes nothing.
        closed = isStaff
          ? await this.closeReportsAsStaff(tx, liveId, id, callerId, isGlobalAdmin)
          : [];
        // A staff member who also holds the live's association hides as its bureau too.
        const bureauHides = bureau && rows[0] !== undefined;
        if (closed.length === 0 && !bureauHides) {
          this.logger.debug(
            `[LIVE_CHAT] hide on ended ${liveId} refused to ${short(callerId)}: ${bureau ? `${id} no longer stands${isStaff ? ' and has no open report' : ''}` : isStaff ? `no open report on ${id}` : 'not of its bureau'}`
          );
          throw liveEnded(live.endedAt, live.endReason);
        }
      } else if (!rows[0]) {
        throw new NotFoundException({ code: 'LIVE_MESSAGE_NOT_FOUND' });
      }
      if (!rows[0] || rows[0].hidden) {
        return { by: null, closed, ended: live.endedAt !== null };
      }
      // A line KEPT WITH THE REPLAY is deleted, not tombstoned: nothing stays kept that nobody can see.
      const [, droppedKept] = (await tx.query(
        `DELETE FROM live_chat_messages WHERE id = $1 AND "liveId" = $2 AND "replayPostId" IS NOT NULL`,
        [id, liveId]
      )) as [unknown, number];
      const seq = await this.nextSeq(tx, liveId, 'chatSeq');
      if (droppedKept === 0)
        await tx.query(
          `UPDATE live_chat_messages SET sealed = NULL, "hiddenAt" = now(), seq = $3
          WHERE id = $1 AND "liveId" = $2`,
          [id, liveId, seq]
        );
      // The act its peers read (decision 13): whoever speaks for the live hides as its owner (the
      // bureau after the end included) unless this call closed reports, which only staff do.
      const asOwner = (side === 'broadcaster' || side === 'association') && closed.length === 0;
      await journalModerationAct(tx, {
        act: 'live_chat_line_hidden',
        capacity: asOwner ? 'owner' : staffCapacity(isGlobalAdmin),
        actorId: callerId,
        target: { kind: 'live_chat', id, liveId },
      });
      return {
        by: asOwner ? side : 'staff',
        closed,
        ended: live.endedAt !== null,
      };
    });
    const when = outcome.ended ? ' after the end' : '';
    if (outcome.by) {
      this.logger.log(
        `[LIVE_CHAT] message ${id} on ${liveId} hidden${when} by ${short(callerId)} (${outcome.by}), ${outcome.closed.length} report(s) closed`
      );
    } else if (outcome.closed.length > 0) {
      this.logger.log(
        `[LIVE_CHAT] message ${id} on ${liveId} already gone or hidden${when}: ${outcome.closed.length} report(s) closed by ${short(callerId)}`
      );
    } else {
      this.logger.debug(`[LIVE_CHAT] message ${id} on ${liveId} already hidden`);
    }
    this.lives.reportsClosed(outcome.closed);
    return { liveId, messageId: id, hidden: true, closedReports: outcome.closed.length };
  }

  /**
   * Whose live `liveId` is - from its row, else its cut, else a kept reported line of message
   * `messageId` (migration 194 copies the owners onto it), so the after-the-end hide still finds the
   * association whose holders speak for it once the live is purged. Null when nothing names it.
   */
  private async ownersOf(liveId: string, messageId: string): Promise<LiveOwners | null> {
    const rows: LiveOwners[] = await this.db.query(
      `SELECT "broadcasterId", "associationId" FROM (
         SELECT "broadcasterId", "associationId"::text AS "associationId", 0 AS rank
           FROM lives WHERE id = $1
         UNION ALL
         SELECT "broadcasterId", "associationId"::text, 1 FROM live_cuts WHERE "liveId" = $1
         UNION ALL
         SELECT "liveBroadcasterId", "liveAssociationId"::text, 2 FROM live_chat_reported_lines
          WHERE "liveId" = $1 AND "messageId" = $2 AND "liveBroadcasterId" IS NOT NULL
       ) owners ORDER BY rank LIMIT 1`,
      [liveId, messageId]
    );
    return rows[0] ?? null;
  }

  /**
   * STAFF CLOSE A LINE'S REPORTS after the end (decision 18): marks `reviewed`, by `reviewerId`,
   * every PENDING report whose kept line is message `messageId` of live `liveId` - the trail a
   * moderator closing it by hand leaves. Returns the reports closed: an empty list is what refuses
   * the hide. Never on the reviewer's OWN line (403 `LIVE_CHAT_OWN_LINE`): nobody judges a report
   * about themself.
   */
  private async closeReportsAsStaff(
    tx: EntityManager,
    liveId: string,
    messageId: string,
    reviewerId: string,
    isGlobalAdmin: boolean
  ): Promise<string[]> {
    const own: unknown[] = await tx.query(
      `SELECT 1 FROM live_chat_reported_lines
        WHERE "liveId" = $1 AND "messageId" = $2 AND "authorId" = $3 LIMIT 1`,
      [liveId, messageId, reviewerId]
    );
    if (own.length > 0) {
      this.logger.warn(
        `[LIVE_CHAT] ${short(reviewerId)} refused the reports on their own line ${messageId} of ${liveId}`
      );
      throw new ForbiddenException({ code: 'LIVE_CHAT_OWN_LINE' });
    }
    const [closed] = (await tx.query(
      `UPDATE content_reports r SET status = 'reviewed', "reviewedBy" = $3, "reviewedAt" = now()
         FROM live_chat_reported_lines k
        WHERE k."reportId" = r.id AND k."liveId" = $1 AND k."messageId" = $2
          AND r."contentType" = 'live_chat' AND r.status = 'pending'
        RETURNING r.id::text AS id`,
      [liveId, messageId, reviewerId]
    )) as [{ id: string }[], number];
    // Each report closed is a review its peers read (decision 13), in the same transaction - the
    // live purged included: the kept line still names the live's owners (migration 194).
    for (const r of closed) {
      await journalModerationAct(tx, {
        act: 'report_reviewed',
        capacity: staffCapacity(isGlobalAdmin),
        actorId: reviewerId,
        target: { kind: 'report', id: r.id },
      });
    }
    return closed.map((r) => r.id);
  }

  /**
   * The `chat` block of a manifest poll (C3, C7, C10, C13), for a viewer the caller has already let
   * watch. Messages after the cursor (at most {@link LIVE_CHAT_PAGE}), or the newest
   * {@link LIVE_CHAT_BACKLOG} without one; reaction sums after the cursor, or only the cursor
   * without one. Each cursor is the highest seq READ, filtered rows included, so a filtered row is
   * never read twice and - the numbers committing in their own order (C4) - none is ever skipped.
   *
   * `opts.tail` is the live's two counters as the poll's row read them (`lives.chatSeq`,
   * `reactionSeq`, each the highest number assigned, bumped in the transaction that writes the row):
   * a cursor already AT that number has nothing after it, so the poll answers from the counters with
   * no row read and no block list - the idle poll of a quiet live costs no query here. The same
   * counter is a joiner's cursor, so its `max(seq)` read goes too. Without `tail` every read is as
   * before.
   */
  async read(
    viewerId: string,
    liveId: string,
    cursors: LiveChatCursors,
    opts: {
      withheld?: boolean;
      blocked?: BlockedSource;
      tail?: { chatSeq: number; reactionSeq: number };
    } = {}
  ): Promise<LiveChatBlock> {
    // The poll's controller hands ONE block source to every reader of the poll; it is read at most
    // once, and only when a row has to be filtered.
    let loaded: ReadonlySet<string> | null = null;
    const blockedSet = async (): Promise<ReadonlySet<string>> =>
      (loaded ??= await resolveBlocked(
        opts.blocked ?? (async () => new Set(await blockedUserIdsFor(this.db.manager, viewerId)))
      ));
    const tail = opts.tail;
    if (opts.withheld) {
      // THE CHAT IS WITHHELD FROM THIS VIEWER (owner, 2026-11-04; decided by the caller in the watch
      // rule's statement): not one message row is read. The cursor is the live's newest seq, as a
      // late joiner's is, and the floating reactions go on as for anybody.
      const top = tail
        ? tail.chatSeq
        : (
            (await this.db.query(
              `SELECT COALESCE(max(seq), 0)::int AS top FROM live_chat_messages WHERE "liveId" = $1`,
              [liveId]
            )) as { top: number }[]
          )[0].top;
      // NOT LOGGED HERE: this runs on every poll (once a second per viewer), and the server keeps no
      // state to log the transition only - so a line here would be per-second noise. The decision
      // is logged where it changes something: the 403 of a send (`LivesService.mayChat`).
      const reactions = await this.readReactions(viewerId, liveId, cursors, blockedSet, tail);
      return { messages: [], messagesCursor: top, ...reactions, withheld: true };
    }
    const first = cursors.messagesAfter === undefined;
    if (!first && tail && cursors.messagesAfter! >= tail.chatSeq) {
      // Nothing past the cursor: no row, no block list (the idle poll).
      return {
        messages: [],
        messagesCursor: cursors.messagesAfter!,
        ...(await this.readReactions(viewerId, liveId, cursors, blockedSet, tail)),
      };
    }
    const blocked = await blockedSet();
    // A late joiner's cursor is the live's highest seq, read BEFORE its rows: the rows' snapshot is
    // then at least as new (numbers commit in order, C4), so nothing between is skipped; a row read
    // twice is deduped by the client on `author:clientId`.
    const top = first
      ? tail
        ? tail.chatSeq
        : (
            (await this.db.query(
              `SELECT COALESCE(max(seq), 0)::int AS top FROM live_chat_messages WHERE "liveId" = $1`,
              [liveId]
            )) as { top: number }[]
          )[0].top
      : 0;
    const rows: MessageRow[] = first
      ? (
          (await this.db.query(
            // The newest {@link LIVE_CHAT_BACKLOG} the viewer can SEE: hidden rows and blocked
            // authors are left out BEFORE the limit, so hides never empty a joiner's backlog.
            `SELECT id, seq, "authorId", "clientId", sealed, "createdAt" FROM live_chat_messages
              WHERE "liveId" = $1 AND sealed IS NOT NULL AND NOT ("authorId" = ANY($3::varchar[]))
              ORDER BY seq DESC LIMIT $2`,
            [liveId, LIVE_CHAT_BACKLOG, [...blocked]]
          )) as MessageRow[]
        ).reverse()
      : await this.db.query(
          `SELECT id, seq, "authorId", "clientId", sealed, "createdAt" FROM live_chat_messages
            WHERE "liveId" = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
          [liveId, cursors.messagesAfter, LIVE_CHAT_PAGE]
        );
    const messages: (LiveChatMessageView | LiveChatTombstone)[] = [];
    for (const row of rows) {
      if (row.sealed === null) {
        // A late joiner drew nothing to remove; a viewer with a cursor may have drawn it.
        if (!first) messages.push({ id: row.id, seq: row.seq, hidden: true });
      } else if (!blocked.has(row.authorId)) {
        messages.push(toMessageView(row));
      }
    }
    const messagesCursor = first
      ? Math.max(top, rows.length > 0 ? rows[rows.length - 1].seq : 0)
      : rows.length > 0
        ? rows[rows.length - 1].seq
        : (cursors.messagesAfter ?? 0);
    return {
      messages,
      messagesCursor,
      ...(await this.readReactions(viewerId, liveId, cursors, blockedSet, tail)),
    };
  }

  /**
   * The reactions half of a poll's block: the sums after the cursor, or only the cursor without one
   * (C7, C13). Shared by a viewer the chat is served to and one it is withheld from.
   */
  private async readReactions(
    viewerId: string,
    liveId: string,
    cursors: LiveChatCursors,
    blockedSet: () => Promise<ReadonlySet<string>>,
    tail?: { chatSeq: number; reactionSeq: number }
  ): Promise<Pick<LiveChatBlock, 'reactions' | 'reactionsCursor'>> {
    if (cursors.reactionsAfter === undefined) {
      const top = tail
        ? tail.reactionSeq
        : (
            (await this.db.query(
              `SELECT COALESCE(max(seq), 0)::int AS top FROM live_reaction_bursts WHERE "liveId" = $1`,
              [liveId]
            )) as { top: number }[]
          )[0].top;
      return { reactions: [], reactionsCursor: top };
    }
    if (tail && cursors.reactionsAfter >= tail.reactionSeq) {
      return { reactions: [], reactionsCursor: cursors.reactionsAfter };
    }
    const bursts: {
      seq: number;
      userId: string;
      window: number;
      counts: Record<string, number>;
    }[] = await this.db.query(
      `SELECT seq, "userId", "window", counts FROM live_reaction_bursts
          WHERE "liveId" = $1 AND seq > $2 ORDER BY seq ASC LIMIT $3`,
      [liveId, cursors.reactionsAfter, LIVE_REACTION_PAGE]
    );
    return {
      reactions: sumReactionBursts(bursts, viewerId, await blockedSet()),
      reactionsCursor: bursts.length > 0 ? bursts[bursts.length - 1].seq : cursors.reactionsAfter,
    };
  }

  /** 403 `LIVE_MUTED` for an account under the moderation mute (C9) - the code a muted start gets. */
  private async assertNotMuted(userId: string, liveId: string): Promise<void> {
    if (await this.moderation.isUserMuted(userId)) {
      this.logger.debug(`[LIVE_CHAT] refused on ${liveId}: ${short(userId)} is muted`);
      throw new ForbiddenException({ code: 'LIVE_MUTED' });
    }
  }

  /** Takes the live's row lock; `null` when there is no such live. */
  private async lock(tx: EntityManager, liveId: string): Promise<LockedLive | null> {
    const rows: LockedLive[] = await tx.query(
      `SELECT "broadcasterId", "endedAt", "endReason" FROM lives WHERE id = $1 FOR UPDATE`,
      [liveId]
    );
    return rows[0] ?? null;
  }

  /**
   * Takes the live's row lock, then asks AGAIN the two parts of the watch rule a concurrent write
   * changes: the end (410) and a removal of this account (403 `LIVE_VIEWER_REMOVED`, the code
   * `assertMayWatch` answers). The removal is read in its OWN statement, after the lock, so a removal
   * that committed while this one waited is seen (its transaction held the same lock).
   */
  private async lockOpen(tx: EntityManager, liveId: string, userId: string): Promise<void> {
    const live = await this.lock(tx, liveId);
    if (!live) {
      // Purged since the watch rule let this account in: a CUT live answers its 410 `cut`, as
      // every live route does (WP-L8's lookup), anything else the 404.
      await this.lives.refuseIfCut(tx, liveId, userId, 'viewer');
      throw new NotFoundException({ code: 'LIVE_NOT_FOUND' });
    }
    if (live.endedAt) throw liveEnded(live.endedAt, live.endReason);
    if (live.broadcasterId === userId) return;
    const removed: unknown[] = await tx.query(
      `SELECT 1 FROM live_removed_viewers WHERE "liveId" = $1 AND "viewerId" = $2`,
      [liveId, userId]
    );
    if (removed.length > 0) {
      this.logger.debug(`[LIVE_CHAT] refused on ${liveId}: ${short(userId)} was removed`);
      throw new ForbiddenException({ code: 'LIVE_VIEWER_REMOVED' });
    }
  }

  /** The live's next sequence number of one kind, under the lock the caller already holds (C4). */
  private async nextSeq(
    tx: EntityManager,
    liveId: string,
    column: 'chatSeq' | 'reactionSeq'
  ): Promise<number> {
    const [rows]: [{ seq: number }[], number] = await tx.query(
      `UPDATE lives SET "${column}" = "${column}" + 1 WHERE id = $1 RETURNING "${column}" AS seq`,
      [liveId]
    );
    return rows[0].seq;
  }
}

function toMessageView(row: MessageRow): LiveChatMessageView {
  return {
    id: row.id,
    seq: row.seq,
    authorId: row.authorId,
    clientId: row.clientId,
    sealed: (row.sealed as Buffer).toString('base64'),
    createdAt: row.createdAt,
  };
}

/** Whether two count maps carry the same taps (a jsonb object comes back with its own key order). */
function sameCounts(a: Record<string, number>, b: Record<string, number | undefined>): boolean {
  const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
  for (const k of keys) if (a[k] !== b[k]) return false;
  return true;
}
