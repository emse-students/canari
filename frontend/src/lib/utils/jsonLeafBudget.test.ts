// @vitest-environment happy-dom
import {
  JSON_BODY_LEAF_BUDGET,
  JsonBodyLeafBudgetError,
  assertJsonLeafBudget,
  chunkForLeafBudget,
  PACKED_BODY_KEY,
  packWhenOverBudget,
  countJsonLeaves,
} from '$lib/utils/jsonLeafBudget';
import { trackedFetch } from '$lib/utils/trackedFetch';

/**
 * THE EDGE WAF REFUSES A JSON BODY OF MORE THAN 1000 LEAF VALUES with an HTML 403 before any service
 * sees it (2026-12-09, minesweeper first). The guard refuses it HERE, typed, so the request that
 * can never pass is not sent and is not mistaken for an auth failure.
 */
const ids = (n: number) => JSON.stringify({ ids: Array.from({ length: n }, (_, i) => `id-${i}`) });

describe('countJsonLeaves', () => {
  it('counts strings, numbers, booleans and null, never objects or arrays', () => {
    expect(countJsonLeaves({ a: 1, b: ['x', true, null], c: { d: 'y' }, e: [] })).toBe(5);
  });
});

describe('assertJsonLeafBudget', () => {
  it('lets a body at the budget through and refuses the next leaf, typed', () => {
    expect(() => assertJsonLeafBudget('POST', '/x', ids(JSON_BODY_LEAF_BUDGET))).not.toThrow();
    const err = (() => {
      try {
        assertJsonLeafBudget('POST', '/x?q=1', ids(JSON_BODY_LEAF_BUDGET + 1));
      } catch (e) {
        return e;
      }
    })();
    expect(err).toBeInstanceOf(JsonBodyLeafBudgetError);
    expect((err as JsonBodyLeafBudgetError).leaves).toBe(JSON_BODY_LEAF_BUDGET + 1);
    expect((err as JsonBodyLeafBudgetError).endpoint).toBe('POST /x');
  });

  it('keeps the true wall of 1000 out of reach with a margin', () => {
    expect(JSON_BODY_LEAF_BUDGET).toBeLessThan(1000);
    expect(JSON_BODY_LEAF_BUDGET).toBeGreaterThanOrEqual(900);
  });

  it('skips a non-string body, a short body and a body that is not JSON', () => {
    expect(() => assertJsonLeafBudget('POST', '/x', new Blob(['x']))).not.toThrow();
    expect(() => assertJsonLeafBudget('POST', '/x', undefined)).not.toThrow();
    expect(() => assertJsonLeafBudget('POST', '/x', 'a,'.repeat(5000))).not.toThrow();
  });

  it('logs the endpoint and the count when it refuses', () => {
    const error = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(() => assertJsonLeafBudget('PUT', '/y', ids(JSON_BODY_LEAF_BUDGET + 5))).toThrow();
    expect(error).toHaveBeenCalledWith(expect.stringContaining('PUT /y'));
    expect(error).toHaveBeenCalledWith(expect.stringContaining(String(JSON_BODY_LEAF_BUDGET + 5)));
    error.mockRestore();
  });
});

describe('chunkForLeafBudget', () => {
  it('gives chunks whose serialized body always fits the budget', () => {
    const items = Array.from({ length: 2500 }, (_, i) => ({ a: `a${i}`, b: i, c: true }));
    const chunks = chunkForLeafBudget(items, 3);
    expect(chunks.flat()).toHaveLength(2500);
    for (const part of chunks) {
      expect(countJsonLeaves({ entries: part })).toBeLessThanOrEqual(JSON_BODY_LEAF_BUDGET);
    }
    expect(chunkForLeafBudget([], 1)).toEqual([]);
  });
});

