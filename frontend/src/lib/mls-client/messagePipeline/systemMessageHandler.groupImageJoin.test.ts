// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'me' }));
vi.mock('$lib/users/blocks', () => ({ isBlockedWith: vi.fn(async () => false) }));

import { handleSystemEvent } from './systemMessageHandler';
import { digestIdentity } from '$lib/utils/chat/historyDigestRendezvous';
import { forgetHistoryAsks, noteJoinSolicited } from '$lib/utils/chat/historyAddressing';
import { groupImageRefOf, forgetGroupImageRefs } from '$lib/utils/chat/groupImageRefs.svelte';
import { historySealAad, mintHistoryAnswerKey, sealHistoryContent } from '$lib/crypto/historySeal';
import { fakeHistorySealEngine } from '$lib/mls-client/test/fixtures/fakeHistorySealEngine';
import { noteHistoryAsk } from '$lib/utils/chat/historyAddressing';
import { noteRegisterOwed } from '$lib/utils/chat/registerOwed';

/**
 * THE INVITER'S JOIN PUSH CARRIES THE GROUP'S ENCRYPTED PICTURE (owner, 2026-12-30): the server names
 * no sealed picture, so a member admitted after the last picture frame learns it, key included, ONLY
 * from the members - bounded by the push and taken only onto a row no frame has dated, as the name is.
 */
const IMAGE = { key: 'e'.repeat(64), iv: 'f'.repeat(24), mimeType: 'image/jpeg', size: 1024 };
const TO_ME = digestIdentity('me', 'device-me');
const JOIN_PUSH = {
  senderNorm: 'inviter',
  deliveryMeta: {
    channel: 'live',
    addressed: true,
    senderDeviceId: 'inviter-device',
    queuedCreatedAt: 1_000_000,
  },
};

/** What the member-only list says the server's row holds for g1 (a dated statement, or nothing). */
type Served = { imageAt: number; imageStatementId: string | null } | null;

function makeCtx(held: Record<string, unknown> = {}, served: Served = null) {
  const conversations = new Map<string, any>();
  conversations.set('g1', {
    id: 'g1',
    unreadCount: 0,
    readWatermarks: {},
    messages: [],
    name: 'Groupe',
    conversationType: 'group',
    ...held,
  });
  return {
    mlsService: {
      getDeviceId: () => 'device-me',
      getGroupMemberIdentities: vi.fn(async () => ['me:device-me', 'inviter:inviter-device']),
      getUserGroups: vi.fn(async () => [{ groupId: 'g1', isGroup: true, ...served }]),
    },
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
    onReadStateAdvanced: vi.fn(),
    log: vi.fn(),
    convo: conversations.get('g1'),
    convoKey: 'g1',
    persistMlsStateNow: vi.fn(),
    ...JOIN_PUSH,
  };
}

const push = (ctx: ReturnType<typeof makeCtx>, groupImage: unknown) =>
  handleSystemEvent(
    'history_bundle',
    { messages: [], to: TO_ME, join: true, last: true, groupImage },
    ctx as any
  );

