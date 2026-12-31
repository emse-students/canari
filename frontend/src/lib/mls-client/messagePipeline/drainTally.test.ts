import { handleSystemEvent } from './systemMessageHandler';
import {
  absorbDuringDrain,
  closeTallyDrain,
  describeDrainTally,
  openTallyDrain,
  resetDrainTally,
  type TallyReport,
} from './drainTally';
import { ReactionsByConversation } from '$lib/utils/chat/reactionsByConversation';

/**
 * WHAT A DRAIN SAYS ONCE INSTEAD OF ONCE PER FRAME (2026-12-30, a 10161 frame catch-up): a line that
 * repeats for every frame is a count in disguise, so inside a bulk-ingest window it is counted and
 * the total is said when the last window closes. Outside a window the caller keeps its own line.
 */
describe('drainTally', () => {
  beforeEach(() => resetDrainTally());

  it('absorbs nothing while no window is open, so the caller says its own line', () => {
    expect(absorbDuringDrain('duplicate-delivery', 'g1', 'live delivery')).toBe(false);
  });

  it('keeps the first fingerprints so a duplicate can still be paired with a LOST line', () => {
    const reports: TallyReport[] = [];
    openTallyDrain();
    for (let n = 0; n < 9; n++) absorbDuringDrain('duplicate-delivery', 'g1', 'a', `fp${n}`);
    closeTallyDrain((r) => reports.push(r));
    expect(reports[0].samples).toEqual(['fp0', 'fp1', 'fp2', 'fp3', 'fp4']);
    expect(describeDrainTally(reports[0])).toContain('first frames fp0, fp1');
  });

  it('counts per kind and key and reports each once, at the LAST close of nested windows', () => {
    const reports: TallyReport[] = [];
    openTallyDrain();
    openTallyDrain();
    for (let n = 0; n < 4; n++)
      expect(absorbDuringDrain('duplicate-delivery', 'g1', 'a')).toBe(true);
    absorbDuringDrain('duplicate-delivery', 'g1', 'b');
    absorbDuringDrain('duplicate-delivery', 'g2', 'a');

    closeTallyDrain((r) => reports.push(r));
    expect(reports).toEqual([]);

    closeTallyDrain((r) => reports.push(r));
    expect(reports).toHaveLength(2);
    expect(reports[0]).toMatchObject({
      key: 'g1',
      total: 5,
      details: [
        ['a', 4],
        ['b', 1],
      ],
    });
    expect(describeDrainTally(reports[0])).toContain('5 duplicate deliveries');
    expect(describeDrainTally(reports[0])).toContain('4 a, 1 b');

    // Said once: a second drain starts from zero.
    closeTallyDrain((r) => reports.push(r));
    expect(reports).toHaveLength(2);
  });
});

describe('the [READ] save line of a catch-up', () => {
  const ME = 'me';
  const GROUP = 'g1';
  beforeEach(() => resetDrainTally());

  function ctxWithWindow() {
    const conversations = new Map<string, any>();
    conversations.set(GROUP, { id: GROUP, unreadCount: 0, messages: [] });
    return {
      mlsService: { getDeviceId: () => 'dev' },
      storage: null,
      userId: ME,
      deviceKey: () => 'k',
      conversations,
      messageReactions: new ReactionsByConversation(),
      saveConversation: vi.fn().mockResolvedValue(undefined),
      catchupWrites: {
        deferring: () => true,
        deferConversationSave: vi.fn(),
        deferReadMarkEffects: vi.fn(),
      },
      log: vi.fn(),
      convo: conversations.get(GROUP),
      convoKey: GROUP,
      senderNorm: 'peer',
      persistMlsStateNow: vi.fn(),
    };
  }

  const markFrame = async (ctx: ReturnType<typeof ctxWithWindow>, at: number) =>
    handleSystemEvent('read_watermark', { serverAt: at, at }, {
      ...ctx,
      deliveryMeta: { queuedCreatedAt: at + 1 },
    } as any);

  it('is said ONCE per conversation, when the window closes, with how many saves it held', async () => {
    const ctx = ctxWithWindow();
    openTallyDrain();
    for (let n = 1; n <= 6; n++) await markFrame(ctx, n * 100);

    const held = () =>
      ctx.log.mock.calls.map(String).filter((l) => l.includes('held for the window'));
    expect(held()).toHaveLength(0);
    expect(ctx.catchupWrites.deferConversationSave).toHaveBeenCalledTimes(6);

    closeTallyDrain((r) => ctx.log(describeDrainTally(r)));
    expect(held()).toHaveLength(1);
    expect(held()[0]).toContain('6 save(s)');
  });

  it('keeps its own line when no window is open', async () => {
    const ctx = ctxWithWindow();
    await markFrame(ctx, 100);
    expect(
      ctx.log.mock.calls.map(String).filter((l) => l.includes('held for the window'))
    ).toHaveLength(1);
  });
});
