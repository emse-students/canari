import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { sealedDraftStore, type SealedWrite } from '$lib/utils/sealedDraftStore';
import { classifyMailFailure, MailError, type MailErrorKind } from './mailErrors';
import { eraseMailLocalCopy } from './mailLocalCopy';
import type { MailApi } from './mailApi';
import {
  outboxSlot,
  outboxSlotKind,
  outboxSlotSequence,
  outboxSlots,
  type OutboxSlotKind,
} from './mailOutboxSlots';
import type { MailActionOp, OutgoingMessage } from './mailTypes';

/**
 * WHAT IS OWED TO THE SCHOOL MAILBOX, KEPT ON THE DEVICE UNTIL THE SERVER HAS IT (decision 14 of
 * `docs/wiki/decisions/owner-decisions-of-2026-11-30.md`; `docs/wiki/mail-client.md` D14; offline rows 46
 * and 48). Charter principle 2: a mail written and sent is never lost to a kill or a lost network.
 *
 * EVERY SEND GOES THROUGH HERE, so there is ONE path from "Envoyer" to `SendMsg`: the message is
 * written to the outbox FIRST, sealed, then the outbox is drained in order. A send that the network
 * stopped stays owed and leaves at the next drain. A folder action (read, flag, move, trash, spam) is
 * owed the same way when the network stopped it, AND EVERY ACTION GOES THROUGH HERE WHILE ONE IS OWED
 * (`MailStore.act`): queued behind the owed ones and drained with them, so an older owed action never
 * lands after a newer one. Its replay is a SET (Zimbra's `ConvAction` puts an item in a state, it does
 * not toggle it), so applying it twice is applying it once.
 *
 * A SEND IS SENT ONCE. Each message carries its own `suid` from the composer's open (`OutgoingMessage`),
 * kept in its entry and in its key, and kept by "Reprendre" and "Renvoyer"; a replay sends the SAME
 * suid, and Zimbra answers a suid it has already sent with the first send's id instead of sending
 * again (`SendMsg.java`: the last 5 suids per mailbox, in memory - D14), and forgets a suid it refused,
 * so resending a refused one is safe. The entry is removed only when the server ANSWERED the send.
 * Before every attempt its `attempts` count is written, so a replay of an attempt whose answer was
 * never read (a kill, a connection cut mid-call) is logged as one; a failure that PROVES the request
 * did not run writes the count back.
 *
 * A REFUSAL IS AN ANSWER, NEVER RETRIED: a send Partage refused for itself (too large, quota, a
 * recipient or an upload it does not know, a fault) is HELD `refused` with its typed kind and shown to
 * the reader, who takes it back into the composer or deletes it. A send whose answer came back
 * UNREADABLE (a proxy 502/504, a 200 with no id) or failed in a way no layer typed may have left: it
 * is HELD `uncertain`, shown as such, and sent again only by the reader's "Renvoyer", under the same
 * suid. Only what says the network or the session is not there NOW ({@link mailFailureWaits}) leaves
 * an entry owed. No timer: a drain runs when the session turns ready, when the app comes back on
 * screen or back online, and after every enqueue - each an event, and the attempt is what proves the
 * network.
 *
 * QUEUED ONLY WHAT CAN BE REPLAYED (the entry's own rule): a replay needs a session, which nobody
 * re-opens unattended unless the password is remembered ("Retenir", D6). Without it the send is made
 * at once as before, and a failure keeps the composer open (its text stays sealed in
 * `mailLocalDraft.ts`). The queue also needs the device key, which seals it.
 *
 * THE OUTBOX COMES BEFORE THE COPY: a write the browser refuses for room erases the device copy of the
 * mailbox (`mailLocalCopy.ts`, a cache) and is made once more - a priority between two stores, never
 * a wait. A held mark that still cannot be written is held in memory for this document, so a refused
 * send is never sent again by the drain that refused it.
 *
 * SEALED under the device key like the remembered password, one entry per owed item, through the
 * shared sealed store; an entry that no longer opens is PARKED, counted and discardable, never dropped
 * unseen; erased by the mailbox sign-out, a closed account (D8), every Canari sign-out (whose
 * confirmation says how many sends are owed) and the account deletion; re-sealed by every device key
 * change.
 */

