/**
 * AUTOSAVE OF THE MAIL BEING WRITTEN (owner, 2026-12-16): after a pause in typing the composer's
 * message is saved to the server's Drafts folder, REPLACING the same draft each time.
 *
 * - Idempotence comes from the draft id the server returned (`SaveDraft` with an id replaces), never
 *   from the clock: the timer only decides WHEN to look, a content fingerprint decides WHETHER to save.
 * - One save in flight at a time; a change during a save schedules exactly one follow-up, which reads
 *   the LATEST content when it runs.
 * - A failed save is reported through `onState` and logged; it is not retried on a timer: the next
 *   change (or the return of the network, `notify`) tries again.
 */
import { classifyMailFailure } from './mailErrors';
import type { OutgoingMessage } from './mailTypes';
import { Log } from '$lib/utils/Log';

/**
 * The pause in typing after which a draft is saved. Four seconds: long enough that a sentence being
 * typed is not saved mid-word (each save is a mailbox request), short enough that an app kill or a
 * dead battery loses at most a few lines.
 */
export const MAIL_DRAFT_AUTOSAVE_IDLE_MS = 4000;

export type DraftAutosaveState = 'saved' | 'failed' | 'blocked' | null;

interface DraftAutosaveDeps {
  /** The message as it would be saved now, or null while nothing is written. */
  snapshot: () => OutgoingMessage | null;
  /** Saves (replaces, when the message carries a draft id) and returns the draft id. */
  save: (message: OutgoingMessage) => Promise<string>;
  /**
   * What the attachments of a message are, as the READER sees them (upload ids, kept parts), never as
   * Zimbra numbers them: the part ids change on every save, so a fingerprint over them would see a change
   * after each save and save again for ever.
   */
  attachedKey: () => string;
  /** The draft id the server answered (the next save carries it); awaited, so a close waits for it. */
  onSaved: (draftId: string, saved: OutgoingMessage) => void | Promise<void>;
  /** The line the composer shows: the last save's outcome. */
  onState: (state: DraftAutosaveState) => void;
  /** False while the mailbox is known unreachable: no attempt is made. */
  reachable: () => boolean;
  /**
   * Runs on a message about to be saved, inside the in-flight slot: returns the message to save instead
   * (its attachments rebuilt), or null when it cannot be saved soundly (state `blocked`, nothing saved).
   */
  prepare?: (message: OutgoingMessage) => Promise<OutgoingMessage | null>;
  idleMs?: number;
}

/**
 * What makes two messages the same draft: every field but the id the server gave it and the attachments,
 * which are the reader-level `attachedKey` (no Zimbra part id enters it).
 */
function draftFingerprint(message: OutgoingMessage, attachedKey: string): string {
  const { draftId: _draftId, attachments: _a, forwardedParts: _f, ...content } = message;
  return JSON.stringify([content, attachedKey]);
}

export class DraftAutosave {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private inFlight: Promise<void> | null = null;
  private followUp = false;
  private stopped = false;
  private lastSaved: string | null = null;

  constructor(private readonly deps: DraftAutosaveDeps) {}

  /** The content changed (or the mailbox came back): arms the idle timer, restarting a running one. */
  notify(): void {
    if (this.stopped) return;
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.flush();
    }, this.deps.idleMs ?? MAIL_DRAFT_AUTOSAVE_IDLE_MS);
  }

  /** Drops the pending timer and the pending follow-up (a close or a send is about to act). */
  cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    this.followUp = false;
  }

  /** Cancels for good: nothing is saved again (the server holds the message, or the composer is gone). */
  stop(): void {
    this.stopped = true;
    this.cancel();
  }

  /** Resolves when no save is running; a close or a send waits here so it never overlaps one. */
  async whenIdle(): Promise<void> {
    while (this.inFlight) await this.inFlight;
  }

  /** Whether the server already holds exactly this content (an autosave carried it). */
  isSaved(message: OutgoingMessage): boolean {
    return (
      this.lastSaved !== null &&
      this.lastSaved === draftFingerprint(message, this.deps.attachedKey())
    );
  }

  private async flush(): Promise<void> {
    if (this.stopped) return;
    if (this.inFlight) {
      Log.d('MAIL-DRAFT', 'autosave: a save is running, one follow-up is owed');
      this.followUp = true;
      return;
    }
    this.inFlight = this.attempt();
    try {
      await this.inFlight;
    } finally {
      this.inFlight = null;
    }
    if (this.followUp && !this.stopped) {
      this.followUp = false;
      await this.flush();
    }
  }

  /** One look at the message and, when it changed, one save; never throws (a failure is the state). */
  private async attempt(): Promise<void> {
    try {
      const message = this.deps.snapshot();
      if (!message) return;
      const fingerprint = draftFingerprint(message, this.deps.attachedKey());
      if (fingerprint === this.lastSaved) {
        Log.d('MAIL-DRAFT', 'autosave: nothing changed since the last save');
        return;
      }
      if (!this.deps.reachable()) {
        Log.d('MAIL-DRAFT', 'autosave: mailbox unreachable, no attempt (the next change retries)');
        return;
      }
      const toSave = this.deps.prepare ? await this.deps.prepare(message) : message;
      if (!toSave) {
        Log.w('MAIL-DRAFT', 'autosave: skipped, the message cannot be saved soundly');
        this.deps.onState('blocked');
        return;
      }
      Log.d('MAIL-DRAFT', `autosave: saving (draft id ${message.draftId ?? 'none yet'})`);
      const id = await this.deps.save(toSave);
      await this.deps.onSaved(id, toSave);
      this.lastSaved = fingerprint;
      this.deps.onState('saved');
    } catch (err) {
      const kind = classifyMailFailure(err).kind;
      Log.w('MAIL-DRAFT', `autosave: the draft was not saved (${kind})`);
      this.deps.onState('failed');
    }
  }
}
