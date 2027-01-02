<script lang="ts">
  import { appPathFromPathname, internalPath, isReportingPath } from '$lib/utils/internalPath';
  import { forgetAvatarOutage } from '$lib/utils/userAvatarCache';
  import { resolve } from '$app/paths';
  import '../app.css';
  import { pageScrollPaddingClass } from '$lib/components/layout/pageScrollPadding';
  import { ensureMyAssociations, retryFailedMyAssociationsProbe } from '$lib/associations/api';
  import { startCampusGrid } from '$lib/grid/campusGrid.svelte';
  import { followAdminQueueCounts } from '$lib/admin/adminQueueCounts.svelte';
  import { installedStaleBuildRecovery } from '$lib/utils/staleBuild';
  import { unloadPromptAllowed } from '$lib/navigation/unloadPrompt';
  import { afterNavigate, beforeNavigate, goto, onNavigate, preloadData } from '$app/navigation';
  import {
    onArrivedAtEntry,
    onLeavingEntry,
    onNavigatingToEntry,
  } from '$lib/navigation/navigationMemory';
  import { cancelRestore } from '$lib/navigation/scrollMemory';
  import { initMenuBack } from '$lib/navigation/menuBack';
  import { preloadRouteCodeOnce } from '$lib/navigation/routeCodePreload';
  import { onMount, tick, untrack } from 'svelte';
  import { enforceMediaCacheCap } from '$lib/utils/mediaCacheLedger';
  import { readyOnFirstNavigation } from '$lib/navigation/routerReady';
  import { themeStore } from '$lib/stores/themeStore.svelte';
  import SectionBackdrop from '$lib/components/layout/SectionBackdrop.svelte';
  import { backdropOf, hasReadingSurfaces } from '$lib/backdrop/backdropSection';
  import { attachBackdropQueries, backdropState } from '$lib/backdrop/backdropStore.svelte';
  import ChatBackgroundService from '$lib/components/layout/ChatBackgroundService.svelte';
  import OwedWritesService from '$lib/components/layout/OwedWritesService.svelte';
  import CallBanner from '$lib/components/layout/CallBanner.svelte';
  import Navbar from '$lib/components/navigation/Navbar.svelte';
  import MobileHeader from '$lib/components/navigation/MobileHeader.svelte';
  import AppSidebar from '$lib/components/navigation/AppSidebar.svelte';
  import BottomNav from '$lib/components/navigation/BottomNav.svelte';
  import { mailTabVisible } from '$lib/mail/mailClient.svelte';
  import { isFullScreenPlace, resolveActivePlaceId } from '$lib/navigation/places';
  import { watchPlaceSeen } from '$lib/navigation/placeBadge.svelte';
  import NativeTabBar, { nativeTabBar } from '$lib/components/navigation/NativeTabBar.svelte';
  import { screenCover } from '$lib/actions/coversScreen.svelte';
  import { isAndroidTauriRuntime, isIosTauriRuntime } from '$lib/utils/appVersion';
  import { watchPendingSaveOutcome } from '$lib/utils/pendingSaveOutcome';
  import { watchLongTasks } from '$lib/utils/longTaskWatch';
  import {
    askCallChannelDndIfOwed,
    DND_REGRANT_TOAST_MS,
    releaseCallServiceOfPreviousPage,
  } from '$lib/mobile/androidCallService';
  import { showToast } from '$lib/stores/toast.svelte';
  import { releaseIosProximityOfPreviousPage } from '$lib/mobile/iosCallProximity';
  import { releaseIosIdleTimerOfPreviousPage } from '$lib/mobile/screenAwake';
  import { setPrivacyScreen } from '$lib/mobile/privacyScreen';
  import { initScreenOrientation } from '$lib/mobile/screenOrientation.svelte';
  import { initCameraHardware } from '$lib/mobile/cameraHardware.svelte';
  import { attachDeviceVolumeBridge } from '$lib/mobile/deviceVolumeBridge';
  import {
    clearEdgeExclusionsForNewDocument,
    excludeLeftEdgeOver,
    wantsTabLeftEdgeExclusion,
  } from '$lib/mobile/edgeGestureExclusion';
  import ToastContainer from '$lib/components/ui/ToastContainer.svelte';
  import ConfirmDialog from '$lib/components/shared/ConfirmDialog.svelte';
  import AnnouncementModal from '$lib/components/shared/AnnouncementModal.svelte';
  import GuideOverlay from '$lib/components/guidance/GuideOverlay.svelte';
  import { page } from '$app/state';
  import {
    initHistoryOverlayStack,
    drainHistoryOverlayStack,
  } from '$lib/utils/historyOverlayStack';
  import {
    refreshAppVersionCheck,
    getAppVersionCheck,
    isBelowMinClientVersion,
  } from '$lib/stores/appVersionCheck.svelte';
  import { watchVersionReturns } from '$lib/stores/versionReturn';
  import { connectivity } from '$lib/stores/connectivity.svelte';
  import BootGate from '$lib/components/layout/BootGate.svelte';
  import { bootSessionBlocks } from '$lib/stores/bootSession.svelte';
  import { appLockHeldForCall } from '$lib/stores/callAnswerUnlock.svelte';
  import PlatformGateOverlay from '$lib/components/shared/PlatformGateOverlay.svelte';
  import AccountSuspendedOverlay from '$lib/components/shared/AccountSuspendedOverlay.svelte';
  import IdentitySplitOverlay from '$lib/components/shared/IdentitySplitOverlay.svelte';
  import MaintenanceAdminBanner from '$lib/components/shared/MaintenanceAdminBanner.svelte';
  import {
    currentUserId,
    isAssociationSuperAdmin,
    isContentModerator,
    isEventValidator,
    isGlobalAdmin,
  } from '$lib/stores/user';
  import { feedStoreAccess } from '$lib/posts/feedStore';
  import { unlockUnattendedFor } from '$lib/stores/unlockPath.svelte';
  import { followPeerNames } from '$lib/utils/users/followPeerNames.svelte';
  import { bindLocalCopies } from '$lib/localCopies/localCopyStore.svelte';
  import { accountLiveness, clearAuthLocally } from '$lib/stores/auth';
  import { honourOwedNotificationErase } from '$lib/sharing/shareTargetsNative';
  import { startDeletedAccountGuards } from '$lib/utils/deletedAccountGuards';
  import MlsFatalErrorBanner from '$lib/components/shared/MlsFatalErrorBanner.svelte';
  import PublishQueueBanner from '$lib/components/posts/PublishQueueBanner.svelte';
  import { startPublishQueue, stopPublishQueue } from '$lib/posts/publishQueue/publishQueue.svelte';
  import { followBirthdaysToday } from '$lib/birthdays/birthdaysToday.svelte';
  import { startFormDraftResend, stopFormDraftResend } from '$lib/forms/draftResend';
  import ConnectionAnnouncer from '$lib/components/shared/ConnectionAnnouncer.svelte';
  import LeaveInAppBrowser from '$lib/components/shared/LeaveInAppBrowser.svelte';
  import { inAppBrowserGuard } from '$lib/mobile/inAppBrowserGuard';
  import { getKeyboardViewport, initKeyboardViewport } from '$lib/stores/keyboardViewport.svelte';
  import { syncNativeGround, syncNativeGroundAfterTransitions } from '$lib/stores/nativeGround';
  import {
    classifySwipeRelease,
    bindSwipeNavTouchListeners,
    standDownForDndDrag,
    createSwipeNavGestureState,
    isSwipeNavActive,
    isSwipeNavArmed,
    isSwipeNavViewport,
    shouldIgnoreSwipeTarget,
    swipeDragResistancePx,
    transformTranslateXPx,
    swipeDestinationDrawsBar,
    swipeNavSlideOriginPx,
    swipeNavTargetHref,
    swipeNavTransitionMs,
    updateSwipeNavGesture,
    type SwipeNavDirection,
    type SwipeNavGestureState,
  } from '$lib/utils/swipeNavigation';
  import { onTouchGestureEnd } from '$lib/utils/touchGestureEnd';
  import { installPressedClickGuard } from '$lib/utils/pressedClickGuard';
  import { installKeyboardMediaDispatcher } from '$lib/utils/keyboardMedia';
  import { claimTouchMove } from '$lib/utils/touchClaim';
  import { hasActiveTextSelection, onTextSelectionActive } from '$lib/utils/textSelection';
  import { onViewportChange, SWIPE_NAV_QUERY } from '$lib/utils/viewport';

  import { globalSession, globalConvs } from '$lib/stores/globalChatSingleton.svelte';
  import { onlineSessionUser } from '$lib/composables/session/onlineSessionUser';
  import { startPushService } from '$lib/services/PushNotificationService';
  import { sessionPushAuth } from '$lib/services/sessionPushAuth';
  import { setTabUnread, startTabIndicator } from '$lib/stores/tabIndicator';
  import { totalUnreadMessages } from '$lib/utils/unreadTotal';
  import SeoHead from '$lib/components/seo/SeoHead.svelte';
  import { purgeRetiredAvatarCache } from '$lib/utils/userAvatarCache';
  import { dropRetiredKlipyCustomerId } from '$lib/utils/chat/retiredKlipyCustomerId';
  import { drainOwedDmReadMarksOnOutbox } from '$lib/utils/chat/messaging';
  import { publishTextZoom, followIosDynamicType } from '$lib/utils/textZoom';
  import { m } from '$lib/paraglide/messages';
  import { postNotifStore } from '$lib/stores/postNotifStore.svelte';
  import { Log } from '$lib/utils/Log';
  import { loadTranscriptErasure } from '$lib/transcription/voiceTranscriptLoader';
  import { TAB_FADE_CLASS, shouldFadeTabEntry } from '$lib/navigation/tabFade';

  let { children } = $props();

  const pathname = $derived(page.url.pathname);
  // The tabs' "seen" baselines follow the place on screen (yellow dot, owner 2026-12-08).
  watchPlaceSeen(() => resolveActivePlaceId(pathname));
  /** Read once: the platform does not change under a running app. */
  const isIosApp = isIosTauriRuntime();
  // No app chrome on a page a visitor without an account reads: login, the legal pages, and a
  // public form's guest page (`/f/`), whose sidebar and tabs would all lead to a login screen.
  // A META IN-APP BROWSER GETS NOTHING OF THE APP (owner decision of 2026-11-25). The server answers
  // its page requests with the shared interstitial; this guard is the same refusal wherever that
  // answer was skipped - `@app_shell` (frontend-ssr down) AND dev's Cloudflare cache until its bypass
  // rule exists - so it is load-bearing (`$lib/mobile/inAppBrowserGuard`). Captured by the root load
  // first. While it holds, every effect below that starts something (a session, push, the publish
  // queue, birthdays, the draft resend, the admin counts) stays off: the app's own WebView carries no
  // Meta token, so it never matches. docs/wiki/frontend/leaving-in-app-browsers.md.
  const inAppBrowser = inAppBrowserGuard();

  const isLoginPage = $derived(
    pathname === '/login' ||
      pathname.startsWith('/legal') ||
      pathname.startsWith('/f/') ||
      pathname === '/q' ||
      isReportingPath(pathname)
  );

  /** The session question is open: no page is mounted (it would fetch with no token), `BootGate` speaks. */
  const bootBlocked = $derived(bootSessionBlocks(pathname));

  // The decorated backdrop (owner, 2026-12-18 and 2026-12-19): a tint on every signed-in page, drawn only
  // while the setting and the platform's reduce-motion / reduce-transparency options allow it. The cards
  // of the pages one reads go translucent over it; the pages one fills in or administers stay opaque.
  attachBackdropQueries();
  const backdropPage = $derived(backdropState.active ? backdropOf(pathname) : null);
  const backdropSection = $derived(backdropPage?.section ?? null);
  const backdropSurfaces = $derived(hasReadingSurfaces(backdropPage) ? 'translucent' : null);
  // Logged on a CHANGE only (an effect re-runs when what it reads changes), never per evaluation.
  $effect(() => {
    Log.d(
      'BACKDROP',
      `section=${backdropSection ?? 'none'} surfaces=${backdropSurfaces ?? 'opaque'}`
    );
  });

  /**
   * A SESSION OPENED FOR A CALL ANSWERED ON THE RING, WITH THE APP LOCK STILL OWED (owner decision of
   * 2026-12-05, `stores/callAnswerUnlock.svelte.ts`). THIS IS THE BOUNDARY: no page, no navigation,
   * no feed and no community list is MOUNTED while it holds - not hidden under the keypad, absent -
   * so Back, a deep link, a notification tap or the call's end can only ever land on the keypad. The
   * banner column stays: the call's own bar is the one thing of the session that may be on screen.
   */
  const heldForCall = $derived(appLockHeldForCall());

  const showMaintenanceAdminBanner = $derived.by(() => {
    const info = getAppVersionCheck();
    return !isBelowMinClientVersion() && info?.maintenance.enabled === true && isGlobalAdmin();
  });

  // The root layout is created once per document and before any page reports a band, so this is
  // the point where a reload drops the bands the previous document declared.
  clearEdgeExclusionsForNewDocument();

  // Hide BottomNav and remove its padding from the composer when a conversation
  // is open on mobile (only relevant on the chat / communities routes).
  const isMobileConvoOpen = $derived(
    (pathname === '/chat' || pathname === '/communities') && globalConvs.mobileView === 'chat'
  );

  $effect(() => {
    document.documentElement.classList.toggle('mobile-convo-open', isMobileConvoOpen);
    return () => document.documentElement.classList.remove('mobile-convo-open');
  });

  // THE CAMERA IS THE WHOLE SCREEN (CanaReels, C5): no header, no tab bar - its preview IS the page,
  // as Instagram's is. Unlike an open conversation it does NOT stand the swipe down: the camera is a
  // swipe place, and swiping left from it is how the member goes back to the feed.
  const isFullScreen = $derived(isFullScreenPlace(pathname));

  $effect(() => {
    document.documentElement.classList.toggle('fullscreen-place-open', isFullScreen);
    return () => document.documentElement.classList.remove('fullscreen-place-open');
  });

  const keyboardViewport = $derived(getKeyboardViewport());
  const isKeyboardOpen = $derived(keyboardViewport.isOpen);

  /** The web tab bar is mounted (everywhere but the iOS app, whose bar is native). */
  const showBottomNav = $derived(
    !isKeyboardOpen && !isLoginPage && !isMobileConvoOpen && !isFullScreen && !heldForCall
  );

  // THE GROUND UNDER THE WEBVIEW FOLLOWS THE BOTTOM SURFACE (`nativeGround.ts`): a ground posted for
  // one surface outlived it - a conversation's grey under the feed's white bar (2026-11-26). Each
  // change of what is drawn at the bottom edge re-reads it; an unchanged colour is not re-posted.
  $effect(() => {
    void themeStore.isDark;
    syncNativeGroundAfterTransitions('theme');
  });
  $effect(() => {
    void showBottomNav;
    syncNativeGround('bottom-bar');
  });
  $effect(() => {
    void bootBlocked;
    syncNativeGround('boot-gate');
  });

  beforeNavigate(({ from, to, shallow, type, cancel }) => {
    // A tab left behind by a deploy (a lazy module failed and the server serves another build) loads
    // the new build with this very navigation, once per build (`staleBuild.takeNavigationReload`).
    // Only a link or a goto that changes the page: a hash-only link stays on this document, so it
    // must not spend the once-per-build guard, and Back/Forward (`popstate`) is left to Kit.
    if (
      to &&
      !shallow &&
      (type === 'link' || type === 'goto') &&
      !(
        from &&
        from.url.origin === to.url.origin &&
        from.url.pathname + from.url.search === to.url.pathname + to.url.search
      )
    ) {
      // THE ONE UNLOAD-PROMPT GATE (`unloadPrompt.ts`, `unloadPrompt.callSites.test.ts`): a departure
      // that prompts are suppressed for (a sign-out) is never held by this load. A reader with unsaved
      // work still gets the ONE prompt: `assign` raises `beforeunload`, which only the gate's own
      // listener answers.
      if (!unloadPromptAllowed()) return;
      if (installedStaleBuildRecovery()?.takeNavigationReload()) {
        cancel();
        window.location.assign(to.url.href);
        return;
      }
    }
    // The entry being left keeps its offset for a Back to it (`lib/navigation/navigationMemory.ts`,
    // which ignores a shallow navigation of any type itself).
    onLeavingEntry({ type, shallow, from, to }, pageScrollWrap?.scrollTop ?? 0, pageScrollWrap);
    if (shallow && type === 'goto') return;
    // A membership probe that failed is owed one retry on the next navigation (never a timer).
    void retryFailedMyAssociationsProbe();
    drainHistoryOverlayStack();
    const fromPath = from?.url.pathname ?? '';
    const toPath = to?.url.pathname ?? '';
    const leavingMessaging = fromPath === '/chat' || fromPath === '/communities';
    const enteringMessaging = toPath === '/chat' || toPath === '/communities';
    if (leavingMessaging && enteringMessaging && fromPath !== toPath) {
      globalConvs.selectedContact = null;
      globalConvs.sendError = '';
    }
  });

  onMount(() => {
    // The bundle parsed and the layout is up: tell the old-WebView guard of app.html: it stops watching and
    // removes its update screen if one was drawn (mobile.md, the old Android System WebView section).
    window.__canariWebViewGuard?.mounted();
    // Nothing else starts under the in-app browser screen: no queue, no listener, no session.
    if (inAppBrowser) return;
    // A click goes to the component the press began on, never to what a layout change put under it.
    const disposePressedClickGuard = installPressedClickGuard();
    // A GIF committed by the soft keyboard goes to the focused composer, or the member is told it
    // cannot go there: one owner for the whole app (utils/keyboardMedia.ts).
    const disposeKeyboardMedia = installKeyboardMediaDispatcher();
    // The campuses and formations are data (WP-D1b): the kept copy at once, the server's answer after.
    startCampusGrid();
    // What became of a save the OS killed the app behind (the picker outlived the process), told once.
    const disposePendingSaveOutcome = watchPendingSaveOutcome();
    // Every main-thread stall of 250 ms or more is said with its start, so a log names the phase it fell in.
    const stopLongTaskWatch = watchLongTasks();
    // A stored transcript lives and dies with its message, so the erasure watches every message write
    // from the START of the app, not from the first transcript block that mounts (null while the
    // feature is not compiled in: nothing was ever stored, and none of it is in the build).
    void loadTranscriptErasure?.().then((wiring) => wiring.ensureTranscriptErasure());
    // A page that has just loaded holds no call: an ongoing-call service still up is the orphan of
    // the page before it (a reload mid-call). Once per page load (WP-C-BG-A).
    if (isAndroidTauriRuntime()) {
      releaseCallServiceOfPreviousPage(window);
    }
    // Its iOS twins: the proximity sensor and the idle timer (a call's or a live's) a reloaded page
    // may have left set.
    if (isIosTauriRuntime()) releaseIosProximityOfPreviousPage();
    if (isIosTauriRuntime()) releaseIosIdleTimerOfPreviousPage();
    // And the privacy screen the referents' space of the previous page may have left held.
    setPrivacyScreen(false);
    // And the orientation a video or camera screen of the previous page may have left turned.
    const teardownOrientation = initScreenOrientation();
    // And the camera's volume-key and sensor flag a camera of the previous page may have left armed.
    initCameraHardware();
    themeStore.init();
    // The phone's media volume, when its shell reports it: a device at 0 shows the speaker struck.
    const detachDeviceVolume = attachDeviceVolumeBridge();
    // A device already over the media cache's cap comes under it now, not at its next download (the
    // cache is device-wide, so no account is needed). Never throws; says one line only if it evicts.
    void enforceMediaCacheCap();
    startTabIndicator();
    publishTextZoom();
    const disposeDynamicType = followIosDynamicType(isIosApp);

    // Dismiss the inline splash screen (see app.html) once the first frame is rendered.
    // tick() ensures SvelteKit has completed its initial render before we fade out.
    void tick().then(() => {
      const splash = document.getElementById('canari-splash');
      if (splash) {
        splash.classList.add('done');
        // `done` lets hits through the fading splash, so the bottom edge reads the page under it.
        syncNativeGround('splash-done');
        setTimeout(() => splash.remove(), 450);
      }
    });

    // The iOS app has no system Back (no back-forward swipe in its WKWebView): its overlays are
    // closed by the app's own edge swipe, and no history entry is written for them.
    const teardownHistory = initHistoryOverlayStack({ systemBack: !isIosTauriRuntime() });
    const teardownMenuBack = initMenuBack();
    const teardownKeyboard = initKeyboardViewport();

    // Reclaim the avatar bucket this client no longer writes. Idempotent, and free once it is gone.
    void purgeRetiredAvatarCache();
    // A sign-out the app did not live to finish still owes the erase of what the message
    // notifications handed the system (`honourOwedNotificationErase`). Nothing when none is owed.
    void honourOwedNotificationErase('launch');
    // The per-install id older builds sent to KLIPY with every GIF search (`retiredKlipyCustomerId.ts`).
    dropRetiredKlipyCustomerId();
    // A DM read mark a killed process still owed goes to the outbox the moment one is registered,
    // whatever route the app opens on (`flushOwedDmReadMarks`).
    const stopOwedDmMarkDrain = drainOwedDmReadMarksOnOutbox(() => globalSession.userId || null);
    // A wipe a deleted account is still owed, and a deletion announced by another tab.
    const stopDeletedAccountGuards = startDeletedAccountGuards(accountLiveness, {
      currentUserId,
      endSession: async (userId) => {
        await clearAuthLocally();
        await globalSession.releaseDeletedAccount(userId);
        await goto(resolve('/login'), { replace: true });
      },
    });

    const onVersionCheckTrigger = () => void refreshAppVersionCheck();
    void refreshAppVersionCheck();
    // ONE read per return to the app (focus, visibility and the shell's edge are one event).
    const stopVersionReturns = watchVersionReturns(onVersionCheckTrigger);
    window.addEventListener('online', onVersionCheckTrigger);
    // THE `online` EVENT FIRES BEFORE THE REACHABILITY PROBE HAS RESTORED THE LINK, so its refresh ran
    // offline and asked nothing. The reconnect is the event that settles it (no timer).
    const stopVersionReconnect = connectivity.onReconnect(onVersionCheckTrigger);

    return () => {
      cancelRestore(); // a restore left running would keep its document key listener
      disposePressedClickGuard();
      disposeKeyboardMedia();
      disposePendingSaveOutcome();
      stopLongTaskWatch();
      stopOwedDmMarkDrain();
      stopDeletedAccountGuards();
      disposeDynamicType();
      teardownHistory();
      teardownMenuBack();
      teardownKeyboard();
      teardownOrientation();
      detachDeviceVolume();
      stopVersionReturns();
      window.removeEventListener('online', onVersionCheckTrigger);
      stopVersionReconnect();
    };
  });

  // ── Auth guard ─────────────────────────────────────────────────────────────
  $effect(() => {
    if (typeof document === 'undefined') return;
    document.documentElement.classList.toggle('keyboard-open', isKeyboardOpen);
  });

  // ── The unread signal a backgrounded tab has without a permission ────────────────
  // Unconditional on purpose. The web `Notification` is the only other out-of-page signal and it
  // needs a permission the browser spends the FIRST message asking for, so a user who declines had
  // nothing at all. The title and the icon ask nobody. Logged-out means no conversations to count,
  // never a stale badge left over from the last session.
  $effect(() => {
    setTabUnread(
      globalSession.isLoggedIn ? totalUnreadMessages(globalConvs.conversations.values()) : 0
    );
  });

  // ── The device's own names, read before the network (slow-link chantier, 2026-11-11) ──────
  // The directory opens with the SAME gate as the feed's stored pages: the account on screen, its
  // device key, an unlocked session. While no key is in hand it is closed and rows wait as before.
  const localAccess = () =>
    feedStoreAccess({
      currentUserId: currentUserId(),
      sessionUserId: globalSession.userId,
      deviceKeyB64: globalSession.deviceKeyB64,
      isLoggedIn: globalSession.isLoggedIn,
      unattendedFor: unlockUnattendedFor(),
    });
  // BEFORE ANY CHILD'S EFFECT: the feed waits on the names read this starts (`followPeerNames`).
  followPeerNames(localAccess);
  // The notification list and the profiles already opened, under the same gate and the same epoch.
  $effect(() => bindLocalCopies(localAccess()));

  // ── The calls channel's Do Not Disturb ask (Android, Canari's ring, 2026-11-01) ──────
  // Once the user is IN - logged in and past the PIN - never on the login screen, once per page load.
  let dndAskDone = false;
  $effect(() => {
    if (inAppBrowser || dndAskDone || !isAndroidTauriRuntime() || !globalSession.isLoggedIn) return;
    dndAskDone = true;
    void askCallChannelDndIfOwed(window, (message, action, onClose) =>
      showToast(message, 'error', { durationMs: DND_REGRANT_TOAST_MS, action, onDismiss: onClose })
    );
  });

  // ── The admin queues' pending counts (owner, 2026-11-18) ───────────────────────────
  // Followed while the session's account holds an admin tier - the same four `/admin` admits on
  // (`ensureMayOpenAdmin`), read from the REACTIVE tier stores, so a tier published late (a
  // membership probe retried after a failure) starts following and a lost one stops it; a member is
  // asked nothing. The membership probe is warmed once per account so the BDE tiers get published.
  const adminCountsAccount = $derived(inAppBrowser ? null : onlineSessionUser(globalSession));
  const followsAdminCounts = $derived(
    !!adminCountsAccount &&
      (isGlobalAdmin() || isAssociationSuperAdmin() || isContentModerator() || isEventValidator())
  );
  $effect(() => {
    if (adminCountsAccount) void ensureMyAssociations();
  });
  $effect(() => {
    if (!followsAdminCounts) return;
    return followAdminQueueCounts(() => globalSession.isWsConnected);
  });

  // ── Push notification init ───────────────────────────────────────────────────
  $effect(() => {
    // Wait until the session is fully established (logged in + user info + online).
    if (!inAppBrowser && onlineSessionUser(globalSession)) {
      // Small delay lets the Android Activity bind to the UI before the native permission prompt.
      const timer = setTimeout(() => {
        startPushService(
          // The delivery service's own base URL, the one every other caller passes. It is never empty
          // (`deliveryUrl()`: the page's origin in a browser, the baked `VITE_DELIVERY_URL` in Tauri),
          // so the production origin that used to stand behind it here was a fallback that could
          // only ever have sent a dev or local build's push registration to production.
          globalSession.historyBaseUrl,
          sessionPushAuth,
          globalSession.myDeviceId
        ).catch((err) => console.error('[Push] Init error:', err));
      }, 500);

      return () => clearTimeout(timer);
    }
  });

  // -- The background publish queue: the signed-in account's queued posts go on being sent -----
  // Started once the session is up (its requests need the token), stopped at sign-out; what it holds
  // stays on the device, so the account's next sign-in resumes it (`posts/publishQueue`).
  $effect(() => {
    const userId = !inAppBrowser && globalSession.isLoggedIn ? globalSession.userId : null;
    if (userId) startPublishQueue(userId);
    else stopPublishQueue();
  });

  // -- A notice is seen when its page is: its bell row is read, its system banner goes -------
  // ONE mechanism for every kind with a page (`postNotifStore.seeRoute`, docs/wiki/notice-seen.md);
  // keyed on the path and the session, so a cold start into a deep link counts once signed in.
  $effect(() => {
    if (inAppBrowser || !globalSession.isLoggedIn) return;
    const path = pathname;
    // Untracked: the store's own reads must not re-run this on every poll.
    void untrack(() => postNotifStore.seeRoute(path)).catch((e: unknown) => {
      Log.w('notifications', `seeing ${path} failed: ${String(e)}`);
    });
  });

  // -- Today's birthdays: the ring every avatar draws (docs/wiki/birthdays.md) -----------------
  // Asked once the session is up and on every return to the foreground; forgotten at sign-out.
  $effect(() => {
    const userId = !inAppBrowser && globalSession.isLoggedIn ? globalSession.userId : null;
    if (userId) return followBirthdaysToday(userId);
  });

  // -- The forms' device copies: edits a closed editor left unsent reach the server -------------
  // Once the session is up; again at each `online`.
  $effect(() => {
    const userId = !inAppBrowser && globalSession.isLoggedIn ? globalSession.userId : null;
    if (userId) startFormDraftResend(userId);
    else stopFormDraftResend();
  });

  // -- The banner column's height, published so the floating cards can follow it ------------
  let bannerColumn = $state<HTMLDivElement | null>(null);

  /**
   * Publishes the banner column's measured height as `--app-banner-height`, which `app.css` folds
   * into `--app-content-top` - the single expression the nav rail, its hover scrim, the right-hand
   * drawers and the side panels all position against.
   *
   * WHY IT IS MEASURED AND NOT COUNTED. Every one of those cards is `position: fixed` against the
   * window, so none of them can see that a banner has pushed the brand bar down; and the height to
   * push them by is not derivable - it depends on how many banners are up, on how the text wrapped,
   * and on the viewport width. A constant per banner would be a fourth copy of a number that has
   * already drifted five ways. The observer answers with the height that is actually on screen.
   */
  $effect(() => {
    const column = bannerColumn;
    if (!column) return;
    const publish = () => {
      const height = Math.ceil(column.offsetHeight);
      document.documentElement.style.setProperty('--app-banner-height', `${height}px`);
      // The phone header paints the status strip above it only while nothing sits between them.
      document.documentElement.toggleAttribute('data-banner-up', height > 0);
    };
    publish();
    const ro = new ResizeObserver(publish);
    ro.observe(column);
    return () => {
      ro.disconnect();
      document.documentElement.style.removeProperty('--app-banner-height');
      document.documentElement.removeAttribute('data-banner-up');
    };
  });

  // ── Swipe navigation (mobile only) ────────────────────────────────────────
  let appShell = $state<HTMLDivElement | null>(null);
  let pageScrollWrap = $state<HTMLDivElement | null>(null);
  let swipeGesture = $state<SwipeNavGestureState | null>(null);
  let swipeEnterClass = '';

  /**
   * THE RELEASE HANDS THIS TO `onNavigate`, AND IT IS THE ONLY THING THAT TELLS A SWIPE FROM A TAP
   * ON THE BOTTOM BAR. Both reach the router through `goto`, and only the swipe may take over the
   * navigation's rendering; a tab tapped in the nav must still swap instantly. Plain `let`, not
   * `$state`: nothing renders from it, it is read once by the hook it was written for and cleared
   * there, and a reactive read would tie the hook to a render it does not run inside.
   */
  /** Set by `onNavigate`: the navigation now settling is a swipe, which slides instead of fading. */
  let navWasSwipe = false;
  let swipeNavSlide: { direction: SwipeNavDirection; href: string } | null = null;

  /**
   * The neighbour asked for as soon as the gesture locks horizontal, so the page has its data by
   * the time the finger lets go - one `preloadData` per destination per gesture, which is what
   * makes the `goto` below resolve inside the same animation instead of after it.
   */
  let swipeNavPreloadedHref: string | null = null;

  /**
   * The viewport half of arming, held as STATE because a `matchMedia` read answers once and never
   * again. The same shape `ChatArea` and `ChatComposer` already use for their own question.
   */
  let swipeNavViewport = $state(false);
  $effect(() => {
    swipeNavViewport = isSwipeNavViewport();
    return onViewportChange(SWIPE_NAV_QUERY, (matches) => {
      swipeNavViewport = matches;
    });
  });

  /**
   * The bar's gates, read the way `BottomNav` and `NativeTabBar` read them, so the swipe walks the
   * places the bar draws (Mail included while its gate is open) and re-orders with it.
   */
  // Only the bars call `watchMailTab()`; the layout merely READS the gate. Harmless: the swipe is
  // armed on a tab route, where a bar is mounted and already watching, and until the gate has been
  // read it is shut, which is exactly what the bar draws too.
  const swipeGates = $derived({ mail: mailTabVisible() });

  /** Whether this screen can swipe at all - `isSwipeNavArmed` owns the reasoning. */
  const swipeNavArmed = $derived(isSwipeNavArmed(pathname, swipeNavViewport, swipeGates));

  // A TAB'S LEFT EDGE IS THE SECTION SWIPE'S, NOT ANDROID'S BACK (Mi 9T, 2026-10-21: a swipe
  // started in the left 30 CSS px was taken as Back, 8 of 8 on the feed; owner 2026-10-24: on every
  // tab root). Declared only while the swipe to the previous section can happen; the cleanup
  // removes it on every route change, keyboard rise, covering overlay or viewport change, so the
  // left-edge Back is untouched everywhere else (and closes a reel viewer or a modal over a tab).
  // A no-op off Android.
  const tabLeftEdgeExcluded = $derived(
    wantsTabLeftEdgeExclusion(
      pathname,
      swipeNavArmed,
      isKeyboardOpen,
      screenCover.covered,
      isMobileConvoOpen,
      swipeGates
    )
  );
  $effect(() => {
    if (!tabLeftEdgeExcluded || !pageScrollWrap) return;
    return excludeLeftEdgeOver(pageScrollWrap);
  });

  // BOTH NEIGHBOURS' CODE IS FETCHED ON ARRIVAL, not at the horizontal lock. A fast swipe locks and
  // releases inside ~100ms, and the route's JS imported in that window was part of what the finger
  // waited on at the middle of the screen (user, 2026-09-30: "the sudden stop at the middle when
  // swiping fast"). Code only: data is a network call on some tabs (`/posts` lists the feed) and
  // SvelteKit caches one preload, so two neighbours would evict each other - data stays on the lock.
  $effect(() => {
    if (inAppBrowser || !swipeNavArmed) return;
    for (const direction of ['next', 'prev'] as const) {
      const href = swipeNavTargetHref(pathname, direction, swipeGates);
      if (href) {
        // ONCE PER DOCUMENT (`routeCodePreload.ts`): this effect re-runs on every arrival, and a
        // second preload of a route already loaded re-resolved its whole dependency list for nothing.
        void preloadRouteCodeOnce(href).catch(() => {
          // Logged once, with its route, where it failed.
        });
      }
    }
  });

  function swipeNavContext() {
    return {
      pathname,
      mobileConvoOpen: isMobileConvoOpen,
      keyboardOpen: isKeyboardOpen,
      gates: swipeGates,
    };
  }

  function clearSwipeTransform(el: HTMLDivElement | null) {
    if (!el) return;
    el.style.removeProperty('transform');
    el.style.removeProperty('transition');
    el.classList.remove(
      'swipe-nav-dragging',
      'swipe-nav-capture-out',
      'swipe-nav-capture-in',
      'swipe-nav-enter-left',
      'swipe-nav-enter-right'
    );
  }

  /**
   * A SELECTION IN PROGRESS ABANDONS AN ENGAGED SWIPE - IT DOES NOT PAUSE IT. The finger now belongs
   * to the selection (`textSelection.ts` says why), so the page snaps back and the gesture is
   * `ignored` for the rest of the touch: its release can no longer navigate.
   */
  function abandonSwipeForSelection() {
    if (!swipeGesture || swipeGesture.phase === 'ignored') return;
    console.debug('[SwipeNav] abandoned: a text selection took the touch');
    swipeGesture = { startX: 0, startY: 0, startedAt: 0, phase: 'ignored', dragPx: 0 };
    pageScrollWrap?.classList.remove('swipe-nav-dragging');
    snapSwipeBack();
  }

  /** Detaches the end listeners of the touch being tracked (see `onTouchGestureEnd`). */
  let releaseGestureEnd: (() => void) | null = null;

  function handleTouchStart(e: TouchEvent) {
    releaseGestureEnd?.();
    releaseGestureEnd = null;
    if (!isSwipeNavActive(swipeNavContext())) return;
    // THE END IS HEARD ON THE ELEMENT THE TOUCH STARTED ON, not on the shell: a re-render that
    // removes that element mid-gesture would otherwise swallow the end and strand the drag transform.
    if (e.target) releaseGestureEnd = onTouchGestureEnd(e.target, handleTouchEnd);
    if (shouldIgnoreSwipeTarget(e.target) || hasActiveTextSelection()) {
      swipeGesture = { startX: 0, startY: 0, startedAt: 0, phase: 'ignored', dragPx: 0 };
      return;
    }
    swipeNavPreloadedHref = null;
    swipeGesture = createSwipeNavGestureState(
      e.touches[0].clientX,
      e.touches[0].clientY,
      performance.now()
    );
  }

  function handleTouchMove(e: TouchEvent) {
    if (!swipeGesture || swipeGesture.phase === 'ignored' || !pageScrollWrap) return;
    if (!isSwipeNavActive(swipeNavContext())) return;
    if (hasActiveTextSelection()) {
      abandonSwipeForSelection();
      return;
    }

    const standing = standDownForDndDrag(swipeGesture);
    if (standing !== swipeGesture) {
      // A reorder picked the finger up: release whatever the swipe had already claimed.
      swipeGesture = standing;
      if (pageScrollWrap.classList.contains('swipe-nav-dragging')) {
        pageScrollWrap.classList.remove('swipe-nav-dragging');
        snapSwipeBack();
      }
      return;
    }

    const updated = updateSwipeNavGesture(swipeGesture, e.touches[0].clientX, e.touches[0].clientY);
    swipeGesture = updated;

    if (updated.phase !== 'horizontal') return;

    // A MOVE THE ENGINE IS ALREADY SCROLLING CANNOT BE CLAIMED (a sideways swipe straight after a
    // vertical fling): the gesture is the scroller's, so it stands down instead of being half-claimed.
    if (!claimTouchMove(e)) {
      swipeGesture = { startX: 0, startY: 0, startedAt: 0, phase: 'ignored', dragPx: 0 };
      if (pageScrollWrap.classList.contains('swipe-nav-dragging')) {
        pageScrollWrap.classList.remove('swipe-nav-dragging');
        snapSwipeBack();
      }
      return;
    }
    const canNext = swipeNavTargetHref(pathname, 'next', swipeGates) !== null;
    const canPrev = swipeNavTargetHref(pathname, 'prev', swipeGates) !== null;
    const offset = swipeDragResistancePx(updated.dragPx, null, canNext, canPrev);
    pageScrollWrap.classList.add('swipe-nav-dragging');
    pageScrollWrap.style.transform = `translate3d(${offset}px, 0, 0)`;

    // THE DESTINATION IS FETCHED WHILE THE FINGER IS STILL DOWN. Without this the release waited on
    // a cold `goto`, and the only way to hide that wait was to spend it animating the OLD page off
    // screen first - which is why the two pages were never on screen together. The direction can
    // still flip under the finger, so the preload follows the current sign rather than the release.
    const previewHref = swipeNavTargetHref(
      pathname,
      updated.dragPx < 0 ? 'next' : 'prev',
      swipeGates
    );
    if (previewHref && previewHref !== swipeNavPreloadedHref) {
      swipeNavPreloadedHref = previewHref;
      void preloadData(previewHref).catch((err) =>
        // Best-effort only: a failed preload costs the release its head start and nothing else, so
        // it is logged rather than surfaced - but it IS logged, because silence here reads exactly
        // like a slow network.
        console.warn('[SwipeNav] preload failed:', previewHref, err)
      );
    }
  }

  function snapSwipeBack() {
    if (!pageScrollWrap) return;
    pageScrollWrap.style.transition = `transform ${swipeNavTransitionMs}ms ease-out`;
    pageScrollWrap.style.transform = 'translate3d(0, 0, 0)';
    window.setTimeout(() => clearSwipeTransform(pageScrollWrap), swipeNavTransitionMs);
  }

  /**
   * THE RELEASE NAVIGATES IMMEDIATELY, AND THE PAGE IT LEAVES IS NO LONGER WAITED FOR.
   *
   * It used to slide the outgoing page fully off screen, sleep the full 220ms, THEN `goto`, THEN
   * animate the new page in from 28% - two animations back to back over an empty background, 440ms
   * in which the destination was never once visible. That is the whole of what a reader feels as
   * "the next page does not come" (user, 2026-09-29): nothing was wrong with the gesture, the two
   * pages simply never existed at the same time.
   *
   * `onNavigate` below is what puts them there. All this function does is keep the page moving
   * the way it was going, record which way, and hand the router the destination it already
   * preloaded - `onNavigate` reads how far the page has got when it takes over.
   */
  function commitSwipeNav(direction: SwipeNavDirection) {
    const href = swipeNavTargetHref(pathname, direction, swipeGates);
    if (!href || !pageScrollWrap) {
      snapSwipeBack();
      return;
    }

    // THE PAGE KEEPS MOVING WHILE THE ROUTER GETS READY. It used to hold the release position until
    // `onNavigate` - a still frame in the middle of a fast throw, for as long as the destination's
    // load took (user, 2026-09-30). It now carries on towards the edge at the transition's own pace;
    // `onNavigate` reads where it has got to and the view transition takes over from THERE, so the
    // strip never stops. The inline transform is what the snapshot captures, so it is not cleared.
    const width = window.innerWidth;
    pageScrollWrap.style.transition = `transform ${swipeNavTransitionMs}ms ease-out`;
    pageScrollWrap.style.transform = `translate3d(${direction === 'next' ? -width : width}px, 0, 0)`;
    swipeNavSlide = { direction, href };
    void goto(resolve(internalPath(href))).catch((err) => {
      console.error('[SwipeNav] navigation failed:', href, err);
      swipeNavSlide = null;
      snapSwipeBack();
    });
  }

  /**
   * THE TWO PAGES ON SCREEN AT ONCE, which is the one thing a single-page-at-a-time router cannot
   * give by itself: SvelteKit mounts exactly one route, so the outgoing page has to be a PICTURE of
   * itself while the incoming one takes its place. That is what a view transition is.
   *
   * The name is swapped between the two captures - `swipe-nav-capture-out` before, `-in` inside the
   * update callback - so the old and new snapshots land in SEPARATE groups. Sharing one name is the
   * obvious thing to write and it is wrong: the browser then treats them as the same box moving,
   * morphs the group and cross-fades inside it, and no amount of keyframes on the old and new
   * pseudo-elements makes them slide PAST each other.
   *
   * `::view-transition-old(root)` is hidden rather than animated (see `app.css`), so the header and
   * the bottom bar adopt the new tab on the first frame while the pages are still sliding - a nav
   * indicator that lagged the page by 220ms would be the same defect in a smaller place.
   *
   * WITHOUT THE API (WebKit before 18) THIS RETURNS AND THE NAVIGATION IS ORDINARY. That is a
   * capability branch, not a fallback: there is no second implementation of the transition to keep
   * correct, the destination is reached by exactly the same `goto` either way, and what the reader
   * loses is the slide - `afterNavigate` still plays the entrance the app had before.
   */
  onNavigate((navigation) => {
    if (navigation.shallow && navigation.type === 'goto') return;
    const slide = swipeNavSlide;
    swipeNavSlide = null;
    navWasSwipe = slide !== null;
    // The new page opens at its top BEFORE it mounts, so a scroll the page does itself on mount wins
    // by construction. In a swipe the view transition has captured the old page before its update
    // callback below runs, so the old snapshot never shows the jump.
    if (!slide) {
      onNavigatingToEntry(navigation, pageScrollWrap);
      return;
    }

    const wrap = pageScrollWrap;
    const startViewTransition = document.startViewTransition?.bind(document);
    if (!wrap || !startViewTransition) {
      // The drag transform is cleared here: nothing captures it on this path, and left in place it
      // would shift the NEW page by the drag distance once the entrance animation ended.
      clearSwipeTransform(wrap);
      swipeEnterClass =
        slide.direction === 'next' ? 'swipe-nav-enter-right' : 'swipe-nav-enter-left';
      onNavigatingToEntry(navigation, wrap);
      return;
    }

    // Where the page has got to since the release - it has been moving (`commitSwipeNav`) - frozen
    // there so the snapshot and `--swipe-nav-from` agree, and the slide continues from that point.
    const travelled = transformTranslateXPx(getComputedStyle(wrap).transform);
    wrap.style.transition = 'none';
    wrap.style.transform = `translate3d(${slide.direction === 'next' ? -travelled : travelled}px, 0, 0)`;
    const root = document.documentElement;
    root.style.setProperty('--swipe-nav-from', `${swipeNavSlideOriginPx(travelled)}px`);
    root.dataset.swipeNav = slide.direction;
    // The bar's old capture stays painted only if the destination draws a bar to cover it (app.css).
    if (swipeDestinationDrawsBar(slide.href)) root.dataset.swipeNavBar = '';
    wrap.classList.add('swipe-nav-capture-out');

    return new Promise<void>((resolve) => {
      const transition = startViewTransition(async () => {
        // The old snapshot is taken before this callback runs, so the drag transform has served its
        // purpose and the incoming page must be captured square.
        clearSwipeTransform(wrap);
        wrap.classList.add('swipe-nav-capture-in');
        onNavigatingToEntry(navigation, wrap);
        resolve();
        await navigation.complete;
      });

      void transition.finished
        .catch((err) => console.warn('[SwipeNav] view transition interrupted:', err))
        .finally(() => {
          root.style.removeProperty('--swipe-nav-from');
          delete root.dataset.swipeNav;
          delete root.dataset.swipeNavBar;
          wrap.classList.remove('swipe-nav-capture-out', 'swipe-nav-capture-in');
        });
    });
  });

  function handleTouchEnd(e: TouchEvent) {
    releaseGestureEnd = null;
    if (e.type === 'touchcancel') {
      handleTouchCancel();
      return;
    }
    if (!swipeGesture || swipeGesture.phase === 'ignored') {
      swipeGesture = null;
      return;
    }

    const dx = e.changedTouches[0].clientX - swipeGesture.startX;
    const dy = e.changedTouches[0].clientY - swipeGesture.startY;
    const direction = classifySwipeRelease(
      dx,
      dy,
      swipeGesture.phase,
      performance.now() - swipeGesture.startedAt
    );
    swipeGesture = null;

    if (!pageScrollWrap) return;
    pageScrollWrap.classList.remove('swipe-nav-dragging');

    if (!isSwipeNavActive(swipeNavContext()) || !direction) {
      snapSwipeBack();
      return;
    }

    commitSwipeNav(direction);
  }

  function handleTouchCancel() {
    releaseGestureEnd = null;
    swipeGesture = null;
    snapSwipeBack();
  }

  // The first navigation has settled: the router takes a `goto` from here, so the inputs that wait
  // for it (a deep link, the iOS notification tap) may be routed (`routerReady.ts`).
  readyOnFirstNavigation(afterNavigate);

  /**
   * The entrance the app keeps where view transitions do not exist, played from `afterNavigate`
   * rather than from an effect keyed on the pathname. The effect it replaces fired the moment
   * `swipeEnterClass` was written - which `onNavigate` does BEFORE the route changes, so the class
   * landed on the page being left and had to be re-added when the path caught up.
   */
  /** The one tab fade (`tabFade.ts`): restarted on every arrival at another tab. */
  function playTabFade(nav: { from: { url: URL } | null; to: { url: URL } | null }) {
    const wrap = pageScrollWrap;
    if (!wrap) return;
    wrap.classList.remove(TAB_FADE_CLASS);
    const swiped = navWasSwipe;
    navWasSwipe = false;
    const play = shouldFadeTabEntry({
      fromPath: nav.from ? appPathFromPathname(nav.from.url.pathname) : null,
      toPath: nav.to ? appPathFromPathname(nav.to.url.pathname) : '',
      swiped,
    });
    Log.d('TabFade', 'arrival', { play, swiped });
    if (!play) return;
    void wrap.offsetWidth; // restart the animation when the class is re-added
    wrap.classList.add(TAB_FADE_CLASS);
  }

  afterNavigate((nav) => {
    const { shallow, type } = nav;
    // The route has settled: its bottom surface is the one drawn now (`nativeGround.ts`).
    syncNativeGround('navigation');
    // A navigation boundary ends an avatar outage: faces the source could not serve are asked again.
    forgetAvatarOutage('navigation');
    // The entry remembers where it came from (Back arrow) and where it was left (offset); the hook
    // ignores a shallow navigation of any type itself.
    onArrivedAtEntry(nav, pageScrollWrap);
    if (shallow && type === 'goto') return;
    playTabFade(nav);
    if (!swipeEnterClass || !pageScrollWrap) return;
    const cls = swipeEnterClass;
    const wrap = pageScrollWrap;
    swipeEnterClass = '';
    wrap.classList.add(cls);
    window.setTimeout(() => wrap.classList.remove(cls), swipeNavTransitionMs);
  });

  /**
   * THE GESTURE'S LISTENERS EXIST ONLY WHERE THE GESTURE DOES.
   *
   * `touchmove` must be non-passive so the horizontal lock can `preventDefault`. `touchstart`
   * decides nothing the engine has to wait for, so it is passive - which it was not: an element
   * handler (`ontouchstart={...}`) is non-passive like any other, and a non-passive `touchstart` on
   * the shell stops a scroll from STARTING as surely as a `touchmove` stops it from continuing.
   * Both were bound on every route and every platform; see `isSwipeNavArmed`.
   *
   * The effect tracks `appShell` and `swipeNavArmed` and nothing else. The handlers re-ask
   * `isSwipeNavActive` themselves - that is the fine half of the question and it cannot be
   * answered from a render.
   */
  $effect(() => {
    const node = appShell;
    if (!node || !swipeNavArmed) return;

    const unbindTouch = bindSwipeNavTouchListeners(node, handleTouchStart, handleTouchMove);
    const stopSelectionWatch = onTextSelectionActive(abandonSwipeForSelection);

    return () => {
      stopSelectionWatch();
      unbindTouch();
      releaseGestureEnd?.();
      releaseGestureEnd = null;
      // DISARMING MID-GESTURE NEVER SEES ITS `touchend`, so the state that handler would have
      // cleared is cleared here instead - otherwise a rotation, or a keyboard opening under the
      // finger, leaves the wrapper parked at whatever `translate3d` the last move wrote with no
      // gesture left to snap it back.
      swipeGesture = null;
      clearSwipeTransform(pageScrollWrap);
    };
  });
