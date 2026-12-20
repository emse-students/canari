import { beforeEach, describe, expect, it, vi } from 'vitest';

const net = vi.hoisted(() => ({
  calls: [] as string[][],
  answer: (_addresses: string[]): Response | Promise<Response> =>
    new Response(JSON.stringify({ senders: {} }), { status: 200 }),
}));
vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(async (_url: string, init: RequestInit) => {
    const { addresses } = JSON.parse(String(init.body)) as { addresses: string[] };
    net.calls.push(addresses);
    return net.answer(addresses);
  }),
}));
vi.mock('$lib/utils/apiUrl', () => ({ coreUrl: () => '' }));
const link = vi.hoisted(() => ({ offline: false }));
vi.mock('$lib/stores/connectivity.svelte', () => ({
  connectivity: {
    get isOffline() {
      return link.offline;
    },
    onReconnect: () => () => undefined,
  },
}));
const mirror = vi.hoisted(() => ({
  remembered: [] as Array<[string | null, Record<string, string>, string[]]>,
  forgotten: [] as Array<string | null>,
  former: [] as string[],
}));
vi.mock('./mailFacesMirror', () => ({
  forgetMailFaceOf: async (id: string) => {
    mirror.former.push(id);
  },
  mirrorMailFaces: async (
    userId: string | null,
    faces: Record<string, string>,
    removed: string[] = []
  ) => {
    mirror.remembered.push([userId, faces, removed]);
  },
  forgetMailFacesMirror: async (userId: string | null) => {
    mirror.forgotten.push(userId);
  },
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'reader-1' }));
const hooks = vi.hoisted(() => ({
  blocks: [] as Array<() => void>,
  reader: [] as Array<() => void>,
}));
vi.mock('$lib/users/blocks', () => ({
  onBlocksChanged: (l: () => void) => {
    hooks.blocks.push(l);
    return () => undefined;
  },
}));
vi.mock('$lib/utils/sharedCache', () => ({
  registerPerReaderCache: (f: () => void) => hooks.reader.push(f),
}));

import { Log } from '$lib/utils/Log';
import { TransportFailureError } from '$lib/utils/transportFailure';
import contract from '../../../../libs/contracts/mail-senders.json';
import {
  MAX_ASKED_ADDRESS_LENGTH,
  MAX_ASKED_PER_REQUEST,
  askCanariSenders,
  canariSenderOf,
  forgetMailSenderFaces,
  reaskUnmatchedMailSenders,
  revalidateHeldMailSenders,
  wantCanariSender,
} from './mailSenderFaces.svelte';

/**
 * Which mail senders are Canari members (docs/wiki/mail-client.md, D13): one request per burst, only
 * school addresses leave the device, an answer is held with no clock, a failure is not an answer.
 */
const json = (senders: Record<string, string>) =>
  new Response(JSON.stringify({ senders }), { status: 200 });
const tick = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  // A new reader: forgets the answers AND a refusal held for the page.
  for (const f of hooks.reader) f();
  net.calls = [];
  net.answer = () => json({});
  link.offline = false;
  mirror.remembered = [];
  mirror.forgotten = [];
  mirror.former = [];
});

