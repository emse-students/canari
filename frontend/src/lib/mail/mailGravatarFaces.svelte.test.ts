import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * A non-member sender's Gravatar (docs/wiki/mail-client.md, D14): the device sends only the SHA-256
 * of the normalised address, to Canari's relay; a face or a 404 is held with no clock; a failure is
 * the initials, said once; the requests are queued, never a burst.
 */
const net = vi.hoisted(() => ({
  urls: [] as string[],
  answer: (_url: string): Response | Promise<Response> => new Response(null, { status: 404 }),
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
const logs = vi.hoisted(() => ({ warned: [] as string[] }));
vi.mock('$lib/utils/Log', () => ({
  Log: {
    d: () => undefined,
    i: () => undefined,
    w: (_tag: string, line: string) => logs.warned.push(line),
  },
}));

import {
  MAX_IN_FLIGHT,
  forgetMailGravatarFaces,
  gravatarFaceOf,
  gravatarHashOf,
  wantGravatar,
} from './mailGravatarFaces.svelte';

const JANE_SHA256 = '86e0b9e56c17cc4d12387e1949b85053fbe73bc3ce5a1188713a9d300cc6133d';
const settle = async () => {
  for (let i = 0; i < 10; i++) await new Promise((r) => setTimeout(r, 0));
};

beforeEach(() => {
  forgetMailGravatarFaces();
  net.urls = [];
  net.answer = () => new Response(null, { status: 404 });
  logs.warned = [];
});

describe('mailGravatarFaces', () => {
  it("hashes the trimmed, lowercased address with SHA-256 - Gravatar's key", async () => {
    expect(await gravatarHashOf('  Jane.Doe@Example.com ')).toBe(JANE_SHA256);
  });

  it('asks the relay with the hash only, never the address', async () => {
    wantGravatar('Jane.Doe@example.com');
    await settle();
    expect(net.urls).toEqual([`/api/mls/mail/gravatar?h=${JANE_SHA256}`]);
    expect(net.urls[0]).not.toContain('@');
  });

  it('holds a face as an object URL, and asks no more', async () => {
    net.answer = () => new Response(new Uint8Array([0x89, 0x50]), { status: 200 });
    expect(gravatarFaceOf('jane.doe@example.com')).toBeUndefined();
    wantGravatar('jane.doe@example.com');
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toMatch(/^blob:/);
    wantGravatar('JANE.DOE@example.com');
    await settle();
    expect(net.urls).toHaveLength(1);
  });

  it('holds a 404 as "no face", silently', async () => {
    wantGravatar('jane.doe@example.com');
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toBeNull();
    expect(logs.warned).toEqual([]);
  });

  it('a failure gives the initials and is said once, not per sender', async () => {
    net.answer = () => new Response(null, { status: 502 });
    wantGravatar('a@example.com');
    wantGravatar('b@example.com');
    wantGravatar('c@example.com');
    await settle();
    expect(gravatarFaceOf('a@example.com')).toBeNull();
    expect(gravatarFaceOf('c@example.com')).toBeNull();
    expect(logs.warned).toHaveLength(1);
    expect(logs.warned[0]).toContain('FALLBACK');
    expect(logs.warned[0]).not.toContain('@');
  });

  it(`keeps at most ${MAX_IN_FLIGHT} requests out at once`, async () => {
    const releases: Array<() => void> = [];
    net.answer = () =>
      new Promise((resolve) => releases.push(() => resolve(new Response(null, { status: 404 }))));
    for (let i = 0; i < MAX_IN_FLIGHT + 3; i++) wantGravatar(`s${i}@example.com`);
    await settle();
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT);
    releases.splice(0).forEach((r) => r());
    await settle();
    expect(net.urls).toHaveLength(MAX_IN_FLIGHT + 3);
    releases.splice(0).forEach((r) => r());
    await settle();
  });

  it('forgets every face when the reader changes', async () => {
    net.answer = () => new Response(new Uint8Array([1]), { status: 200 });
    wantGravatar('jane.doe@example.com');
    await settle();
    expect(gravatarFaceOf('jane.doe@example.com')).toMatch(/^blob:/);
    hooks.reader.forEach((f) => f());
    expect(gravatarFaceOf('jane.doe@example.com')).toBeUndefined();
  });
});
