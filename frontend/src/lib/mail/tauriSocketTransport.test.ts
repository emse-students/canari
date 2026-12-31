import { describe, expect, it, vi } from 'vitest';
import type { Channel } from '@tauri-apps/api/core';
import {
  MAX_NATIVE_WRITE_BYTES,
  describeNativeEnd,
  nativeEnd,
  tauriSocketTransport,
  type NativeSocketBridge,
  type NativeSocketMessage,
} from './tauriSocketTransport';

/** Every `invoke` the default bridge makes: the Tauri IPC, played here. */
const invoked = vi.hoisted(() => [] as { cmd: string; args: unknown; options: unknown }[]);

vi.mock('@tauri-apps/api/core', () => ({
  invoke: async (cmd: string, args?: unknown, options?: unknown) => {
    invoked.push({ cmd, args, options });
    if (cmd === 'mail_socket_open') return 7;
    if (cmd === 'mail_socket_close_all') return 0;
    return undefined;
  },
  Channel: class {
    onmessage: (m: unknown) => void = () => {};
  },
}));

/** What the native side decodes from a write's `data`: standard base64, once. */
function decodeOnce(data: string): Uint8Array {
  return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
}
import type { TransportEnd } from './transport';
import { sameBytes } from '$lib/utils/hex';

/** A bridge whose native side the test plays. */
class FakeBridge implements NativeSocketBridge {
  /** The ONE channel of the socket: its bytes and, last, its end. */
  channel: Channel<NativeSocketMessage> | null = null;
  writes: { id: number; bytes: Uint8Array }[] = [];
  closes: number[] = [];
  closeAlls = 0;
  /** What happened, in order: `closeAll` and `open`. */
  calls: string[] = [];
  refuseOpen: unknown = null;
  refuseWrite = false;

  async open(onEvent: Channel<NativeSocketMessage>): Promise<number> {
    this.calls.push('open');
    if (this.refuseOpen) throw this.refuseOpen;
    this.channel = onEvent;
    return 7;
  }
  async write(id: number, bytes: Uint8Array): Promise<void> {
    if (this.refuseWrite) throw { kind: 'unknown_socket' };
    this.writes.push({ id, bytes });
  }
  async close(id: number): Promise<void> {
    this.closes.push(id);
  }
  async closeAll(): Promise<number> {
    this.closeAlls++;
    this.calls.push('closeAll');
    return 2;
  }
  newChannel<T>(): Channel<T> {
    return { onmessage: () => {} } as unknown as Channel<T>;
  }
}

function handlers() {
  const received: number[][] = [];
  const ends: TransportEnd[] = [];
  return {
    received,
    ends,
    handlers: {
      onBytes: (b: Uint8Array) => received.push([...b]),
      onEnd: (e: TransportEnd) => ends.push(e),
    },
  };
}

describe('nativeEnd', () => {
  it("maps the Rust side's tagged end", () => {
    expect(nativeEnd({ reason: 'peer_closed' })).toEqual({ kind: 'peer_closed' });
    expect(nativeEnd({ reason: 'closed_by_page' })).toEqual({ kind: 'closed_by_us' });
    expect(nativeEnd({ reason: 'read_failed', detail: 'reset' })).toEqual({
      kind: 'failed',
      detail: 'read_failed: reset',
    });
  });
});

describe('describeNativeEnd', () => {
  it('names the failure by its OS class, in clear, where the detail prose is redacted', () => {
    expect(describeNativeEnd({ reason: 'read_failed', detail: 'x', kind: 'TimedOut' })).toBe(
      'read_failed (TimedOut)'
    );
    expect(describeNativeEnd({ reason: 'write_failed', detail: 'x', kind: 'BrokenPipe' })).toBe(
      'write_failed (BrokenPipe)'
    );
    expect(describeNativeEnd({ reason: 'read_failed', detail: 'x' })).toContain('older native');
    expect(describeNativeEnd({ reason: 'peer_closed' })).toBe('peer_closed');
  });
});

