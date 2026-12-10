// @vitest-environment happy-dom
/**
 * A media body cut while the app is off screen is the suspension's, not the media service's
 * (1.9.2 log, 2026-12-09: a 4 MB download cut at a network handover with the app hidden, filed as
 * "the media service got no answer" eight times). Classified at the throw, said at info.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { isSuspendedFailure } from './suspensionEpoch';
import {
  logMediaFailure,
  MediaUnreachableError,
  mediaFailureCause,
  readMediaBody,
} from './mediaErrors';

function foregroundEdge(foreground: boolean): void {
  (window as unknown as Record<string, unknown>).__canariForeground = foreground;
  window.dispatchEvent(new CustomEvent('canari:foreground', { detail: { foreground } }));
}

afterEach(() => {
  foregroundEdge(true);
  vi.restoreAllMocks();
});

describe('a media body cut across the suspension', () => {
  it('is typed unreachable AND marked suspended, and is said at info', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await readMediaBody(() => Promise.resolve(1)); // installs the suspension listener
    let cut!: (e: unknown) => void;
    const body = readMediaBody(() => new Promise<number>((_, reject) => (cut = reject)));
    foregroundEdge(false);
    cut(new TypeError('network error'));
    const err = await body.catch((e: unknown) => e);

    expect(err).toBeInstanceOf(MediaUnreachableError);
    expect(isSuspendedFailure(err)).toBe(true);
    logMediaFailure('ConversationMediaPanel.download', mediaFailureCause(err), 'm-1', err);
    expect(warn).not.toHaveBeenCalled();
    expect(info.mock.calls.some((c) => String(c[0]).includes('suspension'))).toBe(true);
  });

  it("control: a cut on screen with no edge stays the media service's warning", async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = await readMediaBody(() => Promise.reject(new TypeError('network error'))).catch(
      (e: unknown) => e
    );
    expect(isSuspendedFailure(err)).toBe(false);
    logMediaFailure('PostMedia', mediaFailureCause(err), 'm-1', err);
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe('only a transport cut is marked as the suspension cut', () => {
  it('keeps the warning for an integrity error thrown while the app is off screen', async () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await readMediaBody(() => Promise.resolve(1)); // installs the suspension listener
    let fail!: (e: unknown) => void;
    const body = readMediaBody(() => new Promise<number>((_, reject) => (fail = reject)));
    foregroundEdge(false);
    fail(new Error('integrity check failed'));
    const err = await body.catch((e: unknown) => e);

    expect(isSuspendedFailure(err)).toBe(false);
    logMediaFailure('PostMedia', mediaFailureCause(err), 'm-1', err);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(info.mock.calls.some((c) => String(c[0]).includes('suspension'))).toBe(false);
  });
});
