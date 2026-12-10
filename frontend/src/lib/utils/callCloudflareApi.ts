/**
 * The Cloudflare relay's proxy, over HTTP (WP-GC4 client): the {@link CallCloudflareApi} the
 * Cloudflare leg reads, one request per method, to chat-delivery's `/api/calls/sfu/*`. The app
 * secret never leaves the server; the client holds only its room token and its session id.
 *
 * A non-2xx THROWS the typed refusal (`ApiRefusalError`: status, code, reason from the body), so the
 * owner words a full room (`GROUP_CALL_ROOM_FULL`) or an unavailable relay
 * (`GROUP_CALL_RELAY_UNAVAILABLE`) from the code, never from the message.
 */
import { resolveMlsPublicUrls } from '$lib/mls-client/mlsDeliveryHttp';
import type { CallCloudflareApi } from '$lib/services/callCloudflareLeg';
import { refusalFromResponse } from '$lib/utils/apiRefusalError';
import { apiFetch } from '$lib/utils/apiFetch';
import { appendLog } from '$lib/utils/sessionLog';

/** The Cloudflare proxy for one room, authorised by the room token `initiate`/`room-token` gave. */
export function createCallCloudflareApi(roomId: string, roomToken: string): CallCloudflareApi {
  const { historyUrl } = resolveMlsPublicUrls();
  const call = async <T>(
    method: 'GET' | 'POST' | 'PUT',
    path: string,
    body?: unknown,
    query?: Record<string, string>
  ): Promise<T> => {
    const url = new URL(`/api/calls/sfu/${path}`, historyUrl);
    for (const [k, v] of Object.entries(query ?? {})) url.searchParams.set(k, v);
    appendLog(`[Call] [cf] ${method} ${path}`);
    const res = await apiFetch(url.toString(), {
      method,
      credentials: 'include',
      headers: body === undefined ? undefined : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (!res.ok) {
      const refusal = await refusalFromResponse(res, `calls/sfu/${path}`);
      appendLog(`[Call] [cf] ERROR ${method} ${path} refused: ${refusal.message}`);
      throw refusal;
    }
    return (await res.json()) as T;
  };
  return {
    openSession: () => call('POST', 'session', { roomId, roomToken }),
    pushTracks: (sessionId, offer, tracks) =>
      call('POST', 'tracks', {
        roomId,
        sessionId,
        sessionDescription: offer,
        tracks: tracks.map((t) => ({ location: 'local', mid: t.mid, trackName: t.trackName })),
      }),
    pullTracks: (sessionId, tracks) =>
      call('POST', 'tracks', {
        roomId,
        sessionId,
        tracks: tracks.map((t) => ({
          location: 'remote',
          sessionId: t.sessionId,
          trackName: t.trackName,
        })),
      }),
    renegotiate: (sessionId, answer) =>
      call('PUT', 'renegotiate', { roomId, sessionId, sessionDescription: answer }),
    roster: () => call('GET', 'roster', undefined, { roomId }),
    leave: (sessionId) => call('POST', 'leave', { roomId, sessionId }),
  };
}
