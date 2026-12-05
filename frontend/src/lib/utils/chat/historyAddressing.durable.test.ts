// @vitest-environment happy-dom
import {
  DURABLE_JOIN_ASKS_LIMIT,
  MAX_ANSWERERS_PER_ASK,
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

  it('an admission its answerers closed is not re-opened by the next page', () => {
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    for (let i = 0; i < MAX_ANSWERERS_PER_ASK; i++) {
      expect(takeAddressedAsk(GROUP, undefined, `bob:phone-${i}`, true).taken).toBeDefined();
    }
    restartPage();

    expect(takeAddressedAsk(GROUP, undefined, 'bob:phone-9', true).refused).toBe('no-open-ask');
    expect(JSON.parse(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT)) ?? '[]')).toEqual(
      []
    );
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

  it('an ask its answerers closed is no longer one this device made - a further answer accuses', () => {
    noteHistoryAsk(
      GROUP,
      'req-00000001',
      { kind: 'digest', since: 0, askedAt: ASKED_AT },
      askSecret()
    );
    expect(takeAddressedAsk(GROUP, 'req-00000001', 'bob:p1', true).taken).toBeDefined();
    expect(takeAddressedAsk(GROUP, 'req-00000001', 'carol:p2', true).taken).toBeDefined();
    restartPage();

    expect(takeAddressedAsk(GROUP, 'req-00000001', 'dave:p3', true).refused).toBe('no-open-ask');
  });

  it('keeps the id only - never the secret that opens the answer', () => {
    const secret = askSecret();
    noteHistoryAsk(GROUP, 'req-00000001', { kind: 'digest', since: 0, askedAt: ASKED_AT }, secret);

    const stored = localStorage.getItem(ACCOUNT_KEY.historyAsksMade(ACCOUNT)) ?? '';
    expect(JSON.parse(stored)).toEqual([`${DEVICE}|${GROUP}|req-00000001`]);
  });

  it('with no session bound (a sign-out), nothing is written or read durably', () => {
    forgetHistoryAsks();
    noteJoinSolicited(GROUP, 'bob', ASKED_AT);
    forgetHistoryAsks();

    expect(localStorage.getItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT))).toBeNull();
    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
  });

  it('an unreadable record is read as empty, and said at error', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    localStorage.setItem(ACCOUNT_KEY.historyJoinAsks(ACCOUNT), '{not json');

    expect(takeAddressedAsk(GROUP, undefined, INVITER_DEVICE, true).refused).toBe('no-open-ask');
    expect(error.mock.calls.join(' ')).toContain('durable ask record unreadable');
    error.mockRestore();
  });
});
