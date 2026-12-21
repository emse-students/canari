// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi, type MockInstance } from 'vitest';
import {
  activeOriginSlot,
  activeOriginUrl,
  activeSocketUrl,
  decideOrigin,
  ensureOriginDecided,
  noteTransportFailure,
  resetOriginChoiceForTests,
  setOriginPairForTests,
} from './originChoice';
import { apiServiceOrigins, resolveServiceUrl } from './apiUrl';
import { createRoutedFetch } from './fetchRouting';
import { TransportFailureError } from './transportFailure';

const PRIMARY = 'https://canari.emse.fr';
const FALLBACK = 'https://canari-emse.fr';
const PAIR = { primary: PRIMARY, fallback: FALLBACK };

type Answer = 'transport' | number | 'not-json';

/** A fetch whose answer per ORIGIN is scripted; records every URL it was asked. */
function scripted(answers: Record<string, Answer>) {
  const asked: string[] = [];
  const impl = vi.fn(async (input: RequestInfo | URL) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    asked.push(url);
    const origin = new URL(url).origin;
    const answer = answers[origin];
    if (answer === 'transport') throw new TransportFailureError(new TypeError('Failed to fetch'));
    if (answer === 'not-json') return new Response('<html>portal</html>', { status: 200 });
    return new Response(JSON.stringify({ version: '1' }), { status: answer ?? 200 });
  });
  return { impl: impl as unknown as typeof fetch, asked };
}

let warn: MockInstance<typeof console.warn>;
let info: MockInstance<typeof console.info>;

beforeEach(() => {
  resetOriginChoiceForTests();
  setOriginPairForTests(PAIR);
  warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
  info = vi.spyOn(console, 'info').mockImplementation(() => {});
});

afterEach(() => {
  resetOriginChoiceForTests();
  vi.restoreAllMocks();
});

