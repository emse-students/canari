// @vitest-environment happy-dom
/**
 * THE UNDO PILL OUTLIVES ITS SCREEN, SO A MAIL NEVER DIES WITH IT: "Annuler" restores into a live
 * composer or does not run at all, and a take-back caught by the screen leaving is sent after all.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/appSound', () => ({ playErrorSoundForUserAction: vi.fn() }));

import { m } from '$lib/paraglide/messages';
import { dismissToast, toastStore } from '$lib/stores/toast.svelte';
import type { OutgoingMessage } from '$lib/mail/mailTypes';
import { createUndoSendPill } from './undoSendPill';

const MESSAGE = { suid: 's-1', subject: 'Hello' } as unknown as OutgoingMessage;

function clear() {
  for (let t = toastStore.current; t; t = toastStore.current) dismissToast(t.id);
}

function deps(cancelled: OutgoingMessage | null | 'unreadable' = MESSAGE) {
  return {
    cancelSend: vi.fn(async () => cancelled),
    restore: vi.fn(),
  };
}

beforeEach(() => {
  vi.useFakeTimers();
  clear();
});
afterEach(() => {
  clear();
  vi.useRealTimers();
});

describe('the "Envoye · Annuler" pill', () => {
  it('Annuler on a live screen takes the send back and reopens the composer with the message', async () => {
    const d = deps();
    createUndoSendPill(d).announce('slot-1');
    toastStore.current!.action!.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.cancelSend).toHaveBeenCalledWith('slot-1');
    expect(d.restore).toHaveBeenCalledWith(MESSAGE);
  });

  it('Annuler on an entry that could not be examined says so, never "too late"', async () => {
    const d = deps('unreadable');
    createUndoSendPill(d).announce('slot-1');
    const action = toastStore.current!.action!;
    dismissToast(toastStore.current!.id);
    action.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.restore).not.toHaveBeenCalled();
    expect(toastStore.current?.message).toBe(m.mail_undo_send_unreadable());
  });

  it('Annuler on a REACTION cancels it: no composer reopens, the reader is told', async () => {
    const reaction = { ...MESSAGE, reaction: { emoji: 'x', mime: 'y' } } as OutgoingMessage;
    const d = deps(reaction);
    createUndoSendPill(d).announce('slot-1');
    const action = toastStore.current!.action!;
    dismissToast(toastStore.current!.id);
    action.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.restore).not.toHaveBeenCalled();
    expect(toastStore.current?.message).toBe(m.mail_reaction_cancelled());
  });

  it('leaving the screen ends the pill: no Annuler is left to restore into a dead composer', () => {
    const d = deps();
    const pill = createUndoSendPill(d);
    pill.announce('slot-1');
    expect(toastStore.current?.action).toBeDefined();
    pill.leave();
    expect(toastStore.current).toBeNull();
    expect(d.cancelSend).not.toHaveBeenCalled();
  });

  it("leaving never ends a notice that is not the screen's own pill", () => {
    const pill = createUndoSendPill(deps());
    pill.leave();
    expect(toastStore.current).toBeNull();
  });

  it('a screen that left while the take-back was in flight says the mail waits as a draft, and opens nothing', async () => {
    let release: (m: OutgoingMessage | null) => void = () => {};
    const d = deps();
    d.cancelSend.mockImplementation(() => new Promise((r) => (release = r)));
    const pill = createUndoSendPill(d);
    pill.announce('slot-1');
    const action = toastStore.current!.action!;
    dismissToast(toastStore.current!.id);
    action.run();
    pill.leave();
    release(MESSAGE);
    await vi.advanceTimersByTimeAsync(0);
    expect(d.restore).not.toHaveBeenCalled();
    expect(toastStore.current?.message).toBe(m.mail_undo_send_kept_as_draft());
  });

  it('a send announced after the screen left shows no pill at all', () => {
    const pill = createUndoSendPill(deps());
    pill.leave();
    pill.announce('slot-1');
    expect(toastStore.current).toBeNull();
  });

  it('too late (the mail already left) says so and restores nothing', async () => {
    const d = deps(null);
    createUndoSendPill(d).announce('slot-1');
    const action = toastStore.current!.action!;
    dismissToast(toastStore.current!.id);
    action.run();
    await vi.advanceTimersByTimeAsync(0);
    expect(d.restore).not.toHaveBeenCalled();
    expect(toastStore.current?.message).toBe(m.mail_undo_send_too_late());
  });
});
