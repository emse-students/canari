// @vitest-environment happy-dom
import { flushSync } from 'svelte';
import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A non-member sender's Gravatar (docs/wiki/mail-client.md, D14): the device sends only the SHA-256
 * of the normalised address, to Canari's relay; a face or a 404 is held with no clock; a failure is
 * the initials, said once; the requests are queued, never a burst.
 */
const net = vi.hoisted(() => ({
  urls: [] as string[],
  answer: (_url: string): Response | Promise<Response> => noFace(),
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (url: string) => {
    net.urls.push(url);
    return net.answer(url);
  }),
}));
vi.mock('$lib/utils/apiUrl', () => ({ deliveryUrl: () => '' }));
const hooks = vi.hoisted(() => ({ reader: [] as Array<() => void> }));
vi.mock('$lib/utils/sharedCache', () => ({
  registerPerReaderCache: (f: () => void) => hooks.reader.push(f),
}));
const link = vi.hoisted(() => ({ offline: false, reconnect: [] as Array<() => void> }));
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: {
    get isOffline() {
      return link.offline;
    },
    onReconnect: (f: () => void) => {
      link.reconnect.push(f);
      return () => undefined;
    },
  },
}));
const logs = vi.hoisted(() => ({ warned: [] as string[] }));
vi.mock('$lib/utils/Log', () => ({
  Log: {
    d: () => undefined,
    i: () => undefined,
    w: (_tag: string, line: string) => logs.warned.push(line),
  },
}));

import { TransportFailureError } from '$lib/utils/transportFailure';
import {
  MAX_IN_FLIGHT,
  forgetMailGravatarFaces,
  gravatarFaceOf,
  stopMailGravatarAsks,
  gravatarHashOf,
  wantGravatar,
} from './mailGravatarFaces.svelte';

const switchState = { on: true };
const on = () => switchState.on;
const JANE_SHA256 = '86e0b9e56c17cc4d12387e1949b85053fbe73bc3ce5a1188713a9d300cc6133d';
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  forgetMailGravatarFaces();
  net.urls = [];
  net.answer = () => noFace();
  logs.warned = [];
  link.offline = false;
  switchState.on = true;
});