describe('trackedFetch applies the guard before sending', () => {
  it('never calls the transport for an over-budget body', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchImpl = vi.fn(async () => new Response('{}'));
    await expect(
      trackedFetch(fetchImpl as unknown as typeof fetch, '/z', {
        method: 'POST',
        body: ids(JSON_BODY_LEAF_BUDGET + 1),
      })
    ).rejects.toBeInstanceOf(JsonBodyLeafBudgetError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

/** `n` answers of one leaf each: the shape of a long form, which is what the audit found. */
const answersOf = (n: number) =>
  Object.fromEntries(Array.from({ length: n }, (_, i) => [`q${i}`, 'x']));

describe('packWhenOverBudget: the old shape while it fits, one text leaf above', () => {
  it('passes a body at the budget through and packs the next leaf, losing nothing', () => {
    const fits = { answers: answersOf(JSON_BODY_LEAF_BUDGET) };
    expect(packWhenOverBudget(fits, 't')).toBe(fits);
    const over = { answers: answersOf(JSON_BODY_LEAF_BUDGET + 1) };
    const packed = packWhenOverBudget(over, 't') as Record<string, string>;
    expect(Object.keys(packed)).toEqual([PACKED_BODY_KEY]);
    expect(JSON.parse(packed[PACKED_BODY_KEY])).toEqual(over);
    expect(countJsonLeaves(packed)).toBe(1);
  });

  it('logs the call that was packed', () => {
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    packWhenOverBudget({ answers: answersOf(JSON_BODY_LEAF_BUDGET + 1) }, 'theCall');
    const lines = [...info.mock.calls, ...log.mock.calls].flat().join(' ');
    expect(lines).toContain('theCall');
    info.mockRestore();
    log.mockRestore();
  });
});

describe('the four bodies of the audit are sent whole and under the wall', () => {
  /** The body a call put on the wire, and whether the guard would have refused it. */
  function sent(fetchSpy: ReturnType<typeof vi.fn>) {
    const body = (fetchSpy.mock.calls[0][1] as RequestInit).body as string;
    return {
      raw: JSON.parse(body) as Record<string, unknown>,
      leaves: countJsonLeaves(JSON.parse(body)),
    };
  }

  it('a public form submit of 1001 answers travels packed; 990 travels as before', async () => {
    const { submitPublicForm } = await import('$lib/forms/api');
    for (const [n, packed] of [
      [JSON_BODY_LEAF_BUDGET - 1, false],
      [JSON_BODY_LEAF_BUDGET + 1, true],
    ] as const) {
      const fetchSpy = vi.fn(async () => new Response('{}'));
      vi.stubGlobal('fetch', fetchSpy);
      await submitPublicForm('f1', { answers: answersOf(n), website: '' });
      const { raw, leaves } = sent(fetchSpy);
      expect(PACKED_BODY_KEY in raw).toBe(packed);
      expect(leaves).toBeLessThanOrEqual(JSON_BODY_LEAF_BUDGET);
      vi.unstubAllGlobals();
    }
  });

  it('an availability of 200 lines and 100 closures (1000 leaves) is packed', async () => {
    const fetchSpy = vi.fn(async (_url: string, _init: RequestInit) => new Response('{}'));
    vi.resetModules();
    vi.doMock('$lib/utils/apiFetch', () => ({ apiFetch: fetchSpy }));
    vi.doMock('$lib/utils/apiUrl', () => ({ socialUrl: () => 'http://social' }));
    const { setAvailability } = await import('$lib/bookings/api');
    const lines = Array.from({ length: 200 }, () => ({
      weekday: 1,
      onDate: null,
      startTime: '08:00',
      endTime: '09:00',
    }));
    const closures = Array.from({ length: 100 }, () => ({
      fromDate: '2027-01-01',
      toDate: '2027-01-02',
    }));
    await setAvailability('r1', lines, closures);
    const { raw, leaves } = sent(fetchSpy);
    expect(leaves).toBe(1);
    expect(JSON.parse(raw[PACKED_BODY_KEY] as string)).toEqual({ lines, exceptions: closures });
    vi.doUnmock('$lib/utils/apiFetch');
    vi.doUnmock('$lib/utils/apiUrl');
  });
});
