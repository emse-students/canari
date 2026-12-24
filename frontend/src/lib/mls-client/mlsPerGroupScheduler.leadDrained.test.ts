import { MlsPerGroupScheduler, type MlsQueuedMessage } from './mlsPerGroupScheduler';

/**
 * THE LEADING GROUP SAYS WHEN IT IS DRAINED (chat catch-up, "the open conversation leads"): the
 * edge fires right after the frame that emptied its queue - while other groups still wait - and
 * only for a group someone asked to lead, so every other conversation keeps the batched close.
 */

function msg(groupId: string, label: string): MlsQueuedMessage {
  return {
    senderId: 'u1',
    ciphertext: new TextEncoder().encode(label),
    groupId,
    isWelcome: false,
    isCommit: false,
  };
}

const labelOf = (m: MlsQueuedMessage) => new TextDecoder().decode(m.ciphertext);

beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'info').mockImplementation(() => {});
});
afterEach(() => vi.restoreAllMocks());

describe.each(['web', 'tauri'] as const)('onLeadGroupDrained (%s)', (mode) => {
  it('fires once, after the last frame of the lead and before any other group is applied', async () => {
    const scheduler = new MlsPerGroupScheduler(mode);
    for (const m of [msg('a', 'a1'), msg('lead', 'l1'), msg('b', 'b1'), msg('lead', 'l2')]) {
      scheduler.enqueue(m);
    }
    scheduler.leadGroup('lead');

    const events: string[] = [];
    await scheduler.drain(
      async (m) => {
        events.push(labelOf(m));
      },
      { onLeadGroupDrained: (g) => events.push(`drained:${g}`) }
    );

    expect(events.slice(0, 3)).toEqual(['l1', 'l2', 'drained:lead']);
    expect(events.filter((e) => e.startsWith('drained:'))).toEqual(['drained:lead']);
    expect(events.slice(3).sort()).toEqual(['a1', 'b1']);
  });

  it('never fires for a group nobody leads, nor after the lead was released', async () => {
    const scheduler = new MlsPerGroupScheduler(mode);
    for (const m of [msg('a', 'a1'), msg('lead', 'l1')]) scheduler.enqueue(m);
    scheduler.leadGroup('lead')();

    const drained: string[] = [];
    await scheduler.drain(async () => {}, { onLeadGroupDrained: (g) => drained.push(g) });

    expect(drained).toEqual([]);
  });

  it('does not fire while a frame of the lead is still queued (arrives mid-drain)', async () => {
    const scheduler = new MlsPerGroupScheduler(mode);
    scheduler.enqueue(msg('lead', 'l1'));
    scheduler.enqueue(msg('a', 'a1'));
    scheduler.leadGroup('lead');

    const events: string[] = [];
    await scheduler.drain(
      async (m) => {
        // A second frame of the lead arrives while the first is applied: the edge waits for it.
        if (labelOf(m) === 'l1') scheduler.enqueue(msg('lead', 'l2'));
        events.push(labelOf(m));
      },
      { onLeadGroupDrained: (g) => events.push(`drained:${g}`) }
    );

    expect(events.slice(0, 3)).toEqual(['l1', 'l2', 'drained:lead']);
    expect(events.filter((e) => e === 'drained:lead')).toHaveLength(1);
  });

  it('a throwing hook costs nothing: the drain goes on', async () => {
    const scheduler = new MlsPerGroupScheduler(mode);
    for (const m of [msg('lead', 'l1'), msg('a', 'a1')]) scheduler.enqueue(m);
    scheduler.leadGroup('lead');
    vi.spyOn(console, 'error').mockImplementation(() => {});

    const applied: string[] = [];
    await scheduler.drain(
      async (m) => {
        applied.push(labelOf(m));
      },
      {
        onLeadGroupDrained: () => {
          throw new Error('observer refused');
        },
      }
    );

    expect(applied).toEqual(['l1', 'a1']);
  });
});

describe.each(['web', 'tauri'] as const)(
  'a lead is served ahead of other groups structural work (%s)',
  (mode) => {
    it('fires the edge after the frame that empties the ORPHAN bucket, though the lead has no frame left', async () => {
      const scheduler = new MlsPerGroupScheduler(mode);
      scheduler.enqueue(msg('lead', 'l1'));
      scheduler.enqueue({ ...msg('x', 'orphan'), groupId: undefined });
      scheduler.leadGroup('lead');

      const events: string[] = [];
      await scheduler.drain(
        async (m) => {
          events.push(labelOf(m));
        },
        { onLeadGroupDrained: (g) => events.push(`drained:${g}`) }
      );

      expect(events).toEqual(['l1', 'orphan', 'drained:lead']);
    });

    it("serves the lead ahead of another group's Welcome (the call ring depends on it)", async () => {
      const scheduler = new MlsPerGroupScheduler(mode);
      scheduler.enqueue(msg('lead', 'l1'));
      scheduler.enqueue({ ...msg('other', 'welcome'), isWelcome: true });
      scheduler.leadGroup('lead');

      const applied: string[] = [];
      await scheduler.drain(async (m) => {
        applied.push(labelOf(m));
      });

      expect(applied).toEqual(['l1', 'welcome']);
    });

    it("serves the lead ahead of another group's commit", async () => {
      const scheduler = new MlsPerGroupScheduler(mode);
      scheduler.enqueue(msg('lead', 'l1'));
      scheduler.enqueue({ ...msg('other', 'commit'), isCommit: true });
      scheduler.leadGroup('lead');

      const applied: string[] = [];
      await scheduler.drain(async (m) => {
        applied.push(labelOf(m));
      });

      expect(applied).toEqual(['l1', 'commit']);
    });

    it("serves the lead's own Welcome before its own application messages, in both modes", async () => {
      const scheduler = new MlsPerGroupScheduler(mode);
      scheduler.enqueue(msg('lead', 'l1'));
      scheduler.enqueue({ ...msg('lead', 'lwelcome'), isWelcome: true });
      scheduler.leadGroup('lead');

      const applied: string[] = [];
      await scheduler.drain(async (m) => {
        applied.push(labelOf(m));
      });

      expect(applied).toEqual(['lwelcome', 'l1']);
    });
  }
);
