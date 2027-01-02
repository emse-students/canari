// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { awayUpload, eraseAwayUploads, type AwayUploadShell } from './awayUpload';

function visibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

const fakeShell = (): AwayUploadShell => ({
  part: vi.fn(async () => true),
  cancel: vi.fn(),
  cancelAll: vi.fn(),
});

describe('awayUpload', () => {
  it('ends every upload of the phone, and hands it nothing more from one begun before', async () => {
    const shell = fakeShell();
    const win = { canariUpload: shell };
    const before = awayUpload('/api/x', win)!;
    eraseAwayUploads('signed out', win);
    expect(shell.cancelAll).toHaveBeenCalledTimes(1);
    expect(await before.send('id', 0, 'secret', new Uint8Array([1]))).toBe(false);
    expect(shell.part).not.toHaveBeenCalled();
    expect(await awayUpload('/api/x', win)!.send('id', 0, 'secret', new Uint8Array([1]))).toBe(
      true
    );
  });

  it('is absent where no shell can carry an upload', () => {
    expect(awayUpload('/api/x', {})).toBeUndefined();
  });

  it('hands the shell base64 bytes and an absolute address, and follows the visibility', async () => {
    const shell = fakeShell();
    const away = awayUpload('/api/media/upload/ticket/session', { canariUpload: shell })!;
    await away.send('id', 2, 'secret', new Uint8Array([1, 2, 3]));
    const url = new URL('/api/media/upload/ticket/session', document.baseURI).href;
    expect(shell.part).toHaveBeenCalledWith('id', 2, url, 'secret', 'AQID');
    away.cancel('id');
    expect(shell.cancel).toHaveBeenCalledWith('id');

    const left = vi.fn();
    const back = vi.fn();
    const stop = away.watch({ left, back });
    visibility('hidden');
    expect(away.isAway()).toBe(true);
    visibility('visible');
    expect([left.mock.calls.length, back.mock.calls.length]).toEqual([1, 1]);
    stop();
    visibility('hidden');
    expect(left).toHaveBeenCalledTimes(1);
    visibility('visible');
  });
});

describe('awayUpload on iOS', () => {
  const iosWindow = (postMessage: (body: Record<string, unknown>) => Promise<unknown>) => ({
    webkit: { messageHandlers: { canariUpload: { postMessage } } },
  });

  it('posts each call with its method, and keeps a part only on a true answer', async () => {
    const posted: Record<string, unknown>[] = [];
    let answer: unknown = true;
    const win = iosWindow(async (body) => {
      posted.push(body);
      return answer;
    });
    const away = awayUpload('/api/x', win)!;
    const url = new URL('/api/x', document.baseURI).href;

    expect(await away.send('id', 2, 'secret', new Uint8Array([1, 2, 3]))).toBe(true);
    answer = false;
    expect(await away.send('id', 3, 'secret', new Uint8Array([1]))).toBe(false);
    away.cancel('id');
    away.done('id');
    eraseAwayUploads('signed out', win);

    expect(posted).toEqual([
      { m: 'part', uploadId: 'id', index: 2, url, ticket: 'secret', base64: 'AQID' },
      { m: 'part', uploadId: 'id', index: 3, url, ticket: 'secret', base64: 'AQ==' },
      { m: 'cancel', uploadId: 'id' },
      { m: 'done', uploadId: 'id' },
      { m: 'cancelAll' },
    ]);
  });

  it('logs a cancel the phone did not take', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    awayUpload(
      '/api/x',
      iosWindow(async () => Promise.reject(new Error('gone')))
    )!.cancel('id');
    await vi.waitFor(() =>
      expect(warn).toHaveBeenCalledWith(expect.stringContaining('cancel not taken'))
    );
    warn.mockRestore();
  });
});
