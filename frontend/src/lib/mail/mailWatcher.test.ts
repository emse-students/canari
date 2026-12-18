// @vitest-environment happy-dom
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  FakeStream,
  FakeZimbra,
  zimbraBody,
  zimbraFault,
  type FakeZimbraAnswer,
} from '../../test/mailFakes';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { Log } from '$lib/utils/Log';
import { classifyMailFailure, MailError } from './mailErrors';
import { eraseMailLocalData } from './mailLocalData';
import { MailSession } from './mailSession';
import { readMailWatchCursor, webCursorStore, type MailCursorStore } from './mailWatchCursor';
import { pageShownNotices, type MailShownStore, type ShownMailNotices } from './mailShownNotices';
import { mailShownRead } from './mailShownRules';
import {
  DELTA_PAGE_SIZE,
  EMPTY_WAIT_CAP_MS,
  MailWatcher,
  HOP_IDLE_FLOOR_S,
  NORMAL_CYCLE_MIN_BLOCK_MS,
  WAIT_OVERSHOOT_S,
  WAIT_TIMEOUT_SECONDS,
  emptyWaitDelayMs,
  readNewInboxMail,
  retryDelayFor,
  retryDelayMs,
  type MailCall,
  type NewMail,
} from './mailWatcher';
import { refusalBackoffMs } from './relayRefusalGate';
import { ZimbraSoapClient } from './soapClient';
import { MailTransportError } from './transport';

/**
 * The new-mail watcher over a fake Partage (lot 4), in the shapes MEASURED on Partage 2026-11-28:
 * `CreateWaitSetResponse {waitSet, defTypes, seq: "0"}`, a change answered `{a: [{id, changeid}],
 * waitSet, seq}` with a string `seq` that moves at every wake, and a mail sent waking the wait TWICE
 * (its Sent copy first: an empty inbox delta). A change is one notification per new unread message,
 * never twice - not across a wake, not across a restart (the cursor) - nothing for a change that only
 * reads, flags, moves or sends, the wait set created before the inbox is read, and the D8 erasure
 * takes the cursor.
 */

const KEY = btoa(String.fromCharCode(...new Uint8Array(32).fill(5)));
const ADDRESS = 'ada@etu.emse.fr';
const USER = 'u1';

interface Item {
  id: number | string;
  unread: boolean;
  /** The start of the body, as a list read carries it. */
  fragment?: string;
  /** A folder other than the inbox (2) is not listed by the inbox search. */
  folder?: string;
}

const num = (i: Item) => Number(String(i.id).split(':').pop());

/** A fake mailbox: the inbox, the wait sets, and a wait the test releases. */
class Box {
  items: Item[] = [];
  waitSets = new Set<string>();
  created = 0;
  seq = 0;
  /** When set, a new wait set's FIRST wait is answered `canceled`. */
  cancelFirstWait = false;
  /** When set, every wait answers AT ONCE, empty, on the same seq (a `block="1"` not honoured). */
  neverBlock = false;
  /** With {@link neverBlock}: the next wait answers a change instead (once). */
  changeOnNextWait = false;
  /** When set, the recheck's `item:` query is refused (`mail.QUERY_PARSE_ERROR`). */
  refuseItemQuery = false;
  private firstWaitOf = new Set<string>();
  private held: ((answer: FakeZimbraAnswer) => void) | null = null;

  get waiting(): boolean {
    return this.held !== null;
  }

  /** The mailbox changes: the wait answers with the account listed, as Partage does. */
  change(): void {
    const release = this.held;
    expect(release, 'a wait is held').not.toBeNull();
    this.held = null;
    this.seq++;
    release!(
      zimbraBody({
        WaitSetResponse: {
          waitSet: 'ws',
          seq: String(this.seq),
          a: [{ id: 'acc', changeid: String(100 + this.seq) }],
        },
      })
    );
  }

  /** The wait times out with no change. */
  idle(): void {
    const release = this.held;
    this.held = null;
    release!(zimbraBody({ WaitSetResponse: { waitSet: 'ws', seq: String(this.seq) } }));
  }

