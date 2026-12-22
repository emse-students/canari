// @vitest-environment happy-dom
/**
 * The feed's LIVE card as a reader meets it (owner, 2026-11-07): nothing at all with no live on air;
 * ONE live is a large card (preview, EN DIRECT, viewer count, title, who broadcasts); SEVERAL are a
 * carousel of cards; no title reads "X est en live". A tap opens the viewer; a lost answer keeps the
 * cards, a refusal removes them; and the list is re-read on a timer ONLY while the card's place is on screen
 * in a visible page with a live listed, and once on each entry into that state; with nothing on air it
 * is read only when the server says a live went on air.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flushSync, mount, tick, unmount } from 'svelte';
import LiveFeedCard from './LiveFeedCard.svelte';
import type { LiveListItem } from '$lib/live/types';
import type { OpenLivesOutcome } from '$lib/live/openLives';
import type { LivePosterLoad } from '$lib/live/livePosterView';
import { m } from '$lib/paraglide/messages';
import { liveListChanged } from '$lib/live/liveListSignal';
import { connectivity } from '$lib/stores/connectivity.svelte';

vi.mock('$lib/components/shared/Avatar.svelte', async () => ({
  default: (await import('../reels/AvatarStub.test-helper.svelte')).default,
}));
vi.mock('$lib/components/shared/AssociationAvatar.svelte', async () => ({
  default: (await import('../reels/AvatarStub.test-helper.svelte')).default,
}));
vi.mock('$lib/utils/users/displayName', () => ({
  getUserDisplayNameSync: (id: string) => `sync-${id}`,
  resolveUserDisplayName: async (id: string) => `Name ${id}`,
}));
vi.mock('$lib/associations/api', () => ({
  getAssociationFromCatalogue: async (id: string) => ({ id, name: `Asso ${id}`, logoUrl: null }),
}));

const item = (
  id: string,
  broadcasterId: string,
  associationId: string | null = null,
  extra: Partial<LiveListItem> = {}
): LiveListItem => ({
  id,
  broadcasterId,
  associationId,
  startedAt: '2026-10-19T10:00:00.000Z',
  ...extra,
});

const mounted: Record<string, unknown>[] = [];
beforeEach(() => {
  for (const level of ['debug', 'log', 'warn'] as const) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  URL.createObjectURL = vi.fn(() => 'blob:poster');
  URL.revokeObjectURL = vi.fn();
});
afterEach(() => {
  while (mounted.length) unmount(mounted.pop()!);
  document.body.innerHTML = '';
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function settle() {
  for (let i = 0; i < 8; i++) {
    await Promise.resolve();
    await tick();
  }
  flushSync();
}

function render(
  outcomes: (OpenLivesOutcome | (() => Promise<OpenLivesOutcome>))[],
  previewPeriodMs?: number,
  opts: { onScreenAtMount?: boolean } = {}
) {
  const load = vi.fn(async (): Promise<OpenLivesOutcome> => {
    const next = outcomes.shift();
    return typeof next === 'function' ? next() : (next ?? { kind: 'kept' as const });
  });
  const onOpen = vi.fn();
  const fetchLimits = vi.fn(async () => ({ previewPeriodMs }) as never);
  let report: (v: boolean) => void = () => {};
  const watchOnScreen = vi.fn((_el: HTMLElement, r: (v: boolean) => void) => {
    report = r;
    // An on-screen mount: the observer reports the card as seen right away, before the read answers.
    if (opts.onScreenAtMount) r(true);
    return () => {};
  });
  const loadPoster = vi.fn(async (): Promise<LivePosterLoad> => ({
    kind: 'shown',
    image: new Blob([new Uint8Array(1)]),
  }));
  const props = $state({
    refreshKey: 1,
    viewerId: 'me',
    onOpen,
    load,
    fetchLimits,
    watchOnScreen,
    loadPoster,
  });
  const target = document.createElement('div');
  document.body.appendChild(target);
  mounted.push(mount(LiveFeedCard, { target, props }));
  return { load, onOpen, props, fetchLimits, loadPoster, onScreen: (v: boolean) => report(v) };
}

const cards = () => [...document.querySelectorAll<HTMLButtonElement>('[data-live-open]')];

describe('LiveFeedCard', () => {
  it('draws nothing while nothing is on air, and asks no limits', async () => {
    const { fetchLimits } = render([{ kind: 'answered', lives: [] }]);
    await settle();
    expect(document.querySelector('[data-live-feed-card]')).toBeNull();
    expect(fetchLimits).not.toHaveBeenCalled();
  });

  it('one live is a large card: preview, EN DIRECT, viewer count, title and who broadcasts', async () => {
    const live = item('l1', 'u1', null, {
      title: 'Soirée',
      viewers: 7,
      poster: { name: 'p1', ageMs: 4000 },
      posterKey: 'ab'.repeat(32),
    });
    const { onOpen, loadPoster } = render([{ kind: 'answered', lives: [live] }]);
    await settle();
    expect(
      document.querySelector('[data-live-feed-card]')?.getAttribute('data-live-feed-layout')
    ).toBe('large');
    expect(document.querySelector('[data-live-carousel]')).toBeNull();
    const [card] = cards();
    expect(card.getAttribute('data-live-card-size')).toBe('large');
    expect(card.getAttribute('aria-label')).toBe(
      m.live_card_is_live_titled({ name: 'Name u1', title: 'Soirée' })
    );
    expect(card.querySelector('[data-live-card-title]')?.textContent?.trim()).toBe('Soirée');
    expect(card.querySelector('[data-live-badge]')?.textContent).toContain(m.live_card_badge());
    expect(
      card.querySelector('[data-live-viewer-count]')?.getAttribute('data-live-viewer-count')
    ).toBe('7');
    expect(loadPoster).toHaveBeenCalledTimes(1);
    expect(card.querySelector('[data-live-poster-image]')?.getAttribute('src')).toBe('blob:poster');
    expect(card.querySelector('[data-live-poster-age]')?.textContent).toBe(
      m.live_card_preview_age_seconds({ seconds: 4 })
    );
    card.click();
    expect(onOpen).toHaveBeenCalledWith(live);
  });

  it('a poster under a second old reads "just now", never "0 s"', async () => {
    const live = item('l1', 'u1', null, {
      poster: { name: 'p1', ageMs: 300 },
      posterKey: 'ab'.repeat(32),
    });
    render([{ kind: 'answered', lives: [live] }]);
    await settle();
    const [card] = cards();
    expect(card.querySelector('[data-live-poster-age]')?.textContent).toBe(
      m.live_card_preview_age_now()
    );
  });

  it('a poster of 500 ms rounds to "1 s", the first age that is not "just now"', async () => {
    const live = item('l1', 'u1', null, {
      poster: { name: 'p1', ageMs: 500 },
      posterKey: 'ab'.repeat(32),
    });
    render([{ kind: 'answered', lives: [live] }]);
    await settle();
    const [card] = cards();
    expect(card.querySelector('[data-live-poster-age]')?.textContent).toBe(
      m.live_card_preview_age_seconds({ seconds: 1 })
    );
  });

  it('a live with no title reads "X est en live", and no poster asks nothing', async () => {
    const { loadPoster } = render([{ kind: 'answered', lives: [item('l1', 'u1')] }]);
    await settle();
    const [card] = cards();
    expect(card.getAttribute('aria-label')).toBe(m.live_card_is_live({ name: 'Name u1' }));
    expect(card.querySelector('[data-live-card-title]')?.textContent?.trim()).toBe(
      m.live_card_is_live({ name: 'Name u1' })
    );
    expect(card.querySelector('[data-live-poster-image]')).toBeNull();
    expect(card.querySelector('[data-live-viewer-count]')).toBeNull();
    expect(loadPoster).not.toHaveBeenCalled();
  });

  it('two lives or more are a carousel of compact cards, each opening its own', async () => {
    const a = item('l1', 'u1', null, { title: 'A' });
    const b = item('l2', 'u2', 'asso-9');
    const { onOpen } = render([{ kind: 'answered', lives: [a, b] }]);
    await settle();
    const carousel = document.querySelector('[data-live-carousel]');
    expect(carousel?.getAttribute('aria-label')).toBe(m.live_card_carousel_label());
    expect(cards().map((c) => c.getAttribute('data-live-card-size'))).toEqual([
      'compact',
      'compact',
    ]);
    expect(cards().map((c) => c.getAttribute('aria-label'))).toEqual([
      m.live_card_is_live_titled({ name: 'Name u1', title: 'A' }),
      m.live_card_is_live({ name: 'Asso asso-9' }),
    ]);
    cards()[1].click();
    expect(onOpen).toHaveBeenCalledWith(b);
  });

  it('follows the feed tab: "Organisations" lists association lives only, the others every live (owner, 2026-11-19)', async () => {
    const mine = item('l1', 'u1', null, { title: 'Perso' });
    const asso = item('l2', 'u2', 'asso-9');
    const { props } = render([{ kind: 'answered', lives: [mine, asso] }]);
    // @ts-expect-error the render helper's props are loosely typed
    props.feed = 'associations';
    await settle();
    expect(cards().map((c) => c.getAttribute('data-live-card-size'))).toEqual(['large']);
    expect(cards()[0].getAttribute('aria-label')).toBe(
      m.live_card_is_live({ name: 'Asso asso-9' })
    );
    for (const tab of ['foryou', 'all'] as const) {
      // @ts-expect-error as above
      props.feed = tab;
      await settle();
      expect(cards()).toHaveLength(2);
    }
    // @ts-expect-error as above
    props.feed = 'associations';
    await settle();
    expect(cards()).toHaveLength(1);
  });

  it('asks again at each feed refresh: a lost answer keeps the cards, a refusal removes them', async () => {
    const { load, props } = render([
      { kind: 'answered', lives: [item('l1', 'u1')] },
      { kind: 'kept' },
      { kind: 'hidden' },
    ]);
    await settle();
    expect(cards()).toHaveLength(1);
    props.refreshKey = 2;
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(1);
    props.refreshKey = 3;
    await settle();
    expect(document.querySelector('[data-live-feed-card]')).toBeNull();
  });

  it('re-reads the list every previewPeriodMs only while on screen in a visible page', async () => {
    vi.useFakeTimers();
    const answered = (): OpenLivesOutcome => ({ kind: 'answered', lives: [item('l1', 'u1')] });
    const { load, onScreen } = render(
      [answered(), answered(), answered(), answered(), answered(), answered()],
      15_000
    );
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    // Not on screen yet: no timer.
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(1);
    onScreen(true);
    await settle();
    // The mount read answered while NOT watched: the first watch owes its entry read.
    expect(load).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(load).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(load).toHaveBeenCalledTimes(4);
    // Scrolled away: the timer stops.
    onScreen(false);
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(4);
    // On screen again, but the page hidden: still nothing.
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    onScreen(true);
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(load).toHaveBeenCalledTimes(4);
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'visible' });
    document.dispatchEvent(new Event('visibilitychange'));
    await settle();
    // Watched AGAIN after being left: the entry read.
    expect(load).toHaveBeenCalledTimes(5);
    await vi.advanceTimersByTimeAsync(15_000);
    await settle();
    expect(load).toHaveBeenCalledTimes(6);
  });

  it('an on-screen mount reads ONCE: the answer arrives watched (owner, 2026-12-08)', async () => {
    vi.useFakeTimers();
    const { load } = render([{ kind: 'answered', lives: [item('l1', 'u1')] }], 15_000, {
      onScreenAtMount: true,
    });
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    // Well past any clock a guard could hold (the timer reads are not this test's concern).
    await vi.advanceTimersByTimeAsync(10_000);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
  });

  it('a mount while hidden that listed a live answers unwatched, so the first watch reads once more', async () => {
    vi.useFakeTimers();
    const { load, onScreen } = render(
      [
        { kind: 'answered', lives: [item('l0', 'u0')] },
        { kind: 'answered', lives: [item('l1', 'u1')] },
      ],
      15_000
    );
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    // Hours later, in a background tab that finally shows: the listed live may have ended.
    await vi.advanceTimersByTimeAsync(3_600_000);
    onScreen(true);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(1);
  });

  it('a QUIET account asks nothing between two feed loads: no timer, no entry read, no limits (owner web log 1.8.3)', async () => {
    vi.useFakeTimers();
    const { load, onScreen, fetchLimits } = render([{ kind: 'answered', lives: [] }], 10_000);
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    onScreen(true);
    await settle();
    await vi.advanceTimersByTimeAsync(3_600_000);
    onScreen(false);
    await settle();
    onScreen(true);
    await settle();
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(load).toHaveBeenCalledTimes(1);
    expect(fetchLimits).not.toHaveBeenCalled();
  });

  it('a live that goes on air is TOLD to a watched card: it reads at once and shows it', async () => {
    vi.useFakeTimers();
    const { load } = render(
      [
        { kind: 'answered', lives: [] },
        { kind: 'answered', lives: [item('l1', 'u1')] },
      ],
      15_000,
      { onScreenAtMount: true }
    );
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(cards()).toHaveLength(0);
    liveListChanged('frame');
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(1);
  });

  it('a FAILED read of an empty list is re-run by the link coming back, and by nothing else (no timer)', async () => {
    vi.useFakeTimers();
    const warn = vi.spyOn(console, 'warn');
    const { load } = render(
      [{ kind: 'kept' }, { kind: 'answered', lives: [item('l1', 'u1')] }],
      15_000,
      { onScreenAtMount: true }
    );
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('a read is owed'));
    await vi.advanceTimersByTimeAsync(3_600_000);
    expect(load).toHaveBeenCalledTimes(1);
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (connectivity as any).emitReconnect();
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(1);
    // Nothing is owed any more: a second reconnect asks nothing.
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    (connectivity as any).emitReconnect();
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('a change told while the FIRST read is still out is not lost when that read answers unwatched', async () => {
    vi.useFakeTimers();
    let release!: (o: OpenLivesOutcome) => void;
    const { load, onScreen } = render(
      [
        () => new Promise<OpenLivesOutcome>((r) => (release = r)),
        { kind: 'answered', lives: [item('l1', 'u1')] },
      ],
      15_000
    );
    await settle();
    liveListChanged('frame'); // told before the card ever read
    release({ kind: 'answered', lives: [] }); // an answer that predates the start
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    onScreen(true);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(1);
  });

  it('a change told while the place is not watched is read on the next watch, and not before', async () => {
    vi.useFakeTimers();
    const { load, onScreen } = render(
      [
        { kind: 'answered', lives: [] },
        { kind: 'answered', lives: [item('l1', 'u1')] },
      ],
      15_000
    );
    await settle();
    liveListChanged('socket-open');
    await settle();
    expect(load).toHaveBeenCalledTimes(1);
    onScreen(true);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(1);
  });

  it('a failed mount read leaves the first watch to read, so a live on air is shown', async () => {
    vi.useFakeTimers();
    const { load, onScreen } = render(
      [{ kind: 'kept' }, { kind: 'answered', lives: [item('l1', 'u1')] }],
      15_000
    );
    await settle();
    expect(cards()).toHaveLength(0);
    onScreen(true);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(1);
  });

  it('a live that STARTS while no card is drawn appears with no relaunch (alpha.6 oddity b), told by the server', async () => {
    vi.useFakeTimers();
    const { load, onScreen } = render(
      [
        { kind: 'answered', lives: [] },
        { kind: 'answered', lives: [item('l1', 'u1'), item('l2', 'u2')] },
      ],
      15_000
    );
    await settle();
    expect(document.querySelector('[data-live-feed-card]')).toBeNull();
    // The anchor exists with nothing on air: it is what the observer watches.
    expect(document.querySelector('[data-live-feed-anchor]')).not.toBeNull();
    onScreen(true);
    await settle();
    await vi.advanceTimersByTimeAsync(60_000);
    // Nothing on air, nothing asked: the start is TOLD, never polled for.
    expect(load).toHaveBeenCalledTimes(1);
    liveListChanged('frame');
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(cards()).toHaveLength(2);
    expect(
      document.querySelector('[data-live-feed-card]')?.getAttribute('data-live-feed-layout')
    ).toBe('carousel');
  });

  it('a live that ENDED while the place was not watched leaves the moment it is watched again (alpha.6 oddity a)', async () => {
    vi.useFakeTimers();
    const { load, onScreen } = render(
      [
        { kind: 'answered', lives: [item('l1', 'u1')] },
        { kind: 'answered', lives: [] },
      ],
      15_000,
      { onScreenAtMount: true }
    );
    await settle();
    expect(cards()).toHaveLength(1);
    expect(load).toHaveBeenCalledTimes(1);
    // Left, so no timer runs: only the ENTRY into the watched state AGAIN can read the end.
    onScreen(false);
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(load).toHaveBeenCalledTimes(1);
    onScreen(true);
    await settle();
    expect(load).toHaveBeenCalledTimes(2);
    expect(document.querySelector('[data-live-feed-card]')).toBeNull();
  });

  it('with no period in the limits, it refreshes with the feed only', async () => {
    vi.useFakeTimers();
    const { load, onScreen } = render([{ kind: 'answered', lives: [item('l1', 'u1')] }]);
    await settle();
    onScreen(true);
    await settle();
    onScreen(false);
    await settle();
    onScreen(true);
    await settle();
    await vi.advanceTimersByTimeAsync(120_000);
    // The two entry reads only (the hidden mount's, then the return): with no period there is no timer.
    expect(load).toHaveBeenCalledTimes(3);
  });
});
