// @vitest-environment happy-dom
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/mobile/androidMailWatch', () => ({
  NATIVE_MAIL_EVENT: 'canari:mail-native',
  startAndroidMailService: vi.fn(() => true),
  stopAndroidMailService: vi.fn(),
  armAndroidMailWatch: vi.fn(() => true),
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
  serverMailModeKnown: () => true,
  serverMailPush: () => 'none',
  isVersionVerdictSettled: () => true,
}));
vi.mock('$lib/stores/globalChatSingleton.svelte', () => ({ globalSession: { deviceKeyB64: '' } }));
vi.mock('$lib/utils/apiFetch', () => ({ apiFetch: vi.fn() }));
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
vi.mock('$lib/services/PushNotificationService', () => ({
  onPushRegistered: vi.fn(() => () => {}),
}));
vi.mock('$lib/utils/apiUrl', () => ({
  gatewayUrl: () => 'https://example.invalid',
  deliveryUrl: () => 'https://example.invalid',
}));

import type { MailClient } from './mailClient.svelte';
import type { MailSessionState } from './mailSession';
import { armAndroidMailWatch } from '$lib/mobile/androidMailWatch';
import {
  alertLeaveCause,
  armNativeCopyIfCurrent,
  nativeWatchPersists,
  backgroundRefresh,
  backgroundRefreshWanted,
  CursorEraseOrder,
  eraseCursorOnceStopped,
  mailAlertWanted,
  mailTabOnScreen,
  nativeWatchWanted,
  pageFactsSettled,
  pauseUntilRetry,
  watcherShouldRun,
} from './mailWatch.svelte';
import {
  forgetMailNotificationsSwitch,
  mailNotificationsWanted,
  mailPersistentWanted,
  setMailNotificationsWanted,
  setMailPersistentWanted,
} from './mailWatchSwitch.svelte';
import { ACCOUNT_KEY } from '$lib/utils/accountLocalKeys';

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
  state: 'ready' as MailSessionState['kind'],
  eligible: true,
  pushMode: 'none' as 'none' | 'cloudflare',
  pushKnown: true,
  phone: false,
  needsPersistent: false,
  persistent: false,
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

  it('on Android with mail_push = cloudflare, runs only if the account keeps the persistent connection (lot 5)', () => {
    expect(watcherShouldRun(facts({ needsPersistent: true, persistent: false }))).toBe(false);
    expect(watcherShouldRun(facts({ needsPersistent: true, persistent: true }))).toBe(true);
    expect(watcherShouldRun(facts({ needsPersistent: false, persistent: false }))).toBe(true);
  });
});

