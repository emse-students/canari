// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import type { EndedGroupsRead } from '../../mls-client/IMlsService';
import { consumeEndedGroupsFeed } from './endedGroupsFeed';
import { watchConversationEndings } from './conversationEndingsWatch.svelte';
import { recordRekey, serverEndingCount, settleEndingFacts } from './endedConversations';

type Row = { id: string; lifecycle?: string };

const listed = (
  over: Partial<Extract<EndedGroupsRead, { kind: 'listed' }>> = {}
): EndedGroupsRead => ({
  kind: 'listed',
  entries: [],
  through: '0',
  more: false,
  pending: 0,
  ...over,
});

/** A mount of the watcher over an (initially empty) conversation list, signed in. */
function mount() {
  settleEndingFacts(false, new Map());
  const rows = new SvelteMap<string, Row>();
  const ended: string[] = [];
  const cleanup = $effect.root(() => {
    watchConversationEndings(
      () => ({ signedIn: true, rows: rows.values() }),
      (id) => ended.push(id)
    );
  });
  flushSync();
  return { rows, ended, cleanup };
}

/**
 * Runs one consumption with the watcher mounted: the watcher's effect is flushed until the
 * consumption settles (it settles after the banners are taken down and the cursor acknowledged).
 */
async function run(
  mls: Parameters<typeof consumeEndedGroupsFeed>[0],
  log: (m: string) => void = () => undefined
): Promise<number> {
  let result = -1;
  const done = consumeEndedGroupsFeed(mls, log).then((n) => (result = n));
  await vi.waitFor(() => {
    flushSync();
    expect(result).not.toBe(-1);
  });
  await done;
  return result;
}

