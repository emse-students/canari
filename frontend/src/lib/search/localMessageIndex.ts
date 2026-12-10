/**
 * THE LOCAL MESSAGE INDEX: the text of the messages this device holds, decrypted into MEMORY ONLY,
 * for the universal search's Discussions section (owner, 2026-11-26).
 *
 * WHY IN MEMORY AND NEVER ON DISK. The message store is sealed at rest with the device key
 * (`db/types.ts`, `EncryptedMessageRow`); a plaintext index written beside it would undo that seal for
 * every word of every conversation. So the index is built by reading the store through its own
 * decrypting reads, lives in this realm's memory while the search is open, and is dropped when the
 * search closes and at every sign-out ({@link discardLocalMessageIndex}, called by `clearAuth`).
 * Nothing in it ever leaves the device - charter principle 1, "vos messages sont à vous".
 *
 * IT READS ON DEMAND, NEWEST FIRST (owner, 2026-12-08: "il pourrait ne charger que les résultats
 * récents, et afficher au fur et à mesure si nécessaire"). The conversations are read from the most
 * recent activity to the oldest, and each one in PAGES from its newest message back
 * (`IStorage.getMessagesPage`), so a conversation of any size gives its first hits after one page and
 * never holds a first result behind its history. A BATCH is pages up to {@link BATCH_MESSAGES}
 * decrypted messages, and the search is told after each one. The index NEVER reads on its own:
 * {@link LocalMessageIndex.advance} reads ONE batch, and the caller (the Discussions provider) asks
 * for the next only while the visible section is not full. The scan therefore stops by a PROOF - the
 * section holds the hits it shows, or {@link LocalMessageIndex.exhausted} says nothing is left to
 * read - never by a clock, and it resumes when the reader asks for more.
 *
 * ORDER IS STABLE. Hits come back in the order the scan found them (a page is one rank, its hits
 * newest first), so a later batch APPENDS to what the reader already sees and nothing moves under a
 * finger.
 *
 * HOW IT STAYS TRUE WITHOUT A CLOCK. A write the store makes (`db/messageWrites.ts`, the seam every
 * write of this realm crosses) re-reads ONLY the rows it named in a conversation the index holds, so
 * a new message in a conversation of any size costs one row. A conversation not read yet needs
 * nothing: it is read whole, as it stands, when the scan reaches it.
 *
 * WHAT IT COSTS. One AES-GCM decrypt per message read, then a substring scan per query over folded
 * text (no allocation per message). The work yields between pages, so a store of any size is read
 * without one long frame. `docs/wiki/frontend/universal-search.md` has the measurement.
 */
import type { PageKey, StoredMessage } from '$lib/db/types';
import { parseEnvelope } from '$lib/envelope';
import { formatMentionsForPreview } from '$lib/utils/mentions.parse';
import { foldForSearch } from '$lib/utils/textFold';
import { isSystemSender } from '$lib/utils/chat/messageOrder';
import { subscribeMessageWrites, type TouchedConversations } from '$lib/db/messageWrites';
import { discardLocalMessageIndex, openIndex, registerIndex } from './localIndexRegistry';
import { yieldToMainThread } from '$lib/utils/scheduling/yieldToMainThread';
import { containsEveryToken, type FoldedQuery } from './rank';

/** Messages one page of one conversation reads: the unit a single huge conversation is cut into. */
export const PAGE_MESSAGES = 200;

/** Decrypted messages one batch reads before the search is told: the cap is a COUNT, never a time. */
const BATCH_MESSAGES = 400;

/** Where the index reads from: the device's store, for the conversations it is told to cover. */
export interface MessageIndexSource {
  /** The direct and group conversations to cover, most recent first. Salons are not stored here. */
  conversationIds(): Promise<string[]>;
  /**
   * The most recent `limit` messages of one conversation, decrypted, oldest first, each carrying its
   * `pageKey`; those strictly below `before` when given (`IStorage.getMessagesPage`).
   */
  readPage(conversationId: string, limit: number, before?: PageKey): Promise<StoredMessage[]>;
  /**
   * The rows of one conversation stored under `ids` NOW, decrypted (`IStorage.getMessagesByIds`): an
   * id absent from the answer is a row no longer stored there (deleted, or moved away).
   */
  readMessagesByIds(conversationId: string, ids: readonly string[]): Promise<StoredMessage[]>;
}

