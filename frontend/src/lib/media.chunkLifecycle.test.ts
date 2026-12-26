/**
 * THE LEGACY CHUNK SESSION IS GIVEN BACK WHEN AN ATTEMPT ENDS WITHOUT AN OBJECT (WP-OFF-8 review,
 * 2026-10-10), and a slow server-side `complete` is never mistaken for silence.
 *
 * WHY. Every failed attempt restarts under a NEW uploadId, so the bytes staged by the previous one
 * were stranded until the 24 h sweep. Drives the real `MediaService` chunk loop with a fake transport
 * that fails at chunk N, refuses, is cancelled, or answers `complete` slowly.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { requestBodyBytes } from '$lib/utils/mediaRequestLimits';

vi.mock('$lib/stores/auth', () => ({
  getToken: () => Promise.resolve('token'),
  refresh: () => Promise.resolve('fresh'),
  SessionExpiredError: class extends Error {},
}));
vi.mock('$lib/utils/mediaTouch', () => ({ noteMediaCacheHit: () => {} }));
/** Every pause the re-ask loop asked for, answered at once: the schedule is asserted, never waited. */
const pauses: number[] = [];
const instant = async (ms: number) => {
  pauses.push(ms);
};

/** `hold`: the answer is never delivered (the test ends the attempt another way); `delayMs`: a SIMULATED latency, only under fake timers. */
type Plan = {
  status: number;
  contentType?: string;
  failNetwork?: boolean;
  delayMs?: number;
  hold?: boolean;
  /** The JSON body of a non-200 answer (default: a message with no code). */
  body?: string;
};
let plan: (url: string, index: number) => Plan;
const calls: string[] = [];
const deletes: string[] = [];
let chunkIndex = 0;

class FakeXhr {
  upload: { onprogress: ((e: unknown) => void) | null; onload: (() => void) | null } = {
    onprogress: null,
    onload: null,
  };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  ontimeout: (() => void) | null = null;
  responseType = '';
  status = 200;
  statusText = 'OK';
  responseText = '{"mediaId":"m1","uploadId":"u1"}';
  contentType = 'application/json';
  url = '';
  open(_m: string, url: string) {
    this.url = url;
  }
  setRequestHeader() {}
  getResponseHeader(name: string) {
    return name.toLowerCase() === 'content-type' ? this.contentType : null;
  }
  abort() {}
  send() {
    const isChunk = this.url.endsWith('/chunk/u1');
    const p = plan(this.url, isChunk ? chunkIndex++ : -1);
    calls.push(this.url.split('/api/media')[1]);
    this.upload.onload?.();
    const answer = () => {
      if (p.failNetwork) return this.onerror?.();
      this.status = p.status;
      this.contentType = p.contentType ?? 'application/json';
      if (p.status !== 200) this.responseText = p.body ?? '{"message":"no"}';
      this.onload?.();
    };
    if (p.hold) return;
    setTimeout(answer, p.delayMs ?? 0);
  }
}

const { MediaService } = await import('$lib/media');
const { UploadAbortedError } = await import('$lib/utils/uploadXhr');
const { uploadRefusalCause } = await import('$lib/utils/mediaErrors');
const { NotFromApiError } = await import('$lib/utils/apiJson');
const { isTransportFailure } = await import('$lib/utils/transportFailure');

const THREE_CHUNKS = 20_000_000;
const fileOf = (bytes: number) =>
  new File([new Uint8Array(bytes)], 'big.pdf', { type: 'application/pdf' });

