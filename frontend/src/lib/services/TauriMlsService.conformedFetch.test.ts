import { beforeEach, describe, it, expect, vi } from 'vitest';

// The WebView's own `fetch` is captured when `fetchRouting.ts` is evaluated, so the stand-in must be
// installed before any import runs.
const webView = vi.hoisted(() => {
  const fn = vi.fn();
  globalThis.fetch = fn as unknown as typeof fetch;
  return fn;
});

vi.mock('$lib/services/WebMlsService', () => ({ WebMlsService: class {} }));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('@tauri-apps/plugin-http', () => ({ fetch: vi.fn() }));
vi.mock('@tauri-apps/plugin-websocket', () => ({ default: { connect: vi.fn() } }));

import { fetch as pluginFetch } from '@tauri-apps/plugin-http';
import { TauriMlsService } from './TauriMlsService';
import { apiServiceOrigins } from '$lib/utils/apiUrl';
import { isTransportFailure, TransportFailureError } from '$lib/utils/transportFailure';
import { testServiceEnvironment } from '$lib/mls-client/mlsServiceEnvironment.testkit';

/** The delivery client's `fetch`, as the service built it. */
function deliveryFetch(): typeof fetch {
  const svc = new TauriMlsService(testServiceEnvironment()) as unknown as {
    delivery: { f: typeof fetch };
  };
  return svc.delivery.f;
}

/** A Canari API origin, the condition on which a read leaves the plugin. */
const api = apiServiceOrigins()[0];

beforeEach(() => {
  vi.mocked(pluginFetch).mockReset();
  webView.mockReset();
});

/**
 * THE SECOND PLACE THE APP'S TRANSPORT IS CHOSEN. `hooks.client.ts` routes `window.fetch`; the
 * delivery client of `TauriMlsService` is built with its own, and it used to be the plugin alone -
 * which has no HTTP cache, so the `private, no-cache` per-group reads never answered 304 on a phone
 * (production 2027-01-01: 0 of 1 108 `users/:id/groups` reads).
 */
describe('TauriMlsService - the delivery client fetch', () => {
  it('sends a read to the WebView, which holds the HTTP cache', async () => {
    webView.mockResolvedValue(new Response('[]'));

    await deliveryFetch()(`${api}/api/mls/users/u/groups`, { headers: { Authorization: 'x' } });

    expect(webView).toHaveBeenCalledTimes(1);
    expect(pluginFetch).not.toHaveBeenCalled();
  });

  it('keeps a write on the plugin', async () => {
    vi.mocked(pluginFetch).mockResolvedValue(new Response('{}'));

    await deliveryFetch()(`${api}/api/mls/send`, { method: 'POST', body: '{}' });

    expect(pluginFetch).toHaveBeenCalledTimes(1);
    expect(webView).not.toHaveBeenCalled();
  });

  it("rejects the plugin's bare-string failure as a TransportFailureError", async () => {
    // A send on Android/iOS rejected with reqwest's bare string, which no consumer read as a network
    // failure (Mi 9T, 2026-10-14).
    const raw = `error sending request for url (${api}/api/mls/send)`;
    vi.mocked(pluginFetch).mockRejectedValue(raw);

    const failure = await deliveryFetch()(`${api}/api/mls/send`, { method: 'POST' }).catch(
      (e: unknown) => e
    );

    expect(failure).toBeInstanceOf(TransportFailureError);
    expect((failure as TransportFailureError).cause).toBe(raw);
    expect(isTransportFailure(failure)).toBe(true);
  });

  it("types a read's failure the same way", async () => {
    webView.mockRejectedValue(new TypeError('Failed to fetch'));

    const failure = await deliveryFetch()(`${api}/api/mls/users/u/groups`).catch((e: unknown) => e);

    expect(isTransportFailure(failure)).toBe(true);
  });
});
