// @vitest-environment happy-dom
/**
 * THE REAL `Channel` of `@tauri-apps/api`, not a fake: the property the native socket now rests on
 * is that Tauri orders the messages of ONE channel by index, so an end that ARRIVES before the bytes
 * sent ahead of it (a small JSON is evaluated at once, a 1 KiB raw payload is fetched) is still
 * handed to the transport after them (docs/wiki/mail-client-transport.md#the-native-socket-tauri).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { Channel } from '@tauri-apps/api/core';
import {
  tauriSocketTransport,
  type NativeSocketBridge,
  type NativeSocketMessage,
} from './tauriSocketTransport';
import type { TransportEnd } from './transport';

/** What the page's `window.__TAURI_INTERNALS__` keeps: the callbacks a channel registered. */
const callbacks = new Map<number, (raw: unknown) => void>();

beforeEach(() => {
  callbacks.clear();
  let next = 1;
  (window as unknown as { __TAURI_INTERNALS__: unknown }).__TAURI_INTERNALS__ = {
    transformCallback: (cb: (raw: unknown) => void) => {
      const id = next++;
      callbacks.set(id, cb);
      return id;
    },
    unregisterCallback: (id: number) => callbacks.delete(id),
  };
});

describe('the native socket over the real Tauri Channel', () => {
  it('hands the bytes over BEFORE the end, though the end (index 1) arrives first', async () => {
    let channel: Channel<NativeSocketMessage> | null = null;
    const bridge: NativeSocketBridge = {
      open: async (onEvent) => {
        channel = onEvent;
        return 1;
      },
      write: async () => {},
      close: async () => {},
      closeAll: async () => 0,
      newChannel: <T>() => new Channel<T>(),
    };
    const order: string[] = [];
    await tauriSocketTransport(bridge)({
      onBytes: (b) => order.push(`bytes:${b.length}`),
      onEnd: (e: TransportEnd) => order.push(`end:${e.kind}`),
    });
    const deliver = callbacks.get((channel as unknown as { id: number }).id)!;
    // The end first (index 1), then the fetched bytes (index 0).
    deliver({ message: { reason: 'peer_closed' }, index: 1 });
    expect(order).toEqual([]);
    deliver({ message: new Uint8Array([1, 2, 3]).buffer, index: 0 });
    expect(order).toEqual(['bytes:3', 'end:peer_closed']);
  });
});