/** One message as the index keeps it. */
interface IndexedMessage {
  id: string;
  conversationId: string;
  senderId: string;
  /** Creation time, Unix ms. */
  at: number;
  /** The words a reader sees in the bubble (text, a caption, a poll's question). */
  text: string;
  /** {@link IndexedMessage.text} folded, matched against. */
  folded: string;
  /** The page this row was read in, in scan order: hits come back by it, so an append never reorders. */
  rank: number;
}

/**
 * The searchable words of a stored message, or `null` when it has none a reader would search for:
 * a deleted message (its text is gone), a notice ("X a ajouté Y", drawn by the app, not written by
 * anyone), or a media with no caption.
 */
export function indexableText(msg: StoredMessage): string | null {
  if (msg.isDeleted) return null;
  // A notice the app wrote (a device added, a key rotated) is stored as plain text under the system
  // sender, so its envelope looks like a message: the sender is what tells it apart.
  if (isSystemSender(msg.senderId)) return null;
  const env = parseEnvelope(msg.content);
  switch (env.kind) {
    case 'text':
      return formatMentionsForPreview(env.text);
    case 'media':
      return env.caption ? formatMentionsForPreview(env.caption) : null;
    case 'poll':
      return env.question;
    case 'system':
      return null;
  }
}

/** What writes left to read again in one conversation: the message ids they named, or all of it. */
type Pending = Set<string> | 'all';

export class LocalMessageIndex {
  /** The indexed messages of every conversation read at least once, by message id. */
  private readonly byConversation = new Map<string, Map<string, IndexedMessage>>();
  /** The conversations the store covers, most recent first, as of the last read. */
  private order: string[] = [];
  /** Every conversation id ever queued: a new one is queued once, at the front. */
  private readonly known = new Set<string>();
  /** The conversations not read yet, next first. */
  private queue: string[] = [];
  /** The conversation being read page by page, and the position below which its next page lies. */
  private current: { id: string; before?: PageKey } | null = null;
  /** The next page's rank. */
  private nextRank = 0;
  /** The rank of the first page of each conversation: a row a write adds takes it. */
  private readonly firstRank = new Map<string, number>();
  /** What writes named since they were last applied. */
  private pending = new Map<string, Pending>();
  /** A write named no conversation (`clear`, a retention sweep, a re-seal): everything is read again. */
  private allDirty = false;
  /** Conversations whose last read failed: a write retries them. */
  private readonly failed = new Set<string>();
  /** Whether the list of conversations was ever read. */
  private started = false;
  private running: Promise<void> | null = null;
  /** Whether the run in flight reads pages (an `advance`) or only applies writes. */
  private runScans = false;
  private discarded = false;
  private readonly unsubscribe: () => void;

  constructor(
    private readonly source: MessageIndexSource,
    private readonly log: (line: string) => void,
    private onChanged: () => void = () => {}
  ) {
    this.unsubscribe = subscribeMessageWrites((touched) => this.noteWrite(touched));
  }

  /** Who is told when the index holds something new (the open search's Discussions section). */
  setOnChanged(onChanged: () => void): void {
    this.onChanged = onChanged;
  }

  /** How many messages the index holds now. */
  get size(): number {
    let n = 0;
    for (const rows of this.byConversation.values()) n += rows.size;
    return n;
  }

  /** Whether a batch is being read now: more rows are on their way. */
  get reading(): boolean {
    return !this.discarded && this.running !== null;
  }

  /**
   * Whether every conversation was read to its first message and no write is left to apply: the
   * proof that an answer with fewer hits than asked is the WHOLE answer.
   */
  get exhausted(): boolean {
    return (
      this.started &&
      this.queue.length === 0 &&
      this.current === null &&
      !this.allDirty &&
      this.pending.size === 0
    );
  }

  /**
   * Marks what a write changed, and applies it (no page is read for it: only the demand of a search
   * reads further). A write before the first read needs nothing - the scan reads the store as it is.
   */
  noteWrite(touched: TouchedConversations): void {
    if (this.discarded) return;
    if (touched === 'all') this.allDirty = true;
    else {
      for (const { conversationId, ids } of touched) {
        const had = this.pending.get(conversationId);
        if (ids === 'all' || had === 'all') {
          this.pending.set(conversationId, 'all');
          continue;
        }
        const next = had ?? new Set<string>();
        for (const id of ids) next.add(id);
        this.pending.set(conversationId, next);
      }
    }
    if (!this.started) return;
    this.run(false).catch((e: unknown) =>
      console.error(`[SEARCH] the local index could not read a write: ${String(e).slice(0, 200)}`)
    );
  }

