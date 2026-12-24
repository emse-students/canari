/**
 * THE READ MARKS OF A CATCH-UP ARE APPLIED ONCE EACH (chat catch-up, 2026-12-24): a return after
 * 3.5 h drained 401 `read_watermark` frames among 875, and each paid a tab broadcast, a native
 * bridge call and a UI receipt update. Only the greatest mark per (conversation, reader, clock) can
 * change what those effects show, so a window holds them and applies that one at its close. The
 * proof is equality: the receipts the UI ends with are the ones applying every frame gives.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createCatchupWrites, type DeferredReadMarkEffects } from './catchupWrites';

const WINDOW = { bufferUi: true, showOverlay: false } as const;

interface Frame {
  convo: string;
  sender: string;
  clock: 'server' | 'local';
  at: number;
}

/** A catch-up's frames: several readers and conversations, out of order, repeats, two clocks. */
const FRAMES: Frame[] = [
  { convo: 'a', sender: 'p1', clock: 'server', at: 100 },
  { convo: 'a', sender: 'p2', clock: 'server', at: 90 },
  { convo: 'a', sender: 'p1', clock: 'server', at: 300 },
  { convo: 'b', sender: 'p1', clock: 'server', at: 50 },
  { convo: 'a', sender: 'p1', clock: 'server', at: 200 }, // older than the one before: no change
  { convo: 'a', sender: 'p1', clock: 'local', at: 10 },
  { convo: 'a', sender: 'p1', clock: 'server', at: 300 }, // the same mark again
  { convo: 'b', sender: 'p1', clock: 'server', at: 70 },
];

/** What the handler computes for a frame against the marks held so far (the row is updated per frame). */
function runHandler(frames: Frame[], defer: ((e: DeferredReadMarkEffects) => void) | null) {
  const held = new Map<string, number>();
  const shown = new Map<string, number>();
  const effectCalls: string[] = [];
  for (const f of frames) {
    const key = `${f.convo}/${f.sender}/${f.clock}`;
    const before = held.get(key) ?? -1;
    const advanced = f.at > before;
    if (advanced) held.set(key, f.at);
    const apply = (seen: { changed: boolean; advanced: boolean }) => {
      if (!seen.advanced && !seen.changed) return;
      // The UI receipt: shows the reader's mark as of the greatest one stated.
      shown.set(key, Math.max(shown.get(key) ?? -1, held.get(key) ?? -1));
      effectCalls.push(key);
    };
    const entry: DeferredReadMarkEffects = {
      conversationKey: f.convo,
      senderId: f.sender,
      clock: f.clock,
      at: f.at,
      changed: advanced,
      advanced,
      apply,
    };
    if (defer) defer(entry);
    else apply({ changed: advanced, advanced });
  }
  return { shown, effectCalls };
}

function ledger() {
  return createCatchupWrites({
    storage: null,
    deviceKey: () => 'k',
    conversations: { get: () => undefined },
    saveConversation: vi.fn(async () => undefined),
    log: vi.fn(),
  });
}

describe('read mark effects inside a window', () => {
  beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it('ends with the receipts applying every frame gives, in one call per reader and conversation', async () => {
    const reference = runHandler(FRAMES, null);

    const writes = ledger();
    writes.onBulkIngestStart(WINDOW);
    const collapsed = runHandler(FRAMES, (e) => writes.deferReadMarkEffects(e));
    expect(collapsed.effectCalls).toEqual([]);
    await writes.onBulkIngestEnd(WINDOW);

    expect(collapsed.shown).toEqual(reference.shown);
    // Four (conversation, reader, clock) pairs: a/p1/server, a/p2/server, b/p1/server, a/p1/local.
    expect(collapsed.effectCalls.sort()).toEqual([
      'a/p1/local',
      'a/p1/server',
      'a/p2/server',
      'b/p1/server',
    ]);
    expect(reference.effectCalls.length).toBeGreaterThan(collapsed.effectCalls.length);
  });

  it('an earlier frame that changed the row is not hidden by a later one that changed nothing', async () => {
    const writes = ledger();
    writes.onBulkIngestStart(WINDOW);
    const seenBy: Array<{ changed: boolean; advanced: boolean }> = [];
    const base = { conversationKey: 'a', senderId: 'p1', clock: 'server' };
    writes.deferReadMarkEffects({
      ...base,
      at: 300,
      changed: true,
      advanced: true,
      apply: (s) => seenBy.push(s),
    });
    // The same mark stated again: the row already held it, so this frame changed nothing.
    writes.deferReadMarkEffects({
      ...base,
      at: 300,
      changed: false,
      advanced: false,
      apply: (s) => seenBy.push(s),
    });
    await writes.onBulkIngestEnd(WINDOW);

    expect(seenBy).toEqual([{ changed: true, advanced: true }]);
  });

  it('one effect that throws costs its own receipt only', async () => {
    const writes = ledger();
    writes.onBulkIngestStart(WINDOW);
    const second = vi.fn();
    writes.deferReadMarkEffects({
      conversationKey: 'a',
      senderId: 'p1',
      clock: 'server',
      at: 1,
      changed: true,
      advanced: true,
      apply: () => {
        throw new Error('bridge refused');
      },
    });
    writes.deferReadMarkEffects({
      conversationKey: 'b',
      senderId: 'p1',
      clock: 'server',
      at: 1,
      changed: true,
      advanced: true,
      apply: second,
    });
    await writes.onBulkIngestEnd(WINDOW);

    expect(second).toHaveBeenCalledTimes(1);
    expect(console.error).toHaveBeenCalled();
  });

  it('applies nothing twice: a second close finds nothing held', async () => {
    const writes = ledger();
    writes.onBulkIngestStart(WINDOW);
    const apply = vi.fn();
    writes.deferReadMarkEffects({
      conversationKey: 'a',
      senderId: 'p1',
      clock: 'server',
      at: 1,
      changed: true,
      advanced: true,
      apply,
    });
    await writes.onBulkIngestEnd(WINDOW);
    writes.onBulkIngestStart(WINDOW);
    await writes.onBulkIngestEnd(WINDOW);
    expect(apply).toHaveBeenCalledTimes(1);
  });

  it('a checkpoint hold applies the held effects first: a kill after it cannot drop them', async () => {
    const writes = ledger();
    writes.onBulkIngestStart(WINDOW);
    const apply = vi.fn();
    const entry = {
      conversationKey: 'a',
      senderId: 'p1',
      clock: 'server',
      at: 900,
      changed: true,
      advanced: true,
      apply,
    };
    writes.deferReadMarkEffects(entry);

    const release = await writes.holdRowsForCheckpoint();
    expect(apply).toHaveBeenCalledTimes(1);
    release();

    // An OLDER mark of the same reader after the hold is held again and applied at the close, and
    // being older it moved nothing (the handler states changed/advanced false for it).
    writes.deferReadMarkEffects({ ...entry, at: 700, changed: false, advanced: false, apply });
    await writes.onBulkIngestEnd(WINDOW);
    expect(apply).toHaveBeenCalledTimes(2);
    expect(apply).toHaveBeenLastCalledWith({ changed: false, advanced: false });
  });
});
