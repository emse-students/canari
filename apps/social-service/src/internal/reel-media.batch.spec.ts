import type { HttpService } from '@nestjs/axios';
import { of } from 'rxjs';
import { PURGE_BATCH_SIZE, purgeChatReelMedia, purgeReelMedia } from './reel-media';

/** The host WAF refuses a JSON body of more than this many leaves (request-body-ceiling.md). */
const WAF_LEAF_LIMIT = 1000;

/** Leaves of a purge body: two per item, plus every scalar sibling (`reason`). */
const leavesOf = (body: { items: unknown[] } & Record<string, unknown>): number =>
  body.items.length * 2 + Object.keys(body).length - 1;

function recordingHttp() {
  const bodies: Array<{ items: Array<{ mediaId: string }> } & Record<string, unknown>> = [];
  const http = {
    post: (_url: string, body: (typeof bodies)[number]) => {
      bodies.push(body);
      return of({
        data: { results: Object.fromEntries(body.items.map((i) => [i.mediaId, 'deleted'])) },
      });
    },
  } as unknown as HttpService;
  return { http, bodies };
}

const items = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ mediaId: `m${i}`, ownerId: 'o' }));

describe('the purge client batches under the WAF leaf ceiling', () => {
  it('sends a reel purge of 1000 items in bodies of at most 1000 leaves, reason included', async () => {
    const { http, bodies } = recordingHttp();
    await purgeReelMedia(http, items(1000), 'retention');
    expect(bodies.length).toBeGreaterThan(2);
    for (const body of bodies) {
      expect(body.items.length).toBeLessThanOrEqual(PURGE_BATCH_SIZE);
      expect(leavesOf(body)).toBeLessThanOrEqual(WAF_LEAF_LIMIT);
    }
    expect(bodies.reduce((n, b) => n + b.items.length, 0)).toBe(1000);
  });

  it('batches a chat-reel purge the same way', async () => {
    const { http, bodies } = recordingHttp();
    await purgeChatReelMedia(http, items(PURGE_BATCH_SIZE + 1));
    expect(bodies.map((b) => b.items.length)).toEqual([PURGE_BATCH_SIZE, 1]);
  });
});
