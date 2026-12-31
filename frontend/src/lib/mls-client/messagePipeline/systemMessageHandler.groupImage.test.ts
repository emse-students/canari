import { afterEach, describe, expect, it, vi } from 'vitest';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

// Resolve names offline: identity function so the handler runs without the user store / network.
vi.mock('$lib/utils/users/displayName', () => ({
  resolveDisplayNames: vi.fn(async () => (id: string) => id),
}));

import { handleSystemEvent } from './systemMessageHandler';
import { groupImageRefOf, forgetGroupImageRefs } from '$lib/utils/chat/groupImageRefs.svelte';
import { BUNDLE_SERVER_TIME_SKEW_MS } from '$lib/utils/chat/messageTime';

/**
 * A GROUP'S PICTURE IS THE NEWEST ONE ITS MEMBERS STATED (owner, 2026-12-30: encrypted like a
 * conversation attachment). The `groupImageChanged` frame carries the id and the key inside the MLS
 * content, and is dated and ordered by the group name's rule (`groupImage.ts`).
 */
const T = Date.UTC(2026, 11, 30, 9, 0, 0);
const IMAGE = {
  key: 'c'.repeat(64),
  iv: 'd'.repeat(24),
  mimeType: 'image/jpeg',
  size: 2048,
};

function device(conversationType: 'group' | 'direct' = 'group') {
  const convo = {
    id: 'g1',
    contactName: 'g1',
    lifecycle: 'active',
    messages: [],
    name: 'Groupe',
    conversationType,
  };
  const conversations = new Map<string, any>([['g1', convo]]);
  const saveConversation = vi.fn().mockResolvedValue(undefined);
  const addMessageToChat = vi.fn().mockResolvedValue(undefined);
  const ctx = {
    mlsService: {},
    storage: {},
    userId: 'me',
    deviceKey: () => 'device-key',
    conversations,
    messageReactions: new ReactionsByConversation(),
    addMessageToChat,
    batchAddMessages: vi.fn(),
    deleteConversation: vi.fn().mockResolvedValue(undefined),
    saveConversation,
    getSelectedContact: () => 'g1',
    setSelectedContact: vi.fn(),
    onReadStateAdvanced: vi.fn(),
    log: vi.fn(),
    convoKey: 'g1',
    persistMlsStateNow: vi.fn(),
  };
  const frame = (
    data: Record<string, unknown>,
    serverAt: number | undefined,
    sentAt: number = serverAt ?? T
  ) =>
    handleSystemEvent('groupImageChanged', data, {
      ...ctx,
      convo: conversations.get('g1'),
      senderNorm: 'alice',
      messageId: crypto.randomUUID(),
      sentAt,
      deliveryMeta: serverAt === undefined ? undefined : { queuedCreatedAt: serverAt },
    } as never);
  return { conversations, saveConversation, addMessageToChat, frame };
}

describe('a received groupImageChanged frame', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    forgetGroupImageRefs();
  });

  it('keeps the id AND the key, dated, in one saved row, and teaches the avatar registry', async () => {
    const phone = device();
    await phone.frame({ imageMediaId: 'pic-1', image: IMAGE }, T);
    expect(phone.conversations.get('g1')).toMatchObject({
      imageMediaId: 'pic-1',
      imageRef: IMAGE,
      imageAt: T,
    });
    expect(phone.saveConversation).toHaveBeenCalledWith('g1');
    expect(groupImageRefOf('g1', 'pic-1')).toEqual(IMAGE);
  });

  it('an OLDER picture read after a newer one does not put the older picture back', async () => {
    const phone = device();
    await phone.frame({ imageMediaId: 'new', image: IMAGE }, T + 60_000);
    await phone.frame({ imageMediaId: 'old', image: IMAGE }, T);
    expect(phone.conversations.get('g1').imageMediaId).toBe('new');
    expect(phone.conversations.get('g1').imageAt).toBe(T + 60_000);
  });

  it('a removal is a statement too: a replayed older picture does not walk it back', async () => {
    const phone = device();
    await phone.frame({ imageMediaId: 'pic', image: IMAGE }, T);
    await phone.frame({ imageMediaId: null }, T + 1_000);
    await phone.frame({ imageMediaId: 'pic', image: IMAGE }, T);
    expect(phone.conversations.get('g1').imageMediaId).toBeNull();
    expect(phone.conversations.get('g1').imageRef).toBeUndefined();
  });

  it('a PUBLIC picture an older client set is still read, with no key', async () => {
    const phone = device();
    await phone.frame({ imageMediaId: 'pub-1' }, T);
    expect(phone.conversations.get('g1')).toMatchObject({ imageMediaId: 'pub-1', imageAt: T });
    expect(phone.conversations.get('g1').imageRef).toBeUndefined();
  });

  it('a frame with no server time changes nothing, says why at ERROR, and still draws the notice', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const phone = device();
    await phone.frame({ imageMediaId: 'pic', image: IMAGE }, undefined);
    expect(phone.conversations.get('g1').imageMediaId).toBeUndefined();
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('no server time');
    expect(phone.addMessageToChat).toHaveBeenCalledTimes(1);
  });

  it('a server time far from the signed sentAt is refused: a hostile stamp locks nothing in', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const phone = device();
    await phone.frame({ imageMediaId: 'pic', image: IMAGE }, T + BUNDLE_SERVER_TIME_SKEW_MS + 5, T);
    expect(phone.conversations.get('g1').imageMediaId).toBeUndefined();
  });

  it('malformed key material is refused and never read as a public id', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const phone = device();
    await phone.frame({ imageMediaId: 'pic', image: { key: 'nope' } }, T);
    expect(phone.conversations.get('g1').imageMediaId).toBeUndefined();
    expect(groupImageRefOf('g1', 'pic')).toBeUndefined();
  });

  it('inside a DM names its true cause and changes nothing', async () => {
    const phone = device('direct');
    await phone.frame({ imageMediaId: 'pic', image: IMAGE }, T);
    expect(phone.conversations.get('g1').imageMediaId).toBeUndefined();
  });
});
