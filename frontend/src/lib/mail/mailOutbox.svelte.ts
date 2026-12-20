import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { sealedDraftStore, type SealedWrite } from '$lib/utils/sealedDraftStore';
import { classifyMailFailure, MailError, type MailErrorKind } from './mailErrors';
import { readSentReactions, recordSentReaction } from './mailSentReactions';
import { eraseMailLocalCopy } from './mailLocalCopy';
import { takenBackDraftOf, takenBackSlot, type MailDraftStore } from './mailLocalDraft';
import type { MailApi } from './mailApi';
import {
  outboxSlot,
  outboxSlotKind,
  outboxSlotSequence,
  outboxSlots,
  type OutboxSlotKind,
} from './mailOutboxSlots';
import type { MailActionOp, OutgoingMessage } from './mailTypes';
import type { ActionTarget } from './zimbraRequests';

/**
 * WHAT IS OWED TO THE SCHOOL MAILBOX, KEPT ON THE DEVICE UNTIL THE SERVER HAS IT (decision 14 of
 * `docs/wiki/decisions/owner-decisions-of-2026-11-30.md`; `docs/wiki/mail-client.md` D16; offline rows 46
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
 * again (`SendMsg.java`: the last 5 suids per mailbox, in memory - D16), and forgets a suid it refused,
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
 * suid. An action refused, or whose answer is unreadable, is held the same way and shown with
 * "Supprimer" (and "Réessayer" when uncertain). Only what says the network or the session is not there
 * NOW ({@link mailFailureWaits}) leaves an entry owed and stops the drain; the server asking for one
 * request again (`try_again`) holds that item alone. THE ORDER IS PER CONVERSATION: an item held or
 * waiting keeps behind it only the later entries on the same conversation, so one item the server
 * keeps refusing can never stand in front of the others. No timer: a drain runs when the session turns ready, when the app comes back on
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

/**
 * Why an item is held out of the drain, for the reader to decide: `refused` by Partage, or
 * `uncertain` (the answer could not be read: a send may have left, an action may have applied).
 */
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
      /**
       * UNDO WINDOW: the epoch milliseconds before which the drain leaves this send alone, so the
       * reader's "Annuler" can still take it back ({@link MailOutbox.cancelSend}). Absent: owed now.
       * Durable like everything else here - a kill or a background during the window leaves the
       * entry, and the first drain after `notBefore` sends it, once, under its own suid.
       */
      notBefore?: number;
    }
  | {
      kind: 'act';
      mailbox: string;
      op: MailActionOp;
      ids: string[];
      folderId: string | null;
      listedRole: string | null;
      /**
       * What `ids` name: absent (every entry written before the undo) is conversations; `message` is
       * an undo moving exactly the messages an earlier move took.
       */
      target?: ActionTarget;
      /** Why the drain leaves it to the reader; `null` while it is owed. */
      held: OutboxHold | null;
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
  /**
   * The server ANSWERED a send, whoever waited on it (a direct send, a drain, one held back for the
   * undo): the message it answers, so an open thread reads its conversation again.
   */
  | { kind: 'send_answered'; origin: string | null }
  | { kind: 'send_held'; hold: OutboxHold }
  | { kind: 'act_held'; hold: OutboxHold }
  /** Owed actions settled (applied, gone, held or discarded): the lists are read again. */
  | { kind: 'acts_settled'; count: number };

/**
 * What a press of "Envoyer" came to: `sent`; `queued` (owed, with the failure that holds it, for the
 * `uncertain` (held: the answer could not be read, the outbox shows it); `undoable` (written with a
 * not-before time: it leaves after `notBefore` unless {@link MailOutbox.cancelSend} takes it back);
 * `duplicate` (a reaction with the same `suid` is already queued or in flight, or was already
 * answered by the mailbox - `already` says which: nothing was added).
 */
export type SendOutcome =
  | { kind: 'sent' }
  | { kind: 'undoable'; slot: string; notBefore: number }
  | { kind: 'queued'; cause: MailErrorKind }
  | { kind: 'uncertain' }
  | { kind: 'duplicate'; already: 'sent' | 'queued' };

/** How long "Envoyé · Annuler" can take a send back, in milliseconds (owner, 2026-12-10). */
export const UNDO_SEND_MS = 5000;

/** Whether `kind` says the network or the session is not there NOW: the item stays owed. */
export function mailFailureWaits(kind: MailErrorKind): boolean {
  return (
    kind === 'transport' ||
    kind === 'cancelled' ||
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
 * What a drain does with a failure: `wait` (owed), `gone` (an action on an item the mailbox no longer
 * holds: nothing is owed), `refused` (an answer about THIS item), `uncertain` (it may have been
 * carried out). A failure that is about the account rather than the item (a closed or ineligible
 * account, a password to type, a TLS this build cannot speak) also waits: the item is not at fault,
 * and the session's own state says what is missing. Refused and uncertain items are HELD for the
 * reader, sends and actions alike - so no item the server keeps refusing can stay in the way.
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
      return 'uncertain';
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
  return (
    kind !== 'transport' &&
    kind !== 'cancelled' &&
    kind !== 'answer_unreadable' &&
    kind !== 'internal'
  );
}

/**
 * Whether a wait is about THIS item only (the server asked for this request again), not about the
 * network or the session: the drain then goes on with the items that do not touch it.
 */
function waitIsTheItems(kind: MailErrorKind): boolean {
  return kind === 'try_again';
}

/**
 * What an entry touches, for the per-item order: a send only itself, an action its conversations, or its messages (`msg:<id>`,
 * keyed apart from the conversations).
 * Two entries that share nothing do not wait for each other.
 */
function touched(entry: OutboxEntry): string[] {
  if (entry.kind === 'send') return [`send:${entry.message.suid}`];
  const prefix = entry.target === 'message' ? 'msg' : 'conv';
  return entry.ids.map((id) => `${prefix}:${id}`);
}

/**
 * A refused send as "Reprendre" opens it in the composer.
 *
 * THE SAME SUID: a refusal is an answer that the send did not happen, and Zimbra forgets a suid it
 * refused (`clearPendingSend`), so the same suid sends it. One message then keeps ONE identity across
 * every attempt: were a failure ever classified "refused" when it was not, Zimbra's suid memory would
 * still answer "already sent" instead of delivering a second copy - which a fresh suid would.
 *
 * WITHOUT ITS UPLOADS when Zimbra no longer holds them (`upload_expired`: it keeps one 15 minutes
 * after its last use, D16). The fault names ONE upload (the first it missed), and the uploads of one
 * message were made and last used together, so they age together: all of them are dropped, never a
 * guess at which one survived - `dropped` says how many, for the reader. The parts forwarded from a
 * message already in the mailbox are not uploads: they stay.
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
      (e.notBefore === undefined || typeof e.notBefore === 'number') &&
      (e.held === null || isHold(e.held))
    );
  }
  return (
    e.kind === 'act' &&
    typeof e.op === 'string' &&
    Array.isArray(e.ids) &&
    (e.target === undefined || e.target === 'message' || e.target === 'conversation') &&
    (e.held === null || isHold(e.held))
  );
}

/** What the outbox needs from its mail client. */
export interface MailOutboxDeps {
  userId: string;
  /** The device key (base64), or `null` while the Canari session is locked. */
  deviceKey(): string | null;
  api: Pick<MailApi, 'send' | 'act'>;
  /**
   * The kept mails of a mailbox (`mailLocalDraft.ts`): where a send taken back is turned into a
   * draft, so a take-back never deletes the mail.
   */
  drafts(mailbox: string): MailDraftStore;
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
  /** The clock the undo window is read against (epoch ms); tests pass their own. */
  now?: () => number;
}

/** A send's outcome in a drain, for the press that is waiting on it. */
type Outcome = { kind: 'done' } | { kind: 'refused'; failure: MailError } | { kind: 'uncertain' };

/** What a sealed write of the outbox came to, the quota already handled. */
type Put = 'written' | 'erased' | 'failed';

/** What a slot holds: an entry, nothing, or an entry that will not open (parked). */
/**
 * What a slot holds. `unreadable` is its own state: the entry could not be EXAMINED now (no device key
 * held), which says nothing about whether it is there - never "gone", so never "sent".
 */
type Read = OutboxEntry | 'absent' | 'unopenable' | 'unreadable';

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
  /**
   * Holds whose sealed mark could not be written (the storage refuses every write): kept out of the
   * drain for this document's life. The last resort, and said at ERROR: another tab or a reload does
   * not see it and replays the item - a refused one is refused again (a refusal is the server's
   * verdict on the request, not a moment), an uncertain send goes under its suid.
   */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly heldInMemory = new Map<string, OutboxHold>();
  /** The sealed text of each entry the last refresh found unopenable: discarded only if unchanged. */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly unopenableSeen = new Map<string, string>();
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- subscribers, never read by a template
  private readonly listeners = new Set<(event: OutboxEvent) => void>();
  /** The pending wake-up for the earliest undo window still open; re-armed by every drain. */
  private wakeTimer: ReturnType<typeof setTimeout> | null = null;
  private wakeAt = Infinity;

  constructor(private readonly deps: MailOutboxDeps) {
    this.storage = deps.storage ?? localStorage;
    this.sentReactions = readSentReactions(deps.userId, this.storage);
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
  async send(
    message: OutgoingMessage,
    options: { undoWindowMs?: number } = {}
  ): Promise<SendOutcome> {
    if (!message.reaction) return this.sendOnce(message, options);
    // A reaction is idempotent per (target, emoji) while it is in flight or queued (its suid names that
    // pair): a double tap adds nothing. The memory set closes the gap before the entry is written.
    const suid = message.suid;
    // NEVER TWICE: the mailbox already answered this reaction (the ledger is the durable fact, read
    // before anything is written - a reopened mail, a new session, a tap on an old pill all land here).
    if (this.reactionSent(suid)) {
      Log.i('MAIL-OUTBOX', 'a reaction the mailbox already answered - the repeat is dropped');
      return { kind: 'duplicate', already: 'sent' };
    }
    const queued = this.slots().some(
      (slot) => outboxSlotKind(slot) === 'send' && slot.split(':').slice(2).join(':') === suid
    );
    if (queued || this.reactionsInFlight.has(suid)) {
      Log.i('MAIL-OUTBOX', 'a reaction already queued or in flight - the repeat is dropped');
      return { kind: 'duplicate', already: 'queued' };
    }
    this.reactionsInFlight.add(suid);
    try {
      return await this.sendOnce(message, options);
    } finally {
      this.reactionsInFlight.delete(suid);
    }
  }

  /** The reactions the mailbox answered, by `suid`: what `mailSentReactions.ts` keeps on the device. */
  private sentReactions = $state<string[]>([]);

  /** Whether the mailbox already answered the reaction named by `suid` (reactive: the pickers read it). */
  reactionSent(suid: string): boolean {
    // The state makes a template re-run; the STORAGE decides, so another tab's answer is seen too.
    return (
      this.sentReactions.includes(suid) ||
      readSentReactions(this.deps.userId, this.storage).includes(suid)
    );
  }

  /** Writes the reaction `message` carries to the ledger: its send was ANSWERED. No-op for a mail. */
  private recordAnswered(message: OutgoingMessage): void {
    if (!message.reaction) return;
    this.sentReactions = recordSentReaction(this.deps.userId, message.suid, this.storage);
  }

  /** The reaction `suid`s whose send is between the call and the written entry (see {@link send}). */
  // eslint-disable-next-line svelte/prefer-svelte-reactivity -- bookkeeping, never read by a template
  private readonly reactionsInFlight = new Set<string>();

  private async sendOnce(
    message: OutgoingMessage,
    options: { undoWindowMs?: number }
  ): Promise<SendOutcome> {
    const mailbox = this.deps.queueMailbox();
    const key = this.deps.deviceKey();
    if (!mailbox || !key) {
      Log.d(
        'MAIL-OUTBOX',
        'send not queueable (password not remembered, or key not held) - direct'
      );
      // Direct path (nothing can be queued: no remembered password or no device key, so there is no sealed
      // place to write an intent in). A kill between the answer and the ledger write can let a second tap send
      // again; Zimbra's suid memory is the only net (documented in mail-reactions.md).
      await this.deps.api.send(message);
      this.recordAnswered(message);
      this.tellAnswered(message);
      return { kind: 'sent' };
    }
    const slot = this.slotFor('send', message.suid);
    const undoMs = options.undoWindowMs ?? 0;
    const notBefore = undoMs > 0 ? this.now() + undoMs : undefined;
    const entry: OutboxEntry = {
      kind: 'send',
      mailbox,
      message,
      attempts: 0,
      held: null,
      ...(notBefore !== undefined ? { notBefore } : {}),
    };
    this.awaited.add(slot);
    try {
      const put = await this.put(slot, entry, false);
      if (put !== 'written') throw new MailError('device_storage', `outbox-${put}`);
      Log.i('MAIL-OUTBOX', 'a send is queued on this device');
      this.lastWait = null;
      if (notBefore !== undefined) {
        // UNDO WINDOW: nothing is attempted now. The entry is durable, so the send leaves at the first
        // drain after `notBefore` whatever happens to this document; the wake-up is only the nudge.
        Log.i('MAIL-OUTBOX', `the send is held back ${undoMs} ms for an undo (written, durable)`);
        this.armWake(notBefore);
        return { kind: 'undoable', slot, notBefore };
      }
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
    if (found === 'unreadable') {
      // The entry could not be examined: it is NOT known to be gone, so the composer is not told "sent".
      Log.w('MAIL-OUTBOX', 'the send could not be examined (no device key) - it stays owed');
      return { kind: 'queued', cause: this.lastWait ?? 'transport' };
    }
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
   * "Annuler" on a send still inside its undo window: turns it into a DEVICE DRAFT and removes it
   * from the outbox, returning its message for the composer (content and attachments), or `null`
   * when it is TOO LATE (the window is over, an attempt was made, or another document already sent
   * or held it) or the draft could not be written (the send then stays queued). `'unreadable'` is its own
   * answer: the entry could not be examined now, so it is neither too late nor taken back. A take-back never
   * deletes the mail: the draft exists before the entry goes, so a screen that is gone, a throw or
   * a kill after this leaves it waiting as a draft of its composer's slot.
   *
   * Runs behind the same lock as the drain, and decides on the entry's durable state alone: the entry
   * is either still there with no attempt (taken back, so it never leaves) or it is not (it left, or
   * is leaving), so a send is never both cancelled and sent, never neither.
   */
  async cancelSend(slot: string): Promise<OutgoingMessage | null | 'unreadable'> {
    Log.d('MAIL-OUTBOX', 'cancelSend: asked to take a send back');
    return this.underLockValue(async () => {
      const entry = await this.read(slot);
      if (entry === 'unreadable') {
        // Not "too late": the entry could not be examined now (no device key, the cipher down), so nothing
        // is known of it. The send stays queued and the member is told it could not be checked.
        Log.w(
          'MAIL-OUTBOX',
          'cancelSend: the entry could not be examined now - the send stays queued'
        );
        return 'unreadable' as const;
      }
      if (entry === 'absent' || entry === 'unopenable' || entry.kind !== 'send') {
        Log.i('MAIL-OUTBOX', 'cancelSend: too late - the entry is gone');
        return null;
      }
      if (entry.held || entry.attempts > 0 || entry.notBefore === undefined) {
        Log.i('MAIL-OUTBOX', 'cancelSend: too late - an attempt was made or the entry is held');
        return null;
      }
      if (!this.windowOpen(entry.notBefore)) {
        Log.i('MAIL-OUTBOX', 'cancelSend: too late - the undo window is over');
        return null;
      }
      if (entry.message.reaction) {
        // A reaction has no composer to reopen: taking it back is cancelling it, nothing is kept.
        store.clear(this.deps.userId, slot, this.storage);
        Log.i('MAIL-OUTBOX', 'cancelSend: a reaction was cancelled before it left');
        void this.refresh();
        return entry.message;
      }
      // THE CONTENT MOVES FROM "TO SEND" TO "DRAFT" IN THIS ORDER: the device draft is written FIRST
      // and the entry cleared only once it is, so no kill and no failure leaves the mail in neither
      // place. A kill between the two leaves both: the mail still goes out once, and a draft of it
      // waits - a duplicate to delete, never a loss.
      const kept = await this.deps
        .drafts(entry.mailbox)
        .save(takenBackSlot(entry.message), takenBackDraftOf(entry.message));
      if (!kept) {
        Log.w(
          'MAIL-OUTBOX',
          'ERROR: cancelSend: the draft could not be written - the send stays queued, not taken back'
        );
        return null;
      }
      store.clear(this.deps.userId, slot, this.storage);
      Log.i('MAIL-OUTBOX', 'cancelSend: the send was taken back into a draft before it left');
      void this.refresh();
      return entry.message;
    });
  }

  private now(): number {
    return (this.deps.now ?? Date.now)();
  }

  /**
   * Whether a send's undo window is still open. A `notBefore` further away than the window itself
   * can only come from a clock that jumped BACKWARDS after the write: that send is DUE, never held
   * for an hour by a wrong clock (the undo it forfeits is the lesser loss).
   */
  private windowOpen(notBefore: number | undefined): boolean {
    if (notBefore === undefined) return false;
    const left = notBefore - this.now();
    if (left > UNDO_SEND_MS) {
      Log.w(
        'MAIL-OUTBOX',
        `a send's not-before is ${left} ms away (clock went back) - treated as due`
      );
      return false;
    }
    return left > 0;
  }

  /**
   * Wakes the drain at `at` (the end of an undo window) - the earliest one wins. A NUDGE, not the
   * mechanism: the entry is durable and every drain trigger (session ready, app back on screen,
   * back online) sends what is due, so a timer that never fires (a backgrounded app) loses nothing.
   */
  private armWake(at: number): void {
    if (at >= this.wakeAt && this.wakeTimer !== null) return;
    if (this.wakeTimer !== null) clearTimeout(this.wakeTimer);
    this.wakeAt = at;
    this.wakeTimer = setTimeout(
      () => {
        this.wakeTimer = null;
        this.wakeAt = Infinity;
        Log.d('MAIL-OUTBOX', 'an undo window ended - draining');
        void this.drain();
      },
      Math.max(0, at - this.now()) + 1
    );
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
    listedRole: string | null,
    target: ActionTarget = 'conversation'
  ): Promise<string> {
    const mailbox = this.deps.queueMailbox();
    if (!mailbox || !this.deps.deviceKey()) {
      throw new MailError('not_signed_in', 'outbox-not-queueable');
    }
    const entry: OutboxEntry = {
      kind: 'act',
      mailbox,
      op,
      ids: [...ids],
      folderId,
      listedRole,
      ...(target === 'message' ? { target } : {}),
      held: null,
    };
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

  /**
   * Takes an owed ACTION back before it is sent: `true` when its slot was still there and is now gone,
   * `false` when it was already replayed (or never an action, or is held). Decided from durable state
   * UNDER THE DRAIN'S OWN LOCK, so a drain cannot be sending it while it is cancelled: the two
   * outcomes are exclusive, never both and never neither.
   */
  async cancelAction(slot: string): Promise<boolean> {
    Log.d('MAIL-OUTBOX', 'an owed action is being cancelled');
    if (outboxSlotKind(slot) !== 'act') return false;
    let cancelled = false;
    await this.underLock(async () => {
      const entry = await this.read(slot);
      if (
        entry === 'absent' ||
        entry === 'unopenable' ||
        entry === 'unreadable' ||
        entry.kind !== 'act' ||
        entry.held
      ) {
        Log.d(
          'MAIL-OUTBOX',
          'the action is no longer owed (replayed, held or gone): not cancelled'
        );
        return;
      }
      store.clear(this.deps.userId, slot, this.storage);
      cancelled = true;
    });
    if (cancelled) {
      Log.i('MAIL-OUTBOX', 'an owed action is cancelled by its undo - nothing was sent');
      void this.refresh();
    }
    return cancelled;
  }

  /** Drains, then resolves whether `slot` was answered (`false`: still owed). */
  async settle(slot: string): Promise<boolean> {
    await this.drain();
    return this.storage.getItem(ACCOUNT_KEY.mailOutbox(this.deps.userId, slot)) === null;
  }

  /** The message of a held send, for the composer ("Reprendre"); `null` when it is gone. */
  async message(slot: string): Promise<OutgoingMessage | null> {
    const entry = await this.read(slot);
    return entry !== 'absent' &&
      entry !== 'unopenable' &&
      entry !== 'unreadable' &&
      entry.kind === 'send'
      ? entry.message
      : null;
  }

  /**
   * "Renvoyer" / "Réessayer" on a held item: owed again, then drained - a send under the SAME suid
   * (Zimbra answers one it already sent with that send's id), an action as the SET it is.
   */
  async resend(slot: string): Promise<void> {
    const entry = await this.read(slot);
    if (entry === 'absent' || entry === 'unopenable' || entry === 'unreadable') return;
    Log.i('MAIL-OUTBOX', `a held ${entry.kind} is owed again by the reader`);
    this.heldInMemory.delete(slot);
    const put = await this.put(slot, { ...entry, held: null }, true);
    if (put === 'failed') throw new MailError('device_storage', 'outbox-resend');
    await this.drain();
  }

  /**
   * Forgets one item (a held send or action deleted by the reader, or a send taken back and settled).
   * An action dropped this way was applied to the list ahead of the server: the list is read again.
   */
  discard(slot: string): void {
    Log.d('MAIL-OUTBOX', 'an item is discarded');
    this.heldInMemory.delete(slot);
    store.clear(this.deps.userId, slot, this.storage);
    if (outboxSlotKind(slot) === 'act') this.tell({ kind: 'acts_settled', count: 1 });
    void this.refresh();
  }

  /**
   * Forgets the parked entries (the reader's choice: they no longer open on this device). Each is
   * read AGAIN under the key held now, and dropped only if it still does not open AND its sealed text
   * is the one the screen counted: an entry another tab re-sealed under a new key since is not one
   * this tab may call unreadable.
   */
  async discardUnreadable(): Promise<void> {
    for (const slot of this.slots()) {
      const seen = this.unopenableSeen.get(slot);
      if (seen === undefined) continue;
      const now = this.storage.getItem(ACCOUNT_KEY.mailOutbox(this.deps.userId, slot));
      if (now !== seen || (await this.read(slot)) !== 'unopenable') {
        Log.d('MAIL-OUTBOX', 'a parked entry changed or opens now - kept');
        continue;
      }
      Log.w('MAIL-OUTBOX', 'a parked entry is discarded by the reader');
      store.clear(this.deps.userId, slot, this.storage);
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
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local, never read by a template
    const unopenable = new Map<string, string>();
    for (const slot of this.slots()) {
      const raw = this.storage.getItem(ACCOUNT_KEY.mailOutbox(this.deps.userId, slot));
      const entry = await this.read(slot);
      if (entry === 'absent' || entry === 'unreadable') continue;
      if (entry === 'unopenable') {
        if (raw !== null) unopenable.set(slot, raw);
        continue;
      }
      if (entry.kind === 'send' && this.windowOpen(entry.notBefore)) {
        // Inside its undo window the send is the reader's own notice, not an owed item to show.
        continue;
      }
      items.push({
        slot,
        kind: entry.kind,
        subject: entry.kind === 'send' ? entry.message.subject : '',
        held: this.heldInMemory.get(slot) ?? entry.held,
      });
    }
    if (generation !== this.refreshGeneration) return;
    this.items = items;
    this.unopenableSeen.clear();
    for (const [slot, raw] of unopenable) this.unopenableSeen.set(slot, raw);
    this.unreadable = unopenable.size;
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
    if (!key) return 'unreadable';
    const found = await store.read(this.deps.userId, key, slot, '', this.storage);
    if (found.state === 'unreadable') return 'unreadable';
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
    await this.underLockValue(run);
  }

  private async underLockValue<T>(run: () => Promise<T>): Promise<T> {
    const locks = webLocks();
    if (!locks) return run();
    return locks.request(`canari-mail-outbox-${this.deps.userId}`, run);
  }

  /** A send the server answered: the thread it belongs to is told (`send_answered`). */
  private tellAnswered(message: OutgoingMessage): void {
    const origin = message.origin?.messageId ?? null;
    Log.d('MAIL-OUTBOX', `a send was answered (${origin ? 'an answer or forward' : 'new mail'})`);
    this.tell({ kind: 'send_answered', origin });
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

  /** Holds an item out of the drain, durably when it can be, in memory when it cannot. */
  private async hold(slot: string, entry: OutboxEntry, hold: OutboxHold) {
    const put = await this.put(slot, { ...entry, held: hold }, true);
    if (put === 'failed') {
      Log.w(
        'MAIL-OUTBOX',
        `ERROR: a ${hold.verdict} ${entry.kind} is held in memory only - another tab or a reload replays it`
      );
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
    // THE ORDER IS PER ITEM: what an earlier entry still holds (held, or told to wait by the server)
    // keeps every later entry on the same conversation behind it, and nothing else.
    // eslint-disable-next-line svelte/prefer-svelte-reactivity -- a local, never read by a template
    const blocked = new Set<string>();
    const isBlocked = (entry: OutboxEntry) => touched(entry).some((key) => blocked.has(key));
    const block = (entry: OutboxEntry) => touched(entry).forEach((key) => blocked.add(key));
    for (const slot of slots) {
      const entry = await this.read(slot);
      if (entry === 'absent' || entry === 'unopenable' || entry === 'unreadable') continue;
      if (entry.mailbox !== mailbox) {
        Log.d('MAIL-OUTBOX', 'drain: an item of another mailbox is left for it');
        continue;
      }
      if (entry.held || this.heldInMemory.has(slot)) {
        block(entry);
        continue;
      }
      if (isBlocked(entry)) {
        Log.d(
          'MAIL-OUTBOX',
          `drain: an owed ${entry.kind} waits behind an earlier one on its item`
        );
        block(entry);
        continue;
      }
      if (
        entry.kind === 'send' &&
        entry.notBefore !== undefined &&
        this.windowOpen(entry.notBefore)
      ) {
        Log.d('MAIL-OUTBOX', 'drain: a send is inside its undo window - left for its end');
        this.armWake(entry.notBefore);
        continue;
      }
      if (
        entry.kind === 'send' &&
        entry.message.reaction &&
        this.reactionSent(entry.message.suid)
      ) {
        // The mailbox answered this reaction (a kill came between its answer and the removal of the
        // entry): it is never sent again. The entry is only the leftover.
        Log.w(
          'MAIL-OUTBOX',
          'drain: a reaction already answered is owed again - dropped, not sent'
        );
        this.heldInMemory.delete(slot);
        store.clear(this.deps.userId, slot, this.storage);
        continue;
      }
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
          await this.deps.api.act(entry.target ?? 'conversation', entry.op, entry.ids, {
            folderId: entry.folderId ?? undefined,
            listedRole: entry.listedRole,
          });
        }
      } catch (err) {
        const failure = classifyMailFailure(err);
        const verdict = verdictOf(failure.kind, entry.kind);
        // Our own cancel is not a failure: the item stays owed and goes again.
        const drainLine = `drain: an owed ${entry.kind} ${
          failure.kind === 'cancelled' ? 'was cancelled by this device' : `failed (${failure.kind})`
        }: ${verdict}`;
        if (failure.kind === 'cancelled') Log.i('MAIL-OUTBOX', drainLine);
        else Log.w('MAIL-OUTBOX', drainLine);
        if (verdict === 'wait') {
          this.lastWait = failure.kind;
          // An answer that proves the call did not run takes the attempt back: no false "never read".
          if (entry.kind === 'send' && provesNotRun(failure.kind)) {
            await this.put(slot, entry, true);
          }
          // The server asked for THIS request again: the items that do not touch it go on. The
          // network or the session gone: every later item would meet the same, the drain stops.
          if (waitIsTheItems(failure.kind)) {
            block(entry);
            continue;
          }
          break;
        }
        if (verdict === 'gone') {
          settled++;
          store.clear(this.deps.userId, slot, this.storage);
          continue;
        }
        const hold: OutboxHold = {
          verdict: verdict === 'uncertain' ? 'uncertain' : 'refused',
          failure: failure.kind,
        };
        block(entry);
        if (entry.kind === 'act') {
          settled++;
          await this.hold(slot, entry, hold);
          this.tell({ kind: 'act_held', hold });
          continue;
        }
        await this.hold(slot, { ...entry, attempts: entry.attempts + 1 }, hold);
        if (this.awaited.has(slot)) {
          this.outcomes.set(
            slot,
            hold.verdict === 'uncertain' ? { kind: 'uncertain' } : { kind: 'refused', failure }
          );
        } else this.tell({ kind: 'send_held', hold });
        continue;
      }
      // ANSWERED: nothing is owed any more. A reaction is written to the ledger BEFORE its entry goes,
      // so a kill between the two leaves both and the guard above drops the entry, never sends it again.
      if (entry.kind === 'send') this.recordAnswered(entry.message);
      this.heldInMemory.delete(slot);
      store.clear(this.deps.userId, slot, this.storage);
      if (entry.kind === 'send') this.tellAnswered(entry.message);
      if (entry.kind === 'act') settled++;
      else if (this.awaited.has(slot)) this.outcomes.set(slot, { kind: 'done' });
      else if (entry.notBefore !== undefined) {
        // The reader was told "Envoye" when it was written: its leaving is not news.
        Log.i('MAIL-OUTBOX', 'a send held back for an undo left');
      } else {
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
