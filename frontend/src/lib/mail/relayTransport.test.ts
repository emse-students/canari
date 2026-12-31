// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { Log } from '$lib/utils/Log';
import { clearAccountSuspension, isAccountSuspended } from '$lib/stores/accountSuspension';
import {
  RELAY_CLOSE,
  RELAY_MAX_MESSAGE_BYTES,
  mailRelayUrl,
  newSocketTag,
  relayEnd,
  relayEndContext,
  relayTransport,
} from './relayTransport';
import type { TransportEnd } from './transport';

/** The part of a WebSocket the relay transport touches, driven by the test. */
class FakeSocket {
  binaryType = 'blob';
  readyState = 0;
  sent: Uint8Array[] = [];
  closedWith: number | null = null;
  onopen: (() => void) | null = null;
  onmessage: ((e: { data: unknown }) => void) | null = null;
  onclose: ((e: { code: number }) => void) | null = null;

  constructor(readonly url: string) {}
  send(b: Uint8Array) {
    this.sent.push(b);
  }
  close(code: number) {
    this.closedWith = code;
  }
  /** The relay accepts the upgrade. */
  accept() {
    this.readyState = 1;
    this.onopen?.();
  }
  /** The socket closes with `code`. */
  shut(code: number) {
    this.readyState = 3;
    this.onclose?.({ code });
  }
}

function opener() {
  const sockets: FakeSocket[] = [];
  const open = relayTransport('wss://x/api/mail/relay', 'wss://x/api/mail/relay', (url) => {
    const s = new FakeSocket(url);
    sockets.push(s);
    return s as unknown as WebSocket;
  });
  const received: string[] = [];
  const ends: TransportEnd[] = [];
  const pending = open({
    onBytes: (b) => received.push(new TextDecoder().decode(b)),
    onEnd: (e) => ends.push(e),
  });
  return { sockets, pending, received, ends };
}

describe('mailRelayUrl with a ticket', () => {
  it('carries the ticket and NOT the token, redacted in the log form', () => {
    const { url, redacted } = mailRelayUrl('https://x.test', 'watch', 'abc123', 't k');
    expect(url).toBe(
      'https://x.test/api/mail/relay?ticket=t%20k&use=watch&cid=abc123'.replace('https', 'wss')
    );
    expect(url).not.toContain('access');
    expect(redacted).toContain('ticket=***');
    expect(redacted).not.toContain('t%20k');
  });
});

describe('mailRelayUrl', () => {
  it('turns the API base into the relay URL, with no credential unless a ticket is given', () => {
    expect(mailRelayUrl('https://dev.example.test/')).toEqual({
      url: 'wss://dev.example.test/api/mail/relay',
      redacted: 'wss://dev.example.test/api/mail/relay',
    });
    const withTicket = mailRelayUrl('http://localhost:3000', 'screen', undefined, 'a b');
    expect(withTicket.url).toBe('ws://localhost:3000/api/mail/relay?ticket=a%20b');
    expect(withTicket.redacted).toBe('ws://localhost:3000/api/mail/relay?ticket=***');
    expect(withTicket.url).not.toContain('token=');
  });

  it("declares a watcher's connection on the upgrade, and a screen's not at all", () => {
    expect(mailRelayUrl('https://dev.example.test', 'watch').url).toBe(
      'wss://dev.example.test/api/mail/relay?use=watch'
    );
    const watch = mailRelayUrl('https://dev.example.test', 'watch', undefined, 't');
    expect(watch.url).toBe('wss://dev.example.test/api/mail/relay?ticket=t&use=watch');
    expect(watch.redacted).toBe('wss://dev.example.test/api/mail/relay?ticket=***&use=watch');
    expect(mailRelayUrl('https://dev.example.test', 'screen', undefined, 't').url).toBe(
      'wss://dev.example.test/api/mail/relay?ticket=t'
    );
  });
});

describe('the socket tag', () => {
  it('rides the upgrade, is 6 hex characters, and differs per socket', () => {
    const tag = newSocketTag();
    expect(tag).toMatch(/^[0-9a-f]{6}$/);
    expect(newSocketTag()).not.toBe(tag);
    const { url, redacted } = mailRelayUrl('https://x.test', 'watch', tag, 't');
    expect(url).toBe(`wss://x.test/api/mail/relay?ticket=t&use=watch&cid=${tag}`);
    expect(redacted).toBe(`wss://x.test/api/mail/relay?ticket=***&use=watch&cid=${tag}`);
    expect(mailRelayUrl('https://x.test', 'screen', tag).url).toBe(
      `wss://x.test/api/mail/relay?cid=${tag}`
    );
  });

  it('is named in a failed `ended` line, so it joins the relay line of the same socket', async () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const sockets: FakeSocket[] = [];
    const pending = relayTransport(
      'wss://x/api/mail/relay',
      'wss://x/api/mail/relay',
      (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
      'abc123'
    )({ onBytes: () => {}, onEnd: () => {} });
    sockets[0].accept();
    await pending;
    sockets[0].shut(1006);
    const fields = warn.mock.calls.find((c) => c[1] === 'ended')?.[2] as Record<string, unknown>;
    expect(fields.cid).toBe('abc123');
  });
});

