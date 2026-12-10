// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest';
import { flushSync } from 'svelte';
import type { MailSessionState } from './mailSession';

/**
 * THE LIVE LIST (owner, 2026-12-08): the open Mail screen refreshes its list from the watch's change
 * events, whether or not the notification switch is on, and an off-screen change refreshes nothing
 * beyond the notice. The controller is driven for real; the watcher is a recorder.
 */

const rec = vi.hoisted(() => ({
  wanted: false,
  started: 0,
  stopped: 0,
  deps: null as null | { wanted(): boolean; onChanged?(): void },
}));
vi.mock('@tauri-apps/api/core', () => ({ invoke: vi.fn() }));
vi.mock('$lib/mobile/androidMailWatch', () => ({
  NATIVE_MAIL_EVENT: 'canari:mail-native',
  announceAndroidMailTab: vi.fn(),
}));
vi.mock('$lib/stores/appVersionCheck.svelte', () => ({
  serverMailMode: () => 'on',
  mailTabMode: () => 'on',
  serverMailModeKnown: () => true,
  isVersionVerdictSettled: () => true,
}));
vi.mock('$lib/utils/appForeground', () => ({
  onAppScreenChange: () => () => {},
  isAppOnScreen: () => true,
}));
vi.mock('$lib/utils/appVersion', () => ({
  isAndroidTauriRuntime: () => false,
  isIosTauriRuntime: () => false,
}));
vi.mock('./connect', () => ({ mailStreamOpener: vi.fn(), platformTransport: vi.fn() }));
const refresh = vi.hoisted(() => vi.fn(async () => {}));
const refreshCounts = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('./mailClient.svelte', () => ({ currentMailClient: () => live.client }));
vi.mock('./mailWatchSwitch.svelte', () => ({
  mailNotificationsWanted: () => rec.wanted,
  forgetMailNotificationsSwitch: vi.fn(),
}));
vi.mock('./mailWatcher', () => ({
  MailWatcher: class {
    constructor(deps: { wanted(): boolean; onChanged?(): void }) {
      rec.deps = deps;
    }
    start = () => {
      rec.started++;
    };
    stop = async () => {
      rec.stopped++;
    };
  },
}));
vi.mock('$lib/stores/userState.svelte', () => ({ currentUserId: () => 'u1' }));
vi.mock('./mailNotify', () => ({ postMailNotices: vi.fn() }));
vi.mock('./soapClient', () => ({ ZimbraSoapClient: vi.fn() }));
vi.mock('$lib/utils/apiUrl', () => ({ gatewayUrl: () => 'https://example.invalid' }));

import { markMailScreenOpen } from './mailScreenOpen.svelte';
import { watchMailNotifications } from './mailWatch.svelte';

const READY: MailSessionState = {
  kind: 'ready',
  account: { address: 'ada@etu.emse.fr' } as Extract<
    MailSessionState,
    { kind: 'ready' }
  >['account'],
  remembered: false,
};
const store = $state({
  sessionState: READY as MailSessionState,
  eligibility: 'eligible',
  refreshAfterChange: refresh,
  refreshCountsAfterChange: refreshCounts,
});
const live = {
  client: { userId: 'u1', store, session: { generation: 0, state: READY } } as unknown,
};

describe('the live list follows the watch', () => {
  it('runs with the switch OFF while a screen is open, and a change refreshes the store', () => {
    watchMailNotifications();
    flushSync();
    // No screen, switch off: no run at all.
    expect(rec.started).toBe(0);

    const close = markMailScreenOpen();
    flushSync();
    expect(rec.started).toBe(1);
    // The run is the live list only: it reads no delta and posts nothing.
    expect(rec.deps!.wanted()).toBe(false);
    refresh.mockClear();
    rec.deps!.onChanged!();
    expect(refresh).toHaveBeenCalledTimes(1);

    close();
    flushSync();
    expect(rec.stopped).toBe(1);
  });

  it('a change with no screen open refreshes the counts (the badge) but not the list; opening the screen reads what it missed', () => {
    rec.wanted = true;
    // The mocked switch is not reactive: a fresh session object makes the controller read it again.
    store.sessionState = { ...READY };
    flushSync();
    // Switch on, screen closed: the notification run goes on and owns the delta.
    expect(rec.started).toBe(2);
    expect(rec.deps!.wanted()).toBe(true);
    refresh.mockClear();
    refreshCounts.mockClear();
    rec.deps!.onChanged!();
    expect(refresh).not.toHaveBeenCalled();
    expect(refreshCounts).toHaveBeenCalledTimes(1);

    // The screen opens: the rising edge reads the list again, from the event.
    const close = markMailScreenOpen();
    flushSync();
    expect(refresh).toHaveBeenCalledTimes(1);
    // A change now refreshes too, and the run was not restarted (same purpose).
    rec.deps!.onChanged!();
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(rec.started).toBe(2);
    close();
  });

  it('the lock holder tells the other tabs, and a tab with the Mail screen open refreshes from it', async () => {
    // A second tab is a second instance on the same channel name.
    const otherTab = new BroadcastChannel('canari-mail-changed');
    const told = new Promise<unknown>((resolve) => {
      otherTab.onmessage = (e) => resolve(e.data);
    });
    // This document holds the watch (the run is not live-only): its change is announced.
    rec.deps!.onChanged!();
    expect(await told).toEqual({ userId: 'u1' });

    // The other tab's announcement reaches this document, whose Mail screen is open: list refreshed.
    const close = markMailScreenOpen();
    flushSync();
    refresh.mockClear();
    otherTab.postMessage({ userId: 'u1' });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(1));
    // Another account's change is not this tab's.
    otherTab.postMessage({ userId: 'someone-else' });
    otherTab.postMessage({ userId: 'u1' });
    await vi.waitFor(() => expect(refresh).toHaveBeenCalledTimes(2));
    close();
    otherTab.close();
  });
});
