import { notifNav } from '$lib/stores/notifNav.svelte';
import {
  chatDeepLinkRoute,
  landingAfterRefresh,
  landingRecovery,
  landingStep,
  selectionBelongsToRoute,
} from './notificationRouting';

describe('chatDeepLinkRoute', () => {
  it('routes channel targets to /communities', () => {
    expect(chatDeepLinkRoute('channel_ee943652-f5d0-4550-b74b-b781f8c4d84b')).toBe('/communities');
  });

  it('routes DM/group targets to /chat', () => {
    expect(chatDeepLinkRoute('5f4d0010-1234-4000-8000-000000000000')).toBe('/chat');
    expect(chatDeepLinkRoute('alice::bob')).toBe('/chat');
  });
});

describe('selectionBelongsToRoute', () => {
  const channel = 'channel_ee943652-f5d0-4550-b74b-b781f8c4d84b';
  const dm = '5f4d0010-1234-4000-8000-000000000000';

  it('keeps a channel deep-linked into /communities', () => {
    // The invite card, the invite link and a channel notification all publish this selection
    // right before navigating; the route-mode reset must not wipe it on arrival.
    expect(selectionBelongsToRoute(channel, 'communities')).toBe(true);
  });

  it('keeps a DM deep-linked into /chat', () => {
    expect(selectionBelongsToRoute(dm, 'chat')).toBe(true);
  });

  it('discards the previous tab selection on a genuine mode switch', () => {
    expect(selectionBelongsToRoute(channel, 'chat')).toBe(false);
    expect(selectionBelongsToRoute(dm, 'communities')).toBe(false);
  });

  it('treats no selection as nothing to preserve', () => {
    expect(selectionBelongsToRoute(null, 'communities')).toBe(false);
    expect(selectionBelongsToRoute('', 'chat')).toBe(false);
  });
});

describe('landingRecovery', () => {
  it('refreshes the communities for a channel it has never looked up', () => {
    // A just-accepted invitation is never in the loaded sidebar.
    expect(
      landingRecovery({
        isChannel: true,
        alreadyRefreshed: false,
        conversationSourcesSettled: true,
        workspacesLoading: false,
      })
    ).toBe('refresh');
  });

  it('waits instead of refreshing the same channel twice', () => {
    expect(
      landingRecovery({
        isChannel: true,
        alreadyRefreshed: true,
        conversationSourcesSettled: true,
        workspacesLoading: false,
      })
    ).toBe('wait');
  });

  // A killed start: the post-login load is running when the tap arrives, and it is the load that
  // will bring the target. Refreshing beside it printed `refreshing communities` twice for one tap
  // (Mi 9T, 2026-10-01) - the in-flight load settling re-runs the landing instead.
  it('waits for a community load already in flight instead of starting a second', () => {
    expect(
      landingRecovery({
        isChannel: true,
        alreadyRefreshed: false,
        conversationSourcesSettled: true,
        workspacesLoading: true,
      })
    ).toBe('wait');
  });

  it('waits for a DM while the conversations map is still being restored', () => {
    // Clearing the target here is what left a tapped message notification on an empty /chat:
    // the map is emptied and rebuilt wholesale by the IndexedDB restore.
    expect(
      landingRecovery({
        isChannel: false,
        alreadyRefreshed: false,
        conversationSourcesSettled: false,
        workspacesLoading: false,
      })
    ).toBe('wait');
  });

  it('abandons a DM absent from a settled map', () => {
    expect(
      landingRecovery({
        isChannel: false,
        alreadyRefreshed: false,
        conversationSourcesSettled: true,
        workspacesLoading: false,
      })
    ).toBe('abandon');
  });

  it('waits for a DM while a source that can still create it is running', () => {
    // THE FIRST-CONTACT TAP, and the reason this input is not called `conversationsRestored` any
    // more. The IndexedDB restore finishes first and `consumeFcmCache` runs after it; the
    // placeholder for a group joined in the background is written by the SECOND of those. Reading
    // the restore alone, the landing abandoned a target that appeared milliseconds later, and the
    // notification opened the app on nothing - reported from production on 2026-09-08.
    expect(
      landingRecovery({
        isChannel: false,
        alreadyRefreshed: false,
        conversationSourcesSettled: false,
        workspacesLoading: false,
      })
    ).toBe('wait');
  });
});