describe('relayEnd', () => {
  it("reads the watchers' share as a cap, named for the log", () => {
    expect(relayEnd(RELAY_CLOSE.WATCH_SHARE, false)).toEqual({
      kind: 'refused',
      reason: 'cap',
      cap: 'watch_share',
    });
  });

  it("reads the end from the relay's close code", () => {
    expect(relayEnd(RELAY_CLOSE.UPSTREAM_CLOSED, false)).toEqual({ kind: 'peer_closed' });
    expect(relayEnd(RELAY_CLOSE.IDLE, false)).toEqual({ kind: 'peer_closed' });
    expect(relayEnd(RELAY_CLOSE.BYTE_CAP, false)).toEqual({ kind: 'byte_cap' });
    expect(relayEnd(RELAY_CLOSE.UPSTREAM_ERROR, false).kind).toBe('failed');
    expect(relayEnd(RELAY_CLOSE.PROTOCOL, false).kind).toBe('failed');
    expect(relayEnd(RELAY_CLOSE.NOT_ELIGIBLE, false)).toEqual({
      kind: 'refused',
      reason: 'not_eligible',
    });
    expect(relayEnd(RELAY_CLOSE.CAP, false)).toEqual({ kind: 'refused', reason: 'cap' });
    expect(relayEnd(RELAY_CLOSE.UNAVAILABLE, false)).toEqual({
      kind: 'refused',
      reason: 'unavailable',
    });
    expect(relayEnd(1006, false).kind).toBe('failed');
    expect(relayEnd(1006, true)).toEqual({ kind: 'closed_by_us' });
  });
});

describe('relayTransport', () => {
  it('resolves on open, sends binary, and hands received bytes over', async () => {
    const { sockets, pending, received } = opener();
    expect(sockets[0].binaryType).toBe('arraybuffer');
    sockets[0].accept();
    const transport = await pending;
    await transport.send(new Uint8Array([1, 2]));
    expect(sockets[0].sent).toEqual([new Uint8Array([1, 2])]);
    sockets[0].onmessage?.({ data: new TextEncoder().encode('tls').buffer });
    expect(received).toEqual(['tls']);
  });

  it('cuts a 1.4 MB write into messages below the relay bound, bytes intact and in order', async () => {
    const { sockets, pending } = opener();
    sockets[0].accept();
    const transport = await pending;
    const body = new Uint8Array(1_444_852 + 2048).map((_, i) => i % 251);
    await transport.send(body);
    const sent = sockets[0].sent;
    expect(sent.length).toBeGreaterThan(1);
    expect(Math.max(...sent.map((m) => m.length))).toBeLessThanOrEqual(RELAY_MAX_MESSAGE_BYTES);
    // The relay refuses above 1 MiB (MAX_CLIENT_MESSAGE_BYTES): the bound sits well below it.
    expect(RELAY_MAX_MESSAGE_BYTES).toBeLessThanOrEqual(512 * 1024);
    const joined = new Uint8Array(sent.reduce((n, m) => n + m.length, 0));
    let at = 0;
    for (const m of sent) {
      joined.set(m, at);
      at += m.length;
    }
    expect(joined).toEqual(body);
  });

  it('a relay refusal of an oversize message is a named failure, not a bare 1006', () => {
    expect(relayEnd(RELAY_CLOSE.TOO_LARGE, false)).toEqual({
      kind: 'failed',
      detail: 'the relay refused a message above its size bound',
    });
  });

  it('a socket refused before opening is unreachable', async () => {
    const { sockets, pending } = opener();
    sockets[0].shut(1006);
    await expect(pending).rejects.toMatchObject({
      name: 'MailTransportError',
      kind: 'unreachable',
    });
  });

  it('ends once, typed by the close code, and refuses a send after', async () => {
    const { sockets, pending, ends } = opener();
    sockets[0].accept();
    const transport = await pending;
    sockets[0].shut(RELAY_CLOSE.BYTE_CAP);
    sockets[0].shut(1006);
    expect(ends).toEqual([{ kind: 'byte_cap' }]);
    await expect(transport.send(new Uint8Array([1]))).rejects.toMatchObject({ kind: 'closed' });
  });

  it('a refusal after the upgrade ends the transport typed by its code', async () => {
    const { sockets, pending, ends } = opener();
    sockets[0].accept();
    await pending;
    sockets[0].shut(RELAY_CLOSE.NOT_ELIGIBLE);
    expect(ends).toEqual([{ kind: 'refused', reason: 'not_eligible' }]);
  });

  it('a 4403 close notes the suspension, ends once, and leaves no socket to reopen', async () => {
    const { sockets, pending, ends } = opener();
    sockets[0].accept();
    const transport = await pending;
    try {
      sockets[0].shut(4403);
      expect(isAccountSuspended()).toBe(true);
      expect(ends).toEqual([{ kind: 'failed', detail: 'the account is suspended' }]);
      await expect(transport.send(new Uint8Array([1]))).rejects.toMatchObject({ kind: 'closed' });
      expect(sockets).toHaveLength(1);
    } finally {
      clearAccountSuspension();
    }
  });

  it('a late 4403 of a socket opened for another account does not mark the active one', async () => {
    let active: string | null = 'a';
    const sockets: FakeSocket[] = [];
    const open = relayTransport(
      'wss://x/api/mail/relay',
      'wss://x/api/mail/relay',
      (url) => {
        const s = new FakeSocket(url);
        sockets.push(s);
        return s as unknown as WebSocket;
      },
      undefined,
      () => active
    );
    const pending = open({ onBytes: () => {}, onEnd: () => {} });
    sockets[0].accept();
    await pending;
    active = 'b';
    sockets[0].shut(4403);
    expect(isAccountSuspended()).toBe(false);
  });

  it('our close is closed_by_us; a text frame from the relay closes the socket', async () => {
    const { sockets, pending, ends } = opener();
    sockets[0].accept();
    const transport = await pending;
    sockets[0].onmessage?.({ data: 'text' });
    expect(sockets[0].closedWith).toBe(1002);
    transport.close();
    expect(sockets[0].closedWith).toBe(1000);
    sockets[0].shut(1000);
    expect(ends).toEqual([{ kind: 'closed_by_us' }]);
  });
});

