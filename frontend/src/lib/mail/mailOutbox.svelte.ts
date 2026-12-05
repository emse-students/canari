import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { sealedDraftStore } from '$lib/utils/sealedDraftStore';
import { classifyMailFailure, MailError, type MailErrorKind } from './mailErrors';
import type { MailApi } from './mailApi';
import type { MailActionOp, OutgoingMessage } from './mailTypes';

/**
 * WHAT IS OWED TO THE SCHOOL MAILBOX, KEPT ON THE DEVICE UNTIL THE SERVER HAS IT (decision 14 of
 * `docs/wiki/decisions/owner-decisions-of-2026-11-30.md`; `docs/wiki/mail-client.md` D14; offline rows 46
 * and 48). Charter principle 2: a mail written and sent is never lost to a kill or a lost network.
 *
 * EVERY SEND GOES THROUGH HERE, so there is ONE path from "Envoyer" to `SendMsg`: the message is
 * written to the outbox FIRST, sealed, then the outbox is drained in order. A send that the network
 * stopped stays owed and leaves at the next drain; a folder action (read, flag, move, trash, spam) the
 * network stopped is owed the same way, and its replay is a SET (Zimbra's `ConvAction` puts an item in
 * a state, it does not toggle it), so applying it twice is applying it once.
 *
 * A SEND IS SENT ONCE. Each message carries its own `suid` from the composer's open (`OutgoingMessage`),
 * kept in its entry and in its key; a replay sends the SAME suid, and Zimbra answers a suid it has
 * already sent with the first send's id instead of sending again. The entry is removed only when the
 * server ANSWERED the send; before every attempt its `attempts` count is written, so a replay of an
 * attempt whose answer was never read (a kill, a connection cut mid-call) is logged as one. In one
 * document a drain runs at a time (one promise), and across documents behind ONE Web Lock per account.
 *
 * A REFUSAL IS AN ANSWER, NEVER RETRIED: a send Partage refused for itself (too large, quota, a
 * recipient or an upload it does not know, a fault) is kept, marked refused with its typed kind, and
 * shown to the reader, who takes it back into the composer or deletes it. Only what says the network
 * or the session is not there NOW ({@link mailFailureWaits}) leaves an entry owed. No timer: a drain
 * runs when the session turns ready, when the app comes back on screen or back online, and after
 * every enqueue - each an event, and the attempt is what proves the network.
 *
 * QUEUED ONLY WHAT CAN BE REPLAYED (the entry's own rule): a replay needs a session, which nobody
 * re-opens unattended unless the password is remembered ("Retenir", D6). Without it the send is made
 * at once as before, and a failure keeps the composer open (its text stays sealed in
 * `mailLocalDraft.ts`). The queue also needs the device key, which seals it.
 *
 * SEALED under the device key like the remembered password, one entry per owed item, through the
 * shared sealed store; erased by the mailbox sign-out, a closed account (D8), every Canari sign-out and
 * the account deletion; re-sealed by every device key change.
 */

const store = sealedDraftStore({ keyOf: ACCOUNT_KEY.mailOutbox, label: 'mail outbox entry' });

/** An owed item, as sealed. `mailbox` is the canonical address it was written in: replayed there only. */
export type OutboxEntry =
  | {
      kind: 'send';
      mailbox: string;
      message: OutgoingMessage;
      /** Attempts started: more than 0 at a drain means an earlier answer was never read. */
      attempts: number;
      /** The kind Partage refused it with: kept for the reader, never sent again by itself. */
      refused: MailErrorKind | null;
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
  refused: MailErrorKind | null;
}

/** What a drain tells the screen about an item nobody is waiting on. */
export type OutboxEvent =
  | { kind: 'sent' }
  | { kind: 'send_refused'; failure: MailErrorKind }
  | { kind: 'act_refused'; failure: MailErrorKind }
  | { kind: 'acts_applied'; count: number };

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

/**
 * What a drain does with a failure: `wait` (owed, the drain stops - the next items would meet the
 * same), `gone` (an action on an item the mailbox no longer holds: nothing is owed), `refused` (an
 * answer about THIS item). A failure that is about the account rather than the item (a closed or
 * ineligible account, a password to type, a TLS this build cannot speak) also waits: the item is not
 * at fault, and the session's own state says what is missing.
 */
function verdictOf(kind: MailErrorKind, entry: OutboxEntry['kind']): 'wait' | 'gone' | 'refused' {
  if (mailFailureWaits(kind)) return 'wait';
  switch (kind) {
    case 'account_closed':
    case 'bad_credentials':
    case 'password_change_required':
    case 'not_eligible':
    case 'relay_not_eligible':
    case 'incompatible':
    case 'wait_lost':
      return 'wait';
    case 'not_found':
      return entry === 'act' ? 'gone' : 'refused';
    default:
      return 'refused';
  }
}

