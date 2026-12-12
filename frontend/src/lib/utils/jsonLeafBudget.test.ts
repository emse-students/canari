// @vitest-environment happy-dom
import {
  JSON_BODY_LEAF_BUDGET,
  JsonBodyLeafBudgetError,
  assertJsonLeafBudget,
  chunkForLeafBudget,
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

describe('the public guest calls, which run on a plain fetch, are guarded too', () => {
  it('refuses an over-budget public submit before it is sent', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const fetchSpy = vi.fn(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetchSpy);
    const { submitPublicForm } = await import('$lib/forms/api');
    const answers = Object.fromEntries(
      Array.from({ length: JSON_BODY_LEAF_BUDGET + 1 }, (_, i) => [`q${i}`, 'x'])
    );
    await expect(submitPublicForm('f1', { answers } as never)).rejects.toBeInstanceOf(
      JsonBodyLeafBudgetError
    );
    expect(fetchSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
  });
});