describe('landingAfterRefresh', () => {
  it('retries when the refresh never ran', () => {
    // The communities loader declines while one is already in flight, so a join racing the
    // startup load would otherwise wait forever for a refresh nobody performed.
    expect(landingAfterRefresh({ refreshRan: false, targetLoaded: false })).toBe('retry');
  });

  it('waits for the effect to select a target the refresh brought in', () => {
    expect(landingAfterRefresh({ refreshRan: true, targetLoaded: true })).toBe('wait');
  });

  it('retries instead of abandoning when the refresh itself failed', () => {
    // The list was never fetched, so its silence says nothing about the target. Abandoning here
    // would lose a legitimate channel to one dropped request.
    expect(
      landingAfterRefresh({ refreshRan: true, targetLoaded: false, refreshFailed: true })
    ).toBe('retry');
  });

  it('abandons a channel still unknown after a real refresh', () => {
    // Revoked access or a deleted community: holding the target would keep the selection
    // watchdog off a conversation that is never coming back.
    expect(landingAfterRefresh({ refreshRan: true, targetLoaded: false })).toBe('abandon');
  });
});

describe('landingStep', () => {
  it('asks for the route when the target page is not the one on screen', () => {
    expect(landingStep({ arrived: false, routeAlreadyRequested: false })).toBe('route');
  });

  it('NEVER SELECTS WHILE A NAVIGATION IS STILL IN FLIGHT - the Back button is what this protects', () => {
    // Selecting pushes a history overlay entry, and the root layout drains that stack in
    // `beforeNavigate`. Selecting here would hand the entry to the very navigation this landing
    // started, which pops it and leaves the `pushState` behind as a ghost - and Back then walks the
    // ghost chain out of the app instead of stepping back through it. Measured on a handset: ONE
    // Back press left the app, where the same conversation opened by hand stepped conversation ->
    // list -> posts -> exit.
    expect(landingStep({ arrived: false, routeAlreadyRequested: true })).toBe('await-arrival');
  });

  it('asks for the route ONCE - a second ask is a second history entry, so a second Back press', () => {
    const first = landingStep({ arrived: false, routeAlreadyRequested: false });
    const second = landingStep({ arrived: false, routeAlreadyRequested: true });
    expect(first).toBe('route');
    expect(second).not.toBe('route');
  });

  it('selects the moment the router says this page IS the target page', () => {
    expect(landingStep({ arrived: true, routeAlreadyRequested: true })).toBe('select');
    // Already on the right page when the target arrives - a tap while the chat list is open. There
    // is nothing to navigate to, so there is no navigation to race.
    expect(landingStep({ arrived: true, routeAlreadyRequested: false })).toBe('select');
  });
});

describe('a repeat tap on the same conversation is a new landing', () => {
  // Mirrors the landing effect in ChatBackgroundService: route-once is keyed on `notifNav.landing`.
  const route = (state: { routed: number }, arrived: boolean) => {
    const step = landingStep({
      arrived,
      routeAlreadyRequested: state.routed === notifNav.landing,
    });
    if (step !== 'await-arrival') state.routed = notifNav.landing;
    return step;
  };

  it('tap A -> land -> navigate away -> tap A again ROUTES', () => {
    const state = { routed: -1 };
    notifNav.navigate('5f4d0010-1234-4000-8000-000000000000', 'tap');
    expect(route(state, false)).toBe('route');
    expect(route(state, true)).toBe('select'); // landed on /chat
    expect(route(state, false)).toBe('await-arrival'); // user walked to /posts: no pull back
    notifNav.navigate('5f4d0010-1234-4000-8000-000000000000', 'tap'); // same id, new tap
    expect(route(state, false)).toBe('route');
  });
});
