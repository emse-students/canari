// @vitest-environment happy-dom
/**
 * THE CHAT PAGE'S WIRING OF THE CARRIED SELECTION, run as a real `$effect`: it re-runs when a row is
 * seeded and lands then, without waiting for the map to settle (the 1.8.3 defect waited for the end
 * of the history replay, 17 s to 112 s, and landed over the reader's pick). `MainChatPage` calls
 * exactly this, which the last case pins.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { flushSync } from 'svelte';
import { SvelteMap } from 'svelte/reactivity';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { followPendingChatOpening } from './followPendingChatOpening.svelte';
import { dropCarriedConversation, requestConversationOpening } from './selectionAcrossReload';
import type { SelectionCause } from './selectionCause';

const KEY = 'g-asked-from-the-mini-panel';

function chatPage() {
  const conversations = new SvelteMap<string, object>();
  let settled = $state(false);
  let loggedIn = $state(true);
  const selected: Array<[string, SelectionCause]> = [];
  const stop = $effect.root(() => {
    followPendingChatOpening({
      storage: sessionStorage,
      isLoggedIn: () => loggedIn,
      userId: () => 'me',
      conversations,
      sourcesSettled: () => settled,
      selectedKey: () => selected.at(-1)?.[0] ?? null,
      selectConversation: (key, from) => void selected.push([key, from]),
      startDirectConversation: async () => ({ ok: true, key: null }),
      onRefused: () => {},
      log: () => {},
    });
  });
  return {
    conversations,
    selected,
    stop,
    settle: () => (settled = true),
    signOut: () => (loggedIn = false),
    signIn: () => (loggedIn = true),
  };
}

/** The landing is async: let it run after the effect that started it. */
async function afterLanding() {
  flushSync();
  await Promise.resolve();
}

describe('the chat page follows the carried selection', () => {
  let page: ReturnType<typeof chatPage>;
  beforeEach(() => {
    sessionStorage.clear();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
  });
  afterEach(() => page.stop());

  it('lands when its row is seeded, the map still unsettled', async () => {
    requestConversationOpening(KEY, sessionStorage);
    page = chatPage();
    await afterLanding();
    expect(page.selected).toEqual([]);

    page.conversations.set(KEY, {});
    await afterLanding();
    expect(page.selected).toEqual([[KEY, 'pending-open']]);

    // Later rows land nothing more: the ask was consumed once.
    page.conversations.set('another', {});
    await afterLanding();
    expect(page.selected).toHaveLength(1);
  });

  it('drops a key this device does not hold once the map settles, and waits until then', async () => {
    requestConversationOpening(KEY, sessionStorage);
    page = chatPage();
    page.conversations.set('another', {});
    await afterLanding();
    expect(sessionStorage.length).toBe(1);

    page.settle();
    await afterLanding();
    expect(sessionStorage.length).toBe(0);
    expect(page.selected).toEqual([]);
  });

  it('applies nothing before the session, and lands the moment it is up', async () => {
    requestConversationOpening(KEY, sessionStorage);
    page = chatPage();
    page.signOut();
    page.conversations.set(KEY, {});
    await afterLanding();
    expect(page.selected).toEqual([]);

    page.signIn();
    await afterLanding();
    expect(page.selected).toEqual([[KEY, 'pending-open']]);
  });

  it('a mounted page consumes a NEW ask at once, with the map unchanged', async () => {
    page = chatPage();
    page.conversations.set(KEY, {});
    await afterLanding();
    expect(page.selected).toEqual([]);

    // The press on this very page: the row exists, no map change follows - only the ask is written.
    requestConversationOpening(KEY, sessionStorage);
    await afterLanding();
    expect(page.selected).toEqual([[KEY, 'pending-open']]);
    expect(sessionStorage.length).toBe(0);
  });

  it('an ask is applied once and never replays on a later map change or remount', async () => {
    page = chatPage();
    page.conversations.set(KEY, {});
    requestConversationOpening(KEY, sessionStorage);
    await afterLanding();
    expect(page.selected).toHaveLength(1);

    // A tab switch remounts the page and the map keeps changing: nothing replays.
    page.stop();
    page = chatPage();
    page.conversations.set('another', {});
    await afterLanding();
    expect(page.selected).toEqual([]);
  });

  it('a pick that supersedes an unlanded ask clears it, so it never lands afterwards', async () => {
    page = chatPage();
    requestConversationOpening(KEY, sessionStorage);
    await afterLanding();
    expect(sessionStorage.length).toBe(1);

    dropCarriedConversation({ label: 'other...', from: 'tap', how: 'picked' }, sessionStorage);
    await afterLanding();
    expect(sessionStorage.length).toBe(0);

    page.conversations.set(KEY, {});
    await afterLanding();
    expect(page.selected).toEqual([]);
  });

  it('is what MainChatPage calls', () => {
    page = { stop: () => {} } as never;
    const source = readFileSync(resolve(__dirname, '../../components/MainChatPage.svelte'), 'utf8');
    expect(source).toContain('followPendingChatOpening({');
    expect(source).not.toContain('landPendingChatOpening');
  });
});