describe('consumeEndedGroupsFeed', () => {
  it('a deletion that happened while the app was closed takes the banner down at the boot', async () => {
    const { ended, cleanup } = mount();
    // The conversation is ABSENT from the list at boot: no list watcher ever saw it end.
    const mls = {
      getEndedGroups: vi
        .fn()
        .mockResolvedValue(
          listed({ entries: [{ groupId: 'g1', reason: 'deleted' }], through: '7', pending: 1 })
        ),
      acknowledgeEndedGroups: vi.fn().mockResolvedValue(undefined),
    };
    await run(mls);
    expect(ended).toEqual(['g1']);
    expect(mls.acknowledgeEndedGroups).toHaveBeenCalledWith('7');
    cleanup();
  });

  it('a Welcome re-admission is not in the feed, so its banner stays (the server drops it)', async () => {
    const { ended, cleanup } = mount();
    // The server answered a row it covered but dropped (pending 1, no entry): nothing ends.
    const mls = {
      getEndedGroups: vi.fn().mockResolvedValue(listed({ through: '9', pending: 1 })),
      acknowledgeEndedGroups: vi.fn().mockResolvedValue(undefined),
    };
    await run(mls);
    expect(ended).toEqual([]);
    // The covered row is still acknowledged, so the cursor moves past it.
    expect(mls.acknowledgeEndedGroups).toHaveBeenCalledWith('9');
    cleanup();
  });

  it('the cursor is acknowledged only AFTER the endings are recorded, and never when the read failed', async () => {
    const order: string[] = [];
    const { ended, cleanup } = mount();
    const mls = {
      getEndedGroups: vi
        .fn()
        .mockResolvedValue(
          listed({ entries: [{ groupId: 'g2', reason: 'excluded' }], through: '3', pending: 1 })
        ),
      acknowledgeEndedGroups: vi.fn().mockImplementation(async () => {
        flushSync();
        order.push(`ack after ended=${ended.join(',')}`);
      }),
    };
    await run(mls);
    // Taken down before the acknowledgement ran (the watcher had fired by then).
    expect(order).toEqual(['ack after ended=g2']);

    const log = vi.fn();
    for (const answer of [
      { kind: 'refused', status: 503 },
      { kind: 'failed', transport: true, error: new Error('offline') },
      { kind: 'failed', transport: false, error: new Error('boom') },
    ] as EndedGroupsRead[]) {
      const failing = {
        getEndedGroups: vi.fn().mockResolvedValue(answer),
        acknowledgeEndedGroups: vi.fn(),
      };
      expect(await consumeEndedGroupsFeed(failing, log)).toBe(0);
      expect(failing.acknowledgeEndedGroups).not.toHaveBeenCalled();
    }
    expect(log.mock.calls.filter(([m]) => String(m).includes('cursor untouched'))).toHaveLength(3);
    cleanup();
  });

  it('a failed acknowledgement is logged and leaves the cursor for the next catch-up', async () => {
    const log = vi.fn();
    const mls = {
      getEndedGroups: vi
        .fn()
        .mockResolvedValue(
          listed({ entries: [{ groupId: 'g3', reason: 'deleted' }], through: '4', pending: 1 })
        ),
      acknowledgeEndedGroups: vi.fn().mockRejectedValue(new Error('refused')),
    };
    const { cleanup } = mount();
    await expect(run(mls, log)).resolves.toBe(1);
    cleanup();
    expect(log).toHaveBeenCalledWith(expect.stringContaining('cursor kept where it was'));
  });

  it('pages: acknowledges each page and asks again while the server says more', async () => {
    const mls = {
      getEndedGroups: vi
        .fn()
        .mockResolvedValueOnce(listed({ through: '500', more: true, pending: 500 }))
        .mockResolvedValueOnce(listed({ through: '620', pending: 120 })),
      acknowledgeEndedGroups: vi.fn().mockResolvedValue(undefined),
    };
    await consumeEndedGroupsFeed(mls, () => undefined);
    expect(mls.acknowledgeEndedGroups.mock.calls).toEqual([['500'], ['620']]);
  });

  it('an empty answer owes no acknowledgement', async () => {
    const mls = {
      getEndedGroups: vi.fn().mockResolvedValue(listed()),
      acknowledgeEndedGroups: vi.fn(),
    };
    await consumeEndedGroupsFeed(mls, () => undefined);
    expect(mls.acknowledgeEndedGroups).not.toHaveBeenCalled();
  });

  it('a conversation re-keyed onto another id keeps its banners, whatever the feed says of the old id', async () => {
    const { rows, ended, cleanup } = mount();
    // The loser of the re-key is still in the list when the fact is noted, as in the boot merge.
    rows.set('k', { id: 'old' });
    flushSync();
    recordRekey('old');
    flushSync();
    const mls = {
      getEndedGroups: vi
        .fn()
        .mockResolvedValue(
          listed({ entries: [{ groupId: 'old', reason: 'deleted' }], through: '2', pending: 1 })
        ),
      acknowledgeEndedGroups: vi.fn().mockResolvedValue(undefined),
    };
    await run(mls);
    expect(ended).toEqual([]);
    cleanup();
  });

  it('the cursor is NOT acknowledged while the banners are still up (no watcher has run)', async () => {
    settleEndingFacts(false, new Map());
    const mls = {
      getEndedGroups: vi
        .fn()
        .mockResolvedValue(
          listed({ entries: [{ groupId: 'g9', reason: 'deleted' }], through: '8', pending: 1 })
        ),
      acknowledgeEndedGroups: vi.fn().mockResolvedValue(undefined),
    };
    void consumeEndedGroupsFeed(mls, () => undefined);
    // Recorded, and the consumer is then parked on the takedown: with no watcher, nothing releases it.
    await vi.waitFor(() => expect(serverEndingCount()).toBe(1));
    expect(mls.acknowledgeEndedGroups).not.toHaveBeenCalled();
    settleEndingFacts(false, new Map());
  });

  it('signed out, a reported ending ends nothing', async () => {
    settleEndingFacts(false, new Map());
    const rows = new SvelteMap<string, Row>();
    const ended: string[] = [];
    const cleanup = $effect.root(() => {
      watchConversationEndings(
        () => ({ signedIn: false, rows: rows.values() }),
        (id) => ended.push(id)
      );
    });
    flushSync();
    const mls = {
      getEndedGroups: vi
        .fn()
        .mockResolvedValue(
          listed({ entries: [{ groupId: 'g1', reason: 'deleted' }], through: '1', pending: 1 })
        ),
      acknowledgeEndedGroups: vi.fn().mockResolvedValue(undefined),
    };
    void consumeEndedGroupsFeed(mls, () => undefined);
    await vi.waitFor(() => expect(mls.getEndedGroups).toHaveBeenCalled());
    // Awaiting the read's own promise resumes AFTER the consumer's continuation (queued first), so
    // the entry is recorded and the consumer parked on the takedown before the watcher runs.
    await mls.getEndedGroups.mock.results[0].value;
    flushSync();
    expect(ended).toEqual([]);
    // Nothing was taken down, so the cursor stays.
    expect(mls.acknowledgeEndedGroups).not.toHaveBeenCalled();
    cleanup();
  });
});
