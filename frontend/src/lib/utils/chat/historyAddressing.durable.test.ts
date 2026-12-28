// @vitest-environment happy-dom
import {
  DURABLE_CLOSED_IDS_LIMIT,
  DURABLE_JOIN_ASKS_LIMIT,
  MAX_OPEN_ASKS_PER_GROUP,
  forgetHistoryAsks,
  noteHistoryAsk,
  noteJoinSolicited,
  startHistoryAskSession,
  takeAddressedAsk,
} from './historyAddressing';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

/**
 * THE SERVER ROUTES AN ANSWER TO THE DEVICE, NOT TO THE PAGE THAT ASKED
 * (docs/wiki/protocols/history-answer-addressing.md, "An answer outlives the page that asked"): a page
 * started between an ask and its answer receives it. The admission is a durable fact, so the next
 * page takes the inviter's push; a keyed ask's id is a durable fact, so its answer is told from a
 * forgery - and neither is a clock.
 */
const ACCOUNT = 'ann';
const DEVICE = 'ann-laptop';
const GROUP = 'g1';
const ASKED_AT = 1_700_000_000_000;
const INVITER_DEVICE = 'bob:bob-phone';
const askSecret = () => crypto.getRandomValues(new Uint8Array(32)).map((b) => b | 1);

/** A new page of the same device: nothing in memory, the same account and device bound. */
const restartPage = (device = DEVICE) => startHistoryAskSession(ACCOUNT, () => device);