describe('a chunked upload that ends without an object', () => {
  beforeEach(() => {
    calls.length = 0;
    pauses.length = 0;
    deletes.length = 0;
    chunkIndex = 0;
    plan = () => ({ status: 200 });
    vi.stubGlobal('XMLHttpRequest', FakeXhr);
    vi.stubGlobal('fetch', async (url: string, init?: RequestInit) => {
      if (init?.method === 'DELETE') deletes.push(url.split('/api/media')[1]);
      return new Response('', { status: 204 });
    });
  });

  it('releases the session when the transport fails at chunk 2 of 3, and the failure still surfaces', async () => {
    plan = (_u, i) => (i === 1 ? { status: 0, failNetwork: true } : { status: 200 });
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(uploadRefusalCause(err)).toBeNull(); // a network error is retried, not refused
    await vi.waitFor(() => expect(deletes).toEqual(['/upload/chunk/u1']));
    expect(calls.filter((c) => c === '/upload/chunk/u1')).toHaveLength(2);
    expect(calls).not.toContain('/upload/chunk/u1/complete');
  });

  it('a captive portal 200 HTML on a chunk is no stored chunk: a transport failure, never reaching complete', async () => {
    plan = (_u, i) => (i === 1 ? { status: 200, contentType: 'text/html' } : { status: 200 });
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(isTransportFailure(err)).toBe(true);
    expect(uploadRefusalCause(err)).toBeNull();
    expect(calls).not.toContain('/upload/chunk/u1/complete');
    await vi.waitFor(() => expect(deletes).toEqual(['/upload/chunk/u1']));
  });

  it('a captive portal 200 HTML on the single-request route is a transport failure, not a SyntaxError', async () => {
    plan = () => ({ status: 200, contentType: 'text/html' });
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(1000), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(NotFromApiError);
    expect(isTransportFailure(err)).toBe(true);
  });

  it('releases the session on a refusal, which is final', async () => {
    plan = (_u, i) => (i === 0 ? { status: 422 } : { status: 200 });
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(uploadRefusalCause(err)).toBe('refused');
    await vi.waitFor(() => expect(deletes).toEqual(['/upload/chunk/u1']));
  });

  it('a session the server lost (404 on a chunk) is retried, not refused', async () => {
    plan = (_u, i) => (i === 1 ? { status: 404 } : { status: 200 });
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(uploadRefusalCause(err)).toBeNull();
  });

  it('releases the session on a cancel', async () => {
    const control = new AbortController();
    plan = (_u, i) => {
      if (i === 0) queueMicrotask(() => control.abort('cancel'));
      return { status: 200, hold: i >= 0 }; // the chunk is never answered; init is
    };
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {
        signal: control.signal,
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UploadAbortedError);
    await vi.waitFor(() => expect(deletes).toEqual(['/upload/chunk/u1']));
  });

  it('a slow server-side complete is not abandoned as silence, and nothing is released', async () => {
    // SIMULATED latency: the answer of complete lands 300 ms (fake clock) after a 50 ms idle
    // watchdog, which would have fired had silence been read from the missing answer.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      plan = (url) => (url.endsWith('/complete') ? { status: 200, delayMs: 300 } : { status: 200 });
      const upload = new MediaService(undefined, instant).encryptAndUpload(
        fileOf(THREE_CHUNKS),
        't',
        undefined,
        'ephemeral',
        { idleMs: 50, answerMs: 5_000 }
      );
      let settled = false;
      void upload.then(
        () => (settled = true),
        () => (settled = true)
      );
      // Drive the simulated clock until the upload settles; the bound is a defect alarm, not a wait.
      for (let step = 0; !settled && step < 10_000; step++) await vi.advanceTimersByTimeAsync(10);
      const ref = await upload;
      expect(ref.mediaId).toBe('m1');
      expect(deletes).toEqual([]);
      expect(calls.at(-1)).toBe('/upload/chunk/u1/complete');
    } finally {
      vi.useRealTimers();
    }
  });

  it('a lost answer of complete re-asks the SAME uploadId, never a new session', async () => {
    let completes = 0;
    plan = (url) =>
      url.endsWith('/complete') && completes++ === 0
        ? { status: 0, failNetwork: true }
        : { status: 200 };
    const ref = await new MediaService(undefined, instant).encryptAndUpload(
      fileOf(THREE_CHUNKS),
      't',
      undefined,
      'ephemeral',
      {}
    );
    expect(ref.mediaId).toBe('m1');
    expect(calls.filter((c) => c.endsWith('/init'))).toHaveLength(1);
    expect(calls.filter((c) => c === '/upload/chunk/u1/complete')).toHaveLength(2);
    expect(calls.filter((c) => c === '/upload/chunk/u1')).toHaveLength(3); // chunks sent once
    expect(deletes).toEqual([]);
  });

  it('a 503 answer of complete is re-asked too', async () => {
    let completes = 0;
    plan = (url) =>
      url.endsWith('/complete') && completes++ === 0 ? { status: 503 } : { status: 200 };
    const ref = await new MediaService(undefined, instant).encryptAndUpload(
      fileOf(THREE_CHUNKS),
      't',
      undefined,
      'ephemeral',
      {}
    );
    expect(ref.mediaId).toBe('m1');
    expect(calls.filter((c) => c.endsWith('/complete'))).toHaveLength(2);
  });

  it('a 409 coded upload-completing is re-asked on the SAME uploadId; a 409 without the code is not', async () => {
    let completes = 0;
    plan = (url) =>
      url.endsWith('/complete') && completes++ === 0
        ? { status: 409, body: '{"message":"x","code":"upload-completing"}' }
        : { status: 200 };
    const ref = await new MediaService(undefined, instant).encryptAndUpload(
      fileOf(THREE_CHUNKS),
      't',
      undefined,
      'ephemeral',
      {}
    );
    expect(ref.mediaId).toBe('m1');
    expect(calls.filter((c) => c === '/upload/chunk/u1/complete')).toHaveLength(2);
    expect(calls.filter((c) => c.endsWith('/init'))).toHaveLength(1);
    expect(pauses).toEqual([2_000]);
    expect(deletes).toEqual([]);

    calls.length = 0;
    plan = (url) => (url.endsWith('/complete') ? { status: 409 } : { status: 200 });
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(Error);
    expect(calls.filter((c) => c.endsWith('/complete'))).toHaveLength(1);
  });

  it('gives up after a COUNTED number of re-asks, then releases the session', async () => {
    plan = (url) =>
      url.endsWith('/complete') ? { status: 0, failNetwork: true } : { status: 200 };
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(TypeError);
    expect(calls.filter((c) => c.endsWith('/complete'))).toHaveLength(3);
    // BACKOFF IS A FUNCTION OF THE COUNTER: one pause before each re-ask, none before the first ask.
    expect(pauses).toEqual([2_000, 4_000]);
    await vi.waitFor(() => expect(deletes).toEqual(['/upload/chunk/u1']));
  });

  it('a first-try complete pauses never', async () => {
    await new MediaService(undefined, instant).encryptAndUpload(
      fileOf(THREE_CHUNKS),
      't',
      undefined,
      'ephemeral',
      {}
    );
    expect(pauses).toEqual([]);
  });

  it('a cancel DURING the pause ends the upload as a cancel, with no further ask', async () => {
    const control = new AbortController();
    plan = (url) =>
      url.endsWith('/complete') ? { status: 0, failNetwork: true } : { status: 200 };
    const aborting = async (ms: number) => {
      pauses.push(ms);
      control.abort('cancel');
      throw new UploadAbortedError('cancel');
    };
    const err = await new MediaService(undefined, aborting)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {
        signal: control.signal,
      })
      .catch((e: unknown) => e);
    expect(err).toBeInstanceOf(UploadAbortedError);
    expect(calls.filter((c) => c.endsWith('/complete'))).toHaveLength(1);
    expect(pauses).toEqual([2_000]);
  });

  it('a refusal of complete is NOT re-asked', async () => {
    plan = (url) => (url.endsWith('/complete') ? { status: 422 } : { status: 200 });
    const err = await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {})
      .catch((e: unknown) => e);
    expect(uploadRefusalCause(err)).toBe('refused');
    expect(calls.filter((c) => c.endsWith('/complete'))).toHaveLength(1);
  });

  it('a cancel during complete is logged as a possibly unreferenced object', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const control = new AbortController();
    plan = (url) => {
      if (url.endsWith('/complete')) queueMicrotask(() => control.abort('cancel'));
      return { status: 200, hold: url.endsWith('/complete') }; // complete is never answered
    };
    await new MediaService(undefined, instant)
      .encryptAndUpload(fileOf(THREE_CHUNKS), 't', undefined, 'ephemeral', {
        signal: control.signal,
      })
      .catch(() => {});
    expect(warn.mock.calls.some((c) => String(c[0]).includes('cancelled during complete'))).toBe(
      true
    );
    warn.mockRestore();
  });

  it('a success releases nothing', async () => {
    await new MediaService(undefined, instant).encryptAndUpload(
      fileOf(THREE_CHUNKS),
      't',
      undefined,
      'ephemeral',
      {}
    );
    expect(deletes).toEqual([]);
  });
});

describe('requestBodyBytes fails closed', () => {
  it('measures the known shapes', () => {
    expect(requestBodyBytes(null)).toBe(0);
    expect(requestBodyBytes('abc')).toBe(3);
    expect(requestBodyBytes(new Blob([new Uint8Array(10)]))).toBe(10);
    expect(requestBodyBytes(new URLSearchParams({ a: 'bc' }))).toBe(4);
  });

  it('counts an unknown body (a stream) as over every budget, never as zero', () => {
    const stream = new ReadableStream() as unknown as BodyInit;
    expect(requestBodyBytes(stream)).toBe(Number.POSITIVE_INFINITY);
  });
});
