import { describe, expect, it } from 'vitest';
import type { ChatMessage } from '$lib/types';
import type { MediaRef } from '$lib/media';
import { mkMediaEnvelope, serializeEnvelope } from '$lib/envelope';
import type { MessageGroup } from '$lib/utils/messageGrouping';
import {
  collapseMediaBatches,
  stackInFlight,
  stackViewerItems,
  stackableMedia,
} from './mediaBatchGrouping';

let counter = 0;

function media(over: Partial<MediaRef> = {}): MediaRef {
  counter += 1;
  return {
    type: 'image',
    mediaId: `media-${counter}`,
    key: 'ab',
    iv: 'cd',
    mimeType: 'image/jpeg',
    size: 10,
    ...over,
  };
}

function msg(batchId: string | null, over: Partial<ChatMessage> = {}, ref: Partial<MediaRef> = {}) {
  counter += 1;
  const mediaRef = media({
    ...(batchId ? { batchId, batchCount: 3 } : {}),
    ...ref,
  });
  return {
    id: `m-${counter}`,
    senderId: 'alice',
    content: serializeEnvelope(mkMediaEnvelope(mediaRef)),
    timestamp: new Date(1_000 + counter),
    isOwn: false,
    ...over,
  } satisfies ChatMessage;
}

const row = (message: ChatMessage): MessageGroup => ({ type: 'message', message });

describe('collapseMediaBatches', () => {
  it('collapses the messages of ONE send into one stack led by the first', () => {
    const [a, b, c] = [msg('send-1'), msg('send-1'), msg('send-1')];
    const { rows, stacks } = collapseMediaBatches([row(a), row(b), row(c)]);
    expect(rows).toEqual([row(a)]);
    expect(stacks.get(a.id)?.members.map((x) => x.message.id)).toEqual([a.id, b.id, c.id]);
  });

  it('keeps two separate sends as two stacks, never merged by adjacency or time', () => {
    const [a, b, c, d] = [msg('send-1'), msg('send-1'), msg('send-2'), msg('send-2')];
    const { rows, stacks } = collapseMediaBatches([row(a), row(b), row(c), row(d)]);
    expect(rows.map((r) => (r.type === 'message' ? r.message.id : r.type))).toEqual([a.id, c.id]);
    expect(stacks.size).toBe(2);
    expect(stacks.get(a.id)?.members).toHaveLength(2);
    expect(stacks.get(c.id)?.members).toHaveLength(2);
  });

  it('a media sent alone is an ordinary row, and a lone member of a batch is no stack', () => {
    const alone = msg(null);
    const lone = msg('send-1');
    const { rows, stacks } = collapseMediaBatches([row(alone), row(lone)]);
    expect(rows).toHaveLength(2);
    expect(stacks.size).toBe(0);
  });

  it('never merges the batches of two senders that share an id', () => {
    const a = msg('send-1');
    const b = msg('send-1', { senderId: 'bob' });
    const { rows, stacks } = collapseMediaBatches([row(a), row(b)]);
    expect(rows).toHaveLength(2);
    expect(stacks.size).toBe(0);
  });

  it('a separator or an interleaved message ends the run', () => {
    const [a, b] = [msg('send-1'), msg('send-1')];
    const text: ChatMessage = {
      id: 't',
      senderId: 'alice',
      content: 'hello',
      timestamp: new Date(1),
      isOwn: false,
    };
    const withText = collapseMediaBatches([row(a), row(text), row(b)]);
    expect(withText.stacks.size).toBe(0);
    const withSep = collapseMediaBatches([
      row(a),
      { type: 'time_separator', time: '10:00' },
      row(b),
    ]);
    expect(withSep.stacks.size).toBe(0);
    expect(withSep.rows).toHaveLength(3);
  });

  it('a failed, an unconfirmed and a deleted member keep their own bubble and break the run', () => {
    for (const odd of [
      { status: 'error' as const },
      { status: 'unconfirmed' as const },
      { isDeleted: true },
    ]) {
      const [a, b, c] = [msg('send-1'), msg('send-1', odd), msg('send-1')];
      const { rows, stacks } = collapseMediaBatches([row(a), row(b), row(c)]);
      expect(rows, JSON.stringify(odd)).toHaveLength(3);
      expect(stacks.size).toBe(0);
    }
  });

  it('a failed member leaves the rest stacked and still gets its own retry bubble', () => {
    const [a, b, c, d] = [msg('s'), msg('s'), msg('s', { status: 'error' }), msg('s')];
    const { rows, stacks } = collapseMediaBatches([row(a), row(b), row(c), row(d)]);
    expect(rows.map((r) => (r.type === 'message' ? r.message.id : ''))).toEqual([a.id, c.id, d.id]);
    expect(stacks.get(a.id)?.members).toHaveLength(2);
  });

  it('stacks a mixed photo and video send', () => {
    const [a, b] = [msg('s'), msg('s', {}, { type: 'video', mimeType: 'video/mp4' })];
    expect(collapseMediaBatches([row(a), row(b)]).stacks.get(a.id)?.members).toHaveLength(2);
  });

  it('leaves a document or a voice note out even when it carries a batch id', () => {
    const [a, b] = [msg('s'), msg('s', {}, { type: 'audio', mimeType: 'audio/webm' })];
    expect(collapseMediaBatches([row(a), row(b)]).stacks.size).toBe(0);
  });

  it('leaves a message with no batch untouched', () => {
    const rows = [row(msg(null)), row(msg(null))];
    expect(collapseMediaBatches(rows).rows).toEqual(rows);
  });
});

describe('stackableMedia', () => {
  it('refuses a system row', () => {
    expect(stackableMedia(msg('s', { isSystem: true }))).toBeNull();
  });
});

describe('stack helpers', () => {
  it('the viewer items are the members that already name a blob, in order', () => {
    const [a, b, c] = [msg('s'), msg('s', {}, { mediaId: '' }), msg('s')];
    const stack = collapseMediaBatches([row(a), row(b), row(c)]).stacks.get(a.id)!;
    expect(stackViewerItems(stack).map((i) => i.messageId)).toEqual([a.id, c.id]);
  });

  it('is in flight while a member is queued, sending or has no blob yet', () => {
    const settled = collapseMediaBatches([row(msg('s')), row(msg('s'))]);
    expect(stackInFlight([...settled.stacks.values()][0])).toBe(false);
    for (const odd of [{ status: 'pending' as const }, { status: 'sending' as const }]) {
      const first = msg('s');
      const stack = collapseMediaBatches([row(first), row(msg('s', odd))]).stacks.get(first.id)!;
      expect(stackInFlight(stack)).toBe(true);
    }
    const first = msg('s');
    const noBlob = collapseMediaBatches([
      row(first),
      row(msg('s', {}, { mediaId: '' })),
    ]).stacks.get(first.id)!;
    expect(stackInFlight(noBlob)).toBe(true);
  });
});