describe('historyAddressing - an ask outlives the page that made it', () => {
  beforeEach(() => {
    localStorage.clear();
    restartPage();
  });
  afterEach(() => forgetHistoryAsks());

  it("a page started after the admission takes the inviter's push - matched by the fact, not refused", () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    restartPage();

    const result = takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true);

    expect(result.taken?.ask).toEqual({ kind: 'join', askedAt: ASKED_AT, inviter: 'bob' });
    expect(result.taken?.keyed).toBe(false);
  });

  it("the restored admission is still the inviter's alone", () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    restartPage();

    expect(takeAddressedAsk(GROUP, undefined, 'mallory:m-phone', true).refused).toBe(
      'not-the-inviter'
    );
  });

  it('an admission another device of the account recorded solicits nothing here', () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    // A device minted on the same account in the same browser was admitted to nothing.
    restartPage('ann-minted');

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
  });

  it('an admission is let go by its first push - no restarted page takes a second one (review of #4454)', () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    // An honest inviter pushes ONCE, from one device.
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).taken).toBeDefined();
    restartPage();

    // The push sets the floor, the read marks and the pins: neither the same device nor another of
    // the inviter's may set them again on a later page.
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
    expect(takeAddressedAsk(GROUP, undefined, 'bob:bob-laptop', true).refused).toBe('no-open-ask');
    expect(JSON.parse(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT)) ?? '[]')).toEqual(
      []
    );
  });

  it("a push's chunk not marked last keeps the admission for the restarted page", () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, false).taken).toBeDefined();
    restartPage();

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).taken).toBeDefined();
  });

  it('an admission is honoured across ONE restart - a push never marked last re-opens nothing more', () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, false).taken).toBeDefined();
    restartPage();
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, false).taken).toBeDefined();
    restartPage();

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, false).refused).toBe('no-open-ask');
  });

  it('the whole chain - not last, restart, last, restart - leaves nothing to take', () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, false).taken).toBeDefined();
    restartPage();
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).taken).toBeDefined();
    restartPage();

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
    expect(takeAddressedAsk(GROUP, undefined, 'bob:bob-laptop', true).refused).toBe('no-open-ask');
  });

  it("a session's end unbinds it: a late write does not restore the wiped records", () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    noteHistoryAsk(
      GROUP,
      'req-00000001',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      askSecret()
    );
    // The session ends (`mlsHolder` lets its client go), then the account's keys are wiped.
    forgetHistoryAsks();
    localStorage.removeItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT));
    localStorage.removeItem(ACCOUNT_KEY.historyAsksMade(ACCOUNT));

    // A frame of the ended session handled late writes nothing back.
    noteJoinSolicited('g2', 'bob', ASKED_AT);
    noteHistoryAsk(
      'g2',
      'req-00000002',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      askSecret()
    );
    takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true);

    expect(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT))).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.historyAsksMade(ACCOUNT))).toBeNull();
  });

  it('an admission this page pushed out of its asks is not re-opened by the next page either', () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    for (let i = 0; i < MAX_OPEN_ASKS_PER_GROUP; i++) {
      noteHistoryAsk(
        GROUP,
        `req-${i}-0000`,
        { kind: 'range', since: 0, before: 1, askedAt: 1 },
        askSecret()
      );
    }
    restartPage();

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
  });

  it(`many groups at once - a mint's re-admission - each push is taken after a restart (FIFO of ${DURABLE_JOIN_ASKS_LIMIT})`, () => {
    const groups = Array.from({ length: 40 }, (_, i) => `group-${i}`);
    for (const g of groups) noteJoinSolicited(g, 'bob', ASKED_AT);
    restartPage();

    for (const g of groups) {
      expect(takeAddressedAsk(g, undefined, INVITER_DEVICE, true).taken?.ask.kind).toBe('join');
    }
  });

  it('keeps at most the newest admissions durably - state, never a clock', () => {
    for (let i = 0; i <= DURABLE_JOIN_ASKS_LIMIT; i++) noteJoinSolicited(`group-${i}`, 'bob', i);
    restartPage();

    expect(takeAddressedAsk('group-0', undefined, INVITER_DEVICE, true).refused).toBe(
      'no-open-ask'
    );
    expect(
      takeAddressedAsk(`group-${DURABLE_JOIN_ASKS_LIMIT}`, undefined, INVITER_DEVICE, true).taken
    ).toBeDefined();
  });

  it('an answer to a keyed ask an earlier page made is told apart - its key went with that page', () => {
    noteHistoryAsk(
      GROUP,
      'req-00000001',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      askSecret()
    );
    restartPage();

    expect(takeAddressedAsk(GROUP, 'req-00000001', INVITER_DEVICE, true).refused).toBe(
      'ask-no-longer-held'
    );
    // An id this device never made stays an accusation.
    expect(takeAddressedAsk(GROUP, 'req-99999999', INVITER_DEVICE, true).refused).toBe(
      'no-open-ask'
    );
    // So does the same id in another conversation, or made by another device of the account.
    expect(takeAddressedAsk('g2', 'req-00000001', INVITER_DEVICE, true).refused).toBe(
      'no-open-ask'
    );
    restartPage('ann-minted');
    expect(takeAddressedAsk(GROUP, 'req-00000001', INVITER_DEVICE, true).refused).toBe(
      'no-open-ask'
    );
  });

  it('an ask an answerer finished is told from a forgery - a frame redelivered after a restart (HEAL-REVOKE-5)', () => {
    noteHistoryAsk(
      GROUP,
      'req-00000001',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      askSecret()
    );
    expect(takeAddressedAsk(GROUP, 'req-00000001', 'bob:p1', true).taken).toBeDefined();
    restartPage();

    // The page restarted before the frame's ack left: the server hands the same frame again.
    expect(takeAddressedAsk(GROUP, 'req-00000001', 'bob:p1', true).refused).toBe(
      'ask-already-closed'
    );
    // It still opens nothing, and an id never made stays an accusation.
    expect(takeAddressedAsk(GROUP, 'req-99999999', 'bob:p1', true).refused).toBe('no-open-ask');
    // Another device of the account inherits nothing.
    restartPage('ann-minted');
    expect(takeAddressedAsk(GROUP, 'req-00000001', 'bob:p1', true).refused).toBe('no-open-ask');
  });

  it('closed marks have a bound of their own - they never push an unanswered ask out of its window', () => {
    noteHistoryAsk(
      GROUP,
      'req-open-0000',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      askSecret()
    );
    // MORE THAN THE OLD COMBINED WINDOW (512): were closed marks still sharing it, the open ask
    // asked first would be the oldest entry and pushed out.
    const CLOSED = 600;
    for (let i = 0; i < CLOSED; i++) {
      const id = `req-closed-${i}-0000`;
      noteHistoryAsk(
        'g-' + (i % 7),
        id,
        { kind: 'digest', since: 0, askedAt: ASKED_AT },
        askSecret()
      );
      takeAddressedAsk('g-' + (i % 7), id, 'bob:p1', true);
    }
    restartPage();

    // The unanswered ask survives 600 closed ones, and the oldest closed marks are the ones let go.
    expect(takeAddressedAsk(GROUP, 'req-open-0000', 'bob:p1', true).refused).toBe(
      'ask-no-longer-held'
    );
    expect(takeAddressedAsk('g-0', 'req-closed-0-0000', 'bob:p1', true).refused).toBe(
      'no-open-ask'
    );
    const last = CLOSED - 1;
    expect(
      takeAddressedAsk('g-' + (last % 7), `req-closed-${last}-0000`, 'bob:p1', true).refused
    ).toBe('ask-already-closed');
  });

  it('closed marks are trimmed by CLOSURE order - the most recently closed are kept', () => {
    const total = DURABLE_CLOSED_IDS_LIMIT + 2;
    for (let i = 0; i < total; i++) {
      noteHistoryAsk(
        `gc-${i}`,
        `req-c${i}-00000`,
        { kind: 'digest', since: 0, askedAt: ASKED_AT },
        askSecret()
      );
    }
    // Closed in REVERSE of the order they were asked: the first asked is the last closed.
    for (let i = total - 1; i >= 0; i--)
      takeAddressedAsk(`gc-${i}`, `req-c${i}-00000`, 'bob:p1', true);
    restartPage();

    expect(takeAddressedAsk('gc-0', 'req-c0-00000', 'bob:p1', true).refused).toBe(
      'ask-already-closed'
    );
    expect(
      takeAddressedAsk(`gc-${total - 1}`, `req-c${total - 1}-00000`, 'bob:p1', true).refused
    ).toBe('no-open-ask');
  });

  it('an ask THIS page pushed out stays an accusation here - only a later page excuses it', () => {
    noteHistoryAsk(
      GROUP,
      'req-old-00000',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      askSecret()
    );
    for (let i = 0; i < MAX_OPEN_ASKS_PER_GROUP; i++) {
      noteHistoryAsk(
        GROUP,
        `req-${i}-0000`,
        { kind: 'range', since: 0, before: 1, askedAt: 1 },
        askSecret()
      );
    }

    expect(takeAddressedAsk(GROUP, 'req-old-00000', 'bob:p1', true).refused).toBe('no-open-ask');
    restartPage();
    expect(takeAddressedAsk(GROUP, 'req-old-00000', 'bob:p1', true).refused).toBe(
      'ask-no-longer-held'
    );
  });

  it("re-opening an admission pushes none of the restarted page's own asks out", () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    restartPage();
    for (let i = 0; i < MAX_OPEN_ASKS_PER_GROUP; i++) {
      noteHistoryAsk(
        GROUP,
        `req-${i}-0000`,
        { kind: 'range', since: 0, before: 1, askedAt: 1 },
        askSecret()
      );
    }

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, false).taken).toBeDefined();
    expect(takeAddressedAsk(GROUP, 'req-0-0000', 'bob:p1', false).taken).toBeDefined();
  });

  it('keeps the id only - never the secret that opens the answer', () => {
    const secret = askSecret();
    noteHistoryAsk(GROUP, 'req-00000001', { kind: 'digest', since: 0, askedAt: ASKED_AT }, secret);

    const stored = localStorage.getItem(ACCOUNT_KEY.historyAsksMade(ACCOUNT)) ?? '';
    expect(JSON.parse(stored)).toEqual([
      { page: expect.any(String), device: DEVICE, group: GROUP, id: 'req-00000001' },
    ]);
  });

  it('with no session bound, nothing is written or read durably', () => {
    forgetHistoryAsks();
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    forgetHistoryAsks();

    expect(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT))).toBeNull();
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
  });

  it('an unreadable record is read as empty, and said at error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT), '{not json');
    restartPage();

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
    expect(error.mock.calls.join(' ')).toContain('durable ask record unreadable');
    error.mockRestore();
  });
});