describe('history_bundle restates the dated group picture (groupImage.ts)', () => {
  beforeEach(() => {
    forgetHistoryAsks();
    forgetGroupImageRefs();
    noteJoinSolicited('g1', 'inviter', 1);
  });

  it("the inviter's join push gives a newcomer the picture AND its key", async () => {
    const ctx = makeCtx();
    await push(ctx, { mediaId: 'pic-1', at: 900_000, image: IMAGE });
    expect(ctx.conversations.get('g1')).toMatchObject({
      imageMediaId: 'pic-1',
      imageRef: IMAGE,
      imageAt: 900_000,
    });
    expect(groupImageRefOf('g1', 'pic-1')).toEqual(IMAGE);
  });

  it('a date later than the push carrying it is refused at ERROR', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx();
    await push(ctx, { mediaId: 'pic-1', at: 2_000_000, image: IMAGE });
    expect(ctx.conversations.get('g1').imageMediaId).toBeUndefined();
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('[GROUP_IMAGE] REFUSED');
    error.mockRestore();
  });

  // THE RE-ADMITTED DEVICE: offline past the queue's retention it missed the latest picture frame,
  // holds an OLDER dated picture, and the server names no encrypted one - the members' restatement
  // carrying a NEWER date is the only route, and it follows the frame's own order.
  it('a restatement with a NEWER date replaces an older dated picture (re-admission)', async () => {
    const ctx = makeCtx(
      { imageMediaId: 'old', imageRef: IMAGE, imageAt: 800_000 },
      { imageAt: 900_000, imageStatementId: 'new' }
    );
    await push(ctx, { mediaId: 'new', at: 900_000, image: { ...IMAGE, key: 'd'.repeat(64) } });
    expect(ctx.conversations.get('g1')).toMatchObject({ imageMediaId: 'new', imageAt: 900_000 });
    expect(groupImageRefOf('g1', 'new')?.key).toBe('d'.repeat(64));
  });

  it('a restated REMOVAL newer than the row takes the picture away', async () => {
    const ctx = makeCtx(
      { imageMediaId: 'old', imageRef: IMAGE, imageAt: 800_000 },
      { imageAt: 900_000, imageStatementId: null }
    );
    await push(ctx, { mediaId: null, at: 900_000 });
    expect(ctx.conversations.get('g1').imageMediaId).toBeNull();
    expect(ctx.conversations.get('g1').imageRef).toBeUndefined();
  });

  it('never beats a LATER picture a frame already dated here', async () => {
    const ctx = makeCtx({ imageMediaId: 'mine', imageRef: IMAGE, imageAt: 950_000 });
    await push(ctx, { mediaId: 'older', at: 900_000, image: IMAGE });
    expect(ctx.conversations.get('g1')).toMatchObject({ imageMediaId: 'mine', imageAt: 950_000 });
  });

  // THE FORGED RESTATEMENT THE REVIEW NAMED: any member can word a restatement dated just below the
  // push time. Over a row a frame dated it is taken only when it IS the server's own statement.
  it('a restatement the server does not hold never replaces a dated picture', async () => {
    const ctx = makeCtx(
      { imageMediaId: 'old', imageRef: IMAGE, imageAt: 800_000 },
      { imageAt: 850_000, imageStatementId: 'real' }
    );
    await push(ctx, { mediaId: 'hostile', at: 999_999, image: IMAGE });
    expect(ctx.conversations.get('g1')).toMatchObject({ imageMediaId: 'old', imageAt: 800_000 });
  });

  it('the right date with an id the server does not hold is refused too', async () => {
    const ctx = makeCtx(
      { imageMediaId: 'old', imageRef: IMAGE, imageAt: 800_000 },
      { imageAt: 900_000, imageStatementId: 'real' }
    );
    await push(ctx, { mediaId: 'hostile', at: 900_000, image: IMAGE });
    expect(ctx.conversations.get('g1').imageMediaId).toBe('old');
  });

  // THE NEWCOMER: its row is undated, so the plain order would take ANY restatement below the push.
  it('a restatement the server does not hold never lands on an UNDATED row either', async () => {
    const ctx = makeCtx({}, { imageAt: 850_000, imageStatementId: 'real' });
    await push(ctx, { mediaId: 'hostile', at: 999_999, image: IMAGE });
    expect(ctx.conversations.get('g1').imageMediaId).toBeUndefined();
    expect(ctx.conversations.get('g1').imageAt).toBeUndefined();
  });

  it("the server's own statement lands on an undated row", async () => {
    const ctx = makeCtx({}, { imageAt: 900_000, imageStatementId: 'pic-1' });
    await push(ctx, { mediaId: 'pic-1', at: 900_000, image: IMAGE });
    expect(ctx.conversations.get('g1')).toMatchObject({ imageMediaId: 'pic-1', imageAt: 900_000 });
  });

  // A list that does not name the group is a list we cannot check against: not "no statement".
  it('a member list that does not name the group takes nothing and keeps the register owed', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx({});
    (ctx.mlsService as unknown as { getUserGroups: unknown }).getUserGroups = vi.fn(async () => []);
    await push(ctx, { mediaId: 'pic-1', at: 900_000, image: IMAGE });
    expect(ctx.conversations.get('g1').imageMediaId).toBeUndefined();
    expect(error.mock.calls.map((c) => String(c[0])).join('\n')).toContain('does not name');
    error.mockRestore();
  });

  it('with no statement on the server (or none readable) the dated row is kept', async () => {
    const ctx = makeCtx({ imageMediaId: 'old', imageRef: IMAGE, imageAt: 800_000 }, null);
    await push(ctx, { mediaId: 'new', at: 900_000, image: IMAGE });
    expect(ctx.conversations.get('g1').imageMediaId).toBe('old');
  });

  it('malformed key material in a push is refused, not read as a public id', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const ctx = makeCtx();
    await push(ctx, { mediaId: 'pic-1', at: 900_000, image: { key: 'x' } });
    expect(ctx.conversations.get('g1').imageMediaId).toBeUndefined();
    error.mockRestore();
  });
});