function isEntry(raw: unknown): raw is OutboxEntry {
  if (typeof raw !== 'object' || raw === null) return false;
  const e = raw as Record<string, unknown>;
  if (typeof e.mailbox !== 'string') return false;
  if (e.kind === 'send') {
    const m = e.message as Record<string, unknown> | undefined;
    return typeof m === 'object' && m !== null && typeof m.suid === 'string';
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
  storage?: Storage;
}

/** A send's outcome in a drain, for the press that is waiting on it. */
type Outcome = { kind: 'done' } | { kind: 'refused'; failure: MailError };

/** The Web Locks API, or `null` where the engine has none (one realm then - `deviceKeyGate.ts`). */
function webLocks(): LockManager | null {
  const locks = typeof navigator !== 'undefined' ? navigator.locks : undefined;
  return locks && typeof locks.request === 'function' ? locks : null;
}

let sequence = 0;

export class MailOutbox {
  /** The owed items, oldest first, as the screens show them (refreshed after every change). */
  items = $state<OutboxItem[]>([]);

  private readonly storage: Storage;
  private draining: Promise<void> | null = null;
  private again = false;
  /** The slots a press is waiting on: their outcome goes to it, never to the screen's toasts. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly awaited = new Set<string>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly outcomes = new Map<string, Outcome>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- subscribers, never read by a template
  private readonly listeners = new Set<(event: OutboxEvent) => void>();

  constructor(private readonly deps: MailOutboxDeps) {
    this.storage = deps.storage ?? localStorage;
  }

  /** Whether an item may be queued now ({@link MailOutboxDeps.queueMailbox}). */
  canQueue(): boolean {
    return this.deps.queueMailbox() !== null && this.deps.deviceKey() !== null;
  }

  /** Tells `listener` what a drain did to items nobody waits on; returns the unsubscribe. */
  onEvent(listener: (event: OutboxEvent) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /**
   * Sends `message`: queued first (sealed) when it can be replayed, then the outbox is drained.
   * Resolves `sent` once the server answered it, `queued` while it is owed; throws the typed refusal
   * (the entry is then removed: the composer still holds the message). Not queueable: sent at once.
   */
  async send(message: OutgoingMessage): Promise<'sent' | 'queued'> {
    const mailbox = this.deps.queueMailbox();
    const key = this.deps.deviceKey();
    if (!mailbox || !key) {
      Log.d(
        'MAIL-OUTBOX',
        'send not queueable (password not remembered, or key not held) - direct'
      );
      await this.deps.api.send(message);
      return 'sent';
    }
    const slot = this.slotFor('send', message.suid);
    const entry: OutboxEntry = { kind: 'send', mailbox, message, attempts: 0, refused: null };
    this.awaited.add(slot);
    try {
      if (!(await store.save(this.deps.userId, key, slot, '', entry, this.storage))) {
        throw new MailError('internal', 'outbox-not-written');
      }
      Log.i('MAIL-OUTBOX', 'a send is queued on this device');
      await this.drain();
      const outcome = this.outcomes.get(slot);
      if (outcome?.kind === 'done') return 'sent';
      if (outcome?.kind === 'refused') {
        store.clear(this.deps.userId, slot, this.storage);
        throw outcome.failure;
      }
      Log.i('MAIL-OUTBOX', 'the send stays owed - it leaves at the next drain');
      return 'queued';
    } finally {
      this.awaited.delete(slot);
      this.outcomes.delete(slot);
      void this.refresh();
    }
  }

  /**
   * Owes `op` on `ids` to the mailbox (the network stopped it, or the mailbox is shown offline).
   * Resolves whether it was queued (`false`: nothing may be queued now, or the write was refused).
   */
  async queueAction(
    op: MailActionOp,
    ids: readonly string[],
    folderId: string | null,
    listedRole: string | null
  ): Promise<boolean> {
    const mailbox = this.deps.queueMailbox();
    const key = this.deps.deviceKey();
    if (!mailbox || !key) return false;
    const entry: OutboxEntry = { kind: 'act', mailbox, op, ids: [...ids], folderId, listedRole };
    const written = await store.save(
      this.deps.userId,
      key,
      this.slotFor('act', crypto.randomUUID()),
      '',
      entry,
      this.storage
    );
    Log.i('MAIL-OUTBOX', `an action (${op}) is ${written ? 'owed' : 'NOT written'} on this device`);
    void this.refresh();
    return written;
  }

  /** The message of a refused send, for the composer ("Reprendre"); `null` when it is gone. */
  async message(slot: string): Promise<OutgoingMessage | null> {
    const entry = await this.read(slot);
    return entry?.kind === 'send' ? entry.message : null;
  }

  /** Forgets one item (a refused send deleted by the reader, or taken back and settled). */
  discard(slot: string): void {
    Log.d('MAIL-OUTBOX', 'an item is discarded');
    store.clear(this.deps.userId, slot, this.storage);
    void this.refresh();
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

  /** Re-reads the items the screens show. */
  async refresh(): Promise<void> {
    const items: OutboxItem[] = [];
    for (const slot of this.slots()) {
      const entry = await this.read(slot);
      if (!entry) continue;
      items.push(
        entry.kind === 'send'
          ? { slot, kind: 'send', subject: entry.message.subject, refused: entry.refused }
          : { slot, kind: 'act', subject: '', refused: null }
      );
    }
    this.items = items;
  }

  /** `kind:id` behind a sequence, so the keys sort in the order the items were owed. */
  private slotFor(kind: 'send' | 'act', id: string): string {
    const highest = this.slots().reduce(
      (max, slot) => Math.max(max, Number(slot.split(':')[0])),
      0
    );
    sequence = Math.max(sequence, highest) + 1;
    return `${String(sequence).padStart(12, '0')}:${kind}:${id}`;
  }

  /** The slots owed by this account, oldest first. */
  private slots(): string[] {
    const prefix = ACCOUNT_KEY.mailOutbox(this.deps.userId, '');
    return store
      .keys(this.deps.userId, this.storage)
      .map((key) => key.slice(prefix.length))
      .sort();
  }

  private async read(slot: string): Promise<OutboxEntry | null> {
    const key = this.deps.deviceKey();
    if (!key) return null;
    const raw = await store.load(this.deps.userId, key, slot, '', this.storage);
    if (raw === null) return null;
    if (!isEntry(raw)) {
      Log.w('MAIL-OUTBOX', 'ERROR: an outbox entry is not one this build wrote - removed');
      store.clear(this.deps.userId, slot, this.storage);
      return null;
    }
    return raw;
  }

  /**
   * Writes `entry` back over `slot` ONLY while the slot is still there - checked in the same
   * synchronous step that starts the sealed write, which captures the erase generations: an entry
   * erased (a sign-out) while it was being sent is never written back. Resolves whether it was.
   */
  private rewrite(slot: string, entry: OutboxEntry): Promise<boolean> {
    const key = this.deps.deviceKey();
    if (!key || this.storage.getItem(ACCOUNT_KEY.mailOutbox(this.deps.userId, slot)) === null) {
      return Promise.resolve(false);
    }
    return store.save(this.deps.userId, key, slot, '', entry, this.storage);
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

  private async drainOnce(): Promise<void> {
    const mailbox = this.deps.readyMailbox();
    if (!mailbox || !this.deps.deviceKey()) {
      Log.d('MAIL-OUTBOX', 'drain: no ready session or no device key - nothing replayed now');
      return;
    }
    const slots = this.slots();
    if (slots.length === 0) return;
    Log.d('MAIL-OUTBOX', `drain: ${slots.length} item(s) owed`);
    let applied = 0;
    for (const slot of slots) {
      const entry = await this.read(slot);
      if (!entry) continue;
      if (entry.mailbox !== mailbox) {
        Log.d('MAIL-OUTBOX', 'drain: an item of another mailbox is left for it');
        continue;
      }
      if (entry.kind === 'send' && entry.refused) continue;
      if (entry.kind === 'send') {
        if (entry.attempts > 0) {
          Log.w(
            'MAIL-OUTBOX',
            `a send whose earlier answer was never read (${entry.attempts} attempt(s)) is replayed under the SAME suid`
          );
        }
        // The attempt is durable BEFORE the call: a kill after it is told apart from a fresh entry.
        if (!(await this.rewrite(slot, { ...entry, attempts: entry.attempts + 1 }))) {
          Log.d('MAIL-OUTBOX', 'drain: the send was erased before its attempt - not sent');
          continue;
        }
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
        if (verdict === 'wait') break;
        if (verdict === 'gone') {
          store.clear(this.deps.userId, slot, this.storage);
          continue;
        }
        if (entry.kind === 'act') {
          store.clear(this.deps.userId, slot, this.storage);
          this.tell({ kind: 'act_refused', failure: failure.kind });
          continue;
        }
        await this.rewrite(slot, { ...entry, attempts: entry.attempts + 1, refused: failure.kind });
        if (this.awaited.has(slot)) this.outcomes.set(slot, { kind: 'refused', failure });
        else this.tell({ kind: 'send_refused', failure: failure.kind });
        continue;
      }
      // ANSWERED: nothing is owed any more.
      store.clear(this.deps.userId, slot, this.storage);
      if (entry.kind === 'act') applied++;
      else if (this.awaited.has(slot)) this.outcomes.set(slot, { kind: 'done' });
      else {
        Log.i('MAIL-OUTBOX', 'an owed send left');
        this.tell({ kind: 'sent' });
      }
    }
    if (applied > 0) this.tell({ kind: 'acts_applied', count: applied });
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
