// @vitest-environment happy-dom
/**
 * THE FEED OPENING, counted the way the host in front of Canari counts: the distinct non-static last
 * path segments asked for (`utils/crawlBudget.ts`). A feed screen draws many cards that each need a
 * fact from another row - the post a bubble shares, the association a live is broadcast under - and
 * a card that reads its own row costs one distinct address per card.
 *
 * The REAL readers run here (`readPostCoalesced`, `getAssociationFromCatalogue`) over a counting
 * `apiFetch`. Reverting either to a read per card fails this file: 40 shared posts and 40 live cards
 * were 80 distinct addresses before the batch and the catalogue.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { distinctDynamicSegments, OPENING_CEILING } from '$lib/utils/crawlBudget';

const requests = vi.hoisted(() => ({ list: [] as Array<{ method?: string; url: string }> }));

vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  isVersionVerdictSettled: () => true,
  awaitVersionFirstAttempt: vi.fn(async () => undefined),
  refreshAppVersionCheck: vi.fn(),
  serverLiveReplaysMode: () => 'off',
  serverRankedFeeds: () => false,
}));

vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string, init?: { method?: string; body?: string }) => {
    requests.list.push({ method: init?.method, url });
    const json = (value: unknown) =>
      new Response(JSON.stringify(value), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    if (url.endsWith('/api/posts/by-ids')) {
      const { ids } = JSON.parse(String(init?.body)) as { ids: string[] };
      return json({
        results: Object.fromEntries(ids.map((id) => [id, { post: { id, content: 'x' } }])),
      });
    }
    if (url.includes('/api/associations?')) {
      return json(
        Array.from({ length: 40 }, (_, i) => ({ id: `assoc-${i}`, name: `A${i}`, slug: `a${i}` }))
      );
    }
    // A per-row read: the answer is irrelevant, the address is what is counted.
    return json({ id: url.split('/').pop(), content: 'x' });
  }),
}));

import { readPostCoalesced } from '$lib/posts/postReadBatch';
import { getAssociationFromCatalogue, invalidateAssociationDirectory } from '$lib/associations/api';
import { resetPostsByIdsRouteMemory } from '$lib/posts/api';

beforeEach(() => {
  requests.list = [];
  resetPostsByIdsRouteMemory();
  invalidateAssociationDirectory();
});

describe('the feed opening - request budget', () => {
  it('40 shared-post previews of one screen cost at most the ceiling', async () => {
    const ids = Array.from({ length: 40 }, (_, i) => `post-${i}`);
    await Promise.all(ids.map((id) => readPostCoalesced(id)));
    expect(requests.list.length).toBeGreaterThan(0);
    expect(distinctDynamicSegments(requests.list).length).toBeLessThanOrEqual(OPENING_CEILING);
    expect(requests.list.filter((r) => r.url.endsWith('/api/posts/by-ids'))).toHaveLength(1);
  });

  it('40 live cards resolve their association from ONE catalogue read', async () => {
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => getAssociationFromCatalogue(`assoc-${i}`))
    );
    expect(distinctDynamicSegments(requests.list).length).toBeLessThanOrEqual(OPENING_CEILING);
    expect(requests.list.filter((r) => r.url.includes('/api/associations?'))).toHaveLength(1);
  });

  it('the whole feed opening (posts and live cards together) stays under the ceiling', async () => {
    await Promise.all([
      ...Array.from({ length: 40 }, (_, i) => readPostCoalesced(`post-${i}`)),
      ...Array.from({ length: 40 }, (_, i) => getAssociationFromCatalogue(`assoc-${i}`)),
    ]);
    expect(distinctDynamicSegments(requests.list).length).toBeLessThanOrEqual(OPENING_CEILING);
  });
});
