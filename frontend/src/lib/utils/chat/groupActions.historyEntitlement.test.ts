// @vitest-environment happy-dom
// The acting device's own notice resolves names: a profile read nothing here is about.
vi.mock('$lib/utils/users/displayName', async (importOriginal) => ({
  ...(await importOriginal<typeof import('$lib/utils/users/displayName')>()),
  resolveDisplayNames: async () => (id: string) => id,
}));
import {
  HISTORY_BUNDLE_CHUNK_MAX_BYTES,
  bundleChunkRanges,
  removeMemberAndBroadcast,
  sendFullHistoryBundle,
  sendHistoryBundleForIds,
  sendHistoryRangeBundle,
} from './groupActions';
import { createMlsServiceStub } from '$lib/mls-client/test/fixtures/mlsServiceStub';
import { decodeAppMessage } from '$lib/proto/codec';
import type { IStorage, StoredMessage } from '$lib/db';
import {
  UNDATED_SKEW_MARGIN_MS,
  isInsideExclusion,
  messageServerTime,
  quotePreviewEntitled,
  withholdReason,
} from './historyEntitlement';
import {
  AddressedUnsupportedError,
  MalformedExclusionsError,
  parseGroupExclusions,
  WithheldUnsupportedError,
} from '$lib/mls-client/mlsDeliveryApi';
import type { FrameDelivery } from '$lib/mls-client/frameDelivery';
import {
  historySealAad,
  mintHistoryAnswerKey,
  openHistoryContent,
  type HistoryAnswerKey,
} from '$lib/crypto/historySeal';
import { fakeHistorySealEngine } from '$lib/mls-client/test/fixtures/fakeHistorySealEngine';
import { digestIdentity } from './historyDigestRendezvous';

/** This device as the seal binds an answerer: its user and its device (`digestIdentity`). */
const ANSWERER = digestIdentity('alice-answering', 'alice-answering-device');

/**
 * The key every ask of this file carried: since the floor reached option B (`1.7.0`) every ask
 * carries one and every answer to it is sealed - there is no unsealed answer to build.
 */
let ASK_KEY: HistoryAnswerKey;
beforeAll(async () => {
  ASK_KEY = await mintHistoryAnswerKey(fakeHistorySealEngine());
});
/** The seal of an answer to {@link ASK_KEY}, bound to this answerer. */
const SEAL = () => ({ answerKey: ASK_KEY.answerKey, answerer: ANSWERER });

/**
 * A REMOVE HOLDS AGAINST A LATER RE-ADD (user, 2026-10-14).
 *
 * The scenario, exactly: Bob is in the group, Bob is removed at T_OUT, the others keep talking,
 * Bob is added back at T_BACK. Whatever device answers Bob must never put a message sent between
 * T_OUT and T_BACK into a bundle. Since step A an answer is ADDRESSED to the device that asked and
 * filtered on that reader's own windows (`withheld`); from a server that predates addressed answers
 * it is a broadcast filtered on the union of every member's gaps, as it was. What preceded the
 * removal and what followed the re-add still goes.
 *
 * The windows come from the SERVER; a message is placed by its server time.
 */
const GROUP = 'g1';
const BOB = 'user-b';
const BOB_NEW_DEVICE = `${BOB}:device-new`;
const ALICE = 'user-a:device-a';

const T_OUT = 1_700_000_100_000;
const T_BACK = 1_700_000_200_000;

function msg(
  id: string,
  serverTimestamp: number | undefined,
  // The sender's clock, by default placed far OUTSIDE the window: a filter that read it instead of
  // the server time would let `during` through.
  timestamp = 1_600_000_000_000
): StoredMessage {
  return {
    id,
    senderId: 'user-c',
    content: 'hello',
    timestamp,
    ...(serverTimestamp !== undefined ? { serverTimestamp } : {}),
  } as StoredMessage;
}

const BEFORE = msg('before', T_OUT - 1);
const AT_REMOVAL = msg('at-removal', T_OUT);
const DURING = msg('during', T_OUT + 50_000);
const AT_READD = msg('at-readd', T_BACK);
const AFTER = msg('after', T_BACK + 1);
const UNDATED = msg('undated', undefined);
/** No server time, and a client clock half an hour before the removal: inside the skew margin. */
const UNDATED_NEAR = msg('undated-near', undefined, T_OUT - 30 * 60_000);
/** No server time and no usable client time either. */
const UNDATABLE = msg('undatable', undefined, 0);
const STORE = [BEFORE, AT_REMOVAL, DURING, AT_READD, AFTER];

