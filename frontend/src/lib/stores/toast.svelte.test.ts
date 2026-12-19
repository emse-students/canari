// @vitest-environment happy-dom
/**
 * ONE SMALL PILL AT A TIME (owner, 2026-12-10): a new notice replaces the one showing, a notice
 * stays ~1.5 s, an error ~5 s, and a pinned error until its action. Every duration is read off fake
 * timers - never a wall clock.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/appSound', () => ({ playErrorSoundForUserAction: vi.fn() }));

import {
  dismissToast,
  dismissToastByReader,
  ERROR_MS,
  noticeMotionMs,
  noticeStayMs,
  NOTICE_MAX_MS,
  pauseToast,
  resumeToast,
  NOTICE_MS,
  showErrors,
  showToast,
  showUndoToast,
  toastStore,
  UNDO_TOAST_MS,
} from './toast.svelte';

function clear() {
  // Ending a held pill shows the notice queued behind it, so go on until nothing is up.
  for (let t = toastStore.current; t; t = toastStore.current) dismissToast(t.id);
}

beforeEach(() => {
  vi.useFakeTimers();
  clear();
});
afterEach(() => {
  clear();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('one pill at a time', () => {
  it('a new notice replaces the old one - no stack', () => {
    showToast('first', 'info');
    showToast('second', 'info');
    expect(toastStore.toasts.map((t) => t.message)).toEqual(['second']);
  });

  it("the replaced notice's timer does not close its successor", () => {
    showToast('first', 'info');
    vi.advanceTimersByTime(NOTICE_MS - 100);
    showToast('second', 'info');
    vi.advanceTimersByTime(200);
    expect(toastStore.current?.message).toBe('second');
    vi.advanceTimersByTime(NOTICE_MS);
    expect(toastStore.current).toBeNull();
  });

  it('an error replaces a notice and the reverse', () => {
    showToast('saved', 'info');
    showToast('broken');
    expect(toastStore.current?.type).toBe('error');
    showToast('saved again', 'info');
    expect(toastStore.current?.type).toBe('info');
    expect(toastStore.toasts).toHaveLength(1);
  });
});

describe('durations', () => {
  it('a notice goes after about a second and a half', () => {
    showToast('saved', 'info');
    vi.advanceTimersByTime(NOTICE_MS - 1);
    expect(toastStore.current).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(toastStore.current).toBeNull();
  });

  it('an error stays longer than a notice, and goes after ERROR_MS', () => {
    expect(ERROR_MS).toBeGreaterThan(NOTICE_MS);
    showToast('broken');
    vi.advanceTimersByTime(NOTICE_MS + 1000);
    expect(toastStore.current?.message).toBe('broken');
    vi.advanceTimersByTime(ERROR_MS);
    expect(toastStore.current).toBeNull();
  });

  it('an explicit duration overrides the default', () => {
    showToast('long', 'error', { durationMs: 12_000 });
    vi.advanceTimersByTime(11_999);
    expect(toastStore.current).not.toBeNull();
    vi.advanceTimersByTime(1);
    expect(toastStore.current).toBeNull();
  });

  it('a notice carrying an action stays as long as an undo is offered', () => {
    const undo = vi.fn();
    showUndoToast('done', undo);
    vi.advanceTimersByTime(UNDO_TOAST_MS - 1);
    expect(toastStore.current?.action).toBeDefined();
    vi.advanceTimersByTime(1);
    expect(toastStore.current).toBeNull();
    expect(undo).not.toHaveBeenCalled();
  });
});

describe('several errors of one gesture', () => {
  it('are said as ONE pill carrying every sentence - a pill each would keep only the last', () => {
    showErrors(['First lost.', 'Second lost.']);
    expect(toastStore.current).toMatchObject({
      type: 'error',
      message: 'First lost. Second lost.',
    });
    expect(toastStore.toasts).toHaveLength(1);
  });

  it('say nothing when there is nothing to say', () => {
    expect(showErrors([])).toBeNull();
    expect(toastStore.current).toBeNull();
  });
});

describe('a pill carrying an action is held for its stay', () => {
  it('a notice that arrives meanwhile waits behind it and shows when it ends', () => {
    showUndoToast('sent', vi.fn());
    expect(showToast('saved', 'info')).toBeNull();
    expect(toastStore.current?.message).toBe('sent');
    vi.advanceTimersByTime(UNDO_TOAST_MS);
    expect(toastStore.current?.message).toBe('saved');
    vi.advanceTimersByTime(NOTICE_MS);
    expect(toastStore.current).toBeNull();
  });

  it('an error outranks a queued notice, and a later notice cannot push it out', () => {
    showUndoToast('sent', vi.fn());
    showToast('saved', 'info');
    showToast('it failed', 'error');
    showToast('and again', 'info');
    vi.advanceTimersByTime(UNDO_TOAST_MS);
    expect(toastStore.current).toMatchObject({ message: 'it failed', type: 'error' });
  });

  it('what the action itself says shows after the action closes its pill', () => {
    showUndoToast('sent', vi.fn());
    const id = toastStore.current!.id;
    dismissToast(id);
    showToast('too late', 'info');
    expect(toastStore.current?.message).toBe('too late');
  });

  it('a NEW pill carrying an action replaces the held one: the latest undo wins', () => {
    showUndoToast('first', vi.fn());
    showUndoToast('second', vi.fn());
    expect(toastStore.current?.message).toBe('second');
    dismissToast(toastStore.current!.id);
    expect(toastStore.current).toBeNull();
  });

  it('a pinned error still replaces a held pill', () => {
    showUndoToast('sent', vi.fn());
    showToast('broken', 'error', { pinned: true, action: { label: 'Reload', run: vi.fn() } });
    expect(toastStore.current?.message).toBe('broken');
  });

  it('showToast returns the id of the pill it draws, so its owner can end it', () => {
    const id = showToast('hello', 'info');
    expect(id).toBe(toastStore.current?.id);
  });
});

describe('an error with one action', () => {
  it('persists past a notice duration and keeps its action', () => {
    const run = vi.fn();
    showToast('could not send', 'error', { action: { label: 'Retry', run } });
    vi.advanceTimersByTime(ERROR_MS - 1);
    expect(toastStore.current?.action?.label).toBe('Retry');
    expect(toastStore.current?.type).toBe('error');
  });

  it('a pinned error is ended by nothing but its own action', () => {
    showToast('page ended', 'error', {
      pinned: true,
      action: { label: 'Reload', run: vi.fn() },
    });
    vi.advanceTimersByTime(10 * ERROR_MS);
    expect(toastStore.current?.message).toBe('page ended');
    // A notice that arrives meanwhile is dropped (and logged), never shown over it.
    showToast('saved', 'info');
    expect(toastStore.current?.message).toBe('page ended');
  });

  it('a pinned error without an action cannot lock the screen: it times out as a plain error', () => {
    showToast('odd', 'error', { pinned: true });
    expect(toastStore.current?.pinned).toBe(false);
    vi.advanceTimersByTime(ERROR_MS);
    expect(toastStore.current).toBeNull();
  });
});

describe('onDismiss', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => {
    clear();
    vi.useRealTimers();
  });

  it('runs when the reader taps the pill away, once, and never on a timeout', () => {
    const onDismiss = vi.fn();
    showToast('a', 'error', { onDismiss });
    vi.advanceTimersByTime(ERROR_MS);
    expect(toastStore.current).toBeNull();
    expect(onDismiss).not.toHaveBeenCalled();
    showToast('b', 'error', { onDismiss });
    dismissToastByReader(toastStore.current!.id);
    dismissToastByReader(99999);
    expect(onDismiss).toHaveBeenCalledOnce();
    expect(toastStore.current).toBeNull();
  });
});

describe('reduced motion', () => {
  it('keeps the entrance and exit duration normally', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: false }));
    expect(noticeMotionMs(150)).toBe(150);
  });

  it('is 0 when the reader asks for reduced motion', () => {
    vi.stubGlobal('matchMedia', (q: string) => ({ matches: q.includes('reduce') }));
    expect(noticeMotionMs(150)).toBe(0);
  });
});

describe('the stay follows the text (owner, 2026-12-17: 1.5 s was too short to read)', () => {
  const LONG = Array.from({ length: 20 }, (_, i) => `mot${i}`).join(' ');

  it('a short notice stays at least the floor, a long one longer, never past the ceiling', () => {
    expect(NOTICE_MS).toBeGreaterThanOrEqual(3000);
    expect(noticeStayMs('Enregistre', NOTICE_MS)).toBe(NOTICE_MS);
    expect(noticeStayMs(LONG, NOTICE_MS)).toBeGreaterThan(NOTICE_MS);
    expect(noticeStayMs(LONG.repeat(20), NOTICE_MS)).toBe(NOTICE_MAX_MS);
  });

  it('a long notice is still up where a short one has gone', () => {
    showToast(LONG, 'info');
    vi.advanceTimersByTime(NOTICE_MS + 1);
    expect(toastStore.current?.message).toBe(LONG);
    vi.advanceTimersByTime(noticeStayMs(LONG, NOTICE_MS));
    expect(toastStore.current).toBeNull();
  });

  it('stops counting while the pointer is over the pill, and resumes after', () => {
    const id = showToast('Enregistre', 'info')!;
    vi.advanceTimersByTime(NOTICE_MS - 500);
    pauseToast(id);
    vi.advanceTimersByTime(60_000);
    expect(toastStore.current?.id).toBe(id);
    resumeToast(id);
    vi.advanceTimersByTime(999);
    expect(toastStore.current?.id).toBe(id);
    vi.advanceTimersByTime(2);
    expect(toastStore.current).toBeNull();
  });
});
