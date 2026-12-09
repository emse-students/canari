// @vitest-environment happy-dom
import { countJsonLeaves, JSON_BODY_LEAF_BUDGET } from '$lib/utils/jsonLeafBudget';

const sent = vi.hoisted(() => ({ calls: [] as { url: string; init: RequestInit }[] }));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init: RequestInit) => {
    sent.calls.push({ url, init });
    const body = JSON.parse(String(init.body)) as { entries?: unknown[]; codes?: unknown[] };
    const payload = body.entries
      ? body.entries
      : body.codes
        ? { added: body.codes.length, totalCodes: 7000 }
        : {};
    return new Response(JSON.stringify(payload), { status: 200 });
  }),
}));

import {
  addPartnershipCodes,
  publishPosterProject,
  setPosterEntries,
  updatePosterProject,
} from '$lib/associations/api';

/**
 * EVERY LIST THE POSTER AND PARTNERSHIP SCREENS SEND grows with user data, and the edge WAF refuses a
 * JSON body of over 1000 leaf values: each is chunked or carried as text, and no body may exceed the
 * budget however long the list.
 */
const leavesOf = (i: number) => countJsonLeaves(JSON.parse(String(sent.calls[i].init.body)));

describe('poster and partnership bodies stay under the leaf budget', () => {
  beforeEach(() => {
    sent.calls = [];
  });

  it('splits 500 poster entries into several PUTs and returns every saved row', async () => {
    const entries = Array.from({ length: 500 }, (_, i) => ({
      associationId: `a${i}`,
      enabled: true,
      zoneId: `z${i}`,
    }));
    const saved = await setPosterEntries('p1', entries);
    expect(saved).toHaveLength(500);
    expect(sent.calls.length).toBeGreaterThan(1);
    for (let i = 0; i < sent.calls.length; i++) {
      expect(leavesOf(i)).toBeLessThanOrEqual(JSON_BODY_LEAF_BUDGET);
    }
  });

  it('splits 2500 codes, sums added and keeps the last total', async () => {
    const codes = Array.from({ length: 2500 }, (_, i) => `CODE${i}`);
    const answer = await addPartnershipCodes('a1', 'c1', codes);
    expect(answer).toEqual({ added: 2500, totalCodes: 7000 });
    expect(sent.calls.length).toBeGreaterThan(2);
    for (let i = 0; i < sent.calls.length; i++) {
      expect(leavesOf(i)).toBeLessThanOrEqual(JSON_BODY_LEAF_BUDGET);
    }
  });

  it('sends the carte and the layout as one text leaf, whatever the document', async () => {
    const big = { nodes: Array.from({ length: 3000 }, (_, i) => ({ id: i, x: i, y: i })) };
    await publishPosterProject('p1', big as never, 'fp');
    await updatePosterProject('p1', { name: 'n', layout: big } as never);
    expect(leavesOf(0)).toBe(2);
    expect(JSON.parse(JSON.parse(String(sent.calls[0].init.body)).carte)).toEqual(big);
    expect(leavesOf(1)).toBe(2);
    expect(JSON.parse(JSON.parse(String(sent.calls[1].init.body)).layoutText)).toEqual(big);
  });
});