const store = sealedDraftStore({
  keyOf: ACCOUNT_KEY.mailOutbox,
  label: 'mail outbox entry',
  unopenable: 'park',
});

/** Why a send is held out of the drain: `refused` by Partage, or `uncertain` (it may have left). */
export interface OutboxHold {
  verdict: 'refused' | 'uncertain';
  failure: MailErrorKind;
}

/** An owed item, as sealed. `mailbox` is the canonical address it was written in: replayed there only. */
export type OutboxEntry =
  | {
      kind: 'send';
      mailbox: string;
      message: OutgoingMessage;
      /**
       * Attempts whose answer may never have been read: more than 0 at a drain means a call went out
       * and nothing proved it did not run (a kill, a connection cut mid-call).
       */
      attempts: number;
      /** Why the drain leaves it to the reader; `null` while it is owed. */
      held: OutboxHold | null;
    }
  | {
      kind: 'act';
      mailbox: string;
      op: MailActionOp;
      ids: string[];
      folderId: string | null;
      listedRole: string | null;
    };

/** What the screens show of the outbox: no body, no recipient. */
export interface OutboxItem {
  slot: string;
  kind: 'send' | 'act';
  subject: string;
  held: OutboxHold | null;
}

/** What a drain tells the screen about an item nobody is waiting on. */
export type OutboxEvent =
  | { kind: 'sent' }
  | { kind: 'send_held'; hold: OutboxHold }
  | { kind: 'act_refused'; failure: MailErrorKind }
  /** Owed actions the server answered (applied, refused or gone): the lists are read again. */
  | { kind: 'acts_settled'; count: number };

/**
 * What a press of "Envoyer" came to: `sent`; `queued` (owed, with the failure that holds it, for the
 * reader's words); `uncertain` (held: the answer could not be read, the outbox shows it).
 */
export type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'queued'; cause: MailErrorKind }
  | { kind: 'uncertain' };

/** Whether `kind` says the network or the session is not there NOW: the item stays owed. */
export function mailFailureWaits(kind: MailErrorKind): boolean {
  return (
    kind === 'transport' ||
    kind === 'not_sent' ||
    kind === 'relay_cap' ||
    kind === 'relay_unavailable' ||
    kind === 'maintenance' ||
    kind === 'session_expired' ||
    kind === 'not_signed_in' ||
    kind === 'account_unavailable'
  );
}

type Verdict = 'wait' | 'gone' | 'refused' | 'uncertain';

/**
 * What a drain does with a failure: `wait` (owed, the drain stops - the next items would meet the
 * same), `gone` (an action on an item the mailbox no longer holds: nothing is owed), `refused` (an
 * answer about THIS item), `uncertain` (a send that may have left). A failure that is about the
 * account rather than the item (a closed or ineligible account, a password to type, a TLS this build
 * cannot speak) also waits: the item is not at fault, and the session's own state says what is
 * missing. An action is a SET, so one whose answer is unreadable simply waits for the next drain.
 */
function verdictOf(kind: MailErrorKind, entry: OutboxEntry['kind']): Verdict {
  if (mailFailureWaits(kind)) return 'wait';
  switch (kind) {
    case 'try_again':
    case 'account_closed':
    case 'bad_credentials':
    case 'password_change_required':
    case 'not_eligible':
    case 'relay_not_eligible':
    case 'incompatible':
    case 'wait_lost':
      return 'wait';
    case 'answer_unreadable':
      return entry === 'send' ? 'uncertain' : 'wait';
    case 'internal':
      return entry === 'send' ? 'uncertain' : 'refused';
    case 'not_found':
      return entry === 'act' ? 'gone' : 'refused';
    default:
      return 'refused';
  }
}