describe('tauriSocketTransport', () => {
  it("closes the previous document's sockets once, before this document's first open", async () => {
    const bridge = new FakeBridge();
    const open = tauriSocketTransport(bridge);
    await open(handlers().handlers);
    await open(handlers().handlers);
    expect(bridge.closeAlls).toBe(1);
    expect(bridge.calls).toEqual(['closeAll', 'open', 'open']);
  });

  it('writes raw bytes to its socket id and hands received bytes over', async () => {
    const bridge = new FakeBridge();
    const h = handlers();
    const transport = await tauriSocketTransport(bridge)(h.handlers);
    await transport.send(new Uint8Array([22, 3, 1]));
    expect(bridge.writes).toEqual([{ id: 7, bytes: new Uint8Array([22, 3, 1]) }]);
    bridge.channel!.onmessage(new Uint8Array([23, 3, 3]).buffer);
    expect(h.received).toEqual([[23, 3, 3]]);
  });

  it('hands the last bytes over BEFORE the end that follows them on the one channel', async () => {
    // The server's answer to a wrong password is sent right before it closes: an end that reached
    // the page ahead of those bytes (two channels, one fetched) cut the answer into a "transport".
    const bridge = new FakeBridge();
    const h = handlers();
    await tauriSocketTransport(bridge)(h.handlers);
    bridge.channel!.onmessage(new Uint8Array([23, 3, 3]).buffer);
    bridge.channel!.onmessage({ reason: 'peer_closed' });
    expect(h.received).toEqual([[23, 3, 3]]);
    expect(h.ends).toEqual([{ kind: 'peer_closed' }]);
  });

  it('opens ONE channel for the bytes and the end', async () => {
    invoked.length = 0;
    const open = tauriSocketTransport();
    await open(handlers().handlers);
    const call = invoked.find((c) => c.cmd === 'mail_socket_open');
    expect(Object.keys(call!.args as object)).toEqual(['onEvent']);
  });

  it('an open refused natively is unreachable', async () => {
    const bridge = new FakeBridge();
    bridge.refuseOpen = { kind: 'connect_failed', detail: 'timed out' };
    await expect(tauriSocketTransport(bridge)(handlers().handlers)).rejects.toMatchObject({
      kind: 'unreachable',
    });
  });

  it('ends once; after the end a send is refused and close does nothing', async () => {
    const bridge = new FakeBridge();
    const h = handlers();
    const transport = await tauriSocketTransport(bridge)(h.handlers);
    bridge.channel!.onmessage({ reason: 'peer_closed' });
    bridge.channel!.onmessage({ reason: 'closed_by_page' });
    bridge.channel!.onmessage(new Uint8Array([1]).buffer);
    expect(h.ends).toEqual([{ kind: 'peer_closed' }]);
    expect(h.received).toEqual([]);
    await expect(transport.send(new Uint8Array([1]))).rejects.toMatchObject({ kind: 'closed' });
    transport.close();
    expect(bridge.closes).toEqual([]);
  });

  it('serialises concurrent sends: every slice of the first, then the second', async () => {
    const bridge = new FakeBridge();
    const transport = await tauriSocketTransport(bridge)(handlers().handlers);
    const upload = new Uint8Array(MAX_NATIVE_WRITE_BYTES + 1).fill(1);
    const closeNotify = new Uint8Array([21, 3, 3]);
    // Not awaited one after the other: the second is asked while the first is between its slices.
    await Promise.all([transport.send(upload), transport.send(closeNotify)]);
    expect(bridge.writes.map((w) => w.bytes.length)).toEqual([MAX_NATIVE_WRITE_BYTES, 1, 3]);
    expect(bridge.writes[2].bytes).toEqual(closeNotify);
  });

  it('a send queued behind a refused one rejects as closed without writing, and does not wedge', async () => {
    const bridge = new FakeBridge();
    const transport = await tauriSocketTransport(bridge)(handlers().handlers);
    bridge.refuseWrite = true;
    const first = transport.send(new Uint8Array([1]));
    const second = transport.send(new Uint8Array([2]));
    await expect(first).rejects.toMatchObject({ kind: 'closed' });
    bridge.refuseWrite = false;
    await expect(second).rejects.toMatchObject({ kind: 'closed' });
    await expect(transport.send(new Uint8Array([3]))).rejects.toMatchObject({ kind: 'closed' });
    expect(bridge.writes).toEqual([]);
  });

  it('close asks the native side to close its socket; a refused write is closed', async () => {
    const bridge = new FakeBridge();
    const transport = await tauriSocketTransport(bridge)(handlers().handlers);
    transport.close();
    expect(bridge.closes).toEqual([7]);
    bridge.refuseWrite = true;
    await expect(transport.send(new Uint8Array([1]))).rejects.toMatchObject({ kind: 'closed' });
  });
});

describe('the default bridge (Tauri IPC)', () => {
  it('sends a write as ONE base64 string argument, encoded once, every byte 0x00-0xFF intact', async () => {
    invoked.length = 0;
    const transport = await tauriSocketTransport()(handlers().handlers);
    const bytes = new Uint8Array(512).map((_, i) => i % 256);
    await transport.send(bytes);
    const writes = invoked.filter((c) => c.cmd === 'mail_socket_write');
    expect(writes).toHaveLength(1);
    // A JSON argument (what Android's IPC delivers), no raw body, no header.
    expect(writes[0].options).toBeUndefined();
    const { id, data } = writes[0].args as { id: number; data: unknown };
    expect(id).toBe(7);
    expect(typeof data).toBe('string');
    expect(decodeOnce(data as string)).toEqual(bytes);
  });

  it('slices a send past the native cap into writes the native side accepts, in order', async () => {
    invoked.length = 0;
    const transport = await tauriSocketTransport()(handlers().handlers);
    const bytes = new Uint8Array(MAX_NATIVE_WRITE_BYTES * 2 + 3).map((_, i) => (i * 7) % 256);
    await transport.send(bytes);
    const decoded = invoked
      .filter((c) => c.cmd === 'mail_socket_write')
      .map((c) => decodeOnce((c.args as { data: string }).data));
    expect(decoded.map((d) => d.length)).toEqual([
      MAX_NATIVE_WRITE_BYTES,
      MAX_NATIVE_WRITE_BYTES,
      3,
    ]);
    const joined = new Uint8Array(bytes.length);
    let at = 0;
    for (const d of decoded) {
      joined.set(d, at);
      at += d.length;
    }
    expect(sameBytes(joined, bytes)).toBe(true);
  });
});
