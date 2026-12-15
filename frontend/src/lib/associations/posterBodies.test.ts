// @vitest-environment happy-dom
import { countJsonLeaves, JSON_BODY_LEAF_BUDGET } from '$lib/utils/jsonLeafBudget';

const sent = vi.hoisted(() => ({
  calls: [] as { url: string; init: RequestInit }[],
  oldServer: false,
  normalise: false,
  failOnCall: 0,
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init: RequestInit) => {
    sent.calls.push({ url, init });
    if (sent.failOnCall === sent.calls.length) return new Response('{}', { status: 500 });
    const body = JSON.parse(String(init.body)) as {
      entries?: unknown[];
      codes?: unknown[];
      layoutText?: string;
    };
    // An old server ignores `layoutText` and answers with the layout it already had.
    // The real server (poster.service keepCurrentBureaus) cuts non-member picks inside the bubbles
    // and the jsonb column reorders keys; every other top-level key is stored as sent.
    const normalised = (text: string) => {
      const l = JSON.parse(text) as { bubbles?: Record<string, unknown>[] };
      const { bubbles, ...rest } = l;
      return { bubbles: (bubbles ?? []).map((b) => ({ ...b, selectedBureau: [] })), ...rest };
    };
    const payload = sent.oldServer
      ? { layout: { old: true } }
      : sent.normalise && body.layoutText
        ? { layout: normalised(body.layoutText) }
        : body.layoutText
          ? { layout: JSON.parse(body.layoutText) }
          : body.entries
            ? body.entries
            : body.codes
              ? { added: body.codes.length, totalCodes: 7000 }
              : {};
    return new Response(JSON.stringify(payload), { status: 200 });
  }),
}));

import {
  PARTNERSHIP_CODES_MAX_PER_REQUEST,
  PartnershipCodesPartialError,
} from '$lib/associations/partnershipCodes';
import {
  addPartnershipCodes,
  PosterLayoutNotSavedError,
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
    sent.oldServer = false;
    sent.normalise = false;
    sent.failOnCall = 0;
  });

  it('a layout sent as text that the server did not store is a save error', async () => {
    const big = { nodes: Array.from({ length: 3000 }, (_, i) => ({ id: i, x: i, y: i })) };
    sent.oldServer = true;
    await expect(updatePosterProject('p1', { name: 'n', layout: big } as never)).rejects.toThrow(
      PosterLayoutNotSavedError
    );
  });

  it('a layout the server normalised (bureau picks cut, keys reordered) is still a saved layout', async () => {
    const bubbles = Array.from({ length: 800 }, (_, i) => ({
      assoId: `a${i}`,
      x: i,
      selectedBureau: ['u1', 'u2'],
    }));
    sent.normalise = true;
    const saved = await updatePosterProject('p1', {
      name: 'n',
      layout: { theme: 'dark', bubbles },
    } as never);
    expect(saved.layout?.bubbles).toHaveLength(800);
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

  it('sends 1200 codes in 3 ordered calls of at most the server cap', async () => {
    const codes = Array.from({ length: 1200 }, (_, i) => `CODE${i}`);
    const answer = await addPartnershipCodes('a1', 'c1', codes);
    expect(answer.added).toBe(1200);
    const sizes = sent.calls.map((c) => (JSON.parse(String(c.init.body)).codes as string[]).length);
    expect(sizes).toEqual([500, 500, 200]);
    expect(Math.max(...sizes)).toBeLessThanOrEqual(PARTNERSHIP_CODES_MAX_PER_REQUEST);
    const flat = sent.calls.flatMap((c) => JSON.parse(String(c.init.body)).codes as string[]);
    expect(flat).toEqual(codes);
  });

  it('a failure on the second call reports the count added so far', async () => {
    const codes = Array.from({ length: 1200 }, (_, i) => `CODE${i}`);
    sent.failOnCall = 2;
    const err = await addPartnershipCodes('a1', 'c1', codes).catch((e) => e);
    expect(err).toBeInstanceOf(PartnershipCodesPartialError);
    expect(err.added).toBe(500);
    expect(sent.calls).toHaveLength(2);
  });

  it('sends a carte and a layout over the budget as one text leaf', async () => {
    const big = { nodes: Array.from({ length: 3000 }, (_, i) => ({ id: i, x: i, y: i })) };
    await publishPosterProject('p1', big as never, 'fp');
    await updatePosterProject('p1', { name: 'n', layout: big } as never);
    expect(leavesOf(0)).toBe(2);
    expect(JSON.parse(JSON.parse(String(sent.calls[0].init.body)).carte)).toEqual(big);
    expect(leavesOf(1)).toBe(2);
    expect(JSON.parse(JSON.parse(String(sent.calls[1].init.body)).layoutText)).toEqual(big);
  });

  it('keeps the OLD shape a previous server reads when the body fits the budget', async () => {
    const small = { nodes: [{ id: 1, x: 1, y: 2 }] };
    await publishPosterProject('p1', small as never, 'fp');
    await updatePosterProject('p1', { name: 'n', layout: small } as never);
    const publish = JSON.parse(String(sent.calls[0].init.body));
    expect(publish.carte).toEqual(small);
    const patch = JSON.parse(String(sent.calls[1].init.body));
    expect(patch.layout).toEqual(small);
    expect(patch.layoutText).toBeUndefined();
  });
});
