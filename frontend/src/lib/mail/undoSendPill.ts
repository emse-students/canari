/**
 * The "Envoye · Annuler" pill of a mail inside its undo window, and what its "Annuler" may do.
 *
 * The send is already a durable outbox entry with a not-before time, so it leaves whatever happens
 * to the screen that announced it. The pill is a global notice that OUTLIVES that screen, while its
 * "Annuler" restores INTO the screen's composer: with the screen gone, a restore would write into a
 * dead component. So the screen's end ends the pill (the undo is forfeited, never the mail), and a
 * take-back already in flight when the screen goes has ALREADY become a device draft (the outbox
 * writes the draft before it clears the entry): the reader is told, and the draft waits.
 */
import { m } from '$lib/paraglide/messages';
import { Log } from '$lib/utils/Log';
import { dismissToast, showToast } from '$lib/stores/toast.svelte';
import { UNDO_SEND_MS } from '$lib/mail/mailOutbox.svelte';
import type { OutgoingMessage } from '$lib/mail/mailTypes';

/** What the pill needs from the screen and the outbox. */
export interface UndoSendDeps {
  /** Takes a send back out of the outbox ({@link MailOutbox.cancelSend}); `null` when too late. */
  cancelSend(slot: string): Promise<OutgoingMessage | null | 'unreadable'>;
  /** Reopens the composer with a taken-back message (the live screen only). */
  restore(message: OutgoingMessage): void;
}

/** The screen's handle on its undo pill. */
export interface UndoSendPill {
  /** Shows "Envoye · Annuler" for the send in `slot`. */
  announce(slot: string): void;
  /** The screen is going away: ends its pill and refuses any later restore. */
  leave(): void;
}

/** Creates the undo pill owner of ONE mail screen. */
export function createUndoSendPill(deps: UndoSendDeps): UndoSendPill {
  let pillId: number | null = null;
  let alive = true;

  async function takeBack(slot: string): Promise<void> {
    Log.d('MAIL-UI', 'undo send pressed');
    pillId = null;
    if (!alive) {
      Log.i('MAIL-UI', 'undo pressed after the screen left - nothing taken back, the send goes on');
      return;
    }
    const message = await deps.cancelSend(slot);
    if (message === 'unreadable') {
      showToast(m.mail_undo_send_unreadable());
      return;
    }
    if (!message) {
      showToast(m.mail_undo_send_too_late());
      return;
    }
    if (message.reaction) {
      Log.i('MAIL-UI', 'a reaction was cancelled by its undo');
      showToast(m.mail_reaction_cancelled());
      return;
    }
    if (!alive) {
      // The take-back already turned the mail into a device draft (cancelSend): nothing is lost, and
      // the reader is told where it went because no composer will open for it.
      Log.i('MAIL-UI', 'the screen left while a send was taken back - it waits as a draft');
      showToast(m.mail_undo_send_kept_as_draft());
      return;
    }
    deps.restore(message);
  }

  return {
    announce(slot) {
      if (!alive) {
        Log.i('MAIL-UI', 'a send announced after the screen left - no pill, the send goes on');
        return;
      }
      pillId = showToast(m.mail_sent_undoable(), 'info', {
        durationMs: UNDO_SEND_MS,
        action: { label: m.common_undo_label(), run: () => void takeBack(slot) },
      });
    },
    leave() {
      alive = false;
      if (pillId === null) return;
      Log.d('MAIL-UI', 'the screen is leaving - its undo pill is ended, the send goes on');
      dismissToast(pillId);
      pillId = null;
    },
  };
}
