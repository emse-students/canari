// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { awayUpload, type AwayUploadShell } from './awayUpload';

function visibility(state: 'hidden' | 'visible') {
  Object.defineProperty(document, 'visibilityState', { value: state, configurable: true });
  document.dispatchEvent(new Event('visibilitychange'));
}

describe('awayUpload', () => {
  it('is absent where no shell can carry an upload', () => {
    expect(awayUpload('/api/x', {})).toBeUndefined();
  });

  it('hands the shell base64 bytes and an absolute address, and follows the visibility', () => {
    const shell: AwayUploadShell = { part: vi.fn(), cancel: vi.fn() };
    const away = awayUpload('/api/media/upload/ticket/session', { canariUpload: shell })!;
    away.send('id', 2, 'secret', new Uint8Array([1, 2, 3]));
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