/**
 * Whether a failure of `kind` PROVES the request did not run: every typed answer (a fault, a relay
 * refusal, a request never sent). A transport failure (the connection cut, maybe mid-call), an
 * unreadable answer and an untyped throw prove nothing.
 */
function provesNotRun(kind: MailErrorKind): boolean {
  return kind !== 'transport' && kind !== 'answer_unreadable' && kind !== 'internal';
}

/**
 * A refused send as "Reprendre" opens it in the composer: the SAME suid (Zimbra forgets a suid it
 * refused, so it sends it then, while a fresh one could deliver twice a message whose refusal followed
 * a send that left), and, when Zimbra no longer holds its uploads (`upload_expired`: it keeps one 15
 * minutes after its last use, D14), without the uploaded attachments - `dropped` says how many, for
 * the reader. The parts forwarded from a message already in the mailbox are not uploads: they stay.
 */
export function retakenMessage(
  kept: OutgoingMessage,
  failure: MailErrorKind
): { message: OutgoingMessage; dropped: number } {
  if (failure !== 'upload_expired' || kept.attachments.length === 0) {
    return { message: kept, dropped: 0 };
  }
  return { message: { ...kept, attachments: [] }, dropped: kept.attachments.length };
}

function isHold(raw: unknown): raw is OutboxHold {
  if (typeof raw !== 'object' || raw === null) return false;
  const h = raw as Record<string, unknown>;
  return (h.verdict === 'refused' || h.verdict === 'uncertain') && typeof h.failure === 'string';
}

function isEntry(raw: unknown): raw is OutboxEntry {
  if (typeof raw !== 'object' || raw === null) return false;
  const e = raw as Record<string, unknown>;
  if (typeof e.mailbox !== 'string') return false;
  if (e.kind === 'send') {
    const m = e.message as Record<string, unknown> | undefined;
    return (
      typeof m === 'object' &&
      m !== null &&
      typeof m.suid === 'string' &&
      typeof e.attempts === 'number' &&
      (e.held === null || isHold(e.held))
    );
  }
  return e.kind === 'act' && typeof e.op === 'string' && Array.isArray(e.ids);
}

/** What the outbox needs from its mail client. */
export interface MailOutboxDeps {
  userId: string;
  /** The device key (base64), or `null` while the Canari session is locked. */
  deviceKey(): string | null;
  api: Pick<MailApi, 'send' | 'act'>;
  /**
   * The canonical mailbox an item may be QUEUED for now: a ready session whose password is
   * remembered, or the device copy shown offline (which needs one); `null` otherwise.
   */
  queueMailbox(): string | null;
  /** The canonical mailbox of the session ready NOW (what a drain may replay), or `null`. */
  readyMailbox(): string | null;
  /** Why no session is ready (the failure that last kept it closed), for the reader's words. */
  notReadyCause(): MailErrorKind;
  storage?: Storage;
}

/** A send's outcome in a drain, for the press that is waiting on it. */
type Outcome = { kind: 'done' } | { kind: 'refused'; failure: MailError } | { kind: 'uncertain' };

/** What a sealed write of the outbox came to, the quota already handled. */
type Put = 'written' | 'erased' | 'failed';

/** What a slot holds: an entry, nothing, or an entry that will not open (parked). */
type Read = OutboxEntry | 'absent' | 'unopenable';

/** The Web Locks API, or `null` where the engine has none (one realm then - `deviceKeyGate.ts`). */
function webLocks(): LockManager | null {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks && typeof locks.request === 'function' ? locks : null;
}

let sequence = 0;

export class MailOutbox {
  /** The owed and held items, oldest first, as the screens show them. */
  items = $state<OutboxItem[]>([]);
  /** How many entries are parked: there, and no longer opening under the device key. */
  unreadable = $state(0);