  answer = (r: FakeZimbra['requests'][number]): FakeZimbraAnswer | Promise<FakeZimbraAnswer> => {
    const name = r.soap?.name;
    const el = r.soap?.element ?? {};
    switch (name) {
      case 'AuthRequest':
        return zimbraBody({ AuthResponse: { authToken: [{ _content: 'tok' }] } });
      case 'GetInfoRequest':
        return zimbraBody({ GetInfoResponse: { name: ADDRESS } });
      case 'CreateWaitSetRequest': {
        const id = `ws${++this.created}`;
        this.waitSets.add(id);
        this.firstWaitOf.add(id);
        return zimbraBody({ CreateWaitSetResponse: { waitSet: id, defTypes: 'm', seq: '0' } });
      }
      case 'WaitSetRequest': {
        const ws = String(el.waitSet);
        if (!this.waitSets.has(ws)) return zimbraFault('admin.NO_SUCH_WAITSET');
        const first = this.firstWaitOf.delete(ws);
        if (first && this.cancelFirstWait) {
          this.waitSets.delete(ws);
          return zimbraBody({ WaitSetResponse: { waitSet: ws, seq: '0', canceled: true } });
        }
        if (this.neverBlock) {
          if (this.changeOnNextWait) {
            this.changeOnNextWait = false;
            this.seq++;
            return zimbraBody({
              WaitSetResponse: {
                waitSet: ws,
                seq: String(this.seq),
                a: [{ id: 'acc', changeid: '1' }],
              },
            });
          }
          return zimbraBody({ WaitSetResponse: { waitSet: ws, seq: String(this.seq) } });
        }
        return new Promise((answer) => (this.held = answer));
      }
      case 'DestroyWaitSetRequest':
        this.waitSets.delete(String(el.waitSet));
        return zimbraBody({ DestroyWaitSetResponse: {} });
      case 'SearchRequest': {
        const shownQuery = /^inid:"2" item:\{([\d,]+)\}$/.exec(String(el.query));
        if (shownQuery) {
          // The recheck of the notices shown (the query Android's native watch sends).
          if (this.refuseItemQuery) return zimbraFault('mail.QUERY_PARSE_ERROR');
          const asked = new Set(shownQuery[1].split(',').map(Number));
          const found = this.items.filter((i) => (i.folder ?? '2') === '2' && asked.has(num(i)));
          return zimbraBody({
            SearchResponse: {
              more: false,
              m: found.map((i) => ({
                id: String(i.id),
                cid: `-${num(i)}`,
                l: '2',
                f: i.unread ? 'u' : '',
              })),
            },
          });
        }
        expect(el).toMatchObject({
          query: 'inid:"2"',
          types: 'message',
          sortBy: 'idDesc',
          offset: 0,
        });
        const after = (el.cursor as { id?: string } | undefined)?.id;
        const inbox = this.items
          .filter((i) => (i.folder ?? '2') === '2')
          .sort((a, b) => num(b) - num(a))
          .filter((i) => after === undefined || num(i) < Number(after));
        const page = inbox.slice(0, Number(el.limit));
        return zimbraBody({
          SearchResponse: {
            more: page.length < inbox.length,
            m: page.map((i) => ({
              id: String(i.id),
              cid: `-${num(i)}`,
              l: '2',
              su: `Subject ${num(i)}`,
              ...(i.fragment !== undefined ? { fr: i.fragment } : {}),
              d: num(i) * 1000,
              f: i.unread ? 'u' : '',
              e: [{ t: 'f', a: `s${num(i)}@emse.fr`, p: `Sender ${num(i)}` }],
            })),
          },
        });
      }
      case 'EndSessionRequest':
        return zimbraBody({ EndSessionResponse: {} });
      default:
        return zimbraBody({ [`${name?.replace('Request', 'Response')}`]: {} });
    }
  };
}

async function setup(
  store: MailCursorStore = webCursorStore(localStorage),
  shown?: ShownMailNotices
) {
  const box = new Box();
  const zimbra = new FakeZimbra(box.answer);
  const session = new MailSession(new ZimbraSoapClient(() => zimbra.openStream()), {
    userId: USER,
    deviceKey: () => KEY,
    mailAddress: async () => ADDRESS,
    noSchoolAddress: async () => false,
  });
  await session.signIn(ADDRESS, 'pw', false);
  const notified: NewMail[][] = [];
  const pauses: number[] = [];
  const ended: string[] = [];
  /** How many times the live list was told of a change. */
  const live = { changes: 0, throws: false };
  /** Makes the next `notify` calls reject (a defect: it is documented never to throw). */
  const notifyFails = { count: 0 };
  /** Runs at each pause: a test that ends a failure streak does it HERE, since every fake answers
   *  in a microtask and a loop of failures would otherwise never yield to `vi.waitFor`. */
  const hooks: { onPause: ((count: number) => void) | null } = { onPause: null };
  /** The account's switch, as the controller reads it. */
  const switchOn = { on: true };
  /** The watcher's clock: a test moves it instead of waiting. */
  const clock = { t: 1_000_000 };
  const watcher = (): MailWatcher =>
    new MailWatcher({
      userId: USER,
      session,
      openWaitChannel: () => new ZimbraSoapClient(zimbra.openStream),
      notify: async (fresh) => {
        if (notifyFails.count > 0) {
          notifyFails.count--;
          throw new Error('notify failed');
        }
        // As `postMailNotices` does on iOS: listed BEFORE it is posted.
        await shown?.list({ kind: 'single', ids: fresh.map((m) => Number(m.id)) });
        notified.push(fresh);
      },
      wanted: () => switchOn.on,
      now: () => clock.t,
      pause: async (ms) => {
        pauses.push(ms);
        hooks.onPause?.(pauses.length);
      },
      onRunEnded: (reason) => ended.push(reason),
      onChanged: () => {
        live.changes++;
        if (live.throws) throw new Error('handler failed');
      },
      store,
      shown,
    });
  const call: MailCall = (body) => session.call(body);
  return {
    box,
    zimbra,
    session,
    watcher,
    notified,
    pauses,
    ended,
    call,
    store,
    hooks,
    clock,
    switchOn,
    live,
    notifyFails,
  };
}

