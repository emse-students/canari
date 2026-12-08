import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('$lib/utils/sessionLog', () => ({ appendLog: () => {} }));
vi.mock('$lib/mls-client/mlsDeliveryHttp', () => ({
  resolveMlsPublicUrls: () => ({ historyUrl: 'https://chat.example' }),
}));
const apiFetch = vi.fn();
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: (...a: unknown[]) => apiFetch(...a) }));

import { ApiRefusalError } from './apiRefusalError';
import { createCallCloudflareApi } from './callCloudflareApi';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

beforeEach(() => apiFetch.mockReset());

describe('createCallCloudflareApi', () => {
  it('opens the seat with the room token and answers the proxy body', async () => {
    apiFetch.mockResolvedValue(json(200, { sessionId: 's1', others: 2 }));
    const api = createCallCloudflareApi('room-1', 'tok');
    expect(await api.openSession()).toEqual({ sessionId: 's1', others: 2 });
    const [url, init] = apiFetch.mock.calls[0];
    expect(url).toBe('https://chat.example/api/calls/sfu/session');
    expect(JSON.parse(init.body)).toEqual({ roomId: 'room-1', roomToken: 'tok' });
  });

  it('pushes local tracks and pulls remote ones in the shapes the proxy reads', async () => {
    apiFetch.mockImplementation(async () => json(200, {}));
    const api = createCallCloudflareApi('room-1', 'tok');
    await api.pushTracks('s1', { type: 'offer', sdp: 'o' }, [{ mid: '0', trackName: 'audio-0' }]);
    await api.pullTracks('s1', [{ sessionId: 's2', trackName: 'audio-0' }]);
    expect(JSON.parse(apiFetch.mock.calls[0][1].body).tracks).toEqual([
      { location: 'local', mid: '0', trackName: 'audio-0' },
    ]);
    const pull = JSON.parse(apiFetch.mock.calls[1][1].body);
    expect(pull.tracks).toEqual([{ location: 'remote', sessionId: 's2', trackName: 'audio-0' }]);
    expect(pull.sessionDescription).toBeUndefined();
  });

  it('reads the roster from the query and renegotiates with PUT', async () => {
    apiFetch.mockImplementation(async () => json(200, { participants: [], others: 0 }));
    const api = createCallCloudflareApi('room-1', 'tok');
    await api.roster();
    expect(apiFetch.mock.calls[0][0]).toBe(
      'https://chat.example/api/calls/sfu/roster?roomId=room-1'
    );
    expect(apiFetch.mock.calls[0][1].method).toBe('GET');
    await api.renegotiate('s1', { type: 'answer', sdp: 'a' });
    expect(apiFetch.mock.calls[1][1].method).toBe('PUT');
  });

  it('throws the typed refusal, its code from the body, on a full room', async () => {
    apiFetch.mockResolvedValue(json(409, { code: 'GROUP_CALL_ROOM_FULL' }));
    const err = await createCallCloudflareApi('r', 't')
      .openSession()
      .catch((e) => e);
    expect(err).toBeInstanceOf(ApiRefusalError);
    expect(err.status).toBe(409);
    expect(err.code).toBe('GROUP_CALL_ROOM_FULL');
  });
});