  private readonly storage: Storage;
  private draining: Promise<void> | null = null;
  private again = false;
  /** Bumped by every {@link refresh}: only the latest one's reading is shown. */
  private refreshGeneration = 0;
  /** The failure that stopped the last drain (or kept it from starting), for a queued send's words. */
  private lastWait: MailErrorKind | null = null;
  /** The slots a press is waiting on: their outcome goes to it, never to the screen's toasts. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly awaited = new Set<string>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly outcomes = new Map<string, Outcome>();
  /** Holds whose sealed mark could not be written: kept out of the drain for this document's life. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly heldInMemory = new Map<string, OutboxHold>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- subscribers, never read by a template
  private readonly listeners = new Set<(event: OutboxEvent) => void>();

  constructor(private readonly deps: MailOutboxDeps) {
    this.storage = deps.storage ?? localStorage;
  }

  /** Whether an item may be queued now ({@link MailOutboxDeps.queueMailbox}). */
  canQueue(): boolean {
    return this.deps.queueMailbox() !== null && this.deps.deviceKey() !== null;
  }

  /** Whether a folder action is owed: a new one then goes behind it ({@link queueAction}). */
  owesActions(): boolean {
    return this.slots().some((slot) => outboxSlotKind(slot) === 'act');
  }