function storageWith(messages: StoredMessage[]): IStorage {
  return {
    getMessages: vi.fn().mockResolvedValue(messages),
    getConversation: vi.fn().mockResolvedValue(null),
  } as unknown as IStorage;
}

/** Bob was out between T_OUT and T_BACK - in the union, and in his own `withheld` entry. */
function stubWithBobsWindow() {
  const mlsService = createMlsServiceStub();
  vi.mocked(mlsService.getGroupExclusions).mockResolvedValue(
    new Map([[BOB, [{ from: T_OUT, until: T_BACK }]]])
  );
  vi.mocked(mlsService.getGroupWithheld).mockImplementation(
    async (_g: string, forUserId?: string) =>
      new Map(
        forUserId
          ? [
              [
                forUserId.toLowerCase(),
                forUserId.toLowerCase() === BOB ? [{ from: T_OUT, until: T_BACK }] : [],
              ],
            ]
          : []
      )
  );
  return mlsService;
}

/** How each frame the stub was asked to send was routed. */
function deliveries(mlsService: ReturnType<typeof createMlsServiceStub>): FrameDelivery[] {
  return vi
    .mocked(mlsService.sendMessage)
    .mock.calls.map(([, , , delivery]) => delivery as FrameDelivery);
}

/** The payload of every bundle the stub was asked to send. */
function sentPayloads(mlsService: ReturnType<typeof createMlsServiceStub>) {
  return vi.mocked(mlsService.sendMessage).mock.calls.map(([, bytes]) => {
    const decoded = decodeAppMessage(bytes as Uint8Array);
    return JSON.parse(decoded?.system?.data || '{}') as {
      requestId?: string;
      join?: boolean;
      last?: boolean;
    };
  });
}

const ASK = 'req-00000001';

/**
 * Every message id carried by every bundle the stub was asked to send: an answer's content opened
 * under {@link ASK_KEY}, the join push's (which answers no ask) read in clear.
 */
async function sentIds(mlsService: ReturnType<typeof createMlsServiceStub>): Promise<string[]> {
  const ids: string[] = [];
  for (const [, bytes] of vi.mocked(mlsService.sendMessage).mock.calls) {
    const decoded = decodeAppMessage(bytes as Uint8Array);
    const data = JSON.parse(decoded?.system?.data || '{}') as {
      messages?: Array<{ id: string }>;
      sealed?: string;
      to?: string;
      requestId?: string;
    };
    const content =
      typeof data.sealed === 'string'
        ? await openHistoryContent(
            fakeHistorySealEngine(),
            ASK_KEY.secret,
            historySealAad(GROUP, data.requestId ?? '', data.to ?? '', ANSWERER),
            data.sealed
          )
        : data;
    ids.push(...((content.messages as Array<{ id: string }> | undefined) ?? []).map((m) => m.id));
  }
  return ids;
}

const EXPECTED_KEPT = ['before', 'at-readd', 'after'];

