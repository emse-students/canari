/**
 * The fetched tail of a salon (owner, 2026-12-13): the current text of the newest visible message,
 * proven by decrypting every row up to the server's newest, and never a deleted or stale one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { envelopeBodyText } from '$lib/envelope';
import type { ChannelMessageRow } from '$lib/services/ChannelService';
import type { DecodedChannelRow } from '$lib/utils/chat/channelCrypto';
import { fetchSalonTailPreview, tailLineOf } from '$lib/utils/chat/salonTailPreview';
import {
  fetchedSalonLine,
  noteTailLiveChange,
  noteTailStreamState,
  resetTailLedger,
} from '$lib/utils/chat/salonTailLedger.svelte';

const KEY = 'channel_aaaaaaaa-0000-0000-0000-000000000001';
const quiet = (l?: unknown) => {
  if (process.env.DBG) console.log(l);
};

const row = (id: string, silent = false): ChannelMessageRow =>
  ({
    id,
    channelId: 'c',
    senderId: 'u1',
    silent,
    createdAt: '2026-12-13T10:00:00Z',
  }) as ChannelMessageRow;
const message = (id: string, content: string, sender = 'u1'): DecodedChannelRow => ({
  kind: 'message',
  message: {
    id,
    senderId: sender,
    content: JSON.stringify({ kind: 'text', text: content }),
    timestamp: new Date(1000),
    isOwn: false,
    isSystem: false,
  },
});
const edit = (
  target: string,
  newContent: string,
  editedAt: number,
  sender = 'u1'
): DecodedChannelRow => ({
  kind: 'edit',
  edit: { targetMessageId: target, senderId: sender, newContent, editedAt },
});
const reaction = (target: string): DecodedChannelRow => ({
  kind: 'reaction',
  reaction: {
    targetMessageId: target,
    senderId: 'u2',
    emoji: 'x',
    at: 1,
    removed: false,
    targetAuthorId: null,
  },
});

describe('tailLineOf', () => {
  it('shows the message itself when only a reaction follows it', () => {
    const { line } = tailLineOf(
      [row('r1', true), row('m1')],
      [reaction('m1'), message('m1', 'hello')],
      quiet
    );
    expect(line?.messageId).toBe('m1');
    expect(envelopeBodyText(line!.content)).toBe('hello');
  });

  it('shows the EDITED text when an edit follows the message', () => {
    const { line } = tailLineOf(
      [row('e1', true), row('m1')],
      [edit('m1', 'hello again', 5000), message('m1', 'hello')],
      quiet
    );
    expect(envelopeBodyText(line!.content)).toBe('hello again');
  });

  it('shows the latest of two edits whatever their order in the page', () => {
    const { line } = tailLineOf(
      [row('e2', true), row('e1', true), row('m1')],
      [edit('m1', 'second', 6000), edit('m1', 'first', 5000), message('m1', 'zero')],
      quiet
    );
    expect(envelopeBodyText(line!.content)).toBe('second');
  });

  it('refuses an edit by someone who is not the author', () => {
    const { line } = tailLineOf(
      [row('e1', true), row('m1')],
      [edit('m1', 'forged', 5000, 'u9'), message('m1', 'hello')],
      quiet
    );
    expect(envelopeBodyText(line!.content)).toBe('hello');
  });

  it('ignores an edit of an older message', () => {
    const { line } = tailLineOf(
      [row('e1', true), row('m1')],
      [edit('m0', 'old news', 5000), message('m1', 'hello')],
      quiet
    );
    expect(envelopeBodyText(line!.content)).toBe('hello');
  });

  it('shows NO line when one row of the tail cannot be read (it may be the edit)', () => {
    const { line, why } = tailLineOf(
      [row('x1', true), row('m1')],
      [null, message('m1', 'hello')],
      quiet
    );
    expect(line).toBeNull();
    expect(why).toContain('unreadable');
  });

  it('shows no line when there is no visible message, or the newest is a notice', () => {
    expect(tailLineOf([row('n1', true)], [message('n1', 'joined')], quiet).line).toBeNull();
    const notice: DecodedChannelRow = {
      kind: 'message',
      message: {
        id: 'm1',
        senderId: 'system',
        content: 'x joined',
        timestamp: new Date(1),
        isOwn: false,
        isSystem: true,
      },
    };
    expect(tailLineOf([row('m1')], [notice], quiet).line).toBeNull();
  });
});

describe('fetchSalonTailPreview', () => {
  beforeEach(() => {
    resetTailLedger();
    noteTailStreamState(true);
  });
  afterEach(() => noteTailStreamState(false));

  const make = (
    rows: ChannelMessageRow[],
    decoded: (DecodedChannelRow | null)[],
    hook?: () => void
  ) => {
    const calls: [string, number][] = [];
    return {
      calls,
      input: {
        salonKey: KEY,
        userIdLower: 'me',
        listMessages: async (id: string, limit: number) => {
          calls.push([id, limit]);
          hook?.();
          return rows;
        },
        decodePage: async () => decoded,
        makeTally: () => ({ report() {} }),
        log: quiet,
      },
    };
  };

  it('asks for the tail with ONE request of ONE visible row, and keeps the proven line', async () => {
    const t = make([row('m1')], [message('m1', 'hello')]);
    expect(await fetchSalonTailPreview(t.input)).toBe('proven');
    expect(t.calls).toEqual([['aaaaaaaa-0000-0000-0000-000000000001', 1]]);
    expect(envelopeBodyText(fetchedSalonLine(KEY)!.content)).toBe('hello');
  });

  it('shows no line for a deleted last message: the server no longer holds it, the line is withdrawn live', async () => {
    const t = make([row('m1')], [message('m1', 'hello')]);
    await fetchSalonTailPreview(t.input);
    expect(noteTailLiveChange(KEY, 'm1')).toBe(true);
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });

  it('withdraws the line on a live edit of its row, but not on another row', async () => {
    const t = make([row('m1')], [message('m1', 'hello')]);
    await fetchSalonTailPreview(t.input);
    expect(noteTailLiveChange(KEY, 'other')).toBe(false);
    expect(envelopeBodyText(fetchedSalonLine(KEY)!.content)).toBe('hello');
    expect(noteTailLiveChange(KEY, 'm1')).toBe(true);
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });

  it('drops an answer that predates a live delete: no line', async () => {
    const t = make([row('m1')], [message('m1', 'hello')], () => noteTailLiveChange(KEY, 'm1'));
    expect(await fetchSalonTailPreview(t.input)).toBe('dropped');
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });

  it('drops an answer when the stream dropped while it was on the wire', async () => {
    const t = make([row('m1')], [message('m1', 'hello')], () => {
      noteTailStreamState(false);
      noteTailStreamState(true);
    });
    expect(await fetchSalonTailPreview(t.input)).toBe('dropped');
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });

  it('withdraws every line when the stream drops', async () => {
    const t = make([row('m1')], [message('m1', 'hello')]);
    await fetchSalonTailPreview(t.input);
    noteTailStreamState(false);
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });

  it('asks nothing while the stream is down', async () => {
    noteTailStreamState(false);
    const t = make([row('m1')], [message('m1', 'hello')]);
    expect(await fetchSalonTailPreview(t.input)).toBe('skipped');
    expect(t.calls).toHaveLength(0);
  });

  it('asks once: not while a line stands, not twice for the same stamp, again after a live change', async () => {
    const t = make([], []);
    expect(await fetchSalonTailPreview(t.input)).toBe('empty');
    expect(await fetchSalonTailPreview(t.input)).toBe('skipped');
    expect(t.calls).toHaveLength(1);
    noteTailLiveChange(KEY);
    expect(await fetchSalonTailPreview(t.input)).toBe('empty');
    expect(t.calls).toHaveLength(2);
    const proven = make([row('m1')], [message('m1', 'hello')]);
    noteTailLiveChange(KEY);
    await fetchSalonTailPreview(proven.input);
    expect(await fetchSalonTailPreview(proven.input)).toBe('skipped');
    expect(proven.calls).toHaveLength(1);
  });

  it('leaves the line empty when the request fails, and does not retry the same stamp', async () => {
    let n = 0;
    const input = {
      ...make([], []).input,
      listMessages: async () => {
        n++;
        throw new Error('offline');
      },
    };
    const warn = console.warn;
    console.warn = quiet;
    try {
      expect(await fetchSalonTailPreview(input)).toBe('failed');
      expect(await fetchSalonTailPreview(input)).toBe('skipped');
    } finally {
      console.warn = warn;
    }
    expect(n).toBe(1);
    expect(fetchedSalonLine(KEY)).toBeUndefined();
  });
});

describe('a flaky link warns once per stream cycle', () => {
  beforeEach(() => {
    resetTailLedger();
    noteTailStreamState(true);
  });
  afterEach(() => noteTailStreamState(false));

  it('warns for the first failure only, and again after the stream cycles', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const failing = (key: string) => ({
      salonKey: key,
      userIdLower: 'me',
      listMessages: async () => {
        throw new Error('offline');
      },
      decodePage: async () => [],
      makeTally: () => ({ report() {} }),
      log: quiet,
    });
    expect(await fetchSalonTailPreview(failing(KEY))).toBe('failed');
    expect(
      await fetchSalonTailPreview(failing('channel_bbbbbbbb-0000-0000-0000-000000000002'))
    ).toBe('failed');
    expect(warn).toHaveBeenCalledTimes(1);
    noteTailStreamState(false);
    noteTailStreamState(true);
    expect(await fetchSalonTailPreview(failing(KEY))).toBe('failed');
    expect(warn).toHaveBeenCalledTimes(2);
    expect(String(warn.mock.calls[1][0])).toContain('1 earlier failure');
    warn.mockRestore();
  });
});
