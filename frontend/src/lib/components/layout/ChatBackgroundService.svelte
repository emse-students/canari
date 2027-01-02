<script lang="ts">
  import { invoke } from '@tauri-apps/api/core';
  import { mlsGestureHost } from '$lib/mls-client/mlsGestureHost';
  import { forgetPostComposerMedia } from '$lib/posts/postComposerDraft';
  import { takeKeyGroupPushJoins } from '$lib/utils/graine/keyGroupPushJoins';
  import { noteServerTime } from '$lib/utils/chat/serverClock';
  import { refreshMemberNickname } from '$lib/utils/chat/nicknameActions';
  import { noteSalonStreamState } from '$lib/utils/chat/salonUnread';
  import { createLiveStreamProofEdge } from '$lib/utils/chat/liveStreamProofEdge';
  import { createLiveStreamGapEdge } from '$lib/utils/chat/liveStreamGapEdge';
  import type { InboundReaction } from '$lib/utils/chat/reactionNotification';
  import { drainNseOutcomes } from '$lib/mobile/nseOutcomes';
  import { drainNativePushLog } from '$lib/mobile/nativePushLog';
  import { resolve } from '$app/paths';
  import {
    confirmNotepadMoved,
    notepadDoneMark,
    readNotepadForMove,
    runNotepadMigration,
  } from '$lib/utils/chat/notepadMigration';
  import { answerCopyStore } from '$lib/forms/answerCopyStore';
  import { drainAnswerCopies, onAnswerCopyQueued } from '$lib/forms/answerCopy';
  import { findSelfConversation } from '$lib/utils/chat/conversations';
  import { getTabLeadership } from '$lib/mls-client/tabLeader';
  /**
   * Always-on layout component for the MLS session lifecycle.
   *
   * Responsibilities:
   * - MLS session + WebSocket initialization (PIN, biometrics).
   * - WS reconnection on page visibility changes.
   * - Global UI: PIN modal, call overlay, channel invite notices, biometric enrollment prompt.
   *
   * Uses global singletons (globalChatSingleton.svelte.ts) so the connection
   * persists across all routes, not only /chat.
   */
  import { onMount, untrack } from 'svelte';
  import { followSiblingCallChanges } from '$lib/utils/siblingCallSignal';
  import { SvelteSet } from 'svelte/reactivity';
  import {
    hardwareHeldKeyApplies,
    tauriHardwareKeyPort,
    type HardwareKeyRefusal,
  } from '$lib/crypto/hardwareHeldKey';
  import { afterNavigate, goto } from '$app/navigation';
  import { page } from '$app/state';
  import { navigating } from '$app/state';
  import { internalPath, isReportingPath, loginAfterSessionExpiry } from '$lib/utils/internalPath';
  import { m } from '$lib/paraglide/messages';
  import { BiometricService } from '$lib/services/biometric';
  import { startUnlockFacts } from '$lib/composables/session/unlockFacts';
  import {
    isBiometricPromptDue,
    recordPromptedBiometricUnlock,
  } from '$lib/services/biometricCadence';
  import {
    loadDeviceKey,
    pinGateStaySignedInDefault,
    setDeviceKeyPersistence,
  } from '$lib/utils/deviceKeyVault';
  import type { SessionExpiredOutcome } from '$lib/composables/session/sessionTypes';
  import { endExpiredSessionAndLeave } from '$lib/composables/session/endExpiredSession';
  import { setMlsSessionLostHandler, type MlsSessionLoss } from '$lib/mls-client/mlsSessionLoss';
  import { reopenAtPinGate } from '$lib/composables/session/reopenAtPinGate';
  import {
    decideAutomaticRestart,
    DeviceRestartUnfinishedError,
    oneSettlePerAccount,
    fencePinResetAttempt,
    pinResetAnswerOf,
    runDeviceRestart,
    runPinReset,
    serverPinSaltFingerprint,
    settleUnsettledPinReset,
  } from '$lib/composables/session/pinReset';
  import { pinServerRequest } from '$lib/composables/session/pinServer';
  import { MlsResetRefusedError } from '$lib/utils/hex';
  import { isBiometricPromptDismissed } from '$lib/composables/session/sessionBiometrics';
  import {
    isRecoverableWithOldPin,
    offersDeviceRestart,
    offersForgotPinReset,
    withholdsResetForUnreadKey,
    isVaultRefusal,
    LoginFailure,
    type LoginErrorCode,
    provesLocalStateExists,
    provesOtherAccountState,
    noKeypadNoticeFor,
  } from '$lib/composables/session/loginErrors';
  import { forgetPinSaltAhead } from '$lib/composables/session/pinSaltAhead';
  import { askPinStatus } from '$lib/composables/session/pinStatus';
  import { routeOfRecoveryFailure } from '$lib/composables/session/pinSessionRefusal';
  import {
    getToken,
    clearAuth,
    setSessionExpiredHandler,
    type SessionExpiredTarget,
    setSignOutHandler,
    setVisitorSignOutHandler,
    endSessionByChoice,
    confirmChosenSignOut,
    isRefreshCredentialProvenDead,
    leaveSignedOut,
    leaveAfterPassingEnding,
  } from '$lib/stores/auth';
  import { currentUserId } from '$lib/stores/user';
  import { isVisitorAccount } from '$lib/stores/visitorSession';
  import { sessionAnsweredFor } from '$lib/stores/sessionAnswer.svelte';
  import { startMinesweeperResend } from '$lib/minesweeper/pendingResend';
  import {
    noteUnlockNeedsMember,
    noteUnlockUnattended,
    unlockUnattendedFor,
  } from '$lib/stores/unlockPath.svelte';
  import {
    globalSession,
    globalConvs,
    globalMessaging,
    globalChannels,
    globalNotifs,
    appendLog,
  } from '$lib/stores/globalChatSingleton.svelte';
  import { resolveDisplayNames } from '$lib/utils/users/displayName';
  import { watchConversationEndings } from '$lib/utils/chat/conversationEndingsWatch.svelte';
  import { endNativeConversationNotifications } from '$lib/utils/nativeNotification';
  import { serializeEnvelope, mkSystemEnvelope } from '$lib/envelope';
  import type { ChatMessage, MessageBatchOrigin } from '$lib/types';
  import PinModal from '$lib/components/auth/PinModal.svelte';
  import ChangePinModal from '$lib/components/auth/ChangePinModal.svelte';
  import BiometricBottomSheet from '$lib/components/auth/BiometricBottomSheet.svelte';
  import BiometricEnrollSheet from '$lib/components/auth/BiometricEnrollSheet.svelte';
  import { biometricPrompt } from '$lib/stores/biometricPrompt.svelte';
  import CallOverlay from '$lib/components/chat/CallOverlay.svelte';
  import { showToast } from '$lib/stores/toast.svelte';
  import { connectivity } from '$lib/stores/connectivity.svelte';
  import {
    departureToDecide,
    isOwnLeave,
    removalOutcome,
    salonGrants,
  } from '$lib/utils/chat/memberRemoval';
  import {
    commitDepartureIfElected,
    commitReleasedDepartureIfElected,
    forgetDeferredRemovals,
  } from '$lib/utils/graine/departureCommitter';
  import { forgetRevokedLeafAnswers } from '$lib/utils/graine/rosterReconcile';
  import { forgetAllKeyGroupConvergence } from '$lib/utils/graine/keyGroupConvergence';
  import { isReadingConversationNow, readToneOwed } from '$lib/utils/chat/arrivalRuntime';
  import type { ConversationContext } from '$lib/composables/useConversations.svelte';
  import {
    writeFieldsOf,
    type ListingRetryTrigger,
    type WorkspacePurgeContext,
  } from '$lib/composables/useChannelWorkspaces.svelte';
  import type { MessagingContext } from '$lib/composables/useMessaging.svelte';
  import { readGroupMembersOnceReady, registerReelSendHost } from '$lib/reels/reelSendBridge';
  import { whenMlsReady } from '$lib/composables/session/mlsReadiness';
  import {
    adoptNativeOutboxEntries,
    adoptOutboxPublishedUpload,
    endOutboxPublishWait,
    getOutbox,
  } from '$lib/utils/chat/outbox';
  import { holdWhileLeaving, runLeavingFlushes } from '$lib/utils/backgroundFlush';
  import { resumeOwed } from '$lib/stores/resumeOwed.svelte';
  import { MlsSessionVacantError } from '$lib/mls-client';
  import type { IStorage, StoredMessage } from '$lib/db';
  import { deliveryUrl } from '$lib/utils/apiUrl';
  import { firstPinSetupFromDevice, forgetPinProven } from '$lib/utils/pinFirstSetup';
  import { consumeFcmCache } from '$lib/utils/chat/fcmCache';
  import { mayWritePushPlaintext } from '$lib/composables/session/plaintextPermission';
  import type { PushPlaceholder } from '$lib/utils/chat/fcmCache';
  import { createFcmCacheTaker, listenForNativeFcmCache } from '$lib/utils/chat/fcmCacheSignal';
  import { dateBackgroundSentRow, reconcileOutboxSent } from '$lib/utils/chat/outboxMirror';
  import { consumeNativeReadWatermarks } from '$lib/utils/chat/readWatermarkCache';
  import { routeTabReadEvent, tabEventIsAddressedHere } from '$lib/utils/chat/tabReadRelay';
  import { forgetSalonReadMark } from '$lib/utils/chat/salonReadMarkQueue';
  import {
    refreshAppVersionCheck,
    shouldBlockSessionUnlock,
  } from '$lib/stores/appVersionCheck.svelte';
  import { isGlobalAdmin } from '$lib/stores/user';
  import { isTauriRuntime } from '$lib/utils/openExternal';
  import { LocalizedError, localizedMessage } from '$lib/utils/localizedError';
  import { isMobileTauriRuntime } from '$lib/utils/appVersion';
  import {
    listenForNativeQuickReplies,
    setNativeQuickReplySender,
    settleNativeQuickRepliesAtSignOut,
  } from '$lib/mobile/quickReplyDrain';
  import { isAppOnScreen, onAppScreenChange } from '$lib/utils/appForeground';
  import { createScreenLifecycle, runLeave, type ScreenLifecycle } from './screenLifecycle';
  import { buildConversationRow } from '$lib/utils/chat/conversations';
  import { getUserDisplayNameSync } from '$lib/utils/users/displayName';
  import {
    mirrorStoredNicknames,
    noteSalonCommunities,
  } from '$lib/utils/users/conversationNicknames.svelte';
  import { resolveCallPeers } from '$lib/utils/chat/callPeers';
  import {
    cacheSealedGroupPictures,
    heldGroupPictures,
    publishGroupPictures,
    sealedGroupPictures,
  } from '$lib/sharing/groupPicturesNative';
  import { forgetGroupImageRefs, syncGroupImageRefs } from '$lib/utils/chat/groupImageRefs.svelte';
  import {
    heldGroupNames,
    heldGroupStandings,
    mirrorGroupNames,
    unnamedGroupIds,
    type GroupNameStandings,
    openGroupNameMirror,
  } from '$lib/utils/chat/groupNameMirror';
  import {
    heldSalonNames,
    mirrorChannelNames,
    openChannelNameMirror,
    type MirroredSalon,
  } from '$lib/utils/chat/channelNameMirror';
  import { callView } from '$lib/stores/callView.svelte';
  import { notifNav } from '$lib/stores/notifNav.svelte';
  import { landingPreviewDiscardReason } from '$lib/utils/chat/landingPreviewDiscard';
  import { noteOpenNavigated } from '$lib/utils/chat/resumeOpening.svelte';
  import { createCommunityListingGate } from '$lib/utils/chat/communityListingHold';
  import {
    openNotificationTarget,
    resolveConversationKey,
  } from '$lib/utils/chat/openConversationFromId';
  import {
    chatDeepLinkRoute,
    landingAfterRefresh,
    landingRecovery,
    landingStep,
    openInvitedChannel,
  } from '$lib/utils/chat/notificationRouting';
  import {
    CHANNEL_CONVERSATION_PREFIX,
    isChannelConversationId,
  } from '$lib/utils/chat/channelCrypto';
  import { setGraineRepairListener, setGraineStateSeedListener } from '$lib/utils/graine/runtime';
  import {
    channelService,
    type ChannelWritePolicy,
    type WriteVerdicts,
  } from '$lib/services/ChannelService';
  import {
    drainNativePendingCallAccept,
    hasFreshNativeCallAnswer,
    listenForNativeCallAccept,
    setPendingCallAcceptRecordedListener,
  } from '$lib/stores/pendingCallAccept';
  import { appLockHeldForCall } from '$lib/stores/callAnswerUnlock.svelte';
  import { deviceUnlockedAndActive } from '$lib/mobile/deviceLock';
  import {
    openSessionForAnsweredCall,
    passHeldLock,
  } from '$lib/composables/session/callAnswerUnlockFlow';
  import IncomingShareHost from './IncomingShareHost.svelte';
  import { warnIfSiblingDeviceInCall } from '$lib/utils/callPresence';
  import { callsAvailableAnswered } from '$lib/utils/callsAvailability';
  import { holdsOrUnknown, mergeFcmMessagesAndAnnounce } from '$lib/utils/chat/fcmMemoryMerge';
  import { subscribeTabMessageUpdates } from '$lib/mls-client/tabMessageSync';
  import { serveDelegatedCommits } from '$lib/utils/chat/tabCommitDelegation';
  import { frameHandoverExecutors } from '$lib/mls-client/frameFromAnyTab';
  import { salonSealExecutors } from '$lib/utils/graine/channelSeal';
  import { forgetSeedsHandedToLeader, seedRepairExecutors } from '$lib/utils/graine/repair';
  import { stateWriteExecutors } from '$lib/utils/graine/stateWriter';
  import { onLeaderTabChanged } from '$lib/mls-client/tabLeader';
  import { flushActiveMlsStateEncrypted } from '$lib/mls-client/mlsStatePersisterRegistry';
  import { Log } from '$lib/utils/Log';
  import { swallowed } from '$lib/utils/swallowed';
  import { insertMessageOrdered } from '$lib/utils/chat/messageOrder';
  import { mergeRelayedBatch } from '$lib/utils/chat/messageMerge';
  import { mergeAnnouncedMessage } from '$lib/utils/chat/salonEcho';
  import { forgetDeliveredSalonSend, sendCalendarPersonal } from '$lib/utils/chat/messaging';
  import {
    onPersonalNotesLostToDeletion,
    setPersonalCarrier,
  } from '$lib/timetable/personalLayerSync';
  import { selfTreeIsMine } from '$lib/utils/chat/selfThreadTree';
  import { resealOwedElsewhere } from '$lib/utils/resealOwedLock';
  import { resetRotationFailures } from '$lib/mls-client/identityRotationFailures';
  import { ACCOUNT_KEY, keystoreAlias } from '$lib/utils/accountLocalKeys';

  /** Who is on the other end of the call - from the CALL's conversation, never the one on screen. */
  let callRemoteParticipants = $derived.by(() => {
    const service = globalSession.callService;
    if (!service || globalSession.callState === 'idle') return [];
    return resolveCallPeers({
      userId: globalSession.userId || currentUserId() || '',
      callGroupId: service.currentGroupId,
      conversations: globalConvs.conversations.values(),
      incomingCallerId: service.incomingCallerId,
      nameOf: getUserDisplayNameSync,
    });
  });

  // The PIN lock sits under the call's rung: while it is up, a call is the banner it covers.
  $effect(() => callView.setLocked(showPinModal));

  // A CONVERSATION THAT LEAVES THE LIST TAKES ITS DRAFT WITH IT (left, deleted, removed from): the
  // entry used to stay until sign-out, and a conversation joined again showed the old text. Here and
  // not in the chat page, because the page unmounts on a route change while removals keep arriving.
  let listedKeys: ReadonlySet<string> = new Set();
  $effect(() => {
    const now = new Set(globalConvs.conversations.keys());
    untrack(() => {
      globalMessaging.forgetDraftsOfLeft(listedKeys, now);
      listedKeys = now;
    });
  });

  // A CONVERSATION THAT ENDED TAKES ITS NOTIFICATIONS WITH IT. Opening the app clears no banner any
  // more (owner, 2026-11-21), so a conversation deleted, left, excluded from, or whose salon or
  // community is gone would keep its banner for good. Observed on the list every ending writes to,
  // rather than at each of its writers (`endedConversations.ts`); the event decides, never a timer.
  // The page logs the DECISION; the native side logs the OUTCOME (`endConversationNotifications:
  // ... banner id=N`, -1 when none was recorded), which is a different fact.
  watchConversationEndings(
    () => ({ signedIn: globalSession.isLoggedIn, rows: globalConvs.conversations.values() }),
    (id) => {
      appendLog(`[NOTIF] conversation ${id.slice(0, 12)} ended - taking its notifications down`);
      void endNativeConversationNotifications(id);
      void globalNotifs.dismissConversationReactions(id);
    }
  );

  /** Last call id we started ringing for (dedupes effect re-runs). */
  let lastIncomingRingCallId = $state<string | null>(null);

  /** Ring + OS notification when an MLS call invite arrives (any route). */
  $effect(() => {
    const state = globalSession.callState;
    const callId = globalSession.callService?.currentCallId ?? null;
    const groupId = globalSession.callService?.currentGroupId ?? null;
    const callerId = globalSession.callService?.incomingCallerId ?? null;

    if (state === 'incoming' && callId && groupId) {
      if (lastIncomingRingCallId !== callId) {
        lastIncomingRingCallId = callId;
        const callerName = getUserDisplayNameSync(callerId ?? '');
        globalNotifs.startIncomingCallRingtone({
          callId,
          groupId,
          callerId: callerId ?? '',
          hasVideo: globalSession.callService?.incomingHasVideo ?? false,
        });
        globalNotifs.startBlinkingTitle();
        void globalNotifs.notifyIncomingCall(callerName, groupId);
      }
      return;
    }

    if (lastIncomingRingCallId !== null) {
      lastIncomingRingCallId = null;
    }
    globalNotifs.stopIncomingCallRingtone(`the call left the incoming state (${state})`);
    globalNotifs.stopBlinkingTitle();
    // Call left the "incoming" state (answered on any device, declined, or ended):
    // dismiss the lingering incoming-call OS notification.
    void globalNotifs.dismissIncomingCall();
  });

  /** The screen's leave/return sequence, built in `onMount` (`screenLifecycle.ts`). */
  let screenLifecycle: ScreenLifecycle | null = null;

  /**
   * A SESSION THAT ENDED OWES NO RETURN (review of #4249): a sign-out or a lost MLS session with no
   * screen edge left `resumeOwed` set, and the next login said "reconnecting" over a working
   * connection. The sequence forgets its owed return, and the notice is cleared even before it exists.
   */
  function forgetOwedReturn(): void {
    // Bumps the sequence's session too: a return still in its chain that fails now owes nothing. A
    // return owed and dropped here is said by the sequence (`sessionEnded`), once.
    screenLifecycle?.sessionEnded();
    resumeOwed.set(false);
  }

  /**
   * The LANDING (`notifNav.landing`, one per tap) we have already routed for. Plain (non-reactive)
   * so updating it never re-triggers the effect; it only dedupes the one-shot navigation per
   * landing. It is an identity, not the target id: a second tap on the SAME conversation, from
   * another page, carries the same id and was answered `await-arrival` for ever.
   */
  let lastRoutedLanding = -1;
  /** The landing whose `[TAP #n] router ready` line was written (once per landing). */
  let tapLoggedRouterReady = -1;
  /** The landing whose `[TAP #n] selected` line was written, with how (`preview` or `real`). */
  let tapLoggedSelected = '';

  /**
   * Pending channel target we already refetched the sidebar for. A just-accepted invitation (card
   * or link) names a channel that is not in the loaded list yet, and `openNotificationTarget`
   * refuses a channel it cannot find - so without one refresh the arrival selects nothing and the
   * join looks like it did nothing. Guarded per target so a genuinely unknown channel (revoked
   * access, deleted community) cannot loop on the endpoint.
   */
  let refreshedWorkspacesForTarget: string | null = null;

  /**
   * Lands the deep-link target: routes to the view that can show it, then selects it.
   *
   * Owns the landing for the whole app - `MainChatPage` deliberately does not duplicate it, since
   * both read the same `globalConvs`/`globalChannels` singletons.
   *
   * The target is held until it is actually displayed, and this effect re-runs on every mutation
   * of the conversations map, so a selection dropped by the IndexedDB restore or by a community
   * prune is re-asserted instead of being lost. It stays idle once the target is on screen, or a
   * plain incoming message would re-select it and refetch its history.
   */
  $effect(() => {
    const id = notifNav.pending;
    const landing = notifNav.landing;
    if (!id) return;
    // THE LANDING NO LONGER WAITS FOR THE SESSION TO ROUTE (F1, 2026-10-12). Routing draws no
    // plaintext - `/chat` without a session is the opaque "connecting" panel, and behind the PIN
    // the gate covers it - so the target's page is reached as soon as the link is parsed, on the
    // strength of a signed-in user on this device, instead of ~0.9 s (vault) to ~2.8 s (PIN) later
    // behind `MLS ready`. What is SELECTED before the session is only what the local preview drew.
    const sessionUp = globalSession.isLoggedIn;
    if (!sessionUp && !currentUserId()) return;
    // Route to the view that can show this target once per pending id. hooks.client.ts also routes,
    // but on a cold start that goto can fire before the SvelteKit router is ready and silently
    // no-op, leaving the user on the home feed. This effect runs post-mount (router ready) and
    // re-runs as login completes / conversations load, so it reliably reaches the right route and
    // selects the target. Community channels live under /communities, DMs/groups under /chat.
    // THE SELECTION WAITS FOR THE ARRIVAL, AND THE BACK BUTTON IS WHAT SAYS SO - the reasoning, and
    // the handset measurement behind it, are on {@link landingStep}. `$page` is read rather than
    // `window.location` because it is REACTIVE: that is what re-runs this effect when the route
    // lands, instead of leaving it waiting for the conversations map to mutate again.
    const targetRoute = chatDeepLinkRoute(id);
    const step = landingStep({
      arrived: page.url.pathname === targetRoute,
      routeAlreadyRequested: lastRoutedLanding === landing,
    });
    if (step !== 'await-arrival') lastRoutedLanding = landing;
    if (step === 'route') {
      appendLog(`[notifNav] routing to ${targetRoute} for pending conversation ${id}`);
      // The request's END is recorded for THIS landing: it is what tells "on its way" from "left"
      // (`communityListingHeldForLanding`), arrived or not - a superseded or no-op goto settles too.
      const routedLanding = landing;
      // The landing's OWN navigation is flagged for its duration: the open thread's overlay close
      // that this very `goto` triggers keeps the landing, any other navigation ends it.
      notifNav.markRoutingStarted(routedLanding);
      void goto(resolve(targetRoute))
        .catch((e: unknown) =>
          appendLog(`[notifNav] routing to ${targetRoute} failed: ${String(e)}`)
        )
        .finally(() => notifNav.markRoutingSettled(routedLanding));
    }
    if (step !== 'select') return;
    // The route is reached: whatever waited for the landing to LEAVE (the feed's first draw) may go.
    notifNav.markArrived();
    if (tapLoggedRouterReady !== landing) {
      tapLoggedRouterReady = landing;
      appendLog(`[TAP #${landing}] router ready on ${targetRoute}`);
    }
    // A SALON THE RAIL NAMES IS SELECTABLE NOW. The rail comes from the device's snapshot, but the
    // conversation row used to exist only once a listing answered, so a tap on a salon waited for
    // the session and then a second full listing (4 s, owner log 1.9.2, 2026-12-09). The row is
    // built from the rail here, on the router-ready this effect already waited for; the listing
    // later confirms it or closes the view with a reason (`pruneAfterLoad`). A salon the rail does
    // not name stays unknown and takes the refresh below.
    if (
      isChannelConversationId(id) &&
      resolveConversationKey(globalConvs.conversations, id) === null &&
      globalChannels.drawSalonFromRail(globalConvs.conversations, id, appendLog) === 'drawn'
    ) {
      if (!sessionUp) globalConvs.adoptRailPreview(id, appendLog);
    }
    const displayedKey = resolveConversationKey(globalConvs.conversations, id);
    // BEFORE THE SESSION, ONLY THE PREVIEW IS SHOWN, AND IT IS SHOWN WITHOUT ACTING: no history
    // request, no read mark, no member load - see `previewSelect`. The real selection runs below
    // the moment the session is up, over the same row.
    const previewed = globalConvs.landingPreviewKey;
    if (!sessionUp) {
      if (displayedKey !== null && displayedKey === previewed) {
        globalConvs.previewSelect(displayedKey);
        if (tapLoggedSelected !== `${landing}:preview`) {
          tapLoggedSelected = `${landing}:preview`;
          appendLog(`[TAP #${landing}] selected from the device copy, before the session`);
        }
      }
      return;
    }
    // The session owns the map now: the previewed row stops being a preview, and is selected for
    // real once - which is the only case where "already on screen" must not end the landing.
    if (previewed !== null) globalConvs.endLandingPreview();
    // Already on screen: the landing is done and must stay idle until the target is lost. The
    // selection is a map key and the target is a group id, so they are only ever equal for a
    // channel - matched raw, a landed DM never looked landed, and every mutation of the map
    // re-selected it and re-requested its history.
    if (
      displayedKey !== null &&
      globalConvs.selectedContact === displayedKey &&
      previewed !== displayedKey
    ) {
      return;
    }

    if (
      openNotificationTarget(
        globalConvs,
        convCtx(),
        id,
        notifNav.from,
        (channelId) => (globalChannels.selectedChannelConversationId = channelId)
      )
    ) {
      if (tapLoggedSelected !== `${landing}:real`) {
        tapLoggedSelected = `${landing}:real`;
        appendLog(`[TAP #${landing}] selected`);
      }
      return;
    }
    const recovery = landingRecovery({
      isChannel: isChannelConversationId(id),
      alreadyRefreshed: refreshedWorkspacesForTarget === id,
      conversationSourcesSettled: globalConvs.conversationSourcesSettled,
      workspacesLoading: globalChannels.isLoadingWorkspaces,
    });
    if (recovery === 'wait') return;
    if (recovery === 'abandon') {
      appendLog(`[notifNav] conversation ${id} not on this device - abandoning`);
      notifNav.clear();
      return;
    }

    // Unresolved channel: refetch the communities once, then let this effect re-run on the
    // resulting conversation update and select it.
    refreshedWorkspacesForTarget = id;
    appendLog(`[notifNav] channel ${id} unknown - refreshing communities before selecting`);
    void globalChannels.loadChannelWorkspacesFromBackend(channelsCtx()).then((refreshRan) => {
      if (notifNav.pending !== id) return;
      const loadError = globalChannels.workspacesLoadError;
      const outcome = landingAfterRefresh({
        refreshRan,
        targetLoaded: globalConvs.conversations.has(id),
        refreshFailed: loadError !== null,
      });
      // Our refetch never ran, or ran and failed: allow one more once it settles. On a failure the
      // online/foreground listener reloads on its own, and this effect re-runs on the result.
      if (outcome === 'retry') {
        refreshedWorkspacesForTarget = null;
        if (loadError)
          appendLog(`[notifNav] channel ${id} refresh failed (${loadError}) - holding`);
      }
      if (outcome !== 'abandon') return;
      appendLog(`[notifNav] channel ${id} still unknown after refresh - abandoning`);
      notifNav.clear();
    });
  });

  /**
   * A preview exists only to show the landing's target. If the reader leaves the landing before
   * the session is up (Back out of the thread, another tab), the row comes off the screen: left in
   * place it would be a conversation list of one, open to taps that would act with no session.
   *
   * A SECOND notification tapped before the session is up is the same case: the landing now names
   * another conversation, and the preview drawn for the first one would stay selected under it -
   * the reader would see, and type into, a thread they did not open. The preview is keyed by the
   * landing target it was drawn for (`previewLandingTarget` stores `notifNav.pending`), so any other
   * pending target, or none, ends it.
   */
  $effect(() => {
    const reason = landingPreviewDiscardReason({
      previewed: globalConvs.landingPreviewKey,
      loggedIn: globalSession.isLoggedIn,
      pending: notifNav.pending,
      // A send held on the landing thread keeps its row until `mlsReady` releases it there.
      heldTargets: globalConvs.landingHoldTargets,
    });
    if (reason === null) return;
    untrack(() =>
      globalConvs.discardLandingPreview(reason, globalMessaging.messageReactions, appendLog)
    );
  });

  /**
   * The won ranked Minesweeper games still owed to the server are resent wherever the app is: once the
   * session is up, when the link returns and on each foreground (a win is never lost to a closed page).
   */
  $effect(() => {
    const answered = sessionAnsweredFor();
    if (!answered) return;
    return startMinesweeperResend(answered);
  });

  /** Load MLS group members while a group call is active so all avatars can be shown. */
  $effect(() => {
    if (globalSession.callState === 'idle' || !globalSession.isLoggedIn) return;
    const groupId = globalSession.callService?.currentGroupId;
    const convo = globalConvs.currentConvo;
    if (!groupId || !convo || (convo.conversationType ?? 'group') === 'direct') return;
    void globalConvs.loadGroupMembers(groupId, convCtx());
  });

  let showPinModal = $state(false);
  /** True when the user has no prior MLS device on this browser - shown as "choose your PIN". */
  let isFirstPinSetup = $state(false);
  let pinError = $state('');
  /**
   * The gate's no-keypad state (`PinModal`'s `gateNotice`): a PIN typed now could not be used. Set
   * when this device was removed from the account, or when the gate could not learn whether this
   * account has a PIN yet ({@link pinGateRetry} then asks again). Cleared with the gate.
   */
  let pinGateNotice = $state('');
  /** The retry the no-keypad state offers, or `null` when its way on is "Se deconnecter". */
  let pinGateRetry = $state<(() => void) | null>(null);
  /**
   * The local state of this install is PROVEN to be another account's (`device_holds_other_account`:
   * the vaulted key opened `mls.bin` and its credential named someone else). While it holds, the gate
   * offers NO reset - `handlePinReset` -> `resetDeviceAsFresh` -> `removeMlsState` deletes the one
   * `mls.bin` of the install, the other account's state with it - and says why instead. This
   * account stays locked out on this phone, which is the safe outcome: nothing of the other
   * account is ever deleted from this one's session. Cleared by a sign-out, by a session expiry and
   * by a session.
   */
  let deviceHoldsOtherAccount = $state(false);
  /**
   * The last unlock could not READ the hardware-held key (`hardware_key_unreadable`): it may still
   * exist, so the gate withholds the reset - which would erase data a retry opens - and says why. Set
   * and cleared by every failed unlock (`applyPinFailure`), and cleared with the other flag.
   */
  let keyReadRefused = $state(false);
  /**
   * The last unlock accepted the PIN and met a saved state that opens under no key this device holds
   * (`offersDeviceRestart`): the gate shows its "start fresh on this device" button directly, never
   * behind "forgot PIN". Set and cleared by every failed unlock (`applyPinFailure`), cleared with the
   * flags above.
   */
  let restartOffered = $state(false);
  /**
   * Another tab holds an interrupted re-seal of this state (`reseal_owed_elsewhere`): neither the
   * restart nor the forgot-PIN reset is offered - both would wipe what that tab can still finish.
   */
  let resealOwedInOtherTab = $state(false);
  /**
   * The accounts this page has restarted as a new device ({@link restartThisDevice}). A second
   * proven-gone key right after a restart is not restarted again: it could only loop, so it is
   * accused and shown instead. A fact of this page, which a reload starts empty.
   */
  const restartedThisPage = new SvelteSet<string>();
  $effect(() => {
    if (globalSession.isLoggedIn) deviceHoldsOtherAccount = false;
  });
  // A reply typed in a notification while this page holds the MLS state is handed here - on iOS, and
  // on Android with the app in front (`quickReplyDrain.ts`): the signed-in session is its sender,
  // through the composer's own path.
  $effect(() => {
    if (!isMobileTauriRuntime()) return;
    // The account the native side stamped in `push_context.json` - the same id: only its replies
    // are taken.
    const accountId = globalSession.userId;
    if (!globalSession.isLoggedIn || !accountId) {
      setNativeQuickReplySender(null);
      return;
    }
    // Re-registered (so drained again) when the set of conversations changes: a reply put back
    // because its conversation was not loaded yet is sent once it is.
    void globalConvs.conversations.size;
    setNativeQuickReplySender({
      accountId,
      // How the queue SETTLED it, not merely that it was queued (review of #2843, H1). Written under
      // its reply id, so `heldAs` answers for it after a lost acknowledgement (review of #3927).
      send: async (reply) =>
        (await globalMessaging.sendTextTo(reply.text, reply.groupId, msgCtx(), reply.replyId))
          .outcome,
      heldAs: (replyId) => globalMessaging.heldAs(replyId, msgCtx()),
      tell: (kind) =>
        showToast(
          kind === 'waiting' ? m.chat_quick_reply_waiting() : m.chat_quick_reply_lost(),
          kind === 'waiting' ? 'info' : 'error',
          { durationMs: 8000 }
        ),
    });
    return () => setNativeQuickReplySender(null);
  });
  $effect(() => {
    if (globalSession.isLoggedIn) {
      keyReadRefused = false;
      restartOffered = false;
      resealOwedInOtherTab = false;
    }
  });
  // THE CALENDRIER'S PERSONAL LAYER TRAVELS ON "MES NOTES" (`timetable/personalLayerSync.ts`): the
  // carrier is how that module reaches the self thread, registered while a session is up and read at
  // call time, so a conversation change never re-registers it. A bare announcement never creates the
  // thread (`findSelf`); a change owed may (`ensureSelf`, silent, like "Tout marquer comme lu").
  $effect(() => {
    const deviceId = globalSession.myDeviceId;
    // Read OUTSIDE untrack: a cold start has no device key before the session unlocks, and the carrier
    // is registered again (and the screens reload the layer) when it arrives.
    void globalSession.deviceKeyB64;
    if (!globalSession.isLoggedIn || !globalSession.userId || !deviceId) return;
    untrack(() => {
      setPersonalCarrier({
        deviceId,
        deviceKey: () => globalSession.deviceKeyB64 || null,
        // Only a thread whose MLS tree holds this account's devices alone counts as "Mes notes".
        findSelf: async () => {
          const key = findSelfConversation(globalConvs.conversations)?.[0] ?? null;
          const accountId = globalSession.userId;
          if (!key || !accountId) return null;
          return (await selfTreeIsMine(convCtx().ensureMls(), key, accountId)) ? key : null;
        },
        ensureSelf: async () => {
          const outcome = await globalConvs.openSelfConversation(convCtx(), { silent: true });
          if (!outcome.ok || !outcome.key) {
            // "Arriving" is an expected state (another device's Welcome is on its way): the change
            // stays owed and the next flush asks again, with nothing to say each time.
            if (!outcome.ok && outcome.reason === 'self-conversation-arriving') return null;
            appendLog(
              `[CAL-PERSONAL] no self thread to carry it (${outcome.ok ? 'no key' : outcome.reason})`
            );
            return null;
          }
          return outcome.key;
        },
        send: sendCalendarPersonal,
      });
    });
    // A deletion made on another device won a tie against a note edit this device made (the deleting device never saw it): said, a deliberate delete is silent.
    const offLost = onPersonalNotesLostToDeletion(() =>
      showToast(m.timetable_layer_own_note_deleted(), 'info')
    );
    return () => {
      offLost();
      setPersonalCarrier(null);
    };
  });
  // THE NOTEPAD MOVES INTO "MES NOTES" (`notepadMigration.ts`): once per signed-in account whose
  // conversations are all drawn, from the leader tab only (a follower neither creates nor posts on
  // its own), and again when "Mes notes" itself appears here - the one fact a run waiting for it was
  // waiting on. A run in flight is never doubled: the second trigger joins it.
  //
  // THE KEY, NOT THE MAP: iterating the conversations subscribes to EVERY row's change, so a run that
  // ended owing the move (queued, waiting, unanswered) was started again - a notepad read, a key read
  // and a decrypt - by every message landing anywhere. Derived to the self row's key, the effect
  // re-runs only when "Mes notes" appears, goes or changes key.
  let notepadRun: Promise<unknown> | null = null;
  const selfConversationKey = $derived(
    findSelfConversation(globalConvs.conversations)?.[0] ?? null
  );
  $effect(() => {
    const accountId = globalSession.userId;
    if (!globalSession.isLoggedIn || !accountId || !globalConvs.conversationSourcesSettled) return;
    void selfConversationKey;
    untrack(() => {
      if (getTabLeadership() === 'follower' || notepadRun) return;
      notepadRun = runNotepadMigration({
        userId: accountId,
        readNotepad: readNotepadForMove,
        ensureSelfConversation: async () => {
          const outcome = await globalConvs.openSelfConversation(convCtx(), { silent: true });
          if (!outcome.ok) return { waiting: outcome.reason };
          return outcome.key ? { key: outcome.key } : { waiting: 'no conversation key answered' };
        },
        heldAs: (messageId) => globalMessaging.heldAs(messageId, msgCtx()),
        send: async (text, key, messageId) =>
          (await globalMessaging.sendTextTo(text, key, msgCtx(), messageId)).outcome,
        confirmMoved: confirmNotepadMoved,
        doneMark: notepadDoneMark(accountId),
        log: appendLog,
      })
        // Silent once the move is behind this account: that is every later session.
        .then((outcome) => {
          if (outcome !== 'done-before') appendLog(`[NOTEPAD] run ended: ${outcome}`);
        })
        .finally(() => {
          notepadRun = null;
        });
    });
  });

  // AN ANONYMOUS FORM'S ANSWER COPY REACHES "MES NOTES" (`forms/answerCopy.ts`): the copies the fill
  // page sealed into the device outbox are posted from the leader tab only, once the conversations
  // are drawn, whenever "Mes notes" appears here and whenever a copy is queued (this tab or another:
  // `onAnswerCopyQueued`). A pass in flight is never doubled: a trigger meanwhile asks for one more
  // pass after it, so a copy queued during a pass is not missed.
  let answerCopyRun: Promise<unknown> | null = null;
  let answerCopyAgain = false;
  let answerCopyTick = $state(0);
  $effect(() => onAnswerCopyQueued(() => (answerCopyTick += 1)));
  // An undecided tab that becomes the leader drains what is waiting (the role is not reactive).
  $effect(() => onLeaderTabChanged(() => (answerCopyTick += 1)));
  $effect(() => {
    const accountId = globalSession.userId;
    if (!globalSession.isLoggedIn || !accountId || !globalConvs.conversationSourcesSettled) return;
    void selfConversationKey;
    void answerCopyTick;
    untrack(() => {
      // The leader only: an UNDECIDED tab does not drain (it may turn out a follower).
      if (getTabLeadership() !== 'leader') return;
      if (answerCopyRun) {
        answerCopyAgain = true;
        return;
      }
      // BOUND at the start: this account and this key, whatever the session becomes meanwhile.
      const deviceKeyB64 = globalSession.deviceKeyB64;
      if (!deviceKeyB64) return;
      answerCopyRun = drainAnswerCopies({
        store: answerCopyStore(accountId),
        deviceKeyB64,
        isCurrent: () =>
          globalSession.userId === accountId && globalSession.deviceKeyB64 === deviceKeyB64,
        ensureSelfConversation: async () => {
          const outcome = await globalConvs.openSelfConversation(convCtx(), { silent: true });
          if (!outcome.ok) return { waiting: outcome.reason };
          return outcome.key ? { key: outcome.key } : { waiting: 'no conversation key answered' };
        },
        heldAs: (messageId) => globalMessaging.heldAs(messageId, msgCtx()),
        send: async (text, key, messageId) =>
          (await globalMessaging.sendTextTo(text, key, msgCtx(), messageId)).outcome,
        log: appendLog,
      })
        .then((outcome) => {
          if (outcome !== 'empty') appendLog(`[FORM-ANSWER-COPY] pass ended: ${outcome}`);
        })
        .finally(() => {
          answerCopyRun = null;
          if (answerCopyAgain) {
            answerCopyAgain = false;
            answerCopyTick += 1;
          }
        });
    });
  });

  // A NOTIFICATION NAMES A MEMBER BY THEIR NICKNAME IN THAT CONVERSATION (owner, 2026-11-14), and
  // the native push path reads it from the device's copy (`nicknameMirror.ts`): every register this
  // account stores is restated once per signed-in account, and every salon is placed in its
  // community whenever the list changes (a salon push names the salon, never its community).
  $effect(() => {
    const accountId = globalSession.userId;
    if (!globalSession.isLoggedIn || !accountId) return;
    untrack(() => mirrorStoredNicknames());
  });
  $effect(() => {
    if (!globalSession.isLoggedIn) return;
    noteSalonCommunities(globalChannels.channelWorkspaces);
  });

  // A GROUP PUSH IS TITLED BY THE NAME THIS DEVICE SHOWS (sealed names, slice B): the server is
  // never told a group's name, so a killed app's push path reads the device's copy
  // (`groupNameMirror.ts`). The set is derived from the rows the list draws, and restated whenever
  // it changes; an unchanged set writes nothing. The derived value is a TEXT, so a message that
  // changes no name re-runs the derivation but never the effect; it carries the account the rows
  // belong to, which tags the write (never the account signed in when the write runs).
  const groupNamesKey = $derived(
    globalSession.isLoggedIn && globalSession.userId
      ? JSON.stringify([
          globalSession.userId,
          heldGroupNames(globalConvs.conversations),
          heldGroupStandings(globalConvs.conversations),
          unnamedGroupIds(globalConvs.conversations),
        ])
      : ''
  );
  // The mirror is OPENED once per signed-in session of an account, never by a later row change: a
  // sign-out retires the account's copy while the session still reads as signed in, and only a new
  // session (the key emptied in between) writes it again.
  let groupNameMirrorOpenFor: string | null = null;
  $effect(() => {
    const key = groupNamesKey;
    if (!key) {
      groupNameMirrorOpenFor = null;
      return;
    }
    const [account, names, standings, unnamed] = JSON.parse(key) as [
      string,
      Record<string, string>,
      GroupNameStandings,
      string[],
    ];
    untrack(() => {
      if (groupNameMirrorOpenFor !== account) {
        groupNameMirrorOpenFor = account;
        openGroupNameMirror(account);
      }
      void mirrorGroupNames(account, names, standings, unnamed);
    });
  });
  // A SALON PUSH IS TITLED BY THE NAMES THIS DEVICE SHOWS (sealed community state, E2c): at E3 the
  // server holds no name to compose `<community> - #<salon>` from, so a killed app's push path reads
  // the device's copy (`channelNameMirror.ts`), derived from the rail's rows (the opened sealed
  // record's name when there is one) and restated whenever it changes. A TEXT key, as above, tagged
  // with the account the LIST was drawn for (`workspacesOwner`), never the one signed in: a sign-in
  // without a sign-out must not write the next account's copy with the previous account's names.
  const channelNamesKey = $derived(
    globalSession.isLoggedIn && globalChannels.workspacesOwner
      ? JSON.stringify([
          globalChannels.workspacesOwner,
          heldSalonNames(globalChannels.channelWorkspaces),
        ])
      : ''
  );
  let channelNameMirrorOpenFor: string | null = null;
  $effect(() => {
    const key = channelNamesKey;
    if (!key) {
      channelNameMirrorOpenFor = null;
      return;
    }
    const [account, salons] = JSON.parse(key) as [string, Record<string, MirroredSalon>];
    untrack(() => {
      if (channelNameMirrorOpenFor !== account) {
        channelNameMirrorOpenFor = account;
        openChannelNameMirror(account);
      }
      void mirrorChannelNames(account, salons);
    });
  });
  // A GROUP NOTIFICATION'S HEADER CIRCLE IS THE GROUP'S PICTURE, never the sender's: the push path
  // cannot ask this WebView for it, so the picture id of EVERY group row is stated natively beside
  // the names (`groupPicturesNative.ts`), independent of the share suggestions. A TEXT key, so a
  // message that changes no picture never re-runs the effect.
  const groupPicturesKey = $derived(
    globalSession.isLoggedIn && globalSession.userId
      ? JSON.stringify(heldGroupPictures(globalConvs.conversations))
      : ''
  );
  $effect(() => {
    const key = groupPicturesKey;
    if (!key) return;
    const pictures = JSON.parse(key) as Record<string, string>;
    untrack(
      () =>
        // The bytes of an ENCRYPTED picture first, so the first push after the statement finds it.
        void cacheSealedGroupPictures(sealedGroupPictures(globalConvs.conversations)).then(() =>
          publishGroupPictures(pictures)
        )
    );
  });
  // THE KEY OF AN ENCRYPTED GROUP PICTURE LIVES ON THE ROW, and the avatars read it from a registry
  // (`groupImageRefs.svelte.ts`): the registry is restated from the rows whenever one of them
  // changes, so a picture restored at boot, or stated by another tab, is readable. A TEXT key, so a
  // message that changes no picture never re-runs the effect.
  const groupImageRefsKey = $derived(
    globalSession.isLoggedIn && globalSession.userId
      ? JSON.stringify(
          [...globalConvs.conversations.values()]
            .filter((c) => c.imageRef && c.imageMediaId)
            .map((c) => [c.id, c.imageMediaId, c.imageRef])
        )
      : ''
  );
  $effect(() => {
    if (!groupImageRefsKey) {
      untrack(() => forgetGroupImageRefs());
      return;
    }
    untrack(() => syncGroupImageRefs(globalConvs.conversations.values()));
  });
  let pinLoading = $state(false);
  /** The PIN typed on the gate, bound to `PinModal` so a refusal can empty it (`refusePinAttempt`). */
  let pinEntry = $state('');
  let pinStep = $state('');
  let biometricConfigured = $state(false);
  // "Stay signed in" opt-in (browser only): persists the PIN vault across browser restarts.
  // Offered on the PIN modal; initialised from the stored preference so it reflects a prior choice,
  // and, on an install that never made one, TICKED in the app and UNTICKED on the web (owner,
  // 2026-11-16, decisions 14 and 24; docs/wiki/sessions.md).
  // Disabled once biometrics are configured, because the saved PIN would never be used (the
  // biometric flow takes over at the next launch).
  // A PASSING COMPUTER IS NEVER OFFERED "Rester connecte": the device key stays session-scoped, so a
  // closed tab keeps no way back in (docs/wiki/visitor-sign-in.md). Read from the server's sign-in answer.
  let pinOnPassingComputer = $derived(isVisitorAccount(globalSession.userId || currentUserId()));
  let showStaySignedIn = $derived(!biometricConfigured && !pinOnPassingComputer);
  let pinStaySignedIn = $state(pinGateStaySignedInDefault());

  // Post-login biometric enrolment offer sheet (Tauri only)
  let showBiometricEnrollSheet = $state(false);
  let biometricCheckedForEnrollment = $state(false);

  // "PIN changed on another device" recovery (offered on a mismatch when local state exists).
  let canRecoverPin = $state(false);
  let showRecoverModal = $state(false);
  let recoverError = $state('');
  let recoverLoading = $state(false);
  let recoverProgress = $state<import('$lib/utils/chat/pinChange').PinOperationProgress | null>(
    null
  );

  // The account PIN was RESET on another device while this one is unlocked: re-seal this device's
  // history under the new PIN while the old key is still in memory (owner, 2026-12-02).
  let showResealModal = $state(false);
  let resealError = $state('');
  let resealLoading = $state(false);
  let resealProgress = $state<import('$lib/utils/chat/pinChange').PinOperationProgress | null>(
    null
  );

  /**
   * Offers the re-seal when the account's PIN was reset on another device - told by the server
   * (`pin_reset_elsewhere`), or found on a reconnect or a return to the screen
   * ({@link checkPinResetElsewhere}). Only to a live session in the leader tab on a PIN-derived key
   * (`resealApplies`, which reads the SETTLED scheme: a phone mid-move to the hardware key is still
   * pin-derived): a gate holds no key to re-seal with, and a hardware-held key is no function of the PIN.
   */
  async function offerResealAfterReset() {
    if (!globalSession.isLoggedIn) {
      appendLog('[PIN_RESEAL] no live session - nothing held to re-seal, the next unlock decides');
      return;
    }
    if (showResealModal) return;
    if (!(await globalSession.resealApplies(appendLog))) return;
    resealError = '';
    showResealModal = true;
  }

  /**
   * Asks whether the account's PIN was reset since this state was sealed, and offers the re-seal when
   * it was. The frame is sent once, to the devices connected at that moment; this is how one asleep
   * or offline then - or whose modal was closed - is asked again.
   */
  async function checkPinResetElsewhere(trigger: string) {
    if (!globalSession.isLoggedIn || showResealModal) return;
    // A reconnect and a return to the screen fire together: one check at a time.
    if (resealCheckInFlight) return;
    resealCheckInFlight = true;
    try {
      if (await globalSession.pinResetElsewhereSuspected(appendLog)) {
        appendLog(`[PIN_RESEAL] a reset elsewhere found on ${trigger} - offering the re-seal`);
        await offerResealAfterReset();
      }
    } finally {
      resealCheckInFlight = false;
    }
  }
  let resealCheckInFlight = false;

  /** Runs the re-seal with the typed NEW PIN; the modal stays open on every outcome but success. */
  async function handleResealSubmit(_unused: string, newPin: string) {
    resealError = '';
    resealLoading = true;
    resealProgress = { percent: 0, stage: 'verify' };
    try {
      const outcome = await globalSession.resealAfterResetElsewhere(newPin, appendLog, (p) => {
        resealProgress = p;
      });
      if (outcome === 'resealed' || outcome === 'not_needed') {
        // Both mean the stores are under the new PIN; the recorded salt says so to the next check.
        showResealModal = false;
        if (outcome === 'resealed') showToast(m.auth_pin_reseal_done(), 'info');
        return;
      }
      resealError =
        outcome === 'pin_not_chosen'
          ? m.auth_pin_reseal_not_chosen()
          : outcome === 'salt_moved'
            ? m.auth_pin_reseal_salt_moved()
            : m.auth_pin_reseal_mismatch();
    } catch (e) {
      resealError = localizedMessage(e, m.auth_pin_recovery_failed());
      console.error('[PIN_RESEAL] the re-seal failed:', e);
    } finally {
      resealLoading = false;
      resealProgress = null;
    }
  }

  /**
   * Enables the recovery link when a local MLS state exists and a PIN the server accepted did not
   * open it (`isRecoverableWithOldPin`): never on a plain mismatch, which is answered by retyping.
   *
   * Branches on the machine-readable {@link LoginErrorCode}, never on the message: the
   * message is localized, so a regex over it stops matching as soon as the locale changes.
   */
  async function evaluateRecoverable(uid: string, code: LoginErrorCode | undefined) {
    if (!uid || !code || !isRecoverableWithOldPin(code)) {
      canRecoverPin = false;
      return;
    }
    try {
      const { hasMlsState } = await import('$lib/utils/hex');
      canRecoverPin = await hasMlsState(uid);
    } catch (e) {
      // Whether a saved state exists is not known: the old-PIN recovery is not offered on it.
      console.warn('[MLS] the saved state could not be measured - no old-PIN recovery offered:', e);
      canRecoverPin = false;
    }
  }

  /**
   * WHAT A FAILED UNLOCK CHANGES ABOUT THE MODAL, in the one place all three attempts pass through.
   *
   * A FIRST SETUP CANNOT FAIL ON A STATE IT DOES NOT HAVE. `isFirstPinSetup` is a SERVER fact -
   * no `PinVerifier` row for this account - and `local_state_unopenable` is a LOCAL one, so the
   * two can be true at once and the modal had no reading of that pair. It took the server's:
   * `isFirstSetup` relabels the gate "Premiere connexion", and it is also what hides BOTH exits
   * the error names - the old-PIN recovery and the reset. The reader was then told that only a
   * reset restores access, on a screen carrying no reset. Measured on W2, 2026-09-21.
   *
   * THE PATHS DISAGREED, WHICH IS THE PROOF. `onSavedPinFailed` has always cleared the flag; the
   * two interactive handlers never did, and they are the ones a person reaches by typing. One
   * implementation now, branching on the typed code and never on the message.
   */
  /**
   * The account has NO PIN, as the server or a reset just proved: the gate asks one (twice), and this
   * device's `pinProven` marker is dropped so no later gate draws "returning" from it.
   */
  function enterFirstPinSetup(uid: string) {
    isFirstPinSetup = true;
    forgetPinProven(localStorage, uid);
  }

  function applyPinFailure(uid: string, code: LoginErrorCode | undefined) {
    // A PASSING COMPUTER'S ENDING AT THE GATE (its device reset, a binding refused, the durable-browser
    // refusal) does not wait for a "Se deconnecter": the ending recorded the owed leave, and the page
    // leaves now through the identity providers (a closed tab leaves it to the next load).
    if (leaveAfterPassingEnding()) {
      appendLog(`[PIN] Passing computer (${code}) - leaving through its identity providers now.`);
      return;
    }
    const removedNotice = noKeypadNoticeFor(code);
    if (removedNotice) {
      // THIS DEVICE WAS REMOVED FROM THE ACCOUNT (PIN audit row 18, 2026-11-20): the gate's own state,
      // no keypad - see `noKeypadNoticeFor`. The way on is the gate's "Se deconnecter".
      canRecoverPin = false;
      restartOffered = false;
      resealOwedInOtherTab = false;
      pinError = '';
      pinGateRetry = null;
      pinGateNotice = removedNotice;
      appendLog(
        `[PIN] This device was removed from the account (${code}) - gate shown without a keypad.`
      );
      return;
    }
    if (code === 'account_deleted') {
      // An account deleted from this device, or a device its owner revoked whose wipe is still owed:
      // nothing to retry and nothing to recover. No salt for a next try and no state lookup - only
      // the recovery a previous failure may have offered is withdrawn. Each said as what it is: a
      // revoked device's account still exists (round 9 of the review of #2919).
      canRecoverPin = false;
      appendLog('[PIN] No salt and no recovery asked - this account was deleted from this device.');
      return;
    }
    if (code === 'pin_reset_unsettled') {
      // A "forgot PIN" reset of this account waits for the server's answer: nothing was opened, so
      // there is no salt to ask and no recovery to evaluate. The retry IS the settle, asked again
      // now - online, it settles the reset and the gate follows its outcome (round 10 of #2919).
      appendLog('[PIN_RESET] the sign-in waits for an unsettled reset - its settle is asked again');
      void settleUnsettledPinResetOf(uid);
      return;
    }
    if (code && provesLocalStateExists(code)) isFirstPinSetup = false;
    // THE SERVER'S ANSWER DECIDES THE GATE'S SHAPE: `not-set` proves the account has no PIN (the gate
    // asks one, twice), a `mismatch` proves it has one (a creation that met another device's PIN).
    if (code === 'pin_not_set') enterFirstPinSetup(uid);
    if (code === 'pin_mismatch') isFirstPinSetup = false;
    keyReadRefused = withholdsResetForUnreadKey(code);
    restartOffered = offersDeviceRestart(code);
    resealOwedInOtherTab = code === 'reseal_owed_elsewhere';
    // A TYPED PIN CAN MEET ANOTHER ACCOUNT'S STATE TOO, not only a saved unlock: `mls.owner` names
    // that account when this one's key does not open `mls.bin`. Read on every path, or the keypad
    // path offered the reset the saved-unlock path withheld.
    noteOtherAccountState(code);
    void evaluateRecoverable(uid, code);
    askSaltForNextTry();
  }

  /**
   * Withholds the reset when the failure PROVES this install's state is another account's
   * (`provesOtherAccountState`), whichever path met it - the saved unlock or the keypad.
   */
  function noteOtherAccountState(code: LoginErrorCode | undefined) {
    if (provesOtherAccountState(code)) {
      deviceHoldsOtherAccount = true;
      appendLog(
        "[MLS] This install's MLS state is another account's - the reset is withheld at the gate."
      );
    }
  }

  /**
   * The last submit consumed its salt; the next one gets its own, asked while the person retypes.
   *
   * ONE PLACE FOR EVERY FAILED UNLOCK THAT LEAVES THE KEYPAD UP, which is why it is called from
   * `applyPinFailure`: the keypad's own wrong-PIN handler, the saved-PIN path and the biometric
   * button all pass through there. Never after a revocation: `applyPinFailure` returns before it, the
   * device has just been returned to a fresh install and there is no session to ask the salt with.
   */
  function askSaltForNextTry() {
    if (isFirstPinSetup) return;
    globalSession.prefetchPinSalt(appendLog);
  }

  /**
   * This install's device id for `uid` (`ACCOUNT_KEY.deviceId`), or `undefined` when none is stored
   * or storage refuses - the server then tells every device, this one included, which holds no
   * session to re-seal at its gate.
   */
  function thisInstallDeviceId(uid: string): string | undefined {
    try {
      return localStorage.getItem(ACCOUNT_KEY.deviceId(uid)) ?? undefined;
    } catch (e) {
      appendLog(`[PIN_RESET] this install's device id could not be read: ${String(e)}`);
      return undefined;
    }
  }

  /** Opens the recovery modal (old PIN → new PIN, no data loss). */
  function handleOpenRecover() {
    recoverError = '';
    showRecoverModal = true;
  }

  /** Runs the cross-device PIN recovery, then closes the modals on success. */
  async function handleRecoverSubmit(oldPin: string, newPin: string) {
    recoverError = '';
    recoverLoading = true;
    recoverProgress = { percent: 0, stage: 'verify' };
    let failMsg = '';
    try {
      await globalSession.recoverPin(
        { ...sessionCb(), onLoginFailed: (m: string) => (failMsg = m), onMlsReady: () => {} },
        oldPin,
        newPin,
        (progress) => {
          recoverProgress = progress;
        }
      );
      if (!globalSession.isLoggedIn) {
        // The session reports its own refusal through `onLoginFailed`, already localized; the
        // literal that used to stand here was the one English sentence this modal could show. It
        // is a `LocalizedError` for the same reason: the catch below shows a `LocalizedError`'s
        // message and replaces every other one, so a bare `Error` here would lose this sentence.
        throw new LocalizedError(failMsg || m.auth_pin_recovery_login_failed());
      }
      showRecoverModal = false;
      showPinModal = false;
      canRecoverPin = false;
      pinError = '';
    } catch (e) {
      // `recoverPinImpl` throws a `LocalizedError` for each refusal the reader has to tell apart -
      // the old PIN, the new PIN, no local state, a server that would not answer. Anything else is
      // dev prose and the declared line stands in its place.
      recoverError = localizedMessage(e, m.auth_pin_recovery_failed());
      appendLog(`[PIN_RECOVER] failed: ${String(e)}`);
      // Read from the TYPE: a reset waiting for the server is settled again, as at the gate.
      const uid = globalSession.userId || currentUserId();
      // A DEAD SESSION OR A REMOVED DEVICE IS ROUTED AS THE LOGIN ROUTES IT (`routeOfRecoveryFailure`).
      const route = routeOfRecoveryFailure(e);
      if (route?.kind === 'session-expired') void handleSessionExpired();
      if (route?.kind === 'removed') {
        showRecoverModal = false;
        applyPinFailure(uid || '', route.code);
      }
      if (e instanceof LoginFailure && e.code === 'pin_reset_unsettled' && uid) {
        void settleUnsettledPinResetOf(uid);
      }
      // A state no PIN opens: the gate below offers to start this device fresh, as at the unlock.
      if (e instanceof LoginFailure && offersDeviceRestart(e.code)) restartOffered = true;
      // The account has NO PIN: nothing to recover to, so the gate asks one, twice.
      if (e instanceof LoginFailure && e.code === 'pin_not_set' && uid) {
        showRecoverModal = false;
        enterFirstPinSetup(uid);
        pinError = recoverError;
      }
    } finally {
      recoverLoading = false;
      recoverProgress = null;
    }
  }

  let showBiometricSheet = $state(false);
  /** Lets startLoginFlow() know the user chose "use the PIN code" rather than biometrics on
   *  the BiometricBottomSheet. */
  let biometricCancelled = $state(false);

  function onBiometricSkip() {
    biometricCancelled = true;
    showBiometricSheet = false;
  }

  /**
   * Returns false when the encryption PIN must not be asked for at all.
   *
   * Two independent facts refuse it, and both are known BEFORE the keypad is mounted. The platform
   * gates - minimum version, maintenance - refuse an unlock the server would not honour. The dead
   * refresh credential refuses one the client cannot use: a correct PIN would unlock MLS state for
   * a session that is already over, and the user would be redirected to the login gate a second
   * later having typed a secret for nothing (measured on W1, 2026-08-28).
   *
   * Named for the question rather than for one of its two answers, because it is now both.
   *
   * SYNCHRONOUS ON PURPOSE: both facts are already in memory, and the signature is what keeps a
   * future caller from putting I/O back in front of the unlock.
   */
  function mayPromptForPin(): boolean {
    if (isRefreshCredentialProvenDead()) {
      appendLog('[platform] PIN prompt declined - refresh credential already proven dead.');
      return false;
    }
    // THE VERDICT IS ALREADY HERE, AND WAITING FOR A FRESHER ONE COST EVERY LAUNCH A ROUND TRIP.
    //
    // The probe below used to be awaited here. The store hydrates `lastCheck` from cached server
    // metadata synchronously at import, and the root layout fires a refresh on mount, so that wait
    // never produced the FIRST verdict - only a newer one - while `GET /api/version` sat in front
    // of the unlock. On a degraded link that is not a small cost: the probe carries a retry ladder of
    // 3 x 8 s timeouts plus backoff, so the fingerprint prompt could be held back ~26 s before
    // answering from exactly the cache consulted below (Pixel 6a, 2026-09-15).
    //
    // Nothing is weakened by reading it now. A verdict that BLOCKS still refuses the prompt here,
    // and a refresh that lands on a blocking answer afterwards is not lost: `PlatformGateOverlay`
    // is mounted in the root layout and derives from this same store, so it raises itself over
    // whatever the session has reached. The gate is the overlay; this call is the shortcut.
    void refreshAppVersionCheck({ reuseAnswer: true });
    if (shouldBlockSessionUnlock(isGlobalAdmin())) {
      appendLog('[platform] MLS unlock blocked (maintenance or minimum version gate)');
      return false;
    }
    return true;
  }

  /**
   * The ONE place the keypad is put on screen. A keypad on screen means a PIN is owed, so the
   * unlock fact is set back to "needs the member" here and nowhere else: every caller that draws
   * the keypad also hides the community list and holds the pre-session listing (F1).
   */
  function showPinGate(reason: string): void {
    noteUnlockNeedsMember();
    appendLog(`[PIN] Keypad shown (${reason}) - the unlock is owed to the member`);
    showPinModal = true;
  }

  /**
   * Opens the PIN modal for the given user.
   *
   * THE GATE IS DRAWN ON THE LOCAL FACT WHEN THERE IS ONE. A device on which the server accepted
   * this account's PIN (`pinProven`, written after `ok` or `registered`) is a returning one, so the
   * server's `pin-status` - which waited for the token refresh, then a round trip, ~0.5 s of a cold
   * start behind a notification - is asked only by a device holding no such proof.
   * See {@link firstPinSetupFromDevice}.
   */
  async function openPinModal(uid: string, opts?: { deviceIdUnproven?: boolean }) {
    // A PIN is owed: the device is locked from here until the unlock, whatever page is shown (F1).
    noteUnlockNeedsMember();
    if (!mayPromptForPin()) return;
    globalSession.userId = uid;
    // An attempt that just FAILED leaves no proof worth reading: the server is asked.
    const knownLocally = opts?.deviceIdUnproven ? null : firstPinSetupFromDevice(localStorage, uid);
    if (knownLocally !== null) {
      appendLog('[PIN] Gate drawn from the PIN proof on this device - no pin-status round trip');
      isFirstPinSetup = knownLocally;
    } else {
      const status = await askPinStatus({
        baseUrl: deliveryUrl(),
        userId: uid,
        getToken,
        log: appendLog,
      });
      if (status.kind === 'session-ended') {
        // A 401/403 is an ANSWER about the session, never "retry": the dead-session path owns it.
        appendLog('[PIN] pin-status refused the session - handing it to the session-expired path.');
        void handleSessionExpired();
        return;
      }
      if (status.kind === 'unanswered') {
        // NOT "returning" and NOT "first setup": the gate cannot know which, so it draws neither
        // keypad and asks to retry (PIN audit row 16, 2026-11-20).
        isFirstPinSetup = false;
        pinError = '';
        pinGateNotice = status.message;
        pinGateRetry = () => void retryPinStatus(uid, opts);
        showPinGate('pin status unanswered');
        return;
      }
      isFirstPinSetup = status.kind === 'first-setup';
    }
    // The salt does not depend on the PIN, so it is asked while the person types. A first setup
    // is excluded: on a user without a salt that GET is a write (see `prefetchPinSaltImpl`).
    // The gate's shape is known: a no-keypad state drawn by an earlier attempt gives way to it. Not
    // before - a retry in flight keeps its notice and its disabled button until the answer.
    pinGateNotice = '';
    pinGateRetry = null;
    if (!isFirstPinSetup) globalSession.prefetchPinSalt(appendLog);
    showPinGate('open');
  }

  /**
   * The no-keypad state's "Reessayer": asks `pin-status` again, the button disabled while it is in
   * flight (`pinLoading`), so one press is one question.
   */
  async function retryPinStatus(uid: string, opts?: { deviceIdUnproven?: boolean }) {
    if (pinLoading) return;
    pinLoading = true;
    try {
      await openPinModal(uid, opts);
    } finally {
      pinLoading = false;
    }
  }

  /**
   * Called when the session is definitively dead (refresh cookie expired/revoked). Rather
   * than leave a "Session expired" message stuck in the PIN modal - which strands the user
   * with no clear action - close the modal, clear the auth state, and redirect straight to
   * the login page so they can sign in again.
   *
   * ONE DEAD SESSION IS ANSWERED DIFFERENTLY: one the server ended BECAUSE ITS OWNER REVOKED THIS
   * DEVICE (`revokedDeviceOfEndedSession`, latched from the refresh refusal, naming this device). That device
   * is returned to a fresh install - the same reset the `device_revoked` frame runs, joined if it is
   * already running - before the redirect. Read from the latch, not from whoever called: the
   * notifier, a login that met the dead session, and a late handler's replay all land here, and the
   * reset must not depend on which came first. Measured on DEV-2 (2026-10-25): the frame's check met
   * the dead session, read "not revoked", and this generic sign-out kept every local store.
   */
  async function handleSessionExpired(
    outcome?: SessionExpiredOutcome,
    verdictTarget?: SessionExpiredTarget | null
  ) {
    // RELEASING THIS CALLER IS NOT THE LOGOUT, AND DEDUPLICATING THEM TOGETHER SILENCED THE
    // TRIGGER. `_sessionExpiredHandled` answers "has a logout already run for this expiry" -
    // several observers reach the same verdict at once (the global notifier, the promotion path, a
    // login attempt) and one logout is enough. It was also, wrongly, gating the part that releases
    // whoever is waiting RIGHT NOW, and those two have different lifetimes: the first is true once
    // per expiry, the second is true again on every single submit.
    //
    // Measured on W1, 2026-08-28. The session had expired earlier, so the guard was already set.
    // A PIN submit then ran `loginImpl` -> `getToken()` -> `refresh()`, which is latched once a
    // 401 has proven the cookie dead, threw `SessionExpiredError`, and reached here - where this
    // function returned at the guard without touching the modal. `handlePinSubmit` clears its
    // watchdog on `onMlsReady` and `onLoginFailed` only, so nothing cleared it: ten seconds later
    // the spinner was unblocked with "Le deverrouillage prend plus de temps que prevu. Veuillez
    // reessayer." - an invented cause, and advice that can never work, since the latch is
    // permanent by design and only a fresh credential clears it. The client's own log said exactly
    // what had happened; the modal said something else.
    //
    // So the release is unconditional and runs first. Every line of it is idempotent.
    dismissAuthPrompts();
    pinError = '';
    // The refused account leaves with its session: kept, the flag withheld the reset from the NEXT
    // account's gate on this shell (the root layout outlives `/login`), which may be the owner's.
    deviceHoldsOtherAccount = false;
    keyReadRefused = false;
    restartOffered = false;
    resealOwedInOtherTab = false;
    _loginInProgress = false;
    globalSession.isLoginInProgress = false;

    if (_sessionExpiredHandled) {
      // NOT A SILENT RETURN. This is the branch that used to swallow the whole event, and the only
      // trace it can leave is this line.
      appendLog('[AUTH] Session expired again - the logout already ran; released the PIN modal.');
      return;
    }
    _sessionExpiredHandled = true;
    // The page the user was GOING to is read before `clearAuth` awaits: a deep link's navigation is
    // usually still in flight here (its `load` is what met the 401), and `navigating.to` is the
    // only place that target lives. A bare `/login` dropped a tapped post push (Mi 9T, 2026-10-08).
    const loginPath = loginAfterSessionExpiry(
      navigating.to?.url ??
        verdictTarget ??
        (typeof window === 'undefined' ? null : window.location)
    );
    // A session the server ended BECAUSE ITS OWNER REVOKED THIS DEVICE resets the device first. The
    // account is the refused credential's: on a cold start no login has named it to the session yet.
    //
    // The sign-out is `endExpiredSession`'s decision: the revoked-device reset's own `clearAuth` counts.
    // A PASSING COMPUTER'S ENDING then leaves through its identity providers instead of `/login`
    // (`leaveEndedSession`). One function runs both, the one the tests drive.
    await endExpiredSessionAndLeave({
      outcome,
      settleRevocation: () =>
        globalSession.settleSessionEndByRevocation(
          sessionCb(),
          globalSession.userId || currentUserId() || ''
        ),
      // An end nobody chose: the mail outbox, sealed under the device key the expiry does not touch,
      // is kept and replayed after the same account signs in again (`ClearAuthOptions`).
      signOut: (cause) => clearAuth(cause, { keepOwedMail: true }),
      loginPath,
      log: appendLog,
      leavePassing: () => leaveAfterPassingEnding(),
      goToLogin: () => void goto(resolve(internalPath(loginPath)), { replace: true }),
    });
  }

  /**
   * A lost MLS session (`reportMlsSessionLost`): the live session ends on this device and the account
   * reopens at the PIN gate. NOT `handleSessionExpired`: nothing here is a 401/403, so nothing is
   * revoked, erased or signed out - see `reopenAtPinGate`.
   */
  async function handleMlsSessionLost(why: MlsSessionLoss) {
    forgetOwedReturn();
    await reopenAtPinGate({
      why,
      endLiveSession: () => globalSession.endLostSession(sessionCb()),
      releaseLoginFlow: () => {
        dismissAuthPrompts();
        pinError = '';
        _loginInProgress = false;
        globalSession.isLoginInProgress = false;
      },
      openPinGate: () => openPinModal(globalSession.userId || currentUserId() || ''),
      log: appendLog,
    });
  }

  /**
   * THE QUICK REPLIES THE LEAVING ACCOUNT TOOK AND NEVER SETTLED are settled from what ITS store
   * holds, so no banner stays "sending" for an account that left (review of #3927). The context is
   * captured NOW - the teardown drops the session's reference to the store - and nothing waits for
   * the settlement: `clearAuth` needs the teardown synchronous.
   */
  function settleLeavingQuickReplies(): void {
    const leaving = globalSession.userId;
    if (!leaving || !isMobileTauriRuntime()) return;
    const leavingCtx = msgCtx();
    void settleNativeQuickRepliesAtSignOut(leaving, (replyId) =>
      globalMessaging.heldAs(replyId, leavingCtx)
    );
  }

  /**
   * The device half of every sign-out, run by `clearAuth` before it drops the credential.
   *
   * TWO THINGS OUTLIVED A SIGN-OUT, AND TOGETHER THEY LOCKED THE NEXT SIGN-IN OUT (Mi 9T,
   * 2026-10-14, 2 of 2). The live session kept running - so the foreground resume after the sign-in
   * browser reconnected it before the OIDC callback had its token, met the dead credential and set
   * `isLoggedIn` false behind the callback's back - and `_loginInProgress`, which the login that
   * SUCCEEDED never releases, still said a login owned the flow. Every later trigger (`afterNavigate`,
   * the user-id effect) returned on it: no PIN gate, no vault unlock, "Connexion en cours..." for
   * four minutes, and only a relaunch recovered. Ending the session here removes the race; releasing
   * the latch here is what lets the next sign-in start, whatever ended the previous one.
   */
  function handleSignedOut(): void {
    noteUnlockNeedsMember();
    forgetOwedReturn();
    // Before the teardown below lets go of the leaving account's store.
    settleLeavingQuickReplies();
    globalSession.endSession(sessionCb());
    // After the teardown, and whether or not there was a live session to tear down: the community
    // list of the leaving account goes, and a listing started on its token stops (F1/F2).
    globalChannels.forgetAccount(appendLog);
    // ...and so do its staged attachments and armed replies, keyed by ids the next account may share.
    globalMessaging.forgetAccount(appendLog);
    // ...and the media held by a closed new-post composer (`holdPostComposerMedia`).
    forgetPostComposerMedia();
    // ...and the salon grants seen, which order the next account's removals against nothing of theirs.
    salonGrants.clear();
    // ...and the revocation answers it was given, which the next account must ask for itself.
    forgetRevokedLeafAnswers();
    // ...and the key-group versions its passes converged on, which vouch for its trees only.
    forgetAllKeyGroupConvergence();
    // ...and the removals this device deferred to an actor, which a release is matched against.
    forgetDeferredRemovals();
    // ...and a landing it left pending, which the next login would otherwise inherit and hold on.
    notifNav.clear();
    _loginInProgress = false;
  }

  /**
   * The PIN gate's way out, and the ONE that destroys nothing.
   *
   * The gate stopped being dismissible on 2026-09-05 (see the comment on `PinModal.svelte`), which
   * makes an exit mandatory rather than optional: without one, a person who has forgotten their PIN
   * has only the destructive reset, and a modal that cannot be closed and offers nothing but "erase
   * my message history" is a softlock with a button on it.
   *
   * IT IS THE APP'S ORDINARY SIGN-OUT, deliberately - `clearAuth()` then `leaveSignedOut()` (which
   * also ends the MiConnect session), the same two lines the navbar's logout runs. `clearAuth` ends the session on the server, drops the access
   * token, the refresh credential and the persisted ACKs, and touches NOTHING that a PIN protects:
   * `mls.bin`, the message database and the device key vault are all still there afterwards. The
   * user asked for exactly this ("deconnecter seulement, garder l'etat"), and it is what makes the
   * exit safe to offer without a confirmation step.
   *
   * THE GATE COMES DOWN LAST, which is the opposite order to `handleSessionExpired` and for the
   * opposite reason. There, callers are blocked on a promise and the release is what unblocks them.
   * Here nobody is waiting: the person pressed a button, and taking the gate down before `clearAuth`
   * has come back would show them the app they are not allowed into for as long as the round trip
   * lasts. `PlatformGateOverlay` holds its own gate the same way, on the same argument.
   */
  async function handlePinSignOut() {
    // Mails owed on the device are said first; a "no" leaves the person at the gate (D16).
    if (!(await confirmChosenSignOut())) return;
    deviceHoldsOtherAccount = false;
    keyReadRefused = false;
    restartOffered = false;
    resealOwedInOtherTab = false;
    // THE SIGN-OUT EARNS THE NEXT TRY of an identity rotation that failed every time (`identityRotationFailures.ts`).
    const leavingUid = globalSession.userId || currentUserId();
    if (leavingUid) resetRotationFailures(leavingUid, 'sign-out at the PIN gate');
    appendLog(
      pinOnPassingComputer
        ? '[AUTH] Sign-out from the PIN gate of a passing computer - ending the session, erasing the local state.'
        : '[AUTH] Sign-out from the PIN gate - ending the session, keeping the local state.'
    );
    // A failure here is a failure to REVOKE, never a reason to strand the user on a gate they asked
    // to leave - and a swallowed one would leave nothing behind, so it is accused by name.
    await endSessionByChoice('pin-gate').catch((e) =>
      appendLog(`[AUTH] Sign-out: the session end failed - ${e}`)
    );
    await leaveSignedOut();
    dismissAuthPrompts();
    pinError = '';
    _loginInProgress = false;
    globalSession.isLoginInProgress = false;
  }

  /**
   * Called when a stored PIN is rejected; resets state and shows the PIN modal again.
   *
   * Re-asking is only worth it while a session could still use the answer. A login that failed
   * BECAUSE the refresh credential is dead arrives here like any other rejection, and putting the
   * keypad back up then asks for a secret whose verification is already impossible - the same
   * defect `mayPromptForPin` exists to prevent, reached from the one path that does not go through
   * it. The latch is synchronous, so the check costs nothing and needs no await here.
   */
  function onSavedPinFailed(msg: string, code?: LoginErrorCode) {
    if (isRefreshCredentialProvenDead()) {
      appendLog('[platform] Stored PIN rejected on a dead session - not re-prompting.');
      showPinModal = false;
      return;
    }
    pinError = msg;
    // A REFUSED VAULT SAYS NOTHING ABOUT THIS ACCOUNT'S PIN - not even that it has one: the vault
    // was another account's, or an older build's that could not prove itself. So the gate is drawn
    // from the SERVER, never assumed "returning" - and not from the device id either, which the
    // refused attempt itself may have just minted (`openPinModal`).
    if (isVaultRefusal(code)) {
      noteOtherAccountState(code);
      appendLog('[VAULT] Saved unlock refused for this account - drawing its own PIN gate.');
      void openPinModal(globalSession.userId || currentUserId() || '', { deviceIdUnproven: true });
      return;
    }
    isFirstPinSetup = false;
    showPinGate('saved unlock failed');
    applyPinFailure(globalSession.userId || currentUserId() || '', code);
  }

  // Guard against concurrent login attempts (e.g. onMount + afterNavigate both firing).
  let _loginInProgress = false;
  // Guard against several observers reaching the "session is dead" verdict at once.
  let _sessionExpiredHandled = false;

  /** Closes PIN/biometric modals as soon as MLS unlocks; catch-up continues in the background. */
  function dismissAuthPrompts() {
    if (appLockHeldForCall()) {
      // A SESSION OPENED FOR A CALL KEEPS ITS KEYPAD: the login's own "MLS is up" must not take down
      // the one gate between the person holding the phone and the messages. Only passing the lock
      // (`passHeldLock`) releases the hold, and the dismissal that follows it closes the keypad.
      showBiometricSheet = false;
      pinLoading = false;
      pinStep = '';
      return;
    }
    forgetPinSaltAhead('keypad closed', appendLog);
    pinGateNotice = '';
    pinGateRetry = null;
    showBiometricSheet = false;
    showPinModal = false;
    showRecoverModal = false;
    pinLoading = false;
    pinStep = '';
  }

  // ── Context builders ──────────────────────────────────────────────────────
  // Same shape as MainChatPage context builders, but references global singletons.

  function convCtx(): ConversationContext {
    return {
      storage: globalSession.storage,
      ensureMls: globalSession.ensureMls,
      userId: globalSession.userId,
      deviceKeyB64: globalSession.deviceKeyB64,
      historyBaseUrl: globalSession.historyBaseUrl,
      messageReactions: globalMessaging.messageReactions,
      log: appendLog,
      addMessageToChat: (sid: string, content: string, contactName: string, options?: any) =>
        globalMessaging.addMessageToChat(sid, content, contactName, msgCtx(), options),
    };
  }

  function msgCtx(): MessagingContext {
    return {
      ensureMls: globalSession.ensureMls,
      conversations: globalConvs.conversations,
      userId: globalSession.userId,
      deviceKeyB64: globalSession.deviceKeyB64,
      selectedContact: globalConvs.selectedContact,
      selectedNow: () => globalConvs.selectedContact,
      getSendError: () => globalConvs.sendError,
      setSendError: (v: string) => {
        globalConvs.sendError = v;
      },
      storage: globalSession.storage,
      log: appendLog,
      saveConversation: (name: string) => globalConvs.saveConversation(name, convCtx()),
      playNotificationTone: globalNotifs.playNotificationTone,
      playSendTone: globalNotifs.playSendTone,
      playReceiveTone: globalNotifs.playReceiveTone,
      playReadTone: globalNotifs.playReadTone,
      sendSystemNotification: globalNotifs.sendSystemNotification,
      sendReactionNotification: globalNotifs.sendReactionNotification,
      signalChannelRead: (channelId: string, readAt: number) =>
        void channelService.markChannelRead(channelId, readAt),
      onChannelWriteRefused: globalChannels.handleChannelWriteRefused,
    };
  }

  function channelsCtx() {
    return {
      conversations: globalConvs.conversations,
      saveConversation: (name: string) => globalConvs.saveConversation(name, convCtx()),
      deleteConversation: (name: string) =>
        globalSession.storage?.deleteConversation(name) ?? Promise.resolve(),
      storedSalonPageIds: () =>
        globalSession.storage?.getMessageConversationIds(CHANNEL_CONVERSATION_PREFIX) ??
        Promise.resolve([]),
      selectConversation: globalConvs.selectConversation,
      ensureMls: globalSession.ensureMls,
      startDirectConversation: (targetUserId: string, opts: { silent: true }) =>
        globalConvs.startNewConversation(targetUserId, convCtx(), opts),
      getSelectedConversationId: () => globalConvs.selectedContact,
      reloadChannelHistory: (channelConversationId: string) =>
        globalConvs.loadHistoryForConversation(
          channelConversationId,
          channelConversationId,
          convCtx()
        ),
      invalidateChannelHistoryCache: (channelConversationId: string) =>
        globalConvs.invalidateChannelHistoryCache(channelConversationId),
      log: appendLog,
    };
  }

  /**
   * Warns when another device of the same account is already in a call.
   */
  async function checkSiblingCallWarning() {
    // One /api/calls/sibling-status request fires per session start. While calls are held off - by
    // this build or by the server's kill switch - it could only ever report a legacy device, and it
    // would say so in a toast about a call this client cannot join: pure noise.
    // Awaited until /api/version has answered: at session start the switch reads `off` by default,
    // and skipping on that would silence the check for the whole session.
    if (!(await callsAvailableAnswered())) return;
    const deviceId = globalSession.myDeviceId;
    if (!deviceId || globalSession.callState !== 'idle') return;
    void warnIfSiblingDeviceInCall(deviceId);
  }

  // The "another device is in a call" check runs at a session start (`onMlsReady`) and when the server
  // or the socket says the answer may have changed (`siblingCallSignal`) - never on a bare focus.
  onMount(() =>
    followSiblingCallChanges(({ fromDeviceId }) => {
      if (fromDeviceId && fromDeviceId === globalSession.myDeviceId) return;
      void checkSiblingCallWarning();
    })
  );

  /**
   * Erases a community from local state, then clears the chat panel if the conversation on
   * screen belonged to it. The channel ids have to be read BEFORE the purge, which is exactly
   * what makes this shared by the two ways a community can vanish under the user: an admin
   * deleted it, or an admin removed the user from it.
   * @param workspaceId Server id of the community leaving local state.
   * @param purge The event-specific handler doing the removal (it owns the log line).
   */
  async function dropCommunityLocally(
    workspaceId: string,
    purge: (ctx: WorkspacePurgeContext) => Promise<void>
  ) {
    const doomedChannelIds =
      globalChannels.channelWorkspaces
        .find((ws) => ws.workspaceDbId === workspaceId)
        ?.channels.map((ch) => ch.id) ?? [];
    await purge({
      conversations: globalConvs.conversations,
      deleteConversation: (id: string) =>
        globalSession.storage?.deleteConversation(id) ?? Promise.resolve(),
      invalidateChannelHistoryCache: globalConvs.invalidateChannelHistoryCache,
      log: appendLog,
    });
    if (globalConvs.selectedContact && doomedChannelIds.includes(globalConvs.selectedContact)) {
      globalConvs.selectedContact = null;
      globalConvs.sendError = '';
    }
  }

  /**
   * Builds the full callback object for globalSession.login() / session callbacks.
   * @param overrides Per-call hooks (e.g. handlePinSubmit step timer).
   */
  function sessionCb(
    overrides: Partial<import('$lib/composables/session/sessionTypes').ChatSessionCallbacks> = {}
  ) {
    const base = {
      conversations: globalConvs.conversations,
      loadAndRestoreConversations: () => globalConvs.loadAndRestoreConversations(convCtx()),
      onPinResetElsewhere: () => void offerResealAfterReset(),
      invalidateRestores: (only?: number) => globalConvs.invalidateRestores(only),
      restoreGenerationId: () => globalConvs.currentRestoreGenerationId(),
      startLocalConversations: (opts: { after?: Promise<void> | null }) =>
        globalConvs.startLocalConversations(convCtx(), opts),
      forgetUnconfirmedSalonDraws: () => globalConvs.forgetUnconfirmedSalonDraws(),
      beginConversationSource: () => globalConvs.beginConversationSource(),
      endConversationSource: () => globalConvs.endConversationSource(),
      previewLandingTarget: (input: {
        storage: IStorage;
        deviceKeyB64: string;
        userId: string;
        storeOpenMs: number;
        owner: number;
        isCurrent: () => boolean;
        takePushCache?: () => Promise<import('$lib/utils/chat/fcmCache').FcmCacheInjection | null>;
      }) =>
        globalConvs.previewLandingTarget({
          ...input,
          messageReactions: globalMessaging.messageReactions,
          isSessionUp: () => globalSession.isLoggedIn,
          log: appendLog,
          drawSalonRow: (salonId: string) =>
            globalChannels.drawSalonFromRail(globalConvs.conversations, salonId, appendLog) ===
            'drawn',
        }),
      discardLandingPreview: (reason: string, owner: number) =>
        globalConvs.discardLandingPreview(
          reason,
          globalMessaging.messageReactions,
          appendLog,
          owner
        ),
      addMessageToChat: (sid: string, content: string, contactName: string, options?: any) =>
        globalMessaging.addMessageToChat(sid, content, contactName, msgCtx(), options),
      drainOrphanMessages: (convoKey: string) =>
        globalMessaging.drainOrphanMessages(convoKey, msgCtx()),
      messageIngestObserver: globalMessaging.bulkIngestObserver(msgCtx),
      batchAddMessages: (
        msgs: Parameters<typeof globalMessaging.batchAddMessages>[0],
        contactName: string,
        origin: MessageBatchOrigin
      ) => globalMessaging.batchAddMessages(msgs, contactName, msgCtx(), origin),
      saveConversation: (name: string) => globalConvs.saveConversation(name, convCtx()),
      onChannelMemberJoined: (event: any) => {
        if (!event.channelId) return;
        const channelConversationId = `channel_${event.channelId}`;
        // READ BEFORE THE PLACEHOLDER IS MADE: a community this device has never seen is a join
        // in-session, and the event names ONE salon of it.
        const communityIsNew = globalChannels.isCommunityUnknownToEvent(event);
        // READ BEFORE THE ROW IS DRAWN too: the server sends a join to EVERY member, and only a salon
        // this event drew here has a name worth re-reading (sealed names, slice E2b).
        const salonIsNew = globalChannels.salonNameOf(channelConversationId) === null;
        const workspace = globalChannels.ensureWorkspaceForChannelEvent(event);
        const isPrivate = event.visibility === 'private';
        // The server's casing (`validateChannelName` keeps it), so a salon shows the same on a
        // device that heard of it live as on one that listed it after a reload.
        const channelName = event.channelName || 'canal';
        globalChannels.addChannelToWorkspace(workspace.id, {
          id: channelConversationId,
          name: channelName,
          isPrivate,
          ...writeFieldsOf(event),
        });
        if (!globalConvs.conversations.has(channelConversationId)) {
          globalConvs.conversations.set(
            channelConversationId,
            buildConversationRow({
              id: channelConversationId,
              lifecycle: 'active',
              identity: {
                contactName: channelConversationId,
                displayName: channelName,
              },
              lastMessageAt: Date.now(), // creation moment, see groupCreation
            })
          );
        }
        // Without this the channel is registered but belongs to no community as far as the send
        // path is concerned, so the first message typed into it is refused until an app relaunch
        // runs the full workspace hydration. A private salon also enters its own distribution
        // group here, for the same reason and in the same window.
        if (communityIsNew) {
          // The listing a reload runs registers, enters and lists EVERY salon of the community this
          // member may read, this one included - so it replaces `registerJoinedChannel` here rather
          // than following it.
          void globalChannels.hydrateJoinedCommunity(channelsCtx());
        } else if (workspace.workspaceDbId) {
          void globalChannels
            .registerJoinedChannel(
              event.channelId,
              workspace.workspaceDbId,
              isPrivate,
              globalSession.ensureMls,
              appendLog
            )
            .catch((e) =>
              // `String(e)` rather than the usual ternary: this is a LOG, where the exception's own
              // words are the point, and the ternary is the exact shape `serverProse.test.ts` reads
              // as a site RENDERING them - a regex cannot tell one from the other.
              appendLog(
                `[GRAINE] could not prepare joined channel ${event.channelId}: ${String(e)}`
              )
            );
        }
        appendLog(`Joined channel ${event.channelId}`);
        // THE ROW IS NAMED FROM THIS DEVICE'S OPENED RECORD (sealed names, slice E2b): the event
        // says a salon was joined, its payload name (still there while the server holds the
        // plaintext) only drew the row. A community new to this device is named by the listing
        // `hydrateJoinedCommunity` runs, which reads the records itself.
        if (!communityIsNew && salonIsNew) {
          void globalChannels.refreshOpenedNames(
            channelsCtx(),
            { channelConversationId },
            'a salon was drawn from an event'
          );
        }

        // Add a system message to the channel so the inviter (and other members) see who joined.
        if (event.invitedBy && event.joinedBy) {
          void (async () => {
            try {
              const getName = await resolveDisplayNames([event.invitedBy, event.joinedBy]);
              const inviterName = getName(event.invitedBy);
              const joinedName = getName(event.joinedBy);

              // The invitee already receives mkChannelInviteEnvelope via the key distribution DM.
              const currentUserIdLower = globalSession.userId?.toLowerCase();
              if (event.joinedBy.toLowerCase() === currentUserIdLower) return;

              const systemText = m.chat_system_member_added({
                sender: inviterName,
                members: joinedName,
              });

              const convo = globalConvs.conversations.get(channelConversationId);
              if (!convo) return;

              const newMsg: ChatMessage = {
                id: crypto.randomUUID(),
                senderId: 'system',
                content: serializeEnvelope(mkSystemEnvelope(systemText as string)),
                timestamp: new Date(),
                isOwn: false,
                isSystem: true,
              };
              globalConvs.conversations.set(channelConversationId, {
                ...convo,
                messages: [...convo.messages, newMsg],
                // A join notice is not activity: the seed does not move for it.
              });
            } catch (e) {
              // Non-blocking: system message is best-effort.
              swallowed('CHANNEL', 'adding the join notice to the conversation')(e);
            }
          })();
        }
      },
      onChannelRemovalReleased: (event: {
        workspaceId: string;
        channelId: string;
        removedUserId: string;
        releasedBy: string;
        releasedByDevice: string;
      }) => {
        // The actor did not commit a Remove it claimed, and said so: elect for that one scope,
        // among everybody but the actor.
        void commitReleasedDepartureIfElected(
          channelService,
          {
            workspaceId: event.workspaceId,
            channelId: event.channelId,
            departedUserId: event.removedUserId,
            releasedByUserId: event.releasedBy,
            releasedByDeviceId: event.releasedByDevice,
          },
          appendLog
        );
      },
      onChannelMemberKicked: (event: any) => {
        const outcome = removalOutcome({
          localUserId: globalSession.userId,
          kickedUserId: event.kickedUserId,
          channelId: event.channelId,
          channelIsPrivate: event.channelIsPrivate,
        });
        if (outcome === 'ignore') {
          // Somebody else left or was removed. When the actor cannot commit it - a leave, or an
          // actor with no leaf in a key group - ONE elected remaining device does (`departureCommitter`).
          const departure = departureToDecide(event);
          if (departure) void commitDepartureIfElected(channelService, departure, appendLog);
          return;
        }

        if (outcome === 'community') {
          const communityName =
            globalChannels.channelWorkspaces.find((ws) => ws.workspaceDbId === event.workspaceId)
              ?.name ?? '';
          void dropCommunityLocally(event.workspaceId, (ctx) =>
            globalChannels.handleRemovedFromWorkspace(event, ctx)
          );
          showToast(m.channel_removed_from_community({ community: communityName }), 'info');
          return;
        }

        if (outcome === 'public-channel') {
          appendLog(
            `Removed from public channel #${event.channelName || event.channelId} - access retained`
          );
          return;
        }

        const channelConversationId = `channel_${event.channelId}`;
        // The name this device shows, read before the row goes: the event's is the server's word.
        const removedSalonName =
          globalChannels.salonNameOf(channelConversationId) ?? event.channelName ?? '';
        globalConvs.invalidateChannelHistoryCache(channelConversationId);
        globalConvs.conversations.delete(channelConversationId);
        void globalSession.storage
          ?.deleteConversation(channelConversationId)
          .catch((e: unknown) =>
            appendLog(`[CHANNEL] stored copy of ${event.channelId} not deleted: ${String(e)}`)
          );
        globalChannels.removeChannelFromWorkspaces(channelConversationId);
        if (globalConvs.selectedContact === channelConversationId) {
          globalConvs.selectedContact = null;
          globalConvs.sendError = '';
        }
        if (globalChannels.selectedChannelConversationId === channelConversationId) {
          globalChannels.selectedChannelConversationId = '';
        }
        // A salon this user LEFT is announced to their own devices too (2026-10-27), so they drop
        // it; being told they were "removed" from it would be false, so a leave says nothing.
        const selfLeft = isOwnLeave(event, globalSession.userId);
        appendLog(`${selfLeft ? 'Left' : 'Removed from'} channel ${event.channelId}`);
        if (!selfLeft) {
          showToast(m.channel_removed_from_channel({ channel: removedSalonName }), 'info');
        }
      },
      onRolePermissionsChanged: (event: {
        roleId: string;
        permissions: string[];
        label?: string | null;
      }) => {
        globalChannels.handleRolePermissionsChanged(event);
        // A rename carries `label`, a permission edit does not: the line says which one happened.
        appendLog(
          event.label !== undefined
            ? `[ROLE] ${event.roleId.slice(0, 8)} renamed (${event.label === null ? 'default name' : 'custom name'})`
            : `[ROLE] ${event.roleId.slice(0, 8)} now grants ${event.permissions.length} permission(s)`
        );
      },
      onChannelUpdated: (event: {
        channelId: string;
        name?: string;
        viewerCanWrite?: boolean;
        writePolicy?: ChannelWritePolicy;
      }) => {
        if (!event.channelId) return;
        const channelConversationId = `channel_${event.channelId}`;
        // ONE PASS FOR BOTH FACTS, and each applied only when the event carried it: a rename sends
        // no verdict about writing and an access change sends no name. `canWrite` is what the chat
        // view reads to decide whether to offer a composer at all, so this is the whole difference
        // between learning of a new rule now and learning of it on the next full load.
        if (event.name || typeof event.viewerCanWrite === 'boolean') {
          globalChannels.handleChannelUpdated(event);
          appendLog(
            `[CHANNEL] #${event.name ?? event.channelId} updated - canWrite=${String(event.viewerCanWrite ?? 'unchanged')} writePolicy=${event.writePolicy ?? 'unchanged'}`
          );
        }
        const convo = globalConvs.conversations.get(channelConversationId);
        if (convo && event.name) {
          globalConvs.conversations.set(channelConversationId, {
            ...convo,
            name: event.name,
          });
        }
      },
      onChannelDeleted: (event: { channelId: string }) => {
        if (!event.channelId) return;
        const channelConversationId = `channel_${event.channelId}`;
        globalConvs.invalidateChannelHistoryCache(channelConversationId);
        globalConvs.conversations.delete(channelConversationId);
        // A mark still owed for it could only meet the server's 404 CHANNEL_NOT_FOUND.
        forgetSalonReadMark(globalSession.userId || currentUserId() || '', channelConversationId);
        void globalSession.storage
          ?.deleteConversation(channelConversationId)
          .catch((e: unknown) =>
            console.warn(
              `[CHANNEL] deleted salon ${event.channelId.slice(0, 8)} left its local row: ${String(e)}`
            )
          );
        globalChannels.removeChannelFromWorkspaces(channelConversationId);
        if (globalConvs.selectedContact === channelConversationId) {
          globalConvs.selectedContact = null;
          globalConvs.sendError = '';
        }
        if (globalChannels.selectedChannelConversationId === channelConversationId) {
          globalChannels.selectedChannelConversationId = '';
        }
      },
      onWorkspaceUpdated: (event: {
        workspaceId: string;
        imageMediaId?: string;
        channelsReordered?: boolean;
        historyVisibility?: string;
        name?: string;
      }) => {
        globalChannels.handleWorkspaceUpdated(event);
        if (event.channelsReordered) {
          appendLog(`[CHANNEL_ORDER] community ${event.workspaceId.slice(0, 8)} rearranged`);
          globalChannels.refreshChannelOrder(event.workspaceId).catch((error: unknown) => {
            appendLog(
              `[CHANNEL_ORDER] re-read of ${event.workspaceId.slice(0, 8)} failed: ${String(error)}`
            );
          });
        }
      },
      onSalonUnreadCleared: (event: { workspaceId: string; channelIds: string[] }) => {
        // The frame names the salons whose mark moved. ONE salon is read alone; several (the usual
        // case of a whole community) are one batch, cheaper than a request each.
        if (event.channelIds.length === 1) {
          void globalChannels.refreshSalonUnreadFor(
            channelsCtx(),
            event.channelIds[0],
            'salon cleared on a device'
          );
          return;
        }
        void globalChannels.refreshSalonUnread(channelsCtx(), 'community cleared on a device');
      },
      onSalonArrivalUncounted: (event: { channelId: string; messageId: string }) => {
        // The row is not drawn yet, so only the server's count can raise its badge.
        void globalChannels.refreshSalonUnreadForUncountedArrival(channelsCtx(), event.channelId);
      },
      onWorkspaceRoleChanged: (event: {
        workspaceId: string;
        roleName: string;
        canManage: boolean;
        canManageChannels?: boolean;
        canModerate?: boolean;
        canWriteByPolicy?: WriteVerdicts;
        permissions: string[];
      }) => {
        globalChannels.handleWorkspaceRoleChanged(event);
        const writes = event.canWriteByPolicy;
        appendLog(
          `[WORKSPACE] my role in ${event.workspaceId.slice(0, 8)} is now "${event.roleName}" (canManage=${event.canManage} canManageChannels=${event.canManageChannels ?? 'unchanged'} canModerate=${event.canModerate ?? 'unchanged'} canWrite=${writes ? `admins_moderators:${writes.admins_moderators},admins:${writes.admins}` : 'unchanged'})`
        );
      },
      // THE RECORD WRITE IS THE TRIGGER of the re-read of the sealed names (sealed-names E2): a
      // rename's `channel.updated` precedes its record, this frame follows it. Coalesced inside
      // `refreshOpenedNames` (one read in flight, one queued), so a burst of writes is never a storm.
      onStateRecordWritten: (event: { workspaceId: string; kind: string; memberId?: string }) => {
        if (event.kind === 'nickname') {
          // ONE member's record: a targeted read, never the whole table (the event carries the id).
          void refreshMemberNickname(
            event.workspaceId,
            event.memberId ?? '',
            'a nickname state record was written'
          );
          return;
        }
        void globalChannels.refreshOpenedNames(
          channelsCtx(),
          { workspaceDbId: event.workspaceId },
          `a ${event.kind} state record was written`
        );
      },
      onWorkspaceDeleted: (event: { workspaceId: string }) => {
        if (!event.workspaceId) return;
        void dropCommunityLocally(event.workspaceId, (ctx) =>
          globalChannels.handleWorkspaceDeleted(event, ctx)
        );
      },
      onChannelMessageDeleted: (event: { channelId: string; messageId: string }) => {
        globalChannels.handleChannelMessageDeleted(event, {
          conversations: globalConvs.conversations,
          invalidateChannelHistoryCache: globalConvs.invalidateChannelHistoryCache,
          log: appendLog,
        });
      },
      onReadStateAdvanced: (e: { conversationKey: string; senderId: string; at: number }) => {
        // Sound only when another user reads MY message in a conversation the reader can see on
        // screen now (`readToneOwed`), never for my own cross-device reads.
        if (
          !readToneOwed(
            e.senderId,
            globalSession.userId,
            e.conversationKey,
            globalConvs.selectedContact
          )
        )
          return;
        globalNotifs.playReadTone();
      },
      onInboundReaction: (reaction: InboundReaction) =>
        globalMessaging.notifyInboundReaction(reaction, msgCtx()),
      onSendError: (msg: string) => {
        globalConvs.sendError = msg;
      },
      log: appendLog,
      messageReactions: globalMessaging.messageReactions,
      getSelectedContact: () => globalConvs.selectedContact,
      setSelectedContact: (v: string | null) => {
        globalConvs.selectedContact = v;
      },
      onLoadHistoryForConversation: (
        contactName: string,
        groupId: string,
        options?: { force?: boolean }
      ) => globalConvs.loadHistoryForConversation(contactName, groupId, convCtx(), options),
      onMlsReady: () => {
        // A session that unlocked holds a live credential, so the expiry `handleSessionExpired`
        // deduplicated is over: the NEXT one must log out again. Never reset, the guard swallowed
        // every later expiry of the same process - no sign-out, no redirect, a dead session left up.
        _sessionExpiredHandled = false;
        dismissAuthPrompts();
        void checkSiblingCallWarning();
        overrides.onMlsReady?.();
      },
      onSessionExpired: handleSessionExpired,
    };
    return {
      ...base,
      ...overrides,
      onMlsReady: base.onMlsReady,
      onSessionExpired: base.onSessionExpired,
    };
  }

  /** Navigates to the channel community when the user clicks "Rejoindre la communauté". */
  function handleJoinChannel(channelId: string) {
    void openInvitedChannel(channelId);
  }

  // ── Load channel workspaces on the ACCESS TOKEN, not on MLS ready (F2) ────
  // The listing is a REST call and needs the token alone; `isLoggedIn` flips only once the unlock
  // and MLS initialisation are through - 650 ms later on the Mi 9T at 1x, 1.9 s at 4x
  // (community-open-budget). The one step that needs MLS, the key group, awaits it on its own
  // (`whenMlsReady`). `isLoggedIn` stays a trigger: an offline unlock has a session and no token.
  // A DERIVED, so the flip of `isLoggedIn` after the token does not list a second time.
  // Before the session, ONLY for an unlock that prompts nobody: a device owing a PIN is locked, and
  // lists nothing until it is unlocked (`unlockPath.svelte.ts`).
  const listingMayStart = $derived(
    globalSession.isLoggedIn ||
      (sessionAnsweredFor() !== null &&
        sessionAnsweredFor() === currentUserId() &&
        unlockUnattendedFor() === currentUserId())
  );
  //
  // A DM OR GROUP LANDING GOES FIRST: the listing's answer is main-thread work that competes with the
  // `/chat` route's first mount, and a conversation target needs none of it. The rule, its release
  // (target on screen, landing gone or left, sign-out) and its latch are
  // `createCommunityListingGate`, which tests run over sequences.
  const listingGate = createCommunityListingGate();
  $effect(() => {
    const target = notifNav.pending;
    const key = resolveConversationKey(globalConvs.conversations, target);
    const answer = listingGate.evaluate({
      listingMayStart,
      landing: notifNav.landing,
      pendingTarget: target,
      targetIsChannel: target !== null && isChannelConversationId(target),
      targetDisplayed: key !== null && globalConvs.selectedContact === key,
      enRoute: notifNav.enRoute,
      onTargetRoute: target !== null && page.url.pathname === chatDeepLinkRoute(target),
      routingSettled: notifNav.routingSettled,
    });
    if (answer === 'hold-announce') {
      appendLog(
        '[WORKSPACE-LOAD] community listing waits for the notification landing to be on screen'
      );
    }
    if (answer !== 'start') return;
    untrack(() => {
      void globalChannels.loadChannelWorkspacesFromBackend(channelsCtx()).then((refreshRan) => {
        if (refreshRan && globalChannels.workspacesLoadError !== null) {
          appendLog(
            `[WORKSPACE-LOAD] post-login community load failed: ${globalChannels.workspacesLoadError}`
          );
          // No blocking UI: the online/foreground listener will retry automatically.
        }
      });
    });
  });

  // ── Live stream transitions: the salon copies held against it ─────────────
  // A salon in memory is current only while the socket that keeps it current has had no gap, so
  // the gap itself - a pause, a drop, a reconnect - is what marks it stale. See
  // `noteLiveStreamTransition`. The first reading is a baseline, not a transition.
  let lastLiveStreamUp: boolean | null = null;
  const liveStreamGapEdge = createLiveStreamGapEdge();
  const liveStreamProofEdge = createLiveStreamProofEdge();
  $effect(() => {
    const up = globalSession.isWsConnected;
    const loggedIn = globalSession.isLoggedIn;
    // Every reading, the first included: a last-message proof is trusted only while the stream is up.
    noteSalonStreamState(up && loggedIn);
    untrack(() => {
      const previous = lastLiveStreamUp;
      lastLiveStreamUp = up;
      // A gap loses every `channel.member.*` event by construction, so the RETURN from one re-lists
      // the communities; the first connect of a session is not a return (`liveStreamGapEdge.ts`).
      const isReturn = liveStreamGapEdge.observe(up, loggedIn);
      // The proof of a salon's last message is asked once the stream is up and signed in, however it
      // got there; a transition below asks it itself, a baseline reading or a login does not.
      const proofOwed = liveStreamProofEdge.observe(up, loggedIn);
      if (previous === null || previous === up || !loggedIn) {
        if (proofOwed) {
          appendLog('[UNREAD] the live stream is up at the first reading - asking the proofs once');
          void globalConvs.noteLiveStreamTransition(true, convCtx());
        }
        return;
      }
      void globalConvs.noteLiveStreamTransition(up, convCtx());
      if (isReturn) void globalChannels.resyncAfterLiveStreamGap(channelsCtx());
    });
  });

  // ── Online / foreground resume: retry a failed workspace load ─────────────
  onMount(() => {
    // A Graine repair lands minutes after the rows it repairs were rendered unreadable and dropped,
    // and nothing else would go back for them before the user next leaves and re-enters the salon.
    // Registered HERE because this is the layer holding both the seed layer and the conversations.
    setGraineRepairListener((channelIds) => {
      for (const channelId of channelIds) {
        const conversationId = `channel_${channelId}`;
        globalConvs.invalidateChannelHistoryCache(conversationId);
        void globalConvs.loadHistoryForConversation(conversationId, conversationId, convCtx());
      }
    });

    // A sealed-state SEED that arrives after its record event (or after the listing) is what lets a
    // name open; the record is not announced again, so the seed's arrival re-reads the community's
    // names through the same coalesced call a record event uses (sealed-names, slice E2).
    setGraineStateSeedListener((workspaceIds) => {
      for (const workspaceId of workspaceIds) {
        void globalChannels.refreshOpenedNames(
          channelsCtx(),
          { workspaceDbId: workspaceId },
          'a state seed arrived'
        );
      }
    });

    // THE RECONNECT, NOT THE BROWSER'S `online` ALONE: `connectivity.onReconnect` fires on the first
    // answer after an `online` hint or a transport failure - the one proof that a listing
    // which gave up on a dead link can now succeed. The decision (retry, or owe it to the listing in
    // flight) is the composable's: `retryFailedListing`.
    function handleReconnect(trigger: ListingRetryTrigger) {
      if (!globalSession.isLoggedIn) return;
      globalChannels.retryFailedListing(channelsCtx(), trigger);
      void checkPinResetElsewhere(trigger);
    }

    const stopReconnect = connectivity.onReconnect(() => handleReconnect('reconnect'));
    // The return to the SCREEN, not the visibility API: an Android activity paused with its page
    // `visible` never fires `visibilitychange` (see `handleScreenChange`).
    const stopListingOnScreen = onAppScreenChange((onScreen) => {
      if (!onScreen) return;
      if (!globalSession.isLoggedIn) return;
      // ONE listing per return, owned by the composable: the one a live event asked for while the app
      // was off screen and the retry of a give-up are the same question (`listOnReturn`).
      void globalChannels.listOnReturn(channelsCtx());
      void checkPinResetElsewhere('foreground');
    });

    // The refresh endpoint is the only place that learns a session is dead, and it can learn it
    // from any caller - a background poll, a socket reconnect, a native auto-login. Wiring the
    // reaction once, here, is what makes the logout unmissable instead of depending on which path
    // happened to observe the 401 (WP-ANDROID-SESS-1).
    setSessionExpiredHandler((target) => void handleSessionExpired(undefined, target));
    // A signed-in session whose MLS session is lost is NOT an expired one - that is a status, this a
    // local fact (`mlsSessionLoss.ts`) - so it ends on this device only and reopens at the PIN gate.
    setMlsSessionLostHandler((why) => void handleMlsSessionLost(why));
    // And every sign-out, whichever button ran `clearAuth`: see `handleSignedOut`.
    setSignOutHandler(handleSignedOut);
    // ...and the sign-out of a PASSING COMPUTER, which erases instead of keeping (docs/wiki/visitor-sign-in.md).
    setVisitorSignOutHandler((account) => globalSession.endVisitorSession(sessionCb(), account));
    // The camera tab's send-to sheet (RC-12) lists and queues through this layer, never its own.
    const stopReelSendHost = registerReelSendHost({
      conversations: () => globalConvs.conversations.entries(),
      userId: () => globalSession.userId,
      workspaces: () => globalChannels.channelWorkspaces,
      send: (file, keys, opts) =>
        globalSession.isLoggedIn
          ? globalMessaging.sendChatReelTakeTo(file, keys, msgCtx(), opts)
          : Promise.resolve(null),
      sendImage: (file, keys) =>
        globalSession.isLoggedIn
          ? globalMessaging.sendImageTo(file, keys, msgCtx())
          : Promise.resolve(null),
      adopt: adoptOutboxPublishedUpload,
      endWait: endOutboxPublishWait,
      groupMembers: (ids) =>
        readGroupMembersOnceReady(ids, {
          whenReady: whenMlsReady,
          readTree: (id) => globalSession.ensureMls().getGroupMemberIdentities(id),
        }),
    });

    return () => {
      stopReelSendHost();
      stopReconnect();
      stopListingOnScreen();
      setSessionExpiredHandler(null);
      setMlsSessionLostHandler(null);
      setSignOutHandler(null);
      setVisitorSignOutHandler(null);
      setGraineRepairListener(null);
      setGraineStateSeedListener(null);
    };
  });

  // ── Post-login: propose biometric enrollment on mobile ────────────────────
  // After a successful PIN login on Tauri, check if biometric enrollment
  // should be offered (hardware available, not already configured, not dismissed).
  $effect(() => {
    const loggedIn = globalSession.isLoggedIn;
    const isTauri = isTauriRuntime();
    if (!loggedIn || !isTauri) return;
    if (biometricCheckedForEnrollment) return;
    if (showPinModal || showBiometricSheet) return;
    // NEVER ON A SESSION OPENED FOR A CALL: enrolling a fingerprint would let whoever holds the phone
    // choose the proof that then lifts the hold. Read before the flag, so the offer still comes
    // once the lock is passed.
    if (appLockHeldForCall()) return;

    biometricCheckedForEnrollment = true;
    untrack(async () => {
      const configured = await BiometricService.isConfigured().catch(() => false);
      if (configured) return;
      const dismissed = await isBiometricPromptDismissed();
      if (dismissed) return;
      const available = await BiometricService.isAvailable().catch(() => false);
      if (!available) return;

      showBiometricEnrollSheet = true;
    });
  });

  /**
   * Consumes the native FCM cache and injects messages directly into reactive memory, so a pushed
   * message shows without waiting for the socket's catch-up. Asked by the return's resume, the
   * native `canari:fcm-cache` signal and a catch-up's end (`fcmCacheSignal.ts`); the login takes
   * the cache on its own path (`sessionAuth.ts`).
   */
  async function flushFcmCache(deviceKeyB64: string, storage: IStorage, reason: string) {
    // THE USER ID IS READ BEFORE THE CALL, NOT AFTER IT. It decides which member of a DM is the
    // PEER, so a placeholder built without it would name this device's own user as the
    // correspondent - and the guard that used to sit below only checked it once the rows were
    // already written. Read BEFORE `attempt` too: only a take that runs may clear a debt.
    const selfId = globalSession.userId;
    if (!selfId) {
      appendLog(`[FCM_CACHE] ${reason} - no user id yet, the cache waits for the login's take`);
      return;
    }
    // A REFUSAL DURING A CATCH-UP OWES THE TAKE, whoever asked (`fcmCacheTaker.attempt`): a return
    // during a cold-start drain is refused here, and the drain's end pays it (`fcmCacheSignal.ts`).
    if (!fcmCacheTaker.attempt(reason)) return;
    // A CONVERSATION SOURCE, exactly as at login: this pass is what turns a first message from a
    // new correspondent into a conversation, so a deep-link landing that ran while it was in
    // flight would read a map that is complete-looking and wrong. Resume is if anything the more
    // common case of the two - the app is backgrounded far more often than it is killed.
    globalConvs.beginConversationSource();
    try {
      const injected = await consumeFcmCache(
        deviceKeyB64,
        storage,
        selfId,
        // THE LOGIN'S OWN GUARD (`plaintextPermission.ts`): same account, device confirmed, login not
        // aborted, no sign-out since.
        () => mayWritePushPlaintext(selfId, globalSession.userId),
        (groupId) => holdsOrUnknown(globalSession.ensureMls(), groupId)
      ).catch((e: unknown) => {
        // Acknowledged only after its writes: what was taken is handed over again at the next take.
        console.error(`[FCM_CACHE] ${reason} - the take failed, handed over again at the next:`, e);
        return {
          messages: [] as StoredMessage[],
          placeholders: new Map<string, PushPlaceholder>(),
        };
      });
      if (injected.messages.length === 0) return;
      // The placeholders are what let a FIRST message from a new correspondent appear without a
      // restart - see `mergeFcmMessagesIntoConversations`. Each row it creates is ANNOUNCED, since
      // frames refused for lack of that row wait on it and nothing else is scheduled on a resume.
      mergeFcmMessagesAndAnnounce(
        injected.messages,
        globalConvs.conversations,
        selfId,
        injected.placeholders,
        (groupId) => globalSession.ensureMls().notifyConversationAvailable(groupId),
        (groupId) => holdsOrUnknown(globalSession.ensureMls(), groupId)
      );
    } finally {
      globalConvs.endConversationSource();
    }
  }

  /**
   * THE ON-SCREEN TAKE OF THE NATIVE PUSH CACHE, on the native side's word (`canari:fcm-cache`) -
   * never on a clock (`fcmCacheSignal.ts`). The return's resume and the login take it too.
   */
  const fcmCacheTaker = createFcmCacheTaker({
    onScreen: isAppOnScreen,
    catchingUp: () => globalMessaging.isMessageCatchupActive,
    take: (reason) => {
      const { deviceKeyB64, storage } = globalSession;
      // THE LOGIN TAKES IT: `sessionAuth.ts` publishes both (`setDeviceKey`, `setStorage`) BEFORE
      // its own `consumeFcmCache`, and reads them back from the same session for it - so with
      // either missing here, the login's take has not run yet and will find the entry on disk.
      if (!deviceKeyB64 || !storage) {
        appendLog(`[FCM_CACHE] ${reason} - no session yet, the login takes it`);
        return;
      }
      appendLog(`[FCM_CACHE] ${reason} - taking the cache`);
      void flushFcmCache(deviceKeyB64, storage, reason);
    },
  });
  // A take a catch-up held back runs at its end - the edge, read here, acted on untracked.
  $effect(() => {
    if (globalMessaging.isMessageCatchupActive) return;
    untrack(() => fcmCacheTaker.catchupEnded());
  });

  /** Applies leader-tab message broadcasts to follower tab UI state. */
  function applyTabMessageEvent(event: import('$lib/mls-client/tabMessageSync').TabMessageEvent) {
    const me = globalSession.userId || currentUserId() || '';
    // A tab of ANOTHER account in this browser hears the same channel: dropped here, once.
    if (!tabEventIsAddressedHere(event, me)) return;
    // THE READ HALF OF THE CHANNEL, whatever this tab's role: `routeTabReadEvent` applies a read from
    // any tab, and what the leader relays (marks, salon counts) only in a follower.
    if (
      routeTabReadEvent(event, {
        conversations: globalConvs.conversations,
        me,
        isLeader: globalSession.isTabLeader,
        isReading: (key) => isReadingConversationNow(key, globalConvs.selectedContact),
      })
    ) {
      return;
    }

    // A COMPOSED MESSAGE IS HANDLED BEFORE THE ROLE IS EVEN READ, because it is the one event on
    // this channel a FOLLOWER sends and the LEADER needs. Everything below it is the leader
    // relaying what it alone receives, which a leader must not apply to itself.
    if (event.type === 'own_message_composed') {
      const target = globalConvs.conversations.get(event.conversationId);
      if (!target) return;
      // Deduplicated on the id, which is what makes this safe to accept from anywhere: the row is
      // already in the shared IndexedDB outbox, so whichever copy arrives first is the same row.
      if (target.messages.some((m) => m.id === event.message.id)) return;
      globalConvs.conversations.set(event.conversationId, {
        ...target,
        messages: insertMessageOrdered(target.messages, event.message),
        ...(event.lastMessageAt !== undefined
          ? { lastMessageAt: Math.max(target.lastMessageAt ?? 0, event.lastMessageAt) }
          : {}),
        // `unreadCount` is deliberately untouched: an own message is never unread, and the sender
        // has nothing to say about what this tab has read.
      });
      return;
    }

    if (globalSession.isTabLeader) return;
    const convo = globalConvs.conversations.get(event.conversationId);
    if (!convo) return;
    // The leader counted this arrival against ITS selection. A follower tab that has the
    // conversation open is reading it, so taking the leader's count verbatim put a badge on an open
    // conversation that nothing cleared afterwards - the live path's `isConversationOpen` rule.
    const isOpenHere = isReadingConversationNow(event.conversationId, globalConvs.selectedContact);

    if (event.type === 'message_added') {
      // The leader relays a frame the SERVER dated: this tab, which receives none itself, notes it
      // like the leader did, so its own read marks are bounded the same (serverClock.ts).
      noteServerTime(globalSession.userId || currentUserId() || '', event.message.serverTimestamp);
      const merged = mergeAnnouncedMessage(convo.messages, event.message, event.clientMessageId);
      if (!merged) return;
      if (merged.settledEcho && event.clientMessageId) {
        // This tab composed it and the leader received the frame: the send is proven delivered.
        forgetDeliveredSalonSend(
          event.clientMessageId,
          globalSession.userId || currentUserId() || ''
        );
        console.debug(
          `[TAB-SYNC] own salon echo ${event.clientMessageId.slice(0, 8)}... settled by the leader as ${event.message.id.slice(0, 8)}...`
        );
      }
      globalConvs.conversations.set(event.conversationId, {
        ...convo,
        messages: merged.messages,
        ...(event.lastMessageAt !== undefined ? { lastMessageAt: event.lastMessageAt } : {}),
        unreadCount: isOpenHere ? 0 : event.unreadCount,
      });
      return;
    }

    // New rows inserted, shown previews upgraded by the relayed body (`mergeRelayedBatch`).
    const merged = mergeRelayedBatch(convo.messages, event.messages);
    if (!merged) return;
    globalConvs.conversations.set(event.conversationId, {
      ...convo,
      messages: merged,
      ...(event.lastMessageAt !== undefined ? { lastMessageAt: event.lastMessageAt } : {}),
      unreadCount: isOpenHere ? 0 : event.unreadCount,
    });
  }

  /**
   * Core login flow: checks platform, discovers biometrics/saved PIN, and either starts
   * loginImpl or opens the PIN modal. Shared between onMount, afterNavigate, and the
   * reactive $effect so the flow triggers regardless of how the user reaches a page.
   *
   * Sets globalSession.isLoginInProgress = true BEFORE any await so the layout guard
   * (`+layout.ts`) never fires fetchUserProfile while login is pending.
   */
  async function startLoginFlow() {
    if (_loginInProgress || globalSession.isLoggedIn || globalSession.isLoginInProgress) return;
    // Nobody is asked who they are on a reporting page: leaving it for another starts the flow.
    if (isReportingPath(window.location.pathname)) return;
    _loginInProgress = true;
    globalSession.isLoginInProgress = true;
    try {
      if (!mayPromptForPin()) {
        globalSession.isLoginInProgress = false;
        return;
      }

      // ── TAURI (MOBILE) BRANCH ──
      if (isTauriRuntime()) {
        const savedUser = currentUserId();
        if (!savedUser) {
          globalSession.isLoginInProgress = false;
          return;
        }
        globalSession.userId = savedUser;
        // THE PREFERENCES OF THE UNLOCK DECISION (biometric flag, prompt cadence) START NOW, BESIDE
        // THE TWO GATES BELOW: no gate writes them. The STATE (keystore presence, vault) is read after
        // both gates, as ever - a failed call-only login clears keys, so a read before it is stale
        // (`unlockFacts.ts`).
        const unlockFacts = startUnlockFacts({
          isBiometricConfigured: () => BiometricService.isConfigured(),
          isPromptDue: () => isBiometricPromptDue(),
          log: appendLog,
          now: () => performance.now(),
        });
        // BEFORE ANY UNLOCK: a reset a page that is gone left unsettled holds this account's state
        // set apart, and only the server's answer settles it (round 9 of the review of #2919). A
        // committed one leaves nothing to unlock: the gate it opened is the whole flow (round 10).
        if (await settleUnsettledPinResetOf(savedUser)) {
          globalSession.isLoginInProgress = false;
          return;
        }

        // A LAUNCH THAT IS AN ANSWER ON THE RING (owner decision of 2026-12-05): the drain is joined
        // first - the answer may be what launched the app - and, when the facts allow it, the session
        // opens for the call with the keypad held over everything else (`callAnswerUnlockFlow.ts`).
        // An iPhone launched in the background drains nothing here: the file waits for the
        // handover at activation, whose drain decides again through the recorded-answer listener
        // (`drainOnce`, `setPendingCallAcceptRecordedListener`).
        await drainNativePendingCallAccept();
        if (
          await openSessionForAnsweredCallHere(savedUser, 'cold start', { ownsLoginFlag: true })
        ) {
          return;
        }

        // Step 1: check whether biometrics are CONFIGURED (user flag) - P1-A
        // NEVER query the keystore if the user disabled biometrics, even if a leftover key exists.
        let biometricAttempted = false;
        const isBiometricConfigured = await unlockFacts.configured;

        if (isBiometricConfigured) {
          const deviceKey = ACCOUNT_KEY.deviceId(savedUser);
          const storedDeviceId = localStorage.getItem(deviceKey);
          const hasExistingDevice = storedDeviceId !== null;

          if (hasExistingDevice) {
            const alias = keystoreAlias(savedUser, storedDeviceId);
            const keyPresent = await BiometricService.isKeyPresent(alias).catch(() => false);

            if (keyPresent) {
              biometricAttempted = true;
              biometricConfigured = true;
              biometricCancelled = false;
              // The cadence decides whether this launch raises the sheet at all. When it does not,
              // the key is read unattended and no sheet is shown - the in-app one included, which
              // would otherwise say "touch the sensor" for a read that asks nothing. A failure lands
              // on the PIN modal, whose "use biometrics" button always prompts.
              const promptDue = await unlockFacts.promptDue;
              showBiometricSheet = promptDue;
              // A keystore read with no prompt due asks nobody: the unlock is unattended (F1).
              if (promptDue) noteUnlockNeedsMember();
              else noteUnlockUnattended(savedUser);

              // THE WINDOW THIS TIMER PROTECTED WAS ONE NOBODY COULD USE. A 250 ms sleep sat here
              // so a tap on the sheet's "use my PIN" could land before the OS prompt was raised -
              // but nobody reads a sheet and decides in a quarter of a second, so the delay was
              // paid by every cold launch and spent by none. Choosing the PIN once the OS prompt
              // is up works and always did: cancelling it is the documented route to the PIN modal
              // (see the catch in biometricLoginImpl), and it is the route real users already take.
              //
              // The check below stays - it costs nothing and answers a fact rather than a clock:
              // a skip that has ALREADY happened must not be overridden by a prompt.
              if (biometricCancelled) {
                showBiometricSheet = false;
              } else {
                // Same handover as the web branch below, and for the same reason: this function
                // raised isLoginInProgress for the +layout.ts guard, and loginImpl refuses to run
                // when that flag is set - it cannot tell our flag from a real concurrent login.
                // Left set, the automatic biometric attempt of every cold launch was swallowed
                // ("[LOGIN] Call ignored, a login already owns the flow"): the sheet appeared, no
                // OS prompt ever did, and the flow fell through to the PIN modal - where the same
                // tap on "use biometrics" worked, because line ~918 had cleared the flag by then.
                globalSession.isLoginInProgress = false;
                await globalSession.biometricLogin(
                  {
                    ...sessionCb(),
                    onLoginFailed: onSavedPinFailed,
                  },
                  { unattended: !promptDue }
                );
                dismissAuthPrompts();
              }
            }
          }
        }

        if (!globalSession.isLoggedIn) {
          // P2-A: no automatic fallback after a biometric failure. If biometrics were attempted
          // and failed or were cancelled, the user must enter their PIN explicitly - no
          // nativeStorageLogin.
          if (!biometricAttempted) {
            globalSession.isLoginInProgress = false;
            const ok = await globalSession.nativeStorageLogin(
              {
                ...sessionCb(),
                onLoginFailed: onSavedPinFailed,
              },
              isBiometricConfigured
            );
            if (ok) return;
          }

          // Fallback: PIN modal. It keeps the "use fingerprint" button exactly when biometrics
          // were actually usable (configured AND a key present in the keystore), so a user who
          // cancelled or mistyped the prompt can retry it instead of being forced onto the PIN.
          // When no biometric is enrolled the button stays hidden - it could only fail again.
          biometricConfigured = biometricAttempted;
          globalSession.isLoginInProgress = false;
          await openPinModal(savedUser);
        }
        return;
      }

      // ── WEB BRANCH ──
      // THE VAULT IS READ FOR THE ACCOUNT SIGNING IN, never for "whoever left one": a key another
      // account left is not offered, and the unlabelled one of an older build is offered only to be
      // proven by the login (`loadDeviceKey`).
      const savedUser = currentUserId();
      const vaulted = savedUser ? await loadDeviceKey(savedUser) : null;
      if (savedUser && vaulted) {
        // Only a slot whose owner is proven unlocks without anyone: an unlabelled one may be
        // another account's, and its login is what proves it (F1).
        if (vaulted.ownerProven) noteUnlockUnattended(savedUser);
        globalSession.userId = savedUser;
        globalSession.deviceKeyB64 = vaulted.deviceKeyB64;
        // loginImpl checks isLoginInProgress itself and will bail if it's true.
        // Reset it here so loginImpl can set it and manage its own lifecycle.
        globalSession.isLoginInProgress = false;
        void globalSession.login(
          { ...sessionCb(), onLoginFailed: onSavedPinFailed },
          { vaultOwnerUnproven: !vaulted.ownerProven }
        );
      } else if (savedUser) {
        globalSession.userId = savedUser;
        globalSession.isLoginInProgress = false;
        await openPinModal(savedUser);
      } else {
        globalSession.isLoginInProgress = false;
      }
    } finally {
      if (!globalSession.isLoggedIn && !showPinModal) _loginInProgress = false;
    }
  }

  // ── Reactive trigger: userId becomes available after OIDC (Tauri Android) ──
  // Fires as soon as currentUserId() transitions from null → value so the PIN/
  // biometric modal appears immediately without requiring a manual navigation.
  $effect(() => {
    const uid = currentUserId();
    const loggedIn = globalSession.isLoggedIn;
    if (!uid || loggedIn) return;
    if (typeof window === 'undefined') return;
    const path = window.location.pathname;
    if (path.startsWith('/login') || path.startsWith('/auth/') || path.startsWith('/legal')) return;
    untrack(() => {
      globalSession.initServices(appendLog);
      void startLoginFlow();
    });
  });

  // ── Mount ─────────────────────────────────────────────────────────────────
  onMount(() => {
    // Already logged in (e.g. navigating from /chat): nothing to do.
    if (globalSession.isLoggedIn) return;

    const w = window as Window & {
      wasm_bindings_log?: (level: string, msg: string) => void;
    };
    w.wasm_bindings_log = (level: string, msg: string) => appendLog(`[RUST::${level}] ${msg}`);

    globalSession.initServices(appendLog);
    // WP-XP-5: an answer on the native ring (Android or CallKit) may predate this cold start - the
    // answer is what launched the app. Held now, it is joined from its own facts once the login's
    // socket has caught up; no invite is awaited (`pendingCallAccept.ts`).
    void drainNativePendingCallAccept();
    void startLoginFlow();

    /**
     * A native MLS foreground-guard command, not awaited (Tauri only; a no-op on the web, where no
     * native guard exists). A failure is said: a lost `pause_mls_foreground` holds the guard until it
     * lapses, a lost heartbeat lets it lapse early - neither may pass in silence.
     */
    const invokeNative = (cmd: string): void => {
      if (!isTauriRuntime()) return;
      void invoke(cmd).catch((e: unknown) => {
        console.error(`[MLS] native ${cmd} failed:`, e);
      });
    };

    /** {@link invokeNative}, AWAITED: the leave's release must be ordered before the return's reload. */
    const invokeNativeAwaited = async (cmd: string): Promise<void> => {
      if (!isTauriRuntime()) return;
      try {
        await invoke(cmd);
      } catch (e: unknown) {
        console.error(`[MLS] native ${cmd} failed:`, e);
      }
    };

    // Foreground heartbeat (Android + iOS): keeps the native guard fresh while the app is visible so
    // the background engines abstain from writing mls.bin. The FOREGROUND_GRACE_MS guard gates the
    // background writers on BOTH platforms, but iOS only refreshes it once (canari_ios_on_resume);
    // without this 10s heartbeat the guard would expire ~30s into a genuinely-foregrounded iOS
    // session and an in-process FCM data push could clobber the warm engine's in-memory state. The
    // native mls_foreground_heartbeat command is platform-agnostic, and holds the guard only while a
    // foreground manager is loaded (`heartbeat_foreground_guard`): at the PIN gate there is nothing
    // to protect, and a page iOS launched in the background believes itself visible.
    //
    // IT STOPS AFTER THE LEAVE'S RELEASE, NOT AT THE LEAVE EDGE (review of #4249). The leave awaits
    // its deliveries, then every MLS operation in flight, and a POST can take 30 s or more; stopped at
    // the edge, the guard lapsed on its own 30 s clock in the middle of that, and the native drain
    // (`OutboxRetryWorker`, handed the outbox at `onPause`) could send from a state the warm lane was
    // still advancing. Kept until `pause_mls_foreground`, the ordered release is the ONLY hand-over.
    // Started again at the return edge.
    let foregroundHeartbeat: ReturnType<typeof setInterval> | null = null;
    const startForegroundHeartbeat = () => {
      if (!isMobileTauriRuntime() || foregroundHeartbeat !== null) return;
      invokeNative('mls_foreground_heartbeat');
      foregroundHeartbeat = setInterval(() => invokeNative('mls_foreground_heartbeat'), 10_000);
    };
    const stopForegroundHeartbeat = () => {
      if (foregroundHeartbeat === null) return;
      clearInterval(foregroundHeartbeat);
      foregroundHeartbeat = null;
    };
    if (isAppOnScreen()) startForegroundHeartbeat();

    // Pause/resume WebSocket based on whether the app is ON SCREEN.
    // On mobile/Tauri, pause immediately when backgrounded (OS will kill the process soon).
    // On desktop web, don't pause: browsers keep WebSocket connections alive in background
    // tabs, and pausing breaks recovery timers and causes unnecessary reconnects.
    //
    // THE SCREEN FACT, NOT THE VISIBILITY API (1.8.4-alpha.1 reading, Mi 9T, 2026-11-29). On Android
    // the activity can be paused - `[FOREGROUND] app in the background`, the OS already starving its
    // network - while the WebView keeps reporting `visible`: three such spells of 17-36 s in one log,
    // with no `hidden` edge, so this handler never ran. The socket stayed open and pinged into the
    // starved link, died in silence, and the watchdog only found it 10-17 s after the return
    // (`4 pings without server response - closing zombie connection`); the presence poll kept
    // running meanwhile and its starved request was read as `server unreachable`. `onAppScreenChange`
    // reports the edge either signal gives, once (`utils/appForeground.ts`); on web and desktop it is
    // exactly `visibilitychange`.
    const lifecycle = createScreenLifecycle({
      isLoggedIn: () => globalSession.isLoggedIn,
      isOnScreen: isAppOnScreen,
      pauseSocket: () => {
        if (isTauriRuntime()) globalSession.pauseConnection();
      },
      // THE LEAVING DELIVERIES, THE OUTBOX HAND-OFF, THE CHECKPOINT, THE GUARD'S RELEASE - in that
      // order, and the order is the whole point, not a nicety. Releasing the guard is what lets a
      // background engine load `mls.bin` and advance the ratchet from it (an Android activity paused
      // also hands its outbox to `OutboxRetryWorker` at that moment); if the foreground's own
      // advances have not landed yet, that engine starts from a state already behind and re-issues
      // generations this device has spent, which the peer refuses as `SecretReuseError`.
      // - The leaving deliveries (a DM read mark is an encrypted send) run FIRST, so they are in
      //   the export (`registerLeavingFlush`).
      // - The hand-off (mobile only, where background engines exist) then stops the outbox's lanes
      //   and takes the MLS service's hold (`holdForHandOff`): every encrypt, decrypt and commit in
      //   flight settles, and every later one is parked until the return's reload - a send after the
      //   export would spend the generation the native drain spends from it. The CAS of the
      //   background write does not catch that (it guards the FILE, and both sides already sent),
      //   and the resume's `live-ahead` answer is that loss being found, not a protection
      //   (`offline-and-weak-network.md`, review of #4249).
      // - The foreground heartbeat runs until this release, so the guard never lapses on its own
      //   clock while the steps above await the network; the release and the heartbeat stop sit in
      //   a `finally` around every step, so a failed delivery or hand-off still releases (`runLeave`).
      // Chained behind any return in flight (`screenLifecycle.ts`): no step of it runs after this.
      //
      // A TAB THAT DOES NOT OWN THE MLS STATE HAS NOTHING TO CHECKPOINT (a follower, or a leader
      // promoted in place whose reload is owed): `persistCheckpoint` refuses it on that same fact,
      // so asking would only learn by failing what `refusesCommitsHere` already says. Only the
      // release is owed (owner web log `1.8.3`, 2026-11-28: three E lines from a follower tab).
      leave: (isLatestEdge) =>
        runLeave(
          {
            deliverLeaving: runLeavingFlushes,
            handOff: async () => {
              // NO OUTBOX ON MOBILE (none installed yet) RESOLVES WITHOUT A HOLD, and the leave then
              // releases - the same as before the hand-off existed; the outbox is installed at login,
              // and a leave runs only signed in.
              if (isMobileTauriRuntime()) await getOutbox()?.handOff();
            },
            ownsMlsState: () => mlsGestureHost().runsHere(),
            checkpoint: flushActiveMlsStateEncrypted,
            closeExport: () => globalSession.ensureMls().closeHandOffExport(),
            release: () => invokeNativeAwaited('pause_mls_foreground'),
            stopHeartbeat: stopForegroundHeartbeat,
            log: (line) => Log.d('MLS', line),
            error: (line, cause) => console.error(line, cause),
          },
          isLatestEdge
        ),
      onReturnOwed: (owed) => resumeOwed.set(owed),
      // A warm app still at its PIN gate: an answer given on the native ring meanwhile is held
      // now, and joined once the login's socket has caught up (`pendingCallAccept.ts`).
      returnSignedOut: () => void drainNativePendingCallAccept(),
      // Ordered resume sequence. C2 first: reload mls.bin into the warm engine BEFORE anything
      // processes, because a background join/send may have advanced it while we were away; the
      // stale warm state would otherwise clobber that advance on the next save (SecretReuse).
      // No-op off Android. Then reconcile outbox_sent BEFORE the flusher re-reads the queue (so
      // we don't re-send a message the background already delivered), then reconnect/flush.
      // WHAT THE SOCKET WAITS FOR ON A RESUME, step by step: a warm notification tap's reply is
      // held until this sequence reaches `resumeConnection` (~0.5 s on the Mi 9T, 2026-10-11),
      // and the total alone cannot say which step holds it - the timings ride on its line.
      resumeSteps: () => {
        const { deviceKeyB64, storage } = globalSession;
        return [
          {
            name: 'reload',
            // A reload that FAILED and may pass (`MlsReloadFailedError`) propagates: the step fails,
            // the hand-off stays held, the socket stays paused, and the return is owed again (a
            // touch, the network back) - never carried on over a state the background may have
            // overtaken. One that CANNOT pass (no native session, no key, a state the key does not
            // open) was reported and reopens at the PIN gate: the return stops.
            run: async () => {
              // No background engine off mobile (desktop Tauri, web): nothing advanced the file, and
              // no hand-off was taken - a cache miss there must not open the PIN gate.
              if (!isMobileTauriRuntime()) return;
              try {
                await globalSession.ensureMls().reloadStateFromDisk();
              } catch (e) {
                if (!(e instanceof MlsSessionVacantError)) throw e;
                appendLog(
                  '[RESUME] Stopped - this session lost its MLS session (said above); it reopens at the PIN gate.'
                );
                return 'stop' as const;
              }
            },
          },
          {
            // The push-join ledger is the warm process's too (channel-encryption section 26): taken
            // right after the reload, so a group joined while away is registered before the drain.
            name: 'key-group-joins',
            run: async () => {
              await takeKeyGroupPushJoins(globalSession.ensureMls(), (line) => console.log(line));
              // The notification extension's outcomes while away (`nseOutcomes.ts`), not awaited.
              void drainNseOutcomes(appendLog);
              // The Android push service's warnings and errors while away (`nativePushLog.ts`).
              void drainNativePushLog(appendLog);
            },
          },
          {
            name: 'outbox',
            run: async () => {
              // No storage, no queue: nothing to reconcile, and nothing for this process to send.
              if (!storage) return void getOutbox()?.takeBack();
              await reconcileOutboxSent(storage, {
                deviceKeyB64: globalSession.deviceKeyB64,
                userId: globalSession.userId,
                onDated: (id, receivedAt) =>
                  dateBackgroundSentRow(globalConvs.conversations, id, receivedAt),
              }).catch((e) => appendLog(`[OUTBOX_MIRROR] Resume reconcile failed: ${String(e)}`));
              // What the native side queued while we were away - a reply typed in the shade, an
              // entry its drain gave up on - becomes the page's now, not at the next cold start:
              // after the reconcile, so a delivered one is gone first (`adoptNativeOutboxEntries`).
              await adoptNativeOutboxEntries().catch((e) =>
                console.error(`[OUTBOX_MIRROR] Resume adoption failed: ${String(e)}`)
              );
              // The state is reloaded and what the background sent is reconciled: this process
              // encrypts again (`handOff` in the leave). Not before - a flush raised by the visible
              // edge during the reload would send from a state about to be replaced.
              getOutbox()?.takeBack();
            },
          },
          {
            // WP-XP-5: the user may have answered the native ring while we were away. Held BEFORE
            // the reconnect, it is joined once that socket has caught up (`pendingCallAccept.ts`).
            name: 'call',
            run: () => drainNativePendingCallAccept(),
          },
          {
            // WHAT THE SHADE DID WHILE WE WERE AWAY IS MERGED BEFORE THE SOCKET OPENS, in the order
            // login uses: the FCM cache first, then the shade's read watermarks recomputed over it.
            // The reconnect pulls every row still queued for this device, including one a reply
            // from the shade has already answered; `notifyInbound` can only leave that one silent
            // if the conversation row already says it was read. Until 2026-10-01 the watermarks
            // were merged at login only, so a resumed app re-announced it (Mi 9T).
            name: 'fcm',
            run: async () => {
              if (deviceKeyB64 && storage) {
                await flushFcmCache(deviceKeyB64, storage, 'the return to the front');
              }
            },
          },
          {
            name: 'watermarks',
            run: async () => {
              const selfId = globalSession.userId;
              if (!selfId) return;
              await consumeNativeReadWatermarks(globalConvs.conversations, selfId, (key) =>
                globalConvs.saveConversation(key, convCtx())
              ).catch((e) => appendLog(`[READ_WATERMARK] Resume merge failed: ${String(e)}`));
            },
          },
        ];
      },
      // resumeConnection, NOT attemptReconnect: `pauseConnection` stopped the connection and
      // sync watchdogs on the way out, and only this seam re-arms them - so it must run even
      // when the socket survived the background, hence no isWsConnected guard here. Calling
      // attemptReconnect directly left a mobile client with no timer able to notice a later
      // dead socket, which is exactly what was measured on hardware (see resumeConnectionImpl).
      // Reached only by a return still current (`screenLifecycle.ts`): a leave that came during
      // the preparation keeps the pause.
      resumeConnection: (prepared) => {
        void globalSession.resumeConnection(sessionCb(), prepared);
        // The sibling-call check is no longer asked here, on every resume and web focus: a change is
        // TOLD (`calls.sibling.changed`, or the socket reopening this resume always causes on a native
        // shell) and reaches `followSiblingCallChanges` below.
      },
      log: appendLog,
      error: (line, cause) => console.error(line, cause),
      now: () => performance.now(),
    });
    screenLifecycle = lifecycle;
    const handleScreenChange = (onScreen: boolean) => {
      if (onScreen) {
        startForegroundHeartbeat();
        void lifecycle.onScreenChange(true);
        return;
      }
      // The edge is recorded (and the socket paused) NOW; what it queued settles later. The heartbeat
      // is stopped by the leave itself, after its release; signed out, no leave runs, and no guard
      // is held (`heartbeat_foreground_guard` holds it only under a loaded manager).
      if (!globalSession.isLoggedIn) stopForegroundHeartbeat();
      const leaving = lifecycle.onScreenChange(false);
      // ON iOS THE PROCESS IS HELD FROM THE EDGE until the leave has settled - its deliveries, the
      // hand-off, the checkpoint and the release - rather than from when the chain reaches it.
      // Signed out, the edge queued nothing: no hold to ask for.
      if (globalSession.isLoggedIn) void holdWhileLeaving('the leave sequence', () => leaving);
    };

    /**
     * The network coming back is evidence conditions changed, exactly like a foreground
     * transition - and it must reach the same seam.
     *
     * WHAT THIS BUYS IS LATENCY, NOT RECOVERY, and the distinction is the lesson of
     * WP-RECONNECT-1. The reconnect ladder used to stop after 20 attempts and wait for exactly
     * these two events to release it - which stranded for ever every client that can emit neither
     * (a desktop tab, foreground, unchanged network). The ladder no longer stops, so a client with
     * no lifecycle events at all still recovers on its own. This handler resets the backoff to its
     * first rung, turning "within 30 s" into "now" when there is real evidence the outage ended.
     *
     * `resumeConnection` is idempotent here: it resets the ladder, re-arms the watchdogs, and
     * returns immediately if the socket is already up.
     */
    const handleOnlineResume = () => {
      if (!globalSession.isLoggedIn) return;
      // The network coming back is not the app coming back: a paused connection stays closed until
      // the foreground, and lifting it here would reconnect a backgrounded app.
      if (globalSession.isConnectionPaused) {
        // A return stopped on a failed step is owed now (it says so itself); otherwise the
        // foreground return does it.
        if (lifecycle.retryOwedReturn('the network back')) return;
        appendLog(
          '[LIFECYCLE] Network back online while paused - the foreground resume reconnects.'
        );
        return;
      }
      appendLog('[LIFECYCLE] Network back online - re-arming watchdogs and reconnecting...');
      void globalSession.resumeConnection(sessionCb());
    };

    const stopScreenChange = onAppScreenChange(handleScreenChange);
    window.addEventListener('online', handleOnlineResume);
    // A touch is the other trigger of a return owed after a failed step: the member is there, and
    // nothing else would lift the pause before the next leave and return (no clock).
    const retryReturnOnTouch = () => void lifecycle.retryOwedReturn('a touch');
    document.addEventListener('pointerdown', retryReturnOnTouch, { capture: true, passive: true });
    // The native side says an answer waits (`canari:call-accept`): a page that sees no
    // visibilitychange - iOS launched it in the background `visible` (1.5.2-alpha.2, K7/K8), or a
    // warm Android activity at the PIN gate - drains it here (`listenForNativeCallAccept`).
    const stopNativeCallAccept = listenForNativeCallAccept();
    // AN ANSWER GIVEN WHILE THE KEYPAD IS UP (a warm app at its gate, an iPhone the ring launched):
    // the session may open for the call with the keypad held (`callAnswerUnlockFlow.ts`). Never
    // over a submit in flight or a session already up.
    setPendingCallAcceptRecordedListener(() => {
      const uid = globalSession.userId || currentUserId();
      if (!uid || globalSession.isLoggedIn || !showPinModal || pinLoading) return;
      void openSessionForAnsweredCallHere(uid, 'an answer recorded at the keypad', {
        ownsLoginFlag: false,
      });
    });
    // The native side says a notification reply waits (`canari:quick-reply`, both phones).
    const stopNativeQuickReply = isMobileTauriRuntime() ? listenForNativeQuickReplies() : () => {};

    const unsubscribeTabMessages = subscribeTabMessageUpdates(applyTabMessageEvent);
    // THE LEADER HALF OF A FOLLOWER TAB'S COMMITS (`tabCommitDelegation.ts`): registered in every tab,
    // run only by the one that leads. The contexts are read at each execution, not here.
    const stopServingConversationCommits = serveDelegatedCommits(
      globalConvs.delegatedCommitExecutors(convCtx)
    );
    const stopServingKeyGroupCommits = serveDelegatedCommits(
      globalChannels.delegatedKeyGroupExecutors(channelsCtx)
    );
    // AND ITS SENDS: a frame a follower's gesture sends, and a salon message it seals - a follower
    // emits nothing and writes no Graine store (`frameFromAnyTab.ts`, `channelSeal.ts`).
    const stopServingFollowerSends = serveDelegatedCommits({
      ...frameHandoverExecutors(() => globalSession.ensureMls()),
      ...salonSealExecutors,
      ...seedRepairExecutors,
      ...stateWriteExecutors,
    });
    // A missing seed handed to a leader lived in its memory: a new leader is handed it again.
    const stopForgettingHandedSeeds = onLeaderTabChanged(forgetSeedsHandedToLeader);

    // ── The native push cache, written while the page is alive (phones only) ──
    // An entry the native side writes while the page lives - a push decrypted across the return, a
    // quick reply sent natively at the PIN gate - is announced by `canari:fcm-cache` once on disk,
    // and taken then (`fcmCacheTaker`); the return's resume sequence takes the rest in its order.
    const stopNativeFcmCache = isMobileTauriRuntime()
      ? listenForNativeFcmCache(() => fcmCacheTaker.signal())
      : () => {};

    // ── Local garbage collection: delete messages outside this device's window ───
    // The window is the store's own default, `deviceWindowMs()`: 5 years on a phone or desktop app,
    // 90 days in a browser (owner, 2026-11-11) - the coverage the history protocol promises.
    const GC_INTERVAL = 6 * 60 * 60 * 1000; // 6 hours
    const gcTimer = setInterval(() => {
      if (!isAppOnScreen()) return;
      const storage = globalSession.storage;
      if (storage) {
        storage
          .deleteOldMessages()
          .then((n) => {
            if (n > 0) appendLog(`[GC] Deleted ${n} message(s) outside the device window`);
          })
          .catch((e: unknown) => appendLog(`[GC] old-message pruning failed: ${String(e)}`));
      }
    }, GC_INTERVAL);

    return () => {
      stopScreenChange();
      window.removeEventListener('online', handleOnlineResume);
      document.removeEventListener('pointerdown', retryReturnOnTouch, { capture: true });
      stopNativeCallAccept();
      setPendingCallAcceptRecordedListener(null);
      stopNativeQuickReply();
      unsubscribeTabMessages();
      stopServingConversationCommits();
      stopServingKeyGroupCommits();
      stopServingFollowerSends();
      stopForgettingHandedSeeds();
      stopNativeFcmCache();
      clearInterval(gcTimer);
      stopForegroundHeartbeat();
      // The store outlives this component: a return it owed is nobody's now, and one still in the
      // chain must not mark itself owed after this (`sessionEnded`).
      forgetOwedReturn();
      screenLifecycle = null;
    };
  });

  // ── Biometrics: post-login enrolment handlers ─────────────────────────────

  async function handleBiometricEnroll() {
    showBiometricEnrollSheet = false;
    if (appLockHeldForCall()) {
      appendLog(
        '[CALL_UNLOCK] WARN biometric enrolment asked while the lock is held for a call - refused'
      );
      return;
    }
    await globalSession.enrollBiometric();
    // After a successful enrollment, refresh biometricConfigured for the next flow
    if (globalSession.isLoggedIn) {
      biometricConfigured = await BiometricService.isConfigured().catch(() => false);
    }
  }

  async function handleBiometricEnrollDismiss() {
    showBiometricEnrollSheet = false;
    await globalSession.dismissBiometricPrompt();
  }

  /**
   * Opens the session for a call answered on the native ring with the app lock held, when the facts
   * allow it (`callAnswerUnlockFlow.ts`); the keypad is then drawn over it. Returns true when the
   * session is up: the caller's ordinary unlock is then not run.
   */
  async function openSessionForAnsweredCallHere(
    uid: string,
    why: string,
    { ownsLoginFlag }: { ownsLoginFlag: boolean }
  ): Promise<boolean> {
    // `ownsLoginFlag`: the cold start raised `isLoginInProgress` itself (`startLoginFlow`) and owns
    // it; at the keypad nothing of this flow raised it, so a raised flag is ANOTHER login - a PIN
    // being submitted - and the call waits for it.
    const outcome = await openSessionForAnsweredCall({
      userId: uid,
      why,
      nativeAnswerHeld: hasFreshNativeCallAnswer,
      phone: isMobileTauriRuntime(),
      deviceUnlockedAndActive: () => deviceUnlockedAndActive(appendLog),
      keyHardwareHeld: (u) => globalSession.atRestKeyIsHardwareHeld(u),
      sessionIdle: () =>
        !globalSession.isLoggedIn &&
        !pinLoading &&
        (ownsLoginFlag || !globalSession.isLoginInProgress),
      login: async () => {
        // The keypad stays busy while the call-only login runs: a PIN typed now is not submitted
        // into a session that is coming up.
        pinLoading = true;
        try {
          // loginImpl refuses to run while the flag is set; only the cold start, which raised it,
          // lowers it here.
          if (ownsLoginFlag) globalSession.isLoginInProgress = false;
          return await globalSession.callAnswerLogin(
            sessionCb({
              onLoginFailed: (msg: string) =>
                appendLog(`[CALL_UNLOCK] the call-only login refused: ${msg}`),
            })
          );
        } finally {
          pinLoading = false;
        }
      },
      log: appendLog,
    });
    // A FAILED call-only login hands the cold start back to its ordinary unlock, which runs under the
    // flag it raised: raised again, so the invariant `startLoginFlow` keeps holds on that path too.
    if (outcome === 'failed' && ownsLoginFlag && !globalSession.isLoggedIn) {
      globalSession.isLoginInProgress = true;
    }
    if (outcome !== 'opened') return false;
    // The keypad is raised BEFORE any await: nothing of the session may run its post-login steps in
    // a gap where no gate is drawn (the hold already keeps every page away).
    isFirstPinSetup = false;
    canRecoverPin = false;
    showPinGate('a call answered on the ring - the messages stay locked');
    biometricConfigured = await BiometricService.isConfigured().catch(() => false);
    return true;
  }

  /**
   * Passes the keypad held over a session opened for a call: the PIN through the server's check, or
   * the fingerprint. A refusal keeps the hold and says why on the keypad.
   */
  async function passHeldLockWith(proof: 'pin' | 'biometric', pin = ''): Promise<void> {
    pinError = '';
    pinLoading = true;
    pinStep = proof === 'pin' ? m.auth_pin_step_verifying() : '';
    try {
      await passHeldLock(
        proof,
        async () => {
          if (proof === 'pin') {
            await globalSession.verifyPinForHeldLock(sessionCb(), pin);
          } else {
            // Only an account whose lock IS the fingerprint may pass it so; a PIN-only account
            // passes with its PIN.
            if (!(await BiometricService.isConfigured().catch(() => false))) {
              throw new Error('biometrics are not configured for this account');
            }
            await BiometricService.provePresence();
            // A PROMPTED proof: the one kind that may renew the biometric window.
            recordPromptedBiometricUnlock();
          }
        },
        appendLog
      );
      dismissAuthPrompts();
      pinEntry = '';
    } catch (e) {
      appendLog(`[CALL_UNLOCK] the held lock was not passed (${proof}): ${String(e)}`);
      refusePinAttempt(
        proof === 'pin'
          ? localizedMessage(e, m.auth_pin_check_unreachable())
          : m.auth_biometric_failed_fallback()
      );
    }
  }

  async function handleBiometricFromModal() {
    if (appLockHeldForCall()) {
      void passHeldLockWith('biometric');
      return;
    }
    pinError = '';
    pinLoading = true;
    await globalSession.biometricLogin(
      sessionCb({
        onLoginFailed: (msg: string, code?: LoginErrorCode) => {
          pinError = msg;
          pinLoading = false;
          applyPinFailure(globalSession.userId || currentUserId() || '', code);
        },
      })
    );
    pinLoading = false;
    if (globalSession.isLoggedIn) {
      dismissAuthPrompts();
    } else if (!pinError && !pinGateNotice) {
      // A no-keypad state (a removed device) already says what happened: no fallback line under it.
      pinError = m.auth_biometric_failed_fallback();
    }
  }

  /**
   * ONE PLACE FOR A KEYPAD ATTEMPT THAT WAS REFUSED, whatever refused it (wrong PIN, no server, a
   * login that returned without answering): the message, the spinner released, and the typed PIN
   * EMPTIED - kept, the next digits were appended to it (see `PinModal`'s `pin`).
   */
  function refusePinAttempt(msg: string) {
    pinError = msg;
    pinLoading = false;
    pinStep = '';
    pinEntry = '';
  }

  function handlePinSubmit(submittedPin: string) {
    if (appLockHeldForCall()) {
      void passHeldLockWith('pin', submittedPin);
      return;
    }
    pinError = '';
    pinLoading = true;
    pinStep = m.auth_pin_step_verifying();
    canRecoverPin = false;
    globalSession.pin = submittedPin;
    // A first setup's gate hands over a PIN it asked twice: the only submit the server may register.
    globalSession.pinIntent = isFirstPinSetup ? 'create' : 'unlock';
    // Record the "stay signed in" choice before login: loginImpl's savePin then writes the
    // PIN vault into the matching store (localStorage when persistent, sessionStorage otherwise).
    if (pinOnPassingComputer) {
      // Recorded as a choice, so no earlier "stay signed in" slot of this account survives here.
      appendLog('[VISITOR] Passing computer - the device key is kept for this tab only.');
      void setDeviceKeyPersistence(false, null);
    } else if (showStaySignedIn) void setDeviceKeyPersistence(pinStaySignedIn, null);
    _loginInProgress = true;
    // An explicit PIN submit takes priority over any background login that may have set
    // this flag (onMount/afterNavigate race); loginImpl bails silently if it is still set.
    globalSession.isLoginInProgress = false;

    // Transition to the MLS loading step after PIN derivation (~800 ms)
    const stepTimer = setTimeout(() => {
      if (pinLoading) pinStep = m.auth_pin_step_loading_mls();
    }, 800);

    /**
     * Whether the login ANSWERED - `onMlsReady` or `onLoginFailed`, whichever came first.
     *
     * THIS REPLACED A TEN-SECOND CLOCK, AND THE CLOCK WAS WRONG ON EVERY COLD START OF A REAL
     * PHONE. It called itself a "temporal safety net" for "an unexpected early return or a hung
     * network call" and, on expiry, told the user in red that the unlock had failed and to try
     * again. Measured on a Mi 9T on 2026-09-06, three times out of three: the watchdog fired at
     * 18:47:58 and the login succeeded at 18:48:10 - twelve seconds later, having spent them inside
     * one native call that decrypts a 19.9 MB `mls.bin` and emits nothing at all while it does. So
     * the clock could not distinguish "hung" from "working", and its guess manufactured the retry
     * that then hits `loginImpl`'s "a login already owns the flow" guard, which returns silently.
     *
     * The case it was written for is real and stays covered - but by a PROOF rather than a guess.
     * `login()` always settles; the only way a caller can be left waiting is for it to settle
     * without having answered, which is exactly what an early return looks like from here. That is
     * observable, so it is observed. A slow login is no longer a failed one, and a genuinely silent
     * return is reported as what it is instead of being timed.
     *
     * What this deliberately does NOT cover is a promise that never settles - a hung fetch. That is
     * a missing deadline on the REQUEST, where the fact lives; inventing a verdict here would be
     * the same mistake in a shorter form. Root cause of the twelve seconds:
     * `docs/wiki/backlog.md`, the 19.5 MB entry.
     */
    let answered = false;
    /**
     * Set when the server ACCEPTED this PIN and the hardware-held key is proven gone: the phone
     * restarts as a new device once this login has settled (owner, 2026-11-20), with this same PIN.
     */
    let restartPending = false;
    /** Why the restart runs, for its one accusing line: the keystore's refusal. */
    let restartCause = '';

    void globalSession
      .login(
        sessionCb({
          onMlsReady: () => {
            answered = true;
            clearTimeout(stepTimer);
          },
          onLoginFailed: (msg: string, code?: LoginErrorCode, refusal?: HardwareKeyRefusal) => {
            answered = true;
            clearTimeout(stepTimer);
            const uid = globalSession.userId || currentUserId() || '';
            const restart = decideAutomaticRestart(code, {
              otherAccountState: deviceHoldsOtherAccount || provesOtherAccountState(code),
              alreadyRestarted: restartedThisPage.has(uid),
            });
            if (restart === 'automatic' && uid) {
              // THIS failure is the fact: a key proven gone is not a key that may still exist.
              keyReadRefused = false;
              restartPending = true;
              restartCause = `PIN accepted, hardware-held key gone (${refusal ?? 'refusal unknown'})`;
              return;
            }
            // Each refusal of the restart is its event's one accusing line (the login's own catch
            // narrates a key gone at `warn`).
            if (restart === 'already_restarted') {
              console.error(
                `[DEVICE_RESTART] the hardware-held key is gone again (${refusal ?? 'refusal unknown'}) right after a restart - not restarted twice`
              );
            } else if (restart === 'withheld_other_account') {
              console.error(
                `[DEVICE_RESTART] the hardware-held key is gone (${refusal ?? 'refusal unknown'}) over another account's state - nothing restarted`
              );
            }
            refusePinAttempt(
              restart === 'already_restarted'
                ? m.auth_device_restart_failed()
                : restart === 'withheld_other_account'
                  ? m.auth_pin_reset_blocked_other_account()
                  : msg
            );
            applyPinFailure(uid, code);
          },
        })
      )
      // The intent is THIS submit's: any later login (a saved PIN, the biometric key, a restart)
      // checks a PIN the server already holds, never one it may register.
      .finally(() => {
        globalSession.pinIntent = 'unlock';
      })
      .then(() => {
        if (restartPending) {
          void restartThisDevice(
            globalSession.userId || currentUserId() || '',
            submittedPin,
            restartCause
          );
          return;
        }
        // Settled with no answer: something returned early without resolving this caller's UI.
        // Nothing else can release the modal, and the message says what happened rather than
        // guessing why.
        if (answered || !pinLoading) return;
        clearTimeout(stepTimer);
        refusePinAttempt(m.auth_pin_no_result());
        _loginInProgress = false;
        appendLog('[PIN] login() returned without calling back - unblocking the PIN modal.');
      })
      .catch((e: unknown) => {
        // login() routes errors through onLoginFailed; this guards against a rejection
        // that escapes that path (e.g. before the internal try) leaving the spinner stuck.
        //
        // TWO KINDS REACH HERE AND ONLY THE THROW KNOWS WHICH. The login flow throws a
        // `LocalizedError` for the PIN calls it can name (`auth_pin_salt_unreachable`,
        // `auth_pin_check_unreachable`); anything else escaping is an exception nobody planned
        // for, whose message is English - and on THIS modal an English line reads exactly like
        // "your PIN is wrong".
        answered = true;
        clearTimeout(stepTimer);
        if (restartPending) {
          appendLog(`[PIN] login() rejected after its refusal - the restart goes on: ${String(e)}`);
          void restartThisDevice(
            globalSession.userId || currentUserId() || '',
            submittedPin,
            restartCause
          );
          return;
        }
        refusePinAttempt(localizedMessage(e, m.auth_pin_login_failed()));
        _loginInProgress = false;
        appendLog(`[PIN] login() rejected: ${String(e)}`);
      });
  }

  /**
   * Settles a "forgot PIN" reset a page that is gone left unsettled, from the server's answer
   * ({@link settleUnsettledPinReset}). A committed one ends as the live reset's commit does: no local
   * state, and the gate shown at once - in first setup only when the server holds no PIN; one chosen
   * since (another device) is unlocked, never set up again. A failure is accused and leaves the reset
   * unsettled: the account's sign-in is then refused natively, never started fresh over its state.
   *
   * @returns whether the gate was shown here - the caller's sign-in flow ends there.
   */
  function settleUnsettledPinResetOf(uid: string): Promise<boolean> {
    return settleOnce(uid, () => settleUnsettledPinResetNow(uid));
  }

  /** Never two settles of one account at once in this page ({@link oneSettlePerAccount}). */
  const settleOnce = oneSettlePerAccount<boolean>(appendLog);

  /** {@link settleUnsettledPinResetOf}'s body, run once at a time per account. */
  async function settleUnsettledPinResetNow(uid: string): Promise<boolean> {
    try {
      const outcome = await settleUnsettledPinReset({
        adopt: () => globalSession.adoptUnsettledDeviceReset(uid),
        serverSaltFingerprint: async () =>
          serverPinSaltFingerprint(uid, { baseUrl: deliveryUrl(), token: await getToken() }),
        fence: async (attempt) =>
          fencePinResetAttempt(uid, attempt, { baseUrl: deliveryUrl(), token: await getToken() }),
        commit: () => globalSession.resetDeviceAsFresh(uid, sessionCb()),
        rollback: () => globalSession.rollbackDeviceReset(uid),
        log: appendLog,
      });
      if (outcome !== 'committed' && outcome !== 'committed_pin_chosen') return false;
      globalSession.userId = uid;
      if (outcome === 'committed') enterFirstPinSetup(uid);
      else isFirstPinSetup = false;
      if (!isFirstPinSetup) globalSession.prefetchPinSalt(appendLog);
      showPinGate('PIN reset settled');
      return true;
    } catch (e) {
      if (e instanceof MlsResetRefusedError && e.code === 'RESET_NOT_STAGED_BY_THIS_PAGE') {
        // Typed, never read from the message: a newer page holds the reset and settles it itself.
        appendLog(
          `[PIN_RESET] the unsettled reset belongs to a newer page - this one leaves it: ${String(e)}`
        );
      } else {
        appendLog(`[PIN_RESET] ERROR: the unsettled reset could not be settled: ${String(e)}`);
      }
      return false;
    }
  }

  /**
   * RESTARTS THIS DEVICE AS A NEW DEVICE OF THE ACCOUNT ({@link runDeviceRestart}): by itself when a
   * PIN the server accepted met a hardware-held key proven gone (owner, 2026-11-20), or from the
   * gate's "start fresh on this device" button when the saved state opens under no key. The
   * forgot-PIN reset's LOCAL half only - the account's PIN and its other devices are untouched, and
   * they are where the history can come back from. Then the same PIN, when this page holds it, unlocks
   * again and enrols this device afresh; otherwise the keypad asks for it.
   *
   * ACCUSED AT ERROR, ONCE, HERE: a key gone means the data travelled without it (a phone transfer or
   * a restore), and an unopenable state is a defect somewhere upstream. Both are counted. An erase
   * the disk does not confirm ({@link DeviceRestartUnfinishedError}) is a second event, accused as
   * such, and nothing is unlocked again over it.
   *
   * @param cause what decided the restart, written into the accusing line
   */
  async function restartThisDevice(uid: string, pin: string | null, cause: string) {
    if (!uid) return;
    // Read at the act, not only at the unlock: another tab may have been interrupted in a re-seal
    // since, and its stores are what this restart would wipe (`resealOwedLock.ts`).
    if (await resealOwedElsewhere(uid, appendLog)) {
      appendLog(
        '[DEVICE_RESTART] REFUSED - another tab holds an interrupted re-seal of this state.'
      );
      restartOffered = false;
      resealOwedInOtherTab = true;
      pinError = m.auth_reseal_owed_elsewhere();
      return;
    }
    // The second lock, on the act itself: never another account's state, never a key that may exist.
    if (deviceHoldsOtherAccount || keyReadRefused) {
      appendLog('[DEVICE_RESTART] REFUSED - another account state, or a key that may still exist.');
      pinError = deviceHoldsOtherAccount
        ? m.auth_pin_reset_blocked_other_account()
        : m.auth_pin_reset_withheld_key_unreadable();
      return;
    }
    console.error(
      `[DEVICE_RESTART] this device restarts as a new device of ${uid.slice(0, 8)} (${cause}) - its local state could not be opened`
    );
    restartedThisPage.add(uid);
    restartOffered = false;
    canRecoverPin = false;
    pinError = '';
    pinLoading = true;
    pinStep = m.auth_pin_step_restarting();
    try {
      await runDeviceRestart({
        stage: (basis) => globalSession.stageDeviceReset(uid, basis),
        commit: () => globalSession.resetDeviceAsFresh(uid, sessionCb()),
        atRestScheme: async () =>
          hardwareHeldKeyApplies() ? tauriHardwareKeyPort.scheme(uid) : 'pin-derived',
        log: appendLog,
      });
    } catch (e) {
      // Nothing is unlocked again and no toast is shown: the next unlock would meet the same state.
      console.error(
        e instanceof DeviceRestartUnfinishedError
          ? '[DEVICE_RESTART] the erase did not reach the disk - nothing is unlocked again:'
          : '[DEVICE_RESTART] the restart did not complete - the next sign-in settles it:',
        e
      );
      pinError = m.auth_device_restart_failed();
      return;
    } finally {
      pinLoading = false;
      pinStep = '';
    }
    globalSession.userId = uid;
    isFirstPinSetup = false;
    showToast(m.auth_device_restarted(), 'info', { durationMs: 10000 });
    if (pin) {
      handlePinSubmit(pin);
      return;
    }
    showPinGate('device restarted');
  }

  /**
   * "Forgot PIN" reset: wipes the user's PIN-protected MLS state server-side (keeping
   * the account, posts and community), clears local MLS state, then re-opens the modal
   * in first-setup mode so the user chooses a new PIN. Past encrypted messages are lost.
   */
  async function handlePinReset() {
    const uid = globalSession.userId || currentUserId();
    if (!uid) return;
    // The modal no longer offers it in this state; this is the second lock, on the act itself.
    if (deviceHoldsOtherAccount) {
      appendLog(
        "[PIN_RESET] REFUSED - this install's MLS state is another account's, and the reset deletes it."
      );
      pinError = m.auth_pin_reset_blocked_other_account();
      return;
    }
    if (keyReadRefused) {
      appendLog(
        '[PIN_RESET] REFUSED - the hardware-held key could not be read but may exist; a reset would erase data a retry opens.'
      );
      pinError = m.auth_pin_reset_withheld_key_unreadable();
      return;
    }
    if (restartOffered) {
      appendLog(
        "[PIN_RESET] REFUSED - the PIN was accepted and only this device's state is broken: the device restart is the remedy, not the account's PIN."
      );
      return;
    }
    // Read at the act too: another tab may hold an interrupted re-seal of this state, whose stores
    // this reset would wipe while resetting the account's PIN a second time (`resealOwedLock.ts`).
    if (resealOwedInOtherTab || (await resealOwedElsewhere(uid, appendLog))) {
      appendLog('[PIN_RESET] REFUSED - another tab holds an interrupted re-seal of this state.');
      resealOwedInOtherTab = true;
      pinError = m.auth_reseal_owed_elsewhere();
      return;
    }
    pinError = '';
    pinLoading = true;
    pinStep = m.auth_pin_step_resetting();
    appendLog(`[PIN_RESET] Starting for userId=${uid.slice(0, 8)}…`);
    // Whether the server reset the PIN: from then on the old PIN opens nothing, so the gate stays in
    // first setup whatever fails after.
    let serverReset = false;
    try {
      await runPinReset({
        // The attempt, minted from the server's salt NOW, is journalled with the stage, so a page
        // that is gone before it settled the reset is settled from the server's answer (round 9 of
        // the review of #2919; the attempt fence, 2026-12-02).
        serverSaltFingerprint: async () =>
          serverPinSaltFingerprint(uid, { baseUrl: deliveryUrl(), token: await getToken() }),
        fence: async (attempt) =>
          fencePinResetAttempt(uid, attempt, { baseUrl: deliveryUrl(), token: await getToken() }),
        stage: (attempt) => globalSession.stageDeviceReset(uid, attempt),
        askServer: async (attempt) => {
          // The reset deletes the account's salt; one asked before it can only be stale.
          forgetPinSaltAhead('PIN reset', appendLog);
          const token = await getToken();
          // Under the request deadline: a reset that never answers is "no answer", settled by the
          // attempt's fence.
          const res = await pinServerRequest({
            baseUrl: deliveryUrl(),
            route: 'pin-reset',
            init: {
              method: 'POST',
              headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}` },
              // This device is the one asking: every OTHER device is told the PIN was reset.
              body: JSON.stringify({ userId: uid, attempt, deviceId: thisInstallDeviceId(uid) }),
            },
          });
          // A 4xx is a definite refusal; a 5xx (and a rejected fetch) is no answer (round 10 of the
          // review of #2919: the server may have reset and then failed).
          return pinResetAnswerOf(res);
        },
        rollback: () => globalSession.rollbackDeviceReset(uid),
        handOver: async () => {
          await globalSession.adoptUnsettledDeviceReset(uid, true);
        },
        enterFirstSetup: () => {
          serverReset = true;
          globalSession.userId = uid;
          enterFirstPinSetup(uid);
        },
        commit: () => globalSession.resetDeviceAsFresh(uid, sessionCb()),
        log: appendLog,
      });
      // Deliberately NOT gated on `mayPromptForPin`: the POST carried a live access token, so the
      // credential is not dead, and the local MLS state is gone. Declining the keypad here would
      // strand the user mid-reset with nothing to unlock and no way to finish.
      showPinGate('PIN reset');
    } catch (e) {
      // A DEV line, kept in the log where it is correct; the reader is told in their language.
      pinError = m.auth_pin_reset_failed();
      appendLog(`[PIN_RESET] Failed: ${String(e)}`);
      // The server reset the PIN and only the local commit failed: the gate is already in first
      // setup, so the keypad still opens to choose the new PIN.
      if (serverReset) showPinGate('PIN reset');
    } finally {
      pinLoading = false;
      pinStep = '';
    }
  }

  // Safety net for navigations that arrive before onMount's startLoginFlow completes
  // (e.g. the OIDC callback navigates to /posts while onMount already ran with uid=null).
  // Delegates to startLoginFlow which handles both mobile and web paths uniformly.
  afterNavigate(async ({ to, shallow, type }) => {
    // A SHALLOW navigation (SvelteKit 3 runs the lifecycle hooks for them too) is a tab or query
    // change on the same page: not a page the hook is about.
    if (shallow && type === 'goto') return;
    // A resume that opened a page link holds the conversation left on screen until it navigates.
    noteOpenNavigated();
    const path = to?.url.pathname ?? window.location.pathname;
    const isAuthRoute =
      path === '/login' ||
      path.startsWith('/login') ||
      path.startsWith('/auth/') ||
      path.startsWith('/legal') ||
      isReportingPath(path);
    if (isAuthRoute) return;
    if (globalSession.isLoggedIn || _loginInProgress || globalSession.isLoginInProgress) return;

    const uid = currentUserId();
    if (!uid) return;

    // Set the flag early - before the first async call - so that the layout guard
    // in +layout.ts sees isLoginInProgress = true and skips fetchUserProfile.
    globalSession.isLoginInProgress = true;

    if (!mayPromptForPin()) {
      globalSession.isLoginInProgress = false;
      return;
    }

    // Arriving on a non-auth route with a user but not yet logged in:
    // trigger the login flow that onMount missed.
    globalSession.initServices(appendLog);
    // Reset the flag so startLoginFlow can proceed (it sets it again internally).
    globalSession.isLoginInProgress = false;
    void startLoginFlow();
  });
</script>

<!-- Post-login biometric enrolment offer (Tauri only), shown once after the first PIN entry -->
<BiometricEnrollSheet
  open={showBiometricEnrollSheet}
  onEnroll={handleBiometricEnroll}
  onDismiss={handleBiometricEnrollDismiss}
/>

<!-- In-app companion to the OS biometric prompt: unlock at login, or enrolment confirmation.
     During enrolment no onSkip is passed - the OS prompt owns the interaction. -->
<BiometricBottomSheet
  open={showBiometricSheet || biometricPrompt.enrolling}
  variant={biometricPrompt.enrolling ? 'enroll' : 'unlock'}
  onSkip={biometricPrompt.enrolling ? undefined : onBiometricSkip}
/>

<!-- PIN modal (visible on all routes) -->
<PinModal
  open={showPinModal}
  onSubmit={handlePinSubmit}
  onClose={
    appLockHeldForCall()
      ? undefined
      : () => {
          forgetPinSaltAhead('keypad closed', appendLog);
          showPinModal = false;
          _loginInProgress = false;
          globalSession.isLoginInProgress = false;
        }
  }
  onSignOut={handlePinSignOut}
  onBiometricRequest={handleBiometricFromModal}
  showBiometricButton={biometricConfigured}
  showStaySignedIn={showStaySignedIn && !appLockHeldForCall()}
  bind:staySignedIn={pinStaySignedIn}
  externalError={pinError}
  bind:pin={pinEntry}
  isLoading={pinLoading}
  loadingStep={pinStep}
  isFirstSetup={isFirstPinSetup}
  onForgotPinReset={
    !appLockHeldForCall() &&
    offersForgotPinReset({
      otherAccountState: deviceHoldsOtherAccount,
      keyReadRefused,
      restartOffered,
      resealOwedElsewhere: resealOwedInOtherTab,
    })
      ? handlePinReset
      : undefined
  }
  resetWithheldNotice={
    deviceHoldsOtherAccount
      ? m.auth_pin_reset_blocked_other_account()
      : keyReadRefused
        ? m.auth_pin_reset_withheld_key_unreadable()
        : ''
  }
  onRecoverPin={canRecoverPin && !appLockHeldForCall() ? handleOpenRecover : undefined}
  onRestartDevice={
    !appLockHeldForCall() && restartOffered && !deviceHoldsOtherAccount && !keyReadRefused
      ? () =>
          void restartThisDevice(
            globalSession.userId || currentUserId() || '',
            null,
            'asked at the gate, the saved state opens under no key'
          )
      : undefined
  }
  gateNotice={pinGateNotice}
  onGateRetry={pinGateRetry ?? undefined}
/>

<!-- "Envoyer a...": where a share from another app goes (visible on all routes, after the PIN) -->
<IncomingShareHost />

<!-- Re-seal after a PIN reset on another device, while this one is unlocked -->
<ChangePinModal
  open={showResealModal}
  gate="PinRecovery"
  variant="reseal"
  onSubmit={handleResealSubmit}
  onClose={() => (showResealModal = false)}
  externalError={resealError}
  isLoading={resealLoading}
  loadingProgress={resealProgress}
/>

<!-- PIN recovery after a cross-device PIN change -->
<ChangePinModal
  open={showRecoverModal}
  gate="PinRecovery"
  variant="recover"
  onSubmit={handleRecoverSubmit}
  onClose={() => (showRecoverModal = false)}
  externalError={recoverError}
  isLoading={recoverLoading}
  loadingProgress={recoverProgress}
/>

{#if globalSession.callService && globalSession.callState !== 'idle'}
  <CallOverlay callService={globalSession.callService} participants={callRemoteParticipants} />
{/if}