  /** Tells `listener` what a drain did to items nobody waits on; returns the unsubscribe. */
  onEvent(listener: (event: OutboxEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Sends `message`: queued first (sealed) when it can be replayed, then the outbox is drained.
   * Resolves `sent` once the server answered it, `queued` while it is owed, `uncertain` when its
   * answer could not be read (held for the reader); throws the typed refusal (the entry is then
   * removed: the composer still holds the message) or `device_storage` when it could not be kept.
   * Not queueable: sent at once.
   */
  async send(message: OutgoingMessage): Promise<SendOutcome> {
    const mailbox = this.deps.queueMailbox();
    const key = this.deps.deviceKey();
    if (!mailbox || !key) {
      Log.d(
        'MAIL-OUTBOX',
        'send not queueable (password not remembered, or key not held) - direct'
      );
      await this.deps.api.send(message);
      return { kind: 'sent' };
    }
    const slot = this.slotFor('send', message.suid);
    const entry: OutboxEntry = { kind: 'send', mailbox, message, attempts: 0, held: null };
    this.awaited.add(slot);
    try {
      const put = await this.put(slot, entry, false);
      if (put !== 'written') throw new MailError('device_storage', `outbox-${put}`);
      Log.i('MAIL-OUTBOX', 'a send is queued on this device');
      this.lastWait = null;
      await this.drain();
      const outcome = this.outcomes.get(slot);
      if (outcome?.kind === 'done') return { kind: 'sent' };
      if (outcome?.kind === 'uncertain') return { kind: 'uncertain' };
      if (outcome?.kind === 'refused') {
        store.clear(this.deps.userId, slot, this.storage);
        throw outcome.failure;
      }
      return await this.settledElsewhere(slot);
    } finally {
      this.awaited.delete(slot);
      this.outcomes.delete(slot);
      void this.refresh();
    }
  }

  /**
   * A send this document's drain did not attempt: another document's drain (behind the same Web Lock)
   * may have. Its entry says what came of it - cleared only on an answer (or by an erase, which ends
   * this composer with the session), held, or still owed.
   */
  private async settledElsewhere(slot: string): Promise<SendOutcome> {
    const found = await this.read(slot);
    if (found === 'absent') {
      Log.i('MAIL-OUTBOX', 'the send was answered by another document - sent');
      return { kind: 'sent' };
    }
    if (found !== 'unopenable' && found.kind === 'send' && found.held) {
      if (found.held.verdict === 'uncertain') return { kind: 'uncertain' };
      store.clear(this.deps.userId, slot, this.storage);
      throw new MailError(found.held.failure, 'outbox-refused-elsewhere');
    }
    const cause = this.lastWait ?? 'transport';
    Log.i('MAIL-OUTBOX', `the send stays owed (${cause}) - it leaves at the next drain`);
    return { kind: 'queued', cause };
  }

  /**
   * Owes `op` on `ids` to the mailbox: written behind everything owed. Resolves its slot; throws
   * `not_signed_in` when nothing may be queued now and `device_storage` when it could not be kept.
   * {@link settle} then drains it.
   */
  async queueAction(
    op: MailActionOp,
    ids: readonly string[],
    folderId: string | null,
    listedRole: string | null
  ): Promise<string> {
    const mailbox = this.deps.queueMailbox();
    if (!mailbox || !this.deps.deviceKey()) {
      throw new MailError('not_signed_in', 'outbox-not-queueable');
    }
    const entry: OutboxEntry = { kind: 'act', mailbox, op, ids: [...ids], folderId, listedRole };
    const slot = this.slotFor('act', crypto.randomUUID());
    const put = await this.put(slot, entry, false);
    void this.refresh();
    if (put !== 'written') {
      Log.w('MAIL-OUTBOX', `ERROR: an action (${op}) could not be owed on this device (${put})`);
      throw new MailError('device_storage', `outbox-${put}`);
    }
    Log.i('MAIL-OUTBOX', `an action (${op}) is owed on this device`);
    return slot;
  }

  /** Drains, then resolves whether `slot` was answered (`false`: still owed). */
  async settle(slot: string): Promise<boolean> {
    await this.drain();
    return this.storage.getItem(ACCOUNT_KEY.mailOutbox(this.deps.userId, slot)) === null;
  }

  /** The message of a held send, for the composer ("Reprendre"); `null` when it is gone. */
  async message(slot: string): Promise<OutgoingMessage | null> {
    const entry = await this.read(slot);
    return entry !== 'absent' && entry !== 'unopenable' && entry.kind === 'send'
      ? entry.message
      : null;
  }

  /**
   * "Renvoyer" on an uncertain send: owed again under the SAME suid (Zimbra answers one it already
   * sent with that send's id), then drained.
   */
  async resend(slot: string): Promise<void> {
    const entry = await this.read(slot);
    if (entry === 'absent' || entry === 'unopenable' || entry.kind !== 'send') return;
    Log.i('MAIL-OUTBOX', 'an uncertain send is owed again by the reader, same suid');
    this.heldInMemory.delete(slot);
    const put = await this.put(slot, { ...entry, held: null }, true);
    if (put === 'failed') throw new MailError('device_storage', 'outbox-resend');
    await this.drain();
  }

  /** Forgets one item (a held send deleted by the reader, or taken back and settled). */
  discard(slot: string): void {
    Log.d('MAIL-OUTBOX', 'an item is discarded');
    this.heldInMemory.delete(slot);
    store.clear(this.deps.userId, slot, this.storage);
    void this.refresh();
  }

  /** Forgets the parked entries (the reader's choice: they no longer open on this device). */
  async discardUnreadable(): Promise<void> {
    for (const slot of this.slots()) {
      if ((await this.read(slot)) === 'unopenable') {
        Log.w('MAIL-OUTBOX', 'a parked entry is discarded by the reader');
        store.clear(this.deps.userId, slot, this.storage);
      }
    }
    await this.refresh();
  }

  /**
   * Replays what is owed, oldest first. ONE drain at a time: a call during one joins it, and makes it
   * run once more at its end, so an item queued meanwhile is not left behind.
   */
  drain(): Promise<void> {
    if (this.draining) {
      this.again = true;
      return this.draining;
    }
    this.draining = (async () => {
      try {
        do {
          this.again = false;
          await this.underLock(() => this.drainOnce());
        } while (this.again);
      } finally {
        this.draining = null;
      }
    })();
    return this.draining;
  }

  /** Re-reads the items the screens show; a reading overtaken by a newer one is dropped. */
  async refresh(): Promise<void> {
    const generation = ++this.refreshGeneration;
    const items: OutboxItem[] = [];
    let unreadable = 0;
    for (const slot of this.slots()) {
      const entry = await this.read(slot);
      if (entry === 'absent') continue;
      if (entry === 'unopenable') {
        unreadable++;
        continue;
      }
      items.push(
        entry.kind === 'send'
          ? {
              slot,
              kind: 'send',
              subject: entry.message.subject,
              held: this.heldInMemory.get(slot) ?? entry.held,
            }
          : { slot, kind: 'act', subject: '', held: null }
      );
    }
    if (generation !== this.refreshGeneration) return;
    this.items = items;
    this.unreadable = unreadable;
  }

  /** `kind:id` behind a sequence, so the keys sort in the order the items were owed. */
  private slotFor(kind: OutboxSlotKind, id: string): string {
    const highest = this.slots().reduce((max, slot) => Math.max(max, outboxSlotSequence(slot)), 0);
    sequence = Math.max(sequence, highest) + 1;
    return outboxSlot(sequence, kind, id);
  }

  /** The slots owed by this account, oldest first. */
  private slots(): string[] {
    return outboxSlots(this.deps.userId, this.storage);
  }

  private async read(slot: string): Promise<Read> {
    const key = this.deps.deviceKey();
    if (!key) return 'absent';
    const found = await store.read(this.deps.userId, key, slot, '', this.storage);
    if (found.state !== 'kept') return found.state;
    if (!isEntry(found.value)) {
      Log.w('MAIL-OUTBOX', 'ERROR: an outbox entry is not one this build wrote - parked');
      return 'unopenable';
    }
    return found.value;
  }

  /**
   * Writes `entry` over `slot`. `mustExist`: ONLY while the slot is still there - checked in the same
   * synchronous step that starts the sealed write, which captures the erase generations, so an entry
   * erased (a sign-out) while it was being sent is never written back (`erased`). A write refused for
   * room erases the device copy and is made once more.
   */
  private async put(slot: string, entry: OutboxEntry, mustExist: boolean): Promise<Put> {
    const attempt = async (): Promise<SealedWrite | 'gone'> => {
      const key = this.deps.deviceKey();
      if (!key) return 'failed';
      if (
        mustExist &&
        this.storage.getItem(ACCOUNT_KEY.mailOutbox(this.deps.userId, slot)) === null
      ) {
        return 'gone';
      }
      return store.write(this.deps.userId, key, slot, '', entry, this.storage);
    };
    let result = await attempt();
    if (result === 'quota') {
      const freed = eraseMailLocalCopy(this.deps.userId, this.storage).length;
      Log.w(
        'MAIL-OUTBOX',
        `ERROR: no room for an outbox entry - the device copy (${freed} entries) is erased for it`
      );
      result = await attempt();
    }
    if (result === 'written') return 'written';
    if (result === 'gone' || result === 'superseded') return 'erased';
    Log.w('MAIL-OUTBOX', `ERROR: an outbox entry could not be written (${result})`);
    return 'failed';
  }

  private async underLock(run: () => Promise<void>): Promise<void> {
    const locks = webLocks();
    if (!locks) return run();
    await locks.request(`canari-mail-outbox-${this.deps.userId}`, run);
  }

  private tell(event: OutboxEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        Log.w('MAIL-OUTBOX', `ERROR: an outbox listener threw on ${event.kind}`, err);
      }
    }
  }

