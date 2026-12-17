import { freezeClock } from './clock';
import { matchRoute, type DemoRequest } from './registry';
import './fakeApi';
import { Log } from '$lib/utils/Log';
import { DEMO_MARKER } from './marker';
import { DEMO_API_ORIGIN } from './origin';

/** Paths the app asks of its own origin that the demo answers; every other own-origin path is the dev server's. */
const API_PREFIXES = ['/api/', '/ws', '/media/'];

/** What the demo does with a request: answer it from the fixtures, let the page's own server serve it, or refuse it. */
export type Destination = 'fixture' | 'own-server' | 'foreign';

/**
 * Decides where a request goes. THE DEMO NEVER TOUCHES A NETWORK: an origin that is neither the
 * page's nor {@link DEMO_API_ORIGIN} is refused (a contributor's `.env` may name a real estate), and
 * only the page's own origin reaches its own server, for the dev paths and static assets.
 */
export function destinationOf(url: URL, pageOrigin: string): Destination {
  if (url.origin === DEMO_API_ORIGIN) return 'fixture';
  // data: URLs carry their bytes and blob: URLs of the page are memory: neither touches a network.
  if (url.protocol === 'data:') return 'own-server';
  if (url.origin !== pageOrigin) return 'foreign';
  return API_PREFIXES.some((p) => url.pathname.startsWith(p)) ? 'fixture' : 'own-server';
}

/** Says, at warning level, that a request to another origin was refused. */
function refuse(what: string, url: URL): void {
  Log.w(
    'DEMO',
    `refused ${what} to a foreign origin ${url.origin}${url.pathname} (the demo has no network)`
  );
}

/** A JSON answer, with the headers the app's API reader looks for. */
function jsonResponse(status: number, body: unknown): Response {
  const text = body === undefined ? '' : JSON.stringify(body);
  return new Response(status === 204 ? null : text, {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

/**
 * The fetch of the demo: a request for the app's own API is answered by the routes of `fakeApi`; an
 * unhandled one is SAID on the console with its method and path and answered 404, never silently empty.
 */
async function demoFetch(realFetch: typeof fetch, input: RequestInfo | URL, init?: RequestInit) {
  const request = input instanceof Request ? input : null;
  const url = new URL(
    request ? request.url : typeof input === 'string' ? input : input.toString(),
    window.location.origin
  );
  const destination = destinationOf(url, window.location.origin);
  if (destination === 'own-server') return realFetch(input, init);
  if (destination === 'foreign') {
    refuse('fetch', url);
    return jsonResponse(404, { message: `[demo] no network: ${url.origin}` });
  }
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  let body: unknown;
  const raw = init?.body ?? (request && method !== 'GET' ? await request.clone().text() : null);
  if (typeof raw === 'string' && raw) {
    try {
      body = JSON.parse(raw);
    } catch {
      body = raw;
    }
  }
  const demoRequest: DemoRequest = { method, path: url.pathname, query: url.searchParams, body };
  const hit = matchRoute(demoRequest);
  if (!hit) {
    Log.w('DEMO', `unhandled request ${method} ${url.pathname}${url.search} (no demo fixture)`);
    return jsonResponse(404, { message: `[demo] no fixture for ${method} ${url.pathname}` });
  }
  try {
    const answer = await hit.route.handle(demoRequest, hit.params);
    return answer instanceof Response ? answer : jsonResponse(200, answer);
  } catch (e) {
    Log.w('DEMO', `fixture for ${method} ${url.pathname} threw: ${String(e)}`);
    return jsonResponse(500, { message: `[demo] fixture failed for ${method} ${url.pathname}` });
  }
}

/** A WebSocket that opens at once and says nothing: the demo has no live traffic. */
class SilentSocket extends EventTarget {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSING = 2;
  readonly CLOSED = 3;
  readyState = 0;
  binaryType: BinaryType = 'blob';
  bufferedAmount = 0;
  extensions = '';
  protocol = '';
  onopen: ((e: Event) => void) | null = null;
  onclose: ((e: CloseEvent) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  constructor(readonly url: string) {
    super();
    Log.d('DEMO', `silent socket opened for ${new URL(url, window.location.href).pathname}`);
    setTimeout(() => {
      this.readyState = 1;
      const open = new Event('open');
      this.onopen?.(open);
      this.dispatchEvent(open);
    }, 0);
  }
  send(): void {}
  close(): void {
    this.readyState = 3;
    const close = new CloseEvent('close', { code: 1000, wasClean: true });
    this.onclose?.(close);
    this.dispatchEvent(close);
  }
}

/** An EventSource that never connects: the demo has no live stream, and a real one would leave the page. */
class SilentEventSource extends EventTarget {
  readonly CONNECTING = 0;
  readonly OPEN = 1;
  readonly CLOSED = 2;
  readyState = 1;
  onopen: ((e: Event) => void) | null = null;
  onerror: ((e: Event) => void) | null = null;
  onmessage: ((e: MessageEvent) => void) | null = null;
  constructor(readonly url: string) {
    super();
    Log.d('DEMO', 'silent event source opened');
  }
  close(): void {
    this.readyState = 2;
  }
}

/** Installs the frozen clock, the fake fetch and the silent socket on `window`. Called once, by `boot.ts`. */
export function installFakeNetwork(): void {
  freezeClock();
  const realFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    demoFetch(realFetch, input, init)) as typeof fetch;
  window.WebSocket = SilentSocket as unknown as typeof WebSocket;
  window.EventSource = SilentEventSource as unknown as typeof EventSource;
  // XHR and beacons: a foreign origin is refused here too; the page's own server is left alone.
  const realOpen = XMLHttpRequest.prototype.open;
  XMLHttpRequest.prototype.open = function (
    this: XMLHttpRequest,
    method: string,
    target: string | URL,
    ...rest: unknown[]
  ) {
    const url = new URL(String(target), window.location.origin);
    if (destinationOf(url, window.location.origin) !== 'own-server') {
      refuse('XMLHttpRequest', url);
      throw new DOMException('the demo has no network', 'NetworkError');
    }
    return (realOpen as (...a: unknown[]) => void).call(this, method, target, ...rest);
  } as typeof XMLHttpRequest.prototype.open;
  navigator.sendBeacon = (target: string | URL) => {
    const url = new URL(String(target), window.location.origin);
    Log.w('DEMO', `dropped a beacon to ${url.origin}${url.pathname}`);
    return false;
  };
  Log.i('DEMO', `${DEMO_MARKER} - fictional data, no network, clock frozen`);
}