describe('the context of a failed end', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('says how long the socket was quiet and how long ago the page changed screen', () => {
    expect(relayEndContext(10_000, 9_900, null, true)).toEqual({
      quietMs: 100,
      edgeKind: null,
      edgeAgoMs: null,
      visible: true,
    });
    expect(relayEndContext(10_000, 1_000, { at: 9_990, kind: 'hidden' }, false)).toEqual({
      quietMs: 9_000,
      edgeKind: 'hidden',
      edgeAgoMs: 10,
      visible: false,
    });
  });

  it('a socket that died while the tab was away reads quiet for long, with an edge just behind', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const { sockets, pending } = opener();
    sockets[0].accept();
    await pending;
    vi.advanceTimersByTime(300_000);
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(40);
    sockets[0].shut(1006);
    const fields = warn.mock.calls.find((c) => c[1] === 'ended')?.[2] as Record<string, unknown>;
    expect(fields).toMatchObject({
      kind: 'failed',
      aliveMs: 300_040,
      quietMs: 300_040,
      edgeKind: 'visible',
      edgeAgoMs: 40,
    });
  });

  it('a Page Lifecycle freeze/resume and `online` are edges too, the last one named', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const { sockets, pending } = opener();
    sockets[0].accept();
    await pending;
    vi.advanceTimersByTime(200_000);
    document.dispatchEvent(new Event('resume'));
    vi.advanceTimersByTime(10);
    window.dispatchEvent(new Event('online'));
    vi.advanceTimersByTime(5);
    sockets[0].shut(1006);
    const fields = warn.mock.calls.find((c) => c[1] === 'ended')?.[2] as Record<string, unknown>;
    expect(fields).toMatchObject({ edgeKind: 'online', edgeAgoMs: 5 });
  });

  it('a close that fires BEFORE the thaw edge reads the earlier hide edge, tab still hidden', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const hidden = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    const { sockets, pending } = opener();
    sockets[0].accept();
    await pending;
    document.dispatchEvent(new Event('visibilitychange'));
    vi.advanceTimersByTime(250_000);
    sockets[0].shut(1006);
    const fields = warn.mock.calls.find((c) => c[1] === 'ended')?.[2] as Record<string, unknown>;
    expect(fields).toMatchObject({ edgeKind: 'hidden', edgeAgoMs: 250_000, visible: false });
    hidden.mockRestore();
  });

  it('a frame resets the quiet clock, and the listener is gone after the end', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const remove = vi.spyOn(document, 'removeEventListener');
    const removeWin = vi.spyOn(window, 'removeEventListener');
    const { sockets, pending } = opener();
    sockets[0].accept();
    await pending;
    vi.advanceTimersByTime(60_000);
    sockets[0].onmessage?.({ data: new ArrayBuffer(1) });
    vi.advanceTimersByTime(5);
    sockets[0].shut(1006);
    const fields = warn.mock.calls.find((c) => c[1] === 'ended')?.[2] as Record<string, unknown>;
    expect(fields).toMatchObject({ aliveMs: 60_005, quietMs: 5, edgeKind: null, edgeAgoMs: null });
    for (const name of ['visibilitychange', 'freeze', 'resume'])
      expect(remove).toHaveBeenCalledWith(name, expect.any(Function));
    expect(removeWin).toHaveBeenCalledWith('online', expect.any(Function));
  });
});
