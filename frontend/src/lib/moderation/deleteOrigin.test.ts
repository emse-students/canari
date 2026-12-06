/**
 * WHO ANSWERED A 404 ON A MODERATION DELETE: the page takes it as "already gone" only when the
 * APP's gateway said so. A proxy's HTML page, and a firewall page served as JSON, are the edge's:
 * the delete is not done. Both deletes (post and comment) read the origin from the body too
 * (`refusalOrigin`), as the header alone cannot tell a firewall's JSON from the gateway's.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiRefusalError } from '$lib/utils/apiRefusalError';

const answer = vi.hoisted(() => ({ res: null as Response | null }));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn(async () => answer.res) }));
vi.mock('$lib/admin/adminQueueCounts.svelte', () => ({ loadAdminQueueCounts: vi.fn() }));

import { deleteReportedComment } from './api';
import { deletePost } from '$lib/posts/api';

const html = () =>
  new Response('<html>Not found</html>', { status: 404, headers: { 'content-type': 'text/html' } });
const firewallJson = () =>
  new Response(
    JSON.stringify({ type: 'about:blank', title: 'Blocked', status: 404, detail: 'x' }),
    {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }
  );
const nest404 = () =>
  new Response(
    JSON.stringify({ statusCode: 404, message: 'Comment not found', error: 'Not Found' }),
    {
      status: 404,
      headers: { 'content-type': 'application/json' },
    }
  );

const deletes: [string, () => Promise<unknown>][] = [
  ['the comment delete', () => deleteReportedComment('c1')],
  ['the post delete', () => deletePost('p1')],
];

describe.each(deletes)('%s', (_name, run) => {
  beforeEach(() => {
    answer.res = null;
  });

  it("reads a proxy's HTML 404 as the edge's", async () => {
    answer.res = html();
    const error = (await run().catch((e: unknown) => e)) as ApiRefusalError;
    expect([error.status, error.origin]).toEqual([404, 'edge']);
  });

  it("reads a firewall's JSON 404 as the edge's", async () => {
    answer.res = firewallJson();
    const error = (await run().catch((e: unknown) => e)) as ApiRefusalError;
    expect([error.status, error.origin]).toEqual([404, 'edge']);
  });

  it("reads the app's own 404 as the gateway's", async () => {
    answer.res = nest404();
    const error = (await run().catch((e: unknown) => e)) as ApiRefusalError;
    expect([error.status, error.origin]).toEqual([404, 'gateway']);
  });
});
