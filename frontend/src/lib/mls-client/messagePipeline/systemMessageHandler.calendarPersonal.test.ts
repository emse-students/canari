// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';

const receive = vi.hoisted(() => vi.fn());
vi.mock('$lib/timetable/personalLayerSync', () => ({ receivePersonalSnapshot: receive }));

import { handleSystemEvent } from './systemMessageHandler';
import { personalLayerWasLost, clearPersonalLayerLost } from '$lib/timetable/personalLayerLost';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * `calendar_personal` on the LIVE path: a snapshot of the Calendrier's personal layer sent by one of the
 * account's own devices on its self thread. Applied only there, and only from the account itself.
 */
function makeCtx(over: Record<string, unknown> = {}, convoType = 'self') {
  const conversations = new Map<string, any>();
  conversations.set('self1', { id: 'self1', conversationType: convoType, messages: [] });
  return {
    mlsService: { getDeviceId: () => 'device-me' },
    storage: null,
    userId: 'me',
    deviceKey: () => 'device-key',
    conversations,
    messageReactions: new ReactionsByConversation(),
    addMessageToChat: vi.fn(),
    batchAddMessages: vi.fn(),
    deleteConversation: vi.fn(),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    getSelectedContact: () => null,
    setSelectedContact: vi.fn(),
    log: vi.fn(),
    convo: {},
    convoKey: 'self1',
    senderNorm: 'me',
    deliveryMeta: { queuedCreatedAt: 5000 },
    persistMlsStateNow: vi.fn(),
    ...over,
  };
}

const frame = { v: 1, e: [] };

describe('handleSystemEvent - calendar_personal', () => {
  it("hands the account's own snapshot on its self thread to the layer, with the device key", async () => {
    receive.mockReset().mockResolvedValue({ merged: true, answered: false, dropped: 0 });
    const ctx = makeCtx({ deliveryMeta: { senderDeviceId: 'device-peer' } });
    expect(await handleSystemEvent('calendar_personal', frame, ctx as any)).toBe(true);
    // The device the delivery names as the sender rides along: the layer credits its acknowledgements to it.
    expect(receive).toHaveBeenCalledWith('me', 'device-key', 'self1', frame, 'device-peer');
  });

  it('refuses a frame another member sent, and ACKs it', async () => {
    receive.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx({ senderNorm: 'someone-else' });
    expect(await handleSystemEvent('calendar_personal', frame, ctx as any)).toBe(true);
    expect(receive).not.toHaveBeenCalled();
  });

  it('refuses a frame that rode any group other than the self thread', async () => {
    receive.mockReset();
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx({}, 'group');
    expect(await handleSystemEvent('calendar_personal', frame, ctx as any)).toBe(true);
    expect(receive).not.toHaveBeenCalled();
  });

  it('keeps nothing and says so when no device key is in hand (a locked session)', async () => {
    receive.mockReset();
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx({ deviceKey: () => '' });
    expect(await handleSystemEvent('calendar_personal', frame, ctx as any)).toBe(true);
    expect(receive).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalled();
    // A snapshot consumed once is never re-sent: the durable mark makes this device ask again.
    expect(personalLayerWasLost('me')).toBe(true);
    clearPersonalLayerLost('me');
  });

  it('marks a dropped snapshot when the layer refuses it, and not a stranger frame', async () => {
    clearPersonalLayerLost('me');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    receive.mockReset().mockResolvedValue({ refused: 'cannot be examined' });
    await handleSystemEvent('calendar_personal', frame, makeCtx() as any);
    // The layer itself marks a refusal it takes; the handler only logs it.
    await handleSystemEvent('calendar_personal', frame, makeCtx({ senderNorm: 'other' }) as any);
    expect(personalLayerWasLost('me')).toBe(false);
  });

  it('marks its own frame arriving on a row not yet typed self', async () => {
    clearPersonalLayerLost('me');
    vi.spyOn(console, 'error').mockImplementation(() => {});
    await handleSystemEvent('calendar_personal', frame, makeCtx({}, 'group') as any);
    expect(personalLayerWasLost('me')).toBe(true);
    clearPersonalLayerLost('me');
  });
});
