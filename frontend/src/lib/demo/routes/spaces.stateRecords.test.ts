// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { readOpenedState } from '$lib/utils/graine/stateReader';
import { resetStateAsks } from '$lib/utils/graine/stateReadLedger';
import type { StateRecordsAnswer } from '$lib/services/ChannelService';
import { matchRoute } from '../registry';
import './spaces';

/**
 * Every listing now reads the community's sealed state records. A request the demo has no fixture
 * for is an "unhandled request", which the screenshot tool counts as a demo gap and fails the shot
 * on (the visual diff of #5181 failed all 40 shots on exactly this line).
 */
describe('the demo answers the state records read', () => {
  const request = {
    method: 'GET',
    path: '/api/channels/workspace/d6000000-0000-4000-8000-000000000001/state-records',
    query: new URLSearchParams(),
    body: null,
  };

  it('has a fixture, with no record and the writer off', async () => {
    const hit = matchRoute(request);
    expect(hit).not.toBeNull();
    const answer = (await hit!.route.handle(request, hit!.params)) as StateRecordsAnswer;
    expect(answer).toEqual({
      writerEnabled: false,
      records: [],
      plainRevs: { community: 0, roles: 0, salons: {} },
    });
  });

  it('opens nothing and asks nobody, however often the list is read', async () => {
    resetStateAsks();
    const hit = matchRoute(request)!;
    let reads = 0;
    const asks: string[] = [];
    const deps = {
      userId: 'demo',
      storage: { getGraineSession: async () => null },
      deviceKey: () => 'k',
      engine: () => ({}) as never,
      api: {
        getStateRecords: async () => {
          reads++;
          return (await hit.route.handle(request, hit.params)) as StateRecordsAnswer;
        },
      },
      askForSeed: (id: string) => asks.push(id),
    };
    for (let i = 0; i < 3; i++) {
      const state = await readOpenedState('d6000000-0000-4000-8000-000000000001', deps);
      expect(state?.salons.size).toBe(0);
    }
    // One read per listing, never a loop: the read does not re-trigger itself.
    expect(reads).toBe(3);
    expect(asks).toEqual([]);
  });
});
