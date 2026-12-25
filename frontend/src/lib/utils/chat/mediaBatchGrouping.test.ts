import { describe, expect, it, vi } from 'vitest';
import type { ChatMessage } from '$lib/types';
import type { MediaRef } from '$lib/media';
import { mkMediaEnvelope, serializeEnvelope } from '$lib/envelope';
import type { MessageGroup } from '$lib/utils/messageGrouping';
import {
  boxElementId,
  collapseMediaBatches,
  deleteStackMembers,
  sliceAlignedToBatchRuns,
  stackCount,
  stackSheets,
  stackFolder,
  stackFanPadding,
  stackFanColumns,
  stackCardHeight,
  stackReactions,
  stackInFlight,
  stackLeadOfMembers,
  stackViewerItems,
  stackableMedia,
  stackFanMaxAngle,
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

describe('runs that interleave, miss a member, or cross a window', () => {
  it('another sender interleaved ends the run: two stacks of one send are never one', () => {
    const [a, b] = [msg('send-1'), msg('send-1')];
    const bob = msg('send-1', { senderId: 'bob' });
    const c = msg('send-1');
    const { rows, stacks } = collapseMediaBatches([row(a), row(b), row(bob), row(c)]);
    expect(rows).toHaveLength(3);
    expect(stacks.get(a.id)?.members).toHaveLength(2);
    expect(stacks.has(bob.id)).toBe(false);
    expect(stacks.has(c.id)).toBe(false);
  });

  it('a missing middle item still stacks the ones that are there, and the pill keeps the declared count', () => {
    const [a, c] = [msg('send-1'), msg('send-1')];
    const { stacks } = collapseMediaBatches([row(a), row(c)]);
    const stack = stacks.get(a.id)!;
    expect(stack.members).toHaveLength(2);
    expect(stackCount(stack)).toBe(3);
  });

  it('the pill never shows fewer than the members drawn', () => {
    const rowsOfSend = [
      msg('s', {}, { batchCount: 2 }),
      msg('s', {}, { batchCount: 2 }),
      msg('s', {}, { batchCount: 2 }),
    ];
    const { stacks } = collapseMediaBatches(rowsOfSend.map(row));
    expect(stackCount(stacks.get(rowsOfSend[0].id)!)).toBe(3);
  });

  it('a window boundary never cuts a run: it widens to the send, so the lead is the real first', () => {
    const all = [msg('send-1'), msg('send-1'), msg('send-1'), msg('send-1')].map(row);
    // Starts on the 2nd photo and ends on the 3rd: both ends are inside the run.
    const slice = sliceAlignedToBatchRuns(all, 1, 3);
    expect(slice).toHaveLength(4);
    const { stacks } = collapseMediaBatches(slice);
    const lead = all[0].type === 'message' ? all[0].message.id : '';
    expect(stacks.get(lead)?.members).toHaveLength(4);
  });

  it('a window on whole runs is left as it is', () => {
    const [a, b, c] = [msg('send-1'), msg('send-1'), msg('send-2')];
    const all = [row(a), row(b), row(c)];
    expect(sliceAlignedToBatchRuns(all, 0, 2)).toEqual([row(a), row(b)]);
    expect(sliceAlignedToBatchRuns(all, 2, 3)).toEqual([row(c)]);
  });
});

describe('stackReactions - the stack shows every member reactions', () => {
  it('merges the reactions of all members, so one an old client put on a hidden member stays', () => {
    const [a, b, c] = [msg('s'), msg('s'), msg('s')];
    const { stacks } = collapseMediaBatches([a, b, c].map(row));
    const byId = new Map([
      [a.id, [{ emoji: '❤️', userId: 'bob', at: 1 }]],
      [c.id, [{ emoji: '🔥', userId: 'carol', at: 2 }]],
    ]);
    const merged = stackReactions(stacks.get(a.id)!, (id) => byId.get(id));
    expect(merged.map((r) => r.emoji).sort()).toEqual(['❤️', '🔥'].sort());
  });

  it('the last write wins across members: a removal newer than a placement hides it', () => {
    const [a, b] = [msg('s'), msg('s')];
    const { stacks } = collapseMediaBatches([a, b].map(row));
    const byId = new Map([
      [b.id, [{ emoji: '❤️', userId: 'bob', at: 1 }]],
      [a.id, [{ emoji: '❤️', userId: 'bob', at: 5, removed: true }]],
    ]);
    const merged = stackReactions(stacks.get(a.id)!, (id) => byId.get(id));
    expect(merged.filter((r) => !r.removed)).toEqual([]);
  });
});

describe('deleteStackMembers', () => {
  it('deletes EVERY member, once each, in thread order', async () => {
    const [a, b, c] = [msg('s'), msg('s'), msg('s')];
    const { stacks } = collapseMediaBatches([a, b, c].map(row));
    const deleted: string[] = [];
    const tried = await deleteStackMembers(stacks.get(a.id)!, (id) => {
      deleted.push(id);
    });
    expect(deleted).toEqual([a.id, b.id, c.id]);
    expect(tried).toEqual(deleted);
  });

  it('a member whose deletion throws does not stop the others', async () => {
    const [a, b, c] = [msg('s'), msg('s'), msg('s')];
    const { stacks } = collapseMediaBatches([a, b, c].map(row));
    const deleted: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    await deleteStackMembers(stacks.get(a.id)!, (id) => {
      if (id === b.id) throw new Error('boom');
      deleted.push(id);
    });
    warn.mockRestore();
    expect(deleted).toEqual([a.id, c.id]);
  });

  it('awaits each member in order, and logs an async rejection without stopping the rest', async () => {
    const [a, b, c] = [msg('s'), msg('s'), msg('s')];
    const { stacks } = collapseMediaBatches([a, b, c].map(row));
    const events: string[] = [];
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const tried = await deleteStackMembers(stacks.get(a.id)!, async (id) => {
      events.push(`start ${id}`);
      await Promise.resolve();
      if (id === b.id) throw new Error('async boom');
      events.push(`end ${id}`);
    });
    warn.mockRestore();
    // Strictly sequential: a member starts only once the one before it settled.
    expect(events).toEqual([
      `start ${a.id}`,
      `end ${a.id}`,
      `start ${b.id}`,
      `start ${c.id}`,
      `end ${c.id}`,
    ]);
    expect(tried).toEqual([a.id, b.id, c.id]);
  });
});

describe('stackLeadOfMembers and boxElementId', () => {
  it('sends a hidden stack member to its lead element, and every other row to its own', () => {
    const [a, b, c, lone] = [msg('send-1'), msg('send-1'), msg('send-1'), msg(null)];
    const leads = stackLeadOfMembers([row(a), row(b), row(c), row(lone)]);
    expect(leads.get(b.id)).toBe(a.id);
    expect(leads.get(c.id)).toBe(a.id);
    expect(leads.has(a.id)).toBe(false);
    expect(boxElementId(b.id, leads)).toBe(`msg-${a.id}`);
    expect(boxElementId(a.id, leads)).toBe(`msg-${a.id}`);
    expect(boxElementId(lone.id, leads)).toBe(`msg-${lone.id}`);
  });
});

describe('stackSheets', () => {
  it('is min(count, 4) - 1 cards behind the front one, deepest first, and 0 for a lone media', () => {
    expect(stackSheets(1)).toEqual([]);
    expect(stackSheets(2).map((s) => s.depth)).toEqual([1]);
    expect(stackSheets(9).map((s) => s.depth)).toEqual([3, 2, 1]);
  });

  it('fills [-M, +M] uniformly, M following the count: 6 for 2, 10 for 3, 14 from 4 on', () => {
    expect([1, 2, 3, 4, 5, 9].map(stackFanMaxAngle)).toEqual([2, 6, 10, 14, 14, 14]);
    expect(stackSheets(2).map((s) => s.angle)).toEqual([-6]);
    expect(stackSheets(3).map((s) => s.angle)).toEqual([-10, 0]);
    expect(stackSheets(4).map((s) => s.angle)).toEqual([-14, -4.667, 4.667]);
    expect(stackSheets(7).map((s) => s.angle)).toEqual([-14, -4.667, 4.667]);
  });

  it('writes each angle as a multiple of the spread variable, and is deterministic', () => {
    expect(stackSheets(4)).toEqual(stackSheets(4));
    expect(stackSheets(3).map((s) => s.transform)).toEqual([
      'rotate(calc(-10deg * var(--s, 1)))',
      'rotate(calc(0deg * var(--s, 1)))',
    ]);
  });
});

describe('stackFolder', () => {
  it('is min(count - 1, 2) tabs, deepest first, and none for a lone media', () => {
    expect(stackFolder(1)).toEqual({ tabs: [], reserveRem: 0, hoverZoneRem: 0 });
    expect(stackFolder(2).tabs.map((t) => t.depth)).toEqual([1]);
    expect(stackFolder(9).tabs.map((t) => t.depth)).toEqual([2, 1]);
  });

  it('offsets each tab upward, narrower with depth, and reserves exactly the peeking height', () => {
    expect(stackFolder(3)).toEqual({
      tabs: [
        { depth: 2, topRem: 0, insetPercent: 8, liftRem: 2.125, tiltDeg: 2 },
        { depth: 1, topRem: 0.5, insetPercent: 4, liftRem: 1, tiltDeg: -2 },
      ],
      reserveRem: 1,
      hoverZoneRem: 2.375,
    });
    expect(stackFolder(2)).toEqual({
      tabs: [{ depth: 1, topRem: 0, insetPercent: 4, liftRem: 1, tiltDeg: -2 }],
      reserveRem: 0.5,
      hoverZoneRem: 1.25,
    });
  });
});

describe('stackFanPadding', () => {
  it('is empty for a lone media', () => {
    expect(stackFanPadding(192, 224, 1)).toEqual({ x: 0, top: 0, bottom: 0 });
  });

  it('contains a card turned 14 degrees about its bottom centre, and grows with its height', () => {
    expect(stackFanPadding(192, 224, 4)).toEqual({ x: 52, top: 17, bottom: 24 });
    expect(stackFanPadding(192, 224, 2).x).toBeLessThan(stackFanPadding(192, 224, 4).x);
    expect(stackFanPadding(192, 144, 2).x).toBeLessThan(stackFanPadding(192, 224, 2).x);
  });
});

describe('the fan at rest stays inside its padded box', () => {
  /** The extreme points of a w x h card turned by `deg` about its bottom centre, y up from the pivot. */
  function corners(w: number, h: number, deg: number): Array<[number, number]> {
    const a = (deg * Math.PI) / 180;
    return [
      [-w / 2, 0],
      [w / 2, 0],
      [-w / 2, h],
      [w / 2, h],
    ].map(([x, y]) => [x * Math.cos(a) - y * Math.sin(a), x * Math.sin(a) + y * Math.cos(a)]);
  }

  it('holds every card of 2, 3 and 4 at every height, on all four sides', () => {
    for (const count of [2, 3, 4, 9]) {
      for (const h of [100, 144, 192, 224]) {
        const pad = stackFanPadding(192, h, count);
        const angles = [stackFanMaxAngle(count), ...stackSheets(count).map((sh) => sh.angle)];
        for (const deg of angles) {
          for (const [x, y] of corners(192, h, deg)) {
            expect(x).toBeGreaterThanOrEqual(-96 - pad.x);
            expect(x).toBeLessThanOrEqual(96 + pad.x);
            expect(y).toBeLessThanOrEqual(h + pad.top);
            expect(y).toBeGreaterThanOrEqual(-pad.bottom);
          }
        }
      }
    }
  });
});

describe('stackCardHeight', () => {
  it('follows the declared shape, capped at the tallest card', () => {
    expect(stackCardHeight({ width: 400, height: 300 }, null)).toBe(144);
    expect(stackCardHeight({ width: 300, height: 900 }, null)).toBe(224);
  });

  it('follows the measured shape of an old undeclared media', () => {
    expect(stackCardHeight({}, { width: 400, height: 300 })).toBe(144);
  });

  it('is never smaller than a card may need when nothing is known', () => {
    expect(stackCardHeight({}, null)).toBe(224);
    expect(stackCardHeight({ width: 0, height: 0 }, null)).toBe(224);
  });
});

describe('stackFanColumns', () => {
  it('keeps the card fixed and lets only the side room shrink in a narrow bubble', () => {
    // 300 px and 260 px bubbles: the card track is 192 px whatever the sides get.
    expect(stackFanColumns(52)).toBe('minmax(0, 52px) 192px minmax(0, 52px)');
    expect(stackFanColumns(52).split(' ')).toContain('192px');
  });
});
