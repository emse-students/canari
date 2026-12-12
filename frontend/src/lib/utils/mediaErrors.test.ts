import { TransportFailureError } from './transportFailure';
import { describe, it, expect, vi } from 'vitest';
import { SegmentedMediaError } from '$lib/mediaSegmented';
import {
  readMediaBody,
  MediaDecryptError,
  MediaDownloadError,
  MediaNotFoundError,
  MediaPurgedError,
  MediaUnreachableError,
  MEDIA_PURGED_MESSAGE,
  isMediaPurgedError,
  isRetryableMediaFailure,
  logMediaFailure,
  mediaFailureCause,
  resolveMediaCredential,
} from './mediaErrors';

describe('logMediaFailure - one line, at the level its cause deserves', () => {
  // Production 1.5.1: a range that got no answer printed `media not shown (unreachable)` at error,
  // with a stack, beside a second line from the stream itself.
  it('says a media the server did not answer for at warn, with what is owed, and no stack', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const err = new MediaUnreachableError(new TypeError('Failed to fetch'));
    logMediaFailure('PostMedia', 'unreachable', 'm-1', err);

    expect(error).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain('Retry draws it again');
    expect(typeof warn.mock.calls[0][2]).toBe('string');
    error.mockRestore();
    warn.mockRestore();
  });

  it('reports a failed fetch ONCE however many waiters receive its rejection', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const debug = vi.spyOn(console, 'debug').mockImplementation(() => undefined);

    const shared = new MediaUnreachableError(new TypeError('network error'));
    for (let waiter = 0; waiter < 8; waiter++) {
      logMediaFailure('ConversationMediaPanel.download', 'unreachable', 'm-1', shared);
    }
    expect(warn).toHaveBeenCalledTimes(1);
    expect(debug).toHaveBeenCalledTimes(7);

    // A NEW failed fetch is a new rejection: it is reported.
    logMediaFailure(
      'PostMedia',
      'unreachable',
      'm-1',
      new MediaUnreachableError(new TypeError('x'))
    );
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
    debug.mockRestore();
  });

  it('control: a corrupt media still accuses', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);

    logMediaFailure('PostMedia', 'corrupt', 'm-1', new Error('tag'));

    expect(error).toHaveBeenCalledTimes(1);
    error.mockRestore();
  });
});

describe('mediaFailureCause - one cause per type, never per message', () => {
  it.each([
    [new MediaUnreachableError(new TypeError('Failed to fetch')), 'unreachable', true],
    [new MediaPurgedError(), 'expired', false],
    [new MediaNotFoundError(), 'not-found', false],
    [new MediaDecryptError(new DOMException('', 'OperationError')), 'corrupt', true],
    [new MediaDownloadError(503), 'other', true],
    // The streaming reader throws these raw: a segment whose tag fails, a blob cut short.
    [new SegmentedMediaError('segment-auth', 'segment 3', 3), 'corrupt', true],
    [new SegmentedMediaError('length', 'segment 19 short', 19), 'corrupt', true],
    // ...but a format a NEWER client wrote is not damage.
    [new SegmentedMediaError('encoding', 'proto-9'), 'other', true],
    [new SegmentedMediaError('version', 'v2'), 'other', true],
  ] as const)('%s -> %s', (err, cause, retryable) => {
    expect(mediaFailureCause(err)).toBe(cause);
    expect(isRetryableMediaFailure(cause)).toBe(retryable);
  });

  it('reads no prose: a look-alike message is "other"', () => {
    expect(mediaFailureCause(new Error('Media not found (404)'))).toBe('other');
    expect(mediaFailureCause(new TypeError('Failed to fetch'))).toBe('other');
    expect(mediaFailureCause(undefined)).toBe('other');
  });

  it('carries the status as a field', () => {
    expect(new MediaDownloadError(502).status).toBe(502);
  });
});

describe('media error classification', () => {
  it('recognises the purged error', () => {
    expect(isMediaPurgedError(new MediaPurgedError())).toBe(true);
  });

  it('is an Error, so an unaware catch still logs something useful', () => {
    const err = new MediaPurgedError();
    expect(err).toBeInstanceOf(Error);
    expect(err.name).toBe('MediaPurgedError');
    expect(err.message).toBe(MEDIA_PURGED_MESSAGE);
  });

  it('does NOT classify an ordinary download failure as purged', () => {
    expect(isMediaPurgedError(new Error('Media download failed: 500 Internal Server Error'))).toBe(
      false
    );
    expect(isMediaPurgedError(new Error('Failed to fetch'))).toBe(false);
  });

  it('does not accept a look-alike message - the type is the contract, not the prose', () => {
    expect(isMediaPurgedError(new Error(MEDIA_PURGED_MESSAGE))).toBe(false);
  });

  it('tolerates non-Error rejections', () => {
    expect(isMediaPurgedError(MEDIA_PURGED_MESSAGE)).toBe(false);
    expect(isMediaPurgedError(undefined)).toBe(false);
    expect(isMediaPurgedError(null)).toBe(false);
    expect(isMediaPurgedError({ message: MEDIA_PURGED_MESSAGE })).toBe(false);
  });
});

describe('resolveMediaCredential - an unreachable refresh is typed at the throw', () => {
  it('types a transport failure as MediaUnreachableError, retryable', async () => {
    const cause = new TransportFailureError(new TypeError('Failed to fetch'));
    const err = await resolveMediaCredential(() => Promise.reject(cause)).catch((e) => e);
    expect(err).toBeInstanceOf(MediaUnreachableError);
    expect(mediaFailureCause(err)).toBe('unreachable');
  });

  it('lets any other rejection through untouched', async () => {
    const dead = new Error('session ended');
    await expect(resolveMediaCredential(() => Promise.reject(dead))).rejects.toBe(dead);
    await expect(resolveMediaCredential(() => Promise.resolve('tok'))).resolves.toBe('tok');
  });
});

describe('readMediaBody', () => {
  it('types a body read that failed after the head answered as unreachable', async () => {
    const dropped = new TypeError('Load failed');
    const err = await readMediaBody(() => Promise.reject(dropped)).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(MediaUnreachableError);
    expect(mediaFailureCause(err)).toBe('unreachable');
  });

  it('lets the holder own abort go up unchanged', async () => {
    const ctl = new AbortController();
    ctl.abort();
    const abort = new DOMException('aborted', 'AbortError');
    await expect(readMediaBody(() => Promise.reject(abort), ctl.signal)).rejects.toBe(abort);
  });

  it('returns the bytes of a read that succeeds', async () => {
    await expect(readMediaBody(() => Promise.resolve(7))).resolves.toBe(7);
  });
});
