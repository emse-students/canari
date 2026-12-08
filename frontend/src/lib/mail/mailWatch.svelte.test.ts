// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/mobile/androidMailWatch', () => ({
  NATIVE_MAIL_EVENT: 'canari:mail-native',
  announceAndroidMailTab: vi.fn(),
  handAndroidMailWatchToNative: vi.fn(),
  armAndroidMailWatch: vi.fn(() => true),
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
  mailTabMode: () => 'on',
  serverMailModeKnown: () => true,
  isVersionVerdictSettled: () => true,
}));
const screen = vi.hoisted(() => ({ on: true }));
vi.mock('$lib/utils/appForeground', () => ({
  onAppScreenChange: () => () => {},
  isAppOnScreen: () => screen.on,
}));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => false,
  isIosTauriRuntime: () => false,
}));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
vi.mock('./mailClient.svelte', () => ({ currentMailClient: () => null }));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailNotify', () => ({ postMailNotices: vi.fn() }));
vi.mock('./soapClient', () => ({ ZimbraSoapClient: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://example.invalid' }));
vi.mock('$lib/services/mailCheckSubscription', () => ({ setMailCheckWanted: vi.fn() }));

import type { MailClient } from './mailClient.svelte';
import type { MailSessionState, PasswordAskReason } from './mailSession';
import { armAndroidMailWatch } from '$lib/mobile/androidMailWatch';
import {
  armNativeCopyIfCurrent,
  backgroundRefresh,
  abortBackgroundRefresh,
  backgroundRefreshWanted,
  CursorEraseOrder,
  eraseCursorOnceStopped,
  askBackgroundRefresh,
  joinBackgroundRefresh,
  mailCheckPushWanted,
  mailTabOnScreen,
  nativeCopyLeftBecause,
  nativeOwnsWatch,
  nativeWatchWanted,
  openWatchChannel,
  pageFactsSettled,
  pauseUntilRetry,
  watchModeOf,
  watcherShouldRun,
} from './mailWatch.svelte';
import {
  forgetMailNotificationsSwitch,
  mailNotificationsWanted,
  setMailNotificationsWanted,
} from './mailWatchSwitch.svelte';
import { connectivity } from '$lib/stores/connectivity.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';
import { platformTransport } from './connect';

/**
 * WHEN THE NEW-MAIL WATCHER RUNS (lot 4): four facts, every one read - the server's switch, the
 * address, the open mailbox and the account's switch, OFF by default. Any of them false stops it.
 */

const client = { userId: 'u1' } as unknown as MailClient;
const facts = (over: Partial<Parameters<typeof watcherShouldRun>[0]> = {}) => ({
  client,
  mailOn: true,
  mailKnown: true,
  versionSettled: true,
  wanted: true,
  liveList: false,
  state: 'ready' as MailSessionState['kind'],
  passwordReason: null as PasswordAskReason | null,
  eligible: true,
  remembered: true,
  signedIn: true,
  loopAllowed: true,
  ...over,
});

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(k: string) {
    return this.items.get(k) ?? null;
  }
  setItem(k: string, v: string) {
    this.items.set(k, v);
  }
  removeItem(k: string) {
    this.items.delete(k);
  }
}

describe('openWatchChannel', () => {
  it("declares the watcher's connection a watcher on the relay, so screens keep their places", () => {
    openWatchChannel();
    expect(platformTransport).toHaveBeenCalledWith('https://example.invalid', {
      purpose: 'watch',
    });
  });
});

describe('watcherShouldRun', () => {
  it('runs only when all four facts agree', () => {
    expect(watcherShouldRun(facts())).toBe(true);
    expect(watcherShouldRun(facts({ client: null }))).toBe(false);
    expect(watcherShouldRun(facts({ mailOn: false }))).toBe(false);
    expect(watcherShouldRun(facts({ wanted: false }))).toBe(false);
    expect(watcherShouldRun(facts({ eligible: false }))).toBe(false);
    // iOS off screen: the system's background check, never the waiting loop (review P3-7).
    expect(watcherShouldRun(facts({ loopAllowed: false }))).toBe(false);
    for (const state of ['signed_out', 'closed', 'needs_password', 'unavailable'] as const)
      expect(watcherShouldRun(facts({ state }))).toBe(false);
  });
});

describe('backgroundRefreshWanted (the iOS flag)', () => {
  it('asked for while wanted, even before the mailbox reopens at launch', () => {
    expect(backgroundRefreshWanted(facts(), null)).toBe(true);
    expect(backgroundRefreshWanted(facts({ state: 'signed_out' }), null)).toBeNull();
  });

  it('cleared only by a fact READ: the switch off, the server off, a mail sign-out, a closed account', () => {
    expect(backgroundRefreshWanted(facts({ wanted: false }), 'ready')).toBe(false);
    expect(backgroundRefreshWanted(facts({ mailOn: false }), 'ready')).toBe(false);
    expect(backgroundRefreshWanted(facts({ state: 'signed_out' }), 'ready')).toBe(false);
    expect(backgroundRefreshWanted(facts({ state: 'closed' }), 'ready')).toBe(false);
    // A check cannot read a mailbox whose remembered password is GONE (review P2-2) - a fact.
    for (const passwordReason of [
      'not_remembered',
      'password_refused',
      'remembered_unopenable',
    ] as const)
      expect(
        backgroundRefreshWanted(facts({ state: 'needs_password', passwordReason }), 'ready')
      ).toBe(false);
    // No Canari account signed in: a read fact, never left as it was.
    expect(backgroundRefreshWanted(facts({ signedIn: false, client: null }), null)).toBe(false);
  });

  it('left alone (null) while a fact is still UNKNOWN: no server answer yet, no client yet', () => {
    expect(backgroundRefreshWanted(facts({ mailKnown: false, mailOn: false }), 'ready')).toBeNull();
    expect(backgroundRefreshWanted(facts({ mailKnown: false }), null)).toBeNull();
    expect(backgroundRefreshWanted(facts({ client: null }), 'ready')).toBeNull();
  });

  it('left alone (null) while the mailbox state is NOT YET KNOWN: key locked, refused session, inactive', () => {
    for (const passwordReason of ['device_locked', 'session_refused'] as const)
      expect(
        backgroundRefreshWanted(facts({ state: 'needs_password', passwordReason }), 'ready')
      ).toBeNull();
    expect(backgroundRefreshWanted(facts({ state: 'unavailable' }), 'ready')).toBeNull();
  });
});

describe('nativeOwnsWatch (Android: the sealed copy decides who watches, 1.8.4-alpha.6)', () => {
  it('the native watcher owns the watch exactly when the copy is armed: switch on AND remembered', () => {
    expect(nativeOwnsWatch(facts(), null)).toBe(true);
    // "Remember" unticked: nothing sealed, the page watches on screen only.
    expect(nativeOwnsWatch(facts({ remembered: false }), null)).toBe(false);
    expect(nativeOwnsWatch(facts({ wanted: false }), 'ready')).toBe(false);
    expect(nativeOwnsWatch(facts({ mailOn: false }), 'ready')).toBe(false);
  });

  it('never on a fact not yet read: an unknown decision is not a hand-over', () => {
    expect(nativeOwnsWatch(facts({ mailKnown: false }), null)).toBe(false);
    expect(nativeOwnsWatch(facts({ client: null }), 'ready')).toBe(false);
    expect(
      nativeOwnsWatch(facts({ state: 'needs_password', passwordReason: 'device_locked' }), 'ready')
    ).toBe(false);
  });
});

describe('nativeWatchWanted (the Android sealed copy, lot 4b)', () => {
  it('armed only while wanted AND remembered, from read facts', () => {
    expect(nativeWatchWanted(facts(), null)).toBe(true);
    expect(nativeWatchWanted(facts({ remembered: false }), null)).toBe(false);
  });

  it('erased by any fact read false: the switch, the server, a mail sign-out, a closed account', () => {
    expect(nativeWatchWanted(facts({ wanted: false }), 'ready')).toBe(false);
    expect(nativeWatchWanted(facts({ mailOn: false }), 'ready')).toBe(false);
    expect(nativeWatchWanted(facts({ state: 'signed_out' }), 'ready')).toBe(false);
    expect(nativeWatchWanted(facts({ state: 'closed' }), 'ready')).toBe(false);
  });

  it('left alone while a fact is unknown: a launch has not read them yet', () => {
    expect(nativeWatchWanted(facts({ mailKnown: false }), null)).toBeNull();
    expect(nativeWatchWanted(facts({ client: null }), 'ready')).toBeNull();
    expect(nativeWatchWanted(facts({ state: 'signed_out', remembered: false }), null)).toBeNull();
  });

  it('a state NOT YET KNOWN never erases the copy: null, never false (1.8.4-alpha.6 cold start)', () => {
    // The device key not unlocked yet when the mailbox resumed at a cold start (Mi 9T, 2026-11-30).
    const locked = facts({
      state: 'needs_password',
      passwordReason: 'device_locked',
      remembered: false,
    });
    expect(nativeWatchWanted(locked, 'ready')).toBeNull();
    expect(nativeWatchWanted(locked, null)).toBeNull();
    expect(
      nativeWatchWanted(
        facts({ state: 'needs_password', passwordReason: 'session_refused' }),
        'ready'
      )
    ).toBeNull();
    // Inactive at the school: nothing of the credential is known false.
    expect(
      nativeWatchWanted(facts({ state: 'unavailable', remembered: false }), 'ready')
    ).toBeNull();
  });

  it('says WHY the copy is left: the mode unread, an inactive account, a non-fact ask', () => {
    expect(nativeCopyLeftBecause(facts({ mailKnown: false }))).toBe(
      "the server's mail mode is not read yet"
    );
    expect(nativeCopyLeftBecause(facts({ state: 'unavailable' }))).toBe(
      'the school reports the account inactive'
    );
    expect(
      nativeCopyLeftBecause(facts({ state: 'needs_password', passwordReason: 'device_locked' }))
    ).toBe('the password ask (device_locked) is not a fact about the password');
  });

  it('only a FACT about the password erases it: refused, unopenable, not remembered', () => {
    for (const passwordReason of [
      'not_remembered',
      'password_refused',
      'remembered_unopenable',
    ] as const)
      expect(
        nativeWatchWanted(
          facts({ state: 'needs_password', passwordReason, remembered: false }),
          'ready'
        )
      ).toBe(false);
  });
});

describe('mailTabOnScreen (no notice for a mail seen landing)', () => {
  it('true only on the Mail tab, with the app on screen', () => {
    screen.on = true;
    window.history.replaceState(null, '', '/mail/-12');
    expect(mailTabOnScreen()).toBe(true);
    window.history.replaceState(null, '', '/mail');
    expect(mailTabOnScreen()).toBe(true);
    window.history.replaceState(null, '', '/mailbox-elsewhere');
    expect(mailTabOnScreen()).toBe(false);
    window.history.replaceState(null, '', '/chat');
    expect(mailTabOnScreen()).toBe(false);
    window.history.replaceState(null, '', '/mail');
    screen.on = false;
    expect(mailTabOnScreen()).toBe(false);
    screen.on = true;
  });
});

describe('the switch turned off (I1)', () => {
  it('erases the cursor only once the run has stopped, so a run still reading cannot write it back', async () => {
    const order: string[] = [];
    let stop!: () => void;
    const stopped = new Promise<void>((r) => (stop = r));
    const store = {
      read: vi.fn(),
      write: vi.fn(),
      erase: vi.fn(async (u: string) => {
        order.push(`erase ${u}`);
      }),
    };
    const erased = eraseCursorOnceStopped(stopped, 'u1', store);
    await Promise.resolve();
    expect(store.erase).not.toHaveBeenCalled();
    order.push('stopped');
    stop();
    await erased;
    expect(order).toEqual(['stopped', 'erase u1']);
  });
});

describe('backgroundRefresh', () => {
  it('reads nothing when the watch is not wanted', async () => {
    const resume = vi.fn();
    const off = { ...facts({ wanted: false }), client: { userId: 'u1', session: { resume } } };
    expect(await backgroundRefresh(off as never)).toBe('off');
    expect(await backgroundRefresh(null)).toBe('off');
    expect(resume).not.toHaveBeenCalled();
  });

  it('a mailbox that does not reopen is "not_ready", never a throw', async () => {
    const session = {
      state: { kind: 'signed_out' },
      resume: vi.fn(async () => Promise.reject(new Error('x'))),
    };
    const f = { ...facts(), client: { userId: 'u1', session } };
    expect(await backgroundRefresh(f as never)).toBe('not_ready');
  });

  it('an abandon during the sign-in CUTS its connection: the frozen renewal fails, the next wake signs in afresh', async () => {
    let fail: (err: unknown) => void = () => undefined;
    const session = {
      state: { kind: 'signed_out' },
      // A sign-in frozen across the suspension: it ends only when its connection is cut.
      resume: vi.fn(
        () =>
          new Promise<boolean>((_resolve, reject) => {
            fail = reject;
          })
      ),
      abandonConnection: vi.fn(() => fail(new Error('mail transport closed'))),
    };
    const f = { ...facts(), client: { userId: 'u1', session } };
    const abort = new AbortController();
    const answer = backgroundRefresh(f as never, abort.signal);
    await vi.waitFor(() => expect(session.resume).toHaveBeenCalled());
    abort.abort();
    expect(session.abandonConnection).toHaveBeenCalledTimes(1);
    expect(await answer).toBe('failed');
    // Once settled, the listener is gone: a later abort of the same signal cuts nothing more.
    abort.signal.dispatchEvent(new Event('abort'));
    expect(session.abandonConnection).toHaveBeenCalledTimes(1);
  });

  it('a sign-in that ends before any abandon leaves the connection alone', async () => {
    const session = {
      state: { kind: 'signed_out' },
      resume: vi.fn(async () => false),
      abandonConnection: vi.fn(),
    };
    const f = { ...facts(), client: { userId: 'u1', session } };
    const abort = new AbortController();
    expect(await backgroundRefresh(f as never, abort.signal)).toBe('not_ready');
    abort.abort();
    expect(session.abandonConnection).not.toHaveBeenCalled();
  });

  it('a mailbox that needs its password is "not_ready", and nothing is read', async () => {
    const session = { state: { kind: 'signed_out' }, resume: vi.fn(async () => false) };
    const f = { ...facts(), client: { userId: 'u1', session } };
    expect(await backgroundRefresh(f as never)).toBe('not_ready');
  });
});

describe('joinBackgroundRefresh (one check at a time)', () => {
  it('a second wake while a check runs joins it: the delta is read once', async () => {
    let finish: (a: 'done') => void = () => undefined;
    const run = vi.fn(() => new Promise<'done'>((r) => (finish = r)));
    const first = joinBackgroundRefresh(null, run);
    const second = joinBackgroundRefresh(null, run);
    expect(run).toHaveBeenCalledTimes(1);
    finish('done');
    expect(await first).toBe('done');
    expect(await second).toBe('done');
  });

  it('once a check ended, the next wake runs its own', async () => {
    const run = vi.fn(async () => 'done' as const);
    await joinBackgroundRefresh(null, run);
    await joinBackgroundRefresh(null, run);
    expect(run).toHaveBeenCalledTimes(2);
  });

  it('a check that never settles is ended by the native expiry: its wakes settle, the next runs its own', async () => {
    let signal: AbortSignal | null = null;
    const frozen = vi.fn((_f: unknown, s: AbortSignal) => {
      signal = s;
      return new Promise<'done'>(() => undefined);
    });
    const first = joinBackgroundRefresh(null, frozen);
    const joined = joinBackgroundRefresh(null, frozen);
    abortBackgroundRefresh('the native budget expired');
    expect(signal!.aborted).toBe(true);
    expect(await first).toBe('failed');
    expect(await joined).toBe('failed');

    const run = vi.fn(async () => 'done' as const);
    expect(await joinBackgroundRefresh(null, run)).toBe('done');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('an expiry with no check in flight changes nothing', async () => {
    abortBackgroundRefresh('the native budget expired');
    const run = vi.fn(async () => 'done' as const);
    expect(await joinBackgroundRefresh(null, run)).toBe('done');
  });
});

describe('askBackgroundRefresh (the native ask, ordered against its expiry)', () => {
  it('an ask whose budget ended BEFORE it began starts no check, and its token is consumed', async () => {
    const run = vi.fn(async () => 'done' as const);
    // The cold launch: the expiry lands while the ask still awaits the hook's readiness.
    abortBackgroundRefresh('the native budget expired', 41);
    expect(await askBackgroundRefresh(41, null, false, run)).toBe('expired');
    expect(run).not.toHaveBeenCalled();
    // Consumed: the same token never refuses twice, and another ask runs.
    expect(await askBackgroundRefresh(42, null, false, run)).toBe('done');
    expect(run).toHaveBeenCalledTimes(1);
  });

  it('a token the native side recorded itself, before this module loaded, is refused the same way', async () => {
    const g = globalThis as unknown as Record<string, unknown>;
    (g.__canariMailExpired as Set<number> | undefined)?.clear();
    g.__canariMailExpired = new Set([51]);
    const run = vi.fn(async () => 'done' as const);
    expect(await askBackgroundRefresh(51, null, false, run)).toBe('expired');
    expect(run).not.toHaveBeenCalled();
  });

  it('the expiry of an ask its check serves abandons that check; another ask expiring does not', async () => {
    let signal: AbortSignal | null = null;
    const frozen = vi.fn((_f: unknown, s: AbortSignal) => {
      signal = s;
      return new Promise<'done'>(() => undefined);
    });
    const first = askBackgroundRefresh(61, null, false, frozen);
    const joined = askBackgroundRefresh(62, null, false, frozen);
    expect(frozen).toHaveBeenCalledTimes(1);
    // 63 has not begun: recorded, and the check in flight is left alone.
    abortBackgroundRefresh('the native budget expired', 63);
    expect(signal!.aborted).toBe(false);
    // 62 joined it: its budget ending abandons the check (its signal closes the read).
    abortBackgroundRefresh('the native budget expired', 62);
    expect(signal!.aborted).toBe(true);
    expect(await first).toBe('failed');
    expect(await joined).toBe('failed');
    expect(await askBackgroundRefresh(63, null, false, frozen)).toBe('expired');
  });

  it('while the waiting loop runs, a wake reads nothing and says so (never "done")', async () => {
    const run = vi.fn(async () => 'done' as const);
    expect(await askBackgroundRefresh(71, null, true, run)).toBe('watching');
    expect(run).not.toHaveBeenCalled();
  });
});

describe('mailCheckPushWanted (the iPhone asks to be woken only when a woken check can open the mailbox)', () => {
  it('an open mailbox whose password is NOT remembered does not subscribe', () => {
    expect(mailCheckPushWanted(facts({ remembered: false }), null)).toBe(false);
  });

  it('a remembered password, the switch on and every fact read: subscribed', () => {
    expect(mailCheckPushWanted(facts({ remembered: true }), null)).toBe(true);
  });

  it('the switch off or the mail off server-side unsubscribes; an unread fact leaves it', () => {
    expect(mailCheckPushWanted(facts({ wanted: false }), null)).toBe(false);
    expect(mailCheckPushWanted(facts({ mailOn: false }), null)).toBe(false);
    expect(mailCheckPushWanted(facts({ client: null }), null)).toBeNull();
  });
});

describe('pauseUntilRetry', () => {
  it('ends early on the network coming back, and at once on abort', async () => {
    const controller = new AbortController();
    let ended = false;
    const p = pauseUntilRetry(3_600_000, controller.signal).then(() => (ended = true));
    // The bare `online` hint fires before DNS works: it ends nothing.
    window.dispatchEvent(new Event('online'));
    await Promise.resolve();
    expect(ended).toBe(false);
    connectivity.notifyServerUnreachable('test');
    connectivity.notifyServerReachable();
    await p;
    expect(ended).toBe(true);
    controller.abort();
    await pauseUntilRetry(3_600_000, controller.signal);
  });
});

describe('the switch "Notifications de nouveaux mails"', () => {
  let store: MemoryStorage;
  beforeEach(() => {
    store = new MemoryStorage();
    forgetMailNotificationsSwitch('u1');
  });

  it('is off by default', () => {
    expect(mailNotificationsWanted('u1', store as unknown as Storage)).toBe(false);
  });

  it('is kept for the account on this device, and off removes the key', () => {
    setMailNotificationsWanted('u1', true, store as unknown as Storage);
    expect(store.getItem(ACCOUNT_KEY.mailNotifications('u1'))).toBe('1');
    forgetMailNotificationsSwitch('u1');
    expect(mailNotificationsWanted('u1', store as unknown as Storage)).toBe(true);
    setMailNotificationsWanted('u1', false, store as unknown as Storage);
    expect(store.getItem(ACCOUNT_KEY.mailNotifications('u1'))).toBeNull();
  });

  it('is off again once D8 erased its key and the cache was forgotten', () => {
    setMailNotificationsWanted('u1', true, store as unknown as Storage);
    store.removeItem(ACCOUNT_KEY.mailNotifications('u1'));
    forgetMailNotificationsSwitch('u1');
    expect(mailNotificationsWanted('u1', store as unknown as Storage)).toBe(false);
  });
});

describe('armNativeCopyIfCurrent (review I3: no stale arm)', () => {
  const remembered = { account: 'ada@etu.emse.fr', password: 'pw' };
  const sessionWith = (onRead: (session: { generation: number }) => void) => {
    const session = {
      generation: 1,
      rememberedForNativeWatch: async () => {
        onRead(session);
        return remembered;
      },
    };
    return { userId: 'u1', session } as unknown as MailClient;
  };

  beforeEach(() => vi.mocked(armAndroidMailWatch).mockClear());

  it('arms when nothing moved while the password was read', async () => {
    expect(
      await armNativeCopyIfCurrent(
        sessionWith(() => {}),
        () => true
      )
    ).toBe(true);
    expect(armAndroidMailWatch).toHaveBeenCalledWith('u1', 'ada@etu.emse.fr', 'pw');
  });

  it('sends nothing once the page decided otherwise (an erase came after)', async () => {
    expect(
      await armNativeCopyIfCurrent(
        sessionWith(() => {}),
        () => false
      )
    ).toBe(false);
    expect(armAndroidMailWatch).not.toHaveBeenCalled();
  });

  it('sends nothing once the session moved (a sign-out or a new sign-in during the read)', async () => {
    const client = sessionWith((session) => (session.generation = 2));
    expect(await armNativeCopyIfCurrent(client, () => true)).toBe(false);
    expect(armAndroidMailWatch).not.toHaveBeenCalled();
  });
});

describe('CursorEraseOrder (review P3-8: off then on at once)', () => {
  function deferred() {
    let settle!: () => void;
    const promise = new Promise<void>((resolve) => (settle = resolve));
    return { promise, settle };
  }

  it('starts at once when no erase is pending', () => {
    const order = new CursorEraseOrder();
    const start = vi.fn();
    order.startAfter('u1', new AbortController().signal, start);
    expect(start).toHaveBeenCalledTimes(1);
  });

  it('starts the new run only AFTER the pending erase of the same account settled', async () => {
    const order = new CursorEraseOrder();
    const erase = deferred();
    const steps: string[] = [];
    order.track(
      'u1',
      erase.promise.then(() => void steps.push('erased'))
    );
    order.startAfter('u1', new AbortController().signal, () => steps.push('run'));
    // Another account is not held by u1's erase.
    order.startAfter('u2', new AbortController().signal, () => steps.push('run u2'));
    await Promise.resolve();
    expect(steps).toEqual(['run u2']);
    erase.settle();
    await vi.waitFor(() => expect(steps).toEqual(['run u2', 'erased', 'run']));
  });

  it('never starts a run stopped while the erase settled', async () => {
    const order = new CursorEraseOrder();
    const erase = deferred();
    order.track('u1', erase.promise);
    const lock = new AbortController();
    const start = vi.fn();
    order.startAfter('u1', lock.signal, start);
    lock.abort();
    erase.settle();
    await erase.promise;
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();
  });

  it('waits on the NEWER erase when a second switch-off replaced the first', async () => {
    const order = new CursorEraseOrder();
    const first = deferred();
    const second = deferred();
    order.track('u1', first.promise);
    order.track('u1', second.promise);
    first.settle();
    await first.promise;
    await Promise.resolve();
    const start = vi.fn();
    order.startAfter('u1', new AbortController().signal, start);
    await Promise.resolve();
    expect(start).not.toHaveBeenCalled();
    second.settle();
    await vi.waitFor(() => expect(start).toHaveBeenCalledTimes(1));
    // Settled: the next run starts at once.
    const next = vi.fn();
    order.startAfter('u1', new AbortController().signal, next);
    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('pageFactsSettled (review of #4213, P3-5: a reload costs no native sign-in)', () => {
  it('waits while a run may still come: the server unread, no client yet, a mailbox resuming', () => {
    expect(pageFactsSettled(facts({ mailKnown: false }))).toBe(false);
    expect(pageFactsSettled(facts({ mailKnown: false, versionSettled: false, client: null }))).toBe(
      false
    );
    expect(pageFactsSettled(facts({ client: null }))).toBe(false);
    expect(pageFactsSettled(facts({ state: 'signed_out' }))).toBe(false);
  });

  it('settles once no run can come: the mail off, no account, the switch off, a read mailbox', () => {
    expect(pageFactsSettled(facts({ mailOn: false, client: null }))).toBe(true);
    // Re-review P3-2: /api/version unreachable, the check settled with no answer and no client.
    expect(pageFactsSettled(facts({ mailKnown: false, client: null }))).toBe(true);
    expect(pageFactsSettled(facts({ signedIn: false, client: null }))).toBe(true);
    expect(pageFactsSettled(facts({ wanted: false }))).toBe(true);
    expect(pageFactsSettled(facts({ eligible: false }))).toBe(true);
    expect(pageFactsSettled(facts({ state: 'needs_password' }))).toBe(true);
    expect(pageFactsSettled(facts({ state: 'ready' }))).toBe(true);
  });
});

describe('the run purpose (the live list, owner 2026-12-08)', () => {
  it('the open screen runs the watch with the switch OFF, as a live-only run', () => {
    expect(watcherShouldRun(facts({ wanted: false, liveList: false }))).toBe(false);
    expect(watcherShouldRun(facts({ wanted: false, liveList: true }))).toBe(true);
    expect(watchModeOf(facts({ wanted: false, liveList: true }), false)).toBe('live');
  });

  it('the switch on is the notification watch, screen or not', () => {
    expect(watchModeOf(facts({ wanted: true, liveList: false }), false)).toBe('watch');
    expect(watchModeOf(facts({ wanted: true, liveList: true }), false)).toBe('watch');
  });

  it('a native owner (Android) leaves the page a live-only run, on screen only', () => {
    expect(watchModeOf(facts({ wanted: true, liveList: false }), true)).toBeNull();
    expect(watchModeOf(facts({ wanted: true, liveList: true }), true)).toBe('live');
  });

  it('never runs when another fact is false, screen open or not', () => {
    expect(watchModeOf(facts({ liveList: true, state: 'needs_password' }), false)).toBeNull();
    expect(watchModeOf(facts({ liveList: true, mailOn: false }), false)).toBeNull();
    expect(watchModeOf(facts({ liveList: true, loopAllowed: false }), false)).toBeNull();
  });
});