/**
 * THE ANSWER TO OUR REGISTER ASK CARRIES THE PICTURE TOO: a device that missed the frame and whose
 * join push never came asks for its register and takes the dated picture from the sealed answer.
 */
describe('the register answer restates the dated group picture', () => {
  const REQ = 'req-0000000b';
  const engine = fakeHistorySealEngine();
  const RESPONDER = {
    senderNorm: 'ann',
    deliveryMeta: {
      channel: 'live',
      addressed: true,
      senderDeviceId: 'a1',
      queuedCreatedAt: 1_000_000,
    },
  };

  async function answer(held: Record<string, unknown>, groupImage: unknown, served: Served = null) {
    forgetHistoryAsks();
    noteRegisterOwed('me', 'g1');
    const key = await mintHistoryAnswerKey(engine);
    noteHistoryAsk('g1', REQ, { kind: 'digest', since: 0, askedAt: 1, register: true }, key.secret);
    const ctx = makeCtx(held);
    Object.assign(ctx, RESPONDER);
    ctx.mlsService = {
      getDeviceId: () => 'device-me',
      historySealEngine: () => engine,
      getGroupMemberIdentities: vi.fn(async () => ['me:device-me', 'ann:a1']),
      getUserGroups: vi.fn(async () => [{ groupId: 'g1', isGroup: true, ...served }]),
    } as never;
    await handleSystemEvent(
      'history_bundle',
      {
        to: TO_ME,
        requestId: REQ,
        sealed: await sealHistoryContent(
          engine,
          key.answerKey,
          historySealAad('g1', REQ, TO_ME, digestIdentity('ann', 'a1')),
          { messages: [], register: true, groupImage }
        ),
      },
      ctx as any
    );
    return ctx;
  }

  beforeEach(() => {
    forgetGroupImageRefs();
    vi.spyOn(console, 'log').mockImplementation(() => {});
  });

  it('gives a device with no picture the dated one, key included', async () => {
    const ctx = await answer({}, { mediaId: 'pic-1', at: 900_000, image: IMAGE });
    expect(ctx.conversations.get('g1')).toMatchObject({
      imageMediaId: 'pic-1',
      imageRef: IMAGE,
      imageAt: 900_000,
    });
    expect(groupImageRefOf('g1', 'pic-1')).toEqual(IMAGE);
  });

  it('gives a device holding an OLDER dated picture the newer one', async () => {
    const ctx = await answer(
      { imageMediaId: 'old', imageRef: IMAGE, imageAt: 800_000 },
      { mediaId: 'pic-2', at: 900_000, image: IMAGE },
      { imageAt: 900_000, imageStatementId: 'pic-2' }
    );
    expect(ctx.conversations.get('g1')).toMatchObject({ imageMediaId: 'pic-2', imageAt: 900_000 });
  });

  // THE HOSTILE ANSWER: a member's own upload dated one tick below the push, over a dated row.
  it('refuses a hostile restatement dated just below the push over a dated picture', async () => {
    const ctx = await answer(
      { imageMediaId: 'mine', imageRef: IMAGE, imageAt: 800_000 },
      { mediaId: 'hostile', at: 999_999, image: IMAGE },
      { imageAt: 800_000, imageStatementId: 'mine' }
    );
    expect(ctx.conversations.get('g1')).toMatchObject({ imageMediaId: 'mine', imageAt: 800_000 });
  });

  it('an unreadable server list leaves the dated row alone and the register owed', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    forgetHistoryAsks();
    noteRegisterOwed('me', 'g1');
    const key = await mintHistoryAnswerKey(engine);
    noteHistoryAsk('g1', REQ, { kind: 'digest', since: 0, askedAt: 1, register: true }, key.secret);
    const ctx = makeCtx({ imageMediaId: 'mine', imageRef: IMAGE, imageAt: 800_000 });
    Object.assign(ctx, RESPONDER);
    ctx.mlsService = {
      getDeviceId: () => 'device-me',
      historySealEngine: () => engine,
      getGroupMemberIdentities: vi.fn(async () => ['me:device-me', 'ann:a1']),
      getUserGroups: vi.fn(async () => {
        throw new Error('offline');
      }),
    } as never;
    await handleSystemEvent(
      'history_bundle',
      {
        to: TO_ME,
        requestId: REQ,
        sealed: await sealHistoryContent(
          engine,
          key.answerKey,
          historySealAad('g1', REQ, TO_ME, digestIdentity('ann', 'a1')),
          {
            messages: [],
            register: true,
            groupImage: { mediaId: 'new', at: 900_000, image: IMAGE },
          }
        ),
      },
      ctx as any
    );
    expect(ctx.conversations.get('g1').imageMediaId).toBe('mine');
  });
});