const ids = (batches: NewMail[][]) => batches.map((b) => b.map((m) => m.id));
const cursorOf = () => readMailWatchCursor(USER, ADDRESS, webCursorStore(localStorage));

beforeEach(() => localStorage.clear());
afterEach(() => vi.restoreAllMocks());

describe('the new-mail watcher', () => {
  it('creates the wait set BEFORE it reads the inbox, then waits - so no change falls in a gap', async () => {
    const { box, zimbra, watcher } = await setup();
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    const names = zimbra.soapNames.filter((n) => n !== 'AuthRequest' && n !== 'GetInfoRequest');
    expect(names).toEqual(['CreateWaitSetRequest', 'SearchRequest', 'WaitSetRequest']);
    const wait = zimbra.requests.find((r) => r.soap?.name === 'WaitSetRequest')!;
    expect(wait.soap!.element).toMatchObject({
      waitSet: 'ws1',
      seq: '0',
      block: 1,
      timeout: WAIT_TIMEOUT_SECONDS,
    });
    await w.stop('test');
  });

  it('takes a baseline on its first run: mail already there is not news', async () => {
    const { box, watcher, notified } = await setup();
    box.items = [
      { id: 10, unread: true },
      { id: 11, unread: true },
    ];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(notified).toEqual([]);
    expect(await cursorOf()).toEqual({ account: ADDRESS, highest: 11 });
    await w.stop('test');
  });

  it('one notification per new unread message, never twice across wakes, the next wait from the new seq', async () => {
    const { box, zimbra, watcher, notified } = await setup();
    box.items = [{ id: 10, unread: false }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items.push({ id: 11, unread: true }, { id: 12, unread: true });
    box.change();
    await vi.waitFor(() => expect(ids(notified)).toEqual([['12', '11']]));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    const waits = zimbra.requests.filter((r) => r.soap?.name === 'WaitSetRequest');
    expect(waits.at(-1)!.soap!.element).toMatchObject({ seq: '1' });
    box.change();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.idle();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(ids(notified)).toEqual([['12', '11']]);
    const first = notified[0][0];
    expect(first).toMatchObject({ conversationId: '-12', subject: 'Subject 12' });
    expect(first.from).toEqual({ address: 's12@emse.fr', name: 'Sender 12' });
    await w.stop('test');
  });

  it('a reaction is not notified, the cursor still moves past it, and the next mail is', async () => {
    const { box, watcher, notified } = await setup();
    box.items = [{ id: 10, unread: false }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items.push(
      { id: 11, unread: true, fragment: '\u{1F44D} Ana Martin reacted to your message:' },
      { id: 12, unread: true, fragment: 'Salut, on se voit jeudi ?' }
    );
    box.change();
    await vi.waitFor(() => expect(ids(notified)).toEqual([['12']]));
    expect(await cursorOf()).toEqual({ account: ADDRESS, highest: 12 });
    await w.stop('test');
  });

  it('THE LIVE LIST: a notify that rejects loses neither the change nor the cursor - the retry tells the list once', async () => {
    const { box, watcher, notified, live, notifyFails, pauses } = await setup();
    box.items = [{ id: 10, unread: false }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    notifyFails.count = 1;
    box.items.push({ id: 11, unread: true });
    box.change();
    // The failure is a retried failure (a pause on the ladder), changePending stays set ...
    await vi.waitFor(() => expect(pauses.length).toBeGreaterThan(0));
    // ... and the retry's delta read succeeds, so the list is told exactly once.
    await vi.waitFor(() => expect(live.changes).toBe(1));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    // The cursor was written before the notice: the one that failed is not posted twice.
    expect(ids(notified)).toEqual([]);
    expect(live.changes).toBe(1);
    await w.stop('test');
  });

  it('THE LIVE LIST: a change the wait reports is told once its delta is read, never at the start', async () => {
    const { box, watcher, notified, live } = await setup();
    box.items = [{ id: 10, unread: false }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(live.changes).toBe(0);
    box.items.push({ id: 11, unread: true });
    box.change();
    await vi.waitFor(() => expect(live.changes).toBe(1));
    expect(ids(notified)).toEqual([['11']]);
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    // A change that only flags a mail still refreshes the list (flags, deletions), notifying nothing.
    box.change();
    await vi.waitFor(() => expect(live.changes).toBe(2));
    expect(ids(notified)).toEqual([['11']]);
    await w.stop('test');
  });

  it('THE LIVE LIST WORKS WITH NOTIFICATIONS OFF: the change is told, no delta is read, no cursor is written', async () => {
    const { box, zimbra, watcher, notified, live, switchOn } = await setup();
    switchOn.on = false;
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items.push({ id: 11, unread: true });
    box.change();
    await vi.waitFor(() => expect(live.changes).toBe(1));
    expect(notified).toEqual([]);
    expect(await cursorOf()).toBeNull();
    expect(zimbra.soapNames).not.toContain('SearchRequest');
    await w.stop('test');
  });

  it('a live-list handler that throws never ends the run', async () => {
    const { box, watcher, live, ended } = await setup();
    live.throws = true;
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.change();
    await vi.waitFor(() => expect(live.changes).toBe(1));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.change();
    await vi.waitFor(() => expect(live.changes).toBe(2));
    expect(ended).toEqual([]);
    await w.stop('test');
  });

  it('a mail sent wakes it twice: the Sent copy is an empty delta, QUIET, and the delivery one notice', async () => {
    const { box, watcher, notified } = await setup();
    box.items = [{ id: 10, unread: false }];
    const warn = vi.spyOn(Log, 'w');
    const info = vi.spyOn(Log, 'i');
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    warn.mockClear();
    info.mockClear();
    box.items.push({ id: 11, unread: false, folder: '5' }); // the Sent copy
    box.change();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(notified).toEqual([]);
    expect(warn).not.toHaveBeenCalled();
    expect(info).not.toHaveBeenCalled();
    box.items.push({ id: 12, unread: true }); // the delivery
    box.change();
    await vi.waitFor(() => expect(ids(notified)).toEqual([['12']]));
    expect(warn).not.toHaveBeenCalled();
    await w.stop('test');
  });

  it('never twice across a restart, and what came while it was stopped is notified at start', async () => {
    const { box, watcher, notified } = await setup();
    box.items = [{ id: 10, unread: true }];
    const first = watcher();
    first.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items.push({ id: 11, unread: true });
    box.change();
    await vi.waitFor(() => expect(ids(notified)).toEqual([['11']]));
    await first.stop('the app was closed');

    box.items.push({ id: 12, unread: true });
    const second = watcher();
    second.start();
    await vi.waitFor(() => expect(ids(notified)).toEqual([['11'], ['12']]));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(ids(notified)).toEqual([['11'], ['12']]);
    await second.stop('test');
  });

  it('a change that only reads, flags or moves mail notifies nothing', async () => {
    const { box, watcher, notified } = await setup();
    box.items = [
      { id: 10, unread: true },
      { id: 11, unread: true },
    ];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items[1].unread = false; // read on the webmail
    box.items[0].folder = '300'; // moved out of the inbox
    box.change();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    // A mail that ARRIVED but was read elsewhere before this device looked is not news either, and
    // the cursor still passes it.
    box.items.push({ id: 12, unread: false });
    box.change();
    await vi.waitFor(async () => expect((await cursorOf())?.highest).toBe(12));
    expect(notified).toEqual([]);
    await w.stop('test');
  });

  it('a wait set lapsed AFTER a normal wait is created again at once, nothing notified twice', async () => {
    const { box, watcher, notified, pauses } = await setup();
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items.push({ id: 11, unread: true });
    box.change();
    await vi.waitFor(() => expect(ids(notified)).toEqual([['11']]));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.waitSets.clear();
    box.idle();
    await vi.waitFor(() => expect(box.created).toBe(2));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(ids(notified)).toEqual([['11']]);
    // The idle answer's own short pause (emptyWaitDelayMs), and no rung of the failure ladder.
    expect(pauses).toEqual([2000]);
    await w.stop('test');
  });

  it('the switch turned off while a delta is read posts nothing (review P3-9)', async () => {
    const { box, watcher, notified, switchOn } = await setup();
    box.items = [{ id: 10, unread: false }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items.push({ id: 11, unread: true });
    switchOn.on = false;
    box.change();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(notified).toEqual([]);
    await w.stop('test');
  });

  it('a server that never blocks is bounded to about one wait per 30 s, and a change resets the streak', async () => {
    const { box, zimbra, watcher, pauses, hooks } = await setup();
    const debug = vi.spyOn(Log, 'd');
    box.items = [{ id: 10, unread: false }];
    // A `block="1"` not honoured: every wait answers at once, empty, on the same seq.
    box.neverBlock = true;
    hooks.onPause = (count) => {
      // After seven empty answers in a row, the mailbox changes once, then is empty again.
      if (count === 7) box.changeOnNextWait = true;
      // Every fake answers in a microtask: blocking again is what lets the test take its reading.
      if (count === 10) box.neverBlock = false;
    };
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    await w.stop('test');
    expect(pauses).toHaveLength(10);
    expect(pauses.slice(0, 7)).toEqual([2000, 4000, 8000, 16000, 30000, 30000, 30000]);
    // The change (an `a`, a new seq) resets the streak: the next empty answer pauses 2 s again.
    expect(pauses.slice(7, 9)).toEqual([2000, 4000]);
    expect(pauses.every((ms) => ms <= EMPTY_WAIT_CAP_MS)).toBe(true);
    const waits = zimbra.soapNames.filter((n) => n === 'WaitSetRequest').length;
    expect(waits).toBeLessThanOrEqual(pauses.length + 2);
    // Said once per streak at the cap, never per answer.
    const capped = debug.mock.calls.filter((c) => String(c[1]).includes('empty waits in a row'));
    expect(capped).toHaveLength(1);
    expect(emptyWaitDelayMs(1)).toBe(2000);
    expect(emptyWaitDelayMs(50)).toBe(EMPTY_WAIT_CAP_MS);
  });

  it('a wait set cancelled BEFORE any wait blocked is a failure of the ladder, never a free loop', async () => {
    const { box, watcher, pauses, hooks } = await setup();
    box.cancelFirstWait = true;
    hooks.onPause = (count) => {
      if (count === 2) box.cancelFirstWait = false;
    };
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(pauses).toEqual([retryDelayMs(1), retryDelayMs(2)]);
    await w.stop('test');
  });

  it('a transport failure is retried after a rate-bounded pause, the inbox read again', async () => {
    const { box, zimbra, watcher, pauses } = await setup();
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    // The connection drops in the middle of the wait.
    zimbra.streams[zimbra.streams.length - 1].finish({ kind: 'peer_closed' });
    await vi.waitFor(() => expect(pauses).toEqual([retryDelayMs(1)]));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(zimbra.soapNames.filter((n) => n === 'SearchRequest')).toHaveLength(2);
    await w.stop('test');
  });

  it('a wait cut by someone else (closed_by_us, signal live) reopens and never ends the run', async () => {
    const { box, zimbra, watcher, pauses, ended } = await setup();
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    // A Retry press restarted the connection under the watch: our own end kind, a live signal.
    zimbra.streams[zimbra.streams.length - 1].finish({ kind: 'closed_by_us' });
    await vi.waitFor(() => expect(pauses).toEqual([retryDelayMs(1)]));
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    expect(w.active).toBe(true);
    expect(ended).toEqual([]);
    await w.stop('test');
    // With the signal aborted, the same end is the run's own stop.
    expect(w.active).toBe(false);
  });

  it('the delta is read over the run own connection, so a stop ends it too', async () => {
    const { box, zimbra, watcher } = await setup();
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    const carrying = (name: string) =>
      zimbra.streams.filter((s) => s.written.some((raw) => raw.includes(name)));
    const [run] = carrying('WaitSetRequest');
    // The delta and the wait ride ONE stream, the run's own: never the session's (the sign-in's).
    expect(carrying('SearchRequest')).toEqual([run]);
    expect(run).not.toBe(zimbra.streams[0]);
    await w.stop('test');
    expect(run.ended).toBe(true);
  });

  it('a relay cap (4006) on a reconnect waits the relay back-off, never the next 2 s rung', async () => {
    const { box, zimbra, watcher, pauses, hooks } = await setup();
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    zimbra.refuseOpen = new MailTransportError('refused', 'the relay refused this account', 'cap');
    hooks.onPause = (count) => {
      if (count === 2) void w.stop('test');
    };
    zimbra.streams[zimbra.streams.length - 1].finish({ kind: 'peer_closed' });
    await vi.waitFor(() => expect(w.active).toBe(false));
    expect(pauses).toEqual([retryDelayMs(1), refusalBackoffMs('cap', 2)]);
  });

  it('a relay refusal of the account (4005) ends the run: no reopen would change it', async () => {
    const { box, zimbra, watcher, pauses, ended } = await setup();
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    zimbra.refuseOpen = new MailTransportError(
      'refused',
      'the relay refused this account',
      'not_eligible'
    );
    zimbra.streams[zimbra.streams.length - 1].finish({ kind: 'peer_closed' });
    await vi.waitFor(() => expect(w.active).toBe(false));
    expect(pauses).toEqual([retryDelayMs(1)]);
    expect(ended).toHaveLength(1);
  });

  it('stop ends a wait in flight and releases the wait set over a spare connection', async () => {
    const { box, watcher, ended } = await setup();
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    await w.stop('the switch was turned off');
    expect(w.active).toBe(false);
    expect(box.waitSets.size).toBe(0);
    expect(ended).toEqual([]);
  });

  it('a signed-out mailbox ends the run, and the run says so', async () => {
    const { box, session, watcher, ended } = await setup();
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    await session.signOut();
    box.idle();
    await vi.waitFor(() => expect(w.active).toBe(false));
    expect(ended).toEqual(['the mailbox is signed_out']);
  });

  it('checkOnce reads the delta and notifies, without a wait', async () => {
    const { box, zimbra, watcher, notified } = await setup();
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    expect(await w.checkOnce()).toBe('done');
    box.items.push({ id: 11, unread: true });
    expect(await w.checkOnce()).toBe('done');
    expect(ids(notified)).toEqual([['11']]);
    expect(zimbra.soapNames).not.toContain('WaitSetRequest');
  });

  it('checkOnce reads over its OWN connection, which an abort CLOSES: a frozen read never holds the next check', async () => {
    const { box, zimbra, session, notified, store } = await setup();
    box.items = [{ id: 10, unread: true }];
    let fail: (err: unknown) => void = () => undefined;
    const frozen = {
      // A read frozen across a suspension: it answers only when its connection is closed.
      call: vi.fn(
        () =>
          new Promise<Record<string, unknown>>((_resolve, reject) => {
            fail = reject;
          })
      ),
      close: vi.fn(() => fail(new MailError('transport', 'closed by us'))),
    };
    const channels = [frozen, new ZimbraSoapClient(zimbra.openStream)];
    const w = new MailWatcher({
      userId: USER,
      session,
      openWaitChannel: vi.fn(() => channels.shift()!),
      notify: async (fresh) => {
        notified.push(fresh);
      },
      wanted: () => true,
      pause: async () => undefined,
      store,
    });
    const abort = new AbortController();
    const first = w.checkOnce(abort.signal);
    await vi.waitFor(() => expect(frozen.call).toHaveBeenCalled());
    abort.abort();
    expect(frozen.close).toHaveBeenCalled();
    expect(await first).toBe('failed');
    // The next check is not queued behind the abandoned read: it reads, over a connection of its own.
    expect(await w.checkOnce()).toBe('done');
    expect(notified).toEqual([]);
  });

  it('checkOnce aborted before it began opens nothing and reads nothing', async () => {
    const { session, store, notified } = await setup();
    const open = vi.fn();
    const w = new MailWatcher({
      userId: USER,
      session,
      openWaitChannel: open,
      notify: async (fresh) => {
        notified.push(fresh);
      },
      wanted: () => true,
      pause: async () => undefined,
      store,
    });
    const abort = new AbortController();
    abort.abort();
    expect(await w.checkOnce(abort.signal)).toBe('failed');
    expect(open).not.toHaveBeenCalled();
  });

  it('a cursor that cannot be written notifies nothing: the next read announces the mail, once', async () => {
    let refuse = true;
    const memory = webCursorStore(localStorage);
    const flaky: MailCursorStore = {
      read: (u) => memory.read(u),
      write: async (u, raw) => (refuse ? false : memory.write(u, raw)),
      erase: (u) => memory.erase(u),
    };
    const { box, watcher, notified } = await setup(flaky);
    refuse = false;
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    expect(await w.checkOnce()).toBe('done');
    box.items.push({ id: 11, unread: true });
    refuse = true;
    expect(await w.checkOnce()).toBe('done');
    expect(notified).toEqual([]);
    refuse = false;
    expect(await w.checkOnce()).toBe('done');
    expect(await w.checkOnce()).toBe('done');
    expect(ids(notified)).toEqual([['11']]);
  });
});

describe('the notices shown are taken down when their mail is read elsewhere (iOS)', () => {
  function shownList() {
    const state = { raw: null as string | null };
    const store: MailShownStore = {
      read: async () => ({ kind: 'read', raw: state.raw }),
      write: async (_u, raw) => {
        state.raw = raw;
        return true;
      },
    };
    const takenDown: number[][] = [];
    const shown = pageShownNotices(USER, store, async (ids) => {
      takenDown.push([...ids]);
      return true;
    });
    return { state, shown, takenDown };
  }

  it('a mail read in the webmail has its notice taken down at the next wake, one search for the listed ids', async () => {
    const list = shownList();
    const { box, zimbra, watcher, notified } = await setup(undefined, list.shown);
    box.items = [{ id: 10, unread: false }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    box.items.push({ id: 11, unread: true }, { id: 12, unread: true });
    box.change();
    await vi.waitFor(() => expect(ids(notified)).toEqual([['12', '11']]));
    expect(mailShownRead(list.state.raw)).toEqual({ ids: [12, 11], flood: [] });
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    // Read elsewhere: the flag change wakes the wait, the recheck runs before the delta.
    box.items.find((i) => i.id === 11)!.unread = false;
    box.change();
    await vi.waitFor(() => expect(list.takenDown).toEqual([[11]]));
    expect(mailShownRead(list.state.raw)).toEqual({ ids: [12], flood: [] });
    const checks = zimbra.requests.filter((r) =>
      String(r.soap?.element?.query ?? '').includes('item:')
    );
    expect(checks.at(-1)!.soap!.element).toMatchObject({
      query: 'inid:"2" item:{12,11}',
      limit: 2,
    });
    expect(ids(notified)).toEqual([['12', '11']]);
    await w.stop('test');
  });

  it('a background refresh rechecks too: a mail deleted or moved has its notice taken down', async () => {
    const list = shownList();
    const { box, watcher } = await setup(undefined, list.shown);
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    expect(await w.checkOnce()).toBe('done');
    box.items.push({ id: 11, unread: true }, { id: 12, unread: true });
    expect(await w.checkOnce()).toBe('done');
    box.items = box.items.filter((i) => i.id !== 11);
    box.items.find((i) => i.id === 12)!.folder = '5';
    expect(await w.checkOnce()).toBe('done');
    expect(list.takenDown).toEqual([[12, 11]]);
    expect(mailShownRead(list.state.raw)).toEqual({ ids: [], flood: [] });
  });

  it('nothing listed asks nothing, and a refused recheck takes nothing down while the delta goes on', async () => {
    const list = shownList();
    const { box, zimbra, watcher, notified } = await setup(undefined, list.shown);
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    expect(await w.checkOnce()).toBe('done');
    expect(
      zimbra.requests.some((r) => String(r.soap?.element?.query ?? '').includes('item:'))
    ).toBe(false);
    box.items.push({ id: 11, unread: true });
    expect(await w.checkOnce()).toBe('done');
    box.refuseItemQuery = true;
    box.items[1].unread = false;
    box.items.push({ id: 12, unread: true });
    const warn = vi.spyOn(Log, 'w');
    expect(await w.checkOnce()).toBe('done');
    expect(list.takenDown).toEqual([]);
    expect(ids(notified)).toEqual([['11'], ['12']]);
    expect(warn.mock.calls.some((c) => String(c[1]).startsWith('ERROR: recheck'))).toBe(true);
  });
});

describe('the delta', () => {
  it('pages by id (Zimbra cursor, never an offset) until the cursor proves the rest old', async () => {
    const { box, call, store } = await setup();
    box.items = [{ id: 1, unread: true }];
    await readNewInboxMail(call, USER, ADDRESS, store);
    for (let id = 2; id <= 2 + 2 * DELTA_PAGE_SIZE + 9; id++) box.items.push({ id, unread: true });
    const read = await readNewInboxMail(call, USER, ADDRESS, store);
    expect(read.fresh).toHaveLength(2 * DELTA_PAGE_SIZE + 10);
    expect(new Set(read.fresh.map((m) => m.id)).size).toBe(read.fresh.length);
    expect(read.cursor.highest).toBe(2 + 2 * DELTA_PAGE_SIZE + 9);
    expect((await readNewInboxMail(call, USER, ADDRESS, store)).fresh).toEqual([]);
  });

  it('the baseline is the first NUMERIC id: an item of another mailbox shared in does not set it', async () => {
    const { box, call, store } = await setup();
    box.items = [
      { id: 'acc2:99', unread: true },
      { id: 7, unread: true },
    ];
    const read = await readNewInboxMail(call, USER, ADDRESS, store);
    expect(read.cursor.highest).toBe(7);
  });

  it("a cursor of another mailbox is not this one's: a new baseline", async () => {
    const { box, call, store } = await setup();
    box.items = [{ id: 7, unread: true }];
    localStorage.setItem(
      ACCOUNT_KEY.mailWatchCursor(USER),
      JSON.stringify({ v: 1, account: 'other@emse.fr', highest: 2 })
    );
    const read = await readNewInboxMail(call, USER, ADDRESS, store);
    expect(read).toMatchObject({ baseline: true, fresh: [] });
    expect(read.cursor.highest).toBe(7);
  });

  it('a session that moved during the read writes nothing and ends as not signed in', async () => {
    const { box, call, store } = await setup();
    box.items = [{ id: 3, unread: true }];
    await readNewInboxMail(call, USER, ADDRESS, store);
    box.items.push({ id: 4, unread: true });
    const err = await readNewInboxMail(call, USER, ADDRESS, store, () => false).catch((e) => e);
    expect(classifyMailFailure(err).kind).toBe('not_signed_in');
    expect((await cursorOf())?.highest).toBe(3);
  });

  it('the D8 erasure takes the cursor and the switch with the rest of the mail data', async () => {
    localStorage.setItem(
      ACCOUNT_KEY.mailWatchCursor(USER),
      JSON.stringify({ v: 1, account: ADDRESS, highest: 9 })
    );
    localStorage.setItem(ACCOUNT_KEY.mailNotifications(USER), '1');
    eraseMailLocalData(USER);
    expect(await cursorOf()).toBeNull();
    expect(localStorage.getItem(ACCOUNT_KEY.mailNotifications(USER))).toBeNull();
  });
});

describe('a connection closed while it opens (M2)', () => {
  it('is closed the moment it opens, and the call waiting on it fails as closed by us', async () => {
    let open!: (s: FakeStream) => void;
    const stream = new FakeStream();
    const client = new ZimbraSoapClient(() => new Promise((r) => (open = r)));
    const call = client.call({ NoOpRequest: {} });
    client.close();
    open(stream);
    const err = await call.catch((e) => e);
    expect(classifyMailFailure(err)).toMatchObject({ kind: 'transport', code: 'closed' });
    expect(stream.ended).toBe(true);
  });
});

describe('the wait timeout', () => {
  it('the bound chain is ordered: client wait < hop floor < relay idle < Cloudflare < nginx', () => {
    const relay = readFileSync(
      resolve(import.meta.dirname, '../../../../apps/chat-gateway/src/mail_relay.rs'),
      'utf8'
    );
    const secs = (name: string): number => {
      const m = new RegExp(`pub const ${name}: Duration = Duration::from_secs\\((\\d+)\\);`).exec(
        relay
      );
      expect(m, `${name} in mail_relay.rs`).not.toBeNull();
      return Number(m![1]);
    };
    const CLOUDFLARE_S = 100;
    const NGINX_S = 120;
    // The answer ends the wait: asked seconds plus the server's measured overshoot, with margin.
    expect(WAIT_TIMEOUT_SECONDS + WAIT_OVERSHOOT_S + 10).toBeLessThan(HOP_IDLE_FLOOR_S);
    expect(HOP_IDLE_FLOOR_S).toBeLessThan(secs('IDLE_DEADLINE'));
    expect(secs('IDLE_DEADLINE')).toBeLessThan(CLOUDFLARE_S);
    expect(CLOUDFLARE_S).toBeLessThan(NGINX_S);
    // The relay's keep-alive ping lands inside the floor, so a silent wait is never silent.
    expect(secs('KEEPALIVE_PING_INTERVAL') * 2).toBeLessThanOrEqual(HOP_IDLE_FLOOR_S);
  });

  it('a wait cut by the path after blocking is the normal cycle: no rung of the ladder', async () => {
    const { box, zimbra, watcher, pauses, clock } = await setup();
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    // A wait is cut 60 s in, three times over.
    for (let i = 0; i < 3; i++) {
      const before = zimbra.streams.length;
      clock.t += 60_000;
      zimbra.streams[zimbra.streams.length - 1].finish({ kind: 'peer_closed' });
      await vi.waitFor(() =>
        expect(zimbra.soapNames.filter((n) => n === 'SearchRequest')).toHaveLength(i + 2)
      );
      expect(before).toBeGreaterThan(0);
    }
    expect(pauses).toEqual([]);
    await w.stop('test');
  });

  it('a transport cut that did not block long still climbs the ladder', async () => {
    const { box, zimbra, watcher, pauses, clock } = await setup();
    box.items = [{ id: 10, unread: true }];
    const w = watcher();
    w.start();
    await vi.waitFor(() => expect(box.waiting).toBe(true));
    clock.t += NORMAL_CYCLE_MIN_BLOCK_MS - 1;
    zimbra.streams[zimbra.streams.length - 1].finish({ kind: 'peer_closed' });
    await vi.waitFor(() => expect(pauses).toEqual([retryDelayMs(1)]));
    await w.stop('test');
  });

  it('the retry pause doubles from 2 s and stops growing at 5 min', () => {
    expect([1, 2, 3, 8, 9, 50].map(retryDelayMs)).toEqual([
      2_000, 4_000, 8_000, 256_000, 300_000, 300_000,
    ]);
  });

  it('a relay refusal never takes the ladder first rungs', () => {
    expect([1, 2, 5].map((n) => retryDelayFor('relay_cap', n))).toEqual([60_000, 120_000, 600_000]);
    expect(retryDelayFor('relay_unavailable', 1)).toBe(5_000);
    expect(retryDelayFor('relay_unavailable', 9)).toBe(300_000);
    expect(retryDelayFor('transport', 3)).toBe(retryDelayMs(3));
  });
});

describe('stopping and restarting the watch', () => {
  it('a stop after the stream already ended is ours, logs no warning, and every socket is given back, N times over', async () => {
    const warn = vi.spyOn(Log, 'w').mockImplementation(() => {});
    const { box, zimbra, watcher } = await setup();
    // The run's connection is one whose first write is stuck (the paused IPC off screen): the OS
    // ends the socket meanwhile, then the watch stops, then the write returns (it never reached the
    // server: the connection is gone).
    const original = zimbra.openStream;
    let hold = false;
    let held: { stream: FakeStream; release: () => void } | null = null;
    (zimbra as { openStream: typeof original }).openStream = async () => {
      const stream = (await original()) as FakeStream;
      if (hold) {
        hold = false;
        stream.write = () =>
          new Promise<void>((resolve) => {
            held = { stream, release: resolve };
          });
      }
      return stream;
    };
    const w = watcher();
    for (let round = 0; round < 6; round++) {
      held = null;
      hold = true;
      w.start();
      await vi.waitFor(() => expect(held).not.toBeNull());
      const stuck = held!;
      stuck.stream.finish({ kind: 'peer_closed' });
      const stopping = w.stop('a fact turned false');
      stuck.release();
      await stopping;
      // Only the session's own connection (opened by the sign-in) is still open: the run's
      // connection and the spare that released its wait set are all given back.
      expect(zimbra.streams.filter((s) => !s.ended)).toHaveLength(1);
    }
    expect(box.waiting).toBe(false);
    const httpWarnings = warn.mock.calls.filter(([tag]) => tag === 'MAIL-HTTP');
    expect(httpWarnings).toEqual([]);
  });

  it('gives every socket back on each stop of a live run, N times over', async () => {
    const { box, zimbra, watcher } = await setup();
    const w = watcher();
    for (let round = 0; round < 6; round++) {
      w.start();
      await vi.waitFor(() => expect(box.waiting).toBe(true));
      await w.stop('a fact turned false');
      // Only the session's own connection (opened by the sign-in) is still open: the run's
      // connection and the spare that released its wait set are all closed.
      expect(zimbra.streams.filter((s) => !s.ended)).toHaveLength(1);
    }
  });
});