</script>

<SeoHead />

{#if inAppBrowser}
  <LeaveInAppBrowser guard={inAppBrowser} />
{:else}
  <a href="#main-content" class="skip-link">{m.layout_skip_to_content()}</a>

  <PlatformGateOverlay />
  <AccountSuspendedOverlay />
  <IdentitySplitOverlay />

  <!-- The swipe gesture's touch listeners are bound to this node in script, and only on a screen that
       can swipe - see the effect above. They are deliberately NOT `ontouch*` attributes: those bind
       unconditionally and non-passively, which is what cost every scroll in the app its compositor. -->
  <div
    bind:this={appShell}
    class="app-shell relative flex h-(--app-viewport-height,100dvh) w-screen flex-col overflow-hidden pt-(--safe-area-inset-top) pr-(--safe-area-inset-right) pl-(--safe-area-inset-left)"
    data-backdrop-surfaces={backdropSurfaces}
  >
    {#if backdropSection}
      <SectionBackdrop section={backdropSection} />
    {/if}
    <!-- ONE COLUMN FOR THE WINDOW-SCALE BANNERS. Both of these used to place themselves - `fixed top-0`
         at 120 and `fixed top-safe-area` at 50 - so when both were up the maintenance notice simply
         painted over the fatal MLS error, hiding the only message that says the messaging stack is
         dead. Stacked in one flex column they queue instead, which is the lesson `ChatArea` had already
         learnt for the conversation-scale pair. The column takes the `--z-banner` rung of the layer
         ladder in `app.css`; a sheet the reader opened sits above it, deliberately.

         AND IT IS IN FLOW, WHICH IS THE HALF THAT WAS MISSING. The column was `fixed`, so it reserved
         nothing and simply painted over whatever the top of the page happened to be - exactly the
         defect `.mobile-nav-inset` in `app.css` records for the BottomNav at the other edge ("it
         reserves nothing for itself, so whatever it covers is covered for good"). The thing it covered
         is the app header, which is `sticky top-0` and therefore lands in the same band: measured on
         dev 2026-09-14 at 1440px the banner was 44px tall and hid the header's top 44px, logo
         included; at 390px it was 84px tall and hid the whole 56px mobile header, so the phone showed
         no top bar at all. A row in the shell's own column cannot overlap it, at any width and for any
         number of banners, with nothing measured and no variable to keep in step. -->
    <div
      bind:this={bannerColumn}
      class="app-banner-column z-(--z-banner) flex shrink-0 flex-col"
      inert={bootBlocked}
    >
      {#if showMaintenanceAdminBanner && !heldForCall}
        <MaintenanceAdminBanner />
      {/if}
      <MlsFatalErrorBanner />
      <!-- A MINIMISED CALL (2026-10-19) - right after the interrupting facts, before the transients: a
           call in progress is what the reader is doing, and its hang-up must stay at the top of the
           screen, the one edge no native chrome is drawn over (CallBanner). -->
      <CallBanner />
      <!-- A post being sent in the background (owner, 2026-11-06): one discreet row per queued post.
           NOT over a session opened for a call: this column sits above the keypad during a call
           (`--z-call`), and the rows act on the account's posts (pause, retry, delete). -->
      {#if !heldForCall}
        <PublishQueueBanner />
      {/if}
      <ConnectionAnnouncer />
    </div>

    <!-- THE ROW THAT WAS THE SHELL. It takes what the banners leave, so the height chain
         `app.css` documents above `.app-layout` still subtracts the status-bar inset exactly once -
         the wrapper above owns `h-(--app-viewport-height,100dvh)` and its padding, and this only ever
         divides what is left. `min-h-0` because a flex child's default `min-height:auto` refuses to
         shrink below its content, which is what turns an overflowing chat list into a page scroll. -->
    <div class="app-content-row flex min-h-0 w-full flex-1" inert={bootBlocked}>
      <svelte:boundary
        onerror={(e) => console.error('[ChatBackgroundService] crash recovered:', e)}
      >
        <ChatBackgroundService />
      </svelte:boundary>
      <!-- The writes owed to the server (a salon edit or reaction, a report) go whatever the page. -->
      <svelte:boundary onerror={(e) => console.error('[OwedWritesService] crash recovered:', e)}>
        <OwedWritesService />
      </svelte:boundary>

      <!-- Sidebar (navigation principale) -->
      {#if !isLoginPage && !isFullScreen && !heldForCall}
        <AppSidebar />
      {/if}

      <!--
        THE GUTTER IS DECIDED BY THE SAME PREDICATE AS THE SIDEBAR IT MAKES ROOM FOR. It was a constant
        `md:pl-[6rem]` while `AppSidebar` above was already conditional, so `/login` and `/legal/*`
        reserved 96px for a bar they do not render: the card centred 48px right of the viewport, while
        the confirm dialog - portalled to the body and `fixed inset-0` - centred on the real middle, and
        the two disagreed on screen. Measured on production 2026-09-12 at 1280px: card centre 685,
        dialog centre 640. Two independent statements about one fact, with nothing comparing them.
      -->
      <!--
        A FULL-SCREEN PLACE (`isFullScreen`, the camera) DRAWS NO CHROME AT ALL: sidebar, top bar and
        gutter go with the header and the tab bar. The sidebar and the top bar are `md:` pieces, so a
        phone turned to landscape (800+ px wide) brought the desktop shell back around the camera
        (owner, Android 1.6.10, 2026-11-11): chrome follows the PLACE, never the width.
      -->
      <div
        class="relative z-10 flex flex-1 flex-col overflow-hidden {isLoginPage || isFullScreen
          ? ''
          : 'md:pl-24'}"
      >
        {#if !isLoginPage && !isKeyboardOpen && !isFullScreen && !heldForCall}
          <Navbar />
          {#if !isMobileConvoOpen}
            <MobileHeader />
          {/if}
        {/if}

        <main id="main-content" class="relative flex-1 overflow-hidden">
          <div
            bind:this={pageScrollWrap}
            class="page-scroll-wrap absolute inset-0 overflow-y-auto {pageScrollPaddingClass(
              !isLoginPage
            )}"
          >
            <!-- NO BOUNDARY HERE: SvelteKit 3 wraps every route node in its own, closer to the page,
                 armed with `+error.svelte` and reported through `handleClientError` - one held here
                 could never catch anything (docs/wiki/frontend/architecture.md#a-page-that-crashes). -->
            {#if !bootBlocked && !heldForCall}
              {@render children?.()}
            {/if}
          </div>
        </main>

        <!-- THE iOS APP DRAWS THE BAR NATIVELY (Liquid Glass on iOS 26) and hands the bottom back to
             the web bar only if the native one could not be configured - which it says at error
             level. Both obey the same rule, passed to the native bar as `visible`. -->
        {#if isIosApp && nativeTabBar.status !== 'failed'}
          <!-- Mounted outside the login page only: configuring it there would draw it for a frame
               before `visible` hid it. The keyboard and an open conversation hide it without
               unmounting, because a reconfiguration per keystroke would be a native round trip each.
               So does anything that covers the screen (`coversScreen`): a native bar is drawn ABOVE
               the WebView, so no modal can paint over it the way it paints over the web bar. -->
          {#if !isLoginPage}
            <NativeTabBar
              visible={
                !isKeyboardOpen &&
                !isMobileConvoOpen &&
                !isFullScreen &&
                !screenCover.covered &&
                !bootBlocked &&
                !heldForCall
              }
            />
          {/if}
        {:else if showBottomNav}
          <BottomNav />
        {/if}
      </div>
    </div>

    <BootGate />
    <ToastContainer />
    <ConfirmDialog />
    {#if !heldForCall}
      <AnnouncementModal />
      <!-- The guided tours and first-time hints: it decides itself when the app is quiet enough. -->
      <GuideOverlay chromeless={isLoginPage} />
    {/if}
  </div>
{/if}
