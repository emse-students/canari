import { freezeClock } from './clock';
import { matchRoute, type DemoRequest } from './registry';
import './fakeApi';
import { Log } from '$lib/utils/Log';
import { DEMO_MARKER } from './marker';
import { DEMO_API_ORIGIN } from './origin';

/** Paths the app asks of its own origin that the demo answers; everything else passes through to the dev server. */
const API_PREFIXES = ['/api/', '/ws', '/media/'];

function isApiPath(pathname: string): boolean {
  return API_PREFIXES.some((p) => pathname.startsWith(p));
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
  const ownOrigin = url.origin === window.location.origin || url.origin === DEMO_API_ORIGIN;
  if (!ownOrigin || !isApiPath(url.pathname)) {
    return realFetch(input, init);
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

/** Installs the frozen clock, the fake fetch and the silent socket on `window`. Called once, by `boot.ts`. */
export function installFakeNetwork(): void {
  freezeClock();
  const realFetch = window.fetch.bind(window);
  window.fetch = ((input: RequestInfo | URL, init?: RequestInit) =>
    demoFetch(realFetch, input, init)) as typeof fetch;
  window.WebSocket = SilentSocket as unknown as typeof WebSocket;
  Log.i('DEMO', `${DEMO_MARKER} - fictional data, no network, clock frozen`);
}