  /**
   * Reads the NEXT batch: pages of the most recent conversations not read yet, up to
   * {@link BATCH_MESSAGES} messages, after applying the writes noted. The search is told once it
   * holds something new. Single-flight: a caller while a batch runs joins it. It resolves without
   * reading when {@link exhausted}.
   */
  advance(): Promise<void> {
    return this.run(true);
  }

  private run(scan: boolean): Promise<void> {
    if (this.running) {
      // A run that only applies writes does not answer a demand to read: the demand waits for it.
      if (scan && !this.runScans) return this.running.then(() => this.run(true));
      return this.running;
    }
    this.runScans = scan;
    const run = this.runBatch(scan).then(
      (changed) => {
        this.running = null;
        // A scan always tells: "nothing left" is an answer too (the search stops saying it reads).
        if ((changed || scan) && !this.discarded) this.onChanged();
      },
      (e: unknown) => {
        this.running = null;
        throw e;
      }
    );
    this.running = run;
    return run;
  }

  /** Brings the covered list up to date: forgets the conversations no longer covered, queues new ones first. */
  private syncCoverage(ids: string[]): boolean {
    let changed = false;
    const covered = new Set(ids);
    for (const id of this.byConversation.keys()) {
      if (covered.has(id)) continue;
      this.byConversation.delete(id);
      this.firstRank.delete(id);
      changed = true;
    }
    this.queue = this.queue.filter((id) => covered.has(id));
    if (this.current && !covered.has(this.current.id)) this.current = null;
    const fresh = ids.filter((id) => !this.known.has(id));
    for (const id of fresh) this.known.add(id);
    // A conversation that appeared since the last read is, by order, among the most recent.
    this.queue = [...fresh, ...this.queue];
    this.order = ids;
    return changed;
  }

  /** Reads the rows the writes named; a conversation they invalidated whole is queued to be read again. */
  private async applyWrites(): Promise<boolean> {
    let changed = false;
    if (this.allDirty) {
      this.allDirty = false;
      this.byConversation.clear();
      this.firstRank.clear();
      this.failed.clear();
      this.current = null;
      this.queue = [...this.order];
      changed = true;
    }
    const noted = this.pending;
    this.pending = new Map();
    for (const [id, note] of noted) {
      if (!this.known.has(id) || !this.order.includes(id)) continue;
      const held = this.byConversation.get(id);
      if (note === 'all' || (!held && this.failed.has(id))) {
        this.byConversation.delete(id);
        this.firstRank.delete(id);
        this.failed.delete(id);
        if (this.current?.id === id) this.current = null;
        this.queue = [id, ...this.queue.filter((q) => q !== id)];
        changed = true;
        continue;
      }
      // Not read yet: the scan reads it whole, as it stands then.
      if (!held) continue;
      try {
        const rows = [...note];
        const read = await this.source.readMessagesByIds(id, rows);
        if (this.discarded) return false;
        // An id the store no longer answers was deleted or moved away: it is forgotten.
        for (const row of rows) held.delete(row);
        const rank = this.firstRank.get(id) ?? 0;
        for (const [rowId, msg] of toIndexed(id, read, rank)) held.set(rowId, msg);
        changed = true;
      } catch (e) {
        // Read again whole by the scan rather than trusting rows a write may have deleted.
        console.error(
          `[SEARCH] the local index could not read a write in ${id.slice(0, 8)}: ${String(e).slice(0, 200)}`
        );
        this.byConversation.delete(id);
        this.firstRank.delete(id);
        this.queue = [id, ...this.queue.filter((q) => q !== id)];
        changed = true;
      }
    }
    return changed;
  }

  /** One batch (and the writes owed); whether the index changed. */
  private async runBatch(scan: boolean): Promise<boolean> {
    const ids = await this.source.conversationIds();
    if (this.discarded) return false;
    this.started = true;
    let changed = this.syncCoverage(ids);
    changed = (await this.applyWrites()) || changed;
    if (this.discarded) return false;
    if (scan) changed = (await this.readPages()) || changed;
    if (this.discarded) return false;
    // A write landing while the batch ran is applied before the search is told, until none is left.
    while (!this.discarded && (this.allDirty || this.pending.size > 0)) {
      changed = (await this.applyWrites()) || changed;
    }
    return changed;
  }

