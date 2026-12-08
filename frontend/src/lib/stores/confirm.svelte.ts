import { m } from '$lib/paraglide/messages';

/**
 * Global imperative confirmation dialog store.
 *
 * Usage: `const ok = await showConfirm('Supprimer ?')` - resolves true if the
 * user clicks the confirm button, false if they cancel or close the dialog.
 * ConfirmDialog in +layout.svelte renders and handles the promise.
 */

export interface ConfirmOptions {
  /** Label for the confirm button (default: "Confirmer"). */
  confirmLabel?: string;
  /** Label for the cancel button (default: "Annuler"). */
  cancelLabel?: string;
  /** When true, renders the confirm button in red (destructive action). */
  danger?: boolean;
  /**
   * When set, the dialog also asks the user to TYPE this exact text, and confirming is
   * impossible until it matches (trimmed on both sides, otherwise exact).
   *
   * For actions that destroy something irreversibly, where "are you sure?" is answered by
   * reflex. Typing the name of what is about to go is the only part of a confirmation that
   * cannot be clicked through without reading it.
   */
  requireText?: string;
}

/**
 * How a confirmation ended, as a TYPE: `replaced` is a dialog another one overwrote before the
 * person could answer it - never a "no", so a caller that counts refusals must tell it apart.
 */
export type ConfirmAnswer = 'confirmed' | 'cancelled' | 'replaced';

interface PendingConfirm extends Required<Omit<ConfirmOptions, 'requireText'>> {
  message: string;
  /** `null` when no typed confirmation is required - see {@link ConfirmOptions.requireText}. */
  requireText: string | null;
  resolve: (answer: ConfirmAnswer) => void;
}

let _pending = $state<PendingConfirm | null>(null);

/** Reactive accessor for the ConfirmDialog component. */
export const confirmStore = {
  get pending(): PendingConfirm | null {
    return _pending;
  },
};

/**
 * Show a confirmation dialog and await the user's response.
 * Returns `true` if confirmed, `false` if cancelled or dismissed.
 */
export function showConfirm(message: string, opts: ConfirmOptions = {}): Promise<boolean> {
  return showConfirmAnswer(message, opts).then((answer) => answer === 'confirmed');
}

/** Like {@link showConfirm}, but says HOW it ended: confirmed, cancelled, or replaced unseen. */
export function showConfirmAnswer(
  message: string,
  opts: ConfirmOptions = {}
): Promise<ConfirmAnswer> {
  return new Promise((resolve) => {
    // ONE SLOT, SO THE OUTGOING DIALOG IS ANSWERED RATHER THAN DROPPED. Opening a second
    // confirmation used to overwrite the first one's record without resolving it: the dialog
    // vanished from the screen and its promise never settled, so whatever was awaiting it waited
    // for the rest of the process. That is not a theoretical shape - `startPushService` awaits one
    // before it may ask the OS for the notification permission, and a hung await there would leave
    // a device with no push and nothing said about it. The replaced dialog resolves as `false`,
    // which is what a user who never saw it decided.
    if (_pending) {
      console.warn(
        '[confirm] a pending dialog was replaced before it was answered - resolving it as cancelled'
      );
      _pending.resolve('replaced');
    }
    _pending = {
      message,
      confirmLabel: opts.confirmLabel ?? m.common_confirm_button(),
      cancelLabel: opts.cancelLabel ?? m.common_cancel_button(),
      danger: opts.danger ?? false,
      requireText: opts.requireText ?? null,
      resolve,
    };
  });
}

/** Called by ConfirmDialog to resolve the pending promise and clear state. */
export function resolveConfirm(confirmed: boolean): void {
  _pending?.resolve(confirmed ? 'confirmed' : 'cancelled');
  _pending = null;
}
