import { describe, expect, it, vi } from 'vitest';
import type { TrackedRequest } from '$lib/stores/connectivity.svelte';
import { TransportFailureError } from '$lib/utils/transportFailure';
import { createTrackedFetch } from './trackedFetchCore';

function tracker() {
  const settled: string[] = [];
  const request: TrackedRequest = {
    answered: () => settled.push('answered'),
    unproven: () => settled.push('unproven'),
    failed: (e) => settled.push(e instanceof TransportFailureError ? 'failed:transport' : 'failed'),
    suspended: () => settled.push('suspended'),
  };
  const trackRequest = vi.fn(() => request);
  return { settled, trackRequest, source: () => ({ trackRequest }) };
}

describe('createTrackedFetch counts with the tracker it is given, not with the page store', () => {
  it('settles an answered request on the given tracker', async () => {
    const t = tracker();
    const fetchImpl = (async () =>
      new Response('{}', {
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch;
    const res = await createTrackedFetch(t.source)(fetchImpl, '/api/x', { method: 'GET' });
    expect(res.status).toBe(200);
    expect(t.trackRequest).toHaveBeenCalledTimes(1);
    expect(t.settled).toEqual(['answered']);
  });

  it('settles a transport failure as failed, re-raised typed', async () => {
    const t = tracker();
    const fetchImpl = (async () => {
      throw new TypeError('network down');
    }) as unknown as typeof fetch;
    await expect(
      createTrackedFetch(t.source)(fetchImpl, '/api/x', { method: 'GET' })
    ).rejects.toBeInstanceOf(TransportFailureError);
    expect(t.settled).toEqual(['failed:transport']);
  });

  it('reads the tracker at each request, so an environment installed later is the one that counts', async () => {
    const first = tracker();
    const second = tracker();
    let current = first;
    const doFetch = createTrackedFetch(() => current.source());
    const fetchImpl = (async () => {
      throw new TypeError('x');
    }) as unknown as typeof fetch;
    await doFetch(fetchImpl, '/a', {}).catch(() => undefined);
    current = second;
    await doFetch(fetchImpl, '/a', {}).catch(() => undefined);
    expect(first.settled).toHaveLength(1);
    expect(second.settled).toHaveLength(1);
  });
});
