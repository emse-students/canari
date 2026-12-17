import { TransportFailureError } from '$lib/utils/transportFailure';
import { connectivity } from '$lib/stores/connectivity.svelte';
import {
  MlsDeliveryApi,
  PendingPageNeverArrivedError,
  PendingPullIncompleteError,
} from './mlsDeliveryApi';
import { ADDRESSED_HISTORY_CAPABILITY } from './frameDelivery';

/**
 * The pending pull is the catch-up path of a device that fell behind, so what these tests pin is
 * PROGRESS, not completeness: WP-PENDING-1 was a single deadline over the whole multi-page pull,
 * which a large enough backlog can never meet - and since nothing was ingested until the pull
 * returned, the queue grew forever.
 */
describe('MlsDeliveryApi.pullPendingMessagesJson', () => {
  const page = (n: number, at: string) =>
    Array.from({ length: n }, (_, i) => ({ id: `${at}-${i}`, createdAt: at }));

  const json = (body: unknown) =>
    new Response(JSON.stringify(body), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    });

  const api = (fetchFn: ReturnType<typeof vi.fn>) => {
    const a = new MlsDeliveryApi({
      historyUrl: 'https://example.test',
      getToken: async () => 'token',
      fetchImpl: fetchFn as unknown as typeof fetch,
    });
    a.userId = 'u1';
    a.deviceId = 'd1';
    return a;
  };

  // Review of #2726: the pull tells the store when it gets NO answer, so it must also tell it when
  // it gets one - the raw fetch reaches no `trackedFetch`, and a flag only ever set would hold every
  // later mailbox barrier after a long outage.
  it('clears a known-down link the moment the gateway answers a page, whatever its status', async () => {
    connectivity.reset();
    connectivity.isOnline = true;
    connectivity.notifyServerUnreachable('test');
    expect(connectivity.isOffline).toBe(true);
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const fetchFn = vi.fn().mockResolvedValueOnce(
      new Response('{"message":"busy"}', {
        status: 503,
        headers: { 'Content-Type': 'application/json' },
      })
    );

    await expect(api(fetchFn).pullPendingMessagesJson()).rejects.toBeInstanceOf(
      PendingPullIncompleteError
    );

    expect(connectivity.isOffline).toBe(false);
    warn.mockRestore();
    connectivity.reset();
  });

  // An EDGE page in front of the server - a captive portal's 511, a WAF's HTML 403 - proves nothing
  // about it: it neither clears a known-down link nor marks a reachable one down (a non-2xx edge
  // page is the edge's answer, never a transport failure; only a 2xx one is, `NotFromApiError`).
  it.each([
    ['a captive portal 511', 511],
    ['a WAF HTML 403', 403],
  ])('leaves the connectivity store as it was on %s', async (_label, status) => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const edge = () =>
      new Response('<html>not the server</html>', {
        status,
        headers: { 'Content-Type': 'text/html' },
      });

    // Known down: stays down.
    connectivity.reset();
    connectivity.isOnline = true;
    connectivity.notifyServerUnreachable('test');
    await expect(
      api(vi.fn().mockResolvedValueOnce(edge())).pullPendingMessagesJson()
    ).rejects.toBeInstanceOf(PendingPullIncompleteError);
    expect(connectivity.isOffline).toBe(true);

    // Reachable: stays reachable.
    connectivity.reset();
    connectivity.isOnline = true;
    const failure = await api(vi.fn().mockResolvedValueOnce(edge()))
      .pullPendingMessagesJson()
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(PendingPullIncompleteError);
    expect(failure).toMatchObject({ status, origin: 'edge' });
    expect(connectivity.isOffline).toBe(false);
    warn.mockRestore();
    connectivity.reset();
  });

  it('never reads a non-2xx page as a drained mailbox: it throws a typed incomplete pull after handing on what it had', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json(page(2, '2026-01-01T00:00:00.000Z')))
      .mockResolvedValueOnce(
        new Response('{"message":"busy"}', {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        })
      );
    const pages: number[] = [];

    const failure = await api(fetchFn)
      .pullPendingMessagesJson({ onPage: (rows) => void pages.push(rows.length) })
      .catch((e: unknown) => e);

    expect(failure).toBeInstanceOf(PendingPullIncompleteError);
    expect(failure).toMatchObject({ status: 503, origin: 'gateway' });
    expect(pages).toEqual([2]);
  });

  it('hands every page to onPage as it lands, and follows the createdAt cursor one millisecond early', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json(page(500, '2026-01-01T00:00:00.000Z')))
      .mockResolvedValueOnce(json(page(2, '2026-01-01T00:01:00.000Z')))
      .mockResolvedValueOnce(json([]));

    const pages: number[] = [];
    await api(fetchFn).pullPendingMessagesJson({ onPage: (rows) => void pages.push(rows.length) });

    expect(pages).toEqual([500, 2]);
    expect(String(fetchFn.mock.calls[1][0])).toContain(
      `after=${encodeURIComponent('2025-12-31T23:59:59.999Z')}`
    );
  });

  /**
   * Review of #2270: the server hands an ADDRESSED row only to a fetch that declares it applies rule
   * 5 (history-answer-addressing, rule 6), with the same capability the socket declares. A page that
   * forgot it would leave every history answer queued forever.
   */
  it('declares the addressed-history capability on every page', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json(page(2, '2026-01-01T00:00:00.000Z')))
      .mockResolvedValueOnce(json([]));

    await api(fetchFn).pullPendingMessagesJson();

    for (const [url] of fetchFn.mock.calls) {
      expect(new URL(String(url)).searchParams.get('caps')).toBe(ADDRESSED_HISTORY_CAPABILITY);
    }
  });

  it('does not read a SHORT page as the end of the queue - only an empty one proves that', async () => {
    // The server bounds a page in bytes, so it answers a 500-row request with however many rows fit
    // in a megabyte. Measured on production the day that shipped: 53 rows for a 500-row ask, and a
    // client terminating on `batch.length < limit` stopped there with 870 frames still queued. The
    // row count of an answer says nothing about what is left; only an empty answer does.
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json(page(53, '2026-01-01T00:00:00.000Z')))
      .mockResolvedValueOnce(json(page(53, '2026-01-01T00:01:00.000Z')))
      .mockResolvedValueOnce(json([]));

    const rows = await api(fetchFn).pullPendingMessagesJson();

    expect(rows).toHaveLength(106);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('keeps the pages already delivered when a later page fails for good', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(json(page(500, '2026-01-01T00:00:00.000Z')))
      .mockRejectedValue(new Error('The operation was aborted'));

    const pages: number[] = [];
    await expect(
      api(fetchFn).pullPendingMessagesJson({ onPage: (rows) => void pages.push(rows.length) })
    ).rejects.toThrow();

    // The point of the fix: an attempt that dies half-way still drained - and ACKed - a page.
    expect(pages).toEqual([500]);
  });

  it('halves the page rather than giving up, because a page that does not arrive was asked too big', async () => {
    // The failure this pins: a device whose frames carried media needed 12 MB for 500 rows, aborted
    // on its own deadline having received nothing, ACKed nothing, and met the same 12 MB every time.
    // Asking for less is the only move that changes the answer - and it is a change to the REQUEST,
    // so it terminates on a proof rather than on a clock.
    const fetchFn = vi
      .fn()
      .mockRejectedValueOnce(new Error('aborted'))
      .mockRejectedValueOnce(new Error('aborted'))
      .mockResolvedValueOnce(json(page(3, '2026-01-01T00:00:00.000Z')))
      .mockResolvedValueOnce(json([]));

    const rows = await api(fetchFn).pullPendingMessagesJson();

    expect(rows).toHaveLength(3);
    const limits = fetchFn.mock.calls.map((c) => new URL(String(c[0])).searchParams.get('limit'));
    expect(limits).toEqual(['500', '250', '125', '125']);
  });

  it('gives up only at a page of ONE row, in a bounded number of attempts', async () => {
    // A single row cannot be "too big to aggregate" - there is nothing left to aggregate - so a
    // failure there is a genuine transport failure and reporting it is the honest answer. Measured
    // on production the same day: the largest frame in the entire queue was 87 kB, and none exceeded
    // 1 MB, so a one-row page really is small enough to cross any link this app runs on.
    const fetchFn = vi.fn().mockRejectedValue(new Error('aborted'));

    const pull = api(fetchFn).pullPendingMessagesJson();
    await expect(pull).rejects.toThrow('aborted');
    // TYPED, so the caller reads an INCOMPLETE listing and settles its drain waiters on it - never an
    // unclassified failure told apart by its message.
    await expect(pull).rejects.toBeInstanceOf(PendingPageNeverArrivedError);

    const limits = fetchFn.mock.calls.map((c) => new URL(String(c[0])).searchParams.get('limit'));
    expect(limits).toEqual(['500', '250', '125', '62', '31', '15', '7', '3', '1']);
  });

  it('never halves against a transport failure: nobody answered, so a smaller page cannot help', async () => {
    // The Mi 9T's offline cold start (2026-10-15) walked 250, 125, ... 1 against `Failed to fetch`:
    // eight warn lines and eight requests into the same dead link.
    const fetchFn = vi
      .fn()
      .mockRejectedValue(new TransportFailureError(new TypeError('Failed to fetch')));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(api(fetchFn).pullPendingMessagesJson()).rejects.toBeInstanceOf(TypeError);

    expect(fetchFn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.some(([m]) => String(m).includes('retrying with limit'))).toBe(false);
    warn.mockRestore();
  });

  it.each([
    ['a TypeError (a browser read cut off)', new TypeError('network error')],
    ["a bare string (Tauri's plugin)", 'error decoding response body'],
  ])('still halves when the answer STARTED and its body died - %s', async (_label, failure) => {
    // A started-then-stopped transfer is an answer too big to arrive whole: the size question.
    const cutBody = () =>
      new Response(
        new ReadableStream<Uint8Array>({
          start(controller) {
            controller.enqueue(new TextEncoder().encode('[{"id":'));
            controller.error(failure);
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      );
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(cutBody())
      .mockResolvedValueOnce(json(page(2, '2026-01-01T00:00:00.000Z')))
      .mockResolvedValueOnce(json([]));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    const rows = await api(fetchFn).pullPendingMessagesJson();

    expect(rows).toHaveLength(2);
    const limits = fetchFn.mock.calls.map((c) => new URL(String(c[0])).searchParams.get('limit'));
    expect(limits).toEqual(['500', '250', '250']);
    warn.mockRestore();
  });

  it('never halves, nor sends, when the token itself cannot be had', async () => {
    const fetchFn = vi.fn();
    const getToken = vi.fn(async () => {
      throw new TransportFailureError('navigator.onLine is false');
    });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const a = new MlsDeliveryApi({
      historyUrl: 'https://example.test',
      getToken,
      fetchImpl: fetchFn as unknown as typeof fetch,
    });
    a.userId = 'u1';
    a.deviceId = 'd1';

    await expect(a.pullPendingMessagesJson()).rejects.toBeInstanceOf(TransportFailureError);
    expect(fetchFn).not.toHaveBeenCalled();
    // ONE ask for the token, not one per rung of a ladder that never left the device.
    expect(getToken).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls.some(([m]) => String(m).includes('retrying with limit'))).toBe(false);
    warn.mockRestore();
  });

  it('keeps the smaller page for the pages that follow, never growing back', async () => {
    // Deliberate: the halving converges DOWNWARD on a size this link can carry. Restoring 500 after
    // a success would re-ask the question that just failed on every subsequent page, which is how
    // the original defect stayed alive across attempts.
    const fetchFn = vi
      .fn()
      .mockRejectedValueOnce(new Error('aborted'))
      .mockResolvedValueOnce(json(page(250, '2026-01-01T00:00:00.000Z')))
      .mockResolvedValueOnce(json(page(1, '2026-01-01T00:01:00.000Z')))
      .mockResolvedValueOnce(json([]));

    await api(fetchFn).pullPendingMessagesJson();

    const limits = fetchFn.mock.calls.map((c) => new URL(String(c[0])).searchParams.get('limit'));
    expect(limits).toEqual(['500', '250', '250', '250']);
  });

  it('gives each page its own deadline, never one budget for the whole pull', async () => {
    vi.useFakeTimers();
    try {
      // Every page stays just under the per-page window. Under a single pull-wide deadline the
      // second one would abort; under a per-page deadline both complete.
      const fetchFn = vi.fn().mockImplementation(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((resolve, reject) => {
            const t = setTimeout(
              () =>
                resolve(
                  json(
                    fetchFn.mock.calls.length === 1
                      ? page(500, '2026-01-01T00:00:00.000Z')
                      : fetchFn.mock.calls.length === 2
                        ? page(1, '2026-01-01T00:00:00.500Z')
                        : []
                  )
                ),
              900
            );
            init.signal.addEventListener('abort', () => {
              clearTimeout(t);
              reject(new Error('aborted'));
            });
          })
      );

      const pending = api(fetchFn).pullPendingMessagesJson({ stallTimeoutMs: 1_000 });
      await vi.advanceTimersByTimeAsync(3_000);
      await expect(pending).resolves.toHaveLength(501);
      expect(fetchFn).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not halve a page that is merely SLOW, only one that goes silent', async () => {
    vi.useFakeTimers();
    try {
      // THE DEFECT THIS ITEM CLOSES. The deadline used to measure the total time a page took, so a
      // large page on a slow link was indistinguishable from one that had stopped arriving - it was
      // aborted, then halved, on a link that was working the whole time. Here the body takes six
      // times the window to arrive and is never quiet for a full one, so there is nothing to doubt:
      // one request, at the size originally asked.
      const body = JSON.stringify(page(500, '2026-01-01T00:00:00.000Z'));
      const slices = Array.from({ length: 12 }, (_, i) =>
        body.slice(Math.floor((i * body.length) / 12), Math.floor(((i + 1) * body.length) / 12))
      );
      const fetchFn = vi.fn().mockImplementation(() => {
        const first = fetchFn.mock.calls.length === 1;
        return Promise.resolve({
          ok: true,
          status: 200,
          headers: new Headers({ 'content-type': 'application/json' }),
          body: new ReadableStream<Uint8Array>({
            start(controller) {
              const parts = first ? slices : ['[]'];
              let i = 0;
              const push = () => {
                if (i < parts.length) {
                  controller.enqueue(new TextEncoder().encode(parts[i++]));
                  setTimeout(push, 500);
                  return;
                }
                controller.close();
              };
              setTimeout(push, 500);
            },
          }),
        } as unknown as Response);
      });

      const pending = api(fetchFn).pullPendingMessagesJson({ stallTimeoutMs: 1_000 });
      await vi.advanceTimersByTimeAsync(30_000);
      await expect(pending).resolves.toHaveLength(500);

      const limits = fetchFn.mock.calls.map((c) => new URL(String(c[0])).searchParams.get('limit'));
      expect(limits).toEqual(['500', '500']);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('the keyset cursor', () => {
    const withHeaders = (body: unknown, headers: Record<string, string>) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { 'Content-Type': 'application/json', ...headers },
      });
    const params = (call: unknown[]) => new URL(String(call[0])).searchParams;

    it('asks the first page in the keyset form, follows the token, and stops on the end marker without one more request', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(
          withHeaders(page(2, 'a'), { 'X-Pull-Cursor': 'k1.one', 'X-Pull-End': '0' })
        )
        .mockResolvedValueOnce(
          withHeaders(page(1, 'b'), { 'X-Pull-Cursor': 'k1.two', 'X-Pull-End': '1' })
        );
      const pages: number[] = [];

      await api(fetchFn).pullPendingMessagesJson({
        onPage: (rows) => void pages.push(rows.length),
      });

      expect(pages).toEqual([2, 1]);
      // Two requests: the end marker made the empty confirmation page unnecessary.
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(params(fetchFn.mock.calls[0]).get('cursor')).toBe('start');
      expect(params(fetchFn.mock.calls[0]).has('after')).toBe(false);
      expect(params(fetchFn.mock.calls[1]).get('cursor')).toBe('k1.one');
      // BOTH forms beside each other: an older replica that ignores `cursor` resumes from `after`.
      expect(params(fetchFn.mock.calls[1]).get('after')).toBe('a');
      // Never from a stored answer: the paging answer rides in headers a 304 would not refresh.
      for (const call of fetchFn.mock.calls) {
        expect((call[1] as RequestInit).cache).toBe('no-store');
      }
    });

    it('keeps going through an EMPTY page whose cursor is still ahead (every row withheld server-side)', async () => {
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(withHeaders([], { 'X-Pull-Cursor': 'k1.one', 'X-Pull-End': '0' }))
        .mockResolvedValueOnce(
          withHeaders(page(1, 'b'), { 'X-Pull-Cursor': 'k1.two', 'X-Pull-End': '1' })
        );
      const pages: number[] = [];

      await api(fetchFn).pullPendingMessagesJson({
        onPage: (rows) => void pages.push(rows.length),
      });

      expect(pages).toEqual([1]);
      expect(fetchFn).toHaveBeenCalledTimes(2);
    });

    it('stops on an empty page with no token (an empty queue)', async () => {
      const fetchFn = vi.fn().mockResolvedValueOnce(withHeaders([], { 'X-Pull-End': '1' }));

      expect(await api(fetchFn).pullPendingMessagesJson()).toEqual([]);

      expect(fetchFn).toHaveBeenCalledTimes(1);
    });

    it('refuses a server that answers the same cursor again, instead of looping', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const fetchFn = vi
        .fn()
        .mockResolvedValue(
          withHeaders(page(1, 'a'), { 'X-Pull-Cursor': 'k1.stuck', 'X-Pull-End': '0' })
        )
        .mockResolvedValueOnce(
          withHeaders(page(1, 'a'), { 'X-Pull-Cursor': 'k1.stuck', 'X-Pull-End': '0' })
        );

      await expect(api(fetchFn).pullPendingMessagesJson()).rejects.toBeInstanceOf(
        PendingPullIncompleteError
      );

      // The first page moves the cursor from `start` to `k1.stuck`; the second repeats it: stop.
      expect(fetchFn).toHaveBeenCalledTimes(2);
      error.mockRestore();
    });

    it('never reads a token with no end marker as an END: it accuses and follows the cursor', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(withHeaders(page(1, 'a'), { 'X-Pull-Cursor': 'k1.one' }))
        .mockResolvedValueOnce(
          withHeaders(page(1, 'b'), { 'X-Pull-Cursor': 'k1.two', 'X-Pull-End': '1' })
        );
      const pages: number[] = [];

      await api(fetchFn).pullPendingMessagesJson({
        onPage: (rows) => void pages.push(rows.length),
      });

      expect(pages).toEqual([1, 1]);
      expect(fetchFn).toHaveBeenCalledTimes(2);
      expect(error.mock.calls.filter(([m]) => String(m).includes('no X-Pull-End')).length).toBe(1);
      error.mockRestore();
    });

    it('refuses "more follows" with no token, instead of ending or looping', async () => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(withHeaders(page(1, 'a'), { 'X-Pull-End': '0' }));

      await expect(api(fetchFn).pullPendingMessagesJson()).rejects.toBeInstanceOf(
        PendingPullIncompleteError
      );
      error.mockRestore();
    });

    /**
     * MIXED VERSIONS IN ONE PULL (rolling deploy): a keyset page may end between two rows of ONE
     * millisecond, and an older replica answering the next request ignores `cursor` and applies
     * `after` STRICTLY - which would skip the rest of that millisecond, to be delivered behind newer
     * frames. The client therefore sends `after` one millisecond early whenever the date form could
     * be the one answering, and drops the relisted rows by id. Both servers below are faithful.
     */
    describe('a pull answered by two versions', () => {
      type Row = { id: string; createdAt: string };
      const MS = '2026-01-01T00:00:00.123Z';
      const ROWS: Row[] = Array.from({ length: 5 }, (_, i) => ({ id: `r${i}`, createdAt: MS }));

      /** The older server: date form only, `createdAt > after` at millisecond resolution, the tie rule. */
      const oldServer = (rows: Row[], url: string): Row[] => {
        const q = new URL(url).searchParams;
        const limit = Number(q.get('limit'));
        const after = q.get('after');
        const rest = rows.filter(
          (r) => after === null || Date.parse(r.createdAt) > Date.parse(after)
        );
        const page = rest.slice(0, limit);
        // A page never ends inside a group sharing one instant.
        while (
          page.length < rest.length &&
          rest[page.length].createdAt === page[page.length - 1]?.createdAt
        ) {
          page.push(rest[page.length]);
        }
        return page;
      };

      /** The current server: a keyset over (createdAt, id), cut after `cap` rows. */
      const newServer = (
        rows: Row[],
        url: string,
        cap: number,
        stripHeaders: boolean
      ): Response => {
        const q = new URL(url).searchParams;
        const from = q.get('cursor');
        const after = from && from !== 'start' ? from.slice('k1.'.length) : null;
        const key = (r: Row) => `${r.createdAt}|${r.id}`;
        const rest = rows.filter((r) => after === null || key(r) > after);
        const page = rest.slice(0, Math.min(cap, Number(q.get('limit'))));
        const headers: Record<string, string> = stripHeaders
          ? {}
          : {
              'X-Pull-End': page.length === rest.length ? '1' : '0',
              ...(page.length > 0 ? { 'X-Pull-Cursor': `k1.${key(page[page.length - 1])}` } : {}),
            };
        return withHeaders(page, headers);
      };

      const run = async (serve: (url: string, call: number) => Response | Row[]) => {
        const seen: string[] = [];
        let call = 0;
        const fetchFn = vi.fn().mockImplementation(async (url: string) => {
          const out = serve(String(url), call++);
          return out instanceof Response ? out : json(out);
        });
        const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
        const error = vi.spyOn(console, 'error').mockImplementation(() => undefined);
        const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
        await api(fetchFn).pullPendingMessagesJson({
          onPage: (rows) => void seen.push(...(rows as Row[]).map((r) => r.id)),
        });
        warn.mockRestore();
        error.mockRestore();
        log.mockRestore();
        return { seen, calls: fetchFn.mock.calls.map((c) => new URL(String(c[0])).searchParams) };
      };

      it('page 1 from the new server (cut inside a millisecond), page 2 from an older replica: no row skipped, none twice', async () => {
        const { seen, calls } = await run((url, call) =>
          call === 0 ? newServer(ROWS, url, 2, false) : oldServer(ROWS, url)
        );

        expect(seen).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
        // The older replica was asked one millisecond early, and so relisted the cut millisecond.
        expect(calls[1].get('after')).toBe('2026-01-01T00:00:00.122Z');
      });

      it('a page that is nothing but one millisecond cannot loop: the relist is dropped, then the request is strict', async () => {
        const { seen, calls } = await run((url, call) =>
          call === 0 ? newServer(ROWS, url, 2, false) : oldServer(ROWS, url)
        );

        expect(seen).toHaveLength(new Set(seen).size);
        // keyset page, older replica's whole millisecond, the relist (all repeats), the strict end.
        expect(calls.length).toBeLessThanOrEqual(4);
        expect(calls[calls.length - 1].get('after')).toBe(MS);
      });

      it('headers stripped from a keyset page: the fallback relists the cut millisecond, so no row is skipped', async () => {
        const { seen } = await run((url, call) =>
          call === 0 ? newServer(ROWS, url, 2, true) : oldServer(ROWS, url)
        );

        expect(seen).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
      });

      it('a relisting request that stalls is asked again as a relist, so no row is skipped', async () => {
        const { seen, calls } = await run((url, call) => {
          if (call === 0) return newServer(ROWS, url, 2, true);
          if (call === 1) throw new Error('the page stalled');
          return oldServer(ROWS, url);
        });

        expect(seen).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
        expect(calls[2].get('after')).toBe('2026-01-01T00:00:00.122Z');
      });

      it('a millisecond spanning several keyset pages, then relisted: every row reaches the drain once', async () => {
        const { seen } = await run((url, call) =>
          call < 2 ? newServer(ROWS, url, 2, false) : oldServer(ROWS, url)
        );

        expect(seen).toEqual(['r0', 'r1', 'r2', 'r3', 'r4']);
      });

      it('drops the relisted rows before the drain, not by the delivery memory', async () => {
        const { seen } = await run((url, call) =>
          call === 0 ? newServer(ROWS, url, 3, false) : oldServer(ROWS, url)
        );

        // Each row reached `onPage` once: nothing was left for `admitDelivery` to call a repeat.
        expect(seen.filter((id) => id === 'r0')).toHaveLength(1);
      });
    });

    it('falls back to the date form against a server that sends no token, and says so ONCE', async () => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      const fetchFn = vi
        .fn()
        .mockResolvedValueOnce(json(page(2, '2026-01-01T00:00:00.000Z')))
        .mockResolvedValueOnce(json(page(2, '2026-01-01T00:01:00.000Z')))
        .mockResolvedValueOnce(json([]));

      await api(fetchFn).pullPendingMessagesJson();

      // One millisecond EARLY, once: this page may have been a keyset page cut inside it.
      expect(params(fetchFn.mock.calls[1]).get('after')).toBe('2025-12-31T23:59:59.999Z');
      expect(params(fetchFn.mock.calls[1]).has('cursor')).toBe(false);
      // ...and strict from then on.
      expect(params(fetchFn.mock.calls[2]).get('after')).toBe('2026-01-01T00:01:00.000Z');
      expect(
        warn.mock.calls.filter(([m]) => String(m).includes('predates the keyset form'))
      ).toHaveLength(1);
      warn.mockRestore();
    });

    /**
     * THE CLIENT AGAINST A FAITHFUL KEYSET SERVER, at every page size: an in-memory queue answering
     * exactly as `pullMessages` does (rows strictly after the token's (instant, id), a byte-ish cap
     * by row count, the end marker only on a short read), with rows acknowledged and inserted
     * between two pages. The server's own SQL is proved on PostgreSQL
     * (`messaging.pull-keyset.integration.spec.ts`); this pins what the client does with the answer.
     */
    it.each([1, 2, 3, 7, 500])(
      'lists every row exactly once when the server caps a page at %i, under churn',
      async (limit) => {
        type Row = { id: string; createdAt: string; micros: number };
        // Rows sharing an instant (tie groups of 3), many inside one millisecond.
        let queue: Row[] = Array.from({ length: 40 }, (_, i) => ({
          id: `r${String(i).padStart(3, '0')}`,
          createdAt: '2026-01-01T00:00:00.000Z',
          micros: Math.floor(i / 3) * 7,
        }));
        const key = (r: Row) => `${String(r.micros).padStart(9, '0')}|${r.id}`;
        const sorted = () => [...queue].sort((a, b) => (key(a) < key(b) ? -1 : 1));
        let served = 0;
        const fetchFn = vi.fn().mockImplementation(async (url: string) => {
          const q = new URL(url).searchParams;
          const asked = Number(q.get('limit'));
          const from = q.get('cursor');
          const after = from && from !== 'start' ? from.slice('k1.'.length) : null;
          const rest = sorted().filter((r) => after === null || key(r) > after);
          // `limit` stands for the server's own cap (rows or bytes): it may answer fewer than asked.
          const rows = rest.slice(0, Math.min(asked, limit));
          const headers: Record<string, string> = {};
          if (rows.length > 0) headers['X-Pull-Cursor'] = `k1.${key(rows[rows.length - 1])}`;
          if (rows.length === rest.length) headers['X-Pull-End'] = '1';
          served += 1;
          // Between two pages: the device acks the first page's rows; a row lands ahead of the cursor.
          if (served === 1 && rows.length > 0) {
            const acked = new Set(rows.map((r) => r.id));
            queue = queue.filter((r) => !acked.has(r.id));
            queue.push({ id: 'zz-late', createdAt: 'x', micros: 10_000 });
          }
          return withHeaders(rows, headers);
        });
        const seen: string[] = [];

        await api(fetchFn).pullPendingMessagesJson({
          onPage: (rows) => void seen.push(...(rows as Row[]).map((r) => r.id)),
        });

        expect(new Set(seen).size).toBe(seen.length);
        // A pull that fits in ONE page ends before the row lands: it is the next pull's. Any
        // longer pull meets it ahead of its cursor, in order, once.
        expect(seen.includes('zz-late')).toBe(limit < 40);
        expect(seen).toHaveLength(limit < 40 ? 41 : 40);
      }
    );
  });

  it('abandons a page that goes silent, then asks a smaller one', async () => {
    vi.useFakeTimers();
    try {
      // A server that never answers at all: the deadline fires on every attempt, the halving runs
      // its full ladder, and the pull ends by REPORTING rather than by hanging. The deadline is a
      // hang-guard here, not the thing deciding how big a page may be - that is the server's byte
      // budget, and the client's halving when the server is older than it.
      const fetchFn = vi.fn().mockImplementation(
        (_url: string, init: { signal: AbortSignal }) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
          })
      );

      const pending = api(fetchFn).pullPendingMessagesJson({ stallTimeoutMs: 1_000 });
      // The failure is NAMED, not just counted: nothing had begun to arrive, which is the one cause
      // asking a smaller page can fix.
      const assertion = expect(pending).rejects.toThrow('no response head');
      await vi.advanceTimersByTimeAsync(20_000);
      await assertion;
      // Nine attempts, bounded by the ladder and not by a retry counter anyone has to maintain.
      expect(fetchFn).toHaveBeenCalledTimes(9);
    } finally {
      vi.useRealTimers();
    }
  });
});
