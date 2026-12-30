/**
 * WHICH FRAMES RING SOMEBODY (owner, 2026-12-30): a reaction placement names the author of the message
 * it reacts to, in clear, so the server wakes their devices visibly while the emoji stays sealed.
 * Everything else stays as it was - a message visible, any other control frame silent and nameless.
 */
import { describe, expect, it, vi } from 'vitest';

vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({
  appendLog: () => {},
  globalSession: {},
  globalConvs: {},
  globalMessaging: {},
  globalChannels: {},
  globalNotifs: {},
}));

import { deliveryForOutboxEntry } from './outbox';
import { encodeAppMessage, mkReaction } from '$lib/proto/codec';
import { DELIVERY } from '$lib/mls-client/frameDelivery';
import type { OutboxEntry } from '$lib/db/types';

const control = (proto: Uint8Array): OutboxEntry =>
  ({ kind: 'control', controlProto: proto }) as unknown as OutboxEntry;

describe('deliveryForOutboxEntry', () => {
  it('names the author of a placed reaction, still silent and durable', () => {
    const entry = control(encodeAppMessage(mkReaction('m1', '\u{1f44d}', 5, false, 'author-1')));
    expect(deliveryForOutboxEntry(entry)).toEqual({
      ...DELIVERY.mutation,
      notifyUserId: 'author-1',
    });
  });

  it('names nobody for a reaction taken back', () => {
    const entry = control(encodeAppMessage(mkReaction('m1', '\u{1f44d}', 5, true, 'author-1')));
    expect(deliveryForOutboxEntry(entry)).toBe(DELIVERY.mutation);
  });

  it('names nobody for a reaction whose author the reactor did not know', () => {
    const entry = control(encodeAppMessage(mkReaction('m1', '\u{1f44d}', 5)));
    expect(deliveryForOutboxEntry(entry)).toBe(DELIVERY.mutation);
  });

  it('keeps a message visible and any other control frame plain', () => {
    expect(deliveryForOutboxEntry({ kind: 'text' } as unknown as OutboxEntry)).toBe(
      DELIVERY.visible
    );
    expect(deliveryForOutboxEntry({ kind: 'control' } as unknown as OutboxEntry)).toBe(
      DELIVERY.mutation
    );
  });
});