describe('mailAlertWanted (lot 5)', () => {
  const on = { phone: true, pushMode: 'cloudflare' as const, pushKnown: true };
  it('wants the empty push only on a phone, with cloudflare READ, the tab on, eligible and notifications on', () => {
    expect(mailAlertWanted(facts(on))).toBe(true);
    expect(mailAlertWanted(facts({ ...on, phone: false }))).toBe(false);
    expect(mailAlertWanted(facts({ ...on, pushMode: 'none' }))).toBe(false);
    expect(mailAlertWanted(facts({ ...on, pushKnown: false }))).toBe(false);
    expect(mailAlertWanted(facts({ ...on, wanted: false }))).toBe(false);
    expect(mailAlertWanted(facts({ ...on, eligible: false }))).toBe(false);
    expect(mailAlertWanted(facts({ ...on, mailOn: false }))).toBe(false);
    expect(mailAlertWanted(facts({ ...on, client: null }))).toBe(false);
  });
  it('does not depend on the session state: the sync waits for an open mailbox itself', () => {
    expect(mailAlertWanted(facts({ ...on, state: 'needs_password' }))).toBe(true);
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
    // A check cannot read a mailbox that needs its password or is unavailable (review P2-2).
    expect(backgroundRefreshWanted(facts({ state: 'needs_password' }), 'ready')).toBe(false);
    expect(backgroundRefreshWanted(facts({ state: 'unavailable' }), 'ready')).toBe(false);
    // No Canari account signed in: a read fact, never left as it was.
    expect(backgroundRefreshWanted(facts({ signedIn: false, client: null }), null)).toBe(false);
  });

  it('left alone (null) while a fact is still UNKNOWN: no server answer yet, no client yet', () => {
    expect(backgroundRefreshWanted(facts({ mailKnown: false, mailOn: false }), 'ready')).toBeNull();
    expect(backgroundRefreshWanted(facts({ mailKnown: false }), null)).toBeNull();
    expect(backgroundRefreshWanted(facts({ client: null }), 'ready')).toBeNull();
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

  it('a mailbox that needs its password is "not_ready", and nothing is read', async () => {
    const session = { state: { kind: 'signed_out' }, resume: vi.fn(async () => false) };
    const f = { ...facts(), client: { userId: 'u1', session } };
    expect(await backgroundRefresh(f as never)).toBe('not_ready');
  });
});

describe('pauseUntilRetry', () => {
  it('ends early on the network coming back, and at once on abort', async () => {
    const controller = new AbortController();
    let ended = false;
    const p = pauseUntilRetry(3_600_000, controller.signal).then(() => (ended = true));
    window.dispatchEvent(new Event('online'));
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

  it('the persistent connection (lot 5) is off by default, kept per account, and forgotten with D8', () => {
    expect(mailPersistentWanted('u1', store as unknown as Storage)).toBe(false);
    setMailPersistentWanted('u1', true, store as unknown as Storage);
    expect(store.getItem(ACCOUNT_KEY.mailPersistentConnection('u1'))).toBe('1');
    store.removeItem(ACCOUNT_KEY.mailPersistentConnection('u1'));
    forgetMailNotificationsSwitch('u1');
    expect(mailPersistentWanted('u1', store as unknown as Storage)).toBe(false);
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
        () => true,
        true
      )
    ).toBe(true);
    expect(armAndroidMailWatch).toHaveBeenCalledWith('u1', 'ada@etu.emse.fr', 'pw', true);
  });

  it('carries the persistent choice into the arm', async () => {
    await armNativeCopyIfCurrent(
      sessionWith(() => {}),
      () => true,
      false
    );
    expect(armAndroidMailWatch).toHaveBeenCalledWith('u1', 'ada@etu.emse.fr', 'pw', false);
  });

  it('persists with no server path, and with Cloudflare only when the account keeps it', () => {
    expect(nativeWatchPersists({ needsPersistent: false, persistent: false })).toBe(true);
    expect(nativeWatchPersists({ needsPersistent: true, persistent: true })).toBe(true);
    expect(nativeWatchPersists({ needsPersistent: true, persistent: false })).toBe(false);
  });

  it('sends nothing once the page decided otherwise (an erase came after)', async () => {
    expect(
      await armNativeCopyIfCurrent(
        sessionWith(() => {}),
        () => false,
        true
      )
    ).toBe(false);
    expect(armAndroidMailWatch).not.toHaveBeenCalled();
  });

  it('sends nothing once the session moved (a sign-out or a new sign-in during the read)', async () => {
    const client = sessionWith((session) => (session.generation = 2));
    expect(await armNativeCopyIfCurrent(client, () => true, true)).toBe(false);
    expect(armAndroidMailWatch).not.toHaveBeenCalled();
  });
});

describe('alertLeaveCause (mail lot 5)', () => {
  const account = { name: 'ada@etu.emse.fr' } as never;
  it('names the causes that take the device out, and only those', () => {
    expect(alertLeaveCause({ kind: 'closed', account: null }, true, true)).toBe('account_closed');
    expect(
      alertLeaveCause(
        { kind: 'needs_password', account: null, reason: 'password_refused' },
        true,
        true
      )
    ).toBe('password_refused');
    expect(alertLeaveCause({ kind: 'signed_out' }, false, true)).toBe('mail_off');
    // May open again by itself: no leave.
    expect(
      alertLeaveCause(
        { kind: 'needs_password', account: null, reason: 'device_locked' },
        true,
        true
      )
    ).toBeNull();
    expect(alertLeaveCause({ kind: 'signed_out' }, false, false)).toBeNull();
    expect(alertLeaveCause({ kind: 'unavailable', account: null }, true, true)).toBeNull();
    expect(alertLeaveCause({ kind: 'ready', account, remembered: true }, false, true)).toBeNull();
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
