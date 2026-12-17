// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { destinationOf, installFakeNetwork } from './fakeNetwork';
import { DEMO_API_ORIGIN } from './origin';

const PAGE = 'http://localhost:4173';

describe('where the demo sends a request', () => {
  it('answers the API paths of the page and of the demo origin from the fixtures', () => {
    expect(destinationOf(new URL(`${PAGE}/api/version`), PAGE)).toBe('fixture');
    expect(destinationOf(new URL(`${DEMO_API_ORIGIN}/api/channels/x`), PAGE)).toBe('fixture');
  });

  it('leaves the page its own assets, and refuses every other origin', () => {
    expect(destinationOf(new URL(`${PAGE}/_app/immutable/x.js`), PAGE)).toBe('own-server');
    expect(destinationOf(new URL('https://dev.example.org/api/version'), PAGE)).toBe('foreign');
    expect(destinationOf(new URL('https://cdn.example.org/font.woff2'), PAGE)).toBe('foreign');
  });

  it('lets data: and same-origin blob: URLs through, they never leave the page', () => {
    expect(destinationOf(new URL('data:text/plain;base64,aGk='), PAGE)).toBe('own-server');
    expect(destinationOf(new URL(`blob:${PAGE}/6f1c2d3e-0000-4000-8000-000000000001`), PAGE)).toBe(
      'own-server'
    );
    expect(destinationOf(new URL('blob:https://dev.example.org/abc'), PAGE)).toBe('foreign');
  });
});

describe('the installed network', () => {
  const realFetch = window.fetch;
  afterEach(() => {
    window.fetch = realFetch;
  });

  it('never lets a foreign-origin fetch reach the real fetch', async () => {
    const spy = vi.fn(async () => new Response('real'));
    window.fetch = spy as unknown as typeof fetch;
    installFakeNetwork();
    const res = await window.fetch('https://prod.example.org/api/auth/refresh', { method: 'POST' });
    expect(res.status).toBe(404);
    expect(spy).not.toHaveBeenCalled();
  });

  it('lets the page fetch its own static files', async () => {
    const spy = vi.fn(async () => new Response('asset'));
    window.fetch = spy as unknown as typeof fetch;
    installFakeNetwork();
    await window.fetch(`${window.location.origin}/_app/version.json`);
    expect(spy).toHaveBeenCalledTimes(1);
  });
});