describe('decideOrigin - when the app leaves the primary', () => {
  it('switches to the fallback on a TRANSPORT failure of the primary, proved by its /api/version', async () => {
    const f = scripted({ [PRIMARY]: 'transport', [FALLBACK]: 200 });

    expect(await decideOrigin('cold-start', { fetchImpl: f.impl })).toBe('fallback');

    expect(activeOriginSlot()).toBe('fallback');
    expect(f.asked).toEqual([`${PRIMARY}/api/version`, `${FALLBACK}/api/version`]);
    // The switch ACCUSES: WARN, naming the primary's error class and the reason.
    const line = warn.mock.calls.map((c) => String(c[0])).join('\n');
    expect(line).toContain('FALLBACK origin chosen (cold-start)');
    expect(line).toContain('transport failure: TypeError');
  });

  it('does NOT switch on an HTTP 5xx: a status is an answer, the primary is up', async () => {
    for (const status of [500, 502, 503, 404]) {
      resetOriginChoiceForTests();
      setOriginPairForTests(PAIR);
      const f = scripted({ [PRIMARY]: status, [FALLBACK]: 200 });

      expect(await decideOrigin('transport-failure', { fetchImpl: f.impl })).toBe('primary');

      // The fallback is not even asked.
      expect(f.asked).toEqual([`${PRIMARY}/api/version`]);
    }
  });

  it('does not switch to a fallback that does not answer /api/version with a 2xx JSON body', async () => {
    for (const fallback of [502, 'transport', 'not-json'] as const) {
      resetOriginChoiceForTests();
      setOriginPairForTests(PAIR);
      const f = scripted({ [PRIMARY]: 'transport', [FALLBACK]: fallback });

      expect(await decideOrigin('cold-start', { fetchImpl: f.impl })).toBe('primary');
    }
    expect(warn.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'neither origin answered'
    );
  });

  it('a resume re-probes the PRIMARY first and returns to it, at INFO', async () => {
    await decideOrigin('cold-start', {
      fetchImpl: scripted({ [PRIMARY]: 'transport', [FALLBACK]: 200 }).impl,
    });
    expect(activeOriginSlot()).toBe('fallback');

    const back = scripted({ [PRIMARY]: 200, [FALLBACK]: 200 });
    expect(await decideOrigin('resume', { fetchImpl: back.impl })).toBe('primary');

    expect(back.asked).toEqual([`${PRIMARY}/api/version`]);
    expect(info.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'back on the primary origin (resume)'
    );
  });

  it('a resume with the primary still down stays on the fallback, and says so again', async () => {
    const down = scripted({ [PRIMARY]: 'transport', [FALLBACK]: 200 });
    await decideOrigin('cold-start', { fetchImpl: down.impl });
    warn.mockClear();

    expect(await decideOrigin('resume', { fetchImpl: down.impl })).toBe('fallback');
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('is a no-op for a build with no fallback (an alpha, the web)', async () => {
    setOriginPairForTests(null);
    const f = scripted({ [PRIMARY]: 'transport' });
    expect(await decideOrigin('cold-start', { fetchImpl: f.impl })).toBe('primary');
    expect(f.asked).toEqual([]);
    expect(await ensureOriginDecided()).toBe('primary');
  });

  it('is single flight: two callers share one pair of probes', async () => {
    const f = scripted({ [PRIMARY]: 'transport', [FALLBACK]: 200 });
    const [a, b] = await Promise.all([
      decideOrigin('resume', { fetchImpl: f.impl }),
      decideOrigin('transport-failure', { fetchImpl: f.impl }),
    ]);
    expect([a, b]).toEqual(['fallback', 'fallback']);
    expect(f.asked).toHaveLength(2);
  });
});

describe('every consumer follows the choice', () => {
  async function onFallback(): Promise<void> {
    await decideOrigin('cold-start', {
      fetchImpl: scripted({ [PRIMARY]: 'transport', [FALLBACK]: 200 }).impl,
    });
    expect(activeOriginSlot()).toBe('fallback');
  }

  it('REST and media: resolveServiceUrl maps the baked primary under Tauri, not on the web', async () => {
    expect(resolveServiceUrl(PRIMARY, '', true)).toBe(PRIMARY);
    await onFallback();
    expect(resolveServiceUrl(PRIMARY, '', true)).toBe(FALLBACK);
    expect(resolveServiceUrl(`${PRIMARY}/`, '', true)).toBe(FALLBACK);
    // The web keeps the page's own origin: a browser cannot change origin.
    expect(resolveServiceUrl(PRIMARY, '', false)).toBe(window.location.origin);
  });

  it('the first-party origin list (fetch routing) names the chosen origin', async () => {
    const baked = {
      core: PRIMARY,
      social: PRIMARY,
      gateway: PRIMARY,
      delivery: PRIMARY,
      media: PRIMARY,
    };
    expect(apiServiceOrigins({ tauri: true, baked })).toEqual([PRIMARY]);
    await onFallback();
    expect(apiServiceOrigins({ tauri: true, baked })).toEqual([FALLBACK]);
  });

  it('the WebSocket: wss primary becomes wss fallback, only while on the fallback', async () => {
    expect(activeSocketUrl(`wss://canari.emse.fr/api/ws`)).toBe('wss://canari.emse.fr/api/ws');
    await onFallback();
    expect(activeSocketUrl('wss://canari.emse.fr/api/ws?x=1')).toBe(
      'wss://canari-emse.fr/api/ws?x=1'
    );
    expect(activeSocketUrl('wss://elsewhere.example/api/ws')).toBe(
      'wss://elsewhere.example/api/ws'
    );
    expect(activeOriginUrl(`${PRIMARY}/api/a?b=1`)).toBe(`${FALLBACK}/api/a?b=1`);
  });

  it('the routed fetch maps a base URL captured BEFORE the choice, for a string and for a Request', async () => {
    const native = vi.fn(async (_input: RequestInfo | URL) => new Response('{}'));
    const plugin = vi.fn(async (_input: RequestInfo | URL) => new Response('{}'));
    const routed = createRoutedFetch(
      native as unknown as typeof fetch,
      plugin as unknown as typeof fetch,
      () => apiServiceOrigins({ tauri: true, baked: { core: PRIMARY } })
    );
    await onFallback();

    await routed(`${PRIMARY}/api/posts`);
    await routed(new Request(`${PRIMARY}/api/media/limits`));

    const urls = [...native.mock.calls, ...plugin.mock.calls].map((c) => {
      const input = c[0] as string | Request;
      return typeof input === 'string' ? input : input.url;
    });
    expect(urls).toEqual([`${FALLBACK}/api/posts`, `${FALLBACK}/api/media/limits`]);
  });

  it('a transport failure of a request to the primary re-opens the choice; a 502 does not', async () => {
    const probes = scripted({ [PRIMARY]: 'transport', [FALLBACK]: 200 });
    const native = vi.fn(async () => {
      throw new TypeError('Failed to fetch');
    });
    const plugin = vi.fn(async () => new Response('', { status: 502 }));
    const routed = createRoutedFetch(
      native as unknown as typeof fetch,
      plugin as unknown as typeof fetch,
      () => []
    );
    // A POST goes to the plugin and answers 502: an answer, nothing re-opens.
    await routed(`${PRIMARY}/api/x`, { method: 'POST', body: '{}' });
    expect(activeOriginSlot()).toBe('primary');

    // A read goes to the native stack here (first party) and gets no answer.
    const dead = createRoutedFetch(
      native as unknown as typeof fetch,
      plugin as unknown as typeof fetch,
      () => [PRIMARY]
    );
    await expect(dead(`${PRIMARY}/api/x`)).rejects.toBeInstanceOf(TypeError);
    await decideOrigin('transport-failure', { fetchImpl: probes.impl });
    expect(activeOriginSlot()).toBe('fallback');
  });

  it('noteTransportFailure ignores a failure that was not addressed to the primary', () => {
    const f = scripted({ [PRIMARY]: 'transport', [FALLBACK]: 200 });
    noteTransportFailure('https://static.klipy.com/x', { pair: PAIR });
    expect(f.asked).toEqual([]);
  });
});