describe('mailSenderFaces', () => {
  it('equals libs/contracts/mail-senders.json, the bounds core-service is held to', () => {
    expect(MAX_ASKED_PER_REQUEST).toBe(contract.maxAddressesPerRequest);
    expect(MAX_ASKED_ADDRESS_LENGTH).toBe(contract.maxAddressLength);
  });

  it('says its outcome once as counts, never an address or an id', async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(Log, 'd').mockImplementation((_t: string, m?: unknown) => {
      lines.push(String(m));
    });
    net.answer = () => json({ 'jane@etu.emse.fr': 'user-id-1' });
    wantCanariSender('jane@etu.emse.fr');
    wantCanariSender('other@etu.emse.fr');
    await askCanariSenders(['jane@etu.emse.fr', 'other@etu.emse.fr']);
    await tick();
    spy.mockRestore();
    const outcome = lines.filter((l) => l.includes('looked up'));
    expect(outcome).toEqual(['2 sender(s) looked up, 1 member(s), 1 not']);
    expect(outcome[0]).not.toMatch(/@|user-id/);
  });

  it('never sends an over-long address: it is no member at once', async () => {
    const long = `${'x'.repeat(MAX_ASKED_ADDRESS_LENGTH)}@etu.emse.fr`;
    wantCanariSender(long);
    await askCanariSenders([long, 'ok@etu.emse.fr']);
    await tick();
    expect(net.calls).toEqual([['ok@etu.emse.fr']]);
    expect(canariSenderOf(long)).toBeNull();
  });

  it('gathers one burst into ONE request, and never sends an outside address', async () => {
    net.answer = () => json({ 'jane.doe@etu.emse.fr': 'u1' });
    wantCanariSender('Jane.Doe@ETU.emse.fr');
    wantCanariSender('prof@emse.fr');
    wantCanariSender('friend@gmail.com');
    wantCanariSender('jane.doe@etu.emse.fr');
    expect(canariSenderOf('jane.doe@etu.emse.fr')).toBeUndefined();
    await tick();
    expect(net.calls).toEqual([['jane.doe@etu.emse.fr', 'prof@emse.fr']]);
    expect(canariSenderOf('JANE.DOE@etu.emse.fr')).toBe('u1');
    expect(canariSenderOf('prof@emse.fr')).toBeNull();
    // An outside address is "no member" at once, asked of nobody.
    expect(canariSenderOf('friend@gmail.com')).toBeNull();
    // Answered: never asked again.
    wantCanariSender('prof@emse.fr');
    await tick();
    expect(net.calls).toHaveLength(1);
  });

  it('writes down, for the native notice, ONLY the members this lookup found - from the answer alone', async () => {
    net.answer = () => json({ 'jane@etu.emse.fr': 'u1' });
    await askCanariSenders(['jane@etu.emse.fr', 'nobody@etu.emse.fr']);
    expect(net.calls).toEqual([['jane@etu.emse.fr', 'nobody@etu.emse.fr']]);
    expect(mirror.remembered).toEqual([
      ['reader-1', { 'jane@etu.emse.fr': 'u1' }, ['nobody@etu.emse.fr']],
    ]);
  });

  it('writes nothing down for a refusal, a "cannot tell" or a failed ask', async () => {
    net.answer = () => new Response('', { status: 500 });
    await askCanariSenders(['a@etu.emse.fr']);
    net.answer = () =>
      new Response(JSON.stringify({ senders: {}, unknown: true }), { status: 200 });
    await askCanariSenders(['b@etu.emse.fr']);
    // A refusal, a "cannot tell" and a failed ask change NOTHING in the map: no write, no removal.
    expect(mirror.remembered).toEqual([]);
  });

  it('a "no member" answer REMOVES the address from the native map; "cannot tell" does not', async () => {
    net.answer = () => json({});
    await askCanariSenders(['gone@etu.emse.fr']);
    expect(mirror.remembered).toEqual([['reader-1', {}, ['gone@etu.emse.fr']]]);
  });

  it('drops an answer whose body is read after a forget (a block changed, the reader left)', async () => {
    net.answer = () =>
      ({
        status: 200,
        ok: true,
        json: async () => {
          // The forget lands WHILE the body is being read.
          forgetMailSenderFaces();
          return { senders: { 'jane@etu.emse.fr': 'u1' } };
        },
      }) as unknown as Response;
    await askCanariSenders(['jane@etu.emse.fr']);
    expect(mirror.remembered).toEqual([]);
    expect(canariSenderOf('jane@etu.emse.fr')).toBeUndefined();
  });

  it('a held member who now answers "no member" is removed from the map and loses the iOS face', async () => {
    net.answer = () => json({ 'jane@etu.emse.fr': 'u1' });
    await askCanariSenders(['jane@etu.emse.fr']);
    mirror.remembered = [];
    net.answer = () => json({});
    await revalidateHeldMailSenders('test');
    expect(canariSenderOf('jane@etu.emse.fr')).toBeNull();
    expect(mirror.former).toEqual(['u1']);
    expect(mirror.remembered).toEqual([['reader-1', {}, ['jane@etu.emse.fr']]]);
  });

  it('revalidation asks only the held MEMBERS, keeps them on "cannot tell", and asks nothing offline', async () => {
    net.answer = () => json({ 'jane@etu.emse.fr': 'u1' });
    await askCanariSenders(['jane@etu.emse.fr', 'nobody@etu.emse.fr']);
    net.calls = [];
    net.answer = () =>
      new Response(JSON.stringify({ senders: {}, unknown: true }), { status: 200 });
    await revalidateHeldMailSenders('test');
    expect(net.calls).toEqual([['jane@etu.emse.fr']]);
    expect(canariSenderOf('jane@etu.emse.fr')).toBe('u1');
    net.calls = [];
    link.offline = true;
    await revalidateHeldMailSenders('test');
    expect(net.calls).toEqual([]);
  });

  it('a member with two addresses keeps their face while another address still names them', async () => {
    net.answer = () => json({ 'jane@etu.emse.fr': 'u1', 'jane.doe@etu.emse.fr': 'u1' });
    await askCanariSenders(['jane@etu.emse.fr', 'jane.doe@etu.emse.fr']);
    net.answer = () => json({ 'jane.doe@etu.emse.fr': 'u1' });
    await revalidateHeldMailSenders('test');
    expect(canariSenderOf('jane@etu.emse.fr')).toBeNull();
    expect(mirror.former).toEqual([]);
    net.answer = () => json({});
    await revalidateHeldMailSenders('test');
    expect(mirror.former).toEqual(['u1']);
  });

  it("a block changed here erases the native notice's map, and the screen asks again", async () => {
    net.answer = () => json({ 'jane@etu.emse.fr': 'u1' });
    await askCanariSenders(['jane@etu.emse.fr']);
    for (const l of hooks.blocks) l();
    expect(mirror.forgotten).toEqual(['reader-1']);
    expect(canariSenderOf('jane@etu.emse.fr')).toBeUndefined();
  });

  it('splits a long read into chunks of the server bound', async () => {
    const many = Array.from({ length: MAX_ASKED_PER_REQUEST + 3 }, (_, i) => `p${i}@etu.emse.fr`);
    await askCanariSenders(many);
    expect(net.calls.map((c) => c.length)).toEqual([MAX_ASKED_PER_REQUEST, 3]);
  });

  it('holds a 403 (no class) as "cannot tell" (false) for the whole page: nothing more is asked until the reader changes', async () => {
    net.answer = () => new Response('', { status: 403 });
    await askCanariSenders(['a@etu.emse.fr']);
    expect(canariSenderOf('a@etu.emse.fr')).toBe(false);
    await askCanariSenders(['b@etu.emse.fr']);
    wantCanariSender('c@etu.emse.fr');
    await tick();
    // Never asked, still "cannot tell": no Gravatar is asked for it either.
    expect(canariSenderOf('c@etu.emse.fr')).toBe(false);
    // A block changed here forgets the answers, never the refusal.
    for (const l of hooks.blocks) l();
    await askCanariSenders(['a@etu.emse.fr']);
    expect(net.calls).toEqual([['a@etu.emse.fr']]);
    for (const f of hooks.reader) f();
    net.answer = () => json({ 'b@etu.emse.fr': 'u2' });
    await askCanariSenders(['b@etu.emse.fr']);
    expect(canariSenderOf('b@etu.emse.fr')).toBe('u2');
  });

  it('holds the daily cap (429 coded) for the page, but not the per-minute throttle (429 with no code)', async () => {
    net.answer = () => new Response('', { status: 429 });
    await askCanariSenders(['a@etu.emse.fr']);
    expect(canariSenderOf('a@etu.emse.fr')).toBeUndefined();
    net.answer = () =>
      new Response(JSON.stringify({ code: 'MAIL_SENDERS_DAILY_CAP', max: 2000 }), {
        status: 429,
      });
    await askCanariSenders(['a@etu.emse.fr']);
    expect(canariSenderOf('a@etu.emse.fr')).toBe(false);
    await askCanariSenders(['b@etu.emse.fr']);
    expect(net.calls).toEqual([['a@etu.emse.fr'], ['a@etu.emse.fr']]);
  });

  it('holds `unknown` (the server cannot tell) as "cannot tell", never as a match', async () => {
    net.answer = () =>
      new Response(JSON.stringify({ senders: { 'a@etu.emse.fr': 'u1' }, unknown: true }), {
        status: 200,
      });
    await askCanariSenders(['a@etu.emse.fr']);
    expect(canariSenderOf('a@etu.emse.fr')).toBe(false);
  });

  it('holds a failure as no answer at all', async () => {
    net.answer = () => new Response('', { status: 503 });
    await askCanariSenders(['b@etu.emse.fr']);
    expect(canariSenderOf('b@etu.emse.fr')).toBeUndefined();
    net.answer = () => {
      throw new TypeError('offline');
    };
    await askCanariSenders(['b@etu.emse.fr']);
    expect(canariSenderOf('b@etu.emse.fr')).toBeUndefined();
    // Asked again when a row needs it again, never by a timer.
    net.answer = () => json({ 'b@etu.emse.fr': 'u2' });
    await askCanariSenders(['b@etu.emse.fr']);
    expect(canariSenderOf('b@etu.emse.fr')).toBe('u2');
  });

  it('offline, the lookup is deferred: no request, no ERROR, one debug line, and asked again once reachable', async () => {
    const debug: string[] = [];
    const warn: string[] = [];
    const d = vi.spyOn(Log, 'd').mockImplementation((_t: string, m?: unknown) => {
      debug.push(String(m));
    });
    const w = vi.spyOn(Log, 'w').mockImplementation((_t: string, m?: unknown) => {
      warn.push(String(m));
    });
    link.offline = true;
    await askCanariSenders(['a@etu.emse.fr', 'b@etu.emse.fr']);
    expect(net.calls).toEqual([]);
    expect(canariSenderOf('a@etu.emse.fr')).toBeUndefined();
    link.offline = false;
    net.answer = () => json({ 'a@etu.emse.fr': 'u1' });
    await askCanariSenders(['a@etu.emse.fr', 'b@etu.emse.fr']);
    d.mockRestore();
    w.mockRestore();
    expect(canariSenderOf('a@etu.emse.fr')).toBe('u1');
    expect(debug.filter((l) => l.includes('offline'))).toHaveLength(1);
    expect(warn).toEqual([]);
  });

  it('a transport failure under an ask is no ERROR; any other throw still is', async () => {
    const warn: string[] = [];
    const w = vi.spyOn(Log, 'w').mockImplementation((_t: string, m?: unknown) => {
      warn.push(String(m));
    });
    net.answer = () => {
      throw new TransportFailureError(new TypeError('Failed to fetch'));
    };
    await askCanariSenders(['a@etu.emse.fr']);
    expect(warn).toEqual([]);
    net.answer = () => {
      throw new RangeError('a programming error');
    };
    await askCanariSenders(['b@etu.emse.fr']);
    w.mockRestore();
    expect(warn).toHaveLength(1);
    expect(warn[0]).toContain('ERROR');
  });

  it('holds an estate that cannot match (`unknown`) as "cannot tell" for every sender asked', async () => {
    net.answer = () =>
      new Response(JSON.stringify({ senders: {}, unknown: true }), { status: 200 });
    await askCanariSenders(['a@etu.emse.fr', 'b@emse.fr']);
    expect(canariSenderOf('a@etu.emse.fr')).toBe(false);
    expect(canariSenderOf('b@emse.fr')).toBe(false);
  });

  it('a "no member" answer is asked again at the next mailbox visit, a member is kept', async () => {
    const early = 'early.joiner@etu.emse.fr';
    const known = 'already.found@etu.emse.fr';
    net.answer = () => json({ [known]: 'u-known' });
    await askCanariSenders([early, known]);
    expect(canariSenderOf(early)).toBeNull();
    expect(canariSenderOf(known)).toBe('u-known');
    net.answer = () => json({ [early]: 'u-early', [known]: 'u-known' });
    net.calls = [];
    reaskUnmatchedMailSenders('test');
    expect(canariSenderOf(early)).toBeUndefined();
    expect(canariSenderOf(known)).toBe('u-known');
    wantCanariSender(early);
    await tick();
    // The held member is asked again too (a block made elsewhere), then the dropped negative.
    expect(net.calls).toEqual([[known], [early]]);
    expect(canariSenderOf(early)).toBe('u-early');
  });

  it('a "cannot tell" answer is asked again too, but a refusal of the reader is not lifted', async () => {
    net.answer = () =>
      new Response(JSON.stringify({ senders: {}, unknown: true }), { status: 200 });
    await askCanariSenders(['a@etu.emse.fr']);
    expect(canariSenderOf('a@etu.emse.fr')).toBe(false);
    reaskUnmatchedMailSenders('test');
    expect(canariSenderOf('a@etu.emse.fr')).toBeUndefined();
    net.answer = () => new Response('{}', { status: 403 });
    await askCanariSenders(['b@etu.emse.fr']);
    reaskUnmatchedMailSenders('test');
    net.calls = [];
    wantCanariSender('c@etu.emse.fr');
    await tick();
    expect(net.calls).toEqual([]);
  });

  it('a block changed here, or a new reader, forgets every answer', async () => {
    net.answer = () => json({ 'a@etu.emse.fr': 'u1' });
    await askCanariSenders(['a@etu.emse.fr']);
    expect(canariSenderOf('a@etu.emse.fr')).toBe('u1');
    for (const l of hooks.blocks) l();
    expect(canariSenderOf('a@etu.emse.fr')).toBeUndefined();
    await askCanariSenders(['a@etu.emse.fr']);
    for (const f of hooks.reader) f();
    expect(canariSenderOf('a@etu.emse.fr')).toBeUndefined();
  });

  it('drops an answer to a request sent before a forget', async () => {
    let release: (r: Response) => void = () => undefined;
    net.answer = () => new Promise<Response>((r) => (release = r));
    const pending = askCanariSenders(['a@etu.emse.fr']);
    await tick();
    forgetMailSenderFaces();
    release(json({ 'a@etu.emse.fr': 'u-blocked' }));
    await pending;
    expect(canariSenderOf('a@etu.emse.fr')).toBeUndefined();
  });
});
