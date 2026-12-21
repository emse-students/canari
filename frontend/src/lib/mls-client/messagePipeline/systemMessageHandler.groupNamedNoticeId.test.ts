// Resolve names offline: identity function so the handler runs without the user store / network.
vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames: vi.fn(async () => (id: string) => id),
  knownDisplayNameOrId: vi.fn((id: string) => id),
}));

import { handleSystemEvent } from './systemMessageHandler';
import { applyReplaySystemEvent } from '$lib/utils/chat/historySystemEvents';
import { groupNameNoticeId } from '$lib/envelope';
import { mkSystem } from '$lib/proto/codec';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * THE NOTICE A SILENT `groupNamed` STATEMENT DRAWS HAS NO FRAME ID, SO IT DERIVES ONE.
 *
 * A statement is sent with `mkSystem` (no id). The day it changes the name shown, the live handler of
 * every device, the archive replay and a peer's bundle each write a notice; before the derived id
 * each minted a random one and one statement stacked a bubble per device read and per replay.
 */
const SENT_AT = 1_700_000_000_000;
const SERVER_AT = SENT_AT + 500;
const NAME = 'Nouveau nom';

function liveCtx(deviceName: string, times: { sentAt?: number; serverAt?: number } = {}) {
  const convo = { id: 'g1', isGroup: true, lifecycle: 'active', messages: [], name: 'Liste' };
  const conversations = new Map<string, any>([['g1', convo]]);
  return {
    mlsService: {},
    storage: null,
    userId: deviceName,
    deviceKey: () => `key-${deviceName}`,
    conversations,
    messageReactions: new ReactionsByConversation(),
    addMessageToChat: vi.fn().mockResolvedValue(undefined),
    batchAddMessages: vi.fn(),
    deleteConversation: vi.fn().mockResolvedValue(undefined),
    saveConversation: vi.fn().mockResolvedValue(undefined),
    getSelectedContact: () => 'g1',
    setSelectedContact: vi.fn(),
    onReadStateAdvanced: vi.fn(),
    log: vi.fn(),
    convo,
    convoKey: 'g1',
    senderNorm: 'bob',
    // The silent statement: no frame id, the frame's own clock and the server's acceptance.
    messageId: undefined,
    sentAt: 'sentAt' in times ? times.sentAt : SENT_AT,
    deliveryMeta: { queuedCreatedAt: 'serverAt' in times ? times.serverAt : SERVER_AT },
    persistMlsStateNow: vi.fn(),
  };
}

async function liveId(
  deviceName: string,
  times?: { sentAt?: number; serverAt?: number }
): Promise<string | undefined> {
  const ctx = liveCtx(deviceName, times);
  await handleSystemEvent('groupNamed', { name: NAME }, ctx as any);
  expect(ctx.addMessageToChat).toHaveBeenCalledTimes(1);
  return ctx.addMessageToChat.mock.calls[0][3].messageId;
}

async function replayId(
  times: { sentAt?: number; serverIso?: string } = {
    sentAt: SENT_AT,
    serverIso: new Date(SERVER_AT).toISOString(),
  }
): Promise<string | undefined> {
  const frame = mkSystem('groupNamed', JSON.stringify({ name: NAME }));
  const pushed: any[] = [];
  const row = { id: 'g1', isGroup: true, messages: [], name: 'Liste' } as any;
  await applyReplaySystemEvent({
    parsed: { system: frame.system, messageId: '', sentAt: times.sentAt },
    msg: { sender_id: 'bob', timestamp: times.serverIso },
    contactName: 'g1',
    userId: 'alice',
    conversationId: 'g1',
    getConversation: () => row,
    setConversation: vi.fn(),
    messageReactions: new ReactionsByConversation(),
    reactionUpdates: new Map(),
    deletedMessages: new Map(),
    editedMessages: new Map(),
    readWatermarkUpdates: {},
    serverReadWatermarkUpdates: {},
    historyFloorUpdate: { at: 0 },
    pushPendingMessage: (entry: any) => pushed.push(entry),
    dropOwnExcluded: async (messages: any) => messages,
  } as any);
  return pushed[0]?.messageId;
}

describe('the notice of a silent groupNamed statement has a derived id', () => {
  beforeEach(() => vi.clearAllMocks());

  it('two devices reading the same statement derive the same id', async () => {
    const onPhone = await liveId('phone');
    const onLaptop = await liveId('laptop');
    expect(onPhone).toBeTruthy();
    expect(onPhone).toBe(onLaptop);
  });

  it('a replay of the statement derives the id the live path wrote (one row, not two)', async () => {
    const live = await liveId('phone');
    const replayed = await replayId();
    expect(replayed).toBe(live);
    expect(live).toBe(groupNameNoticeId('g1', 'bob', NAME, SENT_AT));
  });

  it('a different statement (name, sender, instant, group) derives a different id', () => {
    const base = groupNameNoticeId('g1', 'bob', NAME, SENT_AT);
    expect(groupNameNoticeId('g1', 'bob', 'Autre', SENT_AT)).not.toBe(base);
    expect(groupNameNoticeId('g1', 'carol', NAME, SENT_AT)).not.toBe(base);
    expect(groupNameNoticeId('g1', 'bob', NAME, SENT_AT + 1)).not.toBe(base);
    expect(groupNameNoticeId('g2', 'bob', NAME, SENT_AT)).not.toBe(base);
    expect(groupNameNoticeId('g1', 'bob', NAME, undefined)).toBeUndefined();
  });

  it('a statement with NO sentAt is refused upstream: no name change, no notice, in either path', async () => {
    // `readRenameFrame` demands the signed `sentAt`, so the id never needs a server-time fallback
    // (whose live number and replay ISO-string forms could otherwise diverge).
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ctx = liveCtx('phone', { sentAt: undefined });
    await handleSystemEvent('groupNamed', { name: NAME }, ctx as any);
    expect(ctx.addMessageToChat).not.toHaveBeenCalled();
    expect(ctx.convo.name).toBe('Liste');
    const iso = new Date(SERVER_AT + 0.123).toISOString();
    expect(await replayId({ sentAt: undefined, serverIso: iso })).toBeUndefined();
    warn.mockRestore();
  });

  it('a notice with no id and no date at all says there is no date to derive one from', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = liveCtx('phone', { sentAt: undefined, serverAt: undefined });
    await handleSystemEvent('memberAdded', { newUsers: ['carol'] }, ctx as any);
    expect(ctx.addMessageToChat).not.toHaveBeenCalled();
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain(
      'no date to derive an id from'
    );
    error.mockRestore();
  });

  it('with a date but no id, the line says the frame carries no id', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = liveCtx('phone');
    await handleSystemEvent('memberAdded', { newUsers: ['carol'] }, ctx as any);
    expect(ctx.addMessageToChat).not.toHaveBeenCalled();
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('carries no message id');
    error.mockRestore();
  });

  it('a frame that carries its own id keeps it', async () => {
    const ctx = { ...liveCtx('phone'), messageId: 'frame-id-9' };
    await handleSystemEvent('groupNamed', { name: NAME }, ctx as any);
    expect(ctx.addMessageToChat.mock.calls[0][3].messageId).toBe('frame-id-9');
  });
});