  /** Holds a send out of the drain, durably when it can be, in memory when it cannot. */
  private async hold(slot: string, entry: OutboxEntry & { kind: 'send' }, hold: OutboxHold) {
    const put = await this.put(slot, { ...entry, held: hold }, true);
    if (put === 'failed') {
      Log.w('MAIL-OUTBOX', `ERROR: a ${hold.verdict} send is held in memory only - not replayed`);
      this.heldInMemory.set(slot, hold);
    }
  }

  private async drainOnce(): Promise<void> {
    const mailbox = this.deps.readyMailbox();
    if (!mailbox || !this.deps.deviceKey()) {
      this.lastWait = this.deps.notReadyCause();
      Log.d('MAIL-OUTBOX', 'drain: no ready session or no device key - nothing replayed now');
      return;
    }
    const slots = this.slots();
    if (slots.length === 0) return;
    Log.d('MAIL-OUTBOX', `drain: ${slots.length} item(s) owed`);
    let settled = 0;
    for (const slot of slots) {
      const entry = await this.read(slot);
      if (entry === 'absent' || entry === 'unopenable') continue;
      if (entry.mailbox !== mailbox) {
        Log.d('MAIL-OUTBOX', 'drain: an item of another mailbox is left for it');
        continue;
      }
      if (entry.kind === 'send' && (entry.held || this.heldInMemory.has(slot))) continue;
      if (entry.kind === 'send') {
        if (entry.attempts > 0) {
          Log.w(
            'MAIL-OUTBOX',
            `a send whose earlier answer was never read (${entry.attempts} attempt(s)) is replayed under the SAME suid`
          );
        }
        // The attempt is durable BEFORE the call: a kill after it is told apart from a fresh entry.
        const marked = await this.put(slot, { ...entry, attempts: entry.attempts + 1 }, true);
        if (marked === 'erased') {
          Log.d('MAIL-OUTBOX', 'drain: the send was erased before its attempt - not sent');
          continue;
        }
        // Not written: the send still goes (same suid, so a replay is still once); only the log of
        // an unread answer is lost if this document dies now.
        if (marked === 'failed') Log.w('MAIL-OUTBOX', 'ERROR: the attempt mark was not written');
      }
      try {
        if (entry.kind === 'send') await this.deps.api.send(entry.message);
        else {
          await this.deps.api.act('conversation', entry.op, entry.ids, {
            folderId: entry.folderId ?? undefined,
            listedRole: entry.listedRole,
          });
        }
      } catch (err) {
        const failure = classifyMailFailure(err);
        const verdict = verdictOf(failure.kind, entry.kind);
        Log.w('MAIL-OUTBOX', `drain: an owed ${entry.kind} failed (${failure.kind}): ${verdict}`);
        if (verdict === 'wait') {
          this.lastWait = failure.kind;
          // An answer that proves the call did not run takes the attempt back: no false "never read".
          if (entry.kind === 'send' && provesNotRun(failure.kind)) {
            await this.put(slot, entry, true);
          }
          break;
        }
        if (entry.kind === 'act') {
          settled++;
          store.clear(this.deps.userId, slot, this.storage);
          if (verdict !== 'gone') this.tell({ kind: 'act_refused', failure: failure.kind });
          continue;
        }
        const hold: OutboxHold = {
          verdict: verdict === 'uncertain' ? 'uncertain' : 'refused',
          failure: failure.kind,
        };
        await this.hold(slot, { ...entry, attempts: entry.attempts + 1 }, hold);
        if (this.awaited.has(slot)) {
          this.outcomes.set(
            slot,
            hold.verdict === 'uncertain' ? { kind: 'uncertain' } : { kind: 'refused', failure }
          );
        } else this.tell({ kind: 'send_held', hold });
        continue;
      }
      // ANSWERED: nothing is owed any more.
      this.heldInMemory.delete(slot);
      store.clear(this.deps.userId, slot, this.storage);
      if (entry.kind === 'act') settled++;
      else if (this.awaited.has(slot)) this.outcomes.set(slot, { kind: 'done' });
      else {
        Log.i('MAIL-OUTBOX', 'an owed send left');
        this.tell({ kind: 'sent' });
      }
    }
    if (settled > 0) this.tell({ kind: 'acts_settled', count: settled });
    await this.refresh();
  }
}

/** Every `localStorage` key of `userId`'s owed items. */
export function mailOutboxKeys(userId: string, storage: Storage = localStorage): string[] {
  return store.keys(userId, storage);
}

/** Forgets every owed item of `userId` (a mailbox sign-out, a closed mailbox); wins over writes in flight. */
export function eraseMailOutbox(userId: string, storage: Storage = localStorage): string[] {
  return store.erase(userId, storage);
}

/** Re-seals the owed items of `userId` under the new device key - a step of every key change. */
export function resealMailOutbox(
  userId: string,
  oldDeviceKeyB64: string,
  newDeviceKeyB64: string,
  log: (msg: string) => void,
  storage: Storage = localStorage
): Promise<void> {
  return store.reseal(userId, oldDeviceKeyB64, newDeviceKeyB64, log, storage);
}
