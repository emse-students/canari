// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest';
import { mintSocketTicket } from '$lib/mls-client/socketTicket';
import { matchRoute } from '../registry';
import './session';

/**
 * The socket ticket mint (#5424) had no fixture: every visual-diff shot logged "unhandled request
 * POST /api/auth/socket-ticket" and the shoot failed on it. The client's own mint is run against the
 * fixture, so a change of the answer's shape on either side fails here.
 */
describe('the demo answers the socket ticket mint', () => {
  it('has a POST fixture, and no other method answers it', () => {
    const request = {
      method: 'POST',
      path: '/api/auth/socket-ticket',
      query: new URLSearchParams(),
      body: { deviceId: 'd' },
    };
    expect(matchRoute(request)).not.toBeNull();
    expect(matchRoute({ ...request, method: 'GET' })).toBeNull();
  });

  it('gives the client a ticket it accepts', async () => {
    const fetchImpl = (async (_url: unknown, init?: RequestInit) => {
      const hit = matchRoute({
        method: init?.method ?? 'GET',
        path: '/api/auth/socket-ticket',
        query: new URLSearchParams(),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(
        JSON.stringify(hit ? await hit.route.handle({} as never, hit.params) : {}),
        {
          status: hit ? 200 : 404,
        }
      );
    }) as typeof fetch;
    expect(await mintSocketTicket('token', 'device-1', fetchImpl)).toBe('demo-socket-ticket');
  });
});