describe('a Remove holds against a later re-add - every history sender withholds the window', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('the JOIN PUSH to the re-added member carries no message at all - the window cannot leak through it', async () => {
    // The push answers no ask, so it cannot be sealed: since 2026-11-17 it carries the state only,
    // and the re-added member's own (sealed) reconciliation brings what preceded and followed.
    const mlsService = stubWithBobsWindow();

    await sendFullHistoryBundle(GROUP, {
      storage: storageWith(STORE),
      deviceKeyB64: 'k',
      mlsService,
      log: vi.fn(),
      to: BOB_NEW_DEVICE,
    });

    expect(mlsService.sendMessage).toHaveBeenCalledTimes(1);
    expect(await sentIds(mlsService)).toEqual([]);
    expect(deliveries(mlsService)[0].recipients).toEqual([BOB_NEW_DEVICE]);
    expect(sentPayloads(mlsService)[0]).toMatchObject({ join: true, last: true });
  });

  it('the DIFF answer withholds the window even when Bob names the ids explicitly', async () => {
    const mlsService = stubWithBobsWindow();

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: BOB_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    expect(await sentIds(mlsService)).toEqual(EXPECTED_KEPT);
  });

  it('an answer to ANOTHER member is addressed to that device alone, and carries what THEY may read', async () => {
    const mlsService = stubWithBobsWindow();

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: ALICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    // Alice was never out: her answer is her whole store, and Bob never receives it.
    expect(await sentIds(mlsService)).toEqual(STORE.map((m) => m.id));
    expect(deliveries(mlsService)).toEqual([{ silent: true, durable: false, recipients: [ALICE] }]);
    expect(sentPayloads(mlsService)[0]).toMatchObject({ requestId: ASK, last: true });
  });

  /**
   * Option B (history-answer-addressing.md, "Sealing the answer to the asker"): an ask that carried
   * a key is answered with its CONTENT sealed to it - the routing stays in clear, and the content
   * opens only with the asker's secret, bound to this answerer (its user and device).
   */
  it('an addressed answer to a keyed ask is SEALED to it, and opens to what the reader may read', async () => {
    const mlsService = stubWithBobsWindow();
    const engine = mlsService.historySealEngine();
    const key = await mintHistoryAnswerKey(engine);

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      {
        to: BOB_NEW_DEVICE,
        since: 0,
        requestId: ASK,
        seal: { answerKey: key.answerKey, answerer: ANSWERER },
      }
    );

    const [frame] = sentPayloads(mlsService) as Array<Record<string, unknown>>;
    expect(frame).toMatchObject({ to: BOB_NEW_DEVICE, requestId: ASK, last: true });
    expect(frame.messages).toBeUndefined();
    expect(typeof frame.sealed).toBe('string');
    expect(deliveries(mlsService)).toEqual([
      { silent: true, durable: false, recipients: [BOB_NEW_DEVICE] },
    ]);
    const content = await openHistoryContent(
      engine,
      key.secret,
      historySealAad(GROUP, ASK, BOB_NEW_DEVICE, ANSWERER),
      frame.sealed as string
    );
    expect((content.messages as Array<{ id: string }>).map((m) => m.id)).toEqual(EXPECTED_KEPT);
  });

  /**
   * The server cannot switch the seal off (review of #3775): a keyed ask proves its asker seals, so
   * a server saying it does not address is not taken at its word - the answer is NOTHING, never the
   * content broadcast in clear to every member.
   */
  it('a keyed ask the server would have answered by BROADCAST is answered nothing, at error', async () => {
    const mlsService = stubWithBobsWindow();
    vi.mocked(mlsService.getAddressedAnswersSupported).mockResolvedValue(false);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const key = await mintHistoryAnswerKey(mlsService.historySealEngine());

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      {
        to: ALICE,
        since: 0,
        requestId: ASK,
        seal: { answerKey: key.answerKey, answerer: ANSWERER },
      }
    );

    expect(mlsService.sendMessage).not.toHaveBeenCalled();
    expect(error.mock.calls.join(' ')).toContain('answering nothing rather than unsealed');
    error.mockRestore();
  });

  it('a keyed RANGE ask the server would have answered by broadcast is answered nothing too', async () => {
    const mlsService = stubWithBobsWindow();
    vi.mocked(mlsService.getAddressedAnswersSupported).mockResolvedValue(false);
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const key = await mintHistoryAnswerKey(mlsService.historySealEngine());

    await sendHistoryRangeBundle(
      GROUP,
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      {
        to: ALICE,
        before: T_BACK + 10,
        limit: 50,
        requestId: ASK,
        seal: { answerKey: key.answerKey, answerer: ANSWERER },
      }
    );

    expect(mlsService.sendMessage).not.toHaveBeenCalled();
    expect(error.mock.calls.join(' ')).toContain('answering nothing rather than unsealed');
    error.mockRestore();
  });

  it('an engine that cannot seal answers NOTHING - never the content in clear', async () => {
    const mlsService = stubWithBobsWindow();
    const key = await mintHistoryAnswerKey(mlsService.historySealEngine());
    vi.mocked(mlsService.historySealEngine).mockReturnValue({
      newAnswerKeyPair: vi.fn(),
      seal: vi.fn().mockRejectedValue('malformed-public-key'),
      open: vi.fn(),
    });
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      {
        to: ALICE,
        since: 0,
        requestId: ASK,
        seal: { answerKey: key.answerKey, answerer: ANSWERER },
      }
    );

    expect(mlsService.sendMessage).not.toHaveBeenCalled();
    expect(error.mock.calls.join(' ')).toContain('Could not seal chunk 1/1');
    error.mockRestore();
  });

  it('a device the server cannot address is answered nothing - never a broadcast in its place', async () => {
    const mlsService = stubWithBobsWindow();
    vi.mocked(mlsService.sendMessage).mockRejectedValue(
      new AddressedUnsupportedError(GROUP, [ALICE])
    );
    const log = vi.fn();

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log },
      { to: ALICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    expect(mlsService.sendMessage).toHaveBeenCalledTimes(1);
    expect(deliveries(mlsService)[0].recipients).toEqual([ALICE]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining('answering nothing rather than broadcasting')
    );
  });

  it('the SCROLLBACK answer withholds the window', async () => {
    const mlsService = stubWithBobsWindow();

    await sendHistoryRangeBundle(
      GROUP,
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: BOB_NEW_DEVICE, before: T_BACK + 10, limit: 50, since: 0, requestId: ASK, seal: SEAL() }
    );

    // The scrollback places by the sender timestamp for its OWN range, and every fixture shares one,
    // so all five are in range; the entitlement then drops the window by server time.
    expect(await sentIds(mlsService)).toEqual(EXPECTED_KEPT);
  });

  it('an undated message is placed by its sender clock against the window WIDENED by the margin', async () => {
    const mlsService = stubWithBobsWindow();
    const log = vi.fn();
    const store = [BEFORE, UNDATED, UNDATED_NEAR, UNDATABLE];

    await sendHistoryBundleForIds(
      GROUP,
      store.map((m) => m.id),
      { storage: storageWith(store), deviceKeyB64: 'k', mlsService, log },
      { to: BOB_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    // Far from the window: released. Within the margin of it: held. No usable time: held.
    expect(await sentIds(mlsService)).toEqual(['before', 'undated']);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 undated within 60 min'));
    expect(log).toHaveBeenCalledWith(expect.stringContaining('1 undatable'));
  });

  it('the margin is on BOTH sides, and a server time beats a near client clock', () => {
    const w = [{ from: T_OUT, until: T_BACK }];
    const hour = UNDATED_SKEW_MARGIN_MS;
    expect(withholdReason({ timestamp: T_OUT - hour + 1 }, w)).toBe('undated-near-window');
    expect(withholdReason({ timestamp: T_OUT - hour - 1 }, w)).toBeNull();
    expect(withholdReason({ timestamp: T_BACK + hour - 1 }, w)).toBe('undated-near-window');
    expect(withholdReason({ timestamp: T_BACK + hour }, w)).toBeNull();
    expect(withholdReason({ timestamp: T_OUT, serverTimestamp: T_BACK }, w)).toBeNull();
  });

  it('carries NO message when the windows cannot be read - only the state frame an invitee needs', async () => {
    const mlsService = createMlsServiceStub();
    vi.mocked(mlsService.getGroupExclusions).mockRejectedValue(new Error('503'));
    const log = vi.fn();

    await sendFullHistoryBundle(GROUP, {
      storage: storageWith(STORE),
      deviceKeyB64: 'k',
      mlsService,
      log,
      to: BOB_NEW_DEVICE,
    });

    expect(mlsService.sendMessage).toHaveBeenCalledTimes(1);
    expect(await sentIds(mlsService)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('sending no message'));
  });

  it('the DIFF answer sends nothing at all when the windows cannot be read', async () => {
    const mlsService = createMlsServiceStub();
    vi.mocked(mlsService.getGroupExclusions).mockRejectedValue(new Error('503'));

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: BOB_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    expect(mlsService.sendMessage).not.toHaveBeenCalled();
  });

  it('the join push says it carries the state only, and where the messages come from', async () => {
    const mlsService = stubWithBobsWindow();
    const log = vi.fn();

    await sendFullHistoryBundle(GROUP, {
      storage: storageWith([DURING]),
      deviceKeyB64: 'k',
      mlsService,
      log,
      to: BOB_NEW_DEVICE,
    });

    expect(mlsService.sendMessage).toHaveBeenCalledTimes(1);
    expect(await sentIds(mlsService)).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      expect.stringContaining("the messages come by the newcomer's own sealed reconciliation")
    );
  });

  it('a group where nobody was ever out answers EXACTLY as before - a new member and a new device of a continuous member included', async () => {
    const mlsService = createMlsServiceStub(); // no window for anyone
    const all = [...STORE, UNDATED, UNDATABLE];

    await sendHistoryBundleForIds(
      GROUP,
      all.map((m) => m.id),
      { storage: storageWith(all), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: BOB_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    expect(await sentIds(mlsService)).toEqual(all.map((m) => m.id));
  });
});

/**
 * A NEW MEMBER OF A GROUP CONVERSATION READS NOTHING FROM BEFORE THEIR ARRIVAL (user, 2026-10-21).
 *
 * Carol joined the group at T_CAROL; Alice was there from the start. Every answer - the inviter's
 * push and an answer to a request alike - is addressed to its reader and withholds THAT reader's
 * span, so a push to Alice's NEW device carries Alice's whole past and goes to that device alone.
 */
describe('every answer withholds the span before ITS READER arrived', () => {
  const T_ALICE = 1_600_000_000_000;
  /** After DURING (T_OUT + 50 s), before AT_READD (T_BACK). */
  const T_CAROL = 1_700_000_160_000;
  const CAROL_DEVICE = 'user-c2:device-c';
  const ALICE_NEW_DEVICE = 'user-a:device-new';

  function lateJoinerGroup() {
    const mlsService = createMlsServiceStub();
    vi.mocked(mlsService.getGroupExclusions).mockResolvedValue(new Map());
    vi.mocked(mlsService.getGroupWithheld).mockResolvedValue(
      new Map([
        ['user-a', [{ from: 0, until: T_ALICE }]],
        ['user-c2', [{ from: 0, until: T_CAROL }]],
      ])
    );
    return mlsService;
  }

  beforeEach(() => localStorage.clear());
  afterEach(() => localStorage.clear());

  it('a newcomer is pushed the state alone, addressed to it - no message, from before its arrival or after', async () => {
    const mlsService = lateJoinerGroup();

    await sendFullHistoryBundle(GROUP, {
      storage: storageWith(STORE),
      deviceKeyB64: 'k',
      mlsService,
      log: vi.fn(),
      to: CAROL_DEVICE,
    });

    expect(await sentIds(mlsService)).toEqual([]);
    expect(deliveries(mlsService)[0].recipients).toEqual([CAROL_DEVICE]);
    expect(sentPayloads(mlsService)[0]).toMatchObject({ join: true, last: true });
  });

  it("a founding member's NEW device restores everything, ADDRESSED - the newcomer never receives it", async () => {
    const mlsService = lateJoinerGroup();

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: ALICE_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    expect(await sentIds(mlsService)).toEqual(STORE.map((m) => m.id));
    expect(deliveries(mlsService).every((d) => d.recipients?.[0] === ALICE_NEW_DEVICE)).toBe(true);
  });

  it("an answer to the newcomer's REQUEST withholds their span - it is no longer only the push", async () => {
    const mlsService = lateJoinerGroup();

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: CAROL_DEVICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    expect(await sentIds(mlsService)).toEqual(['at-readd', 'after']);
    expect(deliveries(mlsService)[0].recipients).toEqual([CAROL_DEVICE]);
  });

  it('a reader the server does not name is filtered on a SUPERSET - the union and every window it named', async () => {
    // `?for=` is answered only for a person with a device added since we arrived; a reader it does not
    // name arrived before us, so our own span covers theirs.
    const mlsService = lateJoinerGroup();

    await sendHistoryBundleForIds(
      GROUP,
      STORE.map((m) => m.id),
      { storage: storageWith(STORE), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: 'user-x:device-x', since: 0, requestId: ASK, seal: SEAL() }
    );

    expect(await sentIds(mlsService)).toEqual(['at-readd', 'after']);
  });

  it('a server that counts neither the reader nor us is answered nothing - an empty set is no window', async () => {
    const mlsService = lateJoinerGroup();
    vi.mocked(mlsService.getGroupWithheld).mockResolvedValue(new Map());
    const log = vi.fn();

    await sendFullHistoryBundle(GROUP, {
      storage: storageWith(STORE),
      deviceKeyB64: 'k',
      mlsService,
      log,
      to: 'user-x:device-x',
    });

    expect(await sentIds(mlsService)).toEqual([]);
    expect(log).toHaveBeenCalledWith(expect.stringContaining('counts neither'));
  });

  it('a server that predates addressed answers AND `withheld` gets a broadcast push with no message, and is accused once per session', async () => {
    const mlsService = lateJoinerGroup();
    vi.mocked(mlsService.getAddressedAnswersSupported).mockResolvedValue(false);
    vi.mocked(mlsService.getGroupExclusions).mockResolvedValue(
      new Map([[BOB, [{ from: T_OUT, until: T_BACK }]]])
    );
    vi.mocked(mlsService.getGroupWithheld).mockRejectedValue(new WithheldUnsupportedError(GROUP));
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    const push = (to: string) =>
      sendFullHistoryBundle(GROUP, {
        storage: storageWith(STORE),
        deviceKeyB64: 'k',
        mlsService,
        log: vi.fn(),
        to,
      });

    await push(ALICE_NEW_DEVICE);
    await push(CAROL_DEVICE);

    // The state alone, for a new device and for a newcomer alike, broadcast: no message rides it.
    expect(await sentIds(mlsService)).toEqual([]);
    expect(deliveries(mlsService).every((d) => d.recipients === undefined)).toBe(true);
    // The addressing accusation was already made by the first legacy answer of this module's
    // session (above), so these two pushes add none.
    expect(
      error.mock.calls.filter(([l]) => String(l).includes('predates addressed history answers'))
    ).toHaveLength(0);
    error.mockRestore();
  });

  it('an unreadable withheld set carries no message to the invitee', async () => {
    const mlsService = lateJoinerGroup();
    vi.mocked(mlsService.getGroupWithheld).mockRejectedValue(new Error('503'));
    const log = vi.fn();

    await sendFullHistoryBundle(GROUP, {
      storage: storageWith(STORE),
      deviceKeyB64: 'k',
      mlsService,
      log,
      to: CAROL_DEVICE,
    });

    expect(await sentIds(mlsService)).toEqual([]);
    // One line for the failed read, not one per field.
    const lines = log.mock.calls.map(([l]) => String(l)).filter((l) => l.includes('Cannot read'));
    expect(lines).toHaveLength(1);
  });
});

describe('a long answer reads the windows again for every chunk', () => {
  it('a member re-added mid-answer is withheld from the chunks sealed after it', async () => {
    const mlsService = createMlsServiceStub();
    // Bob had no window when the answer began; his removal-and-re-add lands between the two chunks.
    vi.mocked(mlsService.getGroupWithheld)
      .mockResolvedValueOnce(new Map([[BOB, []]]))
      .mockResolvedValue(new Map([[BOB, [{ from: T_OUT, until: T_BACK }]]]));

    const held = [BEFORE, AT_REMOVAL, DURING, AFTER];
    await sendHistoryBundleForIds(
      GROUP,
      held.map((m) => m.id),
      { storage: storageWith(held), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: BOB_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL(), chunkSize: 2 }
    );

    // Read once per chunk - a single read at the start would have sent `during` in chunk two.
    expect(mlsService.getGroupWithheld).toHaveBeenCalledTimes(2);
    expect(await sentIds(mlsService)).toEqual(['before', 'at-removal', 'after']);
    // Only the chunk that closes the answer says so.
    expect(sentPayloads(mlsService).map((p) => p.last === true)).toEqual([false, true]);
  });
});

describe('a history bundle chunk has a byte cap, not only a message count', () => {
  /** A message whose serialized form is about `bytes` long (the body dominates). */
  const sized = (id: string, bytes: number): StoredMessage =>
    ({ ...msg(id, T_OUT - 1_000), content: 'x'.repeat(bytes) }) as StoredMessage;
  const ids = (m: StoredMessage[], ranges: Array<[number, number]>) =>
    ranges.map(([a, b]) => m.slice(a, b).map((x) => x.id));

  it('cuts by bytes before the count is reached, and covers the selection with no gap or overlap', () => {
    const m = Array.from({ length: 10 }, (_, i) => sized(`m${i}`, 400));

    const ranges = bundleChunkRanges(m, 200, 1700);

    // About 520 serialized bytes each: three fit in 1700, the fourth would cross it.
    expect(ids(m, ranges)).toEqual([
      ['m0', 'm1', 'm2'],
      ['m3', 'm4', 'm5'],
      ['m6', 'm7', 'm8'],
      ['m9'],
    ]);
  });

  it('still cuts by count when the bytes are small', () => {
    const m = Array.from({ length: 5 }, (_, i) => sized(`m${i}`, 10));

    expect(ids(m, bundleChunkRanges(m, 2, HISTORY_BUNDLE_CHUNK_MAX_BYTES))).toEqual([
      ['m0', 'm1'],
      ['m2', 'm3'],
      ['m4'],
    ]);
  });

  it('sends a message larger than the whole cap alone, never dropped', () => {
    const m = [sized('a', 10), sized('huge', 5_000), sized('b', 10)];

    expect(ids(m, bundleChunkRanges(m, 200, 1000))).toEqual([['a'], ['huge'], ['b']]);
  });

  it('answers an empty selection with no chunk', () => {
    expect(bundleChunkRanges([], 200)).toEqual([]);
  });

  it('measures UTF-8 bytes, not characters', () => {
    const m = [
      { ...msg('a', T_OUT - 1), content: 'é'.repeat(300) },
      { ...msg('b', T_OUT - 1), content: 'é'.repeat(300) },
    ] as StoredMessage[];

    // 300 characters but 600 bytes each: 1000 characters-worth would hold both, 1000 bytes cannot.
    expect(ids(m, bundleChunkRanges(m, 200, 1000))).toEqual([['a'], ['b']]);
  });

  it('is what a real answer follows: the chunks sent are the byte-capped ones, the last one flagged', async () => {
    const mlsService = createMlsServiceStub();
    // Eight messages of about 300 kB: three fit in a MiB, so three chunks, never one of 200.
    const held = Array.from({ length: 8 }, (_, i) => sized(`m${i}`, 300 * 1024));

    await sendHistoryBundleForIds(
      GROUP,
      held.map((m) => m.id),
      { storage: storageWith(held), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: BOB_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL() }
    );

    const calls = vi.mocked(mlsService.sendMessage).mock.calls;
    expect(calls).toHaveLength(3);
    expect(sentPayloads(mlsService).map((p) => p.last === true)).toEqual([false, false, true]);
    expect(await sentIds(mlsService)).toEqual(held.map((m) => m.id));
  });
});

describe('an answer whose final range is withheld whole still closes the ask', () => {
  it('sends an empty last frame, so the asker is not left waiting', async () => {
    const mlsService = createMlsServiceStub();
    vi.mocked(mlsService.getGroupWithheld).mockResolvedValue(
      new Map([[BOB, [{ from: T_OUT, until: null }]]])
    );
    const during2 = msg('during-2', T_OUT + 60_000);
    // Two chunks of two: the first is readable, the second lies wholly inside Bob's window.
    const held = [msg('before-0', T_OUT - 500), BEFORE, DURING, during2];

    await sendHistoryBundleForIds(
      GROUP,
      held.map((m) => m.id),
      { storage: storageWith(held), deviceKeyB64: 'k', mlsService, log: vi.fn() },
      { to: BOB_NEW_DEVICE, since: 0, requestId: ASK, seal: SEAL(), chunkSize: 2 }
    );

    expect(await sentIds(mlsService)).toEqual(['before-0', 'before']);
    // The frame with the messages said `last: false` (it could not know); the closing one ends it.
    expect(sentPayloads(mlsService).map((p) => p.last === true)).toEqual([false, true]);
  });
});

describe('quotePreviewEntitled - the quote decision itself', () => {
  const deps = (exclusions: Promise<Map<string, { from: number; until: number | null }[]>>) => {
    const mlsService = createMlsServiceStub();
    vi.mocked(mlsService.getGroupExclusions).mockReturnValue(exclusions);
    return { mlsService, log: vi.fn() };
  };
  const bob = () => Promise.resolve(new Map([[BOB, [{ from: T_OUT, until: T_BACK }]]]));

  it('false for a quote from inside any member window, true outside it', async () => {
    expect(await quotePreviewEntitled(GROUP, DURING, deps(bob()))).toBe(false);
    expect(await quotePreviewEntitled(GROUP, BEFORE, deps(bob()))).toBe(true);
    expect(await quotePreviewEntitled(GROUP, AFTER, deps(bob()))).toBe(true);
  });

  it('true when nobody was ever out - even for a message this device does not hold', async () => {
    expect(await quotePreviewEntitled(GROUP, null, deps(Promise.resolve(new Map())))).toBe(true);
  });

  it('false for a message this device does not hold while a window exists - it cannot be placed', async () => {
    expect(await quotePreviewEntitled(GROUP, null, deps(bob()))).toBe(false);
  });

  it('THROWS when the windows cannot be read - a failure is never a decision to blank', async () => {
    await expect(
      quotePreviewEntitled(GROUP, BEFORE, deps(Promise.reject(new Error('503'))))
    ).rejects.toThrow('503');
  });
});

describe('a removal opens its window on the server BEFORE the commit removes the leaf', () => {
  it('records the removal first, then commits', async () => {
    const mlsService = createMlsServiceStub();
    const order: string[] = [];
    // Bob holds a leaf, so the removal owes a commit.
    vi.mocked(mlsService.getGroupMemberIdentities).mockResolvedValue([`${BOB}:d1`]);
    vi.mocked(mlsService.removeMemberFromServer).mockImplementation(async () => {
      order.push('server');
    });
    vi.mocked(mlsService.removeMember).mockImplementation(async () => {
      order.push('commit');
    });

    await removeMemberAndBroadcast({
      mlsService,
      groupId: GROUP,
      memberId: BOB,
      userId: 'user-a',
      deviceKeyB64: 'k',
      ownNotice: { contactName: GROUP, addMessageToChat: vi.fn(async () => {}) },
    });

    expect(order).toEqual(['server', 'commit']);
  });

  it('commits nothing when the server did not record the removal - no window would exist', async () => {
    const mlsService = createMlsServiceStub();
    vi.mocked(mlsService.removeMemberFromServer).mockRejectedValue(new Error('503'));
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});

    await expect(
      removeMemberAndBroadcast({
        mlsService,
        groupId: GROUP,
        memberId: BOB,
        userId: 'user-a',
        deviceKeyB64: 'k',
        ownNotice: { contactName: GROUP, addMessageToChat: vi.fn(async () => {}) },
      })
    ).rejects.toThrow('503');

    expect(mlsService.removeMember).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('[REMOVE_MEMBER]'));
    warn.mockRestore();
  });
});