/** The relay's answer for a sender with no Gravatar: 200, JSON. */
function noFace(): Response {
  return new Response(JSON.stringify({ found: false }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
}

describe('mailGravatarFaces', () => {
  it("hashes the trimmed, lowercased address with SHA-256 - Gravatar's key", async () => {
    expect(await gravatarHashOf('  Jane.Doe@Example.com ')).toBe(JANE_SHA256);
  });

  it('asks the relay with the hash only, never the address', async () => {
    wantGravatar('Jane.Doe@example.com', on);
    await settle();
    expect(net.urls).toEqual([`/api/mls/mail/gravatar?h=${JANE_SHA256}`]);
    expect(net.urls[0]).not.toContain('@');
  });

  it('holds a face as an object URL, and asks no more', async () => {
    net.answer = () => new Response(new Uint8Array([0x89, 0x50]), { status: 200 });
    expect(gravatarFaceOf('jane.doe@example.com')).toBeUndefined();
    wantGravatar('jane.doe@example.com', on);
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toMatch(/^blob:/);
    wantGravatar('JANE.DOE@example.com', on);
    await settle();
    expect(net.urls).toHaveLength(1);
  });

  it('a 404 is "no such route": the initials, and said', async () => {
    net.answer = () => new Response(null, { status: 404 });
    wantGravatar('jane.doe@example.com', on);
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toBeNull();
    expect(logs.warned).toHaveLength(1);
  });

  it('holds a 200 JSON `{ found: false }` as "no face", silently', async () => {
    wantGravatar('jane.doe@example.com', on);
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toBeNull();
    expect(logs.warned).toEqual([]);
  });

  it('a failure gives the initials and is said once, not per sender', async () => {
    net.answer = () => new Response(null, { status: 502 });
    wantGravatar('a@example.com', on);
    wantGravatar('b@example.com', on);
    wantGravatar('c@example.com', on);
    await settle();
    expect(gravatarFaceOf('a@example.com')).toBeNull();
    expect(gravatarFaceOf('c@example.com')).toBeNull();
    expect(logs.warned).toHaveLength(1);
    expect(logs.warned[0]).toContain('FALLBACK');
    expect(logs.warned[0]).not.toContain('@');
  });

  it('offline, nothing is asked and nothing is held or said; the reconnect offers it again', async () => {
    link.offline = true;
    wantGravatar('a@example.com', on);
    await settle();
    expect(net.urls).toEqual([]);
    expect(gravatarFaceOf('a@example.com')).toBeUndefined();
    link.offline = false;
    for (const f of link.reconnect) f();
    wantGravatar('a@example.com', on);
    await settle();
    expect(net.urls).toHaveLength(1);
    expect(logs.warned).toEqual([]);
  });

  it('a transport failure holds no "none" and says no ERROR: the face is asked again', async () => {
    net.answer = () => {
      throw new TransportFailureError(new TypeError('Failed to fetch'));
    };
    wantGravatar('a@example.com', on);
    await settle();
    expect(gravatarFaceOf('a@example.com')).toBeUndefined();
    expect(logs.warned).toEqual([]);
    net.answer = () => noFace();
    wantGravatar('a@example.com', on);
    await settle();
    expect(gravatarFaceOf('a@example.com')).toBeNull();
  });

  it(`keeps at most ${MAX_IN_FLIGHT} requests out at once`, async () => {
    const releases: Array<() => void> = [];
    net.answer = () =>
      new Promise((resolve) => releases.push(() => resolve(new Response(null, { status: 404 }))));
    for (let i = 0; i < MAX_IN_FLIGHT + 3; i++) wantGravatar(`s${i}@example.com`, on);
    await settle();
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT);
    releases.splice(0).forEach((r) => r());
    await settle();
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT + 3);
    releases.splice(0).forEach((r) => r());
    await settle();
  });

  it('switching OFF drops the queue and aborts what is in flight: nothing more is sent', async () => {
    const aborted: string[] = [];
    net.answer = (url) =>
      new Promise<Response>(() => {
        // Never answers by itself: only an abort can end it (asserted through the signal below).
        void url;
      });
    const { apiFetch } = await import('$lib/utils/apiFetch');
    vi.mocked(apiFetch).mockImplementation(async (url: string, init?: RequestInit) => {
      net.urls.push(url);
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          aborted.push(url);
          reject(new DOMException('aborted', 'AbortError'));
        });
      });
    });
    for (let i = 0; i < MAX_IN_FLIGHT + 3; i++) wantGravatar(`q${i}@example.com`, on);
    await settle();
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT);
    switchState.on = false;
    stopMailGravatarAsks();
    await settle();
    expect(aborted).toHaveLength(MAX_IN_FLIGHT);
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT);
    // Nothing is held for an aborted ask, and nothing is asked while the switch is off.
    expect(gravatarFaceOf('q0@example.com')).toBeUndefined();
    wantGravatar('q0@example.com', on);
    await settle();
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT);
    vi.mocked(apiFetch).mockImplementation(async (url: string) => {
      net.urls.push(url);
      return net.answer(url);
    });
  });

  it('a queued ask whose switch turned off meanwhile is never sent', async () => {
    const releases: Array<() => void> = [];
    net.answer = () =>
      new Promise((resolve) => releases.push(() => resolve(new Response(null, { status: 404 }))));
    for (let i = 0; i < MAX_IN_FLIGHT + 2; i++) wantGravatar(`r${i}@example.com`, on);
    await settle();
    switchState.on = false;
    releases.splice(0).forEach((r) => r());
    await settle();
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT);
  });

  it('a 429 from our limiter holds nothing: the face asks again when drawn', async () => {
    net.answer = () => new Response(null, { status: 429 });
    wantGravatar('jane.doe@example.com', on);
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toBeUndefined();
    net.answer = () => noFace();
    wantGravatar('jane.doe@example.com', on);
    await settle();
    expect(net.urls).toHaveLength(2);
    expect(gravatarFaceOf('jane.doe@example.com')).toBeNull();
  });

  it('never asks about a school address: its hash never leaves the device (D14, 2026-12-05)', async () => {
    for (const school of ['jane.doe@etu.emse.fr', ' John.Roe@EMSE.fr ']) {
      wantGravatar(school, on);
      expect(gravatarFaceOf(school)).toBeNull();
    }
    await settle();
    expect(net.urls).toEqual([]);
    // A subdomain is not a school domain: asked like any outside address.
    wantGravatar('x@mail.emse.fr', on);
    await settle();
    expect(net.urls).toHaveLength(1);
  });

  it('a 429 face is offered again at the next event - another face asking - never by a timer', async () => {
    net.answer = () => new Response(null, { status: 429 });
    let reads = 0;
    const stop = $effect.root(() => {
      $effect(() => {
        gravatarFaceOf('jane.doe@example.com');
        reads++;
      });
    });
    flushSync();
    wantGravatar('jane.doe@example.com', on);
    await settle();
    flushSync();
    const settled = reads;
    // Nothing happens by itself.
    await settle();
    flushSync();
    expect(reads).toBe(settled);
    // Another face asks: the throttled one is offered again (its effect re-runs and asks).
    net.answer = () => noFace();
    wantGravatar('john.roe@example.com', on);
    await settle();
    flushSync();
    expect(reads).toBeGreaterThan(settled);
    stop();
  });

  it('a 403 refuses the READER: held for the page, nothing more asked until the reader changes', async () => {
    net.answer = () => new Response(null, { status: 403 });
    wantGravatar('jane.doe@example.com', on);
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toBeNull();
    wantGravatar('john.roe@example.com', on);
    await settle();
    expect(net.urls).toHaveLength(1);
    hooks.reader.forEach((f) => f());
    net.answer = () => noFace();
    wantGravatar('john.roe@example.com', on);
    await settle();
    expect(net.urls).toHaveLength(2);
  });

  it('a forget while a request is in flight drops its answer', async () => {
    let release!: () => void;
    net.answer = () =>
      new Promise(
        (resolve) => (release = () => resolve(new Response(new Uint8Array([1]), { status: 200 })))
      );
    wantGravatar('jane.doe@example.com', on);
    await settle();
    forgetMailGravatarFaces();
    release();
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toBeUndefined();
  });

  it('forgets every face when the reader changes', async () => {
    net.answer = () => new Response(new Uint8Array([1]), { status: 200 });
    wantGravatar('jane.doe@example.com', on);
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toMatch(/^blob:/);
    hooks.reader.forEach((f) => f());
    expect(gravatarFaceOf('jane.doe@example.com')).toBeUndefined();
  });
});
