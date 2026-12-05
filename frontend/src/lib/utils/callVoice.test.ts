import { describe, it, expect, vi, beforeEach } from 'vitest';

const logs: string[] = [];
vi.mock('$lib/utils/sessionLog', () => ({ appendLog: (l: string) => logs.push(l) }));

import { primeCallVoice, startCallVoice } from './callVoice';

beforeEach(() => {
  logs.length = 0;
});

describe('priming the call voice inside a gesture', () => {
  const abort = () => Promise.reject(new DOMException('interrupted', 'AbortError'));

  // iPhone 12 and web callee, 2026-10-30 / 11-01: the stream (or the surface going) aborts the
  // pending empty play(); that is the handover, not a refusal.
  it('says nothing when the stream attached a source and aborted the empty play', async () => {
    await primeCallVoice({ play: abort, srcObject: {} as MediaProvider, isConnected: true }, 'tap');
    expect(logs).toEqual([]);
  });

  it('says nothing when the element left the document', async () => {
    await primeCallVoice({ play: abort, srcObject: null, isConnected: false }, 'tap');
    expect(logs).toEqual([]);
  });

  it('still says an abort nothing of ours explains (no source, still mounted)', async () => {
    await primeCallVoice({ play: abort, srcObject: null, isConnected: true }, 'tap');
    expect(logs.join('\n')).toContain('voice primed (tap)');
  });

  it('still says a refusal, even with a source attached', async () => {
    const refused = () => Promise.reject(new DOMException('no gesture', 'NotAllowedError'));
    await primeCallVoice({ play: refused, srcObject: {} as MediaProvider, isConnected: true }, 'x');
    expect(logs.join('\n')).toContain('voice primed (x)');
  });
});

describe('starting the call voice', () => {
  it('plays', async () => {
    expect(await startCallVoice({ play: async () => {} }, 'stream')).toBe('playing');
  });

  it('reads a refusal without a gesture as BLOCKED - waiting for a tap, not failed', async () => {
    const refused = {
      play: () => Promise.reject(new DOMException('no gesture', 'NotAllowedError')),
    };
    expect(await startCallVoice(refused, 'stream')).toBe('blocked');
    expect(logs.join('\n')).toContain('waiting for a tap');
  });

  // Owner's 1.8.3 log: "voice did not start ... interrupted by a call to pause()" then "voice playing".
  it('reads an abort superseded by a newer start as interrupted, silently', async () => {
    let rejectFirst: (e: unknown) => void = () => {};
    let calls = 0;
    const el = {
      play: () =>
        ++calls === 1 ? new Promise<void>((_, rej) => (rejectFirst = rej)) : Promise.resolve(),
    };
    const first = startCallVoice(el, 'stream');
    expect(await startCallVoice(el, 'tap')).toBe('playing');
    rejectFirst(new DOMException('interrupted', 'AbortError'));
    expect(await first).toBe('interrupted');
    expect(logs.join('\n')).not.toContain('did not start');
  });

  it('reads an abort after the sink was released (source cleared) as interrupted, and says so', async () => {
    const el = {
      srcObject: null,
      play: () => Promise.reject(new DOMException('interrupted', 'AbortError')),
    };
    expect(await startCallVoice(el, 'stream')).toBe('interrupted');
    expect(logs.join('\n')).toContain('voice start ended by the sink');
    expect(logs.join('\n')).not.toContain('did not start');
  });

  // The OS or the WebView paused the sink during a live call (audio focus, a GSM call, a route
  // change): the source is still attached, nothing of ours explains it, so it is said.
  it('reads an abort on a paused element WITH a live source as aborted (retryable), and logs it', async () => {
    const el = {
      paused: true,
      srcObject: {} as MediaProvider,
      play: () => Promise.reject(new DOMException('interrupted', 'AbortError')),
    };
    expect(await startCallVoice(el, 'stream')).toBe('aborted');
    expect(logs.join('\n')).toContain('voice did not start (stream)');
  });

  it('reads any other rejection as failed, and logs it', async () => {
    const broken = {
      play: () => Promise.reject(new DOMException('no source', 'NotSupportedError')),
    };
    expect(await startCallVoice(broken, 'tap')).toBe('failed');
    expect(logs.join('\n')).toContain('voice did not start (tap)');
  });
});
