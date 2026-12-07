// @vitest-environment happy-dom
/**
 * THE KINDS THE DURABLE BASE CARRIES, REBUILT FROM THE ENTRY ALONE: a salon edit or reaction sends
 * under the entry's client id once its salon is sealable, waits when the session or the listing is
 * not there yet, and is refused for good for a salon this account no longer holds.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setCurrentUserId } from '$lib/stores/userState.svelte';

const h = vi.hoisted(() => ({
  gate: vi.fn(),
  sendChannelEdit: vi.fn(),
  sendChannelReaction: vi.fn(),
  sendChannelPoll: vi.fn(),
  liveIds: new Set<string>(),
  showToast: vi.fn(),
}));

vi.mock('$lib/stores/toast.svelte', () => ({ showToast: h.showToast }));

vi.mock('$lib/utils/graine/salonSendGate', async (orig) => ({
  ...(await orig<typeof import('$lib/utils/graine/salonSendGate')>()),
  whenSalonSendable: h.gate,
}));
vi.mock('./channelCrypto', () => ({
  sendChannelEdit: h.sendChannelEdit,
  sendChannelReaction: h.sendChannelReaction,
  sendChannelPoll: h.sendChannelPoll,
}));
// The handler asks only which sends this page life holds; the rest of the module is not its business.
vi.mock('./messaging', () => ({ liveSalonSendIds: () => h.liveIds }));

import { ApiRefusalError } from '$lib/utils/apiRefusalError';
import { flushOwedWrites, listOwedWrites, oweWrite, resetOwedWritesForTest } from './owedWrites';
import { OWED_SALON_POLL } from './salonPollOwed';
import {
  OWED_SALON_EDIT,
  OWED_SALON_REACTION,
  registerOwedWriteHandlers,
} from './owedWriteHandlers';

const USER = 'Member-1';

beforeEach(() => {
  localStorage.clear();
  resetOwedWritesForTest({ handlers: true });
  registerOwedWriteHandlers();
  setCurrentUserId(USER);
  h.gate.mockReset().mockResolvedValue({ kind: 'ready' });
  h.sendChannelEdit.mockReset().mockResolvedValue(undefined);
  h.sendChannelReaction.mockReset().mockResolvedValue(undefined);
  h.sendChannelPoll.mockReset().mockResolvedValue(undefined);
  h.liveIds.clear();
  h.showToast.mockReset();
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'debug').mockImplementation(() => {});
});

afterEach(() => {
  setCurrentUserId(null);
  resetOwedWritesForTest({ handlers: true });
  vi.restoreAllMocks();
});

const edit = () =>
  oweWrite(USER, {
    kind: OWED_SALON_EDIT,
    target: 'm1',
    clientId: 'row-edit',
    payload: { channelId: 'channel_c', messageId: 'm1', text: 'fixed', editedAt: 42 },
  });

describe('an owed salon edit', () => {
  it('is sent under the SAME row id it was owed with, and goes from the ledger', async () => {
    edit();
    await flushOwedWrites(USER, 'session start');
    expect(h.sendChannelEdit).toHaveBeenCalledWith('channel_c', 'm1', 'fixed', 42, 'row-edit');
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('waits for the session of ITS account: another account`s session sends nothing', async () => {
    edit();
    setCurrentUserId('someone-else');
    await flushOwedWrites(USER, 'session start');
    expect(h.sendChannelEdit).not.toHaveBeenCalled();
    expect(listOwedWrites(USER)).toHaveLength(1);
  });

  it('stays owed when the salon listing failed or the session ended', async () => {
    edit();
    h.gate.mockResolvedValueOnce({ kind: 'refused', reason: 'listing-failed' });
    await flushOwedWrites(USER, 'reconnect');
    expect(h.sendChannelEdit).not.toHaveBeenCalled();
    expect(listOwedWrites(USER)).toHaveLength(1);
  });

  it('is dropped, loudly, for a salon this account left', async () => {
    edit();
    h.gate.mockResolvedValueOnce({ kind: 'refused', reason: 'left' });
    await flushOwedWrites(USER, 'reconnect');
    expect(h.sendChannelEdit).not.toHaveBeenCalled();
    expect(listOwedWrites(USER)).toEqual([]);
    expect(console.error).toHaveBeenCalled();
  });
});

describe('an owed report', () => {
  it('waits for the session of ITS account', async () => {
    oweWrite(USER, {
      kind: 'report',
      target: 'post:p1',
      payload: { contentType: 'post', contentId: 'p1', reason: 'spam' },
    });
    setCurrentUserId('someone-else');
    await flushOwedWrites(USER, 'session start');
    expect(listOwedWrites(USER)).toHaveLength(1);
  });
});

describe('an owed salon reaction', () => {
  it('is sent with its instant, its direction and its author, under the row id', async () => {
    oweWrite(USER, {
      kind: OWED_SALON_REACTION,
      target: 'm1:heart',
      clientId: 'row-react',
      payload: {
        channelId: 'channel_c',
        messageId: 'm1',
        emoji: 'heart',
        at: 9,
        removed: false,
        targetAuthorId: 'author-1',
      },
    });
    await flushOwedWrites(USER, 'foreground');
    expect(h.sendChannelReaction).toHaveBeenCalledWith(
      'channel_c',
      'm1',
      'heart',
      9,
      false,
      'row-react',
      'author-1'
    );
    expect(listOwedWrites(USER)).toEqual([]);
  });
});

describe('an owed community poll', () => {
  const DRAFT = {
    question: 'Q?',
    options: [{ id: 'o1', label: 'A' }],
    multipleChoice: false,
    endsAt: null,
  };
  const owePoll = () =>
    oweWrite(USER, {
      kind: OWED_SALON_POLL,
      target: 'poll-1',
      clientId: 'poll-1',
      payload: { channelId: 'channel_c', draft: DRAFT, sentAt: 42 },
    });

  it('is delivered after a kill under the poll message id and the author clock, then cleared', async () => {
    owePoll();
    await flushOwedWrites(USER, 'test');
    expect(h.sendChannelPoll).toHaveBeenCalledTimes(1);
    expect(h.sendChannelPoll).toHaveBeenCalledWith('channel_c', DRAFT, 'poll-1', 42);
    expect(listOwedWrites(USER)).toEqual([]);
  });

  it('waits while this page life still holds it as a live send (its own retry delivers it)', async () => {
    h.liveIds.add('poll-1');
    owePoll();
    await flushOwedWrites(USER, 'test');
    expect(h.sendChannelPoll).not.toHaveBeenCalled();
    expect(listOwedWrites(USER)).toHaveLength(1);
  });

  it('tells the author, naming the salon and the question, when a refusal after a kill drops it', async () => {
    h.sendChannelPoll.mockRejectedValue(new ApiRefusalError(400, null, 'poll deadline passed'));
    oweWrite(USER, {
      kind: OWED_SALON_POLL,
      target: 'poll-1',
      clientId: 'poll-1',
      payload: { channelId: 'channel_c', salonName: 'Salon Z', draft: DRAFT, sentAt: 42 },
    });
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toEqual([]);
    expect(h.showToast).toHaveBeenCalledTimes(1);
    const text = String(h.showToast.mock.calls[0][0]);
    expect(text).toContain('Q?');
    expect(text).toContain('Salon Z');
  });

  it('says nothing while the refusal is not a verdict (a 500 keeps the entry)', async () => {
    h.sendChannelPoll.mockRejectedValue(new ApiRefusalError(500, null, 'boom'));
    owePoll();
    await flushOwedWrites(USER, 'test');
    expect(listOwedWrites(USER)).toHaveLength(1);
    expect(h.showToast).not.toHaveBeenCalled();
  });

  it('is dropped, not repeated, when the salon is no longer one this account holds', async () => {
    h.gate.mockResolvedValue({ kind: 'refused', reason: 'left' });
    owePoll();
    await flushOwedWrites(USER, 'test');
    expect(h.sendChannelPoll).not.toHaveBeenCalled();
    expect(listOwedWrites(USER)).toEqual([]);
  });
});
