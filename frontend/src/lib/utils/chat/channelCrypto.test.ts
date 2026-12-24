/**
 * What `sendEncryptedChannelMessage` puts on the wire, and what it refuses to.
 *
 * The retry this file used to be about is GONE, and its absence is the first thing asserted here.
 * It existed because the SERVER derived the channel key and could rotate its epoch out from under a
 * connected tab, so a send could fail for a reason a refresh repaired. Nothing rotates under a
 * sender any more: the session is this device's own, and the one thing that invalidates it - the
 * community's roster moving - is checked before the seal rather than discovered by a refusal after
 * it. A retry here would now re-send an identical body and fail identically.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { workspaceScope } from '$lib/mls-client/distributionScope';

const sendMessage = vi.fn();
const sealChannelMessage = vi.fn();
const openChannelMessagePage = vi.fn();

vi.mock('$lib/utils/apiFetch', () => ({
  apiFetch: vi.fn(),
}));

vi.mock('$lib/services/ChannelService', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/services/ChannelService')>();
  return {
    ...actual,
    ChannelService: class MockChannelService {
      sendMessage = sendMessage;
    },
  };
});

vi.mock('$lib/utils/graine/channelSeal', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/graine/channelSeal')>();
  return { ...actual, sealChannelMessage, openChannelMessagePage };
});

const noteMissingSeed = vi.fn();
vi.mock('$lib/utils/graine/repair', async (importOriginal) => {
  const actual = await importOriginal<typeof import('$lib/utils/graine/repair')>();
  return { ...actual, noteMissingSeed };
});

const { ChannelApiError } = await import('$lib/services/ChannelService');
const { GraineDistributionUnavailableError } = await import('$lib/utils/graine/seedDistribution');
const { sendEncryptedChannelMessage, sendChannelReaction } =
  await import('$lib/utils/chat/channelCrypto');
const { decodeAppMessage } = await import('$lib/proto/codec');
const { fromBase64 } = await import('$lib/utils/hex');

const CHANNEL = 'channel_11111111-2222-3333-4444-555555555555';
const RAW = '11111111-2222-3333-4444-555555555555';
const PAYLOAD = new Uint8Array([1, 2, 3]);

beforeEach(async () => {
  vi.clearAllMocks();
  (await import('$lib/utils/chat/channelCrypto')).resetUnreadableRowLatch();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  sealChannelMessage.mockResolvedValue({
    ciphertext: 'Y2lwaGVy',
    nonce: 'bm9uY2U=',
    senderSessionId: 'sess-1',
    messageIndex: 7,
    signature: 'c2ln',
    seedFrame: 'ZnJhbWU=',
    seedGroupId: 'dist-group',
  });
  sendMessage.mockResolvedValue(undefined);
});

describe('sendEncryptedChannelMessage', () => {
  it('addresses the RAW channel id and carries the session and the index', async () => {
    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD);

    // No durable queue re-sends this caller's message: its seal carries the post, for a leader that
    // adopts it from a reloaded page (third review of #4053).
    expect(sealChannelMessage).toHaveBeenCalledWith(RAW, PAYLOAD, { postIfAdopted: {} });
    // Both fields, or the message is one nobody can open: the key is HKDF(seed, session, index).
    // ...and the seed frame, so a phone opens the seed from this message's own push (section 19).
    // ...and the session's signature, without which a v2 reader refuses the row (section 21).
    expect(sendMessage).toHaveBeenCalledWith(RAW, {
      ciphertext: 'Y2lwaGVy',
      nonce: 'bm9uY2U=',
      senderSessionId: 'sess-1',
      messageIndex: 7,
      signature: 'c2ln',
      seedFrame: 'ZnJhbWU=',
      seedGroupId: 'dist-group',
    });
  });

  it('carries what it posts with into the seal, unless the caller keeps a queue that re-sends it', async () => {
    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'm-1', undefined, ['bob'], {
      silent: true,
    });
    expect(sealChannelMessage).toHaveBeenLastCalledWith(RAW, PAYLOAD, {
      postIfAdopted: { messageId: 'm-1', mentionedUserIds: ['bob'], silent: true },
    });

    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'm-2', undefined, undefined, {
      resentByQueue: true,
    });
    expect(sealChannelMessage).toHaveBeenLastCalledWith(RAW, PAYLOAD, {});
  });

  it('declares the CanaReel it carries in the POST body, and in the post a seal carries for an adopting leader', async () => {
    const reel = 'aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee';
    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'm-3', undefined, undefined, {
      resentByQueue: true,
      reelMediaId: reel,
    });
    expect(sendMessage.mock.calls.at(-1)?.[1]).toMatchObject({
      messageId: 'm-3',
      reelMediaId: reel,
    });

    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'm-4', undefined, undefined, {
      reelMediaId: reel,
    });
    expect(sealChannelMessage).toHaveBeenLastCalledWith(RAW, PAYLOAD, {
      postIfAdopted: { messageId: 'm-4', reelMediaId: reel },
    });
  });

  it('declares nothing for an ordinary message: the body carries no reelMediaId', async () => {
    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'm-5', undefined, undefined, {
      resentByQueue: true,
    });
    expect(sendMessage.mock.calls.at(-1)?.[1]).not.toHaveProperty('reelMediaId');
  });

  it('sends index 0 as a number, never dropped as falsy', async () => {
    sealChannelMessage.mockResolvedValue({
      ciphertext: 'Y2lwaGVy',
      nonce: 'bm9uY2U=',
      senderSessionId: 'sess-1',
      messageIndex: 0,
    });

    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD);

    // Index 0 is the first message of every session, and the server refuses a body without one.
    expect(sendMessage.mock.calls[0][1].messageIndex).toBe(0);
  });

  it('sends exactly once, whatever the server answers', async () => {
    const refusal = new ChannelApiError(403, 'FORBIDDEN', 'nope');
    sendMessage.mockRejectedValue(refusal);

    await expect(sendEncryptedChannelMessage(CHANNEL, PAYLOAD)).rejects.toBe(refusal);
    // No refresh, no second attempt: there is no server-held key left to be behind.
    expect(sendMessage).toHaveBeenCalledTimes(1);
    expect(sealChannelMessage).toHaveBeenCalledTimes(1);
  });

  it('never reaches the server when the seal itself refused', async () => {
    const refusal = new GraineDistributionUnavailableError(
      workspaceScope('ws-1'),
      'key-group-not-held'
    );
    sealChannelMessage.mockRejectedValue(refusal);

    await expect(sendEncryptedChannelMessage(CHANNEL, PAYLOAD)).rejects.toBe(refusal);
    // A community whose distribution group is not in hand cannot receive the seed, so a message
    // sealed under it would be unreadable by everyone - including its own author.
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it('attaches a message id, a poll and mentions only when it has them', async () => {
    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'msg-1', undefined, []);

    const body = sendMessage.mock.calls[0][1];
    expect(body.messageId).toBe('msg-1');
    // An empty mention list is not a mention list: sending it would route every member's
    // `mentions` notification level as though somebody had been named.
    expect('mentionedUserIds' in body).toBe(false);
    expect('poll' in body).toBe(false);
  });

  it('accuses an answer that does not echo its client id: that server predates migration 090', async () => {
    const accused = vi.spyOn(console, 'error').mockImplementation(() => {});
    sendMessage.mockResolvedValueOnce({ id: 'srv-2', createdAt: 2, clientMessageId: 'msg-new' });
    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'msg-new');
    expect(accused).not.toHaveBeenCalled();

    sendMessage.mockResolvedValueOnce({ id: 'srv-1', createdAt: 1 });
    await sendEncryptedChannelMessage(CHANNEL, PAYLOAD, 'msg-old');
    expect(accused).toHaveBeenCalledWith(expect.stringContaining('predates migration 090'));
  });
});

describe('sendChannelReaction (WP-40)', () => {
  it('sends the reaction as a SILENT channel message carrying both legs of the toggle', async () => {
    await sendChannelReaction(CHANNEL, 'target-1', 'THUMB', 1_700_000_000_000, true);

    const body = sendMessage.mock.calls[0][1];
    // Silent, or every heart in the community becomes a push and the channel gets muted.
    expect(body.silent).toBe(true);
    // A silent message raises no push, so the frame would travel for nobody.
    expect(body.seedFrame).toBeUndefined();
    expect(body.seedGroupId).toBeUndefined();
    const frame = decodeAppMessage(sealChannelMessage.mock.calls[0][1]);
    expect(frame?.reaction?.messageId).toBe('target-1');
    expect(frame?.reaction?.removed).toBe(true);
    // The clock travels with BOTH legs: the merge on the far side keeps the larger one, which is
    // what lets a removal reach a device still holding the placement.
    expect(Number(frame?.reaction?.at)).toBe(1_700_000_000_000);
    // Its own row id, never the reacted-to message's - two rows answering to one address would
    // make a delete or a pin ambiguous.
    expect(frame?.messageId).not.toBe('target-1');
    expect(String(frame?.messageId ?? '')).not.toHaveLength(0);
    // The same id beside the ciphertext: a repeat owed to a reconnect (WP-OFF-4) is answered by the
    // server with the row it already holds.
    expect(body.messageId).toBe(frame?.messageId);
    expect(fromBase64(body.ciphertext).length).toBeGreaterThan(0);
  });

  it("states the reacted-to message's author on a placement - and never on a removal", async () => {
    // The author's devices tell a reaction is to THEM from this, without holding the message
    // (`target_author_id`, review of #3792): a salon row is kept only in the last page drawn.
    await sendChannelReaction(CHANNEL, 'target-1', 'THUMB', 1, false, 'row-1', 'author-1');
    await sendChannelReaction(CHANNEL, 'target-1', 'THUMB', 2, true, 'row-2', 'author-1');
    const placed = decodeAppMessage(sealChannelMessage.mock.calls[0][1]);
    const removed = decodeAppMessage(sealChannelMessage.mock.calls[1][1]);
    expect(placed?.reaction?.targetAuthorId).toBe('author-1');
    expect(removed?.reaction?.targetAuthorId ?? '').toBe('');
  });
});

describe('sendChannelEdit', () => {
  it('sends the edit as a SILENT channel message with its own row id and the author clock', async () => {
    const { sendChannelEdit } = await import('$lib/utils/chat/channelCrypto');
    await sendChannelEdit(CHANNEL, 'target-1', 'Salut \u{1F600}', 1_700_000_000_000);

    const body = sendMessage.mock.calls[0][1];
    // Silent: a correction must never ring a phone, and it carries no seed frame for nobody.
    expect(body.silent).toBe(true);
    expect(body.seedFrame).toBeUndefined();
    const frame = decodeAppMessage(sealChannelMessage.mock.calls[0][1]);
    expect(frame?.edit?.messageId).toBe('target-1');
    expect(frame?.edit?.newContent).toBe('Salut \u{1F600}');
    expect(Number(frame?.edit?.editedAt)).toBe(1_700_000_000_000);
    expect(frame?.messageId).not.toBe('target-1');
    expect(body.messageId).toBe(frame?.messageId);
  });
});

describe('UnreadableRowTally', () => {
  it('says the same unreadable rows of a salon once across opens, and a new id set again', async () => {
    const { reportUnreadableChannelMessage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const open = (ids: string[]) => {
      const tally = new UnreadableRowTally(CHANNEL);
      for (const id of ids) {
        reportUnreadableChannelMessage(CHANNEL, id, 'bob', undefined, new Error('bad'), tally);
      }
      tally.report();
    };

    open(['a', 'b']);
    open(['b', 'a']);
    expect(warn).toHaveBeenCalledTimes(1);

    open(['a', 'b', 'c']);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('remembers every id set said: page 1, page 2, then a reopen of page 1 says nothing', async () => {
    const { reportUnreadableChannelMessage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const open = (ids: string[]) => {
      const tally = new UnreadableRowTally(CHANNEL);
      for (const id of ids) {
        reportUnreadableChannelMessage(CHANNEL, id, 'bob', undefined, new Error('bad'), tally);
      }
      tally.report();
    };

    open(['p1-a', 'p1-b']);
    open(['p2-a']);
    open(['p1-b', 'p1-a']);
    open(['p2-a']);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('says a set again once the latch is reset (sign-out, account switch)', async () => {
    const { reportUnreadableChannelMessage, UnreadableRowTally, resetUnreadableRowLatch } =
      await import('$lib/utils/chat/channelCrypto');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const open = () => {
      const tally = new UnreadableRowTally(CHANNEL);
      reportUnreadableChannelMessage(CHANNEL, 'a', 'bob', undefined, new Error('bad'), tally);
      tally.report();
    };
    open();
    resetUnreadableRowLatch();
    open();
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('says a page of unreadable rows once per class, not once per row', async () => {
    const { reportUnreadableChannelMessage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tally = new UnreadableRowTally(CHANNEL);

    for (let i = 0; i < 50; i++) {
      reportUnreadableChannelMessage(
        CHANNEL,
        `row-${i}`,
        'bob',
        undefined,
        new Error('bad frame'),
        tally
      );
    }
    expect(warn).not.toHaveBeenCalled();

    tally.report();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('50 message(s)');
    expect(warn.mock.calls[0][0]).toContain('row-0, row-1, row-2, ...');
  });

  it('says a REFUSED row at ERROR, apart from the ones it cannot read yet, and asks nobody', async () => {
    const { reportUnreadableChannelMessage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const { GraineAuthorMismatchError, GraineReplayError } =
      await import('$lib/utils/graine/channelSeal');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tally = new UnreadableRowTally(CHANNEL);

    for (let i = 0; i < 20; i++) {
      reportUnreadableChannelMessage(
        CHANNEL,
        `row-${i}`,
        'mallory',
        undefined,
        new GraineAuthorMismatchError('sess-v2', 'mallory', 'bob'),
        tally
      );
    }
    reportUnreadableChannelMessage(
      CHANNEL,
      'row-again',
      'bob',
      undefined,
      new GraineReplayError('sess-v2', 3, 'row-3'),
      tally
    );
    tally.report();

    // One line per class, both at ERROR: each one accuses the server or a member.
    expect(error).toHaveBeenCalledTimes(2);
    expect(error.mock.calls[0][0]).toContain('20 message(s)');
    expect(error.mock.calls[0][0]).toContain('REFUSED');
    expect(error.mock.calls[0][0]).toContain('author mismatch');
    expect(error.mock.calls[1][0]).toContain('replay');
    expect(warn).not.toHaveBeenCalled();
  });

  it('asks a peer for a missing v2 seed, and NEVER for a v1 session not held (section 21.7)', async () => {
    const { reportUnreadableChannelMessage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const { GraineSessionUnavailableError, GraineV1SessionNotHeldError } =
      await import('$lib/utils/graine/channelSeal');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const tally = new UnreadableRowTally(CHANNEL);

    for (let i = 0; i < 5; i++) {
      reportUnreadableChannelMessage(
        CHANNEL,
        `row-${i}`,
        'bob',
        undefined,
        new GraineV1SessionNotHeldError('sess-v1', RAW),
        tally
      );
    }
    // The control: a signed row's missing seed still asks, so the silence above is the class's.
    reportUnreadableChannelMessage(
      CHANNEL,
      'row-v2',
      'bob',
      undefined,
      new GraineSessionUnavailableError('sess-v2', RAW),
      tally
    );
    tally.report();

    expect(noteMissingSeed).toHaveBeenCalledTimes(1);
    expect(noteMissingSeed.mock.calls[0][1]).toBe('sess-v2');
    // Not a fault: an honest pre-floor row is exactly this. A DECIDED, permanent state - said at
    // info, naming the decision, never at warn.
    expect(error).not.toHaveBeenCalled();
    expect(warn.mock.calls.map((c) => String(c[0])).some((l) => l.includes('v1'))).toBe(false);
    const said = info.mock.calls.map((c) => String(c[0]));
    expect(
      said.some((l) => l.includes('5 message(s)') && l.includes('a v1 seed is no longer accepted'))
    ).toBe(true);
    // The ROWS the history load reads to show the older-messages notice, per class.
    const { V1_SESSION_NOT_HELD } = await import('$lib/utils/chat/channelCrypto');
    expect(tally.rowsOf(V1_SESSION_NOT_HELD)).toEqual([
      'row-0',
      'row-1',
      'row-2',
      'row-3',
      'row-4',
    ]);
    expect(tally.rowsOf('missing seed')).toEqual(['row-v2']);
    expect(tally.rowsOf('author mismatch')).toEqual([]);
  });

  it('says the v1 rows of a salon ONCE per salon, whatever pages carry them - a decided state', async () => {
    const { reportUnreadableChannelMessage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const { GraineV1SessionNotHeldError } = await import('$lib/utils/graine/channelSeal');
    const info = vi.spyOn(console, 'info').mockImplementation(() => {});
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    // Two different pages of the same salon (different row sets), then a second salon.
    for (const [channel, rows] of [
      [CHANNEL, ['row-0', 'row-1']],
      [CHANNEL, ['row-2', 'row-3', 'row-4']],
      ['chan-other', ['row-9']],
    ] as const) {
      const tally = new UnreadableRowTally(channel);
      for (const row of rows) {
        reportUnreadableChannelMessage(
          channel,
          row,
          'bob',
          undefined,
          new GraineV1SessionNotHeldError('sess-v1', RAW),
          tally
        );
      }
      tally.report();
    }

    const v1Lines = info.mock.calls.map((c) => String(c[0])).filter((l) => l.includes('v1 seed'));
    expect(v1Lines).toHaveLength(2);
    expect(v1Lines[0]).toContain('2 message(s)');
    expect(warn).not.toHaveBeenCalled();
  });

  it('says nothing for a page that read whole', async () => {
    const { UnreadableRowTally } = await import('$lib/utils/chat/channelCrypto');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    new UnreadableRowTally(CHANNEL).report();

    expect(warn).not.toHaveBeenCalled();
  });
});

describe('decodeChannelMessagePage while the key group drains', () => {
  it('defers a row whose seed is missing - unwarned and unasked - and reports every other outcome', async () => {
    const { decodeChannelMessagePage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const { GraineSessionUnavailableError, GraineBelowFirstIndexError } =
      await import('$lib/utils/graine/channelSeal');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    openChannelMessagePage.mockResolvedValue([
      { ok: false, error: new GraineSessionUnavailableError('sess-queued', RAW) },
      { ok: false, error: new GraineBelowFirstIndexError('sess-old', 1, 4) },
    ]);
    const rows = [
      { id: 'r-queued', senderId: 'bob', createdAt: '2026-11-14T10:00:00Z' },
      { id: 'r-old', senderId: 'bob', createdAt: '2026-11-14T09:00:00Z' },
    ] as never;
    const tally = new UnreadableRowTally(CHANNEL);
    const deferred = new Set<number>();

    const out = await decodeChannelMessagePage(CHANNEL, rows, 'me', tally, deferred);
    tally.report();

    expect(out).toEqual([null, null]);
    expect([...deferred]).toEqual([0]);
    // The deferred row is not "missing" yet: its seed may be a frame of the queue.
    expect(noteMissingSeed).not.toHaveBeenCalled();
    expect(tally.rowsOf('missing seed')).toEqual([]);
    // Any other class is said as before.
    expect(tally.rowsOf('below the handover floor')).toEqual(['r-old']);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('without the set, a missing seed is reported and asked for, exactly as before', async () => {
    const { decodeChannelMessagePage, UnreadableRowTally } =
      await import('$lib/utils/chat/channelCrypto');
    const { GraineSessionUnavailableError } = await import('$lib/utils/graine/channelSeal');
    openChannelMessagePage.mockResolvedValue([
      { ok: false, error: new GraineSessionUnavailableError('sess-gone', RAW) },
    ]);
    const tally = new UnreadableRowTally(CHANNEL);
    await decodeChannelMessagePage(
      CHANNEL,
      [{ id: 'r-gone', senderId: 'bob', createdAt: '2026-11-14T10:00:00Z' }] as never,
      'me',
      tally
    );
    expect(tally.rowsOf('missing seed')).toEqual(['r-gone']);
    expect(noteMissingSeed).toHaveBeenCalledTimes(1);
  });
});