  /** The pages of one batch; whether any was read. */
  private async readPages(): Promise<boolean> {
    if (this.exhausted) return false;
    const started = Date.now();
    let budget = BATCH_MESSAGES;
    let pages = 0;
    let messages = 0;
    let failures = 0;
    while (budget > 0 && !this.discarded) {
      if (!this.current) {
        const next = this.queue.shift();
        if (next === undefined) break;
        this.current = { id: next };
      }
      const { id, before } = this.current;
      try {
        const read = await this.source.readPage(id, PAGE_MESSAGES, before);
        if (this.discarded) return false;
        // The conversation may have been re-queued or dropped while the read was out.
        if (this.current?.id === id && this.current.before === before) {
          const rank = this.nextRank++;
          if (!this.firstRank.has(id)) this.firstRank.set(id, rank);
          const held = this.byConversation.get(id) ?? new Map<string, IndexedMessage>();
          for (const [rowId, msg] of toIndexed(id, read, rank)) held.set(rowId, msg);
          this.byConversation.set(id, held);
          const oldest = read[0]?.pageKey;
          if (read.length < PAGE_MESSAGES) this.current = null;
          else if (oldest) this.current = { id, before: oldest };
          else {
            console.error(
              `[SEARCH] a full page of ${id.slice(0, 8)} carries no page key - its older messages are not searched`
            );
            this.current = null;
          }
        }
        pages++;
        messages += read.length;
        // An empty conversation still costs one unit, so a batch always ends.
        budget -= Math.max(read.length, 1);
      } catch (e) {
        failures++;
        this.failed.add(id);
        if (this.current?.id === id) this.current = null;
        budget -= 1;
        console.error(
          `[SEARCH] the local index could not read conversation ${id.slice(0, 8)}: ${String(e).slice(0, 200)}`
        );
      }
      if (budget > 0 && !this.exhausted) await yieldToMainThread();
    }
    this.log(
      `[SEARCH] local index batch: ${pages} page(s) read, ${messages} message(s), ${failures} failure(s), ${this.queue.length + (this.current ? 1 : 0)} conversation(s) left, ${this.size} message(s) held, ${Date.now() - started} ms`
    );
    return pages > 0;
  }

  /**
   * The messages holding every typed word, in the order the scan found them (a page is one rank, its
   * hits newest first), and how many there are in all among what is read. It reads what the index
   * holds now: whether more could exist is {@link exhausted}.
   */
  search(query: FoldedQuery, limit: number): { hits: IndexedMessage[]; total: number } {
    const hits: IndexedMessage[] = [];
    for (const rows of this.byConversation.values()) {
      for (const row of rows.values()) if (containsEveryToken(row.folded, query)) hits.push(row);
    }
    hits.sort((a, b) => a.rank - b.rank || b.at - a.at || a.id.localeCompare(b.id));
    return { hits: hits.slice(0, limit), total: hits.length };
  }

  /** Forgets every message and stops listening. The index answers nothing afterwards. */
  discard(): void {
    this.discarded = true;
    this.unsubscribe();
    this.byConversation.clear();
    this.pending.clear();
    this.failed.clear();
    this.queue = [];
    this.current = null;
  }

  /** Whether {@link discard} ran. */
  get isDiscarded(): boolean {
    return this.discarded;
  }
}

/** The indexable rows of `conversationId` among `rows`, by id (a row of another one is not its). */
function toIndexed(
  conversationId: string,
  rows: readonly StoredMessage[],
  rank: number
): Map<string, IndexedMessage> {
  const out = new Map<string, IndexedMessage>();
  for (const row of rows) {
    if (row.conversationId !== conversationId) continue;
    const text = indexableText(row);
    if (!text) continue;
    out.set(row.id, {
      id: row.id,
      conversationId: row.conversationId,
      senderId: row.senderId,
      at: row.timestamp,
      text,
      folded: foldForSearch(text),
      rank,
    });
  }
  return out;
}

/**
 * `owner`'s index, opened if none is: ONE per realm (`localIndexRegistry.ts`), so the search page
 * and its sections share the same decrypted copy rather than each reading the store. An index held
 * for ANOTHER account is discarded first: an account never searches another's messages, even if a
 * switch reached here without a sign-out.
 */
export function openLocalMessageIndex(
  owner: string,
  source: MessageIndexSource,
  log: (line: string) => void,
  onChanged: () => void = () => {}
): LocalMessageIndex {
  const open = openIndex(owner);
  if (open instanceof LocalMessageIndex) {
    open.setOnChanged(onChanged);
    return open;
  }
  const index = new LocalMessageIndex(source, log, onChanged);
  registerIndex(index, owner);
  return index;
}

export { discardLocalMessageIndex };