describe('historyEntitlement - the placement rules', () => {
  it('a window includes its start and excludes its end: the re-add instant belongs to a member', () => {
    const w = [{ from: 10, until: 20 }];
    expect(isInsideExclusion(9, w)).toBe(false);
    expect(isInsideExclusion(10, w)).toBe(true);
    expect(isInsideExclusion(19, w)).toBe(true);
    expect(isInsideExclusion(20, w)).toBe(false);
  });

  it('an open window (still out) covers everything after its start', () => {
    expect(isInsideExclusion(1e15, [{ from: 10, until: null }])).toBe(true);
  });

  it('the server answer is parsed strictly - an unreadable window is a refusal, never "nobody was out"', () => {
    const parsed = parseGroupExclusions({ 'User-B': [{ from: 1, until: null }] });
    expect(parsed.get('user-b')).toEqual([{ from: 1, until: null }]);
    expect(() => parseGroupExclusions({ 'user-b': [{ from: 'x', until: null }] })).toThrow(
      MalformedExclusionsError
    );
    expect(() => parseGroupExclusions(null)).toThrow(MalformedExclusionsError);
  });

  it('the server time is the only clock read - the sender timestamp never places a message', () => {
    expect(messageServerTime({ serverTimestamp: 42 })).toBe(42);
    expect(messageServerTime({})).toBeNull();
    expect(messageServerTime({ serverTimestamp: 0 })).toBeNull();
  });

  // THE CREATOR (2026-10-22): the server no longer gives the person who arrived WITH the group a
  // before-arrival span, so their windows are empty, and an undated message from the group's first
  // hour - inside the margin of the old `[0, creation)` edge - is KEPT. GRP-7 saw it dropped.
  const CREATED = 1_700_000_000_000;

  it('an undated message 10 min after creation is kept for a member with no window', () => {
    expect(withholdReason({ timestamp: CREATED + 10 * 60_000 }, [])).toBeNull();
  });

  it("a joiner's undated message from before their arrival is still withheld", () => {
    const joinerArrival = CREATED + 60 * 60_000;
    const joiner = [{ from: 0, until: joinerArrival }];
    expect(withholdReason({ timestamp: joinerArrival - 10 * 60_000 }, joiner)).toBe(
      'undated-near-window'
    );
  });
});
